/**
 * ============================================================================
 * Safaqat Bridge v3.3 — الجسر السحابي الموحّد لدار صفقات كتابية ومنصة «ص»
 * Cloudflare Workers + R2 Storage + Firebase Auth RS256 + Podcast Gateway
 * مسار بث وتحميل صوتي فائق السرعة (/podcast/audio) بدعم Range وCORS وتتبع التحويلات
 * ============================================================================
 */

const DEFAULT_FIREBASE_PROJECT_ID = "safaqat-kitabiya";
const PRIMARY_DEV_EMAIL = "rawialshamal@gmail.com";
const PRIMARY_ADMIN_EMAIL = "safaqatkitabiya@gmail.com";
const GOOGLE_JWKS_URL =
  "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";

const PUBLIC_SUBFOLDERS = [
  "covers",
  "avatars",
  "accessories",
  "bundles",
  "events",
  "contracts",
  "brand",
  "apk",
  "receipts",
  "misc"
];

const ALLOWED_PUBLIC_FOLDERS = new Set(PUBLIC_SUBFOLDERS.map((f) => `public/${f}`));

// مجلدات يُسمح للمستخدمين المسجّلين (قرّاء ومؤلفين) برفع الصور إليها
const USER_UPLOAD_FOLDERS = new Set(["public/receipts", "public/avatars"]);

// أصول المشروع المسموح لها بقراءة ردود الجسر عبر CORS (لا انعكاس لأي Origin)
const ALLOWED_ORIGINS = new Set([
  "https://safaqatkitabiya.com",
  "https://www.safaqatkitabiya.com",
  "https://kontrol.safaqatkitabiya.com",
  "https://app.safaqatkitabiya.com",
  // تطبيق «صاد» (Capacitor/WebView)
  "https://localhost",
  "http://localhost",
  "capacitor://localhost"
]);

function isAllowedOrigin(origin) {
  if (!origin) return false;
  if (ALLOWED_ORIGINS.has(origin)) return true;
  // لوحة التحكم على GitHub Pages (يُضيَّق لاحقاً لأصل الكنترول الفعلي عند تأكيده)
  return /^https:\/\/[a-z0-9-]+\.github\.io$/i.test(origin);
}

// أنواع صور صارمة لرفع المستخدمين (بدون SVG) مع فحص توقيع الملف
const STRICT_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif", "image/avif"]);
// الإدارة قد ترفع SVG للهوية؛ يُخدم لاحقاً مع CSP sandbox وnosniff
const ADMIN_IMAGE_TYPES = new Set([...STRICT_IMAGE_TYPES, "image/svg+xml"]);

// ذاكرة مؤقتة لمفاتيح جوجل العامة (RS256)
let cachedJwks = { keys: null, expiresAt: 0 };

