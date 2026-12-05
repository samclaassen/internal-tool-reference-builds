import http from 'node:http';
import { createApp, loadConfig } from './app.js';

const config = loadConfig();
const app = createApp(config);
const server = http.createServer((req, res) => app.handle(req, res));

server.listen(config.port, () => {
  console.log(`Employee Onboarding listening on http://localhost:${config.port} (${config.production ? 'production' : 'development'}; database ${config.databasePath})`);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    server.close(() => { app.close(); process.exit(0); });
    setTimeout(() => process.exit(0), 2000).unref();
  });
}
