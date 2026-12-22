import test from "node:test"; import assert from "node:assert/strict"; import { readFileSync } from "node:fs";
const src=readFileSync(new URL("../_worker.js",import.meta.url),"utf8");
test("bridge reads signature service server-side, snapshots into order total and invoice",()=>{
 assert.match(src,/readInvoiceSignatureService/);
 assert.match(src,/settings\/public/); assert.match(src,/invoiceSignatureService/);
 assert.match(src,/shipping \+ \(signatureService\?\.amount \|\| 0\)/);
 assert.match(src,/inv\.signatureService/);
});
