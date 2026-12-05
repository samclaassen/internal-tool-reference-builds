// Phase 2: feedback lifecycle (section 7), R1 to R5, R13, R15, and the activity log. Service level.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.js';
import {
  buildInboundQuote, parseReceivedAt, parseInboundReceivedAt, validateThemeName, validateQuote, validateDismissReason,
  zonedTimeToUtc, dateInZone, NEEDS_CUSTOMER_TO_LINK, FUTURE_DATE,
} from '../src/rules.js';

const NY = 'America/New_York';
const NOW = new Date('2026-10-28T14:00:00Z'); // 10:00 in New York

const count = (db, sql = 'SELECT COUNT(*) AS n FROM feedback') => db.prepare(sql).get().n;
const events = (db, type) => db.prepare('SELECT * FROM event WHERE type = ? ORDER BY created_at, rowid').all(type)
  .map((e) => ({ ...e, data: e.data ? JSON.parse(e.data) : null }));
const f5 = ({ ids, svc }) => svc.getFeedback(ids.feedback.F5);

// ---------- rules ----------

test('rules: quotes are trimmed and must be 10 to 3,000 characters', () => {
  assert.equal(validateQuote('  Twelve chars  '), 'Twelve chars');
  assert.throws(() => validateQuote('  too short  '), /at least 10 characters/);
  assert.throws(() => validateQuote('x'.repeat(3001)), /at most 3,000/);
  assert.equal(validateQuote('x'.repeat(3000)).length, 3000);
});

test('rules: theme names are 3 to 80 characters after trimming; dismiss reasons 5 to 300', () => {
  assert.equal(validateThemeName('  Dark mode '), 'Dark mode');
  assert.throws(() => validateThemeName(' ab '), /at least 3/);
  assert.throws(() => validateThemeName('x'.repeat(81)), /at most 80/);
  assert.throws(() => validateDismissReason(' no '), /at least 5/);
  assert.throws(() => validateDismissReason('x'.repeat(301)), /at most 300/);
  assert.equal(validateDismissReason('  Spam message '), 'Spam message');
});

test('rules: inbound quote joins subject and text with a blank line, trims and cuts to 3,000', () => {
  assert.equal(buildInboundQuote(' SSO? ', '  Please add Okta.  '), 'SSO?\n\nPlease add Okta.');
  assert.equal(buildInboundQuote('', 'Only the text here'), 'Only the text here');
  assert.equal(buildInboundQuote(undefined, 'Body\r\nline two'), 'Body\nline two');
  const long = buildInboundQuote('Subject', 'y'.repeat(5000));
  assert.equal(long.length, 3000);
  assert.ok(long.startsWith('Subject\n\nyyy'));
});

test('rules: received dates are read in the team time zone and never in the future', () => {
  const opts = { now: NOW, timeZone: NY };
  assert.equal(parseReceivedAt('', opts), NOW.toISOString());
  assert.equal(parseReceivedAt('2026-10-28', opts), NOW.toISOString(), 'today means now');
  assert.equal(parseReceivedAt('2026-10-20', opts), '2026-10-20T04:00:00.000Z', 'midnight in New York (EDT)');
  assert.equal(parseReceivedAt('2026-12-01T09:30', { now: new Date('2027-01-01T00:00:00Z'), timeZone: NY }), '2026-12-01T14:30:00.000Z');
  assert.throws(() => parseReceivedAt('2026-10-29', opts), { message: FUTURE_DATE });
  assert.throws(() => parseReceivedAt('2026-10-28T11:00', opts), { message: FUTURE_DATE });
  assert.throws(() => parseReceivedAt('2026-02-30', opts), /not a date/);
  assert.throws(() => parseReceivedAt('last tuesday', opts), /YYYY-MM-DD/);
  // Late evening in New York is already the next day in UTC: "today" still follows the team time zone.
  const lateNy = new Date('2026-10-29T02:00:00Z'); // 22:00 on Oct 28 in New York
  assert.equal(dateInZone(lateNy, NY), '2026-10-28');
  assert.throws(() => parseReceivedAt('2026-10-29', { now: lateNy, timeZone: NY }), { message: FUTURE_DATE });
  assert.equal(zonedTimeToUtc(2026, 1, 15, 0, 0, NY).toISOString(), '2026-01-15T05:00:00.000Z', 'EST in winter');
});

