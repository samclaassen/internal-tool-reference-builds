// Server-rendered pages.
import { html, raw } from './html.js';
import { formatCents } from './money.js';
import { fmtDate, fmtDateShort, fmtDateLong, fmtTimestamp, addDays } from './dates.js';
import { INVOICE_FILTERS } from './queries.js';
import { COLUMNS } from './importer.js';

const CSS = `
:root { --ink:#1d2433; --muted:#5f6b7a; --line:#e3e7ee; --bg:#fafbfc; --accent:#2457c5; --warn:#a15c00; --bad:#b42318; --ok:#1a7f37; }
* { box-sizing: border-box; }
body { margin:0; font: 16px/1.55 system-ui, -apple-system, "Segoe UI", sans-serif; color: var(--ink); background: var(--bg); }
a { color: var(--accent); text-decoration: none; } a:hover { text-decoration: underline; }
header.top { background:#fff; border-bottom:1px solid var(--line); }
header.top .wrap { display:flex; align-items:center; gap:28px; padding:16px 32px; max-width:1200px; margin:0 auto; }
header.top .brand { font-weight:650; font-size:17px; }
nav a { margin-right:18px; color: var(--ink); padding:4px 0; }
nav a.on { border-bottom:2px solid var(--accent); }
header.top .who { margin-left:auto; color: var(--muted); font-size:14px; }
main { max-width:1200px; margin:0 auto; padding:32px; }
h1 { font-size:28px; margin:0 0 6px; font-weight:650; }
h2 { font-size:19px; margin:36px 0 12px; }
.sub { color: var(--muted); margin:0 0 24px; }
table { width:100%; border-collapse:collapse; background:#fff; border:1px solid var(--line); border-radius:8px; }
th, td { text-align:left; padding:11px 14px; border-bottom:1px solid var(--line); vertical-align:top; }
th { font-size:13px; color: var(--muted); font-weight:600; text-transform:uppercase; letter-spacing:.03em; }
td.num, th.num { text-align:right; font-variant-numeric: tabular-nums; }
tfoot td { font-weight:650; background:#f4f6f9; }
.cards { display:flex; gap:16px; flex-wrap:wrap; margin:0 0 24px; }
.card { background:#fff; border:1px solid var(--line); border-radius:10px; padding:16px 20px; min-width:190px; }
.card .k { color: var(--muted); font-size:13px; } .card .v { font-size:24px; font-weight:650; font-variant-numeric: tabular-nums; }
.filters a { display:inline-block; padding:6px 12px; border:1px solid var(--line); border-radius:999px; margin:0 8px 8px 0; background:#fff; color:var(--ink); font-size:14px; }
.filters a.on { background: var(--accent); border-color: var(--accent); color:#fff; }
.badge { display:inline-block; font-size:12px; padding:2px 8px; border-radius:999px; background:#eef1f6; color:var(--ink); margin:2px 4px 2px 0; white-space:nowrap; }
.badge.warn { background:#fff4e0; color: var(--warn); } .badge.bad { background:#fdecea; color: var(--bad); } .badge.ok { background:#e6f4ea; color: var(--ok); }
.muted { color: var(--muted); }
dl.facts { display:grid; grid-template-columns: 200px 1fr; gap:8px 20px; background:#fff; border:1px solid var(--line); border-radius:10px; padding:20px; margin:0; }
dl.facts dt { color: var(--muted); } dl.facts dd { margin:0; }
.timeline { list-style:none; padding:0; margin:0; background:#fff; border:1px solid var(--line); border-radius:10px; }
.timeline li { padding:12px 16px; border-bottom:1px solid var(--line); } .timeline li:last-child { border-bottom:0; }
.timeline .meta { font-size:13px; color: var(--muted); }
.flash { padding:12px 16px; border-radius:8px; margin:0 0 20px; background:#e6f4ea; color: var(--ok); }
.flash.err { background:#fdecea; color: var(--bad); }
form.stack label { display:block; margin:14px 0 4px; font-weight:600; font-size:14px; }
input[type=text], input[type=email], input[type=date], input[type=time], input[type=number], select, textarea { font: inherit; padding:8px 10px; border:1px solid #c9d0da; border-radius:6px; background:#fff; }
form.stack input[type=text], form.stack input[type=email], form.stack select, form.stack textarea { width:100%; max-width:520px; }
textarea { width:100%; min-height:180px; font-family: ui-monospace, Menlo, monospace; font-size:13px; }
button, .button { font: inherit; padding:8px 16px; border-radius:6px; border:1px solid var(--accent); background: var(--accent); color:#fff; cursor:pointer; }
button.secondary { background:#fff; color: var(--accent); }
.devbar { background:#fff8db; border-bottom:1px solid #ecd98b; font-size:14px; }
.devbar .wrap { max-width:1200px; margin:0 auto; padding:10px 32px; display:flex; gap:22px; flex-wrap:wrap; align-items:center; }
.devbar form { display:inline-flex; gap:6px; align-items:center; margin:0; }
.devbar button { padding:4px 10px; font-size:13px; } .devbar select, .devbar input { padding:3px 6px; font-size:13px; }
.devbar strong { color:#6b5200; }
.result-new { color: var(--ok); font-weight:600; } .result-updated { color: var(--accent); font-weight:600; }
.result-error { color: var(--bad); font-weight:600; } .result-unchanged { color: var(--muted); }
.actions { display:grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap:16px; }
.actions .card form.stack label:first-of-type { margin-top:4px; }
.actions .card h3 { margin:0 0 6px; font-size:16px; }
.actions .card input[type=text], .actions .card textarea, .actions .card select { width:100%; max-width:none; }
.actions .card textarea { min-height:70px; font-family: inherit; font-size:15px; }
button.danger { background: var(--bad); border-color: var(--bad); }
.callout { padding:12px 16px; border-radius:8px; margin:0 0 20px; background:#fff4e0; color: var(--warn); }
.signin { max-width:520px; margin:60px auto; background:#fff; border:1px solid var(--line); border-radius:12px; padding:32px; }
.people button { display:block; width:100%; text-align:left; margin:8px 0; background:#fff; color:var(--ink); border-color: var(--line); }
pre { white-space: pre-wrap; background:#fff; border:1px solid var(--line); border-radius:8px; padding:14px; font-size:13px; }
`;

const NAV = [
  { href: '/', label: 'Invoices', key: 'invoices' },
  { href: '/customers', label: 'Customers', key: 'customers' },
  { href: '/run', label: "Today's run", key: 'run' },
  { href: '/calls', label: 'Needs a call', key: 'calls' },
  { href: '/aging', label: 'Aging report', key: 'aging' },
  { href: '/reports/reminders', label: 'Reminders sent', key: 'reminders' },
  { href: '/import', label: 'Import', key: 'import', admin: true },
  { href: '/schedule', label: 'Schedule and templates', key: 'schedule', admin: true },
  { href: '/outbox', label: 'Outbox', key: 'outbox', admin: true },
  { href: '/settings', label: 'Settings', key: 'settings', admin: true },
];

