import { withSecurityAudit, securityIdentity, securityOutcome } from "@/lib/security/audit.server";
import { auth, clerkClient, currentUser } from "@clerk/nextjs/server";
import { NextResponse, type NextRequest } from "next/server";
import { clerkConfigured } from "@/lib/auth/clerk";
import { completeClerkLoginToHolistic } from "@/lib/auth/clerk-bridge.server";
import { routes } from "@/config/routes";
import { serverEnv } from "@/lib/env/env.server";
import { isValidSsoState, RP_SSO_COOKIE } from "@/lib/realprofit/sso-contract";

export const dynamic = "force-dynamic";

function decodeCookie(value: string | undefined): string | null {
  if (!value) return null;
  try {
    return decodeURIComponent(value) || null;
  } catch {
    return null;
  }
}

/** Si el login empezó en Real Profit COD, vuelve allá (salvo que falte completar la cuenta). */
function resumeRealProfitLogin(request: NextRequest, response: NextResponse) {
  const state = request.cookies.get(RP_SSO_COOKIE)?.value;
  if (!state) return;
  response.cookies.delete(RP_SSO_COOKIE);
  const destination = new URL(response.headers.get("location") ?? "/", serverEnv.appUrl);
  if (!isValidSsoState(state) || destination.pathname === routes.accountSetup) return;
  const resume = new URL("/api/realprofit/sso", serverEnv.appUrl);
  resume.searchParams.set("state", state);
  response.headers.set("location", resume.toString());
}

/**
 * Tras SignIn / registro sin contraseña de Clerk: puente a sesión Supabase Holistic + Hecom.
 * Si el correo no tiene acceso, se cierra también la sesión de Clerk para no volver aquí en bucle.
 */
async function handleGET(request: NextRequest) {
  securityOutcome("rejected");
  if (!clerkConfigured()) {
    return NextResponse.redirect(new URL(routes.login, serverEnv.appUrl));
  }

  const { userId, sessionId } = await auth();
  if (!userId) {
    return NextResponse.redirect(new URL(`${routes.login}?error=clerk_session`, serverEnv.appUrl));
  }

  const user = await currentUser();
  if (!user) {
    return NextResponse.redirect(new URL(`${routes.login}?error=clerk_session`, serverEnv.appUrl));
  }

  securityIdentity(user.primaryEmailAddress?.emailAddress, user.primaryEmailAddress?.verification?.status === "verified" ? user.id : undefined);
  const result = await completeClerkLoginToHolistic(user, {
    partnerSlug: request.cookies.get("ah_partner")?.value ?? null,
    referralCode: decodeCookie(request.cookies.get("vv_referral_code")?.value),
    visitorId: request.cookies.get("ah_vid")?.value ?? null,
  });
  if (result.ok) {
    securityOutcome("success");
    resumeRealProfitLogin(request, result.response);
    return result.response;
  }
  securityOutcome("rejected");

  if (sessionId) {
    try {
      const client = await clerkClient();
      await client.sessions.revokeSession(sessionId);
    } catch (error) {
      console.warn("[clerk-complete] revoke_session_failed", error);
    }
  }

  const loginUrl = new URL(routes.login, serverEnv.appUrl);
  loginUrl.searchParams.set("error", result.error);
  return NextResponse.redirect(loginUrl);
}

export const GET = withSecurityAudit("auth.clerk.complete", handleGET);
