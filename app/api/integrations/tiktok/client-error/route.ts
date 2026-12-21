import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth/session.server";
import { createAdminClient } from "@/lib/supabase/admin";

const cut = (value: unknown, max: number) => String(value ?? "").slice(0, max);

/** Guarda el error de pantalla del asistente de vincular TikTok con QR (ocurre en el navegador). */
export async function POST(request: Request) {
  if (request.headers.get("origin") !== new URL(request.url).origin) {
    return NextResponse.json({ error: "Origen no permitido." }, { status: 403 });
  }
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "No autenticado." }, { status: 401 });
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return NextResponse.json({ error: "JSON inválido." }, { status: 400 });

  const metadata = {
    by: session.email,
    message: cut(body.message, 500),
    stack: cut(body.stack, 3000),
    componentStack: cut(body.componentStack, 2000),
    userAgent: cut(body.userAgent, 300),
  };
  console.error("[tiktok-qr] client_crash", metadata);
  await createAdminClient()
    .from("audit_logs")
    .insert({
      actor_user_id: session.id,
      action: "tiktok.link_wizard_crash",
      entity_type: "tiktok_profile_link",
      entity_id: session.id,
      metadata,
    })
    .then(
      () => undefined,
      () => undefined,
    );
  return NextResponse.json({ ok: true });
}
