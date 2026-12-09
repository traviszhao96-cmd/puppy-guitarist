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

  const candidatesBox = byId('now-candidates');
  const candidatesHeading = byId('now-candidates-heading');
  const candidateList = byId('now-candidate-list');
  const identifyButton = byId('now-identify');

  const nowEndpoint = '/api/track/now';
  const resolveEndpoint = '/api/track/resolve';
  const pollMs = 2000;
  const resolved = new Map();
  const TONICS = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];

  let watching = false;
  let timer = null;
  let signature = '';
  let request = null;
  let current = null;
  let busy = false;
  let keyJob = null;
  let identifyJob = null;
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
    const unconfirmed = analysis.confidence === 'version-unconfirmed' || analysis.reason === 'version-mismatch';
    // The badge reports the state of the identity, not the numeric confidence:
    // "found the song but not this recording" is the truth here, and calling it a
    // weak match would hide the reason the tempo is missing.
    badge.textContent = unconfirmed ? '版本未确认'
      : analysis.confidence === 'high' ? '曲库已确认'
      : analysis.confidence === 'medium' ? '曲库疑似匹配' : '曲库弱匹配';
    badge.dataset.level = analysis.confidence;
    bpmText.textContent = bpm ? `${Math.round(bpm)} BPM` : '—';
    sourceLabel.textContent = `曲库 ${match.store} · ${match.duration ? `${match.duration}s` : '时长未知'}`;
    // When the length disagrees, show what the library actually has instead of
    // presenting one of a dozen live cuts as if it were the recording playing.
    paintCandidates(analysis, unconfirmed);
    setStatus(bpm ? `曲库解析完成 · ${Math.round(bpm)} BPM 已送入独奏`
      : unconfirmed ? '找到了这首歌，但没有这个录音的版本。选一个候选接管，或手动填写曲名。'
      : '曲目已对上，速度缺失。');
    return match;
  }

  function paintCandidates(analysis, show) {
    const rows = (analysis.candidates ?? []).filter(row => row.duration);
    if (identifyButton) identifyButton.hidden = !show || !rows.some(row => row.preview);
    if (!show || rows.length === 0) {
      candidatesBox.hidden = true;
      candidateList.textContent = '';
      return;
    }
    candidatesBox.hidden = false;
    candidatesHeading.textContent = `曲库候选 · 当前播放 ${
      analysis.input?.duration ? formatClock(analysis.input.duration) : '时长未知'}，请选正确版本`;
    candidateList.textContent = '';
    for (const row of rows) {
      const item = document.createElement('li');
      const meta = document.createElement('div');
      meta.className = 'meta';
      const name = document.createElement('div');
      name.className = 'name';
      name.textContent = row.album ? `${row.title} · ${row.album}` : row.title;
      const facts = document.createElement('div');
      facts.className = 'facts';
      const delta = analysis.input?.duration
        ? `${row.duration - analysis.input.duration > 0 ? '+' : ''}${row.duration - analysis.input.duration}s`
        : '';
      facts.textContent = [formatClock(row.duration), delta, row.store, row.artist].filter(Boolean).join(' · ');
      meta.append(name, facts);
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = '选这个';
      button.addEventListener('click', () => {
        for (const other of candidateList.querySelectorAll('button')) other.dataset.picked = 'false';
        button.dataset.picked = 'true';
        adopt(row, analysis);
      });
      // The fingerprint pass can name a winner on its own; marking the row it
      // chose lets the user see the claim next to the evidence for it.
      item.dataset.title = row.title;
      item.dataset.duration = String(row.duration);
      item.append(meta, button);
      candidateList.append(item);
    }
  }

  function markScored(scored) {
    for (const item of candidateList.querySelectorAll('li[data-title]')) {
      const score = scored.find(row => row.title === item.dataset.title && String(row.duration) === item.dataset.duration);
      if (!score) continue;
      const facts = item.querySelector('.facts');
      const label = score.failed ? '下载失败' : `声音匹配 ${score.score.toFixed(2)}`;
      facts.textContent = `${facts.textContent} · ${label}`;
      item.dataset.score = score.score.toFixed(3);
    }
    const ordered = [...candidateList.querySelectorAll('li[data-title]')].sort(
      (left, right) => Number(right.dataset.score ?? -1) - Number(left.dataset.score ?? -1));
    for (const item of ordered) candidateList.append(item);
  }

  function formatClock(seconds) {
    const value = Math.max(0, Math.round(Number(seconds) || 0));
    return `${Math.floor(value / 60)}:${String(value % 60).padStart(2, '0')}`;
  }

  // Adopting a candidate means: this is the version I am hearing. Re-resolve by
  // its own title/artist/duration so the tempo and cover come from that exact
  // release rather than from the rejected best guess.
  async function adopt(row, analysis) {
    setStatus(`已选《${row.title}》，正在按这个版本取值…`);
    const params = new URLSearchParams({title: row.title});
    if (row.artist) params.set('artist', row.artist);
    if (row.duration) params.set('duration', String(row.duration));
    params.set('exact', '1');
    try {
      const response = await fetch(`${resolveEndpoint}?${params}`, {cache: 'no-store'});
      if (!response.ok) throw new Error(String(response.status));
      const next = await response.json();
      paintCandidates(next, false);
      if (next.match) {
        if (next.match.cover) cover.src = next.match.cover;
        albumText.textContent = [next.match.album, next.match.year].filter(Boolean).join(' · ') || albumText.textContent;
        sourceLabel.textContent = `曲库 ${next.match.store} · ${next.match.duration ? `${next.match.duration}s` : '时长未知'}`;
      }
      bpmText.textContent = next.bpm ? `${Math.round(next.bpm)} BPM` : '—';
      badge.hidden = false;
      badge.dataset.level = next.confidence;
      badge.textContent = next.confidence === 'high' ? '曲库已确认' : '已按所选版本';
      if (next.key) paintKey(next.key);
      badge.dataset.level = next.confidence === 'high' ? 'high' : 'medium';
      const tail = next.bpm ? `${Math.round(next.bpm)} BPM 已送入独奏`
        : '这个版本曲库没有 BPM，可手动填速度';
      setStatus(`已按《${row.title}》${formatClock(row.duration)} 接管 · ${tail}`);
      if (next.bpm || next.key) {
        window.dispatchEvent(new CustomEvent('solo-track-resolved', {detail: {track: null, analysis: next}}));
      }
    } catch {
      setStatus('按所选版本取值失败，稍后自动重试。');
    }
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

  async function runIdentify(analysis) {
    if (!identifyButton || identifyJob || !analysis?.candidates?.length) return;
    identifyJob = new AbortController();
    const {signal} = identifyJob;
    identifyButton.disabled = true;
    identifyButton.textContent = '采样中…';
    try {
      const result = await SoloIdentify.identify({
        candidates: analysis.candidates,
        signal,
        onStatus: setStatus,
      });
      if (signal.aborted) return;
      if (result.reason === 'unavailable') {
        setStatus('识别模块没有加载，刷新页面后重试。');
        return;
      }
      if (result.reason === 'silent') {
        setStatus('采样里几乎没有音乐，识别不了。确认歌曲在播放后重试。');
        return;
      }
      if (result.reason === 'no-preview') {
        setStatus('这些候选没有试听片段，无法用声音比对。');
        return;
      }
      markScored(result.scored);
      const [best, next] = result.scored;
      if (result.accept) {
        // A confirmed fingerprint is the answer to "which cut", so take the
        // route the user would otherwise take by hand.
        identifyButton.textContent = `已识别 · ${best.score.toFixed(2)}`;
        setStatus(`声音比对确认是《${best.title}》${formatClock(best.duration)}，正在接管…`);
        await adopt(best, analysis);
        return;
      }
      identifyButton.textContent = '重新采样';
      setStatus(result.reason === 'ambiguous'
        ? `声音比对没拉开差距：${best.title.slice(0, 18)} ${best.score.toFixed(2)} / ${next.title.slice(0, 18)} ${next.score.toFixed(2)}，请手动选。`
        : `声音比对最佳只有 ${best?.score.toFixed(2) ?? '0.00'}，不够确认，请手动选。`);
    } catch (error) {
      if (error.name === 'AbortError') return;
      setStatus(SoloIdentify.captureIssues[error.message] ?? '采样识别失败，可稍后重试。');
    } finally {
      identifyButton.disabled = false;
      if (identifyButton.textContent === '采样中…') identifyButton.textContent = '采样识别版本';
      identifyJob = null;
    }
  }

  async function resolve(track) {
    const key = `${track.title}\u0000${track.artist || ''}\u0000${track.duration || ''}`;
    const cached = resolved.get(key);
    if (cached) {
      current = cached;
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
      current = analysis;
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

  // Distinguish "the server is gone" from "this one poll failed". Without this
  // the card blames the service for a closed NetEase window.
  async function serviceDown() {
    try {
      const response = await fetch('/api/solo-audio/status', {cache: 'no-store'});
      return !response.ok;
    } catch {
      return true;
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
      // A fetch failure here is usually the player, not the server: the endpoint
      // answers even when NetEase is closed and returns state no-playbar. Only
      // say the service is down when the probe itself could not be reached.
      setStatus(await serviceDown()
        ? '本地服务没有响应。确认 Solo Lab 服务在运行。'
        : '播放器暂时没有响应，正在重试…');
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
    identifyJob?.abort();
    identifyJob = null;
    watchButton.textContent = '跟随播放器';
    watchButton.dataset.active = 'false';
    signature = '';
    paintIdle('已停止跟随。');
  }

  watchButton.addEventListener('click', () => (watching ? stop() : start()));
  identifyButton?.addEventListener('click', () => runIdentify(current));
  window.addEventListener('pagehide', stop);
  paintIdle('点「跟随播放器」后，切歌即自动曲库检索。');
  setTimeout(start, 200);
})();