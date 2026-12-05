'use strict';
// Server-rendered pages. Every interpolated value is escaped by the html`` tag (R6: text is rendered as text).
const { html, raw } = require('./html');
const { formatDate, formatDateWithWeekday, formatTimestamp } = require('./dates');
const { formatCents, centsToInput } = require('./money');
const { warrantyState, WARRANTY_STATES } = require('./warranty');
const { STATUSES } = require('./filter');
const { encodeQr, qrSvg } = require('./qr');
const { ACTIONS, ADMIN_ACTIONS, STATUS_TEXT, isAllowed, joinOr } = require('./lifecycle');
const { dateInTimeZone } = require('./dates');

const CSS = `
*{box-sizing:border-box}
body{margin:0;font:15px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#1d232b;background:#f6f7f9}
a{color:#1f5fbf}
.devbar{background:#fff7d6;border-bottom:1px solid #e6d58a;padding:8px 16px;display:flex;flex-wrap:wrap;gap:8px 18px;align-items:center;font-size:13px}
.devbar form{display:flex;gap:6px;align-items:center;margin:0}
.devbar input[type=number]{width:64px}
.top{background:#1d232b;color:#fff;padding:10px 16px;display:flex;flex-wrap:wrap;gap:8px 20px;align-items:center}
.top a{color:#fff;text-decoration:none}
.top .brand{font-weight:700}
.top nav{display:flex;gap:14px;flex-wrap:wrap}
.top .me{margin-left:auto;display:flex;gap:10px;align-items:center;font-size:13px}
.top .me form{margin:0}
main{max-width:1180px;margin:0 auto;padding:16px}
h1{font-size:24px;margin:8px 0 14px}
h2{font-size:18px;margin:22px 0 8px}
.flash{background:#e5f4ea;border:1px solid #9fd1ae;padding:8px 12px;border-radius:6px;margin-bottom:12px}
.errors{background:#fdecec;border:1px solid #e9a3a3;padding:8px 12px;border-radius:6px;margin-bottom:12px}
.errors ul{margin:0;padding-left:18px}
.notice{background:#fff;border:1px solid #d8dde3;border-radius:8px;padding:18px}
.totals{display:flex;gap:12px;flex-wrap:wrap;margin-bottom:14px}
.total{background:#fff;border:1px solid #d8dde3;border-radius:8px;padding:10px 14px;min-width:150px}
.total .n{font-size:22px;font-weight:700}
.total .l{font-size:12px;color:#5b6570;text-transform:uppercase;letter-spacing:.04em}
.filters{display:flex;flex-wrap:wrap;gap:8px;align-items:end;margin-bottom:10px}
.filters label{display:flex;flex-direction:column;font-size:12px;color:#5b6570}
.tablewrap{overflow-x:auto;background:#fff;border:1px solid #d8dde3;border-radius:8px}
table{border-collapse:collapse;width:100%}
th,td{text-align:left;padding:7px 10px;border-bottom:1px solid #eceff2;vertical-align:top}
th{font-size:12px;color:#5b6570;text-transform:uppercase;letter-spacing:.04em;background:#fafbfc}
.badge{display:inline-block;padding:1px 8px;border-radius:10px;font-size:12px;background:#eceff2}
.st-assigned{background:#e3edfb}.st-in_stock{background:#e5f4ea}.st-in_repair{background:#fff1d6}.st-retired{background:#e7e7e7}.st-lost{background:#fbe3e3}
.w-ending_soon{color:#9a5a00;font-weight:600}.w-expired{color:#a12a2a}.w-none{color:#5b6570}
.muted{color:#5b6570}
form.stack{display:grid;gap:12px;max-width:640px;background:#fff;border:1px solid #d8dde3;border-radius:8px;padding:16px}
form.stack label{display:flex;flex-direction:column;gap:4px;font-weight:600;font-size:14px}
form.stack .hint{font-weight:400;font-size:12px;color:#5b6570}
input,select,textarea,button{font:inherit}
input[type=text],input[type=email],input[type=number],select,textarea{padding:6px 8px;border:1px solid #b9c1ca;border-radius:6px;background:#fff}
button,.button{padding:6px 12px;border:1px solid #1f5fbf;background:#1f5fbf;color:#fff;border-radius:6px;cursor:pointer;text-decoration:none;display:inline-block}
button.secondary,.button.secondary{background:#fff;color:#1f5fbf}
.row{display:flex;gap:10px;flex-wrap:wrap;align-items:center}
dl.fields{display:grid;grid-template-columns:max-content 1fr;gap:6px 18px;background:#fff;border:1px solid #d8dde3;border-radius:8px;padding:14px;margin:0}
dl.fields dt{color:#5b6570}
dl.fields dd{margin:0;white-space:pre-wrap;word-break:break-word}
.label-preview{display:inline-flex;gap:14px;align-items:center;border:2px dashed #8a949e;border-radius:8px;padding:12px 16px;background:#fff}
.qr-placeholder{width:84px;height:84px;border:1px solid #b9c1ca;display:flex;align-items:center;justify-content:center;font-size:11px;color:#5b6570;text-align:center}
@media (max-width:640px){dl.fields{grid-template-columns:1fr}.top .me{margin-left:0}}
.actions{display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:10px}
form.action{background:#fff;border:1px solid #d8dde3;border-radius:8px;padding:12px;display:flex;flex-direction:column;gap:8px;margin:0}
form.action h3{margin:0;font-size:15px}
form.action label{display:flex;flex-direction:column;gap:3px;font-size:13px;font-weight:600}
form.action .hint{font-size:12px;color:#5b6570;margin:0}
form.action.unavailable{background:#f6f7f9;border-style:dashed}
form.action.unavailable h3{color:#5b6570}
form.inline{display:inline-flex;gap:6px;align-items:center;margin:0;flex-wrap:wrap}
.qr svg{display:block}
.label-sheet{display:flex;flex-wrap:wrap;gap:12px}
.label{display:flex;gap:10px;align-items:center;width:3.4in;height:1.4in;border:1px solid #8a949e;border-radius:6px;padding:8px 10px;background:#fff;overflow:hidden;page-break-inside:avoid;break-inside:avoid}
.label .qr svg{width:1.15in;height:1.15in}
.label .company{font-weight:700;font-size:13px}
.label .tag{font-size:22px;font-weight:800;letter-spacing:.02em}
.label .mm{font-size:13px}
.label .url{font-size:8px;color:#5b6570;word-break:break-all}
.jobresult{flex-basis:100%}
.ans-have_it{color:#1e6b35;font-weight:600}.ans-dont_have_it{color:#a12a2a;font-weight:600}.ans-pending{color:#5b6570}
.checkbox{background:#fff;border:1px solid #d8dde3;border-radius:8px;padding:14px;margin:10px 0}
.checkbox.open{border-color:#1f5fbf;background:#f3f7fd}
.answer-form{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:0}
.answer-form input[type=text]{min-width:220px}
ul.rowerrors{margin:0;padding-left:16px;color:#a12a2a}
form.stack textarea[data-testid=import-text]{font:13px/1.4 ui-monospace,Menlo,Consolas,monospace}
button[disabled]{opacity:.5;cursor:not-allowed}
button.danger{background:#fff;color:#a12a2a;border-color:#a12a2a}
.found{max-width:560px;margin:40px auto;font-size:18px}
pre.mail{white-space:pre-wrap;font:13px/1.4 ui-monospace,Menlo,Consolas,monospace;margin:6px 0 0;background:#fafbfc;border:1px solid #eceff2;padding:8px;border-radius:6px}
@media print{.devbar,header.top,.no-print,.flash{display:none!important}body{background:#fff}main{padding:0;max-width:none}.label{border-color:#000}}
`;

const statusLabel = (s) => STATUSES[s] || s;
const statusBadge = (s, testid) => html`<span class="badge st-${s}" data-testid="${testid || 'status'}" data-status="${s}">${statusLabel(s)}</span>`;
const makeModel = (item) => `${item.make} ${item.model}`;
const itemPath = (tag) => `/items/${encodeURIComponent(tag)}`;

function devBar(ctx) {
  if (!ctx.dev) return '';
  const meId = ctx.me ? ctx.me.id : '';
  const options = ctx.people.map((p) => html`<option value="${p.id}" data-testid="dev-sign-in-as-option-${p.id}"${raw(p.id === meId ? ' selected' : '')}>${p.name}${p.is_it_admin ? ' (IT admin)' : ''}${p.active ? '' : ' (inactive)'}</option>`);
  const offset = ctx.clockOffsetDays;
  return html`<section class="devbar" data-testid="dev-bar" aria-label="Development controls">
  <strong>Development</strong>
  <form method="post" action="/dev/sign-in-as" data-testid="dev-sign-in-as-form">
    <label for="dev-sign-in-as">Sign in as</label>
    <select id="dev-sign-in-as" name="person_id" data-testid="dev-sign-in-as">${meId ? '' : raw('<option value="" selected>Choose a person</option>')}${options}</select>
    <input type="hidden" name="back" value="${ctx.path}">
    <button type="submit" class="secondary" data-testid="dev-sign-in-as-submit">Switch</button>
  </form>
  <span>Today: <strong data-testid="dev-clock-today" data-date="${ctx.today}">${formatDateWithWeekday(ctx.today)}</strong>
    <span class="muted" data-testid="dev-clock-offset" data-offset-days="${offset}">(${offset === 0 ? 'real time' : `clock +${offset} day${offset === 1 ? '' : 's'}`})</span></span>
  <form method="post" action="/dev/clock" data-testid="dev-clock-form">
    <label for="dev-clock-days">Move the clock forward</label>
    <input id="dev-clock-days" type="number" name="days" min="1" max="3650" value="1" data-testid="dev-clock-days"> days
    <input type="hidden" name="back" value="${ctx.path}">
    <button type="submit" class="secondary" data-testid="dev-clock-forward">Move forward</button>
  </form>
  <form method="post" action="/dev/run-job" data-testid="dev-run-job-form">
    <input type="hidden" name="back" value="${ctx.path}">
    <button type="submit" class="secondary" data-testid="dev-run-job" title="Runs the scheduled job (section 11) now, using the development clock">Run job now</button>
  </form>
  <form method="post" action="/dev/reset" data-testid="dev-reset-form">
    <button type="submit" class="secondary" data-testid="dev-reset">Reset to seed data</button>
  </form>
  ${jobResult(ctx.lastJobRun)}
</section>`;
}

