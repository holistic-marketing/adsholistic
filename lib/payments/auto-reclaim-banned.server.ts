import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { createNotificationBestEffort } from "@/lib/notifications/create-notification.server";
import { reclaimFromAdAccountWithTikTok } from "@/lib/payments/reclaim-with-tiktok.server";
import { draftBanNotice } from "@/lib/payments/ban-notice-ai.server";
import { isSuspendedRefundError } from "@/lib/integrations/tiktok/suspended-refund";
import { getAdvertiserBudgetSnapshot, transferBcFundsToAdvertiser } from "@/lib/integrations/tiktok/bc-finance.server";
import { resolveFundingBcForAdvertiser } from "@/lib/payments/resolve-funding-bc.server";
import { getAdAccountLedgerBalance, reverseLedgerJournal } from "@/lib/ledger/ledger.server";
import { usdCentsToTikTokCashAmount } from "@/lib/payments/tiktok-transfer-amount";
import { isRecord } from "@/lib/records";

/**
 * Cuenta TikTok baneada con saldo sin gastar → cartera del cliente, solo.
 *
 * Regla: el saldo vuelve a cartera SOLO si TikTok lo suelta (REFUND en BM
 * cash, baja de presupuesto en BM de crédito). Si TikTok lo retiene:
 *  - retención temporal ("maximum amount you can transfer out is X"):
 *    se saca lo que deja ahora y se reintenta en la próxima vuelta;
 *  - cuenta castigada ("abnormal state") u otro fallo repetido: queda como
 *    "retenido por TikTok", se avisa una vez al cliente y soporte lo atiende.
 * Este proceso no acredita en cartera nada que TikTok no devolvió: el adelanto desde la BM
 * solo sale cuando alguien lo pide con «Recuperar a cartera».
 */

const SYSTEM_ACTOR = "system:auto-reclaim-banned";
const MAX_PER_RUN = 15;
/** Desde cuántos centavos vale la pena intentar (TikTok no deja sacar montos muy chicos). */
const MIN_RECLAIM_CENTS = 100;
/** Fallos genéricos antes de darlo por retenido. */
const MAX_GENERIC_ATTEMPTS = 3;
/** Espera entre intentos para la misma cuenta. */
const RETRY_AFTER_MS = 60 * 60 * 1000;
const SYSTEM_ACTOR_ADVANCE = "system:ban-advance";
/** Tope por cuenta que se adelanta desde la BM (decidido por gerencia 2026-12-28). */
const ADVANCE_CAP_CENTS = 20_000;
/** Freno de seguridad: máximo adelantado en 24 h entre todas las cuentas; lo demás espera a gerencia. */
const ADVANCE_DAILY_CAP_CENTS = 100_000;
const MAX_CLAWBACK_FAILURES = 5;
/**
 * El adelanto es manual: solo cuando alguien toca «Recuperar a cartera» (reclaimSuspendedOnRequest).
 * Única excepción, aprobada por gerencia el 2026-12-29: Joseph Carranza 305, US$20.
 */
const APPROVED_ADVANCES = new Set(["870ce13c-8bc8-4509-af38-4e4c59139752"]);

type AutoReclaimState = {
  /** legacy_skip: ya estaba baneada antes de activar esto (2026-11-19); no se toca. */
  status:
    | "recovered"
    | "hold"
    | "retained"
    | "retrying"
    | "legacy_skip"
    /** Cuenta baneada: el saldo ya se adelantó a la cartera desde la BM; el cash sigue en TikTok. */
    | "advanced"
    /** La cuenta se reactivó y el cash adelantado ya volvió a la BM. */
    | "settled"
    /** Reactivada pero TikTok no dejó devolver el cash a la BM (se reintenta cada hora). */
    | "clawback_failed";
  attempts: number;
  last_attempt_at: string;
  last_error?: string | null;
  recovered_cents?: number;
  retained_notified_at?: string | null;
  advanced_cents?: number;
  advanced_at?: string;
  advance_journal_id?: string;
  clawed_back_cents?: number;
};

