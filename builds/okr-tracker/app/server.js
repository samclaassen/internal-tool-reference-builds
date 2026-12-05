'use strict';
// OKR Tracker server. PORT (default 3000), DEV (default 1), DB_PATH (default data/okr.db),
// APP_URL (links in emails), EMAIL_WEBHOOK_URL (optional email provider; without it emails are logged),
// CRON_SECRET (enables POST /jobs/hourly; send it in the X-Cron-Secret header).

// node:sqlite prints an ExperimentalWarning on load; hide only that one.
const originalEmit = process.emitWarning;
process.emitWarning = function (warning, ...args) {
  const msg = typeof warning === 'string' ? warning : warning && warning.message;
  if (msg && msg.includes('SQLite is an experimental feature')) return;
  return originalEmit.call(process, warning, ...args);
};

const path = require('node:path');
const { createApp } = require('./src/app');

const port = Number(process.env.PORT || 3000);
const dev = (process.env.DEV ?? '1') !== '0';
const dbPath = process.env.DB_PATH || path.join(__dirname, 'data', 'okr.db');

const appUrl = process.env.APP_URL || `http://localhost:${port}`;
const { server } = createApp({ dbPath, dev, appUrl });
server.listen(port, () => {
  console.log(`OKR Tracker listening on http://localhost:${port} (${dev ? 'development' : 'production'} mode, database ${dbPath})`);
});
