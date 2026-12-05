'use strict';
// Document Requests: a zero-dependency Node 22 app (node:http + node:sqlite).
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const E = require('./lib/engine');
const DB = require('./lib/db');

const PORT = Number(process.env.PORT || 4102);
const DEV = process.env.NODE_ENV !== 'production';
const DATA = process.env.DATA_DIR || path.join(__dirname, 'data');
const STORAGE = path.join(DATA, 'storage');
const SECRET = process.env.SESSION_SECRET || 'dev-secret-change-me';
const BASE_URL = process.env.BASE_URL || `http://localhost:${PORT}`;
fs.mkdirSync(DATA, { recursive: true });
const db = DB.open(path.join(DATA, 'app.db'));

// ---------- time (section 11): every "now" goes through here ----------
function clockOffset() { const r = db.prepare("SELECT value FROM dev WHERE key = 'clock_offset_ms'").get(); return r ? Number(r.value) : 0; }
function now() { return Date.now() + (DEV ? clockOffset() : 0); }
function nowIso() { return new Date(now()).toISOString(); }
function today() { return E.isoDate(now()); }

if (!db.prepare('SELECT 1 FROM settings').get()) DB.seed(db, STORAGE, now());

// ---------- helpers ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const settings = () => db.prepare('SELECT * FROM settings WHERE id = 1').get();
const staffById = (sid) => db.prepare('SELECT * FROM staff WHERE id = ?').get(sid);
const clientById = (cid) => db.prepare('SELECT * FROM clients WHERE id = ?').get(cid);
const watchers = (r) => { try { return JSON.parse(r.watcher_ids || '[]'); } catch { return []; } };
const itemsOf = (rid) => db.prepare('SELECT * FROM items WHERE request_id = ? ORDER BY position').all(rid).map((i) => ({ ...i, options: JSON.parse(i.options || '[]'), required: !!i.required, fileCount: db.prepare('SELECT COUNT(*) n FROM files WHERE item_id = ?').get(i.id).n /* files later removed under retention still count as provided */ }));
const filesOf = (iid) => db.prepare('SELECT * FROM files WHERE item_id = ? AND deleted_at IS NULL ORDER BY uploaded_at').all(iid);
function event(requestId, actor, type, data) { db.prepare('INSERT INTO events VALUES (?, ?, ?, ?, ?, ?)').run(DB.id('ev'), nowIso(), actor, type, JSON.stringify(data || {}), requestId); }

// Outbox (section 10): write first, then send. No provider configured -> status "logged".
function notify(kind, to, subject, body, requestId) {
  const nid = DB.id('nt');
  db.prepare("INSERT INTO notifications VALUES (?, ?, ?, ?, ?, ?, 'queued', NULL, ?)").run(nid, nowIso(), kind, to, subject, body, requestId || null);
  try {
    if (process.env.EMAIL_PROVIDER_URL) throw new Error('Real email delivery is not part of this build');
    db.prepare("UPDATE notifications SET status = 'logged' WHERE id = ?").run(nid);
  } catch (e) {
    db.prepare("UPDATE notifications SET status = 'failed', error = ? WHERE id = ?").run(String(e.message), nid); // never blocks the action
  }
}

function sign(v) { return v + '.' + crypto.createHmac('sha256', SECRET).update(v).digest('base64url'); }
function unsign(s) { if (!s) return null; const i = s.lastIndexOf('.'); if (i < 0) return null; const v = s.slice(0, i); return sign(v) === s ? v : null; }
function cookies(req) { const o = {}; for (const p of (req.headers.cookie || '').split(';')) { const i = p.indexOf('='); if (i > 0) o[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); } return o; }

function readBody(req, limit = 1e6) {
  return new Promise((resolve, reject) => {
    const chunks = []; let n = 0; let over = false;
    req.on('data', (c) => { n += c.length; if (n > limit) over = true; else chunks.push(c); });
    req.on('end', () => resolve({ buf: Buffer.concat(chunks), over, size: n }));
    req.on('error', reject);
  });
}
function parseForm(buf) { return Object.fromEntries(new URLSearchParams(buf.toString('utf8'))); }
function parseFormMulti(buf) { const o = {}; for (const [k, v] of new URLSearchParams(buf.toString('utf8'))) { if (k in o) o[k] = [].concat(o[k], v); else o[k] = v; } return o; }

