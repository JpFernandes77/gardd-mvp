-- Etapa 1.4: importações, produtos e vendas — RLS, privilégios, FKs compostas, commit atômico e rollback.
begin;
\ir _helpers.psql
select plan(72);

select tests.create_user('dona', 'dona@loja-um.test');
select tests.create_user('gerente', 'gerente@loja-um.test');
select tests.create_user('analista', 'analista@loja-um.test');
select tests.create_user('leitor', 'leitor@loja-um.test');
select tests.create_user('dono2', 'dono@loja-dois.test');
select tests.create_org('org1', tests.id('dona'));
select tests.create_org('org2', tests.id('dono2'));
select tests.add_member(tests.id('org1'), tests.id('gerente'), 'admin');
select tests.add_member(tests.id('org1'), tests.id('analista'), 'analyst');
select tests.add_member(tests.id('org1'), tests.id('leitor'), 'viewer');
insert into public.stores (organization_id, name) values (tests.id('org1'), 'Loja Um'), (tests.id('org2'), 'Loja Dois');
select tests.remember('loja1', (select id from public.stores where organization_id = tests.id('org1')));
select tests.remember('loja2', (select id from public.stores where organization_id = tests.id('org2')));

-- Envia um "arquivo" de um bloco só, como a Edge Function faria (linhas já normalizadas pelo servidor).
create function tests.stage(p_name text, p_actor text, p_store text, p_rows jsonb, p_map jsonb default '{"date":1,"product":3,"value":5}')
returns uuid language plpgsql set search_path = '' as $$
declare v_id uuid; v_size integer := 100 + (select count(*) from tests.ids);
begin
  v_id := app.start_import(tests.id(p_actor), tests.id(p_store), 'sales', p_name || '.csv', v_size, p_map, false, '1.4.0', gen_random_uuid(), null);
  perform app.stage_import_chunk(tests.id(p_actor), v_id, 0, 0, v_size, tests.token_hash(p_name), p_rows,
                                 jsonb_array_length(p_rows), 0, 'utf-8', ';', 7);
  perform app.finalize_import_upload(tests.id(p_actor), v_id);
  return tests.remember(p_name, v_id);
end $$;
create function tests.linha(n int, d date, name text, sku text, ord text, q numeric, a numeric, k text default 'sale', st text default null)
returns jsonb language sql set search_path = '' as $$
  select jsonb_build_object('n', n, 'd', d, 'w', date_trunc('week', d)::date, 'name', name, 'name_key', lower(name),
    'sku', sku, 'sku_key', lower(sku), 'order_ref', ord, 'order_key', lower(ord), 'q', q, 'up', abs(a / q), 'a', a,
    'rq', abs(q), 'ra', abs(a), 'k', k, 'mv', case k when 'return' then 'back' else 'out' end, 'st', st);
$$;

-- 1. Importação e commit
select tests.stage('imp1', 'analista', 'loja1', jsonb_build_array(
  tests.linha(1, '2026-11-02', 'Camiseta', 'CAM-P', '100', 2, 100, 'sale', 'Atendido'),
  tests.linha(2, '2026-11-02', 'Boné', 'BON-1', '100', 1, 40, 'sale', 'Atendido'),
  tests.linha(3, '2026-11-03', 'Camiseta', 'CAM-P', '100', -1, -50, 'return', 'Devolvido'),
  tests.linha(4, '2026-11-04', 'Caneca', null, null, 1, 30),
  tests.linha(5, '2026-11-04', 'Caneca', null, null, 1, 30),
  tests.linha(6, '2026-11-05', 'Boné', 'BON-1', '101', 1, 40, 'canceled', 'Cancelado')));
select is((select status from public.imports where id = tests.id('imp1')), 'staged', 'finalize deixa a importação pronta');
select is((select file_sha256 = hash_chain and file_sha256 = encode(sha256(decode(encode(sha256(convert_to(
            'gardd-chunked-sha256-v1:' || file_size, 'UTF8')), 'hex'), 'hex') || decode(tests.token_hash('imp1'), 'hex')), 'hex')
            from public.imports where id = tests.id('imp1')), true, 'file_sha256 = cadeia calculada no banco (gardd-chunked-sha256-v1)');
