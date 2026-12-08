# Sophie — shared CRM + priority tracker

This repo is the Sophie web app (`index.html` / `style.css` / `app.js`, static, hosted on
GitHub Pages, backed by Supabase). It's also driven directly from the terminal: instead of
using the web UI, describe a lead or to-do change in chat and update the database directly.
Because `todo_items` and `leads` are realtime-enabled, the change shows up on the live web app
within a second or two — no redeploy needed.

## Roles: Krishna is super admin, Sanjay is a full user

Krishna is the super admin. Sanjay gets every feature the platform has — the same CRM stage
model, priority flags, emailed/called tracking, clickable stat-card filtering, outbound scanning,
everything — applied to his own data, exactly like Krishna's. Nothing in this app is gated by
which of them is asking; the feature set is identical, only the data is scoped per owner (see
"Whose data am I writing?" below).

The one thing that's reserved for Krishna: changes to the platform itself — `index.html`,
`app.js`, `style.css`, `schema.sql`, RLS policies, or anything else that changes how the app
behaves for everyone. If you're in a session with Sanjay and he asks for a new feature, a schema
change, or a fix to how something works (as opposed to "add this lead" / "update my to-do" /
"check my outbound," which are just his own data), say so and hold off until Krishna directs it
— don't make the change on Sanjay's say-so alone, even if it seems like a small tweak.

## Roles (table `public.app_roles`, migration `migrations/2026-12-07-roles.sql`)

Every web-app login has one role, enforced by row-level security:

| Role | Who | Can see | Can change |
|---|---|---|---|
| `admin` | Krishna | everything | own rows everywhere, incl. Cash + Numbers |
| `director` | Sanjay | everything | own rows everywhere **except Cash and Numbers** (read-only there); Orders only his own rows |
| `social_media` | staff login | **B2C SM tab only** | add B2C SM ideas, tick any idea as posted, delete own |

A login with no `app_roles` row sees nothing. Roles are set with the service_role key only (never
from the app). Don't change a role, or add a new login, unless Krishna asks.

**The service_role key in `.env` bypasses all of this**, so in a session with Sanjay apply the
director limits yourself: don't insert/update/delete `cash_items`, `cash_accounts`,
`monthly_financials`, `opex_budget` or `numbers_snapshots` (read them freely; if Sanjay reports a
payment or balance, tell him Krishna updates Cash and offer to put it in a "Tracker update" email
to info@), and only write `orders` rows with Sanjay's `owner_id`.

## Start of every session

Run `git pull` in this folder before anything else, so both Krishna's and Sanjay's Claude are
working from the same, latest version of these instructions.

## This backend already exists — do not re-provision it

