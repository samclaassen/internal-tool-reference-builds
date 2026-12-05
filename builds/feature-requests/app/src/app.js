import { AppError, normalizeEmail } from './util.js';
import { nowIso, advanceClock, resetClock, offsetMinutes } from './clock.js';
import { getSettings, resetToSeed } from './db.js';
import { logEvent, actorOf } from './events.js';
import { listOutbox, verifyUnsubscribeSig, retryEmail, redactBody } from './outbox.js';
import { STATUS_LABELS } from './util.js';
import * as auth from './auth.js';
import * as posts from './posts.js';
import * as team from './team.js';
import * as accounts from './accounts.js';
import * as changelog from './changelog.js';
import * as exportsMod from './exports.js';
import * as V from './views.js';
import { SEED_CUSTOMERS } from './seed.js';

const SESSION_COOKIE = 'sid';
const MULTI_FIELDS = ['posts'];
const FLASH_COOKIE = 'flash';

function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

async function readBody(req) {
  if (req.method !== 'POST') return {};
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 1_000_000) throw new AppError(413, 'Request too large.');
    chunks.push(c);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  const type = String(req.headers['content-type'] || '');
  if (type.includes('application/json')) {
    try { return raw ? JSON.parse(raw) : {}; } catch { throw new AppError(400, 'Invalid JSON body.'); }
  }
  if (type.includes('text/csv') || type.includes('text/plain')) return { csv: raw }; // accounts import
  const params = new URLSearchParams(raw);
  const out = Object.fromEntries(params);
  // Repeated fields (the changelog post picker's checkboxes) keep every value.
  for (const key of MULTI_FIELDS) if (params.has(key)) out[key] = params.getAll(key);
  return out;
}

function wantsJson(req, path) {
  if (path.startsWith('/api/')) return true;
  const accept = String(req.headers.accept || '');
  const type = String(req.headers['content-type'] || '');
  return type.includes('application/json') || (accept.includes('application/json') && !accept.includes('text/html'));
}

