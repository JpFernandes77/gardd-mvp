-- Organizações e membros: criação por convite, papéis, último owner, isolamento e anon.
begin;
\ir _helpers.psql
select plan(46);

-- Fixtures (dono do banco)
select tests.create_user('admin_gardd', 'admin@gardd.test');
insert into app.platform_admins (user_id) values (tests.id('admin_gardd'));
select tests.create_user('dona', 'dona@loja-um.test');
select tests.create_user('gerente', 'gerente@loja-um.test');
select tests.create_user('analista', 'analista@loja-um.test');
select tests.create_user('leitor', 'leitor@loja-um.test');
select tests.create_user('estranho', 'estranho@fora.test');
select tests.create_user('dono2', 'dono@loja-dois.test');
select tests.create_org('org2', tests.id('dono2'));

-- 1. Criação da organização pelo convite de criação
select app.issue_invitation(tests.id('admin_gardd'), 'create_organization', null, 'Dona@Loja-Um.test ', 'owner',
                            tests.token_hash('token-de-criacao-org-um-0123456789abcdef'));
select tests.set_claims(tests.id('dona'));
select tests.remember('org1', app.create_organization('  Loja Um Ltda ', 'token-de-criacao-org-um-0123456789abcdef'));
select tests.set_claims(null);
select is((select name from public.organizations where id = tests.id('org1')), 'Loja Um Ltda', 'organização criada com nome sem espaços externos');
select is((select created_by from public.organizations where id = tests.id('org1')), tests.id('dona'), 'created_by = quem aceitou o convite');
select is((select role from public.organization_members where organization_id = tests.id('org1') and user_id = tests.id('dona')),
          'owner', 'quem cria a organização vira owner');
select is((select invited_by from public.organization_members where organization_id = tests.id('org1') and user_id = tests.id('dona')),
          tests.id('admin_gardd'), 'invited_by = admin da plataforma que emitiu o convite');
select ok(exists (select 1 from app.audit_log where action = 'organization_created' and organization_id = tests.id('org1')),
          'criação registrada na auditoria');
select tests.set_claims(tests.id('dona'));
select throws_ok($$ select app.create_organization('Outra', 'token-de-criacao-org-um-0123456789abcdef') $$,
                 '22023', 'invalid_invitation', 'o convite de criação só pode ser usado uma vez');
select tests.set_claims(null);

select tests.add_member(tests.id('org1'), tests.id('gerente'), 'admin');
select tests.add_member(tests.id('org1'), tests.id('analista'), 'analyst');
select tests.add_member(tests.id('org1'), tests.id('leitor'), 'viewer');

-- 2. Leitura e isolamento
select tests.authenticate_as('dona');
select results_eq($$ select id from public.organizations $$, $$ select tests.id('org1') $$, 'owner vê só a própria organização');
select is((select count(*) from public.organization_members), 4::bigint, 'owner vê os 4 membros da organização');
select tests.authenticate_as('leitor');
select is((select count(*) from public.organization_members), 4::bigint, 'viewer também vê os membros');
select tests.authenticate_as('estranho');
select is_empty($$ select 1 from public.organizations $$, 'quem não é membro não vê organizações');
select is_empty($$ select 1 from public.organization_members $$, 'quem não é membro não vê membros');
select tests.authenticate_as('dono2');
select results_eq($$ select id from public.organizations $$, $$ select tests.id('org2') $$, 'owner da org2 vê só a org2');
select is_empty($$ select 1 from public.organization_members where organization_id = tests.id('org1') $$, 'org2 não vê membros da org1');
select is_empty($$ update public.organizations set name = 'Invadida' where id = tests.id('org1') returning 1 $$,
                'owner da org2 não altera a org1');
select is_empty($$ delete from public.organization_members where organization_id = tests.id('org1') returning 1 $$,
                'owner da org2 não remove membros da org1');

-- 3. Escrita direta proibida
select tests.authenticate_as('dona');
select throws_ok($$ insert into public.organizations (name) values ('Sem convite') $$, '42501', null,
                 'authenticated não cria organização sem convite');
select throws_ok($$ insert into public.organization_members (organization_id, user_id, role)
                    values (tests.id('org1'), tests.id('estranho'), 'viewer') $$, '42501', null,
                 'authenticated não adiciona membros diretamente');
select throws_ok($$ update public.organizations set id = gen_random_uuid() where id = tests.id('org1') $$, '42501', null,
                 'não é possível alterar o id da organização');
select throws_ok($$ update public.organization_members set user_id = tests.id('estranho') where user_id = tests.id('leitor') $$,
                 '42501', null, 'não é possível trocar o usuário de uma linha de membro');

