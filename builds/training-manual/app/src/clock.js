'use strict';
// Section 11: every "now" read goes through now(), which adds the development clock offset.
const { localDate } = require('./dates');

const DAY_MS = 86400000;

function getOffsetMs(ctx) {
  if (!ctx.dev) return 0; // the offset only exists in development
  const row = ctx.db.prepare("SELECT value FROM dev_state WHERE key = 'clock_offset_ms'").get();
  return row ? Number(row.value) : 0;
}

function setOffsetMs(ctx, ms) {
  ctx.db.prepare(`INSERT INTO dev_state (key, value) VALUES ('clock_offset_ms', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(String(Math.round(ms)));
}

// The real (un-offset) time. Tests may pin it with createServer({ baseNow: () => ms }).
function realNowMs(ctx) {
  return ctx && ctx.baseNow ? ctx.baseNow() : Date.now();
}

function now(ctx) {
  return new Date(realNowMs(ctx) + getOffsetMs(ctx));
}

function nowIso(ctx) {
  return now(ctx).toISOString();
}

function timeZone(ctx) {
  const row = ctx.db.prepare('SELECT time_zone FROM settings WHERE id = 1').get();
  return row ? row.time_zone : 'UTC';
}

// Today's calendar date in the company time zone.
function today(ctx) {
  return localDate(now(ctx), timeZone(ctx));
}

module.exports = { DAY_MS, getOffsetMs, setOffsetMs, realNowMs, now, nowIso, today, timeZone };
