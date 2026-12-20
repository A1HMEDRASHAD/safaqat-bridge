// دفعات اقتباسات دورية + وسوم/تصنيفات + ترتيب بذائقة مجهولة المجاميع.
// تشغيل: node --test tests/quotes-batch-tags.test.mjs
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
const editor = token("e1", "editor@example.com");   // authors.edit
const noperm = token("n1", "noperm@example.com");   // بلا صلاحية

const mkBucket = () => {
  const store = new Map();
  return {
    store,
    async get(k) { return store.has(k) ? { text: async () => store.get(k) } : null; },
    async put(k, v) { store.set(k, String(v)); },
    async list() { return { objects: [] }; },
    async delete(k) { store.delete(k); }
  };
};
const call = (path, bucket, init = {}, env = {}) =>
  worker.fetch(new Request("https://api.safaqatkitabiya.com" + path, init),
    { SAFAQAT_BUCKET: bucket, ...env }, {});

function toFs(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toFs) } };
  if (typeof v === "object") return { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toFs(x)])) } };
  return { stringValue: String(v) };
}
const fsDoc = (col, id, data) => ({
  name: `projects/x/databases/(default)/documents/${col}/${id}`,
  fields: Object.fromEntries(Object.entries(data).map(([k, v]) =>
    [k, k.endsWith("At") && typeof v === "string" && v.includes("T") ? { timestampValue: v } : toFs(v)]))
});

// حالة Firestore وهمية قابلة لإضافة دفعة أثناء الاختبار
let batch = [];
let upstreamPrompt = "";
function mockFetch() {
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    if (url.includes("googleapis.com/service_accounts")) return Response.json({ keys: [jwk] });
    if (url.includes("/chat/completions")) {
      upstreamPrompt = JSON.parse(init.body).messages[0].content;
      return Response.json({ choices: [{ message: { content: "رد المساعد" } }] });
    }
    const m = /documents\/([^?]+)/.exec(url);
    if (!m) return Response.json({ error: {} }, { status: 404 });
    const path = decodeURIComponent(m[1]);
    if (path === "author_quotes") return Response.json({ documents: batch.map((q) => fsDoc("author_quotes", q.id, q.data)) });
    if (path === "author_snippets") return Response.json({ documents: [] });
    if (path === "authors") return Response.json({ documents: [
      fsDoc("authors", "a1", { name: "كاتب موثق", isVerified: true, hasLinkedEmail: true })] });
    if (path === "settings/quotes") return Response.json(
      fsDoc("settings", "quotes", { rotationSeconds: 45 }));
    if (path === "staff_accounts/editor@example.com") return Response.json(
      fsDoc("staff_accounts", "editor@example.com", { active: true, permissions: { "authors.edit": true } }));
    if (path === "staff_accounts/noperm@example.com") return Response.json(
      fsDoc("staff_accounts", "noperm@example.com", { active: true, permissions: { "orders.view": true } }));
    return Response.json({ error: {} }, { status: 404 });
  };
}
const quote = (id, text, extra = {}) => ({ id, data: {
  published: true, verified: true, authorId: "a1", author: "كاتب موثق", text, ...extra } });

test("labels: flexible batch formats normalized, deduped, capped; aliases mapped", () => {
  assert.deepEqual(__test.normalizeQuoteLabels("حكمة، #فلسفة; حكمه\nReading"), ["حكمة", "فلسفة", "Reading"]);
  assert.deepEqual(__test.normalizeQuoteLabels(["أ", "أ", "", "ب"]), ["أ", "ب"]);
  assert.equal(__test.normalizeQuoteLabels(Array.from({ length: 30 }, (_, i) => "t" + i)).length, 12);
  assert.deepEqual(__test.quoteTagFields({ topic: "حب", category: "شعر", tagsEn: ["love"], categoryTr: "şiir" }),
    { tags: ["حب"], categories: ["شعر"], tagsEn: ["love"], categoriesTr: ["şiir"] });
  assert.deepEqual(__test.quoteTagFields({}), {});
});

test("taste: aggregate labels only, personal fields dropped; ranking by category/tag/author", () => {
  const taste = __test.sanitizeQuoteTaste({
    tags: ["حكمه"], categories: ["فلسفة"], authors: ["كاتب موثق"],
    email: "secret@example.com", name: "اسم خاص", orders: [1], library: ["كتاب"] });
  assert.deepEqual(Object.keys(taste).sort(), ["authors", "categories", "tags"]);
  assert.equal(__test.sanitizeQuoteTaste({ email: "x@y.z" }), null);
  assert.equal(__test.sanitizeQuoteTaste("حكمة"), null);

  const items = __test.finalizeQuotes([
    { id: "1", text: "قديم بلا وسم", author: "آخر", verified: true, createdAt: "2026-01-01T00:00:00Z" },
    { id: "2", text: "حكمة فلسفية", author: "كاتب موثق", verified: true, tags: ["حكمة"], categories: ["فلسفة"], createdAt: "2026-01-02T00:00:00Z" },
    { id: "3", text: "وسم فقط", author: "آخر", verified: true, tagsEn: ["wisdom"], createdAt: "2026-01-03T00:00:00Z" }
  ]);
  assert.equal(__test.rankQuotesForTaste(items, taste, 3)[0].id, "2");
  assert.equal(__test.rankQuotesForTaste(items, { tags: ["Wisdom"] }, 3)[0].id, "3");
  // بلا ذائقة: الموثق/الأحدث أولاً بلا كسر
  assert.equal(__test.rankQuotesForTaste(items, null, 3).length, 3);
});

