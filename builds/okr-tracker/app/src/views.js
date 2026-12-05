'use strict';
// Server-rendered screens.

const { html, raw } = require('./html');
const { formatValue, inputValue } = require('./engine');
const { WEEKDAYS, formatDateStr } = require('./time');
const { chartSvg, chartLegend } = require('./chart');

const CSS = `
*{box-sizing:border-box}
[hidden]{display:none!important}
body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;margin:0;color:#1d2433;background:#f6f7f9;line-height:1.45}
a{color:#1a56db}
header.top{background:#fff;border-bottom:1px solid #dde1e7;padding:.6rem 1.2rem;display:flex;flex-wrap:wrap;gap:1rem;align-items:center;justify-content:space-between}
header.top nav a{margin-right:1rem;font-weight:600;text-decoration:none}
header.top nav a[aria-current=page]{text-decoration:underline}
.brand{font-weight:700;margin-right:1.5rem}
main{max-width:1100px;margin:0 auto;padding:1rem 1.2rem 3rem}
.dev{background:#fff8db;border-bottom:1px solid #e9d98a;padding:.5rem 1.2rem;font-size:.9rem}
.dev form{display:inline-flex;gap:.35rem;align-items:center;margin:.2rem 1rem .2rem 0;flex-wrap:wrap}
.dev h2{font-size:.9rem;margin:0 1rem 0 0;display:inline}
.dev input[type=number]{width:4.5rem}
.flash{background:#e7f6ec;border:1px solid #9bd3ad;padding:.6rem .8rem;border-radius:6px;margin:.8rem 0}
.errors{background:#fdecec;border:1px solid #f0a8a8;padding:.6rem .8rem;border-radius:6px;margin:.8rem 0}
.errors ul{margin:.2rem 0 0 1.1rem;padding:0}
.card{background:#fff;border:1px solid #dde1e7;border-radius:8px;padding:1rem;margin:1rem 0}
.objective h3,.objective h4{margin:.1rem 0 .2rem}
.meta{color:#566074;font-size:.9rem;margin:.1rem 0 .5rem}
.bar{display:flex;align-items:center;gap:.6rem;margin:.4rem 0}
.bar .track{flex:1;max-width:340px;height:10px;background:#e6e9ef;border-radius:5px;overflow:hidden}
.bar .fill{height:100%;background:#2f7d4f}
.bar .pct{font-weight:700;min-width:3rem}
table{border-collapse:collapse;width:100%;font-size:.92rem}
th,td{text-align:left;padding:.4rem .5rem;border-top:1px solid #eceef2;vertical-align:top}
th{font-size:.8rem;color:#566074;text-transform:uppercase;letter-spacing:.03em}
.small{font-size:.82rem;color:#566074}
.badge{display:inline-block;padding:.05rem .45rem;border-radius:999px;font-size:.8rem;font-weight:600;background:#eef0f4}
.pace-ahead,.pace-done{background:#e2f3e8;color:#1f6b3d}
.pace-behind{background:#fde8e8;color:#9b1c1c}
.pace-on_pace{background:#e8eefc;color:#1e429f}
.conf-at_risk{background:#fff1d6;color:#8a5300}
.conf-off_track{background:#fde8e8;color:#9b1c1c}
.conf-on_track{background:#e2f3e8;color:#1f6b3d}
.exceeded{background:#ede5fb;color:#5521b5}
label{display:block;font-weight:600;font-size:.9rem;margin:.5rem 0 .15rem}
input[type=text],input[type=email],select,textarea{width:100%;max-width:460px;padding:.4rem;border:1px solid #c3c9d4;border-radius:5px;font:inherit}
.dev input,.dev select,.inline input,.inline select{width:auto}
textarea{min-height:4rem}
button,.button{display:inline-block;padding:.4rem .8rem;border-radius:5px;border:1px solid #1a56db;background:#1a56db;color:#fff;font:inherit;font-weight:600;cursor:pointer;text-decoration:none}
button.secondary,.button.secondary{background:#fff;color:#1a56db}
button.danger{background:#fff;color:#b42318;border-color:#b42318}
.row{display:flex;flex-wrap:wrap;gap:1rem}
.row > div{flex:1;min-width:180px}
.actions{display:flex;gap:.6rem;flex-wrap:wrap;margin-top:.8rem;align-items:center}
fieldset{border:1px solid #dde1e7;border-radius:8px;padding:.6rem 1rem 1rem;margin:1rem 0;background:#fff}
legend{font-weight:700;padding:0 .3rem}
details{margin:.3rem 0}
summary{cursor:pointer;color:#1a56db;font-weight:600}
.muted{color:#566074}
.facts{display:flex;flex-wrap:wrap;gap:1.5rem;margin:.6rem 0}
.facts dt{font-size:.8rem;color:#566074;text-transform:uppercase;letter-spacing:.03em}
.facts dd{margin:0;font-size:1.05rem}
.notice{background:#eef4ff;border:1px solid #b9cdf5;padding:.5rem .7rem;border-radius:6px}
fieldset label input[type=radio]{margin-right:.3rem}
`;

const SCRIPT = `
document.addEventListener('change', function (e) {
  if (e.target.matches('select[data-metric]')) toggleMetric(e.target);
});
function toggleMetric(sel) {
  var form = sel.closest('form, fieldset');
  var m = sel.value;
  form.querySelectorAll('[data-for-metric]').forEach(function (el) {
    var show = el.getAttribute('data-for-metric').split(' ').indexOf(m) !== -1;
    el.hidden = !show;
  });
}
document.querySelectorAll('select[data-metric]').forEach(toggleMetric);
// Check-in form: ask the server what the new value would give (one calculation, R3).
(function () {
  var form = document.querySelector('form[data-preview-url]');
  if (!form) return;
  var out = document.getElementById('checkin-preview');
  var timer = null;
  function update() {
    var params = new URLSearchParams();
    var v = form.querySelector('[name=value]');
    var d = form.querySelector('[name=done]:checked');
    if (v) params.set('value', v.value);
    if (d) params.set('done', d.value);
    fetch(form.getAttribute('data-preview-url') + '?' + params.toString(), { credentials: 'same-origin' })
      .then(function (r) { return r.json(); })
      .then(function (p) {
        out.textContent = p.ok
          ? 'With ' + p.valueText + ': progress ' + p.pct + '%' + (p.exceeded ? ' (Exceeded)' : '') + ', pace ' + p.paceLabel + '; objective ' + p.objectivePct + '%.'
          : p.error;
      })
      .catch(function () {});
  }
  form.addEventListener('input', function (e) {
    if (e.target.name === 'value' || e.target.name === 'done') { clearTimeout(timer); timer = setTimeout(update, 200); }
  });
  form.addEventListener('change', function (e) { if (e.target.name === 'done') update(); });
})();
`;

function pageTitle(t, settings) { return `${t} · ${settings ? settings.company_name : 'OKR Tracker'} OKRs`; }

