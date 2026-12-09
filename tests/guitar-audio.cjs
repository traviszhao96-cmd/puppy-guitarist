'use strict';
// Proves the swap changes the SOUND, not just the label: same preset, same lick,
// three guitar families, compare the measured spectrum.
const fs = require('node:fs');
const {spawn} = require('node:child_process');
const http = require('node:http');
const PORT = 9399;
const LOG = '/tmp/guitar-audio.log';
fs.writeFileSync(LOG, '');
const log = (...p) => fs.appendFileSync(LOG, p.join(' ') + '\n');
const wait = ms => new Promise(r => setTimeout(r, ms));
const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  `--remote-debugging-port=${PORT}`, '--headless=new', '--no-sandbox',
  '--autoplay-policy=no-user-gesture-required', '--disable-gpu', '--no-first-run',
  `--user-data-dir=/tmp/puppy-gaudio`, 'about:blank'], {stdio: 'ignore'});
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
        if (!window.__a) { const a = ctx.createAnalyser(); a.fftSize = 8192; a.smoothingTimeConstant = 0; window.__a = a; window.__c = ctx; connect.call(this, a); return connect.call(a, target, ...rest); }
        return connect.call(this, window.__a);
      }
      return connect.call(this, target, ...rest);
    };
  })();`});
  await send('Runtime.enable'); await send('Page.enable');
  await send('Page.navigate', {url: 'http://127.0.0.1:8769/solo-lab.html'});
  await wait(4500);
  await evaluate(`(() => { const p=document.getElementById('tone-preset'); p.value='classic'; p.dispatchEvent(new Event('change')); })()`);
  await wait(3000);
  await evaluate(`document.getElementById('start').click()`);
  await wait(3000);
  const bands = [80,160,315,630,1250,2500,5000];
  const measure = () => evaluate(`(async () => {
    const ctx = window.__c, an = window.__a;
    const freq = new Float32Array(an.frequencyBinCount);
    const binHz = ctx.sampleRate / an.fftSize;
    const bands = ${JSON.stringify(bands)};
    const sums = new Array(bands.length).fill(0); let frames = 0;
    const b = document.getElementById('play-note');
    for (let i = 0; i < 10; i++) {
      b.click();
      for (let j = 0; j < 6; j++) {
        an.getFloatFrequencyData(freq);
        for (let k = 0; k < bands.length; k++) {
          const lo = Math.round(bands[k]*0.72/binHz), hi = Math.round(bands[k]*1.4/binHz);
          let peak = -Infinity;
          for (let q = lo; q <= hi && q < freq.length; q++) if (freq[q] > peak) peak = freq[q];
          if (Number.isFinite(peak)) sums[k] += peak;
        }
        frames++;
        await new Promise(r => setTimeout(r, 20));
      }
    }
    return JSON.stringify({spectrum: sums.map(v => +(v/frames).toFixed(1)), status: document.getElementById('tone-status').textContent});
  })()`);
  const rows = [];
  for (const file of ['stratocaster-sunburst','silver-sky-blue','telecaster-1951']) {
    await evaluate(`(() => { const s=document.getElementById('guitar-model'); s.value=${JSON.stringify(file)}; s.dispatchEvent(new Event('change')); })()`);
    await wait(3000);
    const r = JSON.parse(await measure());
    rows.push({file, ...r});
    log(`${file.padEnd(24)} ${r.spectrum.map(v=>String(v).padStart(7)).join(' ')}`);
    log(`${' '.repeat(24)} ${r.status}`);
  }
  log(`bands: ${bands.join(' ')} Hz`);
  const norm = rows.map(r => { const m = r.spectrum.reduce((a,b)=>a+b,0)/r.spectrum.length; return {...r, shape: r.spectrum.map(v=>v-m)}; });
  const dist = (a,b) => +Math.sqrt(a.reduce((s,v,i)=>s+(v-b[i])**2,0)/a.length).toFixed(2);
  log('--- shape distance (dB) ---');
  log(`strat vs silverSky : ${dist(norm[0].shape, norm[1].shape)}`);
  log(`strat vs tele      : ${dist(norm[0].shape, norm[2].shape)}`);
  log(`silverSky vs tele  : ${dist(norm[1].shape, norm[2].shape)}`);
  ws.close(); chrome.kill('SIGKILL'); process.exitCode = 0;
})().catch(e => { log('FAIL', e.message); chrome.kill('SIGKILL'); process.exitCode = 1; });
