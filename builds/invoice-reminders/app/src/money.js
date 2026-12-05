// R1. Money is integer cents. Amounts are parsed from text without floating point.

/** "1200", "1200.5", "1200.50" -> cents. Anything else (signs, $, commas, 3 decimals) -> null. */
export function parseAmountToCents(input) {
  if (typeof input !== 'string') return null;
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(input.trim());
  if (!m) return null;
  const whole = Number(m[1]);
  const frac = Number((m[2] || '').padEnd(2, '0'));
  const cents = whole * 100 + frac;
  return Number.isSafeInteger(cents) ? cents : null;
}

/** 3180000 -> "$31,800.00" */
export function formatCents(cents) {
  const n = Number(cents) || 0;
  const neg = n < 0;
  const abs = Math.abs(n);
  const dollars = Math.floor(abs / 100).toLocaleString('en-US');
  const rest = String(abs % 100).padStart(2, '0');
  return `${neg ? '-' : ''}$${dollars}.${rest}`;
}

/**
 * R1 check for a payment against a balance: balances never go below zero and a
 * payment larger than the balance is refused. (Payments are recorded in Phase 3;
 * this is the rule they will use.)
 */
export function checkPayment(balanceCents, amountCents) {
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {
    return { ok: false, error: 'A payment must be more than $0.00.' };
  }
  if (!Number.isSafeInteger(balanceCents) || balanceCents < 0) {
    return { ok: false, error: 'The invoice balance is invalid.' };
  }
  if (amountCents > balanceCents) {
    return {
      ok: false,
      error: `A payment of ${formatCents(amountCents)} is more than the balance of ${formatCents(balanceCents)}.`,
    };
  }
  const newBalance = balanceCents - amountCents;
  return { ok: true, newBalance, paid: newBalance === 0 };
}
