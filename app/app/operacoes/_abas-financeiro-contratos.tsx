"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import { DataCivil } from "@/components/ui/data-civil";
import { useT } from "@/hooks/i18n/useT";
import { diaDeHojeLocal } from "@/lib/ai/pacing-knobs";
import { formatCents, parseReaisToCents } from "@/lib/money";
import { CICLOS_COBRANCA_CONTRATO, TIPOS_CONTRATO, TIPOS_OBRIGACAO } from "@/lib/operacoes/schemas";

import {
  traduzirCicloCobranca,
  traduzirStatusObrigacao,
  traduzirTipoContrato,
  traduzirTipoObrigacao,
} from "./_rotulos-operacoes";

export interface FornecedorRow {
  id: string;
  legal_name: string;
  trade_name: string | null;
  tax_id: string | null;
  category: string | null;
  email: string | null;
  phone: string | null;
  pix_key: string | null;
  is_active: boolean;
}

export interface ObrigacaoRow {
  id: string;
  title: string;
  obligation_type: string;
  competence_month: string;
  due_date: string;
  amount_cents: number;
  currency: string;
  status: string;
  document_code: string | null;
  supplier_id: string | null;
  account_plan_id: string | null;
  financial_entry_id: string | null;
}

export interface ContratoRow {
  id: string;
  title: string;
  contract_type: string;
  counterparty_name: string;
  supplier_id: string | null;
  start_date: string;
  end_date: string | null;
  renewal_notice_days: number;
  auto_renew: boolean;
  amount_cents: number;
  currency: string;
  billing_cycle: string;
  status: string;
  document_url: string | null;
}

