'use strict';
// Section 14 seed data. The blueprint's examples assume the seed is loaded on Tue Oct 13, 2026 (T).
// Every date is shifted by (today - Oct 13, 2026) so that T+20, T+153, T-13 etc. hold on any day.
const { addDays, daysBetween, zonedTimeToUtcMs } = require('./dates');

const EXAMPLE_SEED_DAY = '2026-10-13';
const BEN = 'person-ben';

const PEOPLE = [
  { id: 'person-ben', name: 'Ben Cho', email: 'ben@fernway.example', is_it_admin: 1 },
  { id: 'person-dana', name: 'Dana Ruiz', email: 'dana@fernway.example', is_it_admin: 1 },
  { id: 'person-lee', name: 'Lee Park', email: 'lee@fernway.example', is_it_admin: 0 },
  { id: 'person-jo', name: 'Jo Park', email: 'jo@fernway.example', is_it_admin: 0 },
  { id: 'person-sam', name: 'Sam Okafor', email: 'sam@fernway.example', is_it_admin: 0 },
  { id: 'person-maya', name: 'Maya Chen', email: 'maya@fernway.example', is_it_admin: 0 },
  { id: 'person-priya', name: 'Priya Nair', email: 'priya@fernway.example', is_it_admin: 0 },
];

const TYPES = [
  { id: 'type-laptop', name: 'Laptop' },
  { id: 'type-monitor', name: 'Monitor' },
  { id: 'type-phone', name: 'Phone' },
  { id: 'type-accessory', name: 'Accessory' },
  { id: 'type-other', name: 'Other' },
];

// Dates as written in section 14 (on the Oct 13, 2026 example seed day).
const ITEMS = [
  { tag: 'NW-0001', type: 'type-laptop', make: 'Apple', model: 'MacBook Pro 14', serial: 'C02XK1', cost: 239900, purchased: '2023-11-02', warranty: '2026-11-02', status: 'assigned', holder: 'person-lee', since: '2023-11-06' },
  { tag: 'NW-0002', type: 'type-laptop', make: 'Apple', model: 'MacBook Air 13', serial: 'C02YP7', cost: 129900, purchased: '2024-03-15', warranty: '2027-03-15', status: 'assigned', holder: 'person-jo', since: '2024-03-18' },
  { tag: 'NW-0003', type: 'type-monitor', make: 'Dell', model: '27 monitor', serial: 'CN0D27A', cost: 37900, purchased: '2024-03-15', warranty: '2027-03-15', status: 'assigned', holder: 'person-jo', since: '2024-03-18' },
  { tag: 'NW-0004', type: 'type-laptop', make: 'Apple', model: 'MacBook Pro 14', serial: 'C02ZQ3', cost: 239900, purchased: '2026-10-01', warranty: '2029-10-01', status: 'in_stock' },
  { tag: 'NW-0005', type: 'type-phone', make: 'Apple', model: 'iPhone 15', serial: 'F17XR2', cost: 89900, purchased: '2024-09-30', warranty: '2026-09-30', status: 'assigned', holder: 'person-sam', since: '2024-10-02' },
  { tag: 'NW-0006', type: 'type-laptop', make: 'Apple', model: 'MacBook Air 13', serial: 'C02WM8', cost: 129900, purchased: '2024-01-10', warranty: '2027-01-10', status: 'in_repair' },
  { tag: 'NW-0007', type: 'type-laptop', make: 'Lenovo', model: 'ThinkPad X1', serial: 'PF3K9', cost: 145000, purchased: '2021-02-01', warranty: '2024-02-01', status: 'retired', retireReason: 'Battery failure' },
  { tag: 'NW-0008', type: 'type-monitor', make: 'Dell', model: '27 monitor', serial: 'CN0D27B', cost: 37900, purchased: '2024-03-15', warranty: '2027-03-15', status: 'in_stock' },
];

