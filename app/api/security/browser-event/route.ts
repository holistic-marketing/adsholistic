import { randomUUID } from "node:crypto";
import { boundedJson, sameOrigin } from "@/lib/security/body";
import { cleanEmail, requestEvidence } from "@/lib/security/events";
import { persistSecurityEvents } from "@/lib/security/audit.server";
import { authClientIp, checkAuthRateLimit } from "@/lib/auth/auth-rate-limit.server";

const kinds = new Set(["clerk.code.requested", "clerk.code.rejected", "clerk.verify.attempt", "clerk.verify.rejected"]);
export async function POST(request: Request) {
  if (!sameOrigin(request)) return new Response(null, { status: 403 });
  const limited = await checkAuthRateLimit([{ key: `security-browser:${authClientIp(request)}`, max: 40, windowSeconds: 60 }]);
  if (limited) return limited;
  let body: Record<string, unknown>;
  try { body = await boundedJson(request); } catch { return new Response(null, { status: 400 }); }
  if (typeof body.kind !== "string" || !kinds.has(body.kind) || !cleanEmail(body.email)) return new Response(null, { status: 400 });
  const stored = await persistSecurityEvents([{
    ...requestEvidence(request, process.env.VERCEL === "1"), external_id: randomUUID(),
    source: "browser", event_kind: body.kind, attempted_email: cleanEmail(body.email),
    identity_verified: false, outcome: "observed", environment: process.env.VERCEL_ENV ?? "development",
    note: "Reporte del navegador: no acredita identidad ni resultado del proveedor.",
  }]);
  return new Response(null, { status: stored ? 204 : 503 });
}
