import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const w = readFileSync(new URL("../_worker.js", import.meta.url), "utf8");

test("account delete route is server-side with fresh reauth + confirm word", () => {
  assert.match(w, /p === "\/account\/delete"/);
  assert.match(w, /handleAccountDelete\(request, env, projectId, body, json\)/);
  assert.match(w, /body\?\.confirm \|\| ""\)\.trim\(\) !== "حذف"/);
  assert.match(w, /nowSec - user\.authTime > 600/);
  assert.match(w, /authTime: Number\(payload\.auth_time \|\| 0\)/);
});

test("account delete removes promised data via service account then auth user", () => {
  assert.match(w, /getServiceAccountToken\(env\)/);
  for (const c of ["reviews", "comments", "author_snippets", "support_tickets"]) {
    assert.match(w, new RegExp(`"${c}"`));
  }
  assert.match(w, /subscriptions\/\$\{email\}/);
  assert.match(w, /subscription_devices\/\$\{uid\}/);
  assert.match(w, /deleteRecursive\(`users\/\$\{uid\}`\)/);
  assert.match(w, /accounts:batchDelete/);
  // لا يحذف إلا صاحب التوكن: uid من التوكن لا من الجسم
  const handler = w.slice(w.indexOf("async function handleAccountDelete"), w.indexOf("function isLaunchGatePath"));
  assert.doesNotMatch(handler, /body\?\.uid|body\.uid/);
});
