import { esc } from '../html.js';
import { formatDateTime, inputDate, inputTime } from '../time.js';
import { listTeam } from '../model.js';
import { can } from '../auth.js';

const CSS = `
:root{--ok:#1f8a4c;--deg:#c9a227;--part:#e07b24;--maj:#d0342c;--mnt:#3b6fd4;--none:#d9dde3;--ink:#1d2430;--muted:#5d6675;--line:#e3e6eb;--bg:#f7f8fa}
*{box-sizing:border-box}
body{margin:0;font:16px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:var(--ink);background:var(--bg)}
a{color:#2456b3}
.wrap{max-width:980px;margin:0 auto;padding:0 20px}
header.site-header{background:#fff;border-bottom:1px solid var(--line)}
header.site-header .wrap{display:flex;flex-wrap:wrap;align-items:center;gap:16px;padding-top:14px;padding-bottom:14px}
.brand{font-weight:700;font-size:1.15rem;text-decoration:none;color:var(--ink);display:flex;align-items:center;gap:8px}
.brand img{height:28px}
header nav{display:flex;gap:14px;flex-wrap:wrap}
header nav a{text-decoration:none;color:var(--muted)}
header nav a.current{color:var(--ink);font-weight:600}
.whoami{margin-left:auto;color:var(--muted);font-size:.92rem;display:flex;align-items:center;gap:10px}
.whoami form{margin:0}
main{padding:28px 0 40px}
h1{font-size:1.6rem;margin:0 0 12px}
h2{font-size:1.2rem;margin:28px 0 10px}
h3{font-size:1.05rem;margin:0 0 6px}
.card{background:#fff;border:1px solid var(--line);border-radius:10px;padding:18px 20px;margin:0 0 16px}
.alert{background:#fdecea;border:1px solid #f3b8b3;color:#8a1c14;padding:12px 16px;border-radius:8px;margin:0 0 18px}
.notice{background:#e8f4ec;border:1px solid #b5dcc2;color:#1c5a33;padding:12px 16px;border-radius:8px;margin:0 0 18px}
.muted{color:var(--muted)}
.small{font-size:.88rem}
.banner{border-radius:10px;padding:18px 22px;color:#fff;margin-bottom:22px}
.banner h1{margin:0;font-size:1.45rem}
.banner p{margin:4px 0 0;opacity:.9;font-size:.92rem}
.banner.s-operational{background:var(--ok)}.banner.s-degraded_performance{background:var(--deg)}.banner.s-partial_outage{background:var(--part)}.banner.s-major_outage{background:var(--maj)}.banner.s-under_maintenance{background:var(--mnt)}
.status-text.s-operational{color:var(--ok)}.status-text.s-degraded_performance{color:#9a7a0c}.status-text.s-partial_outage{color:#b85d12}.status-text.s-major_outage{color:var(--maj)}.status-text.s-under_maintenance{color:var(--mnt)}
.status-text{font-weight:600;font-size:.92rem}
.group{background:#fff;border:1px solid var(--line);border-radius:10px;margin-bottom:18px}
.group>h2{margin:0;padding:14px 20px;border-bottom:1px solid var(--line);font-size:1.05rem;display:flex;justify-content:space-between;gap:10px}
.component{padding:14px 20px;border-bottom:1px solid var(--line)}
.component:last-child{border-bottom:0}
.component-head{display:flex;justify-content:space-between;gap:12px;align-items:baseline}
.component-name{font-weight:600}
.component-desc{margin:2px 0 0;color:var(--muted);font-size:.88rem}
.bars{display:flex;gap:2px;margin-top:10px;height:34px;align-items:stretch}
.bar{flex:1 1 0;min-width:2px;border-radius:2px;background:var(--none);position:relative;display:block}
.bar.s-operational{background:var(--ok)}.bar.s-degraded_performance{background:var(--deg)}.bar.s-partial_outage{background:var(--part)}.bar.s-major_outage{background:var(--maj)}.bar.s-under_maintenance{background:var(--mnt)}
.bar .tip{display:none;position:absolute;bottom:40px;left:50%;transform:translateX(-50%);background:#1d2430;color:#fff;font-size:.8rem;line-height:1.35;padding:8px 10px;border-radius:6px;width:220px;z-index:5;pointer-events:none}
.bar:hover .tip,.bar:focus .tip{display:block}
.bars-legend{display:flex;justify-content:space-between;font-size:.8rem;color:var(--muted);margin-top:4px}
.uptime{font-weight:600;color:var(--ink)}
details.component-incidents{font-size:.88rem;margin-top:6px}
details.component-incidents ul{margin:6px 0 0;padding-left:18px}
.updates{list-style:none;margin:0;padding:0}
.update{border-left:3px solid var(--line);padding:4px 0 4px 14px;margin:0 0 14px}
.update h3,.update .update-status{font-size:.95rem;margin:0}
.update p{margin:2px 0}
.update-meta{color:var(--muted);font-size:.85rem}
.month{margin-bottom:26px}
.history-item{background:#fff;border:1px solid var(--line);border-radius:10px;padding:16px 20px;margin-bottom:12px}
.pill{display:inline-block;font-size:.78rem;padding:1px 8px;border-radius:99px;background:#eef1f5;color:var(--muted);font-weight:600}
table{border-collapse:collapse;width:100%;background:#fff}
th,td{text-align:left;padding:8px 10px;border-bottom:1px solid var(--line);vertical-align:top}
th{font-size:.85rem;color:var(--muted)}
label{display:block;font-size:.9rem;margin:8px 0 2px;font-weight:600}
label.inline{display:inline-flex;align-items:center;gap:6px;font-weight:400}
input[type=text],input[type=email],input[type=url],input[type=date],input[type=time],select,textarea{font:inherit;padding:6px 8px;border:1px solid #c5cbd3;border-radius:6px;background:#fff;max-width:100%}
input[type=text],input[type=email],input[type=url],textarea{width:100%}
button{font:inherit;padding:6px 12px;border:1px solid #9aa4b2;border-radius:6px;background:#fff;cursor:pointer}
button.primary,a.button.primary{background:#2456b3;border-color:#2456b3;color:#fff}
a.button{display:inline-block;font:inherit;padding:6px 12px;border:1px solid #9aa4b2;border-radius:6px;background:#fff;color:var(--ink);text-decoration:none}
fieldset{border:1px solid var(--line);border-radius:8px;margin:10px 0;padding:8px 12px}
legend{font-weight:600;font-size:.9rem}
pre{white-space:pre-wrap;word-break:break-word;background:#f3f5f8;border:1px solid var(--line);border-radius:6px;padding:10px;font-size:.85rem}
textarea{font:inherit;padding:6px 8px;border:1px solid #c5cbd3;border-radius:6px}
button.danger{border-color:#d0342c;color:#d0342c}
.row{display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end}
.row>*{flex:1 1 180px}
.actions{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-top:10px}
.actions form{margin:0}
.admin-nav{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:18px}
.postmortem{margin-top:24px}
#dev-tools{border-top:3px dashed #c58b00;background:#fff8e6;padding:16px 0 26px;font-size:.9rem}
#dev-tools h2{font-size:1rem;margin:0 0 10px}
#dev-tools form{display:inline-flex;flex-wrap:wrap;align-items:center;gap:6px;margin:0 18px 10px 0}
#dev-tools label{display:inline;margin:0;font-weight:600}
.hp{position:absolute;left:-10000px;top:auto;width:1px;height:1px;overflow:hidden}
.choice-group{margin:6px 0}
@media (max-width:640px){.bars{gap:1px}.whoami{margin-left:0}}
`;

