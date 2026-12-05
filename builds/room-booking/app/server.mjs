import http from 'node:http';
import { URL } from 'node:url';
import { openDb, seed, nowMs, settings, logEvent, id, token } from './lib/db.mjs';
import { parts, localToUtc, iso, ms, addDays, fmtDay, toMin, fromMin, mondayOf, dayShort } from './lib/time.mjs';
import { esc, page, bare } from './lib/ui.mjs';

const PORT = Number(process.env.PORT || 4105);
const DEV = process.env.NODE_ENV !== 'production';
const DB_FILE = process.env.DB_FILE || new URL('./data/app.db', import.meta.url).pathname;
export const CRON_SECRET = process.env.CRON_SECRET || 'dev-cron-secret';
const db = openDb(DB_FILE);
if (!db.prepare('SELECT 1 FROM settings').get()) seed(db);

// ---------- helpers ----------
const routes = [];
const route = (method, pattern, handler) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), handler });

function parseCookies(req) {
  return Object.fromEntries((req.headers.cookie || '').split(';').filter(Boolean).map((c) => { const i = c.indexOf('='); return [c.slice(0, i).trim(), decodeURIComponent(c.slice(i + 1))]; }));
}
async function readBody(req) {
  const chunks = []; for await (const c of req) chunks.push(c);
  const raw = Buffer.concat(chunks).toString();
  if ((req.headers['content-type'] || '').includes('application/json')) { try { return JSON.parse(raw || '{}'); } catch { return {}; } }
  const out = {};
  for (const [k, v] of new URLSearchParams(raw)) { if (k in out) out[k] = [].concat(out[k], v); else out[k] = v; }
  return out;
}
const send = (res, status, body, type = 'text/html; charset=utf-8', headers = {}) => { res.writeHead(status, { 'content-type': type, ...headers }); res.end(body); };
const redirect = (res, to) => { res.writeHead(303, { location: to }); res.end(); };
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
export const refuse = (msg = 'Only the office manager can do that.') => { throw new HttpError(403, msg); };

function currentUser(req) {
  const t = parseCookies(req).sid;
  if (!t) return null;
  return db.prepare('SELECT p.* FROM session s JOIN person p ON p.id = s.person_id WHERE s.token = ? AND p.active = 1').get(t) || null;
}
function requireUser(ctx) { if (!ctx.user) throw new HttpError(401, 'Sign in first.'); return ctx.user; }
function requireAdmin(ctx) { requireUser(ctx); if (ctx.user.role !== 'admin') refuse(); return ctx.user; }

const S = () => settings(db);
const now = () => nowMs(db);
const local = (t) => parts(typeof t === 'string' ? ms(t) : t, S().time_zone);
const today = () => local(now()).date;
const span = (b) => `${local(b.starts_at).time} to ${local(b.ends_at).time}`;

function nav(user) {
  if (!user) return [];
  const n = [['/', 'Day view']];
  for (const extra of NAV_MEMBER) n.push(extra);
  if (user.role === 'admin') for (const extra of NAV_ADMIN) n.push(extra);
  return n;
}
export const NAV_MEMBER = [];
export const NAV_ADMIN = [['/admin/spaces', 'Floors and spaces'], ['/admin/blocks', 'Blocks'], ['/admin/groups', 'Groups'], ['/admin/people', 'People'], ['/admin/settings', 'Settings']];

function devBar(ctx) {
  const people = db.prepare('SELECT id, name, role FROM person WHERE active = 1 ORDER BY role, name').all();
  const n = local(now());
  return `<div class="dev" data-testid="dev-bar"><b>Development</b>
  <form method="post" action="/dev/signin-as"><label style="margin:0">Sign in as</label><select name="person_id" data-testid="signin-as" onchange="this.form.submit()">
    <option value="">—</option>${people.map((p) => `<option value="${p.id}" ${ctx.user?.id === p.id ? 'selected' : ''}>${esc(p.name)}${p.role === 'admin' ? ' (admin)' : ''}</option>`).join('')}</select></form>
  <span data-testid="clock">Clock: ${fmtDay(n.date)} ${n.time}</span>
  <form method="post" action="/dev/clock"><input type="date" name="date" value="${n.date}" data-testid="clock-date"><input type="time" name="time" value="${n.time}" data-testid="clock-time"><button class="secondary" data-testid="clock-set">Move the clock forward</button></form>
  ${DEV_EXTRA.map((f) => f(ctx)).join('')}
  <form method="post" action="/dev/reset" onsubmit="return confirm('Reset all data to the seed?')"><button class="danger" data-testid="reset">Reset to seed data</button></form>
  </div>`;
}
export const DEV_EXTRA = [];

function render(ctx, title, body, current) {
  return page({ title, user: ctx.user, nav: nav(ctx.user), body, dev: DEV, devBar: devBar(ctx), current });
}

