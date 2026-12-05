'use strict';
// Billable values (R9), budget burn (R10) and the budget warnings, plus the
// numbers behind the Projects screen (section 9, screen 3).
const { getSettings, logEvent, projectLabel } = require('./admin');
const { queueEmail } = require('./outbox');

/**
 * R9: the rate that values an entry. An approved week uses the rate copied onto the
 * entry at approval; any other week uses the project's current rate. Non-billable
 * projects have no rate, so no value.
 */
const EFFECTIVE_RATE_SQL = `CASE WHEN w.status = 'approved' THEN e.rate_cents WHEN p.billable = 1 THEN p.rate_cents END`;

/** R9: minutes × rate_cents ÷ 60, rounded half up to the cent. Null when there is no rate. */
function entryValueCents(minutes, rateCents) {
  if (rateCents == null) return null;
  return Math.floor((minutes * rateCents + 30) / 60);
}

/** Every entry with its week status, effective rate and value. Optional filters. */
function valuedEntries(db, { projectId, weekId } = {}) {
  const where = [];
  const args = [];
  if (projectId) { where.push('e.project_id = ?'); args.push(projectId); }
  if (weekId) { where.push('e.week_id = ?'); args.push(weekId); }
  const rows = db.prepare(`SELECT e.*, w.status, w.week_start, w.person_id AS week_person_id, pe.name AS person_name,
      p.name AS name, p.name AS project_name, p.billable, p.rate_cents AS project_rate_cents, c.name AS client_name,
      ${EFFECTIVE_RATE_SQL} AS effective_rate
    FROM entry e JOIN week w ON w.id = e.week_id JOIN project p ON p.id = e.project_id
    LEFT JOIN client c ON c.id = p.client_id JOIN person pe ON pe.id = e.person_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY w.week_start, pe.name COLLATE NOCASE, e.date, e.rowid`).all(...args);
  for (const r of rows) r.value_cents = entryValueCents(r.minutes, r.effective_rate);
  return rows;
}

const emptyBucket = () => ({ minutes: 0, billable_minutes: 0, value_cents: 0 });
function addTo(bucket, row) {
  bucket.minutes += row.minutes;
  if (row.value_cents != null) { bucket.billable_minutes += row.minutes; bucket.value_cents += row.value_cents; }
}
/** Totals of valued entries by week status: { approved, submitted, draft, all }. */
function totalsByStatus(rows) {
  const t = { approved: emptyBucket(), submitted: emptyBucket(), draft: emptyBucket(), all: emptyBucket() };
  for (const r of rows) { addTo(t[r.status], r); addTo(t.all, r); }
  return t;
}

/** R10: burn as a whole percent rounded down; null with no budget. */
function burnPercent(usedMinutes, budgetMinutes) {
  if (!budgetMinutes) return null;
  return Math.floor((usedMinutes * 100) / budgetMinutes);
}

/** Hours without a unit for budget sentences: "96", "22.5", "7.75". */
function hoursNumber(minutes) {
  return String(Number((minutes / 60).toFixed(2)));
}

/** Projects with their client, owner and section 9 numbers. */
function projectSummaries(db, projectIds) {
  const projects = db.prepare(`SELECT p.*, c.name AS client_name, c.archived AS client_archived, o.name AS owner_name
    FROM project p LEFT JOIN client c ON c.id = p.client_id JOIN person o ON o.id = p.owner_id
    ORDER BY p.archived, c.name IS NULL, c.name COLLATE NOCASE, p.name COLLATE NOCASE`).all()
    .filter((p) => !projectIds || projectIds.includes(p.id));
  const byProject = new Map(projects.map((p) => [p.id, []]));
  for (const r of valuedEntries(db)) if (byProject.has(r.project_id)) byProject.get(r.project_id).push(r);
  return projects.map((p) => summarize(p, byProject.get(p.id)));
}

function summarize(project, rows) {
  const totals = totalsByStatus(rows);
  const used = totals.approved.minutes + totals.submitted.minutes;
  return {
    project,
    totals,
    used_minutes: used,
    draft_minutes: totals.draft.minutes,
    burn: burnPercent(used, project.budget_minutes),
    // Billable value of submitted and approved hours (drafts shown separately).
    value_cents: totals.approved.value_cents + totals.submitted.value_cents,
  };
}

