// "Keep me signed in" support: the session token itself is routed to localStorage (persists
// across browser restarts) or sessionStorage (cleared when the browser/tab closes) depending
// on the checkbox at the moment of sign-in. The preference flag is always kept in localStorage
// (it's not sensitive) so the checkbox reflects the last choice on the next visit.
const KEEP_SIGNED_IN_KEY = "sophie_keep_signed_in";
function keepSignedInPreferred() { return localStorage.getItem(KEEP_SIGNED_IN_KEY) !== "false"; }
function authStorage() { return keepSignedInPreferred() ? localStorage : sessionStorage; }
const customAuthStorage = {
  getItem: key => authStorage().getItem(key),
  setItem: (key, value) => authStorage().setItem(key, value),
  removeItem: key => authStorage().removeItem(key)
};

const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: { storage: customAuthStorage, persistSession: true, autoRefreshToken: true }
});

const OWNERS = [
  { id: "87133383-89c3-468e-96b5-1cce2455edc7", name: "Krishna" },
  { id: "cd66a924-67ec-4ecf-90a9-54edc57d3966", name: "Sanjay" }
];
function ownerName(id) { return (OWNERS.find(o => o.id === id) || {}).name || roleNames[id] || "Unknown"; }

// ---------- roles (public.app_roles: admin / director / social_media) ----------
// The database enforces access (RLS); this only shapes the UI. social_media sees the B2C SM tab only.
let currentRole = null;
let roleNames = {};
async function loadRole() {
  const { data, error } = await sb.from("app_roles").select("user_id, role, display_name");
  if (error) console.error("loadRole:", error.message);
  roleNames = {};
  (data || []).forEach(r => { roleNames[r.user_id] = r.display_name; });
  const me = (data || []).find(r => r.user_id === session.user.id);
  currentRole = me ? me.role : null;
  document.body.classList.remove("role-admin", "role-director", "role-social_media", "role-none");
  document.body.classList.add("role-" + (currentRole || "none"));
}
function isOwnData() { return viewingOwnerId === session.user.id; }

let session = null;
let leads = [];
let outlineNodes = [];
let dailyMusts = [];
let teamMembers = [];
let ideas = [];
let orders = [];
let b2cOrders = [];
let outreachContacts = [];
let outreachOpen = false;
let cashItems = [];
let cashLoaded = false;
let cashAccounts = [];
let realtimeReady = false;
let viewingOwnerId = null;

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// Hong Kong is the fixed reset boundary for the daily "5 calls/emails" habit, regardless of
// whichever timezone Krishna or Sanjay happen to be in when they open the app.
function hkDateToday() {
  return new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Hong_Kong" });
}

// ---------- auth ----------
async function initAuth() {
  const { data: { session: s } } = await sb.auth.getSession();
  session = s;
  renderShell();
  sb.auth.onAuthStateChange((event, s2) => {
    session = s2;
    renderShell();
    // Arrived from a "Forgot password" email: ask for the new password straight away.
    if (event === "PASSWORD_RECOVERY") openPasswordModal("Set a new password");
  });
}

document.getElementById("keep-signed-in").checked = keepSignedInPreferred();

document.getElementById("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const email = document.getElementById("login-email").value.trim();
  const password = document.getElementById("login-password").value;
  const keepSignedIn = document.getElementById("keep-signed-in").checked;
  localStorage.setItem(KEEP_SIGNED_IN_KEY, keepSignedIn ? "true" : "false");
  const errBox = document.getElementById("login-error");
  errBox.hidden = true;
  const { error } = await sb.auth.signInWithPassword({ email, password });
  if (error) { errBox.textContent = error.message; errBox.hidden = false; }
});

// ---------- password: forgot (from login) + change (when signed in) ----------
document.getElementById("forgot-password").addEventListener("click", async () => {
  const email = document.getElementById("login-email").value.trim();
  const errBox = document.getElementById("login-error");
  const infoBox = document.getElementById("login-info");
  errBox.hidden = true; infoBox.hidden = true;
  if (!email) { errBox.textContent = "Type your email above first, then click Forgot password."; errBox.hidden = false; return; }
  const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname });
  if (error) { errBox.textContent = error.message; errBox.hidden = false; return; }
  infoBox.textContent = "If that email has an account, a reset link is on its way. Open it on this device.";
  infoBox.hidden = false;
});

function openPasswordModal(title) {
  document.getElementById("pw-title").textContent = title || "Change password";
  document.getElementById("pw-new").value = "";
  document.getElementById("pw-confirm").value = "";
  document.getElementById("pw-error").hidden = true;
  document.getElementById("pw-ok").hidden = true;
  document.getElementById("pw-save").disabled = false;
  document.getElementById("pw-modal").hidden = false;
  document.getElementById("pw-new").focus();
}
function closePasswordModal() { document.getElementById("pw-modal").hidden = true; }

document.getElementById("change-password").addEventListener("click", () => openPasswordModal("Change password"));
document.getElementById("pw-cancel").addEventListener("click", closePasswordModal);
document.getElementById("pw-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const pw = document.getElementById("pw-new").value;
  const pw2 = document.getElementById("pw-confirm").value;
  const errBox = document.getElementById("pw-error");
  const okBox = document.getElementById("pw-ok");
  errBox.hidden = true; okBox.hidden = true;
  if (pw.length < 8) { errBox.textContent = "Use at least 8 characters."; errBox.hidden = false; return; }
  if (pw !== pw2) { errBox.textContent = "The two passwords don't match."; errBox.hidden = false; return; }
  document.getElementById("pw-save").disabled = true;
  const { error } = await sb.auth.updateUser({ password: pw });
  document.getElementById("pw-save").disabled = false;
  if (error) { errBox.textContent = error.message; errBox.hidden = false; return; }
  okBox.textContent = "Password updated.";
  okBox.hidden = false;
  setTimeout(closePasswordModal, 1500);
});

document.getElementById("signout").addEventListener("click", async () => {
  viewingOwnerId = null;
  await sb.auth.signOut();
});

function renderShell() {
  const loginScreen = document.getElementById("login-screen");
  const app = document.getElementById("app");
  if (session) {
    loginScreen.hidden = true;
    app.hidden = false;
    if (!viewingOwnerId) viewingOwnerId = session.user.id;
    loadRole().then(() => {
      document.getElementById("no-access").hidden = !!currentRole;
      if (!currentRole) return;
      if (currentRole === "social_media") {
        switchTab("b2csm");
        loadB2cSm();
        subscribeRealtime();
        return;
      }
      renderOwnerSwitch();
      loadAll();
    });
  } else {
    loginScreen.hidden = false;
    app.hidden = true;
  }
}

// ---------- owner switch ----------
function renderOwnerSwitch() {
  const wrap = document.getElementById("owner-switch");
  wrap.innerHTML = OWNERS.map(o => `
    <button type="button" data-owner-id="${o.id}" class="${o.id === viewingOwnerId ? "active" : ""}">${o.name}</button>
  `).join("");
  wrap.querySelectorAll("button").forEach(btn => {
    btn.addEventListener("click", () => {
      viewingOwnerId = btn.dataset.ownerId;
      renderOwnerSwitch();
      loadAll();
    });
  });

  const banner = document.getElementById("readonly-banner");
  if (isOwnData()) {
    banner.hidden = true;
  } else {
    document.getElementById("readonly-name").textContent = ownerName(viewingOwnerId);
    banner.hidden = false;
  }
}

// ---------- nav ----------
// Remembers the last open tab in localStorage so a refresh lands back where you were, instead of
// always resetting to the CRM tab (which is only the default for a brand new, never-visited session).
const LAST_TAB_KEY = "sophie_last_tab";
function switchTab(target) {
  document.querySelectorAll("nav.tabs button").forEach(b => b.classList.toggle("active", b.dataset.target === target));
  document.querySelectorAll(".view").forEach(v => v.classList.toggle("active", v.id === "view-" + target));
  localStorage.setItem(LAST_TAB_KEY, target);
}
document.querySelectorAll("nav.tabs button").forEach(btn => {
  btn.addEventListener("click", () => switchTab(btn.dataset.target));
});
const lastTab = localStorage.getItem(LAST_TAB_KEY);
if (lastTab && document.getElementById("view-" + lastTab)) switchTab(lastTab);

// ---------- data + realtime ----------
async function loadAll() {
  await Promise.all([loadLeads(), loadOutline(), loadOutboundStats(), loadMusts(), loadTeam(), loadOrders(), loadB2c(), loadCash(), loadOutreach(), loadNumbers(), loadIdeas(), loadB2cSm()]);
  subscribeRealtime();
}

function subscribeRealtime() {
  if (realtimeReady) return;
  realtimeReady = true;
  if (currentRole === "social_media") {
    sb.channel("public:b2c_sm")
      .on("postgres_changes", { event: "*", schema: "public", table: "b2c_sm" }, () => { if (!b2cSmFormOpen) loadB2cSm(); })
      .subscribe();
    return;
  }
  sb.channel("public:leads")
    .on("postgres_changes", { event: "*", schema: "public", table: "leads" }, loadLeads)
    .subscribe();
  sb.channel("public:todo_outline")
    .on("postgres_changes", { event: "*", schema: "public", table: "todo_outline" }, () => {
      const active = document.activeElement;
      if (active && active.classList && active.classList.contains("outline-editable")) return; // don't yank focus mid-edit
      loadOutline();
    })
    .subscribe();
  sb.channel("public:outbound_emails")
    .on("postgres_changes", { event: "*", schema: "public", table: "outbound_emails" }, loadOutboundStats)
    .subscribe();
  sb.channel("public:daily_musts")
    .on("postgres_changes", { event: "*", schema: "public", table: "daily_musts" }, () => {
      const active = document.activeElement;
      if (active && active.classList && active.classList.contains("must-content")) return; // don't yank focus mid-edit
      loadMusts();
    })
    .subscribe();
  sb.channel("public:team_members")
    .on("postgres_changes", { event: "*", schema: "public", table: "team_members" }, loadTeam)
    .subscribe();
  sb.channel("public:ideas")
    .on("postgres_changes", { event: "*", schema: "public", table: "ideas" }, loadIdeas)
    .subscribe();
  sb.channel("public:b2c_sm")
    .on("postgres_changes", { event: "*", schema: "public", table: "b2c_sm" }, () => {
      if (b2cSmFormOpen) return; // don't wipe a half-typed new idea
      loadB2cSm();
    })
    .subscribe();
  sb.channel("public:orders")
    .on("postgres_changes", { event: "*", schema: "public", table: "orders" }, loadOrders)
    .subscribe();
  sb.channel("public:b2c_orders")
    .on("postgres_changes", { event: "*", schema: "public", table: "b2c_orders" }, loadB2c)
    .subscribe();
  sb.channel("public:cash")
    .on("postgres_changes", { event: "*", schema: "public", table: "cash_items" }, loadCash)
    .on("postgres_changes", { event: "*", schema: "public", table: "cash_accounts" }, loadCash)
    .subscribe();
  sb.channel("public:numbers")
    .on("postgres_changes", { event: "*", schema: "public", table: "monthly_financials" }, loadNumbers)
    .on("postgres_changes", { event: "*", schema: "public", table: "opex_budget" }, loadNumbers)
    .on("postgres_changes", { event: "*", schema: "public", table: "numbers_snapshots" }, loadNumbers)
    .subscribe();
}

async function loadLeads() {
  const { data, error } = await sb.from("leads").select("*").eq("owner_id", viewingOwnerId).order("created_at");
  if (!error) { leads = data || []; renderCrm(); }
  else console.error("loadLeads:", error.message);
}

async function loadOutline() {
  const { data, error } = await sb.from("todo_outline").select("*").eq("owner_id", viewingOwnerId).order("position");
  if (!error) { outlineNodes = data || []; renderTodo(); }
  else console.error("loadOutline:", error.message);
}

async function loadMusts() {
  const { data, error } = await sb.from("daily_musts").select("*").eq("owner_id", viewingOwnerId).order("slot");
  if (error) { console.error("loadMusts:", error.message); return; }
  dailyMusts = data || [];

  // Slot 1 (the fixed daily habit) unchecks itself once a new Hong Kong day has started.
  // Only the owner's own session can write that reset back (RLS), so a cross-view of a stale
  // slot 1 still displays as unchecked, it just won't be persisted until that owner loads it.
  const today = hkDateToday();
  const slot1 = dailyMusts.find(m => m.slot === 1);
  if (slot1 && slot1.done && slot1.reset_date !== today) {
    slot1.done = false;
    if (isOwnData()) {
      sb.from("daily_musts").update({ done: false, reset_date: today }).eq("id", slot1.id)
        .then(({ error }) => { if (error) console.error("loadMusts reset:", error.message); });
    }
  }

  renderMusts();
}

// ---------- CRM ----------
const SEQUENCE_OFFSETS = [0, 4, 7, 10];
const SEQUENCE_TYPES = ["email", "call", "email", "call"];
const STAGES = [
  { id: "prospect", label: "Prospect" },
  { id: "contacted", label: "Contacted" },
  { id: "conversation", label: "In conversation" },
  { id: "sampling", label: "Sampling" },
  { id: "client", label: "Client" },
  { id: "revive", label: "Revive" },
  { id: "dead", label: "Dead" }
];
let crmStageFilter = null;
const expandedLeads = new Set(); // lead ids whose client profile panel is open

// Client profile panel (product categories, samples on memo, contacts, shipping profiles).
// Data is written from chat (see CLAUDE.md "Client profiles"); the app only displays it.
function hasProfile(l) {
  return (l.product_categories || []).length || (l.samples_on_memo || "").trim() || (l.pricing_rules || "").trim() ||
    (l.contacts || []).length || (l.shipping_addresses || []).length || (l.billing_address || "").trim();
}

function profilePanel(l) {
  const v = s => escapeHtml(s || "");
  const cats = (l.product_categories || []);
  const contacts = (l.contacts || []);
  const ships = (l.shipping_addresses || []);
  const field = (label, val) => val ? `<div class="pf-field"><span class="pf-k">${label}</span><span class="pf-v">${val}</span></div>` : "";
  const mail = e => e ? `<a href="mailto:${v(e)}">${v(e)}</a>` : "";
  const contactCards = contacts.map((c, i) => `
    <div class="pf-card">
      <div class="pf-card-title">Contact ${i + 1}${c.role ? ` <span class="muted">· ${v(c.role)}</span>` : ""}</div>
      ${field("Name", v(c.name))}${field("Email", mail(c.email))}${field("Phone", v(c.phone))}
    </div>`).join("");
  const shipCards = ships.map((s, i) => {
    const addr = [s.address_line1, s.address_line2, [s.city, s.state, s.postal_code].filter(Boolean).join(" "), s.country]
      .filter(x => x && String(x).trim()).map(v).join("<br>");
    return `
    <div class="pf-card">
      <div class="pf-card-title">Shipping address ${i + 1}${s.label ? ` <span class="muted">· ${v(s.label)}</span>` : ""}</div>
      ${field("Company", v(s.company_name))}${field("Contact", v(s.contact_name))}${field("Phone", v(s.contact_number))}
      ${field("Email", mail(s.email))}${field("Address", addr)}${field("Notes", v(s.notes))}
    </div>`;
  }).join("");
  return `
    <div class="profile-panel">
      ${l.legal_name ? `<div class="pf-legal">Legal name: ${v(l.legal_name)}</div>` : ""}
      <div class="pf-section"><div class="pf-h">Product categories</div>
        ${cats.length ? `<div class="pf-chips">${cats.map(c => `<span class="pf-chip">${v(c)}</span>`).join("")}</div>` : '<span class="muted">Not recorded yet</span>'}</div>
      ${(l.pricing_rules || "").trim() ? `<div class="pf-section"><div class="pf-h">Pricing rules <span class="pf-internal">internal</span></div><div class="pf-memo pf-pricing">${v(l.pricing_rules)}</div></div>` : ""}
      <div class="pf-section"><div class="pf-h">Samples on memo</div>
        ${(l.samples_on_memo || "").trim() ? `<div class="pf-memo">${v(l.samples_on_memo)}</div>` : '<span class="muted">None</span>'}</div>
      <div class="pf-section"><div class="pf-h">Contacts</div>
        ${contacts.length ? `<div class="pf-grid">${contactCards}</div>` : '<span class="muted">Not recorded yet</span>'}</div>
      <div class="pf-section"><div class="pf-h">Shipping addresses</div>
        ${ships.length ? `<div class="pf-grid">${shipCards}</div>` : '<span class="muted">Not recorded yet</span>'}</div>
      ${(l.billing_address || "").trim() ? `<div class="pf-section"><div class="pf-h">Billing address</div><div class="pf-memo">${v(l.billing_address)}</div></div>` : ""}
    </div>`;
}

function parseDate(s) { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); }
function addDays(date, n) { const d = new Date(date); d.setDate(d.getDate() + n); return d; }
function fmtDate(date) { return date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }); }
function isoDay(date) { return new Date(date.getFullYear(), date.getMonth(), date.getDate()); }
function daysDiff(a, b) { return Math.round((isoDay(a) - isoDay(b)) / 86400000); }
function startOfWeek(date) { const d = isoDay(date); const dow = (d.getDay() + 6) % 7; return addDays(d, -dow); }

function computeNextAction(lead, today) {
  if (lead.stage === "contacted") {
    const step = lead.steps_completed || 0;
    if (step >= 4) return { exhausted: true };
    if (!lead.contacted_at) return null;
    return { date: addDays(parseDate(lead.contacted_at), SEQUENCE_OFFSETS[step]), type: SEQUENCE_TYPES[step] };
  }
  if (["conversation", "sampling", "revive"].includes(lead.stage) && lead.next_action_date) {
    return { date: parseDate(lead.next_action_date), type: lead.next_action_type || "email" };
  }
  return null;
}

function stagePill(lead) {
  const label = (STAGES.find(s => s.id === lead.stage) || {}).label || lead.stage;
  return `<span class="pill pill-${lead.stage}">${escapeHtml(label)}</span>`;
}

function actionCell(lead, next, today) {
  if (!next) return '<span class="muted">&mdash;</span>';
  if (next.exhausted) return '<span class="pill pill-flag">Sequence done</span>';
  const diff = daysDiff(next.date, today);
  let cls = "", label = fmtDate(next.date);
  if (diff < 0) { cls = "overdue"; label = fmtDate(next.date) + " (" + Math.abs(diff) + "d overdue)"; }
  else if (diff === 0) { cls = "today"; label = "Today"; }
  return '<span class="next-action ' + cls + '">' + label + ' <span class="type">&middot; ' + next.type + '</span></span>';
}

