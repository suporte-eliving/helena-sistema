"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { formatCents } from "@/lib/money";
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

interface Confirmacao {
  titulo: string;
  descricao: string;
  acao: string;
  remover: boolean;
  executar: () => Promise<unknown>;
}

function EstadoConsulta({
  titulo,
  erro,
  buscando,
  tentarNovamente,
}: {
  titulo: string;
  erro: boolean;
  buscando: boolean;
  tentarNovamente: () => void;
}) {
  const t = useT();
  return (
    <div
      role={erro ? "alert" : "status"}
      className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface p-4 text-sm"
    >
      <p>
        <strong>{titulo}</strong> ·{" "}
        {erro ? t("Não foi possível carregar os dados.") : t("Carregando dados…")}
      </p>
      {erro ? (
        <Button type="button" variant="outline" disabled={buscando} onClick={tentarNovamente}>
          {buscando ? t("Aguarde…") : t("Tentar novamente")}
        </Button>
      ) : null}
    </div>
  );
}

export function OperacoesClient({
  abaInicial = "fornecedores",
  moedaPadrao,
  podeGerenciar,
  podeSocietario,
}: {
  abaInicial?: AbaOperacional;
  moedaPadrao: string;
  podeGerenciar: boolean;
  podeSocietario: boolean;
}) {
  const t = useT();
  const qc = useQueryClient();
  const [aba, setAba] = useState<AbaOperacional>(abaInicial);
  const [confirmacao, setConfirmacao] = useState<Confirmacao | null>(null);
  const [executando, setExecutando] = useState(false);
  const emCurso = useRef(false);
  const origem = useRef<HTMLElement | null>(null);

  const resumo = useQuery({
    queryKey: ["operacoes-resumo"],
    queryFn: async () =>
      (await apiClient.get<{ data: ResumoPayload }>("/api/v1/operacoes/resumo")).data,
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
      (await apiClient.get<{ data: AtoSocietarioRow[] }>("/api/v1/operacoes/atos-societarios"))
        .data,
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
    } catch (err) {
      showApiError(err);
      return false;
    }
    await recarregarTudo();
    return true;
  }

  function solicitarConfirmacao(acao: Confirmacao) {
    origem.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setConfirmacao(acao);
  }

  function removerRegistro(entidade: string, id: string, nome: string) {
    solicitarConfirmacao({
      titulo: t("Confirmar remoção"),
      descricao: `${nome} · ${t("Esta ação não pode ser desfeita.")}`,
      acao: t("Remover"),
      remover: true,
      executar: () => apiClient.delete(`/api/v1/operacoes/${entidade}/${id}`),
    });
  }

  async function confirmar() {
    if (!confirmacao || emCurso.current) return;
    emCurso.current = true;
    setExecutando(true);
    try {
      await confirmacao.executar();
      if (!confirmacao.remover) {
        // Provisionar e pagar afetam o caixa e os relatórios mesmo com essas telas fechadas.
        void qc.invalidateQueries({ queryKey: ["lancamentos"] });
        for (const painel of ["financeiro", "dre", "orcamento", "fluxo-projetado"]) {
          void qc.invalidateQueries({ queryKey: ["relatorio", painel] });
        }
      }
      await recarregarTudo();
    } catch (err) {
      showApiError(err);
    } finally {
      emCurso.current = false;
      setExecutando(false);
      setConfirmacao(null);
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

  const consultas = {
    fornecedores: [fornecedores],
    obrigacoes: [obrigacoes],
    contratos: [contratos],
    ativos: [ativos],
    entregas: [entregas],
    societario: [socios, atos],
  }[aba];
  const erroLista = consultas.some((q) => q.isError);
  const listaDisponivel = consultas.every((q) => q.data !== undefined);
  const resumoDisponivel = resumo.isSuccess && !!resumo.data?.atencao;

  return (
    <div className="flex flex-col gap-5">
      {resumoDisponivel && !resumo.isFetching ? (
        <FaixaAtencaoOperacional atencao={resumo.data.atencao} onSelecionarAba={setAba} />
      ) : (
        <EstadoConsulta
          titulo={t("Faixa de Atenção Imediata")}
          erro={resumo.isError || (resumo.isSuccess && !resumo.data?.atencao)}
          buscando={resumo.isFetching}
          tentarNovamente={() => void resumo.refetch()}
        />
      )}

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
            className={`rounded-md px-3.5 py-2 text-sm font-medium transition-[color,background-color,box-shadow,transform] duration-150 ease-out focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden active:scale-[0.98] max-md:min-h-11 ${
              aba === item.id
                ? "bg-surface-elevated text-text shadow-xs ring-1 ring-border/80"
                : "text-text-muted hover:bg-surface-elevated/60 hover:text-text"
            }`}
          >
            {item.rotulo}
          </button>
        ))}
      </nav>

      {erroLista || !listaDisponivel ? (
        <EstadoConsulta
          titulo={abas.find((item) => item.id === aba)?.rotulo ?? t("Áreas operacionais")}
          erro={erroLista}
          buscando={consultas.some((q) => q.isFetching)}
          tentarNovamente={() => {
            for (const consulta of consultas) {
              if (consulta.isError) void consulta.refetch();
            }
          }}
        />
      ) : null}

      {/* Em uma falha de atualização, preservar o formulário sem permitir ações sobre dados antigos. */}
      {listaDisponivel ? (
        <div inert={erroLista || (aba === "obrigacoes" && !resumoDisponivel)}>
          {aba === "fornecedores" ? (
            <SecaoFornecedores
              itens={fornecedores.data ?? []}
              podeGerenciar={podeGerenciar}
              onCriar={(p) => criarRegistro("fornecedores", p)}
              onRemover={(id, nome) => removerRegistro("fornecedores", id, nome)}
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
              onLancarNoCaixa={(ob, conta, pagarAgora) => {
                const valor = formatCents(ob.amount_cents, ob.currency);
                solicitarConfirmacao({
                  titulo: pagarAgora ? t("Pagar no caixa") : t("Provisionar"),
                  descricao: `${ob.title} · ${valor} · ${t("Conta")} ${conta.name} (${conta.currency})`,
                  acao: t("Confirmar"),
                  remover: false,
                  executar: () =>
                    apiClient.post(`/api/v1/operacoes/obrigacoes/${ob.id}/lancar`, {
                      account_id: conta.id,
                      pagar_agora: pagarAgora,
                    }),
                });
              }}
              onRemover={(id, nome) => removerRegistro("obrigacoes", id, nome)}
            />
          ) : null}

          {aba === "contratos" ? (
            <SecaoContratos
              itens={contratos.data ?? []}
              moedaPadrao={moedaPadrao}
              podeGerenciar={podeGerenciar}
              onCriar={(p) => criarRegistro("contratos", p)}
              onRemover={(id, nome) => removerRegistro("contratos", id, nome)}
            />
          ) : null}

          {aba === "ativos" ? (
            <SecaoAtivos
              itens={ativos.data ?? []}
              moedaPadrao={moedaPadrao}
              podeGerenciar={podeGerenciar}
              onCriar={(p) => criarRegistro("ativos", p)}
              onRemover={(id, nome) => removerRegistro("ativos", id, nome)}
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
              onRemover={(id, nome) => removerRegistro("entregas", id, nome)}
            />
          ) : null}

          {aba === "societario" ? (
            <SecaoSocietario
              socios={socios.data ?? []}
              atos={atos.data ?? []}
              moedaPadrao={moedaPadrao}
              podeSocietario={podeSocietario}
              onCriarSocio={(p) => criarRegistro("socios", p)}
              onRemoverSocio={(id, nome) => removerRegistro("socios", id, nome)}
              onCriarAto={(p) => criarRegistro("atos-societarios", p)}
              onRemoverAto={(id, nome) => removerRegistro("atos-societarios", id, nome)}
            />
          ) : null}
        </div>
      ) : null}

      <AlertDialog
        open={!!confirmacao}
        onOpenChange={(aberto) => {
          if (!aberto && !emCurso.current) setConfirmacao(null);
        }}
      >
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            if (origem.current?.isConnected) {
              event.preventDefault();
              origem.current.focus();
            }
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{confirmacao?.titulo}</AlertDialogTitle>
            <AlertDialogDescription className="break-words">
              {confirmacao?.descricao}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={executando}>{t("Cancelar")}</AlertDialogCancel>
            <Button
              type="button"
              variant={confirmacao?.remover ? "destructive" : "primary"}
              disabled={executando}
              onClick={() => void confirmar()}
            >
              {executando ? t("Aguarde…") : confirmacao?.acao}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
