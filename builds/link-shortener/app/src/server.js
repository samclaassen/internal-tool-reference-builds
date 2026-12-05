'use strict';
const http = require('node:http');
const { createApp } = require('./app');

const { expireDueLinks } = require('./redirect');

const app = createApp();
const server = http.createServer(app.handler);

// R5: check for links whose expiry has passed once a minute (screens and
// redirects also check on every request).
const sweep = setInterval(() => {
  try { expireDueLinks(app); } catch (err) { console.error('[expiry]', err); }
}, 60 * 1000);
sweep.unref();
server.listen(app.port, () => {
  console.log(`Link Shortener (${app.isDev ? 'development' : 'production'}) listening on http://localhost:${app.port}/admin`);
});

const stop = () => {
  clearInterval(sweep);
  app.recorder.flush(); // write any clicks still queued
  server.close(() => { app.db.close(); process.exit(0); });
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
