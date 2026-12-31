import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import test from "node:test";
import ts from "typescript";
import * as minTopUp from "./tiktok-min-topup.ts";
import * as amounts from "./tiktok-transfer-amount.ts";
import * as buckets from "../hecom/bm-bucket.shared.ts";
import * as spendable from "../integrations/tiktok/spendable-budget.shared.ts";
import * as cap from "../integrations/tiktok/transfer-out-cap.ts";

const BC = buckets.HECOM_BM_BUCKET_TO_BC;

/** Carga un módulo de servidor con dependencias falsas; lo no simulado truena si se usa. */
function load(file, mocks) {
  const code = ts.transpileModule(readFileSync(new URL(file, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  const missing = (id) =>
    new Proxy({}, { get: (_t, k) => () => { throw new Error(`Efecto inesperado ${id}.${String(k)}`); } });
  vm.runInNewContext(code, {
    exports, Date, Error, setTimeout,
    console: { info() {}, warn() {}, error() {} },
    require: (id) => mocks[id] ?? missing(id),
  });
  return exports;
}

const account = (id, bucket) => ({
  id, organization_id: "org", name: id, status: "active", platform: "tiktok", currency: "USD",
  external_account_id: `adv-${id}`, external_business_id: BC[bucket], metadata: {},
});

function setup({ destination = "200", spendableUsd = 100, capUsd = null, creditUsd = 0, creditFails = false } = {}) {
  const rows = [account("from", "200"), account("to", destination)];
  const moves = [];
  const from = () => {
    let id;
    const q = {
      select: () => q,
      eq: (column, value) => { if (column === "id") id = value; return q; },
      in: async () => ({ data: rows, error: null }),
      limit: () => q,
      maybeSingle: async () => ({ data: rows.find((r) => r.id === id) ?? null, error: null }),
    };
    return q;
  };
  const common = {
    "node:crypto": { randomUUID: () => "uuid" },
    "./credit-suspension": { assertAgencyCreditAllowed() {} },
    "@/lib/supabase/admin": { createAdminClient: () => ({ from }) },
    "@/lib/records": { isRecord: (v) => v !== null && typeof v === "object" },
    "@/lib/hecom/bm-bucket.shared": buckets,
    "@/lib/payments/tiktok-min-topup": minTopUp,
    "@/lib/payments/tiktok-transfer-amount": amounts,
    "@/lib/integrations/tiktok/transfer-out-cap": cap,
    "@/lib/integrations/tiktok/spendable-budget.shared": {
      spendableUsdFromFinanceSnapshot: () => spendableUsd,
      creditUsdFromFinanceSnapshot: () => creditUsd,
      usdToCents: (usd) => Math.round((usd ?? 0) * 100),
    },
    "@/lib/payments/resolve-funding-bc.server": {
      resolveFundingBcForAdvertiser: async ({ rawBusinessId }) => ({
        bcId: rawBusinessId, bmBucket: buckets.resolveBmBucketFromBcId(rawBusinessId), source: "ad_account_bc_id",
      }),
    },
    "@/lib/payments/staff-block.server": { isStaffBlockedAdAccount: () => false },
    "@/lib/payments/credit-lock/credit-lock.server": { assertCreditLockAllowsAllocate: async () => {} },
    "@/lib/ledger/ledger.server": {
      getAdAccountLedgerBalance: async () => ({ availableBalanceCents: 10_000 }),
      getWalletLedgerBalance: async () => { throw new Error("LLEGÓ A LA CARTERA"); },
      refundAdAccountToWallet: async ({ amountCents }) => { moves.push(["ledger", amountCents]); return "j1"; },
    },
    "@/lib/integrations/tiktok/bc-finance.server": {
      isTikTokBcFundingEnabled: () => true,
      getAdvertiserBudgetSnapshot: async () => ({}),
      transferBcFundsToAdvertiser: async ({ cashAmount, fromCredit }) => {
        if (fromCredit && creditFails) throw new Error("TikTok no soltó el crédito");
        if (capUsd != null && cashAmount > capUsd) throw new cap.TikTokTransferOutCappedError(capUsd * 100);
        moves.push([fromCredit ? "credito" : "tiktok", cashAmount]);
        return { tiktokRequestId: "r", fundingSource: "cash" };
      },
    },
  };
  const reclaim = load("./reclaim-with-tiktok.server.ts", common);
  const allocate = load("./allocate-with-tiktok.server.ts", common);
  const transfer = load("./transfer-between-ad-accounts.server.ts", {
    ...common,
    "@/lib/payments/reclaim-with-tiktok.server": reclaim,
    "@/lib/payments/allocate-with-tiktok.server": {
      allocateWithOptionalTikTokFunding: async ({ amountCents }) => { moves.push(["destino", amountCents]); return { journalId: "j2" }; },
    },
  });
  return {
    moves,
    transfer: (amountCents) => transfer.transferBetweenAdAccountsWithTikTok({
      organizationId: "org", fromAdAccountId: "from", toAdAccountId: "to", amountCents, requestedBy: "u" }),
    allocate: (amountCents) => allocate.allocateWithOptionalTikTokFunding({
      organizationId: "org", adAccountId: "to", amountCents, requestedBy: "u" }),
    reclaim: (amountCents) => reclaim.reclaimFromAdAccountWithTikTok({
      organizationId: "org", adAccountId: "from", amountCents, requestedBy: "u" }),
  };
}

test("reconoce el rechazo de TikTok con y sin los montos en medio", () => {
  for (const message of [
    "TRANSFER_AMOUNT_BELOW_MIN_LIMIT, amountToTransfer 3.05 USD is less than transferableAmount 10 USD.",
    "amountToTransfer 3.05 USD is less than transferableAmount 10 USD.",
    "amountToTransfer is less than transferableAmount",
  ]) assert.ok(minTopUp.isTikTokBelowMinTransferMessage(message), message);
  assert.ok(!minTopUp.isTikTokBelowMinTransferMessage("Invalid cash_amount"));
  assert.ok(!minTopUp.isTikTokBelowMinTransferMessage("insufficient cash balance"));
});

test("transferir menos de 10 USD a un BM con cash no saca nada del origen", async () => {
  for (const destination of ["200", "300"]) {
    const s = setup({ destination });
    await assert.rejects(s.transfer(305), minTopUp.TikTokMinTopUpError);
    await assert.rejects(s.transfer(999), /mínimo 10\.00 USD/);
    assert.deepEqual(s.moves, []);
  }
});

test("transferir 10 USD o más pasa", async () => {
  const s = setup();
  await s.transfer(1000);
  assert.deepEqual(s.moves, [["tiktok", 10], ["ledger", 1000], ["destino", 1000]]);
});

test("BM 10/30 no tiene mínimo", async () => {
  for (const destination of ["10", "30"]) {
    const s = setup({ destination });
    await s.transfer(305);
    assert.deepEqual(s.moves.at(-1), ["destino", 305]);
    await assert.rejects(s.allocate(305), /LLEGÓ A LA CARTERA/);
  }
});

test("si TikTok solo deja sacar menos del mínimo, no se mueve nada", async () => {
  for (const options of [{ spendableUsd: 4 }, { capUsd: 5 }]) {
    const s = setup(options);
    await assert.rejects(s.transfer(2000), (e) => e instanceof minTopUp.TikTokMinTopUpError && !/force ledger/.test(e.message));
    assert.deepEqual(s.moves, []);
  }
});

test("asignar menos de 10 USD se corta antes de la cartera; 10 USD sigue", async () => {
  const s = setup();
  await assert.rejects(s.allocate(305), minTopUp.TikTokMinTopUpError);
  await assert.rejects(s.allocate(1000), /LLEGÓ A LA CARTERA/);
});

test("recuperar a cartera sigue permitiendo montos chicos", async () => {
  const s = setup();
  await s.reclaim(305);
  assert.deepEqual(s.moves, [["tiktok", 3.05], ["ledger", 305]]);
});

test("cuenta recargada solo con crédito: vuelve a la BM y el destino recibe cash", async () => {
  const s = setup({ destination: "300", spendableUsd: 0, creditUsd: 43.08 });
  await s.transfer(2000);
  assert.deepEqual(s.moves, [["credito", 20], ["ledger", 2000], ["destino", 2000]]);
});

test("si el cash alcanza no se toca el crédito; si falta, se completa con crédito", async () => {
  const cash = setup({ spendableUsd: 30, creditUsd: 20 });
  await cash.transfer(2000);
  assert.deepEqual(cash.moves, [["tiktok", 20], ["ledger", 2000], ["destino", 2000]]);
  const mixed = setup({ spendableUsd: 4.95, creditUsd: 6.44 });
  await mixed.transfer(1100);
  assert.deepEqual(mixed.moves, [["credito", 6.05], ["tiktok", 4.95], ["ledger", 1100], ["destino", 1100]]);
});

test("si TikTok no suelta el crédito no se mueve nada, o sale solo el cash que alcance", async () => {
  const none = setup({ spendableUsd: 0, creditUsd: 43, creditFails: true });
  await assert.rejects(none.transfer(2000), /no soltó el crédito/);
  await assert.rejects(none.reclaim(2000), /no soltó el crédito/);
  assert.deepEqual(none.moves, []);
  const partial = setup({ spendableUsd: 12, creditUsd: 43, creditFails: true });
  await partial.transfer(2000);
  assert.deepEqual(partial.moves, [["tiktok", 12], ["ledger", 1200], ["destino", 1200]]);
});

test("el crédito disponible descuenta lo que TikTok retiene y no aplica a BM compartidos", () => {
  const row = { paymentPortfolioType: "NON_SHARED", cashBalance: 4.95, grantBalance: 6.79 };
  const cents = (extra) => Math.round(spendable.creditUsdFromFinanceSnapshot({ ...row, ...extra }) * 100);
  assert.equal(cents({ transferableAmount: 11.39 }), 644);
  assert.equal(cents({ transferableAmount: 0 }), 679);
  assert.equal(cents({ paymentPortfolioType: "SHARED" }), 0);
});
