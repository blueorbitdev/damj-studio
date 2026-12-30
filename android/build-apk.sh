#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
ANDROID_DIR="$ROOT_DIR/android"
KEYSTORE="${DAMJ_KEYSTORE:-$HOME/.android/damj-studio-v2.keystore}"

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

cd "$ANDROID_DIR"
gradle --no-daemon assembleRelease

APK_SRC="$ANDROID_DIR/app/build/outputs/apk/release/app-release.apk"
mkdir -p "$ROOT_DIR/releases"
cp "$APK_SRC" "$ROOT_DIR/releases/DamjStudio-v1.1.0.apk"

/opt/android-sdk/build-tools/35.0.0/apksigner verify --min-sdk-version 21 --verbose "$ROOT_DIR/releases/DamjStudio-v1.1.0.apk"
echo "SUCCESS: Built official Gradle Release APK -> $ROOT_DIR/releases/DamjStudio-v1.1.0.apk"
