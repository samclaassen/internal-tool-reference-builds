'use strict';
// A small QR decoder used only by the tests, written separately from lib/qr.js so the encoder can be checked
// by decoding its output: it reads and checks both copies of the format information (BCH), the version
// information, unmasks, de-interleaves, verifies every Reed-Solomon block by its syndromes (GF(256) log/exp
// tables, not the encoder's arithmetic) and parses byte-mode data. Only the block-structure table (ISO/IEC
// 18004 table 9) is shared with the encoder.
const { ECC_CODEWORDS_PER_BLOCK, NUM_ERROR_CORRECTION_BLOCKS } = require('../lib/qr');

const EXP = new Array(512);
const LOG = new Array(256);
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = x;
  LOG[x] = i;
  x <<= 1;
  if (x & 0x100) x ^= 0x11d;
}
for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

function polyMod2(value, gen, genDegree) {
  let v = value;
  for (let i = 31; i >= genDegree; i--) if ((v >>> i) & 1) v ^= gen << (i - genDegree);
  return v;
}
const formatCodeword = (data5) => (((data5 << 10) | polyMod2(data5 << 10, 0x537, 10)) ^ 0x5412) >>> 0;
const versionCodeword = (ver) => ((ver << 12) | polyMod2(ver << 12, 0x1f25, 12)) >>> 0;

const ECL_BY_BITS = { 1: 'L', 0: 'M', 3: 'Q', 2: 'H' };
const ECL_ORDINAL = { L: 0, M: 1, Q: 2, H: 3 };

