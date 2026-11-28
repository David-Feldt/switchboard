#!/usr/bin/env bash
# Installs per-user LaunchAgents that keep the MCP server (and optionally the Cloudflare tunnel) running.
#   scripts/install-launchd.sh            # server only
#   scripts/install-launchd.sh <tunnel>   # server + `cloudflared tunnel run <tunnel>`
#   scripts/install-launchd.sh --uninstall
set -euo pipefail
DIR="$(cd "$(dirname "$0")/.." && pwd)"
LA="$HOME/Library/LaunchAgents"
LOGS="$HOME/.switchboard/logs"
NODE="$(command -v node)"
UID_="$(id -u)"
mkdir -p "$LA" "$LOGS"

unload() { launchctl bootout "gui/$UID_/$1" 2>/dev/null || true; rm -f "$LA/$1.plist"; }

if [[ "${1:-}" == "--uninstall" ]]; then
  unload com.switchboard.server; unload com.switchboard.cloudflared; echo "Uninstalled."; exit 0
fi

[[ -f "$DIR/.env" ]] || { echo "Create $DIR/.env first (see .env.example)"; exit 1; }
(cd "$DIR" && npm run -s build)

write_agent() { # label, program args...
  local label="$1"; shift
  local args=""; for a in "$@"; do args+="    <string>$a</string>"$'\n'; done
  cat > "$LA/$label.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$label</string>
  <key>ProgramArguments</key><array>
$args  </array>
  <key>WorkingDirectory</key><string>$DIR</string>
  <key>EnvironmentVariables</key><dict>
    <key>PATH</key><string>$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
    <key>SHELL</key><string>${SHELL:-/bin/zsh}</string>
    <key>HOME</key><string>$HOME</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$LOGS/$label.log</string>
  <key>StandardErrorPath</key><string>$LOGS/$label.log</string>
</dict></plist>
PLIST
  launchctl bootout "gui/$UID_/$label" 2>/dev/null || true
  launchctl bootstrap "gui/$UID_" "$LA/$label.plist"
  echo "Loaded $label (logs: $LOGS/$label.log)"
}

write_agent com.switchboard.server "$NODE" "$DIR/dist/server.js"

if [[ -n "${1:-}" ]]; then
  CF="$(command -v cloudflared || true)"
  [[ -n "$CF" ]] || { echo "cloudflared not installed: brew install cloudflared"; exit 1; }
  write_agent com.switchboard.cloudflared "$CF" tunnel run "$1"
fi
