import assert from "node:assert/strict";
import test from "node:test";
import {
  parseTikTokMaxTransferOutCents,
  TikTokTransferOutCappedError,
} from "./transfer-out-cap.ts";

const DELIVERING =
  "Your account is currently delivering ads. In order to ensure the normal delivery of these ads, some of your balance cannot be transferred out. The maximum amount you can transfer out is 15.07000 USD. If you want to transfer out all of your balance, you need to pause advertising for 3 hours.";

test("lee el máximo transferible del error 40002 de TikTok", () => {
  assert.equal(parseTikTokMaxTransferOutCents(DELIVERING), 1507);
});

test("redondea hacia abajo y acepta separador de miles", () => {
  assert.equal(
    parseTikTokMaxTransferOutCents("The maximum amount you can transfer out is 1,234.5699 USD."),
    123456,
  );
  assert.equal(
    parseTikTokMaxTransferOutCents("The maximum amount you can transfer out is 0.00000 USD."),
    0,
  );
});

test("ignora otros errores de TikTok", () => {
  assert.equal(parseTikTokMaxTransferOutCents("Invalid param"), null);
  assert.equal(parseTikTokMaxTransferOutCents(""), null);
});

test("el mensaje para el cliente dice cuánto se puede sacar", () => {
  assert.match(new TikTokTransferOutCappedError(1507).message, /15\.07 USD/);
  assert.match(new TikTokTransferOutCappedError(0).message, /pausa sus anuncios 3 horas/i);
});
