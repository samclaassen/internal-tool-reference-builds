// Phase 4: client progress link rules (section 12) and the CSV export (section 10, screen 6),
// checked against the database directly. The seed is loaded on 2026-10-13 (America/New_York).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { byEmail, nyClock, seededDb } from './helpers.js';
import * as links from '../src/clientLink.js';
import * as ps from '../src/projectService.js';
import * as life from '../src/lifecycle.js';
import { publicProgressPage, notActivePage } from '../src/phase4Pages.js';
import { CSV_COLUMNS, csvCell, projectsCsv } from '../src/csv.js';
import { AppError } from '../src/validate.js';

function project(db, client) {
  return { ...db.prepare('SELECT * FROM project WHERE client_name = ?').get(client) };
}

function snapshot(db) {
  const out = {};
  for (const t of ['project', 'task', 'event', 'client_link', 'notification', 'handoff']) {
    out[t] = db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all().map((r) => ({ ...r }));
  }
  return JSON.stringify(out);
}

function refused(fn, status, pattern) {
  assert.throws(fn, (e) => e instanceof AppError && e.status === status && (!pattern || pattern.test(e.message)));
}

function events(db, projectId, type) {
  return db.prepare('SELECT * FROM event WHERE project_id = ? AND type = ? ORDER BY rowid').all(projectId, type).map((e) => ({ ...e }));
}

test('an Internal task never appears in the public page data or HTML', () => {
  const { db, clock } = seededDb();
  const sam = byEmail(db, 'sam');
  const dana = byEmail(db, 'dana');
  const bb = project(db, 'Bluebird');
  const link = links.createLink(db, clock, sam, bb.id);

  // A hand-added Internal task, and a shared task edited to Internal after the link existed.
  ps.addTask(db, clock, sam, bb.id, { stage: 'training', title: 'ZZ internal pricing review', owner_id: dana.id, due_date: '2026-10-20', internal: '1' });
  const train = ps.getTasks(db, bb.id).find((t) => t.title === 'Train client champions');
  ps.editTask(db, clock, sam, bb.id, train.id, { internal: '1' });

  const view = links.publicView(db, clock, link.token);
  const data = JSON.stringify(view);
  const page = publicProgressPage(view);
  for (const secret of ['Verify access and permissions', 'ZZ internal pricing review', 'Train client champions']) {
    assert.ok(!data.includes(secret), `data leaks ${secret}`);
    assert.ok(!page.includes(secret), `HTML leaks ${secret}`);
  }
  // Only shared tasks, with only the fields the page shows.
  assert.deepEqual(view.tasks.map((t) => t.title), ['Confirm success criteria', 'Run kickoff workshop', 'Import client data', 'Approve go-live checklist']);
  for (const t of view.tasks) assert.deepEqual(Object.keys(t).sort(), ['done_on', 'due_date', 'owner_first_name', 'stage', 'status', 'title']);
  assert.equal(view.shown, 4);
  assert.equal(view.closed, 2);
  // The query itself never selects Internal rows: every task in the database that is Internal is absent.
  const internal = db.prepare('SELECT title FROM task WHERE project_id = ? AND visible_to_client = 0').all(bb.id).map((r) => r.title);
  assert.equal(internal.length, 3);
  for (const title of internal) assert.ok(!data.includes(title) && !page.includes(title));
});

test('the public page shows no comments, reasons, emails, overdue labels, IDs or other projects', () => {
  const { db, clock } = seededDb();
  const sam = byEmail(db, 'sam');
  const bb = project(db, 'Bluebird');
  const imp = ps.getTasks(db, bb.id).find((t) => t.title === 'Import client data');
  ps.skipTask(db, clock, sam, bb.id, imp.id, { reason: 'SECRET skip reason' });
  life.putOnHold(db, clock, sam, bb.id, { reason: 'SECRET hold reason' });
  const link = links.createLink(db, clock, sam, bb.id);
  const view = links.publicView(db, clock, link.token);
  const page = publicProgressPage(view);
  const all = page + JSON.stringify(view);
  for (const bad of ['SECRET', "Waiting on the client's data export", 'Waiting on the client&#39;s data export', '@copperline.example', 'overdue',
    'Northwind', 'Harbor Studio', 'Kestrel', 'Okafor', bb.id, imp.id, link.id]) {
    assert.ok(!all.includes(bad), `page leaks ${bad}`);
  }
  assert.match(page, /Paused/);
  assert.match(page, /Not needed/);
  assert.match(page, /Copperline/);
  assert.match(page, /Bluebird · Analytics rollout/);
  assert.match(page, /3 of 5 done/); // done or not needed, out of the tasks shown
  assert.match(page, /Done Oct 6/);
  assert.match(page, /Due Oct 14/); // Train client champions: Oct 5 + 9, owner Maya
  assert.match(page, /· Maya/);
});

