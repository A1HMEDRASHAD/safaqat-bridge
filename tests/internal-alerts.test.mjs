// اختبارات التنبيهات الداخلية + تحكم بيئة البريد + حصص لكل مزود.
// تشغيل: node --test tests/internal-alerts.test.mjs (بلا أي مفتاح حقيقي،
// ولا إرسال لأي عميل: fetch كله محاكاة محلية)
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
      return {
        objects: [...store.keys()].filter((k) => k.startsWith(prefix)).slice(0, limit)
          .map((key) => ({ key }))
      };
    }
  };
}

const actor = { uid: "cust1", email: "cust@example.com", token: "fake-token" };

test("بيئة البريد: اختيار مزود ومفتاح إيقاف وحدود تتقدم على البطاقة", async () => {
  assert.deepEqual(__test.emailEnvConfig({ EMAIL_PROVIDER: "brevo", EMAIL_ENABLED: "false", EMAIL_DAILY_LIMIT: "5" }),
    { provider: "brevo", enabled: false, dailyLimit: 5, monthlyLimit: 0 });
  assert.equal(__test.emailEnvConfig({ EMAIL_PROVIDER: "none" }).provider, "none");
  assert.equal(__test.emailEnvConfig({ EMAIL_PROVIDER: "bogus" }).provider, null);

  const bucket = fakeBucket();
  const env = { SAFAQAT_BUCKET: bucket, RESEND_API_KEY: "r-key", BREVO_API_KEY: "b-key", EMAIL_PROVIDER: "brevo" };
  const pc = await __test.loadProviderConfig(env);
  const avail = __test.emailProviderAvailability(env, pc);
  assert.deepEqual(__test.emailProviderOrder(null, pc, avail, env), ["brevo"]); // البيئة تلزم وحدها
  assert.deepEqual(__test.emailProviderOrder(null, pc, avail, { ...env, EMAIL_PROVIDER: "auto" }),
    ["resend", "brevo"]);
  assert.deepEqual(__test.emailProviderOrder(null, pc, avail, { ...env, EMAIL_ENABLED: "false" }), []);

  const realFetch = globalThis.fetch;
  let fetched = false;
  try {
    globalThis.fetch = async () => { fetched = true; return new Response("{}", { status: 200 }); };
    const off = await __test.dispatchNotificationEmail(
      { ...env, EMAIL_ENABLED: "false" }, null,
      { to: "staff@example.com", subject: "s", body: "b" }, pc);
    assert.equal(off.status, "queued_provider");
    assert.equal(off.error, "email_disabled");
    assert.equal(fetched, false); // إيقاف صريح: لا محاولة ولا ادعاء
  } finally { globalThis.fetch = realFetch; }
});

test("حصص لكل مزود: نفاد Brevo لا يوقف Resend في auto، والعدّاد منفصل", async () => {
  const bucket = fakeBucket();
  const day = new Date().toISOString().slice(0, 10);
  await bucket.put("private/settings/email-usage.json", JSON.stringify({
    day, month: day.slice(0, 7), dayCount: 300, monthCount: 300,
    providers: {
      brevo: { day, month: day.slice(0, 7), dayCount: 300, monthCount: 300 },
      resend: { day, month: day.slice(0, 7), dayCount: 0, monthCount: 0 }
    }
  }));
  const env = { SAFAQAT_BUCKET: bucket, RESEND_API_KEY: "r-key", BREVO_API_KEY: "b-key" };
  const pc = await __test.loadProviderConfig(env);
  assert.equal((await __test.emailUsageState(env, pc, "brevo")).exhausted, true);
  assert.equal((await __test.emailUsageState(env, pc, "resend")).exhausted, false);
  assert.equal((await __test.emailUsageState(env, pc, "mailjet")).dailyLimit, 200);

  const realFetch = globalThis.fetch;
  const urls = [];
  try {
    globalThis.fetch = async (url) => {
      urls.push(String(url));
      return new Response(JSON.stringify({ id: "resend-1" }), { status: 200 });
    };
    const out = await __test.dispatchNotificationEmail(env, null,
      { to: "staff@example.com", subject: "s", body: "b" }, pc);
    assert.equal(out.status, "sent");
    assert.equal(out.provider, "resend");
    assert.deepEqual(urls, ["https://api.resend.com/emails"]);
    const usage = JSON.parse(bucket.store.get("private/settings/email-usage.json"));
    assert.equal(usage.providers.resend.dayCount, 1);
    assert.equal(usage.providers.brevo.dayCount, 300);
  } finally { globalThis.fetch = realFetch; }
});