function devPanel(ctx) {
  if (!ctx.dev) return '';
  const d = ctx.devInfo;
  return html`<section class="dev" aria-label="Development tools">
    <h2>Development tools</h2>
    <form method="post" action="/dev/sign-in-as">
      <label for="dev-person" style="display:inline;margin:0">Sign in as</label>
      <select id="dev-person" name="person_id">
        ${d.people.map((p) => html`<option value="${p.id}" ${ctx.user && ctx.user.id === p.id ? raw('selected') : ''}>${p.name} (${p.label})</option>`)}
      </select>
      <button type="submit" class="secondary">Sign in as this person</button>
    </form>
    <span><strong>App clock:</strong> <span id="app-clock">${d.clockText}</span> <span class="small">(${d.offsetText})</span></span>
    <br>
    <form method="post" action="/dev/clock/forward">
      <span>Move the clock forward</span>
      <label for="dev-days" style="display:inline;margin:0">by days</label>
      <input id="dev-days" type="number" name="days" min="0" max="400" value="1">
      <label for="dev-hours" style="display:inline;margin:0">and hours</label>
      <input id="dev-hours" type="number" name="hours" min="0" max="23" value="0">
      <button type="submit" class="secondary">Move clock forward</button>
    </form>
    <form method="post" action="/dev/clock/set">
      <label for="dev-set" style="display:inline;margin:0">Set clock to (company time)</label>
      <input id="dev-set" type="datetime-local" name="datetime" required value="${d.clockInput}">
      <button type="submit" class="secondary">Set clock</button>
    </form>
    <form method="post" action="/dev/clock/reset"><button type="submit" class="secondary">Reset clock to real time</button></form>
    <form method="post" action="/dev/reset"><button type="submit" class="danger">Reset to seed data</button></form>
    <br>
    <form method="post" action="/dev/clock/next"><input type="hidden" name="slot" value="reminder"><button type="submit" class="secondary">Set clock to next reminder time (${d.nextReminderText})</button></form>
    <form method="post" action="/dev/clock/next"><input type="hidden" name="slot" value="summary"><button type="submit" class="secondary">Set clock to next summary time (${d.nextSummaryText})</button></form>
    <form method="post" action="/dev/jobs/hourly"><button type="submit">Run hourly job now</button></form>
    <span class="small">The hourly job sends reminders and the summary when they are due. Scheduler endpoint: POST /jobs/hourly with an X-Cron-Secret header${d.cronConfigured ? '' : ' (disabled: CRON_SECRET is not set)'}.</span>
  </section>`;
}

function layout(ctx, { title, body, active }) {
  const u = ctx.user;
  const isAdmin = u && u.role === 'admin';
  const navLink = (href, label, key) => html`<a href="${href}" ${active === key ? raw('aria-current="page"') : ''}>${label}</a>`;
  return html`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${pageTitle(title, ctx.settings)}</title><style>${raw(CSS)}</style></head>
<body>
${devPanel(ctx)}
<header class="top">
  <div><span class="brand">${ctx.settings ? ctx.settings.company_name : ''} OKRs</span>
  ${u ? html`<nav aria-label="Main">${navLink('/', 'OKRs', 'home')}${navLink('/check-ins', 'My check-ins', 'check-ins')}${navLink('/alignment', 'Alignment', 'alignment')}${isAdmin ? [navLink('/cycles', 'Cycles', 'cycles'), navLink('/people', 'People and teams', 'people'), navLink('/settings', 'Settings', 'settings'), navLink('/outbox', 'Outbox', 'outbox')] : ''}</nav>` : ''}</div>
  <div>${u ? html`<span>Signed in as <strong>${u.name}</strong> (${u.role === 'admin' ? 'Admin' : (ctx.userLeads || []).length ? 'Team lead' : 'Member'})</span>
    <form method="post" action="/signout" style="display:inline;margin-left:.6rem"><button type="submit" class="secondary">Sign out</button></form>` : html`<a href="/signin">Sign in</a>`}</div>
</header>
<main>
${ctx.flash ? html`<div class="flash" role="status">${ctx.flash}</div>` : ''}
${body}
</main>
<script>${raw(SCRIPT)}</script>
</body></html>`;
}

function errorList(errors) {
  if (!errors || !errors.length) return '';
  return html`<div class="errors" role="alert"><strong>${errors.length === 1 ? 'This could not be saved:' : 'These problems need fixing:'}</strong>
    <ul>${errors.map((e) => html`<li>${e}</li>`)}</ul></div>`;
}

function messagePage(ctx, { title, message, back }) {
  return layout(ctx, {
    title,
    body: html`<h1>${title}</h1><div class="errors" role="alert"><p style="margin:0">${message}</p></div>
      ${back ? html`<p><a href="${back}">Go back</a></p>` : html`<p><a href="/">Back to OKRs</a></p>`}`,
  });
}

// ---------- sign in ----------

function signInPage(ctx, { error, email } = {}) {
  return layout(ctx, {
    title: 'Sign in',
    body: html`<h1>Sign in</h1>
    ${error ? html`<div class="errors" role="alert"><p style="margin:0">${error}</p></div>` : ''}
    <div class="card">
      <form method="post" action="/signin">
        <label for="signin-email">Work email</label>
        <input id="signin-email" type="email" name="email" required autocomplete="email" value="${email || ''}">
        <div class="actions"><button type="submit">Sign in</button></div>
      </form>
      <p class="small">Sign-in is a stub: your email must belong to an active person in ${ctx.settings ? ctx.settings.company_name : 'the company'}.
      ${ctx.dev ? 'In development, use the "Sign in as" switcher above.' : ''}</p>
    </div>`,
  });
}

// ---------- OKRs home ----------

function progressBar(pct, label) {
  return html`<div class="bar"><div class="track" role="progressbar" aria-label="${label}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><div class="fill" style="width:${pct}%"></div></div><span class="pct">${pct}%</span></div>`;
}

function krTable(objView) {
  return html`<table>
    <caption class="small" style="text-align:left">Key results of ${objView.title}</caption>
    <thead><tr><th scope="col">Key result</th><th scope="col">Progress</th><th scope="col">Pace</th><th scope="col">Confidence</th><th scope="col">Owner</th><th scope="col">Last check-in</th></tr></thead>
    <tbody>
    ${objView.krs.map((k) => html`<tr data-kr="${k.id}">
      <th scope="row" style="text-transform:none;letter-spacing:0;font-size:.92rem;color:inherit"><a href="/key-results/${k.id}">${k.title}</a>
        <div class="small">${k.rangeText}</div>
        ${k.latestChangeText ? html`<div class="small">${k.latestChangeText}</div>` : ''}
        ${k.canCheckIn ? html`<div><a class="small" href="/key-results/${k.id}/check-in" aria-label="Check in ${k.title}">Check in</a></div>` : ''}</th>
      <td><strong>${k.progressPct}%</strong> ${k.exceeded ? html`<span class="badge exceeded">Exceeded</span>` : ''}</td>
      <td>${k.pace ? html`<span class="badge pace-${k.pace}">${k.paceLabel}</span>` : html`<span class="muted">${k.paceLabel}</span>`}</td>
      <td>${k.confidence ? html`<span class="badge conf-${k.confidence}">${k.confidenceLabel}</span>` : html`<span class="muted">${k.confidenceLabel}</span>`}</td>
      <td>${k.ownerName}</td>
      <td>${k.lastCheckInText}</td>
    </tr>`)}
    </tbody></table>`;
}

function objectiveCard(o, headingTag) {
  const h = raw(headingTag);
  return html`<article class="card objective" aria-labelledby="obj-${o.id}">
    <${h} id="obj-${o.id}">${o.title}</${h}>
    <p class="meta">Owner: ${o.ownerName}${o.level === 'team' ? html` · ${o.alignedTitle ? html`Supports: <strong>${o.alignedTitle}</strong>` : 'Supports no company objective'}` : ''}</p>
    ${o.carriedFromText ? html`<p class="small">${o.carriedFromText}</p>` : ''}
    ${o.carriedToText ? html`<p class="small">${o.carriedToText}</p>` : ''}
    ${o.description ? html`<p>${o.description}</p>` : ''}
    ${progressBar(o.progressPct, `Progress of ${o.title}`)}
    ${o.finalScore !== null ? html`<p><strong>Final score: ${o.finalScore}</strong></p>` : ''}
    ${krTable(o)}
    ${o.canEdit ? html`<div class="actions"><a class="button secondary" href="/objectives/${o.id}/edit" aria-label="Edit objective ${o.title}">Edit objective</a></div>` : ''}
  </article>`;
}

