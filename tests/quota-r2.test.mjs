// v3.14: الكتالوج والقراءة من R2 بلا أي قراءة Firestore في الحالة الطبيعية.
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../_worker.js";

const store = new Map();
const now = new Date().toISOString();
store.set("private/catalog/books.json", JSON.stringify({
  ok: true, count: 1, authorsCount: 1, verifiedAuthorsCount: 0, cachedAt: now,
  books: [{ id: "b1", title: "كتاب", authorId: "a1", authorName: "مؤلف", category: "الروايات",
    branch: "رواية", availability: "both", hasEbook: true, isFree: true, paperPrice: 0, cover: "", tags: [] }],
  authors: [{ id: "a1", name: "مؤلف", verified: false, url: "" }]
}));
store.set("private/catalog/reader-index.json", JSON.stringify({
  cachedAt: now,
  books: { b1: { key: "books/b1.pdf", previewPercent: 10, isFree: true, published: true, availability: "both" } }
}));
store.set("books/b1.pdf", "PDF-CONTENT-0123456789");
const bucket = {
  async get(key) {
    if (!store.has(key)) return null;
    const body = store.get(key);
    const bytes = new TextEncoder().encode(body);
    return { body: bytes, text: async () => body, size: bytes.length, httpEtag: '"e"',
      writeHttpMetadata(h) { h.set("Content-Type", key.endsWith(".pdf") ? "application/pdf" : "application/json"); } };
  },
  async head(key) { return store.has(key) ? { size: store.get(key).length, httpEtag: '"e"',
    writeHttpMetadata(h) { h.set("Content-Type", "application/pdf"); } } : null; },
  async put(key, value) { store.set(key, typeof value === "string" ? value : ""); return {}; },
  async list() { return { objects: [], truncated: false }; },
  async delete(key) { store.delete(key); }
};
let firestoreCalls = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts) => {
  if (String(url).includes("firestore.googleapis.com")) {
    firestoreCalls++;
    return new Response("quota", { status: 429 });
  }
  return realFetch(url, opts);
};
const env = { FIREBASE_PROJECT_ID: "safaqat-kitabiya", SAFAQAT_BUCKET: bucket };

test("catalog served from R2 twice with zero Firestore reads", async () => {
  for (let i = 0; i < 2; i++) {
    const res = await worker.fetch(new Request("https://api.safaqatkitabiya.com/catalog/books.json"), env);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.count, 1);
    assert.equal(data.source, "r2-cache");
    assert.equal(data.authors.length, 1);
  }
  assert.ok(firestoreCalls <= 1, "currency migration probe at most once per isolate");
});

test("free book read served from reader index with zero Firestore reads", async () => {
  const res = await worker.fetch(new Request("https://api.safaqatkitabiya.com/read?bookId=b1"), env);
  const body = await res.text(); assert.equal(res.status, 200, body);
  assert.match(body, /PDF-CONTENT/);
  assert.ok(firestoreCalls <= 1);
});
