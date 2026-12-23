// مناطق الشحن + حساب الخدمة: وحدات ومحاكاة كاملة بلا أي كتابة حقيقية.
import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import worker, { __test } from "../_worker.js";

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "ship-kid", alg: "RS256", use: "sig" };
function token(uid, email) {
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const unsigned = `${enc({ alg: "RS256", kid: "ship-kid" })}.${enc({
    aud: "safaqat-kitabiya", iss: "https://securetoken.google.com/safaqat-kitabiya",
    sub: uid, email, email_verified: true, exp: Math.floor(Date.now() / 1000) + 3600 })}`;
  return `${unsigned}.${sign("sha256", Buffer.from(unsigned), privateKey).toString("base64url")}`;
}
const dev = token("d1", "rawialshamal@gmail.com");
const cust = token("u1", "cust@example.com");
const staffShip = token("s1", "shipstaff@example.com");

const db = {
  books: { b1: { title: "كتاب", authorName: "مؤلف", paperPrice: 100, paperStock: 5, published: true, weightKg: 0.5 } },
  staff_accounts: { "shipstaff@example.com": { active: true, permissions: { "settings.shipping_view": true } } },
  settings: {}, orders: {}, audit_logs: {}, users: {}, coupons: {}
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
let oauthAssertion = null;
globalThis.fetch = async (input, init = {}) => {
  const url = String(input);
  if (url.includes("googleapis.com/service_accounts")) return Response.json({ keys: [jwk] });
  if (url === "https://oauth2.googleapis.com/token") {
    oauthAssertion = new URLSearchParams(init.body).get("assertion");
    return Response.json({ access_token: "sa-mock-token", expires_in: 3600 });
  }
  const m = /firestore\.googleapis\.com\/v1\/projects\/[^/]+\/databases\/\(default\)\/documents(?::(\w+)|\/([^?]+))?(?:\?(.*))?$/.exec(url);
  if (!m) return new Response("not mocked " + url, { status: 404 });
  const [, action, pathRaw] = m;
  const method = init.method || "GET";
  if (action === "beginTransaction") return Response.json({ transaction: "tx1" });
  if (action === "rollback") return Response.json({});
  if (action === "commit") {
    const { writes } = JSON.parse(init.body);
    for (const w of writes) {
      const p = w.update.name.split("/documents/")[1];
      const i = p.indexOf("/"); const col = p.slice(0, i), id = decodeURIComponent(p.slice(i + 1));
      if (w.currentDocument?.exists === false && db[col]?.[id]) {
        return Response.json({ error: { status: "ALREADY_EXISTS" } }, { status: 409 });
      }
      db[col] = db[col] || {};
      db[col][id] = { ...(db[col][id] || {}), ...fromFs(w.update.fields) };
    }
    return Response.json({});
  }
  const path = decodeURIComponent(pathRaw || "");
  const parts = path.split("/");
  if (method === "GET" && parts.length === 1) {
    return Response.json({ documents: Object.entries(db[parts[0]] || {}).map(([id, data]) => ({
      name: `projects/x/databases/(default)/documents/${parts[0]}/${id}`,
      fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, toFs(v)])) })) });
  }
  if (method === "GET") {
    const doc = db[parts[0]]?.[parts.slice(1).join("/")];
    if (!doc) return Response.json({ error: { status: "NOT_FOUND" } }, { status: 404 });
    return Response.json({ name: path, fields: Object.fromEntries(Object.entries(doc).map(([k, v]) => [k, toFs(v)])) });
  }
  if (method === "PATCH") {
    const id = parts.slice(1).join("/");
    db[parts[0]] = db[parts[0]] || {};
    db[parts[0]][id] = { ...(db[parts[0]][id] || {}), ...fromFs(JSON.parse(init.body).fields) };
    return Response.json({ name: path });
  }
  if (method === "POST") {
    const qs = new URLSearchParams(url.split("?")[1] || "");
    const id = qs.get("documentId") || `auto${Object.keys(db[parts[0]] || {}).length + 1}`;
    db[parts[0]] = db[parts[0]] || {};
    if (db[parts[0]][id]) return Response.json({}, { status: 409 });
    db[parts[0]][id] = fromFs(JSON.parse(init.body).fields);
    return Response.json({ name: `projects/x/databases/(default)/documents/${parts[0]}/${id}` });
  }
  return Response.json({}, { status: 405 });
};
function makeBucket() {
  const map = new Map();
  return { map,
    async get(k) { const v = map.get(k); return v === undefined ? null : { text: async () => v, body: v }; },
    async put(k, v) { map.set(k, typeof v === "string" ? v : JSON.stringify(v)); },
    async list() { return { objects: [...map.keys()].map((key) => ({ key })) }; },
    async delete(k) { map.delete(k); } };
}
const bucket = makeBucket();
const env = { FIREBASE_PROJECT_ID: "safaqat-kitabiya", SAFAQAT_BUCKET: bucket,
  FIREBASE_SA_CLIENT_EMAIL: "bridge@example.iam.gserviceaccount.com",
  FIREBASE_SA_PRIVATE_KEY: privateKey.export({ type: "pkcs8", format: "pem" }) };
