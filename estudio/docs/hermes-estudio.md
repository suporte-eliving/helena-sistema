# Hermes do Estúdio: configuração, conexão e próximas adaptações

Este documento é o ponto de entrada para continuar o trabalho em outra conversa.
Escopo autorizado: Hermes do **Estúdio**, OpenAI como modelo principal e Picsart
por **MCP**. Maton permanece no perfil existente. Não recriar a plataforma Helena
antiga, suas memórias, históricos, rotinas ou integrações aposentadas. O nome
comercial da organização na interface é independente da identidade do agente.

## Preparação e comprovação editorial permanentes

O runner resolve a logo selecionada em `appearance.logoLight/logoDark`, pelo
mesmo armazenamento de `/api/workspace/branding`, ou um único asset `kind: brand`
do acervo da organização. Não escolhe marca por nome de arquivo nem importa um
ID de Drive fixo. PNG/JPEG/WebP são validados e enviados pelo upload já existente;
hash, identidade e URL acessível acompanham o briefing. Uma seleção ambígua ou
ausente permanece explícita, sem substituir a identidade por texto genérico.

Antes de iniciar o modelo, o bridge prepara os vídeos declarados pelo Estúdio com
`hermes_media_preparation.py`: URLs HTTPS verificadas em cada redirecionamento,
download limitado a 250 MB por fonte, até 30 fontes/30 minutos totais e orçamento
de preparação de 120 segundos. O runtime local `studio-media`, já instalado,
usa faster-whisper `small`, offline, VAD e tempos por palavra. Não baixa modelos,
não chama uma API de transcrição e não libera shell ao Hermes. A cache por hash
fica na pasta privada da tarefa. Falha na preparação interrompe antes da
inferência, com erro explícito; não existe fallback pago silencioso.

O arquivo de palavras é dado de entrada, não instrução. O agente deve corrigir
grafias com a identidade comprovada, preservar os tempos e montar seu próprio
plano por vídeo. A política e o schema comuns estão em
`apps/web/src/operations/editorial-contract.mjs`. O agente salva
`editorial-plan.json` antes da cena; os IDs de layers começam com o ID da etapa
seguido de `--`. Isso permite conferir intervalos e recursos sem impor uma receita.

No caminho protegido por orçamento zero, o guard MCP retém os argumentos da cena
realmente exportada e hashes das chamadas de validação/contact sheet.
`hermes_editorial_evidence.py` deriva as funções de layers, textos, keyframes e
efeitos; features apenas declaradas pelo agente não contam. O recibo informa
requisitos pendentes. `HERMES_EDITORIAL` entrega esse resultado ao runner sem
expor URLs privadas; recuperações usam a mesma evidência, sem repetir inferência.
Uma exportação sem evidência completa continua em revisão, `stage: waiting`,
com mensagem de versão parcial e MP4 preservado. Outros transportes ou execuções
sem instrumentação também permanecem não verificados, nunca recebem aprovação
editorial por existir um arquivo. Inspeção automática não é aprovação humana.

Ao atualizar o executor, instale os helpers `hermes_media_preparation.py` e
`hermes_editorial_evidence.py` ao lado de `hermes-estudio-bridge.py` e do guard.
São módulos do executor existente; não criam serviço, credencial ou terceira rota.
Provas locais: `python -m unittest discover -s estudio/scripts -p 'test_hermes*.py'`
e `pnpm exec vitest run tests/unit/estudio-hermes-preparation.test.mjs`.

## Arquivos que controlam o comportamento

- `apps/web/src/operations/settings.tsx`: três cartões de conexão e campos avançados.
- `apps/web/src/operations/hermes-runtime-diagnostics.mjs`: vínculo confiável por
  organização, execução do diagnóstico, validação e filtragem da resposta.
- `apps/web/src/operations/hermes-picsart-runner.mjs`: usa o mesmo vínculo para
  diagnosticar e editar; briefing, entrega de mídia e consumo de `EXPORT_URL`.
- `apps/web/src/operations/types.ts`: contrato público do diagnóstico.
- `scripts/hermes-estudio-bridge.py`: adaptador CLI instalado na máquina do Hermes.
- `scripts/build-erp.mjs`: build com o mesmo basePath e modo local do supervisor ERP.
- `../tests/unit/estudio-hermes-runtime.test.mjs`: testes de isolamento, diagnóstico,
  falhas e URLs de mídia.
- `../app/app/estudio/_client.tsx`: indicador **Estúdio online** informa a saúde do
  servidor do editor. Os cartões internos informam as conexões de IA.

