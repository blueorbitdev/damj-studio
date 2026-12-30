/**
 * Damj Studio — High-DPI Interactive Canvas Engine & Unified Touch/Mouse Controller
 */

import { store } from './state.js';
import { maskManager } from './brush-engine.js';
import {
  clamp,
  imageToCanvas,
  canvasToImage,
  getLayerCornersInCanvas,
  getLayerBoundsInCanvas,
  computeSnap,
  parseRatio,
} from './utils.js';

const HANDLE_HIT_RADIUS = 18; // Generous touch-friendly hit radius in CSS pixels
const ROTATE_HANDLE_OFFSET = 32;

export class StudioCanvasEngine {
  constructor(canvasEl, stageEl) {
    this.canvas = canvasEl;
    this.stage = stageEl;
    this.ctx = canvasEl.getContext('2d');

    this.dpr = window.devicePixelRatio || 1;
    this.viewW = 1;
    this.viewH = 1;

    // Viewport transform: screenX = canvasX * zoom + panX
    this.view = {
      zoom: 1,
      panX: 0,
      panY: 0,
    };

    // Cached checkerboard pattern
    this.checkerPattern = this.createCheckerPattern();

    // Pointer tracking
    this.pointers = new Map(); // pointerId -> { x, y, pointerType }
    this.interaction = null;
    this.spaceDown = false;
    this.snapGuides = { x: null, y: null };
    this.hoverCursor = null; // { sx, sy, pointerType, isDown, touchSx, touchSy }

    this.rafId = null;
    this.needsRender = true;

    this.bindEvents();
    this.resize();

    store.subscribe((event, payload) => {
      if (event === 'mask-dirty' && payload && payload.layerId) {
        maskManager.markDirty(payload.layerId);
      }
      if (event === 'fit-view') {
        this.fitToViewport();
      }
      this.requestRender();
    });
  }

  createCheckerPattern() {
    const tile = document.createElement('canvas');
    tile.width = 20;
    tile.height = 20;
    const tctx = tile.getContext('2d');
    tctx.fillStyle = '#1b1f25';
    tctx.fillRect(0, 0, 20, 20);
    tctx.fillStyle = '#252a32';
    tctx.fillRect(0, 0, 10, 10);
    tctx.fillRect(10, 10, 10, 10);
    return this.ctx.createPattern(tile, 'repeat');
  }

  bindEvents() {
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(() => this.resize());
      ro.observe(this.stage);
    }
    window.addEventListener('resize', () => this.resize());
    window.addEventListener('orientationchange', () => setTimeout(() => this.resize(), 120));

    this.canvas.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    window.addEventListener('pointermove', (e) => this.onPointerMove(e));
    window.addEventListener('pointerup', (e) => this.onPointerUp(e));
    window.addEventListener('pointercancel', (e) => this.onPointerUp(e));
    this.canvas.addEventListener('pointerleave', () => {
      if (!this.interaction) {
        this.hoverCursor = null;
        this.requestRender();
      }
    });

