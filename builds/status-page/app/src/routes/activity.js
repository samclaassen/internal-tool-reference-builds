// Activity log (R12): every change by a person, the schedule or automation, newest first. Read-only.
import { esc } from '../html.js';
import { layout } from '../views/layout.js';
import { listTeam, parseJson } from '../model.js';
import { STATUS_LABELS, UPDATE_STATUS_LABELS } from '../status.js';
import { formatDateTime, fromIso } from '../time.js';

const PAGE_SIZE = 100;

export function actorLabel(actor, team) {
  if (actor === 'schedule') return 'schedule';
  if (actor === 'automation') return 'automation';
  if (actor === 'visitor') return 'visitor';
  if (actor === 'outbox') return 'outbox (failed emails)';
  const m = team.get(actor);
  return m ? m.name : actor;
}

const st = (s) => STATUS_LABELS[s] || UPDATE_STATUS_LABELS[s] || s;
const compList = (obj) =>
  obj && Object.keys(obj).length
    ? Object.entries(obj)
        .map(([name, s]) => `${name} ${st(s).toLowerCase()}`)
        .join(', ')
    : '';

const emailsText = (d) => (typeof d.emails === 'number' ? `; ${d.emails} email${d.emails === 1 ? '' : 's'} to subscribers` : '');

// One plain-English line per event.
export function describeEvent(type, d) {
  switch (type) {
    case 'incident.created':
      return `Created draft ${d.incident} "${d.title}"${d.template ? ` from the template "${d.template}"` : ''}`;
    case 'incident.draft_saved':
      return `Saved draft ${d.incident} "${d.title}"`;
    case 'incident.published':
      return `Published ${d.incident} as ${st(d.status).toLowerCase()}${compList(d.applied) ? `; ${compList(d.applied)}` : ''}${d.notify ? ' (notify on)' : ' (notify off)'}${emailsText(d)}`;
    case 'incident.updated':
      return `Posted an update (${st(d.status).toLowerCase()}) to ${d.incident}${compList(d.applied) ? `; ${compList(d.applied)}` : ''}${d.notify === undefined ? '' : d.notify ? ' (notify on)' : ' (notify off)'}${emailsText(d)}`;
    case 'incident.resolved':
      return `Resolved ${d.incident}${compList(d.applied) ? `; ${compList(d.applied)}` : ''}${emailsText(d)}`;
    case 'incident.details_changed':
      return `Changed the title or impact of ${d.incident}`;
    case 'incident.deleted':
      return `Deleted draft ${d.incident} "${d.title}"`;
    case 'incident.update_corrected':
      return `Corrected the text of a ${st(d.update_status).toLowerCase()} update on ${d.incident}. Original: "${d.original}"`;
    case 'incident.postmortem_added':
      return `Added a postmortem to ${d.incident}`;
    case 'incident.postmortem_edited':
      return `Edited the postmortem of ${d.incident} (the previous text is in Details)`;
    case 'incident.postmortem_removed':
      return `Removed the postmortem of ${d.incident} (the text is in Details)`;
    case 'automation.reported':
      return `Monitor reported ${d.component}: ${st(d.status).toLowerCase()} (was ${st(d.previous).toLowerCase()}); ${
        {
          draft_created: `created draft ${d.incident}, public page unchanged`,
          draft_updated: `updated draft ${d.incident}, public page unchanged`,
          published: `published ${d.incident}`,
          updated: `posted an update to ${d.incident}`,
          resolved: `resolved ${d.incident}`,
          reported_only: `${d.incident} is already open; auto-publish off, nothing changed`,
          recovery_reported: d.incident ? `recovery emailed to the team; ${d.incident} left for a person` : 'recovery emailed to the team',
        }[d.action] || d.action
      }${d.auto_publish ? ' (auto-publish on)' : ''}`;
    case 'automation.settings_changed':
      return `Changed automation for ${d.component}: auto-publish ${d.to?.auto_publish ? 'on' : 'off'}, template ${d.to?.template ? `"${d.to.template}"` : 'none'}`;
    case 'automation.token_regenerated':
      return `Regenerated the automation token for ${d.component}`;
    case 'component.status_changed':
      return `Set ${d.component} from ${st(d.from).toLowerCase()} to ${st(d.to).toLowerCase()}`;
    case 'component.created':
      return `Added component ${d.name}`;
    case 'component.updated':
      return `Edited component ${d.to?.name || ''}`;
    case 'component.moved':
      return 'Reordered components';
    case 'component.deleted':
      return `Deleted component ${d.name}`;
    case 'group.created':
      return `Added group ${d.name}`;
    case 'group.updated':
      return `Renamed group ${d.from?.name} to ${d.to?.name}`;
    case 'group.moved':
      return 'Reordered groups';
    case 'group.deleted':
      return `Deleted group ${d.name}`;
    case 'maintenance.scheduled':
      return `Scheduled ${d.maintenance} "${d.title}"${d.notify ? ' (notify on)' : ' (notify off)'}${emailsText(d)}`;
    case 'maintenance.updated':
      return `Edited ${d.maintenance} (${Object.keys(d.to || {}).join(', ')})`;
    case 'maintenance.started':
      return `Started ${d.maintenance} "${d.title}"${d.early ? ' early' : ''}${compList(d.applied) ? `; ${compList(d.applied)}` : ''}${emailsText(d)}`;
    case 'maintenance.completed':
      return `Completed ${d.maintenance} "${d.title}"${d.early ? ' early' : ''}${compList(d.applied) ? `; ${compList(d.applied)}` : ''}${emailsText(d)}`;
    case 'maintenance.cancelled':
      return `Cancelled ${d.maintenance} "${d.title}"${emailsText(d)}`;
    case 'maintenance.reminder_due':
      return `Reminder: ${d.maintenance} "${d.title}" starts in 1 hour${emailsText(d)}`;
    case 'template.created':
      return `Added template "${d.name}"`;
    case 'template.updated':
      return `Edited template "${d.to?.name}"`;
    case 'template.deleted':
      return `Deleted template "${d.name}"`;
    case 'team.added':
      return `Added team member ${d.name} (${d.role})`;
    case 'team.updated':
      return `Edited team member ${d.to?.name}`;
    case 'team.signed_in':
      return 'Signed in';
    case 'subscriber.requested':
      return `Subscribe request for ${d.email} (${{ new: 'new, confirmation sent', resent: 'not confirmed yet, confirmation resent', already_confirmed: 'already subscribed, confirmation resent', resubscribed: 'unsubscribed earlier, confirmation sent' }[d.outcome] || d.outcome})`;
    case 'subscriber.confirmed':
      return `${d.email} confirmed their subscription`;
    case 'subscriber.updated':
      return `${d.email} changed their components to ${(d.to || []).join(', ')}`;
    case 'subscriber.unsubscribed':
      return `${d.email} unsubscribed${d.reason ? ` (${d.reason})` : ''}`;
    case 'subscriber.resubscribed':
      return `${d.email} subscribed again`;
    case 'subscriber.removed':
      return `Removed subscriber ${d.email}`;
    case 'settings.updated':
      return `Changed settings (${Object.keys(d.to || {}).join(', ') || 'no changes'})`;
    default:
      return type;
  }
}

