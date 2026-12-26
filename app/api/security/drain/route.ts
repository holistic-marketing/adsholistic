import { boundedBody } from "@/lib/security/body";
import { validDrainSignature } from "@/lib/security/drain";
import { parseDrainEvent, type SecurityEvent } from "@/lib/security/events";
import { persistSecurityEvents } from "@/lib/security/audit.server";
import projects from "@/config/security-projects.json";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
export async function POST(request: Request) {
  let bytes: Uint8Array;
  try { bytes = await boundedBody(request, 1_100_000); }
  catch { return new Response(null, { status: 413 }); }
  if (!validDrainSignature(bytes, request.headers.get("x-vercel-signature"), process.env.SECURITY_DRAIN_SECRET?.trim())) {
    return new Response(null, { status: 401 });
  }
  let payload: unknown;
  try { payload = JSON.parse(new TextDecoder().decode(bytes)); }
  catch { return new Response(null, { status: 400 }); }
  if (!Array.isArray(payload) || payload.length > 5000) return new Response(null, { status: 400 });
  const events = payload.map((value): SecurityEvent | null => {
    const project = projects.find(project => project.id === value?.projectId);
    if (!project) return null;
    const event = parseDrainEvent(value, project.id);
    return event ? { ...event, project_id: project.id } : null;
  })
    .filter((event): event is SecurityEvent => event !== null);
  for (let i = 0; i < events.length; i += 200) {
    if (!await persistSecurityEvents(events.slice(i, i + 200))) return new Response(null, { status: 503 });
  }
  return new Response(null, { status: 200 });
}
