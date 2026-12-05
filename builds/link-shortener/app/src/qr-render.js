'use strict';
// Render a QR matrix as SVG or as a PNG (written by hand with node:zlib).
const zlib = require('node:zlib');

const QUIET = 4; // quiet zone in modules (the standard minimum)

// SVG in module units: a white background and one path of dark modules.
function toSvg(qr, { margin = QUIET, pixels = 1024 } = {}) {
  const n = qr.size + margin * 2;
  let d = '';
  for (let y = 0; y < qr.size; y++) {
    let x = 0;
    while (x < qr.size) {
      if (!qr.modules[y][x]) { x++; continue; }
      let run = 1;
      while (x + run < qr.size && qr.modules[y][x + run]) run++;
      d += `M${x + margin} ${y + margin}h${run}v1h-${run}z`;
      x += run;
    }
  }
  return `<?xml version="1.0" encoding="UTF-8"?>\n`
    + `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" width="${pixels}" height="${pixels}" shape-rendering="crispEdges">`
    + `<rect width="${n}" height="${n}" fill="#fff"/><path fill="#000" d="${d}"/></svg>\n`;
}

// ---- PNG -------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

// Square PNG exactly `pixels` wide: whole-pixel modules, with the leftover
// pixels added to the quiet zone so the code stays centred and sharp.
function pngLayout(qr, pixels = 1024, margin = QUIET) {
  const scale = Math.floor(pixels / (qr.size + margin * 2));
  if (scale < 1) throw new Error('The PNG is too small for this QR code.');
  const offset = Math.floor((pixels - scale * qr.size) / 2);
  return { scale, offset, pixels };
}

// 1-bit greyscale PNG (0 = black, 1 = white).
function toPng(qr, { pixels = 1024, margin = QUIET } = {}) {
  const { scale, offset } = pngLayout(qr, pixels, margin);
  const rowBytes = Math.ceil(pixels / 8);
  const raw = Buffer.alloc((rowBytes + 1) * pixels, 0);
  for (let py = 0; py < pixels; py++) {
    const rowStart = py * (rowBytes + 1);
    raw[rowStart] = 0; // filter: none
    const my = Math.floor((py - offset) / scale);
    for (let px = 0; px < pixels; px++) {
      const mx = Math.floor((px - offset) / scale);
      const dark = py >= offset && px >= offset && my < qr.size && mx < qr.size && qr.modules[my][mx];
      if (!dark) raw[rowStart + 1 + (px >> 3)] |= 0x80 >> (px & 7);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(pixels, 0);
  ihdr.writeUInt32BE(pixels, 4);
  ihdr[8] = 1; // bit depth
  ihdr[9] = 0; // colour type: greyscale
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // no interlace
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

module.exports = { toSvg, toPng, pngLayout, crc32, QUIET };
