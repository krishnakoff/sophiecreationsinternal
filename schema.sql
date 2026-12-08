-- Run this once in the Supabase SQL Editor (Project -> SQL Editor -> New query).
-- Creates both tables, enables realtime, and locks writes to signed-in users only.

create extension if not exists pgcrypto;

-- ---------- leads (Outreach CRM) ----------
-- stage lifecycle: prospect -> contacted -> conversation -> sampling -> client (dead is
-- reachable from any stage). There's no separate "responded" stage - a reply jumps straight
-- from contacted to conversation, since once someone replies you're already talking to them.
-- revive is reachable from client - a signed client who's gone quiet but isn't dead, worth
-- actively pushing for another/repeat order; from revive a lead can go back to client (they
-- ordered again) or to dead (they won't reorder). contacted_at drives the day 1/4/7/10 auto
-- follow-up cadence; next_action_date/next_action_type are the manual "what's next" fields once
-- a lead is past that auto-cadence stage (conversation/sampling/revive). responded_at just
-- records when the first reply landed, independent of stage.
create table if not exists public.leads (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid references auth.users(id) default auth.uid(),
  lead_owner text,
  company text not null,
  country text default '',
  contact text default '',
  email text default '',
  product text default '',
  added_date date not null default current_date,
  contacted_at date,
  responded_at timestamptz,
  steps_completed int not null default 0,
  next_action_date date,
  next_action_type text check (next_action_type in ('email', 'call')),
  stage text not null default 'prospect'
    check (stage in ('prospect', 'contacted', 'conversation', 'sampling', 'client', 'revive', 'dead')),
  lost_reason text,
  priority boolean not null default false,
  emailed boolean not null default false,
  called boolean not null default false,
  called_at date,
  call_response text,
  notes text default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Client profile fields (migrations/2026-11-26-client-profiles.sql): what the client buys,
-- samples held on memo, contact people and shipping profiles. Shown in the CRM profile panel.
alter table public.leads
  add column if not exists legal_name text default '',
  add column if not exists product_categories text[] not null default '{}',
  add column if not exists samples_on_memo text default '',
  add column if not exists contacts jsonb not null default '[]'::jsonb,
  add column if not exists shipping_addresses jsonb not null default '[]'::jsonb,
  add column if not exists billing_address text default '',
  -- migrations/2026-11-27-pricing-rules.sql: internal markups/terms for quoting this client
  add column if not exists pricing_rules text default '';

-- ---------- outbound_emails (per-person log of first-time-recipient emails) ----------
-- Populated by Claude scanning Gmail on request (see CLAUDE.md) — not written by the web app.
-- Drives the weekly "who reached out to how many people" rollup and flips a lead from
-- prospect -> contacted (first outbound) and contacted -> conversation (a reply lands in the thread).
create table if not exists public.outbound_emails (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) default auth.uid(),
  recipient_email text not null,
  lead_id uuid references public.leads(id) on delete set null,
  thread_id text,
  sent_at timestamptz not null,
  created_at timestamptz not null default now()
);

-- ---------- todo_items (legacy tier-based to-do list, unused by the app) ----------
-- Superseded by todo_outline below, which every account now uses. Kept (not dropped) for
-- historical/rollback value only — the app no longer reads or writes this table.
create table if not exists public.todo_items (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) default auth.uid(),
  tier int not null,
  position int not null,
  title text not null,
  note text default '',
  done boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------- todo_outline (nested outline to-do list, shared by every account) ----------
-- A tree: parent_id points to the containing node (null = top-level section). list_style is
-- how THIS node renders inside its parent's list: 'none' (a heading/paragraph, no marker),
-- 'numbered', or 'dashed'. content may contain **bold** spans, rendered as <strong>. Only
-- list_style != 'none' nodes are checkable (done); checking one collapses it into a
-- "Completed" section in the UI without changing its place in the tree. position is numeric
-- (not int) so the app can insert a new line between two existing siblings (e.g. 5.5 between
-- 5 and 6) without renumbering every row after it — that's what makes pressing Enter mid-list
-- fast instead of cascading position updates across the whole section.
create table if not exists public.todo_outline (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) default auth.uid(),
  parent_id uuid references public.todo_outline(id) on delete cascade,
  position numeric not null default 0,
  list_style text not null default 'none' check (list_style in ('none', 'numbered', 'dashed')),
  content text not null default '',
  done boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------- daily_musts ("3 Musts Today" — one fixed daily habit + two carried-over focus items) ----------
-- slot 1 is always the fixed "make 5 cold calls or send 5 cold emails" habit — reset_date tracks
-- the last Hong-Kong calendar date its done=true applies to; the app treats it as unchecked once
-- reset_date is stale (a new HK day has started) and only the owner's own session writes that
-- reset back, since RLS only allows writing your own rows. Slots 2/3 are free text either person
-- types in by hand for whatever's most revenue-driving that day — they carry over unchanged
-- across days (no date gating) until checked done, at which point the app clears content back to
-- '' immediately so the slot is ready for the next thing. None of the three slots archive when
-- checked — done items just disappear from the card instead of collapsing into a history list.
create table if not exists public.daily_musts (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) default auth.uid(),
  slot smallint not null check (slot in (1, 2, 3)),
  content text not null default '',
  done boolean not null default false,
  reset_date date,
  updated_at timestamptz not null default now(),
  unique (owner_id, slot)
);

