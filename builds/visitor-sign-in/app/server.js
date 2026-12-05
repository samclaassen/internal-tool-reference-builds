import http from 'node:http';
import { openDb, seed, settings, id, secret, logEvent } from './lib/db.js';
import { now, localDate, localTime, addDaysToDate, atLocal, dayLabel } from './lib/time.js';
import { esc, md, CSS } from './lib/html.js';
import * as kiosk from './lib/kiosk.js';
import * as flows from './lib/flows.js';
import * as privacy from './lib/privacy.js';

const PORT = Number(process.env.PORT || 4104);
const DEV = process.env.NODE_ENV !== 'production';
const db = openDb(process.env.DB_FILE || 'data.sqlite');
if (!db.prepare('SELECT 1 FROM settings').get()) seed(db);

// ---------- helpers ----------
function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) { const [k, ...v] = part.trim().split('='); if (k) out[k] = decodeURIComponent(v.join('=')); }
  return out;
}
async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString();
  if ((req.headers['content-type'] || '').includes('application/json')) { try { return JSON.parse(raw || '{}'); } catch { return {}; } }
  return Object.fromEntries(new URLSearchParams(raw));
}
function send(res, status, body, type = 'text/html; charset=utf-8', headers = {}) {
  res.writeHead(status, { 'content-type': type, ...headers });
  res.end(body);
}
const json = (res, status, obj) => send(res, status, JSON.stringify(obj), 'application/json');
const redirect = (res, to, headers = {}) => { res.writeHead(303, { location: to, ...headers }); res.end(); };

function currentSession(req) {
  const sid = parseCookies(req).sid;
  if (!sid) return null;
  const s = db.prepare('SELECT * FROM session WHERE id = ?').get(sid);
  if (!s) return null;
  if (s.kind === 'person') {
    const p = db.prepare('SELECT * FROM person WHERE id = ? AND active = 1').get(s.subject_id);
    return p ? { kind: 'person', person: p, sid } : null;
  }
  const d = db.prepare('SELECT * FROM device WHERE id = ? AND active = 1').get(s.subject_id);
  return d ? { kind: 'device', device: d, sid } : null;
}
function startSession(kind, subjectId) {
  const sid = secret(24);
  db.prepare('INSERT INTO session VALUES (?,?,?,?)').run(sid, kind, subjectId, now().toISOString());
  return `sid=${sid}; Path=/; HttpOnly; SameSite=Lax`;
}

const people = () => db.prepare('SELECT * FROM person ORDER BY name').all();
const personName = (pid) => db.prepare('SELECT name FROM person WHERE id = ?').get(pid)?.name || '';
const typeName = (tid) => db.prepare('SELECT name FROM visit_type WHERE id = ?').get(tid)?.name || '';