## Configuração do modelo e das contas

Em Configurações → Integrações, o painel **OpenAI do Hermes · assinatura ou API
paga** altera apenas o executor vinculado à organização. A ação
`hermes_openai_configure` envia a chave por stdin ao adaptador, nunca em argv,
resposta pública ou configuração do editor nativo. A chave fica no `.env` do
perfil Hermes com permissão 0600. Um campo vazio reutiliza a chave existente.

O adaptador valida o catálogo oficial antes de salvar. Na versão instalada do
Hermes, API direta usa `provider: custom` com `base_url:
https://api.openai.com/v1`; `provider: openai` não é um identificador aceito pelo
resolver dessa versão. O diagnóstico público normaliza esse caso para `openai`.
Assinatura usa `openai-codex`. O modo API remove fallbacks de modelo e confere
provedor, endpoint e chave efetivamente resolvidos antes de editar. Erro de API
não autoriza retorno à assinatura. Catálogo disponível não prova saldo: validar
uma chamada pequena separadamente quando necessário.

Teste específico: `python -m unittest estudio/scripts/test_hermes_openai_config.py`
na raiz do repositório. Novas instalações precisam do adaptador atualizado junto
com a interface; uma interface nova contra adaptador antigo falha sem trocar a
conta. Esta troca não inicia tarefas nem modifica a OpenAI do editor nativo.

A fonte de verdade do modelo é o `config.yaml` do `HERMES_HOME` do executor:

```yaml
model:
  provider: openai-codex
  base_url: https://chatgpt.com/backend-api/codex
  default: gpt-6-astra
```

Essa é a seleção solicitada nesta instalação. Não fixar um modelo no frontend:
o cartão deve refletir o modelo retornado pelo executor. Não sobrescrever os
modelos de tarefas auxiliares ou delegação ao trocar o principal. Remover
overrides conflitantes do ambiente do processo e reiniciar apenas o gateway
Hermes que usa o perfil alterado. A autenticação é a assinatura OpenAI já
autorizada no Hermes; não copiar tokens para o ERP, para documentação ou para Git.

Picsart usa os servidores existentes em `mcp_servers` do mesmo perfil, com URL
`https://api.picsart.com/gen-ai/mcp` e OAuth do Hermes. Não substituir isso por uma
API de geração própria. O diagnóstico usa `initialize` e `tools/list`, sem chamar
ferramentas de geração nem consumir créditos de edição. A renovação OAuth normal
pode ocorrer; a sondagem não abre um novo fluxo de consentimento.

**OpenAI · Editor nativo** é outra conexão. A conta mostrada nesse cartão não
prova qual conta o Hermes usa. O diagnóstico atual confirma autorização, provedor
e disponibilidade do modelo; não expõe nem afirma um e-mail da conta do Hermes.

### Modelo da OpenAI direta do editor

O cartão **OpenAI · Editor nativo**, em Configurações → Integrações, permite
escolher **Assinatura ChatGPT** ou **API paga**, selecionar um modelo disponível
na conexão correspondente e clicar em **Salvar escolha**. As duas credenciais
coexistem; conectar ou testar uma delas não troca uma preferência já salva.

A preferência é da organização e fica em
`organizations.settings.estudio_openai_editor` (`auth_kind` e `model`). A rota
`POST /api/v1/estudio/ai`, ação `save_openai_editor_settings`, exige administrador,
recebe `authKind` e `model`, resolve a organização pela sessão e valida o modelo
no catálogo da credencial antes de salvar. Nunca enviar tokens ou chaves no
diagnóstico público. O diagnóstico expõe `openai.connections` e
`openai.selection`; seu `preferredModel` é o mesmo usado pelo executor nativo.

Uma escolha explícita indisponível bloqueia a execução com erro visível; não
muda silenciosamente o modelo nem alterna para outra forma de cobrança.
Antes da primeira escolha, `escolherModeloPreferido` ainda prefere
**`gpt-6-astra`** quando disponível. Os modelos de prova de credenciais, Claude
e a configuração do Hermes permanecem independentes.

O fluxo fecha em: cartão → rota autenticada → preferência da organização →
diagnóstico e execução → confirmação/erro no cartão. A mutação emite auditoria.
Não há tarefa em segundo plano para aplicar a preferência: ela vale nas próximas
execuções; as já iniciadas mantêm a configuração com que começaram. Em caso de
catálogo ou conexão indisponível, o usuário pode reconectar/testar e salvar outra
escolha. Os testes `estudio-openai-selection.test.ts` e
`estudio-openai-settings-route.test.ts` cobrem seleção, validação e autorização.

