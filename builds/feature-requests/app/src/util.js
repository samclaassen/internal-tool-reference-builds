import { randomUUID, randomBytes, createHash } from 'node:crypto';

export class AppError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function newId(prefix) {
  return `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
}

export function randomToken() {
  return randomBytes(32).toString('base64url');
}

export function sha256(s) {
  return createHash('sha256').update(String(s)).digest('hex');
}

export function normalizeEmail(raw) {
  return String(raw ?? '').trim().toLowerCase();
}

export function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254;
}

export function emailDomain(email) {
  return email.slice(email.lastIndexOf('@') + 1);
}

export function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export const STATUSES = ['under_review', 'planned', 'in_progress', 'shipped', 'declined'];
export const STATUS_LABELS = {
  under_review: 'Under review',
  planned: 'Planned',
  in_progress: 'In progress',
  shipped: 'Shipped',
  declined: 'Declined',
};
export const CLOSED_STATUSES = new Set(['shipped', 'declined']);
