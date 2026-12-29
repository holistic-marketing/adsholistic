// Conversación del bot de soporte, con el servidor simulado.
// Uso: node --test scripts/test-ops-bot-chat.mjs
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
    module: mod, exports: mod.exports, console, fetch() { throw new Error("sin red"); },
    URL: { createObjectURL: () => "blob:x" },
    require: (id) => {
      if (id in mocks) return mocks[id];
      throw new Error(`Unexpected dependency ${id}`);
    },
  });
  return mod.exports;
}
const policy = load("lib/ops/support-bot/policy.ts", { "@/lib/payments/tiktok-min-topup": load("lib/payments/tiktok-min-topup.ts") });
const api = load("features/ops-bot/ops-bot-api.ts");
const flow = load("features/ops-bot/bot-flow.ts", { "@/lib/ops/support-bot/policy": policy });
const { BotChatStore } = load("features/ops-bot/bot-chat.ts", { "@/lib/ops/support-bot/policy": policy, "./bot-flow": flow, "./ops-bot-api": api });

const ANA = "11111111-1111-4111-8111-111111111111";
const LUIS = "22222222-2222-4222-8222-222222222222";
const acc = (n, extra = {}) => ({ advertiserId: `700000000000000000${n}`, name: `Tienda ${n}`, bmBucket: "200", disabled: false, blocked: false, balanceCents: 5000, ...extra });
const CLIENTES = {
  [ANA]: { id: ANA, name: "Ana Torres", hasWallet: true, walletCents: 20000, blocked: false, accounts: [acc(1), acc(2, { balanceCents: 0 }), acc(3, { disabled: true })] },
  [LUIS]: { id: LUIS, name: "Luis Paz", hasWallet: true, walletCents: 0, blocked: false, accounts: [] },
};
const FREE = [
  { advertiserId: "7100000000000000001", name: "Libre 1", bmBucket: "300" },
  { advertiserId: "7100000000000000002", name: "Libre 2", bmBucket: "300" },
  { advertiserId: "7100000000000000003", name: "Libre 3", bmBucket: "200" },
];
const view = (over = {}) => ({ id: "act1", kind: "asignar", status: "prepared", clienteName: "Ana Torres", actorEmail: "s@x.test", amountCents: 5000, approvalReasons: [], summary: { title: "Asignar saldo", rows: [], warnings: [], mustConfirm: null }, result: null, error: null, createdAt: "", stuck: false, ...over });

function bot(handlers = {}, storage = null) {
  const calls = [];
  const defaults = {
    list: () => ({ userId: "u1", isSuperAdmin: false, pending: [], recent: [] }),
    search: ({ query }) => ({ clientes: Object.values(CLIENTES).filter((c) => c.name.toLowerCase().includes(query.toLowerCase()) || (query === "ana@example.com" && c.id === ANA)).map((c) => ({ id: c.id, name: c.name, detail: query.includes("@") ? query : undefined })) }),
    cliente: ({ clienteId }) => ({ cliente: CLIENTES[clienteId] }),
    libres: () => ({ accounts: FREE, failed: [] }),
    interpret: ({ message }) => { const draft = policy.draftFromKeywords(message); return draft ? { draft } : { blocked: true, message: policy.BLOCKED_MESSAGE }; },
    prepare: (body) => ({ action: view({ kind: body.kind, ...handlers.view }) }),
    confirm: () => ({ action: view({ status: "succeeded", result: { message: "Listo.", steps: [], notes: [] } }) }),
    cancel: () => ({ action: view({ status: "cancelled" }) }),
  };
  const store = new BotChatStore(async (body) => {
    calls.push(JSON.parse(JSON.stringify(body)));
    return (handlers[body.op] ?? defaults[body.op])(body);
  }, storage);
  const chat = () => store.getState().chats.find((c) => c.id === store.getState().activeId);
  const last = () => chat().messages.at(-1).text;
  const labels = () => [...store.options(chat()).map((o) => o.label)];
  const type = (label) => store.send({ label });
  const tap = (label) => { const o = store.options(chat()).find((x) => x.label === label); assert.ok(o, `no hay botón «${label}»: ${labels()}`); return store.send(o); };
  const sent = (op) => calls.filter((c) => c.op === op);
  return { store, calls, chat, last, labels, type, tap, sent };
}

