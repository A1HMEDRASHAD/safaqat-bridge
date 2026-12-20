// اختبار تكامل نهائي عبر الأسطح الأربعة (المرحلة 6) — بلا أدوات بناء أو حزم خارجية.
// يعمل بالكامل عند وجود المجلدات الشقيقة الأربعة محلياً، ويتخطى فحوص الأشقاء بأمان إن نُقل المستودع وحده.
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

const hasSiblings =
  fs.existsSync(APP_DIR) && fs.existsSync(STORE_DIR) && fs.existsSync(KONTROL_DIR);

const read = (p) => fs.readFileSync(p, "utf8");

function walkFiles(dir, exts) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if ([".git", "node_modules", "dist", "dist-native", "android", "ios", ".gradle", "tests"].includes(entry.name)) {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full, exts));
    else if (exts.has(path.extname(entry.name).toLowerCase())) out.push(full);
  }
  return out;
}

test("تكامل الجسر والسياسات الثابتة (إصدار 3.15، WhatsApp 410، PayPal مطفأ، app.notify)", () => {
  const worker = read(path.join(BRIDGE_DIR, "_worker.js"));
  const rules = read(path.join(BRIDGE_DIR, "firestore.rules.draft"));

  assert.match(worker, /"contracts\.tab":\s*\{[^}]*def:\s*true/);
  assert.match(worker, /"app\.landing":\s*\{[^}]*def:\s*true/);
  assert.match(worker, /"store\.invoice_email":\s*\{[^}]*def:\s*true/);
  assert.match(worker, /"store\.guest_checkout":\s*\{[^}]*def:\s*false/);
  assert.match(worker, /"payments\.online":\s*\{[^}]*def:\s*false/);

  // WhatsApp API معطّل يدوياً 410
  assert.match(worker, /WHATSAPP_MANUAL_ONLY/);
  assert.match(worker, /410/);

  // app.notify حصري لإشعارات الكتاب الجديد بلا تجاوز books.publish
  assert.match(worker, /hasPermission\(roleInfo,\s*"app\.notify"\)/);
  assert.doesNotMatch(worker, /hasPermission\(roleInfo,\s*"app\.notify"\)\s*\|\|\s*hasPermission\(roleInfo,\s*"books\.publish"\)/);
  assert.match(rules, /perm != 'app\.notify'/);

  // صلاحيات الشحن الموحدة مع التوافق الخلفي
  assert.match(worker, /"settings\.shipping_view"/);
  assert.match(worker, /"settings\.shipping"/);
  assert.match(worker, /"shipping\.edit":\s*\["settings\.shipping"\]/);
  assert.match(rules, /hasShippingPerm/);
  assert.match(rules, /settings\.shipping_view/);
  assert.match(rules, /settings\.shipping/);

  // العملة الاحتياطية EGP / ج.م
  assert.match(worker, /baseCurrency \|\| "EGP"/);
  assert.match(worker, /baseSymbol = "ج\.م"/);
});

