// اختبارات محاكاة للجسر: Firestore/R2/بريد وهمية، JWT RS256 حقيقي التوقيع.
// تشغيل: node --test tests/
import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import worker, { __test } from "../_worker.js";

/* ---------- JWT ---------- */
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "test-kid", alg: "RS256", use: "sig" };
function token(uid, email, verified = true) {
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const unsigned = `${enc({ alg: "RS256", kid: "test-kid" })}.${enc({
    aud: "safaqat-kitabiya", iss: "https://securetoken.google.com/safaqat-kitabiya",
    sub: uid, email, email_verified: verified, exp: Math.floor(Date.now() / 1000) + 3600
  })}`;
  const sig = sign("sha256", Buffer.from(unsigned), privateKey).toString("base64url");
  return `${unsigned}.${sig}`;
}
const cust = token("u1", "cust@example.com");
const other = token("u2", "other@example.com");
const staff = token("s1", "staff@example.com");
const dev = token("d1", "rawialshamal@gmail.com");
const unverified = token("u3", "unv@example.com", false);
const notifyStaff = token("n1", "notify@example.com");

/* ---------- Firestore وهمي ---------- */
const db = {
  books: {
    b1: { title: "كتاب الاختبار", authorName: "مؤلف", paperPrice: 100, paperStock: 5, published: true, ebookKey: "books/b1.pdf", authorEmail: "a@example.com", previewPercent: 10, updatedAt: "2026-12-01T00:00:00Z" },
    b2: { title: "مسودة", paperPrice: 50, published: false, ebookKey: "books/b2.pdf" }
  },
  authors: { a1: { name: "مؤلف الاختبار", bio: "نبذة" } },
  contracts: {
    c1: { title: "تعاقد جديد", summary: "ملخص", body: "نص", status: "published", authorId: "a1", authorName: "مؤلف الاختبار", bookId: "b1", bookTitle: "كتاب الاختبار", announcedAt: "2026-12-10" },
    c2: { title: "مسودة تعاقد", summary: "سري", status: "draft" }
  },
  settings: { features: { version: 1, flags: { "contracts.tab": { on: true }, "kontrol.contracts": { on: true }, "store.invoice_email": { on: true }, "store.checkout": { on: true }, "store.guest_checkout": { on: true } } } },
  coupons: { SAVE10: { type: "percent", value: 10, scope: "all", active: true, usedCount: 0, maxUses: 100 } },
  packages: { p1: { name: "VIP شهري", price: 200, durationDays: 30, maxDevices: 3, active: true } },
  users: { u1: { uid: "u1", email: "cust@example.com", displayName: "عميل الاختبار", createdAt: "2026-01-15T00:00:00Z" } },
  staff_accounts: {
    "staff@example.com": { active: true, permissions: { "contracts.create": true } },
    "notify@example.com": { active: true, permissions: {
      "notifications.view": true, "notifications.send_email": true,
      "notifications.send_whatsapp": true, "notifications.templates": true,
      "notifications.bulk": true, "notifications.log": true, "notifications.settings": true
    } }
  },
  orders: {}, subscription_orders: {}, coupon_redemptions: {}, audit_logs: {}, payments: {},
  subscriptions: {}, subscription_devices: {}, books_private: {}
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
let resendCapture = null;
/* محاكاة تعارض معاملات Firestore: نسخة لكل وثيقة، والالتزام بعد قراءة
 * قديمة يفشل 409 كما الحقيقي، لاختبار إعادة محاولة سجل الأجهزة. */
let txSeq = 0;
const txReads = new Map();
const docVersions = new Map();
const bumpVersion = (path) => docVersions.set(path, (docVersions.get(path) || 0) + 1);
const whatsappCapture = [];
/* ---------- PayPal وهمي (Orders API) ---------- */
const paypalOrders = new Map();
let paypalCreateCalls = 0, paypalCaptureCalls = 0, paypalTamperAmount = null;
let lastPaypalCreateBody = null, lastPaypalRequestId = null;
globalThis.fetch = async (input, init = {}) => {
  const url = String(input);
  if (url.includes("googleapis.com/service_accounts")) {
    return Response.json({ keys: [jwk] });
  }
  if (url === "https://oauth2.googleapis.com/token") {
    return Response.json({ access_token: "mock-sa-token", expires_in: 3600 });
  }
  if (url.startsWith("https://api-m.sandbox.paypal.com")) {
    const method = init.method || "GET";
    if (url.endsWith("/v1/oauth2/token")) {
      const expected = "Basic " + Buffer.from("mock-client-id:mock-client-secret").toString("base64");
      if (init.headers.Authorization !== expected) return Response.json({ error: "invalid_client" }, { status: 401 });
      return Response.json({ access_token: "mock-paypal-token", expires_in: 3600 });
    }
    if (init.headers.Authorization !== "Bearer mock-paypal-token") return Response.json({}, { status: 401 });
    lastPaypalRequestId = init.headers["PayPal-Request-Id"] || null;
    if (method === "POST" && url.endsWith("/v2/checkout/orders")) {
      paypalCreateCalls++;
      lastPaypalCreateBody = JSON.parse(init.body);
      const unit = lastPaypalCreateBody.purchase_units[0];
      const id = `PP-ORDER-${paypalCreateCalls}`;
      paypalOrders.set(id, { amount: unit.amount, custom_id: unit.custom_id, captured: false });
      return Response.json({
        id, status: "CREATED",
        purchase_units: [{ custom_id: unit.custom_id, amount: unit.amount }],
        links: [{ rel: "approve", href: `https://www.sandbox.paypal.com/checkoutnow?token=${id}` }]
      }, { status: 201 });
    }
    const capMatch = /\/v2\/checkout\/orders\/([^/]+)\/capture$/.exec(url);
    if (method === "POST" && capMatch) {
      paypalCaptureCalls++;
      const pp = paypalOrders.get(capMatch[1]);
      if (!pp) return Response.json({ name: "RESOURCE_NOT_FOUND" }, { status: 404 });
      pp.captured = true;
      return Response.json({
        id: capMatch[1], status: "COMPLETED",
        purchase_units: [{
          custom_id: pp.custom_id,
          payments: { captures: [{ id: `PP-CAP-${capMatch[1]}`, status: "COMPLETED", amount: { value: paypalTamperAmount || pp.amount.value, currency_code: pp.amount.currency_code } }] }
        }]
      });
    }
    return Response.json({ name: "NOT_MOCKED" }, { status: 404 });
  }
  if (url.startsWith("https://graph.facebook.com/")) {
    const payload = JSON.parse(init.body);
    whatsappCapture.push(payload);
    return Response.json({ messages: [{ id: "wamid." + whatsappCapture.length }] });
  }
  if (url === "https://api.resend.com/emails") {
    resendCapture = JSON.parse(init.body);
    return Response.json({ id: "mock" });
  }
  const m = /firestore\.googleapis\.com\/v1\/projects\/[^/]+\/databases\/\(default\)\/documents(?::(\w+)|\/([^?]+))?(?:\?(.*))?$/.exec(url);
  if (!m) return new Response("not mocked: " + url, { status: 404 });
  const [, action, pathRaw, qs] = m;
  const method = init.method || "GET";
  if (action === "beginTransaction") {
    const id = "tx" + (++txSeq);
    txReads.set(id, new Map());
    return Response.json({ transaction: id });
  }
  if (action === "rollback") {
    txReads.delete(JSON.parse(init.body || "{}").transaction);
    return Response.json({});
  }
  if (action === "commit") {
    const { writes, transaction } = JSON.parse(init.body);
    const reads = txReads.get(transaction);
    for (const w of writes) {
      const p = w.update.name.split("/documents/")[1];
      if (reads?.has(p) && reads.get(p) !== (docVersions.get(p) || 0)) {
        return Response.json({ error: { status: "ABORTED" } }, { status: 409 });
      }
    }
    for (const w of writes) {
      const p = w.update.name.split("/documents/")[1];
      const [col, id] = [p.slice(0, p.indexOf("/")), p.slice(p.indexOf("/") + 1)];
      if (w.currentDocument?.exists === false && db[col]?.[id]) {
        return Response.json({ error: { status: "ALREADY_EXISTS" } }, { status: 409 });
      }
    }
    for (const w of writes) {
      const p = w.update.name.split("/documents/")[1];
      const [col, id] = [p.slice(0, p.indexOf("/")), p.slice(p.indexOf("/") + 1)];
      db[col] = db[col] || {};
      db[col][id] = { ...(db[col][id] || {}), ...fromFs(w.update.fields) };
      // تحويلات Firestore الذرية (increment) كما يطبقها الخادم الحقيقي
      for (const t of w.updateTransforms || []) {
        if (t.increment) {
          const inc = Number(t.increment.integerValue ?? t.increment.doubleValue ?? 0);
          db[col][id][t.fieldPath] = Number(db[col][id][t.fieldPath] || 0) + inc;
        }
      }
      bumpVersion(p);
    }
    txReads.delete(transaction);
    return Response.json({});
  }
  const path = decodeURIComponent(pathRaw || "");
  const parts = path.split("/");
  if (method === "GET" && parts.length === 1) {
    const col = db[parts[0]] || {};
    return Response.json({
      documents: Object.entries(col).map(([id, data]) => ({
        name: `projects/x/databases/(default)/documents/${parts[0]}/${id}`,
        fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, toFs(v)]))
      }))
    });
  }
  if (method === "GET") {
    const txParam = new URLSearchParams(qs || "").get("transaction");
    if (txParam && txReads.has(txParam)) txReads.get(txParam).set(path, docVersions.get(path) || 0);
    const data = db[parts[0]]?.[parts.slice(1).join("/")];
    if (!data) return Response.json({ error: {} }, { status: 404 });
    return Response.json({ fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, toFs(v)])) });
  }
  if (method === "POST") {
    const params = new URLSearchParams(qs || "");
    const id = params.get("documentId") || "auto" + Math.random().toString(36).slice(2, 9);
    db[parts[0]] = db[parts[0]] || {};
    if (db[parts[0]][id]) return Response.json({ error: {} }, { status: 409 });
    db[parts[0]][id] = fromFs(JSON.parse(init.body).fields);
    bumpVersion(`${parts[0]}/${id}`);
    return Response.json({ name: `projects/x/databases/(default)/documents/${parts[0]}/${id}` });
  }
  if (method === "PATCH") {
    const id = parts.slice(1).join("/");
    db[parts[0]][id] = { ...(db[parts[0]][id] || {}), ...fromFs(JSON.parse(init.body).fields) };
    bumpVersion(`${parts[0]}/${id}`);
    return Response.json({});
  }
  return new Response("unhandled", { status: 400 });
};

