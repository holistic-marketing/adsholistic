import assert from "node:assert/strict";
import test from "node:test";
import { landingChatPhone, landingChatRow, parseLandingChat } from "./landing-chat.shared.ts";

const valid = {
  leadKey: "3f0c1b52-7a55-4a53-9a5f-1a2b3c4d5e6f",
  name: "  Ana   Ruiz ",
  country: "PE",
  phone: "987 654 321",
  email: "Ana@Tienda.PE",
  message: " Quiero una cuenta ",
};

test("a valid lead is normalized", () => {
  assert.deepEqual(parseLandingChat(valid), {
    ok: true,
    lead: {
      leadKey: valid.leadKey,
      name: "Ana Ruiz",
      phone: "+51987654321",
      email: "ana@tienda.pe",
      message: "Quiero una cuenta",
    },
  });
});

test("a written international prefix wins over the selected country", () => {
  assert.equal(landingChatPhone("+57 300 123 4567", "PE"), "+573001234567");
  assert.equal(landingChatPhone("300 123 4567", "CO"), "+573001234567");
});

test("invalid phones are rejected", () => {
  for (const raw of ["", "123", "llámame 987654321", "987654321 ext 4"]) {
    assert.equal(landingChatPhone(raw, "PE"), null);
  }
  assert.equal(landingChatPhone("987654321", "XX"), null);
});

test("each missing or invalid field is reported", () => {
  assert.deepEqual(parseLandingChat({ ...valid, name: " " }), { ok: false, field: "name" });
  assert.deepEqual(parseLandingChat({ ...valid, phone: "12" }), { ok: false, field: "phone" });
  assert.deepEqual(parseLandingChat({ ...valid, email: "ana@" }), { ok: false, field: "email" });
  assert.deepEqual(parseLandingChat({ ...valid, message: "" }), { ok: false, field: "message" });
  assert.deepEqual(parseLandingChat({ ...valid, message: "a".repeat(1001) }), { ok: false, field: "message" });
  assert.deepEqual(parseLandingChat({ ...valid, leadKey: "x" }), { ok: false, field: null });
  assert.deepEqual(parseLandingChat(null), { ok: false, field: null });
});

test("the CRM row carries the source Hecom recognizes", () => {
  const parsed = parseLandingChat(valid);
  assert.ok(parsed.ok);
  const row = landingChatRow(parsed.lead, "https://www.adsholistic.com/");
  assert.equal(row.proyecto, "adsholistic");
  assert.equal(row.ruta, "chat-adsholistic");
  assert.deepEqual(row.respuestas, [{ pregunta: "Mensaje", respuesta: "Quiero una cuenta" }]);
});
