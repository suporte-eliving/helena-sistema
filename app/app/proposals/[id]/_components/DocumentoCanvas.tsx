// app/app/proposals/[id]/_components/DocumentoCanvas.tsx
"use client";

import { useEffect, useEffectEvent, useState } from "react";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import type { ApiSuccess } from "@/lib/api/wrappers";
import { ROTULO_DO_MODELO } from "@/lib/propostas/modelos/rotulos";

interface SecaoDocumento {
  id: string;
  title: string;
  body: string;
  faltantes: string[];
  editada?: boolean;
}

type Onde = "briefing" | "campo_prazo" | "itens" | "contato" | "sistema";

interface ModeloDisponivel {
  slug: string;
  nome: string;
  oculto?: boolean;
}

/**
 * O seletor mostra só os modelos não ocultos — MAS sempre inclui o modelo
 * atual do documento, marcado " (desligado)" quando estiver oculto. Sem
 * isto, o `<select>` controlado exibiria outra opção sem aviso.
 */
function opcoesVisiveis(
  modelos: ModeloDisponivel[] | null,
  slugAtual: string | null,
  t: (chave: string) => string,
): Array<[string, string]> {
  if (!modelos) return Object.entries(ROTULO_DO_MODELO);
  const visiveis: Array<[string, string]> = modelos
    .filter((m) => !m.oculto)
    .map((m) => [m.slug, m.nome]);
  const atual = slugAtual ? modelos.find((m) => m.slug === slugAtual) : undefined;
  if (atual?.oculto && !visiveis.some(([s]) => s === atual.slug)) {
    visiveis.push([atual.slug, `${atual.nome} ${t("(desligado)")}`]);
  }
  return visiveis;
}

interface CampoFaltando {
  caminho: string;
  rotulo: string;
  onde: Onde;
  secoes: string[];
}

interface Documento {
  status?: string;
  atualizadoEm?: string;
  modeloSlug: string | null;
  modeloSlugSugerido: string | null;
  secoes: SecaoDocumento[];
  variaveisFaltando: string[];
  camposFaltando?: CampoFaltando[];
  temSecaoEditada?: boolean;
  prontidao: { status: string; checklist: Record<string, boolean> } | null;
  resumoComercial: string | null;
}

type Traduz = (chave: string) => string;

export interface DocumentoCanvasProps {
  propostaId: string;
  /** manager+ e sem suporte só-leitura — quem a rota PATCH aceita. */
  podeRevisar?: boolean;
  emRascunho?: boolean;
  /** O editor incrementa quando salva algo que muda o documento (prazo, itens). */
  versao?: number;
  /**
   * Chamado depois que o PATCH de `/modelo` volta bem — com o slug confirmado.
   * É o que o editor usa para liberar "Enviar ao cliente" sem recarregar a
   * página: a rota de envio recusa proposta sem modelo, e a tela não pode
   * continuar mostrando a proposta como se não tivesse.
   */
  onModeloConfirmado?: (slug: string) => void;
  onRevisaoDoBriefing?: (revision: number) => void;
  /** Edição manual por salvar ou gravação em andamento. Sugestões são apenas prévias. */
  onPendenciaChange?: (pendente: boolean) => void;
}

const DICA_POR_ONDE: Record<Exclude<Onde, "briefing">, string> = {
  campo_prazo: "Preencha no campo Prazo (dias úteis), abaixo.",
  itens: "Vem do total dos itens da proposta.",
  contato: "Vem do cadastro do contato.",
  sistema: "Calculado pelo sistema.",
};

function CampoQueFalta({
  campo,
  editavel,
  ocupado,
  valor,
  editando,
  onEditar,
  onCancelar,
  onPreencher,
  t,
}: {
  campo: CampoFaltando;
  editavel: boolean;
  ocupado: boolean;
  valor: string;
  editando: boolean;
  onEditar: (valor: string) => void;
  onCancelar: () => void;
  onPreencher: (valor: string) => void;
  t: Traduz;
}) {
  const idDoCampo = `campo-${campo.caminho}`;
  if (campo.onde !== "briefing" || !editavel) {
    return (
      <li>
        <span className="font-medium">{t(campo.rotulo)}</span>
        {campo.onde !== "briefing" ? (
          <>
            <span aria-hidden> — </span>
            <span>{t(DICA_POR_ONDE[campo.onde])}</span>
          </>
        ) : null}
      </li>
    );
  }
  return (
    <li className="flex flex-col gap-1 sm:flex-row sm:items-center">
      <label htmlFor={idDoCampo} className="font-medium sm:w-56">
        {t(campo.rotulo)}
      </label>
      <Input id={idDoCampo} value={valor} disabled={ocupado} onChange={(e) => onEditar(e.target.value)} className="flex-1 bg-surface" />
      <Button size="sm" disabled={ocupado || valor.trim().length === 0} onClick={() => onPreencher(valor.trim())}>
        {t("Preencher")}
      </Button>
      {editando && (
        <Button size="sm" variant="outline" disabled={ocupado} onClick={onCancelar}>
          {t("Cancelar edição")}
        </Button>
      )}
    </li>
  );
}

