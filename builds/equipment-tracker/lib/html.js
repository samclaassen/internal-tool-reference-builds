'use strict';
// Escape-by-default HTML templating: interpolated values are text unless wrapped with raw().

class Raw {
  constructor(s) { this.s = s; }
  toString() { return this.s; }
}

function raw(s) { return new Raw(String(s)); }

function esc(v) {
  return String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function render(v) {
  if (v == null || v === false) return '';
  if (v instanceof Raw) return v.s;
  if (Array.isArray(v)) return v.map(render).join('');
  return esc(v);
}

function html(strings, ...values) {
  let out = strings[0];
  values.forEach((v, i) => { out += render(v) + strings[i + 1]; });
  return new Raw(out);
}

module.exports = { html, raw, esc, render, Raw };
