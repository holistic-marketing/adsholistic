import "server-only";
import { createHecomAdminClient } from "@/lib/hecom/supabase.server";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Gerencia da o quita saldo en la cartera USD de un cliente sin tocar la base a mano.
 *  - dar:   débito wallet_available / crédito external_funding   (journal manual_wallet_credit)
 *  - quitar: débito external_funding / crédito wallet_available  (journal wallet_withdrawal_staff)
 * No genera cobro en Hecom. Cada ajuste lleva motivo, queda en el libro contable y en audit_logs.
 */

const UUID = /^[0-9a-f-]{36}$/i;
const MAX_ADJUST_USD = 2000;

export type WalletAdjustDirection = "give" | "take";
type Actor = { userId: string; email: string };

export type ClienteWalletState = {
  clienteName: string;
  organizationId: string;
  walletId: string;
  availableCents: number;
  reservedCents: number;
};

export type WalletAdjustPreview = ClienteWalletState & {
  direction: WalletAdjustDirection;
  amountCents: number;
  afterAvailableCents: number;
};

function cleanId(raw: unknown, label: string): string {
  const value = String(raw ?? "").trim();
  if (!UUID.test(value)) throw new Error(`${label} inválido.`);
  return value;
}

export function parseAdjustDirection(raw: unknown): WalletAdjustDirection {
  if (raw === "give" || raw === "take") return raw;
  throw new Error("Elige «Dar saldo» o «Quitar saldo».");
}

/** "45", "45.5", "45,50" → centavos. Máximo 2 decimales, entre 0.01 y el tope. */
export function parseAdjustAmountCents(raw: unknown): number {
  const text = String(raw ?? "").trim().replace(",", ".");
  if (!/^\d{1,5}(\.\d{1,2})?$/.test(text)) throw new Error("Monto inválido. Usa números, ej. 45 o 45.50.");
  const cents = Math.round(Number(text) * 100);
  if (!Number.isFinite(cents) || cents <= 0) throw new Error("El monto debe ser mayor a 0.");
  if (cents > MAX_ADJUST_USD * 100) {
    throw new Error(`El tope por ajuste es US$${MAX_ADJUST_USD}. Para más, hazlo en varios pasos con motivo.`);
  }
  return cents;
}

export function parseAdjustReason(raw: unknown): string {
  const reason = String(raw ?? "").replace(/\s+/g, " ").trim();
  if (reason.length < 5 || reason.length > 200) throw new Error("Escribe el motivo (5 a 200 caracteres).");
  return reason;
}

async function audit(actor: Actor, action: string, entityId: string, metadata: Record<string, unknown>) {
  await createAdminClient()
    .from("audit_logs")
    .insert({
      actor_user_id: actor.userId,
      action,
      entity_type: "hecom_cliente",
      entity_id: entityId,
      metadata: { by: actor.email, ...metadata },
    })
    .then(
      () => undefined,
      () => undefined,
    );
}

/** Cartera USD del cliente + saldo en vivo del libro contable. */
export async function getClienteWalletState(clienteIdRaw: string): Promise<ClienteWalletState> {
  const clienteId = cleanId(clienteIdRaw, "Cliente");

  const cliente = await createHecomAdminClient()
    .from("clientes")
    .select("name")
    .eq("id", clienteId)
    .maybeSingle<{ name: string | null }>();
  if (cliente.error) throw new Error("No se pudo leer el cliente en Hecom.");
  if (!cliente.data) throw new Error("El cliente no existe.");

  const platform = createAdminClient();
  const orgs = await platform
    .from("ad_accounts")
    .select("organization_id")
    .eq("metadata->>hecom_cliente_id", clienteId)
    .not("organization_id", "is", null);
  if (orgs.error) throw new Error("No se pudo leer la plataforma.");
  const orgIds = [...new Set((orgs.data ?? []).map((r) => String(r.organization_id)))];
  if (orgIds.length === 0) {
    throw new Error("Este cliente aún no tiene cartera en la plataforma (nunca ha entrado ni tiene cuentas).");
  }
  if (orgIds.length > 1) throw new Error("Este cliente tiene más de una organización. Ajusta a mano con soporte.");
  const organizationId = orgIds[0];

  const wallets = await platform
    .from("wallets")
    .select("id")
    .eq("organization_id", organizationId)
    .eq("currency", "USD");
  if (wallets.error) throw new Error("No se pudo leer la cartera.");
  if ((wallets.data ?? []).length !== 1) throw new Error("El cliente no tiene una única cartera USD.");
  const walletId = String(wallets.data![0].id);

  const bal = await platform
    .from("v_wallet_ledger_balances")
    .select("available_balance_cents, reserved_balance_cents")
    .eq("wallet_id", walletId)
    .maybeSingle<{ available_balance_cents: number | string; reserved_balance_cents: number | string }>();
  if (bal.error) throw new Error("No se pudo leer el saldo de la cartera.");

  return {
    clienteName: String(cliente.data.name ?? ""),
    organizationId,
    walletId,
    availableCents: Number(bal.data?.available_balance_cents ?? 0),
    reservedCents: Number(bal.data?.reserved_balance_cents ?? 0),
  };
}

