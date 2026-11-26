# Minha biblioteca

Catálogo pessoal com livros, quadrinhos, Biblioteca Zero e edições em outros idiomas. A fonte canônica é `../_catalogo/biblioteca-unificada.json`; os totais são calculados a partir dela. A interface oferece busca, filtros, capas, status, notas, leitor EPUB e cópias para leitura offline.

O portal de produção é **https://books.example.com**. A leitura e o catálogo são públicos; alterações usam senha na primeira gravação e sessão persistente no aparelho. Veja [instalação, offline, sincronização e operação](PWA.md).

## Abrir

O aplicativo fica em **http://127.0.0.1:4317/** enquanto o servidor estiver ativo. Esse endereço também evita uma entrada antiga de HTML que já estivesse no cache do navegador. O HTML atual usa `Cache-Control: no-store, max-age=0` para receber os próximos builds corretamente.

```sh
cd ~/Developer/biblioteca/catalogo-web
npm install
npm run build
npm start
```

O build requer Go 1.25+ e Node 22+. `npm start` inicia o binário Go. A aplicação escuta em `127.0.0.1:4317` (`PORT`), e o portal autenticado e o KOSync escutam em `0.0.0.0:4318` (`BIBLIOTECA_SYNC_PORT`). Em desenvolvimento, `npm run dev` serve React/Vite e a API do hub Node na mesma porta.

## Acompanhamento e arquivos

- O seletor de cada obra permite marcar **A baixar**, **Baixado**, **Lendo** ou **Lido**. A alteração é salva imediatamente no Mac.
- Clique na capa ou no título para ver os detalhes, salvar notas e consultar fontes. As notas têm botão **Salvar notas**.
- Status e notas ficam em `data/estado.json`, com gravação atômica e fila para evitar perda em alterações simultâneas. Recarregar a página ou reiniciar o servidor preserva esses dados. O armazenamento não depende do navegador.
- **Exportar backup** salva um JSON do acompanhamento; **Restaurar backup** valida e substitui os status e as notas após confirmação. Os livros não são alterados.
- **Atualizar arquivos** relê `../_catalogo/downloads.json` e verifica se os arquivos existem. Um marcador verde na capa indica arquivo local. A página também sincroniza ao voltar à janela e a cada 30 segundos.
- **Todos os formatos** permite filtrar por EPUB, PDF ou **Só PDF · falta EPUB**, usando os arquivos presentes no acervo. A última opção exclui obras que já têm ambos os formatos e facilita procurar uma edição EPUB em **Buscar edição**. O filtro combina com busca, tema e status; fica no endereço (`formato=pdf-only`), permanece após recarregar e é removido em **Limpar filtros**.
- Um arquivo encontrado define o status inicial como **Baixado**, mas nunca sobrescreve um status escolhido pelo usuário. No painel da obra, **Usar status automático dos arquivos** remove essa escolha manual.
- **Marcados sem arquivo** filtra as obras marcadas como baixadas cujo arquivo ainda não foi localizado no acervo. Os cards e os detalhes mostram esse aviso sem apagar a marcação. O contador **arquivos no acervo** considera as pastas da biblioteca; a pasta Downloads não é monitorada.
- **Livros** e **Quadrinhos** são seções separadas, com 202 e 39 registros. A lista inicial contém somente livros. Busca, coleções, temas, status, contagem de arquivos e resumo respeitam a seção aberta. **Limpar filtros** mantém essa seção. A preferência fica salva neste navegador e pode ser acessada diretamente por `?acervo=livros` ou `?acervo=quadrinhos`.
- **Catálogo anterior** reúne as 12 obras preservadas da curadoria anterior que não constam na planilha unificada. A busca também considera os nomes alternativos e os IDs da planilha, como B157 e Q035.
- **Nordeste** reúne 31 livros e 1 HQ, cada um na sua seção. **Literatura contemporânea** reúne 14 livros e 1 HQ (Ouroboros). As seleções podem ser combinadas com tema, status e busca. O percurso Nordeste mantém suas seis etapas e dez referências; uma referência a HQ abre os detalhes na seção Quadrinhos.
- A pasta `../livros`, `../quadrinhos` e `../idiomas` também é examinada por correspondência conservadora de título e autor no nome do arquivo. Para associação precisa, use o manifesto.
- **Salvar EPUB/PDF** baixa uma cópia do arquivo que já está na biblioteca local. Isso não busca nem baixa novos livros de terceiros.
- Cada obra tem **Buscar edição**, que abre um seletor de acervos com título e autor preenchidos. As opções incluem Project Gutenberg, Standard Ebooks, Internet Archive, SciELO Livros, Brasiliana USP, Open Library, Google Livros e a busca existente no Anna’s Archive. Nesta última, livros de texto mantêm o filtro EPUB e quadrinhos deixam o formato livre. Os atalhos também aparecem nos detalhes da obra; abrem outra aba e não alteram o status.
- Na Biblioteca Zero, **Buscar fontes** oferece SciELO, DOAB, OpenStax, MIT OpenCourseWare, Internet Archive, Gutenberg, Open Library e Google Livros. DOAB, OpenStax e MIT usam buscas no Google restritas ao domínio oficial, identificadas no atalho. Disponibilidade, formatos e condições de empréstimo variam por edição.
- As páginas de editoras, fontes gratuitas, Open Library e Google Livros são rotuladas como edição ou busca. Links de busca e de consulta não são apresentados como downloads de livros completos.

