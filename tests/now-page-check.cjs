'use strict';
// Pins the control flow of solo-now.js: poll -> resolve -> paint, including the
// song change path and the transient playbar-less state a restarting player
// produces. Serves a scripted /api/track/now so this does not depend on
// whatever the desktop player happens to be doing.

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'solo-lab.html'), 'utf8');
const source = fs.readFileSync(path.join(root, 'solo-now.js'), 'utf8');

const script = [
  {title: '晴天', artist: '周杰倫', elapsed: '00:30', duration: '04:29', state: 'playing'},
  {title: '晴天', artist: '周杰倫', elapsed: '00:34', duration: '04:29', state: 'playing'},
  {title: '晴天', artist: '周杰倫', elapsed: '00:38', duration: '04:29', state: 'no-playbar'},
  {title: 'Get Lucky (feat. Pharrell Williams, Nile Rodgers)', artist: 'Daft Punk', elapsed: '00:05', duration: '04:08', state: 'playing'},
];
let cursor = 0;

const resolution = {
  晴天: {bpm: null, confidence: 'high', reason: 'matched', match: {title: '晴天', artist: '周杰倫', album: '葉惠美', year: '2003', duration: 270, store: 'tw', cover: null, preview: 'https://example.invalid/preview.m4a'}},
  'Get Lucky (feat. Pharrell Williams, Nile Rodgers)': {bpm: 116.13, confidence: 'medium', reason: 'matched', match: {title: 'Get Lucky', artist: 'Daft Punk', album: 'Random Access Memories', year: '2013', duration: 248, store: 'deezer', cover: null, preview: null}},
};

// Stands in for a real 30 second preview + a worker that names the key. The
// real decode path is covered by tests/preview-key-check.cjs offline; what is
// pinned here is that the page asks for it and paints the answer.
// Worker payload shape matches solo-analysis-worker.js: {key, bpm}.
const fakeKey = {key: {tonic: 7, mode: 'major'}, bpm: null};
let keyRequests = 0;

class OfflineAudioContextShim {
  constructor() {
    this.sampleRate = 11025;
  }
  async decodeAudioData() {
    keyRequests++;
    return {length: 11025 * 30, sampleRate: 11025, numberOfChannels: 1, getChannelData: () => new Float32Array(11025 * 30)};
  }
}
global.OfflineAudioContext = OfflineAudioContextShim;
global.Worker = class {
  constructor() {
    setTimeout(() => this.onmessage?.({data: fakeKey}), 0);
  }
  postMessage() {}
  terminate() {}
};
if (process.argv.includes('--raw-preview')) delete global.Worker;

const server = http.createServer((request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1');
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (url.pathname === '/api/track/now') {
    response.end(JSON.stringify(script[Math.min(cursor++, script.length - 1)]));
    return;
  }
  if (url.pathname === '/api/track/resolve') {
    const title = url.searchParams.get('title');
    response.end(JSON.stringify(resolution[title] ?? {reason: 'no-candidate', match: null, confidence: 'low'}));
    return;
  }
  response.statusCode = 404;
  response.end('{}');
});

const elements = new Map();
for (const [, id] of html.matchAll(/id="([^"]+)"/g)) {
  elements.set(id, {
    id,
    textContent: '',
    hidden: false,
    dataset: {},
    style: {},
    value: '',
    src: '',
    listeners: {},
    addEventListener(type, handler) {
      this.listeners[type] = handler;
    },
    dispatchEvent(event) {
      this.listeners[event.type]?.(event);
    },
  });
}

const events = [];
// The card moves on when the song changes, so capture the key text at the
// moment the first resolution lands instead of reading it at the end.
let keyAtFirstResolution = '';
global.document = {getElementById: id => elements.get(id) ?? null};
global.window = {
  addEventListener() {},
  dispatchEvent(event) {
    events.push(event);
  },
};
global.CustomEvent = class {
  constructor(type, options = {}) {
    this.type = type;
    this.detail = options.detail;
  }
};

const nativeFetch = global.fetch;
const address = () => `http://127.0.0.1:${server.address().port}`;
global.fetch = (input, options) => {
  // The preview stands in for the real 30 second m4a: the harness only cares
  // that the page fetches it and hands the bytes to the decoder.
  if (String(input).startsWith('https://example.invalid/')) {
    return Promise.resolve(new Response(new Uint8Array(2048), {status: 200, headers: {'Content-Type': 'audio/mp4'}}));
  }
  return nativeFetch(new URL(input, address()), options);
};

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const text = id => elements.get(id).textContent;
const check = (label, condition) => {
  if (!condition) throw new Error(`FAIL ${label}`);
  console.log(`ok   ${label}`);
};

server.listen(0, '127.0.0.1', async () => {
  new Function('window', 'document', 'setInterval', 'clearInterval', 'AbortController', source)(
    global.window, global.document, setInterval, clearInterval, global.AbortController,
  );
  const originalDispatch = global.window.dispatchEvent;
  global.window.dispatchEvent = event => {
    originalDispatch(event);
    if (event.type === 'solo-track-resolved' && !keyAtFirstResolution) {
      keyAtFirstResolution = text('now-key');
    }
  };
  try {
    // Four poll ticks at 2s each: first track, repeat, playbar gone, song change.
    await wait(9400);
    const resolved = events.filter(event => event.type === 'solo-track-resolved');
    check('resolution emitted once per identity', resolved.length === 1 || resolved.length === 2);
    check('song change repainted', resolved.length === 2);
    const last = resolved.at(-1).detail;
    check('second song carried library bpm', last.analysis.bpm === 116.13);
    check('bpm painted', text('now-bpm').includes('116'));
    check('album painted', text('now-album').includes('Random Access Memories'));
    check('progress painted', text('now-clock').includes('/'));
    check('watch engaged', text('now-watch').includes('停止'));
    check('preview was fetched for the key', keyRequests >= 1);
    check('key painted from preview', keyAtFirstResolution.includes('大调') || keyAtFirstResolution.includes('小调'));
    console.log('\nfinal card:');
    for (const id of ['now-title', 'now-artist', 'now-album', 'now-clock', 'now-bpm', 'now-key', 'now-status']) {
      console.log(`  ${id}: ${text(id)}`);
    }
  } catch (error) {
    console.log(error.message);
    console.log('\nfinal card:');
    for (const id of ['now-title', 'now-artist', 'now-clock', 'now-bpm', 'now-status']) {
      console.log(`  ${id}: ${text(id)}`);
    }
    process.exitCode = 1;
  } finally {
    server.close();
    // The page keeps its poll interval, so this harness has to end itself.
    process.exit(process.exitCode ?? 0);
  }
});