function rankLead(lead, next, today) {
  const stillPursuing = !["client", "dead"].includes(lead.stage);
  const priorityBit = (lead.priority && stillPursuing) ? 0 : 1;

  let stageRank, dateRank = 0;
  if (lead.stage === "contacted") {
    if (next && !next.exhausted) {
      const diff = daysDiff(next.date, today);
      if (diff < 0) { stageRank = 0; dateRank = diff; }        // overdue, most overdue first
      else if (diff === 0) { stageRank = 1; }                   // due today
      else { stageRank = 2; dateRank = diff; }                  // upcoming, soonest first
    } else {
      stageRank = 3; // sequence exhausted, no reply yet — needs a manual follow-up
    }
  } else if (lead.stage === "conversation") stageRank = 4;
  else if (lead.stage === "sampling") stageRank = 5;
  else if (lead.stage === "revive") stageRank = 6; // gone quiet, but still worth pushing
  else if (lead.stage === "prospect") stageRank = 7;
  else if (lead.stage === "client") stageRank = 8;
  else stageRank = 9; // dead

  return [priorityBit, stageRank, dateRank];
}

async function loadOutboundStats() {
  const weekStart = startOfWeek(new Date());
  const [emailRes, callRes] = await Promise.all([
    sb.from("outbound_emails").select("owner_id").gte("sent_at", weekStart.toISOString()),
    sb.from("leads").select("owner_id").gte("called_at", weekStart.toISOString().slice(0, 10))
  ]);
  if (emailRes.error) { console.error("loadOutboundStats (emails):", emailRes.error.message); return; }
  if (callRes.error) { console.error("loadOutboundStats (calls):", callRes.error.message); return; }

  const emailCounts = {}, callCounts = {};
  OWNERS.forEach(o => { emailCounts[o.id] = 0; callCounts[o.id] = 0; });
  (emailRes.data || []).forEach(row => { if (row.owner_id in emailCounts) emailCounts[row.owner_id]++; });
  (callRes.data || []).forEach(row => { if (row.owner_id in callCounts) callCounts[row.owner_id]++; });

  document.getElementById("outbound-stats").innerHTML = `
    <span class="outbound-label">Outbound email this week</span>
    ${OWNERS.map(o => `<span class="outbound-count"><strong>${emailCounts[o.id]}</strong> ${escapeHtml(o.name)}</span>`).join("")}
    <span class="outbound-label">Outbound calls this week</span>
    ${OWNERS.map(o => `<span class="outbound-count"><strong>${callCounts[o.id]}</strong> ${escapeHtml(o.name)}</span>`).join("")}
  `;
}

function renderCrm() {
  const today = new Date();
  const enriched = leads.map(l => { const next = computeNextAction(l, today); return { lead: l, next, rank: rankLead(l, next, today) }; });
  enriched.sort((a, b) => a.rank[0] - b.rank[0] || a.rank[1] - b.rank[1] || a.rank[2] - b.rank[2]);

  const total = leads.length;
  const counts = {};
  STAGES.forEach(s => counts[s.id] = 0);
  leads.forEach(l => { if (l.stage in counts) counts[l.stage]++; });

  document.getElementById("crm-subtitle").textContent =
    ownerName(viewingOwnerId) + "'s top-line summary as of " + today.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });

  const cardSpecs = [
    { stage: null, num: total, label: "Total leads", cls: "" },
    { stage: "prospect", num: counts.prospect, label: "Prospects", cls: "" },
    { stage: "contacted", num: counts.contacted, label: "Contacted", cls: "c-sapphire" },
    { stage: "conversation", num: counts.conversation, label: "In conversation", cls: "c-accent" },
    { stage: "sampling", num: counts.sampling, label: "Sampling", cls: "c-garnet" },
    { stage: "client", num: counts.client, label: "Clients", cls: "c-emerald" },
    { stage: "revive", num: counts.revive, label: "Revive", cls: "c-amber" },
    { stage: "dead", num: counts.dead, label: "Dead", cls: "" }
  ];
  document.getElementById("cards").innerHTML = cardSpecs.map(c => `
    <div class="card ${c.cls} ${crmStageFilter === c.stage ? "card-active" : ""}" data-stage="${c.stage ?? ""}">
      <div class="num">${c.num}</div><div class="label">${c.label}</div>
    </div>
  `).join("");
  document.querySelectorAll("#cards .card").forEach(card => {
    card.addEventListener("click", () => {
      const stage = card.dataset.stage || null;
      crmStageFilter = crmStageFilter === stage ? null : stage;
      renderCrm();
    });
  });

  const wrap = document.getElementById("crm-table-wrap");
  if (total === 0) {
    wrap.innerHTML = '<div class="empty-state">No leads yet.</div>';
    return;
  }
  const visible = crmStageFilter ? enriched.filter(e => e.lead.stage === crmStageFilter) : enriched;
  if (!visible.length) {
    wrap.innerHTML = `<div class="empty-state">No leads in this stage. <button type="button" id="clear-stage-filter" class="add-item-btn">Clear filter</button></div>`;
    document.getElementById("clear-stage-filter").addEventListener("click", () => { crmStageFilter = null; renderCrm(); });
    return;
  }
  const yn = v => v ? '<span class="yn yes">&#10003;</span>' : '<span class="yn no">&mdash;</span>';
  const rows = visible.map(({ lead, next }) => `
    <tr class="${lead.priority ? "priority-row" : ""}">
      <td class="company"><button type="button" class="profile-toggle${hasProfile(lead) ? " has-profile" : ""}" data-lead="${lead.id}" title="Client profile" aria-expanded="${expandedLeads.has(lead.id)}">${expandedLeads.has(lead.id) ? "&#9662;" : "&#9656;"}</button>${lead.priority ? '<span class="star" title="Priority">&#9733;</span>' : ""}${escapeHtml(lead.company)}${(lead.samples_on_memo || "").trim() ? ' <span class="memo-badge" title="Samples on memo">memo</span>' : ""}</td>
      <td class="muted">${escapeHtml(lead.country)}</td>
      <td>${escapeHtml(lead.contact)}</td>
      <td class="muted">${escapeHtml(lead.email)}</td>
      <td>${escapeHtml(lead.product)}</td>
      <td class="muted">${escapeHtml(lead.lead_owner)}</td>
      <td>${stagePill(lead)}</td>
      <td>${yn(lead.emailed)}</td>
      <td>${yn(lead.called)}</td>
      <td class="muted">${escapeHtml(lead.call_response) || '<span class="muted">&mdash;</span>'}</td>
      <td>${actionCell(lead, next, today)}</td>
      <td class="notes-cell">${escapeHtml(lead.stage === "dead" && lead.lost_reason ? lead.lost_reason : lead.notes)}</td>
    </tr>
    ${expandedLeads.has(lead.id) ? `<tr class="profile-row"><td colspan="12">${profilePanel(lead)}</td></tr>` : ""}
  `).join("");
  wrap.innerHTML = `
    <div class="table-scroll">
    <table>
      <thead><tr><th>Company</th><th>Country</th><th>Contact</th><th>Email</th><th>Product</th><th>Lead Owner</th><th>Stage</th><th>Emailed</th><th>Called</th><th>Call response</th><th>Next action</th><th>Notes</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    </div>
  `;
  wrap.querySelectorAll(".profile-toggle").forEach(btn => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.lead;
      if (expandedLeads.has(id)) expandedLeads.delete(id); else expandedLeads.add(id);
      renderCrm();
    });
  });
}

// ---------- To-Do (shared outline format for every account) ----------
function renderTodo() {
  renderOutline();
}

// ---------- Team (company org chart) ----------
// Company-wide: loads every active member regardless of whose name is selected in the owner
// switch, and builds the tree from reports_to (null = top of the org). Read-only here — members
// are added/edited from chat, see CLAUDE.md.
async function loadTeam() {
  const { data, error } = await sb.from("team_members").select("*").eq("status", "active").order("position");
  if (!error) { teamMembers = data || []; renderTeam(); }
  else console.error("loadTeam:", error.message);
}

function renderTeam() {
  const wrap = document.getElementById("team-wrap");
  const ids = new Set(teamMembers.map(m => m.id));
  const childrenOf = id => teamMembers.filter(m => (ids.has(m.reports_to) ? m.reports_to : null) === id);
  const card = m => `
    <div class="org-card">
      <div class="org-name">${escapeHtml(m.name)}</div>
      <div class="org-title">${escapeHtml(m.title)}</div>
      ${m.focus ? `<div class="org-focus">${escapeHtml(m.focus)}</div>` : ""}
      ${m.emails && m.emails[0] ? `<a class="org-email" href="mailto:${escapeHtml(m.emails[0])}">${escapeHtml(m.emails[0]).replace("@", "@<wbr>")}</a>` : ""}
    </div>`;
  const branch = (nodes, seen) => {
    const rows = nodes.filter(m => !seen.has(m.id));
    if (!rows.length) return "";
    return `<ul class="org-level">${rows.map(m => {
      const next = new Set(seen).add(m.id);
      return `<li>${card(m)}${branch(childrenOf(m.id), next)}</li>`;
    }).join("")}</ul>`;
  };
  wrap.innerHTML = teamMembers.length
    ? `<div class="org-chart">${branch(childrenOf(null), new Set())}</div>`
    : `<div class="org-empty">No team members yet.</div>`;
}

// ---------- Ideas (things to build or try later) ----------
// Company-wide like Team: everyone's ideas, newest first within status order. Read-only here —
// ideas are added/updated from chat (see CLAUDE.md "Ideas").
const IDEA_STATUSES = { idea: "Idea", planned: "Planned", in_progress: "In progress", done: "Done", parked: "Parked" };
const IDEA_ORDER = ["in_progress", "planned", "idea", "parked", "done"];
async function loadIdeas() {
  const { data, error } = await sb.from("ideas").select("*").order("position").order("created_at", { ascending: false });
  if (!error) { ideas = data || []; renderIdeas(); }
  else console.error("loadIdeas:", error.message);
}

// One line per idea (status · title · area · who/when); click a row to expand its details and
// example. Open rows are remembered so a realtime reload doesn't collapse them.
const openIdeas = new Set();
function renderIdeas() {
  const wrap = document.getElementById("ideas-wrap");
  if (!ideas.length) { wrap.innerHTML = '<div class="empty-state">No ideas yet.</div>'; return; }
  const sorted = [...ideas].sort((a, b) => IDEA_ORDER.indexOf(a.status) - IDEA_ORDER.indexOf(b.status));
  wrap.innerHTML = `<div class="ideas-list">${sorted.map(i => `
    <details class="idea-row" data-id="${escapeHtml(i.id)}"${openIdeas.has(i.id) ? " open" : ""}>
      <summary>
        <span class="idea-status s-${escapeHtml(i.status)}">${IDEA_STATUSES[i.status] || escapeHtml(i.status)}</span>
        <span class="idea-title">${escapeHtml(i.title)}</span>
        ${i.area ? `<span class="idea-area">${escapeHtml(i.area)}</span>` : ""}
        <span class="idea-meta">${escapeHtml(ownerName(i.owner_id))} · ${new Date(i.created_at).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}</span>
      </summary>
      <div class="idea-body">
        ${i.details ? `<div class="idea-details">${escapeHtml(i.details)}</div>` : ""}
        ${i.example ? `<div class="idea-example-label">Example</div><blockquote class="idea-example">${escapeHtml(i.example)}</blockquote>` : ""}
        ${!i.details && !i.example ? `<div class="idea-details muted">No details yet.</div>` : ""}
        ${(i.attachments || []).length ? `<div class="idea-example-label">Attachments</div><div class="idea-files">${i.attachments.map(f => `
          <button type="button" class="idea-file" data-path="${escapeHtml(f.path)}" data-name="${escapeHtml(f.name)}">📎 ${escapeHtml(f.name)}${f.size ? ` <span class="muted">(${(f.size / 1048576).toFixed(1)} MB)</span>` : ""} <b>Download</b></button>`).join("")}</div>` : ""}
      </div>
    </details>`).join("")}</div>`;
  wrap.querySelectorAll(".idea-row").forEach(d => d.addEventListener("toggle", () => {
    if (d.open) openIdeas.add(d.dataset.id); else openIdeas.delete(d.dataset.id);
  }));
  // Files live in the private "idea-files" storage bucket (staff-only); download via a short-lived signed URL.
  wrap.querySelectorAll(".idea-file").forEach(btn => btn.addEventListener("click", async () => {
    const { data, error } = await sb.storage.from("idea-files").createSignedUrl(btn.dataset.path, 300, { download: btn.dataset.name });
    if (error || !data) { alert("Couldn't get the file: " + (error ? error.message : "unknown error")); return; }
    window.open(data.signedUrl, "_blank", "noopener");
  }));
}

// ---------- B2C SM (social media content ideas) ----------
// Same click-to-expand list as Ideas. Collapsed: series · title · reference link · posted.
// Expanded: the full concept. Company-wide read; you can add rows and flip Posted on your own.
let b2cSm = [];
const openB2cSm = new Set();
let b2cSmFormOpen = false;
let b2cSmPostedOpen = false;
async function loadB2cSm() {
  const { data, error } = await sb.from("b2c_sm").select("*").order("position").order("created_at", { ascending: false });
  if (!error) { b2cSm = data || []; renderB2cSm(); }
  else console.error("loadB2cSm:", error.message);
}
function safeUrl(u) {
  const s = String(u || "").trim();
  if (!s) return "";
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(s) ? s : "https://" + s;
  return /^https?:\/\//i.test(withScheme) ? withScheme : "";
}
function renderB2cSm() {
  const wrap = document.getElementById("b2csm-wrap");
  if (!wrap) return;
  const me = session && session.user.id;
  // Krishna's unposted ideas are pinned at the top, then everyone else's unposted ideas; posted ideas
  // drop into a collapsed "Posted" section at the bottom. Newest first within each (load order).
  const KRISHNA_ID = (OWNERS.find(o => o.name === "Krishna") || {}).id;
  const pinned = b2cSm.filter(i => !i.posted && i.owner_id === KRISHNA_ID);
  const open = b2cSm.filter(i => !i.posted && i.owner_id !== KRISHNA_ID);
  const posted = b2cSm.filter(i => i.posted);
  const form = b2cSmFormOpen ? `
    <form class="b2csm-form" id="b2csm-form">
      <input name="title" placeholder="Title" required>
      <label class="b2csm-check"><input type="checkbox" name="series"> Series</label>
      <input name="reference_link" placeholder="Reference link (optional)">
      <textarea name="concept" rows="5" placeholder="Concept — the whole idea"></textarea>
      <div class="b2csm-form-actions">
        <button type="submit" class="b2csm-save">Save</button>
        <button type="button" class="add-item-btn" id="b2csm-cancel">Cancel</button>
      </div>
    </form>` : `<button type="button" class="add-item-btn" id="b2csm-add">+ New idea</button>`;
  const rowHtml = i => {
    const url = safeUrl(i.reference_link);
    const isPinned = !i.posted && i.owner_id === KRISHNA_ID;
    const mine = i.owner_id === me || currentRole === "social_media"; // social media can tick off anyone's idea
    return `
    <details class="idea-row b2csm-row${isPinned ? " is-pinned" : ""}" data-id="${escapeHtml(i.id)}"${openB2cSm.has(i.id) ? " open" : ""}>
      <summary>
        ${isPinned ? `<span class="b2csm-pin" title="Pinned by Krishna until posted">📌</span>` : ""}
        <span class="idea-status ${i.series ? "s-planned" : "s-parked"}">${i.series ? "Series" : "One-off"}</span>
        <span class="idea-title">${escapeHtml(i.title)}</span>
        ${url ? `<a class="b2csm-ref" href="${escapeHtml(url)}" target="_blank" rel="noopener">Reference ↗</a>` : ""}
        <button type="button" class="b2csm-posted${i.posted ? " is-posted" : ""}" data-id="${escapeHtml(i.id)}"${mine ? "" : " disabled"} title="${mine ? "Click to toggle" : "Only the person who added this can change it"}">${i.posted ? "Posted" : "Not posted"}</button>
      </summary>
      <div class="idea-body">
        ${i.concept ? `<div class="idea-details">${escapeHtml(i.concept)}</div>` : `<div class="idea-details muted">No concept written yet.</div>`}
        ${url ? `<div class="b2csm-link-full"><a href="${escapeHtml(url)}" target="_blank" rel="noopener">${escapeHtml(i.reference_link)}</a></div>` : ""}
        <div class="idea-meta">${escapeHtml(ownerName(i.owner_id))} · ${new Date(i.created_at).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}</div>
      </div>
    </details>`;
  };
  const active = [...pinned, ...open];
  const activeHtml = active.length
    ? `<div class="ideas-list">${active.map(rowHtml).join("")}</div>`
    : `<div class="empty-state">${b2cSm.length ? "Everything has been posted." : "No social media ideas yet."}</div>`;
  const postedHtml = posted.length ? `
    <details class="b2csm-posted-section" id="b2csm-posted-section"${b2cSmPostedOpen ? " open" : ""}>
      <summary>Posted (${posted.length})</summary>
      <div class="ideas-list">${posted.map(rowHtml).join("")}</div>
    </details>` : "";
  wrap.innerHTML = form + activeHtml + postedHtml;
  const ps = document.getElementById("b2csm-posted-section");
  if (ps) ps.addEventListener("toggle", () => { b2cSmPostedOpen = ps.open; });

  wrap.querySelectorAll(".b2csm-row").forEach(d => d.addEventListener("toggle", () => {
    if (d.open) openB2cSm.add(d.dataset.id); else openB2cSm.delete(d.dataset.id);
  }));
  // Clicks on the link / Posted pill shouldn't also expand or collapse the row.
  wrap.querySelectorAll(".b2csm-ref").forEach(a => a.addEventListener("click", e => e.stopPropagation()));
  wrap.querySelectorAll(".b2csm-posted").forEach(btn => btn.addEventListener("click", async e => {
    e.preventDefault(); e.stopPropagation();
    if (btn.disabled) return;
    const row = b2cSm.find(r => r.id === btn.dataset.id);
    if (!row) return;
    row.posted = !row.posted; renderB2cSm();
    const { error } = await sb.from("b2c_sm").update({ posted: row.posted }).eq("id", row.id);
    if (error) { alert("Couldn't update: " + error.message); loadB2cSm(); }
  }));
  const add = document.getElementById("b2csm-add");
  if (add) add.addEventListener("click", () => { b2cSmFormOpen = true; renderB2cSm(); document.querySelector("#b2csm-form input[name=title]").focus(); });
  const cancel = document.getElementById("b2csm-cancel");
  if (cancel) cancel.addEventListener("click", () => { b2cSmFormOpen = false; renderB2cSm(); });
  const f = document.getElementById("b2csm-form");
  if (f) f.addEventListener("submit", async e => {
    e.preventDefault();
    const fd = new FormData(f);
    const title = String(fd.get("title") || "").trim();
    if (!title) return;
    f.querySelector(".b2csm-save").disabled = true;
    const { error } = await sb.from("b2c_sm").insert({
      owner_id: session.user.id, title, series: fd.get("series") === "on",
      reference_link: String(fd.get("reference_link") || "").trim(),
      concept: String(fd.get("concept") || "").trim()
    });
    if (error) { alert("Couldn't save: " + error.message); f.querySelector(".b2csm-save").disabled = false; return; }
    b2cSmFormOpen = false;
    loadB2cSm();
  });
}