test("finalize/version/since: dedupe keeps newest, version changes with batch", () => {
  const a = __test.finalizeQuotes([
    { text: "نفس النص", author: "كاتب", createdAt: 1767225600 },
    { text: "نفس النص", author: "كاتب", createdAt: "2026-06-01T00:00:00Z", tags: "جديد" }]);
  assert.equal(a.length, 1);
  assert.equal(a[0].createdAt, "2026-06-01T00:00:00.000Z");
  assert.deepEqual(a[0].tags, ["جديد"]);
  assert.ok(a[0].id);
  const v1 = __test.quotesVersion(a);
  assert.notEqual(v1, __test.quotesVersion([...a, { id: "x", text: "جديد", author: "ك" }]));
  assert.equal(__test.parseQuoteSince("2026-06-01T00:00:00Z"), Date.parse("2026-06-01T00:00:00Z"));
  assert.equal(__test.parseQuoteSince("1767225600"), 1767225600000);
  assert.equal(__test.parseQuoteSince("ليس تاريخاً"), null);
  assert.equal(__test.QUOTES_R2_TTL_MS, 60 * 60 * 1000);
  assert.equal(__test.sanitizeRotationSeconds(45), 45);
  assert.equal(__test.sanitizeRotationSeconds(5), 120);
  assert.equal(__test.sanitizeRotationSeconds(99999), 120);
  assert.equal(__test.sanitizeRotationSeconds("abc"), 120);
  // ذوق الاقتباس نفسه (taste) يرتب مع ذائقة المستخدم
  const byTaste = __test.finalizeQuotes([
    { id: "1", text: "حماسي", author: "ك", taste: "حماسي", createdAt: "2026-01-02T00:00:00Z" },
    { id: "2", text: "هادئ", author: "ك", taste: "هادئ", createdAt: "2026-01-01T00:00:00Z" }]);
  assert.equal(__test.rankQuotesForTaste(byTaste, { taste: ["هادئ"] }, 2)[0].id, "2");
});

test("batch delivery: tags/categories/id/timestamps pass, newest first, since/tag/category/lang", async () => {
  mockFetch();
  batch = [
    quote("q1", "اقتباس الحكمة الأول", { tags: ["حكمة", "حياة"], categories: ["فلسفة"],
      source: "كتاب الحكمة", sourceEn: "Book of Wisdom", sourceTr: "Bilgelik Kitabı", taste: "تأملي",
      tagsEn: ["wisdom", "life"], categoriesEn: ["philosophy"], textEn: "First wisdom",
      createdAt: "2026-12-01T00:00:00Z" }),
    quote("q2", "اقتباس حب أحدث", { tag: "حب، شوق", category: "شعر", createdAt: "2026-12-20T00:00:00Z" })
  ];
  const bucket = mkBucket();
  const all = await (await call("/quotes", bucket)).json();
  assert.equal(all.count, 2);
  assert.equal(all.total, 2);
  assert.ok(all.version && all.updatedAt === "2026-12-20T00:00:00.000Z");
  assert.equal(all.quotes[0].id, "quote:q2"); // الأحدث أولاً فلا تُدفن الدفعة
  assert.deepEqual(all.quotes[0].tags, ["حب", "شوق"]);
  assert.deepEqual(all.quotes[0].categories, ["شعر"]);
  assert.deepEqual(all.quotes[1].tags, ["حكمة", "حياة"]);
  assert.equal(all.quotes[1].createdAt, "2026-12-01T00:00:00.000Z");
  assert.equal(all.rotationSeconds, 45);
  assert.equal(all.quotes[1].source, "كتاب الحكمة");
  assert.equal(all.quotes[1].sourceEn, "Book of Wisdom");
  assert.equal(all.quotes[1].sourceTr, "Bilgelik Kitabı");
  assert.equal(all.quotes[1].taste, "تأملي");
  assert.equal(all.quotes[0].source, "");

  const since = await (await call("/quotes?since=2026-12-10T00:00:00Z", bucket)).json();
  assert.deepEqual(since.quotes.map((q) => q.id), ["quote:q2"]);
  assert.equal(since.total, 2);
  const tagged = await (await call("/quotes?tag=" + encodeURIComponent("حكمه"), bucket)).json();
  assert.deepEqual(tagged.quotes.map((q) => q.id), ["quote:q1"]);
  const cat = await (await call("/quotes?category=" + encodeURIComponent("شعر"), bucket)).json();
  assert.deepEqual(cat.quotes.map((q) => q.id), ["quote:q2"]);
  const en = await (await call("/quotes?lang=en", bucket)).json();
  const q1en = en.quotes.find((q) => q.id === "quote:q1");
  assert.equal(q1en.text, "First wisdom");
  assert.deepEqual(q1en.tags, ["wisdom", "life"]);
  assert.deepEqual(q1en.categories, ["philosophy"]);
  assert.equal(q1en.source, "Book of Wisdom"); // المصدر يُوطَّن مع اللغة
  const tr = await (await call("/quotes?lang=tr", bucket)).json();
  assert.equal(tr.quotes.find((q) => q.id === "quote:q1").source, "Bilgelik Kitabı");

  const bad = await call("/quotes?since=banana", bucket);
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).code, "INVALID_SINCE");
});

