import { route, db, requireStaff, readForm, savePhotos, page, redirect, json, woHooks, setTriageForms, setAssetAdmin, setAssetActions, statusLabel } from '../app.js';
import { h } from '../lib/html.js';
import { UserError } from '../lib/core.js';
import { convertRequest, declineRequest, linkRequest, transition, assign, setItem, followUp, addComment, logTime, addPart, createWorkOrder, parseCents } from '../lib/actions.js';
import { today, logEvent, queueEmail, settings, tx, id, token } from '../lib/db.js';

const people = () => db.prepare('SELECT * FROM person WHERE active = 1 ORDER BY name').all();
const opts = (list, sel, blank) => (blank ? `<option value="">${blank}</option>` : '') + list.map(([v, l]) => `<option value="${h(v)}" ${v === sel ? 'selected' : ''}>${h(l)}</option>`).join('');
const PRI = [['high', 'High (due today)'], ['medium', 'Medium (due in 3 days)'], ['low', 'Low (due in 7 days)']];

// POST wrapper: refuses signed-out direct requests (401), turns rule violations into a visible message.
function post(pattern, back, fn, role) {
  route('POST', pattern, async (req, res, m) => {
    if (!requireStaff(req, res, role)) return;
    const accept = req.headers.accept || '';
    const isJson = (req.headers['content-type'] || '').includes('application/json') || (accept.includes('application/json') && !accept.includes('text/html'));
    try {
      const form = await readForm(req);
      const r = await fn(req, m, form);
      if (isJson) return json(res, 200, { ok: true, ...(r && typeof r === 'object' ? { result: r } : {}) });
      const to = typeof r === 'string' ? r : back(m, form);
      redirect(res, to);
    } catch (e) {
      if (!(e instanceof UserError)) throw e;
      if (isJson) return json(res, e.status, { error: e.message });
      const to = back(m, {});
      redirect(res, to + (to.includes('?') ? '&' : '?') + 'err=' + encodeURIComponent(e.message));
    }
  });
}

// ---------- triage ----------
setTriageForms((r, openWos, ppl) => `<div class="noprint">
  <form class="inline" method="post" action="/requests/${r.number}/convert" data-testid="convert-form"><input name="title" value="${h(r.title)}" aria-label="Work order title" style="min-width:220px">
    <select name="priority" aria-label="Priority">${opts(PRI, '', 'Priority…')}</select><select name="assignee_id" aria-label="Assignee">${opts(ppl.map(p => [p.id, p.name]), '', 'Unassigned')}</select>
    <input type="date" name="due_on" aria-label="Due date (optional)"><button>Convert</button></form>
  <form class="inline" method="post" action="/requests/${r.number}/decline" data-testid="decline-form"><input name="reason" placeholder="Reason for declining" aria-label="Decline reason"><button class="sec">Decline</button></form>
  <form class="inline" method="post" action="/requests/${r.number}/link" data-testid="link-form"><select name="work_order" aria-label="Existing work order">${opts(openWos.map(w => [w.number, w.number + ' ' + w.title]), '', 'Same problem as…')}</select><button class="sec">Link as duplicate</button></form></div>`);
post('/requests/(REQ-\\d+)/convert', () => '/requests', (req, m, { fields }) => { const w = convertRequest(db, req.me, m[1], fields); return `/work-orders/${w.number}?msg=` + encodeURIComponent(`${m[1]} is now ${w.number}.`); });
post('/requests/(REQ-\\d+)/decline', () => '/requests', (req, m, { fields }) => { declineRequest(db, req.me, m[1], fields.reason); return '/requests?msg=' + encodeURIComponent(`${m[1]} declined.`); });
post('/requests/(REQ-\\d+)/link', () => '/requests', (req, m, { fields }) => { linkRequest(db, req.me, m[1], fields.work_order); return `/work-orders/${fields.work_order}`; });

