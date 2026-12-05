import { env, getStore } from "@/lib/server";
import { tick } from "@/lib/engine/actions";
import { processOutbox } from "@/lib/slack";

export const runtime = "nodejs";

// Section 12: hourly job. Protected by CRON_SECRET. In development, ?now=ISO overrides the clock.
async function handle(req: Request) {
  const auth = req.headers.get("authorization");
  if (!env.CRON_SECRET || auth !== `Bearer ${env.CRON_SECRET}`) return new Response("Unauthorized", { status: 401 });
  const store = getStore();
  const nowParam = new URL(req.url).searchParams.get("now");
  if (nowParam && (process.env.NODE_ENV !== "production" || process.env.ENABLE_DEV_SIGNIN === "1")) store.setClock(() => new Date(nowParam));
  try {
    const result = tick(store);
    const delivery = await processOutbox(store, env);
    return Response.json({ ...result, delivery });
  } finally {
    if (nowParam) store.setClock(() => new Date());
  }
}
export const GET = handle;
export const POST = handle;
