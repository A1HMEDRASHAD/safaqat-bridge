// إدارة العملة: معاينة بلا كتابة، تطبيق جماعي وتراجع، صلاحيات، PayPal
// بسعر الكنترول، خلاصة/SEO بالعملة الجديدة، وطلب قديم لا يتغير أبداً.
import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import worker, { __test } from "../_worker.js";

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "cur-kid", alg: "RS256", use: "sig" };
function token(uid, email) {
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const unsigned = `${enc({ alg: "RS256", kid: "cur-kid" })}.${enc({
    aud: "safaqat-kitabiya", iss: "https://securetoken.google.com/safaqat-kitabiya",
    sub: uid, email, email_verified: true, exp: Math.floor(Date.now() / 1000) + 3600
  })}`;
  return `${unsigned}.${sign("sha256", Buffer.from(unsigned), privateKey).toString("base64url")}`;
}
const dev = token("d1", "rawialshamal@gmail.com");
const admin = token("a1", "admin@example.com");
const curStaff = token("s1", "cur@example.com");
const plainStaff = token("s2", "plain@example.com");
const cust = token("u1", "cust@example.com");

const db = {
  books: {
    b1: { title: "كتاب", authorName: "مؤلف", paperPrice: 130, oldPaperPrice: 195, paperStock: 9, published: true },
    b2: { title: "مجاني", paperPrice: 0, published: true }
  },
  packages: { p1: { name: "VIP", price: 260, oldPrice: 390, durationDays: 30, active: true } },
  bundles: { bd1: { title: "باكج", bundlePrice: 130, originalTotalPrice: 195, bookIds: ["b1"], active: true } },
  accessories: { ac1: { title: "فاصل", price: 65, stock: 5, active: true } },
  coupons: {
    FIXED: { type: "fixed", value: 26, minOrder: 130, maxDiscount: 52, scope: "all", active: true, usedCount: 0 },
    PCT: { type: "percent", value: 10, minOrder: 130, scope: "all", active: true, usedCount: 0 }
  },
  orders: { old1: { userId: "u1", userEmail: "cust@example.com", total: 180, currency: "EGP", status: "pending_whatsapp", paymentStatus: "unpaid", items: [] } },
  subscription_orders: {}, coupon_redemptions: {}, audit_logs: {}, payments: {}, settings: {},
  staff_accounts: {
    "admin@example.com": { active: true, role: "admin", permissions: {} },
    "cur@example.com": { active: true, permissions: { "settings.currency": true } },
    "plain@example.com": { active: true, permissions: { "books.view": true } }
  },
  users: { u1: { uid: "u1", email: "cust@example.com" } },
  authors: {}, contracts: {}
};
function toFs(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toFs) } };
  if (typeof v === "object") return { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toFs(x)])) } };
  return { stringValue: String(v) };
}
function fromFs(f) {
  const out = {};
  for (const [k, v] of Object.entries(f || {})) {
    if ("stringValue" in v) out[k] = v.stringValue;
    else if ("booleanValue" in v) out[k] = v.booleanValue;
    else if ("integerValue" in v) out[k] = Number(v.integerValue);
    else if ("doubleValue" in v) out[k] = v.doubleValue;
    else if ("nullValue" in v) out[k] = null;
    else if ("mapValue" in v) out[k] = fromFs(v.mapValue.fields);
    else if ("arrayValue" in v) out[k] = (v.arrayValue.values || []).map((x) => fromFs({ x }).x);
  }
  return out;
}
let paypalCreateBody = null;
globalThis.fetch = async (input, init = {}) => {
  const url = String(input);
  if (url.includes("googleapis.com/service_accounts")) return Response.json({ keys: [jwk] });
  if (url === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "sa-token" });
  if (url.startsWith("https://api-m.sandbox.paypal.com")) {
    if (url.endsWith("/v1/oauth2/token")) return Response.json({ access_token: "pp-token", expires_in: 3600 });
    paypalCreateBody = JSON.parse(init.body);
    const unit = paypalCreateBody.purchase_units[0];
    return Response.json({ id: "PP-CUR-1", status: "CREATED",
      purchase_units: [{ custom_id: unit.custom_id, amount: unit.amount }],
      links: [{ rel: "approve", href: "https://www.sandbox.paypal.com/checkoutnow?token=PP-CUR-1" }] }, { status: 201 });
  }
  const m = /firestore\.googleapis\.com\/v1\/projects\/[^/]+\/databases\/\(default\)\/documents(?::(\w+)|\/([^?]+))?(?:\?(.*))?$/.exec(url);
  if (!m) return new Response("not mocked: " + url, { status: 404 });
  const [, action, pathRaw, qs] = m;
  const method = init.method || "GET";
  if (action === "beginTransaction") return Response.json({ transaction: "tx" });
  if (action === "rollback") return Response.json({});
  if (action === "commit") {
    for (const w of JSON.parse(init.body).writes) {
      const p = w.update.name.split("/documents/")[1];
      const [col, id] = [p.slice(0, p.indexOf("/")), p.slice(p.indexOf("/") + 1)];
      db[col] = db[col] || {};
      db[col][id] = { ...(db[col][id] || {}), ...fromFs(w.update.fields) };
      for (const t of w.updateTransforms || []) {
        if (t.increment) db[col][id][t.fieldPath] = Number(db[col][id][t.fieldPath] || 0) + Number(t.increment.integerValue || 0);
      }
    }
    return Response.json({});
  }
  const parts = decodeURIComponent(pathRaw || "").split("/");
  if (method === "GET" && parts.length === 1) {
    return Response.json({ documents: Object.entries(db[parts[0]] || {}).map(([id, data]) => ({
      name: `projects/x/databases/(default)/documents/${parts[0]}/${id}`,
      fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, toFs(v)]))
    })) });
  }
  if (method === "GET") {
    const data = db[parts[0]]?.[parts.slice(1).join("/")];
    return data ? Response.json({ fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, toFs(v)])) })
      : Response.json({ error: {} }, { status: 404 });
  }
  if (method === "POST") {
    const id = new URLSearchParams(qs || "").get("documentId") || "auto" + Math.random().toString(36).slice(2, 9);
    db[parts[0]] = db[parts[0]] || {};
    if (db[parts[0]][id]) return Response.json({ error: {} }, { status: 409 });
    db[parts[0]][id] = fromFs(JSON.parse(init.body).fields);
    return Response.json({ name: `projects/x/databases/(default)/documents/${parts[0]}/${id}` });
  }
  if (method === "PATCH") {
    const id = parts.slice(1).join("/");
    db[parts[0]] = db[parts[0]] || {};
    db[parts[0]][id] = { ...(db[parts[0]][id] || {}), ...fromFs(JSON.parse(init.body).fields) };
    return Response.json({});
  }
  return new Response("unhandled", { status: 400 });
};
const store = new Map();
const bucket = {
  async get(key) {
    const o = store.get(key);
    return o ? { body: o.bytes, size: o.bytes.length, text: async () => new TextDecoder().decode(o.bytes) } : null;
  },
  async put(key, body) {
    const bytes = body instanceof Uint8Array ? body : new Uint8Array(await new Response(body).arrayBuffer());
    store.set(key, { bytes });
  },
  async delete(key) { store.delete(key); },
  async head(key) { const o = store.get(key); return o ? { size: o.bytes.length } : null; },
  async list() { return { objects: [...store.keys()].map((key) => ({ key })), truncated: false }; }
};
const env = {
  FIREBASE_PROJECT_ID: "safaqat-kitabiya", SAFAQAT_BUCKET: bucket,
  PAYPAL_CLIENT_ID: "mock-id", PAYPAL_CLIENT_SECRET: "mock-secret",
  PAYPAL_MODE: "sandbox", PAYPAL_EGP_PER_USD: "50", SHIPPING_FLAT_EGP: "30",
  FIREBASE_SA_CLIENT_EMAIL: "bridge@example.iam.gserviceaccount.com",
  FIREBASE_SA_PRIVATE_KEY: privateKey.export({ type: "pkcs8", format: "pem" })
};
const call = (path, init = {}) => worker.fetch(new Request("https://api.safaqatkitabiya.com" + path, init), env, {});
const json = (t, body) => ({ method: "POST", headers: { Authorization: `Bearer ${t}`, "Content-Type": "application/json" }, body: JSON.stringify(body) });
const sarRequest = {
  config: {
    baseCurrency: "SAR", shippingFlat: 15,
    methods: { paypal: { currency: "USD", rate: 4, rateSource: "سعر الإدارة اليدوي", rateDate: "2026-12-16" } }
  },
  applyPrices: true,
  scopes: { books: true, packages: true, bundles: true, accessories: true, coupons: true },
  rounding: "smart",
  conversion: { oldPerNew: 13, source: "سعر الإدارة اليدوي", date: "2026-12-16" }
};

