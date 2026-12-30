-- manifest: Preserva os 23 objetos de dados e a fila de Marketing já distribuídos antes do fluxo de aprovação de vídeos.
-- Origem dos seis blocos em 26d6f77ac59322ff0f12265071726300fc0edbc8.
-- As filas marketing_* e social_* possuem recibos e aprovações independentes.
-- Nenhum item é transferido, disparado ou associado a uma conta por esta alteração.
-- Um bloco atômico mantém DDL e permissões juntos mesmo se o kit executar
-- o baseline sem uma transação ao redor do arquivo completo.
do $marketing_legado$
declare
  tempo_anterior text := current_setting('lock_timeout');
begin
  perform set_config('lock_timeout','8s',true);

-- Origem 20261111170000_9227_marketing_operacional.sql
create table if not exists public.marketing_posts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  title text not null,
  content text not null default '',
  media_items jsonb not null default '[]',
  targets jsonb not null default '[]',
  revision integer not null default 1,
  approved_revision integer,
  approved_by uuid references auth.users(id),
  approved_at timestamptz,
  status text not null default 'draft' check (status in ('draft','review','approved','scheduled','processing','published','partial','failed','cancelled','unknown')),
  scheduled_for timestamptz,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  check (approved_revision is null or approved_revision = revision)
);

create table if not exists public.marketing_versions (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  post_id uuid not null,
  revision integer not null,
  payload jsonb not null,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  primary key (organization_id, post_id, revision),
  foreign key (organization_id, post_id) references public.marketing_posts(organization_id, id) on delete cascade
);

create table if not exists public.marketing_deliveries (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  post_id uuid not null,
  revision integer not null,
  connection_id uuid not null,
  destination_id text not null,
  platform text not null,
  provider text not null,
  status text not null default 'queued' check (status in ('queued','sending','submitted','published','failed','cancelled','unknown')),
  remote_id text,
  permalink text,
  error text,
  started_at timestamptz,
  next_attempt_at timestamptz not null default now(),
  metrics jsonb,
  metrics_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (organization_id, post_id, revision) references public.marketing_versions(organization_id, post_id, revision) on delete cascade,
  unique (post_id, revision, connection_id, destination_id)
);

create index if not exists marketing_posts_org_date on public.marketing_posts(organization_id, created_at desc);


alter table public.marketing_posts enable row level security;
alter table public.marketing_versions enable row level security;
alter table public.marketing_deliveries enable row level security;

revoke all on public.marketing_posts, public.marketing_versions, public.marketing_deliveries from public, anon, authenticated;
grant select on public.marketing_posts, public.marketing_versions, public.marketing_deliveries to authenticated;
grant all on public.marketing_posts, public.marketing_versions, public.marketing_deliveries to service_role;

-- Origem 20261112090000_9228_marketing_plataforma_completa.sql
-- ============================================================================
-- 1. MARCAS / UNIDADES EDITORIAIS DA EMPRESA
-- ============================================================================
create table if not exists public.marketing_brands (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  name text not null,
  slug text not null,
  description text not null default '',
  logo_url text,
  primary_color text,
  accent_color text,
  tone_of_voice text not null default '',
  editorial_pillars jsonb not null default '[]'::jsonb,
  default_ctas jsonb not null default '[]'::jsonb,
  default_links jsonb not null default '[]'::jsonb,
  utm_defaults jsonb not null default '{}'::jsonb,
  forbidden_terms jsonb not null default '[]'::jsonb,
  require_approval boolean not null default true,
  approval_roles jsonb not null default '["manager","admin"]'::jsonb,
  is_default boolean not null default false,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, slug)
);

create index if not exists marketing_brands_org_idx
  on public.marketing_brands(organization_id, is_default desc, name asc);

-- ============================================================================
-- 2. CONEXÕES CONTRATANTES E DESTINOS REMOTOS (EXCLUSIVOS DO SERVIDOR)
-- ============================================================================
create table if not exists public.marketing_provider_connections (
  id uuid primary key default gen_random_uuid(),
  provider text not null check (provider in ('zernio', 'maton')),
  label text not null,
  credential_encrypted text not null,
  credential_fingerprint text not null,
  key_last4 text not null default '',
  connection_state text not null default 'key_saved'
    check (connection_state in ('key_saved', 'credential_validated', 'account_connected', 'publish_verified', 'invalid', 'disabled')),
  scope_mode text not null default 'selected'
    check (scope_mode in ('all', 'selected')),
  allowed_organization_ids uuid[] not null default '{}',
  enabled boolean not null default true,
  remote_team_or_account jsonb not null default '{}'::jsonb,
  last_validated_at timestamptz,
  last_synced_at timestamptz,
  last_error text,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (provider, credential_fingerprint)
);

create table if not exists public.marketing_remote_destinations (
  id uuid primary key default gen_random_uuid(),
  connection_id uuid not null references public.marketing_provider_connections(id) on delete cascade,
  provider text not null check (provider in ('zernio', 'maton')),
  remote_destination_id text not null,
  remote_connection_ref text,
  network text not null,
  account_type text not null default 'page',
  display_name text not null,
  handle text,
  native_platform_id text,
  canonical_identity_key text,
  remote_status text not null default 'ACTIVE',
  health_status text not null default 'healthy'
    check (health_status in ('healthy', 'warning', 'error', 'unknown')),
  granted_scopes text[] not null default '{}',
  missing_scopes text[] not null default '{}',
  capabilities jsonb not null default '{}'::jsonb,
  publish_verified_at timestamptz,
  metadata jsonb not null default '{}'::jsonb,
  synced_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (connection_id, remote_destination_id)
);

create index if not exists marketing_remote_destinations_identity_idx
  on public.marketing_remote_destinations(canonical_identity_key)
  where canonical_identity_key is not null;

-- ============================================================================
-- 3. AUTORIZAÇÃO GRANULAR POR DESTINO E POR EMPRESA (TENANT-AWARE)
-- ============================================================================
create table if not exists public.marketing_destination_grants (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  connection_id uuid not null references public.marketing_provider_connections(id) on delete cascade,
  destination_uuid uuid not null references public.marketing_remote_destinations(id) on delete cascade,
  remote_destination_id text not null,
  brand_id uuid,
  enabled boolean not null default true,
  is_preferred_provider boolean not null default false,
  min_role text not null default 'manager'
    check (min_role in ('agent', 'manager', 'admin')),
  allowed_user_ids uuid[],
  native_target_override text,
  granted_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, destination_uuid),
  foreign key (organization_id, brand_id)
    references public.marketing_brands(organization_id, id) on delete set null
);

create index if not exists marketing_destination_grants_org_idx
  on public.marketing_destination_grants(organization_id, enabled);