export default {
  async fetch(request, env, ctx) {
    const corsHeaders = buildCorsHeaders(request);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const url = new URL(request.url);
    const pathname = url.pathname.replace(/\/+$/, "") || "/";
    const projectId = String(env?.FIREBASE_PROJECT_ID || DEFAULT_FIREBASE_PROJECT_ID).trim();
    const bucket = resolveR2Bucket(env);

    try {
      /* =====================================================================
       * 1. فحص الجاهزية والصحة (GET / أو /health)
       * =================================================================== */
      if ((pathname === "/" || pathname === "/health") && (request.method === "GET" || request.method === "HEAD")) {
        let r2Connected = false;
        if (bucket) {
          try {
            await bucket.list({ limit: 1 });
            r2Connected = true;
          } catch (_) {
            r2Connected = false;
          }
        }

        const connected = Boolean(bucket && r2Connected);
        if (request.method === "HEAD") {
          return new Response(null, { status: connected ? 200 : 503, headers: corsHeaders });
        }

        return jsonResponse(
          {
            ok: true,
            service: "safaqat-bridge",
            version: "3.3",
            r2Connected,
            bucketBound: Boolean(bucket),
            bucketConnected: connected,
            readerGateway: true,
            podcastProxy: true,
            podcastAudioProxy: true,
            saadCompatible: true,
            timestamp: new Date().toISOString()
          },
          200,
          corsHeaders
        );
      }

      /* =====================================================================
       * 2. خدمة الملفات العامة مباشرة من خزنة R2
       *    يدعم جميع الصيغ: /public/* و /file/public/* و /file?key=... و /covers/* إلخ
       *    (ملفات مجلد books/ محجوبة هنا بالكامل ولا تُخدم إلا عبر /read)
       * =================================================================== */
      if (request.method === "GET" || request.method === "HEAD") {
        const publicCandidates = resolvePublicCandidateKeys(pathname, url.searchParams);
        if (publicCandidates.length > 0) {
          if (!bucket) return jsonResponse({ ok: false, message: "خزنة R2 غير مربوطة." }, 500, corsHeaders);

          for (const candidateKey of publicCandidates) {
            if (!candidateKey || candidateKey.includes("..") || isProtectedBookKey(candidateKey)) {
              continue;
            }
            const res = await serveR2Object(bucket, candidateKey, request, corsHeaders, {
              isPublic: true,
              returnNullIfMissing: true
            });
            if (res) return res;
          }

          return jsonResponse({ ok: false, message: "الملف غير موجود." }, 404, corsHeaders);
        }
      }

      /* =====================================================================
       * 3. رفع الملفات إلى خزنة R2 (POST /upload)
       * =================================================================== */
      if (pathname === "/upload" && request.method === "POST") {
        if (!bucket) return jsonResponse({ ok: false, message: "خزنة R2 غير مربوطة." }, 500, corsHeaders);

        const user = await requireFirebaseUser(request, projectId);
        if (!user) return jsonResponse({ ok: false, message: "يرجى تسجيل الدخول أولاً." }, 401, corsHeaders);

        const roleInfo = await resolveUserRole(user, projectId);
        const formData = await request.formData();
        const file = formData.get("file");
        const rawFolder = String(formData.get("folder") || "public/misc")
          .trim()
          .replace(/^\/+|\/+$/g, "");
        const bookId = String(formData.get("bookId") || "").trim();

        if (!file || typeof file.arrayBuffer !== "function") {
          return jsonResponse({ ok: false, message: "لم يتم إرفاق أي ملف." }, 400, corsHeaders);
        }
        if (rawFolder.includes("..")) {
          return jsonResponse({ ok: false, message: "اسم المجلد غير صالح." }, 400, corsHeaders);
        }

        const isAdminLevel = roleInfo.isDeveloper || roleInfo.isAdmin || roleInfo.isStaff;

        if (rawFolder === "books") {
          if (!isAdminLevel) {
            return jsonResponse({ ok: false, message: "رفع ملفات الكتب مقصور على الإدارة والموظفين." }, 403, corsHeaders);
          }
        } else if (ALLOWED_PUBLIC_FOLDERS.has(rawFolder)) {
          if (!isAdminLevel && !USER_UPLOAD_FOLDERS.has(rawFolder)) {
            return jsonResponse({ ok: false, message: "ليس لديك صلاحية الرفع لهذا المجلد." }, 403, corsHeaders);
          }
          const uploadMime = (file.type || "").toLowerCase().split(";")[0].trim();
          if (!isAdminLevel) {
            if (!STRICT_IMAGE_TYPES.has(uploadMime)) {
              return jsonResponse(
                { ok: false, message: "يُسمح برفع صور PNG أو JPEG أو WebP أو GIF أو AVIF فقط." },
                400,
                corsHeaders
              );
            }
            if (file.size > 12 * 1024 * 1024) {
              return jsonResponse({ ok: false, message: "حجم الصورة يتجاوز الحد المسموح (12MB)." }, 400, corsHeaders);
            }
            // فحص توقيع الملف فعلياً حتى لا يُمرَّر SVG/HTML متنكراً بصيغة صورة
            const headBytes = new Uint8Array(await file.slice(0, 16).arrayBuffer());
            if (!imageSignatureMatches(uploadMime, headBytes)) {
              return jsonResponse({ ok: false, message: "محتوى الملف لا يطابق نوع الصورة المعلن." }, 400, corsHeaders);
            }
          } else if (uploadMime.startsWith("image/") && !ADMIN_IMAGE_TYPES.has(uploadMime)) {
            return jsonResponse({ ok: false, message: "نوع الصورة غير مدعوم." }, 400, corsHeaders);
          }
        } else {
          return jsonResponse({ ok: false, message: `المجلد (${rawFolder}) غير مدعوم.` }, 400, corsHeaders);
        }

        const cleanName = sanitizeFileName(file.name || "file.bin");
        const rand = crypto.randomUUID().slice(0, 8);
        const key =
          rawFolder === "books"
            ? `books/${sanitizeSegment(bookId) || Date.now()}_${rand}_${cleanName}`
            : `${rawFolder}/${Date.now()}_${rand}_${cleanName}`;

        // نوع المحتوى المخزَّن من القائمة المعتمدة للصور، لا كما يدّعيه العميل بحرية
        const declaredMime = (file.type || "").toLowerCase().split(";")[0].trim();
        const contentType = ADMIN_IMAGE_TYPES.has(declaredMime)
          ? declaredMime
          : declaredMime && !declaredMime.startsWith("image/")
            ? declaredMime
            : guessContentType(cleanName);

        await bucket.put(key, file.stream(), {
          httpMetadata: { contentType },
          customMetadata: {
            uploadedBy: user.email,
            originalName: cleanName
          }
        });

        const publicBase = (env?.PUBLIC_R2_URL || "").replace(/\/+$/, "");
        // ملفات الكتب تُقرأ بـbookId فقط؛ لا يُبنى رابط يحمل مفتاح الملف
        const fileUrl = key.startsWith("public/")
          ? publicBase
            ? `${publicBase}/${key}`
            : `${url.origin}/${key}`
          : bookId
            ? `${url.origin}/read?bookId=${encodeURIComponent(bookId)}`
            : `${url.origin}/read`;

        return jsonResponse(
          {
            ok: true,
            key,
            url: fileUrl,
            size: file.size,
            contentType
          },
          200,
          corsHeaders
        );
      }

      /* =====================================================================
       * 4. إحصائيات خزنة R2 لاستوديو المطور ولوحة التحكم
       * =================================================================== */
      if (
        request.method === "GET" &&
        (pathname === "/admin/stats" || pathname === "/stats" || pathname === "/storage/stats")
      ) {
        if (!bucket) return jsonResponse({ ok: false, message: "خزنة R2 غير مربوطة." }, 500, corsHeaders);

        const user = await requireFirebaseUser(request, projectId);
        if (!user) return jsonResponse({ ok: false, message: "غير مصرح." }, 401, corsHeaders);

        const roleInfo = await resolveUserRole(user, projectId);
        if (!roleInfo.isDeveloper && !roleInfo.isAdmin) {
          return jsonResponse({ ok: false, message: "هذه الإحصائيات خاصة بالمطور والإدارة." }, 403, corsHeaders);
        }

        const stats = await computeBucketStats(bucket);
        return jsonResponse(
          {
            ok: true,
            stats,
            totalFiles: stats.totalFiles,
            totalBytes: stats.totalBytes,
            breakdown: stats.breakdown
          },
          200,
          corsHeaders
        );
      }

      /* =====================================================================
       * 5. مستعرض ملفات خزنة R2 (مع دعم cursor للتصفح)
       * =================================================================== */
      if (
        request.method === "GET" &&
        (pathname === "/admin/files" ||
          pathname === "/files" ||
          pathname === "/list" ||
          pathname === "/storage/files")
      ) {
        if (!bucket) return jsonResponse({ ok: false, message: "خزنة R2 غير مربوطة." }, 500, corsHeaders);

        const user = await requireFirebaseUser(request, projectId);
        if (!user) return jsonResponse({ ok: false, message: "غير مصرح." }, 401, corsHeaders);

        const roleInfo = await resolveUserRole(user, projectId);
        if (!roleInfo.isDeveloper && !roleInfo.isAdmin) {
          return jsonResponse({ ok: false, message: "استعراض الخزنة خاص بالمطور والإدارة." }, 403, corsHeaders);
        }

        const prefix = (url.searchParams.get("prefix") || "").replace(/^\/+/, "");
        const cursor = (url.searchParams.get("cursor") || "").trim() || undefined;
        const maxLimit = Math.min(500, Math.max(1, Number(url.searchParams.get("limit") || 200)));
        const listed = await bucket.list({ prefix, limit: maxLimit, cursor });
        const publicBase = (env?.PUBLIC_R2_URL || "").replace(/\/+$/, "");

        const files = (listed.objects || [])
          .map((obj) => ({
            key: obj.key,
            size: obj.size || 0,
            etag: obj.etag || "",
            uploaded: obj.uploaded ? obj.uploaded.toISOString() : null,
            url: obj.key.startsWith("public/")
              ? publicBase
                ? `${publicBase}/${obj.key}`
                : `${url.origin}/${obj.key}`
              : null
          }))
          .sort((a, b) => Date.parse(b.uploaded || 0) - Date.parse(a.uploaded || 0));

        return jsonResponse(
          {
            ok: true,
            prefix,
            truncated: Boolean(listed.truncated),
            nextCursor: listed.truncated ? listed.cursor || null : null,
            count: files.length,
            files
          },
          200,
          corsHeaders
        );
      }

      /* =====================================================================
       * 6. حذف ملف من خزنة R2
       * =================================================================== */
      if (
        (request.method === "DELETE" || request.method === "POST") &&
        (pathname === "/delete" ||
          pathname === "/file" ||
          pathname === "/admin/file" ||
          pathname === "/files" ||
          pathname === "/admin/files")
      ) {
        if (!bucket) return jsonResponse({ ok: false, message: "خزنة R2 غير مربوطة." }, 500, corsHeaders);

        const user = await requireFirebaseUser(request, projectId);
        if (!user) return jsonResponse({ ok: false, message: "غير مصرح." }, 401, corsHeaders);

        const roleInfo = await resolveUserRole(user, projectId);
        if (!roleInfo.isDeveloper && !roleInfo.isAdmin && !roleInfo.isStaff) {
          return jsonResponse({ ok: false, message: "الحذف مقصور على الإدارة والموظفين." }, 403, corsHeaders);
        }

        let key = (url.searchParams.get("key") || "").trim();
        if (!key && request.headers.get("content-type")?.includes("application/json")) {
          const body = await request.json().catch(() => ({}));
          key = String(body.key || "").trim();
        }
        key = safeDecodePath(key).replace(/^\/+/, "");

        if (!key || key.includes("..")) {
          return jsonResponse({ ok: false, message: "مفتاح الملف غير صالح." }, 400, corsHeaders);
        }

        await bucket.delete(key);
        return jsonResponse({ ok: true, deleted: key }, 200, corsHeaders);
      }

      /* =====================================================================
       * 7. بوابة القراءة المحمية لتطبيق وموقع منصة «ص» (GET/HEAD /read)
       *    تعطي الأولوية لأحدث ebookKey من Firestore وتدعم Range Requests بدقة
       * =================================================================== */
      if (
        (request.method === "GET" || request.method === "HEAD") &&
        (pathname === "/read" || pathname === "/stream" || pathname === "/reader")
      ) {
        if (!bucket) return jsonResponse({ ok: false, message: "خزنة R2 غير مربوطة." }, 500, corsHeaders);

        const user = await requireFirebaseUser(request, projectId);
        const bookId = (url.searchParams.get("bookId") || "").trim();
        const isPreviewReq = url.searchParams.get("preview") === "1";

        // المفتاح يُشتق من وثيقة الكتاب حصراً؛ أي key من العميل يُتجاهل نهائياً
        if (!bookId) {
          return jsonResponse(
            { ok: false, code: "BOOK_ID_REQUIRED", message: "يلزم تحديد الكتاب لقراءة نسخته الرقمية." },
            400,
            corsHeaders
          );
        }

        const bookDoc =
          (await fetchFirestoreDoc(`books/${encodeURIComponent(bookId)}`, user?.token, projectId)) ||
          (user?.token
            ? await fetchFirestoreDoc(`books/${encodeURIComponent(bookId)}`, null, projectId)
            : null);

        if (!bookDoc) {
          return jsonResponse(
            { ok: false, code: "BOOK_NOT_FOUND", message: "الكتاب غير موجود في قاعدة البيانات." },
            404,
            corsHeaders
          );
        }

        const targetKey = extractKeyFromBookDoc(bookDoc).replace(/^\/+/, "");

        if (!targetKey || targetKey.includes("..") || !isProtectedBookKey(targetKey)) {
          return jsonResponse(
            {
              ok: false,
              code: "INVALID_BOOK_KEY",
              message: "ملف النسخة الرقمية غير مرفوع لهذا الكتاب بعد."
            },
            400,
            corsHeaders
          );
        }

        let allowedFull = false;
        let isPrivileged = false;
        const previewPercent = Math.min(100, Math.max(0, Number(bookDoc?.previewPercent ?? 10)));

        if (user) {
          const roleInfo = await resolveUserRole(user, projectId);
          const isBookAuthor =
            bookDoc?.authorEmail &&
            String(bookDoc.authorEmail).toLowerCase().trim() === user.email;
          isPrivileged = Boolean(
            roleInfo.isDeveloper || roleInfo.isAdmin || roleInfo.isStaff || isBookAuthor
          );
        }

        // كتاب غير منشور لا يُقرأ ولا يُعاين من العامة/المشتركين؛ الإدارة والمؤلف فقط
        if (bookDoc?.published === false && !isPrivileged) {
          return jsonResponse(
            { ok: false, code: "BOOK_NOT_FOUND", message: "الكتاب غير موجود في قاعدة البيانات." },
            404,
            corsHeaders
          );
        }

        if (isPrivileged || bookDoc?.isFree === true) {
          allowedFull = true;
        } else if (user) {
          const sub = await fetchFirestoreDoc(
            `subscriptions/${encodeURIComponent(user.email)}`,
            user.token,
            projectId
          );
          if (isSubscriptionDocActive(sub)) {
            allowedFull = true;
          }
        }

        if (!allowedFull && !(isPreviewReq && previewPercent > 0)) {
          return jsonResponse(
            {
              ok: false,
              code: "SUBSCRIPTION_REQUIRED",
              message: "يلزم وجود اشتراك نشط لقراءة هذا الكتاب بالكامل.",
              previewPercent
            },
            403,
            corsHeaders
          );
        }

        return await serveR2Object(bucket, targetKey, request, corsHeaders, {
          isPublic: false,
          // المعاينة تُقتطع فعلياً عند floor(size × percent / 100) بايت
          previewPercent: allowedFull ? null : previewPercent,
          extraHeaders: {
            "X-Access-Mode": allowedFull ? "full" : "preview",
            "X-Preview-Percent": String(allowedFull ? 100 : previewPercent)
          }
        });
      }

      /* =====================================================================
       * 8. بوابة البودكاست الموثوقة (RSS + Apple Podcasts + ممرّ الصوت السريع)
       * =================================================================== */
      if (pathname === "/podcast/rss" && request.method === "GET") {
        const feedUrlRaw = (url.searchParams.get("url") || "").trim();
        if (!isSafeExternalFeedUrl(feedUrlRaw)) {
          return jsonResponse({ ok: false, message: "رابط خلاصة البودكاست غير صالح." }, 400, corsHeaders);
        }

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 14000);
        try {
          const upstream = await fetch(feedUrlRaw, {
            method: "GET",
            redirect: "follow",
            headers: {
              "User-Agent": "SafaqatPodcastClient/3.3 (+https://safaqatkitabiya.com)",
              Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.5"
            },
            signal: controller.signal
          });
          clearTimeout(timer);

          if (!upstream.ok) {
            return jsonResponse(
              { ok: false, message: `تعذر جلب خلاصة البودكاست (${upstream.status}).` },
              502,
              corsHeaders
            );
          }

          const xmlText = await upstream.text();
          if (xmlText.length > 6 * 1024 * 1024) {
            return jsonResponse({ ok: false, message: "حجم خلاصة البودكاست كبير جداً." }, 413, corsHeaders);
          }

          return new Response(xmlText, {
            status: 200,
            headers: {
              ...corsHeaders,
              "Content-Type": "application/xml; charset=utf-8",
              "Cache-Control": "public, max-age=600"
            }
          });
        } catch (_) {
          clearTimeout(timer);
          return jsonResponse({ ok: false, message: "انتهت مهلة الاتصال بخلاصة البودكاست." }, 504, corsHeaders);
        }
      }

      if (pathname === "/podcast/itunes" && request.method === "GET") {
        const endpoint = (url.searchParams.get("endpoint") || "search").trim();
        if (endpoint !== "search" && endpoint !== "lookup") {
          return jsonResponse({ ok: false, message: "نقطة غير مدعومة." }, 400, corsHeaders);
        }

        const appleUrl = new URL(`https://itunes.apple.com/${endpoint}`);
        for (const [k, v] of url.searchParams.entries()) {
          if (k !== "endpoint") appleUrl.searchParams.set(k, v);
        }

        const upstream = await fetch(appleUrl.toString(), {
          headers: {
            "User-Agent": "SafaqatPodcastClient/3.3",
            Accept: "application/json"
          }
        });

        const text = await upstream.text();
        return new Response(text, {
          status: upstream.status,
          headers: {
            ...corsHeaders,
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "public, max-age=600"
          }
        });
      }

      /* =====================================================================
       * 9. الممرّ الصوتي السريع للبودكاست (GET / HEAD /podcast/audio?url=...)
       *    يتتبع التحويلات على حافة Cloudflare، يمرّر Range بدقة، ويمنح CORS كاملاً
       *    لتفعيل تحسين الصوت وقص الصمت والتحميل المجزّأ («الطبلية والكراتين») فوراً
       * =================================================================== */
      if (pathname === "/podcast/audio" && (request.method === "GET" || request.method === "HEAD")) {
        const audioUrlRaw = (url.searchParams.get("url") || "").trim();
        if (!isSafeExternalFeedUrl(audioUrlRaw)) {
          return jsonResponse({ ok: false, message: "رابط الملف الصوتي غير صالح." }, 400, corsHeaders);
        }

        const upstreamHeaders = new Headers({
          "User-Agent":
            "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) SafaqatPodcast/3.3 Safari/537.36",
          Accept: "audio/*, application/octet-stream;q=0.9, */*;q=0.5"
        });

        const rangeHeader = request.headers.get("Range");
        if (rangeHeader) {
          upstreamHeaders.set("Range", rangeHeader);
        }
        const ifRange = request.headers.get("If-Range");
        if (ifRange) {
          upstreamHeaders.set("If-Range", ifRange);
        }

        const controller = new AbortController();
        const timeoutMs = request.method === "HEAD" ? 12000 : 25000;
        const timer = setTimeout(() => controller.abort(), timeoutMs);

        try {
          const upstream = await fetch(audioUrlRaw, {
            method: request.method,
            headers: upstreamHeaders,
            redirect: "follow",
            signal: controller.signal
          });
          clearTimeout(timer);

          if (!upstream.ok && upstream.status !== 206 && upstream.status !== 416) {
            return jsonResponse(
              { ok: false, message: `تعذر الوصول للملف الصوتي (${upstream.status}).` },
              upstream.status >= 400 && upstream.status < 500 ? upstream.status : 502,
              corsHeaders
            );
          }

          const outHeaders = new Headers(corsHeaders);
          const ct = upstream.headers.get("Content-Type") || guessAudioContentType(upstream.url || audioUrlRaw);
          outHeaders.set("Content-Type", ct);

          const cl = upstream.headers.get("Content-Length");
          if (cl) outHeaders.set("Content-Length", cl);

          const cr = upstream.headers.get("Content-Range");
          if (cr) outHeaders.set("Content-Range", cr);

          const ar = upstream.headers.get("Accept-Ranges");
          outHeaders.set("Accept-Ranges", ar || "bytes");

          const etag = upstream.headers.get("ETag");
          if (etag) outHeaders.set("ETag", etag);

          const lm = upstream.headers.get("Last-Modified");
          if (lm) outHeaders.set("Last-Modified", lm);

          if (upstream.url) {
            outHeaders.set("X-Final-Audio-Url", upstream.url);
          }

          outHeaders.set("Cache-Control", "public, max-age=3600");

          return new Response(request.method === "HEAD" ? null : upstream.body, {
            status: upstream.status,
            headers: outHeaders
          });
        } catch (_) {
          clearTimeout(timer);
          return jsonResponse({ ok: false, message: "انتهت مهلة الاتصال بخادم البودكاست." }, 504, corsHeaders);
        }
      }

      return jsonResponse({ ok: false, message: "المسار غير موجود." }, 404, corsHeaders);
    } catch (_) {
      // لا تُسرَّب رسائل الأخطاء الداخلية للعميل
      return jsonResponse(
        { ok: false, code: "INTERNAL_ERROR", message: "حدث خطأ غير متوقع في الجسر السحابي." },
        500,
        corsHeaders
      );
    }
  }
};

