// Server-rendered HTML. Every dynamic value goes through h() so customer text is shown as text, never HTML.
import {
  formatCents, centsToDollarInput, formatDateTime, formatDate, renderTemplate, ADMIN_ONLY_PAGE, NOT_ON_TEAM,
  SOURCES, SOURCE_LABELS, STATUS_LABELS,
} from './rules.js';

export function h(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

const CSS = `
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#1d2330;background:#f6f7f9}
a{color:#2453c9}
header.top{background:#1d2330;color:#fff;padding:.6rem 1rem;display:flex;flex-wrap:wrap;gap:.5rem 1rem;align-items:center}
header.top .brand{font-weight:700;color:#fff;text-decoration:none;margin-right:auto}
header.top nav{display:flex;flex-wrap:wrap;gap:.25rem .9rem}
header.top nav a{color:#cfd8ea;text-decoration:none}
header.top nav a.on{color:#fff;text-decoration:underline}
header.top .who{font-size:.9rem;color:#cfd8ea;display:flex;gap:.5rem;align-items:center}
header.top .who form{margin:0}
header.top .who button{background:none;border:1px solid #55607a;color:#cfd8ea;padding:.15rem .5rem;border-radius:4px;font-size:.85rem;cursor:pointer}
main{max-width:980px;margin:0 auto;padding:1rem}
h1{font-size:1.5rem;margin:.5rem 0 1rem}
h2{font-size:1.15rem;margin:1.5rem 0 .5rem}
.card{background:#fff;border:1px solid #dde1e8;border-radius:8px;padding:1rem;margin:0 0 1rem}
.flash{padding:.7rem 1rem;border-radius:6px;margin:0 0 1rem}
.flash.ok{background:#e6f5ea;border:1px solid #9fd3ad}
.flash.err{background:#fdecec;border:1px solid #f0a8a8}
.muted{color:#5d6678;font-size:.9rem}
.stat{font-size:1.6rem;font-weight:700}
label{display:block;font-weight:600;margin:.6rem 0 .2rem}
label.inline{display:inline-flex;gap:.4rem;align-items:center;font-weight:400}
input[type=text],input[type=email],input[type=number],select,textarea{width:100%;padding:.55rem .6rem;border:1px solid #b9c0cc;border-radius:6px;font:inherit;background:#fff}
textarea{min-height:8rem}
button,.btn{display:inline-block;background:#2453c9;color:#fff;border:0;border-radius:6px;padding:.55rem 1rem;font:inherit;cursor:pointer;text-decoration:none;margin-top:.6rem}
button.secondary,.btn.secondary{background:#fff;color:#2453c9;border:1px solid #2453c9}
button.danger{background:#b3261e}
button.small{padding:.3rem .6rem;font-size:.9rem;margin-top:0}
.row{display:flex;flex-wrap:wrap;gap:.75rem}
.row>*{flex:1 1 200px}
table{width:100%;border-collapse:collapse;background:#fff}
th,td{text-align:left;padding:.55rem .6rem;border-bottom:1px solid #e5e8ee;vertical-align:top}
th{font-size:.85rem;color:#5d6678;font-weight:600}
td.num,th.num{text-align:right;white-space:nowrap}
.tag{display:inline-block;font-size:.78rem;padding:.05rem .45rem;border-radius:99px;background:#eef1f6;color:#3b4457;margin-right:.25rem}
.tag.ok{background:#e6f5ea;color:#1e6b34}
.tag.err{background:#fdecec;color:#9b1c1c}
.tag.arch{background:#f3eee1;color:#7a5b12}
.actions{display:flex;gap:.4rem;flex-wrap:wrap;align-items:center}
.actions form{margin:0}
pre.preview{white-space:pre-wrap;background:#f6f7f9;border:1px dashed #b9c0cc;border-radius:6px;padding:.75rem;font:inherit;margin:.3rem 0 0}
.devbar{background:#fff8db;border-bottom:2px solid #e8c84a;padding:.5rem 1rem;font-size:.9rem}
.devbar .inner{max-width:980px;margin:0 auto;display:flex;flex-wrap:wrap;gap:.5rem 1.25rem;align-items:center}
.devbar form{display:flex;gap:.35rem;align-items:center;flex-wrap:wrap;margin:0}
.devbar select,.devbar input{width:auto;padding:.25rem .4rem;font-size:.9rem}
.devbar input[type=number]{width:4.5rem}
.devbar button{margin:0;padding:.25rem .6rem;font-size:.85rem}
.devbar strong{color:#7a5b12}
.tabs{display:flex;gap:.25rem;overflow-x:auto;border-bottom:1px solid #dde1e8;margin:0 0 1rem;-webkit-overflow-scrolling:touch}
.tabs a{white-space:nowrap;padding:.5rem .8rem;text-decoration:none;color:#3b4457;border-bottom:3px solid transparent}
.tabs a.on{color:#1d2330;font-weight:700;border-bottom-color:#2453c9}
.tabs .count{display:inline-block;min-width:1.4rem;text-align:center;font-size:.8rem;background:#eef1f6;border-radius:99px;padding:0 .35rem;margin-left:.25rem}
.filters{display:flex;flex-wrap:wrap;gap:.5rem;align-items:flex-end;margin:0 0 1rem}
.filters>div{flex:1 1 160px}
.filters label{margin:0 0 .15rem;font-size:.85rem}
.filters button,.filters .btn{margin-top:0}
.head-row{display:flex;flex-wrap:wrap;gap:.5rem;align-items:center;justify-content:space-between}
.head-row h1{margin:.5rem 0}
.fb-head{display:flex;flex-wrap:wrap;gap:.35rem .6rem;align-items:baseline}
.fb-head .cust{font-weight:700}
.fb-meta{color:#5d6678;font-size:.9rem;margin:.2rem 0 .5rem;overflow-wrap:anywhere}
blockquote.quote{margin:.4rem 0 .6rem;padding:.5rem .8rem;border-left:4px solid #b9c7ee;background:#f7f9fd;white-space:pre-wrap;overflow-wrap:anywhere}
.fb-state{font-size:.92rem;margin:0 0 .5rem;overflow-wrap:anywhere}
details.act{display:inline-block;vertical-align:top}
details.act>summary{list-style:none;cursor:pointer;display:inline-block;background:#fff;color:#2453c9;border:1px solid #2453c9;border-radius:6px;padding:.3rem .6rem;font-size:.9rem}
details.act>summary::-webkit-details-marker{display:none}
details.act[open]{display:block;width:100%;background:#f6f7f9;border-radius:6px;padding:.5rem;margin:.4rem 0}
details.act form{margin:.4rem 0 0}
.tag.warn{background:#fff3cd;color:#7a5b12}
ol.events{list-style:none;margin:0;padding:0}
ol.events li{background:#fff;border:1px solid #dde1e8;border-radius:8px;padding:.6rem .8rem;margin:0 0 .5rem;overflow-wrap:anywhere}
ol.events .when{color:#5d6678;font-size:.85rem}
ol.events .ref{color:#5d6678;font-size:.9rem;margin-top:.2rem}
.sortbar{display:flex;flex-wrap:wrap;gap:.35rem;align-items:center;margin:0 0 1rem}
.sortbar a{padding:.3rem .7rem;border:1px solid #b9c0cc;border-radius:99px;text-decoration:none;color:#3b4457;font-size:.9rem}
.sortbar a.on{background:#1d2330;color:#fff;border-color:#1d2330}
.tag.st-under_review{background:#eef1f6;color:#3b4457}
.tag.st-planned{background:#e3ecfd;color:#1f469f}
.tag.st-in_progress{background:#fff3cd;color:#7a5b12}
.tag.st-shipped{background:#e6f5ea;color:#1e6b34}
.tag.st-not_planned{background:#f1e8e8;color:#7b2b2b}
.metrics{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:.6rem;margin:0 0 1rem}
.metrics .card{margin:0;padding:.7rem .8rem}
.metrics .label{font-size:.82rem;color:#5d6678}
ul.plain{list-style:none;margin:0;padding:0}
ul.plain li{padding:.45rem 0;border-bottom:1px solid #eef0f4;overflow-wrap:anywhere}
ul.plain li:last-child{border-bottom:0}
.lanes{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:.6rem;align-items:start}
.lane{background:#eef1f6;border-radius:8px;padding:.6rem;min-width:0}
.lane .count{display:inline-block;min-width:1.4rem;text-align:center;font-size:.8rem;background:#fff;border-radius:99px;padding:0 .35rem;font-weight:400}
.lane h2{font-size:1rem;margin:0 0 .5rem;display:flex;justify-content:space-between;gap:.3rem}
.lane .card{padding:.6rem .7rem;margin:0 0 .5rem;overflow-wrap:anywhere}
.lane .card a.name{font-weight:700;text-decoration:none}
.lane .card dl{display:grid;grid-template-columns:auto 1fr;gap:0 .5rem;margin:.35rem 0 0;font-size:.88rem}
.lane .card dt{color:#5d6678}
.lane .card dd{margin:0;text-align:right}
td.wrap{overflow-wrap:anywhere}
pre.mail{white-space:pre-wrap;overflow-wrap:anywhere;background:#fff;border:1px solid #dde1e8;border-radius:6px;padding:.75rem;font:inherit;margin:0}
dl.meta{display:grid;grid-template-columns:auto 1fr;gap:.2rem .8rem;margin:0}
dl.meta dt{color:#5d6678;font-size:.9rem}
dl.meta dd{margin:0;overflow-wrap:anywhere}
.badge{display:inline-block;min-width:1.2rem;text-align:center;font-size:.75rem;background:#e8c84a;color:#1d2330;border-radius:99px;padding:0 .3rem;margin-left:.15rem;font-weight:700}
.sortbar a.export{margin-left:auto;border-color:#2453c9;color:#2453c9}
.fu-group h2{overflow-wrap:anywhere}
.fu-done{font-size:.92rem;margin:.2rem 0 .4rem;overflow-wrap:anywhere}
article.fu .actions{margin-top:.3rem}
@media (max-width:900px){.lanes{grid-template-columns:1fr}}
@media (max-width:640px){
  .metrics{grid-template-columns:repeat(2,minmax(0,1fr))}
  details.act{display:block}
  .filters>div{flex:1 1 100%}
  main{padding:.75rem}
  table.stack thead{display:none}
  table.stack,table.stack tbody,table.stack tr,table.stack td{display:block;width:100%}
  table.stack tr{border:1px solid #dde1e8;border-radius:8px;margin:0 0 .75rem;background:#fff;padding:.4rem .2rem}
  table.stack td{border:0;padding:.25rem .6rem;text-align:left}
  table.stack td[data-label]::before{content:attr(data-label);display:block;font-size:.75rem;color:#5d6678;font-weight:600}
  table.stack td.num{text-align:left}
}
`;

function devBar(ctx) {
  if (!ctx.dev) return '';
  const back = h(ctx.path || '/');
  const opts = ctx.allPeople.map((p) => `<option value="${h(p.id)}"${ctx.person && ctx.person.id === p.id ? ' selected' : ''}>${h(p.name)}${p.is_admin ? ' (admin)' : ''}${p.active ? '' : ' (inactive)'}</option>`).join('');
  const offsetH = Math.round(ctx.clockOffsetMs / 3_600_000);
  const offsetText = offsetH === 0 ? 'real time' : `+${Math.floor(offsetH / 24)}d ${offsetH % 24}h ahead`;
  return `<div class="devbar" data-dev-controls><div class="inner">
  <strong>Development</strong>
  <form method="post" action="/dev/sign-in-as"><input type="hidden" name="back" value="${back}">
    <label class="inline" for="dev-person">Sign in as</label>
    <select id="dev-person" name="person_id"><option value="">(signed out)</option>${opts}</select>
    <button type="submit">Switch</button></form>
  <form method="post" action="/dev/clock"><input type="hidden" name="back" value="${back}">
    <span title="${h(ctx.nowIso)}">Clock: ${h(formatDateTime(ctx.nowIso, ctx.settings.time_zone))} (${h(offsetText)})</span>
    <button name="advance" value="1h">+1 hour</button>
    <button name="advance" value="1d">+1 day</button>
    <button name="advance" value="7d">+7 days</button>
    <input type="number" name="days" min="1" max="3650" placeholder="days" aria-label="Days to move forward">
    <button name="advance" value="days">Move forward</button>
    ${ctx.clockOffsetMs ? '<button name="advance" value="reset" class="secondary">Back to real time</button>' : ''}
  </form>
  <form method="post" action="/dev/run-job" data-dev-run-job><input type="hidden" name="back" value="${back}">
    <button type="submit" title="Retry failed notifications now (the hourly job)">Run job now</button></form>
  <form method="post" action="/dev/reset" onsubmit="return confirm('Wipe everything and reload the seed data?')"><input type="hidden" name="back" value="${back}">
    <button type="submit" class="danger">Reset to seed data</button></form>
</div></div>`;
}

export function layout(ctx, { title, body, nav = '' }) {
  const p = ctx.person;
  const company = ctx.settings.company_name;
  const link = (href, label) => `<a href="${href}"${nav === href ? ' class="on" aria-current="page"' : ''}>${label}</a>`;
  const navHtml = p && p.active ? `<nav>${link('/', 'Inbox')}${link('/themes', 'Themes')}${link('/roadmap', 'Roadmap')}${link('/follow-ups', `Follow-ups${ctx.pendingFollowUps ? ` <span class="badge" data-pending-follow-ups>${ctx.pendingFollowUps}</span>` : ''}`)}${link('/activity', 'Activity')}${p.is_admin ? link('/admin/customers', 'Customers') + link('/admin/people', 'People') + link('/admin/settings', 'Settings') + link('/admin/outbox', 'Outbox') : ''}</nav>` : '';
  const who = p && p.active
    ? `<div class="who"><span title="${h(p.email)}">${h(p.name)}${p.is_admin ? ' · admin' : ''}</span><form method="post" action="/sign-out"><button type="submit">Sign out</button></form></div>`
    : '';
  const flash = ctx.flash ? `<div class="flash ${ctx.flash.type === 'err' ? 'err' : 'ok'}" role="status">${h(ctx.flash.message)}</div>` : '';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${h(title)} · ${h(company)} Feedback</title><style>${CSS}</style></head>
<body>
${devBar(ctx)}
<header class="top"><a class="brand" href="/">${h(company)} Feedback</a>${navHtml}${who}</header>
<main>${flash}${body}</main>
</body></html>`;
}

export const errorBox = (error) => (error ? `<div class="flash err" role="alert">${h(error)}</div>` : '');

// ---------- auth pages ----------

export function signInPage(ctx, { email = '', error = '', sentTo = '', devLink = '' } = {}) {
  let body;
  if (sentTo) {
    body = `<h1>Check your email</h1><div class="card"><p>We sent a sign-in link to <strong>${h(sentTo)}</strong>. It works once and expires in 15 minutes.</p>
      ${devLink ? `<p class="muted">Development: no email provider is configured, so the email was logged. <a href="${h(devLink)}" data-dev-signin-link>Open the sign-in link</a>.</p>` : ''}</div>`;
  } else {
    body = `<h1>Sign in</h1><div class="card">${errorBox(error)}
      <form method="post" action="/sign-in"><label for="email">Work email</label>
      <input type="email" id="email" name="email" value="${h(email)}" autocomplete="email" required>
      <button type="submit">Email me a sign-in link</button></form>
      <p class="muted">Only people on the ${h(ctx.settings.company_name)} team can sign in.</p></div>`;
  }
  return layout(ctx, { title: 'Sign in', body });
}

export function notOnTeamPage(ctx) {
  return layout(ctx, {
    title: 'Not on the team',
    body: `<h1>You can't use this app yet</h1><div class="card"><p data-not-on-team>${h(NOT_ON_TEAM)}</p>
      <form method="post" action="/sign-out"><button type="submit" class="secondary">Sign out</button></form></div>`,
  });
}

export function forbiddenPage(ctx, message = ADMIN_ONLY_PAGE) {
  return layout(ctx, { title: 'Admins only', body: `<h1>Admins only</h1><div class="card"><p data-forbidden>${h(message)}</p><p><a href="/">Back to the inbox</a></p></div>` });
}

export function messagePage(ctx, title, message) {
  return layout(ctx, { title, body: `<h1>${h(title)}</h1><div class="card"><p>${h(message)}</p><p><a href="/">Back to the inbox</a></p></div>` });
}

// ---------- Admin: Customers ----------

function customerForm({ action, values = {}, submit }) {
  return `<form method="post" action="${h(action)}">
    <label for="c-name">Name</label><input type="text" id="c-name" name="name" maxlength="80" value="${h(values.name)}" required>
    <label for="c-domains">Email domains</label><input type="text" id="c-domains" name="domains" value="${h(values.domains)}" placeholder="acme.example; acme.io">
    <div class="muted">Without "@". Separate several with semicolons. Each domain can belong to only one customer.</div>
    <label for="c-mrr">MRR (USD per month)</label><input type="text" id="c-mrr" name="mrr" inputmode="decimal" value="${h(values.mrr)}" placeholder="0">
    <button type="submit">${h(submit)}</button></form>`;
}

export function customersPage(ctx, { customers, totalCents, error = '', values = {} }) {
  const active = customers.filter((c) => !c.archived);
  const archived = customers.filter((c) => c.archived);
  const rows = (list) => list.map((c) => `<tr data-customer="${h(c.name)}">
      <td data-label="Customer"><a href="/admin/customers/${h(c.id)}">${h(c.name)}</a>${c.archived ? ' <span class="tag arch">Archived</span>' : ''}</td>
      <td data-label="Domains">${c.domains.length ? c.domains.map((d) => `<span class="tag">${h(d)}</span>`).join(' ') : '<span class="muted">None</span>'}</td>
      <td data-label="MRR" class="num" data-mrr>${h(formatCents(c.mrr_cents))}</td>
      <td data-label="" class="actions"><a class="btn secondary small" href="/admin/customers/${h(c.id)}">Edit</a>
        <form method="post" action="/admin/customers/${h(c.id)}/archive"><input type="hidden" name="archived" value="${c.archived ? '0' : '1'}">
        <button class="secondary small" type="submit">${c.archived ? 'Unarchive' : 'Archive'}</button></form></td></tr>`).join('');
  const table = (list) => `<table class="stack"><thead><tr><th>Customer</th><th>Domains</th><th class="num">MRR</th><th></th></tr></thead><tbody>${rows(list)}</tbody></table>`;
  return layout(ctx, {
    title: 'Customers', nav: '/admin/customers',
    body: `<h1>Customers</h1>
      <div class="card"><div class="muted">Company total MRR (${active.length} active customer${active.length === 1 ? '' : 's'})</div>
        <div class="stat" data-total-mrr>${h(formatCents(totalCents))}</div></div>
      ${active.length ? table(active) : '<div class="card">No customers yet.</div>'}
      ${archived.length ? `<h2>Archived</h2><p class="muted">Archived customers don't count toward the total and can't vote or receive new feedback.</p>${table(archived)}` : ''}
      <div class="row" style="margin-top:1rem">
        <div class="card"><h2 style="margin-top:0" id="add">Add a customer</h2>${errorBox(error)}${customerForm({ action: '/admin/customers', values, submit: 'Add customer' })}</div>
        <div class="card"><h2 style="margin-top:0">Import from CSV</h2><p>Columns <code>name</code>, <code>domains</code> (separated by semicolons) and <code>mrr</code> (in dollars). You'll see a preview of every row before anything is imported.</p>
          <a class="btn" href="/admin/customers/import">Import customers</a></div>
      </div>`,
  });
}

export function customerEditPage(ctx, { customer, error = '', values }) {
  const v = values ?? { name: customer.name, domains: customer.domains.join('; '), mrr: centsToDollarInput(customer.mrr_cents) };
  return layout(ctx, {
    title: `Edit ${customer.name}`, nav: '/admin/customers',
    body: `<p><a href="/admin/customers">← Customers</a></p><h1>${h(customer.name)}${customer.archived ? ' <span class="tag arch">Archived</span>' : ''}</h1>
      <div class="card">${errorBox(error)}${customerForm({ action: `/admin/customers/${customer.id}`, values: v, submit: 'Save changes' })}
      <p class="muted">Changing MRR changes every theme's MRR at once, because theme MRR is always computed from current values.</p></div>
      <div class="card"><form method="post" action="/admin/customers/${h(customer.id)}/archive"><input type="hidden" name="archived" value="${customer.archived ? '0' : '1'}">
        <p>${customer.archived ? 'Unarchive to let this customer vote and receive new feedback again.' : 'Archiving keeps its existing feedback as evidence, but it can no longer vote, receive new captures or be added to a new follow-up list.'}</p>
        <button type="submit" class="secondary">${customer.archived ? 'Unarchive' : 'Archive'} ${h(customer.name)}</button></form></div>`,
  });
}

export function importPage(ctx, { csv = '', error = '', preview = null }) {
  let previewHtml = '';
  if (preview) {
    const rows = preview.rows.map((r) => `<tr data-import-row="${r.line}" data-status="${r.status}">
        <td data-label="Line" class="num">${r.line}</td>
        <td data-label="Name">${h(r.name) || '<span class="muted">(blank)</span>'}</td>
        <td data-label="Domains">${r.domains.map((d) => `<span class="tag">${h(d)}</span>`).join(' ') || '<span class="muted">None</span>'}</td>
        <td data-label="MRR" class="num">${r.mrr_cents == null ? '' : h(formatCents(r.mrr_cents))}</td>
        <td data-label="Status">${r.status === 'ready' ? '<span class="tag ok">Ready</span>' : `<span class="tag err">Not imported</span><div>${r.errors.map((e) => h(e)).join('<br>')}</div>`}</td></tr>`).join('');
    previewHtml = `<h2>Preview</h2>
      <p>${preview.readyCount} row${preview.readyCount === 1 ? '' : 's'} ready${preview.errorCount ? `, ${preview.errorCount} with problems (these will be skipped)` : ''}.</p>
      <table class="stack"><thead><tr><th class="num">Line</th><th>Name</th><th>Domains</th><th class="num">MRR</th><th>Status</th></tr></thead><tbody>${rows}</tbody></table>
      ${preview.readyCount ? `<form method="post" action="/admin/customers/import"><textarea name="csv" hidden>${h(csv)}</textarea>
        <button type="submit">Import ${preview.readyCount} customer${preview.readyCount === 1 ? '' : 's'}</button>
        <a class="btn secondary" href="/admin/customers">Cancel</a></form>` : ''}`;
  }
  return layout(ctx, {
    title: 'Import customers', nav: '/admin/customers',
    body: `<p><a href="/admin/customers">← Customers</a></p><h1>Import customers</h1>
      <div class="card">${errorBox(error)}
      <form method="post" action="/admin/customers/import/preview">
        <label for="csv-file">CSV file</label><input type="file" id="csv-file" accept=".csv,text/csv">
        <label for="csv">or paste the CSV</label>
        <textarea id="csv" name="csv" placeholder="name,domains,mrr&#10;Kestrel,kestrel.example,1200&#10;Bluebird,bluebird.example;bluebird.io,75" required>${h(csv)}</textarea>
        <div class="muted">First line: <code>name,domains,mrr</code>. Domains are separated by semicolons; MRR is in dollars per month.</div>
        <button type="submit">Preview</button></form></div>
      ${previewHtml}
      <script>document.getElementById('csv-file').addEventListener('change',function(e){var f=e.target.files[0];if(!f)return;f.text().then(function(t){document.getElementById('csv').value=t;});});</script>`,
  });
}

// ---------- Admin: People ----------

function personForm({ action, values = {}, submit, showActive = false }) {
  return `<form method="post" action="${h(action)}">
    <label for="p-name">Name</label><input type="text" id="p-name" name="name" maxlength="100" value="${h(values.name)}" required>
    <label for="p-email">Email</label><input type="email" id="p-email" name="email" value="${h(values.email)}" required>
    <input type="hidden" name="is_admin" value="0"><label class="inline"><input type="checkbox" name="is_admin" value="1"${values.is_admin ? ' checked' : ''}> Admin</label>
    ${showActive ? `<input type="hidden" name="active" value="0"><label class="inline"><input type="checkbox" name="active" value="1"${values.active ? ' checked' : ''}> Active (can sign in)</label>` : ''}
    <div><button type="submit">${h(submit)}</button></div></form>`;
}

export function peoplePage(ctx, { people, error = '', values = {} }) {
  const rows = people.map((p) => `<tr data-person="${h(p.name)}">
      <td data-label="Name"><a href="/admin/people/${h(p.id)}">${h(p.name)}</a></td>
      <td data-label="Email">${h(p.email)}</td>
      <td data-label="Role">${p.is_admin ? '<span class="tag ok">Admin</span>' : '<span class="tag">Member</span>'}</td>
      <td data-label="Status">${p.active ? 'Active' : '<span class="tag arch">Inactive</span>'}</td>
      <td data-label=""><a class="btn secondary small" href="/admin/people/${h(p.id)}">Edit</a></td></tr>`).join('');
  return layout(ctx, {
    title: 'People', nav: '/admin/people',
    body: `<h1>People</h1><p class="muted">Only active people can sign in. Everyone can see everything; admins also manage people, customers and settings.</p>
      <table class="stack"><thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th></th></tr></thead><tbody>${rows}</tbody></table>
      <div class="card" style="margin-top:1rem"><h2 style="margin-top:0">Add a person</h2>${errorBox(error)}${personForm({ action: '/admin/people', values, submit: 'Add person' })}</div>`,
  });
}

export function personEditPage(ctx, { person, error = '', values }) {
  const v = values ?? person;
  return layout(ctx, {
    title: `Edit ${person.name}`, nav: '/admin/people',
    body: `<p><a href="/admin/people">← People</a></p><h1>${h(person.name)}</h1>
      <div class="card">${errorBox(error)}${personForm({ action: `/admin/people/${person.id}`, values: v, submit: 'Save changes', showActive: true })}
      <p class="muted">People are never deleted, so their history stays readable. Clear "Active" to stop someone signing in.</p></div>`,
  });
}

// ---------- Admin: Settings ----------

export function settingsPage(ctx, { values, error = '', timeZones }) {
  const sample = { contact_first_name: 'Ella', theme_name: 'CSV export', company_name: values.company_name };
  const tzOptions = timeZones.map((tz) => `<option${tz === values.time_zone ? ' selected' : ''}>${h(tz)}</option>`).join('');
  return layout(ctx, {
    title: 'Settings', nav: '/admin/settings',
    body: `<h1>Settings</h1><div class="card">${errorBox(error)}
      <form method="post" action="/admin/settings">
        <label for="s-company">Company name</label><input type="text" id="s-company" name="company_name" maxlength="60" value="${h(values.company_name)}" required>
        <label for="s-tz">Team time zone</label><select id="s-tz" name="time_zone">${tzOptions}</select>
        <div class="muted">All dates in the app are shown in this time zone.</div>
        <label for="s-template">Follow-up email template</label>
        <textarea id="s-template" name="follow_up_template" maxlength="2000" rows="6" required>${h(values.follow_up_template)}</textarea>
        <div class="muted">Up to 2,000 characters. Placeholders: <code>{contact_first_name}</code>, <code>{theme_name}</code>, <code>{company_name}</code>. <span id="s-count">${values.follow_up_template.length}</span>/2,000</div>
        <label>Preview <span class="muted">(Ella Brooks at Ridgeway, for CSV export)</span></label>
        <pre class="preview" id="s-preview" data-template-preview>${h(renderTemplate(values.follow_up_template, sample))}</pre>
        <button type="submit">Save settings</button></form></div>
      <script>(function(){var t=document.getElementById('s-template'),c=document.getElementById('s-company'),p=document.getElementById('s-preview'),n=document.getElementById('s-count');
      function up(){var v={contact_first_name:'Ella',theme_name:'CSV export',company_name:c.value};p.textContent=t.value.replace(/\\{(contact_first_name|theme_name|company_name)\\}/g,function(_,k){return v[k];});n.textContent=t.value.length;}
      t.addEventListener('input',up);c.addEventListener('input',up);})();</script>`,
  });
}

// ---------- Admin: Outbox (section 9, screen 8) ----------

const NOTIFICATION_STATUS = { pending: 'Pending', sent: 'Sent', logged: 'Logged', failed: 'Failed' };
const statusTag = (n) => `<span class="tag${n.status === 'failed' ? ' err' : n.status === 'sent' ? ' ok' : ''}" data-status>${h(NOTIFICATION_STATUS[n.status] ?? n.status)}</span>`;
const recipient = (n) => `<span data-to>${h(n.to_email)}</span>${n.person_name ? ` <span class="muted">(${h(n.person_name)})</span>` : ''}`;

export function outboxPage(ctx, { notifications }) {
  const tz = ctx.settings.time_zone;
  const rows = notifications.map((n) => `<tr data-notification="${h(n.id)}">
      <td data-label="Time"><time datetime="${h(n.created_at)}" data-time>${h(formatDateTime(n.created_at, tz))}</time></td>
      <td data-label="Recipient" class="wrap">${recipient(n)}</td>
      <td data-label="Subject" class="wrap"><a href="/admin/outbox/${h(n.id)}" data-subject>${h(n.subject)}</a></td>
      <td data-label="Status">${statusTag(n)}</td></tr>`).join('');
  return layout(ctx, {
    title: 'Outbox', nav: '/admin/outbox',
    body: `<h1>Outbox</h1>
      <p class="muted">Every email the app has written, newest first. Open one to read its body. "Logged" means no email provider is configured, so the email was recorded here instead of being sent.</p>
      <p class="muted">${notifications.length} notification${notifications.length === 1 ? '' : 's'}.</p>
      ${rows ? `<table class="stack"><thead><tr><th>Time</th><th>Recipient</th><th>Subject</th><th>Status</th></tr></thead><tbody>${rows}</tbody></table>`
    : '<div class="card muted" data-empty>No notifications yet.</div>'}`,
  });
}

export function notificationPage(ctx, { n }) {
  const tz = ctx.settings.time_zone;
  return layout(ctx, {
    title: n.subject, nav: '/admin/outbox',
    body: `<p><a href="/admin/outbox">← Outbox</a></p><h1 data-subject>${h(n.subject)}</h1>
      <div class="card"><dl class="meta">
        <dt>To</dt><dd>${recipient(n)}</dd>
        <dt>Status</dt><dd>${statusTag(n)}${n.error ? ` <span data-error>${h(n.error)}</span>` : ''}</dd>
        ${n.retries ? `<dt>Retries</dt><dd data-retries>${h(n.retries)} of 5 by the hourly job</dd>` : ''}
        <dt>Written</dt><dd><time datetime="${h(n.created_at)}" data-time>${h(formatDateTime(n.created_at, tz))}</time></dd>
        ${n.sent_at ? `<dt>Sent</dt><dd><time datetime="${h(n.sent_at)}">${h(formatDateTime(n.sent_at, tz))}</time></dd>` : ''}
        ${n.theme_id ? `<dt>Theme</dt><dd><a href="/themes/${h(n.theme_id)}">${h(n.theme_name ?? n.theme_id)}</a></dd>` : ''}
      </dl></div>
      <h2>Body</h2><pre class="mail" data-body>${h(n.body)}</pre>`,
  });
}

// ---------- Inbox (section 9, screen 1) ----------

const TAB_ORDER = [['inbox', 'Inbox'], ['needs_customer', 'Needs customer'], ['linked', 'Linked'], ['dismissed', 'Dismissed']];

function inboxQuery(filters, overrides = {}) {
  const f = { ...filters, ...overrides };
  const params = new URLSearchParams();
  if (f.tab && f.tab !== 'inbox') params.set('tab', f.tab);
  if (f.source) params.set('source', f.source);
  if (f.customer_id) params.set('customer', f.customer_id);
  if (f.q) params.set('q', f.q);
  const s = params.toString();
  return s ? `/?${s}` : '/';
}

export function linkForm(f, themes, back) {
  const options = themes.filter((t) => t.id !== f.theme_id)
    .map((t) => `<option value="${h(t.id)}">${h(t.name)}</option>`).join('');
  return `<details class="act" data-action="link"><summary>${f.state === 'linked' ? 'Move to another theme' : 'Link to theme'}</summary>
    <form method="post" action="/feedback/${h(f.id)}/link">
      <input type="hidden" name="back" value="${h(back)}"><input type="hidden" name="expected_theme_id" value="${h(f.theme_id ?? '')}">
      <label for="lt-${h(f.id)}">Existing theme</label>
      <select id="lt-${h(f.id)}" name="theme_id"><option value="">Choose a theme…</option>${options}</select>
      <label for="ln-${h(f.id)}">or type a new theme name</label>
      <input type="text" id="ln-${h(f.id)}" name="new_theme_name" maxlength="80" placeholder="e.g. Client progress link">
      <button type="submit">Link</button></form></details>`;
}

function assignForm(f, customers, back) {
  const options = customers.map((c) => `<option value="${h(c.id)}">${h(c.name)}</option>`).join('');
  return `<details class="act" data-action="assign"><summary>Assign customer</summary>
    <form method="post" action="/feedback/${h(f.id)}/assign"><input type="hidden" name="back" value="${h(back)}">
      <label for="ac-${h(f.id)}">Customer</label>
      <select id="ac-${h(f.id)}" name="customer_id" required><option value="">Choose a customer…</option>${options}</select>
      <button type="submit">Assign</button></form></details>`;
}

function dismissForm(f, back) {
  return `<details class="act" data-action="dismiss"><summary>Dismiss</summary>
    <form method="post" action="/feedback/${h(f.id)}/dismiss"><input type="hidden" name="back" value="${h(back)}">
      <label for="dr-${h(f.id)}">Reason for dismissing</label>
      <textarea id="dr-${h(f.id)}" name="reason" rows="2" minlength="5" maxlength="300" required style="min-height:3.5rem"></textarea>
      <button type="submit" class="danger">Dismiss</button></form></details>`;
}

// Delete (Admin, R14). Only rendered for admins; the server refuses everyone else.
export function deleteForm(f, back) {
  return `<form method="post" action="/feedback/${h(f.id)}/delete" data-action="delete"
      onsubmit="return confirm('Delete this feedback for good? The quote and the sender are removed everywhere. This cannot be undone.')">
    <input type="hidden" name="back" value="${h(back)}"><button type="submit" class="danger small">Delete</button></form>`;
}

function simpleAction(f, action, label, back, extra = '') {
  return `<form method="post" action="/feedback/${h(f.id)}/${action}" data-action="${action}"><input type="hidden" name="back" value="${h(back)}">${extra}
    <button type="submit" class="secondary small">${h(label)}</button></form>`;
}

function feedbackCard(ctx, f, { themes, customers, back }) {
  const tz = ctx.settings.time_zone;
  const sender = [f.from_name, f.from_email ? `<${f.from_email}>` : ''].filter(Boolean).join(' ');
  const customer = f.customer_id
    ? `<span class="cust" data-customer>${h(f.customer_name)}</span>${f.customer_archived ? ' <span class="tag arch">Archived</span>' : ''}
       <span data-mrr>${h(formatCents(f.customer_mrr_cents))}</span><span class="muted">MRR</span>`
    : '<span class="tag warn" data-customer>Needs customer</span>';
  let state = '';
  if (f.state === 'linked') state = `<div class="fb-state">Theme: <strong data-theme>${h(f.theme_name)}</strong></div>`;
  if (f.state === 'dismissed') state = `<div class="fb-state">Dismissed: <span data-dismiss-reason>${h(f.dismiss_reason)}</span></div>`;
  const actions = [];
  if (f.state === 'dismissed') {
    actions.push(simpleAction(f, 'restore', 'Restore', back));
  } else {
    actions.push(linkForm(f, themes, back));
    if (f.state === 'inbox' && !f.customer_id) actions.push(assignForm(f, customers, back));
    if (f.state === 'linked') actions.push(simpleAction(f, 'unlink', 'Unlink', back, `<input type="hidden" name="expected_theme_id" value="${h(f.theme_id)}">`));
    actions.push(dismissForm(f, back));
  }
  if (ctx.person && ctx.person.is_admin) actions.push(deleteForm(f, back));
  return `<article class="card fb" data-feedback="${h(f.id)}" data-state="${h(f.state)}">
    <div class="fb-head">${customer}<span class="tag" data-source>${h(SOURCE_LABELS[f.source] ?? f.source)}</span></div>
    <div class="fb-meta">${sender ? `From <span data-sender>${h(sender)}</span> · ` : ''}Received <time datetime="${h(f.received_at)}" data-received>${h(formatDate(f.received_at, tz))}</time>
      · ${f.captured_by ? `Captured by ${h(f.captured_by_name)}` : 'Inbound'}</div>
    <blockquote class="quote" data-quote>${h(f.quote)}</blockquote>
    ${state}
    <div class="actions">${actions.join('')}</div>
  </article>`;
}

export function inboxPage(ctx, { list, filters, allCustomers, activeCustomers, themes }) {
  const back = ctx.path || '/';
  const tabs = TAB_ORDER.map(([key, label]) => `<a href="${h(inboxQuery(filters, { tab: key }))}"${list.tab === key ? ' class="on" aria-current="page"' : ''} data-tab="${key}">
      ${h(label)}<span class="count" data-count="${key}">${list.counts[key]}</span></a>`).join('');
  const sourceOpts = SOURCES.map((s) => `<option value="${s}"${filters.source === s ? ' selected' : ''}>${h(SOURCE_LABELS[s])}</option>`).join('');
  const customerOpts = allCustomers.map((c) => `<option value="${h(c.id)}"${filters.customer_id === c.id ? ' selected' : ''}>${h(c.name)}${c.archived ? ' (archived)' : ''}</option>`).join('');
  const filtered = filters.source || filters.customer_id || filters.q;
  const empty = {
    inbox: 'Nothing waiting in the inbox.',
    needs_customer: 'Every piece of feedback has a customer.',
    linked: 'No feedback is linked to a theme yet.',
    dismissed: 'Nothing has been dismissed.',
  }[list.tab];
  const cards = list.items.length
    ? list.items.map((f) => feedbackCard(ctx, f, { themes, customers: activeCustomers, back })).join('')
    : `<div class="card muted" data-empty>${filtered ? 'No feedback matches these filters.' : h(empty)}</div>`;
  return layout(ctx, {
    title: 'Inbox', nav: '/',
    body: `<div class="head-row"><h1>Inbox</h1><div class="actions"><a class="btn secondary" href="/export/feedback.csv" data-export="feedback" download>Export CSV</a>
        <a class="btn" href="/feedback/new" data-capture>Capture feedback</a></div></div>
      <nav class="tabs" aria-label="Feedback states">${tabs}</nav>
      <form class="filters" method="get" action="/" role="search">
        ${list.tab !== 'inbox' ? `<input type="hidden" name="tab" value="${h(list.tab)}">` : ''}
        <div><label for="f-source">Source</label><select id="f-source" name="source"><option value="">All sources</option>${sourceOpts}</select></div>
        <div><label for="f-customer">Customer</label><select id="f-customer" name="customer"><option value="">All customers</option>${customerOpts}</select></div>
        <div><label for="f-q">Search</label><input type="text" id="f-q" name="q" value="${h(filters.q)}" placeholder="Quote, sender or customer"></div>
        <div style="flex:0 0 auto"><button type="submit">Filter</button>${filtered ? ` <a class="btn secondary" href="${h(inboxQuery({ tab: list.tab }))}">Clear</a>` : ''}</div>
      </form>
      <div data-list="${h(list.tab)}">${cards}</div>`,
  });
}

// ---------- Capture form ----------

export function capturePage(ctx, { customers, values = {}, error = '', today }) {
  const customerOpts = customers.map((c) => `<option value="${h(c.id)}"${values.customer_id === c.id ? ' selected' : ''}>${h(c.name)}</option>`).join('');
  const sourceOpts = SOURCES.map((s) => `<option value="${s}"${values.source === s ? ' selected' : ''}>${h(SOURCE_LABELS[s])}</option>`).join('');
  return layout(ctx, {
    title: 'Capture feedback', nav: '/',
    body: `<p><a href="/">← Inbox</a></p><h1>Capture feedback</h1>
      <div class="card">${errorBox(error)}
      <form method="post" action="/feedback">
        <label for="cf-customer">Customer</label>
        <select id="cf-customer" name="customer_id" required><option value="">Choose a customer…</option>${customerOpts}</select>
        <label for="cf-source">Source</label>
        <select id="cf-source" name="source" required><option value="">Choose a source…</option>${sourceOpts}</select>
        <div class="row">
          <div><label for="cf-name">Sender name <span class="muted">(optional)</span></label><input type="text" id="cf-name" name="from_name" maxlength="100" value="${h(values.from_name)}"></div>
          <div><label for="cf-email">Sender email <span class="muted">(optional)</span></label><input type="email" id="cf-email" name="from_email" value="${h(values.from_email)}"></div>
        </div>
        <label for="cf-quote">Quote</label>
        <textarea id="cf-quote" name="quote" required>${h(values.quote)}</textarea>
        <div class="muted">The customer's own words, 10 to 3,000 characters. Quotes can't be edited later.</div>
        <label for="cf-received">Received date</label>
        <input type="date" id="cf-received" name="received_at" max="${h(today)}" value="${h(values.received_at ?? today)}" style="width:auto">
        <div class="muted">In ${h(ctx.settings.time_zone)}. Can't be in the future.</div>
        <button type="submit">Capture</button> <a class="btn secondary" href="/">Cancel</a>
      </form></div>`,
  });
}

// ---------- Activity (section 9, screen 9) ----------

const EVENT_LABELS = {
  captured: 'Captured', inbound_received: 'Inbound received', customer_assigned: 'Customer assigned', linked: 'Linked',
  unlinked: 'Unlinked', dismissed: 'Dismissed', restored: 'Restored', theme_created: 'Theme created', vote_added: 'Vote added',
  vote_removed: 'Vote removed', promoted: 'Promoted', status_changed: 'Status changed', owner_changed: 'Owner changed',
  follow_up_emailed: 'Follow-up emailed', follow_up_contacted: 'Follow-up contacted', feedback_deleted: 'Feedback deleted',
  customer_changed: 'Customer changed',
};

export function describeEvent(e, L) {
  const d = e.data || {};
  const cust = (id) => (id ? L.customers.get(id) ?? 'a customer' : null);
  const theme = (id) => (id ? L.themes.get(id) ?? 'a theme' : null);
  const person = (id) => (id ? L.people.get(id) ?? 'someone' : null);
  const status = (s) => STATUS_LABELS[s] ?? s;
  const t = e.theme_name;
  switch (e.type) {
    case 'captured': return `captured ${SOURCE_LABELS[d.source] ?? ''} feedback from ${cust(d.customer_id) ?? 'a customer'}`;
    case 'inbound_received': return `${SOURCE_LABELS[d.source] ?? 'Inbound'} arrived through the inbound endpoint${d.customer_id ? ` for ${cust(d.customer_id)}` : ' and needs a customer'}`;
    case 'customer_assigned': return `assigned feedback to ${cust(d.customer_id)}`;
    case 'linked': return `linked feedback to ${t}${d.from_theme_id ? ` (moved from ${theme(d.from_theme_id)})` : ''}${d.new_theme ? ', a new theme' : ''}`;
    case 'unlinked': return `unlinked feedback from ${t}`;
    case 'dismissed': return `dismissed feedback${d.from_theme_id ? ` (was linked to ${theme(d.from_theme_id)})` : ''}: “${d.reason ?? ''}”`;
    case 'restored': return 'restored feedback to the inbox';
    case 'theme_created': return `created the theme ${d.name ?? t}`;
    case 'vote_added': return `recorded a vote from ${cust(d.customer_id)} for ${t}`;
    case 'vote_removed': return `removed ${cust(d.customer_id)}'s vote for ${t}`;
    case 'promoted': return `promoted ${t} to the roadmap${d.owner_id ? ` with ${person(d.owner_id)} as owner` : ''}`;
    case 'status_changed': return `moved ${t} from ${status(d.from)} to ${status(d.to)}${d.note ? `: “${d.note}”` : ''}`;
    case 'owner_changed': return `made ${person(d.owner_id ?? d.to)} the owner of ${t}`;
    case 'follow_up_emailed': return `emailed ${cust(d.customer_id)} that ${t} shipped${d.emails ? ` (${d.emails} email${d.emails === 1 ? '' : 's'})` : ''}`;
    case 'follow_up_contacted': return `marked ${cust(d.customer_id)} contacted about ${t}${d.note ? `: “${d.note}”` : ''}`;
    case 'feedback_deleted': return `deleted a piece of feedback${d.customer_id ? ` from ${cust(d.customer_id)}` : ''}${d.theme_id ? ` (was linked to ${theme(d.theme_id)})` : ''}`;
    case 'customer_changed': return `${d.action ?? 'changed'} the customer ${d.name ?? cust(d.customer_id)}`;
    default: return EVENT_LABELS[e.type] ?? e.type;
  }
}

