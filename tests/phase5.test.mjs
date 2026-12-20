// اختبارات انحدار المرحلة 5 للجسر السحابي وقواعد Firestore (5A–5D)
// تشغيل: node --test tests/phase5.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import worker, { __test } from "../_worker.js";

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "p5-kid", alg: "RS256", use: "sig" };

function makeToken(uid, email) {
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const unsigned = `${enc({ alg: "RS256", kid: "p5-kid" })}.${enc({
    aud: "safaqat-kitabiya",
    iss: "https://securetoken.google.com/safaqat-kitabiya",
    sub: uid,
    email,
    email_verified: true,
    exp: Math.floor(Date.now() / 1000) + 3600
  })}`;
  return `${unsigned}.${sign("sha256", Buffer.from(unsigned), privateKey).toString("base64url")}`;
}

const dev = makeToken("dev1", "rawialshamal@gmail.com");
const admin = makeToken("adm1", "safaqatkitabiya@gmail.com");
const alice = makeToken("u_alice", "alice@example.com");
const bob = makeToken("u_bob", "bob@example.com");
const saPem = privateKey.export({ format: "pem", type: "pkcs8" });
const saJson = JSON.stringify({
  client_email: "sa-p5@safaqat-kitabiya.iam.gserviceaccount.com",
  private_key: saPem,
  project_id: "safaqat-kitabiya"
});

const APK_ZIP = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);

function createBucket() {
  const map = new Map();
  return {
    store: map,
    async get(k) {
      const e = map.get(k);
      if (!e) return null;
      return {
        key: k,
        body: new ReadableStream({ start(c) { c.enqueue(e.bytes); c.close(); } }),
        size: e.bytes.byteLength,
        etag: e.etag || "e1",
        httpEtag: `"${e.etag || "e1"}"`,
        uploaded: e.uploaded,
        httpMetadata: e.httpMetadata || {},
        customMetadata: e.customMetadata || {},
        writeHttpMetadata(h) {
          if (e.httpMetadata?.contentType) h.set("Content-Type", e.httpMetadata.contentType);
        },
        async text() { return new TextDecoder().decode(e.bytes); },
        async json() { return JSON.parse(new TextDecoder().decode(e.bytes)); },
        async arrayBuffer() { return e.bytes.buffer.slice(e.bytes.byteOffset, e.bytes.byteOffset + e.bytes.byteLength); }
      };
    },
    async head(k) {
      const e = map.get(k);
      if (!e) return null;
      return {
        key: k,
        size: e.bytes.byteLength,
        etag: e.etag || "e1",
        httpEtag: `"${e.etag || "e1"}"`,
        uploaded: e.uploaded,
        httpMetadata: e.httpMetadata || {},
        customMetadata: e.customMetadata || {},
        writeHttpMetadata(h) {
          if (e.httpMetadata?.contentType) h.set("Content-Type", e.httpMetadata.contentType);
        }
      };
    },
    async put(k, val, opts = {}) {
      if (opts?.onlyIf?.etagDoesNotMatch === "*" && map.has(k)) return null;
      let bytes;
      if (typeof val === "string") bytes = new TextEncoder().encode(val);
      else if (val instanceof Uint8Array) bytes = val;
      else if (val && typeof val.getReader === "function") bytes = new Uint8Array(await new Response(val).arrayBuffer());
      else bytes = new Uint8Array(await new Response(val).arrayBuffer());
      map.set(k, {
        bytes,
        etag: "e" + (map.size + 1),
        uploaded: opts.uploaded || new Date(),
        httpMetadata: opts.httpMetadata || {},
        customMetadata: opts.customMetadata || {}
      });
      return { key: k };
    },
    async delete(k) { map.delete(k); },
    async list({ prefix = "", limit = 1000 } = {}) {
      const objects = [];
      for (const [key, e] of map.entries()) {
        if (!key.startsWith(prefix)) continue;
        objects.push({ key, size: e.bytes.byteLength, etag: e.etag || "e1", uploaded: e.uploaded });
        if (objects.length >= limit) break;
      }
      return { objects, truncated: false };
    }
  };
}

function toFs(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toFs) } };
  if (typeof v === "object") return { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toFs(x)])) } };
  return { stringValue: String(v) };
}
function fromFs(fields = {}) {
  const out = {};
  for (const [k, v] of Object.entries(fields)) {
    if ("stringValue" in v) out[k] = v.stringValue;
    else if ("booleanValue" in v) out[k] = Boolean(v.booleanValue);
    else if ("integerValue" in v) out[k] = Number(v.integerValue);
    else if ("doubleValue" in v) out[k] = Number(v.doubleValue);
    else if ("nullValue" in v) out[k] = null;
    else if ("arrayValue" in v) out[k] = (v.arrayValue.values || []).map((x) => fromFs({ v: x }).v);
    else if ("mapValue" in v) out[k] = fromFs(v.mapValue.fields || {});
  }
  return out;
}

