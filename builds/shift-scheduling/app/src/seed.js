// Seed data from section 14. The spec's dates assume today is Thursday,
// October 15, 2026; they are shifted so the published week (spec: week of
// Oct 12) is the current week and the draft week (spec: Oct 19) is next week.

import { newToken, logEvent, setDevState, recreateDomainTables, tx } from './db.js';
import { addDays, diffDays, localToUtc, mondayOf, toLocal } from './time.js';
import { setOffsetMs } from './clock.js';

export const SPEC_CURRENT_MONDAY = '2026-10-12';
const TZ = 'America/New_York';

const POSITIONS = [
  ['pos_barista', 'Barista'],
  ['pos_kitchen', 'Kitchen'],
  ['pos_lead', 'Shift lead'],
];

// [key, name, positions, wage cents, max weekly minutes, is_manager]
const PEOPLE = [
  ['rosa', 'Rosa Diaz', ['pos_lead'], 2600, 2400, 1],
  ['ana', 'Ana Lima', ['pos_barista', 'pos_lead'], 1900, 2400, 0],
  ['ben', 'Ben Cho', ['pos_barista'], 1750, 2100, 0],
  ['jo', 'Jo Park', ['pos_barista'], 1700, 2400, 0],
  ['lee', 'Lee Grant', ['pos_barista'], 1700, 2400, 0],
  ['sam', 'Sam Okafor', ['pos_barista', 'pos_kitchen'], 1950, 2400, 0],
  ['kai', 'Kai Brooks', ['pos_kitchen'], 1850, 2400, 0],
  ['mia', 'Mia Torres', ['pos_kitchen'], 1850, 2400, 0],
];

// [id, name, position, start, end, weekdays]
const TEMPLATES = [
  ['tpl_opening', 'Opening', 'pos_barista', '06:00', '14:00', [1, 2, 3, 4, 5]],
  ['tpl_closing', 'Closing', 'pos_barista', '14:00', '22:00', [1, 2, 3, 4, 5]],
  ['tpl_weekend', 'Weekend barista', 'pos_barista', '08:00', '16:00', [6, 7]],
  ['tpl_kitchen', 'Kitchen', 'pos_kitchen', '07:00', '15:00', [1, 2, 3, 4, 5, 6, 7]],
  ['tpl_lead', 'Shift lead', 'pos_lead', '10:00', '18:00', [1, 2, 3, 4, 5]],
];

// Week of Oct 19 (draft). null = no shift that day, '' = open shift.
const DRAFT_PLAN = {
  tpl_opening: ['ben', 'ben', 'ben', 'ben', 'jo', null, null],
  tpl_closing: ['lee', 'lee', 'ana', 'ana', 'sam', null, null],
  tpl_weekend: [null, null, null, null, null, '', 'jo'],
  tpl_kitchen: ['mia', 'mia', 'kai', 'kai', 'mia', 'mia', 'sam'],
  tpl_lead: ['rosa', 'rosa', 'rosa', 'rosa', 'rosa', null, null],
};

// Week of Oct 12 (published): same, except Jo also works Saturday's weekend shift.
const PUBLISHED_PLAN = { ...DRAFT_PLAN, tpl_weekend: [null, null, null, null, null, 'jo', 'jo'] };

export function personId(key) {
  return `per_${key}`;
}

// Monday of the current week in team time, based on the real date.
export function seedAnchor(realNow = new Date()) {
  return mondayOf(toLocal(realNow, TZ).date);
}

// Maps a date written in the spec (e.g. "2026-10-19") to the seeded date.
export function specDateToSeed(specDate, currentMonday) {
  return addDays(currentMonday, diffDays(SPEC_CURRENT_MONDAY, specDate));
}

