'use strict';
// Section 14 seed data. Dates are relative to today: the spec's examples assume today is
// Thursday Oct 15, 2026, so "Monday Oct 12" is today - 3, "Sep 1" is today - 44, and so on.
const clock = require('./clock');
const { addDays, noonUtc, localDate } = require('./dates');
const { dropAll, tx } = require('./db');

const SEED_TZ = 'America/New_York';

const STEPS = {
  s_espresso: [
    ['The machine', `Each café runs a two-group espresso machine. Before service, check that:

- the boiler pressure gauge sits between **1 and 1.5 bar**
- the brew pressure reads **9 bar** while a shot is running
- both group heads have a clean basket and gasket

If anything looks wrong, tell the shift lead before you pull a shot.`],
    ['Dialling in the grinder', `Coffee changes through the day, so we dial in the grinder every morning and whenever shots drift.

1. Pull a test shot with **18 g** in.
2. Aim for **36 g** out in **25–30 seconds**.
3. Too fast? Grind finer. Too slow? Grind coarser.
4. Move the grinder collar one small step at a time and purge 2 g after each change.`],
    ['Dosing and tamping', `Dose **18 g** into the double basket, level the bed with a light tap, then tamp once, firmly and flat.

- Keep your wrist straight and elbow above the tamper.
- Wipe loose grounds off the rim so the portafilter seals.`],
    ['Pulling a shot', `Flush the group for 2 seconds, lock in, and start the shot straight away.

Watch the stream: it should start dark, turn honey-coloured and thin out near the end. Stop at **36 g**. Serve within 30 seconds.`],
    ['Steaming milk', `Purge the steam wand **before and after** every jug.

1. Fill the jug to just below the spout.
2. Stretch for 2–3 seconds with the tip just under the surface.
3. Sink the tip and roll the milk until the jug is too hot to hold (about **60–65 °C**).
4. Tap, swirl and pour.`],
    ['Cleaning down', `At closing:

- backflush each group with detergent, then with water
- soak portafilters and baskets
- wipe and purge the steam wands
- empty and rinse the drip trays`],
  ],
  s_opening: [
    ['Unlock and disarm', 'Unlock the front door, disarm the alarm within 30 seconds and switch on the lights at the back panel.'],
    ['Power up the machines', 'Turn on the espresso machine, grinders and batch brewer. The espresso machine needs **20 minutes** to reach pressure.'],
    ['Stock the bar', 'Fill milk fridges, cups, lids, sleeves and napkins. Check pastry delivery against the order sheet.'],
    ['Open the till', 'Count the float with the shift lead and record it on the till sheet before the first sale.'],
  ],
  s_food: [
    ['Handwashing', 'Wash your hands for **20 seconds** with soap and warm water when you start a shift, after breaks, after handling waste and after touching raw food.'],
    ['Allergens', 'Every product has an allergen card. Never guess: if a customer asks, show them the card. Use separate jugs for oat, soy and dairy milk.'],
    ['Temperatures and storage', 'Fridges must read **5 °C or below**. Record fridge temperatures at opening and at 2 pm. Label everything you open with the date.'],
  ],
  s_cash: [
    ['Counting the till', 'Count the float at opening and the takings at close with a second person present. Record both counts on the till sheet and sign it.'],
    ['Refunds and discrepancies', 'Only shift leads issue refunds. Any difference over **$5** between the till and the sales report must be reported to the owner the same day.'],
  ],
  s_roast: [
    ['Before you start', 'Wear closed shoes and the heat-resistant gloves. Check the roaster exhaust is clear and the extraction fan is running.'],
    ['Fire safety', 'Never leave a roast unattended. If you see smoke from the drum, cut the gas, keep the drum turning and use the CO2 extinguisher by the door.'],
    ['Cleaning the grinder and roaster', 'Empty the chaff collector after every batch. Brush out the production grinder burrs weekly and vacuum the roaster cooling tray.'],
  ],
};

