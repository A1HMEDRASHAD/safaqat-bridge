import test from "node:test";import assert from "node:assert/strict";
import {__test} from "../_worker.js";
test("RFC6238 vector",async()=>{
 // secret ASCII 12345678901234567890 base32
 const secret="GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
 assert.equal(await __test.totpCode(secret,59000),"287082");
 assert.equal(await __test.totpVerifyCode(secret,"287082",59000),true);
 assert.equal(await __test.totpVerifyCode(secret,"000000",59000),false);
});
test("base32 roundtrip",()=>{const b=new Uint8Array([1,2,3,250,99]);assert.deepEqual([...__test.totpBase32Decode(__test.totpBase32Encode(b))],[...b]);});
