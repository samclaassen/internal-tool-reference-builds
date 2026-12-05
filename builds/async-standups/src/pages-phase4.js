'use strict';
// Phase 4 screens and endpoints: Insights (screen 7, section 10) and the
// Reports CSV export (screen 8). Pause and Resume (R15) live with Standup
// settings in app.js. Every GET here only reads (R18).

const { layout, html, errorBox } = require('./html');
const { AppError } = require('./access');
const insights = require('./insights');
const { fmtRange } = require('./format');
const { dateInZone } = require('./tz');

function registerPhase4({ app, route, errorPage, withStandup }) {
  const { db, clock } = app;
  const yearFor = (ctx) => Number(dateInZone(clock.now(), ctx.user.time_zone).slice(0, 4));
  const query = (ctx) => ({ from: ctx.url.searchParams.get('from'), to: ctx.url.searchParams.get('to') });
  const exportUrl = (standup, from, to) => `/standups/${standup.id}/export?from=${from}&to=${to}`;

  // ---------- Insights (screen 7) ----------
  function renderInsights(ctx, standup) {
    // R1 first: only managers of the standup and admins (R2 was checked by withStandup).
    try { insights.requireInsights(db, ctx.user, standup); } catch (err) { return errorPage(ctx, err); }
    const now = clock.now();
    let data = null;
    let error = null;
    let status = 200;
    try {
      data = insights.loadInsights(db, ctx.user, standup, query(ctx), now);
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
      error = err.message; status = err.status;
    }
    if (ctx.json) {
      if (error) return ctx.sendJson(status, { error });
      return ctx.sendJson(200, {
        ...data,
        range_label: fmtRange(data.from, data.to, yearFor(ctx)),
        export_url: exportUrl(standup, data.from, data.to),
        filename: insights.exportFileName(standup.name, data.from, data.to),
      });
    }
    const year = yearFor(ctx);
    const q = query(ctx);
    const defaults = insights.defaultRange(standup, now);
    const fromValue = data ? data.from : (q.from || defaults.from);
    const toValue = data ? data.to : (q.to || defaults.to);
    const cells = (key, r) => html`
      <td data-testid="insights-${key}-on-time">${r.on_time}</td>
      <td data-testid="insights-${key}-late">${r.late}</td>
      <td data-testid="insights-${key}-missed">${r.missed}</td>
      <td data-testid="insights-${key}-away">${r.away}</td>
      <td data-testid="insights-${key}-reported">${r.reported_text}</td>`;
    // Person cells are keyed by name: insights-on-time-<name> and so on.
    const personCells = (r) => html`
      <td data-testid="insights-on-time-${r.name}">${r.on_time}</td>
      <td data-testid="insights-late-${r.name}">${r.late}</td>
      <td data-testid="insights-missed-${r.name}">${r.missed}</td>
      <td data-testid="insights-away-${r.name}">${r.away}</td>
      <td data-testid="insights-reported-${r.name}">${r.reported_text}</td>`;
    const table = data ? html`<div class="table-wrap"><table data-testid="insights-table">
      <thead><tr><th>Person</th><th>On time</th><th>Late</th><th>Missed</th><th>Away</th><th>Reported</th></tr></thead>
      <tbody>${data.rows.length ? data.rows.map((r) => html`<tr data-testid="insights-row-${r.name}" data-person-id="${r.person_id}" data-removed="${r.removed ? '1' : '0'}">
        <td><span data-testid="insights-name-${r.name}">${r.name}</span>${r.removed ? html` <span class="badge" data-testid="insights-removed-${r.name}">Removed</span>` : ''}</td>
        ${personCells(r)}</tr>`) : html`<tr><td colspan="6" class="muted" data-testid="insights-empty">No check-ins in this range.</td></tr>`}</tbody>
      <tfoot><tr data-testid="insights-row-team"><th scope="row" data-testid="insights-team-name">Team</th>${cells('team', data.team)}</tr></tfoot>
    </table></div>` : '';
    layout(ctx, {
      title: `${standup.name} insights`, status,
      body: html`<p><a href="/standups">← Standups</a> · <a href="/standups/${standup.id}/feed" data-testid="insights-feed-link">Feed</a> · <a href="/standups/${standup.id}/settings" data-testid="insights-settings-link">Settings</a></p>
      <h1 data-testid="page-heading">${standup.name} insights</h1>
      ${errorBox(error)}
      <form method="get" action="/standups/${standup.id}/insights" class="card" data-testid="insights-form">
        <div class="row" style="align-items:flex-end">
          <div><label for="in-from">From (report date)</label><input type="date" id="in-from" name="from" value="${fromValue}" data-testid="insights-from"></div>
          <div><label for="in-to">To (report date)</label><input type="date" id="in-to" name="to" value="${toValue}" data-testid="insights-to"></div>
          <div><button type="submit" data-testid="insights-apply">Apply</button>
            <a href="/standups/${standup.id}/insights" data-testid="insights-default">Last 14 days</a></div>
        </div>
        <p class="note">Up to ${insights.MAX_RANGE_DAYS} days, both dates included. Reported counts on-time and late reports out of reported plus missed; away days and check-ins still open are not counted.</p>
      </form>
      ${data ? html`<h2 data-testid="insights-range" data-from="${data.from}" data-to="${data.to}">${fmtRange(data.from, data.to, year)}</h2>
        ${table}
        <section class="card"><h2 style="margin-top:0">Reports CSV</h2>
          <p class="note">One row per answer for ${fmtRange(data.from, data.to, year)}, as <span data-testid="insights-export-filename">${insights.exportFileName(standup.name, data.from, data.to)}</span>.</p>
          <a class="button" href="${exportUrl(standup, data.from, data.to)}" download data-testid="insights-export">Export CSV</a>
        </section>` : ''}`,
    });
  }
  route('GET', '/standups/:id/insights', withStandup(renderInsights));
  route('GET', '/api/standups/:id/insights', withStandup((ctx, s) => { ctx.json = true; return renderInsights(ctx, s); }));

  // ---------- Export (screen 8) ----------
  function sendExport(ctx, standup) {
    let data;
    try { data = insights.loadExport(db, ctx.user, standup, query(ctx), clock.now()); } catch (err) {
      if (err instanceof AppError) return errorPage(ctx, err);
      throw err;
    }
    ctx.res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${data.filename}"`,
      'Cache-Control': 'no-store',
    });
    ctx.res.end(data.csv);
    return undefined;
  }
  route('GET', '/standups/:id/export', withStandup(sendExport));
  route('GET', '/standups/:id/export.csv', withStandup(sendExport));
  route('GET', '/api/standups/:id/export', withStandup(sendExport));
}

module.exports = { registerPhase4 };
