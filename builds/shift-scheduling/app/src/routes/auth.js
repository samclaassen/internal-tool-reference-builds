// Sign-in. In this environment an email form stands in for the real identity
// provider (Google sign-in or magic links). The rule is the spec's: the
// signed-in email must match an active Person; anyone else sees
// "Ask your manager to add you."

import { html } from '../html.js';
import { normalizeEmail } from '../rules.js';
import { managerSchedulePage } from './schedule.js';
import { myShiftsPage } from './requests.js';

export const NOT_ADDED = 'Ask your manager to add you.';

function signinPage(ctx, { email = '', error = null } = {}, status = 200) {
  ctx.page('Sign in', html`
<div class="card" style="max-width:30rem">
  <h1>Sign in</h1>
  ${error ? html`<div class="flash error" role="alert">${error}</div>` : ''}
  <form method="post" action="/signin">
    <label for="email">Work email</label>
    <input id="email" type="email" name="email" value="${email}" autocomplete="email" required autofocus>
    <p class="hint">Stand-in for the company sign-in provider: the email you enter is treated as verified.</p>
    <div class="actions"><button type="submit">Sign in</button></div>
  </form>
</div>`, status);
}

export function register({ route }) {
  route('GET', '/signin', 'public', (ctx) => {
    if (ctx.person) return ctx.redirect('/');
    signinPage(ctx);
  });

  route('POST', '/signin', 'public', (ctx) => {
    const email = normalizeEmail(ctx.form.get('email'));
    const person = email ? ctx.db.prepare('SELECT * FROM person WHERE email = ?').get(email) : null;
    if (!person || !person.active) return signinPage(ctx, { email, error: NOT_ADDED }, 403);
    ctx.endSession();
    ctx.startSession(person.id);
    ctx.redirect('/');
  });

  route('POST', '/signout', 'public', (ctx) => {
    ctx.endSession();
    ctx.redirect('/signin');
  });

  route('GET', '/', 'user', (ctx) => {
    const { person } = ctx;
    // The Schedule is the manager's home (section 9, screen 1).
    if (person.is_manager) return managerSchedulePage(ctx);
    // My shifts is the staff home (section 9, screen 2).
    return myShiftsPage(ctx);
  });
}
