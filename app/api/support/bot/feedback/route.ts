import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth/session.server";
import { rateBotTurn } from "@/lib/support-bot/log.server";

export const runtime = "nodejs";

const respond = (data: unknown, status = 200) =>
  NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(request: Request) {
  if (request.headers.get("origin") !== new URL(request.url).origin) {
    return respond({ error: "Origen no permitido." }, 403);
  }
  const session = await getSession();
  if (!session) return respond({ error: "No autorizado." }, 401);
  const body = (await request.json().catch(() => null)) as { turnId?: unknown; helpful?: unknown } | null;
  const turnId = typeof body?.turnId === "string" ? body.turnId : "";
  if (!/^[0-9a-f-]{36}$/i.test(turnId) || typeof body?.helpful !== "boolean") {
    return respond({ error: "Solicitud inválida." }, 400);
  }
  const ok = await rateBotTurn({ turnId, userId: session.id, helpful: body.helpful });
  return respond({ ok });
}