function homePage(ctx, v) {
  if (!v.cycle) {
    return layout(ctx, { title: 'OKRs', active: 'home', body: html`<h1>OKRs</h1><p>No cycles yet.</p>` });
  }
  const c = v.cycle;
  const statusText = { planning: 'Planning', active: 'Active', closed: 'Closed' }[c.status];
  let elapsedText;
  if (v.elapsed.before) elapsedText = `Not started: day 0 of ${v.elapsed.total}`;
  else if (v.elapsed.after) elapsedText = `Ended: day ${v.elapsed.total} of ${v.elapsed.total}`;
  else elapsedText = `Day ${v.elapsed.day} of ${v.elapsed.total}`;
  const body = html`<h1>OKRs</h1>
  <form method="get" action="/" class="inline" style="display:flex;gap:.5rem;align-items:center;flex-wrap:wrap">
    <label for="cycle-switcher" style="margin:0">Cycle</label>
    <select id="cycle-switcher" name="cycle" onchange="this.form.submit()">
      ${v.cycles.map((x) => html`<option value="${x.id}" ${x.id === c.id ? raw('selected') : ''}>${x.name} (${({ planning: 'planning', active: 'active', closed: 'closed' })[x.status]})</option>`)}
    </select>
    <button type="submit" class="secondary">Show cycle</button>
  </form>
  <h2 style="margin-bottom:.2rem">${c.name}</h2>
  <p class="meta"><strong id="elapsed" style="color:#1d2433;font-size:1.05rem">${elapsedText}</strong> · ${formatDateStr(c.starts_on)} to ${formatDateStr(c.ends_on)} · ${statusText}${c.status === 'closed' ? ' (read-only)' : ''}</p>
  ${c.status === 'closed' ? html`<p class="notice" id="cycle-closed-note">${c.name} is closed${v.closedText ? html` (${v.closedText.replace(/^Closed /, '')})` : ''}. Progress shows final progress, objectives show their final score, and check-ins and edits are refused.</p>` : ''}
  <p class="actions" style="margin-top:.2rem"><a class="button secondary" href="/cycles/${c.id}/export.csv" download>Download ${c.name} as CSV</a> <a href="/alignment?cycle=${c.id}">See the alignment view for ${c.name}</a></p>
  ${c.status === 'planning' ? html`<p class="notice">${c.name} is in planning: objectives can be added and edited; check-ins open when an admin activates it on the Cycles page.</p>` : ''}

  <section aria-labelledby="company-heading">
    <h2 id="company-heading">Company objectives</h2>
    ${v.canCreateCompany ? html`<p><a class="button" href="/objectives/new?cycle=${c.id}&amp;level=company">New company objective</a></p>` : ''}
    ${v.company.length ? v.company.map((o) => objectiveCard(o, 'h3')) : html`<p class="muted">No company objectives in this cycle.</p>`}
  </section>

  <section aria-labelledby="team-heading">
    <h2 id="team-heading">Team objectives</h2>
    ${v.teams.map((t) => html`<section aria-labelledby="team-${t.id}" style="margin-top:1.4rem">
      <h3 id="team-${t.id}" style="margin-bottom:0">${t.name}</h3>
      <p class="meta">Lead: ${t.leadName || 'none'}</p>
      ${t.canCreate ? html`<p><a class="button" href="/objectives/new?cycle=${c.id}&amp;level=team&amp;team=${t.id}">New ${t.name} objective</a></p>` : ''}
      ${t.objectives.length ? t.objectives.map((o) => objectiveCard(o, 'h4')) : html`<p class="muted">No ${t.name} objectives in this cycle.</p>`}
    </section>`)}
  </section>`;
  return layout(ctx, { title: `OKRs ${c.name}`, active: 'home', body });
}

// ---------- Objective editor ----------

const METRIC_LABELS = { number: 'Number', percent: 'Percent', currency: 'Currency (USD)', milestone: 'Milestone (done or not done)' };
const DIRECTION_LABELS = { increase: 'Higher is better (increase)', decrease: 'Lower is better (decrease)' };

function personOptions(people, selectedId, { includeInactiveSelected = true } = {}) {
  const opts = people.filter((p) => p.active || (includeInactiveSelected && p.id === selectedId));
  return opts.map((p) => html`<option value="${p.id}" ${p.id === selectedId ? raw('selected') : ''}>${p.name}${p.active ? '' : ' (inactive, choose someone else)'}</option>`);
}

/** Key result fields. prefix makes ids unique; values are form strings. */
function krFields(prefix, val, people, namePrefix = '') {
  const id = (f) => `${prefix}-${f}`;
  const n = (f) => namePrefix + f;
  const metric = val.metric || 'number';
  return html`
    <label for="${id('title')}">Key result title</label>
    <input id="${id('title')}" type="text" name="${n('title')}" required maxlength="200" value="${val.title || ''}">
    <div class="row">
      <div><label for="${id('owner')}">Key result owner</label>
        <select id="${id('owner')}" name="${n('owner_id')}" required>
          ${!val.owner_id ? html`<option value="">Choose an owner</option>` : ''}
          ${personOptions(people, val.owner_id)}
        </select></div>
      <div><label for="${id('metric')}">Metric</label>
        <select id="${id('metric')}" name="${n('metric')}" data-metric>
          ${Object.entries(METRIC_LABELS).map(([k, l]) => html`<option value="${k}" ${k === metric ? raw('selected') : ''}>${l}</option>`)}
        </select></div>
      <div data-for-metric="number"><label for="${id('unit')}">Unit (for numbers, such as hours or partners)</label>
        <input id="${id('unit')}" type="text" name="${n('unit')}" maxlength="30" value="${val.unit || ''}"></div>
    </div>
    <div class="row" data-for-metric="number percent currency">
      <div><label for="${id('direction')}">Direction</label>
        <select id="${id('direction')}" name="${n('direction')}">
          ${Object.entries(DIRECTION_LABELS).map(([k, l]) => html`<option value="${k}" ${k === (val.direction || 'increase') ? raw('selected') : ''}>${l}</option>`)}
        </select></div>
      <div><label for="${id('start')}">Start value</label>
        <input id="${id('start')}" type="text" inputmode="decimal" name="${n('start')}" value="${val.start ?? ''}"></div>
      <div><label for="${id('target')}">Target value</label>
        <input id="${id('target')}" type="text" inputmode="decimal" name="${n('target')}" value="${val.target ?? ''}"></div>
    </div>
    <p class="small" data-for-metric="milestone">Milestones go from not done (0%) to done (100%) and are always higher is better.</p>
    <p class="small" data-for-metric="number percent currency">Enter values like 8.5 for 8.5%, 40000 for $40,000 or 4.5 for 4.5 hours (up to 2 decimals).</p>`;
}

function krToForm(kr) {
  return {
    title: kr.title, owner_id: kr.owner_id, metric: kr.metric, unit: kr.unit, direction: kr.direction,
    start: inputValue(kr.start_x100, kr.metric), target: inputValue(kr.target_x100, kr.metric),
  };
}

function objectiveFields(v, people, opts) {
  return html`
    <label for="obj-title">Objective title</label>
    <input id="obj-title" type="text" name="title" required maxlength="200" value="${v.title || ''}">
    <label for="obj-description">Description (optional)</label>
    <textarea id="obj-description" name="description" maxlength="2000">${v.description || ''}</textarea>
    ${opts.canChangeOwner
      ? html`<label for="obj-owner">Objective owner</label>
        <select id="obj-owner" name="owner_id" required>${!v.owner_id ? html`<option value="">Choose an owner</option>` : ''}${personOptions(people, v.owner_id)}</select>`
      : html`<p><strong>Objective owner:</strong> ${opts.ownerName} <span class="small">(only an admin or the team lead can change the owner)</span></p>`}
    ${opts.level === 'team' ? html`<label for="obj-aligned">Supports company objective</label>
      <select id="obj-aligned" name="aligned_to_id">
        <option value="">None (supports no company objective)</option>
        ${opts.companyObjectives.map((c) => html`<option value="${c.id}" ${c.id === v.aligned_to_id ? raw('selected') : ''}>${c.title}</option>`)}
      </select>` : ''}`;
}