/** One project's detail: summary plus hours by person and by week (and person). */
function projectDetail(db, project) {
  const rows = valuedEntries(db, { projectId: project.id });
  const summary = summarize(project, rows);
  const people = new Map();
  const weeks = new Map();
  for (const r of rows) {
    if (!people.has(r.person_id)) people.set(r.person_id, { person_id: r.person_id, name: r.person_name, rows: [] });
    people.get(r.person_id).rows.push(r);
    const key = `${r.week_start}|${r.person_id}`;
    if (!weeks.has(key)) {
      weeks.set(key, { week_id: r.week_id, week_start: r.week_start, person_id: r.person_id, name: r.person_name, status: r.status, rows: [] });
    }
    weeks.get(key).rows.push(r);
  }
  const byPerson = [...people.values()].map((x) => ({ ...x, totals: totalsByStatus(x.rows) }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const byWeek = [...weeks.values()].map((x) => ({
    ...x,
    totals: totalsByStatus(x.rows),
    rates: [...new Set(x.rows.map((r) => r.effective_rate).filter((v) => v != null))].sort((a, b) => a - b),
  })).sort((a, b) => (b.week_start.localeCompare(a.week_start)) || a.name.localeCompare(b.name));
  return { ...summary, byPerson, byWeek };
}

// ---------- R10 warnings ----------

function budgetSubject(project, threshold, used) {
  return `${project.name} has used ${threshold}% of its budget (${hoursNumber(used)} of ${hoursNumber(project.budget_minutes)} h)`;
}

/**
 * R10: when burn first reaches 80%, and again when it first reaches 100%, the project
 * owner gets one email each. A single large submission that crosses both sends both.
 * Call inside the transaction of the action that changed the hours. Returns the warnings sent.
 */
function checkBudgets(db, clock, projectIds) {
  const sent = [];
  const ids = [...new Set(projectIds)].filter(Boolean);
  for (const id of ids) {
    const project = db.prepare(`SELECT p.*, c.name AS client_name, o.email AS owner_email, o.name AS owner_name, o.id AS owner_person_id
      FROM project p LEFT JOIN client c ON c.id = p.client_id JOIN person o ON o.id = p.owner_id WHERE p.id = ?`).get(id);
    if (!project || !project.budget_minutes) continue;
    const used = db.prepare(`SELECT ifnull(sum(e.minutes), 0) AS m FROM entry e JOIN week w ON w.id = e.week_id
      WHERE e.project_id = ? AND w.status IN ('submitted', 'approved')`).get(id).m;
    for (const threshold of [80, 100]) {
      const column = threshold === 80 ? 'warned_80_at' : 'warned_100_at';
      if (project[column] || used * 100 < project.budget_minutes * threshold) continue;
      const now = clock.nowIso();
      db.prepare(`UPDATE project SET ${column} = ? WHERE id = ?`).run(now, id);
      project[column] = now;
      const burn = burnPercent(used, project.budget_minutes);
      logEvent(db, clock, { projectId: id, type: 'budget_warning',
        data: { threshold, used_minutes: used, budget_minutes: project.budget_minutes, burn } });
      const owner = { id: project.owner_person_id, email: project.owner_email, name: project.owner_name };
      queueEmail(db, clock, {
        kind: 'budget_warning',
        person: owner,
        subject: budgetSubject(project, threshold, used),
        body: [
          `Hi ${owner.name.split(/\s+/)[0]},`, '',
          `${projectLabel(project)} has used ${burn}% of its budget: ${(used / 60).toFixed(2)} h of ${hoursNumber(project.budget_minutes)} h on submitted and approved timesheets.`,
          threshold >= 100 ? 'It has reached its full budget.' : `You'll get one more warning if it reaches 100%.`,
          '', `${getSettings(db).company_name} Timesheets`,
        ].join('\n'),
      });
      sent.push({ project_id: id, threshold });
    }
  }
  return sent;
}

module.exports = {
  EFFECTIVE_RATE_SQL, entryValueCents, valuedEntries, totalsByStatus, burnPercent, hoursNumber,
  projectSummaries, projectDetail, checkBudgets, budgetSubject,
};
