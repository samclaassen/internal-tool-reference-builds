'use strict';
// The dependency-free QR encoder (lib/qr.js): a known reference matrix, known codewords, and decoding.
const test = require('node:test');
const assert = require('node:assert/strict');
const { encodeQr, qrSvg, rsDivisor, rsRemainder, formatBitsFor, versionBitsFor, numDataCodewords } = require('../lib/qr');
const { decodeQr, modulesFromSvg } = require('../test-support/qr-decode');

const toRows = (q) => q.modules.map((r) => r.map((b) => (b ? '1' : '0')).join(''));

// Reference: "http://localhost:3101/items/NW-0004", byte mode, level M, as produced by an independent encoder
// (OpenCV 4.13 cv2.QRCodeEncoder, MODE_BYTE, CORRECT_LEVEL_M), read module by module. Version 3, mask 3.
const REFERENCE_URL = 'http://localhost:3101/items/NW-0004';
const REFERENCE = [
  '11111110111000011111101111111',
  '10000010100110110100001000001',
  '10111010001111110010101011101',
  '10111010100010000101001011101',
  '10111010010111000111101011101',
  '10000010000100101011101000001',
  '11111110101010101010101111111',
  '00000000100011101100100000000',
  '10110111001101100111101001011',
  '10001001100000000011011110001',
  '01011111101100100110101100110',
  '01100101000001101011001111001',
  '01010011011010011100100001100',
  '11011001100001010001101000011',
  '10111010110100101011110101111',
  '01110000010001010000001010010',
  '11111010110110001010010110010',
  '01010001011111011010010100110',
  '10111111001110010110110101100',
  '00101101101110000111111100100',
  '11110011001011000101111111100',
  '00000000111111100111100011111',
  '11111110100001001011101011010',
  '10000010101000000011100010010',
  '10111010011100100000111110110',
  '10111010101010110000010111001',
  '10111010111011000111110101001',
  '10000010000010101011100101010',
  '11111110101011001110100010010',
];

test('QR: matches an independent reference matrix (version 3-M, mask 3)', () => {
  const q = encodeQr(REFERENCE_URL, { ecl: 'M' });
  assert.equal(q.version, 3);
  assert.equal(q.mask, 3);
  const mine = toRows(q);
  const n = mine.length;
  assert.equal(n, REFERENCE.length);
  const diffs = [];
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (mine[y][x] !== REFERENCE[y][x]) diffs.push([x, y]);
  // Version 3 has 7 remainder bits after the last codeword (the last 7 modules of the zigzag, in columns 0-1 just
  // above the bottom-left finder). The standard sets them to 0 and decoders ignore them; the reference encoder
  // fills one of them differently. Every other module must match exactly.
  const remainder = [[0, n - 12], [1, n - 11], [0, n - 11], [1, n - 10], [0, n - 10], [1, n - 9], [0, n - 9]].map(String);
  assert.ok(diffs.length <= 1, `differences: ${JSON.stringify(diffs)}`);
  for (const d of diffs) assert.ok(remainder.includes(String(d)), `difference outside the remainder bits: ${d}`);
  assert.equal(decodeQr(q.modules).text, REFERENCE_URL);
  assert.equal(decodeQr(REFERENCE.map((r) => [...r].map((c) => c === '1'))).text, REFERENCE_URL);
});

test('QR: Reed-Solomon codewords match the published "HELLO WORLD" 1-M example', () => {
  const data = [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17];
  assert.deepEqual(rsRemainder(data, rsDivisor(10)), [196, 35, 39, 119, 235, 215, 231, 226, 93, 23]);
});

test('QR: format and version information match the standard tables', () => {
  assert.equal(formatBitsFor('M', 0).toString(2).padStart(15, '0'), '101010000010010');
  assert.equal(formatBitsFor('L', 0).toString(2).padStart(15, '0'), '111011111000100');
  assert.equal(formatBitsFor('H', 7).toString(2).padStart(15, '0'), '000100000111011');
  assert.equal(versionBitsFor(7).toString(2).padStart(18, '0'), '000111110010010100');
  assert.equal(numDataCodewords(1, 'M'), 16);
  assert.equal(numDataCodewords(3, 'M'), 44);
  assert.equal(numDataCodewords(40, 'L'), 2956);
});

test('QR: every version, level and mask decodes back to the input', () => {
  let checked = 0;
  for (let v = 1; v <= 40; v += 1) {
    for (const ecl of ['L', 'M', 'Q', 'H']) {
      const text = 'https://fernway.example/items/' + 'x'.repeat(Math.max(0, v * v * 3 - 30));
      let q;
      try { q = encodeQr(text, { ecl, minVersion: v }); } catch { continue; }
      const d = decodeQr(q.modules);
      assert.equal(d.text, text, `v${v}-${ecl}`);
      assert.equal(d.ecl, ecl);
      assert.equal(d.version, q.version);
      checked++;
    }
  }
  for (let mask = 0; mask < 8; mask++) {
    const q = encodeQr(REFERENCE_URL, { ecl: 'M', mask });
    assert.equal(decodeQr(q.modules).text, REFERENCE_URL);
    assert.equal(decodeQr(q.modules).mask, mask);
  }
  const utf8 = 'Fernway · NW-0042 · Zürich ✓';
  assert.equal(decodeQr(encodeQr(utf8, { ecl: 'L' }).modules).text, utf8);
  assert.ok(checked > 100);
});

test('QR: the SVG carries the URL in data-qr-url and draws the same modules', () => {
  const url = 'https://equipment.fernway.example/items/NW-0004';
  const q = encodeQr(url, { ecl: 'M' });
  const svg = qrSvg(q, { attrs: { 'data-testid': 'label-qr', 'data-qr-url': url } });
  assert.match(svg, /^<svg [^>]*data-qr-url="https:\/\/equipment\.fernway\.example\/items\/NW-0004"/);
  assert.equal(q.version, 4);
  assert.match(svg, /viewBox="0 0 41 41"/); // version 4 (33 modules) + a 4-module quiet zone on each side
  assert.deepEqual(modulesFromSvg(svg), q.modules);
  assert.equal(decodeQr(modulesFromSvg(svg)).text, url);
  assert.throws(() => encodeQr('x'.repeat(3000), { ecl: 'M' }), /too long/);
});
