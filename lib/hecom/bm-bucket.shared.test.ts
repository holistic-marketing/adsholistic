import assert from "node:assert/strict";
import test from "node:test";
import { isHecomAccountHiddenForCliente } from "./bm-bucket.shared.ts";

const JAIR = "c3ff2542-c90d-411e-9483-5bcf3afb5b19";
const ABEL = "673ac838-ce18-4074-a7a7-63407c72c80a";

test("solo la 207 antigua se oculta y solo para Jair", () => {
  const account = { advertiserId: "7711757169917689874", bmBucket: "200" };
  assert.equal(isHecomAccountHiddenForCliente(JAIR, account), true);
  assert.equal(isHecomAccountHiddenForCliente("otro-cliente", account), false);
});

test("Jair conserva visibles sus otras 14 cuentas", () => {
  for (const advertiserId of ["7723684407991025682", "7723684599301292040", "7723685278858248200", "7723686363610267668"]) {
    assert.equal(isHecomAccountHiddenForCliente(JAIR, { advertiserId, bmBucket: "200" }), false);
  }
  for (const advertiserId of ["7675775927112138760", "7667304279987896340", "7663329128477179911", "7663326268934471687", "7694858464812023826", "7694858142110515220", "7711757147616362504", "7695785980703506453", "7695786517083766805", "7695787143034912788"]) {
    assert.equal(isHecomAccountHiddenForCliente(JAIR, { advertiserId, bmBucket: "200" }), false);
    assert.equal(isHecomAccountHiddenForCliente("otro-cliente", { advertiserId, bmBucket: "200" }), false);
  }
});

test("la regla por BM de Abel sigue igual", () => {
  assert.equal(isHecomAccountHiddenForCliente(ABEL, { advertiserId: "1", bmBucket: "30" }), true);
  assert.equal(isHecomAccountHiddenForCliente(ABEL, { advertiserId: "1", bmBucket: "300" }), false);
});