// Earlier policy texts (section 7: every signature shows the exact text of the version signed).
// The current versions (Food safety v2, Cash handling v3) are the STEPS above.
const OLDER_POLICY_TEXT = {
  's_food@1': [
    ['Handwashing', STEPS.s_food[0][1]],
    ['Allergens', 'Every product has an allergen card. If a customer asks about allergens, check the card or ask the shift lead.'],
    ['Temperatures and storage', 'Fridges must read **8 °C or below**. Label everything you open with the date.'],
  ],
  's_cash@1': [
    ['Counting the till', 'Count the float at opening and the takings at close. Record both counts on the till sheet and sign it.'],
    ['Refunds and discrepancies', "Refunds over **$20** need a shift lead's approval. Report any difference between the till and the sales report to the owner."],
  ],
  's_cash@2': [
    ['Counting the till', STEPS.s_cash[0][1]],
    ['Refunds and discrepancies', "Refunds over **$20** need a shift lead's approval. Report any difference between the till and the sales report to the owner."],
  ],
};

const QUESTIONS = [
  ['How much coffee goes into a double basket?', ['7 g', '18 g', '25 g'], 1],
  ['How long should a double shot take?', ['10 to 15 seconds', '25 to 30 seconds', '45 to 50 seconds'], 1],
  ['A shot runs too fast. What do you change?', ['Grind finer', 'Grind coarser', 'Tamp more lightly'], 0],
  ['What temperature should steamed milk reach?', ['About 40 °C', 'About 60 to 65 °C', 'About 85 °C'], 1],
  ['When do you purge the steam wand?', ['Before and after every jug', 'Only at closing', 'Never'], 0],
];

