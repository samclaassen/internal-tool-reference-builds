import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, ADMIN, STAFF } from './helpers.js';
import { dateInZone, addDaysYmd } from '../src/format.js';

let ctx;
before(() => { ctx = makeApp(); });
after(() => ctx.cleanup());

const TABLE = {
  'GC-32': { store: 8, van1: 3, van2: 2, total: 13, cost: 425, rp: 12, rq: 24, unit: 'bottle' },
  'GL-M': { store: 4, van1: 2, van2: 1, total: 7, cost: 980, rp: 10, rq: 20, unit: 'box' },
  'DS-1G': { store: 6, van1: 1, van2: 1, total: 8, cost: 2275, rp: 4, rq: 8, unit: 'jug' },
  'MF-24': { store: 10, van1: 2, van2: 2, total: 14, cost: 1800, rp: 6, rq: 12, unit: 'pack' },
  'MH-01': { store: 12, van1: 3, van2: 3, total: 18, cost: 750, rp: 10, rq: 20, unit: 'each' },
  'VB-10': { store: 5, van1: 1, van2: 0, total: 6, cost: 1420, rp: 4, rq: 8, unit: 'pack' },
  'TB-33': { store: 5, van1: 1, van2: 0, total: 6, cost: 3850, rp: 3, rq: 6, unit: 'case' },
  'PT-12': { store: 2, van1: 1, van2: 1, total: 4, cost: 3100, rp: 3, rq: 6, unit: 'case' },
};

test('seed: company, people, locations and suppliers', () => {
  const { db } = ctx.app;
  const people = db.prepare('SELECT name, email, role, default_location_id, active FROM person ORDER BY name').all().map((r) => ({ ...r }));
  assert.deepEqual(people, [
    { name: 'Dana Reyes', email: 'dana@brightside.example', role: 'admin', default_location_id: null, active: 1 },
    { name: 'Marco Silva', email: 'marco@brightside.example', role: 'admin', default_location_id: null, active: 1 },
    { name: 'Priya Shah', email: 'priya@brightside.example', role: 'staff', default_location_id: 'loc_van1', active: 1 },
    { name: 'Tom Bell', email: 'tom@brightside.example', role: 'staff', default_location_id: 'loc_van2', active: 1 },
  ]);
  const locs = db.prepare('SELECT name, code FROM location ORDER BY code').all().map((r) => `${r.name}/${r.code}`);
  assert.deepEqual(locs, ['Store room/STORE', 'Van 1/VAN1', 'Van 2/VAN2']);
  const sups = db.prepare('SELECT name, email, lead_time_days FROM supplier ORDER BY name').all().map((r) => ({ ...r }));
  assert.deepEqual(sups, [
    { name: 'Metro Paper Co.', email: 'sales@metropaper.example', lead_time_days: 7 },
    { name: 'ProClean Wholesale', email: 'orders@proclean.example', lead_time_days: 5 },
  ]);
  assert.equal(db.prepare(`SELECT value FROM app_setting WHERE key = 'company_name'`).get().value, 'Brightside Cleaning Co.');
});

test('seed: quantities per location equal the section 14 table', () => {
  const { domain } = ctx.app;
  const items = domain.listItems(ADMIN, {});
  assert.equal(items.length, 8);
  for (const item of items) {
    const want = TABLE[item.sku];
    assert.ok(want, item.sku);
    const byLoc = Object.fromEntries(domain.quantitiesByLocation(item.id).map((l) => [l.code, l.quantity]));
    assert.deepEqual(byLoc, { STORE: want.store, VAN1: want.van1, VAN2: want.van2 }, item.sku);
    assert.equal(item.on_hand, want.total, item.sku);
    assert.equal(item.unit_cost_cents, want.cost, item.sku);
    assert.equal(item.reorder_point, want.rp);
    assert.equal(item.reorder_qty, want.rq);
    assert.equal(item.unit, want.unit);
  }
  assert.equal(domain.getItem(ADMIN, 'GC-32').barcode, '012345678905');
});

test('seed: stock value by location and in total', () => {
  const rows = ctx.app.db.prepare(`SELECT l.code, SUM(m.quantity * i.unit_cost_cents) AS v FROM movement m
      JOIN item i ON i.id = m.item_id JOIN location l ON l.id = m.location_id GROUP BY l.code`).all();
  const v = Object.fromEntries(rows.map((r) => [r.code, r.v]));
  assert.deepEqual(v, { STORE: 80520, VAN1: 19730, VAN2: 13055 });
  const total = ctx.app.domain.listItems(ADMIN, {}).reduce((a, i) => a + i.value_cents, 0);
  assert.equal(total, 113305);
});

test('seed: only nitrile gloves are low, already alerted, with 20 on order', () => {
  const items = ctx.app.domain.listItems(STAFF, {});
  const low = items.filter((i) => i.low);
  assert.deepEqual(low.map((i) => i.sku), ['GL-M']);
  assert.equal(low[0].on_order, 20);
  assert.equal(low[0].low_alerted, true);
  assert.equal(items.filter((i) => i.low_alerted).length, 1);
  assert.equal(items.find((i) => i.sku === 'VB-10').on_order, 8);
});