function devBar(ctx) {
  if (!ctx.dev) return '';
  const d = ctx.devInfo;
  return html`<div class="devbar"><div class="wrap">
    <strong>Development</strong>
    <form method="post" action="/dev/sign-in-as">
      <label for="dev-person">Sign in as</label>
      <select id="dev-person" name="person_id">
        ${d.people.map((p) => html`<option value="${p.id}" ${ctx.person && ctx.person.id === p.id ? raw('selected') : ''}>${p.name} (${p.role})</option>`)}
      </select>
      <button type="submit">Switch</button>
    </form>
    <span>Clock: <b>${d.nowLabel}</b> <span class="muted">${d.tz}${d.offsetMs ? '' : ', real time'}</span></span>
    <form method="post" action="/dev/clock"><input type="hidden" name="days" value="1"><button type="submit" class="secondary">+1 day</button></form>
    <form method="post" action="/dev/clock"><input type="hidden" name="days" value="7"><button type="submit" class="secondary">+7 days</button></form>
    <form method="post" action="/dev/clock">
      <input type="date" name="date" value="${d.today}" aria-label="Date"><input type="time" name="time" value="${d.hm}" aria-label="Time">
      <button type="submit" class="secondary">Set clock</button>
    </form>
    <form method="post" action="/dev/run-job" title="Runs the scheduled job now (the same job as POST /jobs/reminders): the daily run if it is due, then the outbox.">
      <button type="submit">Run job now</button>
    </form>
    <form method="post" action="/dev/reset" onsubmit="return confirm('Wipe all data and reload the seed? The clock will be set to Thu, Oct 15, 2026 10:00.')">
      <button type="submit">Reset to seed data</button>
    </form>
  </div></div>`;
}

export function layout(ctx, { title, active, body, status }) {
  const nav = ctx.person
    ? NAV.filter((n) => !n.admin || ctx.person.role === 'admin')
      .map((n) => html`<a href="${n.href}" class="${n.key === active ? 'on' : ''}">${n.label}</a>`)
    : [];
  const flash = ctx.flash ? html`<div class="flash ${ctx.flashError ? 'err' : ''}">${ctx.flash}</div>` : '';
  return {
    status: status || 200,
    body: `<!doctype html>${html`<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · Invoice Reminders</title><style>${raw(CSS)}</style></head><body>
${devBar(ctx)}
<header class="top"><div class="wrap">
  <span class="brand">${ctx.settings ? ctx.settings.company_name : 'Invoice Reminders'} · Invoice Reminders</span>
  <nav>${nav}</nav>
  ${ctx.person ? html`<span class="who">${ctx.person.name} · ${ctx.person.role === 'admin' ? 'Admin' : 'Member'} · <form method="post" action="/signout" style="display:inline"><button class="secondary" style="padding:2px 8px;font-size:13px">Sign out</button></form></span>` : ''}
</div></header>
<main>${flash}${body}</main></body></html>`}`,
  };
}

function daysLabel(d) {
  if (d > 0) return `${d} day${d === 1 ? '' : 's'}`;
  if (d === 0) return 'Due today';
  return `Due in ${-d} day${d === -1 ? '' : 's'}`;
}

function statusBadges(inv) {
  const out = [];
  if (inv.status === 'disputed') out.push(html`<span class="badge bad">Disputed</span>`);
  else if (inv.status === 'paid') out.push(html`<span class="badge ok">Paid</span>`);
  else if (inv.status === 'written_off') out.push(html`<span class="badge">Written off</span>`);
  else out.push(html`<span class="badge">Open</span>`);
  if (inv.promised) out.push(html`<span class="badge warn">Promised by ${fmtDateShort(inv.promise_date)}</span>`);
  if (inv.customer_paused) out.push(html`<span class="badge warn">Customer paused</span>`);
  if (inv.not_in_latest_import) out.push(html`<span class="badge bad">Not in latest import</span>`);
  return out;
}

function lastReminder(inv) {
  return inv.last_step_name ? html`${inv.last_step_name} <span class="muted">· ${fmtDateShort(inv.last_sent_on)}</span>` : html`<span class="muted">None</span>`;
}

export function invoicesPage(ctx, { rows, filter, totals, allTotals }) {
  const body = html`
  <h1>Invoices</h1>
  <p class="sub">Open invoices as of ${fmtDateLong(ctx.today)}.</p>
  <div class="cards">
    <div class="card"><div class="k">Open invoices</div><div class="v" data-testid="open-count">${allTotals.count}</div></div>
    <div class="card"><div class="k">Open total</div><div class="v" data-testid="open-total">${formatCents(allTotals.total_cents)}</div></div>
    <div class="card"><div class="k">Overdue</div><div class="v" data-testid="overdue-total">${formatCents(allTotals.overdue_cents)}</div></div>
  </div>
  <div class="filters">
    ${Object.entries(INVOICE_FILTERS).map(([k, f]) => html`<a href="${k === 'all' ? '/' : `/?filter=${k}`}" class="${k === filter ? 'on' : ''}">${f.label}</a>`)}
  </div>
  <table>
    <thead><tr><th>Invoice</th><th>Customer</th><th>Due date</th><th>Days overdue</th><th class="num">Balance</th><th>Status</th><th>Last reminder</th></tr></thead>
    <tbody>
    ${rows.length ? rows.map((r) => html`<tr>
      <td><a href="/invoices/${r.id}">${r.number}</a></td>
      <td><a href="/customers/${r.customer_id}">${r.customer_name}</a></td>
      <td>${fmtDate(r.due_date)}</td>
      <td>${daysLabel(r.days_overdue)}</td>
      <td class="num">${formatCents(r.balance_cents)}</td>
      <td>${statusBadges(r)}</td>
      <td>${lastReminder(r)}</td>
    </tr>`) : html`<tr><td colspan="7" class="muted">No invoices match this filter.</td></tr>`}
    </tbody>
    <tfoot><tr><td colspan="4">${totals.count} invoice${totals.count === 1 ? '' : 's'} shown · overdue ${formatCents(totals.overdue_cents)}</td><td class="num">${formatCents(totals.total_cents)}</td><td colspan="2"></td></tr></tfoot>
  </table>`;
  return layout(ctx, { title: 'Invoices', active: 'invoices', body });
}

function notesList(notes, { showInvoice = false } = {}, tz) {
  if (!notes.length) return html`<p class="muted">No notes yet.</p>`;
  return html`<ul class="timeline">${notes.map((n) => html`<li>
    <div class="meta">${fmtTimestamp(n.at, tz)} · ${n.by_name || 'System'} · <span class="badge">${n.kind}</span>${showInvoice && n.invoice_number ? html` on <a href="/invoices/${n.invoice_id}">${n.invoice_number}</a>` : ''}</div>
    <div>${n.text}</div></li>`)}</ul>`;
}

