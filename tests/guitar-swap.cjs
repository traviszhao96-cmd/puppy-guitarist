'use strict';
// Verifies the guitar picker actually swaps the drawing AND the pickup sample,
// and that an explicit preset instrument still wins over the guitar.
const fs = require('node:fs');
const {spawn} = require('node:child_process');
const http = require('node:http');
const PORT = 9397;
const LOG = '/tmp/guitar-swap.log';
fs.writeFileSync(LOG, '');
const log = (...p) => fs.appendFileSync(LOG, p.join(' ') + '\n');
const wait = ms => new Promise(r => setTimeout(r, ms));
const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  `--remote-debugging-port=${PORT}`, '--headless=new', '--no-sandbox',
  '--autoplay-policy=no-user-gesture-required', '--disable-gpu', '--no-first-run',
  `--user-data-dir=/tmp/puppy-gswap`, 'about:blank'], {stdio: 'ignore'});
function getJSON(path) { return new Promise((res, rej) => { http.get({host:'127.0.0.1', port:PORT, path}, r => { let b=''; r.on('data', c=>b+=c); r.on('end', ()=>{try{res(JSON.parse(b))}catch(e){rej(e)}}); }).on('error', rej); }); }
(async () => {
  let page;
  for (let i=0;i<40;i++) { try { const l = await getJSON('/json'); page = l.find(x=>x.type==='page'); if (page?.webSocketDebuggerUrl) break; } catch {} await wait(250); }
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res, {once:true}); ws.addEventListener('error', ()=>rej(new Error('x')), {once:true}); });
  let id = 1; const pend = new Map(); const errors = [];
  ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description ?? 'exception'); });
  const send = (method, params={}) => new Promise((res, rej) => { const i = id++; const t = setTimeout(()=>rej(new Error('timeout '+method)), 40000); pend.set(i, m => { clearTimeout(t); res(m); }); ws.send(JSON.stringify({id:i, method, params})); });
  const evaluate = async expr => { const r = await send('Runtime.evaluate', {expression: expr, awaitPromise: true, returnByValue: true}); if (r.result?.exceptionDetails) return {error: r.result.exceptionDetails.exception?.description}; return r.result?.result?.value; };
  await send('Runtime.enable'); await send('Page.enable');
  await send('Page.navigate', {url: 'http://127.0.0.1:8769/solo-lab.html'});
  await wait(4500);
  log('--- picker ---');
  log(await evaluate(`JSON.stringify({
    options: [...document.getElementById('guitar-model').options].map(o => o.value),
    selected: document.getElementById('guitar-model').value,
    hint: document.getElementById('guitar-hint').textContent,
    hasSetGuitar: typeof window.KuroGuitar.setGuitar,
    active: window.KuroGuitar.guitarFile(),
  })`));
  await evaluate(`document.getElementById('start').click()`);
  await wait(3000);
  const pick = async (file) => {
    const result = await evaluate(`(async () => {
      const s = document.getElementById('guitar-model');
      s.value = ${JSON.stringify(file)};
      s.dispatchEvent(new Event('change'));
      await new Promise(r => setTimeout(r, 2400));
      return JSON.stringify({
        active: window.KuroGuitar.guitarFile(),
        hint: document.getElementById('guitar-hint').textContent,
        status: document.getElementById('tone-status').textContent,
      });
    })()`);
    return JSON.parse(result);
  };
  log('--- swaps ---');
  for (const file of ['silver-sky-blue', 'telecaster-1951', 'stratocaster-black']) {
    const r = await pick(file);
    log(`${file.padEnd(30)} active=${r.active}  bank=${r.status}`);
  }
  // A preset that names its own pickup should ignore the guitar family.
  await evaluate(`(() => { const s = document.getElementById('guitar-model'); s.value = 'telecaster-candy-apple-red'; s.dispatchEvent(new Event('change')); })()`);
  await wait(2200);
  await evaluate(`(() => { const p = document.getElementById('tone-preset'); p.value = 'texas'; p.dispatchEvent(new Event('change')); })()`);
  await wait(2800);
  log('--- preset override (texas = stratNeck) ---');
  log(await evaluate(`JSON.stringify({guitar: document.getElementById('guitar-model').value, status: document.getElementById('tone-status').textContent})`));
  log(`no page exceptions: ${errors.length === 0 ? 'PASS' : 'FAIL ' + errors.join(' | ')}`);
  ws.close(); chrome.kill('SIGKILL'); process.exitCode = 0;
})().catch(e => { log('FAIL', e.message); chrome.kill('SIGKILL'); process.exitCode = 1; });
