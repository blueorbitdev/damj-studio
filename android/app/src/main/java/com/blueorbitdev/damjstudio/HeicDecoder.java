package com.blueorbitdev.damjstudio;

import android.content.ContentResolver;
import android.content.Context;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.ImageDecoder;
import android.net.Uri;
import android.os.Build;
import android.provider.OpenableColumns;

import java.io.BufferedOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Comparator;

/**
 * Native Android 1:1 full-resolution HEIC/HEIF decoder.
 * Detects HEIC/HEIF by MIME type, file extension, AND ISO-BMFF magic bytes (ftyp + heic/heix/mif1/etc.),
 * decodes at exact naturalWidth x naturalHeight without downscaling, and writes lossless PNG into cache.
 */
public final class HeicDecoder {

    private static final String[] HEIF_BRANDS = {
            "heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs", "mif1", "msf1"
    };

    private HeicDecoder() {
    }

    public static String getDisplayName(Context context, Uri uri) {
        String name = null;
        Cursor cursor = null;
        try {
            cursor = context.getContentResolver().query(
                    uri,
                    new String[]{OpenableColumns.DISPLAY_NAME},
                    null,
                    null,
                    null
            );
            if (cursor != null && cursor.moveToFirst()) {
                int idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (idx >= 0) name = cursor.getString(idx);
            }
        } catch (Exception ignored) {
        } finally {
            if (cursor != null) cursor.close();
        }
        if (name == null || name.trim().isEmpty()) {
            String last = uri.getLastPathSegment();
            name = (last != null && !last.isEmpty()) ? last : ("image_" + System.currentTimeMillis());
        }
        return name;
    }

    public static boolean isHeicOrHeif(Context context, Uri uri) {
        if (uri == null) return false;
        ContentResolver resolver = context.getContentResolver();

        String mime = resolver.getType(uri);
        if (mime != null) {
            String lowerMime = mime.toLowerCase();
            if (lowerMime.contains("heic") || lowerMime.contains("heif")) {
                return true;
            }
        }

        String name = getDisplayName(context, uri).toLowerCase();
        if (name.endsWith(".heic") || name.endsWith(".heif")) {
            return true;
        }

        // Magic-byte sniffing (handles renamed .HEIC files or application/octet-stream from chats)
        InputStream is = null;
        try {
            is = resolver.openInputStream(uri);
            if (is == null) return false;
            byte[] header = new byte[16];
            int read = is.read(header);
            if (read >= 12) {
                String boxType = new String(header, 4, 4, StandardCharsets.US_ASCII);
                if ("ftyp".equals(boxType)) {
                    String brand = new String(header, 8, 4, StandardCharsets.US_ASCII).toLowerCase();
                    for (String b : HEIF_BRANDS) {
                        if (b.equals(brand)) return true;
                    }
                }
            }
        } catch (Exception ignored) {
        } finally {
            if (is != null) {
                try {
                    is.close();
                } catch (IOException ignored) {
                }
            }
        }
        return false;
    }

    /**
     * Decodes a HEIC/HEIF URI at strict 1:1 original resolution into a lossless PNG cache file
     * served via DamjCacheProvider.
     */
    public static Uri decodeToLosslessPngUri(Context context, Uri uri) throws IOException {
        Bitmap bitmap = null;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                ImageDecoder.Source source = ImageDecoder.createSource(context.getContentResolver(), uri);
                bitmap = ImageDecoder.decodeBitmap(source, new ImageDecoder.OnHeaderDecodedListener() {
                    @Override
                    public void onHeaderDecoded(ImageDecoder decoder, ImageDecoder.ImageInfo info, ImageDecoder.Source src) {
                        decoder.setAllocator(ImageDecoder.ALLOCATOR_SOFTWARE);
                        decoder.setMutableRequired(false);
                        // Do NOT call setTargetSize: strictly preserves full 1:1 naturalWidth x naturalHeight
                    }
                });
            } else {
                InputStream is = context.getContentResolver().openInputStream(uri);
                if (is == null) throw new IOException("Unable to open HEIC stream");
                try {
                    BitmapFactory.Options opts = new BitmapFactory.Options();
                    opts.inScaled = false;
                    opts.inPreferredConfig = Bitmap.Config.ARGB_8888;
                    bitmap = BitmapFactory.decodeStream(is, null, opts);
                } finally {
                    is.close();
                }
            }

            if (bitmap == null) {
                throw new IOException("Native HEIC decoder returned null");
            }

            File cacheDir = new File(context.getCacheDir(), DamjCacheProvider.SUBDIR);
            if (!cacheDir.exists()) {
                cacheDir.mkdirs();
            }
            pruneOldCacheFiles(cacheDir, 4);

            String origName = getDisplayName(context, uri);
            String baseName = origName.replaceAll("(?i)\\.(heic|heif)$", "").replaceAll("[^a-zA-Z0-9._-]", "_");
            if (baseName.isEmpty()) baseName = "photo";
            File outFile = new File(cacheDir, baseName + "_HEIC_" + System.currentTimeMillis() + ".png");

            BufferedOutputStream out = new BufferedOutputStream(new FileOutputStream(outFile), 65536);
            try {
                boolean ok = bitmap.compress(Bitmap.CompressFormat.PNG, 100, out);
                out.flush();
                if (!ok) {
                    throw new IOException("Failed to write lossless PNG from HEIC");
                }
            } finally {
                out.close();
            }

            return DamjCacheProvider.uriForFile(outFile);
        } finally {
            if (bitmap != null && !bitmap.isRecycled()) {
                bitmap.recycle();
            }
        }
    }

    private static void pruneOldCacheFiles(File dir, int maxKeep) {
        File[] files = dir.listFiles();
        if (files == null || files.length <= maxKeep) return;
        Arrays.sort(files, new Comparator<File>() {
            @Override
            public int compare(File a, File b) {
                return Long.compare(b.lastModified(), a.lastModified());
            }
        });
        for (int i = maxKeep; i < files.length; i++) {
            files[i].delete();
        }
    }
}
