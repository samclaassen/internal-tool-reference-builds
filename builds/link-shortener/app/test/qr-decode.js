'use strict';
// A small QR decoder used only by the tests. It reads a module matrix the way a
// scanner does after sampling: format information (checked against the
// standard's reference table), version information, the function-pattern map
// (from the standard's alignment table, not the encoder), unmasking, the
// zigzag read, de-interleaving, a Reed-Solomon syndrome check and byte-mode
// parsing. It deliberately avoids reusing the encoder's drawing code.
const zlib = require('node:zlib');

// ISO/IEC 18004 Annex E alignment pattern centres.
const ALIGNMENT = [null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50],
  [6, 30, 54], [6, 32, 58], [6, 34, 62], [6, 26, 46, 66], [6, 26, 48, 70], [6, 26, 50, 74], [6, 30, 54, 78], [6, 30, 56, 82],
  [6, 30, 58, 86], [6, 34, 62, 90], [6, 28, 50, 72, 94], [6, 26, 50, 74, 98], [6, 30, 54, 78, 102], [6, 28, 54, 80, 106],
  [6, 32, 58, 84, 110], [6, 30, 58, 86, 114], [6, 34, 62, 90, 118], [6, 26, 50, 74, 98, 122], [6, 30, 54, 78, 102, 126],
  [6, 26, 52, 78, 104, 130], [6, 30, 56, 82, 108, 134], [6, 34, 60, 86, 112, 138], [6, 30, 58, 86, 114, 142],
  [6, 34, 62, 90, 118, 146], [6, 30, 54, 78, 102, 126, 150], [6, 24, 50, 76, 102, 128, 154], [6, 28, 54, 80, 106, 132, 158],
  [6, 32, 58, 84, 110, 136, 162], [6, 26, 54, 82, 110, 138, 166], [6, 30, 58, 86, 114, 142, 170]];

// Reference format information strings for level M, masks 0 to 7 (after the 0x5412 XOR).
const FORMAT_M = ['101010000010010', '101000100100101', '101111001111100', '101101101001011',
  '100010111111001', '100000011001110', '100111110010111', '100101010100000'];

// Level M blocks: [count, data codewords per block] groups, from the standard's table 9.
const BLOCKS_M = {
  1: { ecc: 10, groups: [[1, 16]] }, 2: { ecc: 16, groups: [[1, 28]] }, 3: { ecc: 26, groups: [[1, 44]] },
  4: { ecc: 18, groups: [[2, 32]] }, 5: { ecc: 24, groups: [[2, 43]] }, 6: { ecc: 16, groups: [[4, 27]] },
  7: { ecc: 18, groups: [[4, 31]] }, 8: { ecc: 22, groups: [[2, 38], [2, 39]] }, 9: { ecc: 22, groups: [[3, 36], [2, 37]] },
  10: { ecc: 26, groups: [[4, 43], [1, 44]] }, 15: { ecc: 24, groups: [[5, 41], [5, 42]] },
  25: { ecc: 28, groups: [[8, 47], [13, 48]] }, 40: { ecc: 28, groups: [[18, 47], [31, 48]] },
};

const MASK = [
  (i, j) => (i + j) % 2 === 0,
  (i) => i % 2 === 0,
  (i, j) => j % 3 === 0,
  (i, j) => (i + j) % 3 === 0,
  (i, j) => (Math.floor(i / 2) + Math.floor(j / 3)) % 2 === 0,
  (i, j) => ((i * j) % 2) + ((i * j) % 3) === 0,
  (i, j) => (((i * j) % 2) + ((i * j) % 3)) % 2 === 0,
  (i, j) => (((i * j) % 3) + ((i + j) % 2)) % 2 === 0,
]; // i = row, j = column, as written in the standard

// GF(256) for the syndrome check.
const EXP = []; const LOG = [];
for (let i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 256) x ^= 0x11d; }
const mul = (a, b) => (a && b ? EXP[(LOG[a] + LOG[b]) % 255] : 0);

