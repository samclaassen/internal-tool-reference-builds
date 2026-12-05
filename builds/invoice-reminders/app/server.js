import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { openDb } from './src/db.js';
import { createApp, DEV_CRON_SECRET } from './src/app.js';

const here = dirname(fileURLToPath(import.meta.url));
const dev = process.env.NODE_ENV !== 'production';
const port = Number(process.env.PORT || 3100);
const dbPath = process.env.DB_PATH || join(here, 'data', 'invoice-reminders.db');

if (!dev && !process.env.AUTH_EMAIL_HEADER) {
  console.warn('Production mode: set AUTH_EMAIL_HEADER (the header your sign-in proxy sets with the user\'s email).');
}

if (!dev && !process.env.CRON_SECRET) {
  console.warn('Production mode: set CRON_SECRET; until then the job endpoint /jobs/reminders refuses every call.');
}
// Development uses a fixed, documented CRON_SECRET (dev-cron-secret) unless one is set.
const cronSecret = process.env.CRON_SECRET || (dev ? DEV_CRON_SECRET : null);

const db = openDb(dbPath);
const handler = createApp({
  db,
  dev,
  // In development a fixed secret keeps you signed in across restarts.
  sessionSecret: process.env.SESSION_SECRET || (dev ? 'invoice-reminders-dev-only-secret' : undefined),
  authHeader: process.env.AUTH_EMAIL_HEADER || null,
  emailDomain: process.env.COMPANY_EMAIL_DOMAIN || null,
  secureCookies: !dev,
  cronSecret,
});

const server = createServer(handler);
server.listen(port, () => {
  console.log(`Invoice Reminders listening on http://localhost:${port} (${dev ? 'development' : 'production'}), database ${dbPath}`);
});

// The job is meant to be called every 15 minutes by an external scheduler (cron)
// with the CRON_SECRET header. Set INTERNAL_SCHEDULER=1 to have this process call
// it itself every JOB_INTERVAL_MINUTES (default 15) instead.
let timer = null;
if (process.env.INTERNAL_SCHEDULER === '1') {
  const minutes = Number(process.env.JOB_INTERVAL_MINUTES || 15);
  timer = setInterval(() => {
    handler.runJob('job').then((r) => { if (r.daily_run === 'ran') console.log(`Daily run done for ${r.today}.`); })
      .catch((err) => console.error(err));
  }, minutes * 60 * 1000);
  console.log(`Internal scheduler: the job runs every ${minutes} minutes.`);
}

const shutdown = () => { if (timer) clearInterval(timer); server.close(() => { db.close(); process.exit(0); }); };
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
