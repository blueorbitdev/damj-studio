/**
 * Damj Studio — Full-Resolution-Compatible Radial Gradient Brush & Mask Engine
 *
 * All brush strokes are stored in original image pixel coordinates (naturalWidth × naturalHeight).
 * - Interactive preview renders smoothly onto a dedicated preview mask canvas + incremental stroke buffer.
 * - Final Export replays the exact same stroke vector history at 1:1 full original image resolution!
 */

const PREVIEW_MAX_SIDE = 2048;

function createCanvas(width, height) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(width));
  c.height = Math.max(1, Math.round(height));
  return c;
}

/**
 * Draw a single feathered radial gradient brush dab at (cx, cy) with given radius and hardness (0..1)
 */
export function drawBrushDab(ctx, cx, cy, radius, hardness) {
  const r = Math.max(0.5, radius);
  const h = Math.max(0, Math.min(0.995, hardness));

  if (h >= 0.99) {
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
    return;
  }

  const innerR = r * h;
  const grad = ctx.createRadialGradient(cx, cy, innerR, cx, cy, r);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  // Smooth cosine-like midpoint falloff for organic PicsArt-style feathering
  grad.addColorStop(0.5, 'rgba(255,255,255,0.45)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');

  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fill();
}

/**
 * Stamp interpolated dabs between two points onto a stroke accumulator canvas
 */
function stampSegment(ctx, p0, p1, radius, hardness, scaleX, scaleY) {
  const x0 = p0.x * scaleX;
  const y0 = p0.y * scaleY;
  const x1 = p1.x * scaleX;
  const y1 = p1.y * scaleY;
  const rScaled = Math.max(0.5, radius * ((scaleX + scaleY) / 2));

  const dx = x1 - x0;
  const dy = y1 - y0;
  const dist = Math.hypot(dx, dy);
  const step = Math.max(0.8, rScaled * 0.18);

  if (dist < 0.001) {
    drawBrushDab(ctx, x0, y0, rScaled, hardness);
    return;
  }

  const steps = Math.ceil(dist / step);
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    drawBrushDab(ctx, x0 + dx * t, y0 + dy * t, rScaled, hardness);
  }
}

/**
 * Apply a complete stroke object onto a mask canvas via an intermediate stroke accumulator
 * so semi-transparent strokes (<100% opacity) apply uniformly without overlapping beads!
 */
export function applyStrokeToMask(maskCtx, tempCanvas, tempCtx, stroke, scaleX, scaleY) {
  const { points, size, hardness, opacity, mode } = stroke;
  if (!points || points.length === 0) return;

  const radius = size / 2;
  tempCtx.clearRect(0, 0, tempCanvas.width, tempCanvas.height);

  if (points.length === 1) {
    const p = points[0];
    drawBrushDab(tempCtx, p.x * scaleX, p.y * scaleY, Math.max(0.5, radius * ((scaleX + scaleY) / 2)), hardness);
  } else {
    for (let i = 1; i < points.length; i++) {
      stampSegment(tempCtx, points[i - 1], points[i], radius, hardness, scaleX, scaleY);
    }
  }

  maskCtx.save();
  maskCtx.globalAlpha = Math.max(0.01, Math.min(1, opacity));
  maskCtx.globalCompositeOperation = mode === 'erase' ? 'destination-out' : 'source-over';
  maskCtx.drawImage(tempCanvas, 0, 0);
  maskCtx.restore();
}

/**
 * Render the exact 1:1 FULL-RESOLUTION mask for a layer (used during Lossless Full-Res Export).
 * Only allocates full-res canvases when the layer actually has strokes.
 */