test("refresh: batch appears immediately only with authors.edit/admin/dev; throttled", async () => {
  mockFetch();
  batch = [quote("q1", "قبل الدفعة", { createdAt: "2026-12-01T00:00:00Z" })];
  const bucket = mkBucket();
  const before = await (await call("/quotes", bucket)).json();
  assert.equal(before.count, 1);

  // دفعة جديدة في Firestore: الكاش يخدم القديم حتى التحديث الصريح أو TTL ساعة
  batch = [...batch, quote("q2", "من الدفعة الجديدة", { tags: ["جديد"], createdAt: "2026-12-21T00:00:00Z" })];
  assert.equal((await (await call("/quotes", bucket)).json()).count, 1);

  const anon = await call("/admin/quotes/refresh", bucket, { method: "POST" });
  assert.equal(anon.status, 403);
  const denied = await call("/admin/quotes/refresh", bucket,
    { method: "POST", headers: { Authorization: `Bearer ${noperm}` } });
  assert.equal(denied.status, 403);

  const ok = await call("/admin/quotes/refresh", bucket,
    { method: "POST", headers: { Authorization: `Bearer ${editor}` } });
  assert.equal(ok.status, 200);
  const refreshed = await ok.json();
  assert.equal(refreshed.count, 2);
  assert.notEqual(refreshed.version, before.version);
  assert.equal(refreshed.updatedAt, "2026-12-21T00:00:00.000Z");

  const after = await (await call("/quotes", bucket)).json();
  assert.equal(after.count, 2);
  assert.equal(after.quotes[0].text, "من الدفعة الجديدة");

  const again = await (await call("/admin/quotes/refresh", bucket,
    { method: "POST", headers: { Authorization: `Bearer ${editor}` } })).json();
  assert.equal(again.throttled, true);
});

test("assistant prompt: curated by aggregate taste, taste/personal data never reaches model", async () => {
  mockFetch();
  batch = [
    quote("q1", "حكمة تليق بالذائقة", { tags: ["حكمة"], categories: ["فلسفة"], createdAt: "2026-12-01T00:00:00Z" }),
    quote("q2", "اقتباس رياضي بعيد", { tags: ["رياضة"], categories: ["رياضة"], createdAt: "2026-12-20T00:00:00Z" })
  ];
  const bucket = mkBucket();
  const env = { AI_API_KEY: "test-key-not-google" };
  const res = await call("/ai/chat", bucket, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      message: "أعطني اقتباساً جميلاً",
      taste: { tags: ["حكمه"], categories: ["فلسفة"], authors: ["كاتب سري مفضل"],
        email: "secret@example.com", name: "اسم خاص جداً", orders: ["طلب-123"] }
    })
  }, env);
  assert.equal(res.status, 200);
  assert.ok(upstreamPrompt.includes("حكمة تليق بالذائقة"));
  assert.ok(upstreamPrompt.indexOf("حكمة تليق بالذائقة") < upstreamPrompt.indexOf("اقتباس رياضي بعيد"));
  assert.ok(!upstreamPrompt.includes("secret@example.com"));
  assert.ok(!upstreamPrompt.includes("اسم خاص جداً"));
  assert.ok(!upstreamPrompt.includes("طلب-123"));
  assert.ok(!upstreamPrompt.includes("كاتب سري مفضل")); // الذائقة نفسها لا تُمرَّر للنموذج

  // بلا قصد اقتباس: لا حقن ولا تضخيم للموجه
  upstreamPrompt = "";
  const plain = await call("/ai/chat", bucket, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message: "ما هي عاصمة اليمن؟", taste: { tags: ["حكمة"] } })
  }, env);
  assert.equal(plain.status, 200);
  assert.ok(!upstreamPrompt.includes("حكمة تليق بالذائقة"));
});