// The last run of the scheduled job (development bar and Admin: Outbox).
function jobResult(run, testid = 'dev-job-result') {
  if (!run) return html`<span class="muted" data-testid="${testid}" data-ran="false">Job not run since the last reset.</span>`;
  const emails = run.warranty.reduce((n, w) => n + w.emails, 0);
  return html`<span class="jobresult" data-testid="${testid}" data-ran="true" data-ran-for="${run.today}" data-ran-at="${run.ran_at}"
    data-warranty-reminders="${run.warranty.length}" data-check-reminders="${run.checkReminders.length}" data-retried="${run.retried.count}" data-emails="${run.emails_queued}">
  <strong>Last job run</strong> (for ${formatDateWithWeekday(run.today)}):
  <span data-testid="${testid}-warranty" data-tags="${run.warranty.map((w) => w.tag).join(',')}">${run.warranty.length ? `warranty reminders for ${run.warranty.map((w) => w.tag).join(', ')} (${emails} emails)` : 'no warranty reminders'}</span>;
  <span data-testid="${testid}-check-reminders" data-people="${run.checkReminders.map((r) => r.person_id).join(',')}">${run.checkReminders.length ? `asset check reminders to ${run.checkReminders.map((r) => r.person_name).join(', ')}` : 'no asset check reminders'}</span>;
  <span data-testid="${testid}-retried" data-value="${run.retried.count}">${run.retried.count ? `${run.retried.count} failed emails retried (${run.retried.failed} still failing)` : 'no failed emails to retry'}</span>.
</span>`;
}

function layout(ctx, title, body) {
  const company = ctx.settings ? ctx.settings.company_name : 'Equipment Tracker';
  const me = ctx.me;
  const nav = me && me.is_it_admin
    ? html`<nav><a href="/items" data-testid="nav-items">Items</a><a href="/items/new" data-testid="nav-add-item">Add item</a><a href="/people" data-testid="nav-people">People</a><a href="/admin/types" data-testid="nav-types">Types</a><a href="/admin/settings" data-testid="nav-settings">Settings</a><a href="/checks" data-testid="nav-checks">Asset checks</a><a href="/admin/outbox" data-testid="nav-outbox">Outbox</a><a href="/import" data-testid="nav-import-export">Import and export</a><a href="/my" data-testid="nav-my-equipment">My equipment</a></nav>`
    : me ? html`<nav><a href="/" data-testid="nav-home">My equipment</a></nav>` : '';
  const who = me
    ? html`<div class="me"><span data-testid="current-user" data-person-id="${me.id}">${me.name}${me.is_it_admin ? ' · IT admin' : ''}</span>
      <form method="post" action="/signout"><button type="submit" class="secondary" data-testid="sign-out">Sign out</button></form></div>`
    : '';
  const flash = ctx.flash ? html`<div class="flash" role="status" data-testid="flash">${ctx.flash}</div>` : '';
  return html`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · ${company} Equipment</title><style>${raw(CSS)}</style></head>
<body>${devBar(ctx)}
<header class="top"><a class="brand" href="/" data-testid="brand">${company} Equipment</a>${nav}${who}</header>
<main>${flash}${body}</main>
</body></html>`;
}

function errorBox(errors) {
  if (!errors || errors.length === 0) return '';
  return html`<div class="errors" role="alert" data-testid="form-errors"><ul>${errors.map((e) => html`<li data-testid="form-error">${e}</li>`)}</ul></div>`;
}

// ---------- simple pages ----------

function signInPage(ctx, { error = null, email = '' } = {}) {
  const body = ctx.dev
    ? html`<h1>Sign in</h1>
<div class="notice">
  <p>Development mode: use <strong>Sign in as</strong> in the yellow bar above to sign in as any seed person.</p>
  <p>To try the sign-in rule with any email address (as if it came from Google sign-in), enter it here:</p>
  ${error ? html`<div class="errors" role="alert" data-testid="ask-it">${error}</div>` : ''}
  <form method="post" action="/dev/sign-in-email" class="row" data-testid="dev-sign-in-email-form">
    <input type="email" name="email" value="${email}" placeholder="name@fernway.example" data-testid="dev-sign-in-email" aria-label="Email">
    <button type="submit" data-testid="dev-sign-in-email-submit">Sign in with this email</button>
  </form>
</div>`
    : html`<h1>Sign in</h1>
<div class="notice">
  ${error ? html`<div class="errors" role="alert" data-testid="ask-it">${error}</div>` : ''}
  <p>Sign in with your ${ctx.settings ? ctx.settings.company_name : 'company'} Google account. Sign-in is provided by the company's sign-in proxy; if you see this page, it is not configured for this server yet (see README).</p>
</div>`;
  return layout(ctx, 'Sign in', body);
}

function askItPage(ctx, email) {
  return layout(ctx, 'Ask IT to add you', html`<div class="notice" data-testid="ask-it-page">
  <h1 data-testid="ask-it">Ask IT to add you.</h1>
  ${email ? html`<p class="muted">Signed in as ${email}.</p>` : ''}
  <form method="post" action="/signout"><button type="submit" class="secondary" data-testid="sign-out">Sign out</button></form>
</div>`);
}

function deniedPage(ctx) {
  return layout(ctx, 'Not allowed', html`<div class="notice"><h1 data-testid="access-denied">Only IT can open this page.</h1>
  <p><a href="/">Go to your home page</a></p></div>`);
}

function notFoundPage(ctx, message = 'Page not found.') {
  return layout(ctx, 'Not found', html`<div class="notice"><h1 data-testid="not-found">${message}</h1><p><a href="/">Home</a></p></div>`);
}


// ---------- Items (screen 1) ----------

function itemsPage(ctx, { rows, allCount, totals, query, types, locations }) {
  const { today } = ctx;
  const notice = ctx.settings.warranty_notice_days;
  const opt = (value, label, current) => html`<option value="${value}"${raw(value === current ? ' selected' : '')}>${label}</option>`;
  const filtered = rows.length !== allCount;
  const tableRows = rows.map((r) => {
    const w = warrantyState(r.warranty_end, today, notice);
    return html`<tr data-testid="item-row-${r.tag}" data-tag="${r.tag}">
  <td><input type="checkbox" name="tag" value="${r.tag}" form="labels-form" aria-label="Select ${r.tag} for labels" data-testid="item-select-${r.tag}"></td>
  <td data-testid="cell-tag"><a href="${itemPath(r.tag)}" data-testid="item-link-${r.tag}">${r.tag}</a></td>
  <td data-testid="cell-type">${r.type_name}</td>
  <td data-testid="cell-make-model">${makeModel(r)}</td>
  <td data-testid="cell-status">${statusBadge(r.status, 'item-status')}</td>
  <td data-testid="cell-holder">${r.holder_name || html`<span class="muted">—</span>`}</td>
  <td data-testid="cell-location">${r.location || html`<span class="muted">—</span>`}</td>
  <td data-testid="cell-warranty" data-warranty-state="${w.state}" class="w-${w.state}">${w.label}</td>
  <td data-testid="cell-cost">${r.cost_cents == null ? html`<span class="muted">cost unknown</span>` : formatCents(r.cost_cents)}</td>
</tr>`;
  });
  return layout(ctx, 'Items', html`<div class="row" style="justify-content:space-between"><h1>Items</h1>
  <a class="button" href="/items/new" data-testid="add-item-button">Add item</a></div>
<div class="totals" data-testid="totals">
  <div class="total"><div class="n" data-testid="total-items" data-value="${totals.itemCount}">${totals.itemCount}</div><div class="l">Items</div></div>
  <div class="total"><div class="n" data-testid="total-company-value" data-cents="${totals.companyValueCents}">${formatCents(totals.companyValueCents)}</div>
    <div class="l">Company value</div>${totals.costUnknownCount ? html`<div class="muted" data-testid="total-cost-unknown">${totals.costUnknownCount} with cost unknown</div>` : ''}</div>
  <div class="total"><div class="n" data-testid="total-ending-soon" data-value="${totals.endingSoonCount}">${totals.endingSoonCount}</div><div class="l">Ending soon</div></div>
</div>
<form class="filters" method="get" action="/items" data-testid="items-filters">
  <label>Search<input type="text" name="q" value="${query.q}" placeholder="Tag, model, serial or holder" data-testid="items-search"></label>
  <label>Type<select name="type" data-testid="filter-type">${opt('', 'Any type', query.type)}${types.map((t) => opt(t.id, t.name, query.type))}</select></label>
  <label>Status<select name="status" data-testid="filter-status">${opt('', 'Any status', query.status)}${Object.entries(STATUSES).map(([k, v]) => opt(k, v, query.status))}</select></label>
  <label>Warranty<select name="warranty" data-testid="filter-warranty">${opt('', 'Any warranty', query.warranty)}${Object.entries(WARRANTY_STATES).map(([k, v]) => opt(k, v, query.warranty))}</select></label>
  <label>Location<select name="location" data-testid="filter-location">${opt('', 'Any location', query.location)}${opt('__none__', 'No location', query.location)}${locations.map((l) => opt(l, l, query.location))}</select></label>
  <button type="submit" data-testid="items-filter-submit">Apply</button>
  <a href="/items" data-testid="items-filter-clear">Clear</a>
</form>
<p class="muted" data-testid="items-shown-count" data-shown="${rows.length}">${filtered ? `Showing ${rows.length} of ${allCount} items` : `${allCount} items`}</p>
<div class="tablewrap"><table data-testid="items-table">
<thead><tr><th><span class="muted" title="Select for labels">Label</span></th><th>Tag</th><th>Type</th><th>Make and model</th><th>Status</th><th>Holder</th><th>Location</th><th>Warranty</th><th>Cost</th></tr></thead>
<tbody>${tableRows.length ? tableRows : html`<tr><td colspan="9" class="muted" data-testid="items-empty">No items match.</td></tr>`}</tbody>
</table></div>
<form id="labels-form" method="get" action="/labels" class="row" style="margin-top:10px" data-testid="labels-form">
  <button type="submit" class="secondary" data-testid="print-labels-selected">Print labels for the selected items</button>
</form>`);
}

