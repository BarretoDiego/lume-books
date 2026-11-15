# Biblioteca, leitura e áudio

O portal roda em http://127.0.0.1:4317. A Biblioteca Zero possui arquivos locais individuais e dois ZIPs em `../_catalogo/pacotes`: seis volumes EPUB e o conjunto de 38 arquivos EPUB/PDF. Os arquivos atendem a 25 das 72 referências; 47 portais, cursos ou obras ainda precisam de aquisição. Cada ZIP inclui índice HTML sem dependência de internet, fontes, idiomas, versões, cobertura e checksums. Os PDFs originais estão preservados. Apenas os capítulos publicados do Novo Onde não há médico estão reunidos; isso é indicado no catálogo.

No Xteink, use EPUB e confirme o suporte do firmware. No KOReader, use EPUB ou PDF. Os seis EPUBs de eletrônica são em inglês; os materiais da Hesperian em português estão em PDF. Preserve uma segunda cópia em outro disco. A versão portuguesa de Onde não há médico arquivada é de 2009 e está identificada como referência histórica.

A navegação permite encontrar a mesma obra por tema, forma, território, autoria e seleção. Status e notas pertencem ao ID da obra e são compartilhados entre esses agrupamentos. A origem das planilhas continua disponível em um filtro secundário. Quadrinhos e Biblioteca Zero permanecem separados; referências técnicas nunca entram na timeline.

## Sincronização

O processo principal também inicia um serviço compatível com KOSync na porta 4318. Abra “Dispositivos e progresso compartilhado” para obter endereço de rede, usuário e senha. O portal pela rede local exige esses dados. O Mac precisa estar ligado e acessível. Não há serviço externo contratado nem porta de roteador aberta por esta configuração.

Configure o servidor personalizado no KOReader e, se disponível, no firmware CrossPoint do Xteink. Use comparação por conteúdo e exatamente o mesmo EPUB nos aparelhos. Hash parcial compatível com KOReader e alias por nome são resolvidos para o mesmo arquivo. O protocolo mantém a posição nativa entre leitores compatíveis. Entre o navegador e leitores nativos a retomada é aproximada ao capítulo; aceitação nos aparelhos reais ainda precisa ser feita. Renomear/converter ou usar outra edição pode separar o progresso.

O leitor web oferece “Sincronizar progresso”. Movimentos explícitos na leitura publicam um marcador; abrir ou reformatar o livro não envia um avanço automático. O progresso de dispositivos tem backup próprio e não modifica o status “Lido” da biblioteca.

## Áudio em avaliação

“Vozes e audiobooks” oferece amostras em português de Kokoro/Dora e Qwen3-TTS VoiceDesign. As vozes não foram aprovadas automaticamente. Avalie pronúncia, ritmo, pausas, diálogos e constância; aprove uma voz no portal antes de iniciar geração. “Ainda não serve” impede novas gerações com o perfil. O teste automático de transcrição ajuda a detectar omissões, mas não comprova qualidade de interpretação.

Os modelos rodam no Apple Silicon pelo ambiente `.tools/audio-venv`. Os pesos permanecem no cache local do Hugging Face. A geração utiliza trechos curtos, armazena AAC e permite reprodução com HTTP Range, avanço e velocidade ajustável. O processo prepara um buffer de oito trechos por vez e conserva os anteriores. Os perfis presentes são em português; outros idiomas precisam de voz validada específica.

“Ouvir · prévia”, nos detalhes de um EPUB local, abre o player. “Continuar no texto” retoma a mesma edição. O marcador interno usa capítulo e deslocamento no texto; o ponto dentro do áudio é estimado pelo tempo do trecho. A posição local do leitor continua guardada em CFI. Troca de mídia e leitor externo envolve aproximações explicitadas na interface. PDFs digitalizados, DRM, tabelas e fórmulas não recebem uma conversão automática para narração.

Os dados pessoais permanecem em `data/estado.json` e `data/leitura.json`; a sincronização usa `data/estado.json.sync.json`. A senha fica em arquivo privado separado, `data/estado.json.sync-config.json`. Aprovações de voz e áudio ficam em `data/audio`. Não remova esses arquivos ao atualizar o portal.

## Verificação

`npm test` verifica o backend e os protocolos. `npm run test:journey` verifica os agrupamentos, a timeline, arquivos locais, prévias, HTTP Range e a passagem de um trecho de áudio real para o leitor EPUB, usando estado temporário. Os scripts de leitor, volumes e Biblioteca Zero também usam acompanhamento isolado.
