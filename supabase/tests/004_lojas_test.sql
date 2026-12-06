-- Lojas: criação por owner/admin, nome único, restrições, isolamento entre organizações e anon.
begin;
\ir _helpers.psql
select plan(26);

select tests.create_user('dona', 'dona@loja-um.test');
select tests.create_user('gerente', 'gerente@loja-um.test');
select tests.create_user('analista', 'analista@loja-um.test');
select tests.create_user('leitor', 'leitor@loja-um.test');
select tests.create_user('estranho', 'estranho@fora.test');
select tests.create_user('dono2', 'dono@loja-dois.test');
select tests.create_org('org1', tests.id('dona'));
select tests.create_org('org2', tests.id('dono2'));
select tests.add_member(tests.id('org1'), tests.id('gerente'), 'admin');
select tests.add_member(tests.id('org1'), tests.id('analista'), 'analyst');
select tests.add_member(tests.id('org1'), tests.id('leitor'), 'viewer');

-- 1. Criação
select tests.authenticate_as('dona');
select lives_ok($$ insert into public.stores (organization_id, name, platform)
                   values (tests.id('org1'), 'Loja Centro', 'bling') $$, 'owner cria loja');
select tests.as_postgres();
select tests.remember('loja1', (select id from public.stores where organization_id = tests.id('org1') and name = 'Loja Centro'));
select is((select currency from public.stores where id = tests.id('loja1')), 'BRL', 'moeda padrão BRL');
select tests.authenticate_as('gerente');
select lives_ok($$ insert into public.stores (organization_id, name) values (tests.id('org1'), 'Loja Online') $$,
                'admin cria loja (plataforma opcional)');
select tests.authenticate_as('analista');
select throws_ok($$ insert into public.stores (organization_id, name) values (tests.id('org1'), 'Loja A') $$, '42501', null,
                 'analyst não cria loja');
select tests.authenticate_as('leitor');
select throws_ok($$ insert into public.stores (organization_id, name) values (tests.id('org1'), 'Loja V') $$, '42501', null,
                 'viewer não cria loja');
select tests.authenticate_as('estranho');
select throws_ok($$ insert into public.stores (organization_id, name) values (tests.id('org1'), 'Loja X') $$, '42501', null,
                 'quem não é membro não cria loja');
select tests.authenticate_as('dona');
select throws_ok($$ insert into public.stores (organization_id, name) values (tests.id('org2'), 'Loja Intrusa') $$, '42501', null,
                 'owner da org1 não cria loja na org2');
select throws_ok($$ insert into public.stores (id, organization_id, name) values (gen_random_uuid(), tests.id('org1'), 'Com id') $$,
                 '42501', null, 'o id da loja não é escolhido pelo cliente');

-- 2. Restrições
select throws_ok($$ insert into public.stores (organization_id, name) values (tests.id('org1'), '  loja CENTRO ') $$, '23505', null,
                 'nome único por organização, ignorando maiúsculas e espaços externos');
select throws_ok($$ insert into public.stores (organization_id, name, platform) values (tests.id('org1'), 'Loja P', 'amazon') $$,
                 '23514', null, 'plataforma fora da lista é recusada');
select lives_ok($$ insert into public.stores (organization_id, name, platform) values
                   (tests.id('org1'), 'Loja N', 'nuvemshop'), (tests.id('org1'), 'Loja S', 'shopify'),
                   (tests.id('org1'), 'Loja T', 'tray'), (tests.id('org1'), 'Loja O', 'outra') $$,
                'plataformas bling/nuvemshop/shopify/tray/outra aceitas');
select throws_ok($$ insert into public.stores (organization_id, name, currency) values (tests.id('org1'), 'Loja M', 'brl') $$,
                 '23514', null, 'moeda em 3 letras maiúsculas');
select throws_ok($$ insert into public.stores (organization_id, name) values (tests.id('org1'), '   ') $$, '23514', null,
                 'nome vazio é recusado');
select tests.authenticate_as('dono2');
select lives_ok($$ insert into public.stores (organization_id, name) values (tests.id('org2'), 'Loja Centro') $$,
                'o mesmo nome é permitido em outra organização');

-- 3. Leitura e isolamento
select tests.authenticate_as('leitor');
select is((select count(*) from public.stores), 6::bigint, 'viewer vê as 6 lojas da própria organização');
select tests.authenticate_as('dono2');
select is((select count(*) from public.stores where organization_id <> tests.id('org2')), 0::bigint, 'org2 não vê lojas da org1');
select tests.authenticate_as('estranho');
select is_empty($$ select 1 from public.stores $$, 'quem não é membro não vê lojas');

-- 4. Alteração
select tests.authenticate_as('gerente');
select isnt_empty($$ update public.stores set name = 'Loja Centro SP' where id = tests.id('loja1') returning 1 $$, 'admin renomeia loja');
select throws_ok($$ update public.stores set organization_id = tests.id('org2') where id = tests.id('loja1') $$, '42501', null,
                 'não é possível mover a loja para outra organização');
select tests.authenticate_as('analista');
select is_empty($$ update public.stores set name = 'X' where id = tests.id('loja1') returning 1 $$, 'analyst não altera loja');
select tests.authenticate_as('dono2');
select is_empty($$ update public.stores set name = 'X' where id = tests.id('loja1') returning 1 $$, 'outra organização não altera loja');
select tests.authenticate_as('dona');
select throws_ok($$ delete from public.stores where id = tests.id('loja1') $$, '42501', null,
                 'DELETE direto é proibido (exclusão será app.delete_store)');

-- 5. Estrutura para as FKs compostas e cascade
select tests.as_postgres();
select ok(exists (select 1 from pg_constraint where conrelid = 'public.stores'::regclass and contype = 'u'
                   and conkey::int[] @> array[1,2] and array_length(conkey, 1) = 2),
          'unique (id, organization_id) existe para as FKs compostas');
delete from public.organizations where id = tests.id('org1');
select is((select count(*) from public.stores where organization_id = tests.id('org1')), 0::bigint,
          'excluir a organização apaga as lojas dela');
select is((select count(*) from public.stores where organization_id = tests.id('org2')), 1::bigint, 'lojas da org2 intactas');

-- 6. anon
select tests.as_anon();
select throws_ok($$ select 1 from public.stores $$, '42501', null, 'anon não lê lojas');
select tests.as_postgres();

select * from finish();
rollback;