export function invoicePage(ctx, inv) {
  const tz = ctx.settings.time_zone;
  const body = html`
  <p class="muted"><a href="/">Invoices</a> / ${inv.number}</p>
  <h1>${inv.number} <span class="muted" style="font-weight:400">· <a href="/customers/${inv.customer_id}">${inv.customer_name}</a></span></h1>
  <p class="sub">${statusBadges(inv)}</p>
  <dl class="facts">
    <dt>Balance</dt><dd><b>${formatCents(inv.balance_cents)}</b> of ${formatCents(inv.amount_cents)}</dd>
    <dt>Issue date</dt><dd>${fmtDate(inv.issue_date)}</dd>
    <dt>Due date</dt><dd>${fmtDate(inv.due_date)} <span class="muted">(${daysLabel(inv.days_overdue)}${inv.days_overdue > 0 ? ' overdue' : ''})</span></dd>
    <dt>Status</dt><dd>${inv.status.replace('_', ' ')}</dd>
    <dt>Promise date</dt><dd>${inv.promise_date ? fmtDate(inv.promise_date) : html`<span class="muted">None</span>`}</dd>
    <dt>Dispute reason</dt><dd>${inv.dispute_reason || html`<span class="muted">None</span>`}</dd>
    <dt>Pay link</dt><dd>${inv.pay_link ? html`<a href="${inv.pay_link}" rel="noopener">${inv.pay_link}</a>` : html`<span class="muted">None</span>`}</dd>
    <dt>Contact</dt><dd>${inv.contact_email || html`<span class="muted">No contact email</span>`}</dd>
    <dt>Customer paused</dt><dd>${inv.customer_paused ? `Yes: ${inv.paused_reason || ''}` : 'No'}</dd>
    <dt>Latest import</dt><dd>${inv.not_in_latest_import ? html`<span class="badge bad">Not in latest import</span>` : ''}${inv.last_imported_at ? `Last in an import ${fmtTimestamp(inv.last_imported_at, tz)}` : html`<span class="muted">Not imported yet</span>`}</dd>
  </dl>
  <h2>Payments</h2>
  ${inv.payments.length ? html`<table><thead><tr><th>Date</th><th class="num">Amount</th><th>Note</th><th>Recorded by</th></tr></thead><tbody>
    ${inv.payments.map((p) => html`<tr><td>${fmtDate(p.date)}</td><td class="num">${formatCents(p.amount_cents)}</td><td>${p.note || ''}</td><td>${p.recorded_by_name || ''}</td></tr>`)}
  </tbody></table>` : html`<p class="muted">No payments recorded.</p>`}
  <h2>Reminders sent</h2>
  ${inv.reminders.length ? html`<table><thead><tr><th>Step</th><th>Sent on</th><th>To</th><th>Cc</th><th>Status</th></tr></thead><tbody>
    ${inv.reminders.map((r) => html`<tr><td>${r.step_name}</td><td>${fmtDate(r.sent_on)}</td><td>${r.to_email || ''}</td><td>${r.cc || ''}</td><td>${r.notification_status || ''}</td></tr>`)}
  </tbody></table>` : html`<p class="muted">No reminders sent yet.</p>`}
  <h2>Notes</h2>
  ${notesList(inv.notes, {}, tz)}`;
  const callout = inv.needs_call
    ? html`<div class="callout" data-testid="needs-call">On the <a href="/calls">Needs a call</a> list: ${inv.needs_call.label}.</div>` : '';
  return layout(ctx, { title: inv.number, active: 'invoices', body: html`${callout}${body}${invoiceActions(ctx, inv)}` });
}

function invoiceActions(ctx, inv) {
  const isAdmin = ctx.person.role === 'admin';
  const owed = ['open', 'disputed'].includes(inv.status) && inv.balance_cents > 0;
  const cards = [];
  if (owed) {
    cards.push(html`<div class="card" id="payment"><h3>Record payment</h3>
      <form class="stack" method="post" action="/invoices/${inv.id}/payments">
        <label for="pay-amount">Amount (balance ${formatCents(inv.balance_cents)})</label>
        <input id="pay-amount" type="text" name="amount" inputmode="decimal" placeholder="${(inv.balance_cents / 100).toFixed(2)}" required>
        <label for="pay-date">Date received</label>
        <input id="pay-date" type="date" name="date" value="${ctx.today}" max="${ctx.today}" required>
        <label for="pay-note">Note (optional)</label>
        <input id="pay-note" type="text" name="note" placeholder="Check 4471, bank transfer…">
        <p><button type="submit">Record payment</button></p>
      </form>
      <p class="muted">A payment equal to the balance marks the invoice paid. A payment larger than the balance is refused.</p></div>`);
  }
  if (inv.status === 'open' && inv.balance_cents > 0) {
    const max = addDays(ctx.today, 30);
    cards.push(html`<div class="card" id="promise"><h3>Promise to pay</h3>
      <form class="stack" method="post" action="/invoices/${inv.id}/promise">
        <label for="promise-date">Promised date (within 30 days, by ${fmtDate(max)})</label>
        <input id="promise-date" type="date" name="promise_date" min="${ctx.today}" max="${max}" value="${inv.promised ? inv.promise_date : ''}" required>
        <label for="promise-note">Note (optional)</label>
        <input id="promise-note" type="text" name="note" placeholder="Who promised, and how">
        <p><button type="submit">${inv.promised ? 'Change promise' : 'Record promise'}</button></p>
      </form>
      <p class="muted">No reminders until the promised date has passed. If it is still unpaid the day after, the promise is marked broken, the account owner is emailed and reminders resume.</p></div>`);
    cards.push(html`<div class="card" id="dispute"><h3>Dispute</h3>
      <form class="stack" method="post" action="/invoices/${inv.id}/dispute">
        <label for="dispute-reason">Reason</label>
        <input id="dispute-reason" type="text" name="reason" required placeholder="What the customer disputes">
        <p><button type="submit" class="secondary">Mark disputed</button></p>
      </form>
      <p class="muted">Stops reminders for this invoice until the dispute is resolved.</p></div>`);
  }
  if (inv.status === 'disputed') {
    cards.push(html`<div class="card" id="dispute"><h3>Resolve the dispute</h3>
      <p>Disputed: ${inv.dispute_reason || ''}</p>
      <form class="stack" method="post" action="/invoices/${inv.id}/resolve-dispute">
        <label for="resolve-note">How was it resolved?</label>
        <textarea id="resolve-note" name="note" required></textarea>
        <p><button type="submit">Resolve and reopen</button></p>
      </form>
      <p class="muted">Reopens the invoice; reminders resume with its current step.</p></div>`);
  }
  cards.push(html`<div class="card" id="add-note"><h3>Add a note</h3>
    <form class="stack" method="post" action="/invoices/${inv.id}/notes">
      <label for="note-kind">Kind</label>
      <select id="note-kind" name="kind"><option value="note">Note</option><option value="call" ${inv.needs_call ? raw('selected') : ''}>Call</option></select>
      <label for="note-text">Note</label>
      <textarea id="note-text" name="text" required></textarea>
      <p><button type="submit" class="secondary">Add note</button></p>
    </form>
    <p class="muted">Notes can't be edited or deleted.</p></div>`);
  if (owed) {
    cards.push(isAdmin
      ? html`<div class="card" id="write-off"><h3>Write off</h3>
        <form class="stack" method="post" action="/invoices/${inv.id}/write-off" onsubmit="return confirm('Write off ${formatCents(inv.balance_cents)} on ${inv.number}? Its balance becomes $0.00.')">
          <label for="wo-reason">Reason</label>
          <input id="wo-reason" type="text" name="reason" required>
          <p><button type="submit" class="danger">Write off ${formatCents(inv.balance_cents)}</button></p>
        </form>
        <p class="muted">Admin only. Sets the balance to $0.00 and the status to written off.</p></div>`
      : html`<div class="card" id="write-off"><h3>Write off</h3><p class="muted">Only an admin (the finance lead) can write off an invoice.</p></div>`);
  }
  return html`<h2>Actions</h2><div class="actions">${cards}</div>`;
}

export function customersPage(ctx, customers) {
  const body = html`
  <h1>Customers</h1>
  <p class="sub">${customers.length} customers.</p>
  <table><thead><tr><th>Customer</th><th>Contact</th><th>Cc</th><th>Account owner</th><th>Paused</th><th class="num">Open invoices</th><th class="num">Open balance</th></tr></thead><tbody>
  ${customers.map((c) => html`<tr>
    <td><a href="/customers/${c.id}">${c.name}</a></td>
    <td>${c.contact_email || html`<span class="badge bad">No contact email</span>`}</td>
    <td>${c.cc_emails || html`<span class="muted">None</span>`}</td>
    <td>${c.owner_name || html`<span class="muted">Unassigned</span>`}</td>
    <td>${c.paused ? html`<span class="badge warn">Paused</span> ${c.paused_reason || ''}` : html`<span class="muted">No</span>`}</td>
    <td class="num">${c.open_count}</td>
    <td class="num">${formatCents(c.open_cents)}</td>
  </tr>`)}
  </tbody></table>`;
  return layout(ctx, { title: 'Customers', active: 'customers', body });
}

