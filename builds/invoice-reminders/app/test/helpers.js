import { createServer } from 'node:http';
import { openDb } from '../src/db.js';
import { createApp } from '../src/app.js';
import { createClock } from '../src/clock.js';
import { resetToSeed } from '../src/seed.js';

export const SAMPLE_CSV = `invoice_number,customer,contact_email,issue_date,due_date,amount,balance
INV-1025,Olsen & Co,accounts@olsen.example,2026-08-01,2026-08-31,900.00,900.00
INV-1029,Bluebird Ltd,payables@bluebird.example,2026-08-16,2026-09-15,12000.00,12000.00
INV-1035,Kestrel Schools,finance@kestrel.example,2026-09-01,2026-10-01,3200.00,3200.00
INV-1037,Harbor Clinic,office@harborclinic.example,2026-09-05,2026-10-05,1900.00,1900.00
INV-1041,Acme Corp,ap@acme.example,2026-09-18,2026-10-18,4800.00,4800.00
INV-1043,Pine Labs,accounts@pinelabs.example,2026-10-15,2026-11-14,6500.00,3500.00
INV-1044,Acme Corp,ap@acme.example,2026-10-14,2026-11-13,2200.00,2200.00
INV-1045,Quill Studio,billing@quill.example,2026-10-15,2026-11-14,1500.00,1500.00
INV-1046,Kestrel Schools,finance@kestrel.example,2026-10-15,,800.00,800.00
`;

export const HEADER = 'invoice_number,customer,contact_email,issue_date,due_date,amount,balance';

/** A seeded database with the dev clock at Thu Oct 15 2026 10:00 New York. */
export function seededDb() {
  const db = openDb(':memory:');
  const clock = createClock(db, { dev: true });
  resetToSeed(db, clock);
  return { db, clock };
}

/** Start the app on a random port. */
export async function startApp(opts = {}) {
  const db = opts.db || openDb(':memory:');
  const handler = createApp({ db, dev: true, sessionSecret: 'test-secret', cronSecret: 'test-cron-secret', log: { error() {} }, ...opts });
  const server = createServer(handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const close = () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); });
  return { db, base, close };
}

/** Sign in through the dev switcher and return the session cookie. */
export async function signInAs(base, personId) {
  const res = await fetch(`${base}/dev/sign-in-as`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ person_id: personId }),
  });
  if (res.status !== 200) throw new Error(`sign-in-as failed: ${res.status}`);
  return res.headers.get('set-cookie').split(';')[0];
}

export async function getJson(base, path, cookie) {
  const res = await fetch(`${base}${path}`, { headers: { Accept: 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, redirect: 'manual' });
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { body = text; }
  return { status: res.status, body, headers: res.headers };
}
