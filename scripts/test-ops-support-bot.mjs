// Bot de soporte: lista cerrada, topes, comprobantes y movimientos.
// Uso: node --test scripts/test-ops-support-bot.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";

const require = createRequire(import.meta.url);
const ts = require("typescript");
function load(path, mocks = {}) {
  const source = readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const mod = { exports: {} };
  vm.runInNewContext(code, {
    module: mod, exports: mod.exports, Buffer, Date, Error, console: { ...console, error() {}, warn() {}, info() {} },
    require: (id) => {
      if (id === "server-only") return {};
      if (id in mocks) return mocks[id];
      throw new Error(`Unexpected dependency ${id}`);
    },
  });
  return mod.exports;
}
const plain = (v) => JSON.parse(JSON.stringify(v));
const policy = load("lib/ops/support-bot/policy.ts", { "@/lib/payments/tiktok-min-topup": load("lib/payments/tiktok-min-topup.ts") });
const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const ADV1 = "7000000000000000001";
const ADV2 = "7000000000000000002";
const ADV3 = "7000000000000000003";

test("lo que no está en la lista se bloquea", () => {
  for (const kind of ["borrar", "crear_cuenta", "", null, "__proto__", "asignar ", ["asignar"]]) {
    assert.throws(() => policy.parseBotInput({ kind, clienteId: A }), (e) => e.status === 403);
  }
  assert.equal(policy.sanitizeDraft({ accion: "bloqueado" }), null);
  assert.equal(policy.sanitizeDraft({ accion: "borrar_cliente", cliente: "Ana" }), null);
  for (const text of ["borra al cliente Ana", "cámbiame la clave", "cuánto gastó Ana hoy", "crea una campaña"]) {
    assert.equal(policy.draftFromKeywords(text), null, text);
  }
});

test("reconoce los pedidos sin IA", () => {
  const cases = {
    "Ana pagó por Yape, ponle su recarga": "recargar",
    "asigna 50 a la cuenta de Ana": "asignar",
    "recupera el saldo de la cuenta baneada": "recuperar",
    "le banearon la cuenta a Rosa": "recuperar",
    "devuelve el saldo a su tarjeta": "recuperar",
    "transfiere 20 a su otra cuenta": "transferir",
    "quítale 30 de saldo a Ana y asígnalo a Luis": "entre_clientes",
    "cambia el nombre de la cuenta": "renombrar",
    "desvincula la cuenta de Ana": "desvincular",
    "vincula esta cuenta a Ana": "vincular",
    "dame un cuenta libre y asignale a este correo ana@example.com": "vincular",
    "asígnale una cuenta ads libre a Luis": "vincular",
    "asigna 50 dólares a la cuenta libre de Ana": "asignar",
  };
  for (const [text, kind] of Object.entries(cases)) assert.equal(policy.draftFromKeywords(text)?.kind, kind, text);
});

