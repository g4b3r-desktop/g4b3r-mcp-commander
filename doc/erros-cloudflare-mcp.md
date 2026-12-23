# Erros do Cloudflare Tunnel com o MCP

## Dois conectores ativos para o mesmo túnel

### Sintomas

- O MCP fica intermitente: algumas chamadas funcionam e outras falham com `UNAVAILABLE`, `Connection failed` ou erro interno.
- Os logs do Cloudflare Tunnel mostram `Unable to reach the origin service` e `connect: connection refused` para `127.0.0.1:3333`.
- O painel Cloudflare mostra dois conectores para o mesmo túnel: um chamado `server-OptiPlex-790` e outro com o nome/ID do container, como `e5ba33fce824`.
- `curl http://127.0.0.1:3333/mcp` executado no host falha, embora o container MCP esteja ativo.

### Causa

Há duas instâncias do `cloudflared` usando o mesmo túnel:

1. Uma instalada no Linux e iniciada pelo `systemd`.
2. Outra iniciada pelo Docker Compose junto ao container MCP.

Cada instância aparece como um conector/replica separado no Cloudflare. Se ambas estiverem ativas, o tráfego pode chegar a qualquer uma delas.

No Compose deste projeto, o serviço `cloudflared` usa `network_mode: "service:mcp"`. Assim, `localhost:3333` para esse `cloudflared` aponta para o MCP no mesmo namespace de rede. Já o `cloudflared` do host interpreta `localhost:3333` como a porta 3333 do próprio host. Como o Compose não publica a porta 3333 no host, esse conector recebe `connection refused` e pode causar falhas intermitentes.

O `docker compose ps` normalmente mostra `3333/tcp` sem um mapeamento para o host. Isso é esperado nessa configuração. O teste abaixo, executado no host, também pode falhar sem indicar que o MCP está parado:

```bash
curl -i http://127.0.0.1:3333/mcp
```

A porta `6081` publicada pelo Compose é para a interface web; ela não é o endpoint MCP.

### Solução para usar somente o conector do Docker

Pare e desative o serviço do host:

```bash
sudo systemctl disable --now cloudflared.service
```

Confirme que a unidade não está ativa nem habilitada para iniciar automaticamente:

```bash
systemctl is-active cloudflared.service
systemctl is-enabled cloudflared.service
```

Os resultados esperados são `inactive` e `disabled`. Em seguida, confirme que os serviços do Compose continuam ativos:

```bash
docker compose ps
```

O container `mcp` e o container `cloudflared` devem aparecer como `Up`. A rota pública do túnel deve apontar para o serviço MCP na porta `3333`, acessível pelo `cloudflared` do Compose.

### Verificação se a chamada MCP ainda falhar

Logo após reproduzir a falha, confira os logs recentes:

```bash
docker compose logs --since=2m mcp cloudflared
```

Procure mensagens de inicialização do MCP, conexões do túnel registradas e erros de acesso à origem. Compare também o horário com os logs do túnel no painel Cloudflare.

### Resultado deste incidente

- A unidade `cloudflared.service` do host estava habilitada, mas já se encontrava parada.
- A inicialização automática da unidade foi desativada; ela ficou `inactive` e `disabled`.
- Os containers `mcp` e `cloudflared` do Compose permaneceram ativos.
- O erro no teste `curl` feito no host foi explicado pela ausência de publicação da porta `3333` no host; esse teste não comprova falha do MCP dentro do Docker.

### Referências

- [Cloudflare Tunnel: conceitos, conectores e réplicas](https://developers.cloudflare.com/tunnel/concepts/)
- Configuração Compose do projeto: [`docker-compose.yml`](../docker-compose.yml)
