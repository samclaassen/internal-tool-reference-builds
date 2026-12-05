'use strict';
// Costs are USD stored as integer cents (R6: $0 to $100,000).

const MAX_CENTS = 100000 * 100;
const PLAIN = /^\d+(\.\d{1,2})?$/;
const GROUPED = /^\d{1,3}(,\d{3})+(\.\d{1,2})?$/;

// Returns { cents } (null when blank) or { error }.
function parseCost(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (s === '') return { cents: null };
  const cleaned = s.replace(/^\$\s*/, '');
  if (/^-/.test(cleaned) || /^\$?-/.test(s)) return { error: 'Cost must be between $0 and $100,000.' };
  if (!PLAIN.test(cleaned) && !GROUPED.test(cleaned)) {
    return { error: 'Cost must be an amount in dollars, like 1299 or 1,299.00.' };
  }
  const [whole, frac = ''] = cleaned.replace(/,/g, '').split('.');
  const cents = Number(whole) * 100 + Number((frac + '00').slice(0, 2));
  if (!Number.isSafeInteger(cents) || cents > MAX_CENTS) return { error: 'Cost must be between $0 and $100,000.' };
  return { cents };
}

// $9,053 for whole dollars, $9,053.50 otherwise.
function formatCents(cents) {
  if (cents == null) return '';
  const dollars = Math.floor(cents / 100);
  const rem = cents % 100;
  return '$' + dollars.toLocaleString('en-US') + (rem ? '.' + String(rem).padStart(2, '0') : '');
}

// Value for a cost input field: 2399 or 2399.50
function centsToInput(cents) {
  if (cents == null) return '';
  const dollars = Math.floor(cents / 100);
  const rem = cents % 100;
  return String(dollars) + (rem ? '.' + String(rem).padStart(2, '0') : '');
}

module.exports = { parseCost, formatCents, centsToInput, MAX_CENTS };