test("el pedido del operario: cuenta libre para un correo", async () => {
  const b = bot();
  await b.type("dame un cuenta libre y asignale a este correo ana@example.com");
  assert.equal(b.chat().flow.kind, "vincular");
  assert.equal(b.chat().flow.values.cliente.id, ANA);
  // Primero el BM donde Ana ya tiene cuentas.
  assert.deepEqual(b.labels(), ["Libre 3", "Libre 1", "Cancelar"]);
  assert.equal(b.sent("prepare").length, 0);
  await b.tap("Libre 1");
  assert.deepEqual([b.sent("prepare")[0].kind, b.sent("prepare")[0].clienteId, b.sent("prepare")[0].toAdvertiserId], ["vincular", ANA, FREE[0].advertiserId]);
  assert.equal(b.sent("confirm").length, 0);
  await b.tap("Confirmar");
  assert.equal(b.sent("confirm")[0].id, "act1");
  assert.equal(b.chat().flow, null);
});

test("correo que no es de ningún cliente: lo dice y deja escribir el nombre", async () => {
  const b = bot();
  await b.type("dale una cuenta libre a nadie@example.com");
  assert.ok(b.chat().messages.some((m) => /Ningún cliente tiene el correo nadie@example\.com/.test(m.text)));
  await b.type("ana");
  assert.match(b.last(), /¿Es la correcta\?/);
  await b.tap("Ana Torres");
  assert.match(b.last(), /Elige una libre/);
});

test("si pide un BM solo ofrece libres de ese BM; también acepta un ID", async () => {
  const b = bot();
  await b.type("dale una cuenta libre del bm 300 a ana@example.com");
  assert.deepEqual(b.labels(), ["Libre 1", "Libre 2", "Cancelar"]);
  await b.type("7999999999999999999");
  assert.equal(b.sent("prepare")[0].toAdvertiserId, "7999999999999999999");
});

test("lo que no está en la lista se bloquea y no toca nada", async () => {
  const b = bot();
  for (const text of ["borra al cliente Ana", "crea una cuenta nueva para Ana", "bájale la comisión a Luis"]) {
    await b.type(text);
    assert.equal(b.chat().messages.at(-1).type, "aviso", text);
    assert.equal(b.chat().flow, null);
  }
  assert.ok(b.calls.every((c) => c.op === "interpret"));
  assert.equal(b.labels().length, 8);
});

test("asignar: solo cuentas que pueden recibir, monto en dólares", async () => {
  const b = bot();
  await b.store.send({ label: "Asignar saldo", order: "accion:asignar" });
  await b.type("ana@example.com");
  assert.deepEqual(b.labels(), ["Tienda 1", "Tienda 2", "Cancelar"]);
  await b.type("Tienda 3");
  assert.match(b.last(), /inactiva/);
  await b.tap("Tienda 2");
  await b.type("S/ 100");
  assert.match(b.last(), /solo en dólares/);
  await b.type("1,250.50");
  const p = b.sent("prepare")[0];
  assert.deepEqual([p.amount, p.currency, p.toAdvertiserId], ["1250.50", "USD", acc(2).advertiserId]);
});

test("transferir no ofrece la misma cuenta y deja sacar de una inactiva", async () => {
  const b = bot();
  await b.store.send({ label: "x", order: "accion:transferir" });
  await b.type("Ana Torres");
  assert.deepEqual(b.labels(), ["Tienda 1", "Tienda 3", "Cancelar"]);
  await b.tap("Tienda 1");
  assert.deepEqual(b.labels(), ["Tienda 2", "Cancelar"]);
});

