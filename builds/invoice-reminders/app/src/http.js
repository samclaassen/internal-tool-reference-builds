// Request body parsing (urlencoded, JSON, multipart/form-data, raw text) and response helpers.
export const MAX_BODY = 5 * 1024 * 1024;

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new HttpError(413, 'The upload is too large (5 MB limit).')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function parseMultipart(buf, boundary) {
  const fields = {};
  const files = {};
  const delim = Buffer.from(`--${boundary}`);
  let pos = buf.indexOf(delim);
  while (pos !== -1) {
    pos += delim.length;
    if (buf.slice(pos, pos + 2).toString() === '--') break;
    if (buf.slice(pos, pos + 2).toString() === '\r\n') pos += 2;
    const headerEnd = buf.indexOf('\r\n\r\n', pos);
    if (headerEnd === -1) break;
    const headers = buf.slice(pos, headerEnd).toString('utf8');
    const next = buf.indexOf(delim, headerEnd + 4);
    if (next === -1) break;
    let content = buf.slice(headerEnd + 4, next);
    if (content.slice(-2).toString() === '\r\n') content = content.slice(0, -2);
    const disp = /content-disposition:[^\r\n]*/i.exec(headers)?.[0] || '';
    const name = /\bname="([^"]*)"/i.exec(disp)?.[1];
    const filename = /\bfilename="([^"]*)"/i.exec(disp)?.[1];
    if (name != null) {
      if (filename != null) files[name] = { filename, content };
      else fields[name] = content.toString('utf8');
    }
    pos = next;
  }
  return { fields, files };
}

/** Returns { fields, files, json, text, type }. */
export async function parseBody(req) {
  const type = (req.headers['content-type'] || '').toLowerCase();
  const buf = await readBody(req);
  if (type.startsWith('application/json')) {
    try {
      const json = buf.length ? JSON.parse(buf.toString('utf8')) : {};
      return { fields: json && typeof json === 'object' ? json : {}, files: {}, json: true, type };
    } catch {
      throw new HttpError(400, 'The request body is not valid JSON.');
    }
  }
  if (type.startsWith('multipart/form-data')) {
    const boundary = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(req.headers['content-type']);
    if (!boundary) throw new HttpError(400, 'Missing multipart boundary.');
    return { ...parseMultipart(buf, boundary[1] || boundary[2]), type };
  }
  if (type.startsWith('application/x-www-form-urlencoded') || type === '') {
    const fields = Object.fromEntries(new URLSearchParams(buf.toString('utf8')));
    return { fields, files: {}, type };
  }
  return { fields: {}, files: {}, text: buf.toString('utf8'), type };
}

export function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(body);
}

export function sendJson(res, status, obj, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(obj, null, 2));
}

export function redirect(res, location, headers = {}) {
  res.writeHead(303, { Location: location, 'Cache-Control': 'no-store', ...headers });
  res.end();
}
