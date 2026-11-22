-- manifest: Capa automatica de cinema (cover_timestamp_ms), automacao Comment-to-DM (social_comment_rules/dispatches), metricas de video/leads na fila social e webhook financeiro fim a fim (payment_webhook_endpoints/receipts) com RLS por organization_id.

alter table public.social_drive_sources
  add column if not exists default_cover_timestamp_ms integer not null default 1800
    check (default_cover_timestamp_ms between 0 and 60000),
  add column if not exists auto_append_tracking_link boolean not null default true,
  add column if not exists low_queue_alert_threshold integer not null default 4
    check (low_queue_alert_threshold between 0 and 50),
  add column if not exists last_low_queue_alert_at timestamptz;

alter table public.social_video_queue
  add column if not exists cover_timestamp_ms integer not null default 1800
    check (cover_timestamp_ms between 0 and 60000),
  add column if not exists tracking_link_id uuid references public.ad_tracking_links(id) on delete set null,
  add column if not exists views_count bigint not null default 0,
  add column if not exists likes_count bigint not null default 0,
  add column if not exists comments_count bigint not null default 0,
  add column if not exists shares_count bigint not null default 0,
  add column if not exists saves_count bigint not null default 0,
  add column if not exists leads_count integer not null default 0,
  add column if not exists metrics_updated_at timestamptz;

create index if not exists idx_social_video_queue_org_views
  on public.social_video_queue (organization_id, views_count desc, leads_count desc);

alter table public.social_publish_jobs
  add column if not exists content_type text not null default 'reel',
  add column if not exists metrics jsonb not null default '{}'::jsonb,
  add column if not exists last_comment_sync_at timestamptz;

create index if not exists idx_social_publish_jobs_published_sync
  on public.social_publish_jobs (organization_id, status, last_comment_sync_at asc nulls first)
  where status = 'published';

create table if not exists public.social_comment_rules (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 120),
  keywords text[] not null default '{}'::text[],
  match_mode text not null default 'contains' check (
    match_mode in ('contains', 'exact', 'any')
  ),
  character_filter text,
  public_reply_template text not null default '',
  dm_reply_template text not null default '',
  tracking_link_id uuid references public.ad_tracking_links(id) on delete set null,
  is_active boolean not null default true,
  triggers_count integer not null default 0,
  last_triggered_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_social_comment_rules_org_active
  on public.social_comment_rules (organization_id, is_active, created_at asc);

create table if not exists public.social_comment_dispatches (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  rule_id uuid references public.social_comment_rules(id) on delete set null,
  video_id uuid references public.social_video_queue(id) on delete set null,
  platform text not null,
  account_id text not null,
  external_post_id text not null,
  external_comment_id text not null,
  commenter_handle text,
  comment_text text,
  public_replied boolean not null default false,
  dm_sent boolean not null default false,
  error_message text,
  created_at timestamptz not null default now(),
  unique (organization_id, platform, external_comment_id)
);

create index if not exists idx_social_comment_dispatches_org_post
  on public.social_comment_dispatches (organization_id, external_post_id, created_at desc);

create table if not exists public.payment_webhook_endpoints (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 120),
  gateway_provider text not null default 'pagseguro' check (
    gateway_provider in ('pagseguro', 'asaas', 'stripe', 'mercadopago', 'generic')
  ),
  path_token text not null unique,
  secret_encrypted text,
  account_id uuid not null references public.financial_accounts(id) on delete restrict,
  account_plan_id uuid references public.account_plans(id) on delete set null,
  pipeline_id uuid references public.crm_pipelines(id) on delete set null,
  won_stage_id uuid references public.crm_stages(id) on delete set null,
  send_welcome_whatsapp boolean not null default true,
  welcome_template text not null default '',
  is_active boolean not null default true,
  events_processed integer not null default 0,
  last_event_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_payment_webhook_endpoints_org
  on public.payment_webhook_endpoints (organization_id, is_active, created_at desc);

create table if not exists public.payment_webhook_receipts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  endpoint_id uuid references public.payment_webhook_endpoints(id) on delete set null,
  gateway_provider text not null,
  external_charge_id text not null,
  amount_cents bigint not null check (amount_cents > 0),
  currency text not null default 'BRL' check (char_length(currency) = 3),
  financial_entry_id uuid references public.financial_entries(id) on delete set null,
  contact_id uuid references public.contacts(id) on delete set null,
  lead_id uuid references public.crm_leads(id) on delete set null,
  welcome_sent boolean not null default false,
  processed_at timestamptz not null default now(),
  unique (organization_id, gateway_provider, external_charge_id)
);

create index if not exists idx_payment_webhook_receipts_org
  on public.payment_webhook_receipts (organization_id, processed_at desc);

alter table public.social_comment_rules enable row level security;
alter table public.social_comment_dispatches enable row level security;
alter table public.payment_webhook_endpoints enable row level security;
alter table public.payment_webhook_receipts enable row level security;

revoke all on public.social_comment_rules from anon;
revoke all on public.social_comment_dispatches from anon;
revoke all on public.payment_webhook_endpoints from anon;
revoke all on public.payment_webhook_receipts from anon;

grant select, insert, update, delete on public.social_comment_rules to authenticated, service_role;
grant select, insert, update, delete on public.social_comment_dispatches to authenticated, service_role;
grant select, insert, update, delete on public.payment_webhook_endpoints to authenticated, service_role;
grant select, insert, update, delete on public.payment_webhook_receipts to authenticated, service_role;

drop policy if exists "tenant_isolation_social_comment_rules_all" on public.social_comment_rules;
create policy "tenant_isolation_social_comment_rules_all" on public.social_comment_rules
  for all to authenticated
  using (
    (select public.fn_is_platform_admin())
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
    )
  )
  with check (
    organization_id in (select public.fn_user_org_ids())
    and public.fn_role_at_least(organization_id, 'agent')
  );

drop policy if exists "tenant_isolation_social_comment_dispatches_all" on public.social_comment_dispatches;
create policy "tenant_isolation_social_comment_dispatches_all" on public.social_comment_dispatches
  for all to authenticated
  using (
    (select public.fn_is_platform_admin())
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
    )
  )
  with check (
    organization_id in (select public.fn_user_org_ids())
    and public.fn_role_at_least(organization_id, 'agent')
  );

drop policy if exists "tenant_isolation_payment_webhook_endpoints_all" on public.payment_webhook_endpoints;
create policy "tenant_isolation_payment_webhook_endpoints_all" on public.payment_webhook_endpoints
  for all to authenticated
  using (
    (select public.fn_is_platform_admin())
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager')
    )
  )
  with check (
    organization_id in (select public.fn_user_org_ids())
    and public.fn_role_at_least(organization_id, 'manager')
  );

drop policy if exists "tenant_isolation_payment_webhook_receipts_all" on public.payment_webhook_receipts;
create policy "tenant_isolation_payment_webhook_receipts_all" on public.payment_webhook_receipts
  for all to authenticated
  using (
    (select public.fn_is_platform_admin())
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager')
    )
  )
  with check (
    organization_id in (select public.fn_user_org_ids())
    and public.fn_role_at_least(organization_id, 'manager')
  );

notify pgrst, 'reload schema';