// ---------- sign in ----------
route('GET', '/signin', (ctx) => {
  const err = ctx.query.get('error');
  const body = `<div class="card" style="max-width:420px;margin:40px auto"><h1>Sign in</h1>
  ${err ? `<div class="err" role="alert" data-testid="signin-error">${esc(err)}</div>` : ''}
  <p class="muted">Sign in with your company email. (Development: the email is trusted; production uses the platform's sign-in.)</p>
  <form method="post" action="/signin"><label>Email</label><input name="email" type="email" required style="width:100%" data-testid="signin-email"><p><button>Sign in</button></p></form></div>`;
  return render(ctx, 'Sign in', body);
});
route('POST', '/signin', (ctx) => {
  if (!DEV) refuse('Use the company sign-in.');
  const email = String(ctx.body.email || '').trim().toLowerCase();
  const p = db.prepare('SELECT * FROM person WHERE email = ? AND active = 1').get(email);
  if (!p) return redirect(ctx.res, '/signin?error=' + encodeURIComponent('Ask the office manager to add you.'));
  return startSession(ctx, p);
});
function startSession(ctx, p) {
  const t = token();
  db.prepare('INSERT INTO session VALUES (?,?)').run(t, p.id);
  ctx.res.writeHead(303, { location: '/', 'set-cookie': `sid=${t}; Path=/; HttpOnly; SameSite=Lax` });
  ctx.res.end();
}
route('GET', '/signout', (ctx) => { ctx.res.writeHead(303, { location: '/signin', 'set-cookie': 'sid=; Path=/; Max-Age=0' }); ctx.res.end(); });

// ---------- development controls ----------
route('POST', '/dev/signin-as', (ctx) => {
  if (!DEV) refuse('Not available.');
  const p = db.prepare('SELECT * FROM person WHERE id = ? AND active = 1').get(ctx.body.person_id || '');
  if (!p) return redirect(ctx.res, '/signin');
  return startSession(ctx, p);
});
route('POST', '/dev/clock', (ctx) => {
  if (!DEV) refuse('Not available.');
  const target = ctx.body.minutes ? now() + Number(ctx.body.minutes) * 60000 : localToUtc(ctx.body.date, ctx.body.time, S().time_zone);
  const cur = now();
  if (target < cur) return send(ctx.res, 400, render(ctx, 'Clock', `<div class="err" role="alert">The clock only moves forward.</div>`));
  const off = Number(db.prepare('SELECT offset_ms FROM dev_clock').get().offset_ms) + (target - cur);
  db.prepare('UPDATE dev_clock SET offset_ms = ? WHERE id = 1').run(off);
  return redirect(ctx.res, ctx.req.headers.referer ? new URL(ctx.req.headers.referer).pathname + new URL(ctx.req.headers.referer).search : '/');
});
route('POST', '/dev/reset', (ctx) => {
  if (!DEV) refuse('Not available.');
  seed(db);
  ctx.res.writeHead(303, { location: '/signin', 'set-cookie': 'sid=; Path=/; Max-Age=0' }); ctx.res.end();
});

