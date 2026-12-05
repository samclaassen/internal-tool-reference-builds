// Admin Maintenance screen: schedule, edit, start early, complete early, cancel (section 7).
import { esc } from '../html.js';
import { layout } from '../views/layout.js';
import { listComponents, listMaintenances, getComponent } from '../model.js';
import { formatWindow, fromIso, inputDate, inputTime, zonedToUtc } from '../time.js';
import { handleRuleError } from './incidents.js';
import {
  MAINTENANCE_LABELS,
  getMaintenanceByNumber,
  scheduleMaintenance,
  updateMaintenance,
  startMaintenanceNow,
  completeMaintenanceNow,
  cancelMaintenance,
} from '../maintenance.js';

function parseLocal(date, time, tz) {
  const dm = String(date || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const tm = String(time || '').match(/^(\d{2}):(\d{2})/);
  if (!dm || !tm) return NaN;
  return zonedToUtc(+dm[1], +dm[2], +dm[3], +tm[1], +tm[2], tz);
}

function readInput(ctx) {
  const { form, settings } = ctx;
  const tz = settings.time_zone;
  return {
    title: form.get('title'),
    message: form.get('message'),
    startsAt: parseLocal(form.get('start_date'), form.get('start_time'), tz),
    endsAt: parseLocal(form.get('end_date'), form.get('end_time'), tz),
    components: form.getAll('components'),
    notify: form.get('notify') === '1',
  };
}

function fields(ctx, prefix, m, { lockStart = false, lockComponents = false } = {}) {
  const tz = ctx.settings.time_zone;
  const comps = listComponents(ctx.db, { includeHidden: false });
  const start = m ? fromIso(m.starts_at) : ctx.now + 86400000;
  const end = m ? fromIso(m.ends_at) : ctx.now + 86400000 + 3600000;
  const chosen = new Set(m ? m.components : []);
  const dis = (b) => (b ? ' disabled' : '');
  return `<label for="${prefix}-title">Title</label><input id="${prefix}-title" type="text" name="title" value="${esc(m?.title || '')}" required maxlength="200">
  <label for="${prefix}-message">Message (optional, public)</label><textarea id="${prefix}-message" name="message" rows="3" maxlength="2000">${esc(m?.message || '')}</textarea>
  <div class="row">
    <div><label for="${prefix}-sd">Starts (${esc(tz)})</label><input id="${prefix}-sd" type="date" name="start_date" value="${inputDate(start, tz)}" required${dis(lockStart)}> <input type="time" name="start_time" value="${inputTime(start, tz)}" required aria-label="Start time"${dis(lockStart)}></div>
    <div><label for="${prefix}-ed">Ends (${esc(tz)})</label><input id="${prefix}-ed" type="date" name="end_date" value="${inputDate(end, tz)}" required> <input type="time" name="end_time" value="${inputTime(end, tz)}" required aria-label="End time"></div>
  </div>
  <fieldset><legend>Components</legend>${comps
    .map(
      (c) => `<label class="inline"><input type="checkbox" name="components" value="${esc(c.id)}"${chosen.has(c.id) ? ' checked' : ''}${dis(lockComponents)}> ${esc(c.name)}</label> `,
    )
    .join('')}</fieldset>
  <label class="inline"><input type="checkbox" name="notify" value="1"${!m || m.notify ? ' checked' : ''}${dis(lockComponents)}> Notify subscribers of these components</label>`;
}

export function maintenancePage(ctx) {
  const { db, settings } = ctx;
  const tz = settings.time_zone;
  const all = listMaintenances(db);
  const current = all.filter((m) => m.status === 'in_progress' || m.status === 'scheduled');
  const past = all.filter((m) => m.status === 'completed' || m.status === 'cancelled').reverse();
  const names = (m) => m.components.map((id) => getComponent(db, id)?.name || id).join(', ');

  const card = (m) => {
    const base = `/admin/maintenance/${esc(m.number)}`;
    const window = esc(formatWindow(fromIso(m.starts_at), fromIso(m.ends_at), tz));
    const head = `<h3>${esc(m.number)} · ${esc(m.title)} <span class="pill maintenance-status">${MAINTENANCE_LABELS[m.status]}</span></h3>
  <p class="small muted">${window} · ${esc(names(m))} · notify ${m.notify ? 'on' : 'off'}</p>`;
    if (m.status === 'completed' || m.status === 'cancelled') {
      return `<div class="card maintenance" id="${esc(m.number)}" data-number="${esc(m.number)}" data-status="${m.status}">${head}${m.message ? `<p>${esc(m.message)}</p>` : ''}</div>`;
    }
    const inProgress = m.status === 'in_progress';
    const actions = inProgress
      ? `<form method="post" action="${base}/complete"><button type="submit" class="primary">Complete now</button></form>`
      : `<form method="post" action="${base}/start"><button type="submit">Start now</button></form>
         <form method="post" action="${base}/cancel"><button type="submit" class="danger">Cancel maintenance</button></form>`;
    return `<div class="card maintenance" id="${esc(m.number)}" data-number="${esc(m.number)}" data-status="${m.status}">${head}
  <div class="actions">${actions}</div>
  <details><summary>Edit</summary>
  <form method="post" action="${base}">
    ${fields(ctx, `m-${m.number}`, m, { lockStart: inProgress, lockComponents: inProgress })}
    ${inProgress ? '<p class="small muted">While maintenance is in progress you can change the title, message and end time. An end time earlier than now completes it on the next run of the every-minute job.</p>' : ''}
    <div class="actions"><button type="submit" class="primary">Save maintenance</button></div>
  </form></details>
</div>`;
  };

  const body = `<h1>Maintenance</h1>
<p class="small muted">Maintenance starts and completes on time through the every-minute job, and you can start or complete it early by hand. With notify on, subscribers of the chosen components are emailed when it is scheduled, 1 hour before it starts, when it starts and when it completes; if they were told about it, they are emailed when it is cancelled.</p>
<div class="card"><h2 style="margin-top:0">Schedule maintenance</h2>
<form method="post" action="/admin/maintenance">
  ${fields(ctx, 'new-m', null)}
  <div class="actions"><button type="submit" class="primary">Schedule maintenance</button></div>
</form></div>
<h2>In progress and scheduled</h2>
${current.map(card).join('') || '<p class="muted">Nothing scheduled.</p>'}
<h2>Completed and cancelled</h2>
${past.map(card).join('') || '<p class="muted">None yet.</p>'}`;
  return ctx.html(layout(ctx, { title: 'Maintenance', body, area: 'admin' }));
}

export function scheduleAction(ctx) {
  try {
    const m = scheduleMaintenance(ctx.db, { member: ctx.member, now: ctx.now, input: readInput(ctx) });
    return ctx.ok(`${m.number} "${m.title}" is scheduled.`, `/admin/maintenance#${m.number}`);
  } catch (err) {
    return handleRuleError(ctx, err, '/admin/maintenance');
  }
}

function withMaintenance(ctx, number, fn) {
  const m = getMaintenanceByNumber(ctx.db, number);
  if (!m) return ctx.notFound('That maintenance does not exist.');
  try {
    return fn(m);
  } catch (err) {
    return handleRuleError(ctx, err, `/admin/maintenance#${m.number}`);
  }
}

export function updateAction(ctx, number) {
  return withMaintenance(ctx, number, (m) => {
    const input = readInput(ctx);
    if (m.status === 'in_progress') {
      input.startsAt = fromIso(m.starts_at);
      input.components = m.components;
    }
    updateMaintenance(ctx.db, m.id, { member: ctx.member, now: ctx.now, input });
    return ctx.ok(`${m.number} saved.`, `/admin/maintenance#${m.number}`);
  });
}

export function startAction(ctx, number) {
  return withMaintenance(ctx, number, (m) => {
    startMaintenanceNow(ctx.db, m.id, { member: ctx.member, now: ctx.now });
    return ctx.ok(`${m.number} started. Its components are under maintenance.`, `/admin/maintenance#${m.number}`);
  });
}

export function completeAction(ctx, number) {
  return withMaintenance(ctx, number, (m) => {
    completeMaintenanceNow(ctx.db, m.id, { member: ctx.member, now: ctx.now });
    return ctx.ok(`${m.number} completed.`, `/admin/maintenance#${m.number}`);
  });
}

export function cancelAction(ctx, number) {
  return withMaintenance(ctx, number, (m) => {
    cancelMaintenance(ctx.db, m.id, { member: ctx.member, now: ctx.now });
    return ctx.ok(`${m.number} cancelled.`, `/admin/maintenance#${m.number}`);
  });
}
