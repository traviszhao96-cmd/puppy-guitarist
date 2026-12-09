'use strict';
// Builds the audio fixtures for tests/identify-check.cjs.
//
// The pool is not hand-picked: it is whatever the real resolver returns for a
// title/artist with no duration, which is exactly the input the identifier gets
// in production when the player UI could not confirm a version. Picking the
// release history out of a catalogue by hand would let the matcher pass against
// a pool kinder than the one it meets in the wild.
//
// Run once. Downloads are cached under /tmp/identify-fixtures.

const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');

const dir = '/tmp/identify-fixtures';
const rate = 11025;
fs.mkdirSync(dir, {recursive: true});

// iTunes answers with 502 under load often enough that a single attempt makes
// the fixture build flaky. Three tries with a pause is enough in practice.
function search(term, {limit = 60, country = 'us'} = {}) {
  const query = new URLSearchParams({term, entity: 'song', limit: String(limit), country});
  let last = '';
  for (let attempt = 0; attempt < 3; attempt++) {
    const raw = execFileSync('curl', ['-s', 'https://itunes.apple.com/search?' + query],
      {maxBuffer: 1 << 24, encoding: 'utf8'});
    try {
      return JSON.parse(raw).results || [];
    } catch {
      last = raw.slice(0, 80);
      execFileSync('sleep', ['2']);
    }
  }
  throw new Error(`iTunes search failed: ${last}`);
}

const title = process.argv[2] || 'Crossroads';
const artist = process.argv[3] || 'Eric Clapton';

function resolve(...args) {
  const raw = execFileSync('python3', [path.join(__dirname, '..', 'native', 'track-resolve.py'), ...args],
    {maxBuffer: 1 << 24, encoding: 'utf8'});
  return JSON.parse(raw);
}

// No duration: this is the "found the song, not this recording" case that sends
// the page to the candidate list in the first place.
const analysis = resolve(title, artist);
if (!analysis.candidates?.length) throw new Error('resolver returned no candidates');
const rows = analysis.candidates.filter(row => row.preview);
if (rows.length < 2) throw new Error('not enough candidates with previews to test against');

const download = (url, key) => {
  // A stale cache is worse than no cache: an old download under the same name
  // silently turns "a release outside the pool" into a pool member, and the test
  // then proves the opposite of what it claims.
  const target = path.join(dir, key);
  if (fs.existsSync(target) && (process.argv[4] ?? '') === 'reuse') return key;
  execFileSync('curl', ['-s', '-o', target, url]);
  return key;
};

const index = {};
const candidates = rows.map((row, position) => {
  const key = download(row.preview, `release-${position}.m4a`);
  index[key] = key;
  return {...row, preview: key};
});

// The truth is whichever release sits in the middle of the resolver's ranking,
// so the test proves the audio can beat the text order - not merely agree with
// a ranking that already had it first.
const truthIndex = Math.floor(candidates.length / 2);
const truth = candidates[truthIndex];

// A release the resolver did NOT surface must be genuinely different audio,
// otherwise "outsider refused" would only be testing silence - or worse, would
// be testing a recording that is in fact a pool member and ought to match. So
// this one comes from a wider catalogue sweep and is checked to be absent from
// the pool by its preview URL.
const poolPreviews = new Set(candidates.map(row => row.preview));
let outsider = null;
{
  const wider = search(`${title} ${artist}`, {limit: 60}).filter(item => item.previewUrl && item.trackTimeMillis);
  const spare = wider.find(item => !poolPreviews.has(item.previewUrl)
    && Math.abs(Math.round(item.trackTimeMillis / 1000) - truth.duration) > 20);
  if (spare) {
    const key = download(spare.previewUrl, 'outsider.m4a');
    index[key] = key;
    outsider = {
      title: spare.trackName,
      artist: spare.artistName,
      album: spare.collectionName || '',
      duration: Math.round(spare.trackTimeMillis / 1000),
      preview: key,
      key: 'outsider.wav',
    };
  }
}

// The excerpt is cut from the middle of the truth preview, arriving the way a
// capture from the player does: an unknown offset inside the performance, mono,
// and lossy.
for (const [source, key] of [[truth.preview, 'truth.wav'], [outsider?.preview, 'outsider.wav']]) {
  if (!source) continue;
  execFileSync('ffmpeg', ['-v', 'quiet', '-y', '-ss', '12', '-t', '5', '-i', path.join(dir, source),
    '-ac', '1', '-ar', String(rate), path.join(dir, key)]);
  index[key] = key;
}
// Eight seconds of digital silence: the capture that heard nothing at all.
execFileSync('ffmpeg', ['-v', 'quiet', '-y', '-f', 'lavfi', '-i', `anullsrc=r=${rate}:cl=mono`,
  '-t', '5', path.join(dir, 'silence.wav')]);
index['silence.wav'] = 'silence.wav';

fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify(index, null, 2));
fs.writeFileSync(path.join(dir, 'pool.json'), JSON.stringify({
  input: {title, artist, confidence: analysis.confidence, reason: analysis.reason},
  candidates,
  truth: {key: 'truth.wav', index: truthIndex, duration: truth.duration, title: truth.title, album: truth.album},
  outsider: outsider ? {key: 'outsider.wav', duration: outsider.duration, title: outsider.title, album: outsider.album} : null,
  silence: {key: 'silence.wav'},
}, null, 2));

console.log(`fixtures in ${dir}`);
console.log(`resolver: ${analysis.confidence} / ${analysis.reason} -> ${candidates.length} candidates with previews`);
candidates.forEach((row, position) => console.log(`  ${position === truthIndex ? '*' : ' '} ${row.duration}s  ${row.title} — ${row.album}`));
console.log(`truth    #${truthIndex}  ${truth.duration}s  ${truth.title}`);
console.log(`outsider ${outsider ? `${outsider.duration}s  ${outsider.title}` : 'none available'}`);