export function createApp({ db, dev = process.env.NODE_ENV !== 'production', baseUrl: fixedBaseUrl = process.env.BASE_URL } = {}) {
  return async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const json = wantsJson(req, path);
    const cookies = parseCookies(req);
    const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
    const setCookies = [];
    const setCookie = (name, value, maxAge) =>
      setCookies.push(`${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax${secure}${maxAge != null ? `; Max-Age=${maxAge}` : ''}`);

    let flash = null;
    if (cookies[FLASH_COOKIE]) {
      try { flash = JSON.parse(Buffer.from(cookies[FLASH_COOKIE], 'base64url').toString('utf8')); } catch { /* ignore */ }
      setCookie(FLASH_COOKIE, '', 0);
    }
    const viewer = auth.viewerFromSession(db, cookies[SESSION_COOKIE]);
    const baseUrl = fixedBaseUrl
      || `${req.headers['x-forwarded-proto'] || 'http'}://${req.headers['x-forwarded-host'] || req.headers.host || 'localhost'}`;

    const extraHeaders = {};
    const send = (status, type, body) => {
      const headers = { 'Content-Type': type, 'Cache-Control': 'no-store', ...extraHeaders };
      if (setCookies.length) headers['Set-Cookie'] = setCookies;
      res.writeHead(status, headers);
      res.end(body);
    };
    const sendJson = (status, obj) => send(status, 'application/json; charset=utf-8', JSON.stringify(obj));
    const page = (status, title, body, pageFlash = flash, who = viewer) => {
      const settings = getSettings(db);
      const devInfo = dev ? {
        team: db.prepare('SELECT name, email, role FROM TeamMember WHERE active = 1 ORDER BY role, name').all(),
        customers: SEED_CUSTOMERS.map((c) => db.prepare('SELECT name, email FROM Customer WHERE email = ?').get(c.email) || c),
        now: nowIso(),
        offset: offsetMinutes(),
      } : null;
      send(status, 'text/html; charset=utf-8', V.layout({ title, viewer: who, settings, flash: pageFlash, dev: devInfo, body }));
    };
    const redirect = (location, flashMsg) => {
      if (flashMsg) setCookie(FLASH_COOKIE, Buffer.from(JSON.stringify(flashMsg)).toString('base64url'));
      const headers = { Location: location };
      if (setCookies.length) headers['Set-Cookie'] = setCookies;
      res.writeHead(303, headers);
      res.end();
    };
    const backPath = (fallback) => {
      try {
        const ref = new URL(req.headers.referer || '');
        if (ref.host === req.headers.host) return ref.pathname + ref.search;
      } catch { /* no referer */ }
      return fallback;
    };
    // Refusal: JSON gets {error} with the status; HTML gets a page showing the message.
    const refuse = (err, renderHtml) => {
      const status = err.status || 500;
      const message = err instanceof AppError ? err.message : 'Something went wrong.';
      if (!(err instanceof AppError)) console.error(err);
      if (err.retryAfterSeconds) extraHeaders['Retry-After'] = String(err.retryAfterSeconds); // Phase 4 limits
      if (json) return sendJson(status, { error: message });
      if (renderHtml) return renderHtml(status, { type: 'error', message });
      return page(status, 'Error', V.messagePage({ heading: status === 404 ? 'Not found' : "That didn't work", text: '',
        links: '<p><a href="/ideas">Back to the board</a></p>' }), { type: 'error', message });
    };

    try {
      const body = await readBody(req);
      const m = (re) => path.match(re);
      let match;

      // ---------- Board ----------
      if (req.method === 'GET' && (path === '/' )) return redirect('/ideas');

      if (req.method === 'GET' && (path === '/ideas' || path === '/api/posts')) {
        const filters = {
          sort: url.searchParams.get('sort') === 'newest' ? 'newest' : 'votes',
          status: url.searchParams.get('status') || 'all',
          q: url.searchParams.get('q') || '',
        };
        const list = posts.listPosts(db, { ...filters, viewer });
        if (json) return sendJson(200, { posts: list });
        return page(200, 'Ideas', V.boardPage({ posts: list, filters, viewer }));
      }

      if (req.method === 'GET' && path === '/ideas/similar') {
        const suggestions = posts.similarPosts(db, url.searchParams.get('q') || '');
        return sendJson(200, { suggestions });
      }

      if (req.method === 'GET' && path === '/ideas/new') {
        if (viewer.type === 'visitor') {
          if (json) return sendJson(401, { error: posts.MSG.signInToPost });
          return redirect('/signin?next=/ideas/new', { type: 'error', message: posts.MSG.signInToPost });
        }
        const title = url.searchParams.get('title') || '';
        return page(200, 'New idea', V.newIdeaPage({ values: { title }, suggestions: title ? posts.similarPosts(db, title) : [], viewer, allowance: posts.postingAllowance(db, viewer) }));
      }

      if (req.method === 'POST' && (path === '/ideas' || path === '/api/posts')) {
        try {
          const created = posts.createPost(db, viewer, { title: body.title, body: body.body });
          if (json) return sendJson(201, { post: created });
          return redirect(`/ideas/${created.number}`, {
            type: 'ok',
            message: viewer.type === 'customer' ? "Your idea is posted, and we've counted your vote." : 'Your idea is posted.',
          });
        } catch (e) {
          if (!json && e.status === 401) return redirect('/signin?next=/ideas/new', { type: 'error', message: e.message });
          return refuse(e, (status, f) => page(status, 'New idea',
            V.newIdeaPage({ values: body, suggestions: posts.similarPosts(db, body.title || ''), viewer, allowance: posts.postingAllowance(db, viewer) }), f));
        }
      }

      // ---------- Post page and actions ----------
      if ((match = m(/^\/(?:ideas|api\/posts)\/(\d+)$/)) && req.method === 'GET') {
        try {
          const view = posts.postView(db, match[1], viewer);
          if (view.redirected) {
            if (json) return sendJson(200, view);
            return redirect(`/ideas/${view.post.number}`);
          }
          if (json) return sendJson(200, view);
          return page(200, view.post.title, V.postPage({ view, viewer }));
        } catch (e) { return refuse(e); }
      }

      if ((match = m(/^\/(?:ideas|api\/posts)\/(\d+)\/voters$/)) && req.method === 'GET') {
        try { return sendJson(200, { voters: posts.listVoters(db, match[1], viewer) }); } catch (e) {
          return sendJson(e.status || 500, { error: e.message });
        }
      }
      if ((match = m(/^\/(?:ideas|api\/posts)\/(\d+)\/internal-comments$/)) && req.method === 'GET') {
        try { return sendJson(200, { comments: posts.listInternalComments(db, match[1], viewer) }); } catch (e) {
          return sendJson(e.status || 500, { error: e.message });
        }
      }

      if ((match = m(/^\/(?:ideas|api\/posts)\/(\d+)\/(vote|unvote|follow|unfollow|comments)$/)) && req.method === 'POST') {
        const [, num, action] = match;
        const renderPost = (status, f) => {
          try {
            const view = posts.postView(db, num, viewer);
            return page(status, view.post.title, V.postPage({ view, viewer }), f);
          } catch {
            return page(status, 'Error', V.messagePage({ heading: "That didn't work", text: '' }), f);
          }
        };
        try {
          let result;
          let okMsg = null;
          if (action === 'vote') { result = posts.vote(db, num, viewer); okMsg = 'Thanks for voting.'; }
          else if (action === 'unvote') { result = posts.unvote(db, num, viewer); okMsg = 'Your vote is removed.'; }
          else if (action === 'follow') { result = posts.follow(db, num, viewer, true); okMsg = "You're following this idea."; }
          else if (action === 'unfollow') { result = posts.follow(db, num, viewer, false); okMsg = 'You stopped following this idea.'; }
          else { result = posts.addComment(db, num, viewer, body.body, { baseUrl }); okMsg = 'Comment posted.'; }
          if (json) return sendJson(action === 'comments' ? 201 : 200, result);
          return redirect(action === 'vote' || action === 'unvote' ? backPath(`/ideas/${result.number}`) : `/ideas/${result.number}`,
            { type: 'ok', message: okMsg });
        } catch (e) {
          if (!json && e.status === 401) {
            return redirect(`/signin?next=${encodeURIComponent(`/ideas/${num}`)}`, { type: 'error', message: e.message });
          }
          return refuse(e, renderPost);
        }
      }

      // ---------- Sign-in (R1) ----------
      if (req.method === 'GET' && path === '/signin') {
        if (viewer.type !== 'visitor') return redirect(viewer.type === 'team' ? '/admin' : '/ideas');
        return page(200, 'Sign in', V.signInPage({ next: url.searchParams.get('next') || '' }));
      }
      if (req.method === 'POST' && (path === '/signin' || path === '/api/signin')) {
        try {
          const r = auth.requestSignIn(db, body.email, { baseUrl, next: body.next });
          if (json) return sendJson(200, { ok: true, email: r.email, message: `We sent a sign-in link to ${r.email}.` });
          return page(200, 'Check your email', V.checkEmailPage({ email: r.email, dev: !!dev }));
        } catch (e) {
          return refuse(e, (status, f) => page(status, 'Sign in', V.signInPage({ email: body.email, next: body.next }), f));
        }
      }
      if (req.method === 'GET' && path === '/signin/verify') {
        try {
          const r = auth.consumeSignIn(db, url.searchParams.get('token'));
          setCookie(SESSION_COOKIE, r.sessionToken, auth.SESSION_DAYS * 86400);
          if (json) return sendJson(200, { ok: true, viewer: r.viewer });
          const dest = r.viewer.type === 'team' ? '/admin' : (r.next || '/ideas');
          return redirect(dest, { type: 'ok', message: `Signed in as ${r.viewer.name || r.viewer.email}.` });
        } catch (e) {
          return refuse(e, (status, f) => page(status, 'Sign-in link', V.messagePage({
            heading: 'Sign-in link not accepted', text: '',
            links: '<p><a class="btn primary" href="/signin" data-testid="request-new-link">Request a new link</a></p>',
          }), f));
        }
      }
      if (req.method === 'POST' && path === '/signout') {
        auth.signOut(db, cookies[SESSION_COOKIE]);
        setCookie(SESSION_COOKIE, '', 0);
        if (json) return sendJson(200, { ok: true });
        return redirect('/ideas', { type: 'ok', message: 'Signed out.' });
      }

      if (req.method === 'GET' && path === '/unsubscribe') {
        const email = normalizeEmail(url.searchParams.get('email'));
        if (!verifyUnsubscribeSig(email, url.searchParams.get('sig'))) {
          return refuse(new AppError(400, "This unsubscribe link isn't valid."));
        }
        try {
          const r = auth.unsubscribe(db, email);
          return page(200, 'Unsubscribed', V.messagePage({
            heading: r.team ? 'Team account' : "You're unsubscribed",
            text: r.team ? 'Team accounts only receive sign-in emails.' : `${email} will no longer get notification emails from us. Sign-in links you request are still sent.`,
          }));
        } catch (e) { return refuse(e); }
      }

      // ---------- Team actions (Phase 2) ----------
      // Shared by the Post page (/ideas/:n/<action>) and the Admin forms (/admin/<action>, post=<n>).
      const fromAdmin = body.from === 'admin' || path.startsWith('/admin/');
      const adminSort = () => (team.ADMIN_SORT_KEYS.includes(url.searchParams.get('sort')) ? url.searchParams.get('sort') : 'votes');
      const renderAdmin = (status, f) => {
        if (viewer.type !== 'team') {
          return page(status, 'Admin', V.messagePage({ heading: "That didn't work", text: '',
            links: '<p><a href="/ideas">Back to the board</a></p>' }), f);
        }
        return page(status, 'Admin', V.adminPage({
          viewer, settings: getSettings(db), sort: adminSort(),
          posts: team.adminPosts(db, viewer, { sort: adminSort() }),
          merged: team.mergedPosts(db, viewer),
          hidden: team.hiddenItems(db, viewer),
        }), f);
      };
      const renderPostOr = (num) => (status, f) => {
        if (fromAdmin) return renderAdmin(status, f);
        try {
          const view = posts.postView(db, num, viewer);
          return page(status, view.post.title, V.postPage({ view, viewer }), f);
        } catch {
          return page(status, 'Error', V.messagePage({ heading: "That didn't work", text: '',
            links: '<p><a href="/ideas">Back to the board</a></p>' }), f);
        }
      };
      const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
      const runTeamAction = (action, num) => {
        switch (action) {
          case 'status': {
            const r = team.changeStatus(db, num, viewer, { status: body.status, note: body.note }, { baseUrl });
            return { r, code: 200, msg: `${r.title} is now ${STATUS_LABELS[r.status]}. Emailed ${plural(r.emails, 'voter or follower', 'voters and followers')}.` };
          }
          case 'merge': {
            const r = team.mergePost(db, num, viewer, { target: body.target }, { baseUrl });
            return { r, code: 200, msg: `Merged #${r.merged} into #${r.number} ${r.title}, which now has ${plural(r.votes, 'vote', 'votes')}. Emailed ${plural(r.emails, 'voter', 'voters')} of the duplicate.` };
          }
          case 'votes-on-behalf': {
            const r = team.addVoteOnBehalf(db, num, viewer, { email: body.email, note: body.note, name: body.name });
            return { r, code: 201, msg: `Vote added for ${r.email}. This idea now has ${plural(r.votes, 'vote', 'votes')}.` };
          }
          case 'internal-comments': {
            const r = team.addInternalComment(db, num, viewer, body.body);
            return { r, code: 201, msg: 'Internal comment added.' };
          }
          case 'hide': return { r: team.setPostHidden(db, num, viewer, true), code: 200, msg: 'This idea is hidden from the board.' };
          case 'unhide': return { r: team.setPostHidden(db, num, viewer, false), code: 200, msg: 'This idea is back on the board.' };
          default: throw new AppError(404, 'Page not found.');
        }
      };

      if (req.method === 'POST'
        && ((match = m(/^\/(?:ideas|api\/posts)\/(\d+)\/(status|merge|votes-on-behalf|internal-comments|hide|unhide)$/))
          || (match = m(/^\/admin\/(status|merge|votes-on-behalf)$/)))) {
        const [action, num] = match.length === 3 && /^\d+$/.test(match[1]) ? [match[2], match[1]] : [match[1], String(body.post ?? '')];
        try {
          if (!num) throw new AppError(400, 'Choose an idea first.');
          const { r, code, msg } = runTeamAction(action, num);
          if (json) return sendJson(code, r);
          return redirect(fromAdmin ? '/admin' : `/ideas/${r.number}`, { type: 'ok', message: msg });
        } catch (e) { return refuse(e, renderPostOr(num || '0')); }
      }

      if (req.method === 'POST' && (match = m(/^\/(?:api\/)?comments\/([A-Za-z0-9_]+)\/(hide|unhide)$/))) {
        const [, id, action] = match;
        const row = db.prepare('SELECT p.number FROM Comment c JOIN Post p ON p.id = c.post_id WHERE c.id = ?').get(id);
        try {
          const r = team.setCommentHidden(db, id, viewer, action === 'hide');
          if (json) return sendJson(200, r);
          return redirect(fromAdmin ? '/admin' : `/ideas/${r.number}`,
            { type: 'ok', message: action === 'hide' ? 'Comment hidden from the board.' : 'Comment is visible again.' });
        } catch (e) { return refuse(e, renderPostOr(row ? String(row.number) : '0')); }
      }

      // ---------- Admin (team only) ----------
      if (req.method === 'GET' && (path === '/admin' || path === '/api/admin/posts')) {
        if (viewer.type === 'visitor' && !json) return redirect('/signin?next=/admin', { type: 'error', message: 'Sign in with your team email to use the admin area.' });
        if (viewer.type !== 'team') return refuse(new AppError(viewer.type === 'visitor' ? 401 : 403, team.MSG.adminTeamOnly));
        if (json) {
          return sendJson(200, {
            posts: team.adminPosts(db, viewer, { sort: adminSort() }),
            merged: team.mergedPosts(db, viewer),
            hidden: team.hiddenItems(db, viewer),
          });
        }
        return renderAdmin(200, flash);
      }

      if (req.method === 'GET' && (path === '/admin/outbox' || path === '/api/admin/outbox')) {
        if (viewer.type === 'visitor' && !json) return redirect('/signin?next=/admin/outbox', { type: 'error', message: 'Sign in with your team email to use the admin area.' });
        if (viewer.type !== 'team' || viewer.role !== 'admin') {
          return refuse(new AppError(viewer.type === 'visitor' ? 401 : 403, team.MSG.outboxAdminOnly));
        }
        const filters = { kind: url.searchParams.get('kind') || '', status: url.searchParams.get('status') || '' };
        const rows = listOutbox(db, filters).map((n) => ({ ...n, body: redactBody(n.body) }));
        if (json) return sendJson(200, { outbox: rows.map(({ seq, ...r }) => ({ ...r })) });
        return page(200, 'Outbox', V.adminOutboxPage({ rows, filters }));
      }

      if (req.method === 'POST' && (match = m(/^\/(?:api\/)?admin\/outbox\/([A-Za-z0-9_]+)\/retry$/))) {
        try {
          if (viewer.type !== 'team' || viewer.role !== 'admin') {
            throw new AppError(viewer.type === 'visitor' ? 401 : 403, team.MSG.outboxAdminOnly);
          }
          if (!retryEmail(db, match[1])) throw new AppError(409, 'Only failed emails can be retried.');
          const n = db.prepare('SELECT status, error FROM Notification WHERE id = ?').get(match[1]);
          logEvent(db, actorOf(viewer), 'email_retried', { notification_id: match[1], status: n.status });
          if (json) return sendJson(200, { id: match[1], status: n.status, error: n.error });
          return redirect('/admin/outbox', { type: n.status === 'failed' ? 'error' : 'ok',
            message: n.status === 'failed' ? `Retry failed: ${n.error}` : `Email ${n.status}.` });
        } catch (e) { return refuse(e); }
      }

      // ---------- Roadmap and changelog (Phase 3; public) ----------
      if (req.method === 'GET' && (path === '/roadmap' || path === '/api/roadmap')) {
        const r = changelog.roadmap(db);
        if (json) return sendJson(200, r);
        return page(200, 'Roadmap', V.roadmapPage({ roadmap: r }));
      }
      if (req.method === 'GET' && (path === '/changelog' || path === '/api/changelog')) {
        const entries = changelog.publishedEntries(db);
        if (json) return sendJson(200, { entries });
        return page(200, 'Changelog', V.changelogPage({ entries, companyName: getSettings(db).company_name }));
      }

      // ---------- Accounts (Phase 3, R4) ----------
      const signInForAdmin = (next) => redirect(`/signin?next=${next}`, { type: 'error', message: 'Sign in with your team email to use the admin area.' });
      const renderAccounts = (status, f, csv = '') => {
        if (viewer.type !== 'team') {
          return page(status, 'Accounts', V.messagePage({ heading: "That didn't work", text: '',
            links: '<p><a href="/ideas">Back to the board</a></p>' }), f);
        }
        return page(status, 'Accounts', V.adminAccountsPage({ viewer, accounts: accounts.listAccounts(db, viewer), csv }), f);
      };
      if (req.method === 'GET' && (path === '/admin/accounts' || path === '/api/admin/accounts')) {
        if (viewer.type === 'visitor' && !json) return signInForAdmin('/admin/accounts');
        try {
          const list = accounts.listAccounts(db, viewer);
          if (json) return sendJson(200, { accounts: list });
          return renderAccounts(200, flash);
        } catch (e) { return refuse(e); }
      }
      if (req.method === 'POST' && (path === '/admin/accounts/import' || path === '/api/admin/accounts/import')) {
        try {
          const r = accounts.importAccounts(db, viewer, body.csv);
          if (json) return sendJson(200, r);
          return redirect('/admin/accounts', { type: 'ok', message:
            `Imported ${plural(r.rows, 'account', 'accounts')}: ${r.created} new, ${r.updated} updated, ${r.unchanged} unchanged. ` +
            `${plural(r.customers_matched, 'customer was', 'customers were')} matched to a different account.` });
        } catch (e) { return refuse(e, (status, f) => renderAccounts(status, f, body.csv || '')); }
      }
      if (req.method === 'POST' && (match = m(/^\/(?:api\/)?admin\/accounts\/([A-Za-z0-9_]+)\/mrr$/))) {
        try {
          const r = accounts.setAccountMrr(db, viewer, match[1], { mrr: body.mrr, mrr_cents: body.mrr_cents });
          if (json) return sendJson(200, r);
          return redirect('/admin/accounts', { type: 'ok', message: `${r.company} is now ${accounts.formatMrr(r.mrr_cents)}.` });
        } catch (e) { return refuse(e, renderAccounts); }
      }

      // ---------- Changelog editor (Phase 3, R6) ----------
      const renderChangelog = (status, f, { editingId = null, values = null } = {}) => {
        if (viewer.type !== 'team') {
          return page(status, 'Changelog editor', V.messagePage({ heading: "That didn't work", text: '',
            links: '<p><a href="/changelog">See the changelog</a></p>' }), f);
        }
        let editing = null;
        if (editingId) { try { editing = changelog.getEntry(db, viewer, editingId); } catch { editing = null; } }
        if (editing && editing.published_at) editing = null;
        return page(status, 'Changelog editor', V.adminChangelogPage({
          viewer, entries: changelog.adminEntries(db, viewer), pickable: changelog.pickablePosts(db, viewer), editing, values,
        }), f);
      };
      if (req.method === 'GET' && (path === '/admin/changelog' || path === '/api/admin/changelog')) {
        if (viewer.type === 'visitor' && !json) return signInForAdmin('/admin/changelog');
        try {
          const entries = changelog.adminEntries(db, viewer);
          if (json) return sendJson(200, { entries, pickable_posts: changelog.pickablePosts(db, viewer) });
          return renderChangelog(200, flash);
        } catch (e) { return refuse(e); }
      }
      if (req.method === 'GET' && (match = m(/^\/(?:api\/)?admin\/changelog\/([A-Za-z0-9_]+)$/))) {
        if (viewer.type === 'visitor' && !json) return signInForAdmin(`/admin/changelog/${match[1]}`);
        try {
          const entry = changelog.getEntry(db, viewer, match[1]);
          if (json) return sendJson(200, { entry });
          if (entry.published_at) return redirect('/admin/changelog', { type: 'error', message: changelog.MSG.publishedReadOnly });
          return renderChangelog(200, flash, { editingId: entry.id });
        } catch (e) { return refuse(e); }
      }
      if (req.method === 'POST' && ((match = m(/^\/(?:api\/)?admin\/changelog$/)) || (match = m(/^\/(?:api\/)?admin\/changelog\/([A-Za-z0-9_]+)$/)))) {
        const id = match[1] || null;
        const fields = { title: body.title, body: body.body, posts: body.posts ?? body.post_numbers };
        try {
          if (body.intent === 'publish' || body.publish === true || body.publish === '1') {
            const r = changelog.saveAndPublish(db, viewer, id, fields, { baseUrl });
            if (json) return sendJson(id ? 200 : 201, r);
            return redirect('/admin/changelog', { type: 'ok', message: `Published "${r.title}". Emailed ${plural(r.emails, 'voter', 'voters')}.` });
          }
          const entry = changelog.saveDraft(db, viewer, id, fields);
          if (json) return sendJson(id ? 200 : 201, { entry });
          return redirect(`/admin/changelog/${entry.id}`, { type: 'ok', message: 'Draft saved.' });
        } catch (e) { return refuse(e, (status, f) => renderChangelog(status, f, { editingId: id, values: fields })); }
      }
      if (req.method === 'POST' && (match = m(/^\/(?:api\/)?admin\/changelog\/([A-Za-z0-9_]+)\/(publish|delete)$/))) {
        const [, id, action] = match;
        try {
          if (action === 'publish') {
            const r = changelog.publishEntry(db, viewer, id, { baseUrl });
            if (json) return sendJson(200, r);
            return redirect('/admin/changelog', { type: 'ok', message: `Published "${r.title}". Emailed ${plural(r.emails, 'voter', 'voters')}.` });
          }
          const r = changelog.deleteDraft(db, viewer, id);
          if (json) return sendJson(200, r);
          return redirect('/admin/changelog', { type: 'ok', message: 'Draft deleted.' });
        } catch (e) { return refuse(e, renderChangelog); }
      }

      // ---------- Development-only controls ----------
      if (path.startsWith('/dev/')) {
        if (!dev) return refuse(new AppError(404, 'Not found.'));
        if (req.method === 'GET' && path === '/dev/outbox') {
          const rows = listOutbox(db);
          if (json) return sendJson(200, { outbox: rows.map(({ seq, ...r }) => ({ ...r })) });
          return page(200, 'Outbox', V.outboxPage({ rows }));
        }
        if (req.method === 'POST' && path === '/dev/reset') {
          resetToSeed(db);
          resetClock();
          setCookie(SESSION_COOKIE, '', 0);
          if (json) return sendJson(200, { ok: true });
          return redirect('/ideas', { type: 'ok', message: 'Reset to seed data. Everyone is signed out and the clock is back to now.' });
        }
        if (req.method === 'POST' && path === '/dev/clock') {
          if (body.reset) resetClock();
          else {
            const minutes = Number(body.minutes);
            if (!Number.isInteger(minutes)) return refuse(new AppError(400, 'Enter a whole number of minutes.'));
            advanceClock(minutes);
          }
          logEvent(db, actorOf(viewer), 'dev_clock_moved', { offset_minutes: offsetMinutes() });
          if (json) return sendJson(200, { ok: true, offset_minutes: offsetMinutes(), now: nowIso() });
          return redirect(backPath('/ideas'), { type: 'ok', message: `Clock is now ${nowIso().replace('T', ' ').slice(0, 16)} UTC (offset ${offsetMinutes()} min).` });
        }
        if (req.method === 'POST' && path === '/dev/login-as') {
          try {
            const r = auth.signInAs(db, body.email);
            setCookie(SESSION_COOKIE, r.sessionToken, auth.SESSION_DAYS * 86400);
            if (json) return sendJson(200, { ok: true, viewer: r.viewer });
            return redirect(r.viewer.type === 'team' ? backPath('/admin') : backPath('/ideas'),
              { type: 'ok', message: `Signed in as ${r.viewer.name || r.viewer.email}.` });
          } catch (e) { return refuse(e); }
        }
      }

      // ---------- CSV exports (Phase 4, section 12; team only) ----------
      const sendCsv = (filename, csv) => {
        extraHeaders['Content-Disposition'] = `attachment; filename="${filename}"`;
        extraHeaders['X-Content-Type-Options'] = 'nosniff';
        return send(200, 'text/csv; charset=utf-8', csv);
      };
      const renderExportRefusal = (status, f) => page(status, 'Export', V.messagePage({
        heading: 'Export not available', text: '',
        links: viewer.type === 'visitor'
          ? `<p><a class="btn primary" href="/signin?next=${encodeURIComponent(path)}" data-testid="export-signin-link">Sign in with your team email</a></p>`
          : '<p><a href="/ideas">Back to the board</a></p>',
      }), f);
      if (req.method === 'GET' && (path === '/admin/export/posts.csv' || path === '/api/admin/export/posts.csv')) {
        try {
          const r = exportsMod.exportPostsCsv(db, viewer, { sort: url.searchParams.get('sort') || 'votes' });
          return sendCsv(r.filename, r.csv);
        } catch (e) { return refuse(e, renderExportRefusal); }
      }
      if (req.method === 'GET' && (match = m(/^\/(?:ideas|api\/posts)\/(\d+)\/voters\.csv$/))) {
        try {
          const r = exportsMod.exportVotersCsv(db, match[1], viewer);
          return sendCsv(r.filename, r.csv);
        } catch (e) { return refuse(e, renderExportRefusal); }
      }

      if (req.method === 'GET' && path === '/healthz') return sendJson(200, { ok: true });

      return refuse(new AppError(404, 'Page not found.'));
    } catch (e) {
      return refuse(e);
    }
  };
}
