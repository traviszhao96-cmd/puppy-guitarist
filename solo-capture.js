'use strict';
// One 15 second capture of whatever NetEase is playing, as a WAV blob.
//
// The native helper streams NDJSON: connecting, progress, then either audio or
// an error code. Both callers (the manual "直接采集网易云" button and the
// fallback identifier) need the same protocol, so it lives here once and the
// caller only supplies what to do with the intermediate states.

const ENDPOINT = '/api/solo-audio/netease';

async function captureNetease({signal, onEvent, seconds = 15} = {}) {
  const response = await fetch(ENDPOINT + `?seconds=${seconds}`, {method: 'POST', headers: {'X-Puppy-Audio': '1'}, signal});
  if (!response.ok) throw new Error((await response.json()).code);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = '';
  try {
    while (true) {
      const {value, done} = await reader.read();
      if (done) break;
      pending += value;
      const lines = pending.split('\n');
      pending = lines.pop();
      for (const raw of lines) {
        const message = JSON.parse(raw);
        if (message.type === 'error') throw new Error(message.code);
        onEvent?.(message);
        if (message.type === 'audio') {
          const bytes = Uint8Array.from(atob(message.wav), character => character.charCodeAt(0));
          return new Blob([bytes], {type: 'audio/wav'});
        }
      }
    }
    throw new Error('native-failure');
  } finally {
    await reader.cancel().catch(() => {});
  }
}

globalThis.SoloCapture = {captureNetease, ENDPOINT};