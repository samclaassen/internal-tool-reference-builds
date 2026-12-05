// Entry point: `npm start`. PORT defaults to 3100. Development mode is on unless NODE_ENV=production.
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { openDb } from './db.js';
import { createClock } from './clock.js';
import { createApp } from './app.js';

const here = dirname(fileURLToPath(import.meta.url));
const production = process.env.NODE_ENV === 'production';
const dev = !production;
const port = Number(process.env.PORT || 3100);
const dbPath = process.env.DATABASE_PATH || join(here, '..', 'data', 'feedback.db');

// INBOUND_SECRET protects POST /api/inbound (section 11). Development has a default; production must set it.
const inboundSecret = process.env.INBOUND_SECRET || (dev ? 'dev-inbound-secret' : null);
if (!inboundSecret) {
  console.error('INBOUND_SECRET must be set when NODE_ENV=production.');
  process.exit(1);
}

// CRON_SECRET protects the hourly job endpoint (section 10). Development has a default; in production the
// endpoint answers 503 until it is set.
const cronSecret = process.env.CRON_SECRET || (dev ? 'dev-cron-secret' : null);
if (!cronSecret) console.warn('CRON_SECRET is not set: /api/cron/retry-notifications will answer 503.');

const db = openDb(dbPath);
const clock = createClock(db);
const handler = createApp({ db, clock, dev, inboundSecret, cronSecret, appUrl: process.env.APP_URL || null });

const server = createServer((req, res) => { handler(req, res); });
server.listen(port, () => {
  console.log(`Customer Feedback Inbox listening on http://localhost:${port} (${dev ? 'development: dev controls on' : 'production'})`);
  console.log(`Database: ${dbPath}`);
});

const shutdown = () => server.close(() => { db.close(); process.exit(0); });
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
