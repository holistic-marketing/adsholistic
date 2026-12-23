import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth/guards.server";
import { getSelectedHecomCliente } from "@/lib/hecom/selected-cliente.server";
import { createPixelToken } from "@/lib/pixels/pixel-tokens.server";
import { callRealProfitApi } from "@/lib/realprofit/install-link.server";

export const runtime = "nodejs";

/**
 * Conecta el píxel del cliente con Real Profit: crea un token de Events API solo para ese
 * píxel y se lo entrega a Real Profit por servidor (el cliente nunca lo ve). Desde ahí, cada
 * pedido contra entrega confirmado manda la compra al píxel con el valor real.
 */
export async function POST(request: Request) {
  const session = await requirePermission("adAccounts:create");
  const selected = await getSelectedHecomCliente(session.id);
  if (!selected) {
    return NextResponse.json({ error: "Selecciona un cliente primero." }, { status: 400 });
  }

  let body: { pixelRowId?: string };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "JSON inválido." }, { status: 400 });
  }
  const pixelRowId = typeof body.pixelRowId === "string" ? body.pixelRowId.trim() : "";
  if (!pixelRowId) {
    return NextResponse.json({ error: "pixelRowId requerido." }, { status: 400 });
  }

  let created: Awaited<ReturnType<typeof createPixelToken>>;
  try {
    created = await createPixelToken({
      hecomClienteId: selected.id,
      pixelRowId,
      userId: session.id,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "No se pudo crear el token.";
    return NextResponse.json({ error: message }, { status: 400 });
  }

  const res = await callRealProfitApi<{ storeId?: string }>(
    "/api/holistic/tiktok-pixel",
    selected.id,
    { pixelCode: created.info.pixelCode, token: created.token, name: selected.name },
  );
  if (!res.ok) {
    return NextResponse.json(
      { error: res.data.error ?? "Real Profit no aceptó la conexión." },
      { status: res.status >= 400 && res.status < 600 ? res.status : 502 },
    );
  }
  return NextResponse.json({ ok: true, pixelCode: created.info.pixelCode, info: created.info });
}
