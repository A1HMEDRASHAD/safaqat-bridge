import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { __test } from "../_worker.js";

const src = readFileSync(new URL("../_worker.js", import.meta.url), "utf8");

test("invoice PDF: Gemini Neon-high spec — navy/burgundy, light table, burgundy total", () => {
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
  assert.ok(pdf.includes("0.969 0.976 0.988 rg"), "light #F7F9FC fill present");
  assert.ok(pdf.includes("/Stamp") && pdf.includes("/FullLogo"), "full logo + approved stamp embedded");
  assert.ok(pdf.includes("/GSWatermark") && pdf.includes("/GSStamp"), "transparent watermark + stamp layers (anti-forgery)");
  assert.ok(src.includes("safaqat-full-logo.jpg") && src.includes("safaqat-stamp.jpg"), "email uses full logo + stamp");
  assert.ok(!pdf.includes("0.784 0.063 0.180 rg"), "no solid bright-red fill");
  assert.ok(!src.includes('ops.push(`${brand} rg'), "solid red banner removed");
});

test("invoice email header: light glass with red frame", () => {
  assert.match(src, /linear-gradient\(135deg,#ffffff,#FEF2F4\)/);
  assert.match(src, /border:1\.5px solid rgba\(200,16,46,0\.45\)/);
});
