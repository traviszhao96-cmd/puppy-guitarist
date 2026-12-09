'use strict';
// Chroma fingerprint for the fallback identifier.
//
// The library search answers "which song is this" from text, which is fast and
// usually right. It cannot answer "which of these twelve live cuts is the one
// playing", because every one of them carries the same title and artist. That
// question has to be answered from the audio, so this module turns a short
// excerpt and a candidate preview into comparable chroma rows and scores the
// best alignment between them.
//
// Rows are mean-removed and unit-normalised: the capture comes off the system
// mixer while the reference is a store preview, so absolute level, EQ and
// codec noise all differ. What survives that is the pitch-class content.

const FRAME_SIZE = 2048;
const HOP = 1024;
const MIN_HZ = 60;
const MAX_HZ = 2000;

function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i]; re[i] = re[j]; re[j] = tr;
      const ti = im[i]; im[i] = im[j]; im[j] = ti;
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

function chromagram(samples, sampleRate, {floor = .08} = {}) {
  const hzPerBin = sampleRate / FRAME_SIZE;
  const lowBin = Math.max(1, Math.ceil(MIN_HZ / hzPerBin));
  const highBin = Math.min(FRAME_SIZE / 2 - 2, Math.floor(MAX_HZ / hzPerBin));
  const window = new Float64Array(FRAME_SIZE);
  for (let i = 0; i < FRAME_SIZE; i++) window[i] = .5 - .5 * Math.cos(2 * Math.PI * i / FRAME_SIZE);
  const rows = [];
  const spectrum = new Float64Array(FRAME_SIZE / 2);
  for (let offset = 0; offset + FRAME_SIZE <= samples.length; offset += HOP) {
    const re = new Float64Array(FRAME_SIZE);
    const im = new Float64Array(FRAME_SIZE);
    for (let i = 0; i < FRAME_SIZE; i++) re[i] = samples[offset + i] * window[i];
    fft(re, im);
    for (let i = 0; i < FRAME_SIZE / 2; i++) spectrum[i] = Math.hypot(re[i], im[i]);
    let max = 0;
    for (let i = lowBin; i <= highBin; i++) max = Math.max(max, spectrum[i]);
    const row = new Float64Array(12);
    // Silence has no pitch content. Pushing an all-zero row would make the
    // capture look similar to a quiet candidate for the wrong reason.
    if (max > 1e-7) {
      for (let i = lowBin; i <= highBin; i++) {
        const center = spectrum[i];
        if (center < max * floor || center <= spectrum[i - 1] || center <= spectrum[i + 1]) continue;
        const midi = 69 + 12 * Math.log2((i * hzPerBin) / 440);
        row[(Math.round(midi) + 120) % 12] += center / max;
      }
    }
    const mean = (row[0] + row[1] + row[2] + row[3] + row[4] + row[5]
      + row[6] + row[7] + row[8] + row[9] + row[10] + row[11]) / 12;
    let norm = 0;
    for (let i = 0; i < 12; i++) {
      row[i] -= mean;
      norm += row[i] * row[i];
    }
    norm = Math.sqrt(norm) || 1;
    for (let i = 0; i < 12; i++) row[i] /= norm;
    rows.push(row);
  }
  return rows;
}

// The capture starts at an unknown point, so the query slides across the
// reference and the best diagonal wins. Averaging over a five second query
// rather than keeping the peak frame is what makes a wrong live cut score low:
// it has to hold up for the whole excerpt, not for one lucky chord.
function similarity(query, reference) {
  if (!query.length || !reference.length || query.length > reference.length) return 0;
  let best = -1;
  for (let start = 0; start + query.length <= reference.length; start++) {
    let sum = 0;
    for (let i = 0; i < query.length; i++) {
      const a = query[i];
      const b = reference[start + i];
      sum += a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]
        + a[4] * b[4] + a[5] * b[5] + a[6] * b[6] + a[7] * b[7]
        + a[8] * b[8] + a[9] * b[9] + a[10] * b[10] + a[11] * b[11];
    }
    best = Math.max(best, sum / query.length);
  }
  return best;
}

// Thresholds come from tests/fingerprint-check.cjs against a real candidate
// pool of thirty "Crossroads" releases: the recording that was actually
// excerpted scored .834 while the next live cut sat at .552. A same-recording
// comparison through a lossy path lands near 1.0, so .78 is comfortably clear
// of alternate takes while still tolerating a codec change.
function judge(scored) {
  const [best, next] = scored;
  if (!best || best.score < .78) return {accept: false, reason: 'weak'};
  if (next && best.score - next.score < .10) return {accept: false, reason: 'ambiguous'};
  return {accept: true, reason: 'matched'};
}

const ChromaFingerprint = {FRAME_SIZE, HOP, chromagram, similarity, judge};
if (typeof globalThis !== 'undefined') globalThis.ChromaFingerprint = ChromaFingerprint;