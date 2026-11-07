/**
 * Ferramentas MCP do Maestro para Contatos, Ficha 360, Duplicados,
 * Funis de Vendas, Oportunidades e Comercial Corporativo (B2B).
 *
 * Todas operam sob papel humano (`manager` ou `admin`) e `apenasHumano: true`
 * no catálogo. `ctx.supabase` usa service role e ignora RLS: TODA consulta e
 * escrita filtra explicitamente `organization_id = ctx.organizationId`.
 */
import { z } from "zod";

import {
  createContactHandler,
  patchContactHandler,
} from "@/app/api/v1/contacts/_handler";
import { ApiError } from "@/lib/api/types";
import { audit } from "@/lib/audit";
import { canonicalPhoneBR } from "@/lib/channels/phone-variants";
import {
  encontrarContatosDuplicados,
  encontrarParecidosPorNome,
  principalSugerido,
  type ContatoParaDeduplicar,
} from "@/lib/contacts/duplicados";
import { lerParesDispensados } from "@/lib/contacts/dispensar-par";
import {
  createCompanyHandler,
  deleteCompanyHandler,
  listCompaniesHandler,
  patchCompanyHandler,
} from "@/lib/crm-b2b/companies-handler";
import {
  createPersonHandler,
  linkCompanyPersonHandler,
  patchCompanyPersonHandler,
  patchPersonHandler,
} from "@/lib/crm-b2b/people-handler";
import { modulosLigados } from "@/lib/instalacao/modulos";
import { emitLeadActivity, stageChangeReason } from "@/lib/leads/activity-emitter";
import { encerraDemanda } from "@/lib/leads/encerramento";
import { decideMotivoDaPerda } from "@/lib/leads/motivo-da-perda";
import { resolveOwnerPatch } from "@/lib/leads/owner-patch";
import { modoDeReabertura, recusaReabertura } from "@/lib/leads/reabertura";
import { settingsDoFunil } from "@/lib/leads/campos-exigidos";
import {
  ETAPAS_INICIAIS,
  podeExcluirDeVez,
  posicaoEntre,
  regrasQueApontamPara,
  slugDeFunil,
  updatesDePadrao,
  validarArquivamento,
  validarNomeDeFunil,
  type DependenciasDoFunil,
  type FunilEditavel,
  type RegraDeAutomacao,
} from "@/lib/pipelines/pipeline-editing";
import type { ContactCreate, ContactPatch } from "@/lib/schemas";
import type { McpContext, McpToolDefinition } from "../types";

const PIPELINE_COLS =
  "id, name, slug, description, position, is_default, is_client_pipeline, is_archived, vocabulary, settings";

const DUPLICATE_CONTACT_COLS =
  "id, name, display_name, email, email_normalized, phone_number, is_merged_into, is_anonymized, source_metadata, created_at, last_activity_at";

function idUsuarioAtor(ctx: McpContext): string | null {
  return ctx.actor.type === "user" ? ctx.actor.id : null;
}

function normalizarTelefoneEntrada(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const limpo = raw.trim();
  if (!limpo) return undefined;
  const br = canonicalPhoneBR(limpo);
  if (br) return br;
  const digitos = limpo.replace(/[^\d+]/g, "");
  return digitos.startsWith("+") ? digitos : `+${digitos}`;
}

async function exigirModuloB2b(ctx: McpContext): Promise<void> {
  const ativos = await modulosLigados(ctx.supabase);
  if (!ativos.includes("crm_b2b")) {
    throw new ApiError(
      404,
      "module_disabled",
      undefined,
      ctx.requestId,
      "O módulo comercial corporativo (crm_b2b) não está ativo nesta instalação.",
    );
  }
}

async function lerFunisDaOrg(ctx: McpContext): Promise<FunilEditavel[]> {
  const { data, error } = await ctx.supabase
    .from("crm_pipelines")
    .select(PIPELINE_COLS)
    .eq("organization_id", ctx.organizationId)
    .order("position", { ascending: true });

  if (error) {
    throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
  }
  return (data ?? []) as unknown as FunilEditavel[];
}

async function lerDependenciasDoFunil(
  ctx: McpContext,
  pipelineId: string,
): Promise<DependenciasDoFunil> {
  const [{ count, error: leadsErr }, { data: fontes, error: fontesErr }, { data: regras, error: regrasErr }] =
    await Promise.all([
      ctx.supabase
        .from("crm_leads")
        .select("id", { count: "exact", head: true })
        .eq("organization_id", ctx.organizationId)
        .eq("pipeline_id", pipelineId),
      ctx.supabase
        .from("webhook_sources")
        .select("name")
        .eq("organization_id", ctx.organizationId)
        .eq("default_pipeline_id", pipelineId),
      ctx.supabase
        .from("automation_rules")
        .select("name, is_active, actions")
        .eq("organization_id", ctx.organizationId),
    ]);

  const erro = leadsErr ?? fontesErr ?? regrasErr;
  if (erro) {
    throw new ApiError(500, "internal_error", undefined, ctx.requestId, erro.message);
  }

  return {
    negocios: count ?? 0,
    fontesDeWebhook: ((fontes ?? []) as Array<{ name: string }>).map((f) => f.name),
    regrasAtivas: regrasQueApontamPara((regras ?? []) as RegraDeAutomacao[], pipelineId),
  };
}

// ---------------------------------------------------------------------------
// 1. LEITURAS (mantidas no topo sem nenhum método de mutação)
// ---------------------------------------------------------------------------

const getContact360TimelineShape = {
  contact_id: z.string().uuid().describe("Identificador do contato para consolidar a visão 360."),
  limit_per_section: z
    .number()
    .int()
    .min(1)
    .max(50)
    .default(20)
    .describe("Quantidade máxima de itens retornados em cada seção histórica."),
};

