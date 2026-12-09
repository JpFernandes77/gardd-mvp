-- 010_sales_import_pipeline — finalização, commit, desfazer, rollback e cancelamento de VENDAS (Etapa 1.4)
-- Parte de vendas do 010_import_pipeline da revisão 2.1. Ficam para as Etapas 1.5 e 1.6, em migrations
-- aditivas (create or replace): commit_posts_import, o ramo de posts de finalize/rollback, a checagem de
-- post_products antes de apagar produto órfão e o recálculo de weekly_insights.
create function app.import_summary(p_import uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select to_jsonb(i.*) - 'hash_chain' - 'client_hash_hint' - 'column_map' - 'idempotency_key'
    from public.imports i where i.id = p_import;
$$;

create function app.fail_import(p_import uuid, p_code text, p_detail text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  update public.imports set status = 'failed', error_code = p_code, error_detail = left(p_detail, 1000), finished_at = now()
   where id = p_import and status in ('uploading','staged','awaiting_decision');
  delete from app.import_chunks where import_id = p_import;
  delete from app.import_staging_rows where import_id = p_import;
  delete from app.import_staging_posts where import_id = p_import;
  return app.import_summary(p_import);
end $$;

-- Servidor: fecha o envio, fixa o hash calculado no servidor e detecta o que exige decisão
create function app.finalize_import_upload(p_actor uuid, p_import uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_imp public.imports;
  v_map text;
  v_cand uuid;
  v_reasons text[] := array[]::text[];
  v_overlap integer := 0;
  v_overlap_after integer := 0;
  v_from date; v_to date; v_ofrom date; v_oto date; v_rows integer;
begin
  select * into v_imp from public.imports where id = p_import for update;
  if not found or v_imp.uploaded_by is distinct from p_actor then raise exception 'forbidden' using errcode = '42501'; end if;
  if not app.member_has_role(p_actor, v_imp.organization_id, array['owner','admin','analyst']) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if v_imp.kind <> 'sales' then raise exception 'unsupported_kind' using errcode = '0A000'; end if;
  if v_imp.status <> 'uploading' then return app.import_summary(p_import); end if;             -- idempotente
  if v_imp.bytes_received <> v_imp.file_size then raise exception 'invalid_chunk' using errcode = '22023'; end if;
  if v_imp.client_hash_hint is not null and v_imp.client_hash_hint <> v_imp.hash_chain then
    return app.fail_import(p_import, 'hash_mismatch', 'O arquivo recebido não corresponde ao arquivo selecionado. Envie novamente.');
  end if;

  select count(*), min(d), max(d), min(d) filter (where order_key is null), max(d) filter (where order_key is null)
    into v_rows, v_from, v_to, v_ofrom, v_oto
    from app.import_staging_rows where import_id = p_import;
  if v_rows = 0 then return app.fail_import(p_import, 'no_valid_rows'); end if;

  v_map := encode(sha256(convert_to(jsonb_build_object('kind', v_imp.kind, 'column_map', v_imp.column_map,
             'unit_price', v_imp.unit_price, 'core_version', v_imp.core_version)::text, 'UTF8')), 'hex');
  begin
    update public.imports
       set status = 'staged', file_sha256 = hash_chain, mapping_sha256 = v_map,
           period_from = v_from, period_to = v_to, orderless_from = v_ofrom, orderless_to = v_oto
     where id = p_import;
  exception when unique_violation then
    if exists (select 1 from public.imports x where x.store_id = v_imp.store_id and x.kind = v_imp.kind
                 and x.file_sha256 = v_imp.hash_chain and x.mapping_sha256 = v_map and x.status = 'completed') then
      return app.fail_import(p_import, 'duplicate_file');
    end if;
    return app.fail_import(p_import, 'import_in_progress');
  end;

  select x.id into v_cand from public.imports x
   where x.store_id = v_imp.store_id and x.kind = 'sales' and x.status = 'completed'
     and x.file_sha256 = v_imp.hash_chain and x.mapping_sha256 <> v_map
   order by x.finished_at desc limit 1;
  if v_cand is not null then v_reasons := array_append(v_reasons, 'mapping_changed'); end if;
  if v_ofrom is not null then
    select count(*), count(*) filter (where i.first_import_id is distinct from v_cand)
      into v_overlap, v_overlap_after
      from public.sales_items i
     where i.store_id = v_imp.store_id and i.order_key is null and i.sale_date between v_ofrom and v_oto;
    if v_overlap > 0 then v_reasons := array_append(v_reasons, 'overlap'); end if;
  end if;

  update public.imports
     set pending_reasons = v_reasons, replace_candidate_id = v_cand, overlap_rows = v_overlap,
         overlap_rows_after_replace = v_overlap_after,
         status = case when cardinality(v_reasons) = 0 then 'staged' else 'awaiting_decision' end
   where id = p_import;
  return app.import_summary(p_import);
end $$;

-- Interna: desfaz os efeitos de uma importação de vendas (só chamada pela última importação concluída)
create function app.undo_sales_import(p_actor uuid, p_import uuid, p_by_import uuid, p_change_type text,
    out o_from date, out o_to date, out o_deleted integer, out o_restored integer)
language plpgsql security definer set search_path = '' as $$
declare v_store uuid; v_org uuid; v_n integer; v_log uuid;
begin
  if p_change_type not in ('deleted_by_correction','deleted_by_rollback') then
    raise exception 'invalid_change_type' using errcode = '22023';
  end if;
  select store_id, organization_id into v_store, v_org from public.imports where id = p_import;
  v_log := coalesce(p_by_import, p_import);

  select least(min(i.sale_date), (select min(h.old_sale_date) from public.sales_item_history h
                                   where h.store_id = v_store and h.import_id = p_import)),
         greatest(max(i.sale_date), (select max(h.old_sale_date) from public.sales_item_history h
                                      where h.store_id = v_store and h.import_id = p_import))
    into o_from, o_to
    from public.sales_items i
   where i.store_id = v_store and (i.first_import_id = p_import or i.last_import_id = p_import);

  -- a) linhas criadas pela importação: snapshot no histórico e exclusão
  insert into public.sales_item_history (organization_id, store_id, item_id, order_id, import_id, change_type,
      old_sale_date, old_product_id, old_quantity, old_unit_price, old_amount, old_kind, old_raw_status, old_item_key,
      old_row, changed_by)
  select v_org, v_store, i.id, i.order_id, v_log, p_change_type, i.sale_date, i.product_id, i.quantity, i.unit_price,
         i.amount, i.kind, i.raw_status, i.item_key, to_jsonb(i.*), p_actor
    from public.sales_items i where i.store_id = v_store and i.first_import_id = p_import;
  delete from public.sales_items i where i.store_id = v_store and i.first_import_id = p_import;
  get diagnostics o_deleted = row_count;

  -- b) linhas que a importação alterou: volta ao snapshot anterior
  with c as (
    select distinct on (h.item_id) h.item_id, h.old_row
      from public.sales_item_history h
     where h.store_id = v_store and h.import_id = p_import
       and h.change_type in ('update','reidentified') and h.item_id is not null
     order by h.item_id, h.id
  ), r as (
    select c.item_id, x.* from c cross join lateral jsonb_populate_record(null::public.sales_items, c.old_row) x
  ), u as (
    update public.sales_items i
       set order_id = r.order_id, product_id = r.product_id, last_import_id = r.last_import_id,
           item_key = r.item_key, name_key = r.name_key, occurrence = r.occurrence, name_occurrence = r.name_occurrence,
           sale_date = r.sale_date, week_start = r.week_start, kind = r.kind, quantity = r.quantity,
           unit_price = r.unit_price, amount = r.amount, raw_status = r.raw_status
      from r where i.id = r.item_id
    returning i.id, i.order_id
  )
  insert into public.sales_item_history (organization_id, store_id, item_id, order_id, import_id, change_type, changed_by)
  select v_org, v_store, u.id, u.order_id, v_log, 'restored_by_rollback', p_actor from u;
  get diagnostics o_restored = row_count;

  -- c) linhas que a importação excluiu ao substituir o período: reinseridas a partir do snapshot
  insert into public.sales_orders
  select (jsonb_populate_record(null::public.sales_orders, h.old_order)).*
    from public.sales_item_history h
   where h.store_id = v_store and h.import_id = p_import and h.change_type = 'deleted_by_replace' and h.old_order is not null
  on conflict do nothing;
  insert into public.sales_items
  select (jsonb_populate_record(null::public.sales_items, h.old_row)).*
    from public.sales_item_history h
   where h.store_id = v_store and h.import_id = p_import and h.change_type = 'deleted_by_replace'
  on conflict do nothing;
  get diagnostics v_n = row_count;
  o_restored := o_restored + v_n;

  -- d) pedidos e produtos criados pela importação que ficaram sem uso
  delete from public.sales_orders o
   where o.store_id = v_store and o.first_import_id = p_import
     and not exists (select 1 from public.sales_items i where i.store_id = o.store_id and i.order_id = o.id);
  delete from public.products p
   where p.store_id = v_store and p.first_import_id = p_import
     and not exists (select 1 from public.sales_items i where i.store_id = p.store_id and i.product_id = p.id);
  update public.sales_orders o set order_date = x.m
    from (select i.order_id, min(i.sale_date) m from public.sales_items i
           where i.store_id = v_store
             and i.order_id in (select h.order_id from public.sales_item_history h
                                 where h.store_id = v_store and h.import_id in (p_import, v_log))
           group by i.order_id) x
   where o.store_id = v_store and o.id = x.order_id and o.order_date <> x.m;
