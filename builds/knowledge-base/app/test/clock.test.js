// Section 13: every server-side read of the current time goes through the one now() in src/clock.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, setMeta } from '../src/db.js';
import { createClock } from '../src/clock.js';
import { loadSeed } from '../src/seed.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function sourceFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return sourceFiles(p);
    return e.name.endsWith('.js') ? [p] : [];
  });
}

test('no code outside src/clock.js reads the current time', () => {
  const files = [...sourceFiles(join(root, 'src')), join(root, 'server.js'), ...sourceFiles(join(root, 'scripts'))];
  const offenders = [];
  for (const f of files) {
    if (f.endsWith(join('src', 'clock.js'))) continue;
    const code = readFileSync(f, 'utf8');
    if (/Date\.now\s*\(|new Date\s*\(\s*\)|performance\.now|process\.hrtime/.test(code)) offenders.push(f);
  }
  assert.deepEqual(offenders, []);
});

test('development: now() returns the stored clock; production: real time and no clock controls', () => {
  const db = openDb(':memory:');
  loadSeed(db);
  const dev = createClock(db, { dev: true });
  assert.equal(dev.nowIso(), '2026-10-14T13:00:00Z');
  assert.equal(dev.today(), '2026-10-14');
  dev.plusDay();
  assert.equal(dev.nowIso(), '2026-10-15T13:00:00Z');
  dev.setLocal('2026-11-01', '08:30');
  assert.equal(dev.nowIso(), '2026-11-01T13:30:00Z'); // EST after the fall-back

  const prod = createClock(db, { dev: false });
  setMeta(db, 'dev_clock', '2000-01-01T00:00:00Z');
  assert.notEqual(prod.today(), '2000-01-01');
  assert.throws(() => prod.setLocal('2026-10-14', '09:00'));
  assert.throws(() => prod.plusDay());
  db.close();
});