export function loadSeed(db, realNow = new Date()) {
  const currentMonday = seedAnchor(realNow);
  const nextMonday = addDays(currentMonday, 7);
  const map = (d) => specDateToSeed(d, currentMonday);

  tx(db, () => {
    recreateDomainTables(db);

    db.prepare('INSERT INTO settings (id, location_name, time_zone, min_rest_minutes) VALUES (1, ?, ?, 600)')
      .run('Harbor Café', TZ);

    const insPos = db.prepare('INSERT INTO position (id, name) VALUES (?, ?)');
    for (const [id, name] of POSITIONS) insPos.run(id, name);

    const insPerson = db.prepare(`INSERT INTO person
      (id, name, email, phone, is_manager, active, wage_cents, max_weekly_minutes, calendar_token)
      VALUES (?, ?, ?, NULL, ?, 1, ?, ?, ?)`);
    const insPP = db.prepare('INSERT INTO person_position (person_id, position_id) VALUES (?, ?)');
    for (const [key, name, positions, wage, maxMin, mgr] of PEOPLE) {
      insPerson.run(personId(key), name, `${key}@harborcafe.example`, mgr, wage, maxMin, newToken());
      for (const p of positions) insPP.run(personId(key), p);
    }

    // Jo Park: unavailable all day on Tuesdays, "classes".
    db.prepare('INSERT INTO availability (id, person_id, weekday, start_time, end_time, note) VALUES (?, ?, 2, ?, ?, ?)')
      .run('avl_seed_jo_tue', personId('jo'), '00:00', '24:00', 'classes');

    // Kai Brooks: approved time off Oct 24 to 25 (Saturday and Sunday of the draft week).
    db.prepare(`INSERT INTO time_off (id, person_id, start_date, end_date, status, reason, decided_by)
      VALUES (?, ?, ?, ?, 'approved', NULL, ?)`)
      .run('tof_seed_kai', personId('kai'), map('2026-10-24'), map('2026-10-25'), personId('rosa'));

    const insTpl = db.prepare('INSERT INTO template (id, name, position_id, start_time, end_time, weekdays) VALUES (?, ?, ?, ?, ?, ?)');
    for (const [id, name, pos, s, e, days] of TEMPLATES) insTpl.run(id, name, pos, s, e, JSON.stringify(days));

    const insWeek = db.prepare('INSERT INTO week (id, week_start, status, published_at, published_by) VALUES (?, ?, ?, ?, ?)');
    const publishedAt = localToUtc(addDays(currentMonday, -4), '09:00', TZ).toISOString();
    insWeek.run('wk_current', currentMonday, 'published', publishedAt, personId('rosa'));
    insWeek.run('wk_next', nextMonday, 'draft', null, null);

    const insShift = db.prepare(`INSERT INTO shift (id, week_id, position_id, starts_at, ends_at, person_id, note, override_note)
      VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)`);
    const tplById = Object.fromEntries(TEMPLATES.map((t) => [t[0], t]));
    const addWeek = (weekId, monday, plan, label) => {
      for (const [tplId, days] of Object.entries(plan)) {
        const [, , pos, s, e] = tplById[tplId];
        days.forEach((who, i) => {
          if (who === null) return;
          const date = addDays(monday, i);
          const start = localToUtc(date, s, TZ);
          let end = localToUtc(date, e, TZ);
          if (end <= start) end = localToUtc(addDays(date, 1), e, TZ);
          const id = `shf_${label}_${tplId.slice(4)}_${i + 1}`;
          insShift.run(id, weekId, pos, start.toISOString(), end.toISOString(), who ? personId(who) : null);
        });
      }
    };
    addWeek('wk_current', currentMonday, PUBLISHED_PLAN, 'cur');
    addWeek('wk_next', nextMonday, DRAFT_PLAN, 'next');

    // Jo has asked Lee to take her Saturday (spec: Oct 17) shift as a swap; waiting for Lee.
    db.prepare(`INSERT INTO shift_request (id, kind, shift_id, requested_by, target_person_id, reason, status, decided_by, decided_at)
      VALUES ('req_seed_swap', 'swap', 'shf_cur_weekend_6', ?, ?, NULL, 'pending_target', NULL, NULL)`)
      .run(personId('jo'), personId('lee'));

    // Development clock: 09:00 on the Thursday of the current week, team time.
    const clockTarget = localToUtc(addDays(currentMonday, 3), '09:00', TZ);
    const offset = clockTarget.getTime() - Date.now();
    setOffsetMs(offset);
    setDevState(db, 'clock_offset_ms', offset);
    setDevState(db, 'seed_current_monday', currentMonday);

    logEvent(db, { type: 'seed.loaded', data: { current_week: currentMonday, draft_week: nextMonday } });
  });

  return { currentMonday, nextMonday };
}
