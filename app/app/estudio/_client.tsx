"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  Brain,
  CalendarDays,
  CheckCircle2,
  Clapperboard,
  Film,
  LayoutDashboard,
  ListVideo,
  Loader2,
  Play,
  RefreshCw,
  Send,
  Settings2,
  Sparkles,
  TrendingUp,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { AvisoDaIntencao, resultadoDaRecusaHttp, useIntencaoDeCriacao } from "@/app/app/_components/useIntencaoDeCriacao";
import { HEADER_ORG_DA_ABA } from "@/lib/auth/org-da-aba";
import { useT } from "@/hooks/i18n/useT";
import { rotuloParaAEquipe } from "@/lib/contacts/rotulo-do-contato";
import { useIdioma } from "@/lib/i18n/IdiomaProvider";

type RotaDoEstudio =
  | "/overview"
  | "/conteudos"
  | "/fila"
  | "/cerebro"
  | "/projects"
  | "/agenda"
  | "/insights"
  | "/configuracoes";

interface ExportacaoResumo {
  id: string;
  name: string;
  bytes: number;
  created_at: string;
}

const LIMITE_WHATSAPP_BYTES = 50 * 1024 * 1024;

function mapearPathnameParaRotaEstudio(pathname: string): RotaDoEstudio | null {
  const limpo = pathname.replace(/^\/api\/v1\/estudio\/ui/, "") || "/overview";
  if (limpo === "/" || limpo.startsWith("/overview")) return "/overview";
  if (limpo.startsWith("/conteudos")) return "/conteudos";
  if (limpo.startsWith("/fila")) return "/fila";
  if (limpo.startsWith("/cerebro")) return "/cerebro";
  if (limpo.startsWith("/projects") || limpo.startsWith("/editor")) return "/projects";
  if (limpo.startsWith("/agenda")) return "/agenda";
  if (limpo.startsWith("/insights")) return "/insights";
  if (limpo.startsWith("/configuracoes")) return "/configuracoes";
  return null;
}

interface StatusDoEstudioPayload {
  service: {
    online: boolean;
    mode: "external" | "local_managed" | "offline";
    detail?: string;
  };
  ui_base_path: string;
  exports: ExportacaoResumo[];
}

interface ConversaResumo {
  id: string;
  channel: string;
  contacts?: Parameters<typeof rotuloParaAEquipe>[0];
  metadata?: { group_name?: unknown; subject?: unknown } | null;
  is_group?: boolean;
}

function formatarTamanhoMb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  return ` (${(bytes / (1024 * 1024)).toFixed(1)} MB)`;
}

function rotuloDaConversa(conversa: ConversaResumo, t: (texto: string) => string): string {
  if (conversa.is_group) {
    for (const nome of [conversa.metadata?.group_name, conversa.metadata?.subject]) {
      if (typeof nome === "string" && nome.trim()) return nome.trim();
    }
  }
  const nome = rotuloParaAEquipe(conversa.contacts, t);
  const fone = conversa.contacts?.phone_number?.trim();
  return fone && nome !== fone ? `${nome} · ${fone}` : nome;
}