// ---------- Orders ("waiting on" factories) ----------
// Company-wide like Team: every open sample/bulk order, whoever is handling it. A row needs a
// chase once the factory has gone quiet for STALE_DAYS while it's still being made, once its
// promised date has passed, or once a loaned sample is past its return-by date. Rows are added
// and edited from chat (see CLAUDE.md); the only in-app write is logging a factory update on
// your own rows.
const STALE_DAYS = 3;
const DUE_SOON_DAYS = 5;
const ORDER_STAGES = [
  { id: "design", label: "Design" },
  { id: "sampling", label: "Sampling" },
  { id: "production", label: "Production" },
  { id: "qc", label: "QC" },
  { id: "ready", label: "Ready" },
  { id: "shipped", label: "Shipped" },
  { id: "delivered", label: "Delivered" },
  { id: "on_hold", label: "On hold" },
  { id: "cancelled", label: "Cancelled" }
];
const BEING_MADE = ["design", "sampling", "production", "qc"];
let ordersFilter = null;
let completedOpen = false;

async function loadOrders() {
  const { data, error } = await sb.from("orders").select("*").order("promised_on", { nullsFirst: false });
  if (!error) { orders = data || []; renderOrders(); }
  else console.error("loadOrders:", error.message);
}

function sampleAwaitingReturn(o) { return o.kind === "sample" && o.return_by && !o.returned; }

function orderHealth(o, today) {
  if (o.stage === "cancelled" || (o.stage === "delivered" && !sampleAwaitingReturn(o))) return { key: "closed", reasons: [] };
  if (o.stage === "on_hold") return { key: "hold", reasons: [] };

  const chase = [], soon = [];
  if (o.promised_on && !["shipped", "delivered"].includes(o.stage)) {
    const diff = daysDiff(parseDate(o.promised_on), today);
    if (diff < 0) chase.push(Math.abs(diff) + "d past promised date");
    else if (diff <= DUE_SOON_DAYS) soon.push(diff === 0 ? "promised today" : "promised in " + diff + "d");
  }
  if (BEING_MADE.includes(o.stage)) {
    if (!o.last_update_on) chase.push("no factory update logged");
    else {
      const age = daysDiff(today, parseDate(o.last_update_on));
      if (age >= STALE_DAYS) chase.push("no factory update in " + age + "d");
    }
  }
  if (sampleAwaitingReturn(o)) {
    const diff = daysDiff(parseDate(o.return_by), today);
    if (diff < 0) chase.push("sample return " + Math.abs(diff) + "d overdue");
    else if (diff <= DUE_SOON_DAYS) soon.push("sample due back in " + diff + "d");
  }
  if (o.next_check_on && daysDiff(parseDate(o.next_check_on), today) <= 0) soon.push("check-in due");

  if (chase.length) return { key: "chase", reasons: chase.concat(soon) };
  if (soon.length) return { key: "soon", reasons: soon };
  return { key: "ok", reasons: [] };
}

const HEALTH_RANK = { chase: 0, soon: 1, ok: 2, hold: 3, closed: 4 };

function renderOrders() {
  const today = new Date();
  const enriched = orders.map(o => ({ o, h: orderHealth(o, today) }));
  enriched.sort((a, b) => HEALTH_RANK[a.h.key] - HEALTH_RANK[b.h.key]
    || (a.o.promised_on || "9999").localeCompare(b.o.promised_on || "9999"));

  const counts = { chase: 0, soon: 0, ok: 0, hold: 0, closed: 0 };
  enriched.forEach(e => counts[e.h.key]++);
  const open = counts.chase + counts.soon + counts.ok;

  document.getElementById("orders-subtitle").textContent =
    "Waiting on factories — " + open + " open as of " + today.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });

  const cardSpecs = [
    { key: null, num: open, label: "Open", cls: "" },
    { key: "chase", num: counts.chase, label: "Needs chase", cls: "c-garnet" },
    { key: "soon", num: counts.soon, label: "Due soon", cls: "c-amber" },
    { key: "ok", num: counts.ok, label: "On track", cls: "c-emerald" },
    { key: "hold", num: counts.hold, label: "On hold", cls: "" },
    { key: "closed", num: counts.closed, label: "Completed", cls: "" }
  ];
  document.getElementById("orders-cards").innerHTML = cardSpecs.map(c => `
    <div class="card ${c.cls} ${ordersFilter === c.key ? "card-active" : ""}" data-key="${c.key ?? ""}">
      <div class="num">${c.num}</div><div class="label">${c.label}</div>
    </div>
  `).join("");
  document.querySelectorAll("#orders-cards .card").forEach(card => {
    card.addEventListener("click", () => {
      const key = card.dataset.key || null;
      ordersFilter = ordersFilter === key ? null : key;
      renderOrders();
    });
  });

  const wrap = document.getElementById("orders-table-wrap");
  // Default view hides completed and on-hold rows from the main table; completed orders
  // get their own collapsible section underneath so every invoice stays accounted for.
  const visible = ordersFilter
    ? enriched.filter(e => e.h.key === ordersFilter)
    : enriched.filter(e => !["closed", "hold"].includes(e.h.key));
  const completed = enriched.filter(e => e.h.key === "closed")
    .sort((a, b) => (a.o.client || "").localeCompare(b.o.client || "")
      || (b.o.reference || "").localeCompare(a.o.reference || ""));

  const dateCell = s => s ? escapeHtml(fmtDate(parseDate(s))) : '<span class="muted">&mdash;</span>';
  const rowHtml = ({ o, h }) => {
    const stageLabel = (ORDER_STAGES.find(s => s.id === o.stage) || {}).label || o.stage;
    const age = o.last_update_on ? daysDiff(today, parseDate(o.last_update_on)) : null;
    const canLog = o.owner_id === session.user.id && h.key !== "closed";
    return `
    <tr class="order-row order-${h.key}">
      <td class="company">${escapeHtml(o.client)}
        <div class="order-item">${escapeHtml(o.item)}${o.kind === "sample" ? ' <span class="pill pill-kind">Sample</span>' : ""}</div>
        ${o.reference ? `<div class="order-ref">${escapeHtml(o.reference)}</div>` : ""}
      </td>
      <td class="muted">${escapeHtml(o.factory) || "&mdash;"}</td>
      <td><span class="pill pill-order-${o.stage}">${escapeHtml(stageLabel)}</span></td>
      <td class="order-date">${dateCell(o.promised_on)}</td>
      <td class="order-update">
        ${o.last_update_on ? `<span class="order-date">${escapeHtml(fmtDate(parseDate(o.last_update_on)))}</span> <span class="muted">(${age === 0 ? "today" : age + "d ago"})</span>` : '<span class="muted">&mdash;</span>'}
        ${o.last_update ? `<div class="order-update-text">${escapeHtml(o.last_update)}</div>` : ""}
      </td>
      <td class="muted">${escapeHtml(ownerName(o.owner_id))}</td>
      <td class="order-flags">${h.reasons.map(r => `<span class="order-flag flag-${h.key}">${escapeHtml(r)}</span>`).join("")}
        ${o.notes ? `<div class="notes-cell">${escapeHtml(o.notes)}</div>` : ""}
      </td>
      <td>${canLog ? `<button type="button" class="log-update-btn" data-id="${o.id}" title="Log a factory update dated today">Log update</button>` : ""}</td>
    </tr>`;
  };
  const table = list => `
    <div class="table-scroll">
    <table>
      <thead><tr><th>Client / item</th><th>Factory</th><th>Stage</th><th>Promised</th><th>Last factory update</th><th>Salesperson</th><th>Flags</th><th></th></tr></thead>
      <tbody>${list.map(rowHtml).join("")}</tbody>
    </table>
    </div>`;

  const main = visible.length
    ? table(visible)
    : `<div class="empty-state">${orders.length ? "Nothing here." : "No orders tracked yet."}</div>`;
  const completedSection = !ordersFilter && completed.length ? `
    <details class="completed-orders"${completedOpen ? " open" : ""}>
      <summary>Completed orders (${completed.length})</summary>
      ${table(completed)}
    </details>` : "";
  wrap.innerHTML = main + completedSection;
  const det = wrap.querySelector(".completed-orders");
  if (det) det.addEventListener("toggle", () => { completedOpen = det.open; });
  wrap.querySelectorAll(".log-update-btn").forEach(btn => btn.addEventListener("click", () => logOrderUpdate(btn.dataset.id)));
}

async function logOrderUpdate(id) {
  const text = window.prompt("What did the factory say? (logged as today's update)");
  if (text === null) return;
  const { error } = await sb.from("orders").update({ last_update_on: hkDateToday(), last_update: text.trim() }).eq("id", id);
  if (error) { console.error("logOrderUpdate:", error.message); alert("Couldn't save: " + error.message); return; }
  loadOrders();
}

// ---------- Outreach contact list (do-not-cold-email + "who have we spoken to") ----------
// Company-wide reference list kept from chat (see CLAUDE.md). Collapsed at the bottom of the CRM tab;
// "Copy" buttons give a plain one-per-line list to hand to whoever runs outbound.
const OUTREACH_GROUPS = [
  { id: "client", label: "Clients" },
  { id: "active", label: "Active conversations" },
  { id: "replied", label: "Replied / gone quiet — re-engagement pool" },
  { id: "opted_out", label: "Not interested / unsubscribed" },
  { id: "blocked", label: "Blocked / spam-blocked" },
  { id: "supplier", label: "Suppliers & partners" },
  { id: "internal", label: "Internal" },
  { id: "dead_address", label: "Dead addresses (bounced)" }
];
async function loadOutreach() {
  const { data, error } = await sb.from("outreach_contacts").select("*").order("entry");
  if (!error) { outreachContacts = data || []; renderOutreach(); }
  else console.error("loadOutreach:", error.message);
}
function copyText(text, btn) {
  const done = () => { const t = btn.textContent; btn.textContent = "Copied ✓"; setTimeout(() => { btn.textContent = t; }, 1500); };
  if (navigator.clipboard) navigator.clipboard.writeText(text).then(done).catch(() => window.prompt("Copy:", text));
  else window.prompt("Copy:", text);
}
function renderOutreach() {
  const wrap = document.getElementById("outreach-wrap");
  if (!wrap) return;
  if (!outreachContacts.length) { wrap.innerHTML = ""; return; }
  const fmt = d => d ? escapeHtml(fmtDate(parseDate(d))) : "";
  const groups = OUTREACH_GROUPS.map(g => ({ ...g, rows: outreachContacts.filter(r => r.category === g.id) })).filter(g => g.rows.length);
  const body = groups.map(g => `
    <div class="outreach-group">
      <div class="outreach-group-head"><b>${escapeHtml(g.label)}</b> <span class="muted">(${g.rows.length})</span>
        <button type="button" class="add-item-btn outreach-copy" data-cat="${g.id}">Copy</button></div>
      <table class="outreach-table"><tbody>${g.rows.map(r => `
        <tr><td class="mono">${escapeHtml(r.entry)}</td><td>${escapeHtml(r.company)}</td><td class="muted">${escapeHtml(r.reason)}</td><td class="muted nowrap">${fmt(r.last_activity_on)}</td></tr>`).join("")}
      </tbody></table>
    </div>`).join("");
  wrap.innerHTML = `
    <details class="completed-orders outreach"${outreachOpen ? " open" : ""}>
      <summary>Outreach contact list (${outreachContacts.length}) — do not cold email</summary>
      <div class="outreach-actions"><button type="button" class="add-item-btn" id="outreach-copy-all">Copy all (one per line)</button>
        <span class="muted">Clients, active conversations, replies, opt-outs, blocks, suppliers and dead addresses.</span></div>
      ${body}
    </details>`;
  const det = wrap.querySelector("details");
  det.addEventListener("toggle", () => { outreachOpen = det.open; });
  const lines = rows => rows.map(r => r.entry).join("\n");
  wrap.querySelector("#outreach-copy-all").addEventListener("click", e => copyText(lines(outreachContacts), e.target));
  wrap.querySelectorAll(".outreach-copy").forEach(b => b.addEventListener("click", () =>
    copyText(lines(outreachContacts.filter(r => r.category === b.dataset.cat)), b)));
}

// ---------- B2C (private-client deals, pushed toward "Sai Ram" = delivered AND paid) ----------
// Stages mirror the B2C Lead Management Sheet's CRM Stage column; the sheet stays the ledger
// (revenue, cost, commission) and this tab is the action layer. Company-wide like Orders.
// "Story" = the salesperson (not the row's owner) keeps giving reasons it hasn't moved: chase them.
const B2C_STAGES = [
  { id: "story", label: "Story" },
  { id: "design_pricing", label: "Design & Pricing" },
  { id: "in_production", label: "In-Production" },
  { id: "ready_to_ship", label: "Ready to Ship" },
  { id: "in_transit", label: "In-Transit" },
  { id: "delivered", label: "Delivered" },
  { id: "sai_ram", label: "Sai Ram" },
  { id: "on_hold", label: "On hold" },
  { id: "cancelled", label: "Cancelled" }
];
const B2C_WAITING = { client: "Client", salesperson: "Salesperson", factory: "Factory", us: "Us" };
const HKD_PER_USD = 7.78;
const CLIENT_CHASE_DAYS = 7;
let b2cFilter = null;
let b2cDoneOpen = false;

async function loadB2c() {
  const { data, error } = await sb.from("b2c_orders").select("*").order("next_action_on", { nullsFirst: false });
  if (!error) { b2cOrders = data || []; renderB2c(); if (cashLoaded) { renderCash(); renderNumbers(); } }
  else console.error("loadB2c:", error.message);
}

function fmtMoney(n, cur) {
  if (n === null || n === undefined || n === "") return "TBD";
  const v = Number(n).toLocaleString("en-US", { maximumFractionDigits: 2 });
  return (cur === "HKD" ? "HK$" : "$") + v;
}
// What's still owed on a row, in USD: the balance if known, else the invoice value (an upper bound).
function b2cOwedUsd(o) {
  const raw = o.balance_due ?? o.invoice_amount;
  if (raw === null || raw === undefined) return null;
  return o.currency === "HKD" ? Number(raw) / HKD_PER_USD : Number(raw);
}
function b2cUnpaid(o) { return o.stage === "delivered" && !o.balance_received_on; }
function b2cOwedTotal() {
  const rows = b2cOrders.filter(b2cUnpaid);
  return { rows, usd: rows.reduce((t, o) => t + (b2cOwedUsd(o) || 0), 0) };
}

function b2cHealth(o, today) {
  if (["sai_ram", "cancelled"].includes(o.stage)) return { key: "closed", reasons: [] };
  if (o.stage === "on_hold") return { key: "hold", reasons: [] };
  if (b2cUnpaid(o)) return { key: "unpaid", reasons: ["delivered — money not in"] };
  const chase = [], soon = [];
  if (o.stage === "story") chase.push("story — chase " + (o.salesperson || "the salesperson"));
  const limit = o.waiting_on === "client" ? CLIENT_CHASE_DAYS : STALE_DAYS;
  if (!o.last_update_on) chase.push("no update logged");
  else {
    const age = daysDiff(today, parseDate(o.last_update_on));
    if (age >= limit) chase.push("no update in " + age + "d");
  }
  if (o.promised_on) {
    const diff = daysDiff(parseDate(o.promised_on), today);
    if (diff < 0) chase.push(Math.abs(diff) + "d past promised date");
    else if (diff <= DUE_SOON_DAYS) soon.push(diff === 0 ? "promised today" : "promised in " + diff + "d");
  }
  if (o.next_action_on && daysDiff(parseDate(o.next_action_on), today) <= 0) soon.push("next action due");
  if (chase.length) return { key: "chase", reasons: chase.concat(soon) };
  if (soon.length) return { key: "soon", reasons: soon };
  return { key: "ok", reasons: [] };
}
const B2C_RANK = { unpaid: 0, chase: 1, soon: 2, ok: 3, hold: 4, closed: 5 };

