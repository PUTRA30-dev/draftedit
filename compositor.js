// DRAFTMOTION STUDIO — Real Z-Order Multi-Layer Compositor (CapCut & Alight Motion)

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function sampleKeyframes(keyframes, localProgress) {
  const def = { dx: 0, dy: 0, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1 };
  if (!Array.isArray(keyframes) || !keyframes.length) return def;
  if (keyframes.length === 1) return { ...def, ...keyframes[0] };

  const p = Math.max(0, Math.min(1, localProgress));
  let prev = keyframes[0];
  let next = keyframes[keyframes.length - 1];
  for (let i = 0; i < keyframes.length - 1; i++) {
    if (p >= keyframes[i].t && p <= keyframes[i + 1].t) {
      prev = keyframes[i];
      next = keyframes[i + 1];
      break;
    }
  }
  const span = Math.max(0.0001, (next.t ?? 1) - (prev.t ?? 0));
  const f = Math.max(0, Math.min(1, (p - (prev.t ?? 0)) / span));
  return {
    dx: lerp(prev.dx ?? 0, next.dx ?? 0, f),
    dy: lerp(prev.dy ?? 0, next.dy ?? 0, f),
    scaleX: lerp(prev.scaleX ?? 1, next.scaleX ?? 1, f),
    scaleY: lerp(prev.scaleY ?? 1, next.scaleY ?? 1, f),
    rotation: lerp(prev.rotation ?? 0, next.rotation ?? 0, f),
    opacity: lerp(prev.opacity ?? 1, next.opacity ?? 1, f)
  };
}

function drawCoverImage(ctx, img, x, y, w, h, crop = { zoom: 1, offsetX: 0, offsetY: 0 }) {
  const iw = img.videoWidth || img.naturalWidth || img.width;
  const ih = img.videoHeight || img.naturalHeight || img.height;
  if (!iw || !ih) return;

  const zoom = Math.max(1, Number(crop?.zoom) || 1);
  const ox = Number(crop?.offsetX) || 0;
  const oy = Number(crop?.offsetY) || 0;

  const boxRatio = w / h;
  const imgRatio = iw / ih;
  let drawW, drawH;
  if (imgRatio > boxRatio) {
    drawH = h * zoom;
    drawW = drawH * imgRatio;
  } else {
    drawW = w * zoom;
    drawH = drawW / imgRatio;
  }
  const dx = x + (w - drawW) / 2 + (ox / 100) * w;
  const dy = y + (h - drawH) / 2 + (oy / 100) * h;
  ctx.drawImage(img, dx, dy, drawW, drawH);
}

function clipRoundedRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  if (radius <= 0) {
    ctx.rect(x, y, w, h);
  } else {
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + w, y, x + w, y + h, radius);
    ctx.arcTo(x + w, y + h, x, y + h, radius);
    ctx.arcTo(x, y + h, x, y, radius);
    ctx.arcTo(x, y, x + w, y, radius);
    ctx.closePath();
  }
  ctx.clip();
}

export function buildFilterString(state) {
  const parts = [];
  if (state.hdSharpen) parts.push("contrast(1.07) saturate(1.08)");
  if (state.hdrBoost) parts.push("brightness(1.04)");
  return parts.length ? parts.join(" ") : "none";
}