test('create, replace and revoke: one active link, one event each, the token never in the log', () => {
  const { db, clock } = seededDb();
  const sam = byEmail(db, 'sam');
  const ana = byEmail(db, 'ana');
  const bb = project(db, 'Bluebird');

  const first = links.createLink(db, clock, sam, bb.id);
  assert.match(first.token, /^[A-Za-z0-9_-]{43}$/); // 256 random bits, base64url
  assert.equal(Buffer.from(first.token, 'base64url').length, 32);
  assert.ok(links.publicView(db, clock, first.token));

  const before = snapshot(db);
  refused(() => links.createLink(db, clock, sam, bb.id), 409, /already has a client link/);
  assert.equal(snapshot(db), before);

  // An admin who isn't the owner can replace it: one link_created event recording the old link.
  const second = links.replaceLink(db, clock, ana, bb.id);
  assert.notEqual(second.token, first.token);
  assert.equal(links.publicView(db, clock, first.token), null);
  assert.ok(links.publicView(db, clock, second.token));
  const created = events(db, bb.id, 'link_created');
  assert.equal(created.length, 2);
  assert.deepEqual(JSON.parse(created[1].data), { link_id: second.id, replaced_link_id: first.id });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM client_link WHERE project_id = ? AND revoked_at IS NULL').get(bb.id).n, 1);

  links.revokeLink(db, clock, sam, bb.id);
  assert.equal(links.publicView(db, clock, second.token), null);
  assert.equal(events(db, bb.id, 'link_revoked').length, 1);
  const none = snapshot(db);
  refused(() => links.revokeLink(db, clock, sam, bb.id), 409, /no client link to revoke/);
  refused(() => links.replaceLink(db, clock, sam, bb.id), 409, /no client link to replace/);
  assert.equal(snapshot(db), none);

  // A new link works; the old ones stay inactive.
  const third = links.createLink(db, clock, sam, bb.id);
  assert.ok(links.publicView(db, clock, third.token));
  assert.equal(links.publicView(db, clock, first.token), null);
  assert.equal(links.publicView(db, clock, second.token), null);

  // Tokens never reach the activity log or the outbox.
  const logged = JSON.stringify(db.prepare('SELECT * FROM event').all()) + JSON.stringify(db.prepare('SELECT * FROM notification').all());
  for (const t of [first.token, second.token, third.token]) assert.ok(!logged.includes(t));
});

test('only the project owner and admins can manage the link; refusals change nothing', () => {
  const { db, clock } = seededDb();
  const jo = byEmail(db, 'jo');
  const ben = byEmail(db, 'ben');
  const sam = byEmail(db, 'sam');
  const bb = project(db, 'Bluebird');
  const before = snapshot(db);
  for (const who of [jo, ben]) {
    refused(() => links.createLink(db, clock, who, bb.id), 403);
  }
  assert.equal(snapshot(db), before);
  links.createLink(db, clock, sam, bb.id);
  const after = snapshot(db);
  refused(() => links.replaceLink(db, clock, jo, bb.id), 403);
  refused(() => links.revokeLink(db, clock, ben, bb.id), 403);
  assert.equal(snapshot(db), after);
  refused(() => links.createLink(db, clock, sam, 'no-such-project'), 404);
});

