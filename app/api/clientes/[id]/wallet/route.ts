import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth/session.server";
import { isStaffUser } from "@/lib/auth/staff.server";
import { isPaymentsSuperAdminEmail } from "@/lib/payments/funding-roles.server";
import {
  applyWalletAdjust,
  getClienteWalletState,
  listWalletAdjustments,
  parseAdjustAmountCents,
  parseAdjustDirection,
  parseAdjustReason,
  previewWalletAdjust,
  reverseWalletAdjust,
} from "@/lib/hecom/staff-wallet-adjust.server";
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

/**
 * GET → saldo en vivo de la cartera + últimos ajustes.
 * GET ?direction=give|take&amount=45 → vista previa (no cambia nada).
 */
export async function GET(request: Request, context: RouteContext) {
  const auth = await requireStaff();
  if ("error" in auth) return auth.error;
  try {
    const { id } = await context.params;
    const url = new URL(request.url);
    if (url.searchParams.get("direction")) {
      const preview = await previewWalletAdjust({
        clienteId: id,
        direction: parseAdjustDirection(url.searchParams.get("direction")),
        amountCents: parseAdjustAmountCents(url.searchParams.get("amount")),
      });
      return NextResponse.json({ preview });
    }
    const [wallet, history] = await Promise.all([getClienteWalletState(id).catch(() => null), listWalletAdjustments(id)]);
    return NextResponse.json({ wallet, history });
  } catch (error) {
    return fail(error);
  }
}

/** POST { direction, amount, reason, requestId } → da o quita saldo en la cartera del cliente. */
export async function POST(request: Request, context: RouteContext) {
  const auth = await requireStaff();
  if ("error" in auth) return auth.error;
  try {
    const { id } = await context.params;
    const body: unknown = await request.json().catch(() => null);
    if (!isRecord(body)) throw new Error("JSON inválido.");
    const result = await applyWalletAdjust({
      clienteId: id,
      direction: parseAdjustDirection(body.direction),
      amountCents: parseAdjustAmountCents(body.amount),
      reason: parseAdjustReason(body.reason),
      requestId: String(body.requestId ?? ""),
      actor: { userId: auth.session.id, email: auth.email },
    });
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    return fail(error);
  }
}

/** PATCH { journalId, reason } → revierte un ajuste de gerencia ya hecho. */
export async function PATCH(request: Request, context: RouteContext) {
  const auth = await requireStaff();
  if ("error" in auth) return auth.error;
  try {
    const { id } = await context.params;
    const body: unknown = await request.json().catch(() => null);
    if (!isRecord(body)) throw new Error("JSON inválido.");
    const result = await reverseWalletAdjust({
      clienteId: id,
      journalId: String(body.journalId ?? ""),
      reason: String(body.reason ?? ""),
      actor: { userId: auth.session.id, email: auth.email },
    });
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    return fail(error);
  }
}
