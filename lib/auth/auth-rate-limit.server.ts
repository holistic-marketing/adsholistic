import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { logHecomOtp } from "@/lib/auth/hecom-otp-log.server";

export type AuthRateRule = { key: string; max: number; windowSeconds: number };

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
 * Devuelve los segundos de espera si alguna se pasó, o null si puede seguir.
 * Si la base falla no se bloquea el acceso a los clientes: queda en el registro.
 */
export async function consumeAuthRateLimit(rules: AuthRateRule[]): Promise<number | null> {
  const admin = createAdminClient();
  const waits = await Promise.all(
    rules.map(async ({ key, max, windowSeconds }) => {
      const { data, error } = await admin.rpc("consume_auth_rate_limit", {
        p_key: key.slice(0, 320),
        p_max: max,
        p_window_seconds: windowSeconds,
      });
      if (error) {
        logHecomOtp("error", "auth_rate_limit_failed", { error: error.message });
        return 0;
      }
      return Number(data) || 0;
    }),
  );
  const wait = Math.max(0, ...waits);
  if (wait <= 0) return null;
  logHecomOtp("warn", "auth_rate_limited", { rule: rules[0]?.key.split(":")[0] ?? "", retryAfterSec: wait });
  return wait;
}

export function authRateLimitMessage(waitSeconds: number): string {
  const minutes = Math.ceil(waitSeconds / 60);
  return `Demasiados intentos. Espera ${minutes} ${minutes === 1 ? "minuto" : "minutos"} y vuelve a probar.`;
}
