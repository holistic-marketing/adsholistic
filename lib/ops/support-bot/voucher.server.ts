import "server-only";
import { randomUUID } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { getManualBankAccounts } from "@/lib/payments/manual-bank-accounts.server";
import { resolveUsdPenRateForQuote } from "@/lib/payments/manual-deposit.server";
import { quoteFromGrossCharge } from "@/lib/payments/manual-deposit.shared";
import {
  createPaymentIntentRecord,
  getPaymentIntentByIdInternal,
  updatePaymentIntentRecord,
} from "@/lib/payments/payment-intents.server";
import { resolveDepositFeeForSession } from "@/lib/payments/resolve-hecom-deposit-fee.server";
import { approveManualVoucherPayment } from "@/lib/payments/review-manual-payment.server";
import {
  analyzePaymentVoucher,
  hashVoucherBuffer,
  type VoucherAnalysisResult,
} from "@/lib/payments/voucher-analysis.server";
import {
  checkDuplicateOperationCode,
  checkDuplicateVoucherHash,
  normalizeOperationCode,
} from "@/lib/payments/voucher-security.server";
import { BotError, judgeVoucher } from "@/lib/ops/support-bot/policy";

/** Comprobantes que el cliente manda por chat y soporte registra con el bot. */

const BUCKET = "payment-proofs";
/** El hosting corta las subidas de más de 4.5 MB. */
const MAX_BYTES = 4 * 1024 * 1024;
/** El tipo se decide por el contenido, no por lo que dice el navegador. */
function sniffType(buffer: Buffer): { mime: string; ext: string } | null {
  if (buffer.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return { mime: "image/jpeg", ext: "jpg" };
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return { mime: "image/png", ext: "png" };
  }
  if (buffer.subarray(0, 4).toString("latin1") === "RIFF" && buffer.subarray(8, 12).toString("latin1") === "WEBP") {
    return { mime: "image/webp", ext: "webp" };
  }
  if (buffer.subarray(0, 5).toString("latin1") === "%PDF-") return { mime: "application/pdf", ext: "pdf" };
  return null;
}

export type VoucherPayload = {
  path: string;
  mime: string;
  size: number;
  hash: string;
  operationCode: string | null;
  analysis: VoucherAnalysisResult;
  quote: ReturnType<typeof quoteFromGrossCharge>;
};

async function assertNotUsed(hash: string, operationCode: string | null, intentId: string) {
  const [byHash, byCode] = await Promise.all([
    checkDuplicateVoucherHash(hash, intentId),
    operationCode
      ? checkDuplicateOperationCode(operationCode, intentId)
      : Promise.resolve({ duplicate: false, checkFailed: false }),
  ]);
  if (byHash.duplicate) throw new BotError("Bloqueado: ese comprobante ya se subió en otro pago.", 409);
  if (byCode.duplicate) throw new BotError("Bloqueado: ese número de operación ya está en otro pago.", 409);
  // Falla cerrada: sin poder revisar repetidos, no se acredita.
  if (byHash.checkFailed || byCode.checkFailed) {
    throw new BotError("No pude revisar si el comprobante ya se usó. Inténtalo de nuevo.", 503);
  }
}

export async function prepareVoucher(input: {
  file: File;
  amountCents: number;
  currency: "USD" | "PEN";
  clienteId: string;
  organizationId: string;
  actorId: string;
}): Promise<{ payload: VoucherPayload; approval: string | null; mustConfirmArrival: boolean }> {
  if (input.file.size <= 0 || input.file.size > MAX_BYTES) {
    throw new BotError("El comprobante debe pesar menos de 4 MB.");
  }
  const buffer = Buffer.from(await input.file.arrayBuffer());
  const type = sniffType(buffer);
  if (!type) throw new BotError("Sube el comprobante en JPG, PNG, WEBP o PDF.");

  const hash = hashVoucherBuffer(buffer);
  await assertNotUsed(hash, null, randomUUID());

  const [fxRateUsdPen, fee] = await Promise.all([
    resolveUsdPenRateForQuote(),
    resolveDepositFeeForSession({
      userId: input.actorId,
      creditCents: input.amountCents,
      hecomClienteId: input.clienteId,
    }),
  ]);
  const quote = quoteFromGrossCharge({
    grossChargeCents: input.amountCents,
    chargeCurrency: input.currency,
    feePercent: fee.feePercent,
    fxRateUsdPen,
  });
  if (quote.creditUsdCents < 100) throw new BotError("El monto es muy bajo para acreditar saldo.");

  const destinationAccounts = getManualBankAccounts(input.currency);
  const analysis = await analyzePaymentVoucher({
    buffer,
    mimeType: type.mime,
    expectedAmount: input.amountCents / 100,
    expectedCurrency: input.currency,
    holderNames: destinationAccounts.map((a) => a.holder),
    strictCurrency: true,
    destinationAccounts,
  });
  const verdict = judgeVoucher(analysis, { amountCents: input.amountCents, currency: input.currency });
  if (verdict.error) throw new BotError(verdict.error);

  const operationCode = normalizeOperationCode(analysis.operationCode);
  if (operationCode) await assertNotUsed(hash, operationCode, randomUUID());

  const path = `${input.organizationId}/bot/${randomUUID()}.${type.ext}`;
  const { error } = await createAdminClient()
    .storage.from(BUCKET)
    .upload(path, buffer, { contentType: type.mime, upsert: false });
  if (error) throw new BotError("No se pudo guardar el comprobante. Inténtalo de nuevo.", 502);

  return {
    payload: { path, mime: type.mime, size: buffer.length, hash, operationCode, analysis, quote },
    approval: verdict.approval,
    mustConfirmArrival: verdict.mustConfirmArrival,
  };
}