-- 4. Nome da organização: owner/admin sim, analyst/viewer não
select isnt_empty($$ update public.organizations set name = 'Loja Um' where id = tests.id('org1') returning 1 $$, 'owner renomeia');
select tests.authenticate_as('gerente');
select isnt_empty($$ update public.organizations set name = 'Loja Um S.A.' where id = tests.id('org1') returning 1 $$, 'admin renomeia');
select tests.authenticate_as('analista');
select is_empty($$ update public.organizations set name = 'X' where id = tests.id('org1') returning 1 $$, 'analyst não renomeia');
select tests.authenticate_as('leitor');
select is_empty($$ update public.organizations set name = 'X' where id = tests.id('org1') returning 1 $$, 'viewer não renomeia');

-- 5. Papéis dos membros
select tests.authenticate_as('gerente');
select isnt_empty($$ update public.organization_members set role = 'viewer' where user_id = tests.id('analista') returning 1 $$,
                  'admin muda o papel de um analyst');
select is_empty($$ update public.organization_members set role = 'viewer' where user_id = tests.id('dona') returning 1 $$,
                'admin não altera um owner');
select throws_ok($$ update public.organization_members set role = 'owner' where user_id = tests.id('leitor') $$, '42501', null,
                 'admin não promove ninguém a owner');
select tests.authenticate_as('analista');
select is_empty($$ update public.organization_members set role = 'admin' where user_id = tests.id('analista') returning 1 $$,
                'viewer (ex-analyst) não promove a si mesmo');
select tests.authenticate_as('dona');
select isnt_empty($$ update public.organization_members set role = 'analyst' where user_id = tests.id('analista') returning 1 $$,
                  'owner muda papéis');

-- 6. Remoção e saída
select tests.authenticate_as('analista');
select is_empty($$ delete from public.organization_members where user_id = tests.id('leitor') returning 1 $$,
                'analyst não remove outros membros');
select tests.authenticate_as('gerente');
select is_empty($$ delete from public.organization_members where user_id = tests.id('dona') returning 1 $$, 'admin não remove owner');
select isnt_empty($$ delete from public.organization_members where user_id = tests.id('leitor') returning 1 $$,
                  'admin remove um viewer');
select tests.authenticate_as('analista');
select isnt_empty($$ delete from public.organization_members where user_id = tests.id('analista') returning 1 $$,
                  'membro pode sair da organização');
select tests.authenticate_as('leitor');
select is_empty($$ select 1 from public.organizations $$, 'quem foi removido deixa de ver a organização');

-- 7. Último owner
select tests.authenticate_as('dona');
select throws_ok($$ delete from public.organization_members where user_id = tests.id('dona') $$, 'P0001', 'last_owner',
                 'o último owner não pode sair');
select throws_ok($$ update public.organization_members set role = 'admin' where user_id = tests.id('dona') $$, 'P0001', 'last_owner',
                 'o último owner não pode se rebaixar');
select isnt_empty($$ update public.organization_members set role = 'owner' where user_id = tests.id('gerente') returning 1 $$,
                  'owner promove outro owner');
select isnt_empty($$ delete from public.organization_members where user_id = tests.id('dona') returning 1 $$,
                  'com dois owners, um pode sair');
select tests.authenticate_as('gerente');
select throws_ok($$ delete from public.organization_members where user_id = tests.id('gerente') $$, 'P0001', 'last_owner',
                 'o novo owner passa a ser o último e não pode sair');
select tests.as_postgres();
select throws_ok($$ delete from auth.users where id = tests.id('gerente') $$, 'P0001', 'last_owner',
                 'a conta do único owner não é excluída enquanto a organização existir');

-- 8. Exclusão da organização
select tests.add_member(tests.id('org1'), tests.id('leitor'), 'admin');
select tests.authenticate_as('leitor');
select is_empty($$ delete from public.organizations where id = tests.id('org1') returning 1 $$, 'admin não exclui a organização');
select tests.authenticate_as('gerente');
select isnt_empty($$ delete from public.organizations where id = tests.id('org1') returning 1 $$, 'owner exclui a organização');
select tests.as_postgres();
select is((select count(*) from public.organization_members where organization_id = tests.id('org1')), 0::bigint,
          'membros saem junto (cascade liberado pelo keep_one_owner)');
select is((select count(*) from public.organizations where id = tests.id('org2')), 1::bigint, 'a org2 não é afetada');

-- 9. anon
select tests.as_anon();
select throws_ok($$ select 1 from public.organizations $$, '42501', null, 'anon não lê organizações');
select throws_ok($$ select 1 from public.organization_members $$, '42501', null, 'anon não lê membros');
select throws_ok($$ select app.is_member(gen_random_uuid()) $$, '42501', null, 'anon não usa as funções de app');
select tests.as_postgres();

select * from finish();
rollback;