test('rules: inbound received_at is ISO with a zone, defaults to now, and is never in the future', () => {
  assert.equal(parseInboundReceivedAt(undefined, NOW), NOW.toISOString());
  assert.equal(parseInboundReceivedAt('2026-10-27T09:00:00Z', NOW), '2026-10-27T09:00:00.000Z');
  assert.equal(parseInboundReceivedAt('2026-10-27T09:00:00-04:00', NOW), '2026-10-27T13:00:00.000Z');
  assert.equal(parseInboundReceivedAt('2026-10-28T14:02:00Z', NOW), NOW.toISOString(), 'small clock skew is stored as now');
  assert.throws(() => parseInboundReceivedAt('2026-10-29T00:00:00Z', NOW), /future/);
  assert.throws(() => parseInboundReceivedAt('yesterday', NOW), /ISO timestamp/);
});

// ---------- lists, tabs and filters ----------

test('inbox tabs: seed gives Inbox 1 (Harbor), Needs customer 0, Linked 4, Dismissed 0', () => {
  const { svc } = setup();
  const inbox = svc.listFeedback({ tab: 'inbox' });
  assert.deepEqual(inbox.counts, { inbox: 1, needs_customer: 0, linked: 4, dismissed: 0 });
  assert.equal(inbox.items.length, 1);
  const [h] = inbox.items;
  assert.deepEqual([h.customer_name, h.customer_mrr_cents, h.source, h.from_name], ['Harbor Studio', 49000, 'call', 'Rosa Diaz']);
  assert.equal(svc.listFeedback({ tab: 'linked' }).items.length, 4);
  assert.equal(svc.listFeedback({ tab: 'bogus' }).tab, 'inbox');
});

test('inbox filters combine: Linked + Ticket + "SSO" shows only Priya Shah', () => {
  const { svc, customer } = setup();
  const r = svc.listFeedback({ tab: 'linked', source: 'ticket', q: 'SSO' });
  assert.deepEqual(r.items.map((f) => f.from_name), ['Priya Shah']);
  assert.equal(svc.listFeedback({ tab: 'linked', q: 'sso' }).items.length, 2, 'search is case-insensitive');
  assert.equal(svc.listFeedback({ tab: 'linked', q: 'olsen' }).items.length, 1, 'search covers the customer name');
  assert.equal(svc.listFeedback({ tab: 'linked', q: 'ella@ridgeway' }).items.length, 1, 'search covers the sender email');
  assert.equal(svc.listFeedback({ tab: 'linked', q: 'Tom Becker' }).items.length, 1, 'search covers the sender name');
  assert.equal(svc.listFeedback({ tab: 'linked', customer_id: customer('Acme Corp').id }).items.length, 2);
  assert.equal(svc.listFeedback({ tab: 'linked', customer_id: customer('Acme Corp').id, source: 'call' }).items.length, 1);
  assert.equal(svc.listFeedback({ tab: 'linked', q: '100%' }).items.length, 0, 'LIKE wildcards are matched literally');
  assert.deepEqual(r.counts, { inbox: 0, needs_customer: 0, linked: 1, dismissed: 0 }, 'tab counts follow the filters');
});

// ---------- capture (R4) ----------

test('capture: saves to the Inbox tab with captured_by and a captured event', () => {
  const { db, svc, person, customer } = setup();
  const jo = person('Jo Park');
  const f = svc.captureFeedback(jo, {
    customer_id: customer('Ridgeway').id, source: 'chat', from_name: ' Ella  Brooks ', from_email: 'ELLA@Ridgeway.example',
    quote: '  We would pay more for an audit log.  ', received_at: '2026-10-26',
  });
  assert.equal(f.state, 'inbox');
  assert.equal(f.quote, 'We would pay more for an audit log.');
  assert.equal(f.from_email, 'ella@ridgeway.example');
  assert.equal(f.from_name, 'Ella Brooks');
  assert.equal(f.captured_by, jo.id);
  assert.equal(f.received_at, '2026-10-26T04:00:00.000Z');
  const [ev] = events(db, 'captured').filter((e) => e.feedback_id === f.id);
  assert.equal(ev.actor_id, jo.id);
  assert.equal(ev.data.customer_id, customer('Ridgeway').id);
});

