import { isIP } from "node:net";

export type SecuritySource = "application" | "edge" | "browser" | "historical" | "admin";
export type SecurityOutcome = "observed" | "success" | "rejected" | "limited" | "error" | "challenge";
export type SecurityEvent = {
  project_id?: string;
  external_id?: string; occurred_at?: string; source: SecuritySource; event_kind: string;
  outcome: SecurityOutcome; ip?: string | null; country?: string | null; region?: string | null;
  city?: string | null; method?: string | null; path?: string | null; status_code?: number | null;
  request_id?: string | null; actor_user_id?: string | null; attempted_email?: string | null;
  identity_verified?: boolean; user_agent?: string | null; hostname?: string | null;
  duration_ms?: number; rule_id?: string | null; firewall_action?: string | null;
  environment?: string; event_count?: number; note?: string | null;
};
export function cleanText(value: unknown, limit: number): string | null {
  return typeof value === "string" ? value.replace(/[\x00-\x1f\x7f]/g," ").slice(0,limit) : null;
}
export function validIp(value: unknown): string | null {
  return typeof value === "string" && isIP(value.trim()) ? value.trim() : null;
}
export function cleanEmail(value: unknown): string | null {
  if(typeof value!=="string" || value.length>254) return null;
  const email=value.trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}
export function safePath(value: unknown): string {
  try {
    const path=new URL(String(value),"https://security.invalid").pathname;
    if (/^\/(?:aliado|p\/lo-pagado|api\/public\/lo-pagado)\//.test(path)) {
      return path.replace(/\/[^/]+\/?$/, "/[redacted]").slice(0,512);
    }
    // Route segments may contain invitation/payment tokens. Keep the route, not the secret.
    return path.split("/").map((segment, index, parts) =>
      segment.length>32 || (segment.length>=16 && /[a-z]/i.test(segment) && /\d/.test(segment)) ||
      /^(?:rastreo|tracking|token|invitation|reset-password)$/.test(parts[index-1] ?? "")
        ? "[redacted]" : segment).join("/").slice(0,512);
  } catch { return "/[invalid]"; }
}
export function outcomeForStatus(status: number): SecurityOutcome {
  if(status===429) return "limited";
  if(status>=500) return "error";
  if(status>=400) return "rejected";
  return "observed"; // HTTP 200 alone does not prove authentication.
}
export function requestEvidence(request: Request, trustedVercel: boolean) {
  const h=request.headers;
  const ip=trustedVercel ? validIp(h.get("x-vercel-forwarded-for") ?? h.get("x-real-ip")) : null;
  return {
    ip, country:trustedVercel?cleanText(h.get("x-vercel-ip-country"),8):null,
    region:trustedVercel?cleanText(h.get("x-vercel-ip-country-region"),80):null,
    city:trustedVercel?cleanText(h.get("x-vercel-ip-city"),100):null,
    method:cleanText(request.method,12),path:safePath(request.url),
    user_agent:cleanText(h.get("user-agent"),512),
    hostname:cleanText(new URL(request.url).hostname,254),
    request_id:trustedVercel?cleanText(h.get("x-vercel-id"),200):null,
  };
}

/** Allowlist only: no message, body, cookies, headers, query or referrer is retained. */
export function parseDrainEvent(raw: unknown, projectId: string): SecurityEvent | null {
  if(!raw || typeof raw!=="object")return null;
  const log=raw as Record<string,unknown>;
  if(log.projectId!==projectId || log.environment!=="production")return null;
  const p=log.proxy as Record<string,unknown> | undefined;
  if(!p || typeof p!=="object" || typeof log.id!=="string" || !Number.isFinite(log.timestamp))return null;
  const path=safePath(p.path ?? log.path);
  if(path.startsWith("/api/security/") || path.startsWith("/_next/") || /\.(png|ico|jpg|svg|woff2?|css|js)$/.test(path))return null;
  const action=cleanText(p.wafAction,40);
  const status=typeof p.statusCode==="number"?p.statusCode:typeof log.statusCode==="number"?log.statusCode:null;
  const timestamp=Number(log.timestamp);
  if(timestamp<0 || timestamp>Date.now()+300000)return null;
  return {
    external_id:`vercel:${log.id.slice(0,200)}`,occurred_at:new Date(timestamp).toISOString(),
    source:"edge",event_kind:log.source==="firewall"?"firewall.request":"http.request",
    outcome:action==="deny"?"rejected":action==="challenge"?"challenge":action==="rate_limit"?"limited":log.statusCode===-1?"error":status===null?"observed":outcomeForStatus(status),
    ip:validIp(p.clientIp),path,method:cleanText(p.method,12),hostname:cleanText(p.host,254),
    status_code:status,request_id:cleanText(p.vercelId ?? log.requestId,200),
    user_agent:cleanText(Array.isArray(p.userAgent)?p.userAgent[0]:p.userAgent,512),
    rule_id:cleanText(p.wafRuleId,200),firewall_action:action,environment:"production",
  };
}