function createMockFirestore() {
  const db = {};
  const versions = new Map();
  const txReads = new Map();
  let txSeq = 0;
  let force429 = false;
  let paypalCaptureCalls = 0;
  const bump = (p) => versions.set(p, (versions.get(p) || 0) + 1);
  const fetchMock = async (input, init = {}) => {
    const url = String(input);
    if (url.includes("googleapis.com/service_accounts")) return Response.json({ keys: [jwk] });
    if (url === "https://oauth2.googleapis.com/token") return Response.json({ access_token: "sa-tok", expires_in: 3600 });
    if (url === "https://api-m.sandbox.paypal.com/v1/oauth2/token") return Response.json({ access_token: "pp-tok", expires_in: 3600 });
    if (url.startsWith("https://api-m.sandbox.paypal.com/v2/checkout/orders/") && url.endsWith("/capture")) {
      paypalCaptureCalls++;
      await new Promise((r) => setTimeout(r, 25));
      const ppId = url.split("/")[6];
      const payment = Object.values(db.payments || {}).find((p) => p.paypalOrderId === ppId);
      const pid = Object.keys(db.payments || {}).find((k) => db.payments[k].paypalOrderId === ppId);
      return Response.json({
        id: ppId,
        purchase_units: [{
          reference_id: pid,
          custom_id: pid,
          payments: { captures: [{ id: "CAP1", status: "COMPLETED", amount: { currency_code: payment.currency, value: payment.amount } }] }
        }]
      });
    }
    if (url.startsWith("https://generativelanguage.googleapis.com/")) {
      return Response.json({ error: { message: "quota" } }, { status: 429 });
    }
    const m = /firestore\.googleapis\.com\/v1\/projects\/[^/]+\/databases\/\(default\)\/documents(?::(\w+)|\/([^?]+))?(?:\?(.*))?$/.exec(url);
    if (!m) return new Response("unmocked: " + url, { status: 404 });
    if (force429) return Response.json({ error: { status: "RESOURCE_EXHAUSTED" } }, { status: 429 });
    const [, action, rawPath, qs] = m;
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
      const { writes = [], transaction } = JSON.parse(init.body || "{}");
      const reads = txReads.get(transaction);
      for (const [rp, rv] of reads?.entries() || []) {
        if ((versions.get(rp) || 0) !== rv) {
          return Response.json({ error: { status: "ABORTED" } }, { status: 409 });
        }
      }
      for (const w of writes) {
        const p = decodeURIComponent(w.update.name.split("/documents/")[1]);
        const slash = p.indexOf("/");
        const [col, id] = [p.slice(0, slash), p.slice(slash + 1)];
        if (w.currentDocument?.exists === false && db[col]?.[id]) {
          return Response.json({ error: { status: "ALREADY_EXISTS" } }, { status: 409 });
        }
      }
      for (const w of writes) {
        const p = decodeURIComponent(w.update.name.split("/documents/")[1]);
        const slash = p.indexOf("/");
        const [col, id] = [p.slice(0, slash), p.slice(slash + 1)];
        db[col] ||= {};
        db[col][id] = { ...(db[col][id] || {}), ...fromFs(w.update.fields) };
        bump(p);
      }
      txReads.delete(transaction);
      return Response.json({});
    }
    const path = decodeURIComponent(rawPath || "");
    const parts = path.split("/");
    const params = new URLSearchParams(qs || "");
    const txId = params.get("transaction");
    if (method === "GET" && parts.length === 1) {
      const col = db[parts[0]] || {};
      return Response.json({
        documents: Object.entries(col).map(([id, data]) => ({
          name: `projects/safaqat-kitabiya/databases/(default)/documents/${parts[0]}/${id}`,
          fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, toFs(v)]))
        }))
      });
    }
    if (method === "GET") {
      const docPath = `${parts[0]}/${parts.slice(1).join("/")}`;
      if (txId && txReads.has(txId)) txReads.get(txId).set(docPath, versions.get(docPath) || 0);
      const data = db[parts[0]]?.[parts.slice(1).join("/")];
      if (!data) return Response.json({ error: {} }, { status: 404 });
      return Response.json({ fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, toFs(v)])) });
    }
    if (method === "POST") {
      const id = params.get("documentId") || "auto_" + Math.random().toString(36).slice(2, 9);
      const col = parts[0];
      db[col] ||= {};
      if (db[col][id]) return Response.json({ error: {} }, { status: 409 });
      db[col][id] = fromFs(JSON.parse(init.body || "{}").fields);
      bump(`${col}/${id}`);
      return Response.json({ name: `projects/safaqat-kitabiya/databases/(default)/documents/${col}/${id}` });
    }
    if (method === "PATCH") {
      const col = parts[0];
      const id = parts.slice(1).join("/");
      db[col] ||= {};
      db[col][id] = { ...(db[col][id] || {}), ...fromFs(JSON.parse(init.body || "{}").fields) };
      bump(`${col}/${id}`);
      return Response.json({});
    }
    return Response.json({});
  };
  return {
    db,
    fetchMock,
    setForce429(v) { force429 = v; },
    getPaypalCaptureCalls() { return paypalCaptureCalls; },
    resetPaypalCaptureCalls() { paypalCaptureCalls = 0; }
  };
}

