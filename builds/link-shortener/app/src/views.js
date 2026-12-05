'use strict';
// Server-rendered HTML views.
const { html, raw } = require('./html');
const { formatDateTime, formatDate, toLocalInput } = require('./time');
const { dailyChart, shortDay } = require('./charts');

const csrfField = (ctx) => (ctx.csrf ? html`<input type="hidden" name="_csrf" value="${ctx.csrf}">` : '');
const fieldError = (errors, f) => (errors && errors[f] ? html`<p class="error" data-error-for="${f}">${errors[f]}</p>` : '');
const sel = (a, b) => (String(a ?? '') === String(b ?? '') ? raw(' selected') : '');
const hostOf = (u) => { try { return new URL(u).host; } catch { return ''; } };

function layout(ctx, { title, body, wide = false }) {
  const u = ctx.user;
  const admin = u && u.role === 'admin';
  const nav = u && u.active ? html`
    <nav class="nav">
      <a class="brand" href="/admin">${ctx.app.appName}</a>
      <a href="/admin/links"${ctx.section === 'links' ? raw(' aria-current="page"') : ''}>Links</a>
      <a href="/admin/links/new"${ctx.section === 'new' ? raw(' aria-current="page"') : ''}>New link</a>
      <a href="/admin/campaigns"${ctx.section === 'campaigns' ? raw(' aria-current="page"') : ''}>Campaigns</a>
      ${admin ? html`
        <a href="/admin/utm"${ctx.section === 'utm' ? raw(' aria-current="page"') : ''}>Sources &amp; mediums</a>
        <a href="/admin/presets"${ctx.section === 'presets' ? raw(' aria-current="page"') : ''}>Presets</a>
        <a href="/admin/users"${ctx.section === 'users' ? raw(' aria-current="page"') : ''}>Users</a>
        <a href="/admin/settings"${ctx.section === 'settings' ? raw(' aria-current="page"') : ''}>Settings</a>` : ''}
      <a href="/admin/outbox"${ctx.section === 'outbox' ? raw(' aria-current="page"') : ''}>Outbox</a>
      <span class="spacer"></span>
      <span class="who">${u.name} · ${u.role}</span>
      <form method="post" action="/admin/sign-out" class="inline">${csrfField(ctx)}<button class="link-button">Sign out</button></form>
    </nav>` : html`<nav class="nav"><a class="brand" href="/admin">${ctx.app.appName}</a></nav>`;
  const flash = ctx.flash ? html`<div class="flash ${ctx.flash.kind || 'ok'}" role="status">${ctx.flash.text}</div>` : '';
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · ${ctx.app.appName}</title>
<link rel="stylesheet" href="/admin/assets/app.css">
<script src="/admin/assets/app.js" defer></script>
</head>
<body>
${ctx.app.isDev ? devBar(ctx) : ''}
${nav}
<main class="${wide ? 'wide' : ''}">
${flash}
${body}
</main>
</body>
</html>`;
}

// Development tools: sign in as, clock, reset, outbox. Never rendered in production.
function devBar(ctx) {
  const { app } = ctx;
  const tz = ctx.settings?.time_zone || 'America/New_York';
  const users = app.db.prepare('SELECT * FROM users ORDER BY name').all();
  const now = app.clock.now();
  const back = ctx.path || '/admin';
  return html`
<div class="devbar" data-devbar>
  <strong>Development</strong>
  <form method="post" action="/admin/dev/sign-in-as" class="inline">
    <input type="hidden" name="return_to" value="${back}">
    <label>Sign in as
      <select name="user_id" data-autosubmit>
        <option value="">Choose a user...</option>
        ${users.map((u) => html`<option value="${u.id}"${sel(ctx.user?.id, u.id)}>${u.name} (${u.role}${u.active ? '' : ', inactive'})</option>`)}
      </select>
    </label>
    <noscript><button>Go</button></noscript>
  </form>
  <span class="clock" title="Development clock (team time, ${tz})">Clock: <b data-dev-clock>${formatDateTime(now, tz)}</b></span>
  <form method="post" action="/admin/dev/clock" class="inline">
    <input type="hidden" name="return_to" value="${back}">
    <input type="hidden" name="action" value="forward">
    <button name="amount" value="1h">+1 hour</button>
    <button name="amount" value="1d">+1 day</button>
    <button name="amount" value="3d">+3 days</button>
    <button name="amount" value="7d">+7 days</button>
  </form>
  <form method="post" action="/admin/dev/clock" class="inline">
    <input type="hidden" name="return_to" value="${back}">
    <input type="hidden" name="action" value="set">
    <label>Set <input type="datetime-local" name="at" value="${toLocalInput(now, tz)}" required></label>
    <button>Set clock</button>
  </form>
  <form method="post" action="/admin/dev/reset" class="inline" data-confirm="Reset all data to the seed and set the clock to 09:00 on the seed day?">
    <input type="hidden" name="return_to" value="${back}">
    <button class="danger">Reset to seed data</button>
  </form>
  <form method="post" action="/admin/dev/run-daily-job" class="inline" title="Runs the scheduled daily job (expiry reminders, Monday digest) at the clock's time, as POST /api/cron/daily does">
    <input type="hidden" name="return_to" value="${back}">
    <button data-run-daily-job>Run daily job now</button>
  </form>
  <a href="/admin/outbox">Outbox</a>
</div>`;
}

function signInPage(ctx, { email = '', message = null, sent = false } = {}) {
  const domain = ctx.companyDomain;
  const body = html`
<section class="card narrow">
  <h1>Sign in</h1>
  ${sent ? html`<p class="ok-text">Check your email. We sent a one-time sign-in link to <b>${email}</b>. It expires in 15 minutes.</p>` : ''}
  ${message ? html`<p class="error big" role="alert">${message}</p>` : ''}
  <form method="post" action="/admin/sign-in">
    <label>Company email
      <input type="email" name="email" value="${email}" placeholder="you@${domain}" required autocomplete="email">
    </label>
    <button class="primary">Email me a sign-in link</button>
  </form>
  <p class="muted">Only <b>@${domain}</b> addresses that belong to an active user can sign in.</p>
  ${ctx.app.isDev ? html`<p class="muted">Development: use “Sign in as” above, or request a link and open it from the <a href="/admin/outbox">Outbox</a>.</p>` : ''}
</section>`;
  return layout(ctx, { title: 'Sign in', body });
}

function verifyPage(ctx, { email, token, error }) {
  const body = error
    ? html`<section class="card narrow"><h1>Sign in</h1><p class="error big">${error}</p><p><a href="/admin/sign-in">Request a new link</a></p></section>`
    : html`<section class="card narrow"><h1>Sign in</h1><p>Continue as <b>${email}</b>?</p>
      <form method="post" action="/admin/sign-in/verify"><input type="hidden" name="token" value="${token}"><button class="primary">Sign in</button></form></section>`;
  return layout(ctx, { title: 'Sign in', body });
}

function notAUserPage(ctx, message) {
  const body = html`<section class="card narrow"><h1>No access</h1><p class="error big" role="alert">${message}</p>
    <form method="post" action="/admin/sign-out">${csrfField(ctx)}<button>Sign out</button></form></section>`;
  return layout({ ...ctx, user: null }, { title: 'No access', body });
}

function errorPage(ctx, status, message) {
  const title = status === 403 ? 'Not allowed' : status === 404 ? 'Not found' : status === 409 ? "That can't be done" : 'Something went wrong';
  const body = html`<section class="card narrow"><h1>${title}</h1><p class="error big" role="alert">${message}</p><p><a href="/admin/links">Back to Links</a></p></section>`;
  return layout(ctx, { title, body });
}

// ---- Screen 1: Links -----------------------------------------------------------

function exportsBar(ctx, filters, exportRange) {
  const keep = ['q', 'campaign', 'owner', 'source', 'medium', 'status'].filter((k) => filters[k]);
  const qs = new URLSearchParams(keep.map((k) => [k, filters[k]])).toString();
  return html`
<details class="exports card" ${exportRange.error ? raw('open') : ''}>
  <summary>Export CSV${keep.length ? ' (uses the filters above)' : ''}</summary>
  <p><a class="button" href="/admin/exports/links.csv${qs ? '?' + qs : ''}" download>Download links CSV</a>
    <span class="muted">Short link, title, destination, UTM values, owner, created, status, and counted clicks and scans of all time.</span></p>
  <form method="get" action="/admin/exports/clicks.csv" class="row-form">
    ${keep.map((k) => html`<input type="hidden" name="${k}" value="${filters[k]}">`)}
    <label>From <input type="date" name="from" value="${exportRange.from}" required></label>
    <label>To <input type="date" name="to" value="${exportRange.to}" required></label>
    <button>Download clicks CSV</button>
  </form>
  ${exportRange.error ? html`<p class="error" role="alert">${exportRange.error}</p>` : ''}
  <p class="muted">One row per link per day (${ctx.settings.time_zone}) with counted clicks, counted scans and previews.</p>
</details>`;
}

function linksPage(ctx, { rows, filters, options, exportRange }) {
  const s = ctx.settings;
  const tz = s.time_zone;
  const f = filters;
  const body = html`
<div class="page-head"><h1>Links</h1><a class="button primary" href="/admin/links/new">New link</a></div>
<form method="get" action="/admin/links" class="filters">
  <input type="search" name="q" value="${f.q || ''}" placeholder="Search slug, title or destination" aria-label="Search">
  <select name="campaign" aria-label="Campaign"><option value="">All campaigns</option>
    ${options.campaigns.map((c) => html`<option value="${c.id}"${sel(f.campaign, c.id)}>${c.value}${c.archived ? ' (archived)' : ''}</option>`)}</select>
  <select name="owner" aria-label="Owner"><option value="">All owners</option>
    ${options.users.map((u) => html`<option value="${u.id}"${sel(f.owner, u.id)}>${u.name}</option>`)}</select>
  <select name="source" aria-label="Source"><option value="">All sources</option>
    ${options.sources.map((v) => html`<option value="${v.value}"${sel(f.source, v.value)}>${v.value}</option>`)}</select>
  <select name="medium" aria-label="Medium"><option value="">All mediums</option>
    ${options.mediums.map((v) => html`<option value="${v.value}"${sel(f.medium, v.value)}>${v.value}</option>`)}</select>
  <select name="status" aria-label="Status"><option value="">Any status</option>
    ${['active', 'expired', 'archived'].map((st) => html`<option value="${st}"${sel(f.status, st)}>${st}</option>`)}</select>
  <button>Filter</button>
  <a href="/admin/links">Clear</a>
</form>
${exportRange ? exportsBar(ctx, f, exportRange) : ''}
<p class="muted">${rows.length} ${rows.length === 1 ? 'link' : 'links'}. Clicks and scans are counted ones in the last 30 days.</p>
<table class="links-table">
  <thead><tr><th>Short link</th><th>Title</th><th>Destination</th><th>Campaign</th><th class="num">Clicks (30d)</th><th class="num">Scans (30d)</th><th>Owner</th><th>Status</th><th></th></tr></thead>
  <tbody>
  ${rows.length === 0 ? html`<tr><td colspan="9" class="muted">No links match.</td></tr>` : ''}
  ${rows.map((r) => {
    const short = `${s.short_domain}/${r.slug}`;
    const editable = ctx.user.role === 'admin' || r.owner_id === ctx.user.id;
    return html`<tr data-slug="${r.slug}">
      <td class="short"><code>${short}</code> <button type="button" class="copy" data-copy="https://${short}" title="Copy https://${short}">Copy</button></td>
      <td><a href="/admin/links/${r.id}">${r.title}</a></td>
      <td title="${r.destination_url}">${hostOf(r.destination_url)}</td>
      <td>${r.campaign_value}</td>
      <td class="num" data-clicks>${r.clicks_30d}</td>
      <td class="num" data-scans>${r.scans_30d}</td>
      <td>${r.owner_name}${r.owner_active ? '' : ' (inactive)'}</td>
      <td><span class="status ${r.status}">${r.status}</span>${r.expires_at ? html`<br><small class="muted" title="${formatDateTime(r.expires_at, tz)}">${r.status === 'expired' ? 'expired' : 'expires'} ${formatDate(r.expires_at, tz)}</small>` : ''}</td>
      <td class="actions-cell"><a href="/admin/links/${r.id}">View</a>${editable ? html` · <a href="/admin/links/${r.id}/edit">Edit</a>` : ''}</td>
    </tr>`;
  })}
  </tbody>
</table>`;
  return layout({ ...ctx, section: 'links' }, { title: 'Links', body, wide: true });
}

// ---- Screen 2: New link / Edit link ---------------------------------------------

function linkFormPage(ctx, { mode, link, values, errors = {}, warnings = [], preview, options, slugLocked = false, confirmation = null }) {
  const s = ctx.settings;
  const v = values;
  const isEdit = mode === 'edit';
  const action = isEdit ? `/admin/links/${link.id}` : '/admin/links';
  const isAdmin = ctx.user.role === 'admin';
  const campaigns = options.campaigns.filter((c) => !c.archived || (isEdit && c.id === link.campaign_id));
  const errorList = Object.values(errors);
  const body = html`
<div class="page-head"><h1>${isEdit ? html`Edit <code>${s.short_domain}/${link.slug}</code>` : 'New link'}</h1>
  ${isEdit ? html`<span><span class="status ${link.status}">${link.status}</span> <a href="/admin/links/${link.id}">View link</a></span>` : ''}</div>
${isEdit && link.status === 'expired' ? html`<p class="warning">This link expired on ${formatDateTime(link.expires_at, s.time_zone)} and sends visitors to the expired fallback (${s.expired_fallback_url}). Set a later expiry, or clear it, to make it active again.</p>` : ''}
<div class="builder">
<form method="post" action="${action}" class="link-form card" data-link-form data-preview-url="/admin/links/preview" data-link-id="${isEdit ? link.id : ''}" novalidate>
  ${csrfField(ctx)}
  ${errorList.length ? html`<div class="error-summary" role="alert"><b>Fix the following:</b><ul>${errorList.map((e) => html`<li>${e}</li>`)}</ul></div>` : ''}
  ${confirmation ? html`<div class="confirm-box" role="alert" data-qr-confirm>
    <p><b>${confirmation.message}</b></p>
    <p>The new destination is on <b>${confirmation.to_domain}</b> instead of <b>${confirmation.from_domain}</b>. Everyone who scans the printed code from now on will go to:</p>
    <p class="final-url"><code>${confirmation.destination}</code></p>
    <input type="hidden" name="confirm_destination" value="${confirmation.destination}">
    <div class="actions">
      <button class="primary" name="intent" value="save" data-confirm-change>Yes, change the destination</button>
      <a href="/admin/links/${link.id}">Cancel, keep it as it is</a>
    </div>
  </div>` : ''}
  <label>Title
    <input name="title" value="${v.title || ''}" required maxlength="200" data-title>
  </label>
  ${fieldError(errors, 'title')}
  <label>Base URL (destination)
    <input name="base_url" value="${v.base_url || ''}" placeholder="https://northwind.example/pricing" required>
  </label>
  ${fieldError(errors, 'base_url')}
  <label>Slug (the back-half)
    <span class="prefix-input"><span class="prefix">${s.short_domain}/</span>
    <input name="slug" value="${v.slug || ''}" ${slugLocked ? raw('readonly aria-readonly="true"') : ''} data-slug data-touched="${isEdit ? '1' : ''}" maxlength="60" autocomplete="off"></span>
  </label>
  ${slugLocked ? html`<p class="muted">This slug is permanent: the link has counted clicks or scans and may already be printed.</p>` : html`<p class="muted">3 to 50 lowercase letters, digits and hyphens. Suggested from the title.</p>`}
  ${fieldError(errors, 'slug')}
  <label>Preset
    <select name="preset_id" data-preset>
      <option value="">No preset</option>
      ${options.presets.map((p) => html`<option value="${p.id}" data-source="${p.source}" data-medium="${p.medium}" data-content="${p.content || ''}"${sel(v.preset_id, p.id)}>${p.name} (${p.source} / ${p.medium}${p.content ? ' / ' + p.content : ''})</option>`)}
    </select>
  </label>
  ${fieldError(errors, 'preset_id')}
  <div class="row">
    <div><label>Source
      <input name="utm_source" value="${v.utm_source || ''}" list="sources" autocomplete="off" required>
    </label>${fieldError(errors, 'utm_source')}</div>
    <div><label>Medium
      <input name="utm_medium" value="${v.utm_medium || ''}" list="mediums" autocomplete="off" required>
    </label>${fieldError(errors, 'utm_medium')}</div>
  </div>
  <datalist id="sources">${options.sources.filter((x) => x.active).map((x) => html`<option value="${x.value}">`)}</datalist>
  <datalist id="mediums">${options.mediums.filter((x) => x.active).map((x) => html`<option value="${x.value}">`)}</datalist>
  <label>Campaign
    <select name="campaign_id" required>
      <option value="">Choose a campaign...</option>
      ${campaigns.map((c) => html`<option value="${c.id}"${sel(v.campaign_id, c.id)}>${c.value} — ${c.name}${c.archived ? ' (archived)' : ''}</option>`)}
    </select>
  </label>
  ${fieldError(errors, 'campaign_id')}
  <p class="muted"><a href="/admin/campaigns">Add a campaign</a></p>
  <div class="row">
    <div><label>Term (optional)<input name="utm_term" value="${v.utm_term || ''}"></label>${fieldError(errors, 'utm_term')}</div>
    <div><label>Content (optional)<input name="utm_content" value="${v.utm_content || ''}"></label>${fieldError(errors, 'utm_content')}</div>
  </div>
  <label>Expiry (optional, ${s.time_zone})
    <input type="datetime-local" name="expires_at" value="${v.expires_at_local || ''}">
  </label>
  ${fieldError(errors, 'expires_at')}
  <label>Notes (optional)
    <textarea name="notes" rows="3">${v.notes || ''}</textarea>
  </label>
  ${fieldError(errors, 'notes')}
  ${isAdmin ? html`<label>Owner
    <select name="owner_id">
      ${options.users.filter((u) => u.active || u.id === v.owner_id).map((u) => html`<option value="${u.id}"${sel(v.owner_id, u.id)}>${u.name}${u.active ? '' : ' (inactive)'}</option>`)}
    </select></label>${fieldError(errors, 'owner_id')}` : html`<input type="hidden" name="owner_id" value="${v.owner_id || ''}">${fieldError(errors, 'owner_id')}`}
  <div class="actions">
    <button class="primary" name="intent" value="save">${isEdit ? 'Save changes' : 'Create link'}</button>
    <button name="intent" value="preview" formnovalidate>Preview</button>
    <a href="/admin/links">Cancel</a>
  </div>
</form>
<aside class="preview card" aria-live="polite">
  <h2>Preview</h2>
  <p class="label">Short link</p>
  <p><code data-preview-short>${preview.short || '—'}</code></p>
  <p class="label">Final URL</p>
  <p class="final-url"><code data-preview-url>${preview.destination || '—'}</code></p>
  <div data-preview-warnings>${warnings.map((w) => html`<p class="warning">${w}</p>`)}</div>
  <div data-preview-errors>${preview.showErrors ? errorList.map((e) => html`<p class="error">${e}</p>`) : ''}</div>
  <p class="label">QR code</p>
  <div class="qr-box">
    <img class="qr-img" data-preview-qr${preview.qrUrl ? html` src="${preview.qrUrl}"` : raw(' hidden')} alt="QR code for the short link" width="200" height="200">
    <p class="muted" data-preview-qr-empty${preview.qrUrl ? raw(' hidden') : ''}>Enter a valid slug to see the QR code.</p>
    <p class="muted">Encodes <code data-preview-qr-target>${preview.qr || 'the short link with ?qr=1'}</code></p>
    ${isEdit ? html`<p class="qr-downloads">Download (saved link):
      <a href="/admin/links/${link.id}/qr.svg?download=1" download>SVG</a> ·
      <a href="/admin/links/${link.id}/qr.png?download=1" download>PNG (1,024 px)</a></p>` : ''}
  </div>
</aside>
</div>`;
  return layout({ ...ctx, section: isEdit ? 'links' : 'new' }, { title: isEdit ? `Edit ${link.slug}` : 'New link', body, wide: true });
}

// ---- Screen 3: Link page (Phase 2: short link, QR codes, destination, history) ----

const FIELD_LABELS = {
  slug: 'Slug', title: 'Title', base_url: 'Base URL', utm_source: 'Source', utm_medium: 'Medium', campaign_id: 'Campaign',
  utm_term: 'Term', utm_content: 'Content', destination_url: 'Destination', expires_at: 'Expiry', notes: 'Notes', owner_id: 'Owner',
  status: 'Status',
};

function changeValue(field, value, lookups, tz) {
  if (value == null || value === '') return html`<span class="muted">(none)</span>`;
  if (field === 'campaign_id') { const c = lookups.campaigns.find((x) => x.id === value); return c ? c.value : value; }
  if (field === 'owner_id') { const u = lookups.users.find((x) => x.id === value); return u ? u.name : value; }
  if (field === 'expires_at') return formatDateTime(value, tz);
  if (field === 'destination_url' || field === 'base_url') return html`<code>${value}</code>`;
  return value;
}

// Phase 3: the chart, top countries and referring sites, and what was left out.
const regionNames = new Intl.DisplayNames(['en'], { type: 'region' });
function countryName(code) {
  if (!code) return 'Unknown';
  let name = code;
  try { name = regionNames.of(code) || code; } catch { name = code; }
  return name === code ? code : `${name} (${code})`;
}
const fmtN = (n) => Number(n || 0).toLocaleString('en-US');
const pct = (n, total) => (total ? Math.round((n / total) * 100) : 0);
const plural = (n, one, many) => `${fmtN(n)} ${n === 1 ? one : many}`;

function shareTable(kind, rows, total, label) {
  const TOP = 10;
  const top = rows.slice(0, TOP);
  const rest = rows.slice(TOP);
  const restTotal = rest.reduce((s, r) => s + r.total, 0);
  if (!rows.length) return html`<p class="muted">No counted clicks or scans in this period.</p>`;
  return html`<table class="breakdown" data-breakdown="${kind}">
    <thead><tr><th>${kind === 'country' ? 'Country' : 'Referring site'}</th><th class="num">Clicks</th><th class="num">Scans</th><th class="num">Total</th><th class="share-col">Share</th></tr></thead>
    <tbody>${top.map((r) => html`<tr data-key="${r.key}">
      <td>${label(r.key)}</td><td class="num">${fmtN(r.clicks)}</td><td class="num">${fmtN(r.scans)}</td><td class="num" data-total>${fmtN(r.total)}</td>
      <td class="share-col"><meter min="0" max="100" value="${pct(r.total, total)}" title="${pct(r.total, total)}%"></meter> <small class="muted">${pct(r.total, total)}%</small></td></tr>`)}
    ${rest.length ? html`<tr class="muted"><td>${plural(rest.length, `other ${kind === 'country' ? 'country' : 'site'}`, `other ${kind === 'country' ? 'countries' : 'sites'}`)}</td><td></td><td></td><td class="num">${fmtN(restTotal)}</td><td class="share-col"><small>${pct(restTotal, total)}%</small></td></tr>` : ''}
    </tbody></table>`;
}

function linkReportSection(ctx, link, report) {
  const r = report;
  const total = r.totals.clicks + r.totals.scans;
  const lo = r.leftOut;
  const others = [
    lo.bots ? plural(lo.bots, 'bot visit', 'bot visits') : '',
    lo.repeats ? plural(lo.repeats, 'repeat', 'repeats') : '',
    lo.expired ? plural(lo.expired, 'expired request', 'expired requests') : '',
  ].filter(Boolean);
  return html`
<section class="card" id="report" data-report-days="${r.days}">
  <div class="page-head report-head">
    <h2>Counted clicks and scans</h2>
    <nav class="tabs" aria-label="Period">${[30, 90].map((d) => d === r.days
      ? html`<span class="tab current" aria-current="true">${d} days</span>`
      : html`<a class="tab" href="/admin/links/${link.id}?days=${d}#report">${d} days</a>`)}</nav>
  </div>
  <p class="totals"><b data-period-clicks>${fmtN(r.totals.clicks)}</b> clicks · <b data-period-scans>${fmtN(r.totals.scans)}</b> scans
    <span class="muted">· ${shortDay(r.window.from)} to ${shortDay(r.window.to)} (${ctx.settings.time_zone})</span></p>
  <p class="legend"><span class="swatch clicks"></span> Clicks <span class="swatch scans"></span> Scans (QR code)</p>
  ${dailyChart(r.daily)}
  <details class="chart-table"><summary>Show the daily numbers</summary>
    <table><thead><tr><th>Date</th><th class="num">Clicks</th><th class="num">Scans</th></tr></thead>
    <tbody>${r.daily.slice().reverse().map((d) => html`<tr><td>${d.date}</td><td class="num">${d.clicks}</td><td class="num">${d.scans}</td></tr>`)}</tbody></table>
  </details>
  <p class="left-out" data-left-out><b data-previews>${fmtN(lo.previews)}</b> ${lo.previews === 1 ? 'preview' : 'previews'} left out of the count (link previews in Slack, LinkedIn, WhatsApp and similar apps).
    ${others.length ? html`<span class="muted">Also left out: ${others.join(', ')}.</span>` : ''}</p>
</section>
<div class="two-col">
  <section class="card"><h2>Top countries</h2>${shareTable('country', r.countries, total, countryName)}</section>
  <section class="card"><h2>Top referring sites</h2>${shareTable('referrer', r.referrers, total, (k) => (k ? k : html`<span class="muted">No referrer (direct, apps, email)</span>`))}</section>
</div>`;
}

function linkActions(ctx, link, deleteBlocker) {
  const short = `${ctx.settings.short_domain}/${link.slug}`;
  const archived = link.status === 'archived';
  return html`<section class="card link-actions" data-link-actions>
  <h2>${archived ? 'Archived' : 'Archive'}</h2>
  ${archived
    ? html`<p>This link is archived: ${short} shows the not-found page. Its slug stays taken, and its history and counts are kept.</p>
      <form method="post" action="/admin/links/${link.id}/restore" class="inline">${csrfField(ctx)}<button data-restore>Restore link</button></form>`
    : html`<p class="muted">Archiving stops the short link (it shows the not-found page) but keeps its slug, history and counts. You can restore it later.</p>
      <form method="post" action="/admin/links/${link.id}/archive" class="inline" data-confirm="Archive ${short}? It will show the not-found page until it's restored.">${csrfField(ctx)}<button data-archive>Archive link</button></form>`}
  ${deleteBlocker
    ? html`<p class="muted" data-no-delete>${deleteBlocker}</p>`
    : html`<form method="post" action="/admin/links/${link.id}/delete" class="inline" data-confirm="Delete ${short} for good? It has never been used.">${csrfField(ctx)}<button class="danger" data-delete>Delete link</button></form>
      <p class="muted">This link has never been used, so it can also be deleted.</p>`}
</section>`;
}

function linkPage(ctx, { link, changes, canEdit, lookups, report, deleteBlocker = null }) {
  const s = ctx.settings;
  const tz = s.time_zone;
  const short = `${s.short_domain}/${link.slug}`;
  const qrTarget = `https://${short}?qr=1`;
  const body = html`
<div class="page-head">
  <h1><code>${short}</code> <button type="button" class="copy" data-copy="https://${short}" title="Copy https://${short}">Copy</button></h1>
  <span><span class="status ${link.status}">${link.status}</span>${canEdit ? html` <a class="button" href="/admin/links/${link.id}/edit">Edit link</a>` : ''}</span>
</div>
${link.status === 'expired' ? html`<p class="warning">Expired ${formatDateTime(link.expires_at, tz)}. Visitors go to the expired fallback: ${s.expired_fallback_url}</p>` : ''}
${link.status === 'archived' ? html`<p class="warning">Archived. ${short} shows the not-found page.</p>` : ''}
<div class="builder">
<section class="card">
  <h2>${link.title}</h2>
  <p class="label">Destination</p>
  <p class="final-url"><code data-destination>${link.destination_url}</code></p>
  <table class="facts"><tbody>
    <tr><th>Campaign</th><td>${link.campaign_value}</td></tr>
    <tr><th>Source / medium</th><td>${link.utm_source} / ${link.utm_medium}</td></tr>
    ${link.utm_term ? html`<tr><th>Term</th><td>${link.utm_term}</td></tr>` : ''}
    ${link.utm_content ? html`<tr><th>Content</th><td>${link.utm_content}</td></tr>` : ''}
    <tr><th>Owner</th><td>${link.owner_name}${link.owner_active ? '' : ' (inactive)'}</td></tr>
    <tr><th>Created</th><td>${formatDateTime(link.created_at, tz)}</td></tr>
    <tr><th>Expiry</th><td>${link.expires_at ? formatDateTime(link.expires_at, tz) : html`<span class="muted">none</span>`}</td></tr>
    <tr><th>Counted, last 30 days</th><td><span data-clicks>${link.clicks_30d}</span> clicks, <span data-scans>${link.scans_30d}</span> scans</td></tr>
    ${link.notes ? html`<tr><th>Notes</th><td>${link.notes}</td></tr>` : ''}
  </tbody></table>
</section>
<aside class="card">
  <h2>QR code</h2>
  <img class="qr-img" src="/admin/links/${link.id}/qr.svg" alt="QR code for ${qrTarget}" width="220" height="220">
  <p class="muted">Encodes <code data-qr-target>${qrTarget}</code>, so scans are counted separately from clicks. Error correction level M.</p>
  <p class="qr-downloads">
    <a class="button" href="/admin/links/${link.id}/qr.svg?download=1" download>Download SVG</a>
    <a class="button" href="/admin/links/${link.id}/qr.png?download=1" download>Download PNG (1,024 px)</a>
  </p>
</aside>
</div>
${report ? linkReportSection(ctx, link, report) : ''}
${canEdit ? linkActions(ctx, link, deleteBlocker) : ''}
<section class="card">
  <h2>Change history</h2>
  ${changes.length === 0 ? html`<p class="muted">No changes yet.</p>` : html`
  <table class="history">
    <thead><tr><th>When</th><th>Who</th><th>Field</th><th>Old value</th><th>New value</th></tr></thead>
    <tbody>${changes.map((c) => html`<tr data-field="${c.field}">
      <td>${formatDateTime(c.at, tz)}</td><td>${c.user_name}</td><td>${FIELD_LABELS[c.field] || c.field}</td>
      <td data-old>${changeValue(c.field, c.old_value, lookups, tz)}</td><td data-new>${changeValue(c.field, c.new_value, lookups, tz)}</td></tr>`)}
    </tbody>
  </table>`}
</section>`;
  return layout({ ...ctx, section: 'links' }, { title: short, body, wide: true });
}

