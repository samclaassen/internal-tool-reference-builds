// Email content for section 10. Plain text, times in the page time zone (Settings), signed with the
// company name. Subscriber emails end with the manage link and a one-click unsubscribe link.
import { STATUS_LABELS, UPDATE_STATUS_LABELS } from './status.js';
import { formatDateTime, formatWindow, formatTime } from './time.js';

const prefix = (settings) => `[${settings.page_name}]`;

function footer(settings, { manageLink, unsubscribeLink, extra = [] }) {
  return [
    `— ${settings.company_name}`,
    '',
    ...extra,
    `Manage your subscription: ${manageLink}`,
    `Unsubscribe (one click): ${unsubscribeLink}`,
  ];
}

// ---------- Incidents ----------
export function incidentEmailSubject(settings, status, title) {
  return `${prefix(settings)} ${UPDATE_STATUS_LABELS[status] || status}: ${title}`;
}

// components: [{name, status}] (status optional)
export function incidentEmail({
  settings,
  baseUrl = '',
  number,
  title,
  status,
  message,
  components = [],
  at,
  manageLink = `${baseUrl}/subscription/<your link>`,
  unsubscribeLink = `${baseUrl}/unsubscribe/<your link>`,
}) {
  const tz = settings.time_zone;
  const lines = [`${UPDATE_STATUS_LABELS[status] || status}: ${title}`, '', message, ''];
  if (components.length) {
    lines.push('Affected components:');
    for (const c of components) lines.push(c.status ? `- ${c.name}: ${STATUS_LABELS[c.status] || c.status}` : `- ${c.name}`);
    lines.push('');
  }
  lines.push(`Posted ${formatDateTime(at, tz)}`, '');
  lines.push(
    ...footer(settings, {
      manageLink,
      unsubscribeLink,
      extra: [`Follow this incident: ${baseUrl}/incidents/${number || 'INC-XXXX'}`],
    }),
  );
  return { subject: incidentEmailSubject(settings, status, title), body: lines.join('\n') };
}

// ---------- Maintenance ----------
export const MAINTENANCE_EMAIL_KINDS = ['scheduled', 'reminder', 'started', 'completed', 'cancelled'];

export function maintenanceEmailSubject(settings, kind, m) {
  const tz = settings.time_zone;
  switch (kind) {
    case 'scheduled':
      return `${prefix(settings)} Scheduled maintenance: ${m.title}, ${formatWindow(m.startsAt, m.endsAt, tz)}`;
    case 'reminder':
      return `${prefix(settings)} Starting in 1 hour: ${m.title}`;
    case 'started':
      return `${prefix(settings)} Maintenance in progress: ${m.title}`;
    case 'completed':
      return `${prefix(settings)} Maintenance completed: ${m.title}`;
    case 'cancelled':
      return `${prefix(settings)} Maintenance cancelled: ${m.title}`;
    default:
      throw new Error(`Unknown maintenance email ${kind}`);
  }
}

// m: {number, title, message, startsAt, endsAt, componentNames}
export function maintenanceEmail({ settings, baseUrl = '', kind, m, at, manageLink, unsubscribeLink }) {
  const tz = settings.time_zone;
  const window = formatWindow(m.startsAt, m.endsAt, tz);
  const headline = {
    scheduled: `Scheduled maintenance: ${m.title}`,
    reminder: `Starting in 1 hour: ${m.title}`,
    started: `Maintenance in progress: ${m.title}`,
    completed: `Maintenance completed: ${m.title}`,
    cancelled: `Maintenance cancelled: ${m.title}`,
  }[kind];
  const lines = [headline, ''];
  if (kind === 'started') lines.push(`Started ${formatDateTime(at, tz)}. Planned to end at ${formatTime(m.endsAt, tz)}.`);
  else if (kind === 'completed') lines.push(`Completed ${formatDateTime(at, tz)}. Everything affected is back to normal.`);
  else if (kind === 'cancelled') lines.push(`The maintenance planned for ${window} is cancelled. Nothing will change.`);
  else lines.push(`When: ${window}`);
  if (m.componentNames.length) lines.push(`Affected components: ${m.componentNames.join(', ')}`);
  if (m.message && kind !== 'completed' && kind !== 'cancelled') lines.push('', m.message);
  lines.push('');
  const link = kind === 'completed' ? `${baseUrl}/history#${m.number}` : `${baseUrl}/#${m.number}`;
  lines.push(...footer(settings, { manageLink, unsubscribeLink, extra: [kind === 'cancelled' ? `Status page: ${baseUrl}/` : `Details: ${link}`] }));
  return { subject: maintenanceEmailSubject(settings, kind, m), body: lines.join('\n') };
}

