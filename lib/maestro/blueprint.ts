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
    memoriesRes,
    policyPointerRes,
    enabledCapabilities,
  ] = await Promise.all([
    admin
      .from("organizations")
      .select("id, display_name, legal_name, timezone, locale, currency")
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
      .select("id, name, category, duration_minutes, default_price_cents, default_owner_user_id")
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
  } | null;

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
      name: string;
      category: string;
      duration_minutes: number;
      default_price_cents: number | null;
      default_owner_user_id: string | null;
    }>
  ).map((et) => ({
    id: et.id,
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
    orgMemories,
    orgPolicyDocument,
    enabledModules: await modulosLigados(admin),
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

  const glossario = blocos.join(". ");
  return glossario.length > 900 ? `${glossario.slice(0, 897).trimEnd()}...` : glossario;
}