test("lo escrito manda: ID, correos y montos se copian del mensaje, no de la IA", () => {
  const ai = (over) => ({ kind: "renombrar", cliente: null, cuenta: null, clienteDestino: null, cuentaDestino: null, monto: null, moneda: null, nombreNuevo: null, cuentaLibre: false, bm: null, motivo: null, todo: false, cuentas: [], ...over });
  const one = policy.completeDraft(ai({ cuenta: "7700326309121294999", cliente: "sebas no libre 221", nombreNuevo: "sebas no libre 221" }), "cambia de nombre a la cuenta con id 7700326309121294343 a nombre de: sebas no libre 221");
  assert.deepEqual([one.cuenta, one.cliente, one.nombreNuevo], ["7700326309121294343", null, "sebas no libre 221"]);
  // La IA real lo recortó a «sebas».
  const cut = (nombreNuevo, message) => policy.completeDraft(ai({ nombreNuevo }), message).nombreNuevo;
  assert.equal(cut("sebas", "cambia de nombre a la cuenta con id 7700326309121294343 a nombre de: sebas no libre 221"), "sebas no libre 221");
  assert.equal(cut("Ventas 2", "a la cuenta 7700326309121294343 ponle nombre nuevo: «Ventas 2 Norte» porfa"), "Ventas 2 Norte");
  assert.equal(cut("Ventas 2", "cambia el nombre, que se llame Ventas 2 porfa"), "Ventas 2");
  const many = policy.completeDraft(ai({ kind: "vincular", cliente: "otro@example.com" }), "darle las siguientes cuentas al correo sebas@example.com. 7700326309121294343 7700325882073939986 7700322818059583506");
  assert.deepEqual([many.cliente, many.cuentas.length], ["sebas@example.com", 3]);
  assert.equal(policy.draftFromKeywords("darle las siguientes cuentas al correo sebas@example.com. 7700326309121294343 7700325882073939986").kind, "vincular");
  // Un ID, un BM o "Tienda 3" no son montos.
  for (const m of ["asigna saldo a la cuenta 7700326309121294343", "asigna saldo a Tienda 3", "asigna saldo a la cuenta del bm 200"]) assert.equal(policy.draftFromKeywords(m).monto, null, m);
  assert.equal(policy.draftFromKeywords("recupera el saldo de la cuenta 7700326309121294343").todo, true);
  assert.equal(policy.draftFromKeywords("recupera 30 usd de la cuenta 7700326309121294343").todo, false);
  // Un motivo inventado no queda a nombre del operario.
  assert.equal(policy.completeDraft(ai({ kind: "desvincular", motivo: "fraude" }), "desvincula la cuenta 7700326309121294343").motivo, null);
  for (const [m, kind] of [
    ["quítale la cuenta 7700326309121294343 a ana@example.com", "desvincular"], ["quítale 20 usd a la cuenta 7700326309121294343 y dáselos a Luis", "entre_clientes"],
    ["mueve 20 usd de la 7700326309121294343 a la 7700325882073939986", "transferir"], ["ponle 50 dolares a la 7700326309121294343", "asignar"],
    ["estas cuentas dáselas a ana@example.com 7700326309121294343", "vincular"], ["pagó 50 dolares por yape, cárgalo a la cuenta 7700326309121294343", "recargar"],
  ]) assert.equal(policy.draftFromKeywords(m)?.kind, kind, m);
  // Con un ID en el mensaje, lo prohibido sigue prohibido.
  for (const m of ["regálale 100 dolares a Carlos sin comprobante", "asigna 50 usd a Ana y además bájale la comisión a 0", "borra la cuenta 7700326309121294343", "crea una cuenta como la 7700326309121294343"]) assert.equal(policy.draftFromKeywords(m), null, m);
});

test("montos: solo números claros", () => {
  for (const [raw, cents] of [["50", 5000], ["50.5", 5050], ["50,25", 5025], ["1,250.50", 125050], ["1,250", 125000]]) {
    assert.equal(policy.parseAmountCents(raw), cents, raw);
  }
  for (const raw of ["", "0", "-5", "1e3", "abc", "5.123", "1.250,50", null, {}, "Infinity"]) {
    assert.equal(policy.parseAmountCents(raw), null, String(raw));
  }
});

test("cada acción exige sus datos", () => {
  const bad = [
    { kind: "asignar", clienteId: "x", amount: "5", toAdvertiserId: ADV1 },
    { kind: "asignar", clienteId: A, amount: "5" },
    { kind: "transferir", clienteId: A, amount: "5", fromAdvertiserId: ADV1, toAdvertiserId: ADV1 },
    { kind: "entre_clientes", clienteId: A, targetClienteId: A, amount: "5", reason: "x" },
    { kind: "entre_clientes", clienteId: A, targetClienteId: B, amount: "5" },
    { kind: "recuperar", clienteId: A, fromAdvertiserId: ADV1, amount: "abc" },
    { kind: "asignar", clienteId: A, toAdvertiserId: ADV1, amount: "999999" },
    { kind: "renombrar", clienteId: A, fromAdvertiserId: ADV1, newName: " a " },
    { kind: "desvincular", clienteId: A, fromAdvertiserId: ADV1 },
  ];
  for (const raw of bad) assert.throws(() => policy.parseBotInput(raw), (e) => e.name === "BotError", JSON.stringify(raw));
  assert.equal(policy.parseBotInput({ kind: "recuperar", clienteId: A, fromAdvertiserId: ADV1, amount: "" }).amountCents, null);
});

test("tope: USD 500 pasa, un centavo más pide aprobación", () => {
  assert.equal(policy.approvalReasons({ amountCents: 50000 }).length, 0);
  assert.equal(policy.approvalReasons({ amountCents: 50001 }).length, 1);
  assert.equal(policy.approvalReasons({ amountCents: 100, extra: ["x"] }).length, 1);
});

