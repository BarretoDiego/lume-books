# Biblioteca instalada e leitura offline

Use **Instalar biblioteca** no portal. Em Chrome/Edge, a instalação também fica no menu do navegador. Em iPhone/iPad, use Compartilhar → Adicionar à Tela de Início. O endereço de produção é HTTPS e tem manifesto, ícones normais/maskable, ícone Apple e favicon próprios. A aba de leitura mostra o título do livro.

**Salvar offline** guarda o EPUB ou PDF neste aparelho. Espere o indicador **Neste aparelho** antes de desconectar. O EPUB abre no leitor integrado; o PDF tem o link **Abrir PDF offline**. **Só neste aparelho** filtra essas cópias. O armazenamento é independente em cada aparelho; remover uma cópia local não remove o livro do servidor. Sem espaço ou com download interrompido, a cópia não recebe o indicador de disponível. Arquivos com hash fornecido e até 32 MB também são verificados por SHA-256.

A primeira alteração pede a senha e a valida no servidor. Após o sucesso, uma sessão persistente fica em cookie HttpOnly/SameSite; a senha não fica no código, no manifesto, no localStorage ou no IndexedDB. O cookie usa Secure no domínio HTTPS. A sessão dura até um ano, sujeita às políticas e à limpeza de dados do navegador. O acesso antigo de administração e o KOReader continuam compatíveis.

A leitura e as preferências, notas e status podem ser salvos sem conexão depois da primeira autorização online. As alterações ficam no IndexedDB antes de qualquer envio, sobrevivem ao fechamento/recarregamento e sincronizam com o aplicativo aberto ao reconectar ou voltar ao primeiro plano. O catálogo e os dados do leitor são guardados localmente; os livros são baixados explicitamente. Áudio e novas importações continuam dependendo de conexão.

Cada alteração enviada tem identificador e versão de origem. Repetir uma entrega não grava novamente. Se outro aparelho alterar a mesma obra/posição, o servidor responde com conflito e a intenção local permanece na fila. O portal mostra a obra e as versões disponíveis: **Usar versão da biblioteca** descarta a intenção local; **Manter minha alteração** confirma a substituição sobre a versão atual. Posições compartilhadas com leitores nativos também conferem a versão do servidor de sincronização. Arquivos de outra edição exigem reabrir o leitor.

O service worker mantém apenas recursos do aplicativo, capas e livros baixados explicitamente. Atualizações substituem o cache da interface e preservam os livros e a fila de alterações. O botão **Atualizar aplicativo** aplica uma versão aguardando ativação. O navegador pode negar armazenamento persistente ou remover dados se o usuário os limpar; os originais e backups do servidor continuam necessários.

## Operação

A configuração privada é `data/estado.json.sync-config.json`, ignorada pelo Git, com permissões `0600`. `webAccess` contém salt, hash scrypt e chave de assinatura; o configurador faz backup privado e preserva a conta nativa. Recebe a senha somente pela entrada padrão, nunca por argumento. Alterar essa configuração revoga as sessões web anteriores após reiniciar o serviço. Não copie o arquivo para `public`/`dist` nem o publique no Git.

```sh
npm run build -- --outDir dist-pwa-next
npm test
BIBLIOTECA_BUILD_DIR=dist-pwa-next npm run test:pwa
```

O teste do PWA usa cópias temporárias de um EPUB/PDF já existentes no acervo, uma senha de teste e estados isolados. Verifica instalação/ícones, senha incorreta, cookie persistente, preservação das notas, download e leitura/recarregamento sem rede, intervalos de PDF, reconexão e conflito entre aparelhos. Não altera o acompanhamento pessoal.
