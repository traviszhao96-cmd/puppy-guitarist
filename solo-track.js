(() => {
  'use strict';

  const byId = id => document.getElementById(id);
  const backing = byId('backing');
  const key = byId('key');
  const bpm = byId('bpm');
  const title = byId('track-title');
  const tonal = byId('track-key');
  const tempo = byId('track-tempo');
  const status = byId('track-status');
  const player = byId('track-audio');
  const fileInput = byId('track-file');
  const share = byId('share');
  const native = byId('capture-native');
  const cancel = byId('cancel-share');
  const apply = byId('apply-analysis');
  const externalTitle = byId('external-title');
  const sampleRate = 11025;
  const captureMs = 15000;
  const supportsSharing = Boolean(navigator.mediaDevices?.getDisplayMedia && window.MediaRecorder);
  let result;
  let job;
  let fileUrl;
  let capturing = false;
  let nativeAvailable = false;
  let playerName = '外部播放器';
  let previousTitle = '';
  const applied = new Map();

  function externalHint() {
    if (nativeAvailable) return '播放网易云桌面版，再点「直接采集网易云」。采样约 15 秒，曲名可手动填写。';
    if (supportsSharing) return '本机直采服务未连接。可用浏览器共享音频，或导入本地文件。';
    return '本机直采服务未连接。可导入本地音频文件。';
  }

  function setCaptureState(active) {
    if (capturing === active) return;
    capturing = active;
    window.dispatchEvent(new CustomEvent('solo-capture-state', {detail: active}));
  }

  function nextSession() {
    for (const [control, {previous, estimate}] of applied) {
      if (control.value !== estimate) continue;
      control.value = previous;
      control.dispatchEvent(new Event('change'));
    }
    applied.clear();
    window.dispatchEvent(new Event('solo-track-session'));
    clearResult();
  }

  function clearResult() {
    result = null;
    tonal.textContent = '待分析';
    tempo.textContent = '待分析';
    apply.hidden = true;
  }

  function updateTitle() {
    const entered = externalTitle.value.trim();
    title.textContent = entered ? `${entered} · 手动填写` : `${playerName} · 曲名未识别`;
  }

  function updateBuiltIn() {
    if (backing.value !== 'builtIn' && backing.value !== 'silent') return;
    tonal.textContent = `${key.selectedOptions[0].text} · 内置设定`;
    tempo.textContent = `${bpm.value || 96} BPM · 内置设定`;
  }

  function endJob() {
    job?.abort();
    job = null;
    setCaptureState(false);
    share.disabled = !supportsSharing;
    native.disabled = !nativeAvailable;
    cancel.hidden = true;
  }

  function updateSource() {
    endJob();
    nextSession();
    const mode = backing.value;
    byId('shared-controls').hidden = mode !== 'external';
    byId('file-controls').hidden = mode !== 'file';
    if (fileUrl && mode !== 'file') {
      player.pause();
      player.removeAttribute('src');
      player.load();
      player.hidden = true;
      URL.revokeObjectURL(fileUrl);
      fileUrl = null;
      fileInput.value = '';
    }
    if (mode === 'builtIn') {
      title.textContent = '内置 12 小节 Blues';
      status.textContent = '';
      updateBuiltIn();
    } else if (mode === 'silent') {
      title.textContent = '无声 · 只走节拍';
      status.textContent = '背景不出声，只走节拍给独奏对齐速度。';
      updateBuiltIn();
    } else if (mode === 'external') {
      playerName = '外部播放器';
      updateTitle();
      status.textContent = externalHint();
    } else {
      title.textContent = '尚未选择文件';
      status.textContent = '音频在本机分析，可在这里播放。';
    }
  }

  function startExternalJob(name, muteSolo) {
    endJob();
    nextSession();
    playerName = name;
    updateTitle();
    setCaptureState(muteSolo);
    share.disabled = true;
    native.disabled = true;
    cancel.hidden = false;
    job = new AbortController();
    return job.signal;
  }

  function readMP3Tags(bytes) {
    const tags = {};
    const version = bytes[3];
    if (String.fromCharCode(...bytes.subarray(0, 3)) !== 'ID3' || (version !== 3 && version !== 4) || bytes[5] & 0xc0) return tags;
    const view = new DataView(bytes.buffer);
    const synchsafe = offset => bytes.subarray(offset, offset + 4).reduce((sum, byte) => (sum << 7) | byte, 0);
    const end = Math.min(bytes.length, 10 + synchsafe(6));
    const encodings = ['windows-1252', 'utf-16', 'utf-16be', 'utf-8'];
    for (let offset = 10; offset + 10 <= end;) {
      const id = String.fromCharCode(...bytes.subarray(offset, offset + 4));
      const size = version === 4 ? synchsafe(offset + 4) : view.getUint32(offset + 4);
      const dataStart = offset + 10;
      if (!size || dataStart + size > end) break;
      if ((id === 'TIT2' || id === 'TPE1') && bytes[offset + 9] === 0) {
        const encoding = encodings[bytes[dataStart]];
        if (encoding) tags[id] = new TextDecoder(encoding).decode(bytes.subarray(dataStart + 1, dataStart + size)).replace(/\0.*$/s, '').trim();
      }
      offset = dataStart + size;
    }
    return tags;
  }

  async function analyze(blob, signal) {
    const decoder = new OfflineAudioContext(1, 1, sampleRate);
    const decoded = await decoder.decodeAudioData(await blob.arrayBuffer());
    signal.throwIfAborted();
    const startAt = Math.floor(Math.min(10, Math.max(0, (decoded.duration - 15) / 4)) * sampleRate);
    const length = Math.min(decoded.length - startAt, sampleRate * 35);
    const samples = new Float32Array(length);
    for (let channel = 0; channel < decoded.numberOfChannels; channel++) {
      const source = decoded.getChannelData(channel);
      for (let i = 0; i < length; i++) samples[i] += source[startAt + i] / decoded.numberOfChannels;
    }
    const worker = new Worker('solo-analysis-worker.js?v=1');
    return new Promise((resolve, reject) => {
      const abort = () => { worker.terminate(); reject(signal.reason); };
      function finish(callback, value) {
        signal.removeEventListener('abort', abort);
        worker.terminate();
        callback(value);
      }
      signal.addEventListener('abort', abort, {once: true});
      worker.onmessage = event => finish(resolve, event.data);
      worker.onerror = event => finish(reject, new Error(event.message || 'Audio analysis failed'));
      worker.postMessage({samples, sampleRate: decoded.sampleRate}, [samples.buffer]);
    });
  }

  function showResult(analysis, source) {
    result = analysis;
    const signature = analysis.key;
    tonal.textContent = signature ? `${key.options[signature.tonic].text}${signature.mode === 'major' ? ' 大调' : ' 小调'} · 估算` : '调性未能确定';
    tempo.textContent = analysis.bpm ? `${analysis.bpm} BPM · 估算` : '速度未能确定';
    apply.hidden = !signature && !analysis.bpm;
    const updated = new Date().toLocaleTimeString('zh-CN', {hour12: false});
    const message = signature || analysis.bpm ? `${source}分析完成` : `${source}未得出可靠结果`;
    status.textContent = `${message} · ${updated} · Meyda 5.6.3`;
  }

  fileInput.addEventListener('change', async () => {
    const file = fileInput.files[0];
    if (!file) return;
    endJob();
    nextSession();
    job = new AbortController();
    const {signal} = job;
    player.pause();
    if (fileUrl) URL.revokeObjectURL(fileUrl);
    fileUrl = URL.createObjectURL(file);
    player.src = fileUrl;
    player.hidden = false;
    title.textContent = `${file.name} · 文件名`;
    status.textContent = '正在分析本地音频…';
    try {
      const tags = readMP3Tags(new Uint8Array(await file.slice(0, 256 * 1024).arrayBuffer()));
      signal.throwIfAborted();
      if (tags.TIT2) title.textContent = `${[tags.TIT2, tags.TPE1].filter(Boolean).join(' — ')} · 文件标签`;
      const analysis = await analyze(file, signal);
      if (!signal.aborted) showResult(analysis, '本地音频');
    } catch {
      if (!signal.aborted) status.textContent = '无法分析这个音频。可尝试常见的 MP3、WAV 或 M4A 文件。';
    } finally {
      if (!signal.aborted) endJob();
    }
  });

  function capture(track, signal) {
    const recorder = new MediaRecorder(new MediaStream([track]));
    return new Promise((resolve, reject) => {
      const chunks = [];
      const stop = () => { if (recorder.state !== 'inactive') recorder.stop(); };
      const timeout = setTimeout(stop, captureMs);
      function cleanup() {
        clearTimeout(timeout);
        signal.removeEventListener('abort', stop);
      }
      signal.addEventListener('abort', stop, {once: true});
      recorder.ondataavailable = event => chunks.push(event.data);
      recorder.onstop = () => {
        cleanup();
        resolve(new Blob(chunks, {type: recorder.mimeType}));
      };
      recorder.onerror = () => { cleanup(); reject(new Error('Capture failed')); };
      try { recorder.start(); }
      catch (error) { cleanup(); reject(error); }
    });
  }

  share.addEventListener('click', async () => {
    const signal = startExternalJob('浏览器共享音频', true);
    let stream;
    status.textContent = '请选择共享来源，并在共享面板勾选音频。';
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({video: true, audio: true, systemAudio: 'include'});
      signal.throwIfAborted();
      const [track] = stream.getAudioTracks();
      if (!track) {
        status.textContent = '没有收到音轨。请在共享面板勾选音频，或改用本地音频文件。';
        return;
      }
      status.textContent = '正在采样播放音频，约 15 秒后自动停止共享…';
      let blob;
      try { blob = await capture(track, signal); }
      finally { stream.getTracks().forEach(item => item.stop()); }
      signal.throwIfAborted();
      status.textContent = '共享已停止，正在分析采样…';
      const analysis = await analyze(blob, signal);
      if (!signal.aborted) showResult(analysis, '共享片段');
    } catch (error) {
      if (!signal.aborted) status.textContent = error.name === 'NotAllowedError'
        ? '共享未开启。可重新选择播放音频，或改用本地音频文件。'
        : '无法读取共享音频。可尝试共享带音频的浏览器标签页，或改用本地文件。';
    } finally {
      stream?.getTracks().forEach(track => track.stop());
      if (!signal.aborted) endJob();
    }
  });

  const captureIssues = {
    'player-not-playing': '没有找到网易云的音频进程。请在网易云桌面版开始播放，再点一次采集。',
    'no-signal': '已连接网易云，但没有收到足够的声音。确认歌曲在播放，并检查 Mac「录屏与系统录音」中是否允许本地采集程序。',
    'capture-busy': '已有一次采集正在进行。请等它结束，或在原页面取消。',
    'bridge-unavailable': '本机直采服务未连接。可改用本地音频文件。',
    'capture-timeout': '等待系统音频超时。如果 Mac 有授权提示，请完成后重试。',
    'os-not-supported': '此直采入口需要 macOS 14.2 或更新版本。',
    'unsupported-format': '暂时无法读取此输出设备的格式。可以换用内置扬声器后重试。'
  };

  async function nativeAudio(signal) {
    return SoloCapture.captureNetease({
      signal,
      onEvent(message) {
        if (message.type === 'connecting') status.textContent = '正在连接网易云音频。如果 Mac 显示授权提示，请允许系统音频录制。';
        if (message.type === 'progress') {
          const seconds = Math.min(15, message.seconds).toFixed(1);
          status.textContent = message.heard
            ? `已收到网易云音频 · ${seconds} / 15 秒 · 当前 ${Math.round(message.levelDb)} dBFS`
            : `等待网易云声音 · ${seconds} / 15 秒`;
        }
      },
    });
  }

  native.addEventListener('click', async () => {
    const signal = startExternalJob('网易云音乐', false);
    status.textContent = '正在寻找网易云桌面版…';
    try {
      const blob = await nativeAudio(signal);
      signal.throwIfAborted();
      status.textContent = '采样完成，正在本机估算调性和速度…';
      const analysis = await analyze(blob, signal);
      if (!signal.aborted) showResult(analysis, '网易云音频');
    } catch (error) {
      if (!signal.aborted) status.textContent = captureIssues[error.message]
        ?? '网易云直采无法启动。检查 Mac 的系统音频录制权限，然后重试。';
    } finally {
      if (!signal.aborted) endJob();
    }
  });

  cancel.addEventListener('click', () => {
    endJob();
    status.textContent = '已取消分析。';
  });
  function applyEstimate(control, value) {
    const existing = applied.get(control);
    const previous = existing?.estimate === control.value ? existing.previous : control.value;
    const estimate = String(value);
    applied.set(control, {previous, estimate});
    control.value = estimate;
    control.dispatchEvent(new Event('change'));
  }
  apply.addEventListener('click', () => {
    if (result.key) applyEstimate(key, result.key.tonic);
    if (result.bpm) applyEstimate(bpm, result.bpm);
    status.textContent = `${status.textContent.split('。')[0]}。已将估算值用于独奏。`;
  });
  externalTitle.addEventListener('input', updateTitle);
  externalTitle.addEventListener('change', () => {
    const entered = externalTitle.value.trim();
    if (previousTitle && entered !== previousTitle) {
      nextSession();
      status.textContent = externalHint();
    }
    previousTitle = entered;
  });
  backing.addEventListener('change', updateSource);
  key.addEventListener('change', updateBuiltIn);
  bpm.addEventListener('change', updateBuiltIn);
  window.addEventListener('pagehide', endJob);
  updateSource();
  fetch('/api/solo-audio/status', {cache: 'no-store'}).then(response => response.ok && response.json())
    .then(info => {
      nativeAvailable = info?.available === true;
      if (job) return;
      native.disabled = !nativeAvailable;
      if (backing.value === 'external' && !result) status.textContent = externalHint();
    }).catch(() => {});
})();
