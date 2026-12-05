'use strict';
// R5: the hourly job. It runs in one database transaction and only does what
// has not been done yet, so running it twice (or twice at once) changes
// nothing the second time and sends no second email:
//   1. Section 7: each active schedule creates its next inspection (status
//      due): daily ones at 00:00 that day, weekly and monthly ones at 00:00
//      three days before the due date. An occurrence is created once: the job
//      looks for an inspection of that schedule due on that company-time day.
//   2. Section 7: a scheduled inspection not completed by its due time plus 12
//      hours becomes missed and the site manager is emailed (once: only the
//      run that changes the status sends it).
//   3. R4: open actions get a "due today" reminder (to the assignee) on their
//      due date and an "overdue" reminder (to the site manager) once they are
//      past due. Each is sent once per action and due date, recorded as an
//      append-only event.
const repo = require('./repo');
const perms = require('./permissions');
const S = require('./schedules');
const { localDateStr } = require('./clock');
const { newId } = require('./util');
const { inspectionMissedEmail, actionDueTodayEmail, actionOverdueEmail } = require('./outbox');

const LAST_RUN_KEY = 'hourly_job_last_run';

function createJobs({ db, clock, outbox, tzOf, linkTo = (p) => p, log = () => {} }) {
  const sys = (type, data) => repo.addEvent(db, clock, null, type, { ...data, source: 'hourly_job' });

  function reminderSent(type, actionId, dueOn) {
    return Boolean(db.get(
      "SELECT 1 FROM event WHERE type = ? AND json_extract(data, '$.action_id') = ? AND json_extract(data, '$.due_on') = ? LIMIT 1",
      type, actionId, dueOn,
    ));
  }

  function runHourly({ trigger = 'timer', actorId = null } = {}) {
    const now = clock.now();
    const tz = tzOf();
    const today = localDateStr(now, tz);
    const result = {
      ran_at: now.toISOString(), today, time_zone: tz, trigger,
      created: [], missed: [], reminders: [], skipped: [], emails: [],
    };
    const queued = [];
    const queue = (msg, to, data) => {
      const id = outbox.queue(actorId, { ...msg, to_email: to, data: { ...data, source: 'hourly_job' } });
      if (id) { queued.push(id); result.emails.push({ id, kind: msg.kind, to, subject: msg.subject }); }
      return id;
    };

    db.tx(() => {
      const sites = repo.sites(db);
      const siteById = Object.fromEntries(sites.map((s) => [s.id, s]));
      const people = Object.fromEntries(repo.people(db).map((p) => [p.id, p]));
      const tplName = (id) => { const t = db.get('SELECT name FROM template WHERE id = ? ORDER BY version DESC LIMIT 1', id); return t ? t.name : id; };

      // 1. Create each schedule's next inspection.
      for (const sch of repo.schedules(db)) {
        if (!sch.active) continue;
        const occs = S.openOccurrences(sch, now, tz);
        if (!occs.length) continue;
        const site = siteById[sch.site_id];
        if (!site) { result.skipped.push({ schedule_id: sch.id, reason: 'The site was removed.' }); continue; }
        const tpl = repo.publishedVersion(db, sch.template_id);
        if (!tpl) { result.skipped.push({ schedule_id: sch.id, reason: 'The template has no published version.' }); continue; }
        const assignee = people[sch.assignee_id];
        const inspectorId = assignee && perms.canRunAtSite(assignee, sch.site_id, sites) ? assignee.id : null;
        for (const o of occs) {
          const exists = db.get('SELECT number FROM inspection WHERE schedule_id = ? AND due_at >= ? AND due_at < ? LIMIT 1', sch.id, o.day_start, o.day_end);
          if (exists) continue;
          const id = newId('ins');
          const number = repo.nextNumber(db, 'inspection', 'I');
          db.run(`INSERT INTO inspection (id, number, template_id, template_version, site_id, inspector_id, schedule_id, due_at, started_at, completed_at, status, score_percent, signature)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 'due', NULL, NULL)`,
          id, number, tpl.id, tpl.version, sch.site_id, inspectorId, sch.id, o.due_at);
          sys('inspection.scheduled', { inspection_id: id, number, schedule_id: sch.id, template_id: tpl.id, site_id: sch.site_id, inspector_id: inspectorId, due_at: o.due_at });
          result.created.push({ number, schedule_id: sch.id, template: tpl.name, site: site.name, site_id: site.id, due_at: o.due_at, inspector_id: inspectorId });
        }
      }

      // 2. Missed inspections.
      const candidates = db.all("SELECT * FROM inspection WHERE status IN ('due', 'in_progress') AND schedule_id IS NOT NULL AND due_at IS NOT NULL")
        .map(repo.inspectionRow).filter((i) => S.isPastMissedTime(i, now));
      for (const insp of candidates) {
        const upd = db.run("UPDATE inspection SET status = 'missed' WHERE id = ? AND status IN ('due', 'in_progress')", insp.id);
        if (Number(upd.changes) !== 1) continue;
        const site = siteById[insp.site_id];
        const manager = site ? people[site.manager_id] : null;
        const templateName = tplName(insp.template_id);
        sys('inspection.missed', { inspection_id: insp.id, number: insp.number, schedule_id: insp.schedule_id, due_at: insp.due_at, previous_status: insp.status, site_id: insp.site_id });
        let to = null;
        if (manager && manager.active) {
          const msg = inspectionMissedEmail({
            inspection: insp, templateName, siteName: site ? site.name : 'Removed site',
            assigneeName: people[insp.inspector_id] ? people[insp.inspector_id].name : null, tz, link: linkTo(`/inspections/${insp.number}`),
          });
          if (queue(msg, manager.email, { inspection_id: insp.id, inspection: insp.number })) to = manager.email;
        }
        result.missed.push({ number: insp.number, template: templateName, site: site ? site.name : 'Removed site', site_id: insp.site_id, due_at: insp.due_at, emailed_to: to });
      }

      // 3. Action reminders (R4).
      for (const a of db.all("SELECT * FROM action WHERE status = 'open'").map(repo.actionRow)) {
        const site = siteById[a.site_id];
        const siteName = site ? site.name : 'Removed site';
        if (a.due_on === today && !reminderSent('action.reminder_due_today', a.id, a.due_on)) {
          const assignee = people[a.assignee_id];
          let to = null;
          if (assignee && assignee.active && queue(actionDueTodayEmail({ action: a, siteName, link: linkTo(`/actions/${a.number}`) }), assignee.email, { action_id: a.id, action: a.number })) to = assignee.email;
          sys('action.reminder_due_today', { action_id: a.id, number: a.number, due_on: a.due_on, to_email: to });
          result.reminders.push({ kind: 'due_today', action: a.number, title: a.title, site: siteName, due_on: a.due_on, emailed_to: to });
        }
        if (a.due_on < today && !reminderSent('action.reminder_overdue', a.id, a.due_on)) {
          const manager = site ? people[site.manager_id] : null;
          let to = null;
          const assignee = people[a.assignee_id];
          if (manager && manager.active && queue(actionOverdueEmail({ action: a, siteName, assigneeName: assignee ? assignee.name : null, link: linkTo(`/actions/${a.number}`) }), manager.email, { action_id: a.id, action: a.number })) to = manager.email;
          sys('action.reminder_overdue', { action_id: a.id, number: a.number, due_on: a.due_on, to_email: to });
          result.reminders.push({ kind: 'overdue', action: a.number, title: a.title, site: siteName, due_on: a.due_on, emailed_to: to });
        }
      }

      sys('job.hourly_ran', {
        trigger, created: result.created.map((c) => c.number), missed: result.missed.map((m) => m.number),
        reminders: result.reminders.map((r) => `${r.kind}:${r.action}`), emails: result.emails.map((e) => e.id),
      });
      db.run(`INSERT INTO app_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, LAST_RUN_KEY, JSON.stringify(result));
    });
    // Emails are sent after the change is saved; a failed email never undoes it.
    try { outbox.deliver(queued); } catch (e) { log(`hourly job: delivery error ${e.message}`); }
    return result;
  }

  function lastRun() {
    const row = db.get('SELECT value FROM app_meta WHERE key = ?', LAST_RUN_KEY);
    try { return row ? JSON.parse(row.value) : null; } catch { return null; }
  }

  // The in-process timer: runs the job at the top of every (real) hour.
  let timer = null;
  function startTimer() {
    if (timer) return;
    const schedule = () => {
      const ms = 3600000 - (Date.now() % 3600000) + 1000;
      timer = setTimeout(() => {
        try { runHourly({ trigger: 'timer' }); } catch (e) { log(`hourly job failed: ${e.stack || e.message}`); }
        schedule();
      }, ms);
      if (timer.unref) timer.unref();
    };
    schedule();
  }
  function stopTimer() { if (timer) clearTimeout(timer); timer = null; }

  return { runHourly, lastRun, startTimer, stopTimer, timerRunning: () => Boolean(timer) };
}

module.exports = { createJobs, LAST_RUN_KEY };
