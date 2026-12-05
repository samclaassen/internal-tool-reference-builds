// End-to-end checks over HTTP that follow the Phase 2 acceptance checks in order, on one
// fresh seed loaded on 2026-10-13 (America/New_York), signing in as each person.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';
import { nyClock } from './helpers.js';

let app;
let base;

before(async () => {
  app = createApp({ db: openDb(':memory:'), dbFile: ':memory:', clock: nyClock('2026-10-13', 10, 0), dev: true, google: null, secret: 'test-secret' });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.server.address().port}`;
});

after(async () => {
  await app.close();
});

const plain = (t) => t.replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<noscript>[\s\S]*?<\/noscript>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ');
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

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
    return { status: res.status, text: await res.text(), location: res.headers.get('location') };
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

/** Board cards: { label: { stage, owner, pct, flags, id } } */
async function board(c, query = '') {
  const r = await c.get(`/${query}`);
  assert.equal(r.status, 200);
  const out = {};
  for (const col of r.text.matchAll(/<section class="col" id="col-(\w+)"[\s\S]*?<\/section>/g)) {
    for (const m of col[0].matchAll(/<li class="pcard" data-project="([^"]+)">([\s\S]*?)<\/li>/g)) {
      out[m[1]] = {
        stage: col[1],
        id: /href="\/projects\/([^"]+)"/.exec(m[2])[1],
        owner: /class="owner">([^<]*)</.exec(m[2])[1],
        pct: Number(/class="pct">(\d+)%/.exec(m[2])[1]),
        flags: plain(/class="card-flags">([\s\S]*?)<\/div>/.exec(m[2])[1]).trim(),
      };
    }
  }
  const order = (stage) => Object.entries(out).filter(([, v]) => v.stage === stage).map(([k]) => k);
  return { cards: out, header: plain(/id="board-header">([\s\S]*?)<\/p>/.exec(r.text)[1]).trim(), order, text: r.text };
}

/** Project page tasks: { title: { id, action, disabled, status, text } } */
async function projectPage(c, id) {
  const r = await c.get(`/projects/${id}`);
  assert.equal(r.status, 200);
  const tasks = {};
  for (const m of r.text.matchAll(/<li class="task task-(\w+)" data-task="([^"]+)" data-status="\w+">([\s\S]*?)<\/li>/g)) {
    const form = /action="\/projects\/[^/]+\/tasks\/([^/]+)\/(complete|reopen)"/.exec(m[3]);
    const cb = /<input type="checkbox"[^>]*>/.exec(m[3])[0];
    tasks[m[2]] = { id: form[1], action: form[2], disabled: /disabled/.test(cb), status: m[1], text: plain(m[3]) };
  }
  return { tasks, text: r.text, plain: plain(r.text) };
}

const P = {
  nw: 'Northwind · Customer portal', bb: 'Bluebird · Analytics rollout', hs: 'Harbor Studio · Team workspace', ke: 'Kestrel · Support launch', rw: 'Ridgeway · Partner portal',
};
let pid = {};

test('check 1: the Board shows the four seeded projects and "3 in progress · 4 overdue tasks"', async () => {
  const c = await as('Dana Ruiz');
  const b = await board(c);
  for (const k of Object.keys(P).filter((k) => k !== 'rw')) pid[k] = b.cards[P[k]].id;
  assert.equal(b.header, '3 in progress · 4 overdue tasks');
  assert.deepEqual([b.cards[P.nw].stage, b.cards[P.nw].owner, b.cards[P.nw].pct], ['kickoff', 'Dana Ruiz', 0]);
  assert.match(b.cards[P.nw].flags, /^2 overdue In Kickoff 3d$/);
  assert.deepEqual([b.cards[P.bb].stage, b.cards[P.bb].owner, b.cards[P.bb].pct], ['setup', 'Sam Okafor', 33]);
  assert.match(b.cards[P.bb].flags, /^2 overdue In Setup 6d$/);
  assert.deepEqual([b.cards[P.hs].stage, b.cards[P.hs].owner, b.cards[P.hs].pct], ['training', 'Maya Chen', 67]);
  assert.match(b.cards[P.hs].flags, /^1 due today In Training 3d$/);
  assert.deepEqual([b.cards[P.ke].stage, b.cards[P.ke].owner, b.cards[P.ke].pct], ['live', 'Dana Ruiz', 100]);
  assert.match(b.cards[P.ke].flags, /^Live since Oct 9$/);
  assert.match(b.text, /New project/);
  // Filters: search, owner "Me", template.
  const s = await board(c, '?q=NORTH');
  assert.deepEqual(Object.keys(s.cards), [P.nw]);
  assert.equal(s.header, '1 in progress · 2 overdue tasks');
  const me = await board(c, '?owner=me');
  assert.deepEqual(Object.keys(me.cards).sort(), [P.ke, P.nw].sort());
  // Projects screen lists all four with the section 10 columns.
  const list = await c.get('/projects');
  const row = plain(new RegExp(`<tr data-project="${reEsc(P.bb)}">([\\s\\S]*?)</tr>`).exec(list.text)[1]).trim();
  assert.equal(row, 'Bluebird Analytics rollout Implementation · standard Setup Active Sam Okafor 2026-10-05 33% 2 overdue 6');
  const ke = plain(new RegExp(`<tr data-project="${reEsc(P.ke)}">([\\s\\S]*?)</tr>`).exec(list.text)[1]).trim();
  assert.match(ke, /Live Active Dana Ruiz 2026-09-29 100% 0 4 2026-10-09$/);
  const filtered = await c.get('/projects?stage=setup');
  assert.equal([...filtered.text.matchAll(/<tr data-project=/g)].length, 1);
});

test('check 2: Jo creates Ridgeway · Partner portal for Dana; preview and saved project match; it sits below Northwind', async () => {
  const jo = await as('Jo Park');
  const np = await jo.get('/projects/new');
  assert.equal(np.status, 200);
  const tplId = /<option value="([^"]+)"[^>]*>Implementation · standard<\/option>/.exec(np.text)[1];
  assert.match(np.text, /<option value="[^"]+"\s+disabled>Enterprise · draft \(Incomplete: needs Setup and Training tasks\)<\/option>/);
  assert.match(np.text, /name="start_date" value="2026-10-13"/);
  assert.match(np.text, new RegExp(`<option value="${ids['Jo Park']}" selected>Jo Park`));
  const pv = await jo.get(`/projects/preview?template_id=${tplId}&start_date=2026-10-13&owner_id=${ids['Dana Ruiz']}`);
  const previewRows = [...pv.text.matchAll(/data-task="([^"]+)" data-due="([^"]+)" data-owner="([^"]+)"/g)].map((m) => [m[1], m[2], m[3]]);
  assert.deepEqual(previewRows.map((r) => r[1]), ['2026-10-14', '2026-10-15', '2026-10-18', '2026-10-19', '2026-10-22', '2026-10-23']);
  assert.deepEqual(previewRows.map((r) => r[2].split(' ')[0]), ['Dana', 'Maya', 'Sam', 'Ben', 'Maya', 'Dana']);
  assert.match(pv.text, /Verify access and permissions<\/strong> <span class="tag internal">Internal/);
  const version = /data-template-version="([^"]+)"/.exec(pv.text)[1];
  // Past start date: the preview warns.
  const past = await jo.get(`/projects/preview?template_id=${tplId}&start_date=2026-10-10&owner_id=${ids['Dana Ruiz']}`);
  assert.match(plain(past.text), /2 tasks will already be overdue\./);

  const r = await jo.post('/projects', { client_name: 'Ridgeway', project_name: 'Partner portal', template_id: tplId, start_date: '2026-10-13', owner_id: ids['Dana Ruiz'], template_version: version, intent: 'create' });
  assert.equal(r.status, 303);
  pid.rw = /\/projects\/([^?]+)/.exec(r.location)[1];
  const pg = await projectPage(jo, pid.rw);
  const saved = Object.entries(pg.tasks).map(([title, t]) => [title, t.text]);
  assert.equal(saved.length, 6);
  assert.deepEqual(Object.keys(pg.tasks), previewRows.map((x) => x[0]));
  for (const [title, , owner] of previewRows) assert.match(pg.tasks[title].text, new RegExp(`${owner} · due`));
  assert.match(pg.tasks['Confirm success criteria'].text, /due Oct 14/);
  assert.match(pg.tasks['Approve go-live checklist'].text, /due Oct 23/);
  const b = await board(jo);
  assert.deepEqual(b.order('kickoff'), [P.nw, P.rw]);
  assert.equal(b.header, '4 in progress · 4 overdue tasks');
});

test('check 3: duplicates refused, "Billing migration" accepted, Enterprise · draft refused on a direct request', async () => {
  const jo = await as('Jo Park');
  const np = await jo.get('/projects/new');
  const tplId = /<option value="([^"]+)"[^>]*>Implementation · standard<\/option>/.exec(np.text)[1];
  const draftId = /<option value="([^"]+)"\s+disabled>Enterprise · draft/.exec(np.text)[1];
  const form = { client_name: 'ridgeway', project_name: 'Partner Portal', template_id: tplId, start_date: '2026-10-13', owner_id: ids['Dana Ruiz'] };
  const dup = await jo.post('/projects', form);
  assert.equal(dup.status, 409);
  assert.match(plain(dup.text), /Ridgeway · Partner portal already exists\./);
  const ok = await jo.post('/projects', { ...form, client_name: 'Ridgeway', project_name: 'Billing migration' });
  assert.equal(ok.status, 303);
  const draft = await jo.post('/projects', { ...form, project_name: 'Security review', template_id: draftId });
  assert.equal(draft.status, 400);
  assert.match(plain(draft.text), /Incomplete: needs Setup and Training tasks/);
  assert.equal(app.db.prepare("SELECT COUNT(*) n FROM project WHERE name = 'Security review'").get().n, 0);
  // A stale preview is refused and the new preview is shown.
  const stale = await jo.post('/projects', { ...form, project_name: 'Stale', client_name: 'Acme', template_version: '2000-01-01T00:00:00.000Z' });
  assert.equal(stale.status, 409);
  assert.match(plain(stale.text), /The template changed\. Review the new preview\./);
  assert.match(stale.text, /data-task="Confirm success criteria"/);
});

test('check 4: Jo cannot tick Northwind; Maya sees "Starts after Setup" and is refused', async () => {
  const jo = await as('Jo Park');
  const pg = await projectPage(jo, pid.nw);
  assert.ok(Object.values(pg.tasks).every((t) => t.disabled), 'all of Northwind is disabled for Jo');
  assert.doesNotMatch(pg.text, /id="handoff"/);
  const r = await jo.post(`/projects/${pid.nw}/tasks/${pg.tasks['Confirm success criteria'].id}/complete`);
  assert.equal(r.status, 403);
  assert.match(plain(r.text), /Only the task owner, the project owner or an admin can complete this task\./);

  const maya = await as('Maya Chen');
  const mp = await projectPage(maya, pid.nw);
  const train = mp.tasks['Train client champions'];
  assert.ok(train.disabled);
  assert.match(train.text, /Starts after Setup/);
  assert.equal(mp.tasks['Run kickoff workshop'].disabled, false);
  const r2 = await maya.post(`/projects/${pid.nw}/tasks/${train.id}/complete`);
  assert.equal(r2.status, 409);
  assert.match(plain(r2.text), /Training hasn't started yet/);
});

test('check 5: the gate names the open tasks; Dana and Maya complete theirs; 33% and no overdue label', async () => {
  const dana = await as('Dana Ruiz');
  const r = await dana.post(`/projects/${pid.nw}/handoff`, { to_owner_id: ids['Sam Okafor'], note: '', from_stage: 'kickoff' });
  assert.equal(r.status, 409);
  assert.match(plain(r.text), /Kickoff isn't finished: 2 open tasks \(Confirm success criteria, Run kickoff workshop\)\./);
  assert.match(r.text, /<button class="primary">Hand off<\/button>/, 'the Hand off button stays enabled');
  const pg = await projectPage(dana, pid.nw);
  assert.equal((await dana.post(`/projects/${pid.nw}/tasks/${pg.tasks['Confirm success criteria'].id}/complete`)).status, 303);
  const maya = await as('Maya Chen');
  assert.equal((await maya.post(`/projects/${pid.nw}/tasks/${pg.tasks['Run kickoff workshop'].id}/complete`)).status, 303);
  const b = await board(dana);
  assert.equal(b.cards[P.nw].pct, 33);
  assert.doesNotMatch(b.cards[P.nw].flags, /overdue/);
  const after = await projectPage(dana, pid.nw);
  assert.match(after.plain, /None overdue/);
  assert.match(after.tasks['Run kickoff workshop'].text, /Done by Maya Chen, Oct 13, 2026, 10:00/);
});

test('check 6: Dana hands Northwind to Sam with a note; Setup owners unchanged; Kickoff locked; second handoff refused', async () => {
  const dana = await as('Dana Ruiz');
  const r = await dana.post(`/projects/${pid.nw}/handoff`, { to_owner_id: ids['Sam Okafor'], note: 'Data export arrives Friday', from_stage: 'kickoff' });
  assert.equal(r.status, 303);
  const b = await board(dana);
  assert.deepEqual([b.cards[P.nw].stage, b.cards[P.nw].owner], ['setup', 'Sam Okafor']);
  const pg = await projectPage(dana, pid.nw);
  assert.match(pg.tasks['Import client data'].text, /Sam Okafor · due/);
  assert.match(pg.tasks['Verify access and permissions'].text, /Ben Cho · due/);
  assert.ok(pg.tasks['Confirm success criteria'].disabled && pg.tasks['Run kickoff workshop'].disabled);
  assert.match(pg.text, /data-stage="setup">\s*<strong>Setup<\/strong>\s*<span class="task-meta">Started Oct 13<\/span>/);
  assert.match(pg.text, /data-stage="kickoff">\s*<strong>Kickoff<\/strong>\s*<span class="task-meta">Started Oct 10<\/span>/);
  // A stale screen (still showing Kickoff) and a fresh one are both refused.
  const stale = await dana.post(`/projects/${pid.nw}/handoff`, { to_owner_id: ids['Sam Okafor'], from_stage: 'kickoff' });
  assert.equal(stale.status, 409);
  assert.match(plain(stale.text), /This project already moved to Setup\./);
  const sam = await as('Sam Okafor');
  const again = await sam.post(`/projects/${pid.nw}/handoff`, { to_owner_id: ids['Maya Chen'], from_stage: 'setup' });
  assert.equal(again.status, 409);
  assert.match(plain(again.text), /Setup isn't finished: 2 open tasks \(Import client data, Verify access and permissions\)\./);
  const locked = await dana.post(`/projects/${pid.nw}/tasks/${pg.tasks['Confirm success criteria'].id}/reopen`);
  assert.equal(locked.status, 409);
  assert.match(plain(locked.text), /Kickoff is finished; its tasks are locked\./);
  assert.equal(app.db.prepare("SELECT COUNT(*) n FROM handoff WHERE project_id = ?").get(pid.nw).n, 1);
});

test('check 7: Sam skips on Bluebird (50%), reassigns to Lee; Lee sees it under Overdue and completes it (67%); Sam hands off to Maya', async () => {
  const sam = await as('Sam Okafor');
  const pg = await projectPage(sam, pid.bb);
  const short = await sam.post(`/projects/${pid.bb}/tasks/${pg.tasks['Import client data'].id}/skip`, { reason: 'no' });
  assert.equal(short.status, 400);
  assert.equal((await sam.post(`/projects/${pid.bb}/tasks/${pg.tasks['Import client data'].id}/skip`, { reason: 'Client has no legacy data' })).status, 303);
  assert.equal((await board(sam)).cards[P.bb].pct, 50);
  const skipped = await projectPage(sam, pid.bb);
  assert.match(skipped.tasks['Import client data'].text, /Reason: Client has no legacy data/);
  const ver = pg.tasks['Verify access and permissions'];
  const edit = await sam.get(`/projects/${pid.bb}/tasks/${ver.id}/edit`);
  assert.equal(edit.status, 200);
  const due = /name="due_date" value="([^"]+)"/.exec(edit.text)[1];
  assert.equal((await sam.post(`/projects/${pid.bb}/tasks/${ver.id}`, { title: 'Verify access and permissions', owner_id: ids['Lee Park'], due_date: due, internal: '1' })).status, 303);

  const lee = await as('Lee Park');
  const my = await lee.get('/my-tasks');
  const overdue = /<section class="card" id="group-overdue">([\s\S]*?)<\/section>/.exec(my.text);
  assert.ok(overdue, 'Lee has an Overdue group');
  assert.match(plain(overdue[1]), /Verify access and permissions Bluebird · Analytics rollout · Setup · due Oct 11 · 2 days overdue/);
  const tick = await lee.post(`/projects/${pid.bb}/tasks/${ver.id}/complete`, { back: '/my-tasks' });
  assert.equal(tick.status, 303);
  assert.match(tick.location, /^\/my-tasks/);
  assert.match(plain((await lee.get('/my-tasks')).text), /Nothing assigned to you\./);
  assert.equal((await board(lee)).cards[P.bb].pct, 67);
  const ho = await sam.post(`/projects/${pid.bb}/handoff`, { to_owner_id: ids['Maya Chen'], from_stage: 'setup' });
  assert.equal(ho.status, 303);
  assert.equal((await board(sam)).cards[P.bb].stage, 'training');
});

test('check 8: Maya completes "Train client champions" and must reopen before changing its owner; due before start refused', async () => {
  const maya = await as('Maya Chen');
  const pg = await projectPage(maya, pid.hs);
  const train = pg.tasks['Train client champions'];
  assert.equal((await maya.post(`/projects/${pid.hs}/tasks/${train.id}/complete`)).status, 303);
  const blocked = await maya.post(`/projects/${pid.hs}/tasks/${train.id}`, { owner_id: ids['Dana Ruiz'] });
  assert.equal(blocked.status, 409);
  assert.match(plain(blocked.text), /Reopen the task first\./);
  assert.equal((await maya.post(`/projects/${pid.hs}/tasks/${train.id}/reopen`)).status, 303);
  assert.equal((await maya.post(`/projects/${pid.hs}/tasks/${train.id}`, { owner_id: ids['Dana Ruiz'] })).status, 303);
  const approve = pg.tasks['Approve go-live checklist'];
  const bad = await maya.post(`/projects/${pid.hs}/tasks/${approve.id}`, { due_date: '2026-10-03' });
  assert.equal(bad.status, 400);
  assert.match(plain(bad.text), /can't be before the project's start date/);
  const after = await projectPage(maya, pid.hs);
  assert.match(after.tasks['Approve go-live checklist'].text, /due Oct 14/);
});

test('check 9: Kestrel has no Hand off and is locked; Northwind activity log shows creation, completions and handoff with note', async () => {
  const dana = await as('Dana Ruiz');
  const ke = await projectPage(dana, pid.ke);
  assert.doesNotMatch(ke.text, /id="handoff"/);
  assert.ok(Object.values(ke.tasks).every((t) => t.disabled));
  const r = await dana.post(`/projects/${pid.ke}/tasks/${ke.tasks['Approve go-live checklist'].id}/reopen`);
  assert.equal(r.status, 409);
  assert.match(plain(r.text), /This project is live; its tasks are locked\./);
  assert.match(ke.text, /data-stage="live">\s*<strong>Live<\/strong>\s*<span class="task-meta">Live since Oct 9<\/span>/);

  const nw = await projectPage(dana, pid.nw);
  const log = /<section class="card" id="activity">\s*<details>([\s\S]*?)<\/details>/.exec(nw.text);
  assert.ok(log, 'activity log is collapsed by default');
  const items = [...log[1].matchAll(/<li data-type="(\w+)">([\s\S]*?)<\/li>/g)].map((m) => [m[1], plain(m[2]).trim()]);
  assert.deepEqual(items.map((i) => i[0]), ['handed_off', 'task_completed', 'task_completed', 'project_created']);
  assert.match(items[0][1], /^Dana Ruiz handed off Kickoff → Setup, owner Dana Ruiz → Sam Okafor\. Note: Data export arrives Friday Dana Ruiz · Oct 13, 2026, 10:00$/);
  assert.match(items[1][1], /^Completed by Maya Chen: “Run kickoff workshop”\. Maya Chen · Oct 13, 2026, 10:00$/);
  assert.match(items[2][1], /^Completed by Dana Ruiz: “Confirm success criteria”\. Dana Ruiz · Oct 13, 2026, 10:00$/);
  assert.match(items[3][1], /^Jo Park created the project from Implementation · standard, starting Oct 10, owner Dana Ruiz\. Jo Park · Oct 10, 2026, 09:00$/);
});

test('extra: completing for someone else is logged "Completed by Dana Ruiz for Maya Chen"; comments; change owner; edit details', async () => {
  const dana = await as('Dana Ruiz');
  const pg = await projectPage(dana, pid.rw);
  assert.equal((await dana.post(`/projects/${pid.rw}/tasks/${pg.tasks['Run kickoff workshop'].id}/complete`)).status, 303);
  const after = await projectPage(dana, pid.rw);
  assert.match(after.plain, /Completed by Dana Ruiz for Maya Chen: “Run kickoff workshop”/);
  const jo = await as('Jo Park');
  assert.equal((await jo.post(`/projects/${pid.rw}/comments`, { comment: 'Client asked for a demo.' })).status, 303);
  const withComment = await projectPage(jo, pid.rw);
  assert.match(plain(/id="comments">([\s\S]*?)<\/section>/.exec(withComment.text)[1]), /Jo Park · Oct 13, 2026, 10:00 Client asked for a demo\./);
  assert.equal((await jo.post(`/projects/${pid.rw}/owner`, { owner_id: ids['Jo Park'] })).status, 403);
  assert.equal((await dana.post(`/projects/${pid.rw}/owner`, { owner_id: ids['Maya Chen'] })).status, 303);
  assert.equal((await board(dana)).cards[P.rw].owner, 'Maya Chen');
  const dup = await dana.post(`/projects/${pid.rw}/details`, { client_name: 'Ridgeway', project_name: 'billing MIGRATION' });
  assert.equal(dup.status, 409);
  assert.equal((await dana.post(`/projects/${pid.rw}/details`, { client_name: 'Ridgeway', project_name: 'Partner portal v2' })).status, 303);
  // Notifications are only queued in Phase 2.
  const statuses = app.db.prepare('SELECT DISTINCT status FROM notification').all().map((r) => r.status);
  assert.deepEqual(statuses, ['queued']);
  // Unknown project / task.
  assert.equal((await dana.get('/projects/nope')).status, 404);
  assert.equal((await dana.post(`/projects/${pid.rw}/tasks/nope/complete`)).status, 404);
});

test('Board hides cancelled and older live projects unless asked; empty columns say so', async () => {
  const dana = await as('Dana Ruiz');
  app.db.prepare("UPDATE project SET live_at = '2026-09-01T21:00:00.000Z' WHERE id = ?").run(pid.ke);
  let b = await board(dana);
  assert.equal(b.cards[P.ke], undefined);
  assert.match(plain(b.text), /No projects in Live\./);
  b = await board(dana, '?older=1');
  assert.equal(b.cards[P.ke].stage, 'live');
  app.db.prepare("UPDATE project SET status = 'cancelled' WHERE id = ?").run(pid.hs);
  b = await board(dana);
  assert.equal(b.cards[P.hs], undefined);
  b = await board(dana, '?cancelled=1');
  assert.match(b.cards[P.hs].flags, /Cancelled/);
});
