-- Convites: emissão, permissões, substituição, expiração, aceitação, tokens inválidos, revogação e limite.
begin;
\ir _helpers.psql
select plan(59);

select tests.create_user('admin_gardd', 'admin@gardd.test');
insert into app.platform_admins (user_id) values (tests.id('admin_gardd'));
select tests.create_user('dona', 'dona@loja-um.test');
select tests.create_user('gerente', 'gerente@loja-um.test');
select tests.create_user('analista', 'analista@loja-um.test');
select tests.create_user('dono2', 'dono@loja-dois.test');
select tests.create_user('convidada', 'convidada@exemplo.test');
select tests.create_user('outra', 'outra@exemplo.test');
select tests.create_user('sem_confirmar', 'sem-confirmar@exemplo.test', false);
select tests.create_user('nova_dona', 'nova-dona@exemplo.test');
select tests.create_org('org1', tests.id('dona'));
select tests.create_org('org2', tests.id('dono2'));
select tests.add_member(tests.id('org1'), tests.id('gerente'), 'admin');
select tests.add_member(tests.id('org1'), tests.id('analista'), 'analyst');

-- 1. Quem pode emitir
select throws_ok($$ select app.issue_invitation(tests.id('dona'), 'create_organization', null, 'x@exemplo.test', 'owner',
                    tests.token_hash('t-criacao-por-owner-000000000000000000')) $$, '42501', 'forbidden',
                 'só o admin da plataforma emite convite de criação');
select throws_ok($$ select app.issue_invitation(tests.id('admin_gardd'), 'create_organization', null, 'x@exemplo.test', 'admin',
                    tests.token_hash('t-criacao-admin-0000000000000000000000')) $$, '22023', 'invalid_invitation',
                 'convite de criação é sempre para owner');
select throws_ok($$ select app.issue_invitation(tests.id('analista'), 'join_organization', tests.id('org1'), 'x@exemplo.test', 'viewer',
                    tests.token_hash('t-analista-000000000000000000000000000')) $$, '42501', 'forbidden', 'analyst não convida');
select throws_ok($$ select app.issue_invitation(tests.id('gerente'), 'join_organization', tests.id('org1'), 'x@exemplo.test', 'owner',
                    tests.token_hash('t-admin-owner-0000000000000000000000000')) $$, '42501', 'forbidden', 'admin não convida owner');
select throws_ok($$ select app.issue_invitation(tests.id('dono2'), 'join_organization', tests.id('org1'), 'x@exemplo.test', 'viewer',
                    tests.token_hash('t-outra-org-00000000000000000000000000')) $$, '42501', 'forbidden',
                 'owner de outra organização não convida para a org1');
select throws_ok($$ select app.issue_invitation(null, 'join_organization', tests.id('org1'), 'x@exemplo.test', 'viewer',
                    tests.token_hash('t-sem-ator-000000000000000000000000000')) $$, '28000', 'not_authenticated', 'ator obrigatório');
select throws_ok($$ select app.issue_invitation(tests.id('dona'), 'join_organization', tests.id('org1'), 'gerente@loja-um.test', 'viewer',
                    tests.token_hash('t-ja-membro-00000000000000000000000000')) $$, '23505', 'already_member', 'não convida quem já é membro');
select throws_ok($$ select app.issue_invitation(tests.id('dona'), 'join_organization', tests.id('org1'), 'x@exemplo.test', 'viewer',
                    'token-em-texto-puro') $$, '22023', 'invalid_token_hash', 'só aceita o SHA-256 do token, nunca o token');
select throws_ok($$ select app.issue_invitation(tests.id('dona'), 'outro', tests.id('org1'), 'x@exemplo.test', 'viewer',
                    tests.token_hash('t-tipo-000000000000000000000000000000')) $$, '22023', 'invalid_kind', 'tipo inválido');