// ---------- Subscribe confirmation (R8) ----------
export function confirmationEmail({ settings, choice, confirmLink, manageLink, unsubscribeLink, expiresAt, alreadyConfirmed = false }) {
  const tz = settings.time_zone;
  const lines = alreadyConfirmed
    ? [
        `This address is already subscribed to ${settings.page_name} for: ${choice.join(', ')}.`,
        '',
        'Someone (hopefully you) asked to subscribe it again. Nothing has changed. To choose different',
        'components, use the manage link below. To confirm the address again, open:',
        confirmLink,
      ]
    : [
        `Someone (hopefully you) asked to get ${settings.page_name} emails for: ${choice.join(', ')}.`,
        '',
        'Confirm your subscription by opening this link:',
        confirmLink,
        '',
        `The link expires on ${formatDateTime(expiresAt, tz)}. Until you confirm, you won't get any emails.`,
        "If you didn't ask for this, ignore this email.",
      ];
  lines.push('', ...footer(settings, { manageLink, unsubscribeLink }));
  return { subject: `Confirm your subscription to ${settings.page_name}`, body: lines.join('\n') };
}

// ---------- Monitor reports (R10): emails to every active team member ----------
// kind says what automation did:
//   draft_created  a problem opened a draft incident (auto-publish off)
//   draft_updated  a different problem updated the open automation draft (auto-publish off)
//   draft_waiting  the draft is still waiting for a person (e.g. the monitor reports recovery)
//   open_unchanged the incident is already published by a person; auto-publish is off, nothing changed
//   published      auto-publish on: the incident was published
//   updated        auto-publish on: an update was posted to the open incident
//   resolved       auto-publish on: "operational" resolved the incident automation opened
//   none           no incident from automation is open (nothing changed)
export function automationEmail({
  settings,
  baseUrl = '',
  componentName,
  status,
  number = null,
  recovery = false,
  kind = recovery ? 'draft_waiting' : 'draft_created',
  templateName = null,
  resultStatus = null,
}) {
  const label = (STATUS_LABELS[status] || status).toLowerCase();
  const isDraft = ['draft_created', 'draft_updated', 'draft_waiting'].includes(kind);
  let ref;
  if (!number || kind === 'none') ref = 'no open incident';
  else if (isDraft) ref = `draft incident ${number}`;
  else if (kind === 'resolved') ref = `incident ${number} resolved`;
  else ref = `incident ${number}`;
  const subject = `Monitor reports ${componentName}: ${label} (${ref})`;
  const first =
    status === 'operational'
      ? `Your monitor reports that ${componentName} has recovered (operational).`
      : `Your monitor reports ${componentName}: ${label}.`;
  const what = {
    draft_created: `Draft incident ${number} was created${templateName ? ` from the template "${templateName}"` : ''}. It is not public: a person needs to publish it or delete it. The public page has not changed.`,
    draft_updated: `Draft incident ${number} now sets ${componentName} to ${label}. It is still not public, and the public page has not changed.`,
    draft_waiting: `Draft incident ${number} is still waiting for a person to publish or delete it. The public page has not changed.`,
    open_unchanged: `${number} is open. Auto-publish is off for ${componentName}, so automation did not change the public page. Post an update if needed.`,
    published: `Auto-publish is on: ${number} was published and ${componentName} now shows ${label} on the public page. Subscribers were emailed.`,
    updated: `Auto-publish is on: an update was posted to ${number} and ${componentName} now shows ${label}.`,
    resolved: `Auto-publish is on: ${number} was resolved and ${componentName} is ${(STATUS_LABELS[resultStatus || 'operational'] || resultStatus).toLowerCase()} again.`,
    none: `No incident opened by automation is waiting for ${componentName}. Nothing changed on the public page.`,
  }[kind];
  const lines = [first, '', what, ''];
  if (number && kind !== 'none') lines.push(`Open it: ${baseUrl}/admin/incidents/${number}`);
  lines.push(`Automation settings: ${baseUrl}/admin/automation`, '', `— ${settings.page_name}`);
  return { subject, body: lines.join('\n') };
}