function newObjectivePage(ctx, v) {
  const where = v.level === 'company' ? 'Company' : v.team.name;
  const body = html`<p><a href="/?cycle=${v.cycle.id}">Back to OKRs</a></p>
  <h1>New ${v.level === 'company' ? 'company' : v.team.name} objective</h1>
  <p class="meta">${v.cycle.name} · ${where} · ${v.count} of 5 objectives used</p>
  ${errorList(v.errors)}
  <form method="post" action="/objectives">
    <input type="hidden" name="cycle_id" value="${v.cycle.id}">
    <input type="hidden" name="level" value="${v.level}">
    ${v.level === 'team' ? html`<input type="hidden" name="team_id" value="${v.team.id}">` : ''}
    <fieldset><legend>Objective</legend>
      ${objectiveFields(v.values, v.people, { canChangeOwner: true, level: v.level, companyObjectives: v.companyObjectives })}
    </fieldset>
    <fieldset><legend>First key result</legend>
      <p class="small">An objective needs 1 to 5 key results. Add more after creating it.</p>
      ${krFields('new-obj-kr', v.krValues, v.people, 'kr_')}
    </fieldset>
    <div class="actions"><button type="submit">Create objective</button> <a href="/?cycle=${v.cycle.id}">Cancel</a></div>
  </form>`;
  return layout(ctx, { title: 'New objective', body });
}

function objectiveEditorPage(ctx, v) {
  const o = v.objective;
  const fs = v.formState || {};
  const errorsFor = (key) => (fs.key === key ? fs.errors : null);
  const objVals = fs.key === 'objective' ? fs.values : o;
  const krCount = v.keyResults.length;
  const body = html`<p><a href="/?cycle=${v.cycle.id}">Back to OKRs</a></p>
  <h1>Edit objective</h1>
  <p class="meta">${v.cycle.name} · ${o.level === 'company' ? 'Company objective' : `${v.team.name} objective`} · ${krCount} of 5 key results</p>
  ${errorList(fs.key === 'page' ? fs.errors : null)}

  <form method="post" action="/objectives/${o.id}">
    <fieldset><legend>Objective</legend>
      ${errorList(errorsFor('objective'))}
      ${objectiveFields(objVals, v.people, { canChangeOwner: v.canManage, ownerName: v.ownerName, level: o.level, companyObjectives: v.companyObjectives })}
      <div class="actions"><button type="submit">Save objective</button></div>
    </fieldset>
  </form>

  <h2>Key results</h2>
  ${v.keyResults.map((k, i) => {
    const key = `kr:${k.id}`;
    const vals = fs.key === key && fs.values ? fs.values : krToForm(k);
    return html`<fieldset aria-labelledby="kr-legend-${k.id}">
      <legend id="kr-legend-${k.id}">Key result ${i + 1}: ${k.title}</legend>
      ${errorList(errorsFor(key))}
      <p class="small">Current value: ${formatValue(k.current_x100, k.metric, k.unit)} · progress ${k.progressPct}% · ${k.checkInCount} check-in${k.checkInCount === 1 ? '' : 's'}${k.checkInCount ? ' (metric is locked)' : ''}</p>
      <p class="small"><a href="/key-results/${k.id}">Open the key result page for ${k.title}</a> (history and check-ins)</p>
      <form method="post" action="/key-results/${k.id}">
        ${krFields(`kr-${k.id}`, vals, v.people)}
        ${v.cycle.status === 'active' ? html`<div data-for-metric="number percent currency">
          <label for="kr-${k.id}-reason">Reason for changing the start or target (required if you change them, 5 to 300 characters)</label>
          <textarea id="kr-${k.id}-reason" name="reason" maxlength="300">${vals.reason || ''}</textarea>
          <p class="small">${v.cycle.name} is active, so a start or target change is recorded on the key result and emailed to the objective owner and team lead.</p>
        </div>` : ''}
        <div class="actions"><button type="submit" aria-label="Save key result ${k.title}">Save key result</button></div>
      </form>
      <div class="actions">
        <form method="post" action="/key-results/${k.id}/move"><input type="hidden" name="direction" value="up"><button type="submit" class="secondary" ${i === 0 ? raw('disabled') : ''} aria-label="Move ${k.title} up">Move up</button></form>
        <form method="post" action="/key-results/${k.id}/move"><input type="hidden" name="direction" value="down"><button type="submit" class="secondary" ${i === krCount - 1 ? raw('disabled') : ''} aria-label="Move ${k.title} down">Move down</button></form>
        <form method="post" action="/key-results/${k.id}/delete"><button type="submit" class="danger" aria-label="Delete key result ${k.title}">Delete key result</button></form>
      </div>
    </fieldset>`;
  })}

  <form method="post" action="/objectives/${o.id}/key-results">
    <fieldset><legend>Add a key result</legend>
      ${errorList(errorsFor('new-kr'))}
      ${krCount >= 5 ? html`<p class="small">This objective already has 5 key results, the maximum.</p>` : ''}
      ${krFields('add-kr', fs.key === 'new-kr' ? fs.values : { owner_id: '', metric: 'number', direction: 'increase' }, v.people)}
      <div class="actions"><button type="submit">Add key result</button></div>
    </fieldset>
  </form>

  ${v.canManage ? html`<form method="post" action="/objectives/${o.id}/delete">
    <fieldset><legend>Delete objective</legend>
      ${errorList(errorsFor('delete'))}
      <p class="small">Deletes the objective and its key results. Check-ins stay in the history. A company objective that team objectives support can't be deleted.</p>
      <button type="submit" class="danger">Delete objective</button>
    </fieldset>
  </form>` : ''}`;
  return layout(ctx, { title: `Edit ${o.title}`, body });
}

// ---------- People and teams ----------

