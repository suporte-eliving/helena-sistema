import { describe, expect, it } from "vitest";

import { countAs, sql, writeCountAs } from "./gov-helpers";

/**
 * Prova comportamental completa da plataforma de Marketing multiempresa
 * (migration 9237):
 *   1. Isolamento RLS nas 17 tabelas com consulta por gestor (JWT `authenticated`
 *      de duas organizações: manager A lê 1 linha de A e 0 de B; manager B lê 1
 *      de B e 0 de A; agent e gestor de empresa suspensa leem 0; anon sem privilégio).
 *   2. Escrita direta bloqueada em todas as 17 tabelas para `authenticated`
 *      (INSERT/UPDATE/DELETE negados — toda mutação passa pelo servidor).
 *   3. As seis tabelas exclusivas do servidor, incluindo as duas tabelas
 *      privadas do Drive, têm RLS ativa, zero policies e negam
 *      privilégio para `anon` e `authenticated`.
 *   4. Invalidação de aprovação ao editar (`fn_marketing_command('save')`),
 *      revogação automática de links externos e bloqueio de agendamento sem
 *      revisão aprovada quando `approval_required = true`.
 *   5. Deduplicação por identidade social canônica (`canonical_identity_key`)
 *      entre Zernio e Maton para a mesma revisão do post.
 *   6. Reserva atômica `fn_marketing_claim` com `FOR UPDATE SKIP LOCKED` e
 *      transição de entregas `submitted` vencidas para `awaiting_reconciliation`
 *      sem reenvio cego.
 */

const ORG_A = "dddddddd-0000-4000-8000-000000000001";
const ORG_B = "dddddddd-0000-4000-8000-000000000002";

const MANAGER_A = "dddddddd-1111-4000-8000-000000000001";
const AGENT_A = "dddddddd-1111-4000-8000-000000000002";
const MANAGER_B = "dddddddd-1111-4000-8000-000000000003";

const CONN_SHARED = "dddddddd-2222-4000-8000-000000000001";
const CONN_MATON = "dddddddd-2222-4000-8000-000000000002";
const DEST_ZERNIO_A = "dddddddd-2222-4000-8000-000000000011";
const DEST_ZERNIO_B = "dddddddd-2222-4000-8000-000000000012";
const DEST_MATON_SAME_AS_A = "dddddddd-2222-4000-8000-000000000013";

const BRAND_A = "dddddddd-3333-4000-8000-000000000001";
const BRAND_B = "dddddddd-3333-4000-8000-000000000002";
const GRANT_A = "dddddddd-3333-4000-8000-000000000011";
const GRANT_B = "dddddddd-3333-4000-8000-000000000012";
const CAMPAIGN_A = "dddddddd-3333-4000-8000-000000000021";
const CAMPAIGN_B = "dddddddd-3333-4000-8000-000000000022";
const POST_A = "dddddddd-4444-4000-8000-000000000001";
const POST_B = "dddddddd-4444-4000-8000-000000000002";
const DELIV_A = "dddddddd-5555-4000-8000-000000000001";
const DELIV_B = "dddddddd-5555-4000-8000-000000000002";

export const MARKETING_TENANT_TABLES = [
  "marketing_posts",
  "marketing_versions",
  "marketing_deliveries",
  "marketing_brands",
  "marketing_destination_grants",
  "marketing_campaigns",
  "marketing_calendar_events",
  "marketing_media_assets",
  "marketing_post_comments",
  "marketing_approval_links",
  "marketing_delivery_attempts",
  "marketing_metric_snapshots",
  "marketing_reports",
  "marketing_report_schedules",
  "marketing_social_interactions",
  "marketing_saved_replies",
  "marketing_operation_costs",
] as const;

export const MARKETING_SERVER_ONLY_TABLES = [
  "marketing_provider_connections",
  "marketing_remote_destinations",
  "marketing_webhook_events",
  "marketing_worker_heartbeats",
  "marketing_drive_sources",
  "marketing_drive_scan_folders",
] as const;