// ---------- Item form (add / edit) ----------

function itemToForm(item) {
  return {
    type_id: item.type_id, make: item.make, model: item.model, serial_number: item.serial_number || '',
    purchase_date: item.purchase_date || '', cost: centsToInput(item.cost_cents), supplier: item.supplier || '',
    warranty_end: item.warranty_end || '', location: item.location || '', notes: item.notes || '', correction_note: '',
  };
}

function itemFormPage(ctx, { mode, item = null, form, types, locations = [], errors = [], stale = false }) {
  const isEdit = mode === 'edit';
  const f = form;
  const usable = types.filter((t) => t.active || (item && t.id === item.type_id));
  const typeOptions = html`<option value=""${raw(!f.type_id ? ' selected' : '')}>Choose a type</option>${usable.map((t) => html`<option value="${t.id}"${raw(t.id === f.type_id ? ' selected' : '')}>${t.name}${t.active ? '' : ' (inactive)'}</option>`)}`;
  const action = isEdit ? `${itemPath(item.tag)}/edit` : '/items';
  const title = isEdit ? `Edit ${item.tag}` : 'Add item';
  const field = (name, label, { max, hint = '', testid, placeholder = '', inputmode = '', list = '' } = {}) => html`<label>${label}${hint ? html` <span class="hint">${hint}</span>` : ''}
    <input type="text" name="${name}" value="${f[name]}" ${raw(max ? `maxlength="${max}"` : '')} ${raw(inputmode ? `inputmode="${inputmode}"` : '')} ${raw(list ? `list="${list}"` : '')} placeholder="${placeholder}" data-testid="${testid}"></label>`;
  return layout(ctx, title, html`<h1>${title}${isEdit ? html` <span class="muted" style="font-size:16px">${makeModel(item)}</span>` : ''}</h1>
${errorBox(errors)}
${stale ? html`<p><a class="button secondary" href="${itemPath(item.tag)}/edit" data-testid="reload-item">Reload ${item.tag}</a></p>` : ''}
${!isEdit ? html`<p class="muted" data-testid="next-tag-hint">The new item gets the next tag, ${ctx.nextTag}, when it is saved. New items start in stock.</p>` : ''}
<form class="stack" method="post" action="${action}" data-testid="item-form" novalidate>
  <label>Type <span class="hint">(required)</span><select name="type_id" data-testid="input-type">${typeOptions}</select></label>
  ${field('make', 'Make', { max: 60, hint: '(required, up to 60 characters)', testid: 'input-make', placeholder: 'Apple' })}
  ${field('model', 'Model', { max: 80, hint: '(required, up to 80 characters)', testid: 'input-model', placeholder: 'MacBook Pro 14' })}
  ${field('serial_number', 'Serial number', { max: 80, hint: '(optional)', testid: 'input-serial' })}
  ${field('purchase_date', 'Purchase date', { hint: '(optional, YYYY-MM-DD)', testid: 'input-purchase-date', placeholder: 'YYYY-MM-DD', inputmode: 'numeric' })}
  ${field('cost', 'Cost in USD', { hint: '(optional, $0 to $100,000)', testid: 'input-cost', placeholder: '1299.00', inputmode: 'decimal' })}
  ${field('supplier', 'Supplier', { max: 80, hint: '(optional)', testid: 'input-supplier' })}
  ${field('warranty_end', 'Warranty end', { hint: '(optional, YYYY-MM-DD, not before the purchase date)', testid: 'input-warranty-end', placeholder: 'YYYY-MM-DD', inputmode: 'numeric' })}
  ${field('location', 'Location', { max: 80, hint: '(optional, e.g. London office, Home, Storage room)', testid: 'input-location', list: 'locations' })}
  <datalist id="locations">${locations.map((l) => html`<option value="${l}">`)}</datalist>
  <label>Notes <span class="hint">(optional, up to 1,000 characters)</span><textarea name="notes" rows="4" maxlength="1000" data-testid="input-notes">${f.notes}</textarea></label>
  ${isEdit ? html`<input type="hidden" name="version" value="${f.version}" data-testid="input-version">` : ''}
  ${isEdit && item.status === 'retired' ? html`<label>Correction note <span class="hint">(required for a retired item, 5 to 200 characters)</span>
    <input type="text" name="correction_note" value="${f.correction_note}" maxlength="200" data-testid="input-correction-note"></label>` : ''}
  <div class="row"><button type="submit" data-testid="item-save">${isEdit ? 'Save changes' : 'Add item'}</button>
    <a href="${isEdit ? itemPath(item.tag) : '/items'}" data-testid="item-cancel">Cancel</a></div>
</form>`);
}

// ---------- Item (screen 2) ----------

const FIELD_LABELS = {
  type_id: 'Type', make: 'Make', model: 'Model', serial_number: 'Serial number', purchase_date: 'Purchase date',
  cost_cents: 'Cost', supplier: 'Supplier', warranty_end: 'Warranty end', location: 'Location', notes: 'Notes',
};

function fieldValueText(field, value, typeNames) {
  if (value == null || value === '') return '(blank)';
  if (field === 'type_id') return typeNames[value] || value;
  if (field === 'cost_cents') return formatCents(value);
  if (field === 'purchase_date' || field === 'warranty_end') return formatDate(value);
  return String(value);
}

function describeEvent(e, typeNames) {
  const d = e.data || {};
  switch (e.type) {
    case 'created': return d.source === 'seed' ? `Added ${d.tag || ''} (seed data)` : `Added as ${d.tag || ''}`;
    case 'edited': {
      const parts = Object.entries(d.changes || {}).map(([f, c]) => `${FIELD_LABELS[f] || f}: ${fieldValueText(f, c.from, typeNames)} → ${fieldValueText(f, c.to, typeNames)}`);
      return `Edited. ${parts.join('; ')}${d.correction_note ? `. Correction note: ${d.correction_note}` : ''}`;
    }
    case 'imported': return `Imported from CSV as ${d.tag || ''} (row ${d.row}${d.source ? ` of ${d.source}` : ''})`;
    case 'checked_out': return `Checked out to ${d.person_name || 'someone'}${d.condition_out ? ` (condition: ${d.condition_out})` : ''}${d.source === 'import' ? ' by the CSV import' : ''}`;
    case 'checked_in': return `Checked in from ${d.person_name || 'someone'}${d.condition_in ? ` (condition: ${d.condition_in})` : ''}`;
    case 'sent_to_repair': return `Sent to repair${d.note ? `: ${d.note}` : ''}`;
    case 'back_from_repair': return `Back from repair${d.note ? `: ${d.note}` : ''}`;
    case 'retired': return `Retired${d.reason ? `: ${d.reason}` : ''}`;
    case 'marked_lost': return `Marked lost${d.person_name ? ` (was held by ${d.person_name}; assignment closed with "Lost")` : ''}${d.note ? `: ${d.note}` : ''}`;
    case 'found': return `Found${d.note ? `: ${d.note}` : ''}`;
    case 'problem_reported': return `Problem reported by ${d.person_name || 'the holder'}${d.note ? `: ${d.note}` : ''}`;
    case 'warranty_reminded': return `Warranty reminder emailed to IT (warranty ends ${formatDate(d.warranty_end)}${d.holder_name ? `, held by ${d.holder_name}` : ''})`;
    case 'check_answered': return d.answer === 'have_it'
      ? `Asset check: ${d.person_name || 'the holder'} confirmed they have it${d.note ? ` (${d.note})` : ''}`
      : `Asset check: ${d.person_name || 'the holder'} doesn't have it${d.note ? `: ${d.note}` : ''}`;
    default: return e.type.replace(/_/g, ' ');
  }
}

// QR code of an item's absolute URL, as inline SVG (data-qr-url carries the encoded URL).
function itemQrSvg(itemUrl, { testid = 'label-qr', sizePx = null } = {}) {
  const qr = encodeQr(itemUrl, { ecl: 'M' });
  return raw(qrSvg(qr, { sizePx, title: `QR code: ${itemUrl}`, attrs: { 'data-testid': testid, 'data-qr-url': itemUrl, 'data-qr-version': qr.version } }));
}

function labelBlock(ctx, item, itemUrl, testid = null) {
  return html`<div class="label"${raw(testid ? ` data-testid="${testid}"` : '')} data-tag="${item.tag}">
  <div class="qr">${itemQrSvg(itemUrl)}</div>
  <div><div class="company" data-testid="label-company">${ctx.settings.company_name}</div>
    <div class="tag" data-testid="label-tag">${item.tag}</div>
    <div class="mm" data-testid="label-make-model">${makeModel(item)}</div>
    <div class="url" data-testid="label-url">${itemUrl}</div></div>
</div>`;
}

