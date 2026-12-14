# Desktop Commander para ChatGPT Web

Servidor MCP local com ferramentas de arquivos e processos inspiradas no Desktop Commander. Para usar o ChatGPT Web com os arquivos e programas deste computador, o servidor e o `tunnel-client` ficam rodando localmente e o Secure MCP Tunnel encaminha as chamadas. Assim, não é preciso abrir uma porta de entrada na rede. O projeto ainda não é um serviço público com login e pareamento de múltiplos computadores como o Desktop Commander oficial.

## Requisitos

- Node.js 20 ou superior
- Uma conta/workspace do ChatGPT com permissão para adicionar servidor MCP personalizado
- Domínio `g4b3r.com` ativo na Cloudflare
- Permissão para adicionar MCP personalizado no workspace do ChatGPT

## Instalação e execução

```bash
npm install
cp .env.example .env
```

Configure `WORKSPACE_ROOT` para a pasta que o ChatGPT poderá acessar. Deixe `MCP_API_TOKEN` comentado ao usar o túnel e selecione **No authentication** no plugin. O túnel e o escopo da organização/workspace controlam a conexão. Em seguida, inicie o servidor:

```bash
npm start
```

O endpoint MCP fica em `http://127.0.0.1:3333/mcp`; `/health` serve apenas para verificar se o processo está no ar. Não remova o `HOST=127.0.0.1` para o modo de túnel.

## Publicar em `mcp.g4b3r.com` com Cloudflare

