'use strict';
// Phase 4: site reports (section 9, screen 5) and CSV exports (section 12).
// Pure functions over rows that the server loads; the server filters by R6
// with the visibility callbacks it passes in.
const engine = require('./engine');
const { localDateStr, localTimeStr } = require('./clock');

const TREND_MONTHS = 6;
const num = (n) => Number(String(n || '').slice(2)) || 0;

// The current month and the (n - 1) before it, oldest first: ['2026-05', …, '2026-10'].
function monthsEnding(today, n = TREND_MONTHS) {
  let [y, m] = today.split('-').map(Number);
  const out = [];
  for (let i = 0; i < n; i++) {
    out.unshift(`${y}-${String(m).padStart(2, '0')}`);
    m -= 1;
    if (m === 0) { m = 12; y -= 1; }
  }
  return out;
}

// First and last day of the month that contains `today` (YYYY-MM-DD).
function monthRange(today) {
  const [y, m] = today.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${today.slice(0, 7)}-01`, to: `${today.slice(0, 7)}-${String(last).padStart(2, '0')}` };
}

const localDT = (iso, tz) => (iso ? `${localDateStr(new Date(iso), tz)} ${localTimeStr(new Date(iso), tz)}` : '');
const localD = (iso, tz) => (iso ? localDateStr(new Date(iso), tz) : '');

// The date an inspection belongs to in reports and exports (company time):
// its completion date when completed, otherwise its due date (so a missed
// checklist counts on the day it was due), otherwise the day it was started.
function inspectionDate(insp, tz) {
  if (insp.status === 'completed' && insp.completed_at) return localD(insp.completed_at, tz);
  if (insp.due_at) return localD(insp.due_at, tz);
  if (insp.started_at) return localD(insp.started_at, tz);
  return '';
}

// R7 for every completed inspection at once: for each (site, template), order
// the completed inspections by completion time (then number), and a failed
// question is a repeat when it also failed in the one before.
// Returns Map(inspection id -> { previous: inspection|null, ids: [question ids] }).
function repeatIndex(inspections, failedByInspection) {
  const groups = new Map();
  for (const i of inspections) {
    if (i.status !== 'completed' || !i.completed_at) continue;
    const k = `${i.site_id}|${i.template_id}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(i);
  }
  const out = new Map();
  for (const list of groups.values()) {
    list.sort((a, b) => (a.completed_at < b.completed_at ? -1 : a.completed_at > b.completed_at ? 1 : num(a.number) - num(b.number)));
    list.forEach((insp, idx) => {
      const previous = idx > 0 ? list[idx - 1] : null;
      const ids = previous ? engine.repeatFailureIds(failedByInspection.get(insp.id) || [], failedByInspection.get(previous.id) || []) : [];
      out.set(insp.id, { previous, ids, latest: idx === list.length - 1 });
    });
  }
  return out;
}

// Template display names: the published version's name, else the newest version's.
function templateNames(templateRows) {
  const best = new Map();
  for (const t of templateRows) {
    const cur = best.get(t.id);
    const rank = (x) => (x.status === 'published' ? 1e9 : 0) + x.version;
    if (!cur || rank(t) > rank(cur)) best.set(t.id, t);
  }
  return Object.fromEntries([...best].map(([id, t]) => [id, t.name]));
}

/**
 * Sites screen data (section 9, screen 5).
 * @param o.sites          sites to report on (already limited to the viewer's sites)
 * @param o.inspections    every inspection
 * @param o.failedByInspection Map(inspection id -> failed question ids)
 * @param o.actions        every action
 * @param o.templates      template version rows ({id, version, name, status, sections})
 * @param o.today          YYYY-MM-DD (company time)
 * @param o.tz             company time zone
 * @param o.canSeeInspection(insp) / o.canSeeAction(action): R6 for the viewer
 */
