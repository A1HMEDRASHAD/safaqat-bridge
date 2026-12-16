// QA 2026-12-16: خلاصات UTF-8/سعر صفري + مقولات + مؤلفو sitemap عند حصة Firestore
// تشغيل: node --test tests/
import test from "node:test";
import assert from "node:assert/strict";
import worker, { __test } from "../_worker.js";

const store = new Map();
const bucket = {
  async get(k) { return store.has(k) ? { text: async () => store.get(k) } : null; },
  async put(k, v) { store.set(k, String(v)); },
  async list() { return { objects: [] }; },
  async delete(k) { store.delete(k); }
};
const env = { SAFAQAT_BUCKET: bucket };

// كاش كتالوج R2 كما هو حياً: كتاب بسعر ووصف فيه surrogate وحيد، وكتاب مجاني ebook_only
store.set("private/catalog/books.json", JSON.stringify({
  ok: true, count: 3, authorsCount: 2, verifiedAuthorsCount: 1,
  books: [
    { id: "b1", title: "كتاب بسعر", authorId: "a1", authorName: "مؤلف أول", authorVerified: true,
      authorUrl: "https://safaqatkitabiya.com/?p=author&id=a1", category: "روايات", branch: "",
      description: "وصف فيه surrogate وحيد \uD802 وتحكم \u0001 وإيموجي 📚 سليم",
      availability: "both", isFree: false, paperPrice: 120, oldPaperPrice: 0,
      cover: "https://x.test/c1.jpg", url: "https://safaqatkitabiya.com/?p=book&id=b1", updatedAt: "2026-12-16" },
    { id: "b2", title: "كتاب مجاني", authorId: "a2", authorName: "مؤلف ثانٍ", authorVerified: false,
      authorUrl: "https://safaqatkitabiya.com/?p=author&id=a2", category: "روايات", branch: "",
      description: "مجاني إلكتروني فقط", availability: "ebook_only", isFree: true,
      paperPrice: 0, oldPaperPrice: 0, cover: "https://x.test/c2.jpg",
      url: "https://safaqatkitabiya.com/?p=book&id=b2", updatedAt: "2026-12-16" },
    { id: "b3", title: "كتاب آخر", authorId: "a1", authorName: "مؤلف أول", authorVerified: true,
      authorUrl: "https://safaqatkitabiya.com/?p=author&id=a1", category: "روايات", branch: "",
      description: "وصف عادي", availability: "both", isFree: false, paperPrice: 90, oldPaperPrice: 0,
      cover: "https://x.test/c3.jpg", url: "https://safaqatkitabiya.com/?p=book&id=b3", updatedAt: "2026-12-16" }
  ]
}));

// Firestore محظور بالحصة كما حياً (429) لكل المجموعات
globalThis.fetch = async () =>
  new Response(JSON.stringify({ error: { code: 429, status: "RESOURCE_EXHAUSTED" } }),
    { status: 429, headers: { "Content-Type": "application/json" } });

const call = (path) => worker.fetch(new Request("https://api.safaqatkitabiya.com" + path), env, {});
const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

test("cleanText: يحذف surrogate الوحيد والتحكم ويبقي الزوج الصحيح", () => {
  assert.equal(__test.cleanText("أ\uD802ب\u0001📚"), "أب📚");
  assert.equal(__test.cleanText("سليم"), "سليم");
});

test("feeds: لا سعر صفري ولا مجاني، وUTF-8 سليم في XML وCSV", async () => {
  for (const p of ["/feeds/google.xml", "/feeds/youtube.xml", "/feeds/meta.csv", "/feeds/tiktok.csv"]) {
    const r = await call(p); const t = await r.text();
    assert.equal(r.status, 200, p);
    assert.equal(r.headers.get("x-feed-count"), "2", p);
    assert.doesNotMatch(t, /(?<![0-9])0\.00 EGP/, p);
    assert.doesNotMatch(t, /كتاب مجاني/, p);
    assert.doesNotMatch(t, LONE, p);
    assert.doesNotMatch(t, /\u0001/, p);
    assert.match(t, /📚/, p);
    // ترميز UTF-8 صارم بلا استبدال
    assert.equal(new TextDecoder("utf-8", { fatal: true }).decode(new TextEncoder().encode(t)), t, p);
  }
});

test("quotes: عند حصة Firestore يرجع احتياطي أدبي verified:false لا صفراً", async () => {
  const r = await call("/catalog/quotes.json");
  const d = await r.json();
  assert.equal(r.status, 200);
  assert.ok(d.count > 0);
  assert.equal(d.source, "fallback");
  assert.ok(d.quotes.every((q) => q.text && q.verified === false && q.kind === "اقتباس أدبي"));
});

test("sitemap: صفحات مؤلفين مشتقة من كاش الكتالوج عند الحصة", async () => {
  const r = await call("/sitemap.xml"); const t = await r.text();
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("x-sitemap-authors"), "2");
  assert.match(t, /\?p=author&amp;id=a1/);
  assert.match(t, /\?p=author&amp;id=a2/);
  assert.match(t, /\?p=book&amp;id=b2/); // المجاني يبقى في الخريطة والمتجر
  assert.doesNotMatch(t, LONE);
});
