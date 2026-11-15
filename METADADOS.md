# Metadados bibliográficos

O portal lê `data/metadata.json` a cada consulta do catálogo. Cada ID mantém uma ficha da obra, uma lista de edições e fontes com URL, data de consulta, campos fornecidos e método de correspondência. O arquivo é persistente, separado do acompanhamento pessoal e dos EPUBs/PDFs.

As fichas distinguem:

- Metadados do arquivo local, identificados pelo SHA-256 do manifesto. A contagem de páginas de um PDF representa o arquivo real; um EPUB não recebe uma paginação inventada.
- Edições de referência, obtidas de editoras, bibliotecas e catálogos. ISBN, idioma, tradução, data e paginação permanecem na edição que os informou. Dados conflitantes podem aparecer em registros separados.
- Portais e acervos institucionais, que recebem instituição, tipo, acesso e licença quando explicitamente confirmados. Um portal não recebe um ISBN de um livro relacionado.
- Curadorias anteriores, preservadas com identificação própria. Não entram na contagem de fontes externas conferidas nesta execução.

O primeiro ano encontrado no catálogo da Open Library fica separado do ano de publicação original. Datas de arquivos, uploads e edições digitais não substituem a data original. Números de ISBN passam pela validação dos dígitos verificadores; um ISBN não supera uma autoria conflitante. A correspondência automática exige título e autoria ou título e ISBN conhecido. Referências institucionais conferidas manualmente têm proveniência explícita.

A seção **Ficha bibliográfica** está nos detalhes de cada item. Edições de referência adicionais e fontes podem ser expandidas. A busca também considera ISBN (com ou sem hífens), editora, tradução, séries e assuntos. A pesquisa continua limitada à seção aberta: livros em português, outros idiomas, quadrinhos ou Biblioteca Zero.

## Atualização

Execute na raiz de `catalogo-web`. A extração requer Python com `pypdf`; use um ambiente já preparado, como `.tools/offline-venv/bin/python` no Mac ou `.tools/library-venv/bin/python` no homelab.

```sh
.tools/offline-venv/bin/python scripts/extract-local-metadata.py
npm run metadados:coletar
npm run metadados:montar
npm run metadados:referencias
npm run metadados:montar
```

O coletor usa as fontes já associadas às obras, busca na Open Library, consulta ISBNs e fichas oficiais OpenStax. Mantém cache local e limita a frequência por domínio. Não transfere livros, imagens ou áudio. URLs de pesquisa em sites de compartilhamento não são fontes de metadados nesta rotina.

Arquivos de trabalho ficam em `data/metadata-*`:

- `metadata-local-files.json`: extração dos arquivos existentes, sem alterações nos livros.
- `metadata-jobs.json`, `metadata-cache/` e `metadata-extra-records.json`: consultas e respostas de referência.
- `metadata-frontmatter.json`: fatos estritos conferidos nas fichas de créditos; opcional.
- `metadata-reviewed.json`: referências adicionais e correções conferidas manualmente; opcional. `identityConfirmed` só deve ser usado após a conferência de uma referência institucional específica. Divergências de conteúdo usam `identityNotes` e os dados reais do arquivo.
- `metadata-report.json`: cobertura por campo e registros sem correspondência externa.
- `metadata-rejected.json`: correspondências recusadas, para revisão.

Esses dados de biblioteca são privados e ignorados pelo Git. Preserve os arquivos de curadoria e o resultado ao fazer backup. Publicar o código não transfere os metadados: copie o `metadata.json` validado para `data/metadata.json` do servidor, por substituição atômica. Não substitua `estado.json`, `leitura.json` ou os arquivos de sincronização.

A consulta de novembro de 2026 gerou 443 fichas, com fontes externas confirmadas para 441. As duas sem correspondência externa são as edições locais de **Grandes obras de Platão: 23 diálogos** e **Poemas antológicos**, de Olavo Bilac. Lacunas ficam visíveis na ficha. A auditoria também identificou que o PDF associado a **FAO — Smallholder Irrigation Management** contém **Sustainable Land Management in Practice** (2011); a ficha informa a divergência e os dados reais do PDF, sem alterar o arquivo ou o progresso do leitor.

## Verificação

```sh
npm test
npm run build -- --outDir dist-metadados-qa
BIBLIOTECA_BUILD_DIR=dist-metadados-qa npm run test:metadata
```

O teste usa estado temporário isolado, verifica as fichas, os vínculos com fontes, todos os ISBNs, a integridade dos 160 arquivos do manifesto e a preservação do estado pessoal. Exercita livro, quadrinho, referência técnica e livro em francês; pesquisa por ISBN com hífens; verifica o aviso de divergência e o layout em 1536, 390 e 320 pixels. As evidências visuais e o relatório ficam em `design/metadata-*`.
