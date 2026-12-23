# Infraestrutura para testes de aceite

O ambiente opcional abaixo disponibiliza os serviços reais PostgreSQL 17 e Redis 7, além de um container Python com os clientes `psycopg` e `redis-py`. O volume de checkpoints usa um export NFS externo em modo de leitura e escrita.

## Pré-requisitos

- Docker Engine e Docker Compose v2.
- Um servidor NFS acessível por todos os hosts que participarão do aceite.
- Um export NFSv4.1 com permissões de leitura e escrita para os containers.
- Definir no `.env` `ACCEPTANCE_POSTGRES_PASSWORD`, `CHECKPOINTS_NFS_SERVER` e `CHECKPOINTS_NFS_EXPORT`. A exportação deve ser informada como caminho, por exemplo `/exports/checkpoints`.

PostgreSQL e Redis ficam apenas na rede interna do Compose e não publicam portas no host. O cliente Python recebe `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `PGPASSWORD`, `REDIS_URL` e `CHECKPOINTS_DIR` no ambiente.

Para fazer o `docker/start-desktop.sh` aguardar os serviços e validar uma operação de leitura e escrita no volume antes de iniciar o MCP, defina `CHECK_ACCEPTANCE_DEPENDENCIES=true` e forneça as variáveis de conexão acima ao container. A verificação tem timeout de 60 segundos; sem essa opção, o início do desktop não depende desses serviços.

## Iniciar a infraestrutura

```bash
docker compose -f docker-compose.acceptance.yml up --build -d
docker compose -f docker-compose.acceptance.yml exec acceptance-client python -c 'import psycopg, redis; print("clientes disponíveis")'
```

Os pacotes Python estão em [requirements-acceptance.txt](../requirements-acceptance.txt). `psycopg[binary]` instala o driver Psycopg 3 com bibliotecas cliente incluídas; `redis` é o pacote oficial do redis-py.

## Validar o NFS entre hosts

Cada host do aceite precisa montar o mesmo servidor e export NFS no volume `checkpoints_rwx`. Um teste local de escrita não comprova que dois hosts compartilham o mesmo armazenamento. Para validar o requisito RWX, grave um arquivo usando `CHECKPOINTS_DIR` em um host e confirme que ele aparece e pode ser alterado por outro host, verificando também as permissões do UID usado pelo container.

```bash
docker compose -f docker-compose.acceptance.yml exec acceptance-client sh -lc 'id; touch "$CHECKPOINTS_DIR/.rwx-check"; ls -l "$CHECKPOINTS_DIR/.rwx-check"'
```

Encerre a infraestrutura preservando os dados PostgreSQL com:

```bash
docker compose -f docker-compose.acceptance.yml down
```

Use `down -v` somente quando quiser remover também o banco de dados local do aceite.
