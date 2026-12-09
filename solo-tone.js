(() => {
  'use strict';

  // `output` is not a taste knob, it is a calibration: every preset was measured
  // against the same lick and trimmed so switching presets does not jump 20 dB.
  // Changing a capture means re-running tests/tone-levels.cjs.
  //
  // The captures available are clean, distorted, twin and jcm2000, so the amp
  // names are the target voice being chased, not a claim that the exact chassis
  // was profiled. Orange already worked this way; the three below finish the set.
  const presets = [
    {id: 'texas', name: 'Texas Blues', description: 'Twin Reverb 音色 · 温暖的中频过载', capture: 'twin', ampArt: 'fender-twin-reverb.png', input: 1.45, output: 6.24, drive: 4.0, low: 82, mid: 790, midDb: 3.2, cab: 4600, level: .48, controls: [.48, .57, .14, .68]},
    {id: 'velvet', name: 'Velvet Blues', description: '圆润清音 · 箱体厚、尾音长', capture: 'clean', ampArt: 'stratocaster-black.png', input: 1.06, output: 1.224, drive: 2.8, low: 68, mid: 520, midDb: 2.5, cab: 2950, level: .77, controls: [.38, .42, .20, .68]},
    {id: 'british', name: 'British Lead', description: 'Marshall JCM2000 Crunch · 英式中频推挤', capture: 'jcm2000', ampArt: 'marshall-stack.png', input: .72, output: 2.999, drive: 6.9, low: 90, mid: 980, midDb: 3.5, cab: 3150, level: .365, controls: [.64, .51, .13, .68]},
    {id: 'classic', name: 'Classic Clean', description: 'Twin Reverb 清音 · 干净、动态大', capture: 'twin', ampArt: 'fender-twin-reverb.png', input: .83, output: 14.31, drive: 1.3, low: 65, mid: 570, midDb: -2, cab: 5300, level: 1.92, controls: [.27, .65, .18, .68]},
    {id: 'twang', name: 'Vintage Twang', description: '清脆拨弦 · 高频突出、低频收紧', capture: 'twin', ampArt: 'telecaster-butterscotch-relic.png', input: .92, output: 7.95, drive: 1.9, low: 108, mid: 1850, midDb: 3.5, cab: 5200, level: .72, controls: [.30, .76, .12, .68]},
    {id: 'orange', name: 'Orange Drive', description: '厚实的低中频过载 · OR120 风格参考', capture: 'distorted', ampArt: 'orange-or120-stack.png', input: .81, output: .668, drive: 8.2, low: 65, mid: 370, midDb: 4.5, cab: 2700, level: .387, controls: [.69, .45, .10, .68]},
    // Chime, not gain: the AC30 voice lives in a pushed upper-mid and a cut
    // bottom, so the clean capture with a brighter cab is the closest available.
    {id: 'vox', name: 'Vox Chime', description: 'AC30 风格 · 中频出头的清音', capture: 'clean', ampArt: 'vox-ac30.png', input: 1.12, output: 1.018, drive: 2.1, low: 118, mid: 1320, midDb: 4.6, cab: 4900, level: .72, controls: [.34, .72, .16, .68]},
    // Modern high gain is scooped, not mid-forward: pull the middle down and let
    // the low end carry the weight.
    {id: 'mesa', name: 'Mesa Rectifier', description: 'Dual Rectifier 风格 · 低中频凹陷的高增益', capture: 'distorted', ampArt: 'mesa-dual-rectifier-stack.png', input: .66, output: .733, drive: 9.4, low: 58, mid: 430, midDb: -4.2, cab: 3100, level: .34, controls: [.79, .50, .12, .68]},
    // The Hiwatt voice is plain and loud: almost no EQ shaping, wide and clean.
    {id: 'hiwatt', name: 'Hiwatt Custom', description: 'DR103 风格 · 平坦、干净、动态大', capture: 'jcm2000', ampArt: 'hiwatt-dr103-stack.png', input: 1.28, output: 2.806, drive: 1.6, low: 72, mid: 720, midDb: .8, cab: 5600, level: .74, controls: [.22, .60, .10, .68]}
  ];
  const controls = ['gain', 'tone', 'reverb', 'volume'];

  // Which body shape maps to which sampled pickup. Only three libraries exist, so
  // this is a promise the assets can actually keep: Strat reads the neck pickup,
  // Silver Sky the bridge, Tele the dry bridge. A preset may still override it,
  // because a preset is a pickup-AND-amp recipe, not a guitar.
  const familyBank = {
    strat: 'stratNeck',
    silverSky: 'stratBridge',
    tele: 'direct',
  };

  // Family -> description shown next to the guitar picker, including the honest
  // part: no Telecaster was profiled, so a Tele sounds like the dry bridge
  // sample rather than a Telecaster.
  const familyNote = {
    strat: 'Strat 家族 · 琴颈拾音实录',
    silverSky: 'Silver Sky 家族 · 琴桥拾音实录',
    tele: 'Tele 家族 · 琴桥干声（无 Telecaster 实录）',
  };
  const stratPitches = [43, 45, 48, 52, 55, 57, 60, 62, 64, 67, 70, 73, 76];
  const banks = {
    direct: {folder: 'freepats-direct', name: 'FreePats Fender 电吉他 · 琴桥干声',
      pitches: [41, 45, 48, 50, 52, 55, 59, 61, 64, 67, 71, 72, 74, 77, 80, 82, 85],
      soft: [45, 48, 52, 55], alternate: [45, 48, 52]},
    stratNeck: {folder: 'strat-neck', name: 'Fender Stratocaster · 琴颈实录', pitches: stratPitches},
    stratBridge: {folder: 'strat-bridge', name: 'Fender Stratocaster · 琴桥实录', pitches: stratPitches}
  };
  const compareLick = [57, 60, 62, 63, 64, 67, 64, 62, 60, 57];
  const sampleDuration = 1.7;
  const settingsKey = 'puppy-guitarist-tone-v1';
  const sampleBase = new URL('assets/instruments/', document.currentScript.src);
  const bankPromises = new Map();

  function prepareBank(id = 'direct') {
    if (bankPromises.has(id)) return bankPromises.get(id);
    const specification = banks[id];
    const loading = (async () => {
      const decode = new OfflineAudioContext(1, 1, 44100);
      async function load(filename) {
        const response = await fetch(new URL(`${specification.folder}/${filename}.wav`, sampleBase));
        if (!response.ok) throw new Error(`Sample ${filename} unavailable`);
        return decode.decodeAudioData(await response.arrayBuffer());
      }
      const zones = await Promise.all(specification.pitches.map(async pitch => {
        const [picked, soft, alternate] = await Promise.all([
          load(pitch),
          specification.soft?.includes(pitch) ? load(`${pitch}-soft`).catch(() => null) : null,
          specification.alternate?.includes(pitch) ? load(`${pitch}-alt`).catch(() => null) : null
        ]);
        return {pitch, picked, soft, alternate};
      }));
      return {name: specification.name, zones};
    })().catch(() => {
      bankPromises.delete(id);
      return null;
    });
    bankPromises.set(id, loading);
    return loading;
  }

  function makeCurve() {
    return Float32Array.from({length: 2049}, (_, i) => Math.tanh((i / 1024 - 1) * 2));
  }

  function roomResponse(audio) {
    const length = Math.round(audio.sampleRate * .62);
    const room = audio.createBuffer(2, length, audio.sampleRate);
    let random = 13;
    for (let channel = 0; channel < room.numberOfChannels; channel++) {
      const response = room.getChannelData(channel);
      for (let i = Math.round(audio.sampleRate * .019); i < length; i++) {
        random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
        response[i] = (random / 0x80000000 - 1) * (1 - i / length) ** 3;
      }
    }
    return room;
  }

  function filter(audio, type, frequency, gain = 0) {
    const node = audio.createBiquadFilter();
    node.type = type;
    node.frequency.value = frequency;
    node.gain.value = gain;
    return node;
  }

  function makeStage(audio, destination, input, response, preset, amp = null) {
    const highpass = filter(audio, 'highpass', preset.low);
    const mid = filter(audio, 'peaking', preset.mid, preset.midDb);
    const drive = audio.createGain();
    const ampNode = amp?.node ?? audio.createWaveShaper();
    if (!amp) {
      ampNode.curve = makeCurve();
      ampNode.oversample = '2x';
    }
    const cabinet = amp?.captureType === 'amp+cab' ? null : amp?.ir ? audio.createConvolver() : filter(audio, 'lowpass', preset.cab);
    if (amp?.ir && cabinet) cabinet.buffer = amp.ir;
    const tone = filter(audio, 'highshelf', 1450);
    const volume = audio.createGain();
    const wet = audio.createGain();
    const reverb = audio.createConvolver();
    reverb.buffer = response;
    const fade = audio.createGain();
    fade.gain.value = 0;
    input.connect(highpass).connect(mid).connect(drive).connect(ampNode);
    if (cabinet) ampNode.connect(cabinet).connect(tone);
    else ampNode.connect(tone);
    tone.connect(volume).connect(fade).connect(destination);
    volume.connect(reverb).connect(wet).connect(fade);
    return {
      fade: fade.gain,
      set(values, time) {
        drive.gain.setTargetAtTime(amp ? (preset.input ?? 1) * (.48 + values.gain * 1.15) : preset.drive * (.28 + values.gain * 1.65), time, .009);
        tone.gain.setTargetAtTime((values.tone - .5) * 19, time, .009);
        wet.gain.setTargetAtTime(values.reverb * .68, time, .015);
        volume.gain.setTargetAtTime(values.volume * (amp ? preset.output ?? 1 : preset.level), time, .009);
      },
      disconnect() {
        input.disconnect(highpass);
        for (const node of [highpass, mid, drive, ampNode, cabinet, tone, volume, reverb, wet, fade]) node?.disconnect();
        amp?.dispose?.();
      }
    };
  }

  class ToneEngine {
    constructor(audio, destination, bank) {
      this.audio = audio;
      this.bank = bank;
      this.input = audio.createGain();
      this.input.gain.value = .72;
      this.master = audio.createGain();
      this.limiter = audio.createWaveShaper();
      this.limiter.curve = Float32Array.from({length: 1025}, (_, i) => {
        const x = i / 512 - 1;
        return Math.abs(x) <= .7 ? x : Math.sign(x) * (.7 + .14 * Math.tanh((Math.abs(x) - .7) / .14));
      });
      this.master.connect(this.limiter).connect(destination);
      this.room = roomResponse(audio);
      this.voices = [];
      this.take = 0;
    }

    select(preset, values, amp = null) {
      const time = this.audio.currentTime;
      const previous = this.stage;
      this.preset = preset;
      this.activeAmp = amp;
      this.stage = makeStage(this.audio, this.master, this.input, this.room, preset, amp);
      this.stage.set(values, time);
      this.stage.fade.setValueAtTime(previous ? 0 : 1, time);
      if (previous) {
        previous.fade.cancelAndHoldAtTime(time);
        previous.fade.linearRampToValueAtTime(0, time + .028);
        this.stage.fade.linearRampToValueAtTime(1, time + .028);
        setTimeout(() => previous.disconnect(), 60);
      }
    }

    adjust(values) { this.stage.set(values, this.audio.currentTime); }

    play(event, time = this.audio.currentTime) {
      const audio = this.audio;
      const envelope = audio.createGain();
      const tail = this.voices.at(-1);
      const release = event.rate >= 10 ? .026 : .046;
      if (tail && tail.end > time + release) {
        tail.envelope.cancelAndHoldAtTime(time);
        tail.envelope.linearRampToValueAtTime(0, time + release - .004);
        tail.source.stop(time + release);
        tail.end = time + release;
      }
      const oldest = this.voices[0];
      if (this.voices.length >= 4 && oldest.end > time + .006) {
        oldest.envelope.cancelAndHoldAtTime(time);
        oldest.envelope.linearRampToValueAtTime(0, time + .005);
        oldest.source.stop(time + .006);
        oldest.end = time + .006;
      }
      let source;
      let duration = sampleDuration;
      if (this.bank) {
        const zone = this.bank.zones.reduce((best, candidate) =>
          Math.abs(candidate.pitch - event.pitch) < Math.abs(best.pitch - event.pitch) ? candidate : best);
        const soft = event.velocity < .75 || event.articulation === 'hammer-on';
        const alternate = (event.take ?? this.take++) % 2 !== 0;
        source = audio.createBufferSource();
        source.buffer = (soft && zone.soft) || (alternate && zone.alternate) || zone.picked;
        source.playbackRate.value = 2 ** ((event.pitch - zone.pitch) / 12);
        duration = Math.min(duration, source.buffer.duration / source.playbackRate.value);
      } else {
        source = audio.createOscillator();
        const harmonics = Float32Array.from([0, 1, .56, .33, .20, .10, .06]);
        source.setPeriodicWave(audio.createPeriodicWave(new Float32Array(harmonics.length), harmonics));
        source.frequency.value = 440 * 2 ** ((event.pitch - 69) / 12);
        duration = .66;
      }
      const attack = event.articulation === 'hammer-on' ? .012 : .001;
      const strength = event.velocity ** 1.6 * (this.bank ? .72 : .16);
      envelope.gain.setValueAtTime(0, time);
      envelope.gain.linearRampToValueAtTime(strength, time + attack);
      if (this.bank) envelope.gain.setValueAtTime(strength, time + duration * .86);
      else envelope.gain.exponentialRampToValueAtTime(strength * .28, time + duration * .74);
      envelope.gain.linearRampToValueAtTime(0, time + duration);
      if (event.articulation === 'bend') {
        source.detune.setValueAtTime(0, time + .018);
        source.detune.setValueCurveAtTime(Float32Array.of(0, 17, 52, 112, 165, 195, 200), time + .024, .16);
      } else if (event.articulation === 'slide') {
        const interval = event.fromPitch === undefined ? -135 : (event.fromPitch - event.pitch) * 100;
        source.detune.setValueAtTime(Math.max(-325, Math.min(325, interval)), time);
        source.detune.linearRampToValueAtTime(0, time + .065);
      } else if (event.articulation === 'vibrato') {
        const length = duration - .095;
        const curve = Float32Array.from({length: 64}, (_, i) => 13 * (1 - Math.cos(i * length * 5.4 * Math.PI * 2 / 63)) * Math.min(1, i / 8));
        source.detune.setValueCurveAtTime(curve, time + .085, length);
      }
      source.connect(envelope).connect(this.input);
      source.start(time);
      source.stop(time + duration);
      const voice = {source, envelope: envelope.gain, end: time + duration};
      this.voices.push(voice);
      source.onended = () => {
        source.disconnect();
        envelope.disconnect();
        this.voices = this.voices.filter(other => other !== voice);
      };
    }

    mute() {
      const time = this.audio.currentTime;
      for (const voice of this.voices) {
        if (voice.end <= time) continue;
        if (voice.end > time + .022) {
          voice.envelope.cancelAndHoldAtTime(time);
          voice.envelope.linearRampToValueAtTime(0, time + .012);
          voice.source.stop(time + .016);
          voice.end = time + .016;
        }
      }
      this.master.gain.setTargetAtTime(0, time, .012);
    }

    unmute() { this.master.gain.setTargetAtTime(1, this.audio.currentTime, .012); }
  }

  function settings(preset, stored = {}) {
    return Object.fromEntries(controls.map((name, index) => [name,
      Number.isFinite(stored?.[name]) ? Math.min(1, Math.max(0, stored[name])) : preset.controls[index]]));
  }

  function readSettings() {
    try { return JSON.parse(localStorage.getItem(settingsKey)) ?? {}; }
    catch { return {}; }
  }

  function saveSettings(value) {
    try { localStorage.setItem(settingsKey, JSON.stringify(value)); }
    catch { /* Settings remain available for this session. */ }
  }

  globalThis.PuppyTone = {ToneEngine, presets, settings, controls, compareLick, prepareBank, readSettings, saveSettings,
    familyBank, familyNote, banks};
})();
