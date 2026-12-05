'use strict';
// Weekly progress chart for the Key result page (section 9, screen 4).
// weeklySeries() is the logic (exact progress, R3); chartSvg() draws it as an
// accessible inline SVG with a title and description. The page also shows the
// same points as a data table.

const E = require('./engine');
const T = require('./time');
const { html } = require('./html');

/**
 * Start and target in effect at the end of a calendar date: the key result's
 * current start and target, with every target change made after that date undone.
 */
function startTargetOn(kr, targetChanges, dateStr, tz) {
  let start = Number(kr.start_x100), target = Number(kr.target_x100);
  const newestFirst = [...targetChanges].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  for (const tc of newestFirst) {
    if (T.dateInTz(new Date(tc.at), tz) <= dateStr) break;
    if (tc.field === 'start') start = Number(tc.old_x100);
    else target = Number(tc.old_x100);
  }
  return { start, target };
}

/**
 * One point per week of the cycle that has started, as of the end of that week
 * (or as of today for the week in progress). Week 1 is days 1 to 7 of the cycle.
 * Each point uses the latest check-in on or before that date (the start value
 * before the first check-in) and the start and target in effect on that date.
 * Expected pace is the share of the cycle that has passed by that day (section 6),
 * a straight line from 0% at the start to 100% at the end.
 */
function weeklySeries({ kr, cycle, checkIns, targetChanges = [], today, tz }) {
  const total = T.daysBetween(cycle.starts_on, cycle.ends_on) + 1;
  let lastDate = today < cycle.ends_on ? today : cycle.ends_on;
  if (cycle.status === 'closed' && cycle.closed_at) {
    const closedOn = T.dateInTz(new Date(cycle.closed_at), tz);
    if (closedOn < lastDate) lastDate = closedOn;
  }
  const lastDay = lastDate < cycle.starts_on ? 0 : T.daysBetween(cycle.starts_on, lastDate) + 1;
  const dated = checkIns
    .map((c) => ({ ...c, date: T.dateInTz(new Date(c.at), tz) }))
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  const weeks = [];
  const weekCount = Math.ceil(lastDay / 7);
  for (let w = 1; w <= weekCount; w++) {
    const firstDay = 7 * (w - 1) + 1;
    const endDay = Math.min(7 * w, total);
    const day = Math.min(endDay, lastDay);
    const date = T.addDays(cycle.starts_on, day - 1);
    const firstDate = T.addDays(cycle.starts_on, firstDay - 1);
    const { start, target } = startTargetOn(kr, targetChanges, date, tz);
    const upTo = dated.filter((c) => c.date <= date);
    const latest = upTo.length ? upTo[upTo.length - 1] : null;
    const value = latest ? Number(latest.value_x100) : start;
    const k = { metric: kr.metric, start_x100: start, target_x100: target, current_x100: value };
    const p = E.krProgress(k);
    const expected = E.frac(day, total);
    const pace = E.krPace(k, expected);
    weeks.push({
      week: w, firstDate, date, day, partial: day < endDay,
      valueX100: value, start_x100: start, target_x100: target,
      progress: p.value, progressPct: E.toPercent(p.value), exceeded: p.exceeded,
      expected, expectedPct: E.toPercent(expected),
      pace, paceLabel: E.paceLabel(pace),
      checkInsThisWeek: dated.filter((c) => c.date >= firstDate && c.date <= date).length,
    });
  }
  return { total, lastDay, weeks, notStarted: lastDay === 0 };
}

// ---------- drawing ----------

const W = 640, H = 280;
const M = { left: 48, right: 20, top: 18, bottom: 44 };
const COLORS = { progress: '#1a56db', expected: '#6b7280', grid: '#e6e9ef', axis: '#9aa3b2', ink: '#1d2433', muted: '#566074', today: '#b45309' };

const fx = (n) => Math.round(n * 10) / 10;
const pctOf = (f) => (Number(f.n) / Number(f.d)) * 100; // drawing only; labels use exact rounding

