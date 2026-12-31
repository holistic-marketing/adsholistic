import { createAdminClient } from "@/lib/supabase/admin";
import { isRecord } from "@/lib/records";

/**
 * TikTok no deja sacar el crédito (grant) de una cuenta. Al devolver o transferir ese saldo,
 * la BM pone cash y el crédito se queda en la cuenta de origen. Aquí se anota cuánto quedó,
 * para no devolver dos veces el mismo crédito.
 */
const ACTION = "ad_account.credit_left_behind";
const WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

async function sumLeftBehind(column: "entity_id" | "organization_id", id: string): Promise<number> {
  const { data, error } = await createAdminClient()
    .from("audit_logs")
    .select("metadata")
    .eq("action", ACTION)
    .eq(column, id)
    .gte("created_at", new Date(Date.now() - WINDOW_MS).toISOString())
    .limit(1000);
  if (error) throw new Error(error.message);
  return (data ?? []).reduce((sum, row) => {
    const cents = isRecord(row.metadata) ? Number(row.metadata.cents) : 0;
    return sum + (Number.isFinite(cents) ? cents : 0);
  }, 0);
}

/** Crédito de esta cuenta que ya se le devolvió al cliente en cash. */
export function creditLeftBehindCents(adAccountId: string): Promise<number> {
  return sumLeftBehind("entity_id", adAccountId);
}

/**
 * Cliente que ya cambió crédito por cash: sus recargas van con cash. Si no, podría recargar
 * con crédito, devolverlo como cash y repetir sin límite. Ante la duda, cash.
 */
export async function mustRechargeWithCash(organizationId: string): Promise<boolean> {
  try {
    return (await sumLeftBehind("organization_id", organizationId)) > 0;
  } catch (err) {
    console.warn("[payments/credit] left_behind_read_failed", organizationId, err);
    return true;
  }
}

/** Se anota ANTES de acreditar la cartera: si falla, no se devuelve el crédito. */
export async function recordCreditLeftBehind(input: {
  organizationId: string;
  adAccountId: string;
  cents: number;
  requestedBy: string;
  idempotencyKey: string;
}): Promise<void> {
  const { error } = await createAdminClient().from("audit_logs").insert({
    organization_id: input.organizationId,
    actor_user_id: null,
    action: ACTION,
    entity_type: "ad_account",
    entity_id: input.adAccountId,
    metadata: {
      cents: input.cents,
      requested_by: input.requestedBy,
      idempotency_key: input.idempotencyKey,
    },
  });
  if (error) throw new Error(`No se pudo registrar la devolución: ${error.message}`);
}
