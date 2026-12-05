// Pure status and uptime rules (R1, R3, section 6). No database access here.
import { addDays, startOfDay, dateKey } from './time.js';

// Severity, worst last. Section 6 order: major outage, partial outage, degraded performance,
// under maintenance, operational.
export const SEVERITY = ['operational', 'under_maintenance', 'degraded_performance', 'partial_outage', 'major_outage'];

export const STATUS_LABELS = {
  operational: 'Operational',
  degraded_performance: 'Degraded performance',
  partial_outage: 'Partial outage',
  major_outage: 'Major outage',
  under_maintenance: 'Under maintenance',
};

export const BANNER_TEXT = {
  major_outage: 'Major outage',
  partial_outage: 'Partial outage',
  degraded_performance: 'Degraded performance',
  under_maintenance: 'Under maintenance',
  operational: 'All systems operational',
};

export const UPDATE_STATUS_LABELS = {
  draft: 'Draft',
  investigating: 'Investigating',
  identified: 'Identified',
  monitoring: 'Monitoring',
  resolved: 'Resolved',
};

export const IMPACT_LABELS = { none: 'No impact', minor: 'Minor', major: 'Major', critical: 'Critical' };

export function severity(status) {
  const i = SEVERITY.indexOf(status);
  if (i < 0) throw new Error(`Unknown component status: ${status}`);
  return i;
}

export function worstStatus(statuses) {
  let worst = 'operational';
  for (const s of statuses) if (severity(s) > severity(worst)) worst = s;
  return worst;
}

// R1: the worst current status of the (visible) components.
export function overallStatus(components) {
  return worstStatus(components.map((c) => c.status));
}

export function bannerText(status) {
  return BANNER_TEXT[status];
}

// Normalises StatusChange rows into [{status, at(ms)}] sorted by time.
export function toTimeline(rows) {
  return rows
    .map((r) => ({ status: r.status, at: typeof r.at === 'number' ? r.at : Date.parse(r.at) }))
    .sort((a, b) => a.at - b.at);
}

// Status in effect at instant t (operational before the first recorded change).
export function statusAt(timeline, t) {
  let s = 'operational';
  for (const c of timeline) {
    if (c.at <= t) s = c.status;
    else break;
  }
  return s;
}

// Milliseconds spent in each status within [from, to).
export function timeInStatuses(timeline, from, to) {
  const totals = {};
  if (to <= from) return totals;
  let current = statusAt(timeline, from);
  let cursor = from;
  for (const c of timeline) {
    if (c.at <= from) continue;
    if (c.at >= to) break;
    totals[current] = (totals[current] || 0) + (c.at - cursor);
    current = c.status;
    cursor = c.at;
  }
  totals[current] = (totals[current] || 0) + (to - cursor);
  return totals;
}

// Formats basis points of a percent (9996 -> "99.96").
export function formatBasisPoints(bp) {
  return `${Math.floor(bp / 100)}.${String(bp % 100).padStart(2, '0')}`;
}

// Section 6 / R3: uptime = 1 - (major + partial / 2) / window, rounded DOWN to two decimals.
// Downtime is only counted up to `now`; the denominator is the whole window (today counts as a full day).
export function computeUptime({ timeline, windowStart, windowEnd, now }) {
  const totalMs = windowEnd - windowStart;
  const countTo = Math.min(now, windowEnd);
  const t = timeInStatuses(timeline, windowStart, countTo);
  const majorMs = t.major_outage || 0;
  const partialMs = t.partial_outage || 0;
  // Integer maths: basis points = floor((2T - 2M - P) * 10000 / 2T)
  const T = BigInt(Math.round(totalMs));
  const num = 2n * T - 2n * BigInt(Math.round(majorMs)) - BigInt(Math.round(partialMs));
  const bp = T > 0n ? Number((num * 10000n) / (2n * T)) : 10000;
  return {
    totalMs,
    majorMs,
    partialMs,
    basisPoints: bp,
    percent: bp / 100,
    text: `${formatBasisPoints(bp)}%`,
  };
}

// Worst status reached during [from, to).
export function worstStatusBetween(timeline, from, to) {
  if (to <= from) return statusAt(timeline, from);
  const seen = [statusAt(timeline, from)];
  for (const c of timeline) {
    if (c.at > from && c.at < to) seen.push(c.status);
  }
  return worstStatus(seen);
}

export const UPTIME_DAYS = 90;

// The 90 calendar days shown in the bars (page time zone), today counted as a full day.
export function uptimeWindow(now, tz, days = UPTIME_DAYS) {
  const todayStart = startOfDay(now, tz);
  return { start: addDays(todayStart, -(days - 1), tz), end: addDays(todayStart, 1, tz) };
}

// Uptime and per-day bars for one component.
// incidents: [{number, title, startedAt, resolvedAt|null, componentIds:Set}] (published only).
export function componentHistory({ componentId, createdAt, timeline, incidents = [], now, tz, days = UPTIME_DAYS }) {
  const win = uptimeWindow(now, tz, days);
  const createdDay = startOfDay(createdAt, tz);
  const start = Math.max(win.start, createdDay);
  const uptime = computeUptime({ timeline, windowStart: start, windowEnd: win.end, now });
  const bars = [];
  for (let i = 0; i < days; i++) {
    const dayStart = addDays(win.start, i, tz);
    const dayEnd = addDays(win.start, i + 1, tz);
    const key = dateKey(dayStart, tz);
    if (dayEnd <= createdDay || dayStart > now) {
      bars.push({ date: key, dayStart, dayEnd, status: null, incidents: [] });
      continue;
    }
    const status = worstStatusBetween(timeline, dayStart, Math.min(dayEnd, now));
    const dayIncidents = incidents.filter(
      (inc) =>
        inc.componentIds.has(componentId) &&
        inc.startedAt < dayEnd &&
        (inc.resolvedAt ?? now) >= dayStart,
    );
    bars.push({ date: key, dayStart, dayEnd, status, incidents: dayIncidents });
  }
  return { uptime, bars, windowStart: start, windowEnd: win.end };
}
