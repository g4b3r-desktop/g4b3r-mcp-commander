# Ferramentas disponíveis

Este servidor anuncia ferramentas MCP somente para o endpoint `/mcp`. A
disponibilidade muda com `ACCESS_MODE`, `ENABLE_PROCESS_TOOLS` e `ENABLE_DOCKER_TOOLS`; use
`tools/list` em um cliente MCP para confirmar o conjunto ativo.

## Ferramentas de arquivos

As ferramentas abaixo existem nos modos `restricted` e `full`.

| Ferramenta | Parâmetros | Uso |
|---|---|---|
| `list_directory` | `path` (texto, padrão `.`) | Lista arquivos e diretórios e informa `directory`, `file` ou `other`. |
| `read_file` | `path`; `offset` (inteiro, padrão `0`); `length` opcional | Lê texto ou um trecho binário. |
| `write_file` | `path`; `content` | Cria um arquivo ou substitui o conteúdo existente. Cria diretórios pais. |
| `write_binary_file` | `path`; `content_base64` | Decodifica Base64 padrão e grava os bytes de qualquer formato. Limite de 100 MB. Cria diretórios pais. |
| `edit_block` | `path`; `old_text`; `new_text` | Substitui uma única ocorrência exata de texto. |
| `create_directory` | `path` | Cria uma pasta e os diretórios pais necessários. |
| `move_file` | `source`; `destination` | Move ou renomeia arquivos e diretórios. Cria diretórios pais. |
| `delete_file` | `path`; `recursive` (booleano, padrão `false`) | Exclui um arquivo. Para excluir uma pasta, use `recursive: true`. |
| `get_file_info` | `path` | Retorna tipo, tamanho, data de modificação e data de criação. |
| `search_files` | `query`; `path` (padrão `.`); `max_results` (1–1000, padrão `200`) | Busca nomes que contenham `query`, recursivamente. |
| `create_snapshot` | `paths`; `description` (opcional) | Salva cópia restaurável dos caminhos antes de alterações maiores. |
| `list_history` | `limit` (1–500, padrão `100`) | Lista comandos, snapshots, alterações e restaurações. |
| `restore_snapshot` | `snapshot_id` | Restaura o snapshot, salvando o estado atual primeiro. |

### Caminhos

- No modo `restricted`, caminhos relativos começam em `WORKSPACE_ROOT`.
  Além dele, são permitidas apenas as raízes de `allowedPaths` no arquivo
  configurado por `ACCESS_POLICY_FILE`.
- No modo `full`, caminhos absolutos podem apontar para qualquer lugar
  acessível pelo processo servidor.
- Links simbólicos que escapam da raiz permitida são rejeitados.
- `delete_file` não permite excluir a raiz permitida nem a raiz do sistema.

Exemplos:

```json
{"name":"list_directory","arguments":{"path":"SOLDIER"}}
```

```json
{"name":"read_file","arguments":{"path":"SOLDIER/rubric.txt","offset":0,"length":1000}}
```

```json
{"name":"write_binary_file","arguments":{"path":"SOLDIER/image.jpg","content_base64":"/9j/4AAQ..."}}
```

`content_base64` deve conter apenas Base64 padrão, sem o prefixo `data:...;base64,`.
O conteúdo é decodificado antes da gravação; o arquivo não recebe o texto Base64.

```json
{"name":"edit_block","arguments":{"path":"README.md","old_text":"texto antigo","new_text":"texto novo"}}
```

### Leitura de conteúdo

- Arquivos de texto UTF-8 sem bytes nulos são devolvidos como texto.
- Imagens PNG, JPEG, GIF, WebP, BMP, TIFF, AVIF e SVG são devolvidas como
  conteúdo visual MCP. Leia a imagem inteira, sem `offset` ou `length`;
  o limite é 10 MB.
- PDF, arquivos Office, arquivos compactados, áudio, vídeo e outros formatos
  binários são devolvidos em um recurso MCP com `mimeType` e Base64. Arquivos
  binários podem ser lidos em pedaços com `offset` e `length`; os pedaços
  informam o intervalo retornado. O limite padrão de cada trecho é 1 MB.

## Ferramentas de processos

As quatro ferramentas abaixo são anunciadas somente quando
`ENABLE_PROCESS_TOOLS=true`.

