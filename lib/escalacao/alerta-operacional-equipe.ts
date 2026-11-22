import type { SupabaseClient } from "@supabase/supabase-js";

import { criarPacingDoCanal } from "@/lib/agent-engine/pacing/ledger-supabase";
import { criarTransporteDoAviso } from "@/lib/escalacao/aviso-ao-suporte.handler";
import { carregarModeloDoAviso } from "@/lib/escalacao/modelo-do-aviso";
import { logger } from "@/lib/logger";

export interface InputAlertaOperacionalEquipe {
  organizationId: string;
  title: string;
  body: string;
  severity?: "info" | "warn" | "critical";
  refKind?: "ai_provider_credential" | "channel_session" | null;
  refId?: string | null;
  whatsappText?: string | null;
  /** Quando `true`, força o disparo no WhatsApp mesmo se o aviso já estiver aberto na Central. */
  forceWhatsapp?: boolean;
}

export interface ResultadoAlertaOperacionalEquipe {
  inboxCreated: boolean;
  whatsappSentCount: number;
}

function apenasDigitos(valor: string): string {
  return valor.replace(/\D/g, "");
}

export async function dispararAlertaOperacionalParaEquipe(
  admin: SupabaseClient,
  input: InputAlertaOperacionalEquipe,
): Promise<ResultadoAlertaOperacionalEquipe> {
  const { organizationId, title, body } = input;
  const severity = input.severity ?? "warn";
  let inboxCreated = false;
  let whatsappSentCount = 0;

  // 1. Registra item deduplicado na Central de Avisos (`agent_inbox_items`, kind = 'other')
  try {
    const { data: existente } = await admin
      .from("agent_inbox_items")
      .select("id")
      .eq("organization_id", organizationId)
      .eq("kind", "other")
      .eq("status", "open")
      .eq("title", title)
      .limit(1)
      .maybeSingle();

    if (!existente) {
      const { error: insErr } = await admin.from("agent_inbox_items").insert({
        organization_id: organizationId,
        kind: "other",
        severity,
        title,
        body,
        ref_kind: input.refKind ?? null,
        ref_id: input.refId ?? null,
        status: "open",
      });
      if (!insErr) {
        inboxCreated = true;
      }
    }
  } catch (err) {
    logger.warn("[alerta-operacional] falha ao abrir aviso na Central", {
      organizationId,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  // 2. Disparo opcional no WhatsApp da equipe (transporte direto fora de `messages`, respeitando pacing e anti-loop).
  // Deduplicação anti-spam: só envia no WhatsApp quando o alerta é NOVO (`inboxCreated === true`)
  // ou quando explicitamente solicitado com `forceWhatsapp: true`.
  const textoWa = input.whatsappText?.trim() || "";
  if (!textoWa || (!inboxCreated && !input.forceWhatsapp)) {
    return { inboxCreated, whatsappSentCount };
  }

  try {
    const [{ data: sessoesData }, { data: membrosData }, { data: cfgCasoData }] =
      await Promise.all([
        admin
          .from("channel_sessions")
          .select("id, provider, phone_number, status, metadata")
          .eq("organization_id", organizationId)
          .is("archived_at", null)
          .eq("status", "WORKING"),
        admin
          .from("user_organizations")
          .select("user_id, role, whatsapp_e164")
          .eq("organization_id", organizationId)
          .is("revoked_at", null)
          .in("role", ["admin", "manager"])
          .not("whatsapp_e164", "is", null),
        admin
          .from("config_aviso_de_caso")
          .select("ligado, channel_session_id, telefone_destino, modelo_de_aviso_id")
          .eq("organization_id", organizationId)
          .maybeSingle(),
      ]);

    const sessoesAtivas = (
      (sessoesData ?? []) as Array<{
        id: string;
        provider: string;
        phone_number: string | null;
        status: string;
        metadata: Record<string, unknown> | null;
      }>
    ).filter((s) => s.metadata?.disabled !== true);

    if (sessoesAtivas.length === 0) {
      return { inboxCreated, whatsappSentCount };
    }

    const cfgCaso = (cfgCasoData ?? null) as {
      ligado?: boolean;
      channel_session_id?: string | null;
      telefone_destino?: string | null;
      modelo_de_aviso_id?: string | null;
    } | null;

    const sessaoEscolhida =
      (cfgCaso?.channel_session_id
        ? sessoesAtivas.find((s) => s.id === cfgCaso.channel_session_id)
        : undefined) ??
      sessoesAtivas.find((s) => Boolean(s.phone_number)) ??
      sessoesAtivas[0]!;

    const numerosPropriosOrg = new Set(
      sessoesAtivas
        .map((s) => (s.phone_number ? apenasDigitos(s.phone_number) : ""))
        .filter((d) => d.length >= 8),
    );

    const destinosUnicos = new Set<string>();
    for (const m of (membrosData ?? []) as Array<{ whatsapp_e164: string | null }>) {
      const tel = m.whatsapp_e164?.trim() ?? "";
      if (tel && /^\+[1-9][0-9]{7,14}$/.test(tel)) {
        const digitos = apenasDigitos(tel);
        if (!numerosPropriosOrg.has(digitos)) {
          destinosUnicos.add(tel);
        }
      }
    }
    if (
      destinosUnicos.size === 0 &&
      cfgCaso?.ligado &&
      cfgCaso.telefone_destino &&
      /^\+[1-9][0-9]{7,14}$/.test(cfgCaso.telefone_destino.trim())
    ) {
      const digitos = apenasDigitos(cfgCaso.telefone_destino);
      if (!numerosPropriosOrg.has(digitos)) {
        destinosUnicos.add(cfgCaso.telefone_destino.trim());
      }
    }

    if (destinosUnicos.size === 0) {
      return { inboxCreated, whatsappSentCount };
    }

    const { capabilitiesOf } = await import("@/lib/channels/capabilities");
    const cap = capabilitiesOf(sessaoEscolhida.provider as never);
    let modelo = null;
    if (!cap.freeformOutsideWindow) {
      if (!cfgCaso?.modelo_de_aviso_id) {
        return { inboxCreated, whatsappSentCount };
      }
      const avaliacao = await carregarModeloDoAviso(admin, {
        organizationId,
        channelSessionId: sessaoEscolhida.id,
        modeloId: cfgCaso.modelo_de_aviso_id,
      });
      if (!avaliacao.ok) {
        return { inboxCreated, whatsappSentCount };
      }
      modelo = avaliacao.modelo;
    }

    const transporte = await criarTransporteDoAviso(admin);
    const canalRef = {
      id: sessaoEscolhida.id,
      status: sessaoEscolhida.status,
      archived_at: null,
      aceitaMensagemLivre: cap.freeformOutsideWindow,
    };
    if (!(await transporte.configurado(organizationId, canalRef))) {
      return { inboxCreated, whatsappSentCount };
    }

    const pacing = await criarPacingDoCanal(admin);

    for (const telefoneE164 of destinosUnicos) {
      const agora = new Date();
      const decisaoPacing = await pacing.decide(organizationId, sessaoEscolhida.id, agora);
      if (!decisaoPacing.liberado) break;

      const destinatario = await transporte.resolveDestino(
        organizationId,
        canalRef,
        telefoneE164,
      );
      if (!destinatario) continue;

      await transporte.envia(
        organizationId,
        canalRef,
        destinatario,
        textoWa,
        modelo ? { modelo } : undefined,
      );
      await pacing.registraEnvio(organizationId, sessaoEscolhida.id, agora);
      whatsappSentCount += 1;
    }
  } catch (err) {
    logger.warn("[alerta-operacional] falha ao enviar alerta via WhatsApp da equipe", {
      organizationId,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  return { inboxCreated, whatsappSentCount };
}
