'use strict';
// Items screen search and filters (section 9, screen 1).
const { warrantyState } = require('./warranty');

const STATUSES = {
  in_stock: 'In stock',
  assigned: 'Assigned',
  in_repair: 'In repair',
  retired: 'Retired',
  lost: 'Lost',
};

/**
 * rows: items joined with type_name and holder_name.
 * query: { q, type, status, warranty, location } (empty strings mean "any").
 * Search matches tag, make, model ("make model" too), serial number and holder name, case-insensitively.
 */
function filterItems(rows, query, today, noticeDays) {
  const q = String(query.q || '').trim().toLowerCase();
  const { type, status, warranty, location } = query;
  return rows.filter((r) => {
    if (q) {
      const hay = [r.tag, r.make, r.model, `${r.make} ${r.model}`, r.serial_number, r.holder_name]
        .filter(Boolean).map((s) => String(s).toLowerCase());
      if (!hay.some((h) => h.includes(q))) return false;
    }
    if (type && r.type_id !== type) return false;
    if (status && r.status !== status) return false;
    if (warranty && warrantyState(r.warranty_end, today, noticeDays).state !== warranty) return false;
    if (location) {
      if (location === '__none__') { if (r.location) return false; }
      else if ((r.location || '') !== location) return false;
    }
    return true;
  });
}

module.exports = { filterItems, STATUSES };
