-- 003_invitations — convites com status explícito, substituição automática e tokens só como hash (Etapa 1.2)

create table public.organization_invitations (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('create_organization','join_organization')),
  organization_id uuid references public.organizations(id) on delete cascade,
  email text not null check (email = lower(btrim(email)) and char_length(email) between 3 and 254
                             and email like '%_@_%'),
  role text not null check (role in ('owner','admin','analyst','viewer')),
  status text not null default 'pending'
    check (status in ('pending','accepted','revoked','expired','superseded')),
  invited_by uuid references auth.users(id) on delete set null,
  accepted_by uuid references auth.users(id) on delete set null,
  expires_at timestamptz not null,
  closed_at timestamptz,
  created_at timestamptz not null default now(),
  check ((kind = 'create_organization') = (organization_id is null)),
  check (kind <> 'create_organization' or role = 'owner'),
  check (expires_at > created_at and expires_at <= created_at + interval '30 days'),
  check ((status = 'pending') = (closed_at is null))
);
-- um convite PENDENTE por (organização, e-mail); expirados, substituídos, revogados e aceitos não bloqueiam
create unique index organization_invitations_pending_uq on public.organization_invitations
  (coalesce(organization_id, '00000000-0000-0000-0000-000000000000'::uuid), email) where status = 'pending';
create index organization_invitations_org_idx on public.organization_invitations (organization_id, created_at desc);
create index organization_invitations_expiry_idx on public.organization_invitations (expires_at) where status = 'pending';
create index organization_invitations_closed_idx on public.organization_invitations (closed_at) where status <> 'pending';
create index organization_invitations_invited_by_idx on public.organization_invitations (invited_by);
create index organization_invitations_accepted_by_idx on public.organization_invitations (accepted_by);

-- só o SHA-256 do token, fora do schema exposto pela API
create table app.invitation_tokens (
  invitation_id uuid primary key references public.organization_invitations(id) on delete cascade,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$')
);

alter table public.organization_invitations enable row level security;
alter table app.invitation_tokens enable row level security;
do $$
begin
  if (select r.rolbypassrls from pg_catalog.pg_roles r where r.rolname = current_user) then
    alter table public.organization_invitations force row level security;
    alter table app.invitation_tokens force row level security;
  end if;
end $$;

revoke all on public.organization_invitations from public, anon, authenticated;
grant select on public.organization_invitations to authenticated;
create policy invitations_select on public.organization_invitations for select to authenticated
  using (organization_id is not null and app.has_role(organization_id, array['owner','admin']));
-- INSERT/UPDATE/DELETE: nenhuma política; só pelas funções abaixo

-- Servidor (Edge Function com service_role; p_actor vem do JWT verificado). Grant na migration 012.
create function app.issue_invitation(p_actor uuid, p_kind text, p_org uuid, p_email text, p_role text,
                                     p_token_hash text, p_valid_for interval default interval '7 days')
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_email text := lower(btrim(p_email));
  v_id uuid;
  v_last_day int;
begin
  if p_actor is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if p_valid_for is null or p_valid_for <= interval '0' or p_valid_for > interval '30 days' then
    raise exception 'invalid_validity' using errcode = '22023';
  end if;
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'invalid_token_hash' using errcode = '22023';
  end if;
  if p_role is null or p_role not in ('owner','admin','analyst','viewer') then
    raise exception 'invalid_role' using errcode = '22023';
  end if;

  if p_kind = 'create_organization' then
    if p_org is not null or p_role <> 'owner' then raise exception 'invalid_invitation' using errcode = '22023'; end if;
    if not app.is_platform_admin(p_actor) then raise exception 'forbidden' using errcode = '42501'; end if;
  elsif p_kind = 'join_organization' then
    if p_org is null then raise exception 'invalid_invitation' using errcode = '22023'; end if;
    if not app.member_has_role(p_actor, p_org, array['owner','admin']) then
      raise exception 'forbidden' using errcode = '42501';
    end if;
    if p_role = 'owner' and not app.member_has_role(p_actor, p_org, array['owner']) then
      raise exception 'forbidden' using errcode = '42501';        -- admin não convida owner
    end if;
    if exists (select 1 from public.organization_members m join auth.users u on u.id = m.user_id
                where m.organization_id = p_org and lower(u.email) = v_email) then
      raise exception 'already_member' using errcode = '23505';
    end if;
    -- limite: 20 convites por organização em 24 h, contando substituídos (o reenvio não burla o limite)
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('invite-rate:' || p_org::text, 0));
    select count(*) into v_last_day from public.organization_invitations i
     where i.organization_id = p_org and i.created_at > pg_catalog.now() - interval '1 day';
    if v_last_day >= 20 then raise exception 'rate_limited' using errcode = 'P0001'; end if;
  else
    raise exception 'invalid_kind' using errcode = '22023';
  end if;

  -- substituição automática: fecha todo convite pendente do mesmo e-mail/organização e apaga o token
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('invite:' || coalesce(p_org::text, '-') || ':' || v_email, 0));
  with closed as (
    update public.organization_invitations i
       set status = case when i.expires_at <= pg_catalog.now() then 'expired' else 'superseded' end,
           closed_at = pg_catalog.now()
     where i.status = 'pending' and i.email = v_email and i.organization_id is not distinct from p_org
    returning i.id
  )
  delete from app.invitation_tokens t using closed c where t.invitation_id = c.id;

  insert into public.organization_invitations (kind, organization_id, email, role, invited_by, expires_at)
  values (p_kind, p_org, v_email, p_role, p_actor, pg_catalog.now() + p_valid_for)
  returning id into v_id;
  insert into app.invitation_tokens (invitation_id, token_hash) values (v_id, p_token_hash);
  perform app.audit(p_actor, p_org, 'invitation_issued',
                    jsonb_build_object('invitation_id', v_id, 'kind', p_kind, 'role', p_role));
  return v_id;
