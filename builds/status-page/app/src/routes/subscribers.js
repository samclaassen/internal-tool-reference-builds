// Admin screens: Subscribers (admins only: search, export CSV, remove) and Outbox (team).
import { esc } from '../html.js';
import { layout } from '../views/layout.js';
import { formatDateTime, fromIso } from '../time.js';
import { listSubscribers, subscriberState, choiceNames, removeSubscriber, STATE_LABELS } from '../subscribers.js';
import { listOutbox, OUTBOX_KINDS, providerLabel } from '../outbox.js';
import { NOTIFICATION_STATUSES } from '../db.js';
import { handleRuleError } from './incidents.js';

function adminPage(ctx, title, body) {
  return ctx.html(layout(ctx, { title, body, area: 'admin' }));
}

const fmt = (ctx, iso) => (iso ? esc(formatDateTime(fromIso(iso), ctx.settings.time_zone)) : '—');

function filters(ctx) {
  const q = String(ctx.url.searchParams.get('q') || '').trim();
  const state = ctx.url.searchParams.get('state') || '';
  return { q, state: ['confirmed', 'pending', 'unsubscribed'].includes(state) ? state : '' };
}

// ---------- Subscribers ----------
export function subscribersPage(ctx) {
  const { db } = ctx;
  const { q, state } = filters(ctx);
  const rows = listSubscribers(db, { q, state });
  const all = listSubscribers(db);
  const counts = { confirmed: 0, pending: 0, unsubscribed: 0 };
  for (const s of all) counts[subscriberState(s)]++;
  const qs = new URLSearchParams({ ...(q ? { q } : {}), ...(state ? { state } : {}) }).toString();
  const stateOptions = [['', 'Everyone'], ['confirmed', 'Confirmed'], ['pending', 'Not confirmed yet'], ['unsubscribed', 'Unsubscribed']]
    .map(([v, l]) => `<option value="${v}"${v === state ? ' selected' : ''}>${l}</option>`)
    .join('');
  const body = `<h1>Subscribers</h1>
<p class="small muted">${counts.confirmed} confirmed · ${counts.pending} not confirmed yet · ${counts.unsubscribed} unsubscribed. Only confirmed subscribers get emails (R8).</p>
<form method="get" action="/admin/subscribers" class="row card">
  <div><label for="sub-q">Search by email</label><input id="sub-q" type="text" name="q" value="${esc(q)}"></div>
  <div><label for="sub-state">Status</label><select id="sub-state" name="state">${stateOptions}</select></div>
  <div style="flex:0 0 auto" class="actions"><button type="submit">Search</button> <a class="button" href="/admin/subscribers.csv${qs ? `?${esc(qs)}` : ''}">Export CSV</a></div>
</form>
<table class="subscribers"><thead><tr><th>Email</th><th>Status</th><th>Components</th><th>Confirmed</th><th>Unsubscribed</th><th></th></tr></thead><tbody>${
    rows
      .map((s) => {
        const st = subscriberState(s);
        return `<tr class="subscriber" data-email="${esc(s.email)}" data-state="${st}"><td>${esc(s.email)}</td><td>${STATE_LABELS[st]}</td><td>${esc(choiceNames(db, s).join(', '))}</td><td class="small">${fmt(ctx, s.confirmed_at)}</td><td class="small">${fmt(ctx, s.unsubscribed_at)}</td>
<td><form method="post" action="/admin/subscribers/${esc(s.id)}/remove"><button type="submit" class="danger" aria-label="Remove ${esc(s.email)}">Remove</button></form></td></tr>`;
      })
      .join('') || `<tr><td colspan="6" class="muted">${q || state ? 'No subscribers match.' : 'No subscribers yet.'}</td></tr>`
  }</tbody></table>
<p class="small muted">Remove deletes the subscriber. Emails already in the outbox stay there. To stop emails but keep the record, the subscriber can use their unsubscribe link.</p>`;
  return adminPage(ctx, 'Subscribers', body);
}

