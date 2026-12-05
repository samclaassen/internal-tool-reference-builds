'use strict';
// Minimal multipart/form-data parser (whole body in memory; the caller caps its size).
function parseMultipart(buf, contentType) {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType || '');
  if (!m) throw new Error('not multipart');
  const boundary = Buffer.from('--' + (m[1] || m[2]));
  const parts = [];
  let pos = buf.indexOf(boundary);
  if (pos < 0) throw new Error('no boundary');
  while (true) {
    pos += boundary.length;
    if (buf.slice(pos, pos + 2).toString() === '--') break;
    pos += 2; // CRLF
    const headEnd = buf.indexOf('\r\n\r\n', pos);
    if (headEnd < 0) throw new Error('bad part');
    const head = buf.slice(pos, headEnd).toString('utf8');
    const next = buf.indexOf(boundary, headEnd + 4);
    if (next < 0) throw new Error('truncated');
    const data = buf.slice(headEnd + 4, next - 2);
    const disp = /content-disposition:[^\r\n]*/i.exec(head)?.[0] || '';
    const name = /\bname="([^"]*)"/i.exec(disp)?.[1];
    const filename = /\bfilename="([^"]*)"/i.exec(disp)?.[1];
    const contentType = /content-type:\s*([^\r\n]+)/i.exec(head)?.[1]?.trim();
    parts.push({ name, filename: filename ? filename.split(/[\\/]/).pop() : undefined, contentType, data });
    pos = next;
  }
  return parts;
}
module.exports = { parseMultipart };
