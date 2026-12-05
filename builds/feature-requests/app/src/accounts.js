import { AppError, newId } from './util.js';
import { getSettings, tx } from './db.js';
import { logEvent, actorOf } from './events.js';

// Phase 3: the accounts import (section 9, screen 6: CSV of company, domain, mrr) and
// the revenue behind each post (section 6, R4).
//
// Revenue behind a post = the sum of mrr_cents over DISTINCT accounts with at least one
// vote on it. A customer's account is their current Customer.account_id, matched by
// email domain, so revenue follows the current account and current MRR (section 13).

export const MSG = {
  revenueTeamOnly: 'Only the team can see revenue.',
  accountsTeamOnly: 'Only the team can see accounts.',
  importAdminOnly: 'Only admins can import accounts.',
  editAdminOnly: 'Only admins can change an account.',
  accountNotFound: 'Account not found.',
  emptyCsv: 'Paste or choose a CSV with the columns company, domain, mrr.',
  tooManyRows: 'A CSV can have at most 10,000 accounts.',
  badHeader: 'The header row needs the columns company, domain and mrr.',
  nothingImported: (errors) => `Nothing was imported. ${errors.slice(0, 5).join(' ')}${errors.length > 5 ? ` (${errors.length - 5} more problems.)` : ''}`,
  badMrr: 'Enter the monthly revenue in dollars, like 500 or 1,250.00.',
};

const MAX_ROWS = 10_000;
const MAX_MRR_CENTS = 100_000_000_000; // $1 billion a month: far beyond any real account

// SQL expression for the revenue behind post p (alias "p").
export const REVENUE_SQL = `(SELECT COALESCE(SUM(a.mrr_cents), 0) FROM Account a WHERE a.id IN (
  SELECT c.account_id FROM Vote v JOIN Customer c ON c.id = v.customer_id
  WHERE v.post_id = p.id AND c.account_id IS NOT NULL))`;

function requireTeam(viewer, message) {
  if (viewer?.type !== 'team') throw new AppError(!viewer || viewer.type === 'visitor' ? 401 : 403, message);
}

function requireAdmin(viewer, message) {
  if (viewer?.type !== 'team' || viewer.role !== 'admin') {
    throw new AppError(!viewer || viewer.type === 'visitor' ? 401 : 403, message);
  }
}

// ---------- Money ----------

// "$3,600 a month" style: whole dollars without cents, otherwise two decimals.
export function formatMoney(cents) {
  const c = Math.round(Number(cents) || 0);
  const dollars = Math.floor(Math.abs(c) / 100);
  const rest = Math.abs(c) % 100;
  const s = dollars.toLocaleString('en-US') + (rest ? `.${String(rest).padStart(2, '0')}` : '');
  return `${c < 0 ? '-' : ''}$${s}`;
}

export function formatMrr(cents) {
  return `${formatMoney(cents)} a month`;
}

// Parses a dollar amount ("2400", "2,400", "$2,400.50", "300.5") into integer cents,
// without floating point. Returns null when it isn't a valid non-negative amount.
export function parseDollarsToCents(raw) {
  const s = String(raw ?? '').trim().replace(/^\$\s*/, '').replace(/\s*(USD|usd)$/, '');
  const m = s.match(/^(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$/);
  if (!m) return null;
  const whole = Number(m[1].replace(/,/g, ''));
  const frac = m[2] ? Number(m[2].padEnd(2, '0')) : 0;
  const cents = whole * 100 + frac;
  if (!Number.isSafeInteger(cents) || cents > MAX_MRR_CENTS) return null;
  return cents;
}

function parseCents(raw) {
  const s = String(raw ?? '').trim().replace(/,/g, '');
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) && n <= MAX_MRR_CENTS ? n : null;
}

// ---------- CSV ----------

// RFC 4180 style: quoted fields may contain commas, quotes ("") and newlines.
// Returns [{ line, cells }] with the 1-based line each row starts on; blank rows are dropped.
export function parseCsv(text) {
  const src = String(text ?? '').replace(/^﻿/, '');
  const rows = [];
  let cells = [];
  let cell = '';
  let quoted = false;
  let line = 1;
  let rowLine = 1;
  const endRow = () => {
    cells.push(cell);
    if (cells.some((c) => c.trim() !== '')) rows.push({ line: rowLine, cells: cells.map((c) => c.trim()) });
    cells = [];
    cell = '';
  };
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
      } else {
        if (ch === '\n') line++;
        cell += ch;
      }
    } else if (ch === '"' && cell.trim() === '') {
      quoted = true;
      cell = '';
    } else if (ch === ',') {
      cells.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      endRow();
      line++;
      rowLine = line;
    } else {
      cell += ch;
    }
  }
  if (cell !== '' || cells.length) endRow();
  return rows;
}

