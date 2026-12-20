// اختبارات ترحيل ebookKey/authorEmail إلى books_private ونقاط الكنترول.
// محاكاة Firestore تنفّذ دلالات updateMask الحقيقية: حقل في القناع بلا
// قيمة في الجسم يُحذف من الوثيقة. تشغيل: node --test tests/books-private.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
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
const admin = token("a0", "safaqatkitabiya@gmail.com");
const viewer = token("s1", "viewer@example.com");
const editor = token("s2", "editor@example.com");
const creator = token("s3", "creator@example.com");
const deleter = token("s4", "deleter@example.com");
const noperm = token("s5", "noperm@example.com");
const customer = token("u1", "cust@example.com");

/* ---------- Firestore وهمي بدلالات updateMask ---------- */
let db = {};
let calls = [];
let failPrivatePatchFor = null;
function resetDb(seed = {}) {
  db = {
    books: {}, books_private: {}, authors: {}, audit_logs: {},
    staff_accounts: {
      "viewer@example.com": { active: true, permissions: { "books.view": true } },
      "editor@example.com": { active: true, permissions: { "books.edit": true } },
      "creator@example.com": { active: true, permissions: { "books.create": true } },
      "deleter@example.com": { active: true, permissions: { "books.delete": true } },
      "noperm@example.com": { active: true, permissions: { "contracts.create": true } }
    },
    ...seed
  };
  calls = [];
  failPrivatePatchFor = null;
}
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
globalThis.fetch = async (input, init = {}) => {
  const url = String(input);
  if (url.includes("googleapis.com/service_accounts")) return Response.json({ keys: [jwk] });
  if (url === "https://oauth2.googleapis.com/token") {
    return Response.json({ access_token: "sa-token", expires_in: 3600 });
  }
  const m = /firestore\.googleapis\.com\/v1\/projects\/[^/]+\/databases\/\(default\)\/documents\/([^?]+)(?:\?(.*))?$/.exec(url);
  if (!m) return new Response("not mocked: " + url, { status: 404 });
  const path = decodeURIComponent(m[1]);
  const parts = path.split("/");
  const qs = new URLSearchParams(m[2] || "");
  const method = init.method || "GET";
  calls.push({ method, path, auth: init.headers?.Authorization || "", qs: m[2] || "" });
  if (method === "GET" && parts.length === 1) {
    const col = db[parts[0]] || {};
    return Response.json({ documents: Object.entries(col).map(([id, data]) => ({
      name: `projects/x/databases/(default)/documents/${parts[0]}/${id}`,
      fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, toFs(v)]))
    })) });
  }
  const col = parts[0], id = parts.slice(1).join("/");
  if (method === "GET") {
    const data = db[col]?.[id];
    if (!data) return Response.json({ error: {} }, { status: 404 });
    return Response.json({ fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, toFs(v)])) });
  }
  if (method === "POST") {
    const docId = qs.get("documentId") || "auto" + Math.random().toString(36).slice(2, 9);
    db[col] = db[col] || {};
    if (db[col][docId]) return Response.json({ error: {} }, { status: 409 });
    db[col][docId] = fromFs(JSON.parse(init.body).fields);
    return Response.json({ name: `projects/x/databases/(default)/documents/${col}/${docId}` });
  }
  if (method === "PATCH") {
    if (col === "books_private" && failPrivatePatchFor === id) {
      return Response.json({ error: {} }, { status: 500 });
    }
    if (qs.get("currentDocument.exists") === "true" && !db[col]?.[id]) {
      return Response.json({ error: {} }, { status: 404 });
    }
    db[col] = db[col] || {};
    const doc = { ...(db[col][id] || {}) };
    const fields = fromFs(JSON.parse(init.body || "{}").fields || {});
    const mask = qs.getAll("updateMask.fieldPaths");
    if (mask.length) {
      for (const f of mask) {
        if (Object.prototype.hasOwnProperty.call(fields, f)) doc[f] = fields[f];
        else delete doc[f]; // قناع بلا قيمة = حذف فعلي
      }
    } else Object.assign(doc, fields);
    db[col][id] = doc;
    return Response.json({});
  }
  if (method === "DELETE") {
    if (db[col]) delete db[col][id];
    return Response.json({});
  }
  return new Response("unhandled", { status: 400 });
};

