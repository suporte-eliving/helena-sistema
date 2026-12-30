/**
 * Tools MCP — Maestro: Campanhas, Prospecção, Links Rastreáveis e Anúncios (9 tools).
 *
 * Operadas exclusivamente por gestores e administradores humanos (`requiresRole: "manager"` ou `"admin"`,
 * `apenasHumano: true` no catálogo). Toda consulta e mutação filtra explicitamente
 * `organization_id = ctx.organizationId`, protege dados pessoais e segredos de mídia, e audita toda escrita.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";

import { ApiError } from "@/lib/api/types";
import { alterarVideoDaFila } from "@/lib/video-approval/edicao";
import { CONFERIR_ENVIO } from "@/lib/video-approval/confirmacao";
import { videosAConferir } from "@/lib/video-approval/conferir-reenvio";
import { confereAprovacao } from "@/lib/video-approval/recibo-da-grade";
import { ABRIR_REVISAO, requerRevisaoIndividual } from "@/lib/video-approval/versao-do-drive";
import { motivoDaPausaDeVideos } from "@/lib/video-approval/fila-de-videos";
import { inspectMediaBuffer } from "@/lib/channels/marketing/media-inspector";
import { findExistingEstudioMarketingAsset, registerEstudioMarketingAsset, estudioMarketingAssetIdentity } from "@/lib/channels/marketing/service";
import { DRIVE_ONLY_MESSAGE, isMarketingDriveMode } from "@/lib/marketing/drive-mode";
import { MAX_MEDIA_BYTES } from "@/lib/messaging/media/types";
import { TOOLS_HANDLER_MARKETING_HERMES, governarPublicacaoSocialDoEstudio } from "./marketing-hermes";
import { audit } from "@/lib/audit";
import { roleAtLeast } from "@/lib/auth/types";
import { marcaDaSaida } from "@/lib/branding/saida";
import {
  consultarStatusPostCrm,
  listarContasPublicacaoCrm,
} from "@/lib/channels/social/publicacao";
import {
  cabecalhosAssinadosDoEstudio,
  urlInternaDoEstudio,
} from "@/lib/estudio/assinatura-proxy";
import { diagnosticarContasIaDoEstudio } from "@/lib/estudio/contas-ia";
import { sintetizarLocucaoElevenLabsEstudio } from "@/lib/estudio/elevenlabs";
import { gerarCopySocialMultiRede } from "@/lib/estudio/social-copy-ai";
import { garantirEstudioRodando } from "@/lib/estudio/supervisor";
import {
  agendarAcao,
  cancelarAcao,
  carregarCampanha,
  iniciarAcao,
  pausarAcao,
  prepararAcao,
} from "@/lib/campanhas/acoes";
import { FILTRO_VAZIO, filtroDeAudienciaSchema } from "@/lib/campanhas/audiencia";
import {
  decidirConteudo,
  decidirVelocidade,
  lerModoDoCanal,
} from "@/lib/campanhas/conteudo-do-canal";
import { baseLegalValida } from "@/lib/campanhas/elegibilidade";
import {
  enderecoValido,
  finalDoEndereco,
  hashDoEndereco,
} from "@/lib/campanhas/exclusoes";
import { ehEditavel } from "@/lib/campanhas/maquina-de-estados";
import { variaveisDaCampanhaSchema } from "@/lib/campanhas/modelo";
import { gravarPool, lerPoolExtra } from "@/lib/campanhas/pool-de-numeros";
import { preverAudiencia } from "@/lib/campanhas/preparacao";
import { TEXTO_DA_EXCLUSAO } from "@/lib/campanhas/tipos";
import {
  contaEnviadas,
  lerEstadoDaConexao,
  lerPendencias,
} from "@/lib/conversoes/estado-da-conexao";
import { listarRegrasGoogle } from "@/lib/conversoes/regras-google";
import { listarRegrasMeta } from "@/lib/conversoes/regras-meta";
import { normalizarUtm } from "@/lib/leads/origem-do-site";
import type { McpContext, McpToolDefinition } from "@/lib/mcp/types";
import { lerEstadoDaConexaoGoogle } from "@/lib/plataformas-de-anuncio/google/estado-da-conexao";
import { linkSchema } from "@/lib/plataformas-de-anuncio/rastreio/contrato";
import { listarLinks, metricasLinks } from "@/lib/plataformas-de-anuncio/rastreio/links";
import {
  campaignConfigSchema,
  normalizeProspectPhone,
  searchSchema,
} from "@/lib/prospecting/schema";
import {
  sincronizarPastaDrive,
  temDriveConectadoViaMaton,
} from "@/lib/video-approval/google-drive";
import {
  garantirBucketMidiaSocial,
  publicarVideoDaFila,
} from "@/lib/video-approval/publisher";
import {
  calcularProximosHorariosDaGrade,
  intercalarPorPersonagem,
  resolverContasDestino,
} from "@/lib/video-approval/schedule";
import {
  DEFAULT_PUBLISH_SLOTS,
  MAX_SOCIAL_VIDEO_BYTES,
  VIDEO_APPROVAL_STATUSES,
  videoTargetAccountSchema,
  type VideoTargetAccount,
} from "@/lib/video-approval/types";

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

// ─── 1. crm_list_and_get_campaigns ───────────────────────────────────────────

const listAndGetCampaignsShape = {
  campaign_id: z
    .string()
    .uuid()
    .optional()
    .describe("ID de uma campanha específica para obter resumo detalhado de destinatários."),
  status: z
    .enum(["draft", "preparing", "ready", "scheduled", "running", "paused", "completed", "cancelled", "failed"])
    .optional()
    .describe("Filtra campanhas pelo status atual."),
  include_templates: z
    .boolean()
    .default(true)
    .describe("Se verdadeiro, inclui os modelos de texto salvos em campaign_templates."),
  limit: z.number().int().min(1).max(100).default(30).describe("Máximo de campanhas retornadas."),
};

export const crmListAndGetCampaigns: McpToolDefinition<typeof listAndGetCampaignsShape> = {
  name: "crm_list_and_get_campaigns",
  description:
    "Lista campanhas de disparo (campaigns), métricas agregadas de destinatários (campaign_recipients) e modelos salvos (campaign_templates) da organização.",
  inputSchema: listAndGetCampaignsShape,
  category: "read",
  requiresRole: "manager",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    let query = ctx.supabase
      .from("campaigns")
      .select(
        "id, name, description, status, channel_session_id, message_mode, message_body, provider_template_name, provider_template_language, base_legal, lia_ref, audience_filter, velocidade, split_messages, intervalo_segundos, janela_inicio_hora, janela_fim_hora, teto_diario, teto_horario, snapshot_total, snapshot_eligible, snapshot_excluded, scheduled_at, started_at, paused_at, completed_at, cancelled_at, failure_code, failure_detail, created_at, updated_at",
      )
      .eq("organization_id", ctx.organizationId)
      .order("created_at", { ascending: false })
      .limit(input.limit);

    if (input.campaign_id) query = query.eq("id", input.campaign_id);
    if (input.status) query = query.eq("status", input.status);

    const [campanhasRes, templatesRes] = await Promise.all([
      query,
      input.include_templates
        ? ctx.supabase
            .from("campaign_templates")
            .select("id, name, body, created_at, updated_at")
            .eq("organization_id", ctx.organizationId)
            .order("name", { ascending: true })
            .limit(100)
        : Promise.resolve({ data: [], error: null }),
    ]);

    if (campanhasRes.error) {
      throw new Error(`crm_list_and_get_campaigns: ${campanhasRes.error.message}`);
    }
    if (templatesRes.error) {
      throw new Error(`crm_list_and_get_campaigns (templates): ${templatesRes.error.message}`);
    }

    const campanhas = campanhasRes.data ?? [];
    if (campanhas.length === 0) {
      return {
        campaigns: [],
        total: 0,
        templates: templatesRes.data ?? [],
      };
    }

    const ids = campanhas.map((c) => c.id);
    const { data: destinatarios, error: erroDest } = await ctx.supabase
      .from("campaign_recipients")
      .select("campaign_id, status, eligibility_status, delivered_at, read_at, replied_at, opted_out_at")
      .eq("organization_id", ctx.organizationId)
      .in("campaign_id", ids)
      .limit(10000);

    if (erroDest) {
      throw new Error(`crm_list_and_get_campaigns (recipients): ${erroDest.message}`);
    }

    interface MetricasDestinatarios {
      total_rows: number;
      eligible: number;
      excluded: number;
      pending: number;
      sent: number;
      delivered: number;
      read: number;
      replied: number;
      failed: number;
      cancelled: number;
      opted_out: number;
    }

    const metricasPorCampanha = new Map<string, MetricasDestinatarios>();
    for (const r of destinatarios ?? []) {
      const m = metricasPorCampanha.get(r.campaign_id) ?? {
        total_rows: 0,
        eligible: 0,
        excluded: 0,
        pending: 0,
        sent: 0,
        delivered: 0,
        read: 0,
        replied: 0,
        failed: 0,
        cancelled: 0,
        opted_out: 0,
      };
      m.total_rows += 1;
      if (r.eligibility_status === "eligible") m.eligible += 1;
      else m.excluded += 1;

      if (r.status === "pending" || r.status === "queued" || r.status === "sending") m.pending += 1;
      else if (r.status === "sent") m.sent += 1;
      else if (r.status === "failed") m.failed += 1;
      else if (r.status === "cancelled") m.cancelled += 1;

      if (r.delivered_at) m.delivered += 1;
      if (r.read_at) m.read += 1;
      if (r.replied_at) m.replied += 1;
      if (r.opted_out_at) m.opted_out += 1;

      metricasPorCampanha.set(r.campaign_id, m);
    }

    const resultado = campanhas.map((c) => ({
      ...c,
      recipient_metrics: metricasPorCampanha.get(c.id) ?? {
        total_rows: 0,
        eligible: c.snapshot_eligible,
        excluded: c.snapshot_excluded,
        pending: 0,
        sent: 0,
        delivered: 0,
        read: 0,
        replied: 0,
        failed: 0,
        cancelled: 0,
        opted_out: 0,
      },
    }));

    return {
      campaigns: resultado,
      total: resultado.length,
      templates: templatesRes.data ?? [],
    };
  },
};

// ─── 2. crm_preview_campaign_audience ────────────────────────────────────────

const previewCampaignAudienceShape = {
  com_alguma_tag: z
    .array(z.string().trim().min(1).max(40))
    .max(10)
    .optional()
    .describe("Contatos que tenham pelo menos um destes marcadores."),
  com_todas_tags: z
    .array(z.string().trim().min(1).max(40))
    .max(10)
    .optional()
    .describe("Contatos que tenham todos estes marcadores."),
  sem_tags: z
    .array(z.string().trim().min(1).max(40))
    .max(10)
    .optional()
    .describe("Excluir contatos com qualquer um destes marcadores."),
  origens: z
    .array(z.string().trim().min(1).max(40))
    .max(20)
    .optional()
    .describe("Filtrar pela origem do contato (contacts.source)."),
  funis: z
    .array(z.string().uuid())
    .max(20)
    .optional()
    .describe("IDs de funis onde o contato possui negócio."),
  etapas: z
    .array(z.string().uuid())
    .max(50)
    .optional()
    .describe("IDs de etapas de funil onde o contato possui negócio."),
  situacoes_do_negocio: z
    .array(z.enum(["open", "won", "lost"]))
    .max(3)
    .optional()
    .describe("Situações do negócio ('open', 'won', 'lost')."),
  sem_interacao_ha_dias: z
    .number()
    .int()
    .min(1)
    .max(3650)
    .optional()
    .describe("Contatos sem interação há pelo menos N dias."),
  com_interacao_ha_dias: z
    .number()
    .int()
    .min(0)
    .max(3650)
    .optional()
    .describe("Contatos com interação nos últimos N dias."),
  message_body: z
    .string()
    .max(4096)
    .optional()
    .describe("Texto opcional da mensagem para conferir se alguma variável falta nos contatos."),
  limite: z
    .number()
    .int()
    .min(1)
    .max(5000)
    .default(500)
    .describe("Teto da amostra avaliada (máximo 5000)."),
};

export const crmPreviewCampaignAudience: McpToolDefinition<typeof previewCampaignAudienceShape> = {
  name: "crm_preview_campaign_audience",
  description:
    "Calcula sem gravar quantos contatos ativos (não bloqueados e não suprimidos) são elegíveis para uma campanha conforme filtros de marcadores, origem, etapa de funil ou dias sem interação.",
  inputSchema: previewCampaignAudienceShape,
  category: "read",
  requiresRole: "manager",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    const filtroCru = {
      ...FILTRO_VAZIO,
      ...(input.com_alguma_tag ? { com_alguma_tag: input.com_alguma_tag } : {}),
      ...(input.com_todas_tags ? { com_todas_tags: input.com_todas_tags } : {}),
      ...(input.sem_tags ? { sem_tags: input.sem_tags } : {}),
      ...(input.origens ? { origens: input.origens } : {}),
      ...(input.funis ? { funis: input.funis } : {}),
      ...(input.etapas ? { etapas: input.etapas } : {}),
      ...(input.situacoes_do_negocio ? { situacoes_do_negocio: input.situacoes_do_negocio } : {}),
      ...(input.sem_interacao_ha_dias !== undefined
        ? { sem_interacao_ha_dias: input.sem_interacao_ha_dias }
        : {}),
      ...(input.com_interacao_ha_dias !== undefined
        ? { com_interacao_ha_dias: input.com_interacao_ha_dias }
        : {}),
      limite: input.limite,
    };

    const validado = filtroDeAudienciaSchema.safeParse(filtroCru);
    if (!validado.success) {
      return {
        error:
          validado.error.issues[0]?.message ??
          "Informe pelo menos um critério de recorte (marcadores, origem, funil/etapa ou dias de interação).",
      };
    }

    const previa = await preverAudiencia(ctx.supabase, {
      organizationId: ctx.organizationId,
      filtro: validado.data,
      corpo: input.message_body ?? "",
      agora: new Date(),
    });

    const motivosDetalhados = Object.entries(previa.motivos).map(([codigo, quantidade]) => ({
      code: codigo,
      label: TEXTO_DA_EXCLUSAO[codigo as keyof typeof TEXTO_DA_EXCLUSAO] ?? codigo,
      count: quantidade ?? 0,
    }));

    return {
      total_matched: previa.total,
      eligible_count: previa.elegiveis,
      excluded_count: previa.excluidos,
      truncated: previa.truncado,
      exclusion_reasons: motivosDetalhados,
      sample: previa.amostra,
    };
  },
};

// ─── 3. crm_create_or_update_campaign_draft ──────────────────────────────────

const createOrUpdateCampaignDraftShape = {
  campaign_id: z
    .string()
    .uuid()
    .optional()
    .describe("ID da campanha existente em rascunho para atualizar; omita para criar nova."),
  name: z
    .string()
    .trim()
    .min(2)
    .max(160)
    .optional()
    .describe("Nome da campanha (obrigatório ao criar)."),
  description: z.string().trim().max(500).nullable().optional().describe("Descrição interna."),
  channel_session_id: z
    .string()
    .uuid()
    .optional()
    .describe("ID da conexão de canal principal da organização (obrigatório ao criar)."),
  extra_channel_session_ids: z
    .array(z.string().uuid())
    .max(20)
    .optional()
    .describe("IDs extras de conexões da organização para rodízio de envio."),
  base_legal: z
    .preprocess(
      (v) =>
        v === "legitimo_interesse"
          ? "legitimate_interest"
          : v === "consentimento"
            ? "consent"
            : v,
      z.enum(["consent", "legitimate_interest"]),
    )
    .optional()
    .describe("Base legal LGPD ('consent' ou 'legitimate_interest')."),
  lia_ref: z
    .string()
    .trim()
    .max(240)
    .nullable()
    .optional()
    .describe("Referência do relatório de legítimo interesse (obrigatória quando base_legal='legitimo_interesse')."),
  message_mode: z
    .enum(["text", "template"])
    .optional()
    .describe("Modo da mensagem conforme capacidade da conexão ('text' ou 'template')."),
  message_body: z
    .string()
    .max(4096)
    .nullable()
    .optional()
    .describe("Texto da campanha (para conexões de texto livre)."),
  provider_template_name: z
    .string()
    .trim()
    .max(120)
    .nullable()
    .optional()
    .describe("Nome do modelo aprovado na conexão oficial."),
  provider_template_language: z
    .string()
    .trim()
    .max(20)
    .nullable()
    .optional()
    .describe("Idioma do modelo aprovado (ex.: 'pt_BR')."),
  provider_template_variables: z
    .record(z.string(), z.unknown())
    .optional()
    .describe("Mapa de variáveis do modelo oficial."),
  audience_filter: z
    .record(z.string(), z.unknown())
    .optional()
    .describe("Filtro de público estruturado (com_alguma_tag, com_todas_tags, sem_tags, funis, etapas, origens, sem_interacao_ha_dias, limite)."),
  velocidade: z
    .enum(["gradual", "rapida"])
    .optional()
    .describe("Velocidade de disparo ('gradual' ou 'rapida' para modelo oficial)."),
  split_messages: z
    .boolean()
    .optional()
    .describe("Se verdadeiro, divide parágrafos em balões separados."),
  intervalo_segundos: z
    .number()
    .int()
    .min(15)
    .max(3600)
    .nullable()
    .optional()
    .describe("Intervalo em segundos entre envios."),
  janela_inicio_hora: z
    .number()
    .int()
    .min(0)
    .max(23)
    .nullable()
    .optional()
    .describe("Hora de início da janela diária (0 a 23)."),
  janela_fim_hora: z
    .number()
    .int()
    .min(1)
    .max(24)
    .nullable()
    .optional()
    .describe("Hora de término da janela diária (1 a 24)."),
  teto_diario: z
    .number()
    .int()
    .min(1)
    .max(10000)
    .nullable()
    .optional()
    .describe("Limite máximo de envios por dia."),
  teto_horario: z
    .number()
    .int()
    .min(1)
    .max(1000)
    .nullable()
    .optional()
    .describe("Limite máximo de envios por hora."),
};

export const crmCreateOrUpdateCampaignDraft: McpToolDefinition<
  typeof createOrUpdateCampaignDraftShape
> = {
  name: "crm_create_or_update_campaign_draft",
  description:
    "Cria uma nova campanha em rascunho (status = 'draft') ou atualiza os dados de uma campanha editável em campaigns, validando conexão, base legal LGPD e filtro de público.",
  inputSchema: createOrUpdateCampaignDraftShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const { actorUserId, actorApiTokenId } = atorDoContexto(ctx);

    let filtroValidado: Record<string, unknown> | undefined;
    if (input.audience_filter !== undefined) {
      const f = filtroDeAudienciaSchema.safeParse({
        ...FILTRO_VAZIO,
        ...input.audience_filter,
      });
      if (!f.success) {
        return { error: `audience_filter inválido: ${f.error.issues[0]?.message ?? "verifique os campos"}` };
      }
      filtroValidado = f.data;
    }

    let variaveisValidadas: z.infer<typeof variaveisDaCampanhaSchema> | undefined;
    if (input.provider_template_variables !== undefined) {
      const v = variaveisDaCampanhaSchema.safeParse(input.provider_template_variables);
      if (!v.success) {
        return { error: "provider_template_variables inválido." };
      }
      variaveisValidadas = v.data;
    }

    if (input.campaign_id) {
      const carregada = await carregarCampanha(ctx.supabase, ctx.organizationId, input.campaign_id);
      if (!carregada.ok) return { error: carregada.mensagem };
      const atual = carregada.campanha;

      if (!ehEditavel(atual.status)) {
        return {
          error: `Esta campanha está em "${atual.status}" e não pode ser editada como rascunho.`,
        };
      }

      const baseLegalFinal = input.base_legal ?? atual.base_legal;
      const liaRefFinal = input.lia_ref !== undefined ? input.lia_ref : atual.lia_ref;
      if (!baseLegalValida({ baseLegal: baseLegalFinal, liaRef: liaRefFinal })) {
        return {
          error:
            "Quando base_legal é 'legitimo_interesse', é obrigatório preencher lia_ref (mínimo 3 caracteres).",
        };
      }

      const inicioFinal =
        input.janela_inicio_hora !== undefined ? input.janela_inicio_hora : atual.janela_inicio_hora;
      const fimFinal =
        input.janela_fim_hora !== undefined ? input.janela_fim_hora : atual.janela_fim_hora;
      if ((inicioFinal === null) !== (fimFinal === null)) {
        return { error: "Informe início e fim da janela juntos, ou deixe ambos nulos." };
      }
      if (inicioFinal !== null && fimFinal !== null && inicioFinal >= fimFinal) {
        return { error: "janela_inicio_hora precisa ser menor que janela_fim_hora." };
      }

      const canalPrincipal = input.channel_session_id ?? atual.channel_session_id;
      const canalInfo = await lerModoDoCanal(ctx.supabase, ctx.organizationId, canalPrincipal);
      if (!canalInfo.existe) {
        return { error: "Conexão de canal não encontrada nesta organização." };
      }

      const extrasAtuais =
        input.extra_channel_session_ids !== undefined
          ? input.extra_channel_session_ids
          : await lerPoolExtra(ctx.supabase, ctx.organizationId, atual.id);

      const conteudo = await decidirConteudo(ctx.supabase, {
        organizationId: ctx.organizationId,
        channelSessionId: canalPrincipal,
        extras: extrasAtuais,
        modoDoCanal: canalInfo.modo,
        pedido: {
          message_mode: input.message_mode,
          message_body: input.message_body !== undefined ? input.message_body : atual.message_body,
          provider_template_name:
            input.provider_template_name !== undefined
              ? input.provider_template_name
              : atual.provider_template_name,
          provider_template_language:
            input.provider_template_language !== undefined
              ? input.provider_template_language
              : atual.provider_template_language,
          provider_template_variables:
            variaveisValidadas ??
            (atual.provider_template_variables as z.infer<typeof variaveisDaCampanhaSchema>),
        },
      });
      if (!conteudo.ok) return { error: conteudo.mensagem };

      const vel = decidirVelocidade({
        pedida: input.velocidade,
        atual: atual.velocidade,
        modo: conteudo.modo,
      });
      if (!vel.ok) return { error: vel.mensagem };

      const mudouConteudo =
        input.message_body !== undefined ||
        input.provider_template_name !== undefined ||
        input.provider_template_language !== undefined ||
        input.provider_template_variables !== undefined;

      const patch: Record<string, unknown> = {
        status: "draft",
        prepared_at: null,
        scheduled_at: null,
        channel_session_id: canalPrincipal,
        base_legal: baseLegalFinal,
        lia_ref: liaRefFinal,
        ...conteudo.colunas,
        velocidade: vel.velocidade,
        updated_by: actorUserId,
        updated_at: new Date().toISOString(),
      };
      if (input.name !== undefined) patch.name = input.name;
      if (input.description !== undefined) patch.description = input.description;
      if (input.message_body !== undefined) patch.message_body = input.message_body;
      if (filtroValidado !== undefined) patch.audience_filter = filtroValidado;
      if (input.split_messages !== undefined) patch.split_messages = input.split_messages;
      if (input.intervalo_segundos !== undefined) patch.intervalo_segundos = input.intervalo_segundos;
      if (input.janela_inicio_hora !== undefined) patch.janela_inicio_hora = input.janela_inicio_hora;
      if (input.janela_fim_hora !== undefined) patch.janela_fim_hora = input.janela_fim_hora;
      if (input.teto_diario !== undefined) patch.teto_diario = input.teto_diario;
      if (input.teto_horario !== undefined) patch.teto_horario = input.teto_horario;
      if (mudouConteudo) patch.content_version = atual.content_version + 1;

      const { data: atualizada, error } = await ctx.supabase
        .from("campaigns")
        .update(patch)
        .eq("organization_id", ctx.organizationId)
        .eq("id", atual.id)
        .select(
          "id, name, status, channel_session_id, message_mode, base_legal, velocidade, content_version, updated_at",
        )
        .single();

      if (error) throw new Error(`crm_create_or_update_campaign_draft (update): ${error.message}`);

      if (input.extra_channel_session_ids !== undefined) {
        await gravarPool(ctx.supabase, {
          organizationId: ctx.organizationId,
          campanhaId: atual.id,
          principal: canalPrincipal,
          extras: input.extra_channel_session_ids,
        });
      }

      return { action: "updated", campaign: atualizada };
    }

    // Criação de novo rascunho
    if (!input.name || !input.channel_session_id || !input.base_legal) {
      return {
        error:
          "Para criar uma campanha em rascunho, informe name, channel_session_id e base_legal.",
      };
    }
    if (!baseLegalValida({ baseLegal: input.base_legal, liaRef: input.lia_ref ?? null })) {
      return {
        error:
          "Quando base_legal é 'legitimo_interesse', informe lia_ref com pelo menos 3 caracteres.",
      };
    }

    const inicio = input.janela_inicio_hora ?? null;
    const fim = input.janela_fim_hora ?? null;
    if ((inicio === null) !== (fim === null)) {
      return { error: "Informe janela_inicio_hora e janela_fim_hora juntos, ou omita ambos." };
    }
    if (inicio !== null && fim !== null && inicio >= fim) {
      return { error: "janela_inicio_hora precisa ser menor que janela_fim_hora." };
    }

    const canalInfo = await lerModoDoCanal(
      ctx.supabase,
      ctx.organizationId,
      input.channel_session_id,
    );
    if (!canalInfo.existe) {
      return { error: "Conexão (channel_session_id) não encontrada nesta organização." };
    }

    const extras = input.extra_channel_session_ids ?? [];
    const conteudo = await decidirConteudo(ctx.supabase, {
      organizationId: ctx.organizationId,
      channelSessionId: input.channel_session_id,
      extras,
      modoDoCanal: canalInfo.modo,
      pedido: {
        message_mode: input.message_mode,
        message_body: input.message_body,
        provider_template_name: input.provider_template_name,
        provider_template_language: input.provider_template_language,
        provider_template_variables: variaveisValidadas,
      },
    });
    if (!conteudo.ok) return { error: conteudo.mensagem };

    const vel = decidirVelocidade({
      pedida: input.velocidade,
      atual: "gradual",
      modo: conteudo.modo,
    });
    if (!vel.ok) return { error: vel.mensagem };

    const { data: criada, error } = await ctx.supabase
      .from("campaigns")
      .insert({
        organization_id: ctx.organizationId,
        name: input.name,
        description: input.description ?? null,
        status: "draft",
        channel_session_id: input.channel_session_id,
        base_legal: input.base_legal,
        lia_ref: input.lia_ref ?? null,
        message_body: input.message_body ?? null,
        ...conteudo.colunas,
        audience_filter: filtroValidado ?? FILTRO_VAZIO,
        velocidade: vel.velocidade,
        split_messages: input.split_messages ?? false,
        intervalo_segundos: input.intervalo_segundos ?? null,
        janela_inicio_hora: inicio,
        janela_fim_hora: fim,
        teto_diario: input.teto_diario ?? null,
        teto_horario: input.teto_horario ?? null,
        created_by: actorUserId,
        updated_by: actorUserId,
      })
      .select("id, name, status, channel_session_id, message_mode, base_legal, velocidade, created_at")
      .single();

    if (error) throw new Error(`crm_create_or_update_campaign_draft (insert): ${error.message}`);

    if (extras.length > 0) {
      await gravarPool(ctx.supabase, {
        organizationId: ctx.organizationId,
        campanhaId: criada.id,
        principal: input.channel_session_id,
        extras,
      });
    }

    void audit({
      action: "campaign.created",
      actorUserId,
      actorApiTokenId,
      organizationId: ctx.organizationId,
      resourceType: "campaigns",
      resourceId: criada.id,
      requestId: ctx.requestId,
      bypassedRls: true,
      metadata: {
        base_legal: criada.base_legal,
        message_mode: criada.message_mode,
      },
    });

    return { action: "created", campaign: criada };
  },
};

// ─── 4. crm_control_campaign_status ──────────────────────────────────────────

const controlCampaignStatusShape = {
  campaign_id: z.string().uuid().describe("ID da campanha em campaigns."),
  action: z
    .enum(["prepare", "schedule", "pause", "resume", "cancel"])
    .describe("Ação sobre o andamento da campanha: preparar público ('prepare'), agendar início ('schedule'), pausar ('pause'), retomar ('resume') ou cancelar ('cancel')."),
  scheduled_at: z
    .preprocess((v) => {
      if (typeof v !== "string") return v;
      const limpo = v.trim();
      const dt = new Date(limpo);
      return Number.isNaN(dt.getTime()) ? limpo : dt.toISOString();
    }, z.string().datetime())
    .optional()
    .describe("Data/hora ISO-8601 UTC no futuro para iniciar a campanha (obrigatória quando action='schedule')."),
};

export const crmControlCampaignStatus: McpToolDefinition<typeof controlCampaignStatusShape> = {
  name: "crm_control_campaign_status",
  description:
    "Controla o ciclo de vida de uma campanha em campaigns: prepara o snapshot de destinatários, agenda o horário de início, pausa envios, retoma campanha pausada ou cancela definitivamente.",
  inputSchema: controlCampaignStatusShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const { actorUserId, actorApiTokenId } = atorDoContexto(ctx);
    const agora = new Date();

    let carregada = await carregarCampanha(ctx.supabase, ctx.organizationId, input.campaign_id);
    if (!carregada.ok) return { error: carregada.mensagem };

    if (input.action === "prepare") {
      const r = await prepararAcao(ctx.supabase, carregada.campanha, agora);
      if (!r.ok) return { error: r.mensagem };

      void audit({
        action: "campaign.prepared",
        actorUserId,
        actorApiTokenId,
        organizationId: ctx.organizationId,
        resourceType: "campaigns",
        resourceId: input.campaign_id,
        requestId: ctx.requestId,
        bypassedRls: true,
        metadata: r.resumo,
      });

      return { action: "prepared", campaign_id: input.campaign_id, snapshot: r.resumo };
    }

    if (input.action === "schedule") {
      if (!input.scheduled_at) {
        return { error: "Informe scheduled_at (ISO-8601 no futuro) para agendar a campanha." };
      }
      const quando = new Date(input.scheduled_at);
      if (Number.isNaN(quando.getTime())) {
        return { error: "scheduled_at inválido." };
      }

      // Se ainda estiver em rascunho, prepara automaticamente antes de agendar
      if (carregada.campanha.status === "draft") {
        const prep = await prepararAcao(ctx.supabase, carregada.campanha, agora);
        if (!prep.ok) return { error: prep.mensagem };
        void audit({
          action: "campaign.prepared",
          actorUserId,
          actorApiTokenId,
          organizationId: ctx.organizationId,
          resourceType: "campaigns",
          resourceId: input.campaign_id,
          requestId: ctx.requestId,
          bypassedRls: true,
          metadata: prep.resumo,
        });
        carregada = await carregarCampanha(ctx.supabase, ctx.organizationId, input.campaign_id);
        if (!carregada.ok) return { error: carregada.mensagem };
      }

      const r = await agendarAcao(ctx.supabase, carregada.campanha, quando, agora);
      if (!r.ok) return { error: r.mensagem };

      void audit({
        action: "campaign.scheduled",
        actorUserId,
        actorApiTokenId,
        organizationId: ctx.organizationId,
        resourceType: "campaigns",
        resourceId: input.campaign_id,
        requestId: ctx.requestId,
        bypassedRls: true,
        metadata: { scheduled_at: quando.toISOString() },
      });

      return {
        action: "scheduled",
        campaign_id: input.campaign_id,
        status: "scheduled",
        scheduled_at: quando.toISOString(),
      };
    }

    if (input.action === "pause") {
      const r = await pausarAcao(ctx.supabase, carregada.campanha, agora);
      if (!r.ok) return { error: r.mensagem };

      void audit({
        action: "campaign.paused",
        actorUserId,
        actorApiTokenId,
        organizationId: ctx.organizationId,
        resourceType: "campaigns",
        resourceId: input.campaign_id,
        requestId: ctx.requestId,
        bypassedRls: true,
      });

      return { action: "paused", campaign_id: input.campaign_id, status: "paused" };
    }

    if (input.action === "resume") {
      if (carregada.campanha.status !== "paused") {
        return { error: "Apenas campanhas pausadas podem ser retomadas por esta ação." };
      }
      const r = await iniciarAcao(ctx.supabase, carregada.campanha, agora);
      if (!r.ok) return { error: r.mensagem };

      void audit({
        action: "campaign.resumed",
        actorUserId,
        actorApiTokenId,
        organizationId: ctx.organizationId,
        resourceType: "campaigns",
        resourceId: input.campaign_id,
        requestId: ctx.requestId,
        bypassedRls: true,
      });

      return { action: "resumed", campaign_id: input.campaign_id, status: "running" };
    }

    // cancel
    const r = await cancelarAcao(ctx.supabase, carregada.campanha, agora);
    if (!r.ok) return { error: r.mensagem };

    void audit({
      action: "campaign.cancelled",
      actorUserId,
      actorApiTokenId,
      organizationId: ctx.organizationId,
      resourceType: "campaigns",
      resourceId: input.campaign_id,
      requestId: ctx.requestId,
      bypassedRls: true,
      metadata: { cancelados: r.cancelados },
    });

    return {
      action: "cancelled",
      campaign_id: input.campaign_id,
      status: "cancelled",
      cancelled_recipients: r.cancelados,
    };
  },
};

// ─── 5. crm_manage_campaign_suppressions ─────────────────────────────────────

const manageCampaignSuppressionsShape = {
  action: z
    .enum(["add", "remove"])
    .describe("Adicionar ('add') ou remover ('remove') da lista operacional de não perturbe em campanhas."),
  phone: z
    .string()
    .trim()
    .min(8)
    .max(30)
    .optional()
    .describe("Número de telefone com DDI/DDD (opcional se informar contact_id com telefone ou suppression_id em remove)."),
  contact_id: z
    .string()
    .uuid()
    .optional()
    .describe("ID do contato na organização (resolve o telefone automaticamente se phone não vier)."),
  suppression_id: z
    .string()
    .uuid()
    .optional()
    .describe("ID da linha em campaign_suppressions (opcional em 'remove')."),
  reason: z
    .string()
    .trim()
    .max(240)
    .optional()
    .describe("Motivo operacional da exclusão de campanhas."),
};

export const crmManageCampaignSuppressions: McpToolDefinition<
  typeof manageCampaignSuppressionsShape
> = {
  name: "crm_manage_campaign_suppressions",
  description:
    "Adiciona ou remove um telefone/contato da lista operacional de não-perturbe de campanhas (campaign_suppressions), gravando apenas hash SHA-256 e final mascarado.",
  inputSchema: manageCampaignSuppressionsShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  redigirParaAuditoria: (args) => {
    const copia = { ...args };
    if (typeof copia.phone === "string") {
      copia.phone = `***${finalDoEndereco(copia.phone)}`;
    }
    return copia;
  },
  handler: async (input, ctx) => {
    const { actorUserId, actorApiTokenId } = atorDoContexto(ctx);

    let telefoneBruto = input.phone ?? null;
    let contactIdValidado: string | null = null;

    if (input.contact_id) {
      const { data: contato } = await ctx.supabase
        .from("contacts")
        .select("id, phone_number")
        .eq("organization_id", ctx.organizationId)
        .eq("id", input.contact_id)
        .maybeSingle();
      if (!contato) return { error: "Contato não encontrado nesta organização." };
      contactIdValidado = contato.id;
      if (!telefoneBruto) telefoneBruto = contato.phone_number;
    }

    if (input.action === "add") {
      if (!telefoneBruto || !enderecoValido(telefoneBruto)) {
        return {
          error:
            "Informe um telefone válido com código do país (ex.: +5511999990000) ou um contato com telefone válido.",
        };
      }

      const hash = hashDoEndereco(telefoneBruto);
      const tail = finalDoEndereco(telefoneBruto);

      const { data: gravado, error } = await ctx.supabase
        .from("campaign_suppressions")
        .upsert(
          {
            organization_id: ctx.organizationId,
            recipient_address_hash: hash,
            address_tail: tail,
            contact_id: contactIdValidado,
            reason: input.reason ?? null,
            source: "manual",
            created_by: actorUserId,
          },
          { onConflict: "organization_id,recipient_address_hash" },
        )
        .select("id, address_tail, contact_id, reason, source, created_at")
        .single();

      if (error) throw new Error(`crm_manage_campaign_suppressions (add): ${error.message}`);

      void audit({
        action: "campaign.suppression_added",
        actorUserId,
        actorApiTokenId,
        organizationId: ctx.organizationId,
        resourceType: "campaign_suppressions",
        resourceId: gravado.id,
        requestId: ctx.requestId,
        bypassedRls: true,
        metadata: { address_tail: tail, contact_id: contactIdValidado },
      });

      return { action: "added", suppression: gravado };
    }

    // remove
    let queryBusca = ctx.supabase
      .from("campaign_suppressions")
      .select("id, address_tail, contact_id")
      .eq("organization_id", ctx.organizationId);

    if (input.suppression_id) {
      queryBusca = queryBusca.eq("id", input.suppression_id);
    } else if (telefoneBruto && enderecoValido(telefoneBruto)) {
      queryBusca = queryBusca.eq("recipient_address_hash", hashDoEndereco(telefoneBruto));
    } else if (contactIdValidado) {
      queryBusca = queryBusca.eq("contact_id", contactIdValidado);
    } else {
      return {
        error: "Para remover da lista, informe suppression_id, phone válido ou contact_id.",
      };
    }

    const { data: alvos, error: erroAlvos } = await queryBusca;
    if (erroAlvos) throw new Error(`crm_manage_campaign_suppressions: ${erroAlvos.message}`);
    if (!alvos || alvos.length === 0) {
      return { error: "Registro não encontrado na lista de exclusão de campanhas." };
    }

    const idsRemover = alvos.map((a) => a.id);
    const { error: erroDel } = await ctx.supabase
      .from("campaign_suppressions")
      .delete()
      .eq("organization_id", ctx.organizationId)
      .in("id", idsRemover);

    if (erroDel) throw new Error(`crm_manage_campaign_suppressions (remove): ${erroDel.message}`);

    for (const alvo of alvos) {
      void audit({
        action: "campaign.suppression_removed",
        actorUserId,
        actorApiTokenId,
        organizationId: ctx.organizationId,
        resourceType: "campaign_suppressions",
        resourceId: alvo.id,
        requestId: ctx.requestId,
        bypassedRls: true,
        metadata: { address_tail: alvo.address_tail },
      });
    }

    return { action: "removed", removed_count: idsRemover.length, ids: idsRemover };
  },
};

// ─── 6. crm_list_prospecting_campaigns ───────────────────────────────────────

const listProspectingCampaignsShape = {
  campaign_id: z
    .string()
    .uuid()
    .optional()
    .describe("ID de uma campanha de prospecção específica para listar também seus candidatos."),
  status: z
    .enum(["draft", "running", "paused", "completed", "failed"])
    .optional()
    .describe("Filtra campanhas de prospecção pelo status."),
  candidate_status: z
    .enum(["new", "queued", "sent", "skipped", "failed"])
    .optional()
    .describe("Filtra os candidatos retornados pelo status de abordagem."),
  limit: z.number().int().min(1).max(100).default(25).describe("Máximo de campanhas retornadas."),
  candidates_limit: z
    .number()
    .int()
    .min(1)
    .max(200)
    .default(50)
    .describe("Máximo de candidatos retornados quando campaign_id é informado."),
};

export const crmListProspectingCampaigns: McpToolDefinition<
  typeof listProspectingCampaignsShape
> = {
  name: "crm_list_prospecting_campaigns",
  description:
    "Lista campanhas de prospecção ativa (prospecting_campaigns) e candidatos (prospecting_candidates) da organização.",
  inputSchema: listProspectingCampaignsShape,
  category: "read",
  requiresRole: "manager",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    let query = ctx.supabase
      .from("prospecting_campaigns")
      .select(
        "id, name, status, search_status, search, config, channel_session_id, result_count, skipped_count, cost_usd, next_send_at, error, created_at, updated_at",
      )
      .eq("organization_id", ctx.organizationId)
      .order("created_at", { ascending: false })
      .limit(input.limit);

    if (input.campaign_id) query = query.eq("id", input.campaign_id);
    if (input.status) query = query.eq("status", input.status);

    const { data: campanhas, error } = await query;
    if (error) throw new Error(`crm_list_prospecting_campaigns: ${error.message}`);

    const lista = campanhas ?? [];
    if (lista.length === 0) {
      return { campaigns: [], total: 0, candidates: [] };
    }

    const alvoCandidatosId = input.campaign_id ?? (lista.length === 1 ? lista[0]?.id : undefined);
    let candidatos: unknown[] = [];

    if (alvoCandidatosId) {
      let qCand = ctx.supabase
        .from("prospecting_candidates")
        .select(
          "id, campaign_id, place_id, phone, selected, status, automatic_sends, attempted_at, contact_id, lead_id, conversation_id, error, data, created_at",
        )
        .eq("organization_id", ctx.organizationId)
        .eq("campaign_id", alvoCandidatosId)
        .order("created_at", { ascending: true })
        .limit(input.candidates_limit);

      if (input.candidate_status) qCand = qCand.eq("status", input.candidate_status);

      const { data: cands, error: erroCand } = await qCand;
      if (erroCand) {
        throw new Error(`crm_list_prospecting_campaigns (candidates): ${erroCand.message}`);
      }
      candidatos = cands ?? [];
    }

    return {
      campaigns: lista,
      total: lista.length,
      candidates: candidatos,
    };
  },
};

// ─── 7. crm_create_prospecting_campaign_draft ────────────────────────────────

const initialCandidateSchema = z.object({
  name: z.string().trim().min(2).max(200),
  phone: z.string().trim().min(8).max(30).optional(),
  website: z.string().trim().url().max(500).optional(),
  category: z.string().trim().max(200).optional(),
  address: z.string().trim().max(300).optional(),
});

const createProspectingCampaignDraftShape = {
  name: z.string().trim().min(2).max(120).describe("Nome da campanha de prospecção."),
  niche: z.string().trim().min(2).max(120).describe("Nicho ou segmento-alvo da campanha."),
  location: z
    .string()
    .trim()
    .min(2)
    .max(160)
    .describe("Cidade, região ou origem geográfica da prospecção."),
  initial_status: z
    .enum(["draft", "paused"])
    .default("draft")
    .describe("Estado seguro inicial da campanha ('draft' ou 'paused'; nunca inicia disparo automático sozinho)."),
  origem_da_lista: z
    .string()
    .trim()
    .min(3)
    .max(500)
    .optional()
    .describe("Descrição da origem da lista para registro LGPD quando candidatos iniciais forem enviados."),
  avaliar_site: z.boolean().default(true).describe("Se verdadeiro, habilita avaliação de site no preparo."),
  gerar_previa: z.boolean().default(true).describe("Se verdadeiro, habilita geração de prévia de abordagem."),
  config: campaignConfigSchema
    .optional()
    .describe("Configuração opcional de abordagem (agent_id, channel_session_id, pipeline_id, stage_id, qualified_stage_id, instruction, qualification, legal_basis_ref)."),
  candidates: z
    .array(initialCandidateSchema)
    .max(200)
    .optional()
    .describe("Lista opcional de empresas candidatas iniciais para já cadastrar em rascunho."),
};

export const crmCreateProspectingCampaignDraft: McpToolDefinition<
  typeof createProspectingCampaignDraftShape
> = {
  name: "crm_create_prospecting_campaign_draft",
  description:
    "Cria uma campanha de prospecção ativa em rascunho ou pausada em prospecting_campaigns (e opcionalmente registra candidatos iniciais em prospecting_candidates), sem disparar mensagens imediatas.",
  inputSchema: createProspectingCampaignDraftShape,
  category: "write",
  requiresRole: "admin",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const { actorUserId, actorApiTokenId } = atorDoContexto(ctx);

    if (input.config) {
      const [agenteRes, canalRes, funilRes, etapaRes, etapaQualifRes] = await Promise.all([
        ctx.supabase
          .from("ai_agents")
          .select("id")
          .eq("organization_id", ctx.organizationId)
          .eq("id", input.config.agent_id)
          .maybeSingle(),
        ctx.supabase
          .from("channel_sessions")
          .select("id")
          .eq("organization_id", ctx.organizationId)
          .eq("id", input.config.channel_session_id)
          .maybeSingle(),
        ctx.supabase
          .from("crm_pipelines")
          .select("id")
          .eq("organization_id", ctx.organizationId)
          .eq("id", input.config.pipeline_id)
          .maybeSingle(),
        ctx.supabase
          .from("crm_stages")
          .select("id")
          .eq("organization_id", ctx.organizationId)
          .eq("pipeline_id", input.config.pipeline_id)
          .eq("id", input.config.stage_id)
          .maybeSingle(),
        ctx.supabase
          .from("crm_stages")
          .select("id")
          .eq("organization_id", ctx.organizationId)
          .eq("pipeline_id", input.config.pipeline_id)
          .eq("id", input.config.qualified_stage_id)
          .maybeSingle(),
      ]);

      if (!agenteRes.data) return { error: "Agente (agent_id) não pertence a esta organização." };
      if (!canalRes.data) return { error: "Conexão (channel_session_id) não pertence a esta organização." };
      if (!funilRes.data) return { error: "Funil (pipeline_id) não pertence a esta organização." };
      if (!etapaRes.data || !etapaQualifRes.data) {
        return { error: "Etapa inicial ou etapa qualificada não pertence ao funil informado." };
      }
    }

    const temCandidatosManuais = (input.candidates?.length ?? 0) > 0;
    const searchValidado = searchSchema.parse({
      name: input.name,
      niche: input.niche,
      location: input.location,
      limit: Math.min(Math.max(input.candidates?.length ?? 20, 1), 100),
      budget_usd: 1,
      enrich: input.avaliar_site,
      avaliar_site: input.avaliar_site,
      gerar_previa: input.avaliar_site && input.gerar_previa,
    });

    const searchJson = temCandidatosManuais
      ? {
          origem: "importacao",
          name: input.name,
          niche: input.niche,
          location: input.location,
          linhas: input.candidates!.length,
          origem_da_lista: input.origem_da_lista ?? "Cadastro via ferramenta administrativa",
          avaliar_site: input.avaliar_site,
          gerar_previa: input.avaliar_site && input.gerar_previa,
        }
      : searchValidado;

    const statusInicial = input.initial_status === "paused" && input.config ? "paused" : "draft";
    const requestIdCampanha = randomUUID();

    const { data: campanha, error } = await ctx.supabase
      .from("prospecting_campaigns")
      .insert({
        organization_id: ctx.organizationId,
        request_id: requestIdCampanha,
        name: input.name,
        status: statusInicial,
        search_status: "succeeded",
        search: searchJson,
        config: input.config ?? null,
        channel_session_id: input.config?.channel_session_id ?? null,
        result_count: input.candidates?.length ?? 0,
      })
      .select("id, name, status, search_status, result_count, created_at")
      .single();

    if (error) {
      throw new Error(`crm_create_prospecting_campaign_draft: ${error.message}`);
    }

    let candidatosInseridos = 0;
    if (temCandidatosManuais && input.candidates) {
      const linhasCandidatos = input.candidates.map((cand, idx) => {
        const telNormalizado = cand.phone ? normalizeProspectPhone(cand.phone) : null;
        return {
          organization_id: ctx.organizationId,
          campaign_id: campanha.id,
          place_id: `manual:${campanha.id}:${idx + 1}`,
          phone: telNormalizado,
          selected: Boolean(telNormalizado),
          status: telNormalizado ? "new" : "skipped",
          error: telNormalizado ? null : "Telefone ausente ou fora do padrão internacional.",
          data: {
            name: cand.name,
            category: cand.category ?? input.niche,
            address: cand.address ?? input.location,
            website: cand.website ?? null,
            maps_url: null,
            rating: null,
            reviews: null,
            emails: [],
            socials: [],
          },
        };
      });

      const { data: inseridos, error: erroCand } = await ctx.supabase
        .from("prospecting_candidates")
        .insert(linhasCandidatos)
        .select("id");

      if (erroCand) {
        throw new Error(`crm_create_prospecting_campaign_draft (candidates): ${erroCand.message}`);
      }
      candidatosInseridos = (inseridos ?? []).length;
    }

    void audit({
      action: "prospecting.changed",
      actorUserId,
      actorApiTokenId,
      organizationId: ctx.organizationId,
      resourceType: "prospecting_campaigns",
      resourceId: campanha.id,
      requestId: ctx.requestId,
      bypassedRls: true,
      metadata: {
        acao: "create_draft",
        status: statusInicial,
        candidates_inserted: candidatosInseridos,
      },
    });

    return {
      action: "created",
      campaign: campanha,
      candidates_inserted: candidatosInseridos,
    };
  },
};

// ─── 8. crm_list_ads_performance_and_rules ───────────────────────────────────

const listAdsPerformanceAndRulesShape = {
  platform: z
    .enum(["all", "meta_ads", "google_ads"])
    .default("all")
    .describe("Filtra plataforma de anúncios ('all', 'meta_ads' ou 'google_ads')."),
  hierarchy_limit: z
    .number()
    .int()
    .min(1)
    .max(200)
    .default(50)
    .describe("Máximo de anúncios retornados do cache de estrutura (ad_hierarchy_cache)."),
};

export const crmListAdsPerformanceAndRules: McpToolDefinition<
  typeof listAdsPerformanceAndRulesShape
> = {
  name: "crm_list_ads_performance_and_rules",
  description:
    "Consulta o estado seguro das conexões de anúncios (ad_platform_connections, sem expor tokens), hierarquia sincronizada (ad_hierarchy_cache), despachos de conversão e regras por etapa (meta_ads_conversion_rules e google_ads_conversion_rules).",
  inputSchema: listAdsPerformanceAndRulesShape,
  category: "read",
  requiresRole: "manager",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    const querMeta = input.platform === "all" || input.platform === "meta_ads";
    const querGoogle = input.platform === "all" || input.platform === "google_ads";

    let qCache = ctx.supabase
      .from("ad_hierarchy_cache")
      .select(
        "id, platform, campaign_id, campaign_name, adset_id, adset_name, ad_id, ad_name, fetched_at, updated_at",
      )
      .eq("organization_id", ctx.organizationId)
      .order("updated_at", { ascending: false })
      .limit(input.hierarchy_limit);

    if (input.platform !== "all") {
      qCache = qCache.eq("platform", input.platform);
    }

    const [
      estadoMeta,
      estadoGoogle,
      regrasMeta,
      regrasGoogle,
      enviadasCount,
      pendencias,
      hierarquiaRes,
    ] = await Promise.all([
      querMeta ? lerEstadoDaConexao(ctx.supabase, ctx.organizationId, "meta_ads") : Promise.resolve(null),
      querGoogle ? lerEstadoDaConexaoGoogle(ctx.supabase, ctx.organizationId) : Promise.resolve(null),
      querMeta ? listarRegrasMeta(ctx.supabase, ctx.organizationId) : Promise.resolve([]),
      querGoogle ? listarRegrasGoogle(ctx.supabase, ctx.organizationId) : Promise.resolve([]),
      contaEnviadas(ctx.supabase, ctx.organizationId),
      lerPendencias(ctx.supabase, ctx.organizationId, 25),
      qCache,
    ]);

    if (hierarquiaRes.error) {
      throw new Error(`crm_list_ads_performance_and_rules: ${hierarquiaRes.error.message}`);
    }

    return {
      connections: {
        meta_ads: estadoMeta,
        google_ads: estadoGoogle,
      },
      conversion_rules: {
        meta_ads: regrasMeta,
        google_ads: regrasGoogle,
      },
      conversions_summary: {
        sent_total: enviadasCount,
        pending_or_failed: pendencias,
      },
      ad_hierarchy_cache: hierarquiaRes.data ?? [],
    };
  },
};

// ─── 9. crm_manage_tracking_links (ÚLTIMA TOOL = WRITE, ADMIN) ───────────────

const manageTrackingLinksShape = {
  action: z
    .enum(["list", "save"])
    .default("list")
    .describe("Use 'list' para listar links rastreáveis com métricas de cliques/contatos/oportunidades, ou 'save' para criar/atualizar em ad_tracking_links."),
  id: z
    .string()
    .uuid()
    .optional()
    .describe("ID de um link existente em ad_tracking_links para atualizar (em action='save')."),
  name: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .optional()
    .describe("Nome identificador do link rastreável (obrigatório em action='save')."),
  whatsapp_e164: z
    .string()
    .trim()
    .regex(/^\+[1-9][0-9]{7,14}$/, "Use formato internacional E.164, ex.: +5511999990000.")
    .optional()
    .describe("Número de destino em formato internacional +DDI... (obrigatório em action='save')."),
  message_template: z
    .string()
    .trim()
    .min(1)
    .max(900)
    .optional()
    .describe("Mensagem inicial pré-preenchida ao abrir a conversa (obrigatória em action='save')."),
  use_case: z
    .enum(["site", "anuncio", "organico"])
    .optional()
    .describe("Finalidade do link ('site', 'anuncio' ou 'organico')."),
  utm: z
    .record(z.string(), z.string().max(200))
    .optional()
    .describe("Parâmetros UTM fixos opcionais (ex.: utm_source, utm_medium, utm_campaign)."),
  enabled: z
    .boolean()
    .optional()
    .describe("Se o link rastreável está ativo para redirecionamento."),
};

export const crmManageTrackingLinks: McpToolDefinition<typeof manageTrackingLinksShape> = {
  name: "crm_manage_tracking_links",
  description:
    "Lista links rastreáveis com métricas de cliques e conversões ou cria/atualiza um link rastreável em ad_tracking_links.",
  inputSchema: manageTrackingLinksShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const { actorUserId, actorApiTokenId } = atorDoContexto(ctx);

    if (input.action === "list") {
      const [links, metricas] = await Promise.all([
        listarLinks(ctx.supabase, ctx.organizationId),
        metricasLinks(ctx.supabase, ctx.organizationId).catch(() => []),
      ]);
      const mapaMetricas = new Map(metricas.map((m) => [m.link_id, m]));
      return {
        links: links.map((l) => ({
          ...l,
          metrics: mapaMetricas.get(l.id) ?? { clicks: 0, contacts: 0, leads: 0 },
        })),
        total: links.length,
      };
    }

    if (!roleAtLeast(ctx.role, "admin")) {
      throw new ApiError(
        403,
        "forbidden",
        undefined,
        ctx.requestId,
        "Apenas administradores podem criar ou atualizar links rastreáveis.",
      );
    }

    // save
    const validado = linkSchema.safeParse({
      ...(input.id ? { id: input.id } : {}),
      name: input.name,
      whatsapp_e164: input.whatsapp_e164,
      message_template: input.message_template,
      use_case: input.use_case ?? "anuncio",
      utm: input.utm ?? {},
      enabled: input.enabled ?? true,
    });

    if (!validado.success) {
      return {
        error:
          validado.error.issues[0]?.message ??
          "Para salvar um link rastreável, informe name, whatsapp_e164 (+DDI...), message_template e use_case válidos.",
      };
    }

    const { id, ...campos } = validado.data;
    const linha = {
      ...campos,
      utm: normalizarUtm(campos.utm),
      organization_id: ctx.organizationId,
    };

    const operacao = id
      ? ctx.supabase
          .from("ad_tracking_links")
          .update({ ...linha, updated_at: new Date().toISOString() })
          .eq("organization_id", ctx.organizationId)
          .eq("id", id)
      : ctx.supabase.from("ad_tracking_links").insert(linha);

    const { data: salvo, error } = await operacao
      .select("id, name, whatsapp_e164, message_template, use_case, utm, enabled, updated_at")
      .maybeSingle();

    if (error) throw new Error(`crm_manage_tracking_links (save): ${error.message}`);
    if (!salvo) return { error: "Link rastreável não encontrado nesta organização." };

    void audit({
      action: "ad_tracking_link.saved",
      actorUserId,
      actorApiTokenId,
      organizationId: ctx.organizationId,
      resourceType: "ad_tracking_links",
      resourceId: salvo.id,
      requestId: ctx.requestId,
      bypassedRls: true,
      metadata: { enabled: salvo.enabled, use_case: salvo.use_case },
    });

    return {
      action: id ? "updated" : "created",
      link: salvo,
    };
  },
};

// ─── 10. crm_get_estudio_status_and_assets (READ) ────────────────────────────

const getEstudioStatusShape = {
  include_ai_diagnostics: z
    .boolean()
    .default(true)
    .describe("Se deve incluir diagnóstico das conexões de IA e voz do Estúdio."),
};

export const crmGetEstudioStatusAndAssets: McpToolDefinition<typeof getEstudioStatusShape> = {
  name: "crm_get_estudio_status_and_assets",
  description:
    "Consulta o estado do Estúdio de Conteúdo, vídeos e mídias prontas da empresa, conexões de IA/voz e contas de redes sociais conectadas.",
  inputSchema: getEstudioStatusShape,
  category: "read",
  requiresRole: "manager",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    const { actorUserId } = atorDoContexto(ctx);
    const servico = await garantirEstudioRodando();
    const marca = await marcaDaSaida(ctx.organizationId);

    let exports: Array<{ id: string; name: string; bytes: number; created_at: string }> = [];
    let mediaAssets: Array<{
      id: string;
      name: string;
      kind: string;
      bytes: number;
      created_at: string;
    }> = [];
    let engines: Record<string, unknown> | null = null;

    if (servico.online) {
      try {
        const cabecalhos = cabecalhosAssinadosDoEstudio({
          orgId: ctx.organizationId,
          userId: actorUserId ?? "00000000-0000-0000-0000-000000000000",
          role: ctx.role,
          orgName: marca.nome,
          accentHex: marca.accent,
          logoUrl: marca.logoUrl ?? undefined,
        });
        const resposta = await fetch(
          `${urlInternaDoEstudio()}/api/v1/estudio/ui/api/workspace`,
          {
            method: "POST",
            cache: "no-store",
            signal: AbortSignal.timeout(4500),
            headers: {
              "content-type": "application/json",
              "x-opencut-client": "integrations",
              ...cabecalhos,
            },
            body: JSON.stringify({ action: "snapshot" }),
          },
        );
        if (resposta.ok) {
          const payload = (await resposta.json()) as {
            assets?: Array<{
              id?: string;
              name?: string;
              bytes?: number;
              kind?: string;
              createdAt?: string;
            }>;
            engines?: Record<string, unknown>;
          };
          const ativos = payload.assets ?? [];
          exports = ativos
            .filter((item) => item.kind === "export" && typeof item.id === "string")
            .map((item) => ({
              id: item.id ?? "",
              name: item.name ?? "video.mp4",
              bytes: typeof item.bytes === "number" ? item.bytes : 0,
              created_at: item.createdAt ?? new Date().toISOString(),
            }));
          mediaAssets = ativos
            .filter((item) => typeof item.id === "string" && Boolean(item.id))
            .map((item) => ({
              id: item.id ?? "",
              name: item.name ?? "midia.mp4",
              kind: item.kind ?? "export",
              bytes: typeof item.bytes === "number" ? item.bytes : 0,
              created_at: item.createdAt ?? new Date().toISOString(),
            }));
          engines = payload.engines ?? null;
        }
      } catch {
        // Mantém diagnóstico parcial se o workspace demorar
      }
    }

    const [social, aiDiagnostics] = await Promise.all([
      listarContasPublicacaoCrm(ctx.supabase, ctx.organizationId).catch(() => ({
        configured: false,
        profileId: null,
        networks: [],
        accounts: [],
      })),
      input.include_ai_diagnostics
        ? diagnosticarContasIaDoEstudio(ctx.organizationId).catch(() => null)
        : Promise.resolve(null),
    ]);

    return {
      service: servico,
      exported_videos: exports,
      media_assets: mediaAssets,
      engines,
      social_publishing: {
        configured: social.configured,
        accounts: social.accounts,
      },
      ai_diagnostics: aiDiagnostics,
    };
  },
};

// ─── 11. crm_estudio_create_or_publish_content (WRITE) ───────────────────────

const estudioTargetShape = z.object({
  platform: z.string().trim().min(1).max(40).describe("Rede social (ex.: instagram, tiktok, youtube, linkedin)."),
  account_id: z.string().trim().min(1).max(120).describe("ID da conta social conectada."),
  youtube_title: z.string().trim().max(100).optional().describe("Título opcional para YouTube."),
  instagram_content_type: z.string().trim().max(40).optional().describe("Tipo no Instagram (reels, feed, story)."),
});

const estudioMediaShape = z.object({
  type: z.enum(["video", "image"]),
  url: z.string().url(),
});

const estudioCreateOrPublishShape = {
  action: z
    .enum(["generate_copy", "synthesize_voiceover", "publish_media", "post_status"])
    .describe("Ação no Estúdio: 'generate_copy' (legendas), 'synthesize_voiceover' (locução), 'publish_media' (enviar para revisão no Marketing) ou 'post_status'."),
  title: z
    .string()
    .trim()
    .max(300)
    .optional()
    .describe("Título ou tema do conteúdo (obrigatório em generate_copy)."),
  brief: z
    .string()
    .trim()
    .max(4000)
    .optional()
    .describe("Resumo, briefing ou prompt do conteúdo/locução."),
  platforms: z
    .array(z.string().trim().min(1).max(40))
    .max(15)
    .optional()
    .describe("Redes sociais alvo para gerar legendas (ex.: ['instagram', 'tiktok', 'linkedin'])."),
  tone: z.string().trim().max(120).optional().describe("Tom de voz desejado."),
  voice_text: z
    .string()
    .trim()
    .max(4000)
    .optional()
    .describe("Texto exato para narrar em synthesize_voiceover."),
  voice_id: z.string().trim().max(200).optional().describe("ID da voz ElevenLabs opcional."),
  content: z
    .string()
    .max(5000)
    .optional()
    .describe("Legenda principal da publicação em publish_media."),
  asset_id: z
    .string()
    .trim()
    .max(120)
    .optional()
    .describe("ID de ativo exportado no Estúdio (retornado em exported_videos/media_assets) para publicar em publish_media."),
  media_items: z
    .array(estudioMediaShape)
    .max(10)
    .optional()
    .describe("Itens de mídia (URL de vídeo/imagem) para publicar em publish_media."),
  targets: z
    .array(estudioTargetShape)
    .max(15)
    .optional()
    .describe("Contas de destino para publicação em publish_media."),
  scheduled_for: z
    .string()
    .trim()
    .max(64)
    .optional()
    .describe("Data e hora ISO-8601 sugeridas para a revisão. O agendamento exige aprovação."),
  post_id: z
    .string()
    .trim()
    .max(160)
    .optional()
    .describe("ID da publicação para consultar em post_status."),
};

export const crmEstudioCreateOrPublishContent: McpToolDefinition<
  typeof estudioCreateOrPublishShape
> = {
  name: "crm_estudio_create_or_publish_content",
  description:
    "Gera legendas por rede e locução, pede revisão humana ao Marketing ou consulta a situação da postagem.",
  inputSchema: estudioCreateOrPublishShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const { actorUserId } = atorDoContexto(ctx);

    if (input.action === "generate_copy") {
      const titulo = input.title?.trim() || input.brief?.trim();
      if (!titulo) {
        return { error: "Informe title ou brief para gerar as legendas sociais." };
      }
      const plataformas =
        input.platforms && input.platforms.length > 0
          ? input.platforms
          : ["instagram", "tiktok", "linkedin", "youtube"];
      const copy = await gerarCopySocialMultiRede({
        orgId: ctx.organizationId,
        title: titulo.slice(0, 300),
        brief: input.brief,
        platforms: plataformas,
        tone: input.tone,
      });
      return { action: "copy_generated", copy };
    }

    if (input.action === "synthesize_voiceover") {
      if (!input.voice_text?.trim() && !input.brief?.trim()) {
        return { error: "Informe voice_text ou brief para sintetizar a locução." };
      }
      const resultado = await sintetizarLocucaoElevenLabsEstudio({
        orgId: ctx.organizationId,
        text: input.voice_text,
        autoPrompt: input.brief,
        voiceId: input.voice_id,
      });
      if (!resultado.ok) {
        return { error: resultado.message };
      }
      return {
        action: "voiceover_synthesized",
        voice_id: resultado.voiceId,
        model_id: resultado.modelId,
        characters: resultado.characters,
        script_text: resultado.scriptText,
        mime_type: resultado.mimeType,
      };
    }

    if (input.action === "post_status") {
      if (!input.post_id?.trim()) {
        return { error: "Informe post_id para consultar o status da publicação." };
      }
      const postId = input.post_id.trim();
      if (z.string().uuid().safeParse(postId).success) {
        const { data: post, error } = await ctx.supabase.from("marketing_posts")
          .select("id,status,revision,approved_revision,approval_required,scheduled_for,updated_at")
          .eq("organization_id", ctx.organizationId).eq("id", postId).maybeSingle();
        if (error) return { ok: false, error: "Não foi possível confirmar o estado no Marketing." };
        if (post) {
          const { data: deliveries, error: falha } = await ctx.supabase.from("marketing_deliveries")
            .select("id,platform,destination_id,status,permalink,confirmed_at")
            .eq("organization_id", ctx.organizationId).eq("post_id", postId);
          if (falha) return { ok: false, error: "A situação das entregas ainda precisa de conferência." };
          return { action: "post_status", status: { ...post, deliveries: deliveries ?? [] } };
        }
      }
      const status = await consultarStatusPostCrm(
        ctx.supabase,
        ctx.organizationId,
        input.post_id.trim(),
      );
      return { action: "post_status", status };
    }

    // O Estúdio encaminha a revisão sem disparar o conteúdo pelo conector.
    if (!input.targets?.length || (!input.asset_id?.trim() && !input.media_items?.length)) {
      return { ok: false, error: "Selecione uma mídia e ao menos um destino antes de pedir a aprovação." };
    }
    if (await isMarketingDriveMode(ctx.supabase, ctx.organizationId)) {
      return { ok: false, code: "DRIVE_ONLY", error: DRIVE_ONLY_MESSAGE };
    }
    const mediaItemsFinais: Array<{ type: "video" | "image"; url: string }> = [
      ...(input.media_items ?? []),
    ];
    const assetId = input.asset_id?.trim();
    let registeredAssetId: string | undefined;
    if (assetId) {
      let existing = await findExistingEstudioMarketingAsset(ctx.supabase, ctx.organizationId, assetId);
      if (!existing) {
        const servico = await garantirEstudioRodando();
        if (!servico.online) {
          return { error: "O serviço do Estúdio de Conteúdo não está online no momento." };
        }
        const marca = await marcaDaSaida(ctx.organizationId);
        const cabecalhos = cabecalhosAssinadosDoEstudio({
          orgId: ctx.organizationId,
          userId: actorUserId ?? "00000000-0000-0000-0000-000000000000",
          role: ctx.role,
          orgName: marca.nome,
          accentHex: marca.accent,
          logoUrl: marca.logoUrl ?? undefined,
        });

        const respAsset = await fetch(
          `${urlInternaDoEstudio()}/api/v1/estudio/ui/api/workspace/assets?id=${encodeURIComponent(assetId)}`,
          {
            method: "GET",
            cache: "no-store",
            signal: AbortSignal.timeout(25_000),
            headers: cabecalhos,
          },
        ).catch(() => null);

        if (!respAsset || !respAsset.ok) {
          return { error: "Ativo de mídia não encontrado no Estúdio desta empresa." };
        }

        const size = Number(respAsset.headers.get("content-length"));
        if (size > MAX_SOCIAL_VIDEO_BYTES) {
          return { ok: false, error: "O vídeo supera o limite de 150 MB do Estúdio." };
        }
        const bytes = Buffer.from(await respAsset.arrayBuffer());
        if (bytes.length === 0 || bytes.length > MAX_SOCIAL_VIDEO_BYTES) {
          return { ok: false, error: "O arquivo do Estúdio está vazio ou ultrapassa 150 MB." };
        }
        const meta = inspectMediaBuffer(bytes, { declaredMimeType: respAsset.headers.get("content-type") });
        const extensions: Record<string, string> = {
          "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp",
          "video/webm": "webm", "video/quicktime": "mov", "video/mp4": "mp4",
        };
        const extension = extensions[meta.mimeType];
        if (!extension || (meta.mediaType !== "image" && meta.mediaType !== "video")) {
          return { ok: false, error: "Selecione uma imagem ou vídeo compatível." };
        }
        const storageBucket = await garantirBucketMidiaSocial(ctx.supabase);
        if (storageBucket !== "social-media" && (storageBucket !== "whatsapp-media" || bytes.length > MAX_MEDIA_BYTES)) {
          return { ok: false, error: "Esta instalação precisa do armazenamento para vídeos acima de 50 MB." };
        }
        const key = estudioMarketingAssetIdentity(ctx.organizationId, assetId).objectKey;
        const storagePath = `${ctx.organizationId}/marketing/estudio/${key}.${extension}`;
        const { error: uploadError } = await ctx.supabase.storage.from(storageBucket)
          .upload(storagePath, bytes, { contentType: meta.mimeType, upsert: false });
        if (!uploadError) {
          await registerEstudioMarketingAsset(ctx.supabase, {
            organizationId: ctx.organizationId, assetId, storageBucket, storagePath,
            mediaKind: meta.mediaType, mimeType: meta.mimeType, sizeBytes: bytes.length, actorUserId,
          });
        } else if (String(uploadError.statusCode) !== "409" && !/already exists|duplicate/i.test(uploadError.message)) {
          return { ok: false, error: "Não foi possível preparar o arquivo na biblioteca de Marketing." };
        }
        existing = await findExistingEstudioMarketingAsset(ctx.supabase, ctx.organizationId, assetId);
        if (!existing || existing.storagePath !== storagePath || existing.storageBucket !== storageBucket ||
            existing.mediaKind !== meta.mediaType) {
          return { ok: false, error: "Confira o arquivo no Marketing. Não foi possível confirmar a importação." };
        }
      }
      registeredAssetId = existing.id;
      // A referência persistente da biblioteca substitui o endereço temporário.
      mediaItemsFinais.unshift({ type: existing.mediaKind, url: "" });
    }

    const governed = await governarPublicacaoSocialDoEstudio({
      ctx, title: input.title, content: input.content, estudioAssetId: assetId,
      registeredAssetId, mediaItems: mediaItemsFinais, targets: input.targets,
      scheduledFor: input.scheduled_for,
    });
    return governed.response;
  },
};

// ─── 12. crm_list_video_approval_queue (READ) ─────────────────────────────────

const listVideoApprovalShape = {
  status: z
    .enum(VIDEO_APPROVAL_STATUSES)
    .optional()
    .describe("Filtra por situação na fila editorial."),
  character_name: z
    .string()
    .trim()
    .max(80)
    .optional()
    .describe("Filtra pelo nome do personagem/subpasta."),
  search: z
    .string()
    .trim()
    .max(120)
    .optional()
    .describe("Busca por título ou nome do arquivo."),
  limit: z.number().int().min(1).max(100).optional().default(25),
};

export const crmListVideoApprovalQueue: McpToolDefinition<typeof listVideoApprovalShape> = {
  name: "crm_list_video_approval_queue",
  description:
    "Lista os vídeos da fila de aprovação (`social_video_queue`), contadores por situação/personagem e configuração da grade automática e conexão Drive.",
  inputSchema: listVideoApprovalShape,
  category: "read",
  requiresRole: "manager",
  requiresScope: "mcp:read",
  handler: async (input, ctx) => {
    let query = ctx.supabase
      .from("social_video_queue")
      .select(
        "id, drive_file_name, size_bytes, character_name, title, caption_instagram, caption_tiktok, status, publish_mode, target_accounts, cover_timestamp_ms, tracking_link_id, views_count, likes_count, comments_count, shares_count, saves_count, leads_count, metrics_updated_at, scheduled_for, published_at, last_error, retry_count, updated_at",
      )
      .eq("organization_id", ctx.organizationId)
      .order("scheduled_for", { ascending: true, nullsFirst: false })
      .order("created_at", { ascending: false })
      .limit(input.limit);

    if (input.status) {
      query = query.eq("status", input.status);
    }
    if (input.character_name) {
      query = query.ilike("character_name", input.character_name);
    }
    if (input.search) {
      const safe = input.search.replace(/[,%()]/g, "").trim();
      if (safe) {
        query = query.or(`title.ilike.%${safe}%,drive_file_name.ilike.%${safe}%`);
      }
    }

    const [itemsRes, statsRes, topRes, rulesRes, sourceRes, matonConnected] = await Promise.all([
      query,
      ctx.supabase
        .from("social_video_queue")
        .select(
          "status, character_name, views_count, likes_count, comments_count, shares_count, saves_count, leads_count",
        )
        .eq("organization_id", ctx.organizationId),
      ctx.supabase
        .from("social_video_queue")
        .select(
          "id, title, character_name, status, views_count, likes_count, comments_count, shares_count, saves_count, leads_count, published_at",
        )
        .eq("organization_id", ctx.organizationId)
        .eq("status", "published")
        .order("views_count", { ascending: false })
        .order("leads_count", { ascending: false })
        .limit(10),
      ctx.supabase
        .from("social_comment_rules")
        .select("id, name, keywords, character_filter, is_active, triggers_count, last_triggered_at")
        .eq("organization_id", ctx.organizationId)
        .order("created_at", { ascending: true }),
      ctx.supabase
        .from("social_drive_sources")
        .select(
          "status, root_folder_id, root_folder_name, daily_limit, timezone, publish_slots, interleave_characters, default_targets, default_cover_timestamp_ms, auto_append_tracking_link, low_queue_alert_threshold, last_sync_at, last_sync_error",
        )
        .eq("organization_id", ctx.organizationId)
        .maybeSingle(),
      temDriveConectadoViaMaton(ctx.supabase, ctx.organizationId),
    ]);

    if (itemsRes.error) {
      throw new ApiError(500, "internal_error", undefined, ctx.requestId, itemsRes.error.message);
    }

    const countsByStatus: Record<string, number> = {};
    const countsByCharacter: Record<string, number> = {};
    const metricsSummary = {
      total_views: 0,
      total_likes: 0,
      total_comments: 0,
      total_shares: 0,
      total_saves: 0,
      total_leads: 0,
      by_character: {} as Record<string, { views: number; likes: number; leads: number }>,
    };

    for (const row of (statsRes.data ?? []) as Array<{
      status: string;
      character_name: string;
      views_count?: number | null;
      likes_count?: number | null;
      comments_count?: number | null;
      shares_count?: number | null;
      saves_count?: number | null;
      leads_count?: number | null;
    }>) {
      countsByStatus[row.status] = (countsByStatus[row.status] ?? 0) + 1;
      const ch = row.character_name || "Geral";
      countsByCharacter[ch] = (countsByCharacter[ch] ?? 0) + 1;

      const views = Number(row.views_count ?? 0);
      const likes = Number(row.likes_count ?? 0);
      const comments = Number(row.comments_count ?? 0);
      const shares = Number(row.shares_count ?? 0);
      const saves = Number(row.saves_count ?? 0);
      const leads = Number(row.leads_count ?? 0);

      metricsSummary.total_views += views;
      metricsSummary.total_likes += likes;
      metricsSummary.total_comments += comments;
      metricsSummary.total_shares += shares;
      metricsSummary.total_saves += saves;
      metricsSummary.total_leads += leads;

      const cAgg = metricsSummary.by_character[ch] ?? { views: 0, likes: 0, leads: 0 };
      cAgg.views += views;
      cAgg.likes += likes;
      cAgg.leads += leads;
      metricsSummary.by_character[ch] = cAgg;
    }

    const src = sourceRes.data as Record<string, unknown> | null;
    const driveStatus =
      src?.status === "disconnected" && matonConnected
        ? "connected"
        : (src?.status ?? (matonConnected ? "connected" : "disconnected"));

    return {
      total_in_queue: (statsRes.data ?? []).length,
      counts_by_status: countsByStatus,
      counts_by_character: countsByCharacter,
      metrics_summary: metricsSummary,
      top_performing_videos: topRes.data ?? [],
      comment_automation_rules: rulesRes.data ?? [],
      drive_source: src
        ? {
            ...src,
            status: driveStatus,
          }
        : { status: driveStatus },
      items: itemsRes.data ?? [],
    };
  },
};

// ─── 13. crm_manage_video_approval_queue (WRITE) ──────────────────────────────

const manageVideoApprovalShape = {
  action: z
    .enum([
      "sync_drive",
      "sync_metrics",
      "run_comment_automation",
      "approve",
      "bulk_approve",
      "reject",
      "update_captions",
    ])
    .describe(
      "Operação: 'sync_drive', 'sync_metrics', 'run_comment_automation', 'approve', 'bulk_approve', 'reject' ou 'update_captions'.",
    ),
  video_id: z.string().uuid().optional().describe("ID do vídeo em approve, reject ou update_captions."),
  video_ids: z
    .array(z.string().uuid())
    .max(100)
    .optional()
    .describe("Lista de IDs em bulk_approve."),
  publish_mode: z
    .enum(["auto_grid", "immediate", "manual_schedule"])
    .optional()
    .default("auto_grid")
    .describe("Modo de aprovação: grade automática, publicação imediata ou horário manual."),
  scheduled_for: z
    .string()
    .datetime()
    .optional()
    .describe("Horário ISO-8601 obrigatório em manual_schedule."),
  title: z.string().trim().max(200).optional(),
  caption_instagram: z.string().max(2200).optional(),
  caption_tiktok: z.string().max(2200).optional(),
  cover_timestamp_ms: z
    .number()
    .int()
    .min(0)
    .max(60000)
    .optional()
    .describe("Instante da capa do vídeo em milissegundos (padrão 1800ms)."),
  tracking_link_id: z
    .string()
    .uuid()
    .nullable()
    .optional()
    .describe("ID opcional de link rastreável em ad_tracking_links para atribuição do vídeo."),
  reason: z.string().trim().max(500).optional().describe("Motivo opcional em reject."),
};

export const crmManageVideoApprovalQueue: McpToolDefinition<typeof manageVideoApprovalShape> = {
  name: "crm_manage_video_approval_queue",
  description:
    "Opera a fila de aprovação de vídeos (`social_video_queue`): sincroniza Google Drive, atualiza legendas, aprova na grade automática ou imediatamente, aprova em lote intercalando personagens ou reprova.",
  inputSchema: manageVideoApprovalShape,
  category: "write",
  requiresRole: "manager",
  requiresScope: "mcp:write",
  handler: async (input, ctx) => {
    const { actorUserId, actorApiTokenId } = atorDoContexto(ctx);
    const agora = new Date();
    const agoraIso = agora.toISOString();

    if (input.action === "sync_drive") {
      const resumo = await sincronizarPastaDrive(ctx.supabase, ctx.organizationId);
      void audit({
        action: "video_approval.drive_synced",
        actorUserId,
        actorApiTokenId,
        organizationId: ctx.organizationId,
        resourceType: "social_video_queue",
        requestId: ctx.requestId,
        metadata: { ...resumo, via: "maestro" },
      });
      return { action: "drive_synced", ...resumo };
    }

    if (input.action === "sync_metrics") {
      const { sincronizarMetricasVideosDaOrg } = await import("@/lib/video-approval/metrics");
      const resumo = await sincronizarMetricasVideosDaOrg(ctx.supabase, ctx.organizationId);
      if (resumo.videosAtualizados > 0) {
        void audit({
          action: "video_approval.metrics_synced",
          actorUserId,
          actorApiTokenId,
          organizationId: ctx.organizationId,
          resourceType: "social_video_queue",
          requestId: ctx.requestId,
          metadata: { ...resumo, via: "maestro" },
        });
      }
      return { action: "metrics_synced", ...resumo };
    }

    if (input.action === "run_comment_automation") {
      const pausa = motivoDaPausaDeVideos();
      if (pausa) return { ok: false, code: "state_conflict", error: pausa };
      const { processarAutomacaoComentariosSociais } = await import(
        "@/lib/video-approval/comment-automation"
      );
      const resumo = await processarAutomacaoComentariosSociais(ctx.supabase, {
        orgId: ctx.organizationId,
      });
      if (resumo.dmsEnviadas + resumo.respostasPublicasEnviadas > 0) {
        void audit({
          action: "video_approval.comments_automated",
          actorUserId,
          actorApiTokenId,
          organizationId: ctx.organizationId,
          resourceType: "social_comment_rules",
          requestId: ctx.requestId,
          metadata: { ...resumo, via: "maestro" },
        });
      }
      return { action: "comments_automated", ...resumo };
    }

    if (input.action === "update_captions") {
      if (!input.video_id) {
        return { error: "Informe video_id para atualizar título ou legendas." };
      }
      const patch: Record<string, unknown> = { updated_at: agoraIso };
      if (input.title !== undefined) patch.title = input.title;
      if (input.caption_instagram !== undefined) patch.caption_instagram = input.caption_instagram;
      if (input.caption_tiktok !== undefined) patch.caption_tiktok = input.caption_tiktok;
      if (input.cover_timestamp_ms !== undefined) patch.cover_timestamp_ms = input.cover_timestamp_ms;
      if (input.tracking_link_id !== undefined) patch.tracking_link_id = input.tracking_link_id;

      const r = await alterarVideoDaFila(ctx.supabase, ctx.organizationId, input.video_id, patch);
      if (!r.ok) return { ok: false, code: r.code, error: r.message };
      const { id, title, status, updated_at } = r.item;
      return { action: "captions_updated", video: { id, title, status, updated_at } };
    }

    if (input.action === "reject") {
      if (!input.video_id) {
        return { error: "Informe video_id para reprovar o vídeo." };
      }
      const r = await alterarVideoDaFila(ctx.supabase, ctx.organizationId, input.video_id, {
        status: "rejected", rejected_reason: input.reason ?? "", scheduled_for: null,
        next_retry_at: null, updated_at: agoraIso,
      });
      if (!r.ok) return { ok: false, code: r.code, error: r.message };
      const { id, title, status } = r.item;
      void audit({
        action: "video_approval.rejected",
        actorUserId,
        actorApiTokenId,
        organizationId: ctx.organizationId,
        resourceType: "social_video_queue",
        resourceId: input.video_id,
        requestId: ctx.requestId,
        metadata: { reason: input.reason ?? "" },
      });
      return { action: "rejected", video: { id, title, status } };
    }

    const pausa = motivoDaPausaDeVideos();
    if (pausa) return { ok: false, code: "state_conflict", error: pausa };

    const idsAlvo =
      input.action === "bulk_approve"
        ? (input.video_ids ?? [])
        : input.video_id
          ? [input.video_id]
          : [];

    if (idsAlvo.length === 0) {
      return { error: "Informe video_id (approve) ou video_ids (bulk_approve)." };
    }

    const [{ data: videosRows, error: videosError }, { data: sourceRow, error: sourceError }] = await Promise.all([
      ctx.supabase
        .from("social_video_queue")
        .select("id, title, character_name, status, target_accounts, updated_at, last_error, drive_md5")
        .eq("organization_id", ctx.organizationId)
        .in("id", idsAlvo),
      ctx.supabase
        .from("social_drive_sources")
        .select(
          "daily_limit, timezone, publish_slots, interleave_characters, default_targets, character_targets",
        )
        .eq("organization_id", ctx.organizationId)
        .maybeSingle(),
    ]);

    if (videosError || sourceError) {
      return { ok: false, code: "internal_error", error: "Não foi possível carregar os vídeos selecionados." };
    }

    const solicitados = new Set(idsAlvo).size;
    const parseTargets = (raw: unknown): VideoTargetAccount[] => {
      if (!Array.isArray(raw)) return [];
      return raw
        .map((it) => videoTargetAccountSchema.safeParse(it))
        .filter((r) => r.success)
        .map((r) => r.data);
    };

    const defaultTargets = parseTargets(sourceRow?.default_targets);
    const charTargetsRaw =
      sourceRow?.character_targets &&
      typeof sourceRow.character_targets === "object" &&
      !Array.isArray(sourceRow.character_targets)
        ? (sourceRow.character_targets as Record<string, unknown>)
        : {};
    const characterTargets: Record<string, VideoTargetAccount[]> = {};
    for (const [k, v] of Object.entries(charTargetsRaw)) {
      const parsed = parseTargets(v);
      if (parsed.length > 0) characterTargets[k] = parsed;
    }

    const candidatos = ((videosRows ?? []) as Array<{
      id: string;
      title: string;
      character_name: string;
      status: string;
      target_accounts: unknown;
      updated_at: string;
      drive_md5: string | null;
      last_error: string | null;
    }>).filter((v) => v.status !== "publishing" && v.status !== "published");

    const aConferir = await videosAConferir(ctx.supabase, ctx.organizationId, candidatos);
    if (!aConferir) {
      return { ok: false, code: "internal_error", error: "Não foi possível conferir os envios anteriores." };
    }
    const elegiveis = candidatos.filter((video) => !aConferir.has(video.id));
    if (elegiveis.length === 0) {
      if (aConferir.size) return { ok: false, code: "state_conflict", error: CONFERIR_ENVIO };
      return { error: "Nenhum vídeo elegível encontrado para aprovação." };
    }

    if (elegiveis.some(requerRevisaoIndividual)) {
      return { ok: false, code: "state_conflict", error: ABRIR_REVISAO };
    }

    const interleave =
      typeof sourceRow?.interleave_characters === "boolean"
        ? sourceRow.interleave_characters
        : true;
    const ordenados =
      elegiveis.length > 1 && interleave ? intercalarPorPersonagem(elegiveis) : elegiveis;

    if (input.publish_mode === "manual_schedule") {
      if (!input.scheduled_for) {
        return { error: "Informe scheduled_for (ISO-8601) para agendamento manual." };
      }
      if (solicitados !== 1) {
        return { error: "Informe apenas um vídeo para agendamento manual." };
      }
      const alvo = ordenados[0]!;
      const contas = resolverContasDestino(
        { character_name: alvo.character_name, target_accounts: parseTargets(alvo.target_accounts) },
        { defaultTargets, characterTargets },
      );
      if (contas.length === 0) {
        return { error: "Nenhuma conta social padrão ou do vídeo configurada para publicar." };
      }
      const { data: gravado, error } = await ctx.supabase
        .from("social_video_queue")
        .update({
          status: "scheduled",
          publish_mode: "manual_schedule",
          scheduled_for: input.scheduled_for,
          target_accounts: contas,
          approved_by: actorUserId,
          approved_at: agoraIso,
          rejected_reason: null,
          last_error: null,
          retry_count: 0,
          next_retry_at: null,
          ...(input.caption_instagram !== undefined
            ? { caption_instagram: input.caption_instagram }
            : {}),
          ...(input.caption_tiktok !== undefined ? { caption_tiktok: input.caption_tiktok } : {}),
          updated_at: agoraIso,
        })
        .eq("id", alvo.id)
        .eq("organization_id", ctx.organizationId)
        .eq("status", alvo.status)
        .eq("updated_at", alvo.updated_at)
        .select("id, organization_id, status, publish_mode, scheduled_for")
        .maybeSingle();

      if (error || !confereAprovacao(gravado, ctx.organizationId, alvo.id, "manual_schedule", input.scheduled_for)) {
        return {
          ok: false,
          code: error ? "internal_error" : "state_conflict",
          error: "A aprovação não foi confirmada. Confira a fila antes de tentar novamente.",
        };
      }

      return {
        action: "scheduled_manual",
        video_id: alvo.id,
        scheduled_for: input.scheduled_for,
      };
    }

    if (input.publish_mode === "immediate") {
      const resultados: Array<{ video_id: string; status: string; ok: boolean; error?: string }> =
        Array.from(aConferir, (video_id) => ({ video_id, status: "skipped", ok: false, error: CONFERIR_ENVIO }));
      for (const v of ordenados) {
        const contas = resolverContasDestino(
          { character_name: v.character_name, target_accounts: parseTargets(v.target_accounts) },
          { defaultTargets, characterTargets },
        );
        if (contas.length === 0) {
          resultados.push({
            video_id: v.id,
            status: "failed",
            ok: false,
            error: "Sem contas sociais configuradas.",
          });
          continue;
        }
        const { data: aprovado, error: erro } = await ctx.supabase
          .from("social_video_queue")
          .update({
            status: "approved",
            publish_mode: "immediate",
            scheduled_for: agoraIso,
            target_accounts: contas,
            approved_by: actorUserId,
            approved_at: agoraIso,
            rejected_reason: null,
            last_error: null,
            retry_count: 0,
            next_retry_at: null,
            ...(ordenados.length === 1 && input.caption_instagram !== undefined
              ? { caption_instagram: input.caption_instagram }
              : {}),
            ...(ordenados.length === 1 && input.caption_tiktok !== undefined
              ? { caption_tiktok: input.caption_tiktok }
              : {}),
            updated_at: agoraIso,
          })
          .eq("id", v.id)
          .eq("organization_id", ctx.organizationId)
          .eq("status", v.status)
          .eq("updated_at", v.updated_at)
          .select("id")
          .maybeSingle();
        if (erro || aprovado?.id !== v.id) {
          resultados.push({
            video_id: v.id,
            status: "skipped",
            ok: false,
            error: "A aprovação não foi confirmada. Confira a fila antes de tentar novamente.",
          });
          continue;
        }

        const pub = await publicarVideoDaFila(ctx.supabase, ctx.organizationId, v.id);
        resultados.push({
          video_id: v.id,
          status: pub.status,
          ok: pub.ok && pub.videoId === v.id,
          ...(pub.error ? { error: pub.error } : {}),
        });
      }
      const publicados = resultados.length === solicitados && resultados.every((r) => r.ok && r.status === "published");
      const emAndamento = resultados.some((r) => r.ok && r.status === "publishing");
      return {
        action: publicados ? "published_immediate" : emAndamento ? "publishing" : "not_confirmed",
        results: resultados,
      };
    }

    // auto_grid
    const dailyLimit = typeof sourceRow?.daily_limit === "number" ? sourceRow.daily_limit : 4;
    const timezone =
      typeof sourceRow?.timezone === "string" && sourceRow.timezone.trim()
        ? sourceRow.timezone
        : "America/Sao_Paulo";
    const publishSlots =
      Array.isArray(sourceRow?.publish_slots) && sourceRow.publish_slots.length > 0
        ? sourceRow.publish_slots.filter((s): s is string => typeof s === "string")
        : [...DEFAULT_PUBLISH_SLOTS];

    const { data: agendadosRows, error: erroDaGrade } = await ctx.supabase
      .from("social_video_queue")
      .select("scheduled_for")
      .eq("organization_id", ctx.organizationId)
      .in("status", ["scheduled", "approved", "publishing"])
      .not("scheduled_for", "is", null)
      .gte("scheduled_for", agoraIso);

    if (erroDaGrade) {
      return { ok: false, code: "internal_error", error: "Não foi possível carregar os horários da grade." };
    }

    const jaAgendadosIso = (agendadosRows ?? [])
      .map((r) => (typeof r.scheduled_for === "string" ? r.scheduled_for : null))
      .filter((s): s is string => Boolean(s));

    const slots = calcularProximosHorariosDaGrade({
      quantidade: ordenados.length,
      dailyLimit,
      publishSlots,
      timezone,
      jaAgendadosIso,
      agora,
    });

    const agendados: Array<{ video_id: string; title: string; scheduled_for: string }> = [];
    let erroDeGravacao = false;
    for (const [idx, v] of ordenados.entries()) {
      const slot = slots[idx];
      if (!slot) continue;
      const contas = resolverContasDestino(
        { character_name: v.character_name, target_accounts: parseTargets(v.target_accounts) },
        { defaultTargets, characterTargets },
      );
      if (contas.length === 0) continue;

      const { data: gravado, error } = await ctx.supabase
        .from("social_video_queue")
        .update({
          status: "scheduled",
          publish_mode: "auto_grid",
          scheduled_for: slot,
          target_accounts: contas,
          approved_by: actorUserId,
          approved_at: agoraIso,
          rejected_reason: null,
          last_error: null,
          retry_count: 0,
          next_retry_at: null,
          ...(ordenados.length === 1 && input.caption_instagram !== undefined
            ? { caption_instagram: input.caption_instagram }
            : {}),
          ...(ordenados.length === 1 && input.caption_tiktok !== undefined
            ? { caption_tiktok: input.caption_tiktok }
            : {}),
          updated_at: agoraIso,
        })
        .eq("id", v.id)
        .eq("organization_id", ctx.organizationId)
        .eq("status", v.status)
        .eq("updated_at", v.updated_at)
        .select("id, organization_id, status, publish_mode, scheduled_for")
        .maybeSingle();

      if (error) erroDeGravacao = true;
      if (error || !confereAprovacao(gravado, ctx.organizationId, v.id, "auto_grid", slot)) continue;
      agendados.push({ video_id: v.id, title: v.title, scheduled_for: slot });
    }

    if (agendados.length === 0) {
      return {
        ok: false,
        code: erroDeGravacao ? "internal_error" : "state_conflict",
        error: "A aprovação não foi confirmada. Confira a fila antes de tentar novamente.",
      };
    }

    void audit({
      action: "video_approval.approved",
      actorUserId,
      actorApiTokenId,
      organizationId: ctx.organizationId,
      resourceType: "social_video_queue",
      requestId: ctx.requestId,
      metadata: {
        mode: "auto_grid",
        approved_count: agendados.length,
        via: "maestro",
      },
    });

    return {
      action: agendados.length === solicitados ? "scheduled_in_grid" : "partially_scheduled_in_grid",
      requested_count: solicitados,
      approved_count: agendados.length,
      scheduled: agendados,
    };
  },
};

export const TOOLS_HANDLER_MAESTRO_CRESCIMENTO_MARKETING = [
  crmListAndGetCampaigns,
  crmPreviewCampaignAudience,
  crmCreateOrUpdateCampaignDraft,
  crmControlCampaignStatus,
  crmManageCampaignSuppressions,
  crmListProspectingCampaigns,
  crmCreateProspectingCampaignDraft,
  crmListAdsPerformanceAndRules,
  crmManageTrackingLinks,
  crmGetEstudioStatusAndAssets,
  crmEstudioCreateOrPublishContent,
  crmListVideoApprovalQueue,
  crmManageVideoApprovalQueue,
  ...TOOLS_HANDLER_MARKETING_HERMES,
];
