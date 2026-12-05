import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, alertText, OCT_13_NOON } from './helpers.js';

let t, dana;
before(async () => {
  t = await startApp();
  dana = t.client();
  await dana.signInAs('per_dana');
});
after(async () => { await t.close(); });

const devClock = (text) => /id="dev-clock">([^<]*)</.exec(text)?.[1];

test('every page has the development tools block at the bottom', async () => {
  for (const c of [t.client(), dana]) {
    for (const path of ['/', '/templates', '/admin/people', '/admin/settings', '/nope']) {
      const r = await c.get(path);
      assert.match(r.text, /<section id="dev-tools"[\s\S]*<\/section>\s*<\/body>/, path);
      assert.match(r.text, /<form method="post" action="\/dev\/sign-in">[\s\S]*<select id="dev-sign-in-as" name="person_id">/);
      assert.match(r.text, /<option value="per_priya"[^>]*>Priya Nair \(/);
      assert.match(r.text, /<button type="submit">Sign in<\/button>/);
      assert.match(r.text, /<form method="post" action="\/dev\/clock">[\s\S]*name="date"[\s\S]*name="time"[\s\S]*Set clock/);
      assert.match(r.text, /action="\/dev\/clock\/forward"/);
      assert.match(r.text, /Reset to seed data/);
    }
  }
});

test('the clock starts at 08:00 on the seed day and can be set and moved forward', async () => {
  let r = await dana.get('/');
  assert.equal(devClock(r.text), 'Tue Oct 13, 2026 08:00');
  r = await dana.post('/dev/clock', { date: '2026-10-31', time: '22:15' }, { referer: `${t.base}/admin/people` });
  assert.equal(r.status, 303);
  assert.equal(r.location, '/admin/people');
  assert.equal(devClock((await dana.get('/')).text), 'Sat Oct 31, 2026 22:15');
  // Across the end of daylight saving time (Nov 1) the wall-clock time is kept.
  await dana.post('/dev/clock/forward');
  assert.equal(devClock((await dana.get('/')).text), 'Sun Nov 1, 2026 22:15');
  assert.equal(t.app.clock.today(), '2026-11-01');
  const bad = await dana.post('/dev/clock', { date: '2026-13-01', time: '08:00' });
  assert.equal(bad.status, 400);
  assert.match(alertText(bad.text), /Enter a date/);
});

test('reset to seed data restores the seed and sets the clock to 08:00 on the seed day', async () => {
  await dana.post('/templates/tpl_sales', { name: 'Sales Renamed', kind: 'add_on' });
  await dana.post('/admin/people', { name: 'Extra Person', email: 'extra@fernway.com' });
  await dana.post('/dev/clock', { date: '2027-03-01', time: '15:00' });
  const r = await dana.post('/dev/reset');
  assert.equal(r.status, 303);
  const home = await dana.get('/');
  assert.equal(home.status, 200, 'session survives the reset');
  assert.equal(devClock(home.text), 'Tue Oct 13, 2026 08:00');
  assert.equal(t.db.prepare("SELECT name FROM template WHERE id = 'tpl_sales'").get().name, 'Sales');
  assert.equal(t.db.prepare("SELECT COUNT(*) AS n FROM person WHERE email = 'extra@fernway.com'").get().n, 0);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM task').get().n, 45);
  assert.equal(t.db.prepare('SELECT COUNT(*) AS n FROM event WHERE type = \'created\'').get().n, 3);
});

test('the seed is relative to the real day it is loaded, not the moved clock', async () => {
  const later = await startApp({ realNow: () => OCT_13_NOON + 20 * 86400000 }); // Mon Nov 2, 2026
  try {
    const p = later.db.prepare("SELECT start_date FROM person WHERE id IN ('per_priya', 'per_leo', 'per_kai') ORDER BY id").all().map((x) => x.start_date);
    assert.deepEqual(p, ['2026-11-23', '2026-10-26', '2026-11-16']); // kai, leo, priya
    const leoOverdue = later.db.prepare("SELECT title, due_date FROM task WHERE onboarding_id = 'onb_leo' AND status = 'open' AND due_date < '2026-11-02' ORDER BY title").all();
    assert.deepEqual(leoOverdue.map((x) => [x.title, x.due_date]), [['Complete security training', '2026-10-30'], ['Set 30-60-90 day goals', '2026-10-30']]);
    assert.equal(later.app.clock.local().time, '08:00');
    assert.equal(later.app.clock.today(), '2026-11-02');
  } finally {
    await later.close();
  }
});
