// Pure validation and formatting rules. No database access here, so they are easy to unit test.

export class AppError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

export const ADMIN_ONLY_PAGE = 'Only admins can open this page.';
export const ADMIN_ONLY_ACTION = 'Only admins can do this.';
export const NOT_ON_TEAM = 'Ask an admin to add you.';

const EMAIL_RE = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const DOMAIN_RE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;

export function normalizeEmail(value) {
  return String(value ?? '').trim().toLowerCase();
}

export function isValidEmail(value) {
  const v = normalizeEmail(value);
  return v.length <= 254 && EMAIL_RE.test(v);
}

// ---------- Money ----------

// Parse a dollar amount ("2400", "$2,400", "75.5") into integer cents. Blank means $0.
export function parseDollarsToCents(input) {
  const raw = String(input ?? '').trim();
  if (raw === '') return 0;
  const cleaned = raw.replace(/^\$/, '').replace(/,/g, '').trim();
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) {
    throw new AppError(422, `MRR must be a dollar amount of 0 or more, like 1200 or 75.50 (got "${raw}").`);
  }
  const [whole, frac = ''] = cleaned.split('.');
  const cents = Number(whole) * 100 + Number((frac + '00').slice(0, 2));
  if (!Number.isSafeInteger(cents) || cents > 100_000_000_000) {
    throw new AppError(422, 'MRR is too large.');
  }
  return cents;
}

export function formatCents(cents) {
  const n = Number(cents) || 0;
  const whole = Math.trunc(n / 100);
  const frac = Math.abs(n % 100);
  const wholeStr = whole.toLocaleString('en-US');
  return frac === 0 ? `$${wholeStr}` : `$${wholeStr}.${String(frac).padStart(2, '0')}`;
}

// Cents as a plain dollar string for form fields ("2400" or "75.50").
export function centsToDollarInput(cents) {
  const n = Number(cents) || 0;
  return n % 100 === 0 ? String(n / 100) : (n / 100).toFixed(2);
}

// ---------- Customers ----------

// Normalize a list of domains. Accepts an array or a string separated by semicolons, commas or whitespace.
// Returns { domains, errors }.
export function normalizeDomains(input) {
  const parts = Array.isArray(input) ? input : String(input ?? '').split(/[;,\s]+/);
  const domains = [];
  const errors = [];
  for (let part of parts) {
    part = String(part).trim().toLowerCase();
    if (!part) continue;
    if (part.startsWith('@')) part = part.slice(1);
    if (part.includes('@')) {
      errors.push(`"${part}" is not a domain. Enter a domain without "@", like acme.example.`);
      continue;
    }
    if (!DOMAIN_RE.test(part)) {
      errors.push(`"${part}" is not a valid email domain.`);
      continue;
    }
    if (!domains.includes(part)) domains.push(part);
  }
  return { domains, errors };
}

export function validateCustomerName(name) {
  const v = String(name ?? '').trim().replace(/\s+/g, ' ');
  if (v.length < 1) throw new AppError(422, 'Enter a customer name.');
  if (v.length > 80) throw new AppError(422, 'Customer names can be at most 80 characters.');
  return v;
}

// Validate customer fields without database checks. Returns { name, domains, mrr_cents } or throws.
export function validateCustomerFields({ name, domains, mrr }) {
  const cleanName = validateCustomerName(name);
  const d = normalizeDomains(domains);
  if (d.errors.length) throw new AppError(422, d.errors[0]);
  const mrr_cents = parseDollarsToCents(mrr);
  return { name: cleanName, domains: d.domains, mrr_cents };
}

// ---------- CSV ----------

// RFC 4180-style parser: quoted fields, doubled quotes, CRLF or LF line endings.
export function parseCsv(text) {
  const src = String(text ?? '').replace(/^﻿/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inQuotes) {
      if (c === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
      } else field += c;
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ',') {
      row.push(field); field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(field); field = '';
      rows.push(row); row = [];
    } else field += c;
  }
  if (inQuotes) throw new AppError(422, 'The CSV has a quote that is never closed.');
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  // Drop fully blank lines.
  return rows.filter((r) => r.some((f) => f.trim() !== ''));
}

export const IMPORT_HEADER = ['name', 'domains', 'mrr'];

