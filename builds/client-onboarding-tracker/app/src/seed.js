// Seed data from section 15, with every date relative to the app's today
// (from the one clock, in the seed's team time zone, America/New_York).
// Seeding deletes all data first and writes no notifications and no client links.

import { randomUUID } from 'node:crypto';
import { dropAndRecreate, tx } from './db.js';
import { addDays, zonedTimeToUtc } from './dates.js';

export const SEED_TIME_ZONE = 'America/New_York';
export const SEED_COMPANY = 'Copperline';

export const SEED_PEOPLE = [
  { key: 'dana', name: 'Dana Ruiz', title: 'Head of Ops', admin: true },
  { key: 'ana', name: 'Ana Lima', title: 'Finance lead', admin: true },
  { key: 'maya', name: 'Maya Chen', title: 'Customer success lead', admin: false },
  { key: 'sam', name: 'Sam Okafor', title: 'Engineering lead', admin: false },
  { key: 'ben', name: 'Ben Cho', title: 'IT', admin: false },
  { key: 'jo', name: 'Jo Park', title: 'Account manager', admin: false },
  { key: 'lee', name: 'Lee Park', title: 'Engineer', admin: false },
];

export const SEED_STANDARD_TASKS = [
  { stage: 'kickoff', position: 1, title: 'Confirm success criteria', owner: 'dana', offset: 1, visible: true },
  { stage: 'kickoff', position: 2, title: 'Run kickoff workshop', owner: 'maya', offset: 2, visible: true },
  { stage: 'setup', position: 1, title: 'Import client data', owner: 'sam', offset: 5, visible: true },
  { stage: 'setup', position: 2, title: 'Verify access and permissions', owner: 'ben', offset: 6, visible: false },
  { stage: 'training', position: 1, title: 'Train client champions', owner: 'maya', offset: 9, visible: true },
  { stage: 'training', position: 2, title: 'Approve go-live checklist', owner: 'dana', offset: 10, visible: true },
];

// Stage owners along the way: Kickoff Dana, Setup Sam, Training Maya, Live Dana.
export const SEED_PROJECTS = [
  { client: 'Northwind', name: 'Customer portal', startAgo: 3, stage: 'kickoff', owner: 'dana' },
  { client: 'Bluebird', name: 'Analytics rollout', startAgo: 8, stage: 'setup', owner: 'sam' },
  { client: 'Harbor Studio', name: 'Team workspace', startAgo: 9, stage: 'training', owner: 'maya' },
  { client: 'Kestrel', name: 'Support launch', startAgo: 14, stage: 'live', owner: 'dana' },
];

// Each at 17:00 team time.
export const SEED_HANDOFFS = [
  { ago: 3, client: 'Harbor Studio', from: 'setup', to: 'training', fromOwner: 'sam', toOwner: 'maya', by: 'sam' },
  { ago: 4, client: 'Kestrel', from: 'training', to: 'live', fromOwner: 'maya', toOwner: 'dana', by: 'maya' },
  { ago: 6, client: 'Bluebird', from: 'kickoff', to: 'setup', fromOwner: 'dana', toOwner: 'sam', by: 'dana' },
  { ago: 7, client: 'Harbor Studio', from: 'kickoff', to: 'setup', fromOwner: 'dana', toOwner: 'sam', by: 'dana' },
  { ago: 8, client: 'Kestrel', from: 'setup', to: 'training', fromOwner: 'sam', toOwner: 'maya', by: 'sam' },
  { ago: 12, client: 'Kestrel', from: 'kickoff', to: 'setup', fromOwner: 'dana', toOwner: 'sam', by: 'dana' },
];

export const SEED_COMMENT = {
  client: 'Bluebird', by: 'sam', ago: 2, hour: 10, text: "Waiting on the client's data export.",
};

const STAGE_ORDER = ['kickoff', 'setup', 'training', 'live'];

/**
 * Delete all data and rebuild the seed relative to clock's today.
 * Returns a summary of what was written.
 */
