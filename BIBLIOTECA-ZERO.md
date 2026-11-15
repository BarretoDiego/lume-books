# Biblioteca Zero

Acervo de consulta separado dos livros e quadrinhos, disponível em http://127.0.0.1:4317/?acervo=zero.

A importação preserva as 76 linhas da planilha e reúne 72 materiais únicos. Foram consolidadas as três ocorrências do curso MIT Electromagnetics and Applications e as duas ocorrências de University Physics Volume 2 e Astronomy 2e. Cada contexto de uso, área, prioridade, requisitos e observações continua em `references`; `areas` permite localizar o mesmo material em mais de uma área sem duplicar status e notas. Os aliases incluem os identificadores de todas as linhas de origem.

O portal agora separa três dimensões: seção do acervo (Livros, Quadrinhos ou Biblioteca Zero), coleções/volumes ou áreas e tipo de material. Os 360 registros de leitura anteriores permanecem intactos. A Biblioteca Zero acrescenta 21 cursos, 29 acervos, 11 manuais, oito projetos e três normas. As 12 áreas são as fornecidas na planilha. As prioridades são de consulta e independem do planejamento de leitura.

## Planejamento

Os IDs técnicos usam `zero-N`, com `volume:technical` e `timelineEligible:false`. O backend força a exclusão dessa seção, mesmo que uma entrada recebida tenha `timelineEligible:true`. A interface mantém uma segunda proteção no componente Timeline. A visualização técnica não oferece o botão Timeline e permanece em seu catálogo de referências mesmo quando o navegador havia selecionado essa visualização para os livros. Marcar uma referência como Lendo ou Lido não a coloca nas sugestões ou no histórico da timeline planejada.

Status e notas usam o mesmo armazenamento e backup do catálogo; não há um segundo acompanhamento. O leitor e sua posição por arquivo continuam compatíveis com os IDs antigos e com os novos, quando houver EPUB local associado.

## Origem e conteúdo

Fonte preservada: `../_catalogo/Biblioteca_Zero_Reconstruir_Civilizacao.xlsx`. Extração completa em `../_catalogo/biblioteca-zero.fonte.json`; conciliação em `../_catalogo/revisao-biblioteca-zero.json`. A preparação anterior à ativação está em `../_catalogo/biblioteca-zero.preparacao.json`.

Foram mantidas as abas Comece aqui, Exemplo motor elétrico, Arquitetura offline e Plano de aquisição, acessíveis no Guia da Biblioteca Zero. Essas abas são conteúdo de referência da planilha e não foram executadas como tarefas. As fontes e condições de acesso são as informadas na planilha; não há alegação de validação atual de disponibilidade, licença ou versão. Os cartões usam o tipo de material e a origem, sem simular capas de livros para projetos ou acervos.

## Validação

Os testes de backend verificam exclusão obrigatória da timeline, áreas compartilhadas, persistência após reinício e restauração de backup em arquivos temporários. `scripts/verify-technical.mjs` verifica filtros combinados, fontes, aliases de linhas consolidadas, status/notas após recarga, exclusão da timeline após marcar Lido e navegação em desktop e celulares de 390 e 320 pixels. Os roteiros do catálogo anterior e dos volumes também foram executados contra a preparação completa; eles continuam verificando as 360 capas reais dos livros e quadrinhos, separadamente dos 72 materiais técnicos.

Relatórios: `design/verificacao-biblioteca-zero.json`, `design/verificacao-zero-regressao.json` e `design/verificacao-volumes-timeline.json`. Os testes não usam os arquivos de acompanhamento pessoais.

A publicação está registrada em `data/publicacao-biblioteca-zero.json`. A inspeção do portal publicado, sem gravações no estado pessoal, consta em `design/captura-biblioteca-zero-producao.json`. Os hashes dos status, notas, posições de leitura, manifesto de arquivos e índice de capas foram preservados durante a publicação.

Para executar o roteiro técnico contra o build em uso: `npm run test:technical`. Para um build de QA, use `BIBLIOTECA_BUILD_DIR` e, se necessário, `BIBLIOTECA_CATALOG_FILE` para selecionar o catálogo de preparação.
