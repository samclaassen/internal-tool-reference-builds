import { openDb } from '../src/db.js';
import { createClock } from '../src/clock.js';
import { loadSeed } from '../src/seed.js';
import { createServices } from '../src/services.js';

// A fresh in-memory database with the seed loaded, a fixed real clock and the services.
export function setup({ realNow = Date.parse('2026-10-28T14:00:00Z') } = {}) {
  const db = openDb(':memory:');
  const clock = createClock(db, { realNow: () => realNow });
  const ids = loadSeed(db, clock);
  const svc = createServices(db, clock, { quiet: true });
  const person = (name) => svc.listPeople().find((p) => p.name === name);
  const customer = (name) => svc.getCustomerByName(name);
  return { db, clock, ids, svc, person, customer };
}