// ---------- day view ----------
export function roomRows({ floorId, minCap, features, date }) {
  let rooms = db.prepare("SELECT s.*, g.name AS group_name FROM space s LEFT JOIN grp g ON g.id = s.restricted_to_group_id WHERE s.kind = 'room' AND s.active = 1 ORDER BY s.name").all();
  if (floorId) rooms = rooms.filter((r) => r.floor_id === floorId);
  if (minCap) rooms = rooms.filter((r) => (r.capacity || 0) >= minCap);
  for (const f of features) rooms = rooms.filter((r) => r.features.split(',').includes(f));
  return rooms;
}
route('GET', '/', (ctx) => {
  requireUser(ctx);
  const s = S();
  const q = ctx.query;
  const date = q.get('date') || today();
  const floors = db.prepare('SELECT * FROM floor ORDER BY position DESC').all();
  const floorId = q.get('floor') || floors[0]?.id;
  const minCap = Number(q.get('capacity') || 0);
  const features = q.getAll('feature');
  const allFeatures = [...new Set(db.prepare("SELECT features FROM space WHERE kind='room'").all().flatMap((r) => r.features.split(',').filter(Boolean)))].sort();
  const keep = (extra) => { const p = new URLSearchParams(); p.set('date', date); if (minCap) p.set('capacity', minCap); features.forEach((f) => p.append('feature', f)); for (const [k, v] of Object.entries(extra)) p.set(k, v); return '/?' + p; };
  const tabs = floors.map((f) => `<a href="${keep({ floor: f.id })}" class="${f.id === floorId ? 'on' : ''}" data-testid="floor-tab">${esc(f.name)} (${roomRows({ floorId: f.id, minCap, features, date }).length})</a>`).join('');
  const rooms = roomRows({ floorId, minCap, features, date });
  const open = toMin(s.office_open), close = toMin(s.office_close);
  const cols = (close - open) / 15;
  const dayStart = localToUtc(date, s.office_open, s.time_zone);
  const col = (isoT) => Math.max(0, Math.min(cols, Math.round((ms(isoT) - dayStart) / 900000)));
  const nowT = now();
  let grid = `<div class="grid" data-testid="day-grid" style="grid-template-columns:170px repeat(${cols},minmax(16px,1fr))"><div></div>`;
  for (let i = 0; i < cols; i++) grid += `<div class="h" style="grid-column:${i + 2}">${i % 4 === 0 ? fromMin(open + i * 15) : ''}</div>`;
  rooms.forEach((r, ri) => {
    const row = ri + 2;
    grid += `<div class="rn" style="grid-row:${row};grid-column:1" data-testid="room-row" data-room="${esc(r.name)}">${esc(r.name)}<small>${r.capacity} seats${r.features ? ' · ' + esc(r.features.replaceAll(',', ', ')) : ''}${r.group_name ? ' · ' + esc(r.group_name) + ' only' : ''}</small></div>`;
    for (let i = 0; i < cols; i++) {
      const t = fromMin(open + i * 15);
      const slotStart = dayStart + i * 900000;
      const past = slotStart + 900000 <= nowT;
      grid += SLOT_RENDER(r, date, t, past, row, i);
    }
    const bks = db.prepare(`SELECT b.*, COALESCE(p.name, 'the room display') AS person_name FROM booking b LEFT JOIN person p ON p.id = b.person_id
      WHERE b.space_id = ? AND b.status IN ('booked','checked_in','released') AND b.starts_at < ? AND b.ends_at > ? ORDER BY b.starts_at`)
      .all(r.id, iso(dayStart + cols * 900000), iso(dayStart));
    for (const b of bks) {
      const end = b.status === 'released' ? b.released_at : b.ends_at;
      const c1 = col(b.starts_at), c2 = Math.max(c1 + 1, col(end));
      const label = b.status === 'released'
        ? `Released at ${local(b.released_at).time}: ${esc(b.title)}, ${esc(b.person_name)}`
        : `${esc(b.title)}<br>${esc(b.person_name)} · ${span(b)}${b.status === 'checked_in' ? ' · checked in' : ''}`;
      grid += `<div class="bk ${b.status}" style="grid-row:${row};grid-column:${c1 + 2}/${c2 + 2}" data-testid="booking" data-room="${esc(r.name)}" data-status="${b.status}" title="${esc(b.title)}, ${span(b)}, ${esc(b.person_name)}">${label}</div>`;
    }
    const blocks = db.prepare('SELECT * FROM block WHERE space_id = ? AND starts_at < ? AND ends_at > ?').all(r.id, iso(dayStart + cols * 900000), iso(dayStart));
    for (const k of blocks) {
      const c1 = col(k.starts_at), c2 = Math.max(c1 + 1, col(k.ends_at));
      grid += `<div class="bk block" style="grid-row:${row};grid-column:${c1 + 2}/${c2 + 2}" data-testid="block" data-room="${esc(r.name)}">Blocked: ${esc(k.reason)}</div>`;
    }
  });
  grid += '</div>';
  const body = `<h1>Day view · ${fmtDay(date)}</h1>
  <form method="get" action="/" class="row card" data-testid="filters">
    <input type="hidden" name="floor" value="${esc(floorId)}">
    <div><label>Date</label><input type="date" name="date" value="${date}" data-testid="date-picker"></div>
    <div><label>Capacity</label><select name="capacity" data-testid="capacity-filter"><option value="">Any</option>${[2, 4, 6, 8, 10, 12].map((c) => `<option value="${c}" ${minCap === c ? 'selected' : ''}>${c} or more</option>`).join('')}</select></div>
    <div><label>Features</label>${allFeatures.map((f) => `<label style="display:inline;margin-right:10px"><input type="checkbox" name="feature" value="${esc(f)}" ${features.includes(f) ? 'checked' : ''}> ${esc(f)}</label>`).join('')}</div>
    <div><button data-testid="apply-filters">Show</button></div>
  </form>
  <div class="tabs" data-testid="floor-tabs">${tabs}</div>
  ${rooms.length ? grid : '<p class="muted" data-testid="no-rooms">No rooms on this floor match the filters.</p>'}
  ${DAY_EXTRA.map((f) => f(ctx, date)).join('')}`;
  return render(ctx, 'Day view', body, '/');
});
export let SLOT_RENDER = (r, date, t, past, row, i) => `<div class="slot ${past ? 'past' : ''}" style="grid-row:${row};grid-column:${i + 2}"></div>`;
export const setSlotRender = (f) => { SLOT_RENDER = f; };
export const DAY_EXTRA = [];