export function customerPage(ctx, c) {
  const tz = ctx.settings.time_zone;
  const body = html`
  <p class="muted"><a href="/customers">Customers</a> / ${c.name}</p>
  <h1>${c.name}</h1>
  <p class="sub">${c.paused ? html`<span class="badge warn">Paused</span> ${c.paused_reason || ''}` : 'Reminders active'}</p>
  <dl class="facts">
    <dt>Contact email</dt><dd>${c.contact_email || html`<span class="badge bad">No contact email</span>`}</dd>
    <dt>Cc</dt><dd>${c.cc_emails || html`<span class="muted">None</span>`}</dd>
    <dt>Account owner</dt><dd>${c.owner_name ? `${c.owner_name} (${c.owner_email})` : html`<span class="muted">Unassigned</span>`}</dd>
    <dt>Paused</dt><dd>${c.paused ? `Yes: ${c.paused_reason || ''}` : 'No'}</dd>
    <dt>Customer notes</dt><dd>${c.notes || html`<span class="muted">None</span>`}</dd>
  </dl>
  <h2>Invoices</h2>
  ${c.invoices.length ? html`<table><thead><tr><th>Invoice</th><th>Due date</th><th>Days overdue</th><th class="num">Amount</th><th class="num">Balance</th><th>Status</th><th>Last reminder</th></tr></thead><tbody>
  ${c.invoices.map((r) => html`<tr><td><a href="/invoices/${r.id}">${r.number}</a></td><td>${fmtDate(r.due_date)}</td>
    <td>${r.status === 'open' || r.status === 'disputed' ? daysLabel(r.days_overdue) : ''}</td>
    <td class="num">${formatCents(r.amount_cents)}</td><td class="num">${formatCents(r.balance_cents)}</td>
    <td>${statusBadges({ ...r, customer_paused: 0 })}</td><td>${lastReminder(r)}</td></tr>`)}
  </tbody></table>` : html`<p class="muted">No invoices.</p>`}
  <h2>Reminders for this customer</h2>
  <div class="card" style="max-width:640px" id="pause">
  ${c.paused ? html`
    <p><span class="badge warn">Paused</span> ${c.paused_reason || ''}. None of ${c.name}'s invoices get reminders.</p>
    <form class="stack" method="post" action="/customers/${c.id}/resume">
      <label for="resume-note">Note (optional)</label>
      <input id="resume-note" type="text" name="note">
      <p><button type="submit">Resume reminders</button></p>
    </form>` : html`
    <p>Pausing stops reminders for every invoice of ${c.name} until you resume.</p>
    <form class="stack" method="post" action="/customers/${c.id}/pause">
      <label for="pause-reason">Reason</label>
      <input id="pause-reason" type="text" name="reason" required>
      <p><button type="submit" class="secondary">Pause customer</button></p>
    </form>`}
  </div>
  <h2>Notes</h2>
  ${notesList(c.timeline, { showInvoice: true }, tz)}`;
  return layout(ctx, { title: c.name, active: 'customers', body });
}

function agingTabs(view) {
  return html`<div style="display:flex;align-items:flex-start;flex-wrap:wrap;gap:12px">
    <div class="filters">
      <a href="/aging?view=customer" class="${view === 'customer' ? 'on' : ''}">By customer</a>
      <a href="/aging" class="${view === 'summary' ? 'on' : ''}">Totals by bucket</a>
    </div>
    <a class="button" style="margin-left:auto;color:#fff" href="/aging/export.csv" download title="One row per customer, then the totals">Export CSV</a>
  </div>`;
}

export function agingPage(ctx, report) {
  const body = html`
  <h1>Aging report</h1>
  <p class="sub">Open balances by days overdue, as of ${fmtDateLong(ctx.today)}.</p>
  ${agingTabs('summary')}
  <table><thead><tr><th>Bucket</th><th class="num">Invoices</th><th class="num">Balance</th></tr></thead><tbody>
  ${report.buckets.map((b) => html`<tr data-bucket="${b.key}"><td>${b.label}</td><td class="num">${b.count}</td><td class="num">${formatCents(b.cents)}</td></tr>`)}
  </tbody><tfoot><tr><td>Total</td><td class="num">${report.count}</td><td class="num">${formatCents(report.total_cents)}</td></tr></tfoot></table>`;
  return layout(ctx, { title: 'Aging report', active: 'aging', body });
}

/** Screen 6 by customer: balances by customer in the five buckets, with totals. */
export function agingByCustomerPage(ctx, report) {
  const cell = (cents) => (cents ? formatCents(cents) : html`<span class="muted">${formatCents(0)}</span>`);
  const body = html`
  <h1>Aging report</h1>
  <p class="sub">Open balances by customer and days overdue, as of ${fmtDateLong(ctx.today)}. Disputed invoices and paused customers are included: the money is still owed.</p>
  ${agingTabs('customer')}
  <table data-testid="aging-by-customer" style="margin-top:8px"><thead><tr><th>Customer</th>
    ${report.buckets.map((b) => html`<th class="num">${b.label}</th>`)}<th class="num">Total</th></tr></thead><tbody>
  ${report.customers.length ? report.customers.map((c) => html`<tr data-customer="${c.customer_name}">
    <td><a href="/customers/${c.customer_id}">${c.customer_name}</a>${c.paused ? html` <span class="badge warn">Paused</span>` : ''}
      <div class="muted" style="font-size:13px">${c.count} invoice${c.count === 1 ? '' : 's'}</div></td>
    ${report.buckets.map((b) => html`<td class="num" data-bucket="${b.key}">${cell(c.buckets[b.key])}</td>`)}
    <td class="num"><b>${formatCents(c.total_cents)}</b></td></tr>`)
    : html`<tr><td colspan="${report.buckets.length + 2}" class="muted">No open balances.</td></tr>`}
  </tbody><tfoot><tr data-customer="Total"><td>Total <span class="muted" style="font-weight:400">(${report.totals.count} invoice${report.totals.count === 1 ? '' : 's'})</span></td>
    ${report.buckets.map((b) => html`<td class="num" data-bucket="${b.key}">${formatCents(report.totals.buckets[b.key])}</td>`)}
    <td class="num">${formatCents(report.totals.total_cents)}</td></tr></tfoot></table>`;
  return layout(ctx, { title: 'Aging report by customer', active: 'aging', body });
}