test("تحويل وتقريب ذكي: لا صفر لموجب وoldPrice متناسب", () => {
  assert.equal(__test.convertPrice(130, 13, "smart"), 10);
  assert.equal(__test.convertPrice(0, 13, "smart"), 0);
  assert.ok(__test.convertPrice(1, 1000, "smart") > 0);
  assert.equal(__test.convertPrice(-5, 13, "smart"), null);
  assert.equal(__test.roundConverted(1234, "smart"), 1230);
  assert.equal(__test.roundConverted(123.4, "exact2"), 123.4);
  const current = __test.defaultCurrencyConfig({ PAYPAL_EGP_PER_USD: "50" });
  assert.equal(current.methods.paypal.rate, 50); // البيئة ابتدائية فقط
  const { config, errors } = __test.sanitizeCurrencyConfig(
    { baseCurrency: "SAR", methods: { paypal: { currency: "EGP", rate: 1 } } }, {}, { requireProvenance: true });
  assert.ok(errors.some((e) => e.includes("غير مدعومة")));
  assert.equal(config.baseCurrency, "SAR");
});

test("معاينة بلا كتابة وصلاحيات، ثم تطبيق جماعي وتراجع بضغطة", async () => {
  // بلا صلاحية: 403؛ بصلاحية عرض فقط: معاينة نعم تطبيق جماعي لا
  assert.equal((await call("/admin/currency/preview", json(plainStaff, sarRequest))).status, 403);
  assert.equal((await call("/admin/currency/apply", json(curStaff, { ...sarRequest, confirm: true, previewHash: "x" }))).status, 403);

  const prevRes = await call("/admin/currency/preview", json(admin, sarRequest));
  assert.equal(prevRes.status, 200);
  const prev = await prevRes.json();
  assert.equal(prev.writesPerformed, false);
  assert.equal(prev.fromCurrency, "EGP");
  assert.equal(prev.toCurrency, "SAR");
  assert.ok(prev.affected >= 6, `affected=${prev.affected}`);
  assert.equal(prev.summary.books.sample[0].after.paperPrice, 10);
  assert.equal(prev.summary.books.sample[0].after.oldPaperPrice, 15);
  assert.equal(prev.summary.coupons.sample.find((x) => x.id === "FIXED").after.value, 2);
  assert.equal(prev.summary.coupons.sample.find((x) => x.id === "FIXED").after.minOrder, 10);
  assert.equal(prev.summary.coupons.sample.find((x) => x.id === "PCT").after.value, undefined); // النسبة لا تُحوّل
  // المعاينة لم تكتب شيئاً
  assert.equal(db.books.b1.paperPrice, 130);
  assert.equal(store.has("private/settings/currency.json"), false);

  // بلا تأكيد صريح أو بهاش قديم: رفض
  assert.equal((await call("/admin/currency/apply", json(admin, { ...sarRequest, previewHash: prev.previewHash }))).status, 400);
  assert.equal((await call("/admin/currency/apply", json(admin, { ...sarRequest, confirm: true, previewHash: "stale" }))).status, 409);
  assert.equal(db.books.b1.paperPrice, 130);

  const applied = await (await call("/admin/currency/apply",
    json(admin, { ...sarRequest, confirm: true, previewHash: prev.previewHash }))).json();
  assert.equal(applied.ok, true);
  assert.ok(applied.backupId);
  assert.equal(db.books.b1.paperPrice, 10);
  assert.equal(db.books.b1.oldPaperPrice, 15);
  assert.equal(db.books.b1.currency, "SAR");
  assert.equal(db.books.b2.paperPrice, 0); // المجاني يبقى صفراً
  assert.equal(db.packages.p1.price, 20);
  assert.equal(db.bundles.bd1.bundlePrice, 10);
  assert.equal(db.accessories.ac1.price, 5);
  assert.equal(db.coupons.FIXED.value, 2);
  assert.equal(db.coupons.FIXED.maxDiscount, 4);
  assert.equal(db.coupons.FIXED.currency, "SAR");
  assert.equal(db.coupons.PCT.value, 10);
  // القديم لا يتغير أبداً
  assert.equal(db.orders.old1.total, 180);
  assert.equal(db.orders.old1.currency, "EGP");
  // تدقيق + نسخة احتياطية
  assert.ok(Object.values(db.audit_logs).some((a) => a.action === "currency.apply_bulk"));
  assert.ok([...store.keys()].some((k) => k.includes(applied.backupId)));

  // انعكاس فوري: /currency + خلاصة + SEO
  const cur = await (await call("/currency")).json();
  assert.equal(cur.currency.baseCurrency, "SAR");
  assert.equal(cur.currency.methods.cod.currency, "SAR");
  assert.equal(cur.currency.methods.paypal.rate, 4);
  assert.equal(cur.currency.methods.paypal.rateSource, "سعر الإدارة اليدوي");
  const feed = await (await call("/feeds/google.xml")).text();
  assert.match(feed, /<g:price>15\.00 SAR<\/g:price>/);
  assert.match(feed, /<g:sale_price>10\.00 SAR<\/g:sale_price>/);
  const seo = await (await call("/seo/book/b1")).text();
  assert.match(seo, /"priceCurrency":"SAR"/);

  // طلب جديد بعملة المتجر ولقطة سعر الكنترول، وPayPal يستخدم سعر الكنترول لا البيئة
  const order = await (await call("/orders/create", json(cust, {
    items: [{ bookId: "b1", qty: 1 }],
    customer: { name: "عميل", phone: "01001234567", address: "الرياض" }
  }))).json();
  assert.equal(order.currency, "SAR");
  assert.equal(order.total, 25); // 10 + شحن الكنترول 15 (لا SHIPPING_FLAT_EGP=30)
  assert.equal(db.orders[order.orderId].fxSnapshot.rate, 4);
  assert.equal((await call("/admin/features", json(dev, { key: "payments.online", on: true }))).status, 200);
  const pay = await (await call("/payments/paypal/create", json(cust, { kind: "order", orderId: order.orderId }))).json();
  assert.equal(pay.amount, "6.25"); // 25 ÷ 4 بسعر الكنترول، لا ÷50 من البيئة
  assert.equal(pay.currency, "USD");
  assert.equal(pay.baseCurrency, "SAR");
  assert.equal(paypalCreateBody.purchase_units[0].amount.value, "6.25");

  // كوبون بعملة قديمة محجوب عن طلبات العملة الجديدة
  db.coupons.OLD = { type: "fixed", value: 10, scope: "all", active: true, usedCount: 0, currency: "EGP" };
  const blocked = await call("/orders/create", json(cust, {
    items: [{ bookId: "b1", qty: 1 }], couponCode: "OLD",
    customer: { name: "عميل", phone: "01001234567", address: "الرياض" }
  }));
  assert.equal(blocked.status, 400);
  assert.equal((await blocked.json()).code, "COUPON_CURRENCY_MISMATCH");

  // تراجع بضغطة: الأسعار والعملة تعود، والطلبات لا تُمس
  const rolled = await (await call("/admin/currency/rollback",
    json(admin, { backupId: applied.backupId, confirm: true }))).json();
  assert.equal(rolled.ok, true, JSON.stringify(rolled));
  assert.equal(db.books.b1.paperPrice, 130);
  assert.equal(db.coupons.FIXED.value, 26);
  assert.equal((await (await call("/currency")).json()).currency.baseCurrency, "EGP");
  assert.equal(db.orders.old1.total, 180);
  assert.equal(db.orders[order.orderId].currency, "SAR"); // طلب أُنشئ بالريال يبقى بالريال
  assert.ok(Object.values(db.audit_logs).some((a) => a.action === "currency.rollback"));
});

