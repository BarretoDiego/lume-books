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
O catálogo no gateway lê localmente o acompanhamento, arquivos do acervo,
manifestos de download e importação, capas, metadados bibliográficos e
pacotes técnicos. O hub Node ainda normaliza a fonte canônica ou legada,
as rotas de leitura e os grupos de volumes, e continua como único escritor
do arquivo de acompanhamento. A exportação desse arquivo é atendida em Go.
O controle entre processos usa portas dinâmicas de loopback e uma credencial
efêmera gerada a cada inicialização.

```sh
node --test server-go/test/hub-bridge.mjs
```
