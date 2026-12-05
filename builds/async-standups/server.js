'use strict';
// Starts Async Standups on PORT (default 3101).
// NODE_ENV=production removes the development toolbar and its endpoints.
const { createApp } = require('./src/app');

const port = Number(process.env.PORT || 3101);
const app = createApp();
app.server.listen(port, () => {
  console.log(`Async Standups on http://localhost:${port} (${app.production ? 'production' : 'development'})`);
});