-- ============================================================================
-- 4. CAMPANHAS E PLANEJAMENTO EDITORIAL + DATAS SAZONAIS (.ICS)
-- ============================================================================
create table if not exists public.marketing_campaigns (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  brand_id uuid,
  name text not null,
  slug text not null,
  objective text not null default 'awareness'
    check (objective in ('awareness', 'engagement', 'traffic', 'leads', 'sales', 'retention', 'institutional')),
  status text not null default 'planning'
    check (status in ('planning', 'active', 'paused', 'completed', 'archived', 'template')),
  is_template boolean not null default false,
  briefing text not null default '',
  target_audience text not null default '',
  channels text[] not null default '{}',
  tags text[] not null default '{}',
  utm_campaign text,
  utm_source text,
  utm_medium text,
  utm_content text,
  meta_ad_campaign_id text,
  budget_cents bigint not null default 0,
  currency text not null default 'BRL',
  starts_at date,
  ends_at date,
  owner_user_id uuid references auth.users(id) on delete set null,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  unique (organization_id, slug),
  foreign key (organization_id, brand_id)
    references public.marketing_brands(organization_id, id) on delete set null
);

create index if not exists marketing_campaigns_org_dates_idx
  on public.marketing_campaigns(organization_id, status, starts_at desc);

create table if not exists public.marketing_calendar_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  brand_id uuid,
  campaign_id uuid,
  title text not null,
  description text not null default '',
  event_kind text not null default 'seasonal'
    check (event_kind in ('seasonal', 'holiday', 'launch', 'reminder', 'ics_imported')),
  starts_on date not null,
  ends_on date,
  recurrence_rule text,
  external_uid text,
  color text not null default '#6366f1',
  tags text[] not null default '{}',
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  foreign key (organization_id, brand_id)
    references public.marketing_brands(organization_id, id) on delete set null,
  foreign key (organization_id, campaign_id)
    references public.marketing_campaigns(organization_id, id) on delete set null
);

create unique index if not exists marketing_calendar_events_org_uid_uniq
  on public.marketing_calendar_events(organization_id, external_uid)
  where external_uid is not null;

create index if not exists marketing_calendar_events_org_dates_idx
  on public.marketing_calendar_events(organization_id, starts_on, ends_on);

-- ============================================================================
-- 5. BIBLIOTECA ÚNICA DE MÍDIAS E INTEGRAÇÃO POR REFERÊNCIA COM O ESTÚDIO
-- ============================================================================
create table if not exists public.marketing_media_assets (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  brand_id uuid,
  source_kind text not null default 'upload'
    check (source_kind in ('upload', 'estudio_export', 'external_https', 'derived_variant')),
  parent_asset_id uuid,
  estudio_project_id text,
  estudio_export_ref text,
  title text not null,
  alt_text text not null default '',
  media_type text not null check (media_type in ('image', 'video', 'document')),
  mime_type text not null,
  size_bytes bigint not null default 0,
  width integer,
  height integer,
  aspect_ratio text,
  duration_seconds numeric(10, 2),
  sha256_hash text,
  storage_bucket text default 'whatsapp-media',
  storage_path text,
  external_url text,
  thumbnail_storage_path text,
  thumbnail_url text,
  target_network_variant text,
  tags text[] not null default '{}',
  metadata jsonb not null default '{}'::jsonb,
  archived_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, id),
  check (storage_path is null or split_part(storage_path, '/', 1) = organization_id::text),
  foreign key (organization_id, brand_id)
    references public.marketing_brands(organization_id, id) on delete set null,
  foreign key (organization_id, parent_asset_id)
    references public.marketing_media_assets(organization_id, id) on delete set null
);

create index if not exists marketing_media_assets_org_created_idx
  on public.marketing_media_assets(organization_id, created_at desc)
  where archived_at is null;

create index if not exists marketing_media_assets_org_estudio_idx
  on public.marketing_media_assets(organization_id, estudio_export_ref)
  where estudio_export_ref is not null;

-- ============================================================================
-- 6. EVOLUÇÃO IN-PLACE DE MARKETING_POSTS E APROVAÇÕES INTERNAS/EXTERNAS
-- ============================================================================
alter table public.marketing_posts
  add column if not exists entry_kind text not null default 'post',
  add column if not exists brand_id uuid,
  add column if not exists campaign_id uuid,
  add column if not exists assignee_user_id uuid references auth.users(id) on delete set null,
  add column if not exists due_at timestamptz,
  add column if not exists scheduled_timezone text not null default 'America/Sao_Paulo',
  add column if not exists scheduled_local_at text,
  add column if not exists target_overrides jsonb not null default '{}'::jsonb,
  add column if not exists crosspost_policy text not null default 'explicit_only',
  add column if not exists tags text[] not null default '{}',
  add column if not exists cloned_from_post_id uuid,
  add column if not exists approval_required boolean not null default true,
  add column if not exists rejection_reason text;

do $$
begin
  alter table public.marketing_posts drop constraint if exists marketing_posts_status_check;
  alter table public.marketing_posts
    add constraint marketing_posts_status_check
    check (status in ('draft','review','changes_requested','approved','scheduled','processing','published','partial','failed','cancelled','unknown'));

  alter table public.marketing_posts drop constraint if exists marketing_posts_entry_kind_check;
  alter table public.marketing_posts
    add constraint marketing_posts_entry_kind_check
    check (entry_kind in ('post', 'idea', 'demand'));

  alter table public.marketing_posts drop constraint if exists marketing_posts_crosspost_policy_check;
  alter table public.marketing_posts
    add constraint marketing_posts_crosspost_policy_check
    check (crosspost_policy in ('explicit_only', 'meta_native_ig_to_fb'));

  if not exists (
    select 1 from pg_constraint
    where conname = 'marketing_posts_brand_org_fkey'
      and conrelid = 'public.marketing_posts'::regclass
  ) then
    alter table public.marketing_posts
      add constraint marketing_posts_brand_org_fkey
      foreign key (organization_id, brand_id)
      references public.marketing_brands(organization_id, id) on delete set null;
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'marketing_posts_campaign_org_fkey'
      and conrelid = 'public.marketing_posts'::regclass
  ) then
    alter table public.marketing_posts
      add constraint marketing_posts_campaign_org_fkey
      foreign key (organization_id, campaign_id)
      references public.marketing_campaigns(organization_id, id) on delete set null;
  end if;
end $$;

create index if not exists marketing_posts_org_scheduled_idx
  on public.marketing_posts(organization_id, scheduled_for)
  where scheduled_for is not null;

create index if not exists marketing_posts_org_status_idx
  on public.marketing_posts(organization_id, status, updated_at desc);

create index if not exists marketing_posts_org_campaign_idx
  on public.marketing_posts(organization_id, campaign_id)
  where campaign_id is not null;

create table if not exists public.marketing_post_comments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  post_id uuid not null,
  revision integer not null,
  kind text not null default 'comment'
    check (kind in ('comment', 'request_changes', 'approve', 'external_approve', 'external_request_changes')),
  author_user_id uuid references auth.users(id) on delete set null,
  external_author_name text,
  external_author_email text,
  body text not null,
  created_at timestamptz not null default now(),
  foreign key (organization_id, post_id)
    references public.marketing_posts(organization_id, id) on delete cascade
);

create index if not exists marketing_post_comments_post_idx
  on public.marketing_post_comments(organization_id, post_id, created_at asc);

