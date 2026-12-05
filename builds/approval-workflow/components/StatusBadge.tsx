import { STATUS_LABEL } from "@/lib/format";
import type { RequestStatus } from "@/lib/engine/types";
export default function StatusBadge({ status }: { status: RequestStatus }) {
  return <span className={`badge ${status}`}>{STATUS_LABEL[status]}</span>;
}
