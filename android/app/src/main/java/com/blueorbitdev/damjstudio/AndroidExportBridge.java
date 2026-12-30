package com.blueorbitdev.damjstudio;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.widget.Toast;

import java.io.BufferedOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Chunked lossless file bridge that writes full-resolution PNG/WebP/JPG Blobs
 * bit-for-bit directly into Android Pictures/DamjStudio (Gallery) with zero recompression.
 */
public class AndroidExportBridge {

    private static final class ActiveSave {
        final String fileName;
        final String mimeType;
        final Uri mediaUri;
        final File legacyFile;
        final OutputStream out;

        ActiveSave(String fileName, String mimeType, Uri mediaUri, File legacyFile, OutputStream out) {
            this.fileName = fileName;
            this.mimeType = mimeType;
            this.mediaUri = mediaUri;
            this.legacyFile = legacyFile;
            this.out = out;
        }
    }

    private final Activity activity;
    private final ConcurrentHashMap<String, ActiveSave> sessions = new ConcurrentHashMap<>();

    public AndroidExportBridge(Activity activity) {
        this.activity = activity;
    }

    @JavascriptInterface
    public String beginSave(String rawFileName, String mimeType) {
        String safeName = sanitizeFileName(rawFileName);
        String safeMime = (mimeType != null && !mimeType.isEmpty()) ? mimeType : "image/png";
        String id = UUID.randomUUID().toString();

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentResolver resolver = activity.getContentResolver();
                ContentValues values = new ContentValues();
                values.put(MediaStore.Images.Media.DISPLAY_NAME, safeName);
                values.put(MediaStore.Images.Media.MIME_TYPE, safeMime);
                values.put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/DamjStudio");
                values.put(MediaStore.Images.Media.IS_PENDING, 1);

                Uri uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
                if (uri == null) return "";

                OutputStream rawOut = resolver.openOutputStream(uri, "w");
                if (rawOut == null) {
                    resolver.delete(uri, null, null);
                    return "";
                }
                sessions.put(id, new ActiveSave(safeName, safeMime, uri, null, new BufferedOutputStream(rawOut, 65536)));
                return id;
            } else {
                File dir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES), "DamjStudio");
                if (!dir.exists() && !dir.mkdirs()) {
                    File fallback = activity.getExternalFilesDir(Environment.DIRECTORY_PICTURES);
                    dir = new File(fallback != null ? fallback : activity.getFilesDir(), "DamjStudio");
                    dir.mkdirs();
                }
                File outFile = new File(dir, safeName);
                OutputStream rawOut = new FileOutputStream(outFile);
                sessions.put(id, new ActiveSave(safeName, safeMime, null, outFile, new BufferedOutputStream(rawOut, 65536)));
                return id;
            }
        } catch (Exception e) {
            return "";
        }
    }

    @JavascriptInterface
    public boolean writeChunk(String id, String base64Chunk) {
        if (id == null || base64Chunk == null) return false;
        ActiveSave save = sessions.get(id);
        if (save == null) return false;
        try {
            byte[] decoded = Base64.decode(base64Chunk, Base64.DEFAULT);
            save.out.write(decoded);
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    @JavascriptInterface
    public String finishSave(String id) {
        if (id == null) return "";
        ActiveSave save = sessions.remove(id);
        if (save == null) return "";
        try {
            save.out.flush();
            save.out.close();

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && save.mediaUri != null) {
                ContentValues done = new ContentValues();
                done.put(MediaStore.Images.Media.IS_PENDING, 0);
                activity.getContentResolver().update(save.mediaUri, done, null, null);
                showToast("تم حفظ الصورة في المعرض (Pictures/DamjStudio)");
                return "Pictures/DamjStudio/" + save.fileName;
            } else if (save.legacyFile != null) {
                MediaScannerConnection.scanFile(
                        activity,
                        new String[]{save.legacyFile.getAbsolutePath()},
                        new String[]{save.mimeType},
                        null
                );
                showToast("تم حفظ الصورة في المعرض (Pictures/DamjStudio)");
                return "Pictures/DamjStudio/" + save.fileName;
            }
            return "";
        } catch (Exception e) {
            cleanupFailed(save);
            return "";
        }
    }

    @JavascriptInterface
    public void abortSave(String id) {
        if (id == null) return;
        ActiveSave save = sessions.remove(id);
        if (save != null) {
            cleanupFailed(save);
        }
    }

    private void cleanupFailed(ActiveSave save) {
        try {
            save.out.close();
        } catch (Exception ignored) {
        }
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && save.mediaUri != null) {
                activity.getContentResolver().delete(save.mediaUri, null, null);
            } else if (save.legacyFile != null && save.legacyFile.exists()) {
                save.legacyFile.delete();
            }
        } catch (Exception ignored) {
        }
    }

    private void showToast(final String message) {
        activity.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                Toast.makeText(activity, message, Toast.LENGTH_LONG).show();
            }
        });
    }

    private String sanitizeFileName(String name) {
        if (name == null || name.trim().isEmpty()) {
            return "damj-studio-" + System.currentTimeMillis() + ".png";
        }
        String cleaned = name.replaceAll("[^a-zA-Z0-9._-]", "_");
        if (cleaned.startsWith(".")) cleaned = "damj" + cleaned;
        return cleaned;
    }
}
