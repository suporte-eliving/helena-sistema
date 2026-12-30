/**
 * Ponte de comando do Maestro via WhatsApp corporativo/pessoal da equipe.
 *
 * Verifica se o número remetente pertence a um membro ativo da organização
 * (`user_organizations.whatsapp_e164`) e se o texto/transcrição inicia com
 * `"Maestro"`, `"#maestro"` ou `"/maestro"`, ou corresponde aos atalhos rápidos
 * `"SIM"`, `"CONFIRMAR"` ou `"DESFAZER"` para missões recentes desse membro nas
 * últimas 2 horas. Nunca lança exceção para o fluxo de atendimento externo.
 */
import { audit } from "@/lib/audit";
import { roleAtLeast, type Role } from "@/lib/auth/types";
import { tagDeIdioma } from "@/lib/i18n/datas";
import { IDIOMA_PADRAO } from "@/lib/i18n/idiomas";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { ABRIR_REVISAO, requerRevisaoIndividual } from "@/lib/video-approval/versao-do-drive";
import { motivoDaPausaDeVideos } from "@/lib/video-approval/fila-de-videos";
import {
  calcularProximosHorariosDaGrade,
  intercalarPorPersonagem,
  resolverContasDestino,
} from "@/lib/video-approval/schedule";
import {
  DEFAULT_PUBLISH_SLOTS,
  resolverPlacementDoAlvo,
  videoTargetAccountSchema,
  type VideoTargetAccount,
} from "@/lib/video-approval/types";

import type {
  MaestroSessionRow,
  WhatsappMaestroCommandInput,
  WhatsappMaestroCommandResult,
} from "./types";

const VALID_ROLES: readonly Role[] = [
  "admin",
  "manager",
  "ai_operator",
  "agent",
  "viewer",
];

function normalizarPapel(rawRole: string): Role {
  if (rawRole === "owner") return "admin";
  if ((VALID_ROLES as readonly string[]).includes(rawRole)) {
    return rawRole as Role;
  }
  return "viewer";
}

/**
 * Gera chaves canônicas de comparação telefônica (E.164 dígitos puros, incluindo
 * equivalência do nono dígito móvel brasileiro após +55 + DDD).
 */
export function buildNormalizedPhoneVariants(rawPhone: string): Set<string> {
  const apenasDigitos = rawPhone.replace(/@.*$/, "").replace(/\D/g, "");
  const variantes = new Set<string>();
  if (apenasDigitos.length < 8) return variantes;

  variantes.add(apenasDigitos);

  // Equivalência Brasil (55 + DDD 2 dígitos + 8 ou 9 dígitos)
  if (apenasDigitos.startsWith("55") && apenasDigitos.length === 13 && apenasDigitos[4] === "9") {
    const semNonoDigito = `${apenasDigitos.slice(0, 4)}${apenasDigitos.slice(5)}`;
    variantes.add(semNonoDigito);
    variantes.add(apenasDigitos.slice(2));
    variantes.add(semNonoDigito.slice(2));
  } else if (apenasDigitos.startsWith("55") && apenasDigitos.length === 12) {
    const comNonoDigito = `${apenasDigitos.slice(0, 4)}9${apenasDigitos.slice(4)}`;
    variantes.add(comNonoDigito);
    variantes.add(apenasDigitos.slice(2));
    variantes.add(comNonoDigito.slice(2));
  } else if (!apenasDigitos.startsWith("55") && (apenasDigitos.length === 10 || apenasDigitos.length === 11)) {
    variantes.add(`55${apenasDigitos}`);
    if (apenasDigitos.length === 11 && apenasDigitos[2] === "9") {
      const sem9 = `${apenasDigitos.slice(0, 2)}${apenasDigitos.slice(3)}`;
      variantes.add(sem9);
      variantes.add(`55${sem9}`);
    } else if (apenasDigitos.length === 10) {
      const com9 = `${apenasDigitos.slice(0, 2)}9${apenasDigitos.slice(2)}`;
      variantes.add(com9);
      variantes.add(`55${com9}`);
    }
  }

  return variantes;
}

type IntencaoDetectada =
  | { kind: "none" }
  | { kind: "empty_prefix" }
  | { kind: "confirm" }
  | { kind: "undo" }
  | { kind: "exit" }
  | { kind: "mission"; commandBody: string };

