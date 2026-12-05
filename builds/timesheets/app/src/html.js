'use strict';
// Tiny HTML templating: every interpolated value is escaped unless wrapped in raw().
// R8: names and notes are always rendered as text, never as HTML.
const { fmtInstant, dateInZone, timeInZone } = require('./time');

class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
const raw = (s) => new Raw(String(s));

function esc(v) {
  return String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function render(v) {
  if (v == null || v === false) return '';
  if (v instanceof Raw) return v.s;
  if (Array.isArray(v)) return v.map(render).join('');
  return esc(v);
}

function html(strings, ...vals) {
  let out = strings[0];
  vals.forEach((v, i) => { out += render(v) + strings[i + 1]; });
  return new Raw(out);
}

const NOTICES = {
  person_added: 'Person added.',
  person_saved: 'Person saved.',
  approvals_reassigned: 'Submitted timesheets reassigned.',
  client_added: 'Client added.',
  client_saved: 'Client saved.',
  project_added: 'Project added.',
  project_saved: 'Project saved.',
  assigned: 'Person assigned.',
  unassigned: 'Assignment removed. Existing hours are kept.',
  settings_saved: 'Settings saved.',
  reset: 'Seed data loaded. The clock is set to 09:00 on Tuesday of the current week.',
  clock: 'Clock moved.',
  signed_in: 'Signed in.',
  entry_added: 'Time added.',
  entry_saved: 'Entry saved.',
  entry_deleted: 'Entry deleted.',
  submitted: 'Timesheet submitted.',
  withdrawn: 'Timesheet withdrawn. It is a draft again.',
  approved: 'Timesheet approved. It is locked and its rates are fixed.',
  rejected: 'Timesheet rejected. It is a draft again and the person has been emailed your comment.',
  approval_withdrawn: 'Approval withdrawn. The week is a draft again; the person and the approver have been emailed.',
};

const CSS = `
*{box-sizing:border-box}
:root{--ink:#1d2433;--muted:#5b6475;--line:#d9dee7;--bg:#f6f7f9;--card:#fff;--accent:#1f5fbf;--accent-ink:#fff;--bad:#a5281b;--bad-bg:#fdeceb;--ok:#1d6b3a;--ok-bg:#e8f5ec;--dev:#7a4d00;--dev-bg:#fff7e6}
html{-webkit-text-size-adjust:100%}
body{margin:0;font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:var(--ink);background:var(--bg)}
a{color:var(--accent)}
header.top{background:var(--card);border-bottom:1px solid var(--line)}
.top .bar{max-width:1040px;margin:0 auto;padding:.6rem 1rem;display:flex;flex-wrap:wrap;gap:.5rem 1rem;align-items:center;justify-content:space-between}
.brand{font-weight:700;text-decoration:none;color:var(--ink)}
nav.main{display:flex;flex-wrap:wrap;gap:.25rem}
nav.main a{padding:.35rem .6rem;border-radius:6px;text-decoration:none;color:var(--ink)}
nav.main a[aria-current=page]{background:#e7eefb;color:var(--accent);font-weight:600}
.who{display:flex;gap:.5rem;align-items:center;color:var(--muted);font-size:.95rem}
main{max-width:1040px;margin:0 auto;padding:1rem}
h1{font-size:1.5rem;margin:.5rem 0 1rem}
h2{font-size:1.15rem;margin:1.5rem 0 .5rem}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:1rem;margin:0 0 1rem}
.msg{padding:.75rem 1rem;border-radius:8px;margin:0 0 1rem;font-weight:500}
.msg.error{background:var(--bad-bg);color:var(--bad);border:1px solid #f3b9b3}
.msg.ok{background:var(--ok-bg);color:var(--ok);border:1px solid #b6dfc3}
.muted{color:var(--muted)}
.badge{display:inline-block;font-size:.75rem;padding:.05rem .45rem;border-radius:999px;background:#eef0f4;color:var(--muted);vertical-align:middle}
.badge.admin{background:#e7eefb;color:var(--accent)}
.badge.off{background:var(--bad-bg);color:var(--bad)}
table{width:100%;border-collapse:collapse;background:var(--card)}
th,td{text-align:left;padding:.5rem .6rem;border-bottom:1px solid var(--line);vertical-align:top}
th{font-size:.85rem;color:var(--muted);font-weight:600}
td.num,th.num{text-align:right;white-space:nowrap}
form{margin:0}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:.75rem 1rem;align-items:end}
label{display:block;font-size:.9rem;font-weight:600}
label .hint{font-weight:400;color:var(--muted)}
input[type=text],input[type=email],input[type=number],input[type=time],input[type=datetime-local],select{display:block;width:100%;margin-top:.25rem;padding:.55rem .6rem;font:inherit;border:1px solid #b9c1ce;border-radius:8px;background:#fff;min-height:44px}
label.check{display:flex;gap:.5rem;align-items:center;font-weight:500;min-height:44px}
label.check input{width:20px;height:20px}
button,.button{display:inline-block;font:inherit;font-weight:600;padding:.55rem 1rem;min-height:44px;border-radius:8px;border:1px solid var(--accent);background:var(--accent);color:var(--accent-ink);cursor:pointer;text-decoration:none}
button.secondary,.button.secondary{background:#fff;color:var(--accent)}
button.danger{background:var(--bad);border-color:var(--bad)}
button.link{background:none;border:none;color:var(--accent);padding:0;min-height:0;font-weight:500;text-decoration:underline}
.actions{display:flex;flex-wrap:wrap;gap:.5rem;align-items:center;margin-top:.75rem}
.chips{display:flex;flex-wrap:wrap;gap:.35rem}
.chip{display:inline-flex;gap:.4rem;align-items:center;background:#eef0f4;border-radius:999px;padding:.15rem .3rem .15rem .65rem;font-size:.9rem}
.chip button{min-height:28px;padding:0 .5rem;font-size:.8rem;border-radius:999px;background:#fff;color:var(--bad);border:1px solid #e3b3ad}
.client h2{display:flex;gap:.5rem;align-items:center;flex-wrap:wrap}
section.dev{max-width:1040px;margin:2rem auto 1rem;padding:1rem;border:2px dashed #e0b360;background:var(--dev-bg);border-radius:10px;color:var(--dev)}
section.dev h2{margin-top:0;color:var(--dev)}
section.dev .row{display:flex;flex-wrap:wrap;gap:.5rem;align-items:end;margin:.5rem 0}
section.dev .row > *{flex:0 1 auto}
section.dev label{color:var(--dev)}
section.dev input,section.dev select{min-width:9rem}
section.dev button{background:#fff;color:var(--dev);border-color:#e0b360}
section.dev button.danger{background:var(--bad);color:#fff;border-color:var(--bad)}
.signin-list{list-style:none;padding:0;margin:0;display:grid;gap:.5rem;grid-template-columns:repeat(auto-fill,minmax(220px,1fr))}
.signin-list button{width:100%;text-align:left;background:#fff;color:var(--ink);border-color:var(--line)}
.table-wrap{overflow-x:auto}
.week-head{display:flex;flex-wrap:wrap;gap:.5rem 1rem;align-items:center;justify-content:space-between}
.week-head h1{margin:.5rem 0}
.week-head .range{display:block;font-size:1rem;font-weight:500;color:var(--muted)}
.week-nav{display:flex;flex-wrap:wrap;gap:.4rem}
.banner{display:flex;flex-wrap:wrap;gap:.25rem .75rem;align-items:baseline;padding:.75rem 1rem;border-radius:8px;margin:.75rem 0 1rem;border:1px solid var(--line);background:#fff}
.banner strong{font-size:1.1rem}
.banner span{color:var(--muted)}
.banner.draft{border-left:6px solid #8a94a6}
.banner.submitted{border-left:6px solid #c98a00;background:#fffaf0}
.banner.approved{border-left:6px solid var(--ok);background:var(--ok-bg)}
.week-summary{display:flex;gap:.5rem;align-items:baseline;margin:0 0 .5rem}
.week-summary strong{font-size:1.25rem}
.week-grid table th[scope=row]{font-weight:600;color:var(--ink);font-size:.95rem}
.week-grid td a,.week-grid th a{display:block;color:inherit;text-decoration:none}
.week-grid th.sel{background:#e7eefb}
.week-grid th.today a{text-decoration:underline}
.week-grid tfoot td,.week-grid tfoot th{border-top:2px solid var(--line);font-weight:600}
.day-tabs{display:none}
.day h2{margin-top:0}
.day h3{margin:0 0 .5rem;font-size:1rem}
.add-time{border-bottom:1px solid var(--line);padding-bottom:1rem;margin-bottom:1rem}
.hours-field{display:flex;gap:.3rem;align-items:center;margin-top:.25rem}
.hours-field input{margin-top:0!important;text-align:center;font-variant-numeric:tabular-nums}
.hours-field .step{min-width:44px;padding:.3rem .5rem;background:#fff;color:var(--accent)}
ul.entries{list-style:none;padding:0;margin:0}
li.entry{border-top:1px solid var(--line);padding:.75rem 0}
li.entry:first-child{border-top:none}
li.entry .note{color:var(--muted);white-space:pre-wrap}
form.delete{margin-top:.4rem}
.danger-link{color:var(--bad)!important}
.submit-box p{margin-top:0}
.filters{margin:0 0 1rem;max-width:16rem}
.badge.status-logged{background:#eef0f4}
.badge.status-sent{background:var(--ok-bg);color:var(--ok)}
.badge.status-failed{background:var(--bad-bg);color:var(--bad)}
.badge.status-pending{background:#fff7e6;color:var(--dev)}
dl.meta{display:grid;grid-template-columns:max-content 1fr;gap:.25rem 1rem;margin:0 0 1rem}
dl.meta dt{font-weight:600;color:var(--muted)}
dl.meta dd{margin:0}
pre.email-body{white-space:pre-wrap;font:inherit;background:var(--bg);padding:1rem;border-radius:8px;margin:0}
.burn-wrap{min-width:150px}
.burn{position:relative;height:12px;border-radius:6px;background:#eef0f4;overflow:visible;margin:.3rem 0 .2rem}
.burn .fill{height:100%;border-radius:6px;background:var(--ok)}
.burn.warn .fill{background:#c98a00}
.burn.over .fill{background:var(--bad)}
.burn .mark80{position:absolute;top:-3px;bottom:-3px;left:80%;width:2px;background:var(--ink)}
.burn-text{font-size:.9rem;white-space:nowrap}
.decide{display:flex;flex-wrap:wrap;gap:.75rem;align-items:end;margin-top:.5rem}
.decide .reject-form{display:flex;flex-wrap:wrap;gap:.5rem;align-items:end;flex:1 1 260px}
.decide .reject-form label{flex:1 1 200px}
.decide.compact label{font-size:.8rem}
button.danger-outline{color:var(--bad);border-color:var(--bad)}
.msg.returned{background:#fff7e6;color:var(--dev);border:1px solid #e0b360;font-weight:400}
.badge.status-week-approved{background:var(--ok-bg);color:var(--ok)}
.badge.status-week-submitted{background:#fff7e6;color:var(--dev)}
td.num .muted{font-size:.85rem}
fieldset.exports{min-width:0}
fieldset.exports legend{padding:0}
fieldset.exports legend h2{margin:0}
.report-head{display:flex;flex-wrap:wrap;gap:.5rem 1rem;align-items:center;justify-content:space-between}
.presets{margin:.75rem 0 0;font-size:.95rem}
table.report tfoot td{border-top:2px solid var(--line);font-weight:600}
.hm{font-size:.8rem}
.preview h3{font-size:1rem;margin:1rem 0 .5rem}
td.what{white-space:pre-wrap;overflow-wrap:anywhere}
input[type=date]{display:block;width:100%;margin-top:.25rem;padding:.55rem .6rem;font:inherit;border:1px solid #b9c1ce;border-radius:8px;background:#fff;min-height:44px}
@media (max-width:640px){
  .week-grid{display:none}
  .day-tabs{display:grid;grid-template-columns:repeat(7,1fr);gap:.25rem;margin:0 0 .75rem}
  .day-tabs a{display:flex;flex-direction:column;align-items:center;padding:.4rem 0;white-space:nowrap;border-radius:8px;border:1px solid var(--line);background:#fff;text-decoration:none;color:var(--ink);font-size:.8rem;min-height:44px}
  .day-tabs a small{color:var(--muted);font-size:.7rem}
  .day-tabs a[aria-current]{background:var(--accent);color:#fff;border-color:var(--accent)}
  .day-tabs a[aria-current] small{color:#fff}
  .week-nav .button{padding:.5rem .6rem;font-size:.9rem}
  .day .grid{grid-template-columns:1fr}
  .add-time .actions button{width:100%}
}
@media (max-width:640px){
  main{padding:.75rem}
  table.stack thead{display:none}
  table.stack,table.stack tbody,table.stack tr,table.stack td{display:block;width:100%}
  table.stack tr{border:1px solid var(--line);border-radius:10px;margin:0 0 .75rem;background:var(--card);padding:.25rem 0}
  table.stack td{border:none;padding:.25rem .75rem;text-align:left}
  table.stack td[data-label]::before{content:attr(data-label) ": ";font-weight:600;color:var(--muted)}
  td.num{text-align:left}
  .top .bar{padding:.5rem .75rem}
}
`;

function navLink(ctx, href, label) {
  const current = ctx.url.pathname === href || (href === '/' && /^\/(week|people)\//.test(ctx.url.pathname)) || (href !== '/' && ctx.url.pathname.startsWith(href + '/'))
    || (href === '/admin/clients' && ctx.url.pathname.startsWith('/admin/projects/'));
  // Someone else's week opened from Approvals highlights Approvals rather than My week.
  if (href === '/' && ctx.url.pathname.startsWith('/people/')) return html`<a href="${href}">${label}</a>`;
  return html`<a href="${href}"${raw(current ? ' aria-current="page"' : '')}>${label}</a>`;
}

function approvalsLabel(ctx) {
  const n = ctx.db.prepare("SELECT count(*) AS n FROM week WHERE status = 'submitted' AND approver_id = ? AND person_id <> ?").get(ctx.user.id, ctx.user.id).n;
  return n ? `Approvals (${n})` : 'Approvals';
}

function devPanel(ctx) {
  if (!ctx.dev) return '';
  const tz = ctx.settings ? ctx.settings.time_zone : 'America/New_York';
  const nowMs = ctx.clock.nowMs();
  const offset = ctx.clock.getOffsetMs();
  const sign = offset < 0 ? '−' : '+';
  const abs = Math.abs(offset);
  const d = Math.floor(abs / 86400000), h = Math.floor((abs % 86400000) / 3600000), m = Math.floor((abs % 3600000) / 60000);
  const offsetText = offset === 0 ? 'real time' : `dev offset ${sign}${d}d ${h}h ${m}m`;
  const people = ctx.db.prepare('SELECT id, name, email, active, is_admin FROM person ORDER BY name COLLATE NOCASE').all();
  const sp = new URLSearchParams(ctx.url.search);
  for (const k of ['notice', 'jr', 'jb', 'jf']) sp.delete(k);
  const qs = sp.toString();
  const back = ctx.url.pathname.startsWith('/dev') ? '/' : ctx.url.pathname + (qs ? '?' + qs : '');
  const localValue = `${dateInZone(nowMs, tz)}T${timeInZone(nowMs, tz)}`;
  return html`<section class="dev" aria-label="Development tools" id="dev-tools">
  <h2>Development tools</h2>
  <p>Clock: <strong data-testid="dev-clock">${fmtInstant(nowMs, tz)}</strong> <span class="muted">(${tz}; ${offsetText})</span></p>
  <form method="post" action="/dev/login" class="row">
    <input type="hidden" name="return_to" value="${back}">
    <label>Sign in as
      <select name="person_id" aria-label="Sign in as">
        ${people.map((p) => html`<option value="${p.id}"${raw(ctx.user && ctx.user.id === p.id ? ' selected' : '')}>${p.name}${p.is_admin ? ' (admin)' : ''}${p.active ? '' : ' (inactive)'}</option>`)}
      </select></label>
    <button type="submit">Sign in as</button>
  </form>
  <form method="post" action="/dev/clock" class="row">
    <input type="hidden" name="return_to" value="${back}">
    <label>Set clock to (team time)<input type="datetime-local" name="at" value="${localValue}" required></label>
    <button type="submit">Set clock</button>
  </form>
  <form method="post" action="/dev/clock" class="row">
    <input type="hidden" name="return_to" value="${back}">
    <label>Days<input type="number" name="add_days" value="1" step="1"></label>
    <label>Hours<input type="number" name="add_hours" value="0" step="1"></label>
    <button type="submit">Move the clock forward</button>
  </form>
  <div class="row">
    ${[['add_hours', 1, '+1 hour'], ['add_days', 1, '+1 day'], ['add_days', 7, '+1 week']].map(([k, v, label]) => html`
    <form method="post" action="/dev/clock"><input type="hidden" name="return_to" value="${back}"><input type="hidden" name="${k}" value="${v}"><button type="submit">${label}</button></form>`)}
    <form method="post" action="/dev/clock"><input type="hidden" name="return_to" value="${back}"><input type="hidden" name="real" value="1"><button type="submit">Use real time</button></form>
  </div>
  <form method="post" action="/dev/run-job" class="row">
    <input type="hidden" name="return_to" value="${back}">
    <button type="submit">Run the hourly job now</button>
    <span class="muted">Sends due reminders (R11), checks budgets (R10) and retries failed emails, at the clock time above.</span>
  </form>
  <form method="post" action="/dev/reset" class="row">
    <button type="submit" class="danger">Reset to seed data</button>
    <span class="muted">Also sets the clock to 09:00 on Tuesday of the current week (team time).</span>
  </form>
</section>`;
}

/** Development "run job now": a summary of what the job did. */
function jobNotice(ctx) {
  if (ctx.url.searchParams.get('notice') !== 'job_ran') return null;
  const n = (k) => (/^\d{1,6}$/.test(ctx.url.searchParams.get(k) || '') ? Number(ctx.url.searchParams.get(k)) : 0);
  const plural = (x, one, many) => `${x} ${x === 1 ? one : many}`;
  return `The hourly job ran: ${plural(n('jr'), 'reminder', 'reminders')} sent, ${plural(n('jb'), 'budget warning', 'budget warnings')}, `
    + `${plural(n('jf'), 'failed email', 'failed emails')} retried. The emails are in Admin: Outbox.`;
}

function layout(ctx, { title, body, error, notice }) {
  const company = ctx.settings ? ctx.settings.company_name : 'Timesheets';
  const user = ctx.user;
  const noticeText = notice || jobNotice(ctx) || NOTICES[ctx.url.searchParams.get('notice')];
  return '<!doctype html>' + html`<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · ${company} Timesheets</title>
<style>${raw(CSS)}</style></head>
<body>
<header class="top"><div class="bar">
  <a class="brand" href="/">${company} Timesheets</a>
  ${user ? html`<nav class="main" aria-label="Main">
    ${navLink(ctx, '/', 'My week')}
    ${navLink(ctx, '/approvals', approvalsLabel(ctx))}
    ${navLink(ctx, '/projects', 'Projects')}
    ${navLink(ctx, '/reports', 'Reports')}
    ${user.is_admin ? [navLink(ctx, '/admin/people', 'People'), navLink(ctx, '/admin/clients', 'Clients and projects'), navLink(ctx, '/admin/settings', 'Settings'), navLink(ctx, '/admin/outbox', 'Outbox'), navLink(ctx, '/activity', 'Activity log')] : ''}
  </nav>
  <div class="who"><span>Signed in as <strong>${user.name}</strong></span>
    <form method="post" action="/signout"><button type="submit" class="link">Sign out</button></form></div>` : ''}
</div></header>
<main>
  ${error ? html`<div class="msg error" role="alert">${error}</div>` : ''}
  ${noticeText ? html`<div class="msg ok" role="status">${noticeText}</div>` : ''}
  ${body}
</main>
${devPanel(ctx)}
</body></html>`.s;
}

module.exports = { html, raw, esc, layout, NOTICES };
