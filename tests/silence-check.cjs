'use strict';
const fs = require('node:fs');
const {spawn} = require('node:child_process');
const http = require('node:http');
const PORT = 9391;
const LOG = '/tmp/silence.log';
fs.writeFileSync(LOG, '');
const log = (...p) => fs.appendFileSync(LOG, p.join(' ') + '\n');
const wait = ms => new Promise(r => setTimeout(r, ms));
const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  `--remote-debugging-port=${PORT}`, '--headless=new', '--no-sandbox',
  '--autoplay-policy=no-user-gesture-required', '--disable-gpu', '--no-first-run',
  `--user-data-dir=/tmp/puppy-silence`, 'about:blank'], {stdio: 'ignore'});
function getJSON(path) { return new Promise((res, rej) => { http.get({host:'127.0.0.1', port:PORT, path}, r => { let b=''; r.on('data', c=>b+=c); r.on('end', ()=>{try{res(JSON.parse(b))}catch(e){rej(e)}}); }).on('error', rej); }); }
(async () => {
  let page;
  for (let i=0;i<40;i++) { try { const l = await getJSON('/json'); page = l.find(x=>x.type==='page'); if (page?.webSocketDebuggerUrl) break; } catch {} await wait(250); }
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res, {once:true}); ws.addEventListener('error', ()=>rej(new Error('x')), {once:true}); });
  let id = 1; const pend = new Map();
  ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } });
  const send = (method, params={}) => new Promise((res, rej) => { const i = id++; const t = setTimeout(()=>rej(new Error('timeout '+method)), 30000); pend.set(i, m => { clearTimeout(t); res(m); }); ws.send(JSON.stringify({id:i, method, params})); });
  const evaluate = async expr => { const r = await send('Runtime.evaluate', {expression: expr, awaitPromise: true, returnByValue: true}); return r.result?.result?.value; };
  await send('Page.addScriptToEvaluateOnNewDocument', {source: `(() => {
    const patch = () => {
      const connect = AudioNode.prototype.connect;
      AudioNode.prototype.connect = function (target, ...rest) {
        const ctx = this.context;
        if (target && target === ctx.destination) {
          if (!window.__puppyAnalyser) {
            const a = ctx.createAnalyser(); a.fftSize = 2048;
            window.__puppyAnalyser = a; window.__puppyAudioProbe = ctx;
            connect.call(this, a); return connect.call(a, target, ...rest);
          }
          return connect.call(this, window.__puppyAnalyser);
        }
        return connect.call(this, target, ...rest);
      };
    };
    patch();
  })();`});
  await send('Runtime.enable'); await send('Page.enable');
  await send('Page.navigate', {url: 'http://127.0.0.1:8769/solo-lab.html'});
  await wait(4000);
  log('backing =', await evaluate(`document.getElementById('backing').value`));
  await evaluate(`document.getElementById('start').click()`);
  await wait(3500);
  // No keystrokes at all: this is the "background keeps moving but silent" case.
  log(await evaluate(`(async () => {
    const ctx = window.__puppyAudioProbe;
    const an = window.__puppyAnalyser;
    const buf = new Float32Array(an.fftSize);
    let peak = 0, sum = 0, n = 0;
    const t0 = ctx.currentTime;
    while (ctx.currentTime - t0 < 3.2) {
      an.getFloatTimeDomainData(buf);
      for (const v of buf) { const a = Math.abs(v); if (a > peak) peak = a; sum += v * v; n++; }
      await new Promise(r => setTimeout(r, 35));
    }
    return JSON.stringify({peak: Number(peak.toFixed(4)), rms: Number(Math.sqrt(sum/n).toFixed(4)), state: ctx.state});
  })()`));
  ws.close(); chrome.kill('SIGKILL'); process.exitCode = 0;
})().catch(e => { log('FAIL', e.message); chrome.kill('SIGKILL'); process.exitCode = 1; });
