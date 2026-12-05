import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";
import { currentUser, getStore } from "@/lib/server";
import { signInAs, signOut } from "./actions";

export const metadata: Metadata = { title: "Approvals", description: "Reference build of the Approval Workflow blueprint" };
export const dynamic = "force-dynamic";

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const me = await currentUser();
  const store = getStore();
  const waiting = me ? store.listActiveSteps().filter((s) => s.assignee_id === me.id).length : 0;
  const people = store.listPeople().filter((p) => p.active);
  return (
    <html lang="en">
      <body>
        {process.env.NODE_ENV !== "production" || process.env.ENABLE_DEV_SIGNIN === "1" ? (
          <div className="devbar">
            <form className="wrap" action={signInAs}>
              <strong>Dev sign-in</strong>
              <span className="muted">Act as</span>
              <select name="person_id" defaultValue={me?.id ?? ""}>
                <option value="" disabled>
                  choose…
                </option>
                {people.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                    {p.is_admin ? " (admin)" : ""}
                  </option>
                ))}
              </select>
              <button className="btn sm">Switch</button>
            </form>
          </div>
        ) : null}
        <header className="top">
          <div className="wrap">
            <Link href="/" className="brand">
              Approvals
            </Link>
            {me && (
              <nav className="main">
                <Link href="/">My requests</Link>
                <Link href="/approvals">
                  Approvals{waiting > 0 && <span className="count">{waiting}</span>}
                </Link>
                <Link href="/all">All requests</Link>
                {me.is_admin && <Link href="/admin/people">People</Link>}
                {me.is_admin && <Link href="/admin/rules">Rules</Link>}
                <Link href="/settings">Settings</Link>
              </nav>
            )}
            {me && (
              <form className="who" action={signOut}>
                {me.name}
                <button className="btn sm">Sign out</button>
              </form>
            )}
          </div>
        </header>
        <main className="wrap">{children}</main>
      </body>
    </html>
  );
}