// Build the import preview. existing = { customers: [{id, name}], domainOwner: Map(domain -> customer name) }.
// Returns { rows: [{ line, name, domains, mrr_cents, status: 'ready'|'error', errors: [] }], readyCount, errorCount }.
export function previewCustomerImport(text, existing) {
  const rows = parseCsv(text);
  if (rows.length === 0) throw new AppError(422, 'The CSV is empty. It needs the header "name,domains,mrr" and at least one row.');
  const header = rows[0].map((h) => h.trim().toLowerCase());
  if (header.length !== 3 || header.some((h, i) => h !== IMPORT_HEADER[i])) {
    throw new AppError(422, 'The first line must be the header "name,domains,mrr".');
  }
  if (rows.length === 1) throw new AppError(422, 'The CSV has a header but no customer rows.');

  const existingNames = new Map(existing.customers.map((c) => [c.name.toLowerCase(), c.name]));
  const seenNames = new Map(); // lowercased name -> line
  const seenDomains = new Map(); // domain -> line
  const out = [];
  for (let i = 1; i < rows.length; i++) {
    const line = i + 1;
    const cells = rows[i];
    const errors = [];
    if (cells.length !== 3) errors.push(`Expected 3 columns (name, domains, mrr) but found ${cells.length}.`);
    const [rawName = '', rawDomains = '', rawMrr = ''] = cells;
    let name = rawName.trim().replace(/\s+/g, ' ');
    try { name = validateCustomerName(rawName); } catch (e) { errors.push(e.message); }
    const d = normalizeDomains(String(rawDomains).split(';'));
    errors.push(...d.errors);
    let mrr_cents = null;
    try { mrr_cents = parseDollarsToCents(rawMrr); } catch (e) { errors.push(e.message); }

    if (name) {
      const key = name.toLowerCase();
      if (existingNames.has(key)) errors.push(`A customer called ${existingNames.get(key)} already exists.`);
      else if (seenNames.has(key)) errors.push(`${name} is also on line ${seenNames.get(key)}.`);
      else seenNames.set(key, line);
    }
    for (const dom of d.domains) {
      if (existing.domainOwner.has(dom)) errors.push(`${dom} already belongs to ${existing.domainOwner.get(dom)}.`);
      else if (seenDomains.has(dom)) errors.push(`${dom} is also on line ${seenDomains.get(dom)}.`);
      else seenDomains.set(dom, line);
    }
    out.push({ line, name, domains: d.domains, mrr_cents, status: errors.length ? 'error' : 'ready', errors });
  }
  return {
    rows: out,
    readyCount: out.filter((r) => r.status === 'ready').length,
    errorCount: out.filter((r) => r.status === 'error').length,
  };
}

// ---------- People ----------

export function validatePersonFields({ name, email }) {
  const cleanName = String(name ?? '').trim().replace(/\s+/g, ' ');
  if (!cleanName) throw new AppError(422, 'Enter a name.');
  if (cleanName.length > 100) throw new AppError(422, 'Names can be at most 100 characters.');
  const cleanEmail = normalizeEmail(email);
  if (!cleanEmail) throw new AppError(422, 'Enter an email address.');
  if (!isValidEmail(cleanEmail)) throw new AppError(422, `${cleanEmail} is not a valid email address.`);
  return { name: cleanName, email: cleanEmail };
}

// ---------- Settings ----------

export const TEMPLATE_PLACEHOLDERS = ['contact_first_name', 'theme_name', 'company_name'];

export function isValidTimeZone(tz) {
  if (!tz || typeof tz !== 'string') return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return Intl.supportedValuesOf('timeZone').includes(tz) || tz === 'UTC';
  } catch {
    return false;
  }
}

export function validateSettingsFields({ company_name, time_zone, follow_up_template }) {
  const company = String(company_name ?? '').trim();
  if (!company) throw new AppError(422, 'Enter the company name.');
  if (company.length > 60) throw new AppError(422, 'The company name can be at most 60 characters.');
  const tz = String(time_zone ?? '').trim() || 'America/New_York';
  if (!isValidTimeZone(tz)) throw new AppError(422, `${tz} is not a time zone. Choose one from the list, like America/New_York.`);
  const template = String(follow_up_template ?? '').replace(/\r\n/g, '\n').trim();
  if (!template) throw new AppError(422, 'Enter the follow-up template.');
  if (template.length > 2000) throw new AppError(422, `The follow-up template can be at most 2,000 characters (it has ${template.length.toLocaleString('en-US')}).`);
  const unknown = [...template.matchAll(/\{([^{}]*)\}/g)].map((m) => m[1]).filter((p) => !TEMPLATE_PLACEHOLDERS.includes(p));
  if (unknown.length) {
    throw new AppError(422, `{${unknown[0]}} is not a placeholder. Use {contact_first_name}, {theme_name} or {company_name}.`);
  }
  return { company_name: company, time_zone: tz, follow_up_template: template };
}

export function renderTemplate(template, values) {
  return String(template).replace(/\{(contact_first_name|theme_name|company_name)\}/g, (_, key) => values[key] ?? '');
}

// ---------- Dates ----------

export function formatDateTime(iso, timeZone) {
  if (!iso) return '';
  return new Intl.DateTimeFormat('en-US', {
    timeZone, month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
  }).format(new Date(iso));
}