function peoplePage(ctx, v) {
  const fs = v.formState || {};
  const errorsFor = (key) => (fs.key === key ? fs.errors : null);
  const teamOptions = (sel) => [html`<option value="">No team</option>`, ...v.teams.map((t) => html`<option value="${t.id}" ${t.id === sel ? raw('selected') : ''}>${t.name}</option>`)];
  const roleOptions = (sel) => ['member', 'admin'].map((r) => html`<option value="${r}" ${r === sel ? raw('selected') : ''}>${r === 'admin' ? 'Admin' : 'Member'}</option>`);
  const personForm = (p, vals, key) => html`
    <div class="row">
      <div><label for="${key}-name">Name</label><input id="${key}-name" type="text" name="name" required maxlength="100" value="${vals.name || ''}"></div>
      <div><label for="${key}-email">Email</label><input id="${key}-email" type="email" name="email" required value="${vals.email || ''}"></div>
      <div><label for="${key}-role">Role</label><select id="${key}-role" name="role">${roleOptions(vals.role || 'member')}</select></div>
      <div><label for="${key}-team">Team</label><select id="${key}-team" name="team_id">${teamOptions(vals.team_id || '')}</select></div>
    </div>`;

  const body = html`<h1>People and teams</h1>
  ${errorList(errorsFor('page'))}
  <section aria-labelledby="people-h"><h2 id="people-h">People</h2>
    <table><thead><tr><th scope="col">Name</th><th scope="col">Email</th><th scope="col">Role</th><th scope="col">Team</th><th scope="col">Status</th></tr></thead>
    <tbody>${v.people.map((p) => html`<tr><td>${p.name}</td><td>${p.email}</td><td>${p.roleText}</td><td>${p.teamName || '—'}</td><td>${p.active ? 'Active' : 'Inactive'}</td></tr>`)}</tbody></table>

    ${v.people.map((p) => {
      const key = `person-${p.id}`;
      const open = fs.key === key;
      return html`<details ${open ? raw('open') : ''}><summary>Edit ${p.name}</summary>
        <div class="card">
          ${errorList(errorsFor(key))}
          <form method="post" action="/people/${p.id}">
            ${personForm(p, open ? fs.values : p, key)}
            <div class="actions"><button type="submit" aria-label="Save ${p.name}">Save person</button></div>
          </form>
          <form method="post" action="/people/${p.id}/${p.active ? 'deactivate' : 'reactivate'}" style="margin-top:.6rem">
            <button type="submit" class="${p.active ? 'danger' : 'secondary'}" aria-label="${p.active ? 'Deactivate' : 'Reactivate'} ${p.name}">${p.active ? 'Deactivate' : 'Reactivate'}</button>
          </form>
        </div></details>`;
    })}

    <form method="post" action="/people"><fieldset><legend>Add a person</legend>
      ${errorList(errorsFor('new-person'))}
      ${personForm(null, fs.key === 'new-person' ? fs.values : { role: 'member' }, 'new-person')}
      <div class="actions"><button type="submit">Add person</button></div>
    </fieldset></form>
  </section>

  <section aria-labelledby="teams-h"><h2 id="teams-h">Teams</h2>
    <table><thead><tr><th scope="col">Team</th><th scope="col">Lead</th><th scope="col">Members</th></tr></thead>
    <tbody>${v.teams.map((t) => html`<tr><td>${t.name}</td><td>${t.leadName || 'No lead'}</td><td>${t.memberNames.join(', ') || '—'}</td></tr>`)}</tbody></table>

    ${v.teams.map((t) => {
      const key = `team-${t.id}`;
      const open = fs.key === key;
      const vals = open ? fs.values : t;
      return html`<details ${open ? raw('open') : ''}><summary>Edit team ${t.name}</summary>
        <div class="card">
          ${errorList(errorsFor(key))}
          <form method="post" action="/teams/${t.id}">
            <div class="row">
              <div><label for="${key}-name">Team name</label><input id="${key}-name" type="text" name="name" required maxlength="100" value="${vals.name}"></div>
              <div><label for="${key}-lead">Team lead</label><select id="${key}-lead" name="lead_id"><option value="">No lead</option>${personOptions(v.allPeople, vals.lead_id)}</select></div>
            </div>
            <div class="actions"><button type="submit" aria-label="Save team ${t.name}">Save team</button></div>
          </form>
          <form method="post" action="/teams/${t.id}/delete" style="margin-top:.6rem">
            <button type="submit" class="danger" aria-label="Delete team ${t.name}">Delete team</button>
            <span class="small">Only teams with no people and no objectives can be deleted.</span>
          </form>
        </div></details>`;
    })}

    <form method="post" action="/teams"><fieldset><legend>Add a team</legend>
      ${errorList(errorsFor('new-team'))}
      <div class="row">
        <div><label for="new-team-name">Team name</label><input id="new-team-name" type="text" name="name" required maxlength="100" value="${fs.key === 'new-team' ? fs.values.name : ''}"></div>
        <div><label for="new-team-lead">Team lead</label><select id="new-team-lead" name="lead_id"><option value="">No lead</option>${personOptions(v.allPeople, fs.key === 'new-team' ? fs.values.lead_id : null)}</select></div>
      </div>
      <div class="actions"><button type="submit">Add team</button></div>
    </fieldset></form>
  </section>`;
  return layout(ctx, { title: 'People and teams', active: 'people', body });
}

// ---------- Settings ----------

const COMMON_ZONES = ['America/New_York', 'America/Chicago', 'America/Denver', 'America/Phoenix', 'America/Los_Angeles', 'America/Anchorage', 'Pacific/Honolulu', 'America/Toronto', 'America/Sao_Paulo', 'Europe/London', 'Europe/Dublin', 'Europe/Paris', 'Europe/Berlin', 'Asia/Kolkata', 'Asia/Singapore', 'Asia/Tokyo', 'Australia/Sydney', 'UTC'];

function settingsPage(ctx, v) {
  const s = v.values;
  const dayOptions = (sel) => WEEKDAYS.map((d) => html`<option value="${d}" ${d === sel ? raw('selected') : ''}>${d}</option>`);
  const body = html`<h1>Settings</h1>
  ${errorList(v.errors)}
  <form method="post" action="/settings" class="card">
    <label for="set-company">Company name</label>
    <input id="set-company" type="text" name="company_name" required maxlength="100" value="${s.company_name}">
    <label for="set-tz">Time zone</label>
    <input id="set-tz" type="text" name="time_zone" required list="tz-list" value="${s.time_zone}">
    <datalist id="tz-list">${COMMON_ZONES.map((z) => html`<option value="${z}"></option>`)}</datalist>
    <div class="row">
      <div><label for="set-rday">Reminder day</label><select id="set-rday" name="reminder_day">${dayOptions(s.reminder_day)}</select></div>
      <div><label for="set-rtime">Reminder time</label><input id="set-rtime" type="time" name="reminder_time" required value="${s.reminder_time}"></div>
      <div><label for="set-sday">Summary day</label><select id="set-sday" name="summary_day">${dayOptions(s.summary_day)}</select></div>
      <div><label for="set-stime">Summary time</label><input id="set-stime" type="time" name="summary_time" required value="${s.summary_time}"></div>
    </div>
    <p class="small">Currency is US dollars. Reminders and the summary are sent in the company time zone by the hourly job: reminders at the reminder day and time, the summary at the summary day and time.</p>
    <div class="actions"><button type="submit">Save settings</button></div>
  </form>`;
  return layout(ctx, { title: 'Settings', active: 'settings', body });
}

// ---------- Key result page (screen 4) ----------

function badge(kind, value, label) {
  return value ? html`<span class="badge ${kind}-${value}">${label}</span>` : html`<span class="muted">${label}</span>`;
}

function krSummary(v) {
  const k = v.view;
  return html`<dl class="facts">
    <div><dt>Progress</dt><dd><strong id="kr-progress">${k.progressPct}%</strong> ${k.exceeded ? html`<span class="badge exceeded">Exceeded</span>` : ''}</dd></div>
    <div><dt>Pace</dt><dd id="kr-pace">${badge('pace', k.pace, k.paceLabel)}</dd></div>
    <div><dt>Confidence</dt><dd id="kr-confidence">${badge('conf', k.confidence, k.confidenceLabel)}</dd></div>
    <div><dt>Last check-in</dt><dd>${k.lastCheckInText}</dd></div>
  </dl>`;
}

const METRIC_NAMES = { number: 'Number', percent: 'Percent', currency: 'Currency (USD)', milestone: 'Milestone' };

