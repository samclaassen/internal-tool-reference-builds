'use strict';
// QR code encoder (ISO/IEC 18004), written from the standard with no
// dependencies: byte mode, error correction level M, versions 1 to 40,
// Reed-Solomon error correction over GF(256), all eight masks with the
// standard penalty rules, and format and version information with BCH codes.
//
// encode(text) -> { version, size, mask, modules } where modules[y][x] is
// true for a dark module. Rendering (SVG and PNG) lives in qr-render.js.

const ECL = { L: 1, M: 0, Q: 3, H: 2 }; // format-information bits per level
const LEVEL = 'M';

// Error-correction codewords per block and number of blocks, level M, by version (index 0 unused).
const M_ECC_PER_BLOCK = [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28];
const M_BLOCKS = [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49];

// ---- GF(256) and Reed-Solomon ----------------------------------------------------

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d; // x^8 + x^4 + x^3 + x^2 + 1
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return EXP[LOG[a] + LOG[b]];
}

// Generator polynomial (x - a^0)(x - a^1)...(x - a^(degree-1)), leading 1 dropped,
// coefficients highest power first.
function rsGenerator(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], EXP[i]);
    }
    poly = next;
  }
  return poly.slice(1);
}

// Remainder of data(x) * x^degree divided by the generator: the EC codewords.
function rsEncode(data, degree) {
  const gen = rsGenerator(degree);
  const rem = new Array(degree).fill(0);
  for (const b of data) {
    const factor = b ^ rem.shift();
    rem.push(0);
    for (let i = 0; i < degree; i++) rem[i] ^= gfMul(gen[i], factor);
  }
  return rem;
}

// ---- Version geometry --------------------------------------------------------

const sizeOf = (version) => version * 4 + 17;

function alignmentPositions(version) {
  if (version === 1) return [];
  const n = Math.floor(version / 7) + 2;
  const step = Math.floor((version * 8 + n * 3 + 5) / (n * 4 - 4)) * 2;
  const out = [6];
  for (let pos = sizeOf(version) - 7; out.length < n; pos -= step) out.splice(1, 0, pos);
  return out;
}

// Modules available for data and EC after the function patterns.
function rawDataModules(version) {
  let r = (16 * version + 128) * version + 64;
  if (version >= 2) {
    const n = Math.floor(version / 7) + 2;
    r -= (25 * n - 10) * n - 55;
    if (version >= 7) r -= 36;
  }
  return r;
}

function totalCodewords(version) { return Math.floor(rawDataModules(version) / 8); }
function dataCodewords(version) { return totalCodewords(version) - M_ECC_PER_BLOCK[version] * M_BLOCKS[version]; }
const countBits = (version) => (version <= 9 ? 8 : 16); // byte-mode character count indicator

// Largest byte-mode payload at level M for a version.
function byteCapacity(version) {
  return Math.floor((dataCodewords(version) * 8 - 4 - countBits(version)) / 8);
}

// ---- Format and version information --------------------------------------------

function formatBits(level, mask) {
  const data = (ECL[level] << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  return ((data << 10) | rem) ^ 0x5412;
}

function versionBits(version) {
  let rem = version;
  for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
  return (version << 12) | rem;
}

const bit = (x, i) => ((x >>> i) & 1) !== 0;

// ---- Matrix construction ---------------------------------------------------------

function blankMatrix(version) {
  const size = sizeOf(version);
  const modules = Array.from({ length: size }, () => new Array(size).fill(false));
  const isFunction = Array.from({ length: size }, () => new Array(size).fill(false));
  const set = (x, y, dark) => { modules[y][x] = dark; isFunction[y][x] = true; };
  return { version, size, modules, isFunction, set };
}

// Finder, separators, timing, alignment, dark module, and reserved format and
// version areas (filled with the real bits later).
function drawFunctionPatterns(m) {
  const { size, set, version } = m;
  for (let i = 0; i < size; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  const finder = (cx, cy) => {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx;
        const y = cy + dy;
        if (x < 0 || y < 0 || x >= size || y >= size) continue;
        const d = Math.max(Math.abs(dx), Math.abs(dy));
        set(x, y, d !== 2 && d !== 4);
      }
    }
  };
  finder(3, 3);
  finder(size - 4, 3);
  finder(3, size - 4);
  const pos = alignmentPositions(version);
  for (let i = 0; i < pos.length; i++) {
    for (let j = 0; j < pos.length; j++) {
      // Skip the three corners that hold finder patterns.
      if ((i === 0 && j === 0) || (i === 0 && j === pos.length - 1) || (i === pos.length - 1 && j === 0)) continue;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) set(pos[i] + dx, pos[j] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
      }
    }
  }
  drawFormat(m, 0); // reserve
  drawVersion(m);
}

