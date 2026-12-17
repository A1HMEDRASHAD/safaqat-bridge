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

test("ترحيل داخل تحديث الكتالوج: كتابة الخاص وحذف الحقول من books وبلا تسريب", async () => {
  resetDb({
    books: {
      b1: { title: "أول", published: true, paperPrice: 10, ebookKey: "books/b1.pdf", authorEmail: "Author1@Example.com" },
      b2: { title: "ثانٍ", published: true, paperPrice: 10, ebookUrl: "https://api.safaqatkitabiya.com/file?key=books/b2.pdf", authorEmail: "a2@example.com" },
      b3: { title: "ثالث", published: true, paperPrice: 10 },
      b4: { title: "رابع", published: true, paperPrice: 10, ebookKey: "", authorEmail: "" },
      b5: { title: "خامس", published: true, paperPrice: 10 }
    },
    books_private: {
      b3: { ebookKey: "books/b3.pdf", authorEmail: "a3@example.com", updatedAt: "2026-01-01T00:00:00Z" },
      b4: { ebookKey: "books/b4-real.pdf", authorEmail: "a4@example.com", updatedAt: "2026-01-01T00:00:00Z" }
    }
  });
  const bucket = freshBucket();
  const env = makeEnv(bucket);
  const cat = await __test.refreshPublicCatalog(env, "safaqat-kitabiya", "https://safaqatkitabiya.com");

  // الخاص كُتب من القديم، وebookUrl تحول لمفتاح، والبريد طُبّع صغيراً
  assert.equal(db.books_private.b1.ebookKey, "books/b1.pdf");
  assert.equal(db.books_private.b1.authorEmail, "author1@example.com");
  assert.ok(db.books_private.b1.updatedAt);
  assert.equal(db.books_private.b2.ebookKey, "books/b2.pdf");
  // قيمة خاصة قائمة لا تُمسح بقيم قديمة فارغة
  assert.equal(db.books_private.b4.ebookKey, "books/b4-real.pdf");
  assert.equal(db.books_private.b4.authorEmail, "a4@example.com");
  // الحقول حُذفت فعلياً من وثائق books
  for (const id of ["b1", "b2", "b4"]) {
    assert.ok(!("ebookKey" in db.books[id]), id);
    assert.ok(!("ebookUrl" in db.books[id]), id);
    assert.ok(!("authorEmail" in db.books[id]), id);
  }
  // الكتابة والحذف بحساب الخدمة، والحذف بقناع بلا قيم
  const del = calls.find((c) => c.method === "PATCH" && c.path === "books/b1");
  assert.equal(del.auth, "Bearer sa-token");
  assert.match(del.qs, /updateMask\.fieldPaths=ebookKey/);
  assert.match(del.qs, /updateMask\.fieldPaths=authorEmail/);

  // hasEbook من الخاص، والكتالوج العام بلا مفتاح ولا بريد
  const byId = Object.fromEntries(cat.items.map((i) => [i.id, i]));
  assert.equal(byId.b1.hasEbook, true);
  assert.equal(byId.b2.hasEbook, true);
  assert.equal(byId.b3.hasEbook, true);
  assert.equal(byId.b4.hasEbook, true);
  assert.equal(byId.b5.hasEbook, false);
  const pub = JSON.stringify(cat.items);
  assert.ok(!pub.includes("books/b1.pdf") && !pub.includes("author1@example.com"));
  assert.ok(!pub.includes("ebookKey") && !pub.includes("authorEmail"));

  // فهرس القارئ من الخاص (مفتاح + بريد مؤلف)
  const idx = readerIndex(bucket);
  assert.equal(idx.b1.key, "books/b1.pdf");
  assert.equal(idx.b1.authorEmail, "author1@example.com");
  assert.equal(idx.b3.key, "books/b3.pdf");
  assert.equal(idx.b5, undefined);

  // idempotent: تحديث ثانٍ بلا كتابات خاصة جديدة وhasEbook ثابت
  const patchesBefore = calls.filter((c) => c.method === "PATCH").length;
  const cat2 = await __test.refreshPublicCatalog(env, "safaqat-kitabiya", "https://safaqatkitabiya.com");
  assert.equal(calls.filter((c) => c.method === "PATCH").length, patchesBefore);
  assert.equal(cat2.items.find((i) => i.id === "b1").hasEbook, true);
});