export function parseWhatsappMaestroIntent(rawText: string): IntencaoDetectada {
  const limpo = rawText.trim();
  if (!limpo) return { kind: "none" };

  const fraseNorm = limpo
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/^[#/]+/, "")
    .replace(/[.!?,;:]+$/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toUpperCase();

  if (
    fraseNorm === "ENCERRAR MAESTRO" ||
    fraseNorm === "SAIR DO MAESTRO" ||
    fraseNorm === "PARAR MAESTRO"
  ) {
    return { kind: "exit" };
  }

  const palavraUnica = limpo
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[.!?,;:]+$/g, "")
    .trim()
    .toUpperCase();

  if (palavraUnica === "SIM" || palavraUnica === "CONFIRMAR") {
    return { kind: "confirm" };
  }

  if (palavraUnica === "DESFAZER") {
    return { kind: "undo" };
  }

  const matchPrefixo = limpo.match(/^(?:#maestro|\/maestro|maestro)(?:[\s,:;\-—]+([\s\S]*))?$/i);
  if (!matchPrefixo) {
    return { kind: "none" };
  }

  const corpo = (matchPrefixo[1] ?? "").trim();
  if (!corpo) {
    return { kind: "empty_prefix" };
  }

  return { kind: "mission", commandBody: corpo };
}

export type IntencaoVideoFastPath =
  | { kind: "status" }
  | { kind: "approve_batch"; count: number | null; characterHint: string | null };

function normalizarCodigoConfirmacao(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[.!?,;:]+$/g, "")
    .trim()
    .toUpperCase();
}

function inicioDoDiaUtcIso(agora: Date, timezone: string): string {
  try {
    const fmt = new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    const extrair = (d: Date) => {
      const map = new Map<string, string>();
      for (const p of fmt.formatToParts(d)) {
        if (p.type !== "literal") map.set(p.type, p.value);
      }
      const h = Number(map.get("hour") ?? "0");
      return {
        year: Number(map.get("year") ?? "1970"),
        month: Number(map.get("month") ?? "1"),
        day: Number(map.get("day") ?? "1"),
        hour: h === 24 ? 0 : h,
        minute: Number(map.get("minute") ?? "0"),
        second: Number(map.get("second") ?? "0"),
      };
    };
    const hoje = extrair(agora);
    const guessMs = Date.UTC(hoje.year, hoje.month - 1, hoje.day, 0, 0, 0, 0);
    const p1 = extrair(new Date(guessMs));
    const shown1Ms = Date.UTC(p1.year, p1.month - 1, p1.day, p1.hour, p1.minute, p1.second, 0);
    const adjusted1Ms = guessMs - (shown1Ms - guessMs);
    const p2 = extrair(new Date(adjusted1Ms));
    const shown2Ms = Date.UTC(p2.year, p2.month - 1, p2.day, p2.hour, p2.minute, p2.second, 0);
    return new Date(guessMs - (shown2Ms - adjusted1Ms)).toISOString();
  } catch {
    return new Date(agora.getTime() - 24 * 60 * 60 * 1000).toISOString();
  }
}

function formatarResumoFormatosAtivos(contas: readonly VideoTargetAccount[]): string {
  const rotulos: string[] = [];
  const vistos = new Set<string>();
  const adicionar = (rotulo: string) => {
    if (!vistos.has(rotulo)) {
      vistos.add(rotulo);
      rotulos.push(rotulo);
    }
  };

  for (const conta of contas) {
    const placement = resolverPlacementDoAlvo(conta);
    switch (conta.platform) {
      case "instagram":
        if (placement === "story") adicionar("Instagram Story");
        else if (placement === "feed") adicionar("Instagram Feed");
        else adicionar("Instagram Reels");
        break;
      case "tiktok":
        adicionar("TikTok");
        break;
      case "youtube":
        adicionar("YouTube");
        break;
      case "facebook":
        if (placement === "story") adicionar("Facebook Story");
        else if (placement === "reel") adicionar("Facebook Reels");
        else adicionar("Facebook");
        break;
      case "linkedin":
        adicionar("LinkedIn");
        break;
      case "threads":
        adicionar("Threads");
        break;
      case "twitter":
        adicionar("X/Twitter");
        break;
    }
  }

  return rotulos.length > 0 ? rotulos.join(" + ") : "Conta padrão configurada";
}

export function parseFastPathVideoQueueCommand(commandBody: string): IntencaoVideoFastPath | null {
  const semAcento = commandBody
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();

  if (!/\bvideos?\b/.test(semAcento) && !/\bgrade\b/.test(semAcento)) {
    return null;
  }

  // 1. Aprovação em lote na grade: "aprovar 10 videos", "aprova 4 videos da Sirlene", "aprovar grade"
  const temAprovar = /\b(?:aprov(?:ar|a|e)|liberar|agendar\s+grade)\b/.test(semAcento);
  const temNegacaoOuReprovar = /\b(?:nao|reprovar|rejeitar|excluir|apagar|cancelar)\b/.test(
    semAcento,
  );
  if (temAprovar && !temNegacaoOuReprovar) {
    const semHorarios = semAcento.replace(/\b\d{1,2}(?::\d{2}|h\d{0,2}|\s+horas?)\b/g, " ");
    const matchNum =
      semHorarios.match(
        /\b(?:aprov(?:ar|a|e)|liberar)\s+(?:os?\s+|as?\s+|mais\s+|proximos?\s+){0,2}(\d{1,3})\b/,
      ) ?? semHorarios.match(/\b(\d{1,3})\s+(?:proximos?\s+)?(?:videos?|itens?|item)\b/);
    const count = matchNum ? Math.max(1, Math.min(50, Number(matchNum[1]))) : null;
    const matchPersonagem = commandBody.match(
      /\b(?:d[oa]s?|personagem)\s+([A-Za-zÀ-ÿ.\s]{2,30}?)(?:\s+na\s+grade|\s+no\s+instagram|\s+agora|\s+para\b|\s+[àa]s\b|[.!?,]|$)/i,
    );
    const rawHint = matchPersonagem?.[1]?.trim() ?? "";
    const characterHint =
      rawHint && !/^(grade|fila|videos?|proximos?|todos?)$/i.test(rawHint) ? rawHint : null;

    return {
      kind: "approve_batch",
      count,
      characterHint,
    };
  }

  // 2. Status rápido da fila/grade: "fila de videos", "quantos videos na grade", "status dos videos"
  if (
    /\b(?:fila|grade|status|resumo|quantos)\b/.test(semAcento) &&
    !/\b(?:criar|editar|alterar|mudar|configurar)\b/.test(semAcento)
  ) {
    return { kind: "status" };
  }

  return null;
}

async function tryExecuteFastPathVideoQueueCommand(params: {
  admin: ReturnType<typeof createAdminClient>;
  organizationId: string;
  memberUserId: string;
  memberRole: Role;
  commandBody: string;
}): Promise<string | null> {
  const { admin, organizationId, memberUserId, memberRole, commandBody } = params;
  const parsed = parseFastPathVideoQueueCommand(commandBody);
  if (!parsed) return null;

  if (!roleAtLeast(memberRole, "agent")) {
    return null;
  }

  const agora = new Date();
  const agoraIso = agora.toISOString();

  const pausa = motivoDaPausaDeVideos();
  if (parsed.kind === "approve_batch" && pausa) return pausa;

  if (parsed.kind === "status") {
    const [{ data: filaRows }, { data: sourceRow }] = await Promise.all([
      admin
        .from("social_video_queue")
        .select(
          "id, title, character_name, status, scheduled_for, views_count, likes_count, leads_count",
        )
        .eq("organization_id", organizationId),
      admin
        .from("social_drive_sources")
        .select("daily_limit, timezone")
        .eq("organization_id", organizationId)
        .maybeSingle(),
    ]);

    const rows = (filaRows ?? []) as Array<{
      id: string;
      title: string;
      character_name: string;
      status: string;
      scheduled_for: string | null;
      views_count?: number | null;
      likes_count?: number | null;
      leads_count?: number | null;
    }>;

    let pendentes = 0;
    let agendados = 0;
    let publicados = 0;
    let falhas = 0;
    let viewsTotal = 0;
    let leadsTotal = 0;
    let proximoIso: string | null = null;

    for (const r of rows) {
      if (r.status === "pending_approval") pendentes += 1;
      else if (r.status === "scheduled" || r.status === "approved" || r.status === "publishing") {
        agendados += 1;
        if (r.scheduled_for && r.scheduled_for >= agoraIso) {
          if (!proximoIso || r.scheduled_for < proximoIso) {
            proximoIso = r.scheduled_for;
          }
        }
      } else if (r.status === "published") publicados += 1;
      else if (r.status === "failed") falhas += 1;

      viewsTotal += Number(r.views_count ?? 0);
      leadsTotal += Number(r.leads_count ?? 0);
    }

    const dailyLimit =
      typeof (sourceRow as { daily_limit?: unknown } | null)?.daily_limit === "number"
        ? (sourceRow as { daily_limit: number }).daily_limit
        : 4;
    const tz =
      typeof (sourceRow as { timezone?: unknown } | null)?.timezone === "string"
        ? (sourceRow as { timezone: string }).timezone
        : "America/Sao_Paulo";

    const proximoFmt = proximoIso
      ? new Intl.DateTimeFormat(tagDeIdioma(IDIOMA_PADRAO), {
          timeZone: tz,
          day: "2-digit",
          month: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
        }).format(new Date(proximoIso))
      : "nenhum horário futuro na fila";

    return [
      `🎬 *Resumo da Grade de Vídeos* (${dailyLimit}/dia):`,
      `• Aguardando aprovação: *${pendentes}*`,
      `• Agendados na grade: *${agendados}* (próximo: ${proximoFmt})`,
      `• Publicados: *${publicados}*${falhas > 0 ? ` | Com erro: *${falhas}*` : ""}`,
      viewsTotal > 0 || leadsTotal > 0
        ? `• Resultado acumulado: *${viewsTotal.toLocaleString("pt-BR")}* views · *${leadsTotal}* leads`
        : "",
      pausa ?? (pendentes > 0
        ? `\nPara aprovar agora em 10s, responda:\n👉 *Maestro aprovar ${Math.min(10, pendentes)} vídeos*`
        : ""),
    ]
      .filter(Boolean)
      .join("\n");
  }

  // Aprovação rápida em lote na grade automática
  const { data: sourceRow } = await admin
    .from("social_drive_sources")
    .select(
      "daily_limit, timezone, publish_slots, interleave_characters, default_targets, character_targets",
    )
    .eq("organization_id", organizationId)
    .maybeSingle();

  const dailyLimit =
    typeof sourceRow?.daily_limit === "number" ? sourceRow.daily_limit : 4;
  const qtdDesejada = parsed.count ?? dailyLimit;
  const timezone =
    typeof sourceRow?.timezone === "string" && sourceRow.timezone.trim()
      ? sourceRow.timezone
      : "America/Sao_Paulo";
  const inicioDoDiaIso = inicioDoDiaUtcIso(agora, timezone);

  let pendentesQuery = admin
    .from("social_video_queue")
    .select("id, title, character_name, target_accounts, updated_at, status, drive_md5, last_error")
    .eq("organization_id", organizationId)
    .eq("status", "pending_approval")
    .order("created_at", { ascending: true })
    .limit(200);

  if (parsed.characterHint) {
    const safeChar = parsed.characterHint.replace(/[%_,()]/g, " ").trim();
    if (safeChar) {
      pendentesQuery = pendentesQuery.ilike("character_name", `%${safeChar}%`);
    }
  }

  const [{ data: agendadosAtuais }, { data: pendentesRows }] = await Promise.all([
    admin
      .from("social_video_queue")
      .select("scheduled_for, published_at, status")
      .eq("organization_id", organizationId)
      .in("status", ["scheduled", "approved", "publishing", "published"])
      .or(`scheduled_for.gte.${inicioDoDiaIso},published_at.gte.${inicioDoDiaIso}`),
    pendentesQuery,
  ]);

  const candidatos = (pendentesRows ?? []) as Array<{
    id: string;
    title: string;
    character_name: string;
    target_accounts: unknown;
    status: string;
    drive_md5: string | null;
    last_error: string | null;
    updated_at: string;
  }>;

  if (candidatos.length === 0) {
    return parsed.characterHint
      ? `Nenhum vídeo pendente encontrado para "${parsed.characterHint}" na fila.`
      : "Não há vídeos aguardando aprovação na fila no momento.";
  }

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
    const list = parseTargets(v);
    if (list.length > 0) characterTargets[k] = list;
  }

  const interleave =
    typeof sourceRow?.interleave_characters === "boolean"
      ? sourceRow.interleave_characters
      : true;

  const intercalados = interleave ? intercalarPorPersonagem(candidatos) : candidatos;
  const lote = intercalados.slice(0, qtdDesejada);
  if (lote.some(requerRevisaoIndividual)) return ABRIR_REVISAO;

  const publishSlots =
    Array.isArray(sourceRow?.publish_slots) && sourceRow.publish_slots.length > 0
      ? sourceRow.publish_slots.filter((s): s is string => typeof s === "string")
      : [...DEFAULT_PUBLISH_SLOTS];

  const jaAgendadosIso = (agendadosAtuais ?? [])
    .map((r) => {
      const row = r as { scheduled_for?: string | null; published_at?: string | null };
      if (typeof row.scheduled_for === "string" && row.scheduled_for >= inicioDoDiaIso) {
        return row.scheduled_for;
      }
      if (typeof row.published_at === "string" && row.published_at >= inicioDoDiaIso) {
        return row.published_at;
      }
      return null;
    })
    .filter((s): s is string => Boolean(s));

  const slots = calcularProximosHorariosDaGrade({
    quantidade: lote.length,
    dailyLimit,
    publishSlots,
    timezone,
    jaAgendadosIso,
    agora,
  });

  const aprovados: Array<{
    id: string;
    character: string;
    slot: string;
    targets: VideoTargetAccount[];
  }> = [];
  let slotIdx = 0;
  let semConfirmacao = false;
  for (const v of lote) {
    const slot = slots[slotIdx];
    if (!slot) break;
    const contas = resolverContasDestino(
      { character_name: v.character_name, target_accounts: parseTargets(v.target_accounts) },
      { defaultTargets, characterTargets },
    );
    if (contas.length === 0) continue;
    if (!v.updated_at) {
      semConfirmacao = true;
      break;
    }

    const { data: atualizado, error: upErr } = await admin
      .from("social_video_queue")
      .update({
        status: "scheduled",
        publish_mode: "auto_grid",
        scheduled_for: slot,
        target_accounts: contas,
        approved_by: memberUserId,
        approved_at: agoraIso,
        rejected_reason: null,
        last_error: null,
        retry_count: 0,
        next_retry_at: null,
        updated_at: agoraIso,
      })
      .eq("id", v.id)
      .eq("organization_id", organizationId)
      .eq("status", "pending_approval")
      .eq("updated_at", v.updated_at)
      .select("id")
      .maybeSingle();

    if (upErr || atualizado?.id !== v.id) {
      // A resposta pode ter se perdido depois do commit. Não reutilize a vaga.
      semConfirmacao = true;
      break;
    } else {
      aprovados.push({ id: v.id, character: v.character_name, slot, targets: contas });
      slotIdx += 1;
    }
  }

  const aviso = "Não foi possível confirmar toda a grade. Confira a fila antes de tentar novamente.";
  if (aprovados.length === 0) {
    if (semConfirmacao) return aviso;
    return "Não foi possível agendar os vídeos porque nenhuma conta social padrão (Instagram/TikTok) está selecionada nas configurações da fila.";
  }

  await audit({
    action: "maestro.whatsapp_video_fastpath",
    actorUserId: memberUserId,
    organizationId,
    resourceType: "social_video_queue",
    resourceId: aprovados[0]!.id,
    bypassedRls: true,
    metadata: {
      approved_count: aprovados.length,
    },
  });

  const fmtSlot = (iso: string) =>
    new Intl.DateTimeFormat(tagDeIdioma(IDIOMA_PADRAO), {
      timeZone: timezone,
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(iso));

  const personagensResumo = [...new Set(aprovados.map((a) => a.character))].join(", ");
  const primeiroSlot = fmtSlot(aprovados[0]!.slot);
  const ultimoSlot = fmtSlot(aprovados[aprovados.length - 1]!.slot);
  const formatosAtivosResumo = formatarResumoFormatosAtivos(aprovados.flatMap((a) => a.targets));

  return [
    `✅ *${aprovados.length} vídeo(s) aprovado(s) na grade automática!*`,
    `• Personagens intercalados: ${personagensResumo}`,
    `• Janela agendada: ${primeiroSlot} até ${ultimoSlot} (${dailyLimit}/dia)`,
    `• Formatos ativos: ${formatosAtivosResumo}`,
    ...(semConfirmacao ? [aviso] : []),
  ].join("\n");
}

export async function tryHandleTeamWhatsappMaestroCommand(
  input: WhatsappMaestroCommandInput & {
    conversationId?: string | null;
    contactId?: string | null;
    channelSessionId?: string | null;
  },
  adminOverride?: ReturnType<typeof createAdminClient>,
): Promise<WhatsappMaestroCommandResult> {
  try {
    const textoBruto = (input.text ?? "").trim();
    if (!textoBruto) {
      return { handled: false, reason: "not_maestro_command" };
    }

    const intencao = parseWhatsappMaestroIntent(textoBruto);

    const variantesRemetente = buildNormalizedPhoneVariants(input.senderPhone ?? "");
    if (variantesRemetente.size === 0) {
      return {
        handled: false,
        reason: intencao.kind === "none" ? "not_maestro_command" : "not_team_member",
      };
    }

    const admin = adminOverride ?? createAdminClient();
    const { data: membrosRaw, error: erroMembros } = await admin
      .from("user_organizations")
      .select("user_id, role, whatsapp_e164")
      .eq("organization_id", input.organizationId)
      .is("revoked_at", null)
      .not("whatsapp_e164", "is", null);

    if (erroMembros || !membrosRaw || membrosRaw.length === 0) {
      return {
        handled: false,
        reason: intencao.kind === "none" ? "not_maestro_command" : "not_team_member",
      };
    }

    const membroEncontrado = (
      membrosRaw as Array<{
        user_id: string;
        role: string;
        whatsapp_e164: string | null;
      }>
    ).find((m) => {
      if (!m.whatsapp_e164) return false;
      const varsMembro = buildNormalizedPhoneVariants(m.whatsapp_e164);
      for (const v of varsMembro) {
        if (variantesRemetente.has(v)) return true;
      }
      return false;
    });

    if (!membroEncontrado) {
      return {
        handled: false,
        reason: intencao.kind === "none" ? "not_maestro_command" : "not_team_member",
      };
    }

    const memberUserId = membroEncontrado.user_id;
    const memberRole = normalizarPapel(membroEncontrado.role);
    if (!roleAtLeast(memberRole, "agent")) {
      if (intencao.kind === "mission") {
        return {
          handled: true,
          action: "nothing_pending",
          missionId: null,
          memberUserId,
          memberRole,
          replyText:
            "Seu perfil atual não possui permissão para executar comandos ou missões do Maestro pelo WhatsApp.",
        };
      }
      if (intencao.kind === "confirm") {
        return {
          handled: true,
          action: "nothing_pending",
          missionId: null,
          memberUserId,
          memberRole,
          replyText:
            "Seu perfil atual não possui permissão de escrita para confirmar ações críticas do Maestro.",
        };
      }
      if (intencao.kind === "undo") {
        return {
          handled: true,
          action: "nothing_pending",
          missionId: null,
          memberUserId,
          memberRole,
          replyText:
            "Seu perfil atual não possui permissão de escrita para desfazer ações do Maestro.",
        };
      }
      return { handled: false, reason: "not_team_member" };
    }

    if (intencao.kind === "empty_prefix") {
      return { handled: false, reason: "empty_command" };
    }

    // 0. Encerramento explícito da conversa contínua do Maestro no WhatsApp
    if (intencao.kind === "exit") {
      await admin
        .from("maestro_sessions")
        .update({
          status: "archived",
          updated_at: new Date().toISOString(),
        })
        .eq("organization_id", input.organizationId)
        .eq("user_id", memberUserId)
        .eq("origin_channel", "whatsapp")
        .eq("status", "active");

      return {
        handled: true,
        action: "nothing_pending",
        missionId: null,
        memberUserId,
        memberRole,
        replyText:
          'Modo contínuo do Maestro encerrado no WhatsApp. Quando quiser retomar, envie uma mensagem começando com "Maestro".',
      };
    }

    // Sem prefixo explícito: verifica primeiro código de confirmação customizado ou continuação em sessão ativa (20 min)
    let sessaoPreResolvida: MaestroSessionRow | null = null;
    let corpoDaMissao = "";

    const limiteDuasHorasIso = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    const podeGerirMissoesDaEquipe = roleAtLeast(memberRole, "manager");
    let platformAdminResolvido: boolean | null =
      input.isPlatformAdmin !== undefined ? input.isPlatformAdmin : null;
    const resolverIsPlatformAdmin = async (): Promise<boolean> => {
      if (platformAdminResolvido === null) {
        const { verificarPlatformAdmin } = await import("./provision-squad");
        platformAdminResolvido = await verificarPlatformAdmin(admin, memberUserId);
      }
      return platformAdminResolvido;
    };

    const codigoNormalizado = normalizarCodigoConfirmacao(textoBruto);
    const podeSerCodigoCustomizado =
      intencao.kind === "none" &&
      codigoNormalizado.length >= 2 &&
      codigoNormalizado.length <= 64 &&
      !textoBruto.includes("\n");

    // 1. Confirmação ("SIM" / "CONFIRMAR" ou código customizado de passo pendente nas últimas 2h)
    if (intencao.kind === "confirm" || podeSerCodigoCustomizado) {
      let pendenteQuery = admin
        .from("maestro_missions")
        .select("id")
        .eq("organization_id", input.organizationId)
        .eq("status", "awaiting_confirmation")
        .gte("updated_at", limiteDuasHorasIso);

      if (!podeGerirMissoesDaEquipe) {
        pendenteQuery = pendenteQuery.eq("requested_by_user_id", memberUserId);
      }

      const { data: pendenteRaw } = await pendenteQuery
        .order("updated_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (pendenteRaw) {
        const missionId = (pendenteRaw as { id: string }).id;
        const { confirmMaestroStep, loadMaestroMissionWithSteps } = await import("./executor");
        const missaoCompleta = await loadMaestroMissionWithSteps(
          input.organizationId,
          missionId,
          admin,
        );
        const passosPendentes =
          missaoCompleta?.steps.filter((s) => s.status === "awaiting_confirmation") ?? [];

        const passosAlvo =
          intencao.kind === "confirm"
            ? passosPendentes
            : passosPendentes.filter(
                (s) =>
                  typeof s.confirmation_code === "string" &&
                  s.confirmation_code.trim().length > 0 &&
                  normalizarCodigoConfirmacao(s.confirmation_code) === codigoNormalizado,
              );

        if (passosAlvo.length > 0) {
          if (!roleAtLeast(memberRole, "agent")) {
            return {
              handled: true,
              action: "nothing_pending",
              missionId,
              memberUserId,
              memberRole,
              replyText:
                "Seu perfil atual não possui permissão de escrita para confirmar ações críticas do Maestro.",
            };
          }

          const isPlatformAdmin = await resolverIsPlatformAdmin();
          if (
            passosAlvo.some((s) => s.specialist_key === "esp_plataforma_saas") &&
            !isPlatformAdmin
          ) {
            return {
              handled: true,
              action: "nothing_pending",
              missionId,
              memberUserId,
              memberRole,
              replyText:
                "Apenas administradores globais da plataforma podem confirmar ações globais da instalação.",
            };
          }

          // Confirma todo o lote atomicamente dentro de `confirmMaestroStep` (com CAS e rollback em caso de corrida)
          const ultimoPasso = passosAlvo[passosAlvo.length - 1]!;
          const additionalStepIds =
            passosAlvo.length > 1 ? passosAlvo.slice(0, -1).map((s) => s.id) : undefined;
          const codigoConfirmacaoEnviado =
            intencao.kind === "confirm"
              ? "SIM"
              : (ultimoPasso.confirmation_code?.trim() || textoBruto);

          const execResult = await confirmMaestroStep({
            organizationId: input.organizationId,
            missionId,
            stepId: ultimoPasso.id,
            ...(additionalStepIds && additionalStepIds.length > 0 ? { additionalStepIds } : {}),
            userId: memberUserId,
            userRole: memberRole,
            isPlatformAdmin,
            confirmationCode: codigoConfirmacaoEnviado,
            uploadVoice: input.uploadVoice,
          });

          return {
            handled: true,
            action: "confirmed_step",
            missionId: execResult.mission.id,
            memberUserId,
            memberRole,
            replyText:
              execResult.mission.final_summary ??
              "Confirmação recebida e missão concluída pelo Maestro.",
            voiceAudioBase64: execResult.voiceAudioBase64 ?? null,
            voiceMimeType: execResult.voiceMimeType ?? null,
            voicePath: execResult.mission.final_voice_path,
          };
        }
      }

      // Sem missão aguardando confirmação: se houver sessão WhatsApp ativa nos últimos 20 min,
      // continua o diálogo dentro do Maestro em vez de vazar "SIM" para o bot de atendimento ao cliente.
      const { hasRecentWhatsappMaestroSession } = await import("./memory");
      const sessaoRecente = await hasRecentWhatsappMaestroSession(
        admin,
        input.organizationId,
        memberUserId,
        20,
      );
      if (!sessaoRecente) {
        return { handled: false, reason: "not_maestro_command" };
      }
      sessaoPreResolvida = sessaoRecente;
      corpoDaMissao = textoBruto;
    } else if (intencao.kind === "none") {
      const { hasRecentWhatsappMaestroSession } = await import("./memory");
      const sessaoRecente = await hasRecentWhatsappMaestroSession(
        admin,
        input.organizationId,
        memberUserId,
        20,
      );
      if (!sessaoRecente) {
        return { handled: false, reason: "not_maestro_command" };
      }
      sessaoPreResolvida = sessaoRecente;
      corpoDaMissao = textoBruto;
    } else if (intencao.kind === "mission") {
      corpoDaMissao = intencao.commandBody;
    }

    // 2. Atalho "DESFAZER": só intercepta se houver missão recente (últimas 2h) com passo reversível
    if (intencao.kind === "undo") {
      let recentesQuery = admin
        .from("maestro_missions")
        .select("id")
        .eq("organization_id", input.organizationId)
        .gte("updated_at", limiteDuasHorasIso);

      if (!podeGerirMissoesDaEquipe) {
        recentesQuery = recentesQuery.eq("requested_by_user_id", memberUserId);
      }

      const { data: recentesRaw } = await recentesQuery
        .order("updated_at", { ascending: false })
        .limit(5);

      const idsRecentes = ((recentesRaw ?? []) as Array<{ id: string }>).map((r) => r.id);
      if (idsRecentes.length === 0) {
        return { handled: false, reason: "not_maestro_command" };
      }

      const { data: passoReversivelRaw } = await admin
        .from("maestro_mission_steps")
        .select("id, mission_id")
        .eq("organization_id", input.organizationId)
        .in("mission_id", idsRecentes)
        .eq("undo_status", "available")
        .order("updated_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (!passoReversivelRaw) {
        return { handled: false, reason: "not_maestro_command" };
      }

      const alvo = passoReversivelRaw as { id: string; mission_id: string };
      if (!roleAtLeast(memberRole, "agent")) {
        return {
          handled: true,
          action: "nothing_pending",
          missionId: alvo.mission_id,
          memberUserId,
          memberRole,
          replyText:
            "Seu perfil atual não possui permissão de escrita para desfazer ações do Maestro.",
        };
      }

      const isPlatformAdmin = await resolverIsPlatformAdmin();
      const { undoMaestroStep } = await import("./executor");
      const undoRes = await undoMaestroStep({
        organizationId: input.organizationId,
        missionId: alvo.mission_id,
        stepId: alvo.id,
        userId: memberUserId,
        userRole: memberRole,
        isPlatformAdmin,
      });

      return {
        handled: true,
        action: "undid_step",
        missionId: alvo.mission_id,
        memberUserId,
        memberRole,
        replyText: undoRes.message,
      };
    }

    // 3. Atalho determinístico de 10s para Fila & Grade de Vídeos (opera mesmo sem gastar chamada LLM)
    if (corpoDaMissao) {
      const fastVideoReply = await tryExecuteFastPathVideoQueueCommand({
        admin,
        organizationId: input.organizationId,
        memberUserId,
        memberRole,
        commandBody: corpoDaMissao,
      });
      if (fastVideoReply) {
        try {
          const { resolveOrCreateMaestroSession } = await import("./memory");
          const fastSession =
            sessaoPreResolvida ??
            (await resolveOrCreateMaestroSession(admin, {
              organizationId: input.organizationId,
              userId: memberUserId,
              originChannel: "whatsapp",
              initialTitleHint: corpoDaMissao,
            }));
          const agoraSessaoIso = new Date().toISOString();
          await admin
            .from("maestro_sessions")
            .update({
              last_mission_at: agoraSessaoIso,
              updated_at: agoraSessaoIso,
            })
            .eq("organization_id", input.organizationId)
            .eq("id", fastSession.id);
        } catch {
          // Atualização de continuidade de sessão é best-effort no fast-path.
        }

        return {
          handled: true,
          action: "executed_mission",
          missionId: null,
          memberUserId,
          memberRole,
          replyText: fastVideoReply,
        };
      }
    }

    // 4. Missão explícita ("Maestro ...") ou continuação natural da conversa ativa
    const isPlatformAdmin = await resolverIsPlatformAdmin();
    const { resolveOrCreateMaestroSession } = await import("./memory");
    const session =
      sessaoPreResolvida ??
      (await resolveOrCreateMaestroSession(admin, {
        organizationId: input.organizationId,
        userId: memberUserId,
        originChannel: "whatsapp",
        initialTitleHint: corpoDaMissao,
      }));

    const responderComVoz = Boolean(input.replyWithVoice || input.inputMode === "audio");
    const agoraLockIso = new Date().toISOString();

    const activeContextWhatsapp: Record<string, unknown> = {
      ...(input.conversationId ? { conversationId: input.conversationId } : {}),
      ...(input.contactId ? { contactId: input.contactId } : {}),
      ...(input.channelSessionId ? { channelSessionId: input.channelSessionId } : {}),
    };

    const { data: novaMissaoRaw, error: erroCriacao } = await admin
      .from("maestro_missions")
      .insert({
        organization_id: input.organizationId,
        session_id: session.id,
        requested_by_user_id: memberUserId,
        requested_by_role: memberRole,
        origin_channel: "whatsapp",
        input_mode: input.inputMode ?? "text",
        raw_text: corpoDaMissao,
        audio_storage_path: input.audioStoragePath ?? null,
        reply_with_voice: responderComVoz,
        active_context: activeContextWhatsapp,
        status: "queued",
        locked_by: `whatsapp:${memberUserId}`,
        locked_at: agoraLockIso,
      })
      .select("id")
      .single();

    if (erroCriacao || !novaMissaoRaw) {
      logger.warn("[maestro:whatsapp] falha ao criar missão a partir do WhatsApp da equipe", {
        organization_id: input.organizationId,
        erro: erroCriacao?.message ?? "sem retorno",
      });
      return { handled: false, reason: "error" };
    }

    const missionId = (novaMissaoRaw as { id: string }).id;
    const { executeMaestroMission } = await import("./executor");
    const execResult = await executeMaestroMission({
      organizationId: input.organizationId,
      missionId,
      isPlatformAdmin,
      uploadVoice: input.uploadVoice,
    });

    return {
      handled: true,
      action: "executed_mission",
      missionId: execResult.mission.id,
      memberUserId,
      memberRole,
      replyText:
        execResult.mission.final_summary ??
        execResult.mission.error_message ??
        "Missão processada pelo Maestro.",
      voiceAudioBase64: execResult.voiceAudioBase64 ?? null,
      voiceMimeType: execResult.voiceMimeType ?? null,
      voicePath: execResult.mission.final_voice_path,
    };
  } catch (err) {
    logger.warn("[maestro:whatsapp] erro inesperado engolido com segurança", {
      organization_id: input.organizationId,
      erro: err instanceof Error ? err.message : String(err),
    });
    return { handled: false, reason: "error" };
  }
}
