import { withSecurityAudit, securityIdentity } from "@/lib/security/audit.server";
import { clerkClient } from "@clerk/nextjs/server";
import { NextResponse } from "next/server";
import { clerkLoginEnabled } from "@/lib/auth/clerk";
import { resolveHecomClientesForEmail } from "@/lib/auth/hecom-otp.server";
import { logHecomOtp, maskEmail } from "@/lib/auth/hecom-otp-log.server";
import { isStaffUser } from "@/lib/auth/staff.server";
import { authClientIp, authRateRules, checkAuthRateLimit } from "@/lib/auth/auth-rate-limit.server";
import { isDisposableEmail } from "@/lib/auth/disposable-email";

export const dynamic = "force-dynamic";

const NOT_REGISTERED = "Este correo no está registrado. Crea tu cuenta.";

/**
 * Antes de que Clerk envíe el código de /sign-in: solo staff o clientes en Hecom
 * (mismo criterio que el puente). Una fila en `profiles` no basta: cuentas solo de
 * ImpoERP quedarían con un usuario de Clerk que el puente no puede provisionar.
 * Si aún no está en Clerk, se crea para que el código pueda enviarse.
 */
async function handlePOST(request: Request) {
  if (!clerkLoginEnabled()) {
    return NextResponse.json({ error: "El acceso con código no está disponible." }, { status: 403 });
  }

  let body: { email?: unknown };
  try {
    body = (await request.json()) as { email?: unknown };
  } catch {
    return NextResponse.json({ error: "Solicitud inválida." }, { status: 400 });
  }

  const email = String(body.email ?? "").trim().toLowerCase();
  securityIdentity(email);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    return NextResponse.json(
      { error: "Escribe un correo válido, por ejemplo nombre@ejemplo.com." },
      { status: 400 },
    );
  }

  const rateResponse = await checkAuthRateLimit(authRateRules.precheck(authClientIp(request)));
  if (rateResponse) return rateResponse;
  if (isDisposableEmail(email)) {
    return NextResponse.json({ error: NOT_REGISTERED }, { status: 403 });
  }

  let allowed = await isStaffUser(email);
  if (!allowed) {
    try {
      allowed = (await resolveHecomClientesForEmail(email)).length > 0;
    } catch (error) {
      logHecomOtp("error", "clerk_precheck_hecom_failed", {
        email: maskEmail(email),
        error: error instanceof Error ? error.message : String(error),
      });
      return NextResponse.json(
        { error: "No pudimos validar tu correo en este momento. Inténtalo en unos minutos." },
        { status: 503 },
      );
    }
  }
  if (!allowed) {
    logHecomOtp("info", "clerk_precheck_not_registered", { email: maskEmail(email) });
    return NextResponse.json({ error: NOT_REGISTERED }, { status: 403 });
  }

  try {
    const client = await clerkClient();
    const existing = await client.users.getUserList({ emailAddress: [email], limit: 1 });
    if (existing.data.length === 0) {
      // Reserve the CRM identity; only the email-code flow may verify ownership.
      await client.users.createUser({
        emailAddress: [email],
        emailAddressIdentificationStatus: ["reserved"],
        skipPasswordRequirement: true,
      });
      logHecomOtp("info", "clerk_precheck_user_created", { email: maskEmail(email) });
    }
  } catch (error) {
    logHecomOtp("error", "clerk_precheck_clerk_failed", {
      email: maskEmail(email),
      error: error instanceof Error ? error.message : String(error),
    });
    return NextResponse.json(
      { error: "No pudimos preparar tu acceso. Inténtalo de nuevo." },
      { status: 502 },
    );
  }

  return NextResponse.json({ ok: true });
}

export const POST = withSecurityAudit("auth.clerk.precheck", handlePOST);