select throws_ok($$ select app.issue_invitation(tests.id('dona'), 'join_organization', tests.id('org1'), 'x@exemplo.test', 'viewer',
                    tests.token_hash('t-validade-00000000000000000000000000'), interval '31 days') $$, '22023', 'invalid_validity',
                 'validade máxima de 30 dias');

-- 2. Emissão válida, tokens só como hash
select tests.remember('inv1', app.issue_invitation(tests.id('gerente'), 'join_organization', tests.id('org1'),
                      ' Convidada@Exemplo.TEST', 'analyst', tests.token_hash('token-convite-um-0123456789abcdef0123')));
select is((select email from public.organization_invitations where id = tests.id('inv1')), 'convidada@exemplo.test',
          'e-mail normalizado (minúsculas, sem espaços)');
select is((select status from public.organization_invitations where id = tests.id('inv1')), 'pending', 'novo convite fica pendente');
select is((select token_hash from app.invitation_tokens where invitation_id = tests.id('inv1')),
          tests.token_hash('token-convite-um-0123456789abcdef0123'), 'só o hash do token é guardado');
select is_empty($$ select 1 from app.audit_log where detail::text like '%token-convite-um%' or detail::text like '%convidada@%' $$,
                'a auditoria não guarda token nem e-mail');

-- 3. Substituição automática (reenvio para o mesmo e-mail)
select tests.remember('inv2', app.issue_invitation(tests.id('dona'), 'join_organization', tests.id('org1'),
                      'convidada@exemplo.test', 'viewer', tests.token_hash('token-convite-dois-0123456789abcdef01')));
select is((select status from public.organization_invitations where id = tests.id('inv1')), 'superseded', 'convite anterior substituído');
select is_empty($$ select 1 from app.invitation_tokens where invitation_id = tests.id('inv1') $$, 'token anterior apagado');
select is((select count(*) from public.organization_invitations where email = 'convidada@exemplo.test' and status = 'pending'),
          1::bigint, 'um único convite pendente por e-mail e organização');
select throws_ok($$ insert into public.organization_invitations (kind, organization_id, email, role, expires_at)
                    values ('join_organization', tests.id('org1'), 'convidada@exemplo.test', 'viewer', now() + interval '1 day') $$,
                 '23505', null, 'índice único impede dois pendentes, mesmo fora da função');
select tests.set_claims(tests.id('convidada'));
select throws_ok($$ select app.accept_invitation('token-convite-um-0123456789abcdef0123') $$, '22023', 'invalid_invitation',
                 'o link substituído deixa de funcionar');

-- 4. Convite vencido não bloqueia um novo
select tests.set_claims(null);
select tests.remember('inv_venc', app.issue_invitation(tests.id('dona'), 'join_organization', tests.id('org1'),
                      'outra@exemplo.test', 'viewer', tests.token_hash('token-vencido-0123456789abcdef012345')));
update public.organization_invitations set created_at = now() - interval '3 days', expires_at = now() - interval '1 day'
 where id = tests.id('inv_venc');
select tests.set_claims(tests.id('outra'));
select throws_ok($$ select app.accept_invitation('token-vencido-0123456789abcdef012345') $$, '22023', 'invalid_invitation',
                 'convite vencido não é aceito');
select tests.set_claims(null);
select lives_ok($$ select tests.remember('inv_novo', app.issue_invitation(tests.id('dona'), 'join_organization', tests.id('org1'),
                   'outra@exemplo.test', 'viewer', tests.token_hash('token-depois-do-vencido-0123456789ab'))) $$,
                'um convite vencido não bloqueia a emissão de outro');
select is((select status from public.organization_invitations where id = tests.id('inv_venc')), 'expired',
          'o vencido é fechado como expired');

-- 5. Aceitação
select tests.set_claims(tests.id('outra'));
select throws_ok($$ select app.accept_invitation('token-convite-dois-0123456789abcdef01') $$, '22023', 'invalid_invitation',
                 'o convite só vale para o e-mail convidado');
select tests.set_claims(tests.id('sem_confirmar'));
select throws_ok($$ select app.accept_invitation('token-convite-dois-0123456789abcdef01') $$, '22023', 'invalid_invitation',
                 'e-mail não confirmado não aceita convite');
