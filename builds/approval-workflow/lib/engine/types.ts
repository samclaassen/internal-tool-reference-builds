// Data model: blueprint section 5.

export const CATEGORIES = ["Hardware", "Software", "Services", "Travel", "Other"] as const;
export type Category = (typeof CATEGORIES)[number];

export type Person = {
  id: string;
  name: string;
  email: string;
  manager_id: string | null;
  is_admin: boolean;
  slack_user_id: string | null;
  out_of_office_until: string | null; // ISO timestamp
  delegate_id: string | null;
  active: boolean;
};

export type Rule = {
  id: string;
  name: string;
  approver_id: string;
  min_amount_cents: number;
  category: Category | null;
  position: number;
  active: boolean;
};

export type RequestStatus = "draft" | "pending" | "changes_requested" | "approved" | "rejected" | "cancelled";

export type Request = {
  id: string;
  number: number;
  requester_id: string;
  title: string;
  category: Category;
  amount_cents: number;
  vendor: string | null;
  justification: string;
  needed_by: string | null; // YYYY-MM-DD
  link: string | null;
  status: RequestStatus;
  current_step_id: string | null;
  round: number;
  created_at: string;
  submitted_at: string | null;
  decided_at: string | null;
};

export type StepStatus = "waiting" | "active" | "approved" | "rejected" | "changes_requested" | "skipped" | "cancelled";

export type Step = {
  id: string;
  request_id: string;
  round: number;
  position: number;
  name: string;
  assignee_id: string;
  original_assignee_id: string;
  status: StepStatus;
  skip_reason: string | null;
  activated_at: string | null;
  decided_at: string | null;
  last_reminded_at: string | null;
  escalated_at: string | null;
};

export type EventType =
  | "created"
  | "edited"
  | "submitted"
  | "step_activated"
  | "approved"
  | "rejected"
  | "changes_requested"
  | "resubmitted"
  | "cancelled"
  | "commented"
  | "delegated"
  | "reminded"
  | "escalated"
  | "reassigned"
  | "skipped"
  | "completed";

export type Event = {
  id: string;
  request_id: string;
  step_id: string | null;
  actor_id: string | null;
  type: EventType;
  comment: string | null;
  data: Record<string, unknown> | null;
  created_at: string;
};

export type NotificationKind =
  | "step_activated"
  | "approved"
  | "rejected"
  | "changes_requested"
  | "reminder"
  | "escalated"
  | "cancelled"
  | "commented";

export type Notification = {
  id: string;
  person_id: string;
  channel: "email" | "slack" | "in_app";
  kind: NotificationKind;
  request_id: string;
  payload: Record<string, unknown>;
  created_at: string;
  sent_at: string | null;
  error: string | null;
};

export type RequestInput = {
  title: string;
  category: Category;
  amount_cents: number;
  vendor?: string | null;
  justification: string;
  needed_by?: string | null;
  link?: string | null;
};

export class EngineError extends Error {
  constructor(
    public code: "not_found" | "forbidden" | "invalid" | "conflict",
    message: string,
  ) {
    super(message);
  }
}