Como o domínio já está na Cloudflare, o atalho é um **Cloudflare Tunnel** com hostname público. A Cloudflare fornece HTTPS e encaminha para o servidor local; não precisa configurar IP fixo, certificado ou portas no roteador. [Guia oficial de Cloudflare Tunnel](https://developers.cloudflare.com/tunnel/get-started/).

### Teste rápido com URL aleatória

Para testar sem configurar o domínio, deixe `npm start` rodando e abra outro terminal:

```bash
cloudflared tunnel --url http://127.0.0.1:3333
```

Copie o endereço `https://<nome-aleatorio>.trycloudflare.com` mostrado no terminal e use `https://<nome-aleatorio>.trycloudflare.com/mcp` como URL do servidor no ChatGPT. Quick Tunnels não exigem login nem configuração; a URL muda a cada execução e para de funcionar quando o processo `cloudflared` é encerrado. São destinados a testes. [Quick Tunnels da Cloudflare](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/).

### Executar dentro do Docker

O Compose inicia o MCP e conecta o `cloudflared` ao túnel nomeado, usando o subdomínio configurado na Cloudflare:

```bash
mkdir -p workspace
docker compose up --build
```

Antes de iniciar, adicione `CLOUDFLARE_TUNNEL_TOKEN=<token-do-tunel>` ao `.env` local. No painel Cloudflare, configure a rota pública do túnel para o subdomínio desejado e o serviço `http://mcp:3333`. O endpoint MCP será `https://<seu-subdominio>/mcp`. No ChatGPT, informe esse endereço e selecione **No authentication**. A pasta local `workspace/` é montada em `/workspace` no container. Para encerrar, pressione `Ctrl+C` ou execute `docker compose down`.

Não adicione o token real ao Git. Os valores `ACCESS_MODE` e `ENABLE_PROCESS_TOOLS` também podem ser definidos no `.env`. Se usar `ACCESS_MODE=full`, os comandos são executados dentro do container como o usuário `node`; eles acessam a pasta montada e o ambiente do container, não o sistema operacional do host.

O container usa Debian 13 Trixie com Node.js 24 (`node:24-trixie-slim`) e instala o mesmo conjunto de pacotes APT da imagem em `.docker/chat-gpt-web`: XFCE, Firefox, Git/GitHub CLI, Python/PySide6, FFmpeg, Vulkan, ferramentas de compilação e bibliotecas gráficas.

A tela gráfica do container fica disponível **somente na própria máquina** em `http://localhost:6081/vnc.html?autoconnect=true&resize=remote`. No XFCE, abra o menu Aplicativos e inicie Firefox ou outro programa instalado. A porta local 6081 é vinculada a `127.0.0.1`; ela não passa pelo túnel Cloudflare. O túnel continua servindo apenas o MCP e a interface web em `/`.

### Usar a GPU NVIDIA com o renderer

O container principal encaminha a GPU NVIDIA pelo NVIDIA Container Toolkit e
expõe os manifestos Vulkan/EGL do host. Com o container principal já iniciado:

```bash
docker compose exec mcp sh -lc 'DISPLAY= vulkaninfo --summary'
docker compose exec mcp sh -lc 'cmake -S /workspace/g4b3r-renderer -B /workspace/g4b3r-renderer/build/docker -DCMAKE_BUILD_TYPE=Release -DFUTURA_ENABLE_VALIDATION_LAYERS=OFF && cmake --build /workspace/g4b3r-renderer/build/docker --target FuturaGameEngine --parallel 2'
docker compose exec mcp sh -lc 'cd /workspace/g4b3r-renderer/build/docker/bin && ./FuturaGameEngine'
```

O primeiro comando deve listar a GPU NVIDIA. O renderer abre na tela XFCE
acessível pelo endereço noVNC acima. O host precisa ter o NVIDIA Container
Toolkit configurado; se os manifestos do driver estiverem em outros caminhos,
defina `NVIDIA_ICD_PATH` e `NVIDIA_EGL_MANIFEST` no `.env`.

1. Inicie este servidor no computador que contém os arquivos:

   ```bash
   npm start
   ```

2. No painel Cloudflare, abra **Networking → Tunnels → Create Tunnel**. Escolha `cloudflared`, selecione o sistema operacional e execute o comando de instalação exibido. Depois que o túnel ficar conectado, adicione uma rota de aplicação publicada:
   - Subdomínio: `mcp`
   - Domínio: `g4b3r.com`
   - Serviço: `http://localhost:3333`

   A URL do servidor será `https://mcp.g4b3r.com`; o endpoint MCP completo é `https://mcp.g4b3r.com/mcp`. O servidor precisa continuar rodando junto com o túnel.
3. No ChatGPT Web, abra **Plugins → + → Add custom MCP server**. Use `https://mcp.g4b3r.com/mcp`, escolha **No authentication**, aceite o aviso e crie o plugin. Instale-o e selecione-o com `@` em uma nova conversa. A conexão personalizada pode depender das permissões do plano/workspace.

Neste modo, qualquer pessoa na internet que encontrar a URL poderá chamar as ferramentas. As ferramentas de processo continuam desligadas por padrão; para habilitar terminal, defina `ENABLE_PROCESS_TOOLS=true` no `.env` e reinicie. Isso permite executar comandos como o usuário do computador.

## Alternativa: OpenAI Secure MCP Tunnel

1. Na [página de Tunnels da OpenAI Platform](https://platform.openai.com/settings/organization/tunnels), crie um túnel associado à organização da Platform e ao workspace alvo do ChatGPT. Crie também uma runtime API key restrita a **Tunnels Read + Use**.
2. Inicie este servidor no computador que contém os arquivos:

   ```bash
   npm start
   ```

3. Baixe o binário compatível do [`tunnel-client`](https://github.com/openai/tunnel-client/releases/latest). Em outro terminal, defina o ID do túnel e a runtime key. O exemplo abaixo pede a chave sem exibi-la enquanto você digita:

   ```bash
   export CONTROL_PLANE_TUNNEL_ID="tunnel_ID_CRIADO_NA_PLATFORM"
   export MCP_SERVER_URL="http://127.0.0.1:3333/mcp"
   read -rsp "Runtime API key: " CONTROL_PLANE_API_KEY; export CONTROL_PLANE_API_KEY; echo
   ./tunnel-client run
   ```

   Mantenha os dois processos em execução: o servidor MCP e `tunnel-client`.
4. No ChatGPT Web, abra **Plugins → + → Add custom MCP server**. Escolha **Tunnel**, selecione o mesmo túnel, configure **No authentication**, aceite o aviso e crie o plugin. A interface e a disponibilidade dependem das permissões do plano/workspace.
5. Instale o plugin, abra uma nova conversa, selecione-o com `@` e peça para listar arquivos. O computador só fica disponível enquanto o servidor e o túnel estiverem ativos.

O ChatGPT Web aceita OAuth ou nenhuma autenticação para custom MCP, não um Bearer estático. Para publicar um plugin reutilizável por outras contas no diretório do ChatGPT, ainda seria necessário implementar OAuth e seguir o processo de publicação. O Desktop Commander remoto também tem um serviço de relay e um agente local pareado por conta.

## Modos de acesso

Defina `ACCESS_MODE` no `.env`:

- `restricted` (padrão): as ferramentas de arquivos só acessam `WORKSPACE_ROOT`, a menos que `allowedPaths` em `ACCESS_POLICY_FILE` liste outras pastas. Caminhos adicionais precisam existir; podem ser relativos ao arquivo de política ou absolutos.
- `full`: ferramentas de arquivo aceitam caminhos absolutos de todo o sistema, e comandos usam o shell do usuário que iniciou o servidor.

O arquivo [access-policy.json](./access-policy.json) configura o modo restrito. `allowedPaths: []` usa apenas `WORKSPACE_ROOT`. Em `commands`, cada chave é o nome exato que a ferramenta `start_process` aceita; `executable` e `args` são os valores fixos executados sem shell. Exemplo: `"npm test": { "executable": "npm", "args": ["test"] }`.

Para habilitar execução de processos, use uma destas configurações no `.env` e reinicie `npm start`:

```env
# Restrito: só pastas e nomes de comando de access-policy.json
ACCESS_MODE=restricted
ENABLE_PROCESS_TOOLS=true

# Total liberdade: qualquer caminho e comando shell do usuário do servidor
ACCESS_MODE=full
ENABLE_PROCESS_TOOLS=true
```

As ferramentas de processo ficam desativadas inicialmente. Para habilitar `start_process`, `read_process_output`, `list_processes` e `kill_process`, configure `ENABLE_PROCESS_TOOLS=true`. No modo restrito, só funciona o comando declarado na política; no modo full, `start_process` aceita qualquer comando de shell. O modo full e as ferramentas de processo usam as permissões do usuário local.

## Ferramentas padrão do modo restrito

- `list_directory`, `read_file`, `write_file`, `edit_block`
- `create_directory`, `move_file`, `delete_file`, `get_file_info`, `search_files`

Esse é o conjunto anunciado pelo servidor com `ACCESS_MODE=restricted` e `ENABLE_PROCESS_TOOLS=false`. A aplicação verifica links simbólicos para evitar saídas das pastas permitidas. `edit_block` exige que o trecho apareça uma única vez. `delete_file` remove diretórios somente quando `recursive=true`.

Ao definir `ENABLE_PROCESS_TOOLS=true`, o modo restrito também anuncia os controles de processo; `start_process` só aceita os nomes definidos em `commands` no arquivo de política. No modo full, `start_process` aceita qualquer comando de shell.

## Interface web

Abra `/` no endereço do servidor para usar o painel web de arquivos. Ele permite navegar, buscar, criar, editar e excluir arquivos dentro do escopo do modo ativo. A aba de terminal aparece quando `ENABLE_PROCESS_TOOLS=true`. O endpoint MCP permanece em `/mcp`.

## Desenvolvimento

```bash
npm run dev
npm test
npm run typecheck
```

Os testes de integração iniciam o servidor com diretórios temporários e cobrem autenticação, protocolo MCP, ferramentas de arquivo, limites do modo restrito e execução no modo full.