// ---------- admin: floors and spaces ----------
const groupsOpts = (sel) => `<option value="">Anyone</option>` + db.prepare('SELECT * FROM grp ORDER BY name').all().map((g) => `<option value="${g.id}" ${sel === g.id ? 'selected' : ''}>${esc(g.name)} only</option>`).join('');
route('GET', '/admin/spaces', (ctx) => {
  requireAdmin(ctx);
  const floors = db.prepare('SELECT * FROM floor ORDER BY position').all();
  const spaces = db.prepare('SELECT s.*, f.name AS floor_name, g.name AS group_name FROM space s JOIN floor f ON f.id = s.floor_id LEFT JOIN grp g ON g.id = s.restricted_to_group_id ORDER BY f.position, s.kind DESC, s.name').all();
  const body = `<h1>Floors and spaces</h1>${ctx.flash}
  <div class="card"><h2>Floors</h2><table><tr><th>Floor</th><th>Position</th></tr>${floors.map((f) => `<tr><td>${esc(f.name)}</td><td>${f.position}</td></tr>`).join('')}</table>
  <form method="post" action="/admin/floors" class="row"><div><label>New floor</label><input name="name" required></div><div><label>Position</label><input name="position" type="number" value="${floors.length + 1}"></div><button>Add floor</button></form></div>
  <div class="card"><h2>Spaces</h2><table data-testid="spaces-table"><tr><th>Name</th><th>Floor</th><th>Kind</th><th>Capacity</th><th>Features / zone</th><th>Restricted</th><th>Status</th><th></th></tr>
  ${spaces.map((s) => `<tr><td>${esc(s.name)}</td><td>${esc(s.floor_name)}</td><td>${s.kind}</td><td>${s.capacity ?? ''}</td><td>${esc(s.kind === 'room' ? s.features.replaceAll(',', ', ') : 'Zone ' + s.zone)}</td><td>${esc(s.group_name || '')}</td><td>${s.active ? 'Active' : 'Inactive'}</td><td><a href="/admin/spaces/${s.id}">Edit</a></td></tr>`).join('')}</table>
  <h2>Add a space</h2>${spaceForm({}, floors)}</div>`;
  return render(ctx, 'Floors and spaces', body, '/admin/spaces');
});
function spaceForm(s, floors) {
  return `<form method="post" action="${s.id ? '/admin/spaces/' + s.id : '/admin/spaces'}" class="row">
  <div><label>Name</label><input name="name" value="${esc(s.name)}" required></div>
  <div><label>Floor</label><select name="floor_id">${floors.map((f) => `<option value="${f.id}" ${s.floor_id === f.id ? 'selected' : ''}>${esc(f.name)}</option>`).join('')}</select></div>
  <div><label>Kind</label><select name="kind"><option value="room" ${s.kind === 'room' ? 'selected' : ''}>Room</option><option value="desk" ${s.kind === 'desk' ? 'selected' : ''}>Desk</option></select></div>
  <div><label>Capacity</label><input name="capacity" type="number" min="1" value="${s.capacity ?? ''}" style="width:80px"></div>
  <div><label>Features (comma separated)</label><input name="features" value="${esc(s.features || '')}"></div>
  <div><label>Zone (desks)</label><input name="zone" value="${esc(s.zone || '')}" style="width:70px"></div>
  <div><label>Who may book</label><select name="restricted_to_group_id">${groupsOpts(s.restricted_to_group_id)}</select></div>
  ${s.id ? `<div><label>Status</label><select name="active"><option value="1" ${s.active ? 'selected' : ''}>Active</option><option value="0" ${!s.active ? 'selected' : ''}>Inactive</option></select></div>` : ''}
  <button>${s.id ? 'Save' : 'Add space'}</button></form>`;
}
route('POST', '/admin/floors', (ctx) => {
  const u = requireAdmin(ctx);
  const fid = id('f_');
  db.prepare('INSERT INTO floor VALUES (?,?,?)').run(fid, String(ctx.body.name).trim(), Number(ctx.body.position || 0));
  logEvent(db, u.id, 'floor.created', { id: fid, name: ctx.body.name }, now());
  return redirect(ctx.res, '/admin/spaces');
});
function spaceFields(b) {
  const kind = b.kind === 'desk' ? 'desk' : 'room';
  return {
    name: String(b.name || '').trim(), floor_id: b.floor_id, kind,
    capacity: kind === 'room' ? Number(b.capacity || 1) : null,
    features: kind === 'room' ? String(b.features || '').split(',').map((x) => x.trim()).filter(Boolean).join(',') : '',
    zone: kind === 'desk' ? String(b.zone || '').trim() : null,
    restricted_to_group_id: b.restricted_to_group_id || null,
  };
}
route('POST', '/admin/spaces', (ctx) => {
  const u = requireAdmin(ctx);
  const f = spaceFields(ctx.body);
  const sid = id('s_');
  try {
    db.prepare('INSERT INTO space (id, floor_id, kind, name, capacity, features, zone, restricted_to_group_id, display_token, active) VALUES (?,?,?,?,?,?,?,?,?,1)')
      .run(sid, f.floor_id, f.kind, f.name, f.capacity, f.features, f.zone, f.restricted_to_group_id, f.kind === 'room' ? token() : null);
  } catch (e) { return send(ctx.res, 400, render(ctx, 'Spaces', `<div class="err" role="alert">${esc(/UNIQUE/.test(e.message) ? 'A space with that name already exists.' : e.message)}</div><a href="/admin/spaces">Back</a>`)); }
  logEvent(db, u.id, 'space.created', { id: sid, ...f }, now());
  return redirect(ctx.res, '/admin/spaces');
});
route('GET', '/admin/spaces/:id', (ctx) => {
  requireAdmin(ctx);
  const s = db.prepare('SELECT * FROM space WHERE id = ?').get(ctx.params.id);
  if (!s) throw new HttpError(404, 'No such space.');
  const floors = db.prepare('SELECT * FROM floor ORDER BY position').all();
  return render(ctx, 'Edit space', `<h1>Edit ${esc(s.name)}</h1>${ctx.flash}<div class="card">${spaceForm(s, floors)}</div>${SPACE_EXTRA.map((f) => f(ctx, s)).join('')}`, '/admin/spaces');
});
export const SPACE_EXTRA = [];
export function futureBookings(where, ...args) {
  return db.prepare(`SELECT b.*, COALESCE(p.name, 'the room display') AS person_name, p.email, s.name AS space_name FROM booking b LEFT JOIN person p ON p.id = b.person_id JOIN space s ON s.id = b.space_id
    WHERE ${where} AND b.status IN ('booked','checked_in') AND b.ends_at > ? ORDER BY b.starts_at`).all(...args, iso(now()));
}
route('POST', '/admin/spaces/:id', (ctx) => {
  const u = requireAdmin(ctx);
  const s = db.prepare('SELECT * FROM space WHERE id = ?').get(ctx.params.id);
  if (!s) throw new HttpError(404, 'No such space.');
  const f = spaceFields({ ...s, ...ctx.body });
  const active = ctx.body.active === undefined ? s.active : Number(ctx.body.active);
  if (s.active && !active) {
    const fut = futureBookings('b.space_id = ?', s.id);
    if (fut.length) {
      return send(ctx.res, 409, render(ctx, 'Edit space', `<h1>${esc(s.name)} has future bookings</h1>
      <div class="err" role="alert" data-testid="deactivate-refused">Cancel these ${fut.length} future bookings before deactivating ${esc(s.name)}:</div>
      <table>${fut.map((b) => `<tr><td>${fmtDay(local(b.starts_at).date)}</td><td>${span(b)}</td><td>${esc(b.title)}</td><td>${esc(b.person_name)}</td></tr>`).join('')}</table>
      ${CANCEL_FUTURE_BUTTON(s)}<p><a href="/admin/spaces/${s.id}">Back</a></p>`));
    }
  }
  try {
    db.prepare('UPDATE space SET name=?, floor_id=?, kind=?, capacity=?, features=?, zone=?, restricted_to_group_id=?, active=?, display_token=COALESCE(display_token, ?) WHERE id=?')
      .run(f.name, f.floor_id, f.kind, f.capacity, f.features, f.zone, f.restricted_to_group_id, active, f.kind === 'room' ? token() : null, s.id);
  } catch (e) { return send(ctx.res, 400, render(ctx, 'Spaces', `<div class="err" role="alert">${esc(e.message)}</div>`)); }
  logEvent(db, u.id, 'space.updated', { id: s.id, ...f, active }, now());
  return redirect(ctx.res, '/admin/spaces?saved=1');
});
export let CANCEL_FUTURE_BUTTON = () => '';
export const setCancelFutureButton = (f) => { CANCEL_FUTURE_BUTTON = f; };