test('capture (R4): each failing check refuses and saves nothing', () => {
  const { db, svc, person, customer, clock } = setup();
  const jo = person('Jo Park');
  const ok = { customer_id: customer('Acme Corp').id, source: 'call', quote: 'A perfectly fine quote.', received_at: '' };
  const before = count(db);
  const beforeEvents = count(db, "SELECT COUNT(*) AS n FROM event WHERE type <> 'customer_changed'");
  const bad = [
    [{ quote: 'Too short' }, /at least 10 characters/],
    [{ quote: '   short    ' }, /at least 10 characters/],
    [{ received_at: '2026-10-29' }, { message: FUTURE_DATE }],
    [{ customer_id: '' }, /Choose the customer/],
    [{ customer_id: 'cus_nope' }, /does not exist/],
    [{ source: 'fax' }, /Choose a source/],
    [{ from_email: 'not-an-email' }, /not a valid email/],
    [{ from_name: 'x'.repeat(101) }, /at most 100/],
  ];
  for (const [patch, re] of bad) {
    assert.throws(() => svc.captureFeedback(jo, { ...ok, ...patch }), re, JSON.stringify(patch));
  }
  // Archived customers cannot receive new captures.
  svc.setCustomerArchived(person('Dana Ruiz'), customer('Olsen & Co').id, true);
  assert.throws(() => svc.captureFeedback(jo, { ...ok, customer_id: customer('Olsen & Co').id }), /Olsen & Co is archived/);
  assert.equal(count(db), before);
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM event WHERE type <> 'customer_changed'"), beforeEvents);
  // Moving the dev clock forward moves "today" too.
  clock.advance(2 * 86400000);
  assert.equal(svc.captureFeedback(jo, { ...ok, received_at: '2026-10-29' }).state, 'inbox');
});

// ---------- R1 and R13 ----------

test('R1: no service edits the quote, sender, source or received date', () => {
  const { svc } = setup();
  const editors = Object.keys(svc).filter((k) => /^(edit|update)(Feedback|Quote)/i.test(k));
  assert.deepEqual(editors, []);
});

test('R13: every feedback action needs a signed-in active person', () => {
  const { svc, ids, customer } = setup();
  const inactive = { id: 'per_x', name: 'Gone', active: false, is_admin: false };
  const calls = [
    (a) => svc.captureFeedback(a, { customer_id: customer('Acme Corp').id, source: 'call', quote: 'A perfectly fine quote.' }),
    (a) => svc.linkFeedback(a, ids.feedback.F5, { new_theme_name: 'Anything here' }),
    (a) => svc.unlinkFeedback(a, ids.feedback.F1),
    (a) => svc.dismissFeedback(a, ids.feedback.F5, { reason: 'Not useful' }),
    (a) => svc.restoreFeedback(a, ids.feedback.F5),
    (a) => svc.assignCustomer(a, ids.feedback.F5, customer('Acme Corp').id),
    (a) => svc.createTheme(a, { name: 'Anything here' }),
  ];
  for (const call of calls) {
    assert.throws(() => call(null), { status: 401 });
    assert.throws(() => call(inactive), { status: 403 });
  }
});

// ---------- link, new themes (R2, R3, R5) ----------

test('link to a new theme typed by name creates it and moves the item to Linked', () => {
  const { db, svc, person, ...rest } = setup();
  const maya = person('Maya Chen');
  const r = svc.linkFeedback(maya, rest.ids.feedback.F5, { new_theme_name: '  Client progress link ', expected_theme_id: '' });
  assert.equal(r.theme.name, 'Client progress link');
  assert.equal(r.createdTheme, true);
  assert.equal(r.feedback.state, 'linked');
  assert.equal(r.feedback.theme_id, r.theme.id);
  assert.equal(svc.listFeedback({ tab: 'linked' }).counts.linked, 5);
  assert.equal(svc.listFeedback({ tab: 'inbox' }).counts.inbox, 0);
  const created = events(db, 'theme_created').at(-1);
  assert.equal(created.theme_id, r.theme.id);
  assert.equal(created.actor_id, maya.id);
  const linked = events(db, 'linked').at(-1);
  assert.deepEqual([linked.feedback_id, linked.theme_id, linked.actor_id], [rest.ids.feedback.F5, r.theme.id, maya.id]);
});

