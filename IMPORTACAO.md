# Adicionar um livro por link

Entre pela administração do portal e abra **Adicionar por link**. Cole a URL da página ou do arquivo e clique em **Adicionar e baixar**. É possível indicar a seção dos novos títulos e uma obra existente; a detecção automática usa título e autoria para evitar associações entre homônimos.

O processo segue estas etapas:

1. Lê a página e, quando necessário, abre um navegador isolado para aguardar o conteúdo dinâmico.
2. Extrai título, autoria, idioma, formato, MD5 e os servidores publicados na página. O HTML fornecido pelo usuário é analisado sem executar seus scripts.
3. Tenta os servidores em sequência. Redirecionamentos e páginas intermediárias de download são resolvidos antes de transferir o arquivo. Links alternativos de visualização e torrents não entram na fila.
4. Rejeita erros HTTP, respostas HTML no lugar do arquivo, transferências incompletas, EPUBs corrompidos, capítulos ausentes, DRM e MD5 divergente quando a página declara esse checksum.
5. Salva o primeiro arquivo válido, com nome de autoria e título, registra os metadados e disponibiliza **Baixar arquivo salvo**. As tentativas seguintes param. Falhas de armazenamento encerram o processo sem transferir o mesmo livro de todos os servidores.

O progresso e os erros de cada tentativa ficam no painel. Fechar a página não cancela a tarefa. Há ações para cancelar e tentar novamente; após reiniciar o serviço, tarefas incompletas ficam identificadas para retomada. O recomeço faz uma nova transferência, não uma retomada de bytes por HTTP Range.

## Páginas autenticadas

O navegador do servidor não compartilha automaticamente o login do Dia ou do T3. A URL do exemplo fornecido respondeu HTTP 403 e o navegador isolado permaneceu na verificação de acesso durante a conferência. O fluxo real dessa origem depende da sessão/verificação exigida por ela; os testes de download completo usam servidores controlados e um EPUB criado para QA.

Quando necessário, cole o HTML já carregado na opção do formulário, ou informe um link que já aponte para o arquivo. Colar HTML permite descobrir os servidores, mas não transfere cookies e não garante acesso a servidores autenticados. Um administrador também pode configurar `BIBLIOTECA_IMPORT_STORAGE_STATE` com um arquivo Playwright de sessão válido, privado e fora do diretório público. Nunca inclua esse arquivo no Git ou em logs.

## Armazenamento

- `livros/volume-N/`: livros em português.
- `idiomas/<idioma>/`: edições em outros idiomas.
- `quadrinhos/`: HQs.
- `livros/Biblioteca Zero/Originais/`: referências técnicas.
- `_catalogo/importados-web.json`: obras novas e manifesto das importações, gravados juntos por substituição atômica. A fonte canônica e o manifesto dos arquivos anteriores permanecem preservados.
- `_catalogo/capas/`: capas incorporadas no EPUB, quando disponíveis.
- `data/imports.json`: fila e histórico privados, acessíveis apenas pela administração.
- `data/import-staging/`: arquivos temporários, removidos após conclusão, falha ou cancelamento.

Os bytes dos EPUBs e PDFs são preservados. Metadados são registrados no catálogo; arquivos existentes não são sobrescritos. Duplicatas são reconhecidas pelo SHA-256 somente após conferir o arquivo no disco. Notas, leitura e propriedade de exemplares continuam no acompanhamento existente. Novos títulos entram fora do planejamento de leitura até serem organizados pelo usuário.

Inclua os arquivos importados, `importados-web.json` e `data/imports.json` no backup completo da biblioteca. O backup de acompanhamento exportado pela interface não contém os livros.

## Ambiente e validação

Instale as dependências com `npm ci` e o navegador correspondente com `npx playwright install chromium`. O leitor PDF usa `pypdf` no Python existente em `.tools/library-venv` ou `.tools/offline-venv`. Configurações opcionais:

- `BIBLIOTECA_IMPORT_CHROMIUM`: executável Chromium.
- `BIBLIOTECA_IMPORT_PYTHON`: Python com pypdf.
- `BIBLIOTECA_IMPORT_STORAGE_STATE`: sessão fornecida pelo administrador.
- `BIBLIOTECA_IMPORT_MAX_MB`: tamanho máximo por arquivo; padrão 256 MB, até 2048 MB.

A fila executa uma importação por vez. URLs, DNS e cada redirecionamento são conferidos antes da conexão; redes privadas e reservadas são bloqueadas. O navegador isolado usa a mesma política de rede. Cookies da administração do portal não são enviados às fontes.

```sh
npm test
npm run build -- --outDir dist-import-qa
BIBLIOTECA_BUILD_DIR=dist-import-qa npm run test:import
```

Os testes verificam seleção sequencial, interrupção após sucesso, rejeição de HTML e corrupção, MD5, restauração de arquivo removido, cancelamento, histórico persistente, página dinâmica, bloqueio de destinos internos e de acesso público à fila. O QA da interface usa uma biblioteca temporária e verifica o download salvo e o layout em 1440, 390 e 320 pixels.
