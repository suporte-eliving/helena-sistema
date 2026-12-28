import { beforeAll, describe, expect, it } from "vitest";

import { countAs, sql, writeCountAs } from "./gov-helpers";

/**
 * 9230 — Hardening RLS/ACL: Maestro, Financeiro/ERP, colunas sensíveis e
 * 18 tabelas tenant-aware sem checagem de papel.
 *
 * Mede em Postgres REAL (catálogo + comportamento):
 *   1. P0 #4: `authenticated` não escreve direto em `maestro_missions` /
 *      `maestro_mission_steps` e `maestro_sessions_update` impede sequestro de `user_id`.
 *   2. P0 #5: as 17 tabelas financeiras/ERP não têm mais policy `*_write FOR ALL`
 *      assimétrica (agente não edita/apaga `financial_accounts`; viewer não edita/apaga
 *      `financial_entries`; manager não edita/apaga `erp_corporate_partners`) e
 *      `trg_financial_entries_imutavel` bloqueia `DELETE` em lançamento pago.
 *   3. P1 #8: escrita de `authenticated` revogada em `social_drive_sources`,
 *      `payment_webhook_endpoints`, `payment_webhook_receipts`; `SELECT` de colunas
 *      sensíveis/cifradas recusado por privilégio de coluna em `channel_sessions`,
 *      `social_drive_sources` e `payment_webhook_endpoints`, mantendo `count(*)` e
 *      colunas seguras legíveis.
 *   4. P1 #9: 5 tabelas server-only sem escrita de `authenticated` (e sem `support_write_*`)
 *      e 13 tabelas operacionais bloqueando `viewer` enquanto `agent` passa.
 */

const ORG_A = "9230aaaa-0000-4000-8000-000000000001";
const VIEWER = "9230aaaa-1111-4000-8000-000000000001";
const AGENT = "9230aaaa-1111-4000-8000-000000000002";
const MANAGER = "9230aaaa-1111-4000-8000-000000000003";
const ADMIN = "9230aaaa-1111-4000-8000-000000000004";

const SESS_CANAL = "9230aaaa-2222-4000-8000-000000000001";
const MAESTRO_SESS = "9230aaaa-3333-4000-8000-000000000001";
const MAESTRO_MISSION = "9230aaaa-3333-4000-8000-000000000002";
const CONTA_FIN = "9230aaaa-4444-4000-8000-000000000001";
const ENTRY_PAID = "9230aaaa-4444-4000-8000-000000000002";
const ENTRY_PENDING = "9230aaaa-4444-4000-8000-000000000003";
const PARTNER_ERP = "9230aaaa-4444-4000-8000-000000000004";
const CONTACT_9230 = "9230aaaa-5555-4000-8000-000000000001";
const DRIVE_SRC = "9230aaaa-6666-4000-8000-000000000001";
const PAY_EP = "9230aaaa-6666-4000-8000-000000000002";

const TABELAS_FIN_ERP = [
  "account_plans",
  "financial_accounts",
  "payment_methods",
  "recurring_entries",
  "financial_entries",
  "sales",
  "sale_items",
  "commission_rules",
  "commissions",
  "loyalty_ledger",
  "erp_suppliers",
  "erp_tax_obligations",
  "erp_contracts",
  "erp_assets",
  "erp_deliveries",
  "erp_corporate_partners",
  "erp_corporate_acts",
] as const;

const SERVER_ONLY_10 = [
  "maestro_missions",
  "maestro_mission_steps",
  "social_drive_sources",
  "payment_webhook_endpoints",
  "payment_webhook_receipts",
  "ai_agent_runs",
  "ai_invocations",
  "ai_router_decisions",
  "channel_session_warmup",
  "storage_redaction_queue",
] as const;

const OPERACIONAIS_13 = [
  "contacts",
  "orders",
  "nuvemshop_products",
  "meta_templates",
  "demandas",
  "demanda_conversas",
  "crm_lead_scores",
  "crm_lead_risk_states",
  "crm_lead_reactivations",
  "contact_field_proposals",
  "knowledge_searches",
  "phone_numbers",
  "idempotency_keys",
] as const;

function erroSql(script: string): string {
  try {
    sql(script);
  } catch (e) {
    const err = e as { stderr?: Buffer | string; message?: string };
    return `${String(err.stderr ?? "")} ${String(err.message ?? "")}`;
  }
  throw new Error("o comando passou — a trava esperada não bloqueou a operação");
}

