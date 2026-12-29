import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { createHecomAdminClient } from "@/lib/hecom/supabase.server";
import { getHecomCliente } from "@/lib/hecom/clientes.server";
import { resolveOrganizationIdForHecomCliente } from "@/lib/hecom/resolve-cliente-organization.server";
import {
  detectClienteTikTokUsers,
  listFreeTikTokAccounts,
  staffGiveFreeTikTokAccounts,
} from "@/lib/hecom/staff-create-tiktok-accounts.server";
import { linkTikTokCuentaToHecomCliente } from "@/lib/hecom/link-tiktok-cuenta.server";
import { HECOM_BM_BUCKET_TO_BC, resolveBmBucketFromBcId } from "@/lib/hecom/bm-bucket.shared";
import {
  getAdvertiserBudgetSnapshot,
  resolveTikTokFinanceAccessToken,
} from "@/lib/integrations/tiktok/bc-finance.server";
import { tiktokRequest } from "@/lib/integrations/tiktok/http.server";
import { spendableUsdFromFinanceSnapshot, usdToCents } from "@/lib/integrations/tiktok/spendable-budget.shared";
import { getAdAccountLedgerBalances, getWalletLedgerBalance } from "@/lib/ledger/ledger.server";
import { isStaffBlockedAdAccount, isStaffBlockedHecomCliente } from "@/lib/payments/staff-block.server";
import { isRecord } from "@/lib/records";
import { BotError } from "@/lib/ops/support-bot/policy";

/** Lectura y cambios de cuentas ads para el bot de soporte. */

export type BotAccount = {
  advertiserId: string;
  name: string;
  bmBucket: string | null;
  /** Fila de la cuenta en la organización del cliente (nula si aún no existe). */
  adAccountId: string | null;
  disabled: boolean;
  blocked: boolean;
  balanceCents: number;
  lifetimeSpendCents: number;
};

export type BotCliente = {
  id: string;
  name: string;
  organizationId: string | null;
  walletCents: number;
  blocked: boolean;
  accounts: BotAccount[];
};

type AdAccountRow = {
  id: string;
  organization_id: string;
  external_account_id: string | null;
  status: string;
  metadata: unknown;
};

export async function loadBotCliente(clienteId: string): Promise<BotCliente> {
  const cliente = await getHecomCliente(clienteId);
  if (!cliente) throw new BotError("No encontré a ese cliente.", 404);

  // Sin filas en Hecom, el panel muestra la cuenta principal de la ficha: aquí también.
  const linked =
    cliente.tiktokAccounts.length > 0
      ? cliente.tiktokAccounts.map((a) => ({ id: a.advertiserId, name: a.advertiserName, bm: a.bmBucket }))
      : cliente.tiktokAdvertiserId
        ? [{ id: cliente.tiktokAdvertiserId, name: cliente.tiktokAdvertiserName, bm: null }]
        : [];

  const organizationId = await resolveOrganizationIdForHecomCliente(cliente.id);
  let rows: AdAccountRow[] = [];
  let walletCents = 0;
  let balances: Awaited<ReturnType<typeof getAdAccountLedgerBalances>> = new Map();
  if (organizationId) {
    const [wallet, ledger, accountRows] = await Promise.all([
      getWalletLedgerBalance(organizationId),
      getAdAccountLedgerBalances(organizationId),
      linked.length
        ? createAdminClient()
            .from("ad_accounts")
            .select("id,organization_id,external_account_id,status,metadata")
            .eq("organization_id", organizationId)
            .eq("platform", "tiktok")
            .in("external_account_id", linked.map((a) => a.id))
        : Promise.resolve({ data: [], error: null }),
    ]);
    if (accountRows.error) throw new BotError("No pude leer las cuentas del cliente. Inténtalo de nuevo.", 502);
    walletCents = wallet?.availableBalanceCents ?? 0;
    balances = ledger;
    rows = (accountRows.data ?? []) as AdAccountRow[];
  }

  return {
    id: cliente.id,
    name: cliente.name,
    organizationId,
    walletCents,
    blocked: isStaffBlockedHecomCliente(cliente.id),
    accounts: linked.map((a) => {
      const row = rows.find((r) => r.external_account_id === a.id) ?? null;
      const balance = row ? balances.get(row.id) : undefined;
      return {
        advertiserId: a.id,
        name: a.name?.trim() || `Cuenta ${a.id}`,
        bmBucket: a.bm,
        adAccountId: row?.id ?? null,
        disabled: row?.status === "disabled",
        blocked: isStaffBlockedAdAccount({
          status: row?.status,
          metadata: row?.metadata,
          externalAccountId: a.id,
          hecomClienteId: cliente.id,
        }),
        balanceCents: balance?.availableBalanceCents ?? 0,
        lifetimeSpendCents: balance?.lifetimeSpendCents ?? 0,
      };
    }),
  };
}