function drawFormat(m, bits) {
  const { size, set } = m;
  for (let i = 0; i <= 5; i++) set(8, i, bit(bits, i));
  set(8, 7, bit(bits, 6));
  set(8, 8, bit(bits, 7));
  set(7, 8, bit(bits, 8));
  for (let i = 9; i < 15; i++) set(14 - i, 8, bit(bits, i));
  for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(bits, i));
  for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(bits, i));
  set(8, size - 8, true); // the dark module
}

function drawVersion(m) {
  if (m.version < 7) return;
  const bits = versionBits(m.version);
  for (let i = 0; i < 18; i++) {
    const a = m.size - 11 + (i % 3);
    const b = Math.floor(i / 3);
    m.set(a, b, bit(bits, i));
    m.set(b, a, bit(bits, i));
  }
}

// Visit data module positions in the standard zigzag order.
function forEachDataPosition(size, isFunction, fn) {
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5; // skip the vertical timing column
    const upward = ((right + 1) & 2) === 0;
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const y = upward ? size - 1 - vert : vert;
        if (!isFunction[y][x]) fn(x, y);
      }
    }
  }
}

const MASKS = [
  (x, y) => (x + y) % 2 === 0,
  (x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

function applyMask(modules, isFunction, mask) {
  const f = MASKS[mask];
  const size = modules.length;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) if (!isFunction[y][x] && f(x, y)) modules[y][x] = !modules[y][x];
  }
}

// Standard penalty score (rules N1 to N4).
function penalty(modules) {
  const size = modules.length;
  let score = 0;
  const line = (get) => {
    let run = 1;
    for (let i = 1; i < size; i++) {
      if (get(i) === get(i - 1)) {
        run++;
        if (run === 5) score += 3;
        else if (run > 5) score += 1;
      } else run = 1;
    }
    // 1:1:3:1:1 finder-like pattern with 4 light modules on either side.
    const P1 = [true, false, true, true, true, false, true, false, false, false, false];
    const P2 = [false, false, false, false, true, false, true, true, true, false, true];
    for (let i = 0; i + 11 <= size; i++) {
      let a = true;
      let b = true;
      for (let k = 0; k < 11; k++) {
        const v = get(i + k);
        if (v !== P1[k]) a = false;
        if (v !== P2[k]) b = false;
      }
      if (a) score += 40;
      if (b) score += 40;
    }
  };
  for (let y = 0; y < size; y++) line((i) => modules[y][i]);
  for (let x = 0; x < size; x++) line((i) => modules[i][x]);
  for (let y = 0; y + 1 < size; y++) {
    for (let x = 0; x + 1 < size; x++) {
      const c = modules[y][x];
      if (c === modules[y][x + 1] && c === modules[y + 1][x] && c === modules[y + 1][x + 1]) score += 3;
    }
  }
  let dark = 0;
  for (const row of modules) for (const v of row) if (v) dark++;
  const total = size * size;
  const k = Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1;
  score += k * 10;
  return score;
}

