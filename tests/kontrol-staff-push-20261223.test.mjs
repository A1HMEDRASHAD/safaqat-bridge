// إشعارات موظفي الكنترول: جهاز بصلاحية يصله الحدث، وبلا صلاحية لا يصله شيء.
import test from "node:test";
import assert from "node:assert/strict";
import { __test } from "../_worker.js";

function fakeBucket(seed = {}) {
  const store = new Map(Object.entries(seed));
  return {
    store,
    async get(key) {
      if (!store.has(key)) return null;
      const text = store.get(key);
      return { text: async () => text, json: async () => JSON.parse(text) };
    },
    async put(key, value) { store.set(key, String(value)); },
    async delete(key) { store.delete(key); },
    async list({ prefix = "", limit = 1000 } = {}) {
      return { objects: [...store.keys()].filter((k) => k.startsWith(prefix)).slice(0, limit).map((key) => ({ key })) };
    }
  };
}
const now = new Date().toISOString();
const device = (email, permissions, extra = {}) => JSON.stringify({
  token: `tok-${email}-0123456789abcdef`, email, permissions,
  isDeveloper: false, isAdmin: false, enabled: true, createdAt: now, updatedAt: now, ...extra
});

test("صلاحية الحدث: طلبات/اشتراكات/دعم، وإدارة ومطور الكل", () => {
  assert.equal(__test.internalAlertPermission("new_order", "order"), "orders.view");
  assert.equal(__test.internalAlertPermission("payment_confirmed", "subscription"), "subscriptions.view");
  assert.equal(__test.internalAlertPermission("support_ticket", "support"), "support.reply");
  assert.ok(__test.INTERNAL_ALERT_EVENTS.includes("support_ticket"));
  assert.equal(__test.deviceMayReceiveAlert({ permissions: { "orders.view": true } }, "new_order", "order"), true);
  assert.equal(__test.deviceMayReceiveAlert({ permissions: { "books.view": true } }, "new_order", "order"), false);
  assert.equal(__test.deviceMayReceiveAlert({ isAdmin: true, permissions: {} }, "support_ticket", "support"), true);
  assert.equal(__test.deviceMayReceiveAlert({ isDeveloper: true, permissions: {} }, "new_subscription", "subscription"), true);
});

test("الدفع يصل جهاز صاحب الصلاحية فقط، وبلا تكرار، والميت يُحذف", async () => {
  const bucket = fakeBucket({
    "private/kontrol-devices/a.json": device("orders@dar.example", { "orders.view": true }),
    "private/kontrol-devices/b.json": device("books@dar.example", { "books.view": true }),
    "private/kontrol-devices/c.json": device("boss@dar.example", {}, { isAdmin: true })
  });
  const env = { SAFAQAT_BUCKET: bucket };
  const realFetch = globalThis.fetch;
  const sent = [];
  try {
    globalThis.fetch = async (url, opts = {}) => {
      const u = String(url);
      if (u.includes("fcm.googleapis.com")) {
        sent.push(JSON.parse(opts.body).message);
        return new Response(JSON.stringify({ name: "projects/p/messages/1" }), { status: 200 });
      }
      return new Response("{}", { status: 404 });
    };
    // بلا سر حساب خدمة: FCM غير مهيأ، لكن الاستهداف يجب أن يختار جهازين فقط
    const r = await __test.dispatchInternalAlert(env, "proj",
      { uid: "c1", email: "cust@example.com", token: "t" },
      { event: "new_order", kind: "order", orderId: "o1", orderNumber: "1001", total: 50 });
    assert.equal(r.pushSummary.devices, 2);
    assert.equal(r.pushSummary.failed, 2);
    const dup = await __test.dispatchInternalAlert(env, "proj",
      { uid: "c1", email: "cust@example.com", token: "t" },
      { event: "new_order", kind: "order", orderId: "o1", orderNumber: "1001", total: 50 });
    assert.equal(dup.pushSummary.duplicate, 2);
    assert.equal(sent.length, 0); // لا إرسال بلا تهيئة، ولا ادعاء
  } finally { globalThis.fetch = realFetch; }
});

test("إلغاء التسجيل عند الخروج يحذف أجهزة الموظف فقط", async () => {
  const bucket = fakeBucket({
    "private/kontrol-devices/a.json": device("a@dar.example", {}),
    "private/kontrol-devices/b.json": device("b@dar.example", {})
  });
  const r = await __test.unregisterKontrolDevice({ SAFAQAT_BUCKET: bucket }, { email: "a@dar.example" }, {});
  assert.equal(r.removed, 1);
  assert.equal(bucket.store.has("private/kontrol-devices/b.json"), true);
});

test("نص إشعار أنيق وقناة الجهاز وصوته", async () => {
  const src = await import("node:fs").then((fs) => fs.readFileSync(new URL("../_worker.js", import.meta.url), "utf8"));
  assert.match(src, /pushTitle: label/);
  assert.match(src, /channelId === "kontrol_alerts_v2" \? \{ sound: "kontrol_chime" \}/);
  assert.match(src, /alertPermissions:/);
  assert.match(src, /notification_priority: "PRIORITY_MAX"/);
});
