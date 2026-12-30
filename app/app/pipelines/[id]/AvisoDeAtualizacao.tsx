"use client";

import { useEffect, useRef, useState } from "react";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { HEADER_ORG_DA_ABA, orgDaAba } from "@/lib/auth/org-da-aba";
import type { Lead } from "@/lib/types/leads";

type Props = {
  empresa: string;
  funil: string;
  canal: string;
  visiveis: Pick<Lead, "id" | "updated_at">[];
  pedido: string | null;
  atualizadoEm: number;
  lendo: boolean;
  divergencia: number | null;
  atualizar: () => void;
};

type Motivo = "mudanca" | "indisponivel";

export function AvisoDeAtualizacao({
  empresa, funil, canal, visiveis, pedido, atualizadoEm, lendo, divergencia, atualizar,
}: Props) {
  const t = useT();
  const itens = visiveis.slice(0, 16).map(({ id, updated_at }) => [id, updated_at]);
  const manter = itens.some(([id]) => id === pedido) ? pedido : null;
  const cabecalho = itens.length ? JSON.stringify({ itens, manter }) : null;
  const atual = useRef({ atualizadoEm, cabecalho, lendo });
  const pendente = useRef<AbortController | null>(null);
  const [aviso, setAviso] = useState<{ motivo: Motivo; versao: number; amostra: string } | null>(null);
  const [vista, setVista] = useState(divergencia);

  useEffect(() => {
    atual.current = { atualizadoEm, cabecalho, lendo };
    return () => pendente.current?.abort();
  }, [atualizadoEm, cabecalho, lendo]);

  // Uma conferência por assinatura. O refetch de segurança continua com o prazo de 45 s.
  useEffect(() => {
    if (canal !== "subscribed") return;
    const controle = new AbortController();
    const ocultar = () => {
      if (document.visibilityState !== "visible") controle.abort();
    };
    async function conferir() {
      const inicio = atual.current;
      const amostra = inicio.cabecalho;
      if (!amostra || inicio.lendo || document.visibilityState !== "visible" ||
          controle.signal.aborted || orgDaAba()?.orgId !== empresa) return;
      pendente.current = controle;
      const prazo = window.setTimeout(() => {
        if (controle.signal.aborted) return;
        controle.abort();
        if (atual.current === inicio && orgDaAba()?.orgId === empresa && document.visibilityState === "visible") {
          setAviso({ motivo: "indisponivel", versao: inicio.atualizadoEm, amostra });
        }
      }, 3500);
      let motivo: Motivo | null = "indisponivel";
      try {
        const r = await apiClient.get<{ data: { mudou: boolean } }>(
          `/api/v1/pipelines/${funil}/board`,
          {
            signal: controle.signal,
            timeoutMs: 3000,
            headers: { [HEADER_ORG_DA_ABA]: empresa, "X-Revisao-Quadro": amostra },
          },
        );
        if (typeof r?.data?.mudou === "boolean") motivo = r.data.mudou ? "mudanca" : null;
      } catch {
        // Sem confirmação, o estado do socket sozinho não comprova a entrega.
      } finally {
        window.clearTimeout(prazo);
        if (pendente.current === controle) pendente.current = null;
      }
      if (controle.signal.aborted || atual.current !== inicio || orgDaAba()?.orgId !== empresa ||
          document.visibilityState !== "visible") return;
      setAviso(motivo ? { motivo, versao: inicio.atualizadoEm, amostra } : null);
    }
    const timer = window.setTimeout(() => void conferir(), 9000);
    document.addEventListener("visibilitychange", ocultar);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", ocultar);
      controle.abort();
    };
  }, [canal, empresa, funil]);

  // Uma perda descoberta na releitura já foi corrigida. A mensagem é diferente e expira.
  useEffect(() => {
    if (!divergencia || divergencia === vista) return;
    const timer = window.setTimeout(() => setVista(divergencia), 6000);
    return () => window.clearTimeout(timer);
  }, [divergencia, vista]);

  const interrompido = ["closed", "channel_error", "timed_out"].includes(canal);
  const atualNaTela = aviso && aviso.versao === atualizadoEm && aviso.amostra === cabecalho
    ? aviso.motivo : null;
  const motivo = interrompido ? "indisponivel" : atualNaTela;
  const recuperado = divergencia && divergencia !== vista;
  if (!motivo && !recuperado) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="aviso-atualizacao-funil"
      data-motivo={motivo ?? "recuperado"}
      className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-surface-elevated/50 px-3 py-2 text-sm text-text-primary"
    >
      {motivo === "mudanca"
        ? t("Este funil tem alterações que ainda não apareceram. O quadro está desatualizado.")
        : motivo === "indisponivel"
          ? t("Não foi possível confirmar as atualizações em tempo real deste funil.")
          : t("O quadro foi atualizado após uma falha na entrega em tempo real.")}
      {motivo && (
        <button type="button" onClick={atualizar} disabled={lendo} className="font-medium text-accent underline">
          {t("Atualizar agora")}
        </button>
      )}
    </div>
  );
}
