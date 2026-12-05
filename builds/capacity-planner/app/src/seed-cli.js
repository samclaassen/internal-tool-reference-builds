'use strict';
// `npm run seed`: wipe the database and load the section 14 seed data.
const path = require('node:path');
const { openDatabase } = require('./db');
const { createContext } = require('./context');
const { loadSeed } = require('./seed');

const dbPath = process.env.DATABASE_PATH || path.join(__dirname, '..', 'data', 'capacity-planner.db');
const db = openDatabase(dbPath);
const ctx = createContext({ db, production: process.env.NODE_ENV === 'production', timeZone: process.env.TEAM_TIME_ZONE || 'America/New_York' });
loadSeed(ctx);
console.log(`Loaded seed data into ${dbPath}`);
