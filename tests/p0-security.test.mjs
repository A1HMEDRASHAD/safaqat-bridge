// اختبارات انحدار حزمة P0 الأمنية للجسر (IDOR / admin/files / delete / orphans / SSRF / RBAC / memo)
// تشغيل: node --test tests/p0-security.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import worker, { __test } from "../_worker.js";

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "p0-kid", alg: "RS256", use: "sig" };

function makeToken(uid, email) {
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const unsigned = `${enc({ alg: "RS256", kid: "p0-kid" })}.${enc({
    aud: "safaqat-kitabiya",
    iss: "https://securetoken.google.com/safaqat-kitabiya",
    sub: uid,
    email,
    email_verified: true,
    exp: Math.floor(Date.now() / 1000) + 3600
  })}`;
  return `${unsigned}.${sign("sha256", Buffer.from(unsigned), privateKey).toString("base64url")}`;
}

const dev = makeToken("d1", "rawialshamal@gmail.com");
const alice = makeToken("u_alice", "alice@example.com");
const bob = makeToken("u_bob", "bob@example.com");
const storageStaff = makeToken("s_store", "storage@example.com");
const publisher = makeToken("s_pub", "publisher@example.com");
const notifyStaff = makeToken("s_notify", "notify@example.com");

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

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
        etag: "e1",
        uploaded: e.uploaded,
        httpMetadata: e.httpMetadata || {},
        customMetadata: e.customMetadata || {},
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
        etag: "e1",
        uploaded: e.uploaded,
        httpMetadata: e.httpMetadata || {},
        customMetadata: e.customMetadata || {}
      };
    },
    async put(k, val, opts = {}) {
      let bytes;
      if (typeof val === "string") bytes = new TextEncoder().encode(val);
      else if (val instanceof Uint8Array) bytes = val;
      else if (val && typeof val.getReader === "function") bytes = new Uint8Array(await new Response(val).arrayBuffer());
      else bytes = new Uint8Array(await new Response(val).arrayBuffer());
      map.set(k, {
        bytes,
        uploaded: opts.uploaded || new Date(),
        httpMetadata: opts.httpMetadata || {},
        customMetadata: opts.customMetadata || {}
      });
    },
    async delete(k) { map.delete(k); },
    async list({ prefix = "", limit = 1000 } = {}) {
      const objects = [];
      for (const [key, e] of map.entries()) {
        if (!key.startsWith(prefix)) continue;
        objects.push({ key, size: e.bytes.byteLength, etag: "e1", uploaded: e.uploaded });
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

const db = {
  books: {
    b1: { title: "رواية اختبار", authorName: "كاتب", published: true, coverUrl: "https://api.safaqatkitabiya.com/public/covers/live.jpg" }
  },
  staff_accounts: {
    "storage@example.com": { active: true, permissions: { "storage.view": true, "files.delete": true } },
    "publisher@example.com": { active: true, permissions: { "books.publish": true } },
    "notify@example.com": { active: true, permissions: { "app.notify": true } }
  },
  admin_accounts: {},
  app_releases: {
    r1: { versionName: "1.0.0", versionCode: 10, apkUrl: "https://api.safaqatkitabiya.com/public/apk/saad-10.apk", active: true, createdAt: "2026-12-01T00:00:00Z" }
  },
  audit_logs: {}
};

const saPem = privateKey.export({ format: "pem", type: "pkcs8" });
const saJson = JSON.stringify({
  client_email: "sa-test@safaqat-kitabiya.iam.gserviceaccount.com",
  private_key: saPem,
  project_id: "safaqat-kitabiya"
});

let externalMock = null;
globalThis.fetch = async (input, init = {}) => {
  const url = String(input);
  if (url.includes("googleapis.com/service_accounts")) return Response.json({ keys: [jwk] });
  if (url === "https://oauth2.googleapis.com/token") {
    return Response.json({ access_token: "mock-sa-token", expires_in: 3600 });
  }
  if (url.startsWith("https://fcm.googleapis.com/v1/projects/")) {
    return Response.json({ name: "projects/safaqat-kitabiya/messages/p0" });
  }
  if (externalMock) {
    const res = await externalMock(url, init);
    if (res) return res;
  }
  const m = /firestore\.googleapis\.com\/v1\/projects\/[^/]+\/databases\/\(default\)\/documents(?:\/([^?]+))?/.exec(url);
  if (!m) return new Response("unmocked: " + url, { status: 404 });
  const path = decodeURIComponent(m[1] || "");
  const parts = path.split("/");
  const method = init.method || "GET";
  if (method === "GET" && parts.length === 1) {
    return Response.json({
      documents: Object.entries(db[parts[0]] || {}).map(([id, data]) => ({
        name: `projects/safaqat-kitabiya/databases/(default)/documents/${parts[0]}/${id}`,
        fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, toFs(v)]))
      }))
    });
  }
  if (method === "GET") {
    const data = db[parts[0]]?.[parts.slice(1).join("/")];
    if (!data) return Response.json({ error: {} }, { status: 404 });
    return Response.json({ fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, toFs(v)])) });
  }
  if (method === "POST" || method === "PATCH") {
    const body = JSON.parse(init.body || "{}");
    const rec = {};
    for (const [k, v] of Object.entries(body.fields || {})) {
      if ("stringValue" in v) rec[k] = v.stringValue;
      else if ("booleanValue" in v) rec[k] = v.booleanValue;
      else if ("integerValue" in v) rec[k] = Number(v.integerValue);
      else if ("doubleValue" in v) rec[k] = v.doubleValue;
    }
    const id = parts[1] || `doc_${Date.now()}`;
    db[parts[0]] ||= {};
    db[parts[0]][id] = { ...(db[parts[0]][id] || {}), ...rec };
    return Response.json({ name: `projects/safaqat-kitabiya/databases/(default)/documents/${parts[0]}/${id}`, fields: body.fields || {} });
  }
  return Response.json({});
};

