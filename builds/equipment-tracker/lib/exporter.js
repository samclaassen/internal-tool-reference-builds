'use strict';
// Section 12: CSV exports for IT admins (what an auditor or insurer asks for).
// Items: every item field plus the holder's name and email and the warranty state (R7, as of today).
// Assignments: every period an item was held (tag, person, checked out, checked in, conditions).
const { toCsv, spreadsheetSafe: t } = require('./csv');
const { warrantyState, WARRANTY_STATES } = require('./warranty');
const repo = require('./repo');
const { COLUMNS: IMPORT_COLUMNS } = require('./importer');

const ITEM_COLUMNS = ['tag', 'type', 'make', 'model', 'serial_number', 'purchase_date', 'cost', 'supplier', 'warranty_end',
  'warranty_state', 'status', 'holder_name', 'holder_email', 'location', 'notes', 'retire_reason', 'created_at', 'version'];

const ASSIGNMENT_COLUMNS = ['tag', 'make', 'model', 'person_name', 'person_email', 'checked_out_at', 'checked_out_by',
  'condition_out', 'checked_in_at', 'checked_in_by', 'condition_in'];

// Excel needs the byte order mark to read the file as UTF-8.
const BOM = '﻿';

// 239900 -> "2399.00" (plain dollars, so the file sorts and sums in a spreadsheet and imports back as a cost).
const dollars = (cents) => (cents == null ? '' : `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`);

function itemsCsv(db, { today, noticeDays }) {
  const rows = repo.listItems(db).map((i) => [
    i.tag, t(i.type_name), t(i.make), t(i.model), t(i.serial_number), i.purchase_date || '', dollars(i.cost_cents),
    t(i.supplier), i.warranty_end || '', WARRANTY_STATES[warrantyState(i.warranty_end, today, noticeDays).state],
    i.status, t(i.status === 'assigned' ? i.holder_name : ''), i.status === 'assigned' ? (i.holder_email || '') : '',
    t(i.location), t(i.notes), t(i.retire_reason), i.created_at, i.version,
  ]);
  return BOM + toCsv([ITEM_COLUMNS, ...rows]);
}

function assignmentsCsv(db) {
  const rows = db.prepare(`SELECT a.*, i.tag, i.make, i.model, p.name AS person_name, p.email AS person_email,
      ob.name AS out_by, ib.name AS in_by
    FROM assignment a JOIN item i ON i.id = a.item_id JOIN person p ON p.id = a.person_id
    LEFT JOIN person ob ON ob.id = a.checked_out_by LEFT JOIN person ib ON ib.id = a.checked_in_by
    ORDER BY i.tag, a.checked_out_at, a.rowid`).all().map((a) => [
    a.tag, t(a.make), t(a.model), t(a.person_name), a.person_email, a.checked_out_at, t(a.out_by), t(a.condition_out),
    a.checked_in_at || '', t(a.in_by), t(a.condition_in),
  ]);
  return BOM + toCsv([ASSIGNMENT_COLUMNS, ...rows]);
}

// The import template: just the header row R12 accepts.
const templateCsv = () => BOM + toCsv([IMPORT_COLUMNS]);

module.exports = { itemsCsv, assignmentsCsv, templateCsv, ITEM_COLUMNS, ASSIGNMENT_COLUMNS, dollars };
