"use client";
/**
 * Conexões › Grupos: quais grupos deste número aparecem na inbox. A rota
 * `GET/PUT /api/v1/channel-sessions/[id]/groups` já exige gerente+
 * (`requireRole("manager", ...)`); esta tela só monta atrás desse mesmo botão,
 * que `ConnectionsClient` só mostra dentro de `/app/connections` — página que
 * já barra quem é menos que admin (`app/app/connections/page.tsx`). Não há
 * segunda leitura de papel aqui: seria uma fonte paralela do mesmo dado.
 *
 * Duas chaves por grupo, e por isso o texto do cabeçalho diz as duas: a de
 * CIMA é quem entra na inbox (e mexe no filtro do WhatsApp — por isso a
 * confirmação de volume), a de BAIXO é só a IA passar a responder (#2729), e
 * ela só existe em grupo já LIGADO — em grupo fora da fila não há mensagem
 * nenhuma para a IA responder.
 *
 * Um número pode estar em 100+ grupos: a lista SEMPRE rola dentro do próprio
 * container (`overflow-y-auto` + `min-h-0 flex-1`), nunca a folha inteira —
 * cabeçalho, busca, contador e ações continuam visíveis. Sem isso, grupo além
 * da dobra do viewport era inalcançável.
 */
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { usePendenciaDeGrupos } from "@/hooks/channels/usePendenciaDeGrupos";
import { useT } from "@/hooks/i18n/useT";
import { CODIGO_ORG_DIVERGENTE, HEADER_ORG_DA_ABA, orgDaAba } from "@/lib/auth/org-da-aba";
import { resumoParaExibir, type RespostaExtracao, type ResumoExtracaoResposta } from "@/lib/grupos/recibo-da-extracao";

interface Grupo {
  chatId: string;
  subject: string | null;
  enabled: boolean;
  enabledAt: string | null;
  presente: boolean;
  /**
   * #2729 — a chave POR GRUPO "Permitir que a IA responda neste grupo".
   * Opcional de propósito: um servidor que ainda não atualizou não manda a
   * coluna, e "ausente" é a mesma coisa que desligada (a régua do servidor é
   * `=== true`, falha fechada).
   */
  iaResponde?: boolean;
  /** Quantidade total de participantes no grupo, quando o canal informa. */
  participantsCount?: number;
  /** Quantidade de participantes com telefone visível para extração. */
  phonesAvailableCount?: number;
}

