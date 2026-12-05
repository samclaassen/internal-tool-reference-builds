import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import QRCode from 'qrcode';
import { openDb, nowIso, today, settings, token, logEvent, queueEmail } from './lib/db.js';
import { seed } from './lib/seed.js';
import { h, layout, DEV } from './lib/html.js';
import { UserError, createRequest, listTab, getWo, woRows, overdueDays, TABS, money, assetHistory, statusUrl } from './lib/core.js';
import { dowDate, shortDate, addDays, diffDays, isYmd, localDateOf } from './lib/dates.js';

export const PORT = Number(process.env.PORT || 4101);
const DATA = process.env.DATA_DIR || path.resolve('data');
fs.mkdirSync(path.join(DATA, 'photos'), { recursive: true });
export const db = openDb(path.join(DATA, 'app.db'));
if (!db.prepare('SELECT 1 FROM settings').get()) seed(db);

export const routes = [];
export const route = (method, pattern, handler) => routes.push([method, new RegExp('^' + pattern + '$'), handler]);

// ---------- helpers ----------
export function currentUser(req) {
  const sid = (req.headers.cookie || '').split(/;\s*/).find(c => c.startsWith('sid='))?.slice(4);
  if (!sid) return null;
  return db.prepare('SELECT p.* FROM session s JOIN person p ON p.id = s.person_id WHERE s.token = ? AND p.active = 1').get(sid) || null;
}
export function send(res, status, body, headers = {}) { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', ...headers }); res.end(body); }
export const json = (res, status, obj) => send(res, status, JSON.stringify(obj), { 'content-type': 'application/json' });
export const redirect = (res, to, headers = {}) => send(res, 303, '', { location: to, ...headers });
export function page(res, req, opts, status = 200) { send(res, status, layout({ ...opts, me: req.me, devBar: devBar(req) })); }
const wantsJson = (req) => req.url.startsWith('/api/') || (req.headers.accept || '').includes('application/json') && !(req.headers.accept || '').includes('text/html');

// Every staff route goes through this: signed-out pages redirect to sign-in, direct requests get 401, wrong role gets 403.
export function requireStaff(req, res, role) {
  if (!req.me) {
    if (req.method === 'GET' && !wantsJson(req)) redirect(res, '/signin?next=' + encodeURIComponent(req.url));
    else json(res, 401, { error: 'Sign in required.' });
    return false;
  }
  if (role === 'admin' && req.me.role !== 'admin') {
    if (wantsJson(req) || req.method !== 'GET') json(res, 403, { error: 'Only admins can do that.' });
    else page(res, req, { title: 'Not allowed', body: '<div class="err">Only admins can see this page.</div>' }, 403);
    return false;
  }
  return true;
}

export async function readForm(req) {
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > 60 * 1024 * 1024) throw new UserError('Upload too large.', 413); chunks.push(c); }
  const body = Buffer.concat(chunks);
  const ct = req.headers['content-type'] || '';
  if (!ct) return { fields: {}, files: [] };
  if (ct.includes('application/json')) return { fields: JSON.parse(body.toString() || '{}'), files: [] };
  const fd = await new Request('http://local/', { method: 'POST', headers: { 'content-type': ct }, body }).formData();
  const fields = {}; const files = [];
  for (const [k, v] of fd.entries()) {
    if (typeof v === 'string') fields[k] = v;
    else if (v.size > 0) files.push({ field: k, name: v.name, type: v.type, size: v.size, data: Buffer.from(await v.arrayBuffer()) });
  }
  return { fields, files };
}
// Photos: up to 5, each at most 10 MB, images only.
export function savePhotos(files) {
  const photos = files.filter(f => f.field === 'photos');
  if (photos.length > 5) throw new UserError('Attach at most 5 photos.');
  for (const f of photos) {
    if (f.size > 10 * 1024 * 1024) throw new UserError(`"${f.name}" is larger than 10 MB. Attach a smaller photo.`);
    if (!/^image\//.test(f.type)) throw new UserError(`"${f.name}" is not an image.`);
  }
  return photos.map(f => { const name = crypto.randomBytes(12).toString('hex') + (path.extname(f.name).toLowerCase().replace(/[^.a-z0-9]/g, '') || '.jpg'); fs.writeFileSync(path.join(DATA, 'photos', name), f.data); return name; });
}
export const photoLinks = (list) => JSON.parse(list || '[]').map(p => `<a href="/photos/${h(p)}" target="_blank"><img src="/photos/${h(p)}" alt="Photo" style="height:70px;border-radius:4px;margin:4px 4px 0 0"></a>`).join('');
export const priPill = (p) => `<span class="pill p-${p}">${p[0].toUpperCase() + p.slice(1)}</span>`;
export const statusLabel = (s) => ({ open: 'Open', in_progress: 'In progress', on_hold: 'On hold', done: 'Done', new: 'New', converted: 'Converted', declined: 'Declined' }[s] || s);

function devBar(req) {
  if (!DEV) return '';
  const people = db.prepare('SELECT * FROM person WHERE active = 1 ORDER BY role, name').all();
  const t = today(db);
  const off = db.prepare('SELECT clock_offset_days FROM dev_state').get().clock_offset_days;
  return `<div class="dev noprint" data-testid="dev-bar"><b>Development</b>
  <form method="post" action="/dev/sign-in-as"><select name="person_id" data-testid="sign-in-as"><option value="">Sign in as…</option>${people.map(p => `<option value="${p.id}" ${req.me?.id === p.id ? 'selected' : ''}>${h(p.name)} (${p.role})</option>`).join('')}</select><button>Go</button></form>
  <span>Today: <b data-testid="dev-today">${dowDate(t)}, ${t.slice(0, 4)}</b>${off ? ` (+${off} days)` : ''}</span>
  <form method="post" action="/dev/clock"><input type="date" name="to" data-testid="clock-to" value="${t}"><button>Move clock forward</button></form>
  <form method="post" action="/dev/run-job"><button data-testid="run-job">Run daily job now</button></form>
  <form method="post" action="/dev/reset"><button data-testid="reset-seed" class="sec">Reset to seed data</button></form></div>`;
}

// ---------- sign-in ----------
route('GET', '/', (req, res) => redirect(res, req.me ? '/work-orders' : '/signin'));
route('GET', '/signin', (req, res, m, q) => page(res, req, { title: 'Sign in', body: `<h1>Sign in</h1><div class="card"><form method="post" action="/signin"><input type="hidden" name="next" value="${h(q.get('next') || '/work-orders')}">
  <label for="email">Work email</label><input id="email" name="email" type="email" required placeholder="you@juniperkitchens.example"><p><button>Email me a sign-in link</button></p></form>
  <p class="muted">Reporting a problem? Use the form on the equipment's QR code, or <a href="/r">report a problem</a>.</p></div>` }));
route('POST', '/signin', async (req, res) => {
  const { fields } = await readForm(req);
  const email = String(fields.email || '').trim().toLowerCase();
  const p = db.prepare('SELECT * FROM person WHERE email = ? AND active = 1').get(email);
  if (!p) return page(res, req, { title: 'Sign in', body: `<h1>Sign in</h1><div class="err" data-testid="not-a-person">Ask the operations lead to add you.</div><p><a href="/signin">Back</a></p>` }, 403);
  const t = token();
  db.prepare('INSERT INTO login_token (token, person_id, expires_at) VALUES (?, ?, ?)').run(t, p.id, new Date(Date.now() + 15 * 60000).toISOString());
  queueEmail(db, 'sign_in', p.email, 'Your sign-in link', `Sign in: ${process.env.BASE_URL || 'http://localhost:' + PORT}/signin/${t}?next=${encodeURIComponent(fields.next || '/work-orders')}`);
  page(res, req, { title: 'Check your email', body: `<h1>Check your email</h1><div class="ok">We sent a sign-in link to ${h(email)}.</div>` });
});
route('GET', '/signin/([A-Za-z0-9_-]+)', (req, res, m, q) => {
  const row = db.prepare('SELECT * FROM login_token WHERE token = ? AND used = 0').get(m[1]);
  if (!row || row.expires_at < new Date().toISOString()) return page(res, req, { title: 'Sign in', body: '<div class="err">That sign-in link has expired. <a href="/signin">Get a new one</a>.</div>' }, 400);
  db.prepare('UPDATE login_token SET used = 1 WHERE token = ?').run(m[1]);
  startSession(res, row.person_id, (q.get('next') || '/work-orders').startsWith('/') ? q.get('next') || '/work-orders' : '/work-orders');
});
function startSession(res, personId, to) {
  const t = token(24);
  db.prepare('INSERT INTO session (token, person_id, created_at) VALUES (?, ?, ?)').run(t, personId, nowIso(db));
  redirect(res, to, { 'set-cookie': `sid=${t}; Path=/; HttpOnly; SameSite=Lax` });
}
route('POST', '/signout', (req, res) => redirect(res, '/signin', { 'set-cookie': 'sid=; Path=/; Max-Age=0' }));

// ---------- development controls ----------
if (DEV) {
  route('POST', '/dev/sign-in-as', async (req, res) => {
    const { fields } = await readForm(req);
    const p = db.prepare('SELECT * FROM person WHERE id = ? AND active = 1').get(fields.person_id || '');
    if (!p) return redirect(res, '/signin', { 'set-cookie': 'sid=; Path=/; Max-Age=0' });
    startSession(res, p.id, '/work-orders');
  });
  route('POST', '/dev/clock', async (req, res) => {
    const { fields } = await readForm(req);
    const t = today(db);
    let days = Number(fields.days || 0);
    if (fields.to && isYmd(fields.to)) days = diffDays(t, fields.to);
    if (!(days > 0)) return redirect(res, req.headers.referer || '/work-orders');
    db.prepare('UPDATE dev_state SET clock_offset_days = clock_offset_days + ?').run(days);
    logEvent(db, req.me?.id || 'dev', 'dev.clock_moved', { days });
    redirect(res, req.headers.referer || '/work-orders');
  });
  route('POST', '/dev/reset', (req, res) => { seed(db); redirect(res, '/work-orders', { 'set-cookie': 'sid=; Path=/; Max-Age=0' }); });
}

// ---------- work orders (screens 1 and 2) ----------
const TAB_LABEL = { mine: 'Mine', open: 'Open', overdue: 'Overdue', on_hold: 'On hold', done: 'Done' };
route('GET', '/work-orders', (req, res, m, q) => {
  if (!requireStaff(req, res)) return;
  const tab = TABS.includes(q.get('tab')) ? q.get('tab') : (req.me.role === 'admin' ? 'open' : 'mine');
  const t = today(db);
  const rows = listTab(db, tab, req.me);
  const body = `<h1>Work orders</h1><div class="tabs">${TABS.map(k => `<a href="/work-orders?tab=${k}" class="${k === tab ? 'on' : ''}" data-testid="tab-${k}">${TAB_LABEL[k]}</a>`).join('')}</div>
  ${req.me ? '<p class="noprint"><a href="/work-orders/new">New work order</a></p>' : ''}
  <table data-testid="wo-list"><thead><tr><th>Number</th><th>Title</th><th class="hide-m">Asset / location</th><th>Priority</th><th>Assignee</th><th>Due</th><th>Status</th></tr></thead><tbody>
  ${rows.map(w => { const od = overdueDays(w, t); return `<tr data-testid="wo-row" data-number="${w.number}"><td><a href="/work-orders/${w.number}">${w.number}</a></td><td>${h(w.title)}${w.next_due_flag ? `<div class="flag">${h(w.next_due_flag)}</div>` : ''}</td>
    <td class="hide-m">${h(w.asset_name || '—')}<div class="muted">${h(w.location_name)}</div></td><td>${priPill(w.priority)}</td><td>${h(w.assignee_name || 'Unassigned')}</td>
    <td>${w.status === 'done' ? 'Done ' + shortDate(w.completed_at ? new Intl.DateTimeFormat('en-CA', { timeZone: settings(db).time_zone }).format(new Date(w.completed_at)) : w.due_on) : (w.due_on === t ? 'Today' : dowDate(w.due_on))}${od ? `<div class="overdue" data-testid="overdue">Overdue by ${od} day${od === 1 ? '' : 's'}</div>` : ''}</td><td>${statusLabel(w.status)}</td></tr>`; }).join('') || '<tr><td colspan="7" class="muted">Nothing here.</td></tr>'}
  </tbody></table>`;
  page(res, req, { title: 'Work orders', active: 'wo', body });
});
route('GET', '/api/work-orders', (req, res, m, q) => {
  if (!requireStaff(req, res)) return;
  const list = q.get('tab') === 'all' ? woRows(db) : listTab(db, TABS.includes(q.get('tab')) ? q.get('tab') : 'open', req.me);
  json(res, 200, list.map(w => ({ ...w, created_on: localDateOf(w.created_at, settings(db).time_zone) })));
});
route('GET', '/api/work-orders/(WO-\\d+)', (req, res, m) => {
  if (!requireStaff(req, res)) return;
  const w = getWo(db, m[1]); if (!w) return json(res, 404, { error: 'Not found' });
  json(res, 200, { ...w, checklist: db.prepare('SELECT * FROM checklist_item WHERE work_order_id = ? ORDER BY position').all(w.id) });
});

// ---------- requests (screen 3) ----------
route('GET', '/requests', (req, res, m, q) => {
  if (!requireStaff(req, res)) return;
  const rows = db.prepare(`SELECT r.*, l.name AS location_name, a.name AS asset_name FROM request r JOIN location l ON l.id = r.location_id LEFT JOIN asset a ON a.id = r.asset_id WHERE r.status = 'new' ORDER BY r.created_at`).all();
  const recent = db.prepare(`SELECT r.*, w.number AS wo_number FROM request r LEFT JOIN work_order w ON w.id = r.work_order_id WHERE r.status != 'new' ORDER BY r.created_at DESC LIMIT 15`).all();
  const openWos = db.prepare("SELECT number, title FROM work_order WHERE status != 'done' ORDER BY number").all();
  const people = db.prepare("SELECT * FROM person WHERE active = 1 ORDER BY name").all();
  const body = `<h1>Requests</h1>${q.get('err') ? `<div class="err" data-testid="action-error">${h(q.get('err'))}</div>` : ''}${q.get('msg') ? `<div class="ok" data-testid="action-ok">${h(q.get('msg'))}</div>` : ''}<h2>Waiting for triage</h2>${rows.map(r => `<div class="card" data-testid="request" data-number="${r.number}">
    <b>${r.number}</b> · ${h(r.title)}<div class="muted">${h(r.location_name)}${r.asset_name ? ' · ' + h(r.asset_name) : ''} · from ${h(r.requester_name)} (${h(r.requester_email)})</div>
    ${r.description ? `<p>${h(r.description)}</p>` : ''}${photoLinks(r.photos)}
    ${triageForms ? triageForms(r, openWos, people) : ''}</div>`).join('') || '<p class="muted">No new requests.</p>'}
    <h2>Recently triaged</h2><table><thead><tr><th>Request</th><th>Title</th><th>Status</th><th>Work order</th></tr></thead><tbody>${recent.map(r => `<tr><td>${r.number}</td><td>${h(r.title)}</td><td>${statusLabel(r.status)}${r.decline_reason ? ': ' + h(r.decline_reason) : ''}</td><td>${r.wo_number ? `<a href="/work-orders/${r.wo_number}">${r.wo_number}</a>` : '—'}</td></tr>`).join('')}</tbody></table>`;
  page(res, req, { title: 'Requests', active: 'req', body });
});
export let triageForms = null; export function setTriageForms(fn) { triageForms = fn; }
route('GET', '/api/requests', (req, res) => { if (!requireStaff(req, res)) return; json(res, 200, db.prepare("SELECT id, number, title, status, location_id, asset_id, created_at FROM request ORDER BY number").all()); });

// ---------- public request form and status page (screen 4) ----------
function requestForm(req, res, { location, asset, error, values = {} }, status = 200) {
  const locs = db.prepare('SELECT * FROM location ORDER BY name').all();
  const assets = db.prepare('SELECT a.*, l.name AS location_name FROM asset a JOIN location l ON l.id = a.location_id WHERE a.active = 1 ORDER BY l.name, a.name').all();
  const locId = values.location_id || location?.id || '';
  const assetId = values.asset_id ?? asset?.id ?? '';
  const body = `<h1>Report a problem</h1>${error ? `<div class="err" data-testid="form-error">${h(error)}</div>` : ''}<div class="card">
  <form method="post" action="/r" enctype="multipart/form-data">
  <label for="location_id">Location</label><select id="location_id" name="location_id" required><option value="">Choose…</option>${locs.map(l => `<option value="${l.id}" ${l.id === locId ? 'selected' : ''}>${h(l.name)}</option>`).join('')}</select>
  <label for="asset_id">Equipment (optional)</label><select id="asset_id" name="asset_id"><option value="">Not sure / not listed</option>${assets.filter(a => !locId || a.location_id === locId).map(a => `<option value="${a.id}" ${a.id === assetId ? 'selected' : ''}>${h(a.name)} (${h(a.location_name)})</option>`).join('')}</select>
  <label for="title">What's wrong? (5 to 120 characters)</label><input id="title" name="title" required minlength="5" maxlength="120" value="${h(values.title || '')}">
  <label for="description">Details</label><textarea id="description" name="description">${h(values.description || '')}</textarea>
  <label for="photos">Photos (up to 5, 10 MB each)</label><input id="photos" name="photos" type="file" accept="image/*" multiple>
  <label for="requester_name">Your name</label><input id="requester_name" name="requester_name" required value="${h(values.requester_name || '')}">
  <label for="requester_email">Your email</label><input id="requester_email" name="requester_email" type="email" required value="${h(values.requester_email || '')}">
  <p><button>Send request</button></p></form></div>`;
  page(res, req, { title: 'Report a problem', body }, status);
}
route('GET', '/r', (req, res) => requestForm(req, res, {}));
route('GET', '/r/([A-Za-z0-9_-]+)', (req, res, m) => {
  const location = db.prepare('SELECT * FROM location WHERE id = ?').get(m[1]);
  if (!location) return page(res, req, { title: 'Not found', body: '<div class="err">Location not found.</div>' }, 404);
  requestForm(req, res, { location });
});
route('GET', '/a/([A-Za-z0-9_-]+)', (req, res, m) => {
  const asset = db.prepare('SELECT * FROM asset WHERE qr_code = ?').get(m[1]);
  if (!asset) return page(res, req, { title: 'Not found', body: '<div class="err">Equipment not found.</div>' }, 404);
  if (!asset.active) return page(res, req, { title: 'Out of service', body: `<div class="err" data-testid="out-of-service">This equipment is no longer in service. Report a problem with the location instead.</div><p><a href="/r/${asset.location_id}">Report a problem at this location</a></p>` });
  requestForm(req, res, { location: db.prepare('SELECT * FROM location WHERE id = ?').get(asset.location_id), asset });
});
route('POST', '/r', async (req, res) => {
  let form;
  try {
    form = await readForm(req);
    const photos = savePhotos(form.files);
    const r = createRequest(db, { ...form.fields, photos });
    const url = statusUrl(r);
    page(res, req, { title: 'Request sent', body: `<h1>Thanks, we got it</h1><div class="ok">Your request <b data-testid="request-number">${r.number}</b> was sent. We emailed you a link to follow it.</div>
      <div class="card">Status link: <a data-testid="status-link" href="/s/${r.status_token}">${h(url)}</a></div>` });
  } catch (e) {
    if (!(e instanceof UserError)) throw e;
    const loc = db.prepare('SELECT * FROM location WHERE id = ?').get(form?.fields?.location_id || '');
    requestForm(req, res, { location: loc, error: e.message, values: form?.fields || {} }, e.status);
  }
});
route('GET', '/s/([A-Za-z0-9_-]+)', (req, res, m) => {
  const r = db.prepare('SELECT r.*, l.name AS location_name, a.name AS asset_name FROM request r JOIN location l ON l.id = r.location_id LEFT JOIN asset a ON a.id = r.asset_id WHERE r.status_token = ?').get(m[1]);
  if (!r) return page(res, req, { title: 'Request not found', body: '<h1>Request not found.</h1><p class="muted">Check the link in your email.</p>' }, 404);
  const wo = r.work_order_id ? db.prepare('SELECT * FROM work_order WHERE id = ?').get(r.work_order_id) : null;
  const comments = wo ? db.prepare('SELECT c.*, p.name AS author FROM comment c JOIN person p ON p.id = c.author_id WHERE c.work_order_id = ? AND c.public = 1 ORDER BY c.at').all(wo.id) : [];
  let status = r.status === 'new' ? 'Received, waiting for the maintenance team' : r.status === 'declined' ? 'Declined' : wo.status === 'done' ? 'Fixed' : wo.status === 'on_hold' ? 'On hold' : wo.status === 'in_progress' ? 'Being worked on' : 'Scheduled';
  const body = `<h1 data-testid="status-title">${r.number}: ${h(r.title)}</h1><div class="card"><dl class="kv"><dt>Status</dt><dd data-testid="request-status">${status}</dd><dt>Where</dt><dd>${h(r.location_name)}${r.asset_name ? ' · ' + h(r.asset_name) : ''}</dd>
    ${wo ? `<dt>Work order</dt><dd>${wo.number}${wo.status !== 'done' ? ', due ' + dowDate(wo.due_on) : ''}</dd>` : ''}${r.decline_reason ? `<dt>Reason</dt><dd>${h(r.decline_reason)}</dd>` : ''}${wo?.status === 'done' ? `<dt>What we did</dt><dd>${h(wo.completion_note)}</dd>` : ''}</dl></div>
    ${comments.length ? `<h2>Updates</h2>${comments.map(c => `<div class="card">${h(c.body)}<div class="muted">${h(c.author)}</div>${photoLinks(c.photos)}</div>`).join('')}` : ''}`;
  page(res, req, { title: r.number, body });
});
route('GET', '/photos/([a-f0-9]+\\.[a-z0-9]+)', (req, res, m) => {
  const f = path.join(DATA, 'photos', m[1]);
  if (!fs.existsSync(f)) return send(res, 404, 'Not found');
  send(res, 200, fs.readFileSync(f), { 'content-type': 'image/' + (m[1].endsWith('png') ? 'png' : m[1].endsWith('webp') ? 'webp' : 'jpeg') });
});

// ---------- assets and locations (screen 5) ----------
route('GET', '/assets', (req, res) => {
  if (!requireStaff(req, res)) return;
  const locs = db.prepare('SELECT * FROM location ORDER BY name').all();
  const assets = db.prepare('SELECT * FROM asset ORDER BY name').all();
  const body = `<h1>Assets and locations</h1><p class="noprint"><a href="/assets/labels">Print QR labels</a></p>${locs.map(l => `<h2>${h(l.name)} <span class="muted">${h(l.address)} · request form <a href="/r/${l.id}">/r/${l.id}</a></span></h2>
    <table><thead><tr><th>Asset</th><th>Category</th><th class="hide-m">Make / model</th><th>Status</th></tr></thead><tbody>${assets.filter(a => a.location_id === l.id).map(a => `<tr><td><a href="/assets/${a.id}">${h(a.name)}</a></td><td>${h(a.category)}</td><td class="hide-m">${h(a.make_model)}</td><td>${a.active ? 'In service' : 'Out of service'}</td></tr>`).join('')}</tbody></table>`).join('')}
    ${assetAdmin && req.me.role === 'admin' ? assetAdmin(locs) : ''}`;
  page(res, req, { title: 'Assets', active: 'assets', body });
});
export let assetAdmin = null; export function setAssetAdmin(fn) { assetAdmin = fn; }
const base = () => process.env.BASE_URL || 'http://localhost:' + PORT;
route('GET', '/assets/labels', async (req, res) => {
  if (!requireStaff(req, res)) return;
  const assets = db.prepare('SELECT a.*, l.name AS location_name FROM asset a JOIN location l ON l.id = a.location_id WHERE a.active = 1 ORDER BY l.name, a.name').all();
  const labels = await Promise.all(assets.map(async a => `<div class="qr" data-testid="qr-label">${await QRCode.toString(`${base()}/a/${a.qr_code}`, { type: 'svg', margin: 1 })}<div><b>${h(a.name)}</b></div><div class="muted">${h(a.location_name)} · Scan to report a problem</div><div class="muted" style="font-size:11px;word-break:break-all"><a href="/a/${a.qr_code}" data-testid="qr-link" data-asset="${h(a.name)}">/a/${a.qr_code}</a></div></div>`));
  page(res, req, { title: 'QR labels', active: 'assets', body: `<h1>QR labels</h1><p class="noprint"><button onclick="print()">Print</button></p>${labels.join('')}` });
});
route('GET', '/assets/(a_[a-z0-9_]+)', (req, res, m) => {
  if (!requireStaff(req, res)) return;
  const a = db.prepare('SELECT a.*, l.name AS location_name FROM asset a JOIN location l ON l.id = a.location_id WHERE a.id = ?').get(m[1]);
  if (!a) return page(res, req, { title: 'Not found', body: '<div class="err">Asset not found.</div>' }, 404);
  const hist = assetHistory(db, a.id);
  const body = `<h1>${h(a.name)}</h1><div class="card"><dl class="kv"><dt>Location</dt><dd>${h(a.location_name)}</dd><dt>Category</dt><dd>${h(a.category)}</dd><dt>Make / model</dt><dd>${h(a.make_model)}</dd><dt>Serial</dt><dd>${h(a.serial)}</dd><dt>QR link</dt><dd><a href="/a/${a.qr_code}">/a/${a.qr_code}</a></dd><dt>Status</dt><dd>${a.active ? 'In service' : 'Out of service'}</dd></dl>
    ${assetActions ? assetActions(a, req.me) : ''}</div>
    <h2>History</h2><p><span class="stat"><b data-testid="asset-minutes">${hist.minutes} min</b>total time</span><span class="stat"><b data-testid="asset-parts">${money(hist.parts_cents)}</b>parts cost</span></p>
    <table data-testid="asset-history"><thead><tr><th>Work order</th><th>Title</th><th>Status</th><th>Time</th><th>Parts</th></tr></thead><tbody>${hist.rows.map(w => `<tr data-number="${w.number}"><td><a href="/work-orders/${w.number}">${w.number}</a></td><td>${h(w.title)}</td><td>${statusLabel(w.status)}</td><td>${w.minutes} min</td><td>${money(w.parts_cents)}</td></tr>`).join('')}</tbody></table>`;
  page(res, req, { title: a.name, active: 'assets', body });
});
export let assetActions = null; export function setAssetActions(fn) { assetActions = fn; }

// Work order page; later phases add actions through hooks.
export const woHooks = [];
route('GET', '/work-orders/(WO-\\d+)', (req, res, m, q) => {
  if (!requireStaff(req, res)) return;
  const w = getWo(db, m[1]); if (!w) return page(res, req, { title: 'Not found', body: '<div class="err">Work order not found.</div>' }, 404);
  const t = today(db); const od = overdueDays(w, t);
  const items = db.prepare('SELECT * FROM checklist_item WHERE work_order_id = ? ORDER BY position').all(w.id);
  const comments = db.prepare('SELECT c.*, p.name AS author FROM comment c JOIN person p ON p.id = c.author_id WHERE c.work_order_id = ? ORDER BY c.at').all(w.id);
  const times = db.prepare('SELECT t.*, p.name AS person FROM time_entry t JOIN person p ON p.id = t.person_id WHERE t.work_order_id = ?').all(w.id);
  const parts = db.prepare('SELECT * FROM part_used WHERE work_order_id = ?').all(w.id);
  const hist = w.asset_id ? assetHistory(db, w.asset_id).rows.filter(x => x.id !== w.id).slice(0, 5) : [];
  const reqs = db.prepare('SELECT * FROM request WHERE work_order_id = ?').all(w.id);
  const ctx = { w, items, comments, times, parts, me: req.me, t, msg: q.get('msg'), err: q.get('err') };
  const extra = (slot) => woHooks.filter(x => x.slot === slot).map(x => x.render(ctx)).join('');
  const body = `<p class="noprint"><a href="/work-orders">← Work orders</a></p>${ctx.err ? `<div class="err" data-testid="action-error">${h(ctx.err)}</div>` : ''}${ctx.msg ? `<div class="ok" data-testid="action-ok">${h(ctx.msg)}</div>` : ''}
  <h1><span data-testid="wo-number">${w.number}</span> · ${h(w.title)}</h1>
  <div class="grid"><div class="card"><dl class="kv"><dt>Status</dt><dd data-testid="wo-status">${statusLabel(w.status)}${w.hold_reason && w.status === 'on_hold' ? ` (${h(w.hold_reason)})` : ''}</dd><dt>Priority</dt><dd>${priPill(w.priority)}</dd>
    <dt>Assignee</dt><dd data-testid="wo-assignee">${h(w.assignee_name || 'Unassigned')}</dd><dt>Due</dt><dd data-testid="wo-due">${dowDate(w.due_on)}${od ? ` <span class="overdue">overdue by ${od} day${od === 1 ? '' : 's'}</span>` : ''}</dd>
    <dt>Location</dt><dd>${h(w.location_name)}</dd><dt>Asset</dt><dd>${w.asset_id ? `<a href="/assets/${w.asset_id}">${h(w.asset_name)}</a>` : '—'}</dd>
    ${w.request_number ? `<dt>Requests</dt><dd>${reqs.map(r => `${r.number} (${h(r.requester_name)})`).join(', ')}</dd>` : ''}${w.schedule_title ? `<dt>Schedule</dt><dd>${h(w.schedule_title)}</dd>` : ''}
    ${w.next_due_flag ? `<dt>Flag</dt><dd class="flag" data-testid="next-due-flag">${h(w.next_due_flag)}</dd>` : ''}
    ${w.completion_note ? `<dt>Completion note</dt><dd>${h(w.completion_note)}</dd>` : ''}</dl>${w.description ? `<p data-testid="wo-description">${h(w.description)}</p>` : ''}</div>
    <div class="card">${extra('actions') || '<p class="muted">Read-only.</p>'}</div></div>
  <h2>Checklist</h2>${items.length ? `<table data-testid="checklist"><tbody>${items.map(i => `<tr data-testid="checklist-item" data-label="${h(i.label)}"><td>${h(i.label)}${i.kind === 'number' ? ` <span class="muted">(${i.min} to ${i.max} ${h(i.unit || '')})</span>` : ''}</td>
    <td>${i.na_reason ? `Not applicable: ${h(i.na_reason)}` : i.done ? (i.kind === 'check' ? 'Done' : h(i.value) + (i.kind === 'number' ? ' ' + h(i.unit || '') : '')) : '<span class="muted">Not done</span>'}${i.flagged ? ' <span class="flag" data-testid="flagged">Flagged: out of range</span>' : ''}</td><td>${extra('item:' + i.position) || woHooks.filter(x => x.slot === 'item').map(x => x.render(ctx, i)).join('')}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">No checklist.</p>'}
  <h2>Time and parts</h2><p><span class="stat"><b data-testid="wo-minutes">${w.minutes} minutes</b>time logged</span><span class="stat"><b data-testid="wo-parts">${money(w.parts_cents)}</b>parts cost</span></p>
  <table><tbody>${times.map(t => `<tr><td>${h(t.person)}</td><td>${t.minutes} min</td><td>${h(t.note)}</td></tr>`).join('')}${parts.map(p => `<tr><td>Part: ${h(p.name)}</td><td>${p.quantity} × ${money(p.unit_cost_cents)}</td><td>${money(p.quantity * p.unit_cost_cents)}</td></tr>`).join('') || ''}</tbody></table>${extra('timeparts')}
  <h2>Comments</h2>${comments.map(c => `<div class="card">${h(c.body)}<div class="muted">${h(c.author)} · ${c.public ? 'shown to requester' : 'internal'}</div>${photoLinks(c.photos)}</div>`).join('') || '<p class="muted">No comments.</p>'}${extra('comments')}
  <h2>Asset history</h2>${hist.length ? `<table><tbody>${hist.map(x => `<tr><td><a href="/work-orders/${x.number}">${x.number}</a></td><td>${h(x.title)}</td><td>${statusLabel(x.status)}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">No other work on this asset.</p>'}`;
  page(res, req, { title: w.number, active: 'wo', body });
});

