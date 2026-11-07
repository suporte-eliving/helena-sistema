/**
 * Ponte de comando do Maestro via WhatsApp corporativo/pessoal da equipe.
 *
 * Verifica se o número remetente pertence a um membro ativo da organização
 * (`user_organizations.whatsapp_e164`) e se o texto/transcrição inicia com
 * `"Maestro"`, `"#maestro"` ou `"/maestro"`, ou corresponde aos atalhos rápidos
 * `"SIM"`, `"CONFIRMAR"` ou `"DESFAZER"` para missões recentes desse membro nas
 * últimas 2 horas. Nunca lança exceção para o fluxo de atendimento externo.
 */
import { roleAtLeast, type Role } from "@/lib/auth/types";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

import {
  confirmMaestroStep,
  executeMaestroMission,
  loadMaestroMissionWithSteps,
  undoMaestroStep,
} from "./executor";
import {
  hasRecentWhatsappMaestroSession,
  resolveOrCreateMaestroSession,
} from "./memory";
import { verificarPlatformAdmin } from "./provision-squad";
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

export async function tryHandleTeamWhatsappMaestroCommand(
  input: WhatsappMaestroCommandInput,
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

    const admin = createAdminClient();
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
    if (!roleAtLeast(memberRole, "viewer")) {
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

    // Sem prefixo explícito: só continua se houver sessão WhatsApp ativa nos últimos 20 minutos
    let sessaoPreResolvida: MaestroSessionRow | null = null;
    let corpoDaMissao = "";

    if (intencao.kind === "none") {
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

    const limiteDuasHorasIso = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    const isPlatformAdmin =
      input.isPlatformAdmin ?? (await verificarPlatformAdmin(admin, memberUserId));

    // 1. Atalho "SIM" / "CONFIRMAR": só intercepta se houver missão aguardando confirmação nas últimas 2h
    if (intencao.kind === "confirm") {
      const { data: pendenteRaw } = await admin
        .from("maestro_missions")
        .select("id")
        .eq("organization_id", input.organizationId)
        .eq("requested_by_user_id", memberUserId)
        .eq("status", "awaiting_confirmation")
        .gte("updated_at", limiteDuasHorasIso)
        .order("updated_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (!pendenteRaw) {
        return { handled: false, reason: "not_maestro_command" };
      }

      const missionId = (pendenteRaw as { id: string }).id;
      const missaoCompleta = await loadMaestroMissionWithSteps(
        input.organizationId,
        missionId,
        admin,
      );
      const passosPendentes =
        missaoCompleta?.steps.filter((s) => s.status === "awaiting_confirmation") ?? [];

      if (passosPendentes.length === 0) {
        return { handled: false, reason: "not_maestro_command" };
      }

      // Se houver mais de um passo aguardando confirmação na mesma onda, marca os demais e confirma o último disparando o retomador
      const agoraIso = new Date().toISOString();
      if (passosPendentes.length > 1) {
        for (const extra of passosPendentes.slice(0, -1)) {
          await admin
            .from("maestro_mission_steps")
            .update({
              confirmed_by_user_id: memberUserId,
              confirmed_at: agoraIso,
              status: "pending",
              updated_at: agoraIso,
            })
            .eq("organization_id", input.organizationId)
            .eq("id", extra.id);
        }
      }

      const ultimoPasso = passosPendentes[passosPendentes.length - 1]!;
      const execResult = await confirmMaestroStep({
        organizationId: input.organizationId,
        missionId,
        stepId: ultimoPasso.id,
        userId: memberUserId,
        userRole: memberRole,
        isPlatformAdmin,
        confirmationCode: "SIM",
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

    // 2. Atalho "DESFAZER": só intercepta se houver missão recente (últimas 2h) com passo reversível
    if (intencao.kind === "undo") {
      const { data: recentesRaw } = await admin
        .from("maestro_missions")
        .select("id")
        .eq("organization_id", input.organizationId)
        .eq("requested_by_user_id", memberUserId)
        .gte("updated_at", limiteDuasHorasIso)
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

    // 3. Missão explícita ("Maestro ...") ou continuação natural da conversa ativa
    const session =
      sessaoPreResolvida ??
      (await resolveOrCreateMaestroSession(admin, {
        organizationId: input.organizationId,
        userId: memberUserId,
        originChannel: "whatsapp",
        initialTitleHint: corpoDaMissao,
      }));

    const responderComVoz = Boolean(input.replyWithVoice || input.inputMode === "audio");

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
        active_context: {},
        status: "queued",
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