function sitesReport(o) {
  const { tz, today } = o;
  const months = monthsEnding(today, TREND_MONTHS);
  const firstMonth = months[0];
  const names = templateNames(o.templates);
  const tplVersions = new Map(o.templates.map((t) => [`${t.id}@${t.version}`, t]));
  const questionText = (insp, qid) => {
    const t = tplVersions.get(`${insp.template_id}@${insp.template_version}`);
    const q = t ? engine.findQuestion(t.sections, qid) : null;
    return q ? q.text : qid;
  };
  const repeats = repeatIndex(o.inspections, o.failedByInspection);
  const usedTemplates = new Set();

  const siteRows = o.sites.map((site) => {
    const atSite = o.inspections.filter((i) => i.site_id === site.id);
    const visible = atSite.filter((i) => o.canSeeInspection(i));
    const latest = {};
    const trend = {};
    const templateIds = new Set();
    for (const i of visible) {
      if (i.status === 'completed' && i.completed_at) {
        templateIds.add(i.template_id);
        const cur = latest[i.template_id];
        if (!cur || i.completed_at > cur.completed_at || (i.completed_at === cur.completed_at && num(i.number) > num(cur.number))) {
          latest[i.template_id] = { number: i.number, score: i.score_percent, completed_at: i.completed_at, date: localD(i.completed_at, tz) };
        }
      }
      if (i.status !== 'completed' && i.status !== 'missed') continue;
      const month = inspectionDate(i, tz).slice(0, 7);
      if (!month || month < firstMonth || month > months[months.length - 1]) continue;
      templateIds.add(i.template_id);
      const tt = (trend[i.template_id] ||= {});
      const cell = (tt[month] ||= { completed: 0, missed: 0, scores: [] });
      if (i.status === 'missed') cell.missed += 1;
      else {
        cell.completed += 1;
        if (i.score_percent !== null && i.score_percent !== undefined) cell.scores.push(i.score_percent);
      }
    }
    for (const tt of Object.values(trend)) {
      for (const cell of Object.values(tt)) {
        cell.score = cell.scores.length ? Math.round(cell.scores.reduce((a, b) => a + b, 0) / cell.scores.length) : null;
      }
    }
    // Change between the last two months that have a score.
    const change = {};
    for (const tid of templateIds) {
      const scored = months.map((m) => trend[tid] && trend[tid][m]).filter((c) => c && c.score !== null);
      change[tid] = scored.length >= 2 ? scored[scored.length - 1].score - scored[scored.length - 2].score : null;
    }

    // Repeat failures (R7) at this site whose inspection was completed in the window.
    const groups = new Map();
    let occurrences = 0;
    for (const i of visible) {
      const r = repeats.get(i.id);
      if (!r || !r.ids.length) continue;
      if (localD(i.completed_at, tz).slice(0, 7) < firstMonth) continue;
      for (const qid of r.ids) {
        occurrences += 1;
        const k = `${i.template_id}|${qid}`;
        if (!groups.has(k)) {
          groups.set(k, { template_id: i.template_id, template: names[i.template_id] || i.template_id, question_id: qid, question: questionText(i, qid), occurrences: [] });
        }
        groups.get(k).occurrences.push({ number: i.number, date: localD(i.completed_at, tz), completed_at: i.completed_at, previous: r.previous ? r.previous.number : null });
      }
    }
    // Is the question still failing in the latest completed inspection (of any inspector)?
    const latestAll = {};
    for (const i of atSite) {
      const r = repeats.get(i.id);
      if (r && r.latest) latestAll[i.template_id] = i;
    }
    const openHere = o.actions.filter((a) => a.site_id === site.id && a.status === 'open' && o.canSeeAction(a));
    const inspById = new Map(atSite.map((i) => [i.id, i]));
    const repeatList = [...groups.values()].map((g) => {
      g.occurrences.sort((a, b) => (a.completed_at < b.completed_at ? 1 : -1));
      const last = g.occurrences[0];
      const latestInsp = latestAll[g.template_id];
      const stillFailing = Boolean(latestInsp && (o.failedByInspection.get(latestInsp.id) || []).includes(g.question_id));
      const open = openHere.filter((a) => a.question_id === g.question_id && inspById.get(a.inspection_id) && inspById.get(a.inspection_id).template_id === g.template_id).map((a) => a.number);
      return {
        ...g, count: g.occurrences.length, last_number: last.number, last_date: last.date,
        still_failing: stillFailing, latest_number: latestInsp ? latestInsp.number : null, open_actions: open,
      };
    }).sort((a, b) => b.count - a.count || (a.last_date < b.last_date ? 1 : a.last_date > b.last_date ? -1 : 0) || a.question.localeCompare(b.question));

    for (const tid of templateIds) usedTemplates.add(tid);
    const tplList = [...templateIds].sort((a, b) => (names[a] || a).localeCompare(names[b] || b));
    return {
      site,
      template_ids: tplList,
      latest,
      trend,
      change,
      open_actions: openHere.length,
      overdue_actions: openHere.filter((a) => engine.isOverdue(a, today)).length,
      repeat_failures: repeatList,
      repeat_occurrences: occurrences,
    };
  });

  const templates = [...usedTemplates].sort((a, b) => (names[a] || a).localeCompare(names[b] || b)).map((id) => ({ id, name: names[id] || id }));
  return { today, months, templates, templateNames: names, sites: siteRows };
}

