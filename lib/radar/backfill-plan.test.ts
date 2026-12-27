import assert from "node:assert/strict";
import test from "node:test";
import { buildOwnerAt, nextBackfillWindow } from "./backfill-plan.ts";
import { coveredDays } from "./stored-campaign-perf.ts";

const base = { from: "2026-11-27", to: "2026-12-26", resyncDays: 3, maxRuns: 5 };

test("sin huecos no hay nada que rellenar", () => {
  const covered = coveredDays(["2026-12-26", "2026-12-23"]);
  assert.equal(nextBackfillWindow({ ...base, from: "2026-12-21", covered }), null);
});

test("toma primero el hueco más reciente y sus corridas lo cubren exacto", () => {
  const covered = coveredDays(["2026-12-26", "2026-12-17", "2026-11-30"]);
  const w = nextBackfillWindow({ ...base, covered })!;
  assert.deepEqual(w, {
    startDate: "2026-12-18",
    endDate: "2026-12-23",
    runDates: ["2026-12-23", "2026-12-20"],
  });
});

test("repetido hasta el final rellena todo, sin afirmar días que no se pidieron", () => {
  const runs = ["2026-12-26", "2026-12-17", "2026-11-30"];
  for (let i = 0; i < 20; i += 1) {
    const w = nextBackfillWindow({ ...base, covered: coveredDays(runs) });
    if (!w) break;
    const claimed = [...coveredDays(w.runDates)].sort();
    assert.equal(claimed[0], w.startDate);
    assert.equal(claimed.at(-1), w.endDate);
    assert.ok(claimed.length <= 15);
    runs.push(...w.runDates);
  }
  assert.equal(nextBackfillWindow({ ...base, covered: coveredDays(runs) }), null);
});

test("el gasto viejo de una cuenta transferida queda con su dueño anterior", () => {
  const ownerAt = buildOwnerAt(
    [
      { advertiserId: "205", statDate: "2026-12-10", hecomClienteId: "joseph" },
      { advertiserId: "205", statDate: "2026-12-04", hecomClienteId: "joseph" },
      { advertiserId: "205", statDate: "2026-12-24", hecomClienteId: "adriano" },
    ],
    new Map([["205", "adriano"], ["200", "adriano"]]),
  );
  assert.equal(ownerAt("205", "2026-12-02"), "joseph");
  assert.equal(ownerAt("205", "2026-12-10"), "joseph");
  assert.equal(ownerAt("205", "2026-12-11"), "adriano");
  assert.equal(ownerAt("205", "2026-12-26"), "adriano");
  assert.equal(ownerAt("200", "2026-12-01"), "adriano");
  assert.equal(ownerAt("999", "2026-12-01"), null);
});
