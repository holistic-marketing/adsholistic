import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { allocateWithOptionalTikTokFunding } from "@/lib/payments/allocate-with-tiktok.server";
import { reclaimSuspendedOnRequest } from "@/lib/payments/auto-reclaim-banned.server";
import { reclaimFromAdAccountWithTikTok } from "@/lib/payments/reclaim-with-tiktok.server";
import {
  ensureAdAccountRow,
  findAccountOwner,
  giveFreeAccount,
  linkAccount,
  loadBotCliente,
  renameAccount,
  renameLooseAccount,
  requireAccount,
  unlinkAccount,
  type BotCliente,
} from "@/lib/ops/support-bot/accounts.server";
import { creditVoucher, type VoucherPayload } from "@/lib/ops/support-bot/voucher.server";
import { assertAccountCanBeUnlinked, assertCanReceive, assertCanSend } from "@/lib/ops/support-bot/prepare.server";
import { BotError, minTopUpCents, type BotInput, type BotResult } from "@/lib/ops/support-bot/policy";

/** Ejecución de una acción ya confirmada. Se llama una sola vez por acción. */

export type BotPayload = {
  input: BotInput;
  voucher?: VoucherPayload;
  /** `free`: sale de «Cuentas libres» y se entrega con ese proceso. */
  link?: { bmBucket: string; name: string; free?: { accessUserIds: string[] } };
};

export type BotActor = {
  id: string;
  email: string;
  organizationId: string | null;
  isSuperAdmin: boolean;
};

/** Parte del dinero ya se movió: el mensaje dice dónde quedó y no se debe repetir. */
export class BotPartialError extends Error {
  constructor(
    message: string,
    readonly steps: string[],
  ) {
    super(message);
    this.name = "BotPartialError";
  }
}

const usd = (cents: number) => `USD ${(cents / 100).toFixed(2)}`;

/** Traduce los errores internos más comunes; el resto ya viene en español. */
function friendly(error: unknown): string {
  const message = error instanceof Error ? error.message : "Error desconocido.";
  const wallet = /Insufficient wallet balance\. available=(-?\d+)/.exec(message);
  if (wallet) return `En la cartera solo hay ${usd(Number(wallet[1]))}.`;
  if (/ledger_transfer_between_wallets|ops_bot_actions/.test(message)) {
    return "Falta activar el bot en la base de datos.";
  }
  // El aviso del panel habla de opciones que el bot no tiene.
  return message.replace(/ Tu saldo Holistic no fue modificado\.[\s\S]*$/, " No se movió nada.");
}

async function moveBetweenWallets(input: {
  fromOrganizationId: string;
  toOrganizationId: string;
  amountCents: number;
  key: string;
  actionId: string;
  actorId: string;
}) {
  const { error } = await createAdminClient().rpc("ledger_transfer_between_wallets", {
    p_from_organization_id: input.fromOrganizationId,
    p_to_organization_id: input.toOrganizationId,
    p_amount_cents: input.amountCents,
    p_idempotency_key: input.key,
    // Los movimientos los puede leer el cliente: solo va el número de la acción.
    p_metadata: { source: "support_bot", ops_bot_action_id: input.actionId },
    p_created_by: input.actorId,
  });
  if (error) throw new Error(error.message);
}

function requireOrganization(cliente: BotCliente): string {
  if (!cliente.organizationId) {
    throw new BotError(`${cliente.name} todavía no tiene cartera en el panel.`, 409);
  }
  return cliente.organizationId;
}

