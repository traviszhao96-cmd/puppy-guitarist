'use strict';
// Measures every tone preset against the same lick and prints the gain each one
// needs to land on the same loudness. Peak alone lies: a bright preset can peak
// high and still sound quiet, so RMS is what gets matched and peak is only kept
// as a ceiling.
//
//   node tests/tone-levels.cjs            # measure and print the table
//   node tests/tone-levels.cjs --apply    # print the paste-ready preset values
//
// The output is deliberately a table, not an assertion: loudness is a judgement
// call, and the numbers here are the evidence for whatever gets written down.

const fs = require('node:fs');
const {spawn} = require('node:child_process');
const http = require('node:http');

const PORT = Number(process.env.PORT_DEBUG || 9393);
const PAGE = 'http://127.0.0.1:8769/solo-lab.html';
const LOG = '/tmp/tone-levels.log';
const TARGET_RMS = 0.075;
const PEAK_CEILING = 0.82;

fs.writeFileSync(LOG, '');
const log = (...parts) => fs.appendFileSync(LOG, parts.join(' ') + '\n');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  `--remote-debugging-port=${PORT}`,
  '--headless=new',
  '--no-sandbox',
  '--autoplay-policy=no-user-gesture-required',
  '--disable-gpu',
  '--no-first-run',
  `--user-data-dir=/tmp/puppy-levels-${PORT}`,
  'about:blank',
], {stdio: 'ignore'});

function getJSON(path) {
  return new Promise((resolve, reject) => {
    http.get({host: '127.0.0.1', port: PORT, path}, response => {
      let body = '';
      response.on('data', chunk => (body += chunk));
      response.on('end', () => { try { resolve(JSON.parse(body)); } catch (error) { reject(error); } });
    }).on('error', reject);
  });
}

(async () => {
  let page;
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      const list = await getJSON('/json');
      page = list.find(item => item.type === 'page');
      if (page?.webSocketDebuggerUrl) break;
    } catch {}
    await wait(250);
  }
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, {once: true});
    socket.addEventListener('error', () => reject(new Error('socket refused')), {once: true});
  });

  let nextId = 1;
  const pending = new Map();
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      pending.get(message.id)(message);
      pending.delete(message.id);
    }
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = nextId++;
    const timer = setTimeout(() => reject(new Error(`timeout ${method}`)), 40000);
    pending.set(id, message => { clearTimeout(timer); resolve(message); });
    socket.send(JSON.stringify({id, method, params}));
  });
  const evaluate = async expression => {
    const reply = await send('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true});
    if (reply.result?.exceptionDetails) return {error: reply.result.exceptionDetails.exception?.description};
    return reply.result?.result?.value;
  };

  // Tap the mix before the destination so the measurement includes the whole
  // chain: sample bank, amp model, cabinet, room, limiter.
  await send('Page.addScriptToEvaluateOnNewDocument', {source: `(() => {
    const connect = AudioNode.prototype.connect;
    AudioNode.prototype.connect = function (target, ...rest) {
      const ctx = this.context;
      if (target && target === ctx.destination) {
        if (!window.__levelAnalyser) {
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 4096;
          window.__levelAnalyser = analyser;
          window.__levelAudio = ctx;
          connect.call(this, analyser);
          return connect.call(analyser, target, ...rest);
        }
        return connect.call(this, window.__levelAnalyser);
      }
      return connect.call(this, target, ...rest);
    };
  })();`});

  await send('Runtime.enable');
  await send('Page.enable');
  await send('Page.navigate', {url: PAGE});
  await wait(4000);
  await evaluate(`document.getElementById('start').click()`);
  await wait(3000);
  log('started, backing =', await evaluate(`document.getElementById('backing').value`));

  // One fixed phrase for every preset, so the only variable is the tone. The
  // manual note button fires the same shape every time.
  const measure = async () => evaluate(`(async () => {
    const ctx = window.__levelAudio;
    const analyser = window.__levelAnalyser;
    const data = new Float32Array(analyser.fftSize);
    let peak = 0, sum = 0, frames = 0;
    const button = document.getElementById('play-note');
    for (let i = 0; i < 12; i++) {
      button.click();
      for (let j = 0; j < 5; j++) {
        analyser.getFloatTimeDomainData(data);
        for (const value of data) { peak = Math.max(peak, Math.abs(value)); sum += value * value; frames++; }
        await new Promise(r => setTimeout(r, 22));
      }
    }
    // Let the tail run out before the next preset, otherwise one preset's decay
    // leaks into the next measurement.
    for (let j = 0; j < 22; j++) {
      analyser.getFloatTimeDomainData(data);
      for (const value of data) { peak = Math.max(peak, Math.abs(value)); sum += value * value; frames++; }
      await new Promise(r => setTimeout(r, 22));
    }
    return JSON.stringify({peak: +peak.toFixed(4), rms: +Math.sqrt(sum / frames).toFixed(4)});
  })()`);

  const presets = JSON.parse(await evaluate(`JSON.stringify([...document.getElementById('tone-preset').options].map(option => ({id: option.value, label: option.textContent})))`));
  const rows = [];
  for (const preset of presets) {
    await evaluate(`(() => { const select = document.getElementById('tone-preset'); select.value = ${JSON.stringify(preset.id)}; select.dispatchEvent(new Event('change')); })()`);
    await wait(3200);
    const measured = JSON.parse(await measure());
    const db = value => value > 0 ? +(20 * Math.log10(value)).toFixed(1) : -120;
    rows.push({...preset, ...measured, peakDb: db(measured.peak), rmsDb: db(measured.rms),
      status: await evaluate(`document.getElementById('tone-status').textContent`)});
  }

  log('--- measured ---');
  for (const row of rows) {
    log(`${row.id.padEnd(9)} peak ${String(row.peak).padEnd(7)} (${row.peakDb} dB)  rms ${String(row.rms).padEnd(7)} (${row.rmsDb} dB)  ${row.status}`);
  }

  // Gain to reach the target, then pulled back if the peak would clip.
  const calibrated = rows.map(row => {
    const rmsGain = row.rms > 0 ? TARGET_RMS / row.rms : 1;
    const peakGain = row.peak > 0 ? PEAK_CEILING / row.peak : rmsGain;
    return {...row, gain: +Math.min(rmsGain, peakGain).toFixed(3)};
  });

  log('--- calibration ---');
  for (const row of calibrated) {
    log(`${row.id.padEnd(9)} gain x${row.gain}  -> peak ${(row.peak * row.gain).toFixed(3)}  rms ${(row.rms * row.gain).toFixed(3)}`);
  }
  const spread = Math.max(...rows.map(row => row.rms)) / Math.min(...rows.filter(row => row.rms > 0).map(row => row.rms));
  log(`spread before: ${(20 * Math.log10(spread)).toFixed(1)} dB`);
  const after = calibrated.map(row => row.rms * row.gain);
  log(`spread after:  ${(20 * Math.log10(Math.max(...after) / Math.min(...after))).toFixed(1)} dB`);

  if (process.argv.includes('--apply')) {
    log('--- paste-ready ---');
    for (const row of calibrated) log(`${row.id}: level/output x${row.gain}`);
  }

  socket.close();
  chrome.kill('SIGKILL');
  process.exitCode = 0;
})().catch(error => {
  log('HARNESS FAILED', error.message);
  chrome.kill('SIGKILL');
  process.exitCode = 1;
});