// ---------- new work order ----------
route('GET', '/work-orders/new', (req, res, m, q) => {
  if (!requireStaff(req, res)) return;
  const locs = db.prepare('SELECT * FROM location ORDER BY name').all(); const assets = db.prepare('SELECT a.*, l.name AS ln FROM asset a JOIN location l ON l.id = a.location_id WHERE a.active = 1 ORDER BY ln, a.name').all();
  const tpls = db.prepare('SELECT * FROM checklist_template ORDER BY name').all();
  page(res, req, { title: 'New work order', active: 'wo', body: `<h1>New work order</h1>${q.get('err') ? `<div class="err">${h(q.get('err'))}</div>` : ''}<div class="card"><form method="post" action="/work-orders/new">
    <label>Title</label><input name="title" required><label>Description</label><textarea name="description"></textarea>
    <label>Location</label><select name="location_id">${opts(locs.map(l => [l.id, l.name]), '', 'Choose…')}</select>
    <label>Asset</label><select name="asset_id">${opts(assets.map(a => [a.id, a.name + ' (' + a.ln + ')']), '', 'None')}</select>
    <label>Priority</label><select name="priority">${opts(PRI, 'medium')}</select><label>Assignee</label><select name="assignee_id">${opts(people().map(p => [p.id, p.name]), '', 'Unassigned')}</select>
    <label>Due date (blank = from priority)</label><input type="date" name="due_on"><label>Checklist</label><select name="checklist_template_id">${opts(tpls.map(t => [t.id, t.name]), '', 'None')}</select>
    <p><button>Create work order</button></p></form></div>` });
});
post('/work-orders/new', () => '/work-orders/new', (req, m, { fields }) => `/work-orders/${createWorkOrder(db, req.me, fields).number}`);

// ---------- work order page: actions ----------
const back = (m) => `/work-orders/${m[1]}`;
woHooks.push({ slot: 'actions', render: ({ w, me }) => {
  const mine = me.role === 'admin' || w.assignee_id === me.id;
  const b = [];
  if (w.status !== 'done' && mine) {
    if (w.status === 'open') b.push(`<form class="inline" method="post" action="/work-orders/${w.number}/start"><button>Start</button></form>`);
    if (w.status === 'on_hold') b.push(`<form class="inline" method="post" action="/work-orders/${w.number}/resume"><button>Resume</button></form>`);
    if (['open', 'in_progress'].includes(w.status)) b.push(`<form class="inline" method="post" action="/work-orders/${w.number}/hold"><input name="reason" placeholder="Hold reason, e.g. waiting for part" aria-label="Hold reason"><button class="sec">Hold</button></form>`);
    if (w.status === 'in_progress') b.push(`<form class="inline" method="post" action="/work-orders/${w.number}/complete" style="display:flex"><textarea name="note" placeholder="Completion note: what was done" aria-label="Completion note" style="min-height:44px"></textarea><button>Complete</button></form>`);
  }
  if (w.status === 'done' && me.role === 'admin') b.push(`<form class="inline" method="post" action="/work-orders/${w.number}/reopen"><input name="reason" placeholder="Reason for reopening" aria-label="Reopen reason"><button class="sec">Reopen</button></form>`);
  if (w.status !== 'done') b.push(`<form class="inline" method="post" action="/work-orders/${w.number}/assign"><select name="assignee_id" aria-label="Assignee">${opts(people().map(p => [p.id, p.name]), w.assignee_id || '', 'Unassigned')}</select><button class="sec">Reassign</button></form>`);
  if (!mine && w.status !== 'done') b.unshift('<p class="muted">Only the assignee or an admin can change the status.</p>');
  return `<div data-testid="actions">${b.join('') || '<p class="muted">Read-only.</p>'}</div>`;
} });
for (const a of ['start', 'hold', 'resume', 'complete', 'reopen']) post(`/work-orders/(WO-\\d+)/${a}`, back, (req, m, { fields }) => { transition(db, req.me, m[1], a, fields); return back(m) + '?msg=' + encodeURIComponent({ start: 'Started.', hold: 'On hold.', resume: 'Resumed.', complete: 'Completed.', reopen: 'Reopened.' }[a]); });
post('/work-orders/(WO-\\d+)/assign', back, (req, m, { fields }) => { assign(db, req.me, m[1], fields.assignee_id); });

