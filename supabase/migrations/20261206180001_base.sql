-- 001_base — schema privado, privilégios padrão seguros e auditoria (Etapa 1.2)
-- Especificação: gardd-etapa2-backend-database-revisao-2.1.md, Apêndice A.

create schema if not exists app;
revoke all on schema app from public, anon, authenticated;
grant usage on schema app to authenticated, service_role;

-- Privilégios padrão para objetos criados daqui em diante pelo dono das migrations.
-- O PostgreSQL concede EXECUTE a PUBLIC em toda função nova; isso só é removível no nível global
-- (sem "in schema"). Verificado na Etapa 1.1: o revoke por schema não basta.
alter default privileges revoke execute on functions from public;
-- O Supabase concede tudo a anon/authenticated em objetos novos de public; aqui isso é retirado.
-- service_role mantém os padrões (BYPASSRLS; só será usado pelas Edge Functions).
alter default privileges in schema public revoke execute on functions from anon, authenticated;
alter default privileges in schema public revoke all on tables    from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema app    revoke all on tables    from public;
alter default privileges in schema app    revoke all on sequences from public;

create table app.platform_admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

create table app.audit_log (
  id bigint generated always as identity primary key,
  actor_id uuid references auth.users(id) on delete set null,
  organization_id uuid,             -- sem FK: o registro sobrevive à exclusão da organização
  action text not null check (char_length(action) between 1 and 60),
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index audit_log_org_idx on app.audit_log (organization_id, created_at desc);
create index audit_log_actor_idx on app.audit_log (actor_id);

alter table app.platform_admins enable row level security;
alter table app.audit_log enable row level security;
-- Sem políticas: nenhum papel da API lê ou grava estas tabelas.

-- FORCE RLS condicionado (revisão 2.1, 8.2): só quando o dono das tabelas tem BYPASSRLS,
-- senão as funções security definer deixariam de enxergar as linhas.
do $$
begin
  if (select r.rolbypassrls from pg_catalog.pg_roles r where r.rolname = current_user) then
    alter table app.platform_admins force row level security;
    alter table app.audit_log force row level security;
  end if;
end $$;

create function app.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := pg_catalog.now();
  return new;
end $$;

create function app.is_platform_admin(p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_user is not null and exists (select 1 from app.platform_admins a where a.user_id = p_user);
$$;

-- Nunca recebe token, e-mail ou dado de cliente: só identificadores.
create function app.audit(p_actor uuid, p_org uuid, p_action text, p_detail jsonb default '{}'::jsonb) returns void
language sql security definer set search_path = '' as $$
  insert into app.audit_log (actor_id, organization_id, action, detail)
  values (p_actor, p_org, p_action, coalesce(p_detail, '{}'::jsonb));
$$;
