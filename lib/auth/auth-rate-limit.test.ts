import assert from "node:assert/strict";
import test from "node:test";
import { evaluateAuthRateLimit, authRateLimitResponse } from "./auth-rate-limit.ts";

const rules = [{ key: "test", max: 10, windowSeconds: 60 }];

test("only explicit zero allows authentication", async () => {
  assert.equal(authRateLimitResponse(await evaluateAuthRateLimit(rules, async () => 0)), null);
});

test("database exceptions and malformed results fail closed with retryable 503", async () => {
  for (const value of [null, undefined, "0", false, NaN, -1, 0.5, Infinity]) {
    const response = authRateLimitResponse(await evaluateAuthRateLimit(rules, async () => value));
    assert.equal(response?.status, 503);
    assert.equal(response?.headers.get("Retry-After"), "60");
    assert.equal(response?.headers.get("Cache-Control"), "no-store");
  }
  assert.equal(authRateLimitResponse(await evaluateAuthRateLimit(rules, async () => {
    throw new Error("database unavailable");
  }))?.status, 503);
  assert.equal(authRateLimitResponse(await evaluateAuthRateLimit([], async () => 0))?.status, 503);
});

test("the strictest counter wins and a failed counter never allows access", async () => {
  const multiple = [...rules, { ...rules[0], key: "email" }];
  const response = authRateLimitResponse(await evaluateAuthRateLimit(multiple, async (rule) => rule.key === "email" ? 120 : 10));
  assert.equal(response?.status, 429);
  assert.equal(response?.headers.get("Retry-After"), "120");
  assert.equal(authRateLimitResponse(await evaluateAuthRateLimit(multiple, async (rule) => rule.key === "email" ? null : 0))?.status, 503);
});
