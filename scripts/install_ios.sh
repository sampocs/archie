#!/usr/bin/env bash
# Builds the Release app against the deployed API and installs it on the first connected iPhone.
# The phone must be unlocked and paired with this Mac (cable, or the same Wi-Fi once paired).
# Usage: scripts/install_ios.sh [api-url]   (defaults to the Railway production domain)
# ARCHIE_REUSE_BUILD=1 skips the build when the last one was of this same clean commit and API (a retried install).
# On success it tells phone-installer (github.com/sampocs/phone-installer) which commit the phone has, so manual
# installs count too.
set -euo pipefail

API_URL="${1:-https://archie-production-4856.up.railway.app}"
TEAM_ID="3W3H65F89G"
APP_PATH="ios/build/Build/Products/Release-iphoneos/Archie.app"
BUILD_STAMP="ios/build/archie-build-stamp"

cd "$(dirname "$0")/../app"

# Find the phone first, so a missing device fails before a multi-minute build.
# Xcode 27 lists simulators too and identifies a phone by its UDID (00008160-000C7D343688000A), so keep physical
# devices and accept both ID formats; states are whole words because "unavailable" contains "available".
DEVICE=$(xcrun devicectl list devices --hide-headers | grep -w physical | grep iPhone | grep -wE "connected|available" \
  | grep -oE "[0-9A-F]{8}-[0-9A-F]{16}|[0-9A-F]{8}-([0-9A-F]{4}-){3}[0-9A-F]{12}" | head -1 || true)
if [ -z "$DEVICE" ]; then
  echo "No available iPhone found. Unlock it, plug it in, and trust this Mac." >&2
  exit 1
fi

# A stamp only means something for a clean tree: uncommitted edits aren't part of the commit it names.
COMMIT=$(git rev-parse HEAD)
STAMP=""
if [ -z "$(git status --porcelain)" ]; then
  STAMP="$COMMIT $API_URL"
fi

if [ "${ARCHIE_REUSE_BUILD:-}" = "1" ] && [ -n "$STAMP" ] && [ -d "$APP_PATH" ] \
  && [ "$(cat "$BUILD_STAMP" 2>/dev/null)" = "$STAMP" ]; then
  echo "Reusing the build of ${COMMIT:0:7}"
else
  # The API URL is baked into the native project's config at prebuild time (app.config.ts reads it into extra.apiUrl).
  EXPO_PUBLIC_API_URL="$API_URL" npx expo prebuild --platform ios --clean

  # Building for the phone itself, not a generic device, lets these flags register a new phone with
  # the team and add it to the signing profile; a generic build keeps reusing a profile that lacks it.
  EXPO_PUBLIC_API_URL="$API_URL" xcodebuild \
    -workspace ios/Archie.xcworkspace \
    -scheme Archie \
    -configuration Release \
    -destination "id=$DEVICE" \
    -derivedDataPath ios/build \
    -allowProvisioningUpdates \
    -allowProvisioningDeviceRegistration \
    DEVELOPMENT_TEAM="$TEAM_ID" \
    | tail -20
  echo "$STAMP" >"$BUILD_STAMP"
fi

xcrun devicectl device install app --device "$DEVICE" "$APP_PATH"
echo "Installed Archie (API: $API_URL) on $DEVICE"

# Only when phone-installer is set up: a manual install shouldn't create folders on the Mac.
if [ -d "$HOME/.phone-installer/installed" ]; then
  echo "$COMMIT" >"$HOME/.phone-installer/installed/archie"
fi
