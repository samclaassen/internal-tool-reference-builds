// Stock counts (section 9 screen 6) with R7, and the count submitted email (section 10).
//
// R7: anyone signed in starts a count for one location; each line stores the on-hand quantity at that
// moment as `expected`. Counts are blind: presentCount() is the only place a count is shaped for output,
// and it never includes expected quantities (or anything derived from them) for staff, nor for anyone
// while the count is still open. Lines whose item has a movement at that location after the count
// started are flagged "Changed during count" and must be recounted or confirmed by the approver before
// approval. On approval, each line with a difference posts one "count" movement of counted minus the
// current on-hand quantity, so the location ends exactly at the counted quantity.
//
// "After the count started" is measured by movement rowid, not by timestamp: the highest movement rowid
// at the start is stored in the count.started event, and movements are append-only (R2), so every later
// movement has a higher rowid even when it lands in the same millisecond.
import { transaction } from './db.js';
import { AppError, ValidationError, NotFoundError, ForbiddenError, isAdmin, requireAdmin } from './errors.js';
import { newId } from './domain.js';
import { formatMoney, formatDateTime, qtyUnit } from './format.js';

export const COUNT_STATUS_LABELS = { open: 'Open', submitted: 'Submitted', approved: 'Approved', cancelled: 'Cancelled' };
const MAX_QTY = 1_000_000;
const str = (v) => (v === undefined || v === null ? '' : String(v)).trim();

