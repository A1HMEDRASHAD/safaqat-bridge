import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

/* حارس شارة التوثيق الصارمة في الجسر: isVerified===true وبريد مرتبط معاً
 * في الكتالوج والاقتباسات، hasLinkedEmail دون كشف البريد، وكاش OR القديم
 * يُعاد اشتقاقه صارماً عند القراءة (علم واحد لا يكفي أبداً). */

const src = readFileSync("_worker.js", "utf8");

test("guard: no OR verification in bridge catalog or quotes", () => {
  assert.doesNotMatch(src, /isVerified === true \|\|/);
  assert.doesNotMatch(src, /\|\|\s*Boolean\(a\.linkedEmail\)/);
  assert.doesNotMatch(src, /authorVerified: author ===/);
});

test("guard: strict helper and catalog emit both flags without the email value", () => {
  assert.match(src, /author\.isVerified === true &&\s*\(String\(author\.linkedEmail \|\| ""\)\.trim\(\) !== "" \|\|/);
  assert.match(src, /author\.hasLinkedEmail === true\)/);
  assert.match(src, /verified: isStrictlyVerifiedAuthor\(a, authorPrivateById\.get\(a\.id\)\),/);
  assert.match(src, /authorHasLinkedEmail: am \? am\.hasLinkedEmail : false/);
  assert.match(src, /hasLinkedEmail: a\.hasLinkedEmail,/);
  // البريد نفسه لا يدخل قائمة المؤلفين العامة
  const authorList = src.slice(src.indexOf("const authorList"), src.indexOf("const out ="));
  assert.doesNotMatch(authorList, /\blinkedEmail:/);
});

test("guard: cached catalog and derived authors are re-derived strictly", () => {
  assert.match(src, /function strictifyCachedCatalog\(cached, storeOrigin\)/);
  assert.match(src, /authorVerified: b\.authorVerified === true && b\.authorHasLinkedEmail === true/);
  assert.match(src, /const strict = a\.isVerified === true && a\.hasLinkedEmail === true;/);
  assert.equal((src.match(/(?:=|return) strictifyCachedCatalog\(cached, storeOrigin\)/g) || []).length, 2);
  assert.match(src, /verifiedAuthorsCount: 0, source: "seed"/);
});

test("guard: quotes only from strictly verified authors, manual included", () => {
  assert.match(src, /const strictAuthors = authors\.filter\(\(a\) => isStrictlyVerifiedAuthor\(a\)\);/);
  assert.match(src, /verifiedIds\.has\(q\.authorId\) \|\| verifiedNames\.has\(cleanText\(q\.author\)\)/);
});