-- ---------- candidates (hiring log — everyone interviewed, for any role) ----------
-- Not shown anywhere in the web app; written and queried from chat (see CLAUDE.md). One row per
-- interview: the same person interviewing for a second role gets a second row, matched up by
-- email. role is free text (e.g. 'social_media_manager', 'erp_admin', 'video_editor') so a new role needs no schema
-- change. scores is a jsonb scorecard whose keys vary by role (VA: comms/gut/social/design,
-- editors: whatever criteria get used) — numeric, decimals allowed. also_fit_for tags other
-- roles someone could fill (e.g. 'video_editor', 'ecom', 'erp_admin') so a future search for
-- that role finds them even though they interviewed for something else. verdict keeps the exact
-- wording; status is the normalized, filterable version of it.
create table if not exists public.candidates (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) default auth.uid(),
  role text not null,
  occupation text,
  name text not null,
  emails text[] not null default '{}',
  hourly_rate_usd numeric(6, 2),
  age text,
  availability text,
  status text not null default 'pending'
    check (status in ('hire', 'second_interview', 'maybe', 'keep_on_file', 'no', 'no_show', 'pending')),
  verdict text,
  notes text default '',
  red_flags text,
  scores jsonb not null default '{}',
  also_fit_for text[] not null default '{}',
  interviewed_on date,
  whatsapp text,
  interview_1 text,  -- link to first interview: Drive Meet folder (notes + recording) or the recording
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.candidates add column if not exists interview_1 text;
alter table public.candidates add column if not exists whatsapp text;

-- ---------- team_members (company org chart, rendered on the Team tab) ----------
-- Company-wide, not per-owner: the Team tab shows every active row no matter whose name is
-- selected in the owner switch. The chart is a tree built from reports_to (null = the top of the
-- org), with position ordering siblings left to right. Read-only in the web app; added/edited from
-- chat (see CLAUDE.md). status 'former' keeps someone on record after they leave without showing
-- them on the chart. candidate_id links a hire back to their interview row in candidates.
create table if not exists public.team_members (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) default auth.uid(),
  name text not null,
  title text not null default '',
  focus text default '',
  emails text[] not null default '{}',
  reports_to uuid references public.team_members(id) on delete set null,
  position numeric not null default 0,
  candidate_id uuid references public.candidates(id) on delete set null,
  start_date date,
  status text not null default 'active' check (status in ('active', 'former')),
  notes text default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------- orders ("waiting on" tracker, rendered on the Orders tab) ----------
-- One row per open sample or bulk order sitting with a factory — the things nobody's to-do list
-- shows because the next move is someone else's. Company-wide like team_members: the Orders tab
-- shows every row whichever name is selected, and owner_id is whoever is handling it.
-- last_update_on is the date the factory last gave a real update (photo, status, ship date) — the
-- app flags a row once that goes stale (3+ days) while it's still being made, or once promised_on
-- has passed. The sample_* / return_by / returned fields only apply to kind = 'sample': what the
-- client was billed, whether any mold fee is refundable, and when loaned samples must come back.
create table if not exists public.orders (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) default auth.uid(),
  client text not null,
  reference text default '',
  item text not null,
  kind text not null default 'bulk' check (kind in ('sample', 'bulk')),
  factory text default '',
  stage text not null default 'production'
    check (stage in ('design', 'sampling', 'production', 'qc', 'ready', 'shipped', 'delivered', 'on_hold', 'cancelled')),
  promised_on date,
  last_update_on date,
  last_update text default '',
  next_check_on date,
  sample_billed_usd numeric(10, 2),
  mold_fee_refundable boolean,
  return_by date,
  returned boolean not null default false,
  notes text default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------- cash (payables / receivables / client money, rendered on the Cash tab) ----------
-- Liquidity is tight, so every committed payment is tracked until it's paid. One row per expected
-- movement of money: direction 'out' (we owe it), 'in' (we're expecting it), or 'held' (a client
-- prepayment we hold and owe back in goods — spending it on other bills is how outflow quietly
-- outruns inflow). Company-wide like orders. Amounts are in USD; amount_usd may be null when the
-- figure isn't known yet. status: planned -> approved -> paid ('paid' means received for 'in'
-- rows, and goods delivered for 'held' rows); 'deferred' parks a payment on purpose.
create table if not exists public.cash_items (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) default auth.uid(),
  direction text not null default 'out' check (direction in ('out', 'in', 'held')),
  counterparty text not null,
  description text default '',
  category text not null default 'other'
    check (category in ('goods', 'shipping', 'tax_legal', 'fixed', 'staff', 'director', 'bank', 'client', 'other')),
  amount_usd numeric(12, 2),
  due_on date,
  status text not null default 'planned'
    check (status in ('planned', 'approved', 'paid', 'deferred', 'cancelled')),
  paid_on date,
  funded_by text default '',
  reference text default '',
  notes text default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Latest known balance per bank account; cash on hand on the Cash tab is the sum of these.