/* ---------- R2 وهمي ---------- */
const store = new Map();
store.set("books/b1.pdf", { bytes: new Uint8Array(1000).fill(65), type: "application/pdf" });
const bucket = {
  async head(key) {
    const o = store.get(key);
    return o ? { size: o.bytes.length, httpEtag: '"e"', writeHttpMetadata(h) { h.set("Content-Type", o.type); } } : null;
  },
  async get(key, opts) {
    const o = store.get(key);
    if (!o) return null;
    let bytes = o.bytes;
    if (opts?.range) bytes = bytes.slice(opts.range.offset, opts.range.length ? opts.range.offset + opts.range.length : undefined);
    return { body: bytes, size: o.bytes.length, httpEtag: '"e"', writeHttpMetadata(h) { h.set("Content-Type", o.type); } };
  },
  async put(key, body, opts) {
    const bytes = body instanceof Uint8Array ? body : new Uint8Array(await new Response(body).arrayBuffer());
    store.set(key, { bytes, type: opts?.httpMetadata?.contentType || "application/octet-stream" });
  },
  async delete(key) { store.delete(key); },
  async list() { return { objects: [...store.keys()].map((key) => ({ key, size: store.get(key).bytes.length })), truncated: false }; }
};
const env = { FIREBASE_PROJECT_ID: "safaqat-kitabiya", SAFAQAT_BUCKET: bucket };
// بيئة دفع مهيأة بمفاتيح وهمية وحساب خدمة موقّع بمفتاح الاختبار نفسه
const payEnv = {
  ...env,
  PAYPAL_CLIENT_ID: "mock-client-id", PAYPAL_CLIENT_SECRET: "mock-client-secret",
  PAYPAL_MODE: "sandbox", PAYPAL_EGP_PER_USD: "50",
  FIREBASE_SA_CLIENT_EMAIL: "bridge@example.iam.gserviceaccount.com",
  FIREBASE_SA_PRIVATE_KEY: privateKey.export({ type: "pkcs8", format: "pem" })
};
const call = (path, init = {}, e = env) => worker.fetch(new Request("https://api.safaqatkitabiya.com" + path, init), e, {});
const auth = (t) => ({ Authorization: `Bearer ${t}` });
const json = (t, body) => ({ method: "POST", headers: { ...auth(t), "Content-Type": "application/json" }, body: JSON.stringify(body) });

test("health + robots + sitemap ديناميكي بكل المنشور فقط", async () => {
  const h = await (await call("/health")).json();
  assert.equal(h.version, "3.15");
  assert.equal(h.deviceLimitEnforced, true);
  assert.equal(h.fcmConfigured, false);
  assert.equal(h.currencyManagement, true);
  assert.equal(h.featuresStorage, undefined);
  assert.equal(h.notificationsConfigured, false);
  assert.equal(h.whatsappConfigured, undefined);
  assert.equal(h.invoiceLinkConfigured, undefined);
  assert.equal(h.invoiceEmailConfigured, false);
  assert.equal(h.paypalConfigured, undefined); assert.equal(h.providerEncryptionConfigured, undefined);
  const robots = await (await call("/robots.txt")).text();
  assert.match(robots, /Sitemap: https:\/\/api\.safaqatkitabiya\.com\/sitemap\.xml/);
  const sm = await call("/sitemap.xml");
  const xml = await sm.text();
  assert.match(xml, /p=book&amp;id=b1/);
  assert.doesNotMatch(xml, /id=b2/);
  assert.match(xml, /p=author&amp;id=a1/);
  assert.match(xml, /seo\/contract\/c1/);
  assert.doesNotMatch(xml, /contract\/c2/);
  assert.ok(Number(sm.headers.get("X-Sitemap-Count")) >= 7);
});

test("كتالوج وتعاقدات: حقول بيضاء، مسودات محجوبة، SEO", async () => {
  const cat = await (await call("/catalog/books.json")).json();
  assert.equal(cat.count, 1);
  assert.equal(cat.books[0].ebookKey, undefined);
  assert.equal(cat.books[0].authorEmail, undefined);
  const contracts = await (await call("/contracts")).json();
  assert.equal(contracts.count, 1);
  assert.equal(contracts.contracts[0].id, "c1");
  const seo = await (await call("/seo/book/b1")).text();
  assert.match(seo, /كتاب الاختبار/);
  assert.match(seo, /application\/ld\+json/);
  assert.match(seo, /rel="canonical" href="https:\/\/safaqatkitabiya\.com\/\?p=book&amp;id=b1"/);
  const draft = await call("/seo/contract/c2");
  assert.equal(draft.status, 404);
  assert.equal(draft.headers.get("X-Robots-Tag"), "noindex");
  const feats = await (await call("/features")).json();
  assert.equal(feats.flags["store.guest_checkout"], false);
  assert.equal(feats.flags["contracts.tab"], true);
  assert.equal(feats.flags["payments.online"], false); // مطفأ افتراضياً
  assert.equal(feats.flags["payments.cod"], true);
});

