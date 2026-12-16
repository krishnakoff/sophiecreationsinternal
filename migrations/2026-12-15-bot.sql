-- Sophie WhatsApp/Instagram bot: conversations, messages, knowledge base, settings, events.
-- Access: admin (Krishna) reads and writes; director (Sanjay) reads only; everyone else nothing.
-- The bot's Supabase function uses the service role, which bypasses RLS.

create table if not exists public.bot_conversations (
  id uuid primary key default gen_random_uuid(),
  channel text not null check (channel in ('whatsapp', 'instagram')),
  customer_id text not null,              -- WhatsApp number (E.164) or Instagram-scoped user id
  customer_name text,
  ig_keyword text,                        -- set when started from an Instagram comment keyword
  status text not null default 'active' check (status in ('active', 'handed_over', 'closed', 'ignored')),
  bot_paused_until timestamptz,           -- set when a human replies; bot stays quiet until then
  lead jsonb not null default '{}'::jsonb, -- the brief the bot has collected
  b2c_order_id uuid,                      -- linked tracker B2C row, once created
  history jsonb not null default '[]'::jsonb, -- model conversation (append-only, exactly as returned)
  last_message_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (channel, customer_id)
);

create table if not exists public.bot_messages (
  id bigserial primary key,
  conversation_id uuid not null references public.bot_conversations(id) on delete cascade,
  direction text not null check (direction in ('in', 'out', 'draft', 'human')), -- draft = shadow-mode suggestion
  text text,
  media jsonb,                            -- [{type, storage_path, mime}] for photos/files
  platform_message_id text unique,        -- WhatsApp/Instagram message id (dedupes webhook retries)
  status text,                            -- sent / delivered / read / failed / approved / rejected
  created_at timestamptz not null default now()
);
create index if not exists bot_messages_conv_idx on public.bot_messages (conversation_id, created_at);

create table if not exists public.bot_events (
  id bigserial primary key,
  conversation_id uuid references public.bot_conversations(id) on delete cascade,
  kind text not null,                     -- update_lead / booking / handover / refusal / error
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists bot_events_conv_idx on public.bot_events (conversation_id, created_at);

create table if not exists public.bot_knowledge (
  id uuid primary key default gen_random_uuid(),
  topic text not null unique,
  content text not null,
  sort int not null default 100,
  active boolean not null default true,
  updated_at timestamptz not null default now(),
  updated_by uuid default auth.uid()
);

create table if not exists public.bot_settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now(),
  updated_by uuid default auth.uid()
);

-- RLS
do $$
declare t text;
begin
  foreach t in array array['bot_conversations','bot_messages','bot_events','bot_knowledge','bot_settings'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists "bot read admin director" on public.%I', t);
    execute format('drop policy if exists "bot write admin" on public.%I', t);
    execute format($p$create policy "bot read admin director" on public.%I for select to authenticated using (public.app_role() in ('admin','director'))$p$, t);
    execute format($p$create policy "bot write admin" on public.%I for all to authenticated using (public.app_role() = 'admin') with check (public.app_role() = 'admin')$p$, t);
  end loop;
end $$;

-- Private storage for photos/files customers send
insert into storage.buckets (id, name, public) values ('bot-media', 'bot-media', false)
on conflict (id) do nothing;
drop policy if exists "bot media read admin director" on storage.objects;
create policy "bot media read admin director" on storage.objects for select to authenticated
  using (bucket_id = 'bot-media' and public.app_role() in ('admin','director'));

-- Default settings (placeholders until Krishna confirms)
insert into public.bot_settings (key, value) values
  ('mode', '"shadow"'::jsonb),                       -- shadow | off_hours | live | off
  ('model', '"claude-opus-5-5"'::jsonb),
  ('working_hours', '{"tz":"Asia/Hong_Kong","days":[1,2,3,4,5,6],"start":"10:00","end":"19:00"}'::jsonb),
  ('call_slots', '{"days":[1,2,3,4,5],"times":["18:00","18:30"],"minutes":15}'::jsonb),
  ('showroom_slots', '{"days":[1,2,3,4,5,6],"times":["11:00","15:00"],"minutes":60}'::jsonb),
  ('closed_dates', '["2026-12-25","2026-12-26","2027-01-01"]'::jsonb),
  ('handover_whatsapp', 'null'::jsonb),              -- Krishna's personal number for alerts
  ('do_not_answer', '[]'::jsonb),                    -- numbers / IG ids the bot must stay silent for
  ('retention_months', '24'::jsonb)
on conflict (key) do nothing;

-- Data API grants (Supabase no longer auto-grants new tables)
grant select, insert, update, delete on public.bot_conversations, public.bot_messages, public.bot_events, public.bot_knowledge, public.bot_settings to authenticated, service_role;
grant usage, select on sequence public.bot_messages_id_seq, public.bot_events_id_seq to authenticated, service_role;

-- Link to the shared B2C lead table (public.b2c_leads, migration 2026-12-16-b2c-leads.sql)
alter table public.bot_conversations add column if not exists b2c_lead_id uuid references public.b2c_leads(id) on delete set null;
create index if not exists bot_conversations_b2c_lead_idx on public.bot_conversations (b2c_lead_id);

-- Raw webhook capture (360dialog posts land here first; processed separately)
create table if not exists public.bot_webhook_raw (
  id bigserial primary key,
  received_at timestamptz not null default now(),
  source text not null default '360dialog',
  payload jsonb,
  raw text,
  processed boolean not null default false
);
alter table public.bot_webhook_raw enable row level security;
drop policy if exists "bot read admin director" on public.bot_webhook_raw;
drop policy if exists "bot write admin" on public.bot_webhook_raw;
create policy "bot read admin director" on public.bot_webhook_raw for select to authenticated using (public.app_role() in ('admin','director'));
create policy "bot write admin" on public.bot_webhook_raw for all to authenticated using (public.app_role() = 'admin') with check (public.app_role() = 'admin');
grant select, insert, update, delete on public.bot_webhook_raw to authenticated, service_role;
grant usage, select on sequence public.bot_webhook_raw_id_seq to authenticated, service_role;
