# Receitas editoriais no Estúdio existente

Atualizado em 2026-11-09. Este documento registra implementação e limites; não certifica qualidade de um vídeo que ainda não foi exportado e revisado.

## Duas rotas, uma galeria

As rotas continuam `local_vps` (Estúdio no EasyPanel) e `hermes_picsart` (Picsart pelo MCP existente). Nenhum serviço Motion Studio, autenticação, banco, biblioteca visual ou catálogo persistente paralelo foi criado. O legado `financeiromaxnutrition` é uma origem de referência e proveniência, não uma terceira rota.

`src/templates/agent-templates.ts` continua como registro das receitas nativas consumidas pela galeria e pelas ferramentas `list_scene_templates`/`add_template_scene`. A Caixinha existente foi preservada, sem cópia; `editorial-templates.ts` fornece treze receitas adicionais. Todas as novas receitas têm um builder efetivo no contrato `custom-scenes` já utilizado pelo editor.

| ID estável | Componente implementado | Uso e limite principal |
| --- | --- | --- |
| caixinha-de-resposta | Cartão de pergunta e destaque GSAP existentes | Vídeo de resposta em 9:16; outros formatos são recusados explicitamente. |
| manchete-viva | Palavras em sequência, filete e apoio | Afirmação verificável na abertura ou virada. |
| licao-divertida | Alternativas, progresso e confirmação | Exige 2–3 alternativas e resposta correta confirmada; não inventa respostas. |
| ensaio-editorial | Título serifado, fio e fonte | Contexto, argumento ou pausa editorial. |
| colagem-de-revista | Papéis, fita e traço SVG em camadas | Usa vetores; fotografias continuam como assets reais na timeline. |
| traco-de-atelie | Traço SVG progressivo e tipografia | Destaca uma ideia curta, sem reconhecimento automático do objeto. |
| grao-analogico | Perfuração, textura determinística e título | Tratamento da camada gráfica; a gradação da filmagem é independente. |
| codigo-vivo | Terminal, cursor e revelação por caractere | Texto escapado; nada é executado como comando. |
| centro-de-comando | Barras comparáveis, valores e fonte | Exige dados reais e fonte; não admite barras negativas. |
| demo-real | Etiqueta, seta e alvo sobre filmagem real | Exige descrição da ação visível; não simula uma tela de produto. |
| minimal-monumental | Título grande, filete e apoio | Ênfase breve; fundo transparente exige revisar contraste da filmagem. |
| numero-em-cena | Contagem, unidade, título e fonte | Exige valor e fonte; não inventa métricas. |
| diorama-3d | Volume procedural Three.js e legenda | Cubos e base 3D reais; não é importador GLB nem tipografia extrudada. |
| motion-fintech | Notificação e cartões em sequência | Conteúdo real/aprovado; não representa transação fictícia como concluída. |

## Como selecionar sem carregar toda a biblioteca

1. Consulte `list_scene_templates({compact:true})` somente quando precisar descobrir as receitas disponíveis.
2. Escolha pela função da mensagem, material disponível, lugar na narrativa e área livre da filmagem. A seleção do usuário prevalece sobre uma preferência estética automática.
3. Consulte `list_scene_templates({templateId:"ID"})` para receber apenas o contrato escolhido. O comportamento sem filtro permanece compatível com os clientes anteriores.
4. Use `add_template_scene` com o `sceneId` efetivamente retornado e parâmetros validados. Os treze novos builders usam `principal`; a Caixinha mantém seus dois IDs anteriores.
5. Posicione a cena nos tempos finais da fala e na área livre conferida em quadros. Mais de uma função pode coexistir quando há hierarquia e espaço; não transforme isso em sobreposição contínua.

O brief inclui somente a seleção, suas funções e limites. O mapa completo de 24 primitivas/11 estilos não é anexado a todo pedido. A direção do usuário não é truncada por nenhum dos quatorze builders. O teto de entrada continua sendo responsabilidade do intake; o teste verifica um marcador no fim de uma direção com mais de 12 mil caracteres.

As durações sugeridas são decisões editoriais, não ordens para cortar o vídeo inteiro. Pedido de vídeo completo preserva início, fim, duração e áudio, salvo autorização explícita para cortes. O template não autoriza transcrição paga, geração de assets, chamada ao modelo ou publicação.

## Geometria, fontes e execução

