-- manifest: Maestro Orquestrador Autônomo, Esquadrão de Especialistas e Inspetor: tabelas maestro_missions e maestro_mission_steps com RLS estrita por organization_id, fila durável com lease, snapshots de desfazer (undo) e confirmações de risco crítico.

create table if not exists public.maestro_missions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  requested_by_user_id uuid not null references auth.users(id) on delete cascade,
  requested_by_role text not null,
  origin_channel text not null default 'web' check (origin_channel in ('web', 'whatsapp', 'api')),
  input_mode text not null default 'text' check (input_mode in ('text', 'audio')),
  raw_text text not null,
  audio_storage_path text,
  reply_with_voice boolean not null default false,
  active_context jsonb not null default '{}'::jsonb,
  resolved_entities jsonb not null default '{}'::jsonb,
  dag_plan jsonb not null default '[]'::jsonb,
  status text not null default 'queued' check (
    status in (
      'queued',
      'planning',
      'running',
      'awaiting_confirmation',
      'reviewing',
      'completed',
      'partial',
      'failed',
      'cancelled',
      'undone'
    )
  ),
  inspector_verdict jsonb not null default '{}'::jsonb,
  final_summary text,
  final_voice_path text,
  cost_cents integer not null default 0,
  tokens_in integer not null default 0,
  tokens_out integer not null default 0,
  attempts integer not null default 0,
  locked_by text,
  locked_at timestamptz,
  error_message text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz
);

create index if not exists idx_maestro_missions_org_created
  on public.maestro_missions (organization_id, created_at desc);

create index if not exists idx_maestro_missions_queue
  on public.maestro_missions (status, created_at asc)
  where status in ('queued', 'running', 'awaiting_confirmation');

create index if not exists idx_maestro_missions_user
  on public.maestro_missions (organization_id, requested_by_user_id, created_at desc);

create table if not exists public.maestro_mission_steps (
  id uuid primary key default gen_random_uuid(),
  mission_id uuid not null references public.maestro_missions(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  step_key text not null,
  wave_index integer not null default 0,
  specialist_key text not null,
  agent_id uuid references public.ai_agents(id) on delete set null,
  title text not null,
  instruction text not null,
  depends_on text[] not null default '{}'::text[],
  risk_level text not null default 'seguro' check (risk_level in ('seguro', 'atencao', 'critico')),
  status text not null default 'pending' check (
    status in (
      'pending',
      'running',
      'awaiting_confirmation',
      'completed',
      'failed',
      'skipped',
      'undone'
    )
  ),
  confirmation_code text,
  confirmation_preview text,
  confirmed_by_user_id uuid references auth.users(id) on delete set null,
  confirmed_at timestamptz,
  tool_calls jsonb not null default '[]'::jsonb,
  output_data jsonb not null default '{}'::jsonb,
  before_snapshot jsonb,
  undo_action jsonb,
  undo_status text not null default 'not_applicable' check (
    undo_status in ('not_applicable', 'available', 'undone', 'failed')
  ),
  undone_at timestamptz,
  summary text,
  error_message text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (mission_id, step_key)
);

create index if not exists idx_maestro_mission_steps_mission
  on public.maestro_mission_steps (mission_id, wave_index asc, created_at asc);

create index if not exists idx_maestro_mission_steps_org_confirm
  on public.maestro_mission_steps (organization_id, status)
  where status = 'awaiting_confirmation';

alter table public.maestro_missions enable row level security;
alter table public.maestro_mission_steps enable row level security;

revoke all on public.maestro_missions from anon;
revoke all on public.maestro_mission_steps from anon;

grant select, insert, update, delete on public.maestro_missions to authenticated, service_role;
grant select, insert, update, delete on public.maestro_mission_steps to authenticated, service_role;

drop policy if exists "maestro_missions_select" on public.maestro_missions;
create policy "maestro_missions_select" on public.maestro_missions
  for select to authenticated
  using (
    (select public.fn_is_platform_admin())
    or (
      organization_id in (select public.fn_user_org_ids())
      and (
        requested_by_user_id = auth.uid()
        or public.fn_role_at_least(organization_id, 'manager')
      )
    )
  );

drop policy if exists "maestro_missions_insert" on public.maestro_missions;
create policy "maestro_missions_insert" on public.maestro_missions
  for insert to authenticated
  with check (
    organization_id in (select public.fn_user_org_ids())
    and requested_by_user_id = auth.uid()
    and public.fn_role_at_least(organization_id, 'agent')
  );

drop policy if exists "maestro_missions_update" on public.maestro_missions;
create policy "maestro_missions_update" on public.maestro_missions
  for update to authenticated
  using (
    organization_id in (select public.fn_user_org_ids())
    and (
      requested_by_user_id = auth.uid()
      or public.fn_role_at_least(organization_id, 'manager')
    )
  )
  with check (
    organization_id in (select public.fn_user_org_ids())
  );

drop policy if exists "maestro_mission_steps_select" on public.maestro_mission_steps;
create policy "maestro_mission_steps_select" on public.maestro_mission_steps
  for select to authenticated
  using (
    (select public.fn_is_platform_admin())
    or exists (
      select 1
        from public.maestro_missions m
       where m.id = maestro_mission_steps.mission_id
         and m.organization_id = maestro_mission_steps.organization_id
         and m.organization_id in (select public.fn_user_org_ids())
         and (
           m.requested_by_user_id = auth.uid()
           or public.fn_role_at_least(m.organization_id, 'manager')
         )
    )
  );

drop policy if exists "maestro_mission_steps_insert" on public.maestro_mission_steps;
create policy "maestro_mission_steps_insert" on public.maestro_mission_steps
  for insert to authenticated
  with check (
    organization_id in (select public.fn_user_org_ids())
    and public.fn_role_at_least(organization_id, 'agent')
  );

drop policy if exists "maestro_mission_steps_update" on public.maestro_mission_steps;
create policy "maestro_mission_steps_update" on public.maestro_mission_steps
  for update to authenticated
  using (
    organization_id in (select public.fn_user_org_ids())
    and public.fn_role_at_least(organization_id, 'agent')
  )
  with check (
    organization_id in (select public.fn_user_org_ids())
  );