function readFormat(get, size) {
  // Copy 1 around the top-left finder; copy 2 split between the other two.
  let a = '';
  for (let x = 0; x <= 5; x++) a += get(x, 8) ? 1 : 0;
  a += get(7, 8) ? 1 : 0; a += get(8, 8) ? 1 : 0; a += get(8, 7) ? 1 : 0;
  for (let y = 5; y >= 0; y--) a += get(8, y) ? 1 : 0;
  let b = '';
  for (let y = size - 1; y >= size - 7; y--) b += get(8, y) ? 1 : 0;
  for (let x = size - 8; x < size; x++) b += get(x, 8) ? 1 : 0;
  return { a, b }; // most significant bit first
}

function decodeMatrix(modules) {
  const size = modules.length;
  const version = (size - 17) / 4;
  if (!Number.isInteger(version) || version < 1 || version > 40) throw new Error(`bad size ${size}`);
  const get = (x, y) => modules[y][x];

  const { a, b } = readFormat(get, size);
  if (a !== b) throw new Error(`format copies differ: ${a} vs ${b}`);
  const mask = FORMAT_M.indexOf(a);
  if (mask < 0) throw new Error(`format ${a} is not a level M format string`);
  if (!get(8, size - 8)) throw new Error('dark module missing');

  if (version >= 7) {
    let v1 = 0; let v2 = 0;
    for (let i = 17; i >= 0; i--) {
      const x = size - 11 + (i % 3); const y = Math.floor(i / 3);
      v1 = v1 * 2 + (get(x, y) ? 1 : 0);
      v2 = v2 * 2 + (get(y, x) ? 1 : 0);
    }
    if (v1 !== v2 || v1 >>> 12 !== version) throw new Error(`version info ${v1.toString(16)} does not match ${version}`);
  }

  // Function-pattern map.
  const fn = Array.from({ length: size }, () => new Array(size).fill(false));
  const mark = (x0, y0, w, h) => { for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) fn[y][x] = true; };
  mark(0, 0, 9, 9); mark(size - 8, 0, 8, 9); mark(0, size - 8, 9, 8);
  mark(6, 0, 1, size); mark(0, 6, size, 1);
  const al = ALIGNMENT[version];
  const last = al[al.length - 1];
  for (const cy of al) {
    for (const cx of al) {
      const inFinder = (cx === 6 && cy === 6) || (cx === last && cy === 6) || (cx === 6 && cy === last);
      if (!inFinder) mark(cx - 2, cy - 2, 5, 5);
    }
  }
  if (version >= 7) { mark(size - 11, 0, 3, 6); mark(0, size - 11, 6, 3); }

  // Check finder and timing patterns are where they should be.
  for (const [ox, oy] of [[0, 0], [size - 7, 0], [0, size - 7]]) {
    for (let y = 0; y < 7; y++) for (let x = 0; x < 7; x++) {
      const d = Math.max(Math.abs(x - 3), Math.abs(y - 3));
      if (get(ox + x, oy + y) !== (d !== 2)) throw new Error('finder pattern wrong');
    }
  }
  for (let i = 8; i < size - 8; i++) if (get(i, 6) !== (i % 2 === 0) || get(6, i) !== (i % 2 === 0)) throw new Error('timing wrong');

  // Zigzag read with unmasking.
  const bits = [];
  let upward = true;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col = 5;
    for (let k = 0; k < size; k++) {
      const y = upward ? size - 1 - k : k;
      for (const x of [col, col - 1]) {
        if (fn[y][x]) continue;
        bits.push(get(x, y) !== MASK[mask](y, x) ? 1 : 0);
      }
    }
    upward = !upward;
  }
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8).join(''), 2));

  // De-interleave.
  const layout = BLOCKS_M[version];
  if (!layout) throw new Error(`test decoder has no block table for version ${version}`);
  const lens = layout.groups.flatMap(([count, len]) => new Array(count).fill(len));
  const blocks = lens.map(() => ({ d: [], e: [] }));
  let p = 0;
  for (let i = 0; i < Math.max(...lens); i++) for (let k = 0; k < blocks.length; k++) if (i < lens[k]) blocks[k].d.push(bytes[p++]);
  for (let i = 0; i < layout.ecc; i++) for (const blk of blocks) blk.e.push(bytes[p++]);

  // Reed-Solomon: every syndrome S_i = C(a^i) must be zero.
  for (const blk of blocks) {
    const cw = [...blk.d, ...blk.e];
    for (let i = 0; i < layout.ecc; i++) {
      let s = 0;
      for (const c of cw) s = mul(s, EXP[i]) ^ c;
      if (s !== 0) throw new Error('Reed-Solomon syndrome is not zero');
    }
  }

  // Byte mode.
  const data = blocks.flatMap((blk) => blk.d);
  const dbits = data.map((x) => x.toString(2).padStart(8, '0')).join('');
  if (dbits.slice(0, 4) !== '0100') throw new Error(`mode ${dbits.slice(0, 4)} is not byte mode`);
  const cb = version <= 9 ? 8 : 16;
  const count = parseInt(dbits.slice(4, 4 + cb), 2);
  const out = [];
  for (let i = 0; i < count; i++) out.push(parseInt(dbits.slice(4 + cb + i * 8, 12 + cb + i * 8), 2));
  return { version, mask, text: Buffer.from(out).toString('utf8') };
}