beforeAll(() => {
  sql("select public.fn_financeiro_provisionar(); select public.fn_erp_operacoes_provisionar();");
  sql(`
    insert into auth.users (id, email) values
      ('${VIEWER}', 'viewer-9230@invariant.test'),
      ('${AGENT}', 'agent-9230@invariant.test'),
      ('${MANAGER}', 'manager-9230@invariant.test'),
      ('${ADMIN}', 'admin-9230@invariant.test')
    on conflict (id) do nothing;

    insert into public.organizations (id, slug, legal_name, display_name)
      values ('${ORG_A}', 'org-9230-inv', 'Org 9230 Invariant', 'Org 9230')
    on conflict (id) do nothing;

    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ('${VIEWER}', '${ORG_A}', 'viewer', now()),
      ('${AGENT}', '${ORG_A}', 'agent', now()),
      ('${MANAGER}', '${ORG_A}', 'manager', now()),
      ('${ADMIN}', '${ORG_A}', 'admin', now())
    on conflict do nothing;

    do $seed_9230$ begin
      insert into public.channel_sessions (
        id, organization_id, waha_session_name, webhook_path_token, webhook_secret_encrypted
      ) values (
        '${SESS_CANAL}', '${ORG_A}', 'inv-9230-sess', 'tok-9230-segredo', '\\xdeadbeef'::bytea
      );
    exception when unique_violation then null; end $seed_9230$;

    insert into public.maestro_sessions (id, organization_id, user_id, title)
      values ('${MAESTRO_SESS}', '${ORG_A}', '${AGENT}', 'Sessão 9230')
    on conflict (id) do nothing;

    insert into public.maestro_missions (
      id, organization_id, requested_by_user_id, requested_by_role, session_id, raw_text, status
    )
      values ('${MAESTRO_MISSION}', '${ORG_A}', '${AGENT}', 'agent', '${MAESTRO_SESS}', 'Missão 9230', 'running')
    on conflict (id) do nothing;

    insert into public.financial_accounts (id, organization_id, name)
      values ('${CONTA_FIN}', '${ORG_A}', 'Conta 9230')
    on conflict (id) do nothing;

    insert into public.financial_entries (
      id, organization_id, account_id, direction, status, amount_cents, entry_date, paid_at, description
    ) values
      ('${ENTRY_PAID}', '${ORG_A}', '${CONTA_FIN}', 'in', 'paid', 15000, current_date, now(), 'Pago 9230'),
      ('${ENTRY_PENDING}', '${ORG_A}', '${CONTA_FIN}', 'in', 'pending', 9000, current_date, null, 'Pendente 9230')
    on conflict (id) do nothing;

    insert into public.erp_corporate_partners (id, organization_id, full_name, equity_percent)
      values ('${PARTNER_ERP}', '${ORG_A}', 'Sócia 9230', 50)
    on conflict (id) do nothing;

    insert into public.contacts (id, organization_id, display_name)
      values ('${CONTACT_9230}', '${ORG_A}', 'Contato 9230')
    on conflict (id) do nothing;

    insert into public.social_drive_sources (
      id, organization_id, account_email, oauth_access_token_encrypted, oauth_refresh_token_encrypted
    ) values (
      '${DRIVE_SRC}', '${ORG_A}', 'drive-9230@invariant.test', 'enc-access', 'enc-refresh'
    ) on conflict (organization_id) do nothing;

    insert into public.payment_webhook_endpoints (
      id, organization_id, name, gateway_provider, path_token, secret_encrypted, account_id
    ) values (
      '${PAY_EP}', '${ORG_A}', 'Gateway 9230', 'generic', 'pay-tok-9230-segredo', 'enc-secret', '${CONTA_FIN}'
    ) on conflict (path_token) do nothing;
  `);
});

