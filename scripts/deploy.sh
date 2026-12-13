#!/usr/bin/env bash
# Runs on the development laptop (Git Bash or Linux), board on USB.
# Copies the source to the board, installs locked dependencies, restarts the game.
# The board needs internet only if package-lock.json changed.
set -euo pipefail
cd "$(dirname "$0")/.."

ADB="${ADB:-adb}"
if ! command -v "$ADB" >/dev/null; then
  ADB="$LOCALAPPDATA/Arduino15/packages/arduino/tools/adb/32.0.0/adb.exe"
fi
export MSYS_NO_PATHCONV=1 # keep Git Bash from rewriting board paths
DEST=/home/arduino/lan-express

"$ADB" shell "mkdir -p $DEST && cd $DEST && rm -rf games lib data public test scripts"
for item in server.js package.json package-lock.json games lib data public test scripts; do
  "$ADB" push "$item" "$DEST/" >/dev/null
done

"$ADB" shell "cd $DEST && export PATH=\$HOME/node/bin:\$PATH &&
  if ! cmp -s package-lock.json node_modules/.deployed-lock; then
    npm ci --no-audit --no-fund && cp package-lock.json node_modules/.deployed-lock
  fi &&
  if [ -f \$HOME/.config/systemd/user/lan-express.service ]; then sh scripts/board.sh restart; else sh scripts/board.sh install; fi"
