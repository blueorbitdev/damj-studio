#!/usr/bin/env python3
"""
Builds a 100% self-contained, zero-network, classic-JS (no ES module CORS issues)
index.html inside android/app/src/main/assets/www/ so Android WebView renders
instantaneously on every Android version (API 21-36) with zero blank screens.
"""
import base64
import os
import re
import shutil

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(ROOT, "android", "app", "src", "main", "assets", "www")

os.makedirs(OUT_DIR, exist_ok=True)

with open(os.path.join(ROOT, "index.html"), "r", encoding="utf-8") as f:
    html = f.read()
with open(os.path.join(ROOT, "styles.css"), "r", encoding="utf-8") as f:
    css = f.read()
with open(os.path.join(ROOT, "icons", "icon.svg"), "r", encoding="utf-8") as f:
    svg_raw = f.read()

svg_b64 = base64.b64encode(svg_raw.encode("utf-8")).decode("ascii")
svg_uri = f"data:image/svg+xml;base64,{svg_b64}"

module_order = [
    "js/utils.js",
    "js/state.js",
    "js/brush-engine.js",
    "js/canvas-engine.js",
    "js/export-engine.js",
    "js/ui.js",
    "js/pwa.js",
    "js/app.js",
]

js_parts = []
for rel in module_order:
    with open(os.path.join(ROOT, rel), "r", encoding="utf-8") as f:
        code = f.read()
    # Strip ES module import statements
    code = re.sub(r'^\s*import\s+[\s\S]*?from\s+[\'"][^\'"]+[\'"];?\s*$', '', code, flags=re.MULTILINE)
    # Strip leading export keyword on declarations
    code = re.sub(r'^\s*export\s+(?=(?:async\s+)?(?:function|class|const|let|var)\b)', '', code, flags=re.MULTILINE)
    js_parts.append(f"// ===== {rel} =====\n{code}")

# Visible diagnostics guard ONLY if an unexpected runtime error ever happens
error_guard = """
(function() {
  function showFatal(msg) {
    try {
      var box = document.getElementById('damj-fatal-banner');
      if (!box) {
        box = document.createElement('div');
        box.id = 'damj-fatal-banner';
        box.style.cssText = 'position:fixed;bottom:70px;left:12px;right:12px;z-index:99999;background:#2b1414;color:#ffb4b4;border:1px solid #ef5b5b;border-radius:10px;padding:10px 12px;font-size:12px;direction:ltr;word-break:break-word;';
        document.body.appendChild(box);
      }
      box.textContent = 'App Error: ' + msg;
    } catch (e) {}
  }
  window.addEventListener('error', function(ev) {
    showFatal((ev && ev.message) || 'Unknown script error');
  });
  window.addEventListener('unhandledrejection', function(ev) {
    var r = ev && ev.reason;
    showFatal((r && r.message) ? r.message : String(r || 'Promise rejection'));
  });
})();
"""

bundled_js = "window.__DAMJ_BUNDLED__ = true;\n" + error_guard + "\n(function() {\n'use strict';\n" + "\n\n".join(js_parts) + "\n})();\n"

# Escape any literal </script> inside JS just in case
bundled_js_safe = bundled_js.replace("</script>", "<\\/script>")

out_html = html
out_html = out_html.replace('<link rel="manifest" href="./manifest.webmanifest" />', '')
out_html = out_html.replace('<link rel="apple-touch-icon" href="./icons/icon-192.png" />', '')
out_html = out_html.replace('./icons/icon.svg', svg_uri)
out_html = out_html.replace('<link rel="stylesheet" href="./styles.css" />', f'<style>\n{css}\n</style>')
out_html = out_html.replace('<script type="module" src="./js/app.js"></script>', f'<script>\n{bundled_js_safe}\n</script>')

# Clean old loose files so APK assets/www contains ONLY the self-contained index.html
if os.path.isdir(OUT_DIR):
    shutil.rmtree(OUT_DIR)
os.makedirs(OUT_DIR, exist_ok=True)

out_index = os.path.join(OUT_DIR, "index.html")
with open(out_index, "w", encoding="utf-8") as f:
    f.write(out_html)

# Validate bundled JS syntax cleanly via node without polluting assets/www
import subprocess, tempfile
with tempfile.NamedTemporaryFile("w", suffix=".js", encoding="utf-8", delete=False) as tf:
    tf.write(bundled_js)
    tf_path = tf.name
try:
    subprocess.run(["node", "--check", tf_path], check=True)
finally:
    os.unlink(tf_path)

# Also refresh damj-studio-offline.html at repo root so it stays in sync
shutil.copyfile(out_index, os.path.join(ROOT, "damj-studio-offline.html"))

print(f"Bundled & syntax-checked Android index.html ({len(out_html)} bytes)")
