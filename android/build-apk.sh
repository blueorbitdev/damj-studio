#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
ANDROID_DIR="$ROOT_DIR/android"
BUILD_DIR="$ANDROID_DIR/build"
SDK_DIR="${ANDROID_HOME:-/opt/android-sdk}"
BUILD_TOOLS="$SDK_DIR/build-tools/35.0.0"
PLATFORM_JAR="$SDK_DIR/platforms/android-34/android.jar"
KEYSTORE="${DAMJ_KEYSTORE:-$HOME/.android/damj-studio-release.keystore}"
OUT_APK="$BUILD_DIR/DamjStudio-v1.0.0.apk"

rm -rf "$BUILD_DIR"
mkdir -p "$BUILD_DIR/res_compiled" "$BUILD_DIR/gen" "$BUILD_DIR/classes" "$BUILD_DIR/dex" "$BUILD_DIR/assets/www/js" "$BUILD_DIR/assets/www/icons"

# 1. Stage web assets cleanly into APK assets/www/
cp "$ROOT_DIR/index.html" "$ROOT_DIR/styles.css" "$BUILD_DIR/assets/www/"
cp "$ROOT_DIR/js/"*.js "$BUILD_DIR/assets/www/js/"
cp "$ROOT_DIR/icons/icon.svg" "$ROOT_DIR/icons/icon-192.png" "$BUILD_DIR/assets/www/icons/"

# 2. Compile Android resources with aapt2
"$BUILD_TOOLS/aapt2" compile --dir "$ANDROID_DIR/res" -o "$BUILD_DIR/res_compiled/resources.zip"

# 3. Link resources & package assets into base APK
"$BUILD_TOOLS/aapt2" link \
  -o "$BUILD_DIR/app-unaligned.apk" \
  -I "$PLATFORM_JAR" \
  --manifest "$ANDROID_DIR/AndroidManifest.xml" \
  -A "$BUILD_DIR/assets" \
  --java "$BUILD_DIR/gen" \
  --auto-add-overlay \
  "$BUILD_DIR/res_compiled/resources.zip"

# 4. Compile Java sources targeting Java 8 bytecode for universal Android compatibility
find "$ANDROID_DIR/src" "$BUILD_DIR/gen" -name "*.java" > "$BUILD_DIR/sources.txt"
javac -source 8 -target 8 -Xlint:-options \
  -classpath "$PLATFORM_JAR" \
  -d "$BUILD_DIR/classes" \
  @"$BUILD_DIR/sources.txt"

# 5. Convert bytecode to Android DEX with d8
"$BUILD_TOOLS/d8" \
  --release \
  --min-api 24 \
  --lib "$PLATFORM_JAR" \
  --output "$BUILD_DIR/dex" \
  $(find "$BUILD_DIR/classes" -name "*.class")

# 6. Inject classes.dex into APK
(cd "$BUILD_DIR/dex" && zip -q -u "$BUILD_DIR/app-unaligned.apk" classes.dex)

# 7. Align APK for Android 11+ (zipalign -p 4)
"$BUILD_TOOLS/zipalign" -f -p 4 "$BUILD_DIR/app-unaligned.apk" "$BUILD_DIR/app-aligned.apk"

# 8. Generate signing keystore if not present and sign APK (v1 + v2 + v3)
mkdir -p "$(dirname "$KEYSTORE")"
if [ ! -f "$KEYSTORE" ]; then
  keytool -genkeypair -v \
    -keystore "$KEYSTORE" \
    -storepass damjstudio2026 \
    -keypass damjstudio2026 \
    -alias damjstudio \
    -keyalg RSA \
    -keysize 2048 \
    -validity 10000 \
    -dname "CN=Damj Studio, OU=Mobile, O=blueorbitdev, L=Sanaa, C=YE"
fi

"$BUILD_TOOLS/apksigner" sign \
  --ks "$KEYSTORE" \
  --ks-key-alias damjstudio \
  --ks-pass pass:damjstudio2026 \
  --key-pass pass:damjstudio2026 \
  --v1-signing-enabled true \
  --v2-signing-enabled true \
  --v3-signing-enabled true \
  --out "$OUT_APK" \
  "$BUILD_DIR/app-aligned.apk"

# 9. Verify APK signature & alignment
"$BUILD_TOOLS/apksigner" verify --verbose "$OUT_APK"
"$BUILD_TOOLS/zipalign" -c -p 4 "$OUT_APK"
echo "SUCCESS: Built and verified $OUT_APK ($(du -h "$OUT_APK" | cut -f1))"
