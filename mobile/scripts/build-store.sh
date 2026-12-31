#!/usr/bin/env bash
# Build the store versions on Expo's servers (EAS Build) — no local Android
# toolchain needed (user decision 2026-12-31: upload the signing key to Expo).
#
#   bash mobile/scripts/build-store.sh store        # AAB for Google Play
#   bash mobile/scripts/build-store.sh appgallery   # APK for Huawei AppGallery
#
# Signed with the same key as the distributed APK, so a store install updates
# the sideloaded app in place. Secrets stay OUTSIDE the repo and are never
# printed: C:/Users/USER/android-build/signing/ (keystore, its password file,
# google-services.json, EXPO_TOKEN.txt). credentials.json is written for the
# build only (gitignored) and removed on exit. Bump android.versionCode in
# app.json for every store release; keep expo.version (the OTA runtime) unless
# a native library changed.
set -euo pipefail
PROFILE="${1:-store}"
SIGN="${SIGN_DIR:-/c/Users/USER/android-build/signing}"
for f in EXPO_TOKEN.txt KEYSTORE-PASSWORD.txt corr-release.keystore google-services.json; do
  [ -f "$SIGN/$f" ] || { echo "missing $SIGN/$f"; exit 1; }
done
EXPO_TOKEN="$(tr -d '\r\n ' < "$SIGN/EXPO_TOKEN.txt")"
KS_PASS="$(sed -n '3s/^[^:]*:[[:space:]]*//p' "$SIGN/KEYSTORE-PASSWORD.txt" | tr -d '\r')"
KS_PATH="$(cygpath -m "$SIGN/corr-release.keystore" 2>/dev/null || echo "$SIGN/corr-release.keystore")"
export EXPO_TOKEN KS_PASS KS_PATH
cd "$(dirname "$0")/.."

# The Firebase config (push) reaches the cloud build as a secret file variable.
npx --yes eas-cli@latest env:set production --name GOOGLE_SERVICES_JSON --type file \
  --value "$SIGN/google-services.json" --visibility secret --non-interactive >/dev/null

trap 'rm -f credentials.json' EXIT
node -e '
const fs = require("fs");
fs.writeFileSync("credentials.json", JSON.stringify({ android: { keystore: {
  keystorePath: process.env.KS_PATH, keystorePassword: process.env.KS_PASS,
  keyAlias: "corr", keyPassword: process.env.KS_PASS } } }), { mode: 0o600 });'
npx --yes eas-cli@latest build --platform android --profile "$PROFILE" --non-interactive --wait