create table if not exists public.cash_accounts (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) default auth.uid(),
  account text not null,
  balance_usd numeric(12, 2) not null default 0,
  as_of date not null default current_date,
  notes text default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- B2C orders: private-client deals being pushed toward "Sai Ram" (delivered AND paid).
-- Stages mirror the B2C Lead Management Sheet's CRM Stage column. The sheet stays the ledger
-- (revenue, cost, commission); this table is the action layer: who it's waiting on, the next
-- action, and what's still owed.
create table if not exists public.b2c_orders (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) default auth.uid(),
  salesperson text not null default '',
  client text not null,
  contact text default '',
  item text not null default '',
  reference text default '',
  source text default '',
  stage text not null default 'design_pricing'
    check (stage in ('story', 'design_pricing', 'in_production', 'ready_to_ship', 'in_transit',
                     'delivered', 'sai_ram', 'on_hold', 'cancelled')),
  waiting_on text check (waiting_on in ('client', 'salesperson', 'factory', 'us')),
  currency text not null default 'USD' check (currency in ('USD', 'HKD')),
  invoice_amount numeric(12, 2),
  deposit_amount numeric(12, 2),
  deposit_on date,
  balance_due numeric(12, 2),
  balance_received_on date,
  promised_on date,
  next_action text default '',
  next_action_on date,
  last_update_on date,
  last_update text default '',
  notes text default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------- keep updated_at fresh ----------
create or replace function public.touch_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists leads_touch_updated_at on public.leads;
create trigger leads_touch_updated_at before update on public.leads
  for each row execute function public.touch_updated_at();

drop trigger if exists todo_items_touch_updated_at on public.todo_items;
create trigger todo_items_touch_updated_at before update on public.todo_items
  for each row execute function public.touch_updated_at();

drop trigger if exists daily_musts_touch_updated_at on public.daily_musts;
create trigger daily_musts_touch_updated_at before update on public.daily_musts
  for each row execute function public.touch_updated_at();

drop trigger if exists candidates_touch_updated_at on public.candidates;
create trigger candidates_touch_updated_at before update on public.candidates
  for each row execute function public.touch_updated_at();

drop trigger if exists team_members_touch_updated_at on public.team_members;
create trigger team_members_touch_updated_at before update on public.team_members
  for each row execute function public.touch_updated_at();

drop trigger if exists orders_touch_updated_at on public.orders;
create trigger orders_touch_updated_at before update on public.orders
  for each row execute function public.touch_updated_at();

drop trigger if exists cash_items_touch_updated_at on public.cash_items;
create trigger cash_items_touch_updated_at before update on public.cash_items
  for each row execute function public.touch_updated_at();

drop trigger if exists cash_accounts_touch_updated_at on public.cash_accounts;
create trigger cash_accounts_touch_updated_at before update on public.cash_accounts
  for each row execute function public.touch_updated_at();

drop trigger if exists b2c_orders_touch_updated_at on public.b2c_orders;
create trigger b2c_orders_touch_updated_at before update on public.b2c_orders
  for each row execute function public.touch_updated_at();

-- ---------- row level security: everyone signed in can read everything; you can only write your own rows ----------
alter table public.leads enable row level security;
alter table public.todo_items enable row level security;
alter table public.outbound_emails enable row level security;
alter table public.todo_outline enable row level security;
alter table public.daily_musts enable row level security;
alter table public.candidates enable row level security;
alter table public.team_members enable row level security;
alter table public.orders enable row level security;
alter table public.cash_items enable row level security;
alter table public.cash_accounts enable row level security;
alter table public.b2c_orders enable row level security;

drop policy if exists "authenticated full access" on public.leads;
drop policy if exists "authenticated read all" on public.leads;
drop policy if exists "authenticated insert own" on public.leads;
drop policy if exists "authenticated update own" on public.leads;
drop policy if exists "authenticated delete own" on public.leads;
create policy "authenticated read all" on public.leads
  for select using (auth.role() = 'authenticated');
create policy "authenticated insert own" on public.leads
  for insert with check (auth.uid() = owner_id);
create policy "authenticated update own" on public.leads
  for update using (auth.uid() = owner_id) with check (auth.uid() = owner_id);
create policy "authenticated delete own" on public.leads
  for delete using (auth.uid() = owner_id);

drop policy if exists "authenticated full access" on public.todo_items;
drop policy if exists "authenticated read all" on public.todo_items;
drop policy if exists "authenticated insert own" on public.todo_items;
drop policy if exists "authenticated update own" on public.todo_items;
drop policy if exists "authenticated delete own" on public.todo_items;
create policy "authenticated read all" on public.todo_items
  for select using (auth.role() = 'authenticated');
create policy "authenticated insert own" on public.todo_items
  for insert with check (auth.uid() = owner_id);
create policy "authenticated update own" on public.todo_items
  for update using (auth.uid() = owner_id) with check (auth.uid() = owner_id);
