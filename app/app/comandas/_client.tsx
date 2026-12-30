"use client";
/**
 * O balcão.
 *
 * Lista à esquerda, comanda aberta à direita, na mesma tela. Não são duas
 * páginas porque quem está no balcão precisa lançar um item e ver o total mudar
 * sem perder de vista a fila do dia.
 *
 * ⚠️ O TOTAL DE UMA COMANDA ABERTA VEM DA API, e não de uma soma local paralela.
 * `sales.total_cents` só é gravado na finalização, e a rota devolve o derivado —
 * recalcular aqui criaria um segundo número para a mesma pergunta, e o da tela
 * seria o que a pessoa acredita.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type RefObject, useRef, useState } from "react";
import { z } from "zod";

import { AvisoDaIntencao, avisarFalhaDeCriacao, resultadoDaFalha, useIntencaoDeCriacao } from "@/app/app/_components/useIntencaoDeCriacao";
import { useFocoDaConferencia } from "@/app/app/_components/useFocoDaConferencia";
import type { Envio } from "@/lib/api/intencao-de-criacao";
import { showApiError } from "@/components/feedback/ApiErrorToast";
import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/types";
import { reciboDeEstorno, reciboDeFechamento } from "@/lib/financeiro/recibo-de-comanda";
import { HEADER_ORG_DA_ABA } from "@/lib/auth/org-da-aba";
import { formatCents, parseReaisToCents } from "@/lib/money";

import { IncluirProduto } from "./_produto";
import { AtendimentosSemComanda, type Pendente } from "./_pendentes";

type Item = {
  id: string;
  product_id?: string | null;
  product_controls_stock?: boolean;
  description: string;
  quantity: number;
  unit_price_cents: number;
  discount_cents: number;
  total_cents: number;
  commission_percent: number;
  attendant_user_id: string | null;
  event_type_id: string | null;
};

type Comanda = {
  id: string;
  number: number;
  status: "open" | "finalized" | "cancelled";
  contact_id: string | null;
  discount_cents: number;
  total_cents: number;
  currency: string;
  notes: string | null;
  finalized_at: string | null;
  reversed_at: string | null;
  stock_returned?: boolean;
  sale_items?: Item[];
};

type Forma = { id: string; name: string; account_id: string | null; is_active?: boolean };

const reciboDoLote = z.object({
  faturados: z.number().int().nonnegative(),
  pulados: z.record(z.string(), z.number().int().nonnegative()),
  numeros: z.array(z.number().int().positive()),
});
type ResumoLote = z.infer<typeof reciboDoLote>;

function ResumoDoLote({ dados }: { dados: ResumoLote }) {
  const t = useT();
  const motivo = (codigo: string, quantidade: number) => {
    switch (codigo) {
      case "indisponivel": return t("Atendimento indisponível");
      case "comanda_sem_valor": return t("Sem valor a cobrar");
      case "comanda_fechada": return t("Comanda fechada");
      case "sem_preco": return t("sem preço no serviço");
      case "ja_faturado": return t("Já faturado");
      case "appointment_human_confirmation_required":
        return quantidade === 1
          ? t("Confirme o atendimento na agenda com sua conta antes de finalizar a comanda.")
          : t("Confirme os atendimentos na agenda com sua conta antes de finalizar as comandas.");
      case "appointment_not_started":
        return quantidade === 1
          ? t("O horário do atendimento ainda não chegou. Confira a agenda antes de finalizar a comanda.")
          : t("O horário dos atendimentos ainda não chegou. Confira a agenda antes de finalizar as comandas.");
      case "ja_aberta": return t("Comanda já aberta, sem cobrança confirmada");
      case "erro_ao_abrir": return t("Não foi possível abrir a comanda");
      case "erro_no_item": return t("Não foi possível incluir o item");
      case "erro_ao_finalizar": return t("Não foi possível finalizar a comanda");
      case "forma_invalida": return t("Forma de pagamento inválida");
      case "sem_confirmacao": return t("Sem confirmação");
      case "forma_sem_conta": return t("Forma sem conta de destino");
      case "conta_inativa_ou_invalida": return t("Conta inativa ou inválida");
      case "moeda_da_conta_divergente": return t("Moeda da conta incompatível");
      default: return t("Não faturado");
    }
  };
  return (
    <div role="status" data-testid="resumo-faturamento-lote" className="rounded-lg border border-border p-3 text-sm">
      <p>{t("Atendimentos faturados")}: {dados.faturados}</p>
      {dados.numeros.length ? <p>{t("Números das comandas")}: {dados.numeros.join(", ")}</p> : null}
      {Object.entries(dados.pulados).map(([codigo, quantidade]) => {
        if (quantidade <= 0) return null;
        const texto = motivo(codigo, quantidade);
        if (codigo === "appointment_human_confirmation_required" || codigo === "appointment_not_started") {
          return <p key={codigo}>{quantidade} {quantidade === 1 ? t("atendimento") : t("atendimentos")}. {texto}</p>;
        }
        return <p key={codigo}>{texto}: {quantidade}</p>;
      })}
    </div>
  );
}
type Tipo = { id: string; name: string; default_price_cents: number | null };

const ROTULO_DO_STATUS: Record<Comanda["status"], string> = {
  open: "Aberta",
  finalized: "Finalizada",
  cancelled: "Cancelada",
};

export function Comandas({
  podeLancar,
  podeEstornar,
  orgIdDaAba,
  podeVenderProduto = false,
  moedaDaOrg,
}: {
  podeLancar: boolean;
  podeEstornar: boolean;
  orgIdDaAba?: string;
  podeVenderProduto?: boolean;
  /** A moeda da organização (#1531) — repassada aos pendentes, que não têm outra. */
  moedaDaOrg: string;
}) {
  const t = useT();
  const qc = useQueryClient();
  const orgDoCatalogo = podeVenderProduto && podeLancar ? orgIdDaAba : undefined;
  const cabecalhoDaVenda = orgIdDaAba ? { headers: { [HEADER_ORG_DA_ABA]: orgIdDaAba } } : {};
  const [abertaId, setAbertaId] = useState<string | null>(null);
  const abrindo = useRef(false);
  const fechando = useRef(false);
  const [conferirEstorno, setConferirEstorno] = useState(new Set<string>());
  const [conferirFechamento, setConferirFechamento] = useState(new Set<string>());
  const [resumoLote, setResumoLote] = useState<ResumoLote | null>(null);
  const [conferirLote, setConferirLote] = useState(false);
  const abertura = useIntencaoDeCriacao("comanda", "nova");
  const itemPendente = useIntencaoDeCriacao("item", abertaId ?? "");
  const { conferir: conferirAbertura } = abertura;
  const { conferir: conferirItens } = itemPendente;
  const { aviso: avisoAberturaRef, envio: envioAberturaRef } = useFocoDaConferencia(conferirAbertura);
  const { aviso: avisoItemRef, envio: envioItemRef } = useFocoDaConferencia(conferirItens);

  const lista = useQuery({
    queryKey: ["comandas"],
    queryFn: async () => (await apiClient.get<{ data: Comanda[] }>("/api/v1/financeiro/comandas")).data,
  });

  const detalhe = useQuery({
    queryKey: ["comandas", abertaId],
    enabled: Boolean(abertaId),
    queryFn: async () =>
      (await apiClient.get<{ data: Comanda }>(`/api/v1/financeiro/comandas/${abertaId}`)).data,
  });

  const formas = useQuery({
    queryKey: ["financeiro", "catalogo", "formas_de_pagamento"],
    queryFn: async () =>
      (await apiClient.get<{ data: Forma[] }>("/api/v1/financeiro/catalogo/formas_de_pagamento"))
        .data,
  });

  const tipos = useQuery({
    queryKey: ["agenda", "tipos"],
    queryFn: async () => (await apiClient.get<{ data: Tipo[] }>("/api/v1/agenda/tipos")).data,
  });

  const recarregar = () => {
    void qc.invalidateQueries({ queryKey: ["comandas"] });
    // A lista de pendentes encolhe a cada comanda aberta a partir de um
    // agendamento. Sem invalidar, o atendimento recém-faturado continuaria
    // oferecido para faturar de novo.
    void qc.invalidateQueries({ queryKey: ["comandas", "pendentes"] });
    // A finalização dá o ponto de fidelidade. Sem invalidar, o saldo ao lado do
    // número da comanda continuaria mostrando o de antes da venda.
    void qc.invalidateQueries({ queryKey: ["fidelidade"] });
  };

  const abrir = useMutation({
    mutationFn: async (envio: Envio) => {
      const r = await apiClient.post<{ data: Pick<Comanda, "id" | "status"> }>(
        "/api/v1/financeiro/comandas", {}, { retryOn503: false, idempotencyKey: envio.id },
      );
      if (!z.string().uuid().safeParse(r?.data?.id).success || r.data.status !== "open") {
        throw new Error(t("Não foi possível confirmar a abertura. Confira a lista de comandas antes de repetir."));
      }
      return r.data.id;
    },
    onSuccess: (id, envio) => {
      envio.concluir("liberar");
      setAbertaId(id);
      recarregar();
    },
    onError: (erro, envio) => {
      const resultado = envio.concluir(resultadoDaFalha(erro));
      avisarFalhaDeCriacao(erro);
      if (resultado !== "liberar") recarregar();
    },
    onSettled: () => { abrindo.current = false; },
  });

  const incluirItem = useMutation({
    mutationFn: async ({ corpo, envio }: { corpo: Record<string, unknown>; envio: Envio }) => {
      const r = await apiClient.post<{ data: Partial<Item> }>(
        `/api/v1/financeiro/comandas/${abertaId}/itens`, corpo,
        { retryOn503: false, idempotencyKey: envio.id, ...cabecalhoDaVenda },
      );
      const item = r?.data;
      if (!item || !z.string().uuid().safeParse(item.id).success ||
          item.description !== corpo.description || item.quantity !== corpo.quantity ||
          item.unit_price_cents !== corpo.unit_price_cents ||
          (corpo.product_id && (item.product_id !== corpo.product_id ||
            item.product_controls_stock !== corpo.product_controls_stock))) {
        throw new Error(t("Não foi possível confirmar a inclusão. Confira os itens da comanda antes de repetir."));
      }
    },
    onSuccess: (_, { envio }) => {
      envio.concluir("liberar");
      recarregar();
    },
    onError: (erro, { envio }) => {
      const resultado = envio.concluir(resultadoDaFalha(erro));
      avisarFalhaDeCriacao(erro);
      if (resultado !== "liberar" || (erro instanceof ApiError && erro.status === 409)) recarregar();
    },
  });

  function reverCobranca() {
    recarregar();
    void formas.refetch();
  }

  function reverAposRecusa(erro: unknown) {
    showApiError(erro);
    reverCobranca();
  }

  const removerItem = useMutation({
    mutationFn: (itemId: string) =>
      apiClient.delete(`/api/v1/financeiro/comandas/${abertaId}/itens/${itemId}`),
    onSuccess: recarregar,
    onError: reverAposRecusa,
  });

  const alterar = useMutation({
    mutationFn: (corpo: Record<string, unknown>) =>
      apiClient.patch(`/api/v1/financeiro/comandas/${abertaId}`, corpo),
    onSuccess: recarregar,
    onError: reverAposRecusa,
  });

  const finalizar = useMutation({
    mutationFn: async ({ venda, corpo }: {
      venda: Pick<Comanda, "id" | "number" | "total_cents" | "currency"> & { baixa?: number };
      corpo: Record<string, unknown>;
    }) => {
      const { id } = venda;
      const r = await apiClient.post<{ data?: unknown }>(
        `/api/v1/financeiro/comandas/${id}/finalizar`, corpo, { retryOn503: false, ...cabecalhoDaVenda },
      );
      const recibo = reciboDeFechamento(r?.data, id);
      if (!recibo || (!recibo.ja_finalizada && venda.baixa !== undefined && recibo.stock_debited !== venda.baixa) ||
          (recibo.number !== undefined && recibo.number !== venda.number) ||
          (recibo.total_cents !== undefined && recibo.total_cents !== venda.total_cents) ||
          (recibo.currency !== undefined && recibo.currency !== venda.currency)) {
        throw new Error(t("Não foi possível confirmar o fechamento. Confira a comanda antes de repetir."));
      }
    },
    onSuccess: recarregar,
    onError: (erro, { venda: { id } }) => {
      if (resultadoDaFalha(erro) !== "recusa") {
        // A própria tela orienta a conferir. Não sugerir outra tentativa
        // enquanto o servidor ainda não confirmou a primeira gravação.
        setConferirFechamento((atuais) => new Set(atuais).add(id));
        reverCobranca();
      } else {
        reverAposRecusa(erro);
      }
    },
    onSettled: () => { fechando.current = false; },
  });

  const estornar = useMutation({
    mutationFn: async ({ id, reason, repor }: { id: string; reason: string; repor: number }) => {
      const r = await apiClient.post<{ data?: unknown }>(
        `/api/v1/financeiro/comandas/${id}/estornar`, repor > 0 ? { reason, return_stock: true } : { reason },
        { retryOn503: false, ...cabecalhoDaVenda },
      );
      const recibo = reciboDeEstorno(r?.data, id);
      if (!recibo || Boolean(recibo.stock_returned) !== (repor > 0) ||
          (repor > 0 && !recibo.ja_estornada && recibo.stock_units_returned !== repor)) {
        throw new Error(t("Não foi possível confirmar o estorno. Confira a comanda e o caixa antes de repetir."));
      }
    },
    onSuccess: recarregar,
    onError: (erro, { id }) => {
      if (resultadoDaFalha(erro) !== "recusa") {
        setConferirEstorno((atuais) => new Set(atuais).add(id));
        reverCobranca();
      } else {
        reverAposRecusa(erro);
      }
    },
  });

  const pendentes = useQuery({
    queryKey: ["comandas", "pendentes"],
    enabled: podeLancar,
    queryFn: async () =>
      (await apiClient.get<{ data: Pendente[] }>("/api/v1/financeiro/comandas/pendentes")).data,
  });

  const faturarLote = useMutation({
    mutationFn: async (corpo: { appointment_ids: string[]; payment_method_id: string }) => {
      const r = await apiClient.post<{ data?: unknown }>(
        "/api/v1/financeiro/comandas/faturar-lote", corpo, { retryOn503: false },
      );
      const lido = reciboDoLote.safeParse(r?.data);
      if (lido.success) {
        const { faturados, pulados, numeros } = lido.data;
        const semFaturar = Object.values(pulados).reduce((total, n) => total + n, 0);
        if (faturados + semFaturar === corpo.appointment_ids.length &&
            numeros.length === faturados && new Set(numeros).size === faturados) return lido.data;
      }
      throw new Error(t("Não foi possível confirmar todo o lote. Confira as comandas antes de repetir."));
    },
    onMutate: () => { setResumoLote(null); },
    onSuccess: (dados) => {
      setResumoLote(dados);
      setConferirLote(Boolean(dados.pulados.sem_confirmacao));
      recarregar();
    },
    onError: (erro) => {
      if (resultadoDaFalha(erro) !== "recusa") {
        setConferirLote(true);
        reverCobranca();
      } else {
        reverAposRecusa(erro);
      }
    },
  });

  const comanda = detalhe.data ?? null;
  const moeda = comanda?.currency ?? "BRL";
  const produtos = (comanda?.sale_items ?? []).filter(i => i.product_id);
  const unidadesControladas = produtos.reduce((n, i) => n + (i.product_controls_stock ? i.quantity : 0), 0);
  const podeOperar = produtos.length === 0 || !!orgDoCatalogo;

  // O saldo de pontos do cliente, ao lado da comanda dele. Sem isto, quem está
  // no balcão teria de abrir a ficha em outra tela para saber se o prêmio já
  // pode ser dado — e, na prática, não perguntaria.
  const fidelidade = useQuery({
    queryKey: ["fidelidade", comanda?.contact_id],
    enabled: Boolean(comanda?.contact_id),
    queryFn: async () =>
      (
        await apiClient.get<{ data: { saldo: number } }>(
          `/api/v1/financeiro/fidelidade?contact_id=${comanda?.contact_id}`,
        )
      ).data,
  });

  const ocupada = abrir.isPending || incluirItem.isPending || removerItem.isPending ||
    finalizar.isPending || alterar.isPending || estornar.isPending;
  const bloquearMudanca = ocupada || (abertaId !== null && itemPendente.bloqueado);

  return (
    <div className="grid min-h-0 flex-1 gap-5 lg:grid-cols-[320px_1fr]">
      <section className="flex min-h-0 flex-col gap-3">
        {podeLancar ? (
          <Button
            ref={envioAberturaRef}
            onClick={() => {
              if (abrindo.current || bloquearMudanca || abertura.bloqueado) return;
              const envio = abertura.iniciar();
              if (!envio) return;
              abrindo.current = true;
              abrir.mutate(envio);
            }}
            disabled={bloquearMudanca || abertura.bloqueado}
          >
            {t("Nova comanda")}
          </Button>
        ) : null}

        {lista.isError ? (
          <div role="alert" className="text-sm text-destructive">
            {t("Não foi possível carregar os dados.")}
            <Button type="button" variant="outline" onClick={() => void lista.refetch()}>
              {t("Tentar novamente")}
            </Button>
          </div>
        ) : null}
        <AvisoDaIntencao controle={abertura} />
        {conferirAbertura ? (
          <div ref={avisoAberturaRef} tabIndex={-1} role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
            {t("Não foi possível confirmar a abertura. Confira a lista de comandas antes de repetir.")}
            <Button type="button" variant="outline" disabled={!lista.isSuccess || lista.isFetching}
              onClick={abertura.confirmar}>
              {t("Conferi a lista")}
            </Button>
          </div>
        ) : null}

        <ul className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto" data-testid="lista-de-comandas">
          {(lista.data ?? []).map((c) => (
            <li key={c.id}>
              <button
                type="button"
                onClick={() => setAbertaId(c.id)}
                disabled={ocupada || (itemPendente.comPendencia && itemPendente.bloqueado)}
                aria-pressed={abertaId === c.id}
                data-testid={`comanda-${c.number}`}
                className={`flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-2.5 text-left text-sm transition-[border-color,background-color,transform] duration-150 ease-out active:scale-[0.98] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring ${
                  abertaId === c.id
                    ? "border-accent bg-surface-elevated shadow-xs"
                    : "border-border bg-surface hover:border-border-strong hover:bg-surface-elevated/40"
                }`}
              >
                <span className="min-w-0 truncate">
                  <span className="font-semibold text-text tabular-nums">#{c.number}</span>{" "}
                  <span className="text-xs text-text-muted">{t(ROTULO_DO_STATUS[c.status])}</span>
                </span>
                <span className="shrink-0 font-medium text-text tabular-nums">
                  {formatCents(c.total_cents, c.currency)}
                </span>
              </button>
            </li>
          ))}
          {lista.isSuccess && lista.data.length === 0 ? (
            <li className="rounded-lg border border-dashed border-border bg-surface p-4 text-center text-sm text-text-muted">
              {t("Nenhuma comanda ainda.")}
            </li>
          ) : null}
        </ul>

        {resumoLote ? <ResumoDoLote dados={resumoLote} /> : null}
        {conferirLote ? (
          <div data-testid="aviso-faturamento-lote" role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
            {t("Não foi possível confirmar todo o lote. Confira as comandas antes de repetir.")}
            <Button type="button" variant="outline"
              disabled={!lista.isSuccess || lista.isFetching || !pendentes.isSuccess || pendentes.isFetching}
              onClick={() => setConferirLote(false)}>
              {t("Conferi a lista")}
            </Button>
          </div>
        ) : null}
        {pendentes.isError || formas.isError ? (
          <div role="alert" className="text-sm text-destructive">
            {t("Não foi possível carregar os dados.")}
            <Button variant="outline" type="button" onClick={() => {
              void formas.refetch();
              void pendentes.refetch();
            }}>
              {t("Tentar novamente")}
            </Button>
          </div>
        ) : null}
        <AtendimentosSemComanda
          pendentes={pendentes.data ?? []}
          formas={formas.data ?? []}
          moeda={moedaDaOrg}
          podeLancar={podeLancar}
          pendenteDeEnvio={faturarLote.isPending}
          leituraInvalida={conferirLote || pendentes.isError || pendentes.isFetching || formas.isError || formas.isFetching}
          onFaturar={async (corpo) => {
            try {
              await faturarLote.mutateAsync(corpo);
              return true;
            } catch {
              // O onError mantém a seleção e orienta a conferência do lote.
              return false;
            }
          }}
        />
      </section>

      <section className="min-h-0 overflow-y-auto rounded-lg border border-border bg-surface p-5 shadow-xs">
        {detalhe.isError ? (
          <div role="alert" className="text-sm text-destructive">
            {t("Não foi possível carregar os dados.")}
            <Button type="button" variant="outline" onClick={() => void detalhe.refetch()}>
              {t("Tentar novamente")}
            </Button>
          </div>
        ) : null}
        <AvisoDaIntencao controle={itemPendente} />
        {conferirItens ? (
          <div ref={avisoItemRef} tabIndex={-1} role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
            {t("Não foi possível confirmar a inclusão. Confira os itens da comanda antes de repetir.")}
            <Button type="button" variant="outline" disabled={!detalhe.isSuccess || detalhe.isFetching}
              onClick={itemPendente.confirmar}>
              {t("Conferi a lista")}
            </Button>
          </div>
        ) : null}
        {!comanda ? (
          detalhe.isError ? null : (
            <p className="py-6 text-center text-sm text-text-muted">
              {abertaId ? t("Carregando dados…") : t("Escolha uma comanda à esquerda.")}
            </p>
          )
        ) : (
          <div className="flex flex-col gap-5">
            <header className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border/60 pb-3">
              <h2 className="text-lg font-semibold tracking-tight text-text tabular-nums">
                {t("Comanda")} #{comanda.number}
              </h2>
              <span className="text-sm text-text-muted tabular-nums">
                {comanda.contact_id && fidelidade.data ? (
                  <span className="mr-2 font-medium text-text" data-testid="saldo-de-fidelidade">
                    {fidelidade.data.saldo} {t("ponto(s)")}
                  </span>
                ) : null}
                {t(ROTULO_DO_STATUS[comanda.status])}
                {comanda.reversed_at ? ` · ${t("estornada")}` : ""}
              </span>
            </header>

            {!podeOperar && comanda.status === "open" ? (
              <p role="status" className="text-sm text-text-muted">
                {t("Entre como gestor desta empresa para operar produtos na comanda.")}
              </p>
            ) : null}
            {comanda.reversed_at && unidadesControladas > 0 ? (
              <p role="status" className="text-sm text-text-muted">
                {comanda.stock_returned
                  ? t("Estorno com reposição integral dos produtos controlados.")
                  : t("Estorno financeiro sem reposição de estoque.")}
              </p>
            ) : null}
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border text-left text-xs font-medium text-text-muted">
                    <th scope="col" className="pb-2 pr-4">
                      {t("Descrição")}
                    </th>
                    <th scope="col" className="pb-2 pr-2 text-right">
                      {t("Valor")}
                    </th>
                    <th scope="col" className="w-8 pb-2">
                      <span className="sr-only">{t("Ações")}</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {(comanda.sale_items ?? []).map((i) => (
                    <tr
                      key={i.id}
                      className="border-b border-border/50 transition-colors hover:bg-surface-elevated/40"
                    >
                      <td className="py-2.5 pr-4 text-text">
                        <span className="font-medium">{i.description}</span>
                        {i.product_id ? (
                          <span className="ml-1 text-xs text-text-muted">
                            {i.product_controls_stock ? t("Produto com controle de estoque") : t("Produto sem controle de estoque")}
                          </span>
                        ) : null}
                        {i.quantity > 1 ? (
                          <span className="ml-1 text-text-muted tabular-nums">×{i.quantity}</span>
                        ) : null}
                        {i.commission_percent > 0 ? (
                          <span className="ml-2 text-xs text-text-muted tabular-nums">
                            {t("comissão")} {i.commission_percent}%
                          </span>
                        ) : null}
                      </td>
                      <td className="whitespace-nowrap py-2.5 pr-2 text-right font-medium text-text tabular-nums">
                        {formatCents(i.total_cents, moeda)}
                      </td>
                      <td className="w-8 py-2.5 text-right">
                        {comanda.status === "open" && podeLancar && podeOperar ? (
                          <button
                            type="button"
                            aria-label={t("Remover item")}
                            disabled={bloquearMudanca || detalhe.isError}
                            onClick={() => removerItem.mutate(i.id)}
                            className="rounded-sm px-1 text-text-muted transition-colors hover:text-[color:var(--color-error-fg)] focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            ×
                          </button>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t border-border">
                    <td className="pt-3 pr-4 font-semibold text-text">{t("Total")}</td>
                    <td
                      className="pt-3 pr-2 text-right text-base font-semibold text-text tabular-nums"
                      data-testid="total-da-comanda"
                    >
                      {formatCents(comanda.total_cents, moeda)}
                    </td>
                    <td />
                  </tr>
                </tfoot>
              </table>
            </div>

            {comanda.status === "open" && podeLancar && podeOperar ? (
              <FormularioDeItem
                orgDoCatalogo={orgDoCatalogo}
                key={"item:" + comanda.id}
                tipos={tipos.data ?? []}
                // A régua do preço digitado é a da COMANDA aberta, que é a mesma
                // com que a tela escreve o total ao lado (#3367). Comanda nova
                // nasce na moeda da organização (#2160), então as duas coincidem;
                // uma comanda de antes da troca de moeda continua lida na dela.
                moeda={moeda}
                onIncluir={async (corpo) => {
                  const envio = itemPendente.iniciar();
                  if (!envio) throw new Error("item_pendente");
                  await incluirItem.mutateAsync({ corpo, envio });
                }}
                botaoRef={envioItemRef}
                pendente={bloquearMudanca || detalhe.isError}
              />
            ) : null}

            {comanda.status === "open" && podeLancar && podeOperar ? (
              <Fechamento
                key={"fechar:" + comanda.id}
                formas={formas.data ?? []}
                temValor={Boolean(comanda.sale_items?.length) && Number.isSafeInteger(comanda.total_cents) && comanda.total_cents > 0}
                indisponivel={formas.isError || formas.isFetching || detalhe.isFetching}
                conferir={conferirFechamento.has(comanda.id)}
                onConferir={() => setConferirFechamento((pendencias) => {
                  const nova = new Set(pendencias);
                  nova.delete(comanda.id);
                  return nova;
                })}
                onFinalizar={(corpo) => {
                  if (fechando.current || comanda.id !== abertaId) return;
                  fechando.current = true;
                  const { id, number, total_cents, currency } = comanda;
                  const baixa = produtos.length ? unidadesControladas : undefined;
                  finalizar.mutate({ venda: { id, number, total_cents, currency, baixa }, corpo });
                }}
                onCancelar={() => alterar.mutate({ cancel: true })}
                pendente={bloquearMudanca || detalhe.isError}
                temContato={Boolean(comanda.contact_id)}
              />
            ) : null}

            {comanda.status === "finalized" && !comanda.reversed_at && podeEstornar && podeOperar ? (
              <Estorno
                key={"estornar:" + comanda.id}
                unidadesControladas={unidadesControladas}
                onEstornar={(reason, repor) => estornar.mutateAsync({ id: comanda.id, reason, repor })}
                pendente={ocupada || detalhe.isError || detalhe.isFetching || comanda.id !== abertaId}
                conferir={conferirEstorno.has(comanda.id)}
                onConferir={() => setConferirEstorno((atuais) => {
                  const novas = new Set(atuais);
                  novas.delete(comanda.id);
                  return novas;
                })}
              />
            ) : null}
          </div>
        )}
      </section>
    </div>
  );
}

function FormularioDeItem({
  orgDoCatalogo,
  tipos,
  moeda,
  onIncluir,
  botaoRef,
  pendente,
}: {
  orgDoCatalogo?: string;
  tipos: Tipo[];
  /** A moeda em que o preço é digitado (#3367) — a da comanda aberta. */
  moeda: string;
  onIncluir: (corpo: Record<string, unknown>) => Promise<void>;
  botaoRef: RefObject<HTMLButtonElement | null>;
  pendente: boolean;
}) {
  const t = useT();
  const [catalogo, setCatalogo] = useState(false);
  const [descricao, setDescricao] = useState("");
  const [preco, setPreco] = useState("");
  const [tipoId, setTipoId] = useState("");
  const gravando = useRef(false);

  // O preço é digitado na moeda da comanda e convertido AQUI. `parseReaisToCents`
  // lê o separador pela régua dessa moeda (#3367) e devolve null no que não é
  // dinheiro, e o botão fica desabilitado — em vez de mandar `NaN` para uma rota
  // que lança venda.
  const cents = parseReaisToCents(preco, moeda);
  const podeIncluir = descricao.trim().length > 0 && cents !== null && !pendente;

  const alternar = orgDoCatalogo ? (
    <Button type="button" variant="outline" className="self-start"
      data-testid="alternar-produto" onClick={() => setCatalogo(!catalogo)} disabled={pendente}>
      {catalogo ? t("Voltar para descrição ou serviço") : t("Escolher produto do catálogo")}
    </Button>
  ) : null;
  if (orgDoCatalogo && catalogo) {
    return (
      <>
        {alternar}
        <IncluirProduto orgId={orgDoCatalogo} moeda={moeda} pendente={pendente} botaoRef={botaoRef} onIncluir={onIncluir} />
      </>
    );
  }

  return (
    <>
    {alternar}
    <form
      className="flex flex-wrap items-end gap-2 border-t border-border pt-3"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!podeIncluir || gravando.current) return;
        gravando.current = true;
        try {
          await onIncluir({
            description: descricao.trim(),
            unit_price_cents: cents,
            event_type_id: tipoId || null,
            quantity: 1,
          });
          setDescricao("");
          setPreco("");
          setTipoId("");
        } catch {
          // A mutação apresenta o erro. O rascunho continua na comanda atual.
        } finally {
          gravando.current = false;
        }
      }}
    >
      <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
        {t("Serviço")}
        <select
          value={tipoId}
          data-testid="item-servico"
          disabled={pendente}
          onChange={(e) => {
            setTipoId(e.target.value);
            // A descrição acompanha o serviço escolhido, e continua editável: o
            // que vai para a linha da venda é o TEXTO, congelado, porque o nome
            // do serviço muda e a venda de ontem não.
            const escolhido = tipos.find((x) => x.id === e.target.value);
            if (escolhido?.name) setDescricao(escolhido.name);
            // O preço padrão é SEMENTE, e por isso só preenche quando existe e
            // não sobrescreve o que alguém já digitou: quem digitou um valor
            // antes de escolher o serviço tinha um motivo.
            if (escolhido?.default_price_cents != null && preco.trim() === "") {
              setPreco((escolhido.default_price_cents / 100).toFixed(2));
            }
          }}
          className="rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-sm text-text transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        >
          <option value="">{t("Avulso")}</option>
          {tipos.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
            </option>
          ))}
        </select>
      </label>

      <label className="flex min-w-[180px] flex-1 flex-col gap-1 text-xs font-medium text-text-muted">
        {t("Descrição")}
        <input
          value={descricao}
          data-testid="item-descricao"
          readOnly={pendente}
          onChange={(e) => setDescricao(e.target.value)}
          className="rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-sm text-text transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        />
      </label>

      <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
        {t("Valor")}
        <input
          value={preco}
          inputMode="decimal"
          placeholder="0,00"
          data-testid="item-valor"
          readOnly={pendente}
          onChange={(e) => setPreco(e.target.value)}
          className="w-28 rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-right text-sm text-text tabular-nums transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        />
      </label>

      <Button ref={botaoRef} type="submit" disabled={!podeIncluir} data-testid="incluir-item">
        {t("Incluir")}
      </Button>
    </form>
    </>
  );
}

