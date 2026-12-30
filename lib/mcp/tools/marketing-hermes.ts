/**
 * Ferramentas MCP — Hermes / Maestro: Governança Editorial de Marketing, Redes Sociais e Métricas.
 *
 * Princípios inegociáveis deste módulo:
 * 1. Isolamento multi-tenant absoluto: toda leitura e escrita filtra `organization_id = ctx.organizationId`
 *    e valida grants de destino (`marketing_destination_grants`), conexões autorizadas e ativos da empresa.
 * 2. Zero segredos expostos: nenhuma query seleciona ou retorna chaves, tokens, `credential_encrypted`
 *    ou impressões digitais de credenciais.
 * 3. Governança humana obrigatória: `crm_marketing_agendar_postagem_aprovada` recusa qualquer postagem
 *    cuja revisão atual não esteja explicitamente aprovada (`status === "approved"` e `approved_revision === revision`).
 * 4. Governança de custos: os handlers não chamam LLM. Nome, descrição, esquema e retorno
 *    ainda compõem o contexto do agente; seu peso é medido pela cerca de ferramentas.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { impedimentoDaMarca } from "@/lib/channels/marketing/aprovacao-da-marca";
import { env } from "@/lib/env";

import { audit } from "@/lib/audit";
import { roleAtLeast, type Role } from "@/lib/auth/types";
import {
  CONNECTION_STATE_LABELS_PT,
  MARKETING_CAPABILITY_MATRIX,
  MARKETING_PROVIDER_CATALOG,
  MARKETING_PROVIDERS,
  findCapabilityEntry,
  getNetworkLabel,
  getProviderTitle,
  isSafePublicHttpsMediaUrl,
  isValidIanaTimeZone,
  localDateTimeToUtcIso,
  marketingPostPayloadSchema,
  mediaReferenceSchema,
  targetOverrideSchema,
  utcIsoToLocalDateTime,
  type CapabilityMatrixEntry,
  type ConnectionLifecycleState,
  type MarketingContentFormat,
  type MarketingMediaReference,
  type MarketingProviderId,
  type PostTargetOverride,
  type PostTargetSelection,
} from "@/lib/channels/marketing/contracts";
import { validarFotosInstagram } from "@/lib/channels/marketing/validar-fotos-instagram";
import { draftSchema } from "@/lib/channels/marketing/workflow-model";
import { listMarketingDriveWorkspace, readDriveAsset } from "@/lib/marketing/drive";
import { DRIVE_ONLY_MESSAGE, isMarketingDriveMode, validateDriveMediaReferences } from "@/lib/marketing/drive-mode";
import type { McpContext, McpToolDefinition } from "@/lib/mcp/types";

export { MARKETING_HERMES_TOOL_IDS } from "@/lib/maestro/specialists";

function atorDoContexto(ctx: McpContext): {
  actorUserId: string | null;
  actorApiTokenId: string | undefined;
} {
  return {
    actorUserId: ctx.actor.type === "user" ? ctx.actor.id : null,
    actorApiTokenId:
      (ctx.apiTokenId || (ctx.actor.type === "api_token" ? ctx.actor.id : undefined)) || undefined,
  };
}

function truncarTextoEnxuto(valor: unknown, maxChars: number): string | null {
  if (typeof valor !== "string") return null;
  const limpo = valor.trim();
  if (!limpo) return null;
  return limpo.length <= maxChars ? limpo : `${limpo.slice(0, maxChars - 1)}…`;
}

function normalizarListaStrings(valor: unknown, maxItens = 30, maxCharsItem = 120): string[] {
  if (!Array.isArray(valor)) return [];
  const resultado: string[] = [];
  const vistos = new Set<string>();
  for (const item of valor) {
    if (typeof item !== "string") continue;
    const limpo = item.trim();
    if (!limpo) continue;
    const cortado = limpo.slice(0, maxCharsItem);
    const chave = cortado.toLowerCase();
    if (vistos.has(chave)) continue;
    vistos.add(chave);
    resultado.push(cortado);
    if (resultado.length >= maxItens) break;
  }
  return resultado;
}

function normalizarParaComparacao(texto: string): string {
  return texto
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function escaparRegex(valor: string): string {
  return valor.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function detectarTermosProibidosDaMarca(
  textos: ReadonlyArray<string | null | undefined>,
  termosProibidos: ReadonlyArray<string>,
): string[] {
  if (termosProibidos.length === 0) return [];
  const corpusNormalizado = textos
    .filter((t): t is string => typeof t === "string" && t.trim().length > 0)
    .map((t) => normalizarParaComparacao(t))
    .join("\n");

  if (!corpusNormalizado) return [];

  const encontrados: string[] = [];
  for (const termoBruto of termosProibidos) {
    const termo = termoBruto.trim();
    if (!termo) continue;
    const norm = normalizarParaComparacao(termo);
    if (!norm) continue;
    const temApenasLetrasNumeros = /^[a-z0-9_]+$/.test(norm);
    const regex = temApenasLetrasNumeros
      ? new RegExp(`(?:^|[^a-z0-9_])${escaparRegex(norm)}(?:$|[^a-z0-9_])`, "i")
      : new RegExp(escaparRegex(norm), "i");
    if (regex.test(corpusNormalizado)) {
      encontrados.push(termo);
    }
  }
  return encontrados;
}

function gerarSlugCampanha(nome: string): string {
  const base = normalizarParaComparacao(nome)
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  const sufixo = randomUUID().replace(/-/g, "").slice(0, 6);
  return `${base || "campanha"}-${sufixo}`;
}

interface BrandRowResumida {
  id: string;
  organization_id: string;
  name: string;
  slug: string;
  description: string | null;
  tone_of_voice: string | null;
  editorial_pillars: unknown;
  default_ctas: unknown;
  default_links: unknown;
  utm_defaults: unknown;
  forbidden_terms: unknown;
  require_approval: boolean | null;
  approval_roles: unknown;
  is_default: boolean | null;
}

interface DossieRowResumida {
  purpose?: string | null;
  positioning?: string | null;
  brand_promise?: string | null;
  target_audience?: string | null;
  archetype?: string | null;
  tone_of_voice?: string | null;
  recommended_vocabulary?: unknown;
  forbidden_words?: unknown;
  key_differentials?: unknown;
  flagship_offer?: string | null;
  default_cta?: string | null;
  approved_at?: string | null;
}

interface ContextoMarcaResolvido {
  consultaFalhou?: boolean;
  brandNotFound: boolean;
  effectiveBrand: BrandRowResumida | null;
  brands: BrandRowResumida[];
  dossier: DossieRowResumida | null;
  requireApproval: boolean;
  approvalRoles: string[];
  forbiddenTerms: string[];
  editorialPillars: string[];
  defaultCtas: string[];
  utmDefaults: {
    utm_source?: string;
    utm_medium?: string;
    utm_campaign_prefix?: string;
  };
}

async function carregarContextoMarcaDaEmpresa(
  supabase: McpContext["supabase"],
  organizationId: string,
  brandId?: string | null,
): Promise<ContextoMarcaResolvido> {
  const [dossieRes, brandsRes] = await Promise.all([
    supabase
      .from("organization_brand_identities")
      .select(
        "purpose, positioning, brand_promise, target_audience, archetype, tone_of_voice, recommended_vocabulary, forbidden_words, key_differentials, flagship_offer, default_cta, approved_at",
      )
      .eq("organization_id", organizationId)
      .maybeSingle(),
    supabase
      .from("marketing_brands")
      .select(
        "id, organization_id, name, slug, description, tone_of_voice, editorial_pillars, default_ctas, default_links, utm_defaults, forbidden_terms, require_approval, approval_roles, is_default",
      )
      .eq("organization_id", organizationId)
      .order("is_default", { ascending: false })
      .order("created_at", { ascending: true })
      .limit(20),
  ]);

  const brands = ((brandsRes.data ?? []) as BrandRowResumida[]).filter(
    (b) => b.organization_id === organizationId,
  );
  const dossier = (dossieRes.data as DossieRowResumida | null) ?? null;

  let effectiveBrand: BrandRowResumida | null = null;
  if (brandId) {
    effectiveBrand = brands.find((b) => b.id === brandId) ?? null;
    if (!effectiveBrand) {
      return {
        brandNotFound: true,
        effectiveBrand: null,
        brands,
        dossier,
        requireApproval: true,
        approvalRoles: ["manager", "admin"],
        forbiddenTerms: normalizarListaStrings(dossier?.forbidden_words, 60, 120),
        editorialPillars: [],
        defaultCtas: dossier?.default_cta ? [dossier.default_cta] : [],
        utmDefaults: {},
      };
    }
  } else {
    effectiveBrand = brands.find((b) => Boolean(b.is_default)) ?? brands[0] ?? null;
  }

  const requireApproval = effectiveBrand ? effectiveBrand.require_approval !== false : true;
  const approvalRolesRaw = normalizarListaStrings(effectiveBrand?.approval_roles, 10, 40);
  const approvalRoles = approvalRolesRaw.length > 0 ? approvalRolesRaw : ["manager", "admin"];

  const termosMarca = normalizarListaStrings(effectiveBrand?.forbidden_terms, 80, 120);
  const termosDossie = normalizarListaStrings(dossier?.forbidden_words, 80, 120);
  const forbiddenTerms = normalizarListaStrings([...termosMarca, ...termosDossie], 120, 120);

  const editorialPillars = normalizarListaStrings(effectiveBrand?.editorial_pillars, 20, 140);
  const ctasMarca = normalizarListaStrings(effectiveBrand?.default_ctas, 15, 180);
  const defaultCtas =
    ctasMarca.length > 0
      ? ctasMarca
      : dossier?.default_cta?.trim()
        ? [dossier.default_cta.trim().slice(0, 180)]
        : [];

  const utmObj =
    effectiveBrand?.utm_defaults &&
    typeof effectiveBrand.utm_defaults === "object" &&
    !Array.isArray(effectiveBrand.utm_defaults)
      ? (effectiveBrand.utm_defaults as Record<string, unknown>)
      : {};

  const utmDefaults: ContextoMarcaResolvido["utmDefaults"] = {
    ...(typeof utmObj.utm_source === "string" && utmObj.utm_source.trim()
      ? { utm_source: utmObj.utm_source.trim().slice(0, 80) }
      : {}),
    ...(typeof utmObj.utm_medium === "string" && utmObj.utm_medium.trim()
      ? { utm_medium: utmObj.utm_medium.trim().slice(0, 80) }
      : {}),
    ...(typeof utmObj.utm_campaign_prefix === "string" && utmObj.utm_campaign_prefix.trim()
      ? { utm_campaign_prefix: utmObj.utm_campaign_prefix.trim().slice(0, 80) }
      : {}),
  };

  return {
    brandNotFound: false,
    consultaFalhou: Boolean(dossieRes.error || brandsRes.error),
    effectiveBrand,
    brands,
    dossier,
    requireApproval,
    approvalRoles,
    forbiddenTerms,
    editorialPillars,
    defaultCtas,
    utmDefaults,
  };
}

export interface DestinoSocialAutorizadoEnxuto {
  grant_id: string;
  connection_id: string;
  destination_id: string;
  brand_id: string | null;
  provider: MarketingProviderId;
  provider_title: string;
  provider_role: string;
  network: string;
  network_label: string;
  account_type: string;
  display_name: string;
  handle: string | null;
  canonical_identity_key: string | null;
  is_preferred_provider: boolean;
  native_target_override: string | null;
  health_status: string;
  connection_state: ConnectionLifecycleState;
  connection_state_label: string;
  missing_scopes: string[];
  capabilities: CapabilityMatrixEntry | null;
}

interface GrantRowSegura {
  id: string;
  organization_id: string;
  connection_id: string;
  destination_uuid: string | null;
  remote_destination_id: string;
  brand_id: string | null;
  enabled: boolean;
  is_preferred_provider: boolean;
  min_role: Role;
  allowed_user_ids: string[] | null;
  native_target_override: string | null;
}

interface RemoteDestRowSegura {
  id: string;
  connection_id: string;
  provider: string;
  remote_destination_id: string;
  network: string;
  account_type: string;
  display_name: string;
  handle: string | null;
  canonical_identity_key: string | null;
  remote_status: string;
  health_status: string;
  missing_scopes: string[] | null;
}

interface ConnectionRowSegura {
  id: string;
  provider: string;
  label: string;
  connection_state: ConnectionLifecycleState;
  scope_mode: "all" | "selected";
  allowed_organization_ids: string[] | null;
  enabled: boolean;
}

function ehProvedorValido(valor: string): valor is MarketingProviderId {
  return (MARKETING_PROVIDERS as readonly string[]).includes(valor);
}

function papelDoProvedor(provider: MarketingProviderId): string {
  const desc = MARKETING_PROVIDER_CATALOG.find((item) => item.id === provider);
  return desc?.roleLabel ?? "Conector social";
}

export async function carregarDestinosSociaisAutorizadosDaOrg(params: {
  supabase: McpContext["supabase"];
  organizationId: string;
  role: Role;
  actorUserId: string | null;
  brandId?: string | null;
}): Promise<DestinoSocialAutorizadoEnxuto[]> {
  const { supabase, organizationId, role, actorUserId, brandId } = params;

  const { data: grantsRaw, error: grantError } = await supabase
    .from("marketing_destination_grants")
    .select(
      "id, organization_id, connection_id, destination_uuid, remote_destination_id, brand_id, enabled, is_preferred_provider, min_role, allowed_user_ids, native_target_override",
    )
    .eq("organization_id", organizationId)
    .eq("enabled", true);

  if (grantError) throw new Error("Não foi possível confirmar as permissões de Marketing.");
  const grants = ((grantsRaw ?? []) as GrantRowSegura[]).filter(
    (g) => g.organization_id === organizationId && g.enabled,
  );
  if (grants.length === 0) return [];

  const connectionIds = [...new Set(grants.map((g) => g.connection_id))];
  const [connsRes, destsRes] = await Promise.all([
    // NUNCA selecionar `credential_encrypted` nem `credential_fingerprint`
    supabase
      .from("marketing_provider_connections")
      .select("id, provider, label, connection_state, scope_mode, allowed_organization_ids, enabled")
      .in("id", connectionIds),
    supabase
      .from("marketing_remote_destinations")
      .select(
        "id, connection_id, provider, remote_destination_id, network, account_type, display_name, handle, canonical_identity_key, remote_status, health_status, missing_scopes",
      )
      .in("connection_id", connectionIds),
  ]);

  if (connsRes.error || destsRes.error) throw new Error("Não foi possível conferir os destinos sociais.");
  const connMap = new Map<string, ConnectionRowSegura>();
  for (const c of (connsRes.data ?? []) as ConnectionRowSegura[]) {
    connMap.set(c.id, c);
  }

  const destByUuid = new Map<string, RemoteDestRowSegura>();
  const destByPair = new Map<string, RemoteDestRowSegura>();
  for (const d of (destsRes.data ?? []) as RemoteDestRowSegura[]) {
    destByUuid.set(d.id, d);
    destByPair.set(`${d.connection_id}:${d.remote_destination_id}`, d);
  }

  const resultado: DestinoSocialAutorizadoEnxuto[] = [];
  for (const grant of grants) {
    if (brandId && grant.brand_id && grant.brand_id !== brandId) continue;
    if (!roleAtLeast(role, grant.min_role ?? "manager")) continue;
    if (
      Array.isArray(grant.allowed_user_ids) &&
      grant.allowed_user_ids.length > 0 &&
      (!actorUserId || !grant.allowed_user_ids.includes(actorUserId))
    ) {
      continue;
    }

    const conn = connMap.get(grant.connection_id);
    if (!conn || !conn.enabled) continue;
    if (conn.connection_state === "disabled" || conn.connection_state === "invalid") continue;
    if (conn.scope_mode !== "all") {
      const permitidas = Array.isArray(conn.allowed_organization_ids)
        ? conn.allowed_organization_ids
        : [];
      if (!permitidas.includes(organizationId)) continue;
    }

    const remoteDest =
      grant.destination_uuid ? destByUuid.get(grant.destination_uuid) :
      destByPair.get(`${grant.connection_id}:${grant.remote_destination_id}`);
    if (!remoteDest || remoteDest.connection_id !== grant.connection_id ||
        remoteDest.remote_destination_id !== grant.remote_destination_id ||
        remoteDest.provider !== conn.provider || remoteDest.remote_status !== "ACTIVE") continue;
    if (!ehProvedorValido(remoteDest.provider)) continue;

    const capabilities = findCapabilityEntry(
      remoteDest.provider,
      remoteDest.network,
      remoteDest.account_type,
    );

    resultado.push({
      grant_id: grant.id,
      connection_id: grant.connection_id,
      destination_id: remoteDest.remote_destination_id,
      brand_id: grant.brand_id,
      provider: remoteDest.provider,
      provider_title: getProviderTitle(remoteDest.provider),
      provider_role: papelDoProvedor(remoteDest.provider),
      network: remoteDest.network,
      network_label: getNetworkLabel(remoteDest.network),
      account_type: remoteDest.account_type || "account",
      display_name: remoteDest.display_name,
      handle: remoteDest.handle ?? null,
      canonical_identity_key: remoteDest.canonical_identity_key ?? null,
      is_preferred_provider: Boolean(grant.is_preferred_provider),
      native_target_override: grant.native_target_override ?? null,
      health_status: remoteDest.health_status || "unknown",
      connection_state: conn.connection_state,
      connection_state_label:
        CONNECTION_STATE_LABELS_PT[conn.connection_state] ?? conn.connection_state,
      missing_scopes: Array.isArray(remoteDest.missing_scopes) ? remoteDest.missing_scopes : [],
      capabilities,
    });
  }

  resultado.sort((a, b) => {
    if (a.is_preferred_provider !== b.is_preferred_provider) {
      return a.is_preferred_provider ? -1 : 1;
    }
    return a.network_label.localeCompare(b.network_label, "pt-BR");
  });

  return resultado;
}

function inferirFormatoConteudo(
  target: PostTargetSelection,
  midias: ReadonlyArray<MarketingMediaReference>,
  textoEfetivo: string,
  linkUrl?: string,
): MarketingContentFormat {
  if (target.content_type === "story") return "story";
  if (target.content_type === "reel" || target.content_type === "short") return "reel_short";
  if (target.content_type === "document") return "document_pdf";

  if (midias.length === 0) {
    if (linkUrl || /https?:\/\/\S+/i.test(textoEfetivo)) {
      return "link";
    }
    return "text";
  }

  if (midias.some((m) => m.type === "document")) return "document_pdf";
  if (midias.length > 1) return "carousel";
  const unica = midias[0];
  if (unica?.type === "video") return "video";
  return "single_image";
}

export function validarConteudoContraMatrizDeCapacidades(params: {
  title: string;
  content: string;
  mediaItems: ReadonlyArray<MarketingMediaReference>;
  targets: ReadonlyArray<PostTargetSelection>;
  targetOverrides: Readonly<Record<string, PostTargetOverride>>;
}): string[] {
  const { title, content, mediaItems, targets, targetOverrides } = params;
  const erros: string[] = [];

  for (const target of targets) {
    const chave = `${target.connection_id}:${target.destination_id}`;
    const override = targetOverrides[chave];
    const cap = findCapabilityEntry(target.provider, target.platform, target.account_type);
    const rotuloRede = getNetworkLabel(target.platform);

    if (!cap) {
      erros.push(
        `Combinação de conector (${getProviderTitle(target.provider)}) e rede (${rotuloRede}) não está homologada na matriz de capacidades.`,
      );
      continue;
    }

    const textoEfetivo = override?.custom_content ?? content;
    const tituloEfetivo = (override?.custom_title ?? title).trim();
    const midiasEfetivas = override?.media_items ?? mediaItems;

    if (textoEfetivo.length > cap.maxTextChars) {
      erros.push(
        `${rotuloRede} aceita no máximo ${cap.maxTextChars} caracteres (atual: ${textoEfetivo.length}). Use target_overrides para encurtar o texto desta rede.`,
      );
    }

    if (cap.requiresMedia && midiasEfetivas.length === 0) {
      erros.push(`${rotuloRede} exige ao menos uma imagem ou vídeo.`);
    }

    if (cap.requiresVideo && !midiasEfetivas.some((m) => m.type === "video")) {
      erros.push(`${rotuloRede} exige um arquivo de vídeo.`);
    }

    if (midiasEfetivas.length > cap.maxMediaItems) {
      erros.push(
        `${rotuloRede} (${cap.providerTitle}) aceita no máximo ${cap.maxMediaItems} item(ns) de mídia (atual: ${midiasEfetivas.length}).`,
      );
    }

    if (cap.requiresTitle && !tituloEfetivo) {
      erros.push(`${rotuloRede} exige título preenchido.`);
    }

    if (cap.requiresExplicitTargetChat && !target.native_target?.trim()) {
      erros.push(
        `${rotuloRede} exige o identificador explícito do canal ou grupo de destino (native_target).`,
      );
    }

    const formato = inferirFormatoConteudo(target, midiasEfetivas, textoEfetivo, override?.link_url);
    if (!cap.supportedFormats.includes(formato)) {
      if (formato === "link" && cap.supportedFormats.includes("text")) {
        // Redes de texto puro aceitam URL no corpo quando suportam `text`
      } else if (formato === "reel_short" && cap.supportedFormats.includes("video")) {
        // Redes de vídeo aceitam corte vertical como vídeo padrão
      } else {
        erros.push(
          `${rotuloRede} (${cap.providerTitle}) não suporta o formato '${formato}'. Formatos aceitos: ${cap.supportedFormats.join(", ")}.`,
        );
      }
    }
  }

  return erros;
}

function validarStoragePathDaEmpresa(
  storagePath: string | undefined,
  organizationId: string,
): boolean {
  if (!storagePath) return true;
  const limpo = storagePath.trim();
  if (!limpo || limpo.includes("..") || limpo.startsWith("/")) return false;
  return limpo.startsWith(`${organizationId}/`);
}

// ─── 1. crm_marketing_contexto_marca_e_contas (READ) ─────────────────────────

const contextoMarcaEContasShape = {
  brand_id: z
    .string()
    .uuid()
    .optional()
    .describe("ID opcional de uma marca específica da empresa em marketing_brands."),
  include_capability_details: z
    .boolean()
    .default(true)
    .describe(
      "Se verdadeiro, inclui os limites técnicos de caracteres, mídia e formatos suportados por cada destino autorizado.",
    ),
};

export const crmMarketingContextoMarcaEContas: McpToolDefinition<
  typeof contextoMarcaEContasShape
> = {
  name: "crm_marketing_contexto_marca_e_contas",
  description:
    "Consulta marca, aprovação humana, vídeos aprovados do Drive e destinos autorizados com limites.",
  inputSchema: contextoMarcaEContasShape,
  category: "read",
  requiresRole: "manager",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    const { actorUserId } = atorDoContexto(ctx);

    const [orgRes, marcaCtx, destinos, drive] = await Promise.all([
      ctx.supabase
        .from("organizations")
        .select("id, name, timezone")
        .eq("id", ctx.organizationId)
        .maybeSingle(),
      carregarContextoMarcaDaEmpresa(ctx.supabase, ctx.organizationId, input.brand_id),
      carregarDestinosSociaisAutorizadosDaOrg({
        supabase: ctx.supabase,
        organizationId: ctx.organizationId,
        role: ctx.role,
        actorUserId,
        brandId: input.brand_id,
      }),
      listMarketingDriveWorkspace(ctx.supabase, ctx.organizationId, { approvedOnly: true, limit: 10 }).catch(() => null),
    ]);

    if (marcaCtx.brandNotFound) {
      return {
        ok: false,
        error: "Marca editorial informada não pertence a esta empresa ou não existe.",
      };
    }

    const orgRow = (orgRes.data ?? null) as {
      id?: string;
      name?: string;
      timezone?: string | null;
    } | null;
    const timezone =
      orgRow?.timezone && isValidIanaTimeZone(orgRow.timezone)
        ? orgRow.timezone
        : "America/Sao_Paulo";

    const dossieCompacto = marcaCtx.dossier
      ? {
          purpose: truncarTextoEnxuto(marcaCtx.dossier.purpose, 240),
          positioning: truncarTextoEnxuto(marcaCtx.dossier.positioning, 240),
          brand_promise: truncarTextoEnxuto(marcaCtx.dossier.brand_promise, 200),
          target_audience: truncarTextoEnxuto(marcaCtx.dossier.target_audience, 240),
          archetype: truncarTextoEnxuto(marcaCtx.dossier.archetype, 100),
          tone_of_voice: truncarTextoEnxuto(marcaCtx.dossier.tone_of_voice, 200),
          recommended_vocabulary: normalizarListaStrings(
            marcaCtx.dossier.recommended_vocabulary,
            20,
            60,
          ),
          key_differentials: normalizarListaStrings(marcaCtx.dossier.key_differentials, 10, 120),
          flagship_offer: truncarTextoEnxuto(marcaCtx.dossier.flagship_offer, 180),
          default_cta: truncarTextoEnxuto(marcaCtx.dossier.default_cta, 140),
          approved: Boolean(marcaCtx.dossier.approved_at),
        }
      : null;

    return {
      ok: true,
      organization: {
        id: ctx.organizationId,
        name: orgRow?.name ?? null,
        timezone,
      },
      brand_dossier: dossieCompacto,
      brands: marcaCtx.brands.map((b) => ({
        id: b.id,
        name: b.name,
        slug: b.slug,
        is_default: Boolean(b.is_default),
        require_approval: b.require_approval !== false,
        tone_of_voice: truncarTextoEnxuto(b.tone_of_voice, 180),
      })),
      effective_governance: {
        brand_id: marcaCtx.effectiveBrand?.id ?? null,
        brand_name: marcaCtx.effectiveBrand?.name ?? null,
        require_approval: marcaCtx.requireApproval,
        approval_roles: marcaCtx.approvalRoles,
        editorial_pillars: marcaCtx.editorialPillars,
        forbidden_terms: marcaCtx.forbiddenTerms,
        default_ctas: marcaCtx.defaultCtas,
        utm_defaults: marcaCtx.utmDefaults,
      },
      ...(drive?.settings ? {
        approved_drive_assets: drive.files.map(({ id, name }) => ({ id, name: name.slice(0, 160) })),
        more_drive_assets: Boolean(drive.nextCursor),
      } : {}),
      authorized_destinations: destinos.map((d) => ({
        grant_id: d.grant_id,
        connection_id: d.connection_id,
        destination_id: d.destination_id,
        target_key: `${d.connection_id}:${d.destination_id}`,
        brand_id: d.brand_id,
        provider_role: d.provider_role,
        network: d.network,
        network_label: d.network_label,
        account_type: d.account_type,
        display_name: d.display_name,
        handle: d.handle,
        canonical_identity_key: d.canonical_identity_key,
        is_preferred_provider: d.is_preferred_provider,
        native_target_override: d.native_target_override,
        health_status: d.health_status,
        connection_state: d.connection_state,
        connection_state_label: d.connection_state_label,
        missing_scopes: d.missing_scopes,
        ...(input.include_capability_details && d.capabilities
          ? {
              capabilities: {
                supported_formats: d.capabilities.supportedFormats,
                max_text_chars: d.capabilities.maxTextChars,
                max_media_items: d.capabilities.maxMediaItems,
                requires_media: d.capabilities.requiresMedia,
                requires_video: d.capabilities.requiresVideo,
                requires_title: d.capabilities.requiresTitle,
                requires_explicit_target_chat: d.capabilities.requiresExplicitTargetChat,
              },
            }
          : {}),
      })),
    };
  },
};

// ─── 2. crm_marketing_planejar_campanha (WRITE) ──────────────────────────────

const planejarCampanhaShape = {
  campaign_id: z
    .string()
    .uuid()
    .optional()
    .describe("ID de uma campanha existente em marketing_campaigns para atualizar."),
  template_id: z
    .string()
    .uuid()
    .optional()
    .describe(
      "ID opcional de um modelo de campanha (is_template=true) desta empresa para herdar objetivo, briefing, canais e UTMs.",
    ),
  brand_id: z
    .string()
    .uuid()
    .nullable()
    .optional()
    .describe("ID opcional da marca editorial da empresa em marketing_brands."),
  name: z
    .string()
    .trim()
    .min(2)
    .max(160)
    .optional()
    .describe("Nome da campanha editorial (obrigatório ao criar nova campanha sem modelo)."),
  objective: z
    .enum([
      "awareness",
      "engagement",
      "traffic",
      "leads",
      "sales",
      "retention",
      "institutional",
    ])
    .optional()
    .describe("Objetivo estratégico da campanha."),
  status: z
    .enum(["planning", "active", "paused", "completed", "archived", "template"])
    .optional()
    .describe("Status operacional da campanha."),
  is_template: z
    .boolean()
    .optional()
    .describe("Se verdadeiro, salva como modelo reutilizável de campanha na empresa."),
  briefing: z
    .string()
    .trim()
    .max(4000)
    .optional()
    .describe("Briefing estratégico, ângulo criativo e entregáveis planejados."),
  target_audience: z
    .string()
    .trim()
    .max(1000)
    .optional()
    .describe("Público-alvo principal da campanha."),
  channels: z
    .array(z.string().trim().min(1).max(40))
    .max(15)
    .optional()
    .describe("Redes ou canais previstos (ex.: ['instagram', 'linkedin', 'youtube'])."),
  tags: z
    .array(z.string().trim().min(1).max(60))
    .max(20)
    .optional()
    .describe("Marcadores organizacionais da campanha."),
  utm_campaign: z.string().trim().max(120).optional().describe("Parâmetro utm_campaign."),
  utm_source: z.string().trim().max(120).optional().describe("Parâmetro utm_source padrão."),
  utm_medium: z.string().trim().max(120).optional().describe("Parâmetro utm_medium padrão."),
  utm_content: z.string().trim().max(120).optional().describe("Parâmetro utm_content padrão."),
  budget_cents: z
    .number()
    .int()
    .min(0)
    .nullable()
    .optional()
    .describe("Orçamento opcional previsto em centavos."),
  currency: z
    .string()
    .trim()
    .length(3)
    .optional()
    .describe("Código ISO de 3 letras da moeda (ex.: BRL)."),
  starts_at: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Use o formato YYYY-MM-DD.")
    .nullable()
    .optional()
    .describe("Data inicial da campanha (YYYY-MM-DD)."),
  ends_at: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Use o formato YYYY-MM-DD.")
    .nullable()
    .optional()
    .describe("Data final da campanha (YYYY-MM-DD)."),
};

interface MarketingCampaignRow {
  id: string;
  organization_id: string;
  brand_id: string | null;
  name: string;
  slug: string;
  objective: string;
  status: string;
  is_template: boolean;
  briefing: string;
  target_audience: string;
  channels: string[];
  tags: string[];
  utm_campaign: string | null;
  utm_source: string | null;
  utm_medium: string | null;
  utm_content: string | null;
  budget_cents: number | null;
  currency: string;
  starts_at: string | null;
  ends_at: string | null;
}

export const crmMarketingPlanejarCampanha: McpToolDefinition<typeof planejarCampanhaShape> = {
  name: "crm_marketing_planejar_campanha",
  description:
    "Cria ou atualiza campanha editorial com briefing, período, canais e UTMs; aceita template_id para reutilizar um modelo.",
  inputSchema: planejarCampanhaShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const { actorUserId, actorApiTokenId } = atorDoContexto(ctx);

    let modeloBase: MarketingCampaignRow | null = null;
    if (input.template_id) {
      const { data: tplRaw } = await ctx.supabase
        .from("marketing_campaigns")
        .select(
          "id, organization_id, brand_id, name, slug, objective, status, is_template, briefing, target_audience, channels, tags, utm_campaign, utm_source, utm_medium, utm_content, budget_cents, currency, starts_at, ends_at",
        )
        .eq("organization_id", ctx.organizationId)
        .eq("id", input.template_id)
        .maybeSingle();

      if (!tplRaw || (tplRaw as MarketingCampaignRow).organization_id !== ctx.organizationId) {
        return {
          ok: false,
          error: "Modelo de campanha (template_id) não encontrado nesta empresa.",
        };
      }
      modeloBase = tplRaw as MarketingCampaignRow;
    }

    const brandIdDesejado =
      input.brand_id !== undefined ? input.brand_id : (modeloBase?.brand_id ?? undefined);
    const marcaCtx = await carregarContextoMarcaDaEmpresa(
      ctx.supabase,
      ctx.organizationId,
      brandIdDesejado,
    );
    if (marcaCtx.brandNotFound) {
      return {
        ok: false,
        error: "Marca editorial (brand_id) não encontrada nesta empresa.",
      };
    }

    if (input.campaign_id) {
      const { data: atualRaw } = await ctx.supabase
        .from("marketing_campaigns")
        .select(
          "id, organization_id, brand_id, name, slug, objective, status, is_template, briefing, target_audience, channels, tags, utm_campaign, utm_source, utm_medium, utm_content, budget_cents, currency, starts_at, ends_at",
        )
        .eq("organization_id", ctx.organizationId)
        .eq("id", input.campaign_id)
        .maybeSingle();

      if (!atualRaw || (atualRaw as MarketingCampaignRow).organization_id !== ctx.organizationId) {
        return {
          ok: false,
          error: "Campanha editorial não encontrada nesta empresa.",
        };
      }
      const atual = atualRaw as MarketingCampaignRow;

      const startsAtFinal = input.starts_at !== undefined ? input.starts_at : atual.starts_at;
      const endsAtFinal = input.ends_at !== undefined ? input.ends_at : atual.ends_at;
      if (startsAtFinal && endsAtFinal && startsAtFinal > endsAtFinal) {
        return {
          ok: false,
          error: "A data inicial (starts_at) não pode ser posterior à data final (ends_at).",
        };
      }

      const patch: Record<string, unknown> = {
        updated_at: new Date().toISOString(),
      };
      if (input.brand_id !== undefined) patch.brand_id = input.brand_id;
      if (input.name !== undefined) patch.name = input.name;
      if (input.objective !== undefined) patch.objective = input.objective;
      if (input.status !== undefined) patch.status = input.status;
      if (input.is_template !== undefined) patch.is_template = input.is_template;
      if (input.briefing !== undefined) patch.briefing = input.briefing;
      if (input.target_audience !== undefined) patch.target_audience = input.target_audience;
      if (input.channels !== undefined) patch.channels = input.channels;
      if (input.tags !== undefined) patch.tags = input.tags;
      if (input.utm_campaign !== undefined) patch.utm_campaign = input.utm_campaign;
      if (input.utm_source !== undefined) patch.utm_source = input.utm_source;
      if (input.utm_medium !== undefined) patch.utm_medium = input.utm_medium;
      if (input.utm_content !== undefined) patch.utm_content = input.utm_content;
      if (input.budget_cents !== undefined) patch.budget_cents = input.budget_cents;
      if (input.currency !== undefined) patch.currency = input.currency.toUpperCase();
      if (input.starts_at !== undefined) patch.starts_at = input.starts_at;
      if (input.ends_at !== undefined) patch.ends_at = input.ends_at;

      const { data: salvoRaw, error: erroUpdate } = await ctx.supabase
        .from("marketing_campaigns")
        .update(patch)
        .eq("organization_id", ctx.organizationId)
        .eq("id", atual.id)
        .select(
          "id, brand_id, name, slug, objective, status, is_template, briefing, target_audience, channels, tags, utm_campaign, utm_source, utm_medium, utm_content, budget_cents, currency, starts_at, ends_at",
        )
        .single();

      if (erroUpdate || !salvoRaw) {
        return {
          ok: false,
          error: `Falha ao atualizar campanha editorial: ${erroUpdate?.message ?? "sem retorno"}`,
        };
      }

      const salvo = salvoRaw as Omit<MarketingCampaignRow, "organization_id">;
      void audit({
        action: "marketing.campaign_saved",
        actorUserId,
        actorApiTokenId,
        organizationId: ctx.organizationId,
        resourceType: "marketing_campaign",
        resourceId: salvo.id,
        requestId: ctx.requestId,
        bypassedRls: true,
        metadata: {
          mode: "updated",
          status: salvo.status,
          objective: salvo.objective,
          template_id: input.template_id ?? null,
        },
      });

      return {
        ok: true,
        mode: "updated",
        campaign: salvo,
      };
    }

    // Criação de nova campanha
    const nomeFinal = input.name?.trim() || (modeloBase ? `${modeloBase.name} (Cópia)` : "");
    if (!nomeFinal || nomeFinal.length < 2) {
      return {
        ok: false,
        error: "Informe o nome da campanha (name) ou um modelo base (template_id) para criar.",
      };
    }

    const startsAtNovo = input.starts_at ?? modeloBase?.starts_at ?? null;
    const endsAtNovo = input.ends_at ?? modeloBase?.ends_at ?? null;
    if (startsAtNovo && endsAtNovo && startsAtNovo > endsAtNovo) {
      return {
        ok: false,
        error: "A data inicial (starts_at) não pode ser posterior à data final (ends_at).",
      };
    }

    const slug = gerarSlugCampanha(nomeFinal);
    const isTemplate = Boolean(input.is_template ?? false);
    const statusFinal = input.status ?? (isTemplate ? "template" : "planning");
    const prefixoUtm = marcaCtx.utmDefaults.utm_campaign_prefix
      ? `${marcaCtx.utmDefaults.utm_campaign_prefix.replace(/-+$/, "")}-`
      : "";

    const registroNovo = {
      organization_id: ctx.organizationId,
      brand_id:
        input.brand_id !== undefined
          ? input.brand_id
          : (modeloBase?.brand_id ?? marcaCtx.effectiveBrand?.id ?? null),
      name: nomeFinal,
      slug,
      objective: input.objective ?? modeloBase?.objective ?? "engagement",
      status: statusFinal,
      is_template: isTemplate,
      briefing: input.briefing ?? modeloBase?.briefing ?? "",
      target_audience: input.target_audience ?? modeloBase?.target_audience ?? "",
      channels: input.channels ?? modeloBase?.channels ?? [],
      tags: input.tags ?? modeloBase?.tags ?? [],
      utm_campaign:
        input.utm_campaign ??
        modeloBase?.utm_campaign ??
        `${prefixoUtm}${slug}`.slice(0, 120),
      utm_source:
        input.utm_source ?? modeloBase?.utm_source ?? marcaCtx.utmDefaults.utm_source ?? "social",
      utm_medium:
        input.utm_medium ?? modeloBase?.utm_medium ?? marcaCtx.utmDefaults.utm_medium ?? "organic",
      utm_content: input.utm_content ?? modeloBase?.utm_content ?? null,
      budget_cents: input.budget_cents !== undefined ? input.budget_cents : (modeloBase?.budget_cents ?? null),
      currency: (input.currency ?? modeloBase?.currency ?? "BRL").toUpperCase(),
      starts_at: startsAtNovo,
      ends_at: endsAtNovo,
      owner_user_id: actorUserId,
      created_by: actorUserId,
    };

    const { data: criadoRaw, error: erroInsert } = await ctx.supabase
      .from("marketing_campaigns")
      .insert(registroNovo)
      .select(
        "id, brand_id, name, slug, objective, status, is_template, briefing, target_audience, channels, tags, utm_campaign, utm_source, utm_medium, utm_content, budget_cents, currency, starts_at, ends_at",
      )
      .single();

    if (erroInsert || !criadoRaw) {
      return {
        ok: false,
        error: `Falha ao criar campanha editorial: ${erroInsert?.message ?? "sem retorno"}`,
      };
    }

    const criado = criadoRaw as Omit<MarketingCampaignRow, "organization_id">;
    void audit({
      action: "marketing.campaign_saved",
      actorUserId,
      actorApiTokenId,
      organizationId: ctx.organizationId,
      resourceType: "marketing_campaign",
      resourceId: criado.id,
      requestId: ctx.requestId,
      bypassedRls: true,
      metadata: {
        mode: "created",
        status: criado.status,
        objective: criado.objective,
        template_id: input.template_id ?? null,
      },
    });

    return {
      ok: true,
      mode: "created",
      campaign: criado,
    };
  },
};

// ─── 3. crm_marketing_criar_ou_adaptar_rascunho (WRITE) ──────────────────────

const midiaEntradaShape = z.object({
  asset_id: z.string().uuid().optional().describe("ID de ativo em marketing_media_assets."),
  drive_version: z.string().min(1).max(200).optional(),
  type: z.enum(["image", "video", "document"]).describe("Tipo da mídia."),
  url: z.string().max(3000).optional().describe("URL HTTPS pública opcional."),
  storage_path: z
    .string()
    .max(500)
    .optional()
    .describe("Caminho interno no bucket da empresa (<organization_id>/...)."),
  estudio_export_ref: z
    .string()
    .max(300)
    .optional()
    .describe("Referência de exportação do Estúdio da empresa."),
  alt_text: z.string().max(1000).optional().describe("Texto alternativo de acessibilidade."),
  cover_url: z.string().max(3000).optional().describe("URL HTTPS opcional de capa."),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  duration_seconds: z.number().nonnegative().optional(),
  mime_type: z.string().max(120).optional(),
});

const destinoEntradaShape = z.object({
  grant_id: z
    .string()
    .uuid()
    .optional()
    .describe("ID do grant autorizado em crm_marketing_contexto_marca_e_contas (recomendado)."),
  connection_id: z.string().uuid().optional().describe("ID da conexão social."),
  destination_id: z.string().min(1).max(240).optional().describe("ID do destino remoto."),
  platform: z
    .string()
    .min(1)
    .max(80)
    .optional()
    .describe("Rede social (ex.: instagram, linkedin, tiktok, youtube)."),
  native_target: z
    .string()
    .max(160)
    .optional()
    .describe("Identificador nativo de chat/canal quando exigido pela rede (ex.: Telegram)."),
  content_type: z
    .enum(["feed", "reel", "story", "document", "short"])
    .optional()
    .describe("Formato específico desejado na rede."),
});

const adaptacaoPorRedeShape = z.object({
  target_key: z
    .string()
    .trim()
    .min(1)
    .max(260)
    .describe(
      "Chave 'connection_id:destination_id', grant_id ou nome da rede (ex.: 'instagram', 'linkedin', 'youtube') que receberá a adaptação.",
    ),
  custom_title: z.string().max(200).optional().describe("Título específico para esta rede."),
  custom_content: z
    .string()
    .max(10000)
    .optional()
    .describe("Legenda/texto adaptado especificamente para esta rede."),
  first_comment: z
    .string()
    .max(2200)
    .optional()
    .describe("Primeiro comentário opcional após publicação."),
  alt_text: z.string().max(1000).optional().describe("Texto alternativo específico."),
  link_url: z.string().max(2000).optional().describe("Link externo específico (HTTPS)."),
  privacy_level: z
    .enum(["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "FOLLOWER_OF_CREATOR", "SELF_ONLY"])
    .optional(),
  youtube_visibility: z.enum(["public", "unlisted", "private"]).optional(),
});

const criarOuAdaptarRascunhoShape = {
  post_id: z
    .string()
    .uuid()
    .optional()
    .describe(
      "ID de um rascunho existente em marketing_posts para editar (gera nova revisão em draft e exige nova aprovação).",
    ),
  expected_revision: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Revisão atual esperada ao atualizar um rascunho existente."),
  entry_kind: z
    .enum(["post", "idea", "demand"])
    .default("post")
    .describe("Tipo do item editorial: 'post', 'idea' ou 'demand'."),
  brand_id: z
    .string()
    .uuid()
    .nullable()
    .optional()
    .describe("ID da marca editorial da empresa."),
  campaign_id: z
    .string()
    .uuid()
    .nullable()
    .optional()
    .describe("ID da campanha editorial associada em marketing_campaigns."),
  title: z
    .string()
    .trim()
    .min(1)
    .max(180)
    .optional()
    .describe("Título editorial da postagem (obrigatório ao criar)."),
  content: z
    .string()
    .max(10000)
    .optional()
    .describe("Legenda/texto base da postagem."),
  asset_ids: z
    .array(z.string().uuid())
    .max(20)
    .optional()
    .describe("IDs de mídias da empresa; no Drive, use ativos aprovados."),
  estudio_export_refs: z
    .array(z.string().trim().min(1).max(300))
    .max(10)
    .optional()
    .describe("Referências legadas de exportação da empresa."),
  media_items: z
    .array(midiaEntradaShape)
    .max(20)
    .optional()
    .describe("Anexos adicionais."),
  targets: z
    .array(destinoEntradaShape)
    .max(25)
    .optional()
    .describe("Destinos sociais autorizados onde a postagem será publicada."),
  target_overrides: z
    .array(adaptacaoPorRedeShape)
    .max(25)
    .optional()
    .describe("Variações de texto, título e primeiro comentário adaptadas por rede ou destino."),
  tags: z
    .array(z.string().trim().min(1).max(60))
    .max(20)
    .optional()
    .describe("Marcadores editoriais da postagem."),
  scheduled_timezone: z
    .string()
    .trim()
    .min(3)
    .max(80)
    .optional()
    .describe("Fuso horário IANA preferido da postagem (ex.: America/Sao_Paulo)."),
};

interface MarketingPostRow {
  id: string;
  organization_id: string;
  entry_kind: "post" | "idea" | "demand";
  brand_id: string | null;
  campaign_id: string | null;
  assignee_user_id: string | null;
  due_at: string | null;
  title: string;
  content: string;
  media_items: unknown;
  targets: unknown;
  target_overrides: unknown;
  crosspost_policy: "explicit_only" | "meta_native_ig_to_fb";
  tags: string[] | null;
  status: string;
  revision: number;
  approved_revision: number | null;
  approved_by?: string | null;
  approval_required: boolean;
  scheduled_for: string | null;
  scheduled_timezone: string | null;
  scheduled_local_at: string | null;
}

interface MediaAssetRow {
  id: string;
  organization_id: string;
  media_type: "image" | "video" | "document";
  mime_type: string;
  storage_path: string | null;
  external_url: string | null;
  estudio_export_ref: string | null;
  alt_text: string | null;
  width: number | null;
  height: number | null;
  duration_seconds: number | null;
  archived_at: string | null;
}

function converterMediaAssetParaReferencia(
  asset: MediaAssetRow,
  ordem: number,
): MarketingMediaReference {
  return {
    asset_id: asset.id,
    type: asset.media_type,
    // O cadastro é a única origem da foto. A entrega confere empresa, marca e
    // arquivo pelo ID antes de resolver o endereço, inclusive após uma edição.
    ...(asset.media_type !== "image" && {
      ...(asset.external_url && isSafePublicHttpsMediaUrl(asset.external_url)
        ? { url: asset.external_url }
        : {}),
      ...(asset.storage_path ? { storage_path: asset.storage_path } : {}),
      ...(asset.estudio_export_ref ? { estudio_export_ref: asset.estudio_export_ref } : {}),
    }),
    ...(asset.alt_text ? { alt_text: asset.alt_text.slice(0, 1000) } : {}),
    ...(asset.width && asset.width > 0 ? { width: asset.width } : {}),
    ...(asset.height && asset.height > 0 ? { height: asset.height } : {}),
    ...(asset.duration_seconds !== null && asset.duration_seconds >= 0
      ? { duration_seconds: Number(asset.duration_seconds) }
      : {}),
    ...(asset.mime_type ? { mime_type: asset.mime_type } : {}),
    order: ordem,
  };
}

export const crmMarketingCriarOuAdaptarRascunho: McpToolDefinition<
  typeof criarOuAdaptarRascunhoShape
> = {
  name: "crm_marketing_criar_ou_adaptar_rascunho",
  description:
    "Prepara rascunho e versões por rede com imagens ou vídeos. No modo Drive, só vídeos aprovados. Mudanças exigem aprovação humana.",
  inputSchema: criarOuAdaptarRascunhoShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const { actorUserId, actorApiTokenId } = atorDoContexto(ctx);

    let postExistente: MarketingPostRow | null = null;
    if (input.post_id) {
      const { data: postRaw } = await ctx.supabase
        .from("marketing_posts")
        .select(
          "id, organization_id, entry_kind, brand_id, campaign_id, assignee_user_id, due_at, title, content, media_items, targets, target_overrides, crosspost_policy, tags, status, revision, approved_revision, approval_required, scheduled_for, scheduled_timezone, scheduled_local_at",
        )
        .eq("organization_id", ctx.organizationId)
        .eq("id", input.post_id)
        .maybeSingle();

      if (!postRaw || (postRaw as MarketingPostRow).organization_id !== ctx.organizationId) {
        return {
          ok: false,
          error: "Rascunho (post_id) não encontrado nesta empresa.",
        };
      }
      postExistente = postRaw as MarketingPostRow;

      if (postExistente.status === "publishing" || postExistente.status === "published") {
        return {
          ok: false,
          error: `Não é permitido editar uma postagem com status '${postExistente.status}'. Crie um novo rascunho.`,
        };
      }

      if (
        input.expected_revision !== undefined &&
        input.expected_revision !== postExistente.revision
      ) {
        return {
          ok: false,
          code: "REVISION_CONFLICT",
          error: `Conflito de revisão: esperada ${input.expected_revision}, mas a postagem está na revisão ${postExistente.revision}.`,
          current_revision: postExistente.revision,
        };
      }
    }

    const brandIdAlvo =
      input.brand_id !== undefined ? input.brand_id : (postExistente?.brand_id ?? undefined);
    const marcaCtx = await carregarContextoMarcaDaEmpresa(
      ctx.supabase,
      ctx.organizationId,
      brandIdAlvo,
    );
    if (marcaCtx.brandNotFound) {
      return {
        ok: false,
        error: "Marca editorial (brand_id) não encontrada nesta empresa.",
      };
    }

    const campaignIdAlvo =
      input.campaign_id !== undefined ? input.campaign_id : (postExistente?.campaign_id ?? null);
    if (campaignIdAlvo) {
      const { data: campCheck } = await ctx.supabase
        .from("marketing_campaigns")
        .select("id, organization_id")
        .eq("organization_id", ctx.organizationId)
        .eq("id", campaignIdAlvo)
        .maybeSingle();
      if (!campCheck) {
        return {
          ok: false,
          error: "Campanha editorial (campaign_id) não encontrada nesta empresa.",
        };
      }
    }

    const tituloFinal = (input.title ?? postExistente?.title ?? "").trim();
    if (!tituloFinal) {
      return {
        ok: false,
        error: "Informe o título (title) para criar o rascunho.",
      };
    }

    const conteudoFinal = input.content ?? postExistente?.content ?? "";
    const entryKindFinal = input.entry_kind ?? postExistente?.entry_kind ?? "post";
    const fusoFinal =
      input.scheduled_timezone ?? postExistente?.scheduled_timezone ?? "America/Sao_Paulo";
    if (!isValidIanaTimeZone(fusoFinal)) {
      return {
        ok: false,
        error: `Fuso horário IANA inválido: ${fusoFinal}.`,
      };
    }

    // 1. Resolução segura de mídias da empresa
    const informouNovasMidias =
      input.asset_ids !== undefined ||
      input.estudio_export_refs !== undefined ||
      input.media_items !== undefined;

    const midiasResolvidas: MarketingMediaReference[] = [];
    const driveMode = await isMarketingDriveMode(ctx.supabase, ctx.organizationId);
    const driveAssets = new Map<string, ReturnType<typeof readDriveAsset>>();

    async function resolverVideoDrive(item: {
      asset_id?: string; drive_version?: string; alt_text?: string;
      url?: string; storage_path?: string; estudio_export_ref?: string;
      cover_url?: string; cover_storage_path?: string;
    }, order: number, exigirVersao: boolean): Promise<MarketingMediaReference | null> {
      const id = item.asset_id;
      if (!id || item.url || item.storage_path || item.estudio_export_ref || item.cover_url || item.cover_storage_path) return null;
      let lookup = driveAssets.get(id);
      if (!lookup) {
        lookup = readDriveAsset(ctx.supabase, ctx.organizationId, id);
        driveAssets.set(id, lookup);
      }
      const video = await lookup;
      if (video?.reviewStatus !== "approved" ||
        ((exigirVersao || item.drive_version !== undefined) && item.drive_version !== video.version)) return null;
      return {
        asset_id: video.id,
        drive_version: video.version,
        type: "video",
        mime_type: video.mimeType,
        alt_text: item.alt_text ?? video.name.slice(0, 1000),
        order,
      };
    }

    if (driveMode) {
      if (input.estudio_export_refs?.length) return { ok: false, error: DRIVE_ONLY_MESSAGE };
      const itens: unknown[] = informouNovasMidias
        ? [...[...new Set(input.asset_ids ?? [])].map((asset_id) => ({ asset_id })), ...(input.media_items ?? [])]
        : Array.isArray(postExistente?.media_items) ? postExistente.media_items : [];
      for (const item of itens) {
        const parsed = mediaReferenceSchema.safeParse({ type: "video", ...(item && typeof item === "object" ? item : {}) });
        if (!parsed.success) return { ok: false, error: DRIVE_ONLY_MESSAGE };
        const video = await resolverVideoDrive(parsed.data, midiasResolvidas.length, !informouNovasMidias);
        if (!video) return { ok: false, error: DRIVE_ONLY_MESSAGE };
        midiasResolvidas.push(video);
      }
    } else if (informouNovasMidias) {
      if (input.asset_ids && input.asset_ids.length > 0) {
        const idsUnicos = [...new Set(input.asset_ids)];
        const { data: assetsRaw } = await ctx.supabase
          .from("marketing_media_assets")
          .select(
            "id, organization_id, media_type, mime_type, storage_path, external_url, estudio_export_ref, alt_text, width, height, duration_seconds, archived_at",
          )
          .eq("organization_id", ctx.organizationId)
          .is("archived_at", null)
          .in("id", idsUnicos);

        const assetsMap = new Map<string, MediaAssetRow>();
        for (const a of (assetsRaw ?? []) as MediaAssetRow[]) {
          if (a.organization_id === ctx.organizationId && !a.archived_at) {
            assetsMap.set(a.id, a);
          }
        }

        for (const idPedido of idsUnicos) {
          const encontrado = assetsMap.get(idPedido);
          if (!encontrado) {
            return {
              ok: false,
              error: `Ativo de mídia '${idPedido}' não pertence a esta empresa ou está arquivado.`,
            };
          }
          midiasResolvidas.push(
            converterMediaAssetParaReferencia(encontrado, midiasResolvidas.length),
          );
        }
      }

      if (input.estudio_export_refs && input.estudio_export_refs.length > 0) {
        const refsUnicas = [...new Set(input.estudio_export_refs.map((r) => r.trim()).filter(Boolean))];
        const { data: estudioAssetsRaw } = await ctx.supabase
          .from("marketing_media_assets")
          .select(
            "id, organization_id, media_type, mime_type, storage_path, external_url, estudio_export_ref, alt_text, width, height, duration_seconds, archived_at",
          )
          .eq("organization_id", ctx.organizationId)
          .is("archived_at", null)
          .in("estudio_export_ref", refsUnicas);

        const porRef = new Map<string, MediaAssetRow>();
        for (const a of (estudioAssetsRaw ?? []) as MediaAssetRow[]) {
          if (a.organization_id === ctx.organizationId && a.estudio_export_ref) {
            porRef.set(a.estudio_export_ref, a);
          }
        }

        for (const ref of refsUnicas) {
          if (ref.includes("..") || ref.startsWith("/")) {
            return {
              ok: false,
              error: `Referência de exportação do Estúdio inválida: '${ref}'.`,
            };
          }
          const catalogado = porRef.get(ref);
          if (catalogado) {
            midiasResolvidas.push(
              converterMediaAssetParaReferencia(catalogado, midiasResolvidas.length),
            );
          } else {
            midiasResolvidas.push({
              type: "video",
              estudio_export_ref: ref,
              order: midiasResolvidas.length,
            });
          }
        }
      }

      if (input.media_items && input.media_items.length > 0) {
        const assetIdsEmbutidos = input.media_items
          .map((m) => m.asset_id)
          .filter((id): id is string => Boolean(id));
        if (assetIdsEmbutidos.length > 0) {
          const { data: checkAssets } = await ctx.supabase
            .from("marketing_media_assets")
            .select("id, organization_id, archived_at")
            .eq("organization_id", ctx.organizationId)
            .is("archived_at", null)
            .in("id", assetIdsEmbutidos);
          const validAssetIds = new Set(
            ((checkAssets ?? []) as Array<{ id: string }>).map((a) => a.id),
          );
          for (const idEmb of assetIdsEmbutidos) {
            if (!validAssetIds.has(idEmb)) {
              return {
                ok: false,
                error: `Ativo de mídia '${idEmb}' informado em media_items não pertence a esta empresa.`,
              };
            }
          }
        }

        for (const item of input.media_items) {
          if (!validarStoragePathDaEmpresa(item.storage_path, ctx.organizationId)) {
            return {
              ok: false,
              error:
                "Caminho de armazenamento (storage_path) inválido ou pertencente a outra empresa.",
            };
          }
          const validado = mediaReferenceSchema.safeParse({
            ...item,
            order: midiasResolvidas.length,
          });
          if (!validado.success) {
            return {
              ok: false,
              error: `Mídia inválida: ${validado.error.issues[0]?.message ?? "formato recusado"}`,
            };
          }
          midiasResolvidas.push(validado.data);
        }
      }
    } else if (Array.isArray(postExistente?.media_items)) {
      for (const m of postExistente.media_items) {
        const parsed = mediaReferenceSchema.safeParse(m);
        if (parsed.success) midiasResolvidas.push(parsed.data);
      }
    }

    // 2. Resolução e validação multi-tenant dos destinos sociais autorizados
    const destinosAutorizados = await carregarDestinosSociaisAutorizadosDaOrg({
      supabase: ctx.supabase,
      organizationId: ctx.organizationId,
      role: ctx.role,
      actorUserId,
      brandId: marcaCtx.effectiveBrand?.id ?? null,
    });

    const targetsResolvidos: PostTargetSelection[] = [];
    if (input.targets !== undefined) {
      for (const t of input.targets) {
        let grantEscolhido: DestinoSocialAutorizadoEnxuto | undefined;
        if (t.grant_id) {
          grantEscolhido = destinosAutorizados.find((d) => d.grant_id === t.grant_id);
        } else if (t.connection_id && t.destination_id) {
          grantEscolhido = destinosAutorizados.find(
            (d) => d.connection_id === t.connection_id && d.destination_id === t.destination_id,
          );
        } else if (t.destination_id) {
          grantEscolhido = destinosAutorizados.find(
            (d) =>
              d.destination_id === t.destination_id &&
              (!t.platform || d.network === t.platform.toLowerCase()),
          );
        } else if (t.platform) {
          const candidatosRede = destinosAutorizados.filter(
            (d) => d.network === t.platform!.toLowerCase(),
          );
          if (candidatosRede.length > 1 && !candidatosRede.some((c) => c.is_preferred_provider)) {
            return {
              ok: false,
              error: `Há mais de uma conta autorizada para '${t.platform}'. Especifique grant_id ou connection_id + destination_id.`,
            };
          }
          grantEscolhido =
            candidatosRede.find((c) => c.is_preferred_provider) ?? candidatosRede[0];
        }

        if (!grantEscolhido) {
          return {
            ok: false,
            code: "UNAUTHORIZED_DESTINATION",
            error:
              "Destino social solicitado não está autorizado para esta empresa ou encontra-se indisponível. Consulte crm_marketing_contexto_marca_e_contas.",
          };
        }

        targetsResolvidos.push({
          grant_id: grantEscolhido.grant_id,
          connection_id: grantEscolhido.connection_id,
          destination_id: grantEscolhido.destination_id,
          platform: grantEscolhido.network,
          provider: grantEscolhido.provider,
          account_type: grantEscolhido.account_type,
          canonical_identity_key: grantEscolhido.canonical_identity_key,
          ...(t.native_target?.trim() || grantEscolhido.native_target_override?.trim()
            ? {
                native_target: (
                  t.native_target?.trim() || grantEscolhido.native_target_override!.trim()
                ).slice(0, 160),
              }
            : {}),
          ...(t.content_type ? { content_type: t.content_type } : {}),
        });
      }
    } else if (Array.isArray(postExistente?.targets)) {
      for (const existenteTarget of postExistente.targets as Array<Record<string, unknown>>) {
        const connId = String(existenteTarget.connection_id ?? "");
        const destId = String(existenteTarget.destination_id ?? "");
        const grantOk = destinosAutorizados.find(
          (d) => d.connection_id === connId && d.destination_id === destId,
        );
        if (!grantOk) {
          return {
            ok: false,
            code: "UNAUTHORIZED_DESTINATION",
            error: `O destino '${destId}' salvo anteriormente não está mais autorizado para esta empresa.`,
          };
        }
        targetsResolvidos.push({
          grant_id: grantOk.grant_id,
          connection_id: grantOk.connection_id,
          destination_id: grantOk.destination_id,
          platform: grantOk.network,
          provider: grantOk.provider,
          account_type: grantOk.account_type,
          canonical_identity_key: grantOk.canonical_identity_key,
          ...(typeof existenteTarget.native_target === "string" && existenteTarget.native_target
            ? { native_target: existenteTarget.native_target }
            : {}),
          ...(typeof existenteTarget.content_type === "string"
            ? {
                content_type: existenteTarget.content_type as PostTargetSelection["content_type"],
              }
            : {}),
        });
      }
    }

    // 3. Resolução das variações por rede (`target_overrides`)
    const overridesMapa: Record<string, PostTargetOverride> =
      postExistente?.target_overrides &&
      typeof postExistente.target_overrides === "object" &&
      !Array.isArray(postExistente.target_overrides) &&
      input.target_overrides === undefined
        ? { ...(postExistente.target_overrides as Record<string, PostTargetOverride>) }
        : {};

    if (input.target_overrides && input.target_overrides.length > 0) {
      for (const ov of input.target_overrides) {
        if (ov.link_url && !isSafePublicHttpsMediaUrl(ov.link_url)) {
          return {
            ok: false,
            error: `link_url inválido em target_overrides ('${ov.target_key}'): informe uma URL HTTPS pública e segura.`,
          };
        }
        const { target_key: chaveAlvo, ...camposOverride } = ov;
        const parsedOv = targetOverrideSchema.safeParse(camposOverride);
        if (!parsedOv.success) {
          return {
            ok: false,
            error: `Variação inválida para '${chaveAlvo}': ${parsedOv.error.issues[0]?.message ?? "erro de validação"}`,
          };
        }

        const correspondentes = targetsResolvidos.filter(
          (t) =>
            `${t.connection_id}:${t.destination_id}` === chaveAlvo ||
            t.grant_id === chaveAlvo ||
            t.platform.toLowerCase() === chaveAlvo.toLowerCase(),
        );

        if (correspondentes.length === 0) {
          return {
            ok: false,
            error: `A chave de adaptação '${chaveAlvo}' em target_overrides não corresponde a nenhum destino selecionado no rascunho.`,
          };
        }

        for (const alvo of correspondentes) {
          const chaveCanonica = `${alvo.connection_id}:${alvo.destination_id}`;
          overridesMapa[chaveCanonica] = {
            ...overridesMapa[chaveCanonica],
            ...parsedOv.data,
          };
        }
      }
    }

    if (driveMode) {
      for (const override of Object.values(overridesMapa)) {
        if (!override.media_items) continue;
        const videos: MarketingMediaReference[] = [];
        for (const item of override.media_items) {
          const video = await resolverVideoDrive(item, videos.length, true);
          if (!video) return { ok: false, error: DRIVE_ONLY_MESSAGE };
          videos.push(video);
        }
        override.media_items = videos;
      }
    }

    // 4. Validação determinística contra termos proibidos da marca e dossiê
    const textosParaInspecionar: Array<string | undefined> = [
      tituloFinal,
      conteudoFinal,
      ...Object.values(overridesMapa).flatMap((ov) => [
        ov.custom_title,
        ov.custom_content,
        ov.first_comment,
      ]),
    ];
    const termosViolados = detectarTermosProibidosDaMarca(
      textosParaInspecionar,
      marcaCtx.forbiddenTerms,
    );
    if (termosViolados.length > 0) {
      return {
        ok: false,
        code: "FORBIDDEN_BRAND_TERMS",
        error: `O rascunho contém termo(s) proibido(s) pelas diretrizes da marca: ${termosViolados.join(", ")}. Reescreva o texto removendo esses termos.`,
        forbidden_terms_found: termosViolados,
      };
    }

    // 5. Validação determinística contra MARKETING_CAPABILITY_MATRIX
    if (entryKindFinal === "post" && targetsResolvidos.length > 0) {
      const errosMatriz = validarConteudoContraMatrizDeCapacidades({
        title: tituloFinal,
        content: conteudoFinal,
        mediaItems: midiasResolvidas,
        targets: targetsResolvidos,
        targetOverrides: overridesMapa,
      });
      if (errosMatriz.length > 0) {
        return {
          ok: false,
          code: "CAPABILITY_MATRIX_VIOLATION",
          error: errosMatriz.join(" "),
          violations: errosMatriz,
        };
      }
    }

    // 6. Validação do payload canônico (inclui anti-duplicação por canonical_identity_key)
    const approvalRequired = postExistente?.approval_required === true || marcaCtx.requireApproval;
    const payloadCandidato = {
      entry_kind: entryKindFinal,
      brand_id:
        input.brand_id !== undefined
          ? input.brand_id
          : (postExistente?.brand_id ?? marcaCtx.effectiveBrand?.id ?? null),
      campaign_id: campaignIdAlvo,
      assignee_user_id: postExistente?.assignee_user_id ?? null,
      due_at: postExistente?.due_at ?? null,
      title: tituloFinal,
      content: conteudoFinal,
      media_items: midiasResolvidas,
      targets: targetsResolvidos,
      target_overrides: overridesMapa,
      crosspost_policy: postExistente?.crosspost_policy ?? ("explicit_only" as const),
      tags: input.tags ?? postExistente?.tags ?? [],
      approval_required: approvalRequired,
      scheduled_timezone: fusoFinal,
      scheduled_local_at: postExistente?.scheduled_local_at ?? null,
    };

    if (postExistente?.brand_id && payloadCandidato.brand_id !== postExistente.brand_id) {
      const bloqueio = await impedimentoDaMarca(ctx.supabase, ctx.organizationId, postExistente.brand_id, "trocar", {
        userId: actorUserId, role: ctx.role,
      });
      if (bloqueio) return { ok: false, code: "BRAND_APPROVAL_REQUIRED", error: bloqueio };
    }
    if (!approvalRequired) {
      const bloqueio = await impedimentoDaMarca(ctx.supabase, ctx.organizationId, payloadCandidato.brand_id, "dispensar");
      if (bloqueio) return { ok: false, code: "BRAND_APPROVAL_REQUIRED", error: bloqueio };
    }
    const payloadValidado = marketingPostPayloadSchema.safeParse(payloadCandidato);
    if (!payloadValidado.success) {
      return {
        ok: false,
        code: "INVALID_POST_PAYLOAD",
        error: payloadValidado.error.issues.map((i) => i.message).join(" "),
      };
    }

    // 7. Persistência transacional via RPC fn_marketing_command (create ou save)
    const comando = postExistente ? "save" : "create";
    const { data: salvoRpc, error: erroRpc } = await ctx.supabase.rpc("fn_marketing_command", {
      p_org: ctx.organizationId,
      p_actor: actorUserId,
      p_id: postExistente ? postExistente.id : null,
      p_command: comando,
      p_revision: postExistente ? postExistente.revision : null,
      p_payload: payloadValidado.data,
    });

    if (erroRpc || !salvoRpc) {
      return {
        ok: false,
        error: `Falha ao salvar rascunho de marketing: ${erroRpc?.message ?? "sem retorno da transação"}`,
      };
    }

    const postSalvo = salvoRpc as MarketingPostRow;
    void audit({
      action: postExistente ? "marketing.post_saved" : "marketing.post_created",
      actorUserId,
      actorApiTokenId,
      organizationId: ctx.organizationId,
      resourceType: "marketing_post",
      resourceId: postSalvo.id,
      requestId: ctx.requestId,
      bypassedRls: true,
      metadata: {
        revision: postSalvo.revision,
        entry_kind: postSalvo.entry_kind,
        targets_count: targetsResolvidos.length,
        media_count: midiasResolvidas.length,
        overrides_count: Object.keys(overridesMapa).length,
      },
    });

    return {
      ok: true,
      mode: postExistente ? "updated" : "created",
      post_id: postSalvo.id,
      status: postSalvo.status,
      revision: postSalvo.revision,
      approved_revision: postSalvo.approved_revision ?? null,
      approval_required: approvalRequired,
      targets_count: targetsResolvidos.length,
      media_count: midiasResolvidas.length,
      adapted_networks: targetsResolvidos
        .filter((t) => Boolean(overridesMapa[`${t.connection_id}:${t.destination_id}`]))
        .map((t) => t.platform),
      next_step:
        "Envie este rascunho para aprovação humana com crm_marketing_solicitar_aprovacao antes de tentar agendar.",
    };
  },
};

// ─── 4. crm_marketing_solicitar_aprovacao (WRITE) ────────────────────────────

const solicitarAprovacaoShape = {
  post_id: z
    .string()
    .uuid()
    .describe("ID do rascunho em marketing_posts que deve seguir para revisão humana."),
  expected_revision: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Revisão esperada do rascunho (opcional; se informada, protege contra corrida)."),
  comment: z
    .string()
    .trim()
    .min(1)
    .max(2000)
    .optional()
    .describe("Nota ou resumo opcional para o aprovador humano em marketing_post_comments."),
};

export const crmMarketingSolicitarAprovacao: McpToolDefinition<typeof solicitarAprovacaoShape> = {
  name: "crm_marketing_solicitar_aprovacao",
  description:
    "Envia o rascunho para revisão humana (review), com comentário opcional. Não concede aprovação nem publica.",
  inputSchema: solicitarAprovacaoShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const { actorUserId, actorApiTokenId } = atorDoContexto(ctx);

    const { data: postRaw } = await ctx.supabase
      .from("marketing_posts")
      .select("id, organization_id, entry_kind, title, targets, status, revision, approved_revision")
      .eq("organization_id", ctx.organizationId)
      .eq("id", input.post_id)
      .maybeSingle();

    if (!postRaw || (postRaw as MarketingPostRow).organization_id !== ctx.organizationId) {
      return {
        ok: false,
        error: "Postagem não encontrada nesta empresa.",
      };
    }

    const post = postRaw as Pick<
      MarketingPostRow,
      | "id"
      | "organization_id"
      | "entry_kind"
      | "title"
      | "targets"
      | "status"
      | "revision"
      | "approved_revision"
    >;

    if (input.expected_revision !== undefined && input.expected_revision !== post.revision) {
      return {
        ok: false,
        code: "REVISION_CONFLICT",
        error: `Conflito de revisão: esperada ${input.expected_revision}, mas a postagem está na revisão ${post.revision}.`,
        current_revision: post.revision,
      };
    }

    if (post.status !== "draft" && post.status !== "changes_requested") {
      return {
        ok: false,
        error: `A postagem está com status '${post.status}' e não pode ser movida para 'review' (apenas 'draft' ou 'changes_requested').`,
        current_status: post.status,
        current_revision: post.revision,
      };
    }

    const listaTargets = Array.isArray(post.targets) ? post.targets : [];
    if (post.entry_kind === "post" && listaTargets.length === 0) {
      return {
        ok: false,
        error:
          "Selecione ao menos um destino social autorizado em crm_marketing_criar_ou_adaptar_rascunho antes de solicitar aprovação.",
      };
    }

    const { data: revisadoRaw, error: erroRpc } = await ctx.supabase.rpc("fn_marketing_command", {
      p_org: ctx.organizationId,
      p_actor: actorUserId,
      p_id: post.id,
      p_command: "review",
      p_revision: post.revision,
      p_payload: {},
    });

    if (erroRpc || !revisadoRaw) {
      return {
        ok: false,
        error: `Falha ao submeter postagem para aprovação: ${erroRpc?.message ?? "sem retorno"}`,
      };
    }

    let comentarioGravado = false;
    if (input.comment?.trim()) {
      const { error: erroComentario } = await ctx.supabase
        .from("marketing_post_comments")
        .insert({
          organization_id: ctx.organizationId,
          post_id: post.id,
          revision: post.revision,
          kind: "comment",
          author_user_id: actorUserId,
          body: input.comment.trim(),
        });
      comentarioGravado = !erroComentario;
    }

    void audit({
      action: "marketing.post_submitted_for_review",
      actorUserId,
      actorApiTokenId,
      organizationId: ctx.organizationId,
      resourceType: "marketing_post",
      resourceId: post.id,
      requestId: ctx.requestId,
      bypassedRls: true,
      metadata: {
        revision: post.revision,
        has_comment: comentarioGravado,
      },
    });

    const revisado = revisadoRaw as MarketingPostRow;
    return {
      ok: true,
      post_id: revisado.id,
      status: revisado.status,
      revision: revisado.revision,
      comment_recorded: comentarioGravado,
      message:
        "Postagem submetida para revisão humana. O agendamento só será permitido após um aprovador humano aprovar exatamente esta revisão.",
    };
  },
};

// ─── 5. crm_marketing_agendar_postagem_aprovada (WRITE) ──────────────────────

const agendarPostagemAprovadaShape = {
  post_id: z
    .string()
    .uuid()
    .describe("ID da postagem em marketing_posts com revisão atual já aprovada."),
  scheduled_local_at: z
    .string()
    .trim()
    .min(16)
    .max(32)
    .describe("Data e hora local da publicação no formato AAAA-MM-DDTHH:mm (ex.: 2026-11-20T14:30)."),
  timezone: z
    .string()
    .trim()
    .min(3)
    .max(80)
    .default("America/Sao_Paulo")
    .describe("Fuso horário IANA explícito para conversão exata ao UTC (ex.: America/Sao_Paulo)."),
  expected_revision: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Revisão aprovada esperada para proteção adicional contra edições concorrentes."),
};

export const crmMarketingAgendarPostagemAprovada: McpToolDefinition<
  typeof agendarPostagemAprovadaShape
> = {
  name: "crm_marketing_agendar_postagem_aprovada",
  description:
    "Agenda e enfileira somente a revisão atual aprovada (approved_revision === revision; status approved). Exige data local e fuso IANA; recusa aprovação desatualizada.",
  inputSchema: agendarPostagemAprovadaShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    if (env.MARKETING_PUBLICATION_FLOW !== "editorial") {
      return { ok: false, code: "EDITORIAL_QUEUE_PAUSED",
        error: "A fila editorial está pausada. A postagem não foi agendada. Confira o fluxo de publicação com o administrador." };
    }
    const { actorUserId, actorApiTokenId } = atorDoContexto(ctx);

    if (!isValidIanaTimeZone(input.timezone)) {
      return {
        ok: false,
        error: `Fuso horário IANA inválido: '${input.timezone}'.`,
      };
    }

    let scheduledUtcIso: string;
    try {
      scheduledUtcIso = localDateTimeToUtcIso(input.scheduled_local_at, input.timezone);
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "Data/hora local inválida para agendamento.",
      };
    }

    const { data: postRaw } = await ctx.supabase
      .from("marketing_posts")
      .select(
        "id, organization_id, entry_kind, brand_id, title, content, targets, status, revision, approved_revision, approval_required, approved_by, media_items, target_overrides",
      )
      .eq("organization_id", ctx.organizationId)
      .eq("id", input.post_id)
      .maybeSingle();

    if (!postRaw || (postRaw as MarketingPostRow).organization_id !== ctx.organizationId) {
      return {
        ok: false,
        error: "Postagem não encontrada nesta empresa.",
      };
    }

    const post = postRaw as Pick<
      MarketingPostRow,
      | "id"
      | "organization_id"
      | "entry_kind"
      | "brand_id"
      | "title"
      | "content"
      | "targets"
      | "status"
      | "revision"
      | "approved_revision"
      | "approved_by"
      | "media_items"
      | "target_overrides"
      | "approval_required"
    >;

    if (input.expected_revision !== undefined && input.expected_revision !== post.revision) {
      return {
        ok: false,
        code: "REVISION_CONFLICT",
        error: `Conflito de revisão: esperada ${input.expected_revision}, mas a postagem está na revisão ${post.revision}.`,
        current_revision: post.revision,
        approved_revision: post.approved_revision,
      };
    }

    // TRAVA CRÍTICA DE SEGURANÇA: o Hermes NUNCA pode publicar ou agendar sem a revisão atual aprovada!
    if (
      post.status !== "approved" ||
      post.approved_revision === null ||
      post.approved_revision !== post.revision
    ) {
      return {
        ok: false,
        code: "APPROVAL_REQUIRED_FOR_CURRENT_REVISION",
        error: `Agendamento bloqueado por governança: a revisão atual (${post.revision}) da postagem está com status '${post.status}' e revisão aprovada '${post.approved_revision ?? "nenhuma"}'. Solicite aprovação humana com crm_marketing_solicitar_aprovacao e aguarde um aprovador aprovar a revisão ${post.revision} antes de agendar.`,
        post_id: post.id,
        current_status: post.status,
        current_revision: post.revision,
        approved_revision: post.approved_revision,
      };
    }

    if (post.entry_kind !== "post") {
      return {
        ok: false,
        error: "Apenas itens do tipo 'post' podem ser agendados nas redes sociais.",
      };
    }

    const targetsSalvos = Array.isArray(post.targets)
      ? (post.targets as Array<Record<string, unknown>>)
      : [];
    if (targetsSalvos.length === 0) {
      return {
        ok: false,
        error: "A postagem não possui destinos sociais selecionados.",
      };
    }

    const bloqueio = await impedimentoDaMarca(ctx.supabase, ctx.organizationId, post.brand_id, "programar", {
      userId: post.approved_by,
    });
    if (bloqueio) return { ok: false, code: "BRAND_APPROVAL_REQUIRED", error: bloqueio };
    const midias = z.array(mediaReferenceSchema).safeParse(post.media_items);
    const variantes = z.record(z.string(), targetOverrideSchema).safeParse(post.target_overrides);
    if (!midias.success || !variantes.success) {
      return { ok: false, code: "INVALID_MEDIA", error: "Confira os anexos da revisão antes de agendar." };
    }
    try {
      await validateDriveMediaReferences(ctx.supabase, ctx.organizationId, [
        ...midias.data, ...Object.values(variantes.data).flatMap((v) => v.media_items ?? []),
      ], post.brand_id);
    } catch (err) {
      return { ok: false, code: "INVALID_MEDIA", error: err instanceof Error ? err.message : DRIVE_ONLY_MESSAGE };
    }
    // Revalida que todos os destinos permanecem autorizados para esta empresa no momento do agendamento
    const destinosAtivos = await carregarDestinosSociaisAutorizadosDaOrg({
      supabase: ctx.supabase,
      organizationId: ctx.organizationId,
      role: ctx.role,
      actorUserId,
      brandId: post.brand_id,
    });
    const chavesAtivas = new Map<string, DestinoSocialAutorizadoEnxuto>(
      destinosAtivos.map((d) => [`${d.connection_id}:${d.destination_id}`, d] as const),
    );
    for (const t of targetsSalvos) {
      const chave = `${String(t.connection_id ?? "")}:${String(t.destination_id ?? "")}`;
      const autorizado = chavesAtivas.get(chave);
      if (!autorizado || autorizado.provider !== t.provider || autorizado.network !== t.platform) {
        return {
          ok: false,
          code: "UNAUTHORIZED_DESTINATION",
          error: `Agendamento bloqueado: o destino '${String(t.destination_id ?? "")}' não está autorizado para esta empresa ou sua conexão foi revogada.`,
        };
      }
    }

    // Uma aprovação anterior pode ter uma combinação que o publicador de fotos recusa.
    // Reutilize a validação do editor sobre a revisão gravada, inclusive a variação de cada conta.
    const revisao = draftSchema.safeParse(post);
    if (!revisao.success) {
      return { ok: false, code: "INVALID_MEDIA", error: "Confira os anexos da revisão antes de agendar." };
    }
    try {
      await validarFotosInstagram(ctx.supabase, ctx.organizationId, revisao.data);
    } catch (err) {
      return {
        ok: false, code: "INVALID_MEDIA",
        error: err instanceof Error ? err.message : "Confira os anexos da revisão antes de agendar.",
      };
    }
    const scheduledLocalNormalizado = utcIsoToLocalDateTime(scheduledUtcIso, input.timezone);

    const { data: agendadoRaw, error: erroRpc } = await ctx.supabase.rpc("fn_marketing_command", {
      p_org: ctx.organizationId,
      p_actor: actorUserId,
      p_id: post.id,
      p_command: "schedule",
      p_revision: post.revision,
      p_payload: {
        scheduled_for: scheduledUtcIso,
        scheduled_timezone: input.timezone,
        scheduled_local_at: scheduledLocalNormalizado,
      },
    });

    if (erroRpc || !agendadoRaw) {
      return {
        ok: false,
        error: `Falha ao agendar postagem aprovada: ${erroRpc?.message ?? "sem retorno"}`,
      };
    }

    const { data: deliveriesRaw } = await ctx.supabase
      .from("marketing_deliveries")
      .select("id, platform, destination_id, status, scheduled_for")
      .eq("organization_id", ctx.organizationId)
      .eq("post_id", post.id)
      .eq("revision", post.revision);

    const deliveries = (deliveriesRaw ?? []) as Array<{
      id: string;
      platform: string;
      destination_id: string;
      status: string;
      scheduled_for: string | null;
    }>;

    void audit({
      action: "marketing.post_scheduled",
      actorUserId,
      actorApiTokenId,
      organizationId: ctx.organizationId,
      resourceType: "marketing_post",
      resourceId: post.id,
      requestId: ctx.requestId,
      bypassedRls: true,
      metadata: {
        revision: post.revision,
        scheduled_for: scheduledUtcIso,
        scheduled_timezone: input.timezone,
        deliveries_count: deliveries.length,
      },
    });

    const agendado = agendadoRaw as MarketingPostRow;
    return {
      ok: true,
      post_id: agendado.id,
      status: agendado.status,
      revision: agendado.revision,
      approved_revision: agendado.approved_revision,
      scheduled_for_utc: scheduledUtcIso,
      scheduled_local_at: scheduledLocalNormalizado,
      timezone: input.timezone,
      deliveries_queued: deliveries.length,
      deliveries: deliveries.map((d) => ({
        id: d.id,
        network: d.platform,
        network_label: getNetworkLabel(d.platform),
        destination_id: d.destination_id,
        status: d.status,
      })),
    };
  },
};

// ─── 6. crm_marketing_diagnosticar_entregas_e_metricas (READ) ────────────────

const diagnosticarEntregasEMetricasShape = {
  post_id: z
    .string()
    .uuid()
    .optional()
    .describe("ID opcional de uma postagem específica em marketing_posts."),
  campaign_id: z
    .string()
    .uuid()
    .optional()
    .describe("ID opcional de uma campanha editorial em marketing_campaigns."),
  days: z
    .number()
    .int()
    .min(1)
    .max(90)
    .default(30)
    .describe("Janela de dias para consulta quando post_id não é informado."),
  only_failures: z
    .boolean()
    .default(false)
    .describe("Se verdadeiro, filtra entregas apenas com falha ou aguardando reconciliação."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(50)
    .default(20)
    .describe("Máximo de entregas detalhadas retornadas para manter contexto enxuto."),
};

interface DeliveryRowDiagnostico {
  id: string;
  organization_id: string;
  post_id: string;
  revision: number;
  connection_id: string | null;
  destination_id: string;
  platform: string;
  provider: string;
  status: string;
  attempt_count: number;
  max_attempts: number;
  next_retry_at: string | null;
  remote_id: string | null;
  remote_url: string | null;
  last_error: string | null;
  last_http_status: number | null;
  last_outcome: string | null;
  scheduled_for: string | null;
  published_at: string | null;
  reconciled_at: string | null;
  updated_at: string;
}

interface DeliveryAttemptRow {
  delivery_id: string;
  attempt_number: number;
  outcome: string;
  http_status: number | null;
  error_code: string | null;
  error_message: string | null;
  finished_at: string | null;
}

interface MetricSnapshotRow {
  id: string;
  organization_id: string;
  scope_kind: "delivery" | "account_daily";
  post_id: string | null;
  delivery_id: string | null;
  remote_destination_id: string | null;
  network: string;
  snapshot_date: string;
  impressions: number | null;
  reach: number | null;
  views: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  saves: number | null;
  clicks: number | null;
  followers: number | null;
  followers_delta: number | null;
  engagement_rate: number | null;
}

function diagnosticarEntregaIndividual(
  delivery: DeliveryRowDiagnostico,
  ultimaTentativa?: DeliveryAttemptRow,
): { diagnosis: string; recommended_action: string } {
  const httpStatus = delivery.last_http_status ?? ultimaTentativa?.http_status ?? null;

  if (
    delivery.status === "awaiting_reconciliation" ||
    delivery.last_outcome === "unknown" ||
    (delivery.status === "failed" && Boolean(delivery.remote_id))
  ) {
    return {
      diagnosis:
        "Estado remoto ambíguo após tempo esgotado ou falha de rede; pode já ter sido publicado no conector.",
      recommended_action:
        "NÃO reenvie manualmente agora para evitar postagem duplicada. Aguarde ou acione a reconciliação da entrega antes de repetir.",
    };
  }

  if (delivery.status === "published") {
    return {
      diagnosis: "Publicação concluída e confirmada na rede de destino.",
      recommended_action: "Nenhuma ação corretiva necessária.",
    };
  }

  if (delivery.status === "queued") {
    return {
      diagnosis: "Entrega aguardando janela agendada na fila do worker.",
      recommended_action: "Aguardar horário programado de envio.",
    };
  }

  if (delivery.status === "sending") {
    return {
      diagnosis: "Entrega em processamento pelo worker de publicação.",
      recommended_action: "Aguardar conclusão da tentativa em andamento.",
    };
  }

  if (delivery.status === "cancelled") {
    return {
      diagnosis: "Entrega cancelada antes da publicação.",
      recommended_action: "Se desejar publicar, crie nova revisão, aprove e reagende.",
    };
  }

  if (httpStatus === 401 || httpStatus === 403) {
    return {
      diagnosis:
        "Credencial expirada ou escopo insuficiente na conexão social para publicar nesta conta.",
      recommended_action:
        "Solicitar ao administrador a revalidação da conexão social e dos escopos da conta antes de reagendar.",
    };
  }

  if (httpStatus === 429) {
    return {
      diagnosis: "Limite temporário de requisições atingido na rede social ou conector.",
      recommended_action: delivery.next_retry_at
        ? `Aguardar nova tentativa automática agendada para ${delivery.next_retry_at}.`
        : "Reagendar para um horário mais espaçado.",
    };
  }

  if (httpStatus === 400 || httpStatus === 422) {
    return {
      diagnosis: `Conteúdo ou mídia rejeitado pela validação da rede (${truncarTextoEnxuto(delivery.last_error, 140) ?? "parâmetros inválidos"}).`,
      recommended_action:
        "Ajustar texto/mídia no rascunho com crm_marketing_criar_ou_adaptar_rascunho respeitando a matriz de capacidades, aprovar a nova revisão e reagendar.",
    };
  }

  return {
    diagnosis: truncarTextoEnxuto(delivery.last_error, 180) ?? "Falha operacional no envio.",
    recommended_action:
      delivery.attempt_count < delivery.max_attempts && delivery.next_retry_at
        ? `Nova tentativa automática prevista para ${delivery.next_retry_at}.`
        : "Verificar saúde da conexão social e reconciliar antes de reprocessar a entrega.",
  };
}

function somarCampoMetricaPreservandoNull(
  snapshots: ReadonlyArray<MetricSnapshotRow>,
  campo:
    | "impressions"
    | "reach"
    | "views"
    | "likes"
    | "comments"
    | "shares"
    | "saves"
    | "clicks"
    | "followers"
    | "followers_delta",
): number | null {
  let soma = 0;
  let temValorReal = false;
  for (const s of snapshots) {
    const v = s[campo];
    if (typeof v === "number" && Number.isFinite(v)) {
      soma += v;
      temValorReal = true;
    }
  }
  return temValorReal ? soma : null;
}

function mediaEngagementPreservandoNull(
  snapshots: ReadonlyArray<MetricSnapshotRow>,
): number | null {
  let soma = 0;
  let contagem = 0;
  for (const s of snapshots) {
    const v = s.engagement_rate;
    if (typeof v === "number" && Number.isFinite(v)) {
      soma += v;
      contagem += 1;
    }
  }
  if (contagem === 0) return null;
  return Number((soma / contagem).toFixed(4));
}

export const crmMarketingDiagnosticarEntregasEMetricas: McpToolDefinition<
  typeof diagnosticarEntregasEMetricasShape
> = {
  name: "crm_marketing_diagnosticar_entregas_e_metricas",
  description:
    "Consulta entregas por postagem, campanha ou período, falhas e próxima ação. Resume métricas reais; indisponíveis permanecem null.",
  inputSchema: diagnosticarEntregasEMetricasShape,
  category: "read",
  requiresRole: "manager",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    let postIdsFiltro: string[] | null = null;
    let resumoPostUnico: Record<string, unknown> | null = null;

    if (input.post_id) {
      const { data: postRaw } = await ctx.supabase
        .from("marketing_posts")
        .select(
          "id, organization_id, title, status, revision, approved_revision, scheduled_for, updated_at",
        )
        .eq("organization_id", ctx.organizationId)
        .eq("id", input.post_id)
        .maybeSingle();

      if (!postRaw || (postRaw as { organization_id: string }).organization_id !== ctx.organizationId) {
        return {
          ok: false,
          error: "Postagem não encontrada nesta empresa.",
        };
      }
      postIdsFiltro = [input.post_id];
      resumoPostUnico = postRaw as Record<string, unknown>;
    } else if (input.campaign_id) {
      const { data: campRaw } = await ctx.supabase
        .from("marketing_campaigns")
        .select("id, organization_id, name, status")
        .eq("organization_id", ctx.organizationId)
        .eq("id", input.campaign_id)
        .maybeSingle();

      if (!campRaw || (campRaw as { organization_id: string }).organization_id !== ctx.organizationId) {
        return {
          ok: false,
          error: "Campanha editorial não encontrada nesta empresa.",
        };
      }

      const { data: postsCamp } = await ctx.supabase
        .from("marketing_posts")
        .select("id")
        .eq("organization_id", ctx.organizationId)
        .eq("campaign_id", input.campaign_id)
        .limit(200);

      postIdsFiltro = ((postsCamp ?? []) as Array<{ id: string }>).map((p) => p.id);
    }

    const cutoffMs = Date.now() - input.days * 24 * 60 * 60 * 1000;
    const cutoffIso = new Date(cutoffMs).toISOString();
    const cutoffDate = cutoffIso.slice(0, 10);

    let entregas: DeliveryRowDiagnostico[] = [];
    if (postIdsFiltro !== null && postIdsFiltro.length === 0) {
      entregas = [];
    } else {
      let queryDeliveries = ctx.supabase
        .from("marketing_deliveries")
        .select(
          "id, organization_id, post_id, revision, connection_id, destination_id, platform, provider, status, attempt_count, next_retry_at:next_attempt_at, remote_id, remote_url:permalink, last_error:error, scheduled_for, published_at:confirmed_at, reconciled_at:last_checked_at, updated_at",
        )
        .eq("organization_id", ctx.organizationId)
        .order("updated_at", { ascending: false })
        .limit(input.limit);

      if (postIdsFiltro) {
        queryDeliveries = queryDeliveries.in("post_id", postIdsFiltro);
      } else {
        queryDeliveries = queryDeliveries.gte("created_at", cutoffIso);
      }

      if (input.only_failures) {
        queryDeliveries = queryDeliveries.in("status", ["failed", "awaiting_reconciliation"]);
      }

      const { data: delivRaw, error: deliveryError } = await queryDeliveries;
      if (deliveryError) return { ok: false, error: "Não foi possível consultar as entregas. Verifique o esquema do Marketing e a conexão com o banco." };
      entregas = ((delivRaw ?? []) as DeliveryRowDiagnostico[]).filter(
        (d) => d.organization_id === ctx.organizationId,
      );
    }

    const idsComProblema = entregas
      .filter(
        (d) =>
          d.status === "failed" ||
          d.status === "awaiting_reconciliation" ||
          d.last_outcome === "unknown",
      )
      .map((d) => d.id);

    const ultimaTentativaPorDelivery = new Map<string, DeliveryAttemptRow>();
    if (idsComProblema.length > 0) {
      const { data: attemptsRaw } = await ctx.supabase
        .from("marketing_delivery_attempts")
        .select(
          "delivery_id, attempt_number:attempt_no, outcome, http_status, error_code, error_message, finished_at:created_at",
        )
        .eq("organization_id", ctx.organizationId)
        .in("delivery_id", idsComProblema)
        .order("attempt_no", { ascending: false })
        .limit(100);

      for (const att of (attemptsRaw ?? []) as DeliveryAttemptRow[]) {
        if (!ultimaTentativaPorDelivery.has(att.delivery_id)) {
          ultimaTentativaPorDelivery.set(att.delivery_id, att);
        }
      }
    }

    const contagemPorStatus: Record<string, number> = {};
    const entregasDiagnosticadas = entregas.map((d) => {
      contagemPorStatus[d.status] = (contagemPorStatus[d.status] ?? 0) + 1;
      const ultima = ultimaTentativaPorDelivery.get(d.id);
      const diag = diagnosticarEntregaIndividual(d, ultima);
      return {
        delivery_id: d.id,
        post_id: d.post_id,
        revision: d.revision,
        network: d.platform,
        network_label: getNetworkLabel(d.platform),
        provider_role: ehProvedorValido(d.provider)
          ? papelDoProvedor(d.provider)
          : "Conector social",
        destination_id: d.destination_id,
        status: d.status,
        attempt_count: d.attempt_count,
        max_attempts: d.max_attempts,
        remote_id: d.remote_id,
        remote_url: d.remote_url,
        scheduled_for: d.scheduled_for,
        published_at: d.published_at,
        last_http_status: d.last_http_status ?? ultima?.http_status ?? null,
        last_error: truncarTextoEnxuto(d.last_error ?? ultima?.error_message, 180),
        diagnosis: diag.diagnosis,
        recommended_action: diag.recommended_action,
      };
    });

    // Consulta de métricas reais (preservando null quando indisponível!)
    let snapshotsBrutos: MetricSnapshotRow[] = [];
    if (postIdsFiltro !== null && postIdsFiltro.length === 0) {
      snapshotsBrutos = [];
    } else {
      let queryMetrics = ctx.supabase
        .from("marketing_metric_snapshots")
        .select(
          "id, organization_id, scope_kind, delivery_id, remote_destination_id:destination_grant_id, network, snapshot_date, impressions, reach, views, likes, comments, shares, saves, clicks, followers, followers_delta, engagement_rate",
        )
        .eq("organization_id", ctx.organizationId)
        .order("snapshot_date", { ascending: false })
        .limit(200);

      if (postIdsFiltro) {
        queryMetrics = queryMetrics.in("delivery_id", entregas.map((delivery) => delivery.id));
      } else {
        queryMetrics = queryMetrics.gte("snapshot_date", cutoffDate);
      }

      const { data: snapRaw, error: metricsError } = await queryMetrics;
      if (metricsError) return { ok: false, error: "Não foi possível consultar as métricas do Marketing." };
      snapshotsBrutos = ((snapRaw ?? []) as MetricSnapshotRow[]).filter(
        (s) => s.organization_id === ctx.organizationId,
      );
    }

    // Deduplica mantendo apenas a fotografia mais recente por origem medida
    const maisRecentePorChave = new Map<string, MetricSnapshotRow>();
    for (const snap of snapshotsBrutos) {
      const chaveFonte =
        snap.scope_kind === "delivery"
          ? `post:${snap.delivery_id ?? snap.post_id ?? snap.id}:${snap.network}`
          : `account:${snap.remote_destination_id ?? snap.id}:${snap.network}`;
      if (!maisRecentePorChave.has(chaveFonte)) {
        maisRecentePorChave.set(chaveFonte, snap);
      }
    }
    const snapshotsUnicos = [...maisRecentePorChave.values()];
    const snapshotsPosts = snapshotsUnicos.filter((s) => s.scope_kind === "delivery");
    const snapshotsContas = snapshotsUnicos.filter((s) => s.scope_kind === "account_daily");
    const basePostOuUnica = snapshotsPosts.length > 0 ? snapshotsPosts : snapshotsUnicos;

    const metricasAgregadas = {
      impressions: somarCampoMetricaPreservandoNull(basePostOuUnica, "impressions"),
      reach: somarCampoMetricaPreservandoNull(basePostOuUnica, "reach"),
      views: somarCampoMetricaPreservandoNull(basePostOuUnica, "views"),
      likes: somarCampoMetricaPreservandoNull(basePostOuUnica, "likes"),
      comments: somarCampoMetricaPreservandoNull(basePostOuUnica, "comments"),
      shares: somarCampoMetricaPreservandoNull(basePostOuUnica, "shares"),
      saves: somarCampoMetricaPreservandoNull(basePostOuUnica, "saves"),
      clicks: somarCampoMetricaPreservandoNull(basePostOuUnica, "clicks"),
      engagement_rate: mediaEngagementPreservandoNull(basePostOuUnica),
      followers: somarCampoMetricaPreservandoNull(
        snapshotsContas.length > 0 ? snapshotsContas : snapshotsUnicos,
        "followers",
      ),
      followers_delta: somarCampoMetricaPreservandoNull(
        snapshotsContas.length > 0 ? snapshotsContas : snapshotsUnicos,
        "followers_delta",
      ),
    };

    const camposIndisponiveis = Object.entries(metricasAgregadas)
      .filter(([, valor]) => valor === null)
      .map(([chave]) => chave);

    return {
      ok: true,
      post: resumoPostUnico,
      deliveries_summary: {
        total_returned: entregasDiagnosticadas.length,
        by_status: contagemPorStatus,
      },
      deliveries: entregasDiagnosticadas,
      metrics_summary: {
        measured_sources_count: snapshotsUnicos.length,
        latest_snapshot_date: snapshotsUnicos[0]?.snapshot_date ?? null,
        totals: metricasAgregadas,
        unavailable_metrics: camposIndisponiveis,
        honesty_note:
          "Valores nulos (null) indicam indicadores ainda não coletados ou não disponibilizados pela rede/conector; nunca os substitua por zero nem invente estimativas.",
      },
    };
  },
};

// ─── Ponte de Governança para `crm_estudio_create_or_publish_content` ────────

export interface GovernarPublicacaoEstudioInput {
  ctx: McpContext;
  title?: string;
  content?: string;
  estudioAssetId?: string;
  registeredAssetId?: string;
  mediaItems: ReadonlyArray<{ type: "video" | "image"; url: string }>;
  targets: ReadonlyArray<{
    platform: string;
    account_id: string;
    youtube_title?: string;
    instagram_content_type?: string;
  }>;
  scheduledFor?: string;
}

export type GovernarPublicacaoEstudioResultado =
  | {
      mode: "blocked";
      response: Record<string, unknown>;
    }
  | {
      mode: "governed_in_marketing_posts";
      response: Record<string, unknown>;
    }
  ;

/** A ferramenta do Estúdio registra a solicitação para revisão humana. */
export async function governarPublicacaoSocialDoEstudio(
  params: GovernarPublicacaoEstudioInput,
): Promise<GovernarPublicacaoEstudioResultado> {
  const {
    ctx,
    title,
    content,
    estudioAssetId,
    registeredAssetId,
    mediaItems,
    targets,
    scheduledFor,
  } = params;
  const { actorUserId, actorApiTokenId } = atorDoContexto(ctx);

  if (await isMarketingDriveMode(ctx.supabase, ctx.organizationId)) {
    return { mode: "blocked", response: { ok: false, code: "DRIVE_ONLY", error: DRIVE_ONLY_MESSAGE } };
  }
  const destinosAutorizados = await carregarDestinosSociaisAutorizadosDaOrg({
    supabase: ctx.supabase,
    organizationId: ctx.organizationId,
    role: ctx.role,
    actorUserId,
  });
  let marcaDoDestino: string | null = null;

  const tituloBase =
    title?.trim() ||
    targets.find((t) => t.youtube_title?.trim())?.youtube_title?.trim() ||
    truncarTextoEnxuto(content, 80) ||
    "Publicação do Estúdio";
  const conteudoBase = content ?? "";

  // Mapeia destinos solicitados contra os grants autorizados da empresa
  const targetsMapeados: PostTargetSelection[] = [];
  const overridesMapeados: Record<string, PostTargetOverride> = {};
  let todosDestinosTemGrant = true;

  for (const t of targets) {
    const redeNorm = t.platform.trim().toLowerCase();
    const encontrados = destinosAutorizados.filter(
      (d) =>
        (d.destination_id === t.account_id || d.grant_id === t.account_id) &&
        d.network === redeNorm,
    );
    const grantCorrespondente = encontrados.length === 1 ? encontrados[0] : undefined;
    if (!grantCorrespondente) {
      todosDestinosTemGrant = false;
      continue;
    }

    if (grantCorrespondente.brand_id) {
      if (marcaDoDestino && marcaDoDestino !== grantCorrespondente.brand_id) {
        return { mode: "blocked", response: { ok: false, code: "BRAND_MISMATCH",
          error: "Separe os destinos de marcas diferentes em publicações distintas." } };
      }
      marcaDoDestino = grantCorrespondente.brand_id;
    }
    const contentTypeNorm = t.instagram_content_type?.trim().toLowerCase();
    const contentTypeValido: PostTargetSelection["content_type"] =
      contentTypeNorm === "reels" || contentTypeNorm === "reel"
        ? "reel"
        : contentTypeNorm === "story" || contentTypeNorm === "stories"
          ? "story"
          : contentTypeNorm === "feed"
            ? "feed"
            : undefined;

    targetsMapeados.push({
      grant_id: grantCorrespondente.grant_id,
      connection_id: grantCorrespondente.connection_id,
      destination_id: grantCorrespondente.destination_id,
      platform: grantCorrespondente.network,
      provider: grantCorrespondente.provider,
      account_type: grantCorrespondente.account_type,
      canonical_identity_key: grantCorrespondente.canonical_identity_key,
      ...(grantCorrespondente.native_target_override
        ? { native_target: grantCorrespondente.native_target_override }
        : {}),
      ...(contentTypeValido ? { content_type: contentTypeValido } : {}),
    });

    if (t.youtube_title?.trim()) {
      overridesMapeados[`${grantCorrespondente.connection_id}:${grantCorrespondente.destination_id}`] =
        {
          custom_title: t.youtube_title.trim().slice(0, 200),
        };
    }
  }

  const marcaCtx = await carregarContextoMarcaDaEmpresa(ctx.supabase, ctx.organizationId, marcaDoDestino);
  if (marcaCtx.brandNotFound || marcaCtx.consultaFalhou) {
    return { mode: "blocked", response: { ok: false, code: "BRAND_UNAVAILABLE",
      error: "Não foi possível confirmar as regras da marca desta conta." } };
  }
  const termosViolados = detectarTermosProibidosDaMarca(
    [tituloBase, conteudoBase, ...targets.map((t) => t.youtube_title)],
    marcaCtx.forbiddenTerms,
  );
  if (termosViolados.length > 0) {
    return {
      mode: "blocked",
      response: {
        ok: false,
        code: "FORBIDDEN_BRAND_TERMS",
        error: `Publicação bloqueada: o conteúdo contém termo(s) proibido(s) pela marca (${termosViolados.join(", ")}).`,
        forbidden_terms_found: termosViolados,
      },
    };
  }

  const midiasGovernadas: MarketingMediaReference[] = mediaItems.map((m, idx) => {
    if (idx === 0 && registeredAssetId) {
      return {
        type: m.type,
        asset_id: registeredAssetId,
        order: idx,
      };
    }
    return {
      type: m.type,
      ...(isSafePublicHttpsMediaUrl(m.url) ? { url: m.url } : {}),
      ...(estudioAssetId && idx === 0 ? { estudio_export_ref: estudioAssetId } : {}),
      order: idx,
    };
  });

  // Se qualquer item ficou sem referência segura (ex.: URL assinada interna sem storage_path), recusa se exigir aprovação
  const midiasValidas = midiasGovernadas.filter((m) => mediaReferenceSchema.safeParse(m).success);
  const fusoPadrao = "America/Sao_Paulo";
  const localSugerido =
    scheduledFor && !Number.isNaN(new Date(scheduledFor).getTime())
      ? utcIsoToLocalDateTime(new Date(scheduledFor).toISOString(), fusoPadrao)
      : null;

  // Agent tools prepare drafts/review; only an authorized human approves and schedules.
  { // AI tooling always hands the prepared publication to human review.
    const payloadGovernado = {
      entry_kind: "post" as const,
      brand_id: marcaCtx.effectiveBrand?.id ?? null,
      campaign_id: null,
      assignee_user_id: null,
      due_at: null,
      title: tituloBase.slice(0, 180),
      content: conteudoBase,
      media_items: midiasValidas,
      targets: todosDestinosTemGrant ? targetsMapeados : [],
      target_overrides: todosDestinosTemGrant ? overridesMapeados : {},
      crosspost_policy: "explicit_only" as const,
      tags: ["estudio"],
      approval_required: true,
      scheduled_timezone: fusoPadrao,
      scheduled_local_at: localSugerido,
    };

    if (!midiasValidas.length || midiasValidas.length !== mediaItems.length) {
      return {
        mode: "blocked",
        response: {
          ok: false,
          code: "APPROVAL_REQUIRED",
          error:
            "A marca desta empresa exige aprovação humana e as URLs de mídia informadas não são públicas/seguras. Use ativos da biblioteca ou crm_marketing_criar_ou_adaptar_rascunho.",
        },
      };
    }

    const { data: criadoRaw, error: erroCreate } = await ctx.supabase.rpc(
      "fn_marketing_command",
      {
        p_org: ctx.organizationId,
        p_actor: actorUserId,
        p_id: null,
        p_command: "create",
        p_revision: null,
        p_payload: payloadGovernado,
      },
    );

    if (erroCreate || !criadoRaw) {
      return {
        mode: "blocked",
        response: {
          ok: false,
          code: "APPROVAL_GOVERNANCE_ERROR",
          error: `A marca exige aprovação humana antes de publicar e não foi possível registrar o rascunho governado: ${erroCreate?.message ?? "falha transacional"}.`,
        },
      };
    }

    const criado = criadoRaw as MarketingPostRow;
    if (!criado.id || (criado.organization_id && criado.organization_id !== ctx.organizationId) ||
        !Number.isSafeInteger(criado.revision) || criado.revision < 1 || criado.status !== "draft") {
      return { mode: "blocked", response: { ok: false, error: "Confira o rascunho no Marketing antes de repetir a operação." } };
    }
    let statusFinal: MarketingPostRow["status"] = criado.status;

    if (todosDestinosTemGrant && targetsMapeados.length > 0) {
      const { data: emRevisaoRaw, error: erroRev } = await ctx.supabase.rpc(
        "fn_marketing_command",
        {
          p_org: ctx.organizationId,
          p_actor: actorUserId,
          p_id: criado.id,
          p_command: "review",
          p_revision: criado.revision,
          p_payload: {},
        },
      );
      if (!erroRev && emRevisaoRaw) {
        const recebido = emRevisaoRaw as MarketingPostRow;
        if (recebido.id === criado.id && recebido.revision === criado.revision && recebido.status === "review" &&
            (!recebido.organization_id || recebido.organization_id === ctx.organizationId)) statusFinal = recebido.status;
      }
    }

    void audit({
      action:
        statusFinal === "review" ? "marketing.post_submitted_for_review" : "marketing.post_created",
      actorUserId,
      actorApiTokenId,
      organizationId: ctx.organizationId,
      resourceType: "marketing_post",
      resourceId: criado.id,
      requestId: ctx.requestId,
      bypassedRls: true,
      metadata: {
        origin: "crm_estudio_create_or_publish_content",
        status: statusFinal,
        revision: criado.revision,
        approval_required: true,
        requested_scheduled_for: scheduledFor ?? null,
      },
    });

    return {
      mode: "governed_in_marketing_posts",
      response: {
        ok: statusFinal === "review",
        action: statusFinal === "review" ? "queued_for_approval" : "draft",
        approval_required: true,
        post_id: criado.id,
        status: statusFinal,
        revision: criado.revision,
        approved_revision: null,
        scheduled_for_requested: scheduledFor ?? null,
        message:
          statusFinal === "review"
            ? "A marca desta empresa exige aprovação humana antes da publicação social. O conteúdo foi registrado e enviado para revisão humana; após aprovado, agende com crm_marketing_agendar_postagem_aprovada."
            : "O rascunho foi salvo. Confira os destinos e a solicitação de aprovação em Marketing antes de prosseguir.",
      },
    };
  }

}

export const TOOLS_HANDLER_MARKETING_HERMES: McpToolDefinition[] = [
  crmMarketingContextoMarcaEContas as unknown as McpToolDefinition,
  crmMarketingPlanejarCampanha as unknown as McpToolDefinition,
  crmMarketingCriarOuAdaptarRascunho as unknown as McpToolDefinition,
  crmMarketingSolicitarAprovacao as unknown as McpToolDefinition,
  crmMarketingAgendarPostagemAprovada as unknown as McpToolDefinition,
  crmMarketingDiagnosticarEntregasEMetricas as unknown as McpToolDefinition,
];

// Referência explícita à matriz compartilhada para garantir conformidade estrita de importação
export const MARKETING_HERMES_CAPABILITY_MATRIX_COUNT = MARKETING_CAPABILITY_MATRIX.length;
