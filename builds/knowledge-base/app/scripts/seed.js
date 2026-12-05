// Load the seed data (section 15) into DATABASE_PATH. Deletes every existing row first.
// The development toolbar's "Reset to seed data" runs the same loadSeed() function.
import { openDb } from '../src/db.js';
import { loadSeed } from '../src/seed.js';
import { loadConfig } from '../src/config.js';

const config = loadConfig(process.env);
const db = openDb(config.databasePath);
loadSeed(db);
const count = (t) => db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;
console.log(`Seed loaded into ${config.databasePath}: ${count('person')} people, ${count('collection')} collections, ${count('card')} cards, ${count('card_version')} versions, ${count('card_event')} events, ${count('search_log')} searches.`);
db.close();