function keyResultPage(ctx, v) {
  const kr = v.kr;
  const fmt = (x) => formatValue(x, kr.metric, kr.unit);
  const fs = v.formState || {};
  const targetVals = fs.key === 'target' && fs.values ? fs.values : { start: inputValue(kr.start_x100, kr.metric), target: inputValue(kr.target_x100, kr.metric), reason: '' };
  const ov = v.objectiveView;
  const active = v.cycle.status === 'active';
  const body = html`<p><a href="/?cycle=${v.cycle.id}">Back to OKRs</a> · <a href="/check-ins">My check-ins</a></p>
  <h1>${kr.title}</h1>
  <p class="meta">Key result · ${v.cycle.name}${v.cycle.status === 'closed' ? ' (closed, read-only)' : ''} · Owner: ${v.view.ownerName}</p>
  ${krSummary(v)}
  ${v.view.latestChangeText ? html`<p class="notice" id="latest-target-change"><strong>${v.view.latestChangeText}</strong></p>` : ''}
  <div class="actions">
    ${v.checkInRefusal
      ? html`<p class="small" id="check-in-refusal">${v.checkInRefusal.status === 403 ? html`You can't check in this key result. Its owner (${v.view.ownerName}), the objective owner (${v.objectiveOwnerName})${v.teamLeadName ? `, the ${v.team.name} lead (${v.teamLeadName})` : ''} or an admin can.` : v.checkInRefusal.message}</p>`
      : html`<a class="button" href="/key-results/${kr.id}/check-in">Check in</a>`}
    ${v.canEditObjective ? html`<a class="button secondary" href="/objectives/${v.obj.id}/edit">Edit objective and key results</a>` : ''}
  </div>

  <section class="card" aria-labelledby="details-h">
    <h2 id="details-h">Details</h2>
    <table><tbody>
      <tr><th scope="row">Objective</th><td>${v.obj.title} (${v.obj.level === 'company' ? 'Company' : v.team.name}) · objective progress <strong id="objective-progress">${ov.progressPct}%</strong></td></tr>
      ${v.obj.level === 'team' ? html`<tr><th scope="row">Supports</th><td>${ov.alignedTitle || 'No company objective'}</td></tr>` : ''}
      <tr><th scope="row">Objective owner</th><td>${v.objectiveOwnerName}</td></tr>
      ${v.team ? html`<tr><th scope="row">Team lead</th><td>${v.teamLeadName || 'none'}</td></tr>` : ''}
      <tr><th scope="row">Metric</th><td>${METRIC_NAMES[kr.metric]}${kr.unit ? ` (${kr.unit})` : ''}</td></tr>
      ${kr.metric !== 'milestone' ? html`<tr><th scope="row">Direction</th><td>${kr.direction === 'decrease' ? 'Lower is better' : 'Higher is better'}</td></tr>` : ''}
      <tr><th scope="row">Start</th><td>${fmt(kr.start_x100)}</td></tr>
      <tr><th scope="row">Target</th><td>${fmt(kr.target_x100)}</td></tr>
      <tr><th scope="row">Current</th><td>${fmt(kr.current_x100)}</td></tr>
      <tr><th scope="row">Cycle</th><td>${v.cycle.name}: ${formatDateStr(v.cycle.starts_on)} to ${formatDateStr(v.cycle.ends_on)}</td></tr>
    </tbody></table>
  </section>

  ${weeklyChartSection(v)}

  <section class="card" aria-labelledby="changes-h">
    <h2 id="changes-h">Target changes</h2>
    ${v.targetChanges.length
      ? html`<ul id="target-changes">${v.targetChanges.map((tc) => html`<li>${tc.sentence}</li>`)}</ul>`
      : html`<p class="muted">The start and target have not changed since the cycle became active.</p>`}
    ${v.canChangeTarget ? html`<details ${fs.key === 'target' ? raw('open') : ''}><summary>Change start or target</summary>
      ${errorList(fs.key === 'target' ? fs.errors : null)}
      <form method="post" action="/key-results/${kr.id}/target">
        <div class="row">
          <div><label for="tc-start">Start value</label><input id="tc-start" type="text" inputmode="decimal" name="start" required value="${targetVals.start ?? ''}"></div>
          <div><label for="tc-target">Target value</label><input id="tc-target" type="text" inputmode="decimal" name="target" required value="${targetVals.target ?? ''}"></div>
        </div>
        ${active ? html`<label for="tc-reason">Reason for the change (5 to 300 characters)</label>
          <textarea id="tc-reason" name="reason" maxlength="300">${targetVals.reason || ''}</textarea>
          <p class="small">${v.cycle.name} is active: the change is recorded here and emailed to the objective owner${v.team ? ' and the team lead' : ''}.</p>` : ''}
        <div class="actions"><button type="submit">Save start and target</button></div>
      </form></details>` : ''}
  </section>

  <section class="card" aria-labelledby="history-h">
    <h2 id="history-h">Check-in history</h2>
    ${v.checkIns.length ? html`<table id="check-in-history">
      <thead><tr><th scope="col">When</th><th scope="col">By</th><th scope="col">Value</th><th scope="col">Confidence</th><th scope="col">Comment</th></tr></thead>
      <tbody>${v.checkIns.map((c) => html`<tr><td>${c.atText}</td><td>${c.byName}</td><td>${c.valueText}</td><td>${badge('conf', c.confidence, c.confidenceLabel)}</td><td>${c.comment}</td></tr>`)}</tbody>
    </table>` : html`<p class="muted">No check-ins yet.</p>`}
  </section>`;
  return layout(ctx, { title: kr.title, body });
}

function weeklyChartSection(v) {
  const kr = v.kr;
  const s = v.series;
  const fmt = (x) => formatValue(x, kr.metric, kr.unit);
  const title = `Weekly progress of ${kr.title} against the expected pace, ${v.cycle.name}`;
  return html`<section class="card" aria-labelledby="chart-h">
    <h2 id="chart-h">Weekly progress</h2>
    <p class="small">Each point is the progress at the end of a week of ${v.cycle.name} (week 1 is ${formatDateStr(v.cycle.starts_on, false)} to ${formatDateStr(s.weeks.length ? s.weeks[0].date : v.cycle.starts_on, false)}${s.weeks.length && s.weeks[0].partial ? ' so far' : ''}), using the latest check-in by then. The dashed line is the expected pace: a straight line from 0% at the start of the cycle to 100% at the end (day ${s.total}).</p>
    ${s.notStarted ? html`<p class="muted" id="chart-empty">${v.cycle.name} has not started yet, so there are no weekly points.</p>` : ''}
    ${chartSvg(s, { id: 'weekly-chart', title, todayDay: v.chartTodayDay })}
    ${chartLegend()}
    ${s.weeks.length ? html`<table id="weekly-progress">
      <caption class="small" style="text-align:left">Weekly points of the chart</caption>
      <thead><tr><th scope="col">Week</th><th scope="col">As of</th><th scope="col">Value</th><th scope="col">Progress</th><th scope="col">Expected pace</th><th scope="col">Pace</th><th scope="col">Check-ins that week</th></tr></thead>
      <tbody>${s.weeks.map((w) => html`<tr data-week="${w.week}">
        <th scope="row" style="text-transform:none;letter-spacing:0;font-size:.92rem;color:inherit">Week ${w.week}</th>
        <td>${formatDateStr(w.date, false)} (day ${w.day})${w.partial ? ' so far' : ''}</td>
        <td>${fmt(w.valueX100)}</td>
        <td><strong>${w.progressPct}%</strong>${w.exceeded ? html` <span class="badge exceeded">Exceeded</span>` : ''}</td>
        <td>${w.expectedPct}%</td>
        <td>${badge('pace', w.pace, w.paceLabel)}</td>
        <td>${w.checkInsThisWeek}</td>
      </tr>`)}</tbody></table>` : ''}
  </section>`;
}

// ---------- Alignment view (screen 6) ----------

