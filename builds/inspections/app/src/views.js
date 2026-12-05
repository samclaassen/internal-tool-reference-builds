'use strict';
const { h, raw } = require('./util');
const engine = require('./engine');
const { fmtDateTime, fmtShortDateTime, fmtDate, fmtDateShort, localTimeStr, localDateStr } = require('./clock');
const S = require('./schedules');

const CSS = `
*{box-sizing:border-box}
body{margin:0;font:16px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#1d2430;background:#f4f5f7}
a{color:#1f5fbf}
.devbar{background:#fff4c2;border-bottom:1px solid #e3cf74;padding:6px 12px;font-size:13px;display:flex;flex-wrap:wrap;gap:6px 14px;align-items:center}
.devbar form{display:flex;gap:4px;align-items:center;margin:0;flex-wrap:wrap}
.devbar button,.devbar select,.devbar input{font-size:13px;padding:3px 6px;border-radius:5px;border:1px solid #c9b45a;background:#fffbe6}
header.top{background:#1d2430;color:#fff;padding:10px 16px;display:flex;flex-wrap:wrap;align-items:center;gap:8px 16px}
header.top nav{display:flex;flex-wrap:wrap;gap:4px 14px;flex:1}
header.top a{color:#dfe6f0;text-decoration:none}
header.top a.on{color:#fff;font-weight:600;border-bottom:2px solid #7cc4ff}
header.top form{margin:0}
header.top button{background:transparent;color:#dfe6f0;border:1px solid #4b5566;border-radius:6px;padding:3px 8px;cursor:pointer}
main{max-width:920px;margin:0 auto;padding:16px}
h1{font-size:24px;margin:4px 0 12px}h2{font-size:19px;margin:18px 0 8px}
.card{background:#fff;border:1px solid #dde1e7;border-radius:10px;padding:14px;margin:0 0 12px}
.muted{color:#5b6574;font-size:14px}
table{width:100%;border-collapse:collapse;background:#fff;border:1px solid #dde1e7;border-radius:10px;overflow:hidden}
th,td{padding:8px 10px;border-bottom:1px solid #e9ecf0;text-align:left;vertical-align:top;font-size:15px}
th{background:#f8f9fb;font-size:13px;color:#5b6574;font-weight:600}
.badge{display:inline-block;padding:2px 9px;border-radius:999px;font-size:12px;font-weight:700;background:#e6e9ee;color:#333;white-space:nowrap}
.b-completed,.b-published,.b-done,.b-pass{background:#d8f3dc;color:#1b5e20}
.b-in_progress,.b-draft{background:#dbeafe;color:#1e3a8a}
.b-due,.b-high,.b-open{background:#fef3c7;color:#8a4b00}
.b-missed,.b-failed{background:#fee2e2;color:#991b1b}
.b-site_closed,.b-paused,.b-upcoming{background:#eceef1;color:#5b6574}
.b-active{background:#d8f3dc;color:#1b5e20}
.today-list{list-style:none;margin:0;padding:0}
.today-item{background:#fff;border:1px solid #dde1e7;border-radius:10px;padding:12px 14px;margin:0 0 8px;display:flex;flex-wrap:wrap;gap:8px 14px;align-items:center;justify-content:space-between}
.today-item.overdue{border-left:5px solid #dc2626}
.today-item .what{flex:1 1 240px}
.today-item .acts{display:flex;gap:6px;flex-wrap:wrap}
.jobsec ul{margin:4px 0 10px;padding-left:20px}
.b-archived,.b-na,.b-inactive,.b-normal,.b-logged{background:#eceef1;color:#5b6574}
.b-overdue,.b-repeat,.b-high-priority{background:#fee2e2;color:#991b1b}
.b-due_today,.b-queued{background:#fef3c7;color:#8a4b00}
.b-sent{background:#d8f3dc;color:#1b5e20}
tr.grp td{background:#f1f3f6;font-weight:700;font-size:13px;color:#3b4554;text-transform:uppercase;letter-spacing:.03em}
tr.overdue td:first-child{border-left:4px solid #dc2626}
pre.mail{white-space:pre-wrap;font:14px/1.45 ui-monospace,Menlo,Consolas,monospace;background:#f8f9fb;border:1px solid #e3e6ea;border-radius:8px;padding:10px;margin:6px 0 0}
.error{background:#fee2e2;border:1px solid #fca5a5;color:#7f1d1d;padding:10px 12px;border-radius:8px;margin:0 0 12px}
.error ul{margin:6px 0 0;padding-left:20px}
.notice{background:#dcfce7;border:1px solid #86efac;color:#14532d;padding:10px 12px;border-radius:8px;margin:0 0 12px}
.btn{display:inline-block;padding:8px 14px;border-radius:8px;border:1px solid #c5ccd6;background:#fff;font-size:15px;cursor:pointer;text-decoration:none;color:inherit;line-height:1.3}
.btn.primary{background:#1f6feb;border-color:#1f6feb;color:#fff}
.btn.danger{border-color:#dc2626;color:#b91c1c}
.btn.small{padding:4px 10px;font-size:13px}
.big{min-height:52px;min-width:72px;font-size:18px;padding:10px 18px;border-radius:10px;border:2px solid #c5ccd6;background:#fff;cursor:pointer;color:#1d2430}
.big.sel{border-color:#1f6feb;background:#dbeafe;font-weight:700}
.big.sel.bad{border-color:#dc2626;background:#fee2e2;color:#7f1d1d}
.big.wide{width:100%}
.answers{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:8px 0}
.q{background:#fff;border:1px solid #dde1e7;border-radius:10px;padding:14px;margin:0 0 12px}
.q.failed{border-left:6px solid #dc2626}
.q.na{opacity:.85}
.qtext{font-size:18px;font-weight:600}
.qerr{color:#b91c1c;font-weight:600;margin:6px 0}
.tabs{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 12px}
.tabs a{padding:6px 12px;border-radius:999px;background:#fff;border:1px solid #dde1e7;text-decoration:none;color:#1d2430;font-size:14px}
.tabs a.on{background:#1d2430;color:#fff;border-color:#1d2430}
input[type=text],input[type=email],input[type=number],input[type=datetime-local],select,textarea{font-size:16px;padding:8px 10px;border:1px solid #c5ccd6;border-radius:8px;background:#fff;max-width:100%}
textarea{width:100%;min-height:60px}
label.field{display:block;margin:0 0 10px}
label.field>span{display:block;font-size:13px;color:#5b6574;font-weight:600;margin-bottom:3px}
.row{display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end}
.photos{display:flex;flex-wrap:wrap;gap:8px;margin:6px 0}
.photos figure{margin:0}
.photos img{width:140px;height:105px;object-fit:cover;border-radius:6px;border:1px solid #ccd}
.photos figcaption{font-size:12px}
.score{font-size:52px;font-weight:800;line-height:1}
.stat{display:inline-block;margin-right:22px}
.stat b{font-size:26px;display:block}
.sticky{position:sticky;top:0;z-index:5;background:#f4f5f7;padding:6px 0}
details{margin-top:8px}summary{cursor:pointer;color:#1f5fbf;font-size:14px}
.sigpad{border:2px dashed #9aa4b2;border-radius:8px;background:#fff;touch-action:none;width:100%;max-width:480px;height:160px;display:block}
.qedit{border-top:1px solid #e3e6ea;padding:10px 0}
.qedit .row>label{margin:0}
.offscreen{position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden}
h3{font-size:16px;margin:14px 0 6px}
.scroll{overflow-x:auto;-webkit-overflow-scrolling:touch;margin:0 0 8px}
table.trend th,table.trend td{font-size:14px;padding:6px 8px;white-space:nowrap}
.trend-cell{min-width:78px}
.tbar{display:block;height:6px;background:#eceef1;border-radius:3px;margin:3px 0;overflow:hidden}
.tbar i{display:block;height:100%;background:#9aa4b2}
.tbar i.s-good{background:#2e9e4f}.tbar i.s-mid{background:#d99a00}.tbar i.s-bad{background:#dc2626}
b.s-good,span.s-good{color:#1b5e20}b.s-mid{color:#8a4b00}b.s-bad,span.s-bad{color:#991b1b}
.big-score{font-size:20px}
.tsmall{font-size:12px}
.miss{color:#991b1b;font-weight:600}
.repeat-list{list-style:none;padding:0;margin:0}
.repeat-list li{padding:8px 0;border-top:1px solid #e9ecf0}
input[type=date]{font-size:16px;padding:7px 10px;border:1px solid #c5ccd6;border-radius:8px;background:#fff}
@media print{.devbar,header.top,.noprint{display:none!important}body{background:#fff}main{max-width:none}.card,.q{border:1px solid #ccc;break-inside:avoid}}
`;

const JS = `
(function(){
  function show(el, msg){ if(!el) return; el.textContent = msg; el.hidden = false; }
  document.addEventListener('submit', async function(e){
    var f = e.target;
    if (!f.classList || !f.classList.contains('js-save')) return;
    e.preventDefault();
    var fd;
    try { fd = new FormData(f, e.submitter); } catch (_) { fd = new FormData(f); if (e.submitter && e.submitter.name) fd.append(e.submitter.name, e.submitter.value); }
    var label = f.getAttribute('data-label') || 'your change';
    var card = f.closest('.q');
    var qerr = card ? card.querySelector('.qerr') : null;
    var banner = document.getElementById('save-status');
    if (qerr) { qerr.hidden = true; qerr.textContent = ''; }
    var buttons = f.querySelectorAll('button');
    buttons.forEach(function(b){ b.disabled = true; });
    try {
      var r = await fetch(f.action, { method: 'POST', body: fd, credentials: 'same-origin', headers: { 'X-Requested-With': 'fetch', 'Accept': 'application/json' } });
      var j = null; try { j = await r.json(); } catch (_) {}
      if (r.ok && j && j.ok) {
        var u = new URL(j.redirect, location.href);
        if (u.pathname + u.search === location.pathname + location.search) { history.replaceState(null, '', u.pathname + u.search + u.hash); location.reload(); }
        else { location.href = u.href; }
        return;
      }
      var msg = (j && j.error) || ('Not saved (error ' + r.status + ').');
      if (qerr) show(qerr, msg); else show(banner, msg);
    } catch (err) {
      show(banner, 'Not saved: ' + label + '. The connection was lost. Answers already saved are kept; try again when you are back online.');
      if (qerr) show(qerr, 'Not saved: check your connection and try again.');
    } finally {
      buttons.forEach(function(b){ b.disabled = false; });
    }
  });
  // Trend tables: on narrow screens start scrolled to the newest month.
  document.querySelectorAll('[data-scroll-end]').forEach(function(el){ el.scrollLeft = el.scrollWidth; });
  // Signature pad
  document.querySelectorAll('canvas.sigpad').forEach(function(c){
    var ctx = c.getContext('2d'); var drawing = false; var drawn = false;
    function size(){ var r = c.getBoundingClientRect(); c.width = r.width; c.height = r.height; ctx.lineWidth = 2.5; ctx.lineCap = 'round'; ctx.strokeStyle = '#111'; }
    size();
    function pos(ev){ var r = c.getBoundingClientRect(); return { x: ev.clientX - r.left, y: ev.clientY - r.top }; }
    c.addEventListener('pointerdown', function(ev){ drawing = true; var p = pos(ev); ctx.beginPath(); ctx.moveTo(p.x, p.y); c.setPointerCapture(ev.pointerId); });
    c.addEventListener('pointermove', function(ev){ if(!drawing) return; var p = pos(ev); ctx.lineTo(p.x, p.y); ctx.stroke(); drawn = true; });
    c.addEventListener('pointerup', function(){ drawing = false; });
    var form = c.closest('form');
    var clear = form.querySelector('[data-sig-clear]');
    if (clear) clear.addEventListener('click', function(ev){ ev.preventDefault(); ctx.clearRect(0,0,c.width,c.height); drawn = false; });
    form.addEventListener('submit', function(){ var input = form.querySelector('input[name=image]'); if (input) input.value = drawn ? c.toDataURL('image/png') : ''; }, true);
  });
})();
`;

