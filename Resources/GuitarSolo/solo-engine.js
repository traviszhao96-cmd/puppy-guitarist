(() => {
  'use strict';

  const pauseMs = 1500;
  const historyMs = 1000;
  const rootMidi = tonic => 48 + tonic;
  const triggerCode = /^(Key[A-Z]|Digit[0-9]|Numpad[0-9]|Space|Enter|NumpadEnter|Backspace|Backquote|Minus|Equal|BracketLeft|BracketRight|Backslash|Semicolon|Quote|Comma|Period|Slash|IntlBackslash|IntlRo|IntlYen|NumpadDecimal|NumpadAdd|NumpadSubtract|NumpadMultiply|NumpadDivide)$/;

  function acceptsKey(event) {
    return !event.repeat && !event.isComposing && !event.ctrlKey && !event.metaKey && !event.altKey && triggerCode.test(event.code);
  }

  class SoloEngine {
    constructor(library) {
      this.library = library;
      this.serial = 0;
      this.reset();
    }

    reset() {
      this.phrase = null;
      this.recent = [];
      this.lastTime = -Infinity;
      this.lastPitch = null;
      this.cursor = 0;
      this.context = null;
      this.played = new Map();
      this.recentPhrases = [];
    }

    trigger(timestamp, {sessionId, tonic, style}, accent = false) {
      const signature = `${sessionId}:${tonic}:${style}`;
      if (signature !== this.context) {
        this.reset();
        this.context = signature;
      }
      this.recent = this.recent.filter(time => timestamp - time < historyMs);
      this.recent.push(timestamp);
      const rate = this.recent.length;
      const root = rootMidi(tonic);
      if (!this.phrase || timestamp - this.lastTime >= pauseMs || this.cursor >= this.phrase.notes.length) {
        const targetEnergy = Math.min(.90, .22 + rate * .074);
        const choices = this.library.filter(phrase => phrase.style === style && phrase.id !== this.phrase?.id);
        const fresh = choices.filter(phrase => !this.recentPhrases.includes(phrase.id));
        const score = phrase => {
          const jump = this.lastPitch === null ? 0 : Math.abs(root + phrase.notes[0].offset - this.lastPitch);
          return 1 - Math.abs(phrase.energy - targetEnergy) - Math.min(12, jump) * .028 - (this.played.get(phrase.id) ?? 0) * .13;
        };
        this.phrase = (fresh.length ? fresh : choices).reduce((best, phrase) => !best || score(phrase) > score(best) ? phrase : best, null);
        this.cursor = 0;
        if (!this.phrase) return null;
        this.played.set(this.phrase.id, (this.played.get(this.phrase.id) ?? 0) + 1);
        this.recentPhrases = [...this.recentPhrases.slice(-4), this.phrase.id];
      }
      const note = this.phrase.notes[this.cursor++];
      const pitch = root + note.offset;
      const fromPitch = this.lastPitch ?? undefined;
      this.lastPitch = pitch;
      this.lastTime = timestamp;
      return {
        id: ++this.serial, pitch, fromPitch, timestamp, rate,
        velocity: Math.min(1, note.velocity + (accent ? .13 : 0) + Math.min(.10, rate * .01)),
        articulation: note.articulation,
        phraseId: this.phrase.id, phraseName: this.phrase.name, step: this.cursor, length: this.phrase.notes.length
      };
    }

    // Lick mode with a keyboard anchor: pressing a key starts a phrase, it does
    // not advance a shared cursor. Each key owns one lick, picked from the key's
    // own position, so the same key always begins on the same note with the same
    // shape. Notes are walked along the scale ladder, which is what keeps a bend
    // or a slide inside the current key.
    lickPhrase(timestamp, {tonic, style, anchorPitch, span = 4}, accent = false) {
      const ladder = licensedLadder(tonic, style);
      const anchorIndex = nearestIndex(ladder, anchorPitch);
      const choices = this.library.filter(phrase => phrase.style === style && !phrase.melodyOnly);
      if (!choices.length) return [];
      const phrase = choices[(anchorIndex % choices.length + choices.length) % choices.length];
      const count = Math.min(span, phrase.notes.length);
      const notes = [];
      let delay = 0;
      for (let step = 0; step < count; step++) {
        const note = phrase.notes[step];
        const pitch = ladder[clampIndex(anchorIndex + note.offset, ladder)];
        const velocity = Math.min(1, note.velocity + (accent && step === 0 ? .13 : 0) + Math.min(.08, step * .012));
        notes.push({pitch, delay, velocity, articulation: note.articulation, step: step + 1, length: count});
        delay += note.articulation === 'bend' || note.articulation === 'vibrato' ? 150 : 105;
      }
      this.lastTime = timestamp;
      return notes.map(note => ({
        ...note, timestamp, mode: 'lick', anchorIndex,
        phraseId: phrase.id, phraseName: phrase.name,
        fromPitch: notes[Math.max(0, note.step - 2)].pitch,
      }));
    }
  }

  // The active scale as absolute MIDI values, repeated over the useful range.
  function licensedLadder(tonic, style) {
    const intervals = scaleSteps(style);
    const low = 36 + tonic;
    const ladder = [];
    for (let octave = 0; octave < 7; octave++) {
      for (const interval of intervals) ladder.push(low + octave * 12 + interval);
    }
    return ladder;
  }

  function scaleSteps(style) {
    if (style === 'major') return [0, 2, 4, 7, 9];
    if (style === 'rock') return [0, 3, 5, 7, 10];
    return [0, 3, 5, 6, 7, 10];
  }

  function nearestIndex(ladder, pitch) {
    let best = 0;
    for (let index = 1; index < ladder.length; index++) {
      if (Math.abs(ladder[index] - pitch) < Math.abs(ladder[best] - pitch)) best = index;
    }
    return best;
  }

  function clampIndex(index, ladder) {
    return Math.max(0, Math.min(ladder.length - 1, index));
  }

  globalThis.PuppySolo = {SoloEngine, acceptsKey, rootMidi};
})();