test('R5: a new theme name that matches an existing one (ignoring case and spaces) links to nothing', () => {
  const { db, svc, person, ids } = setup();
  const themesBefore = count(db, 'SELECT COUNT(*) AS n FROM theme');
  for (const name of ['single sign-on', '  SINGLE SIGN-ON  ']) {
    assert.throws(() => svc.linkFeedback(person('Maya Chen'), ids.feedback.F5, { new_theme_name: name }),
      { status: 409, message: 'A theme called Single sign-on already exists.' });
  }
  assert.throws(() => svc.linkFeedback(person('Maya Chen'), ids.feedback.F5, { new_theme_name: 'ab' }), /at least 3/);
  assert.throws(() => svc.createTheme(person('Jo Park'), { name: 'csv EXPORT' }), /A theme called CSV export already exists\./);
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM theme'), themesBefore);
  assert.equal(f5({ ids, svc }).state, 'inbox');
  assert.equal(events(db, 'linked').length, 4, 'only the seed links');
});

test('R2: linking to another theme moves the feedback and never copies it', () => {
  const { db, svc, person, ids } = setup();
  const slack = db.prepare("SELECT id FROM theme WHERE name = 'Slack alerts'").get().id;
  const sso = db.prepare("SELECT id FROM theme WHERE name = 'Single sign-on'").get().id;
  const before = count(db);
  const r = svc.linkFeedback(person('Sam Okafor'), ids.feedback.F2, { theme_id: slack, expected_theme_id: sso });
  assert.equal(r.feedback.theme_id, slack);
  assert.equal(r.fromThemeName, 'Single sign-on');
  assert.equal(count(db), before);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM feedback WHERE theme_id = ?').get(sso).n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM feedback WHERE theme_id = ?').get(slack).n, 2);
  assert.equal(events(db, 'linked').at(-1).data.from_theme_id, sso);
  // Linking to the theme it is already on is refused.
  assert.throws(() => svc.linkFeedback(person('Sam Okafor'), ids.feedback.F2, { theme_id: slack }), /Already linked to Slack alerts by Sam Okafor\./);
});

test('R3: feedback without a customer cannot be linked; assigning a customer fixes it', () => {
  const { db, svc, person, customer } = setup();
  const r = svc.receiveInbound({ external_id: 'x-1', from_email: 'nina@newco.example', text: 'Please add a dark mode option.' });
  const id = r.feedback.id;
  assert.equal(r.feedback.customer_id, null);
  assert.throws(() => svc.linkFeedback(person('Jo Park'), id, { theme_id: db.prepare("SELECT id FROM theme WHERE name = 'CSV export'").get().id }),
    { status: 422, message: NEEDS_CUSTOMER_TO_LINK });
  assert.throws(() => svc.linkFeedback(person('Jo Park'), id, { new_theme_name: 'Dark mode' }), { message: NEEDS_CUSTOMER_TO_LINK });
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM theme WHERE name = 'Dark mode'"), 0, 'no theme is created when the link is refused');
  const assigned = svc.assignCustomer(person('Jo Park'), id, customer('Harbor Studio').id);
  assert.equal(assigned.customer_name, 'Harbor Studio');
  assert.equal(svc.listFeedback({ tab: 'inbox' }).counts.inbox, 2);
  const ev = events(db, 'customer_assigned').at(-1);
  assert.deepEqual([ev.feedback_id, ev.data.customer_id, ev.data.from_customer_id], [id, customer('Harbor Studio').id, null]);
  assert.equal(svc.linkFeedback(person('Jo Park'), id, { new_theme_name: 'Dark mode' }).feedback.state, 'linked');
});

