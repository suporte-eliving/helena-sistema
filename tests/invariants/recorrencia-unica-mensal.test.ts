import { describe, expect, it } from "vitest";

import { sql } from "./gov-helpers";

const empresa = "92330000-0000-4000-8000-000000000001";
const conta = "92330000-0000-4000-8000-000000000002";
const molde = "92330000-0000-4000-8000-000000000003";

function gerar(dia: string, valor = 10233) {
  return `
    insert into public.financial_entries (
      organization_id, account_id, direction, amount_cents, currency,
      description, entry_date, status, origin, recurring_entry_id
    ) values (
      '${empresa}', '${conta}', 'out', ${valor}, 'BRL',
      'Teste mensal', '${dia}', 'pending', 'recurring', '${molde}'
    );
  `;
}

// Como no cron, as gravações usam a função de serviço. A transação do caso
// é desfeita inclusive quando o teste cobre uma baixa já imutável.
function ensaiar(passos: string, esperado: string) {
  const resultado = sql(`
    begin;
    insert into public.organizations (id, slug, legal_name, display_name)
      values ('${empresa}', 'prova-9233', 'Teste mensal', 'Teste mensal');
    insert into public.financial_accounts (id, organization_id, name, currency)
      values ('${conta}', '${empresa}', 'Banco de teste', 'BRL');
    insert into public.recurring_entries (
      id, organization_id, account_id, name, direction, amount_cents, currency, day_of_month
    ) values ('${molde}', '${empresa}', '${conta}', 'Teste mensal', 'out', 10233, 'BRL', 5);
    set local role service_role;
    ${passos}
    select 'resultado=' || count(*) || '/' || coalesce(sum(amount_cents), 0)
           || '/' || count(*) filter (where status = 'paid')
      from public.financial_entries
     where organization_id = '${empresa}' and recurring_entry_id = '${molde}';
    rollback;
  `);
  expect(resultado.split(/\r?\n/)).toContain("resultado=" + esperado);
}

function exigirRecusa(comando: string, motivo: string, erro = "check_violation") {
  return `
    do $teste$
    begin
      ${comando}
      raise exception 'A gravação deveria ter sido recusada';
    exception when ${erro} then
      if sqlerrm <> '${motivo}' then raise; end if;
    end
    $teste$;
  `;
}

describe("Geração mensal no banco", () => {
  it("não repete o mês ao mudar o vencimento e aceita o próximo mês", () => {
    ensaiar(`
      ${gerar("2026-12-05")}
      update public.recurring_entries set day_of_month = 12 where id = '${molde}';
      ${exigirRecusa(gerar("2026-12-12"), "recorrencia_ja_gerada_no_mes", "unique_violation")}
      ${gerar("2027-01-12")}
    `, "2/20466/0");
  });

  it("preserva o pagamento anterior após mudar o dia do molde", () => {
    ensaiar(`
      ${gerar("2026-12-05")}
      update public.financial_entries set status = 'paid', paid_at = now()
        where organization_id = '${empresa}' and recurring_entry_id = '${molde}';
      update public.recurring_entries set day_of_month = 12 where id = '${molde}';
      ${exigirRecusa(gerar("2026-12-12"), "recorrencia_ja_gerada_no_mes", "unique_violation")}
    `, "1/10233/1");
  });

  it("usa o último dia de fevereiro em ano comum e bissexto", () => {
    ensaiar(`
      update public.recurring_entries set day_of_month = 31 where id = '${molde}';
      ${gerar("2027-02-28")}
      ${gerar("2028-02-29")}
    `, "2/20466/0");
  });

  it.each([
    ["molde pausado", "recurring_entries", "is_active = false", "recorrencia_indisponivel"],
    ["dia alterado", "recurring_entries", "day_of_month = 8", "recorrencia_alterada"],
    ["valor alterado", "recurring_entries", "amount_cents = 200", "recorrencia_alterada"],
    ["conta arquivada", "financial_accounts", "is_active = false", "conta_da_recorrencia_incompativel"],
    ["moeda incompatível", "financial_accounts", "currency = 'USD'", "conta_da_recorrencia_incompativel"],
  ] as const)("não insere uma pendência com %s depois da consulta", (_, tabela, mudanca, motivo) => {
    ensaiar(`
      update public.${tabela} set ${mudanca} where organization_id = '${empresa}';
      ${exigirRecusa(gerar("2026-12-05"), motivo)}
    `, "0/0/0");
  });
});
