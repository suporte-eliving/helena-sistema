"use client";
/**
 * Parcelas de um contrato de honorários — o calendário de pagamento.
 *
 * Pagar NÃO cria uma tabela de "pagamento" própria do módulo (DIRC "integrar"):
 * a rota cria um `financial_entries` do caixa núcleo e liga por
 * `financial_entry_id`. Por isso pagar pede uma CONTA, a mesma lista do
 * catálogo financeiro usada em Faturamento.
 */
import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useMoedaDaOrgAtiva } from "@/hooks/auth/AuthProvider";
import { Button } from "@/components/ui/button";
import { showApiError } from "@/components/feedback/ApiErrorToast";
import { useT } from "@/hooks/i18n/useT";
import { useTagDeIdioma } from "@/hooks/i18n/useLocaleDeData";
import { apiClient } from "@/lib/api/client";
import { MOEDA_PADRAO, formatCents, parseReaisToCents } from "@/lib/money";
import { randomId } from "@/lib/random-id";

type Parcela = {
  id: string;
  contrato_id: string;
  numero: number;
  vencimento: string;
  valor_cents: number;
  /** A moeda da própria parcela (#3379): a da organização quando ela nasceu. */
  currency: string;
  financial_entry_id: string | null;
  status: "pendente" | "pago";
};

type Conta = { id: string; name: string };