// ---- Campaigns -------------------------------------------------------------------

const PERIOD_LABELS = { 30: 'Last 30 days', 90: 'Last 90 days', all: 'All time' };

function breakdownTable(kind, rows) {
  return html`<table class="breakdown" data-breakdown="${kind}">
    <thead><tr><th>${kind === 'source' ? 'Source' : 'Medium'}</th><th class="num">Links</th><th class="num">Clicks</th><th class="num">Scans</th><th class="num">Total</th></tr></thead>
    <tbody>${rows.map((r) => html`<tr data-key="${r.key}"><td><code>${r.key}</code></td><td class="num">${r.links}</td>
      <td class="num">${fmtN(r.clicks)}</td><td class="num">${fmtN(r.scans)}</td><td class="num" data-total>${fmtN(r.total)}</td></tr>`)}</tbody></table>`;
}

function campaignCard(ctx, c) {
  const canArchive = ctx.user.role === 'admin' || ctx.user.id === c.owner_id;
  return html`
<section class="card campaign" id="campaign-${c.value}" data-campaign="${c.value}">
  <div class="page-head">
    <h2><code>${c.value}</code> <span class="muted-inline">${c.name}</span>${c.archived ? html` <span class="status archived">archived</span>` : ''}</h2>
    <span>${canArchive ? html`<form method="post" action="/admin/campaigns/${c.id}/${c.archived ? 'restore' : 'archive'}" class="inline">${csrfField(ctx)}<button>${c.archived ? 'Restore' : 'Archive'}</button></form>` : ''}</span>
  </div>
  <p class="totals">Owner ${c.owner_name} · ${plural(c.links.length, 'link', 'links')} ·
    <b data-campaign-total>${fmtN(c.total)}</b> counted (<span data-campaign-clicks>${fmtN(c.clicks)}</span> clicks, <span data-campaign-scans>${fmtN(c.scans)}</span> scans)
    ${c.previews ? html`<span class="muted">· ${plural(c.previews, 'preview', 'previews')} left out</span>` : ''}
    · <a href="/admin/links?campaign=${encodeURIComponent(c.id)}">See in Links</a></p>
  ${c.links.length === 0 ? html`<p class="muted">No links use this campaign yet.</p>` : html`
  <table class="campaign-links">
    <thead><tr><th>Link</th><th>Title</th><th>Source</th><th>Medium</th><th>Owner</th><th>Status</th><th class="num">Clicks</th><th class="num">Scans</th><th class="num">Total</th></tr></thead>
    <tbody>${c.links.map((l) => html`<tr data-slug="${l.slug}">
      <td><a href="/admin/links/${l.id}"><code>/${l.slug}</code></a></td><td>${l.title}</td><td><code>${l.utm_source}</code></td><td><code>${l.utm_medium}</code></td>
      <td>${l.owner_name}</td><td><span class="status ${l.status}">${l.status}</span></td>
      <td class="num">${fmtN(l.clicks)}</td><td class="num">${fmtN(l.scans)}</td><td class="num" data-total>${fmtN(l.clicks + l.scans)}</td></tr>`)}
    </tbody></table>
  <div class="two-col">
    <div><h3>By source</h3>${breakdownTable('source', c.bySource)}</div>
    <div><h3>By medium</h3>${breakdownTable('medium', c.byMedium)}</div>
  </div>`}
</section>`;
}