/** Inline SVG of a weeklySeries() result. */
function chartSvg(series, { id, title, todayDay = null }) {
  const { total, weeks } = series;
  const iw = W - M.left - M.right, ih = H - M.top - M.bottom;
  const x = (day) => fx(M.left + (day / total) * iw);
  const y = (pct) => fx(M.top + (1 - pct / 100) * ih);
  const last = weeks[weeks.length - 1];
  const desc = weeks.length
    ? `Expected pace is a straight line from 0% on day 0 to 100% on day ${total}. `
      + weeks.map((w) => `Week ${w.week}${w.partial ? ' so far' : ''} (${T.formatDateStr(w.date, false)}): ${w.progressPct}% against ${w.expectedPct}% expected`).join('; ')
      + `. Latest: ${last.progressPct}%, ${last.paceLabel}.`
    : `The cycle has not started. Expected pace will run from 0% on day 0 to 100% on day ${total}.`;

  const gridY = [0, 25, 50, 75, 100].map((p) => html`<line x1="${M.left}" x2="${W - M.right}" y1="${y(p)}" y2="${y(p)}" stroke="${COLORS.grid}" stroke-width="1"/>
    <text x="${M.left - 8}" y="${y(p) + 4}" text-anchor="end" font-size="11" fill="${COLORS.muted}">${p}%</text>`);
  const weekTotal = Math.ceil(total / 7);
  const step = Math.max(1, Math.ceil(weekTotal / 13));
  const ticks = [];
  for (let w = 1; w <= weekTotal; w++) {
    const d = Math.min(7 * w, total);
    ticks.push(html`<line x1="${x(d)}" x2="${x(d)}" y1="${M.top + ih}" y2="${M.top + ih + 4}" stroke="${COLORS.axis}"/>`);
    if ((w - 1) % step === 0) ticks.push(html`<text x="${x(d)}" y="${M.top + ih + 17}" text-anchor="middle" font-size="11" fill="${COLORS.muted}">W${w}</text>`);
  }
  const todayMark = todayDay && todayDay >= 1 && todayDay <= total
    ? html`<line x1="${x(todayDay)}" x2="${x(todayDay)}" y1="${M.top}" y2="${M.top + ih}" stroke="${COLORS.today}" stroke-width="1" stroke-dasharray="2 3"/>
      <text x="${x(todayDay) + 4}" y="${M.top + 10}" font-size="11" fill="${COLORS.muted}">Today, day ${todayDay}</text>` : '';
  const pts = weeks.map((w) => `${x(w.day)},${y(pctOf(w.progress))}`).join(' ');
  return html`<svg id="${id}" class="chart" role="img" aria-labelledby="${id}-title ${id}-desc" viewBox="0 0 ${W} ${H}" width="100%" style="max-width:${W}px;height:auto;display:block">
  <title id="${id}-title">${title}</title>
  <desc id="${id}-desc">${desc}</desc>
  <g aria-hidden="true">
    ${gridY}
    <line x1="${M.left}" x2="${W - M.right}" y1="${M.top + ih}" y2="${M.top + ih}" stroke="${COLORS.axis}"/>
    ${ticks}
    <text x="${M.left + iw / 2}" y="${H - 6}" text-anchor="middle" font-size="11" fill="${COLORS.muted}">Week of the cycle (day 0 to day ${total})</text>
    ${todayMark}
    <line class="expected-line" x1="${x(0)}" y1="${y(0)}" x2="${x(total)}" y2="${y(100)}" stroke="${COLORS.expected}" stroke-width="2" stroke-dasharray="6 4"/>
    <text x="${x(total * 0.6) + 10}" y="${y(60) + 16}" font-size="11" fill="${COLORS.muted}">Expected pace</text>
    ${weeks.length > 1 ? html`<polyline class="progress-line" points="${pts}" fill="none" stroke="${COLORS.progress}" stroke-width="2" stroke-linejoin="round"/>` : ''}
  </g>
  ${weeks.map((w) => html`<circle class="week-point" data-week="${w.week}" cx="${x(w.day)}" cy="${y(pctOf(w.progress))}" r="5" fill="${w.partial ? '#fff' : COLORS.progress}" stroke="${w.partial ? COLORS.progress : '#fff'}" stroke-width="2"><title>Week ${w.week}${w.partial ? ' so far' : ''}, ${T.formatDateStr(w.date, false)}: ${w.progressPct}% (expected ${w.expectedPct}%, ${w.paceLabel})</title></circle>`)}
  ${last ? html`<text aria-hidden="true" x="${x(last.day) + 8}" y="${y(pctOf(last.progress)) - 8}" font-size="12" font-weight="700" fill="${COLORS.ink}">${last.progressPct}%</text>` : ''}
</svg>`;
}

/** Legend in HTML (identity is never color alone). */
function chartLegend() {
  return html`<p class="small chart-legend" aria-hidden="true">
    <svg width="28" height="10" style="vertical-align:middle"><line x1="0" y1="5" x2="28" y2="5" stroke="${COLORS.progress}" stroke-width="2"/><circle cx="14" cy="5" r="4" fill="${COLORS.progress}"/></svg> Progress at the end of each week (hollow: week in progress)
    &nbsp;&nbsp;<svg width="28" height="10" style="vertical-align:middle"><line x1="0" y1="5" x2="28" y2="5" stroke="${COLORS.expected}" stroke-width="2" stroke-dasharray="6 4"/></svg> Expected pace: 0% at the start to 100% at the end
  </p>`;
}

module.exports = { weeklySeries, startTargetOn, chartSvg, chartLegend };
