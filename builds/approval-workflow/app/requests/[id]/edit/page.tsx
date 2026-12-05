import { notFound, redirect } from "next/navigation";
import Flash from "@/components/Flash";
import RequestForm from "@/components/RequestForm";
import { getStore, requireUser } from "@/lib/server";
import { updateRequestAction } from "@/app/actions";

export default async function EditRequest({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string }> }) {
  const me = await requireUser();
  const { id } = await params;
  const { error } = await searchParams;
  const r = getStore().getRequest(id);
  if (!r) notFound();
  if (r.requester_id !== me.id || !["draft", "changes_requested"].includes(r.status)) redirect(`/requests/${id}`);
  return (
    <div style={{ maxWidth: 680 }}>
      <h1>
        Edit #{r.number}
      </h1>
      <Flash error={error} />
      <RequestForm action={updateRequestAction} request={r} submitLabel={r.status === "draft" ? "Submit for approval" : "Resubmit"} />
    </div>
  );
}
