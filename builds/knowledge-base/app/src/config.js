// Settings come from the environment.
import { resolve } from 'node:path';

export function loadConfig(env = process.env) {
  const production = env.NODE_ENV === 'production';
  const port = Number(env.PORT || 3000);
  const resendKey = env.RESEND_API_KEY || null;
  const emailFrom = env.EMAIL_FROM || null;
  return {
    port,
    // Public address of the app, used for the card links in emails and Slack replies.
    appUrl: (env.APP_URL || `http://localhost:${port}`).replace(/\/+$/, ''),
    // Email provider (section 11). Only Resend's HTTP API is built in; without RESEND_API_KEY and EMAIL_FROM
    // no provider is configured and every email is marked "logged" instead of being sent.
    email: resendKey && emailFrom ? { provider: 'resend', apiKey: resendKey, from: emailFrom } : null,
    // Slack (section 12). In development the signing secret falls back to "dev-signing-secret" (section 13).
    slackSigningSecret: env.SLACK_SIGNING_SECRET || (production ? null : 'dev-signing-secret'),
    slackBotToken: env.SLACK_BOT_TOKEN || null,
    slackApiBase: (env.SLACK_API_BASE || 'https://slack.com/api').replace(/\/+$/, ''),
    databasePath: env.DATABASE_PATH ? env.DATABASE_PATH : resolve(process.cwd(), 'data', 'kb.sqlite'),
    production,
    dev: !production,
    cronSecret: env.CRON_SECRET || null,
    // Production sign-in placeholder: a reverse proxy (e.g. oauth2-proxy with Google sign-in limited to the
    // company domain) authenticates the user and passes their email in this header.
    trustedEmailHeader: (env.TRUSTED_EMAIL_HEADER || 'x-forwarded-email').toLowerCase(),
    allowedEmailDomain: env.ALLOWED_EMAIL_DOMAIN ? env.ALLOWED_EMAIL_DOMAIN.toLowerCase().replace(/^@/, '') : null,
    companyName: (env.COMPANY_NAME || 'Our company').slice(0, 60),
    sessionSecret: env.SESSION_SECRET || 'dev-session-secret',
    bootstrapAdmin: env.BOOTSTRAP_ADMIN_EMAIL
      ? { email: env.BOOTSTRAP_ADMIN_EMAIL.toLowerCase(), name: env.BOOTSTRAP_ADMIN_NAME || env.BOOTSTRAP_ADMIN_EMAIL }
      : null,
  };
}
