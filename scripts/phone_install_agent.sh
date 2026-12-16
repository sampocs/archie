#!/usr/bin/env bash
# Keeps the iPhone on the latest app build without anyone watching: a launchd agent on the Mac checks every
# 15 minutes while the Mac is awake (and once on wake or login) whether origin/main has app changes the phone
# doesn't have yet, and if the phone is reachable and the Mac is on power, builds that commit and installs it
# (scripts/install_ios.sh). A merge made while the Mac is closed therefore reaches the phone once the Mac is back.
#
# Everything it puts on the Mac lives in ~/.archie-mac (with a README listing it and an uninstall.sh that works
# without the repo), apart from the launchd plist, which must live in ~/Library/LaunchAgents. docs/mac-footprint.md
# has the full list. If the repo is deleted, the agent uninstalls itself on its next run.
#
# Usage, from any checkout of the repo on the Mac:
#   scripts/phone_install_agent.sh setup    install the agent (run once; again after changing this script)
#   scripts/phone_install_agent.sh remove   uninstall it (same as ~/.archie-mac/uninstall.sh)
#   scripts/phone_install_agent.sh status   what the phone has, what main has, whether an install is pending
#   scripts/phone_install_agent.sh run      one check-and-install pass (what the agent runs)
set -euo pipefail

LABEL="com.sampocs.archie.phone-install"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
MAC_DIR="$HOME/.archie-mac"
# install_ios.sh writes the commit it installed here, so manual installs count too.
INSTALLED_FILE="$MAC_DIR/phone-installed-sha"
# The agent runs this copy, so a checkout switching branches can't pull the script out from under a run.
AGENT_COPY="$MAC_DIR/phone_install_agent.sh"
UNINSTALLER="$MAC_DIR/uninstall.sh"
BUILD_TREE="$MAC_DIR/build-worktree"
LOCK_DIR="$MAC_DIR/install.lock"
LOG_FILE="$MAC_DIR/phone-install.log"
INTERVAL_SECONDS=900
# Only commits touching these paths need a new phone build; backend changes ship through Railway.
APP_PATHS=(app)

# setup passes the repo to the agent in ARCHIE_REPO; run by hand, the repo is the one holding this file.
if [ -n "${ARCHIE_REPO:-}" ]; then
  REPO="$ARCHIE_REPO"
else
  REPO="$(git -C "$(dirname "$0")/.." rev-parse --path-format=absolute --git-common-dir)"
  REPO="${REPO%/.git}"
fi

notify() {
  osascript -e "display notification \"$1\" with title \"Archie phone install\"" >/dev/null 2>&1 || true
}

pending_sha() {
  # Prints origin/main when the phone lacks its newest app commit; prints nothing otherwise.
  git -C "$REPO" fetch --quiet origin main
  local wanted
  wanted=$(git -C "$REPO" log -1 --format=%H origin/main -- "${APP_PATHS[@]}")

  local installed=""
  [ -f "$INSTALLED_FILE" ] && installed=$(cat "$INSTALLED_FILE")
  if [ -n "$installed" ] && git -C "$REPO" merge-base --is-ancestor "$wanted" "$installed" 2>/dev/null; then
    return
  fi
  git -C "$REPO" rev-parse origin/main
}

phone_available() {
  xcrun devicectl list devices 2>/dev/null | grep iPhone | grep -qE "connected|available"
}

on_ac_power() {
  pmset -g batt 2>/dev/null | grep -q "AC Power"
}