function layout(ctx, title, body, active = '') {
  const s = settings(db);
  const me = ctx.session?.person;
  const nav = me ? [
    ['/', 'On site now'], ['/mine', 'My visitors and invites'], ['/log', 'Visitor log'],
    ...(me.role === 'admin' ? [['/visit-types', 'Visit types'], ['/documents', 'Documents'], ['/staff', 'Staff directory'], ['/devices', 'Devices'], ['/settings', 'Settings'], ['/outbox', 'Outbox'], ['/events', 'Events'], ['/jobs', 'Jobs'], ['/privacy', 'Delete visitor details']] : []),
  ] : [];
  const t = now();
  const devbar = DEV ? `<div class="devbar" data-testid="devbar"><strong>Development</strong>
    <form method="post" action="/dev/as"><label>Sign in as <select name="who" data-testid="sign-in-as" onchange="this.form.submit()">
      <option value="">…</option>${people().filter((p) => p.active).map((p) => `<option value="person:${p.id}" ${me?.id === p.id ? 'selected' : ''}>${esc(p.name)} (${p.role})</option>`).join('')}
      ${db.prepare('SELECT * FROM device WHERE active = 1').all().map((d) => `<option value="device:${d.id}">Device: ${esc(d.name)}</option>`).join('')}
    </select></label></form>
    <span data-testid="clock">Clock: ${dayLabel(localDate(t, s.time_zone))} ${localTime(t, s.time_zone)}</span>
    <form method="post" action="/dev/clock"><label>Move the clock forward <input name="minutes" size="4" placeholder="min" data-testid="clock-minutes"></label> min <button class="secondary" data-testid="clock-forward">Move</button></form>
    <form method="post" action="/dev/clock"><label>or to <input name="to" size="5" placeholder="19:00" data-testid="clock-to"></label> today <button class="secondary" data-testid="clock-to-go">Go</button></form>
    <form method="post" action="/dev/reset" onsubmit="return confirm('Reset to seed data?')"><button class="danger" data-testid="reset">Reset to seed data</button></form>
  </div>` : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${esc(title)} · Visitor Sign-In</title><style>${CSS}</style></head><body>
  <header class="top"><span class="brand">${esc(s.office_name)} · Visitors</span>
  ${nav.map(([href, label]) => `<a href="${href}" class="${active === href ? 'on' : ''}">${label}</a>`).join('')}
  <span class="who">${me ? `${esc(me.name)} · ${me.role} · <a href="/logout">Sign out</a>` : ''}</span></header>
  ${devbar}<main>${ctx.flash ? `<div class="flash" data-testid="flash">${esc(ctx.flash)}</div>` : ''}${ctx.error ? `<div class="error" data-testid="error">${esc(ctx.error)}</div>` : ''}${body}</main></body></html>`;
}
const fmtLocal = (iso) => (iso ? `${localDate(iso, settings(db).time_zone)} ${localTime(iso, settings(db).time_zone)}` : '');
const hm = (iso) => localTime(iso, settings(db).time_zone);

function forbidden(res, ctx, msg = 'You do not have access to this page.') {
  if (ctx.wantsJson) return json(res, 403, { error: msg });
  return send(res, 403, layout(ctx, 'Not allowed', `<h1>Not allowed</h1><p data-testid="forbidden">${esc(msg)}</p>`));
}

// ---------- routes ----------
const routes = [];
const route = (method, pattern, handler, need) => routes.push({ method, pattern, handler, need });

// Sign-in for staff: built-in email sign-in (development stand-in for Google sign-in limited to the company domain).
route('GET', '/signin', (req, res, ctx) => send(res, 200, layout(ctx, 'Sign in', `<h1>Sign in</h1><form class="stack card" method="post" action="/signin" style="max-width:420px">
  <label for="email">Work email</label><input id="email" name="email" type="email" required style="width:100%"><p><button>Sign in</button></p></form>`)));
route('POST', '/signin', async (req, res, ctx) => {
  const { email = '' } = await readBody(req);
  const p = db.prepare('SELECT * FROM person WHERE email = ? AND active = 1').get(email.trim().toLowerCase());
  if (!p) return send(res, 403, layout(ctx, 'Sign in', `<h1>Sign in</h1><p class="error" data-testid="not-staff">Ask the office manager to add you.</p>`));
  redirect(res, '/', { 'set-cookie': startSession('person', p.id) });
});
route('GET', '/logout', (req, res, ctx) => {
  if (ctx.session) db.prepare('DELETE FROM session WHERE id = ?').run(ctx.session.sid);
  redirect(res, '/signin', { 'set-cookie': 'sid=; Path=/; Max-Age=0' });
});

// Development controls
route('POST', '/dev/as', async (req, res) => {
  if (!DEV) return send(res, 404, 'Not found');
  const { who = '' } = await readBody(req);
  const [kind, sid] = who.split(':');
  if (kind === 'person' && db.prepare('SELECT 1 FROM person WHERE id = ? AND active = 1').get(sid)) return redirect(res, '/', { 'set-cookie': startSession('person', sid) });
  if (kind === 'device' && db.prepare('SELECT 1 FROM device WHERE id = ? AND active = 1').get(sid)) return redirect(res, '/kiosk', { 'set-cookie': startSession('device', sid) });
  redirect(res, '/signin');
});
route('POST', '/dev/clock', async (req, res) => {
  if (!DEV) return send(res, 404, 'Not found');
  const b = await readBody(req);
  const s = settings(db);
  let add = 0;
  if (b.to) {
    const target = atLocal(localDate(now(), s.time_zone), b.to, s.time_zone).getTime();
    add = Math.max(0, target - now().getTime());
  } else add = Math.max(0, Number(b.minutes || 0)) * 60000;
  db.prepare('UPDATE settings SET dev_clock_offset_ms = dev_clock_offset_ms + ? WHERE id = 1').run(Math.round(add));
  redirect(res, req.headers.referer || '/');
});
route('POST', '/dev/reset', async (req, res) => {
  if (!DEV) return send(res, 404, 'Not found');
  seed(db);
  redirect(res, '/signin', { 'set-cookie': 'sid=; Path=/; Max-Age=0' });
});

// On site now (staff home)
route('GET', '/', (req, res, ctx) => {
  const me = ctx.person;
  const rows = db.prepare(`SELECT v.*, p.name AS host_name, t.name AS type_name FROM visit v JOIN visit_type t ON t.id = v.visit_type_id
    LEFT JOIN person p ON p.id = v.host_id WHERE v.signed_out_at IS NULL ORDER BY v.signed_in_at`).all();
  const body = `<h1>On site now <span class="count" data-testid="onsite-count">${rows.length} ${rows.length === 1 ? 'visitor' : 'visitors'}</span></h1>
  <p><a class="btn secondary" href="/evacuation" data-testid="evacuation-link">Evacuation list</a></p>
  <table data-testid="onsite"><thead><tr><th>Visitor</th><th>Company</th><th>Visit type</th><th>Host</th><th>Since</th><th></th></tr></thead><tbody>
  ${rows.map((v) => `<tr data-testid="onsite-row" data-visit="${v.id}"><td>${esc(v.visitor_name)}</td><td>${esc(v.company || '')}</td><td>${esc(v.type_name)}</td>
    <td>${esc(v.host_name || 'Reception')}</td><td>${hm(v.signed_in_at)}</td>
    <td>${me.role === 'admin' || v.host_id === me.id ? `<form method="post" action="/visits/${v.id}/sign-out"><button class="secondary" data-testid="sign-out">Sign out</button></form>` : ''}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">Nobody is signed in.</td></tr>'}
  </tbody></table>`;
  send(res, 200, layout(ctx, 'On site now', body, '/'));
}, 'person');

// Visitor log: admins see everything; staff see only their own visitors (R9).
function logQuery(ctx, q) {
  const s = settings(db);
  const today = localDate(now(), s.time_zone);
  const from = q.get('from') || addDaysToDate(today, -6);
  const to = q.get('to') || today;
  const where = ['v.signed_in_at >= ?', 'v.signed_in_at < ?'];
  const args = [atLocal(from, '00:00', s.time_zone).toISOString(), atLocal(addDaysToDate(to, 1), '00:00', s.time_zone).toISOString()];
  if (ctx.person.role !== 'admin') { where.push('v.host_id = ?'); args.push(ctx.person.id); }
  if (q.get('q')) { where.push('(v.visitor_name LIKE ? OR v.company LIKE ? OR p.name LIKE ?)'); const l = `%${q.get('q')}%`; args.push(l, l, l); }
  if (q.get('type')) { where.push('v.visit_type_id = ?'); args.push(q.get('type')); }
  const rows = db.prepare(`SELECT v.*, p.name AS host_name, t.name AS type_name FROM visit v JOIN visit_type t ON t.id = v.visit_type_id
    LEFT JOIN person p ON p.id = v.host_id WHERE ${where.join(' AND ')} ORDER BY v.signed_in_at DESC`).all(...args);
  return { rows, from, to };
}
function signatureSummary(visitId) {
  return db.prepare(`SELECT s.*, d.title FROM signature s JOIN document d ON d.id = s.document_id WHERE s.visit_id = ? ORDER BY s.signed_at`).all(visitId);
}
route('GET', '/log', (req, res, ctx) => {
  const { rows, from, to } = logQuery(ctx, ctx.query);
  const types = db.prepare('SELECT * FROM visit_type ORDER BY name').all();
  const body = `<h1>Visitor log <span class="count" data-testid="log-count">${rows.length} visits</span></h1>
  <form class="row card" method="get" action="/log" data-testid="log-filter">
    <label>Search<br><input name="q" value="${esc(ctx.query.get('q') || '')}" placeholder="Name, company or host" data-testid="log-q"></label>
    <label>From<br><input type="date" name="from" value="${from}" data-testid="log-from"></label>
    <label>To<br><input type="date" name="to" value="${to}" data-testid="log-to"></label>
    <label>Visit type<br><select name="type"><option value="">All</option>${types.map((t) => `<option value="${t.id}" ${ctx.query.get('type') === t.id ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select></label>
    <button>Filter</button>${ctx.person.role === 'admin' ? `<a class="btn secondary" data-testid="export" href="/log/export.csv?from=${from}&to=${to}">Export CSV</a>` : ''}
  </form>
  <table data-testid="log"><thead><tr><th>Date</th><th>Visitor</th><th>Company</th><th>Email</th><th>Type</th><th>Host</th><th>In</th><th>Out</th><th>Signed</th></tr></thead><tbody>
  ${rows.map((v) => `<tr data-testid="log-row" data-visit="${v.id}"><td>${localDate(v.signed_in_at, settings(db).time_zone)}</td><td><a href="/visits/${v.id}">${esc(v.visitor_name)}</a></td><td>${esc(v.company || '')}</td><td>${esc(v.visitor_email || '')}</td>
  <td>${esc(v.type_name)}</td><td>${esc(v.host_name || 'Reception')}</td><td>${hm(v.signed_in_at)}</td><td>${v.signed_out_at ? `${hm(v.signed_out_at)} <span class="muted">(${v.sign_out_method})</span>` : '<span class="pill arrived">on site</span>'}</td>
  <td>${signatureSummary(v.id).map((s) => `${esc(s.title)} v${s.version}`).join(', ')}</td></tr>`).join('') || '<tr><td colspan="9" class="muted">No visits in this range.</td></tr>'}
  </tbody></table>`;
  send(res, 200, layout(ctx, 'Visitor log', body, '/log'));
}, 'person');

route('GET', /^\/visits\/([\w]+)$/, (req, res, ctx, [vid]) => {
  const v = db.prepare(`SELECT v.*, p.name AS host_name, t.name AS type_name FROM visit v JOIN visit_type t ON t.id = v.visit_type_id LEFT JOIN person p ON p.id = v.host_id WHERE v.id = ?`).get(vid);
  if (!v) return send(res, 404, layout(ctx, 'Not found', '<h1>Not found</h1>'));
  if (ctx.person.role !== 'admin' && v.host_id !== ctx.person.id) return forbidden(res, ctx);
  const sigs = signatureSummary(vid);
  const body = `<h1 data-testid="visit-name">${esc(v.visitor_name)}</h1>
  <div class="card"><table><tbody>
   <tr><th>Company</th><td data-testid="visit-company">${esc(v.company || '')}</td></tr><tr><th>Email</th><td data-testid="visit-email">${esc(v.visitor_email || '')}</td></tr>
   <tr><th>Visit type</th><td>${esc(v.type_name)}</td></tr><tr><th>Host</th><td>${esc(v.host_name || 'Reception')}</td></tr>
   <tr><th>Signed in</th><td>${fmtLocal(v.signed_in_at)}</td></tr><tr><th>Signed out</th><td data-testid="visit-out">${v.signed_out_at ? `${fmtLocal(v.signed_out_at)} (${v.sign_out_method})` : 'On site'}</td></tr>
   ${ctx.person.role === 'admin' ? `<tr><th>Badge code</th><td data-testid="badge-code">${esc(v.badge_code)}</td></tr>` : ''}
   ${v.anonymized_at ? `<tr><th>Anonymised</th><td data-testid="anonymized">${fmtLocal(v.anonymized_at)}</td></tr>` : ''}
  </tbody></table><p><a class="btn secondary" href="/badge/${v.id}" data-testid="badge-link">Badge</a></p></div>
  <h2>Signatures</h2>${sigs.map((s) => {
    const dv = db.prepare('SELECT * FROM document_version WHERE document_id = ? AND version = ?').get(s.document_id, s.version);
    return `<div class="card" data-testid="signature"><p><strong data-testid="signature-doc">${esc(s.title)}, version ${s.version}</strong>, signed ${fmtLocal(s.signed_at)} by typing <strong data-testid="typed-name">${esc(s.typed_name || '(cleared)')}</strong></p>
    <div class="doc" data-testid="signed-text">${md(dv?.body)}</div></div>`;
  }).join('') || '<p class="muted">No documents signed.</p>'}`;
  send(res, 200, layout(ctx, v.visitor_name, body, '/log'));
}, 'person');

// ---------- admin screens ----------
route('GET', '/visit-types', (req, res, ctx) => {
  const docs = db.prepare('SELECT * FROM document ORDER BY title').all();
  const types = db.prepare('SELECT * FROM visit_type ORDER BY name').all();
  const docOpts = (sel) => `<option value="">No document</option>${docs.map((d) => `<option value="${d.id}" ${sel === d.id ? 'selected' : ''}>${esc(d.title)}</option>`).join('')}`;
  const row = (t) => `<tr><form method="post" action="/visit-types/${t.id}"><td><input name="name" value="${esc(t.name)}"></td>
    <td><input type="checkbox" name="requires_host" ${t.requires_host ? 'checked' : ''}></td><td><select name="document_id">${docOpts(t.document_id)}</select></td>
    <td><input type="checkbox" name="prints_badge" ${t.prints_badge ? 'checked' : ''}></td><td><input type="checkbox" name="asks_company" ${t.asks_company ? 'checked' : ''}></td>
    <td><input type="checkbox" name="active" ${t.active ? 'checked' : ''}></td><td><button class="secondary">Save</button></td></form></tr>`;
  const body = `<h1>Visit types</h1><table data-testid="visit-types"><thead><tr><th>Name</th><th>Needs host</th><th>Document</th><th>Badge</th><th>Asks company</th><th>Active</th><th></th></tr></thead>
  <tbody>${types.map(row).join('')}${row({ id: 'new', name: '', requires_host: 1, document_id: '', prints_badge: 1, asks_company: 1, active: 1 })}</tbody></table>`;
  send(res, 200, layout(ctx, 'Visit types', body, '/visit-types'));
}, 'admin');
route('POST', /^\/visit-types\/([\w]+)$/, async (req, res, ctx, [tid]) => {
  const b = await readBody(req);
  if (!b.name?.trim()) return redirect(res, '/visit-types');
  const vals = [b.name.trim(), b.requires_host ? 1 : 0, b.document_id || null, b.prints_badge ? 1 : 0, b.asks_company ? 1 : 0, b.active ? 1 : 0];
  if (tid === 'new') { const nid = id('vt'); db.prepare('INSERT INTO visit_type VALUES (?,?,?,?,?,?,?)').run(nid, ...vals); logEvent(db, ctx.actor, 'visit_type.created', { id: nid, name: vals[0] }); }
  else { db.prepare('UPDATE visit_type SET name=?, requires_host=?, document_id=?, prints_badge=?, asks_company=?, active=? WHERE id = ?').run(...vals, tid); logEvent(db, ctx.actor, 'visit_type.updated', { id: tid }); }
  redirect(res, '/visit-types');
}, 'admin');

route('GET', '/documents', (req, res, ctx) => {
  const docs = db.prepare('SELECT * FROM document ORDER BY title').all();
  const body = `<h1>Documents</h1><table data-testid="documents"><thead><tr><th>Title</th><th>Active version</th><th>Re-sign after</th><th>Versions</th></tr></thead><tbody>
  ${docs.map((d) => `<tr><td><a href="/documents/${d.id}">${esc(d.title)}</a></td><td data-testid="active-version">${d.active_version}</td><td>${d.re_sign_after_days} days</td>
  <td>${db.prepare('SELECT COUNT(*) AS n FROM document_version WHERE document_id = ?').get(d.id).n}</td></tr>`).join('')}</tbody></table>
  <h2>New document</h2><form class="stack card" method="post" action="/documents/new"><label>Title</label><input name="title" required><label>Re-sign after (days)</label><input name="re_sign_after_days" type="number" value="365"><label>Text (Markdown)</label><textarea name="body" required></textarea><p><button>Publish version 1</button></p></form>`;
  send(res, 200, layout(ctx, 'Documents', body, '/documents'));
}, 'admin');
route('GET', /^\/documents\/([\w]+)$/, (req, res, ctx, [did]) => {
  const d = db.prepare('SELECT * FROM document WHERE id = ?').get(did);
  if (!d) return send(res, 404, layout(ctx, 'Not found', '<h1>Not found</h1>'));
  const versions = db.prepare('SELECT * FROM document_version WHERE document_id = ? ORDER BY version DESC').all(did);
  const active = versions.find((v) => v.version === d.active_version);
  const body = `<h1>${esc(d.title)} <span class="count" data-testid="doc-active">Version ${d.active_version} active</span></h1>
  <form class="stack card" method="post" action="/documents/${d.id}/publish"><p class="muted">Publishing creates a new version and makes it active. Earlier versions are kept unchanged.</p>
  <label>Re-sign after (days)</label><input name="re_sign_after_days" type="number" value="${d.re_sign_after_days}">
  <label for="body">Text (Markdown)</label><textarea id="body" name="body" data-testid="doc-body">${esc(active?.body)}</textarea><p><button data-testid="publish">Publish new version</button></p></form>
  <h2>Versions</h2>${versions.map((v) => `<details class="card" data-testid="doc-version" ${v.version === d.active_version ? 'open' : ''}><summary>Version ${v.version}, published ${fmtLocal(v.published_at)}${v.version === d.active_version ? ' (active)' : ''}</summary><div class="doc">${md(v.body)}</div></details>`).join('')}`;
  send(res, 200, layout(ctx, d.title, body, '/documents'));
}, 'admin');
route('POST', '/documents/new', async (req, res, ctx) => {
  const b = await readBody(req);
  if (!b.title?.trim() || !b.body?.trim()) return redirect(res, '/documents');
  const did = id('doc');
  db.prepare('INSERT INTO document VALUES (?,?,1,?)').run(did, b.title.trim(), Number(b.re_sign_after_days) || 365);
  db.prepare('INSERT INTO document_version VALUES (?,?,?,?)').run(did, 1, b.body, now().toISOString());
  logEvent(db, ctx.actor, 'document.published', { document_id: did, version: 1 });
  redirect(res, `/documents/${did}`);
}, 'admin');
route('POST', /^\/documents\/([\w]+)\/publish$/, async (req, res, ctx, [did]) => {
  const b = await readBody(req);
  const d = db.prepare('SELECT * FROM document WHERE id = ?').get(did);
  if (!d || !b.body?.trim()) return redirect(res, '/documents');
  const next = db.prepare('SELECT MAX(version) AS v FROM document_version WHERE document_id = ?').get(did).v + 1;
  db.prepare('INSERT INTO document_version VALUES (?,?,?,?)').run(did, next, b.body, now().toISOString());
  db.prepare('UPDATE document SET active_version = ?, re_sign_after_days = ? WHERE id = ?').run(next, Number(b.re_sign_after_days) || d.re_sign_after_days, did);
  logEvent(db, ctx.actor, 'document.published', { document_id: did, version: next });
  redirect(res, `/documents/${did}`);
}, 'admin');

route('GET', '/staff', (req, res, ctx) => {
  const body = `<h1>Staff directory</h1><table data-testid="staff"><thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Active</th><th></th></tr></thead><tbody>
  ${[...people(), { id: 'new', name: '', email: '', role: 'staff', active: 1 }].map((p) => `<tr><form method="post" action="/staff/${p.id}"><td><input name="name" value="${esc(p.name)}" placeholder="New person"></td><td><input name="email" value="${esc(p.email)}"></td>
  <td><select name="role"><option ${p.role === 'staff' ? 'selected' : ''}>staff</option><option ${p.role === 'admin' ? 'selected' : ''}>admin</option></select></td>
  <td><input type="checkbox" name="active" ${p.active ? 'checked' : ''}></td><td><button class="secondary">${p.id === 'new' ? 'Add' : 'Save'}</button></td></form></tr>`).join('')}</tbody></table>`;
  send(res, 200, layout(ctx, 'Staff directory', body, '/staff'));
}, 'admin');
route('POST', /^\/staff\/([\w]+)$/, async (req, res, ctx, [pid]) => {
  const b = await readBody(req);
  const email = (b.email || '').trim().toLowerCase();
  if (!b.name?.trim() || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { ctx.error = 'Name and a valid email are required.'; return redirect(res, '/staff'); }
  const role = b.role === 'admin' ? 'admin' : 'staff';
  try {
    if (pid === 'new') { const nid = id('per'); db.prepare('INSERT INTO person VALUES (?,?,?,?,?)').run(nid, b.name.trim(), email, role, b.active ? 1 : 0); logEvent(db, ctx.actor, 'person.created', { id: nid }); }
    else { db.prepare('UPDATE person SET name=?, email=?, role=?, active=? WHERE id = ?').run(b.name.trim(), email, role, b.active ? 1 : 0, pid); logEvent(db, ctx.actor, 'person.updated', { id: pid, active: !!b.active }); }
  } catch { /* duplicate email */ }
  redirect(res, '/staff');
}, 'admin');

route('GET', '/devices', (req, res, ctx) => {
  const devs = db.prepare('SELECT * FROM device ORDER BY name').all();
  const shown = ctx.query.get('token');
  const body = `<h1>Devices</h1>${shown ? `<div class="flash">Open this link once on the tablet: <code data-testid="kiosk-link">/kiosk?token=${esc(shown)}</code>. It is not shown again.</div>` : ''}
  <table data-testid="devices"><thead><tr><th>Name</th><th>Active</th><th></th></tr></thead><tbody>
  ${devs.map((d) => `<tr><td>${esc(d.name)}</td><td>${d.active ? 'Yes' : 'No'}</td><td><form method="post" action="/devices/${d.id}/toggle" style="display:inline"><button class="secondary">${d.active ? 'Deactivate' : 'Activate'}</button></form>
  <form method="post" action="/devices/${d.id}/token" style="display:inline"><button class="secondary">New sign-in link</button></form></td></tr>`).join('')}</tbody></table>
  <h2>Add a kiosk device</h2><form class="row card" method="post" action="/devices/new"><input name="name" placeholder="Reception iPad" required><button>Add device</button></form>`;
  send(res, 200, layout(ctx, 'Devices', body, '/devices'));
}, 'admin');
route('POST', '/devices/new', async (req, res, ctx) => {
  const b = await readBody(req); const tok = secret(32); const did = id('dev');
  db.prepare('INSERT INTO device VALUES (?,?,?,1)').run(did, (b.name || 'Kiosk').trim(), tok);
  logEvent(db, ctx.actor, 'device.created', { id: did });
  redirect(res, `/devices?token=${tok}`);
}, 'admin');
route('POST', /^\/devices\/([\w]+)\/toggle$/, (req, res, ctx, [did]) => {
  db.prepare('UPDATE device SET active = 1 - active WHERE id = ?').run(did);
  db.prepare("DELETE FROM session WHERE kind = 'device' AND subject_id = ?").run(did);
  logEvent(db, ctx.actor, 'device.toggled', { id: did }); redirect(res, '/devices');
}, 'admin');
route('POST', /^\/devices\/([\w]+)\/token$/, (req, res, ctx, [did]) => {
  const tok = secret(32); db.prepare('UPDATE device SET token = ? WHERE id = ?').run(tok, did);
  db.prepare("DELETE FROM session WHERE kind = 'device' AND subject_id = ?").run(did);
  logEvent(db, ctx.actor, 'device.token_rotated', { id: did }); redirect(res, `/devices?token=${tok}`);
}, 'admin');

const SETTINGS_FIELDS = ['office_name', 'address', 'time_zone', 'retention_days', 'auto_sign_out_time', 'privacy_notice', 'reception_email', 'badge_size'];
route('GET', '/settings', (req, res, ctx) => {
  const s = settings(db);
  const body = `<h1>Settings</h1><form class="stack card" method="post" action="/settings" style="max-width:640px" data-testid="settings">
  ${SETTINGS_FIELDS.map((f) => `<label for="${f}">${f.replace(/_/g, ' ')}</label>${f === 'privacy_notice' ? `<textarea id="${f}" name="${f}" style="min-height:80px">${esc(s[f])}</textarea>` : `<input id="${f}" name="${f}" value="${esc(s[f])}" style="width:100%">`}`).join('')}
  <label for="slack">Slack incoming webhook URL (secret)</label><input id="slack" name="slack_webhook_url" placeholder="${s.slack_webhook_url ? 'Set (leave blank to keep)' : 'Not set'}" style="width:100%">
  <p><button>Save settings</button></p></form>`;
  send(res, 200, layout(ctx, 'Settings', body, '/settings'));
}, 'admin');
route('POST', '/settings', async (req, res, ctx) => {
  const b = await readBody(req);
  const s = settings(db);
  const v = Object.fromEntries(SETTINGS_FIELDS.map((f) => [f, b[f] ?? s[f]]));
  v.retention_days = Math.max(1, Number(v.retention_days) || 90);
  if (!/^\d{2}:\d{2}$/.test(v.auto_sign_out_time)) v.auto_sign_out_time = s.auto_sign_out_time;
  try { new Intl.DateTimeFormat('en-US', { timeZone: v.time_zone }); } catch { v.time_zone = s.time_zone; }
  db.prepare(`UPDATE settings SET ${SETTINGS_FIELDS.map((f) => `${f} = ?`).join(', ')} WHERE id = 1`).run(...SETTINGS_FIELDS.map((f) => v[f]));
  if (b.slack_webhook_url) db.prepare('UPDATE settings SET slack_webhook_url = ? WHERE id = 1').run(b.slack_webhook_url.trim());
  logEvent(db, ctx.actor, 'settings.updated', { fields: SETTINGS_FIELDS });
  redirect(res, '/settings');
}, 'admin');

route('GET', '/events', (req, res, ctx) => {
  const evs = db.prepare('SELECT * FROM event ORDER BY at DESC, rowid DESC LIMIT 300').all();
  const body = `<h1>Events</h1><p class="muted">Append-only. Every change writes one.</p><table data-testid="events"><thead><tr><th>When</th><th>Actor</th><th>Event</th><th>Data</th></tr></thead><tbody>
  ${evs.map((e) => `<tr data-testid="event-row"><td>${fmtLocal(e.at)}</td><td>${esc(e.actor)}</td><td>${esc(e.type)}</td><td class="muted">${esc(e.data)}</td></tr>`).join('')}</tbody></table>`;
  send(res, 200, layout(ctx, 'Events', body, '/events'));
}, 'admin');

route('GET', '/outbox', (req, res, ctx) => {
  const rows = db.prepare('SELECT * FROM notification ORDER BY at DESC, rowid DESC').all();
  const body = `<h1>Outbox <span class="count">${rows.length} emails</span></h1><p class="muted">No email provider is configured, so emails are logged, not sent.</p>
  ${rows.map((n) => `<details class="card" data-testid="outbox-row" data-to="${esc(n.to_email)}" data-kind="${esc(n.kind)}"><summary><strong>${esc(n.subject)}</strong> → <span data-testid="outbox-to">${esc(n.to_email)}</span>
  <span class="muted">${fmtLocal(n.at)} · ${esc(n.kind)} · <span class="pill">${esc(n.status)}</span></span></summary>
  <div class="doc" data-testid="outbox-body">${n.body.startsWith('<div') ? n.body : `<pre style="white-space:pre-wrap;font:inherit">${esc(n.body)}</pre>`}</div></details>`).join('') || '<p class="muted">The outbox is empty.</p>'}`;
  send(res, 200, layout(ctx, 'Outbox', body, '/outbox'));
}, 'admin');

// Later phases register more routes.
kiosk.register?.({ route, db, readBody, send, json, redirect, layout, forbidden, startSession, hm, fmtLocal, DEV });
privacy.register({ route, db, readBody, send, layout, redirect, hm });
flows.register?.({ route, db, readBody, send, json, redirect, layout, forbidden, startSession, hm, fmtLocal, DEV, personName, typeName });

// ---------- dispatch with access control (R8, R9) ----------
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    const session = currentSession(req);
    const ctx = { session, query: url.searchParams, person: session?.person, device: session?.device,
      actor: session?.person ? `person:${session.person.name}` : session?.device ? `device:${session.device.name}` : 'anonymous',
      wantsJson: url.pathname.startsWith('/api/') || (req.headers.accept || '').includes('application/json') };
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = typeof r.pattern === 'string' ? (r.pattern === url.pathname ? [] : null) : url.pathname.match(r.pattern)?.slice(1);
      if (!m) continue;
      const need = r.need;
      if (need === 'person' || need === 'admin') {
        if (session?.kind === 'device') return forbidden(res, ctx, 'This device can only use the kiosk.');
        if (!session) return ctx.wantsJson ? json(res, 401, { error: 'Sign in first.' }) : redirect(res, '/signin');
        if (need === 'admin' && session.person.role !== 'admin') return forbidden(res, ctx, 'Only admins can open this page.');
      }
      if (need === 'device' && session?.kind !== 'device') return forbidden(res, ctx, 'Only a kiosk device can do this.');
      if (need === 'device-or-person' && !session) return ctx.wantsJson ? json(res, 401, { error: 'Sign in first.' }) : redirect(res, '/signin');
      return await r.handler(req, res, ctx, m);
    }
    if (session?.kind === 'device') return forbidden(res, ctx, 'This device can only use the kiosk.');
    send(res, 404, layout(ctx, 'Not found', '<h1>Not found</h1>'));
  } catch (e) {
    console.error(e);
    send(res, 500, `<h1>Something went wrong</h1><pre>${esc(e.message)}</pre>`);
  }
});
server.listen(PORT, () => console.log(`Visitor Sign-In on http://localhost:${PORT}`));
export { server };