create table if not exists public.marketing_approval_links (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  post_id uuid not null,
  revision integer not null,
  token_hash text not null unique,
  reviewer_label text not null default 'Aprovador externo',
  expires_at timestamptz not null,
  revoked_at timestamptz,
  decided_at timestamptz,
  decision text check (decision in ('approved', 'changes_requested')),
  decision_note text,
  decision_ip text,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  foreign key (organization_id, post_id, revision)
    references public.marketing_versions(organization_id, post_id, revision) on delete cascade
);

create index if not exists marketing_approval_links_post_idx
  on public.marketing_approval_links(organization_id, post_id, revision);

-- ============================================================================
-- 7. EVOLUÇÃO DE MARKETING_DELIVERIES, TENTATIVAS E WEBHOOKS DEDUPLICADOS
-- ============================================================================
alter table public.marketing_deliveries
  add column if not exists scheduled_for timestamptz,
  add column if not exists submitted_at timestamptz,
  add column if not exists confirmed_at timestamptz,
  add column if not exists last_checked_at timestamptz,
  add column if not exists canonical_identity_key text,
  add column if not exists logical_dispatch_key text,
  add column if not exists attempt_count integer not null default 0,
  add column if not exists poll_count integer not null default 0,
  add column if not exists error_code text,
  add column if not exists provider_payload jsonb not null default '{}'::jsonb;

do $$
begin
  alter table public.marketing_deliveries drop constraint if exists marketing_deliveries_status_check;
  alter table public.marketing_deliveries
    add constraint marketing_deliveries_status_check
    check (status in ('queued','preparing','sending','submitted','published','failed','cancelled','awaiting_reconciliation','unknown'));
end $$;

do $indice_marketing$
begin
  if exists (
    select 1 from pg_index
     where indexrelid=to_regclass('public.marketing_deliveries_due')
       and indrelid='public.marketing_deliveries'::regclass
       and position('awaiting_reconciliation' in coalesce(pg_get_expr(indpred,indrelid),''))=0
  ) then
    drop index public.marketing_deliveries_due;
  end if;
end
$indice_marketing$;
create index if not exists marketing_deliveries_due
  on public.marketing_deliveries(next_attempt_at)
  where status in ('queued', 'submitted', 'awaiting_reconciliation');

-- Impede publicar a mesma revisão do post duas vezes no mesmo destino social real (ex.: Zernio + Maton juntos)
create unique index if not exists marketing_deliveries_canonical_identity_uniq
  on public.marketing_deliveries(organization_id, post_id, revision, canonical_identity_key)
  where canonical_identity_key is not null and status <> 'cancelled';

create index if not exists marketing_deliveries_remote_id_idx
  on public.marketing_deliveries(provider, remote_id)
  where remote_id is not null;

create table if not exists public.marketing_delivery_attempts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  delivery_id uuid not null references public.marketing_deliveries(id) on delete cascade,
  attempt_no integer not null default 1,
  phase text not null check (phase in ('dispatch', 'poll', 'webhook', 'reconcile')),
  http_status integer,
  outcome text not null check (outcome in ('submitted', 'published', 'retryable_error', 'permanent_error', 'ambiguous_timeout', 'pending')),
  remote_id text,
  error_code text,
  error_message text,
  duration_ms integer,
  created_at timestamptz not null default now()
);

create index if not exists marketing_delivery_attempts_delivery_idx
  on public.marketing_delivery_attempts(organization_id, delivery_id, created_at desc);

create table if not exists public.marketing_webhook_events (
  id uuid primary key default gen_random_uuid(),
  provider text not null,
  event_id text not null,
  event_type text not null,
  resolved_org_id uuid references public.organizations(id) on delete set null,
  delivery_id uuid references public.marketing_deliveries(id) on delete set null,
  signature_valid boolean not null default false,
  processed_status text not null default 'processed',
  payload_summary jsonb not null default '{}'::jsonb,
  received_at timestamptz not null default now(),
  unique (provider, event_id)
);

-- ============================================================================
-- 8. SÉRIES HISTÓRICAS DE MÉTRICAS, RELATÓRIOS E AGENDAMENTOS RECORRENTES
-- ============================================================================
create table if not exists public.marketing_metric_snapshots (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  brand_id uuid,
  campaign_id uuid,
  delivery_id uuid references public.marketing_deliveries(id) on delete set null,
  destination_grant_id uuid references public.marketing_destination_grants(id) on delete set null,
  provider text not null,
  network text not null,
  scope_kind text not null check (scope_kind in ('delivery', 'account_daily')),
  snapshot_date date not null,
  period_start timestamptz not null,
  period_end timestamptz not null,
  impressions bigint,
  reach bigint,
  views bigint,
  likes bigint,
  comments bigint,
  shares bigint,
  saves bigint,
  clicks bigint,
  followers bigint,
  followers_delta bigint,
  engagement_rate numeric(8, 4),
  extra_metrics jsonb not null default '{}'::jsonb,
  metric_definitions jsonb not null default '{}'::jsonb,
  collected_at timestamptz not null default now(),
  foreign key (organization_id, brand_id)
    references public.marketing_brands(organization_id, id) on delete set null,
  foreign key (organization_id, campaign_id)
    references public.marketing_campaigns(organization_id, id) on delete set null
);

create unique index if not exists marketing_metric_snapshots_scope_uniq
  on public.marketing_metric_snapshots(
    organization_id,
    scope_kind,
    coalesce(delivery_id, '00000000-0000-0000-0000-000000000000'::uuid),
    coalesce(destination_grant_id, '00000000-0000-0000-0000-000000000000'::uuid),
    snapshot_date
  );

create index if not exists marketing_metric_snapshots_org_date_idx
  on public.marketing_metric_snapshots(organization_id, snapshot_date desc, network);

create table if not exists public.marketing_reports (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  brand_id uuid,
  campaign_id uuid,
  title text not null,
  period_start date not null,
  period_end date not null,
  compare_previous boolean not null default true,
  networks text[] not null default '{}',
  summary_json jsonb not null default '{}'::jsonb,
  share_token_hash text unique,
  share_expires_at timestamptz,
  share_revoked_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  foreign key (organization_id, brand_id)
    references public.marketing_brands(organization_id, id) on delete set null,
  foreign key (organization_id, campaign_id)
    references public.marketing_campaigns(organization_id, id) on delete set null
);

create index if not exists marketing_reports_org_created_idx
  on public.marketing_reports(organization_id, created_at desc);

create table if not exists public.marketing_report_schedules (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  brand_id uuid,
  title text not null,
  cadence text not null check (cadence in ('weekly', 'monthly')),
  window_days integer not null default 7 check (window_days between 1 and 90),
  timezone text not null default 'America/Sao_Paulo',
  recipients text[] not null default '{}',
  enabled boolean not null default true,
  next_run_at timestamptz not null,
  last_run_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (organization_id, brand_id)
    references public.marketing_brands(organization_id, id) on delete set null
);