    this.canvas.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });

    window.addEventListener('keydown', (e) => {
      if (e.code === 'Space' && !e.repeat && !this.isFormInput(e.target)) {
        this.spaceDown = true;
        this.updateCursorStyle();
      }
    });
    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space') {
        this.spaceDown = false;
        this.updateCursorStyle();
      }
    });
  }

  isFormInput(el) {
    return el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT');
  }

  resize() {
    const rect = this.stage.getBoundingClientRect();
    const prevW = this.viewW;
    const prevH = this.viewH;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    this.viewW = Math.max(1, rect.width);
    this.viewH = Math.max(1, rect.height);
    this.canvas.width = Math.round(this.viewW * this.dpr);
    this.canvas.height = Math.round(this.viewH * this.dpr);
    if (store.hasAnyImage() && (Math.abs(this.viewW - prevW) > 40 || Math.abs(this.viewH - prevH) > 40)) {
      this.fitToViewport();
    } else {
      this.requestRender();
    }
  }

  screenToCanvas(sx, sy) {
    return {
      x: (sx - this.view.panX) / this.view.zoom,
      y: (sy - this.view.panY) / this.view.zoom,
    };
  }

  canvasToScreen(dx, dy) {
    return {
      x: dx * this.view.zoom + this.view.panX,
      y: dy * this.view.zoom + this.view.panY,
    };
  }

  getLocalCoords(e) {
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    };
  }

  fitToViewport() {
    if (!store.canvasWidth || !store.canvasHeight) return;
    const frame = store.tool === 'canvas-crop'
      ? { x: 0, y: 0, w: store.canvasWidth, h: store.canvasHeight }
      : store.canvasCrop;
    const pad = Math.min(this.viewW, this.viewH) < 520 ? 28 : 56;
    const availW = Math.max(60, this.viewW - pad * 2);
    const availH = Math.max(60, this.viewH - pad * 2);
    const zoom = clamp(Math.min(availW / frame.w, availH / frame.h), 0.04, 8);
    this.view.zoom = zoom;
    this.view.panX = this.viewW / 2 - (frame.x + frame.w / 2) * zoom;
    this.view.panY = this.viewH / 2 - (frame.y + frame.h / 2) * zoom;
    store.emit('view-change', this.view);
    this.requestRender();
  }

  setZoom(nextZoom, anchorSx = this.viewW / 2, anchorSy = this.viewH / 2) {
    const z = clamp(nextZoom, 0.05, 8);
    const before = this.screenToCanvas(anchorSx, anchorSy);
    this.view.zoom = z;
    this.view.panX = anchorSx - before.x * z;
    this.view.panY = anchorSy - before.y * z;
    store.emit('view-change', this.view);
    this.requestRender();
  }

  onWheel(e) {
    if (!store.hasAnyImage()) return;
    e.preventDefault();
    const pt = this.getLocalCoords(e);
    const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
    this.setZoom(this.view.zoom * factor, pt.x, pt.y);
  }

  updateCursorStyle() {
    if (this.spaceDown || store.tool === 'pan') {
      this.canvas.style.cursor = (this.interaction && this.interaction.type === 'pan') ? 'grabbing' : 'grab';
    } else if (store.tool === 'erase' || store.tool === 'restore') {
      this.canvas.style.cursor = 'none';
    } else if (store.tool === 'transform') {
      this.canvas.style.cursor = 'move';
    } else {
      this.canvas.style.cursor = 'crosshair';
    }
  }

  // =========================================================================
  // Pointer & Multi-Touch Handling
  // =========================================================================

  onPointerDown(e) {
    if (!store.hasAnyImage()) return;
    if (e.button === 2) return; // Ignore right click

    const pt = this.getLocalCoords(e);
    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch (err) {
      // Some older Android WebViews may reject pointer capture on synthetic pointers
    }
    this.pointers.set(e.pointerId, { x: pt.x, y: pt.y, pointerType: e.pointerType });

    // Multi-touch (2 fingers)
    if (this.pointers.size === 2) {
      this.cancelActiveInteraction();
      this.startTwoFingerGesture();
      return;
    }

    if (this.pointers.size > 2) return;

    // Middle mouse button or Spacebar or Pan tool -> Viewport Pan
    if (e.button === 1 || this.spaceDown || store.tool === 'pan') {
      this.interaction = {
        type: 'pan',
        startX: pt.x,
        startY: pt.y,
        origPanX: this.view.panX,
        origPanY: this.view.panY,
      };
      this.updateCursorStyle();
      return;
    }

    const tool = store.tool;
    if (tool === 'transform') {
      this.beginTransformInteraction(pt);
    } else if (tool === 'layer-crop') {
      this.beginLayerCropInteraction(pt);
    } else if (tool === 'canvas-crop') {
      this.beginCanvasCropInteraction(pt);
    } else if (tool === 'erase' || tool === 'restore') {
      this.beginBrushInteraction(pt, e.pointerType);
    }
  }

  onPointerMove(e) {
    const pt = this.getLocalCoords(e);

    if (this.pointers.has(e.pointerId)) {
      this.pointers.set(e.pointerId, { x: pt.x, y: pt.y, pointerType: e.pointerType });
    }

    // Track hover brush cursor
    if ((store.tool === 'erase' || store.tool === 'restore') && this.pointers.size <= 1) {
      const offsetY = (e.pointerType === 'touch' && store.brush.touchOffsetEnabled)
        ? store.brush.touchOffsetPx
        : 0;
      this.hoverCursor = {
        sx: pt.x,
        sy: pt.y - offsetY,
        touchSx: pt.x,
        touchSy: pt.y,
        pointerType: e.pointerType,
        isDown: Boolean(this.interaction && this.interaction.type === 'brush'),
      };
      this.requestRender();
    } else if (this.hoverCursor) {
      this.hoverCursor = null;
      this.requestRender();
    }

    if (!this.interaction) return;

    if (this.interaction.type === 'pinch-viewport') {
      this.updateTwoFingerViewport();
      return;
    }
    if (this.interaction.type === 'pinch-layer') {
      this.updateTwoFingerLayer();
      return;
    }
    if (this.interaction.type === 'pan') {
      this.view.panX = this.interaction.origPanX + (pt.x - this.interaction.startX);
      this.view.panY = this.interaction.origPanY + (pt.y - this.interaction.startY);
      this.requestRender();
      return;
    }
    if (this.interaction.type === 'transform-move') {
      this.updateTransformMove(pt);
      return;
    }
    if (this.interaction.type === 'transform-scale') {
      this.updateTransformScale(pt);
      return;
    }
    if (this.interaction.type === 'transform-rotate') {
      this.updateTransformRotate(pt);
      return;
    }
    if (this.interaction.type === 'layer-crop') {
      this.updateLayerCrop(pt);
      return;
    }
    if (this.interaction.type === 'canvas-crop') {
      this.updateCanvasCrop(pt);
      return;
    }
    if (this.interaction.type === 'brush') {
      this.updateBrushStroke(pt, e.pointerType);
    }
  }

  onPointerUp(e) {
    this.pointers.delete(e.pointerId);

    if (!this.interaction) return;

    if (this.interaction.type === 'pinch-layer') {
      if (this.pointers.size < 2) {
        store.pushHistory('pinch-transform');
        this.interaction = null;
        this.snapGuides = { x: null, y: null };
        store.emit('state-light');
        this.requestRender();
      }
      return;
    }

    if (this.interaction.type === 'pinch-viewport') {
      if (this.pointers.size < 2) {
        this.interaction = null;
      }
      return;
    }

    if (this.pointers.size > 0) return;

    const it = this.interaction;
    this.interaction = null;
    this.snapGuides = { x: null, y: null };

    if (it.type === 'brush') {
      const layer = store.layers[it.layerId];
      const stroke = maskManager.endStroke(layer);
      if (stroke && stroke.points.length > 0) {
        store.addStroke(it.layerId, stroke);
      }
      if (this.hoverCursor) {
        this.hoverCursor.isDown = false;
        if (this.hoverCursor.pointerType === 'touch') {
          this.hoverCursor = null;
        }
      }
    } else if (
      (it.type === 'transform-move' || it.type === 'transform-scale' || it.type === 'transform-rotate') &&
      it.changed
    ) {
      store.pushHistory('transform');
      store.emit('state-light');
    } else if (it.type === 'layer-crop' && it.changed) {
      store.pushHistory('layer-crop');
      store.emit('state-light');
    } else if (it.type === 'canvas-crop' && it.changed) {
      store.pushHistory('canvas-crop');
      store.emit('state-light');
    }

    this.updateCursorStyle();
    this.requestRender();
  }

  cancelActiveInteraction() {
    if (!this.interaction) return;
    if (this.interaction.type === 'brush') {
      // Cancel partial accidental single-finger touch when user puts down 2nd finger to pinch-zoom!
      const layerId = this.interaction.layerId;
      maskManager.activeDraw = null;
      maskManager.markDirty(layerId);
      this.hoverCursor = null;
    }
    this.interaction = null;
    this.snapGuides = { x: null, y: null };
    this.requestRender();
  }

  // ---- Two-Finger Gestures ----

  getTwoPointerMetrics() {
    const arr = Array.from(this.pointers.values());
    const p1 = arr[0];
    const p2 = arr[1];
    const midX = (p1.x + p2.x) / 2;
    const midY = (p1.y + p2.y) / 2;
    const dist = Math.max(1, Math.hypot(p2.x - p1.x, p2.y - p1.y));
    const angle = Math.atan2(p2.y - p1.y, p2.x - p1.x) * (180 / Math.PI);
    return { midX, midY, dist, angle };
  }

  startTwoFingerGesture() {
    const m = this.getTwoPointerMetrics();
    const active = store.getActiveLayer();

    // In transform mode, 2 fingers directly scale, rotate, and move the active unlocked layer!
    if (store.tool === 'transform' && active && active.img && !active.locked) {
      this.interaction = {
        type: 'pinch-layer',
        layerId: active.id,
        startDist: m.dist,
        startAngle: m.angle,
        startMid: this.screenToCanvas(m.midX, m.midY),
        origX: active.transform.x,
        origY: active.transform.y,
        origScale: active.transform.scale,
        origRotation: active.transform.rotation,
      };
      return;
    }

    // In all other modes (Erase, Restore, Pan, Crop), 2 fingers pan & zoom the canvas viewport!
    const anchorCanvas = this.screenToCanvas(m.midX, m.midY);
    this.interaction = {
      type: 'pinch-viewport',
      startDist: m.dist,
      origZoom: this.view.zoom,
      anchorCanvas,
    };
  }

  updateTwoFingerViewport() {
    if (this.pointers.size < 2) return;
    const m = this.getTwoPointerMetrics();
    const it = this.interaction;
    const nextZoom = clamp(it.origZoom * (m.dist / it.startDist), 0.05, 8);
    this.view.zoom = nextZoom;
    this.view.panX = m.midX - it.anchorCanvas.x * nextZoom;
    this.view.panY = m.midY - it.anchorCanvas.y * nextZoom;
    store.emit('view-change', this.view);
    this.requestRender();
  }

  updateTwoFingerLayer() {
    if (this.pointers.size < 2) return;
    const m = this.getTwoPointerMetrics();
    const it = this.interaction;
    const layer = store.layers[it.layerId];
    if (!layer || layer.locked) return;

    const curMid = this.screenToCanvas(m.midX, m.midY);
    const scaleRatio = m.dist / it.startDist;
    const nextScale = clamp(it.origScale * scaleRatio, 0.03, 12);
    let nextRot = it.origRotation + (m.angle - it.startAngle);
    while (nextRot > 180) nextRot -= 360;
    while (nextRot < -180) nextRot += 360;

    layer.transform.scale = nextScale;
    layer.transform.rotation = nextRot;
    layer.transform.x = it.origX + (curMid.x - it.startMid.x);
    layer.transform.y = it.origY + (curMid.y - it.startMid.y);

    store.emit('state-light');
    this.requestRender();
  }

  // ---- Transform Mode (Move / Scale Handle / Rotate Handle) ----

  getTransformHandles(layer) {
    const cornersCanvas = getLayerCornersInCanvas(layer);
    const cornersScreen = cornersCanvas.map((c) => this.canvasToScreen(c.x, c.y));
    const topMidScreen = {
      x: (cornersScreen[0].x + cornersScreen[1].x) / 2,
      y: (cornersScreen[0].y + cornersScreen[1].y) / 2,
    };
    const centerScreen = this.canvasToScreen(layer.transform.x, layer.transform.y);
    // Outward normal along top edge
    const edgeDx = cornersScreen[1].x - cornersScreen[0].x;
    const edgeDy = cornersScreen[1].y - cornersScreen[0].y;
    const edgeLen = Math.max(1, Math.hypot(edgeDx, edgeDy));
    // Perpendicular pointing outward from top edge
    let nx = edgeDy / edgeLen;
    let ny = -edgeDx / edgeLen;
    // Verify outward from center
    if ((topMidScreen.x + nx - centerScreen.x) * (topMidScreen.x - centerScreen.x) +
        (topMidScreen.y + ny - centerScreen.y) * (topMidScreen.y - centerScreen.y) <
        Math.hypot(topMidScreen.x - centerScreen.x, topMidScreen.y - centerScreen.y) ** 2) {
      nx = -nx;
      ny = -ny;
    }

    const rotateScreen = {
      x: topMidScreen.x + nx * ROTATE_HANDLE_OFFSET,
      y: topMidScreen.y + ny * ROTATE_HANDLE_OFFSET,
    };

    return { cornersScreen, topMidScreen, rotateScreen, centerScreen };
  }

  beginTransformInteraction(pt) {
    if (!store.ensureEditable()) return;
    const layer = store.getActiveLayer();
    const handles = this.getTransformHandles(layer);

    // 1. Check Rotate handle
    if (Math.hypot(pt.x - handles.rotateScreen.x, pt.y - handles.rotateScreen.y) <= HANDLE_HIT_RADIUS) {
      const startAngle = Math.atan2(pt.y - handles.centerScreen.y, pt.x - handles.centerScreen.x) * (180 / Math.PI);
      this.interaction = {
        type: 'transform-rotate',
        layerId: layer.id,
        centerScreen: handles.centerScreen,
        startAngle,
        origRotation: layer.transform.rotation,
        changed: false,
      };
      return;
    }

    // 2. Check Corner Scale handles
    for (let i = 0; i < 4; i++) {
      const c = handles.cornersScreen[i];
      if (Math.hypot(pt.x - c.x, pt.y - c.y) <= HANDLE_HIT_RADIUS) {
        const startDist = Math.max(8, Math.hypot(pt.x - handles.centerScreen.x, pt.y - handles.centerScreen.y));
        this.interaction = {
          type: 'transform-scale',
          layerId: layer.id,
          centerScreen: handles.centerScreen,
          startDist,
          origScale: layer.transform.scale,
          changed: false,
        };
        return;
      }
    }

    // 3. Move active layer
    const startCanvas = this.screenToCanvas(pt.x, pt.y);
    this.interaction = {
      type: 'transform-move',
      layerId: layer.id,
      startCanvas,
      origX: layer.transform.x,
      origY: layer.transform.y,
      changed: false,
    };
  }

  updateTransformMove(pt) {
    const it = this.interaction;
    const layer = store.layers[it.layerId];
    if (!layer || layer.locked) return;

    const curCanvas = this.screenToCanvas(pt.x, pt.y);
    const rawX = it.origX + (curCanvas.x - it.startCanvas.x);
    const rawY = it.origY + (curCanvas.y - it.startCanvas.y);
    layer.transform.x = rawX;
    layer.transform.y = rawY;
    it.changed = true;

    if (store.snapEnabled) {
      const activeBounds = getLayerBoundsInCanvas(layer);
      const otherId = layer.id === 'layer1' ? 'layer2' : 'layer1';
      const otherLayer = store.layers[otherId];
      const otherBounds = (otherLayer && otherLayer.img && otherLayer.visible)
        ? getLayerBoundsInCanvas(otherLayer)
        : null;
      const threshold = 10 / this.view.zoom;
      const snap = computeSnap(activeBounds, store.canvasCrop, otherBounds, threshold);
      layer.transform.x += snap.dx;
      layer.transform.y += snap.dy;
      this.snapGuides = snap.guides;
    } else {
      this.snapGuides = { x: null, y: null };
    }

    store.emit('state-light');
    this.requestRender();
  }

  updateTransformScale(pt) {
    const it = this.interaction;
    const layer = store.layers[it.layerId];
    if (!layer || layer.locked) return;

    const curDist = Math.max(4, Math.hypot(pt.x - it.centerScreen.x, pt.y - it.centerScreen.y));
    layer.transform.scale = clamp(it.origScale * (curDist / it.startDist), 0.03, 12);
    it.changed = true;
    store.emit('state-light');
    this.requestRender();
  }

  updateTransformRotate(pt) {
    const it = this.interaction;
    const layer = store.layers[it.layerId];
    if (!layer || layer.locked) return;

    const curAngle = Math.atan2(pt.y - it.centerScreen.y, pt.x - it.centerScreen.x) * (180 / Math.PI);
    let nextRot = it.origRotation + (curAngle - it.startAngle);
    while (nextRot > 180) nextRot -= 360;
    while (nextRot < -180) nextRot += 360;

    // Gentle snap to cardinal angles (0, ±90, ±180) when snapEnabled
    if (store.snapEnabled) {
      for (const target of [-180, -90, 0, 90, 180]) {
        if (Math.abs(nextRot - target) < 3.5) {
          nextRot = target === 180 ? 180 : target;
          break;
        }
      }
    }

    layer.transform.rotation = nextRot;
    it.changed = true;
    store.emit('state-light');
    this.requestRender();
  }

  // ---- Layer Crop Mode (Non-Destructive in Original Image Coordinates) ----

  getRectHandles(rect, toScreenFn) {
    const { x, y, w, h } = rect;
    const defs = [
      { id: 'nw', px: x, py: y },
      { id: 'n', px: x + w / 2, py: y },
      { id: 'ne', px: x + w, py: y },
      { id: 'e', px: x + w, py: y + h / 2 },
      { id: 'se', px: x + w, py: y + h },
      { id: 's', px: x + w / 2, py: y + h },
      { id: 'sw', px: x, py: y + h },
      { id: 'w', px: x, py: y + h / 2 },
    ];
    return defs.map((d) => ({ id: d.id, ...toScreenFn(d.px, d.py) }));
  }

  beginLayerCropInteraction(pt) {
    if (!store.ensureEditable()) return;
    const layer = store.getActiveLayer();

    const handles = this.getRectHandles(layer.crop, (px, py) => {
      const c = imageToCanvas(layer, px, py);
      return this.canvasToScreen(c.x, c.y);
    });

    let mode = null;
    for (const h of handles) {
      if (Math.hypot(pt.x - h.x, pt.y - h.y) <= HANDLE_HIT_RADIUS) {
        mode = h.id;
        break;
      }
    }

    const startCanvas = this.screenToCanvas(pt.x, pt.y);
    const startImg = canvasToImage(layer, startCanvas.x, startCanvas.y);

    if (!mode) {
      const { x, y, w, h } = layer.crop;
      if (startImg.x >= x && startImg.x <= x + w && startImg.y >= y && startImg.y <= y + h) {
        mode = 'move';
      } else {
        return;
      }
    }

    this.interaction = {
      type: 'layer-crop',
      layerId: layer.id,
      handle: mode,
      startImg,
      origCrop: { ...layer.crop },
      changed: false,
    };
  }

  updateLayerCrop(pt) {
    const it = this.interaction;
    const layer = store.layers[it.layerId];
    if (!layer || layer.locked) return;

    const curCanvas = this.screenToCanvas(pt.x, pt.y);
    const curImg = canvasToImage(layer, curCanvas.x, curCanvas.y);
    const dx = curImg.x - it.startImg.x;
    const dy = curImg.y - it.startImg.y;

    const next = this.computeResizedRect(
      it.origCrop,
      it.handle,
      dx,
      dy,
      layer.naturalWidth,
      layer.naturalHeight,
      parseRatio(store.layerCropRatio),
      24
    );

    store.setLayerCrop(layer.id, next, false);
    it.changed = true;
  }

  // ---- Canvas Crop Mode (1:1 Design Space Final Frame Crop) ----

  beginCanvasCropInteraction(pt) {
    if (!store.canvasWidth || !store.canvasHeight) return;
    const handles = this.getRectHandles(store.canvasCrop, (x, y) => this.canvasToScreen(x, y));

    let mode = null;
    for (const h of handles) {
      if (Math.hypot(pt.x - h.x, pt.y - h.y) <= HANDLE_HIT_RADIUS) {
        mode = h.id;
        break;
      }
    }

    const startCanvas = this.screenToCanvas(pt.x, pt.y);
    if (!mode) {
      const { x, y, w, h } = store.canvasCrop;
      if (startCanvas.x >= x && startCanvas.x <= x + w && startCanvas.y >= y && startCanvas.y <= y + h) {
        mode = 'move';
      } else {
        return;
      }
    }

    this.interaction = {
      type: 'canvas-crop',
      handle: mode,
      startCanvas,
      origCrop: { ...store.canvasCrop },
      changed: false,
    };
  }

  updateCanvasCrop(pt) {
    const it = this.interaction;
    const curCanvas = this.screenToCanvas(pt.x, pt.y);
    const dx = curCanvas.x - it.startCanvas.x;
    const dy = curCanvas.y - it.startCanvas.y;

    const next = this.computeResizedRect(
      it.origCrop,
      it.handle,
      dx,
      dy,
      store.canvasWidth,
      store.canvasHeight,
      parseRatio(store.canvasCropRatio),
      32
    );

    store.setCanvasCrop(next, false);
    it.changed = true;
  }

  computeResizedRect(orig, handle, dx, dy, maxW, maxH, ratio, minSize) {
    let { x, y, w, h } = orig;

    if (handle === 'move') {
      return {
        x: clamp(x + dx, 0, maxW - w),
        y: clamp(y + dy, 0, maxH - h),
        w,
        h,
      };
    }

    let left = x;
    let top = y;
    let right = x + w;
    let bottom = y + h;

    if (handle.includes('w')) left = clamp(orig.x + dx, 0, right - minSize);
    if (handle.includes('e')) right = clamp(orig.x + orig.w + dx, left + minSize, maxW);
    if (handle.includes('n')) top = clamp(orig.y + dy, 0, bottom - minSize);
    if (handle.includes('s')) bottom = clamp(orig.y + orig.h + dy, top + minSize, maxH);

    w = right - left;
    h = bottom - top;

    if (ratio) {
      if (handle === 'n' || handle === 's') {
        const targetW = clamp(h * ratio, minSize, maxW);
        const cx = orig.x + orig.w / 2;
        left = clamp(cx - targetW / 2, 0, maxW - targetW);
        w = targetW;
        h = w / ratio;
        if (handle === 'n') top = bottom - h;
      } else if (handle === 'e' || handle === 'w') {
        const targetH = clamp(w / ratio, minSize, maxH);
        const cy = orig.y + orig.h / 2;
        top = clamp(cy - targetH / 2, 0, maxH - targetH);
        h = targetH;
        w = h * ratio;
        if (handle === 'w') left = right - w;
      } else {
        // Corner drag keeping opposite corner anchored
        const anchorX = handle.includes('w') ? right : left;
        const anchorY = handle.includes('n') ? bottom : top;
        const availW = handle.includes('w') ? anchorX : maxW - anchorX;
        const availH = handle.includes('n') ? anchorY : maxH - anchorY;

        let newW = w;
        let newH = newW / ratio;
        if (newH > h) {
          newH = h;
          newW = newH * ratio;
        }
        if (newW > availW) {
          newW = availW;
          newH = newW / ratio;
        }
        if (newH > availH) {
          newH = availH;
          newW = newH * ratio;
        }
        newW = Math.max(minSize, newW);
        newH = Math.max(minSize / ratio, newH);

        left = handle.includes('w') ? anchorX - newW : anchorX;
        top = handle.includes('n') ? anchorY - newH : anchorY;
        w = newW;
        h = newH;
      }
    }

    return {
      x: clamp(left, 0, maxW - minSize),
      y: clamp(top, 0, maxH - minSize),
      w: clamp(w, minSize, maxW),
      h: clamp(h, minSize, maxH),
    };
  }

  // ---- Erase & Restore Brush Mode ----

  getBrushPointInImage(layer, pt, pointerType) {
    const offsetY = (pointerType === 'touch' && store.brush.touchOffsetEnabled)
      ? store.brush.touchOffsetPx
      : 0;
    const canvasPt = this.screenToCanvas(pt.x, pt.y - offsetY);
    return {
      imgPt: canvasToImage(layer, canvasPt.x, canvasPt.y),
      sx: pt.x,
      sy: pt.y - offsetY,
    };
  }

  beginBrushInteraction(pt, pointerType) {
    if (!store.ensureEditable()) return;
    const layer = store.getActiveLayer();
    if (!layer.visible) {
      store.emit('toast', { type: 'warn', message: 'الطبقة النشطة مخفية حالياً — أظهرها للمسح عليها' });
      return;
    }

    const { imgPt, sx, sy } = this.getBrushPointInImage(layer, pt, pointerType);
    const mode = store.tool === 'restore' ? 'restore' : 'erase';
    maskManager.beginStroke(
      layer,
      mode,
      store.brush.size,
      store.brush.hardness,
      store.brush.opacity,
      imgPt
    );

    this.interaction = {
      type: 'brush',
      layerId: layer.id,
      mode,
    };

    this.hoverCursor = {
      sx,
      sy,
      touchSx: pt.x,
      touchSy: pt.y,
      pointerType,
      isDown: true,
    };
    this.requestRender();
  }

  updateBrushStroke(pt, pointerType) {
    const it = this.interaction;
    const layer = store.layers[it.layerId];
    if (!layer || layer.locked) return;

    const { imgPt } = this.getBrushPointInImage(layer, pt, pointerType);
    maskManager.appendPoint(layer, imgPt);
    this.requestRender();
  }

  // =========================================================================
  // Rendering Pipeline
  // =========================================================================

  requestRender() {
    this.needsRender = true;
    if (!this.rafId) {
      this.rafId = requestAnimationFrame(() => {
        this.rafId = null;
        if (this.needsRender) {
          this.needsRender = false;
          this.render();
        }
      });
    }
  }

  render() {
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.viewW, this.viewH);

    if (!store.hasAnyImage() || !store.canvasWidth || !store.canvasHeight) return;

    const isCanvasCropMode = store.tool === 'canvas-crop';
    const artboard = isCanvasCropMode
      ? { x: 0, y: 0, w: store.canvasWidth, h: store.canvasHeight }
      : store.canvasCrop;

    // 1. Draw artboard shadow & transparency checkerboard
    const abTopLeft = this.canvasToScreen(artboard.x, artboard.y);
    const abW = artboard.w * this.view.zoom;
    const abH = artboard.h * this.view.zoom;

    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.55)';
    ctx.shadowBlur = 28;
    ctx.shadowOffsetY = 8;
    ctx.fillStyle = '#181b20';
    ctx.fillRect(abTopLeft.x, abTopLeft.y, abW, abH);
    ctx.restore();

    ctx.save();
    ctx.beginPath();
    ctx.rect(abTopLeft.x, abTopLeft.y, abW, abH);
    ctx.clip();

    // Checkerboard pattern in screen space so squares stay crisp at any zoom
    if (this.checkerPattern) {
      ctx.fillStyle = this.checkerPattern;
      ctx.fillRect(abTopLeft.x, abTopLeft.y, abW, abH);
    }

    // 2. Transform into Design Space and render layers in z-order
    ctx.save();
    ctx.translate(this.view.panX, this.view.panY);
    ctx.scale(this.view.zoom, this.view.zoom);

    for (const layerId of store.layerOrder) {
      const layer = store.layers[layerId];
      if (!layer.img || !layer.visible || layer.opacity <= 0) continue;

      const isActiveLayerCrop = store.tool === 'layer-crop' && store.activeLayerId === layerId;
      this.drawLayer(ctx, layer, isActiveLayerCrop);
    }

    ctx.restore();
    ctx.restore(); // end artboard clip

    // Subtle crisp border around artboard
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,0.16)';
    ctx.lineWidth = 1;
    ctx.strokeRect(abTopLeft.x + 0.5, abTopLeft.y + 0.5, abW - 1, abH - 1);
    ctx.restore();

    // 3. Mode-specific interactive overlays
    if (store.tool === 'transform') {
      this.drawTransformOverlay(ctx);
      this.drawSnapGuides(ctx, artboard);
    } else if (store.tool === 'layer-crop') {
      this.drawLayerCropOverlay(ctx);
    } else if (store.tool === 'canvas-crop') {
      this.drawCanvasCropOverlay(ctx);
    } else if (store.tool === 'erase' || store.tool === 'restore') {
      this.drawBrushCursorOverlay(ctx);
    }
  }

  drawLayer(ctx, layer, showFullDimmedForCrop = false) {
    const { crop, transform, opacity, img } = layer;
    const masked = maskManager.getMaskedLayerBuffer(layer, store.compareMode);
    const source = masked ? masked.canvas : img;
    const sxMul = masked ? masked.scaleX : 1;
    const syMul = masked ? masked.scaleY : 1;

    ctx.save();
    ctx.globalAlpha = opacity;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    ctx.translate(transform.x, transform.y);
    ctx.rotate((transform.rotation * Math.PI) / 180);
    ctx.scale(
      (transform.flipX ? -1 : 1) * transform.scale,
      (transform.flipY ? -1 : 1) * transform.scale
    );

    const cropCx = crop.x + crop.w / 2;
    const cropCy = crop.y + crop.h / 2;

    if (showFullDimmedForCrop) {
      // Show full uncropped pixels dimly underneath to highlight non-destructive crop!
      ctx.save();
      ctx.globalAlpha = opacity * 0.28;
      ctx.drawImage(
        source,
        0,
        0,
        source.width,
        source.height,
        -cropCx,
        -cropCy,
        layer.naturalWidth,
        layer.naturalHeight
      );
      ctx.restore();
    }

    // Draw exact cropped region centered at (0,0)
    ctx.drawImage(
      source,
      crop.x * sxMul,
      crop.y * syMul,
      crop.w * sxMul,
      crop.h * syMul,
      -crop.w / 2,
      -crop.h / 2,
      crop.w,
      crop.h
    );

    ctx.restore();
  }

  drawTransformOverlay(ctx) {
    const layer = store.getActiveLayer();
    if (!layer || !layer.img || !layer.visible) return;

    const { cornersScreen, topMidScreen, rotateScreen } = this.getTransformHandles(layer);
    const locked = layer.locked;

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(cornersScreen[0].x, cornersScreen[0].y);
    for (let i = 1; i < 4; i++) ctx.lineTo(cornersScreen[i].x, cornersScreen[i].y);
    ctx.closePath();

    ctx.strokeStyle = locked ? '#ef5b5b' : '#e5a93b';
    ctx.lineWidth = 1.6;
    if (locked) ctx.setLineDash([6, 5]);
    ctx.stroke();
    ctx.setLineDash([]);

    if (!locked) {
      // Rotation stem & handle
      ctx.beginPath();
      ctx.moveTo(topMidScreen.x, topMidScreen.y);
      ctx.lineTo(rotateScreen.x, rotateScreen.y);
      ctx.strokeStyle = '#e5a93b';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(rotateScreen.x, rotateScreen.y, 7.5, 0, Math.PI * 2);
      ctx.fillStyle = '#171a1f';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#e5a93b';
      ctx.stroke();

      // Corner scale handles
      for (const c of cornersScreen) {
        ctx.beginPath();
        ctx.arc(c.x, c.y, 6.5, 0, Math.PI * 2);
        ctx.fillStyle = '#ffffff';
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = '#e5a93b';
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  drawSnapGuides(ctx, artboard) {
    const { x, y } = this.snapGuides;
    if (x === null && y === null) return;

    const tl = this.canvasToScreen(artboard.x, artboard.y);
    const br = this.canvasToScreen(artboard.x + artboard.w, artboard.y + artboard.h);

    ctx.save();
    ctx.strokeStyle = '#e5a93b';
    ctx.lineWidth = 1.25;
    ctx.setLineDash([5, 4]);

    if (x !== null) {
      const sx = this.canvasToScreen(x, 0).x;
      ctx.beginPath();
      ctx.moveTo(sx, Math.min(0, tl.y));
      ctx.lineTo(sx, Math.max(this.viewH, br.y));
      ctx.stroke();
    }
    if (y !== null) {
      const sy = this.canvasToScreen(0, y).y;
      ctx.beginPath();
      ctx.moveTo(Math.min(0, tl.x), sy);
      ctx.lineTo(Math.max(this.viewW, br.x), sy);
      ctx.stroke();
    }
    ctx.restore();
  }

  drawLayerCropOverlay(ctx) {
    const layer = store.getActiveLayer();
    if (!layer || !layer.img) return;

    const toScreen = (px, py) => {
      const c = imageToCanvas(layer, px, py);
      return this.canvasToScreen(c.x, c.y);
    };

    const { x, y, w, h } = layer.crop;
    const tl = toScreen(x, y);
    const tr = toScreen(x + w, y);
    const br = toScreen(x + w, y + h);
    const bl = toScreen(x, y + h);

    ctx.save();
    // Rule of thirds lines inside crop
    ctx.strokeStyle = 'rgba(255,255,255,0.28)';
    ctx.lineWidth = 1;
    for (const f of [1 / 3, 2 / 3]) {
      const p1 = toScreen(x + w * f, y);
      const p2 = toScreen(x + w * f, y + h);
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();

      const p3 = toScreen(x, y + h * f);
      const p4 = toScreen(x + w, y + h * f);
      ctx.beginPath();
      ctx.moveTo(p3.x, p3.y);
      ctx.lineTo(p4.x, p4.y);
      ctx.stroke();
    }

    // Crop outline
    ctx.beginPath();
    ctx.moveTo(tl.x, tl.y);
    ctx.lineTo(tr.x, tr.y);
    ctx.lineTo(br.x, br.y);
    ctx.lineTo(bl.x, bl.y);
    ctx.closePath();
    ctx.strokeStyle = layer.locked ? '#ef5b5b' : '#e5a93b';
    ctx.lineWidth = 2;
    ctx.stroke();

    // 8 Drag handles
    if (!layer.locked) {
      const handles = this.getRectHandles(layer.crop, toScreen);
      for (const hPt of handles) {
        ctx.beginPath();
        ctx.arc(hPt.x, hPt.y, 6.5, 0, Math.PI * 2);
        ctx.fillStyle = '#ffffff';
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = '#e5a93b';
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  drawCanvasCropOverlay(ctx) {
    const { x, y, w, h } = store.canvasCrop;
    const fullTL = this.canvasToScreen(0, 0);
    const fullBR = this.canvasToScreen(store.canvasWidth, store.canvasHeight);
    const cTL = this.canvasToScreen(x, y);
    const cW = w * this.view.zoom;
    const cH = h * this.view.zoom;

    ctx.save();
    // Darken cropped-out area of the full canvas
    ctx.fillStyle = 'rgba(8, 10, 14, 0.68)';
    ctx.beginPath();
    ctx.rect(fullTL.x, fullTL.y, fullBR.x - fullTL.x, fullBR.y - fullTL.y);
    ctx.rect(cTL.x, cTL.y, cW, cH);
    ctx.fill('evenodd');

    // Rule of thirds
    ctx.strokeStyle = 'rgba(255,255,255,0.28)';
    ctx.lineWidth = 1;
    for (const f of [1 / 3, 2 / 3]) {
      ctx.beginPath();
      ctx.moveTo(cTL.x + cW * f, cTL.y);
      ctx.lineTo(cTL.x + cW * f, cTL.y + cH);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(cTL.x, cTL.y + cH * f);
      ctx.lineTo(cTL.x + cW, cTL.y + cH * f);
      ctx.stroke();
    }

    // Crisp crop border
    ctx.strokeStyle = '#2ec27e';
    ctx.lineWidth = 2;
    ctx.strokeRect(cTL.x, cTL.y, cW, cH);

    // 8 handles
    const handles = this.getRectHandles(store.canvasCrop, (cx, cy) => this.canvasToScreen(cx, cy));
    for (const hPt of handles) {
      ctx.beginPath();
      ctx.arc(hPt.x, hPt.y, 6.5, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#2ec27e';
      ctx.stroke();
    }
    ctx.restore();
  }

  drawBrushCursorOverlay(ctx) {
    if (!this.hoverCursor) return;
    const layer = store.getActiveLayer();
    if (!layer || !layer.img) return;

    const { sx, sy, touchSx, touchSy, pointerType } = this.hoverCursor;
    const radiusScreen = Math.max(
      2,
      (store.brush.size / 2) * layer.transform.scale * this.view.zoom
    );
    const innerR = radiusScreen * store.brush.hardness;
    const isRestore = store.tool === 'restore';
    const ringColor = layer.locked ? '#ef5b5b' : isRestore ? '#2ec27e' : '#ff6b6b';

    ctx.save();
    // Touch offset tether indicator (mobile precision aid)
    if (pointerType === 'touch' && store.brush.touchOffsetEnabled) {
      ctx.beginPath();
      ctx.moveTo(touchSx, touchSy);
      ctx.lineTo(sx, sy);
      ctx.strokeStyle = 'rgba(255,255,255,0.45)';
      ctx.lineWidth = 1.25;
      ctx.setLineDash([3, 3]);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.beginPath();
      ctx.arc(touchSx, touchSy, 5, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255,255,255,0.6)';
      ctx.fill();
    }

    // Outer dark halo for high contrast on bright images
    ctx.beginPath();
    ctx.arc(sx, sy, radiusScreen, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(0,0,0,0.7)';
    ctx.lineWidth = 2.8;
    ctx.stroke();

    // Colored brush outer edge
    ctx.beginPath();
    ctx.arc(sx, sy, radiusScreen, 0, Math.PI * 2);
    ctx.strokeStyle = ringColor;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Inner hardness indicator ring
    if (innerR > 2 && innerR < radiusScreen - 2) {
      ctx.beginPath();
      ctx.arc(sx, sy, innerR, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255,255,255,0.5)';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Tiny center crosshair dot
    ctx.beginPath();
    ctx.arc(sx, sy, 1.8, 0, Math.PI * 2);
    ctx.fillStyle = ringColor;
    ctx.fill();

    ctx.restore();
  }
}