export function Parcelas({
  contratoId,
  podeGerenciar,
}: {
  contratoId: string;
  podeGerenciar: boolean;
}) {
  const t = useT();
  const tagDoIdioma = useTagDeIdioma();
  const qc = useQueryClient();
  const [contaId, setContaId] = useState("");

  const parcelas = useQuery({
    queryKey: ["honorarios", "parcelas", contratoId],
    queryFn: async () =>
      (
        await apiClient.get<{ data: Parcela[] }>(
          `/api/v1/honorarios/contratos/${contratoId}/parcelas`,
        )
      ).data,
  });

  const contas = useQuery({
    queryKey: ["financeiro", "catalogo", "contas"],
    queryFn: async () => (await apiClient.get<{ data: Conta[] }>("/api/v1/financeiro/catalogo/contas")).data,
    enabled: podeGerenciar,
  });

  const recarregar = () =>
    qc.invalidateQueries({ queryKey: ["honorarios", "parcelas", contratoId] });

  const criar = useMutation({
    mutationFn: (corpo: Record<string, unknown>) =>
      apiClient.post(`/api/v1/honorarios/contratos/${contratoId}/parcelas`, corpo),
    onSuccess: recarregar,
    onError: showApiError,
  });

  // Uma chave por (parcela, conta) enquanto o pagamento não termina: o segundo
  // clique, ou o retry depois de a rede cair, leva a MESMA chave e o servidor
  // devolve o recibo do primeiro em vez de lançar de novo no caixa.
  const chavesDoPagamento = useRef(new Map<string, string>());
  const chaveDoPagamento = (id: string) => {
    const alvo = `${id}:${contaId}`;
    let chave = chavesDoPagamento.current.get(alvo);
    if (!chave) {
      chave = randomId();
      chavesDoPagamento.current.set(alvo, chave);
    }
    return chave;
  };

  const pagar = useMutation({
    mutationFn: (id: string) =>
      apiClient.post(
        `/api/v1/honorarios/parcelas/${id}/pagar`,
        { account_id: contaId },
        { idempotencyKey: chaveDoPagamento(id) },
      ),
    onSuccess: (_resposta, id) => {
      chavesDoPagamento.current.delete(`${id}:${contaId}`);
      return recarregar();
    },
    onError: showApiError,
  });

  const lista = parcelas.data ?? [];
  const proximoNumero = lista.reduce((max, p) => Math.max(max, p.numero), 0) + 1;

  return (
    <section className="rounded-lg border border-border bg-surface p-5 shadow-xs">
      <h2 className="mb-3 border-b border-border/60 pb-2 text-sm font-semibold tracking-tight text-text">
        {t("Parcelas")}
      </h2>

      {podeGerenciar ? (
        <FormularioDeParcela
          proximoNumero={proximoNumero}
          criando={criar.isPending}
          onCriar={(corpo) => criar.mutate(corpo)}
        />
      ) : null}

      {podeGerenciar ? (
        <label className="mb-4 flex max-w-xs flex-col gap-1 text-xs font-medium text-text-muted">
          {t("Conta para receber o pagamento")}
          <select
            value={contaId}
            data-testid="parcela-conta"
            onChange={(e) => setContaId(e.target.value)}
            className="rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-sm text-text transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          >
            <option value="">{t("Escolha")}</option>
            {(contas.data ?? []).map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}

      {lista.length === 0 ? (
        <p className="py-4 text-center text-sm text-text-muted">{t("Nenhuma parcela ainda.")}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border text-left text-xs font-medium text-text-muted">
                <th scope="col" className="pb-2.5 pr-4">
                  {t("Número")}
                </th>
                <th scope="col" className="pb-2.5 pr-4">
                  {t("Vencimento")}
                </th>
                <th scope="col" className="pb-2.5 pr-4 text-right">
                  {t("Valor")}
                </th>
                <th scope="col" className="pb-2.5 pr-4 text-right">
                  {t("Situação")}
                </th>
                {podeGerenciar ? (
                  <th scope="col" className="w-24 pb-2.5 text-right">
                    {t("Ações")}
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {lista.map((p) => (
                <tr
                  key={p.id}
                  className="border-b border-border/50 transition-colors last:border-b-0 hover:bg-surface-elevated/40"
                  data-testid={`parcela-${p.id}`}
                >
                  <td className="py-2.5 pr-4 font-medium text-text-muted tabular-nums">
                    #{p.numero}
                  </td>
                  <td className="whitespace-nowrap py-2.5 pr-4 text-text tabular-nums">
                    {new Date(p.vencimento).toLocaleDateString(tagDoIdioma)}
                  </td>
                  <td className="whitespace-nowrap py-2.5 pr-4 text-right font-medium text-text tabular-nums">
                    {formatCents(p.valor_cents, p.currency)}
                  </td>
                  <td className="whitespace-nowrap py-2.5 pr-4 text-right text-xs text-text-muted">
                    {p.status === "pago" ? t("pago") : t("pendente")}
                  </td>
                  {podeGerenciar ? (
                    <td className="w-24 whitespace-nowrap py-2.5 text-right">
                      {p.status === "pendente" ? (
                        <button
                          type="button"
                          disabled={!contaId || pagar.isPending}
                          onClick={() => pagar.mutate(p.id)}
                          className="rounded-sm text-xs font-medium text-accent transition-colors hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                          data-testid={`pagar-parcela-${p.id}`}
                        >
                          {t("Pagar")}
                        </button>
                      ) : null}
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function FormularioDeParcela({
  proximoNumero,
  criando,
  onCriar,
}: {
  proximoNumero: number;
  criando: boolean;
  onCriar: (corpo: Record<string, unknown>) => void;
}) {
  const t = useT();
  const [numero, setNumero] = useState(String(proximoNumero));
  const [vencimento, setVencimento] = useState("");
  const [valor, setValor] = useState("");

  // A moeda da organização é a régua do valor digitado (#3367): em dólar `1,300`
  // é mil e trezentos. O leitor de sessão é a mesma coluna
  // (`organizations.currency`) que `moedaDaOrganizacao` lê no servidor para
  // GRAVAR a parcela (#3379) — a régua de quem digita e a unidade da linha são a
  // mesma, senão o número sai certo e o rótulo errado.
  const moeda = useMoedaDaOrgAtiva() ?? MOEDA_PADRAO;
  const cents = parseReaisToCents(valor, moeda);
  const pode = !criando && Number(numero) > 0 && vencimento !== "" && cents !== null;

  return (
    <form
      className="mb-4 flex flex-wrap items-end gap-3 border-b border-border pb-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!pode) return;
        onCriar({ numero: Number(numero), vencimento, valor_cents: cents });
        setNumero(String(proximoNumero + 1));
        setVencimento("");
        setValor("");
      }}
    >
      <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
        {t("Número")}
        <input
          value={numero}
          type="number"
          min={1}
          data-testid="parcela-numero"
          onChange={(e) => setNumero(e.target.value)}
          className="w-20 rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-right text-sm text-text tabular-nums transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        />
      </label>

      <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
        {t("Vencimento")}
        <input
          type="date"
          value={vencimento}
          data-testid="parcela-vencimento"
          onChange={(e) => setVencimento(e.target.value)}
          className="rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-sm text-text tabular-nums transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        />
      </label>

      <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
        {t("Valor")}
        <input
          value={valor}
          inputMode="decimal"
          placeholder="0,00"
          data-testid="parcela-valor"
          onChange={(e) => setValor(e.target.value)}
          className="w-28 rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-right text-sm text-text tabular-nums transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        />
      </label>

      <Button type="submit" disabled={!pode} data-testid="criar-parcela">
        {t("Adicionar parcela")}
      </Button>
    </form>
  );
}
