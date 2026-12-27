import { createAdminClient } from "@/lib/supabase/admin";
import { getHecomClienteAdAccountsOverview } from "@/lib/hecom/ad-accounts.server";
import {
  COD_PIXEL_EVENT_DEFS,
  createTikTokPixelEvents,
  listTikTokPixels,
  transferTikTokPixelToBc,
  shareTikTokPixelToBc,
  type TikTokPixelCategory,
  type TikTokPixelRecord,
} from "@/lib/integrations/tiktok/pixel.server";
import { listHolisticBcAdvertisersCachedFirst, resolveBcIdForHecomBucket } from "@/lib/integrations/tiktok/bc-advertisers.server";
import { isShopifyPartner } from "@/lib/integrations/tiktok/pixel-events.shared";
import { serverEnv } from "@/lib/env/env.server";
import { createPixelInPixelBc, linkTikTokPixelWithRetry, PIXEL_BC_ID } from "@/lib/integrations/tiktok/pixel-bc-owner.server";

export type StoredTikTokPixel = {
  id: string;
  organizationId: string;
  hecomClienteId: string;
  advertiserId: string;
  pixelId: string;
  pixelCode: string | null;
  name: string;
  status: string;
  pixelCategory: string | null;
  eventsJson: unknown;
  /** Shopify ya manda las compras de este píxel (app de TikTok en la tienda). */
  managedByShopify: boolean;
  createdAt: string;
  updatedAt: string;
};

function mapStored(row: Record<string, unknown>): StoredTikTokPixel {
  return {
    id: String(row.id),
    organizationId: String(row.organization_id),
    hecomClienteId: String(row.hecom_cliente_id),
    advertiserId: String(row.advertiser_id),
    pixelId: String(row.pixel_id),
    pixelCode: row.pixel_code ? String(row.pixel_code) : null,
    name: String(row.name ?? ""),
    status: String(row.status ?? "active"),
    pixelCategory: row.pixel_category ? String(row.pixel_category) : null,
    eventsJson: row.events_json ?? [],
    managedByShopify: isShopifyPartner(
      (row.metadata as Record<string, unknown> | null | undefined)?.partner_name,
    ),
    createdAt: String(row.created_at ?? ""),
    updatedAt: String(row.updated_at ?? ""),
  };
}

/**
 * Garantiza un organization_id que exista en `organizations` (FK de tiktok_pixels).
 * Si la membresía apunta a un id huérfano o inválido, recupera otra org del usuario
 * o crea una mínima.
 */
export async function resolveWritableOrganizationId(input: {
  preferredOrganizationId: string;
  userId: string;
}): Promise<string> {
  const admin = createAdminClient();
  const preferred = input.preferredOrganizationId.trim();

  async function orgExists(id: string): Promise<boolean> {
    if (!id) return false;
    const { data } = await admin
      .from("organizations")
      .select("id")
      .eq("id", id)
      .maybeSingle<{ id: string }>();
    return Boolean(data?.id);
  }

  if (await orgExists(preferred)) return preferred;

  const { data: memberships } = await admin
    .from("organization_memberships")
    .select("organization_id")
    .eq("user_id", input.userId)
    .eq("status", "active")
    .order("created_at", { ascending: true });

  for (const row of memberships ?? []) {
    const id = String(
      (row as { organization_id?: string }).organization_id ?? "",
    ).trim();
    if (id && id !== preferred && (await orgExists(id))) return id;
  }

  const slug = `holistic-pixels-${input.userId.replace(/-/g, "").slice(0, 10)}-${Date.now().toString(36)}`;
  const { data: created, error: createErr } = await admin
    .from("organizations")
    .insert({
      name: "Holistic · Píxeles",
      slug,
      created_by: input.userId,
      status: "active",
    })
    .select("id")
    .single<{ id: string }>();

  if (createErr || !created?.id) {
    const fallback = await admin
      .from("organizations")
      .insert({ name: "Holistic · Píxeles", slug: `${slug}-b` })
      .select("id")
      .single<{ id: string }>();
    if (fallback.error || !fallback.data?.id) {
      throw new Error(
        createErr?.message ??
          fallback.error?.message ??
          "No hay organización válida para guardar el píxel.",
      );
    }
    await admin.from("organization_memberships").upsert(
      {
        organization_id: fallback.data.id,
        user_id: input.userId,
        role: "owner",
        status: "active",
      },
      { onConflict: "organization_id,user_id" },
    );
    return fallback.data.id;
  }

  await admin.from("organization_memberships").upsert(
    {
      organization_id: created.id,
      user_id: input.userId,
      role: "owner",
      status: "active",
    },
    { onConflict: "organization_id,user_id" },
  );

  return created.id;
}