select throws_ok($$ select app.commit_sales_import(tests.id('leitor'), tests.id('imp1')) $$, '42501', 'forbidden', 'viewer não grava');
select throws_ok($$ select app.commit_sales_import(tests.id('dono2'), tests.id('imp1')) $$, '42501', 'forbidden', 'outra organização não grava');
select is((app.commit_sales_import(tests.id('analista'), tests.id('imp1')))->>'status', 'completed', 'analyst grava a própria importação');
select is((select count(*) from public.sales_items where store_id = tests.id('loja1')), 6::bigint, '6 itens (compras idênticas sem pedido mantidas)');
select is((select sum(amount) from public.sales_items where store_id = tests.id('loja1') and kind in ('sale','return')), 150.00, 'receita líquida');
select is((select count(*) from public.sales_orders where store_id = tests.id('loja1')), 4::bigint, '2 pedidos com número e 2 avulsos');
select is((select count(*) from public.products where store_id = tests.id('loja1')), 3::bigint, '3 produtos');
select is((select status from public.sales_order_summary where order_ref = '100'), 'partially_returned', 'status derivado do pedido 100');
select is((select status from public.sales_order_summary where order_ref = '101'), 'canceled', 'status derivado do pedido 101');
select is_empty($$ select 1 from app.import_staging_rows where import_id = tests.id('imp1')
                   union all select 1 from app.import_chunks where import_id = tests.id('imp1')
                   union all select 1 from app.import_work_rows where import_id = tests.id('imp1')
                   union all select 1 from app.import_work_pairs where import_id = tests.id('imp1') $$,
                'staging, blocos e tabelas de trabalho ficam vazios depois do commit');
select is((app.commit_sales_import(tests.id('analista'), tests.id('imp1')))->>'rows_inserted', '6', 'commit repetido é idempotente');
select is((select count(*) from public.sales_items where store_id = tests.id('loja1')), 6::bigint, 'e não duplica');
select throws_ok($$ select app.commit_sales_import(tests.id('dono2'), tests.id('imp1')) $$, '42501', 'forbidden',
                 'commit repetido não devolve o resumo a outra organização');

-- 2. order_status (função pura)
select is(app.order_status(2, 0, 0, 1), 'sale', 'order_status: venda');
select is(app.order_status(2, 1, 0, 2), 'partially_returned', 'order_status: devolução parcial');
select is(app.order_status(2, 2, 0, 2), 'returned', 'order_status: devolução total');
select is(app.order_status(0, 1, 0, 1), 'return_only', 'order_status: só devolução');
select is(app.order_status(0, 0, 2, 2), 'canceled', 'order_status: cancelado');
select is(app.order_status(1, 0, 1, 2), 'partially_canceled', 'order_status: cancelamento parcial');
select is(app.order_status(1, 0, 3, 2), null, 'order_status: entrada inconsistente');

-- 3. Restrições e FKs compostas (dono do banco tentando gravar dados inconsistentes)
select throws_ok($$ insert into public.products (organization_id, store_id, name, name_key) values (tests.id('org2'), tests.id('loja1'), 'X', 'x') $$,
                 '23503', null, 'produto não pode ter loja de uma organização e organization_id de outra');
select throws_ok($$ insert into public.sales_items (organization_id, store_id, order_id, product_id, first_import_id, last_import_id,
                      item_key, name_key, movement, sale_date, week_start, kind, quantity, amount)
                    select tests.id('org2'), tests.id('loja2'), o.id, i.product_id, tests.id('imp1'), tests.id('imp1'),
                           'n:x', 'x', 'out', '2026-11-02', '2026-11-02', 'sale', 1, 1
                      from public.sales_items i join public.sales_orders o on o.id = i.order_id limit 1 $$,
                 '23503', null, 'item da loja 2 não pode apontar para pedido, produto ou importação da loja 1');
select throws_ok($$ update public.sales_items set quantity = 1 where kind = 'return' $$, '23514', null, 'devolução exige quantidade e valor negativos');
select throws_ok($$ update public.sales_items set quantity = -1 where kind = 'sale' $$, '23514', null, 'venda exige quantidade positiva');
select throws_ok($$ update public.sales_items set movement = 'back' where kind = 'sale' $$, '23514', null, 'movimento coerente com o tipo');
select throws_ok($$ insert into public.products (organization_id, store_id, sku, sku_key, name, name_key)
                    values (tests.id('org1'), tests.id('loja1'), 'cam-p', 'cam-p', 'Outra', 'outra') $$, '23505', null, 'SKU único por loja');
