// Da acceso de solo lectura (ANALYST) al usuario del token de agencia en las
// cuentas del BM 200 / BM 300 donde no está asignado. Sin ese acceso TikTok
// niega el reporte de gasto y Holistic nunca descuenta lo gastado.
//
// Uso (desde la raíz):
//   node --use-system-ca scripts/ops/tiktok-grant-report-access.mjs          -> solo lista
//   node --use-system-ca scripts/ops/tiktok-grant-report-access.mjs --apply  -> asigna
import fs from "node:fs";

const env = Object.fromEntries(
  fs.readFileSync(".env.local", "utf8").split(/\r?\n/)
    .filter((l) => l.includes("=") && !l.startsWith("#"))
    .map((l) => { const i = l.indexOf("="); return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^"|"$/g, "")]; }),
);
const T = env.TIKTOK_ACCESS_TOKEN;
const API = "https://business-api.tiktok.com/open_api/v1.3";
const apply = process.argv.includes("--apply");
const BCS = { "BM 300": "7680955666005196801", "BM 200": "7575005779271614480" };

const get = async (p) => (await fetch(API + p, { headers: { "Access-Token": T } })).json();
const post = async (p, body) => (await fetch(API + p, { method: "POST", headers: { "Access-Token": T, "Content-Type": "application/json" }, body: JSON.stringify(body) })).json();

const me = (await get("/user/info/")).data?.core_user_id;
if (!me) throw new Error("No se pudo leer el usuario del token.");

let granted = 0;
const failed = [];
for (const [label, bc] of Object.entries(BCS)) {
  const owned = [];
  for (let p = 1; p <= 40; p++) {
    const j = await get(`/advertiser/balance/get/?bc_id=${bc}&page=${p}&page_size=50`);
    const l = j.data?.advertiser_account_list ?? [];
    owned.push(...l);
    if (l.length < 50) break;
  }
  const visible = new Set();
  for (let p = 1; p <= 40; p++) {
    const j = await get(`/bc/asset/get/?bc_id=${bc}&asset_type=ADVERTISER&page=${p}&page_size=50`);
    const l = j.data?.list ?? [];
    l.forEach((a) => visible.add(String(a.asset_id)));
    if (l.length < 50) break;
  }
  const missing = owned.filter((a) => !visible.has(String(a.advertiser_id)));
  console.log(`${label}: ${owned.length} cuentas, ${missing.length} sin acceso`);
  for (const a of missing) {
    const id = String(a.advertiser_id);
    if (!apply) { console.log("  ", id, a.advertiser_name); continue; }
    const j = await post("/bc/asset/assign/", { bc_id: bc, user_id: me, asset_type: "ADVERTISER", asset_id: id, advertiser_role: "ANALYST" });
    if (j.code === 0) granted++; else failed.push([label, id, a.advertiser_name, j.code, j.message]);
    await new Promise((r) => setTimeout(r, 300));
  }
}
if (apply) console.log(`Asignadas: ${granted}. Fallaron: ${failed.length}`, failed.length ? JSON.stringify(failed) : "");
