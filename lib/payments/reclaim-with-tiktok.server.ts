import { assertAgencyCreditAllowed } from "./credit-suspension";
import { randomUUID } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  isSharedCreditBmBucket,
  resolveBmBucketFromBcId,
} from "@/lib/hecom/bm-bucket.shared";
import {
  decreaseSharedBmAdvertiserBudget,
  getAdvertiserBudgetSnapshot,
  isTikTokBcFundingEnabled,
  transferBcFundsToAdvertiser,
} from "@/lib/integrations/tiktok/bc-finance.server";
import { SUSPENDED_REFUND_MESSAGE } from "@/lib/integrations/tiktok/suspended-refund";
import {
  creditLeftBehindCents,
  recordCreditLeftBehind,
} from "@/lib/payments/credit-left-behind.server";
import { TikTokTransferOutCappedError } from "@/lib/integrations/tiktok/transfer-out-cap";
import { resolveFundingBcForAdvertiser } from "@/lib/payments/resolve-funding-bc.server";
import {
  confirmDepositInLedger,
  getAdAccountLedgerBalance,
  refundAdAccountToWallet,
} from "@/lib/ledger/ledger.server";
import {
  createPaymentIntentRecord,
  updatePaymentIntentRecord,
} from "@/lib/payments/payment-intents.server";
import {
  assertTikTokCashMatchesCents,
  usdCentsToTikTokCashAmount,
} from "@/lib/payments/tiktok-transfer-amount";
import {
  creditUsdFromFinanceSnapshot,
  spendableUsdFromFinanceSnapshot,
  usdToCents,
} from "@/lib/integrations/tiktok/spendable-budget.shared";
import { TikTokMinTopUpError } from "@/lib/payments/tiktok-min-topup";
import { isRecord } from "@/lib/records";

export interface ReclaimFromAdAccountInput {
  organizationId: string;
  adAccountId: string;
  /** Si omites, recupera todo el saldo Holistic disponible (capado por cash TikTok en BM200). */
  amountCents?: number;
  requestedBy: string;
  idempotencyKey?: string;
  /**
   * Solo super admin (lo valida la ruta): si TikTok falla (cuenta trabada),
   * igual devolver ledger a cartera. Riesgo: el cash/cupo sigue en el
   * advertiser en TikTok y la misma plata queda gastable dos veces.
   * Nunca en transferencias (ver transfer-between-ad-accounts).
   */
  forceLedgerOnly?: boolean;
  /**
   * Transferencia entre cuentas, solo super admin (lo valida la ruta):
   * permite jalar cupo TikTok aunque el ledger Holistic esté en $0 (plata que
   * ya estaba en Manager). El excedente se asienta como depósito pagado del
   * cliente ("tiktok_balance_import"), por eso no puede quedar en manos de
   * cualquier staff. No usar en “Recuperar a cartera”: eso sí exige ledger.
   */
  allowTikTokOverLedger?: boolean;
  /**
   * Transferencia entre cuentas: si TikTok solo deja sacar menos que esto, no
   * se saca nada (el destino lo rechazaría y quedaría varado en la cartera).
   */
  minAmountCents?: number;
}

export interface ReclaimFromAdAccountResult {
  journalId: string;
  amountCents: number;
  path: "cash_deduct" | "budget_decrease" | "ledger_only";
  tiktokAttempted: boolean;
  tiktokRequestId: string | null;
  holisticAvailableBeforeCents: number;
  tiktokCashUsd: number | null;
}

async function resolveWalletId(organizationId: string): Promise<string> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("wallets")
    .select("id")
    .eq("organization_id", organizationId)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle<{ id: string }>();
  if (error) throw new Error(error.message);
  if (!data?.id) throw new Error("No hay cartera Holistic para esta organización.");
  return data.id;
}