select throws_ok($$ insert into public.products (organization_id, store_id, name, name_key)
                    values (tests.id('org1'), tests.id('loja1'), 'CANECA', 'caneca') $$, '23505', null, 'nome único entre produtos sem SKU');
select lives_ok($$ insert into public.products (organization_id, store_id, sku, sku_key, name, name_key)
                   values (tests.id('org1'), tests.id('loja1'), 'CAN-2', 'can-2', 'Caneca', 'caneca') $$,
                'mesmo nome com SKU diferente é outro produto');
select throws_ok($$ delete from public.products where sku_key = 'cam-p' $$, '23503', null, 'produto com vendas não pode ser apagado');
delete from public.products where sku_key = 'can-2';

-- 4. RLS e privilégios
select tests.authenticate_as('leitor');
select is((select count(*) from public.sales_items), 6::bigint, 'viewer lê os itens da própria organização');
select is((select count(*) from public.imports), 1::bigint, 'viewer lê as importações');
select is((select count(*) from public.sales_order_summary), 4::bigint, 'viewer lê o resumo dos pedidos');
select tests.authenticate_as('dono2');
select is_empty($$ select 1 from public.imports union all select 1 from public.products union all select 1 from public.product_aliases
                   union all select 1 from public.sales_orders union all select 1 from public.sales_items
                   union all select 1 from public.sales_item_history union all select 1 from public.sales_order_summary $$,
                'outra organização não vê importações, produtos, pedidos, itens nem histórico');
select tests.authenticate_as('dona');
select throws_ok($$ insert into public.sales_items (organization_id, store_id, order_id, product_id, first_import_id, last_import_id,
                      item_key, name_key, movement, sale_date, week_start, kind, quantity, amount)
                    select organization_id, store_id, order_id, product_id, first_import_id, last_import_id, 'n:y', 'y', 'out',
                           sale_date, week_start, 'sale', 1, 999 from public.sales_items limit 1 $$, '42501', null, 'owner não insere vendas direto');
select throws_ok($$ update public.sales_items set amount = 0 $$, '42501', null, 'owner não altera vendas direto');
select throws_ok($$ delete from public.sales_items $$, '42501', null, 'owner não apaga vendas direto');
select throws_ok($$ delete from public.sales_orders $$, '42501', null, 'nem pedidos');
select throws_ok($$ update public.imports set status = 'completed' $$, '42501', null, 'nem altera importações');
select throws_ok($$ insert into public.products (organization_id, store_id, name, name_key) values (tests.id('org1'), tests.id('loja1'), 'Z', 'z') $$,
                 '42501', null, 'nem cria produtos');
select throws_ok($$ update public.products set sku_key = 'x' $$, '42501', null, 'identidade do produto é imutável pela API');
select throws_ok($$ select 1 from app.import_staging_rows $$, '42501', null, 'staging não é acessível');
select throws_ok($$ select 1 from app.import_chunks $$, '42501', null, 'blocos não são acessíveis');
select throws_ok($$ select app.commit_sales_import(tests.id('dona'), tests.id('imp1')) $$, '42501', null, 'authenticated não executa o commit');
select throws_ok($$ select public.srv_commit_sales_import(tests.id('dona'), tests.id('imp1'), null, null, null) $$, '42501', null,
                 'nem os wrappers srv_*');
select throws_ok($$ select public.srv_start_import(tests.id('dona'), tests.id('loja1'), 'sales', 'x.csv', 10, '{"date":0,"product":1,"value":2}', false, '1', gen_random_uuid(), null) $$,
                 '42501', null, 'nem srv_start_import');
