import { randomUUID } from "node:crypto";
import type * as AiSdkModule from "ai";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
const modo = vi.hoisted(() => ({ MARKETING_PUBLICATION_FLOW: "editorial" }));
vi.mock("@/lib/env", () => ({ env: modo }));

const {
  auditMock,
  publicarMidiaCanaisSociaisCrmMock,
  generateTextSpy,
  streamTextSpy,
} = vi.hoisted(() => ({
  auditMock: vi.fn(),
  publicarMidiaCanaisSociaisCrmMock: vi.fn(),
  generateTextSpy: vi.fn(),
  streamTextSpy: vi.fn(),
}));

vi.mock("@/lib/audit", () => ({
  audit: auditMock,
}));

vi.mock("@/lib/channels/social/publicacao", () => ({
  consultarStatusPostCrm: vi.fn(),
  listarContasPublicacaoCrm: vi.fn(async () => ({ connected: true, accounts: [] })),
  publicarMidiaCanaisSociaisCrm: publicarMidiaCanaisSociaisCrmMock,
}));

vi.mock("ai", async (importOriginal) => {
  const real = await importOriginal<typeof AiSdkModule>();
  return {
    ...real,
    generateText: generateTextSpy,
    streamText: streamTextSpy,
  };
});

import { MARKETING_PROVIDERS } from "@/lib/channels/marketing/contracts";
import {
  MARKETING_HERMES_TOOL_IDS as SQUAD_HERMES_TOOL_IDS,
  enrichSpecialistPromptWithMarketingHermes,
  mergeMarketingHermesToolsForSpecialist,
} from "@/lib/maestro/provision-squad";
import { ehSelecionavelPeloAgente, selectPublishableToolIdsForSpecialist } from "@/lib/maestro/specialists";
import { TOOL_CATALOG } from "@/lib/mcp/tools/catalog";
import { crmEstudioCreateOrPublishContent } from "@/lib/mcp/tools/maestro-crescimento-marketing";
import {
  MARKETING_HERMES_TOOL_IDS,
  crmMarketingAgendarPostagemAprovada,
  crmMarketingContextoMarcaEContas,
  crmMarketingCriarOuAdaptarRascunho,
  crmMarketingDiagnosticarEntregasEMetricas,
  crmMarketingPlanejarCampanha,
  crmMarketingSolicitarAprovacao,
} from "@/lib/mcp/tools/marketing-hermes";
import type { McpContext } from "@/lib/mcp/types";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
const USER_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const USER_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

const BRAND_A = "31111111-1111-4111-8111-111111111111";
const BRAND_B = "32222222-2222-4222-8222-222222222222";

const CONN_PRIMARY_A = "41111111-1111-4111-8111-111111111111";
const CONN_COMPLEMENT_A = "41111111-1111-4111-8111-111111111112";
const CONN_PRIMARY_B = "42222222-2222-4222-8222-222222222222";

const DEST_IG_A_UUID = "51111111-1111-4111-8111-111111111111";
const DEST_YT_A_UUID = "51111111-1111-4111-8111-111111111112";
const DEST_FB_PRIMARY_A_UUID = "51111111-1111-4111-8111-111111111113";
const DEST_FB_COMPLEMENT_A_UUID = "51111111-1111-4111-8111-111111111114";
const DEST_IG_B_UUID = "52222222-2222-4222-8222-222222222222";

const GRANT_IG_A = "61111111-1111-4111-8111-111111111111";
const GRANT_YT_A = "61111111-1111-4111-8111-111111111112";
const GRANT_FB_PRIMARY_A = "61111111-1111-4111-8111-111111111113";
const GRANT_FB_COMPLEMENT_A = "61111111-1111-4111-8111-111111111114";
const GRANT_IG_B = "62222222-2222-4222-8222-222222222222";

const ASSET_IMG_A = "71111111-1111-4111-8111-111111111111";
const ASSET_VID_A = "71111111-1111-4111-8111-111111111112";
const ASSET_IMG_B = "72222222-2222-4222-8222-222222222222";

const TEMPLATE_CAMP_A = "81111111-1111-4111-8111-111111111111";
const TEMPLATE_CAMP_B = "82222222-2222-4222-8222-222222222222";

const PROVEDOR_PRINCIPAL = MARKETING_PROVIDERS[0];
const PROVEDOR_COMPLEMENTAR = MARKETING_PROVIDERS[1];

interface InMemoryMarketingDb {
  tables: Record<string, Array<Record<string, unknown>>>;
  selectedColumnsLog: Array<{ table: string; columns: string }>;
  supabase: SupabaseClient;
}

