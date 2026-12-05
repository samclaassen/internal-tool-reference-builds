import { after } from "next/server";
import { env, getStore } from "@/lib/server";
import { handleInteraction, processOutbox } from "@/lib/slack";

export const runtime = "nodejs";

// Section 11: Slack interactivity Request URL.
export async function POST(req: Request) {
  const raw = await req.text(); // raw body is required for signature verification
  const result = handleInteraction(getStore(), raw, req.headers, env);
  if (result.followUp) {
    const { url, body } = result.followUp;
    // Acknowledge within 3 seconds; update the original message afterwards.
    after(async () => {
      await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      await processOutbox(getStore(), env);
    });
  }
  return new Response(result.body, { status: result.status });
}
