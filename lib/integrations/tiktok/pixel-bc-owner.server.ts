import "server-only";

import {
  createTikTokPixel,
  createTikTokPixelEvents,
  linkTikTokPixelToAdvertisers,
  shareTikTokPixelToBc,
  transferTikTokPixelToBc,
  type TikTokPixelCategory,
  type TikTokPixelRecord,
} from "@/lib/integrations/tiktok/pixel.server";

/** BC "Pixel Holistic Marketing": dueño de todos los píxeles nuevos. */
export const PIXEL_BC_ID = "7437276597784395777";

/**
 * Cuentas del BC de píxeles desde donde se crean (aprobadas; la "3.0" no deja crear por API).
 * Atter debe estar como ADMIN en ellas.
 */
const PIXEL_BC_OWNER_ADVERTISER_IDS = ["7437281172390395921", "7437280400612868113"];

/**
 * TikTok tarda unos segundos en propagar el permiso del píxel compartido al BM:
 * si se vincula enseguida responde "permission to access". Se reintenta con espera.
 */
export async function linkTikTokPixelWithRetry(
  input: Parameters<typeof linkTikTokPixelToAdvertisers>[0],
): Promise<void> {
  const waits = [3000, 5000, 8000, 12000, 15000];
  for (let attempt = 0; ; attempt++) {
    try {
      await linkTikTokPixelToAdvertisers(input);
      return;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (attempt >= waits.length || !/permission|access/i.test(msg)) throw error;
      await new Promise((resolve) => setTimeout(resolve, waits[attempt]));
    }
  }
}

export interface PixelBcResult {
  pixel: TikTokPixelRecord;
  linkedAdvertiserIds: string[];
  linkFailures: { advertiserId: string; error: string }[];
  events: { applied: number; skipped: string[] } | null;
  eventsError: string | null;
}

/**
 * Crea el píxel dentro del BC de píxeles y lo deja vinculado a las cuentas del cliente:
 * create (cuenta del BC de píxeles) → events → transfer al BC → share al BM del cliente → link.
 * `targets`: cuentas del cliente con el BM al que pertenece cada una.
 */
export async function createPixelInPixelBc(input: {
  pixelName: string;
  pixelCategory?: TikTokPixelCategory;
  organizationId?: string;
  targets: { advertiserId: string; bcId: string }[];
  setupCodEvents?: boolean;
}): Promise<PixelBcResult> {
  let created: TikTokPixelRecord | null = null;
  let lastError: unknown = null;
  for (const owner of PIXEL_BC_OWNER_ADVERTISER_IDS) {
    try {
      created = await createTikTokPixel({
        advertiserId: owner,
        pixelName: input.pixelName,
        pixelCategory: input.pixelCategory ?? "ONLINE_STORE",
        organizationId: input.organizationId,
      });
      break;
    } catch (error) {
      lastError = error;
    }
  }
  if (!created) {
    throw lastError instanceof Error ? lastError : new Error("No se pudo crear el píxel en el BC de píxeles.");
  }
  if (!created.pixelCode?.trim() || !created.pixelId?.trim()) {
    throw new Error("TikTok creó el píxel pero no devolvió pixel_code/pixel_id.");
  }

  // Eventos: se crean con la cuenta dueña, antes de pasar el píxel al BC.
  let events: { applied: number; skipped: string[] } | null = null;
  let eventsError: string | null = null;
  if (input.setupCodEvents === true) {
    try {
      const ev = await createTikTokPixelEvents({
        advertiserId: created.advertiserId,
        pixelId: created.pixelId,
        organizationId: input.organizationId,
      });
      events = { applied: ev.applied, skipped: ev.skipped };
    } catch (error) {
      eventsError = error instanceof Error ? error.message : String(error);
    }
  }

  await transferTikTokPixelToBc({
    bcId: PIXEL_BC_ID,
    pixelCode: created.pixelCode,
    organizationId: input.organizationId,
  });

  const linkedAdvertiserIds: string[] = [];
  const linkFailures: { advertiserId: string; error: string }[] = [];
  const sharedBcs = new Set<string>();
  for (const target of input.targets) {
    try {
      if (target.bcId !== PIXEL_BC_ID && !sharedBcs.has(target.bcId)) {
        await shareTikTokPixelToBc({
          ownerBcId: PIXEL_BC_ID,
          partnerBcId: target.bcId,
          pixelId: created.pixelId,
          organizationId: input.organizationId,
        });
        sharedBcs.add(target.bcId);
      }
      await linkTikTokPixelWithRetry({
        bcId: target.bcId,
        pixelCode: created.pixelCode,
        advertiserIds: [target.advertiserId],
        relationStatus: "LINK",
        organizationId: input.organizationId,
      });
      linkedAdvertiserIds.push(target.advertiserId);
    } catch (error) {
      linkFailures.push({
        advertiserId: target.advertiserId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return { pixel: created, linkedAdvertiserIds, linkFailures, events, eventsError };
}
