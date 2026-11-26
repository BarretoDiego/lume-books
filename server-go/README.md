# Lume Books · servidor Go

`cmd/lume-books` é o processo único do Lume Books e substitui `node server/index.mjs`.
Ele abre as mesmas duas portas, com as mesmas variáveis de ambiente:

| Porta | Variável | Endereço | Atende |
|---|---|---|---|
| 4317 | `PORT` | `127.0.0.1` | aplicação: PWA, API, arquivos, áudio, Xteink, OPDS, descoberta |
| 4318 | `BIBLIOTECA_SYNC_PORT` | `0.0.0.0` (`BIBLIOTECA_KOSYNC_HOST`) | KOSync nativo e portal público autenticado (túnel) |

O portal da porta 4318 autentica (Basic de administração, cookie de sessão ou KOSync)
e encaminha o restante à aplicação dentro do processo, sem rede, com a mesma
reescrita do antigo proxy: remove `Authorization`, `Origin` e um
`X-Biblioteca-Upstream` vindo do cliente, envia a chave interna quando há login e
oculta os dados pessoais das leituras anônimas. Todas as escritas de cada arquivo
de estado passam por um único escritor com trava compartilhada (acompanhamento,
projeção KOSync, posições, leitor, áudio e Xteink).

```sh
npm run build:server          # server-go/dist/lume-books
npm start                     # inicia o servidor Go
npm run start:node            # hub Node, mantido para retorno
```

`DEPLOY.md` descreve a unit systemd, a troca e o retorno ao Node.

## Rotas

Todas as rotas de `server/index.mjs` são atendidas em Go:

- descoberta: `/.well-known/suite-service.json`, `/healthz`;
- sessão: `/api/access`, `/api/session` (POST/DELETE), aceitando os cookies já emitidos pelo Node;
- catálogo e acompanhamento: `/api/catalog`, `PATCH /api/books/:id`, `GET|PUT /api/backup`;
- arquivos: `/api/files/:id` (anexo, PDF em linha, `Range`), `/api/covers/:id`, `/covers/*.{jpg,png,webp}`, `/api/offline/technical/{all,epub,pdf}.zip`;
- OPDS: `/opds`, `/opds/epub`, `/opds/search.xml`;
- leitor: `PATCH /api/reader/settings`, `GET|PUT /api/reader/backup`, `GET|PATCH /api/reader/books/:id`;
- sincronização web: `/api/sync/config`, `/api/sync/backup`, `GET|POST /api/sync/books/:id`;
- áudio: `/api/audio/samples`, `/api/audio/samples/:voz.wav`, `POST /api/audio/voices/:voz`, `GET|POST /api/audio/books/:id`, `/api/audio/stream/...m4a`;
- Xteink: `/api/xteink`, `/api/xteink/info`, `/api/xteink/firmware/:id`, `PATCH /api/xteink/profile`, `POST /api/xteink/{probe,catalog,jobs}`, `DELETE /api/xteink/jobs/:id`, `/api/xteink/jobs/:id/{file,preview,cancel}`;
- simulador: `/api/simulator`, `/simulator-assets/*` e os cabeçalhos isolados de `/simulador`;
- PWA estática de `dist/` com retorno SPA para `index.html`;
- KOSync: `/healthcheck`, `/users/auth`, `/users/create`, `/syncs/progress` (também sob `/api`).

Não há mais retorno ao hub Node. Casos de catálogo antes repassados ao Node
retornam agora a mesma mensagem de validação do hub.

### Subprocessos mantidos

Duas etapas continuam em Python e são chamadas pelo Go com os mesmos argumentos,
variáveis e limites do hub:

- narração e alinhamento: `BIBLIOTECA_AUDIO_PYTHON` (padrão `.tools/audio-venv/bin/python`) `scripts/audio-worker.py <job.json>`, com `PHONEMIZER_ESPEAK_LIBRARY` e as demais variáveis do ambiente (Speaches, ffmpeg, Whisper); uma tarefa por vez, sem limite de tempo;
- Xteink: `.tools/xteink-venv/bin/python scripts/xteink-prepare.py --check` (6 s, resultado guardado) e `... <plano.json>` para pacotes e PDF→XTC, cancelável.

A extração do índice de texto do EPUB para o áudio foi portada para Go e produz o
mesmo `index.json` (mesma normalização de `shared/text-locator.mjs`, offsets em
UTF-16). `server/bibliography.mjs` não faz parte do servidor: é usado apenas por
`scripts/build-metadata.mjs` e continua em Node.

## Variáveis exclusivas do Go

