# Publicação privada

O código é versionado em um repositório privado. Os arquivos de execução permanecem fora do Git: livros, PDFs, pacotes offline, áudios, status, notas e credenciais.

## Estrutura no homelab

- `~/Developer/personal/biblioteca/catalogo-web/`: checkout do aplicativo.
- `~/Developer/personal/biblioteca/_catalogo/`: catálogo canônico, manifesto de arquivos, capas extraídas e pacotes ZIP.
- `~/Developer/personal/biblioteca/livros/`, `quadrinhos/`, `idiomas/`: conteúdo pessoal.
- `catalogo-web/data/`: acompanhamento, leitura, sincronização, credenciais e cache de áudio. Somente `data/capas.json` é versionado; contém os créditos das imagens do portal.

Instale Node 22 ou superior, `npm ci`, `npm run build` e um ambiente Python com `requirements-audio-linux.txt`. O arquivo `.env.example` documenta a configuração do servidor. Ajuste os caminhos antes de instalar `deploy/biblioteca.service` em `~/.config/systemd/user/`.

No Linux, a narração usa o Speaches local, com Kokoro 82M e voz `pf_dora` (pt-BR). Os áudios prontos preservam suas gravações e marcações. Novos áudios usam AAC via ffmpeg; o alinhamento das palavras usa o modelo Whisper já instalado no serviço de voz. Qwen permanece experimental e não é gerada neste servidor. No Mac, a configuração padrão continua usando MLX.

## Serviço e acesso

O servidor de aplicação escuta em `127.0.0.1:4317`. O proxy autenticado e o serviço KOSync escutam em `4318`. O túnel do domínio deve apontar ao proxy **4318**, nunca à aplicação sem autenticação. A credencial é armazenada em `data/estado.json.sync-config.json`, com permissão restrita; o mesmo usuário/senha é usado pelo portal e pelos clientes de sincronização.

Um túnel exclusivo atende `books.example.com`, separado dos outros serviços do homelab. Seu arquivo de configuração e a credencial do túnel permanecem fora do Git.
Defina `BIBLIOTECA_PUBLIC_URL=https://books.example.com` para que a tela de sincronização informe o endereço HTTPS aos aparelhos.

```sh
systemctl --user daemon-reload
systemctl --user enable --now biblioteca.service
systemctl --user enable --now biblioteca-tunnel.service
systemctl --user status biblioteca.service
journalctl --user -u biblioteca.service -n 50
```

O usuário de serviço precisa de linger habilitado para funcionar após logout/reinício. A atualização é `git pull --ff-only`, `npm ci`, `npm test`, `npm run build` e reinício do serviço. Antes de atualizar, preserve uma cópia de `dist` para retorno rápido. Não substitua o diretório `data` nem o acervo por arquivos de uma instalação de desenvolvimento.

O unit `deploy/biblioteca-tunnel.service` usa `../cloudflared.yml`, com o UUID do túnel, o caminho absoluto de sua credencial e uma regra de ingresso para `books.example.com` → `http://127.0.0.1:4318`, seguida de `http_status:404`. Mantenha esses arquivos privados e valide a configuração com `cloudflared tunnel --config ../cloudflared.yml ingress validate` antes de iniciar o túnel.

## Dados e continuidade

O homelab passa a ser a cópia de uso do portal. Use o domínio também no navegador do Mac; uma instância local antiga mantém seu próprio acompanhamento. Para copiar novos livros do Mac, transfira apenas o novo conteúdo e os metadados correspondentes. Não sobrescreva os arquivos de estado do servidor com uma cópia antiga.

Faça backup do diretório da biblioteca e dos arquivos de estado, além do repositório. O backup JSON exportado pelo portal contém status/notas; o backup de leitura contém ajustes e anotações. Nenhum deles substitui uma cópia dos livros e áudios.
