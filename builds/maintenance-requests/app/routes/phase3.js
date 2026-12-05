import { route, db, requireStaff, readForm, page, redirect, json } from '../app.js';
import { h, DEV } from '../lib/html.js';
import { UserError } from '../lib/core.js';
import { runDaily, updateSchedule, createSchedule, upcoming } from '../lib/pm.js';
import { id, today } from '../lib/db.js';
import { dowDate } from '../lib/dates.js';

const opts = (list, sel, blank) => (blank ? `<option value="">${blank}</option>` : '') + list.map(([v, l]) => `<option value="${h(v)}" ${v === sel ? 'selected' : ''}>${h(l)}</option>`).join('');
const summary = (r) => [...r.results.map(x => x.created ? `${x.schedule}: created ${x.created}` : `${x.schedule}: flagged ${x.flagged} "${x.flag}"`), ...r.digests.map(d => `overdue digest to ${d.to} (${d.count})`)].join('; ') || 'nothing to do';

// The scheduler calls this once a day (07:00 org time), protected by the CRON_SECRET header.
route('POST', '/api/jobs/daily', (req, res) => {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers['x-cron-secret'] !== secret) return json(res, 401, { error: 'Bad or missing CRON_SECRET header.' });
  json(res, 200, runDaily(db, 'job'));
});
if (DEV) route('POST', '/dev/run-job', (req, res) => { const r = runDaily(db, req.me?.id || 'dev'); redirect(res, '/pm?msg=' + encodeURIComponent('Daily job ran for ' + r.on + ': ' + summary(r))); });

route('GET', '/pm', (req, res, m, q) => {
  if (!requireStaff(req, res)) return;
  const t = today(db);
  const rows = db.prepare(`SELECT s.*, a.name AS asset_name, l.name AS location_name, p.name AS assignee_name, c.name AS template_name,
      (SELECT number FROM work_order w WHERE w.schedule_id = s.id AND w.status != 'done' ORDER BY due_on DESC LIMIT 1) AS open_wo
    FROM schedule s JOIN location l ON l.id = s.location_id LEFT JOIN asset a ON a.id = s.asset_id LEFT JOIN person p ON p.id = s.assignee_id LEFT JOIN checklist_template c ON c.id = s.checklist_template_id ORDER BY s.active DESC, s.next_due_on`).all();
  const admin = req.me.role === 'admin';
  const locs = db.prepare('SELECT * FROM location ORDER BY name').all(); const assets = db.prepare('SELECT * FROM asset WHERE active = 1 ORDER BY name').all();
  const ppl = db.prepare('SELECT * FROM person WHERE active = 1 ORDER BY name').all(); const tpls = db.prepare('SELECT * FROM checklist_template ORDER BY name').all();
  const cal = upcoming(db, 120);
  const units = [['days', 'days'], ['weeks', 'weeks'], ['months', 'months']];
  const body = `<h1>Preventive maintenance</h1>${q.get('msg') ? `<div class="ok" data-testid="action-ok">${h(q.get('msg'))}</div>` : ''}${q.get('err') ? `<div class="err">${h(q.get('err'))}</div>` : ''}
  <table data-testid="schedules"><thead><tr><th>Schedule</th><th>Every</th><th>Mode</th><th>Next due</th><th>Assignee</th><th>Open work order</th>${admin ? '<th class="noprint">Change interval</th>' : ''}</tr></thead><tbody>
  ${rows.map(s => `<tr data-testid="schedule" data-title="${h(s.title)}"><td><b>${h(s.title)}</b>${s.active ? '' : ' <span class="pill">Paused</span>'}<div class="muted">${h(s.asset_name || '')} · ${h(s.location_name)}${s.template_name ? ' · ' + h(s.template_name) : ''}</div></td>
    <td>${s.every_n} ${s.every_n === 1 ? s.every_unit.replace(/s$/, '') : s.every_unit}</td><td>${s.mode === 'fixed' ? 'Fixed' : 'After completion'}</td><td data-testid="next-due" class="${s.next_due_on < t ? 'overdue' : ''}">${dowDate(s.next_due_on)}, ${s.next_due_on.slice(0, 4)}</td>
    <td>${h(s.assignee_name || 'Unassigned')}</td><td>${s.open_wo ? `<a href="/work-orders/${s.open_wo}">${s.open_wo}</a>` : '—'}</td>
    ${admin ? `<td class="noprint"><form class="inline" method="post" action="/pm/${s.id}"><input name="every_n" value="${s.every_n}" style="width:60px" aria-label="Every"><select name="every_unit" aria-label="Unit">${opts(units, s.every_unit)}</select><select name="active" aria-label="Active">${opts([['1', 'Active'], ['0', 'Paused']], String(s.active))}</select><button class="sec">Save</button></form></td>` : ''}</tr>`).join('')}</tbody></table>
  <h2>Upcoming (next 120 days)</h2><table data-testid="calendar"><thead><tr><th>Date</th><th>Work</th><th>Assignee</th></tr></thead><tbody>${cal.map(c => `<tr><td class="${c.overdue ? 'overdue' : ''}">${dowDate(c.date)}, ${c.date.slice(0, 4)}</td><td>${h(c.title)}</td><td>${h(c.assignee || 'Unassigned')}</td></tr>`).join('')}</tbody></table>
  ${admin ? `<h2>New schedule</h2><div class="card"><form method="post" action="/pm"><label>Title</label><input name="title"><label>Location</label><select name="location_id">${opts(locs.map(l => [l.id, l.name]), '', 'Choose…')}</select>
    <label>Asset</label><select name="asset_id">${opts(assets.map(a => [a.id, a.name]), '', 'None')}</select><label>Checklist</label><select name="checklist_template_id">${opts(tpls.map(c => [c.id, c.name]), '', 'None')}</select>
    <label>Every</label><input name="every_n" value="1" style="width:80px"> <select name="every_unit" style="width:auto">${opts(units, 'months')}</select>
    <label>Mode</label><select name="mode">${opts([['fixed', 'Fixed (from the due date)'], ['after_completion', 'After completion']], 'fixed')}</select><label>Next due</label><input type="date" name="next_due_on">
    <label>Assignee</label><select name="assignee_id">${opts(ppl.map(p => [p.id, p.name]), '', 'Unassigned')}</select><label>Priority</label><select name="priority">${opts([['high', 'High'], ['medium', 'Medium'], ['low', 'Low']], 'medium')}</select><p><button>Add schedule</button></p></form></div>` : ''}`;
  page(res, req, { title: 'Preventive maintenance', active: 'pm', body });
});
const wrap = (fn) => async (req, res, m) => {
  if (!requireStaff(req, res, 'admin')) return;
  try { const { fields } = await readForm(req); fn(req, m, fields); redirect(res, '/pm'); }
  catch (e) { if (!(e instanceof UserError)) throw e; redirect(res, '/pm?err=' + encodeURIComponent(e.message)); }
};
route('POST', '/pm', wrap((req, m, f) => createSchedule(db, req.me, f, id)));
route('POST', '/pm/(s_[a-z0-9_]+)', wrap((req, m, f) => updateSchedule(db, req.me, m[1], f)));