export function EstudioClient() {
  const t = useT();
  const emEspanhol = useIdioma() === "es";
  const rotuloFilaAprovacao = emEspanhol
    ? "Cola de Aprobación (Drive)"
    : "Fila de Aprovação (Drive)";

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const atalhoWhatsapp = useRef<HTMLButtonElement | null>(null);
  const [rotaAtiva, setRotaAtiva] = useState<RotaDoEstudio>("/overview");
  const [rotaInicialIframe, setRotaInicialIframe] =
    useState<RotaDoEstudio>("/overview");
  const [reloadTick, setReloadTick] = useState(0);
  const [carregandoStatus, setCarregandoStatus] = useState(true);
  const [iniciandoMotor, setIniciandoMotor] = useState(false);
  const [online, setOnline] = useState(false);
  const [basePath, setBasePath] = useState("/api/v1/estudio/ui");
  const [exportacoes, setExportacoes] = useState<ExportacaoResumo[]>([]);
  const [erroMotor, setErroMotor] = useState<string | null>(null);

  const [modalAberto, setModalAberto] = useState(false);
  const [assetSelecionadoId, setAssetSelecionadoId] = useState("");
  const [assetAvulsoNome, setAssetAvulsoNome] = useState("");
  const [conversaSelecionadaId, setConversaSelecionadaId] = useState("");
  const [buscaConversa, setBuscaConversa] = useState("");
  const [legenda, setLegenda] = useState("");
  const [conversas, setConversas] = useState<ConversaResumo[]>([]);
  const [carregandoConversas, setCarregandoConversas] = useState(false);
  const [erroConversas, setErroConversas] = useState(false);
  const consultaConversas = useRef(0);
  const consultaStatus = useRef(0);
  const envioEmCurso = useRef(false);
  const [enviandoWhatsapp, setEnviandoWhatsapp] = useState(false);
  const [erroEnvio, setErroEnvio] = useState<string | null>(null);
  const [recibo, setRecibo] = useState<"enviado" | "fila" | "incerto" | null>(null);
  const formularioBloqueado = enviandoWhatsapp || recibo !== null;

  const lerStatus = useCallback(() => {
    const consulta = ++consultaStatus.current;
    return fetch("/api/v1/estudio/status", { method: "GET", cache: "no-store" })
      .then(async (resp) => {
        const json = (await resp.json().catch(() => null)) as {
          data?: StatusDoEstudioPayload;
          error?: { message?: string };
        } | null;

        if (consulta !== consultaStatus.current) return;
        if (!resp.ok || !json?.data) {
          setOnline(false);
          setErroMotor(json?.error?.message ?? null);
          return;
        }

        setOnline(Boolean(json.data.service.online));
        setBasePath(json.data.ui_base_path || "/api/v1/estudio/ui");
        setExportacoes(json.data.exports ?? []);
      })
      .catch(() => {
        if (consulta === consultaStatus.current) setOnline(false);
      })
      .finally(() => {
        if (consulta === consultaStatus.current) setCarregandoStatus(false);
      });
  }, []);

  const consultarStatus = useCallback(() => {
    setCarregandoStatus(true);
    setErroMotor(null);
    return lerStatus();
  }, [lerStatus]);

  const carregarConversasAbertas = useCallback(async () => {
    const consulta = ++consultaConversas.current;
    setCarregandoConversas(true);
    setConversas([]);
    setErroConversas(false);
    try {
      const resp = await fetch(
        "/api/v1/conversations?exclude_finished=true&limit=40",
        {
          method: "GET",
          cache: "no-store",
        },
      );
      const json = (await resp.json().catch(() => null)) as {
        data?: ConversaResumo[];
      } | null;
      if (consulta !== consultaConversas.current) return;
      if (!resp.ok || !Array.isArray(json?.data) ||
          json.data.some((item) => !item?.id || typeof item.channel !== "string")) {
        setErroConversas(true);
        return;
      }
      const lista = json.data.filter((item) => item.channel === "whatsapp");
      setConversas(lista);
    } catch {
      if (consulta === consultaConversas.current) setErroConversas(true);
    } finally {
      if (consulta === consultaConversas.current) setCarregandoConversas(false);
    }
  }, []);

  useEffect(() => {
    void lerStatus();
  }, [lerStatus]);

  const abrirModalWhatsapp = useCallback(
    (preferido?: { assetId: string; assetName?: string }) => {
      if (envioEmCurso.current) return;
      setErroEnvio(null);
      setRecibo(null);
      setConversaSelecionadaId("");
      setBuscaConversa("");
      setAssetSelecionadoId(preferido?.assetId ?? "");
      setAssetAvulsoNome(preferido?.assetName ?? "");
      setModalAberto(true);
      void consultarStatus();
      void carregarConversasAbertas();
    },
    [carregarConversasAbertas, consultarStatus],
  );

  useEffect(() => {
    function aoReceberMensagem(event: MessageEvent) {
      if (event.origin !== window.location.origin) return;
      const payload = event.data as {
        type?: unknown;
        assetId?: unknown;
        assetName?: unknown;
        pathname?: unknown;
      } | null;
      if (!payload) return;

      if (payload.type === "estudio:route-change") {
        if (typeof payload.pathname === "string" && payload.pathname.trim()) {
          const mapeada = mapearPathnameParaRotaEstudio(payload.pathname.trim());
          if (mapeada) setRotaAtiva(mapeada);
        }
        return;
      }

      if (payload.type !== "estudio:send-whatsapp") return;
      if (typeof payload.assetId !== "string" || !payload.assetId.trim()) return;

      abrirModalWhatsapp({
        assetId: payload.assetId.trim(),
        assetName:
          typeof payload.assetName === "string" ? payload.assetName.trim() : "",
      });
    }

    window.addEventListener("message", aoReceberMensagem);
    return () => window.removeEventListener("message", aoReceberMensagem);
  }, [abrirModalWhatsapp]);

  const navegarParaRota = useCallback(
    (destino: RotaDoEstudio) => {
      setRotaAtiva(destino);
      if (online && iframeRef.current?.contentWindow) {
        iframeRef.current.contentWindow.postMessage(
          { type: "estudio:navigate", href: destino },
          window.location.origin,
        );
      } else {
        setRotaInicialIframe(destino);
      }
    },
    [online],
  );

  const assetEfetivoId = assetSelecionadoId || exportacoes[0]?.id || "";

  async function iniciarEstudioAgora() {
    setIniciandoMotor(true);
    setErroMotor(null);
    try {
      const resp = await fetch("/api/v1/estudio/status", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "ensure_started" }),
      });
      const json = (await resp.json().catch(() => null)) as {
        data?: { online?: boolean };
        error?: { message?: string };
      } | null;

      if (!resp.ok || !json?.data?.online) {
        setOnline(false);
        setErroMotor(json?.error?.message ?? null);
        return;
      }

      setOnline(true);
      setRotaInicialIframe(rotaAtiva);
      setReloadTick((v) => v + 1);
      await consultarStatus();
    } catch {
      setOnline(false);
    } finally {
      setIniciandoMotor(false);
    }
  }

  async function dispararVideoNoWhatsapp() {
    if (!podeEnviar || envioEmCurso.current) return;
    const envio = intencao.iniciar();
    if (!envio) return;
    envioEmCurso.current = true;
    setEnviandoWhatsapp(true);
    setErroEnvio(null);

    function guardarPendencia(estado: "fila" | "incerto" | "conflito") {
      envio?.concluir(estado === "incerto" ? "incerta" : estado);
      setRecibo(estado === "conflito" ? "incerto" : estado);
    }

    try {
      const resp = await fetch("/api/v1/estudio/enviar-whatsapp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Idempotency-Key": envio.id,
          ...(intencao.orgId ? { [HEADER_ORG_DA_ABA]: intencao.orgId } : {}),
        },
        body: JSON.stringify({
          conversation_id: conversaEfetivaId,
          asset_id: assetEfetivoId,
          ...(legenda.trim() ? { caption: legenda.trim() } : {}),
        }),
      });
      const json = (await resp.json().catch(() => null)) as {
        data?: { id?: string; conversation_id?: string; status?: string };
        error?: { message?: string; code?: string };
      } | null;

      if (!resp.ok) {
        const resultado = resultadoDaRecusaHttp(resp.status, json?.error?.code);
        if (resultado !== "recusa") {
          guardarPendencia(resultado === "conflito" ? "conflito" : "incerto");
          return;
        }
        if (envio.concluir("recusa") === "incerta") setRecibo("incerto");
        setErroEnvio(
          typeof json?.error?.message === "string" && json.error.message.trim()
            ? t(json.error.message)
            : t("Não foi possível enviar o vídeo na conversa."),
        );
        return;
      }

      // O endpoint retorna também as mensagens gravadas em fila ou com falha.
      // Sem recibo da conversa correta, repetir pode duplicar o envio.
      const mensagem = json?.data;
      if (!mensagem?.id?.trim() || mensagem.conversation_id !== conversaEfetivaId) {
        guardarPendencia("incerto");
        return;
      }
      if (mensagem.status === "failed") {
        envio.concluir("liberar");
        setErroEnvio(t("Não foi possível enviar o vídeo na conversa."));
        return;
      }
      if (mensagem.status === "queued") {
        guardarPendencia("fila");
      } else if (["sent", "delivered", "read"].includes(mensagem.status ?? "")) {
        envio.concluir("liberar");
        setRecibo("enviado");
      } else {
        guardarPendencia("incerto");
        return;
      }
      setLegenda("");
    } catch {
      guardarPendencia("incerto");
    } finally {
      envioEmCurso.current = false;
      setEnviandoWhatsapp(false);
    }
  }

  const opcoesDeVideo = useMemo(() => {
    if (!assetEfetivoId) return exportacoes;
    const jaNaLista = exportacoes.some((item) => item.id === assetEfetivoId);
    if (jaNaLista) return exportacoes;
    return [
      {
        id: assetEfetivoId,
        name: assetAvulsoNome || "video-exportado.mp4",
        bytes: 0,
        created_at: new Date().toISOString(),
      },
      ...exportacoes,
    ];
  }, [assetAvulsoNome, assetEfetivoId, exportacoes]);

  const conversasFiltradas = useMemo(() => {
    const termo = buscaConversa.trim().toLowerCase();
    if (!termo) return conversas;
    return conversas.filter((conv) =>
      rotuloDaConversa(conv, t).toLowerCase().includes(termo),
    );
  }, [buscaConversa, conversas, t]);

  // Um filtro ou uma atualização não pode trocar o destinatário sem uma escolha.
  const conversaEfetivaId = conversasFiltradas.some((conv) => conv.id === conversaSelecionadaId)
    ? conversaSelecionadaId
    : "";

  const videoSelecionado =
    opcoesDeVideo.find((item) => item.id === assetEfetivoId) ?? null;
  const excedeLimiteWhatsapp = Boolean(
    videoSelecionado && videoSelecionado.bytes > LIMITE_WHATSAPP_BYTES,
  );
  const parDeEnvio = JSON.stringify([assetEfetivoId, conversaEfetivaId]);
  const intencao = useIntencaoDeCriacao("video", conversaEfetivaId && assetEfetivoId ? parDeEnvio : "");
  const reciboVisivel = recibo ?? (intencao.conferir ? (intencao.fila ? "fila" : "incerto") : null);
  const podeEnviar = !intencao.bloqueado && !formularioBloqueado && !reciboVisivel && online && !carregandoStatus &&
    !carregandoConversas && !erroConversas && !excedeLimiteWhatsapp &&
    Boolean(videoSelecionado && conversaEfetivaId);

  const iframeSrc = `${basePath}${rotaInicialIframe}`;

  function classeAba(rota: RotaDoEstudio): string {
    const ativa = rotaAtiva === rota;
    return ativa
      ? "inline-flex shrink-0 items-center gap-1.5 rounded-md bg-primary px-2.5 py-1.5 text-xs font-medium text-primary-foreground shadow-xs transition-[background-color,color,transform] duration-150 ease-out active:scale-[0.98] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
      : "inline-flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium text-muted-foreground transition-[background-color,color,transform] duration-150 ease-out hover:bg-surface-elevated hover:text-foreground active:scale-[0.98] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring";
  }

  return (
    <div className="flex h-[calc(100dvh-8.5rem)] min-h-[540px] flex-col overflow-hidden rounded-xl border border-border bg-surface shadow-xs sm:h-[calc(100dvh-7.5rem)] sm:min-h-[640px]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface-elevated/50 px-3 py-2">
        <nav
          aria-label={t("Áreas do Estúdio de Conteúdo")}
          className="flex min-w-0 items-center gap-1 overflow-x-auto pb-0.5 sm:pb-0"
        >
          <button
            type="button"
            aria-current={rotaAtiva === "/overview" ? "page" : undefined}
            onClick={() => navegarParaRota("/overview")}
            className={classeAba("/overview")}
          >
            <LayoutDashboard className="size-3.5" aria-hidden="true" />
            {t("Visão geral")}
          </button>
          <button
            type="button"
            aria-current={rotaAtiva === "/conteudos" ? "page" : undefined}
            onClick={() => navegarParaRota("/conteudos")}
            className={classeAba("/conteudos")}
          >
            <Film className="size-3.5" aria-hidden="true" />
            {t("Conteúdos")}
          </button>
          <button
            type="button"
            aria-current={rotaAtiva === "/fila" ? "page" : undefined}
            onClick={() => navegarParaRota("/fila")}
            className={classeAba("/fila")}
          >
            <ListVideo className="size-3.5" aria-hidden="true" />
            {t("Fila")}
          </button>
          <button
            type="button"
            aria-current={rotaAtiva === "/cerebro" ? "page" : undefined}
            onClick={() => navegarParaRota("/cerebro")}
            className={classeAba("/cerebro")}
          >
            <Brain className="size-3.5" aria-hidden="true" />
            {t("Cérebro")}
          </button>
          <button
            type="button"
            aria-current={rotaAtiva === "/projects" ? "page" : undefined}
            onClick={() => navegarParaRota("/projects")}
            className={classeAba("/projects")}
          >
            <Clapperboard className="size-3.5" aria-hidden="true" />
            {t("Editor")}
          </button>
          <button
            type="button"
            aria-current={rotaAtiva === "/agenda" ? "page" : undefined}
            onClick={() => navegarParaRota("/agenda")}
            className={classeAba("/agenda")}
          >
            <CalendarDays className="size-3.5" aria-hidden="true" />
            {t("Agenda")}
          </button>
          <button
            type="button"
            aria-current={rotaAtiva === "/insights" ? "page" : undefined}
            onClick={() => navegarParaRota("/insights")}
            className={classeAba("/insights")}
          >
            <TrendingUp className="size-3.5" aria-hidden="true" />
            {t("Insights")}
          </button>
          <button
            type="button"
            aria-current={rotaAtiva === "/configuracoes" ? "page" : undefined}
            onClick={() => navegarParaRota("/configuracoes")}
            className={classeAba("/configuracoes")}
          >
            <Settings2 className="size-3.5" aria-hidden="true" />
            {t("Configurações")}
          </button>
        </nav>

        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={online ? "secondary" : "outline"} className="gap-1.5">
            <span
              aria-hidden="true"
              className={`size-2 rounded-full ${
                online
                  ? "bg-success"
                  : carregandoStatus
                    ? "bg-warning"
                    : "bg-muted-foreground"
              }`}
            />
            {carregandoStatus
              ? t("Verificando...")
              : online
                ? t("Estúdio online")
                : t("Estúdio parado")}
          </Badge>

          <Button asChild size="sm" variant="outline">
            <Link href="/app/aprovacao-videos">
              <CheckCircle2 className="mr-1.5 size-3.5" aria-hidden="true" />
              {rotuloFilaAprovacao}
            </Link>
          </Button>

          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={(evento) => {
              atalhoWhatsapp.current = evento.currentTarget;
              abrirModalWhatsapp();
            }}
          >
            <Send className="mr-1.5 size-3.5" aria-hidden="true" />
            {t("Enviar no WhatsApp")}
          </Button>

          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="size-8"
            aria-label={t("Recarregar Estúdio")}
            title={t("Recarregar Estúdio")}
            onClick={() => {
              setRotaInicialIframe(rotaAtiva);
              setReloadTick((v) => v + 1);
              void consultarStatus();
            }}
          >
            <RefreshCw className="size-3.5" aria-hidden="true" />
          </Button>
        </div>
      </div>

      <div className="relative flex-1 bg-background">
        {carregandoStatus && !online ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
            <Loader2 className="size-7 animate-spin text-muted-foreground" />
            <p className="text-sm text-muted-foreground">
              {t("Carregando o Estúdio de Conteúdo...")}
            </p>
          </div>
        ) : !online ? (
          <div className="mx-auto flex h-full max-w-md flex-col items-center justify-center gap-4 p-6 text-center">
            <div className="flex size-12 items-center justify-center rounded-full bg-primary/10 text-primary">
              <Sparkles className="size-6" />
            </div>
            <div className="space-y-1.5">
              <h2 className="text-base font-semibold">
                {t("O motor do Estúdio está desligado neste momento")}
              </h2>
              <p className="text-sm text-muted-foreground">
                {t(
                  "Inicie o serviço para abrir a linha do tempo, enviar vídeos com Claude/OpenAI ou rodar edições em segundo plano com Hermes + Picsart.",
                )}
              </p>
              {erroMotor ? (
                <p className="pt-1 text-xs text-destructive">{erroMotor}</p>
              ) : null}
            </div>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                onClick={() => void iniciarEstudioAgora()}
                disabled={iniciandoMotor}
              >
                {iniciandoMotor ? (
                  <Loader2 className="mr-2 size-4 animate-spin" />
                ) : (
                  <Play className="mr-2 size-4" />
                )}
                {iniciandoMotor ? t("Iniciando...") : t("Iniciar Estúdio")}
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => void consultarStatus()}
                disabled={iniciandoMotor}
              >
                {t("Verificar novamente")}
              </Button>
            </div>
          </div>
        ) : (
          <iframe
            ref={iframeRef}
            key={reloadTick}
            src={iframeSrc}
            title={t("Estúdio de Conteúdo")}
            className="h-full w-full border-0"
            allow="autoplay; clipboard-read; clipboard-write; fullscreen"
          />
        )}
      </div>

      <Dialog open={modalAberto} onOpenChange={(aberto) => {
        if (!envioEmCurso.current) setModalAberto(aberto);
      }}>
        <DialogContent
          className="sm:max-w-lg"
          onCloseAutoFocus={(evento) => {
            const atalho = atalhoWhatsapp.current;
            atalhoWhatsapp.current = null;
            if (!atalho?.isConnected) return;
            const ativo = document.activeElement;
            if (ativo !== document.body && !(evento.target instanceof HTMLElement && evento.target.contains(ativo))) return;
            evento.preventDefault();
            atalho.focus();
          }}
        >
          <DialogHeader>
            <DialogTitle>{t("Enviar vídeo no WhatsApp")}</DialogTitle>
            <DialogDescription>
              {t(
                "Escolha um MP4 exportado no Estúdio desta empresa e envie direto para uma conversa aberta.",
              )}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2">
            <div className="space-y-1.5">
              <Label htmlFor="estudio-video-select">{t("Vídeo pronto")}</Label>
              {carregandoStatus ? (
                <p className="text-xs text-muted-foreground">{t("Verificando...")}</p>
              ) : !online ? (
                <div role="alert" className="flex items-center gap-2 text-xs text-destructive">
                  {erroMotor || t("Estúdio parado")}
                  <Button size="sm" type="button" variant="outline" onClick={() => void consultarStatus()}>
                    {t("Recarregar Estúdio")}
                  </Button>
                </div>
              ) : opcoesDeVideo.length === 0 ? (
                <p className="rounded-md border border-dashed p-3 text-xs text-muted-foreground">
                  {t(
                    "Nenhum MP4 exportado ainda nesta empresa. Finalize uma edição na Fila ou no Editor para liberar o envio.",
                  )}
                </p>
              ) : (
                <Select
                  value={assetEfetivoId}
                  disabled={formularioBloqueado}
                  onValueChange={(id) => {
                    setAssetSelecionadoId(id);
                    setErroEnvio(null);
                  }}
                >
                  <SelectTrigger
                    id="estudio-video-select"
                    aria-label={t("Vídeo pronto")}
                  >
                    <SelectValue placeholder={t("Selecione um vídeo")} />
                  </SelectTrigger>
                  <SelectContent>
                    {opcoesDeVideo.map((video) => (
                      <SelectItem key={video.id} value={video.id}>
                        {`${video.name}${formatarTamanhoMb(video.bytes)}`}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="estudio-conversa-busca">
                {t("Conversa de destino")}
              </Label>
              <Input
                id="estudio-conversa-busca"
                disabled={formularioBloqueado}
                value={buscaConversa}
                onChange={(e) => setBuscaConversa(e.target.value)}
                placeholder={t("Filtrar conversa por nome ou telefone...")}
              />
              {carregandoConversas ? (
                <p className="text-xs text-muted-foreground">
                  {t("Carregando conversas abertas...")}
                </p>
              ) : erroConversas ? (
                <div role="alert" className="flex items-center gap-2 text-xs text-destructive">
                  {t("Não foi possível carregar as conversas.")}
                  <Button size="sm" type="button" variant="outline" onClick={() => void carregarConversasAbertas()}>
                    {t("Tentar novamente")}
                  </Button>
                </div>
              ) : conversasFiltradas.length === 0 ? (
                <p className="rounded-md border border-dashed p-3 text-xs text-muted-foreground">
                  {t("Nenhuma conversa aberta encontrada.")}
                </p>
              ) : (
                <Select
                  value={conversaEfetivaId}
                  disabled={formularioBloqueado}
                  onValueChange={(id) => {
                    setConversaSelecionadaId(id);
                    setErroEnvio(null);
                  }}
                >
                  <SelectTrigger aria-label={t("Conversa de destino")}>
                    <SelectValue placeholder={t("Selecione uma conversa")} />
                  </SelectTrigger>
                  <SelectContent>
                    {conversasFiltradas.map((conv) => (
                      <SelectItem key={conv.id} value={conv.id}>
                        {rotuloDaConversa(conv, t)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="estudio-legenda">{t("Legenda (opcional)")}</Label>
              <Textarea
                id="estudio-legenda"
                disabled={formularioBloqueado}
                rows={3}
                maxLength={1024}
                value={legenda}
                onChange={(e) => setLegenda(e.target.value)}
                placeholder={t(
                  "Legenda opcional para acompanhar o vídeo...",
                )}
              />
            </div>

            {excedeLimiteWhatsapp ? (
              <p className="text-xs text-destructive" role="alert">
                {t(
                  "Este vídeo ultrapassa o limite de 50 MB suportado pelo WhatsApp. Exporte uma versão mais curta ou compacta antes de enviar.",
                )}
              </p>
            ) : null}

            {erroEnvio ? (
              <p className="text-xs text-destructive" role="alert">
                {erroEnvio}
              </p>
            ) : null}

            {reciboVisivel === "incerto" ? (
              <p className="text-xs text-destructive" role="alert">
                {t("Não foi possível confirmar o envio. Confira a conversa antes de reenviar.")}
              </p>
            ) : reciboVisivel === "fila" ? (
              <p className="text-xs font-medium text-muted-foreground" role="status">
                {t("A mensagem está na fila e sai assim que o canal aceitar.")}
              </p>
            ) : reciboVisivel === "enviado" ? (
              <p className="text-xs font-medium text-success-fg" role="status">
                {t("Vídeo enviado na conversa com sucesso!")}
              </p>
            ) : null}
            {intencao.conferir ? (
              <Button type="button" variant="outline" onClick={() => {
                setRecibo(null);
                intencao.confirmar();
              }}>
                {t("Conferi a conversa")}
              </Button>
            ) : null}
            <AvisoDaIntencao controle={intencao} />
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setModalAberto(false)}
              disabled={enviandoWhatsapp}
            >
              {t("Fechar")}
            </Button>
            <Button
              type="button"
              onClick={() => void dispararVideoNoWhatsapp()}
              disabled={!podeEnviar}
            >
              {enviandoWhatsapp ? (
                <Loader2 className="mr-2 size-4 animate-spin" />
              ) : (
                <Send className="mr-2 size-4" />
              )}
              {enviandoWhatsapp ? t("Enviando...") : t("Enviar vídeo")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

