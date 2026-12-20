import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { __test } from "../_worker.js";

const src = readFileSync(new URL("../_worker.js", import.meta.url), "utf8");

test("invoice PDF: glass-light banner, red frames, no solid red banner", () => {
  const inv = __test.buildInvoiceData("order", "o1", {
    orderNumber: "SFQ-1", invoiceNumber: "INV-1", currency: "EGP",
    customer: { name: "عميل", phone: "0100", address: "القاهرة" },
    items: [{ title: "كتاب", qty: 2, unitPrice: 50 }],
    subtotal: 100, discount: 10, couponCode: "X", shipping: 0,
    shippingStatus: "price_to_confirm", shippingPriced: false, total: 90,
    paymentMethod: "cod", status: "pending"
  }, null, "c@example.com");
  assert.equal(inv.shippingPriced, false);
  const pdf = Buffer.from(__test.buildInvoicePdf(inv)).toString("latin1");
  assert.match(pdf, /^%PDF-1\.7/);
  assert.ok(pdf.includes("0.996 0.949 0.957 rg"), "tint glass fill present");
  assert.ok(pdf.includes("0.784 0.063 0.180 RG"), "red frame stroke present");
  assert.ok(pdf.includes("[5 4] 0 d"), "dashed stamp frame present");
  assert.ok(!src.includes('ops.push(`${brand} rg'), "solid red banner removed");
});

test("invoice email header: light glass with red frame", () => {
  assert.match(src, /linear-gradient\(135deg,#ffffff,#FEF2F4\)/);
  assert.match(src, /border:1\.5px solid rgba\(200,16,46,0\.45\)/);
});