create policy "authenticated delete own" on public.todo_items
  for delete using (auth.uid() = owner_id);

drop policy if exists "authenticated read all" on public.outbound_emails;
drop policy if exists "authenticated insert own" on public.outbound_emails;
drop policy if exists "authenticated update own" on public.outbound_emails;
drop policy if exists "authenticated delete own" on public.outbound_emails;
create policy "authenticated read all" on public.outbound_emails
  for select using (auth.role() = 'authenticated');
create policy "authenticated insert own" on public.outbound_emails
  for insert with check (auth.uid() = owner_id);
create policy "authenticated update own" on public.outbound_emails
  for update using (auth.uid() = owner_id) with check (auth.uid() = owner_id);
create policy "authenticated delete own" on public.outbound_emails
  for delete using (auth.uid() = owner_id);

drop policy if exists "authenticated read all" on public.todo_outline;
drop policy if exists "authenticated insert own" on public.todo_outline;
drop policy if exists "authenticated update own" on public.todo_outline;
drop policy if exists "authenticated delete own" on public.todo_outline;
create policy "authenticated read all" on public.todo_outline
  for select using (auth.role() = 'authenticated');
create policy "authenticated insert own" on public.todo_outline
  for insert with check (auth.uid() = owner_id);
create policy "authenticated update own" on public.todo_outline
  for update using (auth.uid() = owner_id) with check (auth.uid() = owner_id);
create policy "authenticated delete own" on public.todo_outline
  for delete using (auth.uid() = owner_id);

drop policy if exists "authenticated read all" on public.daily_musts;
drop policy if exists "authenticated insert own" on public.daily_musts;
drop policy if exists "authenticated update own" on public.daily_musts;
drop policy if exists "authenticated delete own" on public.daily_musts;
create policy "authenticated read all" on public.daily_musts
  for select using (auth.role() = 'authenticated');
create policy "authenticated insert own" on public.daily_musts
  for insert with check (auth.uid() = owner_id);
create policy "authenticated update own" on public.daily_musts
  for update using (auth.uid() = owner_id) with check (auth.uid() = owner_id);
create policy "authenticated delete own" on public.daily_musts
  for delete using (auth.uid() = owner_id);

drop policy if exists "authenticated read all" on public.candidates;
drop policy if exists "authenticated insert own" on public.candidates;
drop policy if exists "authenticated update own" on public.candidates;
drop policy if exists "authenticated delete own" on public.candidates;
create policy "authenticated read all" on public.candidates
  for select using (auth.role() = 'authenticated');
create policy "authenticated insert own" on public.candidates
  for insert with check (auth.uid() = owner_id);
create policy "authenticated update own" on public.candidates
  for update using (auth.uid() = owner_id) with check (auth.uid() = owner_id);
create policy "authenticated delete own" on public.candidates
  for delete using (auth.uid() = owner_id);

drop policy if exists "authenticated read all" on public.team_members;
drop policy if exists "authenticated insert own" on public.team_members;
drop policy if exists "authenticated update own" on public.team_members;
drop policy if exists "authenticated delete own" on public.team_members;
create policy "authenticated read all" on public.team_members
  for select using (auth.role() = 'authenticated');
create policy "authenticated insert own" on public.team_members
  for insert with check (auth.uid() = owner_id);
create policy "authenticated update own" on public.team_members
  for update using (auth.uid() = owner_id) with check (auth.uid() = owner_id);
create policy "authenticated delete own" on public.team_members
  for delete using (auth.uid() = owner_id);

drop policy if exists "authenticated read all" on public.orders;
drop policy if exists "authenticated insert own" on public.orders;
drop policy if exists "authenticated update own" on public.orders;
drop policy if exists "authenticated delete own" on public.orders;
create policy "authenticated read all" on public.orders
  for select using (auth.role() = 'authenticated');
create policy "authenticated insert own" on public.orders
  for insert with check (auth.uid() = owner_id);
create policy "authenticated update own" on public.orders
  for update using (auth.uid() = owner_id) with check (auth.uid() = owner_id);
create policy "authenticated delete own" on public.orders
  for delete using (auth.uid() = owner_id);

drop policy if exists "authenticated read all" on public.cash_items;
drop policy if exists "authenticated insert own" on public.cash_items;
drop policy if exists "authenticated update own" on public.cash_items;
drop policy if exists "authenticated delete own" on public.cash_items;
create policy "authenticated read all" on public.cash_items
  for select using (auth.role() = 'authenticated');
create policy "authenticated insert own" on public.cash_items
  for insert with check (auth.uid() = owner_id);
create policy "authenticated update own" on public.cash_items
  for update using (auth.uid() = owner_id) with check (auth.uid() = owner_id);
create policy "authenticated delete own" on public.cash_items
  for delete using (auth.uid() = owner_id);

drop policy if exists "authenticated read all" on public.cash_accounts;
drop policy if exists "authenticated insert own" on public.cash_accounts;
drop policy if exists "authenticated update own" on public.cash_accounts;
drop policy if exists "authenticated delete own" on public.cash_accounts;
create policy "authenticated read all" on public.cash_accounts
  for select using (auth.role() = 'authenticated');
