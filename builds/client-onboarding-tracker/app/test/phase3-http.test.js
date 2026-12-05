// End-to-end checks over HTTP that follow the Phase 3 acceptance checks in order, on one fresh
// seed loaded on 2026-10-13 (America/New_York), signing in as each person with the switcher.
// The app delivers notifications after commit (as server.js does); no email provider is configured.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';
import { nyClock } from './helpers.js';

let app;
let base;

before(async () => {
  app = createApp({
    db: openDb(':memory:'), dbFile: ':memory:', clock: nyClock('2026-10-13', 10, 0), dev: true, google: null, secret: 'test-secret',
    deliverAfterCommit: true, mailer: null, cronSecret: 'cron-test-secret',
  });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
});

after(async () => {
  await app.close();
});

const plain = (t) => t.replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<noscript>[\s\S]*?<\/noscript>/g, ' ').replace(/<[^>]+>/g, ' ')
  .replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\s+/g, ' ');

let ids = null;
function client() {
  let cookie = '';
  async function req(method, path, form) {
    const res = await fetch(base + path, {
      method,
      redirect: 'manual',
      headers: { ...(cookie ? { cookie } : {}), ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) },
      body: form ? new URLSearchParams(form).toString() : undefined,
    });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const [name, value] = pair.split('=');
      if (name === 'cot_session') cookie = value ? `cot_session=${value}` : '';
    }
    const location = res.headers.get('location');
    return { status: res.status, text: await res.text(), location, msg: location ? new URL(location, base).searchParams.get('msg') : null };
  }
  return { get: (p) => req('GET', p), post: (p, form = {}) => req('POST', p, form) };
}

async function as(name) {
  const c = client();
  if (!ids) {
    ids = {};
    const page = await c.get('/signin');
    for (const m of page.text.matchAll(/name="person_id" value="([^"]+)">([^<]+)<br>/g)) ids[m[2]] = m[1];
  }
  const r = await c.post('/dev/signin-as', { person_id: ids[name] });
  assert.equal(r.status, 303);
  return c;
}

async function board(c, query = '') {
  const r = await c.get(`/${query}`);
  assert.equal(r.status, 200);
  const out = {};
  for (const col of r.text.matchAll(/<section class="col" id="col-(\w+)"[\s\S]*?<\/section>/g)) {
    for (const m of col[0].matchAll(/<li class="pcard" data-project="([^"]+)">([\s\S]*?)<\/li>/g)) {
      out[m[1]] = {
        stage: col[1],
        id: /href="\/projects\/([^"]+)"/.exec(m[2])[1],
        flags: plain(/class="card-flags">([\s\S]*?)<\/div>/.exec(m[2])[1]).trim(),
      };
    }
  }
  return { cards: out, header: plain(/id="board-header">([\s\S]*?)<\/p>/.exec(r.text)[1]).trim() };
}

async function projectPage(c, id) {
  const r = await c.get(`/projects/${id}`);
  assert.equal(r.status, 200);
  const tasks = {};
  for (const m of r.text.matchAll(/<li class="task task-(\w+)" data-task="([^"]+)" data-status="\w+">([\s\S]*?)<\/li>/g)) {
    const form = /action="\/projects\/[^/]+\/tasks\/([^/]+)\/(complete|reopen)"/.exec(m[3]);
    const cb = /<input type="checkbox"[^>]*>/.exec(m[3])[0];
    tasks[m[2]] = { id: form[1], disabled: /disabled/.test(cb), text: plain(m[3]) };
  }
  return { tasks, text: r.text, plain: plain(r.text) };
}

/** Outbox rows, newest first: { id, kind, status, to, attempts, subject } */
async function outbox(c) {
  await app.outbox.idle();
  const r = await c.get('/admin/outbox?all=1');
  assert.equal(r.status, 200);
  return [...r.text.matchAll(/<tr data-id="([^"]+)" data-kind="(\w+)" data-status="(\w+)" data-to="([^"]+)">([\s\S]*?)<\/tr>/g)].map((m) => {
    const cells = [...m[5].matchAll(/<td>([\s\S]*?)<\/td>/g)].map((x) => plain(x[1]).trim());
    return { id: m[1], kind: m[2], status: m[3], to: m[4], subject: cells[3], attempts: Number(cells[5]), error: cells[6] };
  });
}

