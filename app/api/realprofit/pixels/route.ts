import { pixelReceivesPurchases } from "@/lib/integrations/tiktok/pixel.server";
import { createPixelToken, pixelCodesWithTokenInUse } from "@/lib/pixels/pixel-tokens.server";
import { listStoredPixelsForCliente } from "@/lib/pixels/tiktok-pixels.server";
import { importClientPixels } from "@/lib/realprofit/client-pixels.server";
import { authorizeRealProfitApi, rpJson } from "@/lib/realprofit/sso.server";

export const runtime = "nodejs";

/**
 * Píxeles del cliente para Real Profit COD (servidor→servidor).
 * { action: "list" } · { action: "connect", pixelRowId, replace? }
 */
export async function POST(request: Request) {
  const auth = authorizeRealProfitApi(request);
  if ("response" in auth) return auth.response;
  const { clienteId, viewOnly } = auth;

  const body = (await request.json().catch(() => null)) as {
    action?: unknown;
    pixelRowId?: unknown;
    replace?: unknown;
  } | null;

  try {
    // También los que el cliente creó por su cuenta en TikTok o Shopify.
    if (body?.action === "list" && !viewOnly) await importClientPixels(clienteId);
    const stored = await listStoredPixelsForCliente({ organizationId: "", hecomClienteId: clienteId });
    // Un píxel compartido tiene una fila por cuenta: se muestra una sola vez.
    const byCode = new Map(
      stored.filter((p) => p.pixelCode).reverse().map((p) => [p.pixelCode!, p]),
    );

    const byShopify = new Set(stored.filter((p) => p.managedByShopify).map((p) => p.pixelCode));
    const inUse = await pixelCodesWithTokenInUse([...byCode.keys()]);

    if (body?.action === "list") {
      return rpJson({
        pixels: [...byCode.values()].reverse().map((p) => ({
          id: p.id,
          name: p.name,
          pixelCode: p.pixelCode,
          status: p.status,
          tokenInUse: inUse.has(p.pixelCode!),
          managedByShopify: byShopify.has(p.pixelCode),
        })),
      });
    }

    if (body?.action === "connect") {
      if (viewOnly) return rpJson({ error: "Vista de solo lectura.", code: "read_only" }, 403);
      const pixel = stored.find((p) => p.id === body.pixelRowId && p.pixelCode);
      if (!pixel) return rpJson({ error: "Píxel no encontrado.", code: "not_found" }, 404);
      // Crear un token anula el anterior: si ya manda eventos, el cliente debe confirmarlo.
      if (inUse.has(pixel.pixelCode!) && body.replace !== true) {
        return rpJson(
          {
            error: "Este píxel ya recibe eventos con otro token. Si lo conectas aquí, el anterior deja de funcionar.",
            code: "token_in_use",
          },
          409,
        );
      }
      // Mismo code que arriba: Real Profit ya pide confirmación con ese y muestra el texto.
      if (byShopify.has(pixel.pixelCode) && body.replace !== true) {
        return rpJson(
          {
            error: "Shopify ya manda las compras de este píxel. Si también lo conectas aquí, TikTok puede contarlas doble.",
            code: "token_in_use",
          },
          409,
        );
      }
      // Lo instalado a mano en la tienda también manda compras y no se ve como "de Shopify".
      // Real Profit conecta solo el único píxel libre: sin este freno se contarían doble.
      if (body.replace !== true) {
        const purchases = await pixelReceivesPurchases({
          advertiserId: pixel.advertiserId,
          pixelId: pixel.pixelId,
        }).catch(() => null);
        if (purchases !== false) {
          return rpJson(
            {
              error: purchases
                ? "Este píxel ya recibe las compras de tu tienda. Si también lo conectas aquí, TikTok puede contarlas doble."
                : "No pudimos comprobar si este píxel ya recibe compras. Si ya funciona en tu tienda, no lo conectes aquí: se contarían doble.",
              code: "token_in_use",
            },
            409,
          );
        }
      }
      const created = await createPixelToken({
        hecomClienteId: clienteId,
        pixelRowId: pixel.id,
        userId: null,
      });
      return rpJson({ pixelCode: created.info.pixelCode, token: created.token });
    }

    return rpJson({ error: "action debe ser list o connect.", code: "bad_request" }, 400);
  } catch (error) {
    console.error("[realprofit-pixels] failed", {
      clienteId,
      message: error instanceof Error ? error.message : "unknown",
    });
    return rpJson({ error: "No pudimos cargar los píxeles.", code: "unavailable" }, 503);
  }
}