// ---------------------------------------------------------------- CSV (section 12)

// One CSV cell (RFC 4180). Text that a spreadsheet would run as a formula
// (starting with = + - @ or a tab/CR) is prefixed with an apostrophe.
function csvCell(v) {
  if (v === null || v === undefined) return '';
  let s = String(v);
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function toCsv(header, rows) {
  return `${[header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

const INSPECTION_COLUMNS = ['Number', 'Template', 'Version', 'Site', 'Inspector', 'Due', 'Completed', 'Score %', 'Failed count', 'Status'];
const ACTION_COLUMNS = ['Number', 'Site', 'Question', 'Priority', 'Assignee', 'Due', 'Status', 'Done at', 'Repeat', 'Overdue', 'Inspection'];

const inRange = (d, from, to) => Boolean(d) && (!from || d >= from) && (!to || d <= to);

/**
 * Inspections export rows. o: { inspections, failedByInspection, templates,
 * siteName(id), personName(id), tz, from, to, siteId, canSeeInspection }
 */
function inspectionExport(o) {
  const tplVersions = new Map(o.templates.map((t) => [`${t.id}@${t.version}`, t]));
  const names = templateNames(o.templates);
  const list = o.inspections
    .filter((i) => (!o.siteId || i.site_id === o.siteId) && o.canSeeInspection(i))
    .map((i) => ({ i, date: inspectionDate(i, o.tz) }))
    .filter((x) => inRange(x.date, o.from, o.to))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : num(a.i.number) - num(b.i.number)));
  const rows = list.map(({ i }) => {
    const t = tplVersions.get(`${i.template_id}@${i.template_version}`);
    const completed = i.status === 'completed';
    return [
      i.number, t ? t.name : (names[i.template_id] || i.template_id), i.template_version, o.siteName(i.site_id), o.personName(i.inspector_id),
      localDT(i.due_at, o.tz), completed ? localDT(i.completed_at, o.tz) : '',
      completed && i.score_percent !== null && i.score_percent !== undefined ? Number(i.score_percent) : '',
      completed ? (o.failedByInspection.get(i.id) || []).length : '',
      i.status,
    ];
  });
  return { header: INSPECTION_COLUMNS, rows, records: list.map((x) => x.i) };
}

// The date an action belongs to: the day it was raised, which is when its
// inspection was completed (section 6); its due date if it has no inspection.
function actionDate(a, inspById, tz) {
  const insp = a.inspection_id ? inspById.get(a.inspection_id) : null;
  if (insp && insp.completed_at) return localD(insp.completed_at, tz);
  return a.due_on || '';
}

/**
 * Actions export rows. o: { actions, inspections, failedByInspection, siteName,
 * personName, tz, today, from, to, siteId, canSeeAction }
 */
function actionExport(o) {
  const inspById = new Map(o.inspections.map((i) => [i.id, i]));
  const repeats = repeatIndex(o.inspections, o.failedByInspection);
  const list = o.actions
    .filter((a) => (!o.siteId || a.site_id === o.siteId) && o.canSeeAction(a))
    .map((a) => ({ a, date: actionDate(a, inspById, o.tz) }))
    .filter((x) => inRange(x.date, o.from, o.to))
    .sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : num(x.a.number) - num(y.a.number)));
  const rows = list.map(({ a }) => {
    const insp = a.inspection_id ? inspById.get(a.inspection_id) : null;
    const r = insp ? repeats.get(insp.id) : null;
    const repeat = Boolean(r && r.ids.includes(a.question_id));
    return [
      a.number, o.siteName(a.site_id), a.title, a.priority, o.personName(a.assignee_id), a.due_on, a.status,
      a.done_at ? localDT(a.done_at, o.tz) : '', repeat ? 'yes' : 'no', engine.isOverdue(a, o.today) ? 'yes' : 'no',
      insp ? insp.number : '',
    ];
  });
  return { header: ACTION_COLUMNS, rows, records: list.map((x) => x.a) };
}

module.exports = {
  TREND_MONTHS, monthsEnding, monthRange, inspectionDate, actionDate, repeatIndex, templateNames, sitesReport,
  csvCell, toCsv, inspectionExport, actionExport, INSPECTION_COLUMNS, ACTION_COLUMNS,
};
