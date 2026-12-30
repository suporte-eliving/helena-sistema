# eLiving.Play e Helena • contrato 1.0

Aulas abertas, conta opcional, cobrança desativada. A primeira entrega integra somente bancos descartáveis por HTTP local. Produção continua fechada nos dois lados. O curso não recebe acesso ao banco do CRM.

## Cadastro opcional da Play hospedada na Cloudflare

A versão de acesso por código de e-mail usa a função de acesso da Play. O piloto de nove eventos do servidor Node é independente. Em uma instalação nova, ambos os receptores ficam desligados.

O perfil `production-registrations` aceita somente dois eventos assinados por uma conexão da escola. O alias externo `eliving-cursos` corresponde à empresa `eliving` no CRM. A Helena confere o UUID e o slug da organização ativa, o UUID da conexão e a data de início aprovada. O aluno continua na Play, com as aulas abertas e sem usuário interno do CRM.

- `student.created` requer conta criada a partir do início definido, e-mail verificado, declaração de maioridade pelo aluno e adesão expressa para atendimento em até 15 minutos após o cadastro. Os canais de campanha ficam desautorizados. Um vínculo preexistente não recebe nova permissão de comunicação.
- `student.updated` registra a retirada sem retransmitir o nome ou o e-mail. A retirada prevalece mesmo se chegar antes da adesão. O recebimento do pedido de retirada não atesta a exclusão de um contato com outras relações comerciais.
- O histórico de aulas, as métricas de progresso e os certificados ficam na escola. Os campos de atividade são nulos. Visitantes e quem não aceitar continuam com acesso às aulas.

### Preparação no ambiente isolado

1. Conferir em banco descartável as migrações 9247 e 9252 e a tabela de adesão da Play. Antes de qualquer uso real, validar compatibilidade, cópia recuperável e reversão para os bancos envolvidos. Nunca reaplicar o instalador em produção.
2. Manter a conexão desligada até a revisão conjunta. No servidor da Helena, preparar `ELIVING_PLAY_ORG_ID`, `ELIVING_PLAY_CONNECTION_ID`, `ELIVING_PLAY_CUTOVER_AT` em UTC com milissegundos e `ELIVING_PLAY_WEBHOOK_SECRET` em um cofre. A chave de assinatura tem 32 bytes aleatórios em hexadecimal minúsculo. A chave da fila da escola é distinta. Nunca levar chaves ao navegador.
3. A tabela `play_registration_binding` começa vazia. Para receber, ela exige vínculo habilitado da empresa, conexão e instante de corte. Conferir o mesmo corte nos dois servidores. O perfil da escola é `new-adults-v1`. A escola assina o corpo e a hora da tentativa, usa HTTPS e recusa redirecionamentos.
4. Com dados fictícios, verificar recusa, adesão, consulta do recibo, entrega repetida, conflito, fila interrompida, retirada e troca de empresa. Conferir a ausência de mensagens, leads automáticos, importação de histórico e vínculos entre empresas.
5. Para pausar novas adesões, usar o modo `withdraw-only` da escola e `withdraw_only` no vínculo. Processar retiradas pendentes e revisar registros em conflito antes de desativar o transporte. Preservar os comprovantes e o acesso normal às aulas.

## Piloto isolado de nove eventos no servidor Node

### Identidade e percurso

- A origem é `eliving-play`. A única combinação habilitável neste piloto é `staging` com `play-hml`. O fluxo de nove eventos fica restrito ao teste. O corpo nunca escolhe a organização.
- A conta confirmada de um adulto pode registrar fatos. Visitantes estudam sem gravar em um usuário compartilhado. Contas locais sem e-mail verificado, menores e idade desconhecida não participam da entrega identificada.
- O identificador da escola é estável por aluno. O CRM associa a ficha por e-mail verificado na organização da conexão. Mudança de e-mail conflitante fica para revisão. Um responsável pode ter mais de uma jornada. Uma recusa geral na Helena prevalece.
- O primeiro currículo publicado inclui a abertura e as quatro aulas do Ato 1. O código é `ELIVING_PLAY_T01`, o identificador é `curso-eliving-play-ingles-musical` e a versão é 1. Uma nova edição precisa de versão própria.
- A confirmação de e-mail no Supabase passa por `POST /api/auth/confirm`. Repetir a confirmação não restaura consentimentos antigos. A tela de preferências grava as escolhas independentes de e-mail e WhatsApp. O número digitado em formulário de interesse não comprova titularidade.

## Eventos

| Evento | Condição |
| --- | --- |
| student.created | Primeiro perfil confirmado e elegível |
| student.updated | Mudança de perfil ou de consentimento por canal |
| course.started | Primeiro progresso do curso, sem contar favorito |
| lesson.completed | Primeira conclusão da aula da versão publicada |
| module.completed | Todas as aulas do ato, incluindo o Ato 0 como grupo próprio |
| course.progress_updated | Revisão da contagem de aulas concluídas |
| course.completed | Todas as aulas da versão concluídas, com total positivo |
| certificate.issued | Primeira emissão elegível do Ato 1. Reimprimir preserva o código |
| student.inactive | Uma ocorrência por período de ausência a partir de 14 dias completos |

O envelope contém `eventId` no formato `evt_<uuid_v4>`, `eventType`, `schemaVersion` igual a `1.0`, `idempotencyKey`, `occurredAt`, `source`, `student`, `course`, `module`, `lesson`, `progress`, `certificate` e `inactivity`. Blocos não aplicáveis recebem null. A chave de negócio segue `eliving-play:<eventType>:<identidade do fato>`. Perfil, consentimento e progresso têm versões próprias. Somente eventos de perfil carregam nome e e-mail. A voz do aluno não entra no evento.