test("تغيير عملة بلا تطبيق جماعي: تحذير صريح وكوبونات موسومة بعملتها", async () => {
  db.coupons.UNTAGGED = { type: "fixed", value: 5, scope: "all", active: true, usedCount: 0 };
  const req = {
    config: { baseCurrency: "AED", shippingFlat: 10,
      methods: { paypal: { currency: "USD", rate: 3.67, rateSource: "إدارة", rateDate: "2026-12-16" } } },
    applyPrices: false
  };
  const prev = await (await call("/admin/currency/preview", json(admin, req))).json();
  assert.equal(prev.ok, true);
  assert.ok(prev.warnings.some((w) => w.includes("إعادة تسمية")));
  assert.ok(prev.couponTags >= 1);
  const applied = await (await call("/admin/currency/apply",
    json(admin, { ...req, confirm: true, previewHash: prev.previewHash }))).json();
  assert.equal(applied.ok, true);
  assert.equal(db.books.b1.paperPrice, 130); // الرقم كما هو بلا تحويل
  assert.equal(db.coupons.UNTAGGED.currency, "EGP"); // موسوم بعملته القديمة
  assert.equal(db.coupons.UNTAGGED.value, 5);
  assert.equal((await (await call("/currency")).json()).currency.baseCurrency, "AED");
  await call("/admin/currency/rollback", json(admin, { backupId: applied.backupId, confirm: true }));
  assert.equal((await (await call("/currency")).json()).currency.baseCurrency, "EGP");
});
