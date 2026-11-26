# Código privado e portal público

O código é versionado em um repositório privado. Os arquivos de execução permanecem fora do Git: livros, PDFs, pacotes offline, áudios, status, notas e credenciais.

## Estrutura no homelab

- `~/Developer/personal/biblioteca/catalogo-web/`: checkout do aplicativo.
- `~/Developer/personal/biblioteca/_catalogo/`: catálogo canônico, manifesto de arquivos, capas extraídas e pacotes ZIP.
- `~/Developer/personal/biblioteca/livros/`, `quadrinhos/`, `idiomas/`: conteúdo pessoal.
- `catalogo-web/data/`: acompanhamento, leitura, sincronização, credenciais e cache de áudio. Somente `data/capas.json` é versionado; contém os créditos das imagens do portal.

Instale Go 1.25 ou superior, Node 22 ou superior (somente para compilar a PWA e rodar os testes), `npm ci`, `npm run build` e um ambiente Python com `requirements-audio-linux.txt`. `npm run build` gera a PWA em `dist/` e o servidor em `server-go/dist/lume-books`. O arquivo `.env.example` documenta a configuração do servidor. Ajuste os caminhos antes de instalar `deploy/biblioteca.service` em `~/.config/systemd/user/`.

No Linux, a narração usa o Speaches local, com Kokoro 82M e voz `pf_dora` (pt-BR). Os áudios prontos preservam suas gravações e marcações. Novos áudios usam AAC via ffmpeg; o alinhamento das palavras usa o modelo Whisper já instalado no serviço de voz. Qwen permanece experimental e não é gerada neste servidor. No Mac, a configuração padrão continua usando MLX.

## Serviço e acesso

Um único processo Go (`server-go/dist/lume-books`) atende as duas portas: a aplicação em `127.0.0.1:4317` (`PORT`) e o proxy público com o KOSync em `0.0.0.0:4318` (`BIBLIOTECA_SYNC_PORT`). O túnel do domínio deve apontar ao proxy **4318**, que libera a consulta pública e protege a administração; nunca à aplicação interna. A credencial é armazenada em `data/estado.json.sync-config.json`, com permissão restrita; o mesmo usuário/senha é usado em `/admin` e pelos clientes de sincronização. A página, os arquivos e o leitor são públicos; alterações, backups, notas e credenciais exigem acesso administrativo. Leitores anônimos não gravam no acompanhamento global.

Um túnel exclusivo atende `books.example.com`, separado dos outros serviços do homelab. Seu arquivo de configuração e a credencial do túnel permanecem fora do Git.
Defina `BIBLIOTECA_PUBLIC_URL=https://books.example.com` para que a tela de sincronização informe o endereço HTTPS aos aparelhos.

```sh
systemctl --user daemon-reload
systemctl --user enable --now biblioteca.service
systemctl --user enable --now biblioteca-tunnel.service
systemctl --user status biblioteca.service
journalctl --user -u biblioteca.service -n 50
```

O usuário de serviço precisa de linger habilitado para funcionar após logout/reinício. A atualização é `git pull --ff-only`, `npm ci`, `npm run build`, `npm run test:server` e reinício do serviço. Antes de atualizar, preserve uma cópia de `dist` e de `server-go/dist/lume-books` para retorno rápido. Não substitua o diretório `data` nem o acervo por arquivos de uma instalação de desenvolvimento.

O unit `deploy/biblioteca-tunnel.service` usa `../cloudflared.yml`, com o UUID do túnel, o caminho absoluto de sua credencial e uma regra de ingresso para `books.example.com` → `http://127.0.0.1:4318`, seguida de `http_status:404`. Mantenha esses arquivos privados e valide a configuração com `cloudflared tunnel --config ../cloudflared.yml ingress validate` antes de iniciar o túnel.

## Dados e continuidade

O homelab passa a ser a cópia de uso do portal. Use o domínio também no navegador do Mac; uma instância local antiga mantém seu próprio acompanhamento. Para copiar novos livros do Mac, transfira apenas o novo conteúdo e os metadados correspondentes. Não sobrescreva os arquivos de estado do servidor com uma cópia antiga.

Faça backup do diretório da biblioteca e dos arquivos de estado, além do repositório. O backup JSON exportado pelo portal contém status/notas; o backup de leitura contém ajustes e anotações. Nenhum deles substitui uma cópia dos livros e áudios.

## Importação local e disponibilidade

`scripts/import-books.py --plan <plano.json> --root <biblioteca>` importa um plano revisado de arquivos locais. Instale `requirements-library.txt` no ambiente Python usado para a importação. O plano contém `batch` e `entries`; cada entrada informa `source`, `target`, `id`, `title`, `authors` e `language`, além de edição/ISBN quando conhecidos. Não associe livros apenas pelo título: autoria e edição precisam corresponder.

O importador confere a integridade, altera os metadados e verifica que os recursos EPUB e os conteúdos das páginas PDF foram preservados. Os originais ficam em `_catalogo/originais/<batch>/`, fora das rotas públicas e do Git. O manifesto registra hashes dos originais e dos arquivos corrigidos. Teste o importador com `python scripts/test_import_books.py` nesse mesmo ambiente.

