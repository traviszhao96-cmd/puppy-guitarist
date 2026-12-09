const test = require('node:test');
const assert = require('node:assert/strict');
require('../solo-phrases.js');
require('../solo-engine.js');

const {SoloEngine, acceptsKey} = globalThis.PuppySolo;
const library = globalThis.PuppyLicks;
const context = {sessionId: 1, tonic: 9, style: 'blues'};

test('melody phrases are distinct and stay in the recorded register', () => {
  for (const [style, count, extraCount, scale] of [
    ['blues', 36, 16, [0, 3, 5, 6, 7, 10]],
    ['rock', 13, 10, [0, 3, 5, 7, 10]],
    ['major', 13, 10, [0, 2, 4, 7, 9]],
  ]) {
    const phrases = library.filter(phrase => phrase.style === style);
    assert.equal(phrases.length, count);
    assert.equal(phrases.filter(phrase => phrase.melodyOnly).length, extraCount);
    assert.equal(new Set(phrases.map(phrase => phrase.notes.map(note => note.offset).join(','))).size, count);
    for (const phrase of phrases.filter(phrase => phrase.melodyOnly)) {
      for (const note of phrase.notes) {
        const bend = note.articulation === 'bend' ? 2 : 0;
        assert.ok(note.offset >= -5 && note.offset + bend <= 17, phrase.name);
        assert.ok(scale.includes((note.offset + 12) % 12), phrase.name);
        assert.ok(scale.includes((note.offset + bend + 12) % 12), phrase.name);
      }
    }
  }
  assert.equal(new Set(library.map(phrase => phrase.id)).size, library.length);
  for (const phrase of library) {
    for (const note of phrase.notes) {
      assert.ok(Number.isInteger(note.offset));
      assert.ok(note.velocity > 0 && note.velocity <= 1);
    }
  }
});

test('melody mode uses the expanded library and avoids the last five phrases', () => {
  const added = new Set(library.filter(phrase => phrase.melodyOnly).map(phrase => phrase.id));
  for (const style of ['blues', 'rock', 'major']) {
    for (const interval of [70, 180, 750]) {
      const engine = new SoloEngine(library);
      const starts = [];
      for (let index = 0; index < 300; index++) {
        const event = engine.trigger(index * interval, {...context, style});
        if (event.step !== 1) continue;
        assert.ok(!starts.slice(-5).includes(event.phraseId));
        starts.push(event.phraseId);
      }
      assert.ok(new Set(starts.filter(id => added.has(id))).size >= 6, `${style}, ${interval} ms`);
    }
  }
});

test('melody-only additions preserve the existing key-triggered phrases', () => {
  const engine = new SoloEngine(library);
  const previous = new SoloEngine(library.filter(phrase => !phrase.melodyOnly));
  for (const style of ['blues', 'rock', 'major']) {
    for (let anchorPitch = 40; anchorPitch <= 93; anchorPitch++) {
      const options = {...context, style, anchorPitch};
      assert.deepEqual(engine.lickPhrase(0, options), previous.lickPhrase(0, options));
    }
  }
});

test('one immediate event per press, with identical relative intervals in all twelve keys', () => {
  const melody = tonic => {
    const engine = new SoloEngine(library);
    return Array.from({length: 140}, (_, index) => {
      const event = engine.trigger(index * 50, {...context, tonic});
      assert.equal(event.id, index + 1);
      assert.equal(event.timestamp, index * 50);
      assert.ok(event.step >= 1 && event.step <= event.length);
      assert.ok(event.pitch >= 43 && event.pitch <= 76);
      return event.pitch - tonic;
    });
  };
  const reference = melody(0);
  for (let tonic = 1; tonic < 12; tonic++) assert.deepEqual(melody(tonic), reference);
});

test('short pauses continue the lick, longer pauses and source changes start a new lick', () => {
  const engine = new SoloEngine(library);
  const first = engine.trigger(0, context);
  const second = engine.trigger(1250, context);
  assert.equal(second.phraseId, first.phraseId);
  assert.equal(second.step, 2);
  const afterPause = engine.trigger(2750, context);
  assert.notEqual(afterPause.phraseId, first.phraseId);
  assert.equal(afterPause.step, 1);
  const nextTrack = engine.trigger(2800, {...context, sessionId: 2});
  assert.equal(nextTrack.step, 1);
  assert.equal(nextTrack.rate, 1);
});

test('physical keys trigger without reading typed characters, repeats and shortcuts are ignored', () => {
  for (const code of ['KeyQ', 'Digit5', 'Space', 'Enter', 'NumpadEnter', 'Backspace', 'IntlBackslash']) {
    assert.equal(acceptsKey({code, get key() { throw new Error('Keyboard text must not be read'); }}), true);
  }
  for (const flag of ['repeat', 'ctrlKey', 'metaKey', 'altKey', 'isComposing']) {
    assert.equal(acceptsKey({code: 'KeyQ', [flag]: true}), false);
  }
  for (const code of ['ShiftLeft', 'MetaLeft', 'ControlRight', 'ArrowDown', 'Tab']) assert.equal(acceptsKey({code}), false);
});
