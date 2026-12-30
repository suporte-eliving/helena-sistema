"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import { DataCivil } from "@/components/ui/data-civil";
import { useT } from "@/hooks/i18n/useT";
import { diaDeHojeLocal } from "@/lib/ai/pacing-knobs";
import { formatCents, parseReaisToCents } from "@/lib/money";
import {
  CICLOS_CUSTO_ATIVO,
  PAPEIS_SOCIO,
  PRIORIDADES_ENTREGA,
  STATUS_ENTREGA,
  TIPOS_ATIVO,
  TIPOS_ATO_SOCIETARIO,
} from "@/lib/operacoes/schemas";

import {
  traduzirCicloCobranca,
  traduzirPapelSocio,
  traduzirPrioridadeEntrega,
  traduzirStatusEntrega,
  traduzirTipoAtivo,
  traduzirTipoAtoSocietario,
} from "./_rotulos-operacoes";

export interface AtivoRow {
  id: string;
  name: string;
  asset_kind: string;
  identifier_code: string | null;
  assigned_to_name: string | null;
  renewal_date: string | null;
  cost_cents: number;
  currency: string;
  billing_cycle: string;
  status: string;
}

export interface EntregaRow {
  id: string;
  title: string;
  responsible_name: string | null;
  status: string;
  priority: string;
  due_date: string | null;
  tracking_code: string | null;
}

export interface SocioRow {
  id: string;
  full_name: string;
  partner_role: string;
  tax_id: string | null;
  equity_percent: number;
  pro_labore_cents: number;
  currency: string;
  voting_rights: boolean;
  is_active: boolean;
}

export interface AtoSocietarioRow {
  id: string;
  decision_code: string;
  act_type: string;
  title: string;
  summary: string | null;
  effective_date: string;
  status: string;
}