export async function assertAdvertiserBelongsToCliente(input: {
  hecomClienteId: string;
  advertiserId: string;
  /** Solo cuentas activas / en uso (en campaña). */
  requireActive?: boolean;
}): Promise<{ advertiserId: string; accountName: string | null }> {
  const advertiserId = input.advertiserId.trim();
  const overview = await getHecomClienteAdAccountsOverview(
    input.hecomClienteId,
    "fast",
  );
  const match = overview.accounts.find(
    (a) => (a.externalAccountId ?? "").trim() === advertiserId,
  );
  if (!match) {
    throw new Error(
      "Esa cuenta ads no pertenece al cliente seleccionado.",
    );
  }
  if (input.requireActive && match.status !== "active") {
    throw new Error(
      "Solo se pueden operar cuentas en uso (activas / en campaña).",
    );
  }
  return { advertiserId, accountName: match.name ?? null };
}

export async function listStoredPixelsForCliente(input: {
  organizationId: string;
  hecomClienteId: string;
}): Promise<StoredTikTokPixel[]> {
  const admin = createAdminClient();
  // Scope principal: cliente Hecom. organization_id puede variar si se sanó la FK.
  const { data, error } = await admin
    .from("tiktok_pixels")
    .select("*")
    .eq("hecom_cliente_id", input.hecomClienteId)
    .neq("status", "archived")
    .order("created_at", { ascending: false });

  if (error) throw new Error(error.message);
  return (data ?? []).map((row) => mapStored(row as Record<string, unknown>));
}

export async function upsertStoredPixel(input: {
  organizationId: string;
  hecomClienteId: string;
  advertiserId: string;
  pixel: TikTokPixelRecord;
  createdBy: string;
  eventsJson?: unknown;
  metadata?: Record<string, unknown>;
}): Promise<StoredTikTokPixel> {
  const admin = createAdminClient();
  const organizationId = await resolveWritableOrganizationId({
    preferredOrganizationId: input.organizationId,
    userId: input.createdBy,
  });
  const now = new Date().toISOString();
  const { data, error } = await admin
    .from("tiktok_pixels")
    .upsert(
      {
        organization_id: organizationId,
        hecom_cliente_id: input.hecomClienteId,
        advertiser_id: input.advertiserId,
        pixel_id: input.pixel.pixelId,
        pixel_code: input.pixel.pixelCode,
        name: input.pixel.pixelName || `Pixel ${input.pixel.pixelId}`,
        status: "active",
        pixel_category: input.pixel.pixelCategory,
        events_json: input.eventsJson ?? [],
        metadata: input.metadata ?? {},
        created_by: input.createdBy,
        updated_at: now,
      },
      { onConflict: "advertiser_id,pixel_id" },
    )
    .select("*")
    .single();

  if (error || !data) {
    throw new Error(error?.message ?? "No se pudo guardar el píxel.");
  }
  return mapStored(data as Record<string, unknown>);
}

export async function syncPixelsFromTikTok(input: {
  organizationId: string;
  hecomClienteId: string;
  advertiserId: string;
  userId: string;
}): Promise<{
  remote: TikTokPixelRecord[];
  stored: StoredTikTokPixel[];
}> {
  await assertAdvertiserBelongsToCliente({
    hecomClienteId: input.hecomClienteId,
    advertiserId: input.advertiserId,
    requireActive: true,
  });

  const organizationId = await resolveWritableOrganizationId({
    preferredOrganizationId: input.organizationId,
    userId: input.userId,
  });

  const { pixels } = await listTikTokPixels({
    advertiserId: input.advertiserId,
    organizationId,
  });

  // Conservar lo ya guardado (dueño del píxel compartido, BC, eventos):
  // sin owner_advertiser_id, "activar eventos" falla desde una cuenta vinculada.
  const { data: existingRows } = await createAdminClient()
    .from("tiktok_pixels")
    .select("pixel_id, metadata, events_json")
    .eq("advertiser_id", input.advertiserId);
  const existing = new Map(
    (existingRows ?? []).map((r) => [String(r.pixel_id), r]),
  );

  const stored: StoredTikTokPixel[] = [];
  for (const pixel of pixels) {
    const prev = existing.get(pixel.pixelId);
    const prevMeta = isPlainRecord(prev?.metadata) ? prev.metadata : {};
    stored.push(
      await upsertStoredPixel({
        organizationId,
        hecomClienteId: input.hecomClienteId,
        advertiserId: input.advertiserId,
        pixel,
        createdBy: input.userId,
        eventsJson: prev?.events_json ?? undefined,
        metadata: {
          ...prevMeta,
          partner_name: pixel.raw.partner_name ?? null,
          synced_at: new Date().toISOString(),
        },
      }),
    );
  }

  return { remote: pixels, stored };
}

