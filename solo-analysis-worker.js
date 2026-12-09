'use strict';

importScripts('assets/vendor/meyda-5.6.3.min.js');

const frameSize = 4096;
const hop = 256;
const keyProfiles = {
  major: [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88],
  minor: [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17]
};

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
  if (best.score < .55 || best.score - next.score < .025) return null;
  return {tonic: best.tonic, mode: best.mode};
}

function estimateTempo(onsets, framesPerSecond) {
  if (onsets.length < framesPerSecond * 5) return null;
  const centered = normalize(onsets);
  const first = Math.floor(60 * framesPerSecond / 210);
  const last = Math.ceil(60 * framesPerSecond / 45);
  const correlation = new Float32Array(last + 2);
  for (let lag = first - 1; lag <= last + 1; lag++) {
    for (let i = lag; i < centered.length; i++) correlation[lag] += centered[i] * centered[i - lag];
    correlation[lag] *= centered.length / (centered.length - lag);
  }
  const peaks = [];
  for (let lag = first; lag <= last; lag++) {
    if (correlation[lag] > .25 && correlation[lag] >= correlation[lag - 1] && correlation[lag] >= correlation[lag + 1]) peaks.push(lag);
  }
  if (!peaks.length) return null;
  const strongest = Math.max(...peaks.map(lag => correlation[lag]));
  // When repeated beats have nearly the same score as their multiples, keep the shorter interval.
  const lag = peaks.find(index => correlation[index] >= strongest * .87);
  const curvature = correlation[lag - 1] - 2 * correlation[lag] + correlation[lag + 1];
  const shift = curvature < 0 ? .5 * (correlation[lag - 1] - correlation[lag + 1]) / curvature : 0;
  const tempo = Math.round(60 * framesPerSecond / (lag + shift));
  return tempo >= 45 && tempo <= 210 ? tempo : null;
}

function analyze(samples, sampleRate) {
  Meyda.bufferSize = frameSize;
  Meyda.sampleRate = sampleRate;
  const chroma = new Float64Array(12);
  const onsets = [];
  const lastSpectrum = new Float32Array(frameSize / 2);
  const hzPerBin = sampleRate / frameSize;
  const lowBin = Math.ceil(55 / hzPerBin);
  const highBin = Math.floor(1500 / hzPerBin);
  for (let offset = 0; offset + frameSize <= samples.length; offset += hop) {
    const spectrum = Meyda.extract('amplitudeSpectrum', samples.subarray(offset, offset + frameSize));
    let flux = 0;
    for (let i = lowBin; i < spectrum.length; i++) {
      const level = Math.log1p(spectrum[i]);
      flux += Math.max(0, level - lastSpectrum[i]);
      lastSpectrum[i] = level;
    }
    onsets.push(offset ? flux : 0);
    if (offset % (hop * 4) !== 0) continue;
    let max = 0;
    for (let i = lowBin; i <= highBin; i++) max = Math.max(max, spectrum[i]);
    if (max < .25) continue;
    for (let i = lowBin; i <= highBin; i++) {
      const center = spectrum[i];
      if (center < max * .065 || center <= spectrum[i - 1] || center <= spectrum[i + 1]) continue;
      const left = Math.log(spectrum[i - 1] + .00001);
      const right = Math.log(spectrum[i + 1] + .00001);
      const shift = .5 * (left - right) / (left - 2 * Math.log(center + .00001) + right);
      const frequency = (i + shift) * hzPerBin;
      const midi = 69 + 12 * Math.log2(frequency / 440);
      const note = Math.round(midi);
      const weight = center / max * (1 - Math.abs(midi - note)) / Math.sqrt(frequency / 110);
      chroma[(note + 120) % 12] += weight;
    }
  }
  return {key: estimateKey(chroma), bpm: estimateTempo(onsets, sampleRate / hop)};
}

self.onmessage = ({data}) => {
  self.postMessage(analyze(data.samples, data.sampleRate));
};