const ACTION_FIELDS = {
  check_out: (v, people) => html`<label>Person<select name="person_id" data-testid="check-out-person">
      <option value="">Choose a person</option>${people.map((p) => html`<option value="${p.id}" data-testid="check-out-person-option-${p.id}"${raw(p.id === v.person_id ? ' selected' : '')}>${p.name}</option>`)}</select></label>
    <label>Condition out <span class="hint">(optional, up to 200 characters)</span><input type="text" name="condition_out" maxlength="200" value="${v.condition_out || ''}" placeholder="New" data-testid="check-out-condition"></label>`,
  check_in: (v) => html`<label>Condition in <span class="hint">(optional, up to 200 characters)</span><input type="text" name="condition_in" maxlength="200" value="${v.condition_in || ''}" data-testid="check-in-condition"></label>`,
  send_to_repair: (v) => html`<label>What's wrong <span class="hint">(optional, up to 200 characters)</span><input type="text" name="note" maxlength="200" value="${v.note || ''}" data-testid="send-to-repair-note"></label>`,
  back_from_repair: (v) => html`<label>Note <span class="hint">(required, 5 to 300 characters)</span><input type="text" name="note" maxlength="300" value="${v.note || ''}" data-testid="back-from-repair-note"></label>`,
  retire: (v) => html`<label>Reason <span class="hint">(required, 5 to 200 characters)</span><input type="text" name="reason" maxlength="200" value="${v.reason || ''}" data-testid="retire-reason"></label>`,
  mark_lost: (v) => html`<label>Note <span class="hint">(required, 5 to 300 characters)</span><input type="text" name="note" maxlength="300" value="${v.note || ''}" data-testid="mark-lost-note"></label>`,
  found: (v) => html`<label>Note <span class="hint">(required, 5 to 300 characters)</span><input type="text" name="note" maxlength="300" value="${v.note || ''}" data-testid="found-note"></label>`,
};

const ACTION_HINTS = {
  send_to_repair: 'If the item is assigned, it is checked in first.',
  mark_lost: 'If the item is assigned, the assignment is closed with "Lost".',
  retire: 'Final. Only corrections with a note afterwards.',
};

function actionForm(item, action, { people, values = {}, allowed }) {
  const a = ACTIONS[action];
  const from = joinOr(a.from.map((st) => STATUS_TEXT[st]));
  return html`<form method="post" action="${itemPath(item.tag)}/${a.path}" class="action${allowed ? '' : ' unavailable'}" data-testid="action-${a.path}" data-allowed="${allowed ? 'true' : 'false'}" novalidate>
  <h3>${a.label}</h3>
  <p class="hint">From ${from}.${ACTION_HINTS[action] ? ` ${ACTION_HINTS[action]}` : ''}${allowed ? '' : ` Not allowed while ${STATUS_TEXT[item.status]}; the server will refuse it.`}</p>
  <input type="hidden" name="version" value="${item.version}" data-testid="${a.path}-version">
  ${ACTION_FIELDS[action](values, people)}
  <div><button type="submit"${raw(allowed ? '' : ' class="secondary"')} data-testid="${a.path}-submit">${a.label}</button></div>
</form>`;
}

function reportProblemForm(item, { values = {}, back = '', suffix = '' } = {}) {
  const sfx = suffix ? `-${suffix}` : '';
  return html`<form method="post" action="${itemPath(item.tag)}/report-problem" class="action" data-testid="report-problem-form${sfx}" novalidate>
  <h3>Report a problem</h3>
  <p class="hint">IT is emailed straight away.</p>
  ${back ? html`<input type="hidden" name="back" value="${back}">` : ''}
  <label>What's wrong <span class="hint">(required, 5 to 300 characters)</span><textarea name="note" rows="2" maxlength="300" data-testid="report-problem-note${sfx}">${values.note || ''}</textarea></label>
  <div><button type="submit" data-testid="report-problem-submit${sfx}">Report a problem</button></div>
</form>`;
}

function itemPage(ctx, { item, assignments, events, types, itemUrl, people = [], errors = [], stale = false, actionValues = null }) {
  const tz = ctx.settings.time_zone;
  const w = warrantyState(item.warranty_end, ctx.today, ctx.settings.warranty_notice_days);
  const typeNames = Object.fromEntries(types.map((t) => [t.id, t.name]));
  const show = (v, testid) => html`<dd data-testid="${testid}">${v == null || v === '' ? html`<span class="muted">—</span>` : v}</dd>`;
  const holder = item.status === 'assigned'
    ? html`<span data-testid="item-holder" data-person-id="${item.holder_id}">${item.holder_name}</span>`
    : html`<span data-testid="item-holder" class="muted">Nobody (${statusLabel(item.status).toLowerCase()})</span>`;
  const asgRows = assignments.map((a) => html`<tr data-testid="assignment-row-${a.id}" data-person-id="${a.person_id}" data-open="${a.checked_in_at ? 'false' : 'true'}">
  <td data-testid="assignment-person">${a.person_name}</td>
  <td data-testid="assignment-from">${formatTimestamp(a.checked_out_at, tz)}</td>
  <td data-testid="assignment-to">${a.checked_in_at ? formatTimestamp(a.checked_in_at, tz) : 'Now'}</td>
  <td data-testid="assignment-condition-out">${a.condition_out || ''}</td>
  <td data-testid="assignment-condition-in">${a.condition_in || ''}</td></tr>`);
  const evRows = events.map((e) => html`<tr data-testid="event-row" data-event-type="${e.type}">
  <td>${formatTimestamp(e.created_at, tz)}</td><td>${e.actor_name || 'System'}</td><td data-testid="event-text">${describeEvent(e, typeNames)}</td></tr>`);
  const isAdmin = !!(ctx.me && ctx.me.is_it_admin);
  const isHolder = !!(ctx.me && item.status === 'assigned' && item.holder_id === ctx.me.id);
  const valuesFor = (action) => (actionValues && actionValues.action === action ? actionValues.values : {});
  const allowedActions = ADMIN_ACTIONS.filter((a) => isAllowed(a, item.status));
  const otherActions = ADMIN_ACTIONS.filter((a) => !isAllowed(a, item.status));
  const activePeople = people.filter((p) => p.active);
  const actionsSection = isAdmin ? html`<h2>Actions</h2>
<div data-testid="item-actions" data-status="${item.status}">
  <div class="actions" data-testid="item-actions-allowed">${allowedActions.map((a) => actionForm(item, a, { people: activePeople, values: valuesFor(a), allowed: true }))}${isHolder ? reportProblemForm(item, { values: valuesFor('report_problem') }) : ''}</div>
  ${otherActions.length ? html`<h3 class="muted" style="font-size:14px;margin:14px 0 6px">Not allowed while ${STATUS_TEXT[item.status]}</h3>
  <div class="actions" data-testid="item-actions-unavailable">${otherActions.map((a) => actionForm(item, a, { people: activePeople, values: valuesFor(a), allowed: false }))}</div>` : ''}
</div>` : (isHolder ? html`<div class="actions">${reportProblemForm(item, { values: valuesFor('report_problem') })}</div>` : '');
  return layout(ctx, item.tag, html`<div class="row" style="justify-content:space-between">
  <h1><span data-testid="item-tag">${item.tag}</span> · <span data-testid="item-make-model">${makeModel(item)}</span> ${statusBadge(item.status, 'item-status')}</h1>
  <div class="row"><a class="button secondary" href="${itemPath(item.tag)}/label" data-testid="print-label-button">Label</a>
  <a class="button" href="${itemPath(item.tag)}/edit" data-testid="edit-item-button">Edit</a></div></div>
${errorBox(errors)}
${stale ? html`<p><a class="button secondary" href="${itemPath(item.tag)}" data-testid="reload-item">Reload ${item.tag}</a></p>` : ''}
<dl class="fields" data-testid="item-fields">
  <dt>Tag</dt>${show(item.tag, 'field-tag')}
  <dt>Type</dt>${show(item.type_name, 'field-type')}
  <dt>Make</dt>${show(item.make, 'field-make')}
  <dt>Model</dt>${show(item.model, 'field-model')}
  <dt>Serial number</dt>${show(item.serial_number, 'field-serial')}
  <dt>Status</dt>${show(statusLabel(item.status), 'field-status')}
  ${item.retire_reason ? html`<dt>Retire reason</dt>${show(item.retire_reason, 'field-retire-reason')}` : ''}
  <dt>Holder</dt><dd>${holder}</dd>
  <dt>Location</dt>${show(item.location, 'field-location')}
  <dt>Purchase date</dt>${show(item.purchase_date ? formatDate(item.purchase_date) : null, 'field-purchase-date')}
  <dt>Cost</dt>${show(item.cost_cents == null ? 'cost unknown' : formatCents(item.cost_cents), 'field-cost')}
  <dt>Supplier</dt>${show(item.supplier, 'field-supplier')}
  <dt>Warranty end</dt>${show(item.warranty_end ? formatDate(item.warranty_end) : null, 'field-warranty-end')}
  <dt>Warranty</dt><dd data-testid="item-warranty" data-warranty-state="${w.state}" class="w-${w.state}">${w.label}</dd>
  <dt>Notes</dt>${show(item.notes, 'field-notes')}
  <dt>Added</dt>${show(formatTimestamp(item.created_at, tz), 'field-created-at')}
  <dt>Version</dt>${show(String(item.version), 'field-version')}
</dl>
${actionsSection}
<h2>Assignment history</h2>
${assignments.length ? html`<div class="tablewrap"><table data-testid="assignment-history" data-rows="${assignments.length}">
<thead><tr><th>Who</th><th>From</th><th>To</th><th>Condition out</th><th>Condition in</th></tr></thead><tbody>${asgRows}</tbody></table></div>`
    : html`<p class="muted" data-testid="assignment-history-empty">Never assigned.</p>`}
<h2>Event log</h2>
<div class="tablewrap"><table data-testid="event-log"><thead><tr><th>When</th><th>Who</th><th>What</th></tr></thead><tbody>${evRows}</tbody></table></div>
<h2>Label preview</h2>
<div class="label-preview" data-testid="label-preview">
  <div class="qr" data-testid="label-qr-placeholder">${itemQrSvg(itemUrl, { sizePx: 120 })}</div>
  <div><div><strong data-testid="label-company">${ctx.settings.company_name}</strong></div>
    <div style="font-size:20px;font-weight:700" data-testid="label-tag">${item.tag}</div>
    <div data-testid="label-make-model">${makeModel(item)}</div>
    <div class="muted" style="font-size:12px" data-testid="label-url">${itemUrl}</div>
    <p class="no-print"><a href="${itemPath(item.tag)}/label" data-testid="open-label">Open the printable label</a></p></div>
</div>`);
}

