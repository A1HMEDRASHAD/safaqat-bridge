import test from "node:test"; import assert from "node:assert"; import fs from "node:fs";
const s=fs.readFileSync(new URL("../_worker.js",import.meta.url),"utf8");
test("wide helpful scope, no canned refusal",()=>{
 for(const x of ["الأسئلة العامة والمعرفية","المحادثة الودودة","لا تقل «خارج نطاقي/صلاحيتي»","بديلاً مسموحاً","بيانات مستخدم آخر","زر تأكيد المستخدم","محادثة سابقة"]) assert.ok(s.includes(x),x);
 assert.ok(!s.includes("أجب بالعربية باختصار عن كتب الدار وفئاتها وكتّابها واشتراك VIP"));
 assert.ok(s.includes("aiChatRateLimit")); assert.ok(s.includes("assistantAccess(flags")); });
test("feature toggle developer-only server-side + audit",()=>{
 assert.ok(s.includes("مفاتيح الميزات للمطور فقط (features.toggle)"));
 assert.ok(s.includes('writeAuditLog(env, projectId, user, "features.toggle"')); });