// PNG reader for the PNGs we write (1-bit or 8-bit greyscale, filter 0..4).
function readPng(buf) {
  const sig = buf.subarray(0, 8).toString('hex');
  if (sig !== '89504e470d0a1a0a') throw new Error('not a PNG');
  let off = 8; let ihdr = null; const idat = []; const crcs = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.subarray(off + 4, off + 8).toString('ascii');
    const data = buf.subarray(off + 8, off + 8 + len);
    crcs.push({ type, body: buf.subarray(off + 4, off + 8 + len), crc: buf.readUInt32BE(off + 8 + len) });
    if (type === 'IHDR') ihdr = { width: data.readUInt32BE(0), height: data.readUInt32BE(4), depth: data[8], colour: data[9] };
    if (type === 'IDAT') idat.push(data);
    off += 12 + len;
    if (type === 'IEND') break;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const { width, height, depth } = ihdr;
  const rowBytes = Math.ceil((width * depth) / 8);
  const px = [];
  let prev = Buffer.alloc(rowBytes);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (rowBytes + 1)];
    if (f !== 0) throw new Error('test reader only handles filter 0');
    const row = raw.subarray(y * (rowBytes + 1) + 1, (y + 1) * (rowBytes + 1));
    const line = [];
    for (let x = 0; x < width; x++) {
      line.push(depth === 1 ? (row[x >> 3] >> (7 - (x & 7))) & 1 : row[x] >= 128 ? 1 : 0); // 1 = white
    }
    px.push(line);
    prev = row;
  }
  void prev;
  return { ...ihdr, px, crcs };
}

// Sample a rendered image back into modules: find the dark bounding box (the
// finder patterns sit in three corners), divide by the module count.
function sampleImage(px, size) {
  const h = px.length; const w = px[0].length;
  let minX = w; let minY = h; let maxX = -1; let maxY = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (!px[y][x]) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
  const scale = (maxX - minX + 1) / size;
  const modules = [];
  for (let my = 0; my < size; my++) {
    const row = [];
    for (let mx = 0; mx < size; mx++) row.push(!px[Math.floor(minY + (my + 0.5) * scale)][Math.floor(minX + (mx + 0.5) * scale)]);
    modules.push(row);
  }
  return { modules, scale, minX, minY, maxX, maxY };
}

// Turn our SVG back into modules (path of "M x y h n v1 h-n z" rectangles).
function readSvg(svg) {
  const vb = /viewBox="0 0 (\d+) (\d+)"/.exec(svg);
  const n = Number(vb[1]);
  const d = /<path[^>]* d="([^"]*)"/.exec(svg)[1];
  const grid = Array.from({ length: n }, () => new Array(n).fill(false));
  for (const m of d.matchAll(/M(\d+) (\d+)h(\d+)v1h-(\d+)z/g)) {
    const [x, y, run] = [Number(m[1]), Number(m[2]), Number(m[3])];
    for (let k = 0; k < run; k++) grid[y][x + k] = true;
  }
  return { n, grid };
}

module.exports = { decodeMatrix, readPng, sampleImage, readSvg, ALIGNMENT, FORMAT_M, BLOCKS_M };
