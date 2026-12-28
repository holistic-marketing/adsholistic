import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import ts from "typescript";
import * as contract from "./sso-contract.ts";

const { buildMetricDays, isRpEnabledForCliente, isValidSsoState, parseMetricsRange, signRpToken, verifyRpApiToken } = contract;
const SECRET = "secreto-de-prueba";
const NOW = 1_800_000_000_000;
const exp = NOW / 1000 + 120;
const bearer = (data: Record<string, unknown>, secret = SECRET) => `Bearer ${signRpToken(secret, data)}`;
const STATE = "abcdefghijklmnop1234";

test("la API solo acepta tokens rp-api vigentes y bien firmados", () => {
  const ok = { c: "cliente-1", p: "rp-api", exp };
  assert.deepEqual(verifyRpApiToken(SECRET, bearer(ok), NOW), { clienteId: "cliente-1", viewOnly: false });
  assert.deepEqual(verifyRpApiToken(SECRET, bearer({ ...ok, v: 1 }), NOW), { clienteId: "cliente-1", viewOnly: true });
  assert.equal(verifyRpApiToken(SECRET, bearer(ok, "otro"), NOW), null);
  assert.equal(verifyRpApiToken("", bearer(ok, ""), NOW), null);
  assert.equal(verifyRpApiToken(SECRET, null, NOW), null);
  assert.equal(verifyRpApiToken(SECRET, `${bearer(ok)}.x`, NOW), null);
  for (const p of [undefined, "api", "sso", "meta"]) {
    assert.equal(verifyRpApiToken(SECRET, bearer({ ...ok, p }), NOW), null);
  }
  assert.equal(verifyRpApiToken(SECRET, bearer({ ...ok, exp: NOW / 1000 - 1 }), NOW), null);
  assert.equal(verifyRpApiToken(SECRET, bearer({ ...ok, exp: exp + 3600 }), NOW), null);
  assert.equal(verifyRpApiToken(SECRET, bearer({ ...ok, exp: undefined }), NOW), null);
});

test("no se puede cambiar el cliente de un token firmado", () => {
  const sig = signRpToken(SECRET, { c: "cliente-1", p: "rp-api", exp }).split(".")[1];
  const forged = Buffer.from(JSON.stringify({ c: "cliente-2", p: "rp-api", exp })).toString("base64url");
  assert.equal(verifyRpApiToken(SECRET, `Bearer ${forged}.${sig}`, NOW), null);
});

test("sin configurar no entra nadie", () => {
  assert.equal(isRpEnabledForCliente(undefined, "a"), false);
  assert.equal(isRpEnabledForCliente(" ", "a"), false);
  assert.equal(isRpEnabledForCliente("b, a", "a"), true);
  assert.equal(isRpEnabledForCliente("ab", "a"), false);
  assert.equal(isRpEnabledForCliente("*", "a"), true);
});

test("state y fechas inválidas se rechazan", () => {
  assert.equal(isValidSsoState(STATE), true);
  for (const bad of [null, "", "corto", `${STATE}&x=1`, "a".repeat(129)]) assert.equal(isValidSsoState(bad), false);
  assert.deepEqual(parseMetricsRange({ from: "2026-12-01", to: "2026-12-26" }), { from: "2026-12-01", to: "2026-12-26" });
  for (const bad of [null, {}, { from: "2026-02-30", to: "2026-03-01" }, { from: "2026-12-02", to: "2026-12-01" }, { from: "2026-01-01", to: "2026-12-01" }]) {
    assert.ok("error" in parseMetricsRange(bad));
  }
});

test("un día sin sincronizar no aparece como 0", () => {
  const result = buildMetricDays({
    from: "2026-12-20", to: "2026-12-23", covered: new Set(["2026-12-20", "2026-12-21", "2026-12-23"]),
    rows: [
      { statDate: "2026-12-20", spend: 1.1, conversions: 2 },
      { statDate: "2026-12-20", spend: 2.2, conversions: 1 },
      { statDate: "2026-12-23", spend: 5, conversions: null },
    ],
  });
  assert.deepEqual(result, {
    days: [
      { date: "2026-12-20", spend: 3.3, conversions: 3 },
      { date: "2026-12-21", spend: 0, conversions: 0 },
      { date: "2026-12-23", spend: 5, conversions: null },
    ],
    missingDays: ["2026-12-22"],
  });
});

