"use client";

import { useCallback, useMemo, useState } from "react";
import { useRouter } from "next/navigation";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import {
  PaletaDeDestinos,
  type ContextoBarraExecutivaDaPaleta,
} from "@/components/shell/PaletaDeDestinos";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/auth/AuthProvider";
import { useT } from "@/hooks/i18n/useT";
import { useVoiceCapture } from "@/hooks/useVoiceCapture";
import { apiClient } from "@/lib/api/client";
import { roleAtLeast } from "@/lib/auth/types";
import { NAV_GROUPS, searchable } from "@/lib/navigation/registry";
import {
  Check,
  CircleNotch,
  Microphone,
  PaperPlaneTilt,
  Sparkle,
  Trash,
} from "@/lib/ui/icons";

const UUID_RE =
  /[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/i;

function extrairUuidValido(valor: string | null | undefined): string | undefined {
  if (!valor) return undefined;
  const achado = valor.match(UUID_RE);
  return achado ? achado[0] : undefined;
}

function capturarContextoAtivoDaJanela(): {
  pathname?: string;
  lead_id?: string;
  contact_id?: string;
  conversation_id?: string;
  pipeline_id?: string;
} {
  if (typeof window === "undefined") return {};
  const pathname = window.location.pathname || undefined;
  const params = new URLSearchParams(window.location.search);

  const leadDaRota = pathname?.match(/\/leads\/([^/?#]+)/i)?.[1];
  const contatoDaRota = pathname?.match(/\/contacts\/([^/?#]+)/i)?.[1];
  const conversaDaRota = pathname?.match(/\/inbox\/([^/?#]+)/i)?.[1];

  const lead_id =
    extrairUuidValido(params.get("lead_id")) ??
    extrairUuidValido(params.get("leadId")) ??
    extrairUuidValido(params.get("lead")) ??
    extrairUuidValido(leadDaRota);

  const contact_id =
    extrairUuidValido(params.get("contact_id")) ??
    extrairUuidValido(params.get("contactId")) ??
    extrairUuidValido(params.get("contact")) ??
    extrairUuidValido(contatoDaRota);

  const conversation_id =
    extrairUuidValido(params.get("conversation_id")) ??
    extrairUuidValido(params.get("conversationId")) ??
    extrairUuidValido(params.get("conversation")) ??
    extrairUuidValido(conversaDaRota);

  const pipeline_id =
    extrairUuidValido(params.get("pipeline_id")) ??
    extrairUuidValido(params.get("pipelineId")) ??
    extrairUuidValido(params.get("pipeline"));

  return {
    ...(pathname ? { pathname } : {}),
    ...(lead_id ? { lead_id } : {}),
    ...(contact_id ? { contact_id } : {}),
    ...(conversation_id ? { conversation_id } : {}),
    ...(pipeline_id ? { pipeline_id } : {}),
  };
}

function formatarDuracaoCurta(segundos: number): string {
  return `${Math.floor(segundos / 60)}:${String(segundos % 60).padStart(2, "0")}`;
}

function extrairIdDaMissaoCriada(payload: unknown): string | undefined {
  if (!payload || typeof payload !== "object") return undefined;
  const obj = payload as Record<string, unknown>;
  if (obj.mission && typeof obj.mission === "object") {
    const m = obj.mission as Record<string, unknown>;
    if (typeof m.id === "string" && m.id.length > 0) return m.id;
  }
  if (typeof obj.id === "string" && obj.id.length > 0) return obj.id;
  return undefined;
}

function BarraExecutivaMaestro({
  busca,
  definirBusca,
  fecharPaleta,
  enviarOrdem,
  enviando,
}: ContextoBarraExecutivaDaPaleta & {
  enviarOrdem: (
    comando: string,
    modo: "text" | "audio",
    fechar: () => void,
  ) => Promise<void>;
  enviando: boolean;
}) {
  const t = useT();
  const router = useRouter();
  const [modoEntrada, setModoEntrada] = useState<"text" | "audio">("text");

  const voz = useVoiceCapture({
    onTranscribed: (texto) => {
      if (texto) {
        setModoEntrada("audio");
        definirBusca(texto);
      }
    },
  });

  const textoPronto = busca.trim();

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-accent-soft/25 px-4 py-2">
      <div className="flex min-w-0 items-center gap-2">
        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
          <Sparkle size={14} weight="fill" aria-hidden />
        </span>
        <div className="min-w-0 text-xs">
          <span className="font-semibold text-foreground">{t("Maestro")}</span>
          <span className="ml-1.5 text-muted-foreground">
            {voz.isRecording
              ? t("Ouvindo seu comando de voz...")
              : voz.isTranscribing
                ? t("Transcrevendo áudio...")
                : textoPronto
                  ? t("Ordem pronta para o Esquadrão executar")
                  : t("Digite uma ordem acima ou grave por voz")}
          </span>
        </div>
      </div>

      <div className="flex items-center gap-1.5">
        {voz.isRecording ? (
          <>
            <span className="flex items-center gap-1.5 px-2 text-xs font-medium text-destructive tabular-nums">
              <span className="h-2 w-2 animate-pulse rounded-full bg-destructive" aria-hidden />
              {formatarDuracaoCurta(voz.elapsedSeconds)}
            </span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-xs text-destructive"
              aria-label={t("Cancelar gravação")}
              onClick={() => voz.cancelRecording()}
            >
              <Trash size={14} aria-hidden />
            </Button>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              className="h-7 gap-1 px-2.5 text-xs"
              onClick={() => {
                void voz.stopRecording();
              }}
            >
              <Check size={14} weight="bold" aria-hidden />
              {t("Transcrever")}
            </Button>
          </>
        ) : (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 gap-1.5 px-2.5 text-xs"
            disabled={voz.isTranscribing || enviando}
            aria-label={t("Gravar comando por voz")}
            onClick={() => {
              void voz.startRecording();
            }}
          >
            {voz.isTranscribing ? (
              <CircleNotch size={14} className="animate-spin" aria-hidden />
            ) : (
              <Microphone size={14} weight="fill" aria-hidden />
            )}
            {t("Voz")}
          </Button>
        )}

        {textoPronto ? (
          <Button
            type="button"
            size="sm"
            className="h-7 gap-1.5 px-3 text-xs"
            disabled={enviando || voz.isRecording || voz.isTranscribing}
            onClick={() => {
              void enviarOrdem(textoPronto, modoEntrada, fecharPaleta);
            }}
          >
            {enviando ? (
              <CircleNotch size={14} className="animate-spin" aria-hidden />
            ) : (
              <PaperPlaneTilt size={14} weight="fill" aria-hidden />
            )}
            {t("Executar com Maestro")}
          </Button>
        ) : (
          !voz.isRecording && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 px-2.5 text-xs text-muted-foreground hover:text-foreground"
              onClick={() => {
                fecharPaleta();
                router.push("/app/ai/maestro");
              }}
            >
              {t("Abrir Console")}
            </Button>
          )
        )}
      </div>
    </div>
  );
}

/**
 * Paleta de navegação e comando multimodal (⌘K) do APP DO TENANT.
 *
 * Mantém `PaletaDeDestinos` livre de `AuthProvider` para que `/admin` continue
 * compartilhando o mesmo miolo sem acoplamento.
 */
export function CommandPalette({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useT();
  const router = useRouter();
  const { user, activeOrg } = useAuth();
  const [enviandoOrdem, setEnviandoOrdem] = useState(false);

  const visiveis = useMemo(
    () =>
      searchable(
        user.is_platform_admin && !user.support,
        activeOrg?.role ?? null,
        activeOrg?.interface_settings,
        activeOrg?.modulos_ligados ?? [],
        activeOrg?.capacidades_ligadas ?? [],
      ),
    [
      user.is_platform_admin,
      user.support,
      activeOrg?.role,
      activeOrg?.interface_settings,
      activeOrg?.modulos_ligados,
      activeOrg?.capacidades_ligadas,
    ],
  );

  const podeUsarMaestro =
    (user.is_platform_admin && !user.support) || roleAtLeast(activeOrg?.role, "agent");

  const enviarOrdemAoMaestro = useCallback(
    async (comandoBruto: string, modo: "text" | "audio", fechar: () => void) => {
      const comando = comandoBruto.trim();
      if (!comando || enviandoOrdem) return;

      setEnviandoOrdem(true);
      try {
        const active_context = capturarContextoAtivoDaJanela();
        const res = await apiClient.post<{ data: unknown }>(
          "/api/v1/ai/maestro/missions",
          {
            raw_text: comando,
            text: comando,
            input_mode: modo,
            reply_with_voice: false,
            active_context,
            run_sync: false,
          },
        );

        const missionId = extrairIdDaMissaoCriada(res.data);
        fechar();
        if (missionId) {
          router.push(`/app/ai/maestro?mission=${encodeURIComponent(missionId)}`);
        } else {
          router.push(`/app/ai/maestro?prompt=${encodeURIComponent(comando)}`);
        }
      } catch (err) {
        showApiError(err);
      } finally {
        setEnviandoOrdem(false);
      }
    },
    [enviandoOrdem, router],
  );

  return (
    <PaletaDeDestinos
      open={open}
      onOpenChange={onOpenChange}
      destinos={visiveis}
      grupos={NAV_GROUPS}
      titulo={t("Buscar telas")}
      rotuloLista={t("Telas")}
      placeholder={t(
        "Buscar por nome, objetivo ou função (ex: leads, agenda, prompt, whatsapp)...",
      )}
      onAskMaestro={
        podeUsarMaestro
          ? (comando, { fecharPaleta }) =>
              enviarOrdemAoMaestro(comando, "text", fecharPaleta)
          : undefined
      }
      renderBarraExecutiva={
        podeUsarMaestro
          ? (ctx) => (
              <BarraExecutivaMaestro
                {...ctx}
                enviarOrdem={enviarOrdemAoMaestro}
                enviando={enviandoOrdem}
              />
            )
          : undefined
      }
    />
  );
}