/* ============================================================================
 * الدوال المساعدة: مطابقة مسارات الصور العامة، حاوية R2، البث الجزئي، وFirebase
 * ========================================================================== */

function isProtectedBookKey(key) {
  const clean = String(key || "").replace(/^\/+/, "");
  return clean.startsWith("books/") || clean.startsWith("protected/books/");
}

function resolvePublicCandidateKeys(pathname, searchParams) {
  const candidates = [];
  const pushUnique = (k) => {
    const clean = safeDecodePath(k).replace(/^\/+/, "").trim();
    if (clean && !clean.includes("..") && !isProtectedBookKey(clean) && !candidates.includes(clean)) {
      candidates.push(clean);
    }
  };

  if (pathname.startsWith("/public/")) {
    const k = safeDecodePath(pathname.slice(1)).replace(/^\/+/, "");
    pushUnique(k);
    pushUnique(k.replace(/^public\//, ""));
    return candidates;
  }

  if (pathname.startsWith("/file/public/")) {
    const k = safeDecodePath(pathname.slice(6)).replace(/^\/+/, "");
    pushUnique(k);
    pushUnique(k.replace(/^public\//, ""));
    return candidates;
  }

  if ((pathname === "/file" || pathname === "/public") && searchParams.get("key")) {
    const rawKey = safeDecodePath(searchParams.get("key")).replace(/^\/+/, "");
    if (!isProtectedBookKey(rawKey)) {
      if (rawKey.startsWith("public/")) {
        pushUnique(rawKey);
        pushUnique(rawKey.replace(/^public\//, ""));
      } else if (PUBLIC_SUBFOLDERS.some((sf) => rawKey.startsWith(`${sf}/`))) {
        pushUnique(`public/${rawKey}`);
        pushUnique(rawKey);
      }
    }
    return candidates;
  }

  const stripped = safeDecodePath(pathname.slice(1)).replace(/^\/+/, "");
  if (PUBLIC_SUBFOLDERS.some((sf) => stripped.startsWith(`${sf}/`))) {
    pushUnique(`public/${stripped}`);
    pushUnique(stripped);
    return candidates;
  }

  return candidates;
}

function resolveR2Bucket(env) {
  const known =
    env?.SAFAQAT_BUCKET ||
    env?.BUCKET ||
    env?.R2_BUCKET ||
    env?.SAFAQAT_FILES ||
    env?.FILES ||
    env?.STORAGE;
  if (known && typeof known.get === "function" && typeof known.list === "function") {
    return known;
  }
  for (const val of Object.values(env || {})) {
    if (
      val &&
      typeof val === "object" &&
      typeof val.get === "function" &&
      typeof val.put === "function" &&
      typeof val.list === "function" &&
      typeof val.delete === "function"
    ) {
      return val;
    }
  }
  return null;
}

function extractKeyFromBookDoc(bookDoc) {
  if (!bookDoc || typeof bookDoc !== "object") return "";
  const candidates = [
    bookDoc.ebookKey,
    bookDoc.filePath,
    bookDoc.pdfPath,
    bookDoc.fileKey,
    bookDoc.r2Key,
    bookDoc.ebookUrl,
    bookDoc.fileUrl
  ];

  for (const raw of candidates) {
    const val = String(raw || "").trim();
    if (!val) continue;
    const clean = safeDecodePath(val).replace(/^\/+/, "");
    if (isProtectedBookKey(clean)) return clean;

    if (/^https?:\/\//i.test(val)) {
      try {
        const parsed = new URL(val);
        const qKey = safeDecodePath(parsed.searchParams.get("key") || "").replace(/^\/+/, "");
        if (isProtectedBookKey(qKey)) return qKey;
        const p = safeDecodePath(parsed.pathname).replace(/^\/+/, "");
        if (isProtectedBookKey(p)) return p;
      } catch (_) {}
    }
  }
  return "";
}

function isSubscriptionDocActive(sub) {
  if (!sub || sub.status !== "active") return false;
  if (!sub.expiresAt) return true;
  const expMs =
    typeof sub.expiresAt === "number" ? sub.expiresAt : Date.parse(String(sub.expiresAt));
  return Number.isFinite(expMs) ? expMs > Date.now() : true;
}

async function computeBucketStats(bucket) {
  const breakdown = {
    books: { files: 0, bytes: 0 },
    covers: { files: 0, bytes: 0 },
    avatars: { files: 0, bytes: 0 },
    brand: { files: 0, bytes: 0 },
    receipts: { files: 0, bytes: 0 },
    apk: { files: 0, bytes: 0 },
    other: { files: 0, bytes: 0 }
  };

  let totalFiles = 0;
  let totalBytes = 0;
  let cursor = undefined;

  for (let page = 0; page < 15; page++) {
    const res = await bucket.list({ cursor, limit: 1000 });
    for (const obj of res.objects || []) {
      const sz = Number(obj.size || 0);
      totalFiles += 1;
      totalBytes += sz;

      let cat = "other";
      if (isProtectedBookKey(obj.key)) cat = "books";
      else if (obj.key.startsWith("public/covers/")) cat = "covers";
      else if (obj.key.startsWith("public/avatars/")) cat = "avatars";
      else if (obj.key.startsWith("public/brand/")) cat = "brand";
      else if (obj.key.startsWith("public/receipts/")) cat = "receipts";
      else if (obj.key.startsWith("public/apk/")) cat = "apk";

      breakdown[cat].files += 1;
      breakdown[cat].bytes += sz;
    }

    if (!res.truncated || !res.cursor) break;
    cursor = res.cursor;
  }

  return { totalFiles, totalBytes, breakdown };
}

async function serveR2Object(
  bucket,
  key,
  request,
  corsHeaders,
  { isPublic = true, extraHeaders = {}, returnNullIfMissing = false, previewPercent = null } = {}
) {
  const isHead = request.method === "HEAD";
  const rangeHeader = request.headers.get("Range");
  const isPreview = previewPercent !== null && previewPercent !== undefined;

  // في المعاينة يلزم حجم الملف أولاً لحساب حد الاقتطاع قبل أي خدمة
  let previewLimit = null;
  if (isPreview) {
    const headObj = await bucket.head(key);
    if (!headObj) {
      if (returnNullIfMissing) return null;
      return jsonResponse(
        { ok: false, code: "FILE_NOT_FOUND", message: "ملف الكتاب غير موجود في الخزنة السحابية، يرجى إعادة رفعه من لوحة التحكم." },
        404,
        corsHeaders
      );
    }
    previewLimit = Math.floor((Number(headObj.size) || 0) * previewPercent / 100);
    if (previewLimit <= 0) {
      return jsonResponse(
        { ok: false, code: "SUBSCRIPTION_REQUIRED", message: "يلزم وجود اشتراك نشط لقراءة هذا الكتاب بالكامل.", previewPercent },
        403,
        corsHeaders
      );
    }
    if (isHead) {
      const headers = buildFileHeaders(headObj, key, corsHeaders, { isPublic, extraHeaders });
      headers.set("Content-Length", String(previewLimit));
      headers.set("X-Preview-Bytes", String(previewLimit));
      return new Response(null, { status: 200, headers });
    }
  } else if (isHead) {
    const headObj = await bucket.head(key);
    if (!headObj) {
      if (returnNullIfMissing) return null;
      return jsonResponse({ ok: false, code: "FILE_NOT_FOUND", message: "الملف غير موجود في الخزنة." }, 404, corsHeaders);
    }
    const headers = buildFileHeaders(headObj, key, corsHeaders, { isPublic, extraHeaders });
    headers.set("Content-Length", String(headObj.size));
    return new Response(null, { status: 200, headers });
  }

  // حدّ الخدمة: حجم الملف كاملاً، أو حد المعاينة المقتطع
  // (في غير المعاينة يُعرف الحجم من كائن R2 بعد الجلب)
  const parsed = parseRangeHeader(rangeHeader, previewLimit);

  if (isPreview && parsed && parsed.unsatisfiable) {
    const headers = new Headers(corsHeaders);
    headers.set("Content-Range", `bytes */${previewLimit}`);
    headers.set("Accept-Ranges", "bytes");
    headers.set("X-Preview-Bytes", String(previewLimit));
    for (const [k, v] of Object.entries(extraHeaders || {})) headers.set(k, v);
    return new Response(null, { status: 416, headers });
  }

  // بلا Range في المعاينة: تُخدم البايتات حتى الحد فقط، لا الملف كاملاً
  const effectiveRange = parsed && !parsed.unsatisfiable
    ? parsed
    : isPreview
      ? { offset: 0, length: previewLimit, explicit: false }
      : null;

  const object = effectiveRange
    ? await bucket.get(key, {
        range:
          effectiveRange.length === Number.MAX_SAFE_INTEGER
            ? { offset: effectiveRange.offset }
            : { offset: effectiveRange.offset, length: effectiveRange.length }
      })
    : await bucket.get(key);
  if (!object) {
    if (returnNullIfMissing) return null;
    return jsonResponse(
      {
        ok: false,
        code: "FILE_NOT_FOUND",
        message: "ملف الكتاب غير موجود في الخزنة السحابية، يرجى إعادة رفعه من لوحة التحكم."
      },
      404,
      corsHeaders
    );
  }

  const headers = buildFileHeaders(object, key, corsHeaders, { isPublic, extraHeaders });
  const totalSize = isPreview ? previewLimit : Number(object.size) || 0;
  if (isPreview) headers.set("X-Preview-Bytes", String(previewLimit));

  if (effectiveRange && totalSize > 0) {
    const offset = effectiveRange.offset;
    if (offset >= totalSize) {
      headers.set("Content-Range", `bytes */${totalSize}`);
      return new Response(null, { status: 416, headers });
    }
    const actualLength = Math.min(effectiveRange.length, totalSize - offset);
    const end = offset + actualLength - 1;

    if (effectiveRange.explicit) {
      headers.set("Content-Range", `bytes ${offset}-${end}/${totalSize}`);
      headers.set("Content-Length", String(actualLength));
      return new Response(object.body, { status: 206, headers });
    }
    // معاينة بلا Range: جسم مقتطع بـ200 وطوله هو حد المعاينة
    headers.set("Content-Length", String(actualLength));
    return new Response(object.body, { status: 200, headers });
  }

  headers.set("Content-Length", String(totalSize));
  return new Response(object.body, { status: 200, headers });
}

// تحليل Range واحد (bytes=a-b أو a- أو -n) مقيداً بحدّ الخدمة إن وُجد.
// يعيد { offset, length, explicit } أو { unsatisfiable: true } أو null إن غاب/فسد الترويسة.
function parseRangeHeader(rangeHeader, limit) {
  if (!rangeHeader) return null;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(String(rangeHeader).trim());
  if (!match || (match[1] === "" && match[2] === "")) return null;

  if (match[1] === "") {
    // نطاق لاحقي: آخر N بايت ضمن الحد
    const suffix = Number(match[2]);
    if (!Number.isFinite(suffix) || suffix <= 0) return { unsatisfiable: true };
    if (limit === null || limit === undefined) {
      // بلا حدّ معروف مسبقاً لا يمكن حساب البداية؛ يُعامل كطلب كامل
      return null;
    }
    const length = Math.min(suffix, limit);
    return { offset: limit - length, length, explicit: true };
  }

  const start = Number(match[1]);
  if (!Number.isFinite(start)) return null;
  if (limit !== null && limit !== undefined && start >= limit) return { unsatisfiable: true };

  let end = match[2] !== "" ? Number(match[2]) : undefined;
  if (end !== undefined && (!Number.isFinite(end) || end < start)) return { unsatisfiable: true };
  if (limit !== null && limit !== undefined) {
    end = end === undefined ? limit - 1 : Math.min(end, limit - 1);
  }
  const length = end === undefined ? Number.MAX_SAFE_INTEGER : end - start + 1;
  return { offset: start, length, explicit: true };
}

function buildFileHeaders(object, key, corsHeaders, { isPublic, extraHeaders }) {
  const headers = new Headers(corsHeaders);
  object.writeHttpMetadata(headers);
  if (!headers.get("Content-Type")) {
    headers.set("Content-Type", guessContentType(key));
  }
  headers.set("Accept-Ranges", "bytes");
  headers.set("X-Content-Type-Options", "nosniff");
  // SVG مرفوع يُعزل حتى لا ينفّذ سكربت عند فتحه مباشرة على نطاق الجسر
  if ((headers.get("Content-Type") || "").toLowerCase().includes("image/svg+xml")) {
    headers.set("Content-Security-Policy", "sandbox");
  }
  if (object.httpEtag) headers.set("ETag", object.httpEtag);
  // إيصالات التحويل بيانات حساسة: كاش خاص لا يُخزَّن أبداً، رغم بقائها في مجلد عام حالياً
  const isReceipt = String(key || "").replace(/^\/+/, "").startsWith("public/receipts/");
  headers.set(
    "Cache-Control",
    isReceipt
      ? "private, no-store"
      : isPublic
        ? "public, max-age=31536000, immutable"
        : "private, no-store, no-cache"
  );
  if (!isPublic) {
    headers.set("Content-Disposition", "inline");
  }
  for (const [k, v] of Object.entries(extraHeaders || {})) {
    headers.set(k, v);
  }
  return headers;
}

function buildCorsHeaders(request) {
  const origin = request.headers.get("Origin");
  const headers = {
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS, HEAD",
    "Access-Control-Allow-Headers": "Authorization, Content-Type, Range, If-Range, X-Requested-With, Cache-Control",
    "Access-Control-Expose-Headers":
      "Content-Length, Content-Range, Accept-Ranges, Content-Type, ETag, Last-Modified, X-Access-Mode, X-Preview-Percent, X-Preview-Bytes, X-Final-Audio-Url",
    Vary: "Origin"
  };
  // لا انعكاس لأصول غريبة: المسموح فقط يأخذ Access-Control-Allow-Origin
  if (isAllowedOrigin(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
  }
  return headers;
}


function jsonResponse(payload, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...extraHeaders
    }
  });
}

function isSafeExternalFeedUrl(raw) {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    const host = parsed.hostname.toLowerCase();
    if (
      !host ||
      host === "localhost" ||
      host === "0.0.0.0" ||
      host === "::1" ||
      host.endsWith(".local") ||
      host.endsWith(".internal") ||
      /^127\./.test(host) ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^169\.254\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch (_) {
    return false;
  }
}

/* ============================================================================
 * التحقق التشفيري من Firebase ID Token (RS256) وقراءة الصلاحيات من Firestore
 * ========================================================================== */

async function requireFirebaseUser(request, projectId) {
  // التوكن في ترويسة Authorization حصراً؛ ?token= أُلغي حتى لا يتسرب للسجلات
  const authHeader = request.headers.get("Authorization") || "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
  if (!token) return null;

  const parts = token.split(".");
  if (parts.length !== 3) return null;

  try {
    const header = JSON.parse(decodeBase64UrlToString(parts[0]));
    const payload = JSON.parse(decodeBase64UrlToString(parts[1]));
    const nowSec = Math.floor(Date.now() / 1000);

    if (
      header.alg !== "RS256" ||
      !header.kid ||
      payload.aud !== projectId ||
      payload.iss !== `https://securetoken.google.com/${projectId}` ||
      !payload.sub ||
      !payload.email ||
      payload.email_verified !== true ||
      Number(payload.exp || 0) <= nowSec
    ) {
      return null;
    }

    const jwk = await getGooglePublicJwk(header.kid);
    if (!jwk) return null;

    const cryptoKey = await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"]
    );

    const dataBytes = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
    const sigBytes = decodeBase64UrlToBytes(parts[2]);
    const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", cryptoKey, sigBytes, dataBytes);
    if (!valid) return null;

    return {
      uid: payload.sub,
      email: String(payload.email).toLowerCase().trim(),
      token
    };
  } catch (_) {
    return null;
  }
}

async function getGooglePublicJwk(kid) {
  const now = Date.now();
  if (!cachedJwks.keys || cachedJwks.expiresAt <= now) {
    const res = await fetch(GOOGLE_JWKS_URL);
    if (!res.ok) return null;
    const data = await res.json();
    cachedJwks = {
      keys: Array.isArray(data.keys) ? data.keys : [],
      expiresAt: now + 60 * 60 * 1000
    };
  }
  return cachedJwks.keys.find((k) => k.kid === kid) || null;
}

async function resolveUserRole(user, projectId) {
  if (!user) return { isDeveloper: false, isAdmin: false, isStaff: false };

  if (user.email === PRIMARY_DEV_EMAIL) {
    return { isDeveloper: true, isAdmin: true, isStaff: true };
  }
  if (user.email === PRIMARY_ADMIN_EMAIL) {
    return { isDeveloper: false, isAdmin: true, isStaff: true };
  }

  const encEmail = encodeURIComponent(user.email);
  const [devDoc, admDoc, stfDoc] = await Promise.all([
    fetchFirestoreDoc(`dev_accounts/${encEmail}`, user.token, projectId),
    fetchFirestoreDoc(`admin_accounts/${encEmail}`, user.token, projectId),
    fetchFirestoreDoc(`staff_accounts/${encEmail}`, user.token, projectId)
  ]);

  const isDeveloper = Boolean(devDoc && devDoc.active === true);
  const isAdmin = isDeveloper || Boolean(admDoc && admDoc.active === true);
  const isStaff = isAdmin || Boolean(stfDoc && stfDoc.active === true);
  return { isDeveloper, isAdmin, isStaff };
}

async function fetchFirestoreDoc(docPath, idToken, projectId) {
  const endpoint = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/${docPath}`;
  const headers = {};
  if (idToken) headers.Authorization = `Bearer ${idToken}`;

  const res = await fetch(endpoint, { headers }).catch(() => null);
  if (!res || !res.ok) return null;

  const json = await res.json().catch(() => null);
  if (!json || !json.fields) return null;
  return parseFirestoreFields(json.fields);
}

function parseFirestoreFields(fields) {
  const out = {};
  for (const [k, v] of Object.entries(fields || {})) {
    out[k] = parseFirestoreValue(v);
  }
  return out;
}

function parseFirestoreValue(v) {
  if (!v || typeof v !== "object") return null;
  if ("stringValue" in v) return v.stringValue;
  if ("booleanValue" in v) return Boolean(v.booleanValue);
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return Number(v.doubleValue);
  if ("timestampValue" in v) return v.timestampValue;
  if ("nullValue" in v) return null;
  if ("mapValue" in v) return parseFirestoreFields(v.mapValue.fields || {});
  if ("arrayValue" in v) return (v.arrayValue.values || []).map(parseFirestoreValue);
  return null;
}

function safeDecodePath(str) {
  try {
    return decodeURIComponent(String(str || ""));
  } catch (_) {
    return String(str || "");
  }
}

function decodeBase64UrlToBytes(str) {
  const base64 = str.replace(/-/g, "+").replace(/_/g, "/");
  const pad = base64.length % 4 === 0 ? "" : "=".repeat(4 - (base64.length % 4));
  const binary = atob(base64 + pad);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function decodeBase64UrlToString(str) {
  return new TextDecoder().decode(decodeBase64UrlToBytes(str));
}

function sanitizeFileName(name) {
  const clean = String(name)
    .replace(/[^\w.\-\u0600-\u06FF]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return clean.slice(0, 90) || "file.bin";
}

function sanitizeSegment(seg) {
  return String(seg || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48);
}

// مطابقة توقيع (magic bytes) الصورة لنوعها المعلن
function imageSignatureMatches(mime, b) {
  if (!b || b.length < 4) return false;
  const ascii = (start, len) => String.fromCharCode(...b.slice(start, start + len));
  switch (mime) {
    case "image/png":
      return b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
    case "image/jpeg":
      return b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
    case "image/gif":
      return ascii(0, 4) === "GIF8";
    case "image/webp":
      return b.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP";
    case "image/avif":
      return b.length >= 12 && ascii(4, 4) === "ftyp" && /^(avif|avis)$/.test(ascii(8, 4));
    default:
      return false;
  }
}

function guessAudioContentType(urlOrName) {
  const low = String(urlOrName || "").toLowerCase().split("?")[0];
  if (low.endsWith(".m4a") || low.endsWith(".mp4")) return "audio/mp4";
  if (low.endsWith(".ogg") || low.endsWith(".oga")) return "audio/ogg";
  if (low.endsWith(".opus")) return "audio/opus";
  if (low.endsWith(".aac")) return "audio/aac";
  if (low.endsWith(".wav")) return "audio/wav";
  if (low.endsWith(".webm")) return "audio/webm";
  return "audio/mpeg";
}

function guessContentType(name) {
  const low = String(name || "").toLowerCase();
  if (low.endsWith(".pdf")) return "application/pdf";
  if (low.endsWith(".epub")) return "application/epub+zip";
  if (low.endsWith(".txt")) return "text/plain; charset=utf-8";
  if (low.endsWith(".png")) return "image/png";
  if (low.endsWith(".webp")) return "image/webp";
  if (low.endsWith(".jpg") || low.endsWith(".jpeg")) return "image/jpeg";
  if (low.endsWith(".svg")) return "image/svg+xml";
  if (low.endsWith(".apk")) return "application/vnd.android.package-archive";
  return "application/octet-stream";
}