- O tamanho real do projeto é fornecido por `addTemplateScene`, substituindo dimensões sugeridas pelo agente. Não há canvas vertical oculto sendo exportado em formato horizontal.
- Os novos builders aceitam `topo`/`altura` em porcentagem e limitam a região a 92% da altura. Área mínima, comprimento da copy, alternativas, dados e cores são validados antes da cena.
- `fonteTexto` e `fonteTitulo` precisam existir em `fonts/bundled-fonts.mjs`. `fonte` é a **origem do dado**, não a família tipográfica.
- `prepareSceneDocument` incorpora somente fontes do manifesto estático, como data URI, a partir dos assets empacotados. A entrada HTML não escolhe caminhos do disco. A CSP e a allowlist de bibliotecas permanecem as existentes.
- `document.fonts.ready` precede medição, ajuste de texto e publicação de `renderAt`. Quando texto excede a região, a cena retorna erro explicando como ajustar; não entrega palavras silenciosamente cortadas.
- Cada quadro depende do tempo informado; não há relógio, timers ou aleatoriedade. A mesma posição após avançar/retroceder produz os mesmos pixels nos ensaios.
- Diorama usa a biblioteca Three.js já instalada pela allowlist existente. Nenhum pacote Remotion adicional é necessário para estes builders HTML. Isto não afirma equivalência com todos os componentes React do legado.

## Proveniência e cobertura sem duplicação

`editorial-resource-map.ts` guarda os 24 IDs de primitivas e os 11 IDs de estilos, seus destinos e limites. É documentação de capacidade e proveniência; não é outra base operacional. Estados `adapted`, `partial`, `existing` e `not_ported` descrevem implementação; **nenhum significa aprovação criativa READY**. Os novos templates mantêm `creativeApproval:"pending"` até avaliação de vídeo final.

Fontes do inventário, identificadas por SHA-256:

- Receitas: `375a783dc3c9d8a229f6de898eb051890d704914834359c9154ba6bf15b42bc5`.
- Primitivas: `cec2cfc7d660f7ce217bcd1c79ce12ac704978bc46855828479de90910412433`.
- Estilos: `4986caac549291365c899b3100420925e42f0f7a008779ba1d1d1a6837a082be`.

Algumas funções já têm destino nativo e não foram copiadas: `light-leak` continua em `list_effects`/`add_effect`; texto de nome/cargo usa `add_text`/`update_element`; mídia em composição usa `insert_media_batch` e transforms; lettering e grade musical usam as ferramentas existentes. Esses destinos têm limites declarados: não são todos os presets animados originais, não inferem credenciais, não autorizam dividir uma filmagem solicitada em tela cheia e precisam de revisão no render escolhido. Texto 3D extrudado continua não portado.

O mapa histórico do Picsart encontrado no legado (build 55.72) está desatualizado. O snapshot vivo da auditoria é 55.104.0, com 89 templates, 69 looks e 67 receitas. Nenhum nome do legado deve ser convertido em ação MCP sem consultar o schema vivo. Os builders deste documento pertencem à rota nativa; não foram apresentados como recursos Picsart.

## Validação e limites da evidência

- `tests/editorial-templates.test.ts`: IDs únicos, treze HTMLs distintos, parâmetros/dados, escape de HTML, canvas real, filtro compacto, preservação da direção e cobertura do mapa.
- `tests/bundled-scene-fonts.test.mjs`: fontes empacotadas em data URI, caminho restrito ao manifesto, allowlist e CSP preservadas.
- `estudio/scripts/validate-editorial-scenes.ts`: utiliza o mesmo `prepareSceneDocument`, bloqueia HTTP, verifica quadros em 0,6/2,5/4,6 s, overflow, limites de texto e igualdade de captura após voltar ao mesmo tempo. Aceita 9:16, 1:1, 16:9 e ensaio de copy longa por variáveis de ambiente.

Os relatórios e PNGs da auditoria ficam fora do código em `work/auditoria-studios-20261109/editorial-scenes-bundled` e `editorial-scenes-long`, separados por formato. A Caixinha é bloqueada fora de 9:16. Copy extensa que não cabe deve constar como rejeição segura, separada de uma cena efetivamente renderizada. Esses ensaios comprovam execução de componentes, não exportação completa de um projeto, sincronismo da fala, publicação na VPS ou aprovação visual definitiva.

Não houve chamada paga de IA, render Picsart, instalação de biblioteca ou alteração do legado para validar estes componentes. O planejamento de uma edição por modelo continua sujeito à credencial e política de custo do fluxo já existente.
