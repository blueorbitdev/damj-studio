/**
 * Damj Studio — Core Math, Geometry, Snapping, and Formatting Utilities
 */

export function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(2)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

export function formatDims(w, h) {
  if (!w || !h) return '— × — px';
  return `${Math.round(w)} × ${Math.round(h)} px`;
}

export function parseRatio(ratioStr) {
  if (!ratioStr || ratioStr === 'free') return null;
  const [rw, rh] = ratioStr.split(':').map(Number);
  if (!rw || !rh) return null;
  return rw / rh;
}

/**
 * Forward transform: Original Image Pixel (px, py) -> Canvas Design Space (dx, dy)
 */
export function imageToCanvas(layer, px, py) {
  const { crop, transform } = layer;
  const cropCx = crop.x + crop.w / 2;
  const cropCy = crop.y + crop.h / 2;
  const lx = (px - cropCx) * (transform.flipX ? -1 : 1) * transform.scale;
  const ly = (py - cropCy) * (transform.flipY ? -1 : 1) * transform.scale;
  const rad = (transform.rotation * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return {
    x: transform.x + lx * cos - ly * sin,
    y: transform.y + lx * sin + ly * cos,
  };
}

/**
 * Inverse transform: Canvas Design Space (dx, dy) -> Original Image Pixel (px, py)
 */
export function canvasToImage(layer, dx, dy) {
  const { crop, transform } = layer;
  const rx = dx - transform.x;
  const ry = dy - transform.y;
  const rad = (-transform.rotation * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const fx = rx * cos - ry * sin;
  const fy = rx * sin + ry * cos;
  const sx = (transform.flipX ? -1 : 1) * transform.scale;
  const sy = (transform.flipY ? -1 : 1) * transform.scale;
  const lx = fx / sx;
  const ly = fy / sy;
  return {
    x: lx + crop.x + crop.w / 2,
    y: ly + crop.y + crop.h / 2,
  };
}

/**
 * Convert a delta in original image crop center into a delta in Canvas Design Space
 * so resizing a crop rectangle keeps the uncropped content visually stationary.
 */
export function cropCenterShiftToCanvasDelta(layer, dCropCx, dCropCy) {
  const { transform } = layer;
  const fx = dCropCx * (transform.flipX ? -1 : 1) * transform.scale;
  const fy = dCropCy * (transform.flipY ? -1 : 1) * transform.scale;
  const rad = (transform.rotation * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return {
    dx: fx * cos - fy * sin,
    dy: fx * sin + fy * cos,
  };
}

/**
 * Returns the 4 corners of the layer's current cropped bounds in Canvas Design Space
 * Order: [topLeft, topRight, bottomRight, bottomLeft]
 */
export function getLayerCornersInCanvas(layer) {
  const { x, y, w, h } = layer.crop;
  return [
    imageToCanvas(layer, x, y),
    imageToCanvas(layer, x + w, y),
    imageToCanvas(layer, x + w, y + h),
    imageToCanvas(layer, x, y + h),
  ];
}

/**
 * Axis-aligned bounding box of the layer in Canvas Design Space
 */
export function getLayerBoundsInCanvas(layer) {
  const corners = getLayerCornersInCanvas(layer);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const pt of corners) {
    if (pt.x < minX) minX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y > maxY) maxY = pt.y;
  }
  return {
    left: minX,
    top: minY,
    right: maxX,
    bottom: maxY,
    cx: (minX + maxX) / 2,
    cy: (minY + maxY) / 2,
    width: maxX - minX,
    height: maxY - minY,
  };
}

/**
 * Check if point (dx, dy) in Canvas Design Space lies inside a layer's cropped region
 */
export function hitTestLayer(layer, dx, dy) {
  if (!layer.img || !layer.visible) return false;
  const pt = canvasToImage(layer, dx, dy);
  const { x, y, w, h } = layer.crop;
  return pt.x >= x && pt.x <= x + w && pt.y >= y && pt.y <= y + h;
}

/**
 * Compute magnetic snapping adjustments (dx, dy) and visual guide lines
 * against the canvas center/edges and the other visible layer's center/edges.
 */
export function computeSnap(activeBounds, canvasCrop, otherBounds, threshold) {
  const targetXs = [
    canvasCrop.x,
    canvasCrop.x + canvasCrop.w / 2,
    canvasCrop.x + canvasCrop.w,
  ];
  const targetYs = [
    canvasCrop.y,
    canvasCrop.y + canvasCrop.h / 2,
    canvasCrop.y + canvasCrop.h,
  ];

  if (otherBounds) {
    targetXs.push(otherBounds.left, otherBounds.cx, otherBounds.right);
    targetYs.push(otherBounds.top, otherBounds.cy, otherBounds.bottom);
  }

  const sourceXs = [activeBounds.left, activeBounds.cx, activeBounds.right];
  const sourceYs = [activeBounds.top, activeBounds.cy, activeBounds.bottom];

  let bestDx = 0;
  let minAbsDx = threshold;
  let snapXLine = null;

  for (const sx of sourceXs) {
    for (const tx of targetXs) {
      const diff = tx - sx;
      if (Math.abs(diff) < minAbsDx) {
        minAbsDx = Math.abs(diff);
        bestDx = diff;
        snapXLine = tx;
      }
    }
  }

  let bestDy = 0;
  let minAbsDy = threshold;
  let snapYLine = null;

  for (const sy of sourceYs) {
    for (const ty of targetYs) {
      const diff = ty - sy;
      if (Math.abs(diff) < minAbsDy) {
        minAbsDy = Math.abs(diff);
        bestDy = diff;
        snapYLine = ty;
      }
    }
  }

  return {
    dx: bestDx,
    dy: bestDy,
    guides: {
      x: snapXLine,
      y: snapYLine,
    },
  };
}

/**
 * Fit a crop rectangle to a target aspect ratio centered inside bounds (0..maxW, 0..maxH)
 */
export function fitCropToRatio(currentCrop, maxW, maxH, ratio) {
  if (!ratio) return { ...currentCrop };
  const cx = currentCrop.x + currentCrop.w / 2;
  const cy = currentCrop.y + currentCrop.h / 2;

  let w = currentCrop.w;
  let h = w / ratio;
  if (h > currentCrop.h) {
    h = currentCrop.h;
    w = h * ratio;
  }
  if (w > maxW) {
    w = maxW;
    h = w / ratio;
  }
  if (h > maxH) {
    h = maxH;
    w = h * ratio;
  }

  w = Math.max(16, Math.min(maxW, w));
  h = Math.max(16, Math.min(maxH, h));

  const x = clamp(cx - w / 2, 0, maxW - w);
  const y = clamp(cy - h / 2, 0, maxH - h);
  return { x, y, w, h };
}

/**
 * Detect browser hardware canvas limits conservatively and accurately
 * so we can warn the user instead of silently downscaling.
 */
export function detectCanvasLimits() {
  const ua = navigator.userAgent || '';
  const isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isMobile = isIOS || /Android/i.test(ua);

  // Conservative browser specs (Safari iOS ~16.7M-67M px depending on device RAM; Chromium ~268M px & 16384 max side)
  const maxDimension = isIOS ? 8192 : isMobile ? 12288 : 16384;
  const maxArea = isIOS ? 16777216 * 2 : isMobile ? 67108864 : 268435456;

  return {
    maxDimension,
    maxArea,
    isIOS,
    isMobile,
  };
}
