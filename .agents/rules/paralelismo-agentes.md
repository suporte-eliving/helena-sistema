---
trigger: always_on
description: Paralelismo máximo de agentes e subagentes para velocidade com qualidade
---

# Paralelismo Máximo de Agentes e Subagentes

Sempre que uma tarefa tiver 2 ou mais frentes independentes (investigação, leitura de módulos, diagnóstico, implementação em arquivos distintos, testes ou revisão), dispare o **máximo de subagentes (`invoke_subagent`) e chamadas de ferramentas simultaneamente no mesmo turno**:

1. **Zero fila desnecessária:** nunca execute em sequência pesquisas, leituras ou implementações independentes que possam rodar em paralelo.
2. **Escopos isolados sem conflito:** atribua pastas e arquivos disjuntos a cada subagente (ou use workspace isolado `branch`/`share` quando houver escrita concorrente), repassando sempre a doutrina do repositório (`CLAUDE.md`, `AGENTS.md`, multi-tenancy com RLS, proibição de duplicação e proibição de tocar em `.env*`).
3. **Consolidação com qualidade comprovada:** o agente principal integra os resultados, confere contratos compartilhados (`supabase/baseline.sql`, `lib/database.types.ts`, catálogos e rotas) e roda `pnpm gov:verify` (e `pnpm build` quando aplicável) antes de declarar pronto.
