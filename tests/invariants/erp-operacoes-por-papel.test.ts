import { beforeAll, describe, expect, it } from "vitest";

import {
  GOV_ADMIN, GOV_AGENT_A, GOV_MANAGER, GOV_ORG, GOV_VIEWER, seedGov, sql,
} from "./gov-helpers";

/**
 * O catálogo do ERP declara cinco tabelas editáveis pela gerência e duas pela
 * administração. A prova usa a sessão authenticated com claims sintéticas.
 * Uma transação por caso permite provar DELETE sobre uma linha que existe e
 * devolver os mesmos dados ao perfil seguinte, em qualquer ordem de execução.
 */
const OUTRA = "1428e000-0000-4000-8000-0000000000bb";
const CONTATO = "1428e000-0011-4000-8000-000000000001";
const VIZINHO = "1428e000-0011-4000-8000-000000000002";

const cadastros = [
  ["erp_suppliers", "legal_name", "'Fornecedor de ensaio'", "manager"],
  ["erp_tax_obligations", "title, competence_month, due_date", "'Obrigação', '2026-11-01', '2026-11-30'", "manager"],
  ["erp_contracts", "title, counterparty_name, start_date", "'Contrato', 'Empresa de ensaio', '2026-11-10'", "manager"],
  ["erp_assets", "name", "'Ativo de ensaio'", "manager"],
  ["erp_deliveries", "title", "'Entrega de ensaio'", "manager"],
  ["erp_corporate_partners", "full_name, equity_percent", "'Sócio de ensaio', 15", "admin"],
  ["erp_corporate_acts", "title, effective_date, decision_code", "'Deliberação', '2026-11-10', 'DEC-101'", "admin"],
] as const;

const perfis = [
  ["viewer", GOV_VIEWER],
  ["agent", GOV_AGENT_A],
  ["manager", GOV_MANAGER],
  ["admin", GOV_ADMIN],
] as const;

beforeAll(() => {
  seedGov();
  sql(`
    select public.fn_erp_operacoes_provisionar();
    insert into public.organizations (id, slug, legal_name, display_name)
    values ('${OUTRA}', 'erp-operacoes-outra', 'Outra empresa', 'Outra empresa');
    insert into public.contacts (id, organization_id, name) values
      ('${CONTATO}', '${GOV_ORG}', 'Contato de ensaio'),
      ('${VIZINHO}', '${GOV_ORG}', 'Outro contato');
    ${cadastros.map(([tabela, campos, valores]) => `
      insert into public.${tabela} (organization_id, ${campos})
      values ('${GOV_ORG}', ${valores}), ('${OUTRA}', ${valores});
    `).join("\n")}
  `);
});

/**
 * Somente a recusa de permissão (42501) é uma escrita barrada. Erros de
 * sintaxe, de integridade ou de dados continuam interrompendo o caso.
 */
function medir(operacao: string, comando: string) {
  return `
    begin
      ${comando};
      get diagnostics n = row_count;
    exception when insufficient_privilege then
      n := 0;
    end;
    resultado := resultado || jsonb_build_object('${operacao}', n);
  `;
}

