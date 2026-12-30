"use client";
/**
 * ATENDIMENTOS QUE ACONTECERAM E FICARAM SEM COMANDA.
 *
 * No sistema de origem, um agente externo disparava isto às 20h — e a medição
 * mostrou que era a única das 22 capacidades dele realmente viva. Aqui ela é uma
 * lista que alguém confere e fatura, que é o que ela sempre deveria ter sido.
 *
 * ⚠️ NADA VEM MARCADO. Faturar é irreversível (o desfazer é estorno, um por um),
 * e uma lista pré-marcada transforma "conferir" em "clicar em faturar". Quem
 * confere marca.
 *
 * ⚠️ O ATENDIMENTO SEM PREÇO APARECE, mas não pode ser marcado. Escondê-lo faria
 * o atendimento sumir das duas telas — não estaria aqui nem viraria comanda —, e
 * ninguém descobriria que ele existe. Aparecendo com o aviso, a pessoa sabe que
 * precisa abrir a comanda à mão ou pôr preço no serviço.
 */
import { useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import { formatCents, formatSomaPorMoeda, somaPorMoeda } from "@/lib/money";

export type Pendente = {
  appointment_id: string;
  title: string;
  starts_at: string;
  contact_id: string | null;
  service_name: string | null;
  suggested_price_cents: number | null;
  /**
   * A moeda do preço sugerido (#1531).
   *
   * Hoje a rota de pendentes NÃO devolve moeda: `calendar_event_types` não tem
   * coluna de moeda (0358) e todo preço nasce na da organização, então a linha
   * vem sem `currency` e a tela usa `moeda` (a da organização). O campo existe
   * porque é o contrato que impede a tela de somar dois centavos de moedas
   * diferentes no dia em que ele passar a chegar — somar sem olhar é
   * justamente o defeito da issue.
   */
  currency?: string | null;
};

export type FormaDePagamento = { id: string; name: string; account_id: string | null; is_active?: boolean };

export function AtendimentosSemComanda({
  pendentes,
  formas,
  moeda,
  podeLancar,
  pendenteDeEnvio,
  leituraInvalida = false,
  onFaturar,
}: {
  pendentes: Pendente[];
  formas: FormaDePagamento[];
  /**
   * A moeda da organização (#1531): é a de TODO preço sugerido de hoje
   * (`calendar_event_types` não tem coluna de moeda — 0358) e a régua do
   * total. Nada aqui escreve `"BRL"` em duro: uma organização em euro vivia
   * mostrando `R$` no balcão por causa dessa string.
   */
  moeda: string;
  podeLancar: boolean;
  pendenteDeEnvio: boolean;
  leituraInvalida?: boolean;
  onFaturar: (corpo: { appointment_ids: string[]; payment_method_id: string }) => void | Promise<boolean>;
}) {
  const t = useT();
  const [marcados, setMarcados] = useState<Map<string, string>>(new Map());
  const [formaId, setFormaId] = useState("");
  const enviando = useRef(false);

  if (pendentes.length === 0) return null;

  const temValor = (p: Pendente) =>
    Number.isSafeInteger(p.suggested_price_cents) && (p.suggested_price_cents ?? 0) > 0;
  // Uma consulta nova pode trocar o preço, cliente ou serviço mantendo o ID.
  // Nunca enviar silenciosamente só o subconjunto que ainda está disponível.
  const assinatura = (p: Pendente) => JSON.stringify([
    p.contact_id, p.starts_at, p.title, p.service_name, p.suggested_price_cents, p.currency ?? moeda,
  ]);
  const alternar = (p: Pendente) => {
    setMarcados((atual) => {
      const novo = new Map(atual);
      if (novo.has(p.appointment_id)) novo.delete(p.appointment_id);
      else novo.set(p.appointment_id, assinatura(p));
      return novo;
    });
  };

  const faturaveis = pendentes.filter(temValor);
  const marcadosComPreco = faturaveis.filter(
    (p) => marcados.get(p.appointment_id) === assinatura(p),
  );
  const mudou = marcadosComPreco.length !== marcados.size;
  // SOMA POR MOEDA (#1531): R$ 5.000,00 mais 5.000,00 € não são 10.000 de
  // nada. Cada moeda no seu balde, lado a lado, sem conversão — com uma moeda
  // só o texto é exatamente o de antes.
  const total = somaPorMoeda(
    marcadosComPreco,
    (p) => p.suggested_price_cents,
    (p) => p.currency ?? moeda,
  );

  const ativas = formas.filter((forma) => forma.is_active !== false);
  const escolhida = ativas.find((f) => f.id === formaId);
  const podeFaturar = podeLancar && !leituraInvalida && !mudou && marcados.size > 0 &&
    marcados.size <= 50 && Boolean(escolhida?.account_id) && !pendenteDeEnvio;

  async function enviar() {
    if (!podeFaturar || enviando.current) return;
    enviando.current = true;
    try {
      const confirmado = await onFaturar({
        appointment_ids: [...marcados.keys()],
        payment_method_id: formaId,
      });
      if (confirmado) setMarcados(new Map());
    } finally {
      enviando.current = false;
    }
  }

  return (
    <section className="rounded-lg border border-border bg-surface p-4 shadow-xs">
      <h2 className="mb-1 text-sm font-semibold text-text">{t("Atendimentos sem comanda")}</h2>
      <p className="mb-3 text-xs text-text-muted">
        {t("Já aconteceram e ninguém faturou. Marque o que quer cobrar.")}
      </p>

      <ul className="mb-3 divide-y divide-border/50">
        {pendentes.map((p) => {
          const semPreco = !temValor(p);
          return (
            <li key={p.appointment_id} className="flex items-center gap-2.5 py-2 text-sm first:pt-0 last:pb-0">
              <input
                type="checkbox"
                aria-label={p.service_name ?? p.title}
                checked={marcados.has(p.appointment_id)}
                disabled={semPreco || !podeLancar || pendenteDeEnvio}
                onChange={() => alternar(p)}
                data-testid={`pendente-${p.appointment_id}`}
                className="size-4 rounded-sm border-border accent-accent disabled:opacity-40"
              />
              <span className="min-w-0 flex-1 text-text">
                <span className="block break-words">{p.service_name ?? p.title}</span>
                <time dateTime={p.starts_at} className="block text-xs text-text-muted tabular-nums">
                  {new Date(p.starts_at).toLocaleDateString()}
                </time>
              </span>
              <span className="shrink-0 font-medium text-text tabular-nums">
                {semPreco ? (
                  <span className="text-xs font-normal text-[color:var(--color-error-fg)]">
                    {p.suggested_price_cents === null ? t("sem preço no serviço") : t("Sem valor a cobrar")}
                  </span>
                ) : (
                  formatCents(p.suggested_price_cents ?? 0, p.currency ?? moeda)
                )}
              </span>
            </li>
          );
        })}
      </ul>

      {podeLancar && (faturaveis.length > 0 || mudou) ? (
        <div className="flex flex-wrap items-end gap-2 border-t border-border pt-3">
          <select
            aria-label={t("Forma de pagamento")}
            value={escolhida ? formaId : ""}
            disabled={pendenteDeEnvio}
            data-testid="forma-do-lote"
            onChange={(e) => setFormaId(e.target.value)}
            className="rounded-md border border-border bg-surface-elevated/70 px-3 py-2 text-sm text-text transition-colors focus-visible:border-accent focus-visible:bg-surface focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          >
            <option value="">{t("Forma de pagamento")}</option>
            {ativas.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>

          <Button
            disabled={!podeFaturar}
            data-testid="faturar-lote"
            onClick={() => void enviar()}
          >
            {t("Faturar")}{" "}
            {!mudou && total.size > 0
              ? `(${formatSomaPorMoeda(total, formatCents, { primeira: moeda })})`
              : ""}
          </Button>

          {/*
            O mesmo aviso do fechamento avulso, e pela mesma razão — só que aqui
            ele evita um erro multiplicado por trinta.
          */}
          {mudou ? (
            <div role="alert" className="w-full text-xs text-destructive">
              {t("Os atendimentos mudaram. Confira a lista e refaça a seleção.")}
              <Button variant="outline" type="button" disabled={pendenteDeEnvio} onClick={() => setMarcados(new Map())}>
                {t("Limpar seleção")}
              </Button>
            </div>
          ) : null}
          {marcados.size > 50 ? (
            <p role="alert" className="text-xs text-destructive">{t("Selecione no máximo 50 atendimentos por vez.")}</p>
          ) : null}
          {formaId && !escolhida ? (
            <p role="alert" className="text-xs text-destructive">{t("A forma de pagamento não está mais disponível. Escolha outra.")}</p>
          ) : null}
          {escolhida && !escolhida.account_id ? (
            <p role="alert" className="w-full text-xs text-[color:var(--color-error-fg)]">
              {t(
                "Esta forma de pagamento ainda não tem conta de destino. Defina em Configurações › Financeiro.",
              )}
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
