'use strict';
const { createApp } = require('./src/app');

const port = Number(process.env.PORT) || 3000;
const app = createApp();
app.server.listen(port, () => {
  const mode = app.cfg.dev ? 'development' : 'production';
  console.log(`Timesheets listening on http://localhost:${port} (${mode})`);
});

function shutdown() {
  app.server.close(() => { try { app.db.close(); } catch { /* ignore */ } process.exit(0); });
  setTimeout(() => process.exit(0), 2000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
