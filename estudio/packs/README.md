# Material reutilizável do Estúdio

A biblioteca guarda a composição, não as credenciais nem os vídeos de uma empresa.
Ela é utilizada pelo adaptador MCP do Hermes já instalado; o caminho preparado não
inicia o modelo OpenAI. A fila livre atual do Estúdio continua sendo um caminho
separado: a seleção automática deste pacote na interface ainda não está integrada.

## Disponível

`caixinha-resposta-24s-v1`: quatro vídeos, quatro cartões de até seis palavras,
1080 × 1920, 30 FPS e 24 segundos. A distribuição padrão dos vídeos é 9 + 5 + 5 + 5
segundos. Os cartões entram em 0, 6, 12 e 18 segundos; o fechamento de marca ocupa
20–24 segundos e substitui visualmente esse trecho da filmagem. A fala pode
continuar sob o fechamento, por isso precisa ser conferida.

Uma única imagem PNG oficial é reutilizada na assinatura e no fechamento. A marca
nunca é substituída por texto ou imagem gerada. Logos já presentes na filmagem
precisam de revisão para evitar duplicação. A posição padrão não garante área
segura em todo novo vídeo: se cobrir rosto, ação ou legenda, crie uma nova versão
da composição e confira uma amostra antes de exportar.

`catalog.compact.json` é um índice de descoberta dos 89 itens do catálogo nativo
consultado no Picsart em 07/11/2026. Não representa 89 pacotes prontos ou testados.
Não envie esse índice inteiro ao modelo em cada edição; consulte só o item relevante.

## Separação permanente

- Pacote versionado: cenas, fontes por referência, animações e regras de duração.
- Perfil privado da organização: logo aprovada, hash, ID real do Picsart e fontes.
- Trabalho privado: quatro mídias HTTPS já importadas, dimensões e duração reais,
  cortes, textos, trilha autorizada e transcrição real com tempos, quando houver.
- Saída por versão: cena, manifesto, comando curto, recibo do job e revisão.

O perfil e o trabalho têm de pertencer à mesma organização vinculada na execução.
Mantenha-os fora do Git, com acesso restrito. Não coloque tokens em URLs ou arquivos.

## Preparação e execução

Use `scripts/hermes_prepared_library.py` para preparar sem chamar serviços externos.
Use `scripts/hermes_prepared_execute.py` para validar e exportar via o MCP já
autenticado do Hermes. Os dois recebem `--job`, `--brand`, `--organization-id` e
`--output`. O executor aceita `--preview-at 21` para uma amostra PNG do fechamento.
As credenciais são carregadas pelo bridge existente; nunca pelo arquivo de trabalho.

O manifesto identifica a cena por SHA-256. Uma mudança exige outra pasta de versão.
Uma exportação concluída reutiliza seu recibo; uma pendente consulta o mesmo job.
Uma submissão sem resposta é bloqueada para reconciliação, evitando render duplicado.
Uma falha não autoriza repetição automática. Os arquivos e recibos são material
operacional privado: não devem ser publicados como páginas abertas.

Trilha é opcional e exige `approved: true` por trabalho. Sem transcrição não há
legenda inventada. A fala aprovada reduz a trilha durante as janelas transcritas.
Vídeo curto demais, corte que interrompe frase ou pedido de geração paga bloqueiam
a preparação. Metadados de duração devem vir da inspeção real da mídia.

Este caminho não usa inferência de modelo nem solicita geração paga. Isso não
garante ausência de limites, custos de infraestrutura ou mudanças comerciais do
Picsart. O recibo não significa aprovação visual, audição integral nem publicação.

## Revisão antes da entrega

Confira amostras em 2, 7, 13, 17, 19, 21 e 23 segundos e assista ao vídeo completo:
logo original, acentos, legibilidade, rostos/mãos, ação, enquadramento, transições,
fala e música. Confira também a exportação efetiva, duração e formato; a renderização
do Picsart pode precisar do normalizador de áudio do fluxo de entrega do Estúdio.
O executor preparado fornece o arquivo do Picsart e não envia/publica automaticamente.
Depois do download autorizado, `scripts/hermes_prepared_media.py entrada.mp4 saida.mp4`
normaliza o áudio para AAC 96 kbps, preserva os 720 pacotes de vídeo por hash,
confere duração de 24 segundos e decodifica o arquivo completo. Não aprova a parte
editorial nem substitui a escuta. Requer ffmpeg/ffprobe; caminhos alternativos podem
ser informados com `--ffmpeg` e `--ffprobe`. Nunca sobrescreve o arquivo de saída.

O comando longo POST-0025 é referência editorial, não um texto a reenviar a cada
execução. As regras estáveis agora ficam no pacote; os detalhes variáveis ficam no
trabalho. Novos formatos devem ganhar seus próprios pacotes revisados.
