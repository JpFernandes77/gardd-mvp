-- 006_products — catálogo por loja (Etapa 1.4; depois de imports, por causa de first_import_id)
-- Identidade: SKU válido (sku_key) é o identificador preferencial; sem SKU, o nome normalizado
-- (name_key) só identifica produtos SEM SKU. Dois SKUs com o mesmo nome nunca são unidos.
create table public.products (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  store_id uuid not null,
  sku text check (sku is null or (char_length(sku) <= 80 and sku ~ '[A-Za-z0-9]')),
  sku_key text check (sku_key is null or char_length(sku_key) between 1 and 80),
  name text not null check (char_length(btrim(name)) between 1 and 300),
  name_key text not null check (char_length(name_key) between 1 and 300),
  first_import_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((sku is null) = (sku_key is null)),
  foreign key (store_id, organization_id) references public.stores(id, organization_id) on delete cascade,
  foreign key (store_id, first_import_id) references public.imports(store_id, id),
  unique (store_id, id)
);
create unique index products_sku_uq  on public.products (store_id, sku_key)  where sku_key is not null;
create unique index products_name_uq on public.products (store_id, name_key) where sku_key is null;
create index products_store_name_idx on public.products (store_id, name_key);
create index products_first_import_idx on public.products (store_id, first_import_id);
create trigger products_touch before update on public.products for each row execute function app.touch_updated_at();

create table public.product_aliases (
  organization_id uuid not null,
  store_id uuid not null,
  product_id uuid not null,
  name text not null check (char_length(name) between 1 and 300),
  name_key text not null check (char_length(name_key) between 1 and 300),
  first_seen date not null,
  last_seen date not null,
  check (last_seen >= first_seen),
  primary key (store_id, product_id, name_key),
  foreign key (store_id, organization_id) references public.stores(id, organization_id) on delete cascade,
  foreign key (store_id, product_id) references public.products(store_id, id) on delete cascade
);
create index product_aliases_name_idx on public.product_aliases (store_id, name_key);

alter table public.products enable row level security;
alter table public.product_aliases enable row level security;

do $$
begin
  if (select r.rolbypassrls from pg_catalog.pg_roles r where r.rolname = current_user) then
    alter table public.products force row level security;
    alter table public.product_aliases force row level security;
  end if;
end $$;

revoke all on public.products, public.product_aliases from public, anon, authenticated;
grant select on public.products, public.product_aliases to authenticated;
grant update (name) on public.products to authenticated;   -- nome de exibição; identidade e loja são imutáveis
create policy products_select on public.products for select to authenticated using (app.is_member(organization_id));
create policy products_update on public.products for update to authenticated
  using (app.has_role(organization_id, array['owner','admin','analyst']))
  with check (app.has_role(organization_id, array['owner','admin','analyst']));
create policy product_aliases_select on public.product_aliases for select to authenticated using (app.is_member(organization_id));