/** The reminders-sent report (section 12): every reminder email in a date range. */
export function remindersReportPage(ctx, { report, range, presets, error, values }) {
  const isAdmin = ctx.person && ctx.person.role === 'admin';
  const exportHref = report ? `/reports/reminders/export.csv?from=${report.from}&to=${report.to}` : null;
  const statuses = report ? Object.entries(report.totals.by_status) : [];
  const body = html`
  <h1>Reminders sent</h1>
  <p class="sub">Every reminder email the run wrote, by the day it went out. Held: the sending switch was off, so it never reached the customer.</p>
  ${error ? html`<div class="flash err">${error}</div>` : ''}
  <div class="filters">
    ${presets.map((p) => html`<a href="/reports/reminders?range=${p.key}" class="${range && range.preset === p.key ? 'on' : ''}">${p.label}</a>`)}
  </div>
  <form method="get" action="/reports/reminders" style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:0 0 20px">
    <label for="from">From</label><input id="from" type="date" name="from" value="${values.from}">
    <label for="to">To</label><input id="to" type="date" name="to" value="${values.to}">
    <button type="submit" class="secondary">Show</button>
    ${exportHref ? html`<a class="button" style="margin-left:auto;color:#fff" href="${exportHref}" download>Export CSV</a>` : ''}
  </form>
  ${report ? html`
  <p data-testid="reminders-summary"><b>${fmtDate(report.from)}</b> to <b>${fmtDate(report.to)}</b>: ${report.totals.emails} email${report.totals.emails === 1 ? '' : 's'} covering ${report.totals.invoices} invoice${report.totals.invoices === 1 ? '' : 's'}${statuses.length ? html` · ${statuses.map(([st, n]) => html`${statusBadge(st)}${n} `)}` : ''}</p>
  <table><thead><tr><th>Date</th><th>Customer</th><th>Invoices</th><th>Step</th><th>To</th><th>Cc</th><th>Status</th></tr></thead><tbody>
  ${report.emails.length ? report.emails.map((e) => html`<tr data-customer="${e.customer_name}">
    <td>${fmtDate(e.date)}</td>
    <td><a href="/customers/${e.customer_id}">${e.customer_name}</a></td>
    <td>${e.invoices.map((i, n) => html`${n ? ', ' : ''}<a href="/invoices/${i.invoice_id}">${i.number}</a>${e.invoices.length > 1 ? html` <span class="muted">(${i.step_name})</span>` : ''}`)}</td>
    <td>${e.step_name}</td>
    <td>${e.to}</td>
    <td>${e.cc || html`<span class="muted">None</span>`}</td>
    <td>${statusBadge(e.status)}${isAdmin && e.notification_id ? html` <a href="/outbox/${e.notification_id}">View</a>` : ''}${e.error ? html` <span class="muted">${e.error}</span>` : ''}</td>
  </tr>`) : html`<tr><td colspan="7" class="muted">No reminders were sent in this range.</td></tr>`}
  </tbody></table>` : ''}`;
  return layout(ctx, { title: 'Reminders sent', active: 'reminders', body, status: error ? 400 : 200 });
}

export function importPage(ctx, { runs, error, csv }) {
  const tz = ctx.settings.time_zone;
  const body = html`
  <h1>Import invoices</h1>
  <p class="sub">Upload a CSV of all open invoices exported from your accounting software. You will see a preview of every row first; nothing changes until you press Import.</p>
  ${error ? html`<div class="flash err">${error}</div>` : ''}
  <form class="stack" method="post" action="/import/preview" enctype="multipart/form-data">
    <label for="file">CSV file</label>
    <input id="file" type="file" name="file" accept=".csv,text/csv">
    <label for="csv">Or paste the CSV</label>
    <textarea id="csv" name="csv" placeholder="${COLUMNS.join(',')}">${csv || ''}</textarea>
    <p class="muted">Columns: ${COLUMNS.join(', ')}. Dates as YYYY-MM-DD, amounts as plain numbers (1200.00).</p>
    <button type="submit">Check file</button>
  </form>
  <h2>Recent imports</h2>
  ${runs.length ? html`<table><thead><tr><th>When</th><th>By</th><th>File</th><th class="num">New</th><th class="num">Updated</th><th class="num">Unchanged</th><th class="num">Errors</th><th class="num">Not in file</th></tr></thead><tbody>
  ${runs.map((r) => html`<tr><td><a href="/import/runs/${r.id}">${fmtTimestamp(r.at, tz)}</a></td><td>${r.by_name || ''}</td><td>${r.file_name}</td>
    <td class="num">${r.new_count}</td><td class="num">${r.updated_count}</td><td class="num">${r.unchanged_count}</td><td class="num">${r.error_count}</td><td class="num">${r.missing_count}</td></tr>`)}
  </tbody></table>` : html`<p class="muted">No imports yet.</p>`}`;
  return layout(ctx, { title: 'Import', active: 'import', body });
}

function planTable(plan) {
  return html`
  <div class="cards">
    <div class="card"><div class="k">New</div><div class="v" data-testid="count-new">${plan.counts.new}</div></div>
    <div class="card"><div class="k">Updated</div><div class="v" data-testid="count-updated">${plan.counts.updated}</div></div>
    <div class="card"><div class="k">Unchanged</div><div class="v" data-testid="count-unchanged">${plan.counts.unchanged}</div></div>
    <div class="card"><div class="k">Errors</div><div class="v" data-testid="count-errors">${plan.counts.errors}</div></div>
    <div class="card"><div class="k">Not in file</div><div class="v" data-testid="count-missing">${plan.counts.missing}</div></div>
  </div>
  <table><thead><tr><th>Line</th><th>Invoice</th><th>Customer</th><th>Due date</th><th class="num">Balance</th><th>Result</th><th>Details</th></tr></thead><tbody>
  ${plan.rows.map((r) => html`<tr>
    <td>${r.line}</td><td>${r.invoice_number || html`<span class="muted">(none)</span>`}</td><td>${r.customer}</td><td>${r.due_date}</td>
    <td class="num">${r.balance_cents != null ? formatCents(r.balance_cents) : r.balance}</td>
    <td class="result-${r.result}">${{ new: 'New', updated: 'Updated', unchanged: 'Unchanged', error: 'Error' }[r.result]}</td>
    <td>${r.result === 'error' ? r.reasons.join('; ') : r.changes.join('; ')}</td>
  </tr>`)}
  </tbody></table>
  <h2>Not in this file</h2>
  ${plan.missing.length ? html`<p class="muted">These open invoices are in the app but not in the file. They will be flagged "Not in latest import" for someone to check. They are never marked paid automatically.</p>
  <table><thead><tr><th>Invoice</th><th>Customer</th><th>Due date</th><th class="num">Balance</th></tr></thead><tbody>
  ${plan.missing.map((m) => html`<tr><td><a href="/invoices/${m.id}">${m.number}</a></td><td>${m.customer_name}</td><td>${fmtDate(m.due_date)}</td><td class="num">${formatCents(m.balance_cents)}</td></tr>`)}
  </tbody></table>` : html`<p class="muted">Every open invoice in the app is in the file.</p>`}`;
}

export function importPreviewPage(ctx, { plan, csvB64, fileName }) {
  const body = html`
  <p class="muted"><a href="/import">Import</a> / Preview</p>
  <h1>Preview: ${fileName}</h1>
  <p class="sub">Nothing has changed yet. Rows with errors will be skipped.</p>
  ${planTable(plan)}
  <form method="post" action="/import/apply" style="margin-top:28px">
    <input type="hidden" name="csv_b64" value="${csvB64}">
    <input type="hidden" name="file_name" value="${fileName}">
    <button type="submit">Import</button> <a href="/import" style="margin-left:12px">Cancel</a>
  </form>`;
  return layout(ctx, { title: 'Import preview', active: 'import', body });
}

export function importResultPage(ctx, { run }) {
  const tz = ctx.settings.time_zone;
  const body = html`
  <p class="muted"><a href="/import">Import</a> / Result</p>
  <h1>Import finished</h1>
  <p class="sub">${run.file_name} · ${fmtTimestamp(run.at, tz)} · by ${run.by_name || ''}</p>
  <div class="cards">
    <div class="card"><div class="k">New</div><div class="v">${run.new_count}</div></div>
    <div class="card"><div class="k">Updated</div><div class="v">${run.updated_count}</div></div>
    <div class="card"><div class="k">Unchanged</div><div class="v">${run.unchanged_count}</div></div>
    <div class="card"><div class="k">Errors</div><div class="v">${run.error_count}</div></div>
    <div class="card"><div class="k">Not in file</div><div class="v">${run.missing_count}</div></div>
  </div>
  <p><a href="/">Back to invoices</a> · <a href="/?filter=not_in_import">Invoices not in the latest import</a></p>`;
  return layout(ctx, { title: 'Import finished', active: 'import', body });
}

