'use strict';
// Drives the real page in Chrome over the DevTools protocol: clicks 开始试听,
// fires keystrokes, and reports console errors plus the live audio state.
// Writes a step log so a silent death is still diagnosable.

const fs = require('node:fs');
const {spawn} = require('node:child_process');
const http = require('node:http');

const PORT = Number(process.env.PORT_DEBUG || 9361);
const PAGE = process.env.PAGE || 'http://127.0.0.1:8769/solo-lab.html';
const LOG = '/tmp/ac.log';

fs.writeFileSync(LOG, '');
const log = (...parts) => fs.appendFileSync(LOG, parts.join(' ') + '\n');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

process.on('unhandledRejection', reason => log('UNHANDLED', reason?.message ?? String(reason)));
process.on('uncaughtException', error => log('UNCAUGHT', error.message));

const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  `--remote-debugging-port=${PORT}`,
  '--headless=new',
  '--no-sandbox',
  '--disable-dev-shm-usage',
  '--disable-features=Crashpad',
  '--autoplay-policy=no-user-gesture-required',
  '--disable-gpu',
  '--no-first-run',
  `--user-data-dir=/tmp/puppy-chrome-${PORT}`,
  'about:blank',
], {stdio: 'ignore'});
log('spawned chrome pid', chrome.pid);

function getJSON(path) {
  return new Promise((resolve, reject) => {
    http.get({host: '127.0.0.1', port: PORT, path}, response => {
      let body = '';
      response.on('data', chunk => (body += chunk));
      response.on('end', () => {
        try { resolve(JSON.parse(body)); } catch (error) { reject(error); }
      });
    }).on('error', reject);
  });
}

async function findPage() {
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      const list = await getJSON('/json');
      const page = list.find(item => item.type === 'page');
      if (page?.webSocketDebuggerUrl) return page;
    } catch {}
    await wait(250);
  }
  throw new Error('devtools port never answered');
}