type Candidate = {
  id: string;
  organization_id: string;
  name: string;
  advertiser_id: string | null;
  metadata: Record<string, unknown>;
  available_cents: number;
};

export type AutoReclaimRunResult = {
  scanned: number;
  recovered: Array<{ adAccountId: string; cents: number }>;
  advanced: Array<{ adAccountId: string; cents: number }>;
  settled: string[];
  held: string[];
  retained: string[];
  skipped: number;
};

function usd(cents: number): string {
  return `USD ${(cents / 100).toFixed(2)}`;
}

function readState(metadata: Record<string, unknown>): AutoReclaimState | null {
  const raw = metadata.auto_reclaim;
  return isRecord(raw) ? (raw as unknown as AutoReclaimState) : null;
}

async function saveState(account: Candidate, state: AutoReclaimState): Promise<void> {
  const admin = createAdminClient();
  // Relee metadata para no pisar cambios del sync de TikTok.
  const { data } = await admin.from("ad_accounts").select("metadata").eq("id", account.id).maybeSingle();
  const current = isRecord(data?.metadata) ? data.metadata : {};
  await admin
    .from("ad_accounts")
    .update({ metadata: { ...current, auto_reclaim: state }, updated_at: new Date().toISOString() })
    .eq("id", account.id);
}

async function audit(account: Candidate, action: string, metadata: Record<string, unknown>) {
  await createAdminClient()
    .from("audit_logs")
    .insert({
      organization_id: account.organization_id,
      actor_user_id: null,
      action,
      entity_type: "ad_account",
      entity_id: account.id,
      metadata,
    })
    .then(
      () => undefined,
      () => undefined,
    );
}

async function loadCandidates(): Promise<Candidate[]> {
  const admin = createAdminClient();
  const { data: balances, error } = await admin
    .from("v_ad_account_ledger_balances")
    .select("ad_account_id, available_balance_cents")
    .gt("available_balance_cents", MIN_RECLAIM_CENTS - 1);
  if (error) throw new Error(error.message);
  const byId = new Map<string, number>(
    (balances ?? []).map((b) => [String(b.ad_account_id), Number(b.available_balance_cents)]),
  );
  if (byId.size === 0) return [];

  const { data: accounts, error: accErr } = await admin
    .from("ad_accounts")
    .select("id, organization_id, name, external_account_id, metadata, platform, status")
    .in("id", [...byId.keys()])
    .eq("status", "disabled");
  if (accErr) throw new Error(accErr.message);

  return (accounts ?? [])
    .filter((a) => String(a.platform ?? "tiktok").toLowerCase() === "tiktok")
    .map((a) => ({
      id: a.id,
      organization_id: a.organization_id,
      name: a.name,
      advertiser_id: a.external_account_id ?? null,
      metadata: isRecord(a.metadata) ? a.metadata : {},
      available_cents: byId.get(a.id) ?? 0,
    }));
}

function parseTransferOutCap(message: string): number | null {
  const m = /maximum amount you can transfer out is ([\d.]+)/i.exec(message);
  if (!m) return null;
  const cents = Math.floor(Number(m[1]) * 100);
  return Number.isFinite(cents) ? cents : null;
}

async function notifyRecovered(account: Candidate, cents: number, partial: boolean) {
  await createNotificationBestEffort({
    organizationId: account.organization_id,
    title: "Recuperamos tu saldo a cartera",
    body: partial
      ? `TikTok suspendió tu cuenta "${account.name}". Ya pasamos ${usd(cents)} a tu cartera y el resto lo seguimos recuperando automáticamente.`
      : `TikTok suspendió tu cuenta "${account.name}". Pasamos los ${usd(cents)} que no se gastaron a tu cartera; ya puedes asignarlos a otra cuenta.`,
    type: "ad_account_balance_recovered",
    data: { ad_account_id: account.id, amount_cents: cents, url: "/payments" },
  });
}

