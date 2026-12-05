'use strict';
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const { URL } = require('node:url');
const L = require('./lib/logic');
const D = require('./lib/db');
const clock = require('./lib/clock');

const PORT = Number(process.env.PORT || 4106);
const DEV = process.env.NODE_ENV !== 'production';
const DB_FILE = process.env.DB_FILE || path.join(__dirname, 'data', 'nps.db');
fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
const db = D.open(DB_FILE);
clock.init(db);
if (!db.prepare('SELECT 1 FROM settings').get()) D.seed(db, clock.now());

const routes = [];
const extra = []; // later phases register more routes through module.exports.route
function route(method, pattern, handler, opts = {}) { routes.push({ method, pattern, handler, opts }); }

// ---------- helpers ----------
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const settings = () => db.prepare('SELECT * FROM settings WHERE id=1').get();
const people = () => db.prepare('SELECT * FROM person ORDER BY role, name').all();
const personById = (id) => db.prepare('SELECT * FROM person WHERE id=?').get(id);
const tagsAll = () => db.prepare('SELECT * FROM tag ORDER BY name').all();
function event(actor, type, data) {
  db.prepare('INSERT INTO event (id,at,actor,type,data) VALUES (?,?,?,?,?)').run(D.id('ev'), clock.now().toISOString(), actor || 'system', type, JSON.stringify(data || {}));
}
function tz() { return settings().time_zone; }
function today() { return L.localDate(clock.now(), tz()); }
function thisMonth() { return L.monthKeyOf(clock.now(), tz()); }
function fmtDateTime(iso) {
  if (!iso) return '';
  const p = L.partsIn(new Date(iso), tz());
  return `${L.shortDate(L.localDate(new Date(iso), tz()))}, ${String(p.hh).padStart(2, '0')}:${String(p.mm).padStart(2, '0')}`;
}

function allResponses() {
  const tagNames = Object.fromEntries(tagsAll().map((t) => [t.id, t.name]));
  const pmap = Object.fromEntries(people().map((p) => [p.id, p]));
  const rows = db.prepare(`SELECT r.*, c.name AS contact_name, c.email AS contact_email, c.company AS company, s.sent_on AS sent_on,
      f.status AS follow_up_status, f.id AS follow_up_id
    FROM response r JOIN contact c ON c.id=r.contact_id JOIN survey_send s ON s.id=r.send_id LEFT JOIN follow_up f ON f.response_id=r.id
    ORDER BY r.first_clicked_at DESC`).all();
  const zone = tz();
  for (const r of rows) {
    r.month = L.monthKeyOf(new Date(r.first_clicked_at), zone);
    r.tagIds = JSON.parse(r.tags || '[]');
    r.tagNames = r.tagIds.map((t) => tagNames[t]).filter(Boolean);
    r.owner_name = pmap[r.account_owner_id] ? pmap[r.account_owner_id].name : '';
  }
  return rows;
}
function sendsByMonth() {
  const zone = tz(); const m = {};
  for (const s of db.prepare("SELECT sent_on FROM survey_send WHERE status IN ('sent','held')").all()) {
    const k = L.monthKeyOf(new Date(s.sent_on), zone); m[k] = (m[k] || 0) + 1;
  }
  return m;
}
// Response rate for a month = responses to surveys sent that month / surveys sent that month.
function monthStats(key, responses, sends) {
  const zone = tz();
  const inMonth = responses.filter((r) => r.month === key);
  const answeredFromMonthSends = responses.filter((r) => L.monthKeyOf(new Date(r.sent_on), zone) === key).length;
  const sent = sends[key] || 0;
  return { key, ...L.nps(inMonth), sent, answered: answeredFromMonthSends, rate: sent ? Math.round(answeredFromMonthSends / sent * 100) : null };
}
function statLine(s) {
  if (!s.count) return `No responses${s.sent ? ` · ${s.sent} surveys sent` : ''}`;
  return `NPS ${s.nps} from ${s.count} responses (${s.promoters} promoters, ${s.passives} passives, ${s.detractors} detractors)` +
    (s.rate != null ? ` · response rate ${s.rate}% (${s.answered} of ${s.sent} surveys)` : '');
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = []; req.on('data', (c) => chunks.push(c)); req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const ct = req.headers['content-type'] || '';
      if (ct.includes('application/json')) { try { resolve(JSON.parse(raw || '{}')); } catch { resolve({}); } return; }
      const o = {}; for (const [k, v] of new URLSearchParams(raw)) { if (k in o) o[k] = [].concat(o[k], v); else o[k] = v; }
      resolve(o);
    });
  });
}
function cookies(req) { const o = {}; for (const part of (req.headers.cookie || '').split(';')) { const [k, ...v] = part.trim().split('='); if (k) o[k] = decodeURIComponent(v.join('=')); } return o; }

