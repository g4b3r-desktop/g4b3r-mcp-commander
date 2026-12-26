# Modos de acesso e ferramentas

## Modos de acesso

Defina `ACCESS_MODE` no `.env`:

- `restricted` (padrão): as ferramentas de arquivos só acessam `WORKSPACE_ROOT`, exceto os caminhos listados em `allowedPaths` em `ACCESS_POLICY_FILE`.
- `full`: ferramentas de arquivo aceitam caminhos absolutos de todo o sistema, e comandos usam o shell do usuário que iniciou o servidor.

O arquivo [access-policy.json](../access-policy.json) configura o modo restrito. `allowedPaths: []` usa apenas `WORKSPACE_ROOT`. Caminhos adicionais precisam existir e podem ser relativos ao arquivo de política ou absolutos.

Em `commands`, cada chave é o nome exato aceito pela ferramenta `start_process`. `executable` e `args` são executados sem shell. `allowArgs: true` permite argumentos enviados na chamada MCP para aquele comando.

Exemplo:

```json
"pip": {
  "executable": "/workspace/.venv/bin/pip",
  "allowArgs": true
}
```

Para habilitar execução de processos:

```env
# Restrito: somente pastas e nomes de comando da política
ACCESS_MODE=restricted
ENABLE_PROCESS_TOOLS=true

# Liberdade total: qualquer caminho e comando shell
ACCESS_MODE=full
ENABLE_PROCESS_TOOLS=true
```

No modo restrito, `start_process` só aceita os nomes definidos em `commands`. No modo full, aceita qualquer comando de shell com as permissões do usuário local. Reinicie `npm start` após alterar o `.env`.

## Ferramentas padrão do modo restrito

- `list_directory`, `read_file`, `write_file`, `write_binary_file`, `begin_binary_write`, `write_binary_chunk`, `cancel_binary_write`, `edit_block`
- `create_directory`, `move_file`, `delete_file`, `get_file_info`, `search_files`, `search_file_contents`

Esse é o conjunto anunciado com `ACCESS_MODE=restricted` e `ENABLE_PROCESS_TOOLS=false`. O servidor verifica links simbólicos para evitar saídas das pastas permitidas. `edit_block` exige que o trecho apareça uma única vez. `delete_file` remove diretórios somente quando `recursive=true`.

`read_file` lê texto, envia imagens comuns como conteúdo visual MCP e retorna outros arquivos binários como recursos MCP. Arquivos binários maiores que 1 MB são entregues em trechos com `offset` e `length`; imagens são enviadas inteiras até 10 MB.

`write_binary_file` recebe Base64 padrão, decodifica e grava bytes sem conversão de texto. Aceita qualquer formato de arquivo até 100 MB por chamada e cria snapshots e registros de auditoria como as demais ferramentas de escrita.

Para clientes que não aceitam um argumento Base64 tão grande, `begin_binary_write`,
`write_binary_chunk` e `cancel_binary_write` transferem o conteúdo em partes de até
64.000 caracteres e só publicam o arquivo depois de validar a transferência completa.

`search_file_contents` procura texto literal em arquivos UTF-8. Aceita filtro de extensões,
diretórios ignorados, distinção entre maiúsculas/minúsculas e limites configuráveis de
resultados e bytes lidos.

Ao definir `ENABLE_PROCESS_TOOLS=true`, o servidor anuncia `start_process`, `read_process_output`, `list_processes` e `kill_process`.

Comandos npm e pip também estão na política padrão. No modo restrito, use `start_process` com `command: "npm"` e `args` como `["install", "pacote"]`, ou `command: "pip"` e `args` como `["install", "pacote"]`. O npm instala dependências do projeto no workspace; o pip usa `/workspace/.venv`. Esse ambiente é criado na primeira inicialização e persiste na pasta `workspace/.venv` do host; os pacotes npm globais em `$HOME` continuam no volume nomeado.

## Histórico, snapshots e restauração

