import test from "node:test"; import assert from "node:assert"; import fs from "node:fs";
const s=fs.readFileSync(new URL("../_worker.js",import.meta.url),"utf8");
test("assistant audience/surface keys + server gate",()=>{
 for(const k of ["public","accounts","authors","employees"]) assert.ok(s.includes(`assistant.audience.${k}`),k);
 for(const k of ["store","app","landing","kontrol"]) assert.ok(s.includes(`assistant.surface.${k}`),k);
 assert.ok(s.includes('"/assistant/access"')); assert.ok(s.includes("assistantAccess(flags, authUser"));
 assert.ok(s.includes("authors_private")); });