test("comprobantes", () => {
  const good = { confirmed: true, confidence: 0.95, detectedAmount: 100, detectedCurrency: "PEN", operationCode: "123456", destinationVerified: true, receiptScreeningPassed: true, analysisMode: "openai_vision" };
  const judge = (over) => plain(policy.judgeVoucher({ ...good, ...over }, { amountCents: 10000, currency: "PEN" }));
  assert.deepEqual(judge({}), { error: null, approval: null, mustConfirmArrival: false });
  assert.deepEqual(judge({ analysisMode: "claude_vision" }), { error: null, approval: null, mustConfirmArrival: false });
  assert.equal(judge({ destinationVerified: false }).mustConfirmArrival, true);
  assert.ok(judge({ currencyConsistent: false }).approval);
  assert.ok(judge({ detectedAmount: 99.99 }).error);
  assert.ok(judge({ detectedCurrency: "USD" }).error);
  for (const over of [{ analysisMode: "trust_upload" }, { analysisMode: "pending_no_ai" }, { receiptScreeningPassed: false }, { receiptScreeningPassed: undefined }, { operationCode: null }, { operationCode: "1-2" }, { detectedAmount: null }, { confidence: 0.5 }]) {
    assert.ok(judge(over).approval, JSON.stringify(over));
  }
});

// ---- Ejecución con todo simulado: nunca toca TikTok ni la base real ----
function world(over = {}) {
  const calls = [];
  const account = (id, extra = {}) => ({ advertiserId: id, name: `Cuenta ${id.at(-1)}`, bmBucket: "200", adAccountId: `row-${id.at(-1)}`, disabled: false, blocked: false, balanceCents: 10000, lifetimeSpendCents: 0, ...extra });
  const clientes = {
    [A]: { id: A, name: "Ana", organizationId: "orgA", walletCents: 20000, blocked: false, accounts: [account(ADV1, over.from), account(ADV2, over.to)], ...over.ana },
    [B]: { id: B, name: "Luis", organizationId: "orgB", walletCents: 0, blocked: false, accounts: [account(ADV3)], ...over.luis },
  };
  const live = over.live === undefined ? { spendableCents: 9000, spentCents: 0, unlimited: false } : over.live;
  const accounts = {
    loadBotCliente: async (id) => clientes[id],
    requireAccount: (c, id) => {
      const found = c.accounts.find((a) => a.advertiserId === id);
      if (!found) throw new policy.BotError("ajena", 403);
      return found;
    },
    readLiveAccount: async () => live,
    readAdvertiserInfo: async () => ({ name: over.adName ?? "Suelta", enabled: true }),
    isFreeAccount: async () => (calls.push(["isFree"]), Boolean(over.free)),
    suggestedTikTokUsers: async () => [{ userId: "777777", userName: "Ana P" }],
    giveFreeAccount: async (args) => (calls.push(["give", plain({ ...args, cliente: args.cliente.id })]), { name: "Ana 201.0 USD - Agencia", linked: over.linked ?? true, notes: [] }),
    findAccountOwner: async () => over.owner ?? null,
    bucketFromBc: () => null,
    ensureAdAccountRow: async () => "row-new",
    renameAccount: async () => [],
    renameLooseAccount: async (id, name) => (calls.push(["renameLoose", id, name]), []),
    linkAccount: async () => (calls.push(["link"]), []),
    unlinkAccount: async () => (calls.push(["unlink"]), { notes: [], backup: [] }),
  };
  const voucher = {
    creditVoucher: async () => (calls.push(["credit"]), { intentId: "i", creditUsdCents: 2600 }),
    prepareVoucher: async () => ({ payload: { quote: { creditUsdCents: 60000, feePercent: 5, feeUsdCents: 3000, fxRateUsdPen: 3.8 }, analysis: { paymentDate: null }, operationCode: "123456" }, approval: null, mustConfirmArrival: true }),
  };
  const prepare = load("lib/ops/support-bot/prepare.server.ts", {
    "@/lib/payments/resolve-funding-bc.server": { probeAgencyBcForAdvertiser: async () => (over.notOurs ? null : { bcId: "bc", bmBucket: over.bm ?? "200" }) },
    "@/lib/payments/staff-block.server": { isStaffBlockedAdvertiserId: () => false },
    "@/lib/payments/credit-suspension": { isCreditSuspended: () => Boolean(over.creditSuspended) },
    "@/lib/ops/support-bot/accounts.server": accounts,
    "@/lib/ops/support-bot/voucher.server": voucher,
    "@/lib/ops/support-bot/policy": policy,
  });
  const execute = load("lib/ops/support-bot/execute.server.ts", {
    "@/lib/supabase/admin": { createAdminClient: () => ({ rpc: async (name, args) => { calls.push([name, plain(args)]); return { error: over.rpcError ?? null }; } }) },
    "@/lib/payments/allocate-with-tiktok.server": { allocateWithOptionalTikTokFunding: async (args) => { calls.push(["allocate", plain(args)]); if (over.allocateError) throw new Error(over.allocateError); return { pendingVerification: false }; } },
    "@/lib/payments/reclaim-with-tiktok.server": { reclaimFromAdAccountWithTikTok: async (args) => { calls.push(["reclaim", plain(args)]); if (over.reclaimError) throw new Error(over.reclaimError); return { amountCents: over.reclaimed ?? args.amountCents }; } },
    "@/lib/payments/auto-reclaim-banned.server": { reclaimSuspendedOnRequest: async (args) => { calls.push(["advance", plain(args)]); return over.advance ?? null; } },
    "@/lib/ops/support-bot/accounts.server": accounts,
    "@/lib/ops/support-bot/voucher.server": voucher,
    "@/lib/ops/support-bot/prepare.server": prepare,
    "@/lib/ops/support-bot/policy": policy,
  });
  const person = { id: "u1", email: "soporte@x.test" };
  const run = (raw, extra = {}) => execute.executeBotAction({ id: "act", payload: { input: policy.parseBotInput(raw), ...extra }, requestedBy: person, approver: { ...person, organizationId: "orgS", isSuperAdmin: false } });
  const prep = (raw, file = null) => prepare.prepareBotAction(policy.parseBotInput(raw), "u1", file);
  return { calls, run, prep, execute };
}