As ferramentas de escrita, edição, criação, movimentação e exclusão criam snapshots automáticos antes da mudança. Os snapshots e o histórico ficam no volume persistente `commander-state`, montado em `/var/lib/commander`.

- `create_snapshot`: cria snapshot manual de um ou mais caminhos autorizados; arquivos e diretórios podem ser incluídos. O limite padrão é 25 MB por operação e pode ser alterado por `SNAPSHOT_MAX_BYTES`.
- `list_history`: mostra até 100 registros recentes de comandos, snapshots, mudanças e restaurações.
- `restore_snapshot`: restaura os caminhos do snapshot e, antes disso, cria outro snapshot para que a restauração também possa ser desfeita.

Exemplos de argumentos MCP:

```json
{"name":"create_snapshot","arguments":{"paths":["projeto"],"description":"Antes de atualizar dependências"}}
```

```json
{"name":"restore_snapshot","arguments":{"snapshot_id":"<id listado no histórico>"}}
```

O arquivo de auditoria é `/var/lib/commander/audit.jsonl`. O volume mantém os 100 snapshots mais recentes por padrão (`SNAPSHOT_RETENTION`). Exclua o volume `commander-state` somente quando quiser apagar também snapshots e histórico.

Snapshots cobrem os arquivos e diretórios passados às ferramentas de arquivo. Comandos e ações Compose ficam registrados no histórico, mas seus efeitos (como pacotes instalados ou containers recriados) não são revertidos por `restore_snapshot`.

## Controle de Docker Compose

O controle do Docker é independente de `ACCESS_MODE` e `ENABLE_PROCESS_TOOLS`. Para habilitá-lo, inicie o Compose com `docker-compose.docker-control.yml` ou use `desktop-commander start --docker-control`. A ferramenta MCP `docker_compose` aceita as ações `status`, `logs`, `start`, `stop`, `restart` e `rebuild`, com uma lista opcional de serviços.

O overlay monta o socket do Docker e o diretório do projeto somente para leitura no mesmo caminho absoluto usado no host, pois o daemon resolve os caminhos de bind mounts no host. O comando `desktop-commander` configura isso automaticamente. Em uso manual, exporte `PROJECT_DIR` com o caminho absoluto do checkout e defina `DOCKER_SOCKET_GID` com o resultado de `stat -c '%g' /var/run/docker.sock`. O projeto dentro do container usa `COMPOSE_PROJECT_NAME` para controlar os mesmos serviços iniciados no host.

Exemplo manual:

```bash
export PROJECT_DIR="$PWD"
export DOCKER_SOCKET_GID="$(stat -c '%g' /var/run/docker.sock)"
docker compose -f docker-compose.yml -f docker-compose.docker-control.yml up --build
```

Montar `/var/run/docker.sock` concede ao container capacidade ampla de controlar o Docker do host, inclusive criar containers com acesso aos arquivos do host. Mantenha `ENABLE_DOCKER_TOOLS=false` e não use o overlay de controle quando essa capacidade não for necessária. As chamadas feitas pela ferramenta também entram no histórico.

Reiniciar ou reconstruir o serviço `mcp` pode interromper a chamada que iniciou a operação; depois, confira a conexão MCP novamente.

## Blender no container

O Compose monta `BLENDER_INSTALL_DIR` em `/opt/blender`, somente leitura. Com `ENABLE_PROCESS_TOOLS=true`, a política restrita disponibiliza o comando `blender`.

Exemplos de argumentos MCP:

```text
args: ["--version"]
args: ["--background", "scene.blend", "--python", "script.py"]
```

Os arquivos de cena e scripts devem estar no workspace montado em `/workspace`. Sem `--background`, o Blender abre na sessão gráfica acessível pelo noVNC em `http://localhost:6081/vnc.html?autoconnect=true&resize=remote`.

## Interface web

Abra `/` no endereço do servidor para usar o painel web de arquivos. Ele permite navegar, buscar, criar, editar e excluir arquivos dentro do escopo ativo. A aba de terminal aparece quando `ENABLE_PROCESS_TOOLS=true`. O endpoint MCP permanece em `/mcp`.
