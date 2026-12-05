import Flash from "@/components/Flash";
import RequestForm from "@/components/RequestForm";
import { requireUser } from "@/lib/server";
import { createRequestAction } from "@/app/actions";

export default async function NewRequest({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  await requireUser();
  const { error } = await searchParams;
  return (
    <div style={{ maxWidth: 680 }}>
      <h1>New request</h1>
      <Flash error={error} />
      <RequestForm action={createRequestAction} submitLabel="Submit for approval" />
    </div>
  );
}