create index if not exists marketing_report_schedules_due_idx
  on public.marketing_report_schedules(next_run_at)
  where enabled = true;

-- ============================================================================
-- 9. INTERAÇÕES SOCIAIS (INTEGRADAS A CONTACTS E CONVERSATIONS) E RESPOSTAS SALVAS
-- ============================================================================
create table if not exists public.marketing_social_interactions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  destination_grant_id uuid references public.marketing_destination_grants(id) on delete set null,
  delivery_id uuid references public.marketing_deliveries(id) on delete set null,
  post_id uuid,
  contact_id uuid references public.contacts(id) on delete set null,
  conversation_id uuid references public.conversations(id) on delete set null,
  provider text not null,
  network text not null,
  interaction_kind text not null check (interaction_kind in ('comment', 'mention', 'dm', 'review')),
  external_interaction_id text not null,
  author_name text not null,
  author_handle text,
  author_external_id text,
  body text not null default '',
  rating integer check (rating is null or (rating between 1 and 5)),
  resolution_status text not null default 'unresolved'
    check (resolution_status in ('unresolved', 'in_progress', 'resolved', 'archived')),
  assignee_user_id uuid references auth.users(id) on delete set null,
  tags text[] not null default '{}',
  internal_notes jsonb not null default '[]'::jsonb,
  reply_window_expires_at timestamptz,
  last_replied_at timestamptz,
  last_reply_text text,
  occurred_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, provider, network, external_interaction_id),
  foreign key (organization_id, post_id)
    references public.marketing_posts(organization_id, id) on delete set null
);

create index if not exists marketing_social_interactions_org_status_idx
  on public.marketing_social_interactions(organization_id, resolution_status, occurred_at desc);

create table if not exists public.marketing_saved_replies (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  title text not null,
  body text not null,
  networks text[] not null default '{}',
  tags text[] not null default '{}',
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists marketing_saved_replies_org_idx
  on public.marketing_saved_replies(organization_id, title asc);

-- ============================================================================
-- 10. CUSTOS OPERACIONAIS (SEPARADOS DE IA E ANÚNCIOS) E HEARTBEAT DO WORKER
-- ============================================================================
create table if not exists public.marketing_operation_costs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  cost_category text not null check (cost_category in ('social_provider', 'media_storage_processing')),
  provider text,
  operation text not null,
  units numeric(12, 4) not null default 1,
  unit_label text not null default 'request',
  estimated_cost_cents integer not null default 0,
  currency text not null default 'BRL',
  post_id uuid,
  delivery_id uuid references public.marketing_deliveries(id) on delete set null,
  metadata jsonb not null default '{}'::jsonb,
  occurred_at timestamptz not null default now()
);

create index if not exists marketing_operation_costs_org_date_idx
  on public.marketing_operation_costs(organization_id, occurred_at desc);

create table if not exists public.marketing_worker_heartbeats (
  worker_name text primary key,
  last_started_at timestamptz not null default now(),
  last_completed_at timestamptz,
  last_status text not null default 'ok',
  processed_count integer not null default 0,
  failed_count integer not null default 0,
  details jsonb not null default '{}'::jsonb
);

-- ============================================================================
-- 11. RLS, GRANTS E ISOLAMENTO ESTRITO MULTI-EMPRESA
-- ============================================================================
-- Tabelas exclusivas do servidor (zero policies para authenticated/anon)
alter table public.marketing_provider_connections enable row level security;
alter table public.marketing_remote_destinations enable row level security;
alter table public.marketing_webhook_events enable row level security;
alter table public.marketing_worker_heartbeats enable row level security;

revoke all on
  public.marketing_provider_connections,
  public.marketing_remote_destinations,
  public.marketing_webhook_events,
  public.marketing_worker_heartbeats
from public, anon, authenticated;

grant all on
  public.marketing_provider_connections,
  public.marketing_remote_destinations,
  public.marketing_webhook_events,
  public.marketing_worker_heartbeats
to service_role;

-- Tabelas tenant-aware (leitura isolada por organization_id + papel; escrita apenas via servidor)
alter table public.marketing_brands enable row level security;
alter table public.marketing_destination_grants enable row level security;
alter table public.marketing_campaigns enable row level security;
alter table public.marketing_calendar_events enable row level security;
alter table public.marketing_media_assets enable row level security;
alter table public.marketing_post_comments enable row level security;
alter table public.marketing_approval_links enable row level security;
alter table public.marketing_delivery_attempts enable row level security;
alter table public.marketing_metric_snapshots enable row level security;
alter table public.marketing_reports enable row level security;
alter table public.marketing_report_schedules enable row level security;
alter table public.marketing_social_interactions enable row level security;
alter table public.marketing_saved_replies enable row level security;
alter table public.marketing_operation_costs enable row level security;

revoke all on
  public.marketing_brands,
  public.marketing_destination_grants,
  public.marketing_campaigns,
  public.marketing_calendar_events,
  public.marketing_media_assets,
  public.marketing_post_comments,
  public.marketing_approval_links,
  public.marketing_delivery_attempts,
  public.marketing_metric_snapshots,
  public.marketing_reports,
  public.marketing_report_schedules,
  public.marketing_social_interactions,
  public.marketing_saved_replies,
  public.marketing_operation_costs
from public, anon, authenticated;

grant select on
  public.marketing_brands,
  public.marketing_destination_grants,
  public.marketing_campaigns,
  public.marketing_calendar_events,
  public.marketing_media_assets,
  public.marketing_post_comments,
  public.marketing_approval_links,
  public.marketing_delivery_attempts,
  public.marketing_metric_snapshots,
  public.marketing_reports,
  public.marketing_report_schedules,
  public.marketing_social_interactions,
  public.marketing_saved_replies,
  public.marketing_operation_costs
to authenticated;

grant all on
  public.marketing_brands,
  public.marketing_destination_grants,
  public.marketing_campaigns,
  public.marketing_calendar_events,
  public.marketing_media_assets,
  public.marketing_post_comments,
  public.marketing_approval_links,
  public.marketing_delivery_attempts,
  public.marketing_metric_snapshots,
  public.marketing_reports,
  public.marketing_report_schedules,
  public.marketing_social_interactions,
  public.marketing_saved_replies,
  public.marketing_operation_costs
to service_role;

do $$
declare
  t text;
begin
  foreach t in array array[
    'marketing_posts',
    'marketing_versions',
    'marketing_deliveries',
    'marketing_brands',
    'marketing_destination_grants',
    'marketing_campaigns',
    'marketing_calendar_events',
    'marketing_media_assets',
    'marketing_post_comments',
    'marketing_approval_links',
    'marketing_delivery_attempts',
    'marketing_metric_snapshots',
    'marketing_reports',
    'marketing_report_schedules',
    'marketing_social_interactions',
    'marketing_saved_replies',
    'marketing_operation_costs'
  ]
  loop
    execute format('drop policy if exists tenant_isolation_%I_all on public.%I', t, t);
    execute format(
      'create policy tenant_isolation_%I_all on public.%I for select to authenticated using (organization_id in (select public.fn_user_org_ids()) and public.fn_role_at_least(organization_id, ''manager'') and organization_id in (select o.id from public.organizations o where o.status = ''active''))',
      t,
      t
    );
  end loop;
