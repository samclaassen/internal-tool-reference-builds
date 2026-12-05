'use strict';
// HTML helpers. All text that people type goes through esc().

const { fmtClock } = require('./format');
const { toIso } = require('./tz');
const { openCount } = require('./blockers');

function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Tagged template: interpolations are escaped unless wrapped with raw().
class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
function raw(s) { return new Raw(String(s)); }
function html(strings, ...values) {
  let out = '';
  strings.forEach((s, i) => {
    out += s;
    if (i < values.length) out += render(values[i]);
  });
  return raw(out);
}
function render(v) {
  if (v === null || v === undefined || v === false) return '';
  if (v instanceof Raw) return v.s;
  if (Array.isArray(v)) return v.map(render).join('');
  return esc(v);
}

const CSS = `
*{box-sizing:border-box}
body{margin:0;font:16px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#1d232b;background:#f6f7f9}
a{color:#1b5fbf}
.devbar{background:#262b33;color:#f1f1f1;padding:6px 12px;font-size:14px;display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.devbar form{display:inline-flex;gap:4px;align-items:center;margin:0}
.devbar .tag{background:#f2b632;color:#222;border-radius:3px;padding:0 6px;font-weight:600;font-size:12px}
.devbar select,.devbar input,.devbar button{font-size:13px}
header{background:#fff;border-bottom:1px solid #dde1e6;padding:8px 16px;display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between}
header nav{display:flex;gap:14px;flex-wrap:wrap}
header nav a{text-decoration:none;font-weight:600}
header .who{font-size:14px;color:#555;display:flex;gap:8px;align-items:center}
main{max-width:1080px;margin:0 auto;padding:16px}
h1{font-size:1.5rem;margin:.4em 0}
h2{font-size:1.15rem;margin:1.4em 0 .5em}
.card{background:#fff;border:1px solid #dde1e6;border-radius:8px;padding:14px;margin:12px 0}
.table-wrap{overflow-x:auto}
table{border-collapse:collapse;width:100%;background:#fff}
th,td{text-align:left;padding:6px 8px;border-bottom:1px solid #e6e9ed;vertical-align:top}
th{font-size:13px;color:#555;font-weight:600}
.error{background:#fdecea;border:1px solid #f5c2bd;color:#8a1c12;padding:8px 12px;border-radius:6px}
.flash{background:#e8f5ec;border:1px solid #b9e0c4;color:#1d5c2e;padding:8px 12px;border-radius:6px}
.note{color:#555;font-size:14px}
.muted{color:#777}
label{display:block;margin:6px 0 2px;font-weight:600;font-size:14px}
label.inline{display:inline-flex;gap:4px;align-items:center;font-weight:normal;margin-right:10px}
input[type=text],input[type=email],input[type=time],input[type=number],select,textarea{font:inherit;padding:6px 8px;border:1px solid #c5ccd4;border-radius:6px;max-width:100%}
textarea{width:100%;min-height:70px}
button{font:inherit;padding:6px 12px;border-radius:6px;border:1px solid #1b5fbf;background:#1b5fbf;color:#fff;cursor:pointer}
button.secondary{background:#fff;color:#1b5fbf}
button.danger{background:#fff;color:#b3261e;border-color:#b3261e}
button:disabled{opacity:.5;cursor:not-allowed}
.row{display:flex;flex-wrap:wrap;gap:12px}
.row>div{min-width:140px}
.inline-form{display:inline;margin:0}
.badge{display:inline-block;font-size:12px;padding:0 6px;border-radius:10px;background:#e9edf2;color:#333}
.button{display:inline-block;padding:6px 12px;border-radius:6px;border:1px solid #1b5fbf;background:#1b5fbf;color:#fff;text-decoration:none}
.button.secondary{background:#fff;color:#1b5fbf}
.choices{display:flex;flex-wrap:wrap;gap:8px;margin:6px 0}
.choice{display:inline-flex;align-items:center;gap:6px;border:1px solid #c5ccd4;border-radius:20px;padding:6px 12px;font-weight:normal;margin:0;cursor:pointer;background:#fff}
.choice:has(input:checked){border-color:#1b5fbf;background:#e8f0fb}
.pre{white-space:pre-wrap;margin:0 0 8px}
dt{font-weight:600;font-size:14px;color:#444}
dd{margin:0 0 6px}
.big{font-size:1.15rem;font-weight:600}
ul.plain{list-style:none;padding:0}
.badge.late{background:#fde7c8;color:#7a4300}
.tabs{display:flex;gap:16px;margin:8px 0}
.tabs a[aria-current]{font-weight:700;text-decoration:none;border-bottom:2px solid #1b5fbf}
.resolve-form{display:flex;flex-wrap:wrap;gap:6px;align-items:flex-end;margin-top:6px}
.resolve-form label{margin:0;font-weight:normal;font-size:13px;width:100%}
.readonly{background:#f1f3f5;border-radius:6px;padding:6px 8px}
details summary{cursor:pointer;color:#1b5fbf}
.outbox-body{background:#f6f7f9;border-radius:6px;padding:8px;font-size:14px;max-width:60ch;overflow-x:auto}
input[type=date]{font:inherit;padding:6px 8px;border:1px solid #c5ccd4;border-radius:6px}
@media (max-width:600px){main{padding:10px}th,td{padding:5px}}
`;

