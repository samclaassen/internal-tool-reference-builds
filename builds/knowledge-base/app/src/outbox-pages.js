// Section 10, screen 9: Admin → Outbox. Every notification, newest first; open a row to read its body.
// Admin-only (checked by the caller with requireAdmin). Reading writes nothing (R18).
import { html, raw } from './html.js';
import { formatDate, localDate, localTime } from './time.js';

export function createOutboxScreens({ db, clock, reply, notFound, providerName }) {
  const when = (iso) => {
    if (!iso) return '';
    const ms = Date.parse(iso);
    return `${formatDate(localDate(ms, clock.timeZone()), clock.today())}, ${localTime(ms, clock.timeZone())}`;
  };

  const rowsQuery = `SELECT n.*, p.name AS person_name, c.number AS card_number
    FROM notification n JOIN person p ON p.id = n.person_id LEFT JOIN card c ON c.id = n.card_id`;

  function providerLine() {
    return providerName
      ? html`<p class="muted">Email provider: ${providerName}. Failed sends are retried by the scheduled job until they reach 5 attempts.</p>`
      : html`<p class="muted">No email provider is configured, so emails are marked <strong>logged</strong> instead of being sent.</p>`;
  }

  function statusBadge(s) {
    const cls = s === 'sent' || s === 'logged' ? 'verified' : s === 'failed' ? 'unverified' : 'soon';
    return html`<span class="badge ${cls}">${s}</span>`;
  }

  function jsonRow(n) {
    return {
      id: n.id, created_at: n.created_at, kind: n.kind, person: n.person_name, to_email: n.to_email,
      card: n.card_number ? `KB-${n.card_number}` : null, subject: n.subject, body: n.body, status: n.status,
      attempts: n.attempts, last_error: n.last_error, sent_at: n.sent_at,
    };
  }

  function outboxPage(ctx, adminNav) {
    const rows = db.prepare(`${rowsQuery} ORDER BY n.created_at DESC, n.rowid DESC`).all();
    const body = html`<h1>Admin</h1>
${adminNav('outbox')}
<h2>Outbox</h2>
${providerLine()}
${rows.length ? html`<table class="list" id="outbox">
<thead><tr><th>Time</th><th>Recipient</th><th>Kind</th><th>Subject</th><th>Status</th><th>Attempts</th><th>Last error</th></tr></thead>
<tbody>
${rows.map((n) => html`<tr data-notification="${n.id}">
  <td data-label="Time"><a href="/admin/outbox/${n.id}">${when(n.created_at)}</a></td>
  <td data-label="Recipient">${n.person_name} <span class="muted">${n.to_email}</span></td>
  <td data-label="Kind">${n.kind}</td>
  <td data-label="Subject"><a href="/admin/outbox/${n.id}">${n.subject}</a></td>
  <td data-label="Status">${statusBadge(n.status)}</td>
  <td data-label="Attempts">${n.attempts}</td>
  <td data-label="Last error">${n.last_error || raw('<span class="muted">–</span>')}</td>
</tr>`)}
</tbody>
</table>` : html`<p class="muted" id="outbox-empty">The outbox is empty.</p>`}`;
    return reply(ctx, 200, { title: 'Admin · Outbox', active: 'admin', body, json: { notifications: rows.map(jsonRow) } });
  }

  function notificationPage(ctx, adminNav, id) {
    const n = db.prepare(`${rowsQuery} WHERE n.id = ?`).get(id);
    if (!n) return notFound(ctx);
    const body = html`<h1>Admin</h1>
${adminNav('outbox')}
<p><a href="/admin/outbox">← Back to the outbox</a></p>
<div class="panel" id="notification">
  <h2 style="margin-top:0">${n.subject}</h2>
  <p class="muted">To ${n.person_name} &lt;${n.to_email}&gt; · ${n.kind}${n.card_number ? html` · <a href="/cards/${n.card_number}">KB-${n.card_number}</a>` : ''}</p>
  <p>${statusBadge(n.status)} · created ${when(n.created_at)}${n.sent_at ? html` · sent ${when(n.sent_at)}` : ''} · ${n.attempts} ${n.attempts === 1 ? 'attempt' : 'attempts'}</p>
  ${n.last_error ? html`<div class="alert">Last error: ${n.last_error}</div>` : ''}
  <pre id="notification-body" style="white-space:pre-wrap;overflow-wrap:anywhere;font:inherit;margin:0">${n.body}</pre>
</div>`;
    return reply(ctx, 200, { title: `Admin · ${n.subject}`, active: 'admin', body, json: jsonRow(n) });
  }

  return { outboxPage, notificationPage };
}