export function loadSeed(db, clock) {
  const tz = SEED_TIME_ZONE;
  const today = clock.today(tz);
  const at = (daysAgo, hh, mm = 0) => zonedTimeToUtc(addDays(today, -daysAgo), hh, mm, tz).toISOString();
  const atDate = (date, hh) => zonedTimeToUtc(date, hh, 0, tz).toISOString();

  return tx(db, () => {
    dropAndRecreate(db);
    db.prepare('INSERT INTO settings (id, company_name, time_zone, last_digest_on) VALUES (1, ?, ?, NULL)').run(
      SEED_COMPANY, tz,
    );

    const person = {};
    const insPerson = db.prepare(
      'INSERT INTO person (id, name, title, email, is_admin, active) VALUES (?, ?, ?, ?, ?, 1)',
    );
    for (const p of SEED_PEOPLE) {
      const id = randomUUID();
      person[p.key] = { id, ...p };
      insPerson.run(id, p.name, p.title, `${p.key}@copperline.example`, p.admin ? 1 : 0);
    }

    // Templates exist before the oldest project (Kestrel, 14 days ago).
    const templateTime = at(21, 9);
    const insTemplate = db.prepare(
      'INSERT INTO template (id, name, description, active, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)',
    );
    const insTT = db.prepare(
      `INSERT INTO template_task (id, template_id, stage, position, title, description, default_owner_id, offset_days, visible_to_client)
       VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
    );
    const standardId = randomUUID();
    insTemplate.run(standardId, 'Implementation · standard', null, templateTime, templateTime);
    const standardTasks = SEED_STANDARD_TASKS.map((t) => {
      const id = randomUUID();
      insTT.run(id, standardId, t.stage, t.position, t.title, person[t.owner].id, t.offset, t.visible ? 1 : 0);
      return { id, ...t };
    });
    const draftId = randomUUID();
    insTemplate.run(draftId, 'Enterprise · draft', null, templateTime, templateTime);
    insTT.run(randomUUID(), draftId, 'kickoff', 1, 'Complete security questionnaire', person.ben.id, 3, 1);

    const insProject = db.prepare(
      `INSERT INTO project (id, client_name, name, template_id, template_name, owner_id, created_by_id, start_date,
        stage, status, stage_started_at, on_hold_since, hold_reason, cancelled_at, cancel_reason, live_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, NULL, NULL, NULL, NULL, ?, ?, ?)`,
    );
    const insTask = db.prepare(
      `INSERT INTO task (id, project_id, template_task_id, stage, position, title, description, visible_to_client,
        owner_id, due_date, status, skip_reason, closed_at, closed_by_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, NULL, ?, ?, ?, ?)`,
    );
    const insHandoff = db.prepare(
      `INSERT INTO handoff (id, project_id, from_stage, to_stage, from_owner_id, to_owner_id, note, by_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
    );
    const insEvent = db.prepare(
      'INSERT INTO event (id, project_id, task_id, actor_id, created_at, type, comment, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    );

    const counts = { projects: 0, tasks: 0, handoffs: 0, events: 0 };
    for (const sp of SEED_PROJECTS) {
      const projectId = randomUUID();
      const startDate = addDays(today, -sp.startAgo);
      const createdAt = atDate(startDate, 9);
      const handoffs = SEED_HANDOFFS.filter((h) => h.client === sp.client).sort((a, b) => b.ago - a.ago);
      const lastHandoff = handoffs[handoffs.length - 1];
      const stageStartedAt = lastHandoff ? at(lastHandoff.ago, 17) : createdAt;
      const liveAt = sp.stage === 'live' ? stageStartedAt : null;
      const stageIdx = STAGE_ORDER.indexOf(sp.stage);
      const events = [];

      const tasks = standardTasks.map((tt) => {
        const due = addDays(startDate, tt.offset);
        const done = STAGE_ORDER.indexOf(tt.stage) < stageIdx;
        const closedAt = done ? atDate(due, 16) : null;
        return {
          id: randomUUID(), tt, owner: person[tt.owner], due, done, closedAt,
        };
      });

      events.push({
        at: createdAt,
        actor: person.jo.id,
        type: 'project_created',
        task: null,
        comment: null,
        data: {
          template_id: standardId,
          template_name: 'Implementation · standard',
          start_date: startDate,
          owner_id: person.dana.id,
          task_count: tasks.length,
          replaced_owners: [],
        },
      });
      for (const t of tasks) {
        if (t.done) {
          events.push({ at: t.closedAt, actor: t.owner.id, type: 'task_completed', task: t.id, comment: null, data: null });
        }
      }
      for (const h of handoffs) {
        events.push({
          at: at(h.ago, 17),
          actor: person[h.by].id,
          type: 'handed_off',
          task: null,
          comment: null,
          data: {
            from_stage: h.from, to_stage: h.to, from_owner_id: person[h.fromOwner].id, to_owner_id: person[h.toOwner].id,
          },
        });
      }
      if (SEED_COMMENT.client === sp.client) {
        events.push({
          at: at(SEED_COMMENT.ago, SEED_COMMENT.hour),
          actor: person[SEED_COMMENT.by].id,
          type: 'commented',
          task: null,
          comment: SEED_COMMENT.text,
          data: null,
        });
      }
      events.sort((a, b) => a.at.localeCompare(b.at));
      const updatedAt = events[events.length - 1].at;

      insProject.run(
        projectId, sp.client, sp.name, standardId, 'Implementation · standard', person[sp.owner].id, person.jo.id,
        startDate, sp.stage, stageStartedAt, liveAt, createdAt, updatedAt,
      );
      counts.projects += 1;
      for (const t of tasks) {
        insTask.run(
          t.id, projectId, t.tt.id, t.tt.stage, t.tt.position, t.tt.title, t.tt.visible ? 1 : 0, t.owner.id, t.due,
          t.done ? 'done' : 'open', t.closedAt, t.done ? t.owner.id : null, createdAt, t.closedAt ?? createdAt,
        );
        counts.tasks += 1;
      }
      for (const h of handoffs) {
        insHandoff.run(
          randomUUID(), projectId, h.from, h.to, person[h.fromOwner].id, person[h.toOwner].id, person[h.by].id,
          at(h.ago, 17),
        );
        counts.handoffs += 1;
      }
      for (const e of events) {
        insEvent.run(randomUUID(), projectId, e.task, e.actor, e.at, e.type, e.comment, e.data ? JSON.stringify(e.data) : null);
        counts.events += 1;
      }
    }
    return { today, ...counts, people: SEED_PEOPLE.length, templates: 2 };
  });
}
