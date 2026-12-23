"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import type { ResumoAtencaoOperacional } from "@/lib/operacoes/schemas";

import {
  SecaoAtivos,
  SecaoEntregas,
  SecaoSocietario,
  type AtivoRow,
  type AtoSocietarioRow,
  type EntregaRow,
  type SocioRow,
} from "./_abas-ativos-entregas-societario";
import {
  SecaoContratos,
  SecaoFornecedores,
  SecaoObrigacoes,
  type ContratoRow,
  type FornecedorRow,
  type ObrigacaoRow,
} from "./_abas-financeiro-contratos";
import { FaixaAtencaoOperacional, type AbaOperacional } from "./_faixa-atencao";

interface ResumoPayload {
  hoje: string;
  atencao: ResumoAtencaoOperacional;
  contagens: {
    fornecedores_ativos: number;
    obrigacoes_abertas: number;
    contratos_ativos: number;
    ativos_ativos: number;
    entregas_em_aberto: number;
    socios_ativos: number;
    participacao_societaria_pct: number;
    atos_vigentes: number;
  };
  fornecedores_opcoes: Array<{ id: string; legal_name: string }>;
  contas_financeiras: Array<{ id: string; name: string; currency: string }>;
  planos_saida: Array<{ id: string; name: string }>;
}

const ATENCAO_VAZIA: ResumoAtencaoOperacional = {
  obrigacoes_vencidas: 0,
  obrigacoes_proximos_7d: 0,
  contratos_renovacao: 0,
  ativos_expirando_15d: 0,
  entregas_atrasadas: 0,
  total_alertas: 0,
  itens_criticos: [],
};

