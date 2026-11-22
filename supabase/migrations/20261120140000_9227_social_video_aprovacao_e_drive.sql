-- manifest: Fila de aprovacao de videos do Google Drive com grade automatica (1..10/dia por personagem) e publicacao automatica no Instagram e TikTok (social_drive_sources, social_video_queue, social_publish_jobs) com RLS estrita por organization_id.

create table if not exists public.social_drive_sources (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null unique references public.organizations(id) on delete cascade,
  connected_by_user_id uuid references auth.users(id) on delete set null,
  account_email text,
  oauth_access_token_encrypted text,
  oauth_refresh_token_encrypted text,
  token_expires_at timestamptz,
  scopes text[] not null default '{}'::text[],
  root_folder_id text,
  root_folder_name text,
  status text not null default 'disconnected' check (
    status in ('disconnected', 'connected', 'token_expired', 'error')
  ),
  daily_limit integer not null default 4 check (daily_limit between 1 and 10),
  timezone text not null default 'America/Sao_Paulo',
  publish_slots text[] not null default array[
    '09:00', '11:30', '14:00', '16:30', '18:30',
    '20:00', '21:00', '08:00', '13:00', '19:30'
  ],
  interleave_characters boolean not null default true,
  default_targets jsonb not null default '[]'::jsonb,
  character_targets jsonb not null default '{}'::jsonb,
  default_tiktok_options jsonb not null default '{"privacyLevel":"PUBLIC_TO_EVERYONE","allowComment":true,"allowDuet":true,"allowStitch":true,"videoMadeWithAi":false}'::jsonb,
  last_sync_at timestamptz,
  last_sync_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_social_drive_sources_status
  on public.social_drive_sources (status, updated_at desc);

create table if not exists public.social_video_queue (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  source_id uuid references public.social_drive_sources(id) on delete set null,
  drive_file_id text not null,
  drive_file_name text not null,
  drive_md5 text,
  drive_web_view_link text,
  drive_thumbnail_link text,
  size_bytes bigint,
  drive_srt_file_id text,
  drive_caption_file_id text,
  character_name text not null default 'Geral',
  title text not null,
  caption_instagram text not null default '',
  caption_tiktok text not null default '',
  srt_content text,
  status text not null default 'pending_approval' check (
    status in (
      'pending_approval',
      'approved',
      'scheduled',
      'publishing',
      'published',
      'rejected',
      'failed'
    )
  ),
  publish_mode text not null default 'auto_grid' check (
    publish_mode in ('auto_grid', 'immediate', 'manual_schedule')
  ),
  target_accounts jsonb not null default '[]'::jsonb,
  tiktok_options jsonb not null default '{}'::jsonb,
  scheduled_for timestamptz,
  approved_by uuid references auth.users(id) on delete set null,
  approved_at timestamptz,
  rejected_reason text,
  published_at timestamptz,
  last_error text,
  retry_count integer not null default 0,
  next_retry_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, drive_file_id)
);

create index if not exists idx_social_video_queue_org_status_sched
  on public.social_video_queue (organization_id, status, scheduled_for asc);

create index if not exists idx_social_video_queue_org_char_status
  on public.social_video_queue (organization_id, character_name, status, created_at desc);

create index if not exists idx_social_video_queue_due
  on public.social_video_queue (status, scheduled_for asc)
  where status in ('approved', 'scheduled');

create table if not exists public.social_publish_jobs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  video_id uuid not null references public.social_video_queue(id) on delete cascade,
  platform text not null,
  account_id text not null,
  account_label text,
  content_type text not null default 'reel',
  status text not null default 'queued' check (
    status in ('queued', 'submitting', 'submitted', 'published', 'failed')
  ),
  external_post_id text,
  permalink text,
  error_message text,
  attempts integer not null default 0,
  submitted_at timestamptz,
  published_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, video_id, platform, account_id, content_type)
);

create index if not exists idx_social_publish_jobs_video
  on public.social_publish_jobs (organization_id, video_id);

create index if not exists idx_social_publish_jobs_submitted
  on public.social_publish_jobs (status, updated_at asc)
  where status = 'submitted';

alter table public.social_drive_sources enable row level security;
alter table public.social_video_queue enable row level security;
alter table public.social_publish_jobs enable row level security;

revoke all on public.social_drive_sources from anon;
revoke all on public.social_video_queue from anon;
revoke all on public.social_publish_jobs from anon;

grant select, insert, update, delete on public.social_drive_sources to authenticated, service_role;
grant select, insert, update, delete on public.social_video_queue to authenticated, service_role;
grant select, insert, update, delete on public.social_publish_jobs to authenticated, service_role;

drop policy if exists "tenant_isolation_social_drive_sources_all" on public.social_drive_sources;
create policy "tenant_isolation_social_drive_sources_all" on public.social_drive_sources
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

drop policy if exists "tenant_isolation_social_video_queue_all" on public.social_video_queue;
create policy "tenant_isolation_social_video_queue_all" on public.social_video_queue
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

drop policy if exists "tenant_isolation_social_publish_jobs_all" on public.social_publish_jobs;
create policy "tenant_isolation_social_publish_jobs_all" on public.social_publish_jobs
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

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('social-media', 'social-media', false, 157286400, array['video/*', 'image/*'])
on conflict (id) do update
  set file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

notify pgrst, 'reload schema';