function campaignsPage(ctx, { report, errors = {}, values = {} }) {
  const r = report;
  const w = r.window;
  const body = html`
<div class="page-head"><h1>Campaigns</h1>
  <nav class="tabs" aria-label="Period">${['30', '90', 'all'].map((p) => p === r.period
    ? html`<span class="tab current" aria-current="true">${PERIOD_LABELS[p]}</span>`
    : html`<a class="tab" href="/admin/campaigns?period=${p}">${PERIOD_LABELS[p]}</a>`)}</nav>
</div>
<p class="muted">Counted clicks and scans only (no previews, bots, repeats or expired requests)${w.from ? html`, ${shortDay(w.from)} to ${shortDay(w.to)} (${ctx.settings.time_zone})` : ', all time'}.</p>
${r.campaigns.map((c) => campaignCard(ctx, c))}
<section class="card">
  <h2>Add a campaign</h2>
  <form method="post" action="/admin/campaigns" class="row-form">
    ${csrfField(ctx)}
    <label>Value <input name="value" value="${values.value || ''}" placeholder="spring-sale-2026" required></label>
    <label>Name <input name="name" value="${values.name || ''}" placeholder="Spring sale 2026" required></label>
    <button class="primary">Add campaign</button>
  </form>
  ${fieldError(errors, 'value')}${fieldError(errors, 'name')}
  <p class="muted">Archived campaigns keep their links working but are no longer offered for new links.</p>
</section>`;
  return layout({ ...ctx, section: 'campaigns' }, { title: 'Campaigns', body, wide: true });
}