test("طلب خادمي: لا ضيف، لا بريد غير موثّق، سعر الخادم وكوبون ذرّي", async () => {
  const body = { items: [{ bookId: "b1", qty: 2, unitPrice: 1 }], couponCode: "SAVE10", customer: { name: "عميل", phone: "01001234567", address: "القاهرة" } };
  assert.equal((await call("/orders/create", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).status, 401);
  assert.equal((await call("/orders/create", json(unverified, body))).status, 401);
  const res = await call("/orders/create", json(cust, body));
  assert.equal(res.status, 201);
  const data = await res.json();
  assert.equal(data.subtotal, 200);
  assert.equal(data.discount, 20);
  assert.equal(data.total, 180);
  assert.equal(data.invoice.status, "queued_provider");
  assert.ok(db.coupon_redemptions["SAVE10_u1"]);
  assert.equal(db.coupons.SAVE10.usedCount, 1);
  // إعادة استخدام الكوبون من نفس العميل تُرفض برسالة واضحة (حد لكل عميل = 1)
  const again = await call("/orders/create", json(cust, body));
  assert.equal(again.status, 409);
  assert.equal((await again.json()).code, "COUPON_PER_CUSTOMER_LIMIT");
  assert.equal(data.shipping, 0); // لا رسم شحن مخترع: 0 صراحة
  // مخزون
  const oos = await call("/orders/create", json(cust, { items: [{ bookId: "b1", qty: 99 }], customer: body.customer }));
  assert.equal(oos.status, 409);
});

test("اشتراك خادمي: السعر والمدة من الباقة لا العميل", async () => {
  const res = await call("/subscriptions/order", json(cust, { packageId: "p1", price: 1, durationDays: 9999, customerName: "عميل" }));
  assert.equal(res.status, 201);
  const data = await res.json();
  assert.equal(data.total, 200);
  assert.equal(data.durationDays, 30);
});

test("دفع PayPal: مطفأ افتراضياً يرفض فعلياً، وبعد التفعيل تسعير خادمي ومنع تكرار", async () => {
  const orderId = Object.keys(db.orders)[0]; // إجماليه 180 جنيهاً من اختبار الطلب
  const cfgOff = await (await call("/payments/config", {}, payEnv)).json();
  assert.equal(cfgOff.online, false);
  assert.equal(cfgOff.cod, true);
  assert.equal(cfgOff.paypalClientId, null);
  // المفتاح مطفأ: إنشاء وتأكيد مرفوضان حتى مع تهيئة كاملة، وبلا أي نداء PayPal
  const offCreate = await call("/payments/paypal/create", json(cust, { kind: "order", orderId }), payEnv);
  assert.equal(offCreate.status, 403);
  assert.equal((await offCreate.json()).code, "FEATURE_DISABLED");
  assert.equal((await call("/payments/paypal/capture", json(cust, { kind: "order", orderId, paypalOrderId: "PP-X" }), payEnv)).status, 403);
  assert.equal(paypalCreateCalls, 0);
  // طلب جديد بطريقة PayPal والمفتاح مطفأ يُرفض أيضاً ولا يُكتب
  const ordersBefore = Object.keys(db.orders).length;
  const offOrder = await call("/orders/create", json(cust, {
    items: [{ bookId: "b1", qty: 1 }], paymentMode: "paypal",
    customer: { name: "عميل", phone: "01001234567", address: "القاهرة" }
  }));
  assert.equal(offOrder.status, 403);
  assert.equal(Object.keys(db.orders).length, ordersBefore);

  // تفعيل المطور للمفتاح
  assert.equal((await call("/admin/features", json(dev, { key: "payments.online", on: true }))).status, 200);
  const cfgOn = await (await call("/payments/config", {}, payEnv)).json();
  assert.equal(cfgOn.online, true);
  assert.equal(cfgOn.configured, true);
  assert.equal(cfgOn.paypalClientId, "mock-client-id");
  // لا ضيف ولا بريد غير موثّق
  assert.equal((await call("/payments/paypal/create", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ orderId }) }, payEnv)).status, 401);
  assert.equal((await call("/payments/paypal/create", json(unverified, { orderId }), payEnv)).status, 401);
  // تهيئة ناقصة: بلا أسرار PayPal ثم بلا حساب خدمة
  const noCfg = await call("/payments/paypal/create", json(cust, { orderId }), env);
  assert.equal(noCfg.status, 503);
  assert.equal((await noCfg.json()).code, "PAYMENT_NOT_CONFIGURED");
  const noSa = await call("/payments/paypal/create", json(cust, { orderId }),
    { ...env, PAYPAL_CLIENT_ID: "mock-client-id", PAYPAL_CLIENT_SECRET: "mock-client-secret", PAYPAL_EGP_PER_USD: "50" });
  assert.equal(noSa.status, 503);
  assert.equal((await noSa.json()).code, "SERVICE_ACCOUNT_REQUIRED");

  // إنشاء: مبلغ العميل المزور يُتجاهل؛ 180 جنيهاً ÷ 50 = 3.60 دولار خادمياً
  const created = await call("/payments/paypal/create", json(cust, { kind: "order", orderId, amount: 999, currency: "EGP" }), payEnv);
  assert.equal(created.status, 201);
  const createdData = await created.json();
  assert.equal(createdData.amount, "3.60");
  assert.equal(createdData.currency, "USD");
  assert.equal(createdData.egpTotal, 180);
  assert.equal(lastPaypalCreateBody.purchase_units[0].amount.value, "3.60");
  assert.match(lastPaypalRequestId, /-create-1$/);
  const paymentDoc = db.payments[createdData.paymentId];
  assert.equal(paymentDoc.status, "created");
  assert.equal(paymentDoc.amountCents, 360);
  // تكرار الإنشاء يرجع المحاولة نفسها بلا طلب PayPal ثانٍ
  const dupCreate = await (await call("/payments/paypal/create", json(cust, { kind: "order", orderId }), payEnv)).json();
  assert.equal(dupCreate.duplicate, true);
  assert.equal(dupCreate.paypalOrderId, createdData.paypalOrderId);
  assert.equal(paypalCreateCalls, 1);
  // تأكيد: غير الصاحب 403، رقم PayPal خاطئ 409، ثم نجاح يوسم الطلب مدفوعاً
  assert.equal((await call("/payments/paypal/capture", json(other, { kind: "order", orderId, paypalOrderId: createdData.paypalOrderId }), payEnv)).status, 403);
  const wrong = await call("/payments/paypal/capture", json(cust, { kind: "order", orderId, paypalOrderId: "PP-WRONG" }), payEnv);
  assert.equal(wrong.status, 409);
  const captured = await call("/payments/paypal/capture", json(cust, { kind: "order", orderId, paypalOrderId: createdData.paypalOrderId }), payEnv);
  assert.equal(captured.status, 200);
  const capturedData = await captured.json();
  assert.equal(capturedData.status, "paid");
  assert.equal(capturedData.invoice.status, "queued_provider");
  assert.equal(db.orders[orderId].status, "paid");
  assert.equal(db.orders[orderId].paymentStatus, "paid");
  assert.equal(db.payments[createdData.paymentId].status, "captured");
  // تأكيد مكرر: نتيجة مسجلة بلا التقاط ثانٍ؛ وإنشاء جديد على مدفوع 409
  const dupCapture = await (await call("/payments/paypal/capture", json(cust, { kind: "order", orderId, paypalOrderId: createdData.paypalOrderId }), payEnv)).json();
  assert.equal(dupCapture.duplicate, true);
  assert.equal(paypalCaptureCalls, 1);
  assert.equal((await call("/payments/paypal/create", json(cust, { kind: "order", orderId }), payEnv)).status, 409);

  // اشتراك: مبلغ التقاط مخالف يُحال للمراجعة ولا يوسم مدفوعاً
  const subId = Object.keys(db.subscription_orders)[0]; // 200 جنيه = 4.00 دولار
  const subPay = await (await call("/payments/paypal/create", json(cust, { kind: "subscription", orderId: subId }), payEnv)).json();
  assert.equal(subPay.amount, "4.00");
  paypalTamperAmount = "0.01";
  const mismatch = await call("/payments/paypal/capture", json(cust, { kind: "subscription", orderId: subId, paypalOrderId: subPay.paypalOrderId }), payEnv);
  assert.equal(mismatch.status, 409);
  assert.equal((await mismatch.json()).code, "AMOUNT_MISMATCH");
  assert.notEqual(db.subscription_orders[subId].paymentStatus, "paid");
  assert.equal(db.payments[subPay.paymentId].status, "review_required");
  paypalTamperAmount = null;
  assert.equal((await call("/payments/paypal/capture", json(cust, { kind: "subscription", orderId: subId, paypalOrderId: subPay.paypalOrderId }), payEnv)).status, 409);

  // اشتراك جديد بطريقة PayPal: pending_payment ثم دفع ناجح
  const sub2 = await (await call("/subscriptions/order", json(cust, { packageId: "p1", paymentMode: "paypal", customerName: "عميل" }))).json();
  assert.equal(db.subscription_orders[sub2.orderId].status, "pending_payment");
  assert.equal(db.subscription_orders[sub2.orderId].paymentMode, "paypal_online");
  const sub2Pay = await (await call("/payments/paypal/create", json(cust, { kind: "subscription", orderId: sub2.orderId }), payEnv)).json();
  const sub2Cap = await call("/payments/paypal/capture", json(cust, { kind: "subscription", orderId: sub2.orderId, paypalOrderId: sub2Pay.paypalOrderId }), payEnv);
  assert.equal(sub2Cap.status, 200);
  assert.equal(db.subscription_orders[sub2.orderId].status, "activated");
  assert.equal(db.subscriptions["cust@example.com"].status, "active");
  assert.ok(Date.parse(db.subscriptions["cust@example.com"].expiresAt) > Date.now());

  // الدفع عند الاستلام باقٍ بجانب الإلكتروني
  const cod = await (await call("/orders/create", json(cust, {
    items: [{ bookId: "b1", qty: 1 }],
    customer: { name: "عميل", phone: "01001234567", address: "القاهرة" }
  }))).json();
  assert.equal(db.orders[cod.orderId].status, "pending_whatsapp");
  assert.equal(db.orders[cod.orderId].paymentMode, "whatsapp_cod");

  // إطفاء المفتاح يعيد الرفض الفعلي
  assert.equal((await call("/admin/features", json(dev, { key: "payments.online", on: false }))).status, 200);
  assert.equal((await call("/payments/paypal/create", json(cust, { kind: "order", orderId: cod.orderId }), payEnv)).status, 403);
  const cfgOff2 = await (await call("/payments/config", {}, payEnv)).json();
  assert.equal(cfgOff2.online, false);
  assert.equal(cfgOff2.paypalClientId, null);
});

test("فاتورة PDF عربية: حفظ خاص، تحميل صاحبها فقط، إرسال عند توفر المزود", async () => {
  const orderId = Object.keys(db.orders)[0];
  const pdfRes = await call(`/invoices/${orderId}.pdf`, { headers: auth(cust) });
  assert.equal(pdfRes.status, 200);
  const bytes = new Uint8Array(await pdfRes.arrayBuffer());
  assert.equal(new TextDecoder().decode(bytes.slice(0, 5)), "%PDF-");
  assert.ok(bytes.length > 30000, "خط عربي مضمّن");
  assert.equal((await call(`/invoices/${orderId}.pdf`, { headers: auth(other) })).status, 403);
  const mailEnv = { ...env, RESEND_API_KEY: "mock-key", INVOICE_FROM_EMAIL: "info@safaqatkitabiya.com" };
  const sent = await (await call("/invoices/email", json(cust, { orderId }), mailEnv)).json();
  assert.equal(sent.invoice.status, "sent");
  assert.equal(resendCapture.to[0], "cust@example.com");
  assert.match(resendCapture.text, /دار صفقات كتابية/);
  assert.ok(resendCapture.attachments[0].content.length > 1000);
});

