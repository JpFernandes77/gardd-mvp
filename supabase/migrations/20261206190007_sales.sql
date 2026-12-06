-- 007_sales — pedidos, itens, histórico e status derivado (Etapa 1.4)
-- sales_items.kind é a fonte de verdade (sale, return, canceled). Devolução tem quantidade e valor
-- negativos; cancelamento fica fora da receita. O status do pedido é calculado, nunca gravado.
create table public.sales_orders (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  store_id uuid not null,
  order_ref text check (order_ref is null or (char_length(order_ref) <= 80
      and order_ref ~ '[A-Za-z0-9]' and order_ref !~ '^0+$')),
  order_key text check (order_key is null or char_length(order_key) between 1 and 80),
  order_date date not null check (order_date between '2000-01-01' and '2100-12-31'),
  first_import_id uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((order_ref is null) = (order_key is null)),
  foreign key (store_id, organization_id) references public.stores(id, organization_id) on delete cascade,
  foreign key (store_id, first_import_id) references public.imports(store_id, id),
  unique (store_id, id)
);
create unique index sales_orders_key_uq on public.sales_orders (store_id, order_key) where order_key is not null;
create index sales_orders_store_date_idx on public.sales_orders (store_id, order_date);
create index sales_orders_first_import_idx on public.sales_orders (store_id, first_import_id);
create trigger sales_orders_touch before update on public.sales_orders for each row execute function app.touch_updated_at();

create table public.sales_items (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  store_id uuid not null,
  order_id uuid not null,
  product_id uuid not null,
  first_import_id uuid not null,
  last_import_id uuid not null,
  order_key text,                                   -- cópia de sales_orders.order_key (null = sem pedido)
  item_key text not null check (item_key ~ '^(s|n):.+' and char_length(item_key) <= 302),
  name_key text not null check (char_length(name_key) between 1 and 300),
  movement text not null check (movement in ('out','back')),
  occurrence integer check (occurrence >= 1),
  name_occurrence integer check (name_occurrence >= 1),
  sale_date date not null check (sale_date between '2000-01-01' and '2100-12-31'),
  week_start date not null check (extract(isodow from week_start) = 1),
  kind text not null check (kind in ('sale','return','canceled')),
  quantity numeric(12,3) not null,
  unit_price numeric(14,2) check (unit_price is null or unit_price >= 0),
  amount numeric(14,2) not null,
  raw_status text check (char_length(raw_status) <= 80),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (case kind when 'sale' then quantity > 0 and amount >= 0
                   when 'return' then quantity < 0 and amount <= 0
                   when 'canceled' then quantity > 0 and amount >= 0 end),
  check ((kind = 'return') = (movement = 'back')),
  check ((order_key is null) = (occurrence is null) and (order_key is null) = (name_occurrence is null)),
  check (week_start <= sale_date and sale_date < week_start + 7),
  foreign key (store_id, organization_id) references public.stores(id, organization_id) on delete cascade,
  foreign key (store_id, order_id) references public.sales_orders(store_id, id) on delete cascade,
  foreign key (store_id, product_id) references public.products(store_id, id),          -- NO ACTION (ver 3.1)
  foreign key (store_id, first_import_id) references public.imports(store_id, id),
  foreign key (store_id, last_import_id) references public.imports(store_id, id),
  unique (store_id, id)
);
create unique index sales_items_identity_uq on public.sales_items (store_id, order_key, item_key, movement, occurrence)
  where order_key is not null;
create index sales_items_name_match_idx on public.sales_items (store_id, order_key, name_key, movement)
  where order_key is not null;
create index sales_items_orderless_idx on public.sales_items (store_id, sale_date) where order_key is null;
create index sales_items_store_date_idx on public.sales_items (store_id, sale_date);
create index sales_items_insights_idx on public.sales_items (store_id, week_start, product_id);
create index sales_items_product_idx on public.sales_items (store_id, product_id);
create index sales_items_order_idx on public.sales_items (store_id, order_id);
create index sales_items_first_import_idx on public.sales_items (store_id, first_import_id);
create index sales_items_last_import_idx on public.sales_items (store_id, last_import_id);
create trigger sales_items_touch before update on public.sales_items for each row execute function app.touch_updated_at();

