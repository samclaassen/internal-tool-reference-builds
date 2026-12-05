'use strict';
// A small multipart/form-data parser (RFC 7578) for the CSV upload form. No dependencies.
// Returns { fields: { name: string }, files: { name: { filename, contentType, data: Buffer } } }.

class MultipartError extends Error {
  constructor(message) {
    super(message);
    this.status = 400;
  }
}

function boundaryOf(contentType) {
  const m = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(String(contentType || ''));
  return m ? (m[1] || m[2]) : null;
}

function headerParam(header, name) {
  // name="value" (quoted, with \" escapes) or name=value
  const re = new RegExp(`(?:^|;)\\s*${name}=(?:"((?:[^"\\\\]|\\\\"|\\\\)*)"|([^;]*))`, 'i');
  const m = re.exec(header);
  if (!m) return null;
  // Only \" is unescaped: old browsers send Windows paths (C:\Users\...) with raw backslashes.
  return m[1] != null ? m[1].replace(/\\"/g, '"') : m[2].trim();
}

function parseMultipart(buffer, contentType) {
  const boundary = boundaryOf(contentType);
  if (!boundary) throw new MultipartError('The upload is missing its multipart boundary.');
  const delimiter = Buffer.from(`--${boundary}`);
  const fields = {};
  const files = {};
  let pos = buffer.indexOf(delimiter);
  if (pos < 0) throw new MultipartError('The upload could not be read.');
  for (;;) {
    pos += delimiter.length;
    if (buffer[pos] === 0x2d && buffer[pos + 1] === 0x2d) break; // "--": the closing delimiter
    if (buffer[pos] === 0x0d && buffer[pos + 1] === 0x0a) pos += 2;
    const headerEnd = buffer.indexOf('\r\n\r\n', pos);
    if (headerEnd < 0) throw new MultipartError('The upload could not be read.');
    const headers = {};
    for (const line of buffer.subarray(pos, headerEnd).toString('utf8').split('\r\n')) {
      const colon = line.indexOf(':');
      if (colon > 0) headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
    }
    const next = buffer.indexOf(Buffer.concat([Buffer.from('\r\n'), delimiter]), headerEnd + 4);
    if (next < 0) throw new MultipartError('The upload could not be read (it may have been cut off).');
    const data = buffer.subarray(headerEnd + 4, next);
    const disposition = headers['content-disposition'] || '';
    const name = headerParam(disposition, 'name');
    if (name != null) {
      const filename = headerParam(disposition, 'filename');
      if (filename != null) {
        files[name] = { filename: filename.split(/[\\/]/).pop(), contentType: headers['content-type'] || '', data: Buffer.from(data) };
      } else {
        fields[name] = data.toString('utf8');
      }
    }
    pos = next + 2;
  }
  return { fields, files };
}

module.exports = { parseMultipart, MultipartError, boundaryOf };
