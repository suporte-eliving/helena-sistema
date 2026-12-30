-- manifest: Preserva o contato, a conversa, a autoria e o briefing na mesma transação que cria o rascunho e seus itens.
-- As credenciais da sessão comum continuam usando a função 9234. Só o serviço
-- que conferiu o turno da conversa pode registrar a origem deste rascunho.
create or replace function public.fn_proposta_rascunho_da_conversa(
  p_org uuid, p_dados jsonb, p_itens jsonb
) returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $f$
declare
  v_lead uuid;
  v_contato uuid;
  v_conversa uuid;
  v_agente uuid;
  v_resultado jsonb;
  v_id uuid;
begin
  if current_user <> 'service_role' then
    raise exception using errcode = '42501', message = 'rascunho_requer_servico';
  end if;
  if jsonb_typeof(p_dados) is distinct from 'object'
     or jsonb_typeof(p_itens) is distinct from 'array'
     or jsonb_typeof(p_dados->'briefing_json') is distinct from 'object' then
    raise exception using errcode = '22023', message = 'rascunho_invalido';
  end if;
  if jsonb_array_length(p_itens) = 0 then
    raise exception using errcode = '22023', message = 'rascunho_sem_itens';
  end if;
  v_lead := (p_dados->>'lead_id')::uuid;
  v_contato := (p_dados->>'contact_id')::uuid;
  v_conversa := (p_dados->>'conversation_id')::uuid;
  v_agente := (p_dados->>'drafted_by_agent_id')::uuid;

  perform 1 from public.organizations where id = p_org and currency = (p_dados->>'moeda') for share;
  if not found then
    raise exception using errcode = '23514', message = 'rascunho_moeda_divergente';
  end if;

  -- Confere os vínculos de novo depois das leituras do aplicativo. Uma edição
  -- concorrente do contato não pode redirecionar a proposta para outra conversa.
  perform 1 from public.crm_leads l
    join public.conversations c on c.organization_id = l.organization_id and c.contact_id = l.contact_id
   where l.organization_id = p_org and l.id = v_lead and l.contact_id = v_contato
     and c.id = v_conversa
   for share of l, c;
  if not found then
    raise exception using errcode = '23514', message = 'rascunho_conversa_divergente';
  end if;
  if v_agente is not null then
    perform 1 from public.ai_agents where id = v_agente and organization_id = p_org for share;
    if not found then
      raise exception using errcode = '23514', message = 'rascunho_agente_divergente';
    end if;
  end if;

  -- A função 9234 calcula o total, confere o catálogo e grava os itens.
  -- Qualquer falha posterior desfaz também o cabeçalho e todas as linhas.
  v_resultado := public.fn_proposta_gravar_rascunho(p_org, null, null, p_dados, p_itens);
  v_id := (v_resultado #>> '{proposal,id}')::uuid;
  update public.crm_proposals
     set conversation_id = v_conversa,
         drafted_by_agent_id = v_agente,
         template_slug_sugerido = p_dados->>'template_slug_sugerido',
         briefing_json = p_dados->'briefing_json'
   where organization_id = p_org and id = v_id and status = 'rascunho'
     and lead_id = v_lead and contact_id = v_contato
     and revision = (v_resultado #>> '{proposal,revision}')::bigint;
  if not found then
    raise exception using errcode = '23514', message = 'rascunho_origem_incompleta';
  end if;
  return jsonb_build_object(
    'id', v_id, 'total_cents', v_resultado #> '{proposal,total_cents}',
    'pricing_status', v_resultado #> '{proposal,pricing_status}',
    'itens', jsonb_array_length(v_resultado->'items')
  );
end $f$;

revoke execute on function public.fn_proposta_rascunho_da_conversa(uuid,jsonb,jsonb) from public, anon, authenticated;
grant execute on function public.fn_proposta_rascunho_da_conversa(uuid,jsonb,jsonb) to service_role;
