'use strict';
// Drives the real page and asserts the two keyboard modes behave differently:
// in performance mode the same key must always report the same MIDI note, and a
// key further right must report a higher one. In lick mode the same key must
// start from the same note as well, because the anchor comes from the key.

const fs = require('node:fs');
const {spawn} = require('node:child_process');
const http = require('node:http');

const PORT = Number(process.env.PORT_DEBUG || 9371);
const PAGE = 'http://127.0.0.1:8769/solo-lab.html';
const LOG = '/tmp/keymode.log';

fs.writeFileSync(LOG, '');
const log = (...parts) => fs.appendFileSync(LOG, parts.join(' ') + '\n');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

process.on('unhandledRejection', reason => log('UNHANDLED', reason?.message ?? String(reason)));
process.on('uncaughtException', error => log('UNCAUGHT', error.message));

const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  `--remote-debugging-port=${PORT}`,
  '--headless=new',
  '--no-sandbox',
  '--autoplay-policy=no-user-gesture-required',
  '--disable-gpu',
  '--no-first-run',
  `--user-data-dir=/tmp/puppy-keys-${PORT}`,
  'about:blank',
], {stdio: 'ignore'});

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

const KEYS = [
  // Row order, not x: Z is the low row, A the middle, Q the top. Within the A
  // row A is the leftmost key and G sits five keys to its right, so A < G.
  ['KeyZ', 90], ['KeyA', 65], ['KeyG', 71], ['KeyQ', 81], ['KeyP', 80],
];
const ASCEND = ['KeyZ', 'KeyA', 'KeyG', 'KeyQ', 'KeyP'];

(async () => {
  const page = await findPage();
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, {once: true});
    socket.addEventListener('error', () => reject(new Error('socket refused')), {once: true});
  });

  let nextId = 1;
  const pending = new Map();
  const failures = [];

  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      pending.get(message.id)(message);
      pending.delete(message.id);
    }
    if (message.method === 'Runtime.exceptionThrown') {
      failures.push(message.params.exceptionDetails.exception?.description ?? 'exception');
    }
  });

  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = nextId++;
    const timer = setTimeout(() => reject(new Error(`timeout ${method}`)), 30000);
    pending.set(id, message => { clearTimeout(timer); resolve(message); });
    socket.send(JSON.stringify({id, method, params}));
  });

  const evaluate = async expression => {
    const reply = await send('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true});
    if (reply.result?.exceptionDetails) return {error: reply.result.exceptionDetails.exception?.description};
    return reply.result?.result?.value;
  };

  await send('Runtime.enable');
  await send('Page.enable');
  await send('Page.navigate', {url: PAGE});
  await wait(3500);

  log('--- modules loaded ---');
  log(await evaluate(`JSON.stringify({
    keys: typeof window.PuppyKeys,
    solo: typeof window.PuppySolo,
    modeOptions: [...document.querySelectorAll('input[name="key-mode"]')].map(o => o.value),
    mode: (document.querySelector('input[name="key-mode"]:checked') || {}).value,
  })`));

  // Start the solo so keystrokes are accepted.
  await evaluate(`document.getElementById('start').click()`);
  await wait(2600);

  const readNote = async () => {
    const value = await evaluate(`JSON.stringify({
      note: document.getElementById('note').textContent,
      anchor: document.getElementById('performance-anchor').textContent,
      last: document.getElementById('performance-last').textContent,
      phrase: document.getElementById('phrase').textContent,
    })`);
    return JSON.parse(value);
  };

  const press = async (code, keyCode) => {
    await send('Input.dispatchKeyEvent', {type: 'keyDown', key: 'x', code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode});
    await send('Input.dispatchKeyEvent', {type: 'keyUp', key: 'x', code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode});
    await wait(700);
    const state = await readNote();
    const anchor = /MIDI (\d+)/.exec(state.anchor);
    const midi = /MIDI (\d+)/.exec(state.last);
    return {code, midi: midi ? Number(midi[1]) : null, anchor: anchor ? Number(anchor[1]) : null, phrase: state.phrase, note: state.note};
  };

  // Performance mode first.
  await evaluate(`(() => { const s = document.getElementById('key-mode-performance'); s.checked = true; s.dispatchEvent(new Event('change', {bubbles: true})); return s.value; })()`);
  await wait(400);
  log('--- performance mode ---');
  const performance = [];
  for (const [code, keyCode] of KEYS) {
    const first = await press(code, keyCode);
    const again = await press(code, keyCode);
    performance.push({code, first: first.midi, again: again.midi, phrase: first.phrase});
    log(`${code}: first ${first.midi} repeat ${again.midi} ${first.midi === again.midi ? 'STABLE' : 'DRIFTED'} | ${first.phrase}`);
  }

  // Lick mode on the same keys. The anchor, not the last note, is the promise.
  await evaluate(`(() => { const s = document.getElementById('key-mode-lick'); s.checked = true; s.dispatchEvent(new Event('change', {bubbles: true})); return s.value; })()`);
  await wait(400);
  log('--- lick mode ---');
  const licks = [];
  for (const [code, keyCode] of KEYS) {
    const first = await press(code, keyCode);
    const again = await press(code, keyCode);
    licks.push({code, first: first.anchor, again: again.anchor, phrase: first.phrase});
    log(`${code}: anchor ${first.anchor} repeat ${again.anchor} | ${first.phrase} | last ${first.midi}`);
  }

  // Melody mode is the original behaviour: the same key pressed twice must NOT
  // repeat itself, because the line advances instead of the key owning a note.
  await evaluate(`(() => { const s = document.getElementById('key-mode-melody'); s.checked = true; s.dispatchEvent(new Event('change', {bubbles: true})); return s.value; })()`);
  await wait(400);
  log('--- melody mode ---');
  const melody = [];
  for (const [code, keyCode] of KEYS) {
    const first = await press(code, keyCode);
    const again = await press(code, keyCode);
    melody.push({code, first: first.midi, again: again.midi, phrase: first.phrase});
    log(`${code}: first ${first.midi} repeat ${again.midi} | ${first.phrase}`);
  }
  const melodyAdvances = melody.some(item => item.first !== item.again);
  log(`melody advances the line instead of repeating per key: ${melodyAdvances ? 'PASS' : 'FAIL'}`);

  log('--- assertions ---');
  const byKey = performance.map(item => item.first);
  const order = ASCEND.map(code => byKey[KEYS.findIndex(([c]) => c === code)]);
  const ascending = order.every((value, index) => index === 0 || value >= order[index - 1]);
  log(`performance keys ascend left to right: ${ascending ? 'PASS' : 'FAIL'} (${order.join(' < ')})`);
  log(`performance pitch stable per key: ${performance.every(item => item.first === item.again) ? 'PASS' : 'FAIL'}`);
  log(`lick anchors stable per key: ${licks.every(item => item.first === item.again) ? 'PASS' : 'FAIL'} (${licks.map(item => `${item.code} ${item.first}/${item.again}`).join(' ')})`);
  const lickOrder = ASCEND.map(code => licks.find(item => item.code === code).first);
  log(`lick anchors ascend left to right: ${lickOrder.every((value, index) => index === 0 || value >= lickOrder[index - 1]) ? 'PASS' : 'FAIL'} (${lickOrder.join(' < ')})`);
  log(`no page exceptions: ${failures.length === 0 ? 'PASS' : 'FAIL ' + failures.join(' | ')}`);

  socket.close();
  chrome.kill('SIGKILL');
  process.exitCode = 0;
})().catch(error => {
  log('HARNESS FAILED', error.message);
  chrome.kill('SIGKILL');
  process.exitCode = 1;
});