test('assign customer: only while in the inbox, never to an archived customer', () => {
  const { svc, person, customer, ids } = setup();
  const jo = person('Jo Park');
  assert.throws(() => svc.assignCustomer(jo, ids.feedback.F1, customer('Ridgeway').id), /only be assigned while the feedback is in the inbox/);
  const id = svc.receiveInbound({ external_id: 'x-2', from_email: 'a@nowhere.example', text: 'Some feedback text here.' }).feedback.id;
  svc.setCustomerArchived(person('Dana Ruiz'), customer('Ridgeway').id, true);
  assert.throws(() => svc.assignCustomer(jo, id, customer('Ridgeway').id), /Ridgeway is archived/);
  assert.throws(() => svc.assignCustomer(jo, id, ''), /Choose a customer/);
});

test('two people link the same feedback: the second sees "Already linked to CSV export by Jo Park."', () => {
  const { db, svc, person, ids } = setup();
  const csv = db.prepare("SELECT id FROM theme WHERE name = 'CSV export'").get().id;
  const slack = db.prepare("SELECT id FROM theme WHERE name = 'Slack alerts'").get().id;
  // Both loaded the inbox while F5 was unlinked (expected_theme_id '').
  svc.linkFeedback(person('Jo Park'), ids.feedback.F5, { theme_id: csv, expected_theme_id: '' });
  assert.throws(() => svc.linkFeedback(person('Maya Chen'), ids.feedback.F5, { theme_id: slack, expected_theme_id: '' }),
    { status: 409, message: 'Already linked to CSV export by Jo Park.' });
  assert.equal(svc.getFeedback(ids.feedback.F5).theme_id, csv);
  // A stale unlink is refused the same way.
  assert.throws(() => svc.unlinkFeedback(person('Maya Chen'), ids.feedback.F5, { expected_theme_id: '' }), /Already linked to CSV export by Jo Park\./);
});

test('link input: needs a theme or a name, not both; unknown theme refused; dismissed must be restored first', () => {
  const { db, svc, person, ids } = setup();
  const csv = db.prepare("SELECT id FROM theme WHERE name = 'CSV export'").get().id;
  const jo = person('Jo Park');
  assert.throws(() => svc.linkFeedback(jo, ids.feedback.F5, {}), /Choose a theme or type a new theme name/);
  assert.throws(() => svc.linkFeedback(jo, ids.feedback.F5, { theme_id: csv, new_theme_name: 'Other thing' }), /not both/);
  assert.throws(() => svc.linkFeedback(jo, ids.feedback.F5, { theme_id: 'thm_nope' }), /That theme does not exist/);
  assert.throws(() => svc.linkFeedback(jo, 'fb_nope', { theme_id: csv }), { status: 404 });
  svc.dismissFeedback(jo, ids.feedback.F5, { reason: 'Duplicate of a call' });
  assert.throws(() => svc.linkFeedback(jo, ids.feedback.F5, { theme_id: csv }), /Restore it first/);
});

// ---------- unlink, dismiss, restore ----------

test('unlink returns linked feedback to the inbox and clears the theme', () => {
  const { db, svc, person, ids } = setup();
  const r = svc.unlinkFeedback(person('Maya Chen'), ids.feedback.F3);
  assert.equal(r.feedback.state, 'inbox');
  assert.equal(r.feedback.theme_id, null);
  const ev = events(db, 'unlinked').at(-1);
  assert.equal(ev.theme_id, db.prepare("SELECT id FROM theme WHERE name = 'CSV export'").get().id);
  assert.throws(() => svc.unlinkFeedback(person('Maya Chen'), ids.feedback.F3), /not linked/);
});

