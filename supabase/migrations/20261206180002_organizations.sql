-- 002_organizations — organizações, membros e funções de papel (Etapa 1.2)

create table public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 1 and 120),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index organizations_created_by_idx on public.organizations (created_by);
create trigger organizations_touch before update on public.organizations
  for each row execute function app.touch_updated_at();

create table public.organization_members (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('owner','admin','analyst','viewer')),
  invited_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (organization_id, user_id)
);
create index organization_members_user_idx on public.organization_members (user_id, organization_id) include (role);
create index organization_members_invited_by_idx on public.organization_members (invited_by);

-- RLS desde a criação (antes de qualquer função ou grant)
alter table public.organizations enable row level security;
alter table public.organization_members enable row level security;
do $$
begin
  if (select r.rolbypassrls from pg_catalog.pg_roles r where r.rolname = current_user) then
    alter table public.organizations force row level security;
    alter table public.organization_members force row level security;
  end if;
end $$;

-- Papel de um usuário qualquer: uso interno e do servidor (não concedido a authenticated,
-- para não permitir consultar o papel de outras pessoas).
create function app.member_has_role(p_user uuid, p_org uuid, p_roles text[]) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_user is not null and exists (
    select 1 from public.organization_members m
     where m.organization_id = p_org and m.user_id = p_user and m.role = any (p_roles));
$$;

-- Usadas nas políticas: só respondem pelo próprio auth.uid().
create function app.is_member(p_org uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.organization_members m
                  where m.organization_id = p_org and m.user_id = (select auth.uid()));
$$;

create function app.has_role(p_org uuid, p_roles text[]) returns boolean
language sql stable security definer set search_path = '' as $$
  select app.member_has_role((select auth.uid()), p_org, p_roles);
$$;

-- Toda organização existente mantém pelo menos um owner.
create function app.keep_one_owner() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.role <> 'owner' then return coalesce(new, old); end if;
  if tg_op = 'UPDATE' and new.role = 'owner' and new.organization_id = old.organization_id then
    return new;
  end if;
  -- exclusão da própria organização (cascade): permitido
  if not exists (select 1 from public.organizations o where o.id = old.organization_id) then
    return coalesce(new, old);
  end if;
  -- trava os owners da organização contra remoções simultâneas
  perform 1 from public.organization_members m
   where m.organization_id = old.organization_id and m.role = 'owner' for update;
  if not exists (select 1 from public.organization_members m
                  where m.organization_id = old.organization_id and m.role = 'owner'
                    and m.user_id <> old.user_id) then
    raise exception 'last_owner' using errcode = 'P0001',
      detail = 'A organização precisa de pelo menos um owner.';
  end if;
  return coalesce(new, old);
end $$;
create trigger organization_members_keep_owner before update or delete on public.organization_members
  for each row execute function app.keep_one_owner();

-- Grants: revoke explícito e só o necessário
revoke all on public.organizations, public.organization_members from public, anon, authenticated;
grant select, delete on public.organizations to authenticated;
grant update (name) on public.organizations to authenticated;
grant select, delete on public.organization_members to authenticated;
grant update (role) on public.organization_members to authenticated;
grant execute on function app.is_member(uuid), app.has_role(uuid, text[]) to authenticated;

create policy organizations_select on public.organizations for select to authenticated
  using (app.is_member(id));
create policy organizations_update on public.organizations for update to authenticated
  using (app.has_role(id, array['owner','admin']))
  with check (app.has_role(id, array['owner','admin']));
create policy organizations_delete on public.organizations for delete to authenticated
  using (app.has_role(id, array['owner']));
-- INSERT: nenhuma política; organizações só nascem por app.create_organization (convite)

create policy members_select on public.organization_members for select to authenticated
  using (app.is_member(organization_id));
create policy members_update on public.organization_members for update to authenticated
  using (app.has_role(organization_id, array['owner'])
         or (app.has_role(organization_id, array['admin']) and role <> 'owner'))
  with check (app.has_role(organization_id, array['owner'])
         or (app.has_role(organization_id, array['admin']) and role <> 'owner'));
create policy members_delete on public.organization_members for delete to authenticated
  using (app.has_role(organization_id, array['owner'])
         or (app.has_role(organization_id, array['admin']) and role <> 'owner')
         or user_id = (select auth.uid()));
-- INSERT: nenhuma política; membros só entram por app.create_organization / app.accept_invitation
