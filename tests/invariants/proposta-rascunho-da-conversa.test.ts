import { randomUUID } from "node:crypto";

import { beforeAll, expect, it } from "vitest";

import {
  GOV_CONTACT_1, GOV_CONV_AGENT_B, GOV_CONV_UNASSIGNED, GOV_LEAD, GOV_ORG, seedGov, sql,
} from "./gov-helpers";

if (!/^deskcomm-test-db-[0-9]+$/.test(process.env.TEST_DB_CONTAINER ?? "")) {
  throw new Error("Use pnpm test:db no contêiner efêmero de invariantes.");
}

const agente = randomUUID();
const dados = {
  lead_id: GOV_LEAD, contact_id: GOV_CONTACT_1, conversation_id: GOV_CONV_UNASSIGNED,
  drafted_by_agent_id: agente, moeda: "BRL", titulo: "Orçamento fictício",
  condicoes: "Na entrega", prazo_dias_uteis: 10, template_slug_sugerido: "site_institucional",
  briefing_json: { confirmacao: { frase_do_cliente: "Confirmo o resumo" }, nucleo: { objetivo: "Site" } },
  total_cents: 3000, pricing_status: "manual",
};
const item = {
  descricao: "Serviço", quantidade: 2, preco_unitario_cents: 1500, desconto_cents: 0, position: 1000,
};
const rpc = "public.fn_proposta_rascunho_da_conversa";
const chamada = (patch: Record<string, unknown> = {}, itens: unknown = [item]) =>
  `${rpc}('${GOV_ORG}', '${JSON.stringify({ ...dados, ...patch })}'::jsonb, '${JSON.stringify(itens)}'::jsonb)`;

beforeAll(() => {
  seedGov();
  sql(`update public.crm_leads set contact_id='${GOV_CONTACT_1}' where id='${GOV_LEAD}' and organization_id='${GOV_ORG}';
      update public.organizations set currency='BRL' where id='${GOV_ORG}';
      insert into public.ai_agents (id,organization_id,name,system_prompt)
        values ('${agente}','${GOV_ORG}','Proposta de teste','Teste');`);
});

it("reserva a gravação da origem ao serviço e mantém as permissões da RPC comum", () => {
  expect(sql(`select p.prosecdef,has_function_privilege('anon',p.oid,'execute'),
     has_function_privilege('authenticated',p.oid,'execute'),has_function_privilege('service_role',p.oid,'execute'),
     has_function_privilege('authenticated','public.fn_proposta_gravar_rascunho(uuid,uuid,bigint,jsonb,jsonb)','execute')
     from pg_proc p where p.oid='${rpc}(uuid,jsonb,jsonb)'::regprocedure`)).toBe("f|f|f|t|t");
  for (const papel of ["anon", "authenticated"]) {
    sql(`begin; set local role ${papel};
       do $prova$ begin
         perform ${chamada()};
         raise exception 'a sessão registrou a autoria do serviço';
       exception when insufficient_privilege then null;
       end $prova$; rollback;`);
  }
});

it("preserva a origem, o briefing e os itens e devolve um recibo resumido na primeira revisão", () => {
  const linhas = sql(`begin; set local role service_role;
    select ${chamada()};
    select 'origem=' || (p.lead_id='${GOV_LEAD}' and p.contact_id='${GOV_CONTACT_1}'
        and p.conversation_id='${GOV_CONV_UNASSIGNED}' and p.drafted_by_agent_id='${agente}'
        and p.briefing_json='${JSON.stringify(dados.briefing_json)}'::jsonb
        and p.template_slug_sugerido='site_institucional' and p.condicoes='Na entrega'
        and p.prazo_dias_uteis=10 and p.revision=1 and p.total_cents=3000 and p.status='rascunho'
        and i.quantidade=2 and i.preco_unitario_cents=1500 and p.moeda='BRL')::text
      from public.crm_proposals p join public.crm_proposal_items i
        on i.organization_id=p.organization_id and i.proposal_id=p.id
      where p.organization_id='${GOV_ORG}' and p.lead_id='${GOV_LEAD}';
    do $prova$ begin
      perform ${chamada()};
      raise exception 'rascunho repetido';
    exception when unique_violation then null;
    end $prova$;
    select 'rascunhos=' || count(*) from public.crm_proposals where lead_id='${GOV_LEAD}';
    rollback;`).split(/\r?\n/);
  expect(linhas.filter(l => l.startsWith("origem="))).toEqual(["origem=true"]);
  expect(linhas).toContain("rascunhos=1");
  expect(JSON.parse(linhas.find(l => l.startsWith("{")) ?? "null")).toEqual({
    id: expect.stringMatching(/^[0-9a-f-]{36}$/), total_cents: 3000, pricing_status: "manual", itens: 1,
  });
});

it("preserva a proposta sem preço e sem agente de um token autorizado", () => {
  const comando = chamada({ drafted_by_agent_id: null, pricing_status: "missing", total_cents: 0 },
    [{ ...item, preco_unitario_cents: null }]);
  const linhas = sql(`begin; set local role service_role; select ${comando};
    select 'sem_autor=' || (drafted_by_agent_id is null and pricing_status='missing' and total_cents=0)::text
    from public.crm_proposals where organization_id='${GOV_ORG}' and lead_id='${GOV_LEAD}'; rollback;`);
  expect(linhas.split(/\r?\n/)).toContain("sem_autor=true");
});

it.each([
  ["conversa de outro contato", chamada({ conversation_id: GOV_CONV_AGENT_B }), "rascunho_conversa_divergente"],
  ["agente inexistente", chamada({ drafted_by_agent_id: randomUUID() }), "rascunho_agente_divergente"],
  ["moeda diferente", chamada({ moeda: "USD" }), "rascunho_moeda_divergente"],
  ["itens ausentes", chamada({}, []), "rascunho_sem_itens"],
  ["briefing ausente", chamada({ briefing_json: null }), "rascunho_invalido"],
  ["total incorreto", chamada({ total_cents: 3100 }), "valores_da_proposta_divergentes"],
  ["catálogo modificado", chamada({ pricing_status: "catalog" }, [{ ...item, product_id: randomUUID() }]), "catalogo_da_proposta_mudou"],
  ["origem recusada depois dos itens", chamada({ template_slug_sugerido: "prova_rejeitada" }), "qa_recusa_origem"],
])("não deixa cabeçalho ou item na falha por %s", (_caso, comando, motivo) => {
  const linhas = sql(`begin;
    alter table public.crm_proposals add constraint qa_recusa_origem
      check (template_slug_sugerido is distinct from 'prova_rejeitada') not valid;
    set local role service_role;
    do $prova$ begin
      perform ${comando};
      raise exception 'criação indevida';
    exception when sqlstate '22023' or sqlstate '23514' or sqlstate '40001' then
      if position('${motivo}' in sqlerrm)=0 then raise; end if;
    end $prova$;
    select 'restos=' || (select count(*) from public.crm_proposals where organization_id='${GOV_ORG}')
                  || '/' || (select count(*) from public.crm_proposal_items where organization_id='${GOV_ORG}');
    rollback;`);
  expect(linhas.split(/\r?\n/)).toContain("restos=0/0");
});