// ---- Screen 5 (admins) --------------------------------------------------------------

function utmPage(ctx, { sources, mediums, errors = {}, values = {} }) {
  const list = (kind, rows) => html`
<section class="card">
  <h2>${kind === 'source' ? 'Sources' : 'Mediums'}</h2>
  <table><tbody>
    ${rows.map((r) => html`<tr><td><code>${r.value}</code></td><td>${r.active ? 'active' : 'inactive'}</td><td>
      <form method="post" action="/admin/utm/${r.id}/${r.active ? 'deactivate' : 'activate'}" class="inline">${csrfField(ctx)}<button>${r.active ? 'Deactivate' : 'Activate'}</button></form></td></tr>`)}
  </tbody></table>
  <form method="post" action="/admin/utm" class="row-form">
    ${csrfField(ctx)}<input type="hidden" name="kind" value="${kind}">
    <label>New ${kind} <input name="value" value="${values.kind === kind ? values.value || '' : ''}" required></label>
    <button class="primary">Add</button>
  </form>
  ${values.kind === kind ? fieldError(errors, 'value') : ''}
</section>`;
  const body = html`<div class="page-head"><h1>Sources and mediums</h1></div>
<p class="muted">Links can only use active values. Deactivating a value keeps it on existing links; new links can't use it.</p>
<div class="two-col">${list('source', sources)}${list('medium', mediums)}</div>`;
  return layout({ ...ctx, section: 'utm' }, { title: 'Sources and mediums', body, wide: true });
}

