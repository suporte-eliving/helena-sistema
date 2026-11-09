/**
 * Blueprint operacional vivo da organização.
 *
 * Carrega em paralelo o DNA real de qualquer empresa ou nicho (funis, etapas,
 * vocabulário customizado, campos personalizados, tipos de compromisso, produtos,
 * equipe ativa, contas financeiras, memórias operacionais, módulos e capacidades),
 * além de gerar o glossário enxuto para transcrição de áudio sem erro de grafia.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { modulosLigados } from "@/lib/instalacao/modulos";
import { logger } from "@/lib/logger";
import { capacidadesDaOrganizacao } from "@/lib/organizacao/capacidades";
import { createAdminClient } from "@/lib/supabase/admin";
import { nomesDosAtendentesCom } from "@/lib/users/nome-do-atendente";

import type {
  BlueprintCustomField,
  BlueprintEventType,
  BlueprintFinancialAccount,
  BlueprintFinancialCategory,
  BlueprintOrgMemory,
  BlueprintPipeline,
  BlueprintProduct,
  BlueprintStage,
  BlueprintTeamMember,
  TenantOperationalBlueprint,
} from "./types";

function dataIsoNoFuso(agora: Date, timezone: string): string {
  try {
    const partes = new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone || "America/Sao_Paulo",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(agora);
    const ano = partes.find((p) => p.type === "year")?.value;
    const mes = partes.find((p) => p.type === "month")?.value;
    const dia = partes.find((p) => p.type === "day")?.value;
    if (ano && mes && dia) return `${ano}-${mes}-${dia}`;
  } catch {
    // Fuso inválido recai na data UTC sem derrubar o carregamento do blueprint.
  }
  return agora.toISOString().slice(0, 10);
}

function extrairCamposPersonalizados(settings: unknown): BlueprintCustomField[] {
  if (!settings || typeof settings !== "object") return [];
  const rawFields = (settings as { fields?: unknown }).fields;
  if (!Array.isArray(rawFields)) return [];

  const campos: BlueprintCustomField[] = [];
  for (const item of rawFields) {
    if (!item || typeof item !== "object") continue;
    const reg = item as Record<string, unknown>;
    const key = typeof reg.key === "string" ? reg.key.trim() : "";
    const label = typeof reg.label === "string" ? reg.label.trim() : key;
    if (!key) continue;
    const fieldType = typeof reg.type === "string" ? reg.type : "text";
    const required = Boolean(reg.required);
    campos.push({ key, label, fieldType, required });
  }
  return campos;
}

function objetoSeguro(valor: unknown): Record<string, unknown> {
  if (valor && typeof valor === "object" && !Array.isArray(valor)) {
    return valor as Record<string, unknown>;
  }
  return {};
}

function extrairEtiquetasCanonicas(settings: unknown): string[] {
  if (!settings || typeof settings !== "object") return [];
  const rawTags = (settings as { canonical_conversation_tags?: unknown })
    .canonical_conversation_tags;
  if (!Array.isArray(rawTags)) return [];
  return rawTags
    .filter((t): t is string => typeof t === "string" && t.trim().length > 0)
    .map((t) => t.trim());
}

export async function loadTenantOperationalBlueprint(
  organizationId: string,
  supabaseClient?: SupabaseClient,
): Promise<TenantOperationalBlueprint> {
  const admin = supabaseClient ?? createAdminClient();

  const [
    orgRes,
    pipelinesRes,
    stagesRes,
    eventTypesRes,
    productsRes,
    membersRes,
    accountsRes,
    accountPlansRes,
    memoriesRes,
    policyPointerRes,
    suppliersRes,
    aiAgentsRes,
    followupFlowsRes,
    paymentMethodsRes,
    attendantSectorsRes,
    channelSessionsRes,
    enabledModules,
    enabledCapabilities,
  ] = await Promise.all([
    admin
      .from("organizations")
      .select("id, display_name, legal_name, timezone, locale, currency, settings")
      .eq("id", organizationId)
      .maybeSingle(),
    admin
      .from("crm_pipelines")
      .select("id, name, slug, is_default, is_client_pipeline, vocabulary, settings, position")
      .eq("organization_id", organizationId)
      .eq("is_archived", false)
      .order("position", { ascending: true }),
    admin
      .from("crm_stages")
      .select("id, pipeline_id, name, slug, position, is_won, is_lost")
      .eq("organization_id", organizationId)
      .eq("is_archived", false)
      .order("position", { ascending: true }),
    admin
      .from("calendar_event_types")
      .select(
        "id, slug, name, category, duration_minutes, default_price_cents, default_owner_user_id",
      )
      .eq("organization_id", organizationId)
      .eq("is_active", true)
      .order("position", { ascending: true })
      .limit(30),
    admin
      .from("catalog_products")
      .select("id, nome, codigo, categoria, preco_cents, moeda, quantidade")
      .eq("organization_id", organizationId)
      .eq("ativo", true)
      .order("updated_at", { ascending: false })
      .limit(40),
    admin
      .from("user_organizations")
      .select("user_id, role, whatsapp_e164")
      .eq("organization_id", organizationId)
      .is("revoked_at", null)
      .limit(60),
    admin
      .from("financial_accounts")
      .select("id, name, kind, currency, opening_balance_cents")
      .eq("organization_id", organizationId)
      .eq("is_active", true)
      .order("created_at", { ascending: true })
      .limit(20),
    admin
      .from("account_plans")
      .select("id, code, name, direction, dre_group")
      .eq("organization_id", organizationId)
      .eq("is_active", true)
      .order("code", { ascending: true })
      .limit(50),
    admin
      .from("org_memory_entries")
      .select("id, title, body, source, valid_until")
      .eq("organization_id", organizationId)
      .eq("status", "active")
      .order("updated_at", { ascending: false })
      .limit(40),
    admin
      .from("org_memory_pointers")
      .select("version_id")
      .eq("organization_id", organizationId)
      .maybeSingle(),
    admin
      .from("erp_suppliers")
      .select("id, legal_name, trade_name, category")
      .eq("organization_id", organizationId)
      .eq("is_active", true)
      .order("updated_at", { ascending: false })
      .limit(30),
    admin
      .from("ai_agents")
      .select("id, name, is_default, is_active")
      .eq("organization_id", organizationId)
      .is("archived_at", null)
      .limit(40),
    admin
      .from("followup_flow_pointers")
      .select("id, name, status")
      .eq("organization_id", organizationId)
      .limit(25),
    admin
      .from("payment_methods")
      .select("id, name, account_id")
      .eq("organization_id", organizationId)
      .eq("is_active", true)
      .limit(25),
    admin
      .from("attendant_sectors")
      .select("id, name")
      .eq("organization_id", organizationId)
      .eq("is_active", true)
      .limit(25),
    admin
      .from("channel_sessions")
      .select("id, display_name, phone_number, status")
      .eq("organization_id", organizationId)
      .is("archived_at", null)
      .limit(20),
    modulosLigados(admin),
    capacidadesDaOrganizacao(admin, organizationId).catch((err: unknown) => {
      logger.warn("[maestro:blueprint] falha ao carregar capacidades da organização", {
        organization_id: organizationId,
        erro: err instanceof Error ? err.message : String(err),
      });
      return [];
    }),
  ]);

  const orgRow = (orgRes.data ?? null) as {
    id?: string;
    display_name?: string;
    legal_name?: string;
    timezone?: string;
    locale?: string;
    currency?: string;
    settings?: unknown;
  } | null;

  const tags = extrairEtiquetasCanonicas(orgRow?.settings);

  const timezone = orgRow?.timezone || "America/Sao_Paulo";
  const hojeNoFuso = dataIsoNoFuso(new Date(), timezone);

  const stagesByPipeline = new Map<string, BlueprintStage[]>();
  for (const st of (stagesRes.data ?? []) as Array<{
    id: string;
    pipeline_id: string;
    name: string;
    slug: string;
    position: number;
    is_won: boolean;
    is_lost: boolean;
  }>) {
    const bucket = stagesByPipeline.get(st.pipeline_id) ?? [];
    bucket.push({
      id: st.id,
      name: st.name,
      slug: st.slug,
      position: st.position,
      isWon: st.is_won,
      isLost: st.is_lost,
    });
    stagesByPipeline.set(st.pipeline_id, bucket);
  }

  const pipelines: BlueprintPipeline[] = (
    (pipelinesRes.data ?? []) as Array<{
      id: string;
      name: string;
      slug: string;
      is_default: boolean;
      is_client_pipeline: boolean;
      vocabulary: unknown;
      settings: unknown;
    }>
  ).map((p) => ({
    id: p.id,
    name: p.name,
    slug: p.slug,
    isDefault: p.is_default,
    isClientPipeline: p.is_client_pipeline,
    vocabulary: objetoSeguro(p.vocabulary),
    customFields: extrairCamposPersonalizados(p.settings),
    stages: stagesByPipeline.get(p.id) ?? [],
  }));

  const eventTypes: BlueprintEventType[] = (
    (eventTypesRes.data ?? []) as Array<{
      id: string;
      slug?: string | null;
      name: string;
      category: string;
      duration_minutes: number;
      default_price_cents: number | null;
      default_owner_user_id: string | null;
    }>
  ).map((et) => ({
    id: et.id,
    slug: et.slug ?? null,
    name: et.name,
    category: et.category,
    durationMinutes: et.duration_minutes,
    defaultPriceCents: et.default_price_cents,
    defaultOwnerUserId: et.default_owner_user_id,
  }));

  const topProducts: BlueprintProduct[] = (
    (productsRes.data ?? []) as Array<{
      id: string;
      nome: string;
      codigo: string | null;
      categoria: string | null;
      preco_cents: number;
      moeda: string;
      quantidade: number | null;
    }>
  ).map((prod) => ({
    id: prod.id,
    nome: prod.nome,
    codigo: prod.codigo,
    categoria: prod.categoria,
    precoCents: prod.preco_cents,
    moeda: prod.moeda,
    quantidade: prod.quantidade,
  }));

  const rawMembers = (membersRes.data ?? []) as Array<{
    user_id: string;
    role: string;
    whatsapp_e164: string | null;
  }>;

  const nomesMapa = await nomesDosAtendentesCom(
    admin,
    organizationId,
    rawMembers.map((m) => m.user_id),
  ).catch(() => new Map<string, string | null>());

  const teamMembers: BlueprintTeamMember[] = rawMembers.map((m) => ({
    userId: m.user_id,
    fullName: nomesMapa.get(m.user_id) ?? null,
    role: m.role,
    whatsappE164: m.whatsapp_e164,
  }));

  const financialAccounts: BlueprintFinancialAccount[] = (
    (accountsRes.data ?? []) as Array<{
      id: string;
      name: string;
      kind: string;
      currency: string;
      opening_balance_cents: number;
    }>
  ).map((acc) => ({
    id: acc.id,
    name: acc.name,
    kind: acc.kind,
    currency: acc.currency,
    openingBalanceCents: acc.opening_balance_cents,
  }));

  const financialCategories: BlueprintFinancialCategory[] = (
    (accountPlansRes.data ?? []) as Array<{
      id: string;
      code: string | null;
      name: string;
      direction?: string | null;
      dre_group: string | null;
    }>
  ).map((cat) => ({
    id: cat.id,
    code: cat.code ?? null,
    name: cat.name,
    direction: cat.direction ?? null,
    dreGroup: cat.dre_group ?? null,
  }));

  const orgMemories: BlueprintOrgMemory[] = (
    (memoriesRes.data ?? []) as Array<{
      id: string;
      title: string;
      body: string;
      source: string;
      valid_until: string | null;
    }>
  )
    .filter((mem) => mem.valid_until === null || mem.valid_until >= hojeNoFuso)
    .map((mem) => ({
      id: mem.id,
      title: mem.title,
      body: mem.body,
      source: mem.source,
      validUntil: mem.valid_until,
    }));

  let orgPolicyDocument: string | null = null;
  const currentVersionId = (
    policyPointerRes.data as { version_id?: string | null } | null
  )?.version_id;
  if (typeof currentVersionId === "string" && currentVersionId.length > 0) {
    const { data: versionData } = await admin
      .from("org_memory_versions")
      .select("content")
      .eq("organization_id", organizationId)
      .eq("id", currentVersionId)
      .maybeSingle();
    const rawContent = (versionData as { content?: string | null } | null)?.content;
    if (typeof rawContent === "string" && rawContent.trim().length > 0) {
      orgPolicyDocument = rawContent.trim();
    }
  }

  const suppliers = (
    (suppliersRes.data ?? []) as Array<{
      id: string;
      legal_name: string;
      trade_name: string | null;
      category: string | null;
    }>
  ).map((sup) => ({
    id: sup.id,
    legalName: sup.legal_name,
    tradeName: sup.trade_name ?? null,
    category: sup.category ?? null,
  }));

  const aiAgents = (
    (aiAgentsRes.data ?? []) as Array<{
      id: string;
      name: string;
      is_default: boolean;
      is_active: boolean;
    }>
  ).map((ag) => ({
    id: ag.id,
    name: ag.name,
    isDefault: Boolean(ag.is_default),
    isActive: Boolean(ag.is_active),
  }));

  const followupFlows = (
    (followupFlowsRes.data ?? []) as Array<{
      id: string;
      name: string;
      status: string;
    }>
  ).map((fl) => ({
    id: fl.id,
    name: fl.name,
    status: fl.status,
  }));

  const paymentMethods = (
    (paymentMethodsRes.data ?? []) as Array<{
      id: string;
      name: string;
      account_id: string | null;
    }>
  ).map((pm) => ({
    id: pm.id,
    name: pm.name,
    accountId: pm.account_id ?? null,
  }));

  const attendantSectors = (
    (attendantSectorsRes.data ?? []) as Array<{
      id: string;
      name: string;
    }>
  ).map((sec) => ({
    id: sec.id,
    name: sec.name,
  }));

  const channelSessions = (
    (channelSessionsRes.data ?? []) as Array<{
      id: string;
      display_name: string | null;
      phone_number: string | null;
      status: string;
    }>
  ).map((ch) => ({
    id: ch.id,
    displayName: ch.display_name ?? null,
    phoneNumber: ch.phone_number ?? null,
    status: ch.status,
  }));

  return {
    organizationId,
    organizationName: orgRow?.display_name || orgRow?.legal_name || "Organização",
    legalName: orgRow?.legal_name || orgRow?.display_name || "Organização",
    timezone,
    locale: orgRow?.locale || "pt-BR",
    currency: orgRow?.currency || "BRL",
    pipelines,
    eventTypes,
    topProducts,
    teamMembers,
    financialAccounts,
    financialCategories,
    orgMemories,
    orgPolicyDocument,
    suppliers,
    aiAgents,
    followupFlows,
    paymentMethods,
    attendantSectors,
    channelSessions,
    tags,
    enabledModules,
    enabledCapabilities,
  };
}

export const loadTenantBlueprint = loadTenantOperationalBlueprint;

/**
 * Monta um glossário compacto com nomes próprios reais da empresa (funis, etapas,
 * produtos, tipos de agenda e integrantes da equipe) para guiar o transcritor de
 * áudio e reduzir erros fonéticos em termos do negócio.
 */