create table public.sales_item_history (
  id bigint generated always as identity primary key,
  organization_id uuid not null,
  store_id uuid not null,
  item_id uuid,
  order_id uuid,
  import_id uuid,
  change_type text not null check (change_type in ('update','reidentified','deleted_by_replace',
      'deleted_by_correction','deleted_by_rollback','restored_by_rollback','merged')),
  old_sale_date date,         new_sale_date date,
  old_product_id uuid,        new_product_id uuid,
  old_quantity numeric(12,3), new_quantity numeric(12,3),
  old_unit_price numeric(14,2), new_unit_price numeric(14,2),
  old_amount numeric(14,2),   new_amount numeric(14,2),
  old_kind text check (old_kind in ('sale','return','canceled')),
  new_kind text check (new_kind in ('sale','return','canceled')),
  old_raw_status text,        new_raw_status text,
  old_item_key text,          new_item_key text,
  old_row jsonb,              -- linha completa antes da mudança (restauração por rollback/correção)
  old_order jsonb,            -- pedido completo quando ele também foi excluído
  changed_by uuid references auth.users(id) on delete set null,
  changed_at timestamptz not null default now(),
  check (change_type not in ('update','reidentified') or old_row is not null),
  check (change_type not like 'deleted_by_%' or old_row is not null),
  foreign key (store_id, organization_id) references public.stores(id, organization_id) on delete cascade,
  foreign key (store_id, item_id) references public.sales_items(store_id, id) on delete set null (item_id),
  foreign key (store_id, import_id) references public.imports(store_id, id) on delete set null (import_id)
);
create index sales_item_history_item_idx on public.sales_item_history (store_id, item_id, changed_at desc);
create index sales_item_history_import_idx on public.sales_item_history (store_id, import_id, change_type);

-- Status consolidado do pedido (seção 6). Pura, sem acesso a tabelas.
create function app.order_status(p_sold_qty numeric, p_returned_qty numeric,
                                 p_canceled_lines bigint, p_lines bigint)
returns text language sql immutable strict parallel safe set search_path = '' as $$
  select case
    when p_lines <= 0 or p_sold_qty < 0 or p_returned_qty < 0
         or p_canceled_lines < 0 or p_canceled_lines > p_lines             then null      -- entrada inconsistente
    when p_canceled_lines = p_lines                                        then 'canceled'
    when p_sold_qty = 0 and p_returned_qty > 0                             then 'return_only'
    when p_sold_qty = 0                                                    then null      -- sem venda, devolução nem cancelamento total
    when p_returned_qty >= p_sold_qty                                      then 'returned'
    when p_returned_qty > 0                                                then 'partially_returned'
    when p_canceled_lines > 0                                              then 'partially_canceled'
    else 'sale'
  end;
$$;

create view public.sales_order_summary with (security_invoker = true) as
select o.id, o.organization_id, o.store_id, o.order_ref, o.order_date,
       coalesce(sum(i.quantity) filter (where i.kind = 'sale'), 0)                 as sold_qty,
       coalesce(-sum(i.quantity) filter (where i.kind = 'return'), 0)              as returned_qty,
       count(*) filter (where i.kind = 'canceled')                                  as canceled_lines,
       count(*)                                                                     as lines,
       coalesce(sum(i.amount) filter (where i.kind in ('sale','return')), 0)       as net_amount,
       app.order_status(coalesce(sum(i.quantity) filter (where i.kind = 'sale'), 0),
                        coalesce(-sum(i.quantity) filter (where i.kind = 'return'), 0),
                        count(*) filter (where i.kind = 'canceled'),
                        count(*))                                                   as status
  from public.sales_orders o
  join public.sales_items i on i.store_id = o.store_id and i.order_id = o.id
 group by o.id;

alter table public.sales_orders enable row level security;
alter table public.sales_items enable row level security;
alter table public.sales_item_history enable row level security;

do $$
begin
  if (select r.rolbypassrls from pg_catalog.pg_roles r where r.rolname = current_user) then
    alter table public.sales_orders force row level security;
    alter table public.sales_items force row level security;
    alter table public.sales_item_history force row level security;
  end if;
end $$;

revoke all on public.sales_orders, public.sales_items, public.sales_item_history, public.sales_order_summary
  from public, anon, authenticated;
grant select on public.sales_orders, public.sales_items, public.sales_item_history, public.sales_order_summary to authenticated;
grant execute on function app.order_status(numeric, numeric, bigint, bigint) to authenticated, service_role;  -- view é security_invoker
create policy sales_orders_select on public.sales_orders for select to authenticated using (app.is_member(organization_id));
create policy sales_items_select on public.sales_items for select to authenticated using (app.is_member(organization_id));
create policy sales_item_history_select on public.sales_item_history for select to authenticated using (app.is_member(organization_id));
-- Sem INSERT/UPDATE/DELETE para authenticated: vendas só entram por app.commit_sales_import.
