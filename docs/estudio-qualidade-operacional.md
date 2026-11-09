# Qualidade operacional do Estúdio

## Arquitetura preservada

Existem somente duas rotas de produto: `local_vps` e `hermes_picsart`. Canvas, Remotion, Three.js, FFmpeg, transcrição e cenas HTML são componentes da rota nativa. Não são um terceiro Estúdio nem uma escolha extra de cobrança. O Picsart continua sendo chamado pelo MCP autenticado do Hermes.

O catálogo operacional nativo é `AGENT_TEMPLATES`. A procedência de recursos do projeto antigo fica em `editorial-resource-map.ts`, como documentação de cobertura, sem outro serviço ou catálogo concorrente. Recursos parciais continuam identificados como parciais.

## Pedido e planejamento

- Direção adicional: até 60.000 caracteres. Pedido montado: até 100.000 caracteres. Excesso gera erro antes do envio, sem truncamento silencioso.
- A criação registra comprimento em caracteres/bytes e SHA-256. Os executores conferem o recibo antes de iniciar uma edição nova. Pedidos anteriores sem recibo continuam compatíveis.
- `lib/estudio/editor-guidance.ts` é a orientação do editor nativo. O texto integral da pessoa chega por `get_edit_request`; contexto de capacidade e transcrição é acrescentado separadamente.
- Preservar tomadas, ordem, fala, duração e enquadramento é o padrão. Alterações dependem da direção. Escolher efeitos não autoriza cortes, aceleração ou crop.
- O agente consulta a lista compacta e depois os parâmetros da receita selecionada. Usa o catálogo instalado, sem reenviar todos os esquemas a cada tarefa.

## Receitas e animação

As 14 receitas usam o contrato existente `add_template_scene`. Cada uma tem finalidade, materiais necessários, funções e parâmetros. Dados numéricos exigem valor/unidade/fonte; quiz exige resposta válida; demonstrações usam a mídia real. A logo oficial deve ser importada, nunca imitada por texto.

O executor nativo permite somente a rota exata `/api/workspace/scenes` para iniciar, consultar e limpar o render autenticado da organização. A rota ausente causava 403 em edições automáticas, mesmo com o motor disponível. Rotas adjacentes e URLs externas continuam recusadas. A receita também pode rejeitar uma área pequena demais; isso exige ajustar a composição ou usar outra ferramenta, sem forçar texto cortado.

Tempo de projeto permanece `MediaTime` em ticks e `FrameRate` racional. A conversão para quadros ocorre na fronteira do render. Cenas devem ter `renderAt(seconds)` determinístico, inclusive seek reverso. Não se cria um relógio paralelo de CSS para renderizar vídeo.

Fontes locais são descritas uma vez em `fonts/bundled-fonts.mjs`, compartilhadas pelo layout e pelos renderizadores. O Remotion aguarda o carregamento. Fonte específica não empacotada exige o exportador compatível do editor; não é silenciosamente substituída para forçar sucesso. Cenas HTML recebem apenas arquivos locais permitidos, sob a política de conteúdo existente.

## Estados de qualidade

Um recibo de fila não comprova render. Um MP4 decodificável não comprova qualidade editorial. As evidências são separadas:

1. Pedido aceito: recibo do texto completo.
2. Planejamento/edição: ferramentas e timeline realmente executadas.
3. Render: arquivo final existente.
4. Verificação técnica: metadados, dimensões/duração/FPS esperados quando disponíveis, presença de áudio esperado, decodificação do arquivo inteiro e hash SHA-256.
5. Revisão visual/editorial: enquadramento, rostos/mãos/ação, logo, leitura e sincronização perceptual.
6. Publicação: ação separada e explicitamente autorizada.

`qualityReport.status = technical_pass` representa somente a etapa 4. `visualReview = pending` é deliberado: os testes automáticos não reconhecem qualidade criativa, identidade da marca ou sincronismo labial. A interface exibe essa diferença. Arquivos antigos sem relatório não recebem selo retroativo.

A verificação compara duração/FPS com o snapshot no Remotion e roda novamente no arquivo normalizado que entra no acervo. Essa segunda etapa cobre também as exportações Canvas e Hermes. Ela não deduz automaticamente a duração desejada de um prompt livre.

## Recuperação e custo

O editor nativo registra `ai.estudio_editor_usage_recorded` na auditoria existente da organização. `phase=step` guarda somente os contadores informados pelo provedor e os nomes das ferramentas; `phase=summary` guarda o total da execução, sem somá-lo novamente aos passos. `request_id` identifica a execução e `resource_id` identifica a tarefa. Ausência de contadores é `null`, nunca zero. Em falha/cancelamento, `completed_steps_only` identifica a cobertura parcial. Tokens não comprovam cobrança monetária nem percentual de cota da assinatura; ambos ficam desconhecidos. O registro não guarda prompt, respostas, imagens ou segredos.