create policy "authenticated insert own" on public.cash_accounts
  for insert with check (auth.uid() = owner_id);
create policy "authenticated update own" on public.cash_accounts
  for update using (auth.uid() = owner_id) with check (auth.uid() = owner_id);
create policy "authenticated delete own" on public.cash_accounts
  for delete using (auth.uid() = owner_id);

drop policy if exists "authenticated read all" on public.b2c_orders;
drop policy if exists "authenticated insert own" on public.b2c_orders;
drop policy if exists "authenticated update own" on public.b2c_orders;
drop policy if exists "authenticated delete own" on public.b2c_orders;
create policy "authenticated read all" on public.b2c_orders
  for select using (auth.role() = 'authenticated');
create policy "authenticated insert own" on public.b2c_orders
  for insert with check (auth.uid() = owner_id);
create policy "authenticated update own" on public.b2c_orders
  for update using (auth.uid() = owner_id) with check (auth.uid() = owner_id);
create policy "authenticated delete own" on public.b2c_orders
  for delete using (auth.uid() = owner_id);


-- ---------- Data API grants ----------
-- From 30 Oct 2026 Supabase no longer auto-grants API access to NEW tables in "public": a table
-- without an explicit grant returns "permission denied" to supabase-js / PostgREST. Tables that
-- existed before then keep their grants; these lines are idempotent and make it explicit. Every
-- new table must be added here (and in the same migration that creates it). anon is deliberately
-- not granted: the app requires sign-in, and RLS policies above only admit authenticated users.
grant select, insert, update, delete on
  public.leads, public.outbound_emails, public.todo_items, public.todo_outline,
  public.daily_musts, public.candidates, public.team_members, public.orders,
  public.cash_items, public.cash_accounts, public.b2c_orders
  to authenticated, service_role;
revoke all on public.b2c_orders from anon; -- default privileges would otherwise hand anon access

create index if not exists leads_owner_id_idx on public.leads(owner_id);
create index if not exists todo_items_owner_id_idx on public.todo_items(owner_id);
create index if not exists outbound_emails_owner_id_idx on public.outbound_emails(owner_id);
create index if not exists outbound_emails_sent_at_idx on public.outbound_emails(sent_at);
create index if not exists outbound_emails_recipient_idx on public.outbound_emails(recipient_email);
create index if not exists todo_outline_owner_id_idx on public.todo_outline(owner_id);
create index if not exists todo_outline_parent_id_idx on public.todo_outline(parent_id);
create index if not exists daily_musts_owner_id_idx on public.daily_musts(owner_id);
alter table public.candidates add column if not exists occupation text;
create index if not exists candidates_role_idx on public.candidates(role);
create index if not exists candidates_emails_idx on public.candidates using gin (emails);
create index if not exists team_members_reports_to_idx on public.team_members(reports_to);
create index if not exists orders_stage_idx on public.orders(stage);
create index if not exists cash_items_status_due_idx on public.cash_items(status, due_on);
create index if not exists b2c_orders_stage_idx on public.b2c_orders(stage);

-- ---------- realtime: push live changes to every connected browser ----------
alter publication supabase_realtime add table public.leads;
alter publication supabase_realtime add table public.todo_items;
alter publication supabase_realtime add table public.outbound_emails;
alter publication supabase_realtime add table public.todo_outline;
alter publication supabase_realtime add table public.daily_musts;
alter publication supabase_realtime add table public.team_members;
alter publication supabase_realtime add table public.orders;
alter publication supabase_realtime add table public.cash_items;
alter publication supabase_realtime add table public.cash_accounts;
alter publication supabase_realtime add table public.b2c_orders;

