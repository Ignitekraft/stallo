-- =========================
-- Enums
-- =========================
do $$ begin
  create type public.app_role as enum ('owner','manager','cashier','staff');
exception when duplicate_object then null; end $$;

-- =========================
-- Organizations
-- =========================
create table if not exists public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  slug text unique,
  plan text not null default 'free',
  subscription_status text not null default 'active',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.organization_members (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null,
  role public.app_role not null default 'staff',
  invited_email text,
  created_at timestamptz not null default now(),
  unique (organization_id, user_id)
);

create index if not exists idx_org_members_user on public.organization_members(user_id);
create index if not exists idx_org_members_org on public.organization_members(organization_id);

-- =========================
-- Settings (1:1 with org)
-- =========================
create table if not exists public.organization_settings (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null unique references public.organizations(id) on delete cascade,

  -- Branding
  business_name text,
  tagline text,
  logo_url text,
  favicon_url text,

  -- Theme (HSL strings like "161 84% 17%")
  primary_color text not null default '161 84% 17%',
  sidebar_color text not null default '161 84% 11%',
  accent_color text not null default '161 60% 92%',
  border_radius text not null default '0.625rem',
  font_family text not null default 'Inter',
  dark_mode boolean not null default false,

  -- Business info
  address text,
  phone text,
  email text,
  vat_number text,

  -- Locale
  currency text not null default 'NGN',
  currency_symbol text not null default '₦',
  locale text not null default 'en-NG',
  timezone text not null default 'Africa/Lagos',

  -- Receipt
  receipt_header text,
  receipt_footer text default 'Thank you for shopping with us!',
  show_logo_on_receipt boolean not null default true,
  tax_label text not null default 'VAT',
  tax_rate numeric not null default 0,

  -- Messaging templates (support {{customer}}, {{business}}, {{total}}, {{url}}, {{amount}}, {{date}})
  whatsapp_receipt_template text default 'Hi {{customer}}, thanks for shopping at {{business}}. Your receipt for {{total}} is ready: {{url}}',
  whatsapp_debt_template text default 'Hi {{customer}}, this is a friendly reminder from {{business}}: you have an outstanding balance of {{amount}} due {{date}}. Thank you!',

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- =========================
-- Security definer helpers
-- =========================
create or replace function public.has_org_role(_user_id uuid, _org_id uuid, _roles public.app_role[])
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.organization_members
    where user_id = _user_id and organization_id = _org_id and role = any(_roles)
  );
$$;

create or replace function public.is_org_member(_user_id uuid, _org_id uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.organization_members
    where user_id = _user_id and organization_id = _org_id
  );
$$;

create or replace function public.get_user_orgs(_user_id uuid)
returns setof uuid
language sql stable security definer set search_path = public
as $$
  select organization_id from public.organization_members where user_id = _user_id;
$$;

-- =========================
-- RLS
-- =========================
alter table public.organizations enable row level security;
alter table public.organization_members enable row level security;
alter table public.organization_settings enable row level security;

-- organizations
drop policy if exists "members can read their orgs" on public.organizations;
create policy "members can read their orgs" on public.organizations
for select to authenticated
using (public.is_org_member(auth.uid(), id));

drop policy if exists "authenticated can create orgs" on public.organizations;
create policy "authenticated can create orgs" on public.organizations
for insert to authenticated with check (true);

drop policy if exists "owners/managers can update org" on public.organizations;
create policy "owners/managers can update org" on public.organizations
for update to authenticated
using (public.has_org_role(auth.uid(), id, array['owner','manager']::public.app_role[]));

drop policy if exists "owners can delete org" on public.organizations;
create policy "owners can delete org" on public.organizations
for delete to authenticated
using (public.has_org_role(auth.uid(), id, array['owner']::public.app_role[]));

-- organization_members
drop policy if exists "members can read own memberships" on public.organization_members;
create policy "members can read own memberships" on public.organization_members
for select to authenticated
using (user_id = auth.uid() or public.is_org_member(auth.uid(), organization_id));

