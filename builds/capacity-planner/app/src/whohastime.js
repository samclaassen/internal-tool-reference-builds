'use strict';
// Who has time (section 8, screen 6): checks the search inputs (R2, at most 26
// weeks) and runs planner.whoHasTime. The search only reads; it never saves.

const { AppError } = require('./context');
const dates = require('./dates');
const planner = require('./planner');

const MSG = {
  realDate: 'Enter a real date.',
  monday: 'Weeks start on a Monday.',
  weekOrder: "The last week can't be before the first week.",
  maxWeeks: 'Pick up to 26 weeks.',
  // Not given by the spec:
  noSkill: 'There is no such skill.',
  tentativeValue: 'Choose whether tentative bookings count as busy.',
};

const MAX_WEEKS = 26;

function bad(message, status = 400) {
  return new AppError(status, message);
}

function checkWeek(value) {
  const v = typeof value === 'string' ? value.trim() : '';
  if (!dates.isRealDate(v)) throw bad(MSG.realDate);
  if (!dates.isMonday(v)) throw bad(MSG.monday);
  return v;
}

const blank = (v) => v == null || (typeof v === 'string' && v.trim() === '');

function parseBool(value) {
  if (value == null || value === '') return true; // ticked by default
  const v = String(value).toLowerCase();
  if (['1', 'true', 'on', 'yes'].includes(v)) return true;
  if (['0', 'false', 'off', 'no'].includes(v)) return false;
  throw bad(MSG.tentativeValue);
}

/** A skill by id or by name (ignoring case); null for "Any skill" (empty or "any"). */
function resolveSkill(ctx, value) {
  if (blank(value) || String(value).trim().toLowerCase() === 'any') return null;
  const v = String(value).trim();
  const found =
    ctx.db.prepare('SELECT id, name FROM skill WHERE id = ?').get(v) ||
    ctx.db.prepare('SELECT id, name FROM skill WHERE name = ? COLLATE NOCASE').get(v);
  if (!found) throw bad(MSG.noSkill, 404);
  return found;
}

/**
 * Check the inputs: {skill, first_week, last_week, count_tentative}.
 * Defaults: any skill; the current week to 3 weeks later; tentative counts as busy.
 * A first week without a last week runs to 3 weeks after it.
 */
function parseInputs(ctx, input) {
  input = input || {};
  const skill = resolveSkill(ctx, input.skill);
  const firstWeek = blank(input.first_week) ? ctx.currentWeek() : checkWeek(input.first_week);
  const lastWeek = blank(input.last_week) ? dates.addDays(firstWeek, 21) : checkWeek(input.last_week);
  if (lastWeek < firstWeek) throw bad(MSG.weekOrder);
  if (dates.daysBetween(firstWeek, lastWeek) / 7 + 1 > MAX_WEEKS) throw bad(MSG.maxWeeks);
  const countTentative = parseBool(input.count_tentative);
  return { skill, firstWeek, lastWeek, countTentative };
}

function search(ctx, input) {
  const p = parseInputs(ctx, input);
  const result = planner.whoHasTime(ctx, {
    skillId: p.skill ? p.skill.id : null,
    firstWeek: p.firstWeek,
    lastWeek: p.lastWeek,
    countTentative: p.countTentative,
  });
  const today = ctx.today();
  const weeksLabel =
    p.firstWeek === p.lastWeek
      ? `week of ${dates.formatWeek(p.firstWeek, today)}`
      : `weeks of ${dates.formatWeek(p.firstWeek, today)} to ${dates.formatWeek(p.lastWeek, today)}`;
  return {
    skill: p.skill,
    weeks_label: weeksLabel,
    ...result,
    empty_text: result.rows.length ? null : 'Nobody on the schedule has this skill.',
  };
}

module.exports = { MSG, MAX_WEEKS, parseInputs, search };