// ---------- admin: blocks ----------
route('GET', '/admin/blocks', (ctx) => {
  requireAdmin(ctx);
  const blocks = db.prepare('SELECT k.*, s.name AS space_name FROM block k JOIN space s ON s.id = k.space_id ORDER BY k.starts_at').all();
  const spaces = db.prepare("SELECT * FROM space WHERE active = 1 ORDER BY kind DESC, name").all();
  const body = `<h1>Blocks</h1>${ctx.flash}
  <div class="card"><table data-testid="blocks-table"><tr><th>Space</th><th>From</th><th>To</th><th>Reason</th><th></th></tr>
  ${blocks.map((k) => `<tr><td>${esc(k.space_name)}</td><td>${fmtDay(local(k.starts_at).date)} ${local(k.starts_at).time}</td><td>${fmtDay(local(k.ends_at).date)} ${local(k.ends_at).time}</td><td>${esc(k.reason)}</td>
  <td><form method="post" action="/admin/blocks/${k.id}/delete"><button class="secondary">Remove</button></form></td></tr>`).join('')}</table></div>
  <div class="card"><h2>Block a space</h2><form method="post" action="/admin/blocks" class="row">
  <div><label>Space</label><select name="space_id">${spaces.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select></div>
  <div><label>Date</label><input type="date" name="date" required value="${today()}"></div>
  <div><label>From</label><input type="time" name="start" step="900"></div><div><label>To</label><input type="time" name="end" step="900"></div>
  <div><label>Reason</label><input name="reason" required placeholder="Maintenance"></div><button>Add block</button></form>
  <p class="muted">Leave the times empty to block the whole day.</p></div>`;
  return render(ctx, 'Blocks', body, '/admin/blocks');
});
route('POST', '/admin/blocks', (ctx) => {
  const u = requireAdmin(ctx);
  const tz = S().time_zone; const b = ctx.body;
  const start = b.start ? localToUtc(b.date, b.start, tz) : localToUtc(b.date, '00:00', tz);
  const end = b.end ? localToUtc(b.date, b.end, tz) : localToUtc(addDays(b.date, 1), '00:00', tz);
  if (end <= start) return send(ctx.res, 400, render(ctx, 'Blocks', `<div class="err" role="alert">The end must be after the start.</div><a href="/admin/blocks">Back</a>`));
  const clash = db.prepare(`SELECT b.*, COALESCE(p.name, 'the room display') AS person_name FROM booking b LEFT JOIN person p ON p.id = b.person_id WHERE b.space_id = ? AND b.status IN ('booked','checked_in') AND b.starts_at < ? AND b.ends_at > ? ORDER BY b.starts_at`).all(b.space_id, iso(end), iso(start));
  if (clash.length) {
    return send(ctx.res, 409, render(ctx, 'Blocks', `<h1>Block refused</h1><div class="err" role="alert" data-testid="block-refused">Move or cancel these bookings first:</div>
    <table>${clash.map((x) => `<tr><td>${fmtDay(local(x.starts_at).date)}</td><td>${span(x)}</td><td>${esc(x.title)}</td><td>${esc(x.person_name)}</td></tr>`).join('')}</table><p><a href="/admin/blocks">Back</a></p>`));
  }
  const kid = id('k_');
  try { db.prepare('INSERT INTO block VALUES (?,?,?,?,?)').run(kid, b.space_id, iso(start), iso(end), String(b.reason).trim()); } catch (e) {
    return send(ctx.res, 409, render(ctx, 'Blocks', `<div class="err" role="alert">That overlaps another block or booking.</div><a href="/admin/blocks">Back</a>`));
  }
  logEvent(db, u.id, 'block.created', { id: kid, space_id: b.space_id, starts_at: iso(start), ends_at: iso(end), reason: b.reason }, now());
  return redirect(ctx.res, '/admin/blocks');
});
route('POST', '/admin/blocks/:id/delete', (ctx) => {
  const u = requireAdmin(ctx);
  db.prepare('DELETE FROM block WHERE id = ?').run(ctx.params.id);
  logEvent(db, u.id, 'block.removed', { id: ctx.params.id }, now());
  return redirect(ctx.res, '/admin/blocks');
});

