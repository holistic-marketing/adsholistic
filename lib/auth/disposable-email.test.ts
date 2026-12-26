import assert from "node:assert/strict";
import test from "node:test";
import { isDisposableEmail } from "./disposable-email.ts";

test("bloquea los dominios del ataque, sus subdominios y los que no existen", () => {
  for (const email of [
    "vrf1@outlook-com.icu", "X@MAILTO.PLUS", "a@sub.mailinator.com", "a@example.com",
    "ah33@tmp1", "sin-arroba", "a@", "a@guerrillamailblock.com",
  ]) assert.equal(isDisposableEmail(email), true, email);
});

test("deja pasar correos normales, aunque se parezcan", () => {
  for (const email of [
    "cliente@gmail.com", "ventas@outlook.com", "x@hotmail.com", "a@unmsm.edu.pe",
    "a@mitienda.pe", "a@notmailinator.com", "a@example.com.pe",
  ]) assert.equal(isDisposableEmail(email), false, email);
});
