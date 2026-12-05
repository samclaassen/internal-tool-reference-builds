'use strict';
const { addField } = require('./util');

function boundaryOf(contentType) {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType || '');
  return m ? (m[1] || m[2]).trim() : null;
}

// Minimal multipart/form-data parser (fields + files) for a fully buffered body.
function parseMultipart(buf, boundary) {
  const fields = Object.create(null);
  const files = [];
  const delim = Buffer.from(`--${boundary}`);
  const sep = Buffer.from(`\r\n--${boundary}`);
  let pos = buf.indexOf(delim);
  if (pos < 0) return { fields, files };
  pos += delim.length;
  for (;;) {
    if (buf[pos] === 45 && buf[pos + 1] === 45) break; // closing "--"
    if (buf[pos] === 13 && buf[pos + 1] === 10) pos += 2;
    const headerEnd = buf.indexOf('\r\n\r\n', pos);
    if (headerEnd < 0) break;
    const headerText = buf.subarray(pos, headerEnd).toString('utf8');
    const next = buf.indexOf(sep, headerEnd + 4);
    if (next < 0) break;
    const data = buf.subarray(headerEnd + 4, next);
    const headers = {};
    for (const line of headerText.split('\r\n')) {
      const i = line.indexOf(':');
      if (i > 0) headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
    }
    const cd = headers['content-disposition'] || '';
    const name = (/\bname="([^"]*)"/i.exec(cd) || [])[1];
    const fnMatch = /\bfilename="([^"]*)"/i.exec(cd);
    if (name !== undefined) {
      if (fnMatch) {
        if (fnMatch[1] || data.length) {
          files.push({ field: name, filename: fnMatch[1] || 'photo', type: (headers['content-type'] || 'application/octet-stream').toLowerCase(), data: Buffer.from(data) });
        }
      } else {
        addField(fields, name, data.toString('utf8'));
      }
    }
    pos = next + sep.length;
  }
  return { fields, files };
}

module.exports = { parseMultipart, boundaryOf };