const bucket = createBucket();
const env = { FIREBASE_PROJECT_ID: "safaqat-kitabiya", FILES: bucket, FIREBASE_SERVICE_ACCOUNT_JSON: saJson };

function req(path, opts = {}) {
  const headers = new Headers(opts.headers || {});
  if (!headers.has("CF-Connecting-IP")) headers.set("CF-Connecting-IP", "203.0.113.77");
  return worker.fetch(new Request(`https://api.safaqatkitabiya.com${path}`, { ...opts, headers }), env, { waitUntil() {} });
}

function uploadForm(folder, token, extra = {}) {
  const fd = new FormData();
  fd.set("file", new File([PNG], extra.filename || "pic.png", { type: "image/png" }));
  fd.set("folder", folder);
  if (extra.replaceKey) fd.set("replaceKey", extra.replaceKey);
  if (extra.oldKey) fd.set("oldKey", extra.oldKey);
  return req("/upload", { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: fd });
}

test("IDOR في POST /upload: منع استبدال أو حذف ملف مستخدم آخر وحجز مفتاح ثابت", async () => {
  const upA = await (await uploadForm("public/avatars", alice)).json();
  assert.equal(upA.ok, true);
  assert.ok(bucket.store.has(upA.key));

  // مستخدم آخر يحاول حذف ملف أليس عبر oldKey أو استبداله عبر replaceKey
  const stealOld = await uploadForm("public/avatars", bob, { oldKey: upA.key });
  assert.equal(stealOld.status, 403);
  assert.ok(bucket.store.has(upA.key), "ملف أليس يجب أن يبقى محفوظاً");

  const stealReplace = await uploadForm("public/avatars", bob, { replaceKey: upA.key });
  assert.equal(stealReplace.status, 403);

  // حجز مفتاح ثابت غير موجود في مجلد عام لمستخدم عادي
  const squat = await uploadForm("public/avatars", bob, { replaceKey: "public/avatars/fixed-target.png" });
  assert.equal(squat.status, 403);

  // عزل private/receipts بحسب uid
  const recA = await (await uploadForm("private/receipts", alice)).json();
  assert.equal(recA.ok, true);
  assert.match(recA.key, /^private\/receipts\/u_alice\//);
  const crossReceiptOld = await uploadForm("private/receipts", bob, { oldKey: recA.key });
  assert.equal(crossReceiptOld.status, 403);
  const crossReceiptRep = await uploadForm("private/receipts", bob, { replaceKey: recA.key });
  assert.equal(crossReceiptRep.status, 403);
  assert.ok(bucket.store.has(recA.key));

  // مفتاح خارج المجلد مرفوض صراحة
  const crossFolder = await uploadForm("public/avatars", alice, { oldKey: "books/b1.pdf" });
  assert.equal(crossFolder.status, 400);

  // صاحبة الملف تستبدل ملفها القديم بنجاح
  const upA2 = await (await uploadForm("public/avatars", alice, { oldKey: upA.key })).json();
  assert.equal(upA2.ok, true);
  assert.equal(bucket.store.has(upA.key), false);
  assert.ok(bucket.store.has(upA2.key));
});

test("GET /admin/files و DELETE /delete: إخفاء وحماية ملفات النظام والجلسات والأسرار", async () => {
  const keys = [
    "private/sessions/sid123.json",
    "private/settings/provider-secrets.enc.json",
    "private/settings/currency.json",
    "private/settings/features.json",
    "private/settings/app-config.json",
    "private/backups/bk1.json",
    "private/crashes/cr1.json",
    "private/support-tickets/tk1.json",
    "private/app-notifications/log.json",
    "private/catalog/books.json",
    "private/catalog/reader-index.json",
    "private/invoices/inv1.pdf",
    "private/receipts/u_alice/r1.png",
    "public/covers/visible.jpg"
  ];
  for (const k of keys) await bucket.put(k, "{}");

  // موظف storage.view فقط لا يرى أياً من المفاتيح الخاصة
  const staffRes = await (await req("/admin/files?prefix=", { headers: { Authorization: `Bearer ${storageStaff}` } })).json();
  const staffKeys = staffRes.files.map((f) => f.key);
  assert.ok(staffKeys.includes("public/covers/visible.jpg"));
  for (const hidden of keys.filter((k) => k.startsWith("private/"))) {
    assert.equal(staffKeys.includes(hidden), false, `لا يجب كشف ${hidden} للموظف`);
  }

  // حتى المطور لا يرى private/sessions/* ولا provider-secrets.enc.json
  const devRes = await (await req("/admin/files?prefix=", { headers: { Authorization: `Bearer ${dev}` } })).json();
  const devKeys = devRes.files.map((f) => f.key);
  assert.equal(devKeys.includes("private/sessions/sid123.json"), false);
  assert.equal(devKeys.includes("private/settings/provider-secrets.enc.json"), false);
  assert.equal((await req("/admin/files?prefix=private/sessions/", { headers: { Authorization: `Bearer ${dev}` } })).status, 403);
  assert.equal((await req("/admin/files?prefix=private/settings/provider-secrets", { headers: { Authorization: `Bearer ${dev}` } })).status, 403);

  // DELETE /delete يرفض حذف كل مفاتيح النظام حتى للمطور
  for (const protectedKey of [
    "private/sessions/sid123.json",
    "private/settings/provider-secrets.enc.json",
    "private/settings/currency.json",
    "private/settings/features.json",
    "private/settings/app-config.json",
    "private/backups/bk1.json",
    "private/crashes/cr1.json",
    "private/support-tickets/tk1.json",
    "private/app-notifications/log.json",
    "private/catalog/books.json",
    "private/catalog/reader-index.json",
    "private/invoices/inv1.pdf"
  ]) {
    const r = await req("/delete", {
      method: "DELETE",
      headers: { Authorization: `Bearer ${dev}`, "Content-Type": "application/json" },
      body: JSON.stringify({ key: protectedKey })
    });
    assert.equal(r.status, 403, `يجب حماية ${protectedKey} من الحذف`);
    assert.ok(bucket.store.has(protectedKey));
  }

  // حذف backslash مرفوض
  assert.equal((await req("/delete", {
    method: "POST",
    headers: { Authorization: `Bearer ${dev}`, "Content-Type": "application/json" },
    body: JSON.stringify({ key: "public\\covers\\visible.jpg" })
  })).status, 400);

  // حذف ملف عام عادي ما زال يعمل للمطور
  assert.equal((await req("/delete", {
    method: "DELETE",
    headers: { Authorization: `Bearer ${dev}`, "Content-Type": "application/json" },
    body: JSON.stringify({ key: "public/covers/visible.jpg" })
  })).status, 200);
});

test("تنظيف الأيتام يحمي البادئات المُدارة من Firestore ويفشل بأمان عند غياب الكتالوج", async () => {
  const ob = createBucket();
  const oEnv = { FIREBASE_PROJECT_ID: "safaqat-kitabiya", FILES: ob };
  const old = new Date(Date.now() - 45 * 86400000);
  const oReq = (path, body) => worker.fetch(new Request(`https://api.safaqatkitabiya.com${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${dev}`, "Content-Type": "application/json" },
    body: JSON.stringify(body)
  }), oEnv, { waitUntil() {} });

  // غياب الكتالوج يوقف الفحص والتنظيف (503) بدلاً من حذف الأغلفة
  assert.equal((await oReq("/admin/storage/orphans/scan", { graceDays: 30 })).status, 503);
  assert.equal((await oReq("/admin/storage/orphans/cleanup", { confirm: true, keys: ["public/covers/live.jpg"] })).status, 503);

  await ob.put("private/catalog/books.json", JSON.stringify({
    items: [{ id: "b1", coverUrl: "https://api.safaqatkitabiya.com/public/covers/live.jpg" }],
    authors: [{ id: "a1", avatarUrl: "https://api.safaqatkitabiya.com/public/authors/auth1.jpg" }],
    cachedAt: new Date().toISOString()
  }));
  const protectedAssets = [
    "public/brand/logo.png",
    "public/apk/saad.apk",
    "public/app-releases/saad.apk",
    "public/contracts/c1.jpg",
    "public/events/e1.jpg",
    "public/avatars/a1.jpg",
    "public/bundles/b1.jpg",
    "public/accessories/ac1.jpg",
    "public/receipts/r1.jpg",
    "public/app-notifications/n1.jpg"
  ];
  for (const k of [...protectedAssets, "public/covers/live.jpg", "public/authors/auth1.jpg", "public/old/dead.jpg"]) {
    await ob.put(k, "x", { uploaded: old });
  }

  const scan = await (await oReq("/admin/storage/orphans/scan", { graceDays: 30 })).json();
  assert.deepEqual(scan.orphans.map((o) => o.key), ["public/old/dead.jpg"]);
  assert.equal(scan.protectedPrefixSkipped, protectedAssets.length);

  const clean = await (await oReq("/admin/storage/orphans/cleanup", {
    confirm: true,
    keys: [...protectedAssets, "public/covers/live.jpg", "public/authors/auth1.jpg", "public/old/dead.jpg"]
  })).json();
  assert.equal(clean.deleted, 1);
  assert.equal(clean.protectedPrefixSkipped, protectedAssets.length);
  assert.equal(ob.store.has("public/old/dead.jpg"), false);
  for (const k of [...protectedAssets, "public/covers/live.jpg", "public/authors/auth1.jpg"]) {
    assert.ok(ob.store.has(k), `الأصل الحي ${k} يجب ألا يُحذف`);
  }
});

