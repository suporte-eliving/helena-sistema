"use client";

import { useEffect, useState } from "react";
import { showApiError } from "@/components/feedback/ApiErrorToast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/types";
import type { ApiSuccess } from "@/lib/api/wrappers";
import type { Mudanca } from "@/lib/propostas/assistente";

interface AssistantResponse {
  disponivel: boolean;
  motivo: string | null;
  mudancas: Mudanca[];
  nao_entendido: string | null;
  revision: number;
}

interface ApplyResponse {
  id: string;
  revision: number;
  total_cents: number;
}

export function AssistantPanel({
  propostaId,
  revision,
  onAplicando,
  onRecarregar,
  onAplicado,
}: {
  propostaId: string;
  revision: number;
  onAplicando?: (emAndamento: boolean) => void;
  onRecarregar?: () => void;
  onAplicado: (r: { revision: number; total_cents: number }) => void;
}) {
  const t = useT();
  const [instrucao, setInstrucao] = useState("");
  const [gerando, setGerando] = useState(false);
  const [aplicando, setAplicando] = useState(false);
  const [preview, setPreview] = useState<{
    origem: string;
    revision: number;
    mudancas: Mudanca[];
    disponivel: boolean;
    motivo: string | null;
    nao_entendido: string | null;
  } | null>(null);
  const [conflito, setConflito] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  // N5 — checagem AO ABRIR (o campo já nasce desabilitado quando não há
  // orçamento). `null` = ainda carregando ou a checagem falhou: nos dois
  // casos o campo segue habilitado (falha aberta — a trava real continua
  // sendo a do clique, `assistant/route.ts`).
  const [orcamento, setOrcamento] = useState<{ disponivel: boolean; motivo: string | null } | null>(null);

  useEffect(() => {
    let vivo = true;
    apiClient
      .get<ApiSuccess<{ disponivel: boolean; motivo: string | null }>>(
        `/api/v1/proposals/${propostaId}/assistant/disponibilidade`,
      )
      .then((res) => {
        if (vivo) setOrcamento(res.data);
      })
      .catch(() => {
        if (vivo) setOrcamento(null);
      });
    return () => {
      vivo = false;
    };
  }, [propostaId]);

  const semOrcamento = orcamento !== null && !orcamento.disponivel;

  async function gerar() {
    if (aplicando || gerando || semOrcamento || !instrucao.trim()) return;
    setGerando(true);
    setConflito(false);
    setErro(null);
    setPreview(null);
    try {
      const res = await apiClient.post<ApiSuccess<AssistantResponse>>(
        `/api/v1/proposals/${propostaId}/assistant`,
        { instrucao },
      );
      setPreview({
        origem: propostaId,
        revision: res.data.revision,
        mudancas: res.data.mudancas,
        disponivel: res.data.disponivel,
        motivo: res.data.motivo,
        nao_entendido: res.data.nao_entendido,
      });
    } catch (e) {
      const errorMsg = t("Não consegui gerar as mudanças agora.");
      setErro(errorMsg);
      showApiError(e);
    } finally {
      setGerando(false);
    }
  }

  const desatualizada = preview !== null && (preview.origem !== propostaId || preview.revision !== revision);
  async function aplicar() {
    if (!preview || desatualizada || aplicando || gerando) return;
    onAplicando?.(true);
    setAplicando(true);
    setErro(null);
    try {
      const res = await apiClient.post<ApiSuccess<ApplyResponse>>(
        `/api/v1/proposals/${propostaId}/assistant/apply`,
        {
          revision: preview.revision,
          mudancas: preview.mudancas,
        },
      );
      onAplicado({ revision: res.data.revision, total_cents: res.data.total_cents });
      setPreview(null);
      setInstrucao("");
    } catch (e) {
      const errorMsg = e instanceof ApiError && e.status === 409
        ? t("A proposta mudou desde que você gerou as sugestões — gere de novo.")
        : e instanceof ApiError && e.status === 422 && e.message !== e.code
          ? e.message
          : t("Não foi possível aplicar a sugestão. Confira o rascunho antes de tentar novamente.");
      if (e instanceof ApiError && e.status === 409) {
        setPreview(null);
        setConflito(true);
      }
      setErro(errorMsg);
      showApiError(e);
    } finally {
      setAplicando(false);
      onAplicando?.(false);
    }
  }

  return (
    <div className="rounded-lg border border-border bg-surface p-4 space-y-3">
      <h2 className="text-sm font-semibold text-text">{t("Assistente")}</h2>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Input
          aria-label={t("Assistente")}
          className="flex-1"
          placeholder={t('Ex.: "baixa 10% e tira a hospedagem"')}
          value={instrucao}
          onChange={(e) => {
            setPreview(null);
            setErro(null);
            setConflito(false);
            setInstrucao(e.target.value);
          }}
          disabled={aplicando || gerando || semOrcamento}
        />
        <Button onClick={gerar} disabled={aplicando || gerando || !instrucao.trim() || semOrcamento}>
          {t("Gerar")}
        </Button>
      </div>
      {semOrcamento && <p className="text-sm text-text-muted">{t(orcamento?.motivo ?? "")}</p>}
      {erro && <p role="alert" className="text-sm text-error-fg">{erro}</p>}
      {desatualizada && <p role="alert" className="text-sm text-error-fg">{t("A proposta mudou desde que você gerou as sugestões — gere de novo.")}</p>}
      {(desatualizada || conflito) && onRecarregar && (
        <Button variant="outline" onClick={onRecarregar} disabled={aplicando || gerando}>
          {t("Recarregar")}
        </Button>
      )}
      {preview && !desatualizada && !preview.disponivel && <p className="text-sm text-text-muted">{preview.motivo}</p>}
      {preview && !desatualizada && preview.disponivel && preview.mudancas.length === 0 && (
        <p className="text-sm text-text-muted">
          {preview.nao_entendido ?? t("Não entendi o que mudar nesta proposta.")}
        </p>
      )}
      {preview && !desatualizada && preview.disponivel && preview.mudancas.length > 0 && (
        <div className="space-y-2">
          <ul className="text-sm space-y-1">
            {preview.mudancas.map((m, i) => (
              <li key={i}>
                {m.tipo === "remover_item" && (
                  <span>
                    {t("item")} "{m.descricao}" → {t("REMOVIDO")}
                  </span>
                )}
                {m.tipo === "editar_item" && (
                  <span>
                    {m.campo}: {String(m.de)} → {String(m.para)}
                  </span>
                )}
                {m.tipo === "editar_proposta" && (
                  <span>
                    {m.campo}: {String(m.de ?? t("(sem valor)"))} → {String(m.para)}
                  </span>
                )}
                {m.tipo === "editar_briefing" && (
                  <span>
                    {m.campo}: {String(m.de ?? t("(sem valor)"))} → {String(m.para)}
                  </span>
                )}
              </li>
            ))}
          </ul>
          <div className="flex gap-2">
            <Button onClick={aplicar} disabled={aplicando}>
              {aplicando ? t("Aplicando…") : t("Aplicar")}
            </Button>
            <Button variant="outline" onClick={() => setPreview(null)} disabled={aplicando}>
              {t("Descartar")}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
