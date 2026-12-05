'use strict';
// Pure business rules: R1 (slugs), R2 (destinations), R3 / section 6 (UTMs).
// No database access here, so these are easy to test.

const RESERVED_SLUGS = ['admin', 'api', 'auth', 'login', 'logout', 'qr', 'static', 'assets', 'health', 'robots.txt', 'favicon.ico'];
const MAX_DESTINATION = 2000;
const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'];

const MSG = {
  scheme: 'Links must start with http:// or https://.',
  badUrl: "That doesn't look like a web address. Check it and try again.",
  emptyUrl: 'Enter the destination (base URL).',
  tooLong: 'Links can be at most 2,000 characters, including UTM tags.',
  utmReplaced: 'This URL already has UTM tags; they will be replaced.',
  slugLength: 'Slugs must be 3 to 50 characters.',
  slugChars: 'Slugs can use only lowercase letters, digits and hyphens.',
  slugPermanent: 'This slug is permanent because the link has counted clicks or scans (it may already be printed).',
};

// R3: values are lowercased and spaces become hyphens.
function normalizeUtmValue(s) {
  return String(s ?? '').trim().toLowerCase().replace(/\s+/g, '-');
}

// Allowed list values and campaign values: lowercase letters, digits and hyphens.
function isValidListValue(v) {
  return typeof v === 'string' && v.length >= 1 && v.length <= 100 && /^[a-z0-9-]+$/.test(v);
}

// R1 input clean-up: lowercase, trim, drop a leading slash and trailing slash.
function normalizeSlug(s) {
  return String(s ?? '').trim().toLowerCase().replace(/^\/+/, '').replace(/\/+$/, '');
}

// R1 format and reserved words (uniqueness is checked against the database).
function slugFormatError(slug) {
  if (RESERVED_SLUGS.includes(slug)) return `${slug} is a reserved word. Choose another slug.`;
  if (slug.length < 3 || slug.length > 50) return MSG.slugLength;
  if (!/^[a-z0-9-]+$/.test(slug)) return MSG.slugChars;
  return null;
}

// Slug suggested from a title: "Spring Sale – Pricing!" -> "spring-sale-pricing".
function slugFromTitle(title) {
  let s = String(title ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (s.length > 50) s = s.slice(0, 50).replace(/-+$/g, '');
  return s.length >= 3 ? s : '';
}

// First free "slug-2", "slug-3", ... using isTaken(slug) -> boolean.
function nextFreeSlug(slug, isTaken) {
  for (let n = 2; n < 10000; n++) {
    const suffix = `-${n}`;
    const base = slug.slice(0, 50 - suffix.length).replace(/-+$/g, '');
    const candidate = `${base}${suffix}`;
    if (!isTaken(candidate)) return candidate;
  }
  return null;
}

// Section 13 + R2: normalize a typed base URL.
// Returns { url } (a parsed, encoded http/https URL string) or { error }.
function normalizeBaseUrl(input) {
  let s = String(input ?? '').trim();
  if (!s) return { error: MSG.emptyUrl };
  if (s.startsWith('//')) s = 'https:' + s;
  const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(s);
  let hasScheme = false;
  if (m) {
    const rest = s.slice(m[0].length);
    // "example.com:8080/path" is a host and port, not a scheme.
    hasScheme = !/^\d+([/?#]|$)/.test(rest);
  }
  if (hasScheme) {
    const scheme = m[1].toLowerCase();
    if (scheme !== 'http' && scheme !== 'https') return { error: MSG.scheme };
  } else {
    s = 'https://' + s;
  }
  let u;
  try {
    u = new URL(s);
  } catch {
    return { error: MSG.badUrl };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { error: MSG.scheme };
  const host = u.hostname;
  if (!host || (!host.includes('.') && host !== 'localhost') || host.startsWith('.') || host.endsWith('.')) {
    return { error: MSG.badUrl };
  }
  if (u.username || u.password) return { error: MSG.badUrl };
  return { url: u.href };
}

// Remove any utm_* parameters from a URL's query, keeping every other
// parameter in place. Returns { url, hadUtm }.
function stripUtm(urlString) {
  const u = new URL(urlString);
  const prefix = u.origin + u.pathname;
  const parts = u.search ? u.search.slice(1).split('&').filter((p) => p !== '') : [];
  let hadUtm = false;
  const kept = parts.filter((p) => {
    const rawKey = p.split('=')[0];
    let key;
    try { key = decodeURIComponent(rawKey.replace(/\+/g, ' ')); } catch { key = rawKey; }
    if (key.toLowerCase().startsWith('utm_')) { hadUtm = true; return false; }
    return true;
  });
  return { url: prefix + (kept.length ? '?' + kept.join('&') : '') + u.hash, hadUtm };
}

// Section 6: base URL + utm_source, utm_medium, utm_campaign, then utm_term and
// utm_content when given, in that order. Other parameters stay where they are;
// a #fragment stays at the end. Existing UTM parameters are replaced (warning).
function buildDestination(baseUrl, { source, medium, campaign, term, content }) {
  const { url, hadUtm } = stripUtm(baseUrl);
  const u = new URL(url);
  const prefix = u.origin + u.pathname;
  const parts = u.search ? u.search.slice(1).split('&').filter((p) => p !== '') : [];
  const add = (k, v) => parts.push(`${k}=${encodeURIComponent(v)}`);
  add('utm_source', normalizeUtmValue(source));
  add('utm_medium', normalizeUtmValue(medium));
  add('utm_campaign', normalizeUtmValue(campaign));
  if (normalizeUtmValue(term)) add('utm_term', normalizeUtmValue(term));
  if (normalizeUtmValue(content)) add('utm_content', normalizeUtmValue(content));
  const destination = `${prefix}?${parts.join('&')}${u.hash}`;
  return { destination, warnings: hadUtm ? [MSG.utmReplaced] : [] };
}

// R2: is the host inside one of the allowed domains (exact or a subdomain)?
function hostAllowed(host, allowedDomains) {
  if (!allowedDomains || allowedDomains.length === 0) return true;
  const h = String(host).toLowerCase();
  return allowedDomains.some((d) => h === d || h.endsWith('.' + d));
}

function normalizeDomain(s) {
  return String(s ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^\*\./, '');
}

function isValidDomain(d) {
  return /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/.test(d) || d === 'localhost';
}

module.exports = {
  RESERVED_SLUGS, MAX_DESTINATION, UTM_KEYS, MSG,
  normalizeUtmValue, isValidListValue, normalizeSlug, slugFormatError, slugFromTitle, nextFreeSlug,
  normalizeBaseUrl, stripUtm, buildDestination, hostAllowed, normalizeDomain, isValidDomain,
};
