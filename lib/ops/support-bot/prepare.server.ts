import "server-only";
import { probeAgencyBcForAdvertiser } from "@/lib/payments/resolve-funding-bc.server";
import { isCreditSuspended } from "@/lib/payments/credit-suspension";
import { isStaffBlockedAdvertiserId } from "@/lib/payments/staff-block.server";
import {
  bucketFromBc,
  findAccountOwner,
  isFreeAccount,
  loadBotCliente,
  readAdvertiserInfo,
  readLiveAccount,
  requireAccount,
  suggestedTikTokUsers,
  type BotAccount,
  type BotCliente,
} from "@/lib/ops/support-bot/accounts.server";
import { prepareVoucher } from "@/lib/ops/support-bot/voucher.server";
import {
  approvalReasons,
  belowTikTokMinimum,
  BOT_ACTIONS,
  BotError,
  type BotInput,
  type BotSummary,
} from "@/lib/ops/support-bot/policy";
import type { BotPayload } from "@/lib/ops/support-bot/execute.server";

/** Revisa todo antes de mover nada y arma el resumen que soporte confirma. */

const usd = (cents: number) => `USD ${(cents / 100).toFixed(2)}`;
const accountLabel = (a: BotAccount) => `${a.name}${a.bmBucket ? ` · BM ${a.bmBucket}` : ""}`;

export function assertCanReceive(cliente: BotCliente, account: BotAccount | null): void {
  if (cliente.blocked) throw new BotError(`${cliente.name} está bloqueado por gerencia: no puede recibir saldo.`, 403);
  if (!account) return;
  if (account.blocked) throw new BotError("Esa cuenta está bloqueada por gerencia: no puede recibir saldo.", 403);
  if (account.disabled) throw new BotError("La cuenta de destino está suspendida. Elige una activa.", 409);
}

/** Se frena antes de mover nada: si no, el saldo saldría del origen y quedaría a medio camino. */
function assertReachesMinimum(amountCents: number, destination: BotAccount | null): void {
  const problem = destination ? belowTikTokMinimum(amountCents, destination.bmBucket) : null;
  if (problem) throw new BotError(problem, 409);
}

/** El saldo de un cliente bloqueado es crédito por cobrar: no se le puede pasar a otro. */
export function assertCanSend(cliente: BotCliente): void {
  if (cliente.blocked) throw new BotError(`${cliente.name} está bloqueado por gerencia: su saldo no se puede pasar a otro cliente.`, 403);
}

/** Devuelve los motivos de aprobación; lanza si la cuenta todavía tiene saldo. */
export async function assertAccountCanBeUnlinked(cliente: BotCliente, account: BotAccount): Promise<string[]> {
  if (account.blocked) throw new BotError("Esa cuenta está bloqueada por gerencia.", 403);
  if (account.balanceCents > 0) {
    throw new BotError(`Todavía tiene ${usd(account.balanceCents)}. Primero usa «Recuperar saldo».`, 409);
  }
  const live = await readLiveAccount(account.advertiserId, account.bmBucket, cliente.organizationId);
  if (!live) throw new BotError("TikTok no respondió y no pude revisar el saldo. Inténtalo en unos minutos.", 503);
  if (live.spendableCents > 0) {
    throw new BotError(`En TikTok todavía tiene ${usd(live.spendableCents)}. Hay que retirarlo antes.`, 409);
  }
  const reasons: string[] = [];
  if (live.unlimited) reasons.push("La cuenta tiene presupuesto ilimitado en TikTok.");
  if (account.lifetimeSpendCents > 0 || live.spentCents > 0) {
    reasons.push("La cuenta ya tuvo gasto y eso puede afectar las cuentas del cliente en Hecom.");
  }
  return reasons;
}

type PreparedAction = {
  cliente: BotCliente;
  target: BotCliente | null;
  payload: BotPayload;
  summary: BotSummary;
  approvals: string[];
  /** Lo que se mide contra el tope y se guarda en el registro. */
  amountCents: number | null;
};

