import type { RequestStatus, StepStatus } from "./engine/types";
export { formatMoney } from "./engine/actions";

export function parseAmount(raw: string): number {
  const n = Number(raw.replace(/[$,\s]/g, ""));
  return Number.isFinite(n) ? Math.round(n * 100) : NaN;
}

export function age(fromIso: string | null, now = new Date()): string {
  if (!fromIso) return "";
  const h = Math.max(0, (now.getTime() - new Date(fromIso).getTime()) / 3_600_000);
  if (h < 1) return `${Math.max(1, Math.round(h * 60))}m`;
  if (h < 48) return `${Math.round(h)}h`;
  return `${Math.round(h / 24)}d`;
}

export function when(iso: string | null): string {
  if (!iso) return "";
  return new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC" }) + " UTC";
}

export const STATUS_LABEL: Record<RequestStatus, string> = {
  draft: "Draft",
  pending: "Pending",
  changes_requested: "Changes requested",
  approved: "Approved",
  rejected: "Rejected",
  cancelled: "Cancelled",
};

export const STEP_LABEL: Record<StepStatus, string> = {
  waiting: "Waiting",
  active: "Needs decision",
  approved: "Approved",
  rejected: "Rejected",
  changes_requested: "Sent back",
  skipped: "Skipped",
  cancelled: "Cancelled",
};