end $$;

-- ============================================================================
-- 12. COMANDOS ATÔMICOS DE WORKFLOW E CLAIM DE FILA COM RECONCILIAÇÃO
-- ============================================================================
-- A pessoa responsável pela autorização do envio é distinta do autor do
-- rascunho e de quem aprovou a versão. Não atribua uma identidade ao legado.
alter table public.marketing_deliveries
  add column if not exists scheduled_by uuid references auth.users(id) on delete set null;

create or replace function public.fn_marketing_command(
  p_org uuid,
  p_actor uuid,
  p_id uuid,
  p_command text,
  p_revision integer,
  p_payload jsonb default '{}'::jsonb
) returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  p public.marketing_posts;
  src public.marketing_posts;
  t jsonb;
  v_sched timestamptz;
  v_tz text;
  v_local text;
  v_identity text;
  v_logical_key text;
  v_seen_identities text[] := '{}';
begin
  if not exists (select 1 from public.organizations where id = p_org and status = 'active') then
    raise exception 'Empresa indisponível para operações de Marketing.';
  end if;

  if p_command in ('schedule', 'reschedule', 'retry') and not exists (
    select 1 from public.user_organizations u
     where u.organization_id = p_org and u.user_id = p_actor
       and u.revoked_at is null and u.role in ('manager', 'admin')
  ) then
    raise exception 'É necessário um gestor ativo da empresa para autorizar o envio.' using errcode = '42501';
  end if;

  if p_command = 'create' then
    insert into public.marketing_posts (
      id,
      organization_id,
      entry_kind,
      brand_id,
      campaign_id,
      assignee_user_id,
      due_at,
      title,
      content,
      media_items,
      targets,
      target_overrides,
      crosspost_policy,
      tags,
      approval_required,
      scheduled_timezone,
      scheduled_local_at,
      created_by
    )
    values (
      coalesce(p_id, gen_random_uuid()),
      p_org,
      coalesce(nullif(p_payload->>'entry_kind', ''), 'post'),
      nullif(p_payload->>'brand_id', '')::uuid,
      nullif(p_payload->>'campaign_id', '')::uuid,
      nullif(p_payload->>'assignee_user_id', '')::uuid,
      nullif(p_payload->>'due_at', '')::timestamptz,
      coalesce(p_payload->>'title', 'Novo rascunho'),
      coalesce(p_payload->>'content', ''),
      coalesce(p_payload->'media_items', '[]'::jsonb),
      coalesce(p_payload->'targets', '[]'::jsonb),
      coalesce(p_payload->'target_overrides', '{}'::jsonb),
      coalesce(nullif(p_payload->>'crosspost_policy', ''), 'explicit_only'),
      coalesce(array(select jsonb_array_elements_text(coalesce(p_payload->'tags', '[]'::jsonb))), '{}'),
      coalesce((p_payload->>'approval_required')::boolean, true),
      coalesce(nullif(p_payload->>'scheduled_timezone', ''), 'America/Sao_Paulo'),
      nullif(p_payload->>'scheduled_local_at', ''),
      p_actor
    )
    returning * into p;

  elsif p_command = 'duplicate' then
    select * into src
      from public.marketing_posts
     where id = (p_payload->>'source_post_id')::uuid
       and organization_id = p_org;
    if not found then
      raise exception 'Postagem de origem não encontrada nesta empresa.';
    end if;

    insert into public.marketing_posts (
      id,
      organization_id,
      entry_kind,
      brand_id,
      campaign_id,
      assignee_user_id,
      title,
      content,
      media_items,
      targets,
      target_overrides,
      crosspost_policy,
      tags,
      approval_required,
      scheduled_timezone,
      cloned_from_post_id,
      status,
      revision,
      created_by
    )
    values (
      coalesce(p_id, gen_random_uuid()),
      p_org,
      src.entry_kind,
      src.brand_id,
      src.campaign_id,
      coalesce(p_actor, src.assignee_user_id),
      coalesce(nullif(p_payload->>'title', ''), src.title || ' (cópia)'),
      src.content,
      src.media_items,
      src.targets,
      src.target_overrides,
      src.crosspost_policy,
      src.tags,
      src.approval_required,
      src.scheduled_timezone,
      src.id,
      'draft',
      1,
      p_actor
    )
    returning * into p;

  else
    select * into p
      from public.marketing_posts
     where id = p_id
       and organization_id = p_org
       for update;

    if not found then
      raise exception 'Postagem não encontrada.';
    end if;

    if p.revision <> p_revision then
      raise exception 'O conteúdo mudou em outra sessão (revisão atual: %). Atualize antes de continuar.', p.revision;
    end if;

    if p_command = 'save' then
      if p.status not in ('draft', 'review', 'changes_requested', 'approved', 'cancelled') then
        raise exception 'Cancele o agendamento antes de editar o conteúdo.';
      end if;

      -- Revoga links externos de aprovação da revisão anterior para impedir aprovar conteúdo superado
      update public.marketing_approval_links
         set revoked_at = coalesce(revoked_at, now())
       where organization_id = p_org
         and post_id = p_id
         and revision = p.revision
         and decided_at is null;

      update public.marketing_posts
         set entry_kind = coalesce(nullif(p_payload->>'entry_kind', ''), entry_kind),
             brand_id = case when p_payload ? 'brand_id' then nullif(p_payload->>'brand_id', '')::uuid else brand_id end,
             campaign_id = case when p_payload ? 'campaign_id' then nullif(p_payload->>'campaign_id', '')::uuid else campaign_id end,
             assignee_user_id = case when p_payload ? 'assignee_user_id' then nullif(p_payload->>'assignee_user_id', '')::uuid else assignee_user_id end,
             due_at = case when p_payload ? 'due_at' then nullif(p_payload->>'due_at', '')::timestamptz else due_at end,
             title = coalesce(p_payload->>'title', title),
             content = coalesce(p_payload->>'content', content),
             media_items = coalesce(p_payload->'media_items', media_items),
             targets = coalesce(p_payload->'targets', targets),
             target_overrides = coalesce(p_payload->'target_overrides', target_overrides),
             crosspost_policy = coalesce(nullif(p_payload->>'crosspost_policy', ''), crosspost_policy),
             tags = case
               when p_payload ? 'tags' then coalesce(array(select jsonb_array_elements_text(coalesce(p_payload->'tags', '[]'::jsonb))), '{}')
               else tags
             end,
             approval_required = coalesce((p_payload->>'approval_required')::boolean, approval_required),
             scheduled_timezone = coalesce(nullif(p_payload->>'scheduled_timezone', ''), scheduled_timezone),
             scheduled_local_at = case when p_payload ? 'scheduled_local_at' then nullif(p_payload->>'scheduled_local_at', '') else scheduled_local_at end,
             revision = revision + 1,
             approved_revision = null,
             approved_by = null,
             approved_at = null,
             rejection_reason = null,
             status = 'draft',
             scheduled_for = null,
             updated_at = now()
       where id = p_id
         and organization_id = p_org
      returning * into p;

    elsif p_command = 'review' then
      if p.status not in ('draft', 'changes_requested') then
        raise exception 'Somente rascunhos ou peças com ajustes solicitados podem ir para revisão.';
      end if;
      update public.marketing_posts
         set status = 'review',
             rejection_reason = null,
             updated_at = now()
       where id = p_id
         and organization_id = p_org
      returning * into p;

    elsif p_command = 'request_changes' then
      if p.status not in ('review', 'approved') then
        raise exception 'Esta postagem não está em etapa de revisão.';
      end if;
      update public.marketing_posts
         set status = 'changes_requested',
             approved_revision = null,
             approved_by = null,
             approved_at = null,
             rejection_reason = coalesce(nullif(p_payload->>'note', ''), 'Ajustes solicitados na revisão.'),
             updated_at = now()
       where id = p_id
         and organization_id = p_org
      returning * into p;

      insert into public.marketing_post_comments (
        organization_id, post_id, revision, kind, author_user_id, external_author_name, body
      ) values (
        p_org,
        p.id,
        p.revision,
        case when coalesce((p_payload->>'external')::boolean, false) then 'external_request_changes' else 'request_changes' end,
        p_actor,
        nullif(p_payload->>'external_author_name', ''),
        coalesce(nullif(p_payload->>'note', ''), 'Ajustes solicitados na revisão.')
      );

    elsif p_command = 'approve' then
      if p.status not in ('draft', 'review', 'changes_requested') then
        raise exception 'Versão não disponível para aprovação.';
      end if;
      if p.entry_kind = 'post' and jsonb_array_length(p.targets) = 0 then
        raise exception 'Escolha ao menos um destino social antes de aprovar.';
      end if;
      update public.marketing_posts
         set status = 'approved',
             approved_revision = revision,
             approved_by = p_actor,
             approved_at = now(),
             rejection_reason = null,
             updated_at = now()
       where id = p_id
         and organization_id = p_org
      returning * into p;

      insert into public.marketing_post_comments (
        organization_id, post_id, revision, kind, author_user_id, external_author_name, body
      ) values (
        p_org,
        p.id,
        p.revision,
        case when coalesce((p_payload->>'external')::boolean, false) then 'external_approve' else 'approve' end,
        p_actor,
        nullif(p_payload->>'external_author_name', ''),
        coalesce(nullif(p_payload->>'note', ''), 'Versão ' || p.revision || ' aprovada.')
      );

    elsif p_command = 'schedule' then
      if p.entry_kind <> 'post' then
        raise exception 'Converta esta ideia ou demanda em postagem antes de agendar publicação.';
      end if;
      if p.status <> 'approved' or p.approved_revision is distinct from p.revision then
        raise exception 'Aprove a versão atual antes de programar ou publicar.';
      end if;
      if jsonb_array_length(p.targets) = 0 then
        raise exception 'Escolha ao menos um destino social.';
      end if;

      v_sched := coalesce(nullif(p_payload->>'scheduled_for', '')::timestamptz, now());
      v_tz := coalesce(nullif(p_payload->>'scheduled_timezone', ''), p.scheduled_timezone, 'America/Sao_Paulo');
      v_local := coalesce(nullif(p_payload->>'scheduled_local_at', ''), p.scheduled_local_at);

      for t in select value from jsonb_array_elements(p.targets) loop
        v_identity := nullif(t->>'canonical_identity_key', '');
        if v_identity is not null then
          if v_identity = any(v_seen_identities) then
            raise exception 'A mesma conta social (%) foi selecionada mais de uma vez neste envio.', v_identity;
          end if;
          v_seen_identities := array_append(v_seen_identities, v_identity);
        end if;
      end loop;

      update public.marketing_posts
         set status = 'scheduled',
             scheduled_for = v_sched,
             scheduled_timezone = v_tz,
             scheduled_local_at = v_local,
             updated_at = now()
       where id = p_id
         and organization_id = p_org
      returning * into p;

      -- Cancela eventuais linhas canceladas anteriores da mesma revisão apenas se necessário e insere fila limpa
      for t in select value from jsonb_array_elements(p.targets) loop
        v_identity := nullif(t->>'canonical_identity_key', '');
        v_logical_key := p.id::text || ':rev' || p.revision::text || ':' || coalesce(v_identity, (t->>'connection_id') || ':' || (t->>'destination_id'));

        insert into public.marketing_deliveries (
          organization_id,
          post_id,
          revision,
          connection_id,
          destination_id,
          platform,
          provider,
          canonical_identity_key,
          logical_dispatch_key,
          scheduled_by,
          scheduled_for,
          next_attempt_at,
          status
        )
        values (
          p_org,
          p_id,
          p.revision,
          (t->>'connection_id')::uuid,
          t->>'destination_id',
          t->>'platform',
          t->>'provider',
          v_identity,
          v_logical_key,
          p_actor,
          v_sched,
          v_sched,
          'queued'
        )
        on conflict (post_id, revision, connection_id, destination_id)
        do update set
          status = case when public.marketing_deliveries.status = 'cancelled' then 'queued' else public.marketing_deliveries.status end,
          scheduled_by = case when public.marketing_deliveries.status in ('cancelled','queued')
                              then excluded.scheduled_by else public.marketing_deliveries.scheduled_by end,
          scheduled_for = excluded.scheduled_for,
          next_attempt_at = case when public.marketing_deliveries.status in ('cancelled', 'queued') then excluded.next_attempt_at else public.marketing_deliveries.next_attempt_at end,
          canonical_identity_key = excluded.canonical_identity_key,
          logical_dispatch_key = excluded.logical_dispatch_key,
          error = null,
          error_code = null,
          updated_at = now();
      end loop;

    elsif p_command = 'reschedule' then
      if p.status <> 'scheduled' then
        raise exception 'Somente postagens agendadas ainda não iniciadas podem ser reagendadas.';
      end if;
      if exists (
        select 1 from public.marketing_deliveries
         where organization_id = p_org
           and post_id = p_id
           and revision = p.revision
           and status not in ('queued', 'cancelled')
      ) then
        raise exception 'O envio já foi iniciado em pelo menos um destino e não pode ser reagendado.';
      end if;

      v_sched := (p_payload->>'scheduled_for')::timestamptz;
      v_tz := coalesce(nullif(p_payload->>'scheduled_timezone', ''), p.scheduled_timezone);
      v_local := coalesce(nullif(p_payload->>'scheduled_local_at', ''), p.scheduled_local_at);

      update public.marketing_deliveries
         set scheduled_by = p_actor,
             scheduled_for = v_sched,
             next_attempt_at = v_sched,
             updated_at = now()
       where organization_id = p_org
         and post_id = p_id
         and revision = p.revision
         and status = 'queued';

      update public.marketing_posts
         set scheduled_for = v_sched,
             scheduled_timezone = v_tz,
             scheduled_local_at = v_local,
             updated_at = now()
       where id = p_id
         and organization_id = p_org
      returning * into p;

    elsif p_command = 'cancel' then
      if p.status <> 'scheduled' or exists (
        select 1 from public.marketing_deliveries
         where organization_id = p_org
           and post_id = p_id
           and revision = p.revision
           and status <> 'queued'
      ) then
        raise exception 'Envio iniciado: não é possível cancelar com segurança.';
      end if;

      update public.marketing_deliveries
         set status = 'cancelled',
             updated_at = now()
       where organization_id = p_org
         and post_id = p_id
         and revision = p.revision
         and status = 'queued';

      update public.marketing_posts
         set status = 'cancelled',
             updated_at = now()
       where id = p_id
         and organization_id = p_org
      returning * into p;

    elsif p_command = 'retry' then
      if p.status not in ('failed', 'partial', 'unknown') then
        raise exception 'Reenvio ou reconciliação disponível somente para falhas ou estados incertos.';
      end if;

      -- Se já houve submissão/remote_id ou estado ambíguo, força reconciliação antes de qualquer reenvio!
      update public.marketing_deliveries
         set scheduled_by = p_actor,
             status = case
               when remote_id is not null or submitted_at is not null or status in ('unknown','awaiting_reconciliation') then 'awaiting_reconciliation'
               else 'queued'
             end,
             error = null,
             error_code = null,
             next_attempt_at = now(),
             updated_at = now()
       where organization_id = p_org
         and post_id = p_id
         and revision = p.revision
         and status in ('failed', 'unknown', 'awaiting_reconciliation');

      if not found then
        raise exception 'Nenhuma entrega pendente de recuperação ou reenvio.';
      end if;

      update public.marketing_posts
         set status = 'scheduled',
             updated_at = now()
       where id = p_id
         and organization_id = p_org
      returning * into p;

    else
      raise exception 'Comando inválido: %', p_command;
    end if;
  end if;

  if p_command in ('create', 'save', 'duplicate') then
    insert into public.marketing_versions (
      organization_id, post_id, revision, payload, created_by
    )
    values (
      p_org,
      p.id,
      p.revision,
      jsonb_build_object(
        'entry_kind', p.entry_kind,
        'brand_id', p.brand_id,
        'campaign_id', p.campaign_id,
        'title', p.title,
        'content', p.content,
        'media_items', p.media_items,
        'targets', p.targets,
        'target_overrides', p.target_overrides,
        'crosspost_policy', p.crosspost_policy,
        'tags', p.tags,
        'scheduled_timezone', p.scheduled_timezone,
        'scheduled_local_at', p.scheduled_local_at
      ),
      p_actor
    );
  end if;

  return to_jsonb(p);