function renderB2c() {
  const today = new Date();
  const enriched = b2cOrders.map(o => ({ o, h: b2cHealth(o, today) }));
  enriched.sort((a, b) => B2C_RANK[a.h.key] - B2C_RANK[b.h.key]
    || (a.o.next_action_on || a.o.promised_on || "9999").localeCompare(b.o.next_action_on || b.o.promised_on || "9999"));
  const counts = { unpaid: 0, chase: 0, soon: 0, ok: 0, hold: 0, closed: 0 };
  enriched.forEach(e => counts[e.h.key]++);
  const open = counts.unpaid + counts.chase + counts.soon + counts.ok;
  const owed = b2cOwedTotal();

  document.getElementById("b2c-subtitle").textContent =
    "Private clients — " + open + " open, pushing each to Sai Ram, as of " +
    today.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });

  const cardSpecs = [
    { key: null, num: open, label: "Open", cls: "" },
    { key: "unpaid", num: fmtUSD(Math.round(owed.usd)), label: "Unpaid · " + counts.unpaid, cls: "c-garnet" },
    { key: "chase", num: counts.chase, label: "Needs chase", cls: "c-amber" },
    { key: "soon", num: counts.soon, label: "Due soon", cls: "c-sapphire" },
    { key: "ok", num: counts.ok, label: "On track", cls: "c-emerald" },
    { key: "hold", num: counts.hold, label: "On hold", cls: "" },
    { key: "closed", num: counts.closed, label: "Sai Ram / closed", cls: "" }
  ];
  document.getElementById("b2c-cards").innerHTML = cardSpecs.map(c => `
    <div class="card ${c.cls} ${b2cFilter === c.key ? "card-active" : ""}" data-key="${c.key ?? ""}">
      <div class="num">${c.num}</div><div class="label">${c.label}</div>
    </div>`).join("");
  document.querySelectorAll("#b2c-cards .card").forEach(card => card.addEventListener("click", () => {
    const key = card.dataset.key || null;
    b2cFilter = b2cFilter === key ? null : key;
    renderB2c();
  }));

  const wrap = document.getElementById("b2c-table-wrap");
  const visible = b2cFilter ? enriched.filter(e => e.h.key === b2cFilter)
    : enriched.filter(e => !["closed", "hold"].includes(e.h.key));
  const done = enriched.filter(e => e.h.key === "closed");
  const dateCell = s => s ? escapeHtml(fmtDate(parseDate(s))) : '<span class="muted">&mdash;</span>';
  const rowHtml = ({ o, h }) => {
    const stageLabel = (B2C_STAGES.find(s => s.id === o.stage) || {}).label || o.stage;
    const age = o.last_update_on ? daysDiff(today, parseDate(o.last_update_on)) : null;
    const canLog = o.owner_id === session.user.id && h.key !== "closed";
    const money = o.balance_due !== null && o.balance_due !== undefined
      ? fmtMoney(o.balance_due, o.currency) + ' <span class="muted">owed</span>'
      : (o.invoice_amount !== null && o.invoice_amount !== undefined ? fmtMoney(o.invoice_amount, o.currency) + ' <span class="muted">invoice</span>' : '<span class="muted">&mdash;</span>');
    return `
    <tr class="order-row order-${h.key === "unpaid" ? "chase" : h.key}">
      <td class="company">${escapeHtml(o.client)}
        <div class="order-item">${escapeHtml(o.item)}</div>
        ${o.reference ? `<div class="order-ref">${escapeHtml(o.reference)}</div>` : ""}
      </td>
      <td class="muted">${escapeHtml(o.salesperson) || "&mdash;"}</td>
      <td><span class="pill pill-b2c-${o.stage}">${escapeHtml(stageLabel)}</span></td>
      <td class="muted">${o.waiting_on ? escapeHtml(B2C_WAITING[o.waiting_on]) : "&mdash;"}</td>
      <td class="order-update">${o.next_action_on ? `<span class="order-date">${dateCell(o.next_action_on)}</span>` : ""}
        ${o.next_action ? `<div class="order-update-text">${escapeHtml(o.next_action)}</div>` : (o.next_action_on ? "" : '<span class="muted">&mdash;</span>')}
      </td>
      <td class="order-date">${money}</td>
      <td class="order-update">
        ${o.last_update_on ? `<span class="order-date">${escapeHtml(fmtDate(parseDate(o.last_update_on)))}</span> <span class="muted">(${age === 0 ? "today" : age + "d ago"})</span>` : '<span class="muted">&mdash;</span>'}
        ${o.last_update ? `<div class="order-update-text">${escapeHtml(o.last_update)}</div>` : ""}
      </td>
      <td class="muted">${escapeHtml(ownerName(o.owner_id))}</td>
      <td class="order-flags">${h.reasons.map(r => `<span class="order-flag flag-${h.key === "unpaid" ? "chase" : h.key}">${escapeHtml(r)}</span>`).join("")}
        ${o.notes ? `<div class="notes-cell">${escapeHtml(o.notes)}</div>` : ""}
      </td>
      <td>${canLog ? `<button type="button" class="log-update-btn" data-id="${o.id}" title="Log an update dated today">Log update</button>` : ""}</td>
    </tr>`;
  };
  const table = list => `
    <div class="table-scroll"><table>
      <thead><tr><th>Client / item</th><th>Salesperson</th><th>Stage</th><th>Waiting on</th><th>Next action</th><th>Money</th><th>Last update</th><th>Owner</th><th>Flags</th><th></th></tr></thead>
      <tbody>${list.map(rowHtml).join("")}</tbody>
    </table></div>`;
  const main = visible.length ? table(visible)
    : `<div class="empty-state">${b2cOrders.length ? "Nothing here." : "No B2C deals tracked yet."}</div>`;
  const doneSection = !b2cFilter && done.length ? `
    <details class="completed-orders"${b2cDoneOpen ? " open" : ""}>
      <summary>Sai Ram / closed (${done.length})</summary>${table(done)}
    </details>` : "";
  wrap.innerHTML = main + doneSection;
  const det = wrap.querySelector(".completed-orders");
  if (det) det.addEventListener("toggle", () => { b2cDoneOpen = det.open; });
  wrap.querySelectorAll(".log-update-btn").forEach(btn => btn.addEventListener("click", () => logB2cUpdate(btn.dataset.id)));
}

async function logB2cUpdate(id) {
  const text = window.prompt("What's the latest? (logged as today's update)");
  if (text === null) return;
  const { error } = await sb.from("b2c_orders").update({ last_update_on: hkDateToday(), last_update: text.trim() }).eq("id", id);
  if (error) { console.error("logB2cUpdate:", error.message); alert("Couldn't save: " + error.message); return; }
  loadB2c();
}

// ---------- Cash (what's due, what's coming in, client money held) ----------
// Company-wide like Orders. Liquidity is tight, so every committed payment sits here until it's
// paid: direction "out" is owed, "in" is expected, "held" is a client prepayment we owe back in
// goods. Rows are added and edited from chat (see CLAUDE.md); the only in-app write is marking
// one of your own rows paid / received / delivered.
const CASH_CATEGORIES = {
  goods: "Goods", shipping: "Shipping", tax_legal: "Tax / legal", fixed: "Fixed", staff: "Staff",
  director: "Director", bank: "Bank", client: "Client", other: "Other"
};
const CASH_STATUS_LABEL = {
  out: { planned: "Planned", approved: "Approved", paid: "Paid", deferred: "Deferred", cancelled: "Cancelled" },
  in: { planned: "Expected", approved: "Confirmed", paid: "Received", deferred: "Deferred", cancelled: "Cancelled" },
  held: { planned: "Owed in goods", approved: "Owed in goods", paid: "Delivered", deferred: "Deferred", cancelled: "Cancelled" }
};
const CASH_WEEKS = 12;
let cashFilter = null;

async function loadCash() {
  const [items, accounts] = await Promise.all([
    sb.from("cash_items").select("*").order("due_on", { nullsFirst: false }),
    sb.from("cash_accounts").select("*").order("account")
  ]);
  if (items.error) console.error("loadCash items:", items.error.message);
  if (accounts.error) console.error("loadCash accounts:", accounts.error.message);
  cashItems = items.data || [];
  cashAccounts = accounts.data || [];
  cashLoaded = true;
  renderCash();
  renderNumbers();
}

function fmtUSD(n) {
  if (n === null || n === undefined || n === "") return "TBD";
  const v = Number(n);
  const abs = Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: v % 1 ? 2 : 0, maximumFractionDigits: 2 });
  return (v < 0 ? "−$" : "$") + abs;
}

const isOpen = c => !["paid", "cancelled", "deferred"].includes(c.status);

// Which bucket a row falls in, for the summary cards and the table filter.
function cashBucket(c, today) {
  if (c.status === "cancelled") return "cancelled";
  if (c.status === "paid") return "paid";
  if (c.status === "deferred") return "deferred";
  if (c.direction === "held") return "held";
  if (c.direction === "in") return "in";
  if (!c.due_on) return "later";
  const diff = daysDiff(parseDate(c.due_on), today);
  if (diff < 0) return "overdue";
  if (diff <= 7) return "week";
  return "later";
}

function renderCash() {
  const today = new Date();
  const sum = list => list.reduce((t, c) => t + Number(c.amount_usd || 0), 0);
  const noAmount = list => list.filter(c => c.amount_usd === null).length;
  const buckets = {};
  cashItems.forEach(c => { const b = cashBucket(c, today); (buckets[b] = buckets[b] || []).push(c); });
  const get = k => buckets[k] || [];
  const paid30 = get("paid").filter(c => c.paid_on && daysDiff(today, parseDate(c.paid_on)) <= 30);

  const cashOnHand = sum(cashAccounts.map(a => ({ amount_usd: a.balance_usd })));
  const openOut = cashItems.filter(c => c.direction === "out" && isOpen(c));
  const openIn = cashItems.filter(c => c.direction === "in" && isOpen(c));
  const position = cashOnHand + sum(openIn) - sum(openOut);

  document.getElementById("cash-subtitle").textContent =
    "Cash — what's due, what's coming in, and client money held, as of " +
    today.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });

  const cardSpecs = [
    { key: "overdue", list: get("overdue"), label: "Overdue", cls: "c-garnet" },
    { key: "week", list: get("week"), label: "Due in 7 days", cls: "c-amber" },
    { key: "later", list: get("later"), label: "Later / no date", cls: "" },
    { key: "in", list: get("in"), label: "Expected in", cls: "c-emerald" },
    { key: "held", list: get("held"), label: "Client money held", cls: "c-accent" },
    { key: "deferred", list: get("deferred"), label: "Deferred", cls: "" },
    { key: "paid", list: paid30, label: "Paid (30 days)", cls: "c-sapphire" }
  ];
  document.getElementById("cash-cards").innerHTML = cardSpecs.map(c => `
    <div class="card ${c.cls} ${cashFilter === c.key ? "card-active" : ""}" data-key="${c.key}">
      <div class="num">${fmtUSD(sum(c.list))}</div>
      <div class="label">${c.label} · ${c.list.length}${noAmount(c.list) ? ` (${noAmount(c.list)} TBD)` : ""}</div>
    </div>
  `).join("");
  document.querySelectorAll("#cash-cards .card").forEach(card => {
    card.addEventListener("click", () => {
      cashFilter = cashFilter === card.dataset.key ? null : card.dataset.key;
      renderCash();
    });
  });

  const balanceNote = cashAccounts.length
    ? cashAccounts.map(a => `${escapeHtml(a.account)} ${fmtUSD(a.balance_usd)} (${escapeHtml(fmtDate(parseDate(a.as_of)))})`).join(" · ")
    : "No bank balances logged yet — tell Claude the Airwallex / DBS balances.";
  document.getElementById("cash-position").innerHTML = `
    <div class="cash-equation">
      <span><span class="muted">Cash on hand</span> <b>${cashAccounts.length ? fmtUSD(cashOnHand) : "?"}</b></span>
      <span class="op">+</span>
      <span><span class="muted">Expected in</span> <b>${fmtUSD(sum(openIn))}</b></span>
      <span class="op">−</span>
      <span><span class="muted">Unpaid out</span> <b>${fmtUSD(sum(openOut))}</b></span>
      <span class="op">=</span>
      <span class="${position < 0 ? "short" : "ok"}"><b>${fmtUSD(position)}</b> ${position < 0 ? "short" : "spare"}</span>
    </div>
    <div class="cash-balances muted">${balanceNote}${noAmount(openOut) ? ` · ${noAmount(openOut)} unpaid item(s) have no amount yet` : ""}</div>
    ${b2cOwedTotal().rows.length ? `<div class="cash-balances muted">B2C delivered but unpaid: <b>${fmtUSD(Math.round(b2cOwedTotal().usd))}</b> across ${b2cOwedTotal().rows.length} client(s) — not in the position above; see the B2C tab.</div>` : ""}
  `;

  renderCashOutlook(today, cashOnHand);

  const wrap = document.getElementById("cash-table-wrap");
  const defaultKeys = ["overdue", "week", "later"];
  const visible = cashItems.filter(c => {
    const b = cashBucket(c, today);
    if (cashFilter === "paid") return paid30.includes(c);
    return cashFilter ? b === cashFilter : defaultKeys.includes(b);
  });
  const rank = { overdue: 0, week: 1, later: 2 };
  visible.sort((a, b) => (rank[cashBucket(a, today)] ?? 3) - (rank[cashBucket(b, today)] ?? 3)
    || (a.due_on || "9999").localeCompare(b.due_on || "9999")
    || Number(b.amount_usd || 0) - Number(a.amount_usd || 0));
  if (!visible.length) {
    wrap.innerHTML = `<div class="empty-state">${cashItems.length ? "Nothing here." : "No payments tracked yet."}</div>`;
    return;
  }

  const rows = visible.map(c => {
    const b = cashBucket(c, today);
    let due = '<span class="muted">&mdash;</span>';
    if (c.due_on) {
      const diff = daysDiff(parseDate(c.due_on), today);
      const rel = c.status === "paid" ? "" : diff < 0 ? `${-diff}d overdue` : diff === 0 ? "today" : `in ${diff}d`;
      due = `<span class="order-date">${escapeHtml(fmtDate(parseDate(c.due_on)))}</span>${rel ? `<div class="cash-rel ${diff < 0 ? "flag-chase" : diff <= 7 ? "flag-soon" : "muted"}">${rel}</div>` : ""}`;
    }
    const doneLabel = { out: "Mark paid", in: "Mark received", held: "Mark delivered" }[c.direction];
    const canMark = c.owner_id === session.user.id && !["paid", "cancelled"].includes(c.status);
    return `
    <tr class="cash-row cash-${b}">
      <td class="company">${escapeHtml(c.counterparty)}
        ${c.description ? `<div class="order-item">${escapeHtml(c.description)}</div>` : ""}
        ${c.reference ? `<div class="order-ref">${escapeHtml(c.reference)}</div>` : ""}
      </td>
      <td><span class="pill pill-cash-cat">${escapeHtml(CASH_CATEGORIES[c.category] || c.category)}</span></td>
      <td class="cash-amount ${c.direction === "in" ? "cash-in" : ""}">${c.direction === "in" ? "+" : ""}${fmtUSD(c.amount_usd)}</td>
      <td>${due}</td>
      <td><span class="pill pill-cash-${c.status}">${escapeHtml(CASH_STATUS_LABEL[c.direction][c.status] || c.status)}</span>
        ${c.paid_on ? `<div class="cash-rel muted">${escapeHtml(fmtDate(parseDate(c.paid_on)))}</div>` : ""}</td>
      <td class="muted">${escapeHtml(ownerName(c.owner_id))}</td>
      <td class="muted cash-funded">${escapeHtml(c.funded_by) || "&mdash;"}</td>
      <td>${c.notes ? `<div class="notes-cell">${escapeHtml(c.notes)}</div>` : ""}</td>
      <td>${canMark ? `<button type="button" class="log-update-btn cash-mark-btn" data-id="${c.id}">${doneLabel}</button>` : ""}</td>
    </tr>`;
  }).join("");
  wrap.innerHTML = `
    <div class="table-scroll">
    <table>
      <thead><tr><th>Who / what</th><th>Category</th><th class="cash-amount">Amount</th><th>Due</th><th>Status</th><th>Owner</th><th>Funded by</th><th>Notes</th><th></th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    </div>
  `;
  wrap.querySelectorAll(".cash-mark-btn").forEach(btn => btn.addEventListener("click", () => markCashDone(btn.dataset.id)));
}

// Week-by-week outlook: overdue and undated open items land in "Now"; each column is a Mon-Sun
// week. Closing balance starts from cash on hand, so the first negative column is the crunch.
function renderCashOutlook(today, cashOnHand) {
  const el = document.getElementById("cash-outlook");
  const monday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - ((today.getDay() + 6) % 7));
  const cols = [{ label: "Now", inn: 0, out: 0 }];
  for (let w = 0; w < CASH_WEEKS; w++) {
    const start = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + w * 7);
    cols.push({ label: start.toLocaleDateString(undefined, { month: "short", day: "numeric" }), start, inn: 0, out: 0 });
  }
  cashItems.filter(c => c.direction !== "held" && isOpen(c) && c.amount_usd !== null).forEach(c => {
    let idx = 0;
    if (c.due_on) {
      const due = parseDate(c.due_on);
      if (daysDiff(due, today) >= 0) {
        idx = Math.floor(daysDiff(due, monday) / 7) + 1;
        if (idx > CASH_WEEKS) return; // beyond the window
      }
    }
    cols[idx][c.direction === "in" ? "inn" : "out"] += Number(c.amount_usd);
  });
  let bal = cashOnHand;
  cols.forEach(col => { bal += col.inn - col.out; col.close = bal; });
  const cell = v => v ? fmtUSD(v) : '<span class="muted">&mdash;</span>';
  el.innerHTML = `
    <div class="cash-outlook-title">Week-by-week ${cashAccounts.length ? "" : '<span class="muted">(starting from $0 until bank balances are logged)</span>'}</div>
    <div class="table-scroll cash-outlook">
    <table>
      <thead><tr><th></th>${cols.map(c => `<th>${escapeHtml(c.label)}</th>`).join("")}</tr></thead>
      <tbody>
        <tr><td class="muted">In</td>${cols.map(c => `<td class="cash-in">${cell(c.inn)}</td>`).join("")}</tr>
        <tr><td class="muted">Out</td>${cols.map(c => `<td>${cell(c.out)}</td>`).join("")}</tr>
        <tr class="cash-close"><td>Balance</td>${cols.map(c => `<td class="${c.close < 0 ? "short" : ""}">${fmtUSD(c.close)}</td>`).join("")}</tr>
      </tbody>
    </table>
    </div>
  `;
}

async function markCashDone(id) {
  const { error } = await sb.from("cash_items").update({ status: "paid", paid_on: hkDateToday() }).eq("id", id);
  if (error) { console.error("markCashDone:", error.message); alert("Couldn't save: " + error.message); return; }
  loadCash();
}

// ---------- 3 Musts Today ----------
const MUST_1_LABEL = "Make 5 cold calls or send 5 cold emails";

function renderMusts() {
  const own = isOwnData();
  const visible = dailyMusts
    .filter(m => !m.done)
    .filter(m => own || m.slot === 1 || m.content.trim()) // don't show empty, uneditable slots on a read-only view
    .sort((a, b) => a.slot - b.slot);

  const rows = visible.map(m => {
    const isFixed = m.slot === 1;
    const editable = own && !isFixed;
    const placeholder = !isFixed ? ' data-placeholder="+ Add a focus for today"' : "";
    const content = isFixed ? MUST_1_LABEL : escapeHtml(m.content);
    return `
      <div class="must-row">
        <span class="checkbox${own ? "" : " disabled"}" data-action="must-toggle" data-slot="${m.slot}">
          <svg viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="3"><path d="M4 12l6 6L20 6"/></svg>
        </span>
        <div class="must-content" contenteditable="${editable}" data-slot="${m.slot}"${placeholder}>${content}</div>
      </div>
    `;
  }).join("");

  document.getElementById("musts-wrap").innerHTML = `
    <div class="musts-card">
      <div class="musts-heading">3 Musts Today</div>
      ${rows || '<div class="musts-empty">All clear for today.</div>'}
    </div>
  `;

  document.querySelectorAll('#musts-wrap .checkbox[data-action="must-toggle"]:not(.disabled)').forEach(cb => {
    cb.addEventListener("click", e => {
      e.stopPropagation();
      toggleMust(Number(cb.dataset.slot));
    });
  });

  document.querySelectorAll('#musts-wrap .must-content[contenteditable="true"]').forEach(el => {
    el.addEventListener("click", e => e.stopPropagation());
    el.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); el.blur(); } });
    el.addEventListener("blur", () => saveMustContent(Number(el.dataset.slot), el.innerText.trim()));
  });
}

async function toggleMust(slot) {
  const m = dailyMusts.find(x => x.slot === slot);
  if (!m) return;

  if (slot === 1) {
    m.done = true;
    m.reset_date = hkDateToday();
    renderMusts();
    const { error } = await sb.from("daily_musts").update({ done: true, reset_date: m.reset_date }).eq("id", m.id);
    if (error) console.error("toggleMust:", error.message);
  } else {
    // Slots 2/3 aren't archived either — "done" just clears the slot, ready for the next thing.
    m.content = "";
    m.done = false;
    renderMusts();
    const { error } = await sb.from("daily_musts").update({ content: "", done: false }).eq("id", m.id);
    if (error) console.error("toggleMust:", error.message);
  }
}

