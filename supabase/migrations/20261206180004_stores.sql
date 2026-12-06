-- 004_stores — lojas de uma organização (Etapa 1.2)

create table public.stores (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 120),
  platform text check (platform in ('bling','nuvemshop','shopify','tray','outra')),
  currency text not null default 'BRL' check (currency ~ '^[A-Z]{3}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, organization_id)      -- alvo das FKs compostas das próximas etapas
);
-- nome único por organização, ignorando maiúsculas e espaços externos (índice por expressão)
create unique index stores_org_name_uq on public.stores (organization_id, lower(btrim(name)));
create trigger stores_touch before update on public.stores
  for each row execute function app.touch_updated_at();

alter table public.stores enable row level security;
do $$
begin
  if (select r.rolbypassrls from pg_catalog.pg_roles r where r.rolname = current_user) then
    alter table public.stores force row level security;
  end if;
end $$;

revoke all on public.stores from public, anon, authenticated;
grant select on public.stores to authenticated;
grant insert (organization_id, name, platform, currency) on public.stores to authenticated;
grant update (name, platform, currency) on public.stores to authenticated;   -- organization_id imutável

create policy stores_select on public.stores for select to authenticated
  using (app.is_member(organization_id));
create policy stores_insert on public.stores for insert to authenticated
  with check (app.has_role(organization_id, array['owner','admin']));
create policy stores_update on public.stores for update to authenticated
  using (app.has_role(organization_id, array['owner','admin']))
  with check (app.has_role(organization_id, array['owner','admin']));
-- DELETE: nenhuma política; a exclusão será app.delete_store (migration 011)
