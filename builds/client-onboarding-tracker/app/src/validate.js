// Input helpers. Text is trimmed before it is checked or saved (section 5).
// Lengths are counted in Unicode characters (code points), matching SQLite's length().

export class AppError extends Error {
  constructor(message, status = 400, field = null) {
    super(message);
    this.status = status;
    this.field = field;
  }
}

export function text(v) {
  if (v === undefined || v === null) return '';
  return String(v).trim();
}

/** Trimmed text, or null when empty. */
export function optionalText(v) {
  const t = text(v);
  return t === '' ? null : t;
}

export function charCount(s) {
  return [...String(s ?? '')].length;
}

export function requireLength(value, min, max, label, field) {
  const n = charCount(value);
  if (n < min || n > max) {
    if (min >= 1 && n === 0) throw new AppError(`${label} is required.`, 400, field);
    throw new AppError(`${label} must be ${min} to ${max} characters.`, 400, field);
  }
  return value;
}

export function maxLength(value, max, label, field) {
  if (value !== null && charCount(value) > max) {
    throw new AppError(`${label} must be at most ${max} characters.`, 400, field);
  }
  return value;
}

/** Strict whole-number parsing: "5" ok, "5.5", "5x", "" are not. */
export function wholeNumber(v) {
  const t = text(v);
  if (!/^[+-]?\d+$/.test(t)) return null;
  const n = Number(t);
  return Number.isSafeInteger(n) ? n : null;
}

/** HTML checkbox / boolean-ish form value. */
export function bool(v) {
  if (Array.isArray(v)) v = v[v.length - 1];
  return v === true || v === 1 || v === '1' || v === 'on' || v === 'true' || v === 'yes';
}

export function foldCase(s) {
  return String(s ?? '').toLowerCase();
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export function isEmail(s) {
  return EMAIL_RE.test(s) && charCount(s) <= 254;
}
