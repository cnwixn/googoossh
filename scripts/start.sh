#!/usr/bin/env bash
set -euo pipefail

export DISPLAY="${DISPLAY:-:1}"
export X11_DISPLAY="${X11_DISPLAY:-$DISPLAY}"
export DISPLAY_SIZE="${DISPLAY_SIZE:-1440x900}"
export DISPLAY_FPS="${DISPLAY_FPS:-20}"
export PORT="${PORT:-3000}"

mkdir -p /tmp/.X11-unix
rm -f "/tmp/.X${DISPLAY#:}-lock" 2>/dev/null || true

Xvfb "$DISPLAY" \
  -screen 0 "${DISPLAY_SIZE}x24" \
  -ac +extension GLX +render -noreset -nolisten tcp \
  >/tmp/xvfb.log 2>&1 &
XVFB_PID=$!

cleanup() {
  kill "$XVFB_PID" 2>/dev/null || true
}
trap cleanup EXIT

ready=0
for _ in $(seq 1 100); do
  if xdpyinfo -display "$DISPLAY" >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 0.1
done

if [ "$ready" != "1" ]; then
  echo "[ssh-x11] Xvfb failed to start on $DISPLAY" >&2
  cat /tmp/xvfb.log >&2 || true
  exit 1
fi

openbox --display "$DISPLAY" >/tmp/openbox.log 2>&1 &

exec node server.js