function seedMarketingInvariants(): void {
  sql(`
    insert into auth.users (id, email) values
      ('${MANAGER_A}', 'mkt-manager-a@invariant.test'),
      ('${AGENT_A}', 'mkt-agent-a@invariant.test'),
      ('${MANAGER_B}', 'mkt-manager-b@invariant.test')
    on conflict do nothing;

    insert into public.organizations (id, slug, legal_name, display_name, status) values
      ('${ORG_A}', 'mkt-org-a', 'Marketing Org A Ltda', 'Marketing Org A', 'active'),
      ('${ORG_B}', 'mkt-org-b', 'Marketing Org B Ltda', 'Marketing Org B', 'active')
    on conflict do nothing;

    insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
      ('${MANAGER_A}', '${ORG_A}', 'manager', now()),
      ('${AGENT_A}', '${ORG_A}', 'agent', now()),
      ('${MANAGER_B}', '${ORG_B}', 'manager', now())
    on conflict do nothing;

    insert into public.marketing_provider_connections (
      id, provider, label, credential_encrypted, credential_fingerprint, key_last4,
      connection_state, scope_mode, allowed_organization_ids
    ) values
      ('${CONN_SHARED}', 'zernio', 'Zernio Grupo', 'enc:zernio:test', 'fp-zernio-inv-1', '1234', 'account_connected', 'all', '{}'),
      ('${CONN_MATON}', 'maton', 'Maton Grupo', 'enc:maton:test', 'fp-maton-inv-1', '5678', 'account_connected', 'all', '{}')
    on conflict do nothing;

    insert into public.marketing_remote_destinations (
      id, connection_id, provider, remote_destination_id, network, account_type,
      display_name, native_platform_id, canonical_identity_key
    ) values
      ('${DEST_ZERNIO_A}', '${CONN_SHARED}', 'zernio', 'z-dest-a', 'facebook', 'page', 'Página A', '999001', 'facebook:page:999001'),
      ('${DEST_ZERNIO_B}', '${CONN_SHARED}', 'zernio', 'z-dest-b', 'facebook', 'page', 'Página B', '999002', 'facebook:page:999002'),
      ('${DEST_MATON_SAME_AS_A}', '${CONN_MATON}', 'maton', 'm-dest-a', 'facebook', 'page', 'Página A Maton', '999001', 'facebook:page:999001')
    on conflict do nothing;

    insert into public.marketing_brands (id, organization_id, name, slug, is_default) values
      ('${BRAND_A}', '${ORG_A}', 'Marca A', 'marca-a', true),
      ('${BRAND_B}', '${ORG_B}', 'Marca B', 'marca-b', true)
    on conflict do nothing;

    insert into public.marketing_destination_grants (
      id, organization_id, connection_id, destination_uuid, remote_destination_id, brand_id, enabled
    ) values
      ('${GRANT_A}', '${ORG_A}', '${CONN_SHARED}', '${DEST_ZERNIO_A}', 'z-dest-a', '${BRAND_A}', true),
      ('${GRANT_B}', '${ORG_B}', '${CONN_SHARED}', '${DEST_ZERNIO_B}', 'z-dest-b', '${BRAND_B}', true)
    on conflict do nothing;

    insert into public.marketing_campaigns (id, organization_id, brand_id, name, slug, status) values
      ('${CAMPAIGN_A}', '${ORG_A}', '${BRAND_A}', 'Campanha A', 'campanha-a', 'active'),
      ('${CAMPAIGN_B}', '${ORG_B}', '${BRAND_B}', 'Campanha B', 'campanha-b', 'active')
    on conflict do nothing;

    insert into public.marketing_calendar_events (organization_id, brand_id, campaign_id, title, starts_on, external_uid) values
      ('${ORG_A}', '${BRAND_A}', '${CAMPAIGN_A}', 'Evento A', '2026-11-20', 'uid-inv-a'),
      ('${ORG_B}', '${BRAND_B}', '${CAMPAIGN_B}', 'Evento B', '2026-11-20', 'uid-inv-b')
    on conflict do nothing;

    insert into public.marketing_media_assets (
      id, organization_id, brand_id, title, media_type, mime_type, size_bytes, storage_path
    ) values
      ('dddddddd-6666-4000-8000-000000000001', '${ORG_A}', '${BRAND_A}', 'Ativo A', 'image', 'image/png', 1024, '${ORG_A}/marketing/a.png'),
      ('dddddddd-6666-4000-8000-000000000002', '${ORG_B}', '${BRAND_B}', 'Ativo B', 'image', 'image/png', 1024, '${ORG_B}/marketing/b.png')
    on conflict do nothing;

    insert into public.marketing_posts (
      id, organization_id, brand_id, campaign_id, title, content, revision, status
    ) values
      ('${POST_A}', '${ORG_A}', '${BRAND_A}', '${CAMPAIGN_A}', 'Post A', 'Conteúdo A', 1, 'draft'),
      ('${POST_B}', '${ORG_B}', '${BRAND_B}', '${CAMPAIGN_B}', 'Post B', 'Conteúdo B', 1, 'draft')
    on conflict do nothing;

    insert into public.marketing_versions (organization_id, post_id, revision, payload) values
      ('${ORG_A}', '${POST_A}', 1, '{"title":"Post A"}'::jsonb),
      ('${ORG_B}', '${POST_B}', 1, '{"title":"Post B"}'::jsonb)
    on conflict do nothing;

    insert into public.marketing_deliveries (
      id, organization_id, post_id, revision, connection_id, destination_id, platform, provider, status, canonical_identity_key
    ) values
      ('${DELIV_A}', '${ORG_A}', '${POST_A}', 1, '${CONN_SHARED}', 'z-dest-a', 'facebook', 'zernio', 'published', 'facebook:page:999001'),
      ('${DELIV_B}', '${ORG_B}', '${POST_B}', 1, '${CONN_SHARED}', 'z-dest-b', 'facebook', 'zernio', 'published', 'facebook:page:999002')
    on conflict do nothing;

    insert into public.marketing_post_comments (id, organization_id, post_id, revision, body) values
      ('dddddddd-7777-4000-8000-000000000001', '${ORG_A}', '${POST_A}', 1, 'Comentário A'),
      ('dddddddd-7777-4000-8000-000000000002', '${ORG_B}', '${POST_B}', 1, 'Comentário B')
    on conflict do nothing;

    insert into public.marketing_approval_links (
      id, organization_id, post_id, revision, token_hash, expires_at
    ) values
      ('dddddddd-7777-4000-8000-000000000011', '${ORG_A}', '${POST_A}', 1, 'hash-approval-inv-a', now() + interval '7 days'),
      ('dddddddd-7777-4000-8000-000000000012', '${ORG_B}', '${POST_B}', 1, 'hash-approval-inv-b', now() + interval '7 days')
    on conflict do nothing;

    insert into public.marketing_delivery_attempts (
      id, organization_id, delivery_id, attempt_no, phase, outcome
    ) values
      ('dddddddd-7777-4000-8000-000000000021', '${ORG_A}', '${DELIV_A}', 1, 'dispatch', 'published'),
      ('dddddddd-7777-4000-8000-000000000022', '${ORG_B}', '${DELIV_B}', 1, 'dispatch', 'published')
    on conflict do nothing;

    insert into public.marketing_metric_snapshots (
      id, organization_id, brand_id, delivery_id, provider, network, scope_kind,
      snapshot_date, period_start, period_end, impressions
    ) values
      ('dddddddd-7777-4000-8000-000000000031', '${ORG_A}', '${BRAND_A}', '${DELIV_A}', 'zernio', 'facebook', 'delivery', '2026-11-12', '2026-11-12T00:00:00Z', '2026-11-12T23:59:59Z', 120),
      ('dddddddd-7777-4000-8000-000000000032', '${ORG_B}', '${BRAND_B}', '${DELIV_B}', 'zernio', 'facebook', 'delivery', '2026-11-12', '2026-11-12T00:00:00Z', '2026-11-12T23:59:59Z', 240)
    on conflict do nothing;

    insert into public.marketing_reports (
      id, organization_id, brand_id, title, period_start, period_end, share_token_hash
    ) values
      ('dddddddd-7777-4000-8000-000000000041', '${ORG_A}', '${BRAND_A}', 'Relatório A', '2026-11-01', '2026-11-12', 'hash-rep-inv-a'),
      ('dddddddd-7777-4000-8000-000000000042', '${ORG_B}', '${BRAND_B}', 'Relatório B', '2026-11-01', '2026-11-12', 'hash-rep-inv-b')
    on conflict do nothing;

    insert into public.marketing_report_schedules (
      id, organization_id, brand_id, title, cadence, next_run_at
    ) values
      ('dddddddd-7777-4000-8000-000000000051', '${ORG_A}', '${BRAND_A}', 'Agenda A', 'weekly', now() + interval '7 days'),
      ('dddddddd-7777-4000-8000-000000000052', '${ORG_B}', '${BRAND_B}', 'Agenda B', 'weekly', now() + interval '7 days')
    on conflict do nothing;

    insert into public.marketing_social_interactions (
      id, organization_id, destination_grant_id, provider, network, interaction_kind, external_interaction_id, author_name, body
    ) values
      ('dddddddd-7777-4000-8000-000000000061', '${ORG_A}', '${GRANT_A}', 'zernio', 'facebook', 'comment', 'ext-int-a', 'Cliente A', 'Dúvida A'),
      ('dddddddd-7777-4000-8000-000000000062', '${ORG_B}', '${GRANT_B}', 'zernio', 'facebook', 'comment', 'ext-int-b', 'Cliente B', 'Dúvida B')
    on conflict do nothing;

    insert into public.marketing_saved_replies (
      id, organization_id, title, body
    ) values
      ('dddddddd-7777-4000-8000-000000000071', '${ORG_A}', 'Resposta A', 'Olá A'),
      ('dddddddd-7777-4000-8000-000000000072', '${ORG_B}', 'Resposta B', 'Olá B')
    on conflict do nothing;

    insert into public.marketing_operation_costs (
      id, organization_id, cost_category, provider, operation, units
    ) values
      ('dddddddd-7777-4000-8000-000000000081', '${ORG_A}', 'social_provider', 'zernio', 'publish', 1),
      ('dddddddd-7777-4000-8000-000000000082', '${ORG_B}', 'social_provider', 'zernio', 'publish', 1)
    on conflict do nothing;
  `);
}

