// HTML helpers and the page layout (server-rendered, small inline JS, phone-friendly).

import { formatLongDate, formatTime, zonedParts } from './dates.js';

export function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Tagged template: interpolations are escaped unless wrapped with raw(). */
export function html(strings, ...values) {
  let out = '';
  strings.forEach((s, i) => {
    out += s;
    if (i < values.length) out += renderValue(values[i]);
  });
  return raw(out);
}

class Raw {
  constructor(s) {
    this.s = s;
  }
  toString() {
    return this.s;
  }
}

export function raw(s) {
  return new Raw(String(s));
}

function renderValue(v) {
  if (v === null || v === undefined || v === false) return '';
  if (v instanceof Raw) return v.s;
  if (Array.isArray(v)) return v.map(renderValue).join('');
  return esc(v);
}

const CSS = `
:root { --ink:#1d2433; --muted:#5b6475; --line:#d9dde5; --bg:#f6f7f9; --card:#fff; --accent:#1f5fbf; --warn:#9a3b00; --bad:#a1001b; --ok:#16692f; --dev:#5b2a86; }
* { box-sizing: border-box; }
body { margin:0; font: 16px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color:var(--ink); background:var(--bg); }
a { color: var(--accent); }
header.top { background:#fff; border-bottom:1px solid var(--line); }
.bar { max-width:1100px; margin:0 auto; padding:10px 16px; display:flex; flex-wrap:wrap; gap:8px 16px; align-items:center; }
.brand { font-weight:700; text-decoration:none; color:var(--ink); }
.brand small { font-weight:400; color:var(--muted); }
nav.menu { display:flex; flex-wrap:wrap; gap:4px 12px; align-items:center; }
nav.menu a { text-decoration:none; padding:4px 2px; }
nav.menu a.here { font-weight:600; border-bottom:2px solid var(--accent); }
.spacer { flex:1; }
.who { color:var(--muted); font-size:14px; }
.devbar { background:#f1eaf8; border-bottom:1px solid #d9c8ea; font-size:14px; }
.devbar .bar { padding:6px 16px; }
.devtag { background:var(--dev); color:#fff; border-radius:4px; padding:1px 6px; font-size:12px; font-weight:600; letter-spacing:.02em; }
.clockmoved { background:#fff4d6; border:1px solid #e7c96b; border-radius:4px; padding:2px 8px; font-weight:600; }
main { max-width:1100px; margin:0 auto; padding:16px; }
h1 { font-size:24px; margin:8px 0 12px; }
h2 { font-size:19px; margin:20px 0 8px; }
h3 { font-size:16px; margin:16px 0 6px; }
.card { background:var(--card); border:1px solid var(--line); border-radius:8px; padding:14px 16px; margin:12px 0; }
.note { background:#eef4ff; border:1px solid #c9daf8; border-radius:6px; padding:8px 12px; }
.flash { background:#e8f6ec; border:1px solid #b6e0c2; border-radius:6px; padding:8px 12px; }
.error { background:#fdecee; border:1px solid #f3b9c1; color:var(--bad); border-radius:6px; padding:8px 12px; font-weight:600; }
.warn { color:var(--warn); }
.muted { color:var(--muted); }
.tablewrap { overflow-x:auto; }
table { border-collapse:collapse; width:100%; background:#fff; }
th, td { text-align:left; padding:8px 10px; border-bottom:1px solid var(--line); vertical-align:top; }
th { font-size:13px; text-transform:uppercase; letter-spacing:.03em; color:var(--muted); }
.tag { display:inline-block; font-size:12px; border-radius:10px; padding:1px 8px; border:1px solid var(--line); background:#f3f4f7; white-space:nowrap; }
.tag.usable { background:#e8f6ec; border-color:#b6e0c2; color:var(--ok); }
.tag.incomplete { background:#fff4e5; border-color:#f0cf9c; color:var(--warn); }
.tag.inactive { background:#eceef2; color:var(--muted); }
.tag.internal { background:#fbeef6; border-color:#e9bcd8; color:#7a1f57; }
form.inline { display:inline; }
label { display:block; font-weight:600; margin:10px 0 4px; }
label.check { display:flex; gap:8px; align-items:center; font-weight:400; }
input[type=text], input[type=email], input[type=number], input[type=date], input[type=time], select, textarea {
  font:inherit; padding:8px 10px; border:1px solid #b9c0cc; border-radius:6px; width:100%; max-width:520px; background:#fff; }
textarea { min-height:70px; }
input[type=checkbox] { width:18px; height:18px; }
button, .button { font:inherit; padding:7px 14px; border-radius:6px; border:1px solid #b9c0cc; background:#fff; color:var(--ink); cursor:pointer; text-decoration:none; display:inline-block; }
button.primary, .button.primary { background:var(--accent); border-color:var(--accent); color:#fff; }
button.danger { color:var(--bad); border-color:#e3a3ad; }
button.small { padding:3px 9px; font-size:14px; }
.actions { display:flex; flex-wrap:wrap; gap:6px; align-items:center; }
.row { display:flex; flex-wrap:wrap; gap:12px; align-items:flex-end; }
.row > div { flex:1 1 180px; }
ul.example { padding-left:20px; }
.task-list { list-style:none; padding:0; margin:0; }
.task-list li { border-bottom:1px solid var(--line); padding:10px 0; }
.task-list li:last-child { border-bottom:0; }
.task-meta { color:var(--muted); font-size:14px; }
details > summary { cursor:pointer; font-weight:600; margin:8px 0; }
.people-pick { display:grid; grid-template-columns:repeat(auto-fill, minmax(220px, 1fr)); gap:8px; }
.people-pick button { width:100%; text-align:left; }
.board { display:grid; grid-template-columns:repeat(4, minmax(0, 1fr)); gap:12px; align-items:start; }
.col { background:#eef0f4; border-radius:8px; padding:8px 10px; min-width:0; }
.col h2 { font-size:16px; margin:4px 0 8px; }
.cards { list-style:none; margin:0; padding:0; display:grid; gap:8px; }
.pcard { background:#fff; border:1px solid var(--line); border-radius:8px; padding:10px 12px; }
.pcard-link { text-decoration:none; color:var(--ink); }
.pcard-link .pname { color:var(--muted); }
.progress-row { display:flex; align-items:center; gap:8px; margin:6px 0; }
.progress { flex:1; height:8px; background:#e3e6ec; border-radius:4px; overflow:hidden; min-width:60px; display:inline-block; vertical-align:middle; }
.progress > span { display:block; height:100%; background:var(--ok); }
.pct { font-size:14px; font-weight:600; margin-left:6px; }
.card-flags { display:flex; flex-wrap:wrap; gap:4px 10px; font-size:14px; }
.overdue { color:var(--bad); font-weight:600; }
.duetoday { color:var(--warn); font-weight:600; }
.since { color:var(--muted); }
.tag.hold { background:#fff4d6; border-color:#e7c96b; color:#7a5a00; }
.filters .row > div { flex:1 1 160px; }
dl.facts { display:grid; grid-template-columns:repeat(auto-fill, minmax(170px, 1fr)); gap:6px 16px; margin:0 0 12px; }
dl.facts dt { font-size:13px; color:var(--muted); text-transform:uppercase; letter-spacing:.03em; }
dl.facts dd { margin:0; }
ol.tracker { list-style:none; display:grid; grid-template-columns:repeat(4, 1fr); gap:6px; padding:0; margin:0; }
ol.tracker li { border:1px solid var(--line); border-radius:6px; padding:6px 8px; background:#f7f8fa; display:flex; flex-direction:column; }
ol.tracker li.stage-done { background:#e8f6ec; border-color:#b6e0c2; }
ol.tracker li.stage-current { background:#eef4ff; border-color:var(--accent); border-width:2px; }
form.tick { display:flex; gap:8px; align-items:center; }
.check-label { display:inline; font-weight:600; margin:0; }
.task-skipped .check-label { color:var(--muted); }
.task-actions { margin-top:6px; }
details.skip { display:inline-block; }
details.skip > summary { list-style:none; margin:0; font-weight:400; }
details.skip[open] { display:block; width:100%; }
.comment-text { white-space:pre-wrap; margin:4px 0; }
.small-text { font-size:13px; }
.starts-after { font-style:italic; }
.mail-body { white-space:pre-wrap; font:inherit; margin:0; }
details.reassign { margin-top:6px; }
details.reassign > summary { list-style:none; font-weight:400; margin:0; }
.lifecycle form { margin:6px 0; }
.handoff-list li { display:grid; gap:2px; }
#client-link input[readonly] { background:#f7f8fa; }
@media (max-width: 800px) {
  .board { grid-template-columns:1fr; }
  ol.tracker { grid-template-columns:repeat(2, 1fr); }
}
@media (max-width: 640px) {
  .bar { padding:8px 12px; }
  main { padding:12px; }
  th, td { padding:6px 8px; }
  .hide-sm { display:none; }
}
`;

