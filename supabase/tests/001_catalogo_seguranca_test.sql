-- Varredura de catálogo: falha se uma migration (atual ou futura) esquecer RLS, search_path ou grants.
begin;
\ir _helpers.psql
select plan(18);

select is_empty($$
  select c.oid::regclass::text from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname in ('public','app') and c.relkind in ('r','p') and not c.relrowsecurity $$,
  'toda tabela de public e app tem RLS habilitado');

select is_empty($$
  select c.oid::regclass::text from pg_class c join pg_namespace n on n.oid = c.relnamespace
   join pg_roles o on o.oid = c.relowner
   where n.nspname in ('public','app') and c.relkind in ('r','p') and o.rolbypassrls and not c.relforcerowsecurity $$,
  'FORCE RLS em toda tabela cujo dono tem BYPASSRLS (decisão condicional da revisão 2.1)');

select is_empty($$
  select c.oid::regclass::text from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind = 'v'
     and not coalesce('security_invoker=true' = any (c.reloptions), false) $$,
  'toda view pública é security_invoker');

select is_empty($$
  select p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname in ('public','app') and p.prosecdef
     and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c = 'search_path=""') $$,
  'toda função security definer fixa search_path vazio');

select is_empty($$
  select p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname in ('public','app')
     and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c = 'search_path=""') $$,
  'toda função do projeto (definer ou invoker) fixa search_path vazio');

select is_empty($$
  select p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname in ('public','app')
     and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
     and has_function_privilege('anon', p.oid, 'execute') $$,
  'anon não executa nenhuma função do projeto');

select is_empty($$
  select p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname in ('public','app')
     and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
     and has_function_privilege('authenticated', p.oid, 'execute')
     and p.oid not in ('app.is_member(uuid)'::regprocedure, 'app.has_role(uuid,text[])'::regprocedure,
                       'app.order_status(numeric,numeric,bigint,bigint)'::regprocedure) $$,
  'authenticated só executa app.is_member, app.has_role (políticas) e app.order_status (view de pedidos)');

select ok(not has_function_privilege('authenticated', 'app.issue_invitation(uuid,text,uuid,text,text,text,interval)', 'execute')
      and not has_function_privilege('authenticated', 'app.claim_invitation(text,text)', 'execute')
      and not has_function_privilege('authenticated', 'app.expire_invitations()', 'execute')
      and not has_function_privilege('authenticated', 'app.member_has_role(uuid,uuid,text[])', 'execute')
      and not has_function_privilege('authenticated', 'app.audit(uuid,uuid,text,jsonb)', 'execute'),
  'authenticated não executa funções de servidor ou internas');

select is_empty($$
  select c.oid::regclass::text from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname in ('public','app') and c.relkind in ('r','p','v','m','S')
     and (has_table_privilege('anon', c.oid, 'select') or has_table_privilege('anon', c.oid, 'insert')
       or has_table_privilege('anon', c.oid, 'update') or has_table_privilege('anon', c.oid, 'delete')
       or has_table_privilege('anon', c.oid, 'truncate') or has_table_privilege('anon', c.oid, 'references')
       or has_table_privilege('anon', c.oid, 'trigger')) $$,
  'anon não tem privilégio em nenhuma tabela, view ou sequência');

select is_empty($$
  select c.oid::regclass::text from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'app' and c.relkind in ('r','p','v','S')
     and (has_table_privilege('authenticated', c.oid, 'select') or has_table_privilege('authenticated', c.oid, 'insert')
       or has_table_privilege('authenticated', c.oid, 'update') or has_table_privilege('authenticated', c.oid, 'delete')) $$,
  'authenticated não lê nem grava tabelas do schema app');

select is_empty($$
  select c.oid::regclass::text from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind = 'r'
     and (has_table_privilege('authenticated', c.oid, 'truncate') or has_table_privilege('authenticated', c.oid, 'references')
       or has_table_privilege('authenticated', c.oid, 'trigger')) $$,
  'authenticated não tem TRUNCATE, REFERENCES nem TRIGGER em public');

select ok(not has_table_privilege('authenticated', 'public.organizations', 'insert')
      and not has_table_privilege('authenticated', 'public.organization_members', 'insert')
      and not has_table_privilege('authenticated', 'public.organization_invitations', 'insert')
      and not has_table_privilege('authenticated', 'public.organization_invitations', 'update')
      and not has_table_privilege('authenticated', 'public.organization_invitations', 'delete')
      and not has_table_privilege('authenticated', 'public.stores', 'delete'),
  'sem INSERT direto em organizações/membros/convites, sem escrita em convites e sem DELETE de loja');

select ok(not has_column_privilege('authenticated', 'public.organizations', 'id', 'update')
      and not has_column_privilege('authenticated', 'public.organization_members', 'organization_id', 'update')
      and not has_column_privilege('authenticated', 'public.organization_members', 'user_id', 'update')
      and not has_column_privilege('authenticated', 'public.stores', 'organization_id', 'update'),
  'UPDATE não move registros entre organizações nem entre usuários (privilégios de coluna)');

select ok(not has_schema_privilege('anon', 'app', 'usage') and not has_schema_privilege('authenticated', 'app', 'create'),
  'anon não usa o schema app; authenticated não cria objetos nele');

select is_empty($$
  select r.rolname from pg_roles r where r.rolname in ('anon','authenticated')
     and (r.rolbypassrls or r.rolsuper or exists (select 1 from pg_class c where c.relowner = r.oid)) $$,
  'anon e authenticated não têm BYPASSRLS, não são superusuários e não são donos de tabelas');

-- privilégios padrão: objetos novos criados pelo dono das migrations já nascem fechados
create function public.gardd_probe() returns int language sql set search_path = '' as $$ select 1 $$;
create table public.gardd_probe (id int);
create function app.gardd_probe() returns int language sql set search_path = '' as $$ select 1 $$;
select ok(not has_function_privilege('anon', 'public.gardd_probe()', 'execute')
      and not has_function_privilege('authenticated', 'public.gardd_probe()', 'execute')
      and not has_function_privilege('authenticated', 'app.gardd_probe()', 'execute'),
  'função nova em public/app não é executável por anon/authenticated (privilégio padrão)');
select ok(not has_table_privilege('anon', 'public.gardd_probe', 'select')
      and not has_table_privilege('authenticated', 'public.gardd_probe', 'select'),
  'tabela nova em public não é legível por anon/authenticated (privilégio padrão)');

select columns_are('app', 'invitation_tokens', array['invitation_id','token_hash'],
  'app.invitation_tokens guarda só o id do convite e o hash do token');

select * from finish();
rollback;
