import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { logHecomOtp } from "@/lib/auth/hecom-otp-log.server";

import { evaluateAuthRateLimit, authRateLimitResponse, type AuthRateRule } from "./auth-rate-limit";

const HOUR = 3_600;

export const authRateRules = {
  /** Pedir un código: frena el envío masivo de correos. */
  request: (ip: string, email: string): AuthRateRule[] => [
    { key: `otp-request-ip:${ip}`, max: 20, windowSeconds: HOUR },
    { key: `otp-request-email:${email}`, max: 6, windowSeconds: HOUR },
  ],
  /** Probar un código: con 10 intentos no se adivina uno de 6 dígitos. */
  verify: (ip: string, email: string): AuthRateRule[] => [
    { key: `otp-verify-ip:${ip}`, max: 30, windowSeconds: 900 },
    { key: `otp-verify-email:${email}`, max: 10, windowSeconds: 900 },
  ],
  /** Buscar el correo por nombre: muestra nombres de clientes, por eso es el más estricto. */
  lookup: (ip: string): AuthRateRule[] => [
    { key: `otp-lookup-ip:${ip}`, max: 8, windowSeconds: HOUR },
  ],
  register: (ip: string): AuthRateRule[] => [
    { key: `otp-register-ip:${ip}`, max: 5, windowSeconds: HOUR },
  ],
  precheck: (ip: string): AuthRateRule[] => [
    { key: `clerk-precheck:${ip}`, max: 20, windowSeconds: 60 },
  ],
};

/** IP real: en Vercel estas cabeceras las escribe la plataforma, no el visitante. */
export function authClientIp(request: Request): string {
  const ip =
    request.headers.get("x-real-ip")?.trim() ||
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return (ip || "unknown").slice(0, 64);
}

/**
 * Suma un intento a cada regla (atómico en la base, resiste peticiones en paralelo).
 * Solo permite continuar si todos los contadores responden explícitamente con cero.
 * Fallos de conexión, permisos, configuración o datos inválidos devuelven 503.
 */
export async function checkAuthRateLimit(rules: AuthRateRule[]): Promise<Response | null> {
  const result = await evaluateAuthRateLimit(rules, async ({ key, max, windowSeconds }) => {
    const { data, error } = await createAdminClient().rpc("consume_auth_rate_limit", {
      p_key: key.slice(0, 320),
      p_max: max,
      p_window_seconds: windowSeconds,
    }).abortSignal(AbortSignal.timeout(5_000));
    if (error) throw error;
    return data;
  });
  if (result.status !== "allowed") {
    logHecomOtp(result.status === "unavailable" ? "error" : "warn",
      result.status === "unavailable" ? "auth_rate_limit_failed" : "auth_rate_limited",
      { rule: rules[0]?.key.split(":")[0] ?? "", retryAfterSec: result.retryAfterSec });
  }
  return authRateLimitResponse(result);
}