const STATUS_LABEL = {
  due: 'Due', in_progress: 'In progress', completed: 'Completed', missed: 'Missed', published: 'Published', draft: 'Draft', archived: 'Archived',
  open: 'Open', done: 'Done', high: 'High priority', normal: 'Normal', overdue: 'Overdue', due_today: 'Due today', repeat: 'Repeat failure',
  queued: 'Queued', sent: 'Sent', failed: 'Failed', logged: 'Logged', site_closed: 'Site closed', active: 'Active', paused: 'Paused',
  upcoming: 'Coming up',
};
const badge = (status, testid) => h`<span class="badge b-${status}" data-testid="${testid || 'status-badge'}">${STATUS_LABEL[status] || status}</span>`;

function devBar(ctx) {
  const d = ctx.dev;
  if (!d) return '';
  return h`<div class="devbar noprint" data-testid="dev-bar">
  <strong>DEVELOPMENT</strong>
  <form method="post" action="/dev/login">
    <label>Sign in as <select name="email" data-testid="dev-signin-select">${d.people.map((p) => h`<option value="${p.email}"${ctx.user && ctx.user.id === p.id ? raw(' selected') : ''}>${p.name} (${p.role}${p.active ? '' : ', inactive'})</option>`)}</select></label>
    <button data-testid="dev-signin-button">Sign in</button>
  </form>
  <form method="post" action="/dev/login">
    <input type="email" name="email" placeholder="other email" data-testid="dev-signin-email" size="16">
    <button data-testid="dev-signin-email-button">Sign in</button>
  </form>
  <span data-testid="dev-clock" data-now="${d.nowIso}">App time: <b>${d.nowLocal}</b> ${d.tz}${d.offsetLabel ? ` (${d.offsetLabel})` : ''}</span>
  <form method="post" action="/dev/clock">
    <button name="advance" value="1h" data-testid="dev-clock-plus-hour">+1 hour</button>
    <button name="advance" value="1d" data-testid="dev-clock-plus-day">+1 day</button>
    <button name="advance" value="7d" data-testid="dev-clock-plus-week">+1 week</button>
  </form>
  <form method="post" action="/dev/clock">
    <input type="datetime-local" name="set" value="${d.nowInput}" data-testid="dev-clock-input">
    <button data-testid="dev-clock-set">Set clock</button>
    <button name="real" value="1" data-testid="dev-clock-real">Real time</button>
  </form>
  <form method="post" action="/dev/jobs/hourly">
    <button data-testid="dev-run-job">Run hourly job now</button>
  </form>
  <form method="post" action="/dev/reset">
    <button data-testid="dev-reset-button">Reset to seed data</button>
  </form>
</div>`;
}

function layout(ctx, { title, body, active }) {
  const u = ctx.user;
  const link = (href, label, key) => h`<a href="${href}" class="${active === key ? 'on' : ''}" data-testid="nav-${key}">${label}</a>`;
  const admin = u && u.role === 'admin';
  const nav = u
    ? h`<header class="top noprint"><strong>${ctx.settings ? ctx.settings.company_name : 'Inspections'}</strong>
      <nav>${link('/', 'Today', 'today')}${link('/inspections', 'Inspections', 'inspections')}${link('/actions', 'Actions', 'actions')}${link('/sites', 'Sites', 'sites')}${u.role === 'admin' || u.role === 'manager' ? link('/export', 'Export', 'export') : ''}${admin ? [link('/templates', 'Templates', 'templates'), link('/schedules', 'Schedules', 'schedules'), link('/people', 'People', 'people'), link('/settings', 'Settings', 'settings'), link('/outbox', 'Outbox', 'outbox')] : ''}</nav>
      <span data-testid="current-user" data-email="${u.email}">${u.name} · ${u.role}</span>
      <form method="post" action="/logout"><button data-testid="signout-button">Sign out</button></form></header>`
    : h`<header class="top noprint"><strong>Inspections</strong></header>`;
  return '<!doctype html>' + h`<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · Inspections</title><style>${raw(CSS)}</style></head>
<body>${devBar(ctx)}${nav}<main>${body}</main><script>${raw(JS)}</script></body></html>`.toString();
}

function errorBox(error) {
  if (!error) return '';
  if (Array.isArray(error)) {
    return h`<div class="error" role="alert" data-testid="error-box"><ul>${error.map((e) => h`<li data-testid="error-message">${e}</li>`)}</ul></div>`;
  }
  return h`<div class="error" role="alert" data-testid="error-box"><span data-testid="error-message">${error}</span></div>`;
}
const noticeBox = (n) => (n ? h`<div class="notice" data-testid="notice">${n}</div>` : '');

function errorPage(ctx, status, message) {
  return layout(ctx, {
    title: status === 403 ? 'Not allowed' : status === 404 ? 'Not found' : 'Error',
    body: h`<h1>${status === 403 ? 'Not allowed' : status === 404 ? 'Not found' : 'Something went wrong'}</h1>${errorBox(message)}<p><a href="/" class="btn">Back to Today</a></p>`,
  });
}

function loginPage(ctx, { error, detail, googleConfigured, domain }) {
  return layout(ctx, {
    title: 'Sign in',
    body: h`<h1>Sign in</h1>
    ${error ? h`<div class="error" role="alert" data-testid="error-box"><b data-testid="signin-error">${error}</b>${detail ? h`<div class="muted" data-testid="signin-error-detail">${detail}</div>` : ''}</div>` : ''}
    <div class="card">
      ${googleConfigured
    ? h`<p><a class="btn primary" href="/auth/google" data-testid="google-signin">Sign in with Google</a></p><p class="muted">Only @${domain} Google accounts that an admin has added can sign in.</p>`
    : h`<p class="muted" data-testid="google-not-configured">Google sign-in is not configured on this server (set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and BASE_URL). Only @${domain} accounts that an admin has added can sign in.</p>`}
      ${ctx.dev ? h`<p class="muted">Development: use the “Sign in as” switcher in the yellow bar above, or pick someone here:</p>
      <div class="row">${ctx.dev.people.filter((p) => p.active).map((p) => h`<form method="post" action="/dev/login"><input type="hidden" name="email" value="${p.email}"><button class="btn" data-testid="login-as-${p.email}">${p.name} (${p.role})</button></form>`)}</div>` : ''}
    </div>`,
  });
}

// ---------------------------------------------------------------- inspections
function scoreText(p) { return p === null || p === undefined ? '—' : `${p}%`; }

