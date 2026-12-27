import "server-only";
import { getHecomClienteAdAccountsOverview } from "@/lib/hecom/ad-accounts.server";
import { createHecomAdminClient } from "@/lib/hecom/supabase.server";
import { listTikTokPixels } from "@/lib/integrations/tiktok/pixel.server";
import { forEachUntil } from "@/lib/radar/job-runs.server";
import { createAdminClient } from "@/lib/supabase/admin";

/** Real Profit espera 20 s: pasado esto se responde con lo que ya está guardado. */
const BUDGET_MS = 8_000;
const FRESH_MS = 10 * 60_000;
const lastImport = new Map<string, number>();

/**
 * Trae de TikTok los píxeles de las cuentas activas del cliente, aunque los haya creado
 * fuera de Ads Holistic. Nunca lanza: si TikTok falla se muestran los guardados.
 *
 * No importa un píxel que ya es de otro cliente ni los de una cuenta que antes fue de
 * otro: conectarlo anularía el token del dueño real.
 */
export async function importClientPixels(hecomClienteId: string): Promise<void> {
  if (Date.now() - (lastImport.get(hecomClienteId) ?? 0) < FRESH_MS) return;
  const deadlineMs = Date.now() + BUDGET_MS;
  try {
    const overview = await getHecomClienteAdAccountsOverview(hecomClienteId, "fast");
    const ids = [
      ...new Set(
        overview.accounts
          .filter((a) => a.status === "active")
          .map((a) => a.externalAccountId?.trim() ?? "")
          .filter(Boolean),
      ),
    ];
    if (ids.length === 0) return;

    const admin = createAdminClient();
    const [previousOwners, accounts] = await Promise.all([
      createHecomAdminClient()
        .from("tiktok_spend_snapshots")
        .select("advertiser_id")
        .in("advertiser_id", ids)
        .neq("client_id", hecomClienteId)
        .limit(1000),
      admin
        .from("ad_accounts")
        .select("external_account_id, organization_id")
        .in("external_account_id", ids),
    ]);
    if (previousOwners.error) throw new Error(`tiktok_spend_snapshots: ${previousOwners.error.message}`);
    if (accounts.error) throw new Error(`ad_accounts: ${accounts.error.message}`);
    const transferred = new Set((previousOwners.data ?? []).map((r) => String(r.advertiser_id).trim()));
    const orgByAccount = new Map(
      (accounts.data ?? []).map((r) => [String(r.external_account_id).trim(), String(r.organization_id)]),
    );

    const pending = await forEachUntil(
      ids.filter((id) => !transferred.has(id) && orgByAccount.has(id)),
      3,
      deadlineMs,
      async (advertiserId) => {
        // Una cuenta que TikTok rechaza no frena a las demás.
        const { pixels } = await listTikTokPixels({ advertiserId }).catch((error: unknown) => {
          console.warn("[realprofit-pixels] list_failed", {
            advertiserId,
            message: error instanceof Error ? error.message : "unknown",
          });
          return { pixels: [] };
        });
        if (pixels.length === 0) return;
        const { data: rows, error } = await admin
          .from("tiktok_pixels")
          .select("id, pixel_id, advertiser_id, hecom_cliente_id, metadata")
          .in("pixel_id", pixels.map((p) => p.pixelId));
        if (error) throw new Error(`tiktok_pixels: ${error.message}`);
        for (const pixel of pixels) {
          const same = (rows ?? []).filter((r) => String(r.pixel_id) === pixel.pixelId);
          if (same.some((r) => String(r.hecom_cliente_id) !== hecomClienteId)) continue;
          const partnerName = pixel.raw.partner_name ?? null;
          const current = same.find((r) => String(r.advertiser_id) === advertiserId);
          const now = new Date().toISOString();
          // Lo ya guardado se conserva (archivado, dueño, eventos): solo se anota Shopify.
          const { error: saveError } = current
            ? await admin
                .from("tiktok_pixels")
                .update({
                  metadata: { ...(current.metadata as Record<string, unknown> | null), partner_name: partnerName },
                  updated_at: now,
                })
                .eq("id", current.id)
            : await admin.from("tiktok_pixels").insert({
                organization_id: orgByAccount.get(advertiserId),
                hecom_cliente_id: hecomClienteId,
                advertiser_id: advertiserId,
                pixel_id: pixel.pixelId,
                pixel_code: pixel.pixelCode,
                name: pixel.pixelName || `Pixel ${pixel.pixelId}`,
                pixel_category: pixel.pixelCategory,
                metadata: { imported_via: "realprofit", partner_name: partnerName, synced_at: now },
              });
          if (saveError) throw new Error(`tiktok_pixels: ${saveError.message}`);
        }
      },
    );
    if (pending.length === 0) lastImport.set(hecomClienteId, Date.now());
  } catch (error) {
    console.warn("[realprofit-pixels] import_failed", {
      hecomClienteId,
      message: error instanceof Error ? error.message : "unknown",
    });
  }
}
