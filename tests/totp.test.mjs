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
test("cbor map parse",()=>{const buf=new Uint8Array([0xa2,0x01,0x02,0x03,0x26]);const m=__test.cborParse(buf).value;assert.equal(m.get(1),2);assert.equal(m.get(3),-7);});
test("passkey ES256 signature verify",async()=>{
 const kp=await crypto.subtle.generateKey({name:"ECDSA",namedCurve:"P-256"},true,["sign","verify"]);
 const jwk=await crypto.subtle.exportKey("jwk",kp.publicKey);
 const authData=new Uint8Array(37);authData[32]=1;
 const cdHash=new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode("{}")));
 const data=new Uint8Array(69);data.set(authData);data.set(cdHash,37);
 const raw=new Uint8Array(await crypto.subtle.sign({name:"ECDSA",hash:"SHA-256"},kp.privateKey,data));
 const derInt=v=>{let x=[...v];while(x.length>1&&x[0]===0)x.shift();if(x[0]&0x80)x=[0,...x];return[2,x.length,...x];};
 const body=[...derInt(raw.slice(0,32)),...derInt(raw.slice(32))];
 const der=new Uint8Array([0x30,body.length,...body]);
 assert.equal(await __test.passkeyVerifySignature({alg:-7,x:jwk.x,y:jwk.y},authData,cdHash,der),true);
 assert.equal(await __test.passkeyVerifySignature({alg:-7,x:jwk.x,y:jwk.y},authData,new Uint8Array(32),der),false);
});
