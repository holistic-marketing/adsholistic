import assert from "node:assert/strict";
import test from "node:test";
import { createHmac } from "node:crypto";
import { cleanEmail, requestEvidence, safePath, parseDrainEvent, outcomeForStatus } from "./events.ts";
import { validDrainSignature } from "./drain.ts";
import { boundedJson, sameOrigin } from "./body.ts";

test("only platform metadata supplies location and IP; sensitive query is excluded", () => {
  const request = new Request("https://example.test/login?token=SECRET&email=private@test.com", { headers: {
    "x-vercel-forwarded-for": "192.0.2.4", "x-real-ip": "198.51.100.2", "x-vercel-ip-city": "Lima", "cookie": "SECRET",
  } });
  assert.equal(requestEvidence(request, false).ip, null);
  assert.equal(requestEvidence(request, true).ip, "192.0.2.4");
  assert.equal(requestEvidence(request, true).city, "Lima");
  assert.equal(requestEvidence(request, true).path, "/login");
  assert.equal(JSON.stringify(requestEvidence(request, true)).includes("SECRET"), false);
  assert.equal(safePath("/p/lo-pagado/short-token?code=123456"), "/p/lo-pagado/[redacted]");
  assert.equal(safePath("/api/public/rastreo/short-token"), "/api/public/rastreo/[redacted]");
  assert.equal(safePath("/api/tracking/short-id/ubicacion"), "/api/tracking/[redacted]/ubicacion");
});

test("edge ingestion allowlists project, environment and safe fields", () => {
  const raw = { id: "event", projectId: "our-project", environment: "production", timestamp: Date.now(), source: "firewall",
    message: "password=SECRET", proxy: { path: "/api/auth/password?token=SECRET", clientIp: "192.0.2.4", wafAction: "deny", statusCode: 403 } };
  const event = parseDrainEvent(raw, "our-project");
  assert.equal(event?.outcome, "rejected");
  assert.equal(event?.ip, "192.0.2.4");
  assert.equal(JSON.stringify(event).includes("SECRET"), false);
  assert.equal(parseDrainEvent(raw, "different-project"), null);
  assert.equal(parseDrainEvent({ ...raw, environment: "preview" }, "our-project"), null);
  assert.equal(parseDrainEvent({ ...raw, proxy: { path: "/api/security/drain" } }, "our-project"), null);
  assert.equal(outcomeForStatus(200), "observed");
  assert.equal(outcomeForStatus(429), "limited");
});

test("email input is bounded and cannot inject log lines", () => {
  assert.equal(cleanEmail(" A@EXAMPLE.COM "), "a@example.com");
  assert.equal(cleanEmail("a@example.com\nforged"), null);
  assert.equal(cleanEmail("x".repeat(255) + "@test.com"), null);
});

test("drain authentication accepts the provider signature and rejects tampering", () => {
  const bytes = Buffer.from("[]");
  const secret = "test-only-secret";
  const signature = createHmac("sha1", secret).update(bytes).digest("hex");
  assert.equal(validDrainSignature(bytes, signature, secret), true);
  assert.equal(validDrainSignature(Buffer.from("[{}]"), signature, secret), false);
  assert.equal(validDrainSignature(bytes, null, secret), false);
  assert.equal(validDrainSignature(bytes, "00", secret), false);
  assert.equal(validDrainSignature(bytes, signature, undefined), false);
});

test("JSON parsing caps streamed payloads and rejects non-object bodies", async () => {
  const request = (body: string) => new Request("https://example.test/api", { method: "POST", body });
  await assert.rejects(boundedJson(request("x".repeat(9000))));
  await assert.rejects(boundedJson(request("null")));
  await assert.rejects(boundedJson(request("[]")));
  assert.deepEqual(await boundedJson(request('{"email":"a@test.com"}')), { email: "a@test.com" });
  assert.equal(sameOrigin(request("{}")), false);
  assert.equal(sameOrigin(new Request("https://example.test/api", { headers: { origin: "https://evil.test" } })), false);
});
