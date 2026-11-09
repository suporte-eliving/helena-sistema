/**
 * Resolvedor determinístico de entidades para o Maestro.
 *
 * Extrai candidatos do texto/transcrição do usuário e hidrata imediatamente
 * fichas vindas do `activeContext` da tela aberta (negócio, contato, conversa, funil).
 * Identifica possíveis homônimos (`ambiguousContacts`) para impedir que qualquer
 * especialista chute ou confunda UUIDs.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { createAdminClient } from "@/lib/supabase/admin";

import { loadTenantOperationalBlueprint } from "./blueprint";
import type {
  AmbiguousContactGroup,
  BlueprintProduct,
  BlueprintTeamMember,
  MaestroActiveContext,
  MaestroWorkingContext,
  ResolvedContactCandidate,
  ResolvedConversationSnapshot,
  ResolvedEntities,
  ResolvedLeadCandidate,
  TenantOperationalBlueprint,
} from "./types";

const STOPWORDS_PT = new Set([
  "para",
  "como",
  "esse",
  "essa",
  "este",
  "esta",
  "isso",
  "aqui",
  "dessa",
  "desse",
  "deste",
  "desta",
  "pelo",
  "pela",
  "pelos",
  "pelas",
  "numa",
  "numas",
  "nuns",
  "com",
  "sem",
  "sobre",
  "entre",
  "depois",
  "antes",
  "hoje",
  "amanha",
  "ontem",
  "semana",
  "mes",
  "ano",
  "hora",
  "horas",
  "minuto",
  "minutos",
  "favor",
  "por",
  "que",
  "qual",
  "quais",
  "quem",
  "onde",
  "quando",
  "porque",
  "maestro",
  "criar",
  "crie",
  "fazer",
  "faca",
  "mover",
  "mova",
  "mudar",
  "mude",
  "enviar",
  "envie",
  "mandar",
  "mande",
  "agendar",
  "agende",
  "marcar",
  "marque",
  "listar",
  "liste",
  "mostrar",
  "mostre",
  "buscar",
  "busque",
  "atualizar",
  "atualize",
  "alterar",
  "altere",
  "apagar",
  "apague",
  "excluir",
  "exclua",
  "cancelar",
  "cancele",
  "cliente",
  "contato",
  "negocio",
  "oportunidade",
  "lead",
  "card",
  "etapa",
  "funil",
  "pipeline",
  "tarefa",
  "nota",
  "conversa",
  "mensagem",
  "proposta",
  "produto",
  "valor",
  "reais",
  "centavos",
  "agenda",
  "reuniao",
  "consulta",
  "todos",
  "todas",
  "tudo",
  "mais",
  "menos",
  "muito",
  "pouco",
  "novo",
  "nova",
  "novos",
  "novas",
  "aberto",
  "aberta",
  "abertos",
  "abertas",
  "adicione",
  "adicionar",
  "lance",
  "lancar",
  "pague",
  "pagar",
  "baixa",
  "liquidar",
  "fatura",
  "boleto",
  "fornecedor",
  "contrato",
  "comanda",
  "orcamento",
  "lembrete",
  "reagende",
  "remarque",
  "confirme",
  "aprove",
  "rejeite",
  "etiqueta",
  "tag",
  "setor",
  "campanha",
  "cadencia",
  "fluxo",
  "assistente",
  "agente",
  "despesa",
  "receita",
  "gasto",
  "conta",
  "pago",
  "paga",
  "pendente",
]);

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function ehUuidValido(valor: string | null | undefined): valor is string {
  return typeof valor === "string" && UUID_REGEX.test(valor.trim());
}

function normalizarParaComparacao(texto: string): string {
  return texto
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function sanitizarTermoIlike(termo: string): string {
  return termo.replace(/[%_,()"'\\]/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * Extrai termos candidatos úteis (nomes próprios, e-mails, telefones e palavras-chave
 * substantivas) do comando em linguagem natural.
 */