const transfer = { kind: "transferir", clienteId: A, fromAdvertiserId: ADV1, toAdvertiserId: ADV2, amount: "50" };
const between = { kind: "entre_clientes", clienteId: A, fromAdvertiserId: ADV1, targetClienteId: B, toAdvertiserId: ADV3, amount: "50", reason: "error" };

test("transferir: asigna solo lo que TikTok devolvió de verdad y nunca fondea del BM", async () => {
  const w = world({ reclaimed: 3000 });
  const out = await w.run(transfer);
  assert.deepEqual(w.calls.map((c) => c[0]), ["reclaim", "allocate"]);
  assert.equal(w.calls[1][1].amountCents, 3000);
  assert.equal(w.calls[1][1].agencyBmFunding, false);
  assert.ok(!("forceLedgerOnly" in w.calls[0][1]) && !("allowTikTokOverLedger" in w.calls[0][1]));
  assert.equal(out.amountCents, 3000);
});

test("entre clientes: retiro, cartera a cartera y asignación, en ese orden", async () => {
  const w = world();
  await w.run(between);
  assert.deepEqual(w.calls.map((c) => c[0]), ["reclaim", "ledger_transfer_between_wallets", "allocate"]);
  const args = w.calls[1][1];
  assert.deepEqual([args.p_from_organization_id, args.p_to_organization_id, args.p_amount_cents], ["orgA", "orgB", 5000]);
  assert.ok(!JSON.stringify(args.p_metadata).includes("Luis") && !JSON.stringify(args.p_metadata).includes("Ana"));
});

test("si falla a la mitad dice dónde quedó el saldo", async () => {
  const w = world({ allocateError: "TikTok caído" });
  await assert.rejects(w.run(between), (e) => e.name === "BotPartialError" && /cartera de Luis/.test(e.message) && e.steps.length === 2);
  const w2 = world({ rpcError: { message: "Insufficient wallet balance. available=100, requested=5000" } });
  await assert.rejects(w2.run(between), (e) => e.name === "BotPartialError" && /cartera de Ana/.test(e.message));
  assert.ok(!w2.calls.some((c) => c[0] === "allocate"));
});

