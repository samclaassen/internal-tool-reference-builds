// The /kb Slack slash command and Slack account linking (section 12).
import { createHmac, timingSafeEqual } from 'node:crypto';
import { getCollection } from './admin-ops.js';
import { getCardByNumber, canSeeCard, trustOf, kb } from './card-ops.js';
import { runSearch } from './search-ops.js';
import { displayQuery } from './search.js';
import { cardLink } from './notifications.js';

export const MAX_SKEW_SECONDS = 5 * 60;
export const MESSAGES = {
  notLinked: "Your Slack account isn't linked to the knowledge base. Ask an admin to link it in Admin → People.",
  help: 'Try /kb how do I connect to the VPN, or /kb post KB-101.',
  noTerms: 'Type a word to search for.',
  notConfigured: "Slack isn't configured. Set SLACK_BOT_TOKEN first.",
};

// ---------- step 1: the signature ----------

/** `v0=` + hex HMAC-SHA256 of `v0:{timestamp}:{raw body}` with the signing secret. */
export function slackSignature(secret, timestamp, rawBody) {
  return `v0=${createHmac('sha256', secret).update(`v0:${timestamp}:${rawBody}`, 'utf8').digest('hex')}`;
}

/**
 * Verify a Slack request (section 12 step 1). False when the secret is missing, the timestamp isn't a whole
 * number of seconds or is more than 5 minutes from now, or the signature doesn't match (constant-time).
 */
export function verifySlackRequest({ secret, timestamp, signature, rawBody, nowMs }) {
  if (!secret || typeof timestamp !== 'string' || typeof signature !== 'string') return false;
  if (!/^\d{1,12}$/.test(timestamp)) return false;
  if (Math.abs(Math.floor(nowMs / 1000) - Number(timestamp)) > MAX_SKEW_SECONDS) return false;
  const expected = Buffer.from(slackSignature(secret, timestamp, rawBody), 'utf8');
  const given = Buffer.from(signature, 'utf8');
  if (expected.length !== given.length) return false;
  return timingSafeEqual(expected, given);
}

// ---------- step 3: the reply ----------

