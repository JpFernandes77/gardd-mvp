-- Etapa 1.1 — verificações do ambiente PostgreSQL/Supabase local (sem tabelas, sem migrations).
-- Cada asserção registra uma premissa da especificação revisão 2.1; se uma atualização do
-- Supabase mudar alguma delas, este teste falha antes das migrations da Etapa 1.2.
begin;
create extension if not exists pgtap with schema extensions;
select plan(14);

-- Versão: as migrations planejadas usam "on delete set null (coluna)" (PostgreSQL 15+)
select ok(current_setting('server_version_num')::int >= 150000,
          'PostgreSQL 15 ou superior (atual: ' || current_setting('server_version') || ')');

-- Papéis: premissas da decisão sobre FORCE RLS (seção 8.2 da revisão 2.1)
select ok((select rolbypassrls from pg_roles where rolname = 'postgres'),
          'postgres tem BYPASSRLS (dono das funções security definer)');
select ok((select rolbypassrls from pg_roles where rolname = 'service_role'),
          'service_role tem BYPASSRLS');
select ok(not (select rolbypassrls from pg_roles where rolname = 'authenticated'),
          'authenticated não tem BYPASSRLS');
select ok(not (select rolbypassrls from pg_roles where rolname = 'anon'),
          'anon não tem BYPASSRLS');
select ok(not (select rolsuper from pg_roles where rolname = 'postgres'),
          'postgres não é superusuário (igual ao Supabase hospedado)');

-- Timeouts padrão dos papéis da API
select ok(exists (select 1 from pg_roles r, unnest(r.rolconfig) c where r.rolname = 'authenticated' and c = 'statement_timeout=8s'),
          'authenticated: statement_timeout = 8s');
select ok(exists (select 1 from pg_roles r, unnest(r.rolconfig) c where r.rolname = 'anon' and c = 'statement_timeout=3s'),
          'anon: statement_timeout = 3s');

-- SET statement_timeout na definição da função NÃO estende o timeout já em vigor
create function pg_temp.gardd_dorme() returns void language sql
  set statement_timeout = '5s' as $$ select pg_sleep(1.5) $$;
create function pg_temp.gardd_timeout_da_funcao_vale() returns boolean language plpgsql as $$
begin
  perform pg_temp.gardd_dorme();
  return true;                      -- dormiu 1,5 s: o timeout da função teria estendido o da sessão
exception when query_canceled then
  return false;                     -- cancelado em 500 ms: vale o timeout da sessão/papel
end $$;
set local statement_timeout = '500ms';
select ok(not pg_temp.gardd_timeout_da_funcao_vale(),
          'timeout da função não estende o da sessão (usar timeout por papel)');
set local statement_timeout = 0;

-- pg_cron disponível (limpeza de importações e convites)
select ok(exists (select 1 from pg_available_extensions where name = 'pg_cron'), 'pg_cron disponível');
select ok('pg_cron' = any (string_to_array(replace(current_setting('shared_preload_libraries'), ' ', ''), ',')),
          'pg_cron em shared_preload_libraries');

-- Funções nativas usadas pelas migrations planejadas
select has_function('pg_catalog', 'sha256', array['bytea'], 'sha256(bytea) nativo');
select has_function('pg_catalog', 'gen_random_uuid', 'gen_random_uuid() nativo');
select has_function('auth', 'uid', 'auth.uid() disponível');

select * from finish();
rollback;