## Raiz do acervo (`BIBLIOTECA_LIBRARY_ROOT`)

Por padrão o servidor trata a pasta acima do app como raiz do acervo (`../livros`, `../quadrinhos`, `../idiomas`, `../_convertidos-xteink` e `../_catalogo`). Para guardar o acervo num disco de dados dedicado, defina `BIBLIOTECA_LIBRARY_ROOT` no `.env` com o caminho dessa pasta. Seguindo a convenção da suite (`docs/storage-layout.md` no workspace), use `<SUITE_DATA_ROOT>/biblioteca`:

```sh
BIBLIOTECA_LIBRARY_ROOT=/srv/suite-data/biblioteca npm start
```

A proteção de arquivos continua a mesma: `safeFile` resolve links simbólicos e só entrega arquivos que estejam realmente dentro das subpastas permitidas da raiz configurada. Por isso, não aponte subpastas para fora da raiz com symlinks; mova a raiz inteira com a variável (ou use bind mounts). Os dados do app (`data/estado.json`, leitura, áudio) continuam em `data/` dentro do app. Alguns scripts de manutenção de capas (`capas:auditar`, `capas:importar`) ainda assumem a pasta acima do app.

## Catálogo e identificação

Os 172 IDs originais foram preservados. A primeira unificação acrescentou 22 obras, com IDs `v2-139` a `v2-157` e `hq-35` a `hq-37`. A expansão seguinte acrescentou 47 registros e preservou os 194 objetos anteriores: `v2-201` a `v2-215`, `v2-217` a `v2-246`, `hq-38` e `hq-39`. Os IDs não foram renumerados. O total é 241, incluindo as 12 obras da curadoria anterior. _Manifesto Comunista_ (B157) e _Batman: A Piada Mortal_ (Q035) entram com status inicial **Lido**, conforme a planilha. Notas pessoais já salvas têm prioridade sobre as notas iniciais da fonte; nenhuma migração de IDs ou regravação automática do acompanhamento foi realizada.

A ordem, os aliases e as orientações de leitura vêm da fonte canônica. A API expõe somente o percurso Nordeste, dentro de `routes`; os outros 12 percursos e os 19 recursos permanecem preservados no JSON e separados da contagem de obras, sem telas adicionais.

O manifesto de aquisições continua sendo mantido fora deste aplicativo, em `../_catalogo/downloads.json`. A API aceita `edition` como texto ou objeto com `publisher`, `series` e `year`. PDFs digitalizados sem texto selecionável são identificados no painel da obra.

