/**
 * Damj Studio — UI Controller, Layers Panel, Tool Controls, Export Dialog & Shortcuts
 */

import { store } from './state.js';
import { drawBrushDab } from './brush-engine.js';
import {
  exportFullResolution,
  getExportDimensions,
  checkExportMemoryLimits,
} from './export-engine.js';
import { formatBytes, formatDims } from './utils.js';

const TOOL_TITLES = {
  transform: 'تحريك وتحويل الطبقة',
  'layer-crop': 'قص الطبقة (غير متلف)',
  erase: 'أداة المسح والاستعادة',
  restore: 'أداة المسح والاستعادة',
  pan: 'تحريك وتكبير اللوحة',
  'canvas-crop': 'قص الإطار النهائي (1:1)',
};

const TOOL_LABELS = {
  transform: 'تحريك وتحويل',
  'layer-crop': 'قص الطبقة',
  erase: 'مسح (Erase)',
  restore: 'استعادة (Restore)',
  pan: 'تحريك اللوحة',
  'canvas-crop': 'قص الإطار النهائي',
};

export function initUI(canvasEngine) {
  const $ = (id) => document.getElementById(id);

  // Core DOM refs
  const inputLayer1 = $('input-layer1');
  const inputLayer2 = $('input-layer2');
  const emptyState = $('empty-state');
  const stageHudTop = $('stage-hud-top');
  const stageZoomBar = $('stage-zoom-bar');
  const hudCanvasRes = $('hud-canvas-res');
  const hudActiveInfo = $('hud-active-info');
  const hudCompareBadge = $('hud-compare-badge');
  const missingLayerBanner = $('missing-layer-banner');
  const missingLayerText = $('missing-layer-text');
  const btnAddMissingLayer = $('btn-add-missing-layer');
  const toastContainer = $('toast-container');

  // Topbar controls
  const btnUndo = $('btn-undo');
  const btnRedo = $('btn-redo');
  const btnCompare = $('btn-compare');
  const btnSnap = $('btn-snap');
  const btnOpenExport = $('btn-open-export');

  // Zoom controls
  const btnZoomOut = $('btn-zoom-out');
  const btnZoomIn = $('btn-zoom-in');
  const btnZoomFit = $('btn-zoom-fit');
  const btnZoom100 = $('btn-zoom-100');

  // Inspector & Mobile sheet
  const inspectorPanel = $('inspector-panel');
  const btnMobileInspector = $('btn-mobile-inspector');
  const btnCloseInspector = $('btn-close-inspector');
  const sheetTabs = document.querySelectorAll('.sheet-tab');
  const panelTabSections = document.querySelectorAll('[data-panel-tab]');

  // Layers section
  const layersList = $('layers-list');
  const btnSwapLayers = $('btn-swap-layers');
  const baseResRow = $('base-res-row');
  const selectBaseRes = $('select-base-res');

  // Tool panes
  const toolButtons = document.querySelectorAll('.tool-btn[data-tool]');
  const toolPanelTitle = $('tool-panel-title');
  const toolLockPill = $('tool-lock-pill');
  const paneTransform = $('pane-transform');
  const paneLayerCrop = $('pane-layer-crop');
  const paneBrush = $('pane-brush');
  const panePan = $('pane-pan');
  const paneCanvasCrop = $('pane-canvas-crop');

  // Transform controls
  const rangeScale = $('range-scale');
  const valScale = $('val-scale');
  const rangeRotation = $('range-rotation');
  const valRotation = $('val-rotation');

  // Layer crop controls
  const valLayerCropDims = $('val-layer-crop-dims');
  const layerCropRatios = $('layer-crop-ratios');

  // Brush controls
  const brushTipCanvas = $('brush-tip-preview');
  const brushTipCtx = brushTipCanvas.getContext('2d');
  const valStrokeCount = $('val-stroke-count');
  const rangeBrushSize = $('range-brush-size');
  const valBrushSize = $('val-brush-size');
  const rangeBrushHardness = $('range-brush-hardness');
  const valBrushHardness = $('val-brush-hardness');
  const rangeBrushOpacity = $('range-brush-opacity');
  const valBrushOpacity = $('val-brush-opacity');
  const chkTouchOffset = $('chk-touch-offset');
  const groupTouchOffsetPx = $('group-touch-offset-px');
  const rangeTouchOffset = $('range-touch-offset');
  const valTouchOffset = $('val-touch-offset');
  const btnBrushErase = $('btn-brush-erase');
  const btnBrushRestore = $('btn-brush-restore');
  const btnCompareBrush = $('btn-compare-brush');
  const btnResetErase = $('btn-reset-erase');

  // Pan controls
  const rangeViewZoom = $('range-view-zoom');
  const valViewZoom = $('val-view-zoom');

  // Canvas crop controls
  const valCanvasCropDims = $('val-canvas-crop-dims');
  const canvasCropRatios = $('canvas-crop-ratios');

  // Export modal
  const exportModal = $('export-modal');
  const exportDimsText = $('export-dims-text');
  const exportMpText = $('export-mp-text');
  const exportLimitWarning = $('export-limit-warning');
  const exportLimitWarningMsg = $('export-limit-warning-msg');
  const exportFormatRadios = document.querySelectorAll('input[name="export-format"]');
  const exportJpgBgGroup = $('export-jpg-bg-group');
  const exportJpgBg = $('export-jpg-bg');
  const exportResultBox = $('export-result-box');
  const exportResultDims = $('export-result-dims');
  const exportResultSize = $('export-result-size');
  const btnRunExport = $('btn-run-export');
  const exportBtnLabel = $('export-btn-label');

  // =========================================================================
  // Toast Notifications
  // =========================================================================

  let lastToastMsg = '';
  let lastToastTime = 0;

  function showToast(message, type = 'info') {
    const now = Date.now();
    if (message === lastToastMsg && now - lastToastTime < 1400) return;
    lastToastMsg = message;
    lastToastTime = now;

    const el = document.createElement('div');
    el.className = `toast toast--${type}`;
    el.textContent = message;
    toastContainer.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.25s ease';
      setTimeout(() => el.remove(), 260);
    }, 2600);
  }

  // =========================================================================
  // Zero-Downscale File Upload (Click & Drag-Drop)
  // =========================================================================

  async function handleFileSelect(layerId, file) {
    if (!file) return;
    try {
      await store.loadLayerImage(layerId, file);
      const l = store.layers[layerId];
      showToast(
        `تم تحميل ${l.name} بدقتها الأصلية (${l.naturalWidth} × ${l.naturalHeight})`,
        'success'
      );
    } catch (err) {
      showToast(err.message || 'تعذر تحميل الصورة', 'error');
    }
  }

  inputLayer1.addEventListener('change', (e) => {
    handleFileSelect('layer1', e.target.files && e.target.files[0]);
    inputLayer1.value = '';
  });

  inputLayer2.addEventListener('change', (e) => {
    handleFileSelect('layer2', e.target.files && e.target.files[0]);
    inputLayer2.value = '';
  });

  function wireDropzone(el, layerId) {
    el.addEventListener('dragover', (e) => {
      e.preventDefault();
      el.classList.add('is-dragover');
    });
    el.addEventListener('dragleave', () => el.classList.remove('is-dragover'));
    el.addEventListener('drop', (e) => {
      e.preventDefault();
      el.classList.remove('is-dragover');
      const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (file) handleFileSelect(layerId, file);
    });
  }

  wireDropzone($('dropzone-layer1'), 'layer1');
  wireDropzone($('dropzone-layer2'), 'layer2');

  btnAddMissingLayer.addEventListener('click', () => {
    if (!store.layers.layer1.img) inputLayer1.click();
    else inputLayer2.click();
  });

  // =========================================================================
  // Mobile Inspector Drawer & Tabs
  // =========================================================================

  function setMobileTab(tabName) {
    sheetTabs.forEach((t) => {
      const active = t.dataset.tab === tabName;
      t.classList.toggle('is-active', active);
      t.setAttribute('aria-selected', String(active));
    });
    panelTabSections.forEach((sec) => {
      sec.classList.toggle('is-tab-visible', sec.dataset.panelTab === tabName);
    });
  }
  setMobileTab('layers');

  sheetTabs.forEach((tab) => {
    tab.addEventListener('click', () => setMobileTab(tab.dataset.tab));
  });

  btnMobileInspector.addEventListener('click', () => {
    const opening = !inspectorPanel.classList.contains('is-open');
    inspectorPanel.classList.toggle('is-open', opening);
    if (opening) setMobileTab('layers');
  });

  btnCloseInspector.addEventListener('click', () => {
    inspectorPanel.classList.remove('is-open');
  });

  // =========================================================================
  // Tool Rail & Topbar Controls
  // =========================================================================

  toolButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextTool = btn.dataset.tool;
      store.setTool(nextTool);
      canvasEngine.updateCursorStyle();
      if (nextTool === 'canvas-crop') {
        canvasEngine.fitToViewport();
      }
      // On mobile, tapping the already-active tool opens its settings tab for quick access
      if (window.innerWidth <= 900 && (nextTool === 'erase' || nextTool === 'restore' || nextTool === 'layer-crop' || nextTool === 'canvas-crop')) {
        setMobileTab('tool');
        inspectorPanel.classList.add('is-open');
      }
    });
  });

  btnUndo.addEventListener('click', () => store.undo());
  btnRedo.addEventListener('click', () => store.redo());
  btnSnap.addEventListener('click', () => {
    store.toggleSnap();
    showToast(store.snapEnabled ? 'تم تفعيل المغناطيسية للمحاذاة' : 'تم إلغاء المغناطيسية', 'info');
  });

  // Press-and-hold Compare (Before / After)
  function wireCompareHold(el) {
    const startHold = (e) => {
      e.preventDefault();
      el.classList.add('is-holding');
      store.setCompareMode(true);
    };
    const endHold = () => {
      el.classList.remove('is-holding');
      store.setCompareMode(false);
    };
    el.addEventListener('pointerdown', startHold);
    window.addEventListener('pointerup', endHold);
    window.addEventListener('pointercancel', endHold);
    el.addEventListener('pointerleave', () => {
      if (store.compareMode) endHold();
    });
  }
  wireCompareHold(btnCompare);
  wireCompareHold(btnCompareBrush);

  // Zoom Controls
  btnZoomIn.addEventListener('click', () => canvasEngine.setZoom(canvasEngine.view.zoom * 1.25));
  btnZoomOut.addEventListener('click', () => canvasEngine.setZoom(canvasEngine.view.zoom / 1.25));
  btnZoomFit.addEventListener('click', () => canvasEngine.fitToViewport());
  btnZoom100.addEventListener('click', () => canvasEngine.setZoom(1));

  // =========================================================================
  // Layers Panel Rendering (Zero toDataURL — uses direct <canvas> thumbnails)
  // =========================================================================

  btnSwapLayers.addEventListener('click', () => store.swapLayerOrder());
  selectBaseRes.addEventListener('change', (e) => store.setBaseResMode(e.target.value));

  function drawLayerThumbnail(canvas, layer) {
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!layer.img) return;
    const scale = Math.max(canvas.width / layer.naturalWidth, canvas.height / layer.naturalHeight);
    const dw = layer.naturalWidth * scale;
    const dh = layer.naturalHeight * scale;
    const dx = (canvas.width - dw) / 2;
    const dy = (canvas.height - dh) / 2;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(layer.img, dx, dy, dw, dh);
  }

  function renderLayersPanel() {
    // Display top layer first (reverse of bottom->top draw order)
    const visualOrder = [...store.layerOrder].reverse();
    layersList.innerHTML = '';

    visualOrder.forEach((layerId, idx) => {
      const layer = store.layers[layerId];
      const isTop = idx === 0;
      const isActive = store.activeLayerId === layerId;

      const card = document.createElement('div');
      card.className = `layer-card${isActive ? ' is-active' : ''}${layer.locked ? ' is-locked' : ''}`;
      card.dataset.layerId = layerId;

      // Top row
      const topRow = document.createElement('div');
      topRow.className = 'layer-card-top';

      // Thumbnail
      const thumbBox = document.createElement('div');
      thumbBox.className = 'layer-thumb';
      if (layer.img) {
        const thumbCanvas = document.createElement('canvas');
        thumbCanvas.width = 92;
        thumbCanvas.height = 92;
        drawLayerThumbnail(thumbCanvas, layer);
        thumbBox.appendChild(thumbCanvas);
      } else {
        thumbBox.innerHTML = '<span class="layer-thumb-empty">+</span>';
      }

      // Layer info
      const info = document.createElement('div');
      info.className = 'layer-info';
      const metaText = layer.img
        ? `${layer.naturalWidth} × ${layer.naturalHeight} px · ${formatBytes(layer.fileSize)}`
        : 'لم يتم رفع صورة بعد';
      info.innerHTML = `
        <div class="layer-name-row">
          <span class="layer-name">${layer.name}</span>
          <span class="layer-order-tag">${isTop ? 'أعلى' : 'أسفل'}</span>
        </div>
        <div class="layer-meta" dir="ltr">${metaText}</div>
      `;

      // Lock & Visibility buttons
      const actions = document.createElement('div');
      actions.className = 'layer-actions';

      const btnLock = document.createElement('button');
      btnLock.type = 'button';
      btnLock.id = `btn-lock-${layerId}`;
      btnLock.className = `layer-icon-btn${layer.locked ? ' is-locked' : ''}`;
      btnLock.title = layer.locked ? 'فتح قفل الطبقة' : 'قفل الطبقة (منع أي تعديل)';
      btnLock.setAttribute('aria-label', btnLock.title);
      btnLock.innerHTML = layer.locked
        ? '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>'
        : '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/></svg>';
      btnLock.addEventListener('click', (e) => {
        e.stopPropagation();
        store.toggleLayerLock(layerId);
      });

      const btnVis = document.createElement('button');
      btnVis.type = 'button';
      btnVis.id = `btn-vis-${layerId}`;
      btnVis.className = `layer-icon-btn${!layer.visible ? ' is-hidden' : ''}`;
      btnVis.title = layer.visible ? 'إخفاء الطبقة' : 'إظهار الطبقة';
      btnVis.setAttribute('aria-label', btnVis.title);
      btnVis.innerHTML = layer.visible
        ? '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>'
        : '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" y1="2" x2="22" y2="22"/></svg>';
      btnVis.addEventListener('click', (e) => {
        e.stopPropagation();
        store.toggleLayerVisibility(layerId);
      });

      actions.appendChild(btnLock);
      actions.appendChild(btnVis);

      topRow.appendChild(thumbBox);
      topRow.appendChild(info);
      topRow.appendChild(actions);

      // Bottom row (Opacity slider + Upload/Replace)
      const bottomRow = document.createElement('div');
      bottomRow.className = 'layer-card-bottom';

      const opLabel = document.createElement('span');
      opLabel.className = 'layer-opacity-label';
      opLabel.textContent = 'الشفافية';

      const opSlider = document.createElement('input');
      opSlider.type = 'range';
      opSlider.id = `opacity-${layerId}`;
      opSlider.className = 'layer-opacity-slider';
      opSlider.min = '0';
      opSlider.max = '100';
      opSlider.value = String(Math.round(layer.opacity * 100));
      opSlider.addEventListener('click', (e) => e.stopPropagation());
      opSlider.addEventListener('input', (e) => {
        const pct = Number(e.target.value);
        opVal.textContent = `${pct}%`;
        store.setLayerOpacity(layerId, pct / 100, false);
      });
      opSlider.addEventListener('change', (e) => {
        store.setLayerOpacity(layerId, Number(e.target.value) / 100, true);
      });

      const opVal = document.createElement('span');
      opVal.className = 'mono-val';
      opVal.dir = 'ltr';
      opVal.textContent = `${Math.round(layer.opacity * 100)}%`;

      const uploadBtn = document.createElement('button');
      uploadBtn.type = 'button';
      uploadBtn.id = `btn-upload-${layerId}`;
      uploadBtn.className = 'layer-upload-btn';
      uploadBtn.textContent = layer.img ? 'استبدال' : 'رفع صورة';
      uploadBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        (layerId === 'layer1' ? inputLayer1 : inputLayer2).click();
      });

      bottomRow.appendChild(opLabel);
      bottomRow.appendChild(opSlider);
      bottomRow.appendChild(opVal);
      bottomRow.appendChild(uploadBtn);

      card.appendChild(topRow);
      card.appendChild(bottomRow);

      card.addEventListener('click', () => {
        store.setActiveLayer(layerId);
      });

      layersList.appendChild(card);
    });

    baseResRow.hidden = !store.hasBothImages();
    selectBaseRes.value = store.baseResMode;
  }

  // =========================================================================
  // Transform Controls
  // =========================================================================

  rangeScale.addEventListener('input', (e) => {
    if (!store.ensureEditable()) {
      syncToolValues();
      return;
    }
    const pct = Number(e.target.value);
    valScale.textContent = `${pct}%`;
    store.updateLayerTransform(store.activeLayerId, { scale: pct / 100 }, false);
  });
  rangeScale.addEventListener('change', (e) => {
    const l = store.getActiveLayer();
    if (l && l.img && !l.locked) {
      store.updateLayerTransform(store.activeLayerId, { scale: Number(e.target.value) / 100 }, true);
    }
  });

  rangeRotation.addEventListener('input', (e) => {
    if (!store.ensureEditable()) {
      syncToolValues();
      return;
    }
    const deg = Number(e.target.value);
    valRotation.textContent = `${deg}°`;
    store.updateLayerTransform(store.activeLayerId, { rotation: deg }, false);
  });
  rangeRotation.addEventListener('change', (e) => {
    const l = store.getActiveLayer();
    if (l && l.img && !l.locked) {
      store.updateLayerTransform(store.activeLayerId, { rotation: Number(e.target.value) }, true);
    }
  });

  $('btn-rot-m90').addEventListener('click', () => {
    if (!store.ensureEditable()) return;
    const l = store.getActiveLayer();
    let deg = l.transform.rotation - 90;
    if (deg < -180) deg += 360;
    store.updateLayerTransform(l.id, { rotation: deg }, true);
  });
  $('btn-rot-0').addEventListener('click', () => {
    if (!store.ensureEditable()) return;
    store.updateLayerTransform(store.activeLayerId, { rotation: 0 }, true);
  });
  $('btn-rot-p90').addEventListener('click', () => {
    if (!store.ensureEditable()) return;
    const l = store.getActiveLayer();
    let deg = l.transform.rotation + 90;
    if (deg > 180) deg -= 360;
    store.updateLayerTransform(l.id, { rotation: deg }, true);
  });
  $('btn-center-layer').addEventListener('click', () => store.centerLayer(store.activeLayerId));
  $('btn-flip-x').addEventListener('click', () => store.flipLayer(store.activeLayerId, 'x'));
  $('btn-flip-y').addEventListener('click', () => store.flipLayer(store.activeLayerId, 'y'));
  $('btn-fit-layer').addEventListener('click', () => store.fitLayerToCanvas(store.activeLayerId, true));
  $('btn-original-scale').addEventListener('click', () => store.setLayerOriginalScale(store.activeLayerId));
  $('btn-reset-transform').addEventListener('click', () => store.resetLayerTransform(store.activeLayerId));

  document.querySelectorAll('[data-nudge]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const [dx, dy] = btn.dataset.nudge.split(',').map(Number);
      store.nudgeLayer(store.activeLayerId, dx, dy);
    });
  });

  // =========================================================================
  // Layer Crop & Canvas Crop Controls
  // =========================================================================

  layerCropRatios.querySelectorAll('[data-ratio]').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.applyLayerCropRatio(store.activeLayerId, btn.dataset.ratio);
    });
  });

  $('btn-reset-layer-crop').addEventListener('click', () => {
    store.resetLayerCrop(store.activeLayerId);
  });
  $('btn-done-layer-crop').addEventListener('click', () => {
    store.setTool('transform');
    canvasEngine.updateCursorStyle();
  });

  canvasCropRatios.querySelectorAll('[data-ratio]').forEach((btn) => {
    btn.addEventListener('click', () => {
      store.applyCanvasCropRatio(btn.dataset.ratio);
    });
  });

  $('btn-reset-canvas-crop').addEventListener('click', () => {
    store.resetCanvasCrop();
  });
  $('btn-done-canvas-crop').addEventListener('click', () => {
    store.setTool('transform');
    canvasEngine.updateCursorStyle();
    canvasEngine.fitToViewport();
  });

  // =========================================================================
  // Brush Controls & Feathered Tip Preview
  // =========================================================================

  function renderBrushTipPreview() {
    const w = brushTipCanvas.width;
    const h = brushTipCanvas.height;
    brushTipCtx.clearRect(0, 0, w, h);

    // Subtle dark checkerboard inside brush preview
    const sq = 8;
    for (let y = 0; y < h; y += sq) {
      for (let x = 0; x < w; x += sq) {
        brushTipCtx.fillStyle = ((x / sq + y / sq) % 2 === 0) ? '#1c2026' : '#252a32';
        brushTipCtx.fillRect(x, y, sq, sq);
      }
    }

    const r = Math.max(6, Math.min(28, 6 + (store.brush.size / 600) * 22));
    brushTipCtx.save();
    brushTipCtx.globalAlpha = store.brush.opacity;
    drawBrushDab(brushTipCtx, w / 2, h / 2, r, store.brush.hardness);
    brushTipCtx.restore();

    // Subtle colored ring matching Erase vs Restore
    brushTipCtx.beginPath();
    brushTipCtx.arc(w / 2, h / 2, r, 0, Math.PI * 2);
    brushTipCtx.strokeStyle = store.tool === 'restore' ? '#2ec27e' : '#ef5b5b';
    brushTipCtx.lineWidth = 1.4;
    brushTipCtx.stroke();
  }

  btnBrushErase.addEventListener('click', () => {
    store.setTool('erase');
    canvasEngine.updateCursorStyle();
  });
  btnBrushRestore.addEventListener('click', () => {
    store.setTool('restore');
    canvasEngine.updateCursorStyle();
  });

  rangeBrushSize.addEventListener('input', (e) => {
    store.brush.size = Number(e.target.value);
    valBrushSize.textContent = `${store.brush.size} px`;
    renderBrushTipPreview();
    canvasEngine.requestRender();
  });

  rangeBrushHardness.addEventListener('input', (e) => {
    const pct = Number(e.target.value);
    store.brush.hardness = pct / 100;
    valBrushHardness.textContent = `${pct}%`;
    renderBrushTipPreview();
    canvasEngine.requestRender();
  });

  rangeBrushOpacity.addEventListener('input', (e) => {
    const pct = Number(e.target.value);
    store.brush.opacity = pct / 100;
    valBrushOpacity.textContent = `${pct}%`;
    renderBrushTipPreview();
  });

  chkTouchOffset.addEventListener('change', (e) => {
    store.brush.touchOffsetEnabled = e.target.checked;
    groupTouchOffsetPx.hidden = !e.target.checked;
  });

  rangeTouchOffset.addEventListener('input', (e) => {
    store.brush.touchOffsetPx = Number(e.target.value);
    valTouchOffset.textContent = `${store.brush.touchOffsetPx} px`;
  });

  btnResetErase.addEventListener('click', () => {
    store.resetLayerErase(store.activeLayerId);
  });

  // =========================================================================
  // Pan & Zoom Panel Controls
  // =========================================================================

  rangeViewZoom.addEventListener('input', (e) => {
    const pct = Number(e.target.value);
    valViewZoom.textContent = `${pct}%`;
    canvasEngine.setZoom(pct / 100);
  });
  $('btn-pan-fit').addEventListener('click', () => canvasEngine.fitToViewport());
  $('btn-pan-100').addEventListener('click', () => canvasEngine.setZoom(1));
  $('btn-pan-200').addEventListener('click', () => canvasEngine.setZoom(2));
  $('btn-pan-400').addEventListener('click', () => canvasEngine.setZoom(4));

  // =========================================================================
  // Export Modal & Lossless Full-Resolution Export
  // =========================================================================

  function getSelectedExportFormat() {
    for (const r of exportFormatRadios) {
      if (r.checked) return r.value;
    }
    return 'image/png';
  }

  function updateExportModalSummary() {
    const { width, height, megapixels } = getExportDimensions();
    exportDimsText.textContent = formatDims(width, height);
    exportMpText.textContent = `${megapixels.toFixed(2)} MP`;

    const check = checkExportMemoryLimits(width, height);
    if (!check.ok) {
      exportLimitWarning.hidden = false;
      exportLimitWarningMsg.textContent = check.reason;
      btnRunExport.disabled = true;
    } else if (check.warning) {
      exportLimitWarning.hidden = false;
      exportLimitWarningMsg.textContent = check.warning;
      btnRunExport.disabled = false;
    } else {
      exportLimitWarning.hidden = true;
      btnRunExport.disabled = false;
    }

    const fmt = getSelectedExportFormat();
    exportJpgBgGroup.hidden = fmt !== 'image/jpeg';
    document.querySelectorAll('.format-card').forEach((card) => {
      const radio = card.querySelector('input[type="radio"]');
      card.classList.toggle('is-selected', Boolean(radio && radio.checked));
    });
  }

  exportFormatRadios.forEach((r) => {
    r.addEventListener('change', () => {
      exportResultBox.hidden = true;
      updateExportModalSummary();
    });
  });

  exportJpgBgGroup.querySelectorAll('[data-bg]').forEach((btn) => {
    btn.addEventListener('click', () => {
      exportJpgBg.value = btn.dataset.bg;
    });
  });

  btnOpenExport.addEventListener('click', () => {
    if (!store.hasAnyImage()) return;
    exportResultBox.hidden = true;
    updateExportModalSummary();
    exportModal.hidden = false;
  });

  const closeExportModal = () => {
    exportModal.hidden = true;
  };
  $('btn-close-export').addEventListener('click', closeExportModal);
  $('btn-cancel-export').addEventListener('click', closeExportModal);
  exportModal.addEventListener('click', (e) => {
    if (e.target === exportModal) closeExportModal();
  });

  btnRunExport.addEventListener('click', async () => {
    const mimeType = getSelectedExportFormat();
    btnRunExport.disabled = true;
    exportBtnLabel.textContent = 'جارٍ التصدير بدقة 1:1...';
    exportResultBox.hidden = true;

    try {
      // Allow UI button label to paint before heavy full-res canvas work
      await new Promise((r) => requestAnimationFrame(r));
      const res = await exportFullResolution({
        mimeType,
        jpgBackground: exportJpgBg.value,
      });

      exportResultDims.textContent = `${res.width} × ${res.height} px`;
      exportResultSize.textContent = formatBytes(res.size);
      exportResultBox.hidden = false;
      const locNote = res.savedLocation ? ` في ${res.savedLocation}` : '';
      showToast(`تم حفظ الصورة${locNote} (${res.width} × ${res.height} px — ${formatBytes(res.size)})`, 'success');
    } catch (err) {
      exportLimitWarning.hidden = false;
      exportLimitWarningMsg.textContent = err.message || 'تعذر تصدير الصورة.';
      showToast(err.message || 'فشل التصدير', 'error');
    } finally {
      exportBtnLabel.textContent = 'حفظ وتنزيل الصورة';
      updateExportModalSummary();
    }
  });

  // =========================================================================
  // Keyboard Shortcuts (Desktop)
  // =========================================================================

  window.addEventListener('keydown', (e) => {
    if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT')) {
      return;
    }

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) store.redo();
      else store.undo();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      store.redo();
      return;
    }

    const k = e.key.toLowerCase();
    if (k === 'v') { store.setTool('transform'); canvasEngine.updateCursorStyle(); }
    else if (k === 'c') { store.setTool('layer-crop'); canvasEngine.updateCursorStyle(); }
    else if (k === 'e') { store.setTool('erase'); canvasEngine.updateCursorStyle(); }
    else if (k === 'r') { store.setTool('restore'); canvasEngine.updateCursorStyle(); }
    else if (k === 'h') { store.setTool('pan'); canvasEngine.updateCursorStyle(); }
    else if (k === '[') {
      store.brush.size = Math.max(4, store.brush.size - 10);
      syncToolValues();
      canvasEngine.requestRender();
    } else if (k === ']') {
      store.brush.size = Math.min(600, store.brush.size + 10);
      syncToolValues();
      canvasEngine.requestRender();
    }
  });

  // =========================================================================
  // Reactive UI Sync
  // =========================================================================

  function syncToolValues() {
    const active = store.getActiveLayer();

    // Update HUD
    const hasAny = store.hasAnyImage();
    emptyState.hidden = hasAny;
    stageHudTop.hidden = !hasAny;
    stageZoomBar.hidden = !hasAny;
    btnOpenExport.disabled = !hasAny;

    if (hasAny) {
      const { width, height } = getExportDimensions();
      hudCanvasRes.textContent = formatDims(width, height);
      const lockMark = (active && active.locked) ? ' 🔒 مقفلة' : '';
      hudActiveInfo.textContent = `${(active && active.name) || ''} · ${TOOL_LABELS[store.tool] || ''}${lockMark}`;
    }

    // Show gentle prompt banner if only 1 of 2 images uploaded
    if (hasAny && !store.hasBothImages()) {
      const missingName = !store.layers.layer1.img ? 'الصورة الأولى (الطبقة ١)' : 'الصورة الثانية (الطبقة ٢)';
      missingLayerText.textContent = `أضف ${missingName} لإكمال الدمج`;
      btnAddMissingLayer.textContent = `رفع ${missingName}`;
      missingLayerBanner.hidden = false;
    } else {
      missingLayerBanner.hidden = true;
    }

    // Active tool button highlights
    toolButtons.forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.tool === store.tool);
    });

    // Snap button state
    btnSnap.classList.toggle('is-active', store.snapEnabled);
    btnSnap.setAttribute('aria-pressed', String(store.snapEnabled));

    // History buttons
    btnUndo.disabled = !store.canUndo();
    btnRedo.disabled = !store.canRedo();

    // Tool panel title & lock indicator
    toolPanelTitle.textContent = TOOL_TITLES[store.tool] || '';
    toolLockPill.hidden = !(active && active.locked && store.tool !== 'pan' && store.tool !== 'canvas-crop');

    // Toggle contextual panes
    paneTransform.hidden = store.tool !== 'transform';
    paneLayerCrop.hidden = store.tool !== 'layer-crop';
    paneBrush.hidden = store.tool !== 'erase' && store.tool !== 'restore';
    panePan.hidden = store.tool !== 'pan';
    paneCanvasCrop.hidden = store.tool !== 'canvas-crop';

    // Sync transform sliders
    if (active && active.img) {
      const scalePct = Math.round(active.transform.scale * 100);
      rangeScale.value = String(Math.min(400, Math.max(5, scalePct)));
      valScale.textContent = `${scalePct}%`;

      const rot = Math.round(active.transform.rotation * 10) / 10;
      rangeRotation.value = String(rot);
      valRotation.textContent = `${rot}°`;

      valLayerCropDims.textContent = formatDims(active.crop.w, active.crop.h);
      valStrokeCount.textContent = String(active.strokes.length);
    } else {
      valLayerCropDims.textContent = '— × — px';
      valStrokeCount.textContent = '0';
    }

    // Crop ratio chips
    layerCropRatios.querySelectorAll('[data-ratio]').forEach((b) => {
      b.classList.toggle('is-active', b.dataset.ratio === store.layerCropRatio);
    });
    canvasCropRatios.querySelectorAll('[data-ratio]').forEach((b) => {
      b.classList.toggle('is-active', b.dataset.ratio === store.canvasCropRatio);
    });
    valCanvasCropDims.textContent = formatDims(store.canvasCrop.w, store.canvasCrop.h);

    // Brush controls
    btnBrushErase.classList.toggle('is-active', store.tool !== 'restore');
    btnBrushRestore.classList.toggle('is-active', store.tool === 'restore');
    rangeBrushSize.value = String(store.brush.size);
    valBrushSize.textContent = `${store.brush.size} px`;
    const hardPct = Math.round(store.brush.hardness * 100);
    rangeBrushHardness.value = String(hardPct);
    valBrushHardness.textContent = `${hardPct}%`;
    const opPct = Math.round(store.brush.opacity * 100);
    rangeBrushOpacity.value = String(opPct);
    valBrushOpacity.textContent = `${opPct}%`;
    chkTouchOffset.checked = store.brush.touchOffsetEnabled;
    groupTouchOffsetPx.hidden = !store.brush.touchOffsetEnabled;
    rangeTouchOffset.value = String(store.brush.touchOffsetPx);
    valTouchOffset.textContent = `${store.brush.touchOffsetPx} px`;
    renderBrushTipPreview();
  }

  function syncZoomReadout(view) {
    const pct = Math.round(view.zoom * 100);
    btnZoomFit.textContent = `${pct}%`;
    rangeViewZoom.value = String(Math.min(800, Math.max(10, pct)));
    valViewZoom.textContent = `${pct}%`;
  }

  store.subscribe((event, payload) => {
    if (event === 'state') {
      renderLayersPanel();
      syncToolValues();
    } else if (event === 'state-light' || event === 'history') {
      syncToolValues();
    } else if (event === 'view-change' && payload) {
      syncZoomReadout(payload);
    } else if (event === 'compare-change') {
      hudCompareBadge.hidden = !payload;
    } else if (event === 'toast' && payload) {
      showToast(payload.message, payload.type || 'info');
    }
  });

  // Initial paint
  renderLayersPanel();
  syncToolValues();
  canvasEngine.updateCursorStyle();
}
