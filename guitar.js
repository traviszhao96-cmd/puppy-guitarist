(() => {
  'use strict';

  let guitar = new Image();
  guitar.src = 'assets/stratocaster-sunburst.png';
  const guitarImages = new Map([['stratocaster-sunburst.png', guitar]]);
  let guitarRequest = 0;
  let amplifier = new Image();
  amplifier.src = 'assets/marshall-stack.png';
  const ampImages = new Map([['marshall-stack.png', amplifier]]);
  let ampRequest = 0;
  const headLayer = document.createElement('canvas');
  const headContext = headLayer.getContext('2d');
  const furColor = '#fcf1e8';
  let strummingPaw;

  const angle = -0.32;
  const origin = { x: 187, y: 227 };
  const width = 188;
  const left = -49;
  const top = -31;

  // Sprite-space landmarks measured from the transparent guitar image.
  const strumPoint = { x: left + width * 0.223, y: 0 };
  const fretStart = left + width * 0.47;
  const fretEnd = left + width * 0.77;

  function point(x, y) {
    return {
      x: origin.x + x * Math.cos(angle) - y * Math.sin(angle),
      y: origin.y + x * Math.sin(angle) + y * Math.cos(angle)
    };
  }

  function fretX(state) {
    return fretStart + (state.fretPosition || 0) * (fretEnd - fretStart);
  }

  function roundedEnd(ctx) {
    ctx.bezierCurveTo(-4.6, 5.7, -3.4, 1.7, -0.2, 0.3);
    ctx.bezierCurveTo(3.7, -1.4, 7.6, 1.8, 7.4, 6.4);
    ctx.bezierCurveTo(7.2, 10.7, 3.2, 15.9, -4, 15.6);
  }

  function beginGrip(ctx, x) {
    ctx.save();
    ctx.translate(origin.x, origin.y);
    ctx.rotate(angle);
    ctx.translate(x, 0);
    ctx.fillStyle = furColor;
    ctx.strokeStyle = '#25211e';
    ctx.lineWidth = 1.45;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
  }

  function finishGrip(ctx) {
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  function drawGuitar(ctx) {
    ctx.save();
    ctx.translate(origin.x, origin.y);
    ctx.rotate(angle);
    ctx.drawImage(guitar, left, top, width, width * guitar.naturalHeight / guitar.naturalWidth);
    ctx.restore();
  }

  window.KuroGuitar = {
    ready: Promise.all([guitar.decode(), amplifier.decode()]),
    // Swapping the body image is a real load, not a repaint: decode first so the
    // first frame after the switch is the new guitar and not a blank one.
    async setGuitar(file = 'stratocaster-sunburst.png') {
      const request = ++guitarRequest;
      if (!guitarImages.has(file)) {
        const image = new Image();
        image.src = 'assets/' + file;
        guitarImages.set(file, image);
      }
      const image = guitarImages.get(file);
      await image.decode();
      if (request === guitarRequest) guitar = image;
    },
    // The active model, so callers can restore or compare without keeping state.
    guitarFile: () => guitar.src.split('/').pop(),
    async setAmplifier(file = 'marshall-stack.png') {
      const request = ++ampRequest;
      if (!ampImages.has(file)) {
        const image = new Image();
        image.src = 'assets/' + file;
        ampImages.set(file, image);
      }
      const image = ampImages.get(file);
      await image.decode();
      if (request === ampRequest) amplifier = image;
    },
    drawAmplifier(ctx) {
      const width = 91;
      const height = width * amplifier.naturalHeight / amplifier.naturalWidth;
      ctx.drawImage(amplifier, 50, 258 - height, width, height);
    },
    badgeAnchor(cap) {
      const column = cap ? cap.xUnits + cap.widthUnits * 0.5 : 0.5;
      const row = cap ? (cap.row + 0.5) / 5 : 0.5;
      return { x: 58 + column * 58, y: 186 + row * 47 };
    },
    draw: drawGuitar,
    drawHeadLayer(ctx, drawPart, cutout) {
      if (headLayer.width !== ctx.canvas.width || headLayer.height !== ctx.canvas.height) {
        headLayer.width = ctx.canvas.width;
        headLayer.height = ctx.canvas.height;
      }
      headContext.resetTransform();
      headContext.clearRect(0, 0, headLayer.width, headLayer.height);
      headContext.setTransform(ctx.getTransform());
      drawPart(headContext);
      // The same guitar silhouette also masks the separately composited front ear.
      headContext.globalCompositeOperation = 'destination-out';
      drawGuitar(headContext);
      if (cutout) cutout(headContext);
      headContext.globalCompositeOperation = 'source-over';
      ctx.save();
      ctx.resetTransform();
      ctx.drawImage(headLayer, 0, 0);
      ctx.restore();
    },
    drawFrettingArm(ctx, state, shoulder, masking = false) {
      const x = fretX(state);
      const dx = shoulder.x - origin.x;
      const dy = shoulder.y - origin.y;
      const sx = dx * Math.cos(angle) + dy * Math.sin(angle) - x;
      const sy = -dx * Math.sin(angle) + dy * Math.cos(angle);

      beginGrip(ctx, x);
      ctx.moveTo(sx, sy);
      ctx.bezierCurveTo(sx + (-6 - sx) * 0.29, sy + 12, -15.25, 14.67, -5.25, 10.5);
      // Both edges share this centerline; butt caps leave an open seam at the shoulder.
      ctx.lineCap = 'butt';
      ctx.lineWidth = 11.85;
      ctx.stroke();
      if (!masking) {
        ctx.strokeStyle = ctx.fillStyle;
        ctx.lineWidth = 8.95;
        ctx.stroke();
      }
      ctx.restore();
    },
    drawFrettingHand(ctx, state) {
      const reach = Math.max(0, Math.min(1, 1 - (state.fretPosition || 0) / 0.24));
      const compactness = reach ** 2;
      beginGrip(ctx, fretX(state));
      ctx.translate(1.75 * compactness, 0);
      ctx.scale(1 - 0.14 * compactness, 1 - 0.17 * compactness);
      ctx.moveTo(-8, 6);
      roundedEnd(ctx);
      // Fill closes the cap against the wrist; the stroke leaves that seam open.
      finishGrip(ctx);
    },
    drawComboImpacts(ctx, state) {
      for (const { progress, hits, direction } of state.comboImpacts || []) {
        const p = progress;
        const at = point(strumPoint.x - 3, direction * 6);
        ctx.save();
        ctx.translate(at.x, at.y);
        if (hits >= 20) {
          ctx.save();
          ctx.rotate(angle);
          ctx.globalAlpha *= (1 - p) ** 2 * 0.75;
          ctx.strokeStyle = '#913bf0';
          ctx.shadowColor = '#ba70ff';
          ctx.shadowBlur = 9;
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.ellipse(0, 0, 12 + p * 46, 7 + p * 25, 0, 0, Math.PI * 2);
          ctx.stroke();
          ctx.shadowBlur = 0;
          ctx.strokeStyle = '#f8dcff';
          ctx.lineWidth = 0.9;
          ctx.stroke();
          ctx.restore();
        }

        ctx.globalAlpha *= (1 - p) ** 2;
        ctx.rotate(hits * 0.47);
        ctx.lineCap = 'round';
        for (let i = 0; i < (hits >= 12 ? 8 : 5); i++) {
          const ray = i * 2.4;
          const distance = 4 + p * (24 + i * 2);
          const length = (1 - p) * (4 + (i % 3) * 3);
          ctx.strokeStyle = i % 2 ? '#ffb93a' : '#ff6635';
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          ctx.moveTo(Math.cos(ray) * distance, Math.sin(ray) * distance);
          ctx.lineTo(Math.cos(ray) * (distance + length), Math.sin(ray) * (distance + length));
          ctx.stroke();
        }
        ctx.scale(1 - p, 1 - p);
        ctx.fillStyle = '#fff4d0';
        ctx.shadowColor = '#ff632d';
        ctx.shadowBlur = 8;
        ctx.beginPath();
        ctx.moveTo(-12, 0);
        ctx.lineTo(-2, -2);
        ctx.lineTo(0, -9);
        ctx.lineTo(2, -2);
        ctx.lineTo(12, 0);
        ctx.lineTo(2, 2);
        ctx.lineTo(0, 9);
        ctx.lineTo(-2, 2);
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
    },
    drawComboCounter(ctx, state) {
      const { comboHits: hits, comboAge: age } = state;
      if (!(hits >= 12) || age >= 1100) return;
      ctx.save();
      ctx.globalAlpha *= Math.min(1, (1100 - age) / 280);
      ctx.translate(344, 111);
      ctx.rotate(-0.12);
      const pop = 1 + 0.16 * Math.max(0, 1 - age / 140);
      ctx.scale(pop, pop);
      const number = String(hits);
      ctx.textBaseline = 'alphabetic';
      ctx.font = 'italic 900 14px system-ui, sans-serif';
      const labelX = -ctx.measureText('HIT').width;
      ctx.font = 'italic 900 26px system-ui, sans-serif';
      const numberX = labelX - 4 - ctx.measureText(number).width;
      const fill = ctx.createLinearGradient(0, -23, 0, -2);
      fill.addColorStop(0, '#fff4c5');
      fill.addColorStop(1, hits >= 20 ? '#df8dff' : '#ff963c');
      ctx.fillStyle = fill;
      ctx.fillText(number, numberX, 0);
      ctx.font = 'italic 900 14px system-ui, sans-serif';
      ctx.fillStyle = '#fff2d4';
      ctx.fillText('HIT', labelX, 0);
      ctx.restore();
    },
    drawStrummingPaw(ctx, state, atlas, tile, shoulderX, shoulderY) {
      if (!strummingPaw) {
        const [, , width, height] = tile;
        strummingPaw = document.createElement('canvas');
        strummingPaw.width = width;
        strummingPaw.height = height;
        const pawContext = strummingPaw.getContext('2d');
        pawContext.drawImage(atlas, ...tile, 0, 0, width, height);
        // The atlas fill is #fdfdfd. Multiplying it by this tint matches the torso's #fcf1e8.
        pawContext.globalCompositeOperation = 'multiply';
        pawContext.fillStyle = '#fef3ea';
        pawContext.fillRect(0, 0, width, height);
        pawContext.globalCompositeOperation = 'destination-in';
        pawContext.drawImage(atlas, ...tile, 0, 0, width, height);
      }

      const tip = point(strumPoint.x, strumPoint.y + (state.strumOffset || 0) * 9);
      const dx = shoulderX - tip.x;
      const dy = shoulderY - tip.y;
      ctx.save();
      ctx.translate(tip.x, tip.y);
      ctx.rotate(Math.atan2(dy, dx));
      ctx.drawImage(strummingPaw, -8, -9, Math.hypot(dx, dy) + 12, 18);
      ctx.restore();
    }
  };
})();
