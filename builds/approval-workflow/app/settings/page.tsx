import Flash from "@/components/Flash";
import { getStore, requireUser } from "@/lib/server";
import { setOutOfOfficeAction } from "@/app/actions";

export default async function Settings({ searchParams }: { searchParams: Promise<{ error?: string; saved?: string }> }) {
  const me = await requireUser();
  const { error, saved } = await searchParams;
  const people = getStore().listPeople().filter((p) => p.active && p.id !== me.id);
  const away = me.out_of_office_until && new Date(me.out_of_office_until) > new Date();
  return (
    <div style={{ maxWidth: 560 }}>
      <h1>Settings</h1>
      <Flash error={error} notice={saved ? "Saved." : undefined} />
      <form action={setOutOfOfficeAction} className="card pad stack">
        <strong>Out of office</strong>
        <p className="muted small" style={{ margin: 0 }}>
          While you&apos;re away, new approval steps for you go to your delegate.
          {away && ` You're currently out until ${me.out_of_office_until!.slice(0, 10)}.`}
        </p>
        <div className="grid2">
          <label>
            Away until
            <input type="date" name="until" defaultValue={me.out_of_office_until?.slice(0, 10) ?? ""} />
          </label>
          <label>
            Delegate
            <select name="delegate_id" defaultValue={me.delegate_id ?? ""}>
              <option value="">Choose</option>
              {people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="row-actions">
          <button className="btn primary">Save</button>
          {away && (
            <button className="btn" name="clear" value="1">
              I&apos;m back
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
