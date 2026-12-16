// اختبارات إشعارات تطبيق «صاد» FCM HTTP v1 + /app/update (v3.11)
// تشغيل: node --test tests/app-notifications.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import worker, { __test } from "../_worker.js";

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "test-kid", alg: "RS256", use: "sig" };
function token(uid, email) {
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const unsigned = `${enc({ alg: "RS256", kid: "test-kid" })}.${enc({
    aud: "safaqat-kitabiya", iss: "https://securetoken.google.com/safaqat-kitabiya",
    sub: uid, email, email_verified: true, exp: Math.floor(Date.now() / 1000) + 3600
  })}`;
  return `${unsigned}.${sign("sha256", Buffer.from(unsigned), privateKey).toString("base64url")}`;
}
const dev = token("d1", "rawialshamal@gmail.com");
const manager = token("m1", "safaqatkitabiya@gmail.com"); // المديرة: لا app.notify افتراضياً
const granted = token("g1", "granted@example.com");       // ممنوحة app.notify صراحة
const plainStaff = token("s1", "staff@example.com");
const adminRole = token("a1", "adminrole@example.com");   // إدارة دار بلا منح صريح

const db = {
  books: {
    b1: { title: "كتاب جديد", authorName: "مؤلفة", published: true, coverUrl: "https://cdn.example.com/cover.jpg" },
    b2: { title: "مسودة", published: false, coverUrl: "https://cdn.example.com/draft.jpg" },
    b3: { title: "بلا غلاف", published: true },
    b4: { title: "مخفي", published: true, hidden: true, coverUrl: "https://cdn.example.com/h.jpg" }
  },
  staff_accounts: {
    "granted@example.com": { active: true, permissions: { "app.notify": true } },
    "staff@example.com": { active: true, permissions: { "books.view": true } },
    "adminrole@example.com": { active: true, role: "admin", permissions: {} }
  },
  admin_accounts: {},
  app_releases: {
    r1: { versionName: "1.0.0", versionCode: 10, apkUrl: "https://api.example.com/public/apk/saad-10.apk", changelog: "أول", mandatory: false, active: false, createdAt: "2026-12-01T00:00:00Z" },
    r2: { versionName: "1.1.0", versionCode: 12, apkUrl: "https://api.example.com/public/apk/saad-12.apk", changelog: "تحسينات", mandatory: true, active: true, createdAt: "2026-12-10T00:00:00Z" },
    r3: { versionName: "9.9.9", versionCode: 99, apkUrl: "https://api.example.com/public/apk/saad-99.apk", active: false, createdAt: "2026-12-15T00:00:00Z" },
    r4: { versionName: "1.0.5", versionCode: 11, apkUrl: "https://api.example.com/public/apk/saad-11.apk", active: true, createdAt: "2026-12-05T00:00:00Z" }
  },
  audit_logs: {}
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
  }
  return out;
}

let fcmCalls = [];
let oauthScopes = [];
let fcmFailNext = false;
globalThis.fetch = async (input, init = {}) => {
  const url = String(input);
  if (url.includes("googleapis.com/service_accounts")) return Response.json({ keys: [jwk] });
  if (url === "https://oauth2.googleapis.com/token") {
    const assertion = new URLSearchParams(init.body).get("assertion");
    const payload = JSON.parse(Buffer.from(assertion.split(".")[1], "base64url").toString());
    oauthScopes.push(payload.scope);
    return Response.json({ access_token: "mock-oauth-token", expires_in: 3600 });
  }
  if (url.startsWith("https://fcm.googleapis.com/v1/projects/")) {
    fcmCalls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    if (fcmFailNext) {
      fcmFailNext = false;
      return Response.json({ error: { status: "UNAVAILABLE", message: "try later" } }, { status: 503 });
    }
    return Response.json({ name: `projects/safaqat-kitabiya/messages/${fcmCalls.length}` });
  }
  const m = /firestore\.googleapis\.com\/v1\/projects\/[^/]+\/databases\/\(default\)\/documents(?:\/([^?]+))?(?:\?(.*))?$/.exec(url);
  if (!m) return new Response("not mocked: " + url, { status: 404 });
  const path = decodeURIComponent(m[1] || "");
  const parts = path.split("/");
  const method = init.method || "GET";
  if (method === "GET" && parts.length === 1) {
    return Response.json({ documents: Object.entries(db[parts[0]] || {}).map(([id, data]) => ({
      name: `projects/x/databases/(default)/documents/${parts[0]}/${id}`,
      fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, toFs(v)]))
    })) });
  }
  if (method === "GET") {
    const data = db[parts[0]]?.[parts.slice(1).join("/")];
    if (!data) return Response.json({ error: {} }, { status: 404 });
    return Response.json({ fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, toFs(v)])) });
  }
  if (method === "POST") {
    db[parts[0]] = db[parts[0]] || {};
    const id = "auto" + Math.random().toString(36).slice(2, 9);
    db[parts[0]][id] = fromFs(JSON.parse(init.body).fields);
    return Response.json({ name: `projects/x/databases/(default)/documents/${parts[0]}/${id}` });
  }
  return new Response("unhandled", { status: 400 });
};