/** Slack treats &, < and > as control characters in message text; typed text must be escaped. */
export function slackEscape(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** The body's first 300 characters on one line, cut at a space, with "…" when it is longer. */
export function excerpt(body, max = 300) {
  const flat = String(body ?? '').replace(/\s+/g, ' ').trim();
  const chars = [...flat];
  if (chars.length <= max) return flat;
  let cut = chars.slice(0, max).join('');
  const space = cut.lastIndexOf(' ');
  if (space > 0) cut = cut.slice(0, space);
  return `${cut.trimEnd()}…`;
}

const ephemeral = (text) => ({ response_type: 'ephemeral', text });

/** Find the active person with this Slack user ID (step 2). */
export function slackPerson(db, userId) {
  if (!userId) return null;
  return db.prepare('SELECT * FROM person WHERE slack_user_id = ? AND active = 1').get(String(userId)) || null;
}

function postCard(db, clock, person, number) {
  const card = getCardByNumber(db, number);
  const collection = card ? getCollection(db, card.collection_id) : null;
  if (!card || card.status !== 'published' || !canSeeCard(db, person, card, collection)) {
    return ephemeral(`No card ${kb(number)} found.`);
  }
  if (collection.visibility !== 'everyone') {
    return ephemeral(`${kb(card.number)} is in a collection not everyone can see, so it can't be posted to a channel.`);
  }
  const t = trustOf(db, card, { today: clock.today(), timeZone: clock.timeZone(), collection });
  return {
    response_type: 'in_channel',
    text: [
      `${kb(card.number)} ${slackEscape(card.title)}`,
      slackEscape(t.text),
      slackEscape(excerpt(card.body)),
      cardLink(db, card.number),
    ].join('\n'),
  };
}

function searchReply(db, clock, person, text) {
  const result = runSearch(db, clock, person, text); // writes the SearchLog row (R14)
  const shown = slackEscape(displayQuery(text));
  if (result.message) return ephemeral(MESSAGES.noTerms);
  if (!result.results.length) return ephemeral(`No cards match "${shown}".`);
  const head = result.total === 1 ? `1 card matches "${shown}":` : `${result.total} cards match "${shown}":`;
  const lines = result.results.slice(0, 3).map(({ card }) =>
    `${kb(card.number)} ${slackEscape(card.title)} · ${card.trust === 'verified' ? 'Verified' : 'Unverified'} · ${cardLink(db, card.number)}`);
  return ephemeral([head, ...lines].join('\n'));
}

/** Steps 2 and 3 for a verified request: params are the form fields Slack sent. */
export function slackReply(db, clock, params) {
  const person = slackPerson(db, params.user_id);
  if (!person) return ephemeral(MESSAGES.notLinked);
  const text = String(params.text ?? '').trim();
  if (!text || /^help$/i.test(text)) return ephemeral(MESSAGES.help);
  const post = /^post\s+(?:kb-?)?(\d{1,9})$/i.exec(text);
  if (post) return postCard(db, clock, person, Number(post[1]));
  return searchReply(db, clock, person, text);
}

/**
 * POST /api/slack/command. Returns { status, json } (401 with no body work when the signature check fails).
 */
export function handleSlackCommand({ db, clock, secret, headers, rawBody }) {
  const ok = verifySlackRequest({
    secret,
    timestamp: headers['x-slack-request-timestamp'],
    signature: headers['x-slack-signature'],
    rawBody,
    nowMs: clock.nowMs(),
  });
  if (!ok) return { status: 401, json: null };
  const params = Object.fromEntries(new URLSearchParams(rawBody));
  return { status: 200, json: slackReply(db, clock, params) };
}

// ---------- linking people (setup step 3) ----------

/**
 * Admin → People → Link Slack accounts: users.lookupByEmail for each active person without a slack_user_id.
 * Stores user.id when ok is true, otherwise the error in slack_lookup_error.
 */
export async function linkSlackAccounts({ db, token, apiBase = 'https://slack.com/api', fetchImpl = fetch }) {
  if (!token) return { configured: false, linked: [], failed: [] };
  const people = db.prepare(`SELECT * FROM person WHERE active = 1 AND (slack_user_id IS NULL OR slack_user_id = '')
    ORDER BY name COLLATE NOCASE`).all();
  const linked = [];
  const failed = [];
  for (const p of people) {
    let error = null;
    let userId = null;
    try {
      const res = await fetchImpl(`${apiBase}/users.lookupByEmail?email=${encodeURIComponent(p.email)}`, {
        method: 'GET',
        headers: { authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(10000),
      });
      const data = await res.json().catch(() => null);
      if (data && data.ok === true && data.user && data.user.id) userId = String(data.user.id);
      else error = (data && data.error) || `http_${res.status}`;
    } catch (err) {
      error = `request_failed: ${String((err && err.message) || err).slice(0, 200)}`;
    }
    if (userId) {
      const clash = db.prepare('SELECT name FROM person WHERE slack_user_id = ? AND id <> ?').get(userId, p.id);
      if (clash) {
        error = `${userId} is already linked to ${clash.name}.`;
      } else {
        db.prepare('UPDATE person SET slack_user_id = ?, slack_lookup_error = NULL WHERE id = ?').run(userId, p.id);
        linked.push({ name: p.name, slack_user_id: userId });
        continue;
      }
    }
    db.prepare('UPDATE person SET slack_lookup_error = ? WHERE id = ?').run(error, p.id);
    failed.push({ name: p.name, error });
  }
  return { configured: true, linked, failed };
}

export function describeLinkResult(r) {
  if (!r.configured) return MESSAGES.notConfigured;
  const total = r.linked.length + r.failed.length;
  if (!total) return 'Everyone active is already linked to Slack.';
  const parts = [`Linked ${r.linked.length} of ${total} ${total === 1 ? 'person' : 'people'}.`];
  if (r.failed.length) parts.push(`Not linked: ${r.failed.map((f) => `${f.name} (${f.error})`).join(', ')}.`);
  return parts.join(' ');
}
