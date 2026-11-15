# Volumes 3 e 4 e Timeline

Evolução publicada em http://127.0.0.1:4317/?v=volumes34&acervo=livros. A conciliação foi preparada e testada em `../_catalogo/biblioteca-volumes-1-a-4.preparacao.json` antes da ativação de `biblioteca-unificada.json`. O catálogo contém 360 obras únicas: 318 livros e 42 HQs. Os 241 objetos anteriores foram preservados pela fonte; as novas referências usam `v3-*`, `v4-*` e `hq-40` a `hq-42`.

## Volumes sem duplicar acompanhamento

`O povo brasileiro` continua com ID `v1-65` e pertence também ao Volume 3. A associação vem de `volumeMemberships: {"v1-65":[1,3]}`. Pesquisar `V3-015` ou `B065` encontra a mesma obra, sem duplicar status, notas ou progresso.

| Seleção               | Livros | HQs |
| --------------------- | -----: | --: |
| Volume 1              |     80 |   0 |
| Volume 2              |    122 |   0 |
| Volume 3              |     60 |   0 |
| Volume 4              |     57 |   3 |
| Total de obras únicas |    318 |  42 |

A soma das seleções de livros inclui a associação compartilhada de `v1-65`; ela não aumenta o total de obras únicas. As 39 HQs anteriores continuam na seção Quadrinhos. As três novas recebem `sourceVolume:4` e aparecem em **Quadrinhos → Volume 4**. A seleção **Livros → Volume 4** contém somente seus 57 livros.

O staging tem 349 linhas em `sourceMappings`, que representam 348 IDs únicos; `v1-65` tem duas referências de origem. Permanecem 12 obras fora dessa fonte. A API deriva `inUnified:true` para IDs presentes nesse mapeamento e enriquece aliases, preservando o valor original quando não há mapeamento. Nenhum objeto canônico é regravado.

## Contrato da API

`GET /api/catalog` acrescenta `volumeGroups:number[]` a cada obra, derivado de seu volume numérico, `sourceVolume` e `volumeMemberships[id]`. O topo da resposta expõe:

```json
{
  "volumeGroups": [
    { "volume": 1, "label": "Volume 1", "bookCount": 80, "comicCount": 0 },
    { "volume": 2, "label": "Volume 2", "bookCount": 122, "comicCount": 0 },
    {
      "volume": 3,
      "label": "Volume 3",
      "subtitle": "Conhecimento e sociedade",
      "bookCount": 60,
      "comicCount": 0
    },
    {
      "volume": 4,
      "label": "Volume 4",
      "subtitle": "Literatura, arte e imaginário",
      "bookCount": 57,
      "comicCount": 3
    }
  ]
}
```

Os labels e subtítulos opcionais vêm de `volumeDefinitions`. A navegação é gerada pelos grupos disponíveis na seção aberta. IDs aceitam volumes inteiros positivos (`v3-1`, `v4-1` e volumes futuros), mantendo a correspondência entre prefixo e `volume`. Associações com IDs desconhecidos, números inválidos ou repetidos são rejeitadas.

Somente os percursos `nordeste` e `volumes-3-4` são expostos. O primeiro continua com seis etapas e dez referências. O novo tem 12 etapas e 38 referências e aparece na seleção de livros dos volumes 3 e 4. Uma referência a HQ abre os detalhes na seção de quadrinhos, sem misturar as listas. Os demais percursos da fonte não são automaticamente publicados.

Links diretos:

- `/?acervo=livros&volume=3`
- `/?acervo=livros&volume=4`
- `/?acervo=quadrinhos&volume=4`
- `/?acervo=livros&ler=v3-1&arquivo=0`, quando há EPUB local associado; o mesmo vale para IDs V4.

Os backups de acompanhamento e do leitor aceitam os novos IDs. O leitor continua identificando a versão de cada arquivo pelo hash, sem alterar leituras antigas.

## Timeline

**Estante / Timeline** alterna a visualização dentro da seção atual. A preferência é local ao navegador (`biblioteca.visualizacao`); os status permanecem no backend existente.

A Timeline separa **Em leitura**, **Próximas sugestões** e **Concluídos**. Os filtros de livros/HQs, volume, tema, status e busca continuam ativos. A seleção Nordeste usa seu percurso; volumes 3 e 4 usam o percurso correspondente. Dentro da seleção, as referências do percurso vêm primeiro, seguidas das demais obras por prioridade e ordem da fonte.

