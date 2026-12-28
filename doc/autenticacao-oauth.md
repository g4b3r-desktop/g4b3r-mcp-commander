# OAuth remoto com Auth0

O servidor pode validar access tokens JWT do Auth0 no endpoint MCP. A validação
usa JWKS remoto e exige assinatura RS256, `iss`, `aud` e expiração válidos.
Quando OAuth está ativo, o servidor publica Protected Resource Metadata para
clientes MCP e exige Bearer token em toda chamada a `/mcp`.

## Configurar o Auth0

1. No Auth0, crie uma API com assinatura **RS256** e use como **Identifier** a
   URL MCP pública completa, por exemplo `https://mcp.example.com/mcp`. Esse
   será também o valor de `AUTH0_AUDIENCE`.
2. Configure a audiência padrão do tenant para essa API. Isso é necessário
   para clientes que enviam o parâmetro MCP `resource`, mas não o parâmetro
   Auth0 `audience`.
3. Configure acesso à API para os clientes de terceiros. O DCR do Auth0 é
   desabilitado por padrão; habilite-o somente se o cliente escolhido precisar
   registrar-se dinamicamente. O DCR aberto permite que qualquer pessoa crie
   aplicações no tenant. Configure também permissões padrão para aplicativos
   de terceiros e uma conexão de login adequada.
4. Configure a URL de callback permitida se usar um OAuth Client definido pelo
   usuário. Para ChatGPT, registre exatamente a callback mostrada na tela do
   conector. Não compartilhe client secrets no chat ou no repositório.

## Configurar o servidor

No `.env` do servidor, defina os três valores:

```dotenv
AUTH0_ISSUER=https://SEU_TENANT.us.auth0.com/
AUTH0_AUDIENCE=https://mcp.example.com/mcp
MCP_PUBLIC_URL=https://mcp.example.com/mcp
```

Use o domínio exato escolhido no Auth0, incluindo barra final no issuer. `MCP_PUBLIC_URL`
deve ser a URL HTTPS pública que os clientes usam, terminada em `/mcp`. Reinicie
o servidor e confirme que `https://mcp.example.com/.well-known/oauth-protected-resource/mcp`
retorna o emissor Auth0 e a URL do recurso.

Sem os três valores, o servidor mantém o modo de autenticação anterior. Não
publique um servidor com acesso `full` antes de configurar e testar OAuth. Quando
OAuth está configurado, `MCP_API_TOKEN` não pode ser definido ao mesmo tempo.

## Configurar clientes

Escolha OAuth no ChatGPT. Use o OAuth Client definido pelo usuário com as URLs
de autorização e token descobertas pelo Auth0, ou use DCR se estiver habilitado
no tenant. O endpoint DCR do Auth0 é `https://SEU_TENANT.us.auth0.com/oidc/register`.
O endpoint de metadados OIDC é
`https://SEU_TENANT.us.auth0.com/.well-known/openid-configuration`.

Clientes MCP devem suportar OAuth HTTP, Protected Resource Metadata e o fluxo
Authorization Code com PKCE para usar essa integração. Gemini CLI e integrações
de API com MCP remoto podem ser configurados dessa forma; isso não implica
suporte OAuth MCP no aplicativo Gemini de consumo nem em todos os produtos Claude.
Confirme o suporte e as limitações do produto específico antes de publicar o
endpoint.

## Limites de segurança

O token é aceito para o MCP inteiro; os escopos do Auth0 não restringem
individualmente ferramentas ou comandos. Com `ACCESS_MODE=full` e ferramentas
de processo ativas, uma chamada autorizada pode executar comandos e acessar
arquivos disponíveis ao processo do Debian. Conceda acesso somente às contas e
clientes confiáveis, mantenha Docker desativado se não for necessário e prefira
`ACCESS_MODE=restricted` quando possível.
