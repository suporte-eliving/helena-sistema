-- manifest: Memória contínua multicamada e sessões multi-turno do Maestro (maestro_sessions, maestro_operator_memories e session_id em maestro_missions) com RLS estrita por organization_id.

create table if not exists public.maestro_sessions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  origin_channel text not null default 'web' check (origin_channel in ('web', 'whatsapp', 'api')),
  title text not null default 'Conversa contínua com o Maestro',
  rolling_summary text not null default '',
  working_context jsonb not null default '{}'::jsonb,
  status text not null default 'active' check (status in ('active', 'archived')),
  turn_count integer not null default 0,
  last_mission_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_maestro_sessions_org_user_last
  on public.maestro_sessions (organization_id, user_id, origin_channel, last_mission_at desc);

create index if not exists idx_maestro_sessions_org_status
  on public.maestro_sessions (organization_id, status, last_mission_at desc);

alter table public.maestro_missions
  add column if not exists session_id uuid references public.maestro_sessions(id) on delete set null;

create index if not exists idx_maestro_missions_session_created
  on public.maestro_missions (session_id, created_at asc)
  where session_id is not null;

create table if not exists public.maestro_operator_memories (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  category text not null default 'preferencia' check (
    category in ('preferencia', 'rotina', 'apelido_atalho', 'contexto_pessoal')
  ),
  title text not null,
  content text not null,
  source_mission_id uuid references public.maestro_missions(id) on delete set null,
  status text not null default 'active' check (status in ('active', 'archived')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_maestro_operator_memories_user
  on public.maestro_operator_memories (organization_id, user_id, status, updated_at desc);

alter table public.maestro_sessions enable row level security;
alter table public.maestro_operator_memories enable row level security;

revoke all on public.maestro_sessions from anon;
revoke all on public.maestro_operator_memories from anon;

grant select, insert, update, delete on public.maestro_sessions to authenticated, service_role;
grant select, insert, update, delete on public.maestro_operator_memories to authenticated, service_role;

drop policy if exists "maestro_sessions_select" on public.maestro_sessions;
create policy "maestro_sessions_select" on public.maestro_sessions
  for select to authenticated
  using (
    (select public.fn_is_platform_admin())
    or (
      organization_id in (select public.fn_user_org_ids())
      and (
        user_id = auth.uid()
        or public.fn_role_at_least(organization_id, 'manager')
      )
    )
  );

drop policy if exists "maestro_sessions_insert" on public.maestro_sessions;
create policy "maestro_sessions_insert" on public.maestro_sessions
  for insert to authenticated
  with check (
    organization_id in (select public.fn_user_org_ids())
    and user_id = auth.uid()
    and public.fn_role_at_least(organization_id, 'agent')
  );

drop policy if exists "maestro_sessions_update" on public.maestro_sessions;
create policy "maestro_sessions_update" on public.maestro_sessions
  for update to authenticated
  using (
    organization_id in (select public.fn_user_org_ids())
    and (
      user_id = auth.uid()
      or public.fn_role_at_least(organization_id, 'manager')
    )
  )
  with check (
    organization_id in (select public.fn_user_org_ids())
  );

drop policy if exists "maestro_sessions_delete" on public.maestro_sessions;
create policy "maestro_sessions_delete" on public.maestro_sessions
  for delete to authenticated
  using (
    organization_id in (select public.fn_user_org_ids())
    and (
      user_id = auth.uid()
      or public.fn_role_at_least(organization_id, 'manager')
    )
  );

drop policy if exists "maestro_operator_memories_select" on public.maestro_operator_memories;
create policy "maestro_operator_memories_select" on public.maestro_operator_memories
  for select to authenticated
  using (
    (select public.fn_is_platform_admin())
    or (
      organization_id in (select public.fn_user_org_ids())
      and user_id = auth.uid()
    )
  );

drop policy if exists "maestro_operator_memories_insert" on public.maestro_operator_memories;
create policy "maestro_operator_memories_insert" on public.maestro_operator_memories
  for insert to authenticated
  with check (
    organization_id in (select public.fn_user_org_ids())
    and user_id = auth.uid()
    and public.fn_role_at_least(organization_id, 'agent')
  );

drop policy if exists "maestro_operator_memories_update" on public.maestro_operator_memories;
create policy "maestro_operator_memories_update" on public.maestro_operator_memories
  for update to authenticated
  using (
    organization_id in (select public.fn_user_org_ids())
    and user_id = auth.uid()
  )
  with check (
    organization_id in (select public.fn_user_org_ids())
    and user_id = auth.uid()
  );

drop policy if exists "maestro_operator_memories_delete" on public.maestro_operator_memories;
create policy "maestro_operator_memories_delete" on public.maestro_operator_memories
  for delete to authenticated
  using (
    organization_id in (select public.fn_user_org_ids())
    and user_id = auth.uid()
  );

notify pgrst, 'reload schema';