select tests.authenticate_as('analista');
select isnt_empty($$ update public.products set name = 'Caneca Branca' where name_key = 'caneca' returning 1 $$, 'analyst renomeia produto');
select tests.authenticate_as('leitor');
select is_empty($$ update public.products set name = 'X' returning 1 $$, 'viewer não renomeia produto');
select tests.as_anon();
select throws_ok($$ select 1 from public.sales_items $$, '42501', null, 'anon não lê vendas');
select throws_ok($$ select 1 from public.imports $$, '42501', null, 'anon não lê importações');
select throws_ok($$ select 1 from public.sales_order_summary $$, '42501', null, 'anon não lê o resumo de pedidos');
select tests.as_postgres();
select is_empty($$ select p.proname from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'srv\_%'
                    and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute')
                         or not has_function_privilege('service_role', p.oid, 'execute')) $$,
                'wrappers srv_*: só service_role executa');

-- 5. Atomicidade: uma falha no meio do commit desfaz tudo
select tests.stage('imp2', 'gerente', 'loja1', jsonb_build_array(
  tests.linha(1, '2025-01-01', 'Produto Novo', null, null, 1, 10), tests.linha(2, '2026-11-04', 'Outro Novo', null, null, 1, 10)));
select is((select status || '/' || overlap_rows from public.imports where id = tests.id('imp2')), 'awaiting_decision/2', 'sobreposição detectada');
select throws_ok($$ select app.commit_sales_import(tests.id('gerente'), tests.id('imp2'), 'replace_period', 2) $$, '22023', 'period_too_long',
                 'falha depois de o commit começar');
select is((select count(*) || '/' || (select count(*) from public.products where store_id = tests.id('loja1')) || '/' ||
                  (select count(*) from public.sales_item_history) from public.sales_items where store_id = tests.id('loja1')),
          '6/3/0', 'itens, produtos e histórico inalterados');
select is((app.cancel_import(tests.id('gerente'), tests.id('imp2')))->>'error_code', 'canceled_by_user', 'cancelamento registra o estado final');
select is_empty($$ select 1 from app.import_staging_rows where import_id = tests.id('imp2') $$, 'e limpa o staging');

-- 6. Rollback integral
select throws_ok($$ select app.rollback_import(tests.id('analista'), tests.id('imp1')) $$, '42501', 'forbidden', 'analyst não desfaz');
select is((app.rollback_import(tests.id('dona'), tests.id('imp1')))->>'status', 'rolled_back', 'owner desfaz a última importação');
select is((select count(*) || '/' || (select count(*) from public.sales_orders where store_id = tests.id('loja1')) || '/' ||
                  (select count(*) from public.products where store_id = tests.id('loja1')) from public.sales_items where store_id = tests.id('loja1')),
          '0/0/0', 'itens, pedidos e produtos da importação removidos');

select throws_ok($$ select app.rollback_import(tests.id('dono2'), tests.id('imp1')) $$, '42501', 'forbidden',
                 'rollback repetido não devolve o resumo a outra organização');

-- 7. Autor excluído ou sem acesso
select tests.create_user('ana2', 'ana@loja-dois.test');
select tests.create_user('ana3', 'bia@loja-dois.test');
select tests.add_member(tests.id('org2'), tests.id('ana2'), 'analyst');
select tests.add_member(tests.id('org2'), tests.id('ana3'), 'analyst');
select tests.stage('orfa', 'ana2', 'loja2', jsonb_build_array(tests.linha(1, '2026-09-01', 'Lápis', 'LAP-1', '900', 1, 5)));
update public.imports set uploaded_by = null where id = tests.id('orfa');
select throws_ok($$ select app.commit_sales_import(tests.id('ana3'), tests.id('orfa')) $$, '42501', 'forbidden',
                 'importação sem autor: outro analyst não grava');
select throws_ok($$ select app.cancel_import(tests.id('ana3'), tests.id('orfa')) $$, '42501', 'forbidden', 'nem cancela');
select app.cancel_import(tests.id('dono2'), tests.id('orfa'));
select tests.stage('ex', 'ana2', 'loja2', jsonb_build_array(tests.linha(1, '2026-09-01', 'Lápis', 'LAP-1', '901', 1, 5)));
delete from public.organization_members where user_id = tests.id('ana2');
select throws_ok($$ select app.cancel_import(tests.id('ana2'), tests.id('ex')) $$, '42501', 'forbidden',
                 'autor que perdeu o acesso não cancela o envio');
select app.cancel_import(tests.id('dono2'), tests.id('ex'));