/** Acredita en cartera plata que ya estaba en TikTok y no figuraba en Holistic. */
async function creditWalletForExistingTikTokBalance(input: {
  organizationId: string;
  amountCents: number;
  requestedBy: string;
  idempotencyKey: string;
  adAccountId: string;
}): Promise<string> {
  const walletId = await resolveWalletId(input.organizationId);
  const importKey = `tiktok-balance-import:${input.idempotencyKey}`;

  const intent = await createPaymentIntentRecord({
    organizationId: input.organizationId,
    walletId,
    amountCents: input.amountCents,
    currency: "USD",
    provider: "manual",
    createdBy: input.requestedBy,
    idempotencyKey: importKey,
    metadata: {
      source: "tiktok_balance_import",
      purpose: "transfer_existing_tiktok_balance",
      ad_account_id: input.adAccountId,
    },
  });

  const providerReference = `tiktok-balance-import:${intent.id}`;
  const journalId = await confirmDepositInLedger({
    paymentIntentId: intent.id,
    providerReference,
    idempotencyKey: `ledger:deposit:${importKey}`,
    metadata: {
      source: "tiktok_balance_import",
      funded_by: input.requestedBy,
      ad_account_id: input.adAccountId,
    },
  });

  await updatePaymentIntentRecord(intent.id, {
    status: "succeeded",
    providerReference,
    succeededAt: new Date().toISOString(),
    metadata: {
      source: "tiktok_balance_import",
      ledger_journal_id: journalId,
      funded_by: input.requestedBy,
      ad_account_id: input.adAccountId,
    },
  });

  return journalId;
}

/**
 * Recupera saldo de una cuenta ads → cartera Holistic.
 * Caso típico: cuenta BM200 baneada con cash sin gastar.
 *
 * BM 200/300: REFUND cash advertiser → BC, luego ledger refund. Si no alcanza el cash,
 * el resto es crédito de TikTok, que no se puede sacar: se queda en la cuenta y la BM le
 * repone cash al cliente (decidido por gerencia 2026-12-31).
 * BM 10/30: baja presupuesto (best-effort) + ledger refund.
 */