export function OperacoesClient({
  moedaPadrao,
  podeGerenciar,
  podeSocietario,
}: {
  moedaPadrao: string;
  podeGerenciar: boolean;
  podeSocietario: boolean;
}) {
  const t = useT();
  const qc = useQueryClient();
  const [aba, setAba] = useState<AbaOperacional>("fornecedores");

  const resumo = useQuery({
    queryKey: ["operacoes-resumo"],
    queryFn: async () => (await apiClient.get<{ data: ResumoPayload }>("/api/v1/operacoes/resumo")).data,
  });

  const fornecedores = useQuery({
    queryKey: ["operacoes", "fornecedores"],
    enabled: aba === "fornecedores",
    queryFn: async () =>
      (await apiClient.get<{ data: FornecedorRow[] }>("/api/v1/operacoes/fornecedores")).data,
  });

  const obrigacoes = useQuery({
    queryKey: ["operacoes", "obrigacoes"],
    enabled: aba === "obrigacoes",
    queryFn: async () =>
      (await apiClient.get<{ data: ObrigacaoRow[] }>("/api/v1/operacoes/obrigacoes")).data,
  });

  const contratos = useQuery({
    queryKey: ["operacoes", "contratos"],
    enabled: aba === "contratos",
    queryFn: async () =>
      (await apiClient.get<{ data: ContratoRow[] }>("/api/v1/operacoes/contratos")).data,
  });

  const ativos = useQuery({
    queryKey: ["operacoes", "ativos"],
    enabled: aba === "ativos",
    queryFn: async () =>
      (await apiClient.get<{ data: AtivoRow[] }>("/api/v1/operacoes/ativos")).data,
  });

  const entregas = useQuery({
    queryKey: ["operacoes", "entregas"],
    enabled: aba === "entregas",
    queryFn: async () =>
      (await apiClient.get<{ data: EntregaRow[] }>("/api/v1/operacoes/entregas")).data,
  });

  const socios = useQuery({
    queryKey: ["operacoes", "socios"],
    enabled: aba === "societario",
    queryFn: async () =>
      (await apiClient.get<{ data: SocioRow[] }>("/api/v1/operacoes/socios")).data,
  });

  const atos = useQuery({
    queryKey: ["operacoes", "atos-societarios"],
    enabled: aba === "societario",
    queryFn: async () =>
      (await apiClient.get<{ data: AtoSocietarioRow[] }>("/api/v1/operacoes/atos-societarios")).data,
  });

  async function recarregarTudo() {
    await Promise.all([
      qc.invalidateQueries({ queryKey: ["operacoes-resumo"] }),
      qc.invalidateQueries({ queryKey: ["operacoes"] }),
    ]);
  }

  async function criarRegistro(entidade: string, payload: Record<string, unknown>) {
    try {
      await apiClient.post(`/api/v1/operacoes/${entidade}`, payload);
      await recarregarTudo();
    } catch (err) {
      showApiError(err);
    }
  }

  async function removerRegistro(entidade: string, id: string) {
    try {
      await apiClient.delete(`/api/v1/operacoes/${entidade}/${id}`);
      await recarregarTudo();
    } catch (err) {
      showApiError(err);
    }
  }

  const abas: Array<{ id: AbaOperacional; rotulo: string }> = [
    { id: "fornecedores", rotulo: t("Fornecedores") },
    { id: "obrigacoes", rotulo: t("Obrigações e Impostos") },
    { id: "contratos", rotulo: t("Contratos") },
    { id: "ativos", rotulo: t("Ativos e Licenças") },
    { id: "entregas", rotulo: t("Entregas") },
    { id: "societario", rotulo: t("Societário e Decisões") },
  ];

  return (
    <div className="flex flex-col gap-5">
      <FaixaAtencaoOperacional
        atencao={resumo.data?.atencao ?? ATENCAO_VAZIA}
        onSelecionarAba={setAba}
      />

      <nav
        aria-label={t("Áreas operacionais")}
        className="flex flex-wrap items-center gap-1.5 rounded-lg border border-border bg-surface p-1.5 shadow-xs"
      >
        {abas.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setAba(item.id)}
            data-testid={`aba-operacoes-${item.id}`}
            aria-pressed={aba === item.id}
            className={`rounded-md px-3.5 py-2 text-sm font-medium transition-[color,background-color,box-shadow,transform] duration-150 ease-out active:scale-[0.98] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-11 ${
              aba === item.id
                ? "bg-surface-elevated text-text shadow-xs ring-1 ring-border/80"
                : "text-text-muted hover:bg-surface-elevated/60 hover:text-text"
            }`}
          >
            {item.rotulo}
          </button>
        ))}
      </nav>

      {aba === "fornecedores" ? (
        <SecaoFornecedores
          itens={fornecedores.data ?? []}
          podeGerenciar={podeGerenciar}
          onCriar={(p) => criarRegistro("fornecedores", p)}
          onRemover={(id) => removerRegistro("fornecedores", id)}
        />
      ) : null}

      {aba === "obrigacoes" ? (
        <SecaoObrigacoes
          itens={obrigacoes.data ?? []}
          contas={resumo.data?.contas_financeiras ?? []}
          planosSaida={resumo.data?.planos_saida ?? []}
          fornecedores={resumo.data?.fornecedores_opcoes ?? []}
          moedaPadrao={moedaPadrao}
          podeGerenciar={podeGerenciar}
          onCriar={(p) => criarRegistro("obrigacoes", p)}
          onLancarNoCaixa={async (id, accountId, pagarAgora) => {
            try {
              await apiClient.post(`/api/v1/operacoes/obrigacoes/${id}/lancar`, {
                account_id: accountId,
                pagar_agora: pagarAgora,
              });
              await recarregarTudo();
            } catch (err) {
              showApiError(err);
            }
          }}
          onRemover={(id) => removerRegistro("obrigacoes", id)}
        />
      ) : null}

      {aba === "contratos" ? (
        <SecaoContratos
          itens={contratos.data ?? []}
          moedaPadrao={moedaPadrao}
          podeGerenciar={podeGerenciar}
          onCriar={(p) => criarRegistro("contratos", p)}
          onRemover={(id) => removerRegistro("contratos", id)}
        />
      ) : null}

      {aba === "ativos" ? (
        <SecaoAtivos
          itens={ativos.data ?? []}
          moedaPadrao={moedaPadrao}
          podeGerenciar={podeGerenciar}
          onCriar={(p) => criarRegistro("ativos", p)}
          onRemover={(id) => removerRegistro("ativos", id)}
        />
      ) : null}

      {aba === "entregas" ? (
        <SecaoEntregas
          itens={entregas.data ?? []}
          podeGerenciar={podeGerenciar}
          onCriar={(p) => criarRegistro("entregas", p)}
          onAtualizarStatus={async (id, status) => {
            try {
              await apiClient.patch(`/api/v1/operacoes/entregas/${id}`, { status });
              await recarregarTudo();
            } catch (err) {
              showApiError(err);
            }
          }}
          onRemover={(id) => removerRegistro("entregas", id)}
        />
      ) : null}

      {aba === "societario" ? (
        <SecaoSocietario
          socios={socios.data ?? []}
          atos={atos.data ?? []}
          moedaPadrao={moedaPadrao}
          podeSocietario={podeSocietario}
          onCriarSocio={(p) => criarRegistro("socios", p)}
          onRemoverSocio={(id) => removerRegistro("socios", id)}
          onCriarAto={(p) => criarRegistro("atos-societarios", p)}
          onRemoverAto={(id) => removerRegistro("atos-societarios", id)}
        />
      ) : null}
    </div>
  );
}