function EditorDeSecao({
  secao,
  ocupado,
  texto,
  editando,
  camposEmEdicao,
  onEditar,
  onCancelar,
  onSalvar,
  onRestaurar,
  t,
}: {
  secao: SecaoDocumento;
  ocupado: boolean;
  texto: string;
  editando: boolean;
  camposEmEdicao: string[];
  onEditar: (texto: string) => void;
  onCancelar: () => void;
  onSalvar: (texto: string) => void;
  onRestaurar: () => void;
  t: Traduz;
}) {
  const idDaCaixa = `secao-${secao.id}`;
  const mudou = texto.trim() !== secao.body.trim();
  // O servidor retira da lista de faltantes os campos de uma seção reescrita.
  const aguardaCampos = editando && camposEmEdicao.length > 0;
  return (
    <div className="space-y-1">
      <label htmlFor={idDaCaixa} className="block text-sm font-semibold">
        {secao.title}
      </label>
      <Textarea
        id={idDaCaixa}
        value={texto}
        disabled={ocupado}
        onChange={(e) => onEditar(e.target.value)}
        rows={Math.min(12, Math.max(3, Math.ceil(texto.length / 90)))}
      />
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          disabled={ocupado || aguardaCampos || !mudou || texto.trim().length === 0}
          aria-describedby={aguardaCampos ? `${idDaCaixa}-pendencias` : undefined}
          onClick={() => onSalvar(texto.trim())}
        >
          {t("Salvar seção")}
        </Button>
        {editando && (
          <Button size="sm" variant="outline" disabled={ocupado} onClick={onCancelar}>
            {t("Cancelar edição")}
          </Button>
        )}
        {secao.editada ? (
          <Button size="sm" variant="outline" disabled={ocupado || editando} onClick={onRestaurar}>
            {t("Voltar ao texto do modelo")}
          </Button>
        ) : null}
      </div>
      {aguardaCampos && (
        <p id={`${idDaCaixa}-pendencias`} role="status" className="text-sm text-warning-fg">
          {t("Preencha os campos obrigatórios antes de continuar: {campos}.").replace("{campos}", camposEmEdicao.join(", "))}
        </p>
      )}
    </div>
  );
}

function semEdicao(edicoes: Record<string, string>, chave: string) {
  if (!Object.hasOwn(edicoes, chave)) return edicoes;
  const restantes = { ...edicoes };
  delete restantes[chave];
  return restantes;
}

export function DocumentoCanvas(props: DocumentoCanvasProps) {
  return <DocumentoDaProposta key={props.propostaId} {...props} />;
}

