import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import worker from "../_worker.js";

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256", use: "sig" };
function token(email) {
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const u = `${enc({ alg: "RS256", kid: "k1" })}.${enc({
    aud: "safaqat-kitabiya", iss: "https://securetoken.google.com/safaqat-kitabiya",
    sub: "d1", email, email_verified: true, exp: Math.floor(Date.now() / 1000) + 3600 })}`;
  return `${u}.${sign("sha256", Buffer.from(u), privateKey).toString("base64url")}`;
}
const dev = token("rawialshamal@gmail.com");
globalThis.fetch = async (url) => {
  if (String(url).includes("securetoken") || String(url).includes("jwks") || String(url).includes("googleapis.com/robot"))
    return Response.json({ keys: [jwk] });
  return new Response("{}", { status: 404 });
};

function mockBucket(seed = {}) {
  const store = new Map(Object.entries(seed).map(([k, v]) =>
    [k, { body: v, uploaded: new Date(Date.now() - 90 * 86400000) }]));
  return { store,
    async get(k) { const o = store.get(k); return o ? { text: async () => o.body, body: o.body } : null; },
    async put(k, v) { store.set(k, { body: String(v), uploaded: new Date() }); },
    async delete(k) { store.delete(k); },
    async list({ prefix = "", limit = 1000 } = {}) {
      const objects = [...store.entries()].filter(([k]) => k.startsWith(prefix))
        .slice(0, limit).map(([key, o]) => ({ key, size: o.body.length, uploaded: o.uploaded }));
      return { objects, truncated: false };
    } };
}
const bucket = mockBucket({
  "private/catalog/reader-index.json": JSON.stringify({ books: {
    free1: { key: "books/free1.pdf", isFree: true, previewPercent: 10, published: true },
    paid1: { key: "books/paid1.pdf", isFree: false, previewPercent: 10, published: true } } }),
  "private/catalog/books.json": JSON.stringify({ items: [{ id: "free1", isFree: true, cover: "public/covers/free1.jpg" }] }),
  "public/covers/free1.jpg": "img", "public/old/orphan.jpg": "old"
});
const env = { SAFAQAT_BUCKET: bucket, FIREBASE_PROJECT_ID: "safaqat-kitabiya" };
const req = (path, method = "GET", body, auth) => worker.fetch(new Request("https://api.safaqatkitabiya.com" + path, {
  method, headers: { "Content-Type": "application/json", Origin: "https://safaqatkitabiya.com",
    ...(auth ? { Authorization: "Bearer " + auth } : {}) },
  body: body ? JSON.stringify(body) : undefined }), env, {});

test("config/app: حد أدنى وصيانة", async () => {
  let r = await req("/admin/config/app", "POST",
    { minVersionCode: 5, maintenance: { enabled: true, message: "صيانة" } }, dev);
  assert.equal(r.status, 200);
  r = await req("/config/app?versionCode=3");
  const d = await r.json();
  assert.equal(d.updateRequired, true); assert.equal(d.maintenance, true);
  r = await req("/admin/config/app", "POST", { minVersionCode: 1, maintenance: { enabled: false } }, dev);
  assert.equal(r.status, 200);
});

test("entitlements خادمية بلا مفتاح ملف", async () => {
  let d = await (await req("/entitlements/check", "POST", { bookId: "free1" })).json();
  assert.equal(d.mode, "free"); assert.equal(JSON.stringify(d).includes("books/free1"), false);
  d = await (await req("/entitlements/check", "POST", { bookId: "paid1" })).json();
  assert.equal(d.mode, "preview");
  d = await (await req("/entitlements/check", "POST", { bookId: "paid1" }, dev)).json();
  assert.equal(d.mode, "full");
});

test("crashes + support بتشخيص", async () => {
  let r = await req("/crashes/report", "POST", { message: "Boom", stack: "at x", appVersion: "1.1.1" });
  assert.equal(r.status, 201);
  let d = await (await req("/admin/crashes", "GET", null, dev)).json();
  assert.equal(d.crashes.length, 1);
  r = await req("/support/tickets", "POST", { email: "a@b.com", message: "لا يفتح الكتاب",
    diagnostics: { appVersion: "1.1.1", platform: "android" } });
  assert.equal(r.status, 201);
  const { id } = await r.json();
  d = await (await req(`/admin/support/tickets/${id}`, "PATCH", { reply: "تم الإصلاح" }, dev)).json();
  assert.equal(d.ticket.status, "answered");
});

test("backup/restore + orphan cleanup", async () => {
  let d = await (await req("/admin/backup/create", "POST", {}, dev)).json();
  assert.ok(d.backup.id);
  await bucket.put("private/catalog/books.json", JSON.stringify({ items: [] }));
  let r = await req("/admin/backup/restore", "POST", { id: d.backup.id });
  assert.equal(r.status, 401);
  d = await (await req("/admin/backup/restore", "POST", { id: d.backup.id, confirm: true }, dev)).json();
  assert.ok(d.restored >= 2);
  assert.ok(bucket.store.get("private/catalog/books.json").body.includes("free1"));
  d = await (await req("/admin/storage/orphans/scan", "POST", { graceDays: 30 }, dev)).json();
  assert.deepEqual(d.orphans.map((o) => o.key), ["public/old/orphan.jpg"]);
  d = await (await req("/admin/storage/orphans/cleanup", "POST",
    { confirm: true, keys: ["public/old/orphan.jpg", "public/covers/free1.jpg"] }, dev)).json();
  assert.equal(d.deleted, 1);
  assert.ok(bucket.store.has("public/covers/free1.jpg"));
});
