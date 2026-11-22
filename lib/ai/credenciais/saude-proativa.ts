import type { SupabaseClient } from "@supabase/supabase-js";

import { lerLoginCodexRenovandoSeProxima } from "@/lib/ai/credenciais/login-codex";
import { PROVEDOR_POR_ASSINATURA, PROVEDORES } from "@/lib/ai/pontos/provedores";
import { dispararAlertaOperacionalParaEquipe } from "@/lib/escalacao/alerta-operacional-equipe";
import { logger } from "@/lib/logger";

const JANELA_AVISO_ANTECIPADO_MS = 48 * 60 * 60_000;

export interface CredencialAtivaRow {
  id: string;
  organization_id: string;
  provider: string;
  label: string | null;
  is_active: boolean;
  validated_at: string | null;
  validation_error: string | null;
  updated_at: string | null;
}

export interface ResumoSaudeCredenciaisOrg {
  organizationId: string;
  inspecionadas: number;
  renovacoesTentadas: number;
  alertasEmitidos: number;
}

function nomeAmigavelProvedor(providerId: string): string {
  const encontrado = PROVEDORES.find((p) => p.id === providerId);
  return encontrado?.rotulo ?? providerId;
}

export async function verificarSaudeProativaCredenciaisDaOrg(
  admin: SupabaseClient,
  orgId: string,
  credenciais: readonly CredencialAtivaRow[],
  agoraMs: number = Date.now(),
): Promise<ResumoSaudeCredenciaisOrg> {
  let renovacoesTentadas = 0;
  let alertasEmitidos = 0;

  for (const cred of credenciais) {
    if (!cred.is_active) continue;
    const nomeProv = nomeAmigavelProvedor(cred.provider);

    if (cred.provider === PROVEDOR_POR_ASSINATURA) {
      renovacoesTentadas += 1;
      try {
        const tokens = await lerLoginCodexRenovandoSeProxima({
          admin,
          orgId,
          agora: agoraMs,
        });

        const { data: credAtualizada } = await admin
          .from("ai_provider_credentials")
          .select("validation_error")
          .eq("organization_id", orgId)
          .eq("id", cred.id)
          .maybeSingle();

        const erroValidacao =
          (credAtualizada as { validation_error?: string | null } | null)?.validation_error ??
          cred.validation_error;

        if (erroValidacao) {
          const res = await dispararAlertaOperacionalParaEquipe(admin, {
            organizationId: orgId,
            severity: "critical",
            title: `Conexão ${nomeProv} exige reconexão`,
            body: `A renovação automática da credencial "${cred.label || nomeProv}" reportou falha (${erroValidacao.slice(0, 140)}). O sistema aciona automaticamente chaves de reserva ativas, mas recomendamos reconectar em IA › Credenciais.`,
            refKind: "ai_provider_credential",
            refId: cred.id,
            whatsappText: `⚠️ *Alerta de IA*: a conexão *${cred.label || nomeProv}* precisa ser reconectada em *IA › Credenciais*. Enquanto isso, o failover automático mantém o atendimento operando pelas chaves de reserva ativas.`,
          });
          if (res.inboxCreated || res.whatsappSentCount > 0) {
            alertasEmitidos += 1;
          }
          continue;
        }

        if (tokens?.expires_at && tokens.expires_at - agoraMs <= JANELA_AVISO_ANTECIPADO_MS) {
          const horasRestantes = Math.max(
            0,
            Math.round((tokens.expires_at - agoraMs) / (60 * 60_000)),
          );
          const jaVenceu = tokens.expires_at <= agoraMs;
          const res = await dispararAlertaOperacionalParaEquipe(admin, {
            organizationId: orgId,
            severity: jaVenceu ? "critical" : "warn",
            title: jaVenceu
              ? `Sessão ${nomeProv} expirada`
              : `Sessão ${nomeProv} vence em ${horasRestantes}h`,
            body: jaVenceu
              ? `O token da credencial "${cred.label || nomeProv}" expirou e não pôde ser renovado. Reconecte em IA › Credenciais.`
              : `O token da credencial "${cred.label || nomeProv}" vence em aproximadamente ${horasRestantes}h sem confirmação de novo ciclo. Verifique em IA › Credenciais para evitar interrupções.`,
            refKind: "ai_provider_credential",
            refId: cred.id,
            whatsappText: jaVenceu
              ? `🚨 *Alerta de IA*: a sessão *${cred.label || nomeProv}* expirou. Acesse *IA › Credenciais* para reconectar.`
              : `⏰ *Aviso Preventivo de IA*: a sessão *${cred.label || nomeProv}* vence em ~${horasRestantes}h. Confira em *IA › Credenciais*.`,
          });
          if (res.inboxCreated || res.whatsappSentCount > 0) {
            alertasEmitidos += 1;
          }
        }
      } catch (err) {
        logger.warn("[saude-proativa-ia] erro ao verificar credencial por assinatura", {
          organizationId: orgId,
          credentialId: cred.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      continue;
    }

    if (cred.validation_error && cred.validation_error.trim().length > 0) {
      const res = await dispararAlertaOperacionalParaEquipe(admin, {
        organizationId: orgId,
        severity: "warn",
        title: `Chave de IA com falha (${nomeProv})`,
        body: `A credencial "${cred.label || nomeProv}" registrou erro de validação: ${cred.validation_error.slice(0, 160)}. Revise em IA › Credenciais.`,
        refKind: "ai_provider_credential",
        refId: cred.id,
        whatsappText: `⚠️ *Aviso de IA*: a chave *${cred.label || nomeProv}* apresentou erro de validação. Revise em *IA › Credenciais*.`,
      });
      if (res.inboxCreated || res.whatsappSentCount > 0) {
        alertasEmitidos += 1;
      }
    }
  }

  return {
    organizationId: orgId,
    inspecionadas: credenciais.length,
    renovacoesTentadas,
    alertasEmitidos,
  };
}