// ---------- Item: the holder's view (R5) and the found-item message (section 4) ----------

function itemHolderPage(ctx, { item, myAssignments, errors = [], actionValues = null }) {
  const tz = ctx.settings.time_zone;
  const w = warrantyState(item.warranty_end, ctx.today, ctx.settings.warranty_notice_days);
  const open = myAssignments.find((a) => !a.checked_in_at);
  const show = (v, testid) => html`<dd data-testid="${testid}">${v == null || v === '' ? html`<span class="muted">—</span>` : v}</dd>`;
  const rows = myAssignments.map((a) => html`<tr data-testid="my-item-assignment-row-${a.id}">
  <td data-testid="assignment-from">${formatTimestamp(a.checked_out_at, tz)}</td>
  <td data-testid="assignment-to">${a.checked_in_at ? formatTimestamp(a.checked_in_at, tz) : 'Now'}</td>
  <td data-testid="assignment-condition-out">${a.condition_out || ''}</td>
  <td data-testid="assignment-condition-in">${a.condition_in || ''}</td></tr>`);
  return layout(ctx, item.tag, html`<div data-testid="item-holder-view">
<h1><span data-testid="item-tag">${item.tag}</span> · <span data-testid="item-make-model">${makeModel(item)}</span> ${statusBadge(item.status, 'item-status')}</h1>
${errorBox(errors)}
<dl class="fields" data-testid="item-fields">
  <dt>Type</dt>${show(item.type_name, 'field-type')}
  <dt>Make</dt>${show(item.make, 'field-make')}
  <dt>Model</dt>${show(item.model, 'field-model')}
  <dt>Serial number</dt>${show(item.serial_number, 'field-serial')}
  <dt>Holder</dt><dd><span data-testid="item-holder" data-person-id="${item.holder_id}">${item.holder_name} (you)</span></dd>
  <dt>With you since</dt>${show(open ? formatDate(dateInTimeZone(new Date(open.checked_out_at).getTime(), tz)) : null, 'field-since')}
  <dt>Location</dt>${show(item.location, 'field-location')}
  <dt>Warranty</dt><dd data-testid="item-warranty" data-warranty-state="${w.state}" class="w-${w.state}">${w.label}</dd>
</dl>
<h2>Something wrong with it?</h2>
<div class="actions">${reportProblemForm(item, { values: actionValues && actionValues.action === 'report_problem' ? actionValues.values : {} })}</div>
<h2>Your history with this item</h2>
<div class="tablewrap"><table data-testid="assignment-history"><thead><tr><th>From</th><th>To</th><th>Condition out</th><th>Condition in</th></tr></thead><tbody>${rows}</tbody></table></div>
<p class="muted">Questions? Contact ${ctx.settings.it_email}.</p>
</div>`);
}

const foundItemText = (settings) => `This item belongs to ${settings.company_name}. If you found it, contact ${settings.it_email}.`;

function foundItemPage(ctx) {
  return layout(ctx, 'Found item', html`<div class="notice found" data-testid="found-item">
  <p data-testid="found-item-message">${foundItemText(ctx.settings)}</p>
  ${ctx.me ? '' : html`<p class="muted no-print" style="font-size:13px"><a href="/signin" data-testid="found-item-sign-in">Sign in</a></p>`}
</div>`);
}

// ---------- Label (screen 3) ----------

function labelsPage(ctx, { items, urlFor, missing = [] }) {
  const single = items.length === 1;
  return layout(ctx, single ? `Label ${items[0].tag}` : 'Labels', html`<div class="no-print">
  <h1>${single ? `Label for ${items[0].tag}` : `Labels (${items.length})`}</h1>
  <p class="muted">Print this page with your browser (Ctrl+P or ⌘P). Each QR code opens the item's page.</p>
  ${missing.length ? html`<div class="errors" data-testid="form-errors"><span data-testid="form-error">No item with the tag ${missing.join(', ')}.</span></div>` : ''}
  ${items.length ? '' : html`<p data-testid="labels-empty">No items selected. Tick items on the <a href="/items">Items</a> page, then choose Print labels.</p>`}
</div>
<div class="label-sheet" data-testid="label-sheet" data-count="${items.length}">${items.map((it) => labelBlock(ctx, it, urlFor(it), `label-${it.tag}`))}</div>
${single ? html`<p class="no-print"><a href="${itemPath(items[0].tag)}" data-testid="label-back">Back to ${items[0].tag}</a></p>` : ''}`);
}

// ---------- My equipment (screen 5) ----------

// The open asset check on My equipment (R10): one row per item with "I have it" / "I don't have it" and a note.
function myCheckSection(ctx, myCheck, answerValues) {
  if (!myCheck) return html`<p class="muted" data-testid="my-check-none">No asset check is waiting for you.</p>`;
  const { check, responses } = myCheck;
  const pending = responses.filter((r) => r.answer === 'pending').length;
  const rows = responses.map((r) => {
    const held = r.item_status === 'assigned' && r.item_holder_id === (ctx.me && ctx.me.id);
    const answer = r.answer === 'pending'
      ? html`<form method="post" action="/my/check/${encodeURIComponent(r.id)}" class="answer-form" data-testid="my-check-answer-form-${r.tag}" novalidate>
      <input type="text" name="note" maxlength="300" value="${answerValues && answerValues.responseId === r.id ? answerValues.note : ''}" placeholder="Note (needed if you don't have it)" aria-label="Note for ${r.tag}" data-testid="check-note-${r.tag}">
      <button type="submit" name="answer" value="have_it" data-testid="check-have-it-${r.tag}">I have it</button>
      <button type="submit" name="answer" value="dont_have_it" class="danger" data-testid="check-dont-have-it-${r.tag}">I don't have it</button>
    </form>`
      : html`<span class="ans-${r.answer}" data-testid="my-check-answer-${r.tag}" data-answer="${r.answer}">${r.answer === 'have_it' ? 'You have it' : "You don't have it"}</span>${r.note ? html` <span class="muted" data-testid="my-check-note-${r.tag}">(${r.note})</span>` : ''}`;
    return html`<tr data-testid="my-check-row-${r.tag}" data-answer="${r.answer}" data-response-id="${r.id}">
  <td data-testid="my-check-item">${r.tag} ${r.make} ${r.model}${held ? '' : html` <span class="muted">(no longer with you)</span>`}</td>
  <td data-testid="my-check-serial">${r.serial_number || ''}</td>
  <td>${answer}</td></tr>`;
  });
  return html`<div class="checkbox open" data-testid="my-check" data-check-id="${check.id}" data-pending="${pending}">
  <h2 style="margin-top:0">Asset check: please confirm the equipment you have</h2>
  <p>${pending ? html`IT asked on ${formatDate(dateInTimeZone(new Date(check.started_at).getTime(), ctx.settings.time_zone))} who has which equipment. Please answer for each item by <strong data-testid="my-check-due" data-date="${check.due_date}">${formatDate(check.due_date)}</strong>. If you don't have an item, say what happened in the note.`
    : html`<span data-testid="my-check-done">Thanks, you have answered for every item.</span>`}</p>
  <div class="tablewrap"><table data-testid="my-check-items"><thead><tr><th>Item</th><th>Serial</th><th>Your answer</th></tr></thead><tbody>${rows}</tbody></table></div>
</div>`;
}

function myEquipmentPage(ctx, { held, past, errors = [], reportValues = null, myCheck = null, answerValues = null }) {
  const tz = ctx.settings.time_zone;
  const day = (iso) => (iso ? formatDate(dateInTimeZone(new Date(iso).getTime(), tz)) : '');
  const rows = held.map((it) => html`<tr data-testid="my-item-row-${it.tag}" data-tag="${it.tag}">
  <td data-testid="my-item-tag"><a href="${itemPath(it.tag)}" data-testid="my-item-link-${it.tag}">${it.tag}</a></td>
  <td data-testid="my-item-make-model">${makeModel(it)}</td>
  <td data-testid="my-item-serial">${it.serial_number || ''}</td>
  <td data-testid="my-item-since" data-date="${it.since ? dateInTimeZone(new Date(it.since).getTime(), tz) : ''}">${day(it.since)}</td>
  <td>${reportProblemForm(it, { back: '/my', suffix: it.tag, values: reportValues && reportValues.tag === it.tag ? reportValues : {} })}</td>
</tr>`);
  const pastRows = past.map((a) => html`<tr data-testid="my-past-row-${a.id}">
  <td data-testid="my-past-item">${a.tag} ${a.make} ${a.model}</td>
  <td data-testid="my-past-from">${day(a.checked_out_at)}</td>
  <td data-testid="my-past-to">${day(a.checked_in_at)}</td>
  <td data-testid="my-past-condition-in">${a.condition_in || ''}</td></tr>`);
  return layout(ctx, 'My equipment', html`<div data-testid="employee-home"><div data-testid="my-equipment">
