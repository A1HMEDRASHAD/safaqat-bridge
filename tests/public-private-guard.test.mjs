import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const src = readFileSync(new URL("../_worker.js", import.meta.url), "utf8");
test("private R2 objects are never public candidates", () => {
  assert.ok(src.includes('bare.startsWith("private/")'));
  assert.ok(src.includes('bare.startsWith("protected/")'));
});
test("CORS github.io limited to house account", () => {
  assert.ok(src.includes('origin === "https://a1hmedrashad.github.io"'));
  assert.ok(!src.includes("[a-z0-9-]+\\.github\\.io"));
});
test("free means explicit flag only", () => {
  assert.ok(src.includes("isFree: b.isFree === true,"));
});
