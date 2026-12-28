# Docker, display, áudio e GPU NVIDIA

## Executar dentro do Docker

O Compose inicia o MCP e conecta o `cloudflared` ao túnel nomeado:

```bash
mkdir -p workspace
desktop-commander start
```

Antes de iniciar, adicione `CLOUDFLARE_TUNNEL_TOKEN=<token-do-tunel>` ao `.env`. No painel Cloudflare, configure a rota pública para `http://mcp:3333`. O endpoint MCP será `https://<seu-subdominio>/mcp`.

A pasta local `workspace/` é montada em `/workspace` no container. Para encerrar, pressione `Ctrl+C` ou execute `docker compose down`.

O ambiente Python é criado em `workspace/.venv` no host na primeira inicialização e permanece junto ao workspace quando o container é recriado. Os pacotes npm globais (`/home/node`) e os snapshots/histórico (`/var/lib/commander`) usam volumes Docker nomeados. O controle MCP do Compose é opcional; consulte [acesso e ferramentas](./acesso-e-ferramentas.md#controle-de-docker-compose) antes de usar `desktop-commander start --docker-control`.

Não adicione o token real ao Git. Os valores `ACCESS_MODE` e `ENABLE_PROCESS_TOOLS` também podem ser definidos no `.env`.

O container usa Debian 13 Trixie com Node.js 24 (`node:24-trixie-slim`) e inclui XFCE, Mousepad, Firefox, Git/GitHub CLI, Python/PySide6, além de FFmpeg, ferramentas Vulkan, `nvtop`, ferramentas de compilação e bibliotecas gráficas. Na primeira inicialização, FastAPI, Gymnasium, Stable-Baselines3, PyTorch, WebSockets e as dependências de aceitação são instalados em `workspace/.venv`; `python` e `pip` usam esse ambiente no container. Alterações nos arquivos de requisitos atualizam o ambiente na próxima inicialização.

A tela principal continua disponível em `http://localhost:6081/vnc.html?autoconnect=true&resize=remote` e permanece ativa enquanto o container estiver em execução. Além dela, o MCP pode criar até duas sessões VNC independentes, sob demanda, nas portas locais `6082` e `6083`; somente essas sessões podem ser encerradas com `close_vnc_session`. A página `http://localhost:3333/vnc-sessions.html` sempre mostra o link da tela principal e atualiza a lista das sessões independentes ativas automaticamente. Essas portas VNC não passam pelo túnel Cloudflare. Use `create_vnc_session`, `list_vnc_sessions` e `close_vnc_session` para gerenciar as duas sessões independentes. O modo `--host-display` não suporta essas sessões.

O Compose disponibiliza `/dev/snd` no container por padrão para acesso direto aos dispositivos ALSA. A configuração adiciona o GID de áudio `29`; se o grupo que dá acesso aos dispositivos tiver outro GID no host, defina `AUDIO_GID`. O comando instalado `desktop-commander start` também habilita o áudio do host via PulseAudio/PipeWire quando o socket e o cookie estão nos caminhos padrão. Exporte `PULSE_SOCKET` e `PULSE_COOKIE` no shell para caminhos diferentes. Para desabilitar esse encaminhamento, execute `AUDIO_ENABLED=false desktop-commander start`. Ao iniciar diretamente com `docker compose up`, use também `docker-compose.audio.yml` para encaminhar o socket PulseAudio/PipeWire.

## Display gráfico do host

Por padrão, o container usa Xvfb em `:99` com resolução virtual de 1440 × 900 e disponibiliza o XFCE pelo noVNC. Em um host Linux com X11 (ou XWayland), você pode direcionar as aplicações para o display físico:

```bash
desktop-commander start --host-display
```

O comando usa o valor atual de `DISPLAY` (ou `:0`, se não estiver definido) e `XAUTHORITY` (ou `~/.Xauthority`). Se o arquivo de autorização estiver em outro local, exporte `XAUTHORITY` antes de iniciar. O áudio do host também é habilitado automaticamente se estiver configurado. As aplicações terão acesso ao X11 desse usuário; use esse modo apenas em um host confiável.

Também é possível iniciar manualmente, combinando os arquivos Compose:

```bash
docker compose -f docker-compose.yml -f docker-compose.host-display.yml -f docker-compose.audio.yml up --build
```

Para voltar ao Xvfb/noVNC:

```bash
docker compose up --build
```

## Áudio do host

Em hosts Linux, `/dev/snd` é montado no container pelo Compose. Se necessário, ajuste `AUDIO_GID` para o GID do grupo que tem acesso aos dispositivos no host. Para aplicações que usam PulseAudio ou PipeWire compatível com PulseAudio, o comando `desktop-commander start` detecta automaticamente os caminhos padrão e habilita o socket. Para caminhos personalizados, exporte `PULSE_SOCKET` e `PULSE_COOKIE` no shell. Também é possível aplicar a configuração manualmente:

```bash
export PULSE_SOCKET="${XDG_RUNTIME_DIR}/pulse/native"
export PULSE_COOKIE="${HOME}/.config/pulse/cookie"
docker compose -f docker-compose.yml -f docker-compose.audio.yml up --build
```

Se o cookie estiver em outro local, ajuste `PULSE_COOKIE`. Para usar o comando instalado com display físico e áudio, execute `desktop-commander start --host-display`. A combinação manual fica:

```bash
docker compose -f docker-compose.yml -f docker-compose.host-display.yml -f docker-compose.audio.yml up --build
```

## GPU NVIDIA

O container encaminha a GPU NVIDIA pelo NVIDIA Container Toolkit e expõe os manifestos Vulkan/EGL do host.

Para recriar o serviço MCP já existente:

```bash
docker compose up -d --build --force-recreate mcp
```

Execute os testes disponíveis:

```bash
docker compose exec mcp sh -lc 'DISPLAY= vulkaninfo --summary'
docker compose exec mcp nvidia-smi
docker compose exec mcp nvtop
docker compose exec mcp vkcube
docker compose exec mcp sh -lc 'cmake -S /workspace/g4b3r-renderer -B /workspace/g4b3r-renderer/build/docker -DCMAKE_BUILD_TYPE=Release -DFUTURA_ENABLE_VALIDATION_LAYERS=OFF && cmake --build /workspace/g4b3r-renderer/build/docker --target FuturaGameEngine --parallel 2'
docker compose exec mcp sh -lc 'cd /workspace/g4b3r-renderer/build/docker/bin && ./FuturaGameEngine'
```

`vulkaninfo --summary` e `nvidia-smi` devem listar a GPU. `nvtop` abre o monitor interativo e `vkcube` abre uma janela de teste Vulkan no XFCE.

O host precisa ter o NVIDIA Container Toolkit configurado. Se os manifestos estiverem em outros caminhos, defina `NVIDIA_ICD_PATH` e `NVIDIA_EGL_MANIFEST` no `.env`.
