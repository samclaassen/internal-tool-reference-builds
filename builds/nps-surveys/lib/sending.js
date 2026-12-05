'use strict';
// Pure rules for section 7 and R1/R3/R4.
const DAY = 86400000;

function isInternal(email, domain) { return String(email).toLowerCase().endsWith('@' + String(domain).toLowerCase()); }

// R3: due = not unsubscribed, not internal, never surveyed or last surveyed more than throttle_days ago.
function isDue(c, settings, now) {
  if (c.unsubscribed_at) return false;
  if (isInternal(c.email, settings.company_domain)) return false;
  if (!c.last_surveyed_at) return true;
  return now.getTime() - new Date(c.last_surveyed_at).getTime() > settings.throttle_days * DAY;
}
// Never surveyed first, then the longest ago; ties by email so the order is stable.
function orderDue(a, b) {
  if (!a.last_surveyed_at && b.last_surveyed_at) return -1;
  if (a.last_surveyed_at && !b.last_surveyed_at) return 1;
  if (a.last_surveyed_at !== b.last_surveyed_at) return a.last_surveyed_at < b.last_surveyed_at ? -1 : 1;
  return a.email < b.email ? -1 : a.email > b.email ? 1 : 0;
}
function selectDue(contacts, settings, now) {
  const due = contacts.filter((c) => isDue(c, settings, now)).sort(orderDue);
  return { due, batch: due.slice(0, settings.daily_send_limit) };
}
// Is it time for today's send? Weekdays at or after send_time, company time zone.
function sendTimeReached(localParts, sendTime) {
  const [h, m] = String(sendTime || '10:00').split(':').map(Number);
  const wd = localParts.weekday;
  if (wd === 'Sat' || wd === 'Sun') return false;
  return localParts.hh * 60 + localParts.mm >= h * 60 + m;
}
// R1: changes allowed only within 24 hours of the first click.
function canChange(response, now) { return now.getTime() - new Date(response.first_clicked_at).getTime() <= DAY; }

function surveyEmail({ settings, contact, token, baseUrl }) {
  const links = [...Array(11)].map((_, s) => ({ score: s, url: `${baseUrl}/s/${token}/${s}` }));
  const unsub = `${baseUrl}/u/${token}`;
  const subject = `Quick question from ${settings.product_name || settings.company_name}`;
  const body = [
    `Hi ${contact.name.split(' ')[0]},`, '', settings.question, '',
    links.map((l) => `${l.score}: ${l.url}`).join('\n'), '',
    '0 = not at all likely, 10 = extremely likely. One click records your answer.', '',
    `${settings.from_name}`, '', `Unsubscribe: ${unsub}`,
  ].join('\n');
  const headers = { 'List-Unsubscribe': `<${unsub}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click', From: `${settings.from_name} <${settings.from_email}>` };
  return { subject, body, headers, links, unsub };
}

module.exports = { DAY, isInternal, isDue, orderDue, selectDue, sendTimeReached, canChange, surveyEmail };