// Shows times in the visitor's own time zone (with the zone) when JavaScript is available.
// Without JavaScript, times are shown in the page time zone with the zone, e.g. "09:00 CDT".
const LOCAL_TIME_SCRIPT = `
(function(){try{var pageTz=document.documentElement.getAttribute('data-tz');var tz=Intl.DateTimeFormat().resolvedOptions().timeZone;if(!tz||tz===pageTz)return;
var o={time:{hour:'2-digit',minute:'2-digit',hourCycle:'h23',timeZoneName:'short'},datetime:{weekday:'short',month:'short',day:'numeric',year:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23',timeZoneName:'short'}};
var els=document.querySelectorAll('time[data-fmt]');for(var i=0;i<els.length;i++){var el=els[i];var f=o[el.getAttribute('data-fmt')];if(!f)continue;var d=new Date(el.getAttribute('datetime'));if(isNaN(d))continue;el.title=el.textContent;el.textContent=new Intl.DateTimeFormat('en-US',f).format(d);}}catch(e){}})();
`;

function header(ctx, area) {
  const { settings, member, path } = ctx;
  const cur = (href) => (path === href ? ' class="current"' : '');
  const brand = `<a class="brand" href="/">${settings.logo ? `<img src="${esc(settings.logo)}" alt="">` : ''}${esc(settings.page_name)}</a>`;
  let nav;
  if (area === 'admin') {
    nav = `<nav aria-label="Admin">
      <a href="/admin"${cur('/admin')}>Dashboard</a>
      ${can(member, 'incidents.manage') ? `<a href="/admin/incidents"${cur('/admin/incidents')}>Incidents</a>` : ''}
      ${can(member, 'maintenance.manage') ? `<a href="/admin/maintenance"${cur('/admin/maintenance')}>Maintenance</a>` : ''}
      <a href="/admin/components"${cur('/admin/components')}>Components and groups</a>
      ${can(member, 'templates.manage') ? `<a href="/admin/templates"${cur('/admin/templates')}>Templates</a>` : ''}
      ${can(member, 'team.manage') ? `<a href="/admin/team"${cur('/admin/team')}>Team</a>` : ''}
      ${can(member, 'settings.manage') ? `<a href="/admin/settings"${cur('/admin/settings')}>Settings</a>` : ''}
      ${can(member, 'subscribers.manage') ? `<a href="/admin/subscribers"${cur('/admin/subscribers')}>Subscribers</a>` : ''}
      ${can(member, 'automation.manage') ? `<a href="/admin/automation"${cur('/admin/automation')}>Automation</a>` : ''}
      ${can(member, 'activity.view') ? `<a href="/admin/activity"${cur('/admin/activity')}>Activity log</a>` : ''}
      ${can(member, 'outbox.view') ? `<a href="/admin/outbox"${cur('/admin/outbox')}>Outbox</a>` : ''}
      <a href="/">Public page</a>
    </nav>`;
  } else {
    nav = `<nav aria-label="Status page">
      <a href="/"${cur('/')}>Status</a>
      <a href="/history"${cur('/history')}>History</a>
      <a href="/subscribe"${cur('/subscribe')}>Subscribe</a>
      ${member ? `<a href="/admin">Admin</a>` : ''}
    </nav>`;
  }
  const who = member
    ? `<div class="whoami"><span>Signed in as <strong class="member-name">${esc(member.name)}</strong> (${esc(member.role)})</span>
        <form method="post" action="/sign-out"><button type="submit">Sign out</button></form></div>`
    : '';
  return `<header class="site-header"><div class="wrap">${brand}${nav}${who}</div></header>`;
}

