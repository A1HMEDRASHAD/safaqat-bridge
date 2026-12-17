// رفع صورة إشعار الكنترول إلى public/app-notifications عبر الجسر
// تشغيل: node --test tests/app-notification-upload.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import worker from "../_worker.js";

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
const manager = token("m1", "safaqatkitabiya@gmail.com"); // إدارة دار بلا app.notify
const granted = token("g1", "granted@example.com");       // ممنوحة app.notify صراحة
const plainStaff = token("s1", "staff@example.com");

const db = {
  staff_accounts: {
    "granted@example.com": { active: true, permissions: { "app.notify": true } },
    "staff@example.com": { active: true, permissions: { "books.view": true } }
  },
  admin_accounts: {}
};
function toFs(v) {
  if (typeof v === "boolean") return { booleanValue: v };
  if (v && typeof v === "object") return { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toFs(x)])) } };
  return { stringValue: String(v) };
}
globalThis.fetch = async (input) => {
  const url = String(input);
  if (url.includes("googleapis.com/service_accounts")) return Response.json({ keys: [jwk] });
  const m = /firestore\.googleapis\.com\/v1\/projects\/[^/]+\/databases\/\(default\)\/documents(?:\/([^?]+))?/.exec(url);
  if (!m) return new Response("not mocked: " + url, { status: 404 });
  const parts = decodeURIComponent(m[1] || "").split("/");
  const data = db[parts[0]]?.[parts.slice(1).join("/")];
  if (!data) return Response.json({ error: {} }, { status: 404 });
  return Response.json({ fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, toFs(v)])) });
};

const store = new Map();
const bucket = {
  async head(key) { const o = store.get(key); return o ? { size: o.bytes.length, writeHttpMetadata(h) { h.set("content-type", o.type); } } : null; },
  async get(key) {
    const o = store.get(key);
    return o ? { body: o.bytes, size: o.bytes.length, httpMetadata: { contentType: o.type }, async text() { return new TextDecoder().decode(o.bytes); }, writeHttpMetadata(h) { h.set("content-type", o.type); } } : null;
  },
  async put(key, body, opts = {}) {
    store.set(key, { bytes: new Uint8Array(await new Response(body).arrayBuffer()), type: opts.httpMetadata?.contentType || "" });
  },
  async delete(key) { store.delete(key); },
  async list(opts = {}) {
    const keys = [...store.keys()].filter((k) => !opts.prefix || k.startsWith(opts.prefix)).sort();
    return { objects: keys.slice(0, opts.limit || 1000).map((key) => ({ key, size: store.get(key).bytes.length })), truncated: false };
  }
};
const env = { FIREBASE_PROJECT_ID: "safaqat-kitabiya", SAFAQAT_BUCKET: bucket };
const call = (path, init = {}) => worker.fetch(new Request("https://api.safaqatkitabiya.com" + path, init), env, {});

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
function upload(t, file, folder = "public/app-notifications") {
  const fd = new FormData();
  fd.set("file", file);
  fd.set("folder", folder);
  return call("/upload", { method: "POST", headers: { Authorization: `Bearer ${t}` }, body: fd });
}
const pngFile = () => new File([PNG], "150406.png", { type: "image/png" });

test("مطور وممنوحة app.notify يرفعان صورة الإشعار وتُخدم علناً", async () => {
  for (const t of [dev, granted]) {
    const res = await upload(t, pngFile());
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.match(data.key, /^public\/app-notifications\/\d+_[a-z0-9]+_150406\.png$/i);
    assert.match(data.url, /\/public\/app-notifications\//);
    assert.equal(data.contentType, "image/png");
    const served = await call(new URL(data.url).pathname);
    assert.equal(served.status, 200);
  }
});

test("بلا app.notify مرفوض: إدارة الدار والموظف العادي والمجهول", async () => {
  assert.equal((await upload(manager, pngFile())).status, 403);
  assert.equal((await upload(plainStaff, pngFile())).status, 403);
  const fd = new FormData();
  fd.set("file", pngFile());
  fd.set("folder", "public/app-notifications");
  assert.equal((await call("/upload", { method: "POST", body: fd })).status, 401);
});

test("SVG وملف متنكر بصيغة PNG مرفوضان حتى للمطور", async () => {
  const svg = new File(["<svg xmlns='http://www.w3.org/2000/svg'></svg>"], "x.svg", { type: "image/svg+xml" });
  assert.equal((await upload(dev, svg)).status, 400);
  const fake = new File(["<html>not png</html>"], "x.png", { type: "image/png" });
  assert.equal((await upload(dev, fake)).status, 400);
  const doc = new File(["%PDF-1.4"], "x.pdf", { type: "application/pdf" });
  assert.equal((await upload(granted, doc)).status, 400);
});
