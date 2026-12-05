import http from 'node:http';
import { openDb, ensureSeeded } from './src/db.js';
import { createApp } from './src/app.js';

const PORT = Number(process.env.PORT || 3000);
const DB_PATH = process.env.DB_PATH || './data.db';
const dev = process.env.NODE_ENV !== 'production';

const db = openDb(DB_PATH);
ensureSeeded(db);

const server = http.createServer(createApp({ db, dev }));
server.listen(PORT, () => {
  console.log(`Feature Requests listening on http://localhost:${PORT} (db: ${DB_PATH}, ${dev ? 'development' : 'production'})`);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    server.close();
    try { db.close(); } catch { /* already closed */ }
    process.exit(0);
  });
}
