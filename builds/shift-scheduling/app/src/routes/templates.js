// Shift templates (manager only). A template is a position, a start and end
// time and the weekdays it applies to. Shapes follow R1: 15-minute steps,
// 2 to 12 hours, may cross midnight (end at or before start means next day).

import { html, raw, options } from '../html.js';
import { newId, logEvent, tx } from '../db.js';
import { WEEKDAYS, WEEKDAYS_LONG, fmtWeekdays, quarterHourTimes } from '../time.js';
import { templateDurationMinutes, fmtHours } from '../rules.js';

const TIMES = quarterHourTimes();

export function describeTemplateTimes(t) {
  const crosses = templateDurationMinutes(t.start_time, t.end_time) + toMin(t.start_time) > 24 * 60;
  return `${t.start_time} to ${t.end_time}${crosses ? ' (next day)' : ''}`;
}

function toMin(t) {
  const [h, m] = t.split(':').map(Number);
  return h * 60 + m;
}

function form(ctx, { tpl = null, values, errors = [] }) {
  const positions = ctx.db.prepare('SELECT * FROM position ORDER BY name').all();
  const days = new Set(values.weekdays.map(Number));
  const isNew = !tpl;
  ctx.page(isNew ? 'New template' : `Edit ${tpl.name}`, html`
<p><a href="/templates">&larr; Templates</a></p>
<h1>${isNew ? 'New template' : `Edit ${tpl.name}`}</h1>
${errors.length ? html`<div class="errors" role="alert"><ul>${errors.map((e) => html`<li>${e}</li>`)}</ul></div>` : ''}
<form method="post" action="${isNew ? '/templates' : `/templates/${tpl.id}`}" class="card">
  <label for="t-name">Name</label>
  <input id="t-name" type="text" name="name" value="${values.name}" required maxlength="60" placeholder="e.g. Opening">
  <label for="t-pos">Position</label>
  <select id="t-pos" name="position_id">${options(positions.map((p) => [p.id, p.name]), values.position_id)}</select>
  <div class="row">
    <div class="narrow"><label for="t-start">Start</label><select id="t-start" name="start_time">${options(TIMES.map((t) => [t, t]), values.start_time)}</select></div>
    <div class="narrow"><label for="t-end">End</label><select id="t-end" name="end_time">${options(TIMES.map((t) => [t, t]), values.end_time)}</select></div>
  </div>
  <p class="hint">2 to 12 hours. An end time at or before the start time ends the next day.</p>
  <fieldset><legend>Days</legend>
    ${WEEKDAYS_LONG.map((d, i) => html`<label class="inline"><input type="checkbox" name="weekdays" value="${i + 1}"${days.has(i + 1) ? raw(' checked') : ''}> ${d}</label>`)}
  </fieldset>
  <div class="actions"><button type="submit">${isNew ? 'Add template' : 'Save'}</button><a href="/templates">Cancel</a></div>
</form>
${!isNew ? html`<form method="post" action="/templates/${tpl.id}/delete" onsubmit="return confirm('Delete this template?')"><button class="danger" type="submit">Delete template</button></form>` : ''}`, errors.length ? 422 : 200);
}

function read(db, f) {
  const values = {
    name: String(f.get('name') ?? '').trim(),
    position_id: String(f.get('position_id') ?? ''),
    start_time: String(f.get('start_time') ?? ''),
    end_time: String(f.get('end_time') ?? ''),
    weekdays: [...new Set(f.getAll('weekdays').map(Number))].filter((d) => Number.isInteger(d) && d >= 1 && d <= 7).sort((a, b) => a - b),
  };
  const errors = [];
  if (!values.name) errors.push('Enter a name.');
  if (values.name.length > 60) errors.push('Name is too long.');
  if (!db.prepare('SELECT 1 FROM position WHERE id = ?').get(values.position_id)) errors.push('Choose a position.');
  if (!TIMES.includes(values.start_time) || !TIMES.includes(values.end_time)) errors.push('Times must be on 15-minute steps.');
  else {
    const d = templateDurationMinutes(values.start_time, values.end_time);
    if (d < 120 || d > 720) errors.push(`A shift lasts 2 to 12 hours; this one would be ${fmtHours(d)} hours.`);
  }
  if (!values.weekdays.length) errors.push('Choose at least one day.');
  return { values, errors };
}

