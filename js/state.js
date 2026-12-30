/**
 * Damj Studio — Centralized Reactive State, Zero-Downscale Import & Undo/Redo History
 */

import { clamp, cropCenterShiftToCanvasDelta, fitCropToRatio, parseRatio } from './utils.js';

const MAX_HISTORY = 60;

function createEmptyLayer(id, defaultName) {
  return {
    id,
    name: defaultName,
    file: null,
    objectUrl: null,
    img: null,
    naturalWidth: 0,
    naturalHeight: 0,
    fileSize: 0,
    fileName: '',
    mimeType: '',
    visible: true,
    locked: false,
    opacity: 1,
    crop: { x: 0, y: 0, w: 0, h: 0 },
    transform: {
      x: 0,
      y: 0,
      scale: 1,
      rotation: 0,
      flipX: false,
      flipY: false,
    },
    strokes: [],
  };
}

class StudioStore {
  constructor() {
    this.listeners = new Set();
    this.layers = {
      layer1: createEmptyLayer('layer1', 'الطبقة ١'),
      layer2: createEmptyLayer('layer2', 'الطبقة ٢'),
    };
    // Drawing order: bottom -> top
    this.layerOrder = ['layer1', 'layer2'];
    this.activeLayerId = 'layer2';

    // Canvas Design Space (always exact 1:1 original pixels)
    this.baseResMode = 'layer1'; // 'layer1' | 'layer2' | 'max'
    this.canvasWidth = 0;
    this.canvasHeight = 0;
    this.canvasCrop = { x: 0, y: 0, w: 0, h: 0 };
    this.canvasCropRatio = 'free';
    this.layerCropRatio = 'free';

    // Active tool & editor settings
    this.tool = 'transform'; // 'transform' | 'layer-crop' | 'erase' | 'restore' | 'pan' | 'canvas-crop'
    this.snapEnabled = true;
    this.compareMode = false;

    // Brush settings (size is in original image pixels!)
    this.brush = {
      size: 80,
      hardness: 0.4, // 0..1
      opacity: 1.0,  // 0.01..1
      touchOffsetEnabled: true,
      touchOffsetPx: 56,
    };

    // Undo / Redo stacks (stores lightweight immutable snapshots; stroke objects are shared by reference)
    this.history = [];
    this.historyIndex = -1;
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(event = 'state', payload = null) {
    for (const fn of this.listeners) {
      fn(event, payload, this);
    }
  }

  hasAnyImage() {
    return Boolean(this.layers.layer1.img || this.layers.layer2.img);
  }

  hasBothImages() {
    return Boolean(this.layers.layer1.img && this.layers.layer2.img);
  }

  getActiveLayer() {
    return this.layers[this.activeLayerId];
  }

  getTopLayerId() {
    return this.layerOrder[this.layerOrder.length - 1];
  }

  /**
   * Zero-Downscale Image Import strictly via URL.createObjectURL
   */
  async loadLayerImage(layerId, file) {
    const isImageMime = Boolean(file && file.type && file.type.startsWith('image/'));
    const isImageExt = Boolean(file && file.name && /\.(heic|heif|png|jpe?g|webp|gif|bmp|avif)$/i.test(file.name));
    if (!file || (!isImageMime && !isImageExt)) {
      throw new Error('يرجى اختيار ملف صورة صالح (PNG / JPG / WebP / HEIC).');
    }

    const objectUrl = URL.createObjectURL(file);
    const img = new Image();
    img.decoding = 'async';

    try {
      await new Promise((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => {
          const isHeic = /\.(heic|heif)$/i.test(file.name || '') || /heic|heif/i.test(file.type || '');
          reject(new Error(
            isHeic
              ? 'تعذّر فك ترميز صورة HEIC على هذا الجهاز. يرجى التأكد من تثبيت الإصدار v1.2.0 أو أن إصدار أندرويد يدعم HEIF (أندرويد 9 فأحدث).'
              : 'تعذر قراءة ملف الصورة.'
          ));
        };
        img.src = objectUrl;
      });
      if (typeof img.decode === 'function') {
        await img.decode().catch(() => {});
      }
    } catch (err) {
      URL.revokeObjectURL(objectUrl);
      throw err;
    }

    const layer = this.layers[layerId];
    const hadAnyBefore = this.hasAnyImage();
    const prevUrl = layer.objectUrl;

    layer.file = file;
    layer.objectUrl = objectUrl;
    layer.img = img;
    layer.naturalWidth = img.naturalWidth;
    layer.naturalHeight = img.naturalHeight;
    layer.fileSize = file.size;
    layer.fileName = file.name;
    layer.mimeType = file.type;
    layer.visible = true;
    layer.locked = false;
    layer.opacity = 1;
    layer.crop = { x: 0, y: 0, w: img.naturalWidth, h: img.naturalHeight };
    layer.strokes = [];

    if (prevUrl) {
      URL.revokeObjectURL(prevUrl);
    }

    // Resolve Design Space dimensions strictly at 1:1 naturalWidth × naturalHeight
    this.recomputeBaseCanvasDimensions(!hadAnyBefore || (layerId === 'layer1' && this.baseResMode === 'layer1'));

    // Position the newly uploaded layer centered nicely (non-destructive transform)
    this.fitLayerToCanvas(layerId, false);

    // Select the newly uploaded layer automatically
    this.activeLayerId = layerId;

    // Adjust default brush size sensibly relative to image resolution
    const minSide = Math.min(layer.naturalWidth, layer.naturalHeight);
    this.brush.size = clamp(Math.round(minSide * 0.06), 12, 400);

    this.pushHistory('import');
    this.emit('layer-loaded', { layerId });
    this.emit('mask-dirty', { layerId });
    this.emit('state');
    if (!hadAnyBefore) {
      this.emit('fit-view');
    }
  }

  recomputeBaseCanvasDimensions(resetCrop = true) {
    const l1 = this.layers.layer1;
    const l2 = this.layers.layer2;
    let targetW = 0;
    let targetH = 0;

    if (this.baseResMode === 'layer1') {
      if (l1.img) {
        targetW = l1.naturalWidth;
        targetH = l1.naturalHeight;
      } else if (l2.img) {
        targetW = l2.naturalWidth;
        targetH = l2.naturalHeight;
      }
    } else if (this.baseResMode === 'layer2') {
      if (l2.img) {
        targetW = l2.naturalWidth;
        targetH = l2.naturalHeight;
      } else if (l1.img) {
        targetW = l1.naturalWidth;
        targetH = l1.naturalHeight;
      }
    } else if (this.baseResMode === 'max') {
      targetW = Math.max(l1.naturalWidth || 0, l2.naturalWidth || 0);
      targetH = Math.max(l1.naturalHeight || 0, l2.naturalHeight || 0);
    }

    const oldW = this.canvasWidth;
    const oldH = this.canvasHeight;
    this.canvasWidth = targetW;
    this.canvasHeight = targetH;

    if (resetCrop || !oldW || !oldH || this.canvasCrop.w === 0) {
      this.canvasCrop = { x: 0, y: 0, w: targetW, h: targetH };
    } else {
      // Clamp existing canvasCrop inside new bounds
      const w = clamp(this.canvasCrop.w, 16, targetW);
      const h = clamp(this.canvasCrop.h, 16, targetH);
      const x = clamp(this.canvasCrop.x, 0, targetW - w);
      const y = clamp(this.canvasCrop.y, 0, targetH - h);
      this.canvasCrop = { x, y, w, h };
    }

    // If canvas size changed and another layer was already centered, keep it nicely inside frame
    if (oldW && oldH && (oldW !== targetW || oldH !== targetH)) {
      for (const id of ['layer1', 'layer2']) {
        const ly = this.layers[id];
        if (ly.img) {
          ly.transform.x = targetW / 2;
          ly.transform.y = targetH / 2;
        }
      }
    }
  }

  setBaseResMode(mode) {
    if (this.baseResMode === mode) return;
    this.baseResMode = mode;
    this.recomputeBaseCanvasDimensions(true);
    this.pushHistory('base-res');
    this.emit('state');
    this.emit('fit-view');
  }

  setActiveLayer(layerId) {
    if (!this.layers[layerId] || this.activeLayerId === layerId) return;
    this.activeLayerId = layerId;
    this.emit('state');
  }

  setTool(tool) {
    if (this.tool === tool) return;
    this.tool = tool;
    this.emit('state');
  }

  toggleSnap() {
    this.snapEnabled = !this.snapEnabled;
    this.emit('state');
  }

  setCompareMode(active) {
    if (this.compareMode === active) return;
    this.compareMode = active;
    this.emit('render');
    this.emit('compare-change', active);
  }

  toggleLayerVisibility(layerId) {
    const layer = this.layers[layerId];
    if (!layer) return;
    layer.visible = !layer.visible;
    this.pushHistory('visibility');
    this.emit('state');
  }

  toggleLayerLock(layerId) {
    const layer = this.layers[layerId];
    if (!layer) return;
    layer.locked = !layer.locked;
    this.emit('state');
    this.emit('toast', {
      type: layer.locked ? 'warn' : 'success',
      message: layer.locked
        ? `تم قفل ${layer.name} — محمية من أي تعديل`
        : `تم فتح قفل ${layer.name}`,
    });
  }

  setLayerOpacity(layerId, opacity, commit = false) {
    const layer = this.layers[layerId];
    if (!layer) return;
    layer.opacity = clamp(opacity, 0, 1);
    if (commit) this.pushHistory('opacity');
    this.emit('render');
    this.emit('state-light');
  }

  swapLayerOrder() {
    this.layerOrder.reverse();
    this.pushHistory('swap');
    this.emit('state');
    this.emit('toast', { type: 'info', message: 'تم تبديل ترتيب الطبقتين' });
  }

  /**
   * Guard check for layer lock — returns true if editable, or triggers gentle toast warning if locked.
   */
  ensureEditable(layerId = this.activeLayerId) {
    const layer = this.layers[layerId];
    if (!layer || !layer.img) {
      this.emit('toast', { type: 'warn', message: 'يرجى رفع صورة لهذه الطبقة أولاً' });
      return false;
    }
    if (layer.locked) {
      this.emit('toast', {
        type: 'warn',
        message: `${layer.name} مقفلة — افتح القفل من لوحة الطبقات لتعديلها`,
      });
      return false;
    }
    return true;
  }

  fitLayerToCanvas(layerId, recordHistory = true) {
    const layer = this.layers[layerId];
    if (!layer || !layer.img) return;
    if (recordHistory && !this.ensureEditable(layerId)) return;

    const scale = Math.min(
      this.canvasWidth / layer.crop.w,
      this.canvasHeight / layer.crop.h
    );
    layer.transform.x = this.canvasWidth / 2;
    layer.transform.y = this.canvasHeight / 2;
    layer.transform.scale = Number.isFinite(scale) && scale > 0 ? scale : 1;
    layer.transform.rotation = 0;
    if (recordHistory) this.pushHistory('fit');
    this.emit('state');
  }

  setLayerOriginalScale(layerId) {
    if (!this.ensureEditable(layerId)) return;
    const layer = this.layers[layerId];
    layer.transform.scale = 1;
    this.pushHistory('scale-1:1');
    this.emit('state');
  }

  resetLayerTransform(layerId) {
    if (!this.ensureEditable(layerId)) return;
    const layer = this.layers[layerId];
    layer.transform.flipX = false;
    layer.transform.flipY = false;
    this.fitLayerToCanvas(layerId, false);
    this.pushHistory('reset-transform');
    this.emit('state');
  }

  centerLayer(layerId) {
    if (!this.ensureEditable(layerId)) return;
    const layer = this.layers[layerId];
    layer.transform.x = this.canvasCrop.x + this.canvasCrop.w / 2;
    layer.transform.y = this.canvasCrop.y + this.canvasCrop.h / 2;
    this.pushHistory('center');
    this.emit('state');
  }

  flipLayer(layerId, axis) {
    if (!this.ensureEditable(layerId)) return;
    const layer = this.layers[layerId];
    if (axis === 'x') layer.transform.flipX = !layer.transform.flipX;
    if (axis === 'y') layer.transform.flipY = !layer.transform.flipY;
    this.pushHistory('flip');
    this.emit('state');
  }

  nudgeLayer(layerId, dx, dy) {
    if (!this.ensureEditable(layerId)) return;
    const layer = this.layers[layerId];
    layer.transform.x += dx;
    layer.transform.y += dy;
    this.pushHistory('nudge');
    this.emit('state');
  }

  updateLayerTransform(layerId, patch, commit = false) {
    const layer = this.layers[layerId];
    if (!layer || !layer.img || layer.locked) return;
    Object.assign(layer.transform, patch);
    if (commit) this.pushHistory('transform');
    this.emit('render');
    this.emit('state-light');
  }

  /**
   * Non-destructive Layer Crop update (keeps uncropped image pixels visually anchored!)
   */
  setLayerCrop(layerId, nextCrop, commit = false) {
    const layer = this.layers[layerId];
    if (!layer || !layer.img || layer.locked) return;

    const minSize = 16;
    const w = clamp(nextCrop.w, minSize, layer.naturalWidth);
    const h = clamp(nextCrop.h, minSize, layer.naturalHeight);
    const x = clamp(nextCrop.x, 0, layer.naturalWidth - w);
    const y = clamp(nextCrop.y, 0, layer.naturalHeight - h);

    const oldCx = layer.crop.x + layer.crop.w / 2;
    const oldCy = layer.crop.y + layer.crop.h / 2;
    const newCx = x + w / 2;
    const newCy = y + h / 2;

    const shift = cropCenterShiftToCanvasDelta(layer, newCx - oldCx, newCy - oldCy);
    layer.crop = { x, y, w, h };
    layer.transform.x += shift.dx;
    layer.transform.y += shift.dy;

    if (commit) this.pushHistory('layer-crop');
    this.emit('render');
    this.emit('state-light');
  }

  applyLayerCropRatio(layerId, ratioStr) {
    this.layerCropRatio = ratioStr;
    const layer = this.layers[layerId];
    if (!layer || !layer.img) {
      this.emit('state');
      return;
    }
    if (!this.ensureEditable(layerId)) {
      this.emit('state');
      return;
    }
    const ratio = parseRatio(ratioStr);
    if (ratio) {
      const next = fitCropToRatio(layer.crop, layer.naturalWidth, layer.naturalHeight, ratio);
      this.setLayerCrop(layerId, next, true);
    }
    this.emit('state');
  }

  resetLayerCrop(layerId) {
    if (!this.ensureEditable(layerId)) return;
    const layer = this.layers[layerId];
    this.layerCropRatio = 'free';
    this.setLayerCrop(layerId, { x: 0, y: 0, w: layer.naturalWidth, h: layer.naturalHeight }, true);
    this.emit('state');
    this.emit('toast', { type: 'info', message: 'تم إلغاء قص الطبقة واستعادة كامل أبعادها الأصلية' });
  }

  /**
   * Optional Final Canvas Crop (1:1 Design Space coordinates, zero downscaling)
   */
  setCanvasCrop(nextCrop, commit = false) {
    if (!this.canvasWidth || !this.canvasHeight) return;
    const minSize = 32;
    const w = clamp(nextCrop.w, minSize, this.canvasWidth);
    const h = clamp(nextCrop.h, minSize, this.canvasHeight);
    const x = clamp(nextCrop.x, 0, this.canvasWidth - w);
    const y = clamp(nextCrop.y, 0, this.canvasHeight - h);
    this.canvasCrop = { x, y, w, h };
    if (commit) this.pushHistory('canvas-crop');
    this.emit('render');
    this.emit('state-light');
  }

  applyCanvasCropRatio(ratioStr) {
    this.canvasCropRatio = ratioStr;
    const ratio = parseRatio(ratioStr);
    if (ratio && this.canvasWidth && this.canvasHeight) {
      const next = fitCropToRatio(this.canvasCrop, this.canvasWidth, this.canvasHeight, ratio);
      this.setCanvasCrop(next, true);
    }
    this.emit('state');
  }

  resetCanvasCrop() {
    this.canvasCropRatio = 'free';
    this.canvasCrop = { x: 0, y: 0, w: this.canvasWidth, h: this.canvasHeight };
    this.pushHistory('reset-canvas-crop');
    this.emit('state');
    this.emit('toast', { type: 'info', message: 'تم استعادة كامل حدود الإطار الأصلي' });
  }

  /**
   * Append a completed stroke (in original image pixel coordinates) to layer history
   */
  addStroke(layerId, stroke) {
    const layer = this.layers[layerId];
    if (!layer || !layer.img || layer.locked) return;
    layer.strokes = [...layer.strokes, stroke];
    this.pushHistory('stroke');
    this.emit('state-light');
  }

  resetLayerErase(layerId) {
    if (!this.ensureEditable(layerId)) return;
    const layer = this.layers[layerId];
    if (layer.strokes.length === 0) return;
    layer.strokes = [];
    this.pushHistory('reset-erase');
    this.emit('mask-dirty', { layerId });
    this.emit('state');
    this.emit('toast', { type: 'info', message: `تم مسح سجل الفرشاة واستعادة ${layer.name} بالكامل` });
  }

  /**
   * Immutable History Snapshots (cheap reference copy of strokes arrays)
   */
  createSnapshot() {
    const snapLayer = (l) => ({
      visible: l.visible,
      opacity: l.opacity,
      crop: { ...l.crop },
      transform: { ...l.transform },
      strokes: l.strokes.slice(),
    });
    return {
      layerOrder: this.layerOrder.slice(),
      baseResMode: this.baseResMode,
      canvasWidth: this.canvasWidth,
      canvasHeight: this.canvasHeight,
      canvasCrop: { ...this.canvasCrop },
      layers: {
        layer1: snapLayer(this.layers.layer1),
        layer2: snapLayer(this.layers.layer2),
      },
    };
  }

  applySnapshot(snap) {
    this.layerOrder = snap.layerOrder.slice();
    this.baseResMode = snap.baseResMode;
    this.canvasWidth = snap.canvasWidth;
    this.canvasHeight = snap.canvasHeight;
    this.canvasCrop = { ...snap.canvasCrop };

    for (const id of ['layer1', 'layer2']) {
      const target = this.layers[id];
      const src = snap.layers[id];
      const strokesChanged = target.strokes.length !== src.strokes.length ||
        target.strokes.some((s, i) => s !== src.strokes[i]);
      target.visible = src.visible;
      target.opacity = src.opacity;
      target.crop = { ...src.crop };
      target.transform = { ...src.transform };
      target.strokes = src.strokes.slice();
      if (strokesChanged) {
        this.emit('mask-dirty', { layerId: id });
      }
    }
    this.emit('state');
  }

  pushHistory(label = '') {
    if (this.historyIndex < this.history.length - 1) {
      this.history = this.history.slice(0, this.historyIndex + 1);
    }
    this.history.push({ label, snap: this.createSnapshot() });
    if (this.history.length > MAX_HISTORY) {
      this.history.shift();
    }
    this.historyIndex = this.history.length - 1;
    this.emit('history');
  }

  canUndo() {
    return this.historyIndex > 0;
  }

  canRedo() {
    return this.historyIndex >= 0 && this.historyIndex < this.history.length - 1;
  }

  undo() {
    if (!this.canUndo()) return;
    this.historyIndex -= 1;
    this.applySnapshot(this.history[this.historyIndex].snap);
    this.emit('history');
  }

  redo() {
    if (!this.canRedo()) return;
    this.historyIndex += 1;
    this.applySnapshot(this.history[this.historyIndex].snap);
    this.emit('history');
  }
}

export const store = new StudioStore();
