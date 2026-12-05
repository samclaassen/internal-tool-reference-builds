'use strict';
// HTML helpers and the page layout (server-rendered, mobile-friendly).
const { escapeHtml } = require('./markdown');
const clock = require('./clock');
const { fmtDate, weekday, daysBetween, localDate } = require('./dates');

const h = escapeHtml;

function slug(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

function statusBadge(status, testid) {
  return `<span class="badge ${slug(status)}"${testid ? ` data-testid="${h(testid)}"` : ''}>${h(status)}</span>`;
}

const CSS = `
*{box-sizing:border-box}
body{margin:0;font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#1d2330;background:#f6f5f2}
a{color:#1f5fa8}
header.top{background:#26303f;color:#fff;padding:.6rem 1rem;display:flex;flex-wrap:wrap;gap:.4rem 1rem;align-items:center}
header.top .brand{font-weight:700;margin-right:auto}
header.top a{color:#fff;text-decoration:none;padding:.2rem .1rem;border-bottom:2px solid transparent}
header.top a.on{border-bottom-color:#f2b84b}
header.top form{margin:0}
header.top button{background:none;border:1px solid #8a96a8;color:#fff;border-radius:4px;padding:.15rem .5rem;cursor:pointer}
main{max-width:860px;margin:0 auto;padding:1rem}
h1{font-size:1.5rem;margin:.5rem 0 1rem}
h2{font-size:1.2rem;margin:1.5rem 0 .5rem}
.card{background:#fff;border:1px solid #e2e0da;border-radius:8px;padding:1rem;margin:0 0 1rem}
table{width:100%;border-collapse:collapse;background:#fff}
th,td{text-align:left;padding:.5rem;border-bottom:1px solid #eceae4;vertical-align:top}
th{font-size:.85rem;color:#5b6472;font-weight:600}
.badge{display:inline-block;font-size:.8rem;padding:.1rem .5rem;border-radius:999px;background:#e8e8e8;white-space:nowrap}
.badge.completed{background:#d6f0dc;color:#185c2a}
.badge.overdue{background:#fbd9d6;color:#8a1c12}
.badge.needs-signature{background:#fde9c4;color:#7a4a00}
.badge.in-progress{background:#d9e7fb;color:#173f78}
.badge.not-started{background:#ececec;color:#444}
.badge.draft{background:#efe6fb;color:#4e2a85}
.badge.published{background:#d6f0dc;color:#185c2a}
.badge.archived{background:#ececec;color:#555}
.muted{color:#6b7280;font-size:.9rem}
.flash{background:#fff7d6;border:1px solid #ecd77c;padding:.6rem .8rem;border-radius:6px;margin-bottom:1rem}
.error{background:#fde4e1;border-color:#e9a59c}
label{display:block;font-weight:600;font-size:.9rem;margin:.6rem 0 .2rem}
label.inline{display:inline-flex;gap:.35rem;align-items:center;font-weight:400;margin:.2rem 1rem .2rem 0}
input[type=text],input[type=email],input[type=number],input[type=date],select,textarea{width:100%;padding:.5rem;border:1px solid #c9c6bd;border-radius:6px;font:inherit;background:#fff}
textarea{min-height:8rem;font-family:ui-monospace,Menlo,monospace;font-size:.9rem}
button,.button{display:inline-block;background:#1f5fa8;color:#fff;border:0;border-radius:6px;padding:.55rem 1rem;font:inherit;cursor:pointer;text-decoration:none}
button.secondary,.button.secondary{background:#e7e5df;color:#1d2330}
button.danger{background:#b3261e}
button.small{padding:.25rem .6rem;font-size:.85rem}
.row{display:flex;gap:.5rem;flex-wrap:wrap;align-items:center}
.grid2{display:grid;grid-template-columns:1fr 1fr;gap:0 1rem}
.progressbar{height:6px;background:#e5e3dd;border-radius:3px;overflow:hidden;min-width:60px}
.progressbar span{display:block;height:100%;background:#2f8f4e}
.steps-nav{list-style:none;padding:0;margin:0 0 1rem;display:flex;flex-wrap:wrap;gap:.3rem}
.steps-nav a{display:inline-block;padding:.2rem .55rem;border-radius:4px;background:#ecebe6;text-decoration:none;color:#1d2330;font-size:.85rem}
.steps-nav a.read{background:#d6f0dc}
.steps-nav a.current{outline:2px solid #1f5fa8}
.step-body img{max-width:100%;height:auto}
.video{position:relative;padding-top:56.25%;margin:1rem 0}
.video iframe{position:absolute;inset:0;width:100%;height:100%;border:0}
.quiz-q{border:0;padding:0;margin:0 0 1rem}
.quiz-q legend{font-weight:600;margin-bottom:.3rem}
.quiz-q label{font-weight:400;display:flex;gap:.5rem;align-items:flex-start;margin:.25rem 0;padding:.45rem .6rem;border:1px solid #e2e0da;border-radius:6px;background:#fff}
.answer-ok{color:#185c2a}
.answer-bad{color:#8a1c12}
.policy-text{border-left:3px solid #d4cfc2;padding-left:1rem}
pre.email{white-space:pre-wrap;font:inherit;font-size:.9rem;background:#faf9f6;border:1px solid #eceae4;border-radius:6px;padding:.6rem;margin:.3rem 0 0}
.devbar{background:#fff3cd;border-top:2px dashed #d4a72c;padding:.6rem 1rem;font-size:.85rem}
.devbar form{display:inline-flex;gap:.3rem;align-items:center;margin:.2rem .8rem .2rem 0;flex-wrap:wrap}
.devbar select,.devbar input{width:auto;padding:.2rem .3rem;font-size:.85rem}
.devbar button{padding:.25rem .6rem;font-size:.85rem}
.gridwrap{overflow-x:auto;-webkit-overflow-scrolling:touch;margin-bottom:1rem}
table.grid th,table.grid td{white-space:nowrap;text-align:center}
table.grid th:first-child,table.grid td:first-child{text-align:left;position:sticky;left:0;background:#fff;z-index:1}
table.grid td.na{color:#b5b2aa}
table.grid td.dim{opacity:.35}
.badge.needs-review{background:#fbd9d6;color:#8a1c12}
mark{background:#fde68a;color:inherit;padding:0 .1em;border-radius:2px}
tr.report-subject td{border-top:2px solid #d4cfc2}
.filters a{display:inline-block;padding:.25rem .7rem;border-radius:999px;background:#ecebe6;color:#1d2330;text-decoration:none;margin:0 .3rem .3rem 0;font-size:.9rem}
.filters a.on{background:#26303f;color:#fff}
@media (max-width:640px){
  .grid2{grid-template-columns:1fr}
  table.stack thead{display:none}
  table.stack tr{display:block;border-bottom:1px solid #e2e0da;padding:.4rem 0}
  table.stack td{display:flex;justify-content:space-between;gap:1rem;border:0;padding:.2rem .5rem}
  table.stack td::before{content:attr(data-label);font-weight:600;color:#5b6472;font-size:.85rem}
}
`;

function nav(ctx, req) {
  const me = req.person;
  if (!me) return '';
  const m = require('./model');
  const items = [['/', 'My training'], ['/search', 'Search'], ['/history', 'My history']];
  if (m.canSeeTeamProgress(ctx, me)) items.push(['/team', 'Team progress']);
  if (me.is_admin || m.isEditor(ctx, me)) items.push(['/editor', me.is_admin ? 'Subjects' : 'My subjects']);
  if (me.is_admin) items.push(['/reports', 'Reports'], ['/admin/people', 'People & roles'], ['/admin/settings', 'Settings'], ['/admin/outbox', 'Outbox']);
  const path = req.pathname;
  const links = items.map(([href, label]) => {
    const on = href === '/' ? path === '/' || path.startsWith('/subjects/') : path.startsWith(href);
    return `<a href="${href}" class="${on ? 'on' : ''}" data-testid="nav-${slug(label)}">${h(label)}</a>`;
  }).join('');
  return `${links}<span class="muted" style="color:#cfd6e0" data-testid="signed-in-as">${h(me.name)}</span>
    <form method="post" action="/signout"><button type="submit" data-testid="sign-out">Sign out</button></form>`;
}

function devBar(ctx, req) {
  if (!ctx.dev) return '';
  const m = require('./model');
  const people = m.listPeople(ctx);
  const now = clock.now(ctx);
  const tz = clock.timeZone(ctx);
  const today = localDate(now, tz);
  const realToday = localDate(new Date(clock.realNowMs(ctx)), tz);
  const offsetDays = daysBetween(realToday, today);
  const back = h(req.url || '/');
  return `<div class="devbar" data-testid="dev-bar">
  <strong>Development</strong>
  <form method="post" action="/dev/sign-in-as" data-testid="dev-sign-in-as-form">
    <label class="inline" for="dev-person">Sign in as</label>
    <select name="person_id" id="dev-person" data-testid="dev-sign-in-as-select">
      ${people.map((p) => `<option value="${h(p.id)}"${req.person && req.person.id === p.id ? ' selected' : ''}>${h(p.name)}${p.is_admin ? ' (admin)' : ''}${p.active ? '' : ' (inactive)'}</option>`).join('')}
    </select>
    <button type="submit" data-testid="dev-sign-in-as-submit">Switch</button>
  </form>
  <form method="post" action="/dev/clock" data-testid="dev-clock-form">
    <input type="hidden" name="back" value="${back}">
    <span>Clock: <strong data-testid="dev-clock-today" data-date="${today}">${h(weekday(today))} ${h(fmtDate(today))}</strong>
    <span data-testid="dev-clock-offset">(${offsetDays >= 0 ? '+' : ''}${offsetDays} days)</span></span>
    <input type="number" name="days" value="1" min="1" max="3650" style="width:4.5rem" data-testid="dev-clock-days" aria-label="Days">
    <button type="submit" name="action" value="forward" data-testid="dev-clock-forward">Move forward</button>
    <input type="date" name="date" data-testid="dev-clock-date" aria-label="Jump to date">
    <button type="submit" name="action" value="jump" data-testid="dev-clock-jump">Jump to date</button>
    <button type="submit" name="action" value="real" class="secondary" data-testid="dev-clock-real">Real time</button>
  </form>
  <form method="post" action="/dev/run-job" data-testid="dev-run-job-form">
    <input type="hidden" name="back" value="${back}">
    <button type="submit" data-testid="dev-run-job" title="Due-soon, overdue and verification emails, and the Monday digest">Run daily job now</button>
  </form>
  <form method="post" action="/dev/reset" onsubmit="return confirm('Reset all data to the seed?')" data-testid="dev-reset-form">
    <button type="submit" class="danger" data-testid="dev-reset">Reset to seed data</button>
  </form>
</div>`;
}

function layout(ctx, req, { title, body, status }) {
  const settings = ctx.db.prepare('SELECT company_name FROM settings WHERE id = 1').get();
  const company = settings ? settings.company_name : 'Training Manual';
  const msg = req.query && req.query.get('msg');
  const err = req.query && req.query.get('err');
  const flash = (msg ? `<div class="flash" data-testid="flash">${h(msg)}</div>` : '')
    + (err ? `<div class="flash error" data-testid="flash-error">${h(err)}</div>` : '');
  return {
    status: status || 200,
    html: `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${h(title)} · ${h(company)}</title>
<style>${CSS}</style></head>
<body>
<header class="top"><span class="brand">${h(company)} · Training</span>${nav(ctx, req)}</header>
${devBar(ctx, req)}
<main>${flash}${body}</main>
</body></html>`,
  };
}

module.exports = { h, slug, statusBadge, layout, fmtDate };
