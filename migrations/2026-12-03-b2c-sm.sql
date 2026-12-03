-- B2C SM tab: B2C social media content ideas (reels, posts, series). Collapsed row shows
-- series / title / reference link / posted; clicking it expands the full concept.
-- Company-wide like ideas: everyone signed in can read; you can only write your own rows.
create table if not exists public.b2c_sm (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) default auth.uid(),
  series boolean not null default false,   -- part of a recurring series (Y) or a one-off (N)
  title text not null,
  concept text default '',                 -- the full write-up of the idea
  reference_link text default '',          -- inspiration post / video URL
  posted boolean not null default false,
  position numeric not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists b2c_sm_touch_updated_at on public.b2c_sm;
create trigger b2c_sm_touch_updated_at before update on public.b2c_sm
  for each row execute function public.touch_updated_at();

alter table public.b2c_sm enable row level security;
drop policy if exists "authenticated read all" on public.b2c_sm;
drop policy if exists "authenticated insert own" on public.b2c_sm;
drop policy if exists "authenticated update own" on public.b2c_sm;
drop policy if exists "authenticated delete own" on public.b2c_sm;
create policy "authenticated read all" on public.b2c_sm
  for select using (auth.role() = 'authenticated');
create policy "authenticated insert own" on public.b2c_sm
  for insert with check (auth.uid() = owner_id);
create policy "authenticated update own" on public.b2c_sm
  for update using (auth.uid() = owner_id) with check (auth.uid() = owner_id);
create policy "authenticated delete own" on public.b2c_sm
  for delete using (auth.uid() = owner_id);

grant select, insert, update, delete on public.b2c_sm to authenticated, service_role;
revoke all on public.b2c_sm from anon;

do $$ begin
  alter publication supabase_realtime add table public.b2c_sm;
exception when duplicate_object then null; end $$;