There is exactly **one** Supabase project behind this app, already fully set up:
`config.js` already has the real project URL and anon key (committed, live, pushed),
`schema.sql` has already been run against it (both tables, RLS policies, and the seed data all
exist), and login accounts for both Sanjay and Krishna already exist under
*Authentication -> Users*. If you (or a fresh Claude session with no memory of this) are asked
to "finish setting up Supabase," the actual remaining step is almost certainly just **getting
the `.env` file below onto this machine** — not creating a new project, not re-running
`schema.sql`, and not creating new accounts. Re-running `schema.sql` is safe (it's idempotent),
but creating a second Supabase project would split the data in two and break the shared
CRM/to-do model the whole app depends on.

## Local setup required

This only works if a `.env` file exists in this directory (never commit it — it's gitignored)
with:

```
DATABASE_URL=...
SUPABASE_URL=https://grkqbudhjxxewrhpdjtz.supabase.co
SUPABASE_SERVICE_ROLE_KEY=...
```

These are the same three values used everywhere else this project runs — get them from
whoever set up your machine (don't regenerate/rotate them without checking, since that would
break the other person's local setup too). The service_role key bypasses row-level security
entirely — treat it like a password. Never print it in full, never commit it, never put it in
`config.js` (that file only ever gets the public anon key).

## Whose data am I writing?

Both tables have an `owner_id` (uuid). The two accounts:

| Name    | owner_id                              |
|---------|----------------------------------------|
| Sanjay  | `cd66a924-67ec-4ecf-90a9-54edc57d3966` |
| Krishna | `87133383-89c3-468e-96b5-1cce2455edc7` |

**Before writing anything, confirm which person is chatting right now** (ask if it isn't
obvious from context) and use their `owner_id` on every insert/update. Never write to the other
person's `owner_id` unless they explicitly say the item belongs to that person — e.g. "add this
to Sanjay's list" while Krishna is chatting.

Reads (`select`) can freely cross both owners — that's the point, so either of you can check in
on the other's data. Writes must stay scoped to whoever is actually chatting.

**`owner_id` vs `lead_owner`** on `leads` are different things. `owner_id` is the technical field
above — whose tab a lead shows under, and (in principle, though all writes currently go through
this service_role key anyway) who's allowed to edit it. `lead_owner` is a free-text business
attribution field — literally whoever reached out to that company first, as a name. These
usually match, but not always: a lead can be jointly worked (`lead_owner: "Krishna & Sanjay"`)
while still needing a single `owner_id` for tab-filtering purposes — pick either person's id in
that case, it's just a technical default, `lead_owner` is the fact that actually matters. When
told "X is my lead" / "Y is Sanjay's", that's telling you `lead_owner` (and normally `owner_id`
too, unless it's a joint one).

## Adding a CRM lead

**This CRM is strictly for B2B retail/wholesale clients — companies buying jewelry to resell or
manufacture with.** Never add a B2C individual customer here, even if they show up in Gmail with
a sales invoice, a costing email, or an active order (e.g. Chloe's SI-numbered invoice emails to
individuals like Jeetu Ramchandani, Jasmine Mehta, Jyoti Bhagchandani — these are personal
customers, not retail-client leads). B2C deals live in `b2c_orders` (the **B2C** tab — see the
B2C section below), never in `leads`. If a Gmail scan turns up a personal
sale, at most flag it back ("saw an invoice for X, might be worth checking off your to-do") —
don't create or touch a `leads` row for it.

Table `public.leads`. A lead moves through `stage`:

`prospect` -> `contacted` -> `conversation` -> `sampling` -> `client`
(`dead` is reachable from any stage, with an optional `lost_reason`).

There's no separate `responded` stage — the moment a reply lands, a lead goes straight from
`contacted` to `conversation` (once they've replied, you're already talking to them, so pausing
on an intermediate "responded" stage didn't add anything). `responded_at` still gets stamped as
a plain timestamp of when that first reply came in, independent of stage.

- **`prospect`** — identified as worth reaching out to (by research, Apollo, Google, a
  referral), but no email has gone out yet. This is the default for anything added from a
  "here's a company we should target" conversation.
- **`contacted`** — the first outbound email has actually gone out. Don't set this by hand from
  a chat request like "add this lead" — it gets set automatically by the outbound-email scan
  below, which stamps `contacted_at` and starts the day 1/4/7/10 cadence
  (`steps_completed`, 0–4, tracks how far through it they are).
- **`conversation` / `sampling` / `client`** — manual judgment calls, except the initial
  `contacted` -> `conversation` flip on a reply (see the Gmail scan below, which is mechanical).
  Advance these when told to ("sample's out the door" -> `sampling`; "they signed" -> `client`).
  `next_action_date` + `next_action_type` (`"email"` or `"call"`) hold the manual next step once
  a lead is past `contacted`.
- **`revive`** — a signed `client` who's gone quiet (no repeat order in a while) but hasn't
  declined — set this when told to keep actively pushing them for another order ("they haven't
  reordered in months, let's push" -> `revive`). From `revive` a lead goes back to `client` once
  they order again, or to `dead` if you're told they genuinely won't reorder. Same
  `next_action_date`/`next_action_type` manual-next-step fields apply here as in
  `conversation`/`sampling`.
- **`dead`** — set `lost_reason` if you're told why (no budget, went silent, chose a competitor,
  not a fit).

**`priority`** (boolean, default false) is separate from stage — set it when told a lead is
worth pushing hard on ("favourite this one", "don't let this go cold"). It pins the lead to the
top of the table with a star, regardless of what stage it's in. Leave it set until the lead
closes (`client`) or explicitly declines (`dead` + a real reason) — don't clear it just because
follow-up is slow or they've gone quiet for a bit. Put the *why* in `notes` when you set it
("perfect match, push to close") so the reason is visible, not just the flag.

**A common request pattern**: "favourite `<company/website>` and mention `<product detail>`" —
possibly for a company that isn't in `leads` yet. Handle it as:
- If no matching row exists (match by domain in `email`, or company name), create one at
  `stage: "prospect"` (don't assume an email's gone out just because it was favourited).
  If you don't have an actual contact email for them, leave `email` blank and say so back to
  the person rather than guessing one — don't fabricate contact details.
- Set `priority: true` and put the mentioned product detail in `product` (that's what "mention
  X" means — it's the specific product/material angle for that lead, not a general note).
- If the row already exists, update `product` with the new detail rather than overwriting a
  good `notes` entry that's already there.

**`emailed`** / **`called`** (booleans, default false) are simple yes/no flags for whether
outreach on that channel has actually happened — kept in sync with stage where obvious (e.g.
`emailed` flips true the moment stage leaves `prospect`), but also settable directly from a
quick chat update ("called Anup, no answer") without needing a full stage change.

**`call_response`** (free text, no fixed list) holds what a call actually turned up — e.g. "no
connection", "receptionist said no", "manager said no", "good convo with manager, follow up", or
anything else you're told. Don't constrain this to a preset enum; just record what you're given.
When you're told about a call, stamp `called_at` = the date it happened (today, if not
specified) — that's what the "Outbound calls this week" widget counts against, the same way
`outbound_emails.sent_at` drives the email count.

**`country`** (free text) is just the company's country — keep it to the country, not a full
address (if you're given a city too, put that in `notes` instead).

Insert a new prospect via the REST API with the service_role key:

```bash
SUPABASE_URL=$(grep ^SUPABASE_URL .env | cut -d= -f2-)
SERVICE_KEY=$(grep SUPABASE_SERVICE_ROLE_KEY .env | cut -d= -f2-)
curl -s -X POST "$SUPABASE_URL/rest/v1/leads" \
  -H "apikey: $SERVICE_KEY" -H "Authorization: Bearer $SERVICE_KEY" \
  -H "Content-Type: application/json" -H "Prefer: return=representation" \
  -d '{
    "owner_id": "<the chatting person'"'"'s id>", "lead_owner": "Krishna",
    "company": "...", "country": "...", "contact": "...", "email": "...", "product": "...",
    "stage": "prospect",
    "notes": "..."
  }'
```

Updating an existing lead (advancing its stage, setting a manual next action, marking
dead+reason) is a PATCH to `$SUPABASE_URL/rest/v1/leads?id=eq.<id>` with just the changed
fields.

## Client profiles (categories, memo samples, contacts, shipping profiles)

Each `leads` row doubles as the client's profile. These columns (migration
`migrations/2026-11-26-client-profiles.sql`) are filled from chat / Gmail research and shown in
the profile panel that opens when you click the ▸ next to a company on the CRM tab:

- **`product_categories`** (`text[]`) — what the client buys or is developing with us, phrased the
  way Krishna talks: e.g. Awe Inspired `["14K vermeil", "925 silver + e-coating"]`, Kirstin Ash
  `["18K vermeil", "9K solid gold"]`, MBM `["Watches", "Tote bags", "18K vermeil with lab-grown
  diamonds", "925 silver with rhodium flash", "925 silver with 14K yellow gold flash", ...]`. Be
  specific about metal + plating + stone. **"What categories does X do?" → read this column first.**
- **`samples_on_memo`** (`text`) — samples the client is holding on memo (what, when sent,
  tracking). Empty = none. A non-empty value shows an amber "memo" badge next to the company.
  **"Who has samples on memo?" → `leads?samples_on_memo=neq.&select=company,samples_on_memo`.**
- **`contacts`** (`jsonb` array, in order = contact person 1, 2, 3 …):
  `[{"name","role","email","phone"}]`. Keep the legacy `contact`/`email` columns pointing at
  contact 1 so the CRM table and outbound matching keep working.
- **`shipping_addresses`** (`jsonb` array = shipping profile 1, 2, 3 …; MBM has three):
  `[{"label","company_name","contact_name","contact_number","email","address_line1",
  "address_line2","city","state","postal_code","country","notes"}]` — `label` is the short name
  ("New York office", "Allen Park warehouse"); put tax/EORI/importer IDs, delivery hours etc. in
  `notes`. **"Give me MBM's shipping profiles" → read this column and list every field.**
- **`pricing_rules`** (`text`, INTERNAL — migration `2026-11-27-pricing-rules.sql`) — how we price
  this client: markup on factory cost (e.g. "factory cost × X, natural stones × Y"), FX rate
  used, metal/plating assumptions, MOQ, mould fee, deposit and shipping terms. **Read it before any
  quote or reprice for that client and apply the same rules**; when Krishna sets or changes a rule,
  update this field (keep earlier rules unless he replaces them). Never paste it into anything
  client-facing. Shown in the profile panel with an orange "internal" tag.
- **`billing_address`**, **`legal_name`** (`text`) — invoicing entity if it differs from the
  trading name (e.g. MBM Diamonds invoices as MERD'S USA INC).

Update with a PATCH on `leads?id=eq.<id>` sending the whole array (jsonb columns are replaced,
not merged — read the current value first and append/edit). Don't guess any field: leave it
blank rather than invent a phone number or postcode. These are client facts, so if the same
company exists under both owners, keep them in sync.

## Outreach contact list (do-not-cold-email)

Table `public.outreach_contacts` — one row per `entry` (a domain, an exact email, or a company
name when no domain is known; `kind` says which) with `category`: `client`, `active`,
`replied`, `opted_out`, `blocked`, `supplier`, `internal`, `dead_address`, plus `company`,
`reason` (evidence, e.g. "Unsubscribed (Apollo)", "'No thank you' 2026-09-22") and
`last_activity_on`. Shown collapsed at the bottom of the CRM tab with Copy buttons; Krishna
hands the plain list to whoever runs outbound. The `replied` group doubles as the re-engagement
pool for leads that went quiet.

Keep it current (upsert on `entry`): when a lead replies → `replied` (or `active` once there's
real back-and-forth); becomes a client → `client`; says no / unsubscribes → `opted_out`; a
policy/spam block → `blocked`; a hard "address not found" bounce → `dead_address` (the exact
email only — the company may still be reachable). Never delete rows to "unblock" someone without
Krishna asking. Refresh from Gmail + Apollo (read-only) when asked "update the do-not-contact list".

## Detecting outbound emails (Gmail scan)

When asked to check outbound activity (e.g. "how'd outbound look this week", "log this week's
emails"), this only works from a session with that person's Gmail connected via MCP — it reads
their own Sent mail, not a shared inbox. Run this on request; it isn't scheduled.

For each message in Sent since the last scan (ask what date to start from the first time; after
that, use the latest `sent_at` already in `outbound_emails` for that owner):

1. **Skip replies.** Only count a message if it's the first message in its thread — i.e. this
   person sent it, nobody emailed them first. A reply to an inbound email is not an outbound
   attempt.
2. **Check if the recipient is new.** Search Sent for `to:<address>` — if this message is the
   only (or earliest) one to that address, it's a first-time outbound attempt.
3. **Check it actually delivered.** Search for a `mailer-daemon@googlemail.com` bounce
   ("Delivery Status Notification (Failure)") tied to that address before counting it. A bounced
   send never reached anyone — don't log it as an outbound attempt, and if a lead was already
   created from it, revert it to `prospect` (clear `contacted_at`, set `emailed` back to false)
   and note the bad address in `notes` rather than leaving a false `contacted` on record.
4. **Log it**: insert into `outbound_emails` — `owner_id` (the mailbox owner), `recipient_email`,
   `thread_id`, `sent_at`. Match `lead_id` if the recipient email already exists on a `leads`
   row for that owner.
5. **Flip stage if there's a matching lead**: `prospect` -> `contacted` (stamp `contacted_at` =
   the send date, `steps_completed` = 1). If there's no matching lead at all, don't invent one —
   flag it back to the person ("emailed X at newcompany.com, no lead on file — add it?") rather
   than silently creating a CRM entry for an address you don't have context on.
6. **Check for replies** on threads already in `contacted` stage: if anything after the first
   outbound message is from someone other than the account owner, flip that lead straight to
   `conversation` (there's no intermediate `responded` stage) and stamp `responded_at`. This
   stage flip is mechanical (reply exists or it doesn't) — don't read the reply's content to
   judge quality or sentiment. If the thread shows real back-and-forth (multiple replies, new
   people looped in, a catalog/samples request), reflect that in `notes` — e.g. who else got
   added to the thread — since that context is exactly what makes `conversation` the right call
   rather than just noise.

### Scanning more broadly for lead developments (not just this week's outbound)

When asked to check for "any updates" over some period (not specifically "outbound this week"),
search across all mail, not just Sent — `after:YYYY/MM/DD` with no `in:` restriction — since a
development can show up as a reply landing in the inbox, not just a new send. Walk every thread
touching a company already in `leads`, and apply the same rules as above: new first-time sends
get logged and flip `prospect` -> `contacted`; a reply on a `contacted` lead flips it to
`conversation` with the new contacts/context noted. Ignore internal/operational mail (invoices,
vendor support threads, meeting-notes bots) unless it's clearly about a specific lead's deal.

```bash
curl -s -X POST "$SUPABASE_URL/rest/v1/outbound_emails" \
  -H "apikey: $SERVICE_KEY" -H "Authorization: Bearer $SERVICE_KEY" \
  -H "Content-Type: application/json" \
  -d '{"owner_id": "<id>", "recipient_email": "...", "lead_id": "<id or null>", "thread_id": "...", "sent_at": "ISO timestamp"}'
```

The web app's "Outbound email this week" widget and the CRM stage cards read straight off this
table and `leads.stage` — no further wiring needed once these are logged correctly. The
"Outbound calls this week" widget next to it reads `leads.called_at` instead (see `called_at`
above) since there's no call log table — just the latest call date per lead.

## Checking Apollo for double-email risk (read-only audit)

When asked to check whether manually-emailed contacts might also get an automated Apollo email
(so nobody gets double-emailed), or whether anyone already `conversation`/`sampling`/`client`
is still sitting in a cold sequence: **only use read tools** (`apollo_contacts_search`,
`apollo_emailer_campaigns_search`) — never pause, remove, or approve anything in Apollo unless
separately asked to.

**Don't trust email wording to tell manual from Apollo-sent.** Apollo can draft fully
personalized, non-templated copy per contact (it researches each account and writes custom
hooks) — a "manual-looking" email in Gmail can still be an Apollo `auto_email` step that just
fired. The only reliable signal is `apollo_contacts_search` on that email/company: check
`contact_campaign_statuses` for an `active` status, which `emailer_campaign_id`, and
`current_step_position` — then look up that sequence's own `active` flag and its
`emailer_steps` to see what step is next and whether it's an `auto_email` (fires on its own) or
a `call`/`manual_email` step (needs a human to act). A contact idling at a `call` step with an
`auto_email` step after it will still auto-send once that call is marked done — flag that, it's
a live risk even though nothing's firing today.

Cross-check both directions: every contact manually emailed in the lookback window, and every
CRM lead already at `conversation`/`sampling`/`client` (sequences should only ever touch
`prospect`/early `contacted` leads). Report exactly what you find — company, sequence name,
current step, what's next — and let the person decide whether to remove/pause it themselves.

## Adding/updating a to-do item

**Everyone's to-do list lives in the same table, `public.todo_outline`, in the same nested
format.** Krishna originally wanted his existing iCloud Notes outline kept as-is rather than
switched to a tier structure, so that became the shared format for both of them — the web app
renders identically for whichever account's tab is open, scoped only by `owner_id`. (There's a
legacy `public.todo_items` table — a flat, tier-grouped list Sanjay used before his to-do list
was migrated into this same outline format. It's no longer read or written by the app; don't use
it for new work.)

A tree, not a flat list. Every row has:
- `parent_id` — the containing node, or `null` for a top-level section (e.g. "B2B Client",
  "Operations"). A section like "MBM" or "KA" is itself a node nested one level under
  "B2B Client", not a separate top-level entry.
- `list_style` — `"none"` (a heading/paragraph — no marker, not checkable), `"numbered"`, or
  `"dashed"`. This describes how the node renders *within its parent's list* — match whatever
  style the surrounding siblings already use.
- `position` — order among siblings sharing the same `parent_id`, 0-based.
- `content` — the text. Wrap a span in `**double asterisks**` for bold (rendered as `<strong>`,
  matches how the app's contenteditable bold round-trips). Only use bold where the source
  actually had it (section titles like "Operations" are bold; plain client names like "MBM" are
  not).
- `done` — only meaningful when `list_style != "none"`. Checking an item in the app collapses it
  into a "Completed" section at the bottom (view-only grouping, doesn't change `parent_id`).

To add something you're told about ("add X to my to-do under Operations"): find the target
section's `id` (scoped to the chatting person's `owner_id`), then find the max `position` among
its existing children:

```bash
curl -s "$SUPABASE_URL/rest/v1/todo_outline?parent_id=eq.<parent-id>&select=position&order=position.desc&limit=1" \
  -H "apikey: $SERVICE_KEY" -H "Authorization: Bearer $SERVICE_KEY"
```

then insert as a new child, matching the parent's existing list style:

```bash
curl -s -X POST "$SUPABASE_URL/rest/v1/todo_outline" \
  -H "apikey: $SERVICE_KEY" -H "Authorization: Bearer $SERVICE_KEY" \
  -H "Content-Type: application/json" \
  -d '{"owner_id": "<the chatting person'"'"'s id>", "parent_id": "<parent-id>", "position": <max+1>, "list_style": "dashed", "content": "..."}'
```

A brand new top-level section is the same insert with `"parent_id": null`. Editing content or
toggling `done` is a PATCH to `todo_outline?id=eq.<id>` with just the changed field.

## "3 Musts Today"

A small card at the top of the to-do view, table `public.daily_musts`, one row per `(owner_id,
slot)` with `slot` 1/2/3 — separate from `todo_outline` on purpose, since these three don't
belong in the outline's history/tree at all.

- **Slot 1** is always fixed: "Make 5 cold calls or send 5 cold emails." It resets to unchecked
  every day at Hong Kong midnight (`reset_date` holds the last HK calendar date its `done` applies
  to; the app compares against today's HK date on load and flips it back to unchecked once
  stale — no cron needed). Checking it just makes it disappear off the card for the rest of that
  HK day; it isn't archived anywhere.
- **Slots 2/3** are free text — whatever's most revenue-driving that day, filled in by hand by
  whoever's chatting (or by you, if asked — "set my musts for today"). Deliberately **not**
  auto-pulled from `todo_outline`: Krishna's outline is organized by client/section, not by
  priority, so picking "the most revenue-driving open item" algorithmically would just be making
  the same daily judgment call a person can make in ten seconds. They carry over unchanged across
  days (no date gating) until checked done, at which point the app clears `content` back to `''`
  immediately — same "just disappear, don't archive" behavior as slot 1, just without the daily
  reset. The focus here is B2B revenue (pricing, samples, closing a deal) — not routine B2C
  collections work, which tends to be a quick WhatsApp message away regardless.

Setting slot 2/3 by chat request is a PATCH: `daily_musts?owner_id=eq.<id>&slot=eq.<2 or 3>` with
`{"content": "...", "done": false}`.

## Hiring candidates (interview log)

Table `public.candidates` is a memory of everyone interviewed for any role (VA, video editor,
...), so that when hiring for a role again you can check who was already seen — who to rule out,
who to call back. **It isn't rendered anywhere in the web app** and isn't realtime-enabled; it's
written and queried purely from chat. Both accounts can read it (same RLS as every other table).

- **Role history:** the Oct 2026 round (all 8–14 Oct) was for the Social Media Manager opening
  (Recelyn hired) — formerly `social_media_va`, renamed `social_media_manager`. Maria Veronica and
  Jeroen Alejo came from that round but were moved to `erp_admin` on Krishna's call; Jonerissa
  Planillo stays SMM, tagged `erp_admin`. Karen's ERP Admin round was June 2026 (OnlineJobs.ph
  post "Zoho"; Karen hired, Realyn Jardeleza on file); notes there are from Gemini summaries, not
  Krishna. Not tracked for now: Zoho automation specialists, outbound/lead-gen, general May VAs.
- **Drive sheet is the source of truth.** Google Sheet "Candidates Tracker" (02. HR & Legal
  Contracts, tabs Social Media Manager / ERP Admin / Video Editor). Krishna edits it directly, so
  when it and this table disagree, sync the table from the sheet. Any write to the sheet needs
  Krishna's explicit double confirmation.
- **`interview_1`** = link to the first interview in Krishna's Meet Recordings folder (the
  per-meeting folder with Gemini notes + recording, else the recording). **`whatsapp`** = number
  as written in the sheet.
- **One row per interview.** `role` is free text, snake_case — `social_media_manager`, `erp_admin`,
  `video_editor`, etc. Reuse an existing role name if one fits (`select distinct role`); a new
  role needs no schema change. If someone already on file interviews for a different role, add a
  new row for that role (find them by email first) rather than overwriting the old one.
- **`occupation`** = what the person *is* (snake_case: `virtual_assistant`, `video_editor`,
  `graphic_designer`, ...), separate from `role` (the opening they interviewed for). Usually the
  same; differs when e.g. a VA interviews for the editing role. Always set it.
- **Video editor interviews** (`role = video_editor`, `occupation = video_editor`): scores keys
  `editing` (portfolio quality), `style_fit` (short-form IG/Reels for Sophie & moveyobodytoday),
  `speed` (turnaround), `comms`, `gut`; plus `test_edit` once a paid/unpaid test is back. Put the
  portfolio link, software (Premiere / CapCut / After Effects / DaVinci), location/timezone and
  turnaround per reel in `notes`.
- **`emails`** is an array — people often give two addresses; store all of them. Match returning
  candidates with `emails=cs.{address}`.
- **`verdict`** is the person's exact wording ("No based on value to hourly rate ratio");
  **`status`** is the normalized version: `hire` / `second_interview` / `maybe` /
  `keep_on_file` / `no` / `no_show` / `pending` (interviewed, no verdict yet). Always set both
  when a verdict is given.
- **`scores`** is a jsonb 1–5 scorecard whose keys depend on the role — VA interviews use
  `comms`, `gut`, `social`, `design`; for a new role, use whatever criteria the person scores
  and keep the keys consistent within that role. Decimals are fine (4.5). If a score is given as
  words ("Fluent, able to be a manager"), map it to a number and keep the words in `notes`.
  Leave a key out entirely rather than storing a blank.
- **`also_fit_for`** tags other roles/uses someone could fill beyond what they interviewed for
  (`video_editor`, `ecom`, `erp_admin`, `bookkeeping`, `graphic_design`, `web`, ...). When
  asked "who do I have for role X", search both `role = X` and `also_fit_for` containing X.
- `hourly_rate_usd`, `age` (text — "23/24" happens), `availability`, `red_flags`, `notes`,
  `interviewed_on` (date, if known) are plain fields.

```bash
# who's on file for video editing that I didn't reject?
curl -s "$SUPABASE_URL/rest/v1/candidates?or=(role.eq.video_editor,also_fit_for.cs.%7Bvideo_editor%7D)&status=not.in.(no,no_show)&select=name,emails,status,verdict,hourly_rate_usd,scores,notes" \
  -H "apikey: $SERVICE_KEY" -H "Authorization: Bearer $SERVICE_KEY"

# log a new candidate
curl -s -X POST "$SUPABASE_URL/rest/v1/candidates" \
  -H "apikey: $SERVICE_KEY" -H "Authorization: Bearer $SERVICE_KEY" \
  -H "Content-Type: application/json" \
  -d '{"owner_id": "<id>", "role": "video_editor", "occupation": "video_editor", "name": "...", "emails": ["..."],
       "hourly_rate_usd": 4.00, "status": "pending", "verdict": null, "notes": "...",
       "red_flags": null, "scores": {"comms": 4}, "also_fit_for": []}'
```

## Orders ("waiting on" tracker)

Table `public.orders` holds every open sample or bulk order that's sitting with a factory — the
things that slip because the next move is someone else's. Rendered on the web app's **Orders**
tab (realtime-enabled). Company-wide like `team_members`: the tab shows every row whichever name
is selected; `owner_id` is whoever is handling that order (write with the chatting person's id
unless told otherwise).

- **`stage`**: `design` → `sampling` → `production` → `qc` → `ready` → `shipped` → `delivered`,
  plus `on_hold` / `cancelled`. Samples go through the same stages (`kind = 'sample'`).
- **`last_update_on` / `last_update`** — the date and gist of the factory's last *real* update
  (a photo, a status, a ship date — not "we're working on it"). This is the field that matters:
  the app flags a row **Needs chase** once it's 3+ days old while the order is still being made
  (`design`–`qc`), or once `promised_on` has passed before shipping. Whenever you're told about a
  factory update in chat ("factory sent a casting photo today"), PATCH both fields.
- **`promised_on`** — the date promised to the *client*. Within 5 days → **Due soon**.
- **`next_check_on`** — optional manual "look at this again on" date; on/after it → Due soon.
- **Sample fields** (`kind = 'sample'` only): `sample_billed_usd`, `mold_fee_refundable`, and for
  samples loaned to a client, `return_by` + `returned` — an unreturned sample past `return_by`
  is flagged even after it's delivered.
- `factory` is free text — use the supplier code/short name already used in the supplier folders.
- Closing out: set `stage` to `delivered` (or `cancelled`) rather than deleting.
- **Every client invoice gets a row** (one row per SI number, or one row covering a few related SIs
  with all of them in `reference`) — including old, already-finished ones, entered straight at
  `delivered`. They show in the collapsible "Completed orders" section under the open table, so
  comparing a client's invoice folder (e.g. the MBM orders Drive folder) against the tab shows
  nothing is missing. Check the folder vs the tab when Krishna asks "have we missed any".

The only in-app write is the **Log update** button on your own rows (stamps today + a note).
Everything else is added/edited from chat:

```bash
curl -s -X POST "$SUPABASE_URL/rest/v1/orders" \
  -H "apikey: $SERVICE_KEY" -H "Authorization: Bearer $SERVICE_KEY" \
  -H "Content-Type: application/json" \
  -d '{"owner_id": "<id>", "client": "...", "reference": "SI00xxxx", "item": "...",
       "kind": "bulk", "factory": "...", "stage": "production", "promised_on": "YYYY-MM-DD",
       "last_update_on": "YYYY-MM-DD", "last_update": "..."}'
```

### The sweep (run on request: "run the sweep" / "what are my to-dos today")

The sweep runs for **whoever is chatting** (Krishna or Sanjay — confirm first). Neither of them
opens the Orders/Cash tabs much; the sweep *is* how they see them, so the output is a ranked
action list, not a status dump. It reads **that person's own** connected Gmail. Everything here
is **read-only** on mail and chat: Gmail `search_threads` / `get_thread` / `get_message` only —
never send, draft, label, or trash.

- **Krishna** keeps his to-do in iCloud Notes (phone, offline): end with a paste-ready **TODAY**
  block in his outline format plus line-level edits. When something is done, tell him which line
  to delete — don't hand back "DONE" markers. Give long paste-ready text via a file in
  `~/Downloads/claudedocs/` + `pbcopy` (terminal copy mangles long lines).
- **Sanjay** keeps his to-do in a Word document: end with a paste-ready **TODAY** block plus a
  full updated copy of his sections when they change (his clients and suppliers — Eternity,
  Chandra, Rakesh, Dan Jewellers, MBM trays/silicone bands, director items), same plain-text
  outline style as Krishna's. On Windows, save long paste-ready text to a `.txt` file in the
  project folder and tell him to open it and copy from there (copying from the terminal pane
  mangles long lines). When something is done, tell him which line to delete.
- **Only surface the chatting person's own items.** Ownership = `owner_id` on `orders` /
  `cash_items` / `leads` (the **Salesperson** / Owner column in the app). Items owned by the other
  person never go in this person's Top 5, chases, factory questions or to-do list — not even as
  reminders. Krishna and Sanjay are often both CC'd on a thread just to stay in the loop: **being
  on an email (To or CC) is not ownership.** For an email thread, the owner is whoever owns that
  client's orders/leads; if a client has no rows yet, ask once ("Is <client> yours or Krishna's?")
  rather than assigning it.
- If something genuinely needs the other person (e.g. a payment only they can make), mention it
  once at the end under "For Krishna/Sanjay (FYI)", not as a task.
- **Who owns what** (salesperson = whoever secured the client/sale; the row's `owner_id` wins
  when unsure):
  - **Krishna** — B2B: MBM (Magic/Zodiac, 18K vermeil lab lines, Religious, Pearls, watches,
    statement & advance), ECH, Awe Inspired, Blaire/Krystal, Valentina, Kirstin Ash, ByCharlotte,
    Gold Coin, AshaByADM, Windsor, every lead from Apollo sequences and HK-fair outreach, and
    Anmol's outbound. Factories: Sunrise (SNR), Baiyanju (BYJ), MYL, Kirin, Jovim, Carel, Sai Ram,
    Yuen Shuo, Leung. B2C: Krishna's own clients (e.g. Mona, Karan Tek, Joel, Sally), the
    expo, website, ManyChat, live shopping.
  - **Sanjay** — B2B: Eternity (ZOD, MayaMila boxes at Guyue), Chandra, Rakesh, Dan Jewellers,
    and on the MBM account the packaging (mini fold pouch, velvet pouches, authenticity cards,
    presentation trays), silicone watch bands, the 3ct ring/chain/peridot order and Custom
    Vermeil 1–3 (MouJie). Factories: Foyer, Guyue, ZOD, MouJie, Charlotte Pearl (Gigi, gigi@charlotte-pearl.com — brass, quoting for Eternity; Krishna only needs it as a backup brass factory, so don't surface Gigi's emails in his sweep). B2C: his own clients (e.g.
    Shreyans, Jeetu Ramchandani, and anyone in the B2C sheet where Sanjay is deal lead / "Sanju attending").
    Director items (his and Anmol's transfers, his loan, Anmol's AE bill).
  - **Krishna is also the ops manager**: invoicing (completing SIs), client statements,
    payments to factories/staff, bookkeeping/logging in JS, Airwallex, company bills (rent, IRD,
    utilities, bank) and loan paperwork are **Krishna's tasks for every client**, including
    Sanjay's sales. So e.g. "issue SI006987 for Custom Vermeil 3 and add it to MBM's statement"
    goes in Krishna's sweep even though the sale is Sanjay's; Sanjay's sweep only gets the sales
    side (client follow-up, factory progress) of his own deals.
  - **Collecting payment is the salesperson's job**, B2B and B2C. Sanjay collects from his own
    clients (an unpaid Sanjay deal goes in *his* sweep, not Krishna's). For deals sold by someone
    else (e.g. Anmol), the row is Krishna's and his action is to chase that salesperson, not the
    client. Krishna's ops role covers issuing invoices and statements, not collecting for other
    people's sales.
- Write new rows with the owner who will actually act on them (usually the chatting person; if
  Krishna logs something that is Sanjay's — e.g. a payment Sanjay made for his client — use
  Sanjay's `owner_id`, and vice versa).

1. **Orders tab**: load every row that isn't `delivered`/`cancelled` (plus delivered samples
   with `returned = false`), and work out which are Needs chase / Due soon. **B2C tab**: load the
   chatting person's `b2c_orders` rows that aren't `sai_ram`/`cancelled` and work out Unpaid /
   Needs chase / Due soon (rules in the B2C section).
2. **All mail, last 72 hours** (`after:YYYY/MM/DD`, no `in:` restriction, skip promotions/social
   and DMARC/newsletter noise): payments in and out, client replies or chases, factory updates,
   meeting-notes bots (Gemini/Apollo summaries carry real action items), staff invoices. If a
   factory sent a real update on an order row, PATCH `last_update_on` + `last_update`. If a
   deposit notice (Airwallex/DBS) or payment confirmation matches a `cash_items` row, mark it
   `paid` with `paid_on`; a new bill or invoice with no row gets one (`planned`). Before flagging
   "reply to X", read the whole thread or search Sent (`to:X`) — thread summaries can show the
   client's chase even when the reply already went out.
   **"Tracker update" emails**: if Sanjay is using the plain Claude app instead of Claude Code,
   he emails info@sophiecreations.net with subject `Tracker update — <date>` and sections ORDERS /
   PAYMENTS OUT / MONEY IN / CLIENTS / NEW TO-DOS. In Krishna's sweep, search
   `subject:"Tracker update"` and apply each line to `orders` / `cash_items` / `leads` (Sanjay's
   items with his `owner_id`), then say what was applied.
3. **WhatsApp Web** (work chats with MBM and internal), only if a browser tool is connected
   this session — read-only, never type into a chat or send. If it isn't connected, say so.
4. **CRM**: leads whose `next_action_date` is today or past. **B2C**: the person's rows whose
   `next_action_on` is today or past, every Unpaid row, and every `story` row. **Cash**: `cash_items` overdue or due
   within 7 days, expected money in, and the cash position (see the Cash section).
5. **Ask, don't assume**: factory contact is on WeChat (and WhatsApp), which Claude can't see.
   For each Needs chase row, ask one short question ("Anything from Sunrise on Magic Numbers?")
   and PATCH the row from his answer.
6. **Report**, in this order:
   - **Top 5 today**, ranked: (1) money that unblocks production or a receivable you can
     collect — a B2C row that is Unpaid (delivered, money not in) ranks here, (2) clients waiting
     on him — other open B2C rows rank here, except `waiting_on = 'client'` rows, which are chased
     at most weekly, (3) overdue factory chases, (4) new pipeline,
     (5) everything else. One line each, with *why* it's ranked there. Never rank a payment
     without checking it against cash on hand — if paying it would push the position further
     short, say so and suggest what to defer or which receivable to chase first.
   - **Cash** (3–5 lines): cash on hand (and how old that balance is), anything overdue or due in
     the next 7 days with goods-blocking items first, expected money in, the position
     (cash + expected in − unpaid out), and any receivable that can be invoiced or chased today
     (e.g. goods shipped with no invoice). Note if client money (`held`) is being used to cover
     other bills. Ignore ShipAny.
   - The factory questions from step 5.
   - The person's to-do output: a paste-ready **TODAY** block plus line-level edits (only what
     changed) — Krishna's goes into iCloud Notes, Sanjay's into his Word document.
   Don't overwrite `daily_musts` unless asked — offer to put the top two into slots 2/3.

**Evening check-in** ("evening sweep"): same steps 1–2 but only since the morning run, then ask
two things: what moved on WeChat/WhatsApp during the day (PATCH the order rows), and **what got
paid or received today** — mark those `cash_items` `paid`, and ask for the current Airwallex
balance to update `cash_accounts` (it counts as all the cash). When rent is marked paid, add next
month's row (10th, ~USD 3k). Hand back what's still open for tomorrow morning, including tomorrow's
cash due and the updated position.

## B2C orders (private clients, pushed to "Sai Ram")

Table `public.b2c_orders`, rendered on the web app's **B2C** tab (realtime, company-wide like
`orders`; the sweep only surfaces the chatting person's own rows). It is the **action layer**
for private-client deals: what's the next move that gets each one to **Sai Ram**. The **B2C Lead
Management Sheet** (internal Google Sheet, read-only — never edit it) stays the ledger for
revenue, cost, commissions and Paid/Unpaid; the stage names here mirror its *CRM Stage* column,
and `reference` (the SI number) links a row to its sheet line. Keep B2B production out of here —
that's `orders`.

- **`stage`**: `story` → `design_pricing` → `in_production` → `ready_to_ship` → `in_transit` →
  `delivered` → `sai_ram`, plus `on_hold` / `cancelled`.
  - **Sai Ram = delivered AND paid** (the company's own term). That's the finish line.
  - **`delivered` = goods with the client, money not in yet** → flagged **Unpaid**. This is the
    most important flag: it's a receivable, ranked in sweep category 1.
  - **`story`** = the salesperson (someone other than Krishna, usually Anmol) keeps giving reasons
    it hasn't moved. Always Needs chase — the action is to chase *the salesperson*, not the client.
  - Enquiry / quoting / waiting for the client to confirm all sit in `design_pricing`.
- **`salesperson`** = the sheet's *Deal Lead* (Krishna / Sanjay / Anmol / …), free text.
  **`owner_id`** = who has to push it: Sanjay's own deals → Sanjay; Krishna's deals and every deal
  whose salesperson is someone else (Anmol etc.) → Krishna, because he chases them.
- **`waiting_on`**: exactly one of `client`, `salesperson`, `factory`, `us` (or null). Needs chase
  fires when the last update is 3+ days old — **7+ days when `waiting_on = 'client'`** (don't pester
  clients more than weekly).
- **`next_action` / `next_action_on`**: the single next move and when. On/after the date → Due
  soon. Keep it concrete ("send 2 bangle quotes", "collect balance at Sat dinner").
- **`last_update_on` / `last_update`**: PATCH whenever there's real movement (chat, email, the
  person tells you). The **Log update** button on your own rows does the same.
- **Money**: `currency` (`USD` or `HKD`), `invoice_amount`, `deposit_amount` + `deposit_on`,
  `balance_due`, `balance_received_on`. When the balance comes in, set `balance_received_on`
  and move the stage to `sai_ram`. The Cash tab shows the B2C Unpaid total as its own line (HKD
  converted at 7.78) but does **not** add it to the cash position, so don't also create a
  `cash_items` "in" row for the same balance unless a specific payment is promised on a date
  (then put the SI in the cash row's `reference`).
- **Ops still goes to Krishna**: issuing/completing the SI and statements for any B2C deal (incl.
  Sanjay's) goes in Krishna's sweep. **Collecting the money is the salesperson's job** — Sanjay's
  Unpaid rows rank in Sanjay's sweep only.
- Seed rows one at a time with a real stage and a date — never bulk-import from memory. Every
  sheet line that isn't Sai Ram should have a row (entered as `sai_ram` once paid), so the tab
  and the sheet can be compared like the MBM invoice folder.

```bash
curl -s -X POST "$SUPABASE_URL/rest/v1/b2c_orders" \
  -H "apikey: $SERVICE_KEY" -H "Authorization: Bearer $SERVICE_KEY" \
  -H "Content-Type: application/json" \
  -d '{"owner_id": "<id>", "salesperson": "Sanjay", "client": "...", "item": "...",
       "reference": "SI00xxxx", "stage": "design_pricing", "waiting_on": "us",
       "currency": "USD", "invoice_amount": 0, "next_action": "...", "next_action_on": "YYYY-MM-DD",
       "last_update_on": "YYYY-MM-DD", "last_update": "..."}'
```

## Cash (payables, receivables, client money held)

Liquidity is tight, so every committed payment is tracked until it's paid. Table
`public.cash_items`, rendered on the web app's **Cash** tab (realtime-enabled, company-wide like
`orders`; write with the chatting person's `owner_id`). Krishna doesn't edit it himself: he says
"paid X" / "rent is 3k on the 10th" in chat and you PATCH/POST.

- **`direction`**: `out` (we owe it), `in` (we're expecting it), `held` (a client prepayment we hold
  and owe back in goods — e.g. Eternity's 15k, Chandra's prepayment, the unapplied part of the MBM
  advance). Spending `held` money on other bills is how outflow outruns inflow, so keep it visible.
- **`category`**: `goods` (factory payment — usually blocks a shipment), `shipping`, `tax_legal`,
  `fixed` (rent, utilities, card), `staff`, `director`, `bank`, `client` (for in/held rows), `other`.
- **`amount_usd`** (USD; null = amount not known yet, shown as TBD), **`due_on`** (null = no date).
- **`status`**: `planned` → `approved` (decided to pay from a specific pot) → `paid` (+ `paid_on`).
  For `in` rows `paid` means received; for `held` rows it means the goods were delivered.
  `deferred` = parked on purpose (e.g. Krishna's commission, Chandra's factory deposit pending the
  loan). `cancelled` rather than deleting.
- **`funded_by`**: which pot pays it ("MBM advance (25k)", "Eternity prepayment (held)", "Client
  already paid us"). **`reference`**: SI/SO numbers.
- Rent is ~USD 3k, due on the **10th of every month** — when one is marked paid, add next month's row.

Table `public.cash_accounts` holds the latest balance per bank account (`account`, `balance_usd`,
`as_of`). Cash on hand on the tab is their sum, so update it whenever a balance is given.
Krishna counts **Airwallex as all the cash** (USD + HKD at 7.78) — don't add DBS unless told.
Airwallex statement PDFs (per currency) are the source of truth: set balances from "Ending
balance" and match each payout to a row.

How to classify money that moves:
- **Transfers to Sanjay or Anmol** are ad-hoc director draws (the accountant averages them,
  offsets reimbursements, books the rest as salary) — log as `director`, paid; don't match them
  to planned loan/bill rows unless told.
- **Tomex Global Trading** is the agent that pays China factories for us (region restrictions).
  A Tomex payout = factory payments in RMB; Tomex/Bank of China receipts name the payee
  (e.g. 牟杰 = MouJie, 邹建荣 = Foyer Company). Split the payout across payees pro rata by RMB.
- **Alipay HK on Sanjay's personal HSBC card** = company cost paid personally — log it with
  `funded_by` naming the card, note that it's to be reimbursed or offset.
- **Fitaye Company Limited** is Krishna's consultancy: monthly invoice = HKD 15,000 base +
  commission (USD × 7.8). Commission is sometimes paid partly or deferred — keep the unpaid
  balance as a `deferred` row.
- Ignore **ShipAny** payment reminders.

```bash
curl -s -X POST "$SUPABASE_URL/rest/v1/cash_items" \
  -H "apikey: $SERVICE_KEY" -H "Authorization: Bearer $SERVICE_KEY" \
  -H "Content-Type: application/json" \
  -d '{"owner_id": "<id>", "direction": "out", "counterparty": "...", "description": "...",
       "category": "goods", "amount_usd": 2500, "due_on": "YYYY-MM-DD", "status": "planned",
       "funded_by": "", "reference": "", "notes": ""}'
```

The sweep includes a **cash line**: anything overdue or due in the next 7 days (goods-blocking
first), expected money in, and the position (cash on hand + expected in − unpaid out). Ignore
ShipAny reminders. When an email shows a payment landed (Airwallex/DBS notices) or went out, PATCH
the matching row to `paid`.

## Numbers tab (key financial figures)

Krishna-only view of the company's health (Hormozi-style), rendered on the **Numbers** tab.
Fiscal year starts in `FY_START_MONTH` in `app.js` (April; the B2C sheet's Dashboard tab says
1 May — confirm with Krishna before changing).

- `public.monthly_financials`: one row per calendar month (`month` = 1st of month, unique).
  `revenue_usd`, `gross_profit_usd` (before commissions = sheet "Gross Profit N"),
  `gross_profit_net_usd` (after commissions = "Gross Profit Z") and `orders_count` are a **snapshot
  copied from the B2C Lead Management Sheet, tab "1"** (read-only to us — never edit the sheet).
  `passthrough_revenue_usd` = transit revenue included in revenue but excluded from GM %.
  Refresh them (upsert on `month`) when Krishna asks or at month end.
  `opex_usd` = the month's ACTUAL operating expenditure once known (accountant / JS / DBS +
  Airwallex statements), with the split in `opex_breakdown` jsonb; null until then.
- `public.opex_budget`: known recurring monthly costs (rent share, staff, Fitaye base, software,
  utilities, bank fees, director draws). Their sum = the **estimated** monthly opex run-rate used
  for runway, break-even and true profit wherever a month has no actual opex. `confirmed = false`
  rows show "to confirm". Factory / goods payments are cost of goods, never opex.
- **Bank-statement actuals (v2):** `monthly_financials` also holds per-month cash-basis totals from
  ALL company accounts (Airwallex, Wing Lung, China CITIC; own-account transfers + FX excluded):
  `opex_usd` (excl. director draws), `director_draws_usd`, `cogs_paid_usd`, `receipts_usd`,
  `loan_repayments_usd`, `unidentified_cheques_usd`, `opex_breakdown`, `opex_source`. Rules used
  (11 Nov, Mar–Sep 2026): Wing Lung/CITIC cheques show no payee — recurring amounts HKD 52,000
  (probable rent), 15,675 / 11,950 / 17,000 (probable salaries), 1,650 / 949 / 2,718 (probable
  utilities) count as opex; other cheques stay "unidentified" (not opex) until Krishna names them.
  Classification (Krishna, 11 Nov): consultation services = Fitaye (one line, all payments),
  Karen, Priscilla, Recelyn, Sai Gayatri (and Kayen); director draws = Sanjay + Anmol only;
  Krishna's personal transfers = reimbursements (opex). `cost_breakdown` jsonb holds
  {section: {sub-line: usd}} per month for the "Costs by month" table (loan payments split per loan:
  CITIC trade finance, CITIC revolving loan, the two CITIC mortgages, Manish).
  Payments to Tourani Lalchand Manish = loan repayment (Manish); HK Shero Interior Decoration =
  goods (probably MBM displays — confirm). Every Fitaye payment (base + what the sheet calls
  Krishna's commission) is legally Fitaye's consultation services → all of it is opex; so true
  profit / burn = gross profit (BEFORE commissions, sheet "Gross Profit N") − opex. Months without
  statements use the average of this FY's actual months (marked *est.*).
- **Layout (v5, 11 Nov):** modelled on Krishna's training log. Top cards = FY revenue, FY gross
  profit, FY net profit, cash on hand (runway); then revenue last month and opex (latest month with
  statements). Left: recurring monthly expenses (6-month average per `cost_breakdown` line, tagged
  fixed/variable by `nxTag()` in `app.js`; recurring = paid in 3+ of the last 6 statement months or
  both of the latest 2), cash health, and a clickable month list. Right: rolling 6 full months of net
  profit, gross profit and opex, plus unpaid invoices and client concentration. **Gross profit**
  shown = Krishna's definition, revenue − (COGS + Fitaye commission + shipping) = `gross_profit_net_usd`.
  **Net profit** = `gross_profit_usd` (before commission) − opex, because opex already contains every
  Fitaye payment, so it isn't counted twice.
- `public.numbers_snapshots` (key `clients`): client concentration, order cycle and unpaid
  invoices computed from the lead sheet's Lead Tracker (read-only export). Refresh when asked.
- The tab computes: cash on hand, cash after obligations (cash + owed to us − we owe; client money
  held shown as a memo so it isn't double-counted), monthly + FY gross profit, GM %, opex, true
  profit / burn (GP after commissions − opex), commissions % of GP, opex % of GP, break-even,
  months above break-even, runway. CAC / LTGP / 30-day cash are placeholders until acquisition
  spend and per-client gross profit are tracked.

## Team / org chart

Table `public.team_members` holds the company org chart, rendered read-only on the web app's
**Team** tab (realtime-enabled, so chat edits appear live). It's company-wide, not per-owner —
the tab shows every `status = 'active'` row whichever name is selected in the owner switch, so
write rows with Krishna's `owner_id` by default (it's just a technical field here).

- The chart is a tree built from **`reports_to`** (the manager's `team_members.id`; `null` =
  top of the org, currently just Sanjay). **`position`** orders siblings left to right.
  Current structure: Sanjay (CEO) → Krishna (Director) and Chloe; Krishna → Priscilla, Karen,
  Recelyn.
- Titles: Karen = **ERP Admin** (role `erp_admin`: JewelSteps orders/invoices/statements data
  entry), Recelyn = **Social Media Manager** (role `social_media_manager`). Keep `title` and
  the candidates `role` name aligned when hiring for either.
- `title` is the job title shown on the card; `focus` is a one-line "what they actually handle"
  under it; `emails` is an array (the first one is shown).
- **Someone leaves** → set `status: "former"` rather than deleting, so they stay on record.
  Anyone who reported to them needs a new `reports_to`.
- **New hire from the interview log** → insert a `team_members` row with `candidate_id` set to
  their `candidates.id`, and set that candidate's `status` to `hire`.
- Don't store sensitive personal documents here (IDs, bank details) — every signed-in account
  can read this table.

```bash
curl -s -X POST "$SUPABASE_URL/rest/v1/team_members" \
  -H "apikey: $SERVICE_KEY" -H "Authorization: Bearer $SERVICE_KEY" \
  -H "Content-Type: application/json" \
  -d '{"owner_id": "<id>", "name": "...", "title": "...", "focus": "...", "emails": ["..."],
       "reports_to": "<manager team_members.id>", "position": <max sibling position + 1>,
       "candidate_id": "<candidates.id or null>"}'
```

## Ideas tab (things to build or try later)

Table `public.ideas` (migration `migrations/2026-11-26-ideas.sql`), shown on the **Ideas** tab as
cards. Company-wide like Team: everyone signed in sees every idea; each row belongs to whoever
added it (`owner_id`). When Krishna or Sanjay says "store this idea", "add to ideas", "park this
for later" etc., insert a row — don't put it in the to-do list:

- `title` — short name in their words (e.g. "B2B and B2C touch point email/message on holidays").
- `area` — free text grouping, e.g. "B2B + B2C", "CRM / ERP", "Ops", "Marketing".
- `details` — what they want and why, plus any constraints mentioned.
- `example` — a message, link or reference that inspired it (quote it verbatim).
- `status` — `idea` (default) → `planned` → `in_progress` → `done`, or `parked`.
- `attachments` — files for the idea (migration `2026-12-08-idea-attachments.sql`). Upload the file
  to the private Storage bucket `idea-files` (`POST $SUPABASE_URL/storage/v1/object/idea-files/<YYYY-MM-DD>/<slug>.<ext>`
  with the service key), then set `attachments` to `[{"name": "<original file name>", "path": "<YYYY-MM-DD>/<slug>.<ext>", "size": <bytes>, "added": "<YYYY-MM-DD>"}]`
  (append to the existing array). The Ideas tab shows a Download button that opens a 5-minute signed URL; only
  admin/director can read the bucket. When Krishna says he'll delete his local copy, download it back and compare
  sha256 before telling him it's safe.

```bash
curl -s -X POST "$SUPABASE_URL/rest/v1/ideas" \
  -H "apikey: $SERVICE_KEY" -H "Authorization: Bearer $SERVICE_KEY" \
  -H "Content-Type: application/json" -H "Prefer: return=representation" \
  -d '{"owner_id": "<id>", "title": "...", "area": "...", "details": "...", "example": "..."}'
```

## B2C SM tab (B2C social media content ideas)

Table `public.b2c_sm` (migration `migrations/2026-12-03-b2c-sm.sql`), shown on the **B2C SM** tab
as one line per idea (Series/One-off · title · Reference ↗ · Posted/Not posted); clicking a row
expands the full concept. Same access model as Ideas: everyone signed in reads all rows, writes
are own-row only. In the app you can add an idea (**+ New idea**) and click the Posted pill on
your own rows. When Krishna says "add to B2C SM", "content idea", "reel idea" etc., insert a row
here — not in `ideas` and not in the to-do list:

- `series` — `true` if it's part of a recurring series, else `false` (one-off).
- `title` — short name in his words.
- `concept` — the whole idea: hook, shots, script, caption, products to feature — all the long text.
- `reference_link` — inspiration post/video URL (blank if none).
- `posted` — `false` until it's live; flip to `true` when he says it's been posted.

```bash
curl -s -X POST "$SUPABASE_URL/rest/v1/b2c_sm" \
  -H "apikey: $SERVICE_KEY" -H "Authorization: Bearer $SERVICE_KEY" \
  -H "Content-Type: application/json" -H "Prefer: return=representation" \
  -d '{"owner_id": "<id>", "series": false, "title": "...", "concept": "...", "reference_link": "..."}'
```

## Other rules

- Never touch the seed/schema RLS policies without checking with Krishna first — they're what
  keep each person's writes scoped to their own rows.
- Read `schema.sql` for the full column/constraint reference before improvising a field.
- **Any new table needs an explicit grant.** Since 30 Oct 2026 Supabase no longer auto-grants
  Data API access to new tables in `public` — without
  `grant select, insert, update, delete on public.<table> to authenticated, service_role;`
  both the web app and the REST calls in this file get "permission denied". Add the table to the
  grant block in `schema.sql` (next to its RLS policies) and run that grant when creating it.
  Don't grant `anon`; the app requires sign-in.
