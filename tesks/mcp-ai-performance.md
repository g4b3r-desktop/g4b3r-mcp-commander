# Tarefas: melhorar o uso do MCP pelas IAs

Objetivo: ajudar os modelos a escolher ferramentas corretamente, enviar argumentos válidos, usar menos chamadas e receber respostas menores.

## Prioridade 1 — Medir o desempenho atual

- [ ] Definir um conjunto pequeno de tarefas reais para arquivos, processos e Docker.
- [ ] Registrar conclusão, escolha de ferramenta, validade dos argumentos, número de chamadas e latência.
- [ ] Repetir o mesmo conjunto após cada melhoria e comparar os resultados.

**Concluído quando:** houver uma referência reproduzível para comparar alterações sem depender de impressões.

## Prioridade 2 — Melhorar descrições e parâmetros das ferramentas

- [ ] Explicar em linguagem direta o propósito e quando usar cada ferramenta.
- [ ] Documentar limites, valores padrão e formato dos resultados.
- [ ] Adicionar descrições aos parâmetros dos schemas, incluindo filtros e limites de busca.
- [ ] Manter descrições compactas e conferir cada afirmação com o comportamento implementado.

**Concluído quando:** as chamadas mais comuns puderem ser escolhidas e montadas sem adivinhar formato ou limites.

## Prioridade 3 — Reduzir e paginar respostas

- [ ] Usar respostas compactas quando o resultado for JSON.
- [ ] Adicionar paginação às listagens de diretórios e histórico.
- [ ] Manter limites explícitos para resultados e bytes retornados.
- [ ] Avaliar `resource_link` para conteúdo grande, evitando incluí-lo inteiro na resposta da ferramenta.

**Concluído quando:** resultados grandes puderem ser consultados por partes sem perder contexto nem exceder limites de resposta.

## Prioridade 4 — Definir schemas de saída MCP

- [ ] Declarar `outputSchema` para ferramentas que devolvem objetos ou listas previsíveis.
- [ ] Devolver `structuredContent` compatível com o schema.
- [ ] Evitar duplicar o mesmo conteúdo em blocos de texto e JSON estruturado sem necessidade.
- [ ] Conferir compatibilidade com os clientes MCP suportados pelo projeto.

**Concluído quando:** clientes puderem validar e consumir resultados estruturados e o modelo continuar recebendo informação suficiente.

## Prioridade 5 — Criar fluxos compostos úteis

- [ ] Medir se `search_file_contents` reduz chamadas de busca seguidas de leitura manual.
- [ ] Identificar outros fluxos repetidos que possam ser resolvidos numa chamada limitada e previsível.
- [ ] Implementar apenas fluxos com ganho observado de chamadas ou taxa de conclusão.

**Concluído quando:** cada ferramenta composta reduzir etapas em tarefas reais sem aumentar ambiguidades.

## Prioridade 6 — Progresso e cancelamento

- [ ] Identificar operações que podem ultrapassar o tempo normal de uma chamada MCP.
- [ ] Enviar notificações de progresso nas operações demoradas.
- [ ] Respeitar cancelamento do cliente e interromper o trabalho associado.

**Concluído quando:** o cliente puder acompanhar e cancelar operações demoradas sem deixar trabalho órfão.

## Ordem sugerida

Medir → revisar descrições e parâmetros → reduzir/paginar resultados → schemas de saída → fluxos compostos → progresso/cancelamento.

## Andamento conhecido

- [ ] `search_file_contents` foi iniciado no workspace como primeira ferramenta composta de busca com trechos de linha; ainda precisa ser validado com tarefas reais e integrado ao histórico Git.