function presetsPage(ctx, { presets, sources, mediums, errors = {}, values = {}, editId = null }) {
  const form = (p, id) => html`
  <form method="post" action="${id ? `/admin/presets/${id}` : '/admin/presets'}" class="row-form">
    ${csrfField(ctx)}
    <label>Name <input name="name" value="${p.name || ''}" required></label>
    <label>Source <select name="source"><option value="">—</option>${sources.filter((x) => x.active || x.value === p.source).map((x) => html`<option${sel(p.source, x.value)}>${x.value}</option>`)}</select></label>
    <label>Medium <select name="medium"><option value="">—</option>${mediums.filter((x) => x.active || x.value === p.medium).map((x) => html`<option${sel(p.medium, x.value)}>${x.value}</option>`)}</select></label>
    <label>Content (optional) <input name="content" value="${p.content || ''}"></label>
    <button class="primary">${id ? 'Save' : 'Add preset'}</button>
  </form>`;
  const body = html`<div class="page-head"><h1>Presets</h1></div>
<table>
  <thead><tr><th>Name</th><th>Source</th><th>Medium</th><th>Content</th><th></th></tr></thead>
  <tbody>${presets.map((p) => html`<tr>
    <td>${p.name}</td><td><code>${p.source}</code></td><td><code>${p.medium}</code></td><td>${p.content ? html`<code>${p.content}</code>` : ''}</td>
    <td><a href="/admin/presets?edit=${p.id}">Edit</a>
      <form method="post" action="/admin/presets/${p.id}/delete" class="inline" data-confirm="Delete the preset ${p.name}? Links that used it keep their values.">${csrfField(ctx)}<button>Delete</button></form></td>
  </tr>${editId === p.id ? html`<tr><td colspan="5">${form(Object.keys(values).length ? values : p, p.id)}
    ${Object.keys(errors).map((k) => fieldError(errors, k))}</td></tr>` : ''}`)}
  </tbody>
</table>
<section class="card"><h2>Add a preset</h2>${form(editId ? {} : values, null)}${editId ? '' : Object.keys(errors).map((k) => fieldError(errors, k))}</section>`;
  return layout({ ...ctx, section: 'presets' }, { title: 'Presets', body });
}

