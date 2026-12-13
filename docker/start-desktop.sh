#!/bin/sh
set -eu

export DISPLAY=${DISPLAY:-:99}

display_number=${DISPLAY##*:}
lock_file="/tmp/.X${display_number}-lock"
socket_file="/tmp/.X11-unix/X${display_number}"
if [ -f "$lock_file" ]; then
  lock_pid=$(cat "$lock_file")
  lock_command=$(ps -p "$lock_pid" -o args= 2>/dev/null || true)
  case "$lock_command" in
    *"Xvfb $DISPLAY"*|*"Xorg $DISPLAY"*|*"Xwayland $DISPLAY"*|*"Xephyr $DISPLAY"*)
      echo "Já existe um servidor X ativo em $DISPLAY" >&2
      exit 1
      ;;
    *) rm -f "$lock_file" "$socket_file" ;;
  esac
elif [ -S "$socket_file" ]; then
  rm -f "$socket_file"
fi

Xvfb "$DISPLAY" -screen 0 1440x900x24 -nolisten tcp -ac &
xvfb_pid=$!
sleep 1
if ! kill -0 "$xvfb_pid" 2>/dev/null; then
  echo "Não foi possível iniciar o display virtual $DISPLAY" >&2
  exit 1
fi

startxfce4 &
xfce_pid=$!
x11vnc -display "$DISPLAY" -forever -shared -nopw -localhost -rfbport 5900 &
x11vnc_pid=$!
websockify --web=/usr/share/novnc 6080 localhost:5900 &
websockify_pid=$!

cleanup() {
  kill "$websockify_pid" "$x11vnc_pid" "$xfce_pid" "$xvfb_pid" 2>/dev/null || true
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

npm start &
mcp_pid=$!
set +e
wait "$mcp_pid"
status=$?
set -e
exit "$status"
