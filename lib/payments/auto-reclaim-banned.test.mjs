import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import test from "node:test";
import ts from "typescript";
import * as suspended from "../integrations/tiktok/suspended-refund.ts";

const code = ts.transpileModule(readFileSync(new URL("./auto-reclaim-banned.server.ts", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

/** Una cuenta baneada; TikTok nunca suelta el saldo y el adelanto baja el libro contable. */
function setup({ state, balance = 2000, cash = 20 } = {}) {
  const account = { id: "acc", organization_id: "org", name: "Cuenta 305", platform: "tiktok", status: "disabled",
    external_account_id: "adv", external_business_id: "bc", metadata: state ? { auto_reclaim: state } : {} };
  const calls = [], notices = [], audits = [];
  const ledger = { balance };
  const query = (table) => {
    let op = "select", patch, banned = true;
    const q = {
      select: () => q, eq: () => q, gt: () => q, gte: () => q, in: () => q, or: () => q, not: () => q, limit: () => q,
      neq: () => { banned = false; return q; },
      update: (v) => { op = "update"; patch = v; return q; },
      insert: (v) => { audits.push(v); return Promise.resolve({ error: null }); },
      maybeSingle: async () => ({ data: account, error: null }),
      then: (ok, ko) => {
        if (op === "update") Object.assign(account, patch);
        const data = table === "v_ad_account_ledger_balances"
          ? (ledger.balance >= 100 ? [{ ad_account_id: "acc", available_balance_cents: ledger.balance }] : [])
          : table === "ad_accounts" && banned ? [account] : [];
        return Promise.resolve({ data, error: null }).then(ok, ko);
      },
    };
    return q;
  };
  const mocks = {
    "@/lib/supabase/admin": { createAdminClient: () => ({ from: query }) },
    "@/lib/notifications/create-notification.server": { createNotificationBestEffort: async (n) => { notices.push(n); } },
    "@/lib/payments/reclaim-with-tiktok.server": { reclaimFromAdAccountWithTikTok: async (input) => {
      calls.push(input);
      if (!input.forceLedgerOnly) throw new Error(`${suspended.SUSPENDED_REFUND_MESSAGE} Tu saldo Holistic no fue modificado.`);
      ledger.balance -= input.amountCents;
      return { amountCents: input.amountCents, journalId: "j1", path: "ledger_only" };
    } },
    "@/lib/payments/ban-notice-ai.server": { draftBanNotice: async () => ({ title: "t", body: "b" }), summarizeAdvancesForStaff: async () => "" },
    "@/lib/integrations/tiktok/bc-finance.server": { getAdvertiserBudgetSnapshot: async () => (cash == null ? null : { validCashBalance: cash }) },
    "@/lib/integrations/tiktok/suspended-refund": suspended,
    "@/lib/payments/resolve-funding-bc.server": { resolveFundingBcForAdvertiser: async () => ({ bcId: "bc" }) },
    "@/lib/records": { isRecord: (v) => v !== null && typeof v === "object" },
    "@/lib/email/manual-payment-notify.server": { resolveManualPaymentManagerEmails: async () => [] },
    "@/lib/email/email.server": { sendTransactionalEmail: async () => {} },
  };
  const exports = {};
  vm.runInNewContext(code, { exports, Date, setTimeout, console: { ...console, error() {}, warn() {} }, require: (n) => mocks[n] ?? {} });
  const advances = () => calls.filter((c) => c.forceLedgerOnly).map((c) => c.amountCents);
  const age = () => { account.metadata.auto_reclaim.last_attempt_at = "2026-12-28T00:00:00Z"; };
  return { run: exports.runAutoReclaimBanned, account, ledger, notices, advances, age };
}
const retained = (extra = {}) => ({ status: "retained", attempts: 3, last_attempt_at: "2026-12-28T18:25:04Z",
  retained_notified_at: "2026-12-28T18:25:04Z", last_error: suspended.SUSPENDED_REFUND_MESSAGE, ...extra });

test("reconoce el aviso de suspensión en inglés y ya traducido", () => {
  assert.ok(suspended.isSuspendedRefundError("Your account is currently in an abnormal state"));
  assert.ok(suspended.isSuspendedRefundError(`${suspended.SUSPENDED_REFUND_MESSAGE} Tu saldo Holistic no fue modificado.`));
  assert.ok(!suspended.isSuspendedRefundError("No se pudo mover saldo a esa cuenta desde su BM."));
});

test("cuenta suspendida: adelanta el saldo a la primera y una sola vez", async () => {
  const s = setup();
  await s.run();
  assert.deepEqual(s.advances(), [2000]);
  assert.equal(s.account.metadata.auto_reclaim.status, "advanced");
  assert.equal(s.account.metadata.auto_reclaim.advanced_cents, 2000);
  s.age();
  await s.run();
  assert.deepEqual(s.advances(), [2000]);
});

test("más de 200: adelanta el tope y no repite cada hora", async () => {
  const s = setup({ balance: 50_000, cash: 500 });
  for (let i = 0; i < 3; i++) { await s.run(); s.age(); }
  assert.deepEqual(s.advances(), [20_000]);
  assert.equal(s.account.metadata.auto_reclaim.status, "advanced");
});

test("la que quedó retenida por el fallo se retoma; la de antes de la regla, no", async () => {
  const stuck = setup({ state: retained() });
  await stuck.run();
  assert.deepEqual(stuck.advances(), [2000]);
  for (const state of [retained({ retained_notified_at: "2026-12-20T10:00:00Z" }), retained({ last_error: "otro" }),
    { ...retained(), status: "legacy_skip" }]) {
    const s = setup({ state });
    await s.run();
    assert.deepEqual(s.advances(), []);
  }
});

test("sin lectura de TikTok no adelanta ni avisa cada hora", async () => {
  const s = setup({ state: retained(), cash: null });
  await s.run(); s.age(); await s.run();
  assert.deepEqual(s.advances(), []);
  assert.equal(s.notices.length, 1);
});