export function register({ route }) {
  route('GET', '/templates', 'manager', (ctx) => {
    const rows = ctx.db.prepare('SELECT t.*, p.name position_name FROM template t JOIN position p ON p.id = t.position_id ORDER BY t.name').all();
    ctx.page('Templates', html`
<h1>Shift templates</h1>
<div class="actions" style="margin:0 0 1rem"><a class="button" href="/templates/new">New template</a></div>
${rows.length ? html`<table class="list"><thead><tr><th>Name</th><th>Position</th><th>Times</th><th>Hours</th><th>Days</th></tr></thead><tbody>
${rows.map((t) => html`<tr>
  <td data-label="Name"><a href="/templates/${t.id}"><b>${t.name}</b></a></td>
  <td data-label="Position">${t.position_name}</td>
  <td data-label="Times">${describeTemplateTimes(t)}</td>
  <td data-label="Hours" class="num">${fmtHours(templateDurationMinutes(t.start_time, t.end_time))}</td>
  <td data-label="Days">${fmtWeekdays(JSON.parse(t.weekdays))}</td>
</tr>`)}
</tbody></table>` : html`<p class="muted">No templates yet.</p>`}`);
  });

  route('GET', '/templates/new', 'manager', (ctx) => {
    const first = ctx.db.prepare('SELECT id FROM position ORDER BY name LIMIT 1').get();
    form(ctx, { values: { name: '', position_id: first?.id || '', start_time: '09:00', end_time: '17:00', weekdays: [1, 2, 3, 4, 5] } });
  });

  route('POST', '/templates', 'manager', (ctx) => {
    const { db } = ctx;
    const { values, errors } = read(db, ctx.form);
    if (errors.length) return form(ctx, { values, errors });
    const id = newId('tpl');
    tx(db, () => {
      db.prepare('INSERT INTO template (id, name, position_id, start_time, end_time, weekdays) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, values.name, values.position_id, values.start_time, values.end_time, JSON.stringify(values.weekdays));
      logEvent(db, { actor_id: ctx.person.id, type: 'template.created', data: { template_id: id, ...values } });
    });
    ctx.redirect('/templates', { type: 'ok', msg: `Template ${values.name} added.` });
  });

  const load = (ctx) => {
    const t = ctx.db.prepare('SELECT * FROM template WHERE id = ?').get(ctx.params.id);
    if (!t) ctx.fail(404, 'No such template.');
    return t;
  };

  route('GET', '/templates/:id', 'manager', (ctx) => {
    const t = load(ctx);
    if (!t) return;
    form(ctx, { tpl: t, values: { ...t, weekdays: JSON.parse(t.weekdays) } });
  });

  route('POST', '/templates/:id', 'manager', (ctx) => {
    const { db } = ctx;
    const t = load(ctx);
    if (!t) return;
    const { values, errors } = read(db, ctx.form);
    if (errors.length) return form(ctx, { tpl: t, values, errors });
    tx(db, () => {
      db.prepare('UPDATE template SET name = ?, position_id = ?, start_time = ?, end_time = ?, weekdays = ? WHERE id = ?')
        .run(values.name, values.position_id, values.start_time, values.end_time, JSON.stringify(values.weekdays), t.id);
      logEvent(db, { actor_id: ctx.person.id, type: 'template.changed', data: { template_id: t.id, before: { ...t, weekdays: JSON.parse(t.weekdays) }, after: values } });
    });
    ctx.redirect('/templates', { type: 'ok', msg: `Template ${values.name} saved.` });
  });

  route('POST', '/templates/:id/delete', 'manager', (ctx) => {
    const { db } = ctx;
    const t = load(ctx);
    if (!t) return;
    tx(db, () => {
      db.prepare('DELETE FROM template WHERE id = ?').run(t.id);
      logEvent(db, { actor_id: ctx.person.id, type: 'template.deleted', data: { template_id: t.id, name: t.name } });
    });
    ctx.redirect('/templates', { type: 'ok', msg: `Template ${t.name} deleted.` });
  });
}

export { WEEKDAYS };