const MASKS = [
  (x, y) => (x + y) % 2 === 0,
  (x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

function alignmentCenters(ver) {
  if (ver === 1) return [];
  const n = ver * 4 + 17;
  const count = Math.floor(ver / 7) + 2;
  const step = ver === 32 ? 26 : Math.ceil((n - 13) / (count * 2 - 2)) * 2;
  // Evenly spaced from the last (n - 7) backwards; the first is always 6: [6, ..., n-7-step, n-7].
  const out = [6];
  for (let i = count - 2; i >= 0; i--) out.push(n - 7 - i * step);
  return out;
}

/** modules: boolean[][] (modules[y][x], true = dark), without quiet zone. Returns { text, bytes, version, ecl, mask }. */
function decodeQr(modules) {
  const n = modules.length;
  if ((n - 17) % 4 !== 0 || n < 21) throw new Error(`Bad size ${n}`);
  const ver = (n - 17) / 4;
  const at = (x, y) => (modules[y][x] ? 1 : 0);

  // Finder patterns.
  for (const [fx, fy] of [[0, 0], [n - 7, 0], [0, n - 7]]) {
    for (let dy = 0; dy < 7; dy++) {
      for (let dx = 0; dx < 7; dx++) {
        const ring = Math.max(Math.abs(dx - 3), Math.abs(dy - 3));
        if (at(fx + dx, fy + dy) !== (ring === 2 ? 0 : 1)) throw new Error('Finder pattern damaged');
      }
    }
  }

  // Format information, both copies.
  let f1 = 0;
  let f2 = 0;
  const c1 = [];
  for (let i = 0; i <= 5; i++) c1.push([8, i]);
  c1.push([8, 7], [8, 8], [7, 8]);
  for (let i = 9; i < 15; i++) c1.push([14 - i, 8]);
  c1.forEach(([x, y], i) => { f1 |= at(x, y) << i; });
  for (let i = 0; i < 8; i++) f2 |= at(n - 1 - i, 8) << i;
  for (let i = 8; i < 15; i++) f2 |= at(8, n - 15 + i) << i;
  if (f1 !== f2) throw new Error('Format copies differ');
  let fmt = -1;
  for (let d = 0; d < 32; d++) if (formatCodeword(d) === f1) fmt = d;
  if (fmt < 0) throw new Error('Format information is not a valid BCH codeword');
  const ecl = ECL_BY_BITS[fmt >> 3];
  const mask = fmt & 7;
  if (!at(8, n - 8)) throw new Error('Dark module missing');

  // Version information.
  if (ver >= 7) {
    let v1 = 0;
    let v2 = 0;
    for (let i = 0; i < 18; i++) {
      v1 |= at(n - 11 + (i % 3), Math.floor(i / 3)) << i;
      v2 |= at(Math.floor(i / 3), n - 11 + (i % 3)) << i;
    }
    if (v1 !== versionCodeword(ver) || v2 !== versionCodeword(ver)) throw new Error('Version information mismatch');
  }

  // Function modules.
  const fn = Array.from({ length: n }, () => new Array(n).fill(false));
  const mark = (x0, y0, w, h) => { for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) fn[y][x] = true; };
  mark(0, 0, 9, 9);
  mark(n - 8, 0, 8, 9);
  mark(0, n - 8, 9, 8);
  mark(6, 0, 1, n);
  mark(0, 6, n, 1);
  const centers = alignmentCenters(ver);
  for (const cy of centers) {
    for (const cx of centers) {
      if ((cx === 6 && cy === 6) || (cx === 6 && cy === n - 7) || (cx === n - 7 && cy === 6)) continue;
      mark(cx - 2, cy - 2, 5, 5);
    }
  }
  if (ver >= 7) { mark(n - 11, 0, 3, 6); mark(0, n - 11, 6, 3); }

  // Read the data bits in the zigzag order and unmask them.
  const bits = [];
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const upward = ((right + 1) & 2) === 0;
    for (let k = 0; k < n; k++) {
      const y = upward ? n - 1 - k : k;
      for (const x of [right, right - 1]) {
        if (fn[y][x]) continue;
        bits.push(at(x, y) ^ (MASKS[mask](x, y) ? 1 : 0));
      }
    }
  }
  const total = Math.floor(bits.length / 8);
  const cw = [];
  for (let i = 0; i < total; i++) {
    let v = 0;
    for (let j = 0; j < 8; j++) v = (v << 1) | bits[i * 8 + j];
    cw.push(v);
  }

  // De-interleave and check each block's Reed-Solomon syndromes.
  const e = ECL_ORDINAL[ecl];
  const numBlocks = NUM_ERROR_CORRECTION_BLOCKS[e][ver];
  const eccLen = ECC_CODEWORDS_PER_BLOCK[e][ver];
  const shortLen = Math.floor(total / numBlocks);
  const numShort = numBlocks - (total % numBlocks);
  const dataLen = (b) => shortLen - eccLen + (b < numShort ? 0 : 1);
  const blocks = Array.from({ length: numBlocks }, () => ({ data: [], ecc: [] }));
  let idx = 0;
  const maxData = dataLen(numBlocks - 1);
  for (let i = 0; i < maxData; i++) for (let b = 0; b < numBlocks; b++) if (i < dataLen(b)) blocks[b].data.push(cw[idx++]);
  for (let i = 0; i < eccLen; i++) for (let b = 0; b < numBlocks; b++) blocks[b].ecc.push(cw[idx++]);
  for (const blk of blocks) {
    const full = blk.data.concat(blk.ecc);
    for (let j = 0; j < eccLen; j++) {
      let s = 0;
      for (const c of full) s = mul(s, EXP[j]) ^ c;
      if (s !== 0) throw new Error('Reed-Solomon check failed');
    }
  }
  const data = blocks.flatMap((b) => b.data);

  // Parse byte-mode data.
  let pos = 0;
  const read = (len) => {
    let v = 0;
    for (let i = 0; i < len; i++) {
      const byte = data[(pos + i) >> 3];
      v = (v << 1) | ((byte >> (7 - ((pos + i) & 7))) & 1);
    }
    pos += len;
    return v;
  };
  const mode = read(4);
  if (mode !== 4) throw new Error(`Expected byte mode, got mode ${mode}`);
  const count = read(ver <= 9 ? 8 : 16);
  const bytes = [];
  for (let i = 0; i < count; i++) bytes.push(read(8));
  return { text: Buffer.from(bytes).toString('utf8'), bytes, version: ver, ecl, mask };
}

/** Rebuilds the module matrix from an SVG written by lib/qr.js qrSvg (path of 1x1 squares). */
function modulesFromSvg(svg) {
  const d = /<path d="([^"]*)"/.exec(svg);
  if (!d) throw new Error('No path in SVG');
  const pts = [...d[1].matchAll(/M(\d+),(\d+)h1v1h-1z/g)].map((m) => [Number(m[1]), Number(m[2])]);
  const minX = Math.min(...pts.map((p) => p[0]));
  const minY = Math.min(...pts.map((p) => p[1]));
  const maxX = Math.max(...pts.map((p) => p[0]));
  const n = maxX - minX + 1;
  const m = Array.from({ length: n }, () => new Array(n).fill(false));
  for (const [x, y] of pts) m[y - minY][x - minX] = true;
  return m;
}

module.exports = { decodeQr, modulesFromSvg, formatCodeword, versionCodeword };
