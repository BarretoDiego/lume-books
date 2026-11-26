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
mútua dentro de cada processo. O corte depende da integração das APIs web
com o mesmo escritor e da validação dos fluxos de catálogo, leitor, áudio,
Kokoro, Xteink e PWA.