test("حماية SSRF لخلاصات البودكاست والصوت + إعادة التوجيه + حد الحجم + معدل الطلبات", async () => {
  const blocked = [
    "http://[::1]/feed",
    "http://[::ffff:127.0.0.1]/feed",
    "http://[::]/feed",
    "http://[fd00::1]/feed",
    "http://[fe80::1]/feed",
    "http://[ff02::1]/feed",
    "http://100.64.0.1/feed",
    "http://100.127.255.254/feed",
    "http://0.0.0.1/feed",
    "http://2130706433/feed",
    "http://0x7f000001/feed",
    "http://127.1/feed",
    "http://0177.0.0.1/feed",
    "https://user:pass@example.com/feed",
    "https://example.com:8080/feed",
    "https://metadata.google.internal/computeMetadata/v1/",
    "http://localhost./feed",
    "http://198.18.0.1/feed",
    "http://224.0.0.1/feed"
  ];
  for (const u of blocked) {
    assert.equal(__test.isSafeExternalFeedUrl(u), false, `يجب حظر ${u}`);
  }
  for (const okUrl of [
    "https://feeds.example.com/rss.xml",
    "http://podcast.example.org:80/a.mp3",
    "https://cdn.example.net:443/ep.mp3"
  ]) {
    assert.equal(__test.isSafeExternalFeedUrl(okUrl), true, `يجب السماح لـ ${okUrl}`);
  }

  // حظر التحويل 302 إلى IPv6 loopback
  externalMock = async (url) => {
    if (url === "https://evil-redirect.example/rss") {
      return new Response("", { status: 302, headers: { Location: "http://[::1]/secret" } });
    }
    if (url === "https://evil-redirect.example/audio.mp3") {
      return new Response("", { status: 302, headers: { Location: "http://100.64.0.1/internal" } });
    }
    if (url === "https://big.example/rss") {
      const chunk = new Uint8Array(1024 * 1024);
      let sent = 0;
      const stream = new ReadableStream({
        pull(c) {
          if (sent >= 7) { c.close(); return; }
          sent++; c.enqueue(chunk);
        }
      });
      return new Response(stream, { status: 200, headers: { "Content-Type": "application/xml" } });
    }
    if (url === "https://ok.example/rss") {
      return new Response("<rss/>", { status: 200, headers: { "Content-Type": "text/html" } });
    }
    if (url === "https://ok.example/ep.mp3") {
      return new Response("audio", { status: 200, headers: { "Content-Type": "text/html" } });
    }
    return null;
  };
  try {
    const rRedir = await req("/podcast/rss?url=" + encodeURIComponent("https://evil-redirect.example/rss"));
    assert.equal(rRedir.status, 400);
    assert.equal((await rRedir.json()).code, "UNSAFE_REDIRECT");

    const aRedir = await req("/podcast/audio?url=" + encodeURIComponent("https://evil-redirect.example/audio.mp3"));
    assert.equal(aRedir.status, 400);
    assert.equal((await aRedir.json()).code, "UNSAFE_REDIRECT");

    const big = await req("/podcast/rss?url=" + encodeURIComponent("https://big.example/rss"));
    assert.equal(big.status, 413);

    const rssOk = await req("/podcast/rss?url=" + encodeURIComponent("https://ok.example/rss"));
    assert.equal(rssOk.status, 200);
    assert.equal(rssOk.headers.get("X-Content-Type-Options"), "nosniff");
    assert.match(rssOk.headers.get("Content-Type"), /^application\/xml/);

    const audOk = await req("/podcast/audio?url=" + encodeURIComponent("https://ok.example/ep.mp3"));
    assert.equal(audOk.status, 200);
    assert.equal(audOk.headers.get("X-Content-Type-Options"), "nosniff");
    assert.equal(audOk.headers.get("Content-Type"), "audio/mpeg");

    // حد المعدل على /podcast/rss (60/min لنفس IP)
    let hit429 = false;
    for (let i = 0; i < 65; i++) {
      const r = await req("/podcast/rss?url=" + encodeURIComponent("https://ok.example/rss"), {
        headers: { "CF-Connecting-IP": "198.51.100.42" }
      });
      if (r.status === 429) { hit429 = true; break; }
    }
    assert.equal(hit429, true, "يجب فرض حد المعدل على /podcast/rss");
  } finally {
    externalMock = null;
  }
});