const store = new Map();
const bucket = {
  async head(key) { const o = store.get(key); return o ? { size: o.length, writeHttpMetadata() {} } : null; },
  async get(key) {
    const o = store.get(key);
    return o ? { body: o, size: o.length, async text() { return new TextDecoder().decode(o); }, writeHttpMetadata() {} } : null;
  },
  async put(key, body) {
    store.set(key, body instanceof Uint8Array ? body : new Uint8Array(await new Response(body).arrayBuffer()));
  },
  async delete(key) { store.delete(key); },
  async list(opts = {}) {
    const keys = [...store.keys()].filter((k) => !opts.prefix || k.startsWith(opts.prefix)).sort();
    return { objects: keys.slice(0, opts.limit || 1000).map((key) => ({ key, size: store.get(key).length })), truncated: false };
  }
};
const SA_JSON = JSON.stringify({
  type: "service_account", project_id: "safaqat-kitabiya",
  client_email: "fcm@safaqat-kitabiya.iam.gserviceaccount.com",
  private_key: privateKey.export({ type: "pkcs8", format: "pem" })
});
const env = { FIREBASE_PROJECT_ID: "safaqat-kitabiya", SAFAQAT_BUCKET: bucket, FIREBASE_SERVICE_ACCOUNT_JSON: SA_JSON };
const call = (path, init = {}, e = env) => worker.fetch(new Request("https://api.safaqatkitabiya.com" + path, init), e, {});
const auth = (t) => ({ Authorization: `Bearer ${t}` });
const json = (t, body) => ({ method: "POST", headers: { ...auth(t), "Content-Type": "application/json" }, body: JSON.stringify(body) });

test("app.notify في الكتالوج وليست من افتراضيات إدارة الدار", () => {
  assert.ok(__test.PERMISSION_CATALOG["app.notify"]);
  const defaults = __test.adminDefaultPermissions();
  assert.equal(defaults["app.notify"], undefined);
  assert.equal(defaults["app.publish"], true); // بقية الافتراضيات كما هي
  assert.equal(__test.hasPermission({ isDeveloper: true, permissions: {} }, "app.notify"), true);
  assert.equal(__test.hasPermission({ isDeveloper: false, isAdmin: true, permissions: defaults }, "app.notify"), false);
  assert.equal(__test.hasPermission({ isDeveloper: false, isAdmin: true, permissions: { "app.notify": true } }, "app.notify"), true);
  assert.equal(__test.fcmConfigured(env), true);
  assert.equal(__test.fcmConfigured({ ...env, FIREBASE_SERVICE_ACCOUNT_JSON: "{فاسد" }), false);
  assert.equal(__test.fcmConfigured({ FIREBASE_SA_CLIENT_EMAIL: "x@y", FIREBASE_SA_PRIVATE_KEY: "k" }), false);
});