// ---- Data encoding -------------------------------------------------------------

function chooseVersion(byteLength) {
  for (let v = 1; v <= 40; v++) if (byteLength <= byteCapacity(v)) return v;
  return null;
}

// Byte-mode bit stream, terminator, byte padding and 0xEC/0x11 pad codewords.
function dataCodewordsFor(bytes, version) {
  const bits = [];
  const push = (val, len) => { for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
  push(0b0100, 4);
  push(bytes.length, countBits(version));
  for (const b of bytes) push(b, 8);
  const capacityBits = dataCodewords(version) * 8;
  push(0, Math.min(4, capacityBits - bits.length));
  while (bits.length % 8) bits.push(0);
  const out = [];
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0;
    for (let k = 0; k < 8; k++) b = (b << 1) | bits[i + k];
    out.push(b);
  }
  for (let pad = 0xec; out.length < dataCodewords(version); pad ^= 0xec ^ 0x11) out.push(pad);
  return out;
}

// Block structure for a version at level M.
function blockLayout(version) {
  const numBlocks = M_BLOCKS[version];
  const eccLen = M_ECC_PER_BLOCK[version];
  const raw = totalCodewords(version);
  const numShort = numBlocks - (raw % numBlocks);
  const shortLen = Math.floor(raw / numBlocks); // data + ecc in a short block
  const blocks = [];
  for (let i = 0; i < numBlocks; i++) blocks.push(shortLen - eccLen + (i < numShort ? 0 : 1));
  return { numBlocks, eccLen, dataLens: blocks };
}

// Split into blocks, add Reed-Solomon EC to each, and interleave.
function interleave(data, version) {
  const { eccLen, dataLens } = blockLayout(version);
  const blocks = [];
  let k = 0;
  for (const len of dataLens) {
    const d = data.slice(k, k + len);
    k += len;
    blocks.push({ d, e: rsEncode(d, eccLen) });
  }
  const out = [];
  const maxLen = Math.max(...dataLens);
  for (let i = 0; i < maxLen; i++) for (const b of blocks) if (i < b.d.length) out.push(b.d[i]);
  for (let i = 0; i < eccLen; i++) for (const b of blocks) out.push(b.e[i]);
  return out;
}

function encode(text, { mask: forcedMask = null } = {}) {
  const bytes = [...Buffer.from(String(text), 'utf8')];
  const version = chooseVersion(bytes.length);
  if (!version) throw new Error('Too much data for a QR code.');
  const codewords = interleave(dataCodewordsFor(bytes, version), version);

  const m = blankMatrix(version);
  drawFunctionPatterns(m);
  let i = 0;
  forEachDataPosition(m.size, m.isFunction, (x, y) => {
    // Remainder bits (beyond the codewords) stay light.
    m.modules[y][x] = i < codewords.length * 8 ? bit(codewords[i >>> 3], 7 - (i & 7)) : false;
    i++;
  });

  let best = forcedMask;
  if (best == null) {
    let bestScore = Infinity;
    for (let mask = 0; mask < 8; mask++) {
      applyMask(m.modules, m.isFunction, mask);
      drawFormat(m, formatBits(LEVEL, mask));
      const s = penalty(m.modules);
      if (s < bestScore) { bestScore = s; best = mask; }
      applyMask(m.modules, m.isFunction, mask); // undo (XOR)
    }
  }
  applyMask(m.modules, m.isFunction, best);
  drawFormat(m, formatBits(LEVEL, best));
  return { version, size: m.size, mask: best, level: LEVEL, modules: m.modules };
}

module.exports = {
  encode, formatBits, versionBits, rsEncode, rsGenerator, gfMul, EXP, LOG, alignmentPositions, rawDataModules,
  totalCodewords, dataCodewords, byteCapacity, blockLayout, forEachDataPosition, blankMatrix, drawFunctionPatterns,
  MASKS, sizeOf, countBits, ECL,
};
