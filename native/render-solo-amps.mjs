import {mkdir, readFile, readdir, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import createNam from '../assets/amp/nam.js';
import {NamWasmModule} from '../assets/amp/NamWasmModule.js';

const [destination, localFlag] = process.argv.slice(2);
if (!destination || localFlag && localFlag !== '--local-captures') {
  throw new Error('Usage: node native/render-solo-amps.mjs <GuitarSolo resource folder> [--local-captures]');
}
const captureAssets = new URL('../assets/amp/', import.meta.url);
const instruments = new URL('../assets/instruments/', import.meta.url);
const rate = 48_000;
const blockSize = 1024;
const ampPresets = {
  marshall: {capture: 'distorted', local: 'jcm2000', level: .69, low: 85, mid: 950, boost: 2.8, cabinet: 4750},
  orange: {capture: 'distorted', level: .89, low: 65, mid: 380, boost: 4.5},
  mesa: {capture: 'distorted', level: 1.02, low: 95, mid: 430, boost: -4.0},
  hiwatt: {capture: 'clean', level: .81, low: 73, mid: 720, boost: 1.0},
  vox: {capture: 'clean', level: .92, low: 105, mid: 1450, boost: 4.2},
  fender: {capture: 'clean', local: 'twin', level: .86, low: 73, mid: 675, boost: -1.3, cabinet: 5600},
};

// These banks all use mono PCM16. Fail on format changes so the build can't ship silent samples.
function readPcm(bytes) {
  if (bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('Expected a WAV file');
  }
  let inputRate;
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const name = bytes.toString('ascii', offset, offset + 4);
    const length = bytes.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (name === 'fmt ' && length >= 16) {
      if (bytes.readUInt16LE(start) !== 1 || bytes.readUInt16LE(start + 2) !== 1 || bytes.readUInt16LE(start + 14) !== 16) {
        throw new Error('Expected mono PCM16 guitar samples');
      }
      inputRate = bytes.readUInt32LE(start + 4);
    } else if (name === 'data' && inputRate && start + length <= bytes.length) {
      const frames = Math.floor(length / 2);
      const stride = inputRate / rate;
      const output = new Float32Array(Math.floor((frames - 1) / stride));
      for (let index = 0; index < output.length; index++) {
        const position = index * stride;
        const frame = Math.floor(position);
        const a = bytes.readInt16LE(start + frame * 2);
        const b = bytes.readInt16LE(start + (frame + 1) * 2);
        output[index] = (a + (b - a) * (position - frame)) / 32768;
      }
      return output;
    }
    offset = start + length + (length % 2);
  }
  throw new Error('Missing WAV audio');
}

function filter(samples, type, frequency, gain = 0) {
  const w = 2 * Math.PI * frequency / rate;
  const cosine = Math.cos(w);
  const alpha = Math.sin(w) / (2 * (type === 'peak' ? .82 : Math.SQRT1_2));
  const amplitude = 10 ** (gain / 40);
  const a0 = 1 + (type === 'peak' ? alpha / amplitude : alpha);
  const a1 = -2 * cosine / a0;
  const a2 = (1 - (type === 'peak' ? alpha / amplitude : alpha)) / a0;
  const b0 = (type === 'peak' ? 1 + alpha * amplitude : (1 + (type === 'high' ? cosine : -cosine)) / 2) / a0;
  const b1 = type === 'peak' ? a1 : (type === 'high' ? -2 : 2) * b0;
  const b2 = type === 'peak' ? (1 - alpha * amplitude) / a0 : b0;
  let first = 0;
  let second = 0;
  for (let index = 0; index < samples.length; index++) {
    const input = samples[index];
    const output = b0 * input + first;
    first = b1 * input - a1 * output + second;
    second = b2 * input - a2 * output;
    samples[index] = output;
  }
  return samples;
}