export async function voucherSignedUrl(path: string): Promise<string | null> {
  const { data } = await createAdminClient().storage.from(BUCKET).createSignedUrl(path, 60 * 60);
  return data?.signedUrl ?? null;
}

/** Dueño de la organización: a él le llega el aviso de saldo acreditado. */
async function organizationOwnerId(organizationId: string): Promise<string | null> {
  const { data } = await createAdminClient()
    .from("organization_memberships")
    .select("user_id,role")
    .eq("organization_id", organizationId)
    .eq("status", "active")
    .order("created_at", { ascending: true });
  const pick = (data ?? []).find((m) => m.role === "owner") ?? data?.[0];
  return pick?.user_id ? String(pick.user_id) : null;
}

/** Registra el pago y acredita la cartera por el mismo camino que la aprobación de gerencia. */
export async function creditVoucher(input: {
  actionId: string;
  organizationId: string;
  cliente: { id: string; name: string };
  voucher: VoucherPayload;
  requestedBy: { id: string; email: string };
  approver: { id: string; email: string; isSuperAdmin: boolean };
}): Promise<{ intentId: string; creditUsdCents: number }> {
  const { voucher } = input;
  const { quote } = voucher;
  const admin = createAdminClient();
  const { data: wallet, error: walletError } = await admin
    .from("wallets")
    .select("id")
    .eq("organization_id", input.organizationId)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle<{ id: string }>();
  if (walletError || !wallet) throw new BotError("El cliente no tiene cartera en el panel.", 409);

  await assertNotUsed(voucher.hash, voucher.operationCode, randomUUID());

  const submittedAt = new Date().toISOString();
  const metadata: Record<string, unknown> = {
    source: "support_bot",
    ops_bot_action_id: input.actionId,
    registered_by_staff: input.requestedBy.email,
    hecom_cliente_id: input.cliente.id,
    hecom_cliente_name: input.cliente.name,
    charge_currency: quote.chargeCurrency,
    fee_percent: quote.feePercent,
    fx_rate_usd_pen: quote.fxRateUsdPen,
    credit_amount_cents: quote.creditUsdCents,
    fee_amount_cents: quote.feeUsdCents,
    gross_usd_cents: quote.grossUsdCents,
    gross_amount_cents: quote.grossChargeCents,
    wallet_credit_currency: "USD",
    ...(quote.chargeCurrency === "PEN"
      ? {
          gross_pen_cents: quote.grossPenCents,
          credit_pen_cents: quote.creditPenCents,
          fee_pen_cents: quote.feePenCents,
        }
      : {}),
    voucher_content_hash: voucher.hash,
    ...(voucher.operationCode ? { voucher_operation_code: voucher.operationCode } : {}),
    voucher_analysis: voucher.analysis,
    voucher_analyzed_at: submittedAt,
    manual_review_status: "pending_review",
    manual_proof: {
      bucket: BUCKET,
      path: voucher.path,
      file_name: `comprobante-chat.${voucher.path.split(".").pop()}`,
      mime_type: voucher.mime,
      size_bytes: voucher.size,
      submitted_at: submittedAt,
      submitted_by: input.requestedBy.id,
    },
  };
  const intent = await createPaymentIntentRecord({
    organizationId: input.organizationId,
    walletId: wallet.id,
    amountCents: quote.grossChargeCents,
    currency: quote.chargeCurrency,
    provider: "manual",
    createdBy: (await organizationOwnerId(input.organizationId)) ?? input.requestedBy.id,
    idempotencyKey: `support-bot:${input.actionId}`,
    metadata,
  });
  await updatePaymentIntentRecord(intent.id, { status: "processing" });

  try {
    // Segunda revisión ya con el pago registrado: cierra la carrera con otro que se subió a la vez.
    await assertNotUsed(voucher.hash, voucher.operationCode, intent.id);
    const approved = await approveManualVoucherPayment({
      paymentIntentId: intent.id,
      actor: { id: input.approver.id, email: input.approver.email },
      notes: `Recarga por chat registrada por ${input.requestedBy.email} con el bot de soporte`,
      approvedFrom: "dashboard",
      actorIsSuperAdmin: input.approver.isSuperAdmin,
    });
    return { intentId: intent.id, creditUsdCents: approved.creditUsdCents };
  } catch (error) {
    // El aviso o el cobro en Hecom pueden fallar después de acreditar: ahí el saldo ya entró.
    const { data: journal, error: journalError } = await admin
      .from("ledger_journals")
      .select("id")
      .eq("organization_id", input.organizationId)
      .eq("source_table", "payment_intents")
      .eq("source_id", intent.id)
      .eq("journal_type", "deposit_confirmed")
      .maybeSingle<{ id: string }>();
    if (journal?.id) {
      console.error("[support-bot] acreditado con aviso incompleto", error);
      return { intentId: intent.id, creditUsdCents: quote.creditUsdCents };
    }
    if (journalError) {
      throw new Error("No pude confirmar si el saldo se acreditó. Revísalo en Pagos antes de repetir.");
    }
    const fresh = await getPaymentIntentByIdInternal(intent.id);
    if (fresh && fresh.status !== "succeeded") {
      await updatePaymentIntentRecord(intent.id, {
        status: "failed",
        failureReason: "No se acreditó desde el bot de soporte.",
      });
    }
    throw error;
  }
}
