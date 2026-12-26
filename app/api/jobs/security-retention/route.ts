import { serverEnv } from "@/lib/env/env.server";
import { createHecomAdminClient } from "@/lib/hecom/supabase.server";

export async function GET(request: Request) {
  const secret = serverEnv.cronSecret || serverEnv.internalJobSecret;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) return new Response(null, { status: 401 });
  const { data, error } = await createHecomAdminClient().rpc("prune_security_events");
  return Response.json(error ? { ok: false } : { ok: true, removed: data }, { status: error ? 503 : 200 });
}