export function formatDate(iso, timeZone) {
  if (!iso) return '';
  return new Intl.DateTimeFormat('en-US', { timeZone, month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(iso));
}

export const STATUS_LABELS = {
  under_review: 'Under review',
  planned: 'Planned',
  in_progress: 'In progress',
  shipped: 'Shipped',
  not_planned: 'Not planned',
};

export const SOURCE_LABELS = {
  email: 'Email', call: 'Call', ticket: 'Ticket', chat: 'Chat', in_app: 'In-app', other: 'Other',
};

// ---------- Feedback (Phase 2) ----------

export const SOURCES = ['email', 'call', 'ticket', 'chat', 'in_app', 'other'];
export const INBOUND_SOURCES = ['email', 'ticket'];
export const NEEDS_CUSTOMER_TO_LINK = 'Assign a customer before linking this to a theme.';
export const FUTURE_DATE = "The received date can't be in the future.";
export const QUOTE_MIN = 10;
export const QUOTE_MAX = 3000;

// The customer's words: only line endings are normalised and surrounding whitespace trimmed (R1, R4).
export function normalizeQuote(value) {
  return String(value ?? '').replace(/\r\n?/g, '\n').trim();
}

export function validateQuote(value) {
  const q = normalizeQuote(value);
  if (q.length < QUOTE_MIN) throw new AppError(422, `The quote must be at least ${QUOTE_MIN} characters (it has ${q.length}).`);
  if (q.length > QUOTE_MAX) throw new AppError(422, `The quote can be at most 3,000 characters (it has ${q.length.toLocaleString('en-US')}).`);
  return q;
}

// R5: 3 to 80 characters after trimming surrounding spaces.
export function validateThemeName(value) {
  const name = String(value ?? '').trim();
  if (name.length < 3) throw new AppError(422, 'Theme names need at least 3 characters.');
  if (name.length > 80) throw new AppError(422, `Theme names can be at most 80 characters (this one has ${name.length}).`);
  return name;
}

export function sameThemeName(a, b) {
  return String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();
}

export function validateDismissReason(value) {
  const reason = String(value ?? '').replace(/\r\n?/g, '\n').trim();
  if (reason.length < 5) throw new AppError(422, 'Give a reason for dismissing this feedback (at least 5 characters).');
  if (reason.length > 300) throw new AppError(422, `The reason can be at most 300 characters (it has ${reason.length}).`);
  return reason;
}

export function emailDomain(email) {
  const e = normalizeEmail(email);
  const at = e.lastIndexOf('@');
  return at < 0 ? '' : e.slice(at + 1);
}

// Section 11: subject and text joined by a blank line, trimmed and cut to 3,000 characters.
export function buildInboundQuote(subject, text) {
  const parts = [subject, text].map((p) => String(p ?? '').replace(/\r\n?/g, '\n').trim()).filter(Boolean);
  return parts.join('\n\n').trim().slice(0, QUOTE_MAX).trim();
}

// ---------- Time zones ----------

function zoneOffsetMs(utcMs, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(utcMs));
  const get = (t) => Number(parts.find((p) => p.type === t).value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return asUtc - Math.floor(utcMs / 1000) * 1000;
}

// A wall-clock time in a time zone, as a UTC Date.
export function zonedTimeToUtc(y, mo, d, h, mi, timeZone) {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const first = zoneOffsetMs(guess, timeZone);
  let result = guess - first;
  const second = zoneOffsetMs(result, timeZone);
  if (second !== first) result = guess - second;
  return new Date(result);
}

// The calendar date (YYYY-MM-DD) of an instant in a time zone.
export function dateInZone(date, timeZone) {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

const isRealDate = (y, mo, d) => {
  const t = new Date(Date.UTC(y, mo - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d;
};

// Capture form received date (R4). Accepts YYYY-MM-DD (a day in the team time zone), YYYY-MM-DDTHH:MM
// (a wall-clock time in the team time zone) or a full ISO timestamp. Blank means now. Never in the future.
// A date-only value of today means "now"; an earlier date means the start of that day in the team time zone.
export function parseReceivedAt(input, { now, timeZone }) {
  const raw = String(input ?? '').trim();
  if (!raw) return now.toISOString();
  const today = dateInZone(now, timeZone);
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (m) {
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    if (!isRealDate(y, mo, d)) throw new AppError(422, `${raw} is not a date.`);
    if (raw > today) throw new AppError(422, FUTURE_DATE);
    if (raw === today) return now.toISOString();
    return zonedTimeToUtc(y, mo, d, 0, 0, timeZone).toISOString();
  }
  let when;
  m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})$/.exec(raw);
  if (m) {
    const [y, mo, d, h, mi] = m.slice(1).map(Number);
    if (!isRealDate(y, mo, d) || h > 23 || mi > 59) throw new AppError(422, `${raw} is not a date and time.`);
    when = zonedTimeToUtc(y, mo, d, h, mi, timeZone);
  } else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/i.test(raw)) {
    when = new Date(raw);
  }
  if (!when || Number.isNaN(when.getTime())) throw new AppError(422, 'Enter the received date as YYYY-MM-DD.');
  if (when.getTime() > now.getTime()) throw new AppError(422, FUTURE_DATE);
  return when.toISOString();
}

// Inbound received_at: an ISO timestamp with a zone; default now; never in the future.
// Up to 5 minutes ahead (clock skew between servers) is stored as now; anything later is refused.
export const INBOUND_SKEW_MS = 5 * 60 * 1000;
export function parseInboundReceivedAt(input, now) {
  if (input === undefined || input === null || input === '') return now.toISOString();
  const raw = String(input).trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/i.test(raw) || Number.isNaN(Date.parse(raw))) {
    throw new AppError(422, 'received_at must be an ISO timestamp with a time zone, like 2026-10-28T14:00:00Z.');
  }
  const when = Date.parse(raw);
  if (when > now.getTime() + INBOUND_SKEW_MS) throw new AppError(422, 'received_at cannot be in the future.');
  return new Date(Math.min(when, now.getTime())).toISOString();
}