-- ---------- seed the 30 priority items (safe to run once; skipped if already seeded) ----------
-- Requires the admin account (Sanjay) to already exist (Authentication -> Users -> Add user, email sanjay@sophiecreations.net).
insert into public.todo_items (owner_id, tier, position, title, note, done)
select (select id from auth.users where email = 'sanjay@sophiecreations.net'), tier, position, title, note, done
from (values
  (1, 1, 'Invoice MBM for the display stands', 'Quotation already sent — stands are ready, just waiting on payment.', false),
  (1, 2, 'Invoice Chandra and collect her deposit', 'Necklace drawings are done — issue the invoice and take the deposit.', false),
  (1, 3, 'Collect Kamlesh''s strap and send his invoice', 'AP watch strap in 18K rose gold — collect and bill it.', false),
  (1, 4, 'Collect deposit on the confirmed watch boxes', '16 styles confirmed — get the deposit locked in.', false),
  (1, 5, 'Settle Hemal''s balance so delivery can release', 'Delivery''s on hold — resolve the balance conversation first.', false),
  (1, 6, 'Get Ramesh Nandwani''s bangle out the door', 'Delivery date''s already passed — close this out.', false),

  (2, 1, 'Confirm and close Anup''s watches', 'He''s chosen a few — get the confirmation.', false),
  (2, 2, 'Send Anup a quote on the 1ct diamond necklace', 'It''s already on his books to get.', false),
  (2, 3, 'Get Anmol''s diamond options to Renu', 'For her solitaire and ring band — a few nice pieces are ready to offer.', false),
  (2, 4, 'Follow up on Meera Kam''s pink diamond ring', 'Source the stone and keep it moving.', false),
  (2, 5, 'Contact Jeetu about jewellery', 'Warm, unqualified — a quick call to size it up.', false),
  (2, 6, 'Follow up with Rajesh Bhojwani', 'He wants to buy — don''t let this go cold.', false),
  (2, 7, 'Sell the TJC silver stock sitting in GC', 'Inventory sitting idle — convert it to cash.', false),
  (2, 8, 'Chase Anmol for the Raveena Parvani update', 'Quick check-in to see where this stands.', false),

  (3, 1, 'Fix a wake time and be at your desk by 9:30', '7:30am wake, 9:30am start — make it non-negotiable.', false),
  (3, 2, 'Plan the day for 10 minutes each morning', 'In order of dollar impact — this list is the input.', false),
  (3, 3, 'Set fixed phone-check windows', 'e.g. 12:30 and evening — instead of all day.', false),
  (3, 4, 'Stop defaulting to WhatsApp for anything that needs a record', 'Invoices, confirmations, payment asks — keep those trackable.', false),

  (4, 1, 'Check the watch box renderings on your laptop', 'Flagged as your action item from yesterday''s MBM meeting.', false),
  (4, 2, 'Visit the jewelry box factory this week', 'Also from yesterday''s meeting — shipments are tracking for early September.', false),
  (4, 3, 'Send Ranvir the new product images and styles', 'Keeps the line expanding beyond the current 16 styles.', false),
  (4, 4, 'Push Liwan for final box pricing', 'Confirm pricing and the sample delivery date.', false),

  (5, 1, 'Hire 1–2 commission-only salespeople', 'Outbound stops being bottlenecked on you alone.', false),
  (5, 2, 'Scope 2–3 new products for your existing clients', 'Includes the new ring/collection line — use AI tools to speed up design.', false),
  (5, 3, 'Set a daily outbound number and track it', 'e.g. 5 new contacts a day — make outreach a habit, not a mood.', false),
  (5, 4, 'Get retail-store videography going', 'Cheap asset that compounds foot traffic over time.', false),

  (6, 1, 'Progress the new bank loan', 'Deepu''s introduction — unlocks capital for inventory and growth.', false),
  (6, 2, 'Scout pop-up store / storefront locations', 'Where to book, what it costs.', false),
  (6, 3, 'Get a lawyer engaged', 'Formalize the commission structures and loan terms before they scale.', false),
  (6, 4, 'Explore client segments beyond your current base', 'Most clients are Indian — test other nationalities and markets.', false)
) as seed(tier, position, title, note, done)
where not exists (select 1 from public.todo_items);

-- ---------- seed the "3 Musts Today" slots for both accounts (safe to run once) ----------
insert into public.daily_musts (owner_id, slot, content, done)
select owner_id, slot, content, false
from (values
  ('87133383-89c3-468e-96b5-1cce2455edc7'::uuid, 1, 'Make 5 cold calls or send 5 cold emails'),
  ('87133383-89c3-468e-96b5-1cce2455edc7'::uuid, 2, ''),
  ('87133383-89c3-468e-96b5-1cce2455edc7'::uuid, 3, ''),
  ('cd66a924-67ec-4ecf-90a9-54edc57d3966'::uuid, 1, 'Make 5 cold calls or send 5 cold emails'),
  ('cd66a924-67ec-4ecf-90a9-54edc57d3966'::uuid, 2, ''),
  ('cd66a924-67ec-4ecf-90a9-54edc57d3966'::uuid, 3, '')
) as seed(owner_id, slot, content)
where not exists (select 1 from public.daily_musts);
-- Outreach contact list: every domain / address / company outbound must NOT cold-email
-- (clients, active conversations, people who replied, opted out or blocked us, suppliers,
-- internal, dead addresses). Doubles as a high-level "who have we spoken to" view; the
-- 'replied' group is the re-engagement pool. Shown in a collapsed section on the CRM tab.
create table if not exists public.outreach_contacts (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) default auth.uid(),
  entry text not null unique,
  kind text not null default 'domain' check (kind in ('domain', 'email', 'company')),
  category text not null
    check (category in ('client', 'active', 'replied', 'opted_out', 'blocked', 'supplier', 'internal', 'dead_address')),
  company text default '',
  reason text default '',
  last_activity_on date,
  source text default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists outreach_contacts_touch_updated_at on public.outreach_contacts;
create trigger outreach_contacts_touch_updated_at before update on public.outreach_contacts
  for each row execute function public.touch_updated_at();

alter table public.outreach_contacts enable row level security;
drop policy if exists "authenticated read all" on public.outreach_contacts;
drop policy if exists "authenticated insert own" on public.outreach_contacts;
drop policy if exists "authenticated update own" on public.outreach_contacts;
drop policy if exists "authenticated delete own" on public.outreach_contacts;
create policy "authenticated read all" on public.outreach_contacts
  for select using (auth.role() = 'authenticated');
