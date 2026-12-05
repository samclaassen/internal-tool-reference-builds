// Phase 4: Projects → Export CSV (section 10, screen 6). Pure: takes the rows the Projects
// screen already computed (projectService.projectsWithStats, after the same filters).

import { diffDays } from './dates.js';

export const CSV_COLUMNS = [
  'client', 'project', 'template', 'stage', 'status', 'owner', 'start_date', 'live_date',
  'tasks_total', 'tasks_done', 'tasks_skipped', 'tasks_open', 'overdue', 'progress_percent', 'days_in_stage', 'days_to_live',
];

/**
 * RFC 4180 quoting. Text that a spreadsheet would run as a formula (starting with = + - @,
 * tab or carriage return) gets a leading apostrophe, so a client name can't become a formula.
 */
export function csvCell(value, { text = false } = {}) {
  if (value === null || value === undefined) return '';
  let s = String(value);
  if (text && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** One CSV row (object keyed by CSV_COLUMNS) per project row. */
export function csvRecord({ project: p, owner, stats }) {
  const pr = stats.progress;
  return {
    client: p.client_name,
    project: p.name,
    template: p.template_name,
    stage: p.stage,
    status: p.status,
    owner: owner ? owner.name : '',
    start_date: p.start_date,
    live_date: stats.liveDate || '',
    tasks_total: pr.total,
    tasks_done: pr.done,
    tasks_skipped: pr.skipped,
    tasks_open: pr.open,
    overdue: stats.overdue.length,
    progress_percent: pr.percent,
    days_in_stage: stats.daysInStage,
    days_to_live: stats.liveDate ? diffDays(stats.liveDate, p.start_date) : '',
  };
}

const TEXT_COLUMNS = new Set(['client', 'project', 'template', 'owner']);

/** The whole file: UTF-8 BOM (so spreadsheet apps read "·" correctly), header row, CRLF line ends. */
export function projectsCsv(rows) {
  const lines = [CSV_COLUMNS.join(',')];
  for (const r of rows) {
    const rec = csvRecord(r);
    lines.push(CSV_COLUMNS.map((c) => csvCell(rec[c], { text: TEXT_COLUMNS.has(c) })).join(','));
  }
  return `﻿${lines.join('\r\n')}\r\n`;
}
