-- manifest: Índice parcial para lookup por webhook_path_token da integração bidirecional NewLauncher em organizations.settings
create unique index if not exists idx_organizations_newlauncher_webhook_token
  on public.organizations ((settings->'newlauncher_sync'->>'webhook_path_token'))
  where (settings->'newlauncher_sync'->>'webhook_path_token') is not null;
