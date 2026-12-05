'use strict';
// R6 validation for items, types and settings. Pure functions: no database access.
const { isValidDate, isValidTimeZone } = require('./dates');
const { parseCost } = require('./money');
const { isValidTagPrefix } = require('./tags');

const charLength = (s) => [...s].length;
const str = (raw, key) => (raw[key] == null ? '' : String(raw[key])).trim();

function normalizeEmail(email) {
  return String(email == null ? '' : email).trim().toLowerCase();
}

function isValidEmail(email) {
  return typeof email === 'string' && email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function textField(raw, key, label, { required = false, min = 1, max }, errors) {
  const v = str(raw, key);
  if (v === '') {
    if (required) errors.push(`${label} is required.`);
    return null;
  }
  const n = charLength(v);
  if (n < min) errors.push(`${label} must be at least ${min} characters.`);
  if (n > max) errors.push(`${label} can be at most ${max.toLocaleString('en-US')} characters.`);
  return v;
}

function dateField(raw, key, label, errors) {
  const v = str(raw, key);
  if (v === '') return null;
  if (!isValidDate(v)) {
    errors.push(`${label} must be a real date (YYYY-MM-DD).`);
    return undefined; // invalid
  }
  return v;
}

/**
 * Validate the add/edit item form.
 * @param raw form fields (strings)
 * @param types all item types [{id, name, active}]
 * @param currentTypeId the item's current type when editing (may stay even if that type is inactive)
 * @returns {{ values, errors: string[] }}
 */
function validateItemInput(raw, { types, currentTypeId = null }) {
  const errors = [];
  const values = {};

  const typeId = str(raw, 'type_id');
  const type = types.find((t) => t.id === typeId);
  if (!type) errors.push('Choose a type.');
  else if (!type.active && typeId !== currentTypeId) errors.push(`The type ${type.name} is no longer in use. Choose another type.`);
  values.type_id = typeId;

  values.make = textField(raw, 'make', 'Make', { required: true, max: 60 }, errors);
  values.model = textField(raw, 'model', 'Model', { required: true, max: 80 }, errors);
  values.serial_number = textField(raw, 'serial_number', 'Serial number', { max: 80 }, errors);

  const purchase = dateField(raw, 'purchase_date', 'Purchase date', errors);
  values.purchase_date = purchase === undefined ? null : purchase;

  const cost = parseCost(raw.cost);
  if (cost.error) errors.push(cost.error);
  values.cost_cents = cost.error ? null : cost.cents;

  values.supplier = textField(raw, 'supplier', 'Supplier', { max: 80 }, errors);

  const warranty = dateField(raw, 'warranty_end', 'Warranty end', errors);
  values.warranty_end = warranty === undefined ? null : warranty;
  if (purchase && warranty && warranty < purchase) {
    errors.push("Warranty end can't be before the purchase date.");
  }

  values.location = textField(raw, 'location', 'Location', { max: 80 }, errors);
  values.notes = textField(raw, 'notes', 'Notes', { max: 1000 }, errors);

  return { values, errors };
}

function validateTypeName(rawName, types, selfId = null) {
  const name = String(rawName == null ? '' : rawName).trim();
  const errors = [];
  if (name === '') errors.push('Type name is required.');
  else if (charLength(name) > 40) errors.push('Type name can be at most 40 characters.');
  else {
    const clash = types.find((t) => t.id !== selfId && t.name.toLowerCase() === name.toLowerCase());
    if (clash) errors.push(`A type called ${clash.name} already exists.`);
  }
  return { name, errors };
}

function validateSettingsInput(raw) {
  const errors = [];
  const values = {};
  values.company_name = textField(raw, 'company_name', 'Company name', { required: true, max: 80 }, errors);

  const itEmail = normalizeEmail(raw.it_email);
  if (!itEmail) errors.push('IT email is required.');
  else if (!isValidEmail(itEmail)) errors.push('IT email must be a valid email address.');
  values.it_email = itEmail;

  const tz = str(raw, 'time_zone');
  if (!isValidTimeZone(tz)) errors.push('Time zone must be a valid time zone name, like America/New_York.');
  values.time_zone = tz;

  const days = str(raw, 'warranty_notice_days');
  if (!/^\d+$/.test(days) || Number(days) < 1 || Number(days) > 365) {
    errors.push('Warranty notice must be a whole number of days from 1 to 365.');
  }
  values.warranty_notice_days = Number(days);

  const prefix = str(raw, 'tag_prefix');
  if (!isValidTagPrefix(prefix)) {
    errors.push('Tag prefix must be 1 to 10 letters, digits, dots, dashes or underscores.');
  }
  values.tag_prefix = prefix;
  return { values, errors };
}

module.exports = {
  validateItemInput, validateTypeName, validateSettingsInput, normalizeEmail, isValidEmail, charLength,
};
