import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { __test } from "../_worker.js";
const src = readFileSync(new URL("../_worker.js", import.meta.url), "utf8");

// رقم أحمد الحقيقي من فاتورة البريد يبقى هو نفسه في كل مسار
test("stored invoice number is canonical everywhere", () => {
  const order = { orderNumber: "SFQ-20261223-AAAAAAAAAA", invoiceNumber: "INV-20261223-B2572D5D1C", createdAt: "2026-12-23T10:00:00.000Z" };
  assert.equal(__test.invoiceNumberOf(order, "ord_x1"), "INV-20261223-B2572D5D1C");
  const inv = __test.buildInvoiceData("order", "ord_x1", { ...order, total: 100, items: [{ title: "يمنستان", qty: 1, unitPrice: 100 }] }, null, "a@example.com");
  assert.equal(inv.number, "INV-20261223-B2572D5D1C");
});

// إنشاء الطلب/الاشتراك يرجع رقم الفاتورة للمتجر فورًا، والتجربة لها رقم
test("create responses carry invoiceNumber", () => {
  assert.ok(src.includes("invoiceNumber: payload.invoiceNumber, items, subtotal"));
  assert.ok(src.includes("invoiceNumber: payload.invoiceNumber, packageId"));
  assert.ok(src.includes('ticketCode: newOrderNumber("SFQ-TRIAL"), invoiceNumber: newOrderNumber("INV")'));
  // المكرر يرجع الرقم المخزّن نفسه لا رقمًا جديدًا
  assert.ok(src.includes("invoiceNumber: prev ? invoiceNumberOf(prev, orderId)"));
  assert.ok(src.includes("invoiceNumber: invoiceNumberOf(prev, earlyOrderId)"));
});

// قديم بلا رقم: اشتقاق حتمي مطابق لوحدة المتجر/الكنترول
test("legacy derivation is deterministic", () => {
  const a = __test.invoiceNumberOf({ orderNumber: "SFQ-1", createdAt: "2026-12-20T08:00:00.000Z" }, "ord_old");
  assert.match(a, /^INV-20261220-[0-9A-F]{8}$/);
  assert.equal(a, __test.invoiceNumberOf({ orderNumber: "SFQ-1", invoiceNumber: "SFQ-1", createdAt: "2026-12-20T08:00:00.000Z" }, "ord_old"));
});