end $$;

-- Tabelas de trabalho do commit (uma cópia das linhas do staging com chaves, ocorrências e o casamento
-- com o banco). Só existem durante a transação do commit: são preenchidas e esvaziadas por ele.
create table app.import_work_rows (
  import_id uuid not null references public.imports(id) on delete cascade,
  n integer not null,
  d date not null, w date not null, name text not null, name_key text not null,
  sku text, sku_key text, order_ref text, order_key text,
  q numeric(12,3) not null, up numeric(14,2), a numeric(14,2) not null, rq numeric(12,3) not null, ra numeric(14,2) not null,
  k text not null, mv text not null, st text,
  item_key text not null,
  product_id uuid, order_id uuid, item_id uuid,
  dup boolean not null default false,
  occ integer, occn integer,
  action text not null default 'new' check (action in ('new','match','match_by_name','ambiguous')),
  primary key (import_id, n)
);
create index import_work_rows_name_idx on app.import_work_rows (import_id, order_key, name_key, mv);
create index import_work_rows_item_idx on app.import_work_rows (import_id, item_id);
create table app.import_work_pairs (
  import_id uuid not null references public.imports(id) on delete cascade,
  n integer not null,
  item_id uuid,
  order_key text not null, name_key text not null, mv text not null,
  fc bigint not null, dc bigint,
  sku_conflict boolean not null default false,
  primary key (import_id, n)
);
create index import_work_pairs_group_idx on app.import_work_pairs (import_id, order_key, name_key, mv);
alter table app.import_work_rows enable row level security;
alter table app.import_work_pairs enable row level security;
do $$
begin
  if (select r.rolbypassrls from pg_catalog.pg_roles r where r.rolname = current_user) then
    alter table app.import_work_rows force row level security;
    alter table app.import_work_pairs force row level security;
  end if;
