// اختبارات المرحلة 8 — الكبسولات الأفقية، تباين WCAG AA، البودكاست والقرص العائم CD، وتبديل الثيم
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BRIDGE_DIR = path.resolve(__dirname, "..");
const ROOT_DIR = path.resolve(BRIDGE_DIR, "..");
const STORE_DIR = path.join(ROOT_DIR, "safaqat-store-wep");
const KONTROL_DIR = path.join(ROOT_DIR, "sfaqaat-kontrol");
const APP_DIR = path.join(ROOT_DIR, "safaqat-app");
const hasSiblings = fs.existsSync(STORE_DIR) && fs.existsSync(KONTROL_DIR) && fs.existsSync(APP_DIR);

const read = (p) => fs.readFileSync(p, "utf8");

function relLum(hex) {
  const h = hex.replace("#", "");
  const c = (i) => {
    const v = parseInt(h.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * c(0) + 0.7152 * c(2) + 0.0722 * c(4);
}
function contrastRatio(a, b) {
  const l1 = relLum(a);
  const l2 = relLum(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

test("8.1 صفوف الكبسولات والتبويبات قابلة للسحب أفقياً دون انكماش أو تداخل (4 أسطح)", (t) => {
  if (!hasSiblings) { t.skip("المجلدات الشقيقة غير موجودة"); return; }

  const storeCss = read(path.join(STORE_DIR, "css/store-redesign.css"));
  assert.match(storeCss, /\.pills-strip,[\s\S]*?\.contract-chips,[\s\S]*?\.sa-quick-chips[\s\S]*?overflow-x:\s*auto\s*!important/);
  assert.match(storeCss, /\.pills-strip::-webkit-scrollbar/);
  assert.match(storeCss, /\.pill-btn\s*\{[\s\S]*?flex:\s*0 0 auto\s*!important[\s\S]*?width:\s*max-content\s*!important[\s\S]*?min-block-size:\s*44px\s*!important[\s\S]*?white-space:\s*nowrap\s*!important/);
  assert.match(storeCss, /\.contract-chip\s*\{[\s\S]*?flex:\s*0 0 auto\s*!important[\s\S]*?min-block-size:\s*44px\s*!important/);

  const kontrolCss = read(path.join(KONTROL_DIR, "css/kontrol-redesign.css"));
  assert.match(kontrolCss, /\.filter-pills-row,[\s\S]*?\.subtabs-strip,[\s\S]*?\.wizard-steps,[\s\S]*?overflow-x:\s*auto\s*!important/);
  assert.match(kontrolCss, /\.filter-pill\s*\{[\s\S]*?flex:\s*0 0 auto\s*!important[\s\S]*?width:\s*max-content\s*!important[\s\S]*?white-space:\s*nowrap\s*!important[\s\S]*?min-block-size:\s*44px\s*!important/);
  assert.match(kontrolCss, /\.subtab-pill,[\s\S]*?\.wizard-step-btn\s*\{[\s\S]*?flex:\s*0 0 auto\s*!important[\s\S]*?min-block-size:\s*44px\s*!important/);

  const saadCss = read(path.join(APP_DIR, "www/css/saad-redesign.css"));
  assert.match(saadCss, /\.chips-scroll,[\s\S]*?\.sa-quick-chips,[\s\S]*?\.pod-studio-speed-strip[\s\S]*?overflow-x:\s*auto\s*!important/);
  assert.match(saadCss, /\.filter-chip,[\s\S]*?\.sfq-chip,[\s\S]*?\.sa-quick-chip[\s\S]*?flex:\s*0 0 auto\s*!important[\s\S]*?width:\s*max-content\s*!important[\s\S]*?white-space:\s*nowrap\s*!important[\s\S]*?min-block-size:\s*44px\s*!important/);
  assert.match(saadCss, /\.chips-scroll\.is-centered-safe\s*\{\s*justify-content:\s*safe center;/);
  // التأكد من عدم بقاء justify-content:center غير الآمن على chips-scroll
  for (const rel of ["www/js/app.js", "www/js/podcast-engine.js", "www/js/reader-engine.js"]) {
    assert.doesNotMatch(read(path.join(APP_DIR, rel)), /chips-scroll"[^>]*justify-content:\s*center/);
  }

  const landingCss = read(path.join(APP_DIR, "landing/landing-redesign.css"));
  assert.match(landingCss, /\.category-pills-strip,[\s\S]*?\.sa-quick-chips[\s\S]*?overflow-x:\s*auto\s*!important/);
  assert.match(landingCss, /\.cat-pill,[\s\S]*?\.toggle-chip\s*\{[\s\S]*?flex:\s*0 0 auto\s*!important[\s\S]*?width:\s*max-content\s*!important[\s\S]*?white-space:\s*nowrap\s*!important[\s\S]*?min-block-size:\s*44px\s*!important/);
});

test("8.2 مصفوفة تباين WCAG AA (4.5:1) وإصلاح .btn-dark/.is-done/hover وتسربات الأبيض في الداكن", (t) => {
  if (!hasSiblings) { t.skip("المجلدات الشقيقة غير موجودة"); return; }

  const pairs = [
    ["فاتح — hover زر أساسي", "#FFF8F4", "#B82A43"],
    ["فاتح — hover داكن زر أساسي", "#FFF8F4", "#961F34"],
    ["فاتح/داكن — نجاح/إتمام", "#FFF8F4", "#146C35"],
    ["فاتح — نجاح على خلفية ناعمة", "#146C35", "#E7F5EC"],
    ["فاتح — تحذير على خلفية ناعمة", "#9A4406", "#FEF3C7"],
    ["فاتح — خطر على أبيض", "#B3261E", "#FFFFFF"],
    ["داكن — نص خافت #B09AA0 فوق مرتفع #2B1E24", "#B09AA0", "#2B1E24"],
    ["داكن — نص خافت #B09AA0 فوق بطاقة #1F1619", "#B09AA0", "#1F1619"],
    ["داكن — لمسة Garnet فوق بطاقة", "#EC6B7E", "#1F1619"],
    ["داكن — نص زر أساسي فوق #C8374F", "#FFF8F4", "#C8374F"],
    ["داكن — نص .btn-dark المعكوس", "#140E10", "#F5ECE6"],
    ["داكن — خطر hover #B3261E", "#FFF8F4", "#B3261E"],
    ["قارئ ورقي — نص/خلفية", "#211417", "#FBF7F2"],
    ["قارئ ورقي — لمسة/خلفية", "#C4324B", "#FBF7F2"],
    ["قارئ أبيض — نص/خلفية", "#1C1917", "#FFFFFF"],
    ["قارئ سيبيا — نص/خلفية", "#3A2A1A", "#F3E9D2"],
    ["قارئ سيبيا — خافت/خلفية", "#785E45", "#F3E9D2"],
    ["قارئ داكن — نص/خلفية", "#F5ECE6", "#140E10"],
    ["قارئ داكن — خافت/خلفية", "#A99398", "#140E10"],
    ["قارئ داكن — لمسة/خلفية", "#EC6B7E", "#140E10"]
  ];
  for (const [label, fg, bg] of pairs) {
    const ratio = contrastRatio(fg, bg);
    assert.ok(ratio >= 4.5, `${label} = ${ratio.toFixed(2)}:1 (< 4.5:1)`);
  }

  const storeCss = read(path.join(STORE_DIR, "css/store-redesign.css"));
  assert.match(storeCss, /\.btn\.is-done[\s\S]*?background:\s*#146C35\s*!important/);
  assert.match(storeCss, /\.btn-primary:hover[\s\S]*?#B82A43/);
  assert.match(storeCss, /\.btn-dark\s*\{[\s\S]*?color:\s*var\(--bg-paper\)\s*!important/);
  assert.match(storeCss, /:root\[data-sfq-theme="dark"\]\s*\.badge-solid/);

  const kontrolCss = read(path.join(KONTROL_DIR, "css/kontrol-redesign.css"));
  assert.match(kontrolCss, /\.btn-danger:hover:not\(:disabled\)\s*\{\s*background:\s*#B3261E;/);
  assert.match(kontrolCss, /\.btn-success:hover:not\(:disabled\)\s*\{\s*background:\s*#146C35;/);

  const saadCss = read(path.join(APP_DIR, "www/css/saad-redesign.css"));
  assert.match(saadCss, /--sfq-text-muted:\s*#B09AA0;/);
  assert.match(saadCss, /\.pod-recent-card\.is-playing-now[\s\S]*?\.library-import-banner/);
  assert.match(saadCss, /\.podcast-show-backdrop[\s\S]*?linear-gradient\(155deg,\s*rgba\(200,\s*55,\s*79/);
});

test("8.3 البودكاست: صفحة تشغيل كاملة + ميزات حقيقية + قرص CD عائم + حماية SSRF بالجسر", (t) => {
  if (!hasSiblings) { t.skip("المجلدات الشقيقة غير موجودة"); return; }

  const playerJs = read(path.join(APP_DIR, "www/js/podcast-player.js"));
  const engineJs = read(path.join(APP_DIR, "www/js/podcast-engine.js"));
  const podCss = read(path.join(APP_DIR, "www/css/saad-podcast.css"));
  const workerJs = read(path.join(BRIDGE_DIR, "_worker.js"));

  // صفحة كاملة بدلاً من منبثق
  assert.match(playerJs, /openFullPlayerPage\(this\.currentEpisode\)/);
  assert.match(engineJs, /id="ep-studio-seek"/);
  assert.match(engineJs, /id="btn-ep-prev"/);
  assert.match(engineJs, /id="btn-ep-next"/);
  assert.match(engineJs, /id="btn-ep-skip-back"/);
  assert.match(engineJs, /id="btn-ep-skip-fwd"/);
  assert.match(engineJs, /data-ep-speed=/);
  assert.match(engineJs, /id="btn-ep-sub-toggle"/);
  assert.match(engineJs, /id="btn-ep-offline-main"/);
  assert.match(engineJs, /id="btn-ep-save-file"/);
  assert.match(engineJs, /id="ep-studio-error"/);
  assert.match(engineJs, /id="btn-ep-retry-play"/);

  // إصلاحات حقيقية للصوت والسرعة والاستئناف والسابق/التالي
  assert.match(playerJs, /resetAudioElementForNonCorsFallback/);
  assert.match(playerJs, /if \(this\.corsEnabledForCurrent && \(Store\.prefs\.podcastVoiceBoost \|\| Store\.prefs\.podcastTrimSilence\)\)/);
  assert.match(playerJs, /savePodcastShowSettings\(this\.currentEpisode\.podcastId,\s*\{\s*speed:\s*clamped\s*\}\)/);
  assert.match(playerJs, /window\.addEventListener\("pagehide",\s*flushProgress\)/);
  assert.match(playerJs, /async playPrevious\(\)/);
  assert.match(playerJs, /async playNext\(\)/);
  assert.match(playerJs, /setPendingSeek\(/);

  // القرص العائم الدوّار CD (طلب أحمد)
  assert.match(playerJs, /id="pod-floating-capsule"/);
  assert.match(playerJs, /id="pod-float-disc"/);
  assert.match(playerJs, /id="pod-float-toggle"/);
  assert.match(playerJs, /id="pod-float-stop"/);
  assert.match(playerJs, /syncRouteVisibility\(page,\s*id\)/);
  assert.match(podCss, /@keyframes podCdSpin/);
  assert.match(podCss, /animation-play-state:\s*paused/);
  assert.match(podCss, /animation-play-state:\s*running/);
  assert.match(podCss, /@media \(prefers-reduced-motion:\s*reduce\)[\s\S]*?\.pod-cd-rotator/);

  // حماية SSRF/البروكسي في الجسر محفوظة
  assert.match(workerJs, /function isSafeExternalFeedUrl\(/);
  assert.match(workerJs, /function fetchWithSafeRedirects\(/);
  assert.match(workerJs, /pathname === "\/podcast\/audio"/);
});

test("8.4 زر تبديل الوضع الليلي/الفاتح وحفظه وتطبيق الثيم قبل الرسم الأول في كل الأسطح", (t) => {
  if (!hasSiblings) { t.skip("المجلدات الشقيقة غير موجودة"); return; }

  const storeHtml = read(path.join(STORE_DIR, "index.html"));
  assert.match(storeHtml, /id="btn-store-theme"/);
  assert.match(storeHtml, /safaqat_store_theme_v1/);

  for (const legal of ["privacy.html", "returns.html", "shipping.html", "terms.html", "delete-account.html"]) {
    const html = read(path.join(STORE_DIR, legal));
    assert.match(html, /t==='dark'\|\|t==='light'/, `${legal} يجب أن يحترم اختيار light الصريح`);
    assert.match(html, /id="btn-legal-theme"/, `${legal} يجب أن يحتوي زر تبديل الثيم`);
  }

  const kontrolHtml = read(path.join(KONTROL_DIR, "index.html"));
  assert.match(kontrolHtml, /id="btn-kontrol-theme"/);
  assert.match(kontrolHtml, /id="btn-kontrol-auth-theme"/);
  assert.match(kontrolHtml, /safaqat_kontrol_theme_v1/);

  const saadHtml = read(path.join(APP_DIR, "www/index.html"));
  assert.match(saadHtml, /id="btn-saad-theme"/);
  assert.match(saadHtml, /saad_theme_v1/);
  const saadApp = read(path.join(APP_DIR, "www/js/app.js"));
  assert.match(saadApp, /function toggleSaadTheme\(\)/);
  assert.match(saadApp, /saad:theme-changed/);

  const landingHtml = read(path.join(APP_DIR, "landing/index.html"));
  assert.match(landingHtml, /id="btn-landing-theme"/);
  assert.match(landingHtml, /saad_landing_theme_v1/);
  const landingApp = read(path.join(APP_DIR, "landing/app.js"));
  assert.match(landingApp, /aria-label", isLightTheme \?/);
});