// "https://www.AcmeBooks.example/about" -> "acmebooks.example"; "@bluebird.example" -> "bluebird.example".
export function normalizeDomain(raw) {
  let d = String(raw ?? '').trim().toLowerCase();
  d = d.replace(/^[a-z]+:\/\//, '').replace(/^.*@/, '').replace(/[/?#].*$/, '').replace(/^www\./, '').replace(/\.$/, '');
  return d;
}

export function isValidDomain(d) {
  return d.length <= 253 && /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(d);
}

const HEADER_ALIASES = {
  company: 'company', company_name: 'company', name: 'company', account: 'company',
  domain: 'domain', email_domain: 'domain', website: 'domain',
  mrr: 'mrr', monthly_revenue: 'mrr', mrr_usd: 'mrr', mrr_dollars: 'mrr',
  mrr_cents: 'mrr_cents',
};

function headerKey(cell) {
  return String(cell).toLowerCase().replace(/\(.*?\)/g, '').trim().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
}

// Validates a whole CSV. Returns { rows: [{line, company, domain, mrr_cents}], errors: [...] }.
// Without a header row the columns are company, domain, mrr (dollars). With a header,
// columns are matched by name; a "mrr_cents" column is read as integer cents.
export function parseAccountsCsv(text, { teamDomain = '' } = {}) {
  const raw = parseCsv(text);
  if (!raw.length) throw new AppError(400, MSG.emptyCsv);
  let cols = { company: 0, domain: 1, mrr: 2 };
  let start = 0;
  const firstKeys = raw[0].cells.map(headerKey);
  if (firstKeys.some((k) => HEADER_ALIASES[k] === 'domain')) {
    cols = {};
    firstKeys.forEach((k, i) => {
      const f = HEADER_ALIASES[k];
      if (f && cols[f] === undefined) cols[f] = i;
    });
    if (cols.company === undefined || cols.domain === undefined || (cols.mrr === undefined && cols.mrr_cents === undefined)) {
      throw new AppError(400, MSG.badHeader);
    }
    start = 1;
  }
  const body = raw.slice(start);
  if (!body.length) throw new AppError(400, MSG.emptyCsv);
  if (body.length > MAX_ROWS) throw new AppError(400, MSG.tooManyRows);
  const width = Math.max(...Object.values(cols)) + 1;
  const rows = [];
  const errors = [];
  const seen = new Map();
  for (const { line, cells } of body) {
    if (cells.length < width) {
      errors.push(`Line ${line}: expected the columns company, domain, mrr.`);
      continue;
    }
    const company = cells[cols.company].replace(/\s+/g, ' ');
    const domain = normalizeDomain(cells[cols.domain]);
    const mrrRaw = cols.mrr_cents !== undefined && cols.mrr === undefined ? cells[cols.mrr_cents] : cells[cols.mrr];
    const mrr = cols.mrr === undefined ? parseCents(mrrRaw) : parseDollarsToCents(mrrRaw);
    const before = errors.length;
    if (!company) errors.push(`Line ${line}: the company name is missing.`);
    else if (company.length > 200) errors.push(`Line ${line}: the company name is longer than 200 characters.`);
    if (!domain) errors.push(`Line ${line}: the domain is missing.`);
    else if (!isValidDomain(domain)) errors.push(`Line ${line}: "${cells[cols.domain]}" isn't a valid domain.`);
    else if (teamDomain && domain === teamDomain) errors.push(`Line ${line}: ${domain} is your team's own domain.`);
    else if (seen.has(domain)) errors.push(`Line ${line}: ${domain} is already on line ${seen.get(domain)}.`);
    if (mrr === null) {
      errors.push(cols.mrr === undefined
        ? `Line ${line}: "${mrrRaw}" isn't a valid mrr_cents; use a whole number of cents.`
        : `Line ${line}: "${mrrRaw}" isn't a valid mrr; use dollars a month, like 2400 or 2,400.00.`);
    }
    if (domain && !seen.has(domain)) seen.set(domain, line);
    if (errors.length === before) rows.push({ line, company, domain, mrr_cents: mrr });
  }
  return { rows, errors };
}

// Re-matches every customer to the account for their email domain (or none).
function rematchCustomers(db) {
  return db.prepare(
    `UPDATE Customer SET account_id = (
       SELECT a.id FROM Account a WHERE a.domain = substr(Customer.email, instr(Customer.email, '@') + 1))
     WHERE account_id IS NOT (
       SELECT a.id FROM Account a WHERE a.domain = substr(Customer.email, instr(Customer.email, '@') + 1))`
  ).run().changes;
}

// Admins only. All or nothing: any invalid row refuses the whole import with the line
// numbers. Rows are matched to existing accounts by domain (updated) or added; accounts
// not in the file are kept. Customers are then matched to accounts by email domain.
export function importAccounts(db, viewer, csv) {
  requireAdmin(viewer, MSG.importAdminOnly);
  const { rows, errors } = parseAccountsCsv(csv, { teamDomain: getSettings(db).company_domain });
  if (errors.length) throw new AppError(400, MSG.nothingImported(errors));
  return tx(db, () => {
    let created = 0;
    let updated = 0;
    let unchanged = 0;
    const get = db.prepare('SELECT * FROM Account WHERE domain = ?');
    const ins = db.prepare('INSERT INTO Account (id, company, domain, mrr_cents) VALUES (?, ?, ?, ?)');
    const upd = db.prepare('UPDATE Account SET company = ?, mrr_cents = ? WHERE id = ?');
    for (const r of rows) {
      const existing = get.get(r.domain);
      if (!existing) {
        ins.run(newId('acc'), r.company, r.domain, r.mrr_cents);
        created++;
      } else if (existing.company !== r.company || existing.mrr_cents !== r.mrr_cents) {
        upd.run(r.company, r.mrr_cents, existing.id);
        updated++;
      } else {
        unchanged++;
      }
    }
    const matched = rematchCustomers(db);
    const result = { rows: rows.length, created, updated, unchanged, customers_matched: matched };
    logEvent(db, actorOf(viewer), 'accounts_imported', result);
    return result;
  });
}

// Admins only: change one account's MRR (dollars, e.g. "500"). Revenue behind every
// post follows immediately because it is computed from current MRR; past emails don't change.
export function setAccountMrr(db, viewer, accountId, { mrr, mrr_cents } = {}) {
  requireAdmin(viewer, MSG.editAdminOnly);
  const cents = mrr_cents !== undefined && mrr === undefined ? parseCents(mrr_cents) : parseDollarsToCents(mrr);
  if (cents === null) throw new AppError(400, MSG.badMrr);
  return tx(db, () => {
    const a = db.prepare('SELECT * FROM Account WHERE id = ?').get(String(accountId ?? ''));
    if (!a) throw new AppError(404, MSG.accountNotFound);
    if (a.mrr_cents !== cents) {
      db.prepare('UPDATE Account SET mrr_cents = ? WHERE id = ?').run(cents, a.id);
      logEvent(db, actorOf(viewer), 'account_mrr_changed', { account_id: a.id, domain: a.domain, from: a.mrr_cents, to: cents });
    }
    return { id: a.id, company: a.company, domain: a.domain, mrr_cents: cents, changed: a.mrr_cents !== cents };
  });
}

export function listAccounts(db, viewer) {
  requireTeam(viewer, MSG.accountsTeamOnly);
  return db.prepare(
    `SELECT a.id, a.company, a.domain, a.mrr_cents,
            (SELECT COUNT(*) FROM Customer c WHERE c.account_id = a.id) AS customers,
            (SELECT COUNT(DISTINCT p.id) FROM Vote v JOIN Customer c ON c.id = v.customer_id
               JOIN Post p ON p.id = v.post_id
             WHERE c.account_id = a.id AND p.merged_into_id IS NULL) AS ideas
     FROM Account a ORDER BY a.mrr_cents DESC, lower(a.company)`
  ).all().map((r) => ({ ...r }));
}

// R4: team only. Revenue behind one post with the accounts it comes from.
export function postRevenue(db, postId, viewer) {
  requireTeam(viewer, MSG.revenueTeamOnly);
  const accounts = db.prepare(
    `SELECT a.id, a.company, a.domain, a.mrr_cents, COUNT(*) AS voters
     FROM Vote v JOIN Customer c ON c.id = v.customer_id JOIN Account a ON a.id = c.account_id
     WHERE v.post_id = ? GROUP BY a.id ORDER BY a.mrr_cents DESC, lower(a.company)`
  ).all(postId).map((r) => ({ ...r }));
  return { mrr_cents: accounts.reduce((s, a) => s + a.mrr_cents, 0), accounts };
}
