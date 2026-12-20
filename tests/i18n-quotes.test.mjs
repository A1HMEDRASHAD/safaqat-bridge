import test from "node:test";
import assert from "node:assert/strict";
import worker, { __test } from "../_worker.js";

const mkBucket = () => {
  const store = new Map();
  return {
    async get(k) { return store.has(k) ? { text: async () => store.get(k) } : null; },
    async put(k, v) { store.set(k, String(v)); },
    async list() { return { objects: [] }; },
    async delete(k) { store.delete(k); }
  };
};
const call = (path, bucket) =>
  worker.fetch(new Request("https://api.safaqatkitabiya.com" + path), { SAFAQAT_BUCKET: bucket }, {});

const fsDoc = (col, id, data) => ({
  name: `projects/x/databases/(default)/documents/${col}/${id}`,
  fields: Object.fromEntries(Object.entries(data).map(([k, v]) =>
    [k, typeof v === "boolean" ? { booleanValue: v } : { stringValue: String(v) }]))
});

test("seed: 8 fallback quotes carry en/tr text+author fields", () => {
  assert.equal(__test.FALLBACK_QUOTES.length, 8);
  for (const q of __test.FALLBACK_QUOTES) {
    assert.ok(q.textEn && q.textTr, q.text);
    assert.ok("authorEn" in q && "authorTr" in q, q.text);
    if (q.author) assert.ok(q.authorEn && q.authorTr, q.author);
    assert.equal(__test.localizeQuote(q, "en").translated, true);
    assert.equal(__test.localizeQuote(q, "tr").text, q.textTr);
  }
});

test("localizeQuote: missing translation falls back to Arabic + translated:false, never breaks", () => {
  const q = { text: "نص عربي", author: "كاتب", verified: true };
  assert.deepEqual(__test.localizeQuote(q, "en"),
    { text: "نص عربي", author: "كاتب", verified: true, translated: false });
  assert.equal(__test.localizeQuote(q, "tr").translated, false);
  assert.equal(__test.localizeQuote(null, "en").translated, undefined);
  assert.deepEqual(__test.quoteI18nFields({ textEn: " Hi ", textTr: "", authorEn: "A", junk: 1 }),
    { textEn: "Hi", authorEn: "A" });
});

test("Firestore author_quotes: fields preserved, /quotes?lang localizes with Arabic fallback", async () => {
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes("/author_quotes")) return Response.json({ documents: [
      fsDoc("author_quotes", "q1", { published: true, verified: true, authorId: "a1",
        author: "كاتب موثق", text: "اقتباس عربي", textEn: "An English quote",
        authorEn: "Verified Author", textTr: "Türkçe bir alıntı", authorTr: "Doğrulanmış Yazar" }),
      fsDoc("author_quotes", "q2", { published: true, verified: true, authorId: "a1",
        author: "كاتب موثق", text: "اقتباس ثانٍ", textEn: "Second quote" })
    ] });
    if (u.includes("/authors")) return Response.json({ documents: [
      fsDoc("authors", "a1", { name: "كاتب موثق", isVerified: true, hasLinkedEmail: true })] });
    if (u.includes("/author_snippets")) return Response.json({ documents: [] });
    return Response.json({ error: {} }, { status: 404 });
  };
  const bucket = mkBucket();

  const ar = await (await call("/quotes", bucket)).json();
  assert.equal(ar.language, "ar");
  assert.equal(ar.source, "firestore");
  assert.equal(ar.quotes[0].text, "اقتباس عربي");
  assert.equal(ar.quotes[0].textEn, "An English quote");
  assert.equal(ar.quotes[0].authorTr, "Doğrulanmış Yazar");

  const en = await (await call("/quotes?lang=en", bucket)).json();
  assert.equal(en.language, "en");
  assert.deepEqual([en.quotes[0].text, en.quotes[0].author, en.quotes[0].translated],
    ["An English quote", "Verified Author", true]);
  // ترجمة نص بلا اسم مؤلف مترجم: الاسم يرجع للعربية
  assert.deepEqual([en.quotes[1].text, en.quotes[1].author, en.quotes[1].translated],
    ["Second quote", "كاتب موثق", true]);

  const tr = await (await call("/catalog/quotes.json?lang=tr", bucket)).json();
  assert.deepEqual([tr.quotes[0].text, tr.quotes[0].author, tr.quotes[0].translated],
    ["Türkçe bir alıntı", "Doğrulanmış Yazar", true]);
  assert.deepEqual([tr.quotes[1].text, tr.quotes[1].author, tr.quotes[1].translated],
    ["اقتباس ثانٍ", "كاتب موثق", false]);

  const bad = await (await call("/quotes?lang=fr", bucket)).json();
  assert.equal(bad.language, "ar");
  assert.equal(bad.quotes[0].text, "اقتباس عربي");
});

test("seed fallback endpoint: /quotes?lang=en|tr localized, Arabic default intact", async () => {
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ error: { code: 429, status: "RESOURCE_EXHAUSTED" } }),
      { status: 429, headers: { "Content-Type": "application/json" } });
  const bucket = mkBucket(); // bucket جديد يصفّر مذكرة الاقتباسات

  const en = await (await call("/quotes?lang=en", bucket)).json();
  assert.equal(en.source, "fallback");
  assert.equal(en.count, 8);
  assert.ok(en.quotes.every((q) => q.translated === true && q.text === q.textEn));
  assert.equal(en.quotes[3].author, "Cicero");

  const tr = await (await call("/quotes?lang=tr", bucket)).json();
  assert.ok(tr.quotes.every((q) => q.translated === true && q.text === q.textTr));

  const ar = await (await call("/catalog/quotes.json", bucket)).json();
  assert.equal(ar.language, "ar");
  assert.ok(ar.quotes.every((q) => q.text && q.verified === false && q.textEn && q.textTr));
});