export function activityPage(ctx, { activity, themes, themeId, lookups }) {
  const tz = ctx.settings.time_zone;
  const themeOpts = themes.map((t) => `<option value="${h(t.id)}"${themeId === t.id ? ' selected' : ''}>${h(t.name)}</option>`).join('');
  const items = activity.events.map((e) => {
    const who = e.actor_id ? e.actor_name : (e.type === 'inbound_received' ? 'Inbound' : 'System');
    const ref = e.feedback_id && e.feedback_quote != null
      ? `<div class="ref">${e.feedback_customer_name ? `${h(e.feedback_customer_name)}: ` : ''}“${h(e.feedback_quote.length > 90 ? `${e.feedback_quote.slice(0, 90)}…` : e.feedback_quote)}”</div>`
      : '';
    return `<li data-event="${h(e.type)}"><div class="when"><time datetime="${h(e.created_at)}">${h(formatDateTime(e.created_at, tz))}</time>
      · <span class="tag">${h(EVENT_LABELS[e.type] ?? e.type)}</span></div>
      <div><strong>${h(who)}</strong> ${h(describeEvent(e, lookups))}</div>${ref}</li>`;
  }).join('');
  const q = (page) => `/activity?${new URLSearchParams({ ...(themeId ? { theme: themeId } : {}), page: String(page) })}`;
  return layout(ctx, {
    title: 'Activity', nav: '/activity',
    body: `<h1>Activity</h1>
      <form class="filters" method="get" action="/activity">
        <div><label for="a-theme">Theme</label><select id="a-theme" name="theme"><option value="">All activity</option>${themeOpts}</select></div>
        <div style="flex:0 0 auto"><button type="submit">Filter</button>${themeId ? ' <a class="btn secondary" href="/activity">Clear</a>' : ''}</div>
      </form>
      <p class="muted">${activity.total} event${activity.total === 1 ? '' : 's'}, newest first.</p>
      ${items ? `<ol class="events">${items}</ol>` : '<div class="card muted" data-empty>No activity yet.</div>'}
      <div class="actions">${activity.page > 1 ? `<a class="btn secondary" href="${h(q(activity.page - 1))}">Newer</a>` : ''}
        ${activity.hasMore ? `<a class="btn secondary" href="${h(q(activity.page + 1))}">Older</a>` : ''}</div>`,
  });
}