test("فشل ترحيل كتاب لا يفشل الكتالوج ولا يحذف حقوله", async () => {
  resetDb({
    books: {
      bx: { title: "عاطل", published: true, paperPrice: 10, ebookKey: "books/bx.pdf", authorEmail: "ax@example.com" },
      by: { title: "سليم", published: true, paperPrice: 10, ebookKey: "books/by.pdf" }
    }
  });
  failPrivatePatchFor = "bx";
  const bucket = freshBucket();
  const cat = await __test.refreshPublicCatalog(
    makeEnv(bucket), "safaqat-kitabiya", "https://safaqatkitabiya.com");
  assert.equal(cat.items.length, 2);
  assert.equal(cat.items.find((i) => i.id === "bx").hasEbook, true); // من القديم مؤقتاً
  assert.equal(db.books.bx.ebookKey, "books/bx.pdf"); // لم يُحذف قبل نجاح الخاص
  assert.equal(db.books_private.bx, undefined);
  assert.equal(db.books_private.by.ebookKey, "books/by.pdf");
  assert.ok(!("ebookKey" in db.books.by));
});

test("حد الترحيل لكل دفعة يُكمل عبر دفعات متتالية", async () => {
  resetDb({
    books: {
      c1: { title: "1", ebookKey: "books/c1.pdf" },
      c2: { title: "2", ebookKey: "books/c2.pdf" },
      c3: { title: "3", authorEmail: "c3@example.com" }
    }
  });
  const env = makeEnv(freshBucket());
  const saToken = await __test.getServiceAccountToken(env);
  const books = Object.entries(db.books).map(([id, d]) => ({ id, ...d }));
  const privateById = new Map();
  const first = await __test.migrateBookPrivateFields(env, "safaqat-kitabiya",
    { books, privateById, saToken, limit: 2 });
  assert.equal(first.candidates, 3);
  assert.equal(first.migrated, 2);
  assert.equal(first.remaining, 1);
  const second = await __test.migrateBookPrivateFields(env, "safaqat-kitabiya",
    { books, privateById, saToken, limit: 2 });
  assert.equal(second.migrated, 1);
  assert.equal(second.remaining, 0);
  assert.equal(db.books_private.c3.authorEmail, "c3@example.com");
  assert.ok(!("authorEmail" in db.books.c3));
});

