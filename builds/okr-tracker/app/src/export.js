'use strict';
// CSV export (section 12): one row per key result of a cycle. Progress, pace
// and confidence come from the same view model as the OKRs page (R3).

const E = require('./engine');
const T = require('./time');

const HEADERS = [
  'cycle', 'level', 'team', 'objective', 'key result', 'owner', 'metric', 'unit', 'direction',
  'start', 'target', 'current', 'progress %', 'pace', 'confidence', 'last check-in date', 'final progress %',
];

/** RFC 4180 field. Text that a spreadsheet would run as a formula is prefixed with '. */
function csvField(v, { text = false } = {}) {
  let s = v === null || v === undefined ? '' : String(v);
  if (text && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Plain value for a spreadsheet: 8.5, 40000, 4.5; milestones Done or Not done. */
function csvValue(x100, metric) {
  if (metric === 'milestone') return Number(x100) >= 100 ? 'Done' : 'Not done';
  return E.formatNumberX100(x100).replace(/,/g, '');
}

/**
 * Rows for a cycle from its view (company objectives first, then each team's,
 * key results in their order), exactly as the OKRs page lists them.
 */
function exportRows(view, { tz }) {
  const cycle = view.cycle;
  const closed = cycle.status === 'closed';
  const rows = [];
  const add = (o, teamName) => {
    for (const k of o.krs) {
      const kr = k.kr;
      rows.push({
        cycle: cycle.name,
        level: o.level,
        team: teamName || '',
        objective: o.title,
        keyResult: kr.title,
        owner: k.ownerName,
        metric: kr.metric,
        unit: kr.unit || '',
        direction: kr.direction,
        start: csvValue(kr.start_x100, kr.metric),
        target: csvValue(kr.target_x100, kr.metric),
        current: csvValue(kr.current_x100, kr.metric),
        progressPct: k.progressPct,
        pace: k.paceLabel,
        confidence: kr.confidence ? k.confidenceLabel : '',
        lastCheckIn: kr.last_check_in_at ? T.dateInTz(new Date(kr.last_check_in_at), tz) : '',
        finalProgressPct: closed && kr.final_progress_bp !== null && kr.final_progress_bp !== undefined
          ? E.toPercent(E.frac(kr.final_progress_bp, 10000)) : '',
      });
    }
  };
  for (const o of view.company) add(o, '');
  for (const t of view.teams) for (const o of t.objectives) add(o, t.name);
  return rows;
}

const TEXT_COLUMNS = new Set(['cycle', 'team', 'objective', 'keyResult', 'owner', 'unit']);
const ORDER = ['cycle', 'level', 'team', 'objective', 'keyResult', 'owner', 'metric', 'unit', 'direction',
  'start', 'target', 'current', 'progressPct', 'pace', 'confidence', 'lastCheckIn', 'finalProgressPct'];

/** CSV text with a header row and CRLF line endings. */
function toCsv(rows) {
  const lines = [HEADERS.map((h) => csvField(h)).join(',')];
  for (const r of rows) lines.push(ORDER.map((k) => csvField(r[k], { text: TEXT_COLUMNS.has(k) })).join(','));
  return lines.join('\r\n') + '\r\n';
}

/** Parse CSV text (used by tests and handy for round trips). */
function parseCsv(text) {
  const rows = [];
  let row = [], field = '', i = 0, quoted = false;
  if (text.charCodeAt(0) === 0xfeff) i = 1;
  for (; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\r' && text[i + 1] === '\n') { /* handled by \n */ }
    else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

/** 'okrs-q4-2026.csv' */
function exportFilename(cycle) {
  const slug = String(cycle.name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'cycle';
  return `okrs-${slug}.csv`;
}

module.exports = { HEADERS, csvField, csvValue, exportRows, toCsv, parseCsv, exportFilename };
