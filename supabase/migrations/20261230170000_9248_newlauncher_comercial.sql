-- manifest: Isola pedidos, fila e recibos comerciais do NewLauncher da carteira de TV. Sem ativação automática.
create schema if not exists newlauncher_sales;
revoke all on schema newlauncher_sales from public, anon, authenticated;
grant usage on schema newlauncher_sales to service_role;

-- A fila carrega uma única transição por vez. O corpo e o ID sobrevivem a uma reinicialização.
create table if not exists newlauncher_sales.orders (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  reseller_id text not null,
  order_id text not null,
  pipeline_id uuid not null references public.crm_pipelines(id),
  contact_id uuid not null references public.contacts(id),
  lead_id uuid not null references public.crm_leads(id),
  gateway_provider text not null,
  external_charge_id text not null,
  terms jsonb not null,
  state text not null default 'NEW' check (state in ('NEW','CREATED','PENDING','DELIVERED','CANCELLED','REFUND_REVIEW')),
  payment_id uuid references public.payment_webhook_receipts(id),
  entry_id uuid references public.financial_entries(id),
  reversal_id uuid references public.financial_entries(id),
  receipt_id text,
  receipt jsonb,
  action text check (action in ('order.created','payment.pending','payment.confirmed','order.cancelled','payment.refunded')),
  delivery_id uuid,
  raw_body text,
  attempts integer not null default 0,
  next_attempt timestamptz not null default now(),
  lease_id uuid,
  review boolean not null default false,
  last_error text,
  updated_at timestamptz not null default now(),
  primary key (organization_id,reseller_id,order_id),
  unique (organization_id,gateway_provider,external_charge_id),
  unique (organization_id,payment_id),
  unique (organization_id,entry_id),
  unique (organization_id,reversal_id),
  unique (organization_id,reseller_id,receipt_id),
  check ((payment_id is null) = (entry_id is null)),
  check ((receipt is null) = (receipt_id is null)),
  check ((action is null) = (delivery_id is null) and (action is null) = (raw_body is null)),
  check (state <> 'DELIVERED' or (entry_id is not null and receipt is not null))
);
create index if not exists nl_sales_due on newlauncher_sales.orders(organization_id,reseller_id,next_attempt)
  where action is not null and not review;

create table if not exists newlauncher_sales.inbox (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  reseller_id text not null,
  order_id text not null,
  scope text not null check (scope in ('event','delivery')),
  external_id text not null,
  digest text not null,
  received_at timestamptz not null default now(),
  primary key (organization_id,reseller_id,scope,external_id),
  foreign key (organization_id,reseller_id,order_id)
    references newlauncher_sales.orders(organization_id,reseller_id,order_id) on delete cascade
);
create table if not exists newlauncher_sales.history (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  reseller_id text not null,
  order_id text not null,
  action text not null,
  delivery_id uuid,
  recorded_at timestamptz not null default now(),
  foreign key (organization_id,reseller_id,order_id)
    references newlauncher_sales.orders(organization_id,reseller_id,order_id) on delete cascade
);

-- Somente o processo servidor. Sem exposição pela API ou permissões de clientes autenticados.
do $nl_sales$
declare t text;
begin
  foreach t in array array['orders','inbox','history'] loop
    execute format('alter table newlauncher_sales.%I enable row level security',t);
    execute format('alter table newlauncher_sales.%I force row level security',t);
    execute format('revoke all on newlauncher_sales.%I from public, anon, authenticated',t);
    execute format('grant select, insert on newlauncher_sales.%I to service_role',t);
  end loop;
end
$nl_sales$;
grant update on newlauncher_sales.orders to service_role;
