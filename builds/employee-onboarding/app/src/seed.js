import { tx, recreateDataTables, newId } from './db.js';
import { addDays, dueDate, firstMondayAfter, mondayOfWeek, zonedToUtc, isoUtc } from './dates.js';
import { resolveOwner, statusForStart } from './rules.js';

export const SEED_TIME_ZONE = 'America/New_York';
export const SEED_DOMAIN = 'fernway.com';

// Section 14. Seed IDs are fixed so a development session survives a reset.
const PEOPLE = [
  { id: 'per_dana', name: 'Dana Ruiz', title: 'People Operations Lead', people: true },
  { id: 'per_ben', name: 'Ben Cho', title: 'IT Manager' },
  { id: 'per_sam', name: 'Sam Okafor', title: 'Sales Manager' },
  { id: 'per_maya', name: 'Maya Chen', title: 'Design Lead' },
  { id: 'per_ana', name: 'Ana Lima', title: 'Account Executive', manager: 'per_sam' },
  { id: 'per_jo', name: 'Jo Park', title: 'Designer', manager: 'per_maya' },
  { id: 'per_priya', name: 'Priya Nair', title: 'Account Executive', manager: 'per_sam', start: 'priya' },
  { id: 'per_leo', name: 'Leo Grant', title: 'Product Designer', manager: 'per_maya', start: 'leo' },
  { id: 'per_kai', name: 'Kai Brooks', title: 'Support Specialist', manager: 'per_dana', start: 'kai' },
];

const TEMPLATES = [
  {
    id: 'tpl_standard', name: 'Standard', kind: 'base', tasks: [
      ['Send welcome email and first-week schedule', 'manager', -10],
      ['Order laptop', 'it', -7],
      ['Create Google Workspace and Slack accounts', 'it', -5],
      ['Add to payroll and benefits', 'people', -5],
      ['Pick a buddy and introduce them', 'manager', -3],
      ['Prepare desk or ship equipment', 'it', -1],
      ['Welcome meeting and tour', 'manager', 0],
      ['Sign in and read the handbook', 'new_hire', 0],
      ['Coffee with your buddy', 'buddy', 0],
      ['Set 30-60-90 day goals', 'manager', 4],
      ['Complete security training', 'new_hire', 4],
      ['30-day check-in', 'manager', 30, true],
      ['60-day check-in', 'manager', 60, true],
      ['90-day review', 'manager', 90, true],
    ],
  },
  {
    id: 'tpl_sales', name: 'Sales', kind: 'add_on', tasks: [
      ['Shadow three sales calls', 'buddy', 2],
      ['CRM training', 'new_hire', 10],
    ],
  },
  {
    id: 'tpl_design', name: 'Design', kind: 'add_on', tasks: [
      ['Design system walkthrough', 'buddy', 2],
    ],
  },
];

export function emailFor(name) {
  return `${name.toLowerCase().replace(/[^a-z ]/g, '').trim().replace(/\s+/g, '.')}@${SEED_DOMAIN}`;
}

/** Start dates relative to the seed day (section 14). */
export function seedStartDates(seedDay) {
  const firstMonday = firstMondayAfter(seedDay);
  return {
    priya: addDays(firstMonday, 7), // the second Monday after the seed day
    leo: addDays(mondayOfWeek(seedDay), -7), // the Monday of the previous week
    kai: addDays(firstMonday, 14), // the third Monday after the seed day
  };
}

/**
 * Replace all business data with the seed. seedDay is the calendar date the seed is
 * loaded (team time zone). Returns the start dates used.
 */
