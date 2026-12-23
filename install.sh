#!/usr/bin/env bash
set -euo pipefail

PROJECT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
SOURCE="${PROJECT_DIR}/scripts/desktop-commander"
INSTALL_DIR="${HOME}/.local/bin"
TARGET="${INSTALL_DIR}/desktop-commander"

if ! command -v docker >/dev/null 2>&1; then
  echo "Erro: instale o Docker antes de instalar este comando." >&2
  exit 1
fi

if ! docker compose version >/dev/null 2>&1; then
  echo "Erro: instale o plugin Docker Compose antes de instalar este comando." >&2
  exit 1
fi

mkdir -p "$INSTALL_DIR"
chmod +x "$SOURCE"

if [[ -e "$TARGET" && ! -L "$TARGET" ]]; then
  echo "Erro: já existe um arquivo em $TARGET; mova-o antes de continuar." >&2
  exit 1
fi

ln -sfn "$SOURCE" "$TARGET"
echo "Comando instalado: $TARGET"

case ":${PATH}:" in
  *":${INSTALL_DIR}:"*) ;;
  *) echo "Adicione ~/.local/bin ao PATH para executar 'desktop-commander' de qualquer pasta." ;;
esac

echo "Inicie com: desktop-commander start"
