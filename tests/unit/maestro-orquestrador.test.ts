import type { SupabaseClient } from "@supabase/supabase-js";
import { asSchema } from "ai";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { z } from "zod";

import { PROVEDOR_POR_ASSINATURA } from "@/lib/ai/pontos/provedores";
import { allTools } from "@/lib/mcp/tools";
import { TOOL_CATALOG } from "@/lib/mcp/tools/catalog";
import { IDS_DO_HARNESS } from "@/lib/mcp/tools/ferramentas-do-harness";
import { TETO_TOOLS_POR_AGENTE } from "@/lib/mcp/tools/selecao-por-pacote";
import {
  MAESTRO_ORCHESTRATOR_META,
  MAESTRO_PLATFORM_MODULES_GUIDE,
  MAESTRO_SPECIALISTS,
  SPECIALIST_KEYS,
  buildMaestroTemporalContextBlock,
  buildNormalizedPhoneVariants,
  buildOrgTranscriptionGlossary,
  buildPlatformCapabilitiesGuideForPrompt,
  classifyMaestroExecutionMode,
  computeTopologicalWaves,
  extractCandidateSearchTerms,
  formatUnifiedMemoryForPrompt,
  inspectMissionExecution,
  loadTenantOperationalBlueprint,
  parseWhatsappMaestroIntent,
  runDeterministicReceiptAudit,
  selectPublishableToolIdsForOrchestrator,
  selectPublishableToolIdsForSpecialist,
  selectReadToolsForMaestroDirectQuery,
  selectToolsForSpecialistStep,
  type MaestroMissionStepRow,
  type MaestroPeerDialogueExchange,
  type MaestroUnifiedMemory,
  type TenantOperationalBlueprint,
} from "@/lib/maestro";
import {
  buildMaestroToolInputSchema,
  detectarRecusaLogicaDoHandler,
  extractStepOutputIds,
  formatCompletedParentsContext,
  operadorAtendePapelDaTool,
} from "@/lib/maestro/executor";
import {
  buildMaestroFastProviderOptions,
  temperaturaCompativelMaestro,
} from "@/lib/maestro/provision-squad";
import * as esquadrao from "@/lib/maestro/provision-squad";
import {
  UNIVERSAL_SUPPORT_READ_TOOLS,
  buildMaestroFastProviderOptions as buildClientSafeFastOptions,
  describeMaestroAgentLinkage,
  getSpecialistMeta,
  resolveSpecialistDomainToolNames,
  resolveSpecialistToolNames,
} from "@/lib/maestro/specialists";