end $$;

revoke all on function public.fn_marketing_command(uuid, uuid, uuid, text, integer, jsonb) from public, anon, authenticated;
grant execute on function public.fn_marketing_command(uuid, uuid, uuid, text, integer, jsonb) to service_role;

create or replace function public.fn_marketing_claim(p_limit integer default 5)
returns setof jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  d public.marketing_deliveries;
  v_prev_status text;
begin
  for d in
    select md.*
      from public.marketing_deliveries md
      join public.marketing_posts mp
        on mp.id = md.post_id
       and mp.organization_id = md.organization_id
      join public.organizations o
        on o.id = md.organization_id
     where o.status = 'active'
       and md.status in ('queued', 'submitted', 'awaiting_reconciliation')
       and md.next_attempt_at <= now()
       and mp.status in ('scheduled','processing','partial','unknown')
       and mp.approved_revision = md.revision
       and mp.revision = md.revision
     order by md.next_attempt_at asc
     for update of md skip locked
     limit least(greatest(p_limit, 1), 15)
  loop
    v_prev_status := d.status;

    update public.marketing_deliveries
       set status = 'sending',
           started_at = now(),
           last_checked_at = case when v_prev_status in ('submitted', 'awaiting_reconciliation') then now() else last_checked_at end,
           attempt_count = case when v_prev_status = 'queued' then attempt_count + 1 else attempt_count end,
           poll_count = case when v_prev_status in ('submitted', 'awaiting_reconciliation') then poll_count + 1 else poll_count end,
           updated_at = now()
     where id = d.id
       and organization_id = d.organization_id
    returning * into d;

    update public.marketing_posts
       set status = 'processing',
           updated_at = now()
     where id = d.post_id
       and organization_id = d.organization_id
       and status in ('scheduled', 'approved', 'partial', 'unknown');

    return next to_jsonb(d) || jsonb_build_object('claimed_from_status', v_prev_status);
  end loop;