create policy "authenticated insert own" on public.outreach_contacts
  for insert with check (auth.uid() = owner_id);
create policy "authenticated update own" on public.outreach_contacts
  for update using (auth.uid() = owner_id) with check (auth.uid() = owner_id);
create policy "authenticated delete own" on public.outreach_contacts
  for delete using (auth.uid() = owner_id);

grant select, insert, update, delete on public.outreach_contacts to authenticated, service_role;
revoke all on public.outreach_contacts from anon;
create index if not exists outreach_contacts_category_idx on public.outreach_contacts(category);
-- (outreach_contacts appended from migrations/2026-11-05-outreach-contacts.sql)

-- Numbers tab (Hormozi-style key figures). Two small tables:
--
-- monthly_financials: one row per calendar month. Revenue / gross profit are copied from the
--   B2C Lead Management Sheet (tab "1": Gross Profit N = before commissions, Z = after) — that
--   sheet stays the ledger and is read-only to us; these rows are a snapshot so the app can chart
--   them. opex_usd is the month's ACTUAL operating expenditure once known (from the accountant /
--   JS / bank statements); null until then. opex_breakdown holds the per-category split.
--
-- opex_budget: the recurring monthly costs we know about (rent share, staff, software...). Their
--   sum is the ESTIMATED monthly opex run-rate, used for runway / true profit until a month has an
--   actual opex figure. Edit amounts here from chat.
create table if not exists public.monthly_financials (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) default auth.uid(),
  month date not null unique check (extract(day from month) = 1),
  orders_count integer,
  revenue_usd numeric(14, 2),
  passthrough_revenue_usd numeric(14, 2) not null default 0, -- transit revenue, excluded from GM %
  gross_profit_usd numeric(14, 2),
  gross_profit_net_usd numeric(14, 2),
  opex_usd numeric(14, 2),
  opex_breakdown jsonb not null default '{}'::jsonb,
  source text default '',
  notes text default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.opex_budget (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) default auth.uid(),
  category text not null default 'other'
    check (category in ('rent', 'staff', 'directors', 'software', 'utilities', 'bank', 'marketing', 'professional', 'other')),
  label text not null,
  monthly_usd numeric(12, 2),
  confirmed boolean not null default false,
  basis text default '',
  active boolean not null default true,
  position integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists monthly_financials_touch_updated_at on public.monthly_financials;
create trigger monthly_financials_touch_updated_at before update on public.monthly_financials
  for each row execute function public.touch_updated_at();
drop trigger if exists opex_budget_touch_updated_at on public.opex_budget;
create trigger opex_budget_touch_updated_at before update on public.opex_budget
  for each row execute function public.touch_updated_at();

alter table public.monthly_financials enable row level security;
alter table public.opex_budget enable row level security;
do $$
declare t text;
begin
  foreach t in array array['monthly_financials', 'opex_budget'] loop
    execute format('drop policy if exists "authenticated read all" on public.%I', t);
    execute format('drop policy if exists "authenticated insert own" on public.%I', t);
    execute format('drop policy if exists "authenticated update own" on public.%I', t);
    execute format('drop policy if exists "authenticated delete own" on public.%I', t);
    execute format('create policy "authenticated read all" on public.%I for select using (auth.role() = ''authenticated'')', t);
    execute format('create policy "authenticated insert own" on public.%I for insert with check (auth.uid() = owner_id)', t);
    execute format('create policy "authenticated update own" on public.%I for update using (auth.uid() = owner_id) with check (auth.uid() = owner_id)', t);
    execute format('create policy "authenticated delete own" on public.%I for delete using (auth.uid() = owner_id)', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated, service_role', t);
    execute format('revoke all on public.%I from anon', t);
  end loop;
end $$;

do $$ begin
  alter publication supabase_realtime add table public.monthly_financials;
exception when duplicate_object then null; end $$;
do $$ begin
  alter publication supabase_realtime add table public.opex_budget;
exception when duplicate_object then null; end $$;

-- Numbers tab v2: bank-statement actuals per month + client/receivable snapshots.
--
-- monthly_financials gains the month's bank-statement totals (all company accounts: Airwallex,
-- Wing Lung, China CITIC; internal transfers and FX conversions excluded):
--   opex_usd                 operating costs EXCLUDING director draws (rent, staff incl. Fitaye
--                            base, software, utilities, bank fees, professional, marketing,
--                            shipping, tax, unidentified other)
--   director_draws_usd       payments to Sanjay / Anmol / Krishna personally
--   cogs_paid_usd            factory / goods payments (cash basis)
--   receipts_usd             money received from clients
--   loan_repayments_usd      loan principal + interest
--   unidentified_cheques_usd Wing Lung cheques with no payee on the statement (inside opex_usd
--                            until identified)
-- numbers_snapshots: small JSON snapshots computed from the B2C Lead Management Sheet (client
-- concentration, order cycle, unpaid invoices), keyed by name.
alter table public.monthly_financials add column if not exists director_draws_usd numeric(14, 2);
alter table public.monthly_financials add column if not exists cogs_paid_usd numeric(14, 2);
alter table public.monthly_financials add column if not exists receipts_usd numeric(14, 2);
alter table public.monthly_financials add column if not exists loan_repayments_usd numeric(14, 2);
alter table public.monthly_financials add column if not exists unidentified_cheques_usd numeric(14, 2);
alter table public.monthly_financials add column if not exists opex_source text default '';