test("corregir con el lápiz: cancela lo preparado y olvida las cuentas del otro cliente", async () => {
  const b = bot();
  await b.store.send({ label: "x", order: "accion:asignar" });
  await b.type("ana@example.com");
  await b.tap("Tienda 1");
  await b.type("50");
  assert.equal(b.chat().flow.step, "confirmar");
  await b.store.send({ label: "Cambiar monto", order: "campo:monto" });
  assert.equal(b.sent("cancel")[0].id, "act1");
  assert.ok(b.labels().includes("Dejar USD 50.00"));
  await b.type("20");
  assert.equal(b.sent("prepare")[1].amount, "20.00");
  await b.store.send({ label: "Cambiar cliente", order: "campo:cliente" });
  assert.deepEqual(Object.keys(b.chat().flow.values), ["monto"]);
});

test("recarga: pide la moneda si no la dijo, exige comprobante y la casilla", async () => {
  const b = bot({ view: { summary: { title: "Recarga", rows: [], warnings: [], mustConfirm: "Lo vi en el banco." } } });
  await b.store.send({ label: "x", order: "accion:recargar" });
  await b.type("ana@example.com");
  await b.type("100");
  assert.deepEqual(b.labels(), ["S/ 100.00", "USD 100.00", "Cancelar"]);
  await b.tap("S/ 100.00");
  await b.type("ya lo mandé");
  assert.match(b.last(), /Necesito el archivo/);
  b.store.sendFile({ name: "x.exe", type: "application/x-msdownload", size: 10 });
  assert.match(b.store.getState().notice, /no sirve/);
  b.store.sendFile({ name: "x.png", type: "image/png", size: 5 * 1024 * 1024 });
  assert.match(b.store.getState().notice, /4 MB/);
  await b.store.sendFile({ name: "yape.png", type: "image/png", size: 1000 });
  assert.equal(b.labels()[0], "Su cartera");
  await b.tap("Su cartera");
  assert.deepEqual([b.sent("prepare")[0].currency, b.sent("prepare")[0].toAdvertiserId], ["PEN", null]);
  await b.type("sí");
  assert.equal(b.sent("confirm").length, 0);
  b.store.toggleCheck();
  await b.type("sí");
  assert.equal(b.sent("confirm")[0].confirmed, true);
});

test("entre clientes: sin cuentas usa la cartera, no ofrece al mismo cliente y pide motivo", async () => {
  const b = bot();
  await b.store.send({ label: "x", order: "accion:entre_clientes" });
  await b.type("ana@example.com");
  await b.tap("Su cartera");
  await b.type("ana");
  assert.match(b.last(), /No encontré/);
  await b.type("Luis Paz");
  await b.type("30");
  await b.type("pagó por él");
  const p = b.sent("prepare")[0];
  assert.deepEqual([p.clienteId, p.targetClienteId, p.fromAdvertiserId, p.toAdvertiserId, p.reason], [ANA, LUIS, null, null, "pagó por él"]);
});

test("si el servidor frena la acción se puede corregir sin empezar de nuevo", async () => {
  let fail = true;
  const b = bot({ prepare: () => { if (fail) throw new api.BotCallError("En la cartera solo hay USD 5.00.", false); return { action: view() }; } });
  await b.store.send({ label: "x", order: "accion:asignar" });
  await b.type("ana@example.com");
  await b.tap("Tienda 1");
  await b.type("50");
  assert.equal(b.chat().messages.at(-1).type, "error");
  assert.ok(b.labels().includes("Cambiar monto"));
  fail = false;
  await b.tap("Revisar otra vez");
  assert.equal(b.chat().flow.step, "confirmar");
});

test("si se corta al confirmar no ofrece repetir", async () => {
  const b = bot({ confirm: () => { throw new api.BotCallError("Se cortó la conexión.", true); } });
  await b.store.send({ label: "x", order: "accion:asignar" });
  await b.type("ana@example.com");
  await b.tap("Tienda 1");
  await b.type("50");
  await b.tap("Confirmar");
  assert.equal(b.chat().flow, null);
  assert.equal(b.chat().messages.at(-1).type, "error");
});