function usersPage(ctx, { users, errors = {}, values = {}, editId = null }) {
  const domain = ctx.companyDomain;
  const body = html`<div class="page-head"><h1>Users</h1></div>
<table>
  <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th></th></tr></thead>
  <tbody>${users.map((u) => html`<tr>
    <td>${u.name}</td><td>${u.email}</td><td>${u.role}</td><td>${u.active ? 'active' : 'inactive'}</td>
    <td><a href="/admin/users?edit=${u.id}">Edit</a></td></tr>
    ${editId === u.id ? html`<tr><td colspan="5">
      <form method="post" action="/admin/users/${u.id}" class="row-form">
        ${csrfField(ctx)}
        <label>Name <input name="name" value="${(values.name ?? u.name)}" required></label>
        <label>Email <input type="email" name="email" value="${(values.email ?? u.email)}" required></label>
        <label>Role <select name="role"><option value="member"${sel(values.role ?? u.role, 'member')}>member</option><option value="admin"${sel(values.role ?? u.role, 'admin')}>admin</option></select></label>
        <label class="check"><input type="checkbox" name="active" value="1"${(values.active ?? u.active) ? raw(' checked') : ''}> Active</label>
        <button class="primary">Save</button>
      </form>${Object.keys(errors).map((k) => fieldError(errors, k))}</td></tr>` : ''}`)}
  </tbody>
</table>
<section class="card"><h2>Add a user</h2>
  <form method="post" action="/admin/users" class="row-form">
    ${csrfField(ctx)}
    <label>Name <input name="name" value="${editId ? '' : values.name || ''}" required></label>
    <label>Email <input type="email" name="email" value="${editId ? '' : values.email || ''}" placeholder="name@${domain}" required></label>
    <label>Role <select name="role"><option value="member">member</option><option value="admin"${editId ? '' : sel(values.role, 'admin')}>admin</option></select></label>
    <button class="primary">Add user</button>
  </form>
  ${editId ? '' : Object.keys(errors).map((k) => fieldError(errors, k))}
  <p class="muted">New users get an email: “You've been added to ${ctx.app.appName}”. Deactivated users can't sign in; their links stay and an admin can reassign them from Edit link.</p>
</section>`;
  return layout({ ...ctx, section: 'users' }, { title: 'Users', body });
}

