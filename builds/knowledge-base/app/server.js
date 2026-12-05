// Entry point: node server.js (or npm start).
import { createApp } from './src/app.js';
import { loadConfig } from './src/config.js';

const config = loadConfig(process.env);
const app = createApp(config);
app.server.listen(config.port, () => {
  console.log(`Knowledge base listening on http://localhost:${config.port} (${config.production ? 'production' : 'development'}), database ${config.databasePath}`);
});

const stop = () => app.close().then(() => process.exit(0));
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
