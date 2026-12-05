import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createApp } from './src/app.js';
import { isDateStr, localToUtc } from './src/time.js';

const here = dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT || 3100);
const dbPath = process.env.DB_PATH || join(here, 'data', 'shift-scheduling.db');

// Development option: SEED_TODAY=2026-10-15 makes "reset to seed data" use the
// spec's own dates (published week of Oct 12, draft week of Oct 19).
let realNow;
if (process.env.NODE_ENV !== 'production' && isDateStr(process.env.SEED_TODAY || '')) {
  realNow = () => localToUtc(process.env.SEED_TODAY, '12:00', 'America/New_York');
}

const app = createApp({ dbPath, realNow });
const server = http.createServer((req, res) => app.handler(req, res));
server.listen(port, () => {
  console.log(`Shift Scheduling on http://localhost:${port} (${app.isDev ? 'development' : 'production'}; database ${dbPath})`);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    server.close();
    app.close();
    process.exit(0);
  });
}
