import test from "node:test";import assert from "node:assert/strict";import {readFileSync} from "node:fs";
import {__test} from "../_worker.js";
test("disposable domains blocked incl subdomains, real allowed",()=>{
 assert.equal(__test.isDisposableEmail("x@mailinator.com"),true);
 assert.equal(__test.isDisposableEmail("x@sub.yopmail.com"),true);
 assert.equal(__test.isDisposableEmail("reader@gmail.com"),false);
 assert.equal(__test.isDisposableEmail("reader@safaqatkitabiya.com"),false);
});
test("gmail duplicate identity normalized",()=>{
 assert.equal(__test.normalizeEmailIdentity("A.B+shop@googlemail.com"),"ab@gmail.com");
 assert.equal(__test.normalizeEmailIdentity("a.b@example.com"),"a.b@example.com");
});
test("verified gate + routes + cleanup guard present",()=>{
 const w=readFileSync(new URL("../_worker.js",import.meta.url),"utf8");
 assert.match(w,/email_verified !== true/);
 assert.match(w,/\/auth\/email-check/); assert.match(w,/\/auth\/risk-signal/);
 assert.match(w,/\/admin\/fake-users\/cleanup/); assert.match(w,/DISPOSABLE_EMAIL/);
 assert.match(w,/7 \* 86400000/);
 const rules=readFileSync(new URL("../firestore.rules.draft",import.meta.url),"utf8");
 assert.match(rules,/notDisposableEmail\(\) && request\.resource\.data\.userId/);
});
