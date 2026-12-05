// Phase 4 screens and routes: the personal calendar feed (R7) with link
// regeneration, the week CSV export and the one-page landscape print view
// (section 12).

import { html, raw } from '../html.js';
import { getSettings, tx } from '../db.js';
import { now } from '../clock.js';
import { fmtHours, fmtMoney } from '../rules.js';
import { fmtDate, fmtDateRange, fmtDayDate, fmtInstant, isDateStr, mondayOf, toLocal } from '../time.js';
import { getWeekByStart, weekSummary } from '../schedule.js';
import {
  FEED_FUTURE_DAYS, FEED_PAST_DAYS, buildIcs, csvFileName, feedEntry, feedShifts, personByCalendarToken,
  regenerateCalendarToken, weekCsv,
} from '../export.js';

// ---------------------------------------------------------------- helpers

// Absolute base URL for links people paste into calendar apps. PUBLIC_URL
// wins; otherwise the request's own host (and X-Forwarded-Proto behind a proxy).
export function baseUrl(ctx) {
  const fixed = String(ctx.env?.PUBLIC_URL || '').trim().replace(/\/+$/, '');
  if (fixed) return fixed;
  const proto = String(ctx.req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim() || 'http';
  const host = String(ctx.req.headers['x-forwarded-host'] || ctx.req.headers.host || 'localhost').split(',')[0].trim();
  return `${proto}://${host}`;
}

export function feedPath(token) {
  return `/calendar/${token}.ics`;
}

function weekParam(ctx) {
  const s = String(ctx.url.searchParams.get('week') || '');
  return isDateStr(s) ? mondayOf(s) : mondayOf(toLocal(now(), ctx.tz).date);
}

function notFoundText(ctx) {
  ctx.send(404, 'Not found.\n', { 'content-type': 'text/plain; charset=utf-8' });
}

// ---------------------------------------------------------------- Calendar page

function calendarPage(ctx) {
  const { db, person, tz } = ctx;
  const base = baseUrl(ctx);
  const url = `${base}${feedPath(person.calendar_token)}`;
  const webcal = url.replace(/^https?:\/\//, 'webcal://');
  const entries = feedShifts(db, person.id).map((s) => feedEntry(s, tz));
  const today = toLocal(now(), tz).date;
  ctx.page('Calendar feed', html`
<div class="myshifts">
<p><a href="${person.is_manager ? '/my-shifts' : '/'}">&larr; My shifts</a></p>
<h1>Calendar feed</h1>
<p>Subscribe once and your published shifts show up in your phone's calendar: position and times, from ${FEED_PAST_DAYS} days ago to ${FEED_FUTURE_DAYS} days ahead. Draft weeks never appear. Your calendar app picks up changes when it refreshes the feed (most apps check every few hours).</p>

<div class="card">
  <label for="feed-url">Your private calendar link</label>
  <input id="feed-url" class="feedurl" type="text" readonly value="${url}" onfocus="this.select()">
  <div class="actions">
    <a class="button" href="${webcal}">Subscribe on this device</a>
    <a class="button secondary" href="${feedPath(person.calendar_token)}">Download .ics</a>
    <a class="button secondary" href="${feedPath(person.calendar_token)}?view=text">View the feed</a>
  </div>
  <p class="hint">Anyone who has this link can see your shifts. If it was shared by mistake, make a new link below: the old one stops working straight away.</p>
</div>

<h2>How to add it</h2>
<ul class="howto">
  <li><b>iPhone or iPad:</b> tap <i>Subscribe on this device</i>, then <i>Subscribe</i>.</li>
  <li><b>Google Calendar:</b> on a computer, open Google Calendar, choose <i>Other calendars</i> → <i>+</i> → <i>From URL</i>, and paste the link. It then shows on your Android phone too.</li>
  <li><b>Outlook:</b> <i>Add calendar</i> → <i>Subscribe from web</i>, and paste the link.</li>
</ul>

<h2>In your feed right now</h2>
${entries.length ? html`<ul class="mylist cards1">${entries.map((e) => html`<li class="mycard"><div class="when"><b>${fmtDayDate(e.date)}</b>${e.date === today ? ' (today)' : ''} · ${e.position} <span class="t">${e.start} to ${e.end}</span></div></li>`)}</ul>
<p class="hint">${entries.length} published ${entries.length === 1 ? 'shift' : 'shifts'}. Times are ${tz}.</p>`
    : html`<p class="card muted">No published shifts in this window yet.</p>`}

<h2>Make a new link</h2>
<form method="post" action="/calendar/regenerate" class="card" onsubmit="return confirm('Make a new calendar link? The old link stops working, so you will need to subscribe again with the new one.')">
  <p style="margin-top:0">The current link stops working (it will return Not found), and calendars subscribed to it stop updating. Subscribe again with the new link.</p>
  <button type="submit" class="danger">Make a new link</button>
</form>
</div>`);
}

// ---------------------------------------------------------------- Print view

// Font size (pt) that fits the grid on one landscape page. Budget: A4
// landscape is the shortest common landscape page (210 mm tall); with 8 mm
// margins that leaves about 550 pt, of which 515 pt is used for safety.
// Each shift block is two lines (times, then position); at large team sizes
// the blocks become one line ("compact").
export function printLayout(rows, { costs = false } = {}) {
  const BUDGET_PT = 515;
  const LINE = 1.22;
  const fixedEm = 4.6 /* title, subtitle, footnote */ + 1.7 /* day headings */ + 1.7 * (costs ? 2 : 1) /* footer rows */;
  const rowEm = (lines) => rows.reduce((a, r) => a + Math.max(1, r) * lines * LINE + 0.5, 0);
  let compact = false;
  let size = BUDGET_PT / (fixedEm + rowEm(2));
  if (size < 7) {
    compact = true;
    size = Math.min(7, BUDGET_PT / (fixedEm + rowEm(1)));
  }
  size = Math.max(4.5, Math.min(11, size));
  return { size: Math.floor(size * 10) / 10, compact };
}

function printPage(ctx, week) {
  const { db, tz } = ctx;
  const settings = getSettings(db);
  const costs = ctx.url.searchParams.get('costs') === '1';
  const sum = weekSummary(db, week, settings);
  const days = sum.days;

  // Rows: open shifts first, then everyone with a shift this week (A to Z).
  const byPerson = new Map();
  for (const s of sum.shifts) {
    const key = s.person_id || '';
    if (!byPerson.has(key)) byPerson.set(key, { id: key, name: s.person_id ? s.person_name : 'Open shifts', inactive: s.person_id && !s.person_active, shifts: [] });
    byPerson.get(key).shifts.push(s);
  }
  const people = [...byPerson.values()].filter((r) => r.id).sort((a, b) => a.name.localeCompare(b.name));
  const rows = [{ id: '', name: 'Open shifts', shifts: byPerson.get('')?.shifts || [] }, ...people];
  const maxPerCell = (r) => Math.max(1, ...days.map((d) => r.shifts.filter((s) => s.local.date === d).length));
  const { size, compact } = printLayout(rows.map(maxPerCell), { costs });

  const block = (s) => (compact
    ? html`<span class="b"><span class="t">${s.local.start}–${s.local.end}</span> <span class="p">${s.position_name}</span></span>`
    : html`<span class="b"><span class="t">${s.local.start}–${s.local.end}</span><span class="p">${s.position_name}</span></span>`);
  const rowMinutes = (r) => r.shifts.reduce((a, s) => a + s.minutes, 0);
  const lastDay = days[6];
  const range = `${fmtDateRange(week.week_start, lastDay)}, ${lastDay.slice(0, 4)}`;
  const status = week.status === 'published' ? `Published ${fmtInstant(week.published_at, tz)}` : 'DRAFT: not published, staff cannot see this week yet';
  const toggle = new URLSearchParams({ week: week.week_start, ...(costs ? {} : { costs: '1' }) });

  const page = html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Week of ${fmtDate(week.week_start)} · ${settings.location_name} (print)</title>
<style>
@page { size: landscape; margin: 8mm; }
* { box-sizing: border-box; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { margin: 0; color: #000; background: #fff; font: ${size}pt/1.22 system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif; }
.toolbar { font: 15px/1.4 system-ui, sans-serif; display: flex; flex-wrap: wrap; gap: .5rem 1rem; align-items: center; padding: .75rem 1rem; background: #f3f5f8; border-bottom: 1px solid #dde1e8; }
.toolbar button, .toolbar a.btn { font: inherit; font-weight: 600; padding: .5rem 1rem; min-height: 44px; border-radius: 8px; border: 1px solid #1f5fbf; background: #1f5fbf; color: #fff; cursor: pointer; text-decoration: none; display: inline-flex; align-items: center; }
.toolbar a.btn.secondary { background: #fff; color: #1f5fbf; }
.toolbar .hint { color: #5d6677; font-size: 13px; flex-basis: 100%; margin: 0; }
.sheet { padding: 0; }
header.h { display: flex; justify-content: space-between; align-items: baseline; gap: 1em; margin: 0 0 .35em; }
h1 { font-size: 1.45em; margin: 0; }
.sub { color: #333; }
.draft { color: #a32020; font-weight: 700; }
table { width: 100%; border-collapse: collapse; table-layout: fixed; }
col.name { width: 9em; }
col.tot { width: ${costs ? '6.4em' : '4.2em'}; }
th, td { border: 1px solid #666; padding: .2em .3em; vertical-align: top; text-align: left; overflow: hidden; }
thead th { background: #e8ebf0; white-space: nowrap; }
tbody th, tfoot th { font-weight: 700; white-space: nowrap; text-overflow: ellipsis; }
tbody th .pos { display: block; font-weight: 400; font-size: .85em; color: #444; }
tr.open th, tr.open td { background: #fff6dc; }
tfoot th, tfoot td { background: #f0f2f5; font-weight: 700; }
td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
.b { display: block; margin: 0 0 .15em; }
.b:last-child { margin-bottom: 0; }
.t { font-weight: 700; font-variant-numeric: tabular-nums; white-space: nowrap; display: ${compact ? 'inline' : 'block'}; }
.p { display: ${compact ? 'inline' : 'block'}; }
.foot { margin: .35em 0 0; color: #333; font-size: .85em; }
tr { break-inside: avoid; page-break-inside: avoid; }
@media screen {
  .sheet { padding: 1rem; overflow-x: auto; }
  table { min-width: 760px; }
}
@media print {
  .toolbar { display: none; }
  html, body { height: auto; }
}
</style>
</head>
<body>
<div class="toolbar">
  <button type="button" onclick="window.print()">Print</button>
  <a class="btn secondary" href="/schedule?week=${week.week_start}">Back to the schedule</a>
  <a class="btn secondary" href="/schedule/print?${toggle.toString()}">${costs ? 'Hide labor cost' : 'Include labor cost (managers’ copy)'}</a>
  <p class="hint">Sized to fit one landscape page. If your browser's print dialog shows Portrait, choose Landscape.${costs ? ' This copy shows labor cost: do not post it where staff can see it.' : ' No wages or costs are printed, so this copy can be posted for staff.'}</p>
</div>
<div class="sheet">
<header class="h">
  <h1>${settings.location_name} · Week of ${range}</h1>
  <span class="sub${week.status === 'published' ? '' : ' draft'}">${status}</span>
</header>
<table>
<colgroup><col class="name">${days.map(() => html`<col>`)}<col class="tot"></colgroup>
<thead><tr><th scope="col">Person</th>${days.map((d) => html`<th scope="col">${fmtDayDate(d)}</th>`)}<th scope="col" class="num">Hours</th></tr></thead>
<tbody>
${rows.map((r) => html`<tr${r.id ? '' : raw(' class="open"')}><th scope="row" title="${r.name}">${r.name}${r.inactive ? ' (inactive)' : ''}</th>${days.map((d) => html`<td>${r.shifts.filter((s) => s.local.date === d).map(block)}</td>`)}<td class="num">${fmtHours(rowMinutes(r))}</td></tr>`)}
</tbody>
<tfoot>
<tr><th scope="row">Hours</th>${days.map((d) => html`<td class="num">${fmtHours(sum.perDay[d].minutes)}</td>`)}<td class="num">${fmtHours(sum.totalMinutes)}</td></tr>
${costs ? html`<tr><th scope="row">Labor</th>${days.map((d) => html`<td class="num">${fmtMoney(sum.perDay[d].cost)}</td>`)}<td class="num">${fmtMoney(sum.totalCost)}</td></tr>` : ''}
</tfoot>
</table>
<p class="foot">${sum.shifts.length} shifts, ${fmtHours(sum.totalMinutes)} hours${costs ? html`, ${fmtMoney(sum.totalCost)} labor (open shifts at the position's average wage)` : ''}. Times are ${tz}; a shift that ends after midnight counts for the day it starts. Printed ${fmtInstant(now().toISOString(), tz)}.</p>
</div>
</body>
</html>`;
  ctx.send(200, String(page), { 'content-type': 'text/html; charset=utf-8' });
}

// ---------------------------------------------------------------- routes

export function register({ route, HttpError }) {
  // R7: the feed itself. Public (calendar apps can't sign in); the unguessable
  // token is the key. Unknown, regenerated or inactive tokens are Not found.
  route('GET', '/calendar/:file', 'public', (ctx) => {
    const m = /^(.+)\.ics$/.exec(ctx.params.file);
    const person = m ? personByCalendarToken(ctx.db, m[1]) : null;
    if (!person) return notFoundText(ctx);
    const host = String(ctx.req.headers.host || 'shift-scheduling').replace(/:\d+$/, '') || 'shift-scheduling';
    const body = buildIcs(ctx.db, person, { host });
    if (ctx.url.searchParams.get('view') === 'text') {
      return ctx.send(200, body, { 'content-type': 'text/plain; charset=utf-8' });
    }
    ctx.send(200, body, {
      'content-type': 'text/calendar; charset=utf-8',
      'content-disposition': 'inline; filename="shifts.ics"',
    });
  });

  route('GET', '/calendar', 'user', (ctx) => calendarPage(ctx));

  route('POST', '/calendar/regenerate', 'user', (ctx) => {
    const { db, person } = ctx;
    tx(db, () => regenerateCalendarToken(db, person, person));
    ctx.redirect('/calendar', { type: 'ok', msg: 'New calendar link made. The old link no longer works: subscribe again with the link below.' });
  });

  // Managers can disable someone's link (for example, a lost phone). The
  // new link is shown only to the person, on their own Calendar feed page.
  route('POST', '/people/:id/calendar-link', 'manager', (ctx) => {
    const { db, person } = ctx;
    const p = db.prepare('SELECT * FROM person WHERE id = ?').get(ctx.params.id);
    if (!p) throw new HttpError(404, 'No such person.');
    tx(db, () => regenerateCalendarToken(db, p, person));
    ctx.redirect(`/people/${encodeURIComponent(p.id)}`, { type: 'ok', msg: p.id === person.id ? 'New calendar link made. The old link no longer works.' : `${p.name}'s old calendar link no longer works. They will find the new link on their Calendar feed page.` });
  });

  // Section 12: CSV export of a week for payroll (managers only).
  route('GET', '/schedule/export.csv', 'manager', (ctx) => {
    const { db } = ctx;
    const ws = weekParam(ctx);
    const week = getWeekByStart(db, ws);
    if (!week) throw new HttpError(404, `There is no schedule for the week of ${fmtDate(ws)}.`);
    const settings = getSettings(db);
    ctx.send(200, weekCsv(db, week), {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${csvFileName(settings, week)}"`,
    });
  });

  // Section 12: the week grid on one landscape page (managers only).
  route('GET', '/schedule/print', 'manager', (ctx) => {
    const ws = weekParam(ctx);
    const week = getWeekByStart(ctx.db, ws);
    if (!week) throw new HttpError(404, `There is no schedule for the week of ${fmtDate(ws)}.`);
    printPage(ctx, week);
  });
}