export const crmGetContact360Timeline: McpToolDefinition<typeof getContact360TimelineShape> = {
  name: "crm_get_contact_360_timeline",
  description:
    "Retorna a ficha 360 consolidada de um contato da organização: dados cadastrais, negócios (crm_leads), compromissos (calendar_appointments), propostas comerciais (crm_proposals) e pedidos (orders).",
  inputSchema: getContact360TimelineShape,
  category: "read",
  requiresRole: "manager",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    const { data: contact, error: contactErr } = await ctx.supabase
      .from("contacts")
      .select(
        "id, name, display_name, email, phone_number, phone_whatsapp, contact_type, is_blocked, blocked_reason, is_personal, force_human, ai_opt_out, carteira_user_id, person_id, city, state, tags, custom_fields, source, created_at, updated_at, last_activity_at",
      )
      .eq("organization_id", ctx.organizationId)
      .eq("id", input.contact_id)
      .is("is_merged_into", null)
      .maybeSingle();

    if (contactErr) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, contactErr.message);
    }
    if (!contact) {
      throw new ApiError(404, "not_found", undefined, ctx.requestId, "Contato não encontrado.");
    }

    const lim = input.limit_per_section;
    const [leadsRes, appointmentsRes, proposalsRes, ordersRes, notesRes] = await Promise.all([
      ctx.supabase
        .from("crm_leads")
        .select(
          "id, title, pipeline_id, stage_id, status, value_cents, currency, owner_user_id, won_reason, lost_reason, closed_at, expected_close_date, created_at, updated_at",
        )
        .eq("organization_id", ctx.organizationId)
        .eq("contact_id", input.contact_id)
        .order("updated_at", { ascending: false })
        .limit(lim),
      ctx.supabase
        .from("calendar_appointments")
        .select(
          "id, event_type_id, status, starts_at, ends_at, location_kind, location_details, owner_user_id, notes, cancellation_reason, created_at",
        )
        .eq("organization_id", ctx.organizationId)
        .eq("contact_id", input.contact_id)
        .order("starts_at", { ascending: false })
        .limit(lim),
      ctx.supabase
        .from("crm_proposals")
        .select(
          "id, lead_id, numero, ano, titulo, status, total_cents, moeda, valid_until, sent_at, decided_at, created_at",
        )
        .eq("organization_id", ctx.organizationId)
        .eq("contact_id", input.contact_id)
        .order("created_at", { ascending: false })
        .limit(lim),
      ctx.supabase
        .from("orders")
        .select(
          "id, external_id, status, fulfillment_status, total_cents, currency, payment_method, tracking_code, ordered_at, created_at",
        )
        .eq("organization_id", ctx.organizationId)
        .eq("contact_id", input.contact_id)
        .eq("is_anonymized", false)
        .order("ordered_at", { ascending: false })
        .limit(lim),
      ctx.supabase
        .from("lead_notes")
        .select("id, headline, body, created_at, updated_at")
        .eq("organization_id", ctx.organizationId)
        .eq("contact_id", input.contact_id)
        .order("updated_at", { ascending: false })
        .limit(lim),
    ]);

    const erroSecundario =
      leadsRes.error ??
      appointmentsRes.error ??
      proposalsRes.error ??
      ordersRes.error ??
      notesRes.error;
    if (erroSecundario) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, erroSecundario.message);
    }

    return {
      contact,
      leads: leadsRes.data ?? [],
      appointments: appointmentsRes.data ?? [],
      proposals: proposalsRes.data ?? [],
      orders: ordersRes.data ?? [],
      memory_notes: notesRes.data ?? [],
    };
  },
};

const findDuplicateContactsShape = {
  search: z
    .string()
    .trim()
    .max(120)
    .optional()
    .describe("Filtro opcional por nome, e-mail ou telefone para focar os grupos retornados."),
  include_similar_names: z
    .boolean()
    .default(true)
    .describe("Se verdadeiro, inclui também pares sugeridos por nome parecido."),
  limit_groups: z
    .number()
    .int()
    .min(1)
    .max(100)
    .default(30)
    .describe("Quantidade máxima de grupos de possíveis duplicados a retornar."),
};

export const crmFindDuplicateContacts: McpToolDefinition<typeof findDuplicateContactsShape> = {
  name: "crm_find_duplicate_contacts",
  description:
    "Identifica possíveis contatos duplicados na organização por variações de telefone, e-mail e nome semelhante, sugerindo o cadastro principal de cada grupo.",
  inputSchema: findDuplicateContactsShape,
  category: "read",
  requiresRole: "manager",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    const tetoVarredura = 2000;
    const tamanhoPagina = 1000;
    const linhas: ContatoParaDeduplicar[] = [];
    let totalDeVivos: number | null = null;
    let acabou = false;

    for (let pagina = 0; linhas.length <= tetoVarredura && !acabou; pagina++) {
      const inicio = linhas.length;
      const pedaco = Math.min(tamanhoPagina, tetoVarredura + 1 - linhas.length);
      const { data, error, count } = await ctx.supabase
        .from("contacts")
        .select(DUPLICATE_CONTACT_COLS, pagina === 0 ? { count: "exact" } : undefined)
        .eq("organization_id", ctx.organizationId)
        .eq("kind", "person")
        .is("is_merged_into", null)
        .eq("is_anonymized", false)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .range(inicio, inicio + pedaco - 1);

      if (error) {
        throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
      }
      if (pagina === 0) totalDeVivos = count;
      const lote = (data ?? []) as unknown as ContatoParaDeduplicar[];
      linhas.push(...lote);
      acabou = lote.length === 0 || (totalDeVivos !== null && linhas.length >= totalDeVivos);
    }

    const varreuTudo =
      totalDeVivos !== null ? totalDeVivos <= tetoVarredura : linhas.length <= tetoVarredura;
    const varridos = linhas.slice(0, tetoVarredura);
    const dispensados = await lerParesDispensados(ctx.supabase, ctx.organizationId);

    let grupos = [
      ...encontrarContatosDuplicados(varridos),
      ...(input.include_similar_names
        ? encontrarParecidosPorNome(varridos, { dispensados })
        : []),
    ];

    if (input.search) {
      const termo = input.search.toLowerCase();
      grupos = grupos.filter((g) =>
        g.contatos.some((c) =>
          [c.name, c.display_name, c.email, c.phone_number]
            .filter(Boolean)
            .some((v) => String(v).toLowerCase().includes(termo)),
        ),
      );
    }

    return {
      scanned_all: varreuTudo,
      contacts_scanned: varridos.length,
      total_groups_found: grupos.length,
      groups: grupos.slice(0, input.limit_groups).map((grupo) => ({
        key: grupo.chave,
        reasons: grupo.motivos,
        suggested_primary_id: principalSugerido(grupo),
        contacts: grupo.contatos.map((c) => ({
          id: c.id,
          name: c.name,
          display_name: c.display_name,
          email: c.email,
          phone_number: c.phone_number,
          created_at: c.created_at,
          last_activity_at: c.last_activity_at,
        })),
      })),
    };
  },
};

const listB2bCompaniesShape = {
  search: z
    .string()
    .trim()
    .max(120)
    .optional()
    .describe("Busca opcional por nome fantasia, razão social ou CNPJ."),
  limit: z.number().int().min(1).max(100).default(50).describe("Limite de empresas retornadas."),
};

export const crmListB2bCompanies: McpToolDefinition<typeof listB2bCompaniesShape> = {
  name: "crm_list_b2b_companies",
  description: "Lista e pesquisa empresas B2B cadastradas na organização.",
  inputSchema: listB2bCompaniesShape,
  category: "read",
  requiresRole: "manager",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    await exigirModuloB2b(ctx);
    return listCompaniesHandler(
      ctx.supabase,
      {
        organization_id: ctx.organizationId,
        actor: ctx.actor,
        requestId: ctx.requestId,
      },
      { search: input.search, limit: input.limit },
    );
  },
};

// ---------------------------------------------------------------------------
// 2. ESCRITAS DE CONTATOS, FUNIS, OPORTUNIDADES E B2B
// ---------------------------------------------------------------------------

const createContactShape = {
  name: z.string().trim().min(1).max(200).describe("Nome completo do contato."),
  phone_number: z
    .string()
    .trim()
    .min(8)
    .max(25)
    .optional()
    .describe("Telefone do contato (aceita formato nacional brasileiro ou E.164 com +)."),
  email: z.string().trim().email().optional().describe("E-mail do contato."),
  contact_type: z
    .enum(["cliente", "fornecedor"])
    .optional()
    .describe("Classificação do contato (cliente ou fornecedor)."),
  tags: z.array(z.string().trim().min(1).max(60)).max(25).optional().describe("Marcadores iniciais."),
  notes: z
    .string()
    .trim()
    .max(2000)
    .optional()
    .describe("Observação inicial registrada na memória cadastral do contato."),
  city: z.string().trim().max(120).optional(),
  state: z.string().trim().max(2).optional(),
  extra_fields: z.record(z.string(), z.unknown()).optional(),
};