<h1>My equipment</h1>
${errorBox(errors)}
${myCheckSection(ctx, myCheck, answerValues)}
<p class="muted">Equipment ${ctx.settings.company_name} has checked out to you. Questions? Contact ${ctx.settings.it_email}.</p>
${held.length ? html`<div class="tablewrap"><table data-testid="my-items" data-count="${held.length}">
<thead><tr><th>Tag</th><th>Item</th><th>Serial</th><th>Since</th><th>Report a problem</th></tr></thead><tbody>${rows}</tbody></table></div>`
    : html`<p data-testid="my-items-empty">You don't hold any equipment.</p>`}
<h2>Equipment you had before</h2>
${past.length ? html`<div class="tablewrap"><table data-testid="my-past"><thead><tr><th>Item</th><th>From</th><th>To</th><th>Condition in</th></tr></thead><tbody>${pastRows}</tbody></table></div>`
    : html`<p class="muted" data-testid="my-past-empty">Nothing yet.</p>`}
</div></div>`);
}

// ---------- People (screen 4) ----------

function personActiveButton(person, back) {
  const act = person.active ? 'deactivate' : 'activate';
  return html`<form method="post" action="/people/${encodeURIComponent(person.id)}/${act}" class="inline">
  <input type="hidden" name="back" value="${back}">
  <button type="submit" class="secondary" data-testid="${back === '/people' ? `person-${act}-${person.id}` : `${act}-person`}">${person.active ? 'Deactivate' : 'Activate'}</button></form>`;
}

function peoplePage(ctx, { people, errors = [], form = {} }) {
  const holding = people.filter((p) => p.held_count > 0);
  const rows = people.map((p) => html`<tr data-testid="person-row-${p.id}" data-person-id="${p.id}" data-active="${p.active ? '1' : '0'}">
  <td data-testid="person-name"><a href="/people/${encodeURIComponent(p.id)}" data-testid="person-link-${p.id}">${p.name}</a></td>
  <td data-testid="person-email">${p.email}</td>
  <td data-testid="person-role">${p.is_it_admin ? 'IT admin' : 'Employee'}</td>
  <td data-testid="person-status">${p.active ? 'Active' : 'Inactive'}</td>
  <td data-testid="person-item-count" data-value="${p.held_count}">${p.held_count}</td>
  <td data-testid="person-value" data-cents="${p.held_value_cents}">${formatCents(p.held_value_cents)}${p.held_cost_unknown ? html` <span class="muted" data-testid="person-cost-unknown">(${p.held_cost_unknown} cost unknown)</span>` : ''}</td>
  <td>${personActiveButton(p, '/people')}</td>
</tr>`);
  return layout(ctx, 'People', html`<h1>People</h1>
${errorBox(errors)}
<p class="muted" data-testid="people-summary">${holding.length} of ${people.length} people hold equipment. A person can't be deactivated while they hold items.</p>
<div class="tablewrap"><table data-testid="people-table">
<thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th>Items held</th><th>Value held</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
<h2>Add a person</h2>
<form method="post" action="/people" class="row" data-testid="add-person-form" novalidate>
  <input type="text" name="name" value="${form.name || ''}" maxlength="80" placeholder="Name" aria-label="Name" data-testid="new-person-name">
  <input type="email" name="email" value="${form.email || ''}" placeholder="name@fernway.example" aria-label="Email" data-testid="new-person-email">
  <label class="row" style="gap:4px"><input type="checkbox" name="is_it_admin" value="1"${raw(form.is_it_admin ? ' checked' : '')} data-testid="new-person-admin"> IT admin</label>
  <button type="submit" data-testid="add-person">Add person</button>
</form>`);
}

function personPage(ctx, { person, held, assignments, errors = [] }) {
  const tz = ctx.settings.time_zone;
  const value = held.reduce((s, it) => s + (it.cost_cents || 0), 0);
  const unknown = held.filter((it) => it.cost_cents == null).length;
  const day = (iso) => (iso ? formatDate(dateInTimeZone(new Date(iso).getTime(), tz)) : '');
  const heldRows = held.map((it) => html`<tr data-testid="person-item-row-${it.tag}">
  <td data-testid="person-item-tag"><a href="${itemPath(it.tag)}">${it.tag}</a></td>
  <td data-testid="person-item-make-model">${makeModel(it)}</td>
  <td data-testid="person-item-since">${day(it.since)}</td>
  <td data-testid="person-item-cost">${it.cost_cents == null ? html`<span class="muted">cost unknown</span>` : formatCents(it.cost_cents)}</td></tr>`);
  const past = assignments.filter((a) => a.checked_in_at);
  const pastRows = past.map((a) => html`<tr data-testid="person-assignment-row-${a.id}">
  <td data-testid="person-assignment-item"><a href="${itemPath(a.tag)}">${a.tag}</a> ${a.make} ${a.model}</td>
  <td data-testid="person-assignment-from">${formatTimestamp(a.checked_out_at, tz)}</td>
  <td data-testid="person-assignment-to">${formatTimestamp(a.checked_in_at, tz)}</td>
  <td data-testid="person-assignment-condition-out">${a.condition_out || ''}</td>
  <td data-testid="person-assignment-condition-in">${a.condition_in || ''}</td></tr>`);
  return layout(ctx, person.name, html`<div class="row" style="justify-content:space-between">
  <h1 data-testid="person-detail-name">${person.name}</h1>${personActiveButton(person, `/people/${person.id}`)}</div>
${errorBox(errors)}
<dl class="fields" data-testid="person-detail">
  <dt>Email</dt><dd data-testid="person-detail-email">${person.email}</dd>
  <dt>Role</dt><dd data-testid="person-detail-role">${person.is_it_admin ? 'IT admin' : 'Employee'}</dd>
  <dt>Status</dt><dd data-testid="person-detail-status">${person.active ? 'Active' : 'Inactive'}</dd>
  <dt>Items held</dt><dd data-testid="person-held-count" data-value="${held.length}">${held.length}</dd>
  <dt>Value held</dt><dd data-testid="person-held-value" data-cents="${value}">${formatCents(value)}${unknown ? ` (${unknown} cost unknown)` : ''}</dd>
</dl>
<h2>Items held now</h2>
${held.length ? html`<div class="tablewrap"><table data-testid="person-items"><thead><tr><th>Tag</th><th>Item</th><th>Since</th><th>Cost</th></tr></thead><tbody>${heldRows}</tbody></table></div>`
    : html`<p class="muted" data-testid="person-items-empty">Holds nothing.</p>`}
<h2>Past assignments</h2>
${past.length ? html`<div class="tablewrap"><table data-testid="person-assignments"><thead><tr><th>Item</th><th>From</th><th>To</th><th>Condition out</th><th>Condition in</th></tr></thead><tbody>${pastRows}</tbody></table></div>`
    : html`<p class="muted" data-testid="person-assignments-empty">No past assignments.</p>`}
<p><a href="/people" data-testid="people-back">All people</a></p>`);
}

// ---------- Asset checks (screen 6, R10) ----------

const ANSWER_LABEL = { pending: 'Not answered', have_it: 'Has it', dont_have_it: "Doesn't have it" };
const checkDay = (iso, tz) => formatDate(dateInTimeZone(new Date(iso).getTime(), tz));

function responsesTable(ctx, responses, { closed }) {
  const tz = ctx.settings.time_zone;
  const rows = responses.map((r) => html`<tr data-testid="check-response-row-${r.tag}" data-answer="${r.answer}" data-person-id="${r.person_id}">
  <td data-testid="check-response-item"><a href="${itemPath(r.tag)}">${r.tag}</a> ${r.make} ${r.model}</td>
  <td data-testid="check-response-person">${r.person_name}</td>
  <td data-testid="check-response-answer" data-answer="${r.answer}" class="ans-${r.answer}">${r.answer === 'pending' && closed ? 'Unanswered' : ANSWER_LABEL[r.answer]}</td>
  <td data-testid="check-response-note">${r.note || ''}</td>
  <td data-testid="check-response-when">${r.answered_at ? formatTimestamp(r.answered_at, tz) : (r.reminded_at ? `Reminded ${checkDay(r.reminded_at, tz)}` : '')}</td></tr>`);
  return html`<div class="tablewrap"><table data-testid="check-responses" data-count="${responses.length}">
<thead><tr><th>Item</th><th>Person</th><th>Answer</th><th>Note</th><th>When</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

function summaryCounts(counts, prefix, { closed }) {
  const box = (key, value, label) => html`<div class="total"><div class="n" data-testid="${prefix}-${key}" data-value="${value}">${value}</div><div class="l">${label}</div></div>`;
  return html`<div class="totals" data-testid="${prefix}">
  ${box('confirmed', counts.confirmed, 'Confirmed')}${box('disputed', counts.disputed, 'Disputed')}${box(closed ? 'unanswered' : 'pending', counts.pending, closed ? 'Unanswered' : 'Not answered yet')}
  ${box('total', counts.total, 'Items in the check')}
</div>`;
}