function criarBancoMarketingEmMemoria(): InMemoryMarketingDb {
  const selectedColumnsLog: Array<{ table: string; columns: string }> = [];

  const tables: Record<string, Array<Record<string, unknown>>> = {
    user_organizations: [
      { organization_id: ORG_A, user_id: USER_A, role: "manager", revoked_at: null },
    ],
    organizations: [
      { id: ORG_A, name: "Clínica Aurora", timezone: "America/Sao_Paulo" },
      { id: ORG_B, name: "Imobiliária Horizonte", timezone: "America/Manaus" },
    ],
    organization_brand_identities: [
      {
        organization_id: ORG_A,
        purpose: "Cuidar da saúde preventiva com acolhimento.",
        positioning: "Clínica integrada referência em longevidade.",
        brand_promise: "Atendimento humano com precisão diagnóstica.",
        target_audience: "Adultos 30+ focados em prevenção.",
        archetype: "Cuidador",
        tone_of_voice: "Acolhedor, claro e ético.",
        recommended_vocabulary: ["prevenção", "cuidado individualizado"],
        forbidden_words: ["cura milagrosa", "garantia absoluta"],
        key_differentials: ["Equipe multidisciplinar"],
        flagship_offer: "Check-up Integrado",
        default_cta: "Agende sua avaliação pelo link da bio.",
        approved_at: "2026-10-01T12:00:00.000Z",
      },
      {
        organization_id: ORG_B,
        purpose: "Segredo exclusivo da empresa B",
        forbidden_words: ["termo-empresa-b"],
        approved_at: "2026-10-01T12:00:00.000Z",
      },
    ],
    marketing_brands: [
      {
        id: BRAND_A,
        organization_id: ORG_A,
        name: "Aurora Saúde",
        slug: "aurora-saude",
        description: "Marca oficial da Clínica Aurora",
        tone_of_voice: "Educativo e sereno",
        editorial_pillars: ["Prevenção", "Bastidores clínicos", "Depoimentos éticos"],
        default_ctas: ["Fale com nossa equipe"],
        default_links: [{ label: "Site", url: "https://clinicaaurora.exemplo.br" }],
        utm_defaults: {
          utm_source: "redes_aurora",
          utm_medium: "social_organico",
          utm_campaign_prefix: "aurora",
        },
        forbidden_terms: ["100% garantido", "sem risco"],
        require_approval: true,
        approval_roles: ["manager", "admin"],
        is_default: true,
        created_at: "2026-10-01T10:00:00.000Z",
      },
      {
        id: BRAND_B,
        organization_id: ORG_B,
        name: "Horizonte Prime",
        slug: "horizonte-prime",
        description: "Marca exclusiva da Empresa B",
        tone_of_voice: "Sofisticado",
        editorial_pillars: ["Alto padrão"],
        default_ctas: ["Agende visita"],
        default_links: [],
        utm_defaults: {},
        forbidden_terms: [],
        require_approval: false,
        approval_roles: ["admin"],
        is_default: true,
        created_at: "2026-10-01T10:00:00.000Z",
      },
    ],
    marketing_provider_connections: [
      {
        id: CONN_PRIMARY_A,
        provider: PROVEDOR_PRINCIPAL,
        label: "Conexão Principal Aurora",
        credential_encrypted: "SEGREDO_CIFRADO_JAMAIS_EXPOR_A",
        credential_fingerprint: "fp_secreta_a",
        connection_state: "publish_verified",
        scope_mode: "selected",
        allowed_organization_ids: [ORG_A],
        enabled: true,
      },
      {
        id: CONN_COMPLEMENT_A,
        provider: PROVEDOR_COMPLEMENTAR,
        label: "Conexão Complementar Aurora",
        credential_encrypted: "SEGREDO_CIFRADO_COMPLEMENTAR_A",
        credential_fingerprint: "fp_secreta_comp_a",
        connection_state: "account_connected",
        scope_mode: "selected",
        allowed_organization_ids: [ORG_A],
        enabled: true,
      },
      {
        id: CONN_PRIMARY_B,
        provider: PROVEDOR_PRINCIPAL,
        label: "Conexão Exclusiva Empresa B",
        credential_encrypted: "SEGREDO_CIFRADO_JAMAIS_EXPOR_B",
        credential_fingerprint: "fp_secreta_b",
        connection_state: "publish_verified",
        scope_mode: "selected",
        allowed_organization_ids: [ORG_B],
        enabled: true,
      },
    ],
    marketing_remote_destinations: [
      {
        id: DEST_IG_A_UUID,
        connection_id: CONN_PRIMARY_A,
        provider: PROVEDOR_PRINCIPAL,
        remote_destination_id: "ig_acc_aurora",
        network: "instagram",
        account_type: "business",
        display_name: "Clínica Aurora (@clinicaaurora)",
        handle: "@clinicaaurora",
        canonical_identity_key: "instagram:17841400001",
        remote_status: "ACTIVE",
        health_status: "healthy",
        missing_scopes: [],
      },
      {
        id: DEST_YT_A_UUID,
        connection_id: CONN_PRIMARY_A,
        provider: PROVEDOR_PRINCIPAL,
        remote_destination_id: "yt_ch_aurora",
        network: "youtube",
        account_type: "channel",
        display_name: "TV Aurora Saúde",
        handle: "@tvaurorasaude",
        canonical_identity_key: "youtube:UC_AURORA_01",
        remote_status: "ACTIVE",
        health_status: "healthy",
        missing_scopes: [],
      },
      {
        id: DEST_FB_PRIMARY_A_UUID,
        connection_id: CONN_PRIMARY_A,
        provider: PROVEDOR_PRINCIPAL,
        remote_destination_id: "fb_page_aurora_p1",
        network: "facebook",
        account_type: "page",
        display_name: "Página Aurora (Rota 1)",
        handle: "clinicaaurora",
        canonical_identity_key: "facebook:page:99887766",
        remote_status: "ACTIVE",
        health_status: "healthy",
        missing_scopes: [],
      },
      {
        id: DEST_FB_COMPLEMENT_A_UUID,
        connection_id: CONN_COMPLEMENT_A,
        provider: PROVEDOR_COMPLEMENTAR,
        remote_destination_id: "fb_page_aurora_p2",
        network: "facebook",
        account_type: "page",
        display_name: "Página Aurora (Rota 2)",
        handle: "clinicaaurora",
        canonical_identity_key: "facebook:page:99887766",
        remote_status: "ACTIVE",
        health_status: "healthy",
        missing_scopes: [],
      },
      {
        id: DEST_IG_B_UUID,
        connection_id: CONN_PRIMARY_B,
        provider: PROVEDOR_PRINCIPAL,
        remote_destination_id: "ig_acc_horizonte",
        network: "instagram",
        account_type: "business",
        display_name: "Horizonte Imóveis (@horizonte)",
        handle: "@horizonte",
        canonical_identity_key: "instagram:17841499999",
        remote_status: "ACTIVE",
        health_status: "healthy",
        missing_scopes: [],
      },
    ],
    marketing_destination_grants: [
      {
        id: GRANT_IG_A,
        organization_id: ORG_A,
        connection_id: CONN_PRIMARY_A,
        destination_uuid: DEST_IG_A_UUID,
        remote_destination_id: "ig_acc_aurora",
        brand_id: BRAND_A,
        enabled: true,
        is_preferred_provider: true,
        min_role: "manager",
        allowed_user_ids: null,
        native_target_override: null,
      },
      {
        id: GRANT_YT_A,
        organization_id: ORG_A,
        connection_id: CONN_PRIMARY_A,
        destination_uuid: DEST_YT_A_UUID,
        remote_destination_id: "yt_ch_aurora",
        brand_id: BRAND_A,
        enabled: true,
        is_preferred_provider: true,
        min_role: "manager",
        allowed_user_ids: null,
        native_target_override: null,
      },
      {
        id: GRANT_FB_PRIMARY_A,
        organization_id: ORG_A,
        connection_id: CONN_PRIMARY_A,
        destination_uuid: DEST_FB_PRIMARY_A_UUID,
        remote_destination_id: "fb_page_aurora_p1",
        brand_id: BRAND_A,
        enabled: true,
        is_preferred_provider: true,
        min_role: "manager",
        allowed_user_ids: null,
        native_target_override: null,
      },
      {
        id: GRANT_FB_COMPLEMENT_A,
        organization_id: ORG_A,
        connection_id: CONN_COMPLEMENT_A,
        destination_uuid: DEST_FB_COMPLEMENT_A_UUID,
        remote_destination_id: "fb_page_aurora_p2",
        brand_id: BRAND_A,
        enabled: true,
        is_preferred_provider: false,
        min_role: "manager",
        allowed_user_ids: null,
        native_target_override: null,
      },
      {
        id: GRANT_IG_B,
        organization_id: ORG_B,
        connection_id: CONN_PRIMARY_B,
        destination_uuid: DEST_IG_B_UUID,
        remote_destination_id: "ig_acc_horizonte",
        brand_id: BRAND_B,
        enabled: true,
        is_preferred_provider: true,
        min_role: "manager",
        allowed_user_ids: null,
        native_target_override: null,
      },
    ],
    marketing_media_assets: [
      {
        id: ASSET_IMG_A,
        organization_id: ORG_A,
        brand_id: BRAND_A,
        source_kind: "upload",
        media_type: "image",
        mime_type: "image/jpeg",
        storage_bucket: "whatsapp-media",
        storage_path: `${ORG_A}/marketing/card-checkup.jpg`,
        external_url: null,
        estudio_export_ref: null,
        alt_text: "Card informativo sobre check-up preventivo",
        width: 1080,
        height: 1350,
        duration_seconds: null,
        archived_at: null,
      },
      {
        id: ASSET_VID_A,
        organization_id: ORG_A,
        brand_id: BRAND_A,
        source_kind: "estudio_export",
        media_type: "video",
        mime_type: "video/mp4",
        storage_path: `${ORG_A}/marketing/reel-checkup.mp4`,
        external_url: null,
        estudio_export_ref: "export_aurora_reel_01",
        alt_text: "Vídeo curto explicando o check-up anual",
        width: 1080,
        height: 1920,
        duration_seconds: 42,
        archived_at: null,
      },
      {
        id: ASSET_IMG_B,
        organization_id: ORG_B,
        brand_id: BRAND_B,
        source_kind: "upload",
        media_type: "image",
        mime_type: "image/png",
        storage_path: `${ORG_B}/marketing/cobertura.png`,
        external_url: null,
        estudio_export_ref: null,
        alt_text: "Foto cobertura Empresa B",
        width: 1080,
        height: 1080,
        duration_seconds: null,
        archived_at: null,
      },
    ],
    marketing_campaigns: [
      {
        id: TEMPLATE_CAMP_A,
        organization_id: ORG_A,
        brand_id: BRAND_A,
        name: "Modelo Mês da Prevenção",
        slug: "modelo-mes-prevencao",
        objective: "awareness",
        status: "template",
        is_template: true,
        briefing: "Série educativa semanal com médicos da clínica.",
        target_audience: "Pacientes preventivos 35+",
        channels: ["instagram", "youtube"],
        tags: ["prevencao", "sazonal"],
        utm_campaign: null,
        utm_source: "instagram",
        utm_medium: "organic_social",
        utm_content: "serie_medicos",
        budget_cents: 150000,
        currency: "BRL",
        starts_at: "2026-11-01",
        ends_at: "2026-11-30",
      },
      {
        id: TEMPLATE_CAMP_B,
        organization_id: ORG_B,
        brand_id: BRAND_B,
        name: "Modelo Lançamento Empresa B",
        slug: "modelo-lancamento-b",
        objective: "leads",
        status: "template",
        is_template: true,
        briefing: "Confidencial B",
        target_audience: "Investidores",
        channels: ["instagram"],
        tags: [],
        utm_campaign: null,
        utm_source: null,
        utm_medium: null,
        utm_content: null,
        budget_cents: null,
        currency: "BRL",
        starts_at: null,
        ends_at: null,
      },
    ],
    marketing_posts: [],
    marketing_versions: [],
    marketing_post_comments: [],
    marketing_deliveries: [],
    marketing_delivery_attempts: [],
    marketing_metric_snapshots: [],
  };

  function projetarColunas(
    row: Record<string, unknown>,
    columnsSpec: string | null,
  ): Record<string, unknown> {
    if (!columnsSpec || columnsSpec.trim() === "*") return { ...row };
    const cols = columnsSpec
      .split(",")
      .map((c) => c.trim())
      .filter(Boolean);
    const out: Record<string, unknown> = {};
    for (const c of cols) {
      out[c] = row[c];
    }
    return out;
  }

  function criarQueryBuilder(tableName: string) {
    let operacao: "select" | "insert" | "update" = "select";
    let colunasSelecionadas: string | null = "*";
    let payloadEscrita: unknown = null;
    const filtros: Array<(row: Record<string, unknown>) => boolean> = [];
    let limite: number | null = null;
    const ordenacoes: Array<{ col: string; ascending: boolean }> = [];

    const executar = () => {
      const tabela = tables[tableName] ?? (tables[tableName] = []);

      if (operacao === "insert") {
        const itens = Array.isArray(payloadEscrita) ? payloadEscrita : [payloadEscrita];
        const inseridos = itens.map((it) => {
          const obj = { ...(it as Record<string, unknown>) };
          if (!obj.id) obj.id = randomUUID();
          if (!obj.created_at) obj.created_at = new Date().toISOString();
          if (!obj.updated_at) obj.updated_at = new Date().toISOString();
          tabela.push(obj);
          return projetarColunas(obj, colunasSelecionadas);
        });
        return { data: inseridos, error: null };
      }

      let correspondentes = tabela.filter((r) => filtros.every((fn) => fn(r)));

      if (operacao === "update") {
        const patch = (payloadEscrita ?? {}) as Record<string, unknown>;
        const atualizados = correspondentes.map((r) => {
          Object.assign(r, patch);
          return projetarColunas(r, colunasSelecionadas);
        });
        return { data: atualizados, error: null };
      }

      if (ordenacoes.length > 0) {
        correspondentes = [...correspondentes].sort((a, b) => {
          for (const ord of ordenacoes) {
            const va = a[ord.col];
            const vb = b[ord.col];
            if (va === vb) continue;
            const comp = String(va ?? "").localeCompare(String(vb ?? ""));
            return ord.ascending ? comp : -comp;
          }
          return 0;
        });
      }

      if (limite !== null) {
        correspondentes = correspondentes.slice(0, limite);
      }

      return {
        data: correspondentes.map((r) => projetarColunas(r, colunasSelecionadas)),
        error: null,
      };
    };

    const builder = {
      select(cols = "*") {
        selectedColumnsLog.push({ table: tableName, columns: cols });
        colunasSelecionadas = cols;
        return builder;
      },
      insert(values: unknown) {
        operacao = "insert";
        payloadEscrita = values;
        return builder;
      },
      update(values: unknown) {
        operacao = "update";
        payloadEscrita = values;
        return builder;
      },
      eq(col: string, val: unknown) {
        filtros.push((r) => r[col] === val);
        return builder;
      },
      in(col: string, vals: readonly unknown[]) {
        const conj = new Set(vals);
        filtros.push((r) => conj.has(r[col]));
        return builder;
      },
      is(col: string, val: unknown) {
        filtros.push((r) => (r[col] ?? null) === val);
        return builder;
      },
      gte(col: string, val: string) {
        filtros.push((r) => String(r[col] ?? "") >= val);
        return builder;
      },
      order(col: string, opts?: { ascending?: boolean }) {
        ordenacoes.push({ col, ascending: opts?.ascending !== false });
        return builder;
      },
      limit(n: number) {
        limite = n;
        return builder;
      },
      maybeSingle: async () => {
        const res = executar();
        return { data: res.data[0] ?? null, error: res.error };
      },
      single: async () => {
        const res = executar();
        if (!res.data[0]) {
          return { data: null, error: { message: "Registro não encontrado" } };
        }
        return { data: res.data[0], error: null };
      },
      // Permite `await query` direto
      then<TResult1 = unknown, TResult2 = never>(
        onfulfilled?:
          | ((value: { data: Array<Record<string, unknown>>; error: null }) => TResult1 | PromiseLike<TResult1>)
          | null,
        onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
      ) {
        return Promise.resolve(executar()).then(onfulfilled, onrejected);
      },
    };

    return builder;
  }

  // Réplica fiel da máquina transacional `fn_marketing_command` da migration 9228
  async function rpcFnMarketingCommand(args: {
    p_org: string;
    p_actor: string | null;
    p_id: string | null;
    p_command: string;
    p_revision: number | null;
    p_payload: Record<string, unknown>;
  }) {
    const posts = tables.marketing_posts!;
    const versions = tables.marketing_versions!;
    const deliveries = tables.marketing_deliveries!;
    const agora = new Date().toISOString();

    if (args.p_command === "create") {
      const novo: Record<string, unknown> = {
        id: randomUUID(),
        organization_id: args.p_org,
        entry_kind: args.p_payload.entry_kind ?? "post",
        brand_id: args.p_payload.brand_id ?? null,
        campaign_id: args.p_payload.campaign_id ?? null,
        assignee_user_id: args.p_payload.assignee_user_id ?? null,
        due_at: args.p_payload.due_at ?? null,
        title: args.p_payload.title ?? "",
        content: args.p_payload.content ?? "",
        media_items: args.p_payload.media_items ?? [],
        targets: args.p_payload.targets ?? [],
        target_overrides: args.p_payload.target_overrides ?? {},
        crosspost_policy: args.p_payload.crosspost_policy ?? "explicit_only",
        tags: args.p_payload.tags ?? [],
        status: "draft",
        revision: 1,
        approved_revision: null,
        approved_by: null,
        approved_at: null,
        approval_required: args.p_payload.approval_required ?? true,
        scheduled_for: null,
        scheduled_timezone: args.p_payload.scheduled_timezone ?? "America/Sao_Paulo",
        scheduled_local_at: args.p_payload.scheduled_local_at ?? null,
        published_at: null,
        created_by: args.p_actor,
        updated_by: args.p_actor,
        created_at: agora,
        updated_at: agora,
      };
      posts.push(novo);
      versions.push({
        id: randomUUID(),
        post_id: novo.id,
        organization_id: args.p_org,
        revision: 1,
        snapshot: { ...novo },
        created_by: args.p_actor,
        created_at: agora,
      });
      return { data: { ...novo }, error: null };
    }

    const post = posts.find((p) => p.id === args.p_id && p.organization_id === args.p_org);
    if (!post) {
      return { data: null, error: { message: "Postagem não encontrada" } };
    }
    if (args.p_revision !== null && post.revision !== args.p_revision) {
      return { data: null, error: { message: "Conflito de revisão" } };
    }

    if (args.p_command === "save") {
      const novaRev = Number(post.revision) + 1;
      Object.assign(post, {
        title: args.p_payload.title ?? post.title,
        content: args.p_payload.content ?? post.content,
        media_items: args.p_payload.media_items ?? post.media_items,
        targets: args.p_payload.targets ?? post.targets,
        target_overrides: args.p_payload.target_overrides ?? post.target_overrides,
        tags: args.p_payload.tags ?? post.tags,
        status: "draft",
        revision: novaRev,
        approved_revision: null,
        approved_by: null,
        approved_at: null,
        updated_at: agora,
      });
      versions.push({
        id: randomUUID(),
        post_id: post.id,
        organization_id: args.p_org,
        revision: novaRev,
        snapshot: { ...post },
        created_by: args.p_actor,
        created_at: agora,
      });
      return { data: { ...post }, error: null };
    }

    if (args.p_command === "review") {
      if (post.status !== "draft" && post.status !== "changes_requested") {
        return { data: null, error: { message: "Transição inválida para revisão" } };
      }
      post.status = "review";
      post.updated_at = agora;
      return { data: { ...post }, error: null };
    }

    if (args.p_command === "approve") {
      post.status = "approved";
      post.approved_revision = post.revision;
      post.approved_by = args.p_actor;
      post.approved_at = agora;
      post.updated_at = agora;
      return { data: { ...post }, error: null };
    }

    if (args.p_command === "schedule") {
      if (post.status !== "approved" || post.approved_revision !== post.revision) {
        return {
          data: null,
          error: { message: "A versão atual precisa estar aprovada antes de agendar" },
        };
      }
      post.status = "scheduled";
      post.scheduled_for = args.p_payload.scheduled_for ?? agora;
      post.scheduled_timezone = args.p_payload.scheduled_timezone ?? "America/Sao_Paulo";
      post.scheduled_local_at = args.p_payload.scheduled_local_at ?? null;
      post.updated_at = agora;

      const alvos = Array.isArray(post.targets)
        ? (post.targets as Array<Record<string, unknown>>)
        : [];
      for (const alvo of alvos) {
        deliveries.push({
          id: randomUUID(),
          organization_id: args.p_org,
          post_id: post.id,
          revision: post.revision,
          connection_id: alvo.connection_id ?? null,
          destination_id: alvo.destination_id,
          platform: alvo.platform,
          provider: alvo.provider,
          status: "queued",
          attempt_count: 0,
          max_attempts: 3,
          next_retry_at: null,
          remote_id: null,
          remote_url: null,
          last_error: null,
          last_http_status: null,
          last_outcome: null,
          scheduled_for: post.scheduled_for,
          published_at: null,
          reconciled_at: null,
          created_at: agora,
          updated_at: agora,
        });
      }
      return { data: { ...post }, error: null };
    }

    return { data: null, error: { message: `Comando desconhecido: ${args.p_command}` } };
  }

  const supabase = {
    from: (table: string) => criarQueryBuilder(table),
    rpc: vi.fn(async (fnName: string, params: Record<string, unknown>) => {
      if (fnName === "fn_marketing_command") {
        return rpcFnMarketingCommand(
          params as Parameters<typeof rpcFnMarketingCommand>[0],
        );
      }
      return { data: null, error: { message: `RPC não suportada: ${fnName}` } };
    }),
    storage: {
      from: () => ({
        upload: vi.fn(async () => ({ error: null })),
        createSignedUrl: vi.fn(async (p: string) => ({
          data: { signedUrl: `https://storage-seguro.exemplo.br/${p}` },
          error: null,
        })),
      }),
    },
  } as unknown as SupabaseClient;

  return { tables, selectedColumnsLog, supabase };
}

