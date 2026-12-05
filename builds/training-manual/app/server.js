'use strict';
// Entry point: `node server.js`. Honours PORT (default 3000), DB_PATH (default ./data.db),
// UPLOAD_DIR (default ./uploads), COMPANY_EMAIL_DOMAIN (default harborcoffee.example), APP_URL (links in emails),
// CRON_SECRET (required by the daily job endpoint, /jobs/daily)
// and NODE_ENV.
// node:sqlite prints an ExperimentalWarning on Node 22; keep the console quiet about that one only.
const emitWarning = process.emitWarning;
process.emitWarning = (warning, ...rest) => (String(warning).includes('SQLite is an experimental feature')
  ? undefined : emitWarning.call(process, warning, ...rest));

const { createServer } = require('./src/app');

const port = Number(process.env.PORT) || 3000;
const server = createServer({ logEmails: true });
server.listen(port, () => {
  const mode = server.ctx.dev ? 'development' : 'production';
  console.log(`Training Manual listening on http://localhost:${port} (${mode}, db ${process.env.DB_PATH || './data.db'})`);
});

function shutdown() {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
