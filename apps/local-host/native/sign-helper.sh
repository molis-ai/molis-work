#!/bin/bash
# Signs one helper application: sign-helper.sh <app> <bundle id> [entitlements].
#
# macOS keeps the permissions a person gave (Screen Recording, Accessibility, the microphone) against the app's code signature. An ad-hoc
# signature changes with every build, so every rebuild would lose them; a stable certificate keeps them.
# MOLIS_HELPER_SIGNING_IDENTITY picks the certificate (a release passes its Developer ID here, BL-021); unset, the
# local development certificate is used when this Mac has one, else ad-hoc with a warning.
set -euo pipefail

APP="$1"
BUNDLE_ID="$2"
ENTITLEMENTS="${3:-}"

IDENTITY="${MOLIS_HELPER_SIGNING_IDENTITY:-}"
if [[ -z "$IDENTITY" ]]; then
  if security find-identity -v -p codesigning 2>/dev/null | grep -q '"Tauri Local Development"'; then
    IDENTITY="Tauri Local Development"
  else
    IDENTITY="-"
    echo "warning: no stable signing certificate; ad-hoc signed, so macOS will ask for the permissions again after every rebuild." >&2
  fi
fi
if [[ -n "$ENTITLEMENTS" ]]; then
  codesign --force --sign "$IDENTITY" --identifier "$BUNDLE_ID" --options runtime --entitlements "$ENTITLEMENTS" --timestamp=none "$APP"
else
  codesign --force --sign "$IDENTITY" --identifier "$BUNDLE_ID" --timestamp=none "$APP"
fi
codesign --verify --strict "$APP"
