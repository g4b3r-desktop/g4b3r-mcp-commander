# Desktop Commander para ChatGPT Web

Servidor MCP local com ferramentas de arquivos e processos inspiradas no Desktop Commander. Para usar o ChatGPT Web com os arquivos e programas deste computador, o servidor e o `tunnel-client` ficam rodando localmente e o Secure MCP Tunnel encaminha as chamadas. Assim, não é preciso abrir uma porta de entrada na rede. O projeto ainda não é um serviço público com login e pareamento de múltiplos computadores como o Desktop Commander oficial.

## Início rápido

```bash
npm install
cp .env.example .env
npm start
```

O endpoint MCP fica em `http://127.0.0.1:3333/mcp`. Para o ChatGPT Web, configure um túnel local ou publique o servidor por HTTPS.

## Documentação

- [Índice completo da documentação](./doc/index.md)
- [Instalação e configuração inicial](./doc/instalacao.md)
- [Docker, display, áudio e GPU NVIDIA](./doc/docker-e-gpu.md)
- [Cloudflare e Secure MCP Tunnel](./doc/cloudflare-e-tuneis.md)
- [Autenticação OAuth com Auth0](./doc/autenticacao-oauth.md)
- [Modos de acesso e ferramentas](./doc/acesso-e-ferramentas.md)
- [Histórico, snapshots e controle do Docker](./doc/acesso-e-ferramentas.md#histórico-snapshots-e-restauração)
- [Catálogo das ferramentas disponíveis](./doc/ferramentas-disponiveis.md)
- [Desenvolvimento e testes](./doc/desenvolvimento.md)
- [Infraestrutura para testes de aceite](./doc/aceite-infraestrutura.md)
- [Erros do Cloudflare Tunnel](./doc/erros-cloudflare-mcp.md)

Consulte o [guia de instalação](./doc/instalacao.md) para os requisitos e o comando `desktop-commander`. Use o [guia de Docker](./doc/docker-e-gpu.md) para executar a interface gráfica, áudio e GPU no container. A [documentação de túneis](./doc/cloudflare-e-tuneis.md) explica a publicação no ChatGPT Web.