test("نقاط الكنترول: صلاحيات POST/GET/DELETE ومigrate", async () => {
  resetDb({
    books: { b1: { title: "كتاب", published: true, ebookKey: "books/legacy.pdf", authorEmail: "old@example.com" } }
  });
  const bucket = freshBucket();
  const env = makeEnv(bucket);

  // POST: بلا توكن 401، عميل/viewer بلا صلاحية 403
  assert.equal((await call("/admin/books-private",
    jsonPost(null, { bookId: "b1", ebookKey: "books/b1.pdf" }), env)).status, 401);
  assert.equal((await call("/admin/books-private",
    jsonPost(customer, { bookId: "b1", ebookKey: "books/b1.pdf" }), env)).status, 403);
  assert.equal((await call("/admin/books-private",
    jsonPost(viewer, { bookId: "b1", ebookKey: "books/b1.pdf" }), env)).status, 403);
  // creator يكتب، والرد لا يعيد المفتاح، وحقول books القديمة تُحذف
  const created = await call("/admin/books-private",
    jsonPost(creator, { bookId: "b1", ebookKey: "books/b1.pdf", authorEmail: "New@Example.com" }), env);
  assert.equal(created.status, 200);
  const createdBody = await created.json();
  assert.equal(createdBody.hasEbook, true);
  assert.ok(!JSON.stringify(createdBody).includes("books/b1.pdf"));
  assert.equal(db.books_private.b1.authorEmail, "new@example.com");
  assert.ok(!("ebookKey" in db.books.b1) && !("authorEmail" in db.books.b1));
  assert.equal(readerIndex(bucket).b1.key, "books/b1.pdf");
  // editor/admin/dev يكتبون أيضاً (حقل غائب = بلا تغيير للآخر)
  assert.equal((await call("/admin/books-private",
    jsonPost(editor, { bookId: "b1", authorEmail: "ed@example.com" }), env)).status, 200);
  assert.equal(db.books_private.b1.ebookKey, "books/b1.pdf");
  assert.equal((await call("/admin/books-private",
    jsonPost(admin, { bookId: "b1", ebookKey: "books/b1.pdf" }), env)).status, 200);
  assert.equal((await call("/admin/books-private",
    jsonPost(dev, { bookId: "b1", ebookKey: "books/b1.pdf", authorEmail: "ed@example.com" }), env)).status, 200);

  // GET: viewer/editor/admin/dev فقط
  assert.equal((await call("/admin/books-private/b1", { headers: auth(customer) }, env)).status, 403);
  assert.equal((await call("/admin/books-private/b1", { headers: auth(creator) }, env)).status, 403);
  assert.equal((await call("/admin/books-private/b1", { headers: auth(deleter) }, env)).status, 403);
  assert.equal((await call("/admin/books-private/b1", { headers: auth(noperm) }, env)).status, 403);
  const got = await (await call("/admin/books-private/b1", { headers: auth(viewer) }, env)).json();
  assert.deepEqual(
    { ok: got.ok, ebookKey: got.ebookKey, authorEmail: got.authorEmail },
    { ok: true, ebookKey: "books/b1.pdf", authorEmail: "ed@example.com" });
  assert.equal((await call("/admin/books-private/b1", { headers: auth(editor) }, env)).status, 200);
  const missing = await (await call("/admin/books-private/nope", { headers: auth(dev) }, env)).json();
  assert.equal(missing.exists, false);
  assert.equal(missing.ebookKey, "");

  // migrate: إدارة/مطور فقط، أعداد بلا قيم
  db.books.b2 = { title: "قديم", ebookKey: "books/b2.pdf", authorEmail: "b2@example.com" };
  assert.equal((await call("/admin/books-private/migrate", jsonPost(editor, {}), env)).status, 403);
  const mig = await call("/admin/books-private/migrate", jsonPost(admin, {}), env);
  assert.equal(mig.status, 200);
  const migText = await mig.text();
  const migBody = JSON.parse(migText);
  assert.equal(migBody.migrated, 1);
  assert.equal(migBody.remaining, 0);
  assert.ok(!migText.includes("books/b2.pdf") && !migText.includes("b2@example.com"));
  assert.equal(db.books_private.b2.ebookKey, "books/b2.pdf");
  assert.ok(!("ebookKey" in db.books.b2));

  // DELETE: books.delete أو إدارة/مطور فقط، ويحذف الفهرس
  assert.equal((await call("/admin/books-private/b1",
    { method: "DELETE", headers: auth(editor) }, env)).status, 403);
  assert.equal((await call("/admin/books-private/b1",
    { method: "DELETE", headers: auth(viewer) }, env)).status, 403);
  assert.equal((await call("/admin/books-private/b1",
    { method: "DELETE", headers: auth(deleter) }, env)).status, 200);
  assert.equal(db.books_private.b1, undefined);
  assert.equal(readerIndex(bucket).b1, undefined);
  const afterDel = await (await call("/admin/books-private/b1", { headers: auth(dev) }, env)).json();
  assert.equal(afterDel.exists, false);
});