async function body(c, id) {
  const r = await c.get(`/admin/outbox/${id}`);
  assert.equal(r.status, 200);
  return /<pre class="card mail-body" id="n-body">([\s\S]*?)<\/pre>/.exec(r.text)[1].replace(/&amp;/g, '&').replace(/&#39;/g, "'");
}

async function setClock(c, time, date = '2026-10-13') {
  const r = await c.post('/dev/clock', { action: 'set', date, time });
  assert.equal(r.status, 303);
}

const P = { nw: 'Northwind · Customer portal', bb: 'Bluebird · Analytics rollout', hs: 'Harbor Studio · Team workspace', ke: 'Kestrel · Support launch' };
const pid = {};
let seen = 0; // outbox rows seen so far

test('setup: Outbox is admin-only, linked from the Admin menu, and starts empty', async () => {
  const dana = await as('Dana Ruiz');
  const b = await board(dana);
  for (const k of Object.keys(P)) pid[k] = b.cards[P[k]].id;
  assert.match((await dana.get('/')).text, /href="\/admin\/outbox"[^>]*>Outbox</);
  assert.deepEqual(await outbox(dana), []);
  assert.match(plain((await dana.get('/admin/outbox')).text), /No email provider is configured, so notifications are marked logged/);
  const jo = await as('Jo Park');
  assert.equal((await jo.get('/admin/outbox')).status, 403);
  assert.equal((await jo.post('/admin/outbox/run')).status, 403);
});

test('check 1: Run job now at 07:00 creates no digests; at 08:00 exactly five; again at 09:00 none', async () => {
  const dana = await as('Dana Ruiz');
  await setClock(dana, '07:00');
  const r7 = await dana.post('/admin/outbox/run');
  assert.equal(r7.status, 303);
  assert.match(r7.msg, /No digest: It is 07:00/);
  assert.equal((await outbox(dana)).length, 0);

  await setClock(dana, '08:00');
  const r8 = await dana.post('/admin/outbox/run');
  assert.match(r8.msg, /5 digests queued \(Ana Lima, Ben Cho, Dana Ruiz, Maya Chen, Sam Okafor\)\. Delivery: 5 logged\./);
  const rows = await outbox(dana);
  assert.equal(rows.length, 5);
  assert.deepEqual(rows.map((x) => x.to).sort(), ['Ana Lima', 'Ben Cho', 'Dana Ruiz', 'Maya Chen', 'Sam Okafor']);
  assert.ok(rows.every((x) => x.kind === 'digest' && x.status === 'logged' && x.attempts === 1));

  await setClock(dana, '09:00');
  const r9 = await dana.post('/admin/outbox/run');
  assert.match(r9.msg, /already sent/);
  assert.equal((await outbox(dana)).length, 5);
  assert.match(plain((await dana.get('/admin/outbox')).text), /Last digest: Tue, Oct 13, 2026/);
  seen = 5;
});

test('check 2: the digests match the section 13 table', async () => {
  const dana = await as('Dana Ruiz');
  const rows = await outbox(dana);
  const of = async (name) => body(dana, rows.find((x) => x.to === name).id);
  const sam = await of('Sam Okafor');
  assert.match(sam, /Overdue\n- Import client data · Bluebird \(3 days\)/);
  assert.match(sam, /On your projects\n- Verify access and permissions · Bluebird \(Ben, 2 days\)/);
  assert.match(await of('Maya Chen'), /Due today\n- Train client champions · Harbor Studio/);
  const ana = await of('Ana Lima');
  assert.deepEqual(ana.split('\n').filter((l) => l.startsWith('- ')), ['- Import client data · Bluebird (Sam, 3 days)']);
  const d = await of('Dana Ruiz');
  assert.deepEqual(d.split('\n').filter((l) => l.startsWith('- ')), [
    '- Confirm success criteria · Northwind (2 days)', '- Run kickoff workshop · Northwind (Maya, 1 day)', '- Import client data · Bluebird (Sam, 3 days)',
  ]);
  assert.deepEqual((await of('Ben Cho')).split('\n').filter((l) => l.startsWith('- ')), ['- Verify access and permissions · Bluebird (2 days)']);
});

test('check 3: Dana completes both Northwind Kickoff tasks and hands off to Sam; exactly two emails, both logged', async () => {
  const dana = await as('Dana Ruiz');
  let pg = await projectPage(dana, pid.nw);
  for (const t of ['Confirm success criteria', 'Run kickoff workshop']) {
    assert.equal((await dana.post(`/projects/${pid.nw}/tasks/${pg.tasks[t].id}/complete`)).status, 303);
  }
  pg = await projectPage(dana, pid.nw);
  assert.match(pg.plain, /Completed by Dana Ruiz for Maya Chen: “Run kickoff workshop”/);
  assert.equal((await outbox(dana)).length, seen, 'completing tasks sends nothing');
  const h = await dana.post(`/projects/${pid.nw}/handoff`, { to_owner_id: ids['Sam Okafor'], note: 'Data export arrives Friday', from_stage: 'kickoff' });
  assert.equal(h.status, 303);
  const rows = await outbox(dana);
  const fresh = rows.slice(0, rows.length - seen);
  assert.equal(fresh.length, 2);
  const toSam = fresh.find((x) => x.to === 'Sam Okafor');
  const toBen = fresh.find((x) => x.to === 'Ben Cho');
  assert.deepEqual([toSam.kind, toSam.status, toBen.kind, toBen.status], ['handed_off', 'logged', 'stage_started', 'logged']);
  assert.equal(await body(dana, toSam.id), 'Dana Ruiz handed Northwind · Customer portal to you at Setup. Note: Data export arrives Friday. Your tasks: Import client data, due Oct 15.');
  assert.equal(await body(dana, toBen.id), 'Setup has started on Northwind · Customer portal. Your tasks: Verify access and permissions, due Oct 16.');
  seen = rows.length;
});

test('check 4: Sam puts Bluebird on hold; On hold, no overdue; Ben cannot tick; Ben, Maya and Dana are told, Sam is not', async () => {
  const sam = await as('Sam Okafor');
  const short = await sam.post(`/projects/${pid.bb}/hold`, { reason: 'no' });
  assert.equal(short.status, 400);
  assert.match(short.text, /at least 3 characters/);
  const r = await sam.post(`/projects/${pid.bb}/hold`, { reason: 'Client paused for budget review' });
  assert.equal(r.status, 303);
  const b = await board(sam);
  assert.equal(b.cards[P.bb].flags, 'In Setup 6d On hold');
  assert.equal(b.header, '3 in progress · 0 overdue tasks');
  const pg = await projectPage(sam, pid.bb);
  assert.match(pg.plain, /On hold since Oct 13, 2026, 09:00\. Reason: Client paused for budget review/);
  assert.match(pg.text, /action="\/projects\/[^"]+\/resume"/);
  assert.doesNotMatch(pg.text, /action="\/projects\/[^"]+\/hold"/);

  const ben = await as('Ben Cho');
  const bpg = await projectPage(ben, pid.bb);
  assert.equal(bpg.tasks['Verify access and permissions'].disabled, true);
  const direct = await ben.post(`/projects/${pid.bb}/tasks/${bpg.tasks['Verify access and permissions'].id}/complete`);
  assert.equal(direct.status, 409);
  assert.match(direct.text, /This project is on hold/);
  assert.equal((await ben.post(`/projects/${pid.bb}/resume`, { days: '0' })).status, 403);

  const dana = await as('Dana Ruiz');
  const rows = await outbox(dana);
  const fresh = rows.slice(0, rows.length - seen);
  assert.deepEqual(fresh.map((x) => x.to).sort(), ['Ben Cho', 'Dana Ruiz', 'Maya Chen']);
  assert.ok(fresh.every((x) => x.kind === 'on_hold' && x.status === 'logged'));
  assert.match(await body(dana, fresh[0].id), /Reason: Client paused for budget review\.$/);
  seen = rows.length;
});

test('check 5: five days later Sam resumes with the proposed 5-day shift; due dates move and "2 overdue" is back', async () => {
  const dana = await as('Dana Ruiz');
  assert.equal((await dana.post('/dev/clock', { action: 'days', days: '5' })).status, 303);
  const sam = await as('Sam Okafor');
  const pg = await projectPage(sam, pid.bb);
  assert.match(pg.text, /id="rs-days" name="days" value="5"/);
  assert.match(pg.plain, /On hold for 5 days\./);
  const beforeDue = Object.fromEntries(Object.entries(pg.tasks).map(([k, v]) => [k, /due (\w+ \d+)/.exec(v.text)[1]]));
  assert.deepEqual(beforeDue, {
    'Confirm success criteria': 'Oct 6', 'Run kickoff workshop': 'Oct 7', 'Import client data': 'Oct 10',
    'Verify access and permissions': 'Oct 11', 'Train client champions': 'Oct 14', 'Approve go-live checklist': 'Oct 15',
  });
  const r = await sam.post(`/projects/${pid.bb}/resume`, { days: '5' });
  assert.equal(r.status, 303);
  const after = await projectPage(sam, pid.bb);
  const due = Object.fromEntries(Object.entries(after.tasks).map(([k, v]) => [k, /due (\w+ \d+)/.exec(v.text)[1]]));
  assert.deepEqual(due, {
    'Confirm success criteria': 'Oct 6', 'Run kickoff workshop': 'Oct 7', 'Import client data': 'Oct 15',
    'Verify access and permissions': 'Oct 16', 'Train client champions': 'Oct 19', 'Approve go-live checklist': 'Oct 20',
  });
  assert.match(after.tasks['Import client data'].text, /3 days overdue/);
  assert.match(after.tasks['Verify access and permissions'].text, /2 days overdue/);
  assert.match((await board(sam)).cards[P.bb].flags, /^2 overdue In Setup 11d$/);
  assert.match(after.plain, /Sam Okafor resumed the project \(on hold since Oct 13\); open due dates moved 5 days later \(4 tasks\)\./);

  // Shift dates is there too, and is checked on the server.
  assert.match(after.text, /id="shift"/);
  const bad = await sam.post(`/projects/${pid.bb}/shift`, { days: '0' });
  assert.equal(bad.status, 400);
  const jo = await as('Jo Park');
  assert.equal((await jo.post(`/projects/${pid.bb}/shift`, { days: '1' })).status, 403);
  const rows = await outbox(dana);
  const fresh = rows.slice(0, rows.length - seen);
  assert.deepEqual(fresh.map((x) => [x.to, x.kind]).sort(), [['Ben Cho', 'resumed'], ['Dana Ruiz', 'resumed'], ['Maya Chen', 'resumed']]);
  seen = rows.length;
});

test('check 6: Sam cannot cancel Harbor Studio; Dana cancels it; it leaves the Board, locks, and Maya is told', async () => {
  const sam = await as('Sam Okafor');
  const pg = await projectPage(sam, pid.hs);
  assert.doesNotMatch(pg.text, /\/cancel"/);
  assert.equal((await sam.post(`/projects/${pid.hs}/cancel`, { reason: 'Client churned' })).status, 403);

  const dana = await as('Dana Ruiz');
  assert.match((await projectPage(dana, pid.hs)).text, /action="\/projects\/[^"]+\/cancel"/);
  const r = await dana.post(`/projects/${pid.hs}/cancel`, { reason: 'Client churned' });
  assert.equal(r.status, 303);
  assert.equal((await board(dana)).cards[P.hs], undefined);
  assert.equal((await board(dana, '?cancelled=1')).cards[P.hs].stage, 'training');
  const after = await projectPage(dana, pid.hs);
  assert.ok(Object.values(after.tasks).every((t) => t.disabled));
  assert.match(after.plain, /Cancelled Oct 18, 2026, 09:00\. Reason: Client churned/);
  assert.doesNotMatch(after.text, /id="lifecycle"/);
  const rows = await outbox(dana);
  const fresh = rows.slice(0, rows.length - seen);
  assert.deepEqual(fresh.map((x) => [x.to, x.kind, x.status]), [['Maya Chen', 'cancelled', 'logged']]);
  seen = rows.length;
});

test('check 7: Ben cannot be deactivated (2 open tasks); Reassign all to Lee; Ben deactivated; Templates warns; new projects give the task to the owner', async () => {
  const dana = await as('Dana Ruiz');
  const people = await dana.get('/admin/people');
  assert.match(people.text, new RegExp(`action="/admin/people/${ids['Ben Cho']}/reassign"`));
  const d = await dana.post(`/admin/people/${ids['Ben Cho']}/deactivate`);
  assert.equal(d.status, 409);
  assert.match(plain(d.text), /Ben Cho still owns 2 open tasks and 0 projects that are active or on hold/);

  const ra = await dana.post(`/admin/people/${ids['Ben Cho']}/reassign`, { to_person_id: ids['Lee Park'] });
  assert.equal(ra.status, 303);
  assert.equal(ra.msg, 'Moved 2 open tasks from Ben Cho to Lee Park.');
  for (const k of ['nw', 'bb']) {
    const pg = await projectPage(dana, pid[k]);
    assert.match(pg.tasks['Verify access and permissions'].text.trim(), /^Verify access and permissions Lee Park ·/);
    assert.match(pg.plain, /Dana Ruiz reassigned all of Ben Cho's work to Lee Park: 1 task \(“Verify access and permissions”\)\./);
  }
  const rows = await outbox(dana);
  const fresh = rows.slice(0, rows.length - seen);
  assert.equal(fresh.length, 1);
  assert.deepEqual([fresh[0].to, fresh[0].kind, fresh[0].status], ['Lee Park', 'task_assigned', 'logged']);
  assert.equal(await body(dana, fresh[0].id), "Dana Ruiz reassigned Ben Cho's work to you. Tasks: Verify access and permissions on Bluebird · Analytics rollout, due Oct 16; Verify access and permissions on Northwind · Customer portal, due Oct 16.");

  assert.equal((await dana.post(`/admin/people/${ids['Ben Cho']}/deactivate`)).status, 303);

  const list = await dana.get('/admin/templates');
  assert.match(plain(list.text), /Warning: Ben Cho is inactive; “Verify access and permissions” will go to the project owner\./);
  const tplId = /<a href="\/admin\/templates\/([^"]+)">Implementation · standard<\/a>/.exec(list.text)[1];
  const ed = await dana.get(`/admin/templates/${tplId}`);
  assert.match(plain(ed.text), /Verify access and permissions .*Warning: Ben Cho is inactive\. New projects give this task to their project owner\./);

  const jo = await as('Jo Park');
  const prev = await jo.get(`/projects/preview?template_id=${tplId}&start_date=2026-10-18&owner_id=${ids['Dana Ruiz']}`);
  assert.match(plain(prev.text), /Ben Cho is inactive; assigned to Dana Ruiz\./);
  const cr = await jo.post('/projects', { client_name: 'Ridgeway', project_name: 'Partner portal', template_id: tplId, start_date: '2026-10-18', owner_id: ids['Dana Ruiz'] });
  assert.equal(cr.status, 303);
  const newId = /\/projects\/([^?]+)/.exec(cr.location)[1];
  const pg = await projectPage(jo, newId);
  assert.match(pg.tasks['Verify access and permissions'].text.trim(), /^Verify access and permissions Dana Ruiz · due Oct 24/);
});

test('extra: the activity logs read well, and the cron endpoint still needs its secret', async () => {
  const dana = await as('Dana Ruiz');
  const bb = await projectPage(dana, pid.bb);
  assert.match(bb.plain, /Sam Okafor put the project on hold\. Reason: Client paused for budget review/);
  const hs = await projectPage(dana, pid.hs);
  assert.match(hs.plain, /Dana Ruiz cancelled the project\. Reason: Client churned/);
  assert.equal((await fetch(`${base}/api/cron/tick`)).status, 401);
  const ok = await fetch(`${base}/api/cron/tick`, { headers: { authorization: 'Bearer cron-test-secret' } });
  assert.equal(ok.status, 200);
  const j = await ok.json();
  assert.equal(j.digest.today, '2026-10-18');
  assert.equal(j.digest.ran, true);
});
