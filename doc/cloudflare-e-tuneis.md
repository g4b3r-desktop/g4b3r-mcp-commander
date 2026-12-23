# Cloudflare e Secure MCP Tunnel

## Publicar em `mcp.g4b3r.com` com Cloudflare

Como o domínio já está na Cloudflare, o método mais direto é um **Cloudflare Tunnel** com hostname público. A Cloudflare fornece HTTPS e encaminha as chamadas para o servidor local. Consulte o [guia oficial de Cloudflare Tunnel](https://developers.cloudflare.com/tunnel/get-started/).

### Teste rápido com URL aleatória

Com `npm start` em execução, abra outro terminal:

```bash
cloudflared tunnel --url http://127.0.0.1:3333
```

Use no ChatGPT a URL exibida pelo comando com `/mcp`, por exemplo `https://<nome-aleatorio>.trycloudflare.com/mcp`. Quick Tunnels não exigem login nem configuração; a URL muda a cada execução e para de funcionar quando o `cloudflared` é encerrado. Consulte os [Quick Tunnels da Cloudflare](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/).

### Túnel nomeado

1. Inicie o servidor no computador que contém os arquivos:

   ```bash
   npm start
   ```

2. No painel Cloudflare, abra **Networking → Tunnels → Create Tunnel**. Escolha `cloudflared`, selecione o sistema operacional e execute o comando de instalação exibido.
3. Após o túnel ficar conectado, adicione uma rota publicada:
   - Subdomínio: `mcp`
   - Domínio: `g4b3r.com`
   - Serviço: `http://localhost:3333`

   A URL pública será `https://mcp.g4b3r.com`; o endpoint MCP completo será `https://mcp.g4b3r.com/mcp`.
4. No ChatGPT Web, abra **Plugins → + → Add custom MCP server**, use o endereço `/mcp`, escolha **No authentication**, aceite o aviso e crie o plugin.

Neste modo, qualquer pessoa que descobrir a URL poderá chamar as ferramentas. As ferramentas de processo continuam desligadas por padrão; para habilitá-las, defina `ENABLE_PROCESS_TOOLS=true` no `.env`.

Se um conector do host e outro do Docker estiverem usando o mesmo túnel, consulte [Erros do Cloudflare Tunnel](./erros-cloudflare-mcp.md).

## Alternativa: OpenAI Secure MCP Tunnel

1. Na [página de Tunnels da OpenAI Platform](https://platform.openai.com/settings/organization/tunnels), crie um túnel associado à organização da Platform e ao workspace alvo do ChatGPT. Crie também uma runtime API key restrita a **Tunnels Read + Use**.
2. Inicie o servidor:

   ```bash
   npm start
   ```

3. Baixe o binário compatível do [`tunnel-client`](https://github.com/openai/tunnel-client/releases/latest). Em outro terminal, configure o ID do túnel e a chave:

   ```bash
   export CONTROL_PLANE_TUNNEL_ID="tunnel_ID_CRIADO_NA_PLATFORM"
   export MCP_SERVER_URL="http://127.0.0.1:3333/mcp"
   read -rsp "Runtime API key: " CONTROL_PLANE_API_KEY; export CONTROL_PLANE_API_KEY; echo
   ./tunnel-client run
   ```

   Mantenha o servidor MCP e o `tunnel-client` em execução.
4. No ChatGPT Web, abra **Plugins → + → Add custom MCP server**, escolha **Tunnel**, selecione o túnel criado e configure **No authentication**.
5. Instale o plugin e selecione-o com `@` em uma nova conversa. O computador só fica disponível enquanto o servidor e o túnel estiverem ativos.

O ChatGPT Web aceita OAuth ou nenhuma autenticação para custom MCP, não um Bearer estático. Para publicar um plugin reutilizável por outras contas no diretório do ChatGPT, seria necessário implementar OAuth e seguir o processo de publicação.