describe("Maestro — Orquestrador Geral e Esquadrão de Especialistas", () => {
  it("cobre 100% das 172 tools do catálogo nos 8 especialistas com zero órfãs e zero vazamento", () => {
    expect(SPECIALIST_KEYS).toHaveLength(8);
    expect(MAESTRO_SPECIALISTS).toHaveLength(8);
    expect(MAESTRO_ORCHESTRATOR_META.agentName).toBe(
      "Helena — Coordenadora & Orquestradora Geral",
    );

    const catalogIds = new Set(TOOL_CATALOG.map((t) => t.name));
    const handlerNames = new Set(allTools.map((t) => t.name));

    const maestroTools = selectPublishableToolIdsForOrchestrator();
    expect(maestroTools.length).toBeLessThanOrEqual(TETO_TOOLS_POR_AGENTE);
    for (const id of maestroTools) {
      expect(catalogIds.has(id)).toBe(true);
      expect(handlerNames.has(id)).toBe(true);
    }

    const donosPorTool = new Map<string, string[]>();
    for (const entry of TOOL_CATALOG) {
      donosPorTool.set(entry.name, []);
    }

    for (const spec of MAESTRO_SPECIALISTS) {
      const domainTools = resolveSpecialistDomainToolNames(spec.key);
      expect(domainTools.length).toBeGreaterThan(0);

      for (const toolName of domainTools) {
        donosPorTool.get(toolName)?.push(spec.key);
      }

      const pubIds = selectPublishableToolIdsForSpecialist(spec.key);
      expect(pubIds.length).toBeLessThanOrEqual(TETO_TOOLS_POR_AGENTE);
      for (const id of pubIds) {
        expect(catalogIds.has(id)).toBe(true);
        expect(handlerNames.has(id)).toBe(true);
        expect(IDS_DO_HARNESS.has(id)).toBe(false);
        expect(domainTools).toContain(id);
      }

      const stepTools = selectToolsForSpecialistStep(
        spec.key,
        "Consultar funil, atualizar cadastro e gerar resumo da operação",
        allTools,
        24,
      );
      expect(stepTools.length).toBeGreaterThan(0);
      expect(stepTools.length).toBeLessThanOrEqual(24);
    }

    // ZERO órfãs e partição exata sem vazamento entre os 8 especialistas
    const orfas = [...donosPorTool.entries()].filter(([, owners]) => owners.length === 0);
    const duplicadas = [...donosPorTool.entries()].filter(([, owners]) => owners.length > 1);
    expect(orfas).toEqual([]);
    expect(duplicadas).toEqual([]);

    // Garantias explícitas contra falsos positivos históricos
    expect(donosPorTool.get("crm_draft_proposal")).toEqual(["esp_receita_erp"]);
    expect(donosPorTool.get("crm_preparar_proposta")).toEqual(["esp_receita_erp"]);
    expect(donosPorTool.get("crm_list_improvement_proposals")).toEqual(["esp_arquitetura_ia"]);
    expect(getSpecialistMeta("esp_arquitetura_ia").matchTool("crm_decide_improvement_proposal")).toBe(
      true,
    );
    expect(getSpecialistMeta("esp_receita_erp").matchTool("crm_decide_improvement_proposal")).toBe(
      false,
    );
    expect(donosPorTool.get("crm_get_prospecting_site_audit")).toEqual(["esp_crescimento"]);
    expect(donosPorTool.get("crm_list_video_approval_queue")).toEqual(["esp_crescimento"]);
    expect(donosPorTool.get("crm_manage_video_approval_queue")).toEqual(["esp_crescimento"]);
    expect(donosPorTool.get("platform_create_tenant")).toEqual(["esp_plataforma_saas"]);
    expect(donosPorTool.get("crm_resume_ai_attendance")).toEqual(["esp_atendimento"]);
    expect(donosPorTool.get("crm_set_conversation_sector")).toEqual(["esp_atendimento"]);
    expect(donosPorTool.get("crm_pause_ai_in_conversation")).toEqual(["esp_atendimento"]);
    expect(donosPorTool.get("crm_get_erp_operations_summary")).toEqual(["esp_receita_erp"]);
    expect(donosPorTool.get("crm_manage_erp_entity")).toEqual(["esp_receita_erp"]);
    expect(donosPorTool.get("crm_list_and_manage_channels_status")).toEqual([
      "esp_governanca_dados",
    ]);
    expect(donosPorTool.get("crm_manage_channel_pause_schedules")).toEqual([
      "esp_governanca_dados",
    ]);
    expect(donosPorTool.get("crm_consultar_receita")).toEqual(["esp_comercial"]);

    // No runtime do Maestro, `esp_atendimento` recebe as tools do harness para envio/handoff
    const toolsEnvioAtendimento = selectToolsForSpecialistStep(
      "esp_atendimento",
      "Enviar mensagem no WhatsApp, iniciar conversa com cliente novo e chamar atendente humano",
      allTools,
      24,
    ).map((t) => t.name);
    expect(toolsEnvioAtendimento).toContain("crm_send_whatsapp_message");
    expect(toolsEnvioAtendimento).toContain("crm_start_conversation_and_send");
    expect(toolsEnvioAtendimento).toContain("crm_request_human_handoff");
  });

  it("expõe descritor client-safe de vínculo Maestro <-> Especialistas para os cards e formulários de IA", () => {
    expect(describeMaestroAgentLinkage(null)).toBeNull();
    expect(describeMaestroAgentLinkage({})).toBeNull();
    expect(describeMaestroAgentLinkage({ maestro_role: "custom" })).toBeNull();

    const orq = describeMaestroAgentLinkage({ maestro_role: "orchestrator" });
    expect(orq).not.toBeNull();
    if (orq?.role === "orchestrator") {
      expect(orq.specialistCode).toBeNull();
      expect(orq.displayTitle).toBe("Helena — Coordenadora & Orquestradora Geral");
      expect(orq.connectedSpecialists).toHaveLength(8);
      expect(orq.totalPlatformTools).toBe(TOOL_CATALOG.length);
      const somaDominios = orq.connectedSpecialists.reduce(
        (acc, item) => acc + item.domainToolCount,
        0,
      );
      expect(somaDominios).toBe(TOOL_CATALOG.length);
      expect(orq.executiveCapabilities.length).toBeGreaterThan(20);
      expect(orq.executiveCapabilities.every((c) => c.category === "read")).toBe(true);
    }

    const espComCode = describeMaestroAgentLinkage({
      maestro_role: "specialist",
      specialist_code: "esp_receita_erp",
    });
    expect(espComCode?.role).toBe("specialist");
    if (espComCode?.role === "specialist") {
      expect(espComCode.specialistCode).toBe("esp_receita_erp");
      expect(espComCode.orchestratorName).toBe("Helena — Coordenadora & Orquestradora Geral");
      expect(espComCode.executiveCapabilities.map((c) => c.name)).toContain("crm_draft_proposal");
      expect(espComCode.universalSupportReadCount).toBe(UNIVERSAL_SUPPORT_READ_TOOLS.length);
    }

    const espLegado = describeMaestroAgentLinkage({
      maestro_role: "specialist",
      maestro_specialist_key: "esp_atendimento",
    });
    expect(espLegado?.role).toBe("specialist");
    expect(espLegado?.specialistCode).toBe("esp_atendimento");
  });

  it("configura reasoningEffort=low estritamente para modelos de raciocínio OpenAI e assinatura OAuth", () => {
    expect(buildMaestroFastProviderOptions("openai", "gpt-6.1-sol")).toEqual({
      openai: { reasoningEffort: "low" },
    });
    expect(buildMaestroFastProviderOptions(PROVEDOR_POR_ASSINATURA, "gpt-6.1-sol")).toEqual({
      openai: { reasoningEffort: "low" },
    });
    expect(buildClientSafeFastOptions("openai", "gpt-6.1-sol")).toEqual({
      openai: { reasoningEffort: "low" },
    });
    expect(buildMaestroFastProviderOptions("openai", "gpt-4.1-mini")).toBeUndefined();
    expect(buildMaestroFastProviderOptions("openai", "gpt-5-chat")).toBeUndefined();
    expect(buildMaestroFastProviderOptions("anthropic", "claude-sonnet-4-6")).toBeUndefined();

    expect(temperaturaCompativelMaestro("gpt-6.1-sol")).toBeUndefined();
    expect(temperaturaCompativelMaestro("claude-sonnet-4-6")).toBe(0.1);
  });

  it("calcula ondas topológicas paralelas no DAG e higieniza dependências inexistentes ou cíclicas", () => {
    const ondas = computeTopologicalWaves([
      {
        step_key: "buscar_leads_parados",
        specialist_key: "esp_comercial",
        title: "Buscar negócios sem retorno",
        instruction: "Liste negócios abertos sem atividade recente.",
        depends_on: [],
        risk_level: "seguro",
      },
      {
        step_key: "buscar_lancamentos",
        specialist_key: "esp_receita_erp",
        title: "Consultar contas a receber",
        instruction: "Liste lançamentos em aberto da semana.",
        depends_on: ["passo_fantasma"],
        risk_level: "seguro",
      },
      {
        step_key: "criar_tarefas_equipe",
        specialist_key: "esp_agenda_tarefas",
        title: "Criar tarefas de retorno",
        instruction: "Crie tarefas de acompanhamento para os responsáveis.",
        depends_on: ["buscar_leads_parados", "buscar_lancamentos"],
        risk_level: "atencao",
      },
    ]);

    expect(ondas).toHaveLength(3);
    expect(ondas[0]?.wave_index).toBe(0);
    expect(ondas[1]?.wave_index).toBe(0);
    expect(ondas[1]?.depends_on).toEqual([]);
    expect(ondas[2]?.wave_index).toBe(1);
    expect(ondas[2]?.depends_on).toEqual(["buscar_leads_parados", "buscar_lancamentos"]);

    const comCiclo = computeTopologicalWaves([
      {
        step_key: "passo_a",
        specialist_key: "esp_comercial",
        title: "Passo A",
        instruction: "Executar passo A com segurança.",
        depends_on: ["passo_b"],
        risk_level: "seguro",
      },
      {
        step_key: "passo_b",
        specialist_key: "esp_atendimento",
        title: "Passo B",
        instruction: "Executar passo B com segurança.",
        depends_on: ["passo_a"],
        risk_level: "seguro",
      },
    ]);
    expect(comCiclo).toHaveLength(2);
    expect(comCiclo.every((s) => Number.isInteger(s.wave_index) && s.wave_index >= 0)).toBe(true);
  });

  it("audita recibos reais no Inspetor reprovando escrita falsa, mas preservando impedimentos legítimos pré-checados", () => {
    const baseStep: MaestroMissionStepRow = {
      id: "00000000-0000-4000-8000-000000000001",
      mission_id: "00000000-0000-4000-8000-000000000010",
      organization_id: "00000000-0000-4000-8000-000000000099",
      wave_index: 0,
      step_key: "mover_negocio",
      specialist_key: "esp_comercial",
      agent_id: null,
      title: "Mover negócio para Proposta",
      instruction: "Mova o card para a etapa Proposta.",
      depends_on: [],
      risk_level: "atencao",
      confirmation_code: null,
      confirmation_preview: null,
      confirmed_by_user_id: null,
      confirmed_at: null,
      status: "completed",
      tool_calls: [
        {
          tool_name: "crm_get_lead",
          category: "read",
          args: { lead_id: "abc" },
          ok: true,
          result_preview: { id: "abc" },
          duration_ms: 14,
          executed_at: new Date().toISOString(),
        },
      ],
      output_data: {},
      before_snapshot: null,
      undo_action: null,
      undo_status: "not_applicable",
      undone_at: null,
      summary: "Movido com sucesso.",
      error_message: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    // Promessa falsa de escrita sem write real -> reprovado na Camada 1!
    const semEscritaMentiroso = runDeterministicReceiptAudit([baseStep]);
    expect(semEscritaMentiroso.deterministicPassed).toBe(false);
    expect(semEscritaMentiroso.missingReceiptSteps).toContain("mover_negocio");

    // Checagem prévia legítima (já está nesse status, homônimo, não encontrado, conflito de horário, canal desligado) -> segue para Camada 2!
    const resumosImpedimentoLegitimo = [
      "Consultei a oportunidade e ela já está na etapa Proposta; nenhuma alteração adicional necessária.",
      "Foram encontrados 2 contatos homônimos com o nome João Silva; especifique qual deles antes de gravar.",
      "Nenhum lançamento pendente foi encontrado para este fornecedor.",
      "Há conflito de horário às 14h na agenda da Dra. Helena; não agendei para evitar sobreposição.",
      "O canal de WhatsApp está desconectado no momento, por isso o disparo não pôde ser realizado.",
    ];
    for (const resumoHonesto of resumosImpedimentoLegitimo) {
      const auditImpedimento = runDeterministicReceiptAudit([
        {
          ...baseStep,
          summary: resumoHonesto,
        },
      ]);
      expect(auditImpedimento.deterministicPassed).toBe(true);
      expect(auditImpedimento.missingReceiptSteps).toEqual([]);
    }

    // Escrita real com sucesso -> aprovado na Camada 1!
    const comEscrita = runDeterministicReceiptAudit([
      {
        ...baseStep,
        tool_calls: [
          ...baseStep.tool_calls,
          {
            tool_name: "crm_move_lead_stage",
            category: "write",
            args: { lead_id: "abc", stage_id: "def" },
            ok: true,
            result_preview: { updated: true },
            duration_ms: 28,
            executed_at: new Date().toISOString(),
          },
        ],
      },
    ]);
    expect(comEscrita.deterministicPassed).toBe(true);
    expect(comEscrita.missingReceiptSteps).toEqual([]);
  });

  it("blinda recusa lógica de handlers, papel agent->ai_operator, schemas OpenAI e propagação de extracted_ids", async () => {
    // 1. detectarRecusaLogicaDoHandler captura `{ error: "..." }` e `{ erro: "..." }` mesmo sem `ok: false`
    expect(detectarRecusaLogicaDoHandler({ error: "Contato sem telefone válido" })).toBe(
      "Contato sem telefone válido",
    );
    expect(detectarRecusaLogicaDoHandler({ erro: "Etapa arquivada" })).toBe("Etapa arquivada");
    expect(detectarRecusaLogicaDoHandler({ ok: false, error: "Falha explícita" })).toBe(
      "Falha explícita",
    );
    expect(
      detectarRecusaLogicaDoHandler({
        permitido: false,
        motivo: "opt_out",
        mensagem: "Cliente pediu para não receber mensagens",
      }),
    ).toBe("opt_out: Cliente pediu para não receber mensagens");
    expect(detectarRecusaLogicaDoHandler({ ok: true, id: "123", error: "" })).toBeNull();
    expect(detectarRecusaLogicaDoHandler({ items: [] })).toBeNull();

    // 2. operadorAtendePapelDaTool libera `ai_operator` para `agent`, mas barra `manager`/`admin`
    expect(operadorAtendePapelDaTool("agent", "agent")).toBe(true);
    expect(operadorAtendePapelDaTool("agent", "ai_operator")).toBe(true);
    expect(operadorAtendePapelDaTool("agent", "manager")).toBe(false);
    expect(operadorAtendePapelDaTool("viewer", "ai_operator")).toBe(false);
    expect(operadorAtendePapelDaTool("manager", "ai_operator")).toBe(true);

    // 3. Higienização de schema para OpenAI (`gpt-6.1-sol`): zero `propertyNames` e zero `$schema`
    const schemaVazio = buildMaestroToolInputSchema({});
    const jsonVazio = (await asSchema(schemaVazio).jsonSchema) as Record<string, unknown>;
    expect(jsonVazio.type).toBe("object");
    expect(jsonVazio.properties).toEqual({});
    expect(jsonVazio).not.toHaveProperty("$schema");
    expect(jsonVazio).not.toHaveProperty("propertyNames");

    const schemaComRecord = buildMaestroToolInputSchema({
      title: z.string(),
      custom_fields: z.record(z.string(), z.unknown()).optional(),
    });
    const jsonComRecord = JSON.stringify(await asSchema(schemaComRecord).jsonSchema);
    expect(jsonComRecord).not.toContain("propertyNames");
    expect(jsonComRecord).not.toContain("$schema");

    // 4. Propagação automática de `extracted_ids` entre passos `depends_on`
    const idsExtraidos = extractStepOutputIds({
      tool_calls: [
        {
          tool_name: "crm_create_contact",
          category: "write",
          args: { name: "Carlos Almeida" },
          ok: true,
          result_preview: {
            contact: {
              id: "33333333-3333-4333-8333-333333333333",
              contact_id: "33333333-3333-4333-8333-333333333333",
              name: "Carlos Almeida",
            },
          },
          duration_ms: 19,
          executed_at: new Date().toISOString(),
        },
        {
          tool_name: "crm_create_lead",
          category: "write",
          args: {},
          ok: false,
          result_preview: {
            lead_id: "99999999-9999-4999-8999-999999999999",
          },
          duration_ms: 10,
          executed_at: new Date().toISOString(),
        },
      ],
    });

    expect(idsExtraidos.some((e) => e.id === "33333333-3333-4333-8333-333333333333")).toBe(true);
    expect(idsExtraidos.some((e) => e.id === "99999999-9999-4999-8999-999999999999")).toBe(false);

    const textoContexto = formatCompletedParentsContext([
      {
        step_key: "passo_1",
        title: "Cadastrar contato Carlos",
        summary: "Contato Carlos criado.",
        tool_calls: [
          {
            tool_name: "crm_create_contact",
            category: "write",
            args: { name: "Carlos Almeida" },
            ok: true,
            result_preview: {
              contact_id: "33333333-3333-4333-8333-333333333333",
              name: "Carlos Almeida",
            },
            duration_ms: 19,
            executed_at: new Date().toISOString(),
          },
        ],
      },
    ]);
    expect(textoContexto).toContain("Contexto de passos anteriores já concluídos");
    expect(textoContexto).toContain("contact_id=33333333-3333-4333-8333-333333333333");
  });

  it("lê org_memory_pointers pela coluna real version_id no carregamento do blueprint operacional", async () => {
    const colunasSelecionadasPorTabela = new Map<string, string>();
    const orgId = "00000000-0000-4000-8000-000000000099";
    const versionId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

    const criarBuilder = (tabela: string) => {
      const builder: Record<string, unknown> = {};
      builder.select = (cols: string) => {
        colunasSelecionadasPorTabela.set(tabela, cols);
        return builder;
      };
      builder.eq = () => builder;
      builder.in = () => builder;
      builder.is = () => builder;
      builder.order = () => builder;
      builder.limit = () => Promise.resolve({ data: [], error: null });
      builder.maybeSingle = () => {
        if (tabela === "organizations") {
          return Promise.resolve({
            data: {
              id: orgId,
              display_name: "Empresa Teste",
              legal_name: "Empresa Teste Ltda",
              timezone: "America/Sao_Paulo",
              locale: "pt-BR",
              currency: "BRL",
            },
            error: null,
          });
        }
        if (tabela === "org_memory_pointers") {
          return Promise.resolve({
            data: { version_id: versionId },
            error: null,
          });
        }
        if (tabela === "org_memory_versions") {
          return Promise.resolve({
            data: { content: "Política oficial: parcelamento em até 6x sem juros." },
            error: null,
          });
        }
        return Promise.resolve({ data: null, error: null });
      };
      // Suporta await direto em queries sem `.limit()` / `.maybeSingle()`
      builder.then = (resolve: (val: { data: unknown[]; error: null }) => unknown) =>
        Promise.resolve({ data: [], error: null }).then(resolve);
      return builder;
    };

    const supabaseMock = {
      from: (tabela: string) => criarBuilder(tabela),
    } as unknown as SupabaseClient;

    const bp = await loadTenantOperationalBlueprint(orgId, supabaseMock);
    expect(colunasSelecionadasPorTabela.get("org_memory_pointers")).toBe("version_id");
    expect(bp.orgPolicyDocument).toBe("Política oficial: parcelamento em até 6x sem juros.");
  });

  it("interpreta intenções do WhatsApp da equipe e normaliza nono dígito brasileiro", () => {
    expect(parseWhatsappMaestroIntent("Oi, quero saber o preço")).toEqual({ kind: "none" });
    expect(parseWhatsappMaestroIntent("SIM!")).toEqual({ kind: "confirm" });
    expect(parseWhatsappMaestroIntent("desfazer.")).toEqual({ kind: "undo" });
    expect(parseWhatsappMaestroIntent("Maestro: liste os leads ganhos hoje")).toEqual({
      kind: "mission",
      commandBody: "liste os leads ganhos hoje",
    });

    const vars13 = buildNormalizedPhoneVariants("+55 (11) 99876-5432");
    const vars12 = buildNormalizedPhoneVariants("551198765432");
    const intersecao = [...vars13].filter((v) => vars12.has(v));
    expect(intersecao.length).toBeGreaterThan(0);
  });

  it("extrai candidatos de busca e monta glossário fonético multi-setor para transcrição de voz", () => {
    const termos = extractCandidateSearchTerms(
      'Mova o paciente "Carlos Eduardo Almeida" para Retorno e avise Dra. Helena',
    );
    expect(termos.some((t) => t.toLowerCase().includes("carlos"))).toBe(true);

    const blueprintFake: TenantOperationalBlueprint = {
      organizationId: "00000000-0000-4000-8000-000000000099",
      organizationName: "Clínica Horizonte",
      legalName: "Clínica Horizonte Ltda",
      timezone: "America/Sao_Paulo",
      locale: "pt-BR",
      currency: "BRL",
      pipelines: [
        {
          id: "p1",
          name: "Pacientes Ortodontia",
          slug: "pacientes-ortodontia",
          isDefault: true,
          isClientPipeline: false,
          vocabulary: { deal: "Paciente" },
          stages: [
            {
              id: "s1",
              name: "Avaliação Inicial",
              slug: "avaliacao",
              position: 0,
              isWon: false,
              isLost: false,
            },
          ],
          customFields: [],
        },
      ],
      eventTypes: [],
      topProducts: [
        {
          id: "prod1",
          nome: "Alinhador Invisível",
          codigo: "ALI-01",
          categoria: "Ortodontia",
          precoCents: 450000,
          moeda: "BRL",
          quantidade: null,
        },
      ],
      teamMembers: [
        {
          userId: "u1",
          fullName: "Dra. Helena Prado",
          role: "admin",
          whatsappE164: null,
        },
      ],
      financialAccounts: [],
      orgMemories: [],
      enabledModules: [],
      enabledCapabilities: [],
    };

    const glossario = buildOrgTranscriptionGlossary(blueprintFake);
    expect(glossario).toContain("Clínica Horizonte");
    expect(glossario).toContain("Pacientes Ortodontia");
    expect(glossario).toContain("Alinhador Invisível");
  });

  it("habilita leituras universais de apoio e RAG no runtime dos especialistas operacionais e formata as 4 camadas de memória", () => {
    const especialistasOperacionais = [
      "esp_atendimento",
      "esp_comercial",
      "esp_agenda_tarefas",
      "esp_receita_erp",
      "esp_crescimento",
      "esp_arquitetura_ia",
      "esp_governanca_dados",
    ] as const;

    for (const key of especialistasOperacionais) {
      const runtimeTools = resolveSpecialistToolNames(key);
      expect(runtimeTools).toContain("crm_search_knowledge");
      expect(runtimeTools).toContain("crm_list_knowledge_sources");
      expect(runtimeTools).toContain("crm_search_contacts");
      expect(runtimeTools).toContain("crm_list_leads");
    }

    expect(parseWhatsappMaestroIntent("sair do maestro")).toEqual({ kind: "exit" });
    expect(parseWhatsappMaestroIntent("encerrar maestro!")).toEqual({ kind: "exit" });

    const memoriaUnificada: MaestroUnifiedMemory = {
      session: {
        id: "11111111-1111-4111-8111-111111111111",
        organization_id: "00000000-0000-4000-8000-000000000099",
        user_id: "22222222-2222-4222-8222-222222222222",
        origin_channel: "web",
        title: "Fechamento trimestral de vendas",
        rolling_summary:
          "Revisamos os 3 leads enterprise em negociação e priorizamos Carlos Almeida.",
        working_context: {
          recentContacts: [
            {
              id: "33333333-3333-4333-8333-333333333333",
              label: "Carlos Almeida",
              extra: "+5511999998888",
              touchedAt: new Date().toISOString(),
            },
          ],
          recentLeads: [
            {
              id: "44444444-4444-4444-8444-444444444444",
              label: "Projeto Automação Carlos",
              extra: "Proposta Enviada",
              touchedAt: new Date().toISOString(),
            },
          ],
        },
        status: "active",
        turn_count: 3,
        last_mission_at: new Date().toISOString(),
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
      recentTurns: [
        {
          missionId: "55555555-5555-4555-8555-555555555555",
          createdAt: new Date().toISOString(),
          rawText: "Busque o lead do Carlos Almeida",
          status: "completed",
          finalSummary: "Lead Projeto Automação Carlos localizado na etapa Proposta Enviada.",
          specialistKeys: ["esp_comercial"],
          keyReceipts: ["crm_list_leads -> 44444444-4444-4444-8444-444444444444"],
        },
      ],
      orgPolicyDocument: "Desconto máximo à vista sem alçada da diretoria é de 8%.",
      orgPolicyVersionNumber: 4,
      orgMemoryEntries: [
        {
          id: "66666666-6666-4666-8666-666666666666",
          title: "Prazo padrão de implantação",
          body: "Implantação residencial leva 15 dias úteis após assinatura.",
          source: "manual",
          validUntil: null,
        },
      ],
      operatorMemories: [
        {
          id: "77777777-7777-4777-8777-777777777777",
          organization_id: "00000000-0000-4000-8000-000000000099",
          user_id: "22222222-2222-4222-8222-222222222222",
          category: "preferencia",
          title: "Respostas objetivas em voz",
          content: "Prefiro resumos executivos diretos com valores e próximos passos.",
          source_mission_id: null,
          status: "active",
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
      ],
    };

    const promptBloco = formatUnifiedMemoryForPrompt(memoriaUnificada, "planner");
    expect(promptBloco).toContain("Desconto máximo à vista");
    expect(promptBloco).toContain("Prazo padrão de implantação");
    expect(promptBloco).toContain("Respostas objetivas em voz");
    expect(promptBloco).toContain("Carlos Almeida");
    expect(promptBloco).toContain("44444444-4444-4444-8444-444444444444");
  });

  it("separa consultas rápidas diretas do Maestro (direct_read) mesmo com infinitivos/particípios nominais de pedidos imperativos (delegated_dag)", () => {
    // Saudações instantâneas
    expect(classifyMaestroExecutionMode("Bom dia tudo bem?")).toBe("instant_greeting");
    expect(classifyMaestroExecutionMode("Oi Maestro!")).toBe("instant_greeting");

    // Consultas rápidas que o próprio Maestro responde direto sem delegar (inclusive com verbos de assunto/filtro)
    const consultasDiretas = [
      "Quais contas tenho para pagar hoje?",
      "O que temos a receber nesta semana?",
      "Quem está esperando responder?",
      "Quantas vendas ou agendamentos cancelados?",
      "Como está o financeiro desta semana?",
      "Me mostra as propostas pendentes",
      "Tem algum chamado aberto?",
      "Resuma os negócios abertos e prioridades de hoje",
      "Quais tarefas e retornos estão pendentes?",
      "Qual o saldo das contas e lançamentos vencidos?",
    ];
    for (const pergunta of consultasDiretas) {
      expect(classifyMaestroExecutionMode(pergunta), `Falhou para: ${pergunta}`).toBe(
        "direct_read",
      );
    }

    // Pedidos imperativos de escrita/ação -> delegados ao Esquadrão + Inspetor
    const comandosDeEscrita = [
      "Crie uma conta a pagar",
      "Pague o lançamento X",
      "Responda o cliente João",
      "Cancele a consulta das 14h",
      "Agende reunião com Carlos Almeida amanhã às 15h",
      "Mova o negócio da Clínica Horizonte para Proposta Enviada",
      "Lance uma despesa de R$ 450 de internet para sexta-feira",
      "Liste os leads parados há 7 dias e crie tarefas de retorno para amanhã",
      "Pode cancelar a consulta das 14h?",
    ];
    for (const comando of comandosDeEscrita) {
      expect(classifyMaestroExecutionMode(comando), `Falhou para: ${comando}`).toBe(
        "delegated_dag",
      );
    }

    // Na Via Expressa, somente ferramentas de leitura entram e as do caixa núcleo estão presentes
    const toolsFinanceiro = selectReadToolsForMaestroDirectQuery(
      "Como está o financeiro desta semana?",
      allTools,
      16,
    );
    expect(toolsFinanceiro.length).toBeGreaterThan(0);
    expect(toolsFinanceiro.every((t) => t.category === "read")).toBe(true);
    const nomesFinanceiro = toolsFinanceiro.map((t) => t.name);
    expect(nomesFinanceiro).toContain("crm_get_financial_executive_summary");
    expect(nomesFinanceiro).toContain("crm_list_financial_entries");

    const entryResumoCaixa = TOOL_CATALOG.find(
      (e) => e.name === "crm_get_financial_executive_summary",
    );
    const entryListaCaixa = TOOL_CATALOG.find((e) => e.name === "crm_list_financial_entries");
    expect(entryResumoCaixa?.modulo).toBeUndefined();
    expect(entryListaCaixa?.modulo).toBeUndefined();

    const blocoData = buildMaestroTemporalContextBlock(
      "America/Sao_Paulo",
      new Date("2026-11-07T12:00:00Z"),
    );
    expect(blocoData).toContain("2026-11-07");
    expect(blocoData).toContain("2026-11-02 até 2026-11-08");
    expect(blocoData).toContain("2026-11-01 até 2026-11-30");
  });

  it("aceita datas YYYY-MM-DD e ISO-8601 em tarefas e preserva rastro de conversa entre especialistas", () => {
    const toolCreateTask = allTools.find((t) => t.name === "crm_create_task");
    const toolUpdateTask = allTools.find((t) => t.name === "crm_update_or_complete_task");
    expect(toolCreateTask).toBeDefined();
    expect(toolUpdateTask).toBeDefined();

    const schemaCreate = z.object(
      toolCreateTask!.inputSchema as unknown as Record<string, z.ZodTypeAny>,
    );
    expect(
      schemaCreate.safeParse({
        title: "Retornar contato amanhã",
        due_date: "2026-11-08",
      }).success,
    ).toBe(true);
    expect(
      schemaCreate.safeParse({
        title: "Retornar contato amanhã às 14h",
        due_date: "2026-11-08T14:00:00-03:00",
      }).success,
    ).toBe(true);
    expect(
      schemaCreate.safeParse({
        title: "Data textual crua inválida",
        due_date: "amanhã cedo",
      }).success,
    ).toBe(false);

    const dialogoLateral: MaestroPeerDialogueExchange = {
      kind: "peer_consultation",
      from_agent: "esp_agenda_tarefas",
      to_agent: "esp_receita_erp",
      request: "Consulte o saldo atual das contas financeiras.",
      response_summary: "Saldo consolidado verificado na conta PagSeguro.",
      peer_tool_calls_count: 2,
      passed_ids: [],
      occurred_at: new Date().toISOString(),
    };

    const passoColaborativo: MaestroMissionStepRow = {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      mission_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      organization_id: "00000000-0000-4000-8000-000000000099",
      step_key: "conferencia_caixa",
      wave_index: 0,
      specialist_key: "esp_agenda_tarefas",
      agent_id: null,
      title: "Consultar colega do Financeiro e criar tarefa",
      instruction: "Consulte esp_receita_erp e crie tarefa.",
      depends_on: [],
      risk_level: "atencao",
      status: "completed",
      tool_calls: [
        {
          tool_name: "crm_get_financial_executive_summary",
          executed_by_specialist: "esp_receita_erp",
          category: "read",
          args: {},
          ok: true,
          result_preview: { total_balance_cents: 0 },
          duration_ms: 15,
          executed_at: new Date().toISOString(),
        },
        {
          tool_name: "crm_create_task",
          executed_by_specialist: "esp_agenda_tarefas",
          category: "write",
          args: { title: "Conferência de Caixa", due_date: "2026-11-08" },
          ok: true,
          result_preview: { task: { id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" } },
          duration_ms: 22,
          executed_at: new Date().toISOString(),
        },
      ],
      output_data: {
        agent_dialogue: [dialogoLateral],
      },
      summary: "Saldo conferido com o colega do Financeiro e tarefa criada.",
      error_message: null,
      confirmation_code: null,
      confirmation_preview: null,
      confirmed_by_user_id: null,
      confirmed_at: null,
      before_snapshot: null,
      undo_action: null,
      undo_status: "not_applicable",
      undone_at: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    const auditoria = runDeterministicReceiptAudit([passoColaborativo]);
    expect(auditoria.deterministicPassed).toBe(true);
    expect(auditoria.deterministicDiscrepancies).toHaveLength(0);
  });

  it("aceita datas ISO completas no financeiro e aprova em 0ms pelo Fast-Path Determinístico do Inspetor", async () => {
    const toolCreateFin = allTools.find((t) => t.name === "crm_create_financial_entry");
    expect(toolCreateFin).toBeDefined();

    const schemaCreateFin = z.object(
      toolCreateFin!.inputSchema as unknown as Record<string, z.ZodTypeAny>,
    );
    const parsedIso = schemaCreateFin.safeParse({
      type: "expense",
      amount_cents: 10000,
      description: "Infraestrutura de IA",
      due_date: "2026-11-07T15:30:00.000Z",
      paid: true,
      paid_date: "2026-11-07T15:30:00.000Z",
    });
    expect(parsedIso.success).toBe(true);
    if (parsedIso.success) {
      expect(parsedIso.data.due_date).toBe("2026-11-07");
      expect(parsedIso.data.paid_date).toBe("2026-11-07");
    }

    const passoUnicoValidado: MaestroMissionStepRow = {
      id: "11111111-1111-4111-8111-111111111111",
      mission_id: "22222222-2222-4222-8222-222222222222",
      organization_id: "00000000-0000-4000-8000-000000000099",
      step_key: "lancar_despesa_ia",
      wave_index: 0,
      specialist_key: "esp_receita_erp",
      agent_id: null,
      title: "Lançar despesa com inteligência artificial",
      instruction: "Lance R$ 100,00 na conta PagSeguro.",
      depends_on: [],
      risk_level: "atencao",
      status: "completed",
      tool_calls: [
        {
          tool_name: "crm_create_financial_entry",
          executed_by_specialist: "esp_receita_erp",
          category: "write",
          args: { type: "expense", amount_cents: 10000 },
          ok: true,
          result_preview: { entry: { id: "33333333-3333-4333-8333-333333333333" } },
          duration_ms: 18,
          executed_at: new Date().toISOString(),
        },
      ],
      output_data: {},
      summary:
        "Despesa de R$ 100,00 com inteligência artificial registrada na conta PagSeguro (`33333333-3333-4333-8333-333333333333`).",
      error_message: null,
      confirmation_code: null,
      confirmation_preview: null,
      confirmed_by_user_id: null,
      confirmed_at: null,
      before_snapshot: null,
      undo_action: null,
      undo_status: "available",
      undone_at: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    // A indisponibilidade de modelos faz parte deste cenário e independe das
    // credenciais de quem executa o teste. Nenhuma consulta a um banco é necessária.
    const semModelos = vi.spyOn(esquadrao, "resolveMaestroModelCandidatesForOrg").mockResolvedValue([]);
    onTestFinished(() => {
      semModelos.mockRestore();
    });
    const supabase = {} as SupabaseClient;
    const inspecaoFastPath = await inspectMissionExecution({
      supabase,
      organizationId: "00000000-0000-4000-8000-000000000099",
      rawText: "Lance despesa paga de 100 reais com IA",
      goalSummary: "Registrar despesa de R$ 100,00 com IA",
      steps: [passoUnicoValidado],
    });

    expect(inspecaoFastPath.verdict.approved).toBe(true);
    expect(inspecaoFastPath.verdict.score).toBe(100);
    expect(semModelos).not.toHaveBeenCalled();
    expect(inspecaoFastPath.tokensIn).toBe(0);
    expect(inspecaoFastPath.tokensOut).toBe(0);
    expect(inspecaoFastPath.verdict.executive_summary).toContain("Despesa de R$ 100,00");
    expect(inspecaoFastPath.verdict.executive_summary).not.toContain(
      "33333333-3333-4333-8333-333333333333",
    );

    // Multi-passos / pedido composto NÃO pula revisão semântica no Fast-Path (score 100):
    // exige Camada 2 e, sem credencial LLM no teste unitário, cai no fallback seguro da Camada 1 (score 90).
    const segundoPassoValidado: MaestroMissionStepRow = {
      ...passoUnicoValidado,
      id: "44444444-4444-4444-8444-444444444444",
      step_key: "criar_tarefa_conferencia",
      specialist_key: "esp_agenda_tarefas",
      title: "Criar tarefa de conferência",
      tool_calls: [
        {
          tool_name: "crm_create_task",
          executed_by_specialist: "esp_agenda_tarefas",
          category: "write",
          args: { title: "Conferir comprovante IA", due_date: "2026-11-08" },
          ok: true,
          result_preview: { task: { id: "55555555-5555-4555-8555-555555555555" } },
          duration_ms: 14,
          executed_at: new Date().toISOString(),
        },
      ],
      summary:
        "Tarefa de conferência criada para amanhã (`55555555-5555-4555-8555-555555555555`).",
    };

    const inspecaoMultiAgentes = await inspectMissionExecution({
      supabase,
      organizationId: "00000000-0000-4000-8000-000000000099",
      rawText: "Lance despesa paga de 100 reais com IA e crie tarefa de conferência para amanhã",
      goalSummary: "Registrar despesa e criar tarefa",
      steps: [passoUnicoValidado, segundoPassoValidado],
    });

    expect(semModelos).toHaveBeenCalledExactlyOnceWith({
      admin: supabase,
      organizationId: "00000000-0000-4000-8000-000000000099",
      pointId: "maestro_inspetor",
    });
    expect(inspecaoMultiAgentes.verdict.approved).toBe(true);
    expect(inspecaoMultiAgentes.verdict.score).toBe(90);
    expect(inspecaoMultiAgentes.tokensIn).toBe(0);
    expect(inspecaoMultiAgentes.verdict.executive_summary).toContain("Despesa de R$ 100,00");
    expect(inspecaoMultiAgentes.verdict.executive_summary).toContain("Tarefa de conferência criada");
    expect(inspecaoMultiAgentes.verdict.executive_summary).not.toContain(
      "55555555-5555-4555-8555-555555555555",
    );
  });

  it("disponibiliza crm_toggle_system_function para ativar ou desativar módulos, capacidades, ferramentas e funções", () => {
    const toolToggle = allTools.find((t) => t.name === "crm_toggle_system_function");
    expect(toolToggle).toBeDefined();

    const domainGov = resolveSpecialistDomainToolNames("esp_governanca_dados");
    expect(domainGov).toContain("crm_toggle_system_function");

    const stepGov = selectToolsForSpecialistStep(
      "esp_governanca_dados",
      "Ativar módulo de propostas e habilitar função do sistema",
      allTools,
      24,
    ).map((t) => t.name);
    expect(stepGov).toContain("crm_toggle_system_function");

    const stepIa = selectToolsForSpecialistStep(
      "esp_arquitetura_ia",
      "Ativar ferramenta crm_create_financial_entry e ligar visão de imagens no agente",
      allTools,
      24,
    ).map((t) => t.name);
    expect(stepIa).toContain("crm_toggle_system_function");

    // Guia consultivo de capacidades (ativo vs desativado + o que pode e o que precisa)
    expect(MAESTRO_PLATFORM_MODULES_GUIDE).toHaveLength(15);
    const guiaPrompt = buildPlatformCapabilitiesGuideForPrompt({
      enabledModules: ["financeiro"],
      enabledCapabilities: [],
      financialAccounts: [{ id: "acc-1", name: "PagSeguro" }],
      eventTypes: [{ id: "evt-1", name: "Reunião" }],
      topProducts: [],
      channelSessions: [{ id: "ch-1", displayName: "Comercial", status: "connected" }],
    });
    expect(guiaPrompt).toContain("Módulos Opcionais JÁ ATIVOS nesta empresa:\n  - financeiro");
    expect(guiaPrompt).toContain("Módulos Opcionais DESATIVADOS NO MOMENTO");
    expect(guiaPrompt).toContain("propostas (Propostas e Orçamentos Comerciais): pode");
    expect(guiaPrompt).toContain("O que precisa do usuário:");

    // Pedidos abertos ou com verbos cotidianos sempre vão para delegated_dag para permitir auto-ativação e orientação
    expect(classifyMaestroExecutionMode("Quero fazer uma proposta")).toBe("delegated_dag");
    expect(classifyMaestroExecutionMode("Preciso de um orçamento para o João")).toBe("delegated_dag");
    expect(classifyMaestroExecutionMode("Monte um vídeo no estúdio")).toBe("delegated_dag");
    expect(classifyMaestroExecutionMode("Tem como ativar propostas?")).toBe("delegated_dag");
  });

  it("mapeia os 21 agentes da equipe Helena cada um com 1 nome único, função oficial e 127 skills especializadas", async () => {
    const {
      MAESTRO_COMPANION_SPECIALISTS,
      MAESTRO_ORCHESTRATOR_PRIMARY_SKILL_NAMES,
      MAESTRO_SPECIALIST_PRIMARY_SKILL_NAMES,
      describeMaestroAgentLinkage,
      selectCompanionSpecialistForStep,
    } = await import("@/lib/maestro/specialists");

    expect(getSpecialistMeta("esp_atendimento").agentName).toBe(
      "Joana — Atendimento, Conversas & Respostas",
    );
    expect(getSpecialistMeta("esp_comercial").agentName).toBe(
      "Victor — Vendas, Contatos & Funil Comercial",
    );
    expect(getSpecialistMeta("esp_agenda_tarefas").agentName).toBe(
      "Marina — Agenda, Tarefas, Projetos & Cronogramas",
    );
    expect(getSpecialistMeta("esp_receita_erp").agentName).toBe(
      "Caio — Finanças, Propostas, Catálogo & Fluxo de Caixa",
    );
    expect(getSpecialistMeta("esp_crescimento").agentName).toBe(
      "Camila — Marketing, Campanhas, Prospecção & Anúncios",
    );
    expect(getSpecialistMeta("esp_arquitetura_ia").agentName).toBe(
      "Theo — Engenharia de IA, Agentes, Conhecimento & Automação",
    );
    expect(getSpecialistMeta("esp_governanca_dados").agentName).toBe(
      "Clara — Governança, Jurídico/LGPD, Conformidade & Risco",
    );
    expect(getSpecialistMeta("esp_plataforma_saas").agentName).toBe(
      "Augusto — Estratégia, Holding & Plataforma SaaS",
    );

    // 1 Helena + 8 Titulares + 12 Complementares = 21 agentes da Helena, cada um com 1 nome próprio
    expect(MAESTRO_COMPANION_SPECIALISTS).toHaveLength(12);

    const todasSkillsPorPessoa = new Set<string>(MAESTRO_ORCHESTRATOR_PRIMARY_SKILL_NAMES);
    expect(MAESTRO_ORCHESTRATOR_PRIMARY_SKILL_NAMES).toHaveLength(6);

    for (const key of SPECIALIST_KEYS) {
      const primarias = MAESTRO_SPECIALIST_PRIMARY_SKILL_NAMES[key];
      expect(primarias.length).toBeGreaterThanOrEqual(4);
      for (const s of primarias) {
        expect(todasSkillsPorPessoa.has(s)).toBe(false);
        todasSkillsPorPessoa.add(s);
      }
    }

    for (const comp of MAESTRO_COMPANION_SPECIALISTS) {
      expect(comp.skillNames.length).toBeGreaterThanOrEqual(3);
      for (const s of comp.skillNames) {
        expect(todasSkillsPorPessoa.has(s)).toBe(false);
        todasSkillsPorPessoa.add(s);
      }
    }

    expect(todasSkillsPorPessoa.size).toBe(127);

    // Roteamento inteligente para o colega específico dentro do domínio
    expect(
      selectCompanionSpecialistForStep(
        "esp_crescimento",
        "Criar vídeo reel no estúdio com copy e legenda",
      )?.memberKey,
    ).toBe("isabela");
    expect(
      selectCompanionSpecialistForStep(
        "esp_receita_erp",
        "Conferir documentos de fornecedor e agenda de vencimentos",
      )?.memberKey,
    ).toBe("felipe");

    const vinculoIsabela = describeMaestroAgentLinkage({
      maestro_role: "specialist",
      maestro_specialist_key: "esp_crescimento",
      helena_member_key: "isabela",
    });
    expect(vinculoIsabela?.displayTitle).toBe(
      "Isabela — Conteúdo, Copywriting & Estúdio de Vídeo",
    );
  });
});
