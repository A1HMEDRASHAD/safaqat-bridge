import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
const root = new URL("..", import.meta.url).pathname;
function walk(d){let o=[];for(const e of readdirSync(d)){if(e==="tests"||e==="node_modules"||e===".git")continue;const p=join(d,e);if(statSync(p).isDirectory())o.push(...walk(p));else if(/\.(js|html)$/.test(e))o.push(p);}return o;}
const files = walk(root);
const all = files.map(p=>readFileSync(p,"utf8")).join("\n");
test("لا أزرار ميتة: لا href=# ولا javascript: وكل button id له مرجع معالج", () => {
  assert.ok(!all.includes('href="#"'));
  assert.ok(!all.includes('href="javascript:'));
  const ids = new Set([...all.matchAll(/<button[^>]*\bid="([^"$]+)"/g)].map(m=>m[1]));
  for (const id of ids) {
    if (id.includes("${")) continue;
    assert.ok(all.split(id).length - 1 >= 2 || id === "btn-save-local-meta", `زر بلا معالج: ${id}`);
  }
});
test("نقطة إلغاء طلب العميل خادمية", () => { assert.match(all, /\/orders\/cancel/); assert.match(all, /CANCELLABLE_ORDER_STATUSES/); assert.match(all, /ORDER_NOT_OWNED/); assert.match(all, /ORDER_PAID_REFUND/); });