Marcar uma obra futura como **Lido** remove somente essa obra das sugestões e a inclui nos concluídos. A próxima sugestão é recalculada, preservando a ordem relativa das demais. Voltar para **A baixar** devolve a obra à posição original. Marcar **Lendo** a move para a seção em leitura. Nenhuma ordem de arquivo, ID ou estado paralelo é criado.

Concluídos usam `updatedAt` como última atualização registrada, indicada dessa forma na interface; o campo não é apresentado como data exata de término da leitura. Registros sem data mostram **Sem data registrada** e aparecem depois dos datados. As sugestões são exibidas em lotes para manter a página legível, com **Mostrar mais sugestões**.

## Validação isolada

```sh
npm run typecheck
npm test
npx vite build --outDir dist-volumes-qa
BIBLIOTECA_BUILD_DIR=dist-volumes-qa \
BIBLIOTECA_CATALOG_FILE=~/Developer/biblioteca/_catalogo/biblioteca-volumes-1-a-4.preparacao.json \
npm run test:volumes
```

O roteiro verifica contagens e títulos de cada seleção, links de volume após recarga, alias `V3-015`, rótulos de associação, referências do percurso, transição para HQ, Timeline fora da ordem, persistência e reversão. Um EPUB com texto próprio de teste valida os deep links V3/V4, paginação, posição salva e restauração do backup do leitor.

Os estados dos testes ficam em diretórios temporários sob `data/.volumes-ui-*`, removidos ao terminar. Não são usados `data/estado.json` nem `data/leitura.json` pessoais. O QA usa Playwright Chromium headless, mantendo o navegador compartilhado reservado à sessão de downloads do usuário. Foram conferidos desktop 1536×1024 e mobile 390×844/320×844, sem overflow ou erros de execução.

Evidências em `design/verificacao-volumes-timeline.json` e nas capturas `volume-3-*`, `volume-4-*`, `volumes-menu-mobile.png`, `timeline-volumes-*`, `timeline-sugestoes-mobile.png` e `timeline-concluidos-mobile.png`. As capturas finais já incluem as 119 capas importadas. Substitutos de imagem indisponível não contam como capas reais.

Para os importadores e a auditoria de capas, `BIBLIOTECA_CATALOG_FILE` também seleciona o staging, permitindo integrar ativos sem ativar o canônico antes do backend compatível. O importador preserva a URL bibliográfica HTTP(S) informada no shard, e os detalhes a apresentam como **Consultar ficha da edição**, sem atribuir indevidamente a fonte à Open Library.

## Rodada final após integração das capas

TypeScript e o build `dist-volumes-qa` passaram. O roteiro geral foi executado com `REQUIRE_ALL_COVERS=1`: as 360 capas foram decodificadas, sem falhas de imagem ou JavaScript. Relatório: `design/verificacao-volumes-regressao.json`.

O roteiro `test:volumes` passou novamente com os ativos finais, incluindo Timeline, recarga/reversão e restauração do leitor V3/V4. Para evitar aceitar o rótulo inicial de salvamento antes do debounce, o teste agora aguarda explicitamente a posição persistida pela API antes de navegar ao outro volume e exportar o backup. A aplicação não foi alterada por esse ajuste de sincronização do teste.

As capturas finais de volumes e Timeline foram abertas com `view_image`, em desktop e celular. O candidato validado usa `/assets/index-FR2yPERV.js` e `/assets/index-zr82Ufe6.css` e foi publicado em `dist`. Os chunks anteriores continuam disponíveis para abas que já estavam abertas. A publicação está registrada em `data/publicacao-volumes-3-4.json`, e a conferência visual publicada em `design/captura-volumes-timeline-producao.json`, feita sem escritas no acompanhamento pessoal.

Na integração foi corrigido o detector de arquivos: títulos como **Ailton Krenak: encontros** usam a parte que identifica a obra, em vez de considerar apenas o nome do autor antes dos dois-pontos. Além disso, um arquivo explicitamente associado no manifesto não é reaproveitado por uma suposição de nome para outra obra. Dois testes reproduziram as associações incorretas antes da correção; os 20 testes Node passaram depois. Os dois roteiros de interface também passaram novamente com o backend corrigido, o catálogo canônico e o build publicado. O portal reconhece 61 caminhos locais distintos: 51 EPUBs e dez PDFs.