export function settingsPage(ctx, { values, errors = {}, hasTransport = false }) {
  const s = ctx.settings;
  const field = (name, label, type = 'text') => html`
    <label for="${name}">${label}</label>
    <input id="${name}" type="${type}" name="${name}" value="${values[name] ?? ''}">
    ${errors[name] ? html`<div class="result-error">${errors[name]}</div>` : ''}`;
  const body = html`
  <h1>Settings</h1>
  <p class="sub">Admin only.</p>
  <form class="stack" method="post" action="/settings">
    ${field('company_name', 'Company name')}
    ${field('from_name', 'From name')}
    ${field('from_email', 'From email', 'email')}
    ${field('reply_to', 'Reply-to', 'email')}
    ${field('time_zone', 'Time zone (IANA name, such as America/New_York)')}
    ${field('send_time', 'Send time (24-hour, company time zone; business days only)', 'time')}
    <label><input type="hidden" name="account_owner_cc_on_final" value="0"><input type="checkbox" name="account_owner_cc_on_final" value="1" ${Number(values.account_owner_cc_on_final) === 1 ? raw('checked') : ''}> Copy the account owner on the Final notice</label>
    ${errors.account_owner_cc_on_final ? html`<div class="result-error">${errors.account_owner_cc_on_final}</div>` : ''}
    <p style="margin-top:22px"><button type="submit">Save settings</button></p>
  </form>
  <h2>Sending to customers</h2>
  <div class="card" style="max-width:720px">
    ${s.sending_enabled
    ? html`<p><span class="badge ok">On</span> Reminders are sent to customers${hasTransport ? '' : html` <span class="muted">(no email provider is configured, so they are logged, not delivered)</span>`}.</p>
      <form method="post" action="/settings/sending"><input type="hidden" name="enabled" value="0"><button type="submit" class="secondary">Turn sending off</button></form>`
    : html`<p><span class="badge warn">Off</span> Every reminder is held in the outbox and nothing reaches a customer.</p>
      <form method="post" action="/settings/sending"><input type="hidden" name="enabled" value="1"><button type="submit">Turn sending on…</button></form>`}
  </div>
  <p class="muted">Reminders go out once a day at the send time above, Monday to Friday. See <a href="/schedule">Schedule and templates</a> and <a href="/run">Today's run</a>.</p>`;
  return layout(ctx, { title: 'Settings', active: 'settings', body });
}

export function signInPage(ctx, { denied, domain, prodHelp }) {
  const people = ctx.dev ? ctx.devInfo.people : [];
  const body = html`<div class="signin">
    <h1>Sign in</h1>
    ${denied ? html`<div class="flash err" data-testid="denied">${denied}</div>` : ''}
    ${ctx.dev ? html`
      <p class="sub">Development sign-in. Pick a person, or type any email to see what the sign-in check does with it.</p>
      <form class="people" method="post" action="/dev/sign-in-as">
        ${people.map((p) => html`<button type="submit" name="person_id" value="${p.id}">${p.name} <span class="muted">· ${p.email} · ${p.role}</span></button>`)}
      </form>
      <form class="stack" method="post" action="/signin">
        <label for="email">Signed-in email (simulates the identity provider)</label>
        <input id="email" type="email" name="email" placeholder="someone@${domain}">
        <p><button type="submit">Sign in</button></p>
      </form>` : html`<p class="sub">${prodHelp}</p>`}
    <p class="muted">Only @${domain} accounts that belong to an active person can sign in.</p>
  </div>`;
  return layout({ ...ctx, person: null }, { title: 'Sign in', body, status: denied ? 403 : 200 });
}

export function messagePage(ctx, { title, message, status }) {
  return layout(ctx, { title, status, body: html`<h1>${title}</h1><p class="sub">${message}</p><p><a href="/">Back to invoices</a></p>` });
}

// ---------- Phase 2: Today's run, Schedule and templates, Outbox ----------

export function timeLabel(iso, tz) {
  return fmtTimestamp(iso, tz);
}

const STATUS_BADGE = { held: 'warn', queued: '', sent: 'ok', logged: '', failed: 'bad' };
const statusBadge = (st) => html`<span class="badge ${STATUS_BADGE[st] || ''}">${st}</span>`;

function emailInvoicesTable(e) {
  return html`<table><thead><tr><th>Invoice</th><th>Due date</th><th>Days overdue</th><th>Step</th><th class="num">Balance</th></tr></thead><tbody>
    ${e.invoices.map((i) => html`<tr><td><a href="/invoices/${i.invoice_id}">${i.number}</a></td><td>${fmtDate(i.due_date)}</td>
      <td>${daysLabel(i.days_overdue)}</td><td>${i.step_name}</td><td class="num">${formatCents(i.balance_cents)}</td></tr>`)}
  </tbody><tfoot><tr><td colspan="4">Total</td><td class="num" data-testid="email-total">${formatCents(e.total_cents)}</td></tr></tfoot></table>`;
}

function emailCard(e, { showStatus = false } = {}) {
  return html`<div class="card" style="margin:0 0 18px" data-customer="${e.customer_name}">
    <div style="display:flex;gap:12px;align-items:baseline;flex-wrap:wrap">
      <h3 style="margin:0;font-size:18px"><a href="/customers/${e.customer_id}">${e.customer_name}</a></h3>
      <span class="badge ${e.is_final ? 'bad' : ''}">${e.step_name}</span>
      ${showStatus ? statusBadge(e.status) : ''}
      ${showStatus && e.notification_id ? html`<a href="/outbox/${e.notification_id}">View in outbox</a>` : ''}
    </div>
    <dl class="facts" style="margin:12px 0;padding:12px 16px;grid-template-columns:110px 1fr">
      <dt>To</dt><dd>${e.to}</dd>
      <dt>Cc</dt><dd>${e.cc || html`<span class="muted">None</span>`}${e.owner_copied ? html` <span class="muted">(account owner ${e.owner_name})</span>` : ''}</dd>
      <dt>Template</dt><dd>${e.template_name}</dd>
      <dt>Subject</dt><dd>${e.subject}</dd>
    </dl>
    ${emailInvoicesTable(e)}
    <details style="margin-top:10px"><summary>Email text</summary><pre>${e.body}</pre></details>
  </div>`;
}

function skippedTable(skipped) {
  if (!skipped.length) return html`<p class="muted">Nothing skipped.</p>`;
  return html`<table><thead><tr><th>Customer</th><th>Invoice</th><th>Due date</th><th class="num">Balance</th><th>Reason</th></tr></thead><tbody>
    ${skipped.map((k) => html`<tr data-skip="${k.reason_code}"><td><a href="/customers/${k.customer_id}">${k.customer_name}</a></td>
      <td><a href="/invoices/${k.invoice_id}">${k.number}</a></td><td>${fmtDate(k.due_date)}</td>
      <td class="num">${formatCents(k.balance_cents)}</td><td>${k.reason}</td></tr>`)}
  </tbody></table>`;
}

