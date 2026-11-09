# Execução e validação do Estúdio integrado

O editor original é a referência funcional. A integração acrescenta autenticação do ERP, contexto por organização e entrega por canais do CRM; não deve usar o diretório de dados do aplicativo original.

## Dois caminhos de edição

Decisão do produto, confirmada em 08/11/2026:

1. **Picsart via MCP (`hermes_picsart`)**: o Hermes coordena e o Picsart executa a edição e renderização pelas ferramentas MCP da conta vinculada. Não substituir esse caminho silenciosamente por edição no servidor próprio.
2. **Estúdio próprio no Easypanel (`local_vps`)**: “local” significa o servidor da instalação. O executor próprio deve ter acesso às suas orientações de edição, mídia persistida, efeitos e renderização compatível. O computador do usuário não deve ser requisito para manter o processamento em execução. As credenciais desse executor são independentes das credenciais do Hermes.

### Estado verificado e lacunas

Instalação de dependências, disponibilidade de skills, execução do agente, renderização e revisão do vídeo final são verificações distintas. Não apresentar uma instalação do perfil Hermes como prova da capacidade do executor próprio.

- As 48 entradas de skills instaladas no host da VPS estão no perfil Hermes. O contêiner do Estúdio não recebe automaticamente esse diretório.
- No ERP, `worker.tsx` chama `run_editor_agent`; `lib/estudio/contas-ia.ts` executa o agente por AI SDK, com as ferramentas MCP disponibilizadas pela aba e instrução própria. Esse caminho não lê automaticamente as skills do Hermes.
- A fila própria ainda exporta por `editor.project.export()` no navegador, com prazo de quatro minutos. Hospedar essa página no Easypanel não torna o processamento independente da aba.
- Remotion e FFmpeg estão instalados no serviço e passaram por testes básicos. A reprodução fiel de todos os recursos da timeline e a exportação completa de um trabalho real precisam de validação específica.

Para concluir o segundo caminho: disponibilizar skills ao executor nativo de forma seletiva; executar a fila no servidor; escolher o renderizador pelas capacidades reais da timeline; preservar trabalho e permitir nova tentativa somente de exportação; verificar o MP4 final com mídia, texto, logo, áudio e efeitos. Nunca remover silenciosamente recursos incompatíveis nem trocar de motor sem uma decisão explícita do fluxo.

## Build e inicialização local

Execute na pasta `estudio`, em PowerShell:

```powershell
$env:NEXT_PUBLIC_AI_EDITA_LOCAL_MODE = '1'
$env:NEXT_PUBLIC_ESTUDIO_BASE_PATH = '/api/v1/estudio/ui'
pnpm --filter @opencut/web build
```

As duas variáveis públicas fazem parte do build. Alterar somente o ambiente do processo que executa um build antigo não atualiza o navegador. O supervisor em `lib/estudio/supervisor.ts` inicia o artefato em `estudio/apps/web/.next`, configura o modo local privado e a assinatura do proxy e mantém os dados em `estudio/.data`, separados por organização. O diretório `.next` contém código gerado, não os projetos.

O health integrado fica em `/api/v1/estudio/ui/api/health`. Para estar pronto, precisa responder 200 com `X-Estudio-Mode: erp` e `X-AI-Edita-Storage: sqlite`. Uma resposta HTTP genérica não é suficiente. As APIs de dados exigem o contexto assinado pelo ERP; não devem ser expostas diretamente ao navegador sem o proxy.

## Pacote para contêiner

`Dockerfile.estudio` exige o lockfile do Estúdio e usa `pnpm deploy --prod --offline --ignore-scripts` para empacotar as dependências já obtidas no estágio de build. A receita inclui o servidor standalone, os arquivos estáticos, a fonte da composição e a árvore isolada de dependências de produção. Durante o build da imagem, ela verifica a compilação da composição e prepara o navegador Remotion. O serviço roda como o usuário `node`. `AI_EDITA_DATA_DIR` aponta para o volume `/data/workspaces`, e o endereço externo de mídia termina em `/api/v1/estudio/public-media`.

O build local no Windows não substitui `docker build -f Dockerfile.estudio .` e o teste de renderização na imagem Linux. A receita precisa ser publicada e implantada pelo fluxo de distribuição antes de afetar uma VPS existente.

As verificações de empacotamento e o render Remotion com mídia sintética passaram em ambiente isolado no Windows. A construção e a execução da imagem Linux permanecem pendentes. A autenticação de provedores, a edição por IA e os envios ou publicações em canais externos também precisam de validação própria.

## Verificações de regressão

Na raiz do ERP:

```powershell
pnpm exec vitest run tests/unit/estudio-conteudo.test.ts tests/unit/estudio-supervisor.test.ts tests/unit/estudio-runtime.test.ts
```

Na pasta `estudio/apps/web`:

```powershell
node --test tests/manual-persistence.test.mjs tests/http-storage-adapter.test.mjs tests/project-loading.test.mjs
pnpm exec tsc --noEmit --incremental false --pretty false
```

A prova manual deve usar o build de produção atualizado e um projeto descartável: criar, importar vídeo com áudio, adicionar à timeline, cortar, reabrir e exportar MP4. Confira o arquivo exportado por decodificação, duração e presença das faixas de vídeo/áudio. A recuperação de falhas precisa demonstrar nova tentativa após indisponibilidade, sem apagar alterações pendentes nem tratar falha do servidor como projeto inexistente.

Teste Remotion separadamente com mídia persistida e uma composição pequena: enfileirar, aguardar estado terminal e decodificar o MP4. O sucesso desse teste não prova execução por IA, autenticação de provedores ou publicação externa. Esses fluxos têm seus próprios critérios de aceite e credenciais.
