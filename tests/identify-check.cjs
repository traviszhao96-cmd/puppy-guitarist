'use strict';
// Pins the fallback identifier's decisions on real audio.
//
// The capture and the preview download are stubbed, but the audio behind them
// is real: a five second slice cut from one specific release, and a pool of
// same-titled releases. What is under test is the part that decides - the
// chroma comparison, the accept threshold, the ambiguity margin - not the
// plumbing that happens to need a Mac with NetEase open.
//
// Fixtures are built once by tests/make-identify-fixtures.cjs and cached in
// /tmp, because re-downloading thirty previews per run is not worth anyone's
// time.

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {execFileSync} = require('node:child_process');

const root = path.resolve(__dirname, '..');
const fixtureDir = '/tmp/identify-fixtures';
const rate = 11025;

function pcm(file) {
  const out = '/tmp/identify.pcm';
  execFileSync('ffmpeg', ['-v', 'quiet', '-y', '-i', file, '-ac', '1', '-ar', String(rate), '-f', 'f32le', out]);
  const buffer = fs.readFileSync(out);
  return new Float32Array(buffer.buffer, buffer.byteOffset, buffer.length / 4);
}

const sandbox = {Float64Array, Float32Array, Math, console, setTimeout, Promise, AbortController, atob, Blob, Uint8Array};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
for (const file of ['solo-chroma.js', 'solo-capture.js', 'solo-identify.js']) {
  vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), sandbox, {filename: file});
}

const index = new Map(Object.entries(JSON.parse(fs.readFileSync(path.join(fixtureDir, 'index.json'), 'utf8'))));
const decoded = new Map();

class OfflineAudioContextShim {
  async decodeAudioData(buffer) {
    const tag = Buffer.from(new Uint8Array(buffer)).toString('latin1').slice(0, 200);
    const match = /PUPPY:([^\u0000]+)/.exec(tag);
    if (!match) throw new Error('fixture tag missing');
    const key = match[1];
    if (!decoded.has(key)) {
      const samples = pcm(path.join(fixtureDir, index.get(key)));
      decoded.set(key, samples);
    }
    const samples = decoded.get(key);
    return {
      length: samples.length,
      sampleRate: rate,
      numberOfChannels: 1,
      duration: samples.length / rate,
      getChannelData: () => samples,
    };
  }
}
sandbox.OfflineAudioContext = OfflineAudioContextShim;

let captureKey = null;
let captureCalls = 0;
sandbox.SoloCapture = {
  captureNetease({onEvent, seconds}) {
    captureCalls++;
    onEvent?.({type: 'connecting'});
    onEvent?.({type: 'progress', seconds: seconds / 2, heard: true, levelDb: -18});
    const samples = pcm(path.join(fixtureDir, index.get(captureKey)));
    const bytes = Buffer.concat([
      Buffer.from(`PUPPY:${captureKey}\u0000`, 'latin1'),
      Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength),
    ]);
    return Promise.resolve(new Blob([bytes]));
  },
};

sandbox.fetch = async url => {
  const key = String(url);
  if (!index.has(key)) return {ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0)};
  const samples = pcm(path.join(fixtureDir, index.get(key)));
  const bytes = Buffer.concat([
    Buffer.from(`PUPPY:${key}\u0000`, 'latin1'),
    Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength),
  ]);
  return {
    ok: true,
    status: 200,
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length),
  };
};

const {identify, captureIssues} = sandbox.SoloIdentify;
const check = (label, condition, extra = '') => {
  if (!condition) throw new Error(`FAIL ${label}${extra ? ` (${extra})` : ''}`);
  console.log(`ok   ${label}${extra ? ` · ${extra}` : ''}`);
};

const pool = JSON.parse(fs.readFileSync(path.join(fixtureDir, 'pool.json'), 'utf8'));
const quiet = {onStatus() {}};

(async () => {
  // 1. The excerpted release is in the pool, so it has to win - and by enough of
  //    a margin to be accepted without a human deciding.
  captureKey = pool.truth.key;
  const exact = await identify({candidates: pool.candidates, ...quiet});
  check('one capture per identification', captureCalls === 1);
  check('correct release accepted', exact.accept === true,
    JSON.stringify({reason: exact.reason, top: exact.scored?.slice(0, 3).map(row => row.score.toFixed(3))}));
  check('correct release ranked first', exact.scored[0].duration === pool.truth.duration,
    `${exact.scored[0].duration}s vs truth ${pool.truth.duration}s`);
  // The truth sits mid-ranking in the pool on purpose: agreeing with a list that
  // already put it first would not prove the audio settled anything.
  check('audio overrode the text ranking', pool.truth.index > 0,
    `text rank #${pool.truth.index} -> fingerprint rank #0`);
  const margin = exact.scored[0].score - exact.scored[1].score;
  check('margin clears the ambiguity gate', margin >= .10, margin.toFixed(3));

  // 2. A capture from a release that is not in the pool must not be accepted
  //    just because it is the closest thing available. "Nothing here matches" is
  //    a real answer; guessing wrong is worse than leaving the manual list.
  if (pool.outsider) {
    captureKey = pool.outsider.key;
    const outsider = await identify({candidates: pool.candidates, ...quiet});
    check('outsider capture refused', outsider.accept === false,
      JSON.stringify({reason: outsider.reason, best: outsider.scored?.[0]?.score.toFixed(3)}));
    check('refusal is on weak evidence', outsider.reason === 'weak');
  };

  // 3. Two identically strong references is also a refusal: the fingerprint
  //    cannot separate them, so it must not pick one and call it confirmed.
  captureKey = pool.truth.key;
  const ambiguous = await identify({
    candidates: pool.candidates.map((candidate, index) =>
      index < 2 ? {...candidate, preview: pool.truth.key} : {...candidate, preview: null}),
    ...quiet,
  });
  check('duplicate references refused as ambiguous', ambiguous.accept === false,
    JSON.stringify({reason: ambiguous.reason, top: ambiguous.scored?.slice(0, 2).map(row => row.score.toFixed(3))}));

  // 4. A silent capture carries no pitch content, so the honest answer is that
  //    there is nothing to compare rather than a low-confidence win.
  captureKey = pool.silence.key;
  const silence = await identify({candidates: pool.candidates, ...quiet});
  check('silent capture reported as such', silence.reason === 'silent', String(silence.reason));

  console.log(`\npool: ${pool.candidates.length} candidates, truth = ${pool.truth.duration}s`);
  console.log('capture issues mapped:', Object.keys(captureIssues).length);
})().catch(error => {
  console.log(error.message);
  process.exitCode = 1;
});