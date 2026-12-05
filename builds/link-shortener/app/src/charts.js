'use strict';
// Server-rendered SVG chart: counted clicks and scans per day, stacked bars.
// Colours come from classes in app.css (the CSP blocks inline styles).
const { html } = require('./html');

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const shortDay = (key) => { const [, m, d] = key.split('-').map(Number); return `${MONTHS[m - 1]} ${d}`; };
const plural = (n, one, many) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

// A "nice" axis maximum and step (1, 2 or 5 times a power of ten), about 4 gridlines.
function niceScale(max) {
  if (!(max > 0)) return { max: 4, step: 1 };
  const rough = max / 4;
  const pow = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((m) => m * pow).find((s) => s >= rough);
  const s = Math.max(1, step);
  return { max: Math.ceil(max / s) * s, step: s };
}

const r1 = (n) => Math.round(n * 10) / 10;

// days: [{ date: 'YYYY-MM-DD', clicks, scans }], oldest first.
function dailyChart(days, { width = 760, height = 220 } = {}) {
  const m = { top: 12, right: 8, bottom: 26, left: 40 };
  const pw = width - m.left - m.right;
  const ph = height - m.top - m.bottom;
  const n = days.length;
  const peak = Math.max(0, ...days.map((d) => d.clicks + d.scans));
  const { max, step } = niceScale(peak);
  const y = (v) => m.top + ph - (v / max) * ph;
  const slot = pw / n;
  const bw = Math.max(1, slot * (n > 45 ? 0.8 : 0.7));
  const labelEvery = n > 45 ? 14 : 7;
  const totalClicks = days.reduce((s, d) => s + d.clicks, 0);
  const totalScans = days.reduce((s, d) => s + d.scans, 0);
  const summary = `Counted clicks and scans per day, ${shortDay(days[0].date)} to ${shortDay(days[n - 1].date)}: ${plural(totalClicks, 'click', 'clicks')} and ${plural(totalScans, 'scan', 'scans')}. Busiest day: ${peak}.`;

  const grid = [];
  for (let v = 0; v <= max; v += step) {
    grid.push(html`<line class="grid${v === 0 ? ' base' : ''}" x1="${m.left}" x2="${width - m.right}" y1="${r1(y(v))}" y2="${r1(y(v))}"/>
<text class="tick" x="${m.left - 6}" y="${r1(y(v) + 4)}" text-anchor="end">${v}</text>`);
  }
  const bars = days.map((d, i) => {
    const x = m.left + i * slot + (slot - bw) / 2;
    const yc = y(d.clicks);
    const ys = y(d.clicks + d.scans);
    const label = `${shortDay(d.date)}: ${plural(d.clicks, 'click', 'clicks')}, ${plural(d.scans, 'scan', 'scans')}`;
    return html`<g data-day="${d.date}" data-clicks="${d.clicks}" data-scans="${d.scans}"><title>${label}</title>
<rect class="hit" x="${r1(m.left + i * slot)}" y="${m.top}" width="${r1(slot)}" height="${ph}"/>
${d.clicks ? html`<rect class="bar-clicks" x="${r1(x)}" y="${r1(yc)}" width="${r1(bw)}" height="${r1(y(0) - yc)}"/>` : ''}
${d.scans ? html`<rect class="bar-scans" x="${r1(x)}" y="${r1(ys)}" width="${r1(bw)}" height="${r1(yc - ys)}"/>` : ''}
${(n - 1 - i) % labelEvery === 0 ? (i === n - 1
    ? html`<text class="tick" x="${r1(m.left + (i + 1) * slot)}" y="${height - 8}" text-anchor="end">${shortDay(d.date)}</text>`
    : html`<text class="tick" x="${r1(m.left + i * slot + slot / 2)}" y="${height - 8}" text-anchor="middle">${shortDay(d.date)}</text>`) : ''}</g>`;
  });
  return html`<svg class="chart" viewBox="0 0 ${width} ${height}" width="100%" role="img" aria-label="${summary}" xmlns="http://www.w3.org/2000/svg" preserveAspectRatio="xMidYMid meet">
${grid}
${bars}
</svg>`;
}

module.exports = { dailyChart, niceScale, shortDay };
