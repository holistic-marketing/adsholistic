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
    module: mod, exports: mod.exports, console, Error, fetch() { throw new Error("sin red"); },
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
// 71… libre sin dueño, 79… no es nuestra.
const LOOSE = [...FREE.map((f) => ({ ...f, clienteId: null, clienteName: null, ours: true })), { advertiserId: "7200000000000000001", name: "Suelta 1", bmBucket: "200", clienteId: null, clienteName: null, ours: true }];
const owned = () => Object.values(CLIENTES).flatMap((c) => c.accounts.map((a) => ({ advertiserId: a.advertiserId, name: a.name, bmBucket: a.bmBucket, clienteId: c.id, clienteName: c.name, ours: true })));
const PEPE = "33333333-3333-4333-8333-333333333333";
CLIENTES[PEPE] = { id: PEPE, name: "Pepe Ríos", hasWallet: true, walletCents: 9000, blocked: false, accounts: [acc(7, { name: "Zapatos" })] };
const ID = (n) => `700000000000000000${n}`;
const view = (over = {}) => ({ id: "act1", kind: "asignar", status: "prepared", clienteName: "Ana Torres", actorEmail: "s@x.test", amountCents: 5000, approvalReasons: [], summary: { title: "Asignar saldo", rows: [], warnings: [], mustConfirm: null }, result: null, error: null, createdAt: "", stuck: false, ...over });

