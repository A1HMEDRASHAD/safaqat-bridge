// اختبارات إعداد مزودي واتساب والبريد: تشفير، حصص، نافذة 24س، تقنيع.
// تشغيل: node --test tests/provider-config.test.mjs (بلا أي مفتاح حقيقي)
import test from "node:test";
import assert from "node:assert/strict";
import { __test } from "../_worker.js";

const ENC = "test-encryption-secret-at-least-32-chars!!";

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
    async list() { return { objects: [] }; }
  };
}

test("تشفير الأسرار: دورة كاملة، لا نص مكشوف، مفتاح خاطئ يفشل بصدق", async () => {
  const env = { PROVIDER_CONFIG_ENCRYPTION_KEY: ENC };
  const blob = await __test.encryptProviderSecrets(env, { whatsappToken: "EAAG-secret-token-1234" });
  assert.ok(!JSON.stringify(blob).includes("EAAG-secret-token"));
  const back = await __test.decryptProviderSecrets(env, blob);
  assert.equal(back.ok, true);
  assert.equal(back.secrets.whatsappToken, "EAAG-secret-token-1234");
  const wrong = await __test.decryptProviderSecrets(
    { PROVIDER_CONFIG_ENCRYPTION_KEY: "another-secret-that-is-long-enough-32" }, blob);
  assert.equal(wrong.ok, false);
  assert.deepEqual(wrong.secrets, {});
  await assert.rejects(() => __test.encryptProviderSecrets({}, { whatsappToken: "x" }),
    /ENCRYPTION_KEY_MISSING/);
  await assert.rejects(
    () => __test.encryptProviderSecrets({ PROVIDER_CONFIG_ENCRYPTION_KEY: "short" }, { whatsappToken: "x" }),
    /ENCRYPTION_KEY_MISSING/);
});

test("تنقية إعداد المزود: معرّفات وقوالب وحصص آمنة فقط", () => {
  const cfg = __test.sanitizeProviderConfig({
    whatsapp: {
      enabled: false, phoneNumberId: "+20 100-200", wabaId: "abc123",
      templateName: "Order Update!", templateLang: "ar_EG",
      templates: { shipped: "order_shipped", evil_key: "x" }
    },
    email: { provider: "brevo", fromEmail: "INFO@Example.com", dailyLimit: -5, mailWebhookUrl: "http://insecure.example" }
  });
  assert.equal(cfg.whatsapp.enabled, false);
  assert.equal(cfg.whatsapp.phoneNumberId, "20100200");
  assert.equal(cfg.whatsapp.wabaId, "123");
  assert.equal(cfg.whatsapp.templateName, "orderupdate");
  assert.equal(cfg.whatsapp.templateLang, "ar_EG");
  assert.deepEqual(cfg.whatsapp.templates, { shipped: "order_shipped" });
  assert.equal(cfg.email.provider, "brevo");
  assert.equal(cfg.email.fromEmail, "info@example.com");
  assert.equal(cfg.email.dailyLimit, 0);
  assert.equal(cfg.email.mailWebhookUrl, ""); // https فقط
});

test("نافذة واتساب 24 ساعة", () => {
  const now = Date.parse("2026-12-16T12:00:00Z");
  assert.equal(__test.whatsappWindowOpen("2026-12-16T11:00:00Z", now), true);
  assert.equal(__test.whatsappWindowOpen("2026-12-15T11:59:00Z", now), false);
  assert.equal(__test.whatsappWindowOpen("", now), false);
  assert.equal(__test.whatsappWindowOpen("garbage", now), false);
});

test("الإعداد المحفوظ المشفر يتقدم على البيئة، والملخص لا يسرّب سراً", async () => {
  const bucket = fakeBucket();
  const env = { PROVIDER_CONFIG_ENCRYPTION_KEY: ENC, SAFAQAT_BUCKET: bucket, WHATSAPP_TOKEN: "env-token-9999" };
  const blob = await __test.encryptProviderSecrets(env, { whatsappToken: "saved-token-1234", brevoApiKey: "brevo-key-5678" });
  await bucket.put("private/settings/provider-secrets.enc.json", JSON.stringify(blob));
  await bucket.put("private/settings/provider-config.json", JSON.stringify({
    config: { whatsapp: { phoneNumberId: "123456", templateName: "order_update" }, email: { provider: "brevo" } }
  }));
  const pc = await __test.loadProviderConfig(env);
  assert.equal(pc.secrets.whatsappToken, "saved-token-1234");
  assert.equal(pc.sources.whatsappToken, "saved");
  const summary = await __test.providerConfigSummary(env, pc, "https://api.example.com");
  const text = JSON.stringify(summary);
  assert.ok(!text.includes("saved-token"));
  assert.ok(!text.includes("brevo-key"));
  assert.equal(summary.secrets.whatsappToken.masked, "••••1234");
  assert.equal(summary.effective.whatsapp.configured, true);
  assert.equal(summary.effective.email.provider, "brevo");
  assert.equal(summary.webhookUrl, "https://api.example.com/webhooks/whatsapp");
});

