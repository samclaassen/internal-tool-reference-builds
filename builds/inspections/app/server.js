'use strict';
// Start: node server.js   (PORT, DB_PATH, PHOTO_DIR, NODE_ENV, COMPANY_EMAIL_DOMAIN,
// GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, BASE_URL)
const { createApp } = require('./src/app');

const port = Number(process.env.PORT) || 3000;
const app = createApp();
app.server.listen(port, () => {
  const mode = process.env.NODE_ENV === 'production' ? 'production' : 'development';
  console.log(`Inspections listening on http://localhost:${port} (${mode}, db ${process.env.DB_PATH || './data/app.db'})`);
});
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { app.close().then(() => process.exit(0)); });