function load<T>(path: string, deps: Record<string, unknown>): T {
  const exports = {};
  const { outputText } = ts.transpileModule(readFileSync(new URL(`../../${path}`, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  runInNewContext(outputText, {
    exports, URL, Response, Headers, Buffer, Date, Set, Map,
    process: { env: { NODE_ENV: "production", HOLISTIC_LINK_SECRET: SECRET, REALPROFIT_SSO_CLIENTES: "cliente-1" } },
    console: { info() {}, warn() {}, error() {} },
    require(name: string) {
      if (Object.hasOwn(deps, name)) return deps[name];
      throw new Error(`Unmocked dependency: ${name}`);
    },
  }, { filename: path });
  return exports as T;
}

class FakeNextResponse extends Response {
  jar = new Map<string, string | null>();
  cookies = {
    set: (name: string, value: string) => void this.jar.set(name, value),
    delete: (name: string) => void this.jar.set(name, null),
  };
  static override redirect(url: string | URL) {
    return new FakeNextResponse(null, { status: 307, headers: { location: String(url) } });
  }
  static override json(body: unknown, init?: ResponseInit) {
    return new FakeNextResponse(JSON.stringify(body), init);
  }
}

const audit = {
  withSecurityAudit: (_kind: string, handler: unknown) => handler,
  securityIdentity() {}, securityOutcome() {},
};
const nextServer = { NextResponse: FakeNextResponse };
const ssoServer = load<Record<string, unknown>>("lib/realprofit/sso.server.ts", {
  "server-only": {}, "next/server": nextServer,
  "@/lib/realprofit/install-link.server": { realProfitBaseUrl: () => "https://www.realprofitcod.com" },
  "@/lib/realprofit/sso-contract": contract,
});

type Session = { id: string; email: string; name: string; emailConfirmed: boolean; profileStatus: string; isStaff: boolean } | null;
const user = { id: "u1", email: "Ana@Tienda.com", name: "Ana", emailConfirmed: true, profileStatus: "active", isStaff: false };

const viewed: unknown[] = [];
async function sso(session: Session, clienteId: string | null, state = STATE, view?: { acting: boolean; audit?: boolean }) {
  const { GET } = load<{ GET: (r: unknown) => Promise<FakeNextResponse> }>("app/api/realprofit/sso/route.ts", {
    "next/server": nextServer,
    "@/lib/auth/clerk": { clerkLoginEnabled: () => true, clerkRoutes: { signIn: "/sign-in" } },
    "@/lib/auth/session.server": { getSession: async () => session },
    "@/lib/admin/allowlist": { userIsAllowedAdmin: () => false },
    "@/config/routes": { routes: { login: "/login" } },
    "@/lib/env/env.server": { serverEnv: { appUrl: "https://www.adsholistic.com" } },
    "@/lib/hecom/selected-cliente.server": {
      getSelectedHecomCliente: async () => (clienteId ? { id: clienteId, name: "Tienda" } : null),
      getActingAsCliente: async () => view?.acting ?? false,
    },
    "@/lib/payments/funding-roles.server": { isPaymentsSuperAdminEmail: (e: string) => e === "duena@holistic.com" },
    "@/lib/realprofit/view-audit.server": {
      recordRealProfitView: async (...args: unknown[]) => { viewed.push(args); return view?.audit ?? true; },
    },
    "@/lib/realprofit/sso.server": ssoServer,
    "@/lib/realprofit/sso-contract": contract,
    "@/lib/security/audit.server": audit,
  });
  const response = await GET({ nextUrl: new URL(`https://www.adsholistic.com/api/realprofit/sso?state=${encodeURIComponent(state)}${view ? "&view=1" : ""}`) });
  return { response, location: new URL(response.headers.get("location")!) };
}

test("con sesión vuelve a Real Profit con token atado al state", async () => {
  const { response, location } = await sso(user, "cliente-1");
  assert.equal(location.origin + location.pathname, "https://realprofitcod.com/api/auth/holistic/callback");
  const data = JSON.parse(Buffer.from(location.searchParams.get("t")!.split(".")[0]!, "base64url").toString());
  assert.equal(data.c, "cliente-1");
  assert.equal(data.p, "sso");
  assert.equal(data.e, "ana@tienda.com");
  assert.equal(data.s, STATE);
  assert.ok(data.exp - Date.now() / 1000 <= 120);
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("sin sesión va al login y recuerda el regreso", async () => {
  const { response, location } = await sso(null, null);
  assert.equal(location.href, "https://www.adsholistic.com/sign-in");
  assert.equal(response.jar.get(contract.RP_SSO_COOKIE), STATE);
});

test("nunca entrega token a quien no corresponde", async () => {
  const cases: Array<[Session, string | null, string, string]> = [
    [{ ...user, isStaff: true }, "cliente-1", STATE, "staff"],
    [{ ...user, profileStatus: "suspended" }, "cliente-1", STATE, "account"],
    [user, null, STATE, "no_cliente"],
    [user, "cliente-2", STATE, "not_enabled"],
    [user, "cliente-1", "malo", "state"],
  ];
  for (const [session, cliente, state, code] of cases) {
    const { location } = await sso(session, cliente, state);
    assert.equal(location.searchParams.get("holistic_error"), code);
    assert.equal(location.searchParams.get("t"), null);
  }
});

test("ver como cliente: solo super admin, en vista de cliente y con registro", async () => {
  const boss = { ...user, id: "jefa", email: "duena@holistic.com", isStaff: true };
  // cliente-2 aún no está activado: el equipo igual puede mirarlo.
  const { location } = await sso(boss, "cliente-2", STATE, { acting: true });
  const data = JSON.parse(Buffer.from(location.searchParams.get("t")!.split(".")[0]!, "base64url").toString());
  assert.deepEqual([data.p, data.c, data.e], ["view", "cliente-2", "duena@holistic.com"]);
  assert.equal(viewed.length, 1);

  const denied: Array<[Session, { acting: boolean; audit?: boolean } | undefined, string]> = [
    [boss, undefined, "staff"],
    [boss, { acting: false }, "no_cliente"],
    [boss, { acting: true, audit: false }, "unavailable"],
    [{ ...user, isStaff: true }, { acting: true }, "staff"],
    [user, { acting: true }, "not_enabled"],
  ];
  for (const [session, view, code] of denied) {
    const res = await sso(session, "cliente-2", STATE, view);
    assert.equal(res.location.searchParams.get("holistic_error"), code);
    assert.equal(res.location.searchParams.get("t"), null);
  }
});

const apiRequest = (body: unknown, c = "cliente-1", p = "rp-api", extra: Record<string, unknown> = {}) => new Request("https://www.adsholistic.com/api", {
  method: "POST", body: JSON.stringify(body),
  headers: { authorization: bearer({ c, p, exp: Math.floor(Date.now() / 1000) + 100, ...extra }) },
});

test("píxeles: solo los del cliente del token y sin cortar uno en uso", async () => {
  const created: unknown[] = [];
  const asked: string[] = [];
  const imported: string[] = [];
  const { POST } = load<{ POST: (r: Request) => Promise<Response> }>("app/api/realprofit/pixels/route.ts", {
    "@/lib/pixels/pixel-tokens.server": {
      pixelCodesWithTokenInUse: async () => new Set(["CODE_B"]),
      createPixelToken: async (input: { pixelRowId: string }) => { created.push(input); return { token: "tok", info: { pixelCode: "CODE_A" } }; },
    },
    "@/lib/pixels/tiktok-pixels.server": {
      listStoredPixelsForCliente: async (i: { hecomClienteId: string }) => {
        asked.push(i.hecomClienteId);
        return [
          { id: "a", name: "A", pixelCode: "CODE_A", status: "active" },
          { id: "a2", name: "A", pixelCode: "CODE_A", status: "active" },
          { id: "b", name: "B", pixelCode: "CODE_B", status: "active" },
          { id: "c", name: "C", pixelCode: null, status: "active" },
          { id: "s", name: "S", pixelCode: "CODE_S", status: "active", managedByShopify: true },
          { id: "w", name: "W", pixelCode: "CODE_W", pixelId: "con-compras", status: "active" },
          { id: "x", name: "X", pixelCode: "CODE_X", pixelId: "sin-permiso", status: "active" },
        ];
      },
    },
    "@/lib/integrations/tiktok/pixel.server": {
      pixelReceivesPurchases: async ({ pixelId }: { pixelId?: string }) => {
        if (pixelId === "sin-permiso") throw new Error("40001");
        return pixelId === "con-compras";
      },
    },
    "@/lib/realprofit/client-pixels.server": { importClientPixels: async (id: string) => void imported.push(id) },
    "@/lib/realprofit/sso.server": ssoServer,
  });
  const list = await (await POST(apiRequest({ action: "list" }))).json();
  assert.deepEqual(list.pixels.map((p: { id: string; tokenInUse: boolean }) => [p.id, p.tokenInUse]), [["a", false], ["b", true], ["s", false], ["w", false], ["x", false]]);
  assert.deepEqual(imported, ["cliente-1"]);
  // Shopify ya manda las compras: se pide confirmación con el mismo código.
  const shopify = await POST(apiRequest({ action: "connect", pixelRowId: "s" }));
  assert.equal(shopify.status, 409);
  assert.equal((await shopify.json()).code, "token_in_use");
  // Ya recibe compras por otra vía, o no se pudo comprobar: nunca se conecta sin confirmar.
  for (const pixelRowId of ["w", "x"]) {
    const res = await POST(apiRequest({ action: "connect", pixelRowId }));
    assert.equal(res.status, 409);
    assert.equal((await res.json()).code, "token_in_use");
  }
  assert.equal((await POST(apiRequest({ action: "connect", pixelRowId: "ajeno" }))).status, 404);
  assert.equal((await POST(apiRequest({ action: "connect", pixelRowId: "b" }))).status, 409);
  assert.equal(created.length, 0);
  assert.deepEqual(await (await POST(apiRequest({ action: "connect", pixelRowId: "a" }))).json(), { pixelCode: "CODE_A", token: "tok" });
  assert.equal((await POST(apiRequest({ action: "connect", pixelRowId: "b", replace: true }))).status, 200);
  assert.equal((await POST(apiRequest({ action: "list" }, "cliente-2"))).status, 403);
  // Vista del equipo: lee aunque no esté activado, no importa nada y no puede conectar.
  asked.length = 0;
  const before = created.length;
  assert.equal((await POST(apiRequest({ action: "list" }, "cliente-2", "rp-api", { v: 1 }))).status, 200);
  assert.equal((await POST(apiRequest({ action: "connect", pixelRowId: "a", replace: true }, "cliente-2", "rp-api", { v: 1 }))).status, 403);
  assert.deepEqual([created.length, imported.length, [...new Set(asked)].join()], [before, 1, "cliente-2"]);
  asked.length = 0;
  assert.equal((await POST(apiRequest({ action: "connect", pixelRowId: "ajeno" }))).status, 404);
  assert.equal((await POST(apiRequest({ action: "list" }, "cliente-1", "api"))).status, 401);
  assert.equal((await POST(apiRequest({ action: "borrar" }))).status, 400);
  assert.deepEqual([...new Set(asked)], ["cliente-1"]);
});

test("métricas: si falla la base responde error, nunca 0", async () => {
  let mode: "ok" | "fail" | "none" = "ok";
  const { POST } = load<{ POST: (r: Request) => Promise<Response> }>("app/api/realprofit/metrics/route.ts", {
    "@/lib/realprofit/client-metrics.server": {
      loadClientMetrics: async () => { if (mode === "fail") throw new Error("db"); return mode === "none" ? null : { days: [] }; },
    },
    "@/lib/realprofit/sso.server": ssoServer,
    "@/lib/realprofit/sso-contract": contract,
  });
  const range = { from: "2026-12-01", to: "2026-12-02" };
  assert.equal((await POST(apiRequest(range))).status, 200);
  assert.equal((await POST(apiRequest({}))).status, 400);
  mode = "none"; assert.equal((await POST(apiRequest(range))).status, 404);
  mode = "fail"; assert.equal((await POST(apiRequest(range))).status, 503);
  assert.equal((await POST(new Request("https://x.test", { method: "POST", body: "{}" }))).status, 401);
});

async function clerkComplete(cookie: string | undefined, destination: string) {
  const { GET } = load<{ GET: (r: unknown) => Promise<FakeNextResponse> }>("app/auth/clerk/complete/route.ts", {
    "@/lib/security/audit.server": audit,
    "@clerk/nextjs/server": { auth: async () => ({ userId: "c1", sessionId: "s1" }), currentUser: async () => ({ id: "c1" }), clerkClient: async () => ({}) },
    "next/server": nextServer,
    "@/lib/auth/clerk": { clerkConfigured: () => true },
    "@/lib/auth/clerk-bridge.server": {
      completeClerkLoginToHolistic: async () => ({ ok: true, response: FakeNextResponse.redirect(`https://www.adsholistic.com${destination}`) }),
    },
    "@/config/routes": { routes: { login: "/login", accountSetup: "/account-setup" } },
    "@/lib/env/env.server": { serverEnv: { appUrl: "https://www.adsholistic.com" } },
    "@/lib/realprofit/sso-contract": contract,
  });
  const response = await GET({
    cookies: { get: (n: string) => (n === contract.RP_SSO_COOKIE && cookie ? { value: cookie } : undefined) },
  });
  return response.headers.get("location");
}

test("tras el login solo vuelve a Real Profit si empezó allá", async () => {
  const base = "https://www.adsholistic.com";
  assert.equal(await clerkComplete(undefined, "/overview"), `${base}/overview`);
  assert.equal(await clerkComplete(STATE, "/overview"), `${base}/api/realprofit/sso?state=${STATE}`);
  assert.equal(await clerkComplete("https://malo.test", "/overview"), `${base}/overview`);
  assert.equal(await clerkComplete(STATE, "/account-setup"), `${base}/account-setup`);
});
