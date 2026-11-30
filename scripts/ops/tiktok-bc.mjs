import fs from "node:fs";
const env = {};
for (const line of fs.readFileSync(".env.local", "utf8").split(/\r?\n/)) {
  const t = line.trim(); if (!t || t.startsWith("#")) continue;
  const i = t.indexOf("="); if (i < 0) continue;
  let v = t.slice(i + 1).trim(); if (/^["'].*["']$/.test(v)) v = v.slice(1, -1);
  env[t.slice(0, i).trim()] = v;
}
const TOKEN = env.TIKTOK_ACCESS_TOKEN?.trim();
const API = "https://business-api.tiktok.com/open_api/v1.3";
const BM10 = "7652451146933698576", BM200 = "7575005779271614480";
const get = async (p) => (await fetch(API + p, { headers: { "Access-Token": TOKEN } })).json();
const post = async (p, b) => (await fetch(API + p, { method: "POST", headers: { "Access-Token": TOKEN, "Content-Type": "application/json" }, body: JSON.stringify(b) })).json();
const mode = process.argv[2];
const short = (j) => JSON.stringify({ code: j.code, message: j.message, data: j.data }).slice(0, 900);

if (mode === "read") {
  console.log("partners BM200", short(await get(`/bc/partner/get/?bc_id=${BM200}&page=1&page_size=50`)));
  console.log("partners BM10", short(await get(`/bc/partner/get/?bc_id=${BM10}&page=1&page_size=50`)));
}
if (mode === "share") {
  const [adv, user] = [process.argv[3], process.argv[4]];
  const add = await post("/bc/partner/add/", { bc_id: BM200, partner_id: BM10, asset_type: "ADVERTISER", asset_ids: [adv], advertiser_role: "ADMIN" });
  console.log("partner/add", short(add));
  if (user) {
    for (let i = 0; i < 4; i++) {
      const a = await post("/bc/asset/assign/", { bc_id: BM10, user_id: user, asset_id: adv, asset_type: "ADVERTISER", advertiser_role: "ADMIN" });
      console.log("assign in BM10", short(a));
      if (a.code === 0) break;
      await new Promise((r) => setTimeout(r, 4000));
    }
  }
}
if (mode === "perms") {
  console.log("member/get", short(await get(`/bc/member/get/?bc_id=${BM200}&page=1&page_size=1`)));
  console.log("member/invite (empty)", short(await post("/bc/member/invite/", { bc_id: BM200, emails: [] })));
  console.log("partner/add (empty)", short(await post("/bc/partner/add/", { bc_id: BM200 })));
  console.log("asset/assign (bm10 empty)", short(await post("/bc/asset/assign/", { bc_id: BM10 })));
}
if (mode === "invite-probe") {
  console.log(short(await post("/bc/member/invite/", { bc_id: BM200 })));
  console.log(short(await post("/bc/member/invite/", { bc_id: BM200, emails: ["x"], user_role: "STANDARD" })));
}
if (mode === "invite") {
  const [email, adv] = [process.argv[3], process.argv[4]];
  const body = { bc_id: BM200, emails: [email], user_role: "STANDARD", asset_ids: [adv], asset_type: "ADVERTISER", advertiser_role: "ADMIN" };
  let j = await post("/bc/member/invite/", body);
  console.log("invite with asset", short(j));
  if (j.code !== 0) { j = await post("/bc/member/invite/", { bc_id: BM200, emails: [email], user_role: "STANDARD" }); console.log("invite plain", short(j)); }
  const m = await get(`/bc/member/get/?bc_id=${BM200}&filtering=${encodeURIComponent(JSON.stringify({ keyword: email }))}&page=1&page_size=5`);
  console.log("member", short(m));
}
if (mode === "pixels") {
  for (const adv of process.argv.slice(3)) {
    const j = await get(`/pixel/list/?advertiser_id=${adv}&page=1&page_size=20`);
    console.log("ADV", adv, j.code, j.message, JSON.stringify((j.data?.pixels ?? []).map((p) => ({ id: p.pixel_id, code: p.pixel_code, name: p.pixel_name, owner: p.owner_bc_id ?? p.asset_ownership ?? null, created: p.create_time }))));
  }
  const m = await get(`/bc/member/get/?bc_id=${BM200}&filtering=${encodeURIComponent(JSON.stringify({ keyword: "portalesevelyn634" }))}&page=1&page_size=5`);
  console.log("member", JSON.stringify(m.data?.list ?? m));
}
if (mode === "pixel-link") {
  const [code, adv] = [process.argv[3], process.argv[4]];
  console.log("link from BM10", short(await post("/bc/pixel/link/update/", { bc_id: BM10, pixel_code: code, advertiser_ids: [adv], relation_status: "LINK" })));
  const j = await get(`/pixel/list/?advertiser_id=${adv}&page=1&page_size=20`);
  console.log("pixels now", JSON.stringify((j.data?.pixels ?? []).map((p) => p.pixel_name)));
}
if (mode === "pixel-link200") {
  const [code, adv] = [process.argv[3], process.argv[4]];
  console.log("link from BM200", short(await post("/bc/pixel/link/update/", { bc_id: BM200, pixel_code: code, advertiser_ids: [adv], relation_status: "LINK" })));
  const j = await get(`/pixel/list/?advertiser_id=${adv}&page=1&page_size=20`);
  console.log("pixels now", JSON.stringify((j.data?.pixels ?? []).map((p) => p.pixel_name)));
}
if (mode === "bcpixels") {
  const kw = process.argv[3] ?? "Jhoseph";
  for (const bc of [BM200]) {
    const j = await get(`/bc/pixel/get/?bc_id=${bc}&filtering=${encodeURIComponent(JSON.stringify({ keyword: kw }))}&page=1&page_size=20`);
    console.log(bc, j.code, j.message, JSON.stringify(j.data).slice(0, 1500));
  }
}
if (mode === "findpixel") {
  const code = process.argv[3];
  for (let page = 1; page <= 30; page++) {
    const j = await get(`/bc/pixel/get/?bc_id=${BM200}&page=${page}&page_size=50`);
    const list = j.data?.list ?? [];
    const hit = list.find((p) => p.pixel_code === code);
    if (hit) { console.log("FOUND p" + page, JSON.stringify(hit)); break; }
    if (list.length < 50) { console.log("not found; pages", page, "total", JSON.stringify(j.data?.page_info)); break; }
  }
}
if (mode === "adgroups") {
  for (const adv of process.argv.slice(3)) {
    const fields = encodeURIComponent(JSON.stringify(["adgroup_name", "pixel_id", "operation_status", "create_time", "schedule_start_time", "secondary_status"]));
    const j = await get(`/adgroup/get/?advertiser_id=${adv}&fields=${fields}&page=1&page_size=100`);
    const rows = (j.data?.list ?? []).sort((a, b) => String(b.create_time).localeCompare(String(a.create_time))).slice(0, 8);
    console.log("ADV", adv, j.code, j.message, JSON.stringify(rows.map((r) => [r.create_time, r.pixel_id, r.operation_status, r.secondary_status, r.adgroup_name])));
  }
  const m = await get(`/bc/member/get/?bc_id=${BM200}&filtering=${encodeURIComponent(JSON.stringify({ keyword: process.env.INV_EMAIL ?? "portalesevelyn634@gmail.com" }))}&page=1&page_size=5`);
  console.log("invite", JSON.stringify(m.data?.list));
}
if (mode === "members") {
  const want = process.argv.slice(3).map((s) => s.toLowerCase());
  for (let page = 1; page <= 10; page++) {
    const j = await get(`/bc/member/get/?bc_id=${BM200}&page=${page}&page_size=20`); if (j.code !== 0) { console.log("err", j.code, j.message); break; }
    const list = j.data?.list ?? [];
    for (const m of list) {
      const hay = `${m.user_email} ${m.user_name}`.toLowerCase();
      if (want.some((w) => hay.includes(w))) console.log(JSON.stringify(m));
    }
    if (list.length < 20) { console.log("total", j.data?.page_info?.total_number); break; }
  }
}
if (mode === "assign10") {
  const adv = process.argv[3];
  for (const user of process.argv.slice(4)) {
    for (const role of ["OPERATOR", "ADMIN"]) {
      const a = await post("/bc/asset/assign/", { bc_id: BM10, user_id: user, asset_id: adv, asset_type: "ADVERTISER", advertiser_role: role });
      console.log("assign", user, role, short(a));
      if (a.code === 0) break;
    }
  }
}
if (mode === "names") {
  const ids = ["7710651979453923336","7710652111758835730","7710628166960152583","7710628173368688647","7700732964849614856", "7700732980628668424", "7700732983497457671", "7700733003055529992", "7700733012341882887"];
  const j = await get(`/advertiser/info/?advertiser_ids=${encodeURIComponent(JSON.stringify(ids))}&fields=${encodeURIComponent(JSON.stringify(["advertiser_id", "name"]))}`);
  console.log(j.code, j.message, JSON.stringify((j.data?.list ?? []).map((a) => [a.advertiser_id, a.name])));
}
if (mode === "rename") {
  const pairs = [["7700732964849614856", "Joseph Carranza 200.0 USD - Agencia"], ["7700732980628668424", "Marcelo Pucurimay Palomino 200.0 USD - Agencia"], ["7700732983497457671", "Robinson José Velasquez graterol 200.0 USD - Agencia"], ["7700733003055529992", "Wilder Remolina 200.0 USD - Agencia"], ["7700733012341882887", "Ximena Jaño 201.0 USD - Agencia"]];
  for (const [id, name] of pairs) console.log(id, short(await post("/advertiser/update/", { advertiser_id: id, name })));
}
if (mode === "assetmembers") {
  const [bc, adv] = process.argv.slice(3);
  const j = await get(`/bc/asset/member/get/?bc_id=${bc}&asset_type=ADVERTISER&asset_id=${adv}&page=1&page_size=20`);
  console.log(j.code, j.message, JSON.stringify((j.data?.list ?? []).map((m) => [m.user_name, m.user_id, m.advertiser_role ?? m.asset_role, m.relation_status])));
  const p = await get(`/bc/asset/get/?bc_id=${bc}&asset_type=ADVERTISER&filtering=${encodeURIComponent(JSON.stringify({ keyword: adv }))}&page=1&page_size=5`);
  console.log("asset", p.code, p.message, JSON.stringify(p.data?.list));
}
if (mode === "shared10") {
  for (const t of ["ADVERTISER"]) for (const own of ["SHARED", "OWNER", undefined]) {
    const f = own ? `&filtering=${encodeURIComponent(JSON.stringify({ relation_type: own }))}` : "";
    const ids = [];
    for (let page = 1; page <= 30; page++) {
      const j = await get(`/bc/asset/get/?bc_id=${BM10}&asset_type=${t}${f}&page=${page}&page_size=50`);
      if (j.code !== 0) { console.log(own, j.code, j.message); break; }
      const l = j.data?.list ?? []; ids.push(...l);
      if (l.length < 50) break;
    }
    console.log(own, ids.length, JSON.stringify(ids.filter((a) => String(a.asset_id).startsWith("77007")).map((a) => [a.asset_id, a.asset_name, a.relation_type, a.relation_status])));
  }
}
if (mode === "partnertest") {
  console.log("partner/get", short(await get(`/bc/partner/get/?bc_id=${BM200}&page=1&page_size=5`)));
  console.log("partner/asset/get", short(await get(`/bc/partner/asset/get/?bc_id=${BM200}&partner_id=${BM10}&asset_type=ADVERTISER&share_type=SHARED&page=1&page_size=5`)));
}
if (mode === "shareadv") {
  const adv = process.argv[3];
  const r = await post("/bc/partner/add/", { bc_id: BM200, partner_id: BM10, asset_type: "ADVERTISER", asset_ids: [adv], advertiser_role: "OPERATOR" });
  console.log("share", short(r));
  console.log("check", short(await get(`/bc/partner/asset/get/?bc_id=${BM200}&partner_id=${BM10}&asset_type=ADVERTISER&share_type=SHARED&page=1&page_size=20`)));
}
if (mode === "assign200") {
  const adv = process.argv[3];
  for (const user of process.argv.slice(4)) console.log("assign200", user, short(await post("/bc/asset/assign/", { bc_id: BM200, user_id: user, asset_id: adv, asset_type: "ADVERTISER", advertiser_role: "OPERATOR" })));
}
if (mode === "rename2") {
  const pairs = [["7700732980628668424", "Marcelo Pucurimay Palomino 200.0 USD - Agencia"], ["7700732983497457671", "Robinson José Velasquez graterol 200.0 USD - Agencia"], ["7700733012341882887", "Ximena Jaño 201.0 USD - Agencia"]];
  for (const [id, name] of pairs) {
    console.log("adv/update", id, short(await post("/advertiser/update/", { advertiser_id: id, name })));
    console.log("bc/adv/update", id, short(await post("/bc/advertiser/update/", { bc_id: BM200, advertiser_id: id, advertiser_name: name })));
  }
}
if (mode === "bcbal") { const j = await get(`/bc/balance/get/?bc_id=${BM200}`); console.log(j.code, j.message, JSON.stringify(j.data)); }
if (mode === "ttaccounts") {
  const all = [];
  for (let page = 1; page <= 10; page++) {
    const j = await get(`/bc/asset/get/?bc_id=${BM200}&asset_type=TT_ACCOUNT&page=${page}&page_size=50`);
    if (j.code !== 0) { console.log(j.code, j.message); break; }
    const l = j.data?.list ?? []; all.push(...l); if (l.length < 50) break;
  }
  console.log(all.length, JSON.stringify(all.map((a) => [a.asset_id, a.asset_name, a.relation_type, a.ownership ?? a.relation_status, a.advertiser_account_type])));
}
if (mode === "audit10") {
  const all = async (bc) => { const out = []; for (let p = 1; p <= 40; p++) { const j = await get(`/bc/asset/get/?bc_id=${bc}&asset_type=ADVERTISER&page=${p}&page_size=50`); const l = j.data?.list ?? []; out.push(...l); if (l.length < 50) break; } return out; };
  const a10 = await all(BM10); const a200 = await all(BM200);
  const own200 = new Set(a200.map((a) => String(a.asset_id)));
  const shared = a10.filter((a) => own200.has(String(a.asset_id)));
  console.log("BM10 assets", a10.length, "BM200 assets", a200.length, "BM200-owned visible in BM10:", shared.length);
  for (const a of shared) {
    const m = await get(`/bc/asset/member/get/?bc_id=${BM10}&asset_type=ADVERTISER&asset_id=${a.asset_id}&page=1&page_size=20`);
    console.log(a.asset_id, a.asset_name, JSON.stringify((m.data?.list ?? []).map((x) => [x.user_name, x.advertiser_role])));
  }
  console.log("sample keys", JSON.stringify(Object.keys(a10[0] ?? {})));
}
if (mode === "audit10b") {
  const out = []; for (let p = 1; p <= 40; p++) { const j = await get(`/bc/asset/get/?bc_id=${BM10}&asset_type=ADVERTISER&page=${p}&page_size=50`); const l = j.data?.list ?? []; out.push(...l); if (l.length < 50) break; }
  const by = {}; for (const a of out) by[a.owner_bc_name] = (by[a.owner_bc_name] ?? 0) + 1;
  console.log(JSON.stringify(by));
  console.log(JSON.stringify(out.filter((a) => !/10\.0 USD Nuevo/.test(a.owner_bc_name)).map((a) => [a.asset_id, a.asset_name, a.owner_bc_name])));
  for (const t of ["SHARED", "SHARED_TO", "SHARED_FROM", "OWN", "OWNER"]) { const j = await get(`/bc/partner/asset/get/?bc_id=${BM200}&partner_id=${BM10}&asset_type=ADVERTISER&share_type=${t}&page=1&page_size=50`); console.log(t, j.code, j.message, j.data?.page_info?.total_number, JSON.stringify((j.data?.list ?? []).map((a) => [a.asset_id, a.asset_name]))); }
}
if (mode === "sharing") {
  const out = [];
  for (let p = 1; p <= 20; p++) { const j = await get(`/bc/partner/asset/get/?bc_id=${BM200}&partner_id=${BM10}&asset_type=ADVERTISER&share_type=SHARING&page=${p}&page_size=50`); if (j.code !== 0) { console.log(j.code, j.message); break; } const l = j.data?.list ?? []; out.push(...l); if (l.length < 50) break; }
  console.log("BM200 -> BM10 sharing:", out.length);
  for (const a of out) {
    const m = await get(`/bc/asset/member/get/?bc_id=${BM10}&asset_type=ADVERTISER&asset_id=${a.asset_id}&page=1&page_size=20`);
    console.log(a.asset_id, a.asset_name, JSON.stringify((m.data?.list ?? []).map((x) => [x.user_name, x.advertiser_role])));
  }
}
if (mode === "advbal") {
  for (const adv of process.argv.slice(3)) {
    const j = await get(`/advertiser/balance/get/?bc_id=${BM200}&page=1&page_size=10&filtering=${encodeURIComponent(JSON.stringify({ keyword: adv }))}`);
    console.log(adv, j.code, j.message, JSON.stringify((j.data?.advertiser_account_list ?? j.data?.list ?? []).map((a) => [a.advertiser_id, a.advertiser_name, a.account_balance ?? a.balance, a.budget, a.budget_cost, a.budget_remaining, a.budget_mode])));
  }
}
if (mode === "unshare") {
  const adv = process.argv[3];
  console.log("unshare", adv, short(await post("/bc/partner/asset/delete/", { bc_id: BM200, partner_id: BM10, asset_type: "ADVERTISER", asset_ids: [adv] })));
}
