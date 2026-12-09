(() => {
  'use strict';

  // Row order, not absolute x. The player reads a keyboard bottom-up: the Z row
  // is the low register, the A row sits in the middle, the Q row is up the neck.
  // Sorting purely by x would put Q (1.5) below Z (2.25), which is technically
  // "further left" but sounds like a broken instrument, so the rows are laid end
  // to end instead and each row climbs left to right.
  const rows = [
    ['KeyZ', 'KeyX', 'KeyC', 'KeyV', 'KeyB', 'KeyN', 'KeyM', 'Comma', 'Period', 'Slash'],
    ['KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyG', 'KeyH', 'KeyJ', 'KeyK', 'KeyL', 'Semicolon', 'Quote'],
    ['KeyQ', 'KeyW', 'KeyE', 'KeyR', 'KeyT', 'KeyY', 'KeyU', 'KeyI', 'KeyO', 'KeyP', 'BracketLeft', 'BracketRight'],
  ];

  const order = rows.flat();
  const rank = new Map(order.map((code, index) => [code, index]));

  // Scale degrees in semitones. Index 0 is the tonic. Pitch comes only from this
  // table, never from the raw key code, so a key cannot leave the current key.
  const scales = {
    blues: [0, 3, 5, 6, 7, 10],
    rock: [0, 3, 5, 7, 10],
    major: [0, 2, 4, 7, 9],
  };

  // Rows climb in scale DEGREES, not semitones. A row base that is not a degree
  // (say 16 semitones, which is degree 4 of nothing) pushes the whole row off the
  // key, so every row is placed on a degree and the semitones are derived.
  const rowSpan = 6;

  // First degree of each row, spaced by span plus one so a row's last key always
  // stays below the next row's first key. That one degree of air is what keeps
  // the A row above the Z row instead of overlapping it.
  const rowBases = rows.map((_, row) => row * (rowSpan + 1));

  // Low enough that the highest row under the highest tonic still tops out below
  // MIDI 96, high enough that the bottom row is a guitar and not a rumble.
  const baseMidi = tonic => 34 + tonic;

  // A degree index is style independent; only turning it into semitones needs the
  // intervals, which is why the same key keeps its place in every scale family.
  function degreeToSemitone(degree, intervals) {
    const octave = Math.floor(degree / intervals.length);
    const within = degree - octave * intervals.length;
    return octave * 12 + intervals[within];
  }

  function placeFor(index) {
    let row = 0;
    let remaining = index;
    while (row < rows.length - 1 && remaining >= rows[row].length) {
      remaining -= rows[row].length;
      row++;
    }
    const length = rows[row].length;
    const ratio = length === 1 ? 0 : remaining / (length - 1);
    return {row, column: remaining, length, degree: rowBases[row] + Math.round(ratio * rowSpan)};
  }

  function offsetFor(index, style) {
    const intervals = scales[style] ?? scales.blues;
    return degreeToSemitone(placeFor(index).degree, intervals);
  }

  function pitchFor(code, {tonic = 0, style = 'blues'} = {}) {
    const index = rank.get(code);
    if (index === undefined) return null;
    return baseMidi(tonic) + offsetFor(index, style);
  }

  function degreeFor(code) {
    return rank.get(code) ?? null;
  }

  function rowFor(code) {
    const index = rank.get(code);
    if (index === undefined) return null;
    const {row, column, length} = placeFor(index);
    return {row, column, length};
  }

  // Performance mode is deterministic: one key, one note, every press. Only the
  // velocity moves, and only enough to stop repeated notes sounding mechanical.
  function performanceEvent(code, {tonic = 0, style = 'blues', timestamp = 0, sinceLast = Infinity, accent = false} = {}) {
    const pitch = pitchFor(code, {tonic, style});
    if (pitch === null) return null;
    const index = rank.get(code);
    return {
      pitch,
      velocity: Math.min(.95, .70 + (accent ? .17 : 0) + (sinceLast < 90 ? .04 : 0)),
      articulation: 'pick',
      timestamp,
      mode: 'performance',
      phraseId: 'key-map',
      phraseName: `键位 ${index + 1}/${order.length}`,
      step: index + 1,
      length: order.length,
    };
  }

  // Lick mode: the key decides where the phrase starts, the phrase decides its
  // shape. Anchoring on the key's own note is what keeps the same key from
  // wandering when it is pressed twice.
  function lickAnchor(code, {tonic = 0, style = 'blues'} = {}) {
    const pitch = pitchFor(code, {tonic, style});
    if (pitch === null) return null;
    return {anchorPitch: pitch, index: rank.get(code), row: rowFor(code).row};
  }

  function describe(code, options = {}) {
    const pitch = pitchFor(code, options);
    if (pitch === null) return null;
    const names = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
    const octave = Math.floor(pitch / 12) - 1;
    return {code, pitch, octave, name: `${names[pitch % 12]}${octave}`, index: rank.get(code)};
  }

  globalThis.PuppyKeys = {
    rows, order, scales, baseMidi, rowSpan, rowBases,
    pitchFor, degreeFor, rowFor, performanceEvent, lickAnchor, describe,
  };
})();