function Fechamento({
  formas,
  temValor,
  indisponivel,
  conferir,
  onConferir,
  onFinalizar,
  onCancelar,
  pendente,
  temContato,
}: {
  formas: Forma[];
  temValor: boolean;
  indisponivel: boolean;
  conferir: boolean;
  onConferir: () => void;
  onFinalizar: (corpo: Record<string, unknown>) => void;
  onCancelar: () => void;
  pendente: boolean;
  temContato: boolean;
}) {
  const t = useT();
  const [formaId, setFormaId] = useState("");
  const [pontos, setPontos] = useState("");
  const ativas = formas.filter((forma) => forma.is_active !== false);
  const escolhida = ativas.find((f) => f.id === formaId);

  // O ponto de fidelidade só existe se a comanda tem cliente: `loyalty_ledger`
  // exige `contact_id`, e oferecer o campo numa comanda avulsa seria um controle
  // que aceita número e não guarda nada.
  const pontosNumero = Number(pontos);
  const pontosValidos = pontos === "" || (Number.isInteger(pontosNumero) && pontosNumero >= 0);

  return (
    <div className="flex flex-wrap items-end gap-2 border-t border-border pt-3">
      <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
        {t("Forma de pagamento")}
        <select
          value={escolhida ? formaId : ""}
          disabled={pendente}
          data-testid="forma-de-pagamento"
          onChange={(e) => setFormaId(e.target.value)}
          className="rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-sm text-text transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        >
          <option value="">{t("Escolha")}</option>
          {ativas.map((f) => (
            <option key={f.id} value={f.id}>
              {f.name}
            </option>
          ))}
        </select>
      </label>

      {temContato ? (
        <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
          {t("Pontos de fidelidade")}
          <input
            value={pontos}
            inputMode="numeric"
            placeholder="0"
            data-testid="pontos-de-fidelidade"
            onChange={(e) => setPontos(e.target.value)}
            className="w-24 rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-right text-sm text-text tabular-nums transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          />
        </label>
      ) : null}

      <Button
        onClick={() =>
          onFinalizar({
            payment_method_id: formaId,
            loyalty_points: temContato && pontos !== "" ? pontosNumero : 0,
          })
        }
        disabled={!temValor || !escolhida?.account_id || pendente || indisponivel || conferir || !pontosValidos}
        data-testid="finalizar-comanda"
      >
        {t("Finalizar")}
      </Button>

      <Button variant="ghost" onClick={onCancelar} disabled={pendente} data-testid="cancelar-comanda">
        {t("Cancelar comanda")}
      </Button>

      {/*
        O aviso ANTES do erro. Uma forma sem conta faz a finalização recusar com
        `forma_sem_conta`, e a pessoa no balcão descobriria isso com a cliente na
        frente. Aqui ela vê antes de tentar, e o texto diz onde resolver.
      */}
      {!temValor ? (
        <p role="status" className="w-full text-xs text-text-muted" data-testid="aviso-comanda-sem-valor">
          {t("Inclua um item e confira o desconto. O total precisa ser maior que zero para finalizar.")}
        </p>
      ) : null}
      {formaId && !escolhida ? (
        <p role="alert" className="w-full text-xs text-destructive">
          {t("A forma de pagamento não está mais disponível. Escolha outra.")}
        </p>
      ) : null}
      {conferir ? (
        <div data-testid="aviso-fechamento" role="alert" className="flex w-full flex-wrap items-center gap-2 text-sm text-destructive">
          {t("Não foi possível confirmar o fechamento. Confira a comanda antes de repetir.")}
          <Button variant="outline" type="button" disabled={pendente || indisponivel} onClick={onConferir}>
            {t("Conferi a lista")}
          </Button>
        </div>
      ) : null}
      {escolhida && !escolhida.account_id ? (
        <p
          role="alert"
          className="w-full text-xs text-[color:var(--color-error-fg)]"
          data-testid="aviso-forma-sem-conta"
        >
          {t(
            "Esta forma de pagamento ainda não tem conta de destino. Defina em Configurações › Financeiro.",
          )}
        </p>
      ) : null}
    </div>
  );
}