function alignmentPage(ctx, v) {
  if (!v.cycle) {
    return layout(ctx, { title: 'Alignment', active: 'alignment', body: html`<h1>Alignment</h1><p>No cycles yet.</p>` });
  }
  const c = v.cycle;
  const closed = c.status === 'closed';
  const objLink = (o) => html`<a href="/?cycle=${c.id}#obj-${o.id}">${o.title}</a>`;
  const supporterRows = (list) => html`<table>
    <thead><tr><th scope="col">Team</th><th scope="col">Team objective</th><th scope="col">Owner</th><th scope="col">${closed ? 'Final progress' : 'Progress'}</th>${closed ? html`<th scope="col">Final score</th>` : ''}</tr></thead>
    <tbody>${list.map((x) => html`<tr data-objective="${x.objective.id}">
      <td>${x.team.name}</td><td>${objLink(x.objective)}</td><td>${x.objective.ownerName}</td>
      <td><strong>${x.objective.progressPct}%</strong></td>${closed ? html`<td>${x.objective.finalScore === null ? 'none' : x.objective.finalScore}</td>` : ''}
    </tr>`)}</tbody></table>`;
  const body = html`<h1>Alignment</h1>
  <form method="get" action="/alignment" class="inline" style="display:flex;gap:.5rem;align-items:center;flex-wrap:wrap">
    <label for="alignment-cycle" style="margin:0">Cycle</label>
    <select id="alignment-cycle" name="cycle" onchange="this.form.submit()">
      ${v.cycles.map((x) => html`<option value="${x.id}" ${x.id === c.id ? raw('selected') : ''}>${x.name} (${x.status})</option>`)}
    </select>
    <button type="submit" class="secondary">Show cycle</button>
  </form>
  <h2 style="margin-bottom:.2rem">${c.name}</h2>
  <p class="meta">Each company objective with the team objectives that support it, then team objectives that support none. A team objective's progress does not count toward the company objective it supports. Change alignment in the objective editor ("Supports company objective").</p>

  <section aria-labelledby="aligned-heading">
    <h2 id="aligned-heading">Company objectives and the team objectives under them</h2>
    ${v.groups.length ? v.groups.map((g) => html`<article class="card alignment" data-company="${g.objective.id}" aria-labelledby="align-${g.objective.id}">
      <h3 id="align-${g.objective.id}">${g.objective.title}</h3>
      <p class="meta">Company objective · Owner: ${g.objective.ownerName}${g.objective.finalScore !== null ? html` · Final score: <strong>${g.objective.finalScore}</strong>` : ''}</p>
      ${progressBar(g.objective.progressPct, `Progress of ${g.objective.title}`)}
      <h4 style="margin:.6rem 0 .2rem">${g.supporters.length ? `Supported by ${g.supporters.length} team objective${g.supporters.length === 1 ? '' : 's'}` : 'No team objectives support this yet'}</h4>
      ${g.supporters.length ? supporterRows(g.supporters) : ''}
      ${g.supporters.length ? html`<p class="small">It can't be deleted while team objectives are aligned to it.</p>` : ''}
    </article>`) : html`<p class="muted">No company objectives in ${c.name}.</p>`}
  </section>

  <section aria-labelledby="unaligned-heading" class="card" id="unaligned">
    <h2 id="unaligned-heading">Team objectives that support no company objective</h2>
    ${v.unaligned.length ? supporterRows(v.unaligned) : html`<p class="muted">None: every team objective in ${c.name} supports a company objective.</p>`}
  </section>`;
  return layout(ctx, { title: `Alignment ${c.name}`, active: 'alignment', body });
}

// ---------- Check-in form (screen 3) ----------

function checkInPage(ctx, v) {
  const kr = v.kr;
  const fmt = (x) => formatValue(x, kr.metric, kr.unit);
  const vals = v.values || {};
  const pv = v.preview;
  const confOptions = [['on_track', 'On track'], ['at_risk', 'At risk'], ['off_track', 'Off track']];
  const body = html`<p><a href="/key-results/${kr.id}">Back to the key result</a> · <a href="/check-ins">My check-ins</a></p>
  <h1>Check in: ${kr.title}</h1>
  <p class="meta">${v.cycle.name} · ${v.obj.title} · Owner: ${v.view.ownerName}</p>
  <p>Now: <strong>${fmt(kr.current_x100)}</strong> · ${v.view.progressPct}% · ${v.view.paceLabel} · ${v.view.confidenceLabel} · last check-in ${v.view.lastCheckInText}</p>
  ${errorList(v.errors)}
  <form method="post" action="/key-results/${kr.id}/check-ins" class="card" data-preview-url="/key-results/${kr.id}/preview">
    ${kr.metric === 'milestone'
      ? html`<fieldset><legend>Is the milestone done?</legend>
          <label style="font-weight:400"><input type="radio" name="done" value="done" ${vals.done === 'done' ? raw('checked') : ''}> Done</label>
          <label style="font-weight:400"><input type="radio" name="done" value="not_done" ${vals.done === 'not_done' ? raw('checked') : ''}> Not done</label>
        </fieldset>`
      : html`<label for="ci-value">New value (start ${fmt(kr.start_x100)}, target ${fmt(kr.target_x100)}${kr.direction === 'decrease' ? ', lower is better' : ''})</label>
        <input id="ci-value" type="text" inputmode="decimal" name="value" required value="${vals.value ?? ''}">
        <p class="small">Enter a number such as ${kr.metric === 'currency' ? '47000 for $47,000' : kr.metric === 'percent' ? '9.5 for 9.5%' : '4.5'} (up to 2 decimals).</p>`}
    <p id="checkin-preview" role="status" aria-live="polite" class="notice">${pv
      ? `With ${pv.valueText}: progress ${pv.pct}%${pv.exceeded ? ' (Exceeded)' : ''}, pace ${pv.paceLabel}; objective ${pv.objectivePct}%.`
      : 'Enter a value to see the progress and pace it would give.'}</p>
    <fieldset><legend>Confidence</legend>
      ${confOptions.map(([k, l]) => html`<label style="font-weight:400"><input type="radio" name="confidence" value="${k}" required ${vals.confidence === k ? raw('checked') : ''}> ${l}</label>`)}
    </fieldset>
    <label for="ci-comment">Comment (3 to 1,000 characters)</label>
    <textarea id="ci-comment" name="comment" required minlength="3" maxlength="1000">${vals.comment || ''}</textarea>
    <div class="actions">
      <button type="submit">Save check-in</button>
      <button type="submit" class="secondary" name="intent" value="preview" formnovalidate>Preview progress</button>
      <a href="/key-results/${kr.id}">Cancel</a>
    </div>
  </form>`;
  return layout(ctx, { title: `Check in ${kr.title}`, body });
}

// ---------- My check-ins (screen 2) ----------

function myCheckInsPage(ctx, v) {
  if (!v.cycle) {
    return layout(ctx, { title: 'My check-ins', active: 'check-ins', body: html`<h1>My check-ins</h1><p>There is no active cycle, so there is nothing to check in.</p>` });
  }
  const body = html`<h1>My check-ins</h1>
  <p class="meta">${v.cycle.name} · Day ${v.elapsed.day} of ${v.elapsed.total} · Key results you can check in, oldest check-in first.</p>
  ${v.items.length ? html`<table id="my-check-ins">
    <thead><tr><th scope="col">Key result</th><th scope="col">Progress</th><th scope="col">Pace</th><th scope="col">Confidence</th><th scope="col">Last check-in</th><th scope="col">Action</th></tr></thead>
    <tbody>${v.items.map((it) => html`<tr data-kr="${it.view.id}">
      <td><a href="/key-results/${it.view.id}">${it.view.title}</a>
        <div class="small">${it.objective.title} · Owner: ${it.view.ownerName} · ${it.why}</div>
        ${it.flag ? html`<div><span class="badge pace-behind">${it.flag}</span></div>` : ''}</td>
      <td><strong>${it.view.progressPct}%</strong></td>
      <td>${badge('pace', it.view.pace, it.view.paceLabel)}</td>
      <td>${badge('conf', it.view.confidence, it.view.confidenceLabel)}</td>
      <td>${it.view.lastCheckInText}</td>
      <td><a class="button" href="/key-results/${it.view.id}/check-in" aria-label="Check in ${it.view.title}">Check in</a></td>
    </tr>`)}</tbody></table>` : html`<p class="muted">There are no key results you can check in.</p>`}`;
  return layout(ctx, { title: 'My check-ins', active: 'check-ins', body });
}

// ---------- Outbox (screen 7) ----------

const STATUS_LABELS = { queued: 'Queued', sent: 'Sent', failed: 'Failed', logged: 'Logged (not sent)' };