function bot(handlers = {}, storage = null) {
  const calls = [];
  const defaults = {
    list: () => ({ userId: "u1", isSuperAdmin: false, pending: [], recent: [] }),
    search: ({ query }) => ({ clientes: Object.values(CLIENTES).filter((c) => c.name.toLowerCase().includes(query.toLowerCase()) || (query === "ana@example.com" && c.id === ANA)).map((c) => ({ id: c.id, name: c.name, detail: query.includes("@") ? query : undefined })) }),
    cliente: ({ clienteId }) => ({ cliente: CLIENTES[clienteId] }),
    cuentas: ({ ids, query }) => ({
      cuentas: ids
        ? ids.map((id) => [...owned(), ...LOOSE].find((a) => a.advertiserId === id) ?? { advertiserId: id, name: `Cuenta ${id}`, bmBucket: null, clienteId: null, clienteName: null, ours: false })
        : owned().filter((a) => a.name.toLowerCase().includes(query.toLowerCase()) || a.advertiserId.includes(query)),
    }),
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
  assert.ok(b.chat().messages.some((m) => m.lines?.some((l) => /no está en nuestros BM/.test(l))));
  assert.equal(b.sent("prepare").length, 0);
  await b.type("7200000000000000001");
  assert.equal(b.sent("prepare")[0].toAdvertiserId, "7200000000000000001");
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
  // Solo queda una que puede recibir: no se pregunta, y no es la misma.
  assert.equal(b.chat().flow.values.cuentaDestino.id, ID(2));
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

const said = (b, re) => assert.ok(b.chat().messages.some((m) => re.test([m.text, ...(m.lines ?? [])].join("\n"))), `no dijo ${re}: ${b.chat().messages.map((m) => m.text).join(" | ")}`);
const noAsk = (b) => assert.ok(!b.chat().messages.some((m) => m.role === "bot" && /¿(Qué cuenta|De qué cliente|A qué cliente)/.test(m.text)));

test("captura 1: cambiar el nombre con el ID no pregunta el cliente", async () => {
  const b = bot();
  await b.type(`cambia de nombre a la cuenta con id ${ID(7)} a nombre de: sebas no libre 221`);
  const p = b.sent("prepare")[0];
  assert.deepEqual([p.kind, p.clienteId, p.fromAdvertiserId, p.newName], ["renombrar", PEPE, ID(7), "sebas no libre 221"]);
  noAsk(b);
  // Una cuenta sin cliente también se puede renombrar.
  const loose = bot();
  await loose.type("cambia de nombre a la cuenta con id 7200000000000000001 a nombre de: sebas no libre 221");
  assert.equal(loose.sent("prepare")[0].clienteId ?? "", "");
  // Una que no es nuestra: lo dice y no sigue a ciegas.
  const bad = bot();
  await bad.type("cambia de nombre a la cuenta con id 7700326309121294343 a nombre de: sebas no libre 221");
  said(bad, /No encontré la cuenta 7700326309121294343 en nuestros BM/);
  assert.equal(bad.sent("prepare").length, 0);
});

test("captura 2: varias cuentas a un correo, escrito a mitad de otro pedido", async () => {
  const b = bot();
  await b.store.send({ label: "Cambiar nombre", order: "accion:renombrar" });
  await b.type("darle las siguientes cuentas al correo ana@example.com.\n7100000000000000001\n7100000000000000002\n7100000000000000003");
  const p = b.sent("prepare");
  assert.deepEqual(p.map((x) => [x.kind, x.clienteId, x.toAdvertiserId]), FREE.map((f) => ["vincular", ANA, f.advertiserId]));
  assert.equal(b.sent("confirm").length, 0);
  assert.equal(b.chat().messages.filter((m) => m.type === "resumen").length, 1);
  await b.type("sí");
  assert.equal(b.sent("confirm").length, 3);
  assert.equal(b.chat().flow, null);
});

test("captura 2 con datos que no sirven: dice qué falla de las cuentas y del correo", async () => {
  const b = bot({ search: () => ({ clientes: [], panelUser: true }) });
  await b.type("darle las siguientes cuentas al correo sebas@example.com. 7700326309121294343 7700325882073939986 7700322818059583506");
  said(b, /7700325882073939986: no está en nuestros BM/);
  said(b, /entra al panel, pero no está como cliente en Hecom/);
  assert.equal(b.chat().flow, null);
  assert.equal(b.sent("prepare").length, 0);
});

test("solo el correo dentro de una frase: busca el correo, no la frase", async () => {
  const b = bot();
  await b.store.send({ label: "x", order: "accion:asignar" });
  await b.type("es del correo ana@example.com porfa");
  assert.equal(b.sent("search")[0].query, "ana@example.com");
  assert.equal(b.chat().flow.values.cliente.id, ANA);
});

test("con el ID, cada acción de saldo solo pregunta lo que falta", async () => {
  const a = bot();
  await a.type(`asigna 50 dólares a la cuenta ${ID(7)}`);
  assert.deepEqual([a.sent("prepare")[0].clienteId, a.sent("prepare")[0].toAdvertiserId, a.sent("prepare")[0].amount], [PEPE, ID(7), "50.00"]);
  const r = bot();
  await r.type(`recupera el saldo de la cuenta baneada ${ID(3)}`);
  assert.deepEqual([r.sent("prepare")[0].clienteId, r.sent("prepare")[0].fromAdvertiserId], [ANA, ID(3)]);
  const t = bot();
  await t.type(`transfiere 20 usd de ${ID(1)} a ${ID(2)}`);
  assert.deepEqual([t.sent("prepare")[0].kind, t.sent("prepare")[0].fromAdvertiserId, t.sent("prepare")[0].toAdvertiserId], ["transferir", ID(1), ID(2)]);
  const v = bot();
  await v.type(`transfiere 20 usd a la cuenta ${ID(2)} desde la ${ID(1)}`);
  assert.deepEqual([v.sent("prepare")[0].fromAdvertiserId, v.sent("prepare")[0].toAdvertiserId], [ID(1), ID(2)]);
  const d = bot();
  await d.type(`desvincula la cuenta ${ID(7)}`);
  assert.equal(d.chat().flow.values.cliente.id, PEPE);
  assert.equal(store_field(d), "motivo");
  const g = bot();
  await g.type(`el cliente pagó 100 soles por yape, cárgalo a la cuenta ${ID(7)}`);
  assert.equal(g.chat().flow.kind, "recargar");
  assert.deepEqual([g.chat().flow.values.cliente.id, g.chat().flow.values.cuentaDestino.id, store_field(g)], [PEPE, ID(7), "comprobante"]);
  for (const x of [a, r, t, v, d, g]) noAsk(x);
});
const store_field = (b) => b.store.currentField(b.chat())?.key;

test("transferir a la cuenta de otro cliente pasa a «entre clientes» y pide motivo", async () => {
  const b = bot();
  await b.type(`transfiere 20 usd de ${ID(1)} a ${ID(7)}`);
  assert.equal(b.chat().flow.kind, "entre_clientes");
  assert.equal(store_field(b), "motivo");
  await b.type("se equivocó de cuenta");
  const p = b.sent("prepare")[0];
  assert.deepEqual([p.clienteId, p.targetClienteId, p.fromAdvertiserId, p.toAdvertiserId, p.amount], [ANA, PEPE, ID(1), ID(7), "20.00"]);
});

test("un ID de otro cliente: dice de quién es y ofrece seguir con ese", async () => {
  const b = bot();
  await b.store.send({ label: "x", order: "accion:asignar" });
  await b.type("ana@example.com");
  await b.type(ID(7));
  assert.match(b.last(), /es de Pepe Ríos, no de Ana Torres/);
  await b.tap("Usar la de Pepe Ríos");
  assert.deepEqual([b.chat().flow.values.cliente.id, b.chat().flow.values.cuentaDestino.id], [PEPE, ID(7)]);
});

test("por el nombre de la cuenta también se encuentra al cliente", async () => {
  const b = bot();
  await b.store.send({ label: "x", order: "accion:renombrar" });
  await b.type("zapatos");
  await b.tap("Zapatos");
  assert.deepEqual([b.chat().flow.values.cliente.id, b.chat().flow.values.cuentaOrigen.id], [PEPE, ID(7)]);
});

test("varias cuentas: la que falla queda fuera; un corte frena las que siguen", async () => {
  const text = "vincula 7100000000000000001 7100000000000000002 7100000000000000003 a ana@example.com";
  let n = 0;
  const partial = bot({ prepare: (body) => { if (body.toAdvertiserId === FREE[1].advertiserId) throw new api.BotCallError("Tiene deuda.", false); return { action: view({ id: `v${++n}`, kind: "vincular", amountCents: null }) }; } });
  await partial.type(text);
  said(partial, /Libre 2».*Tiene deuda/);
  await partial.tap("Confirmar");
  assert.deepEqual(partial.sent("confirm").map((c) => c.id), ["v1", "v2"]);

  n = 0;
  const cut = bot({ prepare: () => ({ action: view({ id: `v${++n}`, kind: "vincular", amountCents: null }) }), confirm: () => { throw new api.BotCallError("Se cortó.", true); } });
  await cut.type(text);
  await cut.tap("Confirmar");
  assert.equal(cut.sent("confirm").length, 1);
  assert.deepEqual(cut.sent("cancel").map((c) => c.id), ["v2", "v3"]);
  said(cut, /No seguí con las 2/);
});

test("un monto para varias cuentas no se reparte: va de una en una", async () => {
  const b = bot();
  await b.type(`asigna 50 usd a ${ID(1)} y ${ID(2)}`);
  said(b, /de una en una/);
  assert.equal(b.sent("prepare").length, 1);
  assert.equal(b.sent("prepare")[0].toAdvertiserId, ID(1));
});

test("un nombre nuevo o un motivo que parece un pedido se toma tal cual", async () => {
  const b = bot();
  await b.type(`desvincula la cuenta ${ID(7)}`);
  await b.type("el cliente pidió cambiar el nombre y ya no la usa");
  assert.equal(b.sent("prepare")[0].kind, "desvincular");
  assert.equal(b.sent("prepare")[0].reason, "el cliente pidió cambiar el nombre y ya no la usa");
});

test("un chat guardado con la versión anterior sigue funcionando", async () => {
  const saved = new Map();
  const storage = { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => void saved.set(k, v) };
  const a = bot({}, storage);
  await a.store.refresh();
  await a.type(`asigna 50 usd a ${ID(7)}`);
  const chats = JSON.parse(saved.get("ops-bot-chats:u1"));
  for (const c of chats) if (c.flow) { c.flow.actionId = "viejo"; delete c.flow.actionIds; delete c.flow.batch; }
  saved.set("ops-bot-chats:u1", JSON.stringify(chats));
  const b = bot({}, storage);
  await b.store.refresh();
  const old = b.store.getState().chats.find((c) => c.flow);
  assert.deepEqual([...old.flow.actionIds], ["viejo"]);
  b.store.openChat(old.id);
  await b.tap("Confirmar");
  assert.equal(b.sent("confirm")[0].id, "viejo");
});

test("montos dentro de una frase", () => {
  for (const [text, amount] of [["son 50 dólares porfa", "50.00"], ["ponle 30", "30.00"], ["serían 1,250.50 usd.", "1250.50"]]) assert.equal(flow.readAmount(text)?.amount, amount, text);
  for (const text of ["el 50%", "menos -5", "50 o 60"]) assert.equal(flow.readAmount(text), null, text);
});

test("si nombra a un cliente y el ID es de otro, lo avisa antes de confirmar", async () => {
  const draft = (cliente) => ({ interpret: ({ message }) => ({ draft: policy.completeDraft({ ...policy.draftFromKeywords(message), cliente }, message) }) });
  const wrong = bot(draft("Ana"));
  await wrong.type(`asigna 50 usd a la cuenta ${ID(7)} de Ana`);
  said(wrong, /escribiste «Ana», pero por el ID la cuenta es de Pepe Ríos/);
  assert.equal(wrong.chat().flow.step, "confirmar");
  const right = bot(draft("Pepe"));
  await right.type(`asigna 50 usd a la cuenta ${ID(7)} de Pepe`);
  assert.ok(!right.chat().messages.some((m) => /Ojo/.test(m.text)));
});

test("recuperar y desvincular varias de distintos clientes en un solo pedido", async () => {
  const r = bot({ prepare: (body) => ({ action: view({ kind: body.kind, clienteName: CLIENTES[body.clienteId].name }) }) });
  await r.type(`recupera todo el saldo de estas cuentas baneadas ${ID(1)} ${ID(7)}`);
  assert.deepEqual(r.sent("prepare").map((p) => [p.kind, p.clienteId, p.fromAdvertiserId]), [["recuperar", ANA, ID(1)], ["recuperar", PEPE, ID(7)]]);
  const summary = r.chat().messages.find((m) => m.type === "resumen").action;
  assert.equal(summary.amountCents, 10000);
  assert.ok(summary.summary.rows.some((x) => x.value === "2 clientes"));
  const d = bot();
  await d.type(`desvincula las cuentas ${ID(1)} y ${ID(2)}`);
  assert.equal(store_field(d), "motivo");
  await d.type("ya no las usa");
  assert.deepEqual(d.sent("prepare").map((p) => [p.fromAdvertiserId, p.reason]), [[ID(1), "ya no las usa"], [ID(2), "ya no las usa"]]);
  // Corregir el motivo conserva las cuentas; corregir las cuentas vuelve a preguntarlas.
  await d.store.send({ label: "x", order: "campo:motivo" });
  await d.type("se fue");
  assert.equal(d.sent("prepare").length, 4);
  await d.store.send({ label: "x", order: "campo:cliente" });
  assert.equal(d.chat().flow.batch, null);
  assert.deepEqual(Object.keys(d.chat().flow.values), ["motivo"]);
});
