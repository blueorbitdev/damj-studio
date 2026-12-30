#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
ANDROID_DIR="$ROOT_DIR/android"
KEYSTORE="${DAMJ_KEYSTORE:-$HOME/.android/damj-studio-v3.keystore}"

mkdir -p "$(dirname "$KEYSTORE")"
if [ ! -f "$KEYSTORE" ]; then
  # Standard X.509 UTCTime validity (2020 -> 2036, strictly before 2038 & 2050!)
  keytool -genkeypair -v \
    -keystore "$KEYSTORE" \
    -storepass damjstudio2026 \
    -keypass damjstudio2026 \
    -alias damjstudio \
    -keyalg RSA \
    -sigalg SHA256withRSA \
    -keysize 2048 \
    -startdate 2020/01/01 \
    -validity 6000 \
    -dname "CN=Damj Studio, OU=Mobile, O=blueorbitdev, L=Sanaa, C=YE"
fi

python3 "$ANDROID_DIR/bundle-www.py"

cd "$ANDROID_DIR"
gradle --no-daemon clean assembleRelease

APK_SRC="$ANDROID_DIR/app/build/outputs/apk/release/app-release.apk"
mkdir -p "$ROOT_DIR/releases"
OUT_APK="$ROOT_DIR/releases/DamjStudio-v1.3.0.apk"
cp "$APK_SRC" "$OUT_APK"

# Remove unsigned AGP app-metadata.properties if AGP still injected it, then re-align & re-sign cleanly with apksigner
if unzip -l "$OUT_APK" | grep -q "app-metadata.properties"; then
  WORK_TMP="$(mktemp -d)"
  cp "$OUT_APK" "$WORK_TMP/raw.apk"
  zip -q -d "$WORK_TMP/raw.apk" "META-INF/*" "META-INF/com/android/build/gradle/app-metadata.properties" || true
  /opt/android-sdk/build-tools/35.0.0/zipalign -f -p 4 "$WORK_TMP/raw.apk" "$WORK_TMP/aligned.apk"
  /opt/android-sdk/build-tools/35.0.0/apksigner sign \
    --ks "$KEYSTORE" \
    --ks-key-alias damjstudio \
    --ks-pass pass:damjstudio2026 \
    --key-pass pass:damjstudio2026 \
    --min-sdk-version 21 \
    --v1-signing-enabled true \
    --v2-signing-enabled true \
    --v3-signing-enabled true \
    --v4-signing-enabled false \
    --out "$OUT_APK" \
    "$WORK_TMP/aligned.apk"
  rm -rf "$WORK_TMP"
fi

/opt/android-sdk/build-tools/35.0.0/apksigner verify --min-sdk-version 21 --verbose --print-certs "$OUT_APK"
/opt/android-sdk/build-tools/35.0.0/zipalign -c -p 4 "$OUT_APK"
keytool -printcert -jarfile "$OUT_APK" | grep -E "Valid from|Signature algorithm"
echo "SUCCESS: Zero-warning APK ready -> $OUT_APK ($(du -h "$OUT_APK" | cut -f1))"
