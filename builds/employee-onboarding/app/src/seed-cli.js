// `npm run seed`: replace all data with the section 14 seed (development only).
import { createApp, loadConfig } from './app.js';

const config = loadConfig();
if (config.production) {
  console.error('Refusing to load seed data in production.');
  process.exit(1);
}
const app = createApp(config);
const { seedDay, starts } = app.resetToSeed();
console.log(`Seed loaded for ${seedDay} into ${config.databasePath}. Start dates: Priya ${starts.priya}, Leo ${starts.leo}, Kai ${starts.kai}. Clock set to 08:00 team time.`);
app.close();