/** La cuenta tiene que ser del cliente elegido; nunca se confía en el ID que manda la pantalla. */
export function requireAccount(cliente: BotCliente, advertiserId: string): BotAccount {
  const account = cliente.accounts.find((a) => a.advertiserId === advertiserId);
  if (!account) throw new BotError(`Esa cuenta no es de ${cliente.name}.`, 403);
  return account;
}

export type LiveAccount = {
  spendableCents: number;
  spentCents: number;
  unlimited: boolean;
};

/** Saldo real en TikTok. Nulo = TikTok no respondió: quien llama decide si sigue. */
export async function readLiveAccount(
  advertiserId: string,
  bmBucket: string | null,
  organizationId?: string | null,
): Promise<LiveAccount | null> {
  let bcId = bmBucket ? (HECOM_BM_BUCKET_TO_BC[bmBucket] ?? null) : null;
  try {
    if (!bcId) {
      const { probeAgencyBcForAdvertiser } = await import("@/lib/payments/resolve-funding-bc.server");
      bcId = (await probeAgencyBcForAdvertiser({ advertiserId }))?.bcId ?? null;
    }
    if (!bcId) return null;
    const snapshot = await getAdvertiserBudgetSnapshot({
      bcId,
      advertiserId,
      organizationId: organizationId ?? undefined,
    });
    if (!snapshot) return null;
    return {
      spendableCents: usdToCents(spendableUsdFromFinanceSnapshot(snapshot)),
      spentCents: usdToCents(snapshot.budgetCost),
      unlimited:
        String(snapshot.budgetMode).toUpperCase() === "UNLIMITED" &&
        String(snapshot.paymentPortfolioType).toUpperCase() === "SHARED",
    };
  } catch (error) {
    console.warn("[support-bot] saldo TikTok no disponible", {
      advertiserId,
      error: error instanceof Error ? error.message : "unknown",
    });
    return null;
  }
}

type AdvertiserInfo = { name: string; enabled: boolean };

export async function readAdvertiserInfo(advertiserId: string): Promise<AdvertiserInfo | null> {
  try {
    const { token } = await resolveTikTokFinanceAccessToken();
    const data = await tiktokRequest<{ list?: Array<{ name?: string; status?: string }> }>({
      path: "/advertiser/info/",
      accessToken: token,
      query: { advertiser_ids: [advertiserId], fields: ["advertiser_id", "name", "status"] },
    });
    const row = data.list?.[0];
    return row ? { name: String(row.name ?? "").trim(), enabled: row.status === "STATUS_ENABLE" } : null;
  } catch (error) {
    console.warn("[support-bot] advertiser/info falló", {
      advertiserId,
      error: error instanceof Error ? error.message : "unknown",
    });
    return null;
  }
}

/** Dueño actual de la cuenta en Hecom (tabla de cuentas o cuenta principal de la ficha). */
export async function findAccountOwner(
  advertiserId: string,
): Promise<{ clienteId: string; name: string } | null> {
  const hecom = createHecomAdminClient();
  const [links, primary] = await Promise.all([
    hecom.from("cliente_tiktok_cuentas").select("client_id").eq("advertiser_id", advertiserId).limit(1),
    hecom.from("clientes").select("id,name").eq("tiktok_advertiser_id", advertiserId).limit(1),
  ]);
  // Falla cerrada: sin saber quién es el dueño no se vincula nada.
  if (links.error || primary.error) throw new BotError("No pude revisar quién tiene esa cuenta. Inténtalo de nuevo.", 502);
  const linkedId = links.data?.[0]?.client_id ? String(links.data[0].client_id) : null;
  if (linkedId) {
    const owner = await getHecomCliente(linkedId);
    return { clienteId: linkedId, name: owner?.name ?? "otro cliente" };
  }
  const row = primary.data?.[0];
  return row ? { clienteId: String(row.id), name: String(row.name) } : null;
}

