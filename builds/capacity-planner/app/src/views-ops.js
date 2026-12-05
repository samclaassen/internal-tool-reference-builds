'use strict';
// HTML for Admin → Outbox (screen 12) and Export (screen 8). Buttons call the
// JSON API with fetch and show the server's error message inline.

const { esc, jsonScript, adminSubnav } = require('./views');

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// ------------------------------------------------------------------ Outbox

function outboxPage(ctx, { outbox, retried }) {
  const rows = outbox.notifications
    .map(
      (n) => `<tr data-testid="outbox-row" data-notification-id="${esc(n.id)}" data-status="${esc(n.status)}" data-kind="${esc(n.kind)}"
  class="clickable st-row-${esc(n.status)}" tabindex="0" onclick="toggleBody(this)" onkeydown="if(event.key==='Enter')toggleBody(this)">
  <td data-testid="outbox-time">${esc(n.time_text)}</td>
  <td data-testid="outbox-recipient" title="${esc(n.recipient_email)}">${esc(n.recipient_name)}</td>
  <td data-testid="outbox-kind">${esc(n.kind)}</td>
  <td data-testid="outbox-subject" class="wrap">${esc(n.subject)}</td>
  <td data-testid="outbox-status"><span class="ob ob-${esc(n.status)}">${esc(n.status)}</span></td>
  <td data-testid="outbox-attempts">${esc(n.attempts)}</td>
  <td data-testid="outbox-error" class="wrap">${esc(n.error || '')}</td>
</tr>`
    )
    .join('\n');
  const bodies = Object.fromEntries(outbox.notifications.map((n) => [n.id, { subject: n.subject, body: n.body, to: `${n.recipient_name} <${n.recipient_email}>` }]));
  let result = '';
  if (retried != null) result = retried === 0 ? 'No failed notifications to retry.' : `Retried ${plural(retried, 'notification', 'notifications')}.`;
  return `<style>
tr.clickable{cursor:pointer}
tr.clickable:hover td{background:#f3f7ff}
tr.open td{background:#eef3fb}
td.wrap{white-space:normal;min-width:220px}
.ob{font-size:12px;font-weight:600;border-radius:3px;padding:0 5px}
.ob-failed{background:#c62828;color:#fff}
.ob-queued{background:#ffc04d;color:#5c3b00}
.ob-logged{background:#e3e6ea;color:#333}
.ob-sent{background:#d6f0dc;color:#1b5e20}
pre.mail{white-space:pre-wrap;font:inherit;margin:6px 0;background:#fff;border:1px solid #ddd;border-radius:4px;padding:8px}
</style>
<h1>Admin → Outbox</h1>
${adminSubnav('outbox')}
<p data-testid="outbox-summary" class="muted">${plural(outbox.total, 'notification', 'notifications')}, newest first · ${outbox.failed} failed (<span data-testid="outbox-retryable-count">${outbox.retryable}</span> with fewer than 5 attempts). Click a row to read it.</p>
<div class="actions"><button type="button" data-testid="outbox-retry-failed" onclick="retryFailed(this)">Retry failed</button>
<span data-testid="outbox-retry-result">${esc(result)}</span></div>
<p class="err" data-testid="outbox-page-error"></p>
<div class="table-wrap"><table data-testid="outbox-table">
<thead><tr><th>Time</th><th>Recipient</th><th>Kind</th><th>Subject</th><th>Status</th><th>Attempts</th><th>Error</th></tr></thead>
<tbody id="outbox-body-rows">${rows || '<tr data-testid="outbox-empty"><td colspan="7" class="muted">No notifications yet.</td></tr>'}</tbody></table></div>
<table hidden><tbody><tr id="outbox-body-row" data-testid="outbox-body-row"><td colspan="7" class="wrap">
  <div class="muted" data-testid="outbox-body-to"></div>
  <strong data-testid="outbox-body-subject"></strong>
  <pre class="mail" data-testid="outbox-body"></pre>
  <button type="button" data-testid="outbox-body-close" onclick="closeBody()">Close</button>
</td></tr></tbody></table>
${jsonScript('outbox-data', bodies)}
<script>
const OUTBOX = JSON.parse(document.getElementById('outbox-data').textContent);
const bodyRow = document.getElementById('outbox-body-row');
let openRow = null;
function closeBody() {
  if (openRow) openRow.classList.remove('open');
  openRow = null;
  bodyRow.remove();
}
function toggleBody(tr) {
  if (openRow === tr) return closeBody();
  closeBody();
  const n = OUTBOX[tr.dataset.notificationId];
  bodyRow.querySelector('[data-testid="outbox-body-to"]').textContent = 'To ' + n.to;
  bodyRow.querySelector('[data-testid="outbox-body-subject"]').textContent = n.subject;
  bodyRow.querySelector('[data-testid="outbox-body"]').textContent = n.body;
  tr.after(bodyRow);
  tr.classList.add('open');
  openRow = tr;
}
async function retryFailed(btn) {
  showError('outbox-page-error', '');
  btn.disabled = true;
  try {
    const r = await api('POST', '/api/admin/outbox/retry-failed', {});
    location.href = '/admin/outbox?retried=' + r.retried;
  } catch (e) { btn.disabled = false; showError('outbox-page-error', e.message); }
}
</script>`;
}

