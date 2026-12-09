-- 005_imports — importações, protocolo de blocos com hash verificável e staging (Etapa 1.4)
-- Especificação: gardd-etapa2-backend-database-revisao-2.1.md, Apêndice A.
-- O CSV original nunca é guardado: só os hashes dos blocos e as linhas normalizadas pelo servidor.
create table public.imports (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  store_id uuid not null,
  kind text not null check (kind in ('sales','posts')),
  status text not null default 'uploading'
    check (status in ('uploading','staged','awaiting_decision','completed','failed','superseded','rolled_back')),
  uploaded_by uuid references auth.users(id) on delete set null,
  idempotency_key uuid not null,
  file_name text not null check (char_length(file_name) between 1 and 255),
  file_size integer not null check (file_size between 1 and 10485760),
  hash_scheme text not null default 'gardd-chunked-sha256-v1' check (hash_scheme = 'gardd-chunked-sha256-v1'),
  hash_chain text not null check (hash_chain ~ '^[0-9a-f]{64}$'),   -- elo atual da cadeia (servidor)
  bytes_received integer not null default 0 check (bytes_received between 0 and file_size),
  next_seq integer not null default 0 check (next_seq >= 0),
  encoding text check (encoding in ('ascii','utf-8','windows-1252')),
  delimiter text check (delimiter in (';', ',', E'\t')),
  header_count integer check (header_count between 1 and 500),
  file_sha256 text check (file_sha256 ~ '^[0-9a-f]{64}$'),           -- só o servidor preenche
  client_hash_hint text check (client_hash_hint ~ '^[0-9a-f]{64}$'), -- nunca usado como prova
  mapping_sha256 text check (mapping_sha256 ~ '^[0-9a-f]{64}$'),
  core_version text not null check (char_length(core_version) between 1 and 20),
  column_map jsonb not null check (jsonb_typeof(column_map) = 'object'),
  unit_price boolean not null default false,
  pending_reasons text[] not null default '{}'
    check (pending_reasons <@ array['overlap','mapping_changed','possible_duplicate_posts']),
  replace_candidate_id uuid,
  replaces_import_id uuid,
  overlap_decision text check (overlap_decision in ('append','replace_period')),
  overlap_rows integer not null default 0 check (overlap_rows >= 0),
  overlap_rows_after_replace integer not null default 0 check (overlap_rows_after_replace >= 0),
  period_from date check (period_from between '2000-01-01' and '2100-12-31'),
  period_to date check (period_to between '2000-01-01' and '2100-12-31'),
  orderless_from date, orderless_to date,
  rows_total integer not null default 0 check (rows_total >= 0),
  rows_skipped integer not null default 0 check (rows_skipped >= 0),
  rows_duplicate integer not null default 0 check (rows_duplicate >= 0),
  rows_possible_duplicate integer not null default 0 check (rows_possible_duplicate >= 0),
  rows_returns integer not null default 0 check (rows_returns >= 0),
  rows_canceled integer not null default 0 check (rows_canceled >= 0),
  rows_inserted integer not null default 0 check (rows_inserted >= 0),
  rows_updated integer not null default 0 check (rows_updated >= 0),
  rows_reidentified integer not null default 0 check (rows_reidentified >= 0),
  rows_ambiguous integer not null default 0 check (rows_ambiguous >= 0),
  rows_deleted integer not null default 0 check (rows_deleted >= 0),
  total_amount numeric(14,2),
  error_code text check (error_code in ('file_too_large','too_many_rows','invalid_mapping','invalid_chunk',
      'no_valid_rows','duplicate_file','import_in_progress','hash_mismatch','correction_not_latest',
      'overlap_requires_decision','overlap_changed','canceled_by_user','timeout','internal')),
  error_detail text check (char_length(error_detail) <= 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  finished_at timestamptz,
  check (status in ('uploading','failed') or (file_sha256 is not null and mapping_sha256 is not null)),
  check (period_from is null or period_to is null or period_from <= period_to),
  check (replaces_import_id is null or replaces_import_id <> id),
  foreign key (store_id, organization_id) references public.stores(id, organization_id) on delete cascade,
  unique (store_id, id),
  foreign key (store_id, replaces_import_id) references public.imports(store_id, id),
  foreign key (store_id, replace_candidate_id) references public.imports(store_id, id)
);
create unique index imports_idempotency_uq on public.imports (store_id, idempotency_key);
create unique index imports_fingerprint_uq on public.imports (store_id, kind, file_sha256, mapping_sha256)
  where status in ('staged','awaiting_decision','completed');
create unique index imports_file_in_progress_uq on public.imports (store_id, kind, file_sha256)
  where status in ('staged','awaiting_decision');
create unique index imports_replaces_uq on public.imports (replaces_import_id) where replaces_import_id is not null;
create index imports_store_created_idx on public.imports (store_id, created_at desc);
create index imports_store_finished_idx on public.imports (store_id, kind, finished_at desc) where status = 'completed';
create index imports_active_idx on public.imports (updated_at) where status in ('uploading','staged','awaiting_decision');
create index imports_candidate_idx on public.imports (store_id, replace_candidate_id);
create trigger imports_touch before update on public.imports for each row execute function app.touch_updated_at();

create table app.import_chunks (
  import_id uuid not null references public.imports(id) on delete cascade,
  seq integer not null check (seq >= 0),
  byte_offset integer not null check (byte_offset >= 0),
  byte_length integer not null check (byte_length between 1 and 2097152),
  chunk_sha256 text not null check (chunk_sha256 ~ '^[0-9a-f]{64}$'),
  chain_sha256 text not null check (chain_sha256 ~ '^[0-9a-f]{64}$'),
  rows_total integer not null check (rows_total >= 0),
  rows_skipped integer not null check (rows_skipped >= 0),
  created_at timestamptz not null default now(),
  primary key (import_id, seq),
  unique (import_id, byte_offset)
);

create table app.import_staging_rows (       -- vendas normalizadas pelo servidor
  import_id uuid not null references public.imports(id) on delete cascade,
  n integer not null check (n >= 1),         -- nº da linha de dados no arquivo
  d date not null check (d between '2000-01-01' and '2100-12-31'),
  w date not null check (extract(isodow from w) = 1 and w <= d and d < w + 7),
  name text not null check (char_length(name) between 1 and 300),
  name_key text not null check (char_length(name_key) between 1 and 300),
  sku text check (sku is null or (char_length(sku) <= 80 and sku ~ '[A-Za-z0-9]')),
  sku_key text check (sku_key is null or char_length(sku_key) between 1 and 80),
  order_ref text check (order_ref is null or (char_length(order_ref) <= 80 and order_ref ~ '[A-Za-z0-9]' and order_ref !~ '^0+$')),
  order_key text check (order_key is null or char_length(order_key) between 1 and 80),
  q numeric(12,3) not null,
  up numeric(14,2) check (up is null or up >= 0),
  a numeric(14,2) not null,
  rq numeric(12,3) not null,                 -- quantidade/valor como vieram (paridade com dedupKey)
  ra numeric(14,2) not null,
  k text not null check (k in ('sale','return','canceled')),
  mv text not null check (mv in ('out','back')),
  st text check (char_length(st) <= 80),
  primary key (import_id, n),
  check ((sku is null) = (sku_key is null)),
  check ((order_ref is null) = (order_key is null)),
  check ((k = 'return') = (mv = 'back')),
  check (case k when 'sale' then q > 0 and a >= 0 when 'return' then q < 0 and a <= 0
                when 'canceled' then q > 0 and a >= 0 end)
);
create table app.import_staging_posts (      -- posts normalizados pelo servidor
  import_id uuid not null references public.imports(id) on delete cascade,
  n integer not null check (n >= 1),
  posted_on date not null check (posted_on between '2000-01-01' and '2100-12-31'),
  platform text not null default '' check (char_length(platform) <= 40),
  url text check (url is null or (char_length(url) <= 2048 and url ~* '^https?://')),
  url_key text check (url_key is null or char_length(url_key) <= 2048),
  caption text not null default '' check (char_length(caption) <= 5000),
  content_key text not null check (content_key ~ '^[0-9a-f]{64}$'),
  is_generic boolean not null default false,
  suggested_product_id uuid,
  suggested_confidence text check (suggested_confidence in ('alta','media')),
  primary key (import_id, n),
  check ((url is null) = (url_key is null))
);

alter table app.import_chunks enable row level security;
alter table app.import_staging_rows enable row level security;
alter table app.import_staging_posts enable row level security;

alter table public.imports enable row level security;

do $$
begin
  if (select r.rolbypassrls from pg_catalog.pg_roles r where r.rolname = current_user) then
    alter table public.imports force row level security;
    alter table app.import_chunks force row level security;
    alter table app.import_staging_rows force row level security;
    alter table app.import_staging_posts force row level security;
  end if;
end $$;

-- Staging e blocos: nenhum grant nem política (só as funções security definer leem e gravam).
revoke all on app.import_chunks, app.import_staging_rows, app.import_staging_posts from public, anon, authenticated;
revoke all on public.imports from public, anon, authenticated;
grant select on public.imports to authenticated;
create policy imports_select on public.imports for select to authenticated using (app.is_member(organization_id));
-- Sem INSERT/UPDATE/DELETE para authenticated: toda escrita passa pelas funções de servidor.

-- Servidor: cria a importação (idempotente por idempotency_key)
create function app.start_import(p_actor uuid, p_store uuid, p_kind text, p_file_name text, p_file_size integer,
    p_column_map jsonb, p_unit_price boolean, p_core_version text, p_idempotency_key uuid,
    p_client_hash_hint text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_org uuid; v_id uuid;
begin
  select s.organization_id into v_org from public.stores s where s.id = p_store;
  if v_org is null or not app.member_has_role(p_actor, v_org, array['owner','admin','analyst']) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select i.id into v_id from public.imports i where i.store_id = p_store and i.idempotency_key = p_idempotency_key;
  if found then return v_id; end if;                         -- repetição da mesma requisição
  if p_file_size > 10485760 then raise exception 'file_too_large' using errcode = '22023'; end if;
  if p_kind not in ('sales','posts') then raise exception 'invalid_kind' using errcode = '22023'; end if;
  if p_kind = 'sales' and not (p_column_map ?& array['date','product','value']) then
    raise exception 'invalid_mapping' using errcode = '22023';
  end if;
  if p_kind = 'posts' and not (p_column_map ?& array['date','caption']) then
    raise exception 'invalid_mapping' using errcode = '22023';
  end if;
  insert into public.imports (organization_id, store_id, kind, uploaded_by, idempotency_key, file_name, file_size,
                              hash_chain, core_version, column_map, unit_price, client_hash_hint)
  values (v_org, p_store, p_kind, p_actor, p_idempotency_key, p_file_name, p_file_size,
          encode(sha256(convert_to('gardd-chunked-sha256-v1:' || p_file_size::text, 'UTF8')), 'hex'),
          p_core_version, p_column_map, coalesce(p_unit_price, false), p_client_hash_hint)
  returning id into v_id;
  perform app.audit(p_actor, v_org, 'import_started', jsonb_build_object('import_id', v_id, 'kind', p_kind));
  return v_id;
end $$;

-- Servidor: registra um bloco já lido, hasheado e normalizado PELA EDGE FUNCTION
create function app.stage_import_chunk(p_actor uuid, p_import uuid, p_seq integer, p_offset integer, p_length integer,
    p_chunk_sha256 text, p_rows jsonb, p_rows_total integer, p_rows_skipped integer,
    p_encoding text, p_delimiter text, p_header_count integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_imp public.imports; v_prev app.import_chunks; v_chain text;
begin
  select * into v_imp from public.imports where id = p_import for update;
  if not found or v_imp.uploaded_by is distinct from p_actor
     or not app.member_has_role(p_actor, v_imp.organization_id, array['owner','admin','analyst']) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  -- repetição idempotente de um bloco já aceito
  select * into v_prev from app.import_chunks c where c.import_id = p_import and c.seq = p_seq;
  if found then
    if v_prev.chunk_sha256 = p_chunk_sha256 and v_prev.byte_offset = p_offset then
      return jsonb_build_object('next_seq', v_imp.next_seq, 'bytes_received', v_imp.bytes_received, 'repeated', true);
    end if;
    raise exception 'invalid_chunk' using errcode = '22023';
  end if;

  if v_imp.status <> 'uploading' or p_seq <> v_imp.next_seq or p_offset <> v_imp.bytes_received
     or p_offset + p_length > v_imp.file_size then
    raise exception 'invalid_chunk' using errcode = '22023';
  end if;
  if p_seq = 0 then
    update public.imports set encoding = p_encoding, delimiter = p_delimiter, header_count = p_header_count where id = p_import;
  elsif p_delimiter is distinct from v_imp.delimiter or p_header_count is distinct from v_imp.header_count then
    raise exception 'invalid_chunk' using errcode = '22023';
  elsif v_imp.encoding is distinct from p_encoding then
    if v_imp.encoding = 'ascii' then
      update public.imports set encoding = p_encoding where id = p_import;     -- ASCII é igual nas duas leituras
    elsif p_encoding <> 'ascii' then
      raise exception 'encoding_restart_required' using errcode = 'P0001';     -- ver app.restart_import_upload
    end if;
  end if;
  if v_imp.rows_total + p_rows_total > (case v_imp.kind when 'sales' then 100000 else 5000 end) then
    raise exception 'too_many_rows' using errcode = '22023';
  end if;

  v_chain := encode(sha256(decode(v_imp.hash_chain, 'hex') || decode(p_chunk_sha256, 'hex')), 'hex');

  if v_imp.kind = 'sales' then
    insert into app.import_staging_rows (import_id, n, d, w, name, name_key, sku, sku_key, order_ref, order_key,
                                         q, up, a, rq, ra, k, mv, st)
    select p_import, r.n, r.d, r.w, r.name, r.name_key, r.sku, r.sku_key, r.order_ref, r.order_key,
           r.q, r.up, r.a, r.rq, r.ra, r.k, r.mv, r.st
      from jsonb_to_recordset(p_rows) as r(n integer, d date, w date, name text, name_key text, sku text, sku_key text,
           order_ref text, order_key text, q numeric, up numeric, a numeric, rq numeric, ra numeric,
           k text, mv text, st text);
  else
    insert into app.import_staging_posts (import_id, n, posted_on, platform, url, url_key, caption, content_key,
                                          is_generic, suggested_product_id, suggested_confidence)
    select p_import, r.n, r.posted_on, r.platform, r.url, r.url_key, r.caption, r.content_key,
           coalesce(r.is_generic, false), r.suggested_product_id, r.suggested_confidence
      from jsonb_to_recordset(p_rows) as r(n integer, posted_on date, platform text, url text, url_key text,
           caption text, content_key text, is_generic boolean, suggested_product_id uuid, suggested_confidence text);
  end if;

  insert into app.import_chunks (import_id, seq, byte_offset, byte_length, chunk_sha256, chain_sha256, rows_total, rows_skipped)
  values (p_import, p_seq, p_offset, p_length, p_chunk_sha256, v_chain, p_rows_total, p_rows_skipped);
  update public.imports
     set hash_chain = v_chain, next_seq = p_seq + 1, bytes_received = p_offset + p_length,
         rows_total = rows_total + p_rows_total, rows_skipped = rows_skipped + p_rows_skipped
   where id = p_import;
  return jsonb_build_object('next_seq', p_seq + 1, 'bytes_received', p_offset + p_length, 'repeated', false);
end $$;

-- Servidor: recomeça o envio do bloco 0 com a codificação fixada (caso raro de UTF-8 → windows-1252)
create function app.restart_import_upload(p_actor uuid, p_import uuid, p_encoding text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_imp public.imports;
begin
  select * into v_imp from public.imports where id = p_import for update;
  if not found or v_imp.uploaded_by is distinct from p_actor
     or not app.member_has_role(p_actor, v_imp.organization_id, array['owner','admin','analyst']) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if v_imp.status <> 'uploading' then raise exception 'invalid_state' using errcode = '55000'; end if;
  if p_encoding is distinct from 'windows-1252' then raise exception 'invalid_encoding' using errcode = '22023'; end if;
  delete from app.import_chunks where import_id = p_import;
  delete from app.import_staging_rows where import_id = p_import;
  delete from app.import_staging_posts where import_id = p_import;
  update public.imports
     set next_seq = 0, bytes_received = 0, rows_total = 0, rows_skipped = 0, encoding = p_encoding,
         hash_chain = encode(sha256(convert_to('gardd-chunked-sha256-v1:' || file_size::text, 'UTF8')), 'hex')
   where id = p_import;
end $$;

-- Servidor: o que a Edge Function precisa para ler o próximo bloco (codificação, delimitador,
-- cabeçalho e mapeamento). Só para quem iniciou o envio e continua com papel de escrita.
create function app.import_upload_state(p_actor uuid, p_import uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('import_id', i.id, 'kind', i.kind, 'status', i.status, 'file_size', i.file_size,
           'next_seq', i.next_seq, 'bytes_received', i.bytes_received, 'encoding', i.encoding,
           'delimiter', i.delimiter, 'header_count', i.header_count, 'column_map', i.column_map,
           'unit_price', i.unit_price, 'rows_total', i.rows_total)
    from public.imports i
   where i.id = p_import and i.uploaded_by = p_actor
     and app.member_has_role(p_actor, i.organization_id, array['owner','admin','analyst']);
$$;
