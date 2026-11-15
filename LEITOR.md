# Leitor de EPUB

Os EPUBs presentes na biblioteca têm **Ler EPUB** no card e nos detalhes do arquivo. A leitura abre em uma tela própria, com retorno ao catálogo sem misturar as seções de livros e quadrinhos. O endereço também permite retomar uma obra: `/?acervo=livros&ler=v1-2&arquivo=0`.

## Controles disponíveis

- Aparência: claro, sépia, noturno, verde ou cores pessoais de papel e texto; luminosidade da página.
- Tipografia: Lora, Source Sans, Georgia, Times New Roman, Verdana, monoespaçada ou fonte da edição; tamanho de 12 a 40 px, entrelinha, espaços entre letras, palavras e parágrafos, alinhamento, hifenização e recuo.
- Página: largura e margens; uma ou duas páginas em telas largas; paginação ou rolagem por capítulo.
- Movimento: deslizar, dissolver ou sem animação. A preferência do dispositivo por movimento reduzido é respeitada.
- Navegação: sumário, busca no texto, anterior/próxima página, setas do teclado, gesto horizontal no celular e posição percentual após a indexação.
- Leitura: retomada da posição, marcadores, destaques em quatro cores, notas nos destaques, edição e remoção das marcações.
- Concentração: modo de foco e tela cheia quando disponível no navegador.
- Dados: exportação e restauração de backup do leitor, com limite de 20 MB para importação.

O botão de marcador guarda a posição atual. Para destacar ou anotar, selecione um trecho no texto e use a barra que aparece. O painel de marcações permite retornar aos trechos e editar suas notas.

No computador, os painéis ficam ao lado da leitura. No celular, abrem sobre a página e podem ser fechados pelo botão ou pela área escurecida. Esc fecha a seleção/painel ou retorna à biblioteca; F alterna tela cheia.

## Persistência

`data/leitura.json` é criado na primeira gravação. Guarda ajustes globais de apresentação e, por obra/versão do arquivo, a posição em CFI, capítulo, progresso, marcadores e destaques com suas notas. Quando disponível, a identificação da versão usa o SHA256 do manifesto; alterações de edição não reutilizam automaticamente posições incompatíveis.

As gravações são serializadas e atômicas, com permissões 0600. Os ajustes são agrupados antes de salvar; a posição é atualizada durante a leitura e descarregada ao fechar ou ocultar a página. Falhas de gravação aparecem na interface e permitem tentar novamente.

O acompanhamento do catálogo continua em `data/estado.json`. O leitor preserva esses status e notas; o progresso percentual não muda automaticamente uma obra para Lendo ou Lido. O backup das leituras é separado do backup do catálogo e está nos ajustes do leitor.

## Renderização e compatibilidade

A base é [epub.js 0.3](https://github.com/futurepress/epub.js), com carregamento sob demanda. O leitor processa o arquivo local em memória; ajustes de compatibilidade para HTML irregular não modificam os arquivos originais. Links do sumário são resolvidos em relação ao documento de navegação da edição.

O conteúdo abre em iframe com `allow-same-origin`, sem `allow-scripts`. Scripts, formulários e frames do livro são removidos antes da renderização; uma política de conteúdo bloqueia recursos externos. O leitor usa as fontes locais do portal. A dependência transitiva `@xmldom/xmldom` está fixada em 0.9.12 para eliminar as vulnerabilidades do intervalo antigo usado pelo epub.js.

## Verificação

```sh
npm test
npm run typecheck
npx vite build --outDir dist-reader-qa
BIBLIOTECA_BUILD_DIR=dist-reader-qa npm run test:reader
BIBLIOTECA_BUILD_DIR=dist-reader-qa BIBLIOTECA_QA_REPORT=design/verificacao-catalogo-com-leitor.json REQUIRE_ALL_COVERS=1 npm run test:ui
```

Os testes usam arquivos de acompanhamento temporários separados dos dados pessoais. O roteiro do leitor abre cinco EPUBs reais: Papéis avulsos, Quarto de despejo, Tudo sobre o amor, O capital e Para entender O Capital — Livro I. Verifica estilos sobre o texto real, navegação, seleção, destaques/notas, marcador, busca, retomada exata da posição e layout em 320/390/768 px. Um EPUB de teste próprio verifica remoção de conteúdo ativo, sandbox e animação com movimento reduzido ligado/desligado.

Relatórios: `design/verificacao-leitor.json` e `design/verificacao-catalogo-com-leitor.json`. Capturas: `design/reader-desktop-night.png`, `design/reader-mobile.png`, `design/reader-mobile-settings.png` e `design/reader-annotations.png`. A revisão de conteúdo não cobre integralmente todos os capítulos das edições.
