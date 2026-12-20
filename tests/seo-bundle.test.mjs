// باكجات + صفحات SEO قسمية + رجوع لكاش الكتالوج عند فشل جلب الوثيقة
// تشغيل: node --test tests/*.mjs
import test from "node:test";
import assert from "node:assert/strict";
import worker, { __test } from "../_worker.js";

function toFs(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toFs) } };
  if (typeof v === "object") return { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toFs(x)])) } };
  return { stringValue: String(v) };
}
const fsDoc = (collection, id, fields) => ({
  name: `projects/p/databases/(default)/documents/${collection}/${id}`,
  fields: Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, toFs(v)]))
});

const db = {
  books: {
    b1: { title: "كتاب أول", authorId: "a1", authorName: "مؤلف أول", paperPrice: 100, oldPaperPrice: 150, paperStock: 5, published: true, coverUrl: "https://x.test/c1.jpg", categoryId: "cat1", category: "روايات", branchId: "br1", branchName: "فانتازيا", description: "وصف أول" },
    // بلا paperStock عمداً: لا يجوز ادعاء النفاد
    b2: { title: "كتاب ثانٍ", authorId: "a1", authorName: "مؤلف أول", paperPrice: 80, published: true, coverUrl: "https://x.test/c2.jpg", categoryId: "cat1", category: "روايات", branchId: "br2", branchName: "رعب", description: "وصف ثانٍ" },
    b3: { title: "مسودة سرية", paperPrice: 10, published: false, category: "روايات" }
  },
  authors: { a1: { name: "مؤلف أول", bio: "نبذة المؤلف", published: true } },
  bundles: {
    bnd1: { title: "باكج الروايات", description: "كتابان معاً", bookIds: ["b1", "b2"], price: 150, oldPrice: 230, status: "active", imageUrl: "https://x.test/bundle.jpg" },
    bnd2: { title: "باكج مسودة", bookIds: ["b1", "b2"], price: 10, status: "draft" },
    bnd3: { title: "باكج موقوف", bookIds: ["b1", "b2"], price: 10, active: false }
  },
  contracts: {
    c1: { title: "تعاقد منشور", summary: "ملخص", body: "نص", status: "published", announcedAt: "2026-12-10" },
    c2: { title: "تعاقد مسودة", status: "draft" }
  },
  events: {
    e1: { title: "معرض كتاب", status: "published", startDate: "2026-12-20" },
    e2: { title: "فعالية مسودة", status: "draft" }
  }
};

let quotaAll = false; // محاكاة حصة Firestore الكاملة
globalThis.fetch = async (input) => {
  const u = String(input?.url || input);
  if (quotaAll) {
    return new Response(JSON.stringify({ error: { code: 429, status: "RESOURCE_EXHAUSTED" } }),
      { status: 429, headers: { "Content-Type": "application/json" } });
  }
  const list = /\/documents\/(\w+)\?/.exec(u);
  if (list && db[list[1]]) {
    return Response.json({ documents: Object.entries(db[list[1]]).map(([id, f]) => fsDoc(list[1], id, f)) });
  }
  const doc = /\/documents\/(\w+)\/([^/?]+)$/.exec(u);
  if (doc) {
    const [, collection, id] = doc;
    // جلب وثيقة كتاب/مؤلف يفشل بالحصة رغم وجودهما في الكتالوج (الحالة الحية)
    if (collection === "books" || collection === "authors") {
      return new Response(JSON.stringify({ error: { code: 429 } }), { status: 429, headers: { "Content-Type": "application/json" } });
    }
    if (db[collection]?.[id]) return Response.json(fsDoc(collection, id, db[collection][id]));
  }
  return new Response("{}", { status: 404, headers: { "Content-Type": "application/json" } });
};