export const crmCreateContact: McpToolDefinition<typeof createContactShape> = {
  name: "crm_create_contact",
  description:
    "Cadastra um novo contato em contacts com telefone normalizado, dados básicos e observação inicial opcional.",
  inputSchema: createContactShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const phoneNormalized = normalizarTelefoneEntrada(input.phone_number);
    if (!phoneNormalized && !input.email) {
      throw new ApiError(
        422,
        "validation_failed",
        undefined,
        ctx.requestId,
        "Informe pelo menos um telefone ou e-mail válido para cadastrar o contato.",
      );
    }

    const payload: ContactCreate = {
      name: input.name,
      display_name: input.name,
      ...(phoneNormalized ? { phone_number: phoneNormalized } : {}),
      ...(input.email ? { email: input.email } : {}),
      ...(input.contact_type ? { contact_type: input.contact_type } : {}),
      ...(input.tags ? { tags: input.tags } : {}),
      ...(input.city ? { city: input.city } : {}),
      ...(input.state ? { state: input.state.toUpperCase() } : {}),
      ...(input.extra_fields ? { custom_fields: input.extra_fields } : {}),
      source: "manual",
    };

    const criado = await createContactHandler(
      ctx.supabase,
      {
        organization_id: ctx.organizationId,
        actor: ctx.actor,
        requestId: ctx.requestId,
      },
      payload,
    );

    if (input.notes) {
      await ctx.supabase.from("lead_notes").insert({
        organization_id: ctx.organizationId,
        contact_id: criado.contact.id,
        headline: "Observação cadastral",
        body: input.notes,
      });
    }

    return criado;
  },
};

const updateContactShape = {
  contact_id: z.string().uuid().describe("Identificador do contato a atualizar."),
  name: z.string().trim().min(1).max(200).optional(),
  display_name: z.string().trim().min(1).max(200).optional(),
  phone_number: z.string().trim().min(8).max(25).optional(),
  email: z.string().trim().email().optional(),
  contact_type: z.enum(["cliente", "fornecedor"]).optional(),
  birthdate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Use AAAA-MM-DD")
    .optional(),
  zip_code: z.string().max(16).nullable().optional(),
  street: z.string().max(300).nullable().optional(),
  number: z.string().max(40).nullable().optional(),
  complement: z.string().max(120).nullable().optional(),
  district: z.string().max(120).nullable().optional(),
  city: z.string().max(120).nullable().optional(),
  state: z.string().max(2).nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(60)).max(25).optional(),
  extra_fields: z.record(z.string(), z.unknown()).optional(),
};

export const crmUpdateContact: McpToolDefinition<typeof updateContactShape> = {
  name: "crm_update_contact",
  description: "Atualiza dados cadastrais, endereço, marcadores ou campos adicionais de um contato.",
  inputSchema: updateContactShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const { contact_id: contactId, phone_number: rawPhone, state, extra_fields: extraFields, ...resto } = input;
    const patch: ContactPatch = {
      ...resto,
      ...(extraFields !== undefined ? { custom_fields: extraFields } : {}),
      ...(rawPhone !== undefined ? { phone_number: normalizarTelefoneEntrada(rawPhone) } : {}),
      ...(state !== undefined ? { state: state ? state.toUpperCase() : null } : {}),
    };

    if (Object.keys(patch).length === 0) {
      throw new ApiError(
        422,
        "validation_failed",
        undefined,
        ctx.requestId,
        "Informe ao menos um campo cadastral para atualizar.",
      );
    }

    return patchContactHandler(
      ctx.supabase,
      {
        organization_id: ctx.organizationId,
        actor: ctx.actor,
        requestId: ctx.requestId,
      },
      contactId,
      patch,
    );
  },
};

const setContactFlagsShape = {
  contact_id: z.string().uuid().describe("Identificador do contato."),
  is_personal: z
    .boolean()
    .optional()
    .describe("Marca ou desmarca o contato como pessoal (oculto de métricas e atendimento da IA)."),
  force_human: z
    .boolean()
    .optional()
    .describe("Ativa ou desativa a trava temporária de atendimento humano no contato."),
  ai_opt_out: z
    .boolean()
    .optional()
    .describe("Define ou remove a preferência permanente de sempre ser atendido por humano."),
  carteira_user_id: z
    .string()
    .uuid()
    .nullable()
    .optional()
    .describe("Define o vendedor titular da carteira do cliente, ou null para retirar da carteira."),
  owner_user_id: z
    .string()
    .uuid()
    .nullable()
    .optional()
    .describe("Alias opcional para carteira_user_id (titular da carteira do contato)."),
};

export const crmSetContactFlags: McpToolDefinition<typeof setContactFlagsShape> = {
  name: "crm_set_contact_flags",
  description:
    "Atualiza sinalizações operacionais e carteira de um contato: is_personal, force_human, ai_opt_out e carteira_user_id (via RPC transacional de carteira).",
  inputSchema: setContactFlagsShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const actorUserId = idUsuarioAtor(ctx);
    const carteiraDesejada =
      input.carteira_user_id !== undefined ? input.carteira_user_id : input.owner_user_id;

    if (
      input.is_personal === undefined &&
      input.force_human === undefined &&
      input.ai_opt_out === undefined &&
      carteiraDesejada === undefined
    ) {
      throw new ApiError(
        422,
        "validation_failed",
        undefined,
        ctx.requestId,
        "Informe pelo menos uma flag ou titular de carteira para atualizar.",
      );
    }

    const { data: antes, error: readErr } = await ctx.supabase
      .from("contacts")
      .select("id, is_personal, force_human, ai_opt_out, carteira_user_id")
      .eq("organization_id", ctx.organizationId)
      .eq("id", input.contact_id)
      .maybeSingle();

    if (readErr) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, readErr.message);
    }
    if (!antes) {
      throw new ApiError(404, "not_found", undefined, ctx.requestId, "Contato não encontrado.");
    }

    if (carteiraDesejada !== undefined) {
      if (!actorUserId) {
        throw new ApiError(
          403,
          "forbidden",
          undefined,
          ctx.requestId,
          "Alterar a carteira do cliente requer um usuário autenticado.",
        );
      }

      const { error: rpcErr } = await ctx.supabase.rpc("fn_definir_carteira_do_cliente", {
        p_org: ctx.organizationId,
        p_actor: actorUserId,
        p_contact: input.contact_id,
        p_dono: carteiraDesejada,
        p_origem: "manual",
      });

      if (rpcErr) {
        throw new ApiError(
          422,
          "carteira_update_failed",
          undefined,
          ctx.requestId,
          rpcErr.message.includes("carteira_dono_invalido")
            ? "O titular escolhido precisa ser membro ativo da equipe com papel de atendimento ou gestão."
            : "Não foi possível atualizar a carteira deste contato.",
        );
      }

      await audit({
        action: "contact.carteira_changed",
        actorUserId,
        actorApiTokenId: ctx.apiTokenId || undefined,
        organizationId: ctx.organizationId,
        resourceType: "contact",
        resourceId: input.contact_id,
        requestId: ctx.requestId,
        metadata: {
          antes: antes.carteira_user_id ?? null,
          depois: carteiraDesejada,
          origem: carteiraDesejada === null ? null : "manual",
        },
      });
    }

    const flagPatch: Record<string, unknown> = {};
    if (input.is_personal !== undefined) flagPatch.is_personal = input.is_personal;
    if (input.force_human !== undefined) flagPatch.force_human = input.force_human;
    if (input.ai_opt_out !== undefined) flagPatch.ai_opt_out = input.ai_opt_out;

    if (Object.keys(flagPatch).length > 0) {
      const { error: updErr } = await ctx.supabase
        .from("contacts")
        .update(flagPatch)
        .eq("organization_id", ctx.organizationId)
        .eq("id", input.contact_id);

      if (updErr) {
        throw new ApiError(500, "internal_error", undefined, ctx.requestId, updErr.message);
      }

      if (input.is_personal !== undefined && input.is_personal !== antes.is_personal) {
        await audit({
          action: input.is_personal ? "contact.marked_personal" : "contact.unmarked_personal",
          actorUserId,
          actorApiTokenId: ctx.apiTokenId || undefined,
          organizationId: ctx.organizationId,
          resourceType: "contact",
          resourceId: input.contact_id,
          requestId: ctx.requestId,
        });
      }

      if (input.ai_opt_out !== undefined && input.ai_opt_out !== antes.ai_opt_out) {
        await audit({
          action: input.ai_opt_out
            ? "contacts.always_human_marked"
            : "contacts.always_human_unmarked",
          actorUserId,
          actorApiTokenId: ctx.apiTokenId || undefined,
          organizationId: ctx.organizationId,
          resourceType: "contact",
          resourceId: input.contact_id,
          requestId: ctx.requestId,
        });
      }

      if (input.force_human !== undefined && input.force_human !== antes.force_human) {
        await audit({
          action: "contact.updated",
          actorUserId,
          actorApiTokenId: ctx.apiTokenId || undefined,
          organizationId: ctx.organizationId,
          resourceType: "contact",
          resourceId: input.contact_id,
          requestId: ctx.requestId,
          metadata: { force_human: input.force_human },
        });
      }
    }

    const { data: atualizado, error: finalErr } = await ctx.supabase
      .from("contacts")
      .select("id, display_name, is_personal, force_human, ai_opt_out, carteira_user_id")
      .eq("organization_id", ctx.organizationId)
      .eq("id", input.contact_id)
      .single();

    if (finalErr) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, finalErr.message);
    }

    return atualizado;
  },
};

