import assert from "node:assert/strict";
import test from "node:test";
import { loadWithRetry } from "./load-with-retry.ts";

const delaysMs = [0, 0];

test("un corte breve se recupera solo", async () => {
  let calls = 0;
  const value = await loadWithRetry(async () => {
    calls += 1;
    if (calls < 3) throw new TypeError("Failed to fetch");
    return 3.497;
  }, { delaysMs });
  assert.equal(value, 3.497);
  assert.equal(calls, 3);
});

test("si nunca responde, lanza el último error", async () => {
  let calls = 0;
  await assert.rejects(
    loadWithRetry(async () => { calls += 1; throw new Error(`falla ${calls}`); }, { delaysMs }),
    /falla 3/,
  );
});

test("no repite lo que no se arregla repitiendo", async () => {
  let calls = 0;
  await assert.rejects(
    loadWithRetry(async () => { calls += 1; throw new Error("401"); }, { delaysMs, shouldRetry: () => false }),
  );
  assert.equal(calls, 1);
});