function send(res, status, body, headers = {}) { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', ...headers }); res.end(body); }
function redirect(res, to, headers = {}) { res.writeHead(303, { location: to, ...headers }); res.end(); }

const CSS = `body{font:15px/1.45 system-ui,-apple-system,Segoe UI,sans-serif;margin:0;color:#1d2433;background:#f6f7f9}
header{background:#1f3a5f;color:#fff;padding:10px 24px;display:flex;gap:18px;align-items:center;flex-wrap:wrap}header a{color:#dfe8f5;text-decoration:none}header strong{font-size:17px;margin-right:12px}
main{padding:20px 24px;max-width:1240px}h1{font-size:22px;margin:4px 0 14px}h2{font-size:17px;margin:20px 0 8px}
table{border-collapse:collapse;width:100%;background:#fff}th,td{text-align:left;padding:8px 10px;border-bottom:1px solid #e3e6ec;vertical-align:top}th{font-size:13px;color:#5a6478;background:#fafbfc}
.badge{display:inline-block;padding:1px 8px;border-radius:10px;font-size:12px;background:#e8edf5}.b-in_progress{background:#fff1cc}.b-submitted{background:#dcecff}.b-completed{background:#d9f2df}.b-cancelled{background:#eee;color:#777}.b-sent{background:#ece6ff}.overdue{background:#ffd9d6;color:#9b1c13}
.card{background:#fff;border:1px solid #e3e6ec;border-radius:8px;padding:14px 16px;margin:10px 0}.muted{color:#6b7385;font-size:13px}.row{display:flex;gap:10px;flex-wrap:wrap;align-items:center}
button,.btn{background:#1f3a5f;color:#fff;border:0;border-radius:6px;padding:6px 12px;font:inherit;cursor:pointer;text-decoration:none;display:inline-block}button.secondary{background:#e8edf5;color:#1f3a5f}button:disabled{opacity:.45;cursor:not-allowed}
input,select,textarea{font:inherit;padding:5px 7px;border:1px solid #c9cfda;border-radius:5px}.alert{background:#fde8e6;border:1px solid #f2b8b2;color:#8a1c12;padding:10px 12px;border-radius:6px;margin:10px 0}.ok{background:#e4f5e8;border-color:#b5dfc0;color:#185c2c}
.devbar{background:#fff7d6;border-bottom:1px solid #eedc91;padding:6px 24px;font-size:13px;display:flex;gap:14px;align-items:center;flex-wrap:wrap}.devbar form{display:inline-flex;gap:6px;align-items:center}
.progress{font-variant-numeric:tabular-nums}.bar{height:6px;background:#e3e6ec;border-radius:3px;overflow:hidden;width:160px}.bar span{display:block;height:100%;background:#2f7d4f}
@media (max-width:600px){main{padding:14px}th,td{padding:6px}.hide-sm{display:none}}`;

function devBar(me) {
  if (!DEV) return '';
  const staff = db.prepare('SELECT * FROM staff WHERE active = 1 ORDER BY name').all();
  return `<div class="devbar" data-testid="devbar"><b>Development</b>
  <form method="post" action="/dev/sign-in-as"><label>Sign in as <select name="staff_id" data-testid="sign-in-as">${staff.map((s) => `<option value="${s.id}" ${me && me.id === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></label><button class="secondary">Switch</button></form>
  <span data-testid="clock">Today: ${E.shortDate(today())} ${new Date(now()).toISOString().slice(11, 16)} UTC</span>
  <form method="post" action="/dev/clock"><input name="days" type="number" value="1" min="0" style="width:56px" aria-label="Days"> days <input name="minutes" type="number" value="0" min="0" style="width:56px" aria-label="Minutes"> min <button class="secondary">Move the clock forward</button></form>
  <form method="post" action="/dev/reset"><button class="secondary" data-testid="reset">Reset to seed data</button></form>
  <form method="post" action="/jobs/daily"><button class="secondary" data-testid="run-job">Run daily job now</button></form></div>`;
}

function page(me, title, body, opts = {}) {
  const nav = me ? `<a href="/">Requests</a><a href="/templates">Templates</a><a href="/clients">Clients</a>${me.role === 'admin' ? '<a href="/staff">Staff</a><a href="/settings">Settings</a><a href="/outbox">Outbox</a>' : ''}<span style="margin-left:auto">${esc(me.name)} (${me.role})</span><a href="/signout">Sign out</a>` : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} · ${esc(settings().firm_name)}</title><style>${CSS}</style></head><body>
${opts.client ? '' : devBar(me)}<header><strong>${esc(settings().firm_name)}</strong>${opts.client ? '<span>Document request</span>' : nav}</header><main>${body}</main></body></html>`;
}

function currentStaff(req) {
  const sid = unsign(cookies(req).staff);
  if (!sid) return null;
  const s = staffById(sid);
  return s && s.active ? s : null;
}

function requestRowView(r) {
  const items = itemsOf(r.id);
  const p = E.progress(items);
  const c = clientById(r.client_id);
  const o = staffById(r.owner_id);
  return { ...r, client: c, owner: o, items, p, overdue: E.isOverdue(r, today()) };
}

function visibleRequests(me) {
  const all = db.prepare('SELECT * FROM requests').all();
  return all.filter((r) => E.canSee(me, r, watchers(r)));
}

function statusBadge(r) {
  const notStarted = r.status === 'sent' && r.p && r.p.done === 0;
  return `<span class="badge b-${r.status}" data-testid="status">${E.STATUS_LABEL[r.status]}</span>${notStarted ? ' <span class="badge" data-testid="not-started">Not started</span>' : ''}${r.overdue ? ' <span class="badge overdue">Overdue</span>' : ''}`;
}
function bar(n, d) { return `<div class="bar"><span style="width:${d ? Math.round((n / d) * 100) : 0}%"></span></div>`; }

// ---------- staff screens ----------
function requestsList(me, q) {
  let rows = visibleRequests(me).map(requestRowView);
  if (q.status && q.status in E.STATUS_LABEL) rows = rows.filter((r) => r.status === q.status);
  rows = E.sortRequests(rows, today());
  const counts = {};
  for (const r of visibleRequests(me)) counts[r.status] = (counts[r.status] || 0) + 1;
  const filters = ['', 'draft', 'sent', 'in_progress', 'submitted', 'completed', 'cancelled'].map((s) => `<a href="/${s ? '?status=' + s : ''}" class="badge ${q.status === s || (!q.status && !s) ? 'b-submitted' : ''}">${s ? E.STATUS_LABEL[s] + ' (' + (counts[s] || 0) + ')' : 'All'}</a>`).join(' ');
  return page(me, 'Requests', `${q.msg ? `<div class="alert ok" role="alert">${esc(q.msg)}</div>` : ''}<div class="row" style="justify-content:space-between"><h1>Requests</h1><div class="row"><a class="btn" href="/requests/new">New request</a>${me.role === 'admin' ? '<a class="btn" href="/export.csv" data-testid="export-csv">Export CSV</a>' : ''}</div></div>
  <div class="row" style="margin-bottom:10px">${filters}</div>
  <table data-testid="requests"><thead><tr><th>Number</th><th>Client</th><th>Title</th><th class="hide-sm">Owner</th><th>Status</th><th>Due</th><th>Client progress</th><th class="hide-sm">Staff progress</th></tr></thead><tbody>
  ${rows.map((r) => `<tr data-testid="row-${r.number}"><td><a href="/requests/${r.number}">${r.number}</a></td><td>${esc(r.client.name)}</td><td>${esc(r.title)}</td><td class="hide-sm">${esc(r.owner.name)}</td><td>${statusBadge(r)}</td><td>${E.shortDate(r.due_on)}</td><td class="progress" data-testid="client-progress">${r.p.done} of ${r.p.total} done${bar(r.p.done, r.p.total)}</td><td class="progress hide-sm" data-testid="staff-progress">${r.p.accepted} of ${r.p.total} accepted (${r.p.total ? Math.round(r.p.accepted / r.p.total * 100) : 0}%)${bar(r.p.accepted, r.p.total)}</td></tr>`).join('')}
  ${rows.length ? '' : '<tr><td colspan="8" class="muted">No requests you own or watch.</td></tr>'}</tbody></table>`);
}

function newRequestForm(me, err) {
  const clients = db.prepare('SELECT * FROM clients ORDER BY name').all();
  const tpls = db.prepare('SELECT * FROM templates ORDER BY name').all();
  const staff = db.prepare('SELECT * FROM staff WHERE active = 1 ORDER BY name').all();
  return page(me, 'New request', `<h1>New request</h1>${err ? `<div class="alert" role="alert">${esc(err)}</div>` : ''}
  <form method="post" action="/requests" class="card" style="display:grid;gap:10px;max-width:520px">
  <label>Client <select name="client_id" required>${clients.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select></label>
  <label>Template <select name="template_id" required>${tpls.map((t) => `<option value="${t.id}">${esc(t.name)}</option>`).join('')}</select></label>
  <label>Title <input name="title" placeholder="Same as the template"></label>
  <label>Due date <input type="date" name="due_on" required value="${E.addDays(today(), 14)}"></label>
  ${me.role === 'admin' ? `<label>Owner <select name="owner_id">${staff.map((s) => `<option value="${s.id}" ${s.id === me.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></label>` : ''}
  <fieldset><legend>Watchers</legend>${staff.filter((s) => s.id !== me.id).map((s) => `<label><input type="checkbox" name="watcher_ids" value="${s.id}"> ${esc(s.name)}</label> `).join('')}</fieldset>
  <button>Create draft</button></form>`);
}

function createRequest(me, f) {
  const tpl = db.prepare('SELECT * FROM templates WHERE id = ?').get(f.template_id);
  const client = clientById(f.client_id);
  if (!tpl || !client) return { error: 'Choose a client and a template.' };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.due_on || '')) return { error: 'Choose a due date.' };
  const owner = me.role === 'admin' && f.owner_id && staffById(f.owner_id) ? f.owner_id : me.id;
  const number = E.nextNumber(db.prepare('SELECT number FROM requests').all().map((r) => r.number));
  const rid = DB.id('rq');
  const w = [].concat(f.watcher_ids || []).filter((x) => staffById(x));
  db.prepare("INSERT INTO requests (id, number, client_id, title, owner_id, watcher_ids, due_on, status, token, template_id) VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?)").run(rid, number, client.id, (f.title || '').trim() || tpl.name, owner, JSON.stringify(w), f.due_on, DB.token(), tpl.id);
  JSON.parse(tpl.items).forEach((t, i) => {
    db.prepare("INSERT INTO items VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 'empty', NULL, ?)").run(DB.id('it'), rid, i + 1, t.label, t.help_text || '', t.kind, JSON.stringify(t.options || []), t.required ? 1 : 0, nowIso());
  });
  event(rid, me.id, 'created', { template: tpl.name, items: JSON.parse(tpl.items).length });
  return { number };
}

function linkFor(r) { return `${BASE_URL}/r/${r.token}`; }

function sentEmail(r) {
  const c = clientById(r.client_id);
  notify('sent', c.contact_email, `${c.name}: documents for ${r.title} (due ${E.shortDate(r.due_on)})`, `Hello ${c.contact_name},\n\n${settings().firm_name} needs a few documents for ${r.title} by ${E.shortDate(r.due_on)}.\nOpen your secure link: ${linkFor(r)}\n`, r.id);
}

function requestPage(me, r, flash) {
  const v = requestRowView(r);
  const c = v.client;
  const manage = E.canManage(me, r);
  const evs = db.prepare('SELECT * FROM events WHERE request_id = ? ORDER BY at, rowid').all(r.id);
  const staffAll = db.prepare('SELECT * FROM staff ORDER BY name').all();
  const name = (a) => (a === 'client' ? 'Client' : String(a).startsWith('client:') ? `Client (browser ${a.slice(7)})` : a === 'system' ? 'System' : (staffById(a) || {}).name || a);
  const reminders = db.prepare("SELECT * FROM notifications WHERE request_id = ? AND kind = 'reminder' ORDER BY at").all(r.id);
  const editable = !['completed', 'cancelled'].includes(r.status);
  const actions = [];
  if (manage && r.status === 'draft') actions.push(`<form method="post" action="/requests/${r.number}/send"><button data-testid="send">Send to ${esc(c.contact_name)}</button></form>`);
  if (manage && ['sent', 'in_progress', 'submitted'].includes(r.status)) actions.push(`<form method="post" action="/requests/${r.number}/resend"><button data-testid="resend">Resend link</button></form>`);
  if (manage && ['draft', 'sent', 'in_progress', 'submitted'].includes(r.status)) actions.push(`<form method="post" action="/requests/${r.number}/cancel" onsubmit="return confirm('Cancel this request? The link will stop working.')"><button class="secondary" data-testid="cancel">Cancel request</button></form>`);
  actions.push(`<a class="btn" href="/requests/${r.number}/download.zip" data-testid="download">Download accepted files</a>`);
  const itemsHtml = v.items.map((it) => {
    const files = filesOf(it.id);
    const answer = it.kind === 'files' ? (files.length ? `<ul>${files.map((f) => `<li><a href="/files/${f.id}">${esc(f.name)}</a> <span class="muted">${Math.ceil(f.size / 1024)} KB</span></li>`).join('')}</ul>` : '<span class="muted">No files yet</span>') : (it.answer_text ? `<div data-testid="answer">${esc(it.answer_text)}</div>` : '<span class="muted">Not answered yet</span>');
    const deleted = it.kind === 'files' ? db.prepare('SELECT COUNT(*) n FROM files WHERE item_id = ? AND deleted_at IS NOT NULL').get(it.id).n : 0;
    return `<div class="card" data-testid="item-${it.position}"><div class="row" style="justify-content:space-between"><div><b data-testid="item-label">${esc(it.label)}</b> <span class="muted">${it.kind}${it.required ? ', required' : ', optional'}</span></div><span class="badge" data-testid="review">${it.review.replace('_', ' ')}</span></div>
    <div class="muted">${esc(it.help_text)}</div>${answer}${deleted ? `<div class="muted">${deleted} file(s) deleted under retention</div>` : ''}
    ${it.review_comment ? `<div class="alert" data-testid="review-comment">Changes requested: ${esc(it.review_comment)}</div>` : ''}
    ${editable && manage ? `<details><summary class="muted">Edit label</summary><form method="post" action="/requests/${r.number}/items/${it.id}/label" class="row"><input name="label" value="${esc(it.label)}" aria-label="Item label" style="min-width:320px"><button class="secondary">Save label</button></form></details>` : ''}
    ${reviewControls(me, r, it)}</div>`;
  }).join('');
  return page(me, r.number, `${flash ? `<div class="alert ${flash.ok ? 'ok' : ''}" role="alert">${esc(flash.msg)}</div>` : ''}
  <div class="row" style="justify-content:space-between"><h1>${r.number} · ${esc(c.name)} · ${esc(r.title)}</h1><div>${statusBadge(v)}</div></div>
  <div class="row muted"><span>Owner: ${esc(v.owner.name)}</span><span>Watchers: ${watchers(r).map((w) => esc((staffById(w) || {}).name)).join(', ') || 'none'}</span><span>Due ${E.shortDate(r.due_on)}</span><span>Contact: ${esc(c.contact_name)} &lt;${esc(c.contact_email)}&gt;</span>${r.sent_at ? `<span>Sent ${E.shortDate(r.sent_at)}</span>` : ''}${r.submitted_at ? `<span>Submitted ${E.shortDate(r.submitted_at)}</span>` : ''}${r.completed_at ? `<span>Completed ${E.shortDate(r.completed_at)}</span>` : ''}</div>
  <div class="row" style="margin:12px 0"><div class="card"><div class="muted">Client progress</div><b data-testid="client-progress">${v.p.clientText}</b></div><div class="card"><div class="muted">Staff progress</div><b data-testid="staff-progress">${v.p.staffText}</b></div><div class="card"><div class="muted">Reminders sent</div><b data-testid="reminders-sent">${r.reminders_sent}</b>${r.last_reminded_on ? ` <span class="muted">last ${E.shortDate(r.last_reminded_on)}</span>` : ''}</div></div>
  ${['sent', 'in_progress', 'submitted'].includes(r.status) && manage ? `<p class="muted">Client link (needs the emailed code): <a data-testid="client-link" href="${linkFor(r)}">${linkFor(r)}</a></p>` : ''}
  <div class="row">${actions.join('')}</div>
  ${manage && editable ? `<form method="post" action="/requests/${r.number}/watchers" class="row" style="margin-top:8px"><span class="muted">Watchers:</span>${staffAll.filter((s) => s.id !== r.owner_id).map((s) => `<label><input type="checkbox" name="watcher_ids" value="${s.id}" ${watchers(r).includes(s.id) ? 'checked' : ''}> ${esc(s.name)}</label>`).join('')}<button class="secondary">Save watchers</button></form>` : ''}
  <h2>Items</h2>${itemsHtml}
  <h2>Reminders sent</h2>${reminders.length ? `<ul data-testid="reminder-list">${reminders.map((n) => `<li>${E.shortDate(n.at)}: ${esc(n.subject)}</li>`).join('')}</ul>` : '<p class="muted">None yet.</p>'}
  <h2>Timeline</h2><table data-testid="timeline"><tbody>${evs.map((e) => `<tr><td class="muted">${e.at.slice(0, 16).replace('T', ' ')}</td><td>${esc(name(e.actor))}</td><td>${esc(e.type.replace(/_/g, ' '))}</td><td class="muted">${esc(Object.entries(JSON.parse(e.data || '{}')).map(([k, x]) => `${k}: ${x}`).join(', '))}</td></tr>`).join('')}</tbody></table>`);
}

function reviewControls() { return ''; } // review arrives in Phase 3

function loadRequest(num) { return db.prepare('SELECT * FROM requests WHERE number = ?').get(num); }

// ---------- templates, clients, staff, settings, outbox ----------
function templatesPage(me, flash) {
  const tpls = db.prepare('SELECT * FROM templates ORDER BY name').all();
  return page(me, 'Templates', `<h1>Templates</h1>${flash ? `<div class="alert ok" role="alert">${esc(flash)}</div>` : ''}
  ${tpls.map((t) => `<div class="card" data-testid="template-${esc(t.name)}"><h2 style="margin-top:0"><a href="/templates/${t.id}">${esc(t.name)}</a></h2><table><thead><tr><th>#</th><th>Item</th><th>Kind</th><th>Help text</th><th>Required</th></tr></thead><tbody>${JSON.parse(t.items).map((it, i) => `<tr><td>${i + 1}</td><td data-testid="tpl-item-label">${esc(it.label)}</td><td>${it.kind}${it.options && it.options.length ? ' (' + esc(it.options.join(', ')) + ')' : ''}</td><td class="muted">${esc(it.help_text)}</td><td>${it.required ? 'Yes' : 'No'}</td></tr>`).join('')}</tbody></table></div>`).join('')}
  <form method="post" action="/templates" class="card row"><input name="name" placeholder="New template name" required><button>Add template</button></form>`);
}
function templateEdit(me, t) {
  const items = JSON.parse(t.items);
  const row = (it, i) => `<tr><td><input name="label" value="${esc(it.label)}" aria-label="Label ${i + 1}" style="width:260px"></td><td><select name="kind">${['files', 'text', 'long_text', 'choice', 'date'].map((k) => `<option ${it.kind === k ? 'selected' : ''}>${k}</option>`).join('')}</select></td><td><input name="options" value="${esc((it.options || []).join(', '))}" placeholder="For choice: Yes, No"></td><td><input name="help_text" value="${esc(it.help_text)}" style="width:240px"></td><td><select name="required"><option value="1" ${it.required ? 'selected' : ''}>Required</option><option value="0" ${it.required ? '' : 'selected'}>Optional</option></select></td></tr>`;
  return page(me, t.name, `<h1>Template: ${esc(t.name)}</h1><p class="muted">Editing a template never changes requests already created from it. Clear a label to remove an item.</p>
  <form method="post" action="/templates/${t.id}"><label>Name <input name="name" value="${esc(t.name)}"></label><table><thead><tr><th>Label</th><th>Kind</th><th>Options</th><th>Help text</th><th>Required</th></tr></thead><tbody>${items.map(row).join('')}${row({ label: '', kind: 'files', options: [], help_text: '', required: true }, items.length)}</tbody></table><button>Save template</button></form>`);
}
function clientsPage(me) {
  const cl = db.prepare('SELECT * FROM clients ORDER BY name').all();
  return page(me, 'Clients', `<h1>Clients</h1><table><thead><tr><th>Name</th><th>Contact</th><th>Contact email</th><th></th></tr></thead><tbody>${cl.map((c) => `<tr data-testid="client-${esc(c.name)}"><form method="post" action="/clients/${c.id}"><td><input name="name" value="${esc(c.name)}"></td><td><input name="contact_name" value="${esc(c.contact_name)}"></td><td><input name="contact_email" type="email" value="${esc(c.contact_email)}"></td><td><button class="secondary">Save</button></td></form></tr>`).join('')}</tbody></table>
  <form method="post" action="/clients" class="card row"><input name="name" placeholder="Client name" required><input name="contact_name" placeholder="Contact name" required><input name="contact_email" type="email" placeholder="Contact email" required><button>Add client</button></form>`);
}
function staffPage(me) {
  const st = db.prepare('SELECT * FROM staff ORDER BY name').all();
  return page(me, 'Staff', `<h1>Staff</h1><table><thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Active</th><th></th></tr></thead><tbody>${st.map((s) => `<tr><form method="post" action="/staff/${s.id}"><td>${esc(s.name)}</td><td>${esc(s.email)}</td><td><select name="role"><option ${s.role === 'admin' ? 'selected' : ''}>admin</option><option ${s.role === 'staff' ? 'selected' : ''}>staff</option></select></td><td><select name="active"><option value="1" ${s.active ? 'selected' : ''}>Active</option><option value="0" ${s.active ? '' : 'selected'}>Inactive</option></select></td><td><button class="secondary">Save</button></td></form></tr>`).join('')}</tbody></table>
  <form method="post" action="/staff" class="card row"><input name="name" placeholder="Name" required><input name="email" type="email" placeholder="name@ledgerco.example" required><select name="role"><option>staff</option><option>admin</option></select><button>Add staff</button></form>`);
}
function settingsPage(me) {
  const s = settings();
  const fields = ['firm_name', 'from_email', 'retention_days', 'reminder_first_after_days', 'reminder_every_days', 'reminder_before_due_days', 'max_reminders'];
  return page(me, 'Settings', `<h1>Settings</h1><form method="post" action="/settings" class="card" style="display:grid;gap:8px;max-width:460px">${fields.map((f) => `<label>${f.replace(/_/g, ' ')} <input name="${f}" value="${esc(s[f])}"></label>`).join('')}<button>Save settings</button></form>`);
}
function outboxPage(me) {
  const ns = db.prepare('SELECT * FROM notifications ORDER BY at DESC, rowid DESC').all();
  return page(me, 'Outbox', `<h1>Outbox</h1><p class="muted">No email provider is configured, so emails are logged here, not sent.</p><table data-testid="outbox"><thead><tr><th>When</th><th>To</th><th>Subject</th><th>Status</th></tr></thead><tbody>${ns.map((n) => `<tr data-testid="mail"><td class="muted">${n.at.slice(0, 16).replace('T', ' ')}</td><td data-testid="mail-to">${esc(n.to_email)}</td><td><details><summary data-testid="mail-subject">${esc(n.subject)}</summary><pre data-testid="mail-body" style="white-space:pre-wrap">${esc(n.body)}</pre></details></td><td>${n.status}</td></tr>`).join('')}</tbody></table>`);
}

// ---------- router ----------
const routes = [];
const on = (method, pattern, fn) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), fn });

function forbidden(res, me, msg = "You don't have access to this request.") { send(res, 403, page(me, 'Not allowed', `<div class="alert" role="alert" data-testid="refused">${esc(msg)}</div>`)); }

function staffOnly(fn, adminOnly = false) {
  return async (req, res, p, url) => {
    const me = currentStaff(req);
    if (!me) return redirect(res, '/signin');
    if (adminOnly && me.role !== 'admin') return forbidden(res, me, 'Only the practice manager can open this page.');
    return fn(req, res, p, url, me);
  };
}
function withRequest(fn, { manage = false } = {}) {
  return staffOnly(async (req, res, p, url, me) => {
    const r = loadRequest(p.num);
    if (!r) return send(res, 404, page(me, 'Not found', '<div class="alert">No such request.</div>'));
    if (!E.canSee(me, r, watchers(r))) return forbidden(res, me);
    if (manage && !E.canManage(me, r)) return forbidden(res, me, 'Only the owner or an admin can do that.');
    return fn(req, res, p, url, me, r);
  });
}

on('GET', '/signin', (req, res, p, url) => send(res, 200, page(null, 'Sign in', `<h1>Sign in</h1>${url.searchParams.get('err') ? `<div class="alert" role="alert">${esc(url.searchParams.get('err'))}</div>` : ''}<form method="post" action="/signin" class="card row"><input name="email" type="email" placeholder="you@ledgerco.example" required aria-label="Email"><button>Sign in</button></form><p class="muted">In production this is the platform's built-in sign-in; the email must match an active staff member.</p>`)));
on('POST', '/signin', async (req, res) => {
  const f = parseForm((await readBody(req)).buf);
  const s = db.prepare('SELECT * FROM staff WHERE lower(email) = lower(?) AND active = 1').get((f.email || '').trim());
  if (!s) return redirect(res, '/signin?err=' + encodeURIComponent('Ask the practice manager to add you.'));
  redirect(res, '/', { 'set-cookie': `staff=${encodeURIComponent(sign(s.id))}; Path=/; HttpOnly; SameSite=Lax` });
});
on('GET', '/signout', (req, res) => redirect(res, '/signin', { 'set-cookie': 'staff=; Path=/; Max-Age=0' }));

on('GET', '/', staffOnly((req, res, p, url, me) => send(res, 200, requestsList(me, Object.fromEntries(url.searchParams)))));
on('GET', '/requests/new', staffOnly((req, res, p, url, me) => send(res, 200, newRequestForm(me))));
on('POST', '/requests', staffOnly(async (req, res, p, url, me) => {
  const f = parseFormMulti((await readBody(req)).buf);
  const out = createRequest(me, f);
  if (out.error) return send(res, 400, newRequestForm(me, out.error));
  redirect(res, '/requests/' + out.number);
}));
on('GET', '/requests/:num', withRequest((req, res, p, url, me, r) => {
  const m = url.searchParams.get('msg'); const e = url.searchParams.get('err');
  send(res, 200, requestPage(me, r, m ? { ok: true, msg: m } : e ? { msg: e } : null));
}));
on('POST', '/requests/:num/send', withRequest((req, res, p, url, me, r) => {
  if (r.status !== 'draft') return redirect(res, `/requests/${r.number}?err=` + encodeURIComponent('Only a draft can be sent.'));
  db.prepare("UPDATE requests SET status = 'sent', sent_at = ? WHERE id = ?").run(nowIso(), r.id);
  event(r.id, me.id, 'sent', { to: clientById(r.client_id).contact_email });
  sentEmail(loadRequest(r.number));
  redirect(res, `/requests/${r.number}?msg=` + encodeURIComponent('Sent to the client.'));
}, { manage: true }));
on('POST', '/requests/:num/resend', withRequest((req, res, p, url, me, r) => {
  if (!['sent', 'in_progress', 'submitted'].includes(r.status)) return redirect(res, `/requests/${r.number}?err=` + encodeURIComponent('Only a sent, in-progress or submitted request can have its link resent.'));
  db.prepare('UPDATE requests SET token = ?, token_revoked = 0 WHERE id = ?').run(DB.token(), r.id); // the old token no longer matches anything
  event(r.id, me.id, 'link_resent', { to: clientById(r.client_id).contact_email });
  sentEmail(loadRequest(r.number));
  redirect(res, `/requests/${r.number}?msg=` + encodeURIComponent('A new link was emailed; the old link no longer works.'));
}, { manage: true }));
on('POST', '/requests/:num/cancel', withRequest((req, res, p, url, me, r) => {
  if (!['draft', 'sent', 'in_progress', 'submitted'].includes(r.status)) return redirect(res, `/requests/${r.number}?err=` + encodeURIComponent('This request cannot be cancelled.'));
  db.prepare("UPDATE requests SET status = 'cancelled', cancelled_at = ?, token_revoked = 1 WHERE id = ?").run(nowIso(), r.id);
  event(r.id, me.id, 'cancelled', {});
  if (r.status !== 'draft') { const c = clientById(r.client_id); notify('cancelled', c.contact_email, `${settings().firm_name} cancelled: ${r.title}`, `The request ${r.title} was cancelled; its link no longer works.`, r.id); }
  redirect(res, `/requests/${r.number}?msg=` + encodeURIComponent('Request cancelled.'));
}, { manage: true }));
on('POST', '/requests/:num/items/:iid/label', withRequest(async (req, res, p, url, me, r) => {
  const f = parseForm((await readBody(req)).buf);
  const it = db.prepare('SELECT * FROM items WHERE id = ? AND request_id = ?').get(p.iid, r.id);
  if (!it || !(f.label || '').trim()) return redirect(res, `/requests/${r.number}?err=` + encodeURIComponent('A label is required.'));
  db.prepare('UPDATE items SET label = ?, updated_at = ? WHERE id = ?').run(f.label.trim(), nowIso(), it.id);
  event(r.id, me.id, 'item_label_changed', { from: it.label, to: f.label.trim() });
  redirect(res, `/requests/${r.number}?msg=` + encodeURIComponent('Label saved on this request.'));
}, { manage: true }));
on('POST', '/requests/:num/watchers', withRequest(async (req, res, p, url, me, r) => {
  const f = parseFormMulti((await readBody(req)).buf);
  const w = [].concat(f.watcher_ids || []).filter((x) => staffById(x) && x !== r.owner_id);
  db.prepare('UPDATE requests SET watcher_ids = ? WHERE id = ?').run(JSON.stringify(w), r.id);
  event(r.id, me.id, 'watchers_changed', { watchers: w.map((x) => staffById(x).name).join(', ') });
  redirect(res, `/requests/${r.number}`);
}, { manage: true }));
on('GET', '/files/:fid', staffOnly((req, res, p, url, me) => {
  const f = db.prepare('SELECT files.*, items.request_id FROM files JOIN items ON items.id = files.item_id WHERE files.id = ? AND files.deleted_at IS NULL').get(p.fid);
  if (!f) return send(res, 404, 'Not found');
  const r = db.prepare('SELECT * FROM requests WHERE id = ?').get(f.request_id);
  if (!E.canSee(me, r, watchers(r))) return forbidden(res, me);
  res.writeHead(200, { 'content-type': f.type, 'content-disposition': `attachment; filename="${f.name.replace(/"/g, '')}"` });
  fs.createReadStream(path.join(STORAGE, f.storage_key)).pipe(res);
}));

on('GET', '/templates', staffOnly((req, res, p, url, me) => send(res, 200, templatesPage(me, url.searchParams.get('msg')))));
on('POST', '/templates', staffOnly(async (req, res, p, url, me) => {
  const f = parseForm((await readBody(req)).buf);
  const tid = DB.id('tp');
  db.prepare('INSERT INTO templates VALUES (?, ?, ?)').run(tid, f.name.trim(), '[]');
  redirect(res, '/templates/' + tid);
}, true));
on('GET', '/templates/:tid', staffOnly((req, res, p, url, me) => {
  const t = db.prepare('SELECT * FROM templates WHERE id = ?').get(p.tid);
  if (!t) return send(res, 404, 'Not found');
  if (me.role !== 'admin') return redirect(res, '/templates');
  send(res, 200, templateEdit(me, t));
}));
on('POST', '/templates/:tid', staffOnly(async (req, res, p, url, me) => {
  const f = parseFormMulti((await readBody(req)).buf);
  const arr = (k) => [].concat(f[k] ?? []);
  const labels = arr('label');
  const items = labels.map((l, i) => ({ label: l.trim(), kind: arr('kind')[i], options: (arr('options')[i] || '').split(',').map((s) => s.trim()).filter(Boolean), help_text: arr('help_text')[i] || '', required: arr('required')[i] === '1' })).filter((it) => it.label);
  db.prepare('UPDATE templates SET name = ?, items = ? WHERE id = ?').run((f.name || '').trim(), JSON.stringify(items), p.tid);
  event(null, me.id, 'template_saved', { template: f.name });
  redirect(res, '/templates?msg=' + encodeURIComponent('Template saved.'));
}, true));
on('GET', '/clients', staffOnly((req, res, p, url, me) => send(res, 200, clientsPage(me))));
on('POST', '/clients', staffOnly(async (req, res, p, url, me) => {
  const f = parseForm((await readBody(req)).buf);
  db.prepare('INSERT INTO clients VALUES (?, ?, ?, ?)').run(DB.id('cl'), f.name, f.contact_name, f.contact_email);
  event(null, me.id, 'client_added', { client: f.name });
  redirect(res, '/clients');
}));
on('POST', '/clients/:cid', staffOnly(async (req, res, p, url, me) => {
  const f = parseForm((await readBody(req)).buf);
  db.prepare('UPDATE clients SET name = ?, contact_name = ?, contact_email = ? WHERE id = ?').run(f.name, f.contact_name, f.contact_email, p.cid);
  event(null, me.id, 'client_updated', { client: f.name, contact_email: f.contact_email });
  redirect(res, '/clients');
}));
on('GET', '/staff', staffOnly((req, res, p, url, me) => send(res, 200, staffPage(me)), true));
on('POST', '/staff', staffOnly(async (req, res, p, url, me) => {
  const f = parseForm((await readBody(req)).buf);
  db.prepare('INSERT INTO staff VALUES (?, ?, ?, ?, 1)').run(DB.id('st'), f.name, f.email, f.role === 'admin' ? 'admin' : 'staff');
  event(null, me.id, 'staff_added', { email: f.email });
  redirect(res, '/staff');
}, true));
on('POST', '/staff/:sid', staffOnly(async (req, res, p, url, me) => {
  const f = parseForm((await readBody(req)).buf);
  db.prepare('UPDATE staff SET role = ?, active = ? WHERE id = ?').run(f.role === 'admin' ? 'admin' : 'staff', f.active === '0' ? 0 : 1, p.sid);
  event(null, me.id, 'staff_updated', { staff: p.sid, role: f.role, active: f.active });
  redirect(res, '/staff');
}, true));
on('GET', '/settings', staffOnly((req, res, p, url, me) => send(res, 200, settingsPage(me)), true));
on('POST', '/settings', staffOnly(async (req, res, p, url, me) => {
  const f = parseForm((await readBody(req)).buf);
  const n = (k) => Math.max(0, parseInt(f[k], 10) || 0);
  db.prepare('UPDATE settings SET firm_name = ?, from_email = ?, retention_days = ?, reminder_first_after_days = ?, reminder_every_days = ?, reminder_before_due_days = ?, max_reminders = ? WHERE id = 1').run(f.firm_name, f.from_email, n('retention_days'), n('reminder_first_after_days'), Math.max(1, n('reminder_every_days')), n('reminder_before_due_days'), n('max_reminders'));
  event(null, me.id, 'settings_saved', {});
  redirect(res, '/settings');
}, true));
on('GET', '/outbox', staffOnly((req, res, p, url, me) => send(res, 200, outboxPage(me)), true));

// ---------- development controls ----------
function devOnly(fn) { return (req, res, ...a) => (DEV ? fn(req, res, ...a) : send(res, 404, 'Not found')); }
on('POST', '/dev/sign-in-as', devOnly(async (req, res) => {
  const f = parseForm((await readBody(req)).buf);
  const s = staffById(f.staff_id);
  if (!s) return redirect(res, '/signin');
  redirect(res, '/', { 'set-cookie': `staff=${encodeURIComponent(sign(s.id))}; Path=/; HttpOnly; SameSite=Lax` });
}));
on('POST', '/dev/clock', devOnly(async (req, res) => {
  const f = parseForm((await readBody(req)).buf);
  const add = (Number(f.days) || 0) * E.DAY + (Number(f.minutes) || 0) * 60000;
  db.prepare("INSERT INTO dev VALUES ('clock_offset_ms', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(clockOffset() + add));
  redirect(res, req.headers.referer || '/');
}));
on('POST', '/dev/reset', devOnly(async (req, res) => {
  db.prepare('DELETE FROM dev').run();
  DB.seed(db, STORAGE, now());
  redirect(res, req.headers.referer && !/\/r\//.test(req.headers.referer) ? req.headers.referer : '/');
}));

const APP = { on, db, E, DB, now, nowIso, today, esc, page, send, redirect, readBody, parseForm, parseFormMulti, notify, event, settings, clientById, staffById, itemsOf, filesOf, loadRequest, linkFor, staffOnly, withRequest, forbidden, watchers, cookies, STORAGE, DEV, setReviewControls: (f) => { reviewControls = f; }, jobHooks: [] };
function addRoutes(fn) { fn(APP); }
module.exports = { addRoutes };
for (const mod of ['./lib/client', './lib/review', './lib/exports']) { try { addRoutes(require(mod)); } catch (e) { if (e.code !== 'MODULE_NOT_FOUND' || !String(e.message).includes(mod.slice(6))) throw e; } }

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, BASE_URL);
  try {
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = url.pathname.match(r.re);
      if (m) return await r.fn(req, res, m.groups || {}, url);
    }
    send(res, 404, page(currentStaff(req), 'Not found', '<div class="alert">Page not found.</div>'));
  } catch (e) {
    console.error(e);
    if (!res.headersSent) send(res, 500, 'Something went wrong.');
  }
});
if (require.main === module) server.listen(PORT, () => console.log(`Document Requests on ${BASE_URL} (${DEV ? 'development' : 'production'})`));
module.exports.server = server;
