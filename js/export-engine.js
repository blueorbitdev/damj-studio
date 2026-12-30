/**
 * Damj Studio — Lossless Full-Resolution Export Engine
 *
 * Guarantees:
 * - Zero downscaling: exports strictly at 1:1 original resolution (canvasCrop.w × canvasCrop.h).
 * - Uses OffscreenCanvas (with HTMLCanvasElement fallback) and convertToBlob / canvas.toBlob ONLY.
 * - Strictly NEVER calls toDataURL.
 * - Replays erase/restore brush stroke history at full 1:1 original image dimensions.
 * - Detects browser canvas dimension & memory limits and warns explicitly instead of downscaling.
 */

import { store } from './state.js';
import { renderFullResLayerMask } from './brush-engine.js';
import { detectCanvasLimits } from './utils.js';

export function getExportDimensions() {
  if (!store.hasAnyImage() || !store.canvasWidth || !store.canvasHeight) {
    return { width: 0, height: 0, megapixels: 0 };
  }
  const width = Math.max(1, Math.round(store.canvasCrop.w));
  const height = Math.max(1, Math.round(store.canvasCrop.h));
  const megapixels = (width * height) / 1_000_000;
  return { width, height, megapixels };
}

export function checkExportMemoryLimits(width, height) {
  const limits = detectCanvasLimits();
  const area = width * height;
  const maxLayerSide = Math.max(
    store.layers.layer1.naturalWidth || 0,
    store.layers.layer1.naturalHeight || 0,
    store.layers.layer2.naturalWidth || 0,
    store.layers.layer2.naturalHeight || 0
  );

  if (width > limits.maxDimension || height > limits.maxDimension) {
    return {
      ok: false,
      reason: `الأبعاد النهائية (${width} × ${height} بكسل) تتجاوز الحد الأقصى للبعد الواحد في متصفح هذا الجهاز (${limits.maxDimension} بكسل). لن يتم تصغير الصورة تلقائياً حفاظاً على الدقة الأصلية — يمكنك استخدام أداة «قص الإطار» أو التصدير من متصفح سطح مكتب بذاكرة أعلى.`,
    };
  }

  if (area > limits.maxArea) {
    const mp = (area / 1_000_000).toFixed(1);
    const maxMp = (limits.maxArea / 1_000_000).toFixed(1);
    return {
      ok: false,
      reason: `المساحة الكلية للتصميم (${mp} ميجابكسل، ${width} × ${height} بكسل) تتجاوز حد الذاكرة المتاح للرسم في متصفح هذا الجهاز (~${maxMp} ميجابكسل). لن نقوم بضغط أو تصغير الصورة تلقائياً.`,
    };
  }

  if (maxLayerSide > limits.maxDimension) {
    return {
      ok: true,
      warning: `إحدى الصور المرفوعة ذات بُعد كبير جداً (${maxLayerSide} بكسل)؛ قد يستغرق التصدير بدقة 1:1 بضع ثوانٍ على هذا الجهاز.`,
    };
  }

  return { ok: true, warning: null };
}

function createExportCanvas(width, height) {
  if (typeof OffscreenCanvas !== 'undefined') {
    try {
      const off = new OffscreenCanvas(width, height);
      const ctx = off.getContext('2d');
      if (ctx) return { canvas: off, ctx, isOffscreen: true };
    } catch {
      // Fallback to standard HTMLCanvasElement
    }
  }
  const el = document.createElement('canvas');
  el.width = width;
  el.height = height;
  const ctx = el.getContext('2d');
  return { canvas: el, ctx, isOffscreen: false };
}

/**
 * Probe-test whether the browser actually allocated backing memory for this full-res canvas.
 * Browsers silently allocate 0-byte backing stores when memory is exhausted!
 */