describe("9230 · P0 #4 — Maestro sem escrita direta em missions/steps e WITH CHECK em sessions", () => {
  it("authenticated não tem INSERT/UPDATE/DELETE em maestro_missions nem maestro_mission_steps", () => {
    for (const tabela of ["maestro_missions", "maestro_mission_steps"]) {
      for (const priv of ["insert", "update", "delete"]) {
        expect(
          sql(`select has_table_privilege('authenticated', 'public.${tabela}', '${priv}');`),
          `authenticated ainda tem ${priv} em ${tabela}`,
        ).toBe("f");
      }
    }

    const erroInsert = erroSql(`
      set role authenticated;
      select set_config('request.jwt.claims', '{"sub":"${ADMIN}"}', false);
      insert into public.maestro_missions (organization_id, requested_by_user_id, requested_by_role, raw_text)
        values ('${ORG_A}', '${ADMIN}', 'admin', 'Prova de permissão 9230');
    `);
    expect(erroInsert.toLowerCase()).toContain("permission denied");

    // Controle positivo: leitura continua funcionando sob RLS
    expect(
      countAs(AGENT, `select count(*) from public.maestro_missions where id = '${MAESTRO_MISSION}';`),
    ).toBe(1);
  });

  it("maestro_sessions_update impede trocar user_id para outro membro e bloqueia viewer", () => {
    expect(
      writeCountAs(
        AGENT,
        `update public.maestro_sessions set user_id = '${ADMIN}' where id = '${MAESTRO_SESS}'`,
      ),
    ).toBe(0);
    expect(
      writeCountAs(
        VIEWER,
        `update public.maestro_sessions set title = 'Hack' where id = '${MAESTRO_SESS}'`,
      ),
    ).toBe(0);
    expect(
      writeCountAs(
        AGENT,
        `update public.maestro_sessions set title = 'Sessão 9230 atualizada' where id = '${MAESTRO_SESS}'`,
      ),
    ).toBe(1);
  });
});

describe("9230 · P0 #5 — 17 policies financeiras/ERP simétricas + imutabilidade de DELETE em pago", () => {
  it("catálogo: 0 policies *_write ou *_all nas 17 tabelas; todas têm insert/update/delete com fn_role_at_least", () => {
    const listaSql = TABELAS_FIN_ERP.map((t) => `'${t}'`).join(",");
    expect(
      sql(`
        select count(*) from pg_policies
         where schemaname = 'public'
           and tablename in (${listaSql})
           and (cmd = 'ALL' or policyname like '%_write' or policyname like '%_all');
      `),
    ).toBe("0");

    const faltando = sql(`
      select coalesce(string_agg(tablename || ':' || policyname, ','), '')
        from pg_policies
       where schemaname = 'public'
         and tablename in (${listaSql})
         and cmd in ('INSERT', 'UPDATE', 'DELETE')
         and permissive = 'PERMISSIVE'
         and (
           (cmd in ('UPDATE', 'DELETE') and coalesce(qual, '') not like '%fn_role_at_least(%')
           or (cmd in ('INSERT', 'UPDATE') and coalesce(with_check, '') not like '%fn_role_at_least(%')
           or (coalesce(qual, '') || coalesce(with_check, '')) like '%fn_is_platform_admin(%'
         );
    `);
    expect(faltando).toBe("");
  });

  it("comportamento: agent NÃO edita/apaga financial_accounts (manager+); manager NÃO edita/apaga erp_corporate_partners (admin+)", () => {
    expect(
      writeCountAs(
        AGENT,
        `update public.financial_accounts set name = 'Bypass Agent' where id = '${CONTA_FIN}'`,
      ),
    ).toBe(0);
    expect(
      writeCountAs(
        AGENT,
        `delete from public.financial_accounts where id = '${CONTA_FIN}'`,
      ),
    ).toBe(0);
    expect(
      writeCountAs(
        MANAGER,
        `update public.financial_accounts set name = 'Conta 9230 Manager' where id = '${CONTA_FIN}'`,
      ),
    ).toBe(1);

    expect(
      writeCountAs(
        MANAGER,
        `update public.erp_corporate_partners set full_name = 'Bypass Manager' where id = '${PARTNER_ERP}'`,
      ),
    ).toBe(0);
    expect(
      writeCountAs(
        ADMIN,
        `update public.erp_corporate_partners set full_name = 'Sócia 9230 Admin' where id = '${PARTNER_ERP}'`,
      ),
    ).toBe(1);
  });

  it("trg_financial_entries_imutavel bloqueia DELETE em lançamento pago e permite em pendente", () => {
    const def = sql(`
      select pg_get_triggerdef(t.oid)
        from pg_trigger t
        join pg_class c on c.oid = t.tgrelid
       where c.relname = 'financial_entries' and t.tgname = 'trg_financial_entries_imutavel';
    `);
    expect(def).toContain("BEFORE DELETE OR UPDATE");

    const erroDeletePago = erroSql(`
      delete from public.financial_entries where id = '${ENTRY_PAID}';
    `);
    expect(erroDeletePago).toContain("lancamento_pago_imutavel");

    // Controle positivo: lançamento pendente pode ser apagado por agent+
    expect(
      writeCountAs(
        VIEWER,
        `delete from public.financial_entries where id = '${ENTRY_PENDING}'`,
      ),
    ).toBe(0);
    expect(
      writeCountAs(
        AGENT,
        `delete from public.financial_entries where id = '${ENTRY_PENDING}'`,
      ),
    ).toBe(1);
  });
});

