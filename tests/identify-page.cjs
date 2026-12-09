'use strict';
// Drives the fallback identify button on the real page.
//
// The capture helper and the candidate previews are replaced with fixture audio
// at the network boundary, because the alternative is requiring a Mac with
// NetEase playing a specific recording to run a regression. Everything above
// that boundary - the button wiring, the status text, the score labels, the
// adopt-on-success path - is the shipping code.
//
// Two runs are exercised: one where the fixture is the recording the pool
// contains, and one where it is not. The second matters as much as the first:
// the identifier must say "I cannot confirm this" rather than promote whichever
// candidate scored highest.

const fs = require('node:fs');
const {spawn} = require('node:child_process');
const http = require('node:http');

const PORT = Number(process.env.PORT_DEBUG || 9383);
const PAGE = 'http://127.0.0.1:8769/solo-lab.html';
const LOG = '/tmp/identify-page.log';
const FIXTURES = '/tmp/identify-fixtures';

if (!fs.existsSync(`${FIXTURES}/pool.json`)) {
  console.log('missing fixtures: run node tests/make-identify-fixtures.cjs first');
  process.exit(1);
}
const pool = JSON.parse(fs.readFileSync(`${FIXTURES}/pool.json`, 'utf8'));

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
  `--user-data-dir=/tmp/puppy-identify-${PORT}`,
  'about:blank',
], {stdio: 'ignore'});

const getJSON = path => new Promise((resolve, reject) => {
  http.get({host: '127.0.0.1', port: PORT, path}, response => {
    let body = '';
    response.on('data', chunk => (body += chunk));
    response.on('end', () => { try { resolve(JSON.parse(body)); } catch (error) { reject(error); } });
  }).on('error', reject);
});

// The page asks for base64 WAV over a streaming NDJSON response. Building the
// same shape here keeps the client upload path untouched.
function wavBase64(file) {
  const {execFileSync} = require('node:child_process');
  const wav = `${FIXTURES}/capture.wav`;
  execFileSync('ffmpeg', ['-v', 'quiet', '-y', '-i', `${FIXTURES}/${file}`, '-ac', '1', '-ar', '44100', wav]);
  return fs.readFileSync(wav).toString('base64');
}