function dispararDownloadCsv(conteudo: string, nomeArquivo: string): void {
  const blob = new Blob([conteudo], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = nomeArquivo;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

const AVISO_DE_VOLUME =
  "A partir de agora, o WhatsApp deste número passa a enviar mensagens de todos os grupos para o sistema. Só os grupos ligados aparecem no chat; os outros são descartados.";

const AVISO_DE_DESLIGAR_TODOS =
  "Todos os grupos ligados deste número vão parar de aparecer no chat, e o número vai parar de receber mensagens de grupo.";

const AVISO_DE_FAMILIA_AO_LIGAR_TODOS =
  "Grupos pessoais e de família desta lista também vão aparecer no chat. Use a busca para selecionar só os grupos de cliente antes de confirmar.";

type MudancaDeGrupo = { enabled: boolean } | { ia_responde: boolean };

function cabecalhoDaAba(empresa?: string): Record<string, string> {
  return empresa ? { [HEADER_ORG_DA_ABA]: empresa } : {};
}

/** Não repetir o PUT. Uma queda ou um erro tardio pode acontecer após a gravação. */
async function gravarChaveDoGrupo(
  channelId: string,
  empresa: string | undefined,
  grupo: Grupo,
  mudanca: MudancaDeGrupo,
): Promise<"ok" | "empresa" | "filtro" | "recusada" | "incerta"> {
  if (empresa !== orgDaAba()?.orgId) return "empresa";
  try {
    const res = await fetch(`/api/v1/channel-sessions/${encodeURIComponent(channelId)}/groups`, {
      method: "PUT",
      redirect: "manual",
      headers: { ...cabecalhoDaAba(empresa), "Content-Type": "application/json" },
      body: JSON.stringify({ group_chat_id: grupo.chatId, subject: grupo.subject, ...mudanca }),
    });
    const j = (await res.json().catch(() => null)) as {
      data?: { enabled?: boolean; ia_responde?: boolean };
      error?: { code?: string };
    } | null;
    if (empresa !== orgDaAba()?.orgId || j?.error?.code === CODIGO_ORG_DIVERGENTE) return "empresa";
    if (res.status === 502 && j?.error?.code === "filtro_nao_confirmado") return "filtro";
    if (res.status >= 400 && res.status < 500 && res.status !== 408 && j?.error?.code) return "recusada";
    if (res.status !== 200 || j?.error || !j?.data) return "incerta";
    const confirmou = "enabled" in mudanca
      ? j.data.enabled === mudanca.enabled
      : j.data.ia_responde === mudanca.ia_responde;
    return confirmou ? "ok" : "incerta";
  } catch {
    return "incerta";
  }
}

/** Busca insensível a maiúscula/minúscula e a acento: "grupo sao" acha "Grupo São". */
function normalizarBusca(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();
}

async function consultarGrupos(channelId: string, empresa?: string) {
  const res = await fetch(`/api/v1/channel-sessions/${encodeURIComponent(channelId)}/groups`, {
    cache: "no-store",
    redirect: "manual",
    headers: cabecalhoDaAba(empresa),
  }).catch(() => null);
  const j = (await res?.json().catch(() => null)) as { data?: Grupo[]; error?: { code?: string } } | null;
  return {
    status: res?.status,
    divergente: j?.error?.code === CODIGO_ORG_DIVERGENTE,
    lista: res?.ok && !j?.error && Array.isArray(j?.data) ? j.data : null,
  };
}

interface GruposSheetProps {
  channelId: string;
  onClose: () => void;
}

export function GruposSheet(props: GruposSheetProps) {
  const empresa = orgDaAba()?.orgId;
  // Uma troca de canal também descarta lista, seleção e diálogos do anterior.
  return <GruposDoCanal key={`${empresa ?? ""}:${props.channelId}`} {...props} empresa={empresa} />;
}

function GruposDoCanal({ channelId, onClose, empresa }: GruposSheetProps & { empresa?: string }) {
  const t = useT();
  const [grupos, setGrupos] = useState<Grupo[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [pendente, setPendente] = useState<Grupo | null>(null);
  const [salvando, setSalvando] = useState(false);
  const [outraEmpresa, setOutraEmpresa] = useState(false);
  const gravacao = useRef(false);
  const fechado = useRef(false);
  const [busca, setBusca] = useState("");
  const [confirmarDesligarTodos, setConfirmarDesligarTodos] = useState(false);
  const [confirmarLigarTodos, setConfirmarLigarTodos] = useState<{
    alvos: Grupo[];
    mostrarAvisoDeVolume: boolean;
  } | null>(null);
  const [progresso, setProgresso] = useState<{
    atual: number;
    total: number;
    acao: "ligar" | "desligar";
  } | null>(null);
  const [selecionados, setSelecionados] = useState<Set<string>>(() => new Set());
  const [etiquetaExtracao, setEtiquetaExtracao] = useState("");
  const envio = useRef(false);
  const ultimaLeitura = useRef(0);
  const { pendenteRevisao, iniciarImportacao, liberarRevisao } = usePendenciaDeGrupos(empresa, channelId);
  const [confirmacao, setConfirmacao] = useState<{
    alvos: Grupo[];
    modo: RespostaExtracao["modo"];
    tag: string | null;
    orgId?: string;
    canal: string;
  } | null>(null);
  const [extraindo, setExtraindo] = useState<{
    modo: "importar" | "csv";
    processados: number;
    total: number | null;
  } | null>(null);
  const [resultadoExtracao, setResultadoExtracao] = useState<{
    modo: "importar" | "csv";
    resumo: ResumoExtracaoResposta;
  } | null>(null);

  const carregar = useCallback(() => {
    const leitura = ++ultimaLeitura.current;
    return consultarGrupos(channelId, empresa).then(({ status, lista, divergente }) => {
      if (leitura !== ultimaLeitura.current || fechado.current) return;
      if (divergente || empresa !== orgDaAba()?.orgId) {
        setOutraEmpresa(true);
        return;
      }
      if (!lista) {
        setErro(
          status === 502
            ? t("O WhatsApp deste número não respondeu. Confira se ele está conectado e tente de novo.")
            : t("Não consegui ler os grupos deste número."),
        );
        return;
      }
      setErro(null);
      setGrupos(lista);
    });
  }, [channelId, empresa, t]);

  useEffect(() => {
    fechado.current = false;
    void carregar();
    return () => {
      // Fechado, o resultado é ignorado. Uma reabertura chama carregar()
      // e recebe outra sequência antes que a consulta anterior possa concluir.
      fechado.current = true;
    };
  }, [carregar]);

  // Serializar inclusive os cliques individuais: o filtro considera o total ligado.
  // No lote, contar só os recibos confirmados e parar ao primeiro resultado incerto.
  async function gravar(alvos: Grupo[], mudanca: MudancaDeGrupo, lote?: "ligar" | "desligar") {
    if (fechado.current || gravacao.current || envio.current || outraEmpresa || !alvos.length) return;
    if (empresa !== orgDaAba()?.orgId) return setOutraEmpresa(true);
    gravacao.current = true;
    ultimaLeitura.current++;
    setSalvando(true);
    setPendente(null);
    setConfirmarLigarTodos(null);
    setConfirmarDesligarTodos(false);
    setErro(null);
    let concluidos = 0;
    let mensagem: string | null = null;
    let reler = !!lote;
    try {
      for (const g of alvos) {
        if (lote) setProgresso({ atual: concluidos + 1, total: alvos.length, acao: lote });
        const resultado = await gravarChaveDoGrupo(channelId, empresa, g, mudanca);
        if (fechado.current) return;
        if (resultado === "empresa" || empresa !== orgDaAba()?.orgId) return setOutraEmpresa(true);
        if (resultado !== "ok") {
          if (resultado === "incerta") {
            // Descarte a foto antiga. Se a releitura falhar, só uma atualização
            // bem-sucedida volta a oferecer as chaves, sem repetir a gravação.
            setGrupos(null);
            reler = true;
            mensagem = t("Não foi possível confirmar o salvamento. Reabra este painel para conferir a configuração.");
          } else {
            mensagem = resultado === "filtro"
              ? t("O WhatsApp não confirmou a mudança. Nada foi alterado; tente de novo.")
              : t("Não foi possível salvar.");
          }
          if (lote) {
            const rotulo = g.subject ?? t("Grupo sem nome");
            const resumo = lote === "ligar"
              ? `${t("Não foi possível ligar todos os grupos.")} ${t("Falhou em")} "${rotulo}" ${t("depois de ligar")} ${concluidos}.`
              : `${t("Não foi possível desligar todos os grupos.")} ${t("Falhou em")} "${rotulo}" ${t("depois de desligar")} ${concluidos}.`;
            mensagem = resultado === "incerta" ? `${resumo} ${mensagem}` : resumo;
          }
          break;
        }
        concluidos++;
        const patch = "enabled" in mudanca ? mudanca : { iaResponde: mudanca.ia_responde };
        setGrupos((atual) => atual?.map((x) => (x.chatId === g.chatId ? { ...x, ...patch } : x)) ?? null);
      }
      if (reler) await carregar();
      if (mensagem) setErro(mensagem);
    } finally {
      setProgresso(null);
      setSalvando(false);
      gravacao.current = false;
    }
  }

  function alternar(g: Grupo, enabled: boolean) {
    const nenhumLigado = !(grupos ?? []).some((x) => x.enabled);
    if (enabled && nenhumLigado) {
      setPendente(g);
      return;
    }
    void gravar([g], { enabled });
  }

  const ligados = (grupos ?? []).filter((g) => g.enabled).length;
  const total = grupos?.length ?? 0;

  const exportados = resultadoExtracao
    ? resultadoExtracao.resumo.com_telefone - resultadoExtracao.resumo.ignorados_lgpd
    : 0;
  const filtrados = useMemo(() => {
    const alvo = normalizarBusca(busca);
    return (grupos ?? []).filter((g) =>
      normalizarBusca(g.subject ?? t("Grupo sem nome")).includes(alvo),
    );
  }, [grupos, busca, t]);

  // "Ligar todos" age sempre sobre os VISÍVEIS (respeitando a busca) que
  // ainda estão desligados — nunca sobre um já ligado nem sobre um que a
  // busca escondeu.
  const alvosParaLigar = useMemo(() => filtrados.filter((g) => !g.enabled), [filtrados]);
  const gruposPresentesFiltrados = useMemo(() => filtrados.filter((g) => g.presente), [filtrados]);
  const gruposSelecionados = useMemo(
    () => (grupos ?? []).filter((g) => g.presente && selecionados.has(g.chatId)),
    [grupos, selecionados],
  );

  function alternarSelecao(chatId: string, marcado: boolean) {
    setSelecionados((atual) => {
      const proximo = new Set(atual);
      if (marcado) proximo.add(chatId);
      else proximo.delete(chatId);
      return proximo;
    });
  }

  function marcarVisiveis() {
    const limite = gruposPresentesFiltrados.slice(0, 20);
    setSelecionados(new Set(limite.map((g) => g.chatId)));
  }

  function confirmarGrupos(alvos: Grupo[], modo: RespostaExtracao["modo"]) {
    if (alvos.length === 0 || alvos.length > 20 || envio.current || (modo === "importar" && pendenteRevisao)) return;
    setConfirmacao({ alvos, modo, tag: etiquetaExtracao.trim() || null, orgId: empresa, canal: channelId });
  }

  async function extrairGrupos() {
    if (!confirmacao || envio.current || gravacao.current) return;
    const { alvos, modo, tag, orgId } = confirmacao;
    setConfirmacao(null);
    if (confirmacao.canal !== channelId || orgId !== empresa || orgId !== orgDaAba()?.orgId) return;
    if (modo === "importar" && !iniciarImportacao()) return;
    envio.current = true;
    setErro(null);
    setResultadoExtracao(null);
    setExtraindo({ modo, processados: 0, total: null });
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (orgId) headers[HEADER_ORG_DA_ABA] = orgId;
    let offset = 0;
    let acumulado: ResumoExtracaoResposta | null = null;
    try {
      do {
        if (orgId !== orgDaAba()?.orgId) throw new Error("org_divergente");
        const res = await fetch(`/api/v1/channel-sessions/${channelId}/groups/extract`, {
          method: "POST",
          headers,
          body: JSON.stringify({
            group_chat_ids: alvos.map((g) => g.chatId),
            modo,
            tag,
            offset,
          }),
        });
        const j = (await res.json().catch(() => null)) as {
          data?: RespostaExtracao;
          error?: { message?: string };
        } | null;
        if (!res.ok) {
          setErro(j?.error?.message ?? t("Não foi possível extrair os contatos dos grupos."));
          if (offset === 0 && [400, 401, 403, 404, 409, 422, 429].includes(res.status)) {
            if (modo === "importar") liberarRevisao();
          }
          return;
        }
        const r = resumoParaExibir(j?.data?.resumo);
        if (
          !r || j?.data?.modo !== modo || r.grupos_processados !== alvos.length || r.erros !== 0 ||
          ![r.com_telefone, r.total_participantes, r.importados, r.ja_existentes, r.atualizados_com_tag,
            r.ignorados_lgpd, r.semTelefone].every((n) => Number.isSafeInteger(n) && n >= 0) ||
          !Array.isArray(r.tags_aplicadas) || !r.tags_aplicadas.every((tag) => typeof tag === "string") ||
          r.ignorados_lgpd > r.com_telefone || r.com_telefone > r.total_participantes ||
          r.atualizados_com_tag > r.ja_existentes || typeof r.truncado !== "boolean" ||
          orgId !== orgDaAba()?.orgId
        ) throw new Error("recibo_invalido");

        if (modo === "csv") {
          if (!j.data.csv || r.truncado || r.proximo_offset !== null) throw new Error("csv_incompleto");
          dispararDownloadCsv(j.data.csv, j.data.filename ?? "contatos-grupos.csv");
          setResultadoExtracao({ modo, resumo: r });
          return;
        }
        const ate = r.proximo_offset ?? r.com_telefone;
        if (
          !Number.isSafeInteger(ate) ||
          (r.truncado ? ate <= offset || ate >= r.com_telefone : r.proximo_offset !== null) ||
          (acumulado && r.com_telefone !== acumulado.com_telefone) ||
          r.importados + r.ja_existentes + r.ignorados_lgpd !== ate - offset
        ) throw new Error("lote_incompleto");
        acumulado = acumulado
          ? {
              ...r,
              importados: acumulado.importados + r.importados,
              atualizados_com_tag: acumulado.atualizados_com_tag + r.atualizados_com_tag,
              ja_existentes: acumulado.ja_existentes + r.ja_existentes,
              ignorados_lgpd: acumulado.ignorados_lgpd + r.ignorados_lgpd,
            }
          : r;
        offset = ate;
        setExtraindo({ modo, processados: offset, total: r.com_telefone });
      } while (acumulado.truncado);
      liberarRevisao();
      setResultadoExtracao({ modo, resumo: acumulado });
    } catch {
      if (modo === "csv") setErro(t("Não foi possível extrair os contatos dos grupos."));
    } finally {
      setExtraindo(null);
      envio.current = false;
    }
  }

  if (outraEmpresa) {
    return (
      <Sheet open onOpenChange={(open) => !open && onClose()}>
        <SheetContent>
          <SheetHeader>
            <SheetTitle>{t("Grupos")}</SheetTitle>
            <SheetDescription role="alert">
              {t("Esta aba está numa organização diferente da sessão. Recarregar?")}
            </SheetDescription>
          </SheetHeader>
          <Button variant="outline" onClick={() => window.location.reload()}>
            {t("Recarregar a página")}
          </Button>
        </SheetContent>
      </Sheet>
    );
  }

  return (
    <Sheet open onOpenChange={(open) => !open && !envio.current && onClose()}>
      <SheetContent className="flex h-full w-full flex-col gap-0 sm:max-w-lg">
        <SheetHeader>
          <SheetTitle>{t("Grupos")}</SheetTitle>
          <SheetDescription>
            {t(
              "Grupos ligados aparecem no chat para os atendentes responderem. A IA só responde em grupo quando você liberar a chave de cada grupo.",
            )}
          </SheetDescription>
        </SheetHeader>

        <div className="flex max-h-[68%] shrink-0 flex-col gap-2 overflow-y-auto pb-2 pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button disabled={extraindo !== null || salvando} variant="outline" size="sm" onClick={() => void carregar()}>
              {t("Atualizar lista")}
            </Button>
            <div className="flex flex-wrap items-center gap-2">
              {alvosParaLigar.length > 0 && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={salvando || extraindo !== null}
                  onClick={() =>
                    setConfirmarLigarTodos({ alvos: alvosParaLigar, mostrarAvisoDeVolume: ligados === 0 })
                  }
                >
                  {busca === "" ? (
                    t("Ligar todos")
                  ) : (
                    <>
                      {t("Ligar os")} {alvosParaLigar.length} {t("do filtro")}
                    </>
                  )}
                </Button>
              )}
              {ligados >= 1 && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={salvando || extraindo !== null}
                  onClick={() => setConfirmarDesligarTodos(true)}
                >
                  {t("Desligar todos")}
                </Button>
              )}
            </div>
          </div>

          {grupos && (
            <p className="text-sm text-muted-foreground tabular-nums">
              {ligados} {t("de")} {total} {t("ligados")}
            </p>
          )}

          {progresso && (
            <p className="text-xs text-muted-foreground tabular-nums" role="status">
              {progresso.acao === "ligar" ? t("Ligando") : t("Desligando")} {progresso.atual}{" "}
              {t("de")} {progresso.total}
            </p>
          )}

          <AlertDialog open={confirmacao !== null} onOpenChange={(open) => !open && setConfirmacao(null)}>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>
                  {confirmacao?.modo === "csv" ? t("Baixar CSV de contatos?") : t("Importar contatos para o CRM?")}
                </AlertDialogTitle>
                <AlertDialogDescription>
                  {confirmacao?.modo === "csv"
                    ? t("A planilha contém dados pessoais. Baixe apenas se tiver autorização.")
                    : t("Novos contatos serão cadastrados. Os existentes poderão receber etiquetas.")}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <p className="max-h-32 overflow-y-auto break-words text-sm">
                {confirmacao?.alvos.map((g) => g.subject ?? t("Grupo sem nome")).join(", ")}
              </p>
              {confirmacao?.tag && <p className="break-words text-sm">{t("Etiquetas:")} {confirmacao.tag}</p>}
              <AlertDialogFooter>
                <AlertDialogCancel>{t("Cancelar")}</AlertDialogCancel>
                <AlertDialogAction onClick={() => void extrairGrupos()}>
                  {confirmacao?.modo === "csv" ? t("Confirmar download") : t("Confirmar importação")}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>

          {pendenteRevisao && !extraindo && (
            <div role="alert" className="space-y-2 rounded-md border border-warning p-2 text-sm">
              <p>{t("Importação sem confirmação completa. Confira os contatos antes de tentar novamente.")}</p>
              <div className="flex flex-wrap items-center gap-3">
                <Link href="/app/contacts" className="text-primary underline">{t("Ver contatos no CRM")}</Link>
                <Button type="button" size="sm" variant="outline" onClick={liberarRevisao}>
                  {t("Conferi os contatos")}
                </Button>
              </div>
            </div>
          )}

          {extraindo && (
            <p className="text-xs text-muted-foreground tabular-nums" role="status">
              {extraindo.modo === "csv"
                ? t("Preparando planilha CSV dos contatos…")
                : extraindo.total !== null
                  ? `${t("Importando contatos dos grupos")} (${extraindo.processados} ${t("de")} ${extraindo.total})…`
                  : t("Extraindo contatos dos grupos…")}
            </p>
          )}

          {resultadoExtracao && (
            <div role="status" className="space-y-1.5 rounded-md border border-border bg-muted/40 p-3 text-xs">
              <p className="font-medium text-foreground tabular-nums">
                {resultadoExtracao.modo === "csv"
                  ? `${t("CSV baixado com")} ${exportados} ${exportados === 1 ? t("contato") : t("contatos")}`
                  : <>
                      {t("Extração concluída:")} {resultadoExtracao.resumo.importados}{" "}
                      {resultadoExtracao.resumo.importados === 1 ? t("novo contato") : t("novos contatos")} ·{" "}
                      {resultadoExtracao.resumo.atualizados_com_tag}{" "}
                      {resultadoExtracao.resumo.atualizados_com_tag === 1 ? t("etiquetado") : t("etiquetados")}
                    </>}
              </p>
              <p className="text-muted-foreground tabular-nums">
                {resultadoExtracao.resumo.total_participantes}{" "}
                {resultadoExtracao.resumo.total_participantes === 1 ? t("participante lido") : t("participantes lidos")} ·{" "}
                {resultadoExtracao.resumo.com_telefone} {t("com telefone")}
                {resultadoExtracao.resumo.semTelefone > 0
                  ? ` · ${resultadoExtracao.resumo.semTelefone} ${t("sem telefone visível")}`
                  : ""}
                {resultadoExtracao.resumo.ignorados_lgpd > 0
                  ? ` · ${resultadoExtracao.resumo.ignorados_lgpd} ${resultadoExtracao.resumo.ignorados_lgpd === 1 ? t("ignorado por LGPD") : t("ignorados por LGPD")}`
                  : ""}
              </p>
              {resultadoExtracao.resumo.tags_aplicadas.length > 0 && (
                <p className="text-muted-foreground">
                  {t("Etiquetas:")} {resultadoExtracao.resumo.tags_aplicadas.join(", ")}
                </p>
              )}
              {resultadoExtracao.modo === "importar" && (
                <div className="pt-1">
                  <Link
                    href="/app/contacts"
                    className="font-medium text-primary underline-offset-4 hover:underline"
                    onClick={onClose}
                  >
                    {t("Ver contatos no CRM")}
                  </Link>
                </div>
              )}
            </div>
          )}

          {erro && (
            <p role="alert" className="text-sm text-destructive">
              {erro}
            </p>
          )}

          {pendente && (
            <div role="alertdialog" className="rounded-md border border-warning/40 bg-warning-bg/70 p-3 text-sm">
              <p>{t(AVISO_DE_VOLUME)}</p>
              <div className="mt-2 flex gap-2">
                <Button
                  size="sm"
                  onClick={() => {
                    const g = pendente;
                    setPendente(null);
                    void gravar([g], { enabled: true });
                  }}
                >
                  {t("Ligar mesmo assim")}
                </Button>
                <Button size="sm" variant="outline" onClick={() => setPendente(null)}>
                  {t("Cancelar")}
                </Button>
              </div>
            </div>
          )}

          {confirmarDesligarTodos && (
            <div role="alertdialog" className="rounded-md border border-warning/40 bg-warning-bg/70 p-3 text-sm">
              <p>{t(AVISO_DE_DESLIGAR_TODOS)}</p>
              <div className="mt-2 flex gap-2">
                <Button size="sm" onClick={() => void gravar((grupos ?? []).filter((g) => g.enabled), { enabled: false }, "desligar")}>
                  {t("Desligar todos mesmo assim")}
                </Button>
                <Button size="sm" variant="outline" onClick={() => setConfirmarDesligarTodos(false)}>
                  {t("Cancelar")}
                </Button>
              </div>
            </div>
          )}

          {confirmarLigarTodos && (
            <div role="alertdialog" className="rounded-md border border-warning/40 bg-warning-bg/70 p-3 text-sm">
              <p className="tabular-nums">
                {confirmarLigarTodos.alvos.length} {t("grupos vão ligar e aparecer no chat.")}
              </p>
              <p>{t(AVISO_DE_FAMILIA_AO_LIGAR_TODOS)}</p>
              {confirmarLigarTodos.mostrarAvisoDeVolume && <p>{t(AVISO_DE_VOLUME)}</p>}
              <div className="mt-2 flex gap-2">
                <Button size="sm" onClick={() => void gravar(confirmarLigarTodos.alvos, { enabled: true }, "ligar")}>
                  {t("Ligar todos mesmo assim")}
                </Button>
                <Button size="sm" variant="outline" onClick={() => setConfirmarLigarTodos(null)}>
                  {t("Cancelar")}
                </Button>
              </div>
            </div>
          )}

          {grupos && grupos.length > 0 && (
            <div className="space-y-2">
              <Input
                type="search"
                value={busca}
                onChange={(e) => setBusca(e.target.value)}
                placeholder={t("Buscar grupo")}
                aria-label={t("Buscar grupo")}
              />
              <div className="flex flex-col gap-2 rounded-md border border-border/70 bg-muted/20 p-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium text-foreground">
                    {t("Extrair contatos dos grupos")}
                  </span>
                  <div className="flex items-center gap-1.5">
                    {gruposPresentesFiltrados.length > 0 && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-7 px-2 text-xs"
                        disabled={extraindo !== null}
                        onClick={marcarVisiveis}
                      >
                        {t("Marcar até 20")}
                      </Button>
                    )}
                    {gruposSelecionados.length > 0 && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-7 px-2 text-xs"
                        disabled={extraindo !== null}
                        onClick={() => setSelecionados(new Set())}
                      >
                        {t("Limpar seleção")}
                      </Button>
                    )}
                  </div>
                </div>
                <Input
                  type="text"
                  value={etiquetaExtracao}
                  onChange={(e) => setEtiquetaExtracao(e.target.value)}
                  maxLength={40}
                  placeholder={t("Etiqueta opcional (vazio usa o nome do grupo)")}
                  aria-label={t("Etiqueta para contatos extraídos")}
                  className="h-8 text-xs"
                />
                {gruposSelecionados.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      className="h-7 text-xs"
                      disabled={pendenteRevisao || extraindo !== null || salvando}
                      onClick={() => confirmarGrupos(gruposSelecionados, "importar")}
                    >
                      {t("Importar selecionados")} ({gruposSelecionados.length})
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 text-xs"
                      disabled={extraindo !== null || salvando}
                      onClick={() => confirmarGrupos(gruposSelecionados, "csv")}
                    >
                      {t("Baixar CSV selecionados")}
                    </Button>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto">
          <ul className="space-y-2.5">
            {filtrados.map((g) => (
              <li key={g.chatId} className="flex flex-col gap-2 rounded-md border border-border/60 p-2.5">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex min-w-0 items-start gap-2">
                    {g.presente && (
                      <input
                        type="checkbox"
                        aria-label={`${t("Selecionar grupo")} ${g.subject ?? t("Grupo sem nome")}`}
                        checked={selecionados.has(g.chatId)}
                        disabled={extraindo !== null || (!selecionados.has(g.chatId) && selecionados.size >= 20)}
                        onChange={(e) => alternarSelecao(g.chatId, e.target.checked)}
                        className="mt-1 h-4 w-4 rounded-md border-border accent-primary"
                      />
                    )}
                    <div className="min-w-0">
                      <span className="block truncate text-sm font-medium">{g.subject ?? t("Grupo sem nome")}</span>
                      {g.presente && g.participantsCount !== undefined && (
                        <p className="text-xs text-muted-foreground tabular-nums">
                          {g.phonesAvailableCount !== undefined
                            ? `${g.phonesAvailableCount} ${t("com telefone")} · ${g.participantsCount} ${g.participantsCount === 1 ? t("membro") : t("membros")}`
                            : `${g.participantsCount} ${g.participantsCount === 1 ? t("membro") : t("membros")}`}
                        </p>
                      )}
                      {!g.presente && (
                        <p className="text-xs text-muted-foreground">
                          {t("O número saiu deste grupo. Desligue a chave se não precisar mais dela.")}
                        </p>
                      )}
                    </div>
                  </div>
                  <Switch
                    aria-label={g.subject ?? t("Grupo sem nome")}
                    checked={g.enabled}
                    disabled={extraindo !== null || salvando}
                    onCheckedChange={(v) => alternar(g, v)}
                  />
                </div>
                {g.presente && (
                  <div className="flex flex-wrap items-center gap-1.5 pl-6">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 px-2 text-xs"
                      disabled={pendenteRevisao || extraindo !== null || salvando || g.phonesAvailableCount === 0}
                      onClick={() => confirmarGrupos([g], "importar")}
                    >
                      {t("Importar CRM")}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-7 px-2 text-xs"
                      disabled={extraindo !== null || salvando || g.phonesAvailableCount === 0}
                      onClick={() => confirmarGrupos([g], "csv")}
                    >
                      {t("Baixar CSV")}
                    </Button>
                  </div>
                )}
                {/* #2729 — a segunda chave, a da IA, só em grupo LIGADO: fora
                    da fila não há mensagem nossa na inbox, logo não há nada
                    para a IA responder — uma chave que não liga nada seria
                    mentira na tela (e o servidor recusa com 409
                    `grupo_desligado`). O texto fica ao lado para as duas
                    chaves da linha não parecerem uma só. */}
                {g.enabled && (
                  <div className="flex items-center gap-2 pl-1">
                    <Switch
                      aria-label={t("Permitir que a IA responda neste grupo")}
                      checked={g.iaResponde === true}
                      disabled={extraindo !== null || salvando}
                      onCheckedChange={(v) => void gravar([g], { ia_responde: v })}
                    />
                    <span className="text-xs text-muted-foreground">
                      {t("Permitir que a IA responda neste grupo")}
                    </span>
                  </div>
                )}
              </li>
            ))}
          </ul>
          {grupos?.length === 0 && (
            <p className="text-sm text-muted-foreground">
              {t("Este número não está em nenhum grupo.")}
            </p>
          )}
          {grupos && grupos.length > 0 && filtrados.length === 0 && (
            <p className="text-sm text-muted-foreground">{t("Nenhum grupo encontrado")}</p>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