select tests.set_claims(null);
select throws_ok($$ select app.accept_invitation('token-convite-dois-0123456789abcdef01') $$, '28000', 'not_authenticated',
                 'sem login não aceita');
select tests.set_claims(tests.id('convidada'));
select throws_ok($$ select app.accept_invitation('curto') $$, '22023', 'invalid_invitation', 'token curto é inválido');
select throws_ok($$ select app.accept_invitation(repeat('z', 40)) $$, '22023', 'invalid_invitation', 'token desconhecido é inválido');
select throws_ok($$ select app.create_organization('Org pirata', 'token-convite-dois-0123456789abcdef01') $$, '22023',
                 'invalid_invitation', 'convite de entrada não cria organização');
select is(app.accept_invitation('token-convite-dois-0123456789abcdef01'), tests.id('org1'), 'aceite devolve a organização');
select is((select role from public.organization_members where organization_id = tests.id('org1') and user_id = tests.id('convidada')),
          'viewer', 'entra com o papel do convite vigente');
select is((select status || '/' || (accepted_by = tests.id('convidada'))::text from public.organization_invitations
            where id = tests.id('inv2')), 'accepted/true', 'convite marcado como aceito por quem aceitou');
select is_empty($$ select 1 from app.invitation_tokens where invitation_id = tests.id('inv2') $$, 'token apagado após o aceite');
select throws_ok($$ select app.accept_invitation('token-convite-dois-0123456789abcdef01') $$, '22023', 'invalid_invitation',
                 'o mesmo token não é aceito duas vezes');

-- 6. Convite de criação de organização
select tests.set_claims(null);
select app.issue_invitation(tests.id('admin_gardd'), 'create_organization', null, 'nova-dona@exemplo.test', 'owner',
                            tests.token_hash('token-criacao-nova-0123456789abcdef01'));
select tests.set_claims(tests.id('nova_dona'));
select throws_ok($$ select app.create_organization('   ', 'token-criacao-nova-0123456789abcdef01') $$, '22023', 'invalid_name',
                 'nome vazio é recusado');
select throws_ok($$ select app.accept_invitation('token-criacao-nova-0123456789abcdef01') $$, '22023', 'invalid_invitation',
                 'convite de criação não serve para entrar em organização existente');
select isnt(app.create_organization('Nova Loja', 'token-criacao-nova-0123456789abcdef01'), null, 'cria a organização com o convite');

-- 7. Revogação
select tests.set_claims(null);
select tests.remember('inv_owner', app.issue_invitation(tests.id('dona'), 'join_organization', tests.id('org1'),
                      'socio@exemplo.test', 'owner', tests.token_hash('token-socio-0123456789abcdef0123456')));
select tests.remember('inv_rev', app.issue_invitation(tests.id('dona'), 'join_organization', tests.id('org1'),
                      'temp@exemplo.test', 'analyst', tests.token_hash('token-temp-0123456789abcdef01234567')));
select tests.set_claims(tests.id('analista'));
select throws_ok($$ select app.revoke_invitation(tests.id('inv_rev')) $$, 'P0002', 'not_found', 'analyst não revoga');
select tests.set_claims(tests.id('dono2'));
select throws_ok($$ select app.revoke_invitation(tests.id('inv_rev')) $$, 'P0002', 'not_found', 'outra organização não revoga');
select tests.set_claims(tests.id('gerente'));
select throws_ok($$ select app.revoke_invitation(tests.id('inv_owner')) $$, 'P0002', 'not_found', 'admin não revoga convite de owner');
select lives_ok($$ select app.revoke_invitation(tests.id('inv_rev')) $$, 'admin revoga convite de analyst');
select is((select status from public.organization_invitations where id = tests.id('inv_rev')), 'revoked', 'status revoked');
select is_empty($$ select 1 from app.invitation_tokens where invitation_id = tests.id('inv_rev') $$, 'token do revogado apagado');
select throws_ok($$ select app.revoke_invitation(tests.id('inv_rev')) $$, 'P0002', 'not_found', 'não revoga duas vezes');