async function notifyRetained(account: Candidate, cents: number, canAdvance: boolean) {
  await createNotificationBestEffort({
    organizationId: account.organization_id,
    title: "Tu saldo quedó retenido por TikTok",
    body: canAdvance
      ? `TikTok suspendió tu cuenta "${account.name}" y retuvo ${usd(cents)} que no se habían gastado. Tu dinero no se perdió: entra a Recargas y saldo y toca "Recuperar a cartera" en esa cuenta para usarlo en otra.`
      : `TikTok suspendió tu cuenta "${account.name}" y retuvo ${usd(cents)} que no se habían gastado. Tu dinero no se perdió: soporte ya está atendiendo tu caso y, apenas TikTok lo libere, vuelve a tu cartera. No necesitas hacer nada.`,
    type: "ad_account_balance_retained",
    data: { ad_account_id: account.id, amount_cents: cents, url: canAdvance ? "/payments" : "/support" },
  });
}

function escapeHtml(v: string): string {
  return v.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** Correo a gerentes (los mismos de vouchers): saldo que TikTok no soltó. */
async function emailStaffRetained(account: Candidate, cents: number, reason: string, error: string) {
  try {
    const { resolveManualPaymentManagerEmails } = await import("@/lib/email/manual-payment-notify.server");
    const { sendTransactionalEmail } = await import("@/lib/email/email.server");
    const managers = await resolveManualPaymentManagerEmails();
    const meta = account.metadata;
    const cliente = String(meta.hecom_cliente_name ?? "").trim() || "Cliente sin nombre";
    const advertiserId = account.advertiser_id ?? "";
    const motivo = reason === "tiktok_punished" ? "Cuenta castigada por TikTok (estado anormal)" : "TikTok no dejó sacar el saldo tras varios intentos";
    const subject = `Saldo retenido por TikTok: ${cliente} · ${usd(cents)}`;
    const rows: Array<[string, string]> = [
      ["Cliente", cliente],
      ["Cuenta", account.name],
      ["Saldo retenido", usd(cents)],
      ["Motivo", motivo],
      ["Detalle TikTok", error.slice(0, 200)],
    ];
    if (advertiserId) rows.splice(2, 0, ["ID TikTok", advertiserId]);
    const html = `<div style="font-family:system-ui,sans-serif;color:#1c1917;max-width:560px">
<h2 style="margin:0 0 8px;font-size:18px">Saldo retenido por TikTok</h2>
<p style="margin:0 0 16px;color:#57534e;font-size:14px">La cuenta se baneó y TikTok no soltó el saldo sin gastar. Este monto no se acreditó en la cartera del cliente; ya se le avisó.</p>
<table style="border-collapse:collapse;font-size:14px;width:100%">${rows
      .map(([k, v]) => `<tr><td style="padding:6px 12px 6px 0;color:#78716c;white-space:nowrap">${k}</td><td style="padding:6px 0;font-weight:600">${escapeHtml(v)}</td></tr>`)
      .join("")}</table>
<p style="margin:16px 0 0;font-size:14px"><b>Qué hacer:</b> gestionar con TikTok (apelación o soporte). Cuando lo liberen, recuperar el saldo desde Pagos → "Recuperar a saldo disponible".</p>
</div>`;
    const text = [
      "Saldo retenido por TikTok",
      ...rows.map(([k, v]) => `${k}: ${v}`),
      "Qué hacer: gestionar con TikTok; cuando lo liberen, recuperar desde Pagos.",
    ].join("\n");
    // Un correo por gerente, de a dos por segundo (límite de Resend).
    for (let i = 0; i < managers.length; i += 2) {
      if (i > 0) await new Promise((r) => setTimeout(r, 1000));
      await Promise.allSettled(
        managers.slice(i, i + 2).map((to) =>
          sendTransactionalEmail({
            to,
            subject,
            html,
            text,
            templateKey: "ad_account.balance_retained.staff",
            organizationId: account.organization_id,
            idempotencyKey: `email:auto_reclaim_retained:${account.id}:${to}`,
            metadata: { ad_account_id: account.id, amount_cents: cents, reason },
          }),
        ),
      );
    }
  } catch (err) {
    console.error("[auto-reclaim] staff email failed", account.id, err);
  }
}


async function advancedLast24hCents(): Promise<number> {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const { data } = await createAdminClient()
    .from("audit_logs")
    .select("metadata")
    .eq("action", "ad_account.auto_reclaim.advanced")
    .gte("created_at", since)
    .limit(500);
  return (data ?? []).reduce((sum, row) => {
    const cents = isRecord(row.metadata) ? Number(row.metadata.cents) : 0;
    return sum + (Number.isFinite(cents) ? cents : 0);
  }, 0);
}

type AccountFacts = { bcId: string; advertiserId: string; hecomClienteId: string | null };

async function loadAccountFacts(account: Candidate): Promise<AccountFacts | null> {
  const { data } = await createAdminClient()
    .from("ad_accounts")
    .select("external_account_id, external_business_id, metadata")
    .eq("id", account.id)
    .maybeSingle();
  const advertiserId = String(data?.external_account_id ?? "").trim();
  if (!advertiserId) return null;
  const hecomClienteId =
    isRecord(data?.metadata) && data.metadata.hecom_cliente_id
      ? String(data.metadata.hecom_cliente_id).trim() || null
      : null;
  const bc = await resolveFundingBcForAdvertiser({
    rawBusinessId: String(data?.external_business_id ?? "").trim(),
    advertiserId,
    hecomClienteId,
    organizationId: account.organization_id,
  });
  const bcId = bc.bcId.trim();
  if (!bcId) return null;
  return { bcId, advertiserId, hecomClienteId };
}

async function tiktokBalanceCents(
  account: Candidate,
  facts: AccountFacts,
): Promise<{ cash: number; credit: number } | null> {
  const snap = await getAdvertiserBudgetSnapshot({
    bcId: facts.bcId,
    advertiserId: facts.advertiserId,
    organizationId: account.organization_id,
  });
  if (!snap) return null;
  const cents = (value: number) => Math.max(0, Math.round(value * 100));
  return {
    cash: cents(snap.validCashBalance ?? snap.cashBalance ?? 0),
    credit: cents(snap.validGrantBalance ?? snap.grantBalance ?? 0),
  };
}

/**
 * Cuenta baneada y TikTok no suelta el saldo: se lo adelantamos a la cartera desde la BM
 * (hasta el tope). El cash queda en TikTok; si la cuenta se reactiva se devuelve a la BM.
 * Reglas fijas: aquí no interviene ningún modelo de IA. null = no corresponde o no se pudo.
 */
async function advanceFromBm(
  account: Candidate,
  input: { requestedCents: number; requestedBy: string; error: string },
): Promise<{ amountCents: number; journalId: string } | null> {
  try {
    const prev = readState(account.metadata);
    if (prev?.status === "legacy_skip") return null;
    const facts = await loadAccountFacts(account);
    if (!facts) return null;
    const held = await tiktokBalanceCents(account, facts);
    if (held == null) return null; // sin lectura de TikTok no se adelanta nada
    // Recargada con cash o con crédito de TikTok: el cliente pagó igual.
    const heldCents = held.cash + held.credit;
    // Lo ya adelantado sigue en TikTok: cuenta para el tope y no respalda otro adelanto.
    const pending = Math.max(0, (prev?.advanced_cents ?? 0) - (prev?.clawed_back_cents ?? 0));
    const room = ADVANCE_DAILY_CAP_CENTS - (await advancedLast24hCents());
    const advance = Math.min(
      input.requestedCents,
      account.available_cents,
      heldCents - pending,
      ADVANCE_CAP_CENTS - pending,
      room,
    );
    if (advance < MIN_RECLAIM_CENTS) return null;

    const at = new Date().toISOString();
    const done = await reclaimFromAdAccountWithTikTok({
      organizationId: account.organization_id,
      adAccountId: account.id,
      amountCents: advance,
      requestedBy: input.requestedBy,
      // Dos clics seguidos son un solo adelanto; otro pedido u otro baneo, uno distinto.
      idempotencyKey: `ban-advance:${account.id}:${at.slice(0, 13)}:${pending}:${advance}`,
      forceLedgerOnly: true,
    });

    await saveState(account, {
      status: "advanced",
      attempts: 0,
      last_attempt_at: at,
      last_error: input.error.slice(0, 300),
      recovered_cents: prev?.recovered_cents ?? 0,
      advanced_cents: (prev?.advanced_cents ?? 0) + done.amountCents,
      advanced_at: at,
      advance_journal_id: done.journalId,
      clawed_back_cents: prev?.clawed_back_cents ?? 0,
    });
    await audit(account, "ad_account.auto_reclaim.advanced", {
      cents: done.amountCents,
      journal_id: done.journalId,
      requested_by: input.requestedBy,
      tiktok_cash_cents: held.cash,
      tiktok_credit_cents: held.credit,
      cap_cents: ADVANCE_CAP_CENTS,
      remainder_cents: Math.max(0, account.available_cents - done.amountCents),
    });
    const notice = await draftBanNotice("advanced", { account: account.name, amount: usd(done.amountCents) });
    await createNotificationBestEffort({
      organizationId: account.organization_id,
      title: notice.title,
      body: notice.body,
      type: "ad_account_balance_advanced",
      data: { ad_account_id: account.id, amount_cents: done.amountCents, url: "/payments" },
    });
    return { amountCents: done.amountCents, journalId: done.journalId };
  } catch (err) {
    console.error("[auto-reclaim] advance failed", account.id, err);
    return null;
  }
}

/**
 * «Recuperar a cartera» en una cuenta suspendida: TikTok no suelta el saldo y lo adelanta la BM.
 * Quien llama ya validó el acceso a la cuenta y que TikTok respondió que está suspendida.
 */
export async function reclaimSuspendedOnRequest(input: {
  adAccountId: string;
  /** Sin monto: todo lo que se pueda. */
  amountCents?: number;
  requestedBy: string;
  error: string;
}): Promise<{ amountCents: number; journalId: string } | null> {
  if (!isSuspendedRefundError(input.error)) return null;
  const { data } = await createAdminClient()
    .from("ad_accounts")
    .select("id, organization_id, name, external_account_id, metadata, status")
    .eq("id", input.adAccountId)
    .maybeSingle();
  if (!data || data.status !== "disabled") return null;
  const available = (await getAdAccountLedgerBalance(data.id))?.availableBalanceCents ?? 0;
  return advanceFromBm(
    {
      id: data.id,
      organization_id: data.organization_id,
      name: data.name,
      advertiser_id: data.external_account_id ?? null,
      metadata: isRecord(data.metadata) ? data.metadata : {},
      available_cents: available,
    },
    { requestedCents: input.amountCents ?? available, requestedBy: input.requestedBy, error: input.error },
  );
}

/**
 * Cuentas con saldo adelantado que TikTok reactivó: el cash que volvió a quedar en la cuenta
 * regresa a la BM (sin tocar la cartera) para no duplicar el dinero.
 */
async function settleReactivated(result: AutoReclaimRunResult): Promise<void> {
  const admin = createAdminClient();
  const { data } = await admin
    .from("ad_accounts")
    .select("id, organization_id, name, external_account_id, metadata, status")
    .neq("status", "disabled")
    .or("metadata->auto_reclaim->>status.eq.advanced,metadata->auto_reclaim->>status.eq.clawback_failed")
    .limit(MAX_PER_RUN);
  for (const row of data ?? []) {
    const meta = isRecord(row.metadata) ? row.metadata : {};
    const state = readState(meta);
    if (!state || (state.status !== "advanced" && state.status !== "clawback_failed")) continue;
    const account: Candidate = {
      id: row.id,
      organization_id: row.organization_id,
      name: row.name,
      advertiser_id: row.external_account_id ?? null,
      metadata: meta,
      available_cents: 0,
    };
    const attemptAt = new Date().toISOString();
    try {
      const facts = await loadAccountFacts(account);
      if (!facts) throw new Error("Falta bc_id o advertiser_id para devolver el saldo a la BM.");
      const held = await tiktokBalanceCents(account, facts);
      if (held == null) throw new Error("No se pudo leer el saldo de TikTok.");
      const pending = Math.max(0, (state.advanced_cents ?? 0) - (state.clawed_back_cents ?? 0));
      const claw = Math.min(pending, held.cash);
      let clawed = 0;
      if (claw >= MIN_RECLAIM_CENTS) {
        await transferBcFundsToAdvertiser({
          organizationId: account.organization_id,
          bcId: facts.bcId,
          advertiserId: facts.advertiserId,
          cashAmount: usdCentsToTikTokCashAmount(claw),
          requestId: `bc:ban-clawback:${account.id}:${state.advanced_at ?? "x"}:${claw}`,
          transferType: "REFUND",
        });
        clawed = claw;
      }
      const creditClaw = Math.min(pending - clawed, held.credit);
      if (creditClaw >= MIN_RECLAIM_CENTS) {
        try {
          await transferBcFundsToAdvertiser({
            organizationId: account.organization_id,
            bcId: facts.bcId,
            advertiserId: facts.advertiserId,
            cashAmount: usdCentsToTikTokCashAmount(creditClaw),
            requestId: `bc:ban-clawback:${account.id}:${state.advanced_at ?? "x"}:${creditClaw}:credit`,
            transferType: "REFUND",
            fromCredit: true,
          });
          clawed += creditClaw;
        } catch (err) {
          console.warn("[auto-reclaim] credit clawback failed", account.id, err);
        }
      }
      // Si el crédito tampoco volvió a la BM, al reactivarse la cuenta vuelve a ser
      // gastable: se revierte el adelanto en la cartera para no duplicar el saldo.
      const stillPending = pending - clawed;
      let creditReversedCents = 0;
      if (
        stillPending >= MIN_RECLAIM_CENTS &&
        clawed === 0 &&
        (state.clawed_back_cents ?? 0) === 0 &&
        state.advance_journal_id &&
        stillPending === (state.advanced_cents ?? 0)
      ) {
        await reverseLedgerJournal({
          journalId: state.advance_journal_id,
          reason: "Cuenta reactivada: el adelanto era crédito de TikTok, no se puede devolver a la BM",
          idempotencyKey: `ban-credit-reverse:${account.id}:${state.advanced_at ?? "x"}`,
        });
        creditReversedCents = stillPending;
      }
      await saveState(account, {
        ...state,
        status: "settled",
        attempts: 0,
        last_attempt_at: attemptAt,
        last_error: null,
        clawed_back_cents: (state.clawed_back_cents ?? 0) + clawed + creditReversedCents,
      });
      await audit(account, "ad_account.auto_reclaim.clawback", {
        cents: clawed,
        credit_reversed_cents: creditReversedCents,
        advanced_cents: state.advanced_cents ?? 0,
        tiktok_cash_cents: held.cash,
        tiktok_credit_cents: held.credit,
      });
      if (clawed > 0) {
        const notice = await draftBanNotice("clawback", { account: account.name, amount: usd(clawed) });
        await createNotificationBestEffort({
          organizationId: account.organization_id,
          title: notice.title,
          body: notice.body,
          type: "ad_account_balance_clawback",
          data: { ad_account_id: account.id, amount_cents: clawed, url: "/payments" },
        });
      }
      result.settled.push(account.id);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const attempts = (state.status === "clawback_failed" ? state.attempts : 0) + 1;
      await saveState(account, { ...state, status: "clawback_failed", attempts, last_attempt_at: attemptAt, last_error: message.slice(0, 300) });
      await audit(account, "ad_account.auto_reclaim.clawback_failed", { attempts, error: message.slice(0, 300) });
      if (attempts === MAX_CLAWBACK_FAILURES) {
        await emailStaffRetained(
          account,
          state.advanced_cents ?? 0,
          "repeated_failure",
          `La cuenta se reactivó pero no se pudo devolver a la BM el saldo adelantado: ${message}`,
        );
      }
    }
  }
}

async function processAccount(
  account: Candidate,
  result: AutoReclaimRunResult,
): Promise<void> {
  const prev = readState(account.metadata);
  const now = Date.now();

  // Ya retenida y avisada (soporte la atiende) o baneada antes de activar esto.
  // Ya adelantada: aquí no se vuelve a tocar hasta que TikTok la reactive.
  if (
    (prev?.status === "retained" && !APPROVED_ADVANCES.has(account.id)) ||
    prev?.status === "legacy_skip" ||
    prev?.status === "advanced" ||
    prev?.status === "clawback_failed"
  ) {
    result.skipped += 1;
    return;
  }
  // Sin nada que recuperar la última vez (gastado en TikTok): revisar una vez al día.
  const waitMs = prev?.status === "recovered" ? 24 * RETRY_AFTER_MS : RETRY_AFTER_MS;
  if (prev && now - Date.parse(prev.last_attempt_at) < waitMs) {
    result.skipped += 1;
    return;
  }

  const attempts = (prev?.attempts ?? 0) + 1;
  const attemptAt = new Date(now).toISOString();
  const reclaim = (amountCents?: number) =>
    reclaimFromAdAccountWithTikTok({
      organizationId: account.organization_id,
      adAccountId: account.id,
      amountCents,
      requestedBy: SYSTEM_ACTOR,
      idempotencyKey: `auto-reclaim:${account.id}:${attemptAt}${amountCents ? `:${amountCents}` : ""}`,
    });

  try {
    // Si TikTok tenía menos que el ledger, la diferencia ya se gastó: es todo lo recuperable.
    const done = await reclaim();
    const partial = false;
    await saveState(account, {
      status: "recovered",
      attempts: 0,
      last_attempt_at: attemptAt,
      last_error: null,
      recovered_cents: (prev?.recovered_cents ?? 0) + done.amountCents,
    });
    await audit(account, "ad_account.auto_reclaim.recovered", {
      cents: done.amountCents,
      path: done.path,
      journal_id: done.journalId,
      partial,
    });
    await notifyRecovered(account, done.amountCents, partial);
    result.recovered.push({ adAccountId: account.id, cents: done.amountCents });
    return;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);

    // Retención temporal: saca lo que TikTok deja ahora, el resto en la próxima vuelta.
    const cap = parseTransferOutCap(message);
    if (cap != null) {
      let recoveredNow = 0;
      if (cap >= MIN_RECLAIM_CENTS) {
        try {
          const partial = await reclaim(Math.min(cap, account.available_cents));
          recoveredNow = partial.amountCents;
          await audit(account, "ad_account.auto_reclaim.recovered", {
            cents: recoveredNow,
            path: partial.path,
            journal_id: partial.journalId,
            partial: true,
          });
          await notifyRecovered(account, recoveredNow, true);
          result.recovered.push({ adAccountId: account.id, cents: recoveredNow });
        } catch (inner) {
          console.warn("[auto-reclaim] partial failed", account.id, inner);
        }
      }
      await saveState(account, {
        status: "hold",
        attempts,
        last_attempt_at: attemptAt,
        last_error: message.slice(0, 300),
        recovered_cents: (prev?.recovered_cents ?? 0) + recoveredNow,
      });
      result.held.push(account.id);
      return;
    }

    // Saldo ya gastado en TikTok: nada que recuperar ni avisar.
    if (/no tiene saldo disponible|No quedó monto recuperable|no tiene saldo Holistic recuperable/i.test(message)) {
      await saveState(account, {
        status: "recovered",
        attempts: 0,
        last_attempt_at: attemptAt,
        last_error: message.slice(0, 300),
        recovered_cents: prev?.recovered_cents ?? 0,
      });
      result.skipped += 1;
      return;
    }

    const punished = isSuspendedRefundError(message);
    if (punished && APPROVED_ADVANCES.has(account.id)) {
      const advanced = await advanceFromBm(account, {
        requestedCents: account.available_cents,
        requestedBy: SYSTEM_ACTOR_ADVANCE,
        error: message,
      });
      if (advanced) {
        result.advanced.push({ adAccountId: account.id, cents: advanced.amountCents });
        return;
      }
      // Ya estaba avisada: se reintenta en la próxima vuelta sin volver a avisar.
      if (prev?.status === "retained") return;
    }
    if (punished || attempts >= MAX_GENERIC_ATTEMPTS) {
      await saveState(account, {
        status: "retained",
        attempts,
        last_attempt_at: attemptAt,
        last_error: message.slice(0, 300),
        recovered_cents: prev?.recovered_cents ?? 0,
        retained_notified_at: attemptAt,
      });
      await audit(account, "ad_account.auto_reclaim.retained", {
        cents: account.available_cents,
        reason: punished ? "tiktok_punished" : "repeated_failure",
        error: message.slice(0, 300),
      });
      await notifyRetained(account, account.available_cents, punished && account.available_cents <= ADVANCE_CAP_CENTS);
      await emailStaffRetained(
        account,
        account.available_cents,
        punished ? "tiktok_punished" : "repeated_failure",
        message,
      );
      result.retained.push(account.id);
      return;
    }

    await saveState(account, {
      status: "retrying",
      attempts,
      last_attempt_at: attemptAt,
      last_error: message.slice(0, 300),
      recovered_cents: prev?.recovered_cents ?? 0,
    });
    result.held.push(account.id);
  }
}

