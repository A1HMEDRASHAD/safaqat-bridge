import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { __test } from "../_worker.js";
const src = readFileSync(new URL("../_worker.js", import.meta.url), "utf8");

test("trial: zero invoice issued by email route", () => {
  assert.match(src, /pathname === "\/subscriptions\/trial" && result\.ok/);
  const inv = __test.buildInvoiceData("subscription", "trial_x",
    { kind: "trial", ticketCode: "SFQ-TRIAL-1", packageName: "باقة", total: 0, subtotal: 0, status: "pending_verification", paymentStatus: "unpaid" },
    null, "c@example.com");
  assert.equal(inv.total, 0);
  assert.equal(inv.payment.method, "تجربة مجانية");
  assert.match(inv.payment.status, /مجاني/);
});

test("manual activation: invoice says paid; events attach PDF", () => {
  assert.equal(__test.paymentInfoOf({ status: "activated", paymentStatus: "unpaid", total: 100 }).status, "مدفوع");
  for (const k of ["subscription_activated", "payment_received", "order_confirmed"])
    assert.ok(src.includes(`"${k}"`), k);
  assert.match(src, /includes\(templateKey\)/);
});

test("fallback: account order link in email when PDF fails", () => {
  assert.equal(__test.orderAccountUrl("subscription", "a b"),
    "https://safaqatkitabiya.com/?p=account&order=a%20b&kind=subscription");
  assert.match(src, /sent_without_attachment_link_included/);
  assert.match(src, /تعذر إرفاق PDF/);
});