/* ---------- R2 وهمي ---------- */
function freshBucket() {
  const store = new Map();
  return {
    store,
    async head(key) {
      const o = store.get(key);
      return o ? { size: o.bytes.length, httpEtag: '"e"', writeHttpMetadata(h) { h.set("Content-Type", o.type); } } : null;
    },
    async get(key, opts) {
      const o = store.get(key);
      if (!o) return null;
      let bytes = o.bytes;
      if (opts?.range) bytes = bytes.slice(opts.range.offset, opts.range.length ? opts.range.offset + opts.range.length : undefined);
      return { body: bytes, size: o.bytes.length, httpEtag: '"e"',
        async text() { return new TextDecoder().decode(bytes); },
        writeHttpMetadata(h) { h.set("Content-Type", o.type); } };
    },
    async put(key, body, opts) {
      const bytes = body instanceof Uint8Array ? body : new Uint8Array(await new Response(body).arrayBuffer());
      store.set(key, { bytes, type: opts?.httpMetadata?.contentType || "application/octet-stream" });
    },
    async delete(key) { store.delete(key); },
    async list() { return { objects: [...store.keys()].map((key) => ({ key, size: store.get(key).bytes.length })), truncated: false }; }
  };
}
function makeEnv(bucket, withSa = true) {
  return {
    FIREBASE_PROJECT_ID: "safaqat-kitabiya", SAFAQAT_BUCKET: bucket,
    ...(withSa ? {
      FIREBASE_SA_CLIENT_EMAIL: "bridge@example.iam.gserviceaccount.com",
      FIREBASE_SA_PRIVATE_KEY: privateKey.export({ type: "pkcs8", format: "pem" })
    } : {})
  };
}
const call = (path, init, env) =>
  worker.fetch(new Request("https://api.safaqatkitabiya.com" + path, init), env, {});
const auth = (t) => ({ Authorization: `Bearer ${t}` });
const jsonPost = (t, body) => ({
  method: "POST",
  headers: { ...(t ? auth(t) : {}), "Content-Type": "application/json" },
  body: JSON.stringify(body)
});
function readerIndex(bucket) {
  const o = bucket.store.get("private/catalog/reader-index.json");
  return o ? JSON.parse(new TextDecoder().decode(o.bytes)).books : null;
}

test("معاينة كوبون: موثّق فقط، حقول عرض فقط، ورمز خاطئ عام", async () => {
  resetDb({ coupons: {
    SAVE10: { type: "percent", value: 10, scope: "all", active: true,
      currency: "EGP", internalNote: "secret", createdBy: "x@example.com" },
    AUTO5: { type: "fixed", value: 5, scope: "all", active: true, autoApply: true },
    HIDDEN: { type: "fixed", value: 99, scope: "all", active: true }
  } });
  const env = makeEnv(freshBucket());
  let res = await call("/coupons/preview", jsonPost(null, { code: "SAVE10" }), env);
  assert.equal(res.status, 401);
  res = await call("/coupons/preview", jsonPost(customer, { code: "save10" }), env);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.coupon.value, 10);
  assert.ok(!("internalNote" in data.coupon));
  assert.ok(!("createdBy" in data.coupon));
  res = await call("/coupons/preview", jsonPost(customer, { code: "NOPE" }), env);
  assert.equal(res.status, 400);
  assert.equal((await res.json()).message, "رمز الكوبون غير صحيح.");
  res = await call("/coupons/auto", { method: "GET" }, env);
  const auto = await res.json();
  assert.deepEqual(auto.coupons.map((c) => c.code), ["AUTO5"]);
});

test("معاينة كوبون محدودة المعدل لكل حساب", async () => {
  resetDb({ coupons: {} });
  const env = makeEnv(freshBucket());
  const t = token("rate1", "rate@example.com");
  let last;
  for (let i = 0; i < 11; i++) {
    last = await call("/coupons/preview", jsonPost(t, { code: "X" + i }), env);
  }
  assert.equal(last.status, 429);
});

test("ترحيل authors_private: بريد للخاص، أعلام صريحة، شارة صارمة، عكس ممكن", async () => {
  resetDb({
    books: { b1: { title: "كتاب", published: true, paperPrice: 10, authorId: "a1", authorName: "موثق" } },
    authors: {
      a1: { name: "موثق", linkedEmail: "Author@Example.com", isVerified: true },
      a2: { name: "غير موثق", linkedEmail: "b@example.com" },
      a3: { name: "بلا بريد", isVerified: true }
    },
    authors_private: {}
  });
  const env = makeEnv(freshBucket());
  let res = await call("/admin/authors-private/migrate", jsonPost(dev, {}), env);
  assert.equal(res.status, 200);
  const counts = await res.json();
  assert.equal(counts.migrated, 3);
  assert.equal(db.authors_private.a1.linkedEmail, "author@example.com");
  assert.ok(!("linkedEmail" in db.authors.a1));
  assert.equal(db.authors.a1.isVerified, true);
  assert.equal(db.authors.a1.hasLinkedEmail, true);
  assert.equal(db.authors.a2.isVerified, false);
  assert.equal(db.authors.a2.hasLinkedEmail, true);
  assert.equal(db.authors.a3.hasLinkedEmail, false);
  // مؤلف الحساب نفسه فقط
  const mine = token("u9", "author@example.com");
  res = await call("/authors/me", { method: "GET", headers: auth(mine) }, env);
  const me = await res.json();
  assert.equal(me.author.id, "a1");
  assert.equal(me.author.isVerified, true);
  assert.ok(!("linkedEmail" in me.author));
  // قائمة الكنترول بصلاحية، ورفض بلا صلاحية
  res = await call("/admin/authors-private", { method: "GET", headers: auth(customer) }, env);
  assert.equal(res.status, 403);
  // العكس يعيد البريد للعام من الخاص بلا فقدان
  res = await call("/admin/authors-private/restore", jsonPost(dev, {}), env);
  assert.equal((await res.json()).restored, 2);
  assert.equal(db.authors.a1.linkedEmail, "author@example.com");
});