(async () => {
  let page;
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      const list = await getJSON('/json');
      page = list.find(entry => entry.type === 'page');
      if (page?.webSocketDebuggerUrl) break;
    } catch {}
    await wait(250);
  }
  if (!page) throw new Error('chrome did not expose a page');

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, {once: true});
    ws.addEventListener('error', () => reject(new Error('websocket failed')), {once: true});
  });

  let id = 1;
  const pending = new Map();
  const errors = [];
  ws.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      pending.get(message.id)(message);
      pending.delete(message.id);
    }
    if (message.method === 'Runtime.exceptionThrown') {
      errors.push(message.params.exceptionDetails.exception?.description ?? 'exception');
    }
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const current = id++;
    const timer = setTimeout(() => reject(new Error(`timeout ${method}`)), 120000);
    pending.set(current, message => { clearTimeout(timer); resolve(message); });
    ws.send(JSON.stringify({id: current, method, params}));
  });
  const evaluate = async expression => {
    const response = await send('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true});
    const details = response.result?.exceptionDetails;
    if (details) return {error: details.exception?.description ?? details.text};
    return response.result?.result?.value;
  };

  // The pool is served from the resolver's own shape, and only in the state this
  // feature exists for: the song was found but the recording could not be
  // confirmed, so the durations disagree and the page hands the choice to the
  // user. Anything better than that never shows the candidate list at all.
  const draft = JSON.stringify({
    input: {title: pool.input.title, artist: pool.input.artist, duration: 368},
    match: {
      title: pool.input.title, artist: pool.input.artist, album: '', duration: 260,
      year: null, cover: null, preview: null, store: 'us', origin: 'itunes', id: 1,
      evidence: {title: 1, artist: 1, duration: 0, score: .81},
    },
    bpm: null, key: null, confidence: 'version-unconfirmed', reason: 'version-unconfirmed',
    candidates: pool.candidates.map(row => ({...row, preview: `https://fixture.local/${row.preview}`})),
  });

  // The previews are served over loopback so the download path under test is a
  // real fetch rather than an injected shortcut. The route only exists while
  // this harness runs.
  const fixtureServer = http.createServer((request, response) => {
    const name = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname.slice(1));
    const file = `${FIXTURES}/${name}`;
    if (!/^[a-z0-9.\-]+$/i.test(name) || !fs.existsSync(file)) {
      response.statusCode = 404;
      response.end('missing');
      return;
    }
    response.setHeader('Content-Type', 'audio/mp4');
    // The page is served from 8769, so these previews are cross-origin. The real
    // stores all send this header, and without it the fetch fails before the
    // decoder ever sees a byte.
    response.setHeader('Access-Control-Allow-Origin', '*');
    response.end(fs.readFileSync(file));
  });
  await new Promise(resolve => fixtureServer.listen(0, '127.0.0.1', resolve));
  const fixtureOrigin = `http://127.0.0.1:${fixtureServer.address().port}`;
  const resolvePayload = JSON.stringify(JSON.parse(draft), (key, value) =>
    typeof value === 'string' && value.startsWith('https://fixture.local/')
      ? `${fixtureOrigin}/${value.slice('https://fixture.local/'.length)}`
      : value);

  await send('Page.addScriptToEvaluateOnNewDocument', {
    source: `
      (() => {
        const realFetch = window.fetch.bind(window);
        const resolvePayload = ${JSON.stringify(resolvePayload)};
        // Which fixture the "capture" returns. Swapped per run from the outside.
        window.__captureFixture = ${JSON.stringify(pool.truth.key)};
        window.fetch = async (input, init) => {
          const url = typeof input === 'string' ? input : input.url;
          if (url.includes('/api/track/now')) {
            return new Response(JSON.stringify({
              pid: 1, player: 'NetEase Music', source: 'accessibility', state: 'playing',
              title: 'Crossroads', artist: 'Eric Clapton', duration: '06:08', elapsed: '00:38',
            }), {status: 200, headers: {'Content-Type': 'application/json'}});
          }
          if (url.includes('/api/track/resolve')) {
            return new Response(resolvePayload, {status: 200, headers: {'Content-Type': 'application/json'}});
          }
          if (url.includes('/api/solo-audio/netease')) {
            const wav = window.__captureWav;
            const line = JSON.stringify({type: 'audio', wav}) + '\\n';
            const stream = new ReadableStream({
              start(controller) {
                controller.enqueue(new TextEncoder().encode(line));
                controller.close();
              },
            });
            return new Response(stream, {status: 200, headers: {'Content-Type': 'application/x-ndjson'}});
          }
          return realFetch(input, init);
        };
      })();
    `,
  });

  await send('Runtime.enable');
  await send('Page.enable');
  await send('Page.navigate', {url: PAGE});
  await wait(2500);
  // The resolver is stubbed, so the candidate list appears on the first poll.
  await wait(4000);

  log('--- candidate list before identifying ---');
  const before = await evaluate(`JSON.stringify({
    shown: !document.getElementById('now-candidates').hidden,
    buttonShown: !document.getElementById('now-identify').hidden,
    buttonLabel: document.getElementById('now-identify').textContent,
    count: document.querySelectorAll('#now-candidate-list li').length,
  })`);
  log(before);
  const beforeState = JSON.parse(before);
  if (!beforeState.shown || !beforeState.buttonShown) {
    log('FAIL the identify button is not offered on the candidate list');
    throw new Error('identify button missing');
  }

  async function runFixture(fixtureKey, label) {
    await evaluate(`window.__captureWav = ${JSON.stringify(wavBase64(fixtureKey))}; true`);
    await evaluate(`document.getElementById('now-identify').click(); true`);
    const deadline = Date.now() + 90000;
    let settled = {busy: true};
    // Adopting a confirmed match closes the list, so the scored rows only exist
    // in the window between scoring and adopting. Watch for them rather than
    // reading the page once at the end.
    let scoredRows = null;
    while (Date.now() < deadline) {
      await wait(250);
      const snapshot = JSON.parse(await evaluate(`JSON.stringify({
        busy: document.getElementById('now-identify').disabled,
        label: document.getElementById('now-identify').textContent,
        status: document.getElementById('now-status').textContent,
        shown: !document.getElementById('now-candidates').hidden,
        facts: [...document.querySelectorAll('#now-candidate-list li')].map(li => li.querySelector('.facts').textContent),
        badge: document.getElementById('now-confidence').textContent,
        source: document.getElementById('now-source').textContent,
      })`));
      if (!scoredRows && snapshot.facts.some(facts => facts.includes('声音匹配'))) scoredRows = snapshot.facts;
      settled = snapshot;
      if (!settled.busy) break;
    }
    log(`--- ${label} ---`);
    log(JSON.stringify({...settled, scoredRows}, null, 1));
    return {...settled, scoredRows: scoredRows ?? settled.facts};
  }

  const hit = await runFixture(pool.truth.key, 'capture matches a pool member');
  if (!hit.scoredRows?.some(facts => facts.includes('声音匹配'))) {
    throw new Error(`scores were not painted next to the candidates: ${JSON.stringify(hit.scoredRows)}`);
  }
  if (hit.busy) throw new Error('identification never finished');
  log(`accepted: ${hit.status.includes('接管') ? 'yes' : 'no'} · badge ${hit.badge}`);

  // Second run: a capture the pool cannot contain. The candidate list has to
  // stay open and the status has to say the evidence was thin.
  const miss = await runFixture(pool.outsider.key, 'capture matches nothing in the pool');
  log(`refused: ${!miss.status.includes('接管') ? 'yes' : 'no'}`);

  log('--- assertions ---');
  const assertions = [
    ['scores appear next to candidates', hit.facts.some(facts => facts.includes('声音匹配'))],
    ['best candidate reordered first', /声音匹配 0\.\d\d/.test(hit.facts[0] ?? '')],
    ['confirmed capture adopts a version', hit.status.includes('接管') || hit.badge === '曲库已确认'],
    ['unmatched capture does not adopt', !miss.status.includes('接管')],
    ['unmatched capture keeps the list open', miss.shown === true],
    ['unmatched capture says the evidence is thin', /不够确认|没拉开差距/.test(miss.status)],
    ['no page exceptions', errors.length === 0],
  ];
  let failed = 0;
  for (const [label, pass] of assertions) {
    log(`${label}: ${pass ? 'PASS' : 'FAIL'}`);
    if (!pass) failed++;
  }
  if (errors.length) log(errors.join(' | '));

  ws.close();
  chrome.kill('SIGKILL');
  fixtureServer.close();
  process.exit(failed ? 1 : 0);
})().catch(error => {
  log('FAIL', error.message);
  chrome.kill('SIGKILL');
  process.exit(1);
});