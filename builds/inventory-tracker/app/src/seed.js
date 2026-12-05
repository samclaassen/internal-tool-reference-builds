// Section 14 seed data, with every date relative to "today" on the app clock.
import { transaction, recreateBusinessTables } from './db.js';
import { addDaysYmd, dateInZone } from './format.js';

export const SEED_COMPANY = 'Brightside Cleaning Co.';

const PEOPLE = [
  { id: 'per_dana', name: 'Dana Reyes', email: 'dana@brightside.example', role: 'admin', default_location_id: null },
  { id: 'per_marco', name: 'Marco Silva', email: 'marco@brightside.example', role: 'admin', default_location_id: null },
  { id: 'per_priya', name: 'Priya Shah', email: 'priya@brightside.example', role: 'staff', default_location_id: 'loc_van1' },
  { id: 'per_tom', name: 'Tom Bell', email: 'tom@brightside.example', role: 'staff', default_location_id: 'loc_van2' },
];

const LOCATIONS = [
  { id: 'loc_store', name: 'Store room', code: 'STORE' },
  { id: 'loc_van1', name: 'Van 1', code: 'VAN1' },
  { id: 'loc_van2', name: 'Van 2', code: 'VAN2' },
];

const SUPPLIERS = [
  { id: 'sup_proclean', name: 'ProClean Wholesale', email: 'orders@proclean.example', lead_time_days: 5 },
  { id: 'sup_metro', name: 'Metro Paper Co.', email: 'sales@metropaper.example', lead_time_days: 7 },
];

// Final quantities (store, van1, van2) are the section 14 table.
const ITEMS = [
  { id: 'itm_gc32', sku: 'GC-32', name: 'Glass cleaner, 32 oz', barcode: '012345678905', unit: 'bottle', cost: 425, rp: 12, rq: 24, sup: 'sup_proclean', final: [8, 3, 2] },
  { id: 'itm_glm', sku: 'GL-M', name: 'Nitrile gloves, medium, box of 100', unit: 'box', cost: 980, rp: 10, rq: 20, sup: 'sup_proclean', final: [4, 2, 1] },
  { id: 'itm_ds1g', sku: 'DS-1G', name: 'Disinfectant concentrate, 1 gal', unit: 'jug', cost: 2275, rp: 4, rq: 8, sup: 'sup_proclean', final: [6, 1, 1] },
  { id: 'itm_mf24', sku: 'MF-24', name: 'Microfiber cloths, pack of 24', unit: 'pack', cost: 1800, rp: 6, rq: 12, sup: 'sup_proclean', final: [10, 2, 2] },
  { id: 'itm_mh01', sku: 'MH-01', name: 'Mop head', unit: 'each', cost: 750, rp: 10, rq: 20, sup: 'sup_proclean', final: [12, 3, 3] },
  { id: 'itm_vb10', sku: 'VB-10', name: 'Vacuum bags, pack of 10', unit: 'pack', cost: 1420, rp: 4, rq: 8, sup: 'sup_proclean', final: [5, 1, 0] },
  { id: 'itm_tb33', sku: 'TB-33', name: 'Trash bags, 33 gal, case of 250', unit: 'case', cost: 3850, rp: 3, rq: 6, sup: 'sup_metro', final: [5, 1, 0] },
  { id: 'itm_pt12', sku: 'PT-12', name: 'Paper towels, case of 12 rolls', unit: 'case', cost: 3100, rp: 3, rq: 6, sup: 'sup_metro', final: [2, 1, 1] },
];
const LOC_INDEX = { loc_store: 0, loc_van1: 1, loc_van2: 2 };

// "use" movements: [days ago, sku]. Priya at Van 1, Tom at Van 2, over the last 28 days.
// Totals: glass cleaner 18, gloves 9, mop heads 6, disinfectant 5, microfiber 4, vacuum bags 3,
// paper towels 3, trash bags 2.
const USES_VAN1 = [
  [27, 'GC-32', 2], [22, 'GC-32', 1], [18, 'GC-32', 2], [13, 'GC-32', 1], [9, 'GC-32', 1], [4, 'GC-32', 2],
  [25, 'GL-M', 1], [19, 'GL-M', 1], [12, 'GL-M', 2], [6, 'GL-M', 1],
  [24, 'DS-1G', 1], [14, 'DS-1G', 1], [5, 'DS-1G', 1],
  [20, 'MF-24', 1], [7, 'MF-24', 1],
  [26, 'MH-01', 1], [16, 'MH-01', 1], [3, 'MH-01', 1],
  [21, 'VB-10', 1], [10, 'VB-10', 1],
  [6, 'PT-12', 1],
  [2, 'TB-33', 1],
];
const USES_VAN2 = [
  [28, 'GC-32', 2], [23, 'GC-32', 2], [17, 'GC-32', 1], [11, 'GC-32', 2], [5, 'GC-32', 1], [1, 'GC-32', 1],
  [24, 'GL-M', 1], [15, 'GL-M', 1], [8, 'GL-M', 1], [3, 'GL-M', 1],
  [20, 'DS-1G', 1], [6, 'DS-1G', 1],
  [18, 'MF-24', 1], [2, 'MF-24', 1],
  [25, 'MH-01', 1], [12, 'MH-01', 1], [4, 'MH-01', 1],
  [13, 'VB-10', 1],
  [7, 'PT-12', 1], [3, 'PT-12', 1],
  [4, 'TB-33', 1],
];

