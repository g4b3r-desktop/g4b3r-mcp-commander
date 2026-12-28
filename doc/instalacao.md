# Instalação e configuração inicial

## Requisitos

- Node.js 20 ou superior
- Uma conta/workspace do ChatGPT com permissão para adicionar servidor MCP personalizado
- Domínio `g4b3r.com` ativo na Cloudflare
- Permissão para adicionar MCP personalizado no workspace do ChatGPT

## Instalação local

```bash
npm install
cp .env.example .env
```

Configure `WORKSPACE_ROOT` para a pasta que o ChatGPT poderá acessar. Deixe `MCP_API_TOKEN` comentado ao usar o túnel e selecione **No authentication** no plugin. O túnel e o escopo da organização/workspace controlam a conexão.

Inicie o servidor:

```bash
npm start
```

O endpoint MCP fica em `http://127.0.0.1:3333/mcp`; `/health` serve apenas para verificar se o processo está no ar. Não remova o `HOST=127.0.0.1` para o modo de túnel.

## Comando para controlar o Docker

No Linux, instale o comando `desktop-commander` em `~/.local/bin`:

```bash
./install.sh
```

Depois, use o comando para controlar os containers deste projeto:

```bash
desktop-commander start   # inicia em primeiro plano; constrói a imagem se ela não existir
desktop-commander start --host-display  # usa o monitor real do host
desktop-commander start --docker-control  # libera a ferramenta MCP de Docker/Compose
desktop-commander status
desktop-commander logs
desktop-commander stop
```

O comando `start` reutiliza a imagem existente e mantém os logs no terminal; só constrói a imagem se ela ainda não existir. Antes de iniciar, o script pergunta `Você quer iniciar este MCP?`; responda `s` ou `sim` para confirmar. Responda `n`, deixe vazio ou use o comando em uma sessão sem terminal para cancelar. Para automação, use `--yes`/`-y`. Para reconstruir a imagem e recriar os serviços, use `desktop-commander restart`. Em hosts Linux, o `start` habilita o áudio automaticamente quando encontra o socket PulseAudio/PipeWire e o cookie nos caminhos padrão; exporte `PULSE_SOCKET` e `PULSE_COOKIE` para caminhos diferentes ou execute `AUDIO_ENABLED=false desktop-commander start` para desabilitar. Pressione `Ctrl+C` para encerrar. Antes de iniciar, configure o `.env` e o token do Cloudflare.

Se `~/.local/bin` não estiver no `PATH`, o instalador informa como corrigir isso.

## Inicializar no monitor real do computador

Esse modo funciona em hosts Linux com X11 ou XWayland. Ele envia as aplicações do container para o display físico do usuário atual e não inicia o XFCE nem o noVNC dentro do container.

1. Encerrar uma execução anterior do Compose:

   ```bash
   docker compose down
   ```

2. Na sessão gráfica do host, informar o display e o arquivo de autorização X11:

   ```bash
   export DISPLAY=:0
   export XAUTHORITY="${XAUTHORITY:-$HOME/.Xauthority}"
   ```

3. Confirmar que o host aceita conexões para o display configurado:

   ```bash
   xdpyinfo -display "$DISPLAY" >/dev/null
   ```

4. Iniciar o MCP e o Cloudflare Tunnel com o arquivo de configuração do monitor real:

   ```bash
   docker compose -f docker-compose.yml -f docker-compose.host-display.yml up --build
   ```

Os programas gráficos iniciados pelo MCP aparecerão no monitor real do host. Se o usuário tiver o cookie X11 em outro local, substitua `XAUTHORITY` pelo caminho correto. Use esse modo somente em uma sessão gráfica confiável.

Para voltar ao modo virtual com XFCE e noVNC, encerre o Compose e execute:

```bash
docker compose up --build
```