function createMockEdgeCache() {
  const store = new Map();
  return {
    store,
    async match(req) {
      const key = typeof req === "string" ? req : req.url;
      const entry = store.get(key);
      if (!entry) return undefined;
      return new Response(entry.body.slice(), { status: entry.status, headers: new Headers(entry.headers) });
    },
    async put(req, res) {
      const key = typeof req === "string" ? req : req.url;
      const body = await res.arrayBuffer();
      store.set(key, { status: res.status, headers: [...res.headers.entries()], body });
    },
    async delete(req) {
      const key = typeof req === "string" ? req : req.url;
      return store.delete(key);
    }
  };
}

const mock = createMockFirestore();
globalThis.fetch = mock.fetchMock;
const bucket = createBucket();
const env = {
  FIREBASE_PROJECT_ID: "safaqat-kitabiya",
  SAFAQAT_BUCKET: bucket,
  FIREBASE_SERVICE_ACCOUNT_JSON: saJson,
  PAYPAL_CLIENT_ID: "pp-client",
  PAYPAL_CLIENT_SECRET: "pp-secret",
  PAYPAL_MODE: "sandbox",
  PAYPAL_EGP_PER_USD: "50",
  AI_API_KEY: "AIza-fake-key-for-rate-limit-test"
};

function call(path, init = {}, e = env, ctx = null) {
  const headers = new Headers(init.headers || {});
  if (!headers.has("CF-Connecting-IP")) headers.set("CF-Connecting-IP", "203.0.113.55");
  const reqInit = { ...init, headers };
  if (init.body && typeof init.body.getReader === "function" && !reqInit.duplex) reqInit.duplex = "half";
  return worker.fetch(new Request(`https://api.safaqatkitabiya.com${path}`, reqInit), e, ctx || { waitUntil() {} });
}
async function callWait(path, init = {}, e = env) {
  const pending = [];
  const ctx = { waitUntil(p) { pending.push(Promise.resolve(p).catch(() => {})); } };
  const res = await call(path, init, e, ctx);
  await Promise.all(pending);
  return res;
}

