-- manifest: Troca as 7 policies FOR ALL das tabelas sociais e de webhooks de pagamento (9227/9228) pelo par _read (fn_is_platform_admin()) e _write (fn_is_platform_admin_full()) para impedir escrita de platform admin support_readonly, garante idempotentemente a coluna content_type em social_publish_jobs, o bucket social-media em storage.buckets e reaplica as travas support_write_* nas tabelas novas (Gate: `tests/invariants/platform-admin-full-so-escreve.test.ts`).

-- 1. Idempotencia de coluna e bucket da camada social (paridade baseline/cadeia)
alter table public.social_publish_jobs
  add column if not exists content_type text not null default 'reel';

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'social-media',
  'social-media',
  false,
  157286400,
  array['video/mp4', 'video/quicktime', 'video/webm', 'image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do nothing;

-- 2. Substituicao das 7 policies FOR ALL (fn_is_platform_admin puro) por _read + _write (_full)

-- 2.1 social_drive_sources (piso de papel: agent)
drop policy if exists "tenant_isolation_social_drive_sources_all" on public.social_drive_sources;
drop policy if exists "tenant_isolation_social_drive_sources_read" on public.social_drive_sources;
create policy "tenant_isolation_social_drive_sources_read" on public.social_drive_sources
  for select to authenticated
  using (
    (select public.fn_is_platform_admin())
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
    )
  );
drop policy if exists "tenant_isolation_social_drive_sources_write" on public.social_drive_sources;
create policy "tenant_isolation_social_drive_sources_write" on public.social_drive_sources
  for all to authenticated
  using (
    (select public.fn_is_platform_admin_full())
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
    )
  )
  with check (
    (select public.fn_is_platform_admin_full())
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
    )
  );

-- 2.2 social_video_queue (piso de papel: agent)
drop policy if exists "tenant_isolation_social_video_queue_all" on public.social_video_queue;
drop policy if exists "tenant_isolation_social_video_queue_read" on public.social_video_queue;
create policy "tenant_isolation_social_video_queue_read" on public.social_video_queue
  for select to authenticated
  using (
    (select public.fn_is_platform_admin())
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
    )
  );
drop policy if exists "tenant_isolation_social_video_queue_write" on public.social_video_queue;
create policy "tenant_isolation_social_video_queue_write" on public.social_video_queue
  for all to authenticated
  using (
    (select public.fn_is_platform_admin_full())
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
    )
  )
  with check (
    (select public.fn_is_platform_admin_full())
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
    )
  );

-- 2.3 social_publish_jobs (piso de papel: agent)
drop policy if exists "tenant_isolation_social_publish_jobs_all" on public.social_publish_jobs;
drop policy if exists "tenant_isolation_social_publish_jobs_read" on public.social_publish_jobs;
create policy "tenant_isolation_social_publish_jobs_read" on public.social_publish_jobs
  for select to authenticated
  using (
    (select public.fn_is_platform_admin())
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
    )
  );
drop policy if exists "tenant_isolation_social_publish_jobs_write" on public.social_publish_jobs;
create policy "tenant_isolation_social_publish_jobs_write" on public.social_publish_jobs
  for all to authenticated
  using (
    (select public.fn_is_platform_admin_full())
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
    )
  )
  with check (
    (select public.fn_is_platform_admin_full())
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
    )
  );

-- 2.4 social_comment_rules (piso de papel: agent)
drop policy if exists "tenant_isolation_social_comment_rules_all" on public.social_comment_rules;
drop policy if exists "tenant_isolation_social_comment_rules_read" on public.social_comment_rules;
create policy "tenant_isolation_social_comment_rules_read" on public.social_comment_rules
  for select to authenticated
  using (
    (select public.fn_is_platform_admin())
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
    )
  );
drop policy if exists "tenant_isolation_social_comment_rules_write" on public.social_comment_rules;
create policy "tenant_isolation_social_comment_rules_write" on public.social_comment_rules
  for all to authenticated
  using (
    (select public.fn_is_platform_admin_full())
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
    )
  )
  with check (
    (select public.fn_is_platform_admin_full())
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
    )
  );

-- 2.5 social_comment_dispatches (piso de papel: agent)
drop policy if exists "tenant_isolation_social_comment_dispatches_all" on public.social_comment_dispatches;
drop policy if exists "tenant_isolation_social_comment_dispatches_read" on public.social_comment_dispatches;
create policy "tenant_isolation_social_comment_dispatches_read" on public.social_comment_dispatches
  for select to authenticated
  using (
    (select public.fn_is_platform_admin())
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
    )
  );
drop policy if exists "tenant_isolation_social_comment_dispatches_write" on public.social_comment_dispatches;
create policy "tenant_isolation_social_comment_dispatches_write" on public.social_comment_dispatches
  for all to authenticated
  using (
    (select public.fn_is_platform_admin_full())
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
    )
  )
  with check (
    (select public.fn_is_platform_admin_full())
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'agent')
    )
  );

-- 2.6 payment_webhook_endpoints (piso de papel: manager)
drop policy if exists "tenant_isolation_payment_webhook_endpoints_all" on public.payment_webhook_endpoints;
drop policy if exists "tenant_isolation_payment_webhook_endpoints_read" on public.payment_webhook_endpoints;
create policy "tenant_isolation_payment_webhook_endpoints_read" on public.payment_webhook_endpoints
  for select to authenticated
  using (
    (select public.fn_is_platform_admin())
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager')
    )
  );
drop policy if exists "tenant_isolation_payment_webhook_endpoints_write" on public.payment_webhook_endpoints;
create policy "tenant_isolation_payment_webhook_endpoints_write" on public.payment_webhook_endpoints
  for all to authenticated
  using (
    (select public.fn_is_platform_admin_full())
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager')
    )
  )
  with check (
    (select public.fn_is_platform_admin_full())
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager')
    )
  );

-- 2.7 payment_webhook_receipts (piso de papel: manager)
drop policy if exists "tenant_isolation_payment_webhook_receipts_all" on public.payment_webhook_receipts;
drop policy if exists "tenant_isolation_payment_webhook_receipts_read" on public.payment_webhook_receipts;
create policy "tenant_isolation_payment_webhook_receipts_read" on public.payment_webhook_receipts
  for select to authenticated
  using (
    (select public.fn_is_platform_admin())
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager')
    )
  );
drop policy if exists "tenant_isolation_payment_webhook_receipts_write" on public.payment_webhook_receipts;
create policy "tenant_isolation_payment_webhook_receipts_write" on public.payment_webhook_receipts
  for all to authenticated
  using (
    (select public.fn_is_platform_admin_full())
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager')
    )
  )
  with check (
    (select public.fn_is_platform_admin_full())
    or (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager')
    )
  );

-- 3. Reaplica travas restritivas support_write_* nas tabelas criadas após o bloco 0274
do $f$ begin perform public.fn_aplicar_travas_de_suporte(); end $f$;

notify pgrst, 'reload schema';