woHooks.push({ slot: 'item', render: ({ w, me }, i) => {
  if (w.status === 'done' || !(me.role === 'admin' || w.assignee_id === me.id)) return '';
  const base = `/work-orders/${w.number}/checklist/${i.position}`;
  const input = i.kind === 'number' ? `<input name="value" inputmode="decimal" aria-label="${h(i.label)} value" style="width:90px" value="${h(i.value ?? '')}"><button>Save</button>`
    : i.kind === 'pass_fail' ? `<select name="value" aria-label="${h(i.label)} result">${opts([['pass', 'Pass'], ['fail', 'Fail']], i.value || '', 'Choose…')}</select><button>Save</button>`
    : `<button ${i.done ? 'disabled' : ''}>Mark done</button>`;
  return `<form class="inline" method="post" action="${base}">${input}</form>
    <form class="inline" method="post" action="${base}"><input name="na_reason" placeholder="Why not applicable" aria-label="${h(i.label)} not applicable reason" style="width:170px"><button class="sec">Not applicable</button></form>
    ${i.flagged ? `<form class="inline" method="post" action="${base}/follow-up"><button data-testid="follow-up">Create a follow-up work order</button></form>` : ''}`;
} });
post('/work-orders/(WO-\\d+)/checklist/(\\d+)', back, (req, m, { fields }) => {
  const r = setItem(db, req.me, m[1], m[2], 'na_reason' in fields ? { na_reason: fields.na_reason } : { value: fields.value ?? 'done' });
  return back(m) + (r?.flagged ? '?msg=' + encodeURIComponent('Reading is out of range and was flagged. Create a follow-up work order below if it needs work.') : '');
});
post('/work-orders/(WO-\\d+)/checklist/(\\d+)/follow-up', back, (req, m) => { const w = followUp(db, req.me, m[1], m[2]); return `/work-orders/${w.number}?msg=` + encodeURIComponent(`Follow-up ${w.number} created from ${m[1]}.`); });

woHooks.push({ slot: 'timeparts', render: ({ w }) => w.status === 'done' ? '' : `<div class="noprint" style="margin-top:8px">
  <form class="inline" method="post" action="/work-orders/${w.number}/time"><input name="minutes" inputmode="numeric" placeholder="Minutes" aria-label="Minutes" style="width:100px"><input name="note" placeholder="Note" aria-label="Time note"><button class="sec">Log time</button></form>
  <form class="inline" method="post" action="/work-orders/${w.number}/parts"><input name="name" placeholder="Part name" aria-label="Part name"><input name="quantity" value="1" inputmode="numeric" aria-label="Quantity" style="width:70px"><input name="unit_cost" placeholder="Unit cost $" aria-label="Unit cost" style="width:110px"><button class="sec">Add part</button></form></div>` });
post('/work-orders/(WO-\\d+)/time', back, (req, m, { fields }) => { logTime(db, req.me, m[1], fields.minutes, fields.note); });
post('/work-orders/(WO-\\d+)/parts', back, (req, m, { fields }) => { addPart(db, req.me, m[1], fields.name, fields.quantity, fields.unit_cost); });

woHooks.push({ slot: 'comments', render: ({ w }) => w.status === 'done' ? '' : `<form class="noprint" method="post" action="/work-orders/${w.number}/comments" enctype="multipart/form-data"><textarea name="body" placeholder="Add a comment" aria-label="Comment"></textarea>
  <div><input type="file" name="photos" accept="image/*" multiple aria-label="Photos" style="width:auto"> <label style="display:inline;font-weight:400"><input type="checkbox" name="public" value="1" style="width:auto"> Show to the requester</label> <button class="sec">Comment</button></div></form>` });
post('/work-orders/(WO-\\d+)/comments', back, (req, m, { fields, files }) => { addComment(db, req.me, m[1], fields.body, savePhotos(files), fields.public === '1'); });

// ---------- outbox (admin) ----------
const outboxRows = () => db.prepare('SELECT * FROM notification ORDER BY id DESC').all();
route('GET', '/outbox', (req, res) => {
  if (!requireStaff(req, res, 'admin')) return;
  page(res, req, { title: 'Outbox', active: 'outbox', body: `<h1>Outbox</h1><p class="muted">Every email is written here first. With no email provider configured, emails are logged, not sent.</p>
    <table data-testid="outbox"><thead><tr><th>When</th><th>To</th><th>Subject</th><th>Status</th></tr></thead><tbody>${outboxRows().map(n => `<tr data-testid="email"><td class="muted">${n.at.slice(0, 16).replace('T', ' ')}</td><td>${h(n.to_email)}</td><td><details><summary>${h(n.subject)}</summary><pre style="white-space:pre-wrap">${h(n.body)}</pre></details></td><td>${n.status}${n.error ? ': ' + h(n.error) : ''}</td></tr>`).join('')}</tbody></table>` });
});
route('GET', '/api/outbox', (req, res) => { if (!requireStaff(req, res, 'admin')) return; json(res, 200, outboxRows()); });

