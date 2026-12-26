export type AuthRateRule = { key: string; max: number; windowSeconds: number };
export type AuthRateResult =
  | { status: "allowed" }
  | { status: "limited"; retryAfterSec: number }
  | { status: "unavailable"; retryAfterSec: number };

/** Only an explicit zero from every atomic counter permits the request. */
export async function evaluateAuthRateLimit(
  rules: AuthRateRule[],
  consume: (rule: AuthRateRule) => Promise<unknown>,
): Promise<AuthRateResult> {
  try {
    if (rules.length === 0) throw new Error("Missing rate rules");
    const waits = await Promise.all(rules.map(async (rule) => {
      const value = await consume(rule);
      if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
        throw new Error("Invalid rate limit response");
      }
      return value;
    }));
    const wait = Math.max(...waits);
    return wait > 0 ? { status: "limited", retryAfterSec: wait } : { status: "allowed" };
  } catch {
    return { status: "unavailable", retryAfterSec: 60 };
  }
}

export function authRateLimitResponse(result: AuthRateResult): Response | null {
  if (result.status === "allowed") return null;
  const minutes = Math.ceil(result.retryAfterSec / 60);
  return Response.json({
    error: result.status === "unavailable"
      ? "No pudimos validar el acceso en este momento. Inténtalo de nuevo en un minuto."
      : `Demasiados intentos. Espera ${minutes} ${minutes === 1 ? "minuto" : "minutos"} y vuelve a probar.`,
    retryAfterSec: result.retryAfterSec,
  }, {
    status: result.status === "unavailable" ? 503 : 429,
    headers: { "Retry-After": String(result.retryAfterSec), "Cache-Control": "no-store" },
  });
}
