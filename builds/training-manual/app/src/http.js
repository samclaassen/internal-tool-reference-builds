'use strict';
// Tiny HTTP toolkit: router, body parsing (urlencoded + multipart), cookies, errors.

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

class Router {
  constructor() {
    this.routes = [];
  }

  add(method, pattern, handler) {
    const keys = [];
    const re = new RegExp('^' + pattern.replace(/\/:([a-zA-Z_]+)/g, (_, k) => {
      keys.push(k);
      return '/([^/]+)';
    }) + '/?$');
    this.routes.push({ method, re, keys, handler });
  }

  get(p, hnd) { this.add('GET', p, hnd); }

  post(p, hnd) { this.add('POST', p, hnd); }

  match(method, pathname) {
    let pathMatched = false;
    for (const r of this.routes) {
      const m = pathname.match(r.re);
      if (!m) continue;
      pathMatched = true;
      if (r.method !== method) continue;
      const params = {};
      r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
      return { handler: r.handler, params };
    }
    return pathMatched ? { methodNotAllowed: true } : null;
  }
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (k) out[k] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

const MAX_BODY = 8 * 1024 * 1024;

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new HttpError(413, 'The upload is too large (8 MB maximum).'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

// Minimal multipart/form-data parser. Returns { fields: URLSearchParams, files: [{name, filename, contentType, data}] }.
function parseMultipart(buf, contentType) {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType || '');
  if (!m) throw new HttpError(400, 'Malformed upload.');
  const boundary = Buffer.from('--' + (m[1] || m[2]).trim());
  const fields = new URLSearchParams();
  const files = [];
  let pos = buf.indexOf(boundary);
  while (pos !== -1) {
    const start = pos + boundary.length;
    if (buf.slice(start, start + 2).toString() === '--') break;
    const next = buf.indexOf(boundary, start);
    if (next === -1) break;
    const part = buf.slice(start + 2, next - 2); // skip leading CRLF and trailing CRLF
    const headEnd = part.indexOf('\r\n\r\n');
    if (headEnd !== -1) {
      const head = part.slice(0, headEnd).toString('utf8');
      const data = part.slice(headEnd + 4);
      const name = (/name="([^"]*)"/i.exec(head) || [])[1];
      const filename = (/filename="([^"]*)"/i.exec(head) || [])[1];
      const ctype = (/content-type:\s*([^\r\n]+)/i.exec(head) || [])[1];
      if (filename !== undefined) files.push({ name, filename, contentType: (ctype || '').trim(), data });
      else if (name) fields.append(name, data.toString('utf8'));
    }
    pos = next;
  }
  return { fields, files };
}

async function parseForm(req) {
  const buf = await readBody(req);
  const ct = req.headers['content-type'] || '';
  if (/multipart\/form-data/i.test(ct)) {
    const { fields, files } = parseMultipart(buf, ct);
    return { form: fields, files };
  }
  return { form: new URLSearchParams(buf.toString('utf8')), files: [] };
}

function redirect(res, location, extraHeaders) {
  res.writeHead(303, { Location: location, ...(extraHeaders || {}) });
  res.end();
}

function withMsg(path, msg, key = 'msg') {
  return `${path}${path.includes('?') ? '&' : '?'}${key}=${encodeURIComponent(msg)}`;
}

module.exports = { HttpError, Router, parseCookies, parseForm, parseMultipart, redirect, withMsg };