test('dismiss needs a reason and clears the theme; restore returns it to the Inbox tab with no theme', () => {
  const { db, svc, person, ids } = setup();
  const jo = person('Jo Park');
  const slack = db.prepare("SELECT id FROM theme WHERE name = 'Slack alerts'").get().id;
  for (const reason of [undefined, '', '   ', 'nah']) {
    assert.throws(() => svc.dismissFeedback(jo, ids.feedback.F4, { reason }), /reason/);
  }
  assert.equal(svc.getFeedback(ids.feedback.F4).state, 'linked', 'nothing changed');
  const d = svc.dismissFeedback(jo, ids.feedback.F4, { reason: 'Customer withdrew the request' });
  assert.deepEqual([d.state, d.theme_id, d.dismiss_reason], ['dismissed', null, 'Customer withdrew the request']);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM feedback WHERE theme_id = ?').get(slack).n, 0, 'Slack alerts has no evidence');
  const dev = events(db, 'dismissed').at(-1);
  assert.deepEqual([dev.theme_id, dev.data.from_theme_id, dev.data.reason], [slack, slack, 'Customer withdrew the request']);
  assert.throws(() => svc.dismissFeedback(jo, ids.feedback.F4, { reason: 'Again please' }), /already dismissed/);
  assert.equal(svc.listFeedback({ tab: 'dismissed' }).items.length, 1);

  const r = svc.restoreFeedback(jo, ids.feedback.F4);
  assert.deepEqual([r.state, r.theme_id, r.dismiss_reason], ['inbox', null, null]);
  assert.ok(svc.listFeedback({ tab: 'inbox' }).items.some((f) => f.id === ids.feedback.F4));
  assert.equal(events(db, 'restored').length, 1);
  assert.throws(() => svc.restoreFeedback(jo, ids.feedback.F4), /Only dismissed feedback/);
  // R1: the customer's words survive the round trip unchanged.
  assert.equal(r.quote, 'Would love Slack alerts when a client approves something.');
});

// ---------- R15 and the activity log ----------

test('R15: each successful action writes exactly one event of its type; refused actions write none', () => {
  const { db, svc, person, customer, ids } = setup();
  const jo = person('Jo Park');
  const total = () => count(db, 'SELECT COUNT(*) AS n FROM event');
  const step = (fn, type) => {
    const before = events(db, type).length;
    const all = total();
    fn();
    assert.equal(events(db, type).length, before + 1, type);
    return total() - all;
  };
  assert.equal(step(() => svc.captureFeedback(jo, { customer_id: customer('Acme Corp').id, source: 'other', quote: 'Another quote for the log.' }), 'captured'), 1);
  assert.equal(step(() => svc.receiveInbound({ external_id: 'r15', from_email: 'q@unknown.example', text: 'Inbound for the log.' }), 'inbound_received'), 1);
  const nid = db.prepare("SELECT id FROM feedback WHERE external_id = 'r15'").get().id;
  assert.equal(step(() => svc.assignCustomer(jo, nid, customer('Ridgeway').id), 'customer_assigned'), 1);
  assert.equal(step(() => svc.linkFeedback(jo, nid, { new_theme_name: 'Audit log' }), 'linked'), 2, 'theme_created + linked');
  assert.equal(step(() => svc.unlinkFeedback(jo, nid), 'unlinked'), 1);
  assert.equal(step(() => svc.dismissFeedback(jo, nid, { reason: 'Covered elsewhere' }), 'dismissed'), 1);
  assert.equal(step(() => svc.restoreFeedback(jo, nid), 'restored'), 1);
  const all = total();
  assert.throws(() => svc.dismissFeedback(jo, ids.feedback.F5, { reason: '' }));
  assert.throws(() => svc.linkFeedback(jo, ids.feedback.F5, { new_theme_name: 'Single sign-on' }));
  assert.equal(total(), all);
});

test('activity: newest first, filterable by theme (including feedback moved away from it)', () => {
  const { db, svc, person, ids } = setup();
  const sso = db.prepare("SELECT id FROM theme WHERE name = 'Single sign-on'").get().id;
  const slack = db.prepare("SELECT id FROM theme WHERE name = 'Slack alerts'").get().id;
  svc.linkFeedback(person('Sam Okafor'), ids.feedback.F2, { theme_id: slack });
  const all = svc.listActivity({});
  assert.equal(all.events[0].type, 'linked');
  for (let i = 1; i < all.events.length; i++) assert.ok(all.events[i - 1].created_at >= all.events[i].created_at);
  const ssoOnly = svc.listActivity({ theme_id: sso });
  assert.ok(ssoOnly.events.length > 0);
  assert.ok(ssoOnly.events.every((e) => e.theme_id === sso || (e.data && e.data.from_theme_id === sso)));
  assert.equal(ssoOnly.events[0].type, 'linked', 'the move away from Single sign-on shows on its history');
  assert.ok(!ssoOnly.events.some((e) => e.type === 'customer_changed'));
  assert.equal(svc.listActivity({ theme_id: 'thm_nope' }).events.length, 0);
});