/**
 * ctx: { user, dev, clock, settings, activePeople, path }
 */
export function layout(ctx, { title, body }) {
  const { user, dev, clock, settings } = ctx;
  const tz = settings.time_zone;
  const navLink = (href, label) => html`<a href="${href}" class="${ctx.path === href || ctx.path.startsWith(`${href}/`) ? 'here' : ''}">${label}</a>`;
  let clockInfo = '';
  if (dev && clock.isMoved()) {
    const now = clock.now();
    const p = zonedParts(now, tz);
    clockInfo = html`<span class="clockmoved" id="app-clock" title="The development clock has been moved">App date: ${formatLongDate(p.date)} · ${formatTime(now, tz)} (${tz})</span>`;
  }
  const devbar = dev
    ? html`<div class="devbar"><div class="bar">
        <span class="devtag">DEVELOPMENT</span>
        ${user
          ? html`<form method="post" action="/dev/signin-as" class="inline" id="signin-as-form">
              <label for="signin-as" class="check" style="display:inline-flex;margin:0">Sign in as
                <select id="signin-as" name="person_id" onchange="this.form.submit()" style="width:auto">
                  ${ctx.activePeople.map((p) => html`<option value="${p.id}" ${user && user.id === p.id ? raw('selected') : ''}>${p.name}${p.is_admin ? ' (admin)' : ''}</option>`)}
                </select>
              </label>
              <noscript><button class="small">Switch</button></noscript>
            </form>`
          : ''}
        ${clockInfo}
        <span class="spacer"></span>
        ${user && user.is_admin ? html`<a href="/admin/settings#dev">Clock and seed data</a>` : ''}
      </div></div>`
    : '';
  const nav = user
    ? html`<nav class="menu" aria-label="Main">
        <a href="/" class="${ctx.path === '/' ? 'here' : ''}">Board</a>
        ${navLink('/my-tasks', 'My tasks')}
        ${navLink('/projects', 'Projects')}
        ${navLink('/handoffs', 'Handoffs')}
        ${user.is_admin
          ? html`<span class="muted">Admin:</span>${navLink('/admin/people', 'People')}${navLink('/admin/templates', 'Templates')}${navLink('/admin/settings', 'Settings')}${navLink('/admin/outbox', 'Outbox')}`
          : ''}
      </nav>
      <span class="spacer"></span>
      <span class="who">${user.name}${user.is_admin ? ' · admin' : ''}</span>
      <form method="post" action="/signout" class="inline"><button class="small">Sign out</button></form>`
    : html`<span class="spacer"></span>`;
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · Client Onboarding Tracker</title>
<style>${raw(CSS)}</style>
</head>
<body>
<header class="top"><div class="bar">
  <a class="brand" href="/">Client Onboarding Tracker <small>${settings.company_name}</small></a>
  ${nav}
</div></header>
${devbar}
<main id="main">
${body}
</main>
</body>
</html>`.toString();
}

export function flash(msg) {
  return msg ? html`<p class="flash" role="status">${msg}</p>` : '';
}

export function errorBox(err) {
  return err ? html`<p class="error" role="alert" id="form-error">${err}</p>` : '';
}

export function checked(b) {
  return b ? raw('checked') : '';
}

export function selected(b) {
  return b ? raw('selected') : '';
}