function layout(ctx, title, body) {
  const me = ctx.me; const s = settings();
  const nav = me ? [
    ['/', 'Dashboard'], ['/responses', 'Responses'], ['/follow-ups', 'Follow-ups', 'followups'], ['/contacts', 'Contacts'], ['/reports', 'Reports', 'reports'],
    ...(me.role === 'admin' ? [['/send', 'Send', 'send'], ['/settings', 'Settings'], ['/tags', 'Tags', 'tags'], ['/people', 'People'], ['/outbox', 'Outbox', 'outbox']] : []),
  ].filter((n) => !n[2] || FEATURES[n[2]]) : [];
  const dev = DEV ? `<div class="devbar" data-testid="devbar"><strong>Development</strong>
    <form method="post" action="/dev/switch" class="inline"><label>Sign in as <select name="person_id" onchange="this.form.submit()" data-testid="switcher">
      <option value="">—</option>${people().map((p) => `<option value="${p.id}" ${me && me.id === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label></form>
    <form method="post" action="/dev/clock" class="inline"><label>Move the clock forward <input name="hours" type="number" step="0.25" min="0" value="1" style="width:5em" data-testid="clock-hours"> hours</label> <button data-testid="clock-forward">Move</button></form>
    <span data-testid="clock-now">Now: ${esc(fmtDateTime(clock.now().toISOString()))} (${esc(tz())})</span>
    <form method="post" action="/dev/reset" class="inline"><button data-testid="reset">Reset to seed data</button></form></div>` : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)} · NPS</title>
<style>
*{box-sizing:border-box}body{font:15px/1.45 system-ui,-apple-system,Segoe UI,sans-serif;margin:0;color:#1d2433;background:#f6f7f9}
header{background:#fff;border-bottom:1px solid #e2e5ea;padding:10px 24px;display:flex;flex-wrap:wrap;gap:16px;align-items:center}
header .brand{font-weight:700}header nav a{margin-right:14px;color:#2a4fd6;text-decoration:none}header nav a.on{font-weight:700;color:#1d2433}
main{padding:20px 24px;max-width:1240px}h1{font-size:24px;margin:0 0 14px}h2{font-size:18px;margin:22px 0 8px}
table{border-collapse:collapse;width:100%;background:#fff}th,td{border-bottom:1px solid #e8eaee;padding:7px 9px;text-align:left;vertical-align:top}th{font-size:13px;color:#5b6474;background:#fafbfc}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:14px}.card{background:#fff;border:1px solid #e2e5ea;border-radius:8px;padding:14px 16px}
.big{font-size:34px;font-weight:700}.muted{color:#6a7282}.devbar{background:#fff7d6;border-bottom:1px solid #eedc8a;padding:6px 24px;font-size:13px;display:flex;flex-wrap:wrap;gap:14px;align-items:center}
.inline{display:inline}button,.btn{background:#2a4fd6;color:#fff;border:0;border-radius:6px;padding:6px 12px;font:inherit;cursor:pointer;text-decoration:none;display:inline-block}
button.secondary{background:#e8ecf7;color:#1d2433}input,select,textarea{font:inherit;padding:5px 7px;border:1px solid #c9ced8;border-radius:5px}
.pill{display:inline-block;padding:1px 8px;border-radius:10px;font-size:12px;background:#eef0f4}.promoter{background:#dff3e4}.passive{background:#fff1cc}.detractor{background:#fde0e0}
.filters{display:flex;flex-wrap:wrap;gap:10px;align-items:end;margin-bottom:12px}.filters label{display:flex;flex-direction:column;font-size:12px;color:#5b6474}
.flash{background:#e6f4ea;border:1px solid #b7dfc2;padding:8px 12px;border-radius:6px;margin-bottom:12px}.error{background:#fde8e8;border:1px solid #f2b8b8;padding:8px 12px;border-radius:6px;margin-bottom:12px}
.bar{display:flex;height:16px;border-radius:4px;overflow:hidden}.bar span{display:block}
@media (max-width:700px){main{padding:14px}header{padding:10px 14px}table{font-size:13px}.hide-sm{display:none}}
</style></head><body>${dev}
<header><span class="brand">${esc(s.company_name)} · NPS</span><nav>${nav.map(([h, t]) => `<a href="${h}" class="${ctx.path === h ? 'on' : ''}">${t}</a>`).join('')}</nav>
<span style="margin-left:auto">${me ? `${esc(me.name)} (${me.role}) · <form class="inline" method="post" action="/signout"><button class="secondary">Sign out</button></form>` : ''}</span></header>
<main>${ctx.flash ? `<div class="flash" data-testid="flash">${esc(ctx.flash)}</div>` : ''}${body}</main></body></html>`;
}
const FEATURES = { followups: false, reports: false, send: false, tags: false, outbox: false };

function send(res, status, html, headers = {}) { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', ...headers }); res.end(html); }
function json(res, status, obj) { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); }
function redirect(res, to, flash) { res.writeHead(303, { location: to, ...(flash ? { 'set-cookie': `flash=${encodeURIComponent(flash)}; Path=/; SameSite=Lax` } : {}) }); res.end(); }
function forbidden(ctx, res, msg) {
  if (ctx.wantsJson) return json(res, 403, { error: msg || 'Not allowed' });
  return send(res, 403, layout(ctx, 'Not allowed', `<h1>Not allowed</h1><p data-testid="forbidden">${esc(msg || 'You do not have permission to do that.')}</p>`));
}
function notFound(ctx, res) { return send(res, 404, layout(ctx, 'Not found', '<h1>Not found</h1>')); }

// ---------- dev controls ----------
route('POST', '/dev/switch', async (ctx, res) => {
  if (!DEV) return notFound(ctx, res);
  const p = personById(ctx.body.person_id);
  if (!p) return redirect(res, '/signin');
  res.writeHead(303, { location: ctx.body.next || '/', 'set-cookie': `uid=${p.id}; Path=/; HttpOnly; SameSite=Lax` }); res.end();
}, { public: true });
route('POST', '/dev/clock', async (ctx, res) => {
  if (!DEV) return notFound(ctx, res);
  const hours = Number(ctx.body.hours || 0) + Number(ctx.body.days || 0) * 24;
  if (!(hours > 0)) return redirect(res, ctx.referer || '/', 'The clock only moves forward.');
  const cur = db.prepare("SELECT value FROM dev_state WHERE key='clock_offset_ms'").get();
  const next = (cur ? Number(cur.value) : 0) + hours * 3600000;
  db.prepare("INSERT INTO dev_state(key,value) VALUES ('clock_offset_ms',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(String(next));
  event(ctx.me ? ctx.me.id : 'dev', 'dev.clock_moved', { hours });
  if (ctx.wantsJson) return json(res, 200, { now: clock.now().toISOString() });
  return redirect(res, ctx.referer || '/', `Clock moved forward ${hours} hours. Now ${fmtDateTime(clock.now().toISOString())}.`);
}, { public: true });
route('POST', '/dev/reset', async (ctx, res) => {
  if (!DEV) return notFound(ctx, res);
  db.prepare("DELETE FROM dev_state WHERE key='clock_offset_ms'").run();
  D.seed(db, clock.now());
  if (ctx.wantsJson) return json(res, 200, { ok: true });
  return redirect(res, '/', 'Seed data loaded.');
}, { public: true });

// ---------- sign-in ----------
route('GET', '/signin', async (ctx, res) => {
  send(res, 200, layout(ctx, 'Sign in', `<h1>Sign in</h1>
  ${ctx.query.denied ? `<div class="error" data-testid="denied">Ask the customer experience lead to add you.</div>` : ''}
  <p class="muted">Sign in with your ${esc(settings().company_domain)} Google account.${DEV ? ' In development, enter the email the sign-in provider would return, or use the switcher above.' : ''}</p>
  ${DEV ? `<form method="post" action="/signin"><input name="email" type="email" placeholder="you@${esc(settings().company_domain)}" required> <button>Sign in</button></form>` : ''}`));
}, { public: true });
route('POST', '/signin', async (ctx, res) => {
  if (!DEV) return notFound(ctx, res);
  const email = String(ctx.body.email || '').trim().toLowerCase();
  const p = db.prepare('SELECT * FROM person WHERE email=? AND active=1').get(email);
  if (!p || !email.endsWith('@' + settings().company_domain)) return redirect(res, '/signin?denied=1');
  res.writeHead(303, { location: '/', 'set-cookie': `uid=${p.id}; Path=/; HttpOnly; SameSite=Lax` }); res.end();
}, { public: true });
route('POST', '/signout', async (ctx, res) => { res.writeHead(303, { location: '/signin', 'set-cookie': 'uid=; Path=/; Max-Age=0' }); res.end(); }, { public: true });

// ---------- dashboard ----------
route('GET', '/', async (ctx, res) => {
  const responses = allResponses(); const sends = sendsByMonth();
  const cur = thisMonth(), prev = L.shiftMonth(cur, -1);
  const a = monthStats(cur, responses, sends), b = monthStats(prev, responses, sends);
  const trend = [...Array(6)].map((_, i) => monthStats(L.shiftMonth(cur, i - 5), responses, sends));
  const split = (s) => s.count ? `<div class="bar" title="split"><span class="promoter" style="width:${s.promoters / s.count * 100}%"></span><span class="passive" style="width:${s.passives / s.count * 100}%"></span><span class="detractor" style="width:${s.detractors / s.count * 100}%"></span></div>
    <p class="muted">${s.promoters} promoters · ${s.passives} passives · ${s.detractors} detractors</p>` : '';
  const open = db.prepare(`SELECT f.*, c.name AS contact_name, c.company, r.score, p.name AS owner_name FROM follow_up f JOIN response r ON r.id=f.response_id JOIN contact c ON c.id=r.contact_id JOIN person p ON p.id=f.owner_id WHERE f.status IN ('open','contacted') ORDER BY f.due_on`).all();
  const t = today();
  send(res, 200, layout(ctx, 'Dashboard', `<h1>Dashboard</h1>
  <div class="cards">
   <div class="card" data-testid="nps-this-month"><div class="muted">This month · ${L.monthLabel(cur)}</div><div class="big">${a.count ? a.nps : '—'}</div><div>${esc(statLine(a))}</div>${split(a)}</div>
   <div class="card" data-testid="nps-last-month"><div class="muted">Last month · ${L.monthLabel(prev)}</div><div class="big">${b.count ? b.nps : '—'}</div><div>${esc(statLine(b))}</div>${split(b)}</div>
   <div class="card" data-testid="open-followups"><div class="muted">Open follow-ups</div><div class="big">${open.length}</div><div>${open.filter((f) => f.due_on < t).length} overdue</div></div>
  </div>
  <h2>6-month trend</h2>
  <table data-testid="trend"><tr><th>Month</th><th>NPS</th><th>Responses</th><th>Surveys sent</th><th>Response rate</th></tr>
  ${trend.map((s) => `<tr data-testid="trend-${s.key}"><td>${L.monthLabel(s.key)}</td><td>${s.count ? s.nps : 'No responses'}</td><td>${s.count}</td><td>${s.sent}</td><td>${s.rate != null ? s.rate + '%' : '—'}</td></tr>`).join('')}</table>
  <h2>Open follow-ups</h2>
  <table><tr><th>Customer</th><th>Score</th><th>Owner</th><th>Due</th></tr>${open.map((f) => `<tr><td>${esc(f.contact_name)} (${esc(f.company)})</td><td>${f.score}</td><td>${esc(f.owner_name)}</td><td>${L.shortDate(f.due_on)}${f.due_on < t ? ' <span class="pill detractor">overdue</span>' : ''}</td></tr>`).join('') || '<tr><td colspan="4">None</td></tr>'}</table>`));
});

// ---------- responses ----------
function filterResponses(q) {
  let rows = allResponses();
  if (q.category) rows = rows.filter((r) => r.category === q.category);
  if (q.month) rows = rows.filter((r) => r.month === q.month);
  if (q.plan) rows = rows.filter((r) => r.plan === q.plan);
  if (q.owner) rows = rows.filter((r) => r.account_owner_id === q.owner);
  if (q.tag) rows = rows.filter((r) => r.tagIds.includes(q.tag));
  return rows;
}
function monthOptions() {
  const zone = tz(); const keys = new Set([thisMonth()]);
  for (const r of db.prepare('SELECT first_clicked_at FROM response').all()) keys.add(L.monthKeyOf(new Date(r.first_clicked_at), zone));
  return [...keys].sort().reverse();
}
function plans() { return db.prepare('SELECT DISTINCT plan FROM (SELECT plan FROM contact UNION SELECT plan FROM response) WHERE plan IS NOT NULL ORDER BY plan').all().map((r) => r.plan); }
const sel = (name, label, opts, cur) => `<label>${label}<select name="${name}" data-testid="filter-${name}"><option value="">All</option>${opts.map(([v, t]) => `<option value="${esc(v)}" ${cur === v ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>`;
route('GET', '/responses', async (ctx, res) => {
  const q = ctx.query; const rows = filterResponses(q); const s = L.nps(rows);
  const canTag = ctx.me && FEATURES.tags;
  const tags = tagsAll();
  send(res, 200, layout(ctx, 'Responses', `<h1>Responses</h1>
  <form class="filters" method="get">${sel('category', 'Category', [['promoter', 'Promoters'], ['passive', 'Passives'], ['detractor', 'Detractors']], q.category)}
   ${sel('month', 'Month', monthOptions().map((k) => [k, L.monthLabel(k)]), q.month)}${sel('plan', 'Plan', plans().map((p) => [p, p]), q.plan)}
   ${sel('owner', 'Account owner', people().map((p) => [p.id, p.name]), q.owner)}${sel('tag', 'Tag', tags.map((t) => [t.id, t.name]), q.tag)}
   <button data-testid="apply-filters">Filter</button> ${q.month ? `<a class="btn secondary" href="/export.csv?${new URLSearchParams(q)}" data-testid="export-link" style="${FEATURES.reports ? '' : 'display:none'}">Export CSV</a>` : ''}</form>
  <div class="card" data-testid="filtered-nps"><strong>${s.count ? `NPS ${s.nps}` : 'No responses'}</strong>${s.count ? ` · ${s.count} responses (${s.promoters} promoters, ${s.passives} passives, ${s.detractors} detractors)` : ''}</div>
  ${FEATURES.tags ? themeCounts(rows) : ''}
  <h2>${rows.length} responses, newest first</h2>
  <table><tr><th>Date</th><th>Score</th><th>Customer</th><th class="hide-sm">Plan</th><th class="hide-sm">Owner</th><th>Comment</th><th>Follow-up</th><th>Tags</th></tr>
  ${rows.map((r) => `<tr data-testid="response-row" data-contact="${esc(r.contact_email)}" data-id="${r.id}"><td>${esc(fmtDateTime(r.first_clicked_at))}</td><td><span class="pill ${r.category}" data-testid="score">${r.score}</span> <span data-testid="category">${r.category}</span></td>
   <td><a href="/contacts/${r.contact_id}">${esc(r.contact_name)}</a><div class="muted">${esc(r.company)}</div></td><td class="hide-sm">${esc(r.plan)}</td><td class="hide-sm">${esc(r.owner_name)}</td>
   <td data-testid="comment">${esc(r.comment || '')}</td><td data-testid="fu-status">${r.follow_up_status ? (FEATURES.followups ? `<a href="/follow-ups/${r.follow_up_id}">${esc(r.follow_up_status.replace('_', ' '))}</a>` : esc(r.follow_up_status.replace('_', ' '))) : ''} ${FEATURES.followups ? lastNote(r.follow_up_id) : ''}</td>
   <td data-testid="tags">${r.tagNames.map((t) => `<span class="pill">${esc(t)}</span>`).join(' ')}${canTag ? tagForm(r, tags) : ''}</td></tr>`).join('')}</table>`));
});
// placeholders filled in by later phases
let themeCounts = () => ''; let tagForm = () => ''; let lastNote = () => '';

// ---------- contacts ----------
route('GET', '/contacts', async (ctx, res) => {
  const q = String(ctx.query.q || '').trim().toLowerCase();
  let rows = db.prepare('SELECT c.*, p.name AS owner_name FROM contact c LEFT JOIN person p ON p.id=c.account_owner_id ORDER BY c.name').all();
  if (q) rows = rows.filter((c) => (c.email + ' ' + c.name + ' ' + (c.company || '')).toLowerCase().includes(q));
  send(res, 200, layout(ctx, 'Contacts', `<h1>Contacts</h1>
  <form class="filters" method="get"><label>Search<input name="q" value="${esc(ctx.query.q || '')}" data-testid="contact-search"></label><button>Search</button>
  ${ctx.me.role === 'admin' ? '<a class="btn" href="/contacts/import" data-testid="import-link">Import contacts</a>' : ''}</form>
  <p class="muted">${rows.length} contacts</p>
  <table><tr><th>Name</th><th>Email</th><th>Company</th><th>Plan</th><th>Owner</th><th>Last surveyed</th><th>Status</th></tr>
  ${rows.map((c) => `<tr data-testid="contact-row" data-email="${esc(c.email)}"><td><a href="/contacts/${c.id}">${esc(c.name)}</a></td><td>${esc(c.email)}</td><td>${esc(c.company)}</td><td>${esc(c.plan)}</td><td>${esc(c.owner_name || '')}</td><td>${c.last_surveyed_at ? L.localDate(new Date(c.last_surveyed_at), tz()) : 'Never'}</td><td data-testid="contact-status">${c.unsubscribed_at ? 'Unsubscribed' : 'Active'}</td></tr>`).join('')}</table>`));
});
route('GET', '/contacts/import', async (ctx, res) => {
  if (ctx.me.role !== 'admin') return forbidden(ctx, res, 'Only an admin can import contacts.');
  send(res, 200, layout(ctx, 'Import contacts', importForm('')));
});
function importForm(csv) {
  return `<h1>Import contacts</h1><p class="muted">CSV columns: ${L.IMPORT_COLUMNS.join(', ')}. Contacts are matched by email: new ones are added, existing ones updated, nobody is deleted.</p>
  <form method="post" action="/contacts/import"><p><input type="file" accept=".csv,text/csv" onchange="const f=this.files[0];if(f)f.text().then(t=>document.getElementById('csv').value=t)"></p>
  <textarea id="csv" name="csv" rows="8" cols="90" data-testid="import-csv">${esc(csv)}</textarea><p><button name="action" value="preview" data-testid="import-check">Check import</button></p></form>`;
}
function previewFor(csv) {
  const existing = new Map(db.prepare('SELECT c.*, p.email AS ownerEmail FROM contact c LEFT JOIN person p ON p.id=c.account_owner_id').all().map((c) => [c.email, c]));
  const ppl = new Map(people().map((p) => [p.email, p]));
  return L.importPreview(csv, existing, ppl);
}
route('POST', '/contacts/import', async (ctx, res) => {
  if (ctx.me.role !== 'admin') return forbidden(ctx, res, 'Only an admin can import contacts.');
  const csv = String(ctx.body.csv || '');
  const pv = previewFor(csv);
  if (ctx.body.action === 'apply') {
    const nowIso = clock.now().toISOString();
    const ins = db.prepare('INSERT INTO contact (id,email,name,company,plan,account_owner_id,created_at) VALUES (?,?,?,?,?,?,?)');
    const upd = db.prepare('UPDATE contact SET name=?, company=?, plan=?, account_owner_id=? WHERE id=?');
    for (const r of pv.new) { const cid = D.id('c'); ins.run(cid, r.email, r.name, r.company, r.plan, r.account_owner_id, nowIso); }
    for (const r of pv.updated) upd.run(r.name, r.company, r.plan, r.account_owner_id, r.id);
    event(ctx.me.id, 'contacts.imported', { new: pv.new.length, updated: pv.updated.length, unchanged: pv.unchanged.length, errors: pv.errors.length });
    if (ctx.wantsJson) return json(res, 200, { new: pv.new.length, updated: pv.updated.length, unchanged: pv.unchanged.length, errors: pv.errors.length });
    return redirect(res, '/contacts', `Imported: ${pv.new.length} new, ${pv.updated.length} updated, ${pv.unchanged.length} unchanged, ${pv.errors.length} errors skipped.`);
  }
  if (ctx.wantsJson) return json(res, 200, pv);
  const sec = (key, title, items, fmt) => `<h2 data-testid="pv-${key}-title">${items.length} ${title}</h2><ul data-testid="pv-${key}">${items.map((i) => `<li>${fmt(i)}</li>`).join('') || '<li class="muted">None</li>'}</ul>`;
  send(res, 200, layout(ctx, 'Import preview', `<h1>Import preview</h1>
  <p data-testid="pv-summary"><strong>${pv.new.length} new, ${pv.updated.length} updated, ${pv.unchanged.length} unchanged, ${pv.errors.length} error${pv.errors.length === 1 ? '' : 's'}</strong></p>
  ${sec('new', 'new', pv.new, (i) => `${esc(i.name)} &lt;${esc(i.email)}&gt;, ${esc(i.company)}, ${esc(i.plan)}`)}
  ${sec('updated', 'updated', pv.updated, (i) => `${esc(i.name)}: ${i.changes.map((c) => `${esc(c.field)} ${esc(c.from)} to ${esc(c.to)}`).join('; ')}`)}
  ${sec('unchanged', 'unchanged', pv.unchanged, (i) => `${esc(i.name)} &lt;${esc(i.email)}&gt;`)}
  ${sec('errors', 'errors', pv.errors, (i) => `Line ${i.line}: ${esc(i.reason)}`)}
  <form method="post" action="/contacts/import"><input type="hidden" name="csv" value="${esc(csv)}"><button name="action" value="apply" data-testid="import-apply">Apply import</button> <a href="/contacts/import">Cancel</a></form>`));
});
route('GET', /^\/contacts\/([\w-]+)$/, async (ctx, res, m) => {
  const c = db.prepare('SELECT c.*, p.name AS owner_name FROM contact c LEFT JOIN person p ON p.id=c.account_owner_id WHERE c.id=?').get(m[1]);
  if (!c) return notFound(ctx, res);
  const sends = db.prepare('SELECT s.*, r.score, r.category, r.comment, r.plan AS r_plan FROM survey_send s LEFT JOIN response r ON r.send_id=s.id WHERE s.contact_id=? ORDER BY s.sent_on DESC').all(c.id);
  const admin = ctx.me.role === 'admin';
  send(res, 200, layout(ctx, c.name, `<h1>${esc(c.name)}</h1>
  <p>${esc(c.email)} · ${esc(c.company)} · Plan <strong data-testid="contact-plan">${esc(c.plan)}</strong> · Owner ${esc(c.owner_name || 'none')} · <span data-testid="contact-status">${c.unsubscribed_at ? `Unsubscribed ${esc(fmtDateTime(c.unsubscribed_at))}${c.unsubscribe_reason ? ' (' + esc(c.unsubscribe_reason) + ')' : ''}` : 'Subscribed'}</span></p>
  ${admin ? `<form method="post" action="/contacts/${c.id}" class="filters"><label>Name<input name="name" value="${esc(c.name)}"></label><label>Company<input name="company" value="${esc(c.company)}"></label>
   <label>Plan<input name="plan" value="${esc(c.plan)}" data-testid="edit-plan"></label>${sel('account_owner_id', 'Owner', people().filter((p) => p.active).map((p) => [p.id, p.name]), c.account_owner_id)}<button data-testid="save-contact">Save contact</button></form>` : ''}
  <h2>Survey and response history</h2>
  <table><tr><th>Sent</th><th>Status</th><th>Score</th><th>Plan when answered</th><th>Comment</th></tr>${sends.map((s) => `<tr><td>${esc(fmtDateTime(s.sent_on))}</td><td>${s.status}</td><td>${s.score != null ? `${s.score} (${s.category})` : 'No answer'}</td><td>${esc(s.r_plan || '')}</td><td>${esc(s.comment || '')}</td></tr>`).join('') || '<tr><td colspan="5">Never surveyed</td></tr>'}</table>`));
});
route('POST', /^\/contacts\/([\w-]+)$/, async (ctx, res, m) => {
  if (ctx.me.role !== 'admin') return forbidden(ctx, res, 'Only an admin can edit contacts.');
  const c = db.prepare('SELECT * FROM contact WHERE id=?').get(m[1]); if (!c) return notFound(ctx, res);
  const b = ctx.body; const next = { name: b.name ?? c.name, company: b.company ?? c.company, plan: b.plan ?? c.plan, account_owner_id: b.account_owner_id || c.account_owner_id };
  db.prepare('UPDATE contact SET name=?, company=?, plan=?, account_owner_id=? WHERE id=?').run(next.name, next.company, next.plan, next.account_owner_id, c.id);
  event(ctx.me.id, 'contact.updated', { contact_id: c.id, from: { plan: c.plan, owner: c.account_owner_id }, to: { plan: next.plan, owner: next.account_owner_id } });
  if (ctx.wantsJson) return json(res, 200, { ok: true });
  return redirect(res, `/contacts/${c.id}`, 'Contact saved.');
});

// ---------- settings & people ----------
route('GET', '/settings', async (ctx, res) => {
  if (ctx.me.role !== 'admin') return forbidden(ctx, res, 'Only an admin can change settings.');
  const s = settings();
  const f = (k, label, type = 'text') => `<p><label>${label}<br><input name="${k}" type="${type}" value="${esc(s[k])}" size="70" data-testid="set-${k}"></label></p>`;
  send(res, 200, layout(ctx, 'Settings', `<h1>Settings</h1><form method="post" action="/settings">
  ${f('company_name', 'Company name')}${f('product_name', 'Product name (used in the email subject)')}${f('from_name', 'From name')}${f('from_email', 'From email', 'email')}${f('question', 'Survey question')}${f('follow_up_question', 'Follow-up question')}
  ${f('send_time', 'Daily send time', 'time')}${f('daily_send_limit', 'Daily send limit', 'number')}${f('throttle_days', 'Survey a contact at most every (days)', 'number')}${f('company_domain', 'Company email domain (never surveyed)')}${f('time_zone', 'Time zone')}
  <p><label><input type="checkbox" name="sending_enabled" value="1" ${s.sending_enabled ? 'checked' : ''} data-testid="set-sending"> Sending switch: email customers (off keeps survey emails held in the outbox)</label></p>
  <button data-testid="save-settings">Save settings</button></form>`));
});
route('POST', '/settings', async (ctx, res) => {
  if (ctx.me.role !== 'admin') return forbidden(ctx, res, 'Only an admin can change settings.');
  const s = settings(); const b = ctx.body;
  const next = { ...s };
  for (const k of ['company_name', 'product_name', 'from_name', 'from_email', 'question', 'follow_up_question', 'send_time', 'company_domain', 'time_zone']) if (b[k] != null && String(b[k]).trim()) next[k] = String(b[k]).trim();
  for (const k of ['daily_send_limit', 'throttle_days']) if (b[k] != null && Number(b[k]) > 0) next[k] = Math.floor(Number(b[k]));
  next.sending_enabled = b.sending_enabled ? 1 : 0;
  try { new Intl.DateTimeFormat('en-US', { timeZone: next.time_zone }); } catch { return redirect(res, '/settings', 'Unknown time zone; nothing saved.'); }
  db.prepare('UPDATE settings SET product_name=?, company_name=?, from_name=?, from_email=?, question=?, follow_up_question=?, send_time=?, daily_send_limit=?, throttle_days=?, company_domain=?, sending_enabled=?, time_zone=? WHERE id=1')
    .run(next.product_name, next.company_name, next.from_name, next.from_email, next.question, next.follow_up_question, next.send_time, next.daily_send_limit, next.throttle_days, next.company_domain.toLowerCase(), next.sending_enabled, next.time_zone);
  event(ctx.me.id, 'settings.updated', { from: s, to: next });
  if (ctx.wantsJson) return json(res, 200, { ok: true });
  return redirect(res, '/settings', 'Settings saved.');
});
route('GET', '/people', async (ctx, res) => {
  if (ctx.me.role !== 'admin') return forbidden(ctx, res, 'Only an admin can manage people.');
  send(res, 200, layout(ctx, 'People', `<h1>People</h1><table><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th></th></tr>
  ${people().map((p) => `<tr><td>${esc(p.name)}</td><td>${esc(p.email)}</td><td>${p.role}</td><td>${p.active ? 'Active' : 'Deactivated'}</td><td>${p.id !== ctx.me.id ? `<form method="post" action="/people/${p.id}/active" class="inline"><input type="hidden" name="active" value="${p.active ? 0 : 1}"><button class="secondary">${p.active ? 'Deactivate' : 'Reactivate'}</button></form>` : ''}</td></tr>`).join('')}</table>
  <h2>Add a person</h2><form method="post" action="/people" class="filters"><label>Name<input name="name" required></label><label>Email<input name="email" type="email" required></label>${sel('role', 'Role', [['member', 'Member'], ['admin', 'Admin']], 'member')}<button>Add</button></form>`));
});
route('POST', '/people', async (ctx, res) => {
  if (ctx.me.role !== 'admin') return forbidden(ctx, res, 'Only an admin can manage people.');
  const email = String(ctx.body.email || '').trim().toLowerCase(); const name = String(ctx.body.name || '').trim();
  if (!L.EMAIL_RE.test(email) || !name) return redirect(res, '/people', 'Name and a valid email are required.');
  if (db.prepare('SELECT 1 FROM person WHERE email=?').get(email)) return redirect(res, '/people', 'That email is already a person.');
  const pid = D.id('p'); db.prepare('INSERT INTO person (id,name,email,role,active) VALUES (?,?,?,?,1)').run(pid, name, email, ctx.body.role === 'admin' ? 'admin' : 'member');
  event(ctx.me.id, 'person.added', { person_id: pid, email });
  return redirect(res, '/people', `${name} added.`);
});
route('POST', /^\/people\/([\w-]+)\/active$/, async (ctx, res, m) => {
  if (ctx.me.role !== 'admin') return forbidden(ctx, res, 'Only an admin can manage people.');
  const p = personById(m[1]); if (!p) return notFound(ctx, res);
  const active = ctx.body.active === '1' || ctx.body.active === 1 ? 1 : 0;
  db.prepare('UPDATE person SET active=? WHERE id=?').run(active, p.id);
  event(ctx.me.id, active ? 'person.reactivated' : 'person.deactivated', { person_id: p.id });
  if (!active) { // edge case: their open follow-ups go to the admin
    const admin = db.prepare("SELECT id FROM person WHERE role='admin' AND active=1 ORDER BY name").get();
    const moved = db.prepare("SELECT id FROM follow_up WHERE owner_id=? AND status IN ('open','contacted')").all(p.id);
    for (const f of moved) { db.prepare('UPDATE follow_up SET owner_id=? WHERE id=?').run(admin.id, f.id); event(ctx.me.id, 'follow_up.reassigned', { follow_up_id: f.id, from: p.id, to: admin.id, reason: 'owner deactivated' }); }
  }
  return redirect(res, '/people', `${p.name} ${active ? 'reactivated' : 'deactivated'}.`);
});

// ---------- server ----------
const hooks = { afterScore: [], jobSteps: [] };
const ctxApi = { hooks, db, D, L, clock, route, layout, send, json, redirect, forbidden, notFound, esc, settings, people, personById, tagsAll, event, tz, today, thisMonth, fmtDateTime, allResponses, sendsByMonth, monthStats, statLine, filterResponses, monthOptions, plans, sel, FEATURES, DEV,
  setThemeCounts: (f) => { themeCounts = f; }, setTagForm: (f) => { tagForm = f; }, setLastNote: (f) => { lastNote = f; } };
for (const f of fs.readdirSync(path.join(__dirname, 'features')).filter((x) => x.endsWith('.js')).sort()) require('./features/' + f)(ctxApi);

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const ck = cookies(req);
    const ctx = { path: url.pathname, query: Object.fromEntries(url.searchParams), req, referer: req.headers.referer ? new URL(req.headers.referer).pathname + new URL(req.headers.referer).search : null,
      wantsJson: (req.headers.accept || '').includes('application/json') || (req.headers['content-type'] || '').includes('application/json') };
    if (ck.flash) { ctx.flash = ck.flash; res.setHeader('set-cookie', 'flash=; Path=/; Max-Age=0'); }
    const me = ck.uid ? personById(ck.uid) : null;
    ctx.me = me && me.active ? me : null;
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = typeof r.pattern === 'string' ? (r.pattern === url.pathname ? [url.pathname] : null) : url.pathname.match(r.pattern);
      if (!m) continue;
      if (req.method === 'POST') ctx.body = await readBody(req); else ctx.body = {};
      if (!r.opts.public && !ctx.me) {
        if (ctx.wantsJson || req.method !== 'GET') return json(res, 401, { error: 'Sign in first' });
        return redirect(res, '/signin');
      }
      return await r.handler(ctx, res, m);
    }
    return notFound(ctx, res);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) { res.writeHead(500, { 'content-type': 'text/plain' }); res.end('Server error: ' + e.message); }
  }
});
if (require.main === module) server.listen(PORT, () => console.log(`NPS Surveys on http://localhost:${PORT} (${DEV ? 'development' : 'production'})`));
module.exports = { server, db };