export function loadSeed(db, seedDay) {
  const tz = SEED_TIME_ZONE;
  const starts = seedStartDates(seedDay);
  const at = (date, time) => isoUtc(zonedToUtc(date, time, tz));

  tx(db, () => {
    recreateDataTables(db);

    const insPerson = db.prepare(`INSERT INTO person (id, name, email, title, manager_id, is_people_team, active, start_date)
      VALUES (?, ?, ?, ?, ?, ?, 1, ?)`);
    // Insert managers before their reports.
    for (const p of PEOPLE) {
      insPerson.run(p.id, p.name, emailFor(p.name), p.title, p.manager ?? null, p.people ? 1 : 0, p.start ? starts[p.start] : null);
    }

    db.prepare(`INSERT INTO settings (id, company_name, time_zone, it_owner_id, people_owner_id, digest_hour)
      VALUES (1, 'Fernway', ?, 'per_ben', 'per_dana', 8)`).run(tz);
    const settings = { it_owner_id: 'per_ben', people_owner_id: 'per_dana' };

    const insTemplate = db.prepare('INSERT INTO template (id, name, kind, active) VALUES (?, ?, ?, 1)');
    const insTT = db.prepare(`INSERT INTO template_task (id, template_id, title, description, owner_role, offset_days, is_check_in, position)
      VALUES (?, ?, ?, NULL, ?, ?, ?, ?)`);
    for (const t of TEMPLATES) {
      insTemplate.run(t.id, t.name, t.kind);
      t.tasks.forEach(([title, role, offset, checkIn], i) => {
        insTT.run(`${t.id.replace('tpl_', 'tt_')}_${String(i + 1).padStart(2, '0')}`, t.id, title, role, offset, checkIn ? 1 : 0, i + 1);
      });
    }

    const insOnb = db.prepare(`INSERT INTO onboarding (id, new_hire_id, manager_id, buddy_id, start_date, title, template_names, status, cancel_reason, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 'per_dana', ?)`);
    const insTask = db.prepare(`INSERT INTO task (id, onboarding_id, title, description, owner_role, owner_id, offset_days, due_date, is_check_in, status, done_at, done_by, skip_reason, check_in_note)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)`);
    const insEvent = db.prepare('INSERT INTO event (id, onboarding_id, actor_id, type, data, created_at) VALUES (?, ?, ?, ?, ?, ?)');

    const onboardings = [
      {
        id: 'onb_priya', hire: 'per_priya', buddy: 'per_ana', templates: ['tpl_standard', 'tpl_sales'],
        createdAt: at(addDays(seedDay, -7), '10:00'),
        isDone: (task) => task.title === 'Send welcome email and first-week schedule',
        doneAt: () => at(addDays(seedDay, -1), '16:00'),
      },
      {
        id: 'onb_leo', hire: 'per_leo', buddy: 'per_jo', templates: ['tpl_standard', 'tpl_design'],
        createdAt: at(addDays(starts.leo, -21), '10:00'),
        isDone: (task) => task.due_date < seedDay && !['Complete security training', 'Set 30-60-90 day goals'].includes(task.title),
        doneAt: (task) => at(task.due_date, '16:00'),
      },
      {
        id: 'onb_kai', hire: 'per_kai', buddy: 'per_jo', templates: ['tpl_standard'],
        createdAt: at(addDays(seedDay, -1), '11:00'),
        isDone: () => false,
      },
    ];

    for (const o of onboardings) {
      const hire = PEOPLE.find((p) => p.id === o.hire);
      const start = starts[hire.start];
      const tpls = o.templates.map((id) => TEMPLATES.find((t) => t.id === id));
      const ctx = { newHireId: hire.id, managerId: hire.manager, buddyId: o.buddy };
      insOnb.run(o.id, hire.id, hire.manager, o.buddy, start, hire.title, JSON.stringify(tpls.map((t) => t.name)),
        statusForStart(start, seedDay), o.createdAt);
      insEvent.run(newId('evt'), o.id, 'per_dana', 'created',
        JSON.stringify({ start_date: start, template_names: tpls.map((t) => t.name), buddy_id: o.buddy }), o.createdAt);

      let n = 0;
      const doneEvents = [];
      for (const t of tpls) {
        for (const [title, role, offset, checkIn] of t.tasks) {
          n += 1;
          const task = {
            id: `${o.id.replace('onb_', 'tsk_')}_${String(n).padStart(2, '0')}`,
            title, role, offset, due_date: dueDate(start, offset),
            owner: resolveOwner(role, ctx, settings),
          };
          const done = o.isDone(task);
          const doneAt = done ? o.doneAt(task) : null;
          insTask.run(task.id, o.id, title, null, role, task.owner, offset, task.due_date, checkIn ? 1 : 0,
            done ? 'done' : 'open', doneAt, done ? task.owner : null);
          if (done) doneEvents.push([task, doneAt]);
        }
      }
      doneEvents.sort((a, b) => a[1].localeCompare(b[1]));
      for (const [task, doneAt] of doneEvents) {
        insEvent.run(newId('evt'), o.id, task.owner, 'task_done', JSON.stringify({ task_id: task.id, title: task.title }), doneAt);
      }
    }
    // Sessions of people who no longer exist are dropped (seed IDs are stable, so most survive).
    db.exec('DELETE FROM session WHERE person_id NOT IN (SELECT id FROM person)');
  });

  return starts;
}