const unblockContactShape = {
  contact_id: z.string().uuid().describe("Identificador do contato bloqueado."),
  reason: z
    .string()
    .trim()
    .min(3)
    .max(500)
    .describe("Justificativa auditada para remover o bloqueio do contato."),
};

export const crmUnblockContact: McpToolDefinition<typeof unblockContactShape> = {
  name: "crm_unblock_contact",
  description:
    "Remove o bloqueio (is_blocked = false) de um contato da organização, exigindo papel admin e registrando justificativa auditada.",
  inputSchema: unblockContactShape,
  category: "write",
  requiresRole: "admin",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const { data, error } = await ctx.supabase
      .from("contacts")
      .update({ is_blocked: false, blocked_reason: null, blocked_at: null })
      .eq("organization_id", ctx.organizationId)
      .eq("id", input.contact_id)
      .select("id, display_name, is_blocked, blocked_reason, blocked_at")
      .maybeSingle();

    if (error) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
    }
    if (!data) {
      throw new ApiError(404, "not_found", undefined, ctx.requestId, "Contato não encontrado.");
    }

    await audit({
      action: "contact.unblocked",
      actorUserId: idUsuarioAtor(ctx),
      actorApiTokenId: ctx.apiTokenId || undefined,
      organizationId: ctx.organizationId,
      resourceType: "contact",
      resourceId: input.contact_id,
      requestId: ctx.requestId,
      metadata: {
        contact_id: input.contact_id,
        origem: "maestro_mcp",
        reason: input.reason,
      },
    });

    return data;
  },
};

const createPipelineShape = {
  name: z.string().trim().min(1).max(80).describe("Nome do novo funil comercial."),
  description: z.string().trim().max(280).nullable().optional().describe("Descrição opcional."),
  is_client_pipeline: z
    .boolean()
    .optional()
    .describe("Se verdadeiro, marca este funil como funil de carteira/pós-venda."),
  vocabulary: z
    .record(z.string(), z.string().min(1).max(80))
    .optional()
    .describe("Vocabulário opcional do setor (ex.: deal, lead, won, lost)."),
  initial_stages: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(80),
        is_won: z.boolean().default(false),
        is_lost: z.boolean().default(false),
      }),
    )
    .min(2)
    .max(15)
    .optional()
    .describe("Etapas iniciais personalizadas; se omitido, cria as etapas padrão do sistema."),
};

export const crmCreatePipeline: McpToolDefinition<typeof createPipelineShape> = {
  name: "crm_create_pipeline",
  description:
    "Cria um novo funil comercial em crm_pipelines com suas etapas iniciais em crm_stages e vocabulário opcional do setor.",
  inputSchema: createPipelineShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const funis = await lerFunisDaOrg(ctx);
    const veredito = validarNomeDeFunil(input.name, funis, null);
    if (!veredito.ok) {
      throw new ApiError(422, "unprocessable_entity", undefined, ctx.requestId, veredito.erro);
    }

    if (input.initial_stages) {
      const temGanho = input.initial_stages.some((s) => s.is_won && !s.is_lost);
      const temPerda = input.initial_stages.some((s) => s.is_lost && !s.is_won);
      if (!temGanho || !temPerda) {
        throw new ApiError(
          422,
          "validation_failed",
          undefined,
          ctx.requestId,
          "As etapas iniciais personalizadas precisam incluir uma etapa de ganho (is_won) e uma de perda (is_lost).",
        );
      }
    }

    const slug = slugDeFunil(
      input.name,
      funis.map((f) => f.slug),
    );
    const position = posicaoEntre(funis[funis.length - 1]?.position ?? null, null);
    const isDefault = funis.filter((f) => !f.is_archived).length === 0;

    const { data: criado, error } = await ctx.supabase
      .from("crm_pipelines")
      .insert({
        organization_id: ctx.organizationId,
        name: input.name,
        description: input.description ?? null,
        slug,
        position,
        is_default: isDefault,
        ...(input.is_client_pipeline === true ? { is_client_pipeline: true } : {}),
        ...(input.vocabulary ? { vocabulary: input.vocabulary } : {}),
      })
      .select(PIPELINE_COLS)
      .single();

    if (error || !criado) {
      throw new ApiError(
        error?.code === "23505" ? 409 : 500,
        error?.code === "23505" ? "state_conflict" : "internal_error",
        undefined,
        ctx.requestId,
        error?.code === "23505"
          ? "Outro funil já ocupa este nome ou marcação exclusiva."
          : (error?.message ?? "Erro ao criar funil."),
      );
    }

    const slugsUsados: string[] = [];
    const stagesPayload = (input.initial_stages ?? ETAPAS_INICIAIS).map((etapa, idx) => {
      const stageSlug = slugDeFunil(etapa.name, slugsUsados);
      slugsUsados.push(stageSlug);
      return {
        organization_id: ctx.organizationId,
        pipeline_id: criado.id,
        name: etapa.name,
        slug: stageSlug,
        position: (idx + 1) * 1000,
        is_won: etapa.is_won,
        is_lost: etapa.is_lost,
      };
    });

    const { data: etapasCriadas, error: etapasErr } = await ctx.supabase
      .from("crm_stages")
      .insert(stagesPayload)
      .select("id, name, slug, position, is_won, is_lost");

    if (etapasErr) {
      await ctx.supabase
        .from("crm_pipelines")
        .delete()
        .eq("organization_id", ctx.organizationId)
        .eq("id", criado.id);
      throw new ApiError(
        500,
        "internal_error",
        undefined,
        ctx.requestId,
        `Falha ao criar as etapas iniciais de «${input.name}»: ${etapasErr.message}`,
      );
    }

    await audit({
      action: "pipeline.created",
      actorUserId: idUsuarioAtor(ctx),
      actorApiTokenId: ctx.apiTokenId || undefined,
      organizationId: ctx.organizationId,
      resourceType: "crm_pipeline",
      resourceId: criado.id,
      requestId: ctx.requestId,
      metadata: { name: criado.name, slug: criado.slug, is_default: criado.is_default },
    });

    return {
      pipeline: criado,
      stages: etapasCriadas ?? [],
    };
  },
};

