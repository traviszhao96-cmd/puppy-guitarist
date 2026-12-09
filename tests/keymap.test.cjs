'use strict';
// Pins the keyboard map. The promises the two modes make to the player are:
// left is lower, same key is the same note, and nothing leaves the scale. Those
// get asserted rather than eyeballed, because they are easy to break silently.

const {test} = require('node:test');
const assert = require('node:assert');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const sandbox = {globalThis: {}, Math, Map, Object, Array, Number};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(readFileSync(path.join(root, 'solo-keys.js'), 'utf8'), sandbox);
const Keys = sandbox.PuppyKeys;

const scales = {
  blues: [0, 3, 5, 6, 7, 10],
  rock: [0, 3, 5, 7, 10],
  major: [0, 2, 4, 7, 9],
};

test('keyboard order is strictly ascending left to right', () => {
  for (const style of Object.keys(scales)) {
    // Array.from, not map: the sandbox has its own Array prototype, and mixing
    // realms makes deepStrictEqual fail on prototypes while the numbers agree.
    const pitches = Array.from(Keys.order, code => Keys.pitchFor(code, {tonic: 0, style}));
    const sorted = [...pitches].sort((left, right) => left - right);
    assert.deepStrictEqual(pitches, sorted, `${style}: a right key sounds lower than a left key`);
  }
});

test('rows run bottom to top, and each row runs left to right', () => {
  // The player reads a keyboard bottom-up, so the Z row is the low register.
  // Ranking by raw x would put Q below Z and sound like a broken instrument.
  const rows = Keys.rows;
  assert.strictEqual(rows.length, 3, 'three typing rows are mapped');
  const bottom = rows[0].map(code => Keys.pitchFor(code));
  const middle = rows[1].map(code => Keys.pitchFor(code));
  const top = rows[2].map(code => Keys.pitchFor(code));
  assert.ok(Math.max(...bottom) < Math.min(...middle), 'the A row is above the Z row');
  assert.ok(Math.max(...middle) < Math.min(...top), 'the Q row is above the A row');
  assert.ok(Keys.pitchFor('KeyZ') < Keys.pitchFor('KeyA'), 'Z sounds lower than A');
  assert.ok(Keys.pitchFor('KeyA') < Keys.pitchFor('KeyQ'), 'A sounds lower than Q');
});

test('the same key always gives the same pitch', () => {
  for (const code of Keys.order) {
    const first = Keys.pitchFor(code, {tonic: 7, style: 'blues'});
    for (let repeat = 0; repeat < 8; repeat++) {
      assert.strictEqual(Keys.pitchFor(code, {tonic: 7, style: 'blues'}), first, `${code} drifted`);
    }
  }
});

test('every key stays inside the selected scale', () => {
  for (const [style, intervals] of Object.entries(scales)) {
    for (const tonic of [0, 2, 5, 9]) {
      for (const code of Keys.order) {
        const pitch = Keys.pitchFor(code, {tonic, style});
        const degree = (pitch - Keys.baseMidi(tonic) + 120) % 12;
        assert.ok(intervals.includes(degree),
          `${style}/${tonic}: ${code} -> ${pitch} is out of scale (degree ${degree})`);
      }
    }
  }
});

test('the whole map stays in the guitar range for every tonic', () => {
  for (const style of Object.keys(scales)) {
    for (let tonic = 0; tonic < 12; tonic++) {
      for (const code of Keys.order) {
        const pitch = Keys.pitchFor(code, {tonic, style});
        assert.ok(pitch >= 24 && pitch <= 96,
          `${style}/tonic ${tonic}: ${code} -> ${pitch} leaves the playable range`);
      }
    }
  }
});

test('a step never jumps more than a minor third', () => {
  for (let index = 1; index < Keys.order.length; index++) {
    const previous = Keys.pitchFor(Keys.order[index - 1]);
    const current = Keys.pitchFor(Keys.order[index]);
    assert.ok(current >= previous, 'a right key must never be lower');
    assert.ok(current - previous <= 3, 'no key jumps more than a minor third from its neighbour');
  }
});

test('the map does not collapse to a handful of notes', () => {
  // Compressing to four octaves costs some repeats at the extremes, but the whole
  // keyboard still has to feel like an instrument rather than a few buttons.
  for (const style of Object.keys(scales)) {
    const pitches = new Set(Keys.order.map(code => Keys.pitchFor(code, {style})));
    assert.ok(pitches.size >= 18, `${style}: only ${pitches.size} distinct notes`);
  }
});

test('lick mode anchors on the pressed key and stays in scale', () => {
  for (const style of Object.keys(scales)) {
    for (const code of Keys.order) {
      const anchor = Keys.lickAnchor(code, {tonic: 0, style});
      assert.ok(anchor, `${code} has an anchor`);
      assert.strictEqual(anchor.anchorPitch, Keys.pitchFor(code, {tonic: 0, style}));
      assert.ok(scales[style].includes((anchor.anchorPitch - Keys.baseMidi(0) + 120) % 12));
    }
  }
});

test('lick anchors ascend with the keyboard', () => {
  const anchors = Array.from(Keys.order, code => Keys.lickAnchor(code, {style: 'blues'}).anchorPitch);
  assert.deepStrictEqual(anchors, [...anchors].sort((left, right) => left - right));
});

test('performance events are pitch stable but velocity is not mechanical', () => {
  const first = Keys.performanceEvent('KeyG', {tonic: 0, timestamp: 100, sinceLast: 400});
  const again = Keys.performanceEvent('KeyG', {tonic: 0, timestamp: 900, sinceLast: 20});
  assert.strictEqual(first.pitch, again.pitch);
  assert.ok(again.velocity > first.velocity, 'an immediate repeat is played slightly harder');
  assert.ok(again.velocity <= .95, 'velocity stays inside range');
});

test('describe names the sounding note', () => {
  const info = Keys.describe('KeyA');
  assert.strictEqual(info.code, 'KeyA');
  assert.match(info.name, /^[A-G][♯♭]?-?\d$/);
  assert.strictEqual(info.pitch, Keys.pitchFor('KeyA'));
});