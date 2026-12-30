import { beforeAll, describe, expect, it } from "vitest";

import { GOV_CONTACT_1, GOV_ORG, GOV_PIPELINE, GOV_STAGE, seedGov, sql } from "./gov-helpers";

const lead = "92340000-0000-4000-8000-000000000001";
const proposta = "92340000-0000-4000-8000-000000000002";

beforeAll(() => seedGov());

function provar(comando: string, esperado: string) {
  const linhas = sql(`
    begin;
    insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, title)
      values ('${lead}', '${GOV_ORG}', '${GOV_PIPELINE}', '${GOV_STAGE}', 'Proposta de teste');
    insert into public.crm_proposals (
      id, organization_id, lead_id, contact_id, titulo, total_cents, pricing_status, pagamento, prazo_dias_uteis
    ) values (
      '${proposta}', '${GOV_ORG}', '${lead}', '${GOV_CONTACT_1}', 'Inicial', 5700, 'manual', 'Duas parcelas', 7
    );
    insert into public.crm_proposal_items (
      proposal_id, organization_id, descricao, quantidade, preco_unitario_cents, position
    ) values ('${proposta}', '${GOV_ORG}', 'A', 1, 3700, 1), ('${proposta}', '${GOV_ORG}', 'B', 1, 2000, 2);
    set local role service_role;
    ${comando}
    select 'estado=' || p.titulo || '/' || p.revision || '/' || p.total_cents || '/' || p.pricing_status
           || '/' || coalesce(p.pagamento, '-') || '/' || coalesce(p.prazo_dias_uteis::text, '-')
           || '/' || coalesce(string_agg(i.descricao, ',' order by i.position), '-')
      from public.crm_proposals p left join public.crm_proposal_items i
        on i.organization_id = p.organization_id and i.proposal_id = p.id
     where p.organization_id = '${GOV_ORG}' and p.id = '${proposta}'
     group by p.id;
    rollback;
  `);
  expect(linhas.split(/\r?\n/)).toContain("estado=" + esperado);
}

const inicial = "Inicial/1/5700/manual/Duas parcelas/7/A,B";
const gravar = `public.fn_proposta_gravar_rascunho('${GOV_ORG}', '${proposta}',`;

describe("Gravação conjunta do rascunho e das linhas de proposta", () => {
  it("só altera as condições quando a lista não veio", () => {
    provar(`select ${gravar} 1, '{"pagamento":null,"prazo_dias_uteis":9}', null);`,
      "Inicial/2/5700/manual/-/9/A,B");
  });

  it("distingue uma lista vazia de uma edição sem itens", () => {
    provar(`select ${gravar} 1, '{"total_cents":0,"pricing_status":"missing"}', '[]');`,
      "Inicial/2/0/missing/Duas parcelas/7/-");
  });

  it("recusa a versão antiga antes de alterar os itens", () => {
    provar(`select ${gravar} 8, '{"titulo":"Outra","total_cents":0,"pricing_status":"missing"}', '[]');`, inicial);
  });

  it("arredonda centavos com quantidade fracionária e não desconta além de zero por item", () => {
    provar(`
      select ${gravar} 1, '{"titulo":"Final","total_cents":15,"pricing_status":"manual"}',
        '[{"descricao":"Fração","quantidade":0.29,"preco_unitario_cents":50,"desconto_cents":0,"position":1},
          {"descricao":"Cortesia","quantidade":1,"preco_unitario_cents":100,"desconto_cents":120,"position":2}]');
    `, "Final/2/15/manual/Duas parcelas/7/Fração,Cortesia");
  });

  it("reverte o título, a revisão e as linhas se a segunda linha for inválida", () => {
    provar(`
      do $teste$
      begin
        perform ${gravar} 1, '{"titulo":"Final","total_cents":8700,"pricing_status":"manual"}',
          '[{"descricao":"Novo","quantidade":1,"preco_unitario_cents":8700,"desconto_cents":0,"position":1},
            {"descricao":"Inválido","quantidade":0,"preco_unitario_cents":1,"desconto_cents":0,"position":2}]');
        raise exception 'a quantidade inválida deveria ter sido recusada';
      exception when check_violation then
        if sqlerrm not like '%crm_proposal_items_quantidade_positiva%' then raise; end if;
      end $teste$;
    `, inicial);
  });

  it("recusa um total que não corresponde às linhas", () => {
    provar(`
      do $teste$
      begin
        perform ${gravar} 1, '{"titulo":"Final","total_cents":4700,"pricing_status":"missing"}', '[]');
        raise exception 'a soma divergente deveria ter sido recusada';
      exception when check_violation then
        if sqlerrm <> 'valores_da_proposta_divergentes' then raise; end if;
      end $teste$;
    `, inicial);
  });

  it("não concede chamada anônima nem eleva o papel da sessão", () => {
    const assinatura = "public.fn_proposta_gravar_rascunho(uuid,uuid,bigint,jsonb,jsonb)";
    const resultado = sql(`
      select 'regra=' || case when not p.prosecdef
        and not has_function_privilege('anon', p.oid, 'execute')
        and has_function_privilege('authenticated', p.oid, 'execute')
        and has_function_privilege('service_role', p.oid, 'execute')
        then 'ok' else 'rever' end
      from pg_proc p where p.oid = '${assinatura}'::regprocedure;
    `);
    expect(resultado.split(/\r?\n/)).toContain("regra=ok");
  });
});
