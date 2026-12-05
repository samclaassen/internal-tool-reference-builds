'use strict';
// Server-rendered HTML. Every button calls the JSON API with fetch and shows
// the server's error message inline; nothing on a page saves by itself.

const dates = require('./dates');
const { clockState } = require('./context');

function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function slug(text) {
  return String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

function jsonScript(id, data) {
  return `<script type="application/json" id="${id}">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>`;
}

const CSS = `
*{box-sizing:border-box}
body{margin:0;font:15px/1.45 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#1d232a;background:#f7f7f5}
a{color:#1f5fbf}
.devbar{background:#2b2d42;color:#f3f3f3;padding:6px 12px;display:flex;flex-wrap:wrap;gap:8px 14px;align-items:center;font-size:13px}
.devbar strong{color:#ffd166}
.devbar select,.devbar input,.devbar button{font-size:13px}
.devbar .err{color:#ffb4a2}
header.top{background:#fff;border-bottom:1px solid #ddd;padding:10px 16px;display:flex;flex-wrap:wrap;gap:8px 18px;align-items:center}
header.top .brand{font-weight:700}
header.top nav a{margin-right:12px;text-decoration:none}
header.top nav a.on{font-weight:700;text-decoration:underline}
header.top .who{margin-left:auto;color:#555}
main{padding:16px;max-width:1200px}
h1{font-size:22px;margin:4px 0 12px}
.subnav a{margin-right:14px}
.table-wrap{overflow-x:auto;background:#fff;border:1px solid #ddd;border-radius:6px}
table{border-collapse:collapse;width:100%}
th,td{text-align:left;padding:7px 10px;border-bottom:1px solid #eee;vertical-align:top;white-space:nowrap}
th{background:#fafafa;font-weight:600;font-size:13px;color:#444}
tr.inactive td{color:#888}
.err{color:#b00020;font-weight:600}
.err:empty{display:none}
.panel{background:#fff;border:1px solid #ddd;border-radius:6px;padding:14px;margin:14px 0;max-width:720px}
.panel label{display:block;margin:6px 0 2px;font-size:13px;color:#444}
.panel input[type=text],.panel input[type=email],.panel input[type=date],.panel select{padding:6px;font-size:15px;width:100%;max-width:360px}
.days{display:grid;grid-template-columns:repeat(7,minmax(54px,1fr));gap:6px;max-width:520px}
.days input{width:100%;padding:6px}
.skills-pick label{display:inline-block;margin-right:12px;color:#1d232a;font-size:14px}
button{padding:6px 12px;font-size:14px;cursor:pointer}
.actions{margin-top:12px;display:flex;gap:8px;flex-wrap:wrap}
.muted{color:#666}
.notice{background:#fff3cd;border:1px solid #ffe08a;padding:8px 12px;border-radius:6px;display:inline-block}
.controls{display:flex;flex-wrap:wrap;gap:8px 12px;align-items:center;margin:0 0 12px}
.controls a.btn,.btn{display:inline-block;padding:6px 12px;border:1px solid #bbb;border-radius:4px;background:#fff;color:#1d232a;text-decoration:none;font-size:14px}
.btn.primary,.controls a.btn.primary,button.primary{background:#1f5fbf;border-color:#1f5fbf;color:#fff}
table.grid th,table.grid td{text-align:center;padding:6px 8px}
table.grid th.person,table.grid td.person{text-align:left;position:sticky;left:0;background:#fff;z-index:1;min-width:170px;border-right:1px solid #eee}
table.grid th.person{background:#fafafa}
table.grid th.current{background:#e6efff;color:#1f3f7f}
table.grid td.current{background:#f3f7ff}
table.grid tr.me td{background:#fffbe6}
table.grid tr.me td.person{background:#fff4c2;font-weight:600}
table.grid tr.team td{background:#f4f4f4;font-weight:600;border-top:2px solid #ccc}
table.grid tr.team td.person{background:#eee}
table.grid td a.cell{display:block;color:inherit;text-decoration:none;border-radius:4px;padding:2px 4px}
table.grid td a.cell:hover{background:#eef3fb}
.sub{display:block;font-size:12px;color:#666;font-weight:400}
.st{display:block;font-size:12px;font-weight:600;min-height:1em}
.st-over{color:#fff;background:#c62828;border-radius:3px;padding:0 4px}
.st-tentative_over{color:#5c3b00;background:#ffc04d;border-radius:3px;padding:0 4px}
.st-off{color:#fff;background:#8a8f98;border-radius:3px;padding:0 4px}
.lines{list-style:none;padding:0;margin:6px 0}
.lines li{padding:3px 0}
.panel h2{margin-top:0;font-size:18px}
.panel textarea{width:100%;max-width:480px;padding:6px;font:inherit}
.panel input.hours{width:90px;padding:6px;font-size:15px}
.row{display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end}
.preview{background:#f6f9ff;border:1px solid #cfdcf5;border-radius:6px;padding:10px 12px;margin-top:12px}
.confirm{background:#fff4f4;border:1px solid #f0c4c4;border-radius:6px;padding:10px 12px;margin-top:10px}
.neg{color:#c62828;font-weight:600}
.flag{font-weight:600}
.flag-over_budget{color:#c62828}
.flag-tentative_over_budget{color:#9a6200}
.project-meta{color:#444}
td.wk{text-align:right;min-width:44px}
`;

const CLIENT_JS = `
async function api(method, url, body) {
  const opts = { method, credentials: 'same-origin', headers: {} };
  if (body !== undefined) { opts.headers['content-type'] = 'application/json'; opts.body = JSON.stringify(body); }
  const res = await fetch(url, opts);
  let data = null;
  try { data = await res.json(); } catch (e) {}
  if (!res.ok) { const err = new Error((data && data.error) || ('Request failed (' + res.status + ')')); err.status = res.status; throw err; }
  return data;
}
function tid(id) { return document.querySelector('[data-testid="' + id + '"]'); }
function showError(id, msg) { const el = tid(id); if (el) { el.textContent = msg || ''; } }
`;

function devToolbar(ctx, people) {
  const clock = clockState(ctx);
  const mode = !ctx.emailProvider ? 'log' : ctx.emailProvider.name === 'fail' || ctx.emailProvider.name === 'send' ? ctx.emailProvider.name : 'configured';
  const modes = [
    ['log', 'none configured (logged)'],
    ['fail', 'every send fails'],
    ['send', 'test sender (sent)'],
  ];
  if (mode === 'configured') modes.push(['configured', 'configured provider']);
  const emailOptions = modes
    .map(([v, label]) => `<option value="${v}"${v === mode ? ' selected' : ''}>${esc(label)}</option>`)
    .join('');
  const options = people
    .map((p) => `<option value="${esc(p.id)}">${esc(p.name)} (${esc(p.role)}${p.active ? '' : ', inactive'})</option>`)
    .join('');
  return `<div class="devbar" data-testid="dev-toolbar">
  <strong>Development</strong>
  <span>Sign in as <select data-testid="dev-sign-in-as" id="dev-sign-in-as">${options}</select>
  <button type="button" data-testid="dev-sign-in-button" onclick="devSignIn()">Sign in</button></span>
  <span data-testid="dev-clock">${esc(clock.label)}</span>
  <span><input type="datetime-local" data-testid="dev-clock-input" id="dev-clock-input" value="${esc(clock.today + 'T' + clock.time)}">
  <button type="button" data-testid="dev-clock-set" onclick="devSetClock()">Set clock</button></span>
  <button type="button" data-testid="dev-clock-plus-day" onclick="devAdvance(1)">+1 day</button>
  <button type="button" data-testid="dev-clock-plus-week" onclick="devAdvance(7)">+1 week</button>
  <button type="button" data-testid="dev-reset" onclick="devReset()">Reset to seed data</button>
  <span>Email <select data-testid="dev-email-mode" id="dev-email-mode" onchange="devEmailMode(this.value)">${emailOptions}</select></span>
  <span class="err" data-testid="dev-toolbar-error"></span>
</div>
<script>
async function devSignIn() {
  showError('dev-toolbar-error', '');
  try { await api('POST', '/api/dev/sign-in-as', { person_id: document.getElementById('dev-sign-in-as').value }); location.href = '/'; }
  catch (e) { if (e.status === 403) { location.href = '/sign-in?denied=1'; } else { showError('dev-toolbar-error', e.message); } }
}
async function devSetClock() {
  showError('dev-toolbar-error', '');
  try { await api('POST', '/api/dev/clock', { local: document.getElementById('dev-clock-input').value }); location.reload(); }
  catch (e) { showError('dev-toolbar-error', e.message); }
}
async function devAdvance(days) {
  showError('dev-toolbar-error', '');
  try { await api('POST', '/api/dev/clock/advance', { days }); location.reload(); }
  catch (e) { showError('dev-toolbar-error', e.message); }
}
async function devEmailMode(mode) {
  showError('dev-toolbar-error', '');
  try { await api('POST', '/api/dev/email', { mode }); }
  catch (e) { showError('dev-toolbar-error', e.message); }
}
async function devReset() {
  showError('dev-toolbar-error', '');
  try { await api('POST', '/api/dev/reset', {}); location.reload(); }
  catch (e) { showError('dev-toolbar-error', e.message); }
}
</script>`;
}

/**
 * Navigation from section 10: Schedule (home), Projects, Who has time and Time
 * off for everyone, Export for planners and admins, Admin for admins.
 */
function header(person, active) {
  if (!person) return `<header class="top"><span class="brand">Capacity Planner</span></header>`;
  const links = [
    `<a href="/" class="${active === 'home' ? 'on' : ''}" data-testid="nav-schedule">Schedule</a>`,
    `<a href="/projects" class="${active === 'projects' ? 'on' : ''}" data-testid="nav-projects">Projects</a>`,
    `<a href="/who-has-time" class="${active === 'who-has-time' ? 'on' : ''}" data-testid="nav-who-has-time">Who has time</a>`,
    `<a href="/time-off" class="${active === 'time-off' ? 'on' : ''}" data-testid="nav-time-off">Time off</a>`,
  ];
  if (person.role === 'admin' || person.role === 'planner') {
    links.push(`<a href="/export" class="${active === 'export' ? 'on' : ''}" data-testid="nav-export">Export</a>`);
  }
  if (person.role === 'admin') links.push(`<a href="/admin/people" class="${active === 'admin' ? 'on' : ''}" data-testid="nav-admin">Admin</a>`);
  return `<header class="top"><span class="brand">Capacity Planner</span>
  <nav>${links.join('')}</nav>
  <span class="who" data-testid="signed-in-as">${esc(person.name)} · ${esc(person.role)}
  <button type="button" data-testid="sign-out" onclick="api('POST','/api/sign-out',{}).then(()=>location.href='/sign-in')">Sign out</button></span>
</header>`;
}

function layout(ctx, { title, person, active, body, devPeople }) {
  const toolbar = !ctx.production && devPeople ? devToolbar(ctx, devPeople) : '';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · Capacity Planner</title><style>${CSS}</style>
<script>${CLIENT_JS}</script></head>
<body>${toolbar}${header(person, active)}<main>${body}</main></body></html>`;
}

function messagePage(message) {
  return `<p class="err" data-testid="page-error">${esc(message)}</p>`;
}

function adminSubnav(activeTab) {
  const tab = (key, href, label) =>
    `<a href="${href}" data-testid="admin-tab-${key}"${activeTab === key ? ' style="font-weight:700"' : ''}>${label}</a>`;
  return `<p class="subnav">${tab('people', '/admin/people', 'People')}${tab('skills', '/admin/skills', 'Skills')}${tab('holidays', '/admin/holidays', 'Holidays')}${tab('outbox', '/admin/outbox', 'Outbox')}</p>`;
}

function homePage(ctx, person) {
  return `<h1>Schedule</h1>
<p>Signed in as <strong>${esc(person.name)}</strong> (${esc(person.role)}).</p>
<p class="notice" data-testid="home-notice">The Schedule, bookings and projects come in a later phase.</p>`;
}

function signInPage(ctx, { denied }) {
  const msg = denied ? 'Ask an admin to add you.' : '';
  const how = ctx.production
    ? `<p>Sign in with your ${esc(ctx.emailDomain)} Google account.</p>
<button type="button" data-testid="google-sign-in" onclick="api('POST','/auth/google',{}).then(()=>location.href='/').catch(e=>showError('signin-error', e.message))">Sign in with Google</button>`
    : `<p>Development: use “Sign in as” in the toolbar above.</p>`;
  return `<h1>Sign in</h1>
<p class="err" data-testid="signin-error">${esc(msg)}</p>
${how}`;
}

// ---------------------------------------------------------------- People

function peoplePage(ctx, people, skills) {
  const rows = people
    .map((p) => {
      const s = slug(p.name);
      return `<tr data-testid="person-row-${s}" data-person-id="${esc(p.id)}" class="${p.active ? '' : 'inactive'}">
  <td data-testid="person-name">${esc(p.name)}</td>
  <td data-testid="person-email">${esc(p.email)}</td>
  <td data-testid="person-title">${esc(p.title || '')}</td>
  <td data-testid="person-role">${esc(p.role)}</td>
  <td data-testid="person-on-schedule">${p.on_schedule ? 'Yes' : 'No'}</td>
  <td data-testid="person-weekly-hours">${esc(p.weekly_hours_label)}</td>
  <td data-testid="person-skills">${esc(p.skills.map((k) => k.name).join(', '))}</td>
  <td data-testid="person-active">${p.active ? 'Active' : 'Inactive'}</td>
  <td><button type="button" data-testid="person-edit-${s}" onclick="editPerson('${esc(p.id)}')">Edit</button>
  ${
    p.active
      ? `<button type="button" data-testid="person-deactivate-${s}" onclick="setActive('${esc(p.id)}', false)">Deactivate</button>`
      : `<button type="button" data-testid="person-reactivate-${s}" onclick="setActive('${esc(p.id)}', true)">Reactivate</button>`
  }</td>
</tr>`;
    })
    .join('\n');

  const dayInputs = dates.DAY_KEYS.map(
    (d, i) => `<div><label for="pf-${d}">${dates.DAY_NAMES[i]}</label><input type="text" inputmode="decimal" id="pf-${d}" name="${d}" data-testid="person-form-${d}"></div>`
  ).join('');
  const skillChecks = skills
    .map((k) => `<label><input type="checkbox" name="skill" value="${esc(k.id)}" data-testid="person-form-skill-${slug(k.name)}"> ${esc(k.name)}</label>`)
    .join('');

  return `<h1>Admin → People</h1>
${adminSubnav('people')}
<p class="err" data-testid="people-error" id="people-error"></p>
<p><button type="button" data-testid="person-add" onclick="newPerson()">Add person</button></p>
<div class="table-wrap"><table data-testid="people-table">
<thead><tr><th>Name</th><th>Email</th><th>Title</th><th>Role</th><th>On the schedule</th><th>Weekly hours</th><th>Skills</th><th>Active</th><th></th></tr></thead>
<tbody>${rows}</tbody></table></div>

<form class="panel" id="person-form" data-testid="person-form" hidden onsubmit="savePerson(event)">
  <h2 id="pf-heading" data-testid="person-form-heading" style="margin-top:0;font-size:18px">Add person</h2>
  <p class="err" data-testid="person-form-error"></p>
  <input type="hidden" id="pf-id">
  <label for="pf-name">Name</label><input type="text" id="pf-name" data-testid="person-form-name" maxlength="200">
  <label for="pf-email">Email</label><input type="email" id="pf-email" data-testid="person-form-email">
  <label for="pf-title">Title (optional)</label><input type="text" id="pf-title" data-testid="person-form-title">
  <label for="pf-role">Role</label>
  <select id="pf-role" data-testid="person-form-role"><option value="member">member</option><option value="planner">planner</option><option value="admin">admin</option></select>
  <label><input type="checkbox" id="pf-on-schedule" data-testid="person-form-on-schedule"> On the schedule</label>
  <label>Working hours per day</label>
  <div class="days">${dayInputs}</div>
  <label>Skills</label>
  <div class="skills-pick">${skillChecks || '<span class="muted">No skills yet.</span>'}</div>
  <div class="actions"><button type="submit" data-testid="person-form-save">Save</button>
  <button type="button" data-testid="person-form-cancel" onclick="document.getElementById('person-form').hidden = true">Cancel</button></div>
</form>
${jsonScript('people-data', people)}
<script>
const PEOPLE = JSON.parse(document.getElementById('people-data').textContent);
const DAYS = ${JSON.stringify(dates.DAY_KEYS)};
function fillForm(p) {
  const f = document.getElementById('person-form');
  f.hidden = false;
  showError('person-form-error', '');
  document.getElementById('pf-heading').textContent = p ? 'Edit ' + p.name : 'Add person';
  document.getElementById('pf-id').value = p ? p.id : '';
  document.getElementById('pf-name').value = p ? p.name : '';
  document.getElementById('pf-email').value = p ? p.email : '';
  document.getElementById('pf-title').value = p ? (p.title || '') : '';
  document.getElementById('pf-role').value = p ? p.role : 'member';
  document.getElementById('pf-on-schedule').checked = p ? p.on_schedule : true;
  const defaults = { mon: 8, tue: 8, wed: 8, thu: 8, fri: 8, sat: 0, sun: 0 };
  for (const d of DAYS) document.getElementById('pf-' + d).value = p ? p.hours[d] : defaults[d];
  const mine = new Set(p ? p.skills.map(s => s.id) : []);
  for (const box of f.querySelectorAll('input[name=skill]')) box.checked = mine.has(box.value);
  f.scrollIntoView({ behavior: 'smooth' });
}
function newPerson() { fillForm(null); }
function editPerson(id) { fillForm(PEOPLE.find(p => p.id === id)); }
async function savePerson(ev) {
  ev.preventDefault();
  showError('person-form-error', '');
  const f = document.getElementById('person-form');
  const id = document.getElementById('pf-id').value;
  const hours = {};
  for (const d of DAYS) hours[d] = document.getElementById('pf-' + d).value.trim();
  const body = {
    name: document.getElementById('pf-name').value,
    email: document.getElementById('pf-email').value,
    title: document.getElementById('pf-title').value,
    role: document.getElementById('pf-role').value,
    on_schedule: document.getElementById('pf-on-schedule').checked,
    hours,
    skill_ids: [...f.querySelectorAll('input[name=skill]:checked')].map(b => b.value),
  };
  try {
    if (id) await api('PATCH', '/api/admin/people/' + encodeURIComponent(id), body);
    else await api('POST', '/api/admin/people', body);
    location.reload();
  } catch (e) { showError('person-form-error', e.message); }
}
async function setActive(id, active) {
  showError('people-error', '');
  try {
    await api('POST', '/api/admin/people/' + encodeURIComponent(id) + (active ? '/reactivate' : '/deactivate'), {});
    location.reload();
  } catch (e) { showError('people-error', e.message); }
}
</script>`;
}

// ---------------------------------------------------------------- Skills

function skillsPage(ctx, skills) {
  const rows = skills
    .map((k) => {
      const s = slug(k.name);
      return `<tr data-testid="skill-row-${s}" data-skill-id="${esc(k.id)}">
  <td data-testid="skill-name">${esc(k.name)}</td>
  <td data-testid="skill-count">${k.active_people}</td>
  <td><button type="button" data-testid="skill-rename-${s}" onclick="startRename('${esc(k.id)}')">Rename</button>
  <button type="button" data-testid="skill-delete-${s}" onclick="askDelete('${esc(k.id)}')">Delete</button></td>
</tr>`;
    })
    .join('\n');
  return `<h1>Admin → Skills</h1>
${adminSubnav('skills')}
<p class="err" data-testid="skills-error"></p>
<div class="panel" id="skill-delete-panel" data-testid="skill-delete-panel" hidden>
  <p data-testid="skill-delete-question" id="skill-delete-question"></p>
  <button type="button" data-testid="skill-delete-confirm" onclick="confirmDelete()">Remove</button>
  <button type="button" data-testid="skill-delete-cancel" onclick="document.getElementById('skill-delete-panel').hidden = true">Cancel</button>
</div>
<div class="panel" id="skill-rename-panel" data-testid="skill-rename-panel" hidden>
  <label for="skill-rename-input">New name</label>
  <input type="text" id="skill-rename-input" data-testid="skill-rename-input">
  <div class="actions"><button type="button" data-testid="skill-rename-save" onclick="saveRename()">Save</button>
  <button type="button" data-testid="skill-rename-cancel" onclick="document.getElementById('skill-rename-panel').hidden = true">Cancel</button></div>
</div>
<div class="table-wrap"><table data-testid="skills-table">
<thead><tr><th>Skill</th><th>Active people</th><th></th></tr></thead>
<tbody>${rows}</tbody></table></div>
<form class="panel" onsubmit="addSkill(event)">
  <label for="skill-name-input">New skill</label>
  <input type="text" id="skill-name-input" data-testid="skill-name-input">
  <div class="actions"><button type="submit" data-testid="skill-add">Add skill</button></div>
</form>
${jsonScript('skills-data', skills)}
<script>
const SKILLS = JSON.parse(document.getElementById('skills-data').textContent);
let pendingDelete = null, pendingRename = null;
async function addSkill(ev) {
  ev.preventDefault();
  showError('skills-error', '');
  try { await api('POST', '/api/admin/skills', { name: document.getElementById('skill-name-input').value }); location.reload(); }
  catch (e) { showError('skills-error', e.message); }
}
async function askDelete(id) {
  showError('skills-error', '');
  try {
    const q = await api('GET', '/api/admin/skills/' + encodeURIComponent(id) + '/delete-question');
    pendingDelete = id;
    document.getElementById('skill-delete-question').textContent = q.question;
    document.getElementById('skill-delete-panel').hidden = false;
  } catch (e) { showError('skills-error', e.message); }
}
async function confirmDelete() {
  showError('skills-error', '');
  try { await api('DELETE', '/api/admin/skills/' + encodeURIComponent(pendingDelete)); location.reload(); }
  catch (e) { document.getElementById('skill-delete-panel').hidden = true; showError('skills-error', e.message); }
}
function startRename(id) {
  pendingRename = id;
  document.getElementById('skill-rename-input').value = SKILLS.find(s => s.id === id).name;
  document.getElementById('skill-rename-panel').hidden = false;
}
async function saveRename() {
  showError('skills-error', '');
  try { await api('PATCH', '/api/admin/skills/' + encodeURIComponent(pendingRename), { name: document.getElementById('skill-rename-input').value }); location.reload(); }
  catch (e) { showError('skills-error', e.message); }
}
</script>`;
}

// -------------------------------------------------------------- Holidays

function holidaysPage(ctx, { year, years, holidays }) {
  const options = years.map((y) => `<option value="${y}"${y === year ? ' selected' : ''}>${y}</option>`).join('');
  const rows = holidays
    .map(
      (h) => `<tr data-testid="holiday-row-${esc(h.date)}" data-holiday-id="${esc(h.id)}">
  <td data-testid="holiday-date">${esc(h.label)}</td>
  <td data-testid="holiday-name">${esc(h.name)}</td>
  <td><button type="button" data-testid="holiday-delete-${esc(h.date)}" onclick="deleteHoliday('${esc(h.id)}')">Delete</button></td>
</tr>`
    )
    .join('\n');
  return `<h1>Admin → Holidays</h1>
${adminSubnav('holidays')}
<p><label>Year <select data-testid="holiday-year" onchange="location.href='/admin/holidays?year=' + this.value">${options}</select></label></p>
<p class="err" data-testid="holidays-error"></p>
<div class="table-wrap"><table data-testid="holidays-table">
<thead><tr><th>Date</th><th>Name</th><th></th></tr></thead>
<tbody>${rows || `<tr data-testid="holidays-empty"><td colspan="3" class="muted">No holidays in ${year}.</td></tr>`}</tbody></table></div>
<form class="panel" onsubmit="addHoliday(event)">
  <label for="holiday-date-input">Date</label><input type="date" id="holiday-date-input" data-testid="holiday-date-input">
  <label for="holiday-name-input">Name</label><input type="text" id="holiday-name-input" data-testid="holiday-name-input">
  <div class="actions"><button type="submit" data-testid="holiday-add">Add holiday</button></div>
</form>
<script>
async function addHoliday(ev) {
  ev.preventDefault();
  showError('holidays-error', '');
  try {
    await api('POST', '/api/admin/holidays', { date: document.getElementById('holiday-date-input').value, name: document.getElementById('holiday-name-input').value });
    location.reload();
  } catch (e) { showError('holidays-error', e.message); }
}
async function deleteHoliday(id) {
  showError('holidays-error', '');
  try { await api('DELETE', '/api/admin/holidays/' + encodeURIComponent(id)); location.reload(); }
  catch (e) { showError('holidays-error', e.message); }
}
</script>`;
}

module.exports = { adminSubnav, esc, slug, jsonScript, layout, messagePage, homePage, signInPage, peoplePage, skillsPage, holidaysPage };