export async function createPixelForCliente(input: {
  organizationId: string;
  hecomClienteId: string;
  advertiserId: string;
  pixelName: string;
  userId: string;
  pixelCategory?: TikTokPixelCategory;
  setupCodEvents?: boolean;
}): Promise<{
  pixel: StoredTikTokPixel;
  events: { applied: number; skipped: string[] } | null;
}> {
  const { advertiserId, accountName } = await assertAdvertiserBelongsToCliente({
    hecomClienteId: input.hecomClienteId,
    advertiserId: input.advertiserId,
    requireActive: true,
  });

  const organizationId = await resolveWritableOrganizationId({
    preferredOrganizationId: input.organizationId,
    userId: input.userId,
  });

  const name =
    input.pixelName.trim() ||
    `Holistic · ${accountName || advertiserId}`.slice(0, 80);

  // Los píxeles nacen en el BC de píxeles y se comparten/vinculan al BM del cliente.
  const viaBc = await createPixelInPixelBc({
    pixelName: name,
    pixelCategory: input.pixelCategory ?? "ONLINE_STORE",
    organizationId,
    targets: [{ advertiserId, bcId: await resolveBcIdForAdvertiser(advertiserId) }],
    setupCodEvents: input.setupCodEvents === true,
  });
  if (viaBc.linkFailures.length > 0) {
    throw new Error(
      `El píxel se creó en el BC de píxeles pero no se pudo vincular a la cuenta: ${viaBc.linkFailures[0]!.error}`,
    );
  }
  const created = { ...viaBc.pixel, advertiserId };
  const eventsResult: { applied: number; skipped: string[] } | null =
    viaBc.events ??
    (viaBc.eventsError
      ? { applied: 0, skipped: COD_PIXEL_EVENT_DEFS.map((d) => d.name) }
      : null);
  const eventsJson: unknown = viaBc.events
    ? COD_PIXEL_EVENT_DEFS.map((d) => d.name).filter((n) => !viaBc.events!.skipped.includes(n))
    : viaBc.eventsError
      ? { error: viaBc.eventsError }
      : [];

  const pixel = await upsertStoredPixel({
    organizationId,
    hecomClienteId: input.hecomClienteId,
    advertiserId,
    pixel: created,
    createdBy: input.userId,
    eventsJson,
    metadata: {
      created_via: "ads_holistic",
      owner_advertiser_id: advertiserId,
      bc_id: PIXEL_BC_ID,
      transferred_to_bc: true,
      events_setup: eventsResult,
    },
  });

  return { pixel, events: eventsResult };
}

async function resolveBcIdForAdvertiser(
  advertiserId: string,
): Promise<string> {
  const live = await listHolisticBcAdvertisersCachedFirst().catch(() => []);
  const hit = live.find((row) => row.advertiserId === advertiserId);
  if (hit?.bcId?.trim()) return hit.bcId.trim();
  return (
    serverEnv.tiktokDefaultBcId.trim() ||
    resolveBcIdForHecomBucket("200")
  );
}

/**
 * Crea UN píxel en la cuenta owner y lo vincula (BC pixel link) a las demás.
 * Flujo TikTok: create → transfer a BC → link/update LINK.
 */