// ---------- Themes, votes, promotion and status (Phase 3) ----------

export const STATUSES = ['under_review', 'planned', 'in_progress', 'shipped', 'not_planned'];
export const PROMOTION_NOTE = 'Promoted to the roadmap';
export const NEEDS_EVIDENCE_TO_PROMOTE = 'Link at least one piece of feedback before promoting this theme.';
export const THEME_SORTS = ['evidence', 'mrr', 'votes'];
export const THEME_SORT_LABELS = { evidence: 'Evidence', mrr: 'MRR', votes: 'Votes' };
export const THEME_MRR_NOTE = 'MRR counts each account once per theme. Accounts can appear in several themes.';

// R8: a note of 5 to 500 characters after trimming.
export function validateStatusNote(value) {
  const note = String(value ?? '').replace(/\r\n?/g, '\n').trim();
  if (note.length < 5) throw new AppError(422, 'Add a note of at least 5 characters explaining the change.');
  if (note.length > 500) throw new AppError(422, `The note can be at most 500 characters (it has ${note.length}).`);
  return note;
}

export function compareThemeNames(a, b) {
  const x = String(a ?? '').trim().toLowerCase();
  const y = String(b ?? '').trim().toLowerCase();
  if (x < y) return -1;
  if (x > y) return 1;
  return 0;
}

// Section 6 ranking: highest first by the chosen metric; ties sort by theme name A to Z.
// Each theme carries { name, evidence, mrr_cents, votes }. Returns a new array.
export function rankThemes(themes, sort = 'evidence') {
  const key = { evidence: 'evidence', mrr: 'mrr_cents', votes: 'votes' }[sort] ?? 'evidence';
  return [...themes].sort((a, b) => (b[key] - a[key]) || compareThemeNames(a.name, b.name));
}

// ---------- Follow-ups, delete and export (Phase 4) ----------

// "Oct 14": the short date used in R10's refusal message, in the team time zone.
export function formatShortDate(iso, timeZone) {
  if (!iso) return '';
  return new Intl.DateTimeFormat('en-US', { timeZone, month: 'short', day: 'numeric' }).format(new Date(iso));
}

export const FOLLOW_UP_STATUS_LABELS = { pending: 'Pending', emailed: 'Emailed', contacted: 'Contacted', cancelled: 'Cancelled' };

// R10 Mark contacted: a note of how (FollowUp.note, max 300 characters). At least 3 characters, so "Call" passes.
export function validateContactNote(value) {
  const note = String(value ?? '').replace(/\r\n?/g, '\n').trim();
  if (note.length < 3) throw new AppError(422, 'Add a note of how you contacted them (at least 3 characters).');
  if (note.length > 300) throw new AppError(422, `The note can be at most 300 characters (it has ${note.length}).`);
  return note;
}

export const DELETE_ADMIN_ONLY = 'Only admins can delete feedback.';

// CSV export. Cents become a plain decimal ("2400.00"). Text cells that a spreadsheet would run as a formula
// (starting with =, +, -, @, tab or carriage return) get a leading apostrophe.
export function centsToDecimal(cents) {
  const n = Math.trunc(Number(cents) || 0);
  const sign = n < 0 ? '-' : '';
  const abs = Math.abs(n);
  return `${sign}${Math.trunc(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

export function csvCell(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return String(value);
  let s = String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(header, rows) {
  return [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