// After PO-0006 arrived in the Store room, Marco restocked the vans with paper goods (8 days ago).
// Without these moves the Store room could not end at 5 trash bags and 2 paper towels after receiving 6 of each.
const MOVES = [
  [8, 'PT-12', 'loc_van1', 1],
  [8, 'PT-12', 'loc_van2', 3],
  [8, 'TB-33', 'loc_van1', 1],
];

const PO_0006 = { id: 'po_0006', number: 'PO-0006', supplier_id: 'sup_metro', created_by: 'per_dana',
  lines: [{ id: 'pol_0006_tb', sku: 'TB-33', qty: 6, cost: 3850 }, { id: 'pol_0006_pt', sku: 'PT-12', qty: 6, cost: 3100 }] };
const PO_0007 = { id: 'po_0007', number: 'PO-0007', supplier_id: 'sup_proclean', created_by: 'per_marco',
  lines: [{ id: 'pol_0007_gl', sku: 'GL-M', qty: 20, cost: 980 }, { id: 'pol_0007_vb', sku: 'VB-10', qty: 8, cost: 1420 }] };

export function seed(db, clock) {
  const now = clock.now();
  const today = dateInZone(now);
  const base = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const DAY = 24 * 60 * 60 * 1000;
  const at = (daysAgo, hour, minute = 0) => new Date(base - daysAgo * DAY + (hour * 60 + minute) * 60 * 1000).toISOString();
  const bySku = Object.fromEntries(ITEMS.map((i) => [i.sku, i]));

  transaction(db, () => {
    const ins = (sql, ...args) => db.prepare(sql).run(...args);
    ins(`INSERT INTO app_setting (key, value) VALUES ('company_name', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`, SEED_COMPANY);
    for (const l of LOCATIONS) ins('INSERT INTO location (id, name, code, active) VALUES (?, ?, ?, 1)', l.id, l.name, l.code);
    for (const p of PEOPLE) {
      ins('INSERT INTO person (id, name, email, role, default_location_id, active) VALUES (?, ?, ?, ?, ?, 1)',
        p.id, p.name, p.email, p.role, p.default_location_id);
    }
    for (const s of SUPPLIERS) ins('INSERT INTO supplier (id, name, email, lead_time_days) VALUES (?, ?, ?, ?)', s.id, s.name, s.email, s.lead_time_days);
    for (const i of ITEMS) {
      ins(`INSERT INTO item (id, sku, name, unit, barcode, photo, unit_cost_cents, reorder_point, reorder_qty, supplier_id, low_alerted, archived)
           VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, 0, 0)`, i.id, i.sku, i.name, i.unit, i.barcode ?? null, i.cost, i.rp, i.rq, i.sup);
    }

    // Purchase orders.
    ins(`INSERT INTO purchase_order (id, number, supplier_id, status, expected_date, sent_at, closed_short, notes, created_by)
         VALUES (?, ?, ?, 'received', ?, ?, 0, NULL, ?)`,
      PO_0006.id, PO_0006.number, PO_0006.supplier_id, addDaysYmd(today, -9), at(16, 15, 10), PO_0006.created_by);
    for (const l of PO_0006.lines) {
      ins('INSERT INTO po_line (id, po_id, item_id, qty_ordered, qty_received, unit_cost_cents) VALUES (?, ?, ?, ?, ?, ?)',
        l.id, PO_0006.id, bySku[l.sku].id, l.qty, l.qty, l.cost);
    }
    ins(`INSERT INTO purchase_order (id, number, supplier_id, status, expected_date, sent_at, closed_short, notes, created_by)
         VALUES (?, ?, ?, 'sent', ?, ?, 0, NULL, ?)`,
      PO_0007.id, PO_0007.number, PO_0007.supplier_id, addDaysYmd(today, 5), at(2, 16, 20), PO_0007.created_by);
    for (const l of PO_0007.lines) {
      ins('INSERT INTO po_line (id, po_id, item_id, qty_ordered, qty_received, unit_cost_cents) VALUES (?, ?, ?, ?, ?, ?)',
        l.id, PO_0007.id, bySku[l.sku].id, l.qty, 0, l.cost);
    }

    // Movements. Opening balances are derived so the final quantities match the table exactly.
    const movements = [];
    const opening = Object.fromEntries(ITEMS.map((i) => [i.sku, [...i.final]]));
    for (const [, sku, qty] of USES_VAN1) opening[sku][1] += qty;
    for (const [, sku, qty] of USES_VAN2) opening[sku][2] += qty;
    for (const l of PO_0006.lines) opening[l.sku][0] -= l.qty;
    for (const [, sku, to, qty] of MOVES) { opening[sku][0] += qty; opening[sku][LOC_INDEX[to]] -= qty; }

    for (const i of ITEMS) {
      LOCATIONS.forEach((loc, idx) => {
        const qty = opening[i.sku][idx];
        if (qty < 0) throw new Error(`Seed bug: negative opening for ${i.sku} at ${loc.code}`);
        movements.push({ at: at(45, 14, 0), sku: i.sku, loc: loc.id, qty, type: 'opening', person: 'per_dana' });
      });
    }
    for (const l of PO_0006.lines) {
      movements.push({ at: at(9, 15, 30), sku: l.sku, loc: 'loc_store', qty: l.qty, type: 'receive', person: 'per_dana', po_line_id: l.id });
    }
    MOVES.forEach(([days, sku, to, qty], n) => {
      const transfer = `trf_seed_${n + 1}`;
      movements.push({ at: at(days, 13, 15), sku, loc: 'loc_store', qty: -qty, type: 'move', person: 'per_marco', transfer_id: transfer });
      movements.push({ at: at(days, 13, 15), sku, loc: to, qty, type: 'move', person: 'per_marco', transfer_id: transfer });
    });
    USES_VAN1.forEach(([days, sku, qty], n) => {
      movements.push({ at: at(days, 16, (n * 7) % 50), sku, loc: 'loc_van1', qty: -qty, type: 'use', person: 'per_priya' });
    });
    USES_VAN2.forEach(([days, sku, qty], n) => {
      movements.push({ at: at(days, 18, (n * 11) % 50), sku, loc: 'loc_van2', qty: -qty, type: 'use', person: 'per_tom' });
    });

    // Insert in time order so ids and rowids read chronologically (stable sort keeps move pairs together).
    movements.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
    const insMove = db.prepare(`INSERT INTO movement (id, at, item_id, location_id, quantity, type, reason, po_line_id, count_id, transfer_id, person_id)
                                VALUES (?, ?, ?, ?, ?, ?, NULL, ?, NULL, ?, ?)`);
    movements.forEach((m, n) => {
      insMove.run(`mov_seed_${String(n + 1).padStart(4, '0')}`, m.at, bySku[m.sku].id, m.loc, m.qty, m.type,
        m.po_line_id ?? null, m.transfer_id ?? null, m.person);
    });

    // R4 state: items low at the end of the history have already been alerted (only nitrile gloves).
    const ev = db.prepare('INSERT INTO event (id, at, actor, type, data) VALUES (?, ?, ?, ?, ?)');
    let evn = 0;
    const event = (when, actor, type, data) => ev.run(`evt_seed_${String(++evn).padStart(4, '0')}`, when, actor, type, JSON.stringify(data));
    event(at(45, 14, 0), 'per_dana', 'seed.opening_balances', { note: 'Opening balances recorded for every item and location.' });
    event(at(16, 15, 10), 'per_dana', 'po.sent', { po_id: PO_0006.id, number: PO_0006.number });
    event(at(9, 15, 30), 'per_dana', 'po.received', { po_id: PO_0006.id, number: PO_0006.number, location_id: 'loc_store' });
    event(at(2, 16, 20), 'per_marco', 'po.sent', { po_id: PO_0007.id, number: PO_0007.number });
    for (const i of ITEMS) {
      // Walk the history to find when the item first became low.
      let total = 0;
      let lowAt = null;
      for (const m of movements.filter((x) => x.sku === i.sku)) {
        total += m.qty;
        if (total <= i.rp && !lowAt) lowAt = m.at;
        if (total > i.rp) lowAt = null;
      }
      const finalTotal = i.final.reduce((a, b) => a + b, 0);
      if (finalTotal <= i.rp) {
        db.prepare('UPDATE item SET low_alerted = 1 WHERE id = ?').run(i.id);
        event(lowAt, null, 'item.low_alerted', { item_id: i.id, total: finalTotal, reorder_point: i.rp, note: 'Low stock email sent to every admin (seed history).' });
      }
    }
  });
}

/** Development reset: wipe all business data, set the clock back to real time, load the seed. */
export function resetToSeed(db, clock, photoStore) {
  clock.reset();
  recreateBusinessTables(db);
  if (photoStore) photoStore.clear();
  seed(db, clock);
  // Sessions of people who no longer exist end; seeded people keep theirs (seed ids are fixed).
  db.prepare('DELETE FROM session WHERE person_id NOT IN (SELECT id FROM person WHERE active = 1)').run();
}

export function isSeeded(db) {
  return db.prepare('SELECT COUNT(*) AS n FROM person').get().n > 0;
}