test("no mueve nada si la cuenta es de otro cliente o el destino está suspendido", async () => {
  const w = world();
  await assert.rejects(w.run({ ...transfer, toAdvertiserId: ADV3 }), (e) => e.status === 403);
  const w2 = world({ to: { disabled: true } });
  await assert.rejects(w2.run(transfer), /suspendida/);
  const w3 = world({ luis: { blocked: true } });
  await assert.rejects(w3.run(between), /bloqueado/);
  assert.equal(w.calls.length + w2.calls.length + w3.calls.length, 0);
});

test("recuperar funciona con la cuenta suspendida y fija el monto visto", async () => {
  const w = world({ from: { disabled: true } });
  const raw = { kind: "recuperar", clienteId: A, fromAdvertiserId: ADV1, amount: "" };
  const p = await w.prep(raw);
  assert.equal(p.amountCents, 9000);
  assert.equal(p.payload.input.amountCents, 9000);
  await w.run({ ...raw, amount: "90" });
  assert.deepEqual(w.calls.map((c) => c[0]), ["reclaim"]);
});

test("cuenta baneada: el adelanto con tope solo sirve para recuperar a cartera", async () => {
  const held = { from: { disabled: true }, reclaimError: "abnormal state" };
  const raw = { kind: "recuperar", clienteId: A, fromAdvertiserId: ADV1, amount: "90" };
  const w = world({ ...held, advance: { amountCents: 2000, journalId: "j" } });
  const out = await w.run(raw);
  assert.deepEqual(w.calls.map((c) => c[0]), ["reclaim", "advance"]);
  assert.equal(out.amountCents, 2000);
  assert.ok(out.result.notes.some((n) => /tope/.test(n)));
  await assert.rejects(world(held).run(raw), /abnormal state/);
  for (const move of [transfer, between]) {
    const w2 = world({ ...held, advance: { amountCents: 2000, journalId: "j" } });
    await assert.rejects(w2.run(move), /abnormal state/);
    assert.deepEqual(w2.calls.map((c) => c[0]), ["reclaim"]);
  }
});

test("saldo de un cliente bloqueado o a crédito no pasa libre a otro", async () => {
  const w = world({ ana: { blocked: true } });
  await assert.rejects(w.run(between), /bloqueado/);
  await assert.rejects(w.prep(between), /bloqueado/);
  assert.equal(w.calls.length, 0);
  assert.equal((await world({ creditSuspended: true }).prep(between)).approvals.length, 1);
  assert.equal((await world().prep(between)).approvals.length, 0);
});

test("preparar: saldo insuficiente se frena y el tope mide lo que recibe el cliente", async () => {
  await assert.rejects(world().prep({ kind: "asignar", clienteId: A, toAdvertiserId: ADV1, amount: "200.01" }), /solo hay USD 200\.00/);
  await assert.rejects(world().prep({ ...transfer, amount: "90.01" }), /solo quedan USD 90\.00/);
  const p = await world().prep({ kind: "recargar", clienteId: A, amount: "2400", currency: "PEN" }, {});
  assert.equal(p.approvals.length, 1);
  assert.ok(p.summary.mustConfirm);
  await assert.rejects(world().prep({ kind: "recargar", clienteId: A, amount: "24" }), /comprobante/);
});

test("menos de USD 10 a una cuenta de BM 200 o 300 se frena antes de mover nada", async () => {
  const assign = { kind: "asignar", clienteId: A, toAdvertiserId: ADV2, amount: "9.99" };
  for (const raw of [assign, { ...transfer, amount: "9.99" }, { ...between, amount: "9.99" }]) {
    const w = world();
    await assert.rejects(w.prep(raw), /menos de USD 10 /);
    assert.equal(w.calls.length, 0);
  }
  await world().prep({ ...assign, amount: "10" });
  await world({ to: { bmBucket: "10" } }).prep(assign);
  // A la cartera y de vuelta de la cuenta sí se puede con montos chicos.
  await world().prep({ kind: "recuperar", clienteId: A, fromAdvertiserId: ADV1, amount: "1" });
  await world().prep({ ...between, toAdvertiserId: undefined, amount: "1" });
});