test('cancelled projects and projects live for more than 30 days: links stop working and cannot be created', () => {
  const { db, clock } = seededDb(nyClock('2026-10-13', 10, 0));
  const dana = byEmail(db, 'dana');
  const maya = byEmail(db, 'maya');
  const hs = project(db, 'Harbor Studio');
  const ke = project(db, 'Kestrel');

  // Cancelled: the existing link stops working; creating, replacing and revoking are refused.
  const hsLink = links.createLink(db, clock, maya, hs.id);
  life.cancelProject(db, clock, dana, hs.id, { reason: 'Client churned' });
  assert.equal(links.publicView(db, clock, hsLink.token), null);
  const snap = snapshot(db);
  refused(() => links.createLink(db, clock, dana, hs.id), 409, /cancelled/);
  refused(() => links.replaceLink(db, clock, dana, hs.id), 409, /cancelled/);
  refused(() => links.revokeLink(db, clock, dana, hs.id), 409, /cancelled/);
  assert.equal(snapshot(db), snap);

  // Kestrel went live 4 days ago (Oct 9). Day 30 after go-live still works; day 31 does not.
  const keLink = links.createLink(db, clock, dana, ke.id);
  const v = links.publicView(db, clock, keLink.token);
  assert.equal(v.live_on, '2026-10-09');
  assert.equal(v.closed, 5);
  assert.equal(v.shown, 5);
  const tz = 'America/New_York';
  clock.moveDays(26, tz); // Nov 8 = live + 30
  assert.equal(links.daysSinceLive(ke, clock.today(tz), tz), 30);
  assert.ok(links.publicView(db, clock, keLink.token));
  clock.moveDays(1, tz); // Nov 9 = live + 31
  assert.equal(links.publicView(db, clock, keLink.token), null);
  const snap2 = snapshot(db);
  refused(() => links.createLink(db, clock, dana, ke.id), 409, /more than 30 days/);
  refused(() => links.replaceLink(db, clock, dana, ke.id), 409, /more than 30 days/);
  assert.equal(snapshot(db), snap2);
  // Revoking an expired link of a Live project is allowed (Live allows client-link changes).
  links.revokeLink(db, clock, dana, ke.id);
  clock.moveDays(-27, tz);
  assert.equal(links.publicView(db, clock, keLink.token), null, 'a revoked link stays inactive');
});

test('each successful view sets last_viewed_at; inactive and malformed tokens return nothing', () => {
  const { db, clock } = seededDb();
  const sam = byEmail(db, 'sam');
  const bb = project(db, 'Bluebird');
  const link = links.createLink(db, clock, sam, bb.id);
  assert.equal(links.activeLink(db, bb.id).last_viewed_at, null);
  links.publicView(db, clock, link.token, { recordView: false });
  assert.equal(links.activeLink(db, bb.id).last_viewed_at, null);
  links.publicView(db, clock, link.token);
  assert.equal(links.activeLink(db, bb.id).last_viewed_at, clock.nowIso());
  for (const t of ['', 'short', `${link.token}x`, 'a'.repeat(43), '../../etc/passwd', null, undefined]) {
    assert.equal(links.publicView(db, clock, t), null);
  }
  assert.match(notActivePage('Copperline'), /This link is not active\.[\s\S]*Ask your Copperline contact for a new one\./);
});

test('CSV: the section 10 columns, stored stage and status values, and the seed numbers', () => {
  const { db, clock } = seededDb();
  const tz = 'America/New_York';
  const rows = ps.projectsWithStats(db, clock.today(tz), tz);
  const csv = projectsCsv(rows);
  assert.ok(csv.startsWith('﻿'));
  const lines = csv.slice(1).split('\r\n').filter(Boolean);
  assert.equal(lines[0], CSV_COLUMNS.join(','));
  assert.equal(lines[0], 'client,project,template,stage,status,owner,start_date,live_date,tasks_total,tasks_done,tasks_skipped,tasks_open,overdue,progress_percent,days_in_stage,days_to_live');
  assert.equal(lines.length, 5);
  const rec = Object.fromEntries(lines.slice(1).map((l) => {
    const cells = l.split(',');
    return [cells[0], Object.fromEntries(CSV_COLUMNS.map((c, i) => [c, cells[i]]))];
  }));
  assert.deepEqual(rec.Bluebird, {
    client: 'Bluebird', project: 'Analytics rollout', template: 'Implementation · standard', stage: 'setup', status: 'active', owner: 'Sam Okafor',
    start_date: '2026-10-05', live_date: '', tasks_total: '6', tasks_done: '2', tasks_skipped: '0', tasks_open: '4', overdue: '2',
    progress_percent: '33', days_in_stage: '6', days_to_live: '',
  });
  assert.equal(rec.Kestrel.stage, 'live');
  assert.equal(rec.Kestrel.live_date, '2026-10-09');
  assert.equal(rec.Kestrel.days_to_live, '10');
  assert.equal(rec.Kestrel.progress_percent, '100');
  assert.equal(rec.Northwind.overdue, '2');
  assert.equal(rec['Harbor Studio'].progress_percent, '67');
});

test('CSV cells: RFC 4180 quoting and no spreadsheet formulas from text', () => {
  assert.equal(csvCell('plain'), 'plain');
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell('two\nlines'), '"two\nlines"');
  assert.equal(csvCell(null), '');
  assert.equal(csvCell(0), '0');
  assert.equal(csvCell('=HYPERLINK("x")', { text: true }), '"\'=HYPERLINK(""x"")"');
  assert.equal(csvCell('+1', { text: true }), "'+1");
  assert.equal(csvCell('-5', { text: false }), '-5');
});
