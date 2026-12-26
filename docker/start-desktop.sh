#!/bin/sh
set -eu

export DISPLAY=${DISPLAY:-:99}

venv_dir=/workspace/.venv
requirements_hash=$(sha256sum /app/requirements-runtime.txt /app/requirements-acceptance.txt | sha256sum | cut -d' ' -f1)

if [ ! -x "$venv_dir/bin/python" ]; then
  python3 -m venv "$venv_dir"
fi

if [ ! -f "$venv_dir/.requirements.sha256" ] || [ "$(cat "$venv_dir/.requirements.sha256")" != "$requirements_hash" ]; then
  "$venv_dir/bin/python" -m pip install --no-cache-dir --upgrade \
    -r /app/requirements-runtime.txt \
    -r /app/requirements-acceptance.txt
  printf '%s\n' "$requirements_hash" > "$venv_dir/.requirements.sha256"
fi

export VIRTUAL_ENV="$venv_dir"
export PATH="$venv_dir/bin:$PATH"

if [ "${CHECK_ACCEPTANCE_DEPENDENCIES:-false}" = "true" ]; then
  : "${PGHOST:?Defina PGHOST para verificar PostgreSQL}"
  : "${PGDATABASE:?Defina PGDATABASE para verificar PostgreSQL}"
  : "${PGUSER:?Defina PGUSER para verificar PostgreSQL}"
  : "${PGPASSWORD:?Defina PGPASSWORD para verificar PostgreSQL}"
  : "${REDIS_URL:?Defina REDIS_URL para verificar Redis}"
  : "${CHECKPOINTS_DIR:?Defina CHECKPOINTS_DIR para verificar o volume RWX}"

  attempt=0
  until python - <<'PY' >/dev/null 2>&1
import os
import tempfile
from pathlib import Path

import psycopg
import redis

with psycopg.connect(
    host=os.environ["PGHOST"],
    port=os.environ.get("PGPORT", "5432"),
    dbname=os.environ["PGDATABASE"],
    user=os.environ["PGUSER"],
    password=os.environ["PGPASSWORD"],
    connect_timeout=2,
) as connection:
    if connection.execute("SELECT 1").fetchone() != (1,):
        raise RuntimeError("PostgreSQL não respondeu ao SELECT 1")

redis.Redis.from_url(
    os.environ["REDIS_URL"], socket_connect_timeout=2
).ping()

checkpoint_dir = Path(os.environ["CHECKPOINTS_DIR"])
checkpoint_dir.mkdir(parents=True, exist_ok=True)
with tempfile.NamedTemporaryFile(dir=checkpoint_dir, prefix=".rwx-check-", delete=False) as check:
    check_path = Path(check.name)
    check.write(b"read-write-ok")
if check_path.read_bytes() != b"read-write-ok":
    raise RuntimeError("O volume de checkpoints não permite leitura e escrita")
check_path.unlink()
PY
  do
    if [ "$attempt" -ge 30 ]; then
      echo "PostgreSQL, Redis ou o volume RWX não ficaram prontos após 60 segundos" >&2
      exit 1
    fi
    attempt=$((attempt + 1))
    sleep 2
  done
  echo "PostgreSQL, Redis e volume RWX estão disponíveis"
fi

if [ "${HOST_DISPLAY:-false}" = "true" ]; then
  host_display_number=${DISPLAY##*:}
  host_display_number=${host_display_number%%.*}
  if [ ! -S "/tmp/.X11-unix/X${host_display_number}" ]; then
    echo "O socket X11 do host não está disponível para $DISPLAY" >&2
    exit 1
  fi
  if ! xdpyinfo -display "$DISPLAY" >/dev/null 2>&1; then
    echo "Não foi possível conectar ao display do host $DISPLAY; verifique XAUTHORITY" >&2
    exit 1
  fi

  echo "Usando o display gráfico do host: $DISPLAY"
  exec npm start
fi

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