for (const [tabela, campos, valores, minimo] of cadastros) {
  describe(tabela, () => {
    for (const [papel, usuario] of perfis) {
      it(`${papel} lê a própria empresa e só escreve a partir de ${minimo}`, () => {
        const pode = papel === "admin" || (minimo === "manager" && papel === "manager") ? 1 : 0;
        const inserir = (empresa: string) =>
          `insert into public.${tabela} (organization_id, ${campos})
           values ('${empresa}', ${valores.replace("DEC-101", "DEC-102")})`;
        const editar = (empresa: string) =>
          `update public.${tabela} set updated_at = current_timestamp where organization_id = '${empresa}'`;
        const apagar = (empresa: string) =>
          `delete from public.${tabela} where organization_id = '${empresa}'`;
        const saida = sql(`
          begin;
          set local role authenticated;
          set local request.jwt.claims = '{"sub":"${usuario}"}';
          do $medir$
          declare
            n integer;
            resultado jsonb;
          begin
            resultado := jsonb_build_object(
              'propria', (select count(*) from public.${tabela} where organization_id = '${GOV_ORG}'),
              'outra', (select count(*) from public.${tabela} where organization_id = '${OUTRA}')
            );
            ${medir("editarOutra", editar(OUTRA))}
            ${medir("apagarOutra", apagar(OUTRA))}
            ${medir("criarOutra", inserir(OUTRA))}
            ${medir("editar", editar(GOV_ORG))}
            ${medir("apagar", apagar(GOV_ORG))}
            ${medir("criar", inserir(GOV_ORG))}
            perform set_config('ensaio.resultado', resultado::text, true);
          end $medir$;
          select current_setting('ensaio.resultado');
          rollback;
        `);
        const linha = saida.split(/\r?\n/).find((texto) => texto.startsWith("{"));
        expect(linha).toBeDefined();
        expect(JSON.parse(linha!)).toEqual({
          propria: 1, outra: 0, editarOutra: 0, apagarOutra: 0, criarOutra: 0,
          editar: pode, apagar: pode, criar: pode,
        });
      });
    }
  });
}

describe("seções do ERP na anonimização", () => {
  it("limpa os dados declarados do contato e preserva as três linhas do vizinho", () => {
    const dados = [CONTATO, VIZINHO].map((contato) => `
      insert into public.erp_suppliers
        (organization_id, contact_id, legal_name, email, phone, pix_key, bank_info, notes)
        values ('${GOV_ORG}', '${contato}', 'Antes', 'a@invariant.test', 'ficcao', 'chave', 'banco', 'nota');
      insert into public.erp_contracts
        (organization_id, contact_id, title, counterparty_name, start_date, document_url, notes)
        values ('${GOV_ORG}', '${contato}', 'Contrato', 'Antes', '2026-12-01', 'https://invariant.test/doc', 'nota');
      insert into public.erp_deliveries
        (organization_id, contact_id, title, tracking_code, notes)
        values ('${GOV_ORG}', '${contato}', 'Entrega', 'CODIGO', 'nota');
    `).join("\n");
    const ver = (id: string) => `
      select jsonb_build_array(c.name, s.legal_name, s.email, s.phone, s.pix_key, s.bank_info, s.notes,
        k.counterparty_name, k.document_url, k.notes, e.tracking_code, e.notes)
      from public.contacts c
      join public.erp_suppliers s on s.contact_id = c.id
      join public.erp_contracts k on k.contact_id = c.id
      join public.erp_deliveries e on e.contact_id = c.id
      where c.id = '${id}';`;
    const linhas = sql(`
      begin;
      ${dados}
      ${ver(CONTATO)}
      ${ver(VIZINHO)}
      select public.fn_lgpd_cascade_redact_contact('${GOV_ORG}', '${CONTATO}', gen_random_uuid());
      ${ver(CONTATO)}
      ${ver(VIZINHO)}
      rollback;
    `).split(/\r?\n/).filter((linha) => linha.startsWith("[")).map((linha) => JSON.parse(linha) as (string | null)[]);
    expect(linhas).toHaveLength(4);
    const [original, intacto, depois, vizinho] = linhas as [string[], string[], (string | null)[], string[]];
    expect(original).toHaveLength(12);
    expect(original.every(Boolean)).toBe(true);
    expect(intacto.slice(1)).toEqual(original.slice(1));
    const rotulo = depois[0];
    expect(rotulo).toBeTruthy();
    expect(rotulo).not.toBe(original[0]);
    expect(depois).toEqual([rotulo, rotulo, null, null, null, null, null, rotulo, null, null, null, null]);
    expect(vizinho).toEqual(intacto);
  });
});
