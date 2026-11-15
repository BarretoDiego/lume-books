# Consulta pública e administração

O proxy em `4318`, atendido pelo túnel HTTPS, permite consultar o portal, o catálogo, as capas e os arquivos de leitura e áudio sem login. O servidor de aplicação em `4317` continua restrito ao loopback.

Visitantes recebem apenas a disponibilidade dos arquivos. Notas pessoais, status de leitura e aquisição, posições, dispositivos sincronizados e marcações do proprietário não fazem parte das respostas públicas. O leitor e o player permitem navegar e consumir os arquivos prontos sem gravar no acompanhamento global. Ajustes visuais e marcações de visitantes valem apenas na sessão atual.

A entrada `/admin` solicita o usuário e a senha já configurados para a biblioteca e retorna ao portal. Depois do login, o navegador usa a mesma credencial para consultar os dados privados e salvar alterações. `/api/access` informa `canWrite`, sem expor credenciais. Configuração de sincronização, backups, alterações de status, progresso, aprovação de vozes e geração de áudio exigem autenticação. Clientes KOReader conservam sua autenticação nativa.

APIs protegidas respondem `403` sem desafio HTTP automático; somente `/admin` apresenta o desafio de login. Isso evita janelas de senha ao abrir o leitor público. Gravações por origens externas continuam bloqueadas.

## Verificação

```sh
npm test
npm run build
node scripts/verify-public-access.mjs
```

A verificação de interface usa o catálogo e o EPUB `v1-1` existentes, copia um trecho de áudio já preparado para uma pasta temporária e inicia servidores de teste isolados. Ela abre o EPUB como visitante, muda a página, reproduz e pausa o áudio, exige zero requisições de gravação anônimas e confere o login e uma alteração administrativa em estado temporário. Nenhum acompanhamento pessoal é modificado. `BIBLIOTECA_BUILD_DIR` e `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` podem selecionar um build e um Chromium específicos.