describe("9230 · P1 #8 — Tabelas server-only e column-level SELECT nas colunas sensíveis", () => {
  it("authenticated não lê colunas sensíveis em channel_sessions, social_drive_sources e payment_webhook_endpoints", () => {
    const casos: Array<[string, string]> = [
      ["channel_sessions", "webhook_path_token"],
      ["channel_sessions", "webhook_secret_encrypted"],
      ["channel_sessions", "meta_token_encrypted"],
      ["channel_sessions", "zernio_token_encrypted"],
      ["channel_sessions", "datafy_token_encrypted"],
      ["social_drive_sources", "oauth_access_token_encrypted"],
      ["social_drive_sources", "oauth_refresh_token_encrypted"],
      ["payment_webhook_endpoints", "path_token"],
      ["payment_webhook_endpoints", "secret_encrypted"],
    ];

    for (const [tabela, coluna] of casos) {
      expect(
        sql(`select has_column_privilege('authenticated', 'public.${tabela}', '${coluna}', 'select');`),
        `authenticated ainda pode ler ${tabela}.${coluna}`,
      ).toBe("f");

      const erro = erroSql(`
        set role authenticated;
        select set_config('request.jwt.claims', '{"sub":"${ADMIN}"}', false);
        select ${coluna} from public.${tabela} limit 1;
      `);
      expect(erro.toLowerCase()).toContain("permission denied");
    }

    // Controle positivo: count(*) e colunas seguras continuam acessíveis sob RLS
    expect(
      countAs(ADMIN, `select count(*) from public.channel_sessions where id = '${SESS_CANAL}';`),
    ).toBe(1);
    expect(
      countAs(
        MANAGER,
        `select count(*) from public.payment_webhook_endpoints where id = '${PAY_EP}';`,
      ),
    ).toBe(1);
    expect(
      countAs(
        AGENT,
        `select count(*) from public.social_drive_sources where organization_id = '${ORG_A}';`,
      ),
    ).toBe(1);
  });
});

describe("9230 · P1 #9 — 5 tabelas server-only + 13 operacionais (agent+)", () => {
  it("todas as 10 tabelas server-only (Maestro + P1 #8 + P1 #9) não aceitam DML de authenticated nem têm support_write_*", () => {
    for (const tabela of SERVER_ONLY_10) {
      for (const priv of ["insert", "update", "delete"]) {
        expect(
          sql(`select has_table_privilege('authenticated', 'public.${tabela}', '${priv}');`),
          `authenticated ainda tem ${priv} em ${tabela}`,
        ).toBe("f");
      }
      expect(
        sql(`select count(*) from pg_policies where schemaname = 'public' and tablename = '${tabela}' and policyname like 'support_write_%';`),
        `tabela server-only ${tabela} manteve policy support_write_*`,
      ).toBe("0");
    }
  });

  it("as 13 operacionais não têm policy ALL só-tenancy; viewer é barrado em contacts e agent passa", () => {
    const listaSql = OPERACIONAIS_13.map((t) => `'${t}'`).join(",");
    expect(
      sql(`
        select count(*) from pg_policies
         where schemaname = 'public'
           and tablename in (${listaSql})
           and permissive = 'PERMISSIVE'
           and cmd = 'ALL';
      `),
    ).toBe("0");

    expect(
      writeCountAs(
        VIEWER,
        `update public.contacts set display_name = 'Bypass Viewer' where id = '${CONTACT_9230}'`,
      ),
    ).toBe(0);
    expect(
      writeCountAs(
        AGENT,
        `update public.contacts set display_name = 'Contato 9230 Agent' where id = '${CONTACT_9230}'`,
      ),
    ).toBe(1);
  });
});