| Ferramenta | Parâmetros | Uso |
|---|---|---|
| `start_process` | `command`; `args` (lista, padrão `[]`); `cwd` (padrão `.`) | Inicia um processo assíncrono e retorna `process_id` e `pid`. |
| `read_process_output` | `process_id`; `clear` (booleano, padrão `false`) | Lê a saída acumulada e informa se ainda está em execução e o código de saída. |
| `list_processes` | Nenhum | Lista processos iniciados pelo servidor, com `process_id`, `pid`, estado e código de saída. |
| `kill_process` | `process_id` | Envia `SIGTERM` ao processo. |

A saída retida por processo é limitada a 256 KB. Use `clear: true` após ler
partes da saída para reduzir o acumulado.

Com `ENABLE_DOCKER_TOOLS=true`, também é anunciada `docker_compose`, com
`action` (`status`, `logs`, `start`, `stop`, `restart` ou `rebuild`),
`services` opcional e `tail` para limitar logs. Ela controla o projeto indicado
por `DOCKER_COMPOSE_PROJECT_DIR`, `DOCKER_COMPOSE_FILE` e
`DOCKER_COMPOSE_PROJECT_NAME`, incluindo o overlay de controle quando
`DOCKER_COMPOSE_OVERRIDE_FILE` estiver definido.

### Política no modo `restricted`

Em `restricted`, `command` deve ser exatamente uma chave de `commands` em
`access-policy.json`. O servidor executa `executable` e `args` sem shell.
Argumentos extras enviados pelo MCP só são permitidos quando
`allowArgs: true`.

Exemplo da política atual:

```json
{
  "commands": {
    "node version": {
      "executable": "node",
      "args": ["--version"]
    },
    "npm test": {
      "executable": "npm",
      "args": ["test"]
    },
    "npm": {
      "executable": "npm",
      "allowArgs": true
    },
    "pip": {
      "executable": "/opt/venv/bin/pip",
      "allowArgs": true
    },
    "blender": {
      "executable": "/opt/blender/blender",
      "allowArgs": true
    }
  }
}
```

No modo restrito:

- `cwd` continua sujeito às raízes permitidas.
- `npm` e `pip` aceitam argumentos para instalar dependências no workspace ou no ambiente virtual persistente.
- `blender` aceita os argumentos passados em `args`.
- Comandos não definidos em `commands` são recusados.

Exemplos MCP:

```json
{"name":"start_process","arguments":{"command":"node version","cwd":"."}}
```

```json
{"name":"start_process","arguments":{"command":"blender","args":["--version"],"cwd":"."}}
```

```json
{"name":"start_process","arguments":{"command":"blender","args":["--background","scene.blend","--python","script.py"],"cwd":"."}}
```

Leia a saída e monitore o processo:

```json
{"name":"read_process_output","arguments":{"process_id":"<id>","clear":false}}
```

### Comportamento no modo `full`

No modo `full`, `command` pode ser um comando ou expressão de shell e é
executado com o shell do usuário que iniciou o servidor. A lista `args` da
chamada não é incorporada pelo processo atual; para passar argumentos, inclua
os componentes no campo `command`. O modo `full` não limita caminhos nem
comandos, portanto use-o somente em ambiente confiável.

Exemplo:

```json
{"name":"start_process","arguments":{"command":"npm test","cwd":"."}}
```

## Blender

O Compose monta `BLENDER_INSTALL_DIR` em `/opt/blender`, somente leitura.
Scripts e arquivos de cena podem ser gravados em `/workspace`, que é o
`WORKSPACE_ROOT` usado pelos containers.

Para renderizar ou executar scripts em segundo plano:

```json
{"name":"start_process","arguments":{"command":"blender","args":["--background","SOLDIER/brazilian soldier-FULL-V2-MIXAMO.glb","--python","SOLDIER/analyze_geom.py"],"cwd":"."}}
```

Sem `--background`, o Blender pode abrir a interface gráfica da sessão do
container. A sessão gráfica fica disponível em
`http://localhost:6081/vnc.html?autoconnect=true&resize=remote`.

## Interface web

A página `/` usa as mesmas regras do servidor MCP e oferece:

- navegação e busca de arquivos;
- criação de arquivos e diretórios;
- edição e salvamento de texto;
- exclusão de arquivos e diretórios;
- terminal de processos, quando `ENABLE_PROCESS_TOOLS=true`.

Os endpoints auxiliares são `/health` para estado e modo ativo e `/mcp` para
chamadas MCP. Reinicie `npm start` depois de alterar `.env`,
`access-policy.json` ou `WORKSPACE_ROOT`.