export async function previewWalletAdjust(input: {
  clienteId: string;
  direction: WalletAdjustDirection;
  amountCents: number;
}): Promise<WalletAdjustPreview> {
  const state = await getClienteWalletState(input.clienteId);
  if (input.direction === "take" && input.amountCents > state.availableCents) {
    throw new Error(
      `Solo tiene US$${(state.availableCents / 100).toFixed(2)} disponible en la cartera: no se le puede quitar más que eso.`,
    );
  }
  const delta = input.direction === "give" ? input.amountCents : -input.amountCents;
  return { ...state, direction: input.direction, amountCents: input.amountCents, afterAvailableCents: state.availableCents + delta };
}

export async function applyWalletAdjust(input: {
  clienteId: string;
  direction: WalletAdjustDirection;
  amountCents: number;
  reason: string;
  requestId: string;
  actor: Actor;
}): Promise<{ journalId: string; beforeCents: number; afterCents: number }> {
  const requestId = String(input.requestId ?? "").trim();
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(requestId)) throw new Error("Falta el identificador del ajuste. Recarga la página.");
  const preview = await previewWalletAdjust(input);

  const platform = createAdminClient();
  const accounts = await platform
    .from("ledger_accounts")
    .select("id, account_type")
    .eq("wallet_id", preview.walletId)
    .is("ad_account_id", null)
    .in("account_type", ["wallet_available", "external_funding"]);
  if (accounts.error) throw new Error("No se pudo leer la contabilidad de la cartera.");
  const available = (accounts.data ?? []).filter((a) => a.account_type === "wallet_available");
  const funding = (accounts.data ?? []).filter((a) => a.account_type === "external_funding");
  if (available.length !== 1 || funding.length !== 1) {
    throw new Error("La contabilidad de la cartera está incompleta. No se cambió nada.");
  }
  const availableId = String(available[0].id);
  const fundingId = String(funding[0].id);

  const give = input.direction === "give";
  const amountUsd = input.amountCents / 100;
  const description = give
    ? `Abono de gerencia de US$${amountUsd.toFixed(2)} a ${preview.clienteName}: ${input.reason}`
    : `Retiro de gerencia de US$${amountUsd.toFixed(2)} a ${preview.clienteName}: ${input.reason}`;

  const { data, error } = await platform.rpc("ledger_post_two_sided", {
    p_organization_id: preview.organizationId,
    p_wallet_id: preview.walletId,
    p_journal_type: give ? "manual_wallet_credit" : "wallet_withdrawal_staff",
    p_debit_account_id: give ? availableId : fundingId,
    p_credit_account_id: give ? fundingId : availableId,
    p_amount_cents: input.amountCents,
    p_currency: "USD",
    p_idempotency_key: `staff-wallet-adjust:${input.clienteId}:${requestId}`,
    p_description: description,
    p_metadata: {
      source: "staff_wallet_adjust",
      reason: input.reason,
      direction: input.direction,
      hecom_cliente_id: input.clienteId,
      hecom_cliente_name: preview.clienteName,
      requested_by_email: input.actor.email,
      payment_received: false,
    },
    p_created_by: input.actor.userId,
  });
  if (error) throw new Error(`No se pudo registrar el ajuste: ${error.message}`);
  const journalId = String(data);

  await audit(input.actor, give ? "hecom.wallet_give" : "hecom.wallet_take", input.clienteId, {
    amountCents: input.amountCents,
    reason: input.reason,
    journalId,
    beforeCents: preview.availableCents,
    afterCents: preview.afterAvailableCents,
  });
  return { journalId, beforeCents: preview.availableCents, afterCents: preview.afterAvailableCents };
}

/** Últimos ajustes de gerencia en la cartera del cliente. */
export async function listWalletAdjustments(
  clienteIdRaw: string,
): Promise<Array<{ at: string; by: string; direction: WalletAdjustDirection; amountCents: number; reason: string }>> {
  const clienteId = cleanId(clienteIdRaw, "Cliente");
  const { data, error } = await createAdminClient()
    .from("audit_logs")
    .select("created_at, action, metadata")
    .eq("entity_id", clienteId)
    .in("action", ["hecom.wallet_give", "hecom.wallet_take"])
    .order("created_at", { ascending: false })
    .limit(15);
  if (error) return [];
  return (data ?? []).map((row) => {
    const meta = (row.metadata ?? {}) as Record<string, unknown>;
    return {
      at: String(row.created_at),
      by: String(meta.by ?? ""),
      direction: row.action === "hecom.wallet_give" ? "give" : "take",
      amountCents: Number(meta.amountCents ?? 0),
      reason: String(meta.reason ?? ""),
    };
  });
}
