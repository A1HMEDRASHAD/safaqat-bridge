import test from "node:test";
import assert from "node:assert";
import fs from "node:fs";

const s = fs.readFileSync(new URL("../_worker.js", import.meta.url), "utf8");

// استخرج دوال اللغة نفسها من الجسر وشغّلها، لا نسخة منها في الاختبار
const start = s.indexOf("const ASSISTANT_ERRORS");
const end = s.indexOf("/* وصول المساعد حسب الجمهور والسطح");
assert.ok(start > 0 && end > start, "assistant i18n block present");
const { ASSISTANT_ERRORS, assistantLanguage, assistantError, assistantLanguageDirective } =
  new Function(s.slice(start, end) +
    "; return { ASSISTANT_ERRORS, assistantLanguage, assistantError, assistantLanguageDirective };")();

test("explicit body.language ar/en/tr wins over message language", () => {
  assert.equal(assistantLanguage("ar", "hello"), "ar");
  assert.equal(assistantLanguage("en", "مرحباً"), "en");
  assert.equal(assistantLanguage("tr", "مرحباً"), "tr");
  assert.equal(assistantLanguage("ar-EG", "hello"), "ar");
  assert.equal(assistantLanguage("TR", "hello"), "tr");
  assert.equal(assistantLanguage("en-US", "merhaba"), "en");
});

test("absent/invalid language detects from message: Arabic script, Turkish chars/words, else en", () => {
  assert.equal(assistantLanguage(undefined, "ما سعر هذا الكتاب؟"), "ar");
  assert.equal(assistantLanguage("", "Teşekkürler, iyi günler"), "tr");
  assert.equal(assistantLanguage(null, "İyi akşamlar"), "tr");
  assert.equal(assistantLanguage(undefined, "merhaba, kitap istiyorum"), "tr");
  assert.equal(assistantLanguage(undefined, "tesekkur ederim"), "tr");
  assert.equal(assistantLanguage(undefined, "what is the price of this book?"), "en");
  assert.equal(assistantLanguage("fr", "hello"), "en");
  assert.equal(assistantLanguage(undefined, ""), "en");
});

test("system prompt directive: reply entirely in that language, names/book titles as-is", () => {
  assert.match(assistantLanguageDirective("ar"), /بالكامل بالعربية فقط/);
  assert.match(assistantLanguageDirective("ar"), /أسماء الأشخاص وعناوين الكتب كما هي/);
  assert.match(assistantLanguageDirective("en"), /entirely in English only/);
  assert.match(assistantLanguageDirective("en"), /names and book titles exactly as-is/);
  assert.match(assistantLanguageDirective("tr"), /tamamen yalnızca Türkçe/);
  assert.match(assistantLanguageDirective("tr"), /kişi adlarını ve kitap başlıklarını.*olduğu gibi/);
  // التوجيه يُلحق بموجه النظام في /ai/chat، ولا تعليمة عربية-فقط تناقضه
  assert.ok(s.includes("assistantLanguage(body.language, message)"));
  assert.ok(s.includes('assistantLanguageDirective(lang)'));
  assert.ok(!s.includes("أجب بالعربية"), "no Arabic-only prompt instruction");
});

test("assistant endpoint errors localized ar/en/tr for every code", () => {
  const keys = ["empty", "kontrolOnly", "kontrolDisabled", "assistantDisabled",
    "notConfigured", "rateLimited", "upstream"];
  for (const key of keys) {
    const msgs = ["ar", "en", "tr"].map((l) => assistantError(l, key));
    assert.ok(msgs.every((m) => typeof m === "string" && m.length > 3), key);
    assert.equal(new Set(msgs).size, 3, `${key} differs per language`);
    assert.ok(s.includes(`aErr("${key}")`), `${key} wired in /ai/chat`);
  }
  assert.deepEqual(Object.keys(ASSISTANT_ERRORS).sort(), ["ar", "en", "tr"]);
  // حد المعدل في النقطتين بلغة الطلب، لا الافتراضي العربي
  assert.ok(s.includes('rateLimitResponse(corsHeaders, retryAfter, aErr("rateLimited"))'));
  assert.ok(s.includes('searchParams.get("language")'));
  assert.ok(s.includes('assistantError(aLang, "rateLimited")'));
});
