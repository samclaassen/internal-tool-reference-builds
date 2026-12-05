'use strict';
// Section 14 seed data, with every date relative to "today" (the app clock's
// date in the company time zone). With the clock on Thursday Oct 15, 2026 the
// data matches the spec's worked examples exactly.
const fs = require('node:fs');
const path = require('node:path');
const { localDateStr, addDays, localToUtc } = require('./clock');
const engine = require('./engine');
const { makePng } = require('./png');
const repo = require('./repo');

const TZ = 'America/New_York';
const DOMAIN = 'northline.example';

const PEOPLE = [
  { id: 'p_dana', name: 'Dana Ruiz', role: 'admin', site_ids: [] },
  { id: 'p_luis', name: 'Luis Ortega', role: 'manager', site_ids: ['s_riverside'] },
  { id: 'p_amy', name: 'Amy Chen', role: 'manager', site_ids: ['s_harbor', 's_hilltop'] },
  { id: 'p_sam', name: 'Sam Patel', role: 'inspector', site_ids: ['s_riverside', 's_harbor'] },
];
const emailOf = (p) => `${p.name.split(' ')[0].toLowerCase()}@${DOMAIN}`;

const SITES = [
  { id: 's_riverside', name: 'Riverside', address: '120 River Road', manager_id: 'p_luis' },
  { id: 's_harbor', name: 'Harbor', address: '8 Harbor Street', manager_id: 'p_amy' },
  { id: 's_hilltop', name: 'Hilltop', address: '455 Hilltop Avenue', manager_id: 'p_amy' },
];

const q = (id, text, kind, extra = {}) => ({
  id, text, kind, weight: 1, min: null, max: null, photo_required_on_fail: false, high_priority: false, ...extra,
});

function auditSections(version) {
  const fireExit = version >= 3
    ? q('sf-fire-exit', 'Fire exit clear', 'yes_no', { high_priority: true, photo_required_on_fail: true })
    : q('sf-fire-exit', 'Fire exit clear', 'yes_no');
  const sections = [
    {
      title: 'Front of store',
      questions: [
        q('fs-entrance', 'Entrance clean and unobstructed', 'yes_no'),
        q('fs-windows', 'Window displays up to date', 'yes_no'),
        q('fs-prices', 'Price labels correct', 'yes_no'),
        q('fs-shelves', 'Shelves fully stocked', 'yes_no'),
        q('fs-signage', 'Promotional signage current', 'yes_no'),
        q('fs-floors', 'Floors clean', 'yes_no'),
        q('fs-checkout', 'Checkout area tidy', 'yes_no'),
        q('fs-uniform', 'Staff in uniform', 'yes_no'),
      ],
    },
    {
      title: 'Stockroom',
      questions: [
        q('sr-rotation', 'Stock rotated (first in, first out)', 'yes_no'),
        q('sr-deliveries', 'Deliveries checked in', 'yes_no'),
        q('sr-floor', 'No stock stored on the floor', 'yes_no'),
        q('sr-damaged', 'Damaged goods labelled', 'yes_no'),
        q('sr-pallet', 'Pallet truck parked safely', 'yes_no'),
        q('sr-tidy', 'Stockroom tidy', 'rating'),
      ],
    },
    {
      title: 'Safety',
      questions: [
        fireExit,
        q('sf-extinguishers', 'Fire extinguishers in date', 'yes_no'),
        q('sf-first-aid', 'First aid kit stocked', 'yes_no'),
        q('sf-emergency-light', 'Emergency lighting working', 'yes_no'),
        q('sf-wet-floor', 'Wet floor signs available', 'yes_no'),
        q('sf-accident-book', 'Accident book up to date', 'yes_no'),
      ],
    },
  ];
  if (version >= 2) {
    sections.push({ title: 'Sign-off', questions: [q('so-signature', 'Inspector signature', 'signature', { weight: 0 })] });
  }
  return sections;
}

const DAILY_SECTIONS = [
  {
    title: 'Opening checks',
    questions: [
      q('dl-lights', 'Lights and signage on', 'yes_no'),
      q('dl-fridge', 'Fridge temperature', 'number', { min: 0, max: 5, high_priority: true }),
      q('dl-floor', 'Floor clear and dry', 'yes_no'),
      q('dl-cash', 'Cash float counted', 'yes_no'),
    ],
  },
];

function placeholderPhoto(kind) {
  if (kind === 'blocked') {
    // Brown "boxes" stacked against a green fire-exit door.
    return makePng(320, 240, (x, y) => {
      if (x > 200 && x < 300 && y > 20 && y < 230) return [30, 140, 70];
      if (y > 110 && x > 120 && x < 290 && ((Math.floor(x / 40) + Math.floor(y / 30)) % 2 === 0)) return [150, 100, 50];
      if (y > 110 && x > 120 && x < 290) return [180, 130, 70];
      return [225, 225, 220];
    });
  }
  // Clear fire-exit door.
  return makePng(320, 240, (x, y) => {
    if (x > 200 && x < 300 && y > 20 && y < 230) return [30, 140, 70];
    if (x > 215 && x < 285 && y > 35 && y < 60) return [240, 240, 240];
    return [225, 225, 220];
  });
}