// ---------- people, settings, checklist templates, assets (admin, screen 8) ----------
route('GET', '/people', (req, res, m, q) => {
  if (!requireStaff(req, res, 'admin')) return;
  const all = db.prepare('SELECT * FROM person ORDER BY active DESC, name').all();
  page(res, req, { title: 'People', active: 'people', body: `<h1>People</h1>${q.get('err') ? `<div class="err">${h(q.get('err'))}</div>` : ''}<table><thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th></th></tr></thead><tbody>${all.map(p => `<tr><td>${h(p.name)}</td><td>${h(p.email)}</td><td>${p.role}</td><td>${p.active ? 'Active' : 'Inactive'}</td><td>${p.active && p.id !== req.me.id ? `<form method="post" action="/people/${p.id}/deactivate"><button class="sec">Deactivate</button></form>` : ''}</td></tr>`).join('')}</tbody></table>
  <h2>Add a person</h2><div class="card"><form method="post" action="/people"><label>Name</label><input name="name"><label>Email</label><input name="email" type="email"><label>Role</label><select name="role">${opts([['technician', 'Technician'], ['admin', 'Admin']], 'technician')}</select><p><button>Add</button></p></form></div>` });
});
post('/people', () => '/people', (req, m, { fields }) => {
  const name = String(fields.name || '').trim(), email = String(fields.email || '').trim().toLowerCase();
  if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new UserError('Enter a name and a valid email.');
  if (!['admin', 'technician'].includes(fields.role)) throw new UserError('Choose a role.');
  if (db.prepare('SELECT 1 FROM person WHERE email = ?').get(email)) throw new UserError('Someone already has that email.');
  tx(db, () => { const pid = id('p'); db.prepare('INSERT INTO person (id, name, email, role, active) VALUES (?, ?, ?, ?, 1)').run(pid, name, email, fields.role); logEvent(db, req.me.id, 'person.added', { id: pid, email }); });
}, 'admin');
// Section 13: a deactivated technician's open work orders return to unassigned and admins are emailed.
post('/people/(p_[a-z0-9_]+)/deactivate', () => '/people', (req, m) => {
  const p = db.prepare('SELECT * FROM person WHERE id = ? AND active = 1').get(m[1]); if (!p) throw new UserError('Person not found.', 404);
  tx(db, () => {
    const wos = db.prepare("SELECT number FROM work_order WHERE assignee_id = ? AND status != 'done' ORDER BY number").all(p.id).map(r => r.number);
    db.prepare('UPDATE person SET active = 0 WHERE id = ?').run(p.id);
    db.prepare("UPDATE work_order SET assignee_id = NULL WHERE assignee_id = ? AND status != 'done'").run(p.id);
    db.prepare('UPDATE schedule SET assignee_id = NULL WHERE assignee_id = ?').run(p.id);
    db.prepare('DELETE FROM session WHERE person_id = ?').run(p.id);
    logEvent(db, req.me.id, 'person.deactivated', { id: p.id, unassigned: wos });
    for (const a of db.prepare("SELECT * FROM person WHERE role = 'admin' AND active = 1").all()) queueEmail(db, 'person_deactivated', a.email, `${p.name} was deactivated: ${wos.length} work order${wos.length === 1 ? '' : 's'} unassigned`, wos.length ? `Now unassigned: ${wos.join(', ')}` : 'No open work orders.');
  });
}, 'admin');
route('GET', '/settings', (req, res, m, q) => {
  if (!requireStaff(req, res, 'admin')) return;
  const s = settings(db);
  page(res, req, { title: 'Settings', active: 'settings', body: `<h1>Settings</h1>${q.get('err') ? `<div class="err">${h(q.get('err'))}</div>` : ''}<div class="card"><form method="post" action="/settings">
    <label>Organization</label><input name="org_name" value="${h(s.org_name)}"><label>Time zone</label><input name="time_zone" value="${h(s.time_zone)}">
    ${['due_days_high', 'due_days_medium', 'due_days_low', 'pm_lead_days'].map(k => `<label>${k.replace(/_/g, ' ')}</label><input name="${k}" inputmode="numeric" value="${s[k]}">`).join('')}<p><button>Save</button></p></form></div>` });
});
post('/settings', () => '/settings', (req, m, { fields }) => {
  const nums = ['due_days_high', 'due_days_medium', 'due_days_low', 'pm_lead_days'].map(k => Number(fields[k]));
  if (nums.some(n => !Number.isInteger(n) || n < 0)) throw new UserError('Days must be whole numbers, zero or more.');
  try { new Intl.DateTimeFormat('en', { timeZone: fields.time_zone }); } catch { throw new UserError('Unknown time zone.'); }
  tx(db, () => { db.prepare('UPDATE settings SET org_name = ?, time_zone = ?, due_days_high = ?, due_days_medium = ?, due_days_low = ?, pm_lead_days = ? WHERE id = 1').run(String(fields.org_name || '').trim() || 'Organization', fields.time_zone, ...nums); logEvent(db, req.me.id, 'settings.updated', {}); });
}, 'admin');
route('GET', '/templates', (req, res) => {
  if (!requireStaff(req, res, 'admin')) return;
  const tpls = db.prepare('SELECT * FROM checklist_template ORDER BY name').all();
  page(res, req, { title: 'Checklist templates', active: 'templates', body: `<h1>Checklist templates</h1>${tpls.map(t => `<div class="card"><b>${h(t.name)}</b><ol>${JSON.parse(t.items).map(i => `<li>${h(i.label)} <span class="muted">${i.kind === 'number' ? `number, ${i.min} to ${i.max} ${h(i.unit || '')}` : i.kind === 'pass_fail' ? 'pass/fail' : 'check'}</span></li>`).join('')}</ol></div>`).join('')}
    <h2>New template</h2><div class="card"><form method="post" action="/templates"><label>Name</label><input name="name"><label>Items, one per line: label | check, pass_fail or number | unit | min | max</label><textarea name="items" placeholder="Temperature | number | °F | 33 | 40"></textarea><p><button>Add template</button></p></form></div>` });
});
post('/templates', () => '/templates', (req, m, { fields }) => {
  const name = String(fields.name || '').trim(); if (!name) throw new UserError('Name the template.');
  const items = String(fields.items || '').split('\n').map(l => l.trim()).filter(Boolean).map(l => { const [label, kind = 'check', unit = '', min = '', max = ''] = l.split('|').map(s => s.trim());
    if (!['check', 'pass_fail', 'number'].includes(kind)) throw new UserError(`Unknown kind "${kind}".`);
    return { label, kind, unit: unit || null, min: min === '' ? null : Number(min), max: max === '' ? null : Number(max) }; });
  if (!items.length) throw new UserError('Add at least one item.');
  tx(db, () => { db.prepare('INSERT INTO checklist_template (id, name, items) VALUES (?, ?, ?)').run(id('ct'), name, JSON.stringify(items)); logEvent(db, req.me.id, 'template.added', { name }); });
}, 'admin');
setAssetAdmin((locs) => `<h2>Add an asset</h2><div class="card"><form method="post" action="/assets"><label>Location</label><select name="location_id">${opts(locs.map(l => [l.id, l.name]), '', 'Choose…')}</select><label>Name</label><input name="name"><label>Category</label><input name="category"><label>Make / model</label><input name="make_model"><label>Serial</label><input name="serial"><p><button>Add asset</button></p></form></div>
  <h2>Add a location</h2><div class="card"><form method="post" action="/locations"><label>Name</label><input name="name"><label>Address</label><input name="address"><p><button>Add location</button></p></form></div>`);
