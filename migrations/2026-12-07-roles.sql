-- Roles: admin (full), director (everything except writing Cash / Numbers), social_media (B2C SM tab only).
-- Role rows are managed with the service_role key only (no insert/update policy for app users).

create table if not exists public.app_roles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  role text not null check (role in ('admin', 'director', 'social_media')),
  display_name text not null default '',
  created_at timestamptz not null default now()
);

create or replace function public.app_role() returns text
  language sql stable security definer set search_path = public
  as $$ select role from public.app_roles where user_id = auth.uid() $$;

create or replace function public.is_staff() returns boolean
  language sql stable security definer set search_path = public
  as $$ select coalesce(public.app_role() in ('admin', 'director'), false) $$;

grant execute on function public.app_role() to authenticated;
grant execute on function public.is_staff() to authenticated;

alter table public.app_roles enable row level security;
drop policy if exists "read own or staff" on public.app_roles;
create policy "read own or staff" on public.app_roles
  for select using (user_id = auth.uid() or public.is_staff());
grant select on public.app_roles to authenticated;
grant select, insert, update, delete on public.app_roles to service_role;
revoke all on public.app_roles from anon;

-- Existing accounts first, so nobody is locked out by the policy changes below.
insert into public.app_roles (user_id, role, display_name) values
  ('87133383-89c3-468e-96b5-1cce2455edc7', 'admin', 'Krishna'),
  ('cd66a924-67ec-4ecf-90a9-54edc57d3966', 'director', 'Sanjay')
on conflict (user_id) do update set role = excluded.role, display_name = excluded.display_name;

-- Every table that uses the standard 4 policies (except b2c_sm, handled below):
-- read = staff only; writes = own rows AND staff; Cash + Numbers tables = own rows AND admin.
do $$
declare
  t text;
  w text;
begin
  for t in
    select distinct tablename from pg_policies
    where schemaname = 'public' and policyname = 'authenticated read all' and tablename <> 'b2c_sm'
  loop
    w := case when t in ('cash_items', 'cash_accounts', 'monthly_financials', 'opex_budget', 'numbers_snapshots')
              then 'public.app_role() = ''admin''' else 'public.is_staff()' end;
    execute format('drop policy if exists "authenticated read all" on public.%I', t);
    execute format('drop policy if exists "authenticated insert own" on public.%I', t);
    execute format('drop policy if exists "authenticated update own" on public.%I', t);
    execute format('drop policy if exists "authenticated delete own" on public.%I', t);
    execute format('drop policy if exists "staff read" on public.%I', t);
    execute format('drop policy if exists "insert own" on public.%I', t);
    execute format('drop policy if exists "update own" on public.%I', t);
    execute format('drop policy if exists "delete own" on public.%I', t);
    execute format('create policy "staff read" on public.%I for select using (public.is_staff())', t);
    execute format('create policy "insert own" on public.%I for insert with check (auth.uid() = owner_id and %s)', t, w);
    execute format('create policy "update own" on public.%I for update using (auth.uid() = owner_id and %s) with check (auth.uid() = owner_id and %s)', t, w, w);
    execute format('create policy "delete own" on public.%I for delete using (auth.uid() = owner_id and %s)', t, w);
  end loop;
end $$;

-- B2C SM: staff + social_media read and add; social_media may also tick off (update) anyone's idea.
drop policy if exists "authenticated read all" on public.b2c_sm;
drop policy if exists "authenticated insert own" on public.b2c_sm;
drop policy if exists "authenticated update own" on public.b2c_sm;
drop policy if exists "authenticated delete own" on public.b2c_sm;
drop policy if exists "team read" on public.b2c_sm;
drop policy if exists "team insert own" on public.b2c_sm;
drop policy if exists "update own or social media" on public.b2c_sm;
drop policy if exists "delete own" on public.b2c_sm;
create policy "team read" on public.b2c_sm
  for select using (public.is_staff() or public.app_role() = 'social_media');
create policy "team insert own" on public.b2c_sm
  for insert with check (auth.uid() = owner_id and (public.is_staff() or public.app_role() = 'social_media'));
create policy "update own or social media" on public.b2c_sm
  for update using ((auth.uid() = owner_id and public.is_staff()) or public.app_role() = 'social_media')
  with check (public.is_staff() or public.app_role() = 'social_media');
create policy "delete own" on public.b2c_sm
  for delete using (auth.uid() = owner_id and (public.is_staff() or public.app_role() = 'social_media'));