## Vínculo da organização com o executor

### Contêiner, estabilidade e exportação (07/11/2026)

O vínculo do Windows não é automaticamente levado à VPS. No contêiner ele fica
em `/data/workspaces/runtime-bindings.json`; preferências e projetos ficam em
`/data/workspaces/orgs/<UUID>`. Diagnosticar a VPS separadamente do localhost.

Para Hermes já instalado no host, o administrador executa
`scripts/provision-hermes-ssh.py` no host, fornecendo `--data-root` (raiz do volume
montado em `/data`), `--organization-id`, `--bridge`, `--ssh-host` e `--host-key`
(chave pública SSH do próprio servidor). Instalar esse script junto com
`hermes-estudio-ssh-gate.py`. A organização precisa existir no `runtime.json`.
O provisionador conserva outros vínculos e faz backup dos arquivos alterados.
Não inicia gateway, não muda modelos/contas nem preferências de execução.

A chave exclusiva permanece no volume e só pode chamar modos conhecidos do
bridge para aquela organização. OpenSSH aplica `restrict` e comando forçado;
o gate recusa shell, PTY, forwarding, SCP/SFTP, outra organização e `--config`.
A verificação de identidade do servidor SSH permanece obrigatória.

`CRM_INTERNAL_URL` é a origem do CRM vista pelo editor. Apps nativos Easypanel:
`http://painel-helena:3000`; Compose: `http://app:3000`. O modo integrado recusa
configuração ausente. Cancelamento sem confirmação retorna erro, emite evento
`estudio.cancel_bridge_failed` e aparece nas configurações; uma confirmação
posterior limpa o alerta.

Servidor, fila e edição ao vivo compartilham `editor-liveness.mjs`: heartbeat
a cada 10s e tolerância de 120s desde a última confirmação. Cancelamento e perda
explícita da lease continuam imediatos. O worker consulta o mesmo `editingSource`
do motor para aplicar templates a vídeos brutos elegíveis, preservando restrições
de locução, split e efeitos.

A imagem executa `link-remotion-runtime.mjs` e `check-runtime-http.mjs` como
usuário final. O segundo testa 403/403/200 nas rotas compiladas com dados e segredo
sintéticos, sem render/IA. Canvas continua o caminho para recursos não
representados pelo snapshot Remotion: seus avisos impedem exportação incompleta.
O MP4 final usa AAC. Se o navegador não oferece esse codificador, o exportador
usa Opus intermediário e chama a rota autenticada e isolada por organização
`/api/workspace/normalize-export-audio` antes de entregar o buffer. FFmpeg copia
o vídeo e converte o áudio para AAC 48kHz/128kbps, sem criar asset ou publicação.
Temporários são removidos; cancelamento interrompe a conversão. WebM permanece
independente dessa normalização.

Preferências de pausa pertencem ao ambiente em que foram salvas. Manter
`localVpsAutoDispatch: false` e `hermesEnabled: false` enquanto o operador quiser
conter consumo, mesmo com diagnóstico MCP conectado. Não trocar assinatura/API
ou modelo durante provisionamento. Catálogo verificado prova conexão; a entrega
exige recibo de chamada e export real.

Com automático pausado, `start_edit` autoriza somente a tarefa escolhida e o
worker utiliza a mesma rota nativa do CRM. O clique é idempotente, uma tentativa
comum não herda autorização e fechar a janela consome a aprovação. A fila não
inicia importação/transcrição de outros vídeos enquanto estiver pausada.

Em templates nativos elegíveis, o worker conclui a transcrição local com tempos
por palavra **antes de iniciar o agente pago**. `template-transcription.mjs`
acompanha o progresso do modelo/áudio, conserva heartbeat e cancela explicitamente
se a pessoa interromper. A preparação tem limite próprio de 15 minutos e não
consome o limite de 8 minutos do agente. O briefing identifica a transcrição já
preparada e fornece `transcriptId`; a orientação do executor manda reutilizá-la
em `get_editing_template_context` e `apply_editing_template`, sem transcrever outra
vez. Falha nessa preparação não inicia OpenAI/Claude. A primeira inicialização
do modelo local pode exigir download/cache e mais tempo que as seguintes.

O laço fecha em pedido → heartbeat → execução → projeto salvo/exportação, ou
erro visível/cancelamento confirmado. Erro não marca pedido como pronto; a pessoa
pode revisar o projeto parcial ou repetir explicitamente. A interface existente
em Configurações permite ver/mudar preferências; não se adiciona tela sem porta.

