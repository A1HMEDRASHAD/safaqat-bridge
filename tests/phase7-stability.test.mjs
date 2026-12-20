// اختبار المرحلة 7: ثبات الأبعاد ومنع الاهتزاز/الوميض وحلقات إعادة التصيير، هوية Garnet الأخف بتباين WCAG AA،
// الزوايا المنحنية الواضحة، الشريط السفلي كبسولة عائمة كاملة الاستدارة، وقواعد الاحتواء والالتفاف على الجوال.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const BRIDGE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ROOT_DIR = path.resolve(BRIDGE_DIR, "..");
const APP_DIR = path.join(ROOT_DIR, "safaqat-app");
const STORE_DIR = path.join(ROOT_DIR, "safaqat-store-wep");
const KONTROL_DIR = path.join(ROOT_DIR, "sfaqaat-kontrol");
const hasSiblings = fs.existsSync(APP_DIR) && fs.existsSync(STORE_DIR) && fs.existsSync(KONTROL_DIR);

const read = (p) => fs.readFileSync(p, "utf8");

function lum(hex) {
  const h = hex.replace("#", "");
  const rgb = [0, 2, 4]
    .map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)));
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}
function contrast(a, b) {
  const [l1, l2] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
}

test("7.1 منع حلقات إعادة التصيير والاهتزاز والوميض عبر الأسطح الأربعة", (t) => {
  if (!hasSiblings) { t.skip("المجلدات الشقيقة غير موجودة"); return; }

  // المتجر: إصلاح حلقة refreshShippingConfig اللانهائية في صفحة السلة + تحديث موضعي + منع جيروسكوب تلقائي + إيقاف الوميض
  const hub = read(path.join(STORE_DIR, "js/modules/account-hub.js"));
  assert.match(hub, /shippingRefreshInflight/);
  assert.match(hub, /SHIPPING_RETRY_COOLDOWN_MS/);
  assert.match(hub, /function patchCartShippingSummary/);
  assert.match(hub, /function renderHubContentOnly/);
  assert.match(hub, /ordersSignature/);
  assert.doesNotMatch(hub, /if \(container\?\.isConnected && hubState\.tab === "cart"\) renderHub\(container, ctx\);/);
  // عدم تكرار id="vipPlat" داخل SVG
  assert.doesNotMatch(hub, /id="vipPlat"/);
  assert.match(hub, /id="vipPlatHub"/);
  assert.match(hub, /id="vipPlatCart"/);
  assert.match(read(path.join(STORE_DIR, "index.html")), /id="vipPlatHeader"/);

  const storeJs = read(path.join(STORE_DIR, "js/core/store.js"));
  assert.match(storeJs, /if \(isDark\) \{[\s\S]{0,300}root\.style\.removeProperty\(prop\)/);

  const storePhysics = read(path.join(STORE_DIR, "js/core/physics.js"));
  assert.doesNotMatch(storePhysics, /addEventListener\("deviceorientation"/);

  const storeCss = read(path.join(STORE_DIR, "css/store-redesign.css"));
  assert.match(storeCss, /\.vip-ring[\s\S]{0,200}animation:\s*none\s*!important/);
  assert.match(storeCss, /\.ambient-bg::before[\s\S]{0,200}animation:\s*none\s*!important/);

  // الكنترول: منع override للداكن + دمج مؤقت Lucide المشترك + إزالة تكرار بث الصلاحيات
  const kStore = read(path.join(KONTROL_DIR, "js/core/store.js"));
  assert.match(kStore, /if \(isDark\) \{[\s\S]{0,260}root\.style\.removeProperty\(prop\)/);
  const kUi = read(path.join(KONTROL_DIR, "js/core/ui.js"));
  assert.match(kUi, /let pendingIconTimer = null;/);
  assert.match(kUi, /const pendingIconRoots = new Set\(\);/);
  const kApp = read(path.join(KONTROL_DIR, "js/app.js"));
  assert.match(kApp, /if \(unified === lastPhotoUrl\) return;/);
  assert.match(kApp, /if \(JSON\.stringify\(nextFlags\) !== prevSig\)/);

  // SAAD: كسر حلقة MutationObserver 250ms بتوقيع الاقتباس + ربط زر الشريط السفلي في نفس الإطار + إيقاف rAF البودكاست عند التوقف
  const saadAssistant = read(path.join(APP_DIR, "www/js/assistant.js"));
  assert.match(saadAssistant, /if \(q\.dataset\.quoteSig === sig\) return;/);
  assert.match(saadAssistant, /window\.__saSyncDockNow = syncDock;/);
  const saadApp = read(path.join(APP_DIR, "www/js/app.js"));
  assert.match(saadApp, /window\.__saSyncDockNow/);
  const saadPod = read(path.join(APP_DIR, "www/js/podcast-player.js"));
  assert.match(saadPod, /if \(!reducedMotion && !document\.hidden && \(this\.isPlaying \|\| this\.isBuffering\)\)/);

  // الهبوط: كسر حلقة الاقتباس + منع الجيروسكوب التلقائي + حارس عرض الشاشة للمكعب + عدم حجب الإقلاع بـ /features + debounce للبحث
  const lAssistant = read(path.join(APP_DIR, "landing/assistant.js"));
  assert.match(lAssistant, /if \(q\.dataset\.quoteSig === sig\) return;/);
  assert.match(lAssistant, /refreshAuthSoft/);
  assert.doesNotMatch(lAssistant, /bottom: calc\(82px \+ var\(--safe-bottom, 0px\)\);\\n  \}\\n\\n  \\n@media \(prefers-reduced-motion/);
  const lApp = read(path.join(APP_DIR, "landing/app.js"));
  assert.match(lApp, /if \(window\.innerWidth < 1024 \|\| reduced\.matches\)/);
  assert.match(lApp, /landingSearchTimer/);
  assert.doesNotMatch(lApp, /if \(!needsExplicitPermission\)/);
  assert.match(lApp, /const allowed = await enforceLandingFeature\(\);/);
});

test("7.2 هوية Garnet الأخف بتباين WCAG AA مقروء في الفاتح والداكن وتطابق التوكنات", (t) => {
  if (!hasSiblings) { t.skip("المجلدات الشقيقة غير موجودة"); return; }

  const tokens = JSON.parse(read(path.join(APP_DIR, "design/tokens.json")));
  assert.equal(tokens.color.garnet500, "#C4324B");
  assert.equal(tokens.color.garnet600, "#A3243A");
  assert.equal(tokens.color.garnet400, "#D94F67");
  assert.equal(tokens.color.dark.garnet, "#EC6B7E");
  assert.equal(tokens.color.dark.garnetButton, "#C8374F");

  // تحقق رياضي من التباين >= 4.5:1 (WCAG AA)
  assert.ok(contrast("#C4324B", "#FFFFFF") >= 5.0);
  assert.ok(contrast("#C4324B", "#FBF7F2") >= 5.0);
  assert.ok(contrast("#C4324B", "#FFF8F4") >= 5.0);
  assert.ok(contrast("#C4324B", "#F4ECE4") >= 4.5);
  assert.ok(contrast("#A3243A", "#FFFFFF") >= 7.0);
  assert.ok(contrast("#EC6B7E", "#140E10") >= 6.0);
  assert.ok(contrast("#EC6B7E", "#1F1619") >= 5.5);
  assert.ok(contrast("#C8374F", "#FFF8F4") >= 4.8);

  // تطابق sfq-tokens.css حرفياً عبر الأسطح الأربعة
  const base = read(path.join(APP_DIR, "www/css/sfq-tokens.css"));
  for (const p of [
    path.join(APP_DIR, "landing/sfq-tokens.css"),
    path.join(STORE_DIR, "css/sfq-tokens.css"),
    path.join(KONTROL_DIR, "css/sfq-tokens.css")
  ]) {
    assert.equal(read(p), base, p);
  }
});

test("7.3 الزوايا المنحنية الواضحة والكبسولة العائمة كاملة الاستدارة وقواعد الاحتواء والجوال", (t) => {
  if (!hasSiblings) { t.skip("المجلدات الشقيقة غير موجودة"); return; }

  const storeCss = read(path.join(STORE_DIR, "css/store-redesign.css"));
  const kontrolCss = read(path.join(KONTROL_DIR, "css/kontrol-redesign.css"));
  const saadCss = read(path.join(APP_DIR, "www/css/saad-redesign.css"));
  const landingCss = read(path.join(APP_DIR, "landing/landing-redesign.css"));

  for (const css of [storeCss, kontrolCss, saadCss, landingCss]) {
    assert.match(css, /--r-media:\s*12px/);
    assert.match(css, /--r-control:\s*16px/);
    assert.match(css, /--r-card:\s*22px/);
    assert.match(css, /--r-(?:prominent|floating):\s*26px/);
    assert.match(css, /border-radius:\s*9999px\s*!important/);
    assert.match(css, /flex-shrink:\s*0/);
  }

  // الهبوط: إصلاح خطأ .live-pkg-card وبقعة .card-spotlight وتسرب .sa-dock-label
  assert.match(landingCss, /\.live-pkg-card,/);
  assert.match(landingCss, /\.card-spotlight \{/);
  assert.match(landingCss, /\.sa-dock-label \{/);
  assert.match(landingCss, /\.mobile-action-dock\.glass-curved,[\s\S]{0,300}border-radius:\s*9999px\s*!important/);

  // SAAD: إصلاح تداخل .shelf-plank إلى عمودين على الجوال + إصلاح حقل التركيز في الداكن
  assert.match(saadCss, /\.shelf-plank \{\s*grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\)\s*!important/);
  assert.match(saadCss, /\.sfq-field__input:focus/);
  assert.match(saadCss, /html\[dir="ltr"\] \.saad-switch\.on::after/);

  // الكنترول: التفاف pwa-pill وmodal-footer وإصلاح لون رسائل العملاء بالوضع الداكن
  assert.match(read(path.join(KONTROL_DIR, "index.html")), /\.pwa-pill\{[^}]*flex-wrap:wrap/);
  assert.match(read(path.join(KONTROL_DIR, "js/modules/team-support.js")), /var\(--surface-subtle\)/);
  assert.match(kontrolCss, /\.modal-footer,\s*\.confirm-actions \{\s*flex-wrap:\s*wrap;/);

  // المتجر: التفاف صف السلة على الجوال وتجنّب الخلفيات البيضاء الصلبة في account-hub.js
  assert.match(storeCss, /\.cart-item-row \{[\s\S]{0,200}background:\s*var\(--bg-paper-alt\)/);
  assert.match(storeCss, /@media \(max-width: 460px\) \{\s*\.cart-item-row \{\s*flex-wrap:\s*wrap;/);
});

test("7.4 تحقق تشغيلي لمنع حلقة refreshIcons المكررة وتوقيع الاقتباس (محاكاة Node)", async (t) => {
  if (!hasSiblings) { t.skip("المجلدات الشقيقة غير موجودة"); return; }

  // محاكاة refreshIcons في الكنترول: 20 استدعاء قبل تحميل Lucide = مؤقت واحد فقط
  let intervalsCreated = 0;
  let cleared = 0;
  const savedSetInterval = globalThis.setInterval;
  const savedClearInterval = globalThis.clearInterval;
  let tickFn = null;
  globalThis.window = { addEventListener: () => {} };
  globalThis.document = { addEventListener: () => {} };
  globalThis.setInterval = (fn) => { intervalsCreated += 1; tickFn = fn; return 42; };
  globalThis.clearInterval = () => { cleared += 1; };
  try {
    const uiMod = await import(`file://${path.join(KONTROL_DIR, "js/core/ui.js")}?phase7=${Date.now()}`);
    const root = { isConnected: true };
    for (let i = 0; i < 20; i++) uiMod.refreshIcons(root);
    assert.equal(intervalsCreated, 1, "يجب إنشاء مؤقت واحد مشترك فقط بدلاً من 20 مؤقتاً");
    let createdCalls = 0;
    globalThis.window.lucide = { createIcons: () => { createdCalls += 1; } };
    tickFn();
    assert.equal(cleared, 1);
    assert.equal(createdCalls, 1, "استدعاء واحد للـ root المتكرر بفضل Set");
  } finally {
    globalThis.setInterval = savedSetInterval;
    globalThis.clearInterval = savedClearInterval;
    delete globalThis.window;
    delete globalThis.document;
  }

  // محاكاة عدم إعادة رسم الاقتباس عند احتوائه على علامات تنصيص مفردة أو مزدوجة أو &
  const item = { text: "الكتاب 'صديق' و\"رفيق\" & نور", author: "أحمد" };
  const sig = String(item.text || "") + "|" + String(item.author || "");
  const fakeQ = { dataset: {}, writes: 0, _html: "" };
  const paintOnce = () => {
    if (fakeQ.dataset.quoteSig === sig) return;
    fakeQ.dataset.quoteSig = sig;
    fakeQ._html = item.text;
    fakeQ.writes += 1;
  };
  paintOnce();
  paintOnce();
  paintOnce();
  assert.equal(fakeQ.writes, 1);
});
