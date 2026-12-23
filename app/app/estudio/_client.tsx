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
import { useT } from "@/hooks/i18n/useT";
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
  contact?: {
    name?: string | null;
    phone?: string | null;
  } | null;
  group_name?: string | null;
  is_group?: boolean;
  last_message_preview?: string | null;
}

function formatarTamanhoMb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  return ` (${(bytes / (1024 * 1024)).toFixed(1)} MB)`;
}

function rotuloDaConversa(conversa: ConversaResumo): string {
  if (conversa.is_group && conversa.group_name?.trim()) {
    return conversa.group_name.trim();
  }
  const nome = conversa.contact?.name?.trim() ?? "";
  const fone = conversa.contact?.phone?.trim() ?? "";
  if (nome && fone) return `${nome} · ${fone}`;
  if (nome) return nome;
  if (fone) return fone;
  return conversa.id.slice(0, 8);
}

export function EstudioClient() {
  const t = useT();
  const emEspanhol = useIdioma() === "es";
  const rotuloFilaAprovacao = emEspanhol
    ? "Cola de Aprobación (Drive)"
    : "Fila de Aprovação (Drive)";

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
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
  const [enviandoWhatsapp, setEnviandoWhatsapp] = useState(false);
  const [erroEnvio, setErroEnvio] = useState<string | null>(null);
  const [sucessoEnvio, setSucessoEnvio] = useState(false);

  const consultarStatus = useCallback(async () => {
    setCarregandoStatus(true);
    setErroMotor(null);
    try {
      const resp = await fetch("/api/v1/estudio/status", {
        method: "GET",
        cache: "no-store",
      });
      const json = (await resp.json().catch(() => null)) as {
        data?: StatusDoEstudioPayload;
        error?: { message?: string };
      } | null;

      if (!resp.ok || !json?.data) {
        setOnline(false);
        setErroMotor(json?.error?.message ?? null);
        return;
      }

      setOnline(Boolean(json.data.service.online));
      setBasePath(json.data.ui_base_path || "/api/v1/estudio/ui");
      setExportacoes(json.data.exports ?? []);
    } catch {
      setOnline(false);
    } finally {
      setCarregandoStatus(false);
    }
  }, []);

  const carregarConversasAbertas = useCallback(async () => {
    setCarregandoConversas(true);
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
      const lista = Array.isArray(json?.data) ? json.data : [];
      setConversas(lista);
      setConversaSelecionadaId((atual) => atual || lista[0]?.id || "");
    } catch {
      setConversas([]);
    } finally {
      setCarregandoConversas(false);
    }
  }, []);

  useEffect(() => {
    void consultarStatus();
  }, [consultarStatus]);

  const abrirModalWhatsapp = useCallback(
    (preferido?: { assetId: string; assetName?: string }) => {
      setErroEnvio(null);
      setSucessoEnvio(false);
      if (preferido?.assetId) {
        setAssetSelecionadoId(preferido.assetId);
        setAssetAvulsoNome(preferido.assetName ?? "");
      }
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
    if (!assetEfetivoId || !conversaEfetivaId) return;
    setEnviandoWhatsapp(true);
    setErroEnvio(null);
    setSucessoEnvio(false);

    try {
      const resp = await fetch("/api/v1/estudio/enviar-whatsapp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          conversation_id: conversaEfetivaId,
          asset_id: assetEfetivoId,
          ...(legenda.trim() ? { caption: legenda.trim() } : {}),
        }),
      });
      const json = (await resp.json().catch(() => null)) as {
        error?: { message?: string };
      } | null;

      if (!resp.ok) {
        setErroEnvio(
          json?.error?.message ??
            t("Não foi possível enviar o vídeo na conversa."),
        );
        return;
      }

      setSucessoEnvio(true);
      setLegenda("");
    } catch {
      setErroEnvio(t("Não foi possível enviar o vídeo na conversa."));
    } finally {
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
      rotuloDaConversa(conv).toLowerCase().includes(termo),
    );
  }, [buscaConversa, conversas]);

  const conversaEfetivaId =
    conversasFiltradas.length === 0
      ? ""
      : conversasFiltradas.some((conv) => conv.id === conversaSelecionadaId)
        ? conversaSelecionadaId
        : (conversasFiltradas[0]?.id ?? "");

  const videoSelecionado =
    opcoesDeVideo.find((item) => item.id === assetEfetivoId) ?? null;
  const excedeLimiteWhatsapp = Boolean(
    videoSelecionado && videoSelecionado.bytes > LIMITE_WHATSAPP_BYTES,
  );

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
            onClick={() => abrirModalWhatsapp()}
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

      <Dialog open={modalAberto} onOpenChange={setModalAberto}>
        <DialogContent className="sm:max-w-lg">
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
              {opcoesDeVideo.length === 0 ? (
                <p className="rounded-md border border-dashed p-3 text-xs text-muted-foreground">
                  {t(
                    "Nenhum MP4 exportado ainda nesta empresa. Finalize uma edição na Fila ou no Editor para liberar o envio.",
                  )}
                </p>
              ) : (
                <Select
                  value={assetEfetivoId}
                  onValueChange={setAssetSelecionadoId}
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
                value={buscaConversa}
                onChange={(e) => setBuscaConversa(e.target.value)}
                placeholder={t("Filtrar conversa por nome ou telefone...")}
              />
              {carregandoConversas ? (
                <p className="text-xs text-muted-foreground">
                  {t("Carregando conversas abertas...")}
                </p>
              ) : conversasFiltradas.length === 0 ? (
                <p className="rounded-md border border-dashed p-3 text-xs text-muted-foreground">
                  {t("Nenhuma conversa aberta encontrada.")}
                </p>
              ) : (
                <Select
                  value={conversaEfetivaId}
                  onValueChange={setConversaSelecionadaId}
                >
                  <SelectTrigger aria-label={t("Conversa de destino")}>
                    <SelectValue placeholder={t("Selecione uma conversa")} />
                  </SelectTrigger>
                  <SelectContent>
                    {conversasFiltradas.map((conv) => (
                      <SelectItem key={conv.id} value={conv.id}>
                        {rotuloDaConversa(conv)}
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

            {sucessoEnvio ? (
              <p className="text-xs font-medium text-success-fg" role="status">
                {t("Vídeo enviado na conversa com sucesso!")}
              </p>
            ) : null}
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
              disabled={
                enviandoWhatsapp ||
                excedeLimiteWhatsapp ||
                !assetEfetivoId ||
                !conversaEfetivaId ||
                conversasFiltradas.length === 0 ||
                opcoesDeVideo.length === 0
              }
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