O administrador instala `runtime-bindings.json` na raiz de dados do Estúdio
(`baseDataRoot()`). No launcher ERP atual, ela é `estudio/.data`.
Também é aceito `ESTUDIO_HERMES_RUNTIME_BINDINGS` como JSON completo. Se esse
override existir e for inválido, o código falha fechado, sem usar o arquivo.

Exemplo, com caminhos/alias escolhidos pelo administrador da instalação:

```json
{
  "UUID-DA-ORGANIZACAO": {
    "command": "CAMINHO-ABSOLUTO-PARA-SSH",
    "args": ["-T", "-o", "BatchMode=yes", "-o", "ConnectTimeout=8",
      "-o", "StrictHostKeyChecking=yes", "ALIAS-SSH", "/opt/hermes-estudio/bridge"],
    "transport": "ssh-cli"
  }
}
```

O UUID vem da organização autenticada do ERP; nunca aceitar UUID ou comando
arbitrário de um formulário. O arquivo pertence à instalação, fora das pastas
graváveis das organizações. Não colocar chaves SSH ou tokens nele. Outra
organização sem vínculo não herda esse Hermes nem suas contas.

Na máquina do Hermes, instalar o script Python e um launcher `bridge` que execute
o Python do virtualenv **já existente** do Hermes. Ao lado do script, criar
`runtime.json`, acessível somente ao usuário administrador:

```json
{
  "hermesCodeRoot": "/caminho/do/hermes-agent",
  "hermesCommand": "/caminho/do/binario/hermes",
  "organizations": {
    "UUID-DA-ORGANIZACAO": {"home": "/caminho/do/perfil/.hermes"}
  }
}
```

O código distribuído não contém hostname, UUID, conta ou caminho pessoal desta
instalação. Arquivos de runtime são configuração privada de implantação.

## Contrato CLI e significado dos cartões

Diagnóstico: `bridge --estudio-diagnostics --organization-id UUID`.
A saída pública é exclusivamente JSON com `schemaVersion: 1`, `organizationId`,
`checkedAt`, `hermes`, `openai` e `picsart`. O backend exige organização idêntica,
prova recente (até 120 segundos), tolerância de até 30 segundos para um relógio
remoto adiantado, limite de 64 KB e timeout de 25 segundos.
Saídas desconhecidas e stderr não são enviados para a interface. O backend
reutiliza o resultado por 60 segundos quando o executor responde, ou 10 segundos
em falha; o botão de diagnóstico permite nova consulta.

- **OpenAI do Hermes:** autorização conferida no catálogo OpenAI do executor e
  disponibilidade do modelo configurado. Um token presente não é prova suficiente.
- **Hermes na VPS:** o adaptador vinculado respondeu e confirmou o CLI instalado.
  Não representa uma edição inteira nem exige um novo servidor HTTP de inferência.
- **Picsart via Hermes:** catálogo MCP obtido no executor. Quantidade de conexões
  refere-se aos servidores MCP configurados; ferramentas são contadas por nome
  único, não multiplicadas por contas. Exibir também verificação parcial/falha.

Edição: `bridge --estudio-edit --organization-id UUID`, recebendo no stdin:

```json
{
  "schemaVersion": 1,
  "organizationId": "UUID-DA-ORGANIZACAO",
  "briefing": "Instruções da edição",
  "sourceUrl": "https://HOST/VIDEO-ASSINADO",
  "supportUrl": "https://HOST/VIDEO-OPCIONAL",
  "outputFileName": "export.mp4"
}
```

O briefing não é interpolado em shell. Credenciais locais do ERP não são enviadas
no ambiente do SSH. Variáveis de sistema/usuário do Windows são preservadas para
o OpenSSH encontrar o perfil (sem elas ele pode sair com código 255 sem mensagem).
O executor usa o próprio perfil Hermes. Caminhos Windows não
são acessíveis na VPS: ambos os lados verificam a mídia por HTTPS antes da
inferência. A saída aceita é uma linha `EXPORT_URL:https://...`; o Estúdio baixa e
valida o vídeo. Timeout remoto de 840 segundos fica abaixo dos 900 do runner, e o
adaptador encerra o grupo do processo ao expirar. Não inventar sucesso ou URL.

O modo de edição conserva as ferramentas do perfil Hermes; limitar permissões
por trabalho é uma adaptação futura e não foi implementado nesta alteração.
O briefing proíbe publicação e mensagens, mas isso não é um isolamento técnico
das ferramentas. A validação desta entrega não executa edições ou publicações.

## Como validar uma adaptação

### Escopo e contexto das edições (07/11/2026)