export function createCounts({ db, clock, domain, outbox, appUrl = '' }) {
  const q = (sql) => db.prepare(sql);

  function requireViewer(viewer) {
    if (!viewer) throw new AppError('Sign in first.', { status: 401 });
  }

  function countUrl(number) {
    const p = `/counts/${encodeURIComponent(number)}`;
    return appUrl ? new URL(p, appUrl).toString() : p;
  }

  // ------------------------------------------------------------ reading
  function countRow(ref) {
    const r = str(ref);
    if (!r) return null;
    return q(`SELECT c.*, l.name AS location_name, l.code AS location_code, l.active AS location_active,
                ps.name AS started_by_name, pu.name AS submitted_by_name, pa.name AS approved_by_name
              FROM "count" c JOIN location l ON l.id = c.location_id
              LEFT JOIN person ps ON ps.id = c.started_by
              LEFT JOIN person pu ON pu.id = c.submitted_by
              LEFT JOIN person pa ON pa.id = c.approved_by
              WHERE c.id = ? OR c.number = ? COLLATE NOCASE`).get(r, r.toUpperCase()) || null;
  }

  function mustGet(ref) {
    const c = countRow(ref);
    if (!c) throw new NotFoundError(`There is no count ${str(ref) || '(blank)'}.`);
    return c;
  }

  const maxMovementRowid = () => q('SELECT COALESCE(MAX(rowid), 0) AS n FROM movement').get().n;

  /** The highest movement rowid when the count started (from its count.started event). */
  function startMark(countId) {
    const e = q(`SELECT data FROM event WHERE type = 'count.started' AND json_extract(data, '$.count_id') = ?`).get(countId);
    const mark = e ? JSON.parse(e.data).movement_mark : null;
    return Number.isInteger(mark) ? mark : null;
  }

  /** rowid of the latest movement of this item at the count's location since the count started, or null. */
  function latestChange(count, itemId) {
    const mark = startMark(count.id);
    const r = mark !== null
      ? q(`SELECT MAX(rowid) AS r FROM movement WHERE item_id = ? AND location_id = ? AND rowid > ?
             AND (count_id IS NULL OR count_id <> ?)`).get(itemId, count.location_id, mark, count.id)
      : q(`SELECT MAX(rowid) AS r FROM movement WHERE item_id = ? AND location_id = ? AND at > ?
             AND (count_id IS NULL OR count_id <> ?)`).get(itemId, count.location_id, count.started_at, count.id);
    return r && r.r !== null ? r.r : null;
  }

  /** On hand at the location as it was when the count started (used for lines added later). */
  function onHandAtStart(count, itemId) {
    const mark = startMark(count.id);
    return q(`SELECT COALESCE(SUM(quantity), 0) AS n FROM movement WHERE item_id = ? AND location_id = ? AND rowid <= ?`)
      .get(itemId, count.location_id, mark ?? maxMovementRowid()).n;
  }

  const onHandAt = (itemId, locationId) =>
    q('SELECT COALESCE(SUM(quantity), 0) AS n FROM movement WHERE item_id = ? AND location_id = ?').get(itemId, locationId).n;

  /** R7: flag lines whose item moved at the location after the count started. Flags never clear. */
  function refreshFlags(count) {
    if (!['open', 'submitted'].includes(count.status)) return;
    const lines = q('SELECT item_id FROM count_line WHERE count_id = ? AND changed_during_count = 0').all(count.id);
    for (const l of lines) {
      if (latestChange(count, l.item_id) !== null) {
        q('UPDATE count_line SET changed_during_count = 1 WHERE count_id = ? AND item_id = ?').run(count.id, l.item_id);
      }
    }
  }

  function lineRows(count) {
    return q(`SELECT cl.*, i.sku, i.name, i.unit, i.unit_cost_cents, i.archived,
                COALESCE((SELECT SUM(m.quantity) FROM movement m WHERE m.item_id = cl.item_id AND m.location_id = ?), 0) AS on_hand_now,
                (SELECT SUM(m.quantity) FROM movement m WHERE m.count_id = cl.count_id AND m.item_id = cl.item_id AND m.type = 'count') AS posted
              FROM count_line cl JOIN item i ON i.id = cl.item_id
              WHERE cl.count_id = ? ORDER BY i.name COLLATE NOCASE`).all(count.location_id, count.id);
  }

  /** The approver's latest recount or confirmation of a line, and whether it covers every change so far. */
  function resolution(count, line) {
    if (!line.changed_during_count) return null;
    const e = q(`SELECT e.type, e.at, e.data, p.name AS actor_name FROM event e LEFT JOIN person p ON p.id = e.actor
                 WHERE e.type IN ('count.line_confirmed', 'count.line_recounted')
                   AND json_extract(e.data, '$.count_id') = ? AND json_extract(e.data, '$.item_id') = ?
                 ORDER BY e.rowid DESC LIMIT 1`).get(count.id, line.item_id);
    const latest = latestChange(count, line.item_id);
    if (!e) return { resolved: false, kind: null };
    const d = JSON.parse(e.data);
    return {
      resolved: latest === null || d.mark >= latest,
      kind: e.type === 'count.line_confirmed' ? 'confirmed' : 'recounted',
      by: e.actor_name, at: e.at, counted: d.counted,
    };
  }

  /**
   * R7 and R9: the only place counts are shaped for output. Expected quantities, on-hand quantities,
   * differences and values are added only for admins, and only once the count has been submitted.
   */
  function presentCount(count, lines, viewer) {
    const admin = isAdmin(viewer);
    const review = admin && count.status !== 'open';
    const out = {
      id: count.id,
      number: count.number,
      location_id: count.location_id,
      location_name: count.location_name,
      location_code: count.location_code,
      status: count.status,
      status_label: COUNT_STATUS_LABELS[count.status],
      started_at: count.started_at,
      started_by: count.started_by,
      started_by_name: count.started_by_name,
      submitted_by_name: count.submitted_by_name,
      approved_by_name: count.approved_by_name,
      lines: lines.map((l) => {
        const line = {
          item_id: l.item_id, sku: l.sku, name: l.name, unit: l.unit,
          counted: l.counted, changed_during_count: !!l.changed_during_count,
        };
        if (review) {
          line.expected = l.expected;
          line.unit_cost_cents = l.unit_cost_cents;
          if (count.status === 'submitted') {
            line.on_hand_now = l.on_hand_now;
            line.difference = l.counted === null ? null : l.counted - l.on_hand_now;
            const r = resolution(count, l);
            if (r) { line.resolved = r.resolved; line.resolution = r; }
          } else if (count.status === 'approved') {
            line.difference = l.posted ?? 0;
          } else {
            line.difference = null;
          }
          line.value_cents = line.difference === null ? null : line.difference * l.unit_cost_cents;
        }
        return line;
      }),
    };
    out.total_lines = out.lines.length;
    out.counted_lines = out.lines.filter((l) => l.counted !== null).length;
    out.flagged = out.lines.filter((l) => l.changed_during_count).length;
    if (review && count.status !== 'cancelled') {
      const diffs = out.lines.filter((l) => l.difference);
      out.differences = diffs.length;
      out.difference_value_cents = diffs.reduce((a, l) => a + l.value_cents, 0);
      if (count.status === 'submitted') {
        out.unresolved = out.lines.filter((l) => l.changed_during_count && !l.resolved).map((l) => l.name);
      }
    }
    return out;
  }

  function getCount(viewer, ref) {
    requireViewer(viewer);
    const count = mustGet(ref);
    if (['open', 'submitted'].includes(count.status)) transaction(db, () => refreshFlags(count));
    return presentCount(count, lineRows(count), viewer);
  }

  function listCounts(viewer) {
    requireViewer(viewer);
    const rows = q(`SELECT c.id FROM "count" c ORDER BY c.number DESC`).all();
    return rows.map((r) => getCount(viewer, r.id));
  }

  /** Data for a count page: the count, items that can still be added, and the person's permissions. */
  function countPage(viewer, ref) {
    const count = getCount(viewer, ref);
    const data = { count };
    if (count.status === 'open') {
      data.addable = q(`SELECT i.id, i.sku, i.name, i.unit FROM item i
                        WHERE i.archived = 0 AND i.id NOT IN (SELECT item_id FROM count_line WHERE count_id = ?)
                        ORDER BY i.name COLLATE NOCASE`).all(count.id);
    }
    data.canCancel = canCancel(viewer, count);
    return data;
  }

  function canCancel(viewer, count) {
    if (!viewer) return false;
    if (count.status === 'open') return isAdmin(viewer) || count.started_by === viewer.id;
    if (count.status === 'submitted') return isAdmin(viewer);
    return false;
  }

  // ------------------------------------------------------------ start (anyone)
  function nextNumber() {
    const max = q(`SELECT MAX(CAST(substr(number, 3) AS INTEGER)) AS n FROM "count" WHERE number LIKE 'C-%'`).get().n || 0;
    return `C-${String(max + 1).padStart(4, '0')}`;
  }

  /** Open or submitted count at a location (only one at a time). */
  function unfinishedAt(locationId) {
    return q(`SELECT number, status FROM "count" WHERE location_id = ? AND status IN ('open', 'submitted') ORDER BY number LIMIT 1`).get(locationId) || null;
  }

  function start(viewer, input = {}) {
    requireViewer(viewer);
    return transaction(db, () => {
      const ref = str(input.location_id ?? input.location);
      if (!ref) throw new ValidationError({ location_id: 'Choose a location to count.' });
      const loc = q('SELECT * FROM location WHERE id = ? OR code = ? COLLATE NOCASE').get(ref, ref.toUpperCase());
      if (!loc) throw new ValidationError({ location_id: 'Choose a location from the list.' });
      if (!loc.active) throw new ValidationError({ location_id: `${loc.name} is inactive; it cannot be counted.` });
      const open = unfinishedAt(loc.id);
      if (open) {
        const err = new AppError(open.status === 'open'
          ? `Count ${open.number} is already open at ${loc.name}. Finish or cancel it before starting another.`
          : `Count ${open.number} at ${loc.name} has been submitted and is waiting for review. Approve or cancel it before starting another.`,
        { status: 409 });
        err.openCount = open.number;
        throw err;
      }
      const id = newId('cnt');
      const number = nextNumber();
      const startedAt = clock.nowIso();
      const mark = maxMovementRowid();
      q(`INSERT INTO "count" (id, number, location_id, status, started_at, started_by, submitted_by, approved_by)
         VALUES (?, ?, ?, 'open', ?, ?, NULL, NULL)`).run(id, number, loc.id, startedAt, viewer.id);
      // One line per active item stocked at this location (any movement there), expected = on hand now.
      const items = q(`SELECT i.id, SUM(m.quantity) AS qty FROM item i JOIN movement m ON m.item_id = i.id AND m.location_id = ?
                       WHERE i.archived = 0 GROUP BY i.id`).all(loc.id);
      const ins = q('INSERT INTO count_line (count_id, item_id, expected, counted, changed_during_count) VALUES (?, ?, ?, NULL, 0)');
      for (const it of items) ins.run(id, it.id, it.qty);
      domain.logEvent(viewer, 'count.started', { count_id: id, number, location_id: loc.id, movement_mark: mark, lines: items.length });
      return getCount(viewer, id);
    });
  }

  // ------------------------------------------------------------ enter quantities (anyone, open counts)
  function parseCounted(v, field, fields, name) {
    const s = str(v);
    if (s === '') return null;
    if (!/^\d+$/.test(s)) { fields[field] = `${name}: enter a whole number (0 or more).`; return undefined; }
    const n = Number(s);
    if (n > MAX_QTY) { fields[field] = `${name}: enter ${MAX_QTY.toLocaleString('en-US')} or less.`; return undefined; }
    return n;
  }

  function openCount(ref, what) {
    const count = mustGet(ref);
    if (count.status !== 'open') {
      throw new AppError(`${count.number} is ${COUNT_STATUS_LABELS[count.status].toLowerCase()}; ${what} only while a count is open.`, { status: 409 });
    }
    return count;
  }

  /**
   * Save counted quantities. input: { lines: { [item_id or SKU]: qty or '' }, orig: { [item_id]: previous } }.
   * When `orig` is given, only lines whose value changed since the form was loaded are written, so two
   * people counting the same location do not overwrite each other. A blank clears the line.
   */
  function saveCounts(viewer, ref, input = {}) {
    requireViewer(viewer);
    return transaction(db, () => {
      const count = openCount(ref, 'quantities can be entered');
      const lines = lineRows(count);
      const given = input.lines && typeof input.lines === 'object' ? input.lines : {};
      const orig = input.orig && typeof input.orig === 'object' ? input.orig : null;
      const fields = {};
      const changes = [];
      for (const l of lines) {
        const key = [l.item_id, l.sku, l.sku.toLowerCase()].find((k) => given[k] !== undefined);
        if (key === undefined) continue;
        const value = given[key];
        if (orig && orig[l.item_id] !== undefined && str(orig[l.item_id]) === str(value)) continue;
        const n = parseCounted(value, `counted_${l.item_id}`, fields, l.name);
        if (n === undefined) continue;
        if (n !== l.counted) changes.push({ item_id: l.item_id, counted: n });
      }
      const unknown = Object.keys(given).filter((k) => !lines.some((l) => l.item_id === k || l.sku.toUpperCase() === k.toUpperCase()));
      if (unknown.length) fields.lines = `Not on ${count.number}: ${unknown.join(', ')}.`;
      if (Object.keys(fields).length) throw new ValidationError(fields);
      const upd = q('UPDATE count_line SET counted = ? WHERE count_id = ? AND item_id = ?');
      for (const c of changes) upd.run(c.counted, count.id, c.item_id);
      if (changes.length) domain.logEvent(viewer, 'count.counted', { count_id: count.id, number: count.number, entries: changes });
      return { saved: changes.length, count: getCount(viewer, count.id) };
    });
  }

  /** Add an item found at the location that is not on the count. Its expected is the on-hand when the count started. */
  function addItem(viewer, ref, input = {}) {
    requireViewer(viewer);
    return transaction(db, () => {
      const count = openCount(ref, 'items can be added');
      const r = str(input.item_id ?? input.item ?? input.sku);
      const item = r ? q('SELECT * FROM item WHERE id = ? OR sku = ? COLLATE NOCASE').get(r, r.toUpperCase()) : null;
      if (!item) throw new ValidationError({ item_id: 'Choose an item.' });
      if (item.archived) throw new ValidationError({ item_id: `${item.name} is archived; restore it before counting it.` });
      if (q('SELECT 1 FROM count_line WHERE count_id = ? AND item_id = ?').get(count.id, item.id)) {
        throw new ValidationError({ item_id: `${item.name} is already on ${count.number}.` });
      }
      const fields = {};
      const counted = parseCounted(input.counted, 'counted', fields, item.name);
      if (Object.keys(fields).length) throw new ValidationError(fields);
      q('INSERT INTO count_line (count_id, item_id, expected, counted, changed_during_count) VALUES (?, ?, ?, ?, 0)')
        .run(count.id, item.id, onHandAtStart(count, item.id), counted ?? null);
      refreshFlags(count);
      domain.logEvent(viewer, 'count.item_added', { count_id: count.id, number: count.number, item_id: item.id, counted: counted ?? null });
      return getCount(viewer, count.id);
    });
  }

  // ------------------------------------------------------------ submit (anyone) and the email
  function submittedEmail(count, presented, submitter) {
    const lines = lineRows(count);
    const diffs = lines.filter((l) => l.counted !== null && l.counted !== l.on_hand_now);
    const flagged = lines.filter((l) => l.changed_during_count);
    const n = diffs.length;
    const subject = `Count ${count.number} at ${count.location_name} is ready to review (${n === 0 ? 'no differences' : `${n} ${n === 1 ? 'difference' : 'differences'}`})`;
    const net = diffs.reduce((a, l) => a + (l.counted - l.on_hand_now) * l.unit_cost_cents, 0);
    const sign = (v) => (v > 0 ? `+${v}` : String(v));
    const money = (c) => (c > 0 ? `+${formatMoney(c)}` : formatMoney(c));
    const body = [
      `${submitter.name} submitted count ${count.number} at ${count.location_name}. It is ready to review.`,
      `Started by ${count.started_by_name || 'someone'} on ${formatDateTime(count.started_at)}; ${lines.length} ${lines.length === 1 ? 'line' : 'lines'} counted.`,
      '',
      n === 0 ? 'Every counted quantity matches what is on hand.' : 'Differences (counted minus on hand now):',
      ...diffs.map((l) => `  ${l.sku}  ${l.name}: counted ${l.counted}, on hand ${l.on_hand_now}, difference ${sign(l.counted - l.on_hand_now)} (${money((l.counted - l.on_hand_now) * l.unit_cost_cents)})`),
      n ? `Net value of the differences: ${money(net)} at current unit costs.` : '',
      flagged.length ? '\nChanged during count (stock moved here after the count started; recount or confirm before approving):' : '',
      ...flagged.map((l) => `  ${l.sku}  ${l.name}: counted ${l.counted}`),
      '',
      `Review and approve: ${countUrl(count.number)}`,
    ].filter((s, i, a) => !(s === '' && a[i - 1] === '')).join('\n').replace(/\n{3,}/g, '\n\n');
    return { subject, body, differences: n };
  }

  function submit(viewer, ref, input = {}) {
    requireViewer(viewer);
    // Save what was entered first (its own transaction), so a refusal below keeps the entries.
    if (input.lines) saveCounts(viewer, ref, input);
    const res = transaction(db, () => {
      const count = openCount(ref, 'a count can be submitted');
      const lines = lineRows(count);
      if (!lines.length) throw new AppError(`${count.number} has no lines; add the items you found before submitting.`, { status: 409 });
      const missing = lines.filter((l) => l.counted === null);
      if (missing.length) {
        const fields = Object.fromEntries(missing.map((l) => [`counted_${l.item_id}`, `${l.name}: enter the counted quantity (0 if there are none).`]));
        throw new ValidationError(fields, `Enter a counted quantity for every line before submitting (${missing.length} missing). Enter 0 for items with none here.`);
      }
      refreshFlags(count);
      q(`UPDATE "count" SET status = 'submitted', submitted_by = ? WHERE id = ?`).run(viewer.id, count.id);
      const fresh = countRow(count.id);
      const mail = submittedEmail(fresh, null, viewer);
      const admins = q(`SELECT id, name, email FROM person WHERE role = 'admin' AND active = 1 ORDER BY name`).all();
      const ids = outbox ? admins.map((a) => outbox.enqueue({ kind: 'count_submitted', to: a.email, subject: mail.subject, body: mail.body, data: { count_id: count.id } })) : [];
      domain.logEvent(viewer, 'count.submitted', { count_id: count.id, number: count.number, differences: mail.differences, recipients: admins.map((a) => a.email), notifications: ids });
      return { count: getCount(viewer, count.id), differences: mail.differences, subject: mail.subject, notifications: ids };
    });
    if (outbox) outbox.deliverQueued(); // after commit; a failed email never blocks the action
    return res;
  }

  // ------------------------------------------------------------ review (admins, submitted counts)
  function submittedCount(viewer, ref, what) {
    requireAdmin(viewer, what);
    const count = mustGet(ref);
    if (count.status !== 'submitted') {
      throw new AppError(`${count.number} is ${COUNT_STATUS_LABELS[count.status].toLowerCase()}; only submitted counts can be reviewed.`, { status: 409 });
    }
    return count;
  }

  function lineOf(count, itemRef) {
    const r = str(itemRef);
    const l = lineRows(count).find((x) => x.item_id === r || x.sku.toUpperCase() === r.toUpperCase());
    if (!l) throw new NotFoundError(`That item is not on ${count.number}.`);
    return l;
  }

  /** The approver recounts a line: the new quantity replaces the counted one and covers changes so far. */
  function recount(viewer, ref, itemRef, input = {}) {
    return transaction(db, () => {
      const count = submittedCount(viewer, ref, 'recount lines');
      refreshFlags(count);
      const line = lineOf(count, itemRef);
      const fields = {};
      const n = parseCounted(input.counted, `recount_${line.item_id}`, fields, line.name);
      if (n === null) fields[`recount_${line.item_id}`] = `${line.name}: enter the recounted quantity (0 if there are none).`;
      if (Object.keys(fields).length) throw new ValidationError(fields);
      q('UPDATE count_line SET counted = ? WHERE count_id = ? AND item_id = ?').run(n, count.id, line.item_id);
      domain.logEvent(viewer, 'count.line_recounted', { count_id: count.id, number: count.number, item_id: line.item_id, from: line.counted, counted: n, mark: maxMovementRowid() });
      return getCount(viewer, count.id);
    });
  }

  /** The approver confirms a line changed during the count: its counted quantity stands as of now. */
  function confirm(viewer, ref, itemRef) {
    return transaction(db, () => {
      const count = submittedCount(viewer, ref, 'confirm lines');
      refreshFlags(count);
      const line = lineOf(count, itemRef);
      if (!line.changed_during_count) throw new AppError(`${line.name} did not change during the count, so it needs no confirming.`, { status: 409 });
      domain.logEvent(viewer, 'count.line_confirmed', { count_id: count.id, number: count.number, item_id: line.item_id, counted: line.counted, mark: maxMovementRowid() });
      return getCount(viewer, count.id);
    });
  }

  /**
   * R7 approval: refused while a line changed during the count is not recounted or confirmed (since its
   * latest change). Each line with a difference posts one "count" movement of counted minus on hand now.
   */
  function approve(viewer, ref) {
    const res = transaction(db, () => {
      const count = submittedCount(viewer, ref, 'approve counts');
      refreshFlags(count);
      if (!count.location_active) throw new AppError(`${count.location_name} is inactive; reactivate it before approving ${count.number}.`, { status: 409 });
      const lines = lineRows(count);
      const unresolved = lines.filter((l) => l.changed_during_count && !resolution(count, l).resolved);
      if (unresolved.length) {
        throw new AppError(`Recount or confirm the ${unresolved.length === 1 ? 'line' : 'lines'} changed during the count before approving: ${unresolved.map((l) => l.name).join(', ')}.`, { status: 409 });
      }
      const missing = lines.filter((l) => l.counted === null);
      if (missing.length) throw new AppError(`Every line needs a counted quantity; missing: ${missing.map((l) => l.name).join(', ')}.`, { status: 409 });
      const archived = lines.filter((l) => l.archived && l.counted !== l.on_hand_now);
      if (archived.length) throw new AppError(`${archived.map((l) => l.name).join(', ')} ${archived.length === 1 ? 'is' : 'are'} archived; restore ${archived.length === 1 ? 'it' : 'them'} before approving this count.`, { status: 409 });
      const at = clock.nowIso();
      const ins = q(`INSERT INTO movement (id, at, item_id, location_id, quantity, type, reason, po_line_id, count_id, transfer_id, person_id)
                     VALUES (?, ?, ?, ?, ?, 'count', NULL, NULL, ?, NULL, ?)`);
      const posted = [];
      for (const l of lines) {
        const diff = l.counted - onHandAt(l.item_id, count.location_id);
        if (diff === 0) continue;
        const movId = newId('mov');
        ins.run(movId, at, l.item_id, count.location_id, diff, count.id, viewer.id);
        posted.push({ item_id: l.item_id, sku: l.sku, name: l.name, unit: l.unit, quantity: diff, movement_id: movId });
      }
      q(`UPDATE "count" SET status = 'approved', approved_by = ? WHERE id = ?`).run(viewer.id, count.id);
      for (const p of posted) {
        domain.checkLowStock(p.item_id, { actor: viewer, movementId: p.movement_id, cause: `${viewer.name} approved count ${count.number} at ${count.location_name}: ${p.quantity > 0 ? '+' : ''}${p.quantity} ${p.unit}.` });
      }
      domain.logEvent(viewer, 'count.approved', { count_id: count.id, number: count.number, posted: posted.map(({ item_id, quantity, movement_id }) => ({ item_id, quantity, movement_id })) });
      return { count: getCount(viewer, count.id), posted };
    });
    if (outbox) outbox.deliverQueued();
    return res;
  }

  /** Cancel: admins (open or submitted), or the person who started it while it is open. Nothing is posted. */
  function cancel(viewer, ref, input = {}) {
    requireViewer(viewer);
    return transaction(db, () => {
      const count = mustGet(ref);
      if (!['open', 'submitted'].includes(count.status)) {
        throw new AppError(`${count.number} is ${COUNT_STATUS_LABELS[count.status].toLowerCase()} and cannot be cancelled.`, { status: 409 });
      }
      if (!canCancel(viewer, count)) {
        throw new ForbiddenError(count.status === 'open'
          ? 'Only an admin or the person who started this count can cancel it.'
          : 'Only admins can cancel a submitted count.');
      }
      q(`UPDATE "count" SET status = 'cancelled' WHERE id = ?`).run(count.id);
      domain.logEvent(viewer, 'count.cancelled', { count_id: count.id, number: count.number, was: count.status, reason: str(input.reason).slice(0, 500) || null });
      return getCount(viewer, count.id);
    });
  }

  return {
    listCounts, getCount, countPage, start, saveCounts, addItem, submit, recount, confirm, approve, cancel, unfinishedAt,
  };
}