/** Pure: the seed with every date moved relative to `today`. */
function buildSeed(today) {
  const shift = daysBetween(EXAMPLE_SEED_DAY, today);
  const d = (s) => (s ? addDays(s, shift) : null);
  const items = ITEMS.map((it) => ({
    id: 'item-' + it.tag.toLowerCase(),
    tag: it.tag,
    type_id: it.type,
    make: it.make,
    model: it.model,
    serial_number: it.serial,
    purchase_date: d(it.purchased),
    cost_cents: it.cost,
    supplier: null,
    warranty_end: d(it.warranty),
    status: it.status,
    holder_id: it.holder || null,
    location: null,
    notes: null,
    retire_reason: it.retireReason || null,
    since: d(it.since),
  }));
  const assignments = items.filter((i) => i.holder_id).map((i) => ({
    id: 'asg-' + i.tag.toLowerCase(), item_id: i.id, person_id: i.holder_id, out_date: i.since,
    condition_out: null, in_date: null, condition_in: null,
  }));
  // NW-0006: held by Maya Chen from Jan 12, 2024 until sent to repair 5 days before the seed day.
  assignments.push({
    id: 'asg-nw-0006-1', item_id: 'item-nw-0006', person_id: 'person-maya', out_date: d('2024-01-12'),
    condition_out: null, in_date: addDays(today, -5), condition_in: 'Keyboard not responding',
  });
  return {
    settings: {
      company_name: 'Fernway', it_email: 'it@fernway.example', time_zone: 'America/New_York',
      warranty_notice_days: 30, tag_prefix: 'NW-', next_tag_number: 9,
    },
    types: TYPES.map((t) => ({ ...t, active: 1 })),
    people: PEOPLE.map((p) => ({ ...p, active: 1 })),
    items,
    assignments,
    retiredOn: { 'item-nw-0007': d('2024-02-01') },
  };
}

/** Writes the seed into an empty schema. */
function loadSeed(db, today) {
  const seed = buildSeed(today);
  const tz = seed.settings.time_zone;
  const at = (date, hh = 9, mm = 0) => new Date(zonedTimeToUtcMs(date, hh, mm, tz)).toISOString();

  const s = seed.settings;
  db.prepare(`INSERT INTO settings (id, company_name, it_email, time_zone, warranty_notice_days, tag_prefix, next_tag_number)
    VALUES ('settings', ?, ?, ?, ?, ?, ?)`).run(s.company_name, s.it_email, s.time_zone, s.warranty_notice_days, s.tag_prefix, s.next_tag_number);

  const insType = db.prepare('INSERT INTO item_type (id, name, active) VALUES (?, ?, ?)');
  for (const t of seed.types) insType.run(t.id, t.name, t.active);

  const insPerson = db.prepare('INSERT INTO person (id, name, email, is_it_admin, active) VALUES (?, ?, ?, ?, ?)');
  for (const p of seed.people) insPerson.run(p.id, p.name, p.email, p.is_it_admin, p.active);
  const nameOf = Object.fromEntries(seed.people.map((p) => [p.id, p.name]));

  const insItem = db.prepare(`INSERT INTO item (id, tag, type_id, make, model, serial_number, purchase_date, cost_cents,
    supplier, warranty_end, status, holder_id, location, notes, retire_reason, created_at, version)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`);
  const insEvent = db.prepare('INSERT INTO event (id, item_id, actor_id, type, data, created_at) VALUES (?, ?, ?, ?, ?, ?)');
  const events = [];
  const event = (itemId, actor, type, data, createdAt) => events.push([itemId, actor, type, data ? JSON.stringify(data) : null, createdAt]);

  for (const it of seed.items) {
    const createdAt = at(it.purchase_date, 9, 0);
    insItem.run(it.id, it.tag, it.type_id, it.make, it.model, it.serial_number, it.purchase_date, it.cost_cents,
      it.supplier, it.warranty_end, it.status, it.holder_id, it.location, it.notes, it.retire_reason, createdAt);
    event(it.id, null, 'created', { tag: it.tag, source: 'seed' }, createdAt);
  }

  const insAsg = db.prepare(`INSERT INTO assignment (id, item_id, person_id, checked_out_at, checked_out_by, condition_out,
    checked_in_at, checked_in_by, condition_in) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  for (const a of seed.assignments) {
    const outAt = at(a.out_date, 10, 0);
    const inAt = a.in_date ? at(a.in_date, 10, 0) : null;
    insAsg.run(a.id, a.item_id, a.person_id, outAt, BEN, a.condition_out, inAt, inAt ? BEN : null, a.condition_in);
    event(a.item_id, BEN, 'checked_out', { person_id: a.person_id, person_name: nameOf[a.person_id], source: 'seed' }, outAt);
    if (inAt) {
      event(a.item_id, BEN, 'checked_in', { person_id: a.person_id, person_name: nameOf[a.person_id], condition_in: a.condition_in, source: 'seed' }, inAt);
      event(a.item_id, BEN, 'sent_to_repair', { note: a.condition_in, source: 'seed' }, inAt);
    }
  }
  for (const [itemId, date] of Object.entries(seed.retiredOn)) {
    const item = seed.items.find((i) => i.id === itemId);
    event(itemId, BEN, 'retired', { reason: item.retire_reason, source: 'seed' }, at(date, 11, 0));
  }

  events.sort((a, b) => (a[4] < b[4] ? -1 : a[4] > b[4] ? 1 : 0));
  events.forEach((e, i) => insEvent.run(`evt-seed-${String(i + 1).padStart(3, '0')}`, ...e));
  return seed;
}

module.exports = { buildSeed, loadSeed, EXAMPLE_SEED_DAY };