test("broadcast: مطور/ممنوحة فقط — المديرة وإدارة الدار بلا منح مرفوضتان", async () => {
  const body = { title: "تنبيه", body: "نص الإشعار", imageUrl: "https://cdn.example.com/n.jpg", data: { screen: "home", "google.x": "no" } };
  assert.equal((await call("/app/notifications/broadcast", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).status, 401);
  for (const t of [manager, adminRole, plainStaff]) {
    const res = await call("/app/notifications/broadcast", json(t, body));
    assert.equal(res.status, 403);
    assert.equal((await res.json()).code, "PERMISSION_DENIED");
  }
  assert.equal(fcmCalls.length, 0);

  const ok = await call("/app/notifications/broadcast", json(granted, body));
  assert.equal(ok.status, 200);
  const data = await ok.json();
  assert.equal(data.sent, true);
  assert.equal(data.topic, "saad_all");
  assert.match(data.messageId, /messages\/1$/);
  assert.equal(fcmCalls.length, 1);
  assert.equal(fcmCalls[0].url, "https://fcm.googleapis.com/v1/projects/safaqat-kitabiya/messages:send");
  assert.equal(fcmCalls[0].headers.Authorization, "Bearer mock-oauth-token");
  assert.ok(oauthScopes.includes("https://www.googleapis.com/auth/firebase.messaging"));
  const msg = fcmCalls[0].body.message;
  assert.equal(msg.topic, "saad_all");
  assert.equal(msg.notification.title, "تنبيه");
  assert.equal(msg.notification.image, "https://cdn.example.com/n.jpg");
  assert.equal(msg.android.notification.image, "https://cdn.example.com/n.jpg");
  assert.equal(msg.data.type, "broadcast");
  assert.equal(msg.data.screen, "home");
  assert.equal(msg.data["google.x"], undefined);

  // موضوع آخر مرفوض، وعنوان/نص فارغان مرفوضان، والمطور يمر
  assert.equal((await call("/app/notifications/broadcast", json(dev, { ...body, topic: "other" }))).status, 400);
  assert.equal((await call("/app/notifications/broadcast", json(dev, { title: "", body: "" }))).status, 400);
  assert.equal((await call("/app/notifications/broadcast", json(dev, { title: "من المطور", body: "نص" }))).status, 200);
  assert.equal(fcmCalls.length, 2);
});

test("new-book: منشور بغلاف فقط، بصورة الغلاف، ومنع تكرار R2", async () => {
  assert.equal((await call("/app/notifications/new-book", json(manager, { bookId: "b1" }))).status, 403);
  assert.equal((await call("/app/notifications/new-book", json(granted, { bookId: "missing" }))).status, 404);
  const draft = await call("/app/notifications/new-book", json(granted, { bookId: "b2" }));
  assert.equal(draft.status, 422);
  assert.equal((await draft.json()).code, "BOOK_NOT_PUBLISHED");
  assert.equal((await call("/app/notifications/new-book", json(granted, { bookId: "b4" }))).status, 422);
  const noCover = await call("/app/notifications/new-book", json(granted, { bookId: "b3" }));
  assert.equal(noCover.status, 422);
  assert.equal((await noCover.json()).code, "BOOK_COVER_REQUIRED");
  assert.equal(fcmCalls.length, 2); // لا إرسال لأي مرفوض

  const ok = await call("/app/notifications/new-book", json(granted, { bookId: "b1", imageUrl: "https://evil.example.com/x.jpg" }));
  assert.equal(ok.status, 200);
  const data = await ok.json();
  assert.equal(data.sent, true);
  assert.equal(data.duplicate, false);
  assert.equal(data.book.coverUrl, "https://cdn.example.com/cover.jpg");
  assert.equal(fcmCalls.length, 3);
  const msg = fcmCalls[2].body.message;
  assert.equal(msg.topic, "saad_all");
  assert.equal(msg.notification.image, "https://cdn.example.com/cover.jpg"); // غلاف الخادم لا العميل
  assert.match(msg.notification.title, /كتاب جديد/);
  assert.equal(msg.data.type, "new_book");
  assert.equal(msg.data.bookId, "b1");
  assert.equal(msg.data.coverUrl, "https://cdn.example.com/cover.jpg");
  assert.ok([...store.keys()].some((k) => k.startsWith("private/app-notifications/dedupe/new-book-")));

  // تكرار: لا إرسال ثانٍ
  const dup = await call("/app/notifications/new-book", json(dev, { bookId: "b1" }));
  assert.equal(dup.status, 200);
  const dupData = await dup.json();
  assert.equal(dupData.duplicate, true);
  assert.equal(dupData.sent, false);
  assert.equal(fcmCalls.length, 3);

  // force صريح من صاحب الصلاحية يعيد الإرسال
  const forced = await call("/app/notifications/new-book", json(dev, { bookId: "b1", force: true }));
  assert.equal((await forced.json()).sent, true);
  assert.equal(fcmCalls.length, 4);
});

test("status/log بصلاحية app.notify، وبلا سر = 503 صادق وفشل FCM يحرر التكرار", async () => {
  assert.equal((await call("/app/notifications/status", { headers: auth(manager) })).status, 403);
  assert.equal((await call("/app/notifications/log", { headers: auth(plainStaff) })).status, 403);
  const st = await (await call("/app/notifications/status", { headers: auth(granted) })).json();
  assert.equal(st.configured, true);
  assert.equal(st.topic, "saad_all");
  assert.equal(st.canNotify, true);
  assert.ok(st.lastSentAt);
  const log = await (await call("/app/notifications/log?limit=10", { headers: auth(dev) })).json();
  assert.ok(log.count >= 4);
  assert.equal(log.entries[0].status, "sent");
  assert.ok(log.entries.some((e) => e.type === "new_book" && e.bookId === "b1"));
  assert.ok(log.entries.every((e) => !JSON.stringify(e).includes("private_key")));

  const noSecret = { FIREBASE_PROJECT_ID: "safaqat-kitabiya", SAFAQAT_BUCKET: bucket };
  const st2 = await (await call("/app/notifications/status", { headers: auth(dev) }, noSecret)).json();
  assert.equal(st2.configured, false);
  const res503 = await call("/app/notifications/broadcast", json(dev, { title: "x", body: "y" }), noSecret);
  assert.equal(res503.status, 503);
  assert.equal((await res503.json()).code, "FCM_NOT_CONFIGURED");

  // فشل FCM: 502، ويُسجل فاشلاً، ولا يحرق منع تكرار كتاب جديد لاحق
  db.books.b5 = { title: "كتاب آخر", authorName: "مؤلف", published: true, coverUrl: "https://cdn.example.com/c5.jpg" };
  fcmFailNext = true;
  const failed = await call("/app/notifications/new-book", json(dev, { bookId: "b5" }));
  assert.equal(failed.status, 502);
  assert.equal((await failed.json()).code, "FCM_SEND_FAILED");
  const retry = await call("/app/notifications/new-book", json(dev, { bookId: "b5" }));
  assert.equal((await retry.json()).sent, true);
  const log2 = await (await call("/app/notifications/log?limit=5", { headers: auth(dev) })).json();
  assert.ok(log2.entries.some((e) => e.status === "failed" && e.bookId === "b5"));
});

test("GET /app/update من app_releases: أحدث نشط برقم البناء وحساب التحديث", async () => {
  const res = await call("/app/update?versionCode=11");
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.hasUpdate, true);
  assert.equal(data.latest.versionCode, 12); // 99 غير نشط يُتجاهل
  assert.equal(data.latest.versionName, "1.1.0");
  assert.equal(data.latest.mandatory, true);
  assert.match(data.latest.apkUrl, /saad-12\.apk$/);
  assert.equal(data.versionCode, 12);

  const current = await (await call("/app/update?currentVersionCode=12")).json();
  assert.equal(current.hasUpdate, false);
  const newer = await (await call("/app/update?versionCode=20")).json();
  assert.equal(newer.hasUpdate, false);
  const unknown = await (await call("/app/update")).json();
  assert.equal(unknown.currentVersionCode, null);
  assert.equal(unknown.latest.versionCode, 12);
});

test("منح صريح للمديرة في وثيقتها يفتح app.notify لها وحدها", async () => {
  db.admin_accounts["safaqatkitabiya@gmail.com"] = { active: true, permissions: { "app.notify": true } };
  const res = await call("/app/notifications/broadcast", json(manager, { title: "بمنح صريح", body: "نص" }));
  assert.equal(res.status, 200);
  delete db.admin_accounts["safaqatkitabiya@gmail.com"];
  assert.equal((await call("/app/notifications/broadcast", json(manager, { title: "x", body: "y" }))).status, 403);
});