export function activityPage(ctx) {
  const { db, settings, url } = ctx;
  const tz = settings.time_zone;
  const teamList = listTeam(db);
  const team = new Map(teamList.map((m) => [m.id, m]));
  const actor = url.searchParams.get('actor') || '';
  const area = url.searchParams.get('area') || '';
  const page = Math.max(1, Number(url.searchParams.get('page')) || 1);
  const where = [];
  const args = [];
  if (actor) {
    where.push('actor = ?');
    args.push(actor);
  }
  if (area) {
    where.push('type LIKE ?');
    args.push(`${area}.%`);
  }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = db.prepare(`SELECT COUNT(*) AS n FROM events ${w}`).get(...args).n;
  const rows = db
    .prepare(`SELECT * FROM events ${w} ORDER BY at DESC, rowid DESC LIMIT ? OFFSET ?`)
    .all(...args, PAGE_SIZE, (page - 1) * PAGE_SIZE);
  const actorOptions = [['', 'Everyone'], ...teamList.map((m) => [m.id, m.name]), ['schedule', 'schedule'], ['automation', 'automation'], ['visitor', 'visitor'], ['outbox', 'outbox']]
    .map(([v, l]) => `<option value="${esc(v)}"${v === actor ? ' selected' : ''}>${esc(l)}</option>`)
    .join('');
  const areas = [['', 'Everything'], ['incident', 'Incidents'], ['maintenance', 'Maintenance'], ['component', 'Components'], ['group', 'Groups'], ['template', 'Templates'], ['automation', 'Automation'], ['subscriber', 'Subscribers'], ['team', 'Team'], ['settings', 'Settings']];
  const areaOptions = areas.map(([v, l]) => `<option value="${v}"${v === area ? ' selected' : ''}>${l}</option>`).join('');
  const body = `<h1>Activity log</h1>
<p class="small muted">Every change by a team member, the schedule or automation. Entries are never edited or deleted.</p>
<form method="get" action="/admin/activity" class="row card">
  <div><label for="act-actor">Who</label><select id="act-actor" name="actor">${actorOptions}</select></div>
  <div><label for="act-area">What</label><select id="act-area" name="area">${areaOptions}</select></div>
  <div style="flex:0 0 auto"><button type="submit">Filter</button></div>
</form>
<table class="activity-log"><thead><tr><th>When</th><th>Who</th><th>What</th></tr></thead><tbody>${
    rows
      .map((e) => {
        const d = parseJson(e.data, {});
        return `<tr class="event" data-type="${esc(e.type)}" data-actor="${esc(e.actor)}"><td class="small">${esc(formatDateTime(fromIso(e.at), tz))}</td><td class="event-actor">${esc(actorLabel(e.actor, team))}</td><td><span class="event-text">${esc(describeEvent(e.type, d))}</span> <span class="pill">${esc(e.type)}</span>
<details class="small"><summary>Details</summary><pre>${esc(JSON.stringify(d, null, 2))}</pre></details></td></tr>`;
      })
      .join('') || '<tr><td colspan="3" class="muted">No activity.</td></tr>'
  }</tbody></table>
<p class="small">${total} entr${total === 1 ? 'y' : 'ies'}.${
    page > 1 ? ` <a href="/admin/activity?${new URLSearchParams({ actor, area, page: String(page - 1) })}">Newer</a>` : ''
  }${page * PAGE_SIZE < total ? ` <a href="/admin/activity?${new URLSearchParams({ actor, area, page: String(page + 1) })}">Older</a>` : ''}</p>`;
  return ctx.html(layout(ctx, { title: 'Activity log', body, area: 'admin' }));
}
