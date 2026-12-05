import { html, raw } from '../html.js';
import { zonedParts, formatDate } from '../dates.js';
import { layout, send } from '../app.js';
import { listNotifications } from '../services/notifications.js';

const KINDS = { assigned: 'Assigned', cancelled: 'Cancelled', pre_start: 'Pre-start check', digest: 'Daily digest' };
const STATUSES = { pending: 'Pending', sent: 'Sent', logged: 'Logged (not sent)', failed: 'Failed' };

function renderOutbox(ctx) {
  const { db, clock } = ctx.app;
  const year = clock.today().slice(0, 4);
  const tz = clock.timeZone();
  const kind = Object.hasOwn(KINDS, ctx.url.searchParams.get('kind') ?? '') ? ctx.url.searchParams.get('kind') : '';
  const status = Object.hasOwn(STATUSES, ctx.url.searchParams.get('status') ?? '') ? ctx.url.searchParams.get('status') : '';
  const rows = listNotifications(db, { kind: kind || null, status: status || null });
  const when = (iso) => {
    if (!iso) return '';
    const p = zonedParts(Date.parse(iso), tz);
    return `${formatDate(p.date, year)}, ${p.time}`;
  };
  const provider = !!ctx.app.mailer;
  const body = html`<h1>Admin: Outbox</h1>
    <p class="muted">Every email is written here first, then sent. ${provider
      ? 'An email provider is configured.'
      : 'No email provider is configured, so emails are logged here, not sent.'}</p>
    <form method="get" action="/admin/outbox" class="filter">
      <label>Kind <select name="kind"><option value="">All</option>
        ${Object.entries(KINDS).map(([k, v]) => html`<option value="${k}"${k === kind ? raw(' selected') : ''}>${v}</option>`)}</select></label>
      <label>Status <select name="status"><option value="">All</option>
        ${Object.entries(STATUSES).map(([k, v]) => html`<option value="${k}"${k === status ? raw(' selected') : ''}>${v}</option>`)}</select></label>
      <button type="submit" class="secondary">Filter</button>
    </form>
    ${rows.length ? html`<table>
      <thead><tr><th>Created</th><th>Kind</th><th>To</th><th>Subject</th><th>Onboarding</th><th>Status</th></tr></thead>
      <tbody>${rows.map((n) => html`<tr id="notification-${n.id}">
        <td data-label="Created">${when(n.created_at)}</td>
        <td data-label="Kind">${KINDS[n.kind]}</td>
        <td data-label="To">${n.person_name ?? ''}<div class="muted">${n.to_email}</div></td>
        <td data-label="Subject"><details><summary>${n.subject}</summary><pre class="email-body">${n.body}</pre></details></td>
        <td data-label="Onboarding">${n.onboarding_id ? html`<a href="/onboardings/${n.onboarding_id}">${n.new_hire_name ?? 'Open'}</a>` : ''}</td>
        <td data-label="Status">${STATUSES[n.status]}${n.sent_at ? html`<div class="muted">${when(n.sent_at)}</div>` : ''}${n.error ? html`<div class="muted">${n.error}</div>` : ''}</td>
      </tr>`)}</tbody></table>` : html`<p class="muted">The outbox is empty.</p>`}`;
  return send(ctx, 200, layout(ctx, { title: 'Admin: Outbox', body }));
}

export function outboxRoutes() {
  return [
    { method: 'GET', pattern: /^\/admin\/outbox$/, peopleTeam: true, handler: (ctx) => renderOutbox(ctx) },
  ];
}
