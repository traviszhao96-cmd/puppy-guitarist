'use strict';
// Proves the fallback matcher: given a candidate list of same-titled previews,
// a short excerpt of real audio should pick the right one by chroma similarity
// rather than by text.
//
// The reference side is an official 30 second preview. The query side is a
// 5 second slice cut from somewhere inside a *different* copy of the track, the
// way a capture from the player would arrive: unknown offset, lossy, mono.

const {execFileSync} = require('node:child_process');
const fs = require('node:fs');

const frameSize = 2048;
const hop = 1024;
const rate = 11025;

function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const angle = -2 * Math.PI / len;
    const wr = Math.cos(angle);
    const wi = Math.sin(angle);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const ar = re[i + k];
        const ai = im[i + k];
        const br = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci;
        const bi = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr;
        re[i + k] = ar + br;
        im[i + k] = ai + bi;
        re[i + k + len / 2] = ar - br;
        im[i + k + len / 2] = ai - bi;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
}

function decode(file) {
  const raw = '/tmp/fp.pcm';
  execFileSync('ffmpeg', ['-v', 'quiet', '-y', '-i', file, '-ac', '1', '-ar', String(rate), '-f', 'f32le', raw]);
  const buffer = fs.readFileSync(raw);
  return new Float32Array(buffer.buffer, buffer.byteOffset, buffer.length / 4);
}

function load(file) {
  if (file.startsWith('http')) {
    const cached = '/tmp/fp-src.m4a';
    execFileSync('curl', ['-s', '-o', cached, file]);
    return decode(cached);
  }
  return decode(file);
}

// One chroma row per frame, mean removed so loudness and EQ do not dominate.
function chromagram(samples) {
  const hzPerBin = rate / frameSize;
  const lowBin = Math.ceil(60 / hzPerBin);
  const highBin = Math.floor(2000 / hzPerBin);
  const window = Float64Array.from({length: frameSize}, (_, i) => .5 - .5 * Math.cos(2 * Math.PI * i / frameSize));
  const rows = [];
  for (let offset = 0; offset + frameSize <= samples.length; offset += hop) {
    const re = new Float64Array(frameSize);
    const im = new Float64Array(frameSize);
    for (let i = 0; i < frameSize; i++) re[i] = samples[offset + i] * window[i];
    fft(re, im);
    const spectrum = new Float64Array(frameSize / 2);
    for (let i = 0; i < frameSize / 2; i++) spectrum[i] = Math.hypot(re[i], im[i]);
    let max = 0;
    for (let i = lowBin; i <= highBin; i++) max = Math.max(max, spectrum[i]);
    const row = new Float64Array(12);
    if (max < 1e-7) {
      rows.push(row);
      continue;
    }
    for (let i = lowBin; i <= highBin; i++) {
      const center = spectrum[i];
      if (center < max * .08 || center <= spectrum[i - 1] || center <= spectrum[i + 1]) continue;
      const midi = 69 + 12 * Math.log2((i * hzPerBin) / 440);
      const note = Math.round(midi);
      row[(note + 120) % 12] += center / max;
    }
    const mean = row.reduce((sum, value) => sum + value, 0) / 12;
    for (let i = 0; i < 12; i++) row[i] -= mean;
    const norm = Math.hypot(...row) || 1;
    for (let i = 0; i < 12; i++) row[i] /= norm;
    rows.push(row);
  }
  return rows;
}

// Best diagonal alignment: the capture starts at an unknown point, so slide the
// query across the reference and keep the strongest averaged cosine.
function similarity(query, reference) {
  if (query.length > reference.length) return 0;
  let best = -1;
  for (let start = 0; start + query.length <= reference.length; start++) {
    let sum = 0;
    for (let i = 0; i < query.length; i++) {
      const a = query[i];
      const b = reference[start + i];
      let dot = 0;
      for (let k = 0; k < 12; k++) dot += a[k] * b[k];
      sum += dot;
    }
    best = Math.max(best, sum / query.length);
  }
  return best;
}

const mode = process.argv[2];
if (mode === 'selftest') {
  // Cut a query out of the reference itself and confirm it scores near 1.0,
  // then confirm a different song scores well below it.
  const a = load(process.argv[3]);
  const b = load(process.argv[4]);
  const refA = chromagram(a);
  const refB = chromagram(b);
  const start = Math.floor(refA.length * 0.4);
  const slice = a.subarray(start * hop, (start + Math.floor(5 * rate / hop)) * hop);
  const query = chromagram(slice);
  console.log('query frames', query.length, '| ref frames', refA.length, refB.length);
  console.log('same song   ', similarity(query, refA).toFixed(3));
  console.log('other song  ', similarity(query, refB).toFixed(3));
} else {
  // mode === 'rank': rank candidates against a query excerpt.
  const query = chromagram(load(process.argv[3]));
  const candidates = JSON.parse(fs.readFileSync(process.argv[4], 'utf8'));
  const scored = [];
  for (const candidate of candidates) {
    try {
      scored.push({...candidate, score: similarity(query, chromagram(load(candidate.url)))});
    } catch (error) {
      scored.push({...candidate, score: -1, error: error.message.split('\n')[0]});
    }
  }
  scored.sort((left, right) => right.score - left.score);
  for (const row of scored.slice(0, 6)) {
    console.log(`${row.score.toFixed(3)}  ${row.title.slice(0, 56)} | ${row.dur}s`);
  }
}