export async function executeBotAction(action: {
  id: string;
  payload: BotPayload;
  requestedBy: { id: string; email: string };
  approver: BotActor;
}): Promise<{ result: BotResult; amountCents: number | null; internal?: Record<string, unknown> }> {
  const { input, voucher, link } = action.payload;
  if (input.kind === "renombrar" && !input.clienteId) {
    const owner = await findAccountOwner(input.fromAdvertiserId!);
    if (owner) throw new BotError(`Esa cuenta ahora es de ${owner.name}. Empieza de nuevo.`, 409);
    const notes = await renameLooseAccount(input.fromAdvertiserId!, input.newName!);
    return {
      amountCents: null,
      result: { message: `TikTok recibió el nombre nuevo: «${input.newName}».`, steps: [], notes },
    };
  }
  // Todo se vuelve a leer: entre preparar y confirmar pudo cambiar el dueño o el saldo.
  const cliente = await loadBotCliente(input.clienteId);
  const target = input.targetClienteId ? await loadBotCliente(input.targetClienteId) : null;
  const key = `support-bot:${action.id}`;
  const steps: string[] = [];
  const notes: string[] = [];

  if (input.kind === "renombrar") {
    const account = requireAccount(cliente, input.fromAdvertiserId!);
    const renameNotes = await renameAccount({ cliente, advertiserId: account.advertiserId, newName: input.newName! });
    return {
      amountCents: null,
      result: { message: `La cuenta ahora se llama «${input.newName}» en el panel.`, steps, notes: renameNotes },
      internal: { previous_name: account.name },
    };
  }

  if (input.kind === "vincular") {
    if (!link) throw new BotError("Faltan los datos de la cuenta. Empieza de nuevo.");
    if (link.free) {
      const given = await giveFreeAccount({
        cliente,
        advertiserId: input.toAdvertiserId!,
        bmBucket: link.bmBucket,
        accessUserIds: link.free.accessUserIds,
        actorId: action.requestedBy.id,
      });
      if (!given.linked) {
        throw new BotPartialError(`«${link.name}» no quedó a nombre de ${cliente.name} en Hecom. Revísala en «Cuentas libres» antes de repetir.`, given.notes);
      }
      return {
        amountCents: null,
        result: { message: `Listo: «${given.name}» ahora es de ${cliente.name}.`, steps, notes: given.notes },
      };
    }
    const linkNotes = await linkAccount({
      cliente,
      advertiserId: input.toAdvertiserId!,
      bmBucket: link.bmBucket,
      name: link.name,
      actorId: action.requestedBy.id,
    });
    return {
      amountCents: null,
      result: { message: `Listo: «${link.name}» ahora es de ${cliente.name}.`, steps, notes: linkNotes },
    };
  }

  if (input.kind === "desvincular") {
    const account = requireAccount(cliente, input.fromAdvertiserId!);
    await assertAccountCanBeUnlinked(cliente, account);
    const { notes: unlinkNotes, backup } = await unlinkAccount({
      cliente,
      advertiserId: account.advertiserId,
      name: account.name,
      actorId: action.requestedBy.id,
      fallbackOrganizationId: action.approver.organizationId,
    });
    return {
      amountCents: null,
      result: { message: `Listo: «${account.name}» ya no es de ${cliente.name}.`, steps, notes: unlinkNotes },
      internal: { hecom_backup: backup },
    };
  }

  // Acciones de dinero: origen → cartera → (otro cliente) → destino.
  const receiver = target ?? cliente;
  const sourceOrg = requireOrganization(cliente);
  const receiverOrg = requireOrganization(receiver);
  const destination = input.toAdvertiserId ? requireAccount(receiver, input.toAdvertiserId) : null;
  if (input.kind !== "recuperar") assertCanReceive(receiver, destination);
  if (target) assertCanSend(cliente);
  let amountCents = input.amountCents;

  if (input.kind === "recargar") {
    if (!voucher) throw new BotError("Falta el comprobante. Empieza de nuevo.");
    let credit;
    try {
      credit = await creditVoucher({
        actionId: action.id,
        organizationId: sourceOrg,
        cliente,
        voucher,
        requestedBy: action.requestedBy,
        approver: action.approver,
      });
    } catch (error) {
      throw new Error(friendly(error));
    }
    amountCents = credit.creditUsdCents;
    steps.push(`Entraron ${usd(amountCents)} a la cartera de ${cliente.name}.`);
  }

  if (input.fromAdvertiserId) {
    const source = requireAccount(cliente, input.fromAdvertiserId);
    if (!source.adAccountId) throw new BotError("Esa cuenta no tiene saldo registrado en el panel.", 409);
    let reclaimed: { amountCents: number };
    let advanced = false;
    try {
      reclaimed = await reclaimFromAdAccountWithTikTok({
        organizationId: sourceOrg,
        adAccountId: source.adAccountId,
        amountCents: input.amountCents ?? undefined,
        requestedBy: action.requestedBy.id,
        idempotencyKey: `${key}:reclaim`,
        // Si TikTok suelta menos de lo que el destino acepta, no se saca nada.
        minAmountCents: destination ? minTopUpCents(destination.bmBucket) : undefined,
      });
    } catch (error) {
      // Cuenta suspendida: mismo adelanto desde la BM, con los topes de gerencia, que usa
      // el botón «Recuperar a cartera». Solo para recuperar: nunca para mover a otro lado.
      const advance =
        input.kind === "recuperar"
          ? await reclaimSuspendedOnRequest({
              adAccountId: source.adAccountId,
              amountCents: input.amountCents ?? undefined,
              requestedBy: action.requestedBy.id,
              error: error instanceof Error ? error.message : String(error),
            })
          : null;
      if (!advance) throw new Error(friendly(error));
      reclaimed = advance;
      advanced = true;
      notes.push("TikTok retiene el saldo de esta cuenta: se adelantó desde el BM. Si la reactivan, vuelve al BM.");
    }
    if (input.amountCents && reclaimed.amountCents < input.amountCents) {
      notes.push(
        advanced
          ? `El adelanto tiene un tope: se recuperaron ${usd(reclaimed.amountCents)} de ${usd(input.amountCents)}.`
          : `TikTok solo dejó sacar ${usd(reclaimed.amountCents)}; se movió eso.`,
      );
    }
    amountCents = reclaimed.amountCents;
    steps.push(`Salieron ${usd(amountCents)} de «${source.name}» a la cartera de ${cliente.name}.`);
  }

  if (!amountCents) throw new BotError("No hay monto para mover.");
  const cents = amountCents;

  if (target) {
    try {
      await moveBetweenWallets({
        fromOrganizationId: sourceOrg,
        toOrganizationId: receiverOrg,
        amountCents: cents,
        key: `${key}:clients`,
        actionId: action.id,
        actorId: action.requestedBy.id,
      });
    } catch (error) {
      if (steps.length === 0) throw new Error(friendly(error));
      throw new BotPartialError(
        `${friendly(error)} Los ${usd(cents)} quedaron en la cartera de ${cliente.name}.`,
        steps,
      );
    }
    steps.push(`Pasaron ${usd(cents)} de ${cliente.name} a la cartera de ${target.name}.`);
  }

  if (destination) {
    try {
      const adAccountId =
        destination.adAccountId ??
        (await ensureAdAccountRow({
          organizationId: receiverOrg,
          cliente: receiver,
          advertiserId: destination.advertiserId,
          name: destination.name,
          actorId: action.requestedBy.id,
        }));
      const allocated = await allocateWithOptionalTikTokFunding({
        organizationId: receiverOrg,
        adAccountId,
        amountCents: cents,
        requestedBy: action.requestedBy.id,
        idempotencyKey: `${key}:allocate`,
        description: "Asignación hecha por soporte",
        // Solo dinero que ya está en la cartera: el bot nunca fondea desde el BM.
        agencyBmFunding: false,
      });
      steps.push(`Se asignaron ${usd(cents)} a «${destination.name}».`);
      if (allocated.pendingVerification) {
        notes.push("TikTok recibió el saldo pero aún no lo muestra. No lo repitas: revísalo en unos minutos.");
      }
    } catch (error) {
      if (steps.length === 0) throw new Error(friendly(error));
      throw new BotPartialError(
        `${friendly(error)} Los ${usd(cents)} quedaron en la cartera de ${receiver.name}: desde ahí usa «Asignar saldo».`,
        steps,
      );
    }
  }

  const where = destination ? `«${destination.name}»` : `la cartera de ${receiver.name}`;
  return {
    amountCents: cents,
    result: { message: `Listo: ${usd(cents)} en ${where}.`, steps, notes },
  };
}

export { friendly as friendlyBotError };