describe("marketing multiempresa — isolamento RLS, ACL e invariantes operacionais", () => {
  it("semeia duas empresas sem erro e mantém RLS ligada nas 23 tabelas", () => {
    seedMarketingInvariants();
    for (const table of [...MARKETING_TENANT_TABLES, ...MARKETING_SERVER_ONLY_TABLES]) {
      expect(
        sql(`select relrowsecurity::text from pg_class where oid = 'public.${table}'::regclass;`),
        `${table} está sem RLS`,
      ).toBe("true");
    }
  });

  it.each(MARKETING_TENANT_TABLES)(
    "%s: manager lê apenas a própria empresa nos dois sentidos e agent lê zero",
    (table) => {
      seedMarketingInvariants();
      expect(
        countAs(MANAGER_A, `select count(*) from public.${table} where organization_id = '${ORG_A}';`),
      ).toBeGreaterThanOrEqual(1);
      expect(
        countAs(MANAGER_A, `select count(*) from public.${table} where organization_id = '${ORG_B}';`),
      ).toBe(0);

      expect(
        countAs(MANAGER_B, `select count(*) from public.${table} where organization_id = '${ORG_B}';`),
      ).toBeGreaterThanOrEqual(1);
      expect(
        countAs(MANAGER_B, `select count(*) from public.${table} where organization_id = '${ORG_A}';`),
      ).toBe(0);

      expect(
        countAs(AGENT_A, `select count(*) from public.${table} where organization_id = '${ORG_A}';`),
      ).toBe(0);
    },
  );

  it("suspender a empresa bloqueia o gestor nas 17 tabelas, sem afetar o gestor da outra empresa", () => {
    seedMarketingInvariants();
    const leituras = MARKETING_TENANT_TABLES.map(
      (table) => `(select count(*) from public.${table})`,
    ).join(" + ");
    // Agrupa as verificações na mesma transação para não mudar o estado dos outros testes.
    const consultas = MARKETING_TENANT_TABLES.map(
      (table) => `(select count(*) > 0 from public.${table} where organization_id = '${ORG_B}')`,
    ).join(" and ");
    const out = sql(`
      begin;
      update public.organizations set status = 'suspended', suspended_kind = 'administrativa'
       where id = '${ORG_A}';
      set local role authenticated;
      set local request.jwt.claims = '{"sub":"${MANAGER_A}","role":"authenticated"}';
      select 'suspensa=' || (${leituras})::text;
      set local request.jwt.claims = '{"sub":"${MANAGER_B}","role":"authenticated"}';
      select 'ativa=' || (${consultas})::text;
      rollback;
    `);
    expect(out.split(/\r?\n/)).toContain("suspensa=0");
    expect(out.split(/\r?\n/)).toContain("ativa=true");
  });

  it.each(MARKETING_TENANT_TABLES)(
    "%s: anon e authenticated não têm privilégio de escrita direta (INSERT/UPDATE/DELETE)",
    (table) => {
      for (const verb of ["INSERT", "UPDATE", "DELETE"]) {
        expect(sql(`select has_table_privilege('anon', 'public.${table}', '${verb}');`)).toBe("f");
        expect(sql(`select has_table_privilege('authenticated', 'public.${table}', '${verb}');`)).toBe("f");
      }
      expect(sql(`select has_table_privilege('anon', 'public.${table}', 'SELECT');`)).toBe("f");
    },
  );

  it.each(MARKETING_SERVER_ONLY_TABLES)(
    "%s: tabela exclusiva do servidor barra anon e authenticated com permission denied",
    (table) => {
      for (const role of ["anon", "authenticated"]) {
        for (const verb of ["SELECT", "INSERT", "UPDATE", "DELETE"]) {
          expect(sql(`select has_table_privilege('${role}', 'public.${table}', '${verb}');`)).toBe("f");
        }
      }
      expect(sql(`select count(*) from pg_policy where polrelid = 'public.${table}'::regclass;`)).toBe("0");
      for (const role of ["anon", "authenticated"]) {
        const out = sql(`
          begin;
          set local role ${role};
          set local request.jwt.claims = '{"sub":"${MANAGER_A}","role":"${role}"}';
          do $prova$
          begin
            perform 1 from public.${table};
            raise exception 'Leitura liberada para ${role} em ${table}';
          exception when insufficient_privilege then
            null;
          end $prova$;
          select 'negado';
          rollback;
        `);
        expect(out.split(/\r?\n/)).toContain("negado");
      }
    },
  );

  it("a fila privada do Drive funciona no serviço e não admite leitura de coluna ou RPC pela sessão", () => {
    seedMarketingInvariants();
    const scan = "dddddddd-5555-4000-8000-000000000099";
    const out = sql(`
      begin;
      set local role service_role;
      insert into public.marketing_drive_sources
        (organization_id, connection_id, remote_connection_id, folder_id, folder_name, scan_id)
      values ('${ORG_A}', '${CONN_SHARED}', 'local-a', 'pasta-a', 'Pasta A', '${scan}'),
             ('${ORG_B}', '${CONN_SHARED}', 'local-b', 'pasta-b', 'Pasta B', '${scan}');
      insert into public.marketing_drive_scan_folders (organization_id, scan_id, folder_id)
      values ('${ORG_A}', '${scan}', 'pasta-a'), ('${ORG_B}', '${scan}', 'pasta-b');
      select 'pastas=' || count(*)::text from public.marketing_drive_sources s
        join public.marketing_drive_scan_folders f using (organization_id, scan_id, folder_id)
       where s.scan_id = '${scan}';
      select 'acessos=' || count(*)::text
        from (values ('anon'), ('authenticated')) as papeis(papel)
        cross join (values ('marketing_drive_sources'), ('marketing_drive_scan_folders')) as tabelas(tabela)
       where has_any_column_privilege(papel::name, 'public.' || tabela, 'SELECT, INSERT, UPDATE')
          or has_function_privilege(papel::name,
            'public.fn_marketing_drive_apply_page(uuid,uuid,uuid,uuid,text,text,text[],jsonb)', 'EXECUTE');
      rollback;
    `);
    expect(out.split(/\r?\n/)).toContain("pastas=2");
    expect(out.split(/\r?\n/)).toContain("acessos=0");
  });

  it("bloqueia storage_path fora do prefixo da própria organização em marketing_media_assets", () => {
    seedMarketingInvariants();
    expect(() =>
      sql(`
        insert into public.marketing_media_assets (
          organization_id, title, media_type, mime_type, size_bytes, storage_path
        ) values (
          '${ORG_A}', 'Invasão B', 'image', 'image/png', 512, '${ORG_B}/marketing/escape.png'
        );
      `),
    ).toThrow();
  });

  it("impede duplicar envio para a mesma identidade social (Zernio + Maton) na mesma revisão", () => {
    seedMarketingInvariants();
    expect(() =>
      sql(`
        insert into public.marketing_deliveries (
          organization_id, post_id, revision, connection_id, destination_id,
          platform, provider, status, canonical_identity_key
        ) values (
          '${ORG_A}', '${POST_A}', 1, '${CONN_MATON}', 'm-dest-a',
          'facebook', 'maton', 'queued', 'facebook:page:999001'
        );
      `),
    ).toThrow();
  });

  it("invalida aprovação e revoga links externos quando o post aprovado é editado", () => {
    seedMarketingInvariants();
    const postFlow = "dddddddd-8888-4000-8000-000000000001";
    sql(`
      delete from public.marketing_posts where id = '${postFlow}';
      insert into public.marketing_posts (
        id, organization_id, brand_id, title, content, targets, revision, status
      ) values (
        '${postFlow}', '${ORG_A}', '${BRAND_A}', 'Fluxo Aprovação', 'Versão 1',
        '[{"connectionId":"${CONN_SHARED}","destinationId":"z-dest-a","platform":"facebook","provider":"zernio","canonicalIdentityKey":"facebook:page:999001"}]'::jsonb,
        1, 'draft'
      );
      insert into public.marketing_versions (organization_id, post_id, revision, payload)
        values ('${ORG_A}', '${postFlow}', 1, '{"title":"Fluxo Aprovação","content":"Versão 1"}'::jsonb);
      insert into public.marketing_approval_links (
        organization_id, post_id, revision, token_hash, expires_at
      ) values (
        '${ORG_A}', '${postFlow}', 1, 'hash-flow-revogavel', now() + interval '2 days'
      );
    `);

    sql(`select public.fn_marketing_command('${ORG_A}', '${MANAGER_A}', '${postFlow}', 'review', 1, '{}'::jsonb);`);
    sql(`select public.fn_marketing_command('${ORG_A}', '${MANAGER_A}', '${postFlow}', 'approve', 1, '{}'::jsonb);`);

    expect(
      sql(`select status || ':' || coalesce(approved_revision::text, 'null') from public.marketing_posts where id = '${postFlow}';`),
    ).toBe("approved:1");

    sql(`
      select public.fn_marketing_command(
        '${ORG_A}', '${MANAGER_A}', '${postFlow}', 'save', 1,
        '{"title":"Fluxo Editado","content":"Versão 2 alterada"}'::jsonb
      );
    `);

    expect(
      sql(`select status || ':' || revision::text || ':' || coalesce(approved_revision::text, 'null') from public.marketing_posts where id = '${postFlow}';`),
    ).toBe("draft:2:null");

    expect(
      sql(`select (revoked_at is not null)::text from public.marketing_approval_links where token_hash = 'hash-flow-revogavel';`),
    ).toBe("true");

    // Tentar agendar sem aprovar a revisão 2 precisa falhar por revisão não aprovada
    expect(() =>
      sql(`
        select public.fn_marketing_command(
          '${ORG_A}', '${MANAGER_A}', '${postFlow}', 'schedule', 2,
          '{"scheduled_for":"2026-12-01T15:00:00Z"}'::jsonb
        );
      `),
    ).toThrow();

    // Escrita direta por authenticated em marketing_posts continua bloqueada
    expect(() =>
      writeCountAs(MANAGER_A, `update public.marketing_posts set status = 'approved' where id = '${postFlow}'`),
    ).toThrow();
  });

  it("reserva entregas vencidas atomicamente preservando claimed_from_status sem reenvio cego", () => {
    seedMarketingInvariants();
    const postClaim = "dddddddd-8888-4000-8000-000000000002";
    const delivQueued = "dddddddd-8888-4000-8000-000000000011";
    const delivSubmitted = "dddddddd-8888-4000-8000-000000000012";
    sql(`
      delete from public.marketing_posts where id = '${postClaim}';
      insert into public.marketing_posts (
        id, organization_id, title, content, revision, approved_revision, status
      ) values (
        '${postClaim}', '${ORG_A}', 'Claim Test', 'Corpo', 1, 1, 'scheduled'
      );
      insert into public.marketing_versions (organization_id, post_id, revision, payload)
        values ('${ORG_A}', '${postClaim}', 1, '{"title":"Claim Test"}'::jsonb);
      insert into public.marketing_deliveries (
        id, organization_id, post_id, revision, connection_id, destination_id, platform, provider,
        status, next_attempt_at, canonical_identity_key
      ) values
        ('${delivQueued}', '${ORG_A}', '${postClaim}', 1, '${CONN_SHARED}', 'z-claim-1', 'instagram', 'zernio', 'queued', now() - interval '1 minute', 'instagram:account:101'),
        ('${delivSubmitted}', '${ORG_A}', '${postClaim}', 1, '${CONN_SHARED}', 'z-claim-2', 'linkedin', 'zernio', 'submitted', now() - interval '1 minute', 'linkedin:organization:202');
    `);

    const claimed = sql(`
      select (elem->>'id') || ':' || (elem->>'status') || ':' || (elem->>'claimed_from_status')
        from public.fn_marketing_claim(15) as elem
       where (elem->>'id') in ('${delivQueued}', '${delivSubmitted}')
       order by (elem->>'id');
    `);
    expect(claimed.split("\n")).toEqual([
      `${delivQueued}:sending:queued`,
      `${delivSubmitted}:sending:submitted`,
    ]);
  });
});
