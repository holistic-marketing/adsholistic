import { NextResponse } from "next/server";
import { absoluteUrl } from "@/config/seo";
import { landingChatRow, parseLandingChat } from "@/features/landing/chat/landing-chat.shared";
import { createHecomAdminClient } from "@/lib/hecom/supabase.server";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

/** Ruta pública sin sesión: 8 mensajes por IP cada 10 minutos. */
const WINDOW_SECONDS = 600;
const MAX_PER_WINDOW = 8;
const MAX_BODY_CHARS = 8_000;

function clientIp(request: Request): string {
  const first = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return (first || request.headers.get("x-real-ip")?.trim() || "unknown").slice(0, 64);
}

/** Ventana fija por IP en hecom_otp_rate_limits (igual que clerk/precheck). Si la tabla falla, no se pierde el interesado. */
async function withinRateLimit(ip: string): Promise<boolean> {
  try {
    const admin = createAdminClient();
    const key = `landing-chat:${ip}`;
    const { data } = await admin
      .from("hecom_otp_rate_limits")
      .select("last_sent_at, send_count")
      .eq("email", key)
      .maybeSingle<{ last_sent_at: string; send_count: number }>();

    const now = Date.now();
    const current = data && now - Date.parse(data.last_sent_at) < WINDOW_SECONDS * 1000 ? data : null;
    if (current && current.send_count >= MAX_PER_WINDOW) return false;

    await admin.from("hecom_otp_rate_limits").upsert(
      {
        email: key,
        last_sent_at: current?.last_sent_at ?? new Date(now).toISOString(),
        send_count: (current?.send_count ?? 0) + 1,
      },
      { onConflict: "email" },
    );
  } catch (error) {
    console.error("[landing-chat] rate limit", error instanceof Error ? error.message : String(error));
  }
  return true;
}

/**
 * Chat de la landing → CRM de Hecom. Guarda el interesado en `crm_leads_web`; el cron de hecom-club lo pasa a
 * contactos en un minuto, en la etapa «Nuevo» y con la marca «1er contacto · Landing».
 */
export async function POST(request: Request) {
  let body: Record<string, unknown>;
  try {
    const raw = await request.text();
    if (raw.length > MAX_BODY_CHARS) return NextResponse.json({ error: "too_large" }, { status: 413 });
    body = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "invalid" }, { status: 400 });
  }

  // Campo trampa: una persona no lo ve; un robot lo llena y recibe un «ok» sin que se guarde nada.
  if (body?.website) return NextResponse.json({ ok: true });

  const parsed = parseLandingChat(body);
  if (!parsed.ok) return NextResponse.json({ error: "invalid", field: parsed.field }, { status: 400 });

  if (!(await withinRateLimit(clientIp(request)))) {
    return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  }

  try {
    // Reintentar el mismo envío (misma clave) no crea otro interesado.
    const { error } = await createHecomAdminClient()
      .from("crm_leads_web")
      .upsert(landingChatRow(parsed.lead, absoluteUrl("/")), {
        onConflict: "ruta,lead_key",
        ignoreDuplicates: true,
      });
    if (error) throw new Error(error.message);
  } catch (error) {
    console.error("[landing-chat] save", error instanceof Error ? error.message : String(error));
    return NextResponse.json({ error: "unavailable" }, { status: 502 });
  }
  return NextResponse.json({ ok: true });
}
