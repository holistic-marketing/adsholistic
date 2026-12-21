import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth/session.server";
import { isStaffUser } from "@/lib/auth/staff.server";
import { isPaymentsSuperAdminEmail } from "@/lib/payments/funding-roles.server";
import {
  moveClienteAccount,
  renameClienteAccount,
  searchClientesForMove,
} from "@/lib/hecom/staff-account-admin.server";
import { isRecord } from "@/lib/records";

export const runtime = "nodejs";

interface RouteContext {
  params: Promise<{ id: string }>;
}

/** Solo gerencia (correo staff), nunca un cliente. */
async function requireStaff() {
  const session = await getSession();
  if (!session) return { error: NextResponse.json({ error: "No autenticado." }, { status: 401 }) };
  const email = String(session.email ?? "");
  if (!(await isStaffUser(email)) && !isPaymentsSuperAdminEmail(email)) {
    return { error: NextResponse.json({ error: "Solo gerencia." }, { status: 403 }) };
  }
  return { session, email };
}

function fail(error: unknown, status = 400) {
  return NextResponse.json({ error: error instanceof Error ? error.message : "Error." }, { status });
}

/** GET ?q=nombre → clientes a los que se puede pasar una cuenta. */
export async function GET(request: Request) {
  const auth = await requireStaff();
  if ("error" in auth) return auth.error;
  try {
    const q = new URL(request.url).searchParams.get("q") ?? "";
    return NextResponse.json({ clientes: await searchClientesForMove(q) });
  } catch (error) {
    return fail(error, 500);
  }
}

/** PATCH { advertiserId, name } → renombra la cuenta en la plataforma. */
export async function PATCH(request: Request, context: RouteContext) {
  const auth = await requireStaff();
  if ("error" in auth) return auth.error;
  try {
    const { id } = await context.params;
    const body: unknown = await request.json().catch(() => null);
    if (!isRecord(body)) throw new Error("JSON inválido.");
    const result = await renameClienteAccount({
      clienteId: id,
      advertiserId: String(body.advertiserId ?? ""),
      name: String(body.name ?? ""),
      actor: { userId: auth.session.id, email: auth.email },
    });
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    return fail(error);
  }
}

/** POST { advertiserId, toClienteId } → pasa la cuenta a otro cliente. */
export async function POST(request: Request, context: RouteContext) {
  const auth = await requireStaff();
  if ("error" in auth) return auth.error;
  try {
    const { id } = await context.params;
    const body: unknown = await request.json().catch(() => null);
    if (!isRecord(body)) throw new Error("JSON inválido.");
    const result = await moveClienteAccount({
      fromClienteId: id,
      toClienteId: String(body.toClienteId ?? ""),
      advertiserId: String(body.advertiserId ?? ""),
      actor: { userId: auth.session.id, email: auth.email },
    });
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    return fail(error);
  }
}
