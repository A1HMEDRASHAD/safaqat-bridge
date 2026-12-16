// خلاصات الكتالوج + إعدادات معاينة OG — تشغيل: node --test tests/
import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import worker, { __test } from "../_worker.js";

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "test-kid", alg: "RS256", use: "sig" };
function token(email) {
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const unsigned = `${enc({ alg: "RS256", kid: "test-kid" })}.${enc({
    aud: "safaqat-kitabiya", iss: "https://securetoken.google.com/safaqat-kitabiya",
    sub: "u-" + email, email, email_verified: true, exp: Math.floor(Date.now() / 1000) + 3600
  })}`;
  return `${unsigned}.${sign("sha256", Buffer.from(unsigned), privateKey).toString("base64url")}`;
}
const dev = token("rawialshamal@gmail.com");
const cust = token("cust@example.com");

const fsVal = (v) => typeof v === "boolean" ? { booleanValue: v }
  : typeof v === "number" ? { doubleValue: v } : { stringValue: String(v) };
const fsDoc = (id, fields) => ({
  name: `projects/p/databases/(default)/documents/books/${id}`,
  fields: Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, fsVal(v)]))
});
const books = [
  fsDoc("b1", { title: "كتاب أول", authorName: "مؤلف", paperPrice: 120, oldPaperPrice: 150, paperStock: 3, published: true, coverUrl: "https://x.test/c1.jpg", category: "روايات" }),
  fsDoc("b2", { title: "كتاب بلا غلاف", paperPrice: 80, published: true }),
  fsDoc("b3", { title: "مسودة", paperPrice: 10, published: false })
];

const store = new Map();
const bucket = {
  async get(k) { return store.has(k) ? { text: async () => store.get(k) } : null; },
  async put(k, v) { store.set(k, String(v)); },
  async list() { return { objects: [] }; },
  async delete(k) { store.delete(k); }
};
const env = { SAFAQAT_BUCKET: bucket };

globalThis.fetch = async (input) => {
  const u = String(input?.url || input);
  if (u.includes("googleapis.com/service_accounts")) return Response.json({ keys: [jwk] });
  if (u.includes("/documents/books?")) return Response.json({ documents: books });
  if (u.includes("/documents/authors?")) return Response.json({ documents: [] });
  if (u.includes("/documents/books/b2")) return Response.json(books[1]);
  return new Response("{}", { status: 404, headers: { "Content-Type": "application/json" } });
};
const call = (path, opts = {}) => worker.fetch(new Request("https://api.safaqatkitabiya.com" + path, opts), env, {});

test("feeds: google/youtube XML + meta/tiktok CSV, published only", async () => {
  for (const p of ["/feeds/google.xml", "/feeds/youtube.xml"]) {
    const r = await call(p); const t = await r.text();
    assert.equal(r.status, 200); assert.equal(r.headers.get("x-feed-count"), "2");
    assert.match(t, /xmlns:g=/); assert.match(t, /<g:price>150\.00 EGP<\/g:price>/);
    assert.match(t, /<g:sale_price>120\.00 EGP<\/g:sale_price>/); assert.doesNotMatch(t, /مسودة/);
  }
  const meta = await (await call("/feeds/meta.csv")).text();
  assert.ok(meta.replace(/^\uFEFF/, "").startsWith("id,")); // BOM قد يُجرّد عند فك الترميز assert.match(meta, /in stock/); assert.doesNotMatch(meta, /مسودة/);
  const tt = await (await call("/feeds/tiktok.csv")).text();
  assert.match(tt, /sku_id,/);
});

test("preview: GET default, POST developer-only, stored in R2 private/settings/preview.json", async () => {
  const before = await (await call("/settings/preview")).json();
  assert.equal(before.ok, true); assert.equal(before.preview.imageUrl, "");
  const noAuth = await call("/settings/preview", { method: "POST", body: JSON.stringify({ imageUrl: "https://x.test/og.jpg" }) });
  assert.equal(noAuth.status, 401);
  const asCust = await call("/settings/preview", { method: "POST", headers: { Authorization: `Bearer ${cust}` }, body: JSON.stringify({ imageUrl: "https://x.test/og.jpg" }) });
  assert.equal(asCust.status, 403);
  const bad = await call("/settings/preview", { method: "POST", headers: { Authorization: `Bearer ${dev}` }, body: JSON.stringify({ imageUrl: "javascript:alert(1)" }) });
  assert.equal(bad.status, 400);
  const ok = await call("/settings/preview", { method: "POST", headers: { Authorization: `Bearer ${dev}` }, body: JSON.stringify({ imageUrl: "https://x.test/og.jpg", title: "صفقات" }) });
  assert.equal(ok.status, 200);
  assert.equal(JSON.parse(store.get("private/settings/preview.json")).imageUrl, "https://x.test/og.jpg");
  const after = await (await call("/settings/preview")).json();
  assert.equal(after.imageUrl, "https://x.test/og.jpg");
});

test("seo /book/:id uses preview image as default OG when no cover", async () => {
  const html = await (await call("/book/b2")).text();
  assert.match(html, /property="og:image" content="https:\/\/x\.test\/og\.jpg"/);
  const feed = await (await call("/feeds/google.xml")).text();
  assert.match(feed, /<g:image_link>https:\/\/x\.test\/og\.jpg<\/g:image_link>/);
});

test("helpers: csv escaping + sanitize", () => {
  const it = __test.feedItemFromBook({ id: "x", title: 'أ "ب", ج', paperPrice: 5 }, "https://safaqatkitabiya.com");
  assert.match(__test.buildCatalogCsv([it], "meta"), /"أ ""ب"", ج"/);
  assert.equal(__test.sanitizePreviewSettings({ imageUrl: "ftp://x" }).imageUrl, "");
});