export function buildOrgTranscriptionGlossary(blueprint: TenantOperationalBlueprint): string {
  const blocos: string[] = [];

  if (blueprint.organizationName) {
    blocos.push(`Empresa: ${blueprint.organizationName}`);
  }

  const nomesFunis = blueprint.pipelines.slice(0, 8).map((p) => p.name);
  if (nomesFunis.length > 0) {
    blocos.push(`Funis: ${nomesFunis.join(", ")}`);
  }

  const nomesEtapas = [
    ...new Set(blueprint.pipelines.flatMap((p) => p.stages.map((s) => s.name))),
  ].slice(0, 18);
  if (nomesEtapas.length > 0) {
    blocos.push(`Etapas: ${nomesEtapas.join(", ")}`);
  }

  const nomesProdutos = blueprint.topProducts.slice(0, 15).map((p) => p.nome);
  if (nomesProdutos.length > 0) {
    blocos.push(`Produtos e serviços: ${nomesProdutos.join(", ")}`);
  }

  const nomesAgenda = blueprint.eventTypes.slice(0, 10).map((e) => e.name);
  if (nomesAgenda.length > 0) {
    blocos.push(`Compromissos: ${nomesAgenda.join(", ")}`);
  }

  const nomesEquipe = blueprint.teamMembers
    .map((m) => m.fullName)
    .filter((n): n is string => Boolean(n && n.trim()))
    .slice(0, 15);
  if (nomesEquipe.length > 0) {
    blocos.push(`Equipe: ${nomesEquipe.join(", ")}`);
  }

  const nomesFornecedores = (blueprint.suppliers ?? [])
    .slice(0, 10)
    .map((s) => s.tradeName || s.legalName)
    .filter((n): n is string => Boolean(n && n.trim()));
  if (nomesFornecedores.length > 0) {
    blocos.push(`Fornecedores: ${nomesFornecedores.join(", ")}`);
  }

  const nomesAgentes = (blueprint.aiAgents ?? [])
    .slice(0, 10)
    .map((a) => a.name)
    .filter((n): n is string => Boolean(n && n.trim()));
  if (nomesAgentes.length > 0) {
    blocos.push(`Agentes IA: ${nomesAgentes.join(", ")}`);
  }

  const nomesSetores = (blueprint.attendantSectors ?? [])
    .slice(0, 10)
    .map((s) => s.name)
    .filter((n): n is string => Boolean(n && n.trim()));
  if (nomesSetores.length > 0) {
    blocos.push(`Setores: ${nomesSetores.join(", ")}`);
  }

  const nomesCadencias = (blueprint.followupFlows ?? [])
    .slice(0, 10)
    .map((f) => f.name)
    .filter((n): n is string => Boolean(n && n.trim()));
  if (nomesCadencias.length > 0) {
    blocos.push(`Cadências: ${nomesCadencias.join(", ")}`);
  }

  const glossario = blocos.join(". ");
  return glossario.length > 900 ? `${glossario.slice(0, 897).trimEnd()}...` : glossario;
}
