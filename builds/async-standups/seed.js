'use strict';
// Loads the section 15 seed data: deletes every row, loads the seed and sets
// the development clock to Wed 14 Oct 2026, 14:00 UTC. The development
// toolbar's "Reset to seed data" button runs the same loadSeed().
// Usage: node seed.js   (DB_PATH overrides data/app.db)
const { openDb } = require('./src/db');
const { loadSeed } = require('./src/seed-data');

const db = openDb();
loadSeed(db);
const count = (t) => db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;
console.log(`Seed loaded: ${count('person')} people, ${count('standup')} standups, ${count('check_in')} check-ins, ${count('answer')} answers, ${count('blocker')} blockers.`);
db.close();