test("صلاحيات دقيقة: موظف التعاقدات لا يرفع كتباً ولا يحذف بلا صلاحية", async () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
  const up = (t, folder, name = "x.png", bytes = png, type = "image/png") => {
    const fd = new FormData();
    fd.set("file", new File([bytes], name, { type }));
    fd.set("folder", folder);
    return call("/upload", { method: "POST", headers: auth(t), body: fd });
  };
  assert.equal((await up(staff, "public/contracts")).status, 200);
  assert.equal((await up(staff, "books", "b.pdf", new TextEncoder().encode("%PDF-1.7 x"), "application/pdf")).status, 403);
  assert.equal((await up(staff, "public/covers")).status, 403);
  const contractKey = [...store.keys()].find((k) => k.startsWith("public/contracts/"));
  const del = await call("/delete", json(staff, { key: contractKey }));
  assert.equal(del.status, 403);
  const devDel = await call("/delete", json(dev, { key: contractKey }));
  assert.equal(devDel.status, 200);
});

test("إيصال خاص جديد: صاحبه فقط", async () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9]);
  const fd = new FormData();
  fd.set("file", new File([png], "receipt.png", { type: "image/png" }));
  fd.set("folder", "private/receipts");
  const up = await (await call("/upload", { method: "POST", headers: auth(cust), body: fd })).json();
  assert.match(up.url, /\/receipts\/u1\//);
  const path = new URL(up.url).pathname;
  assert.equal((await call(path, { headers: auth(cust) })).status, 200);
  assert.equal((await call(path, { headers: auth(other) })).status, 403);
  assert.equal((await call(path)).status, 401);
});

test("مفاتيح الميزات: تبديل للمطور فقط", async () => {
  assert.equal((await call("/admin/features", json(staff, { key: "design.glass_v2", on: true }))).status, 403);
  const ok = await call("/admin/features", json(dev, { key: "design.glass_v2", on: true }));
  assert.equal(ok.status, 200);
  assert.equal(db.settings.features.flags["design.glass_v2"].on, true);
  assert.equal((await call("/admin/features", json(dev, { key: "store.guest_checkout", on: true }))).status, 400);
  // مفاتيح أقسام المتجر والإشعارات العامة من سجل الكنترول مقبولة لا «مجهولة»
  assert.equal((await call("/admin/features", json(dev, { key: "store.section.reviews", on: false }))).status, 200);
  assert.equal(db.settings.features.flags["store.section.reviews"].on, false);
  // خريطة عميل كاملة تُتجاهل: حالة الخادم هي الحقيقة، فلا يقلب تبديلٌ
  // واحد مفاتيح أخرى بقيم قديمة، والضيف يبقى مطفأً والمجهول غائباً
  const full = await call("/admin/features", json(dev, {
    key: "kontrol.inventory", on: true,
    flags: {
      "kontrol.inventory": { on: true },
      "store.section.reviews": { on: true },
      "store.guest_checkout": { on: true },
      "unknown.key": { on: true }
    }
  }));
  assert.equal(full.status, 200);
  assert.equal(db.settings.features.flags["kontrol.inventory"].on, true);
  assert.equal(db.settings.features.flags["store.section.reviews"].on, false);
  assert.equal(db.settings.features.flags["store.guest_checkout"].on, false);
  assert.equal(db.settings.features.flags["unknown.key"], undefined);
  // الحفظ في R2 الخاص بالجسر (بلا سر حساب خدمة في env الاختبار) والقراءة منه
  assert.equal(ok.status, 200);
  const okBody = await (await call("/admin/features", json(dev, { key: "design.glass_v2", on: true }))).json();
  assert.equal(okBody.via, "r2");
  const mine = await (await call("/admin/features", { headers: auth(dev) })).json();
  assert.equal(mine.source, "r2");
  assert.equal(mine.flags["design.glass_v2"].on, true);
  // قراءة كل المفاتيح لفريق الكنترول فقط، لا للعميل
  assert.equal((await call("/admin/features", { headers: auth(staff) })).status, 200);
  assert.equal((await call("/admin/features", { headers: auth(cust) })).status, 403);
  assert.equal((await call("/admin/features")).status, 401);
  // العامة تعكس R2 فوراً، ووثيقة المفاتيح لا تُحذف من مستعرض الملفات
  const pub = await (await call("/features")).json();
  assert.equal(pub.flags["design.glass_v2"], true);
  assert.equal((await call("/delete", json(dev, { key: "private/settings/features.json" }))).status, 403);
  // إعادة الحالة كما كانت لبقية الاختبارات
  await call("/admin/features", json(dev, { key: "kontrol.inventory", on: false }));
  await call("/admin/features", json(dev, { key: "design.glass_v2", on: false }));
});

test("انحدار مرحلة 1: معاينة مقتطعة وRange وCORS مقيد", async () => {
  const prev = await call("/read?bookId=b1&preview=1");
  assert.equal(prev.status, 200);
  assert.equal((await prev.arrayBuffer()).byteLength, 100);
  const ranged = await call("/read?bookId=b1&preview=1", { headers: { Range: "bytes=90-500" } });
  assert.equal(ranged.status, 206);
  assert.equal((await ranged.arrayBuffer()).byteLength, 10);
  assert.equal((await call("/read?bookId=b1&preview=1", { headers: { Range: "bytes=100-" } })).status, 416);
  const evil = await call("/health", { headers: { Origin: "https://evil.example" } });
  assert.equal(evil.headers.get("Access-Control-Allow-Origin"), null);
  const good = await call("/health", { headers: { Origin: "https://safaqatkitabiya.com" } });
  assert.equal(good.headers.get("Access-Control-Allow-Origin"), "https://safaqatkitabiya.com");
});

/* ---------- v3.6: مركز تحديثات العملاء ---------- */

test("إشعارات نقية: قالب آمن، هاتف دولي/محلي، حدث→قالب، رابط موقّع", async () => {
  const rendered = __test.renderNotificationTemplate(
    "مرحباً {{customerName}} طلب {{orderNumber}} {{unknown}}",
    { customerName: "<b>عميل</b>", orderNumber: "A1" }
  );
  assert.match(rendered, /<b>عميل<\/b>/); // النص الخام؛ التهريب عند بناء HTML البريد
  assert.doesNotMatch(rendered, /unknown/);
  assert.equal(__test.normalizePhone("01001234567").e164, "+201001234567");
  assert.equal(__test.normalizePhone("0501234567").e164, "+966501234567");
  assert.equal(__test.normalizePhone("771234567").e164, "+967771234567");
  assert.equal(__test.normalizePhone("00447712345678").e164, "+447712345678");
  assert.equal(__test.normalizePhone("12345").valid, false);
  assert.equal(__test.eventTemplateKey("paid"), "payment_received");
  assert.equal(__test.eventTemplateKey("shipped"), "shipped");
  assert.equal(__test.eventTemplateKey("nope"), null);
  assert.equal(Object.keys(__test.DEFAULT_NOTIFICATION_TEMPLATES).length, 13);
  // بلا سر توقيع لا رابط عاماً
  assert.equal(await __test.createInvoiceLink({}, "https://api.example.com", "order", "o1", "u1"), "");
  const linkEnv = { NOTIFY_LINK_SECRET: "test-link-secret-123456" };
  const link = await __test.createInvoiceLink(linkEnv, "https://api.example.com", "order", "o1", "u1");
  const verified = await __test.verifyInvoiceLinkToken(linkEnv, link.split("/invoices/link/")[1]);
  assert.equal(verified.orderId, "o1");
  assert.equal(await __test.verifyInvoiceLinkToken(linkEnv, link.split("/invoices/link/")[1] + "x"), null);
});