export function SecaoFornecedores({
  itens,
  podeGerenciar,
  onCriar,
  onRemover,
}: {
  itens: FornecedorRow[];
  podeGerenciar: boolean;
  onCriar: (payload: Record<string, unknown>) => Promise<boolean>;
  onRemover: (id: string, nome: string) => void;
}) {
  const t = useT();
  const [razaoSocial, setRazaoSocial] = useState("");
  const [documento, setDocumento] = useState("");
  const [categoria, setCategoria] = useState("");
  const [chavePix, setChavePix] = useState("");
  const [salvando, setSalvando] = useState(false);

  return (
    <section className="flex flex-col gap-4 rounded-lg border border-border bg-surface p-5 shadow-xs">
      <div>
        <h3 className="text-base font-semibold tracking-tight text-text">
          {t("Cadastro de Fornecedores")}
        </h3>
        <p className="text-xs text-text-muted">
          {t(
            "Fornecedores ativos ficam disponíveis para vincular lançamentos, contratos e obrigações.",
          )}
        </p>
      </div>

      {podeGerenciar ? (
        <form
          className="grid gap-3 border-b border-border pb-4 sm:grid-cols-2 lg:grid-cols-6"
          onSubmit={async (e) => {
            e.preventDefault();
            if (razaoSocial.trim().length < 2 || salvando) return;
            setSalvando(true);
            try {
              const salvo = await onCriar({
                legal_name: razaoSocial.trim(),
                tax_id: documento.trim() || null,
                category: categoria.trim() || null,
                pix_key: chavePix.trim() || null,
              });
              if (!salvo) return;
              setRazaoSocial("");
              setDocumento("");
              setCategoria("");
              setChavePix("");
            } finally {
              setSalvando(false);
            }
          }}
        >
          <label className="flex flex-col gap-1 text-xs font-medium text-text-muted lg:col-span-2">
            {t("Razão social / Nome")}
            <input
              required
              value={razaoSocial}
              onChange={(e) => setRazaoSocial(e.target.value)}
              className="w-full min-w-0 rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-sm text-text transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-text-muted lg:col-span-2">
            {t("CNPJ / CPF")}
            <input
              value={documento}
              onChange={(e) => setDocumento(e.target.value)}
              className="w-full min-w-0 rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-sm text-text tabular-nums transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-text-muted lg:col-span-2">
            {t("Categoria")}
            <input
              value={categoria}
              placeholder={t("Ex.: Tecnologia, Contabilidade")}
              onChange={(e) => setCategoria(e.target.value)}
              className="w-full min-w-0 rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-sm text-text transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-text-muted sm:col-span-2 lg:col-span-4">
            {t("Chave PIX")}
            <input
              value={chavePix}
              onChange={(e) => setChavePix(e.target.value)}
              className="w-full min-w-0 rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-sm text-text transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
            />
          </label>
          <div className="flex items-end lg:col-span-2 lg:justify-end">
            <Button type="submit" disabled={salvando || razaoSocial.trim().length < 2}>
              {t("Salvar fornecedor")}
            </Button>
          </div>
        </form>
      ) : null}

      {itens.length === 0 ? (
        <p className="py-4 text-center text-sm text-text-muted">
          {t("Nenhum fornecedor cadastrado.")}
        </p>
      ) : (
        <div className="min-w-0 md:overflow-x-auto">
          <table className="w-full text-sm max-md:block" aria-label={t("Fornecedores")}>
            <thead className="max-md:sr-only">
              <tr className="border-b border-border text-left text-xs font-medium text-text-muted">
                <th scope="col" className="pr-4 pb-2.5">
                  {t("Fornecedor")}
                </th>
                <th scope="col" className="pr-4 pb-2.5 whitespace-nowrap">
                  {t("CNPJ / CPF")}
                </th>
                <th scope="col" className="pr-4 pb-2.5">
                  {t("Categoria")}
                </th>
                <th scope="col" className="pr-4 pb-2.5">
                  {t("Chave PIX")}
                </th>
                {podeGerenciar ? (
                  <th scope="col" className="pb-2.5 text-right">
                    {t("Ações")}
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody className="max-md:grid max-md:grid-cols-1 max-md:gap-3">
              {itens.map((f) => (
                <tr
                  key={f.id}
                  className="border-border/50 transition-colors hover:bg-surface-elevated/40 max-md:grid max-md:min-w-0 max-md:grid-cols-1 max-md:gap-2 max-md:rounded-lg max-md:border max-md:p-3 md:border-b md:last:border-b-0"
                >
                  <td
                    id={`fornecedor-${f.id}`}
                    className="font-medium text-text max-md:wrap-anywhere md:py-2.5 md:pr-4"
                  >
                    {f.legal_name}
                  </td>
                  <td className="text-text-muted tabular-nums max-md:flex max-md:flex-wrap max-md:justify-between max-md:gap-x-3 md:py-2.5 md:pr-4 md:whitespace-nowrap">
                    <span aria-hidden="true" className="text-xs md:hidden">
                      {t("CNPJ / CPF")}
                    </span>
                    <span className="max-md:wrap-anywhere">{f.tax_id ?? "—"}</span>
                  </td>
                  <td className="text-text-muted max-md:flex max-md:flex-wrap max-md:justify-between max-md:gap-x-3 md:py-2.5 md:pr-4">
                    <span aria-hidden="true" className="text-xs md:hidden">
                      {t("Categoria")}
                    </span>
                    <span className="max-md:wrap-anywhere">{f.category ?? "—"}</span>
                  </td>
                  <td className="text-text-muted max-md:flex max-md:flex-wrap max-md:justify-between max-md:gap-x-3 md:py-2.5 md:pr-4">
                    <span aria-hidden="true" className="text-xs md:hidden">
                      {t("Chave PIX")}
                    </span>
                    <span className="max-md:wrap-anywhere">{f.pix_key ?? "—"}</span>
                  </td>
                  {podeGerenciar ? (
                    <td className="text-right max-md:border-t max-md:border-border/60 max-md:pt-1 md:py-2.5">
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-describedby={`fornecedor-${f.id}`}
                        className="max-md:min-h-11 max-md:min-w-11"
                        onClick={() => onRemover(f.id, f.legal_name)}
                      >
                        {t("Remover")}
                      </Button>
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

export function SecaoObrigacoes({
  itens,
  contas,
  planosSaida,
  fornecedores,
  moedaPadrao,
  podeGerenciar,
  onCriar,
  onLancarNoCaixa,
  onRemover,
}: {
  itens: ObrigacaoRow[];
  contas: Array<{ id: string; name: string; currency: string }>;
  planosSaida: Array<{ id: string; name: string }>;
  fornecedores: Array<{ id: string; legal_name: string }>;
  moedaPadrao: string;
  podeGerenciar: boolean;
  onCriar: (payload: Record<string, unknown>) => Promise<boolean>;
  onLancarNoCaixa: (
    ob: ObrigacaoRow,
    conta: { id: string; name: string; currency: string },
    pagarAgora: boolean,
  ) => void;
  onRemover: (id: string, nome: string) => void;
}) {
  const t = useT();
  const hoje = diaDeHojeLocal();
  const [titulo, setTitulo] = useState("");
  const [tipo, setTipo] = useState<(typeof TIPOS_OBRIGACAO)[number]>("imposto");
  const [competencia, setCompetencia] = useState(`${hoje.slice(0, 7)}-01`);
  const [vencimento, setVencimento] = useState(hoje);
  const [valor, setValor] = useState("");
  const [planoId, setPlanoId] = useState("");
  const [fornecedorId, setFornecedorId] = useState("");
  const [contaSelecionada, setContaSelecionada] = useState(contas[0]?.id ?? "");
  const [salvando, setSalvando] = useState(false);

  const contaAtiva = contas.find((conta) => conta.id === contaSelecionada) ?? contas[0];
  const cents = parseReaisToCents(valor, moedaPadrao);

  return (
    <section className="flex flex-col gap-4 rounded-lg border border-border bg-surface p-5 shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-base font-semibold tracking-tight text-text">
            {t("Obrigações Fiscais e Impostos")}
          </h3>
          <p className="text-xs text-text-muted">
            {t(
              "Provisione ou liquide impostos diretamente no caixa oficial sem duplicar lançamentos.",
            )}
          </p>
        </div>
        {podeGerenciar && contas.length > 0 ? (
          <label className="flex items-center gap-2 text-xs font-medium text-text-muted">
            {t("Conta para lançar no caixa")}:
            <select
              value={contaAtiva?.id ?? ""}
              onChange={(e) => setContaSelecionada(e.target.value)}
              className="rounded-md border border-border bg-surface-elevated/70 px-2.5 py-1.5 text-sm text-text transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
            >
              {contas.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.currency})
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </div>

      {podeGerenciar ? (
        <form
          className="grid gap-3 border-b border-border pb-4 sm:grid-cols-2 lg:grid-cols-4"
          onSubmit={async (e) => {
            e.preventDefault();
            if (titulo.trim().length < 2 || cents === null || salvando) return;
            setSalvando(true);
            try {
              const salvo = await onCriar({
                title: titulo.trim(),
                obligation_type: tipo,
                competence_month: competencia,
                due_date: vencimento,
                amount_cents: cents,
                ...(planoId ? { account_plan_id: planoId } : {}),
                ...(fornecedorId ? { supplier_id: fornecedorId } : {}),
              });
              if (!salvo) return;
              setTitulo("");
              setValor("");
            } finally {
              setSalvando(false);
            }
          }}
        >
          <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
            {t("Descrição da obrigação")}
            <input
              required
              value={titulo}
              placeholder={t("Ex.: DAS Simples Nacional")}
              onChange={(e) => setTitulo(e.target.value)}
              className="rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-sm text-text transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
            {t("Tipo")}
            <select
              value={tipo}
              onChange={(e) => setTipo(e.target.value as (typeof TIPOS_OBRIGACAO)[number])}
              className="rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-sm text-text transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
            >
              {TIPOS_OBRIGACAO.map((op) => (
                <option key={op} value={op}>
                  {traduzirTipoObrigacao(op, t)}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
            {t("Competência")}
            <input
              type="date"
              value={competencia}
              onChange={(e) => setCompetencia(e.target.value)}
              className="rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-sm text-text tabular-nums transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
            {t("Vencimento")}
            <input
              type="date"
              value={vencimento}
              onChange={(e) => setVencimento(e.target.value)}
              className="rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-sm text-text tabular-nums transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
            {t("Valor")}
            <input
              required
              inputMode="decimal"
              placeholder="0,00"
              value={valor}
              onChange={(e) => setValor(e.target.value)}
              className="rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-right text-sm text-text tabular-nums transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
            {t("Plano de contas (opcional)")}
            <select
              value={planoId}
              onChange={(e) => setPlanoId(e.target.value)}
              className="rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-sm text-text transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
            >
              <option value="">{t("Sem plano (classificar depois)")}</option>
              {planosSaida.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
            {t("Fornecedor / Órgão (opcional)")}
            <select
              value={fornecedorId}
              onChange={(e) => setFornecedorId(e.target.value)}
              className="rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-sm text-text transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
            >
              <option value="">{t("Sem vínculo direto")}</option>
              {fornecedores.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.legal_name}
                </option>
              ))}
            </select>
          </label>
          <div className="flex items-end">
            <Button type="submit" disabled={salvando || titulo.trim().length < 2 || cents === null}>
              {t("Registrar obrigação")}
            </Button>
          </div>
        </form>
      ) : null}

      {itens.length === 0 ? (
        <p className="py-4 text-center text-sm text-text-muted">
          {t("Nenhuma obrigação fiscal registrada.")}
        </p>
      ) : (
        <div className="-mx-1 overflow-x-auto px-1">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border text-left text-xs font-medium text-text-muted">
                <th scope="col" className="pr-4 pb-2.5">
                  {t("Obrigação")}
                </th>
                <th scope="col" className="pr-4 pb-2.5">
                  {t("Vencimento")}
                </th>
                <th scope="col" className="pr-4 pb-2.5 text-right">
                  {t("Valor")}
                </th>
                <th scope="col" className="pr-4 pb-2.5">
                  {t("Situação")}
                </th>
                {podeGerenciar ? (
                  <th scope="col" className="pb-2.5 text-right">
                    {t("Ações")}
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {itens.map((ob) => (
                <tr
                  key={ob.id}
                  className="border-b border-border/50 transition-colors last:border-b-0 hover:bg-surface-elevated/40"
                >
                  <td className="py-2.5 pr-4 font-medium text-text">{ob.title}</td>
                  <td className="py-2.5 pr-4 whitespace-nowrap text-text-muted tabular-nums">
                    <DataCivil valor={ob.due_date} />
                  </td>
                  <td className="py-2.5 pr-4 text-right font-medium whitespace-nowrap text-text tabular-nums">
                    {formatCents(ob.amount_cents, ob.currency)}
                  </td>
                  <td className="py-2.5 pr-4">
                    <span
                      className={`inline-block rounded-md px-2 py-0.5 text-xs font-medium ${
                        ob.status === "paga"
                          ? "bg-[color:var(--color-success-bg)] text-[color:var(--color-success-fg)]"
                          : ob.status === "vencida"
                            ? "bg-[color:var(--color-error-bg)] text-[color:var(--color-error-fg)]"
                            : "bg-surface-elevated text-text-muted"
                      }`}
                    >
                      {traduzirStatusObrigacao(ob.status, t)}
                    </span>
                  </td>
                  {podeGerenciar ? (
                    <td className="py-2.5 text-right">
                      <div className="flex flex-wrap items-center justify-end gap-1.5">
                        {(ob.status === "pendente" || ob.status === "provisionada") &&
                        contaAtiva?.currency !== ob.currency ? (
                          <span className="max-w-48 text-xs whitespace-normal text-text-muted">
                            {t("Selecione uma conta na moeda da obrigação.")}
                          </span>
                        ) : null}
                        {ob.status === "pendente" &&
                        !ob.financial_entry_id &&
                        contaAtiva?.currency === ob.currency ? (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => onLancarNoCaixa(ob, contaAtiva, false)}
                          >
                            {t("Provisionar")}
                          </Button>
                        ) : null}
                        {(ob.status === "pendente" || ob.status === "provisionada") &&
                        contaAtiva?.currency === ob.currency ? (
                          <Button size="sm" onClick={() => onLancarNoCaixa(ob, contaAtiva, true)}>
                            {t("Pagar no caixa")}
                          </Button>
                        ) : null}
                        {ob.status !== "paga" &&
                        ob.status !== "provisionada" &&
                        !ob.financial_entry_id ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => onRemover(ob.id, ob.title)}
                          >
                            {t("Remover")}
                          </Button>
                        ) : null}
                      </div>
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

export function SecaoContratos({
  itens,
  moedaPadrao,
  podeGerenciar,
  onCriar,
  onRemover,
}: {
  itens: ContratoRow[];
  moedaPadrao: string;
  podeGerenciar: boolean;
  onCriar: (payload: Record<string, unknown>) => Promise<boolean>;
  onRemover: (id: string, nome: string) => void;
}) {
  const t = useT();
  const hoje = diaDeHojeLocal();
  const [titulo, setTitulo] = useState("");
  const [contraparte, setContraparte] = useState("");
  const [tipo, setTipo] = useState<(typeof TIPOS_CONTRATO)[number]>("fornecedor");
  const [ciclo, setCiclo] = useState<(typeof CICLOS_COBRANCA_CONTRATO)[number]>("mensal");
  const [inicio, setInicio] = useState(hoje);
  const [fim, setFim] = useState("");
  const [avisoDias, setAvisoDias] = useState("30");
  const [valor, setValor] = useState("");
  const [salvando, setSalvando] = useState(false);

  const cents = valor.trim() === "" ? 0 : parseReaisToCents(valor, moedaPadrao);

  return (
    <section className="flex flex-col gap-4 rounded-lg border border-border bg-surface p-5 shadow-xs">
      <div>
        <h3 className="text-base font-semibold tracking-tight text-text">
          {t("Gestão de Contratos")}
        </h3>
        <p className="text-xs text-text-muted">
          {t(
            "Controle vigência, valor recorrente e antecedência de renovação com fornecedores, clientes e parceiros.",
          )}
        </p>
      </div>

      {podeGerenciar ? (
        <form
          className="grid gap-3 border-b border-border pb-4 sm:grid-cols-2 lg:grid-cols-4"
          onSubmit={async (e) => {
            e.preventDefault();
            if (
              titulo.trim().length < 2 ||
              contraparte.trim().length < 2 ||
              cents === null ||
              salvando
            ) {
              return;
            }
            setSalvando(true);
            try {
              const salvo = await onCriar({
                title: titulo.trim(),
                counterparty_name: contraparte.trim(),
                contract_type: tipo,
                billing_cycle: ciclo,
                start_date: inicio,
                end_date: fim || null,
                renewal_notice_days: Number(avisoDias) || 30,
                amount_cents: cents,
              });
              if (!salvo) return;
              setTitulo("");
              setContraparte("");
              setValor("");
              setFim("");
            } finally {
              setSalvando(false);
            }
          }}
        >
          <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
            {t("Título do contrato")}
            <input
              required
              value={titulo}
              onChange={(e) => setTitulo(e.target.value)}
              className="rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-sm text-text transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
            {t("Contraparte")}
            <input
              required
              value={contraparte}
              onChange={(e) => setContraparte(e.target.value)}
              className="rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-sm text-text transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
            {t("Natureza")}
            <select
              value={tipo}
              onChange={(e) => setTipo(e.target.value as (typeof TIPOS_CONTRATO)[number])}
              className="rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-sm text-text transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
            >
              {TIPOS_CONTRATO.map((op) => (
                <option key={op} value={op}>
                  {traduzirTipoContrato(op, t)}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
            {t("Ciclo")}
            <select
              value={ciclo}
              onChange={(e) =>
                setCiclo(e.target.value as (typeof CICLOS_COBRANCA_CONTRATO)[number])
              }
              className="rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-sm text-text transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
            >
              {CICLOS_COBRANCA_CONTRATO.map((op) => (
                <option key={op} value={op}>
                  {traduzirCicloCobranca(op, t)}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
            {t("Início")}
            <input
              type="date"
              value={inicio}
              onChange={(e) => setInicio(e.target.value)}
              className="rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-sm text-text tabular-nums transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
            {t("Término / Renovação")}
            <input
              type="date"
              value={fim}
              onChange={(e) => setFim(e.target.value)}
              className="rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-sm text-text tabular-nums transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
            {t("Aviso prévio (dias)")}
            <input
              type="number"
              min={0}
              max={365}
              value={avisoDias}
              onChange={(e) => setAvisoDias(e.target.value)}
              className="rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-right text-sm text-text tabular-nums transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
            {t("Valor do ciclo")}
            <div className="flex gap-2">
              <input
                inputMode="decimal"
                placeholder="0,00"
                value={valor}
                onChange={(e) => setValor(e.target.value)}
                className="w-full rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-right text-sm text-text tabular-nums transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
              />
              <Button type="submit" disabled={salvando || titulo.trim().length < 2}>
                {t("Salvar")}
              </Button>
            </div>
          </label>
        </form>
      ) : null}

      {itens.length === 0 ? (
        <p className="py-4 text-center text-sm text-text-muted">
          {t("Nenhum contrato registrado.")}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border text-left text-xs font-medium text-text-muted">
                <th scope="col" className="pr-4 pb-2.5">
                  {t("Contrato")}
                </th>
                <th scope="col" className="pr-4 pb-2.5">
                  {t("Contraparte")}
                </th>
                <th scope="col" className="pr-4 pb-2.5">
                  {t("Vigência")}
                </th>
                <th scope="col" className="pr-4 pb-2.5 text-right">
                  {t("Valor")}
                </th>
                {podeGerenciar ? (
                  <th scope="col" className="pb-2.5 text-right">
                    {t("Ações")}
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {itens.map((ct) => (
                <tr
                  key={ct.id}
                  className="border-b border-border/50 transition-colors last:border-b-0 hover:bg-surface-elevated/40"
                >
                  <td className="py-2.5 pr-4 font-medium text-text">{ct.title}</td>
                  <td className="py-2.5 pr-4 text-text-muted">{ct.counterparty_name}</td>
                  <td className="py-2.5 pr-4 whitespace-nowrap text-text-muted tabular-nums">
                    <DataCivil valor={ct.start_date} /> →{" "}
                    {ct.end_date ? <DataCivil valor={ct.end_date} /> : t("Indeterminado")}
                  </td>
                  <td className="py-2.5 pr-4 text-right font-medium whitespace-nowrap text-text tabular-nums">
                    {formatCents(ct.amount_cents, ct.currency)}{" "}
                    <span className="font-normal text-text-muted">
                      / {traduzirCicloCobranca(ct.billing_cycle, t)}
                    </span>
                  </td>
                  {podeGerenciar ? (
                    <td className="py-2.5 text-right">
                      <Button variant="ghost" size="sm" onClick={() => onRemover(ct.id, ct.title)}>
                        {t("Remover")}
                      </Button>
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