export async function createSharedPixelForCliente(input: {
  organizationId: string;
  hecomClienteId: string;
  advertiserIds: string[];
  pixelName: string;
  userId: string;
  pixelCategory?: TikTokPixelCategory;
  setupCodEvents?: boolean;
}): Promise<{
  pixel: StoredTikTokPixel;
  linkedAdvertiserIds: string[];
  linkFailures: { advertiserId: string; error: string }[];
  transferredToBc: boolean;
  events: { applied: number; skipped: string[] } | null;
}> {
  const advertiserIds = [
    ...new Set(input.advertiserIds.map((id) => id.trim()).filter(Boolean)),
  ];
  if (advertiserIds.length === 0) {
    throw new Error("Selecciona al menos una cuenta ads.");
  }

  for (const advertiserId of advertiserIds) {
    await assertAdvertiserBelongsToCliente({
      hecomClienteId: input.hecomClienteId,
      advertiserId,
      requireActive: true,
    });
  }

  const ownerAdvertiserId = advertiserIds[0]!;

  const organizationId = await resolveWritableOrganizationId({
    preferredOrganizationId: input.organizationId,
    userId: input.userId,
  });

  const overview = await getHecomClienteAdAccountsOverview(
    input.hecomClienteId,
    "fast",
  );
  const ownerAccount = overview.accounts.find(
    (a) => (a.externalAccountId ?? "").trim() === ownerAdvertiserId,
  );
  const name =
    input.pixelName.trim() ||
    `Holistic · ${ownerAccount?.name || ownerAdvertiserId}`.slice(0, 80);

  // Los píxeles nacen en el BC de píxeles y se comparten/vinculan al BM de cada cuenta.
  const targets = await Promise.all(
    advertiserIds.map(async (advertiserId) => ({
      advertiserId,
      bcId: await resolveBcIdForAdvertiser(advertiserId),
    })),
  );
  const viaBc = await createPixelInPixelBc({
    pixelName: name,
    pixelCategory: input.pixelCategory ?? "ONLINE_STORE",
    organizationId,
    targets,
    setupCodEvents: input.setupCodEvents === true,
  });
  const created = viaBc.pixel;
  const bcId = PIXEL_BC_ID;
  const transferredToBc = true;
  const linkedAdvertiserIds = viaBc.linkedAdvertiserIds;
  const linkFailures = viaBc.linkFailures;
  const eventsResult: { applied: number; skipped: string[] } | null =
    viaBc.events ??
    (viaBc.eventsError
      ? { applied: 0, skipped: COD_PIXEL_EVENT_DEFS.map((d) => d.name) }
      : null);
  const eventsJson: unknown = viaBc.events
    ? COD_PIXEL_EVENT_DEFS.map((d) => d.name).filter((n) => !viaBc.events!.skipped.includes(n))
    : viaBc.eventsError
      ? { error: viaBc.eventsError }
      : [];

  const sharedMeta = {
    created_via: "ads_holistic_shared",
    owner_advertiser_id: ownerAdvertiserId,
    linked_advertiser_ids: linkedAdvertiserIds,
    link_failures: linkFailures,
    bc_id: bcId,
    transferred_to_bc: transferredToBc,
    events_setup: eventsResult,
  };

  // Guardar fila por cada cuenta vinculada (mismo pixel_id / pixel_code).
  let ownerRow: StoredTikTokPixel | null = null;
  for (const advertiserId of linkedAdvertiserIds) {
    const row = await upsertStoredPixel({
      organizationId,
      hecomClienteId: input.hecomClienteId,
      advertiserId,
      pixel: {
        ...created,
        advertiserId,
        pixelName:
          linkedAdvertiserIds.length > 1
            ? `${created.pixelName || name}`
            : created.pixelName || name,
      },
      createdBy: input.userId,
      eventsJson,
      metadata: sharedMeta,
    });
    if (advertiserId === ownerAdvertiserId) ownerRow = row;
  }

  if (!ownerRow) {
    throw new Error("No se pudo guardar el píxel compartido.");
  }

  return {
    pixel: ownerRow,
    linkedAdvertiserIds,
    linkFailures,
    transferredToBc,
    events: eventsResult,
  };
}