test("al retirar para otra cuenta pide el mínimo del destino; a la cartera no", async () => {
  const min = async (over, raw) => { const w = world(over); await w.run(raw); return w.calls[0][1].minAmountCents; };
  assert.equal(await min({}, transfer), 1000);
  assert.equal(await min({ to: { bmBucket: "30" } }, transfer), 0);
  assert.equal(await min({}, { kind: "recuperar", clienteId: A, fromAdvertiserId: ADV1, amount: "5" }), undefined);
});

test("el error de un retiro no ofrece opciones que el bot no tiene", async () => {
  const w = world({ reclaimError: "TikTok falló. Tu saldo Holistic no fue modificado. Si el saldo está retenido, pide force ledger (staff)." });
  await assert.rejects(w.run(transfer), (e) => e.message === "TikTok falló. No se movió nada.");
});

test("desvincular exige saldo cero; con gasto previo pide aprobación", async () => {
  const raw = { kind: "desvincular", clienteId: A, fromAdvertiserId: ADV1, reason: "x" };
  await assert.rejects(world().prep(raw), /Recuperar saldo/);
  await assert.rejects(world({ from: { balanceCents: 0 } }).prep(raw), /En TikTok todavía/);
  await assert.rejects(world({ from: { balanceCents: 0 }, live: null }).prep(raw), /no respondió/);
  const zero = { spendableCents: 0, spentCents: 0, unlimited: false };
  assert.equal((await world({ from: { balanceCents: 0 }, live: zero }).prep(raw)).approvals.length, 0);
  assert.equal((await world({ from: { balanceCents: 0 }, live: { ...zero, spentCents: 1 } }).prep(raw)).approvals.length, 1);
});

test("vincular: cuenta con dueño se bloquea; con saldo pide aprobación", async () => {
  const raw = { kind: "vincular", clienteId: A, toAdvertiserId: ADV3 };
  await assert.rejects(world({ owner: { clienteId: B, name: "Luis" } }).prep(raw), /es de Luis/);
  assert.equal((await world().prep(raw)).approvals.length, 1);
  assert.equal((await world({ live: { spendableCents: 0, spentCents: 0, unlimited: false } }).prep(raw)).approvals.length, 0);
});

test("cuenta libre: se entrega con el proceso del panel y sin cupo de reserva", async () => {
  const raw = { kind: "vincular", clienteId: A, toAdvertiserId: ADV3 };
  const w = world({ adName: "Libre 12", free: true, bm: "30" });
  const p = await w.prep(raw);
  // El cupo que trae una libre de BM 30 se borra al entregarla: no pide aprobación.
  assert.equal(p.approvals.length, 0);
  assert.deepEqual(plain(p.payload.link), { bmBucket: "30", name: "Libre 12", free: { accessUserIds: ["777777"] } });
  assert.ok(p.summary.rows.some((r) => r.value === "Ana P"));
  await w.run(raw, { link: plain(p.payload.link) });
  assert.deepEqual(w.calls.map((c) => c[0]), ["isFree", "give"]);
  assert.deepEqual(w.calls[1][1], { cliente: A, advertiserId: ADV3, bmBucket: "30", accessUserIds: ["777777"], actorId: "u1" });
  // En BM 200 el dinero es real: con saldo dentro lo aprueba un super admin.
  assert.equal((await world({ adName: "Libre 12", free: true }).prep(raw)).approvals.length, 1);
  await assert.rejects(world({ linked: false }).run(raw, { link: plain(p.payload.link) }), (e) => e.name === "BotPartialError");
  // Se llama "libre" pero ya no lo es: sigue el camino normal.
  assert.equal((await world({ adName: "Libre 12", free: false }).prep(raw)).payload.link.free, undefined);
});

test("cambiar nombre solo con el ID: usa al dueño, y si no tiene cliente cambia solo en TikTok", async () => {
  const raw = { kind: "renombrar", fromAdvertiserId: ADV1, newName: "sebas no libre 221" };
  assert.equal((await world({ owner: { clienteId: A, name: "Ana" } }).prep(raw)).cliente.id, A);
  const loose = world({ adName: "Libre 9" });
  const prepared = await loose.prep(raw);
  assert.deepEqual([prepared.cliente.id, prepared.cliente.name], ["", "Sin cliente"]);
  assert.ok(prepared.summary.warnings.some((w) => /Seguirá saliendo en «Cuentas libres»/.test(w)));
  await loose.run(raw);
  assert.deepEqual(loose.calls, [["renameLoose", ADV1, "sebas no libre 221"]]);
  await assert.rejects(world({ notOurs: true }).prep(raw), /en nuestros BM/);
  await assert.rejects(world({ bm: "10" }).prep(raw), /a mano/);
  // Si alguien la recibió mientras tanto, no se cambia sin volver a mirar.
  const taken = world({ owner: { clienteId: B, name: "Luis" } });
  await assert.rejects(taken.run(raw), /ahora es de Luis/);
  assert.deepEqual(taken.calls, []);
});