const updatePipelineConfigShape = {
  pipeline_id: z.string().uuid().describe("Identificador do funil a configurar."),
  name: z.string().trim().min(1).max(80).optional(),
  description: z.string().trim().max(280).nullable().optional(),
  is_default: z.boolean().optional().describe("Se verdadeiro, torna este o funil padrão."),
  vocabulary: z
    .record(z.string(), z.string().min(1).max(80))
    .optional()
    .describe("Vocabulário do funil (mesclado às chaves existentes)."),
  settings: z
    .record(z.string(), z.unknown())
    .optional()
    .describe(
      "Configurações do funil (ex.: lost_reasons, won_reasons, custom_fields, reopen_mode), mescladas ao objeto atual.",
    ),
};

export const crmUpdatePipelineConfig: McpToolDefinition<typeof updatePipelineConfigShape> = {
  name: "crm_update_pipeline_config",
  description:
    "Atualiza nome, descrição, marcação de padrão, vocabulário do setor e settings (campos personalizados, motivos de perda/ganho) de um funil comercial.",
  inputSchema: updatePipelineConfigShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const funis = await lerFunisDaOrg(ctx);
    const alvo = funis.find((f) => f.id === input.pipeline_id) as
      | (FunilEditavel & {
          vocabulary?: Record<string, unknown>;
          settings?: Record<string, unknown>;
        })
      | undefined;

    if (!alvo) {
      throw new ApiError(404, "not_found", undefined, ctx.requestId, "Funil não encontrado.");
    }
    if (alvo.is_archived) {
      throw new ApiError(
        409,
        "state_conflict",
        undefined,
        ctx.requestId,
        `O funil «${alvo.name}» está arquivado e não pode ser editado.`,
      );
    }
    if (input.is_default === false) {
      throw new ApiError(
        422,
        "unprocessable_entity",
        undefined,
        ctx.requestId,
        "O funil padrão não pode ser desmarcado diretamente — eleja outro funil como padrão.",
      );
    }
    if (input.name !== undefined) {
      const veredito = validarNomeDeFunil(input.name, funis, input.pipeline_id);
      if (!veredito.ok) {
        throw new ApiError(422, "unprocessable_entity", undefined, ctx.requestId, veredito.erro);
      }
    }

    const patch: Record<string, unknown> = {};
    if (input.name !== undefined) patch.name = input.name.trim();
    if (input.description !== undefined) patch.description = input.description?.trim() || null;
    if (input.vocabulary !== undefined) {
      patch.vocabulary = {
        ...(alvo.vocabulary ?? {}),
        ...input.vocabulary,
      };
    }
    if (input.settings !== undefined) {
      patch.settings = {
        ...(alvo.settings ?? {}),
        ...input.settings,
      };
    }

    if (Object.keys(patch).length === 0 && input.is_default !== true) {
      throw new ApiError(
        422,
        "validation_failed",
        undefined,
        ctx.requestId,
        "Informe ao menos uma alteração para o funil.",
      );
    }

    if (input.is_default === true) {
      const sequencia = updatesDePadrao(funis, input.pipeline_id);
      for (const passo of sequencia) {
        const payloadPasso =
          passo.pipelineId === input.pipeline_id ? { ...passo.patch, ...patch } : passo.patch;
        const { error } = await ctx.supabase
          .from("crm_pipelines")
          .update(payloadPasso)
          .eq("organization_id", ctx.organizationId)
          .eq("id", passo.pipelineId);
        if (error) {
          throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
        }
      }
    } else {
      const { error } = await ctx.supabase
        .from("crm_pipelines")
        .update(patch)
        .eq("organization_id", ctx.organizationId)
        .eq("id", input.pipeline_id);
      if (error) {
        throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
      }
    }

    const { data: atualizado, error: relerErr } = await ctx.supabase
      .from("crm_pipelines")
      .select(PIPELINE_COLS)
      .eq("organization_id", ctx.organizationId)
      .eq("id", input.pipeline_id)
      .single();

    if (relerErr) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, relerErr.message);
    }

    await audit({
      action:
        input.vocabulary !== undefined || input.settings !== undefined
          ? "pipeline.config_updated"
          : "pipeline.updated",
      actorUserId: idUsuarioAtor(ctx),
      actorApiTokenId: ctx.apiTokenId || undefined,
      organizationId: ctx.organizationId,
      resourceType: "crm_pipeline",
      resourceId: input.pipeline_id,
      requestId: ctx.requestId,
      metadata: { campos: Object.keys(patch), is_default: input.is_default },
    });

    return atualizado;
  },
};

const archiveOrDeletePipelineShape = {
  pipeline_id: z.string().uuid().describe("Identificador do funil comercial."),
  definitivo: z
    .boolean()
    .default(false)
    .describe(
      "Falso (padrão) arquiva o funil preservando histórico; verdadeiro exclui definitivamente apenas se não houver negócios, fontes nem automações.",
    ),
};

export const crmArchiveOrDeletePipeline: McpToolDefinition<typeof archiveOrDeletePipelineShape> = {
  name: "crm_archive_or_delete_pipeline",
  description:
    "Arquiva um funil comercial (is_archived = true) ou exclui definitivamente um funil vazio sem vínculos, validando dependências antes.",
  inputSchema: archiveOrDeletePipelineShape,
  category: "write",
  requiresRole: "admin",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const funis = await lerFunisDaOrg(ctx);
    const alvo = funis.find((f) => f.id === input.pipeline_id);
    if (!alvo) {
      throw new ApiError(404, "not_found", undefined, ctx.requestId, "Funil não encontrado.");
    }

    const deps = await lerDependenciasDoFunil(ctx, input.pipeline_id);
    const veredito = input.definitivo
      ? podeExcluirDeVez(funis, input.pipeline_id, deps)
      : validarArquivamento(funis, input.pipeline_id, deps);

    if (!veredito.ok) {
      throw new ApiError(
        422,
        "unprocessable_entity",
        {
          negocios: deps.negocios,
          fontes_de_webhook: deps.fontesDeWebhook,
          automacoes: deps.regrasAtivas,
        },
        ctx.requestId,
        veredito.erro.replace("{nome}", alvo.name),
      );
    }

    const { error } = input.definitivo
      ? await ctx.supabase
          .from("crm_pipelines")
          .delete()
          .eq("organization_id", ctx.organizationId)
          .eq("id", input.pipeline_id)
      : await ctx.supabase
          .from("crm_pipelines")
          .update({ is_archived: true })
          .eq("organization_id", ctx.organizationId)
          .eq("id", input.pipeline_id);

    if (error) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, error.message);
    }

    await audit({
      action: input.definitivo ? "pipeline.deleted" : "pipeline.archived",
      actorUserId: idUsuarioAtor(ctx),
      actorApiTokenId: ctx.apiTokenId || undefined,
      organizationId: ctx.organizationId,
      resourceType: "crm_pipeline",
      resourceId: input.pipeline_id,
      requestId: ctx.requestId,
      metadata: { name: alvo.name, slug: alvo.slug, negocios: deps.negocios },
    });

    return {
      pipeline_id: input.pipeline_id,
      action: input.definitivo ? "deleted" : "archived",
      name: alvo.name,
    };
  },
};

