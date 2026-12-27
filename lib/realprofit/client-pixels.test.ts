import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { COD_PIXEL_EVENT_DEFS, isShopifyPartner } from "../integrations/tiktok/pixel-events.shared.ts";

type Row = Record<string, unknown>;

/** Corre importClientPixels con TikTok y las bases simuladas; devuelve lo que guardó. */
async function runImport(input: {
  accounts: Array<{ externalAccountId: string; status: string }>;
  tiktok: Record<string, Array<{ pixelId: string; partner?: string }>>;
  stored?: Row[];
  previousOwners?: string[];
}) {
  const inserted: Row[] = [];
  const updated: Row[] = [];
  const query = (table: string) => {
    let update: Row | null = null;
    const result = () => {
      if (update) return { error: null };
      if (table === "tiktok_spend_snapshots") return { data: (input.previousOwners ?? []).map((id) => ({ advertiser_id: id })), error: null };
      if (table === "ad_accounts") return { data: input.accounts.map((a) => ({ external_account_id: a.externalAccountId, organization_id: "org" })), error: null };
      return { data: input.stored ?? [], error: null };
    };
    const q: Record<string, unknown> = {
      insert: async (row: Row) => { inserted.push(row); return { error: null }; },
      update: (row: Row) => { update = row; updated.push(row); return q; },
      then: (resolve: (v: unknown) => void) => resolve(result()),
    };
    for (const m of ["select", "in", "neq", "limit", "eq"]) q[m] = () => q;
    return q;
  };
  const deps: Record<string, unknown> = {
    "server-only": {},
    "@/lib/hecom/ad-accounts.server": { getHecomClienteAdAccountsOverview: async () => ({ accounts: input.accounts }) },
    "@/lib/hecom/supabase.server": { createHecomAdminClient: () => ({ from: query }) },
    "@/lib/supabase/admin": { createAdminClient: () => ({ from: query }) },
    "@/lib/radar/job-runs.server": {
      forEachUntil: async (items: string[], _c: number, _d: number, fn: (id: string) => Promise<void>) => {
        for (const id of items) await fn(id);
        return [];
      },
    },
    "@/lib/integrations/tiktok/pixel.server": {
      listTikTokPixels: async ({ advertiserId }: { advertiserId: string }) => {
        if (!input.tiktok[advertiserId]) throw new Error("rechazada");
        return {
          pixels: input.tiktok[advertiserId].map((p) => ({
            pixelId: p.pixelId, pixelCode: `C${p.pixelId}`, pixelName: "", pixelCategory: null, raw: { partner_name: p.partner },
          })),
        };
      },
    },
  };
  const exports: { importClientPixels?: (id: string) => Promise<void> } = {};
  const { outputText } = ts.transpileModule(readFileSync(new URL("./client-pixels.server.ts", import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  runInNewContext(outputText, { exports, Date, Set, Map, Error, console: { warn() {} }, require: (n: string) => deps[n] });
  await exports.importClientPixels!("yo");
  return { inserted, updated };
}

test("importa los píxeles creados fuera, aunque TikTok rechace otra cuenta", async () => {
  const { inserted } = await runImport({
    accounts: [
      { externalAccountId: "mala", status: "active" },
      { externalAccountId: "1", status: "active" },
      { externalAccountId: "2", status: "disabled" },
    ],
    tiktok: { "1": [{ pixelId: "10", partner: "SHOPIFY" }], "2": [{ pixelId: "20" }] },
  });
  assert.deepEqual(inserted.map((r) => r.pixel_id), ["10"]);
  assert.equal((inserted[0]!.metadata as Row).partner_name, "SHOPIFY");
  assert.equal(inserted[0]!.hecom_cliente_id, "yo");
});

test("no toma píxeles de otro cliente ni de una cuenta que antes fue de otro", async () => {
  const { inserted, updated } = await runImport({
    accounts: [{ externalAccountId: "1", status: "active" }, { externalAccountId: "205", status: "active" }],
    tiktok: { "1": [{ pixelId: "ajeno" }], "205": [{ pixelId: "del-anterior" }] },
    stored: [{ id: "x", pixel_id: "ajeno", advertiser_id: "9", hecom_cliente_id: "otro" }],
    previousOwners: ["205"],
  });
  assert.equal(inserted.length + updated.length, 0);
});

test("un píxel ya guardado conserva su estado y sus datos", async () => {
  const { inserted, updated } = await runImport({
    accounts: [{ externalAccountId: "1", status: "active" }],
    tiktok: { "1": [{ pixelId: "10", partner: "SHOPIFY" }] },
    stored: [{ id: "x", pixel_id: "10", advertiser_id: "1", hecom_cliente_id: "yo", metadata: { bc_id: "b" } }],
  });
  assert.equal(inserted.length, 0);
  assert.deepEqual(Object.keys(updated[0]!).sort(), ["metadata", "updated_at"]);
  assert.equal(JSON.stringify(updated[0]!.metadata), JSON.stringify({ bc_id: "b", partner_name: "SHOPIFY" }));
});

test("ningún evento se dispara con cualquier visita", () => {
  for (const visit of ["https://t.com/", "https://t.com/products/x", "https://t.com/collections/y"]) {
    const fired = COD_PIXEL_EVENT_DEFS.filter((d) => visit.includes(d.urlContains)).map((d) => d.name);
    assert.ok(!fired.includes("CompletePayment") && !fired.includes("InitiateCheckout"), visit);
  }
  assert.equal(isShopifyPartner("SHOPIFY"), true);
  assert.equal(isShopifyPartner(null), false);
});