create table if not exists public.numbers_snapshots (
  key text primary key,
  owner_id uuid not null references auth.users(id) default auth.uid(),
  data jsonb not null default '{}'::jsonb,
  as_of date not null default current_date,
  source text default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
drop trigger if exists numbers_snapshots_touch_updated_at on public.numbers_snapshots;
create trigger numbers_snapshots_touch_updated_at before update on public.numbers_snapshots
  for each row execute function public.touch_updated_at();
alter table public.numbers_snapshots enable row level security;
drop policy if exists "authenticated read all" on public.numbers_snapshots;
drop policy if exists "authenticated insert own" on public.numbers_snapshots;
drop policy if exists "authenticated update own" on public.numbers_snapshots;
drop policy if exists "authenticated delete own" on public.numbers_snapshots;
create policy "authenticated read all" on public.numbers_snapshots for select using (auth.role() = 'authenticated');
create policy "authenticated insert own" on public.numbers_snapshots for insert with check (auth.uid() = owner_id);
create policy "authenticated update own" on public.numbers_snapshots for update using (auth.uid() = owner_id) with check (auth.uid() = owner_id);
create policy "authenticated delete own" on public.numbers_snapshots for delete using (auth.uid() = owner_id);
grant select, insert, update, delete on public.numbers_snapshots to authenticated, service_role;
revoke all on public.numbers_snapshots from anon;
do $$ begin
  alter publication supabase_realtime add table public.numbers_snapshots;
exception when duplicate_object then null; end $$;

-- Numbers v3: per-month cost sections {section: {sub-line: usd}} for the Costs by month table.
alter table public.monthly_financials add column if not exists cost_breakdown jsonb not null default '{}'::jsonb;

-- ---------- ideas (Ideas tab; migrations/2026-11-26-ideas.sql) ----------
-- Ideas board: things Krishna/Sanjay want to build or try later (automations, process ideas),
-- with an optional example (e.g. a message that inspired it). Company-wide like team_members:
-- everyone signed in can read; you can only write your own rows. Added from chat (CLAUDE.md "Ideas").
create table if not exists public.ideas (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) default auth.uid(),
  title text not null,
  area text default '',            -- e.g. "B2B + B2C", "CRM / ERP", "Ops"
  details text default '',
  example text default '',         -- a sample message / reference that inspired the idea
  status text not null default 'idea' check (status in ('idea', 'planned', 'in_progress', 'done', 'parked')),
  position numeric not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists ideas_touch_updated_at on public.ideas;
create trigger ideas_touch_updated_at before update on public.ideas
  for each row execute function public.touch_updated_at();

alter table public.ideas enable row level security;
drop policy if exists "authenticated read all" on public.ideas;
drop policy if exists "authenticated insert own" on public.ideas;
drop policy if exists "authenticated update own" on public.ideas;
drop policy if exists "authenticated delete own" on public.ideas;
create policy "authenticated read all" on public.ideas
  for select using (auth.role() = 'authenticated');
create policy "authenticated insert own" on public.ideas
  for insert with check (auth.uid() = owner_id);
create policy "authenticated update own" on public.ideas
  for update using (auth.uid() = owner_id) with check (auth.uid() = owner_id);
create policy "authenticated delete own" on public.ideas
  for delete using (auth.uid() = owner_id);

grant select, insert, update, delete on public.ideas to authenticated, service_role;
revoke all on public.ideas from anon;

do $$ begin
  alter publication supabase_realtime add table public.ideas;
exception when duplicate_object then null; end $$;

-- ---------- b2c_sm (B2C SM tab; migrations/2026-12-03-b2c-sm.sql) ----------
-- B2C social media content ideas. Collapsed row = series / title / reference link / posted;
-- expands to the full concept. Company-wide read, own-row writes, realtime.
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

-- ---------- roles (migrations/2026-12-07-roles.sql) — run after everything above ----------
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
-- Idea attachments: files stored in the private Supabase Storage bucket "idea-files",
-- listed on each idea as [{"name": "...", "path": "<object path in idea-files>", "size": bytes, "added": "YYYY-MM-DD"}].
-- The app downloads them through short-lived signed URLs; only staff (admin / director) can read them.
alter table public.ideas add column if not exists attachments jsonb not null default '[]'::jsonb;

-- Bucket is created via the Storage API (private, 50 MB limit). Read access for staff only:
drop policy if exists "staff read idea files" on storage.objects;
create policy "staff read idea files" on storage.objects
  for select to authenticated
  using (bucket_id = 'idea-files' and public.is_staff());