const winOrLoseLeadShape = {
  lead_id: z.string().uuid().describe("Identificador do negócio em crm_leads."),
  outcome: z.enum(["won", "lost"]).describe("Desfecho do negócio: won (ganho) ou lost (perdido)."),
  reason: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .optional()
    .describe("Motivo da perda (obrigatório quando outcome = lost) ou motivo de ganho."),
};

export const crmWinOrLoseLead: McpToolDefinition<typeof winOrLoseLeadShape> = {
  name: "crm_win_or_lose_lead",
  description:
    "Marca um negócio como ganho (won) ou perdido (lost), movendo-o para a etapa terminal correspondente do funil, preenchendo closed_at e registrando atividade na linha do tempo.",
  inputSchema: winOrLoseLeadShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    if (input.outcome === "lost" && !input.reason?.trim()) {
      throw new ApiError(
        422,
        "lost_reason_required",
        undefined,
        ctx.requestId,
        "Informe o motivo da perda para encerrar o negócio como perdido.",
      );
    }

    const resultado = await encerraDemanda(
      ctx.supabase,
      {
        organization_id: ctx.organizationId,
        actor: ctx.actor,
        requestId: ctx.requestId,
      },
      {
        leadId: input.lead_id,
        desfecho: input.outcome,
        motivo: input.reason ?? null,
      },
    );

    return {
      already_closed: resultado.jaEstava,
      lead: resultado.lead,
    };
  },
};

const manageLeadNotesAndNextActionShape = {
  lead_id: z.string().uuid().describe("Identificador do negócio em crm_leads."),
  note_headline: z
    .string()
    .trim()
    .min(1)
    .max(160)
    .optional()
    .describe("Título curto opcional para a nota em lead_notes."),
  note_body: z
    .string()
    .trim()
    .min(1)
    .max(4000)
    .optional()
    .describe("Texto da observação a gravar em lead_notes e na linha do tempo do negócio."),
  description: z
    .string()
    .trim()
    .max(4000)
    .nullable()
    .optional()
    .describe("Novo resumo/descrição do negócio em crm_leads.description."),
  next_action: z
    .string()
    .trim()
    .max(500)
    .nullable()
    .optional()
    .describe("Próxima ação combinada (atualiza lead_state do contato e registra atividade)."),
};

export const crmManageLeadNotesAndNextAction: McpToolDefinition<
  typeof manageLeadNotesAndNextActionShape
> = {
  name: "crm_manage_lead_notes_and_next_action",
  description:
    "Grava nota de acompanhamento em lead_notes, atualiza o resumo (description) do negócio em crm_leads ou define a próxima ação recomendada do atendimento.",
  inputSchema: manageLeadNotesAndNextActionShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    if (
      input.note_body === undefined &&
      input.description === undefined &&
      input.next_action === undefined
    ) {
      throw new ApiError(
        422,
        "validation_failed",
        undefined,
        ctx.requestId,
        "Informe note_body, description ou next_action para atualizar o negócio.",
      );
    }

    const { data: lead, error: leadErr } = await ctx.supabase
      .from("crm_leads")
      .select("id, organization_id, contact_id, title, description")
      .eq("organization_id", ctx.organizationId)
      .eq("id", input.lead_id)
      .maybeSingle();

    if (leadErr) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, leadErr.message);
    }
    if (!lead) {
      throw new ApiError(404, "not_found", undefined, ctx.requestId, "Negócio não encontrado.");
    }

    let createdNote: Record<string, unknown> | null = null;
    if (input.note_body) {
      if (lead.contact_id) {
        const { data: nota, error: notaErr } = await ctx.supabase
          .from("lead_notes")
          .insert({
            organization_id: ctx.organizationId,
            contact_id: lead.contact_id,
            headline: input.note_headline ?? `Nota em ${lead.title}`,
            body: input.note_body,
          })
          .select("id, headline, body, created_at")
          .single();
        if (notaErr) {
          throw new ApiError(500, "internal_error", undefined, ctx.requestId, notaErr.message);
        }
        createdNote = nota as Record<string, unknown>;
      }

      await emitLeadActivity(ctx.supabase, {
        organizationId: ctx.organizationId,
        leadId: lead.id,
        contactId: lead.contact_id,
        type: "note",
        sourceModule: "crm",
        sourceId: lead.id,
        actor: ctx.actor,
        reason: input.note_headline ?? "Nota adicionada ao negócio",
        payload: { note_body: input.note_body },
      });
    }

    const nowIso = new Date().toISOString();
    if (input.description !== undefined) {
      const { error: descErr } = await ctx.supabase
        .from("crm_leads")
        .update({ description: input.description, last_activity_at: nowIso })
        .eq("organization_id", ctx.organizationId)
        .eq("id", lead.id);
      if (descErr) {
        throw new ApiError(500, "internal_error", undefined, ctx.requestId, descErr.message);
      }
    }

    if (input.next_action !== undefined && lead.contact_id) {
      const { data: estadoAtual } = await ctx.supabase
        .from("lead_state")
        .select("id, next_action_seq")
        .eq("organization_id", ctx.organizationId)
        .eq("contact_id", lead.contact_id)
        .maybeSingle();

      if (estadoAtual) {
        const { error: stErr } = await ctx.supabase
          .from("lead_state")
          .update({
            next_action: input.next_action,
            next_action_seq: (estadoAtual.next_action_seq ?? 0) + 1,
            updated_at: nowIso,
          })
          .eq("organization_id", ctx.organizationId)
          .eq("id", estadoAtual.id);
        if (stErr) {
          throw new ApiError(500, "internal_error", undefined, ctx.requestId, stErr.message);
        }
      } else {
        const { error: insStErr } = await ctx.supabase.from("lead_state").insert({
          organization_id: ctx.organizationId,
          contact_id: lead.contact_id,
          next_action: input.next_action,
          next_action_seq: 1,
        });
        if (insStErr) {
          throw new ApiError(500, "internal_error", undefined, ctx.requestId, insStErr.message);
        }
      }
    }

    await audit({
      action: "lead.updated",
      actorUserId: idUsuarioAtor(ctx),
      actorApiTokenId: ctx.apiTokenId || undefined,
      organizationId: ctx.organizationId,
      resourceType: "crm_lead",
      resourceId: lead.id,
      requestId: ctx.requestId,
      metadata: {
        has_note: Boolean(input.note_body),
        updated_description: input.description !== undefined,
        updated_next_action: input.next_action !== undefined,
      },
    });

    return {
      lead_id: lead.id,
      note: createdNote,
      description_updated: input.description !== undefined,
      next_action: input.next_action,
    };
  },
};