// ------------------------------------------------------------------ Export

function exportPage(ctx, { first, last, checked, error }) {
  const c = checked || {};
  const files = c.filenames || {};
  const link = (key, label, url, filename, rows) => `<li style="margin:8px 0">
  <a class="btn primary" data-testid="export-${key}" href="${esc(url || '#')}">${label}</a>
  <span data-testid="export-${key}-filename" class="muted">${esc(filename || '')}</span>
  <span data-testid="export-${key}-rows" class="muted">${rows == null ? '' : esc(plural(rows, 'row', 'rows'))}</span>
</li>`;
  return `<h1>Export</h1>
<form class="panel" data-testid="export-form" onsubmit="event.preventDefault()">
  <div class="row">
    <div><label for="export-first-week">First week</label><input type="date" id="export-first-week" data-testid="export-first-week" value="${esc(first)}"></div>
    <div><label for="export-last-week">Last week</label><input type="date" id="export-last-week" data-testid="export-last-week" value="${esc(last)}"></div>
  </div>
  <p class="muted" style="margin:8px 0 0">Weeks start on a Monday. Up to 52 weeks.</p>
  <p class="err" data-testid="export-error">${esc(error || '')}</p>
  <ul style="list-style:none;padding:0;margin:8px 0 0">
  ${link('weekly-load', 'Weekly load CSV', c.weekly_load_url, files.weekly_load, c.weekly_load_rows)}
  ${link('bookings', 'Bookings CSV', c.bookings_url, files.bookings, c.bookings_rows)}
  </ul>
</form>
<script>
const firstEl = document.getElementById('export-first-week');
const lastEl = document.getElementById('export-last-week');
function rowsText(n) { return n + (n === 1 ? ' row' : ' rows'); }
async function checkRange() {
  const qs = 'first_week=' + encodeURIComponent(firstEl.value) + '&last_week=' + encodeURIComponent(lastEl.value);
  try {
    const c = await api('GET', '/api/export/check?' + qs);
    showError('export-error', '');
    for (const [key, url, file, rows] of [['weekly-load', c.weekly_load_url, c.filenames.weekly_load, c.weekly_load_rows], ['bookings', c.bookings_url, c.filenames.bookings, c.bookings_rows]]) {
      tid('export-' + key).setAttribute('href', url);
      tid('export-' + key + '-filename').textContent = file;
      tid('export-' + key + '-rows').textContent = rowsText(rows);
    }
    return c;
  } catch (e) {
    showError('export-error', e.message);
    for (const key of ['weekly-load', 'bookings']) {
      tid('export-' + key).setAttribute('href', '#');
      tid('export-' + key + '-filename').textContent = '';
      tid('export-' + key + '-rows').textContent = '';
    }
    return null;
  }
}
firstEl.addEventListener('change', checkRange);
lastEl.addEventListener('change', checkRange);
for (const key of ['weekly-load', 'bookings']) {
  tid('export-' + key).addEventListener('click', async (ev) => {
    ev.preventDefault();
    const c = await checkRange();
    if (c) location.href = key === 'weekly-load' ? c.weekly_load_url : c.bookings_url;
  });
}
</script>`;
}

module.exports = { outboxPage, exportPage };