async function saveMustContent(slot, text) {
  const m = dailyMusts.find(x => x.slot === slot);
  if (!m || text === m.content) return;
  m.content = text;
  const { error } = await sb.from("daily_musts").update({ content: text }).eq("id", m.id);
  if (error) console.error("saveMustContent:", error.message);
}

function parseBold(text) {
  return escapeHtml(text).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
}

function serializeOutlineEditable(el) {
  // Rich sources (confirmed directly in Apple Notes' own clipboard export) commonly leave a
  // trailing empty <b></b> right after a real bold span, marking where bold formatting ends —
  // an artifact of Cocoa's rich text writer, not something the user typed. Left unstripped, the
  // bold-to-** conversion below turns that into a literal "****" splice right after real bold
  // text, which is exactly the garbage that showed up after a real paste. Strip empty bold tags
  // before converting non-empty ones.
  let html = el.innerHTML
    .replace(/<(b|strong)>\s*<\/(b|strong)>/gi, "")
    .replace(/<(b|strong)>(.*?)<\/(b|strong)>/gi, "**$2**");
  const div = document.createElement("div");
  div.innerHTML = html;
  return (div.textContent || "").replace(/ /g, " ").trim();
}

function placeCaretAtStart(el) {
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(true);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}

function placeCaretAtEnd(el) {
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(false);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}

function placeCaretAtOffset(el, offset) {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let node, remaining = offset;
  while ((node = walker.nextNode())) {
    if (remaining <= node.length) {
      const range = document.createRange();
      range.setStart(node, remaining);
      range.collapse(true);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      return;
    }
    remaining -= node.length;
  }
  placeCaretAtEnd(el);
}

function isCaretAtStart(el) {
  const sel = window.getSelection();
  if (!sel.rangeCount || !sel.isCollapsed) return false;
  const range = sel.getRangeAt(0);
  const testRange = document.createRange();
  testRange.selectNodeContents(el);
  testRange.setEnd(range.startContainer, range.startOffset);
  return testRange.toString().length === 0;
}

function splitContentAtCaret(el) {
  const sel = window.getSelection();
  const range = sel.getRangeAt(0);
  const beforeRange = document.createRange();
  beforeRange.selectNodeContents(el);
  beforeRange.setEnd(range.startContainer, range.startOffset);
  const afterRange = document.createRange();
  afterRange.selectNodeContents(el);
  afterRange.setStart(range.startContainer, range.startOffset);

  const beforeDiv = document.createElement("div");
  beforeDiv.appendChild(beforeRange.cloneContents());
  const afterDiv = document.createElement("div");
  afterDiv.appendChild(afterRange.cloneContents());

  return { before: serializeOutlineEditable(beforeDiv), after: serializeOutlineEditable(afterDiv) };
}

// Cross-line Up/Down navigation: each line is its own contenteditable, so the browser's
// default arrow-key handling can't cross between them on its own. These check whether the
// caret is on the visual first/last line of the CURRENT field (not just "is it multi-line") so
// arrowing within a wrapped paragraph still works normally, and only jump fields at the edge.
function getCaretClientRect(el) {
  const sel = window.getSelection();
  if (!sel.rangeCount) return null;
  const range = sel.getRangeAt(0).cloneRange();
  range.collapse(true);
  const rects = range.getClientRects();
  return rects.length ? rects[0] : null;
}

function caretOnLastLine(el) {
  const rect = getCaretClientRect(el);
  if (!rect) return true;
  const elRect = el.getBoundingClientRect();
  const lineHeight = parseFloat(getComputedStyle(el).lineHeight) || rect.height || 18;
  return elRect.bottom - rect.bottom < lineHeight * 0.6;
}

function caretOnFirstLine(el) {
  const rect = getCaretClientRect(el);
  if (!rect) return true;
  const elRect = el.getBoundingClientRect();
  const lineHeight = parseFloat(getComputedStyle(el).lineHeight) || rect.height || 18;
  return rect.top - elRect.top < lineHeight * 0.6;
}

function placeCaretNear(el, x, y) {
  let range = null;
  if (document.caretRangeFromPoint) {
    range = document.caretRangeFromPoint(x, y);
  } else if (document.caretPositionFromPoint) {
    const pos = document.caretPositionFromPoint(x, y);
    if (pos) { range = document.createRange(); range.setStart(pos.offsetNode, pos.offset); }
  }
  if (range && el.contains(range.startContainer)) {
    range.collapse(true);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  } else {
    placeCaretAtStart(el);
  }
}

function navigableOutlineFields() {
  return Array.from(document.querySelectorAll('#todo-wrap .outline-content'));
}

// The whole outline is one shared contenteditable region (see renderOutline), so the ancestor
// stays focused throughout — moving the caret between rows only needs a Range/Selection change,
// never re-focusing an individual row (they aren't separately focusable elements any more).
function outlineArrowKey(e, el) {
  if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
  const rect = getCaretClientRect(el);
  const x = rect ? rect.left : el.getBoundingClientRect().left + 4;
  const fields = navigableOutlineFields();
  const idx = fields.indexOf(el);

  if (e.key === "ArrowDown" && caretOnLastLine(el)) {
    const next = fields[idx + 1];
    if (next) {
      e.preventDefault();
      const targetRect = next.getBoundingClientRect();
      placeCaretNear(next, x, targetRect.top + 2);
    }
  } else if (e.key === "ArrowUp" && caretOnFirstLine(el)) {
    const prev = fields[idx - 1];
    if (prev) {
      e.preventDefault();
      const targetRect = prev.getBoundingClientRect();
      placeCaretNear(prev, x, targetRect.bottom - 2);
    }
  }
}

function buildOutlineTree(nodes) {
  const byId = {};
  nodes.forEach(n => { byId[n.id] = Object.assign({}, n, { children: [] }); });
  const roots = [];
  nodes.forEach(n => {
    if (n.parent_id && byId[n.parent_id]) byId[n.parent_id].children.push(byId[n.id]);
    else roots.push(byId[n.id]);
  });
  (function sortRec(list) { list.sort((a, b) => a.position - b.position); list.forEach(c => sortRec(c.children)); })(roots);
  return roots;
}

// Every Supabase round-trip in this environment costs ~1s, so these mutations update local
// state and re-render immediately (optimistic), firing the actual write in the background.
// The realtime subscription still reconciles with the server afterward (harmless no-op re-render
// when it's just confirming our own write, essential when the change came from elsewhere).
//
// New nodes get a temp- id immediately (so they're focusable/typeable at once) and get relabeled
// to their real uuid in place once the insert resolves, with no re-render (so an in-progress edit
// is never disturbed). Anything that needs to write to a node by id — including a second Enter
// fired before the first node's insert has confirmed, or a debounced content save that fires long
// after — awaits `resolveOutlineId` first so it never sends a temp- id to the database.
// pendingOutlineIds[tempId] holds the in-flight insert Promise while it's pending, then the
// resolved real id itself afterward (not deleted) — a debounced save can look up a temp id well
// after its insert already resolved, and `await` on a plain string just yields that string back.
const pendingOutlineIds = {};
async function resolveOutlineId(id) {
  if (!id || !id.startsWith("temp-")) return id;
  const pending = pendingOutlineIds[id];
  return pending ? (await pending) || id : id;
}

// A node's own `.id` field gets overwritten to its real uuid the moment an insert resolves (see
// insertOptimisticOutlineNode), so looking it up by a temp id that's already resolved would find
// nothing — check the temp id first (covers the still-in-flight case) and fall back to whatever
// it resolved to (covers the case where the insert beat this call, e.g. a debounced content save
// firing well after a fast insert).
function findOutlineNodeByAnyId(id) {
  return outlineNodes.find(n => n.id === id) || outlineNodes.find(n => n.id === pendingOutlineIds[id]);
}

// A row's own content should only ever hold plain text plus inline <strong> spans (from
// **bold**) or a lone placeholder <br> — that's all our own rendering and editing code ever
// produces. Block-level markup (ol/ul/li/div/p/table) has no business being in there; its
// presence means rich HTML got into the DOM some other way (e.g. a native paste that wasn't
// actually intercepted) rather than through any controlled path. Flattening a whole foreign
// subtree like that into one string is exactly how a good-looking paste turns into a mangled
// blob after the next reload — so decline the save outright rather than risk it, even though
// the paste handler below is now supposed to make this unreachable.
function hasUnexpectedBlockMarkup(el) {
  return !!el.querySelector("ol, ul, li, div, p, table, tr, td, h1, h2, h3, h4, h5, h6");
}

async function saveOutlineContent(id, el) {
  if (hasUnexpectedBlockMarkup(el)) {
    console.error("saveOutlineContent: unexpected block-level markup in row, declining to save", el.innerHTML.slice(0, 200));
    return;
  }
  const content = serializeOutlineEditable(el);
  const node = findOutlineNodeByAnyId(id);
  if (node) node.content = content;
  const realId = await resolveOutlineId(id);
  const { error } = await sb.from("todo_outline").update({ content }).eq("id", realId);
  if (error) console.error("saveOutlineContent:", error.message);
}

// The whole outline is one shared contenteditable region (see renderOutline) rather than one
// field per row, so plain typing no longer fires a per-row blur to save on — instead every
// keystroke schedules a debounced save for whichever row the caret is currently in, and anything
// that mutates a row directly (split, merge, multi-row replace) cancels that row's pending timer
// first so a stale debounce can never fire afterward and clobber the fresh content with an old
// captured snapshot of the DOM node.
const saveDebounceTimers = {};
function cancelPendingSave(id) {
  if (saveDebounceTimers[id]) { clearTimeout(saveDebounceTimers[id]); delete saveDebounceTimers[id]; }
}
function scheduleOutlineSave(id, el) {
  cancelPendingSave(id);
  saveDebounceTimers[id] = setTimeout(() => {
    delete saveDebounceTimers[id];
    if (!findOutlineNodeByAnyId(id)) return; // row was deleted before the debounce fired
    saveOutlineContent(id, el);
  }, 500);
}
function flushPendingSaves() {
  Object.keys(saveDebounceTimers).forEach(id => {
    clearTimeout(saveDebounceTimers[id]);
    delete saveDebounceTimers[id];
    const el = document.querySelector(`.outline-content[data-id="${id}"]`);
    if (el) saveOutlineContent(id, el);
  });
}

// Lightweight undo for the structural outline operations that bypass the browser's native undo
// entirely — Enter-split, Backspace-merge, and paste/Backspace/Delete over a multi-row selection
// all call preventDefault() and do their own DOM/data manipulation, so there's nothing in the
// browser's own undo history for Cmd+Z to revert. Plain typing is untouched by this: ordinary
// character input is never intercepted, so native undo already handles it on its own.
// Each entry is a full snapshot of outlineNodes taken right before one of those operations
// mutates anything; undoing restores it and reconciles the database against whatever the diff
// between "now" and "the snapshot" actually is (some rows re-inserted, some deleted, some just
// updated) rather than needing separate undo logic per operation type.
const outlineUndoStack = [];
const MAX_OUTLINE_UNDO = 20;
function pushOutlineUndoSnapshot() {
  outlineUndoStack.push(outlineNodes.map(n => ({ ...n })));
  if (outlineUndoStack.length > MAX_OUTLINE_UNDO) outlineUndoStack.shift();
}
async function undoLastOutlineChange() {
  const snapshot = outlineUndoStack.pop();
  if (!snapshot) return;
  const currentById = new Map(outlineNodes.map(n => [n.id, n]));
  const snapshotById = new Map(snapshot.map(n => [n.id, n]));
  const isReal = id => !id.startsWith("temp-");

  // A row created by the very operation being undone may still be temp- at this point (its
  // insert hasn't resolved yet) — that in-flight insert was never cancelled, so it's still going
  // to land in the database regardless of what happens to local state here. Skipping it (instead
  // of waiting for it to resolve and then deleting the real row) would leave it to write itself
  // in as an orphan no one's tracking anymore, the exact way undo could silently leave a ghost
  // duplicate behind. toInsert/toUpdate only ever touch rows that already existed before the
  // operation being undone, which by definition already had real ids — no such race there.
  const toDelete = outlineNodes.filter(n => !snapshotById.has(n.id));
  const toInsert = snapshot.filter(n => isReal(n.id) && !currentById.has(n.id));
  const toUpdate = snapshot.filter(n => {
    const cur = currentById.get(n.id);
    return cur && isReal(n.id) && (
      cur.content !== n.content || cur.done !== n.done || cur.position !== n.position ||
      cur.parent_id !== n.parent_id || cur.list_style !== n.list_style
    );
  });

  outlineNodes = snapshot.map(n => ({ ...n }));
  renderTodo();

  const ops = [];
  toDelete.forEach(n => ops.push(resolveOutlineId(n.id).then(realId => sb.from("todo_outline").delete().eq("id", realId))));
  toInsert.forEach(n => ops.push(sb.from("todo_outline").insert({
    id: n.id, owner_id: n.owner_id, parent_id: n.parent_id, position: n.position,
    list_style: n.list_style, content: n.content, done: n.done
  })));
  toUpdate.forEach(n => ops.push(sb.from("todo_outline").update({
    content: n.content, done: n.done, position: n.position, parent_id: n.parent_id, list_style: n.list_style
  }).eq("id", n.id)));
  const results = await Promise.all(ops);
  results.forEach(r => { if (r && r.error) console.error("undoLastOutlineChange:", r.error.message); });
}

// Focuses the shared editable ancestor (not the row itself — rows aren't separately focusable)
// then places the caret/selection inside the given row. This fires after every Enter/Backspace/
// paste, right after renderTodo() has just replaced the whole outline's markup — a plain
// .focus() call in that situation makes the browser scroll the newly-(re)focused element into
// view on its own, which is the entire outline (a single huge contenteditable div), so the page
// visibly jumped to its top on every Enter. preventScroll stops that default behavior; the caret
// still lands in the right row either way since that's handled separately below.
function focusOutlineAncestorOf(el) {
  const editable = el && el.closest(".outline-editable");
  if (editable) editable.focus({ preventScroll: true });
}

// Finds the .outline-content row the caret is currently sitting in, if any.
function currentOutlineRow() {
  const sel = window.getSelection();
  if (!sel.rangeCount) return null;
  let node = sel.getRangeAt(0).startContainer;
  if (node.nodeType === Node.TEXT_NODE) node = node.parentElement;
  return node ? node.closest(".outline-content") : null;
}

// Resolves the current selection down to the .outline-content rows its start and end fall in,
// so a drag-selection spanning multiple rows can be reasoned about as a row range. Clones the
// range immediately rather than handing back the live Selection's own Range object — anything
// downstream that mutates the DOM (e.g. building the before/after clones below) has no business
// being able to shift boundary points out from under a range someone else is still holding.
function getSelectionRowSpan() {
  const sel = window.getSelection();
  if (!sel.rangeCount) return null;
  const range = sel.getRangeAt(0).cloneRange();
  let startNode = range.startContainer.nodeType === Node.TEXT_NODE ? range.startContainer.parentElement : range.startContainer;
  let endNode = range.endContainer.nodeType === Node.TEXT_NODE ? range.endContainer.parentElement : range.endContainer;
  const startEl = startNode && startNode.closest(".outline-content");
  const endEl = endNode && endNode.closest(".outline-content");
  if (!startEl || !endEl) return null;
  return { range, startEl, endEl };
}

// True when `range` covers the entirety of `editableEl`'s contents (start at or before the very
// first position, end at or after the very last) — what a native Cmd+A on that region actually
// produces. Used to tell "select the whole document, like Cmd+A in Notes or Word" apart from an
// ordinary drag-selection, since the two need completely different paste/delete handling: a
// same-parent run of rows vs. a full rebuild of the entire list.
function isWholeRegionSelected(range, editableEl) {
  const full = document.createRange();
  full.selectNodeContents(editableEl);
  try {
    return range.compareBoundaryPoints(Range.START_TO_START, full) <= 0 &&
           range.compareBoundaryPoints(Range.END_TO_END, full) >= 0;
  } catch (err) {
    return false;
  }
}

// Resolves the current selection's `.outline-editable` ancestor directly from the live Selection,
// without going through getSelectionRowSpan(). That matters specifically for a real Cmd+A: both
// the browser's native Select All and selectAllInOutlineEditable's own range.selectNodeContents()
// produce a Range whose start/end containers are the editable element ITSELF (an element node
// with a child offset), not a text node inside some row — getSelectionRowSpan only knows how to
// resolve a boundary that's already inside a row, via .closest() walking upward from it, so it
// returns null for a container-level boundary like this one and silently drops the whole
// operation. .closest() on the editable element itself still matches immediately, so this always
// finds the right region regardless of which shape the boundary happens to be.
function currentEditableRegion() {
  const sel = window.getSelection();
  if (!sel.rangeCount) return null;
  const range = sel.getRangeAt(0);
  const node = range.startContainer.nodeType === Node.TEXT_NODE ? range.startContainer.parentElement : range.startContainer;
  return node ? node.closest(".outline-editable") : null;
}

// Selects everything inside the shared editable region the given row lives in — matching what
// Cmd+A means in any normal document editor (Notes, Word): select the whole thing, not just one
// line. Native Cmd+A already does exactly this on its own since the whole outline is one shared
// contenteditable host, so this only needs to reproduce that on the right element and focus it.
function selectAllInOutlineEditable(el) {
  const editable = el.closest(".outline-editable");
  if (!editable) return;
  editable.focus({ preventScroll: true });
  const range = document.createRange();
  range.selectNodeContents(editable);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}