/** Fila de la cuenta en la organización del cliente; la crea si aún no existe. */
export async function ensureAdAccountRow(input: {
  organizationId: string;
  cliente: { id: string; name: string };
  advertiserId: string;
  name: string;
  actorId: string | null;
}): Promise<string> {
  const admin = createAdminClient();
  const find = async () => {
    const { data, error } = await admin
      .from("ad_accounts")
      .select("id")
      .eq("organization_id", input.organizationId)
      .eq("platform", "tiktok")
      .eq("external_account_id", input.advertiserId)
      .maybeSingle<{ id: string }>();
    if (error) throw new Error(error.message);
    return data?.id ?? null;
  };
  const existing = await find();
  if (existing) return existing;
  const { ensureAdvertisersInOrganizationForAllocation } = await import("@/services/payments.service");
  await ensureAdvertisersInOrganizationForAllocation({
    organizationId: input.organizationId,
    clienteId: input.cliente.id,
    clienteName: input.cliente.name,
    userId: input.actorId,
    advertisers: [{ advertiserId: input.advertiserId, name: input.name }],
  });
  const created = await find();
  if (!created) throw new Error("No se pudo registrar la cuenta en el panel del cliente.");
  return created;
}

async function adAccountRows(advertiserId: string) {
  const { data, error } = await createAdminClient()
    .from("ad_accounts")
    .select("id,organization_id,status,metadata")
    .eq("platform", "tiktok")
    .eq("external_account_id", advertiserId);
  if (error) throw new Error(error.message);
  return (data ?? []) as Array<{ id: string; organization_id: string; status: string; metadata: unknown }>;
}

async function patchAdAccount(id: string, patch: Record<string, unknown>) {
  const { error } = await createAdminClient()
    .from("ad_accounts")
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq("id", id);
  if (error) throw new Error(error.message);
}

export async function renameAccount(input: {
  cliente: BotCliente;
  advertiserId: string;
  newName: string;
}): Promise<string[]> {
  const notes: string[] = [];
  const hecom = createHecomAdminClient();
  const info = await readAdvertiserInfo(input.advertiserId);

  const { error: linkError } = await hecom
    .from("cliente_tiktok_cuentas")
    .update({ advertiser_name: input.newName })
    .eq("client_id", input.cliente.id)
    .eq("advertiser_id", input.advertiserId);
  if (linkError) throw new Error("No se pudo guardar el nombre en Hecom.");
  const { error: primaryError } = await hecom
    .from("clientes")
    .update({ tiktok_advertiser_name: input.newName })
    .eq("id", input.cliente.id)
    .eq("tiktok_advertiser_id", input.advertiserId);
  if (primaryError) notes.push("La ficha de Hecom sigue con el nombre anterior como cuenta principal.");

  for (const row of await adAccountRows(input.advertiserId)) {
    await patchAdAccount(row.id, {
      name: input.newName,
      external_account_name: input.newName,
      metadata: {
        ...(isRecord(row.metadata) ? row.metadata : {}),
        display_name_locked: true,
        display_name_source: "hecom",
      },
    });
  }

  // TikTok solo acepta el cambio en cuentas activas y tarda en mostrarlo.
  if (info && !info.enabled) {
    notes.push("TikTok no cambia el nombre de cuentas baneadas o inactivas: allá sigue el anterior.");
    return notes;
  }
  try {
    const { token } = await resolveTikTokFinanceAccessToken(input.cliente.organizationId ?? undefined);
    await tiktokRequest({
      path: "/advertiser/update/",
      accessToken: token,
      method: "POST",
      body: { advertiser_id: input.advertiserId, name: input.newName },
    });
    notes.push("TikTok recibió el cambio, pero puede tardar o no aplicarlo. Revísalo más tarde en Ads Manager.");
  } catch (error) {
    console.error("[support-bot] rename TikTok falló", error);
    notes.push("TikTok no aceptó el cambio: allá sigue el nombre anterior.");
  }
  return notes;
}