end $$;

-- Interna: consome um convite válido pelo token. Toda falha dá a mesma mensagem (não revela o motivo).
create function app.claim_invitation(p_token text, p_kind text) returns public.organization_invitations
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_email text;
  v_inv public.organization_invitations;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if p_token is null or char_length(p_token) not between 32 and 128 then
    raise exception 'invalid_invitation' using errcode = '22023';
  end if;
  select lower(u.email) into v_email from auth.users u
   where u.id = v_uid and u.email_confirmed_at is not null;
  select i.* into v_inv
    from app.invitation_tokens t join public.organization_invitations i on i.id = t.invitation_id
   where t.token_hash = encode(pg_catalog.sha256(convert_to(p_token, 'UTF8')), 'hex')
   for update of i;
  if not found or v_email is null or v_inv.kind <> p_kind or v_inv.status <> 'pending'
     or v_inv.expires_at <= pg_catalog.now() or v_inv.email <> v_email then
    raise exception 'invalid_invitation' using errcode = '22023';
  end if;
  update public.organization_invitations
     set status = 'accepted', closed_at = pg_catalog.now(), accepted_by = v_uid
   where id = v_inv.id;
  delete from app.invitation_tokens where invitation_id = v_inv.id;
  return v_inv;
end $$;

-- Usuário (wrapper public.* na migration 012)
create function app.accept_invitation(p_token text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_inv public.organization_invitations;
  v_uid uuid := (select auth.uid());
begin
  v_inv := app.claim_invitation(p_token, 'join_organization');
  insert into public.organization_members (organization_id, user_id, role, invited_by)
  values (v_inv.organization_id, v_uid, v_inv.role, v_inv.invited_by)
  on conflict (organization_id, user_id) do nothing;     -- já membro: o papel não muda
  perform app.audit(v_uid, v_inv.organization_id, 'invitation_accepted',
                    jsonb_build_object('invitation_id', v_inv.id));
  return v_inv.organization_id;
end $$;

create function app.create_organization(p_name text, p_token text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_inv public.organization_invitations;
  v_uid uuid := (select auth.uid());
  v_org uuid;
begin
  if p_name is null or char_length(btrim(p_name)) not between 1 and 120 then
    raise exception 'invalid_name' using errcode = '22023';
  end if;
  v_inv := app.claim_invitation(p_token, 'create_organization');
  insert into public.organizations (name, created_by) values (btrim(p_name), v_uid) returning id into v_org;
  insert into public.organization_members (organization_id, user_id, role, invited_by)
  values (v_org, v_uid, 'owner', v_inv.invited_by);
  perform app.audit(v_uid, v_org, 'organization_created', jsonb_build_object('invitation_id', v_inv.id));
  return v_org;
end $$;

create function app.revoke_invitation(p_invitation uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_inv public.organization_invitations;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  select * into v_inv from public.organization_invitations where id = p_invitation for update;
  if not found or v_inv.status <> 'pending' then raise exception 'not_found' using errcode = 'P0002'; end if;
  if not (case when v_inv.kind = 'create_organization' then app.is_platform_admin(v_uid)
               when v_inv.role = 'owner' then app.member_has_role(v_uid, v_inv.organization_id, array['owner'])
               else app.member_has_role(v_uid, v_inv.organization_id, array['owner','admin']) end) then
    raise exception 'not_found' using errcode = 'P0002';      -- não revela convites de outras organizações
  end if;
  update public.organization_invitations set status = 'revoked', closed_at = pg_catalog.now()
   where id = p_invitation;
  delete from app.invitation_tokens where invitation_id = p_invitation;
  perform app.audit(v_uid, v_inv.organization_id, 'invitation_revoked',
                    jsonb_build_object('invitation_id', p_invitation));
end $$;

-- pg_cron diário (agendamento na migration 011): fecha vencidos e apaga e-mails de convites
-- fechados há mais de 30 dias.
create function app.expire_invitations() returns void
language sql security definer set search_path = '' as $$
  update public.organization_invitations set status = 'expired', closed_at = pg_catalog.now()
   where status = 'pending' and expires_at <= pg_catalog.now();
  delete from app.invitation_tokens t using public.organization_invitations i
   where t.invitation_id = i.id and i.status <> 'pending';
  delete from public.organization_invitations
   where status <> 'pending' and closed_at < pg_catalog.now() - interval '30 days';
$$;
-- Nenhum grant de EXECUTE aqui: authenticated recebe accept/create/revoke junto com os wrappers (012);
-- issue_invitation só service_role (012); claim_invitation e expire_invitations nunca.