export function extractCandidateSearchTerms(rawText: string): string[] {
  const candidatos: string[] = [];
  const adicionados = new Set<string>();

  const registrar = (bruto: string) => {
    const limpo = sanitizarTermoIlike(bruto);
    if (limpo.length < 3 || limpo.length > 60) return;
    const chave = normalizarParaComparacao(limpo);
    if (!chave || STOPWORDS_PT.has(chave) || adicionados.has(chave)) return;
    adicionados.add(chave);
    candidatos.push(limpo);
  };

  // 1. Expressões entre aspas ("Maria Silva", 'Plano Ouro')
  for (const match of rawText.matchAll(/["“”'‘’]([^"“”'‘’]{3,60})["“”'‘’]/g)) {
    if (match[1]) registrar(match[1]);
  }

  // 2. E-mails
  for (const match of rawText.matchAll(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g)) {
    if (match[0]) registrar(match[0]);
  }

  // 3. Telefones (sequências com 8+ dígitos)
  for (const match of rawText.matchAll(/(?:\+?\d[\d\s().-]{7,}\d)/g)) {
    const digitos = match[0].replace(/\D/g, "");
    if (digitos.length >= 8 && digitos.length <= 15) {
      registrar(digitos.slice(-9));
    }
  }

  // 4. Sequências capitalizadas (ex.: "João Carlos", "Clínica Bela Vida")
  for (const match of rawText.matchAll(
    /\b([A-ZÀ-Ú][a-zà-ú]{2,}(?:\s+(?:da|de|do|das|dos|e)?\s*[A-ZÀ-Ú][a-zà-ú]{2,}){0,3})\b/g,
  )) {
    if (match[1]) registrar(match[1]);
  }

  // 5. Tokens individuais relevantes que não sejam stopwords nem números soltos curtos
  const palavras = rawText
    .replace(/[^\p{L}\p{N}@._+-]+/gu, " ")
    .split(/\s+/)
    .map((p) => p.trim())
    .filter((p) => p.length >= 3);

  for (const palavra of palavras) {
    if (/^\d+$/.test(palavra) && palavra.length < 8) continue;
    registrar(palavra);
    if (candidatos.length >= 8) break;
  }

  return candidatos.slice(0, 8);
}

export interface ResolveEntitiesInput {
  organizationId: string;
  rawText: string;
  activeContext?: MaestroActiveContext | null;
  workingContext?: MaestroWorkingContext | null;
  blueprint?: TenantOperationalBlueprint;
  supabase?: SupabaseClient;
}