test("dos toques seguidos confirman una sola vez", async () => {
  const b = bot();
  await b.store.send({ label: "x", order: "accion:asignar" });
  await b.type("ana@example.com");
  await b.tap("Tienda 1");
  await b.type("50");
  const ok = b.store.options(b.chat())[0];
  await Promise.all([b.store.send(ok), b.store.send(ok)]);
  assert.equal(b.sent("confirm").length, 1);
});

test("super admin aprueba desde la lista; un gerente solo mira", async () => {
  const pending = view({ status: "pending_approval", voucherUrl: "https://x.test/firma" });
  const run = async (isSuperAdmin) => {
    let left = [pending];
    const b = bot({
      list: () => ({ userId: "u1", isSuperAdmin, pending: left, recent: [] }),
      approve: () => { left = []; return { action: view({ status: "succeeded", result: { message: "Hecho.", steps: [], notes: [] } }) }; },
    });
    await b.store.refresh();
    b.store.openAction(pending);
    return b;
  };
  const admin = await run(true);
  await admin.tap("Aprobar y hacer");
  assert.equal(admin.sent("approve")[0].id, "act1");
  assert.deepEqual(admin.labels(), ["Hacer otra cosa"]);
  assert.deepEqual((await run(false)).labels(), ["Hacer otra cosa"]);
});

test("los chats se guardan por persona y un corte a mitad se avisa", async () => {
  const saved = new Map();
  const storage = { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => void saved.set(k, v) };
  const pending = view({ status: "pending_approval", voucherUrl: "https://x.test/firma" });
  const a = bot({}, storage);
  await a.store.refresh();
  await a.type("asigna saldo a la cuenta");
  a.store.openAction(pending);
  assert.deepEqual([...saved.keys()], ["ops-bot-chats:u1"]);
  assert.ok(!saved.get("ops-bot-chats:u1").includes("x.test/firma"));
  const other = bot({ list: () => ({ userId: "u2", isSuperAdmin: false, pending: [], recent: [] }) }, storage);
  await other.store.refresh();
  assert.equal(other.store.getState().chats.length, 1);

  const chats = JSON.parse(saved.get("ops-bot-chats:u1"));
  const running = chats.find((c) => c.flow);
  running.flow.step = "ejecutando";
  saved.set("ops-bot-chats:u1", JSON.stringify(chats));
  const again = bot({}, storage);
  await again.store.refresh();
  const back = again.store.getState().chats.find((c) => c.id === running.id);
  assert.equal(back.flow, null);
  assert.match(back.messages.at(-1).text, /antes de repetirlo/);
  saved.set("ops-bot-chats:u1", "{roto");
  const broken = bot({}, storage);
  await broken.store.refresh();
  assert.equal(broken.store.getState().feedError, null);
});

test("cada fila del resumen corrige el dato correcto", () => {
  assert.equal(flow.fieldForRow("entre_clientes", "Sale de"), "cliente");
  assert.equal(flow.fieldForRow("entre_clientes", "Origen"), "cuentaOrigen");
  assert.equal(flow.fieldForRow("recuperar", "Va a"), null);
  assert.equal(flow.fieldForRow("vincular", "Cuenta"), "cuentaDestino");
  assert.equal(flow.fieldForRow("recargar", "Comisión"), null);
});

test("montos escritos de varias formas", () => {
  for (const [text, amount, currency] of [["S/ 100", "100.00", "PEN"], ["s/.50.5", "50.50", "PEN"], ["100 soles", "100.00", "PEN"], ["US$ 30", "30.00", "USD"], ["30 dólares", "30.00", "USD"], ["1,250", "1250.00", null]]) {
    const r = flow.readAmount(text);
    assert.deepEqual([r?.amount, r?.currency], [amount, currency], text);
  }
  for (const text of ["", "cien", "0", "-5", "10 a 20", "S/ 10 usd"]) assert.equal(flow.readAmount(text), null, text);
});
