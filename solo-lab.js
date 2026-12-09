(() => {
  'use strict';

  const names = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
  // Only models with a PNG on disk. The desktop app can synthesise three more
  // Silver Sky colours at runtime; the browser has no such step, so listing them
  // here would give the player a menu item that paints nothing.
  const guitarModels = [
    ['stratocaster-sunburst', 'Fender ST · 三色日落', 'strat'],
    ['stratocaster-black', 'Fender ST · 经典黑', 'strat'],
    ['stratocaster-srv-relic', 'Fender ST · SRV Relic', 'strat'],
    ['silver-sky-blue', 'PRS Silver Sky · 天空蓝', 'silverSky'],
    ['telecaster-1951', 'Fender Tele · 1951 奶油黄', 'tele'],
    ['telecaster-butterscotch-relic', 'Fender Tele · 做旧奶油黄', 'tele'],
    ['telecaster-sunburst', 'Fender Tele · 三色日落', 'tele'],
    ['telecaster-sunburst-relic', 'Fender Tele · 做旧日落', 'tele'],
    ['telecaster-candy-apple-red', 'Fender Tele · 苹果红', 'tele'],
  ];
  const progression = [0, 0, 0, 0, 5, 5, 0, 0, 7, 5, 0, 7];
  const byId = id => document.getElementById(id);
  const key = byId('key');
  const style = byId('style');
  const backing = byId('backing');
  const bpm = byId('bpm');
  const start = byId('start');
  const tapButton = byId('tap');
  const backingHint = byId('backing-hint');
  const play = byId('play');
  const readout = byId('readout');
  const noteText = byId('note');
  const phraseText = byId('phrase');
  const meter = [...document.querySelectorAll('.meter span')];
  const tone = window.PuppyTone;
  const presetSelect = byId('tone-preset');
  const compare = byId('tone-compare');
  const toneStatus = byId('tone-status');
  const toneDescription = byId('tone-description');
  const toneSliders = Object.fromEntries(tone.controls.map(name => [name, byId('tone-' + name)]));
  const engine = new window.PuppySolo.SoloEngine(window.PuppyLicks);
  const stored = tone.readSettings();
  const presetSettings = {...stored.settings};
  const ampLibrary = import('./assets/amp/capture.js?v=2').catch(() => null);

  for (const [index, name] of names.entries()) key.add(new Option(name, index));
  key.value = '9';
  for (const preset of tone.presets) presetSelect.add(new Option(preset.name, preset.id));
  presetSelect.value = tone.presets.some(preset => preset.id === stored.preset) ? stored.preset : tone.presets[0].id;

  let audio;
  let toneLoad;
  let toneRequest;
  let output;
  let toneEngine;
  let timer = null;
  let audition = null;
  let listening = false;
  let startVersion = 0;
  let sessionId = 0;
  let origin = 0;
  let nextBeat = 0;
  let taps = [];
  let lastLead = null;
  let direction = 1;
  let lastKeyTime = null;
  let guitarFamily = 'strat';
  let sequenceTimers = [];
  // A three-way switch, not a dropdown: switching modes is the most frequent
  // action on this page, so it should not need two clicks and a menu.
  const modeInputs = [...document.querySelectorAll('input[name="key-mode"]')];
  const mode = {get value() {
    return modeInputs.find(input => input.checked)?.value ?? 'melody';
  }};
  const guitarSelect = byId('guitar-model');
  const guitarHint = byId('guitar-hint');
  let history = [];
  let visualReady = false;
  let frame = 0;

  const visual = window.KuroRenderer;
  const template = window.KuroSpec.OFFICIAL_TEMPLATES.find(({id}) => id === 'black');
  const skin = window.KuroSpec.resolveSkin({...template.skin, renderStyle: 'beagle'});
  const visualState = visual.createDefaultState();
  visualState.fretPosition = .5;
  const visualContext = byId('guitarist').getContext('2d');

  const beatSeconds = () => 60 / Math.max(45, Math.min(210, Number(bpm.value) || 96));
  const tonic = () => Number(key.value);
  const playing = () => timer !== null;

  function selectedPreset() { return tone.presets.find(preset => preset.id === presetSelect.value); }
  // The guitar chooses the pickup sample; the preset keeps the amp. A preset that
  // names a pickup explicitly still wins, because "Texas Blues" is a neck-pickup
  // recipe and swapping a Tele under it should not silently make it a bridge.
  function bankFor(preset) { return preset.instrument ?? tone.familyBank[guitarFamily] ?? 'stratNeck'; }
  // Read back what the engine is really using, so the hint reports the truth
  // rather than what the picker intends.
  function activeBankLabel() { return toneEngine?.bank?.name ?? '采样库尚未装载'; }
  function values() { return tone.settings(selectedPreset(), presetSettings[presetSelect.value]); }

  function updateTonePreset() {
    const preset = selectedPreset();
    const settings = values();
    for (const name of tone.controls) {
      toneSliders[name].value = Math.round(settings[name] * 100);
      byId('tone-' + name + '-value').value = toneSliders[name].value;
    }
    toneDescription.textContent = preset.description;
    window.KuroGuitar.setAmplifier(preset.ampArt).then(() => {
      if (!frame) drawGuitarist();
    }).catch(() => {});
    tone.prepareBank(bankFor(preset));
    ampLibrary.then(library => library?.prepareCapture(preset.capture)).catch(() => {});
    if (toneEngine) toneLoad = loadTone(preset);
    else toneStatus.textContent = '采样和音箱模型正在预加载，点击试听开启音频。';
  }

  function useTone(preset, bank, amp) {
    toneEngine.bank = bank;
    toneEngine.select(preset, values(), amp);
    if (amp) {
      amp.node.addEventListener('processorerror', () => {
        if (toneEngine.activeAmp === amp && preset === selectedPreset()) useTone(preset, bank, null);
      }, {once: true});
    }
    toneStatus.textContent = [bank?.name ?? '合成拨弦备用音源', amp?.name ?? '轻量音箱模拟已启用'].join(' · ');
  }

  async function loadTone(preset) {
    toneRequest?.abort();
    toneRequest = new AbortController();
    const {signal} = toneRequest;
    toneStatus.textContent = `正在加载 ${preset.name} 音色…`;
    const [bank, amp] = await Promise.all([
      tone.prepareBank(bankFor(preset)).then(bank => bank ?? tone.prepareBank()),
      ampLibrary.then(library => library?.createAmp(audio, preset.capture, {signal})).catch(() => null)
    ]);
    if (signal.aborted) {
      amp?.dispose();
      return;
    }
    useTone(preset, bank, amp);
  }

  function drawGuitarist() {
    frame = 0;
    if (!visualReady) return;
    const now = audio?.currentTime ?? 0;
    const age = lastLead ? Math.max(0, now - lastLead.time) : Infinity;
    const articulation = lastLead?.articulation;
    const tap = age < .18 ? Math.sin(Math.PI * age / .18) * (articulation === 'hammer-on' ? .22 : 1) : 0;
    visualState.time = now;
    visualState.strumOffset = tap * (lastLead?.direction ?? 1);
    visualState.rightPawActive = tap * .65;
    if (lastLead) {
      const motion = age < .22 && articulation === 'bend' ? .07 * Math.sin(Math.PI * age / .22)
        : age < .25 && articulation === 'vibrato' ? .035 * Math.sin(2 * Math.PI * age * 7) : 0;
      const pitch = Math.max(0, Math.min(1, (lastLead.pitch - window.PuppySolo.rootMidi(tonic())) / 20 + motion));
      visualState.fretPosition += (pitch - visualState.fretPosition) * (articulation === 'slide' ? .14 : .24);
    }
    visual.drawScene(visualContext, skin, visualState, {instrument: window.KuroGuitar});
    if (playing() || age < .22 || audition !== null) frame = requestAnimationFrame(drawGuitarist);
  }

  Promise.all([window.KuroGuitar.ready, visual.preloadBeagleParts()]).then(() => {
    visual.preloadSpecialAssets('beagle', () => {
      visualReady = true;
      if (!frame) drawGuitarist();
    });
  }).catch(() => byId('guitarist').setAttribute('hidden', ''));

  async function setupAudio() {
    if (!audio) {
      try { audio = new AudioContext({latencyHint: 'interactive', sampleRate: 48000}); }
      catch { audio = new AudioContext({latencyHint: 'interactive'}); }
      output = audio.createGain();
      output.gain.value = 0;
      const compressor = audio.createDynamicsCompressor();
      output.connect(compressor).connect(audio.destination);
    }
    await audio.resume();
    if (!toneEngine) {
      toneEngine = new tone.ToneEngine(audio, audio.destination, null);
      toneLoad = loadTone(selectedPreset());
    }
    let ready;
    do {
      ready = toneLoad;
      await ready;
    } while (ready !== toneLoad);
  }

  function backingVoice(note, time, duration, velocity, wave) {
    const osc = audio.createOscillator();
    const envelope = audio.createGain();
    osc.frequency.value = 440 * 2 ** ((note - 69) / 12);
    osc.type = wave;
    envelope.gain.setValueAtTime(.001, time);
    envelope.gain.exponentialRampToValueAtTime(velocity, time + .009);
    envelope.gain.exponentialRampToValueAtTime(.001, time + duration);
    const cutoff = audio.createBiquadFilter();
    cutoff.type = 'lowpass';
    cutoff.frequency.setValueAtTime(1800, time);
    cutoff.frequency.exponentialRampToValueAtTime(390, time + duration);
    osc.connect(cutoff).connect(envelope).connect(output);
    osc.start(time);
    osc.stop(time + duration + .02);
    osc.onended = () => { osc.disconnect(); cutoff.disconnect(); envelope.disconnect(); };
  }

  function align(time) {
    origin = time;
    nextBeat = 0;
  }

  function schedule() {
    const now = audio.currentTime;
    const beat = beatSeconds();
    if (origin + nextBeat * beat < now - beat * 2) align(now + .04);
    const ahead = now + .07;
    const builtIn = backing.value === 'builtIn';
    // Silent backing still walks the bar clock so the solo lines up with the
    // beat, but it makes no sound: background movement is not worth hearing.
    const sentinel = backing.value === 'silent' || builtIn;
    while (origin + nextBeat * beat < ahead) {
      const time = origin + nextBeat * beat;
      if (builtIn && time >= now) {
        const bar = Math.floor(nextBeat / 4) % 12;
        const chordRoot = 24 + tonic() + progression[bar];
        backingVoice(chordRoot + [0, 7, 9, 10][nextBeat % 4], time, beat * .68, .105, 'triangle');
        if (nextBeat % 2 === 1) {
          for (const interval of [4, 10, 14]) backingVoice(chordRoot + 12 + interval, time, beat * .38, .036, 'sine');
        }
      }
      nextBeat++;
    }
    const count = Math.max(0, Math.floor((now - origin) / beat));
    meter.forEach((mark, index) => mark.classList.toggle('current', (sentinel || taps.length >= 4) && index === count % 4));
    const mode = builtIn ? `第 ${Math.floor(count / 4) % 12 + 1} 小节` : '逐键独奏';
    const next = `${mode} · ${names[tonic()]} · ${Math.round(60 / beat)} BPM`;
    if (readout.textContent !== next) readout.textContent = next;
  }

  function stopAudition() {
    if (audition === null) return;
    clearTimeout(audition);
    audition = null;
    compare.textContent = '试听同一条乐句';
    if (!playing()) toneEngine.mute();
  }

  function toggle() {
    if (!playing()) return openSolo();
    clearInterval(timer);
    timer = null;
    for (const pending of sequenceTimers) clearTimeout(pending);
    sequenceTimers = [];
    stopAudition();
    toneEngine.mute();
    output.gain.setTargetAtTime(0, audio.currentTime, .015);
    meter.forEach(mark => mark.classList.remove('current'));
    engine.reset();
    readout.textContent = '已停止。';
    noteText.textContent = '';
    phraseText.textContent = '';
    start.textContent = '开始试听';
    lastLead = null;
    cancelAnimationFrame(frame);
    drawGuitarist();
  }

  async function openSolo() {
    const request = ++startVersion;
    start.disabled = true;
    try {
      await setupAudio();
      if (request !== startVersion || listening) return;
      stopAudition();
      toneEngine.unmute();
      output.gain.setTargetAtTime(.8, audio.currentTime, .02);
      const elapsed = (performance.now() - (taps.at(-1) ?? -Infinity)) / 1000;
      const beat = beatSeconds();
      const now = audio.currentTime;
      align(taps.length >= 4 && elapsed < 8 ? now + beat - elapsed % beat : now + .06);
      timer = setInterval(schedule, 25);
      schedule();
      start.textContent = '停止';
      play.focus({preventScroll: true});
    } catch {
      readout.textContent = '浏览器无法开启音频。';
    } finally {
      if (!listening && request === startVersion) start.disabled = false;
    }
  }

  function perform(event, inputTimestamp = null) {
    const time = audio.currentTime;
    toneEngine.play(event, time);
    const dispatchMs = performance.now() - event.timestamp;
    direction = -direction;
    lastLead = {...event, time, direction};
    const note = `${names[event.pitch % 12]}${Math.floor(event.pitch / 12) - 1}`;
    const label = event.mode === 'melody' ? `旋律第 ${event.step}/${event.length} 音`
      : event.rate ? `${event.rate} 键/秒`
      : event.mode === 'lick' ? `乐句 ${event.step}/${event.length}` : '音色试听';
    noteText.textContent = `${note} · ${label}`;
    phraseText.textContent = `${event.phraseName} · ${event.step}/${event.length} · 调度 ${dispatchMs.toFixed(1)} ms`;
    history = [...history.slice(-5), note];
    const inputDelay = inputTimestamp === null ? '' : ` · 键盘事件到调度 ${Math.max(0, performance.now() - inputTimestamp).toFixed(1)} ms`;
    byId('performance-last').textContent = `${event.phraseId ?? '对比乐句'} · MIDI ${event.pitch} · ${event.articulation}${inputDelay}`;
    // The anchor is the promise lick mode makes: this key always starts here.
    // It is shown separately because a lick fires several notes, and the "last"
    // readout would otherwise drift to whichever note the burst reached.
    if (event.mode === 'lick' && event.step === 1) {
      byId('performance-anchor').textContent = `锚点 MIDI ${event.pitch} · ${event.phraseName}`;
    }
    byId('performance-history').textContent = history.join(' · ');
    if (!frame) frame = requestAnimationFrame(drawGuitarist);
  }

  function trigger(accent = false, inputTimestamp = null, code = 'Space') {
    if (!playing()) return;
    const time = performance.now();
    stopAudition();
    const keys = window.PuppyKeys;
    if (mode.value === 'melody') {
      // Melody mode is the original behaviour: every press advances one shared
      // line, and typing speed picks the next phrase. Keys are an instrument you
      // play along with, not a keyboard of separate sounds.
      const event = engine.trigger(time, {sessionId, tonic: tonic(), style: style.value}, accent);
      lastKeyTime = time;
      if (!event) return;
      event.mode = 'melody';
      perform(event, inputTimestamp);
      return;
    }
    if (mode.value === 'performance') {
      // Performance mode: the physical position of the key is the pitch. Nothing
      // walks a cursor, so a key sounds the same every time it is pressed.
      const sinceLast = lastKeyTime === null ? Infinity : time - lastKeyTime;
      const event = keys.performanceEvent(code, {tonic: tonic(), style: style.value, timestamp: time, sinceLast, accent});
      lastKeyTime = time;
      if (!event) return;
      event.rate = Math.min(20, Math.round(1000 / Math.max(60, sinceLast || 60)));
      perform(event, inputTimestamp);
      return;
    }
    // Lick mode: one key, one phrase, always the same phrase from the same note.
    // Nothing is a cursor here either, so pressing a key twice repeats itself.
    const anchor = keys.lickAnchor(code, {tonic: tonic(), style: style.value});
    const notes = engine.lickPhrase(time, {
      tonic: tonic(), style: style.value,
      anchorPitch: anchor?.anchorPitch ?? keys.pitchFor('KeyA', {tonic: tonic(), style: style.value}),
    }, accent);
    if (!notes.length) return;
    lastKeyTime = time;
    playSequence(notes, inputTimestamp);
  }

  // A lick fires as a burst rather than a single note. The first note goes out
  // immediately so the key feels connected; the rest follow on their own delays.
  function playSequence(notes, inputTimestamp = null) {
    const timers = [];
    const fire = index => {
      const note = notes[index];
      perform({...note, timestamp: performance.now(), rate: null}, index === 0 ? inputTimestamp : null);
      if (index + 1 < notes.length) timers.push(setTimeout(() => fire(index + 1), notes[index + 1].delay - (note.delay ?? 0)));
    };
    fire(0);
    sequenceTimers.push(...timers);
    if (sequenceTimers.length > 64) sequenceTimers = sequenceTimers.slice(-64);
  }

  async function auditionTone() {
    if (audition !== null) {
      stopAudition();
      return;
    }
    compare.disabled = true;
    const request = startVersion;
    try {
      await setupAudio();
      if (listening || request !== startVersion) return;
      toneEngine.unmute();
      const notes = tone.compareLick;
      let index = 0;
      const playStep = () => {
        const step = ++index;
        perform({timestamp: performance.now(), pitch: notes[step - 1], fromPitch: notes[step - 2], take: step,
          velocity: [.87, .68, .74, .66, .83, .87, .74, .66, .74, .82][step - 1],
          articulation: step === 6 ? 'bend' : step === notes.length ? 'vibrato' : 'pick',
          phraseName: '音色对比', step, length: notes.length});
        if (step < notes.length) audition = setTimeout(playStep, step % 4 === 0 ? 265 : 150);
        else {
          audition = null;
          compare.textContent = '试听同一条乐句';
        }
      };
      compare.textContent = '停止音色试听';
      playStep();
    } catch {
      toneStatus.textContent = '浏览器无法开启音频。';
    } finally {
      compare.disabled = listening;
    }
  }

  start.addEventListener('click', toggle);
  byId('play-note').addEventListener('click', () => trigger(false, null, 'KeyA'));
  const modeHints = {
    performance: '演奏（实验）：Z 行最低、Q 行最高，行内从左到右升高。同一按键每次发出同一个音。',
    lick: '乐句模式：按键决定乐句从哪个音起，同一个键每次起同一句、同一个音，且不离开当前调性。',
    melody: '旋律模式：每按一次就弹下一个音，打字快慢影响下一条乐句。',
  };
  const modeReadouts = {
    performance: '演奏（实验） · 每个键位一个音',
    lick: '乐句模式 · 按键起句',
    melody: '旋律模式 · 连贯推进',
  };
  function paintModeHint() {
    byId('key-hint').textContent = modeHints[mode.value];
  }
  for (const input of modeInputs) input.addEventListener('change', () => {
    // Switching mode resets the walking cursor: dragging a lick halfway through
    // into performance mode would leave the phrase cursor pointing at nothing.
    startVersion++;
    sessionId++;
    engine.reset();
    lastKeyTime = null;
    if (playing() && backing.value !== 'builtIn') align(audio.currentTime + .06);
    paintModeHint();
    readout.textContent = modeReadouts[mode.value];
  });
  byId('performance-clear').addEventListener('click', () => {
    history = [];
    byId('performance-last').textContent = '等待按键';
    byId('performance-history').textContent = '';
  });
  document.addEventListener('keydown', event => {
    if (!playing() || !window.PuppySolo.acceptsKey(event) ||
        event.target.closest('input, select, textarea, button, a, audio, summary, [contenteditable]')) return;
    if (event.code === 'Space' || event.code === 'Backspace') event.preventDefault();
    trigger(event.code === 'Enter' || event.code === 'NumpadEnter', event.timeStamp, event.code);
  });

  tapButton.addEventListener('click', () => {
    const now = performance.now();
    if (now - (taps.at(-1) ?? now) > 2000) taps = [];
    taps = [...taps.slice(-5), now];
    if (taps.length < 4) {
      backingHint.textContent = `已记录 ${taps.length} 拍，继续跟拍。`;
      return;
    }
    bpm.value = Math.round(Math.max(45, Math.min(210, 60_000 * (taps.length - 1) / (now - taps[0]))));
    if (playing()) align(audio.currentTime + beatSeconds());
    backingHint.textContent = `手动跟拍 · ${bpm.value} BPM`;
  });

  function updateBacking() {
    startVersion++;
    sessionId++;
    engine.reset();
    taps = [];
    tapButton.hidden = backing.value !== 'external';
    backingHint.textContent = backing.value === 'builtIn' ? '内置伴奏使用这里设置的主音和速度。'
      : backing.value === 'silent' ? '背景不出声，只走节拍给小犬对齐。主音和速度仍按这里设定。'
      : '独奏跟着按键立即发声。可手动设置主音，或采用下方的估算值。';
    if (playing()) toggle();
    else stopAudition();
    if (!listening) start.disabled = false;
  }
  backing.addEventListener('change', updateBacking);
  key.addEventListener('change', () => { if (playing() && backing.value !== 'external' && backing.value !== 'file') align(audio.currentTime + .06); });
  bpm.addEventListener('change', () => {
    bpm.value = Math.round(60 / beatSeconds());
    taps = [];
    if (playing()) align(audio.currentTime + .06);
  });
  window.addEventListener('solo-track-session', () => { sessionId++; });
  window.addEventListener('solo-track-resolved', ({detail}) => {
    const {analysis} = detail;
    if (!analysis?.match) return;
    // A resolved track is authoritative enough to drive the solo immediately:
    // the player just told us what it is playing, and the library told us how
    // fast it is. Waiting on a 15 second capture here would be worse than the
    // estimate it produces.
    if (analysis.bpm) {
      bpm.value = Math.round(analysis.bpm);
      if (playing()) align(audio.currentTime + beatSeconds());
    }
    if (analysis.key) key.value = String(analysis.key.tonic);
    backingHint.textContent = analysis.bpm
      ? `曲库直读 · ${Math.round(analysis.bpm)} BPM · ${analysis.match.title}`
      : `曲库已对上《${analysis.match.title}》，速度待定。`;
  });
  window.addEventListener('solo-capture-state', ({detail}) => {
    listening = detail;
    start.disabled = listening;
    compare.disabled = listening;
    if (listening) {
      startVersion++;
      if (playing()) toggle();
      else stopAudition();
      toneEngine?.mute();
    }
  });
  compare.addEventListener('click', auditionTone);
  presetSelect.addEventListener('change', () => {
    updateTonePreset();
    tone.saveSettings({preset: presetSelect.value, settings: presetSettings});
  });
  for (const name of tone.controls) {
    toneSliders[name].addEventListener('input', () => {
      const settings = {...values(), [name]: Number(toneSliders[name].value) / 100};
      presetSettings[presetSelect.value] = settings;
      byId('tone-' + name + '-value').value = toneSliders[name].value;
      if (toneEngine?.preset === selectedPreset()) toneEngine.adjust(settings);
    });
    toneSliders[name].addEventListener('change', () => tone.saveSettings({preset: presetSelect.value, settings: presetSettings}));
  }

  // Fill the guitar picker and wire the swap. Choosing a body changes three
  // things at once: the drawing, the pickup sample, and the hint that says which
  // of the two libraries is actually playing.
  for (const [file, label, family] of guitarModels) guitarSelect.add(new Option(label, file));
  guitarSelect.value = 'stratocaster-sunburst';
  function paintGuitarHint() {
    const note = tone.familyNote[guitarFamily] ?? '';
    const override = selectedPreset().instrument ? '当前预设自带拾音设定，优先于琴型。' : '';
    guitarHint.textContent = `换琴会同步换拾音：${note}。${override}`.replace('。。', '。');
  }
  guitarSelect.addEventListener('change', async () => {
    const entry = guitarModels.find(([file]) => file === guitarSelect.value);
    if (!entry) return;
    const [, , family] = entry;
    const familyChanged = family !== guitarFamily;
    guitarFamily = family;
    await window.KuroGuitar.setGuitar(`${guitarSelect.value}.png`);
    paintGuitarHint();
    if (!frame) drawGuitarist();
    // Same family means the same sample library, so reloading the bank there
    // would only cause a pointless glitch.
    if (familyChanged && toneEngine) toneLoad = loadTone(selectedPreset());
  });

  updateBacking();
  updateTonePreset();
  paintModeHint();
  paintGuitarHint();
})();