// Rich outline sources hand the browser real nested <ol>/<ul><li> markup in the clipboard's HTML
// flavor — that's the only place the actual structure lives; their plain-text flavor commonly
// bakes each item's own "1. "/"2. " marker in as literal characters with no indentation at all,
// so there's nothing for a tab-count heuristic to find. Parses that HTML into a flat {depth,
// text, listType} list instead. Always parses into a detached container that's never inserted
// into the page — this reads the markup, it never lets it touch the live DOM. Returns null if the
// markup doesn't contain any list items at all, so the caller can fall back to plain text.
//
// Confirmed directly against Apple Notes' own clipboard export (not guessed): it does NOT nest a
// sub-list inside the <li> it belongs to (<li>text<ol>...</ol></li>). It puts the nested
// <ol>/<ul> as a plain SIBLING of the <li> elements, immediately after whichever <li> it belongs
// to — <li>A</li><ol><li>A's child</li></ol><li>B</li>. Walking only *into* each <li> for a
// nested list never finds these (they're a sibling, not a descendant), which is exactly why every
// level past the first was silently dropped before. parseListChildren below walks a list's own
// children in document order instead, treating a nested <ol>/<ul> as the children of whichever
// <li> most recently preceded it at that level.
//
// Section headings ("MBM", "Operations" — plain, sometimes-bold paragraphs, not list items) carry
// no indentation info of their own in this export: there is nothing in either clipboard flavor
// that distinguishes a top-level heading from one meant to sit under another heading. What IS
// unambiguous is that everything following a heading (any number of separate <ol>/<ul> blocks,
// blank spacer paragraphs skipped) belongs to it, one level deeper — so each heading becomes its
// own depth-0 "none" line, and every list line after it gets +1 added to whatever depth
// parseListChildren already gave it, until the next heading resets that base back to 0.
function parseNestedLinesFromHtml(html) {
  if (!html) return null;
  // Apple Notes (and most rich sources) hand over a FULL HTML document on the clipboard —
  // <!doctype>, <html>, a <head> with a <style> block full of the source's CSS rules, then
  // <body>. Setting that whole string as a plain <div>'s innerHTML doesn't cleanly separate head
  // from body the way real document parsing does — a leading <style> tag's raw CSS text ends up
  // treated as if it were a paragraph of visible content, exactly the way "p.p1 {margin: ...}"
  // showed up as a line in a real paste. Parsing through DOMParser instead produces a proper,
  // fully separate Document (never inserted into the live page either), whose .body correctly
  // excludes anything that belongs in .head.
  const doc = new DOMParser().parseFromString(html, "text/html");
  const container = doc.body;
  if (!container || !container.querySelector("li")) return null;

  function textOf(el) {
    const clone = el.cloneNode(true);
    clone.querySelectorAll("ol, ul").forEach(n => n.remove());
    return serializeOutlineEditable(clone);
  }

  function parseListChildren(listEl, depth, listType) {
    const out = [];
    Array.from(listEl.children).forEach(child => {
      if (child.tagName === "LI") {
        const text = textOf(child);
        if (text.trim()) out.push({ depth, text, listType });
      } else if (child.tagName === "OL" || child.tagName === "UL") {
        const childType = child.tagName === "OL" ? "numbered" : "dashed";
        out.push(...parseListChildren(child, depth + 1, childType));
      }
    });
    return out;
  }

  const lines = [];
  let headingDepthBase = 0;
  Array.from(container.children).forEach(child => {
    if (child.tagName === "OL" || child.tagName === "UL") {
      const listType = child.tagName === "OL" ? "numbered" : "dashed";
      parseListChildren(child, 0, listType).forEach(line => {
        lines.push({ depth: line.depth + headingDepthBase, text: line.text, listType: line.listType });
      });
    } else {
      const text = textOf(child);
      if (text.trim()) {
        lines.push({ depth: 0, text, listType: "none" });
        headingDepthBase = 1;
      }
      // A blank spacer paragraph (no text — just <br>) leaves headingDepthBase untouched, so
      // several separate list blocks under the same heading, split only by blank lines, all
      // still land as that heading's children rather than resetting to top level.
    }
  });
  return lines.length ? lines : null;
}

// Falls back to the clipboard's plain-text flavor when there's no usable HTML list structure —
// still tries a leading-tab-per-level heuristic for sources that do encode depth that way in
// plain text, but most of the time (a plain multi-line paste with no real hierarchy) this just
// produces everything at depth 0, which is the correct, honest answer for genuinely flat text.
function parseNestedLinesFromPlainText(text) {
  const lines = text.split(/\r\n|\r|\n/);
  return lines.map(line => {
    const m = line.match(/^\t*/);
    return { depth: m[0].length, text: line.slice(m[0].length), listType: null };
  });
}

// Replaces whatever `span` covers — a run of whole rows, or just part of one row — with
// `parsedLines` (an array of {depth, text}, depth relative to startNode's own level, one entry
// per resulting row). Used for pasting a multi-line block over a drag-selection, and for
// Backspace/Delete when a selection spans more than one row. Takes `span` from the caller rather
// than re-deriving it from the live selection — by the time this runs, whatever prompted it
// (preventDefault, other synchronous work) has already happened, so re-querying the selection
// here would be reasoning about browser state that's no longer guaranteed to match what the
// caller actually saw. Declines (returns false, changes nothing) for selections that cross into a
// different nesting level, that touch a row with children, or where the computed prefix/suffix
// come out longer than the rows they supposedly came from — the last one is a sanity backstop, not
// a case that's expected to legitimately trigger, but a Range that's ended up somewhere it
// shouldn't should never be trusted with rewriting rows.
async function replaceOutlineSelectionRange(parsedLines, span) {
  if (!span) return false;
  const { range, startEl, endEl } = span;

  const startId = startEl.dataset.id;
  const endId = endEl.dataset.id;
  const startNode = outlineNodes.find(n => n.id === startId);
  const endNode = outlineNodes.find(n => n.id === endId);
  if (!startNode || !endNode) return false;
  if ((startNode.parent_id || null) !== (endNode.parent_id || null)) return false;

  const siblings = outlineNodes
    .filter(n => (n.parent_id || null) === (startNode.parent_id || null))
    .sort((a, b) => a.position - b.position);
  const startIdx = siblings.findIndex(n => n.id === startId);
  const endIdx = siblings.findIndex(n => n.id === endId);
  if (startIdx === -1 || endIdx === -1 || startIdx > endIdx) return false;

  const rowsInRange = siblings.slice(startIdx, endIdx + 1);
  if (rowsInRange.some(n => outlineNodes.some(c => c.parent_id === n.id))) return false;

  // startEl/endEl were derived from range.startContainer/endContainer via .closest(), so by
  // construction the boundary points should always be inside them — but that reasoning has
  // burned us before (a stale clone, a re-render landing at the wrong moment, anything that
  // leaves the Range referencing something it shouldn't by the time we get here). Rather than
  // trust that invariant implicitly, check it explicitly: if either boundary point isn't
  // actually contained in the row it's supposed to describe, refuse to build any Range from it
  // at all. This is what actually prevents a boundary that's ended up elsewhere from producing a
  // Range that spans out into unrelated content — checking the input, not just the output.
  if (!startEl.contains(range.startContainer) || !endEl.contains(range.endContainer)) {
    console.error("replaceOutlineSelectionRange: selection boundary not contained in its row, aborting");
    return false;
  }

  const beforeRange = document.createRange();
  beforeRange.selectNodeContents(startEl);
  beforeRange.setEnd(range.startContainer, range.startOffset);
  const beforeDiv = document.createElement("div");
  beforeDiv.appendChild(beforeRange.cloneContents());
  const prefix = serializeOutlineEditable(beforeDiv);

  const afterRange = document.createRange();
  afterRange.selectNodeContents(endEl);
  afterRange.setStart(range.endContainer, range.endOffset);
  const afterDiv = document.createElement("div");
  afterDiv.appendChild(afterRange.cloneContents());
  const suffix = serializeOutlineEditable(afterDiv);

  // prefix can never be longer than startNode's own original content (it's defined as "the part
  // of startNode's content before the selection"), same for suffix against endNode — if either
  // comes out longer, the Range boundary ended up somewhere outside the row it was supposed to
  // be scoped to, and trusting it would risk splicing in unrelated content from elsewhere in the
  // tree. Bail out rather than write anything in that case.
  if (prefix.length > startNode.content.length || suffix.length > endNode.content.length) {
    console.error("replaceOutlineSelectionRange: prefix/suffix exceeded source row length, aborting");
    return false;
  }

  // The first parsed line always continues at startNode's own level (there's nothing sensible
  // for it to nest under, whatever depth it nominally carries), and gets whatever unselected
  // text preceded the selection within startNode prepended to it; the last gets whatever
  // unselected text followed the selection within endNode appended.
  const resultLines = (parsedLines.length ? parsedLines.map(l => ({ ...l })) : [{ depth: 0, text: "" }]);
  resultLines[0].depth = 0;
  resultLines[0].text = prefix + resultLines[0].text;
  resultLines[resultLines.length - 1].text = resultLines[resultLines.length - 1].text + suffix;

  const deleteIds = rowsInRange.slice(1).map(n => n.id);
  cancelPendingSave(startId);
  deleteIds.forEach(cancelPendingSave);

  pushOutlineUndoSnapshot();
  startNode.content = resultLines[0].text;
  // startNode itself is reused as the first resulting row rather than recreated, so its own
  // list_style needs the same source-matching treatment every other depth-0 line gets — otherwise
  // it would silently keep whatever style it happened to have before the paste (most commonly
  // "dashed", the fallback new empty rows get) even when the pasted content is clearly numbered.
  if (resultLines[0].listType) startNode.list_style = resultLines[0].listType;
  outlineNodes = outlineNodes.filter(n => !deleteIds.includes(n.id));

  const remainingSiblings = outlineNodes
    .filter(n => (n.parent_id || null) === (startNode.parent_id || null))
    .sort((a, b) => a.position - b.position);
  const afterIdx = remainingSiblings.findIndex(n => n.id === startId);
  const nextSibling = remainingSiblings[afterIdx + 1];
  const basePos = startNode.position;
  const endPos = nextSibling ? nextSibling.position : basePos + 1;
  const topLevelCount = resultLines.filter(l => l.depth === 0).length;

  // Walk the parsed lines with a stack of "most recently created row at each depth" — each new
  // line nests under whichever shallower row most recently preceded it, a direct translation of
  // the source's own list nesting into parent/child relationships. Top-level continuations
  // (depth 0) are spaced fractionally into the gap after startNode, same as the flat case always
  // was; anything deeper is a brand-new subtree with no pre-existing siblings to conflict with,
  // so it just counts up from 0. Each row's list_style matches whichever kind of list (<ol> vs
  // <ul>) it actually came from in the source when that's known; falling back to startNode's own
  // style for depth 0, or "dashed" for anything deeper, only when it isn't.
  const stack = [{ depth: 0, id: startId }];
  let topSeen = 0;
  let lastRowId = startId;
  for (let i = 1; i < resultLines.length; i++) {
    const { depth, text, listType } = resultLines[i];
    while (stack.length > 1 && stack[stack.length - 1].depth >= depth) stack.pop();
    const parent = stack[stack.length - 1];
    let parentId, position, listStyle;
    if (depth === 0) {
      topSeen++;
      parentId = startNode.parent_id;
      position = basePos + (endPos - basePos) * (topSeen / topLevelCount);
      listStyle = listType || startNode.list_style;
    } else {
      parentId = parent.id;
      position = outlineNodes.filter(n => n.parent_id === parentId).length;
      listStyle = listType || "dashed";
    }
    const { tempId } = insertOptimisticOutlineNode(parentId, position, listStyle, text);
    stack.push({ depth, id: tempId });
    lastRowId = tempId;
  }

  renderTodo();

  const lastLine = resultLines[resultLines.length - 1].text;
  focusOutlineNode(lastRowId, Math.max(0, lastLine.length - suffix.length));

  const realStartId = await resolveOutlineId(startId);
  const ops = [sb.from("todo_outline").update({ content: startNode.content, list_style: startNode.list_style }).eq("id", realStartId)];
  for (const delId of deleteIds) {
    const realDelId = await resolveOutlineId(delId);
    ops.push(sb.from("todo_outline").delete().eq("id", realDelId));
  }
  const results = await Promise.all(ops);
  results.forEach(({ error }) => { if (error) console.error("replaceOutlineSelectionRange:", error.message); });

  return true;
}

function nextPositionUnder(parentId) {
  const siblings = outlineNodes.filter(n => (n.parent_id || null) === (parentId || null));
  return siblings.length ? Math.max(...siblings.map(n => n.position)) + 1 : 0;
}

// Whole-document replace: fires when the user Cmd+A's the ENTIRE list (see isWholeRegionSelected)
// and pastes over it — the same way Select All + paste replaces a whole document in Notes or
// Word, used here to resync from an external copy of the list rather than editing individual
// rows. `parsedLines` may legitimately be empty (a real Cmd+A + Delete/Backspace clearing
// everything); only a missing array short-circuits.
//
// Unlike replaceOutlineSelectionRange (a same-parent run of rows), this wipes every node in the
// tree and rebuilds it from parsedLines.
//
// Section headings (list_style "none") in the new content are matched by exact text against
// whatever heading of the same name already exists anywhere in the CURRENT tree and inherit that
// heading's existing parent_id — this is what keeps hand-built hierarchy (e.g. "MBM" nested under
// "B2B Client") intact across a resync, since Apple Notes' clipboard export carries no signal at
// all for heading-to-heading nesting (confirmed directly: two heading paragraphs in its HTML are
// indistinguishable siblings whether one is conceptually "under" the other or not). A heading
// with no existing match — a genuinely new section — defaults to top-level.
//
// Beyond headings, ANY node (heading or not) whose exact content and list_style matches a line in
// the new content keeps its own id and gets updated in place rather than deleted and recreated.
// Only a node with no match at all is actually deleted.
async function replaceEntireOutlineRegion(parsedLines) {
  if (!parsedLines) return false;

  const usedLineIdx = new Set();
  const matchForNode = new Map();
  outlineNodes.forEach(node => {
    const idx = parsedLines.findIndex((l, i) =>
      !usedLineIdx.has(i) && l.text.trim() === node.content.trim() && (l.listType || "dashed") === node.list_style
    );
    if (idx !== -1) { usedLineIdx.add(idx); matchForNode.set(node.id, idx); }
  });

  const toDeleteNodes = outlineNodes.filter(n => !matchForNode.has(n.id));
  const toDeleteIds = new Set(toDeleteNodes.map(n => n.id));

  const existingHeadingParentByText = new Map();
  outlineNodes.forEach(n => {
    if (n.list_style === "none") existingHeadingParentByText.set(n.content.trim(), n.parent_id || null);
  });

  toDeleteIds.forEach(cancelPendingSave);
  pushOutlineUndoSnapshot();

  const ops = [];
  toDeleteNodes.forEach(n => {
    ops.push(resolveOutlineId(n.id).then(realId => sb.from("todo_outline").delete().eq("id", realId)));
  });
  outlineNodes = outlineNodes.filter(n => !toDeleteIds.has(n.id));

  const lineIdxToNodeId = new Map();
  matchForNode.forEach((idx, nodeId) => lineIdxToNodeId.set(idx, nodeId));

  const stack = [];
  for (let i = 0; i < parsedLines.length; i++) {
    const { depth, text, listType } = parsedLines[i];
    while (stack.length && stack[stack.length - 1].depth >= depth) stack.pop();
    const parent = stack.length ? stack[stack.length - 1] : null;
    const matchedNodeId = lineIdxToNodeId.get(i);

    let rowId;
    if (matchedNodeId) {
      const node = findOutlineNodeByAnyId(matchedNodeId);
      const parentId = depth === 0
        ? (existingHeadingParentByText.has(text.trim()) ? existingHeadingParentByText.get(text.trim()) : (node.parent_id || null))
        : parent.id;
      const position = nextPositionUnder(parentId);
      node.parent_id = parentId;
      node.position = position;
      node.list_style = listType || node.list_style;
      node.content = text;
      rowId = matchedNodeId;
      ops.push(resolveOutlineId(rowId).then(realId => sb.from("todo_outline").update({
        parent_id: parentId, position, list_style: node.list_style, content: text
      }).eq("id", realId)));
    } else {
      const parentId = depth === 0
        ? (existingHeadingParentByText.has(text.trim()) ? existingHeadingParentByText.get(text.trim()) : null)
        : parent.id;
      const position = nextPositionUnder(parentId);
      const { tempId } = insertOptimisticOutlineNode(parentId, position, listType || "dashed", text);
      rowId = tempId;
    }
    stack.push({ depth, id: rowId });
  }

  renderTodo();
  const results = await Promise.all(ops);
  results.forEach(r => { if (r && r.error) console.error("replaceEntireOutlineRegion:", r.error.message); });
  return true;
}

// Swaps a temp id for the real one everywhere it appears in the DOM, without touching the
// DOM nodes themselves — preserves focus/cursor/selection if the user is still mid-edit there.
function relabelOutlineNodeId(oldId, newId) {
  document.querySelectorAll(`[data-id="${oldId}"]`).forEach(el => { el.dataset.id = newId; });
  document.querySelectorAll(`[data-parent-id="${oldId}"]`).forEach(el => { el.dataset.parentId = newId; });
  // Any row created (optimistically) as a child of this one before this insert resolved is
  // still carrying the old temp id as its own parent_id in memory — without this, buildOutlineTree
  // would stop finding its parent the moment this id changes, and it'd render as orphaned/top-level.
  outlineNodes.forEach(n => { if (n.parent_id === oldId) n.parent_id = newId; });
}

function insertOptimisticOutlineNode(parentId, position, listStyle, content) {
  const tempId = "temp-" + Math.random().toString(36).slice(2);
  const optimisticNode = { id: tempId, owner_id: session.user.id, parent_id: parentId, position, list_style: listStyle, content, done: false };
  outlineNodes.push(optimisticNode);

  // parentId may itself be another row's still-unresolved temp id (e.g. nesting a pasted child
  // under a sibling row created earlier in the very same paste) — the database has no idea what
  // a "temp-" string is, so the real parent id has to be awaited before this row's own insert
  // can go out, even though the optimistic node above is already showing with the temp parentId.
  const promise = resolveOutlineId(parentId)
    .then(realParentId => sb.from("todo_outline")
      .insert({ owner_id: session.user.id, parent_id: realParentId, position, list_style: listStyle, content })
      .select().single())
    .then(({ data, error }) => {
      if (error) {
        console.error("insertOptimisticOutlineNode:", error.message);
        delete pendingOutlineIds[tempId];
        outlineNodes = outlineNodes.filter(n => n.id !== tempId);
        renderTodo();
        return null;
      }
      Object.assign(optimisticNode, data);
      relabelOutlineNodeId(tempId, data.id);
      // Keep this mapping (as the resolved id itself, not a pending promise) rather than
      // deleting it — a debounced save can still look up this temp id well after the insert
      // resolves, and resolveOutlineId needs something to return besides the temp id itself.
      pendingOutlineIds[tempId] = data.id;
      return data.id;
    });
  pendingOutlineIds[tempId] = promise;

  return { tempId, optimisticNode };
}

function focusOutlineNode(id, offset) {
  const el = document.querySelector(`.outline-content[data-id="${id}"]`);
  if (!el) return;
  focusOutlineAncestorOf(el);
  if (typeof offset === "number") placeCaretAtOffset(el, offset);
  else placeCaretAtStart(el);
}

