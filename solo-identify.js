'use strict';
// Fallback identifier: when the library text search cannot say which recording
// is playing, listen to it instead.
//
// The text path answers "what song is this" in well under a second and is
// almost always right about the song. It fails on the second question — which
// cut, out of a dozen identically titled live releases — and that failure is
// visible: no tempo, "版本未确认", a candidate list the user has to pick from by
// reading durations.
//
// This module settles it from the audio. It captures a short window off the
// player, fingerprints it, fingerprints the candidate previews, and reports the
// one that actually matches the sound.

const DECODE_RATE = 11025;
const QUERY_SECONDS = 8;
// Only the top handful are worth downloading: the correct release is always
// near the top of the text ranking, and each preview is about a megabyte.
const MAX_REFERENCES = 5;

const captureIssues = {
  'player-not-playing': '没有找到网易云的音频进程。请在网易云桌面版开始播放。',
  'no-signal': '已连接网易云，但没有收到足够的声音。确认歌曲在播放，并允许本地采集程序录音。',
  'capture-busy': '已有一次采集正在进行。',
  'bridge-unavailable': '本机直采服务未连接，无法采样识别。',
  'capture-timeout': '等待系统音频超时。如果 Mac 有授权提示，请完成后重试。',
  'os-not-supported': '采样识别需要 macOS 14.2 或更新版本。',
  'unsupported-format': '暂时无法读取当前输出设备的格式。可换用内置扬声器后重试。',
  'native-failure': '采集没有返回音频。',
};

function decodeToMono(buffer, signal) {
  const context = new OfflineAudioContext(1, 1, DECODE_RATE);
  return context.decodeAudioData(buffer.slice(0)).then(decoded => {
    signal?.throwIfAborted();
    const channels = decoded.numberOfChannels;
    const samples = new Float32Array(decoded.length);
    for (let channel = 0; channel < channels; channel++) {
      const source = decoded.getChannelData(channel);
      for (let i = 0; i < samples.length; i++) samples[i] += source[i] / channels;
    }
    return {samples, sampleRate: decoded.sampleRate};
  });
}

async function captureQuery({signal, onStatus}) {
  const blob = await SoloCapture.captureNetease({
    signal,
    seconds: QUERY_SECONDS,
    onEvent(message) {
      if (message.type === 'connecting') onStatus?.('正在连接网易云音频…');
      if (message.type === 'progress') {
        onStatus?.(message.heard
          ? `正在采样 · ${Math.min(QUERY_SECONDS, message.seconds).toFixed(1)} / ${QUERY_SECONDS} 秒`
          : `等待网易云声音 · ${message.seconds.toFixed(1)} / ${QUERY_SECONDS} 秒`);
      }
    },
  });
  signal?.throwIfAborted();
  const {samples, sampleRate} = await decodeToMono(await blob.arrayBuffer(), signal);
  return ChromaFingerprint.chromagram(samples, sampleRate, {floor: .06});
}

async function fingerprintReference(url, signal) {
  const response = await fetch(url, {signal, cache: 'force-cache'});
  if (!response.ok) throw new Error(`preview ${response.status}`);
  const {samples, sampleRate} = await decodeToMono(await response.arrayBuffer(), signal);
  return ChromaFingerprint.chromagram(samples, sampleRate);
}

// Downloads run together: five previews in series would take longer than the
// capture itself, and the whole point of this path is not to make the user wait.
async function rankCandidates(query, candidates, {signal, onStatus} = {}) {
  const usable = candidates.filter(candidate => candidate.preview).slice(0, MAX_REFERENCES);
  if (!usable.length) return {scored: [], reason: 'no-preview'};
  onStatus?.(`正在比对本曲的 ${usable.length} 个候选版本…`);
  const settled = await Promise.allSettled(usable.map(candidate =>
    fingerprintReference(candidate.preview, signal)));
  signal?.throwIfAborted();
  const scored = [];
  settled.forEach((outcome, index) => {
    if (outcome.status !== 'fulfilled') {
      scored.push({...usable[index], score: 0, failed: true});
      return;
    }
    scored.push({...usable[index], score: ChromaFingerprint.similarity(query, outcome.value)});
  });
  scored.sort((left, right) => right.score - left.score);
  return {scored, ...ChromaFingerprint.judge(scored)};
}

async function identify({candidates, signal, onStatus}) {
  if (!globalThis.SoloCapture || !globalThis.ChromaFingerprint) return {reason: 'unavailable'};
  const status = message => onStatus?.(message);
  const query = await captureQuery({signal, onStatus: status});
  signal?.throwIfAborted();
  // A capture that fingerprinted to mostly empty frames is not evidence. Saying
  // so is better than picking whichever candidate scored highest off noise.
  const solid = query.filter(row => {
    let energy = 0;
    for (let i = 0; i < 12; i++) energy += row[i] * row[i];
    return energy > .1;
  });
  if (solid.length < query.length * .3) return {reason: 'silent'};
  return rankCandidates(query, candidates, {signal, onStatus: status});
}

globalThis.SoloIdentify = {identify, rankCandidates, captureQuery, fingerprintReference, captureIssues, QUERY_SECONDS};