export function devTools(ctx) {
  if (!ctx.isDev) return '';
  const { db, settings, member, now, path } = ctx;
  const tz = settings.time_zone;
  const returnTo = `<input type="hidden" name="return_to" value="${esc(ctx.returnPath)}">`;
  const team = listTeam(db);
  const options = [
    `<option value=""${member ? '' : ' selected'}>Sign out (visitor)</option>`,
    ...team.map(
      (m) =>
        `<option value="${esc(m.id)}"${member && member.id === m.id ? ' selected' : ''}>${esc(m.name)} (${esc(m.role)}${m.active ? '' : ', inactive'})</option>`,
    ),
  ].join('');
  const offset = ctx.clockOffset;
  const offsetText = offset === 0 ? 'real time' : `clock moved ${offset > 0 ? '+' : '-'}${formatOffset(Math.abs(offset))}`;
  void path;
  return `<section id="dev-tools" aria-label="Development tools"><div class="wrap">
  <h2>Development tools <span class="muted small">(hidden when NODE_ENV=production)</span></h2>
  <form method="post" action="/dev/sign-in">${returnTo}
    <label for="dev-sign-in-as">Sign in as</label>
    <select id="dev-sign-in-as" name="member_id">${options}</select>
    <button type="submit">Sign in</button>
  </form>
  <form method="post" action="/dev/clock">${returnTo}
    <label for="dev-clock-date">Clock</label>
    <input id="dev-clock-date" name="date" type="date" value="${inputDate(now, tz)}" required>
    <input id="dev-clock-time" name="time" type="time" value="${inputTime(now, tz)}" required>
    <button type="submit">Set clock</button>
  </form>
  <form method="post" action="/dev/clock/advance">${returnTo}
    <button type="submit" name="minutes" value="10">+10 minutes</button>
    <button type="submit" name="minutes" value="60">+1 hour</button>
    <button type="submit" name="minutes" value="1440">+1 day</button>
  </form>
  <form method="post" action="/dev/run-job">${returnTo}
    <button type="submit">Run scheduled job now</button>
  </form>
  <form method="post" action="/dev/reset">${returnTo}
    <button type="submit">Reset to seed data</button>
  </form>
  <p class="small">App clock: <strong id="dev-clock" data-iso="${new Date(now).toISOString()}">${esc(formatDateTime(now, tz))}</strong>
    <span class="muted">(${esc(offsetText)}; page time zone ${esc(tz)})</span></p>
</div></section>`;
}

