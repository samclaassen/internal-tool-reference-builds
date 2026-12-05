// Server-rendered HTML. Everything people type goes through esc() (shown as text, never as HTML).
import { formatDate, localDate, localTime } from './time.js';

export function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Tagged template: interpolated values are escaped unless wrapped with raw(). */
export function html(strings, ...values) {
  let out = '';
  strings.forEach((s, i) => {
    out += s;
    if (i < values.length) out += render(values[i]);
  });
  return raw(out);
}

class Raw {
  constructor(s) { this.s = s; }
  toString() { return this.s; }
}
export const raw = (s) => new Raw(String(s));

function render(v) {
  if (v instanceof Raw) return v.s;
  if (Array.isArray(v)) return v.map(render).join('');
  if (v === false || v == null) return '';
  return esc(v);
}

const CSS = `
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#1d2330;background:#f6f7f9}
a{color:#1f5fbf}
header.top{background:#1d2330;color:#fff;padding:.6rem 1rem;display:flex;flex-wrap:wrap;gap:.4rem 1rem;align-items:center}
header.top .brand{font-weight:700;color:#fff;text-decoration:none;margin-right:auto}
header.top nav{display:flex;flex-wrap:wrap;gap:.2rem .9rem}
header.top nav a{color:#dfe6f3;text-decoration:none;padding:.2rem 0}
header.top nav a.on{color:#fff;border-bottom:2px solid #8fb4ff}
header.top .who{font-size:.9rem;color:#b9c3d6}
main{max-width:1000px;margin:0 auto;padding:1rem}
h1{font-size:1.5rem;margin:.4rem 0 1rem}
h2{font-size:1.15rem;margin:1.6rem 0 .6rem}
.sub{display:flex;flex-wrap:wrap;gap:.4rem;margin:0 0 1rem}
.sub a{padding:.3rem .7rem;border-radius:999px;background:#e6eaf1;text-decoration:none;color:#1d2330}
.sub a.on{background:#1d2330;color:#fff}
.panel{background:#fff;border:1px solid #dde2ea;border-radius:8px;padding:1rem;margin:0 0 1rem}
.alert{padding:.7rem 1rem;border-radius:6px;margin:0 0 1rem;background:#fdecec;border:1px solid #f3b7b7;color:#8a1c1c}
.ok{padding:.7rem 1rem;border-radius:6px;margin:0 0 1rem;background:#eaf7ee;border:1px solid #b5e0c1;color:#17572b}
table.list{width:100%;border-collapse:collapse;background:#fff;border:1px solid #dde2ea;border-radius:8px}
table.list th,table.list td{text-align:left;padding:.5rem .6rem;border-bottom:1px solid #eceff4;vertical-align:top}
table.list th{font-size:.85rem;color:#566074;font-weight:600;background:#f9fafb}
.muted{color:#6b7385}
.inactive{color:#8a1c1c}
form.inline{display:inline}
label{display:block;font-weight:600;margin:.6rem 0 .2rem}
label.check{font-weight:400;display:flex;gap:.4rem;align-items:center}
input[type=text],input[type=email],input[type=search],input[type=date],input[type=time],select,textarea{font:inherit;padding:.45rem .55rem;border:1px solid #c5ccd8;border-radius:6px;width:100%;max-width:28rem;background:#fff}
fieldset{border:1px solid #dde2ea;border-radius:6px;margin:.6rem 0;padding:.4rem .8rem .7rem}
legend{font-weight:600}
button,.button{font:inherit;padding:.45rem .9rem;border-radius:6px;border:1px solid #1f5fbf;background:#1f5fbf;color:#fff;cursor:pointer;text-decoration:none;display:inline-block;min-height:2.3rem}
button.secondary,.button.secondary{background:#fff;color:#1f5fbf}
button.danger{background:#fff;color:#a32020;border-color:#a32020}
.row{display:flex;flex-wrap:wrap;gap:.5rem;align-items:center;margin:.6rem 0}
.row input[type=text]{width:auto;flex:1 1 10rem}
.badge{display:inline-block;font-size:.8rem;font-weight:700;padding:.05rem .5rem;border-radius:999px;vertical-align:baseline}
.badge.verified{background:#e3f4e8;color:#17572b;border:1px solid #9fd3ad}
.badge.unverified{background:#fdecec;color:#8a1c1c;border:1px solid #f0b0b0}
.badge.soon{background:#fff3d6;color:#7a5200;border:1px solid #e8c77a}
.badge.draft,.badge.archived{background:#eceff4;color:#3d4659;border:1px solid #c9d0dc}
.trust-text{color:#3d4659}
ul.cards{list-style:none;padding:0;margin:0 0 1rem}
ul.cards li{background:#fff;border:1px solid #dde2ea;border-radius:8px;padding:.6rem .8rem;margin:0 0 .5rem}
ul.activity{padding-left:1.1rem}
form.search{display:flex;gap:.5rem;margin:0 0 1rem}
form.search input[type=search]{flex:1 1 auto;max-width:none;font-size:1.05rem}
.visually-hidden{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
ul.plain{list-style:none;padding:0;margin:0}ul.plain li{padding:.35rem 0;border-top:1px solid #eceff4}
.score{font-size:1.1rem}
.md p{margin:.3rem 0 .7rem}.md ul,.md ol{margin:.3rem 0 .7rem;padding-left:1.4rem}
.md code,code{background:#eef1f6;padding:.05rem .3rem;border-radius:4px;font-size:.92em}
.md{overflow-wrap:anywhere}
.tag{display:inline-block;background:#e6eaf1;border-radius:4px;padding:0 .4rem;font-size:.9rem}
.diff{font:14px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace;background:#fff;border:1px solid #dde2ea;border-radius:8px;padding:.4rem 0;overflow-x:auto}
.diff div{padding:0 .7rem;white-space:pre-wrap;overflow-wrap:anywhere}
.diff .del{background:#fdecec;color:#8a1c1c}.diff .add{background:#e3f4e8;color:#17572b}
.diff .op{display:inline-block;width:1ch;font-weight:700}
textarea{font:inherit;padding:.45rem .55rem;border:1px solid #c5ccd8;border-radius:6px;width:100%;max-width:40rem;background:#fff}
@media (max-width:640px){
  table.list,table.list tbody,table.list tr,table.list td{display:block;width:100%}
  table.list thead{display:none}
  table.list tr{border-bottom:1px solid #dde2ea;padding:.4rem 0}
  table.list td{border:0;padding:.2rem .7rem}
  table.list td[data-label]::before{content:attr(data-label) ": ";font-weight:600;color:#566074}
  main{padding:.75rem}
}
`;