function settingsPage(ctx, { values, errors = {} }) {
  const v = values;
  const domains = Array.isArray(v.allowed_destination_domains) ? v.allowed_destination_domains.join('\n') : v.allowed_destination_domains || '';
  const body = html`<div class="page-head"><h1>Settings</h1></div>
<form method="post" action="/admin/settings" class="card narrow-form">
  ${csrfField(ctx)}
  <label>Short domain <input name="short_domain" value="${v.short_domain || ''}" required></label>${fieldError(errors, 'short_domain')}
  <label>Main site URL (root redirect and the not-found page's link) <input name="main_site_url" value="${v.main_site_url || ''}" required></label>${fieldError(errors, 'main_site_url')}
  <label>Expired fallback URL <input name="expired_fallback_url" value="${v.expired_fallback_url || ''}" required></label>${fieldError(errors, 'expired_fallback_url')}
  <label>Allowed destination domains (optional, one per line; empty allows any domain)
    <textarea name="allowed_destination_domains" rows="4">${domains}</textarea></label>${fieldError(errors, 'allowed_destination_domains')}
  <label>Time zone <input name="time_zone" value="${v.time_zone || ''}" required></label>${fieldError(errors, 'time_zone')}
  <div class="actions"><button class="primary">Save settings</button></div>
</form>`;
  return layout({ ...ctx, section: 'settings' }, { title: 'Settings', body });
}