test("5A: حظر رفع HTML/JS وملف متنكر داخل public/apk + CSP sandbox وattachment + البث المباشر وحد 100MB", async () => {
  __test.resetPhase5StateForTest();
  // HTML مباشر مرفوض
  const fdHtml = new FormData();
  fdHtml.set("folder", "public/apk");
  fdHtml.set("file", new File(["<script>alert(1)</script>"], "evil.html", { type: "text/html" }));
  assert.equal((await call("/upload", { method: "POST", headers: { Authorization: `Bearer ${dev}` }, body: fdHtml })).status, 400);

  // HTML متنكر بامتداد apk مرفوض لفحص magic bytes
  const fdFakeApk = new FormData();
  fdFakeApk.set("folder", "public/apk");
  fdFakeApk.set("file", new File(["<html>hi</html>"], "fake.apk", { type: "application/vnd.android.package-archive" }));
  const fakeRes = await call("/upload", { method: "POST", headers: { Authorization: `Bearer ${dev}` }, body: fdFakeApk });
  assert.equal(fakeRes.status, 400);
  assert.equal((await fakeRes.json()).code, "INVALID_PACKAGE");

  // رفض Content-Length > 105MB قبل تحميل الجسم في الذاكرة
  const hugeRes = await call("/upload", {
    method: "POST",
    headers: { Authorization: `Bearer ${dev}`, "Content-Length": String(120 * 1024 * 1024), "Content-Type": "application/vnd.android.package-archive" },
    body: APK_ZIP
  });
  assert.equal(hugeRes.status, 413);

  // رفع بالبث المباشر (بدون multipart/formData)
  const rawRes = await call("/upload?folder=public/apk&filename=saad-test.apk", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${dev}`,
      "Content-Type": "application/vnd.android.package-archive",
      "Content-Length": String(APK_ZIP.byteLength)
    },
    body: new ReadableStream({ start(c) { c.enqueue(APK_ZIP); c.close(); } })
  });
  assert.equal(rawRes.status, 200);
  const rawData = await rawRes.json();
  assert.equal(rawData.streaming, true);
  assert.equal(rawData.contentType, "application/vnd.android.package-archive");

  // خدمة APK تعيد CSP sandbox وContent-Disposition: attachment وnosniff
  const serveApk = await call(`/${rawData.key}`);
  assert.equal(serveApk.status, 200);
  assert.equal(serveApk.headers.get("Content-Security-Policy"), "sandbox; default-src 'none'");
  assert.match(serveApk.headers.get("Content-Disposition") || "", /^attachment;/);
  assert.equal(serveApk.headers.get("X-Content-Type-Options"), "nosniff");

  // حتى ملف HTML مخزّن مسبقاً في R2 يُخدم معزولاً بـ sandbox + attachment
  await bucket.put("public/apk/legacy.html", "<h1>x</h1>", { httpMetadata: { contentType: "text/html" } });
  const serveHtml = await call("/public/apk/legacy.html");
  assert.equal(serveHtml.headers.get("Content-Security-Policy"), "sandbox; default-src 'none'");
  assert.match(serveHtml.headers.get("Content-Disposition") || "", /^attachment;/);
});

test("5A: عدم تسريب updatedBy/lastBackup.by/note في الردود العامة وبقاؤها في مسارات الإدارة", async () => {
  __test.resetPhase5StateForTest();
  await bucket.put("private/settings/currency.json", JSON.stringify({
    version: 2, source: "kontrol", baseCurrency: "EGP", baseSymbol: "ج.م", baseLabel: "جنيه مصري",
    methods: { cod: { label: "عند الاستلام", currency: "STORE" }, bank_transfer: { label: "بنك", currency: "STORE" },
      paypal: { label: "PayPal", currency: "USD", rate: 50, rateFrom: "EGP", rateTo: "USD", rateSource: "البنك", rateDate: "2026-12-01" } },
    shippingFlat: 40, shippingConfigured: true,
    updatedBy: "secret-dev@example.com", updatedAt: "2026-12-01T00:00:00Z",
    lastBackup: { id: "cur_1", by: "secret-admin@example.com", at: "2026-12-01T00:00:00Z" }
  }));
  await bucket.put("private/settings/preview.json", JSON.stringify({
    imageUrl: "https://safaqatkitabiya.com/og.jpg", title: "صفقات", description: "وصف",
    updatedBy: "secret-dev@example.com", updatedAt: "2026-12-01T00:00:00Z", version: 1
  }));
  await bucket.put("private/settings/shipping.json", JSON.stringify({
    version: 1, source: "kontrol", requireZone: false, defaultZoneId: "eg", currency: "EGP",
    zones: [{ id: "eg", name: "مصر", country: "EG", region: "", city: "", price: 50,
      enabled: true, blocked: false, configured: true, priority: 1, note: "ملاحظة داخلية سرية لشركة الشحن" }],
    updatedBy: "secret-dev@example.com", updatedAt: "2026-12-01T00:00:00Z"
  }));
  await bucket.put("private/catalog/books.json", JSON.stringify({
    items: [{ id: "b1", title: "كتاب", authorId: "a1", authorName: "مؤلف", hasEbook: false, isFree: false, paperPrice: 100 }],
    authors: [{ id: "a1", name: "مؤلف" }], cachedAt: new Date().toISOString()
  }));

  for (const path of ["/currency", "/features", "/catalog/books.json", "/settings/preview", "/shipping/config", "/payments/config"]) {
    const text = await (await call(path)).text();
    assert.ok(!text.includes("secret-dev@example.com"), `تسريب updatedBy في ${path}`);
    assert.ok(!text.includes("secret-admin@example.com"), `تسريب lastBackup.by في ${path}`);
    assert.ok(!text.includes("ملاحظة داخلية سرية"), `تسريب note في ${path}`);
    assert.ok(!text.includes('"updatedBy"'), `حقل updatedBy ظاهر في ${path}`);
  }
  const admCur = await (await call("/admin/currency", { headers: { Authorization: `Bearer ${dev}` } })).json();
  assert.equal(admCur.currency.updatedBy, "secret-dev@example.com");
  assert.equal(admCur.currency.lastBackup.by, "secret-admin@example.com");
  const admShip = await (await call("/admin/shipping", { headers: { Authorization: `Bearer ${dev}` } })).json();
  assert.equal(admShip.zones[0].note, "ملاحظة داخلية سرية لشركة الشحن");
});

test("5A: qty NaN/0/سالب/عشري مرفوض، وتدوير sessionId لا يتجاوز حد /ai/chat، ورفض JWT الخام في الكوكي", async () => {
  __test.resetPhase5StateForTest();
  mock.db.books = { b1: { title: "كتاب", published: true, paperPrice: 100, paperStock: 10 } };
  for (const badQty of ["abc", 0, -2, 1.5, 100, true, null]) {
    assert.ok(Number.isNaN(__test.parseOrderQty(badQty)) === (badQty !== null), `qty=${badQty}`);
    if (badQty === null) continue;
    const ordRes = await call("/orders/create", {
      method: "POST",
      headers: { Authorization: `Bearer ${alice}`, "Content-Type": "application/json" },
      body: JSON.stringify({ items: [{ bookId: "b1", qty: badQty }], customer: { name: "أليس", phone: "01001234567", address: "القاهرة" } })
    });
    assert.equal(ordRes.status, 400, `يجب رفض qty=${String(badQty)} في /orders/create`);
    const qRes = await call("/shipping/quote", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ country: "EG", items: [{ id: "b1", qty: badQty }] })
    });
    assert.equal(qRes.status, 400, `يجب رفض qty=${String(badQty)} في /shipping/quote`);
  }

  // تدوير sessionId من نفس IP لا يتجاوز حد 15/دقيقة على /ai/chat
  let got429 = false;
  for (let i = 0; i < 16; i++) {
    const res = await call("/ai/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.88" },
      body: JSON.stringify({ message: "مرحباً", sessionId: `rot-${i}-${Math.random()}` })
    });
    if (res.status === 429) {
      got429 = true;
      assert.ok(Number(res.headers.get("Retry-After")) >= 1);
      break;
    }
  }
  assert.equal(got429, true, "تدوير sessionId يجب ألا يتجاوز حد /ai/chat");

  // غياب R2: لا تخزين JWT الخام في safaqat_session
  const noR2Env = { FIREBASE_PROJECT_ID: "safaqat-kitabiya" };
  const sPost = await call("/session/bridge", { method: "POST", headers: { Authorization: `Bearer ${alice}` } }, noR2Env);
  assert.equal(sPost.status, 503);
  assert.equal(sPost.headers.get("Set-Cookie"), null);
  const sGetRawJwt = await call("/session/me", { headers: { Cookie: `safaqat_session=${alice}` } });
  assert.equal(sGetRawJwt.status, 401);
  assert.match(sGetRawJwt.headers.get("Set-Cookie") || "", /Max-Age=0/);
  const sGetTraversal = await call("/session/me", { headers: { Cookie: "safaqat_session=../settings/features" } });
  assert.equal(sGetTraversal.status, 401);

  // إخفاء وحماية private/subscriptions وprivate/subscription-cache وشرطات مكررة
  assert.equal(__test.isAlwaysHiddenFileKey("private//sessions/abc.json"), true);
  assert.equal(__test.isAlwaysHiddenFileKey("private/subscription-cache/x.json"), true);
  assert.equal(__test.isProtectedSystemKey("private/subscriptions/u1.json"), true);
  assert.equal((await call("/admin/files?prefix=private//sessions/", { headers: { Authorization: `Bearer ${dev}` } })).status, 403);

  // توافق CORS: لا Allow-Credentials لأصل غريب + السماح بـ Idempotency-Key للأصل المعتمد
  const evil = await call("/health", { headers: { Origin: "https://evil.example" } });
  assert.equal(evil.headers.get("Access-Control-Allow-Origin"), null);
  assert.equal(evil.headers.get("Access-Control-Allow-Credentials"), null);
  const good = await call("/health", { headers: { Origin: "https://safaqatkitabiya.com" } });
  assert.equal(good.headers.get("Access-Control-Allow-Origin"), "https://safaqatkitabiya.com");
  assert.equal(good.headers.get("Access-Control-Allow-Credentials"), "true");
  assert.match(good.headers.get("Access-Control-Allow-Headers") || "", /Idempotency-Key/);

  // توافق صلاحيات الشحن القديمة مع احترام السحب الصريح false
  const permsLegacy = __test.normalizePermissions({ "shipping.view": true, "shipping.edit": true });
  assert.equal(permsLegacy["settings.shipping_view"], true);
  assert.equal(permsLegacy["settings.shipping"], true);
  const permsRevoked = __test.normalizePermissions({ "shipping.edit": true, "settings.shipping": false });
  assert.equal(permsRevoked["settings.shipping"], undefined);
});

test("5A+5B: PayPal saConfigured مع JSON وفحص الإجمالي لغير EGP + منع سباقات الكوبون والمخزون والتجربة وتمديد PayPal", async () => {
  __test.resetPhase5StateForTest();
  await bucket.delete("private/settings/shipping.json");
  await bucket.delete("private/settings/currency.json");
  // saConfigured يتعرف على FIREBASE_SERVICE_ACCOUNT_JSON وحده
  const ppCfg = __test.paypalConfig({
    FIREBASE_SERVICE_ACCOUNT_JSON: saJson,
    PAYPAL_CLIENT_ID: "cid", PAYPAL_CLIENT_SECRET: "sec", PAYPAL_EGP_PER_USD: "50"
  });
  assert.equal(ppCfg.saConfigured, true);

  // تفعيل payments.online
  await call("/admin/features", {
    method: "POST",
    headers: { Authorization: `Bearer ${dev}`, "Content-Type": "application/json" },
    body: JSON.stringify({ key: "payments.online", on: true })
  });

  // 1) تخطي فحص الإجمالي لغير EGP (طلب SAR عُدّل إجماليه بعد إنشاء الدفعة)
  mock.db.orders = {
    ord_sar: { userId: "u_alice", userEmail: "alice@example.com", total: 200, currency: "SAR", status: "pending_payment", paymentStatus: "unpaid" }
  };
  const sarPayId = await (async () => {
    const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("paypal:order:ord_sar"));
    return "pay_" + [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
  })();
  mock.db.payments = {
    [sarPayId]: {
      provider: "paypal", kind: "order", orderId: "ord_sar", userId: "u_alice", userEmail: "alice@example.com",
      status: "created", attempt: 1, paypalOrderId: "PP-SAR-1", amountCents: 2000, amount: "20.00", currency: "USD",
      baseTotal: 100, baseCurrency: "SAR", egpTotal: null, mode: "sandbox", createdAt: new Date().toISOString()
    }
  };
  mock.resetPaypalCaptureCalls();
  const tamperRes = await call("/payments/paypal/capture", {
    method: "POST",
    headers: { Authorization: `Bearer ${alice}`, "Content-Type": "application/json" },
    body: JSON.stringify({ kind: "order", orderId: "ord_sar", paypalOrderId: "PP-SAR-1" })
  });
  assert.equal(tamperRes.status, 409);
  assert.equal((await tamperRes.json()).code, "ORDER_TOTAL_CHANGED");
  assert.equal(mock.getPaypalCaptureCalls(), 0);

  // 2) سباق maxUses للكوبون (1 فقط متاح لمستخدمين متزامنين)
  mock.db.books = { b_race: { title: "كتاب سباق", published: true, paperPrice: 100, paperStock: 10 } };
  mock.db.coupons = { ONEONLY: { type: "fixed", value: 20, scope: "all", active: true, maxUses: 1, usedCount: 0, perCustomerLimit: 1 } };
  const [c1, c2] = await Promise.all([
    call("/orders/create", {
      method: "POST",
      headers: { Authorization: `Bearer ${alice}`, "Content-Type": "application/json" },
      body: JSON.stringify({ items: [{ bookId: "b_race", qty: 1 }], couponCode: "ONEONLY", customer: { name: "أليس", phone: "01001234567", address: "القاهرة" } })
    }),
    call("/orders/create", {
      method: "POST",
      headers: { Authorization: `Bearer ${bob}`, "Content-Type": "application/json" },
      body: JSON.stringify({ items: [{ bookId: "b_race", qty: 1 }], couponCode: "ONEONLY", customer: { name: "بوب", phone: "01007654321", address: "الجيزة" } })
    })
  ]);
  const [c1Data, c2Data] = await Promise.all([c1.json(), c2.json()]);
  const cSorted = [
    { status: c1.status, code: c1Data.code },
    { status: c2.status, code: c2Data.code }
  ].sort((a, b) => a.status - b.status);
  assert.equal(cSorted[0].status, 201);
  assert.ok([400, 409].includes(cSorted[1].status), `الحالة المتوقعة 400 أو 409 عند استنفاد الكوبون، الفعلي: ${cSorted[1].status}`);
  assert.equal(cSorted[1].code, "COUPON_EXHAUSTED");
  assert.equal(mock.db.coupons.ONEONLY.usedCount, 1);

  // 3) سباق خصم المخزون (overselling): نسخة واحدة فقط لمستخدمين متزامنين
  mock.db.books = { b_last: { title: "آخر نسخة", published: true, paperPrice: 100, paperStock: 1 } };
  const [s1, s2] = await Promise.all([
    call("/orders/create", {
      method: "POST",
      headers: { Authorization: `Bearer ${alice}`, "Content-Type": "application/json" },
      body: JSON.stringify({ items: [{ bookId: "b_last", qty: 1 }], customer: { name: "أليس", phone: "01001234567", address: "القاهرة" } })
    }),
    call("/orders/create", {
      method: "POST",
      headers: { Authorization: `Bearer ${bob}`, "Content-Type": "application/json" },
      body: JSON.stringify({ items: [{ bookId: "b_last", qty: 1 }], customer: { name: "بوب", phone: "01007654321", address: "الجيزة" } })
    })
  ]);
  assert.deepEqual([s1.status, s2.status].sort((a, b) => a - b), [201, 409]);
  assert.equal(mock.db.books.b_last.paperStock, 0);

  // 4) سباق التجربة المجانية المتعددة لنفس الحساب
  mock.db.packages = { pkg_trial: { name: "باقة تجربة", active: true, published: true, trialDays: 7, price: 100, durationDays: 30 } };
  mock.db.subscriptions = {};
  mock.db.subscription_orders = {};
  const [t1, t2] = await Promise.all([
    call("/subscriptions/trial", { method: "POST", headers: { Authorization: `Bearer ${alice}`, "Content-Type": "application/json" }, body: JSON.stringify({ packageId: "pkg_trial" }) }),
    call("/subscriptions/trial", { method: "POST", headers: { Authorization: `Bearer ${alice}`, "Content-Type": "application/json" }, body: JSON.stringify({ packageId: "pkg_trial" }) })
  ]);
  assert.deepEqual([t1.status, t2.status].sort((a, b) => a - b), [201, 409]);
  assert.equal(Object.keys(mock.db.subscription_orders).length, 1);

  // 5) سباق تمديد PayPal المزدوج لاشتراك 30 يوماً
  const baseExp = Date.now() + 10 * 864e5;
  mock.db.subscriptions["alice@example.com"] = { email: "alice@example.com", status: "active", expiresAt: new Date(baseExp).toISOString() };
  mock.db.subscription_orders.sub_dup = {
    userId: "u_alice", userEmail: "alice@example.com", targetEmail: "alice@example.com",
    packageId: "pkg_trial", packageName: "شهري", durationDays: 30, total: 100, currency: "EGP",
    status: "pending_payment", paymentStatus: "unpaid"
  };
  const subPayId = await (async () => {
    const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("paypal:subscription:sub_dup"));
    return "pay_" + [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
  })();
  mock.db.payments[subPayId] = {
    provider: "paypal", kind: "subscription", orderId: "sub_dup", userId: "u_alice", userEmail: "alice@example.com",
    status: "created", attempt: 1, paypalOrderId: "PP-SUB-1", amountCents: 200, amount: "2.00", currency: "USD",
    baseTotal: 100, baseCurrency: "EGP", egpTotal: 100, mode: "sandbox", createdAt: new Date().toISOString()
  };
  mock.resetPaypalCaptureCalls();
  const [p1, p2] = await Promise.all([
    call("/payments/paypal/capture", { method: "POST", headers: { Authorization: `Bearer ${alice}`, "Content-Type": "application/json" }, body: JSON.stringify({ kind: "subscription", orderId: "sub_dup", paypalOrderId: "PP-SUB-1" }) }),
    call("/payments/paypal/capture", { method: "POST", headers: { Authorization: `Bearer ${alice}`, "Content-Type": "application/json" }, body: JSON.stringify({ kind: "subscription", orderId: "sub_dup", paypalOrderId: "PP-SUB-1" }) })
  ]);
  const statuses = [p1.status, p2.status].sort((a, b) => a - b);
  assert.equal(statuses[0], 200);
  assert.ok([200, 409].includes(statuses[1]));
  assert.equal(mock.getPaypalCaptureCalls(), 1, "يجب ألا يُلتقط PayPal إلا مرة واحدة");
  const finalDaysAdded = (Date.parse(mock.db.subscriptions["alice@example.com"].expiresAt) - baseExp) / 864e5;
  assert.ok(finalDaysAdded > 29.5 && finalDaysAdded < 30.5, `تمديد واحد فقط (~30 يوماً) لكن الفعلي ${finalDaysAdded}`);
});

test("5B: CATALOG_SEED hasEbook + TTL قفل sending في FCM + noteFirestoreStatus للكتابة + LRU + لا تكرار Gemini", async () => {
  __test.resetPhase5StateForTest();
  // CATALOG_SEED يحتوي hasEbook boolean صراحة
  const seeded = __test.seedCatalogItems("https://safaqatkitabiya.com");
  assert.ok(seeded.length > 100);
  assert.ok(seeded.every((b) => typeof b.hasEbook === "boolean"));

  // لا تكرار gemini-flash-lite-latest في الكود
  const src = readFileSync(new URL("../_worker.js", import.meta.url), "utf8");
  assert.ok(!src.includes('"gemini-flash-lite-latest", "gemini-flash-lite-latest"'));

  // TTL قفل sending في FCM
  const b = createBucket();
  await b.put("dedupe/fresh.json", JSON.stringify({ status: "sending", claimedAt: new Date().toISOString() }));
  assert.equal((await __test.claimAppNotifyDedupe(b, "dedupe/fresh.json", { type: "broadcast" })).claimed, false);
  await b.put("dedupe/stale.json", JSON.stringify({ status: "sending", claimedAt: new Date(Date.now() - __test.APP_NOTIFY_SENDING_TTL_MS - 1000).toISOString() }));
  assert.equal((await __test.claimAppNotifyDedupe(b, "dedupe/stale.json", { type: "broadcast" })).claimed, true);

  // noteFirestoreStatus(429) في دوال الكتابة يفتح قاطع الدائرة
  mock.setForce429(true);
  try {
    await call("/orders/create", {
      method: "POST",
      headers: { Authorization: `Bearer ${alice}`, "Content-Type": "application/json" },
      body: JSON.stringify({ items: [{ bookId: "b1", qty: 1 }], customer: { name: "أليس", phone: "01001234567", address: "القاهرة" } })
    });
    assert.equal(__test.firestoreQuotaOpen(), true);
  } finally {
    mock.setForce429(false);
    __test.resetPhase5StateForTest();
  }

  // LRU يحد الحجم ويطرد الأقدم استخداماً
  const m = new Map();
  __test.lruSet(m, "a", 1, 2);
  __test.lruSet(m, "b", 2, 2);
  assert.equal(__test.lruGet(m, "a"), 1); // يصبح a الأحدث
  __test.lruSet(m, "c", 3, 2); // يُطرد b لا a
  assert.equal(m.has("b"), false);
  assert.equal(m.get("a"), 1);
  assert.equal(m.get("c"), 3);

  // singleFlight يدمج النداءات المتزامنة في استدعاء واحد
  let runs = 0;
  const [r1, r2, r3] = await Promise.all([
    __test.singleFlight("sf_test", async () => { runs++; await new Promise((r) => setTimeout(r, 10)); return 42; }),
    __test.singleFlight("sf_test", async () => { runs++; return 99; }),
    __test.singleFlight("sf_test", async () => { runs++; return 100; })
  ]);
  assert.equal(runs, 1);
  assert.deepEqual([r1, r2, r3], [42, 42, 42]);
});

test("5C: تقوية firestore.rules.draft (إغلاق OR، audit_logs، accessories، userId، coupons، authors_private، الشحن)", () => {
  const rules = readFileSync(new URL("../firestore.rules.draft", import.meta.url), "utf8");
  assert.ok(!/match \/\{sub=\*\*\}\s*\{\s*allow read, write: if signedIn\(\)/.test(rules), "يجب إزالة match /{sub=**} المفتوح");
  assert.match(rules, /sub != 'notifications' && sub != 'devices'/);
  assert.match(rules, /match \/audit_logs\/\{id\}[\s\S]*allow create: if isStaff\(\)/);
  assert.match(rules, /request\.resource\.data\.actorEmail == email\(\)/);
  assert.match(rules, /match \/accessories\/\{id\}[\s\S]*resource\.data\.published != false && resource\.data\.active != false/);
  assert.match(rules, /match \/reviews\/\{id\}[\s\S]*request\.resource\.data\.userId == request\.auth\.uid/);
  assert.match(rules, /match \/comments\/\{id\}[\s\S]*request\.resource\.data\.userId == request\.auth\.uid/);
  assert.match(rules, /match \/support_tickets\/\{id\}[\s\S]*request\.resource\.data\.userId == request\.auth\.uid/);
  assert.match(rules, /match \/messages\/\{mid\}/);
  assert.match(rules, /match \/coupons\/\{code\}[\s\S]*allow get: if hasPerm\('coupons\.view'\) \|\| isAdmin\(\)/);
  assert.match(rules, /match \/authors_private\/\{id\}/);
  assert.match(rules, /hasShippingPerm\(false\)/);
  assert.match(rules, /hasShippingPerm\(true\)/);
  assert.match(rules, /settings\.shipping_view/);
  assert.match(rules, /settings\.shipping/);
  assert.match(rules, /2FA/);
});

test("5D: caches.default + ETag/304 + عزل CORS + إبطال عند الكتابة + توحيد /app/update و/config/app + حدود معدل عامة", async () => {
  __test.resetPhase5StateForTest();
  const prevCaches = globalThis.caches;
  const edgeCache = createMockEdgeCache();
  globalThis.caches = { default: edgeCache };
  try {
    await bucket.put("private/catalog/books.json", JSON.stringify({
      items: [{ id: "b1", title: "كتاب", authorId: "a1", authorName: "مؤلف", hasEbook: false, isFree: false, paperPrice: 100 }],
      authors: [{ id: "a1", name: "مؤلف" }], cachedAt: new Date().toISOString()
    }));

    // 1) MISS ثم HIT ثم 304 مع عزل CORS كامل
    const r1 = await callWait("/catalog/books.json", { headers: { Origin: "https://safaqatkitabiya.com" } });
    assert.equal(r1.status, 200);
    assert.equal(r1.headers.get("X-Edge-Cache"), "MISS");
    assert.equal(r1.headers.get("Access-Control-Allow-Origin"), "https://safaqatkitabiya.com");
    assert.match(r1.headers.get("Cache-Control") || "", /stale-while-revalidate=/);
    const etag = r1.headers.get("ETag");
    assert.ok(etag);

    const rEvil = await callWait("/catalog/books.json", { headers: { Origin: "https://evil.example" } });
    assert.equal(rEvil.status, 200);
    assert.equal(rEvil.headers.get("X-Edge-Cache"), "HIT");
    assert.equal(rEvil.headers.get("Access-Control-Allow-Origin"), null);

    const rApp = await callWait("/catalog/books.json", { headers: { Origin: "https://app.safaqatkitabiya.com" } });
    assert.equal(rApp.headers.get("X-Edge-Cache"), "HIT");
    assert.equal(rApp.headers.get("Access-Control-Allow-Origin"), "https://app.safaqatkitabiya.com");

    const r304 = await callWait("/catalog/books.json", { headers: { "If-None-Match": etag } });
    assert.equal(r304.status, 304);

    // 2) إبطال عند الكتابة: تبديل مفتاح ميزة يبطل /features فوراً
    const f1 = await (await callWait("/features")).json();
    assert.equal(f1.flags["design.glass_v2"], false);
    assert.equal((await callWait("/features")).headers.get("X-Edge-Cache"), "HIT");
    assert.equal((await callWait("/admin/features", {
      method: "POST",
      headers: { Authorization: `Bearer ${dev}`, "Content-Type": "application/json" },
      body: JSON.stringify({ key: "design.glass_v2", on: true })
    })).status, 200);
    const f2 = await callWait("/features");
    assert.equal(f2.headers.get("X-Edge-Cache"), "MISS");
    assert.equal((await f2.json()).flags["design.glass_v2"], true);

    // 3) تخزين /health مؤقتاً وإصدار 3.15
    const h1 = await callWait("/health");
    assert.equal(h1.headers.get("X-Edge-Cache"), "MISS");
    assert.equal((await h1.json()).version, "3.15");
    assert.equal((await callWait("/health")).headers.get("X-Edge-Cache"), "HIT");

    // 4) مدخل كاش موحّد لـ /app/update و/config/app مع حساب دقيق لكل versionCode
    await bucket.put("private/settings/app-config.json", JSON.stringify({ minVersionCode: 5, latestVersionCode: 10 }));
    const u1 = await callWait("/config/app?versionCode=2");
    assert.equal((await u1.json()).updateRequired, true);
    const u2 = await callWait("/config/app?versionCode=8");
    assert.equal(u2.headers.get("X-Edge-Cache"), "HIT");
    assert.equal((await u2.json()).updateRequired, false);

    // 5) حد معدل عام يرجع 429 بعد 120 طلباً لنفس IP
    let hit429 = false;
    for (let i = 0; i < 125; i++) {
      const r = await call("/currency", { headers: { "CF-Connecting-IP": "198.51.100.200" } });
      if (r.status === 429) { hit429 = true; break; }
    }
    assert.equal(hit429, true);
  } finally {
    globalThis.caches = prevCaches;
  }
});