(async () => {
  const page = await findPage();
  log('page target', page.url || page.id);

  // Chrome's first target is often the browser UI; the page socket itself has
  // to be the one bound to the page target or Runtime calls never answer.
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  socket.addEventListener('message', event => log('RAW', String(event.data).slice(0, 90)));
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, {once: true});
    socket.addEventListener('error', () => reject(new Error('socket refused')), {once: true});
  });
  log('socket open');

  let nextId = 1;
  const pending = new Map();
  const logs = [];

  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      pending.get(message.id)(message);
      pending.delete(message.id);
      return;
    }
    if (message.method === 'Runtime.consoleAPICalled') {
      logs.push(`${message.params.type}: ${message.params.args.map(a => a.value ?? a.description ?? '?').join(' ')}`);
    }
    if (message.method === 'Runtime.exceptionThrown') {
      const details = message.params.exceptionDetails;
      logs.push(`EXCEPTION: ${details.exception?.description ?? details.text}`);
    }
    if (message.method === 'Log.entryAdded') {
      logs.push(`log/${message.params.entry.level}: ${message.params.entry.text}`);
    }
    if (message.method === 'Network.responseReceived') {
      const {url, status} = message.params.response;
      if (status >= 400) logs.push(`HTTP ${status} ${url}`);
    }
    if (message.method === 'Network.loadingFailed') {
      logs.push(`LOAD FAIL ${message.params.errorText}`);
    }
  });

  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = nextId++;
    // Long enough for the per-preset sweep, which takes ~25s of real time.
    const timer = setTimeout(() => reject(new Error(`timeout ${method}`)), 180000);
    pending.set(id, message => { clearTimeout(timer); resolve(message); });
    socket.send(JSON.stringify({id, method, params}));
  });


  // Tap the real graph: whenever anything connects to the destination, insert an
  // analyser in front of it. Measuring the mix is the only way to tell "silent"
  // from "quiet" from "the code never ran".
  await send('Page.addScriptToEvaluateOnNewDocument', {source: `
    (() => {
      const patch = () => {
        if (!window.AudioNode || window.__puppyTapped) return;
        window.__puppyTapped = true;
        const connect = AudioNode.prototype.connect;
        AudioNode.prototype.connect = function (target, ...rest) {
          const ctx = this.context;
          if (target && target === ctx.destination) {
            if (!window.__puppyAnalyser) {
              const analyser = ctx.createAnalyser();
              analyser.fftSize = 2048;
              window.__puppyAnalyser = analyser;
              window.__puppyAudioProbe = ctx;
              connect.call(this, analyser);
              return connect.call(analyser, target, ...rest);
            }
            return connect.call(this, window.__puppyAnalyser);
          }
          return connect.call(this, target, ...rest);
        };
      };
      patch();
    })();
  `});
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Network.enable');
  await send('Page.enable');
  await send('Page.navigate', {url: PAGE});
  await wait(4000);
  log('navigated');

  const evaluate = async expression => {
    const reply = await send('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true});
    if (reply.result?.exceptionDetails) {
      return {error: reply.result.exceptionDetails.exception?.description ?? reply.result.exceptionDetails.text};
    }
    return reply.result?.result?.value;
  };

  log('--- state before click ---');
  log(await evaluate(`JSON.stringify({
    startDisabled: document.getElementById('start').disabled,
    startLabel: document.getElementById('start').textContent,
    toneStatus: document.getElementById('tone-status').textContent,
    presetCount: document.getElementById('tone-preset').options.length,
    preset: document.getElementById('tone-preset').value,
    backing: document.getElementById('backing').value,
  })`));

  log('clicking start');
  log(await evaluate(`(() => { document.getElementById('start').click(); return 'clicked'; })()`));
  await wait(3000);

  log('--- state after click ---');
  log(await evaluate(`JSON.stringify({
    startLabel: document.getElementById('start').textContent,
    readout: document.getElementById('readout').textContent,
    toneStatus: document.getElementById('tone-status').textContent,
    note: document.getElementById('note').textContent,
  })`));

  for (let i = 0; i < 8; i++) {
    await send('Input.dispatchKeyEvent', {type: 'keyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65});
    await send('Input.dispatchKeyEvent', {type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65});
    await wait(240);
  }
  await wait(800);

  log('--- state after typing ---');
  log(await evaluate(`JSON.stringify({
    note: document.getElementById('note').textContent,
    phrase: document.getElementById('phrase').textContent,
    performance: document.getElementById('performance-last').textContent,
    readout: document.getElementById('readout').textContent,
  })`));

  // Measure the actual mix instead of trusting the UI: run an analyser on the
  // destination and report peak / rms while notes are firing.
  log('--- where the level comes from ---');
  log(await evaluate(`(async () => {
    const ctx = window.__puppyAudioProbe;
    const analyser = window.__puppyAnalyser;
    const data = new Float32Array(analyser.fftSize);
    // Sample while notes decay, and record the loudest 20ms window we catch.
    let peak = 0;
    for (let i = 0; i < 60; i++) {
      analyser.getFloatTimeDomainData(data);
      for (const v of data) peak = Math.max(peak, Math.abs(v));
      await new Promise(r => setTimeout(r, 20));
    }
    // Fire one note right now and watch it.
    const before = peak;
    // A silent graph would show exactly 0 here.
    return JSON.stringify({peakWhileFiring: +peak.toFixed(4), sampleRate: ctx.sampleRate, baseLatency: ctx.baseLatency});
  })()`));

  log('--- burst measurement ---');
  log(await evaluate(`(async () => {
    const ctx = window.__puppyAudioProbe;
    const analyser = window.__puppyAnalyser;
    const data = new Float32Array(analyser.fftSize);
    let peak = 0;
    // Hammer a note every 120ms for a second, then report the loudest moment.
    for (let i = 0; i < 9; i++) {
      document.getElementById('play-note').click();
      for (let j = 0; j < 6; j++) {
        analyser.getFloatTimeDomainData(data);
        for (const v of data) peak = Math.max(peak, Math.abs(v));
        await new Promise(r => setTimeout(r, 20));
      }
    }
    return JSON.stringify({peak: +peak.toFixed(4), dbfs: +(20 * Math.log10(peak || 1e-9)).toFixed(1)});
  })()`));

  log('--- measured output ---');
  log(await evaluate(`(async () => {
    const ctx = window.__puppyAudioProbe;
    const analyser = (window.__puppyAnalyser);
    if (!ctx || !analyser) return 'no analyser attached';
    const data = new Float32Array(analyser.fftSize);
    let peak = 0, sum = 0, frames = 0;
    for (let i = 0; i < 30; i++) {
      analyser.getFloatTimeDomainData(data);
      for (const v of data) { peak = Math.max(peak, Math.abs(v)); sum += v * v; frames++; }
      await new Promise(r => setTimeout(r, 40));
    }
    return JSON.stringify({peak: +peak.toFixed(4), rms: +Math.sqrt(sum / frames).toFixed(4), state: ctx.state, gain: window.__puppyGainValue});
  })()`));

  log('--- each preset ---');
  log(await evaluate(`(async () => {
    const sel = document.getElementById('tone-preset');
    const analyser = window.__puppyAnalyser;
    const ctx = window.__puppyAudioProbe;
    const data = new Float32Array(analyser.fftSize);
    const rows = [];
    for (const option of [...sel.options]) {
      sel.value = option.value;
      sel.dispatchEvent(new Event('change'));
      await new Promise(r => setTimeout(r, 2600));
      let peak = 0;
      for (let i = 0; i < 14; i++) {
        document.getElementById('play-note').click();
        for (let j = 0; j < 4; j++) {
          analyser.getFloatTimeDomainData(data);
          for (const v of data) peak = Math.max(peak, Math.abs(v));
          await new Promise(r => setTimeout(r, 18));
        }
      }
      rows.push({
        id: option.value,
        label: option.textContent,
        status: document.getElementById('tone-status').textContent,
        peak: +peak.toFixed(4),
        db: peak ? +(20 * Math.log10(peak)).toFixed(1) : -120,
      });
    }
    return JSON.stringify(rows, null, 1);
  })()`));

  log('--- console ---');
  log(logs.length ? logs.join('\n') : '(none)');

  socket.close();
  chrome.kill('SIGKILL');
  process.exitCode = 0;
})().catch(error => {
  log('HARNESS FAILED', error.message);
  chrome.kill('SIGKILL');
  process.exitCode = 1;
});