test("مستلمو التنبيهات: تنقية وتكرار وأحداث، وافتراضي إدارة+مطور", async () => {
  const { recipients, dropped } = __test.sanitizeInternalAlertRecipients([
    { email: "Staff@Example.com", name: "موظف", events: { new_order: true } },
    { email: "staff@example.com" },
    { email: "not-an-email" },
    { email: "off@example.com", enabled: false }
  ]);
  assert.equal(recipients.length, 2);
  assert.equal(dropped, 2);
  assert.equal(recipients[0].email, "staff@example.com");
  assert.deepEqual(recipients[0].events,
    { new_order: true, payment_confirmed: false, new_subscription: false, support_ticket: false });
  assert.equal(recipients[1].enabled, false);
  assert.deepEqual(recipients[1].events,
    { new_order: true, payment_confirmed: true, new_subscription: true, support_ticket: true });

  const bucket = fakeBucket();
  const loaded = await __test.loadInternalAlertRecipients({ SAFAQAT_BUCKET: bucket });
  assert.equal(loaded.source, "default");
  assert.deepEqual(loaded.recipients.map((r) => r.email),
    ["safaqatkitabiya@gmail.com", "rawialshamal@gmail.com"]);
});

test("تنبيه داخلي بلا مزود: إشعار كنترول + طابور صادق + منع تكرار + إعادة من السجل", async () => {
  const bucket = fakeBucket();
  await bucket.put("private/settings/internal-alert-recipients.json", JSON.stringify({
    recipients: [{ email: "staff@example.com", name: "موظف الطلبات", enabled: true,
      events: { new_order: true, payment_confirmed: true, new_subscription: false } }],
    updatedBy: "dev@example.com", updatedAt: new Date().toISOString()
  }));
  const env = { SAFAQAT_BUCKET: bucket };
  const realFetch = globalThis.fetch;
  const firestoreWrites = [];
  try {
    // Firestore محاكاة: مرآة admin_alerts/notification_log فقط
    globalThis.fetch = async (url, opts) => {
      firestoreWrites.push(String(url));
      return new Response(JSON.stringify({ name: "projects/x/databases/(default)/documents/a/b" }), { status: 200 });
    };
    const data = {
      event: "new_order", kind: "order", orderId: "ord1", orderNumber: "SFQ-100",
      total: 250, currency: "EGP", itemsCount: 2, status: "pending", paymentStatus: "unpaid"
    };
    const first = await __test.dispatchInternalAlert(env, "proj", actor, data);
    assert.equal(first.ok, true);
    assert.equal(first.summary.queued_provider, 1); // بلا مزود: طابور لا ادعاء
    assert.equal(first.summary.sent, 0);
    assert.ok(first.alertId);
    const alertKey = [...bucket.store.keys()].find((k) => k.startsWith("private/internal-alerts/alerts/"));
    const alert = JSON.parse(bucket.store.get(alertKey));
    assert.equal(alert.resolved, false);
    assert.equal(alert.orderNumber, "SFQ-100");
    assert.match(alert.kontrolUrl, /kontrol\.safaqatkitabiya\.com\/\?view=orders&focus=ord1/);
    const logKey = [...bucket.store.keys()].find((k) => k.startsWith("private/internal-alerts/log/"));
    const log = JSON.parse(bucket.store.get(logKey));
    assert.equal(log.status, "queued_provider");
    assert.equal(log.error, "email_provider_not_configured");
    assert.ok(!JSON.stringify(log).includes("cust@example.com")); // بيانات لازمة فقط
    assert.ok(firestoreWrites.some((u) => u.includes("admin_alerts")));

    const dup = await __test.dispatchInternalAlert(env, "proj", actor, data);
    assert.equal(dup.summary.duplicate, 1);
    assert.equal([...bucket.store.keys()].filter((k) => k.startsWith("private/internal-alerts/log/")).length, 1);

    // اشتراك: المستلم غير مشترك في الحدث، لكن إشعار الكنترول يظهر
    const sub = await __test.dispatchInternalAlert(env, "proj", actor, {
      event: "new_subscription", kind: "subscription", orderId: "sub1",
      orderNumber: "SFQ-SUB-1", total: 99, packageName: "شهر", durationDays: 30
    });
    assert.equal(sub.summary.recipients, 0);
    assert.ok(sub.alertId);

    // إعادة المحاولة من السجل بعد تهيئة مزود (محاكاة Resend)
    const env2 = { SAFAQAT_BUCKET: bucket, RESEND_API_KEY: "r-key" };
    const mailUrls = [];
    globalThis.fetch = async (url) => {
      if (String(url).includes("api.resend.com")) {
        mailUrls.push(String(url));
        return new Response(JSON.stringify({ id: "m1" }), { status: 200 });
      }
      return new Response(JSON.stringify({ name: "projects/x/databases/(default)/documents/a/b" }), { status: 200 });
    };
    const retry = await __test.retryInternalAlertLog(env2, "proj", actor, log.id);
    assert.equal(retry.status, "sent");
    assert.equal(mailUrls.length, 1);
    const after = JSON.parse(bucket.store.get(logKey));
    assert.equal(after.status, "sent");
    assert.equal(after.attempts, 2);
    const retryAgain = await __test.retryInternalAlertLog(env2, "proj", actor, log.id);
    assert.equal(retryAgain.duplicate, true);
  } finally { globalThis.fetch = realFetch; }
});

