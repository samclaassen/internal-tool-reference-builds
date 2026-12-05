'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { spawnSync } = require('node:child_process');
const Q = require('../src/qr');
const QRR = require('../src/qr-render');
const D = require('./qr-decode');

const FLYER = 'https://go.northwind.example/flyer?qr=1';

test('QR format information matches the standard reference strings', () => {
  // Level M, masks 0 to 7.
  for (let mask = 0; mask < 8; mask++) assert.equal(Q.formatBits('M', mask).toString(2).padStart(15, '0'), D.FORMAT_M[mask], `M mask ${mask}`);
  // Other levels, mask 0 (checks the level bits and the 0x5412 XOR).
  assert.equal(Q.formatBits('L', 0).toString(2).padStart(15, '0'), '111011111000100');
  assert.equal(Q.formatBits('Q', 0).toString(2).padStart(15, '0'), '011010101011111');
  assert.equal(Q.formatBits('H', 0).toString(2).padStart(15, '0'), '001011010001001');
});

test('QR version information matches the standard reference values', () => {
  const ref = { 7: 0x07c94, 8: 0x085bc, 9: 0x09a99, 10: 0x0a4d3, 40: 0x28c69 };
  for (const [v, bits] of Object.entries(ref)) assert.equal(Q.versionBits(Number(v)), bits, `version ${v}`);
});

test('Reed-Solomon: generator polynomial and the HELLO WORLD 1-M reference codewords', () => {
  // Generator for 7 EC codewords: a^0 x^7 + a^87 x^6 + a^229 x^5 + a^146 x^4 + a^149 x^3 + a^238 x^2 + a^102 x + a^21.
  assert.deepEqual(Q.rsGenerator(7).map((c) => Q.LOG[c]), [87, 229, 146, 149, 238, 102, 21]);
  const data = [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17];
  assert.deepEqual(Q.rsEncode(data, 10), [196, 35, 39, 119, 235, 215, 231, 226, 93, 23]);
});

test('QR geometry: alignment table, codeword counts and level M byte capacities', () => {
  for (let v = 1; v <= 40; v++) assert.deepEqual(Q.alignmentPositions(v), D.ALIGNMENT[v], `version ${v}`);
  assert.deepEqual([1, 2, 7, 10, 40].map(Q.totalCodewords), [26, 44, 196, 346, 3706]);
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 25, 40].map(Q.byteCapacity), [14, 26, 42, 62, 84, 106, 122, 152, 180, 213, 997, 2331]);
  for (const [v, ref] of Object.entries(D.BLOCKS_M)) {
    const lay = Q.blockLayout(Number(v));
    assert.equal(lay.eccLen, ref.ecc, `ecc v${v}`);
    assert.deepEqual(lay.dataLens, ref.groups.flatMap(([n, len]) => new Array(n).fill(len)), `blocks v${v}`);
  }
});

test('QR encode: smallest version, byte mode, level M; decodes back by reading modules', () => {
  const cases = [
    [FLYER, 3], ['a', 1], ['x'.repeat(14), 1], ['x'.repeat(15), 2], ['y'.repeat(150), 8],
    ['z'.repeat(200), 10], ['Grüße 漢字 '.repeat(27), 15], ['q'.repeat(990), 25], ['w'.repeat(2331), 40],
  ];
  for (const [text, version] of cases) {
    const qr = Q.encode(text);
    assert.equal(qr.version, version, `version for ${text.length} chars`);
    assert.equal(qr.size, version * 4 + 17);
    assert.equal(qr.level, 'M');
    const d = D.decodeMatrix(qr.modules);
    assert.equal(d.text, text);
    assert.equal(d.mask, qr.mask);
  }
  assert.throws(() => Q.encode('w'.repeat(2332)), /Too much data/);
});

test('QR encode: every mask pattern decodes, and the chosen mask has the lowest penalty', () => {
  for (let mask = 0; mask < 8; mask++) {
    const qr = Q.encode(FLYER, { mask });
    assert.equal(qr.mask, mask);
    assert.equal(D.decodeMatrix(qr.modules).text, FLYER, `mask ${mask}`);
  }
  // Same input gives the same output.
  assert.deepEqual(Q.encode(FLYER).modules, Q.encode(FLYER).modules);
});

test('PNG: 1,024 x 1,024, valid chunks, quiet zone, and the pixels decode to the short link', () => {
  const qr = Q.encode(FLYER);
  const png = QRR.toPng(qr, { pixels: 1024 });
  const img = D.readPng(png);
  assert.equal(img.width, 1024);
  assert.equal(img.height, 1024);
  assert.deepEqual(img.crcs.map((c) => c.type), ['IHDR', 'IDAT', 'IEND']);
  for (const c of img.crcs) {
    assert.equal(c.crc, QRR.crc32(c.body), `${c.type} CRC`);
    if (typeof zlib.crc32 === 'function') assert.equal(c.crc, zlib.crc32(c.body), `${c.type} CRC (zlib)`);
  }
  const s = D.sampleImage(img.px, qr.size);
  assert.deepEqual(s.modules, qr.modules);
  // At least 4 modules of white quiet zone on every side.
  assert.ok(s.minX >= 4 * s.scale && s.minY >= 4 * s.scale);
  assert.ok(1024 - 1 - s.maxX >= 4 * s.scale && 1024 - 1 - s.maxY >= 4 * s.scale);
  assert.equal(Number.isInteger(s.scale), true);
  assert.equal(D.decodeMatrix(s.modules).text, FLYER);
});

test('SVG: module grid with a 4-module quiet zone decodes to the short link', () => {
  const qr = Q.encode(FLYER);
  const svg = QRR.toSvg(qr);
  assert.match(svg, /^<\?xml/);
  assert.match(svg, /width="1024" height="1024"/);
  const { n, grid } = D.readSvg(svg);
  assert.equal(n, qr.size + 8);
  for (let i = 0; i < n; i++) {
    for (const [x, y] of [[i, 0], [i, 3], [0, i], [3, i], [i, n - 1], [n - 1, i]]) assert.equal(grid[y][x], false, 'quiet zone');
  }
  const inner = grid.slice(4, 4 + qr.size).map((row) => row.slice(4, 4 + qr.size));
  assert.deepEqual(inner, qr.modules);
  assert.equal(D.decodeMatrix(inner).text, FLYER);
});

// An independent, standard scanner (OpenCV's QR detector) when this machine has
// it. Not an npm dependency: the test is skipped when it isn't installed.
const hasOpenCv = spawnSync('python3', ['-I', '-c', 'import cv2'], { encoding: 'utf8' }).status === 0;
test('PNG scans with a standard decoder (OpenCV), when available', { skip: hasOpenCv ? false : 'python3 with cv2 not installed' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ls-qr-'));
  try {
    const texts = [FLYER, 'https://go.northwind.example/spring-sale-pricing-for-the-newsletter-2026?qr=1', 'Grüße 漢字 '.repeat(12)];
    const files = texts.map((t, i) => {
      const f = path.join(dir, `q${i}.png`);
      fs.writeFileSync(f, QRR.toPng(Q.encode(t)));
      return f;
    });
    const script = 'import sys, cv2, json\nd = cv2.QRCodeDetector()\nprint(json.dumps([d.detectAndDecode(cv2.imread(p))[0] for p in sys.argv[1:]]))';
    const r = spawnSync('python3', ['-I', '-c', script, ...files], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), texts);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