function inspectionsPage(ctx, { rows, startTemplates, startSites, filters, sites, error, notice }) {
  const tz = ctx.tz;
  return layout(ctx, {
    title: 'Inspections', active: 'inspections',
    body: h`<h1>Inspections</h1>
    ${errorBox(error)}${noticeBox(notice)}
    <div class="card" data-testid="start-inspection">
      <h2 style="margin-top:0">Start inspection</h2>
      ${startSites.length && startTemplates.length ? h`<form method="post" action="/inspections" class="row">
        <label class="field"><span>Template</span><select name="template_id" data-testid="start-template">${startTemplates.map((t) => h`<option value="${t.id}">${t.name} (v${t.version})</option>`)}</select></label>
        <label class="field"><span>Site</span><select name="site_id" data-testid="start-site">${startSites.map((s) => h`<option value="${s.id}">${s.name}</option>`)}</select></label>
        <label class="field"><button class="btn primary" data-testid="start-button">Start inspection</button></label>
      </form>` : h`<p class="muted">You aren't assigned to any site yet.</p>`}
    </div>
    <form method="get" action="/inspections" class="row noprint" style="margin-bottom:10px">
      <label class="field"><span>Site</span><select name="site" data-testid="filter-site"><option value="">All my sites</option>${sites.map((s) => h`<option value="${s.id}"${filters.site === s.id ? raw(' selected') : ''}>${s.name}</option>`)}</select></label>
      <label class="field"><span>Status</span><select name="status" data-testid="filter-status"><option value="">Any</option>${['due', 'in_progress', 'completed', 'missed', 'site_closed'].map((s) => h`<option value="${s}"${filters.status === s ? raw(' selected') : ''}>${STATUS_LABEL[s]}</option>`)}</select></label>
      <label class="field"><button class="btn" data-testid="filter-button">Filter</button></label>
    </form>
    <table data-testid="inspections-table"><thead><tr><th>No.</th><th>Template</th><th>Site</th><th>Inspector</th><th>Due</th><th>Completed</th><th>Status</th><th>Score</th><th></th></tr></thead>
    <tbody>${rows.length ? rows.map((r) => h`<tr data-testid="inspection-row-${r.insp.number}" data-site="${r.insp.site_id}">
      <td><a href="/inspections/${r.insp.number}" data-testid="inspection-link-${r.insp.number}">${r.insp.number}</a></td>
      <td>${r.templateName} <span class="muted">v${r.insp.template_version}</span></td>
      <td>${r.siteName}</td><td>${r.inspectorName}</td>
      <td>${r.insp.due_at ? fmtShortDateTime(r.insp.due_at, tz) : '—'}</td>
      <td>${r.insp.completed_at ? fmtShortDateTime(r.insp.completed_at, tz) : '—'}</td>
      <td>${badge(r.insp.status, `inspection-status-${r.insp.number}`)}</td>
      <td data-testid="inspection-score-${r.insp.number}">${scoreText(r.insp.score_percent)}</td>
      <td>${r.canStart ? h`<form method="post" action="/inspections/${r.insp.number}/start"><button class="btn small primary" data-testid="start-scheduled-${r.insp.number}">Start</button></form>`
    : r.insp.status === 'completed' ? h`<a href="/inspections/${r.insp.number}/report" data-testid="report-link-${r.insp.number}">Report</a>` : ''}</td>
    </tr>`) : h`<tr><td colspan="9" class="muted" data-testid="no-inspections">No inspections to show.</td></tr>`}</tbody></table>
    ${rows.length >= 300 ? h`<p class="muted">Showing the 300 most recent. Filter by site or status to narrow down.</p>` : ''}`,
  });
}

function answerText(q, a, signature) {
  if (q.kind === 'signature') return signature ? `Signed by ${signature.name}` : 'Not signed';
  if (!a) return 'Not answered';
  if (a.not_applicable) return 'Not applicable';
  switch (q.kind) {
    case 'yes_no': return a.value === 'yes' ? 'Yes' : a.value === 'no' ? 'No' : 'Not answered';
    case 'rating': return a.value ? `${a.value} of 5` : 'Not answered';
    case 'number': return a.value !== null && a.value !== undefined && a.value !== '' ? String(a.value) : 'Not answered';
    case 'text': return a.value || 'Not answered';
    case 'photo': { const n = (a.photos || []).length; return n ? `${n} photo${n > 1 ? 's' : ''}` : 'Not answered'; }
    default: return a.value || '';
  }
}

function rangeText(q) {
  if (q.kind === 'rating') return 'Fails at 2 or below';
  if (q.kind !== 'number') return '';
  const min = engine.numOrNull(q.min);
  const max = engine.numOrNull(q.max);
  if (min !== null && max !== null) return `Acceptable range: ${min} to ${max}`;
  if (min !== null) return `Acceptable: at least ${min}`;
  if (max !== null) return `Acceptable: at most ${max}`;
  return '';
}

function photoStrip(number, photos, { removable, qid, sectionIndex } = {}) {
  if (!photos || !photos.length) return '';
  return h`<div class="photos" data-testid="photos-${qid || 'list'}">${photos.map((p) => h`<figure data-testid="photo-${p.id}">
    <a href="/photos/${number}/${p.id}" target="_blank"><img src="/photos/${number}/${p.id}" alt="${p.name}" loading="lazy"></a>
    ${removable ? h`<figcaption><form method="post" action="/inspections/${number}/answer" class="js-save" data-label="photo removal">
      <input type="hidden" name="op" value="remove_photo"><input type="hidden" name="question_id" value="${qid}"><input type="hidden" name="photo_id" value="${p.id}"><input type="hidden" name="s" value="${sectionIndex}">
      <button class="btn small" data-testid="remove-photo-${p.id}">Remove</button></form></figcaption>` : ''}
  </figure>`)}</div>`;
}

function questionCard(ctx, insp, q, a, { editable, sectionIndex, errorFor, repeatIds }) {
  const ev = engine.evaluateAnswer(q, a, { signature: insp.signature });
  const n = insp.number;
  const action = `/inspections/${n}/answer`;
  const hidden = h`<input type="hidden" name="question_id" value="${q.id}"><input type="hidden" name="s" value="${sectionIndex}">`;
  const state = ev.failed ? 'failed' : ev.na ? 'na' : ev.answered ? 'answered' : 'unanswered';
  const sel = (cond, bad) => (cond ? (bad ? 'big sel bad' : 'big sel') : 'big');
  const v = a && !a.not_applicable ? a.value : null;
  const naBtn = engine.naAllowed(q)
    ? h`<button name="choice" value="na" class="${sel(a && a.not_applicable)}" data-testid="answer-${q.id}-na">N/A</button>` : '';
  let controls = '';
  if (editable) {
    if (q.kind === 'yes_no') {
      controls = h`<form method="post" action="${action}" class="answers js-save" data-label="“${q.text}”">${hidden}
        <button name="choice" value="yes" class="${sel(v === 'yes')}" data-testid="answer-${q.id}-yes">Yes</button>
        <button name="choice" value="no" class="${sel(v === 'no', true)}" data-testid="answer-${q.id}-no">No</button>${naBtn}</form>`;
    } else if (q.kind === 'rating') {
      controls = h`<form method="post" action="${action}" class="answers js-save" data-label="“${q.text}”">${hidden}
        ${[1, 2, 3, 4, 5].map((r) => h`<button name="choice" value="${r}" class="${sel(v === String(r), r <= 2)}" data-testid="answer-${q.id}-${r}">${r}</button>`)}${naBtn}</form>`;
    } else if (q.kind === 'number' || q.kind === 'text') {
      const input = q.kind === 'number'
        ? h`<input type="number" step="any" inputmode="decimal" name="value" value="${v ?? ''}" data-testid="answer-${q.id}-input" style="width:140px;font-size:20px">`
        : h`<textarea name="value" data-testid="answer-${q.id}-input">${v ?? ''}</textarea>`;
      controls = h`<form method="post" action="${action}" class="answers js-save" data-label="“${q.text}”">${hidden}${input}
        <button name="choice" value="answer" class="big" data-testid="answer-${q.id}-save">Save</button>${naBtn}</form>`;
    } else if (q.kind === 'photo') {
      controls = h`<form method="post" action="${action}" class="answers js-save" data-label="“${q.text}”">${hidden}${naBtn}</form>`;
    } else if (q.kind === 'signature') {
      controls = insp.signature
        ? h`<div data-testid="signature-done">Signed by <b>${insp.signature.name}</b>${insp.signature.image ? h`<br><img src="${insp.signature.image}" alt="Signature" style="max-width:300px;border:1px solid #ddd;border-radius:6px">` : ''}
          <form method="post" action="/inspections/${n}/signature" class="js-save" data-label="signature">${hidden}<input type="hidden" name="op" value="clear"><button class="btn small" data-testid="signature-clear">Remove signature</button></form></div>`
        : h`<form method="post" action="/inspections/${n}/signature" class="js-save" data-label="signature">${hidden}
          <label class="field"><span>Signed by (type your full name)</span><input type="text" name="name" value="${ctx.user.name}" data-testid="signature-name" autocomplete="name"></label>
          <canvas class="sigpad" data-testid="signature-pad"></canvas><input type="hidden" name="image" value="">
          <div class="answers"><button class="big" data-testid="signature-submit">Sign</button><button class="btn small" data-sig-clear type="button">Clear drawing</button></div></form>`;
    }
  } else {
    controls = h`<div class="answers"><b data-testid="answer-${q.id}-value">${answerText(q, a, insp.signature)}</b></div>`;
  }
  const photos = (a && a.photos) || [];
  const meta = [rangeText(q), q.high_priority ? 'High priority' : '', q.photo_required_on_fail ? 'Photo needed if it fails' : '', !engine.isScorable(q) ? 'No points' : `Weight ${engine.weightOf(q)}`].filter(Boolean).join(' · ');
  const err = errorFor && errorFor[q.id];
  return h`<div class="q ${state}" id="q-${q.id}" data-testid="question-${q.id}" data-state="${state}">
    <div class="qtext">${q.text} ${ev.failed ? h`<span class="badge b-failed" data-testid="failed-badge-${q.id}">Failed</span>` : ''}${ev.failed && repeatIds && repeatIds.includes(q.id) ? h` <span class="badge b-repeat" data-testid="repeat-badge-${q.id}" title="Also failed in the previous inspection at this site">Repeat failure</span>` : ''}${ev.na ? h`<span class="badge b-na">N/A</span>` : ''}</div>
    <div class="muted">${meta}</div>
    ${controls}
    <div class="qerr" data-testid="question-error-${q.id}"${err ? '' : raw(' hidden')}>${err || ''}</div>
    ${q.kind !== 'signature' ? h`${photoStrip(n, photos, { removable: editable, qid: q.id, sectionIndex })}
    ${editable ? h`<form method="post" action="${action}" enctype="multipart/form-data" class="row js-save" data-label="photo for “${q.text}”">${hidden}<input type="hidden" name="op" value="photo">
      <input type="file" name="photo" accept="image/*" capture="environment" data-testid="photo-input-${q.id}">
      <button class="btn" data-testid="photo-upload-${q.id}">${q.kind === 'photo' ? 'Add photo' : 'Upload photo'}</button></form>` : ''}
    ${editable ? h`<details${a && a.note ? raw(' open') : ''}><summary>Note</summary><form method="post" action="${action}" class="js-save" data-label="note for “${q.text}”">${hidden}<input type="hidden" name="op" value="note">
      <textarea name="note" data-testid="note-${q.id}-input">${(a && a.note) || ''}</textarea><button class="btn small" data-testid="note-${q.id}-save">Save note</button></form></details>`
    : (a && a.note ? h`<div class="muted" data-testid="note-${q.id}">Note: ${a.note}</div>` : '')}` : ''}
  </div>`;
}

function inspectionScreen(ctx, d) {
  const { insp, tpl, answers, siteName, inspectorName, sectionIndex, editable, errors, error, notice, stats, repeatIds, previous } = d;
  const sections = tpl.sections;
  const si = Math.min(Math.max(0, sectionIndex || 0), Math.max(0, sections.length - 1));
  const section = sections[si] || { title: '', questions: [] };
  const errorFor = {};
  for (const e of errors || []) if (!errorFor[e.question_id]) errorFor[e.question_id] = e.message;
  const secStats = sections.map((s) => {
    let answered = 0; let failed = 0;
    for (const q of s.questions) {
      const ev = engine.evaluateAnswer(q, answers[q.id], { signature: insp.signature });
      if (ev.answered) answered++;
      if (ev.failed) failed++;
    }
    return { answered, total: s.questions.length, failed };
  });
  const n = insp.number;
  return layout(ctx, {
    title: `${n} ${tpl.name}`, active: 'inspections',
    body: h`<div class="card">
      <div class="muted">${n} · <span data-testid="template-version">${tpl.name}, version ${tpl.version}</span></div>
      <h1 style="margin:2px 0 6px">${tpl.name} at <span data-testid="inspection-site">${siteName}</span></h1>
      <div class="muted">Inspector: <span data-testid="inspection-inspector">${inspectorName}</span>${insp.due_at ? ` · Due ${fmtDateTime(insp.due_at, ctx.tz)}` : ''}${insp.started_at ? ` · Started ${fmtDateTime(insp.started_at, ctx.tz)}` : ''}</div>
      <div style="margin-top:8px">${badge(insp.status, 'inspection-status')}</div>
    </div>
    <div class="sticky noprint">
      <div class="card" style="margin:0;padding:10px 14px">
        <span class="stat"><b data-testid="failed-count">${stats.failedCount}</b>failed so far</span>
        <span class="stat"><b data-testid="answered-count">${stats.answered}/${stats.total}</b>answered</span>
        ${repeatIds && repeatIds.length ? h`<span class="stat"><b data-testid="repeat-count" style="color:#b91c1c">${repeatIds.length}</b>repeat failure${repeatIds.length > 1 ? 's' : ''}${previous ? ` (also failed in ${previous.number})` : ''}</span>` : ''}
        <div id="save-status" class="error" data-testid="save-status" hidden style="margin:8px 0 0"></div>
      </div>
    </div>
    ${errors && errors.length ? h`<div class="error" role="alert" data-testid="completion-errors"><b>This inspection can't be completed yet:</b><ul>${errors.map((e) => h`<li data-testid="error-message"><a href="/inspections/${n}?s=${e.sectionIndex}#q-${e.question_id}">${e.message}</a></li>`)}</ul></div>` : ''}
    ${errorBox(error)}${noticeBox(notice)}
    ${!editable && insp.status === 'in_progress' ? h`<div class="notice" data-testid="read-only-notice">Only ${inspectorName} (or an admin) can change these answers.</div>` : ''}
    <nav class="tabs" data-testid="section-tabs">${sections.map((s, i) => h`<a href="/inspections/${n}?s=${i}" class="${i === si ? 'on' : ''}" data-testid="section-tab-${i}">${i + 1}. ${s.title} <span>(${secStats[i].answered}/${secStats[i].total}${secStats[i].failed ? `, ${secStats[i].failed} failed` : ''})</span></a>`)}</nav>
    <h2 data-testid="section-title">${si + 1}. ${section.title}</h2>
    ${section.questions.map((q) => questionCard(ctx, insp, q, answers[q.id], { editable, sectionIndex: si, errorFor, repeatIds }))}
    <div class="row noprint" style="justify-content:space-between;margin:14px 0">
      ${si > 0 ? h`<a class="btn" href="/inspections/${n}?s=${si - 1}" data-testid="prev-section">← ${sections[si - 1].title}</a>` : h`<span></span>`}
      ${si < sections.length - 1 ? h`<a class="btn primary" href="/inspections/${n}?s=${si + 1}" data-testid="next-section">Next: ${sections[si + 1].title} →</a>` : ''}
    </div>
    ${editable ? h`<form method="post" action="/inspections/${n}/complete" class="noprint"><input type="hidden" name="s" value="${si}">
      <button class="big wide" style="background:#15803d;border-color:#15803d;color:#fff" data-testid="complete-button">Complete inspection</button></form>` : ''}
    <p class="noprint"><a href="/inspections/${n}/report" data-testid="report-link">View report</a></p>`,
  });
}

function scheduledPage(ctx, { insp, tpl, siteName, inspectorName, canStart, canMarkClosed, missedAt, error, notice }) {
  const n = insp.number;
  return layout(ctx, {
    title: `${n} ${tpl.name}`, active: 'inspections',
    body: h`${errorBox(error)}${noticeBox(notice)}<div class="card">
      <div class="muted">${n} · ${tpl.name}, version ${tpl.version}</div>
      <h1 style="margin:2px 0 6px">${tpl.name} at <span data-testid="inspection-site">${siteName}</span></h1>
      <p>${badge(insp.status, 'inspection-status')} ${insp.due_at ? h`Due <b data-testid="inspection-due">${fmtDateTime(insp.due_at, ctx.tz)}</b>` : ''} · Assigned to ${inspectorName}</p>
      ${insp.status === 'due' && missedAt ? h`<p class="muted" data-testid="inspection-missed-at">If it isn't completed by ${fmtDateTime(missedAt, ctx.tz)} (due time plus 12 hours) it becomes missed and the site manager is emailed.</p>` : ''}
      ${insp.status === 'missed' ? h`<p class="muted">This inspection was not completed within 12 hours of its due time.</p>` : ''}
      ${insp.status === 'site_closed' ? h`<p class="muted" data-testid="site-closed-note">The site was closed, so this inspection counts as neither completed nor missed.</p>` : ''}
      ${canStart ? h`<form method="post" action="/inspections/${n}/start"><button class="big primary" style="background:#1f6feb;color:#fff;border-color:#1f6feb" data-testid="start-scheduled-button">Start inspection</button></form>` : ''}
      ${canMarkClosed ? h`<form method="post" action="/inspections/${n}/site-closed" style="margin-top:12px"><button class="btn" data-testid="site-closed-button">Mark site closed</button>
        <span class="muted">The site is closed that day: counts as neither completed nor missed.</span></form>` : ''}
    </div>`,
  });
}

function reportPage(ctx, d) {
  const { insp, tpl, answers, siteName, inspectorName, actionsByQ, peopleById, stats, repeatIds = [], previous, notice } = d;
  const n = insp.number;
  const tz = ctx.tz;
  const failedQs = engine.orderFailed(tpl.sections, stats.failed);
  const failedSet = new Set(stats.failed);
  const actionList = (qid) => (actionsByQ[qid] || []).map((ac) => h`<div class="card" style="margin:8px 0 0;padding:8px 10px" data-testid="action-${ac.number}">
      <b>${ac.canOpen ? h`<a href="/actions/${ac.number}" data-testid="action-link-${ac.number}">${ac.number}</a>` : ac.number}</b> ${ac.title} · ${badge(ac.priority === 'high' ? 'high' : 'normal', `action-priority-${ac.number}`)} · ${badge(ac.status, `action-status-${ac.number}`)}${ac.overdue ? h` ${badge('overdue', `action-overdue-${ac.number}`)}` : ''}
      <span class="muted">· ${peopleById[ac.assignee_id] ? peopleById[ac.assignee_id].name : 'Unassigned'} · due ${fmtDate(ac.due_on)}${ac.done_at ? ` · done ${fmtDateTime(ac.done_at, tz)}` : ''}</span>
      ${ac.done_note ? h`<div class="muted">${ac.done_note}</div>` : ''}
      ${photoStrip(n, ac.done_photos, { qid: `action-${ac.number}` })}
    </div>`);
  const answerBlock = (q, failed) => {
    const a = answers[q.id];
    return h`<div class="q ${failed ? 'failed' : ''}" data-testid="${failed ? 'report-failed' : 'report-answer'}-${q.id}">
      <div class="qtext">${q.text} ${failed ? h`<span class="badge b-failed">Failed</span>` : ''}${q.high_priority && failed ? h` <span class="badge b-high">High priority</span>` : ''}${failed && repeatIds.includes(q.id) ? h` <span class="badge b-repeat" data-testid="repeat-badge-${q.id}">Repeat failure${previous ? ` (also failed in ${previous.number})` : ''}</span>` : ''}</div>
      <div class="muted">${q.sectionTitle}${rangeText(q) ? ` · ${rangeText(q)}` : ''}</div>
      <div><b data-testid="report-value-${q.id}">${answerText(q, a, insp.signature)}</b></div>
      ${a && a.note ? h`<div class="muted">Note: ${a.note}</div>` : ''}
      ${photoStrip(n, a && a.photos, { qid: q.id })}
      ${failed ? actionList(q.id) : ''}
    </div>`;
  };
  const others = tpl.sections.map((s, si) => ({ s, si, qs: engine.questionsOf([s]).map((q) => ({ ...q, sectionIndex: si })).filter((q) => !failedSet.has(q.id) && q.kind !== 'signature') }));
  return layout(ctx, {
    title: `Report ${n}`, active: 'inspections',
    body: h`<div class="row noprint" style="justify-content:space-between;margin-bottom:8px">
      <a href="/" class="btn small">← Inspections</a>
      <button class="btn small" onclick="window.print()" data-testid="print-button">Print or save as PDF</button></div>
    <div class="noprint">${noticeBox(notice)}</div>
    <div class="card" data-testid="report-header">
      <div class="muted">${ctx.settings.company_name} · Inspection report · <span data-testid="report-number">${n}</span></div>
      <h1 style="margin:2px 0">${tpl.name} — ${siteName}</h1>
      <div class="muted"><span data-testid="report-version">Version ${tpl.version}</span> · Inspector: ${inspectorName}
        ${insp.completed_at ? ` · Completed ${fmtDateTime(insp.completed_at, tz)}` : ''}${insp.due_at ? ` · Due ${fmtDateTime(insp.due_at, tz)}` : ''}</div>
      <div class="row" style="margin-top:10px;align-items:center;gap:24px">
        <div><div class="score" data-testid="report-score">${insp.status === 'completed' ? scoreText(insp.score_percent) : '—'}</div><div class="muted">score</div></div>
        <div><b style="font-size:26px" data-testid="report-failed-count">${stats.failedCount}</b><div class="muted">failed</div></div>
        ${repeatIds.length ? h`<div><b style="font-size:26px;color:#b91c1c" data-testid="report-repeat-count">${repeatIds.length}</b><div class="muted">repeat failure${repeatIds.length > 1 ? 's' : ''}${previous ? ` (vs ${previous.number})` : ''}</div></div>` : ''}
        <div>${badge(insp.status, 'report-status')}</div>
      </div>
      ${insp.status !== 'completed' ? h`<p class="muted" data-testid="report-incomplete">This inspection is not completed; the report shows answers saved so far.</p>` : ''}
    </div>
    <h2>Failed answers (${failedQs.length})</h2>
    <div data-testid="failed-answers">${failedQs.length ? failedQs.map((q) => answerBlock(q, true)) : h`<p class="muted" data-testid="no-failed">No failed answers.</p>`}</div>
    <h2>Everything else</h2>
    <div data-testid="other-answers">${others.filter((o) => o.qs.length).map((o) => h`<h3 style="margin:12px 0 6px">${o.s.title}</h3>${o.qs.map((q) => answerBlock(q, false))}`)}</div>
    <h2>Signature</h2>
    <div class="card" data-testid="report-signature">${insp.signature
    ? h`Signed by <b data-testid="report-signature-name">${insp.signature.name}</b>${insp.signature.signed_at ? ` on ${fmtDateTime(insp.signature.signed_at, tz)}` : ''}${insp.signature.image ? h`<br><img src="${insp.signature.image}" alt="Signature" style="max-width:320px">` : ''}`
    : h`<span class="muted">${tpl.sections.some((s) => s.questions.some((q) => q.kind === 'signature')) ? 'Not signed.' : 'This template does not ask for a signature.'}</span>`}</div>`,
  });
}

// ---------------------------------------------------------------- actions
function actionBadges(a) {
  return h`${badge(a.status, `action-status-${a.number}`)}${a.overdue ? h` ${badge('overdue', `action-overdue-${a.number}`)}` : ''}${a.due_today ? h` ${badge('due_today', `action-due-today-${a.number}`)}` : ''}`;
}
const priorityBadge = (a) => h`<span class="badge ${a.priority === 'high' ? 'b-high-priority' : 'b-normal'}" data-testid="action-priority-${a.number}">${a.priority === 'high' ? 'High' : 'Normal'}</span>`;
const repeatBadge = (a) => (a.repeat_failure ? h` <span class="badge b-repeat" data-testid="action-repeat-${a.number}" title="${a.previous_inspection ? `Also failed in ${a.previous_inspection}` : ''}">Repeat failure</span>` : '');

// R4 close form (note, and a photo for high-priority actions).
function closeForm(a, { from, errors, keep }) {
  return h`<form method="post" action="/actions/${a.number}/close" enctype="multipart/form-data" data-testid="close-form-${a.number}">
    <input type="hidden" name="from" value="${from}">
    ${errors && errors.length ? h`<div class="qerr" data-testid="close-error-${a.number}">${errors.map((e) => h`<div>${e}</div>`)}</div>` : ''}
    <label class="field"><span>What was done to fix it (required)</span><textarea name="note" data-testid="close-note-${a.number}">${(keep && keep.note) || ''}</textarea></label>
    <label class="field"><span>Photo of the fix${a.priority === 'high' ? ' (required for high priority)' : ' (optional)'}</span>
      <input type="file" name="photo" accept="image/*" capture="environment" multiple data-testid="close-photo-${a.number}"></label>
    <button class="btn primary" data-testid="close-submit-${a.number}">Close ${a.number}</button>
  </form>`;
}

function actionsPage(ctx, { rows, filters, sites, today, error, errorFor = {}, keep = {}, notice }) {
  const groups = [
    { key: 'overdue', label: 'Overdue', rows: rows.filter((a) => a.overdue) },
    { key: 'open', label: 'Open', rows: rows.filter((a) => a.status === 'open' && !a.overdue) },
    { key: 'done', label: 'Done', rows: rows.filter((a) => a.status === 'done') },
  ].filter((g) => g.rows.length);
  const tz = ctx.tz;
  const row = (a) => h`<tr data-testid="action-row-${a.number}" data-site="${a.site_id}" data-status="${a.status}" data-overdue="${a.overdue ? '1' : '0'}" class="${a.overdue ? 'overdue' : ''}">
      <td><a href="/actions/${a.number}" data-testid="action-link-${a.number}">${a.number}</a></td>
      <td><b data-testid="action-title-${a.number}">${a.title}</b>${repeatBadge(a)}
        ${a.inspection_number ? h`<div class="muted">From ${a.can_see_inspection ? h`<a href="/inspections/${a.inspection_number}/report">${a.inspection_number}</a>` : a.inspection_number}</div>` : ''}</td>
      <td data-testid="action-site-${a.number}">${a.site_name}</td>
      <td>${priorityBadge(a)}</td>
      <td data-testid="action-assignee-${a.number}">${a.assignee_name}</td>
      <td data-testid="action-due-${a.number}">${fmtDateShort(a.due_on)}${a.done_at ? h`<div class="muted">Done ${fmtShortDateTime(a.done_at, tz)}</div>` : ''}</td>
      <td>${actionBadges(a)}</td>
      <td class="noprint">${a.can_close ? h`<details${errorFor[a.number] ? raw(' open') : ''}><summary data-testid="close-toggle-${a.number}">Close…</summary>${closeForm(a, { from: 'list', errors: errorFor[a.number], keep: keep[a.number] })}</details>` : ''}</td>
    </tr>`;
  return layout(ctx, {
    title: 'Actions', active: 'actions',
    body: h`<h1>Actions</h1>${errorBox(error)}${noticeBox(notice)}
    <form method="get" action="/actions" class="row noprint" style="margin-bottom:10px">
      <label class="field"><span>Site</span><select name="site" data-testid="actions-filter-site"><option value="">All my sites</option>${sites.map((x) => h`<option value="${x.id}"${filters.site === x.id ? raw(' selected') : ''}>${x.name}</option>`)}</select></label>
      <label class="field"><span>Status</span><select name="status" data-testid="actions-filter-status">${[['', 'All'], ['open', 'Open (incl. overdue)'], ['overdue', 'Overdue'], ['done', 'Done']].map(([v, l]) => h`<option value="${v}"${filters.status === v ? raw(' selected') : ''}>${l}</option>`)}</select></label>
      <label class="field"><span>&nbsp;</span><label><input type="checkbox" name="mine" value="1"${filters.mine ? raw(' checked') : ''} data-testid="actions-filter-mine"> Assigned to me</label></label>
      <label class="field"><button class="btn" data-testid="actions-filter-button">Filter</button></label>
    </form>
    <p class="muted">Today is ${fmtDate(today)}. Overdue and open actions come first, by site. Closing needs a note, and a photo for high-priority actions.</p>
    <table data-testid="actions-table"><thead><tr><th>No.</th><th>Action</th><th>Site</th><th>Priority</th><th>Assignee</th><th>Due</th><th>Status</th><th></th></tr></thead>
    <tbody>${groups.length ? groups.map((g) => h`<tr class="grp" data-testid="actions-group-${g.key}"><td colspan="8">${g.label} (${g.rows.length})</td></tr>${g.rows.map(row)}`)
    : h`<tr><td colspan="8" class="muted" data-testid="no-actions">No actions to show.</td></tr>`}</tbody></table>`,
  });
}

function actionPage(ctx, { a, source, history, peopleById, closedBy, assignees, error, keep, notice }) {
  const tz = ctx.tz;
  const who = (id) => (id && peopleById[id] ? peopleById[id].name : id ? 'Someone' : 'System');
  const evLabel = (e) => ({
    'action.created': 'Created', 'action.closed': 'Closed', 'action.assigned': `Assigned to ${who(e.data.to)}`, 'notification.queued': `Email to ${e.data.to_email}`,
  }[e.type] || e.type);
  return layout(ctx, {
    title: `${a.number} ${a.title}`, active: 'actions',
    body: h`<p class="noprint"><a href="/actions">← Actions</a></p>
    ${errorBox(error)}${noticeBox(notice)}
    <div class="card" data-testid="action-${a.number}">
      <div class="muted">${a.number} · ${a.site_name}</div>
      <h1 style="margin:2px 0 6px" data-testid="action-title">${a.title}</h1>
      <p>${priorityBadge(a)} ${actionBadges(a)}${repeatBadge(a)}</p>
      <p>Assigned to <b data-testid="action-assignee">${a.assignee_name}</b> · Due <b data-testid="action-due">${fmtDate(a.due_on)}</b>
        ${a.inspection_number ? h` · From ${a.can_see_inspection ? h`<a href="/inspections/${a.inspection_number}/report" data-testid="action-inspection-link">${a.inspection_number}</a>` : h`<span data-testid="action-inspection">${a.inspection_number}</span>`}` : ''}
        ${a.repeat_failure && a.previous_inspection ? h`<br><span class="muted">Repeat failure: this question also failed in ${a.previous_inspection}, the previous inspection at ${a.site_name}.</span>` : ''}</p>
    </div>
    ${source && source.q ? h`<div class="card" data-testid="action-source"><h2 style="margin-top:0">Failed answer</h2>
      <div><b>${source.q.text}</b>: <span data-testid="action-source-answer">${source.answerText}</span></div>
      ${source.ans && source.ans.note ? h`<div class="muted">Note: ${source.ans.note}</div>` : ''}
      ${photoStrip(source.insp.number, source.ans && source.ans.photos, { qid: 'source' })}</div>` : ''}
    ${a.status === 'done' ? h`<div class="card" data-testid="action-done"><h2 style="margin-top:0">Fixed</h2>
      <p>Closed ${fmtDateTime(a.done_at, tz)}${closedBy ? ` by ${who(closedBy)}` : ''}</p>
      <p data-testid="action-done-note">${a.done_note}</p>
      ${a.done_photos && a.done_photos.length ? h`<div class="photos" data-testid="action-done-photos">${a.done_photos.map((p) => h`<figure data-testid="photo-${p.id}"><a href="/actions/${a.number}/photos/${p.id}" target="_blank"><img src="/actions/${a.number}/photos/${p.id}" alt="${p.name}" loading="lazy"></a></figure>`)}</div>` : ''}</div>` : ''}
    ${a.can_close ? h`<div class="card noprint"><h2 style="margin-top:0">Close this action</h2>${closeForm(a, { from: 'action', keep })}</div>` : ''}
    ${a.status === 'open' && !a.can_close ? h`<p class="muted" data-testid="close-not-allowed">Admins and ${a.site_name}'s manager can close this action.</p>` : ''}
    ${a.can_assign ? h`<div class="card noprint"><h2 style="margin-top:0">Assign</h2>
      <form method="post" action="/actions/${a.number}/assign" class="row">
        <label class="field"><span>Assignee</span><select name="assignee_id" data-testid="assign-select-${a.number}">${assignees.map((p) => h`<option value="${p.id}"${p.id === a.assignee_id ? raw(' selected') : ''}>${p.name} (${p.role})</option>`)}</select></label>
        <label class="field"><button class="btn" data-testid="assign-submit-${a.number}">Assign</button></label></form></div>` : ''}
    <h2>History</h2>
    <div class="card" data-testid="action-history">${history.length ? h`<ul style="margin:0;padding-left:18px">${history.map((e) => h`<li>${fmtShortDateTime(e.at, tz)} · ${evLabel(e)}${e.type.startsWith('notification') ? '' : ` · ${who(e.actor)}`}</li>`)}</ul>` : h`<span class="muted">No recorded history (created before this app's records).</span>`}</div>`,
  });
}

// ---------------------------------------------------------------- outbox (admin)
const KIND_LABEL = {
  action_created: 'Action created', action_due_today: 'Action due today', action_overdue: 'Action overdue',
  inspection_missed: 'Inspection missed', repeat_failure: 'Repeat failure',
};
function outboxPage(ctx, { list, total, filters, provider }) {
  const tz = ctx.tz;
  return layout(ctx, {
    title: 'Outbox', active: 'outbox',
    body: h`<h1>Outbox</h1>
    <p class="muted" data-testid="outbox-provider">${provider ? `Emails are sent with ${provider}.` : 'No email provider is configured, so emails are logged here and not sent.'}</p>
    <form method="get" action="/outbox" class="row noprint" style="margin-bottom:10px">
      <label class="field"><span>Kind</span><select name="kind" data-testid="outbox-filter-kind"><option value="">All</option>${Object.entries(KIND_LABEL).map(([k, l]) => h`<option value="${k}"${filters.kind === k ? raw(' selected') : ''}>${l}</option>`)}</select></label>
      <label class="field"><span>Status</span><select name="status" data-testid="outbox-filter-status"><option value="">All</option>${['queued', 'sent', 'failed', 'logged'].map((k) => h`<option value="${k}"${filters.status === k ? raw(' selected') : ''}>${STATUS_LABEL[k]}</option>`)}</select></label>
      <label class="field"><span>To</span><input type="email" name="to" value="${filters.to}" data-testid="outbox-filter-to"></label>
      <label class="field"><button class="btn" data-testid="outbox-filter-button">Filter</button></label>
    </form>
    <table data-testid="outbox-table"><thead><tr><th>No.</th><th>When</th><th>Kind</th><th>To</th><th>Subject</th><th>Status</th></tr></thead><tbody>
    ${list.length ? list.map((n) => h`<tr data-testid="outbox-row-${n.id}" data-kind="${n.kind}" data-to="${n.to_email}" data-status="${n.status}">
      <td style="white-space:nowrap">${n.id}</td><td>${n.queued_at ? fmtShortDateTime(n.queued_at, tz) : '—'}</td>
      <td data-testid="outbox-kind-${n.id}">${KIND_LABEL[n.kind] || n.kind}</td>
      <td data-testid="outbox-to-${n.id}">${n.to_email}</td>
      <td><details><summary data-testid="outbox-subject-${n.id}">${n.subject}</summary><pre class="mail" data-testid="outbox-body-${n.id}">${n.body}</pre></details></td>
      <td>${badge(n.status, `outbox-status-${n.id}`)}${n.error ? h`<div class="muted" data-testid="outbox-error-${n.id}">${n.error}</div>` : ''}</td></tr>`)
    : h`<tr><td colspan="6" class="muted" data-testid="no-outbox">No emails yet.</td></tr>`}
    </tbody></table>${total > list.length ? h`<p class="muted">Showing the ${list.length} most recent of ${total}.</p>` : ''}`,
  });
}

// ---------------------------------------------------------------- templates
function templatesPage(ctx, { items, error, notice }) {
  return layout(ctx, {
    title: 'Templates', active: 'templates',
    body: h`<h1>Templates</h1>${errorBox(error)}${noticeBox(notice)}
    <table data-testid="templates-table"><thead><tr><th>Name</th><th>Current version</th><th>Status</th><th>Questions</th><th>Draft</th></tr></thead><tbody>
    ${items.map((t) => h`<tr data-testid="template-row-${t.id}">
      <td><a href="/templates/${t.id}" data-testid="template-link-${t.id}">${t.name}</a></td>
      <td data-testid="template-version-${t.id}">${t.current ? `v${t.current.version}` : '—'}</td>
      <td>${badge(t.status, `template-status-${t.id}`)}</td>
      <td>${t.current ? engine.questionsOf(t.current.sections).length : '—'}</td>
      <td>${t.draft ? h`<a href="/templates/${t.id}/draft">Draft v${t.draft.version}</a>` : ''}</td></tr>`)}
    </tbody></table>
    <div class="card" style="margin-top:14px"><h2 style="margin-top:0">New template</h2>
      <form method="post" action="/templates" class="row"><label class="field"><span>Name</span><input type="text" name="name" required data-testid="new-template-name"></label>
      <label class="field"><button class="btn primary" data-testid="new-template-button">Create draft</button></label></form></div>`,
  });
}

function templatePage(ctx, { id, versions, current, draft, status, error, notice }) {
  const name = (current || draft || versions[0]).name;
  return layout(ctx, {
    title: name, active: 'templates',
    body: h`<p><a href="/templates">← Templates</a></p><h1>${name}</h1>${errorBox(error)}${noticeBox(notice)}
    <div class="card"><p>Status ${badge(status, 'template-status')} · Current version: <b data-testid="template-current-version">${current ? current.version : '—'}</b></p>
      <div class="row">
        ${draft ? h`<a class="btn primary" href="/templates/${id}/draft" data-testid="open-draft">Continue editing draft v${draft.version}</a>`
    : h`<form method="post" action="/templates/${id}/edit"><button class="btn primary" data-testid="edit-template">Edit (creates draft v${versions[0].version + 1})</button></form>`}
        ${current ? h`<form method="post" action="/templates/${id}/archive"><button class="btn danger" data-testid="archive-template">Archive template</button></form>` : ''}
        ${!current && !draft ? h`<form method="post" action="/templates/${id}/restore"><button class="btn" data-testid="restore-template">Restore latest version</button></form>` : ''}
      </div></div>
    <h2>Versions</h2>
    <table data-testid="versions-table"><thead><tr><th>Version</th><th>Status</th><th>Questions</th><th>Inspections</th></tr></thead><tbody>
    ${versions.map((v) => h`<tr data-testid="version-row-${v.version}"><td><a href="/templates/${id}/v/${v.version}" data-testid="version-link-${v.version}">Version ${v.version}</a></td><td>${badge(v.status, `version-status-${v.version}`)}</td><td>${engine.questionsOf(v.sections).length}</td><td>${v.inspectionCount}</td></tr>`)}
    </tbody></table>`,
  });
}

function templateVersionPage(ctx, { tpl }) {
  return layout(ctx, {
    title: `${tpl.name} v${tpl.version}`, active: 'templates',
    body: h`<p><a href="/templates/${tpl.id}">← ${tpl.name}</a></p><h1>${tpl.name} <span class="muted">version ${tpl.version}</span> ${badge(tpl.status, 'version-status')}</h1>
    ${tpl.sections.map((s, i) => h`<div class="card" data-testid="version-section-${i}"><h2 style="margin-top:0">${i + 1}. ${s.title}</h2>
      <table><thead><tr><th>Question</th><th>Type</th><th>Weight</th><th>Rules</th></tr></thead><tbody>
      ${s.questions.map((q) => h`<tr data-testid="version-question-${q.id}"><td>${q.text}</td><td>${engine.KIND_LABELS[q.kind]}</td><td>${engine.isScorable(q) ? engine.weightOf(q) : '—'}</td>
      <td class="muted">${[rangeText(q), q.high_priority ? 'High priority' : '', q.photo_required_on_fail ? 'Photo required on fail' : ''].filter(Boolean).join(' · ')}</td></tr>`)}
      </tbody></table></div>`)}`,
  });
}

function templateEditor(ctx, { id, draft, errors, notice }) {
  const sections = draft.sections;
  const kindOpts = (k) => engine.KINDS.map((x) => h`<option value="${x}"${x === k ? raw(' selected') : ''}>${engine.KIND_LABELS[x]}</option>`);
  return layout(ctx, {
    title: `Edit ${draft.name}`, active: 'templates',
    body: h`<p><a href="/templates/${id}">← ${draft.name}</a></p>
    <h1>Editing ${draft.name} <span class="muted">draft version ${draft.version}</span></h1>
    ${errors && errors.length ? errorBox(errors) : ''}${noticeBox(notice)}
    <p class="muted">Inspections already started keep the version they used. Publishing creates version ${draft.version}.</p>
    <form method="post" action="/templates/${id}/draft" data-testid="template-editor">
      <button name="op" value="save" class="offscreen" tabindex="-1" aria-hidden="true">Save</button>
      <input type="hidden" name="sections_count" value="${sections.length}">
      <label class="field"><span>Template name</span><input type="text" name="name" value="${draft.name}" data-testid="template-name" style="width:100%"></label>
      ${sections.map((s, i) => h`<fieldset class="card" data-testid="section-${i}">
        <label class="field"><span>Section ${i + 1} title</span><input type="text" name="s${i}_title" value="${s.title}" data-testid="section-title-${i}" style="width:100%"></label>
        <input type="hidden" name="s${i}_count" value="${s.questions.length}">
        ${s.questions.map((q, j) => h`<div class="qedit" data-testid="question-row-${i}-${j}">
          <input type="hidden" name="s${i}_q${j}_id" value="${q.id}">
          <label class="field"><span>Question ${j + 1}</span><input type="text" name="s${i}_q${j}_text" value="${q.text}" data-testid="question-text-${i}-${j}" style="width:100%"></label>
          <div class="row">
            <label class="field"><span>Type</span><select name="s${i}_q${j}_kind" data-testid="question-kind-${i}-${j}">${kindOpts(q.kind)}</select></label>
            <label class="field"><span>Weight</span><input type="number" step="any" min="0" name="s${i}_q${j}_weight" value="${q.weight ?? 1}" style="width:80px" data-testid="question-weight-${i}-${j}"></label>
            <label class="field"><span>Min (number)</span><input type="number" step="any" name="s${i}_q${j}_min" value="${q.min ?? ''}" style="width:90px" data-testid="question-min-${i}-${j}"></label>
            <label class="field"><span>Max (number)</span><input type="number" step="any" name="s${i}_q${j}_max" value="${q.max ?? ''}" style="width:90px" data-testid="question-max-${i}-${j}"></label>
            <label class="field"><input type="checkbox" name="s${i}_q${j}_photo" value="1"${q.photo_required_on_fail ? raw(' checked') : ''} data-testid="question-photo-${i}-${j}"> Photo required on fail</label>
            <label class="field"><input type="checkbox" name="s${i}_q${j}_high" value="1"${q.high_priority ? raw(' checked') : ''} data-testid="question-high-${i}-${j}"> High priority</label>
            <label class="field"><button name="op" value="remove_question:${i}:${j}" class="btn small danger" data-testid="remove-question-${i}-${j}">Remove</button></label>
          </div></div>`)}
        <div class="row"><button name="op" value="add_question:${i}" class="btn small" data-testid="add-question-${i}">Add question</button>
        <button name="op" value="remove_section:${i}" class="btn small danger" data-testid="remove-section-${i}">Remove section</button></div>
      </fieldset>`)}
      <p><button name="op" value="add_section" class="btn" data-testid="add-section">Add section</button></p>
      <div class="row"><button name="op" value="save" class="btn" data-testid="save-draft">Save draft</button>
      <button name="op" value="publish" class="btn primary" data-testid="publish-draft">Publish version ${draft.version}</button></div>
    </form>
    <form method="post" action="/templates/${id}/discard" style="margin-top:12px"><button class="btn danger small" data-testid="discard-draft">Discard draft</button></form>`,
  });
}

// ---------------------------------------------------------------- sites
// Section 9, screen 5: each site's latest scores, 6-month trend, open actions and repeat failures.
const scoreClass = (p) => (p === null || p === undefined ? '' : p >= 90 ? 's-good' : p >= 75 ? 's-mid' : 's-bad');
function monthLabel(ym, i) {
  const [y, m] = ym.split('-').map(Number);
  return `${MONTHS_SHORT[m - 1]}${i === 0 || m === 1 ? ` ${y}` : ''}`;
}
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function trendCell(siteId, tid, month, c) {
  const tid2 = `trend-${siteId}-${tid}-${month}`;
  if (!c) return h`<td class="trend-cell" data-testid="${tid2}" data-score="" data-completed="0" data-missed="0"><span class="muted">—</span></td>`;
  return h`<td class="trend-cell" data-testid="${tid2}" data-score="${c.score === null ? '' : c.score}" data-completed="${c.completed}" data-missed="${c.missed}">
    <b class="${scoreClass(c.score)}">${scoreText(c.score)}</b>
    ${c.score !== null ? h`<span class="tbar" aria-hidden="true"><i class="${scoreClass(c.score)}" style="width:${Math.max(2, Math.min(100, c.score))}%"></i></span>` : ''}
    <span class="muted tsmall">${c.completed} done${c.missed ? h` · <span class="miss">${c.missed} missed</span>` : ''}</span></td>`;
}

function sitesPage(ctx, { report, peopleById, managers, canManage, canExport, error, notice }) {
  const tz = ctx.tz;
  const { months, templates } = report;
  const inspector = ctx.user && ctx.user.role === 'inspector';
  const tname = (tid) => report.templateNames[tid] || tid;
  const summaryRow = (r) => {
    const s = r.site;
    return h`<tr data-testid="site-row-${s.id}" data-site="${s.id}" data-open-actions="${r.open_actions}" data-overdue-actions="${r.overdue_actions}" data-repeat-failures="${r.repeat_failures.length}">
      <td><a href="#site-${s.id}" data-testid="site-name-${s.id}"><b>${s.name}</b></a><div class="muted">${s.address}</div></td>
      <td data-testid="site-manager-${s.id}">${peopleById[s.manager_id] ? peopleById[s.manager_id].name : '—'}</td>
      ${templates.map((t) => {
    const l = r.latest[t.id];
    return l ? h`<td data-testid="site-latest-${s.id}-${t.id}" data-score="${l.score === null ? '' : l.score}" data-inspection="${l.number}"><b class="big-score ${scoreClass(l.score)}">${scoreText(l.score)}</b>
          <div class="muted tsmall"><a href="/inspections/${l.number}/report" data-testid="site-latest-link-${s.id}-${t.id}">${l.number}</a> · ${fmtDateShort(l.date)}</div></td>`
      : h`<td data-testid="site-latest-${s.id}-${t.id}" data-score=""><span class="muted">—</span></td>`;
  })}
      <td><a href="/actions?site=${s.id}&amp;status=open" data-testid="site-open-actions-${s.id}" data-count="${r.open_actions}"><b>${r.open_actions}</b></a>${r.overdue_actions ? h` <span class="badge b-overdue" data-testid="site-overdue-actions-${s.id}" data-count="${r.overdue_actions}">${r.overdue_actions} overdue</span>` : ''}</td>
      <td><a href="#repeat-${s.id}" data-testid="site-repeat-count-${s.id}" data-count="${r.repeat_failures.length}">${r.repeat_failures.length}</a></td>
      ${canManage ? h`<td class="noprint"><a class="btn small" href="/sites/${s.id}/edit" data-testid="edit-site-${s.id}">Edit</a></td>` : ''}
    </tr>`;
  };
  const card = (r) => {
    const s = r.site;
    return h`<section class="card" id="site-${s.id}" data-testid="site-card-${s.id}" data-site="${s.id}" data-open-actions="${r.open_actions}" data-repeat-failures="${r.repeat_failures.length}">
      <div class="row" style="justify-content:space-between;align-items:center">
        <h2 style="margin:0">${s.name}</h2>
        <div class="noprint row" style="gap:6px">
          <a class="btn small" href="/actions?site=${s.id}&amp;status=open" data-testid="site-actions-link-${s.id}">Open actions (${r.open_actions})</a>
          ${canExport ? h`<a class="btn small" href="/export?site=${s.id}&amp;from=${months[0]}-01&amp;to=${report.today}" data-testid="site-export-link-${s.id}">Export CSV</a>` : ''}
        </div>
      </div>
      <p class="muted" style="margin:4px 0 10px">${s.address}${s.address ? ' · ' : ''}Manager: ${peopleById[s.manager_id] ? peopleById[s.manager_id].name : '—'}</p>
      <h3>Score trend, last ${months.length} months</h3>
      ${r.template_ids.length ? h`<div class="scroll" data-scroll-end><table class="trend" data-testid="trend-table-${s.id}"><thead><tr><th>Template</th><th>Latest</th>${months.map((m, i) => h`<th>${monthLabel(m, i)}</th>`)}<th>Change</th></tr></thead><tbody>
        ${r.template_ids.map((tid) => {
    const l = r.latest[tid];
    const ch = r.change[tid];
    return h`<tr data-testid="trend-row-${s.id}-${tid}">
          <td><b>${tname(tid)}</b></td>
          <td data-testid="trend-latest-${s.id}-${tid}" data-score="${l && l.score !== null ? l.score : ''}">${l ? h`<b class="${scoreClass(l.score)}">${scoreText(l.score)}</b><div class="muted tsmall"><a href="/inspections/${l.number}/report">${l.number}</a></div>` : h`<span class="muted">—</span>`}</td>
          ${months.map((m) => trendCell(s.id, tid, m, r.trend[tid] && r.trend[tid][m]))}
          <td data-testid="trend-change-${s.id}-${tid}" data-change="${ch === null ? '' : ch}">${ch === null ? h`<span class="muted">—</span>` : ch > 0 ? h`<span class="s-good">▲ +${ch}</span>` : ch < 0 ? h`<span class="s-bad">▼ ${ch}</span>` : h`<span class="muted">no change</span>`}</td>
        </tr>`;
  })}</tbody></table></div>
        <p class="muted tsmall">Each month shows the average score of the inspections completed that month, how many were done, and how many were missed.</p>`
    : h`<p class="muted" data-testid="no-trend-${s.id}">No completed inspections yet.</p>`}
      <h3 id="repeat-${s.id}">Repeat failures, last ${months.length} months</h3>
      ${r.repeat_failures.length ? h`<ul class="repeat-list" data-testid="repeat-failures-${s.id}">${r.repeat_failures.map((g) => h`<li data-testid="repeat-failure-${s.id}-${g.template_id}-${g.question_id}" data-count="${g.count}" data-still-failing="${g.still_failing ? '1' : '0'}">
          <span class="badge b-repeat">Repeat ×${g.count}</span> <b>${g.question}</b> <span class="muted">(${g.template})</span>
          <div class="tsmall">Last in <a href="/inspections/${g.last_number}/report" data-testid="repeat-failure-last-${s.id}-${g.template_id}-${g.question_id}">${g.last_number}</a> on ${fmtDateShort(g.last_date)}${g.occurrences[0].previous ? `, after failing in ${g.occurrences[0].previous}` : ''}.
            ${g.still_failing ? h`<span class="badge b-failed" data-testid="repeat-failure-status-${s.id}-${g.template_id}-${g.question_id}">Still failing</span>` : h`<span class="badge b-pass" data-testid="repeat-failure-status-${s.id}-${g.template_id}-${g.question_id}">Passed${g.latest_number ? ` in ${g.latest_number}` : ''}</span>`}
            ${g.open_actions.length ? h` Open: ${g.open_actions.map((n, i) => h`${i ? ', ' : ''}<a href="/actions/${n}" data-testid="repeat-failure-action-${n}">${n}</a>`)}` : ''}
            ${g.count > 1 ? h`<div class="muted">Repeated in ${g.occurrences.map((o) => o.number).join(', ')}.</div>` : ''}</div></li>`)}</ul>`
    : h`<p class="muted" data-testid="no-repeat-failures-${s.id}">No repeat failures in the last ${months.length} months.</p>`}
    </section>`;
  };
  return layout(ctx, {
    title: 'Sites', active: 'sites',
    body: h`<h1>Sites</h1>${errorBox(error)}${noticeBox(notice)}
    <p class="muted" data-testid="sites-explainer">Latest score per template, open actions and repeat failures (a question that also failed in the previous completed inspection from the same template at the site). Today is ${fmtDate(report.today)}.${inspector ? ' Scores come from your own inspections, and actions are the ones assigned to you.' : ''}</p>
    <div class="scroll"><table data-testid="sites-table"><thead><tr><th>Site</th><th>Manager</th>${templates.map((t) => h`<th data-testid="sites-template-${t.id}">Latest: ${t.name}</th>`)}<th>Open actions</th><th>Repeat failures</th>${canManage ? h`<th></th>` : ''}</tr></thead><tbody>
    ${report.sites.length ? report.sites.map(summaryRow) : h`<tr><td colspan="${4 + templates.length + (canManage ? 1 : 0)}" class="muted" data-testid="no-sites">No sites to show.</td></tr>`}
    </tbody></table></div>
    ${report.sites.map(card)}
    ${canManage ? h`<div class="card noprint" style="margin-top:14px"><h2 style="margin-top:0">Add site</h2>
      <form method="post" action="/sites" class="row">
        <label class="field"><span>Name</span><input type="text" name="name" required data-testid="new-site-name"></label>
        <label class="field"><span>Address</span><input type="text" name="address" data-testid="new-site-address"></label>
        <label class="field"><span>Manager</span><select name="manager_id" data-testid="new-site-manager">${managers.map((m) => h`<option value="${m.id}">${m.name}</option>`)}</select></label>
        <label class="field"><button class="btn primary" data-testid="new-site-button">Add site</button></label></form></div>` : ''}`,
  });
}

// Section 12: CSV export (admins and managers).
function exportPage(ctx, { f, sites, error, counts, inspectionColumns, actionColumns }) {
  return layout(ctx, {
    title: 'Export', active: 'export',
    body: h`<h1>Export</h1>${errorBox(error)}
    <p class="muted">Download inspections or corrective actions as CSV for a site and a date range (company time, both days included). Inspections are dated by completion, or by their due date when not completed; actions by the day they were raised.</p>
    <form method="get" action="/export" class="card" data-testid="export-form">
      <div class="row">
        <label class="field"><span>Site</span><select name="site" data-testid="export-site"><option value="">All my sites</option>${sites.map((x) => h`<option value="${x.id}"${f.site === x.id ? raw(' selected') : ''}>${x.name}</option>`)}</select></label>
        <label class="field"><span>From</span><input type="date" name="from" value="${f.from}" data-testid="export-from"></label>
        <label class="field"><span>To</span><input type="date" name="to" value="${f.to}" data-testid="export-to"></label>
      </div>
      <div class="row">
        <button class="btn primary" formaction="/export/inspections.csv" data-testid="export-inspections-button">Download inspections CSV</button>
        <button class="btn primary" formaction="/export/actions.csv" data-testid="export-actions-button">Download actions CSV</button>
        <button class="btn" data-testid="export-preview-button">Update counts</button>
      </div>
      ${counts ? h`<p data-testid="export-counts" style="margin:10px 0 0">With these filters: <b data-testid="export-count-inspections">${counts.inspections}</b> inspection${counts.inspections === 1 ? '' : 's'} and <b data-testid="export-count-actions">${counts.actions}</b> action${counts.actions === 1 ? '' : 's'}.</p>` : ''}
    </form>
    <div class="card"><h2 style="margin-top:0">Columns</h2>
      <p><b>Inspections:</b> <span data-testid="export-columns-inspections">${inspectionColumns.join(', ')}</span></p>
      <p><b>Actions:</b> <span data-testid="export-columns-actions">${actionColumns.join(', ')}</span></p>
      <p class="muted tsmall">Scores and failed counts are filled in for completed inspections only. "Repeat" means the question also failed in the previous completed inspection from the same template at the site.</p>
    </div>`,
  });
}

function siteEditPage(ctx, { site, managers, error }) {
  return layout(ctx, {
    title: `Edit ${site.name}`, active: 'sites',
    body: h`<p><a href="/sites">← Sites</a></p><h1>Edit ${site.name}</h1>${errorBox(error)}
    <form method="post" action="/sites/${site.id}" class="card">
      <label class="field"><span>Name</span><input type="text" name="name" value="${site.name}" data-testid="site-name"></label>
      <label class="field"><span>Address</span><input type="text" name="address" value="${site.address}" data-testid="site-address" style="width:100%"></label>
      <label class="field"><span>Manager</span><select name="manager_id" data-testid="site-manager">${managers.map((m) => h`<option value="${m.id}"${m.id === site.manager_id ? raw(' selected') : ''}>${m.name}</option>`)}</select></label>
      <p class="muted">Changing the manager reassigns this site's open actions to the new manager.</p>
      <button class="btn primary" data-testid="save-site">Save</button>
    </form>
    <form method="post" action="/sites/${site.id}/remove"><button class="btn danger" data-testid="remove-site">Remove site</button></form>`,
  });
}

// ---------------------------------------------------------------- people
function peoplePage(ctx, { people, sitesById, sites, error, notice }) {
  return layout(ctx, {
    title: 'People', active: 'people',
    body: h`<h1>People</h1>${errorBox(error)}${noticeBox(notice)}
    <table data-testid="people-table"><thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Sites</th><th>Status</th><th></th></tr></thead><tbody>
    ${people.map((p) => h`<tr data-testid="person-row-${p.id}" data-email="${p.email}"><td>${p.name}</td><td>${p.email}</td><td data-testid="person-role-${p.id}">${p.role}</td>
      <td>${p.role === 'admin' ? 'All sites' : p.site_ids.map((id) => (sitesById[id] ? sitesById[id].name : null)).filter(Boolean).join(', ')}</td>
      <td>${p.active ? h`<span class="badge b-completed" data-testid="person-active-${p.id}">Active</span>` : h`<span class="badge b-inactive" data-testid="person-active-${p.id}">Inactive</span>`}</td>
      <td><a class="btn small" href="/people/${p.id}/edit" data-testid="edit-person-${p.id}">Edit</a></td></tr>`)}
    </tbody></table>
    <div class="card" style="margin-top:14px"><h2 style="margin-top:0">Add person</h2>${personForm({ action: '/people', p: { name: '', email: '', role: 'inspector', site_ids: [], active: true }, sites, button: 'Add person', testPrefix: 'new-person' })}</div>`,
  });
}

function personForm({ action, p, sites, button, testPrefix }) {
  return h`<form method="post" action="${action}">
    <div class="row">
      <label class="field"><span>Name</span><input type="text" name="name" value="${p.name}" data-testid="${testPrefix}-name"></label>
      <label class="field"><span>Email</span><input type="email" name="email" value="${p.email}" data-testid="${testPrefix}-email"></label>
      <label class="field"><span>Role</span><select name="role" data-testid="${testPrefix}-role">${['admin', 'manager', 'inspector'].map((r) => h`<option value="${r}"${p.role === r ? raw(' selected') : ''}>${r}</option>`)}</select></label>
    </div>
    <div class="field"><span class="muted">Sites (inspectors work at these; managers manage these)</span><div class="row">${sites.map((s) => h`<label><input type="checkbox" name="site_ids" value="${s.id}"${p.site_ids.includes(s.id) ? raw(' checked') : ''} data-testid="${testPrefix}-site-${s.id}"> ${s.name}</label>`)}</div></div>
    <label class="field"><input type="checkbox" name="active" value="1"${p.active ? raw(' checked') : ''} data-testid="${testPrefix}-active"> Active</label>
    <button class="btn primary" data-testid="${testPrefix}-save">${button}</button>
  </form>`;
}

function personEditPage(ctx, { p, sites, error }) {
  return layout(ctx, {
    title: `Edit ${p.name}`, active: 'people',
    body: h`<p><a href="/people">← People</a></p><h1>Edit ${p.name}</h1>${errorBox(error)}
    <div class="card">${personForm({ action: `/people/${p.id}`, p, sites, button: 'Save', testPrefix: 'person' })}</div>`,
  });
}

function settingsPage(ctx, { s, error, notice }) {
  return layout(ctx, {
    title: 'Settings', active: 'settings',
    body: h`<h1>Settings</h1>${errorBox(error)}${noticeBox(notice)}
    <form method="post" action="/settings" class="card">
      <label class="field"><span>Company name</span><input type="text" name="company_name" value="${s.company_name}" data-testid="settings-company"></label>
      <label class="field"><span>Time zone (IANA name)</span><input type="text" name="time_zone" value="${s.time_zone}" data-testid="settings-timezone"></label>
      <label class="field"><span>Days to fix high-priority actions</span><input type="number" min="0" max="365" name="action_due_days_high" value="${s.action_due_days_high}" data-testid="settings-high-days"></label>
      <label class="field"><span>Days to fix other actions</span><input type="number" min="0" max="365" name="action_due_days_normal" value="${s.action_due_days_normal}" data-testid="settings-normal-days"></label>
      <button class="btn primary" data-testid="settings-save">Save settings</button>
    </form>`,
  });
}

// ---------------------------------------------------------------- Today (section 9, screen 1)
const TODAY_GROUP_LABEL = {
  overdue: 'Overdue from earlier days', due_today: 'Due today', in_progress: 'In progress', upcoming: 'Coming up (next 7 days)',
};
function startForm(startTemplates, startSites, from) {
  return startSites.length && startTemplates.length ? h`<form method="post" action="/inspections" class="row">
      ${from ? h`<input type="hidden" name="from" value="${from}">` : ''}
      <label class="field"><span>Template</span><select name="template_id" data-testid="start-template">${startTemplates.map((t) => h`<option value="${t.id}">${t.name} (v${t.version})</option>`)}</select></label>
      <label class="field"><span>Site</span><select name="site_id" data-testid="start-site">${startSites.map((s) => h`<option value="${s.id}">${s.name}</option>`)}</select></label>
      <label class="field"><button class="btn primary" data-testid="start-button">Start inspection</button></label>
    </form>` : h`<p class="muted">You aren't assigned to any site yet.</p>`;
}

function todayPage(ctx, { today, rows, actions, startTemplates, startSites, error, notice }) {
  const tz = ctx.tz;
  const groups = ['overdue', 'due_today', 'in_progress', 'upcoming'].map((key) => ({ key, rows: rows.filter((r) => r.group === key) })).filter((g) => g.rows.length);
  const dueToday = rows.filter((r) => r.group === 'due_today').length;
  const overdue = rows.filter((r) => r.overdue && r.group !== 'upcoming' && r.group !== 'in_progress').length;
  const item = (r) => {
    const n = r.insp.number;
    const state = r.insp.status === 'in_progress' ? 'in_progress' : r.overdue ? 'overdue' : r.group === 'upcoming' ? 'upcoming' : 'due';
    const dueText = r.insp.due_at
      ? (r.group === 'due_today' ? `Due today at ${localTimeStr(new Date(r.insp.due_at), tz)}` : `Due ${fmtDateTime(r.insp.due_at, tz)}`)
      : `Started ${fmtShortDateTime(r.insp.started_at, tz)}`;
    return h`<li class="today-item ${r.overdue && r.group !== 'upcoming' ? 'overdue' : ''}" data-testid="today-inspection-${n}" data-site="${r.insp.site_id}" data-status="${r.insp.status}" data-group="${r.group}" data-overdue="${r.overdue ? '1' : '0'}">
      <div class="what">
        <a href="/inspections/${n}" data-testid="today-inspection-link-${n}"><b data-testid="today-inspection-template-${n}">${r.templateName}</b></a> at <b data-testid="today-inspection-site-${n}">${r.siteName}</b>
        <div class="muted"><span data-testid="today-inspection-due-${n}">${dueText}</span> · ${n} · ${r.inspectorName}</div>
        ${r.overdue && r.missedAt && r.group !== 'upcoming' ? h`<div class="muted" data-testid="today-inspection-missed-at-${n}">Becomes missed at ${fmtShortDateTime(r.missedAt, tz)}</div>` : ''}
      </div>
      <div>${badge(state === 'due' ? 'due' : state, `today-inspection-status-${n}`)}</div>
      <div class="acts">
        ${r.canStart ? h`<form method="post" action="/inspections/${n}/start"><button class="btn primary" data-testid="today-start-${n}">Start</button></form>` : ''}
        ${r.canContinue ? h`<a class="btn primary" href="/inspections/${n}" data-testid="today-continue-${n}">Continue</a>` : ''}
        ${r.canMarkClosed ? h`<form method="post" action="/inspections/${n}/site-closed"><input type="hidden" name="from" value="today"><button class="btn small" data-testid="today-site-closed-${n}" title="The site is closed that day: counts as neither completed nor missed">Site closed</button></form>` : ''}
      </div>
    </li>`;
  };
  const actionItem = (a) => h`<li class="today-item ${a.overdue ? 'overdue' : ''}" data-testid="today-action-${a.number}" data-site="${a.site_id}" data-overdue="${a.overdue ? '1' : '0'}">
      <div class="what"><a href="/actions/${a.number}" data-testid="today-action-link-${a.number}"><b>${a.title}</b></a> at ${a.site_name}${repeatBadge(a)}
        <div class="muted">${a.number} · due <span data-testid="today-action-due-${a.number}">${fmtDate(a.due_on)}</span></div></div>
      <div>${priorityBadge(a)} ${a.overdue ? badge('overdue', `today-action-overdue-${a.number}`) : a.due_today ? badge('due_today', `today-action-due-today-${a.number}`) : badge('open', `today-action-status-${a.number}`)}</div>
    </li>`;
  return layout(ctx, {
    title: 'Today', active: 'today',
    body: h`<h1>Today <span class="muted" style="font-size:16px;font-weight:400" data-testid="today-date">${fmtDate(today)}</span></h1>
    ${errorBox(error)}${noticeBox(notice)}
    <p class="muted" data-testid="today-summary">${dueToday} inspection${dueToday === 1 ? '' : 's'} due today${overdue ? ` (${overdue} past ${overdue === 1 ? 'its' : 'their'} due time and not yet done)` : ''} · ${actions.length} open action${actions.length === 1 ? '' : 's'} assigned to you</p>
    <h2>Inspections at my sites</h2>
    <div data-testid="today-inspections">
    ${groups.length ? groups.map((g) => h`<h3 class="muted" style="margin:12px 0 6px;font-size:14px;text-transform:uppercase;letter-spacing:.03em" data-testid="today-group-${g.key}">${TODAY_GROUP_LABEL[g.key]} (${g.rows.length})</h3>
      <ul class="today-list">${g.rows.map(item)}</ul>`)
    : h`<p class="muted" data-testid="no-today-inspections">Nothing due today and nothing overdue.</p>`}
    </div>
    <h2>My open actions</h2>
    <div data-testid="today-actions">
    ${actions.length ? h`<ul class="today-list">${actions.map(actionItem)}</ul>` : h`<p class="muted" data-testid="no-today-actions">No open actions assigned to you.</p>`}
    </div>
    <div class="card" data-testid="start-inspection" style="margin-top:16px">
      <h2 style="margin-top:0">Start inspection</h2>
      ${startForm(startTemplates, startSites, 'today')}
      <p class="muted" style="margin-bottom:0">Extra inspections can always be started by hand. To fulfil a scheduled one, use its Start button above.</p>
    </div>`,
  });
}

// ---------------------------------------------------------------- Schedules (section 7, screen 6)
function scheduleForm({ action, sch, choices, button, testPrefix }) {
  const v = sch || { every: 'daily', due_time: '09:00', active: true, weekday: 1, day_of_month: 1 };
  const sel = (a, b) => (String(a) === String(b) ? raw(' selected') : '');
  return h`<form method="post" action="${action}">
    <div class="row">
      <label class="field"><span>Template</span><select name="template_id" data-testid="${testPrefix}-template">${choices.templates.map((t) => h`<option value="${t.id}"${sel(t.id, v.template_id)}>${t.name}${t.unpublished ? ' (not published)' : ''}</option>`)}</select></label>
      <label class="field"><span>Site</span><select name="site_id" data-testid="${testPrefix}-site">${choices.sites.map((x) => h`<option value="${x.id}"${sel(x.id, v.site_id)}>${x.name}</option>`)}</select></label>
      <label class="field"><span>Assigned to</span><select name="assignee_id" data-testid="${testPrefix}-assignee">${choices.people.map((p) => h`<option value="${p.id}"${sel(p.id, v.assignee_id)}>${p.name} (${p.role})</option>`)}</select></label>
    </div>
    <div class="row">
      <label class="field"><span>Every</span><select name="every" data-testid="${testPrefix}-every">${S.EVERY.map((e) => h`<option value="${e}"${sel(e, v.every)}>${S.EVERY_LABEL[e]}</option>`)}</select></label>
      <label class="field"><span>Weekday (weekly)</span><select name="weekday" data-testid="${testPrefix}-weekday">${S.WEEKDAYS.map((d, i) => h`<option value="${i + 1}"${sel(i + 1, v.weekday || 1)}>${d}</option>`)}</select></label>
      <label class="field"><span>Day of month (monthly)</span><input type="number" min="1" max="31" name="day_of_month" value="${v.day_of_month || 1}" data-testid="${testPrefix}-day-of-month" style="width:90px"></label>
      <label class="field"><span>Due time</span><input type="text" name="due_time" value="${v.due_time}" pattern="[0-2]?[0-9]:[0-5][0-9]" placeholder="09:00" data-testid="${testPrefix}-due-time" style="width:90px"></label>
      <label class="field"><span>&nbsp;</span><label><input type="checkbox" name="active" value="1"${v.active ? raw(' checked') : ''} data-testid="${testPrefix}-active"> Active</label></label>
    </div>
    <p class="muted">Daily inspections are created at 00:00 on the day; weekly and monthly ones at 00:00 three days before. A monthly day of 29–31 falls on the last day of shorter months. An inspection not completed by its due time plus 12 hours becomes missed and the site manager is emailed.</p>
    <button class="btn primary" data-testid="${testPrefix}-save">${button}</button>
  </form>`;
}

function lastRunSummary(r) {
  if (!r) return h`<span data-testid="schedules-last-run">The hourly job hasn't run yet.</span>`;
  return h`<span data-testid="schedules-last-run">Last run ${fmtDateTime(r.ran_at, r.time_zone)} (${r.trigger}): ${r.created.length} created, ${r.missed.length} missed, ${r.reminders.length} reminder${r.reminders.length === 1 ? '' : 's'}, ${r.emails.length} email${r.emails.length === 1 ? '' : 's'}. <a href="/jobs/hourly">Details</a></span>`;
}

function schedulesPage(ctx, { rows, choices, lastRun, timerOn, error, notice, keep }) {
  const tz = ctx.tz;
  return layout(ctx, {
    title: 'Schedules', active: 'schedules',
    body: h`<h1>Schedules</h1>${errorBox(error)}${noticeBox(notice)}
    <div class="card row" style="justify-content:space-between;align-items:center">
      <div class="muted">${lastRunSummary(lastRun)}<br><span data-testid="schedules-timer">${timerOn ? 'The job runs automatically at the top of every hour.' : 'The automatic hourly timer is off on this server (development); use Run job now.'}</span></div>
      <form method="post" action="/jobs/hourly"><button class="btn primary" data-testid="run-job-button">Run job now</button></form>
    </div>
    <table data-testid="schedules-table"><thead><tr><th>Template</th><th>Site</th><th>When</th><th>Assigned to</th><th>Next due</th><th>Last created</th><th>Status</th><th></th></tr></thead><tbody>
    ${rows.length ? rows.map((r) => h`<tr data-testid="schedule-row-${r.id}" data-site="${r.site_id}" data-template="${r.template_id}" data-every="${r.every}" data-active="${r.active ? '1' : '0'}">
      <td data-testid="schedule-template-${r.id}">${r.template_name}</td>
      <td data-testid="schedule-site-${r.id}">${r.site_name}</td>
      <td data-testid="schedule-every-${r.id}">${r.description}</td>
      <td data-testid="schedule-assignee-${r.id}">${r.assignee_name}${r.problems.length ? h`<div class="qerr" data-testid="schedule-problem-${r.id}">${r.problems.map((p) => h`<div>${p}</div>`)}</div>` : ''}</td>
      <td data-testid="schedule-next-${r.id}">${r.next ? h`${fmtShortDateTime(r.next.due_at, tz)}<div class="muted">created ${fmtShortDateTime(r.next.create_at, tz)}</div>` : '—'}</td>
      <td data-testid="schedule-last-${r.id}">${r.last ? h`<a href="/inspections/${r.last.number}">${r.last.number}</a> ${badge(r.last.status, `schedule-last-status-${r.id}`)}<div class="muted">due ${fmtShortDateTime(r.last.due_at, tz)}</div>` : '—'}</td>
      <td>${badge(r.active ? 'active' : 'paused', `schedule-active-${r.id}`)}</td>
      <td><a class="btn small" href="/schedules/${r.id}/edit" data-testid="schedule-edit-${r.id}">Edit</a></td>
    </tr>`) : h`<tr><td colspan="8" class="muted" data-testid="no-schedules">No schedules yet.</td></tr>`}
    </tbody></table>
    <div class="card" style="margin-top:14px"><h2 style="margin-top:0">Add schedule</h2>
      ${scheduleForm({ action: '/schedules', sch: keep || null, choices, button: 'Add schedule', testPrefix: 'new-schedule' })}</div>`,
  });
}

function scheduleEditPage(ctx, { sch, choices, error }) {
  return layout(ctx, {
    title: 'Edit schedule', active: 'schedules',
    body: h`<p><a href="/schedules">← Schedules</a></p><h1>Edit schedule</h1>${errorBox(error)}
    <div class="card">${scheduleForm({ action: `/schedules/${sch.id}`, sch, choices, button: 'Save', testPrefix: 'schedule' })}
    <p class="muted">Changing the assignee also reassigns inspections this schedule has created that nobody has started. Pausing a schedule stops new inspections; ones already created stay.</p></div>`,
  });
}

// ---------------------------------------------------------------- hourly job result (R5)
function jobResultPage(ctx, { result, last }) {
  const r = result;
  if (!r) {
    return layout(ctx, { title: 'Hourly job', body: h`<h1>Hourly job</h1><p class="muted" data-testid="job-run-result" data-empty="1">The hourly job hasn't run yet.</p>` });
  }
  const tz = r.time_zone || ctx.tz;
  const nothing = !r.created.length && !r.missed.length && !r.reminders.length;
  return layout(ctx, {
    title: 'Hourly job', active: ctx.user && ctx.user.role === 'admin' ? 'schedules' : '',
    body: h`<h1>Hourly job ${last ? 'last run' : 'ran'}</h1>
    <div class="card jobsec" data-testid="job-run-result" data-created="${r.created.length}" data-missed="${r.missed.length}" data-reminders="${r.reminders.length}" data-emails="${r.emails.length}">
      <p><b>Ran at ${fmtDateTime(r.ran_at, tz)}</b> <span class="muted">(app time, ${tz}; trigger: ${r.trigger})</span></p>
      <p data-testid="job-summary">${r.created.length} inspection${r.created.length === 1 ? '' : 's'} created · ${r.missed.length} marked missed · ${r.reminders.length} action reminder${r.reminders.length === 1 ? '' : 's'} · ${r.emails.length} email${r.emails.length === 1 ? '' : 's'} written to the outbox</p>
      ${nothing ? h`<p class="muted" data-testid="job-nothing">Nothing to do: everything was already up to date.</p>` : ''}
      ${r.created.length ? h`<h2>Created</h2><ul>${r.created.map((c) => h`<li data-testid="job-created-${c.number}"><a href="/inspections/${c.number}">${c.number}</a> ${c.template} at ${c.site}, due ${fmtDateTime(c.due_at, tz)}</li>`)}</ul>` : ''}
      ${r.missed.length ? h`<h2>Marked missed</h2><ul>${r.missed.map((m) => h`<li data-testid="job-missed-${m.number}"><a href="/inspections/${m.number}">${m.number}</a> ${m.template} at ${m.site}, due ${fmtDateTime(m.due_at, tz)}${m.emailed_to ? ` · emailed ${m.emailed_to}` : ' · no active site manager to email'}</li>`)}</ul>` : ''}
      ${r.reminders.length ? h`<h2>Action reminders</h2><ul>${r.reminders.map((x) => h`<li data-testid="job-reminder-${x.kind}-${x.action}"><a href="/actions/${x.action}">${x.action}</a> ${x.title} at ${x.site}: ${x.kind === 'overdue' ? `overdue (due ${fmtDateShort(x.due_on)})` : 'due today'}${x.emailed_to ? ` · emailed ${x.emailed_to}` : ' · nobody to email'}</li>`)}</ul>` : ''}
      ${r.emails.length ? h`<h2>Emails</h2><ul>${r.emails.map((e) => h`<li data-testid="job-email-${e.id}">${e.id} to ${e.to}: ${e.subject}</li>`)}</ul>` : ''}
      ${r.skipped && r.skipped.length ? h`<h2>Skipped schedules</h2><ul>${r.skipped.map((x) => h`<li data-testid="job-skipped-${x.schedule_id}">${x.schedule_id}: ${x.reason}</li>`)}</ul>` : ''}
    </div>
    <p class="noprint"><a class="btn" href="/" data-testid="job-back-today">Today</a> ${ctx.user && ctx.user.role === 'admin' ? h`<a class="btn" href="/schedules">Schedules</a> <a class="btn" href="/outbox">Outbox</a>` : ''}</p>`,
  });
}

module.exports = {
  todayPage, schedulesPage, scheduleEditPage, jobResultPage, STATUS_LABEL,
  layout, errorPage, loginPage, inspectionsPage, inspectionScreen, scheduledPage, reportPage, templatesPage,
  templatePage, templateVersionPage, templateEditor, sitesPage, siteEditPage, peoplePage, personEditPage,
  settingsPage, answerText, errorBox, actionsPage, actionPage, outboxPage, exportPage,
};