function wav(samples, gain) {
  const bytes = Buffer.alloc(44 + samples.length * 2);
  bytes.write('RIFF', 0);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(rate, 24);
  bytes.writeUInt32LE(rate * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(samples.length * 2, 40);
  for (let index = 0; index < samples.length; index++) {
    const edge = Math.min(1, index / 24, (samples.length - 1 - index) / 1200);
    bytes.writeInt16LE(Math.round(samples[index] * gain * edge * 32767), 44 + index * 2);
  }
  return bytes;
}

const pickups = ['strat-neck', 'strat-bridge', 'freepats-direct'];
const banks = await Promise.all(pickups.map(async pickup => {
  const folder = new URL(`${pickup}/`, instruments);
  const files = (await readdir(folder)).filter(name => /^\d+(?:-(?:alt|soft))?\.wav$/.test(name)).sort();
  const clips = new Map(await Promise.all(files.map(async file => [file, readPcm(await readFile(new URL(file, folder)))])));
  if (!clips.size) throw new Error(`Missing ${pickup} samples`);
  return {pickup, clips};
}));

const nam = NamWasmModule.fromModule(await createNam({wasmBinary: await readFile(new URL('nam.wasm', captureAssets))}), blockSize);
nam.setSampleRate(rate);
nam.setMaxBufferSize(blockSize);
try {
  for (const [name, preset] of Object.entries(ampPresets)) {
    const useLocal = Boolean(localFlag && preset.local);
    const modelFile = useLocal ? `local/tim-r-${preset.local}.nam` : `riffsmith-${preset.capture}.nam`;
    const model = await readFile(new URL(modelFile, captureAssets), 'utf8');
    const id = nam.createInstance();
    try {
      if (!nam.loadModel(id, model)) throw new Error(`Could not load ${modelFile}`);
      const renders = [];
      for (const {pickup, clips} of banks) {
        const folder = join(destination, 'amps', name, pickup);
        await mkdir(folder, {recursive: true});
        for (const [file, sound] of clips) {
          const soft = file.endsWith('-soft.wav');
          const takes = [[file, soft ? .78 : 1]];
          const softFile = file.replace('.wav', '-soft.wav');
          if (/^\d+\.wav$/.test(file) && !clips.has(softFile)) takes.push([softFile, .50]);
          for (const [filename, drive] of takes) {
            const frames = Math.min(Math.round(rate * 1.38), sound.length);
            const input = Float32Array.from(sound.subarray(0, frames), value => value * preset.level * drive);
            filter(input, 'high', preset.low);
            filter(input, 'peak', preset.mid, preset.boost);
            const rendered = new Float32Array(frames);
            nam.reset(id);
            for (let offset = 0; offset < frames; offset += blockSize) {
              nam.process(id, input.subarray(offset, offset + blockSize), rendered.subarray(offset, offset + blockSize));
            }
            filter(rendered, 'high', 45);
            if (useLocal) filter(rendered, 'low', preset.cabinet);
            let energy = 0;
            let peak = 0;
            const measureFrames = Math.min(frames, rate * .23);
            for (let frame = 0; frame < frames; frame++) {
              const value = rendered[frame];
              if (frame < measureFrames) energy += value * value;
              peak = Math.max(peak, Math.abs(value));
            }
            if (!(peak > .0001 && Number.isFinite(peak))) throw new Error(`Invalid output for ${name}/${pickup}/${filename}`);
            renders.push({path: join(folder, filename), samples: rendered, peak, rms: Math.sqrt(energy / measureFrames), normal: /^\d+\.wav$/.test(filename)});
          }
        }
      }
      const normalLevels = renders.filter(take => take.normal).map(take => take.rms).sort((a, b) => a - b);
      const gain = .12 / normalLevels[Math.floor(normalLevels.length / 2)];
      await Promise.all(renders.map(take => writeFile(take.path, wav(take.samples, Math.min(gain, .80 / take.peak)))));
      console.log(`${name}: ${renders.length} takes from ${modelFile}`);
    } finally {
      nam.destroyInstance(id);
    }
  }
} finally {
  nam.dispose();
}