test("تحقق المدخلات ومسح صريح وغياب حساب الخدمة", async () => {
  resetDb({ books: { b1: { title: "كتاب", published: true } } });
  const bucket = freshBucket();
  const env = makeEnv(bucket);
  assert.equal((await call("/admin/books-private",
    jsonPost(dev, { bookId: "../x", ebookKey: "books/x.pdf" }), env)).status, 400);
  assert.equal((await call("/admin/books-private",
    jsonPost(dev, { bookId: "__bad__", ebookKey: "books/x.pdf" }), env)).status, 400);
  assert.equal((await call("/admin/books-private/a%2Fb",
    { headers: auth(dev) }, env)).status, 400);
  assert.equal((await call("/admin/books-private",
    jsonPost(dev, { bookId: "b1", ebookKey: "public/covers/x.jpg" }), env)).status, 400);
  assert.equal((await call("/admin/books-private",
    jsonPost(dev, { bookId: "b1", ebookKey: "books/../secret.pdf" }), env)).status, 400);
  assert.equal((await call("/admin/books-private",
    jsonPost(dev, { bookId: "b1", authorEmail: "not-an-email" }), env)).status, 400);
  assert.equal(__test.isSafeBookId("book-1"), true);
  assert.equal(__test.isSafeBookId("a/b"), false);

  // مسح صريح بفارغ يفرّغ الخاص ومدخل الفهرس
  await call("/admin/books-private",
    jsonPost(dev, { bookId: "b1", ebookKey: "books/b1.pdf", authorEmail: "a@example.com" }), env);
  assert.equal(readerIndex(bucket).b1.key, "books/b1.pdf");
  const cleared = await (await call("/admin/books-private",
    jsonPost(dev, { bookId: "b1", ebookKey: "", authorEmail: "" }), env)).json();
  assert.equal(cleared.hasEbook, false);
  const got = await (await call("/admin/books-private/b1", { headers: auth(dev) }, env)).json();
  assert.equal(got.ebookKey, "");
  assert.equal(got.authorEmail, "");
  assert.equal(readerIndex(bucket).b1, undefined);

  // بلا حساب خدمة: 503 صريح لا كتابة بتوكن العميل
  const noSa = makeEnv(freshBucket(), false);
  const res = await call("/admin/books-private",
    jsonPost(dev, { bookId: "b1", ebookKey: "books/b1.pdf" }), noSa);
  assert.equal(res.status, 503);
  assert.equal((await res.json()).code, "SERVICE_ACCOUNT_REQUIRED");
});

test("كتالوج HTTP بعد الترحيل: hasEbook صحيح وبلا تسريب", async () => {
  resetDb({
    books: { b1: { title: "كتاب", published: true, paperPrice: 10 } },
    books_private: { b1: { ebookKey: "books/b1.pdf", authorEmail: "a@example.com" } }
  });
  const env = makeEnv(freshBucket());
  const res = await call("/catalog/books.json", {}, env);
  assert.equal(res.status, 200);
  const text = await res.text();
  const body = JSON.parse(text);
  assert.equal(body.books[0].hasEbook, true);
  assert.ok(!text.includes("books/b1.pdf") && !text.includes("a@example.com"));
});

test("قواعد Firestore المسودة: منع الحقول في books وقصر الخاص على الصلاحيات", () => {
  const rules = readFileSync(new URL("../firestore.rules.draft", import.meta.url), "utf8");
  assert.match(rules, /noLegacyBookPrivateFields\(request\.resource\.data\)/);
  assert.match(rules, /hasAny\(\['ebookKey', 'authorEmail', 'ebookUrl'\]\)/);
  const priv = rules.slice(rules.indexOf("match /books_private/{id}"));
  assert.match(priv, /hasPerm\('books\.view'\)/);
  assert.match(priv, /hasPerm\('books\.create'\)/);
  assert.match(priv, /hasPerm\('books\.edit'\)/);
  assert.match(priv, /hasPerm\('books\.delete'\)/);
  assert.ok(!/match \/books_private\/\{id\} \{\s*allow read, write: if isDev\(\);/.test(rules));
});
