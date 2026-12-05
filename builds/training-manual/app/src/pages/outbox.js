'use strict';
// Screen 7: Outbox (admins). Every email the app writes, newest first, with its status.
const outbox = require('../outbox');
const clock = require('../clock');
const { HttpError } = require('../http');
const { h, layout } = require('../views');
const { fmtTimestamp } = require('../dates');

const KINDS = {
  assigned: 'Assigned',
  resign: 'Policy needs re-signing',
  due_soon: 'Due soon',
  overdue: 'Overdue',
  verification: 'Verification due',
  digest: 'Monday digest',
};
const STATUSES = ['queued', 'sent', 'failed', 'logged'];

function outboxPage(ctx, req) {
  if (!req.person.is_admin) throw new HttpError(403, 'Only admins can see the outbox.');
  const tz = clock.timeZone(ctx);
  const to = String(req.query.get('to') || '').trim();
  const kind = req.query.get('kind') || '';
  const status = req.query.get('status') || '';
  const rows = outbox.list(ctx, { to, kind: KINDS[kind] ? kind : '', status: STATUSES.includes(status) ? status : '' });
  const provider = outbox.providerName(ctx);
  const body = rows.map((n) => `<tr data-testid="outbox-row" data-id="${h(n.id)}" data-kind="${h(n.kind)}" data-status="${h(n.status)}">
      <td data-label="Written">${h(n.queued_at ? fmtTimestamp(n.queued_at, tz) : '')}</td>
      <td data-label="To" data-testid="outbox-to">${h(n.to_email)}</td>
      <td data-label="Email">
        <div><strong data-testid="outbox-subject">${h(n.subject)}</strong> <span class="muted" data-testid="outbox-kind">${h(KINDS[n.kind] || n.kind)}</span></div>
        <details><summary>Body</summary><pre class="email" data-testid="outbox-body">${h(n.body)}</pre></details>
        ${n.error ? `<div class="muted" data-testid="outbox-error">Error: ${h(n.error)}</div>` : ''}
      </td>
      <td data-label="Status"><span class="badge" data-testid="outbox-status">${h(n.status)}</span></td></tr>`).join('');
  const opt = (value, label, current) => `<option value="${h(value)}"${value === current ? ' selected' : ''}>${h(label)}</option>`;
  return layout(ctx, req, {
    title: 'Outbox',
    body: `<h1>Outbox</h1>
    <p class="card" data-testid="outbox-provider">${provider
    ? `Email provider: <strong>${h(provider)}</strong>. Emails are written here first, then sent.`
    : 'No email provider is configured: every email is written here and logged, not sent (status <strong>logged</strong>).'}</p>
    <form method="get" action="/admin/outbox" class="card row" data-testid="outbox-filters">
      <input type="text" name="to" value="${h(to)}" placeholder="Recipient contains…" style="flex:1;min-width:10rem" aria-label="Recipient" data-testid="outbox-filter-to">
      <select name="kind" style="width:auto" aria-label="Kind" data-testid="outbox-filter-kind">${opt('', 'All kinds', kind)}${Object.entries(KINDS).map(([k, l]) => opt(k, l, kind)).join('')}</select>
      <select name="status" style="width:auto" aria-label="Status" data-testid="outbox-filter-status">${opt('', 'All statuses', status)}${STATUSES.map((s) => opt(s, s, status)).join('')}</select>
      <button type="submit" class="small" data-testid="outbox-filter-submit">Filter</button>
    </form>
    <p class="muted" data-testid="outbox-count">${rows.length} email${rows.length === 1 ? '' : 's'}</p>
    <table class="stack" data-testid="outbox-table"><thead><tr><th>Written</th><th>To</th><th>Email</th><th>Status</th></tr></thead>
    <tbody>${body || '<tr><td colspan="4" data-testid="outbox-empty">No emails yet.</td></tr>'}</tbody></table>`,
  });
}

function register(r) {
  r.get('/admin/outbox', outboxPage);
}

module.exports = { register, KINDS };
