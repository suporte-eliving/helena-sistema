-- Esta versão fica estável para comparar cópias antigas. Ao mudar a seleção
-- ou a codificação, preserve o leitor v1 e crie uma nova versão do formato.
-- Uma impressão por objeto, sem OID ou dono. Extensões e schemas internos
-- pertencem ao provedor. As funções de privilégio consideram também PUBLIC,
-- herança de papéis e os acessos efetivos concedidos a colunas individuais.
\set ON_ERROR_STOP on
set search_path = pg_catalog;

with perfis(papel) as (
  values ('anon'::name), ('authenticated'::name), ('service_role'::name)
), objetos as (
  select c.oid, c.relname, c.relkind, c.relrowsecurity, c.relforcerowsecurity
    from pg_class c
   where c.relnamespace = 'public'::regnamespace
     and c.relkind in ('r', 'p', 'v', 'm', 'f', 'S')
     and not exists (
       select 1 from pg_depend d
        where d.classid = 'pg_class'::regclass and d.objid = c.oid
          and d.refclassid = 'pg_extension'::regclass and d.deptype = 'e'
     )
), acessos(tipo, nome, papel, direitos) as (
  select 'schema', 'public', papel,
         jsonb_build_array(has_schema_privilege(papel, 'public', 'USAGE'))
    from perfis
  union all
  select 'relacao', c.relname::text, p.papel,
         jsonb_build_array(c.relkind, c.relrowsecurity, c.relforcerowsecurity,
           has_table_privilege(p.papel, c.oid, 'SELECT'),
           has_table_privilege(p.papel, c.oid, 'INSERT'),
           has_table_privilege(p.papel, c.oid, 'UPDATE'),
           has_table_privilege(p.papel, c.oid, 'DELETE'),
           has_table_privilege(p.papel, c.oid, 'REFERENCES'),
           has_table_privilege(p.papel, c.oid, 'TRIGGER'),
           has_table_privilege(p.papel, c.oid, 'TRUNCATE'),
           (select jsonb_agg(jsonb_build_array(a.attname,
              has_column_privilege(p.papel, c.oid, a.attnum, 'SELECT'),
              has_column_privilege(p.papel, c.oid, a.attnum, 'INSERT'),
              has_column_privilege(p.papel, c.oid, a.attnum, 'UPDATE'),
              has_column_privilege(p.papel, c.oid, a.attnum, 'REFERENCES')
            ) order by a.attname collate "C")
              from pg_attribute a
             where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped))
    from objetos c cross join perfis p
   where c.relkind <> 'S'
  union all
  select 'sequencia', c.relname::text, p.papel,
         jsonb_build_array(has_sequence_privilege(p.papel, c.oid, 'USAGE'),
                           has_sequence_privilege(p.papel, c.oid, 'SELECT'),
                           has_sequence_privilege(p.papel, c.oid, 'UPDATE'))
    from objetos c cross join perfis p
   where c.relkind = 'S'
  union all
  select 'rotina', q.proname || '(' || oidvectortypes(q.proargtypes) || ')', p.papel,
         jsonb_build_array(q.prokind, q.prosecdef, has_function_privilege(p.papel, q.oid, 'EXECUTE'))
    from pg_proc q cross join perfis p
   where q.pronamespace = 'public'::regnamespace
     and not exists (
       select 1 from pg_depend d
        where d.classid = 'pg_proc'::regclass and d.objid = q.oid
          and d.refclassid = 'pg_extension'::regclass and d.deptype = 'e'
     )
), resumos as (
  select encode(sha256(convert_to(jsonb_build_array(
           tipo, nome, jsonb_agg(jsonb_build_array(papel, direitos) order by papel collate "C")
         )::text, 'UTF8')), 'hex') as resumo
    from acessos
   group by tipo, nome
)
select string_agg(resumo, ',' order by resumo collate "C") from resumos
 where exists (select 1 from objetos where relkind in ('r', 'p'));
