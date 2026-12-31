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
const APPROVED = "870ce13c-8bc8-4509-af38-4e4c59139752";
function setup({ state, balance = 2000, cash = 20, credit = 0, id = "acc", status = "disabled" } = {}) {
  const account = { id, organization_id: "org", name: "Cuenta 305", platform: "tiktok", status,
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
          ? (ledger.balance >= 100 ? [{ ad_account_id: id, available_balance_cents: ledger.balance }] : [])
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
    "@/lib/payments/ban-notice-ai.server": { draftBanNotice: async () => ({ title: "t", body: "b" }) },
    "@/lib/ledger/ledger.server": { getAdAccountLedgerBalance: async () => ({ availableBalanceCents: ledger.balance }) },
    "@/lib/integrations/tiktok/bc-finance.server": { getAdvertiserBudgetSnapshot: async () => (cash == null ? null : { validCashBalance: cash, validGrantBalance: credit }) },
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
  const ask = (amountCents, error = suspended.SUSPENDED_REFUND_MESSAGE) =>
    exports.reclaimSuspendedOnRequest({ adAccountId: id, amountCents, requestedBy: "user", error });
  return { ask, run: exports.runAutoReclaimBanned, account, ledger, notices, advances, age };
}
const retained = (extra = {}) => ({ status: "retained", attempts: 3, last_attempt_at: "2026-12-28T18:25:04Z",
  retained_notified_at: "2026-12-28T18:25:04Z", last_error: suspended.SUSPENDED_REFUND_MESSAGE, ...extra });

test("reconoce el aviso de suspensión en inglés y ya traducido", () => {
  assert.ok(suspended.isSuspendedRefundError("Your account is currently in an abnormal state"));
  assert.ok(suspended.isSuspendedRefundError(`${suspended.SUSPENDED_REFUND_MESSAGE} Tu saldo Holistic no fue modificado.`));
  assert.ok(!suspended.isSuspendedRefundError("No se pudo mover saldo a esa cuenta desde su BM."));
});

test("la corrida automática no adelanta a nadie: avisa una vez que lo recupere", async () => {
  const s = setup();
  for (let i = 0; i < 3; i++) { await s.run(); s.age(); }
  assert.deepEqual(s.advances(), []);
  assert.equal(s.ledger.balance, 2000);
  assert.equal(s.account.metadata.auto_reclaim.status, "retained");
  assert.equal(s.notices.length, 1);
  assert.match(s.notices[0].body, /Recuperar a cartera/);
});

test("excepción aprobada: Carranza 305 una sola vez, sin repetir avisos si falla", async () => {
  const s = setup({ id: APPROVED, state: retained() });
  await s.run(); s.age(); await s.run();
  assert.deepEqual(s.advances(), [2000]);
  assert.equal(s.account.metadata.auto_reclaim.status, "advanced");
  const blind = setup({ id: APPROVED, state: retained(), cash: null });
  await blind.run(); blind.age(); await blind.run();
  assert.deepEqual([blind.advances().length, blind.notices.length], [0, 0]);
});

test("«Recuperar a cartera» adelanta lo pedido, también si estaba retenida", async () => {
  const s = setup({ state: retained() });
  assert.equal((await s.ask(500)).amountCents, 500);
  assert.equal((await s.ask()).amountCents, 1500);
  assert.equal(await s.ask(), null);
  assert.equal(s.account.metadata.auto_reclaim.advanced_cents, 2000);
});

test("respeta el tope por cuenta y lo que hay en TikTok", async () => {
  const big = setup({ balance: 50_000, cash: 500 });
  assert.equal((await big.ask()).amountCents, 20_000);
  assert.equal(await big.ask(), null);
  const spent = setup({ balance: 5000, cash: 20 });
  assert.equal((await spent.ask()).amountCents, 2000);
  assert.equal(await spent.ask(), null);
});

test("no adelanta si no está suspendida, es de las antiguas o TikTok no responde", async () => {
  assert.equal(await setup({ status: "active" }).ask(), null);
  assert.equal(await setup().ask(500, "No se pudo mover saldo a esa cuenta desde su BM."), null);
  assert.equal(await setup({ state: { ...retained(), status: "legacy_skip" } }).ask(), null);
  assert.equal(await setup({ cash: null }).ask(), null);
});

test("suspendida con saldo en crédito: también se recupera al pedirlo", async () => {
  const s = setup({ cash: 0, credit: 20 });
  assert.equal((await s.ask()).amountCents, 2000);
  assert.equal(await s.ask(), null);
});
