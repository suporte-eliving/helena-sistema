-- manifest: Grava a proposta e seus itens na mesma transação para preservar o rascunho quando o catálogo, a revisão ou a gravação mudarem.
-- As políticas das tabelas continuam em vigor. A função não eleva o papel da sessão.
create or replace function public.fn_proposta_gravar_rascunho(
  p_org uuid, p_id uuid, p_revision bigint, p_dados jsonb, p_itens jsonb
) returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $f$
declare
  r public.crm_proposals%rowtype;
  lista jsonb := '[]'::jsonb;
  total bigint := 0;
  precificacao text := 'missing';
begin
  if jsonb_typeof(p_dados) is distinct from 'object'
     or (p_itens is not null and jsonb_typeof(p_itens) is distinct from 'array')
     or (p_id is null) <> (p_revision is null) then
    raise exception using errcode = '22023', message = 'rascunho_invalido';
  end if;

  if p_itens is not null then
    -- A soma acompanha a resolução dos preços no servidor. Desconto nenhum
    -- reduz o total de outro item. Sem preço ainda não entra na soma.
    select coalesce(sum(greatest(0, round(i.quantidade * i.preco_unitario_cents) - i.desconto_cents)), 0),
           case when count(*) = 0 or bool_or(i.preco_unitario_cents is null) then 'missing'
                when bool_and(i.product_id is not null) then 'catalog' else 'manual' end
      into total, precificacao
      from jsonb_to_recordset(p_itens) as i(product_id uuid, quantidade numeric,
             preco_unitario_cents bigint, desconto_cents bigint);
    if total is distinct from (p_dados->>'total_cents')::bigint
       or precificacao is distinct from p_dados->>'pricing_status' then
      raise exception using errcode = '23514', message = 'valores_da_proposta_divergentes';
    end if;
  end if;

  if p_id is null then
    insert into public.crm_proposals (
      organization_id, lead_id, contact_id, titulo, condicoes, valid_until,
      prazo_dias_uteis, pagamento, resumo_comercial, template_slug, moeda,
      total_cents, pricing_status, status
    ) values (
      p_org, (p_dados->>'lead_id')::uuid, (p_dados->>'contact_id')::uuid,
      p_dados->>'titulo', p_dados->>'condicoes', (p_dados->>'valid_until')::date,
      (p_dados->>'prazo_dias_uteis')::int, p_dados->>'pagamento',
      p_dados->>'resumo_comercial', p_dados->>'template_slug', p_dados->>'moeda',
      total, precificacao, 'rascunho'
    ) returning * into r;
  else
    -- O próprio UPDATE bloqueia o rascunho e confere a versão antes de substituir os itens.
    update public.crm_proposals p set
      titulo = case when p_dados ? 'titulo' then p_dados->>'titulo' else p.titulo end,
      condicoes = case when p_dados ? 'condicoes' then p_dados->>'condicoes' else p.condicoes end,
      valid_until = case when p_dados ? 'valid_until' then (p_dados->>'valid_until')::date else p.valid_until end,
      prazo_dias_uteis = case when p_dados ? 'prazo_dias_uteis' then (p_dados->>'prazo_dias_uteis')::int else p.prazo_dias_uteis end,
      pagamento = case when p_dados ? 'pagamento' then p_dados->>'pagamento' else p.pagamento end,
      resumo_comercial = case when p_dados ? 'resumo_comercial' then p_dados->>'resumo_comercial' else p.resumo_comercial end,
      template_slug = case when p_dados ? 'template_slug' then p_dados->>'template_slug' else p.template_slug end,
      template_slug_sugerido = case when p_dados ? 'template_slug' then null else p.template_slug_sugerido end,
      briefing_json = case when p_dados ? 'briefing_json' then p_dados->'briefing_json' else p.briefing_json end,
      total_cents = case when p_itens is null then p.total_cents else total end,
      pricing_status = case when p_itens is null then p.pricing_status else precificacao end,
      revision = p.revision + 1, updated_at = now()
    where p.organization_id = p_org and p.id = p_id
      and p.status = 'rascunho' and p.revision = p_revision
    returning p.* into r;
    if not found then return null; end if;
  end if;

  -- Uma edição só de condições usa NULL. Uma lista vazia remove os itens por escolha do usuário.
  if p_itens is not null then
    if exists (
      select 1 from jsonb_to_recordset(p_itens) as i(product_id uuid, preco_unitario_cents bigint)
       where i.product_id is not null and not exists (
         select 1 from public.catalog_products prod
          where prod.organization_id = p_org and prod.id = i.product_id and prod.ativo
            and prod.preco_cents = i.preco_unitario_cents and prod.moeda = r.moeda
       )
    ) then
      raise exception using errcode = '40001', message = 'catalogo_da_proposta_mudou';
    end if;
    delete from public.crm_proposal_items
     where organization_id = p_org and proposal_id = r.id;
    if exists (select 1 from public.crm_proposal_items where organization_id = p_org and proposal_id = r.id) then
      raise exception using errcode = '42501', message = 'itens_da_proposta_nao_substituidos';
    end if;
    with salvos as (
      insert into public.crm_proposal_items (
        organization_id, proposal_id, product_id, descricao, quantidade,
        preco_unitario_cents, desconto_cents, position
      )
      select p_org, r.id, i.product_id, i.descricao, i.quantidade,
             i.preco_unitario_cents, i.desconto_cents, i.position
        from jsonb_to_recordset(p_itens) as i(product_id uuid, descricao text,
             quantidade numeric, preco_unitario_cents bigint, desconto_cents bigint, "position" numeric)
      returning id, product_id, descricao, quantidade, preco_unitario_cents, desconto_cents, position
    )
    select coalesce(jsonb_agg(to_jsonb(s) order by s.position, s.id), '[]'::jsonb)
      into lista from salvos s;
    if jsonb_array_length(lista) <> jsonb_array_length(p_itens) then
      raise exception using errcode = '23514', message = 'itens_da_proposta_incompletos';
    end if;
  end if;

  return jsonb_build_object('items', lista, 'proposal', jsonb_build_object(
    'id', r.id, 'titulo', r.titulo, 'status', r.status, 'pricing_status', r.pricing_status,
    'total_cents', r.total_cents, 'moeda', r.moeda, 'valid_until', r.valid_until,
    'prazo_dias_uteis', r.prazo_dias_uteis, 'condicoes', r.condicoes, 'pagamento', r.pagamento,
    'resumo_comercial', r.resumo_comercial, 'template_slug', r.template_slug,
    'revision', r.revision, 'updated_at', r.updated_at
  ));
end $f$;

revoke execute on function public.fn_proposta_gravar_rascunho(uuid, uuid, bigint, jsonb, jsonb) from public, anon;
grant execute on function public.fn_proposta_gravar_rascunho(uuid, uuid, bigint, jsonb, jsonb) to authenticated, service_role;