test("فاتورة في الطابور: سجل R2 قابل للإعادة + نسخة في حساب العميل", async () => {
  const bucket = fakeBucket();
  const env = { SAFAQAT_BUCKET: bucket };
  const realFetch = globalThis.fetch;
  const writes = [];
  try {
    globalThis.fetch = async (url, opts) => {
      writes.push({ url: String(url), body: String(opts?.body || "") });
      return new Response(JSON.stringify({ name: "projects/x/databases/(default)/documents/a/b" }), { status: 200 });
    };
    const invoice = {
      number: "INV-1", orderNumber: "SFQ-100", total: 250, currency: "EGP",
      customerEmail: "cust@example.com"
    };
    const out = await __test.recordInvoiceDelivery(env, "proj", actor, "order", "ord1",
      { userId: "cust1" }, invoice,
      { status: "queued_provider", provider: "none", error: "email_quota_exhausted" });
    assert.ok(out.logId);
    assert.equal(out.savedToAccount, true);
    const queue = JSON.parse(bucket.store.get(`private/email-queue/${out.logId}.json`));
    assert.equal(queue.status, "queued_provider");
    assert.equal(queue.payload.invoiceEmail, true);
    assert.ok(writes.some((w) => w.url.includes("users/cust1/notifications")));
    assert.ok(writes.some((w) => w.url.includes("notification_log")));
  } finally { globalThis.fetch = realFetch; }
});

test("محتوى التنبيه: رابط كنترول الطلب وبيانات لازمة فقط", () => {
  const c = __test.internalAlertContent({}, "payment_confirmed", {
    kind: "subscription", orderId: "sub9", orderNumber: "SFQ-SUB-9",
    total: 99, currency: "EGP", status: "paid", paymentStatus: "paid"
  });
  assert.match(c.subject, /دفع مؤكد/);
  assert.match(c.body, /view=subscriptions&focus=sub9/);
  assert.equal(__test.kontrolOrderUrl({}, "order", "o 1"),
    "https://kontrol.safaqatkitabiya.com/?view=orders&focus=o%201");
});