function verifyCanvasAllocation(ctx, width, height) {
  try {
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = 'rgba(123, 45, 67, 1)';
    ctx.fillRect(0, 0, 1, 1);
    const probe = ctx.getImageData(0, 0, 1, 1).data;
    ctx.clearRect(0, 0, 1, 1);
    return probe[0] > 0 && probe[3] > 0 && width > 0 && height > 0;
  } catch {
    return false;
  }
}

/**
 * Compose a single layer at 1:1 full original image resolution with its full-res replayed stroke mask.
 */
function prepareFullResLayerSource(layer) {
  if (!layer.strokes || layer.strokes.length === 0) {
    return { source: layer.img, cleanup: () => {} };
  }

  const maskCanvas = renderFullResLayerMask(layer);
  if (!maskCanvas) {
    return { source: layer.img, cleanup: () => {} };
  }

  const comp = document.createElement('canvas');
  comp.width = layer.naturalWidth;
  comp.height = layer.naturalHeight;
  const cctx = comp.getContext('2d');

  if (!verifyCanvasAllocation(cctx, comp.width, comp.height)) {
    maskCanvas.width = 1;
    maskCanvas.height = 1;
    comp.width = 1;
    comp.height = 1;
    throw new Error(
      `فشل حجز ذاكرة كافية في المتصفح لمعالجة قناع المسح بدقة الطبقة الكاملة (${layer.naturalWidth} × ${layer.naturalHeight} بكسل). لم يتم تقليل الدقة تلقائياً.`
    );
  }

  cctx.imageSmoothingEnabled = true;
  cctx.imageSmoothingQuality = 'high';
  cctx.drawImage(layer.img, 0, 0, layer.naturalWidth, layer.naturalHeight);
  cctx.globalCompositeOperation = 'destination-in';
  cctx.drawImage(maskCanvas, 0, 0);
  cctx.globalCompositeOperation = 'source-over';

  // Free mask immediately
  maskCanvas.width = 1;
  maskCanvas.height = 1;

  return {
    source: comp,
    cleanup: () => {
      comp.width = 1;
      comp.height = 1;
    },
  };
}

/**
 * Export full-resolution lossless Blob via OffscreenCanvas.convertToBlob or canvas.toBlob
 */