const KIND_LABELS = { expiry_reminder: 'Expiry reminder', weekly_digest: 'Weekly digest', user_added: 'User added', sign_in: 'Sign-in link' };

function outboxPage(ctx, { rows, redact, filters = {}, scope = 'all', kinds = [] }) {
  const tz = ctx.settings.time_zone;
  const f = filters;
  const kindOptions = [...new Set([...Object.keys(KIND_LABELS), ...kinds])];
  const body = html`<div class="page-head"><h1>Outbox</h1></div>
<p class="muted">Every email is written here first, then sent. No email provider is configured, so emails are marked <b>logged</b> (printed to the server log).
  ${scope === 'mine' ? html`You see the emails sent to you; admins see every email.` : ''}</p>
<p class="muted">The daily job (<code>/api/cron/daily</code>) sends expiry reminders 3 days ahead and, on Mondays from 08:00 ${tz}, each user's digest of last week.
  Running it again never sends the same email twice.</p>
<form method="get" action="/admin/outbox" class="filters">
  <input type="search" name="q" value="${f.q || ''}" placeholder="Search recipient or subject" aria-label="Search">
  <select name="kind" aria-label="Kind"><option value="">All kinds</option>
    ${kindOptions.map((k) => html`<option value="${k}"${sel(f.kind, k)}>${KIND_LABELS[k] || k}</option>`)}</select>
  <select name="status" aria-label="Status"><option value="">Any status</option>
    ${['queued', 'sent', 'failed', 'logged'].map((st) => html`<option value="${st}"${sel(f.status, st)}>${st}</option>`)}</select>
  <button>Filter</button>
  <a href="/admin/outbox">Clear</a>
</form>
<p class="muted">${rows.length} ${rows.length === 1 ? 'email' : 'emails'}, newest first.</p>
<table class="outbox">
  <thead><tr><th>Queued</th><th>Kind</th><th>To</th><th>Subject</th><th>Status</th></tr></thead>
  <tbody>
  ${rows.length === 0 ? html`<tr><td colspan="5" class="muted">No emails yet.</td></tr>` : ''}
  ${rows.map((n) => html`<tr data-kind="${n.kind}" data-to="${n.to_email}">
    <td>${n.queued_at ? formatDateTime(n.queued_at, tz) : ''}</td><td>${KIND_LABELS[n.kind] || n.kind}</td><td>${n.to_email}</td>
    <td><details><summary data-subject>${n.subject}</summary><pre>${redact && n.kind === 'sign_in' ? '[sign-in link hidden in production; see the server log]' : n.body}</pre></details></td>
    <td><span class="status ${n.status}">${n.status}</span>${n.error ? html`<br><small class="error">${n.error}</small>` : ''}</td></tr>`)}
  </tbody>
</table>`;
  return layout({ ...ctx, section: 'outbox' }, { title: 'Outbox', body, wide: true });
}

module.exports = {
  layout, signInPage, verifyPage, notAUserPage, errorPage, linksPage, linkFormPage, linkPage, campaignsPage,
  utmPage, presetsPage, usersPage, settingsPage, outboxPage,
};
