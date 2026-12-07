/**
 * ============================================================================
 * Safaqat Bridge v2.2 — الجسر السحابي لدار صفقات كتابية وتطبيق «ص»
 * Cloudflare Workers + R2 Storage + Firebase Auth JWT Verification
 * ============================================================================
 */

const FIREBASE_PROJECT_ID = "safaqat-kitabiya";
const PRIMARY_DEV_EMAIL = "rawialshamal@gmail.com";
const PRIMARY_ADMIN_EMAIL = "safaqatkitabiya@gmail.com";
const GOOGLE_JWKS_URL =
  "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";

const ALLOWED_PUBLIC_FOLDERS = new Set([
  "public/covers",
  "public/avatars",
  "public/accessories",
  "public/bundles",
  "public/events",
  "public/brand",
  "public/apk",
  "public/receipts",
  "public/misc"
]);

// مجلدات يُسمح لأي مستخدم مسجّل (عميل أو مؤلف) بالرفع إليها (إيصالات التحويل وصور المؤلف)
const USER_UPLOAD_FOLDERS = new Set(["public/receipts", "public/avatars"]);

// ذاكرة مؤقتة لمفاتيح جوجل العامة للتحقق السريع من التوكن
let cachedJwks = { keys: null, expiresAt: 0 };

export default {
  async fetch(request, env, ctx) {
    const corsHeaders = buildCorsHeaders(request);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const url = new URL(request.url);
    const pathname = url.pathname.replace(/\/+$/, "") || "/";
    const bucket = resolveR2Bucket(env);

    try {
      /* =====================================================================
       * 1. فحص الجاهزية والصحة (/health أو /)
       *    يُرجع جميع مفاتيح التوافق للوحة التحكم v2 وتطبيق «ص» معاً
       * =================================================================== */
      if ((pathname === "/health" || pathname === "/") && request.method === "GET") {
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
        return jsonResponse(
          {
            ok: true,
            service: "safaqat-bridge",
            version: "2.2",
            r2Connected,
            bucketBound: Boolean(bucket),
            bucketConnected: connected,
            readerGateway: true,
            saadCompatible: true,
            timestamp: new Date().toISOString()
          },
          200,
          corsHeaders
        );
      }

      /* =====================================================================
       * 2. خدمة الملفات العامة مباشرة من خزنة R2
       *    (مقصورة حصراً على مجلد public/ — ملفات الكتب محجوبة هنا تماماً)
       * =================================================================== */
      if (
        request.method === "GET" &&
        (pathname.startsWith("/public/") || pathname.startsWith("/file/public/"))
      ) {
        if (!bucket) return jsonResponse({ ok: false, message: "خزنة R2 غير مربوطة." }, 500, corsHeaders);

        const key = decodeURIComponent(
          pathname.startsWith("/file/") ? pathname.slice(6) : pathname.slice(1)
        );
        if (!key.startsWith("public/") || key.includes("..")) {
          return jsonResponse({ ok: false, message: "مسار غير مصرح به." }, 403, corsHeaders);
        }

        return await serveR2Object(bucket, key, request, corsHeaders, { isPublic: true });
      }

      /* =====================================================================
       * 3. رفع الملفات إلى R2 (POST /upload)
       * =================================================================== */
      if (pathname === "/upload" && request.method === "POST") {
        if (!bucket) return jsonResponse({ ok: false, message: "خزنة R2 غير مربوطة." }, 500, corsHeaders);

        const user = await requireFirebaseUser(request);
        if (!user) return jsonResponse({ ok: false, message: "يرجى تسجيل الدخول أولاً." }, 401, corsHeaders);

        const roleInfo = await resolveUserRole(user);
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
          // حماية إضافية لرفع المستخدمين العاديين (صور فقط وبحد 12 ميجابايت)
          if (!isAdminLevel) {
            const mime = (file.type || "").toLowerCase();
            if (!mime.startsWith("image/")) {
              return jsonResponse({ ok: false, message: "يُسمح برفع الصور فقط." }, 400, corsHeaders);
            }
            if (file.size > 12 * 1024 * 1024) {
              return jsonResponse({ ok: false, message: "حجم الصورة يتجاوز الحد المسموح (12MB)." }, 400, corsHeaders);
            }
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

        const contentType = file.type || guessContentType(cleanName);

        await bucket.put(key, file.stream(), {
          httpMetadata: { contentType },
          customMetadata: {
            uploadedBy: user.email,
            originalName: cleanName
          }
        });

        const publicBase = (env.PUBLIC_R2_URL || "").replace(/\/+$/, "");
        const fileUrl = key.startsWith("public/")
          ? publicBase
            ? `${publicBase}/${key}`
            : `${url.origin}/${key}`
          : `${url.origin}/read?key=${encodeURIComponent(key)}`;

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
       * 4. إحصائيات خزنة R2 لاستوديو المطور
       *    يدعم المسارات: /admin/stats و /stats و /storage/stats
       * =================================================================== */
      if (
        request.method === "GET" &&
        (pathname === "/admin/stats" || pathname === "/stats" || pathname === "/storage/stats")
      ) {
        if (!bucket) return jsonResponse({ ok: false, message: "خزنة R2 غير مربوطة." }, 500, corsHeaders);

        const user = await requireFirebaseUser(request);
        if (!user) return jsonResponse({ ok: false, message: "غير مصرح." }, 401, corsHeaders);

        const roleInfo = await resolveUserRole(user);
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
       * 5. مستعرض ملفات خزنة R2 لاستوديو المطور
       *    يدعم المسارات: /admin/files و /files و /list و /storage/files
       * =================================================================== */
      if (
        request.method === "GET" &&
        (pathname === "/admin/files" ||
          pathname === "/files" ||
          pathname === "/list" ||
          pathname === "/storage/files")
      ) {
        if (!bucket) return jsonResponse({ ok: false, message: "خزنة R2 غير مربوطة." }, 500, corsHeaders);

        const user = await requireFirebaseUser(request);
        if (!user) return jsonResponse({ ok: false, message: "غير مصرح." }, 401, corsHeaders);

        const roleInfo = await resolveUserRole(user);
        if (!roleInfo.isDeveloper && !roleInfo.isAdmin) {
          return jsonResponse({ ok: false, message: "استعراض الخزنة خاص بالمطور والإدارة." }, 403, corsHeaders);
        }

        const prefix = (url.searchParams.get("prefix") || "").replace(/^\/+/, "");
        const maxLimit = Math.min(500, Math.max(1, Number(url.searchParams.get("limit") || 200)));
        const listed = await bucket.list({ prefix, limit: maxLimit });
        const publicBase = (env.PUBLIC_R2_URL || "").replace(/\/+$/, "");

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
            count: files.length,
            files
          },
          200,
          corsHeaders
        );
      }

      /* =====================================================================
       * 6. حذف ملف من خزنة R2
       *    يدعم DELETE/POST على: /delete و /file و /admin/file و /files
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

        const user = await requireFirebaseUser(request);
        if (!user) return jsonResponse({ ok: false, message: "غير مصرح." }, 401, corsHeaders);

        const roleInfo = await resolveUserRole(user);
        if (!roleInfo.isDeveloper && !roleInfo.isAdmin && !roleInfo.isStaff) {
          return jsonResponse({ ok: false, message: "الحذف مقصور على الإدارة والموظفين." }, 403, corsHeaders);
        }

        let key = (url.searchParams.get("key") || "").trim();
        if (!key && request.headers.get("content-type")?.includes("application/json")) {
          const body = await request.json().catch(() => ({}));
          key = String(body.key || "").trim();
        }
        if (!key || key.includes("..")) {
          return jsonResponse({ ok: false, message: "مفتاح الملف غير صالح." }, 400, corsHeaders);
        }

        await bucket.delete(key);
        return jsonResponse({ ok: true, deleted: key }, 200, corsHeaders);
      }

      /* =====================================================================
       * 7. بوابة القراءة المحمية لتطبيق الأندرويد «ص» (Reader Gateway)
       *    المسارات: GET /read أو /stream أو /reader
       * =================================================================== */
      if (
        request.method === "GET" &&
        (pathname === "/read" || pathname === "/stream" || pathname === "/reader")
      ) {
        if (!bucket) return jsonResponse({ ok: false, message: "خزنة R2 غير مربوطة." }, 500, corsHeaders);

        const user = await requireFirebaseUser(request);
        const bookId = (url.searchParams.get("bookId") || "").trim();
        let targetKey = (url.searchParams.get("key") || "").trim();
        const isPreviewReq = url.searchParams.get("preview") === "1";

        let bookDoc = null;
        if (bookId) {
          bookDoc = await fetchFirestoreDoc(`books/${encodeURIComponent(bookId)}`, user?.token);
          if (!bookDoc) {
            return jsonResponse({ ok: false, message: "الكتاب غير موجود." }, 404, corsHeaders);
          }
          if (!targetKey) targetKey = String(bookDoc.ebookKey || "").trim();
        }

        if (!targetKey || !targetKey.startsWith("books/") || targetKey.includes("..")) {
          return jsonResponse({ ok: false, message: "مسار الكتاب الرقمي غير صالح." }, 400, corsHeaders);
        }

        let allowedFull = false;
        let previewPercent = Number(bookDoc?.previewPercent ?? 10);

        if (bookDoc?.isFree === true) {
          allowedFull = true;
        } else if (user) {
          const roleInfo = await resolveUserRole(user);
          const isBookAuthor =
            bookDoc?.authorEmail &&
            String(bookDoc.authorEmail).toLowerCase().trim() === user.email;

          if (roleInfo.isDeveloper || roleInfo.isAdmin || roleInfo.isStaff || isBookAuthor) {
            allowedFull = true;
          } else {
            const sub = await fetchFirestoreDoc(
              `subscriptions/${encodeURIComponent(user.email)}`,
              user.token
            );
            if (
              sub &&
              sub.status === "active" &&
              (!sub.expiresAt || Date.parse(sub.expiresAt) > Date.now())
            ) {
              allowedFull = true;
            }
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
          extraHeaders: {
            "X-Access-Mode": allowedFull ? "full" : "preview",
            "X-Preview-Percent": String(allowedFull ? 100 : previewPercent)
          }
        });
      }

      return jsonResponse({ ok: false, message: "المسار غير موجود." }, 404, corsHeaders);
    } catch (err) {
      return jsonResponse(
        {
          ok: false,
          message: err?.message || "حدث خطأ غير متوقع في الجسر السحابي."
        },
        500,
        corsHeaders
      );
    }
  }
};

/* ============================================================================
 * الدوال المساعدة: اكتشاف حاوية R2، الإحصائيات، البث الجزئي، والتحقق من Firebase
 * ========================================================================== */

function resolveR2Bucket(env) {
  const known =
    env.BUCKET ||
    env.R2_BUCKET ||
    env.SAFAQAT_FILES ||
    env.SAFAQAT_BUCKET ||
    env.FILES ||
    env.STORAGE;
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
      if (obj.key.startsWith("books/")) cat = "books";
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

async function serveR2Object(bucket, key, request, corsHeaders, { isPublic = true, extraHeaders = {} } = {}) {
  const rangeHeader = request.headers.get("Range");
  let object;

  if (rangeHeader) {
    const match = /^bytes=(\d+)-(\d*)$/i.exec(rangeHeader.trim());
    if (match) {
      const start = Number(match[1]);
      const end = match[2] ? Number(match[2]) : undefined;
      const range = end !== undefined ? { offset: start, length: end - start + 1 } : { offset: start };
      object = await bucket.get(key, { range });
    } else {
      object = await bucket.get(key);
    }
  } else {
    object = await bucket.get(key);
  }

  if (!object) {
    return jsonResponse({ ok: false, message: "الملف غير موجود." }, 404, corsHeaders);
  }

  const headers = new Headers(corsHeaders);
  object.writeHttpMetadata(headers);
  if (!headers.get("Content-Type")) {
    headers.set("Content-Type", guessContentType(key));
  }
  headers.set("Accept-Ranges", "bytes");
  headers.set("ETag", object.httpEtag);
  headers.set(
    "Cache-Control",
    isPublic ? "public, max-age=31536000, immutable" : "private, no-store, no-cache"
  );
  if (!isPublic) {
    headers.set("Content-Disposition", "inline");
  }
  for (const [k, v] of Object.entries(extraHeaders)) {
    headers.set(k, v);
  }

  if (object.range && rangeHeader) {
    const offset = object.range.offset || 0;
    const length = object.range.length ?? object.size - offset;
    const end = Math.max(offset, offset + length - 1);
    headers.set("Content-Range", `bytes ${offset}-${end}/${object.size}`);
    headers.set("Content-Length", String(length));
    return new Response(object.body, { status: 206, headers });
  }

  headers.set("Content-Length", String(object.size));
  return new Response(object.body, { status: 200, headers });
}

function buildCorsHeaders(request) {
  const origin = request.headers.get("Origin");
  return {
    "Access-Control-Allow-Origin": origin || "*",
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS, HEAD",
    "Access-Control-Allow-Headers": "Authorization, Content-Type, Range, X-Requested-With",
    "Access-Control-Expose-Headers": "Content-Length, Content-Range, Accept-Ranges, Content-Type, X-Access-Mode, X-Preview-Percent",
    "Vary": "Origin"
  };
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

/* ============================================================================
 * التحقق التشفيري من Firebase ID Token (RS256) وقراءة الصلاحيات من Firestore
 * ========================================================================== */

async function requireFirebaseUser(request) {
  const authHeader = request.headers.get("Authorization") || "";
  const url = new URL(request.url);
  let token = "";

  if (authHeader.startsWith("Bearer ")) {
    token = authHeader.slice(7).trim();
  } else if (url.searchParams.get("token")) {
    token = url.searchParams.get("token").trim();
  }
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
      payload.aud !== FIREBASE_PROJECT_ID ||
      payload.iss !== `https://securetoken.google.com/${FIREBASE_PROJECT_ID}` ||
      !payload.sub ||
      !payload.email ||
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

async function resolveUserRole(user) {
  if (!user) return { isDeveloper: false, isAdmin: false, isStaff: false };

  if (user.email === PRIMARY_DEV_EMAIL) {
    return { isDeveloper: true, isAdmin: true, isStaff: true };
  }
  if (user.email === PRIMARY_ADMIN_EMAIL) {
    return { isDeveloper: false, isAdmin: true, isStaff: true };
  }

  const encEmail = encodeURIComponent(user.email);
  const [devDoc, admDoc, stfDoc] = await Promise.all([
    fetchFirestoreDoc(`dev_accounts/${encEmail}`, user.token),
    fetchFirestoreDoc(`admin_accounts/${encEmail}`, user.token),
    fetchFirestoreDoc(`staff_accounts/${encEmail}`, user.token)
  ]);

  const isDeveloper = Boolean(devDoc && devDoc.active === true);
  const isAdmin = isDeveloper || Boolean(admDoc && admDoc.active === true);
  const isStaff = isAdmin || Boolean(stfDoc && stfDoc.active === true);
  return { isDeveloper, isAdmin, isStaff };
}

async function fetchFirestoreDoc(docPath, idToken) {
  const endpoint = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/(default)/documents/${docPath}`;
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

function guessContentType(name) {
  const low = String(name || "").toLowerCase();
  if (low.endsWith(".pdf")) return "application/pdf";
  if (low.endsWith(".epub")) return "application/epub+zip";
  if (low.endsWith(".png")) return "image/png";
  if (low.endsWith(".webp")) return "image/webp";
  if (low.endsWith(".jpg") || low.endsWith(".jpeg")) return "image/jpeg";
  if (low.endsWith(".svg")) return "image/svg+xml";
  if (low.endsWith(".apk")) return "application/vnd.android.package-archive";
  return "application/octet-stream";
}