function checksPage(ctx, { open, openResponses = [], openProgress = [], openCounts = null, reminderDate = null, preview, past, errors = [] }) {
  const tz = ctx.settings.time_zone;
  const startForm = html`<form method="post" action="/checks" class="row" data-testid="start-check-form" data-allowed="${open ? 'false' : 'true'}">
  <button type="submit"${raw(open ? ' class="secondary"' : '')} data-testid="start-check">Start an asset check</button>
  <span class="muted" data-testid="start-check-preview" data-items="${preview.items.length}" data-people="${preview.people.length}">${open
    ? 'Only one check can be open at a time; close the open check first.'
    : preview.items.length
      ? `Asks ${preview.people.length} ${preview.people.length === 1 ? 'person' : 'people'} (${preview.people.map((p) => p.name).join(', ')}) to confirm ${preview.items.length} checked-out item${preview.items.length === 1 ? '' : 's'}. Each is emailed once; people who have not answered after 7 days get one reminder.`
      : 'No items are checked out, so there is nothing to check.'}</span>
</form>`;
  const progressRows = openProgress.map((p) => html`<tr data-testid="check-progress-row-${p.person_id}" data-pending="${p.pending}">
  <td data-testid="check-progress-name">${p.person_name}</td>
  <td data-testid="check-progress-items" data-value="${p.total}">${p.total}</td>
  <td data-testid="check-progress-confirmed" data-value="${p.confirmed}">${p.confirmed}</td>
  <td data-testid="check-progress-disputed" data-value="${p.disputed}">${p.disputed}</td>
  <td data-testid="check-progress-pending" data-value="${p.pending}">${p.pending}</td>
  <td data-testid="check-progress-status">${p.pending === 0 ? 'Done' : 'Waiting'}</td>
  <td data-testid="check-progress-reminded">${p.reminded_at ? checkDay(p.reminded_at, tz) : html`<span class="muted">—</span>`}</td></tr>`);
  const openBlock = open ? html`<div class="checkbox open" data-testid="open-check" data-check-id="${open.id}">
  <h2 style="margin-top:0">Open check</h2>
  <p>Started <span data-testid="open-check-started">${formatTimestamp(open.started_at, tz)}</span> by ${open.started_by_name || 'IT'}.
    Answers due <span data-testid="open-check-due" data-date="${open.due_date}">${formatDate(open.due_date)}</span>;
    people who have not answered by <span data-testid="open-check-reminder-date" data-date="${reminderDate}">${formatDate(reminderDate)}</span> get one reminder from the daily job.</p>
  ${summaryCounts(openCounts, 'open-check-counts', { closed: false })}
  <h3>Progress by person</h3>
  <div class="tablewrap"><table data-testid="check-progress">
  <thead><tr><th>Person</th><th>Items</th><th>Has it</th><th>Doesn't have it</th><th>Not answered</th><th>Status</th><th>Reminded</th></tr></thead><tbody>${progressRows}</tbody></table></div>
  <h3>Items</h3>
  ${responsesTable(ctx, openResponses, { closed: false })}
  <form method="post" action="/checks/${encodeURIComponent(open.id)}/close" class="row" style="margin-top:12px" data-testid="close-check-form">
    <button type="submit" data-testid="close-check">Close this check</button>
    <span class="muted">Items nobody answered for are counted as unanswered.</span>
  </form>
</div>` : html`<p class="muted" data-testid="no-open-check">No asset check is open.</p>`;
  const pastRows = past.map((c) => html`<tr data-testid="past-check-row-${c.id}">
  <td data-testid="past-check-started"><a href="/checks/${encodeURIComponent(c.id)}" data-testid="past-check-link-${c.id}">${formatTimestamp(c.started_at, tz)}</a></td>
  <td data-testid="past-check-closed">${formatTimestamp(c.closed_at, tz)}</td>
  <td data-testid="past-check-people" data-value="${c.people}">${c.people}</td>
  <td data-testid="past-check-confirmed" data-value="${c.confirmed}">${c.confirmed}</td>
  <td data-testid="past-check-disputed" data-value="${c.disputed}">${c.disputed}</td>
  <td data-testid="past-check-unanswered" data-value="${c.pending}">${c.pending}</td></tr>`);
  return layout(ctx, 'Asset checks', html`<div data-testid="checks-page"><h1>Asset checks</h1>
${errorBox(errors)}
<p class="muted">An asset check asks everyone who holds equipment to confirm each item: "I have it" or "I don't have it" (with a note). "Don't have it" answers are emailed to IT straight away.</p>
${startForm}
${openBlock}
<h2>Past checks</h2>
${past.length ? html`<div class="tablewrap"><table data-testid="past-checks"><thead><tr><th>Started</th><th>Closed</th><th>People</th><th>Confirmed</th><th>Disputed</th><th>Unanswered</th></tr></thead><tbody>${pastRows}</tbody></table></div>`
    : html`<p class="muted" data-testid="past-checks-empty">No closed checks yet.</p>`}
</div>`);
}

function checkDetailPage(ctx, { check, responses, counts }) {
  const tz = ctx.settings.time_zone;
  const closed = !!check.closed_at;
  return layout(ctx, 'Asset check', html`<div data-testid="check-detail" data-check-id="${check.id}" data-closed="${closed ? 'true' : 'false'}">
<h1>Asset check ${closed ? '(closed)' : '(open)'}</h1>
<p>Started <span data-testid="check-detail-started">${formatTimestamp(check.started_at, tz)}</span> by ${check.started_by_name || 'IT'}${closed
    ? html`, closed <span data-testid="check-detail-closed">${formatTimestamp(check.closed_at, tz)}</span>` : ''}. Answers were due ${formatDate(check.due_date)}.</p>
${summaryCounts(counts, closed ? 'check-summary' : 'open-check-counts', { closed })}
${responsesTable(ctx, responses, { closed })}
<p><a href="/checks" data-testid="checks-back">All asset checks</a></p>
</div>`);
}

// ---------- Admin: Outbox ----------

function outboxPage(ctx, { notifications, providerConfigured }) {
  const tz = ctx.settings.time_zone;
  const rows = notifications.map((n) => html`<tr data-testid="outbox-row-${n.id}" data-kind="${n.kind}" data-status="${n.status}">
  <td data-testid="outbox-created">${formatTimestamp(n.created_at, tz)}</td>
  <td data-testid="outbox-kind">${n.kind}</td>
  <td data-testid="outbox-to">${n.to_email}</td>
  <td><span data-testid="outbox-subject">${n.subject}</span>
    <details><summary class="muted" style="font-size:12px">Body</summary><pre class="mail" data-testid="outbox-body">${n.body}</pre></details></td>
  <td data-testid="outbox-item">${n.item_tag || ''}</td>
  <td><span data-testid="outbox-status" data-status="${n.status}" class="badge">${n.status}</span>${n.error ? html`<div class="muted" data-testid="outbox-error">${n.error}</div>` : ''}</td>
</tr>`);
  return layout(ctx, 'Admin: Outbox', html`<h1>Admin: Outbox</h1>
${ctx.lastJobRun !== undefined ? html`<p class="muted" style="font-size:13px">Scheduled job: ${jobResult(ctx.lastJobRun, 'outbox-last-job')}</p>` : ''}
<p class="muted" data-testid="outbox-provider-note">${providerConfigured ? 'Emails are written here first, then sent.' : 'No email provider is configured, so emails are written here and logged, not sent (status "logged").'}</p>
<div class="tablewrap"><table data-testid="outbox-table" data-count="${notifications.length}">
<thead><tr><th>Created</th><th>Kind</th><th>To</th><th>Subject</th><th>Item</th><th>Status</th></tr></thead>
<tbody>${rows.length ? rows : html`<tr><td colspan="6" class="muted" data-testid="outbox-empty">No emails yet.</td></tr>`}</tbody></table></div>`);
}

// ---------- Import and export (screen 7, R12, section 12) ----------

const IMPORT_COLUMNS_TEXT = 'type, make, model, serial_number, purchase_date, cost, supplier, warranty_end, location, holder_email';

function importPreviewSection(ctx, { preview, csvB64, sourceName }) {
  if (!preview) return '';
  if (preview.fileErrors.length) return '';
  const rows = preview.rows.map((r) => {
    const c = r.cells;
    const ready = r.status === 'ready';
    return html`<tr data-testid="import-row-${r.row}" data-row="${r.row}" data-status="${r.status}"${raw(ready ? ` data-tag="${r.tag}"` : '')}>
  <td data-testid="import-row-number">${r.row}</td>
  <td data-testid="import-row-status" data-status="${r.status}"><span class="badge ${ready ? 'st-in_stock' : 'st-lost'}">${ready ? 'Ready' : 'Error'}</span></td>
  <td data-testid="import-row-tag">${ready ? r.tag : html`<span class="muted">—</span>`}</td>
  <td data-testid="import-row-type">${c.type}</td>
  <td data-testid="import-row-make-model">${`${c.make} ${c.model}`.trim()}</td>
  <td data-testid="import-row-serial">${c.serial_number}</td>
  <td data-testid="import-row-purchase-date">${c.purchase_date}</td>
  <td data-testid="import-row-cost">${c.cost}</td>
  <td data-testid="import-row-warranty-end">${c.warranty_end}</td>
  <td data-testid="import-row-location">${c.location}</td>
  <td data-testid="import-row-holder">${r.holder ? html`${r.holder.name} <span class="muted">(${r.holder.email})</span>` : (c.holder_email || html`<span class="muted">In stock</span>`)}</td>
  <td data-testid="import-row-errors" data-count="${r.errors.length}">${r.errors.length ? html`<ul class="rowerrors">${r.errors.map((e) => html`<li data-testid="import-row-error">${e}</li>`)}</ul>` : ''}</td>
</tr>`;
  });
  const n = preview.readyCount;
  return html`<section data-testid="import-preview" data-ready="${preview.readyCount}" data-errors="${preview.errorCount}">
<h2>Preview</h2>
<p class="muted" data-testid="import-source">${sourceName ? `From ${sourceName}: ` : ''}${preview.rows.length} item row${preview.rows.length === 1 ? '' : 's'}${preview.blankRows ? `, ${preview.blankRows} blank row${preview.blankRows === 1 ? '' : 's'} skipped` : ''}. Nothing has been imported yet.</p>
<div class="totals">
  <div class="total"><div class="n" data-testid="import-ready-count" data-value="${preview.readyCount}">${preview.readyCount}</div><div class="l">Ready to import</div></div>
  <div class="total"><div class="n" data-testid="import-error-count" data-value="${preview.errorCount}">${preview.errorCount}</div><div class="l">With errors (not imported)</div></div>
</div>
${preview.ignoredColumns.length ? html`<p class="muted" data-testid="import-ignored-columns" data-columns="${preview.ignoredColumns.join(',')}">Ignored columns (not part of the import): ${preview.ignoredColumns.join(', ')}.</p>` : ''}
<div class="tablewrap"><table data-testid="import-preview-table" data-rows="${preview.rows.length}">
<thead><tr><th>Row</th><th>Status</th><th>Tag</th><th>Type</th><th>Make and model</th><th>Serial</th><th>Purchased</th><th>Cost</th><th>Warranty end</th><th>Location</th><th>Holder</th><th>Errors</th></tr></thead>
<tbody>${rows}</tbody></table></div>
<form method="post" action="/import/confirm" class="row" style="margin-top:12px" data-testid="import-confirm-form">
  <input type="hidden" name="csv_b64" value="${csvB64}" data-testid="import-confirm-csv">
  <input type="hidden" name="expect_ready" value="${preview.rows.filter((r) => r.status === 'ready').map((r) => r.row).join(',')}">
  <input type="hidden" name="source" value="${sourceName}">
  <button type="submit" data-testid="import-confirm"${raw(n ? '' : ' disabled')}>${n ? `Import ${n} ready row${n === 1 ? '' : 's'}` : 'Nothing to import'}</button>
  <span class="muted">${preview.errorCount ? `Rows with errors are skipped. Fix them in your spreadsheet and import them again later.` : 'Every row is ready.'} Tags are assigned in row order when you confirm.</span>
</form>
</section>`;
}