/** Cuenta sin cliente (libre o suelta): solo se le puede cambiar el nombre en TikTok. */
async function prepareLooseRename(input: BotInput): Promise<PreparedAction> {
  const advertiserId = input.fromAdvertiserId!;
  if (isStaffBlockedAdvertiserId(advertiserId)) throw new BotError("Esa cuenta está bloqueada por gerencia.", 403);
  const bc = await probeAgencyBcForAdvertiser({ advertiserId });
  if (!bc) throw new BotError(`No encontré la cuenta ${advertiserId} en nuestros BM. Revisa el ID.`, 404);
  const info = await readAdvertiserInfo(advertiserId);
  if (!info) throw new BotError("TikTok no respondió y no pude revisar la cuenta. Inténtalo en unos minutos.", 503);
  if (!info.enabled) throw new BotError("La cuenta está inactiva en TikTok y ahí no se puede cambiar el nombre.", 409);
  const bmBucket = bc.bmBucket ?? bucketFromBc(bc.bcId);
  if (bmBucket === "10") throw new BotError("TikTok no deja cambiar nombres del BM 10 desde aquí. Hay que hacerlo a mano en Ads Manager.", 409);
  if (info.name === input.newName) throw new BotError("Ya tiene ese nombre.");
  const warnings = ["Esta cuenta no tiene cliente: el nombre cambia solo en TikTok."];
  if (/libre/i.test(input.newName!)) {
    warnings.push("Seguirá saliendo en «Cuentas libres», porque el nombre nuevo lleva la palabra «libre».");
  } else if (/libre/i.test(info.name)) {
    warnings.push("Dejará de salir en «Cuentas libres», porque el nombre nuevo no lleva la palabra «libre».");
  }
  return {
    cliente: { id: "", name: "Sin cliente", organizationId: null, walletCents: 0, blocked: false, accounts: [] },
    target: null,
    payload: { input },
    summary: {
      title: BOT_ACTIONS.renombrar.title,
      rows: [
        { label: "ID", value: advertiserId },
        { label: "Nombre actual", value: `${info.name}${bmBucket ? ` · BM ${bmBucket}` : ""}` },
        { label: "Nombre nuevo", value: input.newName! },
      ],
      warnings,
      mustConfirm: null,
    },
    approvals: [],
    amountCents: null,
  };
}