drop policy if exists "owners/managers can add members" on public.organization_members;
create policy "owners/managers can add members" on public.organization_members
for insert to authenticated
with check (
  public.has_org_role(auth.uid(), organization_id, array['owner','manager']::public.app_role[])
  or not exists (select 1 from public.organization_members where organization_id = organization_members.organization_id)
);

drop policy if exists "owners/managers can update members" on public.organization_members;
create policy "owners/managers can update members" on public.organization_members
for update to authenticated
using (public.has_org_role(auth.uid(), organization_id, array['owner','manager']::public.app_role[]));

drop policy if exists "owners/managers can remove members" on public.organization_members;
create policy "owners/managers can remove members" on public.organization_members
for delete to authenticated
using (public.has_org_role(auth.uid(), organization_id, array['owner','manager']::public.app_role[]));

-- organization_settings
drop policy if exists "members can read settings" on public.organization_settings;
create policy "members can read settings" on public.organization_settings
for select to authenticated
using (public.is_org_member(auth.uid(), organization_id));

drop policy if exists "members can insert settings" on public.organization_settings;
create policy "members can insert settings" on public.organization_settings
for insert to authenticated
with check (public.is_org_member(auth.uid(), organization_id));

drop policy if exists "owners/managers can update settings" on public.organization_settings;
create policy "owners/managers can update settings" on public.organization_settings
for update to authenticated
using (public.has_org_role(auth.uid(), organization_id, array['owner','manager']::public.app_role[]));

-- updated_at triggers
drop trigger if exists trg_orgs_updated on public.organizations;
create trigger trg_orgs_updated before update on public.organizations
for each row execute function public.set_updated_at();

drop trigger if exists trg_org_settings_updated on public.organization_settings;
create trigger trg_org_settings_updated before update on public.organization_settings
for each row execute function public.set_updated_at();

-- =========================
-- Auto-provision personal org on signup
-- =========================
create or replace function public.handle_new_user_org()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  v_org_id uuid;
  v_name text;
begin
  v_name := coalesce(new.raw_user_meta_data->>'business_name', split_part(new.email,'@',1), 'My Business');

  insert into public.organizations (name) values (v_name) returning id into v_org_id;
  insert into public.organization_members (organization_id, user_id, role, invited_email)
    values (v_org_id, new.id, 'owner', new.email);
  insert into public.organization_settings (organization_id, business_name, email)
    values (v_org_id, v_name, new.email);

  return new;
end;
$$;

drop trigger if exists on_auth_user_created_org on auth.users;
create trigger on_auth_user_created_org
after insert on auth.users
for each row execute function public.handle_new_user_org();

-- =========================
-- Branding storage bucket
-- =========================
insert into storage.buckets (id, name, public)
values ('branding','branding', true)
on conflict (id) do nothing;

drop policy if exists "branding public read" on storage.objects;
create policy "branding public read" on storage.objects
for select using (bucket_id = 'branding');

drop policy if exists "branding authenticated upload" on storage.objects;
create policy "branding authenticated upload" on storage.objects
for insert to authenticated
with check (bucket_id = 'branding');

drop policy if exists "branding authenticated update" on storage.objects;
create policy "branding authenticated update" on storage.objects
for update to authenticated
using (bucket_id = 'branding');

drop policy if exists "branding authenticated delete" on storage.objects;
create policy "branding authenticated delete" on storage.objects
for delete to authenticated
using (bucket_id = 'branding');

-- =========================
-- Backfill: create orgs for existing users who don't have one
-- =========================
do $$
declare r record; v_org uuid;
begin
  for r in
    select u.id, u.email
    from auth.users u
    left join public.organization_members m on m.user_id = u.id
    where m.id is null
  loop
    insert into public.organizations (name)
      values (coalesce(split_part(r.email,'@',1),'My Business'))
      returning id into v_org;
    insert into public.organization_members (organization_id, user_id, role, invited_email)
      values (v_org, r.id, 'owner', r.email);
    insert into public.organization_settings (organization_id, business_name, email)
      values (v_org, coalesce(split_part(r.email,'@',1),'My Business'), r.email);
  end loop;
end $$;