function importPage(ctx, { csvText = '', errors = [], preview = null, csvB64 = '', sourceName = '' }) {
  return layout(ctx, 'Import and export', html`<h1>Import and export</h1>
<h2>Import items from a CSV</h2>
<p class="muted">The first row must be the header. Accepted columns: <code>${IMPORT_COLUMNS_TEXT}</code>. type, make and model are required; the others may be left out or blank.
Types must match Admin: Types; dates are YYYY-MM-DD; cost is in dollars (1299 or 1,299.00); a row with a holder_email is created checked out to that person. You see a preview first, and only the rows without errors are imported.
<a href="/import/template.csv" data-testid="import-template-link">Download a blank template</a>.</p>
${errorBox(errors.length ? errors : (preview && preview.fileErrors.length ? preview.fileErrors : []))}
<form class="stack" method="post" action="/import/preview" enctype="multipart/form-data" data-testid="import-form" novalidate>
  <label>CSV file <span class="hint">(UTF-8, up to 1 MB)</span><input type="file" name="csv_file" accept=".csv,text/csv,text/plain" data-testid="import-file"></label>
  <label>Or paste the CSV text <span class="hint">(including the header row)</span><textarea name="csv_text" rows="8" spellcheck="false" placeholder="type,make,model,serial_number,purchase_date,cost,supplier,warranty_end,location,holder_email" data-testid="import-text">${csvText}</textarea></label>
  <div class="row"><button type="submit" data-testid="import-preview-button">Preview</button>${preview ? html` <a href="/import" data-testid="import-start-over">Start over</a>` : ''}</div>
</form>
${importPreviewSection(ctx, { preview, csvB64, sourceName })}
<h2>Export</h2>
<p class="muted">CSV downloads of the whole register, for an auditor or insurer.</p>
<ul data-testid="exports">
  <li><a href="/export/items.csv" download data-testid="export-items">Items (CSV)</a>: every item with every field, its holder's name and email, and its warranty state today.</li>
  <li><a href="/export/assignments.csv" download data-testid="export-assignments">Assignments (CSV)</a>: every hand-over: tag, person, checked out, checked in and the conditions.</li>
</ul>`);
}

function importBatchPage(ctx, { batch }) {
  const tz = ctx.settings.time_zone;
  const rows = batch.items.map((it) => html`<tr data-testid="import-result-row-${it.tag}" data-tag="${it.tag}" data-status="${it.status}">
  <td data-testid="import-result-row-number">${it.row}</td>
  <td><a href="${itemPath(it.tag)}" data-testid="import-result-link-${it.tag}">${it.tag}</a></td>
  <td>${it.type_name}</td><td>${makeModel(it)}</td>
  <td>${statusBadge(it.status, 'import-result-status')}</td>
  <td data-testid="import-result-holder">${it.status === 'assigned' ? it.holder_name : html`<span class="muted">—</span>`}</td></tr>`);
  return layout(ctx, 'Import finished', html`<h1>Import finished</h1>
<p data-testid="import-result" data-imported="${batch.items.length}" data-errors="${batch.errorCount}" data-tags="${batch.items.map((i) => i.tag).join(',')}">${batch.message}</p>
<p class="muted">Imported ${formatTimestamp(batch.at, tz)} by ${batch.actorName || 'IT'}${batch.source ? ` from ${batch.source}` : ''}.</p>
<div class="tablewrap"><table data-testid="import-result-items"><thead><tr><th>Row</th><th>Tag</th><th>Type</th><th>Make and model</th><th>Status</th><th>Holder</th></tr></thead><tbody>${rows}</tbody></table></div>
<p><a href="/import" data-testid="import-again">Import more</a> · <a href="/items">Items</a></p>`);
}

// ---------- Admin: Types ----------

function typesPage(ctx, { types, errors = [], newName = '' }) {
  const rows = types.map((t) => html`<tr data-testid="type-row-${t.id}" data-type-name="${t.name}">
  <td data-testid="type-name">${t.name}</td>
  <td data-testid="type-item-count">${t.item_count}</td>
  <td data-testid="type-active" data-active="${t.active ? '1' : '0'}">${t.active ? 'Active' : 'Inactive'}</td>
  <td><form method="post" action="/admin/types/${encodeURIComponent(t.id)}/rename" class="row">
      <input type="text" name="name" value="${t.name}" maxlength="40" aria-label="New name for ${t.name}" data-testid="type-rename-input-${t.id}">
      <button type="submit" class="secondary" data-testid="type-rename-${t.id}">Rename</button></form></td>
  <td><form method="post" action="/admin/types/${encodeURIComponent(t.id)}/${t.active ? 'deactivate' : 'activate'}">
      <button type="submit" class="secondary" data-testid="type-toggle-${t.id}">${t.active ? 'Deactivate' : 'Activate'}</button></form></td>
</tr>`);
  return layout(ctx, 'Admin: Types', html`<h1>Admin: Types</h1>
<p class="muted">Inactive types stay on existing items but cannot be chosen for new ones.</p>
${errorBox(errors)}
<div class="tablewrap"><table data-testid="types-table"><thead><tr><th>Name</th><th>Items</th><th>Status</th><th>Rename</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
<h2>Add a type</h2>
<form method="post" action="/admin/types" class="row" data-testid="add-type-form">
  <input type="text" name="name" value="${newName}" maxlength="40" placeholder="Type name" aria-label="Type name" data-testid="new-type-name">
  <button type="submit" data-testid="add-type">Add type</button>
</form>`);
}

// ---------- Admin: Settings ----------

function settingsPage(ctx, { form, errors = [], nextTag, timeZones }) {
  const f = form;
  return layout(ctx, 'Admin: Settings', html`<h1>Admin: Settings</h1>
${errorBox(errors)}
<form class="stack" method="post" action="/admin/settings" data-testid="settings-form" novalidate>
  <label>Company name<input type="text" name="company_name" value="${f.company_name}" maxlength="80" data-testid="settings-company-name"></label>
  <label>IT email <span class="hint">(shown on the found-item page)</span><input type="email" name="it_email" value="${f.it_email}" data-testid="settings-it-email"></label>
  <label>Time zone <span class="hint">(the team's calendar dates follow this zone)</span>
    <input type="text" name="time_zone" value="${f.time_zone}" list="time-zones" data-testid="settings-time-zone"></label>
  <datalist id="time-zones">${timeZones.map((z) => html`<option value="${z}">`)}</datalist>
  <label>Warranty notice in days <span class="hint">(an item is Ending soon this many days before its warranty end)</span>
    <input type="number" name="warranty_notice_days" value="${f.warranty_notice_days}" min="1" max="365" data-testid="settings-warranty-notice-days"></label>
  <label>Tag prefix <span class="hint">(changing it affects only new items)</span>
    <input type="text" name="tag_prefix" value="${f.tag_prefix}" maxlength="10" data-testid="settings-tag-prefix"></label>
  <div><strong>Next tag number</strong> <span data-testid="settings-next-tag-number">${f.next_tag_number}</span>
    <span class="hint muted">The next new item gets <span data-testid="settings-next-tag">${nextTag}</span>. Tag numbers are never reused, so this cannot be edited.</span></div>
  <div class="row"><button type="submit" data-testid="settings-save">Save settings</button></div>
</form>`);
}

module.exports = {
  layout, signInPage, askItPage, deniedPage, notFoundPage, itemsPage, itemFormPage, itemToForm,
  itemPage, itemHolderPage, foundItemPage, foundItemText, labelsPage, myEquipmentPage, peoplePage, personPage, outboxPage,
  typesPage, settingsPage, describeEvent, itemPath, itemQrSvg, checksPage, checkDetailPage, jobResult,
  importPage, importBatchPage,
};
