'use strict';
// R12: CSV import of items (IT admins). Read the CSV, validate every row against the database (preview), then
// import only the ready rows in one transaction. Rows with a holder_email are created checked out to that person.
const { parseCsv, CsvError } = require('./csv');
const { transaction } = require('./db');
const repo = require('./repo');
const { isValidDate } = require('./dates');
const { parseCost } = require('./money');
const { charLength, normalizeEmail, isValidEmail } = require('./validate');

const { UserError } = repo;

// The columns R12 accepts, in the order of the template. type, make and model are required in the header.
const COLUMNS = ['type', 'make', 'model', 'serial_number', 'purchase_date', 'cost', 'supplier', 'warranty_end', 'location', 'holder_email'];
const REQUIRED_COLUMNS = ['type', 'make', 'model'];
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_ROWS = 2000;

// "Serial Number", "serial-number" and "serial_number" all name the same column.
const normalizeHeader = (h) => String(h == null ? '' : h).trim().toLowerCase().replace(/[\s-]+/g, '_');

const joinAnd = (list) => (list.length <= 1 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`);

/** Decodes an uploaded file. Returns { text } or { error }. */
function decodeUpload(buffer) {
  if (!buffer || buffer.length === 0) return { text: '' };
  if (buffer.length > MAX_FILE_BYTES) return { error: 'The file is larger than 1 MB. Split it into smaller files and import them one at a time.' };
  try {
    // fatal: refuse anything that is not valid UTF-8; a UTF-8 byte order mark is dropped.
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(buffer) };
  } catch {
    return { error: 'The file is not UTF-8 text. In your spreadsheet, save it as "CSV UTF-8 (comma delimited)" and try again.' };
  }
}

/**
 * Parses the CSV into the header and data rows. Pure.
 * Returns { errors: string[] (problems with the whole file), columns, ignoredColumns, rows: [{ row, cells, errors }], blankRows }.
 * `row` is the row number in the file (the header is row 1), as a spreadsheet shows it.
 */
function readCsv(text) {
  const out = { errors: [], columns: [], ignoredColumns: [], rows: [], blankRows: 0 };
  if (String(text || '').trim() === '') { out.errors.push('The CSV is empty. Choose a file or paste the rows, starting with the header row.'); return out; }
  if (charLength(String(text)) > MAX_FILE_BYTES) { out.errors.push('The CSV is larger than 1 MB. Split it into smaller files and import them one at a time.'); return out; }
  let records;
  try {
    records = parseCsv(text);
  } catch (err) {
    if (err instanceof CsvError) { out.errors.push(`The CSV could not be read. ${err.message}`); return out; }
    throw err;
  }
  const isBlank = (rec) => rec.every((c) => c.trim() === '');
  let h = 0;
  while (h < records.length && isBlank(records[h])) h += 1;
  if (h >= records.length) { out.errors.push('The CSV is empty. Choose a file or paste the rows, starting with the header row.'); return out; }

  const header = records[h].map(normalizeHeader);
  const index = {};
  header.forEach((name, i) => {
    if (!name) return;
    if (COLUMNS.includes(name)) {
      if (name in index) out.errors.push(`The column ${name} appears twice in the header row.`);
      else index[name] = i;
    } else if (!out.ignoredColumns.includes(name)) out.ignoredColumns.push(name);
  });
  const missing = REQUIRED_COLUMNS.filter((c) => !(c in index));
  if (missing.length) {
    out.errors.push(`The first row must be the header row, with at least the columns type, make and model (missing: ${missing.join(', ')}). Accepted columns: ${COLUMNS.join(', ')}.`);
  }
  out.columns = COLUMNS.filter((c) => c in index);
  if (out.errors.length) return out;

  for (let r = h + 1; r < records.length; r += 1) {
    const rec = records[r];
    if (isBlank(rec)) { out.blankRows += 1; continue; }
    const cells = {};
    for (const c of COLUMNS) cells[c] = c in index && index[c] < rec.length ? rec[index[c]].trim() : '';
    const errors = [];
    const extra = rec.slice(header.length).filter((c) => c.trim() !== '');
    if (extra.length) errors.push(`This row has ${rec.length} values but the header row has ${header.length} columns. Check for an unquoted comma.`);
    out.rows.push({ row: r + 1, cells, errors });
  }
  if (out.rows.length === 0) out.errors.push('The CSV has a header row but no item rows.');
  if (out.rows.length > MAX_ROWS) out.errors.push(`The CSV has ${out.rows.length} item rows. Import at most ${MAX_ROWS.toLocaleString('en-US')} at a time.`);
  return out;
}

/**
 * Validates every row against the database (R6, R4 and R12's errors: unknown type, bad date, duplicate serial,
 * unknown or inactive holder). Reads only. Returns the preview:
 * { fileErrors, columns, ignoredColumns, blankRows, rows: [{ row, cells, status: 'ready'|'error', errors, values,
 *   holder, tag (the tag a ready row will get) }], readyCount, errorCount }.
 */
function buildPreview(db, text) {
  const parsed = readCsv(text);
  const preview = {
    fileErrors: parsed.errors, columns: parsed.columns, ignoredColumns: parsed.ignoredColumns, blankRows: parsed.blankRows,
    rows: [], readyCount: 0, errorCount: 0,
  };
  if (parsed.errors.length) return preview;

  const types = repo.listTypes(db);
  const typeByName = new Map(types.map((t) => [t.name.toLowerCase(), t]));
  const activeTypeNames = types.filter((t) => t.active).map((t) => t.name).join(', ');
  const seenSerials = new Map(); // upper-case serial -> row number of an earlier ready row

  for (const { row, cells: c, errors: rowErrors } of parsed.rows) {
    const errors = [...rowErrors];
    const values = {};

    // Type: one of Admin: Types (case-insensitive), and still in use.
    let type = null;
    if (!c.type) errors.push('Type is required.');
    else {
      type = typeByName.get(c.type.toLowerCase()) || null;
      if (!type) errors.push(`Unknown type "${c.type}". Use one of: ${activeTypeNames}.`);
      else if (!type.active) { errors.push(`The type ${type.name} is no longer in use. Use one of: ${activeTypeNames}.`); type = null; }
    }
    values.type_id = type ? type.id : null;

    const text = (key, label, max, required = false) => {
      const v = c[key];
      if (!v) { if (required) errors.push(`${label} is required.`); return null; }
      if (charLength(v) > max) errors.push(`${label} can be at most ${max} characters.`);
      return v;
    };
    values.make = text('make', 'Make', 60, true);
    values.model = text('model', 'Model', 80, true);
    values.serial_number = text('serial_number', 'Serial number', 80);

    const date = (key, label) => {
      const v = c[key];
      if (!v) return null;
      if (!isValidDate(v)) { errors.push(`Bad date in ${key}: "${v}" is not a real date. Use YYYY-MM-DD, like 2024-03-15.`); return undefined; }
      return v;
    };
    const purchase = date('purchase_date');
    values.purchase_date = purchase === undefined ? null : purchase;

    const cost = parseCost(c.cost);
    if (cost.error) errors.push(`${cost.error} (cost "${c.cost}")`);
    values.cost_cents = cost.error ? null : cost.cents;

    values.supplier = text('supplier', 'Supplier', 80);
    const warranty = date('warranty_end');
    values.warranty_end = warranty === undefined ? null : warranty;
    if (purchase && warranty && warranty < purchase) {
      errors.push(`Warranty end ${warranty} is before the purchase date ${purchase}.`);
    }
    values.location = text('location', 'Location', 80);
    values.notes = null;

    // Holder: an active person (R3). Blank means the item goes into stock.
    let holder = null;
    if (c.holder_email) {
      const email = normalizeEmail(c.holder_email);
      const person = isValidEmail(email) ? repo.findPersonByEmail(db, email) : null;
      if (!person) errors.push(`Unknown holder ${c.holder_email}: nobody on People has this email.`);
      else if (!person.active) errors.push(`Holder ${person.email} (${person.name}) is inactive. Only active people can receive items.`);
      else holder = person;
    }

    // R4: unique among items that are not retired, and among the earlier ready rows of this file.
    if (values.serial_number) {
      const clash = repo.serialClash(db, values.serial_number);
      const key = values.serial_number.toUpperCase();
      if (clash) errors.push(`Serial ${values.serial_number} is already on ${clash.tag}.`);
      else if (seenSerials.has(key)) errors.push(`Serial ${values.serial_number} is also on row ${seenSerials.get(key)} of this file.`);
    }

    const status = errors.length ? 'error' : 'ready';
    if (status === 'ready' && values.serial_number) seenSerials.set(values.serial_number.toUpperCase(), row);
    preview.rows.push({ row, cells: c, status, errors, values, holder, tag: null });
  }

  const ready = preview.rows.filter((r) => r.status === 'ready');
  const tags = repo.peekNextTags(db, ready.length);
  ready.forEach((r, i) => { r.tag = tags[i]; });
  preview.readyCount = ready.length;
  preview.errorCount = preview.rows.length - ready.length;
  return preview;
}

/** The row numbers that are ready, as the confirm form carries them ("2,5,6"). */
const readyKey = (preview) => preview.rows.filter((r) => r.status === 'ready').map((r) => r.row).join(',');

/**
 * Imports the ready rows in one transaction (R12). The CSV is validated again inside the transaction; if the
 * ready rows differ from the preview the person confirmed (expectReady), nothing is imported.
 * Each item gets the next tag (R1) and an `imported` event; rows with a holder are created assigned, with an
 * open Assignment from now and a `checked_out` event. Returns { batchId, items: [{ tag, row, holder }], errorCount, message }.
 */
function importCsv(db, text, { actor, at, expectReady = null, sourceName = '' }) {
  return transaction(db, () => {
    const preview = buildPreview(db, text);
    if (preview.fileErrors.length) throw new UserError(preview.fileErrors);
    const ready = preview.rows.filter((r) => r.status === 'ready');
    if (expectReady != null && readyKey(preview) !== expectReady) {
      const err = new UserError('Something changed since the preview (for example, an item with one of these serial numbers was added). Nothing was imported. Check the new preview and confirm again.', { status: 409 });
      err.preview = preview;
      throw err;
    }
    if (ready.length === 0) {
      const err = new UserError('Nothing to import: no row is ready. Fix the rows with errors and preview again.', { status: 409 });
      err.preview = preview;
      throw err;
    }
    const batchId = repo.newId('imp');
    const items = [];
    for (const r of ready) {
      const { id, tag } = repo.insertNewItem(db, r.values, { at, status: r.holder ? 'assigned' : 'in_stock', holderId: r.holder ? r.holder.id : null });
      repo.writeEvent(db, {
        itemId: id, actorId: actor.id, type: 'imported', at,
        data: {
          ...repo.itemEventData(tag, r.values), batch_id: batchId, row: r.row, source: sourceName || null,
          holder_email: r.holder ? r.holder.email : null, rows_ready: ready.length, rows_with_errors: preview.errorCount,
        },
      });
      if (r.holder) {
        const asgId = repo.newId('asg');
        db.prepare(`INSERT INTO assignment (id, item_id, person_id, checked_out_at, checked_out_by, condition_out)
          VALUES (?, ?, ?, ?, ?, NULL)`).run(asgId, id, r.holder.id, at, actor.id);
        repo.writeEvent(db, {
          itemId: id, actorId: actor.id, type: 'checked_out', at,
          data: { assignment_id: asgId, person_id: r.holder.id, person_name: r.holder.name, condition_out: null, source: 'import', batch_id: batchId },
        });
      }
      items.push({ tag, row: r.row, holder: r.holder ? r.holder.name : null });
    }
    return { batchId, items, errorCount: preview.errorCount, message: importMessage(items.map((i) => i.tag), preview.errorCount) };
  });
}

function importMessage(tags, errorCount) {
  const n = tags.length;
  const list = n <= 10 ? tags.join(', ') : `${tags[0]} to ${tags[n - 1]}`;
  const errs = errorCount ? ` ${errorCount} row${errorCount === 1 ? '' : 's'} with errors ${errorCount === 1 ? 'was' : 'were'} not imported.` : '';
  return `Imported ${n} item${n === 1 ? '' : 's'}: ${list}.${errs}`;
}

/** One import, read back from its `imported` events. */
function getImportBatch(db, batchId) {
  const events = db.prepare(`SELECT e.*, p.name AS actor_name FROM event e LEFT JOIN person p ON p.id = e.actor_id
    WHERE e.type = 'imported' AND json_extract(e.data, '$.batch_id') = ? ORDER BY json_extract(e.data, '$.row')`).all(batchId)
    .map((e) => ({ ...e, data: JSON.parse(e.data) }));
  if (!events.length) return null;
  const items = events.map((e) => ({ ...repo.getItemByTag(db, e.data.tag), row: e.data.row }));
  const first = events[0];
  return {
    id: batchId, at: first.created_at, actorName: first.actor_name, source: first.data.source,
    errorCount: first.data.rows_with_errors || 0, items,
    message: importMessage(items.map((i) => i.tag), first.data.rows_with_errors || 0),
  };
}

module.exports = {
  COLUMNS, REQUIRED_COLUMNS, MAX_FILE_BYTES, MAX_ROWS, normalizeHeader, decodeUpload, readCsv, buildPreview, readyKey,
  importCsv, getImportBatch, importMessage,
};