test("تكامل عنوان الجسر والأعلام والصلاحيات عبر الأسطح الأربعة", (t) => {
  if (!hasSiblings) { t.skip("المجلدات الشقيقة غير موجودة محلياً"); return; }

  const bridgeUrls = [
    path.join(APP_DIR, "www/js/firebase-config.js"),
    path.join(APP_DIR, "www/js/launch-gates.js"),
    path.join(APP_DIR, "www/js/assistant.js"),
    path.join(APP_DIR, "landing/assistant.js"),
    path.join(STORE_DIR, "js/core/bridge-client.js"),
    path.join(STORE_DIR, "shipping.html"),
    path.join(KONTROL_DIR, "js/core/bridge-client.js")
  ];
  for (const file of bridgeUrls) {
    const src = read(file);
    assert.ok(src.includes("https://api.safaqatkitabiya.com"), `ينقص رابط الجسر الموحّد في ${file}`);
    assert.ok(!src.includes("workers.dev"), `بقي workers.dev في ${file}`);
  }

  // أعلام الميزات المتسقة في الكنترول والمتجر
  const kontrolCatalog = read(path.join(KONTROL_DIR, "js/core/catalog.js"));
  const storeFeatures = read(path.join(STORE_DIR, "js/core/features.js"));
  for (const flag of ["contracts.tab", "app.landing", "store.invoice_email"]) {
    assert.match(kontrolCatalog, new RegExp(`key:\\s*"${flag.replace(".", "\\.")}"[\\s\\S]{0,120}defaultOn:\\s*true`));
    assert.match(storeFeatures, new RegExp(`key:\\s*"${flag.replace(".", "\\.")}"[\\s\\S]{0,120}defaultOn:\\s*true`));
  }
  assert.match(kontrolCatalog, /key:\s*"store\.guest_checkout"[\s\S]{0,120}defaultOn:\s*false/);
  assert.match(storeFeatures, /key:\s*"store\.guest_checkout"[\s\S]{0,120}defaultOn:\s*false/);
  assert.match(kontrolCatalog, /key:\s*"payments\.online"[\s\S]{0,120}defaultOn:\s*false/);
  assert.match(storeFeatures, /key:\s*"payments\.online"[\s\S]{0,120}defaultOn:\s*false/);

  // صلاحيات الشحن الموحدة مع التوافق الخلفي في الكنترول
  const kontrolPerms = read(path.join(KONTROL_DIR, "js/core/permissions.js"));
  assert.match(kontrolCatalog, /"settings\.shipping_view"/);
  assert.match(kontrolCatalog, /"settings\.shipping"/);
  assert.match(kontrolCatalog, /oldPerms\["shipping\.view"\]/);
  assert.match(kontrolPerms, /k === "shipping\.view"/);

  // إعدادات المطور مخفية عن المديرة والملف الميت الموثّق محفوظ
  const kontrolApp = read(path.join(KONTROL_DIR, "js/app.js"));
  const devStudio = read(path.join(KONTROL_DIR, "js/modules/dev-studio.js"));
  assert.match(kontrolApp, /id:\s*"dev-studio"[\s\S]{0,180}allowed:\s*\(\)\s*=>\s*isDeveloper\(\)/);
  assert.match(devStudio, /if\s*\(!isDeveloper\(\)\)/);
  assert.ok(fs.existsSync(path.join(KONTROL_DIR, "js/modules/events-socials.js")));
});

test("اسم التطبيق SAAD فقط عبر الأسطح الأربعة (دون المساس بالكلمات العربية الأصلية)", (t) => {
  if (!hasSiblings) { t.skip("المجلدات الشقيقة غير موجودة محلياً"); return; }

  const dirs = [BRIDGE_DIR, APP_DIR, STORE_DIR, KONTROL_DIR];
  const exts = new Set([".js", ".mjs", ".html", ".css", ".json", ".yml", ".yaml", ".md"]);
  const forbiddenPatterns = [
    /(?:تطبيق|منصة|اشتراك|اشتراكات|باقات|إشعارات|مستخدمي)\s+«?ص[\u064B-\u0652]*اد»?/,
    /SAAD\s*\(صاد\)/,
    /تطبيق\s+«?ص»?[\s.!،؟]/,
    /منصة\s+ص(?![\u0621-\u064A])/,
    /لصَاد|في\s+صَاد/,
    /appName:\s*"ص"/,
    /appName\s*\|\|\s*"ص"/
  ];

  const hits = [];
  for (const dir of dirs) {
    for (const file of walkFiles(dir, exts)) {
      const text = read(file);
      for (const rx of forbiddenPatterns) {
        const m = text.match(rx);
        if (m) hits.push(`${path.relative(ROOT_DIR, file)}: ${m[0]}`);
      }
    }
  }
  assert.deepEqual(hits, [], `وُجدت بقايا اسم قديم للتطبيق:\n${hits.join("\n")}`);
});

