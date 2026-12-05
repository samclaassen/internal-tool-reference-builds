'use strict';
// Performance Reviews (Phases 1 to 4). Start: node server.js   (PORT, DB_PATH, NODE_ENV)
const http = require('node:http');
const { createApp } = require('./lib/app');

const port = Number(process.env.PORT || 3000);
const dbPath = process.env.DB_PATH || './data.db';
const app = createApp({ dbPath, env: process.env });

const server = http.createServer((req, res) => { app.handle(req, res); });
server.listen(port, () => {
  console.log(`Performance Reviews listening on http://localhost:${port} (${app.isDev ? 'development' : 'production'}, db ${dbPath})`);
});

function shutdown() {
  server.close(() => { app.close(); process.exit(0); });
  setTimeout(() => process.exit(0), 2000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