test("مركز التحديثات: حالة/قوالب/إعدادات بصلاحيات، وإرسال بلا مزود = queued بلا ادعاء", async () => {
  db.orders.o1 = {
    userId: "u1", userEmail: "cust@example.com", orderNumber: "SQ-1001",
    status: "confirmed", paymentStatus: "pending", total: 180,
    customer: { name: "عميل الاختبار", phone: "01001234567", email: "cust@example.com" },
    items: [{ title: "كتاب الاختبار", qty: 1, unitPrice: 180 }]
  };
  // بلا صلاحية
  assert.equal((await call("/notifications/status", { headers: auth(staff) })).status, 403);
  assert.equal((await call("/notifications/status")).status, 401);
  const status = await (await call("/notifications/status", { headers: auth(notifyStaff) })).json();
  assert.equal(status.providers.email.configured, false);
  assert.equal(status.providers.whatsapp.configured, false);
  assert.equal(status.flags["kontrol.customer_updates"], true);
  assert.equal(status.flags["notifications.bulk"], false);
  assert.equal(status.settings.events.shipped.email, true);

  const templates = await (await call("/notifications/templates", { headers: auth(notifyStaff) })).json();
  assert.match(templates.templates.order_confirmed.body, /\{\{orderNumber\}\}/);
  const putTpl = await call("/notifications/templates", {
    method: "PUT", headers: { ...auth(notifyStaff), "Content-Type": "application/json" },
    body: JSON.stringify({ templates: { shipped: { subject: "شُحن {{orderNumber}}", body: "طلبكم {{orderNumber}} في الطريق يا {{customerName}}." } } })
  });
  assert.equal(putTpl.status, 200);
  const templates2 = await (await call("/notifications/templates", { headers: auth(notifyStaff) })).json();
  assert.equal(templates2.templates.shipped.subject, "شُحن {{orderNumber}}");
  assert.equal(templates2.templates.shipped.overridden, true);

  const putSettings = await call("/notifications/settings", {
    method: "PUT", headers: { ...auth(notifyStaff), "Content-Type": "application/json" },
    body: JSON.stringify({ settings: { emailProvider: "auto", whatsappMode: "text", events: { delayed: { enabled: true, email: true, whatsapp: false } } } })
  });
  assert.equal(putSettings.status, 200);
  assert.equal((await putSettings.json()).settings.events.delayed.whatsapp, false);

  // إرسال بريد بلا مزود: queued_provider + سجل + إشعار داخل الحساب + تنبيه إدارة
  const send = await (await call("/notifications/send", json(notifyStaff, {
    kind: "order", orderId: "o1", templateKey: "order_confirmed",
    channels: ["email"], idempotencyKey: "test-send-1"
  }))).json();
  assert.equal(send.results[0].status, "queued_provider");
  const logId = send.results[0].logId;
  assert.equal(db.notification_log[logId].status, "queued_provider");
  assert.equal(db.notification_log[logId].actorEmail, "notify@example.com");
  assert.ok(Object.keys(db.users).some((k) => k.startsWith("ntf_"))); // محاكاة Firestore تسطّح المسار المتداخل
  assert.ok(Object.values(db.admin_alerts).some((a) => a.logId === logId));
  // تكرار بنفس مفتاح عدم التكرار لا يرسل ثانية
  const dup = await (await call("/notifications/send", json(notifyStaff, {
    kind: "order", orderId: "o1", templateKey: "order_confirmed",
    channels: ["email"], idempotencyKey: "test-send-1"
  }))).json();
  assert.equal(dup.results[0].duplicate, true);

  // سجل قابل للبحث
  const log = await (await call("/notifications/log?search=SQ-1001", { headers: auth(notifyStaff) })).json();
  assert.ok(log.items.some((i) => i.id === logId));

  // إعادة محاولة بعد تهيئة Resend تنجح على السجل نفسه
  const mailEnv = { ...env, RESEND_API_KEY: "test-resend-key", NOTIFY_FROM_EMAIL: "info@safaqatkitabiya.com" };
  const retry = await (await call("/notifications/retry", json(notifyStaff, { logId }), mailEnv)).json();
  assert.equal(retry.results[0].status, "sent");
  assert.equal(db.notification_log[logId].status, "sent");
  assert.equal(resendCapture.to[0], "cust@example.com");
  assert.match(resendCapture.html, /SQ-1001/);
});

test("واتساب يدوي فقط: قناة API تُتخطى، وتسجيل يدوي صادق في السجل وحساب العميل", async () => {
  whatsappCapture.length = 0;
  const send = await (await call("/notifications/send", json(notifyStaff, {
    kind: "order", orderId: "o1", templateKey: "invoice_issued",
    channels: ["whatsapp"], attachInvoice: true, idempotencyKey: "test-wa-manual-1"
  }))).json();
  assert.equal(send.results[0].status, "skipped");
  assert.equal(send.results[0].error, "whatsapp_manual_only");
  assert.equal(whatsappCapture.length, 0); // لا أي نداء Meta API

  const hook = await call("/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=x&hub.challenge=CH42");
  assert.equal(hook.status, 410);

  const manual = await (await call("/notifications/manual-log", json(notifyStaff, {
    kind: "order", orderId: "o1", templateKey: "shipped",
    confirmedSent: true, idempotencyKey: "manual-test-1"
  }))).json();
  assert.equal(manual.status, "manual_sent");
  assert.equal(manual.savedToAccount, true);
  assert.equal(db.notification_log[manual.logId].channel, "whatsapp_manual");
  assert.equal(db.notification_log[manual.logId].provider, "manual_wa_me");
  const dup = await (await call("/notifications/manual-log", json(notifyStaff, {
    kind: "order", orderId: "o1", templateKey: "shipped",
    confirmedSent: true, idempotencyKey: "manual-test-1"
  }))).json();
  assert.equal(dup.duplicate, true);
  const opened = await (await call("/notifications/manual-log", json(notifyStaff, {
    kind: "order", orderId: "o1", templateKey: "preparing",
    confirmedSent: false, idempotencyKey: "manual-test-2"
  }))).json();
  assert.equal(opened.status, "manual_opened"); // فُتح فقط، لا ادعاء إرسال

  // حدث تلقائي: بريد فقط وبمفتاح حدث+طلب+حالة بلا تكرار
  const ev = await (await call("/notifications/event", json(notifyStaff, {
    kind: "order", orderId: "o1", event: "delayed", channels: ["email"]
  }))).json();
  assert.equal(ev.results.length, 1);
  assert.equal(ev.results[0].channel, "email");
  const evDup = await (await call("/notifications/event", json(notifyStaff, {
    kind: "order", orderId: "o1", event: "delayed", channels: ["email"]
  }))).json();
  assert.equal(evDup.results[0].duplicate, true);
});

test("تفضيلات/تسويقي/جماعي/اختبار مطور: حدود صارمة", async () => {
  // إلغاء تسويقي يمنع general ولا يمنع معاملة
  db.users.u1 = { ...db.users.u1, notificationPrefs: { marketing: false, whatsappOptIn: false } };
  const marketing = await (await call("/notifications/send", json(notifyStaff, {
    kind: "order", orderId: "o1", templateKey: "general", channels: ["email"],
    idempotencyKey: "test-mkt-1"
  }))).json();
  assert.equal(marketing.results[0].status, "skipped");
  assert.equal(marketing.results[0].error, "marketing_opt_out");
  const transactional = await (await call("/notifications/send", json(notifyStaff, {
    kind: "order", orderId: "o1", templateKey: "shipped", channels: ["email", "whatsapp"],
    idempotencyKey: "test-tx-1"
  }))).json();
  assert.equal(transactional.results[0].status, "queued_provider"); // بريد معاملة يمر (بلا مزود)
  assert.equal(transactional.results[1].status, "skipped"); // واتساب: يدوي فقط، لا API
  assert.equal(transactional.results[1].error, "whatsapp_manual_only");
  db.users.u1 = { ...db.users.u1, notificationPrefs: {} };

  // جماعي خلف مفتاح مطفأ افتراضياً ثم يعمل بعد تفعيل المطور
  const bulkBody = { kind: "order", orderIds: ["o1"], templateKey: "general", channels: ["email"], marketing: false, idempotencyKey: "bulk-1" };
  assert.equal((await call("/notifications/bulk", json(notifyStaff, bulkBody))).status, 403);
  assert.equal((await call("/admin/features", json(dev, { key: "notifications.bulk", on: true }))).status, 200);
  const bulk = await (await call("/notifications/bulk", json(notifyStaff, bulkBody))).json();
  assert.equal(bulk.count, 1);
  assert.equal(bulk.summary.queued_provider, 1);
  assert.equal((await call("/admin/features", json(dev, { key: "notifications.bulk", on: false }))).status, 200);

  // اختبار: للمطور فقط ولوجهته من البيئة فقط
  assert.equal((await call("/notifications/test", json(notifyStaff, { channel: "email" }))).status, 403);
  const noDest = await call("/notifications/test", json(dev, { channel: "email" }));
  assert.equal(noDest.status, 400);
  assert.equal((await noDest.json()).code, "TEST_RECIPIENT_NOT_CONFIGURED");
  const testSend = await (await call("/notifications/test", json(dev, { channel: "email" }),
    { ...env, TEST_NOTIFY_EMAIL: "dev-test@example.com" })).json();
  assert.equal(testSend.status, "queued_provider"); // لا مزود بريد في هذه البيئة
});

test("إصلاحات تدقيق: حارس آخر دفع، مفتاح تلقائي رئيسي، افتراضيات إدارة، مساعد كنترول", async () => {
  // افتراضيات الإدارة بلا محاسبة/منح/مفاتيح
  const defaults = __test.adminDefaultPermissions();
  assert.equal(defaults["orders.view"], true);
  assert.equal(defaults["accounting.view"], undefined);
  assert.equal(defaults["access.grant"], undefined);
  assert.equal(defaults["features.toggle"], undefined);
  // لا إطفاء لآخر وسيلة دفع فعّالة (PayPal غير مهيأ في env الأساسي)
  const codOff = await call("/admin/features", json(dev, { key: "payments.cod", on: false }));
  assert.equal(codOff.status, 409);
  assert.equal((await codOff.json()).code, "LAST_PAYMENT_METHOD");
  // المفتاح الرئيسي للتحديثات التلقائية يفرضه الجسر
  assert.equal((await call("/admin/features", json(dev, { key: "notifications.auto", on: false }))).status, 200);
  const ev = await (await call("/notifications/event", json(notifyStaff, {
    kind: "order", orderId: "o1", event: "shipped"
  }))).json();
  assert.equal(ev.skipped, true);
  assert.equal(ev.reason, "auto_disabled");
  assert.equal((await call("/admin/features", json(dev, { key: "notifications.auto", on: true }))).status, 200);
  // مساعد الكنترول: بلا توكن فريق يُرفض، وسياق عام لا يُحقن
  const noAuth = await call("/ai/chat", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message: "وين الرواتب؟", mode: "kontrol", context: "سر" })
  });
  assert.equal(noAuth.status, 403);
});