test("سلامة طبقة Garnet وفصل طبقات CSS والخطوط والروابط العميقة عبر الأسطح", (t) => {
  if (!hasSiblings) { t.skip("المجلدات الشقيقة غير موجودة محلياً"); return; }

  // لا التفاف @layer sfq.surfaces يعطل أولوية ملفات إعادة التصميم أمام CSS غير المؤطر بطبقة
  const storeRedesign = read(path.join(STORE_DIR, "css/store-redesign.css"));
  const kontrolRedesign = read(path.join(KONTROL_DIR, "css/kontrol-redesign.css"));
  assert.doesNotMatch(storeRedesign, /@layer\s+sfq\.surfaces\s*\{/);
  assert.doesNotMatch(kontrolRedesign, /@layer\s+sfq\.surfaces\s*\{/);

  // لا #C62828 فعّال في طبقات التصميم والمنافيست وإعدادات التطبيق والمتجر
  const garnetFiles = [
    path.join(APP_DIR, "capacitor.config.json"),
    path.join(APP_DIR, "landing/manifest.json"),
    path.join(APP_DIR, "landing/styles.css"),
    path.join(APP_DIR, "landing/assistant.js"),
    path.join(APP_DIR, "www/js/assistant.js"),
    path.join(APP_DIR, "www/css/saad-redesign.css"),
    path.join(APP_DIR, "www/css/saad-reader.css"),
    path.join(APP_DIR, "www/css/saad-workspace.css"),
    path.join(STORE_DIR, "css/variables.css"),
    path.join(STORE_DIR, "css/assistant-and-quote.css"),
    path.join(STORE_DIR, "css/components.css"),
    path.join(STORE_DIR, "css/store-redesign.css"),
    path.join(STORE_DIR, "js/core/author-avatar.js"),
    path.join(KONTROL_DIR, "css/kontrol-redesign.css")
  ];
  for (const file of garnetFiles) {
    assert.doesNotMatch(read(file), /#(c62828|9b1c1c|8e1414)\b/i, `بقي لون أحمر قديم فعّال في ${file}`);
  }

  // الخطوط الثلاثة في نقاط الدخول الأربع الرئيسية
  for (const htmlFile of [
    path.join(APP_DIR, "www/index.html"),
    path.join(APP_DIR, "landing/index.html"),
    path.join(STORE_DIR, "index.html"),
    path.join(KONTROL_DIR, "index.html")
  ]) {
    const html = read(htmlFile);
    assert.match(html, /IBM\+Plex\+Sans\+Arabic/, htmlFile);
    assert.match(html, /Tajawal/, htmlFile);
    assert.match(html, /Amiri/, htmlFile);
  }

  // الروابط العميقة موحّدة (saad://، الحزمة، الكتاب/المؤلف/الحزمة) بلا ثلاث شرطات
  const storeLinks = read(path.join(STORE_DIR, "js/core/links.js"));
  const landingApp = read(path.join(APP_DIR, "landing/app.js"));
  const nativeBridge = read(path.join(APP_DIR, "www/js/native-bridge.js"));
  const worker = read(path.join(BRIDGE_DIR, "_worker.js"));

  for (const src of [storeLinks, landingApp, worker]) {
    assert.ok(src.includes("com.safaqatkitabiya.saad"));
  }
  assert.doesNotMatch(landingApp, /\$\{links\.deepLinkScheme\}\/\$\{cleanPath\}/);
  assert.match(landingApp, /const customSchemeUrl = `\$\{cleanScheme\}\/\/\$\{cleanPath\}`/);
  assert.match(storeLinks, /book\/\$\{encodeURIComponent/);
  assert.match(storeLinks, /author\/\$\{encodeURIComponent/);
  assert.match(storeLinks, /bundle\/\$\{encodeURIComponent/);
  assert.match(nativeBridge, /"book", "author", "podcast", "episode"/);
  assert.match(nativeBridge, /first === "bundle"/);

  // لا كتب ورقية ولا شراء داخلي في تطبيق SAAD، والشراء كضيف ملغى في المتجر
  const appCore = read(path.join(APP_DIR, "www/js/core-sync.js"));
  const appAssistant = read(path.join(APP_DIR, "www/js/assistant.js"));
  const storeAccount = read(path.join(STORE_DIR, "js/modules/account-hub.js"));
  const storeSubs = read(path.join(STORE_DIR, "js/modules/subscriptions-view.js"));
  assert.match(appCore, /if \(isPaperOnlyBook\(b\)\) return false;/);
  assert.match(appAssistant, /case "open-url":\s*\{\s*if \(MODE === "app"\)/);
  assert.match(appAssistant, /if \(MODE === "app"\) return "";/);
  assert.match(storeAccount, /Store\.user\.emailVerified === false/);
  assert.match(storeSubs, /if \(!Store\.user \|\| Store\.user\.emailVerified === false\) return;/);
});