function layout(ctx, { title, body, status = 200 }) {
  const user = ctx.user;
  const dev = ctx.app.production ? '' : devToolbar(ctx);
  const nav = user ? html`<header>
    <nav data-testid="nav">
      <a href="/" data-testid="nav-today">Today</a>
      <a href="/standups" data-testid="nav-standups">Standups</a>
      <a href="/blockers" data-testid="nav-blockers">Blockers <span class="badge" data-testid="nav-blockers-count">${openCount(ctx.app.db, user, ctx.app.clock.now())}</span></a>
      <a href="/my-settings" data-testid="nav-my-settings">My settings</a>
      ${user.is_admin ? html`<a href="/admin/people" data-testid="nav-admin">Admin</a>` : ''}
    </nav>
    <div class="who"><span data-testid="signed-in-as">${user.name}</span>
      <form method="post" action="/signout" class="inline-form"><button class="secondary" data-testid="sign-out">Sign out</button></form>
    </div>
  </header>` : '';
  const flash = ctx.flash ? html`<p class="flash" role="status" data-testid="flash-message">${ctx.flash}</p>` : '';
  const page = html`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · Async Standups</title><style>${raw(CSS)}</style></head>
<body>${dev}${nav}<main>${flash}${body}</main></body></html>`;
  ctx.sendHtml(status, String(page));
}

function devToolbar(ctx) {
  const now = ctx.app.clock.now();
  const people = ctx.app.db.prepare('SELECT name, email, active FROM person ORDER BY name COLLATE NOCASE').all();
  const back = ctx.url.pathname + ctx.url.search;
  const value = toIso(now).slice(0, 16);
  const current = ctx.user ? ctx.user.email : (ctx.devAttemptEmail || '');
  return html`<div class="devbar" data-testid="dev-toolbar">
  <span class="tag">DEV</span>
  <form method="post" action="/dev/sign-in-as">
    <input type="hidden" name="back" value="${back}">
    <select name="email" data-testid="dev-sign-in-as" aria-label="Sign in as">
      ${people.map((p) => html`<option value="${p.email}"${p.email === current ? raw(' selected') : ''}>${p.name}${p.active ? '' : ' (inactive)'}</option>`)}
    </select>
    <button type="submit" data-testid="dev-sign-in-as-submit">Sign in as</button>
  </form>
  <span data-testid="dev-clock">Now: ${fmtClock(now)}</span>
  <form method="post" action="/dev/clock">
    <input type="hidden" name="back" value="${back}">
    <input type="datetime-local" name="value" value="${value}" data-testid="dev-clock-input" aria-label="Clock (UTC)">
    <button type="submit" data-testid="dev-clock-set">Set (UTC)</button>
  </form>
  <form method="post" action="/dev/clock/plus-hour"><input type="hidden" name="back" value="${back}"><button type="submit" data-testid="dev-clock-plus-hour">+1 hour</button></form>
  <form method="post" action="/dev/clock/plus-day"><input type="hidden" name="back" value="${back}"><button type="submit" data-testid="dev-clock-plus-day">+1 day</button></form>
  <form method="post" action="/dev/reset"><input type="hidden" name="back" value="${back}"><button type="submit" data-testid="dev-reset">Reset to seed data</button></form>
  <form method="post" action="/dev/run-job"><input type="hidden" name="back" value="${back}"><button type="submit" data-testid="dev-run-job">Run scheduled job now</button></form>
</div>`;
}

// Admin sub-navigation: People and Outbox.
function adminNav(current) {
  return html`<nav class="tabs" data-testid="admin-nav">
    <a href="/admin/people" data-testid="admin-nav-people"${current === 'people' ? raw(' aria-current="page"') : ''}>People</a>
    <a href="/admin/outbox" data-testid="admin-nav-outbox"${current === 'outbox' ? raw(' aria-current="page"') : ''}>Outbox</a>
  </nav>`;
}

function errorBox(message) {
  return message ? html`<p class="error" role="alert" data-testid="error-message">${message}</p>` : '';
}

module.exports = { esc, raw, html, layout, errorBox, adminNav };