export function runPage(ctx, { schedule: sc, preview, recent, email_provider_configured: hasTransport }) {
  const tz = ctx.settings.time_zone;
  const isAdmin = ctx.person.role === 'admin';
  const run = sc.todays_run;
  const nextIsToday = sc.next_run_date === sc.today;
  let state;
  if (!sc.business_day) state = html`Today is ${fmtDateLong(sc.today)}: no reminders go out at weekends. The next run is <b>${fmtDateLong(sc.next_run_date)} at ${sc.send_time}</b>.`;
  else if (run) state = html`Today's run happened at <b>${fmtTimestamp(run.at, tz)}</b> (${run.actor === 'job' ? 'by the scheduled job' : run.actor.startsWith('dev') ? 'from the development bar' : 'by Run now'}). The next run is ${fmtDateLong(sc.next_run_date)} at ${sc.send_time}.`;
  else if (!sc.after_send_time) state = html`Today's run starts at <b>${sc.send_time}</b> (the job checks every 15 minutes).`;
  else state = html`Today's run is due: the job will do it within 15 minutes, or an admin can press Run now.`;
  const canRun = isAdmin && sc.due_now;
  const sendingNote = preview.sending_enabled
    ? html`<div class="flash">Sending is on: these emails will be sent to customers${hasTransport ? '' : ' (no email provider is configured, so they will be logged)'}.</div>`
    : html`<div class="flash err" style="background:#fff4e0;color:#a15c00">Sending to customers is off: every email below will be written to the outbox as <b>held</b> and nothing reaches a customer.</div>`;

  const body = html`
  <h1>Today's run</h1>
  <p class="sub">${state}</p>
  ${run ? html`
    <h2>Result of today's run</h2>
    <p class="muted">${run.emails} email${run.emails === 1 ? '' : 's'} covering ${run.invoices} invoice${run.invoices === 1 ? '' : 's'}, written to the outbox as ${run.sending_enabled ? 'queued for sending' : 'held'}; ${run.skipped} invoice${run.skipped === 1 ? '' : 's'} skipped.</p>
    ${run.result.emails.length ? run.result.emails.map((e) => emailCard(e, { showStatus: true })) : html`<p class="muted">No emails.</p>`}
    <h3>Skipped in this run</h3>
    ${skippedTable(run.result.skipped)}
    <h2>Preview of the next run (${fmtDateLong(sc.next_run_date)})</h2>` : html`
    <h2>Preview${nextIsToday ? '' : html` of the next run (${fmtDateLong(sc.next_run_date)})`}</h2>`}
  <p class="muted">Exactly what the run would send and skip if it ran with today's data. The run checks every invoice again when it happens.</p>
  ${sendingNote}
  ${canRun ? html`<form method="post" action="/run" onsubmit="return confirm('Run today\\'s reminders now? Only one run happens a day.')" style="margin:0 0 20px"><button type="submit">Run now</button></form>` : ''}
  <h3 data-testid="send-count">${preview.emails.length} email${preview.emails.length === 1 ? '' : 's'} to send</h3>
  ${preview.emails.length ? preview.emails.map((e) => emailCard(e)) : html`<p class="muted">Nothing to send.</p>`}
  <h3>Skipped</h3>
  ${skippedTable(preview.skipped)}
  ${recent.length ? html`<h2>Recent runs</h2>
  <table><thead><tr><th>Date</th><th>Ran at</th><th>By</th><th class="num">Emails</th><th class="num">Invoices</th><th class="num">Skipped</th><th>Sending</th></tr></thead><tbody>
  ${recent.map((r) => html`<tr><td>${fmtDateLong(r.run_date)}</td><td>${fmtTimestamp(r.at, tz)}</td><td>${r.actor}</td><td class="num">${r.emails}</td><td class="num">${r.invoices}</td><td class="num">${r.skipped}</td><td>${r.sending_enabled ? 'On' : 'Off (held)'}</td></tr>`)}
  </tbody></table>` : ''}`;
  return layout(ctx, { title: "Today's run", active: 'run', body });
}

function offsetLabel(d) {
  if (d === 0) return 'On the due date';
  return d < 0 ? `${-d} day${d === -1 ? '' : 's'} before due` : `${d} day${d === 1 ? '' : 's'} after due`;
}

export function schedulePage(ctx, { steps, templates }) {
  const body = html`
  <h1>Schedule and templates</h1>
  <p class="sub">Reminders go out at ${ctx.settings.send_time} on business days. Each invoice gets each step once; a step that falls on a weekend is due the next business day. Each customer gets one email a day, using the template of their most overdue invoice's step. The last step is the Final notice${ctx.settings.account_owner_cc_on_final ? ', which copies the account owner' : ''}.</p>
  <h2>Steps</h2>
  <table><thead><tr><th>#</th><th>Step</th><th>When</th><th>Template</th><th>Active</th><th></th></tr></thead><tbody>
  ${steps.map((s, i) => html`<tr><td>${s.position}</td><td>${s.name}${i === steps.length - 1 ? html` <span class="badge bad">Final notice</span>` : ''}</td>
    <td>${s.offset_days > 0 ? '+' : ''}${s.offset_days} <span class="muted">(${offsetLabel(s.offset_days)})</span></td>
    <td><a href="/schedule/templates/${s.template_id}">${s.template_name}</a></td>
    <td>${s.active ? html`<span class="badge ok">On</span>` : html`<span class="badge">Off</span>`}</td>
    <td><a href="/schedule/steps/${s.id}">Edit</a></td></tr>`)}
  </tbody></table>
  <p><a href="/schedule/steps/new">Add a step</a></p>
  <h2>Templates</h2>
  <table><thead><tr><th>Template</th><th>Subject</th><th>Used by</th><th></th></tr></thead><tbody>
  ${templates.map((t) => html`<tr><td>${t.name}</td><td>${t.subject}</td><td>${t.used_by.length ? t.used_by.join(', ') : html`<span class="muted">No step</span>`}</td><td><a href="/schedule/templates/${t.id}">Edit</a></td></tr>`)}
  </tbody></table>
  <p><a href="/schedule/templates/new">Add a template</a></p>
  <p class="muted">Merge fields: ${MERGE_FIELDS_LIST}.</p>`;
  return layout(ctx, { title: 'Schedule and templates', active: 'schedule', body });
}

const MERGE_FIELDS_LIST = ['customer_name', 'invoice_table', 'total_due', 'oldest_days_overdue', 'pay_links', 'from_name'].map((f) => `{${f}}`).join(', ');

const fieldError = (errors, k) => (errors[k] ? html`<div class="result-error" data-error="${k}">${errors[k]}</div>` : '');

export function stepEditPage(ctx, { step, values, errors, templates }) {
  const v = values || {};
  const body = html`
  <p class="muted"><a href="/schedule">Schedule and templates</a> / ${step ? step.name : 'New step'}</p>
  <h1>${step ? `Edit step: ${step.name}` : 'Add a step'}</h1>
  ${Object.keys(errors).length ? html`<div class="flash err">Please fix the fields below.</div>` : ''}
  <form class="stack" method="post" action="${step ? `/schedule/steps/${step.id}` : '/schedule/steps/new'}">
    <label for="name">Name</label>
    <input id="name" type="text" name="name" value="${v.name ?? ''}">${fieldError(errors, 'name')}
    <label for="offset_days">Days from the due date (negative is before it, 0 is the due date)</label>
    <input id="offset_days" type="number" name="offset_days" step="1" value="${v.offset_days ?? ''}">${fieldError(errors, 'offset_days')}
    <label for="template_id">Template</label>
    <select id="template_id" name="template_id">
      <option value="">Choose…</option>
      ${templates.map((t) => html`<option value="${t.id}" ${t.id === v.template_id ? raw('selected') : ''}>${t.name}</option>`)}
    </select>${fieldError(errors, 'template_id')}
    <label><input type="hidden" name="active" value="0"><input type="checkbox" name="active" value="1" ${Number(v.active) === 1 || v.active === 'on' ? raw('checked') : ''}> Active</label>
    <p class="muted">A step that is turned off is never sent. Invoices whose step is turned off get the latest earlier active step, if it wasn't sent.</p>
    <p style="margin-top:22px"><button type="submit">Save step</button> <a href="/schedule" style="margin-left:12px">Cancel</a></p>
  </form>`;
  return layout(ctx, { title: step ? step.name : 'New step', active: 'schedule', body });
}