end $$;

revoke all on function public.fn_marketing_claim(integer) from public, anon, authenticated;
grant execute on function public.fn_marketing_claim(integer) to service_role;

-- Origem 20261112164733_marketing_report_delivery.sql
-- Calcule os componentes antigos somente se a coluna não existia.
-- Reaplicar o UPDATE histórico sem esta condição mudaria o calendário escolhido.
do $calendario_legado$
declare
  tem_semana boolean;
  tem_mes boolean;
begin
  select count(*) filter (where attname='day_of_week')>0,
         count(*) filter (where attname='day_of_month')>0
    into tem_semana, tem_mes
    from pg_attribute
   where attrelid='public.marketing_report_schedules'::regclass and attnum>0 and not attisdropped;

  -- Calendar recurrence and durable claim for scheduled reports. Existing tenant RLS remains in force.
  alter table public.marketing_report_schedules
    add column if not exists day_of_week integer not null default 1 check (day_of_week between 0 and 6),
    add column if not exists day_of_month integer not null default 1 check (day_of_month between 1 and 28),
    add column if not exists processing_started_at timestamptz,
    add column if not exists last_error text,
    add column if not exists last_report_id uuid,
    add column if not exists last_email_receipt jsonb;
  comment on column public.marketing_report_schedules.processing_started_at is
    'Durable compare-and-set claim. Interrupted processing requires operator review before enabling again; never blindly resend email.';

  if not tem_semana or not tem_mes then
    update public.marketing_report_schedules
       set day_of_week = case when tem_semana then day_of_week
                              else extract(dow from next_run_at at time zone timezone)::integer end,
           day_of_month = case when tem_mes then day_of_month
                               else least(28,extract(day from next_run_at at time zone timezone)::integer) end
     where next_run_at is not null and processing_started_at is null
       and timezone in (select name from pg_timezone_names);
  end if;
end
$calendario_legado$;

-- Origem 20261112164738_marketing_social_reply_receipts.sql
-- Reply context is populated exclusively by verified provider webhooks.
alter table public.marketing_social_interactions
  add column if not exists reply_context jsonb not null default '{}'::jsonb,
  add column if not exists reply_receipt jsonb,
  add column if not exists reply_dispatch_key text,
  add column if not exists reply_dispatch_status text check (reply_dispatch_status in ('sending','sent','unknown','failed'));