function outboxPage(ctx, v) {
  const body = html`<h1>Outbox</h1>
  <p class="meta">${v.providerConfigured
    ? 'An email provider is configured: emails are sent and their status is shown here.'
    : 'No email provider is configured, so emails are written here with status "Logged" and not sent.'}</p>
  ${v.items.length ? html`<table id="outbox">
    <thead><tr><th scope="col">Queued</th><th scope="col">Kind</th><th scope="col">To</th><th scope="col">Subject</th><th scope="col">Status</th></tr></thead>
    <tbody>${v.items.map((n) => html`<tr data-notification="${n.id}">
      <td>${n.queuedText}</td><td>${n.kind}</td><td>${n.to_email}</td>
      <td>${n.subject}<details><summary>Show email</summary><pre style="white-space:pre-wrap;font:inherit">${n.body}</pre></details></td>
      <td>${STATUS_LABELS[n.status] || n.status}${n.error ? html`<div class="small">Error: ${n.error}</div>` : ''}</td>
    </tr>`)}</tbody></table>` : html`<p class="muted">No emails yet.</p>`}`;
  return layout(ctx, { title: 'Outbox', active: 'outbox', body });
}

// ---------- Cycles (screen 7) ----------

const STATUS_NAMES = { planning: 'Planning', active: 'Active', closed: 'Closed' };

function cyclesPage(ctx, v) {
  const fs = v.formState || {};
  const errorsFor = (key) => (fs.key === key ? fs.errors : null);
  const nv = fs.key === 'new-cycle' ? fs.values : v.suggestion;
  const body = html`<h1>Cycles</h1>
  <p class="meta">Only one cycle can be active at a time. Closing records final progress and scores and offers carry-forward; closed cycles are read-only. Only the most recently closed cycle can be reopened.</p>
  ${errorList(errorsFor('page'))}
  <table id="cycles">
    <thead><tr><th scope="col">Cycle</th><th scope="col">Dates</th><th scope="col">Status</th><th scope="col">Objectives</th><th scope="col">Actions</th></tr></thead>
    <tbody>${v.items.map((c) => html`<tr data-cycle="${c.id}">
      <td><a href="/?cycle=${c.id}">${c.name}</a></td>
      <td>${formatDateStr(c.starts_on)} to ${formatDateStr(c.ends_on)}<div class="small">${c.elapsed.total} days</div></td>
      <td><strong>${STATUS_NAMES[c.status]}</strong>${c.status === 'active' ? html`<div class="small">Day ${c.elapsed.day} of ${c.elapsed.total}</div>` : ''}${c.closedText ? html`<div class="small">Closed ${c.closedText}</div>` : ''}</td>
      <td>${c.objectiveCount} objectives, ${c.krCount} key results</td>
      <td>
        ${errorList(errorsFor(`cycle-${c.id}`))}
        ${c.canActivate ? html`<form method="post" action="/cycles/${c.id}/activate"><button type="submit" aria-label="Activate ${c.name}">Activate ${c.name}</button></form>` : ''}
        ${c.canClose ? html`<a class="button" href="/cycles/${c.id}/close" aria-label="Close ${c.name}">Close ${c.name}</a>` : ''}
        ${c.canReopen ? html`<details ${fs.key === `cycle-${c.id}` ? raw('open') : ''}><summary>Reopen ${c.name}</summary>
          <form method="post" action="/cycles/${c.id}/reopen">
            <label for="reopen-${c.id}">Reason for reopening ${c.name} (5 to 300 characters)</label>
            <textarea id="reopen-${c.id}" name="reason" maxlength="300" required>${fs.key === `cycle-${c.id}` && fs.values ? fs.values.reason || '' : ''}</textarea>
            <p class="small">Reopening makes ${c.name} active again and clears its final scores. Key results already carried forward stay in the next cycle.</p>
            <button type="submit" class="secondary">Reopen ${c.name}</button>
          </form></details>` : ''}
        ${c.status === 'closed' && !c.canReopen ? html`<span class="small">Read-only</span>` : ''}
        <div class="small" style="margin-top:.3rem"><a href="/cycles/${c.id}/export.csv" download>Download ${c.name} as CSV</a></div>
      </td>
    </tr>`)}</tbody>
  </table>

  <form method="post" action="/cycles"><fieldset><legend>Create a cycle</legend>
    ${errorList(errorsFor('new-cycle'))}
    <p class="small">New cycles start in planning. Dates must not overlap another cycle. Suggested: the quarter after the latest cycle.</p>
    <div class="row">
      <div><label for="new-cycle-name">Cycle name</label><input id="new-cycle-name" type="text" name="name" required maxlength="50" value="${nv.name || ''}"></div>
      <div><label for="new-cycle-start">Start date</label><input id="new-cycle-start" type="date" name="starts_on" required value="${nv.starts_on || ''}"></div>
      <div><label for="new-cycle-end">End date</label><input id="new-cycle-end" type="date" name="ends_on" required value="${nv.ends_on || ''}"></div>
    </div>
    <div class="actions"><button type="submit">Create cycle</button></div>
  </fieldset></form>`;
  return layout(ctx, { title: 'Cycles', active: 'cycles', body });
}

function closeCyclePage(ctx, v) {
  const c = v.cycle;
  const nextText = v.next
    ? html`${v.next.name} (${formatDateStr(v.next.starts_on)} to ${formatDateStr(v.next.ends_on)}, ${STATUS_NAMES[v.next.status].toLowerCase()})`
    : html`${v.nextSuggestion.name} (${formatDateStr(v.nextSuggestion.starts_on)} to ${formatDateStr(v.nextSuggestion.ends_on)}), which will be created in planning if you carry anything forward`;
  const nextName = v.next ? v.next.name : v.nextSuggestion.name;
  const body = html`<p><a href="/cycles">Back to Cycles</a></p>
  <h1>Close ${c.name}</h1>
  <p>Closing records each key result's progress right now as its final progress, and each objective's final score as the average (0.0 to 1.0). ${c.name} then becomes read-only and everyone active is emailed the final scores.</p>
  <p>Key results under 100% can be carried forward to <strong>${nextText}</strong>: each is copied under a copy of its objective, starting at its final value with the same target.</p>
  ${errorList(v.errors)}
  <form method="post" action="/cycles/${c.id}/close">
    ${v.scores.map((s) => html`<fieldset data-objective="${s.objective.id}"><legend>${s.objective.title}: final score ${s.finalScoreBp === null ? 'none' : v.formatScore(s.finalScoreBp)}</legend>
      <table><thead><tr><th scope="col">Key result</th><th scope="col">Final progress</th><th scope="col">Value</th><th scope="col">Carry forward</th></tr></thead>
      <tbody>${s.krs.map((k) => {
        const pct = Math.floor((k.finalBp + 50) / 100);
        return html`<tr data-kr="${k.kr.id}">
        <td>${k.kr.title}<div class="small">Owner: ${v.peopleById.get(k.kr.owner_id) ? v.peopleById.get(k.kr.owner_id).name : 'Unknown'}</div></td>
        <td><strong>${pct}%</strong></td>
        <td>${formatValue(k.kr.current_x100, k.kr.metric, k.kr.unit)} of ${formatValue(k.kr.target_x100, k.kr.metric, k.kr.unit)}</td>
        <td>${k.finalBp < 10000
          ? html`<label style="font-weight:400;margin:0"><input type="checkbox" name="carry_${k.kr.id}" value="1" ${v.chosen.has(k.kr.id) ? raw('checked') : ''}> Carry forward "${k.kr.title}" to ${nextName}</label>`
          : html`<span class="muted">Done, nothing to carry</span>`}</td>
      </tr>`;
      })}</tbody></table>
    </fieldset>`)}
    <div class="actions"><button type="submit" class="danger">Close ${c.name} and record final scores</button> <a href="/cycles">Cancel</a></div>
  </form>`;
  return layout(ctx, { title: `Close ${c.name}`, active: 'cycles', body });
}

module.exports = {
  cyclesPage, closeCyclePage,
  layout, messagePage, signInPage, homePage, newObjectivePage, objectiveEditorPage, peoplePage, settingsPage,
  keyResultPage, checkInPage, myCheckInsPage, outboxPage, krToForm, alignmentPage,
};
