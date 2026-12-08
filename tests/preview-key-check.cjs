'use strict';
// Offline proof for the preview-based key path that solo-now.js runs in the
// browser. Same profiles and same Krumhansl scoring as solo-analysis-worker.js;
// the only swapped part is Meyda -> plain FFT, because node has no WebAudio.

const {execFileSync} = require('node:child_process');
const fs = require('node:fs');

const frameSize = 4096;
const hop = 256;
const keyProfiles = {
  major: [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88],
  minor: [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17],
};
const names = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

function normalize(values) {
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const centered = values.map(value => value - mean);
  const length = Math.sqrt(centered.reduce((sum, value) => sum + value * value, 0));
  return centered.map(value => value / (length || 1));
}

function estimateKey(chroma) {
  if (chroma.filter(value => value > Math.max(...chroma) * .12).length < 3) return null;
  const pitchClasses = normalize(chroma);
  const candidates = [];
  for (const [mode, profile] of Object.entries(keyProfiles)) {
    const weights = normalize(profile);
    for (let tonic = 0; tonic < 12; tonic++) {
      const score = weights.reduce((sum, weight, index) => sum + weight * pitchClasses[(tonic + index) % 12], 0);
      candidates.push({tonic, mode, score});
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  const [best, next] = candidates;
  if (best.score < .55 || best.score - next.score < .025) return {best, margin: best.score - next.score, weak: true};
  return {best, margin: best.score - next.score, weak: false};
}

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

function chromaOf(samples, sampleRate) {
  const chroma = new Float64Array(12);
  const hzPerBin = sampleRate / frameSize;
  const lowBin = Math.ceil(55 / hzPerBin);
  const highBin = Math.floor(1500 / hzPerBin);
  const window = Float64Array.from({length: frameSize}, (_, i) => .5 - .5 * Math.cos(2 * Math.PI * i / frameSize));
  for (let offset = 0; offset + frameSize <= samples.length; offset += hop) {
    const re = new Float64Array(frameSize);
    const im = new Float64Array(frameSize);
    for (let i = 0; i < frameSize; i++) re[i] = samples[offset + i] * window[i];
    fft(re, im);
    const spectrum = new Float64Array(frameSize / 2);
    for (let i = 0; i < frameSize / 2; i++) spectrum[i] = Math.hypot(re[i], im[i]);
    let max = 0;
    for (let i = lowBin; i <= highBin; i++) max = Math.max(max, spectrum[i]);
    if (max < 1e-7) continue;
    for (let i = lowBin; i <= highBin; i++) {
      const center = spectrum[i];
      if (center < max * .065 || center <= spectrum[i - 1] || center <= spectrum[i + 1]) continue;
      const left = Math.log(spectrum[i - 1] + 1e-9);
      const right = Math.log(spectrum[i + 1] + 1e-9);
      const shift = .5 * (left - right) / (left - 2 * Math.log(center + 1e-9) + right);
      const frequency = (i + shift) * hzPerBin;
      const midi = 69 + 12 * Math.log2(frequency / 440);
      const note = Math.round(midi);
      const weight = center / max * (1 - Math.abs(midi - note)) / Math.sqrt(frequency / 110);
      chroma[(note + 120) % 12] += weight;
    }
  }
  return chroma;
}

const raw = '/tmp/preview-key.pcm';
const cases = JSON.parse(process.argv[2] || '[]');
let pass = 0;

for (const item of cases) {
  try {
    execFileSync('ffmpeg', ['-v', 'quiet', '-y', '-i', item.url, '-ac', '1', '-ar', '11025', '-f', 'f32le', raw]);
    const buffer = fs.readFileSync(raw);
    const samples = new Float32Array(buffer.buffer, buffer.byteOffset, buffer.length / 4);
    const seconds = (samples.length / 11025).toFixed(1);
    const result = estimateKey(chromaOf(samples, 11025));
    if (!result) {
      console.log(`${item.name} · ${seconds}s -> undetermined   expected ${item.expected}`);
      continue;
    }
    const score = `${names[result.best.tonic]} ${result.best.mode}`;
    // The worker rejects a best score that barely beats its runner up: a
    // 0.012 margin is a coin flip, not a key.
    if (result.best.score < .55 || result.margin < .025) {
      console.log(`${item.name} · ${seconds}s -> undetermined (best ${score} ${result.best.score.toFixed(3)} / margin ${result.margin.toFixed(3)})   expected ${item.expected}`);
      continue;
    }
    const ok = score === item.expected;
    if (ok) pass++;
    console.log(`${item.name} · ${seconds}s -> ${score} (${result.best.score.toFixed(3)} / margin ${result.margin.toFixed(3)})   expected ${item.expected} ${ok ? 'OK' : 'MISS'}`);
  } catch (error) {
    console.log(`${item.name} -> ERROR ${error.message.split('\n')[0]}`);
  }
}
console.log(`pass ${pass}/${cases.length}`);