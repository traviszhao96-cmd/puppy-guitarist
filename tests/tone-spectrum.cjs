'use strict';
// Nine presets that measure identically on loudness still need to SOUND
// different. This compares their spectra band by band so a new preset that is
// just a volume knob gets caught.
const fs = require('node:fs');
const {spawn} = require('node:child_process');
const http = require('node:http');
const PORT = 9395;
const LOG = '/tmp/tone-spectrum.log';
fs.writeFileSync(LOG, '');
const log = (...p) => fs.appendFileSync(LOG, p.join(' ') + '\n');
const wait = ms => new Promise(r => setTimeout(r, ms));
const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  `--remote-debugging-port=${PORT}`, '--headless=new', '--no-sandbox',
  '--autoplay-policy=no-user-gesture-required', '--disable-gpu', '--no-first-run',
  `--user-data-dir=/tmp/puppy-spectrum`, 'about:blank'], {stdio: 'ignore'});
function getJSON(path) { return new Promise((res, rej) => { http.get({host:'127.0.0.1', port:PORT, path}, r => { let b=''; r.on('data', c=>b+=c); r.on('end', ()=>{try{res(JSON.parse(b))}catch(e){rej(e)}}); }).on('error', rej); }); }
(async () => {
  let page;
  for (let i=0;i<40;i++) { try { const l = await getJSON('/json'); page = l.find(x=>x.type==='page'); if (page?.webSocketDebuggerUrl) break; } catch {} await wait(250); }
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res, {once:true}); ws.addEventListener('error', ()=>rej(new Error('x')), {once:true}); });
  let id = 1; const pend = new Map();
  ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } });
  const send = (method, params={}) => new Promise((res, rej) => { const i = id++; const t = setTimeout(()=>rej(new Error('timeout '+method)), 40000); pend.set(i, m => { clearTimeout(t); res(m); }); ws.send(JSON.stringify({id:i, method, params})); });
  const evaluate = async expr => { const r = await send('Runtime.evaluate', {expression: expr, awaitPromise: true, returnByValue: true}); if (r.result?.exceptionDetails) return {error: r.result.exceptionDetails.exception?.description}; return r.result?.result?.value; };
  await send('Page.addScriptToEvaluateOnNewDocument', {source: `(() => {
    const connect = AudioNode.prototype.connect;
    AudioNode.prototype.connect = function (target, ...rest) {
      const ctx = this.context;
      if (target && target === ctx.destination) {
        if (!window.__specAnalyser) {
          const a = ctx.createAnalyser(); a.fftSize = 8192; a.smoothingTimeConstant = 0;
          window.__specAnalyser = a; window.__specAudio = ctx;
          connect.call(this, a); return connect.call(a, target, ...rest);
        }
        return connect.call(this, window.__specAnalyser);
      }
      return connect.call(this, target, ...rest);
    };
  })();`});
  await send('Runtime.enable'); await send('Page.enable');
  await send('Page.navigate', {url: 'http://127.0.0.1:8769/solo-lab.html'});
  await wait(4000);
  await evaluate(`document.getElementById('start').click()`);
  await wait(3000);
  const bands = [80, 160, 315, 630, 1250, 2500, 5000, 10000];
  const scan = async () => evaluate(`(async () => {
    const ctx = window.__specAudio; const an = window.__specAnalyser;
    const freq = new Float32Array(an.frequencyBinCount);
    const binHz = ctx.sampleRate / an.fftSize;
    const bands = ${JSON.stringify(bands)};
    const sums = new Array(bands.length).fill(0); let frames = 0;
    const button = document.getElementById('play-note');
    for (let i = 0; i < 10; i++) {
      button.click();
      for (let j = 0; j < 6; j++) {
        an.getFloatFrequencyData(freq);
        for (let b = 0; b < bands.length; b++) {
          const lo = Math.round(bands[b] * 0.72 / binHz), hi = Math.round(bands[b] * 1.4 / binHz);
          let peak = -Infinity;
          for (let k = lo; k <= hi && k < freq.length; k++) if (freq[k] > peak) peak = freq[k];
          if (Number.isFinite(peak)) sums[b] += peak;
        }
        frames++;
        await new Promise(r => setTimeout(r, 20));
      }
    }
    return JSON.stringify(sums.map(s => +(s / frames).toFixed(1)));
  })()`);
  const presets = JSON.parse(await evaluate(`JSON.stringify([...document.getElementById('tone-preset').options].map(o => ({id: o.value, label: o.textContent})))`));
  const rows = [];
  for (const preset of presets) {
    await evaluate(`(() => { const s = document.getElementById('tone-preset'); s.value = ${JSON.stringify(preset.id)}; s.dispatchEvent(new Event('change')); })()`);
    await wait(3200);
    const spectrum = JSON.parse(await scan());
    rows.push({id: preset.id, label: preset.label, spectrum});
    log(`${preset.id.padEnd(9)} ${spectrum.map(v => String(v).padStart(6)).join(' ')}`);
  }
  log(`bands: ${bands.join(' ')} Hz`);
  // Relative spectrum: normalise each row to its own mean, so loudness drops out
  // and only the SHAPE is compared.
  const shapes = rows.map(row => {
    const mean = row.spectrum.reduce((a, b) => a + b, 0) / row.spectrum.length;
    return {...row, shape: row.spectrum.map(v => v - mean)};
  });
  log('--- pair distance (dB, higher = more distinct) ---');
  const dist = (a, b) => Math.sqrt(a.reduce((sum, v, i) => sum + (v - b[i]) ** 2, 0) / a.length);
  let closest = {d: Infinity};
  for (let i = 0; i < shapes.length; i++) for (let j = i + 1; j < shapes.length; j++) {
    const d = +dist(shapes[i].shape, shapes[j].shape).toFixed(2);
    if (d < closest.d) closest = {d, a: shapes[i].id, b: shapes[j].id};
  }
  log(`closest pair: ${closest.a} vs ${closest.b} at ${closest.d} dB`);
  for (const row of rows) log(`${row.id}: ${row.label}`);
  ws.close(); chrome.kill('SIGKILL'); process.exitCode = 0;
})().catch(e => { log('FAIL', e.message); chrome.kill('SIGKILL'); process.exitCode = 1; });
