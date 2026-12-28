import "server-only";
import { NextResponse } from "next/server";
import { realProfitBaseUrl } from "@/lib/realprofit/install-link.server";
import {
  isRpEnabledForCliente,
  RP_TOKEN_TTL_SECONDS,
  signRpToken,
  verifyRpApiToken,
  type RpSsoErrorCode,
} from "@/lib/realprofit/sso-contract";

const linkSecret = () => process.env.HOLISTIC_LINK_SECRET?.trim() ?? "";

export function realProfitEnabledFor(clienteId: string): boolean {
  return isRpEnabledForCliente(process.env.REALPROFIT_SSO_CLIENTES, clienteId);
}

/** Sin `www.`: la cookie con el state vive en el dominio raíz de Real Profit. */
function realProfitUrl(path: string): URL {
  return new URL(path, realProfitBaseUrl().replace("://www.", "://"));
}

export function realProfitSsoCallbackUrl(input: {
  clienteId: string;
  email: string;
  name: string;
  state: string;
  /** "view": alguien del equipo mira el panel del cliente sin poder cambiar nada. */
  purpose?: "sso" | "view";
}): URL | null {
  const secret = linkSecret();
  if (!secret) return null;
  const url = realProfitUrl("/api/auth/holistic/callback");
  url.searchParams.set(
    "t",
    signRpToken(secret, {
      c: input.clienteId,
      p: input.purpose ?? "sso",
      e: input.email.trim().toLowerCase(),
      n: input.name.slice(0, 120),
      s: input.state,
      exp: Math.floor(Date.now() / 1000) + RP_TOKEN_TTL_SECONDS,
    }),
  );
  return url;
}

export function realProfitLoginErrorUrl(code: RpSsoErrorCode): URL {
  const url = realProfitUrl("/login");
  url.searchParams.set("holistic_error", code);
  return url;
}

/** Autoriza una llamada servidor→servidor de Real Profit. */
export function authorizeRealProfitApi(
  request: Request,
): { clienteId: string; viewOnly: boolean } | { response: NextResponse } {
  const auth = verifyRpApiToken(linkSecret(), request.headers.get("authorization"));
  if (!auth) {
    return { response: rpJson({ error: "No autorizado.", code: "unauthorized" }, 401) };
  }
  // El equipo puede mirar a un cliente antes de activarlo.
  if (!auth.viewOnly && !realProfitEnabledFor(auth.clienteId)) {
    return { response: rpJson({ error: "Aún no habilitado para este cliente.", code: "not_enabled" }, 403) };
  }
  return auth;
}

export function rpJson(body: Record<string, unknown>, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}