-- 8. Expiração (job diário)
select tests.set_claims(null);
update public.organization_invitations set created_at = now() - interval '9 days', expires_at = now() - interval '2 days'
 where id = tests.id('inv_owner');
update public.organization_invitations set closed_at = now() - interval '31 days' where id = tests.id('inv1');
select app.expire_invitations();
select is((select status from public.organization_invitations where id = tests.id('inv_owner')), 'expired',
          'expire_invitations fecha os vencidos');
select is_empty($$ select 1 from app.invitation_tokens where invitation_id = tests.id('inv_owner') $$, 'e apaga o token deles');
select is_empty($$ select 1 from public.organization_invitations where id = tests.id('inv1') $$,
                'convites fechados há mais de 30 dias são apagados (e o e-mail some)');

-- 9. Limite de 20 convites por organização a cada 24 h (contando substituídos)
do $$
declare i int;
begin
  for i in (select count(*) + 1 from public.organization_invitations where organization_id = tests.id('org1')
             and created_at > now() - interval '1 day')..20 loop
    perform app.issue_invitation(tests.id('dona'), 'join_organization', tests.id('org1'), 'lote@exemplo.test', 'viewer',
                                 tests.token_hash('token-lote-' || i || '-0123456789abcdef0123456789'));
  end loop;
end $$;
select throws_ok($$ select app.issue_invitation(tests.id('dona'), 'join_organization', tests.id('org1'), 'lote@exemplo.test', 'viewer',
                    tests.token_hash('token-lote-21-0123456789abcdef0123456789')) $$, 'P0001', 'rate_limited',
                 'o 21º convite em 24 h é recusado, mesmo sendo reenvio');
select lives_ok($$ select app.issue_invitation(tests.id('dono2'), 'join_organization', tests.id('org2'), 'lote@exemplo.test', 'viewer',
                   tests.token_hash('token-lote-org2-0123456789abcdef012345678')) $$, 'o limite é por organização');

-- 10. RLS e privilégios
select tests.authenticate_as('gerente');
select ok((select count(*) from public.organization_invitations) > 0
          and not exists (select 1 from public.organization_invitations where organization_id is distinct from tests.id('org1')),
          'admin vê só os convites da própria organização');
select tests.authenticate_as('analista');
select is_empty($$ select 1 from public.organization_invitations $$, 'analyst não vê convites');
select tests.authenticate_as('dono2');
select is_empty($$ select 1 from public.organization_invitations where organization_id = tests.id('org1') $$,
                'owner da org2 não vê convites da org1');
select is_empty($$ select 1 from public.organization_invitations where organization_id is null $$,
                'convites de criação não aparecem para ninguém pela API');
select throws_ok($$ select * from app.invitation_tokens $$, '42501', null, 'authenticated não lê os hashes dos tokens');
select throws_ok($$ update public.organization_invitations set status = 'pending' $$, '42501', null, 'authenticated não altera convites');
select throws_ok($$ select app.issue_invitation(tests.id('dono2'), 'join_organization', tests.id('org2'), 'a@exemplo.test', 'viewer',
                    tests.token_hash('token-direto-0123456789abcdef0123456789')) $$, '42501', null,
                 'authenticated não executa issue_invitation (só servidor)');
select throws_ok($$ select app.claim_invitation(repeat('z', 40), 'join_organization') $$, '42501', null,
                 'authenticated não executa claim_invitation');
select throws_ok($$ select app.expire_invitations() $$, '42501', null, 'authenticated não executa expire_invitations');
select tests.as_anon();
select throws_ok($$ select 1 from public.organization_invitations $$, '42501', null, 'anon não lê convites');
select throws_ok($$ select app.accept_invitation(repeat('z', 40)) $$, '42501', null, 'anon não aceita convites');
select tests.as_postgres();

select * from finish();
rollback;