function seed(db, clock, photoDir) {
  const today = localDateStr(clock.now(), TZ);
  const D = (k) => addDays(today, k);
  const at = (k, hm) => localToUtc(D(k), hm, TZ).toISOString();
  const auditDay = -9; // "Oct 6" when today is Oct 15
  const auditDom = Number(D(auditDay).slice(8, 10));

  db.tx(() => {
    db.run('INSERT INTO settings (id, company_name, time_zone, action_due_days_high, action_due_days_normal) VALUES (1, ?, ?, 1, 7)', 'Northline Retail', TZ);

    for (const p of PEOPLE) {
      db.run('INSERT INTO person (id, name, email, role, site_ids, active) VALUES (?, ?, ?, ?, ?, 1)', p.id, p.name, emailOf(p), p.role, JSON.stringify(p.site_ids));
    }
    for (const s of SITES) {
      db.run('INSERT INTO site (id, name, address, manager_id) VALUES (?, ?, ?, ?)', s.id, s.name, s.address, s.manager_id);
    }

    // Templates: "Monthly store audit" v3 is current; v1 and v2 are its history.
    for (const v of [1, 2, 3]) {
      db.run('INSERT INTO template (id, name, version, status, sections) VALUES (?, ?, ?, ?, ?)',
        't_audit', 'Monthly store audit', v, v === 3 ? 'published' : 'archived', JSON.stringify(auditSections(v)));
    }
    db.run('INSERT INTO template (id, name, version, status, sections) VALUES (?, ?, 1, ?, ?)',
      't_daily', 'Daily opening checklist', 'published', JSON.stringify(DAILY_SECTIONS));
    const audit = auditSections(3);

    // Schedules.
    const dailyAssignee = { s_riverside: 'p_sam', s_harbor: 'p_sam', s_hilltop: 'p_amy' };
    for (const s of SITES) {
      const name = s.id.slice(2);
      db.run('INSERT INTO schedule (id, template_id, site_id, every, weekday, day_of_month, due_time, assignee_id, active) VALUES (?, ?, ?, ?, NULL, NULL, ?, ?, 1)',
        `sch_daily_${name}`, 't_daily', s.id, 'daily', '09:00', dailyAssignee[s.id]);
      db.run('INSERT INTO schedule (id, template_id, site_id, every, weekday, day_of_month, due_time, assignee_id, active) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, 1)',
        `sch_audit_${name}`, 't_audit', s.id, 'monthly', auditDom, '17:00', s.manager_id);
    }

    let counter = 0;
    const photosToWrite = [];
    const insertInspection = (o) => {
      counter++;
      const number = `I-${String(counter).padStart(4, '0')}`;
      const id = `ins_${String(counter).padStart(4, '0')}`;
      const sections = o.template_id === 't_audit' ? audit : DAILY_SECTIONS;
      const answers = {};
      for (const [qid, a] of Object.entries(o.answers || {})) {
        const photos = (a.photos || []).map((ph) => {
          const meta = { id: ph.id, name: ph.name, type: 'image/png', size: ph.buf.length, at: o.completed_at, by: o.inspector_id };
          photosToWrite.push({ dir: id, id: ph.id, buf: ph.buf });
          return meta;
        });
        const qq = engine.findQuestion(sections, qid);
        const ans = { inspection_id: id, question_id: qid, value: a.value ?? null, not_applicable: Boolean(a.na), note: a.note || null, photos };
        ans.failed = !ans.not_applicable && engine.isFailedValue(qq, ans.value);
        answers[qid] = ans;
      }
      let score = null;
      if (o.status === 'completed') score = engine.scoreInspection(sections, answers, { signature: o.signature }).percent;
      db.run(`INSERT INTO inspection (id, number, template_id, template_version, site_id, inspector_id, schedule_id, due_at, started_at, completed_at, status, score_percent, signature)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, number, o.template_id, o.template_id === 't_audit' ? 3 : 1, o.site_id, o.inspector_id, o.schedule_id,
      o.due_at, o.started_at || null, o.completed_at || null, o.status, score, o.signature ? JSON.stringify(o.signature) : null);
      for (const a of Object.values(answers)) repo.upsertAnswer(db, a);
      return { id, number, answers, score };
    };

    const dailyOn = (k, s, si) => {
      const siteName = s.id.slice(2);
      const missed = k === -1 && s.id === 's_harbor';
      const base = {
        template_id: 't_daily', site_id: s.id, inspector_id: dailyAssignee[s.id], schedule_id: `sch_daily_${siteName}`,
        due_at: at(k, '09:00'),
      };
      if (k === 0) return insertInspection({ ...base, status: 'due' });
      if (missed) return insertInspection({ ...base, status: 'missed' });
      const fridge = 2 + ((k + 30 + si) % 3); // 2..4 °C, inside 0..5
      return insertInspection({
        ...base, status: 'completed', started_at: at(k, '08:35'), completed_at: at(k, '08:45'),
        answers: { 'dl-lights': { value: 'yes' }, 'dl-fridge': { value: String(fridge) }, 'dl-floor': { value: 'yes' }, 'dl-cash': { value: 'yes' } },
      });
    };

    const auditAnswers = (overrides) => {
      const a = {};
      for (const qq of engine.questionsOf(audit)) {
        if (qq.kind === 'yes_no') a[qq.id] = { value: 'yes' };
        else if (qq.kind === 'rating') a[qq.id] = { value: '5' };
        else if (qq.kind === 'signature') a[qq.id] = { value: 'signed' };
      }
      return { ...a, ...overrides };
    };
    const sig = (name, iso) => ({ name, image: null, signed_at: iso });

    const created = {};
    for (let k = -22; k <= 0; k++) {
      if (k === auditDay) {
        created.harbor = insertInspection({
          template_id: 't_audit', site_id: 's_harbor', inspector_id: 'p_amy', schedule_id: 'sch_audit_harbor',
          due_at: at(k, '17:00'), started_at: at(k, '10:00'), completed_at: at(k, '10:40'), status: 'completed',
          signature: sig('Amy Chen', at(k, '10:40')),
          answers: auditAnswers({ 'fs-shelves': { value: 'no', note: 'Two bays empty in aisle 3.' } }),
        });
        created.hilltop = insertInspection({
          template_id: 't_audit', site_id: 's_hilltop', inspector_id: 'p_amy', schedule_id: 'sch_audit_hilltop',
          due_at: at(k, '17:00'), started_at: at(k, '13:30'), completed_at: at(k, '14:10'), status: 'completed',
          signature: sig('Amy Chen', at(k, '14:10')),
          answers: auditAnswers({}),
        });
        created.riverside = insertInspection({
          template_id: 't_audit', site_id: 's_riverside', inspector_id: 'p_luis', schedule_id: 'sch_audit_riverside',
          due_at: at(k, '17:00'), started_at: at(k, '10:15'), completed_at: at(k, '11:00'), status: 'completed',
          signature: sig('Luis Ortega', at(k, '11:00')),
          answers: auditAnswers({
            'fs-windows': { na: true, note: 'Window displays being refitted this month.' },
            'sr-pallet': { na: true, note: 'No pallet truck at this store.' },
            'sr-tidy': { value: '2', note: 'Empty cartons and packaging piled by the door.' },
            'sf-fire-exit': { value: 'no', note: 'Delivery boxes stacked against the fire exit door.', photos: [{ id: 'ph_seed_fire_exit', name: 'fire-exit-blocked.png', buf: placeholderPhoto('blocked') }] },
          }),
        });
      }
      SITES.forEach((s, si) => dailyOn(k, s, si));
    }

    // Corrective actions from the October audits. Earlier action numbers
    // (A-0001 to A-0029) belong to history before the seeded window.
    const insertAction = (a) => db.run(
      `INSERT INTO action (id, number, inspection_id, question_id, site_id, title, priority, assignee_id, due_on, status, done_note, done_photos, done_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      a.id, a.number, a.inspection_id, a.question_id, a.site_id, a.title, a.priority, a.assignee_id, a.due_on, a.status,
      a.done_note || null, JSON.stringify(a.done_photos || []), a.done_at || null,
    );
    insertAction({
      id: 'act_0030', number: 'A-0030', inspection_id: created.harbor.id, question_id: 'fs-shelves', site_id: 's_harbor',
      title: 'Shelves fully stocked', priority: 'normal', assignee_id: 'p_amy', due_on: D(auditDay + 7), status: 'done',
      done_note: 'Aisle 3 restocked from the stockroom.', done_at: at(auditDay + 2, '15:20'),
    });
    const fixedPhoto = placeholderPhoto('clear');
    photosToWrite.push({ dir: created.riverside.id, id: 'ph_seed_fire_exit_fixed', buf: fixedPhoto });
    insertAction({
      id: 'act_0031', number: 'A-0031', inspection_id: created.riverside.id, question_id: 'sf-fire-exit', site_id: 's_riverside',
      title: 'Fire exit clear', priority: 'high', assignee_id: 'p_luis', due_on: D(auditDay + 1), status: 'done',
      done_note: 'Boxes moved to the stockroom; fire exit clear.',
      done_photos: [{ id: 'ph_seed_fire_exit_fixed', name: 'fire-exit-clear.png', type: 'image/png', size: fixedPhoto.length, at: at(auditDay + 1, '09:30'), by: 'p_luis' }],
      done_at: at(auditDay + 1, '09:30'),
    });
    insertAction({
      id: 'act_0032', number: 'A-0032', inspection_id: created.riverside.id, question_id: 'sr-tidy', site_id: 's_riverside',
      title: 'Stockroom tidy', priority: 'normal', assignee_id: 'p_luis', due_on: D(auditDay + 7), status: 'open',
    });

    repo.addEvent(db, clock, null, 'seed.loaded', { today, inspections: counter, actions: 3 });

    for (const p of photosToWrite) {
      const dir = path.join(photoDir, p.dir);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, p.id), p.buf, { mode: 0o600 });
    }
  });
  return { today };
}

module.exports = { seed, PEOPLE, SITES, auditSections, DAILY_SECTIONS, DOMAIN, TZ, emailOf };