test("بريد Brevo: إرسال ناجح، و429 طابور، وحصة مستنفدة طابور", async () => {
  const bucket = fakeBucket();
  const env = { PROVIDER_CONFIG_ENCRYPTION_KEY: ENC, SAFAQAT_BUCKET: bucket };
  const blob = await __test.encryptProviderSecrets(env, { brevoApiKey: "brevo-key-5678" });
  await bucket.put("private/settings/provider-secrets.enc.json", JSON.stringify(blob));
  await bucket.put("private/settings/provider-config.json", JSON.stringify({
    config: { email: { provider: "brevo", dailyLimit: 2 } }
  }));
  const pc = await __test.loadProviderConfig(env);
  const realFetch = globalThis.fetch;
  let calls = [];
  try {
    globalThis.fetch = async (url, opts) => {
      calls.push({ url: String(url), opts });
      return new Response(JSON.stringify({ messageId: "brevo-1" }), { status: 201 });
    };
    const ok = await __test.dispatchNotificationEmail(env, null,
      { to: "cust@example.com", subject: "s", body: "b", attachment: null }, pc);
    assert.equal(ok.status, "sent");
    assert.equal(ok.provider, "brevo");
    assert.equal(calls[0].url, "https://api.brevo.com/v3/smtp/email");
    assert.equal(calls[0].opts.headers["api-key"], "brevo-key-5678");

    globalThis.fetch = async () => new Response("{}", { status: 429 });
    const limited = await __test.dispatchNotificationEmail(env, null,
      { to: "cust@example.com", subject: "s", body: "b", attachment: null }, pc);
    assert.equal(limited.status, "queued_provider");
    assert.equal(limited.error, "brevo_rate_limited");

    // استنفاد الحصة اليومية (2): عدّاد اليوم ممتلئ
    const day = new Date().toISOString().slice(0, 10);
    await bucket.put("private/settings/email-usage.json", JSON.stringify({
      day, month: day.slice(0, 7), dayCount: 2, monthCount: 2
    }));
    let fetched = false;
    globalThis.fetch = async () => { fetched = true; return new Response("{}", { status: 201 }); };
    const quota = await __test.dispatchNotificationEmail(env, null,
      { to: "cust@example.com", subject: "s", body: "b", attachment: null }, pc);
    assert.equal(quota.status, "queued_provider");
    assert.equal(quota.error, "email_quota_exhausted");
    assert.equal(fetched, false);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("واتساب: قالب خارج النافذة، نص داخلها، وطابور صادق بلا قالب/عند الإيقاف", async () => {
  const bucket = fakeBucket();
  const env = { PROVIDER_CONFIG_ENCRYPTION_KEY: ENC, SAFAQAT_BUCKET: bucket };
  const blob = await __test.encryptProviderSecrets(env, { whatsappToken: "wa-token-1234" });
  await bucket.put("private/settings/provider-secrets.enc.json", JSON.stringify(blob));
  await bucket.put("private/settings/provider-config.json", JSON.stringify({
    config: { whatsapp: { phoneNumberId: "123456", templateName: "order_update", templateLang: "ar" } }
  }));
  const pc = await __test.loadProviderConfig(env);
  const msg = {
    toE164: "+201001234567", body: "نص التحديث", templateKey: "shipped",
    vars: { customerName: "عميل", orderNumber: "SFQ-1", status: "تم الشحن", invoiceNumber: "INV-1" },
    attachInvoice: false, invoiceLink: ""
  };
  const realFetch = globalThis.fetch;
  const payloads = [];
  try {
    globalThis.fetch = async (url, opts) => {
      payloads.push(JSON.parse(opts.body));
      return new Response(JSON.stringify({ messages: [{ id: "wamid.1" }] }), { status: 200 });
    };
    const outside = await __test.dispatchNotificationWhatsApp(env, null, msg, pc);
    assert.equal(outside.status, "sent");
    assert.equal(outside.deliveryMode, "template");
    assert.equal(payloads[0].type, "template");
    assert.equal(payloads[0].template.name, "order_update");
    assert.equal(payloads[0].template.components[0].parameters.length, 3);

    // محاكاة رسالة واردة حديثة: مفتاح النافذة بهاش الرقم
    const { createHash } = await import("node:crypto");
    const hash = createHash("sha256").update("201001234567").digest("hex").slice(0, 40);
    await bucket.put(`private/whatsapp/windows/${hash}.json`,
      JSON.stringify({ lastInboundAt: new Date().toISOString() }));
    const inside = await __test.dispatchNotificationWhatsApp(env, null, msg, pc);
    assert.equal(inside.deliveryMode, "text");
    assert.equal(payloads[1].type, "text");
  } finally {
    globalThis.fetch = realFetch;
  }

  // بلا قالب وخارج النافذة: طابور، لا ادعاء إرسال
  const bucket2 = fakeBucket();
  const env2 = { PROVIDER_CONFIG_ENCRYPTION_KEY: ENC, SAFAQAT_BUCKET: bucket2 };
  await bucket2.put("private/settings/provider-secrets.enc.json", JSON.stringify(
    await __test.encryptProviderSecrets(env2, { whatsappToken: "wa-token-1234" })));
  await bucket2.put("private/settings/provider-config.json", JSON.stringify({
    config: { whatsapp: { phoneNumberId: "123456" } }
  }));
  const pc2 = await __test.loadProviderConfig(env2);
  const queued = await __test.dispatchNotificationWhatsApp(env2, null, msg, pc2);
  assert.equal(queued.status, "queued_provider");
  assert.equal(queued.error, "whatsapp_template_not_configured");

  // مفتاح إيقاف واتساب
  await bucket2.put("private/settings/provider-config.json", JSON.stringify({
    config: { whatsapp: { enabled: false, phoneNumberId: "123456", templateName: "order_update" } }
  }));
  const pc3 = await __test.loadProviderConfig(env2);
  const off = await __test.dispatchNotificationWhatsApp(env2, null, msg, pc3);
  assert.equal(off.status, "queued_provider");
  assert.equal(off.error, "whatsapp_disabled");
});

test("تقنيع الأسرار", () => {
  assert.equal(__test.maskSecret("EAAG12345678"), "••••5678");
  assert.equal(__test.maskSecret(""), "");
});
