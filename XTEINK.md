# Xteink X4 Pro na biblioteca

Abra **Meu Xteink** na navegação ou `/?dispositivo=xteink`. O aparelho ainda não chegou: variante, firmware e funcionamento físico permanecem a confirmar. Origem do anúncio na China não identifica a variante do software.

A área usa o mesmo Lora/Source Sans, azul `#153c55`, tinta `#172d40`, ouro `#e3b666`, branco e cinza `#edf1f5` da biblioteca. O leitor ilustrado identifica o assunto; quatro áreas separam preparo, transporte, PDF e retomada. As ações mostram resultados reais de trabalhos persistentes, sem indicar um aparelho conectado quando só existe um pacote preparado.

## Experimentar antes do aparelho chegar

Use **Experimentar o X4 Pro agora** para abrir `/simulador/`. Os dois firmwares rodam como código real recompilado para o navegador, com cartão virtual isolado e persistente, toque, botões, importação de livros e backup. Veja [SIMULATOR.md](SIMULATOR.md). A simulação não altera os status reais da biblioteca automaticamente nem valida flash, hardware ou qualidade física do e-ink.

## Firmware e instalação

A recomendação para este uso é **CrossInk v1.6.1 estável**, pela interface de toque, menus do leitor, temas e USB Drive do X4 Pro. **CrossPoint 2.0.0** é a alternativa do projeto base. Isso é uma escolha para o pedido de interface/usabilidade, não um ranking universal nem uma validação no aparelho físico.

As versões foram consultadas em 16/11/2026 nas releases dos mantenedores. Os dois arquivos específicos do X4 Pro foram baixados, tiveram SHA-256 conferido com o digest publicado pelo GitHub e cabeçalho de imagem ESP32-S3 (chip 9) verificado. O binário de X4/X3 (ESP32-C3) não é intercambiável.

O botão **Conferir atualizações** consulta as duas fontes oficiais, aceita somente releases estáveis e o asset específico do Pro com SHA-256 publicado, confere os bytes antes de trocar o catálogo de downloads e preserva os arquivos anteriores. Não grava nem reinicia o leitor. Falha de consulta/checksum mantém a versão preparada anterior.

Quando o aparelho chegar, registre variante e versão em Configurações → Sobre. Faça cópia completa do cartão, inclusive pastas ocultas. Esse backup não cobre a memória interna do firmware.

- Primeira instalação: use o instalador Inky, selecione **X4 Pro / ESP32-S3** e siga o modo de download detectado pelo instalador.
- USB bloqueado: a documentação do CrossInk orienta marcar **I have a locked device** no Inky e seguir o fluxo para `update.bin`. Isso não é renomear um `.bin` comum. A versão real do aparelho ainda precisa ser conferida.
- Já em firmware compatível: copie o `.bin` específico do Pro para o cartão e use **Settings → System → SD Card Firmware Update**.
- Em CrossInk no Pro: **Home → File Transfer → USB Drive** expõe o cartão ao computador. Ejete antes de desconectar.

Nenhum flash, desbloqueio ou backup de firmware foi realizado neste trabalho.

## Levar os EPUBs

O catálogo público OPDS fica em `/opds/epub`. Tem paginação, busca por título/autoria e aquisições diretas de EPUB. Exclui PDF e não publica notas, propriedade ou progresso pessoal. Parâmetros opcionais: `q`, `page`, `lang=pt-BR`, `section=books|zero|hq`.

No leitor, adicione `https://books.example.com/opds/epub` no OPDS Browser. É o caminho que dispensa o Mac quando o leitor tem internet. O catálogo é público, conforme a escolha de acesso público do portal.

O pacote de cartão contém `Biblioteca/`, um manifesto com hashes e instruções. Copia os EPUBs sem reescrevê-los. O preparo confere SHA-256 antes e dentro do ZIP. A cópia direta pelo navegador usa Directory Access, confere os novos arquivos e preserva os nomes já presentes. Chrome/Edge no Mac oferecem essa API; nos demais navegadores, use ZIP/OPDS.

O envio Wi-Fi só fica disponível na instalação local do Mac. Informe o IP privado mostrado em **File Transfer**. O servidor identifica `X4Pro` antes de criar `/Biblioteca`, não sobrescreve arquivos existentes e lê de volta cada novo arquivo para conferir SHA-256. Adicionar o OPDS pela rede preserva os outros catálogos. Não há descoberta/varredura automática da rede.

O portal no homelab não consegue alcançar o ponto de acesso Wi-Fi do leitor. Ele oferece OPDS, pacotes e conversão; a ponte com a rede local é `http://127.0.0.1:4317/?dispositivo=xteink` no Mac.

## Sincronização

CrossInk/CrossPoint usam KOSync. O nosso servidor implementa os endpoints nativos e autenticação `x-auth-user`/`x-auth-key`. A credencial nativa é diferente da senha de gravação do portal.

O pacote de **primeira configuração**, protegido pela sessão do proprietário, inclui `koreader.json` e `opds.json` dentro de `Primeira configuracao/.crosspoint/`. O esquema foi conferido no código CrossInk v1.6.1: `cfgVersion:2`, `matchMethod:1` (BINARY/conteúdo), `serverUrl`, usuário/senha nativos; o firmware aceita a chave de senha legada e a regrava com sua ofuscação. A configuração fica separada para não substituir automaticamente redes e catálogos existentes. Guarde `.crosspoint` antes de copiar; não copie um `wifi.json` de outro aparelho.