test("RBAC إشعار الكتاب الجديد محصور في app.notify (لا books.publish) + استقرار appReleasesMemo", async () => {
  // صاحب books.publish وحده يُرفض بـ 403
  const pubRes = await req("/app/notifications/new-book", {
    method: "POST",
    headers: { Authorization: `Bearer ${publisher}`, "Content-Type": "application/json" },
    body: JSON.stringify({ bookId: "b1" })
  });
  assert.equal(pubRes.status, 403);

  // صاحب app.notify الصريح يُسمح له (تصل لمرحلة فحص الكتاب/الإرسال، لا 403)
  const notifyRes = await req("/app/notifications/new-book", {
    method: "POST",
    headers: { Authorization: `Bearer ${notifyStaff}`, "Content-Type": "application/json" },
    body: JSON.stringify({ bookId: "b1" })
  });
  assert.notEqual(notifyRes.status, 403);

  // نشر إصدار ثم طلب /app/update لا يسقط بسبب appReleasesMemo = null
  const relRes = await req("/app/releases", {
    method: "POST",
    headers: { Authorization: `Bearer ${dev}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      versionName: "1.2.0",
      versionCode: 20,
      apkUrl: "https://api.safaqatkitabiya.com/public/apk/saad-20.apk",
      changelog: "اختبار"
    })
  });
  assert.equal(relRes.status, 200);
  const updRes = await req("/app/update?versionCode=10");
  assert.equal(updRes.status, 200);
  const upd = await updRes.json();
  assert.equal(upd.hasUpdate, true);
  assert.equal(upd.versionCode, 20);
});
