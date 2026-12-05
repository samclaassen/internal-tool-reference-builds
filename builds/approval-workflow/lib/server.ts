import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { SqliteStore } from "./sqlite-store";
import { seedAll } from "./engine/seed";
import type { Person } from "./engine/types";

declare global {
  // eslint-disable-next-line no-var
  var __awStore: SqliteStore | undefined;
}

/** One database connection per server process. Seeds on first run. */
export function getStore(): SqliteStore {
  if (!globalThis.__awStore) {
    const store = new SqliteStore(process.env.DATABASE_PATH ?? "approvals.db");
    if (store.listPeople().length === 0) seedAll(store);
    globalThis.__awStore = store;
  }
  return globalThis.__awStore;
}

export const env = {
  SLACK_BOT_TOKEN: process.env.SLACK_BOT_TOKEN,
  SLACK_SIGNING_SECRET: process.env.SLACK_SIGNING_SECRET,
  APP_URL: process.env.APP_URL ?? "http://localhost:3100",
  CRON_SECRET: process.env.CRON_SECRET,
};

/**
 * Sign-in. This reference build only implements the development "sign in as" switcher from Phase 1.
 * Production sign-in (Google, limited to your domain) is NOT implemented here; see README.
 */
export async function currentUser(): Promise<Person | null> {
  const id = (await cookies()).get("aw_user")?.value;
  if (!id) return null;
  const p = getStore().getPerson(id);
  return p && p.active ? p : null;
}

export async function requireUser(): Promise<Person> {
  const me = await currentUser();
  if (!me) redirect("/signin");
  return me;
}

export async function requireAdminUser(): Promise<Person> {
  const me = await requireUser();
  if (!me.is_admin) redirect("/?error=" + encodeURIComponent("Only admins can open that page."));
  return me;
}
