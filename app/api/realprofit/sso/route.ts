import { NextResponse, type NextRequest } from "next/server";
import { clerkLoginEnabled, clerkRoutes } from "@/lib/auth/clerk";
import { getSession } from "@/lib/auth/session.server";
import { userIsAllowedAdmin } from "@/lib/admin/allowlist";
import { routes } from "@/config/routes";
import { serverEnv } from "@/lib/env/env.server";
import { getActingAsCliente, getSelectedHecomCliente } from "@/lib/hecom/selected-cliente.server";
import {
  realProfitEnabledFor,
  realProfitLoginErrorUrl,
  realProfitSsoCallbackUrl,
} from "@/lib/realprofit/sso.server";
import {
  isValidSsoState,
  RP_SSO_COOKIE,
  RP_SSO_COOKIE_MAX_AGE,
  type RpSsoErrorCode,
} from "@/lib/realprofit/sso-contract";
import { isPaymentsSuperAdminEmail } from "@/lib/payments/funding-roles.server";
import { recordRealProfitView } from "@/lib/realprofit/view-audit.server";
import { securityIdentity, securityOutcome, withSecurityAudit } from "@/lib/security/audit.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function go(url: URL): NextResponse {
  const response = NextResponse.redirect(url);
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("Referrer-Policy", "no-referrer");
  return response;
}

/**
 * «Entrar con Ads Holistic» desde Real Profit COD. Con sesión: vuelve a Real Profit con un
 * token de 2 minutos atado al `state` de ese navegador. Sin sesión: login normal y regreso
 * (la cookie la lee /auth/clerk/complete). El destino es fijo, no viene en la petición.
 */
async function handleGET(request: NextRequest) {
  securityOutcome("rejected");
  const finish = (response: NextResponse) => {
    response.cookies.delete(RP_SSO_COOKIE);
    return response;
  };
  const fail = (code: RpSsoErrorCode) => finish(go(realProfitLoginErrorUrl(code)));

  const state = request.nextUrl.searchParams.get("state");
  if (!isValidSsoState(state)) return fail("state");

  const session = await getSession();
  if (!session || !session.emailConfirmed) {
    const login = new URL(clerkLoginEnabled() ? clerkRoutes.signIn : routes.login, serverEnv.appUrl);
    if (!clerkLoginEnabled()) login.searchParams.set("next", `/api/realprofit/sso?state=${state}`);
    const response = go(login);
    response.cookies.set(RP_SSO_COOKIE, state, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: RP_SSO_COOKIE_MAX_AGE,
    });
    return response;
  }

  securityIdentity(session.email, session.id);
  if (session.profileStatus !== "active") return fail("account");

  // «Ver en Real Profit»: un super admin que está viendo el panel como cliente. Token aparte (p:"view"),
  // de solo lectura y a su propio nombre. Un cliente que ponga view=1 sigue su camino normal.
  if (request.nextUrl.searchParams.get("view") === "1" && isPaymentsSuperAdminEmail(session.email)) {
    const viewed = (await getActingAsCliente(session.id)) ? await getSelectedHecomCliente(session.id) : null;
    if (!viewed || viewed.id.startsWith("otp-test:")) return fail("no_cliente");
    const view = realProfitSsoCallbackUrl({
      clienteId: viewed.id,
      email: session.email,
      name: viewed.name,
      state,
      purpose: "view",
    });
    // Sin registro de quién miró a quién no se entrega el acceso.
    if (!view || !(await recordRealProfitView(session.id, viewed))) return fail("unavailable");
    securityOutcome("success");
    return finish(go(view));
  }

  // Un gerente puede ver cualquier ficha: su correo no debe quedar como usuario del cliente.
  if (session.isStaff || userIsAllowedAdmin({ id: session.id, email: session.email })) return fail("staff");

  // Vuelve a validar contra el CRM que el correo siga siendo de esa ficha.
  const cliente = await getSelectedHecomCliente(session.id);
  if (!cliente || cliente.id.startsWith("otp-test:")) return fail("no_cliente");
  if (!realProfitEnabledFor(cliente.id)) return fail("not_enabled");

  const callback = realProfitSsoCallbackUrl({
    clienteId: cliente.id,
    email: session.email,
    name: session.name,
    state,
  });
  if (!callback) return fail("unavailable");
  securityOutcome("success");
  return finish(go(callback));
}

export const GET = withSecurityAudit("realprofit.sso", handleGET);
