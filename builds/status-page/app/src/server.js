// Entry point: node --disable-warning=ExperimentalWarning src/server.js
// Env: PORT (default 3100), DATABASE_PATH (default ./data/status-page.db), CRON_SECRET, NODE_ENV,
//      ALLOWED_EMAIL_DOMAIN (default larkspur.example), BASE_URL (for links in emails and feeds),
//      EMAIL_WEBHOOK_URL / EMAIL_WEBHOOK_TOKEN (email provider; unset = emails are logged), TRUST_PROXY.
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase } from './db.js';
import { ensureSeeded } from './seed.js';
import { createApp, runScheduledWork } from './app.js';
import { now as clockNow } from './clock.js';
import { getSettings } from './model.js';
import { providerFromEnv } from './outbox.js';

// R7: the every-minute job also runs inside the server process, at the top of every minute.
// It is safe to run twice, so an external scheduler can call /api/cron/every-minute as well.
// Each run also delivers queued emails and retries failed ones (section 10).
export function startScheduler(db, { log = console, provider = null } = {}) {
  let timer = null;
  const tick = async () => {
    try {
      const r = await runScheduledWork(db, { now: clockNow(db), tz: getSettings(db).time_zone, provider, log });
      if (r.started.length || r.completed.length || r.reminders.length) log.log(`[job] ${JSON.stringify(r)}`);
    } catch (err) {
      log.error('[job] failed', err);
    }
  };
  const schedule = () => {
    timer = setTimeout(() => {
      tick();
      schedule();
    }, 60000 - (Date.now() % 60000) + 50);
    timer.unref?.();
  };
  tick();
  schedule();
  return () => clearTimeout(timer);
}

export function createServer({ databasePath, env = process.env, scheduler = false, emailProvider = providerFromEnv(env) } = {}) {
  const db = openDatabase(databasePath);
  ensureSeeded(db, { baseUrl: env.BASE_URL || `http://localhost:${env.PORT || 3100}` });
  const server = http.createServer(createApp({ db, env, emailProvider }));
  const stopScheduler = scheduler ? startScheduler(db, { provider: emailProvider }) : null;
  server.on('close', () => {
    if (stopScheduler) stopScheduler();
    try {
      db.close();
    } catch {
      /* already closed */
    }
  });
  return { server, db };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const port = Number(process.env.PORT || 3100);
  const databasePath = process.env.DATABASE_PATH || path.join(process.cwd(), 'data', 'status-page.db');
  const { server } = createServer({ databasePath, env: process.env, scheduler: process.env.DISABLE_SCHEDULER !== '1' });
  server.listen(port, () => {
    const mode = process.env.NODE_ENV === 'production' ? 'production' : 'development (dev tools on)';
    console.log(`Status page listening on http://localhost:${port} · ${mode} · database ${databasePath}`);
  });
  const stop = () => server.close(() => process.exit(0));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