// ---------- admin: groups ----------
route('GET', '/admin/groups', (ctx) => {
  requireAdmin(ctx);
  const groups = db.prepare('SELECT * FROM grp ORDER BY name').all();
  const people = db.prepare('SELECT * FROM person WHERE active = 1 ORDER BY name').all();
  const body = `<h1>Groups</h1>${groups.map((g) => {
    const members = db.prepare('SELECT p.* FROM group_member m JOIN person p ON p.id = m.person_id WHERE m.group_id = ? ORDER BY p.name').all(g.id);
    return `<div class="card" data-testid="group"><h2>${esc(g.name)}</h2><ul>${members.map((m) => `<li>${esc(m.name)} <form method="post" action="/admin/groups/${g.id}/remove" style="display:inline"><input type="hidden" name="person_id" value="${m.id}"><button class="secondary">Remove</button></form></li>`).join('') || '<li class="muted">No members</li>'}</ul>
    <form method="post" action="/admin/groups/${g.id}/add" class="row"><select name="person_id">${people.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select><button>Add member</button></form></div>`;
  }).join('')}
  <div class="card"><form method="post" action="/admin/groups" class="row"><div><label>New group</label><input name="name" required></div><button>Add group</button></form></div>`;
  return render(ctx, 'Groups', body, '/admin/groups');
});
route('POST', '/admin/groups', (ctx) => { const u = requireAdmin(ctx); const gid = id('g_'); db.prepare('INSERT INTO grp VALUES (?,?)').run(gid, String(ctx.body.name).trim()); logEvent(db, u.id, 'group.created', { id: gid, name: ctx.body.name }, now()); return redirect(ctx.res, '/admin/groups'); });
route('POST', '/admin/groups/:id/add', (ctx) => { const u = requireAdmin(ctx); db.prepare('INSERT OR IGNORE INTO group_member VALUES (?,?)').run(ctx.params.id, ctx.body.person_id); logEvent(db, u.id, 'group.member_added', { group_id: ctx.params.id, person_id: ctx.body.person_id }, now()); return redirect(ctx.res, '/admin/groups'); });
route('POST', '/admin/groups/:id/remove', (ctx) => { const u = requireAdmin(ctx); db.prepare('DELETE FROM group_member WHERE group_id = ? AND person_id = ?').run(ctx.params.id, ctx.body.person_id); logEvent(db, u.id, 'group.member_removed', { group_id: ctx.params.id, person_id: ctx.body.person_id }, now()); return redirect(ctx.res, '/admin/groups'); });

// ---------- admin: people ----------
route('GET', '/admin/people', (ctx) => {
  requireAdmin(ctx);
  const people = db.prepare('SELECT * FROM person ORDER BY active DESC, name').all();
  const body = `<h1>People</h1>${ctx.flash}<div class="card"><table data-testid="people-table"><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th></th></tr>
  ${people.map((p) => `<tr><td>${esc(p.name)}</td><td>${esc(p.email)}</td><td>${p.role}</td><td>${p.active ? 'Active' : 'Inactive'}</td><td>
  <form method="post" action="/admin/people/${p.id}" class="row"><select name="role"><option ${p.role === 'member' ? 'selected' : ''}>member</option><option ${p.role === 'admin' ? 'selected' : ''}>admin</option></select>
  <select name="active"><option value="1" ${p.active ? 'selected' : ''}>Active</option><option value="0" ${!p.active ? 'selected' : ''}>Inactive</option></select><button class="secondary">Save</button></form></td></tr>`).join('')}</table></div>
  <div class="card"><h2>Add a person</h2><form method="post" action="/admin/people" class="row"><div><label>Name</label><input name="name" required></div><div><label>Email</label><input name="email" type="email" required></div>
  <div><label>Role</label><select name="role"><option>member</option><option>admin</option></select></div><button>Add person</button></form></div>`;
  return render(ctx, 'People', body, '/admin/people');
});
route('POST', '/admin/people', (ctx) => {
  const u = requireAdmin(ctx);
  const pid = id('p_');
  try { db.prepare('INSERT INTO person VALUES (?,?,?,?,1,?)').run(pid, String(ctx.body.name).trim(), String(ctx.body.email).trim().toLowerCase(), ctx.body.role === 'admin' ? 'admin' : 'member', token()); } catch (e) {
    return send(ctx.res, 400, render(ctx, 'People', `<div class="err" role="alert">${/UNIQUE/.test(e.message) ? 'Someone already has that email.' : esc(e.message)}</div><a href="/admin/people">Back</a>`));
  }
  logEvent(db, u.id, 'person.created', { id: pid, email: ctx.body.email }, now());
  return redirect(ctx.res, '/admin/people');
});
route('POST', '/admin/people/:id', (ctx) => {
  const u = requireAdmin(ctx);
  const p = db.prepare('SELECT * FROM person WHERE id = ?').get(ctx.params.id);
  if (!p) throw new HttpError(404, 'No such person.');
  const active = Number(ctx.body.active ?? p.active);
  db.prepare('UPDATE person SET role = ?, active = ? WHERE id = ?').run(ctx.body.role === 'admin' ? 'admin' : 'member', active, p.id);
  if (p.active && !active) {
    // Edge case: a deactivated person's future bookings and series are cancelled and the time freed.
    const fut = futureBookings('b.person_id = ?', p.id);
    for (const b of fut) db.prepare("UPDATE booking SET status = 'cancelled' WHERE id = ?").run(b.id);
    db.prepare("UPDATE series SET status = 'ended' WHERE person_id = ? AND status = 'active'").run(p.id);
    db.prepare('DELETE FROM session WHERE person_id = ?').run(p.id);
    logEvent(db, u.id, 'person.deactivated', { id: p.id, cancelled: fut.map((b) => b.id) }, now());
  } else logEvent(db, u.id, 'person.updated', { id: p.id, role: ctx.body.role, active }, now());
  return redirect(ctx.res, '/admin/people');
});

// ---------- admin: settings ----------
const SETTING_FIELDS = [['office_name', 'Office name'], ['time_zone', 'Time zone'], ['office_open', 'Office opens'], ['office_close', 'Office closes'], ['office_days', 'Office days (1 = Monday … 7 = Sunday, comma separated)'],
  ['check_in_window_minutes', 'Check-in window (minutes)'], ['room_max_minutes', 'Longest room booking (minutes)'], ['room_advance_days', 'Rooms bookable ahead (days)'], ['desk_advance_days', 'Desks bookable ahead (days)'], ['release_strikes', 'Missed check-ins that end a series']];
route('GET', '/admin/settings', (ctx) => {
  requireAdmin(ctx);
  const s = db.prepare('SELECT * FROM settings').get();
  const body = `<h1>Settings</h1><div class="card"><form method="post" action="/admin/settings">${SETTING_FIELDS.map(([k, l]) => `<label>${l}</label><input name="${k}" value="${esc(s[k])}" data-testid="setting-${k}">`).join('')}<p><button>Save settings</button></p></form></div>`;
  return render(ctx, 'Settings', body, '/admin/settings');
});
route('POST', '/admin/settings', (ctx) => {
  const u = requireAdmin(ctx);
  const b = ctx.body;
  try { new Intl.DateTimeFormat('en-US', { timeZone: b.time_zone }); } catch { return send(ctx.res, 400, render(ctx, 'Settings', '<div class="err" role="alert">Unknown time zone.</div>')); }
  db.prepare(`UPDATE settings SET office_name=?, time_zone=?, office_open=?, office_close=?, office_days=?, check_in_window_minutes=?, room_max_minutes=?, room_advance_days=?, desk_advance_days=?, release_strikes=? WHERE id=1`)
    .run(b.office_name, b.time_zone, b.office_open, b.office_close, String(b.office_days).replace(/\s/g, '').replace(/7/g, '0'), +b.check_in_window_minutes, +b.room_max_minutes, +b.room_advance_days, +b.desk_advance_days, +b.release_strikes);
  logEvent(db, u.id, 'settings.updated', b, now());
  return redirect(ctx.res, '/admin/settings');
});

// ---------- later phases plug in here ----------
export const ctxTools = { NAV_MEMBER, NAV_ADMIN, DEV_EXTRA, DAY_EXTRA, SPACE_EXTRA, setSlotRender, setCancelFutureButton, futureBookings, roomRows, logEvent, id, token, seed, localToUtc, iso, ms, addDays, fmtDay, toMin, fromMin, mondayOf, dayShort, parts, bare, db, route, send, redirect, render, requireUser, requireAdmin, refuse, HttpError, S, now, local, today, span, esc, DEV, CRON_SECRET };
for (const mod of (process.env.MODULES || './phase2.mjs,./phase3.mjs,./phase4.mjs').split(',')) {
  try { const m = await import(mod); m.default?.(ctxTools); } catch (e) { if (e.code !== 'ERR_MODULE_NOT_FOUND') throw e; }
}

// ---------- server ----------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const ctx = { req, res, query: url.searchParams, path: url.pathname, user: currentUser(req), flash: '' };
  if (url.searchParams.get('saved')) ctx.flash = '<div class="ok">Saved.</div>';
  try {
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = r.re.exec(url.pathname);
      if (!m) continue;
      ctx.params = m.groups || {};
      if (req.method === 'POST') ctx.body = await readBody(req);
      const out = await r.handler(ctx);
      if (!res.headersSent && typeof out === 'string') send(res, 200, out);
      return;
    }
    send(res, 404, render(ctx, 'Not found', '<h1>Not found</h1>'));
  } catch (e) {
    if (res.headersSent) return;
    if (e instanceof HttpError) {
      if (e.status === 401 && req.method === 'GET' && !url.pathname.startsWith('/api/')) return redirect(res, '/signin');
      const wantsJson = (req.headers.accept || '').includes('application/json') || url.pathname.startsWith('/api/');
      if (wantsJson) return send(res, e.status, JSON.stringify({ error: e.message }), 'application/json');
      return send(res, e.status, render(ctx, 'Refused', `<div class="err" role="alert" data-testid="refused">${esc(e.message)}</div>`));
    }
    console.error(e);
    send(res, 500, render(ctx, 'Error', `<div class="err" role="alert">Something went wrong: ${esc(e.message)}</div>`));
  }
});
server.listen(PORT, () => console.log(`Room Booking on http://localhost:${PORT} (${DEV ? 'development' : 'production'})`));