const bulkUpdateLeadsShape = {
  lead_ids: z
    .array(z.string().uuid())
    .min(1)
    .max(50)
    .describe("Lista de até 50 identificadores de negócios da organização."),
  stage_id: z.string().uuid().optional().describe("Nova etapa de destino no funil."),
  owner_user_id: z
    .string()
    .uuid()
    .nullable()
    .optional()
    .describe("Novo responsável humano (ou null para desatribuir)."),
  value_cents: z
    .number()
    .int()
    .min(0)
    .max(100_000_000_000)
    .optional()
    .describe("Novo valor estimado em centavos para aplicar aos negócios informados."),
  lost_reason: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .optional()
    .describe("Motivo da perda quando stage_id apontar para uma etapa de perda."),
};

export const crmBulkUpdateLeads: McpToolDefinition<typeof bulkUpdateLeadsShape> = {
  name: "crm_bulk_update_leads",
  description:
    "Atualiza em lote até 50 negócios da organização: etapa (stage_id), responsável (owner_user_id) e/ou valor em centavos (value_cents), respeitando regras de perda e reabertura.",
  inputSchema: bulkUpdateLeadsShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    if (
      input.stage_id === undefined &&
      input.owner_user_id === undefined &&
      input.value_cents === undefined
    ) {
      throw new ApiError(
        422,
        "validation_failed",
        undefined,
        ctx.requestId,
        "Informe stage_id, owner_user_id ou value_cents para atualizar em lote.",
      );
    }

    if (input.owner_user_id) {
      const { data: member, error: memberErr } = await ctx.supabase
        .from("user_organizations")
        .select("role")
        .eq("organization_id", ctx.organizationId)
        .eq("user_id", input.owner_user_id)
        .is("revoked_at", null)
        .maybeSingle();

      if (memberErr) {
        throw new ApiError(500, "internal_error", undefined, ctx.requestId, memberErr.message);
      }
      if (!member || member.role === "viewer") {
        throw new ApiError(
          422,
          "invalid_owner",
          undefined,
          ctx.requestId,
          "O responsável informado não é um atendente ativo desta organização.",
        );
      }
    }

    const { data: scoped, error: scopedErr } = await ctx.supabase
      .from("crm_leads")
      .select("id, stage_id, pipeline_id, contact_id, lost_reason, status")
      .eq("organization_id", ctx.organizationId)
      .in("id", input.lead_ids);

    if (scopedErr) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, scopedErr.message);
    }
    const visible = scoped ?? [];
    if (visible.length === 0) {
      throw new ApiError(
        404,
        "not_found",
        undefined,
        ctx.requestId,
        "Nenhum negócio encontrado nesta organização para os identificadores informados.",
      );
    }
    const visibleIds = visible.map((r) => r.id);

    if (input.stage_id) {
      const { data: etapaDestino, error: etapaErr } = await ctx.supabase
        .from("crm_stages")
        .select("id, pipeline_id, name, is_lost, is_won")
        .eq("organization_id", ctx.organizationId)
        .eq("id", input.stage_id)
        .maybeSingle();

      if (etapaErr) {
        throw new ApiError(500, "internal_error", undefined, ctx.requestId, etapaErr.message);
      }
      if (!etapaDestino) {
        throw new ApiError(404, "not_found", undefined, ctx.requestId, "Etapa de destino não encontrada.");
      }

      const foraDoFunil = visible.filter((l) => l.pipeline_id !== etapaDestino.pipeline_id);
      if (foraDoFunil.length > 0) {
        throw new ApiError(
          422,
          "cross_pipeline_move",
          { lead_ids: foraDoFunil.map((l) => l.id) },
          ctx.requestId,
          "Todos os negócios movidos em lote precisam pertencer ao mesmo funil da etapa de destino.",
        );
      }

      const cfgFunil = await settingsDoFunil(ctx.supabase, etapaDestino.pipeline_id);
      for (const linha of visible) {
        const vereditoPerda = decideMotivoDaPerda({
          etapaDeDestino: etapaDestino,
          motivo: input.lost_reason ?? null,
          motivoAtual: linha.lost_reason ?? null,
        });
        if (!vereditoPerda.ok) {
          throw new ApiError(
            422,
            vereditoPerda.codigo,
            { lead_id: linha.id },
            ctx.requestId,
            vereditoPerda.mensagem,
          );
        }

        const vereditoReabertura = recusaReabertura({
          modo: modoDeReabertura(cfgFunil),
          statusAtual: linha.status,
          etapaDestino,
        });
        if (vereditoReabertura) {
          throw new ApiError(
            409,
            vereditoReabertura.codigo,
            { lead_id: linha.id },
            ctx.requestId,
            vereditoReabertura.mensagem,
          );
        }
      }

      const { error: moveErr } = await ctx.supabase.rpc("fn_mover_leads_em_lote", {
        p_organization_id: ctx.organizationId,
        p_lead_ids: visibleIds,
        p_to_stage_id: input.stage_id,
        p_lost_reason: input.lost_reason ?? undefined,
      });
      if (moveErr) {
        throw new ApiError(500, "internal_error", undefined, ctx.requestId, moveErr.message);
      }

      for (const linha of visible) {
        if (linha.stage_id !== input.stage_id) {
          await emitLeadActivity(ctx.supabase, {
            organizationId: ctx.organizationId,
            leadId: linha.id,
            contactId: linha.contact_id,
            type: "stage_changed",
            sourceModule: "crm",
            sourceId: linha.id,
            actor: ctx.actor,
            reason: stageChangeReason(null, etapaDestino.name),
            payload: { from_stage_id: linha.stage_id, to_stage_id: input.stage_id, bulk: true },
          });
        }
      }
    }

    const patchExtra: Record<string, unknown> = {};
    if (input.owner_user_id !== undefined) {
      Object.assign(patchExtra, resolveOwnerPatch({ owner_user_id: input.owner_user_id }));
    }
    if (input.value_cents !== undefined) {
      patchExtra.value_cents = input.value_cents;
    }

    if (Object.keys(patchExtra).length > 0) {
      patchExtra.last_activity_at = new Date().toISOString();
      const { error: patchErr } = await ctx.supabase
        .from("crm_leads")
        .update(patchExtra)
        .eq("organization_id", ctx.organizationId)
        .in("id", visibleIds);

      if (patchErr) {
        throw new ApiError(500, "internal_error", undefined, ctx.requestId, patchErr.message);
      }
    }

    const firstLeadId = visibleIds[0] ?? null;

    await audit({
      action: input.owner_user_id !== undefined && !input.stage_id && input.value_cents === undefined
        ? "leads.bulk_assigned"
        : "lead.bulk_action",
      actorUserId: idUsuarioAtor(ctx),
      actorApiTokenId: ctx.apiTokenId || undefined,
      organizationId: ctx.organizationId,
      resourceType: "crm_lead",
      resourceId: firstLeadId,
      requestId: ctx.requestId,
      metadata: {
        count: visibleIds.length,
        changed_stage: Boolean(input.stage_id),
        changed_owner: input.owner_user_id !== undefined,
        changed_value: input.value_cents !== undefined,
      },
    });

    return {
      updated_count: visibleIds.length,
      lead_ids: visibleIds,
    };
  },
};