Mantenha os mesmos bytes do EPUB no Xteink, KOReader e portal. Ao trocar de aparelho, envie e consulte o progresso com Wi-Fi. O painel **Atualizar consulta** consulta o que chegou ao servidor; não aciona remotamente a sincronização no leitor desligado/offline.

O recebimento nativo associa o partial MD5 do arquivo ao catálogo e atualiza **Lendo** quando há progresso, **Lido** ao receber 100%. Preserva notas e não reabre automaticamente um livro já marcado como lido. Não transforma posição em nova propriedade de exemplar.

Entre web e leitores nativos, a retomada é aproximada ao capítulo/porcentagem. Destaques e notas não são transportados por KOSync. Um PDF convertido para XTC tem paginação e progresso próprios, sem equivalência automática com o PDF original ou com EPUB.

## PDF e XTC

As versões custom consultadas têm EPUB, TXT e XTC/XTCH; não incluem um renderizador PDF nativo. O conversor usa Poppler e Pillow para gerar **XTC monocromático 480×800**, seguindo os headers/tabela de páginas do leitor. O PDF original não é modificado e seu hash é conferido antes/depois do processo.

Há página inteira, recorte por largura com faixas e paisagem ampliada. O modo padrão dá mais contraste às letras; a opção de tons usa dithering para imagens e diagramas. A paisagem é codificada numa página retrato rotacionada; mantenha orientação retrato no firmware e gire o aparelho. A amostra PNG usa a mesma quantização monocromática da página XTC. Verifique uma página com conteúdo antes do livro completo.

XTC preserva a disposição, mas não recompõe texto nem oferece o zoom/reflow de um leitor PDF completo. A4, duas colunas, fórmulas pequenas e digitalizações podem continuar pouco confortáveis em 4,3 polegadas. EPUB é a primeira opção para texto corrido. PDF no celular/Mac continua útil para consulta técnica. Não há promessa de legibilidade sem conferir no aparelho real.

## Operação e armazenamento

- `data/xteink.json`: perfil, revisão e histórico privados. A senha é solicitada na primeira gravação pelo mecanismo existente do portal.
- `_catalogo/dispositivos/xteink-x4-pro/`: firmwares, pacotes e conversões. Não contém cópia mutável do acervo canônico.
- Firmwares têm proveniência/digests; os projetos mantêm suas licenças MIT. Os avisos originais são preservados junto dos arquivos preparados.
- Trabalhadores não reescrevem EPUB/PDF de origem. Trabalhos interrompidos não são apresentados como concluídos. **Remover preparo** apaga só cópias geradas e preserva o acervo e o progresso.
- Não publique `data/`, credenciais, pacotes de configuração ou `.tools/` no Git. O repositório já ignora essas áreas.

Preparar dependências locais (Poppler também precisa estar instalado):

```sh
uv venv .tools/xteink-venv --python 3.14
uv pip install --python .tools/xteink-venv/bin/python -r scripts/requirements-xteink.txt
node scripts/prepare-xteink-firmware.mjs
```

Depois reinicie o servidor caso o conversor tenha sido instalado durante a execução. Para validar sem tocar no acompanhamento pessoal:

```sh
npm test
npm run build -- --outDir dist-xteink-next
BIBLIOTECA_BUILD_DIR=dist-xteink-next npm run test:xteink
```

A aceitação usa uma biblioteca temporária, cópias de EPUB/PDF do acervo, credenciais fictícias, firmware oficial e protocolo nativo. O teste de diretório usa armazenamento isolado do navegador; não é prova de cartão físico. A transferência Wi-Fi usa um servidor de contrato controlado; não é prova de recepção pelo X4 Pro real.

## Fontes primárias

- [CrossInk — releases](https://github.com/uxjulia/CrossInk/releases)
- [CrossInk v1.6.1 — instalação, Pro, USB Drive e modo bloqueado](https://github.com/uxjulia/CrossInk/blob/v1.6.1/docs/installation.md)
- [CrossInk v1.6.1 — credenciais KOSync](https://github.com/uxjulia/CrossInk/blob/v1.6.1/lib/KOReaderSync/KOReaderCredentialStore.cpp)
- [CrossInk v1.6.1 — identificação do documento](https://github.com/uxjulia/CrossInk/blob/v1.6.1/lib/KOReaderSync/KOReaderDocumentId.cpp)
- [CrossInk v1.6.1 — estrutura XTC](https://github.com/uxjulia/CrossInk/blob/v1.6.1/lib/Xtc/Xtc/XtcTypes.h)
- [CrossInk v1.6.1 — servidor do dispositivo](https://github.com/uxjulia/CrossInk/blob/v1.6.1/src/network/CrossPointWebServer.cpp)
- [CrossPoint — formatos e dispositivos](https://github.com/crosspoint-reader/crosspoint-reader)
- [Xteink — ficha do X4 Pro](https://www.xteink.com/products/xteink-x4-pro-pocket-ereader)
