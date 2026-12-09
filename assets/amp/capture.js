const contexts = new WeakMap();
const models = new Map();
const cabinets = new Map();
const sources = {
  clean: {file: 'riffsmith-clean.nam', label: 'RiffSmith Clean · 实录音箱与箱体'},
  distorted: {file: 'riffsmith-distorted.nam', label: 'RiffSmith Distorted · 过载近似'},
  twin: {file: 'local/tim-r-twin.nam', type: 'amp', sampleRate: 48000,
    label: 'Fender Twin Reverb · 实机 Capture + 箱体近似'},
  jcm2000: {file: 'local/tim-r-jcm2000.nam', type: 'amp', sampleRate: 48000,
    label: 'Marshall JCM2000 · 实机 Capture + 1960AX IR', ir: 'marshall-1960ax-sm57.wav'}
};
let wasm;

async function asset(name) {
  const response = await fetch(new URL(name, import.meta.url));
  if (!response.ok) throw new Error(`Missing NAM asset ${name}`);
  return response;
}

export function prepareCapture(name) {
  const source = sources[name];
  wasm ??= asset('nam.wasm').then(response => response.arrayBuffer()).catch(error => {
    wasm = undefined;
    throw error;
  });
  if (!models.has(name)) {
    models.set(name, asset(source.file).then(response => response.text()).then(model => {
      const {sample_rate: sampleRate, metadata} = JSON.parse(model);
      const type = source.type ?? (metadata?.gear_type === 'amp_cab' && 'amp+cab');
      if (!type) throw new Error('Unknown capture type');
      return {model, type, sampleRate: sampleRate ?? source.sampleRate, name: source.label ?? `${metadata.name} · 实录音箱与箱体`};
    }).catch(error => {
      models.delete(name);
      throw error;
    }));
  }
  if (source.ir && !cabinets.has(source.ir)) {
    cabinets.set(source.ir, asset(source.ir).then(response => response.arrayBuffer()).catch(error => {
      cabinets.delete(source.ir);
      throw error;
    }));
  }
  return Promise.all([wasm, models.get(name), cabinets.get(source.ir)]);
}

export async function createAmp(context, name, {signal, ir} = {}) {
  const [binary, capture, impulse] = await prepareCapture(name);
  if (impulse) ir = await context.decodeAudioData(impulse.slice(0));
  signal?.throwIfAborted();
  if (capture.sampleRate !== context.sampleRate) throw new Error(`NAM requires ${capture.sampleRate} Hz`);
  if (!contexts.has(context)) {
    const initialize = context.audioWorklet.addModule(new URL('processor.js?v=2', import.meta.url)).catch(error => {
      contexts.delete(context);
      throw error;
    });
    contexts.set(context, initialize);
  }
  await contexts.get(context);
  signal?.throwIfAborted();
  const node = new AudioWorkletNode(context, 'puppy-nam-amp', {outputChannelCount: [1], channelCount: 1, channelCountMode: 'explicit'});
  const dispose = () => {
    node.port.postMessage({type: 'dispose'});
    node.port.close();
    node.disconnect();
  };
  try {
    await new Promise((resolve, reject) => {
      const abort = () => finish(reject, signal.reason);
      const fail = () => finish(reject, new Error('NAM worklet failed'));
      const timeout = setTimeout(() => finish(reject, new Error('NAM initialization timed out')), 4000);
      function finish(callback, value) {
        clearTimeout(timeout);
        node.port.onmessage = null;
        signal?.removeEventListener('abort', abort);
        node.removeEventListener('processorerror', fail);
        callback(value);
      }
      node.port.onmessage = ({data}) => data.ready ? finish(resolve) : finish(reject, new Error(data.error));
      node.addEventListener('processorerror', fail, {once: true});
      signal?.addEventListener('abort', abort, {once: true});
      const bytes = binary.slice(0);
      node.port.postMessage({type: 'load', bytes, model: capture.model}, [bytes]);
    });
  } catch (error) {
    dispose();
    throw error;
  }
  return {node, captureType: capture.type, name: capture.name, ir, dispose};
}
