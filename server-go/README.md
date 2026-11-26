# Lume Books · KOSync Go

Porta o protocolo nativo KOSync, a persistência do progresso com timestamps
monotônicos, o digest parcial de arquivos e aliases por nome, a projeção do
status do leitor no catálogo e o gateway HTTP de acesso público e privado.

Valide a compatibilidade com estado e cookies gerados pela versão Node a
partir da raiz do checkout:

```sh
npm ci
node --test server-go/test/kosync-parity.mjs
```

Para iniciar o candidato com uma cópia das preferências e do acervo:

```sh
go -C server-go build -o dist/kosync ./cmd/kosync
BIBLIOTECA_STATE_FILE=/copia/estado.json BIBLIOTECA_LIBRARY_ROOT=/copia/acervo \
  BIBLIOTECA_SYNC_PORT=0 server-go/dist/kosync
```

Por padrão o candidato escuta em loopback e lê o mesmo formato de
`estado.json.sync.json` e `estado.json.sync-config.json`. A porta com valor
`0` é escolhida pelo sistema e aparece no log. O gateway web pode apontar para
uma origem HTTP por `BIBLIOTECA_KOSYNC_PROXY`.

O comando normal do Lume Books continua usando o hub Node. Use cópias de
teste para o candidato, pois o escritor Node e o escritor Go têm exclusão
mútua dentro de cada processo. O corte do hub depende da migração e validação dos fluxos de catálogo,
leitor, áudio, Kokoro, Xteink e PWA.

## Integração com o hub atual

Para exercitar KOSync Go com a PWA e o hub Node, compile o candidato na pasta
`server-go/dist` conforme acima e inicie a aplicação com
`BIBLIOTECA_KOSYNC_IMPLEMENTATION=go`. O processo Go passa a serializar todas
as escritas de progresso do leitor, inclusive as disparadas pela PWA. O hub
coordena a projeção no catálogo e resolve os arquivos autorizados. O gateway
Go transmite os livros, capas e pacotes técnicos e preserva os cabeçalhos
de download, cache e suporte a requisições parciais. Também gera o feed
OPDS e o descritor OpenSearch a partir da projeção pública do catálogo.
A consulta de posição por livro e a exportação do backup também leem
diretamente do mesmo armazenamento Go, com posição ocultada sem login.
O gateway monta o catálogo localmente a partir da fonte canônica JSON ou
legada (README e TSV), dos manifestos de download e importação, e do
acompanhamento. O mesmo catálogo alimenta OPDS e o acesso aos arquivos.
A leitura usa a lista de volumes, as rotas de leitura permitidas, capas,
metadados e pacotes técnicos. Casos de fonte ou URL que o parser Go não
consegue interpretar voltam ao hub para preservar o comportamento legado.
O gateway Go executa as edições de acompanhamento e restaurações de backup
quando o catálogo é lido localmente. O processo Go é o único escritor de
`estado.json`, com troca atômica e verificação de revisão pelo canal de
controle para chamadas que ainda passam pelo hub. A exportação também é
feita em Go. No modo Go, o arquivo de preferências, posições e anotações
do leitor (`leitura.json`) também é gravado exclusivamente pelo processo Go,
com a validação do leitor ainda no hub.
O controle entre processos usa portas dinâmicas de loopback e uma credencial
efêmera gerada a cada inicialização.

```sh
node --test server-go/test/hub-bridge.mjs
```