/**
 * Page layout. ctx: { settings, person, dev, devToolbar (html|null), active (nav key) }
 */
export function page(ctx, { title, body, active = '' }) {
  const person = ctx.person;
  const navItems = person
    ? [
        ['search', '/', 'Search'],
        ['collections', '/collections', 'Collections'],
        ['my', '/my-cards', 'My cards'],
        ...(person.is_admin ? [['insights', '/insights', 'Insights'], ['admin', '/admin', 'Admin']] : []),
      ]
    : [];
  const company = ctx.settings?.company_name || 'Knowledge Base';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · ${esc(company)} Knowledge Base</title>
<style>${CSS}</style>
</head>
<body>
<header class="top">
  <a class="brand" href="/">${esc(company)} Knowledge Base</a>
  ${navItems.length ? `<nav aria-label="Main">${navItems.map(([k, href, label]) => `<a href="${href}"${k === active ? ' class="on" aria-current="page"' : ''}>${esc(label)}</a>`).join('')}</nav>` : ''}
  ${person ? `<span class="who">${esc(person.name)}</span>` : ''}
</header>
<main>
${body}
</main>
${ctx.devToolbar || ''}
</body>
</html>`;
}

export function alertBox(message) {
  return message ? html`<div class="alert" role="alert">${message}</div>` : '';
}

export function okBox(message) {
  return message ? html`<div class="ok" role="status">${message}</div>` : '';
}

const DEV_CSS = `
#dev-tools{max-width:1000px;margin:1.5rem auto 2rem;padding:.8rem 1rem;border:2px dashed #c98a00;border-radius:8px;background:#fff8e6;font-size:.95rem}
#dev-tools h2{margin:0 0 .4rem;font-size:1rem;color:#7a5200}
#dev-tools form{display:flex;flex-wrap:wrap;gap:.4rem;align-items:center;margin:.35rem 0}
#dev-tools select,#dev-tools input{width:auto;max-width:100%}
#dev-tools fieldset{background:#fffdf5}
#dev-tools pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#fff;border:1px solid #e8c77a;border-radius:6px;padding:.5rem .7rem;margin:.3rem 0;font-size:.85rem}
`;

/** The development toolbar (section 13). Only ever rendered when the app runs in development. */
export function devToolbar({ people, signedInEmail, nowMs, timeZone, back, lastOutput = null, unlinkedSlackUser = 'U0NOBODY' }) {
  const today = localDate(nowMs, timeZone);
  const label = `Today: ${formatDate(today, today, { alwaysYear: true })}, ${localTime(nowMs, timeZone)} (${timeZone})`;
  const options = people.map((p) => html`<option value="${p.email}"${p.email === signedInEmail ? raw(' selected') : ''}>${p.name}${p.active ? '' : ' (inactive)'}${p.is_admin ? ' · admin' : ''}</option>`);
  const backField = html`<input type="hidden" name="back" value="${back}">`;
  return html`<section id="dev-tools" aria-label="Development tools">
  <style>${raw(DEV_CSS)}</style>
  <h2>Development tools</h2>
  <form method="post" action="/dev/sign-in">
    ${backField}
    <label for="dev-sign-in-as" style="display:inline;margin:0">Sign in as</label>
    <select id="dev-sign-in-as" name="email">
      <option value="">(signed out)</option>
      ${options}
    </select>
    <button type="submit">Sign in</button>
  </form>
  <form method="post" action="/dev/sign-in">
    ${backField}
    <label for="dev-sign-in-email" style="display:inline;margin:0">or any email</label>
    <input id="dev-sign-in-email" type="email" name="email" placeholder="someone@example.com">
    <button type="submit" class="secondary">Sign in with email</button>
  </form>
  <p style="margin:.6rem 0 .2rem"><strong id="dev-clock">${label}</strong></p>
  <form method="post" action="/dev/clock">
    ${backField}
    <input type="date" name="date" value="${today}" aria-label="Date" required>
    <input type="time" name="time" value="${localTime(nowMs, timeZone)}" aria-label="Time" required>
    <button type="submit">Set clock</button>
  </form>
  <form method="post" action="/dev/clock/plus-day">
    ${backField}
    <button type="submit" class="secondary">+1 day</button>
  </form>
  <form method="post" action="/dev/reset">
    ${backField}
    <button type="submit" class="danger">Reset to seed data</button>
  </form>
  <form method="post" action="/dev/run-job">
    ${backField}
    <button type="submit" class="secondary">Run scheduled job now</button>
    <span class="muted">Runs /api/cron/tick's job with the development clock.</span>
  </form>
  <fieldset>
    <legend>Slack command tester</legend>
    <form method="post" action="/dev/slack-test" id="dev-slack-tester">
      ${backField}
      <label for="dev-slack-user" style="display:inline;margin:0">As</label>
      <select id="dev-slack-user" name="user_id">
        ${people.filter((p) => p.slack_user_id).map((p) => html`<option value="${p.slack_user_id}">${p.name} (${p.slack_user_id})${p.active ? '' : ' (inactive)'}</option>`)}
        <option value="${unlinkedSlackUser}">Unlinked Slack user (${unlinkedSlackUser})</option>
      </select>
      <label for="dev-slack-text" style="display:inline;margin:0">/kb</label>
      <input id="dev-slack-text" type="text" name="text" placeholder="vpn not working, or post 101" style="flex:1 1 12rem">
      <select name="mode" aria-label="Signature">
        <option value="signed">Signed</option>
        <option value="wrong">Wrong signature</option>
        <option value="old">Timestamp 10 minutes old</option>
      </select>
      <button type="submit">Send</button>
    </form>
  </fieldset>
  ${lastOutput ? html`<div id="dev-output"><strong>${lastOutput.title}</strong><pre>${lastOutput.text}</pre></div>` : ''}
</section>`;
}