const manageB2bCompanyShape = {
  action: z
    .enum(["create", "update", "delete"])
    .describe("Operação sobre empresas B2B: create, update ou delete."),
  company_id: z
    .string()
    .uuid()
    .optional()
    .describe("Identificador da empresa (obrigatório em update e delete)."),
  legal_name: z.string().trim().min(1).max(200).optional().describe("Razão social."),
  trade_name: z.string().trim().min(1).max(200).optional().describe("Nome fantasia."),
  cnpj: z.string().trim().max(25).nullable().optional().describe("CNPJ com ou sem pontuação."),
  email: z.string().trim().email().nullable().optional(),
  phone: z.string().trim().max(30).nullable().optional(),
  street: z.string().trim().max(200).nullable().optional(),
  number: z.string().trim().max(40).nullable().optional(),
  complement: z.string().trim().max(120).nullable().optional(),
  district: z.string().trim().max(120).nullable().optional(),
  city: z.string().trim().max(120).nullable().optional(),
  state: z.string().trim().max(2).nullable().optional(),
  zip_code: z.string().trim().max(16).nullable().optional(),
  enrich: z.boolean().optional().describe("Se verdadeiro, dispara enriquecimento cadastral por CNPJ."),
};

export const crmManageB2bCompany: McpToolDefinition<typeof manageB2bCompanyShape> = {
  name: "crm_manage_b2b_company",
  description:
    "Cria, atualiza ou remove uma empresa cliente B2B em companies, validando CNPJ e vínculos ativos.",
  inputSchema: manageB2bCompanyShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    await exigirModuloB2b(ctx);
    const actorUserId = idUsuarioAtor(ctx);
    if (!actorUserId) {
      throw new ApiError(
        403,
        "forbidden",
        undefined,
        ctx.requestId,
        "Operações em empresas B2B exigem um usuário autenticado.",
      );
    }

    const handlerCtx = {
      organization_id: ctx.organizationId,
      actor: ctx.actor,
      requestId: ctx.requestId,
    };

    if (input.action === "create") {
      const { action: _a, company_id: _id, ...payload } = input;
      const company = await createCompanyHandler(ctx.supabase, handlerCtx, actorUserId, payload);
      return { action: "create", company };
    }

    if (!input.company_id) {
      throw new ApiError(
        422,
        "validation_failed",
        undefined,
        ctx.requestId,
        "Informe company_id para atualizar ou excluir uma empresa.",
      );
    }

    if (input.action === "update") {
      const { action: _a, company_id: companyId, ...payload } = input;
      const company = await patchCompanyHandler(
        ctx.supabase,
        handlerCtx,
        actorUserId,
        companyId,
        payload,
      );
      return { action: "update", company };
    }

    return deleteCompanyHandler(ctx.supabase, handlerCtx, actorUserId, input.company_id);
  },
};

const manageB2bPeopleShape = {
  action: z
    .enum(["create_person", "update_person", "link_company", "update_company_link"])
    .describe("Operação sobre pessoas/decisores B2B e seus vínculos com empresas."),
  person_id: z.string().uuid().optional().describe("Identificador em people."),
  company_person_id: z
    .string()
    .uuid()
    .optional()
    .describe("Identificador do vínculo em company_people (para update_company_link)."),
  company_id: z.string().uuid().optional().describe("Identificador da empresa em companies."),
  full_name: z.string().trim().min(1).max(200).optional().describe("Nome completo do decisor."),
  email: z.string().trim().email().nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
  job_title: z.string().trim().max(120).nullable().optional().describe("Cargo na empresa."),
  department: z.string().trim().max(120).nullable().optional().describe("Departamento/área."),
  is_decision_maker: z.boolean().optional().describe("Indica se é decisor de compra."),
  is_primary: z.boolean().optional().describe("Indica se é o ponto focal principal na empresa."),
};

export const crmManageB2bPeople: McpToolDefinition<typeof manageB2bPeopleShape> = {
  name: "crm_manage_b2b_people",
  description:
    "Cadastra ou atualiza pessoas/decisores B2B em people e gerencia seus vínculos corporativos em company_people.",
  inputSchema: manageB2bPeopleShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    await exigirModuloB2b(ctx);
    const actorUserId = idUsuarioAtor(ctx);
    if (!actorUserId) {
      throw new ApiError(
        403,
        "forbidden",
        undefined,
        ctx.requestId,
        "Operações em decisores B2B exigem um usuário autenticado.",
      );
    }

    const handlerCtx = {
      organization_id: ctx.organizationId,
      actor: ctx.actor,
      requestId: ctx.requestId,
    };

    if (input.action === "create_person") {
      if (!input.full_name) {
        throw new ApiError(
          422,
          "validation_failed",
          undefined,
          ctx.requestId,
          "Informe full_name para cadastrar uma pessoa.",
        );
      }
      const person = await createPersonHandler(ctx.supabase, handlerCtx, actorUserId, {
        full_name: input.full_name,
        email: input.email ?? undefined,
        notes: input.notes ?? undefined,
        company_id: input.company_id,
        job_title: input.job_title ?? undefined,
        department: input.department ?? undefined,
        is_decision_maker: input.is_decision_maker,
        is_primary: input.is_primary,
      });
      return { action: "create_person", person };
    }

    if (input.action === "update_person") {
      if (!input.person_id) {
        throw new ApiError(
          422,
          "validation_failed",
          undefined,
          ctx.requestId,
          "Informe person_id para atualizar os dados da pessoa.",
        );
      }
      const person = await patchPersonHandler(
        ctx.supabase,
        handlerCtx,
        actorUserId,
        input.person_id,
        {
          ...(input.full_name !== undefined ? { full_name: input.full_name } : {}),
          ...(input.email !== undefined ? { email: input.email } : {}),
          ...(input.notes !== undefined ? { notes: input.notes } : {}),
        },
      );
      return { action: "update_person", person };
    }

    if (input.action === "link_company") {
      if (!input.company_id || !input.person_id) {
        throw new ApiError(
          422,
          "validation_failed",
          undefined,
          ctx.requestId,
          "Informe company_id e person_id para vincular a pessoa à empresa.",
        );
      }
      const link = await linkCompanyPersonHandler(ctx.supabase, handlerCtx, actorUserId, {
        company_id: input.company_id,
        person_id: input.person_id,
        job_title: input.job_title ?? undefined,
        department: input.department ?? undefined,
        is_decision_maker: input.is_decision_maker,
        is_primary: input.is_primary,
        notes: input.notes ?? undefined,
      });
      return { action: "link_company", link };
    }

    if (!input.company_person_id) {
      throw new ApiError(
        422,
        "validation_failed",
        undefined,
        ctx.requestId,
        "Informe company_person_id para atualizar o vínculo com a empresa.",
      );
    }

    const link = await patchCompanyPersonHandler(
      ctx.supabase,
      handlerCtx,
      actorUserId,
      input.company_person_id,
      {
        ...(input.job_title !== undefined ? { job_title: input.job_title } : {}),
        ...(input.department !== undefined ? { department: input.department } : {}),
        ...(input.is_decision_maker !== undefined
          ? { is_decision_maker: input.is_decision_maker }
          : {}),
        ...(input.is_primary !== undefined ? { is_primary: input.is_primary } : {}),
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
      },
    );
    return { action: "update_company_link", link };
  },
};

export const TOOLS_HANDLER_MAESTRO_COMERCIAL_B2B = [
  crmGetContact360Timeline,
  crmFindDuplicateContacts,
  crmListB2bCompanies,
  crmCreateContact,
  crmUpdateContact,
  crmSetContactFlags,
  crmUnblockContact,
  crmCreatePipeline,
  crmUpdatePipelineConfig,
  crmArchiveOrDeletePipeline,
  crmWinOrLoseLead,
  crmManageLeadNotesAndNextAction,
  crmBulkUpdateLeads,
  crmManageB2bCompany,
  crmManageB2bPeople,
];