export async function setupCodEventsForStoredPixel(input: {
  organizationId: string;
  hecomClienteId: string;
  pixelRowId: string;
  userId: string;
}): Promise<{ applied: number; skipped: string[]; pixel: StoredTikTokPixel }> {
  const admin = createAdminClient();
  const organizationId = await resolveWritableOrganizationId({
    preferredOrganizationId: input.organizationId,
    userId: input.userId,
  });

  const { data, error } = await admin
    .from("tiktok_pixels")
    .select("*")
    .eq("id", input.pixelRowId)
    .eq("hecom_cliente_id", input.hecomClienteId)
    .maybeSingle();

  if (error || !data) {
    throw new Error(error?.message ?? "Píxel no encontrado.");
  }

  const stored = mapStored(data as Record<string, unknown>);
  await assertAdvertiserBelongsToCliente({
    hecomClienteId: input.hecomClienteId,
    advertiserId: stored.advertiserId,
    requireActive: true,
  });

  // En un píxel compartido solo la cuenta dueña puede crear eventos: desde una
  // cuenta vinculada TikTok responde 40002 "Pixel cannot be modified" (Robinson,
  // 17/10/2026: el botón usó la fila de la 11.0 y fallaron los 8 eventos).
  const ownerAdvertiserId = String(
    ((data as { metadata?: Record<string, unknown> }).metadata ?? {})
      .owner_advertiser_id ?? "",
  ).trim();
  // Con la app de TikTok en Shopify las compras ya llegan: otra regla las contaría doble.
  const { pixels: remote } = await listTikTokPixels({
    advertiserId: stored.advertiserId,
    organizationId,
  });
  if (isShopifyPartner(remote.find((p) => p.pixelId === stored.pixelId)?.raw.partner_name)) {
    throw new Error(
      "Shopify ya manda los eventos de este píxel. No hace falta activarlos: las compras se contarían doble.",
    );
  }

  const ev = await createTikTokPixelEvents({
    advertiserId: ownerAdvertiserId || stored.advertiserId,
    pixelId: stored.pixelId,
    organizationId,
  });

  const eventsJson = COD_PIXEL_EVENT_DEFS.map((d) => d.name).filter(
    (n) => !ev.skipped.includes(n),
  );

  // Los eventos son del píxel, no de la cuenta: se marcan todas sus filas
  // (un píxel compartido tiene una fila por cuenta vinculada).
  const now = new Date().toISOString();
  const { error: siblingsErr } = await admin
    .from("tiktok_pixels")
    .update({ events_json: eventsJson, updated_at: now })
    .eq("pixel_id", stored.pixelId)
    .eq("hecom_cliente_id", input.hecomClienteId);
  if (siblingsErr) throw new Error(siblingsErr.message);

  const { data: updated, error: upErr } = await admin
    .from("tiktok_pixels")
    .update({
      metadata: {
        ...((data as { metadata?: Record<string, unknown> }).metadata ?? {}),
        events_setup: { applied: ev.applied, skipped: ev.skipped },
      },
      updated_at: now,
    })
    .eq("id", stored.id)
    .select("*");

  const own = (updated ?? []).find((row) => String(row.id) === stored.id);
  if (upErr || !own) {
    throw new Error(upErr?.message ?? "No se pudo actualizar eventos.");
  }

  return {
    applied: ev.applied,
    skipped: ev.skipped,
    pixel: mapStored(own as Record<string, unknown>),
  };
}

/**
 * Vincula un píxel ya creado a más cuentas del mismo cliente (BC pixel link).
 * Caso típico: el cliente abre cuentas nuevas después de crear su píxel
 * (Milton Ramos, 13/11/2026: el píxel quedó solo en 2 de sus 5 cuentas).
 */
