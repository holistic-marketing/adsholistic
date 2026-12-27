import { loadClientMetrics } from "@/lib/realprofit/client-metrics.server";
import { authorizeRealProfitApi, rpJson } from "@/lib/realprofit/sso.server";
import { parseMetricsRange } from "@/lib/realprofit/sso-contract";

export const runtime = "nodejs";

/** Gasto y conversiones de TikTok para Real Profit COD (servidor→servidor). { from, to } */
export async function POST(request: Request) {
  const auth = authorizeRealProfitApi(request);
  if ("response" in auth) return auth.response;
  const range = parseMetricsRange(await request.json().catch(() => null));
  if ("error" in range) return rpJson({ error: range.error, code: "bad_request" }, 400);
  try {
    const metrics = await loadClientMetrics({ hecomClienteId: auth.clienteId, ...range });
    if (!metrics) return rpJson({ error: "Cliente no encontrado.", code: "not_found" }, 404);
    return rpJson(metrics);
  } catch (error) {
    console.error("[realprofit-metrics] failed", {
      clienteId: auth.clienteId,
      message: error instanceof Error ? error.message : "unknown",
    });
    return rpJson({ error: "No pudimos cargar las conversiones.", code: "unavailable" }, 503);
  }
}