async function call(path, { method = "GET", tok = null, body = null, envOverride = null } = {}) {
  const res = await worker.fetch(new Request(`https://api.safaqatkitabiya.com${path}`, {
    method, headers: { "Content-Type": "application/json", Origin: "https://safaqatkitabiya.com",
      ...(tok ? { Authorization: `Bearer ${tok}` } : {}) },
    body: body === null ? undefined : JSON.stringify(body) }), envOverride || env, {});
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

test("بذرة: مصر 27 محافظة ومدنها وكل العرب، كلها غير مضبوطة", () => {
  const zones = __test.seedShippingZones();
  const sum = __test.shippingSummary({ zones });
  assert.equal(sum.egyptGovernorates, 27);
  assert.ok(sum.egyptCities >= 180, `egyptCities=${sum.egyptCities}`);
  assert.equal(sum.countries, 22);
  assert.ok(zones.length >= 450, `zones=${zones.length}`);
  assert.ok(zones.every((z) => z.configured === false && z.enabled === false && z.price === 0 && !z.blocked));
  assert.equal(new Set(zones.map((z) => z.id)).size, zones.length);
  for (const code of ["EG","SA","AE","KW","QA","BH","OM","YE","IQ","SY","LB","JO","PS","DZ","MA","TN","LY","SD","MR","SO","DJ","KM"]) {
    assert.ok(zones.some((z) => z.country === code && !z.region), code);
    assert.ok(zones.some((z) => z.country === code && z.region), `${code} regions`);
  }
  assert.equal(zones.filter((z) => z.country === "DZ" && z.region && !z.city).length, 58);
  assert.ok(zones.some((z) => z.country === "SA" && z.city === "شرورة"), "Saudi cities seeded");
  for (const code of ["SA","AE","KW","QA","BH","OM","YE","IQ","SY","LB","JO","PS","DZ","MA","TN","LY","SD","MR","SO","DJ","KM"]) assert.ok(zones.some((z) => z.country === code && z.city), `${code} cities`);
});

test("مطابقة أدق منطقة ثم priority، والمناطق للسعر فقط: الممنوع/غير المضبوط يمر بلا سعر مختلق", () => {
  const base = __test.defaultShippingDoc();
  const set = (id, patch) => { Object.assign(base.zones.find((z) => z.id === id), patch); };
  const cairo = base.zones.find((z) => z.country === "EG" && z.region === "القاهرة" && !z.city);
  const nasr = base.zones.find((z) => z.city === "مدينة نصر");
  set("eg", { configured: true, enabled: true, price: 90 });
  set(cairo.id, { configured: true, enabled: true, price: 60 });
  // مدينة غير مضبوطة تسقط للمحافظة المضبوطة
  let q = __test.computeShippingQuote(base, { country: "مصر", region: "القاهرة", city: "مدينة نصر" }, { subtotal: 100, qty: 1 });
  assert.equal(q.amount, 60);
  set(nasr.id, { configured: true, enabled: true, price: 40, perItem: 5, freeAbove: 500, etaDaysMin: 1, etaDaysMax: 2 });
  q = __test.computeShippingQuote(base, { country: "EG", region: "القاهره", city: "مدينه نصر" }, { subtotal: 100, qty: 3 });
  assert.equal(q.amount, 50); // 40 + 5×2 إضافية
  q = __test.computeShippingQuote(base, { country: "EG", region: "القاهرة", city: "مدينة نصر" }, { subtotal: 500, qty: 3 });
  assert.equal(q.amount, 0); assert.equal(q.free, true);
  set(nasr.id, { blocked: true });
  q = __test.computeShippingQuote(base, { country: "EG", region: "القاهرة", city: "مدينة نصر" }, { subtotal: 100, qty: 1 });
  assert.equal(q.ok, true); assert.equal(q.priced, false); assert.equal(q.amount, null);
  assert.equal(q.orderable, true); assert.equal(q.code, "SHIPPING_ZONE_BLOCKED");
  // بلد بلا ضبط: رسالة عربية لا صفر مجاني
  const fresh = __test.defaultShippingDoc();
  q = __test.computeShippingQuote(fresh, { country: "SA", region: "الرياض" }, { subtotal: 100, qty: 1 });
  assert.equal(q.ok, true); assert.equal(q.priced, false); assert.equal(q.amount, null);
  assert.equal(q.code, "SHIPPING_NOT_CONFIGURED"); assert.match(q.message, /إتمام الطلب/);
  q = __test.computeShippingQuote(fresh, { country: "FR", region: "باريس" }, { subtotal: 100, qty: 1 });
  assert.equal(q.ok, true); assert.equal(q.priced, false); assert.equal(q.code, "SHIPPING_ZONE_NOT_FOUND");
  // perKg بلا وزن مسجل = رفض لا تخمين
  set(nasr.id, { blocked: false, perKg: 10 });
  q = __test.computeShippingQuote(base, { country: "EG", region: "القاهرة", city: "مدينة نصر" }, { subtotal: 100, qty: 1, weightKg: null });
  assert.equal(q.code, "SHIPPING_WEIGHT_UNKNOWN");
  q = __test.computeShippingQuote(base, { country: "EG", region: "القاهرة", city: "مدينة نصر" }, { subtotal: 100, qty: 1, weightKg: 2 });
  assert.equal(q.amount, 60); // 40 + 10×2
});

test("تحقق: تفعيل غير مضبوط مرفوض، ومعرّف مكرر مرفوض", () => {
  const bad = __test.sanitizeShippingDoc({ zones: [
    { id: "eg", name: "مصر", country: "EG", price: 0, enabled: true, configured: false },
    { id: "eg", name: "مكرر", country: "EG" }] });
  assert.ok(bad.errors.length >= 2);
});

test("API: config عام بكل المناطق للبحث، quote يرفض غير المضبوط ويتجاهل مبلغ العميل، إدارة وجماعي وبحث", async () => {
  let r = await call("/shipping/config");
  assert.equal(r.status, 200); assert.equal(r.data.configured, false); assert.ok(r.data.count > 1000, `count=${r.data.count}`); assert.equal(r.data.configuredCount, 0);
  assert.ok(r.data.summary.total >= 450);
  r = await call("/shipping/quote", { method: "POST", body: {
    country: "EG", region: "القاهرة", city: "مدينة نصر",
    items: [{ id: "b1", qty: 2 }], subtotal: 1, shipping: 0 } });
  assert.equal(r.status, 200); assert.equal(r.data.priced, false); assert.equal(r.data.shipping, null);
  assert.equal(r.data.orderable, true); assert.equal(r.data.code, "SHIPPING_NOT_CONFIGURED");
  // إدارة بلا توكن / بصلاحية عرض فقط
  r = await call("/admin/shipping"); assert.equal(r.status, 401);
  r = await call("/admin/shipping?q=مدينة%20نصر", { tok: staffShip });
  assert.equal(r.status, 200); assert.equal(r.data.total, 1);
  const nasrId = r.data.zones[0].id;
  r = await call("/admin/shipping/bulk", { method: "POST", tok: staffShip,
    body: { ids: [nasrId], patch: { price: 40, enabled: true } } });
  assert.equal(r.status, 403);
  // بحث وفلترة وترقيم للمطور
  r = await call("/admin/shipping?country=EG&configured=false&pageSize=5&page=2", { tok: dev });
  assert.equal(r.status, 200); assert.equal(r.data.zones.length, 5); assert.ok(r.data.total > 200);
  // جماعي: سعر + تفعيل صريح لمناطق مختارة، ونسخ سعر
  r = await call("/admin/shipping/bulk", { method: "POST", tok: dev,
    body: { ids: [nasrId], patch: { price: 40, perItem: 5, etaDaysMin: 1, etaDaysMax: 3, enabled: true } } });
  assert.equal(r.status, 200); assert.equal(r.data.updated, 1);
  assert.ok(bucket.map.has("private/settings/shipping.json"));
  assert.ok(db.settings.shipping, "Firestore sync via SA mock");
  assert.ok(Object.values(db.audit_logs).some((a) => a.action === "settings.shipping.bulk"));
  const cairoZone = JSON.parse(bucket.map.get("private/settings/shipping.json"))
    .zones.find((z) => z.country === "EG" && z.region === "القاهرة" && !z.city);
  r = await call("/admin/shipping/bulk", { method: "POST", tok: dev,
    body: { filter: { country: "EG", region: "الجيزة" }, copyFromId: nasrId, patch: { enabled: true } } });
  assert.equal(r.status, 200); assert.ok(r.data.updated >= 17);
  // quote الآن خادمي: 40 + 5 إضافية، ومجموع العميل الكاذب يُتجاهل
  r = await call("/shipping/quote", { method: "POST", body: {
    country: "مصر", region: "القاهرة", city: "مدينة نصر",
    items: [{ id: "b1", qty: 2 }], subtotal: 99999, shipping: 0 } });
  assert.equal(r.status, 200); assert.equal(r.data.shipping, 45);
  assert.equal(r.data.subtotal, 200); assert.equal(r.data.total, 245);
  // اختبار عنوان إداري
  r = await call("/admin/shipping/test", { method: "POST", tok: dev,
    body: { country: "EG", region: "القاهرة", city: "مدينة نصر" } });
  assert.equal(r.status, 200); assert.equal(r.data.matchStatus, "ok");
  assert.equal(r.data.matchedZone.id, nasrId);
  // منطقة افتراضية للخلاصات عبر PUT إعدادات فقط
  r = await call("/admin/shipping", { method: "PUT", tok: dev, body: { defaultZoneId: nasrId } });
  assert.equal(r.status, 200); assert.equal(r.data.defaultZoneId, nasrId);
  const doc = JSON.parse(bucket.map.get("private/settings/shipping.json"));
  assert.equal(__test.defaultFeedShippingZone(doc).id, nasrId);
  const xml = __test.buildMerchantXml(
    [{ id: "b1", title: "كتاب", description: "وصف", link: "https://x/", image: "",
       availability: "in_stock", price: 100, oldPrice: 0, brand: "دار", productType: "كتب",
       isbn: "", currency: "EGP", weightKg: 0.5 }],
    "https://safaqatkitabiya.com", "Google Merchant", __test.defaultFeedShippingZone(doc));
  assert.match(xml, /<g:shipping>/); assert.match(xml, /<g:country>EG<\/g:country>/);
  assert.match(xml, /40\.00 EGP/); assert.match(xml, /shipping_weight/);
  const csv = __test.buildCatalogCsv(
    [{ id: "b1", title: "كتاب", description: "وصف", availability: "out_of_stock", price: 100,
       oldPrice: 0, link: "https://x/", image: "", brand: "دار", productType: "كتب", currency: "EGP" }],
    "meta", __test.defaultFeedShippingZone(doc));
  assert.match(csv, /out of stock/); assert.match(csv, /EG:القاهرة:/);
});

test("طلب: عنوان بلا سعر مضبوط يمر بسعر يُؤكَّد لاحقاً، وبسعر مضبوط يدخل الإجمالي والفاتورة", async () => {
  const customer = { name: "عميل اختبار", phone: "01000000000", address: "شارع 1" };
  let r = await call("/orders/create", { method: "POST", tok: cust, body: {
    items: [{ bookId: "b1", qty: 1 }], customer, shipping: 0,
    shippingAddress: { country: "SA", region: "الرياض", city: "" } } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.shipping, 0); assert.equal(r.data.shippingPriced, false);
  assert.equal(r.data.shippingStatus, "price_to_confirm"); assert.equal(r.data.total, 100);
  // طلب من بلد خارج البذرة أصلاً يمر أيضاً
  r = await call("/orders/create", { method: "POST", tok: cust, body: {
    items: [{ bookId: "b1", qty: 1 }], customer, shipping: 999,
    shippingAddress: { country: "فرنسا", region: "باريس", city: "باريس" } } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.shippingStatus, "price_to_confirm"); assert.equal(r.data.total, 100);
  r = await call("/orders/create", { method: "POST", tok: cust, body: {
    items: [{ bookId: "b1", qty: 2 }], customer, shipping: 0, total: 1,
    shippingAddress: { country: "EG", region: "القاهرة", city: "مدينة نصر" } } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.shipping, 45); assert.equal(r.data.total, 245);
  assert.equal(r.data.shippingStatus, "zone_priced");
  assert.ok(r.data.shippingZone.id);
  const stored = Object.values(db.orders).find((o) => o.shippingStatus === "zone_priced");
  assert.equal(stored.shipping, 45); assert.equal(stored.total, 245);
  const inv = __test.buildInvoiceData("order", r.data.orderId, stored, null, "cust@example.com");
  assert.equal(inv.shipping, 45); assert.equal(inv.total, 245);
  assert.equal(inv.shippingZone.id, r.data.shippingZone.id);
});

test("SA: تحقق الشكل، JWT موقّع بنطاق datastore، ولا سر في health", async () => {
  assert.equal(__test.parseServiceAccount({ FIREBASE_SA_CLIENT_EMAIL: "x@y",
    FIREBASE_SA_PRIVATE_KEY: "k" }), null);
  assert.equal(__test.parseServiceAccount({ FIREBASE_SERVICE_ACCOUNT_JSON: "{فاسد" }), null);
  const pem = privateKey.export({ type: "pkcs8", format: "pem" });
  const sa = __test.parseServiceAccount({ FIREBASE_SA_CLIENT_EMAIL: "a@b.iam.gserviceaccount.com",
    FIREBASE_SA_PRIVATE_KEY: pem.replace(/\n/g, "\\n") });
  assert.equal(sa.source, "split");
  oauthAssertion = null;
  const tok = await __test.getServiceAccountToken(
    { FIREBASE_SA_CLIENT_EMAIL: "fresh@example.iam.gserviceaccount.com", FIREBASE_SA_PRIVATE_KEY: pem });
  assert.equal(tok, "sa-mock-token");
  const claims = JSON.parse(Buffer.from(oauthAssertion.split(".")[1], "base64url").toString());
  assert.equal(claims.iss, "fresh@example.iam.gserviceaccount.com");
  assert.equal(claims.scope, "https://www.googleapis.com/auth/datastore");
  assert.equal(claims.aud, "https://oauth2.googleapis.com/token");
  const r = await call("/health");
  assert.equal(r.data.serviceAccountConfigured, true);
  assert.equal(r.data.serviceAccountSource, undefined);
  assert.equal(r.data.shippingZones, true);
  assert.ok(!JSON.stringify(r.data).includes("PRIVATE KEY"));
  const noSa = await call("/health", { envOverride: { FIREBASE_PROJECT_ID: "safaqat-kitabiya", SAFAQAT_BUCKET: bucket } });
  assert.equal(noSa.data.serviceAccountConfigured, false);
});

test("الفاتورة تذكر طريقة الدفع وحالتها ورقم PayPal", () => {
  const inv = __test.buildInvoiceData("order", "o-pay", {
    orderNumber: "SFQ-1", invoiceNumber: "INV-1", total: 100, subtotal: 100,
    paymentMode: "paypal_online", paymentStatus: "paid", paypalCaptureId: "CAP123",
    items: [{ title: "كتاب", qty: 1, unitPrice: 100 }]
  }, null, "c@example.com");
  assert.deepEqual(inv.payment, { method: "PayPal", status: "مدفوع", txn: "CAP123", mode: "paypal_online" });
  const cod = __test.paymentInfoOf({ paymentMode: "whatsapp_cod", paymentStatus: "unpaid" });
  assert.equal(cod.method, "الدفع عند الاستلام");
  assert.equal(cod.status, "يُدفع عند الاستلام");
  const pdf = new TextDecoder("latin1").decode(__test.buildInvoicePdf(inv));
  assert.ok(pdf.startsWith("%PDF"));
});

test("حراسة انحدار: منع 500 INTERNAL_ERROR في admin shipping وحماية المناطق المحفوظة من المسح", async () => {
  const prevFetch = globalThis.fetch;
  const adminTok = token("a1", "safaqatkitabiya@gmail.com");
  const staffProtoTok = token("s2", "staffproto@example.com");
  const staffBadPermsTok = token("s3", "staffbadperms@example.com");
  const emptyBucket = makeBucket();
  const fsEnv = { FIREBASE_PROJECT_ID: "safaqat-kitabiya", SAFAQAT_BUCKET: emptyBucket };
  let rawDocs = {};

  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    if (url.includes("googleapis.com/service_accounts")) return Response.json({ keys: [jwk] });
    const m = /firestore\.googleapis\.com\/v1\/projects\/[^/]+\/databases\/\(default\)\/documents\/([^?]+)/.exec(url);
    if (!m) return prevFetch(input, init);
    const key = decodeURIComponent(m[1]);
    if (rawDocs[key]) {
      return new Response(rawDocs[key], { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return Response.json({ error: { status: "NOT_FOUND" } }, { status: 404 });
  };

  try {
    // 1) صلاحيات موروثة (toString/valueOf/constructor/hasOwnProperty) + mapValue:null/arrayValue:null لا ترمي 500
    assert.deepEqual(
      __test.normalizePermissions({ toString: true, valueOf: true, constructor: true, hasOwnProperty: true, "shipping.view": true }),
      { "settings.shipping_view": true }
    );
    rawDocs = {
      "admin_accounts/safaqatkitabiya@gmail.com": JSON.stringify({
        fields: {
          active: { booleanValue: true },
          permissions: { mapValue: { fields: { toString: { booleanValue: true }, valueOf: { booleanValue: true }, "settings.shipping": { booleanValue: true } } } },
          extra: { mapValue: null },
          tags: { arrayValue: null }
        }
      }),
      "staff_accounts/safaqatkitabiya@gmail.com": JSON.stringify({
        fields: { active: { booleanValue: true }, permissions: { mapValue: null }, list: { arrayValue: { values: "bad" } } }
      }),
      "staff_accounts/staffproto@example.com": JSON.stringify({
        fields: {
          active: { booleanValue: true },
          role: { stringValue: "admin" },
          permissions: { mapValue: { fields: { constructor: { booleanValue: true }, hasOwnProperty: { booleanValue: true }, "shipping.view": { booleanValue: true } } } },
          tags: { arrayValue: null }
        }
      }),
      "staff_accounts/staffbadperms@example.com": JSON.stringify({
        fields: { active: { booleanValue: true }, permissions: { arrayValue: { values: [{ stringValue: "settings.shipping" }] } } }
      }),
      // 2) وثيقة settings/shipping محفوظة في Firestore مع mapValue:null وarrayValue:null وconfig فارغ و__proto__ على المستوى الأعلى
      "settings/shipping": JSON.stringify({
        fields: {
          version: { integerValue: "2" },
          __proto__: { nullValue: null },
          config: { mapValue: {} },
          extra: { mapValue: null },
          tags: { arrayValue: null },
          zones: {
            arrayValue: {
              values: [
                {
                  mapValue: {
                    fields: {
                      id: { stringValue: "eg" },
                      name: { stringValue: "مصر" },
                      country: { stringValue: "EG" },
                      price: { integerValue: "55" },
                      enabled: { booleanValue: true },
                      configured: { booleanValue: true }
                    }
                  }
                }
              ]
            }
          }
        }
      })
    };

    __test.resetPhase5StateForTest();
    let r = await call("/admin/shipping", { tok: adminTok, envOverride: fsEnv });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.source, "firestore-sync");
    assert.ok(r.data.total > 1000); // بذرة المدن العربية تندمج فوق المحفوظ دون مساس بسعره
    assert.equal(r.data.zones[0].id, "eg");
    assert.equal(r.data.zones.find((z) => z.id === "eg").price, 55);

    __test.resetPhase5StateForTest();
    r = await call("/admin/shipping", { tok: staffProtoTok, envOverride: fsEnv });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.zones.find((z) => z.id === "eg").price, 55);

    // permissions غير كائنية (مصفوفة) لا ترمي 500 ولا تمنح صلاحية
    __test.resetPhase5StateForTest();
    r = await call("/admin/shipping", { tok: staffBadPermsTok, envOverride: fsEnv });
    assert.equal(r.status, 403);

    // 3) وثيقة settings/shipping بها __proto__ داخل zone.id وبلد constructor: لا 500، ولا سقوط لبذرة فارغة في الإدارة
    rawDocs["settings/shipping"] = "{\"fields\":{\"version\":{\"integerValue\":\"3\"},\"zones\":{\"arrayValue\":{\"values\":[{\"mapValue\":{\"fields\":{\"id\":{\"mapValue\":{\"fields\":{\"__proto__\":{\"nullValue\":null}}}},\"name\":{\"stringValue\":\"تالف\"},\"country\":{\"stringValue\":\"constructor\"}}}},{\"mapValue\":{\"fields\":{\"id\":{\"stringValue\":\"eg\"},\"name\":{\"stringValue\":\"مصر\"},\"country\":{\"stringValue\":\"EG\"},\"price\":{\"integerValue\":\"70\"},\"enabled\":{\"booleanValue\":true},\"configured\":{\"booleanValue\":true}}}}]}}}}";
    __test.resetPhase5StateForTest();
    r = await call("/admin/shipping", { tok: dev, envOverride: fsEnv });
    assert.equal(r.status, 503, JSON.stringify(r.data));
    assert.equal(r.data.code, "SHIPPING_DOC_INVALID");
    assert.ok(Array.isArray(r.data.errors) && r.data.errors.length >= 1);

    // الحفظ الإداري يتوقف أيضاً (503) حمايةً للمناطق والأسعار المحفوظة من المسح
    r = await call("/admin/shipping", { method: "PUT", tok: dev, envOverride: fsEnv, body: { defaultZoneId: "eg" } });
    assert.equal(r.status, 503);
    assert.equal(r.data.code, "SHIPPING_DOC_INVALID");

    // العام يبقى آمناً (200 بذرة غير مضبوطة بلا تفعيل مجاني)
    __test.resetPhase5StateForTest();
    r = await call("/shipping/config", { envOverride: fsEnv });
    assert.equal(r.status, 200);
    assert.equal(r.data.source, "seed");
    assert.equal(r.data.configured, false);

    // country: "constructor" لا يرجع Function أبداً
    const badCountry = __test.sanitizeShippingDoc({
      zones: [{ id: "z1", name: "منطقة", country: "constructor", price: 20, configured: true, enabled: false }]
    });
    assert.equal(badCountry.doc.zones[0].country, "");
    assert.ok(badCountry.errors.some((e) => e.includes("بلد غير معروف")));
  } finally {
    globalThis.fetch = prevFetch;
    __test.resetPhase5StateForTest();
  }
});

test("تسعير ذكي: منطقة > بلد > عام خارج مصر > يُبلَّغ قبل الدفع", () => {
  const z = (o) => ({ price: 0, freeAbove: null, perItem: 0, perKg: 0, etaDaysMin: null, etaDaysMax: null, enabled: true, blocked: false, configured: true, priority: 0, note: "", ...o });
  const doc = { zones: [
    z({ id: "sa-najran", name: "نجران", country: "SA", region: "نجران", city: "", price: 50 }),
    z({ id: "sa", name: "السعودية", country: "SA", region: "", city: "", price: 80 }),
    z({ id: "eg", name: "مصر", country: "EG", region: "", city: "", price: 45 })],
    general: { price: 300, freeAbove: null, perItem: 0, perKg: 0, etaDaysMin: null, etaDaysMax: null, enabled: true, configured: true, includeEgypt: false } };
  let q = __test.computeShippingQuote(doc, { country: "SA", region: "نجران", city: "شرورة" }, { subtotal: 100 });
  assert.equal(q.amount, 50); assert.equal(q.tier, "zone");
  q = __test.computeShippingQuote(doc, { country: "SA", region: "الرياض", city: "" }, { subtotal: 100 });
  assert.equal(q.amount, 80); assert.equal(q.tier, "country");
  q = __test.computeShippingQuote(doc, { country: "FR", region: "باريس", city: "" }, { subtotal: 100 });
  assert.equal(q.amount, 300); assert.equal(q.tier, "general");
  const noGen = { ...doc, general: { ...doc.general, enabled: false } };
  q = __test.computeShippingQuote(noGen, { country: "FR", region: "", city: "" }, { subtotal: 100 });
  assert.equal(q.priced, false); assert.equal(q.orderable, true);
  assert.match(q.message, /قبل موافقتك على الطلب وقبل أي دفع/);
  const egNoCountry = { zones: [], general: doc.general };
  q = __test.computeShippingQuote(egNoCountry, { country: "EG", region: "القاهرة", city: "" }, { subtotal: 100 });
  assert.equal(q.priced, false, "العام لا يشمل مصر افتراضياً");
  q = __test.computeShippingQuote({ zones: [], general: { ...doc.general, includeEgypt: true } },
    { country: "EG", region: "القاهرة", city: "" }, { subtotal: 100 });
  assert.equal(q.amount, 300); assert.equal(q.tier, "general");
});
