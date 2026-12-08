(() => {
  'use strict';

  const byId = id => document.getElementById(id);
  const card = byId('now-card');
  const cover = byId('now-cover');
  const titleText = byId('now-title');
  const artistText = byId('now-artist');
  const albumText = byId('now-album');
  const clockText = byId('now-clock');
  const progress = byId('now-progress');
  const bpmText = byId('now-bpm');
  const keyText = byId('now-key');
  const badge = byId('now-confidence');
  const statusText = byId('now-status');
  const watchButton = byId('now-watch');
  const sourceLabel = byId('now-source');

  const nowEndpoint = '/api/track/now';
  const resolveEndpoint = '/api/track/resolve';
  const pollMs = 2000;
  const resolved = new Map();
  const TONICS = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];

  let watching = false;
  let timer = null;
  let signature = '';
  let request = null;
  let busy = false;
  let keyJob = null;
  let audioContext = null;

  const clockToSeconds = text => {
    const parts = String(text || '').match(/^(\d{1,2}):(\d{2})$/);
    return parts ? Number(parts[1]) * 60 + Number(parts[2]) : null;
  };

  function setStatus(message) {
    statusText.textContent = message;
  }

  function paintIdle(message) {
    card.dataset.state = 'idle';
    titleText.textContent = '等待播放器';
    artistText.textContent = '';
    albumText.textContent = '';
    clockText.textContent = '--:-- / --:--';
    progress.style.width = '0%';
    bpmText.textContent = '—';
    keyText.textContent = '—';
    badge.hidden = true;
    setStatus(message);
  }

  function paintTrack(track, elapsedSeconds, durationSeconds) {
    card.dataset.state = track.state === 'playing' ? 'playing' : 'paused';
    titleText.textContent = track.title || '曲名未读出';
    artistText.textContent = track.artist || '';
    if (durationSeconds) {
      const percent = Math.max(0, Math.min(100, (elapsedSeconds ?? 0) / durationSeconds * 100));
      progress.style.width = `${percent.toFixed(1)}%`;
      clockText.textContent = `${track.elapsed || '00:00'} / ${track.duration}`;
    }
  }

  function paintResolution(analysis) {
    const match = analysis.match;
    const bpm = analysis.bpm;
    badge.hidden = false;
    if (!match) {
      badge.textContent = '曲库未命中';
      badge.dataset.level = 'low';
      bpmText.textContent = '—';
      keyText.textContent = '—';
      setStatus('曲名没能在曲库对上，可手动填写曲名后重试。');
      return;
    }
    if (match.cover) cover.src = match.cover;
    if (match.album) albumText.textContent = [match.album, match.year].filter(Boolean).join(' · ');
    badge.textContent = analysis.confidence === 'high' ? '曲库已确认'
      : analysis.confidence === 'medium' ? '曲库疑似匹配' : '曲库弱匹配';
    badge.dataset.level = analysis.confidence;
    bpmText.textContent = bpm ? `${Math.round(bpm)} BPM` : '—';
    sourceLabel.textContent = `曲库 ${match.store} · ${match.duration ? `${match.duration}s` : '时长未知'}`;
    setStatus(bpm ? `曲库解析完成 · ${Math.round(bpm)} BPM 已送入独奏` : '曲目已对上，速度缺失。');
    return match;
  }

  function paintKey(key) {
    if (!key) {
      keyText.textContent = '待定';
      return;
    }
    keyText.textContent = `${TONICS[key.tonic]}${key.mode === 'major' ? ' 大调' : ' 小调'}`;
  }

  async function inferKey(match, signal) {
    if (!match?.preview) return null;
    setStatus('正在解析官方试听片段的调性…');
    const response = await fetch(match.preview, {signal, cache: 'force-cache'});
    if (!response.ok) return null;
    const bytes = await response.arrayBuffer();
    signal.throwIfAborted();
    audioContext ??= new OfflineAudioContext(1, 1, 11025);
    const decoded = await audioContext.decodeAudioData(bytes);
    signal.throwIfAborted();
    // The preview is 30 seconds of the actual recording, which is plenty of
    // harmony to profile and avoids touching system audio at all.
    const length = Math.min(decoded.length, decoded.sampleRate * 30);
    const samples = new Float32Array(length);
    for (let channel = 0; channel < decoded.numberOfChannels; channel++) {
      const source = decoded.getChannelData(channel);
      for (let i = 0; i < length; i++) samples[i] += source[i] / decoded.numberOfChannels;
    }
    const worker = new Worker('solo-analysis-worker.js?v=1');
    return new Promise((resolve, reject) => {
      const abort = () => { worker.terminate(); reject(signal.reason); };
      const finish = (callback, value) => {
        signal.removeEventListener('abort', abort);
        worker.terminate();
        callback(value);
      };
      signal.addEventListener('abort', abort, {once: true});
      worker.onmessage = event => finish(resolve, event.data);
      worker.onerror = event => finish(reject, new Error(event.message || 'key analysis failed'));
      worker.postMessage({samples, sampleRate: decoded.sampleRate}, [samples.buffer]);
    });
  }

  async function resolve(track) {
    const key = `${track.title}\u0000${track.artist || ''}\u0000${track.duration || ''}`;
    const cached = resolved.get(key);
    if (cached) {
      paintResolution(cached);
      if (cached.key) paintKey(cached.key);
      return;
    }
    keyJob?.abort();
    keyJob = new AbortController();
    const {signal} = keyJob;
    const params = new URLSearchParams({title: track.title});
    if (track.artist) params.set('artist', track.artist);
    if (track.duration) params.set('duration', track.duration);
    setStatus('正在曲库搜索…');
    try {
      const response = await fetch(`${resolveEndpoint}?${params}`, {cache: 'no-store', signal});
      if (!response.ok) throw new Error(String(response.status));
      const analysis = await response.json();
      if (signal.aborted) return;
      resolved.set(key, analysis);
      const match = paintResolution(analysis);
      if (match && !analysis.key) {
        try {
          const keyResult = await inferKey(match, signal);
          if (signal.aborted) return;
          if (keyResult?.key) {
            analysis.key = keyResult.key;
            paintKey(keyResult.key);
            setStatus(`曲库直读完成 · ${analysis.bpm ? `${Math.round(analysis.bpm)} BPM · ` : ''}${TONICS[keyResult.key.tonic]}${keyResult.key.mode === 'major' ? ' 大调' : ' 小调'}`);
          } else {
            paintKey(null);
          }
        } catch (error) {
          if (error.name === 'AbortError') return;
          paintKey(null);
        }
      } else {
        paintKey(analysis.key ?? null);
      }
      window.dispatchEvent(new CustomEvent('solo-track-resolved', {detail: {track, analysis}}));
    } catch (error) {
      if (error.name === 'AbortError') return;
      setStatus('曲库搜索没有响应，稍后会自动重试。');
    }
  }

  async function tick() {
    if (!watching || busy) return;
    busy = true;
    request?.abort();
    request = new AbortController();
    try {
      const response = await fetch(nowEndpoint, {cache: 'no-store', signal: request.signal});
      if (!response.ok) throw new Error(String(response.status));
      const track = await response.json();
      if (track.state === 'player-not-running') {
        signature = '';
        paintIdle('播放器没有在运行。');
        return;
      }
      if (track.state === 'needs-accessibility') {
        signature = '';
        paintIdle('还没有获得辅助功能授权。授权后会自动接上。');
        return;
      }
      // A restarting or just-minimized player loses its playbar for a few
      // seconds. That is a transient, not a state worth reporting as a stop.
      if (track.state === 'no-playbar' || track.state === 'no-window') {
        if (signature) return;
        paintIdle('播放器界面还没就绪，正在重试…');
        return;
      }
      if (!track.title) {
        signature = '';
        paintIdle('播放器已就绪，等待歌曲开始。');
        return;
      }
      const elapsed = clockToSeconds(track.elapsed);
      const duration = clockToSeconds(track.duration);
      paintTrack(track, elapsed, duration);
      const next = `${track.title}\u0000${track.artist || ''}\u0000${track.duration || ''}`;
      if (next === signature) return;
      signature = next;
      await resolve(track);
    } catch (error) {
      if (error.name === 'AbortError') return;
      setStatus('本地服务没有响应。确认 Solo Lab 服务在运行。');
    } finally {
      busy = false;
    }
  }

  function start() {
    if (watching) return;
    watching = true;
    watchButton.textContent = '停止跟随';
    watchButton.dataset.active = 'true';
    setStatus('正在读取播放器…');
    tick();
    timer = setInterval(tick, pollMs);
  }

  function stop() {
    watching = false;
    clearInterval(timer);
    timer = null;
    request?.abort();
    request = null;
    watchButton.textContent = '跟随播放器';
    watchButton.dataset.active = 'false';
    signature = '';
    paintIdle('已停止跟随。');
  }

  watchButton.addEventListener('click', () => (watching ? stop() : start()));
  window.addEventListener('pagehide', stop);
  paintIdle('点「跟随播放器」后，切歌即自动曲库检索。');
  setTimeout(start, 200);
})();