As seções de livros em português e em outros idiomas são distintas; quadrinhos e Biblioteca Zero mantêm suas próprias seções. Quando há arquivo, seu idioma tem prioridade sobre o idioma planejado no catálogo. `Baixado` e `A baixar` são filtros de disponibilidade real, independentes de `Lendo`, `Lido` e `Comprado`. As marcações pessoais antigas permanecem guardadas; elas não comprovam que um arquivo está presente.

## Servidor Go

O servidor Go substitui `node server/index.mjs` sem mudar dados nem configuração. Ele lê o mesmo `.env` (o systemd o carrega por `EnvironmentFile`; executado à mão, o binário também lê `<checkout>/.env` sem sobrescrever variáveis já definidas), as mesmas variáveis `PORT`, `BIBLIOTECA_SYNC_PORT`, `BIBLIOTECA_PUBLIC_URL`, `BIBLIOTECA_LIBRARY_ROOT`, `BIBLIOTECA_CATALOG_FILE`, `BIBLIOTECA_BUILD_DIR`, `BIBLIOTECA_AUDIO_PYTHON` e `PHONEMIZER_ESPEAK_LIBRARY`, e os mesmos arquivos: `data/estado.json`, `data/estado.json.sync.json`, `data/estado.json.sync-config.json`, `data/leitura.json`, `data/xteink.json`, `data/audio/` e o acervo acima do checkout (ou em `BIBLIOTECA_LIBRARY_ROOT`). Cookies de sessão emitidos pelo Node continuam válidos. A narração e o preparo do Xteink continuam nos scripts Python (`scripts/audio-worker.py`, `scripts/xteink-prepare.py`), chamados pelo Go com os mesmos argumentos e variáveis.

Não defina `BIBLIOTECA_STATE_FILE` no `.env` de produção: no Go ela aponta para uma cópia de teste do estado e o hub Node a ignora.

### Compilação

No homelab, com Go e o módulo Python `venv` instalados:

```sh
npm ci
npm run build
python3 -m venv .tools/xteink-venv
.tools/xteink-venv/bin/python -m pip install -r scripts/requirements-xteink.txt
npm run test:server
```

Para usar um release fora do acervo, aponte `BIBLIOTECA_LIBRARY_ROOT` para a raiz do acervo existente. Mantenha o diretório persistente `data/` acessível no novo release para preservar o estado e as sessões.

Sem Go no homelab, use `npm run build:web` no homelab, compile o servidor no Mac e copie o binário:

```sh
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go -C server-go build -trimpath -o dist/lume-books ./cmd/lume-books
ssh homelab mkdir -p Developer/personal/biblioteca/catalogo-web/server-go/dist
scp server-go/dist/lume-books homelab:Developer/personal/biblioteca/catalogo-web/server-go/dist/lume-books
```

### Troca do Node para o Go

```sh
cd ~/Developer/personal/biblioteca/catalogo-web
mkdir -p ../backups ~/.config/systemd/user &&
  systemctl --user stop biblioteca.service &&
  backup=$(mktemp -d ../backups/biblioteca-antes-do-go.XXXXXXXX) &&
  cp -a data "$backup/" &&
  cp deploy/biblioteca.service deploy/biblioteca-node.service ~/.config/systemd/user/ &&
  systemctl --user daemon-reload &&
  systemctl --user start biblioteca.service
systemctl --user status biblioteca.service
curl -fsS http://127.0.0.1:4317/healthz
curl -fsS http://127.0.0.1:4317/.well-known/suite-service.json
curl -fsS http://127.0.0.1:4318/healthcheck
curl -fsS -o /dev/null -w '%{http_code}\n' https://books.example.com/api/catalog
```

As units se excluem e o systemd termina a instância anterior antes de iniciar a outra. Se a cópia de segurança ou a instalação da unit falhar, corrija a etapa antes de iniciar o Go.

### Retorno ao Node

O hub Node continua no checkout e lê o estado gravado pelo Go (a ordem das chaves nos JSON pode mudar; o conteúdo é o mesmo).

```sh
systemctl --user disable --now biblioteca.service
systemctl --user enable --now biblioteca-node.service
systemctl --user status biblioteca-node.service
```

Para voltar ao Go: `systemctl --user disable --now biblioteca-node.service && systemctl --user enable --now biblioteca.service`. Se o problema estiver nos dados, pare o serviço e restaure a cópia de `data` feita antes da troca.

### Pareamento da suíte

Com a sincronização ativa, o servidor Go atende o Pareamento v2 nos
dois listeners. O convite usa `BIBLIOTECA_PUBLIC_URL` quando for HTTPS.
Configure `BIBLIOTECA_PAIR_URLS` para anunciar outras origens HTTPS
separadas por `|`, com a rota mesh primeiro. Uma rota LAN por IP ou
`*.local` também exige o fingerprint do certificado em
`BIBLIOTECA_PAIR_TLS_FP`.

Na biblioteca, abra **Pareamento da suíte** com a sessão de
administração, gere o QR e compartilhe o link com o aparelho. Compare
o código de seis dígitos antes de aprovar. O QR segue o protocolo da
suíte e o botão de copiar gera um link HTTPS para o fluxo na PWA.
O aparelho ganha leitura do catálogo e pode ser revogado no mesmo painel.
Anotações privadas, alterações da biblioteca e a administração continuam
sob as credenciais do dono. KOReader e Xteink continuam usando o
protocolo KOSync e suas credenciais existentes.

Inclua `data/devices.json` no backup do serviço. O arquivo tem modo
`0600` e guarda os hashes SHA-256 dos tokens dos aparelhos.
