-- B2C leads: the ONE table for every private-client lead before it becomes a deal.
-- Sources: Meta instant forms (via Google Sheet + Apps Script), and the Sophie bot
-- (WhatsApp +852 9349 8427, Instagram DMs). A qualified lead becomes a b2c_orders row
-- (b2c_order_id links them); deals sold by Anmol get Krishna's owner_id, salesperson 'Anmol'.
-- Access: admin writes, directors read, social_media none (same as the bot_* tables).

create table if not exists public.b2c_leads (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  source text not null default 'meta_lead_form'
    check (source in ('meta_lead_form', 'whatsapp_bot', 'instagram_bot', 'manual')),
  meta_lead_id text,                       -- Meta's lead id: makes the sheet import safe to re-run
  campaign_name text default '',
  ad_name text default '',
  form_name text default '',
  full_name text default '',
  phone_e164 text check (phone_e164 is null or phone_e164 ~ '^\+[1-9][0-9]{6,14}$'),  -- stored WITH '+'
  ig_user_id text,                         -- Instagram DM leads have no phone
  email text default '',
  answers jsonb not null default '{}'::jsonb,  -- raw form answers, as Meta sent them
  brief jsonb not null default '{}'::jsonb,    -- bot's brief: product, budget, deadline, specs, location
  ring_size text default '',               -- as the client gives it (e.g. "US 6.5", "HK 13", "M")
  bangle_size text default '',             -- e.g. "2.6", "63 mm", "S"
  bracelet_size text default '',           -- e.g. "16 cm", "6.5 in"
  status text not null default 'new'
    check (status in ('new', 'contacted', 'qualifying', 'qualified', 'appointment',
                      'handed_over', 'won', 'lost', 'not_a_fit')),
  first_reply_by text check (first_reply_by in ('bot', 'anmol', 'krishna', 'other')),  -- bot vs Anmol test
  first_reply_at timestamptz,
  b2c_order_id uuid references public.b2c_orders(id) on delete set null,
  notes text default ''
);

create unique index if not exists b2c_leads_phone_uniq on public.b2c_leads (phone_e164) where phone_e164 is not null;
create unique index if not exists b2c_leads_ig_uniq on public.b2c_leads (ig_user_id) where ig_user_id is not null;
create unique index if not exists b2c_leads_meta_uniq on public.b2c_leads (meta_lead_id) where meta_lead_id is not null;
create index if not exists b2c_leads_status_idx on public.b2c_leads (status, created_at desc);

create or replace function public.b2c_leads_touch() returns trigger
  language plpgsql as $$ begin new.updated_at := now(); return new; end $$;
drop trigger if exists b2c_leads_touch on public.b2c_leads;
create trigger b2c_leads_touch before update on public.b2c_leads
  for each row execute function public.b2c_leads_touch();

alter table public.b2c_leads enable row level security;
drop policy if exists "staff read" on public.b2c_leads;
drop policy if exists "admin insert" on public.b2c_leads;
drop policy if exists "admin update" on public.b2c_leads;
drop policy if exists "admin delete" on public.b2c_leads;
create policy "staff read" on public.b2c_leads for select using (public.is_staff());
create policy "admin insert" on public.b2c_leads for insert with check (public.app_role() = 'admin');
create policy "admin update" on public.b2c_leads for update
  using (public.app_role() = 'admin') with check (public.app_role() = 'admin');
create policy "admin delete" on public.b2c_leads for delete using (public.app_role() = 'admin');
grant select, insert, update, delete on public.b2c_leads to authenticated, service_role;
revoke all on public.b2c_leads from anon;

-- Sheet import: the Apps Script calls this with the anon key + a shared secret, so no
-- service_role key ever sits in Google. The secret lives in a table no app user can read.
create table if not exists public.integration_secrets (
  name text primary key,
  secret text not null,
  created_at timestamptz not null default now()
);
alter table public.integration_secrets enable row level security;  -- no policies: nobody but service_role
revoke all on public.integration_secrets from anon, authenticated;
grant select, insert, update, delete on public.integration_secrets to service_role;
insert into public.integration_secrets (name, secret)
  values ('meta_leads_sheet', encode(extensions.gen_random_bytes(24), 'hex'))
  on conflict (name) do nothing;

create or replace function public.ingest_meta_lead(p_secret text, p_lead jsonb) returns uuid
  language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
  v_owner uuid := '87133383-89c3-468e-96b5-1cce2455edc7';  -- Krishna (admin) owns ad leads
  v_phone text := nullif(regexp_replace(coalesce(p_lead->>'phone', ''), '[^0-9+]', '', 'g'), '');
begin
  if p_secret is null or p_secret <> (select secret from integration_secrets where name = 'meta_leads_sheet') then
    raise exception 'bad secret';
  end if;
  if v_phone is not null and left(v_phone, 1) <> '+' then
    v_phone := '+' || v_phone;           -- Meta usually sends +E.164; digits-only gets a '+'
  end if;
  if v_phone is not null and v_phone !~ '^\+[1-9][0-9]{6,14}$' then
    v_phone := null;                     -- keep the lead, drop an unusable number (raw stays in answers)
  end if;
  insert into b2c_leads (owner_id, source, meta_lead_id, campaign_name, ad_name, form_name,
                         full_name, phone_e164, email, answers, ring_size, bangle_size, bracelet_size,
                         created_at)
  values (v_owner, 'meta_lead_form', nullif(p_lead->>'meta_lead_id', ''),
          coalesce(p_lead->>'campaign_name', ''), coalesce(p_lead->>'ad_name', ''),
          coalesce(p_lead->>'form_name', ''), coalesce(p_lead->>'full_name', ''), v_phone,
          coalesce(p_lead->>'email', ''), coalesce(p_lead->'answers', '{}'::jsonb),
          coalesce(p_lead->>'ring_size', ''), coalesce(p_lead->>'bangle_size', ''),
          coalesce(p_lead->>'bracelet_size', ''),
          coalesce((p_lead->>'created_time')::timestamptz, now()))
  on conflict (meta_lead_id) where meta_lead_id is not null do nothing
  returning id into v_id;
  if v_id is null and v_phone is not null then
    -- Same person again (new form or already chatting with the bot): add the answers, keep the row.
    update b2c_leads set answers = answers || jsonb_build_object(
             coalesce(p_lead->>'meta_lead_id', now()::text), coalesce(p_lead->'answers', '{}'::jsonb))
     where phone_e164 = v_phone and meta_lead_id is distinct from p_lead->>'meta_lead_id'
     returning id into v_id;
  end if;
  return v_id;
exception when unique_violation then
  update b2c_leads set answers = answers || coalesce(p_lead->'answers', '{}'::jsonb)
   where phone_e164 = v_phone returning id into v_id;
  return v_id;
end $$;
revoke all on function public.ingest_meta_lead(text, jsonb) from public;
grant execute on function public.ingest_meta_lead(text, jsonb) to anon, authenticated, service_role;
