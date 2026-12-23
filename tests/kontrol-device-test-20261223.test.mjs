// حارس حالة/اختبار أجهزة الكنترول في الجسر.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const worker = readFileSync(new URL("../_worker.js", import.meta.url), "utf8");

test("device status and self-test routes exist, staff-only, no token leak", () => {
  assert.match(worker, /pathname === "\/kontrol\/devices" && request\.method === "GET"/);
  assert.match(worker, /pathname === "\/kontrol\/devices\/test" && request\.method === "POST"/);
  assert.match(worker, /onlyEmail: user\.email/);
  assert.match(worker, /lastPushStatus/);
  const statusBlock = worker.slice(worker.indexOf('"/kontrol/devices" && request.method === "GET"'),
    worker.indexOf('"/kontrol/devices/test"'));
  assert.doesNotMatch(statusBlock, /token: d\.token|d\.token,/);
});