## A Biblioteca dos MCs

Em **Explorar por → Seleções**, escolha **A Biblioteca dos MCs** ou uma seleção por artista. A coleção reúne os 38 títulos da pesquisa: 32 novos registros e seis obras reaproveitadas, com status e notas preservados. As três HQs continuam no acervo de quadrinhos, acessível pelo atalho da coleção. A prioridade de aquisição ordena essa seleção; as novas entradas ficam fora da timeline planejada.

Os detalhes distinguem indicações documentadas, leituras declaradas, participação editorial, referências indiretas e sugestões temáticas. Fontes e dúvidas bibliográficas ficam visíveis, incluindo a edição ainda não identificada de **Ubuntu**. Capas editoriais e capas tipográficas de referência têm a origem registrada.

`curation/mcs.json` preserva a lista e suas referências. `node scripts/import-mcs.mjs` gera uma proposta em `data/mcs-staging/`, sem publicar ou modificar o acompanhamento pessoal. `node scripts/enrich-mcs.mjs` consulta metadados e capas para essa proposta; revise os arquivos antes de substituir o catálogo canônico. A importação por chave/ID é idempotente.

## Navegação entre texto e áudio

No modo **Ouvir**, clicar ou tocar em uma palavra do EPUB posiciona a narração nesse ponto. A reprodução continua se já estava tocando; se estava pausada, permanece pausada. O salto usa a marcação de tempo da palavra. Quando ela não está disponível, a interface informa que o áudio foi posicionado no início do trecho. Trechos ainda não preparados são solicitados à voz aprovada e recebem o ponto escolhido assim que ficam disponíveis. Seleções, arrastos e links mantêm suas funções no livro.

## Capas

As capas dos livros vêm dos EPUBs/PDFs locais e de fontes bibliográficas/editoras. Na Biblioteca Zero, as capas originais são usadas quando disponíveis; cursos, portais e referências sem uma frente editorial recebem capas da coleção, com ilustrações próprias por área. Essas imagens são identificadas como **Capa da coleção Biblioteca Zero** nos créditos e não representam uma edição publicada. Os arquivos externos ficam em `public/covers`, com fonte, correspondência e origem em `data/capas.json`. As capas locais do manifesto têm prioridade e são servidas a partir de `../_catalogo/capas`.

Uma entrada com `preferred: true` em `data/capas.json` (ou no shard importado) seleciona explicitamente uma capa editorial no lugar da capa extraída do arquivo. Isso permite substituir uma folha de rosto de PDF por uma capa real, preservando o livro original e a fonte de cada imagem.

Uma edição traduzida ou uma edição diferente pode ter arte diferente. O nome da fonte é visível nos detalhes. Falhas de rede ou ausência de uma imagem produzem um substituto tipográfico identificado como **Capa indisponível**; esse substituto não conta como capa real na auditoria.

```sh
npm run capas                  # busca título/autor na Open Library
npm run capas:editoras         # fontes oficiais indicadas no TSV
npm run capas:edicoes          # edição pelo ISBN dos links oficiais
npm run capas:auditar          # dimensões e lista de pendências
```

Execute os enriquecedores e importadores **sequencialmente**, pois atualizam o mesmo índice. Os resultados entram na página sem novo build, após **Atualizar arquivos**.

Para importar pesquisa feita em outra frente:

```sh
npm run capas:importar -- /caminho/absoluto/manifest.json
```

O shard pode ser um array ou `{ "items": [...] }`:

```json
[
  {
    "id": "hq-1",
    "imagePath": "_catalogo/capas-web-shards/pesquisa/hq-1.jpg",
    "source": "Editora",
    "sourceUrl": "https://editora.example/pagina-da-obra",
    "matchedTitle": "Título conferido na fonte",
    "matchedAuthors": ["Autor conferido"],
    "language": "pt"
  }
]
```