export async function prepareBotAction(
  input: BotInput,
  actorId: string,
  file: File | null,
): Promise<PreparedAction> {
  if (input.kind === "renombrar" && !input.clienteId) {
    const owner = await findAccountOwner(input.fromAdvertiserId!);
    if (!owner) return prepareLooseRename(input);
    input = { ...input, clienteId: owner.clienteId };
  }
  const cliente = await loadBotCliente(input.clienteId);
  const target = input.targetClienteId ? await loadBotCliente(input.targetClienteId) : null;
  const payload: BotPayload = { input };
  const rows: BotSummary["rows"] = [{ label: target ? "Sale de" : "Cliente", value: cliente.name }];
  const warnings: string[] = [];
  const extra: string[] = [];
  let mustConfirm: string | null = null;
  let amountCents: number | null = input.amountCents;

  const finish = () => ({
    cliente,
    target,
    payload,
    summary: { title: BOT_ACTIONS[input.kind].title, rows, warnings, mustConfirm },
    approvals: approvalReasons({ amountCents, extra }),
    amountCents,
  });

  if (input.kind === "renombrar") {
    const account = requireAccount(cliente, input.fromAdvertiserId!);
    if (account.name === input.newName) throw new BotError("Ya tiene ese nombre.");
    rows.push({ label: "ID", value: account.advertiserId }, { label: "Nombre actual", value: account.name }, { label: "Nombre nuevo", value: input.newName! });
    if (account.disabled) warnings.push("La cuenta está inactiva: el nombre cambia en el panel, no en TikTok.");
    return finish();
  }

  if (input.kind === "vincular") {
    const advertiserId = input.toAdvertiserId!;
    if (cliente.blocked || isStaffBlockedAdvertiserId(advertiserId)) {
      throw new BotError("Ese cliente o esa cuenta están bloqueados por gerencia.", 403);
    }
    const owner = await findAccountOwner(advertiserId);
    if (owner?.clienteId === cliente.id) throw new BotError(`Esa cuenta ya es de ${cliente.name}.`, 409);
    if (owner) throw new BotError(`Esa cuenta es de ${owner.name}. Desvincúlala primero.`, 409);
    const bc = await probeAgencyBcForAdvertiser({ advertiserId });
    const bmBucket = bc?.bmBucket ?? bucketFromBc(bc?.bcId);
    if (!bmBucket) throw new BotError("No encontré esa cuenta en nuestros BM. Revisa el ID.", 404);
    const [info, live] = await Promise.all([
      readAdvertiserInfo(advertiserId),
      readLiveAccount(advertiserId, bmBucket),
    ]);
    const free = (!info || /libre/i.test(info.name)) && (await isFreeAccount(advertiserId, bmBucket));
    // Una libre de BM 10 o 30 trae cupo de reserva: al entregarla se deja en cero.
    const quotaIsReset = free && (bmBucket === "10" || bmBucket === "30");
    if (quotaIsReset) warnings.push("Se entrega sin cupo: después hay que asignarle saldo.");
    else if (!live) extra.push("No se pudo revisar si la cuenta tiene saldo en TikTok.");
    else if (live.spendableCents > 0 || live.unlimited) {
      extra.push(
        live.unlimited
          ? "La cuenta tiene presupuesto ilimitado en TikTok."
          : `La cuenta tiene ${usd(live.spendableCents)} en TikTok que el cliente no pagó.`,
      );
    }
    if (info && !info.enabled) warnings.push("La cuenta está inactiva o suspendida en TikTok.");
    const name = info?.name || `${cliente.name} · BM ${bmBucket}`;
    payload.link = { bmBucket, name };
    rows.push({ label: "Cuenta", value: `${name} · BM ${bmBucket}` }, { label: "ID", value: advertiserId });
    if (free) {
      const users = await suggestedTikTokUsers(cliente.id);
      payload.link.free = { accessUserIds: users.map((u) => u.userId) };
      if (users.length) rows.push({ label: "Acceso en TikTok", value: users.map((u) => u.userName).join(", ") });
      warnings.push(
        cliente.organizationId
          ? "La cuenta toma el nombre del cliente y TikTok invita al correo con el que entra al panel."
          : "La cuenta toma el nombre del cliente. Como aún no tiene usuario en el panel, no se le envía invitación de TikTok.",
      );
    } else {
      warnings.push("Esto la pone en su panel. El acceso a Ads Manager se da aparte.");
    }
    return finish();
  }

  if (input.kind === "desvincular") {
    const account = requireAccount(cliente, input.fromAdvertiserId!);
    extra.push(...(await assertAccountCanBeUnlinked(cliente, account)));
    rows.push(
      { label: "Cuenta", value: accountLabel(account) },
      { label: "ID", value: account.advertiserId },
      { label: "Motivo", value: input.reason! },
    );
    warnings.push("El cliente dejará de verla en su panel.");
    return finish();
  }

  // Acciones de dinero
  const receiver = target ?? cliente;
  for (const c of new Set([cliente, receiver])) {
    if (!c.organizationId) throw new BotError(`${c.name} todavía no tiene cartera en el panel.`, 409);
  }
  const destination = input.toAdvertiserId ? requireAccount(receiver, input.toAdvertiserId) : null;
  if (input.kind !== "recuperar") assertCanReceive(receiver, destination);
  if (target) {
    assertCanSend(cliente);
    if (isCreditSuspended(cliente.id)) {
      extra.push(`${cliente.name} tiene el crédito suspendido: su saldo puede no estar pagado.`);
    }
  }

  if (input.kind === "recargar") {
    if (!file) throw new BotError("Adjunta el comprobante del pago.");
    const voucher = await prepareVoucher({
      file,
      amountCents: input.amountCents!,
      currency: input.currency,
      clienteId: cliente.id,
      organizationId: cliente.organizationId!,
      actorId,
    });
    payload.voucher = voucher.payload;
    const { quote, analysis, operationCode } = voucher.payload;
    amountCents = quote.creditUsdCents;
    assertReachesMinimum(amountCents, destination);
    if (voucher.approval) extra.push(voucher.approval);
    if (voucher.mustConfirmArrival) {
      mustConfirm = "Revisé en el banco o Yape que este dinero llegó a una cuenta de Holistic.";
      warnings.push("El comprobante no muestra completa nuestra cuenta de destino.");
    }
    rows.push({
      label: "Pagó",
      value: input.currency === "PEN" ? `S/ ${(input.amountCents! / 100).toFixed(2)}` : usd(input.amountCents!),
    });
    if (input.currency === "PEN") rows.push({ label: "Tipo de cambio", value: `S/ ${quote.fxRateUsdPen}` });
    rows.push(
      { label: "Comisión", value: `${quote.feePercent}% (${usd(quote.feeUsdCents)})` },
      { label: "Recibe", value: usd(quote.creditUsdCents) },
      { label: "Va a", value: destination ? accountLabel(destination) : "Su cartera" },
    );
    if (operationCode) rows.push({ label: "Operación", value: operationCode });
    if (analysis.paymentDate) {
      rows.push({ label: "Fecha de pago", value: analysis.paymentDate });
      const age = Date.now() - new Date(`${analysis.paymentDate}T12:00:00-05:00`).getTime();
      if (age > 7 * 86_400_000) warnings.push("El pago tiene más de 7 días. Revisa que no se haya cargado antes.");
    }
    return finish();
  }

  let fromLabel = `Cartera (${usd(cliente.walletCents)})`;
  if (input.fromAdvertiserId) {
    const source = requireAccount(cliente, input.fromAdvertiserId);
    if (!source.adAccountId || source.balanceCents <= 0) {
      throw new BotError("Esa cuenta no tiene saldo asignado para mover.", 409);
    }
    if (amountCents != null && amountCents > source.balanceCents) {
      throw new BotError(`Esa cuenta solo tiene ${usd(source.balanceCents)} asignados.`, 409);
    }
    const live = await readLiveAccount(source.advertiserId, source.bmBucket, cliente.organizationId);
    let max = source.balanceCents;
    if (live) {
      if (live.spendableCents <= 0) throw new BotError("En TikTok esa cuenta ya no tiene saldo: se gastó o se retiró.", 409);
      max = Math.min(max, live.spendableCents);
      if (amountCents != null && amountCents > max) {
        throw new BotError(`En TikTok solo quedan ${usd(max)} disponibles en esa cuenta.`, 409);
      }
    } else {
      warnings.push("TikTok no respondió ahora. El monto final puede ser menor si ya gastó.");
    }
    // Recuperar sin monto: queda fijo lo que se vio, para medirlo contra el tope.
    if (amountCents == null) {
      amountCents = max;
      payload.input = { ...input, amountCents };
    }
    if (source.disabled && input.kind === "recuperar") {
      warnings.push("Si TikTok retiene el saldo, se adelanta desde el BM hasta el tope de gerencia (USD 200 por cuenta).");
    }
    fromLabel = `${accountLabel(source)} (${usd(source.balanceCents)})`;
  } else if (amountCents! > cliente.walletCents) {
    throw new BotError(
      `En la cartera de ${cliente.name} solo hay ${usd(cliente.walletCents)}.${
        input.kind === "asignar" ? " Si acaba de pagar por chat, usa «Recarga por chat»." : ""
      }`,
      409,
    );
  }

  assertReachesMinimum(amountCents!, destination);
  rows.push({ label: "Origen", value: fromLabel });
  if (target) rows.push({ label: "Lo recibe", value: target.name });
  rows.push(
    { label: "Va a", value: destination ? accountLabel(destination) : "Cartera" },
    { label: "Monto", value: usd(amountCents!) },
  );
  if (target) {
    rows.push({ label: "Motivo", value: input.reason! });
    warnings.push(`${cliente.name} pierde este saldo. Lo que pagó en Hecom no cambia.`);
  }
  return finish();
}