export function SecaoAtivos({
  itens,
  moedaPadrao,
  podeGerenciar,
  onCriar,
  onRemover,
}: {
  itens: AtivoRow[];
  moedaPadrao: string;
  podeGerenciar: boolean;
  onCriar: (payload: Record<string, unknown>) => Promise<boolean>;
  onRemover: (id: string, nome: string) => void;
}) {
  const t = useT();
  const [nome, setNome] = useState("");
  const [tipo, setTipo] = useState<(typeof TIPOS_ATIVO)[number]>("software_licenca");
  const [responsavel, setResponsavel] = useState("");
  const [renovacao, setRenovacao] = useState("");
  const [ciclo, setCiclo] = useState<(typeof CICLOS_CUSTO_ATIVO)[number]>("mensal");
  const [custo, setCusto] = useState("");
  const [salvando, setSalvando] = useState(false);

  const cents = custo.trim() === "" ? 0 : parseReaisToCents(custo, moedaPadrao);

  return (
    <section className="flex flex-col gap-4 rounded-lg border border-border bg-surface p-5 shadow-xs">
      <div>
        <h3 className="text-base font-semibold tracking-tight text-text">
          {t("Ativos, Licenças e Domínios")}
        </h3>
        <p className="text-xs text-text-muted">
          {t(
            "Inventário de softwares, domínios, marcas registradas e equipamentos com alerta de renovação.",
          )}
        </p>
      </div>

      {podeGerenciar ? (
        <form
          className="grid gap-3 border-b border-border pb-4 sm:grid-cols-2 lg:grid-cols-3"
          onSubmit={async (e) => {
            e.preventDefault();
            if (nome.trim().length < 2 || cents === null || salvando) return;
            setSalvando(true);
            try {
              const salvo = await onCriar({
                name: nome.trim(),
                asset_kind: tipo,
                assigned_to_name: responsavel.trim() || null,
                renewal_date: renovacao || null,
                billing_cycle: ciclo,
                cost_cents: cents,
              });
              if (!salvo) return;
              setNome("");
              setResponsavel("");
              setRenovacao("");
              setCusto("");
            } finally {
              setSalvando(false);
            }
          }}
        >
          <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
            {t("Nome do ativo / licença")}
            <input
              required
              value={nome}
              onChange={(e) => setNome(e.target.value)}
              className="rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-sm text-text transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
            {t("Categoria do ativo")}
            <select
              value={tipo}
              onChange={(e) => setTipo(e.target.value as (typeof TIPOS_ATIVO)[number])}
              className="rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-sm text-text transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
            >
              {TIPOS_ATIVO.map((op) => (
                <option key={op} value={op}>
                  {traduzirTipoAtivo(op, t)}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
            {t("Responsável")}
            <input
              value={responsavel}
              onChange={(e) => setResponsavel(e.target.value)}
              className="rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-sm text-text transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
            {t("Próxima renovação")}
            <input
              type="date"
              value={renovacao}
              onChange={(e) => setRenovacao(e.target.value)}
              className="rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-sm text-text tabular-nums transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
            {t("Ciclo de custo")}
            <select
              value={ciclo}
              onChange={(e) => setCiclo(e.target.value as (typeof CICLOS_CUSTO_ATIVO)[number])}
              className="rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-sm text-text transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
            >
              {CICLOS_CUSTO_ATIVO.map((op) => (
                <option key={op} value={op}>
                  {traduzirCicloCobranca(op, t)}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
            {t("Custo")}
            <div className="flex gap-2">
              <input
                inputMode="decimal"
                placeholder="0,00"
                value={custo}
                onChange={(e) => setCusto(e.target.value)}
                className="w-full rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-right text-sm text-text tabular-nums transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
              />
              <Button type="submit" disabled={salvando || nome.trim().length < 2}>
                {t("Salvar")}
              </Button>
            </div>
          </label>
        </form>
      ) : null}

      {itens.length === 0 ? (
        <p className="py-4 text-center text-sm text-text-muted">
          {t("Nenhum ativo ou licença registrado.")}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border text-left text-xs font-medium text-text-muted">
                <th scope="col" className="pr-4 pb-2.5">
                  {t("Ativo")}
                </th>
                <th scope="col" className="pr-4 pb-2.5">
                  {t("Categoria")}
                </th>
                <th scope="col" className="pr-4 pb-2.5">
                  {t("Responsável")}
                </th>
                <th scope="col" className="pr-4 pb-2.5">
                  {t("Renovação")}
                </th>
                <th scope="col" className="pr-4 pb-2.5 text-right">
                  {t("Custo")}
                </th>
                {podeGerenciar ? (
                  <th scope="col" className="pb-2.5 text-right">
                    {t("Ações")}
                  </th>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {itens.map((at) => (
                <tr
                  key={at.id}
                  className="border-b border-border/50 transition-colors last:border-b-0 hover:bg-surface-elevated/40"
                >
                  <td className="py-2.5 pr-4 font-medium text-text">{at.name}</td>
                  <td className="py-2.5 pr-4 text-text-muted">
                    {traduzirTipoAtivo(at.asset_kind, t)}
                  </td>
                  <td className="py-2.5 pr-4 text-text-muted">{at.assigned_to_name ?? "—"}</td>
                  <td className="py-2.5 pr-4 whitespace-nowrap text-text-muted tabular-nums">
                    {at.renewal_date ?? "—"}
                  </td>
                  <td className="py-2.5 pr-4 text-right font-medium whitespace-nowrap text-text tabular-nums">
                    {formatCents(at.cost_cents, at.currency)}{" "}
                    <span className="font-normal text-text-muted">
                      / {traduzirCicloCobranca(at.billing_cycle, t)}
                    </span>
                  </td>
                  {podeGerenciar ? (
                    <td className="py-2.5 text-right">
                      <Button variant="ghost" size="sm" onClick={() => onRemover(at.id, at.name)}>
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

export function SecaoEntregas({
  itens,
  podeGerenciar,
  onCriar,
  onAtualizarStatus,
  onRemover,
}: {
  itens: EntregaRow[];
  podeGerenciar: boolean;
  onCriar: (payload: Record<string, unknown>) => Promise<boolean>;
  onAtualizarStatus: (id: string, status: string) => Promise<void>;
  onRemover: (id: string, nome: string) => void;
}) {
  const t = useT();
  const [titulo, setTitulo] = useState("");
  const [responsavel, setResponsavel] = useState("");
  const [prioridade, setPrioridade] = useState<(typeof PRIORIDADES_ENTREGA)[number]>("normal");
  const [prazo, setPrazo] = useState("");
  const [rastreio, setRastreio] = useState("");
  const [salvando, setSalvando] = useState(false);

  return (
    <section className="flex flex-col gap-4 rounded-lg border border-border bg-surface p-5 shadow-xs">
      <div>
        <h3 className="text-base font-semibold tracking-tight text-text">
          {t("Entregas Operacionais")}
        </h3>
        <p className="text-xs text-text-muted">
          {t("Acompanhe expedições, implantações e entregas prometidas ao cliente.")}
        </p>
      </div>

      {podeGerenciar ? (
        <form
          className="grid gap-3 border-b border-border pb-4 sm:grid-cols-2 lg:grid-cols-5"
          onSubmit={async (e) => {
            e.preventDefault();
            if (titulo.trim().length < 2 || salvando) return;
            setSalvando(true);
            try {
              const salvo = await onCriar({
                title: titulo.trim(),
                responsible_name: responsavel.trim() || null,
                priority: prioridade,
                due_date: prazo || null,
                tracking_code: rastreio.trim() || null,
              });
              if (!salvo) return;
              setTitulo("");
              setResponsavel("");
              setPrazo("");
              setRastreio("");
            } finally {
              setSalvando(false);
            }
          }}
        >
          <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
            {t("Entrega")}
            <input
              required
              value={titulo}
              onChange={(e) => setTitulo(e.target.value)}
              className="rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-sm text-text transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
            {t("Responsável")}
            <input
              value={responsavel}
              onChange={(e) => setResponsavel(e.target.value)}
              className="rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-sm text-text transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
            {t("Prioridade")}
            <select
              value={prioridade}
              onChange={(e) =>
                setPrioridade(e.target.value as (typeof PRIORIDADES_ENTREGA)[number])
              }
              className="rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-sm text-text transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
            >
              {PRIORIDADES_ENTREGA.map((op) => (
                <option key={op} value={op}>
                  {traduzirPrioridadeEntrega(op, t)}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
            {t("Prazo previsto")}
            <input
              type="date"
              value={prazo}
              onChange={(e) => setPrazo(e.target.value)}
              className="rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-sm text-text tabular-nums transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
            {t("Código de rastreio")}
            <div className="flex gap-2">
              <input
                value={rastreio}
                onChange={(e) => setRastreio(e.target.value)}
                className="w-full rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-sm text-text transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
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
          {t("Nenhuma entrega operacional registrada.")}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border text-left text-xs font-medium text-text-muted">
                <th scope="col" className="pr-4 pb-2.5">
                  {t("Entrega")}
                </th>
                <th scope="col" className="pr-4 pb-2.5">
                  {t("Responsável")}
                </th>
                <th scope="col" className="pr-4 pb-2.5">
                  {t("Prazo")}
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
              {itens.map((en) => (
                <tr
                  key={en.id}
                  className="border-b border-border/50 transition-colors last:border-b-0 hover:bg-surface-elevated/40"
                >
                  <td className="py-2.5 pr-4 font-medium text-text">
                    {en.title}
                    {en.tracking_code ? (
                      <span className="ml-2 text-xs text-text-muted">({en.tracking_code})</span>
                    ) : null}
                  </td>
                  <td className="py-2.5 pr-4 text-text-muted">{en.responsible_name ?? "—"}</td>
                  <td className="py-2.5 pr-4 whitespace-nowrap text-text-muted tabular-nums">
                    <DataCivil valor={en.due_date} />
                  </td>
                  <td className="py-2.5 pr-4">
                    {podeGerenciar ? (
                      <select
                        aria-label={`${t("Situação")}: ${en.title}`}
                        value={en.status}
                        onChange={(e) => void onAtualizarStatus(en.id, e.target.value)}
                        className="rounded-md border border-border bg-surface-elevated/70 px-2.5 py-1 text-xs text-text transition-colors focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
                      >
                        {STATUS_ENTREGA.map((st) => (
                          <option key={st} value={st}>
                            {traduzirStatusEntrega(st, t)}
                          </option>
                        ))}
                      </select>
                    ) : (
                      traduzirStatusEntrega(en.status, t)
                    )}
                  </td>
                  {podeGerenciar ? (
                    <td className="py-2.5 text-right">
                      <Button variant="ghost" size="sm" onClick={() => onRemover(en.id, en.title)}>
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

export function SecaoSocietario({
  socios,
  atos,
  moedaPadrao,
  podeSocietario,
  onCriarSocio,
  onRemoverSocio,
  onCriarAto,
  onRemoverAto,
}: {
  socios: SocioRow[];
  atos: AtoSocietarioRow[];
  moedaPadrao: string;
  podeSocietario: boolean;
  onCriarSocio: (payload: Record<string, unknown>) => Promise<boolean>;
  onRemoverSocio: (id: string, nome: string) => void;
  onCriarAto: (payload: Record<string, unknown>) => Promise<boolean>;
  onRemoverAto: (id: string, nome: string) => void;
}) {
  const t = useT();
  const hoje = diaDeHojeLocal();

  const [salvandoSocio, setSalvandoSocio] = useState(false);
  const [salvandoAto, setSalvandoAto] = useState(false);
  const [nomeSocio, setNomeSocio] = useState("");
  const [papelSocio, setPapelSocio] = useState<(typeof PAPEIS_SOCIO)[number]>("socio_quotista");
  const [participacao, setParticipacao] = useState("");
  const [proLabore, setProLabore] = useState("");

  const [codigoDecisao, setCodigoDecisao] = useState("");
  const [tipoAto, setTipoAto] =
    useState<(typeof TIPOS_ATO_SOCIETARIO)[number]>("decisao_executiva");
  const [tituloAto, setTituloAto] = useState("");
  const [resumoAto, setResumoAto] = useState("");
  const [vigenciaAto, setVigenciaAto] = useState(hoje);

  const somaParticipacao = socios
    .filter((s) => s.is_active)
    .reduce((acc, s) => acc + Number(s.equity_percent ?? 0), 0);

  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-4 rounded-lg border border-border bg-surface p-5 shadow-xs">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h3 className="text-base font-semibold tracking-tight text-text">
              {t("Quadro Societário")}
            </h3>
            <p className="text-xs text-text-muted">
              {t(
                "Participação societária, poder de voto e pró-labore (alteração restrita a administradores).",
              )}
            </p>
          </div>
          <span className="text-xs font-medium text-text-muted tabular-nums">
            {t("Participação alocada")}:{" "}
            <strong className="font-semibold text-text">{somaParticipacao.toFixed(2)}%</strong>
          </span>
        </div>

        {podeSocietario ? (
          <form
            className="grid gap-3 border-b border-border pb-4 sm:grid-cols-2 lg:grid-cols-4"
            onSubmit={async (e) => {
              e.preventDefault();
              const pct = Number(participacao.replace(",", "."));
              const laboreCents =
                proLabore.trim() === "" ? 0 : parseReaisToCents(proLabore, moedaPadrao);
              if (
                salvandoSocio ||
                nomeSocio.trim().length < 2 ||
                Number.isNaN(pct) ||
                laboreCents === null
              )
                return;
              setSalvandoSocio(true);
              try {
                const salvo = await onCriarSocio({
                  full_name: nomeSocio.trim(),
                  partner_role: papelSocio,
                  equity_percent: pct,
                  pro_labore_cents: laboreCents,
                });
                if (!salvo) return;
                setNomeSocio("");
                setParticipacao("");
                setProLabore("");
              } finally {
                setSalvandoSocio(false);
              }
            }}
          >
            <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
              {t("Nome completo do sócio")}
              <input
                required
                value={nomeSocio}
                onChange={(e) => setNomeSocio(e.target.value)}
                className="rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-sm text-text transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
              {t("Papel societário")}
              <select
                value={papelSocio}
                onChange={(e) => setPapelSocio(e.target.value as (typeof PAPEIS_SOCIO)[number])}
                className="rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-sm text-text transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
              >
                {PAPEIS_SOCIO.map((op) => (
                  <option key={op} value={op}>
                    {traduzirPapelSocio(op, t)}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
              {t("Participação (%)")}
              <input
                required
                inputMode="decimal"
                placeholder="50"
                value={participacao}
                onChange={(e) => setParticipacao(e.target.value)}
                className="rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-right text-sm text-text tabular-nums transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
              {t("Pró-labore mensal")}
              <div className="flex gap-2">
                <input
                  inputMode="decimal"
                  placeholder="0,00"
                  value={proLabore}
                  onChange={(e) => setProLabore(e.target.value)}
                  className="w-full rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-right text-sm text-text tabular-nums transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
                />
                <Button type="submit" disabled={salvandoSocio}>
                  {t("Salvar")}
                </Button>
              </div>
            </label>
          </form>
        ) : null}

        {socios.length === 0 ? (
          <p className="py-4 text-center text-sm text-text-muted">
            {t("Nenhum sócio cadastrado.")}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border text-left text-xs font-medium text-text-muted">
                  <th scope="col" className="pr-4 pb-2.5">
                    {t("Sócio")}
                  </th>
                  <th scope="col" className="pr-4 pb-2.5">
                    {t("Papel")}
                  </th>
                  <th scope="col" className="pr-4 pb-2.5 text-right">
                    {t("Participação")}
                  </th>
                  <th scope="col" className="pr-4 pb-2.5 text-right">
                    {t("Pró-labore")}
                  </th>
                  {podeSocietario ? (
                    <th scope="col" className="pb-2.5 text-right">
                      {t("Ações")}
                    </th>
                  ) : null}
                </tr>
              </thead>
              <tbody>
                {socios.map((s) => (
                  <tr
                    key={s.id}
                    className="border-b border-border/50 transition-colors last:border-b-0 hover:bg-surface-elevated/40"
                  >
                    <td className="py-2.5 pr-4 font-medium text-text">{s.full_name}</td>
                    <td className="py-2.5 pr-4 text-text-muted">
                      {traduzirPapelSocio(s.partner_role, t)}
                    </td>
                    <td className="py-2.5 pr-4 text-right whitespace-nowrap text-text tabular-nums">
                      {Number(s.equity_percent).toFixed(2)}%
                    </td>
                    <td className="py-2.5 pr-4 text-right font-medium whitespace-nowrap text-text tabular-nums">
                      {formatCents(s.pro_labore_cents, s.currency)}
                    </td>
                    {podeSocietario ? (
                      <td className="py-2.5 text-right">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => onRemoverSocio(s.id, s.full_name)}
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

      <section className="flex flex-col gap-4 rounded-lg border border-border bg-surface p-5 shadow-xs">
        <div>
          <h3 className="text-base font-semibold tracking-tight text-text">
            {t("Atos Societários e Decisões Executivas")}
          </h3>
          <p className="text-xs text-text-muted">
            {t(
              "Livro formal de atas, alterações contratuais e decisões estratégicas codificadas (ex.: DEC-023).",
            )}
          </p>
        </div>

        {podeSocietario ? (
          <form
            className="grid gap-3 border-b border-border pb-4 sm:grid-cols-2 lg:grid-cols-4"
            onSubmit={async (e) => {
              e.preventDefault();
              if (salvandoAto || codigoDecisao.trim().length < 3 || tituloAto.trim().length < 2)
                return;
              setSalvandoAto(true);
              try {
                const salvo = await onCriarAto({
                  decision_code: codigoDecisao.trim(),
                  act_type: tipoAto,
                  title: tituloAto.trim(),
                  summary: resumoAto.trim() || null,
                  effective_date: vigenciaAto,
                });
                if (!salvo) return;
                setCodigoDecisao("");
                setTituloAto("");
                setResumoAto("");
              } finally {
                setSalvandoAto(false);
              }
            }}
          >
            <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
              {t("Código da decisão")}
              <input
                required
                placeholder="DEC-023"
                value={codigoDecisao}
                onChange={(e) => setCodigoDecisao(e.target.value)}
                className="rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-sm text-text uppercase transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
              {t("Tipo de ato")}
              <select
                value={tipoAto}
                onChange={(e) =>
                  setTipoAto(e.target.value as (typeof TIPOS_ATO_SOCIETARIO)[number])
                }
                className="rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-sm text-text transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
              >
                {TIPOS_ATO_SOCIETARIO.map((op) => (
                  <option key={op} value={op}>
                    {traduzirTipoAtoSocietario(op, t)}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
              {t("Título do ato / decisão")}
              <input
                required
                value={tituloAto}
                onChange={(e) => setTituloAto(e.target.value)}
                className="rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-sm text-text transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
              {t("Data de vigência")}
              <input
                type="date"
                value={vigenciaAto}
                onChange={(e) => setVigenciaAto(e.target.value)}
                className="rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-sm text-text tabular-nums transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs font-medium text-text-muted sm:col-span-2 lg:col-span-3">
              {t("Resumo deliberativo")}
              <input
                value={resumoAto}
                onChange={(e) => setResumoAto(e.target.value)}
                className="rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-sm text-text transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-hidden"
              />
            </label>
            <div className="flex items-end">
              <Button type="submit" disabled={salvandoAto}>
                {t("Registrar decisão")}
              </Button>
            </div>
          </form>
        ) : null}

        {atos.length === 0 ? (
          <p className="py-4 text-center text-sm text-text-muted">
            {t("Nenhum ato ou decisão registrado.")}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border text-left text-xs font-medium text-text-muted">
                  <th scope="col" className="pr-4 pb-2.5">
                    {t("Código")}
                  </th>
                  <th scope="col" className="pr-4 pb-2.5">
                    {t("Título")}
                  </th>
                  <th scope="col" className="pr-4 pb-2.5">
                    {t("Tipo")}
                  </th>
                  <th scope="col" className="pr-4 pb-2.5">
                    {t("Vigência")}
                  </th>
                  {podeSocietario ? (
                    <th scope="col" className="pb-2.5 text-right">
                      {t("Ações")}
                    </th>
                  ) : null}
                </tr>
              </thead>
              <tbody>
                {atos.map((at) => (
                  <tr
                    key={at.id}
                    className="border-b border-border/50 transition-colors last:border-b-0 hover:bg-surface-elevated/40"
                  >
                    <td className="py-2.5 pr-4 font-mono text-xs font-semibold whitespace-nowrap text-text">
                      {at.decision_code}
                    </td>
                    <td className="py-2.5 pr-4">
                      <div className="font-medium text-text">{at.title}</div>
                      {at.summary ? (
                        <div className="text-xs text-text-muted">{at.summary}</div>
                      ) : null}
                    </td>
                    <td className="py-2.5 pr-4 text-text-muted">
                      {traduzirTipoAtoSocietario(at.act_type, t)}
                    </td>
                    <td className="py-2.5 pr-4 whitespace-nowrap text-text-muted tabular-nums">
                      <DataCivil valor={at.effective_date} />
                    </td>
                    {podeSocietario ? (
                      <td className="py-2.5 text-right">
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => onRemoverAto(at.id, at.title)}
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
    </div>
  );
}