export async function reclaimFromAdAccountWithTikTok(
  input: ReclaimFromAdAccountInput,
): Promise<ReclaimFromAdAccountResult> {
  const admin = createAdminClient();
  const { data: account, error } = await admin
    .from("ad_accounts")
    .select(
      "id, organization_id, platform, external_account_id, external_business_id, status, name, metadata",
    )
    .eq("id", input.adAccountId)
    .maybeSingle<{
      id: string;
      organization_id: string;
      platform: string | null;
      external_account_id: string | null;
      external_business_id: string | null;
      status: string;
      name: string;
      metadata: unknown;
    }>();

  if (error) throw new Error(error.message);
  if (!account || account.organization_id !== input.organizationId) {
    throw new Error("Cuenta publicitaria no encontrada en la organización.");
  }

  assertAgencyCreditAllowed({ ...input, advertiserId: account.external_account_id, clientId: isRecord(account.metadata) ? String(account.metadata.hecom_cliente_id ?? "") : null });
  const ledger = await getAdAccountLedgerBalance(account.id);
  const holisticAvailable = ledger?.availableBalanceCents ?? 0;
  const allowTikTokOverLedger = Boolean(input.allowTikTokOverLedger);
  const minAmountCents = input.minAmountCents ?? 0;

  if (holisticAvailable <= 0 && !allowTikTokOverLedger) {
    throw new Error(
      "Esta cuenta no tiene saldo Holistic recuperable (ya está en $0 o se gastó).",
    );
  }

  const requested =
    input.amountCents != null && Number.isFinite(input.amountCents)
      ? Math.floor(input.amountCents)
      : holisticAvailable;
  if (requested <= 0) {
    throw new Error("Monto a recuperar inválido.");
  }
  if (!allowTikTokOverLedger && requested > holisticAvailable) {
    throw new Error(
      `Solo hay ${(holisticAvailable / 100).toFixed(2)} USD recuperables en Holistic para esta cuenta.`,
    );
  }

  const advertiserId = account.external_account_id?.trim() || "";
  const rawBusinessId = account.external_business_id?.trim() || "";
  const hecomClienteId = isRecord(account.metadata)
    ? String(
        (account.metadata as { hecom_cliente_id?: unknown }).hecom_cliente_id ??
          "",
      ).trim() || null
    : null;
  const fundingBc = await resolveFundingBcForAdvertiser({
    rawBusinessId,
    advertiserId,
    hecomClienteId,
    organizationId: input.organizationId,
  });
  const bcId = fundingBc.bcId.trim();
  const bmBucket =
    fundingBc.bmBucket ?? (bcId ? resolveBmBucketFromBcId(bcId) : null);

  if (bcId && advertiserId && (!rawBusinessId || rawBusinessId !== bcId)) {
    await createAdminClient()
      .from("ad_accounts")
      .update({
        external_business_id: bcId,
        updated_at: new Date().toISOString(),
      })
      .eq("id", account.id)
      .then(({ error }) => {
        if (error) {
          console.warn("[payments/reclaim] backfill_bc_failed", {
            adAccountId: account.id,
            bcId,
            error: error.message,
          });
        }
      });
  }
  const isTikTok = (account.platform ?? "tiktok").toLowerCase() === "tiktok";
  const fundingOn = isTikTokBcFundingEnabled();
  const canTalkTikTok = fundingOn && isTikTok && Boolean(advertiserId) && Boolean(bcId);
  const shared = isSharedCreditBmBucket(bmBucket) || bmBucket === "10" || bmBucket === "30";

  // Sin fondeo TikTok activo, se bajaría solo el panel y la plata seguiría en
  // TikTok (descuadre). Solo staff con forceLedgerOnly puede hacerlo a propósito.
  if (!fundingOn && isTikTok && !input.forceLedgerOnly) {
    throw new Error(
      "El fondeo de TikTok está desactivado (TIKTOK_BC_FUNDING_ENABLED). No se movió saldo.",
    );
  }

  const idempotencyKey =
    input.idempotencyKey ??
    `reclaim:${input.organizationId}:${account.id}:${requested}:${randomUUID()}`;

  let reclaimCents = requested;
  let tiktokCashUsd: number | null = null;
  let creditCoveredCents = 0;
  let tiktokRequestId: string | null = null;
  let path: ReclaimFromAdAccountResult["path"] = "ledger_only";
  let tiktokAttempted = false;

  console.info("[payments/reclaim] start", {
    adAccountId: account.id,
    advertiserId: advertiserId || null,
    bcId: bcId || null,
    bmBucket,
    bcSource: fundingBc.source,
    shared,
    status: account.status,
    holisticAvailable,
    requested,
    allowTikTokOverLedger,
    forceLedgerOnly: Boolean(input.forceLedgerOnly),
  });

  if (canTalkTikTok && !input.forceLedgerOnly) {
    tiktokAttempted = true;
    try {
      const snapshot = await getAdvertiserBudgetSnapshot({
        bcId,
        advertiserId,
        organizationId: input.organizationId,
      });
      if (!snapshot && allowTikTokOverLedger) {
        throw new Error(
          "No se pudo consultar el saldo de TikTok de esa cuenta. Inténtalo de nuevo en unos segundos.",
        );
      }

      const spendableUsd = snapshot
        ? spendableUsdFromFinanceSnapshot({
            paymentPortfolioType: snapshot.paymentPortfolioType,
            cashBalance: snapshot.cashBalance,
            validCashBalance: snapshot.validCashBalance,
            budget: snapshot.budget,
            budgetCost: snapshot.budgetCost,
            accountBalance: snapshot.accountBalance,
            budgetMode: snapshot.budgetMode,
            forTransfer: allowTikTokOverLedger,
          })
        : null;
      const cashCents = usdToCents(spendableUsd);
      // El crédito solo respalda lo que el cliente pagó (ledger), nunca un excedente.
      // Tampoco el que ya se le devolvió antes: sigue en la cuenta, pero ya no es suyo.
      const liveCreditCents =
        snapshot && !shared ? usdToCents(creditUsdFromFinanceSnapshot(snapshot)) : 0;
      const creditCents =
        liveCreditCents > 0
          ? Math.max(
              0,
              Math.min(
                liveCreditCents - (await creditLeftBehindCents(account.id)),
                holisticAvailable - cashCents,
              ),
            )
          : 0;
      const spendableCents = cashCents + creditCents;
      tiktokCashUsd = spendableUsd;

      if (allowTikTokOverLedger) {
        if (spendableCents <= 0) {
          throw new Error(
            "En TikTok esa cuenta no tiene saldo gastable para transferir (cash o cupo de presupuesto).",
          );
        }
        reclaimCents = Math.min(requested, spendableCents);
      } else if (snapshot && spendableCents <= 0) {
        throw new Error(
          "En TikTok esa cuenta ya no tiene saldo disponible porque se gastó o se retiró. No hay saldo que recuperar del BM.",
        );
      } else if (spendableCents > 0) {
        reclaimCents = Math.min(reclaimCents, spendableCents);
      }

      if (reclaimCents <= 0) {
        throw new Error("No quedó monto recuperable después de consultar TikTok.");
      }

      if (reclaimCents < minAmountCents) {
        throw new TikTokMinTopUpError(reclaimCents);
      }

      const cashAmount = usdCentsToTikTokCashAmount(reclaimCents);
      assertTikTokCashMatchesCents(cashAmount, reclaimCents);

      if (shared) {
        const decreased = await decreaseSharedBmAdvertiserBudget({
          organizationId: input.organizationId,
          bcId,
          advertiserId,
          decreaseAmountUsd: cashAmount,
        });
        tiktokRequestId = decreased.tiktokRequestId;
        path = "budget_decrease";
      } else {
        const refund = (cents: number, requestId: string) =>
          transferBcFundsToAdvertiser({
            organizationId: input.organizationId,
            bcId,
            advertiserId,
            cashAmount: usdCentsToTikTokCashAmount(cents),
            requestId,
            transferType: "REFUND",
          });
        // Primero el cash de la cuenta; el crédito solo cubre lo que falte.
        const creditPart = snapshot ? Math.max(0, reclaimCents - cashCents) : 0;
        let cashPart = reclaimCents - creditPart;
        // Suspendida: el crédito se adelanta aparte, solo al pedirlo y con topes.
        if (creditPart > 0 && account.status === "disabled") {
          throw new Error(SUSPENDED_REFUND_MESSAGE);
        }
        if (cashPart > 0) {
          let transfer: Awaited<ReturnType<typeof refund>>;
          try {
            transfer = await refund(cashPart, `bc:reclaim:${idempotencyKey}`);
          } catch (refundErr) {
            // Cuenta publicando: TikTok retiene una parte para los anuncios en curso
            // y dice cuánto sí deja sacar. Se saca ese máximo (una sola vez).
            const capCents =
              refundErr instanceof TikTokTransferOutCappedError
                ? refundErr.maxTransferableCents
                : 0;
            if (capCents <= 0 || capCents >= cashPart) throw refundErr;
            if (capCents + creditPart < minAmountCents) {
              throw new TikTokMinTopUpError(capCents + creditPart);
            }
            console.warn("[payments/reclaim] tiktok_capped_retry", {
              adAccountId: account.id,
              requestedCents: cashPart,
              capCents,
            });
            cashPart = capCents;
            transfer = await refund(cashPart, `bc:reclaim:${idempotencyKey}:cap${capCents}`);
          }
          tiktokRequestId = transfer.tiktokRequestId;
        }
        if (creditPart > 0) {
          try {
            await recordCreditLeftBehind({
              organizationId: input.organizationId,
              adAccountId: account.id,
              cents: creditPart,
              requestedBy: input.requestedBy,
              idempotencyKey,
            });
            creditCoveredCents = creditPart;
          } catch (recordErr) {
            // El cash ya salió de TikTok: se acredita solo esa parte.
            if (cashPart <= 0) throw recordErr;
            console.error("[payments/reclaim] credit_not_recorded", account.id, recordErr);
          }
        }
        reclaimCents = cashPart + creditCoveredCents;
        path = "cash_deduct";
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "TikTok reclaim falló";
      console.error("[payments/reclaim] tiktok_failed", {
        adAccountId: account.id,
        message,
      });
      if (err instanceof TikTokMinTopUpError) throw err;
      if (!input.forceLedgerOnly) {
        throw new Error(
          `${message} Tu saldo Holistic no fue modificado. Si el saldo de TikTok está retenido, solicita a soporte una recuperación manual o force ledger (staff).`,
        );
      }
      path = "ledger_only";
      tiktokAttempted = true;
    }
  } else if (
    allowTikTokOverLedger &&
    !input.forceLedgerOnly &&
    !canTalkTikTok
  ) {
    throw new Error(
      "Falta advertiser_id o bc_id para transferir el saldo de TikTok. Completa el ID o solicita ayuda a soporte.",
    );
  } else if (!canTalkTikTok && !input.forceLedgerOnly && fundingOn && isTikTok) {
    throw new Error(
      "Falta advertiser_id o bc_id para recuperar el saldo en TikTok. Completa el ID o solicita ayuda a soporte.",
    );
  } else if (input.forceLedgerOnly) {
    path = "ledger_only";
  }

  if (reclaimCents <= 0) {
    throw new Error("No quedó monto recuperable después de consultar TikTok.");
  }

  const ledgerRefundCents = Math.min(holisticAvailable, reclaimCents);
  const importCents = reclaimCents - ledgerRefundCents;
  let journalId: string | null = null;

  if (ledgerRefundCents > 0) {
    journalId = await refundAdAccountToWallet({
      organizationId: input.organizationId,
      adAccountId: account.id,
      amountCents: ledgerRefundCents,
      idempotencyKey: `ledger:reclaim:${idempotencyKey}`,
      description: `Recuperación a cartera · ${account.name}`,
      metadata: {
        source: "reclaim_dashboard",
        requested_by: input.requestedBy,
        reclaim_path: path,
        force_ledger_only: Boolean(input.forceLedgerOnly),
        tiktok_attempted: tiktokAttempted,
        tiktok_bc_id: bcId || null,
        tiktok_advertiser_id: advertiserId || null,
        tiktok_api_request_id: tiktokRequestId,
        tiktok_cash_usd_before: tiktokCashUsd,
        tiktok_credit_covered_cents: creditCoveredCents,
        account_status: account.status,
        bm_bucket: bmBucket,
        imported_tiktok_cents: importCents,
      },
    });
  }

  if (importCents > 0) {
    if (!allowTikTokOverLedger) {
      throw new Error(
        "El monto supera el saldo Holistic de la cuenta. Transfiere solo el saldo asignado o usa Transferir (saldo TikTok).",
      );
    }
    journalId = await creditWalletForExistingTikTokBalance({
      organizationId: input.organizationId,
      amountCents: importCents,
      requestedBy: input.requestedBy,
      idempotencyKey,
      adAccountId: account.id,
    });
  }

  if (!journalId) {
    throw new Error("No se pudo asentar la recuperación en Holistic.");
  }

  console.info("[payments/reclaim] ok", {
    adAccountId: account.id,
    reclaimCents,
    ledgerRefundCents,
    importCents,
    creditCoveredCents,
    path,
    journalId,
    tiktokRequestId,
  });

  return {
    journalId,
    amountCents: reclaimCents,
    path,
    tiktokAttempted,
    tiktokRequestId,
    holisticAvailableBeforeCents: holisticAvailable,
    tiktokCashUsd,
  };
}