function makeEnv() {
  const store = new Map();
  return {
    store,
    env: {
      SAFAQAT_BUCKET: {
        async get(k) { return store.has(k) ? { text: async () => store.get(k) } : null; },
        async put(k, v) { store.set(k, String(v)); },
        async list() { return { objects: [] }; },
        async delete(k) { store.delete(k); }
      }
    }
  };
}
const { env } = makeEnv();
const call = (path, e = env) => worker.fetch(new Request("https://api.safaqatkitabiya.com" + path), e, {});
const jsonLdOf = (html) => JSON.parse(/application\/ld\+json">(.+?)<\/script>/.exec(html)[1]);

test("bundle مخزن نشط: OG/Twitter/canonical/Product+Offer بسعر الوثيقة ورابط متجر", async () => {
  const r = await call("/bundle/bnd1");
  const html = await r.text();
  assert.equal(r.status, 200);
  assert.match(html, /property="og:site_name" content="صفقات كتابية"/);
  assert.match(html, /property="og:locale" content="ar_EG"/);
  assert.match(html, /name="twitter:title"/);
  assert.match(html, /name="twitter:description"/);
  // الصورة المركبة أول og:image ثم صورة الباكج والأغلفة الحقيقية احتياطاً
  const ogImages = [...html.matchAll(/property="og:image" content="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(ogImages[0], "https://api.safaqatkitabiya.com/share/bundle-image/b1.b2.svg");
  assert.ok(ogImages.includes("https://x.test/bundle.jpg"));
  assert.ok(ogImages.includes("https://x.test/c1.jpg") && ogImages.includes("https://x.test/c2.jpg"));
  assert.match(html, /property="og:image:width" content="1200"/);
  assert.match(html, /property="product:price:amount" content="150\.00"/);
  assert.match(html, /property="product:price:currency" content="EGP"/);
  assert.match(html, /rel="canonical" href="https:\/\/api\.safaqatkitabiya\.com\/bundle\/bnd1"/);
  assert.match(html, /\?p=bundle&amp;id=bnd1/);
  assert.match(html, /كتاب أول/); assert.match(html, /كتاب ثانٍ/);
  const ld = jsonLdOf(html);
  assert.equal(ld["@type"], "Product");
  assert.equal(ld.offers["@type"], "Offer");
  assert.equal(ld.offers.price, 150);
  assert.equal(ld.offers.priceCurrency, "EGP");
  assert.equal(ld.offers.availability, "https://schema.org/InStock");
  assert.equal(ld.hasPart.length, 2);
  // غير النشط/المسودة محجوب
  assert.equal((await call("/bundle/bnd2")).status, 404);
  assert.equal((await call("/bundle/bnd3")).status, 404);
  assert.equal((await call("/bundle/nope")).status, 404);
});

test("bundle تلقائي: نقطة/فاصلة، مجموع أسعار حقيقي، حدود 2-6 والمنشور فقط", async () => {
  for (const p of ["/bundle/auto/b1.b2", "/bundle/auto/b1,b2"]) {
    const r = await call(p);
    const html = await r.text();
    assert.equal(r.status, 200, p);
    const ld = jsonLdOf(html);
    assert.equal(ld.offers.price, 180, p); // 100 + 80 من الكتالوج
    assert.match(html, /rel="canonical" href="https:\/\/api\.safaqatkitabiya\.com\/bundle\/auto\/b1\.b2"/);
    assert.match(html, /\?p=bundle&amp;ids=b1,b2/);
    assert.match(html, /property="product:price:amount" content="180\.00"/);
  }
  assert.equal((await call("/bundle/auto/b1")).status, 400);
  assert.equal((await call("/bundle/auto/b1.b2.b1.b2.b1.b2.b1")).status, 200); // تكرار يُزال فيبقى كتابان
  assert.equal((await call("/bundle/auto/a.b.c.d.e.f.g")).status, 400);
  assert.equal((await call("/bundle/auto/b1.nope")).status, 404);
  assert.equal((await call("/bundle/auto/b1.b3")).status, 404); // مسودة ليست في الكتالوج المنشور
});

test("صورة باكج مركبة SVG 1200x630 بهوية الدار والأغلفة والسعر", async () => {
  const r = await call("/share/bundle-image/b1.b2.svg");
  const svg = await r.text();
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type"), /image\/svg\+xml/);
  assert.match(svg, /width="1200" height="630"/);
  assert.match(svg, /#fbf7ef/); assert.match(svg, /#a31621/);
  assert.match(svg, /<image href="https:\/\/x\.test\/c1\.jpg"/);
  assert.match(svg, /<image href="https:\/\/x\.test\/c2\.jpg"/);
  assert.match(svg, /180 جنيه/);
  assert.equal((await call("/share/bundle-image/b1.svg")).status, 400);
  assert.equal((await call("/share/bundle-image/b1.nope.svg")).status, 404);
});

test("صفحات SEO قسمية وفئات/فروع من الكتالوج الحقيقي", async () => {
  const home = await (await call("/seo/home")).text();
  assert.match(home, /rel="canonical" href="https:\/\/safaqatkitabiya\.com\/"/);
  assert.equal(jsonLdOf(home)["@graph"][0]["@type"], "WebSite");
  assert.match(home, /كتاب أول/);

  const offers = await (await call("/seo/offers")).text();
  assert.match(offers, /rel="canonical" href="https:\/\/safaqatkitabiya\.com\/\?p=offers"/);
  assert.match(offers, /كتاب أول/); // مخفض 150→100
  assert.match(offers, /\/bundle\/bnd1/); // باكج نشط
  assert.doesNotMatch(offers, /باكج مسودة/);
  assert.equal(jsonLdOf(offers)["@type"], "CollectionPage");

  const catalog = await (await call("/seo/catalog")).text();
  assert.match(catalog, /كتاب أول/); assert.match(catalog, /كتاب ثانٍ/);
  assert.doesNotMatch(catalog, /مسودة سرية/);
  assert.equal(jsonLdOf(catalog).mainEntity.numberOfItems, 2);

  const events = await (await call("/seo/events")).text();
  assert.match(events, /معرض كتاب/); assert.match(events, /تعاقد منشور/);
  assert.doesNotMatch(events, /مسودة/);

  const app = await (await call("/seo/app")).text();
  assert.equal(jsonLdOf(app)["@type"], "SoftwareApplication");
  assert.match(app, /app\.safaqatkitabiya\.com/);

  for (const p of ["/category/cat1", "/category/روايات", "/seo/category/cat1"]) {
    const r = await call(p);
    const html = await r.text();
    assert.equal(r.status, 200, p);
    assert.match(html, /روايات/);
    assert.match(html, /rel="canonical" href="https:\/\/api\.safaqatkitabiya\.com\/category\/cat1"/);
    assert.equal(jsonLdOf(html).mainEntity.numberOfItems, 2);
  }
  const branch = await (await call("/branch/br1")).text();
  assert.match(branch, /فانتازيا/);
  assert.match(branch, /كتاب أول/); assert.doesNotMatch(branch, /كتاب ثانٍ/);
  assert.equal((await call("/category/nope")).status, 404);
  assert.equal((await call("/branch/nope")).status, 404);
});

test("sitemap: عروض/مكتبة/فعاليات/تطبيق/فئات/فروع/باكجات نشطة", async () => {
  const r = await call("/sitemap.xml");
  const xml = await r.text();
  assert.equal(r.status, 200);
  assert.match(xml, /p=offers/);
  assert.match(xml, /api\.safaqatkitabiya\.com\/seo\/catalog/);
  assert.match(xml, /api\.safaqatkitabiya\.com\/seo\/events/);
  assert.match(xml, /api\.safaqatkitabiya\.com\/seo\/app/);
  assert.match(xml, /api\.safaqatkitabiya\.com\/category\/cat1/);
  assert.match(xml, /api\.safaqatkitabiya\.com\/branch\/br1/);
  assert.match(xml, /api\.safaqatkitabiya\.com\/branch\/br2/);
  assert.match(xml, /api\.safaqatkitabiya\.com\/bundle\/bnd1/);
  assert.doesNotMatch(xml, /bundle\/bnd2/);
  assert.doesNotMatch(xml, /bundle\/bnd3/);
  assert.equal(r.headers.get("x-sitemap-bundles"), "1");
});

test("كتاب/مؤلف: رجوع لكاش الكتالوج عند فشل جلب الوثيقة، وتوفر صادق", async () => {
  const b1 = await call("/book/b1");
  const h1 = await b1.text();
  assert.equal(b1.status, 200); // الوثيقة 429 لكن الكتالوج يعرفه
  assert.match(h1, /كتاب أول/);
  assert.match(h1, /property="product:price:amount" content="100\.00"/);
  assert.equal(jsonLdOf(h1).offers.availability, "https://schema.org/InStock");

  const h2 = await (await call("/book/b2")).text();
  assert.equal(jsonLdOf(h2).offers.availability, "https://schema.org/InStock"); // غياب paperStock ≠ نفاد
  assert.doesNotMatch(h2, /OutOfStock/);

  const author = await call("/author/a1");
  const ha = await author.text();
  assert.equal(author.status, 200);
  assert.match(ha, /مؤلف أول/);
  assert.match(ha, /كتاب أول/);

  assert.equal((await call("/book/nope")).status, 404);
  assert.equal((await call("/author/nope")).status, 404);
});

test("حصة Firestore كاملة: البذرة تخدم الكتاب الحي وsitemap والباكج دون كسر", async () => {
  quotaAll = true;
  try {
    const { env: freshEnv } = makeEnv();
    const book = await call("/book/0Wu3xuKSafJVeD81yCuQ", freshEnv);
    const hb = await book.text();
    assert.equal(book.status, 200);
    assert.match(hb, /تشيكارا/);
    assert.doesNotMatch(hb, /OutOfStock/);

    const sm = await call("/sitemap.xml", freshEnv);
    const xml = await sm.text();
    assert.equal(sm.status, 200);
    assert.match(xml, /seo\/catalog/);
    assert.match(xml, /\/category\//);
    assert.doesNotMatch(xml, /\/bundle\//); // لا باكجات معروفة عند الحصة، بلا كسر

    const auto = await call("/bundle/auto/0Wu3xuKSafJVeD81yCuQ.ELACMnOmNb5cASUCGhdn", freshEnv);
    assert.equal(auto.status, 200);
    assert.equal(jsonLdOf(await auto.text()).offers.price, 400); // 100 + 300 من البذرة
  } finally {
    quotaAll = false;
  }
});

test("helpers: تحليل معرّفات وتسعير وتوفر", () => {
  assert.deepEqual(__test.parseBundleIds("b1,b2.b1"), ["b1", "b2"]);
  assert.deepEqual(__test.bundleBookIds({ books: [{ bookId: "x" }, "y", { id: "x" }] }), ["x", "y"]);
  assert.equal(__test.isActiveBundle({ status: "active" }), true);
  assert.equal(__test.isActiveBundle({}), true);
  assert.equal(__test.isActiveBundle({ active: false }), false);
  const books = [
    { paperPrice: 100, oldPaperPrice: 150, paperStock: null },
    { paperPrice: 80, oldPaperPrice: 0, paperStock: 0 }
  ];
  assert.deepEqual(__test.bundlePricing(null, books), { price: 180, oldPrice: 230, sum: 180 });
  assert.equal(__test.bundlePricing({ discountPercent: 10 }, books).price, 162);
  assert.equal(__test.bundlePricing({}, books, false).price, null); // ناقص بلا سعر وثيقة: لا سعر مخترع
  assert.equal(__test.bundleAvailability(books), "https://schema.org/OutOfStock"); // صفر صريح
  assert.equal(__test.bundleAvailability([{ paperStock: null }, {}]), "https://schema.org/InStock");
  assert.equal(__test.slugifySeo("قصص قصيرة"), "قصص-قصيرة");
});

test("روابط عميقة: assetlinks على api وزر افتح في SAAD للكتاب والمؤلف والباكج", async () => {
  const r = await call("/.well-known/assetlinks.json");
  assert.equal(r.status, 200);
  const links = await r.json();
  assert.equal(links[0].target.package_name, "com.safaqatkitabiya.saad");
  assert.equal(links[0].target.sha256_cert_fingerprints.length, 2);

  const book = await (await call("/book/b1")).text();
  assert.match(book, /intent:\/\/book\/b1#Intent;scheme=saad;package=com\.safaqatkitabiya\.saad;/);
  assert.match(book, /افتح الكتاب في تطبيق SAAD/);

  const author = await (await call("/author/a1")).text();
  assert.match(author, /intent:\/\/author\/a1#Intent;scheme=saad;/);
  assert.match(author, /افتح صفحة المؤلف في تطبيق SAAD/);

  const bundle = await (await call("/bundle/auto/b1.b2")).text();
  assert.match(bundle, /intent:\/\/bundle\/b1,b2#Intent;scheme=saad;/);
  assert.match(bundle, /افتح الباكج في تطبيق SAAD/);
});