function Estorno({
  unidadesControladas,
  onEstornar,
  pendente,
  conferir,
  onConferir,
}: {
  unidadesControladas: number;
  onEstornar: (motivo: string, repor: number) => Promise<void>;
  conferir: boolean;
  onConferir: () => void;
  pendente: boolean;
}) {
  const t = useT();
  const [motivo, setMotivo] = useState("");
  const [repor, setRepor] = useState(false);
  const enviando = useRef(false);
  const podeEstornar = !pendente && !conferir && motivo.trim().length >= 3 && motivo.trim().length <= 500;

  return (
    <form
      className="flex flex-wrap items-end gap-2 border-t border-border pt-3"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!podeEstornar || enviando.current) return;
        enviando.current = true;
        try {
          await onEstornar(motivo.trim(), repor ? unidadesControladas : 0);
          setMotivo((atual) => atual === motivo ? "" : atual);
        } catch {
          // O onError solicita a conferência ou mostra a recusa. O motivo fica
          // neste formulário, sem persistir na aba nem migrar para outra venda.
        } finally {
          enviando.current = false;
        }
      }}
    >
      {unidadesControladas > 0 ? (
        <label className="flex w-full items-start gap-2 rounded-md border border-border p-3 text-sm">
          <input type="checkbox" data-testid="repor-estoque" checked={repor}
            className="mt-1" disabled={pendente || conferir} onChange={(e) => setRepor(e.target.checked)} />
          <span>
            {t("Recebi todos os produtos de volta e quero repor o estoque.")}
            <span className="block text-xs text-text-muted">
              {t("Unidades com controle de estoque")}: {unidadesControladas} · {t("Sem marcar, o estorno será apenas financeiro.")}
            </span>
          </span>
        </label>
      ) : null}
      <label className="flex flex-1 flex-col gap-1 text-xs font-medium text-text-muted">
        {/*
          O motivo é obrigatório na rota, e o rótulo diz por quê: um estorno sem
          motivo é um buraco no caixa que ninguém explica três meses depois.
        */}
        {t("Motivo do estorno")}
        <input
          value={motivo}
          data-testid="motivo-do-estorno"
          maxLength={500}
          disabled={pendente}
          onChange={(e) => setMotivo(e.target.value)}
          className="rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-sm text-text transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        />
      </label>
      <Button
        type="submit"
        variant="destructive"
        disabled={!podeEstornar}
        data-testid="estornar-comanda"
      >
        {repor && unidadesControladas ? t("Estornar e repor estoque") : t("Estornar")}
      </Button>
      {conferir ? (
        <div data-testid="aviso-estorno" role="alert" className="flex w-full flex-wrap items-center gap-2 text-sm text-destructive">
          {t("Não foi possível confirmar o estorno. Confira a comanda e o caixa antes de repetir.")}
          <Button variant="outline" type="button" disabled={pendente} onClick={onConferir}>
            {t("Conferi a lista")}
          </Button>
        </div>
      ) : null}
    </form>
  );
}