export function renderFullResLayerMask(layer) {
  if (!layer.strokes || layer.strokes.length === 0) return null;

  const w = layer.naturalWidth;
  const h = layer.naturalHeight;

  const maskCanvas = createCanvas(w, h);
  const maskCtx = maskCanvas.getContext('2d');
  // Start fully opaque (visible)
  maskCtx.fillStyle = '#ffffff';
  maskCtx.fillRect(0, 0, w, h);

  const tempCanvas = createCanvas(w, h);
  const tempCtx = tempCanvas.getContext('2d');

  for (const stroke of layer.strokes) {
    applyStrokeToMask(maskCtx, tempCanvas, tempCtx, stroke, 1, 1);
  }

  // Release temp canvas memory immediately
  tempCanvas.width = 1;
  tempCanvas.height = 1;

  return maskCanvas;
}

/**
 * Interactive Preview Mask Manager (maintains fast 60fps per-layer preview masks + live active stroke buffer)
 */
export class BrushMaskManager {
  constructor() {
    this.cache = new Map(); // layerId -> { maskCanvas, maskCtx, compositeCanvas, compositeCtx, tempCanvas, tempCtx, scaleX, scaleY, w, h }
    this.activeDraw = null; // { layerId, stroke, lastPoint }
  }

  ensureEntry(layer) {
    if (!layer.img) return null;
    const natW = layer.naturalWidth;
    const natH = layer.naturalHeight;
    const maxDim = Math.max(natW, natH);
    const scale = maxDim > PREVIEW_MAX_SIDE ? PREVIEW_MAX_SIDE / maxDim : 1;
    const w = Math.max(1, Math.round(natW * scale));
    const h = Math.max(1, Math.round(natH * scale));

    let entry = this.cache.get(layer.id);
    if (!entry || entry.w !== w || entry.h !== h || entry.natW !== natW || entry.natH !== natH) {
      const maskCanvas = createCanvas(w, h);
      const maskCtx = maskCanvas.getContext('2d');
      const liveMaskCanvas = createCanvas(w, h);
      const liveMaskCtx = liveMaskCanvas.getContext('2d');
      const tempCanvas = createCanvas(w, h);
      const tempCtx = tempCanvas.getContext('2d');
      const layerBuf = createCanvas(w, h);
      const layerBufCtx = layerBuf.getContext('2d');

      entry = {
        w,
        h,
        natW,
        natH,
        scaleX: w / natW,
        scaleY: h / natH,
        maskCanvas,
        maskCtx,
        liveMaskCanvas,
        liveMaskCtx,
        tempCanvas,
        tempCtx,
        layerBuf,
        layerBufCtx,
        dirty: true,
      };
      this.cache.set(layer.id, entry);
    }
    return entry;
  }

  markDirty(layerId) {
    const entry = this.cache.get(layerId);
    if (entry) entry.dirty = true;
  }

  rebuildMask(layer) {
    const entry = this.ensureEntry(layer);
    if (!entry) return null;

    const { maskCtx, tempCanvas, tempCtx, w, h, scaleX, scaleY } = entry;
    maskCtx.globalCompositeOperation = 'source-over';
    maskCtx.globalAlpha = 1;
    maskCtx.clearRect(0, 0, w, h);
    maskCtx.fillStyle = '#ffffff';
    maskCtx.fillRect(0, 0, w, h);

    for (const stroke of layer.strokes) {
      applyStrokeToMask(maskCtx, tempCanvas, tempCtx, stroke, scaleX, scaleY);
    }

    entry.dirty = false;
    return entry;
  }

  beginStroke(layer, mode, size, hardness, opacity, startPoint) {
    const entry = this.ensureEntry(layer);
    if (!entry) return;
    if (entry.dirty) this.rebuildMask(layer);

    const stroke = {
      mode,
      size,
      hardness,
      opacity,
      points: [{ x: startPoint.x, y: startPoint.y }],
    };

    entry.tempCtx.clearRect(0, 0, entry.w, entry.h);
    const rScaled = Math.max(0.5, (size / 2) * ((entry.scaleX + entry.scaleY) / 2));
    drawBrushDab(entry.tempCtx, startPoint.x * entry.scaleX, startPoint.y * entry.scaleY, rScaled, hardness);

    this.activeDraw = {
      layerId: layer.id,
      stroke,
      lastPoint: startPoint,
    };
    this.updateLiveMask(entry);
  }