export function templateEditPage(ctx, { template, values, errors, sample, usedBy }) {
  const v = values || {};
  const body = html`
  <p class="muted"><a href="/schedule">Schedule and templates</a> / ${template ? template.name : 'New template'}</p>
  <h1>${template ? `Edit template: ${template.name}` : 'Add a template'}</h1>
  ${template ? html`<p class="sub">Used by: ${usedBy.length ? usedBy.join(', ') : 'no step yet'}.</p>` : ''}
  ${Object.keys(errors).length ? html`<div class="flash err" data-testid="template-errors">${Object.values(errors).join(' ')}</div>` : ''}
  <form class="stack" method="post" action="${template ? `/schedule/templates/${template.id}` : '/schedule/templates/new'}">
    <label for="name">Name</label>
    <input id="name" type="text" name="name" value="${v.name ?? ''}">${fieldError(errors, 'name')}
    <label for="subject">Subject</label>
    <input id="subject" type="text" name="subject" value="${v.subject ?? ''}">${fieldError(errors, 'subject')}
    <label for="body">Body</label>
    <textarea id="body" name="body" style="min-height:300px">${v.body ?? ''}</textarea>${fieldError(errors, 'body')}
    <p class="muted">Merge fields you can use: ${MERGE_FIELDS_LIST}. Any other {field} is refused.</p>
    <p style="margin-top:22px"><button type="submit">Save template</button> <a href="/schedule" style="margin-left:12px">Cancel</a></p>
  </form>
  ${sample ? html`<h2>Sample</h2><p class="muted">With a made-up customer and two invoices.</p>
    <dl class="facts"><dt>Subject</dt><dd>${sample.subject}</dd></dl><pre>${sample.body}</pre>` : ''}`;
  return layout(ctx, { title: template ? template.name : 'New template', active: 'schedule', body });
}

export function outboxPage(ctx, { items, counts, status, hasTransport }) {
  const tz = ctx.settings.time_zone;
  const tabs = [['', 'All', counts.all], ...['held', 'queued', 'sent', 'logged', 'failed'].map((s) => [s, s[0].toUpperCase() + s.slice(1), counts[s]])];
  const body = html`
  <h1>Outbox</h1>
  <p class="sub">Every email is written here first, then sent. Held: the sending switch was off, so it never reaches the customer. Logged: no email provider is configured${hasTransport ? '' : ' (as on this server)'}, so it was recorded, not delivered. Sending to customers is <b>${ctx.settings.sending_enabled ? 'on' : 'off'}</b>.</p>
  <div class="filters">
    ${tabs.map(([k, label, n]) => html`<a href="${k ? `/outbox?status=${k}` : '/outbox'}" class="${(status || '') === k ? 'on' : ''}">${label} (${n})</a>`)}
  </div>
  <table><thead><tr><th>When</th><th>Kind</th><th>To</th><th>Cc</th><th>Subject</th><th>Status</th></tr></thead><tbody>
  ${items.length ? items.map((n) => html`<tr data-status="${n.status}"><td>${fmtTimestamp(n.at, tz)}</td><td>${n.kind.replace(/_/g, ' ')}</td><td>${n.to_email}</td><td>${n.cc}</td>
    <td><a href="/outbox/${n.id}">${n.subject}</a></td><td>${statusBadge(n.status)}${n.error ? html` <span class="muted">${n.error}</span>` : ''}</td></tr>`)
    : html`<tr><td colspan="6" class="muted">No emails.</td></tr>`}
  </tbody></table>`;
  return layout(ctx, { title: 'Outbox', active: 'outbox', body });
}

export function outboxItemPage(ctx, n) {
  const tz = ctx.settings.time_zone;
  const body = html`
  <p class="muted"><a href="/outbox">Outbox</a> / Email</p>
  <h1>${n.subject}</h1>
  <p class="sub">${statusBadge(n.status)} ${n.error || ''}</p>
  <dl class="facts">
    <dt>Written</dt><dd>${fmtTimestamp(n.at, tz)}</dd>
    <dt>Kind</dt><dd>${n.kind.replace(/_/g, ' ')}</dd>
    <dt>From</dt><dd>${ctx.settings.from_name} &lt;${ctx.settings.from_email}&gt;, reply-to ${ctx.settings.reply_to}</dd>
    <dt>To</dt><dd>${n.to_email}</dd>
    <dt>Cc</dt><dd>${n.cc || html`<span class="muted">None</span>`}</dd>
    ${n.reminders.length ? html`<dt>Reminders</dt><dd>${n.reminders.map((r) => html`<a href="/invoices/${r.invoice_id}">${r.number}</a> (${r.step_name}, ${fmtDate(r.sent_on)}) `)}</dd>` : ''}
  </dl>
  <pre>${n.body}</pre>`;
  return layout(ctx, { title: 'Outbox email', active: 'outbox', body });
}

export function sendingConfirmPage(ctx, { hasTransport }) {
  const body = html`
  <p class="muted"><a href="/settings">Settings</a> / Sending switch</p>
  <h1>Turn on sending to customers?</h1>
  <p class="sub">From the next run, reminders will be sent to your customers' billing contacts from ${ctx.settings.from_email}. Emails already held in the outbox stay held and are not sent.</p>
  ${hasTransport ? '' : html`<div class="flash err">No email provider is configured on this server, so emails will be logged, not delivered, until one is.</div>`}
  <form method="post" action="/settings/sending">
    <input type="hidden" name="enabled" value="1"><input type="hidden" name="confirm" value="yes">
    <button type="submit">Yes, send reminders to customers</button> <a href="/settings" style="margin-left:12px">Cancel</a>
  </form>`;
  return layout(ctx, { title: 'Turn on sending', active: 'settings', body });
}

// ---------- Phase 3: Needs a call ----------

export function callsPage(ctx, { rows, total }) {
  const tz = ctx.settings.time_zone;
  const body = html`
  <h1>Needs a call</h1>
  <p class="sub">Open invoices whose Final notice was sent more than 7 days ago, oldest first. Reminders have run out for these; someone should phone the customer. Log the call as a note on the invoice.</p>
  <table><thead><tr><th>Invoice</th><th>Customer</th><th>Contact</th><th>Account owner</th><th>Due date</th><th>Days overdue</th><th class="num">Balance</th><th>Final notice</th><th>Last call</th><th></th></tr></thead><tbody>
  ${rows.length ? rows.map((r) => html`<tr data-invoice="${r.number}">
    <td><a href="/invoices/${r.id}">${r.number}</a></td>
    <td><a href="/customers/${r.customer_id}">${r.customer_name}</a>${r.customer_paused ? html` <span class="badge warn">Paused</span>` : ''}${r.promised ? html` <span class="badge warn">Promised by ${fmtDateShort(r.promise_date)}</span>` : ''}</td>
    <td>${r.contact_email || html`<span class="muted">None</span>`}</td>
    <td>${r.owner_name || html`<span class="muted">Unassigned</span>`}</td>
    <td>${fmtDate(r.due_date)}</td>
    <td>${daysLabel(r.days_overdue)}</td>
    <td class="num">${formatCents(r.balance_cents)}</td>
    <td>${r.final_label} <span class="muted">(${r.days_since_final} days ago${r.final_status && r.final_status !== 'sent' ? `, ${r.final_status}` : ''})</span></td>
    <td>${r.last_call_at ? html`${fmtTimestamp(r.last_call_at, tz)} <span class="muted">${r.last_call_text}</span>` : html`<span class="muted">None</span>`}</td>
    <td><a href="/invoices/${r.id}#add-note">Log a call</a></td>
  </tr>`) : html`<tr><td colspan="10" class="muted">Nobody needs a call.</td></tr>`}
  </tbody>
  <tfoot><tr><td colspan="6">${rows.length} invoice${rows.length === 1 ? '' : 's'}</td><td class="num">${formatCents(total)}</td><td colspan="3"></td></tr></tfoot></table>`;
  return layout(ctx, { title: 'Needs a call', active: 'calls', body });
}