export async function resolveEntitiesForCommand(
  input: ResolveEntitiesInput,
): Promise<ResolvedEntities> {
  const admin = input.supabase ?? createAdminClient();
  const blueprint =
    input.blueprint ?? (await loadTenantOperationalBlueprint(input.organizationId, admin));
  const ctx = input.activeContext ?? {};
  const workingCtx = input.workingContext ?? null;

  const stageInfoMap = new Map<string, { stageName: string; pipelineName: string }>();
  for (const pip of blueprint.pipelines) {
    for (const st of pip.stages) {
      stageInfoMap.set(st.id, { stageName: st.name, pipelineName: pip.name });
    }
  }
  const pipelineNameMap = new Map<string, string>(blueprint.pipelines.map((p) => [p.id, p.name]));

  const extractedTerms = extractCandidateSearchTerms(input.rawText);

  // 1. Hidratação imediata do contexto ativo da tela aberta (lead, contato, conversa)
  const [activeLeadRes, activeContactRes, activeConvRes] = await Promise.all([
    ehUuidValido(ctx.leadId)
      ? admin
          .from("crm_leads")
          .select(
            "id, title, status, pipeline_id, stage_id, contact_id, value_cents, currency, owner_user_id",
          )
          .eq("organization_id", input.organizationId)
          .eq("id", ctx.leadId)
          .maybeSingle()
      : Promise.resolve({ data: null }),
    ehUuidValido(ctx.contactId)
      ? admin
          .from("contacts")
          .select("id, name, display_name, phone_number, email, tags")
          .eq("organization_id", input.organizationId)
          .eq("id", ctx.contactId)
          .eq("is_anonymized", false)
          .maybeSingle()
      : Promise.resolve({ data: null }),
    ehUuidValido(ctx.conversationId)
      ? admin
          .from("conversations")
          .select("id, contact_id, status, assigned_to_user_id")
          .eq("organization_id", input.organizationId)
          .eq("id", ctx.conversationId)
          .maybeSingle()
      : Promise.resolve({ data: null }),
  ]);

  let activeConversation: ResolvedConversationSnapshot | null = null;
  if (activeConvRes.data) {
    const c = activeConvRes.data as {
      id: string;
      contact_id: string | null;
      status: string | null;
      assigned_to_user_id: string | null;
    };
    activeConversation = {
      id: c.id,
      contactId: c.contact_id,
      status: c.status,
      assignedToUserId: c.assigned_to_user_id,
    };
  }

  let activeContact: ResolvedContactCandidate | null = null;
  if (activeContactRes.data) {
    const ct = activeContactRes.data as {
      id: string;
      name: string | null;
      display_name: string | null;
      phone_number: string | null;
      email: string | null;
      tags: string[] | null;
    };
    activeContact = {
      id: ct.id,
      name: ct.name,
      displayName: ct.display_name,
      phoneNumber: ct.phone_number,
      email: ct.email,
      tags: ct.tags ?? [],
      matchedBy: "active_context",
    };
  }

  // Se o contato não veio direto no activeContext, mas o negócio aberto ou a conversa ativa apontam para um contato, hidrata-o!
  const fallbackContactId =
    !activeContact && activeLeadRes.data
      ? ((activeLeadRes.data as { contact_id?: string | null }).contact_id ?? null)
      : !activeContact && activeConversation?.contactId
        ? activeConversation.contactId
        : null;

  if (!activeContact && ehUuidValido(fallbackContactId)) {
    const { data: linkedCt } = await admin
      .from("contacts")
      .select("id, name, display_name, phone_number, email, tags")
      .eq("organization_id", input.organizationId)
      .eq("id", fallbackContactId)
      .eq("is_anonymized", false)
      .maybeSingle();

    if (linkedCt) {
      const ct = linkedCt as {
        id: string;
        name: string | null;
        display_name: string | null;
        phone_number: string | null;
        email: string | null;
        tags: string[] | null;
      };
      activeContact = {
        id: ct.id,
        name: ct.name,
        displayName: ct.display_name,
        phoneNumber: ct.phone_number,
        email: ct.email,
        tags: ct.tags ?? [],
        matchedBy: "active_context",
      };
    }
  }

  let activeLead: ResolvedLeadCandidate | null = null;
  if (activeLeadRes.data) {
    const ld = activeLeadRes.data as {
      id: string;
      title: string;
      status: string;
      pipeline_id: string;
      stage_id: string;
      contact_id: string | null;
      value_cents: number | null;
      currency: string | null;
      owner_user_id: string | null;
    };
    const stInfo = stageInfoMap.get(ld.stage_id);
    activeLead = {
      id: ld.id,
      title: ld.title,
      status: ld.status,
      pipelineId: ld.pipeline_id,
      pipelineName: stInfo?.pipelineName ?? pipelineNameMap.get(ld.pipeline_id) ?? null,
      stageId: ld.stage_id,
      stageName: stInfo?.stageName ?? null,
      contactId: ld.contact_id,
      contactName:
        activeContact && activeContact.id === ld.contact_id
          ? (activeContact.displayName ?? activeContact.name)
          : null,
      valueCents: ld.value_cents,
      currency: ld.currency,
      ownerUserId: ld.owner_user_id,
      matchedBy: "active_context",
    };
  }

  // 1.5. Hidratação da memória contínua da sessão (`workingContext`) quando a tela aberta não fixou contexto explícito
  let sessionContacts: ResolvedContactCandidate[] = [];
  let sessionLeads: ResolvedLeadCandidate[] = [];

  if (workingCtx) {
    const idsContatosSessao: string[] = [];
    if (ehUuidValido(workingCtx.lastActiveContext?.contactId)) {
      idsContatosSessao.push(workingCtx.lastActiveContext.contactId.trim());
    }
    for (const ref of workingCtx.recentContacts ?? []) {
      if (ehUuidValido(ref.id) && !idsContatosSessao.includes(ref.id.trim())) {
        idsContatosSessao.push(ref.id.trim());
      }
      if (idsContatosSessao.length >= 5) break;
    }

    const idsLeadsSessao: string[] = [];
    if (ehUuidValido(workingCtx.lastActiveContext?.leadId)) {
      idsLeadsSessao.push(workingCtx.lastActiveContext.leadId.trim());
    }
    for (const ref of workingCtx.recentLeads ?? []) {
      if (ehUuidValido(ref.id) && !idsLeadsSessao.includes(ref.id.trim())) {
        idsLeadsSessao.push(ref.id.trim());
      }
      if (idsLeadsSessao.length >= 5) break;
    }

    const buscarContatosSessao = !ehUuidValido(ctx.contactId) && idsContatosSessao.length > 0;
    const buscarLeadsSessao = !ehUuidValido(ctx.leadId) && idsLeadsSessao.length > 0;

    if (buscarContatosSessao || buscarLeadsSessao) {
      const [memContatosRes, memLeadsRes] = await Promise.all([
        buscarContatosSessao
          ? admin
              .from("contacts")
              .select("id, name, display_name, phone_number, email, tags")
              .eq("organization_id", input.organizationId)
              .eq("is_anonymized", false)
              .in("id", idsContatosSessao)
          : Promise.resolve({ data: null }),
        buscarLeadsSessao
          ? admin
              .from("crm_leads")
              .select(
                "id, title, status, pipeline_id, stage_id, contact_id, value_cents, currency, owner_user_id",
              )
              .eq("organization_id", input.organizationId)
              .in("id", idsLeadsSessao)
          : Promise.resolve({ data: null }),
      ]);

      const mapaContatosMem = new Map<string, ResolvedContactCandidate>();
      for (const ct of (memContatosRes.data ?? []) as Array<{
        id: string;
        name: string | null;
        display_name: string | null;
        phone_number: string | null;
        email: string | null;
        tags: string[] | null;
      }>) {
        mapaContatosMem.set(ct.id, {
          id: ct.id,
          name: ct.name,
          displayName: ct.display_name,
          phoneNumber: ct.phone_number,
          email: ct.email,
          tags: ct.tags ?? [],
          matchedBy: "session_memory",
        });
      }
      sessionContacts = idsContatosSessao
        .map((id) => mapaContatosMem.get(id))
        .filter((item): item is ResolvedContactCandidate => item !== undefined);

      const mapaLeadsMem = new Map<string, ResolvedLeadCandidate>();
      for (const ld of (memLeadsRes.data ?? []) as Array<{
        id: string;
        title: string;
        status: string;
        pipeline_id: string;
        stage_id: string;
        contact_id: string | null;
        value_cents: number | null;
        currency: string | null;
        owner_user_id: string | null;
      }>) {
        const stInfo = stageInfoMap.get(ld.stage_id);
        const ctMem = ld.contact_id ? mapaContatosMem.get(ld.contact_id) : undefined;
        mapaLeadsMem.set(ld.id, {
          id: ld.id,
          title: ld.title,
          status: ld.status,
          pipelineId: ld.pipeline_id,
          pipelineName: stInfo?.pipelineName ?? pipelineNameMap.get(ld.pipeline_id) ?? null,
          stageId: ld.stage_id,
          stageName: stInfo?.stageName ?? null,
          contactId: ld.contact_id,
          contactName: ctMem ? (ctMem.displayName ?? ctMem.name) : null,
          valueCents: ld.value_cents,
          currency: ld.currency,
          ownerUserId: ld.owner_user_id,
          matchedBy: "session_memory",
        });
      }
      sessionLeads = idsLeadsSessao
        .map((id) => mapaLeadsMem.get(id))
        .filter((item): item is ResolvedLeadCandidate => item !== undefined);
    }

    if (!activeContact && sessionContacts.length > 0) {
      activeContact = sessionContacts[0] ?? null;
    }
    if (!activeLead && sessionLeads.length > 0) {
      activeLead = sessionLeads[0] ?? null;
    }
    if (!activeConversation && ehUuidValido(workingCtx.lastActiveContext?.conversationId)) {
      const { data: sessConv } = await admin
        .from("conversations")
        .select("id, contact_id, status, assigned_to_user_id")
        .eq("organization_id", input.organizationId)
        .eq("id", workingCtx.lastActiveContext.conversationId.trim())
        .maybeSingle();
      if (sessConv) {
        const c = sessConv as {
          id: string;
          contact_id: string | null;
          status: string | null;
          assigned_to_user_id: string | null;
        };
        activeConversation = {
          id: c.id,
          contactId: c.contact_id,
          status: c.status,
          assignedToUserId: c.assigned_to_user_id,
        };
      }
    }
  }

  // 2. Busca por termos candidatos em contatos e negócios abertos da organização
  const contactsMap = new Map<string, ResolvedContactCandidate>();
  if (activeContact) {
    contactsMap.set(activeContact.id, activeContact);
  }
  for (const sc of sessionContacts) {
    if (!contactsMap.has(sc.id)) {
      contactsMap.set(sc.id, sc);
    }
  }

  const ambiguousContacts: AmbiguousContactGroup[] = [];

  if (extractedTerms.length > 0) {
    const buscasContatos = await Promise.all(
      extractedTerms.slice(0, 5).map(async (termo) => {
        const filtro = `%${termo}%`;
        const { data } = await admin
          .from("contacts")
          .select("id, name, display_name, phone_number, email, tags")
          .eq("organization_id", input.organizationId)
          .eq("is_anonymized", false)
          .is("is_merged_into", null)
          .or(
            `name.ilike.${filtro},display_name.ilike.${filtro},phone_number.ilike.${filtro},email.ilike.${filtro}`,
          )
          .limit(8);

        const encontrados: ResolvedContactCandidate[] = (
          (data ?? []) as Array<{
            id: string;
            name: string | null;
            display_name: string | null;
            phone_number: string | null;
            email: string | null;
            tags: string[] | null;
          }>
        ).map((c) => ({
          id: c.id,
          name: c.name,
          displayName: c.display_name,
          phoneNumber: c.phone_number,
          email: c.email,
          tags: c.tags ?? [],
          matchedBy: "search",
        }));

        return { termo, encontrados };
      }),
    );

    for (const { termo, encontrados } of buscasContatos) {
      for (const c of encontrados) {
        if (!contactsMap.has(c.id)) {
          contactsMap.set(c.id, c);
        }
      }
      if (encontrados.length > 1) {
        ambiguousContacts.push({
          term: termo,
          candidates: encontrados,
        });
      }
    }
  }

  // 3. Busca negócios abertos ligados aos contatos resolvidos + busca por título do negócio
  const openLeadsMap = new Map<string, ResolvedLeadCandidate>();
  if (activeLead) {
    openLeadsMap.set(activeLead.id, activeLead);
  }
  for (const sl of sessionLeads) {
    if (!openLeadsMap.has(sl.id)) {
      openLeadsMap.set(sl.id, sl);
    }
  }

  const contactIdsResolvidos = [...contactsMap.keys()].slice(0, 15);
  const promessasLeads: Array<
    Promise<
      Array<{
        id: string;
        title: string;
        status: string;
        pipeline_id: string;
        stage_id: string;
        contact_id: string | null;
        value_cents: number | null;
        currency: string | null;
        owner_user_id: string | null;
        matchedBy: "contact_link" | "search";
      }>
    >
  > = [];

  if (contactIdsResolvidos.length > 0) {
    promessasLeads.push(
      Promise.resolve(
        admin
          .from("crm_leads")
          .select(
            "id, title, status, pipeline_id, stage_id, contact_id, value_cents, currency, owner_user_id",
          )
          .eq("organization_id", input.organizationId)
          .in("contact_id", contactIdsResolvidos)
          .order("updated_at", { ascending: false })
          .limit(20),
      ).then(({ data }) =>
        (
          (data ?? []) as Array<{
            id: string;
            title: string;
            status: string;
            pipeline_id: string;
            stage_id: string;
            contact_id: string | null;
            value_cents: number | null;
            currency: string | null;
            owner_user_id: string | null;
          }>
        )
          .sort((a, b) => (a.status === "open" ? 0 : 1) - (b.status === "open" ? 0 : 1))
          .map((l) => ({ ...l, matchedBy: "contact_link" as const })),
      ),
    );
  }

  for (const termo of extractedTerms.slice(0, 4)) {
    promessasLeads.push(
      Promise.resolve(
        admin
          .from("crm_leads")
          .select(
            "id, title, status, pipeline_id, stage_id, contact_id, value_cents, currency, owner_user_id",
          )
          .eq("organization_id", input.organizationId)
          .ilike("title", `%${termo}%`)
          .order("updated_at", { ascending: false })
          .limit(8),
      ).then(({ data }) =>
        (
          (data ?? []) as Array<{
            id: string;
            title: string;
            status: string;
            pipeline_id: string;
            stage_id: string;
            contact_id: string | null;
            value_cents: number | null;
            currency: string | null;
            owner_user_id: string | null;
          }>
        ).map((l) => ({ ...l, matchedBy: "search" as const })),
      ),
    );
  }

  const promessaLancamentos = Promise.resolve(
    admin
      .from("financial_entries")
      .select("id, type, status, description, amount_cents, due_date")
      .eq("organization_id", input.organizationId)
      .order("created_at", { ascending: false })
      .limit(15),
  )
    .then(({ data }) =>
      (
        (data ?? []) as Array<{
          id: string;
          type: string;
          status: string;
          description: string | null;
          amount_cents: number;
          due_date: string | null;
        }>
      ).map((fe) => ({
        id: fe.id,
        type: fe.type,
        status: fe.status,
        description: fe.description ?? "",
        amountCents: fe.amount_cents,
        dueDate: fe.due_date ?? null,
      })),
    )
    .catch(() => []);

  const [lotesDeLeads, lancamentosBrutos] = await Promise.all([
    Promise.all(promessasLeads),
    promessaLancamentos,
  ]);
  for (const lote of lotesDeLeads) {
    for (const ld of lote) {
      if (openLeadsMap.has(ld.id)) continue;
      const stInfo = stageInfoMap.get(ld.stage_id);
      const ct = ld.contact_id ? contactsMap.get(ld.contact_id) : undefined;
      openLeadsMap.set(ld.id, {
        id: ld.id,
        title: ld.title,
        status: ld.status,
        pipelineId: ld.pipeline_id,
        pipelineName: stInfo?.pipelineName ?? pipelineNameMap.get(ld.pipeline_id) ?? null,
        stageId: ld.stage_id,
        stageName: stInfo?.stageName ?? null,
        contactId: ld.contact_id,
        contactName: ct ? (ct.displayName ?? ct.name) : null,
        valueCents: ld.value_cents,
        currency: ld.currency,
        ownerUserId: ld.owner_user_id,
        matchedBy: ld.matchedBy,
      });
    }
  }

  // 4. Filtra funis, produtos e membros da equipe relevantes para o comando (mantendo o blueprint acessível)
  const textoNorm = normalizarParaComparacao(input.rawText);

  const pipelinesCorrespondentes = blueprint.pipelines
    .filter((p) => {
      if (ctx.pipelineId && p.id === ctx.pipelineId) return true;
      const pNorm = normalizarParaComparacao(p.name);
      if (pNorm && textoNorm.includes(pNorm)) return true;
      return p.stages.some((s) => {
        const sNorm = normalizarParaComparacao(s.name);
        return sNorm.length >= 3 && textoNorm.includes(sNorm);
      });
    })
    .map((p) => ({
      id: p.id,
      name: p.name,
      stages: p.stages.map((s) => ({ id: s.id, name: s.name })),
    }));

  const pipelinesFinais =
    pipelinesCorrespondentes.length > 0
      ? pipelinesCorrespondentes
      : blueprint.pipelines.slice(0, 6).map((p) => ({
          id: p.id,
          name: p.name,
          stages: p.stages.map((s) => ({ id: s.id, name: s.name })),
        }));

  const idsProdutosSessao = new Set(
    (workingCtx?.recentProducts ?? []).map((r) => r.id.trim()),
  );
  const productsCorrespondentes: BlueprintProduct[] = blueprint.topProducts.filter((prod) => {
    if (idsProdutosSessao.has(prod.id)) return true;
    const nNorm = normalizarParaComparacao(prod.nome);
    if (nNorm && textoNorm.includes(nNorm)) return true;
    return extractedTerms.some((t) => nNorm.includes(normalizarParaComparacao(t)));
  });

  const teamCorrespondentes: BlueprintTeamMember[] = blueprint.teamMembers.filter((mem) => {
    if (!mem.fullName) return false;
    const mNorm = normalizarParaComparacao(mem.fullName);
    if (mNorm && textoNorm.includes(mNorm)) return true;
    return extractedTerms.some((t) => mNorm.includes(normalizarParaComparacao(t)));
  });

  const idsFinSessao = new Set(
    (workingCtx?.recentFinancialEntries ?? [])
      .map((r) => r.id.trim())
      .filter((id) => ehUuidValido(id)),
  );
  const lancamentosFiltrados = lancamentosBrutos.filter((fe) => {
    if (idsFinSessao.has(fe.id)) return true;
    const dNorm = normalizarParaComparacao(fe.description);
    if (dNorm && dNorm.length >= 3 && textoNorm.includes(dNorm)) return true;
    return extractedTerms.some((t) => dNorm.includes(normalizarParaComparacao(t)));
  });

  const mapaFinFinal = new Map<
    string,
    {
      id: string;
      type: string;
      status: string;
      description: string;
      amountCents: number;
      dueDate: string | null;
    }
  >();
  for (const fe of lancamentosFiltrados.length > 0
    ? lancamentosFiltrados
    : lancamentosBrutos.slice(0, 10)) {
    mapaFinFinal.set(fe.id, fe);
  }
  for (const ref of workingCtx?.recentFinancialEntries ?? []) {
    if (ehUuidValido(ref.id) && !mapaFinFinal.has(ref.id.trim())) {
      mapaFinFinal.set(ref.id.trim(), {
        id: ref.id.trim(),
        type: "expense",
        status: "pending",
        description: ref.label,
        amountCents: 0,
        dueDate: null,
      });
    }
  }

  const idsSuppliersSessao = new Set(
    (workingCtx?.recentSuppliers ?? [])
      .map((r) => r.id.trim())
      .filter((id) => ehUuidValido(id)),
  );
  const blueprintSuppliers = blueprint.suppliers ?? [];
  const suppliersFiltrados = blueprintSuppliers.filter((sup) => {
    if (idsSuppliersSessao.has(sup.id)) return true;
    const lNorm = normalizarParaComparacao(sup.legalName);
    const tNorm = sup.tradeName ? normalizarParaComparacao(sup.tradeName) : "";
    const cNorm = sup.category ? normalizarParaComparacao(sup.category) : "";
    if (lNorm && textoNorm.includes(lNorm)) return true;
    if (tNorm && textoNorm.includes(tNorm)) return true;
    return extractedTerms.some((term) => {
      const termNorm = normalizarParaComparacao(term);
      return (
        lNorm.includes(termNorm) ||
        (tNorm.length > 0 && tNorm.includes(termNorm)) ||
        (cNorm.length > 0 && cNorm.includes(termNorm))
      );
    });
  });

  const mapaSuppliersFinal = new Map<
    string,
    { id: string; name: string; category: string | null }
  >();
  for (const sup of suppliersFiltrados.length > 0
    ? suppliersFiltrados
    : blueprintSuppliers.slice(0, 10)) {
    mapaSuppliersFinal.set(sup.id, {
      id: sup.id,
      name: sup.tradeName || sup.legalName,
      category: sup.category ?? null,
    });
  }
  for (const ref of workingCtx?.recentSuppliers ?? []) {
    if (ehUuidValido(ref.id) && !mapaSuppliersFinal.has(ref.id.trim())) {
      mapaSuppliersFinal.set(ref.id.trim(), {
        id: ref.id.trim(),
        name: ref.label,
        category: ref.extra ?? null,
      });
    }
  }

  const sessionPipelineId = ehUuidValido(workingCtx?.lastActiveContext?.pipelineId)
    ? workingCtx.lastActiveContext.pipelineId.trim()
    : ehUuidValido(workingCtx?.recentPipelines?.[0]?.id)
      ? workingCtx.recentPipelines[0].id.trim()
      : null;

  const activePipelineId = ehUuidValido(ctx.pipelineId)
    ? ctx.pipelineId
    : (activeLead?.pipelineId ?? sessionPipelineId);

  return {
    extractedTerms,
    activeContact,
    activeLead,
    activeConversation,
    activePipelineId,
    contacts: [...contactsMap.values()],
    ambiguousContacts,
    openLeads: [...openLeadsMap.values()],
    pipelines: pipelinesFinais,
    products:
      productsCorrespondentes.length > 0
        ? productsCorrespondentes
        : blueprint.topProducts.slice(0, 12),
    teamMembers:
      teamCorrespondentes.length > 0 ? teamCorrespondentes : blueprint.teamMembers.slice(0, 15),
    financialEntries: [...mapaFinFinal.values()].slice(0, 15),
    suppliers: [...mapaSuppliersFinal.values()].slice(0, 15),
  };
}

export const resolveMaestroEntities = resolveEntitiesForCommand;
export const resolveMissionEntities = resolveEntitiesForCommand;
