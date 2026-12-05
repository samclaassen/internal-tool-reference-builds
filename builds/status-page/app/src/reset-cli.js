// npm run seed: wipe the business data, load the section 14 seed and set the clock back to real time.
import path from 'node:path';
import { openDatabase } from './db.js';
import { resetToSeed } from './seed.js';

const databasePath = process.env.DATABASE_PATH || path.join(process.cwd(), 'data', 'status-page.db');
const db = openDatabase(databasePath);
resetToSeed(db, { baseUrl: process.env.BASE_URL || `http://localhost:${process.env.PORT || 3100}` });
db.close();
console.log(`Seed data loaded into ${databasePath}`);