-- 8. Renomeação, ambiguidade, preço unitário arredondado e data do pedido no rollback
select tests.stage('r1', 'dono2', 'loja2', jsonb_build_array(
  tests.linha(1, '2026-10-01', 'Camisa Azul', 'CA-1', '200', 1, 50),
  tests.linha(2, '2026-10-01', 'Meia', 'M-1', '300', 1, 10),
  tests.linha(3, '2026-10-01', 'Meia', 'M-2', '300', 1, 12),
  tests.linha(4, '2026-10-01', 'Fita', 'F-1', '500', 1000, 10001) || '{"ra": 10.00}',
  tests.linha(5, '2026-10-01', 'Fita', 'F-1', '500', 1000, 10004) || '{"ra": 10.00}',
  tests.linha(6, '2026-10-10', 'Cinto', 'CI-1', '400', 1, 20)));
select is((app.commit_sales_import(tests.id('dono2'), tests.id('r1')))->>'rows_inserted', '6',
          'mesmo preço unitário arredondado com totais diferentes não é duplicata');
select tests.stage('r2', 'dono2', 'loja2', jsonb_build_array(tests.linha(1, '2026-10-01', 'Camisa Azul Marinho', 'CA-1', '200', 1, 50)));
select app.commit_sales_import(tests.id('dono2'), tests.id('r2'));
select tests.stage('r3', 'dono2', 'loja2', jsonb_build_array(
  tests.linha(1, '2026-10-01', 'Camisa Azul Marinho', null, '200', 1, 50),
  tests.linha(2, '2026-10-01', 'Meia', null, '300', 1, 10)));
select is((app.commit_sales_import(tests.id('dono2'), tests.id('r3')))->>'rows_ambiguous', '1', 'linha ambígua não é gravada');
select is((select total_amount from public.imports where id = tests.id('r3')), 50.00, 'e fica fora da receita do resumo');
select is((select count(*) from public.sales_items where store_id = tests.id('loja2') and order_key = '200'), 1::bigint,
          'produto renomeado: a exportação sem SKU casa pelo nome novo e não duplica');
select tests.stage('r4', 'dono2', 'loja2', jsonb_build_array(tests.linha(1, '2026-10-05', 'Bolsa', 'BO-1', '400', 1, 80)));
select app.commit_sales_import(tests.id('dono2'), tests.id('r4'));
select app.rollback_import(tests.id('dono2'), tests.id('r4'));
select is((select order_date from public.sales_orders where store_id = tests.id('loja2') and order_key = '400'), '2026-10-10'::date,
          'rollback devolve o pedido à data do item que restou');

-- 9. Correção de mapeamento não pode ser desfeita
select tests.stage('c1', 'dono2', 'loja2', jsonb_build_array(tests.linha(1, '2026-08-01', 'Régua', 'RG-1', '700', 2, 10)));
select app.commit_sales_import(tests.id('dono2'), tests.id('c1'));
create function tests.stage_same(p_name text, p_like text, p_rows jsonb) returns uuid language plpgsql set search_path = '' as $$
declare v_id uuid; v_size integer := (select file_size from public.imports where id = tests.id(p_like));
begin
  v_id := app.start_import(tests.id('dono2'), tests.id('loja2'), 'sales', p_name || '.csv', v_size, '{"date":1,"product":3,"value":5}', true, '1.4.0', gen_random_uuid(), null);
  perform app.stage_import_chunk(tests.id('dono2'), v_id, 0, 0, v_size, tests.token_hash(p_like), p_rows, jsonb_array_length(p_rows), 0, 'utf-8', ';', 7);
  perform app.finalize_import_upload(tests.id('dono2'), v_id);
  return tests.remember(p_name, v_id);
end $$;
select tests.stage_same('c2', 'c1', jsonb_build_array(tests.linha(1, '2026-08-01', 'Régua', 'RG-1', '700', 2, 20)));
select app.commit_sales_import(tests.id('dono2'), tests.id('c2'), null, null, tests.id('c1'));
select throws_ok($$ select app.rollback_import(tests.id('dono2'), tests.id('c2')) $$, 'P0001', 'correction_rollback_blocked',
                 'rollback de uma correção de mapeamento é bloqueado no banco');
select is((select sum(amount) from public.sales_items where store_id = tests.id('loja2') and order_key = '700'), 20.00,
          'e as vendas corrigidas continuam na loja');

select * from finish();
rollback;