async function outlineEnterKey(el, id) {
  const node = outlineNodes.find(n => n.id === id);
  if (!node) return;
  cancelPendingSave(id);
  const { before, after } = splitContentAtCaret(el);

  const siblings = outlineNodes
    .filter(n => (n.parent_id || null) === (node.parent_id || null))
    .sort((a, b) => a.position - b.position);
  const idx = siblings.findIndex(n => n.id === id);
  const nextSibling = siblings[idx + 1];
  const newPosition = nextSibling ? (node.position + nextSibling.position) / 2 : node.position + 1;

  pushOutlineUndoSnapshot();
  node.content = before;
  const { tempId } = insertOptimisticOutlineNode(node.parent_id, newPosition, node.list_style, after);
  renderTodo();
  focusOutlineNode(tempId, 0);

  const realId = await resolveOutlineId(id);
  const { error } = await sb.from("todo_outline").update({ content: before }).eq("id", realId);
  if (error) console.error("outlineEnterKey:", error.message);
}

// A non-collapsed selection spanning more than one row takes the multi-row replace path (same
// one paste uses, just with empty replacement text); a selection within a single row is left to
// the browser's native Backspace, since that's always worked fine on its own. Only a plain
// collapsed caret at the start of a row falls through to the existing merge-with-previous logic.
async function outlineBackspaceKey(e, el, id) {
  const sel = window.getSelection();
  if (sel.rangeCount && !sel.isCollapsed) {
    // Check for a whole-region (real Cmd+A) selection FIRST, straight off the live Selection —
    // see currentEditableRegion for why getSelectionRowSpan can't be trusted to even recognize
    // this case, let alone resolve it.
    const rawRange = sel.getRangeAt(0);
    const wholeEditableEl = currentEditableRegion();
    if (wholeEditableEl && isWholeRegionSelected(rawRange, wholeEditableEl)) {
      e.preventDefault();
      await replaceEntireOutlineRegion([]);
      return;
    }
    const span = getSelectionRowSpan();
    if (span && span.startEl !== span.endEl) {
      e.preventDefault();
      await replaceOutlineSelectionRange([{ depth: 0, text: "", listType: null }], span);
    }
    return;
  }

  if (!isCaretAtStart(el)) return;
  const node = outlineNodes.find(n => n.id === id);
  if (!node) return;
  if (outlineNodes.some(n => n.parent_id === id)) return; // has children — too risky to auto-merge

  const siblings = outlineNodes
    .filter(n => (n.parent_id || null) === (node.parent_id || null))
    .sort((a, b) => a.position - b.position);
  const idx = siblings.findIndex(n => n.id === id);
  if (idx <= 0) return; // no previous sibling to merge into

  const prev = siblings[idx - 1];
  if (outlineNodes.some(n => n.parent_id === prev.id)) return; // previous has children — skip

  e.preventDefault();
  cancelPendingSave(prev.id);
  cancelPendingSave(id);
  const currentContent = serializeOutlineEditable(el);
  const caretPos = prev.content.length;
  const mergedContent = (prev.content + currentContent).trim();

  pushOutlineUndoSnapshot();
  prev.content = mergedContent;
  outlineNodes = outlineNodes.filter(n => n.id !== id);
  renderTodo();
  focusOutlineNode(prev.id, caretPos);

  const [realPrevId, realId] = await Promise.all([resolveOutlineId(prev.id), resolveOutlineId(id)]);
  await Promise.all([
    sb.from("todo_outline").update({ content: mergedContent }).eq("id", realPrevId),
    sb.from("todo_outline").delete().eq("id", realId)
  ]);
}

// A non-collapsed selection spanning more than one row deletes the range (same path paste and
// Backspace use); anything else is left to native behavior, matching how Delete already worked
// (or rather, didn't do anything special) before this change.
function outlineDeleteKey(e) {
  const sel = window.getSelection();
  if (!sel.rangeCount || sel.isCollapsed) return;
  const rawRange = sel.getRangeAt(0);
  const wholeEditableEl = currentEditableRegion();
  if (wholeEditableEl && isWholeRegionSelected(rawRange, wholeEditableEl)) {
    e.preventDefault();
    replaceEntireOutlineRegion([]);
    return;
  }
  const span = getSelectionRowSpan();
  if (!span || span.startEl === span.endEl) return;
  e.preventDefault();
  replaceOutlineSelectionRange([{ depth: 0, text: "", listType: null }], span);
}

// Numbered markers compose their ancestor's own number as a prefix — a numbered item nested
// under item "2." renders as "2.1.", "2.2.", ...; a further nested one under "2.1." renders as
// "2.1.1." — rather than every nested numbered list restarting at a bare "1." on its own.
// numberPrefix carries that path down through the recursion; it only ever gets set (to the
// current item's own full marker) when the current node itself is numbered, so a numbered list
// nested under a dashed item or a heading still starts fresh at "1." — there's no numeric parent
// path to inherit there. Dashed markers are untouched, always just "–" regardless of depth.
function renderOutlineList(nodes, numberPrefix = "") {
  if (!nodes.length) return "";
  let numberIdx = 0;
  const rows = nodes.map(n => {
    let marker = "";
    let childPrefix = "";
    if (n.list_style === "numbered") {
      numberIdx++;
      marker = numberPrefix + numberIdx + ".";
      childPrefix = marker;
    } else if (n.list_style === "dashed") {
      marker = "&ndash;";
    }
    const isHeading = n.list_style === "none";
    // marker is a contenteditable="false" island inside the shared editable region below (see
    // renderOutline) — otherwise it'd be typeable/selectable text itself.
    return `
      <div class="outline-node ${isHeading ? "outline-heading" : "outline-item"}">
        <div class="outline-row">
          ${marker ? `<span class="outline-marker" contenteditable="false">${marker}</span>` : ""}
          <div class="outline-content" data-id="${n.id}">${n.content ? parseBold(n.content) : "<br>"}</div>
        </div>
        ${renderOutlineList(n.children, childPrefix)}
      </div>
    `;
  }).join("");
  return `<div class="outline-list">${rows}</div>`;
}

// The whole tree (every depth, every section) renders inside one shared contenteditable div
// rather than one per row — that's what lets a native mouse-drag selection span multiple rows at
// all; browsers won't let a drag selection cross from one contenteditable region into a separate
// one. Enter/Backspace/arrow-nav/paste are still fully custom-handled (see initOutlineEditing
// below), so this doesn't hand line-splitting over to the browser — it only unlocks selection,
// copy, and paste spanning rows.
function renderOutline() {
  const own = isOwnData();
  const tree = buildOutlineTree(outlineNodes);
  document.getElementById("todo-wrap").innerHTML =
    `<div class="outline-editable" contenteditable="${own}">${renderOutlineList(tree)}</div>`;
}

// Attached once to the stable #todo-wrap element (renderOutline only ever replaces its
// innerHTML, never the element itself), delegating to whichever row the selection is currently
// in — the individual rows aren't separately focusable any more, so per-row listeners no longer
// make sense. Guarded by isOwnData() since read-only views never render an editable region at all.
let outlineEditingInitialized = false;
function initOutlineEditing() {
  if (outlineEditingInitialized) return;
  outlineEditingInitialized = true;
  const wrap = document.getElementById("todo-wrap");

  wrap.addEventListener("keydown", e => {
    if (!isOwnData()) return;
    if (e.key === "Delete") { outlineDeleteKey(e); return; }
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === "z") {
      // Only take over Cmd/Ctrl+Z when there's actually a structural change to undo — otherwise
      // leave it alone so native undo still handles plain typing within a row.
      if (outlineUndoStack.length) { e.preventDefault(); undoLastOutlineChange(); }
      return;
    }
    // A non-collapsed selection's Backspace (a row-range delete, or a real Cmd+A whole-region
    // clear) is handled here directly, before the currentOutlineRow() gate below — that gate
    // can't resolve a whole-region selection's boundary at all (its Range points at the editable
    // element itself, not at any row's text; see currentEditableRegion), so falling through to
    // it first would silently drop this case exactly the way paste almost did. A collapsed caret
    // still needs `el`/`id` for the merge-with-previous logic, so only a real selection short-
    // circuits here — outlineBackspaceKey's own selection branch doesn't touch either argument.
    if (e.key === "Backspace") {
      const sel = window.getSelection();
      if (sel.rangeCount && !sel.isCollapsed) {
        outlineBackspaceKey(e, null, null);
        return;
      }
    }
    const el = currentOutlineRow();
    if (!el) return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a") {
      // Matches Cmd+A in any normal document editor (Notes, Word): select everything in the
      // whole list, not just the current line — this is also what makes "select all, then paste
      // a freshly-copied version of the whole list over it" work at all; a selection that only
      // covers one row can never be replaced with a multi-section document.
      e.preventDefault();
      selectAllInOutlineEditable(el);
      return;
    }
    if (e.key === "Enter") { e.preventDefault(); outlineEnterKey(el, el.dataset.id); }
    else if (e.key === "Backspace") { outlineBackspaceKey(e, el, el.dataset.id); }
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") { outlineArrowKey(e, el); }
  });

  wrap.addEventListener("input", () => {
    if (!isOwnData()) return;
    const el = currentOutlineRow();
    if (!el) return;
    scheduleOutlineSave(el.dataset.id, el);
  });

  // Rich clipboard sources (iCloud Notes, Word, etc.) carry real nested <ol>/<li>/<div>
  // structure in their HTML flavor, but their plain-text flavor doesn't always mark line breaks
  // the same way — some encode a whole list with no \n between items at all. Deciding whether to
  // intercept a paste based on the plain text's line count let that HTML slip through natively
  // on exactly those sources: it renders looking perfectly fine (it's genuine rich markup being
  // shown as-is), but the very next content save flattens that whole foreign subtree into one
  // string, which is how a good paste turns into a mangled all-bold blob after a reload. So:
  // ALWAYS take control of paste here, unconditionally, and never let the browser's own paste
  // insertion touch the DOM at all — only ever insert the plain-text flavor, ourselves.
  wrap.addEventListener("paste", e => {
    if (!isOwnData()) return;
    e.preventDefault();
    const sel = window.getSelection();
    if (!sel.rangeCount) return;
    const clipboard = e.clipboardData || window.clipboardData;
    const html = clipboard.getData("text/html");
    const text = clipboard.getData("text/plain");
    if (text == null && !html) return;
    // Try the HTML flavor's real list structure first (falling back to plain text, tab-depth
    // heuristic and all, only when there's no usable list markup) — the reconciliation this
    // feeds into never inserts raw HTML into the DOM either way, it only ever writes plain text
    // (with **bold** markers) into rows, whether pasting one line or many.
    const parsedLines = parseNestedLinesFromHtml(html) || parseNestedLinesFromPlainText(text || "");

    // A selection covering the ENTIRE editable region (a real Cmd+A, not just a drag-selection
    // that happens to span several rows) is a whole-document resync, not an in-place row
    // replace — it needs the full wipe-and-rebuild path, matching headings against the current
    // tree, rather than the same-parent-run logic replaceOutlineSelectionRange is built for. This
    // has to be checked straight off the live Selection, BEFORE calling getSelectionRowSpan —
    // see currentEditableRegion for why: a real Cmd+A's Range boundaries point at the editable
    // element itself (not into any row's text), which getSelectionRowSpan can't resolve at all
    // and would otherwise just silently bail out on, dropping the paste entirely.
    const rawRange = sel.getRangeAt(0);
    const wholeEditableEl = currentEditableRegion();
    if (wholeEditableEl && isWholeRegionSelected(rawRange, wholeEditableEl)) {
      replaceEntireOutlineRegion(parsedLines);
      return;
    }

    const span = getSelectionRowSpan();
    if (!span) return;
    replaceOutlineSelectionRange(parsedLines, span);
  });

  // Flush any pending debounced save the instant focus leaves the editable region entirely
  // (e.g. switching tabs), so a quick edit-then-navigate-away never gets silently dropped.
  wrap.addEventListener("focusout", flushPendingSaves);
}

// ---------- numbers (key financial figures) ----------
// Monthly revenue / gross profit are a snapshot copied from the B2C Lead Management Sheet (tab "1"),
// which stays the ledger. Opex: a month's ACTUAL figure when known (monthly_financials.opex_usd),
// otherwise the ESTIMATED run-rate = sum of opex_budget (known recurring costs). Fiscal year starts
// in FY_START_MONTH (1-based). True profit / burn = gross profit after commissions − opex.
const FY_START_MONTH = 4; // April
let monthlyFin = [];
let opexBudget = [];
let numbersSnaps = {};
let numbersLoaded = false;

async function loadNumbers() {
  const [m, o, s] = await Promise.all([
    sb.from("monthly_financials").select("*").order("month", { ascending: false }),
    sb.from("opex_budget").select("*").eq("active", true).order("position"),
    sb.from("numbers_snapshots").select("*")
  ]);
  if (m.error) console.error("loadNumbers months:", m.error.message);
  if (o.error) console.error("loadNumbers opex:", o.error.message);
  if (s.error) console.error("loadNumbers snapshots:", s.error.message);
  monthlyFin = m.data || [];
  opexBudget = o.data || [];
  numbersSnaps = Object.fromEntries((s.data || []).map(r => [r.key, r]));
  numbersLoaded = true;
  renderNumbers();
}

function fmtPct(n) { return n === null || n === undefined || !isFinite(n) ? "—" : (n * 100).toFixed(1) + "%"; }
function fmtK(n) {
  if (n === null || n === undefined || n === "") return "—";
  const v = Number(n);
  return (v < 0 ? "−$" : "$") + Math.abs(v).toLocaleString("en-US", { maximumFractionDigits: 0 });
}

// Layout mirrors the training log: headline cards + plan/health/sessions panels on the left,
// rolling 6-month tables on the right. Gross profit (as Krishna defines it) = revenue − (COGS +
// Fitaye commission + shipping) = sheet "Gross Profit Z" (gross_profit_net_usd). Net profit =
// gross profit BEFORE commission − opex, because opex already holds every Fitaye payment
// (base + commission); starting from GP after commission would count the commission twice.
const NX_SECTION_ORDER = ["Consultation services", "Staff & contractors", "Rent", "Utilities & phone", "Software & subscriptions",
  "Professional (accountant / legal)", "Shipping", "Marketing", "Tax", "Bank fees", "Reimbursements", "Other"];
const NX_NOT_OPEX = ["Director draws", "Loan payments"];
// fixed = same amount every month whatever we sell; variable = moves with volume / usage.
function nxTag(section, line) {
  if (/mortgage|revolving/i.test(line)) return "fixed";
  if (/trade finance/i.test(line)) return "variable";
  if (/^cheque|office rent/i.test(line)) return "fixed";
  return { "Rent": "fixed", "Utilities & phone": "fixed", "Software & subscriptions": "fixed",
    "Professional (accountant / legal)": "fixed" }[section] || "variable";
}