end $$;
revoke all on app.import_work_rows, app.import_work_pairs from public, anon, authenticated;

-- Servidor: grava a importação de vendas numa única transação
create function app.commit_sales_import(p_actor uuid, p_import uuid, p_overlap_decision text default null,
    p_overlap_rows_seen integer default null, p_replace_import_id uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_imp public.imports; v_old public.imports;
  v_store uuid; v_org uuid;
  v_overlap integer := 0; v_n integer;
  v_del integer := 0; v_upd integer := 0; v_ins integer := 0; v_reid integer := 0; v_amb integer := 0; v_same integer := 0;
  v_undo record; v_big boolean; v_amb_orders jsonb;
begin
  if p_overlap_decision is not null and p_overlap_decision not in ('append','replace_period') then
    raise exception 'invalid_decision' using errcode = '22023';
  end if;
  select store_id into v_store from public.imports where id = p_import;
  if v_store is null then raise exception 'not_found' using errcode = 'P0002'; end if;
  perform pg_advisory_xact_lock(hashtextextended('store-import:' || v_store::text, 0));
  select * into v_imp from public.imports where id = p_import for update;
  v_org := v_imp.organization_id;
  -- uploaded_by fica nulo quando o autor é excluído: aí só owner/admin seguem
  if not app.member_has_role(p_actor, v_org, array['owner','admin','analyst'])
     or not (coalesce(v_imp.uploaded_by = p_actor, false) or app.member_has_role(p_actor, v_org, array['owner','admin'])) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if v_imp.status = 'completed' then return app.import_summary(p_import); end if;              -- idempotente
  if v_imp.kind <> 'sales' or v_imp.status not in ('staged','awaiting_decision') then
    raise exception 'invalid_state' using errcode = '55000';
  end if;
  if p_overlap_decision = 'replace_period' and not app.member_has_role(p_actor, v_org, array['owner','admin']) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  -- 1. correção de mapeamento: desfaz a importação anterior do mesmo arquivo
  if 'mapping_changed' = any (v_imp.pending_reasons) and p_replace_import_id is distinct from v_imp.replace_candidate_id then
    raise exception 'mapping_changed' using errcode = 'P0001', detail = v_imp.replace_candidate_id::text;
  end if;
  if p_replace_import_id is not null then
    select * into v_old from public.imports where id = p_replace_import_id for update;
    if not found or v_old.store_id <> v_store or v_old.kind <> 'sales' or v_old.status <> 'completed'
       or v_old.file_sha256 <> v_imp.file_sha256 then
      raise exception 'invalid_replacement' using errcode = '22023';
    end if;
    if not (app.member_has_role(p_actor, v_org, array['owner','admin']) or coalesce(v_old.uploaded_by = p_actor, false)) then
      raise exception 'forbidden' using errcode = '42501';
    end if;
    if exists (select 1 from public.imports x where x.store_id = v_store and x.kind = 'sales'
                 and x.status = 'completed' and x.finished_at > v_old.finished_at) then
      raise exception 'correction_not_latest' using errcode = 'P0001';
    end if;
    select * into v_undo from app.undo_sales_import(p_actor, p_replace_import_id, p_import, 'deleted_by_correction');
    v_del := v_undo.o_deleted;
    update public.imports set status = 'superseded' where id = p_replace_import_id;
  end if;

  -- 2. sobreposição de linhas sem número de pedido, recontada sob o lock da loja
  if v_imp.orderless_from is not null then
    select count(*) into v_overlap from public.sales_items i
     where i.store_id = v_store and i.order_key is null
       and i.sale_date between v_imp.orderless_from and v_imp.orderless_to;
    if v_overlap > 0 then
      if p_overlap_decision is null then
        raise exception 'overlap_requires_decision' using errcode = 'P0001', detail = v_overlap::text;
      end if;
      if p_overlap_rows_seen is distinct from v_overlap then
        raise exception 'overlap_changed' using errcode = 'P0001', detail = v_overlap::text;
      end if;
      if p_overlap_decision = 'replace_period' then
        if v_imp.orderless_to - v_imp.orderless_from > 400 then
          raise exception 'period_too_long' using errcode = '22023';
        end if;
        insert into public.sales_item_history (organization_id, store_id, item_id, order_id, import_id, change_type,
            old_sale_date, old_product_id, old_quantity, old_unit_price, old_amount, old_kind, old_raw_status, old_item_key,
            old_row, old_order, changed_by)
        select v_org, v_store, i.id, i.order_id, p_import, 'deleted_by_replace', i.sale_date, i.product_id, i.quantity,
               i.unit_price, i.amount, i.kind, i.raw_status, i.item_key, to_jsonb(i.*), to_jsonb(o.*), p_actor
          from public.sales_items i join public.sales_orders o on o.store_id = i.store_id and o.id = i.order_id
         where i.store_id = v_store and i.order_key is null
           and i.sale_date between v_imp.orderless_from and v_imp.orderless_to;
        get diagnostics v_n = row_count;
        delete from public.sales_orders o
         using public.sales_items i
         where i.store_id = v_store and i.order_id = o.id and o.store_id = v_store and i.order_key is null
           and i.sale_date between v_imp.orderless_from and v_imp.orderless_to;     -- cascade apaga o item
        v_del := v_del + v_n;
      end if;
    end if;
  end if;

  -- 3. tabela de trabalho com chaves, duplicatas do arquivo e ocorrências
  delete from app.import_work_pairs where import_id = p_import;
  delete from app.import_work_rows where import_id = p_import;
  insert into app.import_work_rows (import_id, n, d, w, name, name_key, sku, sku_key, order_ref, order_key, q, up, a, rq, ra,
                                    k, mv, st, item_key)
  select p_import, s.n, s.d, s.w, s.name, s.name_key, s.sku, s.sku_key, s.order_ref, s.order_key, s.q, s.up, s.a, s.rq, s.ra,
         s.k, s.mv, s.st,
         case when s.sku_key is not null then 's:' || s.sku_key else 'n:' || s.name_key end
    from app.import_staging_rows s where s.import_id = p_import;
  -- Tabelas recém-preenchidas não têm estatísticas; sem ANALYZE as junções abaixo viram varreduras
  -- completas (tempo quadrático). Medido na Etapa 1.4 com 100 mil linhas.
  analyze app.import_work_rows;

  update app.import_work_rows t set dup = true
    from (select n, row_number() over (partition by order_key, item_key, d, rq, ra, a, k order by n) rn
            from app.import_work_rows where import_id = p_import and order_key is not null) x
   where t.import_id = p_import and x.n = t.n and x.rn > 1;
  update app.import_work_rows t set occ = x.occ, occn = x.occn
    from (select n,
                 row_number() over (partition by order_key, item_key, mv order by n) occ,
                 row_number() over (partition by order_key, name_key, mv order by n) occn
            from app.import_work_rows where import_id = p_import and order_key is not null and not dup) x
   where t.import_id = p_import and x.n = t.n;

  -- 4. produtos: SKU primeiro; nome só entre produtos sem SKU
  insert into public.products (organization_id, store_id, sku, sku_key, name, name_key, first_import_id)
  select distinct on (sku_key) v_org, v_store, sku, sku_key, name, name_key, p_import
    from app.import_work_rows where import_id = p_import and sku_key is not null and not dup order by sku_key, n desc
  on conflict (store_id, sku_key) where sku_key is not null
  do update set name = excluded.name, name_key = excluded.name_key
     where products.name is distinct from excluded.name;
  insert into public.products (organization_id, store_id, name, name_key, first_import_id)
  select distinct on (name_key) v_org, v_store, name, name_key, p_import
    from app.import_work_rows where import_id = p_import and sku_key is null and not dup order by name_key, n desc
  on conflict (store_id, name_key) where sku_key is null do nothing;
  update app.import_work_rows t set product_id = p.id
    from public.products p
   where t.import_id = p_import and p.store_id = v_store
     and ((t.sku_key is not null and p.sku_key = t.sku_key)
       or (t.sku_key is null and p.sku_key is null and p.name_key = t.name_key));
  insert into public.product_aliases (organization_id, store_id, product_id, name, name_key, first_seen, last_seen)
  select v_org, v_store, product_id, max(name), name_key, min(d), max(d)
    from app.import_work_rows where import_id = p_import and not dup group by product_id, name_key
  on conflict (store_id, product_id, name_key)
  do update set first_seen = least(product_aliases.first_seen, excluded.first_seen),
                last_seen = greatest(product_aliases.last_seen, excluded.last_seen);

  -- 5. pedidos: com número (upsert) e avulsos (um por linha)
  insert into public.sales_orders (organization_id, store_id, order_ref, order_key, order_date, first_import_id)
  select v_org, v_store, min(order_ref), order_key, min(d), p_import
    from app.import_work_rows where import_id = p_import and order_key is not null and not dup group by order_key
  on conflict (store_id, order_key) where order_key is not null do nothing;
  update app.import_work_rows t set order_id = o.id
    from public.sales_orders o
   where t.import_id = p_import and t.order_key is not null and o.store_id = v_store and o.order_key = t.order_key;
  update app.import_work_rows set order_id = gen_random_uuid() where import_id = p_import and order_key is null;
  insert into public.sales_orders (id, organization_id, store_id, order_date, first_import_id)
  select order_id, v_org, v_store, d, p_import from app.import_work_rows where import_id = p_import and order_key is null;

  -- Importação grande: as estatísticas das tabelas ainda não refletem o que esta transação gravou, e as
  -- checagens de FK e os casamentos cairiam em varreduras completas.
  v_big := (select count(*) from app.import_work_rows where import_id = p_import) > 1000;
  if v_big then
    analyze app.import_work_rows;
    analyze public.products;
    analyze public.sales_orders;
  end if;

  -- 6a. casamento exato: (pedido, item, movimento, ocorrência)
  update app.import_work_rows t set item_id = i.id, action = 'match'
    from public.sales_items i
   where t.import_id = p_import and t.order_key is not null and not t.dup and i.store_id = v_store and i.order_key = t.order_key
     and i.item_key = t.item_key and i.movement = t.mv and i.occurrence = t.occ;

  -- 6b. casamento por nome dentro do pedido (exportação antiga sem SKU × nova com SKU)
  insert into app.import_work_pairs (import_id, n, item_id, order_key, name_key, mv, fc, dc, sku_conflict)
  with f as (
    select t.n, t.order_key, t.name_key, t.mv, t.sku_key,
           row_number() over (partition by t.order_key, t.name_key, t.mv order by t.occn) r,
           count(*) over (partition by t.order_key, t.name_key, t.mv) c
      from app.import_work_rows t where t.import_id = p_import and t.action = 'new' and t.order_key is not null and not t.dup
  ), db as (
    select i.id, i.order_key, i.name_key, i.movement, i.item_key,
           row_number() over (partition by i.order_key, i.name_key, i.movement order by i.name_occurrence, i.id) r,
           count(*) over (partition by i.order_key, i.name_key, i.movement) c
      from public.sales_items i
     where i.store_id = v_store and i.order_key is not null
       and exists (select 1 from f where f.order_key = i.order_key and f.name_key = i.name_key and f.mv = i.movement)
       and not exists (select 1 from app.import_work_rows t2 where t2.import_id = p_import and t2.item_id = i.id)
  )
  select p_import, f.n, db.id as item_id, f.order_key, f.name_key, f.mv, f.c as fc, db.c as dc,
         coalesce(db.item_key like 's:%' and f.sku_key is not null and db.item_key <> 's:' || f.sku_key, false) as sku_conflict
    from f left join db on db.order_key = f.order_key and db.name_key = f.name_key
                       and db.movement = f.mv and db.r = f.r;
  if v_big then analyze app.import_work_pairs; end if;

  with g as (
    select order_key, name_key, mv, bool_and(item_id is not null) all_paired, max(fc) fc, max(dc) dc,
           bool_or(sku_conflict) conflict
      from app.import_work_pairs where import_id = p_import group by order_key, name_key, mv
  )
  update app.import_work_rows t set item_id = p.item_id, action = 'match_by_name'
    from app.import_work_pairs p join g on g.order_key = p.order_key and g.name_key = p.name_key and g.mv = p.mv
   where t.import_id = p_import and p.import_id = p_import and t.n = p.n and g.all_paired and g.fc = g.dc and not g.conflict;

  update app.import_work_rows t set action = 'ambiguous'
    from app.import_work_pairs p
   where t.import_id = p_import and p.import_id = p_import and t.n = p.n and t.action = 'new'
     and exists (select 1 from app.import_work_pairs p2 where p2.import_id = p_import and p2.order_key = p.order_key and p2.name_key = p.name_key
                   and p2.mv = p.mv and p2.dc is not null);
  get diagnostics v_amb = row_count;

  -- 6c. identidade final das linhas casadas: produto só muda no upgrade sem SKU → com SKU
  update app.import_work_rows t set item_key = i.item_key, occ = i.occurrence
    from public.sales_items i
   where t.import_id = p_import and i.id = t.item_id and t.action = 'match_by_name' and t.sku_key is null and i.item_key like 's:%';
  update app.import_work_rows t set product_id = i.product_id
    from public.sales_items i
   where t.import_id = p_import and i.id = t.item_id and not (i.item_key like 'n:%' and t.item_key like 's:%');

  -- 7. alterações: histórico (com snapshot) e update
  insert into public.sales_item_history (organization_id, store_id, item_id, order_id, import_id, change_type,
      old_sale_date, new_sale_date, old_product_id, new_product_id, old_quantity, new_quantity,
      old_unit_price, new_unit_price, old_amount, new_amount, old_kind, new_kind, old_raw_status, new_raw_status,
      old_item_key, new_item_key, old_row, changed_by)
  select v_org, v_store, i.id, i.order_id, p_import,
         case when i.item_key <> t.item_key then 'reidentified' else 'update' end,
         i.sale_date, t.d, i.product_id, t.product_id, i.quantity, t.q, i.unit_price, t.up, i.amount, t.a,
         i.kind, t.k, i.raw_status, t.st, i.item_key, t.item_key, to_jsonb(i.*), p_actor
    from app.import_work_rows t join public.sales_items i on i.id = t.item_id
   where t.import_id = p_import and t.action in ('match','match_by_name')
     and (i.sale_date, i.product_id, i.quantity, i.unit_price, i.amount, i.kind, i.raw_status, i.item_key, i.name_key)
         is distinct from (t.d, t.product_id, t.q, t.up, t.a, t.k, t.st, t.item_key, t.name_key);

  update public.sales_items i
     set sale_date = t.d, week_start = t.w, product_id = t.product_id, item_key = t.item_key, name_key = t.name_key, occurrence = t.occ,
         name_occurrence = t.occn, quantity = t.q, unit_price = t.up, amount = t.a, kind = t.k, raw_status = t.st,
         last_import_id = p_import
    from app.import_work_rows t
   where t.import_id = p_import and i.id = t.item_id and t.action in ('match','match_by_name')
     and (i.sale_date, i.product_id, i.quantity, i.unit_price, i.amount, i.kind, i.raw_status, i.item_key, i.name_key)
         is distinct from (t.d, t.product_id, t.q, t.up, t.a, t.k, t.st, t.item_key, t.name_key);
  get diagnostics v_upd = row_count;
  select count(*) into v_reid from public.sales_item_history h
   where h.store_id = v_store and h.import_id = p_import and h.change_type = 'reidentified';
  select count(*) into v_same from app.import_work_rows where import_id = p_import and action in ('match','match_by_name') and not dup;
  v_same := v_same - v_upd;

  -- 8. inserções (com pedido sem correspondência, e todas as sem pedido)
  insert into public.sales_items (organization_id, store_id, order_id, product_id, first_import_id, last_import_id,
      order_key, item_key, name_key, movement, occurrence, name_occurrence, sale_date, week_start, kind,
      quantity, unit_price, amount, raw_status)
  select v_org, v_store, order_id, product_id, p_import, p_import, order_key, item_key, name_key, mv, occ, occn,
         d, w, k, q, up, a, st
    from app.import_work_rows where import_id = p_import and action = 'new' and not dup;
  get diagnostics v_ins = row_count;

  if v_big then analyze public.sales_items; end if;

  -- 9. datas dos pedidos e produtos órfãos
  update public.sales_orders o set order_date = x.m
    from (select i.order_id, min(i.sale_date) m from public.sales_items i
           where i.store_id = v_store and i.order_id in (select order_id from app.import_work_rows where import_id = p_import) group by i.order_id) x
   where o.store_id = v_store and o.id = x.order_id and o.order_date <> x.m;
  delete from public.products p
   where p.store_id = v_store and p.first_import_id = p_import
     and not exists (select 1 from public.sales_items i where i.store_id = p.store_id and i.product_id = p.id);


  -- 10. conclusão
  update public.imports
     set status = 'completed', finished_at = now(), overlap_decision = p_overlap_decision,
         replaces_import_id = p_replace_import_id, overlap_rows = v_overlap,
         rows_duplicate = (select count(*) from app.import_work_rows where import_id = p_import and dup) + v_same,
         rows_returns = (select count(*) from app.import_work_rows where import_id = p_import and not dup and action <> 'ambiguous' and k = 'return'),
         rows_canceled = (select count(*) from app.import_work_rows where import_id = p_import and not dup and action <> 'ambiguous' and k = 'canceled'),
         rows_inserted = v_ins, rows_updated = v_upd, rows_reidentified = v_reid, rows_ambiguous = v_amb,
         rows_deleted = v_del,
         total_amount = (select coalesce(sum(a), 0) from app.import_work_rows where import_id = p_import and not dup and action <> 'ambiguous' and k in ('sale','return'))
   where id = p_import;
  delete from app.import_staging_rows where import_id = p_import;
  delete from app.import_chunks where import_id = p_import;
  perform app.audit(p_actor, v_org, 'sales_import_committed', jsonb_build_object('import_id', p_import));
  select coalesce(jsonb_agg(distinct x.order_ref), '[]'::jsonb) into v_amb_orders
    from (select order_ref from app.import_work_rows where import_id = p_import and action = 'ambiguous' limit 20) x;
  delete from app.import_work_pairs where import_id = p_import;
  delete from app.import_work_rows where import_id = p_import;
  return app.import_summary(p_import) || jsonb_build_object('ambiguous_orders', v_amb_orders);
end $$;

-- Servidor: desfaz a última importação concluída de vendas da loja
create function app.rollback_import(p_actor uuid, p_import uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_imp public.imports; v_store uuid;
begin
  select store_id into v_store from public.imports where id = p_import;
  if v_store is null then raise exception 'not_found' using errcode = 'P0002'; end if;
  perform pg_advisory_xact_lock(hashtextextended('store-import:' || v_store::text, 0));
  select * into v_imp from public.imports where id = p_import for update;
  if not app.member_has_role(p_actor, v_imp.organization_id, array['owner','admin']) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if v_imp.status = 'rolled_back' then return app.import_summary(p_import); end if;            -- idempotente
  if v_imp.status <> 'completed' then raise exception 'invalid_state' using errcode = '55000'; end if;
  if exists (select 1 from public.imports x where x.store_id = v_store and x.kind = v_imp.kind
               and x.status = 'completed' and x.finished_at > v_imp.finished_at) then
    raise exception 'correction_not_latest' using errcode = 'P0001';
  end if;
  if v_imp.kind <> 'sales' then raise exception 'unsupported_kind' using errcode = '0A000'; end if;
  -- Desfazer uma correção de mapeamento apagaria as vendas corrigidas sem trazer de volta as originais.
  if v_imp.replaces_import_id is not null then
    raise exception 'correction_rollback_blocked' using errcode = 'P0001';
  end if;
  perform app.undo_sales_import(p_actor, p_import, null, 'deleted_by_rollback');
  update public.imports set status = 'rolled_back', finished_at = now() where id = p_import;
  perform app.audit(p_actor, v_imp.organization_id, 'import_rolled_back', jsonb_build_object('import_id', p_import));
  return app.import_summary(p_import);
end $$;

-- Servidor: usuário desiste na tela de decisão (ou fecha o envio)
create function app.cancel_import(p_actor uuid, p_import uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_imp public.imports;
begin
  select * into v_imp from public.imports where id = p_import for update;
  if not found or not app.member_has_role(p_actor, v_imp.organization_id, array['owner','admin','analyst'])
     or not (coalesce(v_imp.uploaded_by = p_actor, false)
             or app.member_has_role(p_actor, v_imp.organization_id, array['owner','admin'])) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return app.fail_import(p_import, 'canceled_by_user');
end $$;
