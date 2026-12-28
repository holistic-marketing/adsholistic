import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Contrato con Real Profit COD (sin dependencias del servidor, para tests).
 * Token: base64url(JSON) + "." + HMAC-SHA256 con HOLISTIC_LINK_SECRET, igual que
 * `src/lib/shopify/holistic-link.ts` en realprofitcod. `p` separa los usos: un token
 * de login no sirve para la API, ni uno de Holistic→Real Profit (p:"api") para volver.
 */
export const RP_TOKEN_TTL_SECONDS = 120;
export const RP_SSO_COOKIE = "ah_rp_sso";
export const RP_SSO_COOKIE_MAX_AGE = 10 * 60;
export const RP_METRICS_MAX_DAYS = 92;

export type RpSsoErrorCode =
  | "state"
  | "not_enabled"
  | "staff"
  | "no_cliente"
  | "account"
  | "unavailable";

function hmac(secret: string, payload: string): Buffer {
  return createHmac("sha256", secret).update(payload).digest();
}

export function signRpToken(secret: string, data: Record<string, unknown>): string {
  const payload = Buffer.from(JSON.stringify(data)).toString("base64url");
  return `${payload}.${hmac(secret, payload).toString("base64url")}`;
}

/**
 * Cliente Hecom de una llamada servidor→servidor de Real Profit (p:"rp-api"), o null.
 * `v:1` = la pide una vista de solo lectura del equipo (p:"view"), no el cliente.
 */
export function verifyRpApiToken(
  secret: string,
  authorization: string | null | undefined,
  nowMs = Date.now(),
): { clienteId: string; viewOnly: boolean } | null {
  const token = /^Bearer\s+(\S+)$/i.exec(authorization ?? "")?.[1];
  if (!secret || !token) return null;
  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const expected = hmac(secret, parts[0]);
  const given = Buffer.from(parts[1], "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const data = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8")) as Record<string, unknown> | null;
    if (data?.p !== "rp-api" || typeof data.c !== "string" || !data.c.trim()) return null;
    if (typeof data.exp !== "number") return null;
    const now = nowMs / 1000;
    // Vida corta obligatoria: 2 min, con margen por relojes distintos.
    if (data.exp <= now || data.exp > now + RP_TOKEN_TTL_SECONDS + 60) return null;
    return { clienteId: data.c.trim(), viewOnly: data.v === 1 };
  } catch {
    return null;
  }
}

export function isValidSsoState(value: string | null | undefined): value is string {
  return /^[A-Za-z0-9_-]{16,128}$/.test(value ?? "");
}

/** REALPROFIT_SSO_CLIENTES: IDs Hecom separados por coma, o "*" para todos. Vacío = nadie. */
export function isRpEnabledForCliente(setting: string | undefined, clienteId: string): boolean {
  const allowed = (setting ?? "").split(",").map((v) => v.trim()).filter(Boolean);
  return allowed.includes("*") || allowed.includes(clienteId);
}

function isYmd(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const d = new Date(`${value}T12:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

export function listDays(from: string, to: string): string[] {
  const out: string[] = [];
  const d = new Date(`${from}T12:00:00.000Z`);
  for (let day = from; day <= to; day = d.toISOString().slice(0, 10)) {
    out.push(day);
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

export function parseMetricsRange(body: unknown): { from: string; to: string } | { error: string } {
  const { from, to } = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  if (!isYmd(from) || !isYmd(to)) return { error: "from y to deben ser fechas YYYY-MM-DD." };
  if (from > to) return { error: "from no puede ser mayor que to." };
  const span = (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;
  if (span > RP_METRICS_MAX_DAYS) return { error: `Máximo ${RP_METRICS_MAX_DAYS} días.` };
  return { from, to };
}

export type MetricDay = { date: string; spend: number; conversions: number | null };

/**
 * Totales por día. Un día sin sincronizar NO sale con 0: va en `missingDays`.
 * `conversions: null` = hubo gasto pero TikTok no entregó el dato.
 */
export function buildMetricDays(input: {
  from: string;
  to: string;
  covered: ReadonlySet<string>;
  rows: ReadonlyArray<{ statDate: string; spend: number; conversions: number | null }>;
}): { days: MetricDay[]; missingDays: string[] } {
  const totals = new Map<string, { spend: number; conversions: number; unknown: boolean }>();
  for (const row of input.rows) {
    const acc = totals.get(row.statDate) ?? { spend: 0, conversions: 0, unknown: false };
    acc.spend += row.spend;
    if (row.conversions == null) acc.unknown = true;
    else acc.conversions += row.conversions;
    totals.set(row.statDate, acc);
  }
  const days: MetricDay[] = [];
  const missingDays: string[] = [];
  for (const date of listDays(input.from, input.to)) {
    if (!input.covered.has(date)) {
      missingDays.push(date);
      continue;
    }
    const t = totals.get(date);
    days.push({
      date,
      spend: Math.round((t?.spend ?? 0) * 100) / 100,
      conversions: t?.unknown ? null : (t?.conversions ?? 0),
    });
  }
  return { days, missingDays };
}