O caminho é relativo à biblioteca. Só são lidas imagens dentro de `_catalogo/capas-web-shards` ou `_catalogo/capas`, e as dimensões são medidas localmente com `sips`. Títulos traduzidos sem correspondência lexical precisam de `verifiedCorrespondence: true` e `matchEvidence` explicando a comprovação da edição/ISBN. O importador não substitui uma imagem maior por uma menor, salvo preferência pelo idioma da obra.

Quando a fonte contém a frente exata dentro de uma imagem promocional, o shard pode incluir `crop: { "x": 134, "y": 28, "width": 484, "height": 690 }`, em pixels da imagem original. O importador valida todos os limites e preserva o arquivo sem alterações. A página enquadra essa região por SVG; a auditoria registra tanto as dimensões originais quanto a área útil. Uma frente plana de boa resolução também tem preferência sobre foto promocional quadrada.

`data/capas-auditoria.json` informa cobertura real, dimensões e fontes de cada obra; `data/capas-pendentes.json` lista as ausentes. A API Google Books respondeu `429 RESOURCE_EXHAUSTED` sem chave nesta execução e não foi tratada como fonte disponível.

## Validação

```sh
npm test
npm run typecheck
npm run build
npm run test:ui
npm run test:sources # atalhos, consultas por título/autor, teclado e layout responsivo
```

Os 18 testes Node usam dados temporários isolados: verificam prioridade da fonte canônica e IDs estáveis, preservação byte a byte do acompanhamento, gravações concorrentes, persistência após reinício, importação de backup, atualização do manifesto, bloqueio de origem externa, travessia de caminhos, links simbólicos, preferência/recorte de capas, cache do HTML, percursos autorizados, leitor e grupos dos volumes 3/4. O teste da interface usa uma instância isolada e não modifica o acompanhamento pessoal.

Verificação final de publicação em 13/11/2026: 241 obras com 241 capas reais decodificadas no navegador, 32 arquivos no acervo e 18 marcações sem arquivo localizado naquele momento. O estado pessoal manteve exatamente os mesmos 4.164 bytes e SHA-256 antes e depois do único reinício desta atualização, preservando seus 35 registros de acompanhamento. A evidência está em `data/publicacao.json`; nenhuma cópia antiga do acompanhamento foi restaurada. Esses números refletem o corte de publicação e podem mudar conforme o usuário atualiza a biblioteca.

A interface foi exercitada em Chromium headless via Playwright porque o navegador compartilhado estava reservado à sessão de downloads do usuário. Desktop: 1536 × 1024. Celular: 390 × 844. O roteiro verifica busca sem acentos, filtros, status, notas, recarga, exportação/restauração, links Anna, menu móvel e ausência de overflow/erros JS/imagens quebradas. Uma passagem responsiva adicional verificou larguras de 320, 375, 390, 560, 768, 900, 1024, 1280, 1536 e 1920 pixels. `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` permite usar outro Chromium já instalado.

Referências visuais e evidências finais ficam em `design/`. A imagem de conceito é somente referência de layout; as capas ilustrativas nela não foram usadas como capas reais.

## Coleções temáticas

O código aceita a coleção **Nordeste**, identificada por `collection` ou `region` na fonte. Quando presente, ela aparece na navegação com contagem própria. Somente nessa coleção é exibido o percurso de leitura recolhível: seis etapas com dez obras, orientações e botões para abrir os detalhes de cada livro. O percurso começa fechado para preservar o acesso à estante, principalmente no celular.

A API expõe apenas o percurso `id: "nordeste"` em `routes`, validando os IDs das obras e a ordem das etapas; os demais percursos da fonte continuam fora da interface. Essa consulta não grava nem migra o acompanhamento.

**Literatura contemporânea** filtra as obras com esse nome em `collection` dentro da seção aberta. Livros e quadrinhos nunca compartilham a mesma grade; no menu de quadrinhos a coleção aparece como **Contemporâneos**. O título do menu ocupa duas linhas legíveis, preservando o alinhamento do ícone e da contagem.