O construtor em `integracoes/helena/contract.js` e os nove exemplos executáveis em `integracoes/helena/examples.js` são as referências. O receptor valida o JSON com esquema estrito. Dados de consentimento exigem booleanos reais e comprovantes por canal.

## Entrega e recibo

A rota é `POST /api/v1/webhooks/eliving-play/{connectionId}`. O último segmento é um UUID v4 público. O segredo permanece no servidor. O corpo JSON tem limite de 32 KiB. Os cinco cabeçalhos são `X-Eliving-Play-Platform`, `X-Eliving-Play-Schema-Version`, `X-Eliving-Play-Event-Id`, `X-Eliving-Play-Timestamp` e `X-Eliving-Play-Signature`.

A mensagem assinada é a data UTC da tentativa com milissegundos, um ponto e os bytes do corpo. A assinatura HMAC-SHA256 segue em hexadecimal com prefixo `sha256=`. A janela de cinco minutos é inclusiva. Uma nova tentativa preserva o evento, a data original, a chave e os bytes. Apenas a data de envio e a assinatura mudam.

Uma entrega nova retorna HTTP 202 após gravar o recibo e a entrada assíncrona na mesma transação. Uma repetição compatível recebe HTTP 200 com o mesmo recibo. O JSON contém `data.receiptId` e `data.eventId`. Conflito material retorna 409. O evento interno `play.received` contém a referência do recibo. O consumidor projeta a jornada e descarta o corpo do recibo. A confirmação do transporte e a conclusão do processamento são etapas diferentes.

## Homologação local

1. Manter os bancos separados. Na escola, aplicar as migrações pendentes em ordem até 0008 antes de receber tráfego. No CRM, aplicar a migração 9247 em banco isolado com uma organização fictícia ativa de slug `play-hml`. Nunca executar o instalador integral sobre banco já inicializado.
2. Deixar `OPEN_ACCESS_MODE=true` e `HELENA_INTEGRATION_ENABLED=false`. Com administrador fictício, abrir a fila em Ops ou chamar `POST /api/ops/helena/simulate` com `eventType` e ler `GET /api/ops/helena/outbox`. A simulação permanece retida, mesmo com o piloto ligado. Não usar dados reais.
3. O receptor requer `ELIVING_PLAY_RECEIVER=staging`, `ELIVING_PLAY_ORG_ID`, `ELIVING_PLAY_CONNECTION_ID` e `ELIVING_PLAY_WEBHOOK_SECRET`. Na escola, usar `HELENA_ENVIRONMENT=staging`, `HELENA_COMPANY_ID=play-hml`, `HELENA_WEBHOOK_URL` sob 127.0.0.1 com porta explícita e a rota acima, `HELENA_WEBHOOK_SECRET` e `HELENA_CUTOVER_AT` em UTC com milissegundos. Gerar segredo exclusivo com pelo menos 32 bytes aleatórios. Não armazenar valores em arquivos versionados.
4. Só o processo isolado de ensaio liga a entrega após o corte. O piloto não aceita servidor externo. Aguardar o consumidor e conferir a tela de integrações do CRM. Se faltar o perfil, o recibo aguarda cadastro. O vínculo posterior reencaminha os fatos pendentes.
5. Para interromper, desligar a entrega e a entrada, reiniciar os processos de teste e guardar a fila. O histórico legado e as simulações nunca são promovidos automaticamente. Não apagar a fila, não reenviar em lote e não conceder autorização por padrão.

Ainda falta validar a sessão real do Supabase Auth incluindo confirmação adiada, o acesso privado ao Storage, a drenagem completa em uma instalação isolada da Helena e a configuração de atendimento. Não ligar campanhas, pagamento ou números reais nesta fase.

## Componentes na Helena

- Entrada em `app/api/v1/webhooks/eliving-play/[connectionId]/route.ts`. O prefixo de webhooks já tem autenticação própria no projeto.
- Contrato e consumidor em `lib/eliving-play`. A entrada chama `fn_play_receive` e o consumidor chama `fn_play_apply`. O despacho usa o registro central de `event_log`.
- Tela administrativa em `/app/integrations/eliving-play`. Sem uma conexão de teste completa, a integração não é divulgada em outras empresas. O resumo não devolve o conteúdo dos eventos.
- A função `fn_play_preview_channel` é exclusiva de prévia. Recebe a versão de consentimento esperada, a confirmação de sincronização e, no caso de WhatsApp, o estado do canal e a confirmação do telefone. Reavalie antes de qualquer ação. Não há transporte de campanha ligado.
- Contatos novos do curso recebem uma restrição preventiva de marketing geral identificada pela origem `eliving-play:bloqueio-preventivo`. Isso não representa uma escolha feita pelo aluno. Os comprovantes específicos ficam no vínculo do aluno. Contatos pré-existentes mantêm as regras e a origem da empresa.
- O atendimento voluntário depende de um número oficial conferido e roteamento de fila. Interesse comercial e assinatura futura são fluxos separados, fora dos nove eventos. O ERP não modifica funis, planos, pedidos ou cobranças no piloto.

## Recuperação

Se o envio falhar, suspender a origem primeiro. Conferir recibos e pendências pelos identificadores antes de religar o trabalhador. Não transformar uma simulação ou item legado em entrega. Se houver conflito de perfil, revisar o vínculo sem substituir o cadastro já existente. Manter os dados de homologação separados e sem acesso cruzado às bases. A reversão de código mantém o histórico em tabelas aditivas. Não apagar estruturas ou autorizar migração em produção por este guia.
