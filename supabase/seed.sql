-- Seed do ambiente LOCAL (aplicado por `supabase db reset`). Nunca roda em produção.
-- Somente dados fictícios: e-mails em domínios .test, sem senhas, sem dados reais de clientes.
-- Os usuários não têm senha: o login local será configurado numa etapa futura.

insert into auth.users (id, instance_id, aud, role, email, email_confirmed_at,
                        raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
values
  ('00000000-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'equipe@gardd.test',        now(), '{}', '{}', now(), now()),
  ('00000000-0000-4000-8000-000000000002', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'dona@floricultura.test',   now(), '{}', '{}', now(), now()),
  ('00000000-0000-4000-8000-000000000003', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'gerente@floricultura.test', now(), '{}', '{}', now(), now()),
  ('00000000-0000-4000-8000-000000000004', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'analista@floricultura.test', now(), '{}', '{}', now(), now()),
  ('00000000-0000-4000-8000-000000000005', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'leitor@floricultura.test', now(), '{}', '{}', now(), now()),
  ('00000000-0000-4000-8000-000000000006', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
   'dono@papelaria.test',      now(), '{}', '{}', now(), now());

insert into app.platform_admins (user_id) values ('00000000-0000-4000-8000-000000000001');

insert into public.organizations (id, name, created_by) values
  ('10000000-0000-4000-8000-000000000001', 'Floricultura Exemplo', '00000000-0000-4000-8000-000000000002'),
  ('10000000-0000-4000-8000-000000000002', 'Papelaria Exemplo',    '00000000-0000-4000-8000-000000000006');

insert into public.organization_members (organization_id, user_id, role, invited_by) values
  ('10000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002', 'owner',   '00000000-0000-4000-8000-000000000001'),
  ('10000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000003', 'admin',   '00000000-0000-4000-8000-000000000002'),
  ('10000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000004', 'analyst', '00000000-0000-4000-8000-000000000002'),
  ('10000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000005', 'viewer',  '00000000-0000-4000-8000-000000000002'),
  ('10000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000006', 'owner',   '00000000-0000-4000-8000-000000000001');

insert into public.stores (organization_id, name, platform) values
  ('10000000-0000-4000-8000-000000000001', 'Floricultura Online', 'nuvemshop'),
  ('10000000-0000-4000-8000-000000000001', 'Floricultura ERP',    'bling'),
  ('10000000-0000-4000-8000-000000000002', 'Papelaria Shopify',   'shopify');

-- Convite pendente fictício, emitido pelo fluxo real. Só o hash é gravado; o token local de
-- demonstração é 'convite-local-ficticio-floricultura-0001' e não vale em nenhum outro ambiente.
select app.issue_invitation(
  '00000000-0000-4000-8000-000000000002', 'join_organization', '10000000-0000-4000-8000-000000000001',
  'convidada@floricultura.test', 'analyst',
  encode(pg_catalog.sha256(convert_to('convite-local-ficticio-floricultura-0001', 'UTF8')), 'hex'));