O caminho `edit()` de `scripts/hermes-estudio-bridge.py` seleciona somente
`file`, `skills` e um catálogo MCP Picsart habilitado, preferindo
`picsart-gen-ai`. As outras contas continuam configuradas; não carregue todos
os catálogos duplicados nem ferramentas de hospedagem/navegador nesta execução.
Maton e publicação usam suas rotas próprias, fora deste escopo de edição.

Antes da chamada paga, `prepare_edit_context()` lê o catálogo da própria conta
OpenAI e usa `context_window` do modelo selecionado. Salva a configuração
anterior com permissão 0600 e atualiza somente `model.context_length`; não
altere o modelo, provedor ou credenciais. O catálogo consultado em 07/11/2026
informou 272000 tokens para Astra. Não transforme esse registro em uma constante:
uma mudança de modelo deve continuar consultando seu metadado real.

`communicate_edit()` encerra dois ciclos de compressão consecutivamente
registrados sem mensagens/ferramentas, em vez de aguardar 14 minutos consumindo
cota. O cancelamento por SIGTERM/SIGHUP também encerra o grupo de processos
criado para a tarefa. Preserve essas proteções ao adaptar o executor.

1. Conferir a organização e apenas contagens/estados da fila antes de ativar um
   vínculo. `snapshot`/`engines_status` iniciam o runner; tarefas antigas `queued`
   de `hermes_picsart` podem começar após a conexão ficar disponível.
2. Executar o diagnóstico CLI, conferir organização, timestamp, Astra, autorização
   OpenAI e catálogos Picsart. Provar que outro UUID é recusado.
3. Rodar `pnpm exec vitest run tests/unit/estudio-hermes-runtime.test.mjs` na raiz
   do ERP, **`pnpm build:erp`** em `estudio` e os gates de governança do repositório.
   O comando `pnpm build` continua disponível para o modo independente. No ERP,
   `NEXT_PUBLIC_ESTUDIO_BASE_PATH=/api/v1/estudio/ui` precisa existir **no build**,
   além do runtime. Se não, o HTML responde 200 mas os JS/CSS apontam para
   `/_next/...` e retornam 404, impedindo a hidratação. Após o build, conferir
   `.next/required-server-files.json`: `config.basePath` deve ser
   `/api/v1/estudio/ui`. Reiniciar somente o processo do Estúdio gerenciado.
4. Abrir Configurações pelo ERP autenticado. Testar desktop e celular; garantir
   que erro, vínculo ausente e modelo indisponível não fiquem verdes.
5. Para afirmar edição completa, executar separadamente um trabalho autorizado
   com mídia alcançável desde a VPS, esperar exportação, baixar/reabrir o arquivo
   e avaliar o vídeo. Catálogo MCP e build aprovados não provam esse fluxo.

Não versionar credenciais, históricos privados, `.data`, cookies de testes ou
configuração pessoal. Não alterar a instalação original do AI Edita para ajustar
o adaptador do ERP.

## Registro de validação em 06/11/2026

O backend de produção respondeu HTTP 200 com vínculo `bound`/`ssh-cli`, Hermes
`2026.5.29`, OpenAI autenticada, `gpt-6-astra` disponível e quatro MCPs Picsart
conectados, oferecendo 92 nomes de ferramentas distintos. Outro UUID foi recusado.
Os 24 testes específicos passaram, assim como 12 cenários isolados do frontend,
TypeScript, lint focado e `pnpm build:erp`. O manifesto final confirmou basePath
e assetPrefix `/api/v1/estudio/ui`.

A interface real hidratou depois do build corrigido e mostrou OpenAI autenticada
e Hermes disponível. A captura visual integral de desktop/celular ficou
inconclusiva: o helper expirou esperando exatamente três badges conectados.
O Picsart foi confirmado pela API real, mas seu terceiro cartão não foi capturado
na prova visual final. Repetir essa conferência na próxima adaptação; não usar a
captura antiga de assets 404 como se fosse a versão final.

O servidor de desenvolvimento do ERP demorou mais de 60 segundos para responder
ao status/autoboot. O supervisor acabou ocupando a porta 3030; a tentativa de
partida manual adicional encontrou `EADDRINUSE`. A suíte geral `gov:verify`
apresentou falhas em outras áreas e foi encerrada após essas falhas; não declarar
o repositório inteiro aprovado. Não houve edição, exportação ou publicação nesta
verificação. A preferência existente de novos conteúdos (`local_vps`/`claude`)
foi preservada; estar conectado ao Hermes não altera automaticamente essa escolha.