export async function linkAccount(input: {
  cliente: BotCliente;
  advertiserId: string;
  bmBucket: string;
  name: string;
  actorId: string | null;
}): Promise<string[]> {
  const owner = await findAccountOwner(input.advertiserId);
  if (owner && owner.clienteId !== input.cliente.id) {
    throw new BotError(`Esa cuenta ahora es de ${owner.name}. Desvincúlala primero.`, 409);
  }
  await linkTikTokCuentaToHecomCliente({
    clientId: input.cliente.id,
    advertiserId: input.advertiserId,
    advertiserName: input.name,
    bmBucket: input.bmBucket,
  });
  if (!input.cliente.organizationId) {
    return ["El cliente todavía no tiene usuario en el panel. La verá cuando entre por primera vez."];
  }

  const info = await readAdvertiserInfo(input.advertiserId);
  const rowId = await ensureAdAccountRow({
    organizationId: input.cliente.organizationId,
    cliente: input.cliente,
    advertiserId: input.advertiserId,
    name: input.name,
    actorId: input.actorId,
  });
  // Quita la marca de "liberada" y deja la fila del cliente activa y a su nombre.
  for (const row of await adAccountRows(input.advertiserId)) {
    const metadata = { ...(isRecord(row.metadata) ? row.metadata : {}) };
    const wasReleased = metadata.liberada;
    delete metadata.liberada;
    if (row.id === rowId) {
      delete metadata.archived_at;
      delete metadata.archived_by;
      metadata.hecom_cliente_id = input.cliente.id;
      metadata.hecom_cliente_name = input.cliente.name;
      await patchAdAccount(row.id, {
        name: input.name,
        external_account_name: input.name,
        external_business_id: HECOM_BM_BUCKET_TO_BC[input.bmBucket],
        status: info && !info.enabled ? "disabled" : "active",
        metadata,
      });
    } else if (wasReleased != null) {
      metadata.liberada_antes = wasReleased;
      await patchAdAccount(row.id, { metadata });
    }
  }
  return [];
}

export type FreeAccount = { advertiserId: string; name: string; bmBucket: string };

/** Cuentas libres de todos los BM. Un BM que no responde se informa aparte, no tumba al resto. */
export async function listFreeAccounts(): Promise<{ accounts: FreeAccount[]; failed: string[] }> {
  const buckets = ["300", "200", "30", "10"];
  const lists = await Promise.allSettled(buckets.map((bm) => listFreeTikTokAccounts(bm)));
  const accounts: FreeAccount[] = [];
  const failed: string[] = [];
  lists.forEach((list, i) => {
    if (list.status === "rejected") failed.push(buckets[i]);
    else accounts.push(...list.value.map((a) => ({ ...a, bmBucket: buckets[i] })));
  });
  return { accounts, failed };
}

/** ¿Está en «Cuentas libres»? Si TikTok no responde se frena: entregarla a ciegas la dejaría a medias. */
export async function isFreeAccount(advertiserId: string, bmBucket: string): Promise<boolean> {
  try {
    return (await listFreeTikTokAccounts(bmBucket)).some((a) => a.advertiserId === advertiserId);
  } catch {
    throw new BotError("TikTok no respondió la lista de cuentas libres. Inténtalo en unos minutos.", 503);
  }
}

/** Usuarios de TikTok del cliente, los mismos que «Cuentas libres» marca solos. */
export async function suggestedTikTokUsers(clienteId: string): Promise<Array<{ userId: string; userName: string }>> {
  try {
    return (await detectClienteTikTokUsers(clienteId))
      .filter((u) => u.suggested)
      .map(({ userId, userName }) => ({ userId, userName }));
  } catch (error) {
    console.warn("[support-bot] usuarios de TikTok no disponibles", error);
    return [];
  }
}

