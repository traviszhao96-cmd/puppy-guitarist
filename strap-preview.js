(() => {
  'use strict';

  const renderer = window.KuroRenderer;
  const template = window.KuroSpec.OFFICIAL_TEMPLATES.find(({id}) => id === 'black');
  const skin = window.KuroSpec.resolveSkin({...template.skin, renderStyle: 'beagle'});
  const standingArtwork = {x: 187, y: 227, angle: -0.32, scale: 1};
  const guitarRect = {x: -49, y: -31, width: 188};
  const images = new Map();

  function artwork(src) {
    if (!images.has(src)) {
      const image = new Image();
      image.src = src;
      images.set(src, image.decode().then(() => image));
    }
    return images.get(src);
  }

  const ready = Promise.all([
    renderer.preloadBeagleParts(),
    new Promise(resolve => renderer.preloadSpecialAssets('beagle', resolve)),
    artwork('assets/orange-or120-stack.png'),
    artwork('assets/strap-webbing.png'),
  ]);

  function rotate(p, angle, scale = 1) {
    return {x: (p.x * Math.cos(angle) - p.y * Math.sin(angle)) * scale,
            y: (p.x * Math.sin(angle) + p.y * Math.cos(angle)) * scale};
  }

  const add = (a, b) => ({x: a.x + b.x, y: a.y + b.y});
  const subtract = (a, b) => ({x: a.x - b.x, y: a.y - b.y});

  function liftedPlacement(shoulders, pins, height, length) {
    const angle = -0.42;
    const scale = 0.88;
    const center = {x: guitarRect.x + guitarRect.width * 0.245, y: guitarRect.y + height * 0.56};
    const offset = p => rotate(subtract(p, center), angle, scale);
    // The two taut strap segments form a fixed-length ellipse for the center of mass.
    const a = subtract(shoulders.left, offset(pins.tail));
    const b = subtract(shoulders.right, offset(pins.horn));
    const dx = (b.x - a.x) / 2;
    const dy = (b.y - a.y) / 2;
    const halfLength = Math.max(length / 2, Math.hypot(dx, dy) + 0.5);
    const drop = Math.sqrt(halfLength ** 2 - dx ** 2);
    const mass = {x: (a.x + b.x) / 2 + dx * dy / drop, y: (a.y + b.y) / 2 + drop};
    return {...add(mass, offset({x: 0, y: 0})), angle, scale};
  }

  function drawStrap(ctx, shoulder, pin, texture, bandWidth) {
    if (!shoulder || !pin) return;
    const dx = pin.x - shoulder.x;
    const dy = pin.y - shoulder.y;
    const length = Math.hypot(dx, dy);
    if (length <= 1) return;
    ctx.save();
    ctx.translate(shoulder.x, shoulder.y);
    ctx.rotate(Math.atan2(dy, dx));
    ctx.drawImage(texture, -1, -bandWidth / 2, length + 1, bandWidth);
    ctx.strokeStyle = '#181616';
    ctx.lineWidth = 0.8;
    ctx.strokeRect(-1, -bandWidth / 2, length + 1, bandWidth);
    const tabLength = Math.min(12, length * 0.65);
    const w = bandWidth * 0.86;
    const x = length - tabLength + 3;
    ctx.beginPath();
    ctx.roundRect(x, -w / 2, tabLength, w, 2);
    ctx.fillStyle = '#392e24';
    ctx.strokeStyle = '#181616';
    ctx.lineWidth = 0.8;
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.roundRect(x + 1.1, -w / 2 + 1, tabLength - 2.2, w - 2, 1.5);
    ctx.setLineDash([1.1, .75]);
    ctx.lineWidth = 0.5;
    ctx.strokeStyle = '#a68b64';
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(length, 0, 1.3, 0, Math.PI * 2);
    ctx.fillStyle = '#ddb86e';
    ctx.fill();
    ctx.restore();
  }

  function drawMarker(ctx, p, color) {
    if (!p) return;
    ctx.save();
    ctx.globalAlpha = .65;
    ctx.beginPath();
    ctx.arc(p.x, p.y, 4, 0, Math.PI * 2);
    ctx.fillStyle = '#fffaf5';
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.restore();
  }

  async function draw(canvas, config, isCurrent) {
    const [, , amp, fabric] = await ready;
    const guitar = await artwork(`assets/${config.guitar}.png`);
    if (!isCurrent()) return;
    const ctx = canvas.getContext('2d');
    const height = guitarRect.width * guitar.naturalHeight / guitar.naturalWidth;
    const original = config.pins;
    const pins = Object.fromEntries(['tail', 'horn'].map(key => {
      const p = original?.[key];
      return [key, p ? {
        x: guitarRect.x + (p.x + .5) / original.width * guitarRect.width,
        y: guitarRect.y + (p.y + .5) / original.height * height,
      } : null];
    }));
    const parts = window.KuroGuitar;
    const isLiftPose = config.pose === 'shoulders-lift';
    const standing = isLiftPose ? standingArtwork : {...standingArtwork, ...config.position};
    const handOffset = subtract(standing, standingArtwork);
    // Reposition the guitar end of each playing arm while keeping its shoulder fixed.
    const translatedHand = (target, paint) => {
      target.save();
      target.translate(handOffset.x, handOffset.y);
      paint();
      target.restore();
    };
    const layer = document.createElement('canvas');
    layer.width = canvas.width;
    layer.height = canvas.height;
    const layerCtx = layer.getContext('2d');

    const setup = (head, lifted) => {
      const shoulders = Object.fromEntries(['left', 'right'].map(key => {
        const value = config.shoulders[key];
        return [key, value ? add(head, {x: value.dx, y: value.dy}) : null];
      }));
      let placement = lifted && shoulders.left && shoulders.right && pins.tail && pins.horn
        ? liftedPlacement(shoulders, pins, height, config.length)
        : lifted ? {x: head.x + 10, y: head.y + 90, angle: -0.42, scale: .88} : standing;
      if (lifted) placement = {...placement, ...add(placement, config.position)};
      const screenPins = Object.fromEntries(Object.entries(pins).map(([key, pin]) => [
        key, pin ? add(placement, rotate(pin, placement.angle, placement.scale)) : null,
      ]));
      return {shoulders, placement, screenPins};
    };
    let scene;
    function drawGuitar(target) {
      const {placement: p} = scene;
      target.save();
      target.translate(p.x, p.y);
      target.rotate(p.angle);
      target.scale(p.scale, p.scale);
      target.drawImage(guitar, guitarRect.x, guitarRect.y, guitarRect.width, height);
      target.restore();
    }
    function strap(target, side) {
      const key = side === 'left' ? 'tail' : 'horn';
      drawStrap(target, scene.shoulders[side], scene.screenPins[key], fabric,
                config.pose === 'shoulders-lift' ? 8.6 : 8.3);
    }
    const instrument = {
      ...parts,
      drawAmplifier(target) {
        const h = 91 * amp.naturalHeight / amp.naturalWidth;
        target.drawImage(amp, 50, 258 - h, 91, h);
      },
      drawRearStrap(target, head) {
        scene = setup(head, false);
        strap(target, 'left');
      },
      draw: drawGuitar,
      drawFrettingArm(target, state, shoulder, masking) {
        translatedHand(target, () => parts.drawFrettingArm(target, state, subtract(shoulder, handOffset), masking));
      },
      drawFrettingHand(target, state) {
        translatedHand(target, () => parts.drawFrettingHand(target, state));
      },
      drawStrummingPaw(target, state, atlas, tile, x, y) {
        translatedHand(target, () => parts.drawStrummingPaw(target, state, atlas, tile,
          x - handOffset.x, y - handOffset.y));
      },
      drawFrontStrap(target) {
        strap(target, 'right');
      },
      drawHeadLayer(target, drawPart, cutout) {
        layerCtx.resetTransform();
        layerCtx.clearRect(0, 0, layer.width, layer.height);
        layerCtx.setTransform(target.getTransform());
        drawPart(layerCtx);
        layerCtx.globalCompositeOperation = 'destination-out';
        drawGuitar(layerCtx);
        cutout?.(layerCtx);
        layerCtx.globalCompositeOperation = 'source-over';
        target.save();
        target.resetTransform();
        target.drawImage(layer, 0, 0);
        target.restore();
      },
      drawLifted(target, head, drawDog, drawFrontPaws, drawHead) {
        scene = setup(head, true);
        strap(target, 'left');
        drawDog();
        drawGuitar(target);
        layerCtx.resetTransform();
        layerCtx.clearRect(0, 0, layer.width, layer.height);
        layerCtx.setTransform(target.getTransform());
        drawFrontPaws(layerCtx);
        strap(layerCtx, 'right');
        layerCtx.globalCompositeOperation = 'destination-out';
        drawHead(layerCtx);
        layerCtx.globalCompositeOperation = 'source-over';
        target.save();
        target.resetTransform();
        target.drawImage(layer, 0, 0);
        target.restore();
      },
    };
    const state = renderer.createDefaultState();
    state.fretPosition = .5;
    state.scruffDrag = config.pose === 'shoulders-lift' ? 1 : 0;
    renderer.drawScene(ctx, skin, state, {instrument});
    if (scene) config.onPlacement?.(scene.placement, height);
    if (scene && config.markers) {
      ctx.save();
      ctx.scale(canvas.width / 360, canvas.height / 320);
      drawMarker(ctx, scene.shoulders.left, '#0c6576');
      drawMarker(ctx, scene.shoulders.right, '#a23c20');
      drawMarker(ctx, scene.screenPins.tail, '#0c6576');
      drawMarker(ctx, scene.screenPins.horn, '#a23c20');
      ctx.restore();
    }
  }

  window.KuroStrapPreview = {draw};
})();
