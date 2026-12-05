// Entry point: PORT=3100 CRON_SECRET=dev-cron-secret node src/server.js
import http from 'node:http';
import { createApp, configFromEnv } from './app.js';

const config = configFromEnv();
const app = createApp(config);

const server = http.createServer((req, res) => {
  app.handler(req, res).catch((err) => {
    console.error(err);
    if (!res.headersSent) { res.writeHead(500); }
    res.end();
  });
});

server.listen(config.port, () => {
  console.log(`Inventory Tracker listening on http://localhost:${config.port} (${config.production ? 'production' : 'development'} mode)`);
  console.log(`Database: ${config.dbPath}`);
});

function shutdown() {
  server.close(() => { app.close(); process.exit(0); });
  setTimeout(() => process.exit(0), 2000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
