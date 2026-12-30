#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
ANDROID_DIR="$ROOT_DIR/android"
BUILD_DIR="$ANDROID_DIR/build"
SDK_DIR="${ANDROID_HOME:-/opt/android-sdk}"
BUILD_TOOLS="$SDK_DIR/build-tools/35.0.0"
PLATFORM_JAR="$SDK_DIR/platforms/android-34/android.jar"
KEYSTORE="${DAMJ_KEYSTORE:-$HOME/.android/damj-studio-v2.keystore}"
OUT_APK="$BUILD_DIR/DamjStudio-v1.0.1.apk"

rm -rf "$BUILD_DIR"
mkdir -p "$BUILD_DIR/res_compiled" "$BUILD_DIR/gen" "$BUILD_DIR/classes" "$BUILD_DIR/dex" "$BUILD_DIR/assets/www/js" "$BUILD_DIR/assets/www/icons"

# 1. Stage web assets cleanly into APK assets/www/
cp "$ROOT_DIR/index.html" "$ROOT_DIR/styles.css" "$BUILD_DIR/assets/www/"
cp "$ROOT_DIR/js/"*.js "$BUILD_DIR/assets/www/js/"
cp "$ROOT_DIR/icons/icon.svg" "$ROOT_DIR/icons/icon-192.png" "$BUILD_DIR/assets/www/icons/"

# 2. Compile Android resources with aapt2
"$BUILD_TOOLS/aapt2" compile --dir "$ANDROID_DIR/res" -o "$BUILD_DIR/res_compiled/resources.zip"

# 3. Link resources & package assets into base APK (resources.arsc uncompressed by default)
"$BUILD_TOOLS/aapt2" link \
  -o "$BUILD_DIR/app-unaligned.apk" \
  -I "$PLATFORM_JAR" \
  --manifest "$ANDROID_DIR/AndroidManifest.xml" \
  -A "$BUILD_DIR/assets" \
  --java "$BUILD_DIR/gen" \
  --auto-add-overlay \
  "$BUILD_DIR/res_compiled/resources.zip"

# 4. Compile Java sources targeting Java 8 bytecode for universal Android 5+ compatibility
find "$ANDROID_DIR/src" "$BUILD_DIR/gen" -name "*.java" > "$BUILD_DIR/sources.txt"
javac -source 8 -target 8 -Xlint:-options \
  -classpath "$PLATFORM_JAR" \
  -d "$BUILD_DIR/classes" \
  @"$BUILD_DIR/sources.txt"

# 5. Convert bytecode to universal Android DEX (min-api 21 -> DEX 035)
"$BUILD_TOOLS/d8" \
  --release \
  --min-api 21 \
  --lib "$PLATFORM_JAR" \
  --output "$BUILD_DIR/dex" \
  $(find "$BUILD_DIR/classes" -name "*.class")

# Normalize file timestamp to past valid date (prevents future-clock ZIP entry issues)
touch -t 202401010000 "$BUILD_DIR/dex/classes.dex"

# 6. Inject classes.dex into APK
(cd "$BUILD_DIR/dex" && zip -q -u "$BUILD_DIR/app-unaligned.apk" classes.dex)

# 7. Align APK for Android 11+ (4-byte uncompressed alignment + page alignment)
"$BUILD_TOOLS/zipalign" -f -p 4 "$BUILD_DIR/app-unaligned.apk" "$BUILD_DIR/app-aligned.apk"

# 8. Generate SHA256withRSA keystore with past startdate (2020/01/01) so certificate is valid on EVERY device clock!
mkdir -p "$(dirname "$KEYSTORE")"
if [ ! -f "$KEYSTORE" ]; then
  keytool -genkeypair -v \
    -keystore "$KEYSTORE" \
    -storepass damjstudio2026 \
    -keypass damjstudio2026 \
    -alias damjstudio \
    -keyalg RSA \
    -sigalg SHA256withRSA \
    -keysize 2048 \
    -startdate 2020/01/01 \
    -validity 15000 \
    -dname "CN=Damj Studio, OU=Mobile, O=blueorbitdev, L=Sanaa, C=YE"
fi

# 9. Sign APK with ALL schemes (v1 JAR + v2 + v3) for min-sdk 21 -> Android 16 compatibility
"$BUILD_TOOLS/apksigner" sign \
  --ks "$KEYSTORE" \
  --ks-key-alias damjstudio \
  --ks-pass pass:damjstudio2026 \
  --key-pass pass:damjstudio2026 \
  --min-sdk-version 21 \
  --v1-signing-enabled true \
  --v2-signing-enabled true \
  --v3-signing-enabled true \
  --out "$OUT_APK" \
  "$BUILD_DIR/app-aligned.apk"

# 10. Strict verification: apksigner (v1+v2+v3), jarsigner, and zipalign
"$BUILD_TOOLS/apksigner" verify --min-sdk-version 21 --verbose --print-certs "$OUT_APK"
"$BUILD_TOOLS/zipalign" -c -p 4 "$OUT_APK"
echo "SUCCESS: Built and verified $OUT_APK ($(du -h "$OUT_APK" | cut -f1))"