No nativo, falha de exportação deve retomar a timeline salva. No Hermes, recibos privados vinculados à organização/tarefa permitem consultar o job já enviado. Se faltar um recibo suficiente, o sistema falha explicitamente; não supõe entrega e não inicia outra inferência para fingir recuperação.

Planejamento por modelo, geração/transcrição externa, render e hospedagem são custos distintos. Ausência de chamada ao modelo em um teste técnico não significa que a preparação desta alteração ou futuros pedidos abertos sejam gratuitos. Operação sem preço confirmado não deve ser descrita como custo zero. Credenciais/provedor não são trocados silenciosamente após um erro de saldo ou autenticação.

No bridge vinculado do Hermes, `picsartExtraCreditBudget: 0` ativa uma barreira no processo de edição, sem copiar o perfil nem trocar `HERMES_HOME`. A lista permitida exige contrato gratuito conferido; operações pagas/desconhecidas são recusadas, inclusive por handlers antigos após atualização do catálogo. Sampling MCP fica desabilitado nesse processo. Consultas de job só acompanham o recibo de um export gratuito permitido. Mudança incompatível no contrato ou runtime bloqueia a execução; não desativa a proteção silenciosamente. O arquivo privado `cost-events.jsonl` registra decisões, sem credenciais ou argumentos de mídia.

Essa política não é um teto financeiro universal: planejamento por modelo permanece separado, valores positivos não recebem a garantia do modo zero e runtimes HTTP/CLI externos sem o bridge não têm essa barreira. O modo zero usa composição JSON, validação e exportação gratuitos; não promete paridade com ferramentas bloqueadas. Ausência de preço conhecido de transcrição não autoriza chamá-la nesse modo.

Silêncio é preservado no modo automático: arquivo sem áudio ou áudio silencioso não recebe uma trilha por conta própria. O pós-processamento só acrescenta música/fundo quando essa opção foi escolhida explicitamente.

## Validação reproduzível

O fluxo de interpretação, configuração comum e comprovação dos novos pedidos está documentado em [Planejamento editorial dos dois motores](estudio-planejamento-editorial.md). O Cérebro expõe a mesma política consumida pelos executores; não existe uma terceira estrutura de edição.

- `node --test estudio/scripts/studio-quality.test.mjs estudio/scripts/remotion-export-policy.test.mjs estudio/scripts/link-remotion-runtime.test.mjs`
- `node estudio/scripts/check-export-quality.mjs`: codec real, arquivo truncado, duração incorreta, cancelamento e áudio.
- `node estudio/scripts/check-soundtrack-policy.mjs`: silêncio preservado byte a byte no modo automático e trilha real somente no modo solicitado.
- `python -m unittest discover -s estudio/scripts -p 'test_hermes*py'`: bridge, recibos, barreira de orçamento e bootstrap, sem planejamento pago.
- `estudio/scripts/validate-editorial-scenes.ts`: quadros dos componentes, proporções, limites de texto e seek; resultado não equivale a aprovação de um vídeo completo.
- `node scripts/check-studio-quality-http.mjs --worker` dentro da imagem nativa: servidor compilado, organização isolada, ponte MCP com agente de teste determinístico, pedido longo, render, acervo e reexportação. Nenhuma chamada paga de planejamento. Executar somente em janela técnica, com portas 3031/3032 disponíveis.

Os relatórios da execução devem registrar commit, ambiente, versões, casos aprovados/falhos e artefatos. Uma mudança só é descrita como publicada depois de conferir o código do contêiner, saúde HTTP e teste do caminho efetivo.

## Referências técnicas

- [Fontes e carregamento no Remotion](https://www.remotion.dev/docs/fonts)
- [Aguardar recursos antes do render](https://www.remotion.dev/docs/delay-render)
- [Bundle e diretório público](https://www.remotion.dev/docs/bundle)
- [Render de mídia](https://www.remotion.dev/docs/renderer/render-media)
- [Animação por quadro](https://www.remotion.dev/docs/animating-properties)
- [Guia de qualidade](https://www.remotion.dev/docs/quality)

As versões instaladas devem ser verificadas no ambiente. Exemplos da documentação mais nova não autorizam usar APIs ausentes na versão instalada.

O Dockerfile fixa Codex CLI 0.167.0 e Claude Code 2.1.319, versões verificadas na imagem EasyPanel de origem desta alteração. Rebuild não atualiza esses executores implicitamente.