function DocumentoDaProposta({
  propostaId,
  podeRevisar = false,
  emRascunho = false,
  versao = 0,
  onModeloConfirmado,
  onRevisaoDoBriefing,
  onPendenciaChange,
}: DocumentoCanvasProps) {
  const t = useT();
  const [doc, setDoc] = useState<Documento | null>(null);
  const [falhaNoDocumento, setFalhaNoDocumento] = useState(false);
  const [gravando, setGravando] = useState(false);
  const [recarga, setRecarga] = useState(0);
  const [recargaConcluida, setRecargaConcluida] = useState(0);
  const ocupado = gravando || recarga !== recargaConcluida;
  const editavel = podeRevisar && emRascunho;
  // A leitura após salvar um campo pode recalcular o corpo de uma seção ainda em edição.
  const [edicoes, setEdicoes] = useState<Record<string, string>>({});
  const pendente = ocupado || Object.keys(edicoes).length > 0;
  const avisarPendencia = useEffectEvent((valor: boolean) => onPendenciaChange?.(valor));

  useEffect(() => {
    avisarPendencia(pendente);
  }, [pendente]);

  function cancelar(chave: string) {
    setEdicoes((atuais) => semEdicao(atuais, chave));
  }

  function editar(chave: string, valor: string, inicial: string) {
    if (valor === inicial) cancelar(chave);
    else setEdicoes((atuais) => ({ ...atuais, [chave]: valor }));
  }

  const [modelosDisponiveis, setModelosDisponiveis] = useState<ModeloDisponivel[] | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    apiClient
      .get<ApiSuccess<ModeloDisponivel[]>>("/api/v1/settings/proposal-templates", { signal: controller.signal })
      .then((res) => !controller.signal.aborted && setModelosDisponiveis(res.data))
      .catch(() => {
        /* sem a lista, o seletor cai nos 8 da plataforma — nunca some */
      });
    return () => controller.abort();
  }, []);

  const opcoesDeModelo = opcoesVisiveis(modelosDisponiveis, doc?.modeloSlug ?? doc?.modeloSlugSugerido ?? null, t);

  const [sugestoes, setSugestoes] = useState<Record<string, string>>({});
  const [preenchendo, setPreenchendo] = useState(false);
  const [avisoDeSugestao, setAvisoDeSugestao] = useState<string | null>(null);
  const podeMudarModelo = editavel && !pendente && !preenchendo;

  async function preencherComConversa() {
    if (!editavel || preenchendo || pendente) return;
    setPreenchendo(true);
    setAvisoDeSugestao(null);
    try {
      const res = await apiClient.post<
        ApiSuccess<{ disponivel: boolean; motivo: string | null; sugestoes: Array<{ campo: string; rotulo: string; valor: string }> }>
      >(`/api/v1/proposals/${propostaId}/preencher-com-conversa`, {});
      if (!res.data.disponivel) {
        setAvisoDeSugestao(res.data.motivo ?? t("A IA não está disponível agora."));
        return;
      }
      if (res.data.sugestoes.length === 0) {
        setAvisoDeSugestao(t("A conversa não respondeu nenhum dos campos que faltam."));
        return;
      }
      setSugestoes(Object.fromEntries(res.data.sugestoes.map((s) => [s.campo, s.valor])));
    } catch (error) {
      showApiError(error);
    } finally {
      setPreenchendo(false);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    apiClient
      .get<ApiSuccess<Documento>>(`/api/v1/proposals/${propostaId}/documento`, { signal: controller.signal })
      .then((res) => {
        if (controller.signal.aborted) return;
        setFalhaNoDocumento(false);
        setDoc(res.data);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setFalhaNoDocumento(true);
        showApiError(error);
      })
      .finally(() => {
        if (!controller.signal.aborted) setRecargaConcluida(recarga);
      });
    return () => controller.abort();
  }, [propostaId, versao, recarga]);

  async function executar(acao: () => Promise<unknown>, chave?: string): Promise<boolean> {
    if (!editavel || ocupado) return false;
    setGravando(true);
    try {
      await acao();
      if (chave) cancelar(chave);
      setRecarga((n) => n + 1);
      return true;
    } catch (error) {
      showApiError(error);
      return false;
    } finally {
      setGravando(false);
    }
  }

  const versaoLida = doc?.atualizadoEm ? { atualizadoEm: doc.atualizadoEm } : {};
  async function gravarDocumento(dados: { campo: string; valor: string } | { secaoId: string; texto: string | null }) {
    const res = await apiClient.patch<ApiSuccess<{ revision?: number }>>(
      `/api/v1/proposals/${propostaId}/documento`, { ...dados, ...versaoLida },
    );
    if ("campo" in dados && typeof res?.data?.revision === "number") {
      onRevisaoDoBriefing?.(res.data.revision);
    }
  }

  const confirmarModelo = async (slug: string, descartar = false) => {
    if (!podeMudarModelo) return;
    const ok = await executar(() =>
      apiClient.patch(`/api/v1/proposals/${propostaId}/modelo`, {
        template_slug: slug,
        ...(descartar ? { descartar_reescritas: true } : {}),
        ...versaoLida,
      }),
    );
    if (ok) {
      setSugestoes({});
      setAvisoDeSugestao(null);
      onModeloConfirmado?.(slug);
    }
  };

  if (falhaNoDocumento) {
    return (
      <div className="space-y-2">
        <p role="alert">{t("Não foi possível carregar os dados do documento agora.")}</p>
        <Button variant="outline" disabled={ocupado} onClick={() => setRecarga((n) => n + 1)}>{t("Tentar novamente")}</Button>
      </div>
    );
  }
  if (!doc) return null;

  const secoes = doc.secoes ?? [];
  const camposFaltando = doc.camposFaltando ?? [];
  // Resposta de rota antiga (sem camposFaltando) ainda conta pelas ocorrências.
  const totalDePendencias = camposFaltando.length > 0 ? camposFaltando.length : (doc.variaveisFaltando ?? []).length;

  if (!doc.modeloSlug) {
    const rotuloSugerido = doc.modeloSlugSugerido ? opcoesDeModelo.find(([s]) => s === doc.modeloSlugSugerido)?.[1] : null;
    return (
      <div className="rounded-lg border border-dashed border-border bg-surface p-4 text-sm text-text-muted space-y-3">
        {doc.modeloSlugSugerido ? (
          <p>
            {t("A IA sugeriu o modelo")} <strong className="text-text">{rotuloSugerido ?? doc.modeloSlugSugerido}</strong>.
          </p>
        ) : (
          <p>{t("Nenhum modelo escolhido para esta proposta ainda.")}</p>
        )}
        {editavel && (
          <div className="flex flex-wrap items-center gap-2">
            {doc.modeloSlugSugerido && (
              <button
                type="button"
                disabled={!podeMudarModelo}
                onClick={() => void confirmarModelo(doc.modeloSlugSugerido!)}
                className="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-accent-foreground transition-colors duration-150 ease-out hover:bg-accent-hover focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
              >
                {t("Usar este modelo")}
              </button>
            )}
            <select
              aria-label={t("Ou escolha outro modelo")}
              disabled={!podeMudarModelo}
              value=""
              onChange={(e) => e.target.value && void confirmarModelo(e.target.value)}
              className="rounded-md border border-border bg-surface px-2.5 py-1.5 text-sm text-text focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
            >
              <option value="" disabled>
                {t("Ou escolha outro modelo")}
              </option>
              {opcoesDeModelo.map(([slug, rotulo]) => (
                <option key={slug} value={slug}>
                  {rotulo}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>
    );
  }

  const trocarModelo = (slug: string) => {
    if (!podeMudarModelo || !slug || slug === doc.modeloSlug) return;
    if (doc.temSecaoEditada) {
      if (!window.confirm(t("Trocar o modelo descarta as seções reescritas à mão. Continuar?"))) return;
      void confirmarModelo(slug, true);
      return;
    }
    void confirmarModelo(slug);
  };

  return (
    <div className="rounded-lg border border-border bg-surface p-4 space-y-4">
      {editavel && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-text-muted">{t("Modelo do documento")}</span>
          <select
            aria-label={t("Modelo do documento")}
            disabled={!podeMudarModelo}
            value={doc.modeloSlug}
            onChange={(e) => trocarModelo(e.target.value)}
            className="rounded-md border border-border bg-surface px-2.5 py-1.5 text-sm text-text focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          >
            {opcoesDeModelo.map(([slug, rotulo]) => (
              <option key={slug} value={slug}>
                {rotulo}
              </option>
            ))}
          </select>
        </div>
      )}

      {totalDePendencias > 0 && (
        <div role="alert" className="rounded-md border border-warning/35 bg-warning-bg p-3 text-sm text-warning-fg space-y-2">
          <p className="font-medium">
            {t("Não é possível enviar")} — {totalDePendencias} {t("pendência(s)")}
          </p>
          {camposFaltando.length > 0 && (
            <>
              <p>{t("O que falta preencher:")}</p>
              {editavel && camposFaltando.some((c) => c.onde === "briefing") && (
                <div className="flex flex-wrap items-center gap-2">
                  <Button size="sm" variant="outline" disabled={preenchendo || pendente} onClick={preencherComConversa}>
                    {preenchendo ? t("Lendo a conversa…") : t("Preencher com a conversa")}
                  </Button>
                  {avisoDeSugestao && <span className="text-text-muted">{avisoDeSugestao}</span>}
                </div>
              )}
              <ul className="space-y-2">
                {camposFaltando.map((c) => {
                  const chave = `campo:${c.caminho}`;
                  const sugerido = sugestoes[c.caminho] ?? "";
                  return (
                    <CampoQueFalta
                      key={chave}
                      campo={c}
                      editavel={editavel}
                      ocupado={ocupado}
                      valor={edicoes[chave] ?? sugerido}
                      editando={edicoes[chave] !== undefined}
                      onEditar={(valor) => editar(chave, valor, sugerido)}
                      onCancelar={() => cancelar(chave)}
                      t={t}
                      onPreencher={(valor) => executar(() => gravarDocumento({ campo: c.caminho, valor }), chave)}
                    />
                  );
                })}
              </ul>
            </>
          )}
        </div>
      )}

      <div className="space-y-4">
        {secoes.map((s) => {
          const chave = `secao:${s.id}`;
          return editavel ? (
            <EditorDeSecao
              key={chave}
              secao={s}
              ocupado={ocupado}
              texto={edicoes[chave] ?? s.body}
              editando={edicoes[chave] !== undefined}
              camposEmEdicao={camposFaltando
                .filter((c) => edicoes[`campo:${c.caminho}`] !== undefined && c.secoes.includes(s.id))
                .map((c) => t(c.rotulo))}
              onEditar={(texto) => editar(chave, texto, s.body)}
              onCancelar={() => cancelar(chave)}
              t={t}
              onSalvar={(texto) => executar(() => gravarDocumento({ secaoId: s.id, texto }), chave)}
              onRestaurar={() => executar(() => gravarDocumento({ secaoId: s.id, texto: null }))}
            />
          ) : (
            <div key={s.id}>
              <div className="text-sm font-semibold">{s.title}</div>
              <div className="text-sm whitespace-pre-wrap">{s.body}</div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