/** Cuenta que volvió a estar activa: se limpia la marca para que un baneo futuro sí se procese. */
async function clearReactivated(): Promise<void> {
  const admin = createAdminClient();
  const { data } = await admin
    .from("ad_accounts")
    .select("id, metadata")
    .neq("status", "disabled")
    .not("metadata->auto_reclaim", "is", null)
    .limit(200);
  for (const row of data ?? []) {
    if (!isRecord(row.metadata)) continue;
    const st = readState(row.metadata)?.status;
    if (st === "advanced" || st === "clawback_failed") continue; // primero hay que devolver el cash a la BM
    const { auto_reclaim: _drop, ...rest } = row.metadata;
    void _drop;
    await admin.from("ad_accounts").update({ metadata: rest }).eq("id", row.id);
  }
}

export async function runAutoReclaimBanned(): Promise<AutoReclaimRunResult> {
  const result: AutoReclaimRunResult = { scanned: 0, recovered: [], advanced: [], settled: [], held: [], retained: [], skipped: 0 };
  await settleReactivated(result).catch((error) => console.warn("[auto-reclaim] settle failed", error));
  await clearReactivated().catch((error) => console.warn("[auto-reclaim] clear failed", error));
  const candidates = (await loadCandidates()).slice(0, MAX_PER_RUN);
  result.scanned = candidates.length;
  for (const account of candidates) {
    try {
      await processAccount(account, result);
    } catch (error) {
      console.error("[auto-reclaim] account failed", account.id, error);
    }
  }
  // Rastro de cada corrida (también cuando no hay nada que hacer).
  await createAdminClient()
    .from("audit_logs")
    .insert({
      action: "ad_account.auto_reclaim.run",
      entity_type: "auto_reclaim",
      metadata: {
        scanned: result.scanned,
        recovered: result.recovered.length,
        advanced: result.advanced.length,
        settled: result.settled.length,
        held: result.held.length,
        retained: result.retained.length,
        skipped: result.skipped,
      },
    })
    .then(
      () => undefined,
      () => undefined,
    );
  return result;
}