function criarContextoMcp(
  db: InMemoryMarketingDb,
  organizationId: string,
  userId = USER_A,
): McpContext {
  return {
    organizationId,
    role: "manager",
    actor: { type: "user", id: userId },
    apiTokenId: "",
    tokenScopes: ["mcp:read", "mcp:write"],
    requestId: `req-${organizationId.slice(0, 8)}`,
    supabase: db.supabase,
  };
}

describe("Hermes / Maestro — Ferramentas MCP de Negócio para Marketing e Governança", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    modo.MARKETING_PUBLICATION_FLOW = "editorial";
  });

  it("isola contexto de marca e contas por organizationId e jamais seleciona nem expõe credenciais", async () => {
    const db = criarBancoMarketingEmMemoria();
    const ctxA = criarContextoMcp(db, ORG_A, USER_A);

    const res = (await crmMarketingContextoMarcaEContas.handler(
      { include_capability_details: true },
      ctxA,
    )) as Record<string, unknown>;

    expect(res.ok).toBe(true);
    const serializado = JSON.stringify(res);
    expect(serializado).not.toContain("SEGREDO_CIFRADO");
    expect(serializado).not.toContain("fp_secreta");
    expect(serializado).not.toContain("Horizonte");
    expect(serializado).not.toContain("ig_acc_horizonte");

    // Nenhuma query em marketing_provider_connections pode selecionar colunas de segredo
    const queriesConexao = db.selectedColumnsLog.filter(
      (q) => q.table === "marketing_provider_connections",
    );
    expect(queriesConexao.length).toBeGreaterThan(0);
    for (const q of queriesConexao) {
      expect(q.columns).not.toContain("credential_encrypted");
      expect(q.columns).not.toContain("credential_fingerprint");
      expect(q.columns).not.toContain("*");
    }

    const gov = res.effective_governance as {
      require_approval: boolean;
      forbidden_terms: string[];
      editorial_pillars: string[];
    };
    expect(gov.require_approval).toBe(true);
    expect(gov.forbidden_terms).toEqual(
      expect.arrayContaining(["100% garantido", "cura milagrosa"]),
    );
    expect(gov.editorial_pillars).toContain("Prevenção");

    const destinos = res.authorized_destinations as Array<{ destination_id: string }>;
    expect(destinos.map((d) => d.destination_id)).toContain("ig_acc_aurora");
    expect(destinos.map((d) => d.destination_id)).not.toContain("ig_acc_horizonte");

    // Empresa A não acessa brand_id da Empresa B
    const tentativaMarcaB = (await crmMarketingContextoMarcaEContas.handler(
      { brand_id: BRAND_B, include_capability_details: false },
      ctxA,
    )) as Record<string, unknown>;
    expect(tentativaMarcaB.ok).toBe(false);
  });

  it("planeja campanha editorial a partir de modelo da própria empresa, audita e barra template de outro tenant", async () => {
    const db = criarBancoMarketingEmMemoria();
    const ctxA = criarContextoMcp(db, ORG_A, USER_A);

    const bloqueioCrossTenant = (await crmMarketingPlanejarCampanha.handler(
      { template_id: TEMPLATE_CAMP_B, name: "Tentativa Indevida" },
      ctxA,
    )) as Record<string, unknown>;
    expect(bloqueioCrossTenant.ok).toBe(false);

    const criada = (await crmMarketingPlanejarCampanha.handler(
      {
        template_id: TEMPLATE_CAMP_A,
        name: "Novembro Preventivo Aurora",
        starts_at: "2026-11-10",
        ends_at: "2026-11-28",
      },
      ctxA,
    )) as { ok: boolean; mode: string; campaign: Record<string, unknown> };

    expect(criada.ok).toBe(true);
    expect(criada.mode).toBe("created");
    expect(criada.campaign.name).toBe("Novembro Preventivo Aurora");
    expect(criada.campaign.channels).toEqual(["instagram", "youtube"]);
    expect(auditMock).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "marketing.campaign_saved",
        organizationId: ORG_A,
      }),
    );
  });

  it("oferece ao Maestro só vídeos Drive aprovados da empresa e fixa a versão no rascunho", async () => {
    const db = criarBancoMarketingEmMemoria();
    const ctx = criarContextoMcp(db, ORG_A, USER_A);
    const sourceRevision = "72222222-2222-4222-8222-222222222222";
    const currentVersion = "a".repeat(64);
    const driveAsset = db.tables.marketing_media_assets!.find((asset) => asset.id === ASSET_VID_A)!;
    Object.assign(driveAsset, {
      source_kind: "google_drive", title: "Vídeo aprovado", drive_file_id: "drive-file-1",
      drive_source_revision: sourceRevision, drive_version: currentVersion,
      drive_review_status: "approved", external_url: null, storage_path: null, estudio_export_ref: null,
    });
    Object.assign(db.tables.organizations![0]!, { status: "active" });
    db.tables.marketing_drive_sources = [{ organization_id: ORG_A, revision: sourceRevision }];

    const discovery = await crmMarketingContextoMarcaEContas.handler({ include_capability_details: false }, ctx);
    expect(discovery).toMatchObject({ approved_drive_assets: [{ id: ASSET_VID_A, name: "Vídeo aprovado" }] });

    const rascunho = await crmMarketingCriarOuAdaptarRascunho.handler({
      entry_kind: "post", title: "Vídeo da pasta", content: "Conteúdo", asset_ids: [ASSET_VID_A],
    }, ctx);
    expect(rascunho).toMatchObject({ ok: true });
    expect(db.tables.marketing_posts![0]!.media_items).toMatchObject([
      { asset_id: ASSET_VID_A, drive_version: currentVersion, type: "video" },
    ]);

    const versaoAntiga = await crmMarketingCriarOuAdaptarRascunho.handler({
      entry_kind: "post", title: "Outra versão", content: "Conteúdo", media_items: [
        { asset_id: ASSET_VID_A, drive_version: "b".repeat(64), type: "video" },
      ],
    }, ctx);
    expect(versaoAntiga).toMatchObject({ ok: false });

    driveAsset.drive_review_status = "pending";
    const pendente = await crmMarketingCriarOuAdaptarRascunho.handler({
      entry_kind: "post", title: "Vídeo pendente", content: "Conteúdo", asset_ids: [ASSET_VID_A],
    }, ctx);
    expect(pendente).toMatchObject({ ok: false });
    expect(db.tables.marketing_posts).toHaveLength(1);
  });

  it("valida variações por rede, termos proibidos da marca, matriz de capacidades e isolamento de destinos/ativos", async () => {
    const db = criarBancoMarketingEmMemoria();
    const ctxA = criarContextoMcp(db, ORG_A, USER_A);

    // 1. Bloqueia tentativa de usar grant da Empresa B
    const destinoOutraEmpresa = (await crmMarketingCriarOuAdaptarRascunho.handler(
      {
        entry_kind: "post",
        title: "Post cruzado",
        content: "Conteúdo",
        asset_ids: [ASSET_IMG_A],
        targets: [{ grant_id: GRANT_IG_B }],
      },
      ctxA,
    )) as Record<string, unknown>;
    expect(destinoOutraEmpresa.ok).toBe(false);
    expect(destinoOutraEmpresa.code).toBe("UNAUTHORIZED_DESTINATION");

    // 2. Bloqueia tentativa de usar mídia da Empresa B ou storage_path de outro tenant
    const midiaOutraEmpresa = (await crmMarketingCriarOuAdaptarRascunho.handler(
      {
        entry_kind: "post",
        title: "Post com ativo alheio",
        content: "Conteúdo",
        asset_ids: [ASSET_IMG_B],
        targets: [{ grant_id: GRANT_IG_A }],
      },
      ctxA,
    )) as Record<string, unknown>;
    expect(midiaOutraEmpresa.ok).toBe(false);

    const pathOutroTenant = (await crmMarketingCriarOuAdaptarRascunho.handler(
      {
        entry_kind: "post",
        title: "Post com path alheio",
        content: "Conteúdo",
        media_items: [{ type: "image", storage_path: `${ORG_B}/marketing/cobertura.png` }],
        targets: [{ grant_id: GRANT_IG_A }],
      },
      ctxA,
    )) as Record<string, unknown>;
    expect(pathOutroTenant.ok).toBe(false);

    // 3. Bloqueia termo proibido da marca/dossiê (mesmo escondido em first_comment de target_overrides)
    const comTermoProibido = (await crmMarketingCriarOuAdaptarRascunho.handler(
      {
        entry_kind: "post",
        title: "Check-up Anual",
        content: "Cuide da sua saúde com acompanhamento médico periódico.",
        asset_ids: [ASSET_IMG_A],
        targets: [{ grant_id: GRANT_IG_A }],
        target_overrides: [
          {
            target_key: "instagram",
            first_comment: "Resultado 100% garantido e cura milagrosa em uma consulta!",
          },
        ],
      },
      ctxA,
    )) as Record<string, unknown>;
    expect(comTermoProibido.ok).toBe(false);
    expect(comTermoProibido.code).toBe("FORBIDDEN_BRAND_TERMS");
    expect(comTermoProibido.forbidden_terms_found).toEqual(
      expect.arrayContaining(["100% garantido", "cura milagrosa"]),
    );

    // 4. Bloqueia violação de MARKETING_CAPABILITY_MATRIX (Instagram sem mídia e YouTube sem vídeo)
    const semMidiaNoInstagram = (await crmMarketingCriarOuAdaptarRascunho.handler(
      {
        entry_kind: "post",
        title: "Aviso rápido",
        content: "Texto puro sem imagem.",
        targets: [{ grant_id: GRANT_IG_A }],
      },
      ctxA,
    )) as Record<string, unknown>;
    expect(semMidiaNoInstagram.ok).toBe(false);
    expect(semMidiaNoInstagram.code).toBe("CAPABILITY_MATRIX_VIOLATION");

    const youtubeSoComImagem = (await crmMarketingCriarOuAdaptarRascunho.handler(
      {
        entry_kind: "post",
        title: "Post YouTube inválido",
        content: "Tentando subir apenas foto estática no canal de vídeo.",
        asset_ids: [ASSET_IMG_A],
        targets: [{ grant_id: GRANT_YT_A }],
      },
      ctxA,
    )) as Record<string, unknown>;
    expect(youtubeSoComImagem.ok).toBe(false);
    expect(youtubeSoComImagem.code).toBe("CAPABILITY_MATRIX_VIOLATION");

    // 5. Bloqueia mesma identidade canônica selecionada por dois conectores simultaneamente
    const contaDuplicada = (await crmMarketingCriarOuAdaptarRascunho.handler(
      {
        entry_kind: "post",
        title: "Página duplicada",
        content: "Prevenção em foco.",
        asset_ids: [ASSET_IMG_A],
        targets: [{ grant_id: GRANT_FB_PRIMARY_A }, { grant_id: GRANT_FB_COMPLEMENT_A }],
      },
      ctxA,
    )) as Record<string, unknown>;
    expect(contaDuplicada.ok).toBe(false);
    expect(contaDuplicada.code).toBe("INVALID_POST_PAYLOAD");

    // 6. Cria com sucesso rascunho multi-rede com vídeo do Estúdio + adaptações por rede
    const criadoOk = (await crmMarketingCriarOuAdaptarRascunho.handler(
      {
        entry_kind: "post",
        title: "Por que fazer check-up anual?",
        content: "Guia prático sobre exames preventivos e rotina equilibrada.",
        estudio_export_refs: ["export_aurora_reel_01"],
        targets: [
          { grant_id: GRANT_IG_A, content_type: "reel" },
          { grant_id: GRANT_YT_A, content_type: "short" },
        ],
        target_overrides: [
          {
            target_key: "instagram",
            custom_content: "3 sinais para colocar seu check-up em dia este mês.",
            first_comment: "Fale com nossa equipe pelo link do perfil.",
          },
          {
            target_key: "youtube",
            custom_title: "Check-up preventivo: o que avaliar a cada ano",
            youtube_visibility: "public",
          },
        ],
      },
      ctxA,
    )) as Record<string, unknown>;

    expect(criadoOk.ok).toBe(true);
    expect(criadoOk.status).toBe("draft");
    expect(criadoOk.revision).toBe(1);
    expect(criadoOk.approved_revision).toBeNull();
    expect(criadoOk.adapted_networks).toEqual(["instagram", "youtube"]);
  });

  it.each([
    ["reel", "INVALID_MEDIA"],
    ["story", "INVALID_MEDIA"],
    ["formato do arquivo", "INVALID_MEDIA"],
    ["provedor alterado", "UNAUTHORIZED_DESTINATION"],
  ] as const)("revê a foto de uma aprovação anterior antes de agendar pelo Hermes (%s)", async (caso, codigo) => {
    const db = criarBancoMarketingEmMemoria();
    const ctx = criarContextoMcp(db, ORG_A, USER_A);
    const criado = await crmMarketingCriarOuAdaptarRascunho.handler({
      entry_kind: "post", title: "Aula aberta", content: "Inscrições na recepção.",
      asset_ids: [ASSET_IMG_A], targets: [{ grant_id: GRANT_IG_A, content_type: "feed" }],
    }, ctx) as { ok: boolean; post_id: string };
    expect(criado.ok).toBe(true);
    // Imita uma aprovação legada que o publicador de fotos não conseguiria atender.
    const post = db.tables.marketing_posts!.find((r) => r.id === criado.post_id)!;
    const alvo = (post.targets as Array<Record<string, unknown>>)[0]!;
    if (caso === "provedor alterado") alvo.provider = PROVEDOR_COMPLEMENTAR;
    else if (caso === "formato do arquivo") {
      db.tables.marketing_media_assets!.find((r) => r.id === ASSET_IMG_A)!.mime_type = "image/webp";
    } else alvo.content_type = caso;
    await db.supabase.rpc("fn_marketing_command", {
      p_org: ORG_A, p_actor: USER_A, p_id: criado.post_id, p_command: "approve", p_revision: 1, p_payload: {},
    });
    expect(post.status).toBe("approved");
    const res = await crmMarketingAgendarPostagemAprovada.handler({
      post_id: criado.post_id, scheduled_local_at: "2026-11-20T14:30", timezone: "America/Sao_Paulo",
      expected_revision: 1,
    }, ctx);
    expect(res).toMatchObject({ ok: false, code: codigo });
    expect(db.supabase.rpc).not.toHaveBeenCalledWith("fn_marketing_command", expect.objectContaining({
      p_command: "schedule",
    }));
    expect(db.tables.marketing_deliveries).toHaveLength(0);
    expect(post.status).toBe("approved");
  });

  it("impõe aprovação humana estrita na revisão atual antes de agendar e impede leitura/agendamento entre empresas", async () => {
    const db = criarBancoMarketingEmMemoria();
    const ctxA = criarContextoMcp(db, ORG_A, USER_A);
    const ctxB = criarContextoMcp(db, ORG_B, USER_B);

    const rascunho = (await crmMarketingCriarOuAdaptarRascunho.handler(
      {
        entry_kind: "post",
        title: "Hábitos de sono e saúde cardiovascular",
        content: "Dormir bem protege sua saúde metabólica e vascular.",
        asset_ids: [ASSET_IMG_A],
        targets: [{ grant_id: GRANT_IG_A }],
      },
      ctxA,
    )) as { ok: boolean; post_id: string; revision: number };
    expect(rascunho.ok).toBe(true);

    // 1. Tentativa de agendar direto em draft -> BLOQUEADO!
    const bloqueioEmDraft = (await crmMarketingAgendarPostagemAprovada.handler(
      {
        post_id: rascunho.post_id,
        scheduled_local_at: "2026-11-20T14:30",
        timezone: "America/Sao_Paulo",
      },
      ctxA,
    )) as Record<string, unknown>;
    expect(bloqueioEmDraft.ok).toBe(false);
    expect(bloqueioEmDraft.code).toBe("APPROVAL_REQUIRED_FOR_CURRENT_REVISION");

    // 2. Submete para aprovação humana com nota -> vai para review
    const emRevisao = (await crmMarketingSolicitarAprovacao.handler(
      {
        post_id: rascunho.post_id,
        comment: "Arte revisada com equipe clínica; pronta para aprovação.",
      },
      ctxA,
    )) as Record<string, unknown>;
    expect(emRevisao.ok).toBe(true);
    expect(emRevisao.status).toBe("review");
    expect(emRevisao.comment_recorded).toBe(true);
    expect(db.tables.marketing_post_comments).toHaveLength(1);

    // 3. Tentativa de agendar ainda em review (sem aprovação humana) -> BLOQUEADO!
    const bloqueioEmReview = (await crmMarketingAgendarPostagemAprovada.handler(
      {
        post_id: rascunho.post_id,
        scheduled_local_at: "2026-11-20T14:30",
        timezone: "America/Sao_Paulo",
      },
      ctxA,
    )) as Record<string, unknown>;
    expect(bloqueioEmReview.ok).toBe(false);
    expect(bloqueioEmReview.code).toBe("APPROVAL_REQUIRED_FOR_CURRENT_REVISION");

    // 4. Simula aprovação humana da revisão 1 na tela
    await db.supabase.rpc("fn_marketing_command", {
      p_org: ORG_A,
      p_actor: USER_A,
      p_id: rascunho.post_id,
      p_command: "approve",
      p_revision: 1,
      p_payload: {},
    });

    // 5. Empresa B jamais consegue agendar ou ler o post aprovado da Empresa A
    const ataqueEmpresaB = (await crmMarketingAgendarPostagemAprovada.handler(
      {
        post_id: rascunho.post_id,
        scheduled_local_at: "2026-11-20T14:30",
        timezone: "America/Sao_Paulo",
      },
      ctxB,
    )) as Record<string, unknown>;
    expect(ataqueEmpresaB.ok).toBe(false);

    // 6. Se o Hermes editar o post após aprovado, sobe para revisão 2 e invalida aprovação anterior!
    const prazoEditorial = "2026-11-18T23:45:00-03:00";
    const rowNoBanco = db.tables.marketing_posts!.find((p) => p.id === rascunho.post_id)!;
    const [foto] = rowNoBanco.media_items as Array<Record<string, unknown>>;
    expect(foto).toMatchObject({ type: "image", asset_id: ASSET_IMG_A, mime_type: "image/jpeg" });
    expect(foto).not.toHaveProperty("storage_path");
    expect(foto).not.toHaveProperty("url");
    expect(foto).not.toHaveProperty("estudio_export_ref");
    rowNoBanco.due_at = prazoEditorial;
    const editadoPosAprovacao = (await crmMarketingCriarOuAdaptarRascunho.handler(
      {
        post_id: rascunho.post_id,
        expected_revision: 1,
        entry_kind: "post",
        content: "Texto alterado após aprovação inicial — exige nova validação humana.",
      },
      ctxA,
    )) as { ok: boolean; revision: number; approved_revision: number | null; status: string };
    expect(editadoPosAprovacao.ok).toBe(true);
    expect(editadoPosAprovacao.revision).toBe(2);
    expect(editadoPosAprovacao.approved_revision).toBeNull();
    expect(editadoPosAprovacao.status).toBe("draft");
    expect(db.supabase.rpc).toHaveBeenCalledWith("fn_marketing_command", expect.objectContaining({
      p_org: ORG_A,
      p_id: rascunho.post_id,
      p_command: "save",
      p_payload: expect.objectContaining({ due_at: prazoEditorial }),
    }));

    // Mesmo se um estado inconsistente tivesse status='approved' com approved_revision=1 != revision=2, deve bloquear!
    rowNoBanco.status = "approved";
    rowNoBanco.approved_revision = 1;

    const bloqueioRevisaoDesatualizada = (await crmMarketingAgendarPostagemAprovada.handler(
      {
        post_id: rascunho.post_id,
        scheduled_local_at: "2026-11-20T14:30",
        timezone: "America/Sao_Paulo",
      },
      ctxA,
    )) as Record<string, unknown>;
    expect(bloqueioRevisaoDesatualizada.ok).toBe(false);
    expect(bloqueioRevisaoDesatualizada.code).toBe("APPROVAL_REQUIRED_FOR_CURRENT_REVISION");

    // 7. Aprova explicitamente a revisão 2 e agenda com conversão exata America/Sao_Paulo -> UTC
    await db.supabase.rpc("fn_marketing_command", {
      p_org: ORG_A,
      p_actor: USER_A,
      p_id: rascunho.post_id,
      p_command: "approve",
      p_revision: 2,
      p_payload: {},
    });

    const pedido = {
      post_id: rascunho.post_id, scheduled_local_at: "2026-11-20T14:30", timezone: "America/Sao_Paulo",
      expected_revision: 2,
    };
    modo.MARKETING_PUBLICATION_FLOW = "paused";
    expect(await crmMarketingAgendarPostagemAprovada.handler(pedido, ctxA))
      .toMatchObject({ ok: false, code: "EDITORIAL_QUEUE_PAUSED" });
    modo.MARKETING_PUBLICATION_FLOW = "editorial";
    rowNoBanco.brand_id = BRAND_A;
    rowNoBanco.approved_by = null;
    expect(await crmMarketingAgendarPostagemAprovada.handler(pedido, ctxA))
      .toMatchObject({ ok: false, code: "BRAND_APPROVAL_REQUIRED" });
    rowNoBanco.approved_by = USER_A;
    const vinculo = db.tables.user_organizations![0]!;
    vinculo.revoked_at = "2026-11-09";
    expect(await crmMarketingAgendarPostagemAprovada.handler(pedido, ctxA))
      .toMatchObject({ ok: false, code: "BRAND_APPROVAL_REQUIRED" });
    vinculo.revoked_at = null;
    expect(db.tables.marketing_deliveries).toHaveLength(0);

    const agendado = (await crmMarketingAgendarPostagemAprovada.handler(
      {
        post_id: rascunho.post_id,
        scheduled_local_at: "2026-11-20T14:30",
        timezone: "America/Sao_Paulo",
        expected_revision: 2,
      },
      ctxA,
    )) as Record<string, unknown>;

    expect(agendado.ok, String(agendado.error ?? "Agendamento válido")).toBe(true);
    expect(agendado.status).toBe("scheduled");
    expect(agendado.revision).toBe(2);
    expect(agendado.approved_revision).toBe(2);
    expect(agendado.scheduled_for_utc).toBe("2026-11-20T17:30:00.000Z");
    expect(agendado.deliveries_queued).toBe(1);
  });

  it("interrompe a operação legada quando há Drive configurado", async () => {
    const db = criarBancoMarketingEmMemoria();
    db.tables.marketing_drive_sources = [{ organization_id: ORG_A }];
    const result = await crmEstudioCreateOrPublishContent.handler({
      action: "publish_media", content: "Conteúdo em revisão",
      media_items: [{ type: "video", url: "https://cdn.clinicaaurora.exemplo.br/reel.mp4" }],
      targets: [{ platform: "instagram", account_id: "ig_acc_aurora" }],
    }, criarContextoMcp(db, ORG_A, USER_A)) as Record<string, unknown>;
    expect(result).toMatchObject({ ok: false, code: "DRIVE_ONLY" });
    expect(db.tables.marketing_posts).toHaveLength(0);
    expect(publicarMidiaCanaisSociaisCrmMock).not.toHaveBeenCalled();
  });

  it.each(["ausente", "outra-conta", "sem-operador", "revogado"])("não anuncia revisão sem concessão comprovada (%s)", async (caso) => {
    const db = criarBancoMarketingEmMemoria();
    const ctx = criarContextoMcp(db, ORG_A, USER_A);
    const grant = db.tables.marketing_destination_grants!.find((g) => g.destination_uuid === DEST_IG_A_UUID)!;
    if (caso === "ausente") grant.destination_uuid = "outro";
    if (caso === "outra-conta") grant.connection_id = "outro";
    if (caso === "sem-operador") grant.allowed_user_ids = [USER_B];
    if (caso === "revogado") db.tables.marketing_remote_destinations!.find((d) => d.id === DEST_IG_A_UUID)!.remote_status = "INACTIVE";
    const result = await crmEstudioCreateOrPublishContent.handler({
      action: "publish_media", content: "Conteúdo em revisão",
      media_items: [{ type: "video", url: "https://cdn.clinicaaurora.exemplo.br/reel.mp4" }],
      targets: [{ platform: "instagram", account_id: "ig_acc_aurora" }],
    }, ctx) as Record<string, unknown>;
    expect(result).toMatchObject({ ok: false, action: "draft", status: "draft" });
    expect(db.tables.marketing_posts).toHaveLength(1);
    expect(db.tables.marketing_deliveries).toHaveLength(0);
    expect(publicarMidiaCanaisSociaisCrmMock).not.toHaveBeenCalled();
  });

  it("não salva apenas a legenda se a mídia informada for inválida", async () => {
    const db = criarBancoMarketingEmMemoria();
    const result = await crmEstudioCreateOrPublishContent.handler({
      action: "publish_media", content: "Conteúdo em revisão",
      media_items: [{ type: "video", url: "http://localhost/video.mp4" }],
      targets: [{ platform: "instagram", account_id: "ig_acc_aurora" }],
    }, criarContextoMcp(db, ORG_A, USER_A)) as Record<string, unknown>;
    expect(result.ok).toBe(false);
    expect(db.tables.marketing_posts).toHaveLength(0);
    expect(publicarMidiaCanaisSociaisCrmMock).not.toHaveBeenCalled();
  });

  it("usa as regras da marca do destino mesmo que a padrão seja diferente", async () => {
    const db = criarBancoMarketingEmMemoria();
    const id = "31111111-1111-4111-8111-111111111331";
    db.tables.marketing_brands!.push({ ...db.tables.marketing_brands![0], id, organization_id: ORG_A,
      is_default: false, forbidden_terms: ["código proibido"] });
    db.tables.marketing_destination_grants!.find((g) => g.id === GRANT_IG_A)!.brand_id = id;
    const publicar = (content: string) => crmEstudioCreateOrPublishContent.handler({
      action: "publish_media", content, media_items: [{ type: "video", url: "https://cdn.clinicaaurora.exemplo.br/reel.mp4" }],
      targets: [{ platform: "instagram", account_id: "ig_acc_aurora", instagram_content_type: "reels" }],
    }, criarContextoMcp(db, ORG_A, USER_A));
    await expect(publicar("Código proibido")).resolves.toMatchObject({ ok: false, code: "FORBIDDEN_BRAND_TERMS" });
    expect(db.tables.marketing_posts).toHaveLength(0);
    await expect(publicar("Conheça nossos bastidores")).resolves.toMatchObject({ ok: true, status: "review" });
    expect(db.tables.marketing_posts![0]?.brand_id).toBe(id);
    expect(db.tables.marketing_deliveries).toHaveLength(0);
    expect(publicarMidiaCanaisSociaisCrmMock).not.toHaveBeenCalled();
  });

  it("separa publicações de duas marcas e bloqueia marca vinculada a outra empresa", async () => {
    const db = criarBancoMarketingEmMemoria();
    db.tables.marketing_destination_grants!.find((g) => g.id === GRANT_IG_A)!.brand_id = BRAND_B;
    const requisicao = (comYoutube: boolean) => crmEstudioCreateOrPublishContent.handler({
      action: "publish_media", content: "Conheça nossos bastidores",
      media_items: [{ type: "video", url: "https://cdn.clinicaaurora.exemplo.br/reel.mp4" }],
      targets: [{ platform: "instagram", account_id: "ig_acc_aurora", instagram_content_type: "reels" },
        ...(comYoutube ? [{ platform: "youtube", account_id: "yt_ch_aurora", youtube_title: "Bastidores" }] : [])],
    }, criarContextoMcp(db, ORG_A, USER_A));
    await expect(requisicao(true)).resolves.toMatchObject({ ok: false, code: "BRAND_MISMATCH" });
    await expect(requisicao(false)).resolves.toMatchObject({ ok: false, code: "BRAND_UNAVAILABLE" });
    expect(db.tables.marketing_posts).toHaveLength(0);
    expect(db.tables.marketing_deliveries).toHaveLength(0);
    expect(publicarMidiaCanaisSociaisCrmMock).not.toHaveBeenCalled();
  });

  it("impede contorno da aprovação humana pela ferramenta legada crm_estudio_create_or_publish_content", async () => {
    const db = criarBancoMarketingEmMemoria();
    const ctxA = criarContextoMcp(db, ORG_A, USER_A);

    const respostaEstudio = (await crmEstudioCreateOrPublishContent.handler(
      {
        action: "publish_media",
        title: "Reel de Bastidores",
        content: "Conheça nossa estrutura clínica integrada.",
        media_items: [{ type: "video", url: "https://cdn.clinicaaurora.exemplo.br/reel.mp4" }],
        targets: [
          {
            platform: "instagram",
            account_id: "ig_acc_aurora",
            instagram_content_type: "reels",
          },
        ],
        scheduled_for: "2026-11-22T15:00:00.000Z",
      },
      ctxA,
    )) as Record<string, unknown>;

    // NUNCA dispara direto no conector externo quando a marca exige aprovação (`require_approval = true`)!
    expect(publicarMidiaCanaisSociaisCrmMock).not.toHaveBeenCalled();
    expect(respostaEstudio.ok).toBe(true);
    expect(respostaEstudio.action).toBe("queued_for_approval");
    expect(respostaEstudio.approval_required).toBe(true);
    expect(respostaEstudio.status).toBe("review");
    expect(db.tables.marketing_posts).toHaveLength(1);
    expect(db.tables.marketing_deliveries).toHaveLength(0);
  });

  it("mantém pedido de agente em revisão mesmo quando a marca dispensa aprovação automática", async () => {
    const db = criarBancoMarketingEmMemoria();
    db.tables.marketing_brands!.find((b) => b.id === BRAND_A)!.require_approval = false;
    const result = await crmEstudioCreateOrPublishContent.handler({ action: "publish_media",
      content: "Conheça nossa estrutura", media_items: [{ type: "video", url: "https://cdn.clinicaaurora.exemplo.br/reel.mp4" }],
      targets: [{ platform: "instagram", account_id: "ig_acc_aurora", instagram_content_type: "reels" }],
    }, criarContextoMcp(db, ORG_A, USER_A)) as Record<string, unknown>;
    expect(result.status).toBe("review");
    expect(result.approval_required).toBe(true);
    expect(db.tables.marketing_deliveries).toHaveLength(0);
    expect(publicarMidiaCanaisSociaisCrmMock).not.toHaveBeenCalled();
  });

  it("diagnostica entregas com próxima ação segura, preserva null em métricas indisponíveis e executa com zero chamadas de LLM", async () => {
    const db = criarBancoMarketingEmMemoria();
    const ctxA = criarContextoMcp(db, ORG_A, USER_A);

    const postIdA = "91111111-1111-4111-8111-111111111111";
    const postIdB = "92222222-2222-4222-8222-222222222222";
    const deliveryAmbigua = "93111111-1111-4111-8111-111111111111";
    const deliveryPublicada = "93111111-1111-4111-8111-111111111112";

    db.tables.marketing_posts!.push(
      {
        id: postIdA,
        organization_id: ORG_A,
        title: "Post Diagnóstico Aurora",
        status: "partially_failed",
        revision: 1,
        approved_revision: 1,
        scheduled_for: "2026-11-10T15:00:00.000Z",
        published_at: "2026-11-10T15:01:00.000Z",
      },
      {
        id: postIdB,
        organization_id: ORG_B,
        title: "Post Confidencial B",
        status: "published",
        revision: 1,
        approved_revision: 1,
        scheduled_for: "2026-11-10T15:00:00.000Z",
        published_at: "2026-11-10T15:01:00.000Z",
      },
    );

    db.tables.marketing_deliveries!.push(
      {
        id: deliveryAmbigua,
        organization_id: ORG_A,
        post_id: postIdA,
        revision: 1,
        connection_id: CONN_PRIMARY_A,
        destination_id: "yt_ch_aurora",
        platform: "youtube",
        provider: PROVEDOR_PRINCIPAL,
        status: "awaiting_reconciliation",
        attempt_count: 1,
        max_attempts: 3,
        next_retry_at: null,
        remote_id: null,
        remote_url: null,
        last_error: "Tempo limite excedido aguardando confirmação",
        last_http_status: null,
        last_outcome: "unknown",
        scheduled_for: "2026-11-10T15:00:00.000Z",
        published_at: null,
        reconciled_at: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
      {
        id: deliveryPublicada,
        organization_id: ORG_A,
        post_id: postIdA,
        revision: 1,
        connection_id: CONN_PRIMARY_A,
        destination_id: "ig_acc_aurora",
        platform: "instagram",
        provider: PROVEDOR_PRINCIPAL,
        status: "published",
        attempt_count: 1,
        max_attempts: 3,
        next_retry_at: null,
        remote_id: "ig_media_001",
        remote_url: "https://instagram.com/p/aurora001",
        last_error: null,
        last_http_status: 200,
        last_outcome: "published",
        scheduled_for: "2026-11-10T15:00:00.000Z",
        published_at: "2026-11-10T15:00:30.000Z",
        reconciled_at: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    );

    db.tables.marketing_metric_snapshots!.push(
      {
        id: randomUUID(),
        organization_id: ORG_A,
        scope_kind: "post",
        post_id: postIdA,
        delivery_id: deliveryPublicada,
        remote_destination_id: "ig_acc_aurora",
        network: "instagram",
        snapshot_date: "2026-11-11",
        impressions: 1840,
        reach: null, // indisponível neste conector/escopo -> DEVE permanecer null!
        views: 920,
        likes: 145,
        comments: 18,
        shares: null, // indisponível -> DEVE permanecer null!
        saves: null, // indisponível -> DEVE permanecer null!
        clicks: null,
        followers: null,
        followers_delta: null,
        engagement_rate: 0.0886,
      },
      {
        id: randomUUID(),
        organization_id: ORG_B,
        scope_kind: "post",
        post_id: postIdB,
        delivery_id: null,
        remote_destination_id: "ig_acc_horizonte",
        network: "instagram",
        snapshot_date: "2026-11-11",
        impressions: 999999,
        reach: 888888,
        views: 777777,
        likes: 55555,
        comments: 4444,
        shares: 3333,
        saves: 2222,
        clicks: 1111,
        followers: 50000,
        followers_delta: 500,
        engagement_rate: 0.5,
      },
    );

    // Empresa A não pode diagnosticar post da Empresa B
    const bloqueioPostB = (await crmMarketingDiagnosticarEntregasEMetricas.handler(
      { post_id: postIdB, days: 30, only_failures: false, limit: 20 },
      ctxA,
    )) as Record<string, unknown>;
    expect(bloqueioPostB.ok).toBe(false);

    const diag = (await crmMarketingDiagnosticarEntregasEMetricas.handler(
      { post_id: postIdA, days: 30, only_failures: false, limit: 20 },
      ctxA,
    )) as {
      ok: boolean;
      deliveries: Array<{
        delivery_id: string;
        status: string;
        recommended_action: string;
      }>;
      metrics_summary: {
        measured_sources_count: number;
        totals: Record<string, number | null>;
        unavailable_metrics: string[];
      };
    };

    expect(diag.ok).toBe(true);
    expect(diag.deliveries).toHaveLength(2);
    const itemAmbiguo = diag.deliveries.find((d) => d.delivery_id === deliveryAmbigua)!;
    expect(itemAmbiguo.recommended_action).toContain("reconciliação");

    // Métricas reais da ORG_A sem contaminar com ORG_B e preservando null onde não há dado
    expect(diag.metrics_summary.measured_sources_count).toBe(1);
    expect(diag.metrics_summary.totals.impressions).toBe(1840);
    expect(diag.metrics_summary.totals.likes).toBe(145);
    expect(diag.metrics_summary.totals.reach).toBeNull();
    expect(diag.metrics_summary.totals.shares).toBeNull();
    expect(diag.metrics_summary.totals.saves).toBeNull();
    expect(diag.metrics_summary.unavailable_metrics).toEqual(
      expect.arrayContaining(["reach", "shares", "saves", "clicks"]),
    );

    // Zero chamadas ocultas de LLM em todas as ferramentas mecânicas!
    expect(generateTextSpy).not.toHaveBeenCalled();
    expect(streamTextSpy).not.toHaveBeenCalled();
  });

  it("provisiona as 6 ferramentas crm_marketing_* e o fluxo oficial no especialista esp_crescimento respeitando o catálogo", () => {
    expect(MARKETING_HERMES_TOOL_IDS).toEqual(SQUAD_HERMES_TOOL_IDS);
    expect(MARKETING_HERMES_TOOL_IDS).toHaveLength(6);

    const catalogMap = new Map(TOOL_CATALOG.map((t) => [t.name, t]));
    for (const id of MARKETING_HERMES_TOOL_IDS) {
      expect(catalogMap.has(id)).toBe(true);
      expect(catalogMap.get(id)?.apenasHumano).toBe(true);
      expect(ehSelecionavelPeloAgente(id)).toBe(false);
    }

    expect(mergeMarketingHermesToolsForSpecialist("esp_crescimento", [], 27)).toEqual([]);
    const baseTools = selectPublishableToolIdsForSpecialist("esp_crescimento", 27);
    const mergedTools = mergeMarketingHermesToolsForSpecialist("esp_crescimento", baseTools, 27);
    expect(mergedTools.length).toBeLessThanOrEqual(27);
    for (const id of MARKETING_HERMES_TOOL_IDS) {
      expect(mergedTools).toContain(id);
    }

    const promptEnriquecido = enrichSpecialistPromptWithMarketingHermes(
      "esp_crescimento",
      "Você é Camila, especialista de Marketing.",
    );
    expect(promptEnriquecido).toContain("crm_marketing_contexto_marca_e_contas");
    expect(promptEnriquecido).toContain("crm_marketing_criar_ou_adaptar_rascunho");
    expect(promptEnriquecido).toContain("crm_marketing_solicitar_aprovacao");
    expect(promptEnriquecido).toContain("crm_marketing_agendar_postagem_aprovada");
    expect(promptEnriquecido).toContain("approved_revision === revision");
  });
});
