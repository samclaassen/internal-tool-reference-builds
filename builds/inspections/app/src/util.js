'use strict';
const crypto = require('node:crypto');

class HttpError extends Error {
  constructor(status, message, extra) {
    super(message);
    this.status = status;
    this.extra = extra || null;
  }
}

function newId(prefix) {
  return `${prefix}_${Date.now().toString(36)}${crypto.randomBytes(5).toString('hex')}`;
}

function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

function sha256(s) {
  return crypto.createHash('sha256').update(String(s)).digest('hex');
}

// ---- Safe HTML templating -------------------------------------------------
class Safe {
  constructor(s) { this.s = s; }
  toString() { return this.s; }
}
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
}
function renderVal(v) {
  if (v === null || v === undefined || v === false || v === true) return '';
  if (v instanceof Safe) return v.s;
  if (Array.isArray(v)) return v.map(renderVal).join('');
  return esc(v);
}
// Tagged template: interpolated values are escaped unless wrapped in raw()/h``.
function h(strings, ...vals) {
  let out = strings[0];
  for (let i = 0; i < vals.length; i++) out += renderVal(vals[i]) + strings[i + 1];
  return new Safe(out);
}
const raw = (s) => new Safe(String(s));

// ---- form helpers ---------------------------------------------------------
function addField(o, k, v) {
  if (Object.prototype.hasOwnProperty.call(o, k)) {
    o[k] = Array.isArray(o[k]) ? [...o[k], v] : [o[k], v];
  } else {
    o[k] = v;
  }
}
function parseForm(str) {
  const o = Object.create(null);
  for (const [k, v] of new URLSearchParams(str)) addField(o, k, v);
  return o;
}
const one = (v) => (Array.isArray(v) ? v[v.length - 1] : v);
const many = (v) => (v === undefined || v === null || v === '' ? [] : Array.isArray(v) ? v : [v]);
const str = (v) => (one(v) === undefined || one(v) === null ? '' : String(one(v)));

module.exports = { HttpError, newId, randomToken, sha256, Safe, esc, h, raw, parseForm, addField, one, many, str };