export function renderCompositeFrame(ctx, canvasW, canvasH, state, timeSec) {
  const tpl = state.template;
  if (!tpl) return;

  ctx.save();
  ctx.clearRect(0, 0, canvasW, canvasH);
  ctx.fillStyle = "#060811";
  ctx.fillRect(0, 0, canvasW, canvasH);
  ctx.filter = buildFilterString(state);

  // 1. Base video layer (if template has a base VT / CapCut preview video)
  if (state.baseVideoEl && state.baseVideoEl.readyState >= 2) {
    drawCoverImage(ctx, state.baseVideoEl, 0, 0, canvasW, canvasH, { zoom: 1, offsetX: 0, offsetY: 0 });
  }

  // 2. Render all template layers strictly in zIndex order (bottom -> top)
  const sortedLayers = [...(tpl.layers || [])].sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0));

  for (const layer of sortedLayers) {
    if (!layer.visible) continue;
    if (timeSec < layer.start || timeSec > layer.end) continue;

    const dur = Math.max(0.05, layer.end - layer.start);
    const localProgress = (timeSec - layer.start) / dur;
    const kf = sampleKeyframes(layer.keyframes, localProgress);

    const box = layer.box || { x: 0, y: 0, w: 100, h: 100, radius: 0 };
    const bx = (box.x / 100) * canvasW;
    const by = (box.y / 100) * canvasH;
    const bw = (box.w / 100) * canvasW;
    const bh = (box.h / 100) * canvasH;
    const rad = ((box.radius || 0) / 360) * canvasW;

    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, (layer.opacity ?? 1) * (kf.opacity ?? 1)));
    if (layer.blendMode) ctx.globalCompositeOperation = layer.blendMode;

    const cx = bx + bw / 2 + (kf.dx / 100) * canvasW;
    const cy = by + bh / 2 + (kf.dy / 100) * canvasH;
    ctx.translate(cx, cy);
    if (kf.rotation) ctx.rotate((kf.rotation * Math.PI) / 180);
    ctx.scale(kf.scaleX || 1, kf.scaleY || 1);

    if (layer.type === "photo_slot") {
      const mediaEl = state.layerMediaCache.get(layer.id);
      if (mediaEl) {
        ctx.save();
        clipRoundedRect(ctx, -bw / 2, -bh / 2, bw, bh, rad);
        drawCoverImage(ctx, mediaEl, -bw / 2, -bh / 2, bw, bh, layer.crop);
        ctx.restore();
      } else if (!state.baseVideoEl) {
        // Empty slot placeholder when no base video (pure XML / AMPROJ)
        ctx.fillStyle = "rgba(198,255,51,0.08)";
        ctx.strokeStyle = "rgba(198,255,51,0.45)";
        ctx.lineWidth = Math.max(2, canvasW * 0.004);
        ctx.fillRect(-bw / 2, -bh / 2, bw, bh);
        ctx.strokeRect(-bw / 2, -bh / 2, bw, bh);
        ctx.fillStyle = "#c6ff33";
        ctx.font = `700 ${Math.round(canvasW * 0.04)}px "Space Grotesk", sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(layer.label || "Slot Foto", 0, 0);
      }
    } else if (layer.type === "overlay_image" || layer.type === "overlay_video") {
      const mediaEl = state.layerMediaCache.get(layer.id);
      if (mediaEl) {
        if (layer.type === "overlay_video" && mediaEl.readyState >= 2) {
          drawCoverImage(ctx, mediaEl, -bw / 2, -bh / 2, bw, bh, { zoom: 1, offsetX: 0, offsetY: 0 });
        } else if (layer.type === "overlay_image") {
          ctx.drawImage(mediaEl, -bw / 2, -bh / 2, bw, bh);
        }
      }
    } else if (layer.type === "text" && layer.text && layer.text.trim()) {
      const fontSize = Math.round(((layer.fontSize || 40) / 1080) * canvasW);
      let bounceScale = 1;
      if (layer.anim === "bounce") {
        const intro = Math.min(1, localProgress * 6);
        bounceScale = 0.85 + 0.15 * Math.sin(intro * Math.PI * 0.65);
      }
      ctx.scale(bounceScale, bounceScale);
      ctx.font = `800 ${fontSize}px "Plus Jakarta Sans", sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.lineJoin = "round";
      ctx.lineWidth = Math.max(4, fontSize * 0.16);
      ctx.strokeStyle = layer.strokeColor || "#000000";
      ctx.fillStyle = layer.color || "#ffffff";
      ctx.strokeText(layer.text, 0, 0, canvasW * 0.86);
      ctx.fillText(layer.text, 0, 0, canvasW * 0.86);
    }

    ctx.restore();
  }

  ctx.restore();
}