-- Origem 20261113020000_marketing_metrics_sync_diagnostics.sql
alter table public.marketing_deliveries
  add column if not exists metrics_sync_attempted_at timestamptz,
  add column if not exists metrics_sync_error text;
alter table public.marketing_destination_grants
  add column if not exists metrics_sync_attempted_at timestamptz,
  add column if not exists metrics_sync_error text;
comment on column public.marketing_deliveries.metrics_sync_error is
  'Safe diagnostic code only. Never store provider response bodies or credentials.';
comment on column public.marketing_destination_grants.metrics_sync_error is
  'Safe diagnostic code only. Never store provider response bodies or credentials.';

-- Origem 20261113030000_marketing_drive_sources.sql
create table if not exists public.marketing_drive_sources (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  connection_id uuid not null references public.marketing_provider_connections(id) on delete cascade,
  remote_connection_id text not null,
  folder_id text not null,
  folder_name text not null,
  revision uuid not null default gen_random_uuid(),
  scan_id uuid,
  lease_id uuid,
  lease_until timestamptz,
  next_sync_at timestamptz not null default now(),
  last_completed_at timestamptz,
  last_error text
);

create table if not exists public.marketing_drive_scan_folders (
  organization_id uuid not null references public.marketing_drive_sources(organization_id) on delete cascade,
  scan_id uuid not null,
  folder_id text not null,
  next_page_token text,
  done boolean not null default false,
  primary key (organization_id, scan_id, folder_id)
);

alter table public.marketing_media_assets
  add column if not exists drive_file_id text,
  add column if not exists drive_source_revision uuid,
  add column if not exists drive_scan_id uuid,
  add column if not exists drive_version text,
  add column if not exists drive_modified_at timestamptz,
  add column if not exists drive_review_status text,
  add column if not exists drive_review_note text,
  add column if not exists drive_reviewed_at timestamptz,
  add column if not exists drive_reviewed_by uuid references auth.users(id) on delete set null;

alter table public.marketing_media_assets drop constraint if exists marketing_media_assets_source_kind_check;
alter table public.marketing_media_assets add constraint marketing_media_assets_source_kind_check
  check (source_kind in ('upload','estudio_export','external_https','derived_variant','google_drive'));
alter table public.marketing_media_assets drop constraint if exists marketing_media_assets_drive_fields_check;
alter table public.marketing_media_assets add constraint marketing_media_assets_drive_fields_check
  check (
    case when source_kind = 'google_drive' then
      drive_file_id is not null and drive_source_revision is not null and drive_version is not null
      and drive_review_status is not null and drive_review_status in ('pending','approved','rejected')
      and storage_path is null and external_url is null and media_type = 'video'
    else drive_file_id is null end
  );

create unique index if not exists marketing_media_assets_drive_id_uniq
  on public.marketing_media_assets(organization_id, drive_file_id);
create index if not exists marketing_media_assets_drive_list_idx
  on public.marketing_media_assets(organization_id, drive_source_revision, id)
  where source_kind = 'google_drive' and archived_at is null;

alter table public.marketing_drive_sources enable row level security;
alter table public.marketing_drive_scan_folders enable row level security;
revoke all on public.marketing_drive_sources, public.marketing_drive_scan_folders from public, anon, authenticated;
grant all on public.marketing_drive_sources, public.marketing_drive_scan_folders to service_role;

-- Apply a complete provider page atomically while holding the claimed source lease.
create or replace function public.fn_marketing_drive_apply_page(
  p_org uuid, p_revision uuid, p_scan uuid, p_lease uuid, p_folder text,
  p_page_token text, p_children text[], p_files jsonb
) returns boolean
language plpgsql
set search_path = ''
as $$
begin
  perform 1 from public.marketing_drive_sources
  where organization_id = p_org and revision = p_revision and scan_id = p_scan
    and lease_id = p_lease and lease_until > now()
  for update;
  if not found or not public.fn_org_operante(p_org) then return null; end if;

  update public.marketing_drive_scan_folders
  set next_page_token = p_page_token, done = p_page_token is null
  where organization_id = p_org and scan_id = p_scan and folder_id = p_folder and not done;
  if not found then return null; end if;

  insert into public.marketing_drive_scan_folders(organization_id, scan_id, folder_id)
  select p_org, p_scan, child from unnest(p_children) as child
  on conflict do nothing;

  insert into public.marketing_media_assets as asset (
    organization_id, source_kind, media_type, title, mime_type, size_bytes, storage_bucket,
    drive_file_id, drive_source_revision, drive_scan_id, drive_version, drive_modified_at, drive_review_status
  )
  select p_org, 'google_drive', 'video', f.title, f.mime_type, f.size_bytes, null,
    f.file_id, p_revision, p_scan, f.version, f.modified_at, 'pending'
  from jsonb_to_recordset(p_files) as f(file_id text, title text, mime_type text, size_bytes bigint, version text, modified_at timestamptz)
  on conflict (organization_id, drive_file_id) do update set
    title = excluded.title,
    mime_type = excluded.mime_type,
    size_bytes = excluded.size_bytes,
    drive_scan_id = p_scan,
    drive_source_revision = p_revision,
    drive_modified_at = excluded.drive_modified_at,
    drive_version = excluded.drive_version,
    archived_at = null,
    drive_review_status = case
      when asset.drive_version = excluded.drive_version and asset.drive_source_revision = p_revision
        and asset.archived_at is null then asset.drive_review_status else 'pending' end,
    drive_review_note = case
      when asset.drive_version = excluded.drive_version and asset.drive_source_revision = p_revision
        and asset.archived_at is null then asset.drive_review_note end,
    drive_reviewed_at = case
      when asset.drive_version = excluded.drive_version and asset.drive_source_revision = p_revision
        and asset.archived_at is null then asset.drive_reviewed_at end,
    drive_reviewed_by = case
      when asset.drive_version = excluded.drive_version and asset.drive_source_revision = p_revision
        and asset.archived_at is null then asset.drive_reviewed_by end,
    updated_at = now();

  if exists (select 1 from public.marketing_drive_scan_folders
    where organization_id = p_org and scan_id = p_scan and not done) then
    return true;
  end if;
  update public.marketing_media_assets
  set archived_at = now(), updated_at = now()
  where organization_id = p_org and source_kind = 'google_drive' and archived_at is null
    and drive_scan_id is distinct from p_scan;
  delete from public.marketing_drive_scan_folders
  where organization_id = p_org and scan_id = p_scan;
  update public.marketing_drive_sources
  set scan_id = null, lease_id = null, lease_until = null, last_error = null,
    last_completed_at = now(), next_sync_at = now() + interval '15 minutes'
  where organization_id = p_org;
  return false;
end;
$$;

revoke all on function public.fn_marketing_drive_apply_page(uuid,uuid,uuid,uuid,text,text,text[],jsonb) from public, anon, authenticated;
grant execute on function public.fn_marketing_drive_apply_page(uuid,uuid,uuid,uuid,text,text,text[],jsonb) to service_role;

  perform set_config('lock_timeout',tempo_anterior,true);
end
$marketing_legado$;

notify pgrst, 'reload schema';