function renderNumbers() {
  if (!numbersLoaded || !cashLoaded) return;
  const today = new Date();
  const num = v => (v === null || v === undefined || v === "") ? null : Number(v);
  const sum = (list, f) => list.reduce((t, x) => t + (num(f(x)) || 0), 0);
  const avgOf = (list, f) => { const v = list.map(f).map(num).filter(x => x !== null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
  const esc = escapeHtml;

  // --- live cash (Cash + B2C tabs). Client money held is a memo: its factory cost is already in "we owe".
  const cashOnHand = sum(cashAccounts, a => a.balance_usd);
  const openOf = dir => cashItems.filter(c => c.direction === dir && !["paid", "cancelled", "deferred"].includes(c.status));
  const held = sum(openOf("held"), c => c.amount_usd);
  const deferredOut = sum(cashItems.filter(c => c.direction === "out" && c.status === "deferred"), c => c.amount_usd);
  const owedToUs = sum(openOf("in"), c => c.amount_usd) + b2cOwedTotal().usd;
  const weOwe = sum(openOf("out"), c => c.amount_usd);
  const afterObligations = cashOnHand + owedToUs - weOwe;
  const opexEst = sum(opexBudget.filter(x => x.category !== "directors"), x => x.monthly_usd);

  // --- months ---
  const fyYear = today.getMonth() + 1 >= FY_START_MONTH ? today.getFullYear() : today.getFullYear() - 1;
  const fyStart = new Date(fyYear, FY_START_MONTH - 1, 1);
  const fyEnd = new Date(fyYear + 1, FY_START_MONTH - 1, 0);
  const curMonth = new Date(today.getFullYear(), today.getMonth(), 1);
  const actualFyRaw = monthlyFin.filter(r => num(r.opex_usd) !== null && parseDate(r.month) >= fyStart);
  const avgRaw = f => actualFyRaw.length ? actualFyRaw.reduce((t, r) => t + (num(f(r)) || 0), 0) / actualFyRaw.length : null;
  const opexFallback = avgRaw(r => r.opex_usd) ?? opexEst;
  const drawsFallback = avgRaw(r => r.director_draws_usd);
  const consultOf = r => r.cost_breakdown && r.cost_breakdown["Consultation services"]
    ? Object.values(r.cost_breakdown["Consultation services"]).reduce((t, v) => t + (num(v) || 0), 0) : null;
  const rows = monthlyFin.map(r => {
    const d = parseDate(r.month);
    const opexActual = num(r.opex_usd);
    const inFy = d >= fyStart;
    const opex = opexActual !== null ? opexActual : (inFy ? opexFallback : null);
    const draws = num(r.director_draws_usd) ?? (opexActual === null && inFy ? drawsFallback : null);
    const gp = num(r.gross_profit_net_usd) ?? num(r.gross_profit_usd);      // after commission (Krishna's GP)
    const gpBase = num(r.gross_profit_usd) ?? gp;                          // before commission
    const coreRev = num(r.revenue_usd) !== null ? num(r.revenue_usd) - (num(r.passthrough_revenue_usd) || 0) : null;
    const net = gpBase === null || opex === null ? null : gpBase - opex;
    return { ...r, d, inFy, partial: d.getTime() === curMonth.getTime(), opexActual, opex,
      opexIsEst: opexActual === null && opex !== null, draws, gp, gpBase, coreRev, net,
      gm: coreRev && gp !== null ? gp / coreRev : null, consult: consultOf(r) };
  }).sort((a, b) => b.d - a.d);
  const full = rows.filter(r => r.d < curMonth);
  const last6 = full.slice(0, 6);
  const fyAll = rows.filter(r => r.inFy);
  const fyFull = full.filter(r => r.inFy);
  const fyRev = sum(fyAll, r => r.revenue_usd), fyGp = sum(fyAll, r => r.gp);
  const fyCoreRev = sum(fyAll.filter(r => r.coreRev !== null), r => r.coreRev);
  const fyNet = sum(fyFull, r => r.net);
  const fyFullCore = sum(fyFull.filter(r => r.coreRev !== null), r => r.coreRev);
  const fyEstMonths = fyFull.filter(r => r.opexIsEst).length;
  const avgDraws = avgOf(fyFull, r => r.draws);
  const burnBase = avgOf(fyFull, r => r.opex) ?? opexEst;
  const runway = burnBase > 0 ? cashOnHand / (burnBase + (avgDraws || 0)) : null;
  const fyFullGpBase = sum(fyFull, r => r.gpBase), fyFullCoreRevGm = fyFullCore ? fyFullGpBase / fyFullCore : null;
  const breakEvenRev = fyFullCoreRevGm ? (burnBase + (avgDraws || 0)) / fyFullCoreRevGm : null;
  const fyLabel = `FY ${fyYear}/${String((fyYear + 1) % 100).padStart(2, "0")}`;
  const mShort = d => d.toLocaleDateString("en-GB", { month: "short", year: "numeric" });
  const mOnly = d => d.toLocaleDateString("en-GB", { month: "short" });
  const dayMs = 86400000;
  const daysLeft = Math.max(0, Math.ceil((fyEnd - new Date(today.getFullYear(), today.getMonth(), today.getDate())) / dayMs));
  const cls = v => v === null ? "" : v < 0 ? "short" : "ok";
  const money = v => v === null || v === undefined ? '<span class="muted">—</span>' : fmtK(v);
  const est = r => r.opexIsEst ? ' <i class="muted">est.</i>' : "";
  const lastUpdated = monthlyFin.map(r => r.updated_at).filter(Boolean).sort().pop();

  // --- headline cards ---
  const card = (val, label, sub, c) => `<div class="nx-card"><div class="nx-val ${c || ""}">${val}</div><div class="nx-label">${label}</div>${sub ? `<div class="nx-sub">${sub}</div>` : ""}</div>`;
  const lastMonth = full[0];
  const lastActual = rows.find(r => r.opexActual !== null);
  const avg6Rev = avgOf(last6, r => r.revenue_usd);
  const avg6Opex = avgOf(last6.filter(r => !r.opexIsEst), r => r.opex);
  const fyMonthsSoFar = fyAll.length;
  const topCards = [
    card(fmtK(fyRev), "Revenue", `${fyLabel} to date · ${fyMonthsSoFar} mo incl. ${mOnly(curMonth)} so far`),
    card(fmtK(fyGp), "Gross profit", `revenue − (COGS + commission + shipping) · ${fmtPct(fyCoreRev ? fyGp / fyCoreRev : null)} margin`),
    card(fmtK(fyNet), "Net profit", `GP − opex · ${fyFull.length} full mo${fyEstMonths ? `, ${fyEstMonths} est.` : ""} · ${fmtPct(fyFullCore ? fyNet / fyFullCore : null)} margin`, cls(fyNet)),
    card(fmtK(cashOnHand), "Cash on hand", runway === null ? "bank balances logged" : `${runway.toFixed(1)} months runway at opex + draws`)
  ].join("");
  const wideCards = [
    card(lastMonth ? fmtK(lastMonth.revenue_usd) : "—", `Revenue last month${lastMonth ? ` · ${mShort(lastMonth.d)}` : ""}`,
      lastMonth ? `${lastMonth.orders_count ?? "?"} orders${num(lastMonth.passthrough_revenue_usd) ? ` · incl. ${fmtK(lastMonth.passthrough_revenue_usd)} pass-through` : ""} · 6-mo avg ${fmtK(avg6Rev)}` : ""),
    card(lastActual ? fmtK(lastActual.opexActual) : "—", `Operating expenses${lastActual ? ` · ${mShort(lastActual.d)}` : ""}`,
      `incl. all consultation services (Fitaye …) · excl. director draws · 6-mo avg ${fmtK(avg6Opex)}${lastActual && lastMonth && lastActual.d < lastMonth.d ? ` · ${mOnly(lastMonth.d)} statements not in yet` : ""}`)
  ].join("");

  // --- recurring monthly expenses (6-month average from bank statements, tagged fixed / variable) ---
  const cbWin = rows.filter(r => r.cost_breakdown && Object.keys(r.cost_breakdown).length).slice(0, 6); // newest first
  const lines = {};
  cbWin.forEach((r, i) => Object.entries(r.cost_breakdown).forEach(([s, subs]) => Object.entries(subs).forEach(([k, v]) => {
    const key = s + "||" + k;
    (lines[key] ||= { s, k, vals: Array(cbWin.length).fill(0) }).vals[i] += num(v) || 0;
  })));
  // Recurring = paid in at least 3 of the 6 months, or in both of the latest 2 (new hires).
  const recurring = Object.values(lines).map(l => {
    const paid = l.vals.filter(v => v > 0).length;
    const lastIdx = l.vals.findIndex(v => v > 0);
    return { ...l, paid, avg: l.vals.reduce((a, b) => a + b, 0) / cbWin.length, tag: nxTag(l.s, l.k),
      stopped: l.vals[0] === 0 && l.vals[1] === 0, lastPaid: lastIdx >= 0 ? cbWin[lastIdx].d : null };
  }).filter(l => l.paid >= 3 || (l.vals[0] > 0 && l.vals[1] > 0));
  const winLabel = cbWin.length ? `${mOnly(cbWin[cbWin.length - 1].d)}–${mShort(cbWin[0].d)}` : "";
  const groupRows = (sections, onlyActive) => sections.map(s => {
    const ls = recurring.filter(l => l.s === s && l.stopped !== onlyActive).sort((a, b) => b.avg - a.avg);
    if (!ls.length) return "";
    return `<tr><th class="nx-day">${esc(s.replace(" (accountant / legal)", ""))}</th><td><ul class="nx-items">${ls.map(l => `
      <li><span class="nx-item">${esc(l.k === s ? s : l.k)}${l.stopped && l.lastPaid ? ` <span class="muted">· last paid ${esc(mOnly(l.lastPaid))}</span>` : ""}</span>
      <span class="nx-tag nx-${l.tag}">${l.tag}</span><span class="num-r">${fmtK(l.avg)}</span></li>`).join("")}</ul></td></tr>`;
  }).join("");
  const opexSections = NX_SECTION_ORDER.concat(Array.from(new Set(recurring.map(l => l.s))).filter(s => !NX_SECTION_ORDER.includes(s) && !NX_NOT_OPEX.includes(s)));
  const activeOpex = recurring.filter(l => !l.stopped && !NX_NOT_OPEX.includes(l.s));
  const totFixed = sum(activeOpex.filter(l => l.tag === "fixed"), l => l.avg), totVar = sum(activeOpex.filter(l => l.tag === "variable"), l => l.avg);
  const stoppedRows = groupRows(opexSections.concat(NX_NOT_OPEX), false);
  const recurringPanel = cbWin.length ? `
    <div class="nx-panel">
      <h3>Recurring monthly expenses</h3>
      <div class="nx-cap">6-month average per line, ${esc(winLabel)} bank statements. Recurring = paid in 3+ of the 6 months, or in each of the last two.</div>
      <div class="nx-split">
        <div><span class="nx-tag nx-fixed">fixed</span> ${fmtK(totFixed)}<span class="muted">/mo</span></div>
        <div><span class="nx-tag nx-variable">variable</span> ${fmtK(totVar)}<span class="muted">/mo</span></div>
        <div><b>${fmtK(totFixed + totVar)}</b><span class="muted">/mo recurring opex</span></div>
      </div>
      <table class="nx-plan">${groupRows(opexSections, true)}</table>
      <div class="nx-subhead">Also recurring, not operating costs</div>
      <table class="nx-plan">${groupRows(NX_NOT_OPEX, true)}</table>
      ${stoppedRows ? `<div class="nx-subhead">Stopped — nothing paid in the last 2 months</div><table class="nx-plan nx-stopped">${stoppedRows}</table>` : ""}
      <p class="nx-foot">Fixed = same every month whatever we sell (rent, salaries by cheque, utilities, software, mortgages, revolving loan). Variable = moves with sales or usage (Fitaye base + commission, consultants, contractors, card, bank fees, shipping, draws). Rent, salary and utility cheques have no payee on the statement — recurring amounts are counted as probable. Rent cheques often cover two months, hence the average; the sublet income that brings our share to ~$3k isn't netted here.</p>
    </div>` : "";

  // --- cash health (in place of training health) ---
  const cfRows = rows.filter(r => num(r.receipts_usd) !== null || num(r.cogs_paid_usd) !== null).slice(0, 6);
  const metric = (label, val, sub, c) => `<div class="nx-metric"><div class="nx-mlabel">${label}</div><div class="nx-mval ${c || ""}">${val}</div><div class="nx-msub">${sub}</div></div>`;
  const healthPanel = `
    <div class="nx-panel">
      <h3>Cash health</h3>
      <div class="nx-cap">Live from the Cash tab, plus monthly cash flow from bank statements (cash basis, own-account transfers and FX excluded).</div>
      <div class="nx-metrics">
        ${metric("After obligations", fmtK(afterObligations), "cash + owed to us − we owe", cls(afterObligations))}
        ${metric("Runway", runway === null ? "—" : runway.toFixed(1) + " mo", "cash ÷ (avg opex + draws)", runway !== null && runway < 3 ? "short" : "")}
        ${metric("Break-even", fmtK(burnBase + (avgDraws || 0)), `GP / month to cover opex + draws ≈ ${fmtK(breakEvenRev)} revenue`)}
        ${metric("Owed to us", fmtK(owedToUs), `we owe ${fmtK(weOwe)} · held ${fmtK(held)}`)}
      </div>
      ${cfRows.length ? `<div class="table-scroll"><table class="nx-table">
        <thead><tr><th>Month</th><th class="num-r">From clients</th><th class="num-r">To factories</th><th class="num-r">Opex</th><th class="num-r">Draws</th><th class="num-r">Loans</th><th class="num-r">Net cash</th></tr></thead>
        <tbody>${cfRows.map(r => {
          const net = (num(r.receipts_usd) || 0) - (num(r.cogs_paid_usd) || 0) - (num(r.opex_usd) || 0) - (num(r.director_draws_usd) || 0) - (num(r.loan_repayments_usd) || 0);
          return `<tr><td>${esc(mShort(r.d))}</td><td class="num-r">${money(r.receipts_usd)}</td><td class="num-r">${money(r.cogs_paid_usd)}</td><td class="num-r">${money(r.opex_usd)}</td><td class="num-r">${money(r.director_draws_usd)}</td><td class="num-r">${money(r.loan_repayments_usd)}</td><td class="num-r"><b class="${cls(net)}">${fmtK(net)}</b></td></tr>`;
        }).join("")}</tbody></table></div>` : ""}
      <p class="nx-foot">Memo: deferred payments ${fmtK(deferredOut)} (not counted above). Unidentified cheques (no payee, not a recurring amount) aren't in opex until named${(() => { const u = sum(cfRows, r => r.unidentified_cheques_usd); return u ? ` — ${fmtK(u)} over these months` : ""; })()}.</p>
    </div>`;

  // --- months (in place of sessions): click one to see everything logged that month ---
  const sec = r => r.cost_breakdown || {};
  const secTotal = (r, s) => Object.values(sec(r)[s] || {}).reduce((t, v) => t + (num(v) || 0), 0);
  const monthDetail = r => {
    const kv = (k, v) => `<tr><td>${k}</td><td class="num-r">${v}</td></tr>`;
    const costs = Object.keys(sec(r)).length ? NX_SECTION_ORDER.concat(NX_NOT_OPEX, Object.keys(sec(r)).filter(s => !NX_SECTION_ORDER.includes(s) && !NX_NOT_OPEX.includes(s)))
      .filter(s => sec(r)[s]).map(s => `<tr class="nx-dsec"><td>${esc(s)}${NX_NOT_OPEX.includes(s) ? ' <span class="muted">· not opex</span>' : ""}</td><td class="num-r">${fmtK(secTotal(r, s))}</td></tr>` +
        (Object.keys(sec(r)[s]).length > 1 || Object.keys(sec(r)[s])[0] !== s ? Object.entries(sec(r)[s]).filter(([, v]) => num(v)).sort((a, b) => b[1] - a[1]).map(([k, v]) => `<tr class="nx-dsub"><td>${esc(k)}</td><td class="num-r">${fmtK(v)}</td></tr>`).join("") : "")).join("") : "";
    return `<div class="nx-detail"><table class="nx-mini">
      ${kv("Orders", r.orders_count ?? "—")}
      ${kv("Revenue", money(r.revenue_usd) + (num(r.passthrough_revenue_usd) ? ` <span class="muted">incl. ${fmtK(r.passthrough_revenue_usd)} pass-through</span>` : ""))}
      ${kv("Gross profit (after commission)", money(r.gp) + (r.gm !== null ? ` <span class="muted">${fmtPct(r.gm)}</span>` : ""))}
      ${kv("Gross profit before commission", money(r.gpBase))}
      ${kv("Opex", money(r.opex) + est(r))}
      ${kv("<b>Net profit</b>", `<b class="${cls(r.net)}">${money(r.net)}</b>`)}
      ${r.draws !== null ? kv("Director draws", fmtK(r.draws) + est(r)) : ""}
    </table>${costs ? `<div class="nx-subhead">Costs paid (bank statements)</div><table class="nx-mini nx-dcosts">${costs}</table>` : ""}${r.notes ? `<p class="nx-foot">${esc(r.notes)}</p>` : ""}</div>`;
  };
  const monthsPanel = `
    <div class="nx-panel">
      <h3>Months</h3>
      <div class="nx-cap">Click a month to see everything logged in it.</div>
      ${rows.map(r => `<details class="nx-month"><summary><span>${esc(mShort(r.d))}${r.partial ? ' <span class="muted">· to date</span>' : ""}${r.inFy ? "" : ' <span class="muted">· prev FY</span>'}</span>
        <span class="nx-msum">Revenue ${money(r.revenue_usd)} · Net <b class="${cls(r.net)}">${money(r.net)}</b>${est(r)}</span></summary>${monthDetail(r)}</details>`).join("")}
    </div>`;

  // --- right column: rolling 6 months ---
  const sideTable = (title, cap, head, body) => `<div class="nx-panel"><h3>${title}</h3><div class="nx-cap">${cap}</div><table class="nx-table nx-side"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
  const right = [
    sideTable("Monthly net profit", "Gross profit before commission − opex · last 6 months.",
      `<th>Month</th><th class="num-r">Opex</th><th class="num-r">Net profit</th>`,
      last6.map(r => `<tr><td>${esc(mShort(r.d))}</td><td class="num-r ${r.opexIsEst ? "muted" : ""}">${money(r.opex)}${est(r)}</td><td class="num-r"><b class="${cls(r.net)}">${money(r.net)}</b></td></tr>`).join("") +
      `<tr class="nx-tot"><td>6-mo avg</td><td class="num-r">${fmtK(avgOf(last6, r => r.opex))}</td><td class="num-r"><b class="${cls(avgOf(last6, r => r.net))}">${fmtK(avgOf(last6, r => r.net))}</b></td></tr>`),
    sideTable("Monthly gross profit", "Revenue − (COGS + commission + shipping) · last 6 months.",
      `<th>Month</th><th class="num-r">Revenue</th><th class="num-r">Gross profit</th><th class="num-r">GM</th>`,
      last6.map(r => `<tr><td>${esc(mShort(r.d))}</td><td class="num-r">${money(r.revenue_usd)}</td><td class="num-r"><b>${money(r.gp)}</b></td><td class="num-r muted">${fmtPct(r.gm)}</td></tr>`).join("") +
      `<tr class="nx-tot"><td>6-mo avg</td><td class="num-r">${fmtK(avgOf(last6, r => r.revenue_usd))}</td><td class="num-r"><b>${fmtK(avgOf(last6, r => r.gp))}</b></td><td></td></tr>`),
    sideTable("Monthly operating expenses", "Incl. all consultation services, excl. director draws · last 6 months.",
      `<th>Month</th><th class="num-r">Opex</th><th class="num-r">Consultation</th>`,
      last6.map(r => `<tr><td>${esc(mShort(r.d))}</td><td class="num-r ${r.opexIsEst ? "muted" : ""}">${money(r.opex)}${est(r)}</td><td class="num-r muted">${r.consult === null ? "—" : fmtK(r.consult)}</td></tr>`).join("") +
      `<tr class="nx-tot"><td>6-mo avg</td><td class="num-r">${fmtK(avgOf(last6, r => r.opex))}</td><td class="num-r">${fmtK(avgOf(last6, r => r.consult))}</td></tr>`)
  ];
  const cs = numbersSnaps.clients && numbersSnaps.clients.data;
  if (cs) {
    const up = cs.unpaid || [];
    right.push(sideTable(`Unpaid invoices · ${fmtK(cs.unpaid_total)}`, `From the lead sheet, snapshot ${esc(numbersSnaps.clients.as_of)}. Age = days since the deal opened.`,
      `<th>Client</th><th class="num-r">Amount</th><th class="num-r">Age</th>`,
      up.map(u => `<tr><td>${esc(u.client)}${u.si ? ` <span class="muted">${esc(u.si)}</span>` : ""}</td><td class="num-r">${fmtK(u.revenue)}</td><td class="num-r ${u.age_days > 60 ? "num-warn" : "muted"}">${u.age_days ?? "?"}d</td></tr>`).join("")));
    const conc = cs.concentration || [];
    right.push(sideTable("Client concentration", `Share of FY gross profit, ${esc(cs.fy_from.slice(0, 7))} → ${esc(cs.fy_to.slice(0, 7))}. Over 25% from one client = risk.`,
      `<th>Client</th><th class="num-r">GP</th><th class="num-r">Share</th>`,
      conc.map(c => `<tr><td>${esc(c.client)}</td><td class="num-r">${fmtK(c.gp)}</td><td class="num-r ${c.share >= 0.25 ? "num-warn" : "muted"}">${fmtPct(c.share)}</td></tr>`).join("") +
      `<tr class="nx-tot"><td>${cs.clients_total - conc.length} others</td><td class="num-r">${fmtK(cs.others_gp)}</td><td class="num-r">${fmtPct(cs.others_gp / cs.fy_gp_all_closed)}</td></tr>`));
  }

  document.getElementById("numbers-body").innerHTML = `
    <div class="nx-head">
      <div><h2>Sophie Numbers</h2><div class="nx-gen">${lastUpdated ? `Figures updated ${esc(new Date(lastUpdated).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }))}` : ""}</div></div>
      <div class="nx-count"><div class="nx-ckick">${esc(fyLabel)} · ends ${esc(fyEnd.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }))}</div><div class="nx-cbig">${daysLeft} days</div><div class="nx-gen">left in the fiscal year</div></div>
    </div>
    <div class="nx-grid">
      <div class="nx-main">
        <div class="nx-kicker">This fiscal year · ${esc(fyLabel)}</div>
        <div class="nx-cards4">${topCards}</div>
        <div class="nx-cards2">${wideCards}</div>
        ${recurringPanel}
        ${healthPanel}
        ${monthsPanel}
      </div>
      <div class="nx-side-col">${right.join("")}</div>
    </div>`;
}

initOutlineEditing();
initAuth();