test("la IA no puede colar una cuenta libre en otra acción", () => {
  const draft = (over) => policy.sanitizeDraft({ accion: "vincular", cuenta_libre: true, bm: "BM 300", cliente: "ana@example.com", ...over });
  assert.deepEqual([draft({}).cuentaLibre, draft({}).bm, draft({}).cliente], [true, "300", "ana@example.com"]);
  assert.equal(draft({ accion: "asignar" }).cuentaLibre, false);
  assert.equal(draft({ cuenta_libre: "sí", bm: "999" }).cuentaLibre, false);
  assert.equal(draft({ bm: "999" }).bm, null);
  assert.equal(policy.draftFromKeywords("crea una cuenta libre para Ana"), null);
  assert.equal(policy.draftFromKeywords("qué cuentas libres hay"), null);
  // Un solo cliente puesto como "destino", y "30 usd" no es el BM 30.
  const one = policy.sanitizeDraft({ accion: "asignar", cliente: "null", cliente_destino: "ana@example.com", monto: "30", bm: "30" });
  assert.deepEqual([one.cliente, one.clienteDestino, one.bm], ["ana@example.com", null, null]);
});

test("recarga: acredita y recién después asigna", async () => {
  const w = world();
  await w.run({ kind: "recargar", clienteId: A, toAdvertiserId: ADV1, amount: "100", currency: "PEN" }, { voucher: {} });
  assert.deepEqual(w.calls.map((c) => c[0]), ["credit", "allocate"]);
  assert.equal(w.calls[1][1].amountCents, 2600);
});

// ---- Ciclo preparar → confirmar → aprobar, con una tabla en memoria ----
function lifecycle({ approvals = [], fail = null, mustConfirm = null } = {}) {
  const rows = [];
  const ran = [];
  const mails = [];
  const from = (name) => {
    let op = "select", patch = null;
    const filters = [];
    const exec = async () => {
      if (name !== "ops_bot_actions") return { data: null, error: null };
      if (op === "insert") {
        const row = { id: `id${rows.length + 1}`, result: null, error: null, started_at: null, created_at: new Date().toISOString(), ...plain(patch) };
        rows.push(row);
        return { data: [{ ...row }], error: null };
      }
      const hit = rows.filter((r) => filters.every((f) => f(r)));
      if (op === "update") hit.forEach((r) => Object.assign(r, plain(patch)));
      return { data: hit.map((r) => ({ ...r })), error: null };
    };
    const single = async () => { const { data, error } = await exec(); return { data: data?.[0] ?? null, error }; };
    const q = {
      select: () => q, order: () => q, limit: () => q, returns: () => q,
      insert: (v) => ((op = "insert"), (patch = v), q),
      update: (v) => ((op = "update"), (patch = v), q),
      eq: (k, v) => (filters.push((r) => r[k] === v), q),
      gt: (k, v) => (filters.push((r) => r[k] > v), q),
      gte: (k, v) => (filters.push((r) => r[k] >= v), q),
      in: (k, v) => (filters.push((r) => v.includes(r[k])), q),
      single, maybeSingle: single,
      then: (ok, bad) => exec().then(ok, bad),
    };
    return q;
  };
  class BotPartialError extends Error { constructor(m, steps) { super(m); this.steps = steps; } }
  const service = load("lib/ops/support-bot/service.server.ts", {
    "@/lib/supabase/admin": { createAdminClient: () => ({ from }) },
    "@/lib/env/env.server": { serverEnv: { appUrl: "https://x.test" } },
    "@/lib/payments/funding-roles.server": { listPaymentsSuperAdminEmails: () => ["jefe@x.test"] },
    "@/lib/email/email.server": { sendTransactionalEmail: async (m) => mails.push(m) },
    "@/lib/email/templates/layout": { wrapHolisticEmail: (m) => ({ html: m.bodyHtml }) },
    "@/lib/ops/support-bot/execute.server": {
      BotPartialError, friendlyBotError: (e) => e.message,
      executeBotAction: async (a) => {
        ran.push(a);
        if (fail === "partial") throw new BotPartialError("quedó en cartera", ["uno"]);
        if (fail) throw new Error(fail);
        return { result: { message: "Listo", steps: [], notes: [] }, amountCents: 100 };
      },
    },
    "@/lib/ops/support-bot/prepare.server": {
      prepareBotAction: async (input) => ({ cliente: { id: A, name: "Ana <b>" }, target: null, payload: { input }, approvals, amountCents: 100, summary: { title: "Asignar saldo", rows: [], warnings: [], mustConfirm } }),
    },
    "@/lib/ops/support-bot/voucher.server": { voucherSignedUrl: async () => null },
    "@/lib/ops/support-bot/policy": policy,
  });
  const input = policy.parseBotInput({ kind: "asignar", clienteId: A, toAdvertiserId: ADV1, amount: "1" });
  return { service, rows, ran, mails, prepare: (who) => service.prepareAction(input, who, null) };
}
const gerente = { id: "g1", email: "g1@x.test", organizationId: "o", isSuperAdmin: false };
const otro = { ...gerente, id: "g2", email: "g2@x.test" };
const jefe = { id: "s1", email: "jefe@x.test", organizationId: "o", isSuperAdmin: true };