  appendPoint(layer, pt) {
    if (!this.activeDraw || this.activeDraw.layerId !== layer.id) return;
    const entry = this.cache.get(layer.id);
    if (!entry) return;

    const { stroke, lastPoint } = this.activeDraw;
    // Skip ultra-tiny jitter (< 0.5px in image space)
    if (Math.hypot(pt.x - lastPoint.x, pt.y - lastPoint.y) < 0.5) return;

    stroke.points.push({ x: pt.x, y: pt.y });
    stampSegment(
      entry.tempCtx,
      lastPoint,
      pt,
      stroke.size / 2,
      stroke.hardness,
      entry.scaleX,
      entry.scaleY
    );
    this.activeDraw.lastPoint = pt;
    this.updateLiveMask(entry);
  }

  updateLiveMask(entry) {
    if (!this.activeDraw) return;
    const { stroke } = this.activeDraw;
    const { liveMaskCtx, maskCanvas, tempCanvas, w, h } = entry;

    liveMaskCtx.globalCompositeOperation = 'source-over';
    liveMaskCtx.globalAlpha = 1;
    liveMaskCtx.clearRect(0, 0, w, h);
    liveMaskCtx.drawImage(maskCanvas, 0, 0);

    liveMaskCtx.save();
    liveMaskCtx.globalAlpha = Math.max(0.01, Math.min(1, stroke.opacity));
    liveMaskCtx.globalCompositeOperation = stroke.mode === 'erase' ? 'destination-out' : 'source-over';
    liveMaskCtx.drawImage(tempCanvas, 0, 0);
    liveMaskCtx.restore();
  }

  endStroke(layer) {
    if (!this.activeDraw || this.activeDraw.layerId !== layer.id) return null;
    const entry = this.cache.get(layer.id);
    const { stroke } = this.activeDraw;

    if (entry) {
      // Commit liveMaskCanvas directly into maskCanvas in O(1)
      entry.maskCtx.globalCompositeOperation = 'source-over';
      entry.maskCtx.globalAlpha = 1;
      entry.maskCtx.clearRect(0, 0, entry.w, entry.h);
      entry.maskCtx.drawImage(entry.liveMaskCanvas, 0, 0);
    }

    this.activeDraw = null;
    return stroke;
  }

  /**
   * Returns a masked preview canvas ready to draw the layer's cropped region
   */
  getMaskedLayerBuffer(layer, ignoreMask = false) {
    if (!layer.img) return null;
    const hasStrokes = layer.strokes.length > 0 || (this.activeDraw && this.activeDraw.layerId === layer.id);
    if (ignoreMask || !hasStrokes) {
      return null; // Caller can draw layer.img directly at zero extra cost
    }

    const entry = this.ensureEntry(layer);
    if (!entry) return null;
    if (entry.dirty) this.rebuildMask(layer);

    const activeMask = (this.activeDraw && this.activeDraw.layerId === layer.id)
      ? entry.liveMaskCanvas
      : entry.maskCanvas;

    const { layerBuf, layerBufCtx, w, h } = entry;
    layerBufCtx.globalCompositeOperation = 'source-over';
    layerBufCtx.globalAlpha = 1;
    layerBufCtx.clearRect(0, 0, w, h);
    layerBufCtx.imageSmoothingEnabled = true;
    layerBufCtx.imageSmoothingQuality = 'high';
    layerBufCtx.drawImage(layer.img, 0, 0, w, h);

    layerBufCtx.globalCompositeOperation = 'destination-in';
    layerBufCtx.drawImage(activeMask, 0, 0);
    layerBufCtx.globalCompositeOperation = 'source-over';

    return {
      canvas: layerBuf,
      scaleX: entry.scaleX,
      scaleY: entry.scaleY,
    };
  }
}

export const maskManager = new BrushMaskManager();