A fonte canônica contém 241 obras, sendo 32 da coleção Nordeste e 15 de Literatura contemporânea. As 47 capas da expansão foram integradas e o QA final exigiu a decodificação de todas as 241 capas reais. O percurso Nordeste permanece único, com seis etapas e dez obras. Para repetir o QA isolado sem substituir o build em uso:

```sh
npm run typecheck
npx vite build --outDir dist-qa
BIBLIOTECA_BUILD_DIR=dist-qa \
BIBLIOTECA_QA_REPORT=design/verificacao-expansao-241.json \
REQUIRE_ALL_COVERS=1 \
npm run test:ui
```

Para testar outra fonte, defina também `BIBLIOTECA_CATALOG_FILE` com o caminho absoluto do staging. Status e notas dos testes são gravados somente num diretório temporário, removido ao fim.

As capturas finais da produção ficam em `design/desktop.png`, `design/mobile.png`, `design/nordeste-desktop.png`, `design/nordeste-mobile.png`, `design/nordeste-percurso-desktop.png`, `design/nordeste-percurso-mobile.png`, `design/contemporanea-desktop.png`, `design/contemporanea-mobile.png` e `design/colecoes-mobile.png`. `node scripts/capture-ui.mjs` as atualiza por consultas e navegação somente de leitura; o relatório é `design/captura-producao.json`.

## Separação entre livros e quadrinhos

O QA da segmentação fica em `design/verificacao-segmentacao.json`: verifica 202 livros e 39 quadrinhos em grades distintas, ausência de títulos de uma seção na busca da outra, contagens próprias, coleções sem mistura, preferência após recarga, links diretos e menu responsivo. Status, notas e backup continuam com os mesmos IDs e permanecem compartilhados entre as seções. O teste usa acompanhamento temporário isolado.

## Leitura no portal

Os EPUBs locais têm o botão **Ler EPUB** nos cards e nos detalhes. O leitor oferece tipografia, temas, margens, colunas, paginação/rolagem, transições, sumário, busca, progresso e marcadores/destaques com notas. As preferências e leituras ficam em `data/leitura.json`, com backup próprio; o acompanhamento existente continua separado. Veja [controles, persistência e testes](LEITOR.md).

## Fichas bibliográficas

Cada obra possui metadados da obra e das edições locais ou de referência, com fontes, ISBNs validados, créditos editoriais e lacunas explícitas. A pesquisa também encontra ISBN, editora, séries, tradução e assuntos. Veja [proveniência, atualização e validação dos metadados](METADADOS.md).

## Xteink X4 Pro

Abra **Meu Xteink** na navegação para preparar firmware, selecionar EPUBs, baixar pelo OPDS, copiar para cartão/USB e acompanhar o progresso. PDFs têm amostra e conversão XTC. [Guia, fontes e limites de validação](XTEINK.md).

## Simulador do X4 Pro

Em **Meu Xteink → Experimentar o X4 Pro agora** é possível executar CrossInk/CrossPoint reais no navegador, com livros do acervo, cartão virtual persistente, controles por toque/teclado e uso offline após a primeira preparação. Execute `npm run simulator:preparar` antes de disponibilizar a área. Veja [SIMULATOR.md](SIMULATOR.md) para operação e limites de hardware.

## Conversões pessoais de PDF para EPUB

Os PDFs que ainda não possuem EPUB podem gerar uma edição derivada, sem alterar o original. Cada conversão inclui o texto extraído (com OCR local quando necessário) e uma reprodução de cada página do PDF, acessível por **Ver página original**. O link **Voltar ao texto** retorna ao trecho correspondente. Consultar uma página original não avança o progresso de leitura. Na sincronização nativa, o status considera o intervalo de páginas de cada parte: concluir uma parte inicial mantém a obra em leitura. Transcrições parciais não concluem a obra automaticamente.

Fórmulas, tabelas e diagramas devem ser consultados nessas reproduções: a extração automática não garante sua disposição no texto fluido. O OCR é identificado como automático e pode conter erros. Quadrinhos recebem EPUB visual, com páginas em imagem e sem oferecer narração de texto inexistente. Documentos extensos são divididos em partes numeradas, com os intervalos de páginas na ficha. Uma transcrição incompleta recebida em ZIP é identificada como parcial, sem ser apresentada como edição integral.