test("إصلاحات مركز التحديثات 2026-12-16: متغيرات/بريد/عملة/فاتورة/انتهاء", () => {
  const order = { ticketCode: "SFQ-SUB-1", invoiceNumber: "SFQ-SUB-1", packageName: "باقة شهرية", durationDays: 30, createdAt: "2026-12-01T00:00:00Z", subscriptionActivatedAt: "2026-12-02T00:00:00Z", total: 0, currency: "EGP", customerName: "عميل", userEmail: "c@example.com" };
  const vars = __test.notificationVars(order, "subscription", "sub1", null, __test.sanitizeNotificationSettings({ supportEmail: "support@safaqatkitabiya.com" }), {});
  assert.equal(vars.supportEmail, "info@safaqatkitabiya.com");
  assert.equal(vars.total, "0.00 جنيه مصري");
  assert.equal(vars.currency, "EGP");
  assert.notEqual(vars.invoiceNumber, vars.orderNumber);
  assert.match(vars.invoiceNumber, /^INV-20261201-[0-9A-F]{8}$/);
  assert.equal(vars.subscriptionEnd, "2027-01-01");
  assert.match(vars.subscriptionEndLine, /2027-01-01/);
  const rendered = __test.renderNotificationTemplate("{{trackingLine}}\n{{subscriptionEndLine}}\n{{unknownThing}}\nsupport@safaqatkitabiya.com", vars);
  assert.doesNotMatch(rendered, /\{\{|support@/);
  assert.match(rendered, /info@safaqatkitabiya\.com/);
  const inv = __test.buildInvoiceData("subscription", "sub1", order, null, "c@example.com");
  assert.equal(inv.number, vars.invoiceNumber);
  assert.equal(inv.currency, "EGP");
});

test("هوية البريد: شعار دائم ومرسل مؤسسي وReply-To", async () => {
  const src = await import("node:fs").then((fs) => fs.readFileSync(new URL("../_worker.js", import.meta.url), "utf8"));
  assert.match(src, /api\.safaqatkitabiya\.com\/email\/safaqat-logo\.jpg/);
  assert.match(src, /دار صفقات كتابية للنشر والتوزيع/);
  assert.match(src, /reply_to: EMAIL_BRAND\.fromEmail/);
  // قالب الشعار يُبنى في مسار إرسال واحد لكل المزودين (فاتورة وتحديثات)
  assert.match(src, /buildBrandedEmailHtml\(msg\.subject, msg\.body, msg\.cta \|\| null\)/);
  assert.match(src, /dispatchNotificationEmail\(env, null, \{/);
});

test("كوبونات: سقف وفئة/فرع وبداية وانتهاء وحد عميل ومنع جمع وشحن خادمي", async () => {
  const cust9 = token("u9", "nine@example.com");
  db.books.b3 = { title: "كتاب فئة أولى", paperPrice: 100, paperStock: 9, published: true, categoryId: "cat1", category: "روايات", branchId: "br1", branchName: "فرع أول" };
  db.books.b4 = { title: "كتاب فئة ثانية", paperPrice: 100, paperStock: 9, published: true, categoryId: "cat2", category: "تاريخ", branchId: "br2", branchName: "فرع ثانٍ" };
  db.bundles = { bnd1: { title: "باكج اختبار", bundlePrice: 150, bookIds: ["b3", "b4"], active: true } };
  const customer = { name: "عميل", phone: "01001234567", address: "القاهرة" };
  const future = new Date(Date.now() + 864e5).toISOString();
  const past = new Date(Date.now() - 864e5).toISOString();
  Object.assign(db.coupons, {
    CAP50: { type: "percent", value: 50, maxDiscount: 30, scope: "all", active: true, usedCount: 0, perCustomerLimit: 2 },
    CAT10: { type: "percent", value: 10, scope: "categories", categoryIds: ["cat1"], active: true, usedCount: 0 },
    BR10: { type: "fixed", value: 10, scope: "branches", branchIds: ["br2"], active: true, usedCount: 0 },
    SOON: { type: "percent", value: 10, scope: "all", active: true, usedCount: 0, startsAt: future },
    GONE: { type: "percent", value: 10, scope: "all", active: true, usedCount: 0, expiresAt: past }
  });

  // سقف الخصم: 50% من 200 = 100 تُقص عند 30؛ مبلغ/شحن العميل يُتجاهلان
  const capBody = { items: [{ bookId: "b3", qty: 2, unitPrice: 1 }], couponCode: "CAP50",
    total: 1, discount: 999, shipping: 999, customer };
  const cap1 = await (await call("/orders/create",
    { ...json(cust9, capBody), headers: { ...auth(cust9), "Content-Type": "application/json", "Idempotency-Key": "cap-order-1" } })).json();
  assert.equal(cap1.subtotal, 200);
  assert.equal(cap1.discount, 30);
  assert.equal(cap1.shipping, 0);
  assert.equal(cap1.total, 170);
  // سجل استخدام غني
  const redemption = db.coupon_redemptions["CAP50_u9"];
  assert.equal(redemption.discount, 30);
  assert.equal(redemption.orderId, cap1.orderId);
  assert.equal(redemption.userEmail, "nine@example.com");
  assert.ok(redemption.redeemedAt);
  assert.equal(db.coupons.CAP50.usedCount, 1);

  // تكرار بنفس مفتاح عدم التكرار: نفس الطلب بلا استهلاك كوبون ثانٍ
  const dup = await (await call("/orders/create",
    { ...json(cust9, capBody), headers: { ...auth(cust9), "Content-Type": "application/json", "Idempotency-Key": "cap-order-1" } })).json();
  assert.equal(dup.duplicate, true);
  assert.equal(dup.orderId, cap1.orderId);
  assert.equal(db.coupons.CAP50.usedCount, 1);

  // حد لكل عميل = 2: ثانية تنجح وثالثة تُرفض برسالة واضحة
  assert.equal((await call("/orders/create", json(cust9, capBody))).status, 201);
  const third = await call("/orders/create", json(cust9, capBody));
  assert.equal(third.status, 409);
  assert.equal((await third.json()).code, "COUPON_PER_CUSTOMER_LIMIT");

  // فئة: الخصم على كتب الفئة فقط (100 من 200)؛ فرع لا يطابق يُرفض
  const cat = await (await call("/orders/create", json(cust9, {
    items: [{ bookId: "b3", qty: 1 }, { bookId: "b4", qty: 1 }], couponCode: "CAT10", customer }))).json();
  assert.equal(cat.discount, 10);
  const brMiss = await call("/orders/create", json(cust9, {
    items: [{ bookId: "b3", qty: 1 }], couponCode: "BR10", customer }));
  assert.equal(brMiss.status, 400);
  assert.equal((await brMiss.json()).code, "COUPON_SCOPE");
  const brHit = await (await call("/orders/create", json(cust9, {
    items: [{ bookId: "b4", qty: 1 }], couponCode: "BR10", customer }))).json();
  assert.equal(brHit.discount, 10);

  // بداية مستقبلية وانتهاء ومنع جمع أكثر من كوبون
  const soon = await call("/orders/create", json(cust9, { items: [{ bookId: "b3", qty: 1 }], couponCode: "SOON", customer }));
  assert.equal((await soon.json()).code, "COUPON_NOT_STARTED");
  const gone = await call("/orders/create", json(cust9, { items: [{ bookId: "b3", qty: 1 }], couponCode: "GONE", customer }));
  assert.equal((await gone.json()).code, "COUPON_EXPIRED");
  const stacked = await call("/orders/create", json(cust9, {
    items: [{ bookId: "b3", qty: 1 }], couponCodes: ["CAT10", "BR10"], customer }));
  assert.equal(stacked.status, 400);
  assert.equal((await stacked.json()).code, "COUPON_STACKING_NOT_ALLOWED");

  // شحن خادمي من إعداد المطور فقط + باكج بسعر خادمي
  const shipEnv = { ...env, SHIPPING_FLAT_EGP: "30" };
  const shipped = await (await call("/orders/create", json(cust9, {
    items: [{ bookId: "bnd1", type: "bundle", qty: 1, unitPrice: 1 }], shipping: 0, customer }), shipEnv)).json();
  assert.equal(shipped.subtotal, 150);
  assert.equal(shipped.shipping, 30);
  assert.equal(shipped.total, 180);
  const pubCfg = await (await call("/payments/config", {}, shipEnv)).json();
  assert.deepEqual(pubCfg.shipping, { flat: 30, flatEgp: 30, currency: "EGP", configured: true });
});

test("PayPal: إعداد مطور بلا سر، تدقيق كامل، وتغيّر إجمالي الطلب يوقف الالتقاط", async () => {
  const cust9 = token("u9", "nine@example.com");
  // نقطة إعداد المطور: العميل ممنوع، والمطور يرى القيم غير السرية فقط
  assert.equal((await call("/admin/payments/config", { headers: auth(cust9) }, payEnv)).status, 403);
  const devCfgRes = await call("/admin/payments/config", { headers: auth(dev) }, payEnv);
  assert.equal(devCfgRes.status, 200);
  const devCfgText = await devCfgRes.text();
  assert.doesNotMatch(devCfgText, /mock-client-secret/);
  const devCfg = JSON.parse(devCfgText);
  assert.equal(devCfg.egpPerUsd, 50);
  assert.equal(devCfg.mode, "sandbox");
  assert.equal(devCfg.shippingFlatEgp, 0);
  assert.equal(devCfg.shippingConfigured, false);
  assert.match(devCfg.howToChange, /PAYPAL_EGP_PER_USD/);
  assert.match(devCfg.howToChange, /SHIPPING_FLAT_EGP/);

  assert.equal((await call("/admin/features", json(dev, { key: "payments.online", on: true }))).status, 200);
  const customer = { name: "عميل", phone: "01001234567", address: "القاهرة" };
  const order = await (await call("/orders/create", json(cust9, {
    items: [{ bookId: "b1", qty: 1 }], paymentMode: "paypal", customer }))).json();
  const created = await (await call("/payments/paypal/create",
    json(cust9, { kind: "order", orderId: order.orderId, amount: 0.01 }), payEnv)).json();
  assert.equal(created.amount, "2.00"); // 100 جنيه / 50، مبلغ العميل متجاهَل

  // تلاعب بإجمالي الطلب بعد إنشاء الدفعة: الالتقاط يُرفض قبل أي خصم
  db.orders[order.orderId].total = 1;
  const tampered = await call("/payments/paypal/capture",
    json(cust9, { kind: "order", orderId: order.orderId, paypalOrderId: created.paypalOrderId }), payEnv);
  assert.equal(tampered.status, 409);
  assert.equal((await tampered.json()).code, "ORDER_TOTAL_CHANGED");
  assert.notEqual(db.orders[order.orderId].paymentStatus, "paid");
  db.orders[order.orderId].total = 100;

  const actions = Object.values(db.audit_logs).map((a) => a.action);
  for (const expected of ["payments.create", "payments.mismatch", "payments.capture"]) {
    assert.ok(actions.includes(expected), `سجل تدقيق ${expected}`);
  }
  // إطفاء المفتاح يعيد الحالة الافتراضية: لا دفع عام
  assert.equal((await call("/admin/features", json(dev, { key: "payments.online", on: false }))).status, 200);
});

test("تجربة وإلغاء تجديد خادميان: المدة من الباقة لا العميل", async () => {
  db.packages.p1.trialDays = 7;
  const cust8 = token("u8", "eight@example.com");
  const trial = await (await call("/subscriptions/trial",
    json(cust8, { packageId: "p1", durationDays: 999, total: 500 }))).json();
  assert.equal(trial.durationDays, 7);
  assert.equal(trial.total, 0);
  assert.equal(trial.shipping, 0);
  assert.equal(db.subscription_orders[trial.orderId].kind, "trial");
  const cancel = await (await call("/subscriptions/cancel-auto-renew", json(cust8, { total: 500 }))).json();
  assert.equal(cancel.total, 0);
  assert.equal(db.subscription_orders[cancel.orderId].kind, "cancel_auto_renew");
});

/* ---------- v3.12 (أصلها v3.8): اشتراك + حد أجهزة فعلي + منع تسريب ebookKey ---------- */

test("منطق نقي: نشاط الاشتراك وحد الأجهزة ومعرف الجهاز", () => {
  const future = new Date(Date.now() + 86400000).toISOString();
  const past = new Date(Date.now() - 86400000).toISOString();
  assert.equal(__test.isSubscriptionDocActive({ status: "active", expiresAt: future }), true);
  assert.equal(__test.isSubscriptionDocActive({ status: "active", expiresAt: past }), false);
  assert.equal(__test.isSubscriptionDocActive({ status: "active", expiresAt: null }), true); // مفتوح بقرار كنترول
  assert.equal(__test.isSubscriptionDocActive({ status: "active", expiresAt: "ليس-تاريخاً" }), false); // فاسد = مغلق
  assert.equal(__test.isSubscriptionDocActive({ status: "suspended", expiresAt: future }), false);
  assert.equal(__test.isSubscriptionDocActive(
    { status: "active", expiresAt: future, email: "x@example.com" },
    { uid: "u1", email: "cust@example.com" }), false);
  assert.equal(__test.validDeviceLimit(3), 3);
  assert.equal(__test.validDeviceLimit(0), null);
  assert.equal(__test.validDeviceLimit(999), null);
  assert.equal(__test.validDeviceLimit("x"), null);
  assert.equal(__test.isValidDeviceId("dev_abc12345"), true);
  assert.equal(__test.isValidDeviceId("short"), false);
  assert.equal(__test.isValidDeviceId("../etc/passwd"), false);
});

test("أجهزة: تسجيل حتى الحد، رفض فوقه، خروج يحرر مقعداً، وبوابة /read الكامل والتنزيل", async () => {
  db.settings.runtime = { defaultMaxDevices: 4 };
  db.subscriptions["cust@example.com"] = {
    email: "cust@example.com", status: "active", packageId: "p1", maxDevices: 5, maxDevicesOverride: 2,
    expiresAt: new Date(Date.now() + 30 * 86400000).toISOString()
  };
  const devH = (t, d) => ({ headers: { ...auth(t), "X-Device-Id": d } });

  assert.equal((await call("/devices")).status, 401);
  const empty = await (await call("/devices", { headers: auth(cust) })).json();
  assert.equal(empty.subscriptionActive, true);
  assert.equal(empty.maxDevices, 2);
  assert.equal(empty.limitSource, "subscription_override");
  assert.equal(empty.deviceCount, 0);

  // بلا اشتراك: القائمة تعرض حد إعداد الكنترول، والتسجيل مرفوض
  const otherList = await (await call("/devices", { headers: auth(other) })).json();
  assert.equal(otherList.subscriptionActive, false);
  assert.equal(otherList.maxDevices, 4);
  assert.equal(otherList.limitSource, "kontrol_runtime");
  assert.equal((await call("/devices/register", json(other, { deviceId: "dev_other001" }))).status, 403);
  assert.equal((await call("/devices/register", json(cust, { deviceId: "x" }))).status, 400);

  const regA = await call("/devices/register", json(cust, { deviceId: "dev_aaaa0001", name: "هاتف", platform: "android" }));
  assert.equal(regA.status, 201);
  assert.equal((await call("/devices/register", json(cust, { deviceId: "dev_bbbb0002" }))).status, 201);
  // جهاز جديد فوق الحد: رفض صريح مع القائمة، بلا إخلاء تلقائي
  const over = await call("/devices/register", json(cust, { deviceId: "dev_cccc0003" }));
  assert.equal(over.status, 403);
  const overData = await over.json();
  assert.equal(overData.code, "DEVICE_LIMIT_REACHED");
  assert.equal(overData.maxDevices, 2);
  assert.equal(overData.devices.length, 2);
  // إعادة تسجيل جهاز قائم لا تستهلك مقعداً
  const again = await (await call("/devices/register", json(cust, { deviceId: "dev_aaaa0001" }))).json();
  assert.equal(again.alreadyRegistered, true);
  assert.equal(again.deviceCount, 2);

  // التسليم الكامل: بلا جهاز 400، بجهاز فوق الحد 403، بجهاز مسجل كامل
  const noDev = await call("/read?bookId=b1", { headers: auth(cust) });
  assert.equal(noDev.status, 400);
  assert.equal((await noDev.json()).code, "DEVICE_ID_REQUIRED");
  const overRead = await call("/read?bookId=b1", devH(cust, "dev_cccc0003"));
  assert.equal(overRead.status, 403);
  assert.equal((await overRead.json()).code, "DEVICE_LIMIT_REACHED");
  const full = await call("/read?bookId=b1", devH(cust, "dev_aaaa0001"));
  assert.equal(full.status, 200);
  assert.equal(full.headers.get("X-Access-Mode"), "full");
  assert.equal(full.headers.get("X-Max-Devices"), "2");
  assert.equal((await full.arrayBuffer()).byteLength, 1000);
  // التنزيل الكامل بنفس البوابة واسم ملف بلا مفتاح R2
  const dl = await call("/read?bookId=b1&download=1", devH(cust, "dev_aaaa0001"));
  assert.equal(dl.status, 200);
  assert.match(dl.headers.get("Content-Disposition"), /attachment; filename="b1\.pdf"/);
  assert.doesNotMatch(dl.headers.get("Content-Disposition"), /books\//);
  assert.equal((await call("/read?bookId=b1&download=1", devH(cust, "dev_cccc0003"))).status, 403);
  // معاينة صريحة تبقى مقتطعة حتى للمشترك ولا تستهلك مقعداً
  const prev = await call("/read?bookId=b1&preview=1", devH(cust, "dev_cccc0003"));
  assert.equal(prev.status, 200);
  assert.equal(prev.headers.get("X-Access-Mode"), "preview");
  assert.equal((await prev.arrayBuffer()).byteLength, 100);

  // خروج جهاز يحرر مقعداً فوراً للجهاز المرفوض سابقاً
  const out = await (await call("/devices/logout", json(cust, { deviceId: "dev_bbbb0002" }))).json();
  assert.equal(out.revoked, true);
  assert.equal(out.deviceCount, 1);
  assert.equal((await call("/read?bookId=b1", devH(cust, "dev_cccc0003"))).status, 200); // تسجيل تلقائي عند القراءة
  const list = await (await call("/devices?deviceId=dev_cccc0003", { headers: auth(cust) })).json();
  assert.equal(list.deviceCount, 2);
  assert.equal(list.devices.find((d) => d.deviceId === "dev_cccc0003").current, true);
  // إلغاء بـDELETE أيضاً
  const del = await (await call("/devices/dev_cccc0003", { method: "DELETE", headers: auth(cust) })).json();
  assert.equal(del.revoked, true);
  assert.equal(del.deviceCount, 1);
});

test("حد الأجهزة: سقوط للباقة ثم إعداد الكنترول، واشتراك منتهٍ/فاسد لا يسلّم كاملاً", async () => {
  const pkgUser = token("u7", "pkg@example.com");
  db.subscriptions["pkg@example.com"] = {
    email: "pkg@example.com", status: "active", packageId: "p1", // بلا maxDevices: من الباقة (3)
    expiresAt: new Date(Date.now() + 86400000).toISOString()
  };
  const pkgList = await (await call("/devices", { headers: auth(pkgUser) })).json();
  assert.equal(pkgList.maxDevices, 3);
  assert.equal(pkgList.limitSource, "package");

  const rtUser = token("u8", "rt@example.com");
  db.subscriptions["rt@example.com"] = {
    email: "rt@example.com", status: "active", packageId: "custom", maxDevices: 999, // فاسد: لا يوسّع
    expiresAt: new Date(Date.now() + 86400000).toISOString()
  };
  const rtList = await (await call("/devices", { headers: auth(rtUser) })).json();
  assert.equal(rtList.maxDevices, 4);
  assert.equal(rtList.limitSource, "kontrol_runtime");

  const expiredUser = token("u9", "expired@example.com");
  db.subscriptions["expired@example.com"] = {
    email: "expired@example.com", status: "active", maxDevices: 5,
    expiresAt: new Date(Date.now() - 86400000).toISOString()
  };
  const brokenUser = token("u10", "broken@example.com");
  db.subscriptions["broken@example.com"] = {
    email: "broken@example.com", status: "active", maxDevices: 5, expiresAt: "غير-صالح"
  };
  for (const t of [expiredUser, brokenUser]) {
    assert.equal((await call("/devices/register", json(t, { deviceId: "dev_zzzz0009" }))).status, 403);
    const read = await call("/read?bookId=b1", { headers: { ...auth(t), "X-Device-Id": "dev_zzzz0009" } });
    assert.equal(read.status, 403);
    assert.equal((await read.json()).code, "SUBSCRIPTION_REQUIRED");
  }
});

test("منع تسريب ebookKey: كتالوج/SEO/مستعرض خزنة، وأولوية books_private بحساب خدمة", async () => {
  // غلاف ملوث برابط مفتاح محمي لا يخرج في الكتالوج ولا SEO
  db.books.b1.coverUrl = "https://api.safaqatkitabiya.com/books/b1.pdf";
  const catText = await (await call("/catalog/books.json")).text();
  assert.doesNotMatch(catText, /books\/b1\.pdf/);
  assert.doesNotMatch(catText, /ebookKey/);
  const seoText = await (await call("/seo/book/b1")).text();
  assert.doesNotMatch(seoText, /books\/b1\.pdf/);
  delete db.books.b1.coverUrl;

  // موظف storage.view لا يرى مفاتيح الكتب؛ المطور يراها
  db.staff_accounts["storage@example.com"] = { active: true, permissions: { "storage.view": true } };
  const storageStaff = token("s9", "storage@example.com");
  const staffFiles = await (await call("/admin/files?prefix=books", { headers: auth(storageStaff) })).json();
  assert.equal(staffFiles.files.some((f) => f.key.startsWith("books/")), false);
  const devFiles = await (await call("/admin/files?prefix=books", { headers: auth(dev) })).json();
  assert.equal(devFiles.files.some((f) => f.key === "books/b1.pdf"), true);

  // books_private (بحساب خدمة) تتقدم على وثيقة الكتاب في اشتقاق المفتاح
  const devH = { headers: { ...auth(cust), "X-Device-Id": "dev_aaaa0001" } };
  db.books_private.b1 = { ebookKey: "books/b1.pdf" };
  assert.equal((await call("/read?bookId=b1", devH, payEnv)).status, 200);
  db.books_private.b1 = { ebookKey: "books/missing.pdf" };
  assert.equal((await call("/read?bookId=b1", devH, payEnv)).status, 404);
  delete db.books_private.b1;
});


test("سباق تسجيل جهازين على آخر مقعد: واحد فقط ينجح ذرّياً", async () => {
  // cust عنده جهاز واحد (dev_aaaa0001) والحد 2: مقعد واحد متبقٍ
  const [r1, r2] = await Promise.all([
    call("/devices/register", json(cust, { deviceId: "dev_dddd0004" })),
    call("/devices/register", json(cust, { deviceId: "dev_eeee0005" }))
  ]);
  assert.deepEqual([r1.status, r2.status].sort(), [201, 403]);
  const list = await (await call("/devices", { headers: auth(cust) })).json();
  assert.equal(list.deviceCount, 2);
  // تنظيف: إلغاء الفائز وإبقاء الجهاز الأصلي
  const winner = list.devices.find((d) => d.deviceId !== "dev_aaaa0001");
  await call("/devices/logout", json(cust, { deviceId: winner.deviceId }));
});

test("خفض حد الأجهزة يطرد الأحدث، وتجاوز المشترك يتقدم، وطلب بلا حد باقة يأخذ العام", async () => {
  // cust: حد 2 وجهاز واحد مسجل (dev_aaaa0001) من الاختبارات السابقة
  db.subscriptions["cust@example.com"].maxDevicesOverride = 2;
  assert.equal((await call("/devices/register", json(cust, { deviceId: "dev_bbbb0002" }))).status, 201);
  // خفض الحد إلى 1: الأقدم يقرأ، الأحدث يُرفض قراءة وتسجيلاً
  db.subscriptions["cust@example.com"].maxDevicesOverride = 1;
  const devH = (d) => ({ headers: { ...auth(cust), "X-Device-Id": d } });
  assert.equal((await call("/read?bookId=b1", devH("dev_aaaa0001"))).status, 200);
  const overRead = await call("/read?bookId=b1", devH("dev_bbbb0002"));
  assert.equal(overRead.status, 403);
  assert.equal((await overRead.json()).code, "DEVICE_LIMIT_REACHED");
  assert.equal((await call("/devices/register", json(cust, { deviceId: "dev_bbbb0002" }))).status, 403);
  // تجاوز خاص بالمشترك (3) يتقدم على لقطة maxDevices (1)
  db.subscriptions["cust@example.com"].maxDevicesOverride = 3;
  const list = await (await call("/devices", { headers: auth(cust) })).json();
  assert.equal(list.maxDevices, 3);
  assert.equal(list.limitSource, "subscription_override");
  assert.equal((await call("/read?bookId=b1", devH("dev_bbbb0002"))).status, 200);
  db.subscriptions["cust@example.com"].maxDevicesOverride = 2;

  // باقة بلا maxDevices: طلب الاشتراك يأخذ حد الكنترول العام (4 في هذه المحاكاة)
  db.packages.p2 = { name: "VIP سنوي", price: 100, durationDays: 365, active: true };
  const res = await call("/subscriptions/order", json(cust, { packageId: "p2", customerName: "عميل" }));
  assert.equal(res.status, 201);
  const data = await res.json();
  assert.equal(data.maxDevices, 4);
  assert.equal(db.subscription_orders[data.orderId].maxDevices, 4);
});

test("باقة مرنة 1 ثم 3 ثم 5: الثاني مرفوض عند حد جهاز، وتعديل الكنترول يسري والإلغاء يحرر", async () => {
  const u = token("u-flex", "flex@example.com");
  db.packages.pFlex = { name: "مرنة", price: 100, durationDays: 30, maxDevices: 1, maxProfiles: 2, active: true };
  db.subscriptions["flex@example.com"] = {
    email: "flex@example.com", status: "active", packageId: "pFlex", maxDevices: 5,
    expiresAt: new Date(Date.now() + 86400000).toISOString()
  };
  const reg = (d) => call("/devices/register", json(u, { deviceId: d }));
  assert.equal((await reg("dev_flex0001")).status, 201);
  const second = await reg("dev_flex0002");
  assert.equal(second.status, 403);
  assert.equal((await second.json()).code, "DEVICE_LIMIT_REACHED");
  db.packages.pFlex.maxDevices = 3;
  assert.equal((await reg("dev_flex0002")).status, 201);
  assert.equal((await reg("dev_flex0003")).status, 201);
  assert.equal((await reg("dev_flex0004")).status, 403);
  db.packages.pFlex.maxDevices = 5;
  assert.equal((await reg("dev_flex0004")).status, 201);
  assert.equal((await reg("dev_flex0005")).status, 201);
  assert.equal((await reg("dev_flex0006")).status, 403);
  const out = await (await call("/devices/revoke", json(u, { deviceId: "dev_flex0005" }))).json();
  assert.equal(out.revoked, true);
  assert.equal((await reg("dev_flex0006")).status, 201);
  const list = await (await call("/devices", { headers: auth(u) })).json();
  assert.equal(list.maxDevices, 5);
  assert.equal(list.limitSource, "package");
  assert.equal(list.deviceCount, 5);
});
