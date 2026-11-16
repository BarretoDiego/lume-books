# Simulador do Xteink X4 Pro

Abra `/simulador/` ou **Meu Xteink → Experimentar o X4 Pro agora**. Funciona em navegador de computador e celular; HTTPS ou localhost são necessários. O simulador comunitário executa o código C++ real do firmware recompilado para WebAssembly, com substitutos para o hardware. Não executa o `.bin` do aparelho nem reproduz todos os efeitos físicos.

## Uso

1. Escolha CrossInk 1.6.1 ou CrossPoint Reader 2.0.0 e clique em **Ligar simulador**. A primeira execução baixa e confere aproximadamente 10 MB. As próximas usam a cópia local.
2. Toque/clique na tela e nas teclas desenhadas do aparelho, ou use os controles abaixo. No teclado: ↑/↓ passam páginas, Enter confirma, Esc volta, H vai ao início, P é energia e S é repouso. Clique na tela para direcionar o teclado ao leitor.
3. Em **Da biblioteca**, busque título/autoria e carregue até 20 arquivos por envio. Abra **Explorar arquivos → books** no firmware. Os bytes dos EPUBs são conferidos; o simulador não reescreve metadados nem os arquivos originais.
4. **Apenas tela** remove a moldura da visualização. **Ampliar leitor** usa uma área maior; os controles continuam disponíveis. **Capturar** baixa uma imagem do leitor.
5. Use **Exportar cartão** para guardar livros, configurações e posição nativa. O ZIP pode ser restaurado no simulador de outro navegador; reinicie após restaurar.

O cartão virtual fica no IndexedDB deste navegador e desta origem, separado por firmware e versão. No Mac e no homelab são origens diferentes. Limpar os dados do navegador pode apagar o cartão. Exporte uma cópia para preservá-lo. Há bloqueio por Web Locks contra duas abas escrevendo simultaneamente no mesmo cartão quando o navegador oferece essa API.

A interface permite importar arquivos locais, criar pastas, baixar e remover arquivos do cartão. Os arquivos existentes são preservados nas importações comuns. A restauração de ZIP substitui arquivos de mesmo nome apenas no cartão virtual. Há limite de 100 MB por arquivo e 150 MB de conteúdo restaurado.

## Funcionalidade e limites

Menus, layout, temas, fontes, parser de EPUB, leitura, navegação e arquivos de progresso são os do firmware. O armazenamento é um cartão virtual; as estatísticas e posições de teste ficam separadas do acompanhamento pessoal do portal. Nenhuma credencial nativa pessoal é copiada automaticamente para ele. KOSync poderá afetar leitura real se o usuário o configurar dentro do próprio firmware.

A bateria e o cabo USB são condições simuladas. Reinicie para aplicar os valores. Rede usa a conexão e as permissões HTTP do navegador, com um catálogo OPDS do portal pré-configurado. Serviços externos podem bloquear requisições por CORS. O simulador não cria hotspot, não expõe USB, não grava um aparelho e não mede consumo, desempenho, memória limitada do ESP32, ghosting ou qualidade física da tela e-ink. OTA e atualização por cartão não constituem prova de flash físico.

PDF não ganha um renderizador nativo: gere um XTC em **Meu Xteink → Preparar PDFs** e importe-o no cartão virtual. Fontes e dicionários podem ser importados nas pastas esperadas pelo firmware.

## Operação

- `server/simulator-runtime.json` fixa versões, commits de fonte, URLs, tamanhos e SHA-256 dos builds e da moldura.
- `node scripts/prepare-simulator.mjs` prepara os arquivos em `data/simulator-runtime/`. Esse diretório é ignorado pelo Git. O código do portal não precisa de Emscripten ou PlatformIO em produção.
- `/api/simulator` informa os builds e sua disponibilidade. `/simulator-assets/` serve somente arquivos da lista fixa, com bytes conferidos. Nenhuma pasta de dados pessoal é publicada por essa rota.
- COOP `same-origin` e COEP `require-corp` são aplicados à página do simulador e aos seus artefatos, permitindo os pthreads/SharedArrayBuffer do Emscripten. A biblioteca conserva sua política normal.
- O service worker mantém os cabeçalhos de isolamento na navegação offline. O runtime confere SHA-256 antes de manter os assets em `biblioteca-simulator-runtime-v1`; firmware, cartão e leitura podem reiniciar offline após a primeira preparação.
- Avisos MIT e créditos acompanham os arquivos e estão acessíveis no rodapé. `third_party/reader-simulator/` preserva os avisos do projeto de integração.

Validação isolada, sem alterar status/notas da biblioteca pessoal:

```sh
node scripts/prepare-simulator.mjs
npm test
npm run build -- --outDir dist-simulator-next
BIBLIOTECA_BUILD_DIR=dist-simulator-next npm run test:simulator
```

O teste usa uma biblioteca temporária, um EPUB real copiado do acervo, os dois runtimes nativos, toque/gestos em contexto móvel, navegação offline, backup e persistência. Não usa aparelho físico. `PLAYWRIGHT_CHROMIUM_EXECUTABLE` permite escolher o Chromium instalado.

## Fontes e proveniência

- [Reader Simulator](https://github.com/PewPewzxc/reader-simulator) e [versão para navegador](https://github.com/PewPewzxc/reader-simulator/blob/main/web/README.md).
- [CrossPoint Simulator](https://github.com/crosspoint-reader/crosspoint-simulator): camada de simulação dos dispositivos.
- [Emscripten: pthreads](https://emscripten.org/docs/porting/pthreads.html) e [IDBFS](https://emscripten.org/docs/api_reference/Filesystem-API.html#filesystem-api-idbfs).
- CrossInk: `v1.6.1`, commit `9914146eeae7b46b300f475a16c32426fc02ec1f`.
- CrossPoint: `2.0.0`, commit `42d58daaabcf469a2e5e1ba871714fb9dcf51d29`.

Os builds são os publicados pelo Reader Simulator em `web-builds-2026-11-03`; o hash e o commit da integração ficam no manifesto versionado. A execução foi validada no navegador, sem afirmar aceitação em hardware real.
