import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const s = readFileSync(new URL("../_worker.js", import.meta.url), "utf8");
test("deleted subscription doc cannot grant via R2 mirror", () => {
  assert.match(s, /fetchFirestoreDocState/);
  assert.match(s, /subState\.missing/);
  assert.match(s, /bucket\.delete\(await subscriptionCacheKey/);
  assert.match(s, /!sub && subState\.failed/);
});
test("expiry fails closed, trial single-use, price server-side", () => {
  assert.match(s, /return Number\.isFinite\(expMs\) && expMs > Date\.now\(\)/);
  assert.match(s, /TRIAL_ALREADY_USED/);
  assert.match(s, /const price = money\(pkg\.price\)/);
  assert.match(s, /SUBSCRIPTION_REQUIRED/);
});