/** Entrega una cuenta libre con el mismo proceso de la sección «Cuentas libres». */
export async function giveFreeAccount(input: {
  cliente: BotCliente;
  advertiserId: string;
  bmBucket: string;
  accessUserIds: string[];
  actorId: string;
}): Promise<{ name: string; linked: boolean; notes: string[] }> {
  const { created, error, invites } = await staffGiveFreeTikTokAccounts({
    hecomClienteId: input.cliente.id,
    bmBucket: input.bmBucket,
    count: 1,
    advertiserIds: [input.advertiserId],
    accessUserIds: input.accessUserIds,
    actorUserId: input.actorId,
  });
  const given = created[0];
  if (error || !given) throw new Error(error ?? "TikTok no entregó la cuenta.");
  const notes: string[] = [];
  if (!given.inPanel) {
    notes.push(
      input.cliente.organizationId
        ? "Todavía no aparece en su panel: puede tardar unos minutos."
        : "El cliente todavía no tiene usuario en el panel. La verá cuando entre por primera vez.",
    );
  }
  if (given.access.some((a) => !a.ok)) notes.push("TikTok no dio el acceso a todos sus usuarios. Revísalo en «Cuentas libres».");
  for (const invite of invites ?? []) {
    notes.push(invite.ok ? `Acceso en TikTok para ${invite.email}: ${invite.message}` : `No se pudo invitar a ${invite.email} a TikTok: ${invite.message}`);
  }
  if (!given.access.length && !invites?.length) notes.push("Nadie recibió acceso en TikTok: hay que darlo aparte.");
  if (given.renameManual || given.renameRequested === false) notes.push("TikTok no aceptó el nombre nuevo: hay que cambiarlo a mano.");
  else if (given.renameRequested) notes.push("El nombre nuevo puede tardar unos minutos en verse en TikTok.");
  return { name: given.advertiserName, linked: given.hecomLinked, notes };
}

export async function unlinkAccount(input: {
  cliente: BotCliente;
  advertiserId: string;
  name: string;
  actorId: string | null;
  /** Solo si el cliente aún no tiene organización: ahí se guarda la marca. */
  fallbackOrganizationId: string | null;
}): Promise<{ notes: string[]; backup: unknown }> {
  const hecom = createHecomAdminClient();
  const { data: links, error: readError } = await hecom
    .from("cliente_tiktok_cuentas")
    .select("*")
    .eq("client_id", input.cliente.id)
    .eq("advertiser_id", input.advertiserId);
  if (readError) throw new Error("No se pudo leer el vínculo en Hecom.");

  // El auto-mapeo de cada hora vuelve a vincular por nombre toda cuenta suelta, salvo
  // las marcadas como "liberada". Por eso la marca va antes que el borrado.
  const organizationId = input.cliente.organizationId ?? input.fallbackOrganizationId;
  if (!organizationId) throw new Error("No hay dónde guardar la marca de cuenta liberada.");
  await ensureAdAccountRow({
    organizationId,
    cliente: input.cliente,
    advertiserId: input.advertiserId,
    name: input.name,
    actorId: input.actorId,
  });
  const now = new Date().toISOString();
  const before = await adAccountRows(input.advertiserId);
  const restore = async () => {
    for (const row of before) {
      await patchAdAccount(row.id, { status: row.status, metadata: row.metadata }).catch(() => undefined);
    }
  };
  try {
    for (const row of before) {
      const metadata: Record<string, unknown> = { ...(isRecord(row.metadata) ? row.metadata : {}) };
      metadata.liberada = now;
      metadata.archived_at = now;
      metadata.archived_by = input.actorId;
      metadata.hecom_cliente_id_anterior = metadata.hecom_cliente_id ?? input.cliente.id;
      delete metadata.hecom_cliente_id;
      delete metadata.hecom_cliente_name;
      await patchAdAccount(row.id, { status: "disabled", metadata });
    }
    const { error } = await hecom
      .from("cliente_tiktok_cuentas")
      .delete()
      .eq("client_id", input.cliente.id)
      .eq("advertiser_id", input.advertiserId);
    if (error) throw new Error("Hecom no dejó quitar el vínculo.");
  } catch (error) {
    await restore();
    throw error;
  }

  const notes: string[] = [];
  // Si era la principal de la ficha hay que limpiarla, o el cliente la seguiría viendo.
  const { error: primaryError } = await hecom
    .from("clientes")
    .update({ tiktok_advertiser_id: null, tiktok_advertiser_name: null })
    .eq("id", input.cliente.id)
    .eq("tiktok_advertiser_id", input.advertiserId);
  if (primaryError) notes.push("Sigue como cuenta principal en la ficha de Hecom: hay que quitarla a mano.");
  notes.push("La cuenta sigue activa en TikTok. Quien tenía acceso en Ads Manager lo conserva.");
  return { notes, backup: links ?? [] };
}

export function bucketFromBc(bcId: string | null | undefined): string | null {
  return resolveBmBucketFromBcId(bcId);
}