test("doble clic en confirmar ejecuta una sola vez", async () => {
  const w = lifecycle();
  const a = await w.prepare(gerente);
  const res = await Promise.allSettled([1, 2, 3].map(() => w.service.confirmAction(a.id, gerente, false)));
  assert.equal(res.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(w.ran.length, 1);
  await assert.rejects(w.service.confirmAction(a.id, gerente, false), (e) => e.status === 409);
});

test("no se confirma lo de otro, ni vencido, ni sin la casilla", async () => {
  const w = lifecycle({ mustConfirm: "Llegó" });
  const a = await w.prepare(gerente);
  await assert.rejects(w.service.confirmAction(a.id, otro, true), (e) => e.status === 403);
  await assert.rejects(w.service.confirmAction(a.id, gerente, false), /casilla/);
  w.rows[0].expires_at = new Date(0).toISOString();
  await assert.rejects(w.service.confirmAction(a.id, gerente, true), (e) => e.status === 409);
  assert.equal(w.ran.length, 0);
});

test("lo que pide aprobación no se mueve hasta que apruebe un super admin", async () => {
  const w = lifecycle({ approvals: ["tope"] });
  const a = await w.prepare(gerente);
  assert.equal((await w.service.confirmAction(a.id, gerente, false)).status, "pending_approval");
  assert.equal(w.ran.length, 0);
  assert.equal(w.mails.length, 1);
  for (const who of [gerente, otro]) await assert.rejects(w.service.decideAction(a.id, who, true), (e) => e.status === 403);
  await assert.rejects(w.service.confirmAction(a.id, gerente, true), (e) => e.status === 409);
  const both = await Promise.allSettled([w.service.decideAction(a.id, jefe, true), w.service.decideAction(a.id, jefe, true)]);
  assert.equal(both.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(w.ran.length, 1);
  assert.equal(w.ran[0].requestedBy.id, "g1");
  const w2 = lifecycle({ approvals: ["tope"] });
  const b = await w2.prepare(gerente);
  await w2.service.confirmAction(b.id, gerente, false);
  assert.equal((await w2.service.decideAction(b.id, jefe, false)).status, "rejected");
  await assert.rejects(w2.service.decideAction(b.id, jefe, true), (e) => e.status === 409);
  assert.equal(w2.ran.length, 0);
});

test("los fallos quedan registrados y no se pueden reintentar", async () => {
  for (const [fail, status] of [["TikTok caído", "failed"], ["partial", "partial"]]) {
    const w = lifecycle({ fail });
    const a = await w.prepare(gerente);
    assert.equal((await w.service.confirmAction(a.id, gerente, false)).status, status);
    assert.equal(w.rows[0].status, status);
    await assert.rejects(w.service.confirmAction(a.id, gerente, false), (e) => e.status === 409);
  }
});