function seed(ctx) {
  const db = ctx.db;
  clock.setOffsetMs(ctx, 0);
  const today = localDate(clock.now(ctx), SEED_TZ);
  const d = (n) => addDays(today, n);
  // A timestamp on day n, plus `min` minutes, so records keep a natural order.
  const ts = (n, min = 0) => new Date(Date.parse(noonUtc(d(n))) + min * 60000).toISOString();

  tx(db, () => {
    db.prepare(`INSERT INTO settings (id, company_name, time_zone, due_soon_days, verification_default_days)
      VALUES (1, 'Harbor Coffee Roasters', ?, 2, 180)`).run(SEED_TZ);

    const people = [
      ['p_ana', 'Ana Ruiz', 1, null, d(-1500)],
      ['p_ben', 'Ben Ortiz', 0, 'p_ana', d(-900)],
      ['p_cara', 'Cara Lin', 0, 'p_ben', d(-400)],
      ['p_dev', 'Dev Shah', 0, 'p_ben', d(-150)],
      ['p_eli', 'Eli Moss', 0, 'p_ben', d(-3)], // started Monday (Oct 12 when today is Oct 15)
      ['p_fay', 'Fay Kim', 0, 'p_ana', d(-600)],
    ];
    const insPerson = db.prepare(`INSERT INTO person (id, name, email, is_admin, manager_id, start_date, active)
      VALUES (?, ?, ?, ?, ?, ?, 1)`);
    // Insert without managers first, then set managers (foreign keys).
    for (const [id, name, admin, , start] of people) {
      insPerson.run(id, name, `${name.split(' ')[0].toLowerCase()}@harborcoffee.example`, admin, null, start);
    }
    for (const [id, , , mgr] of people) {
      if (mgr) db.prepare('UPDATE person SET manager_id = ? WHERE id = ?').run(mgr, id);
    }

    const roles = [['r_barista', 'Barista'], ['r_shift_lead', 'Shift lead'], ['r_roaster', 'Roaster']];
    for (const [id, name] of roles) db.prepare('INSERT INTO role (id, name) VALUES (?, ?)').run(id, name);
    const pr = [['p_cara', 'r_barista'], ['p_dev', 'r_barista'], ['p_eli', 'r_barista'], ['p_ben', 'r_shift_lead'], ['p_fay', 'r_roaster']];
    for (const [p, r] of pr) db.prepare('INSERT INTO person_role (person_id, role_id) VALUES (?, ?)').run(p, r);

    const subjects = [
      // id, title, kind, owner, assign_to_all, due_days, verified_at, verified_by, version, pass_mark
      ['s_espresso', 'Espresso basics', 'process', 'p_ana', 0, 14, ts(-7), 'p_ana', null, 80],
      ['s_opening', 'Opening checklist', 'process', 'p_ben', 0, 7, ts(-188), 'p_ben', null, null],
      ['s_food', 'Food safety policy', 'policy', 'p_ana', 1, 14, ts(-45), 'p_ana', 2, null],
      ['s_cash', 'Cash handling policy', 'policy', 'p_ana', 0, 7, ts(-1), 'p_ana', 3, null],
      ['s_roast', 'Roasting safety', 'process', 'p_fay', 0, 14, ts(-20), 'p_fay', null, null],
    ];
    for (const [id, title, kind, owner, all, due, vat, vby, version, pass] of subjects) {
      db.prepare(`INSERT INTO subject (id, title, kind, owner_id, status, assign_to_all, open_to_everyone, due_days,
        verify_every_days, verified_at, verified_by, version, pass_mark)
        VALUES (?, ?, ?, ?, 'published', ?, 0, ?, 180, ?, ?, ?, ?)`).run(id, title, kind, owner, all, due, vat, vby, version, pass);
      STEPS[id].forEach(([stitle, body], i) => {
        db.prepare('INSERT INTO step (id, subject_id, position, title, body) VALUES (?, ?, ?, ?, ?)')
          .run(`${id}_step${i + 1}`, id, i + 1, stitle, body);
      });
    }
    QUESTIONS.forEach(([text, options, correct], i) => {
      db.prepare('INSERT INTO question (id, subject_id, position, text, options, correct_option) VALUES (?, ?, ?, ?, ?, ?)')
        .run(`q_espresso_${i + 1}`, 's_espresso', i + 1, text, JSON.stringify(options), correct);
    });

    const pvs = [
      ['s_food', 1, ts(-400), 'First version.', 1],
      ['s_food', 2, ts(-60), 'New allergen rules and fridge temperature checks.', 1],
      ['s_cash', 1, ts(-500), 'First version.', 1],
      ['s_cash', 2, ts(-200), 'Second person present for every count.', 1],
      ['s_cash', 3, ts(-1), 'Refunds now limited to shift leads; discrepancies over $5 reported the same day.', 1],
    ];
    const titles = Object.fromEntries(subjects.map((x) => [x[0], x[1]]));
    for (const [sid, version, at, note, resign] of pvs) {
      db.prepare('INSERT INTO policy_version (subject_id, version, published_at, change_note, requires_resign) VALUES (?, ?, ?, ?, ?)')
        .run(sid, version, at, note, resign);
      const text = OLDER_POLICY_TEXT[`${sid}@${version}`] || STEPS[sid];
      const steps = text.map(([title, body], i) => ({ id: `${sid}_step${i + 1}`, position: i + 1, title, body }));
      db.prepare('INSERT INTO event (id, at, actor, type, data) VALUES (?, ?, ?, ?, ?)').run(
        `ev_seed_${sid}_v${version}`, at, null, 'policy.version_published',
        JSON.stringify({ subject_id: sid, version, title: titles[sid], change_note: note, requires_resign: resign, steps }),
      );
    }

    const ras = [['s_espresso', 'r_barista'], ['s_opening', 'r_barista'], ['s_opening', 'r_shift_lead'], ['s_cash', 'r_shift_lead'], ['s_roast', 'r_roaster']];
    for (const [s, r] of ras) db.prepare('INSERT INTO role_assignment (subject_id, role_id) VALUES (?, ?)').run(s, r);

    // Person assignments: [subject, person, assigned day offset, due day offset]
    const pas = [
      ['s_espresso', 'p_cara', -7, 7], ['s_espresso', 'p_dev', -7, 7], ['s_espresso', 'p_eli', -3, 11],
      ['s_opening', 'p_cara', -120, -113], ['s_opening', 'p_dev', -120, -113], ['s_opening', 'p_ben', -120, -113],
      ['s_opening', 'p_eli', -3, 4],
      ['s_food', 'p_ana', -44, -30], ['s_food', 'p_ben', -44, -30], ['s_food', 'p_cara', -44, -30],
      ['s_food', 'p_dev', -44, -30], ['s_food', 'p_fay', -44, -30], ['s_food', 'p_eli', -3, 11],
      // Version 3 (requires re-signing) was published yesterday: due again within 7 days of publishing.
      ['s_cash', 'p_ben', -200, 6],
      ['s_roast', 'p_fay', -300, -286],
    ];
    for (const [s, p, a, due] of pas) {
      db.prepare('INSERT INTO person_assignment (subject_id, person_id, assigned_at, due_on) VALUES (?, ?, ?, ?)')
        .run(s, p, ts(a, -60), d(due));
    }

    const read = (person, subject, steps, day) => {
      steps.forEach((n, i) => {
        db.prepare('INSERT INTO step_read (person_id, step_id, read_at) VALUES (?, ?, ?)')
          .run(person, `${subject}_step${n}`, ts(day, i * 3));
      });
    };
    read('p_cara', 's_espresso', [1, 2, 3, 4, 5, 6], -6);
    read('p_cara', 's_opening', [1, 2, 3, 4], -118);
    read('p_cara', 's_food', [1, 2, 3], -40);
    read('p_dev', 's_espresso', [1, 2, 3, 4, 5, 6], -5);
    read('p_dev', 's_opening', [1, 2, 3, 4], -117);
    read('p_eli', 's_espresso', [1, 2], -2);
    read('p_ben', 's_opening', [1, 2, 3, 4], -115);
    read('p_ben', 's_food', [1, 2, 3], -38);
    read('p_ben', 's_cash', [1, 2], -190);
    read('p_fay', 's_roast', [1, 2, 3], -290);
    read('p_fay', 's_food', [1, 2, 3], -35);

    // Attempts store a copy of each question with the chosen option (the same shape the app writes).
    const attempt = (id, person, chosen, day) => {
      const answers = QUESTIONS.map(([text, options, correct], i) => ({
        question_id: `q_espresso_${i + 1}`, text, options, chosen: chosen[i], correct_option: correct,
      }));
      const correct = answers.filter((a) => a.chosen === a.correct_option).length;
      const score = Math.floor((correct * 100) / QUESTIONS.length);
      db.prepare('INSERT INTO quiz_attempt (id, person_id, subject_id, at, answers, score_percent, passed) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(id, person, 's_espresso', ts(day, 30), JSON.stringify(answers), score, score >= 80 ? 1 : 0);
    };
    attempt('qa_cara_1', 'p_cara', [1, 1, 0, 1, 1], -6); // 4 of 5 = 80%, passed
    attempt('qa_dev_1', 'p_dev', [1, 0, 0, 1, 1], -5); // 3 of 5 = 60%, not passed

    const sign = (id, person, name, subject, version, day) => {
      db.prepare('INSERT INTO signature (id, person_id, subject_id, version, typed_name, signed_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, person, subject, version, name, ts(day, 20));
    };
    sign('sig_cara_food2', 'p_cara', 'Cara Lin', 's_food', 2, -40);
    sign('sig_ben_food2', 'p_ben', 'Ben Ortiz', 's_food', 2, -38);
    sign('sig_fay_food2', 'p_fay', 'Fay Kim', 's_food', 2, -35);
    sign('sig_ben_cash2', 'p_ben', 'Ben Ortiz', 's_cash', 2, -190);

    db.prepare('INSERT INTO event (id, at, actor, type, data) VALUES (?, ?, NULL, ?, ?)')
      .run('ev_seed', clock.nowIso(ctx), 'seed.loaded', JSON.stringify({ today }));
  });
}

function isEmpty(ctx) {
  return !ctx.db.prepare('SELECT 1 FROM settings WHERE id = 1').get();
}

function resetToSeed(ctx) {
  dropAll(ctx.db);
  seed(ctx);
}

module.exports = { seed, resetToSeed, isEmpty, STEPS, QUESTIONS, OLDER_POLICY_TEXT };