post('/assets', () => '/assets', (req, m, { fields }) => {
  if (!db.prepare('SELECT 1 FROM location WHERE id = ?').get(fields.location_id || '')) throw new UserError('Choose a location.');
  if (!String(fields.name || '').trim()) throw new UserError('Name the asset.');
  tx(db, () => { const aid = id('a'); db.prepare('INSERT INTO asset (id, location_id, name, category, make_model, serial, qr_code, active) VALUES (?, ?, ?, ?, ?, ?, ?, 1)').run(aid, fields.location_id, fields.name.trim(), fields.category || '', fields.make_model || '', fields.serial || '', token(9)); logEvent(db, req.me.id, 'asset.added', { id: aid }); });
}, 'admin');
post('/locations', () => '/assets', (req, m, { fields }) => {
  if (!String(fields.name || '').trim()) throw new UserError('Name the location.');
  tx(db, () => { const lid = id('loc'); db.prepare('INSERT INTO location (id, name, address) VALUES (?, ?, ?)').run(lid, fields.name.trim(), fields.address || ''); logEvent(db, req.me.id, 'location.added', { id: lid }); });
}, 'admin');
setAssetActions((a, me) => me.role === 'admin' && a.active ? `<form method="post" action="/assets/${a.id}/deactivate" style="margin-top:10px"><button class="sec">Take out of service</button></form>` : '');
// Section 13: deactivating an asset pauses its schedules; its QR code then shows the out-of-service message.
post('/assets/(a_[a-z0-9_]+)/deactivate', (m) => `/assets/${m[1]}`, (req, m) => {
  tx(db, () => { db.prepare('UPDATE asset SET active = 0 WHERE id = ?').run(m[1]); db.prepare('UPDATE schedule SET active = 0 WHERE asset_id = ?').run(m[1]); logEvent(db, req.me.id, 'asset.deactivated', { id: m[1] }); });
}, 'admin');
export { parseCents };
