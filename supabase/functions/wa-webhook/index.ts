// Sophie bot - 360dialog / WhatsApp webhook receiver (v0: capture only).
// Stores every payload in public.bot_webhook_raw and answers 200 immediately (360dialog wants
// responses within ~80ms and retries for days otherwise). Processing happens separately.
// Protected by a secret ?k= query key (set as the WA_WEBHOOK_KEY function secret).
import { createClient } from "jsr:@supabase/supabase-js@2";

const supa = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const KEY = Deno.env.get("WA_WEBHOOK_KEY") ?? "";

function parse(text: string): unknown {
  try { return JSON.parse(text); } catch { return null; }
}

Deno.serve(async (req) => {
  const url = new URL(req.url);
  if (!KEY || url.searchParams.get("k") !== KEY) return new Response("forbidden", { status: 403 });
  if (req.method !== "POST") return new Response("ok", { status: 200 });
  const text = await req.text();
  const payload = parse(text);
  const save = supa.from("bot_webhook_raw").insert({
    source: "360dialog",
    payload,
    raw: payload === null ? text : null,
  }).then(({ error }) => { if (error) console.error("insert failed", error.message); });
  // @ts-ignore EdgeRuntime is provided by the Supabase edge runtime
  EdgeRuntime.waitUntil(save);
  return new Response("ok", { status: 200 });
});
