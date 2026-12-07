(() => {
  'use strict';

  const renderer = window.KuroRenderer;
  const template = window.KuroSpec.OFFICIAL_TEMPLATES.find(({ id }) => id === 'black');
  const skin = window.KuroSpec.resolveSkin({ ...template.skin, renderStyle: 'beagle' });
  const canvas = document.querySelector('canvas');
  const status = document.getElementById('status');
  const ctx = canvas.getContext('2d');
  const state = renderer.createDefaultState();
  state.fretPosition = 0.5;
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const start = performance.now();
  let previousFrame = start;
  const rapidWindow = 550;
  const rapidThreshold = 4;
  const guitarBadgeMotion = {
    riseSpeed: 95, lifetime: 1.55, riseDamping: 0.6, fadeStart: 0.72,
    lanes: [
      { offset: -1.8, sway: -3 }, { offset: 1.3, sway: 2.7 },
      { offset: -0.9, sway: 3.2 }, { offset: 0.7, sway: -2.5 }
    ]
  };
  const recentStrums = [];
  let lastStrum = -Infinity;
  let lastRapidStrum = -Infinity;
  let rapidStart = -Infinity;
  let comboHits = 0;
  const impactTimes = [];
  const singingDuration = 2550;
  let direction = 1;
  let lookX = 0;
  let lookY = 0;
  let lastHeadPet = -Infinity;

  function strum(label, cap) {
    lastStrum = performance.now();
    renderer.recordKeyTempo(state, (lastStrum - start) / 1000);
    direction *= -1;
    recentStrums.push(lastStrum);
    while (lastStrum - recentStrums[0] > rapidWindow) recentStrums.shift();
    const rapid = recentStrums.length >= rapidThreshold;
    if (rapid) {
      if (lastStrum - lastRapidStrum > 450) {
        rapidStart = lastStrum;
        comboHits = rapidThreshold - 1;
      }
      comboHits++;
      impactTimes.push({ time: lastStrum, hits: comboHits, direction });
      lastRapidStrum = lastStrum;
      state.rapidDirection = direction;
    }
    const anchor = window.KuroGuitar.badgeAnchor(cap);
    renderer.spawnBadge(state, label, anchor.x, anchor.y, guitarBadgeMotion);
    const singing = rapid && lastRapidStrum - rapidStart >= singingDuration;
    status.textContent = singing ? `嗷嗷唱 · ${label}` : rapid ? `快速扫弦 · ${label}` : `刚才弹了 ${label}`;
  }

  window.addEventListener('pointermove', (event) => {
    const rect = canvas.getBoundingClientRect();
    lookX = clamp((event.clientX - rect.left) * 2 / rect.width - 1, -1, 1);
    lookY = clamp((event.clientY - rect.top) * 2 / rect.height - 1, -1, 1);
  });

  canvas.addEventListener('pointerdown', (event) => {
    const rect = canvas.getBoundingClientRect();
    const x = (event.clientX - rect.left) * 360 / rect.width;
    const y = (event.clientY - rect.top) * 320 / rect.height;
    if (Math.hypot((x - 192) / 68, (y - 136) / 55) <= 1) {
      lastHeadPet = performance.now();
    }
  });

  window.addEventListener('keydown', (event) => {
    if (event.isComposing || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key.length !== 1) return;
    if (event.key === ' ' && event.target.closest?.('button')) return;
    if (event.key === ' ') event.preventDefault();
    const cap = renderer.mapKeyboardEventToCap(event, false);
    const label = event.key === ' ' ? '␣' : event.key.toUpperCase();
    strum(label, cap);
  });

  document.getElementById('strum').addEventListener('click', () => {
    strum('A', renderer.mapKeyboardEventToCap({ code: 'KeyA' }, false));
  });

  function frame(now) {
    const dt = clamp((now - previousFrame) / 1000, 0, 0.05);
    previousFrame = now;
    const blend = 1 - Math.exp(-11 * dt);
    const age = (now - lastStrum) / 1000;
    state.time = (now - start) / 1000;
    state.headYaw += (lookX - state.headYaw) * blend;
    state.headPitch += (lookY - state.headPitch) * blend;
    state.headTilt = state.headYaw * 0.12;
    state.eyeGaze = { x: state.headYaw, y: state.headPitch };
    const fretTarget = clamp(0.5 + 0.6 * (lookX - lookY), 0, 1);
    state.fretPosition += (fretTarget - state.fretPosition) * (1 - Math.exp(-22 * dt));
    const rapidAge = now - lastRapidStrum;
    state.rapidProgress = clamp(rapidAge / 440, 0, 1);
    while (impactTimes.length && now - impactTimes[0].time >= 360) impactTimes.shift();
    state.comboImpacts = impactTimes.map(hit => ({ ...hit, progress: (now - hit.time) / 360 }));
    state.comboHits = rapidAge < 1100 ? comboHits : 0;
    state.comboAge = rapidAge;
    const rapidDuration = lastRapidStrum - rapidStart;
    state.guitarReaction = rapidDuration >= singingDuration && rapidAge < 950 ? 'singing'
      : rapidAge < 600 && rapidDuration >= 650 ? 'angry' : 'idle';
    state.singingNoteOpacity = clamp(Math.min((rapidDuration - singingDuration) / 220, (950 - rapidAge) / 260), 0, 1);
    const rapidStrength = (1 - state.rapidProgress) ** 2;
    const sweep = 0.22 - rapidStrength * 0.10;
    state.strumOffset = age < sweep
      ? direction * Math.sin(Math.PI * age / sweep) * (1 + 0.22 * rapidStrength)
      : 0;
    state.rightPawActive = rapidStrength * 0.75;
    state.blinkProgress = (state.time + 0.1) % 4.2 < 0.12 ? 1 : 0;
    state.petHead = clamp(1 - (now - lastHeadPet) / 1250, 0, 1);
    renderer.stepPhysicsExtras(state, skin, 'idle', dt);
    renderer.drawScene(ctx, skin, state, { instrument: window.KuroGuitar });
    requestAnimationFrame(frame);
  }

  Promise.all([window.KuroGuitar.ready, renderer.preloadBeagleParts()]).then(() => {
    renderer.preloadSpecialAssets('beagle', () => {
      status.textContent = '键鼠输入仅在这个预览页生效';
      requestAnimationFrame(frame);
    });
  }).catch(() => {
    status.textContent = '吉他或音箱素材加载失败';
  });
})();
