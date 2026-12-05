// Worker for the R1 concurrency test: its own database connection, released at the same moment
// as another worker, both trying to use the last 2 bottles of glass cleaner at Van 2.
import { workerData, parentPort } from 'node:worker_threads';
import { openDatabase } from '../../src/db.js';
import { createClock } from '../../src/clock.js';
import { createDomain } from '../../src/domain.js';
import { createOutbox } from '../../src/outbox.js';
import { createStock } from '../../src/stock.js';

const { dbPath, barrier, person } = workerData;
const db = openDatabase(dbPath);
const clock = createClock(db);
const outbox = createOutbox({ db, clock, log: () => {} });
const domain = createDomain({ db, clock, outbox });
const stock = createStock({ db, clock, domain, outbox });

Atomics.add(barrier, 0, 1);
while (Atomics.load(barrier, 0) < 100) Atomics.wait(barrier, 0, Atomics.load(barrier, 0), 50);
try {
  stock.use(person, { item: 'GC-32', location_id: 'loc_van2', quantity: '2' });
  parentPort.postMessage({ ok: true, person: person.id });
} catch (err) {
  parentPort.postMessage({ ok: false, person: person.id, message: err.message });
} finally {
  await outbox.deliverQueued();
  db.close();
}