// CSV cell: quoted, and guarded against spreadsheet formula injection.
function csvCell(v) {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

export function subscribersCsv(ctx) {
  const { db } = ctx;
  const { q, state } = filters(ctx);
  const rows = listSubscribers(db, { q, state });
  const lines = [['email', 'status', 'components', 'confirmed_at', 'unsubscribed_at', 'created_ip'].map(csvCell).join(',')];
  for (const s of rows) {
    lines.push([s.email, subscriberState(s), choiceNames(db, s).join('; '), s.confirmed_at || '', s.unsubscribed_at || '', s.created_ip || ''].map(csvCell).join(','));
  }
  ctx.res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': 'attachment; filename="subscribers.csv"',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  ctx.res.end(ctx.req.method === 'HEAD' ? undefined : lines.join('\r\n') + '\r\n');
}

export function removeSubscriberAction(ctx, id) {
  try {
    const s = removeSubscriber(ctx.db, id, { member: ctx.member, now: ctx.now });
    return ctx.ok(`Removed ${s.email}.`, '/admin/subscribers');
  } catch (err) {
    return handleRuleError(ctx, err, '/admin/subscribers');
  }
}

// ---------- Outbox ----------
const PAGE_SIZE = 50;

// Escapes the plain-text body and turns its URLs into links, so a tester can open them.
function linkify(text) {
  return esc(text).replace(/https?:\/\/[^\s<>"']+/g, (url) => `<a href="${url}" rel="noopener noreferrer">${url}</a>`);
}

// Team sign-in links are only shown to the team member they were sent to.
function visibleBody(ctx, n) {
  if (n.kind === 'team_sign_in' && n.to_email !== String(ctx.member.email).toLowerCase()) {
    return n.body.replace(/https?:\/\/\S*sign-in\/verify\S*/g, '[sign-in link hidden: only the recipient can see it]');
  }
  return n.body;
}

export function outboxPage(ctx) {
  const { db, url } = ctx;
  const q = String(url.searchParams.get('q') || '').trim();
  const status = NOTIFICATION_STATUSES.includes(url.searchParams.get('status')) ? url.searchParams.get('status') : '';
  const kind = OUTBOX_KINDS[url.searchParams.get('kind')] ? url.searchParams.get('kind') : '';
  const page = Math.max(1, Number(url.searchParams.get('page')) || 1);
  const { total, rows } = listOutbox(db, { q, status, kind, limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE });
  const statusOptions = [['', 'Any status'], ...NOTIFICATION_STATUSES.map((s) => [s, s])]
    .map(([v, l]) => `<option value="${v}"${v === status ? ' selected' : ''}>${l}</option>`)
    .join('');
  const kindOptions = [['', 'Every kind'], ...Object.entries(OUTBOX_KINDS)]
    .map(([v, l]) => `<option value="${v}"${v === kind ? ' selected' : ''}>${esc(l)}</option>`)
    .join('');
  const items = rows
    .map((n) => {
      const headers = Object.entries(n.headers || {});
      return `<article class="card email" data-kind="${esc(n.kind)}" data-status="${esc(n.status)}" data-to="${esc(n.to_email)}">
  <p class="small muted" style="margin:0 0 4px"><span class="pill email-status">${esc(n.status)}</span> ${esc(OUTBOX_KINDS[n.kind] || n.kind)} · written ${n.created_at ? fmt(ctx, n.created_at) : '—'}${n.attempts ? ` · ${n.attempts} send attempt${n.attempts === 1 ? '' : 's'}` : ''}</p>
  <p style="margin:0"><strong>To:</strong> <span class="email-to">${esc(n.to_email)}</span></p>
  <p style="margin:0"><strong>Subject:</strong> <span class="email-subject">${esc(n.subject)}</span></p>
  ${headers.length ? `<p class="small" style="margin:0">${headers.map(([k, v]) => `<strong>${esc(k)}:</strong> <span class="email-header" data-header="${esc(k)}">${esc(v)}</span>`).join('<br>')}</p>` : ''}
  ${n.error ? `<p class="small" style="margin:0;color:#8a1c14"><strong>Error:</strong> ${esc(n.error)}</p>` : ''}
  <pre class="email-body">${linkify(visibleBody(ctx, n))}</pre>
</article>`;
    })
    .join('');
  const pager = (p) => `/admin/outbox?${new URLSearchParams({ q, status, kind, page: String(p) })}`;
  const body = `<h1>Outbox</h1>
<p class="small muted">Every email is written here first, then sent. Email provider: <strong class="email-provider">${esc(providerLabel(ctx.emailProvider))}</strong>. Failed emails are retried by the every-minute job (up to 3 attempts); three failures in a row unsubscribe the address. Newest first.</p>
<form method="get" action="/admin/outbox" class="row card">
  <div><label for="ob-q">Recipient or subject</label><input id="ob-q" type="text" name="q" value="${esc(q)}"></div>
  <div><label for="ob-status">Status</label><select id="ob-status" name="status">${statusOptions}</select></div>
  <div><label for="ob-kind">Kind</label><select id="ob-kind" name="kind">${kindOptions}</select></div>
  <div style="flex:0 0 auto"><button type="submit">Filter</button></div>
</form>
${items || '<p class="muted">No emails.</p>'}
<p class="small">${total} email${total === 1 ? '' : 's'}.${page > 1 ? ` <a href="${esc(pager(page - 1))}">Newer</a>` : ''}${page * PAGE_SIZE < total ? ` <a href="${esc(pager(page + 1))}">Older</a>` : ''}</p>`;
  return adminPage(ctx, 'Outbox', body);
}