export async function exportFullResolution({
  mimeType = 'image/png',
  jpgBackground = '#ffffff',
} = {}) {
  const { width, height } = getExportDimensions();
  if (!width || !height) {
    throw new Error('لا توجد صور جاهزة للتصدير.');
  }

  const limitCheck = checkExportMemoryLimits(width, height);
  if (!limitCheck.ok) {
    throw new Error(limitCheck.reason);
  }

  const { canvas, ctx, isOffscreen } = createExportCanvas(width, height);
  if (!ctx || !verifyCanvasAllocation(ctx, width, height)) {
    throw new Error(
      `تعذّر إنشاء لوحة التصدير بالدقة الكاملة (${width} × ${height} بكسل) بسبب قيود ذاكرة المتصفح. تم إيقاف العملية بدلاً من تقليل أبعاد الصورة.`
    );
  }

  // Fill background ONLY for opaque JPEG; preserve full alpha transparency for PNG & WebP!
  if (mimeType === 'image/jpeg') {
    ctx.fillStyle = jpgBackground || '#ffffff';
    ctx.fillRect(0, 0, width, height);
  } else {
    ctx.clearRect(0, 0, width, height);
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  const cropOffsetX = store.canvasCrop.x;
  const cropOffsetY = store.canvasCrop.y;

  // Render visible layers in exact z-order at full 1:1 original resolution
  for (const layerId of store.layerOrder) {
    const layer = store.layers[layerId];
    if (!layer.img || !layer.visible || layer.opacity <= 0) continue;

    const { source, cleanup } = prepareFullResLayerSource(layer);
    try {
      const { crop, transform, opacity } = layer;
      ctx.save();
      ctx.globalAlpha = opacity;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';

      ctx.translate(transform.x - cropOffsetX, transform.y - cropOffsetY);
      ctx.rotate((transform.rotation * Math.PI) / 180);
      ctx.scale(
        (transform.flipX ? -1 : 1) * transform.scale,
        (transform.flipY ? -1 : 1) * transform.scale
      );

      ctx.drawImage(
        source,
        crop.x,
        crop.y,
        crop.w,
        crop.h,
        -crop.w / 2,
        -crop.h / 2,
        crop.w,
        crop.h
      );
      ctx.restore();
    } finally {
      cleanup();
    }
  }

  // Quality 1.0 for JPEG / WebP; PNG is strictly lossless uncompressed/deflate
  const quality = mimeType === 'image/png' ? undefined : 1.0;

  let blob;
  if (isOffscreen && typeof canvas.convertToBlob === 'function') {
    blob = await canvas.convertToBlob(quality !== undefined ? { type: mimeType, quality } : { type: mimeType });
  } else {
    blob = await new Promise((resolve, reject) => {
      canvas.toBlob(
        (result) => {
          if (result) resolve(result);
          else reject(new Error('فشل المتصفح في توليد ملف الصورة بالدقة الكاملة بسبب قيود الذاكرة.'));
        },
        mimeType,
        quality
      );
    });
  }

  // Release export backing store
  if (!isOffscreen) {
    canvas.width = 1;
    canvas.height = 1;
  }

  if (!blob || blob.size === 0) {
    throw new Error('لم يتمكن المتصفح من إنتاج الملف بهذه الأبعاد.');
  }

  const extMap = {
    'image/png': 'png',
    'image/webp': 'webp',
    'image/jpeg': 'jpg',
  };
  const actualMime = blob.type || mimeType;
  const ext = extMap[actualMime] || extMap[mimeType] || 'png';
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const fileName = `damj-studio-${width}x${height}-${timestamp}.${ext}`;

  // Native Android APK lossless save directly into Android Pictures/DamjStudio (Gallery)
  if (typeof window !== 'undefined' && window.AndroidExporter && typeof window.AndroidExporter.beginSave === 'function') {
    const saveId = window.AndroidExporter.beginSave(fileName, actualMime);
    if (!saveId) {
      throw new Error('تعذّر فتح مسار الحفظ على جهاز أندرويد.');
    }
    try {
      const CHUNK_SIZE = 256 * 1024; // 256 KB per IPC chunk to avoid Android Binder limits
      for (let offset = 0; offset < blob.size; offset += CHUNK_SIZE) {
        const slice = blob.slice(offset, Math.min(blob.size, offset + CHUNK_SIZE));
        const buf = await slice.arrayBuffer();
        const bytes = new Uint8Array(buf);
        let binary = '';
        const SUB = 0x8000;
        for (let i = 0; i < bytes.length; i += SUB) {
          binary += String.fromCharCode.apply(null, bytes.subarray(i, i + SUB));
        }
        const ok = window.AndroidExporter.writeChunk(saveId, btoa(binary));
        if (!ok) {
          throw new Error('فشل كتابة جزء من الملف إلى ذاكرة الجهاز.');
        }
      }
      const savedLocation = window.AndroidExporter.finishSave(saveId);
      if (!savedLocation) {
        throw new Error('تعذّر إتمام حفظ الصورة في معرض الصور.');
      }
      return {
        blob,
        width,
        height,
        size: blob.size,
        fileName,
        savedLocation,
        actualMime,
        requestedMime: mimeType,
      };
    } catch (err) {
      try {
        window.AndroidExporter.abortSave(saveId);
      } catch {
        // ignore cleanup errors
      }
      throw err;
    }
  }

  // Standard web browser download strictly via URL.createObjectURL (zero toDataURL)
  const downloadUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = downloadUrl;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);

  // Clean up object URL safely after download begins
  setTimeout(() => URL.revokeObjectURL(downloadUrl), 60_000);

  return {
    blob,
    width,
    height,
    size: blob.size,
    fileName,
    actualMime,
    requestedMime: mimeType,
  };
}