function formatOffset(ms) {
  const mins = Math.round(ms / 60000);
  const d = Math.floor(mins / 1440);
  const h = Math.floor((mins % 1440) / 60);
  const m = mins % 60;
  return [d ? `${d}d` : '', h ? `${h}h` : '', m || (!d && !h) ? `${m}m` : ''].filter(Boolean).join(' ');
}

export function renderFlash(flash) {
  if (!flash) return '';
  const cls = flash.type === 'error' ? 'alert' : 'notice';
  return `<div class="${cls}" role="${flash.type === 'error' ? 'alert' : 'status'}">${esc(flash.message)}</div>`;
}

export function layout(ctx, { title, body, area = 'public', alert = null }) {
  const { settings } = ctx;
  const fullTitle = title ? `${title} · ${settings.page_name}` : settings.page_name;
  const alertHtml = alert ? `<div class="alert" role="alert">${esc(alert)}</div>` : '';
  return `<!doctype html>
<html lang="en" data-tz="${esc(settings.time_zone)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(fullTitle)}</title>
<link rel="alternate" type="application/atom+xml" title="${esc(settings.page_name)} history" href="/history.atom">
<style>${CSS}</style>
</head>
<body class="area-${area}">
${header(ctx, area)}
<main><div class="wrap">
${renderFlash(ctx.flash)}${alertHtml}
${body}
</div></main>
${devTools(ctx)}
${area === 'public' ? `<script>${LOCAL_TIME_SCRIPT}</script>` : ''}
</body>
</html>`;
}

// <time> element: server renders the page time zone; the script above swaps in the visitor's zone.
export function timeEl(ms, tz, fmt, text) {
  return `<time datetime="${new Date(ms).toISOString()}" data-fmt="${fmt}">${esc(text)}</time>`;
}