export async function linkStoredPixelToAdvertisers(input: {
  organizationId: string;
  hecomClienteId: string;
  pixelRowId: string;
  advertiserIds: string[];
  userId: string;
}): Promise<{
  linkedAdvertiserIds: string[];
  linkFailures: { advertiserId: string; error: string }[];
}> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("tiktok_pixels")
    .select("*")
    .eq("id", input.pixelRowId)
    .eq("hecom_cliente_id", input.hecomClienteId)
    .maybeSingle();
  if (error || !data) {
    throw new Error(error?.message ?? "Píxel no encontrado.");
  }

  const row = data as Record<string, unknown>;
  const stored = mapStored(row);
  const pixelCode = stored.pixelCode?.trim();
  if (!pixelCode) {
    throw new Error("Este píxel no tiene código de TikTok; no se puede vincular.");
  }

  const { data: siblings, error: sibErr } = await admin
    .from("tiktok_pixels")
    .select("advertiser_id")
    .eq("pixel_id", stored.pixelId)
    .eq("hecom_cliente_id", input.hecomClienteId);
  if (sibErr) throw new Error(sibErr.message);
  const already = new Set(
    (siblings ?? []).map((s) => String((s as { advertiser_id: unknown }).advertiser_id)),
  );

  const targets = [
    ...new Set(input.advertiserIds.map((id) => id.trim()).filter(Boolean)),
  ].filter((id) => !already.has(id));
  if (targets.length === 0) {
    throw new Error("Elige al menos una cuenta que todavía no tenga este píxel.");
  }
  for (const advertiserId of targets) {
    await assertAdvertiserBelongsToCliente({
      hecomClienteId: input.hecomClienteId,
      advertiserId,
      requireActive: true,
    });
  }

  const metadata = isPlainRecord(row.metadata) ? row.metadata : {};
  const ownerAdvertiserId =
    String(metadata.owner_advertiser_id ?? "").trim() || stored.advertiserId;
  const bcId =
    String(metadata.bc_id ?? "").trim() ||
    (await resolveBcIdForAdvertiser(ownerAdvertiserId));

  const organizationId = await resolveWritableOrganizationId({
    preferredOrganizationId: input.organizationId,
    userId: input.userId,
  });

  // Un píxel creado para una sola cuenta todavía no es asset del BC.
  if (metadata.transferred_to_bc !== true) {
    try {
      await transferTikTokPixelToBc({ bcId, pixelCode, organizationId });
    } catch (e) {
      console.warn("[pixels] link_transfer_warn", {
        bcId,
        msg: e instanceof Error ? e.message : String(e),
      });
    }
  }

  const linkedAdvertiserIds: string[] = [];
  const linkFailures: { advertiserId: string; error: string }[] = [];
  for (const advertiserId of targets) {
    try {
      // Píxel del BC de píxeles: se comparte al BM de la cuenta y se vincula desde ese BM.
      let linkBcId = bcId;
      if (bcId === PIXEL_BC_ID) {
        linkBcId = await resolveBcIdForAdvertiser(advertiserId);
        if (linkBcId !== PIXEL_BC_ID) {
          try {
            await shareTikTokPixelToBc({
              ownerBcId: PIXEL_BC_ID,
              partnerBcId: linkBcId,
              pixelId: stored.pixelId,
              organizationId,
            });
          } catch (shareError) {
            const msg = shareError instanceof Error ? shareError.message : String(shareError);
            if (!/already|exist|duplicate/i.test(msg)) throw shareError;
          }
        }
      }
      await linkTikTokPixelWithRetry({
        bcId: linkBcId,
        pixelCode,
        advertiserIds: [advertiserId],
        relationStatus: "LINK",
        organizationId,
      });
      linkedAdvertiserIds.push(advertiserId);
    } catch (e) {
      linkFailures.push({
        advertiserId,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }

  if (linkedAdvertiserIds.length > 0) {
    const allLinked = [...already, ...linkedAdvertiserIds];
    const nextMeta = {
      ...metadata,
      created_via: metadata.created_via ?? "ads_holistic",
      owner_advertiser_id: ownerAdvertiserId,
      bc_id: bcId,
      transferred_to_bc: true,
      linked_advertiser_ids: allLinked,
    };
    for (const advertiserId of linkedAdvertiserIds) {
      await upsertStoredPixel({
        organizationId,
        hecomClienteId: input.hecomClienteId,
        advertiserId,
        pixel: {
          pixelId: stored.pixelId,
          pixelCode,
          pixelName: stored.name,
          pixelCategory: stored.pixelCategory,
          advertiserId,
          createTime: null,
          raw: {},
        },
        createdBy: input.userId,
        eventsJson: stored.eventsJson,
        metadata: nextMeta,
      });
    }
    const { error: metaErr } = await admin
      .from("tiktok_pixels")
      .update({ metadata: nextMeta, updated_at: new Date().toISOString() })
      .eq("pixel_id", stored.pixelId)
      .eq("hecom_cliente_id", input.hecomClienteId);
    if (metaErr) throw new Error(metaErr.message);
  }

  return { linkedAdvertiserIds, linkFailures };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
