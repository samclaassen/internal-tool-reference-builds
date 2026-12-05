// The built-in QR encoder used on labels (section 12).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { encodeQr, qrSvg } from '../src/qr.js';

test('QR: size grows with the data (version 1 is 21 modules, +4 per version)', () => {
  assert.equal(encodeQr('A').version, 1);
  assert.equal(encodeQr('A').size, 21);
  const url = encodeQr('http://localhost:3100/i/GC-32');
  assert.equal(url.version, 3); // 29 bytes in byte mode at level M needs version 3
  assert.equal(url.size, 29);
  assert.equal(encodeQr('x'.repeat(300)).size, encodeQr('x'.repeat(300)).version * 4 + 17);
  assert.throws(() => encodeQr('x'.repeat(3000)), /too long/);
});

test('QR: finder patterns, timing pattern and the dark module are in place', () => {
  const { size, modules } = encodeQr('http://localhost:3100/l/VAN1');
  const finderOk = (x0, y0) => {
    for (let y = 0; y < 7; y++) {
      for (let x = 0; x < 7; x++) {
        const ring = Math.max(Math.abs(x - 3), Math.abs(y - 3));
        if (modules[y0 + y][x0 + x] !== (ring !== 2)) return false;
      }
    }
    return true;
  };
  assert.ok(finderOk(0, 0) && finderOk(size - 7, 0) && finderOk(0, size - 7));
  for (let i = 8; i < size - 8; i++) {
    assert.equal(modules[6][i], i % 2 === 0);
    assert.equal(modules[i][6], i % 2 === 0);
  }
  assert.equal(modules[size - 8][8], true);
});

test('QR: format information carries a valid BCH code for level M', () => {
  const { modules, mask } = encodeQr('http://localhost:3100/i/GC-32');
  // Read the 15 format bits around the top-left finder (bit 14 first).
  const cells = [[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]];
  let bits = 0;
  cells.forEach(([x, y], i) => { if (modules[y][x]) bits |= 1 << i; });
  const raw = bits ^ 0x5412;
  const data = raw >>> 10;
  assert.equal(data >>> 3, 0b00, 'level M');
  assert.equal(data & 7, mask);
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  assert.equal(raw & 0x3ff, rem & 0x3ff);
});

test('QR SVG: accessible name, white quiet zone and the encoded URL', () => {
  const svg = qrSvg('http://x/i/A1', { title: 'QR code for Glass cleaner' }); // 13 bytes: version 1
  assert.match(svg, /^<svg [^>]*role="img" aria-label="QR code for Glass cleaner"/);
  assert.match(svg, /viewBox="0 0 29 29"/); // 21 modules + 4 on each side
  assert.match(svg, /data-qr="http:\/\/x\/i\/A1"/);
  assert.match(svg, /<rect width="29" height="29" fill="#fff"\/>/);
});

// An independent decoder check when OpenCV for Python happens to be installed (development machines).
const hasCv2 = spawnSync('python3', ['-I', '-c', 'import cv2'], { stdio: 'ignore' }).status === 0;
test('QR: codes decode with OpenCV (skipped when python3 + cv2 are not installed)', { skip: !hasCv2 && 'python3 with cv2 not available' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qr-test-'));
  try {
    const texts = ['http://localhost:3100/i/GC-32', 'http://localhost:3100/l/VAN1', 'https://inventory.example.com/i/DS-1G', 'x'.repeat(120)];
    const files = texts.map((t, n) => {
      const qr = encodeQr(t);
      const scale = 6; const quiet = 4; const dim = (qr.size + quiet * 2) * scale;
      const px = Buffer.alloc(dim * dim, 255);
      for (let y = 0; y < qr.size; y++) {
        for (let x = 0; x < qr.size; x++) {
          if (!qr.modules[y][x]) continue;
          for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) px[((y + quiet) * scale + dy) * dim + (x + quiet) * scale + dx] = 0;
        }
      }
      const f = path.join(dir, `q${n}.pgm`);
      fs.writeFileSync(f, Buffer.concat([Buffer.from(`P5 ${dim} ${dim} 255\n`), px]));
      return f;
    });
    const script = `import cv2, sys, json
out = []
for f in sys.argv[1:]:
    img = cv2.imread(f, 0)
    v = cv2.QRCodeDetector().detectAndDecode(img)[0]
    if not v and hasattr(cv2, 'QRCodeDetectorAruco'):
        v = cv2.QRCodeDetectorAruco().detectAndDecode(img)[0]
    out.append(v)
print(json.dumps(out))`;
    const r = spawnSync('python3', ['-I', '-c', script, ...files], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), texts);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
