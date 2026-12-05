// Entry point: node server.js  (PORT defaults to 3100; development mode unless NODE_ENV=production)
// The scheduled job is GET or POST /api/cron/tick with the CRON_SECRET header; call it hourly.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './src/app.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT || 3100);
// deliverAfterCommit: send each action's notifications as soon as it commits (section 11).
const app = createApp({ dataDir: process.env.DATA_DIR || path.join(here, 'data'), deliverAfterCommit: true });

app.server.listen(port, () => {
  console.log(`Client Onboarding Tracker listening on http://localhost:${port} (${app.dev ? 'development' : 'production'} mode)`);
});

function shutdown() {
  app.close().then(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