Para preparar um lote revisável e executá-lo (Python 3.11+, `uv`, PyMuPDF e modelos Tesseract em `.tools/tessdata`):

```sh
uv run --with pymupdf python scripts/convert-pdfs.py --make-plan data/pdf-epub-plan.json
uv run --with pymupdf python scripts/convert-pdfs.py --plan data/pdf-epub-plan.json --workers 5
uv run --with pymupdf python -m unittest discover -s scripts -p test_convert_pdfs.py
```

O plano registra o SHA-256 de cada PDF; a execução recusa arquivos alterados, verifica recursos e páginas do EPUB, reutiliza conversões válidas e publica no manifesto apenas resultados concluídos. Os relatórios ficam em `_catalogo/conversoes/pdf-epub`. É necessário revisar a seleção do plano e ter espaço para o lote antes de executá-lo.

Depois da importação, `scripts/refresh-local-metadata.py --since-manifest <manifesto-anterior>` atualiza somente as edições locais afetadas, preservando as referências bibliográficas e o acompanhamento pessoal. Execute com `uv run --with pypdf python`.

## Timeline e navegação compacta

Busca e troca entre estante/timeline ficam junto ao conteúdo. Filtros, roteiro, instalação, áudio e sincronização estão em **Filtros e ferramentas**; na lateral, **Organizar e filtrar** reúne status, origem e escolha dos agrupamentos. Os grupos aparecem diretamente no início da lateral. Avisos de alterações pendentes e modo offline permanecem visíveis fora dos controles recolhidos.

O **Percurso equilibrado** é uma curadoria editorial: traz entradas contemporâneas para o começo e intercala formas de leitura. Depois da abertura, preserva as prioridades com alternância de autoria e formato; disponibilidade tem peso leve. A explicação de cada sugestão aparece no cartão. **Ordem original** recupera a sequência anterior; a escolha é uma preferência local e não altera a planilha. Não há prazos nem durações estimadas.

Roteiros temáticos restringem a timeline às obras de suas etapas e preservam a sequência. Livros em andamento e concluídos saem das próximas sugestões; leituras fora do plano podem aparecer no acompanhamento sem incluir automaticamente as demais aquisições. Biblioteca Zero e as seções de quadrinhos e outros idiomas continuam separadas da lista principal. `server/timeline.test.mjs` verifica escopo, ordenação, alternância, histórico e preservação dos dados de entrada.

## Biblioteca em execução

![Estante da Biblioteca com livros de demonstração, busca e navegação lateral](docs/screenshots/catalogo-estante.png)

*A estante lista seis títulos fictícios e mostra qual deles tem um EPUB disponível para leitura.*

![Capítulo O farol aberto no leitor com 50% de progresso salvo](docs/screenshots/leitor-epub-progresso.png)

*Depois de avançar ao segundo capítulo de Atlas das marés, o leitor indica 50% e confirma que a posição foi salva na biblioteca local.*

Capturas Web em 1280 × 800, build de produção do commit `53883eb`. Para reproduzir, execute `npm ci` e `npm run build`. Inicie a instância com `env -i PATH="$PATH" HOME="$HOME" node docs/screenshots/demo.mjs` e abra o endereço impresso em uma aba isolada. Na estante, clique em **Ler** no *Atlas das marés* e avance uma página para chegar a **O farol**. O fixture cria o catálogo, o texto original do EPUB e o estado em um diretório temporário. As capas tipográficas são o fallback da própria interface. Encerre com Ctrl+C.

O [manifesto das capturas](docs/screenshots/manifest.json) é a fonte para o Portal. Ficam pendentes capturas do percurso na Timeline com sinopses, narração Kokoro/Dora em execução com áudio autorizado, retomada offline/PWA, sincronização externa/KOSync e integração Xteink. A sessão acima demonstrou o salvamento de progresso local.