test('seed: purchase orders PO-0006 (received) and PO-0007 (sent, nothing received)', () => {
  const { db, clock } = ctx.app;
  const pos = db.prepare(`SELECT po.number, po.status, po.expected_date, po.sent_at, s.name AS supplier, p.name AS creator,
      SUM(l.qty_ordered * l.unit_cost_cents) AS total, SUM(l.qty_received) AS received
      FROM purchase_order po JOIN supplier s ON s.id = po.supplier_id JOIN person p ON p.id = po.created_by
      JOIN po_line l ON l.po_id = po.id GROUP BY po.id ORDER BY po.number`).all();
  assert.equal(pos.length, 2);
  const [p6, p7] = pos;
  assert.equal(p6.number, 'PO-0006'); assert.equal(p6.status, 'received'); assert.equal(p6.supplier, 'Metro Paper Co.');
  assert.equal(p6.total, 41700); assert.equal(p6.received, 12);
  assert.equal(p7.number, 'PO-0007'); assert.equal(p7.status, 'sent'); assert.equal(p7.supplier, 'ProClean Wholesale');
  assert.equal(p7.creator, 'Marco Silva'); assert.equal(p7.total, 30960); assert.equal(p7.received, 0);
  const today = dateInZone(clock.now());
  assert.equal(p7.expected_date, addDaysYmd(today, 5));
  const sentDaysAgo = (clock.now() - new Date(p7.sent_at)) / 86400000;
  assert.ok(sentDaysAgo > 1 && sentDaysAgo <= 3, `PO-0007 sent ${sentDaysAgo} days ago`);
  // PO-0006 receipt: 9 days ago into the Store room.
  const rec = db.prepare(`SELECT m.at, l.code, m.quantity FROM movement m JOIN location l ON l.id = m.location_id WHERE m.type = 'receive'`).all();
  assert.equal(rec.length, 2);
  for (const r of rec) {
    assert.equal(r.code, 'STORE'); assert.equal(r.quantity, 6);
    const d = (clock.now() - new Date(r.at)) / 86400000;
    assert.ok(d > 8 && d <= 10, `received ${d} days ago`);
  }
});

test('seed: movement history (openings 45 days ago, uses by Priya and Tom over the last 28 days)', () => {
  const { db, clock } = ctx.app;
  const now = clock.now();
  const openings = db.prepare(`SELECT at FROM movement WHERE type = 'opening'`).all();
  assert.equal(openings.length, 24, 'one opening balance per item and location');
  for (const o of openings) {
    const d = (now - new Date(o.at)) / 86400000;
    assert.ok(d > 44 && d <= 46);
  }
  const uses = db.prepare(`SELECT i.sku, SUM(-m.quantity) AS used FROM movement m JOIN item i ON i.id = m.item_id
      WHERE m.type = 'use' GROUP BY i.sku`).all();
  assert.deepEqual(Object.fromEntries(uses.map((u) => [u.sku, u.used])),
    { 'DS-1G': 5, 'GC-32': 18, 'GL-M': 9, 'MF-24': 4, 'MH-01': 6, 'PT-12': 3, 'TB-33': 2, 'VB-10': 3 });
  const who = db.prepare(`SELECT DISTINCT l.code, m.person_id FROM movement m JOIN location l ON l.id = m.location_id WHERE m.type = 'use'`).all()
    .map((r) => `${r.code}:${r.person_id}`).sort();
  assert.deepEqual(who, ['VAN1:per_priya', 'VAN2:per_tom']);
  for (const u of db.prepare(`SELECT at FROM movement WHERE type = 'use'`).all()) {
    const d = (now - new Date(u.at)) / 86400000;
    assert.ok(d > 0 && d <= 29, `use ${d} days ago`);
  }
  // Every move has two sides with the same transfer_id that cancel out.
  const moves = db.prepare(`SELECT transfer_id, COUNT(*) AS n, SUM(quantity) AS net FROM movement WHERE type = 'move' GROUP BY transfer_id`).all();
  for (const m of moves) { assert.equal(m.n, 2); assert.equal(m.net, 0); }
  // No movement is in the future.
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM movement WHERE at > ?').get(now.toISOString()).n, 0);
});

test('seed: no location ever goes below zero in the history (R1)', () => {
  const rows = ctx.app.db.prepare('SELECT item_id, location_id, quantity FROM movement ORDER BY at, rowid').all();
  const bal = new Map();
  for (const r of rows) {
    const k = r.item_id + '|' + r.location_id;
    bal.set(k, (bal.get(k) || 0) + r.quantity);
    assert.ok(bal.get(k) >= 0, `negative at ${k}`);
  }
});

test('item page history adds up to the on-hand total (glass cleaner = 13)', () => {
  const data = ctx.app.domain.itemPage(STAFF, 'GC-32');
  assert.equal(data.historySum, 13);
  assert.equal(data.history.at(-1).total_after, 13);
  assert.deepEqual(data.locations.map((l) => [l.name, l.quantity]), [['Store room', 8], ['Van 1', 3], ['Van 2', 2]]);
});