run_once() {
  # A Mac that no longer has the repo shouldn't keep a job for it.
  if [ ! -d "$REPO/.git" ]; then
    echo "$(date '+%F %T') $REPO is gone; uninstalling"
    notify "The Archie repo is gone, so the phone-install agent removed itself."
    exec "$UNINSTALLER"
  fi

  # A build takes minutes, longer than nothing but the interval guarantees, so overlapping runs back off.
  if ! mkdir "$LOCK_DIR" 2>/dev/null; then
    echo "$(date '+%F %T') another install is running; skipping"
    return
  fi
  trap 'rmdir "$LOCK_DIR"' EXIT

  local target
  target=$(pending_sha)
  if [ -z "$target" ]; then
    return
  fi
  if ! on_ac_power; then
    echo "$(date '+%F %T') ${target:0:7} pending; waiting for the Mac to be plugged in"
    return
  fi
  if ! phone_available; then
    echo "$(date '+%F %T') ${target:0:7} pending; no iPhone reachable yet"
    return
  fi

  echo "$(date '+%F %T') installing ${target:0:7}"
  if [ ! -d "$BUILD_TREE" ]; then
    git -C "$REPO" worktree add --detach "$BUILD_TREE" "$target"
  fi
  git -C "$BUILD_TREE" checkout --quiet --detach --force "$target"
  (cd "$BUILD_TREE/app" && npm ci --no-audit --no-fund --loglevel=error)

  if ARCHIE_REUSE_BUILD=1 "$BUILD_TREE/scripts/install_ios.sh"; then
    notify "Installed ${target:0:7} on your iPhone."
    return
  fi
  echo "$(date '+%F %T') install of ${target:0:7} failed; will retry next pass"
  notify "Install of ${target:0:7} failed. See ~/.archie-mac/phone-install.log"
}

write_uninstaller() {
  # Standalone on purpose: it must work after the repo is deleted.
  cat >"$UNINSTALLER" <<EOF
#!/usr/bin/env bash
# Removes everything the Archie phone-install agent put on this Mac (listed in ~/.archie-mac/README.md).
set -u
launchctl bootout "gui/\$(id -u)/$LABEL" 2>/dev/null
rm -f "$PLIST"
if [ -d "$REPO/.git" ]; then
  git -C "$REPO" worktree remove --force "$BUILD_TREE" 2>/dev/null
  git -C "$REPO" worktree prune
fi
rm -rf "$MAC_DIR"
echo "Removed the Archie phone-install agent and $MAC_DIR"
EOF
  chmod +x "$UNINSTALLER"
}

setup() {
  mkdir -p "$MAC_DIR" "$(dirname "$PLIST")"
  cp "$0" "$AGENT_COPY"
  cp "$REPO/docs/mac-footprint.md" "$MAC_DIR/README.md"
  write_uninstaller

  # launchd starts with a bare PATH; keep this shell's so node, npx and xcrun resolve as they do for you.
  cat >"$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>$AGENT_COPY</string><string>run</string></array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>$PATH</string>
    <key>ARCHIE_REPO</key><string>$REPO</string>
  </dict>
  <key>StartInterval</key><integer>$INTERVAL_SECONDS</integer>
  <key>RunAtLoad</key><true/>
  <key>ProcessType</key><string>Background</string>
  <key>LowPriorityIO</key><true/>
  <key>StandardOutPath</key><string>$LOG_FILE</string>
  <key>StandardErrorPath</key><string>$LOG_FILE</string>
</dict>
</plist>
EOF
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  launchctl bootstrap "gui/$(id -u)" "$PLIST"
  echo "Installed $LABEL: checks every $((INTERVAL_SECONDS / 60)) minutes while awake."
  echo "Everything it uses is in $MAC_DIR (see README.md there); remove it all with $UNINSTALLER"
}

remove() {
  if [ ! -x "$UNINSTALLER" ]; then
    echo "Not installed ($UNINSTALLER is missing)"
    return
  fi
  "$UNINSTALLER"
}

status() {
  local installed="none recorded"
  [ -f "$INSTALLED_FILE" ] && installed=$(git -C "$REPO" log -1 --format='%h %s' "$(cat "$INSTALLED_FILE")")
  echo "Phone has:   $installed"
  local target
  target=$(pending_sha)
  if [ -z "$target" ]; then
    echo "Pending:     nothing; the phone has every app change on main"
  else
    echo "Pending:     $(git -C "$REPO" log -1 --format='%h %s' "$target")"
  fi
  if launchctl print "gui/$(id -u)/$LABEL" >/dev/null 2>&1; then
    echo "Agent:       loaded (log: $LOG_FILE)"
  else
    echo "Agent:       not installed; run scripts/phone_install_agent.sh setup"
  fi
}

case "${1:-}" in
  setup) setup ;;
  remove) remove ;;
  status) status ;;
  run) run_once ;;
  *)
    sed -n '2,16p' "$0" >&2
    exit 2
    ;;
esac