| Variável | Uso |
|---|---|
| `BIBLIOTECA_APP_ROOT` | checkout da aplicação; padrão: `server-go/dist/../..` ou o diretório atual |
| `BIBLIOTECA_STATE_FILE` | cópia de teste do estado, com os nomes derivados de `createApp({stateFile})`; não use em produção |
| `BIBLIOTECA_READER_STATE_FILE` | arquivo do leitor, como `readerStateFile` |
| `BIBLIOTECA_SYNC_ENABLED=0` | sem porta KOSync, como `createApp({enableSync:false})` |
| `BIBLIOTECA_READY_JSON=1` | imprime `{"url","syncPort"}` em uma linha ao iniciar (testes) |
| `BIBLIOTECA_QUIET=1` | sem registros de inicialização |

`cmd/kosync` continua disponível para o modo híbrido antigo
(`BIBLIOTECA_KOSYNC_IMPLEMENTATION=go` no hub Node) e para o retorno.

## Verificação

```sh
npm run test:go        # go test -race ./... (travessia de caminhos, autenticação, escritores concorrentes)
npm test               # testes de servidor contra o binário Go
npm run test:node-runtime   # os mesmos testes contra o hub Node
npm run test:parity    # Node × Go, rota por rota
```

`server-go/test/hub-parity.mjs` inicia o hub Node e o servidor Go com cópias do
mesmo acervo e estado, envia 178 requisições às duas portas (rotas públicas e
autenticadas, `Range` válidos, sufixos, abertos, inválidos e múltiplos, travessia,
`Host` e `Origin` estranhos, escritas anônimas, conflitos de revisão, KOSync nativo,
login) e compara status, cabeçalhos relevantes e corpo, depois os arquivos de estado
gravados e o índice de áudio. Datas, carimbos de tempo, portas e o `mtime` das cópias
são normalizados.

### Diferenças conhecidas

- Alvo de requisição com escape percentual inválido (`/%zz.js`): o `net/http`
  responde 400 antes de qualquer rota; o hub respondia 500 `URI malformed`.
- Ordem das chaves em respostas e arquivos JSON (o conteúdo é igual).
- Com vários ajustes inválidos de uma vez (`/api/reader/settings`, backup do leitor),
  a mensagem se refere ao primeiro campo em ordem alfabética, não na ordem do JSON.
- Fontes do catálogo com URLs exóticas usam uma aproximação do analisador WHATWG
  (hosts IDN não são convertidos para punycode). IPs do Xteink com zeros à esquerda
  não são reinterpretados como octal.
- Corpos `null` em rotas que esperam objeto falham com 500 como no hub, com texto de
  erro equivalente, não idêntico; falhas ao iniciar subprocessos também.
- XHTML malformado no índice de áudio: tags descasadas falham nos dois; outras
  malformações podem ser tratadas de forma diferente. A tabela de entidades é a do HTML4.
- Linhas malformadas do catálogo legado (README/TSV) são rejeitadas com
  "Catálogo inconsistente", em vez de gerar IDs `NaN`.

## Desempenho

`npm run bench:server` (`server-go/test/bench.mjs`): acervo sintético com 300 obras,
400 requisições por rota com concorrência 8, cada servidor em processo próprio,
catálogo autenticado, OPDS anônimo e arquivo com `Range` de 64 KiB. Mac arm64,
Node v25.9.0, Go 1.27, com a máquina ocupada por outros processos (load average ≈ 45–50),
o que infla as latências absolutas dos dois lados.

| Execução | Servidor | RSS ocioso (MiB) | RSS após carga (MiB) | `/api/catalog` p50 / p95 (ms) | `/opds/epub` p50 / p95 (ms) | `/api/files` Range p50 / p95 (ms) |
|---|---|---|---|---|---|---|
| 1 | Node | 71.1 | 206.4 | 620.0 / 1070.9 | 454.4 / 929.7 | 491.4 / 813.9 |
| 1 | Go | 7.9 | 44.3 | 545.0 / 968.7 | 301.5 / 661.2 | 22.8 / 82.9 |
| 2 | Node | 71.2 | 194.4 | 658.0 / 1331.7 | 416.6 / 793.4 | 483.1 / 1110.7 |
| 2 | Go | 7.8 | 50.6 | 235.6 / 475.7 | 209.0 / 401.5 | 16.4 / 55.7 |

O Go usa ~9× menos memória ociosa e ~4× menos após a carga. Nas rotas de arquivo ele
enriquece apenas a obra pedida (o resultado da obra é o mesmo), em vez de todo o catálogo.
