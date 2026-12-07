/**
 * Safaqat Cloud Bridge v2.0
 * Cloudflare Worker + R2 (SAFAQAT_BUCKET) + Firebase Auth & Firestore Verification
 */

const FIREBASE_PROJECT_ID = "safaqat-kitabiya";
const FIREBASE_API_KEY = "AIzaSyAI6_5EC1Z5dRZ0TKAhOv038KrvmjQyogI";

const PRIMARY_DEV_EMAIL = "rawialshamal@gmail.com";
const PRIMARY_ADMIN_EMAIL = "safaqatkitabiya@gmail.com";

const ALLOWED_PUBLIC_FOLDERS = new Set([
  "public/covers",
  "public/avatars",
  "public/brand",
  "public/events",
  "public/bundles",
  "public/accessories",
  "public/apk"
]);

const MAX_SIZES = {
  image: 10 * 1024 * 1024,       // 10 MB للصور والأغلفة والشعارات
  userAvatar: 4 * 1024 * 1024,   // 4 MB لصورة المؤلف أو المستخدم
  book: 150 * 1024 * 1024,       // 150 MB لملفات الكتب PDF/EPUB
  apk: 200 * 1024 * 1024         // 200 MB لملفات تحديث التطبيق APK
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin") || "*";

    // معالجة طلبات CORS المسبقة
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: buildCorsHeaders(origin)
      });
    }

    try {
      const path = decodeURIComponent(url.pathname).replace(/\/+$/, "") || "/";

      // 1. فحص حالة الجسر السحابي والخزنة
      if ((path === "/" || path === "/health") && request.method === "GET") {
        return jsonResponse({
          ok: true,
          service: "safaqat-bridge",
          version: "2.0.0",
          project: env.FIREBASE_PROJECT_ID || FIREBASE_PROJECT_ID,
          bucketConnected: Boolean(env.SAFAQAT_BUCKET),
          timestamp: new Date().toISOString()
        }, 200, origin);
      }

      if (!env.SAFAQAT_BUCKET) {
        return jsonResponse({
          ok: false,
          code: "BUCKET_NOT_BOUND",
          message: "خزنة SAFAQAT_BUCKET غير مربوطة بإعدادات Cloudflare Worker."
        }, 500, origin);
      }

      // 2. تقديم الملفات العامة (أغلفة، شعارات، صور مؤلفين، فعاليات، تحديثات APK)
      if (path.startsWith("/public/") && (request.method === "GET" || request.method === "HEAD")) {
        const key = path.slice(1); // يحافظ على البادئة public/...
        return await serveR2Object(request, env.SAFAQAT_BUCKET, key, origin, true);
      }

      // 3. تقديم الكتب الرقمية المحمية (يتطلب اشتراكاً فعالاً أو صلاحية أو ملكية مؤلف)
      if (path.startsWith("/protected/") && (request.method === "GET" || request.method === "HEAD")) {
        return await handleProtectedDownload(request, env, url, path, origin);
      }

      // 4. رفع الملفات (متحقق بالصلاحيات)
      if (path === "/upload" && request.method === "POST") {
        return await handleUpload(request, env, origin);
      }

      // 5. حذف الملفات (للإدارة والمطور والموظفين المخولين)
      if (path === "/delete" && (request.method === "DELETE" || request.method === "POST")) {
        return await handleDelete(request, env, url, origin);
      }

      // 6. إحصائيات الخزنة (لاستوديو المطور والإدارة)
      if (path === "/admin/stats" && request.method === "GET") {
        return await handleStorageStats(request, env, origin);
      }

      // 7. مستعرض ملفات الخزنة (خاص باستوديو المطور فقط)
      if (path === "/admin/files" && request.method === "GET") {
        return await handleListFiles(request, env, url, origin);
      }

      return jsonResponse({
        ok: false,
        code: "NOT_FOUND",
        message: "المسار المطلوب غير موجود في الجسر السحابي."
      }, 404, origin);

    } catch (err) {
      return jsonResponse({
        ok: false,
        code: "INTERNAL_ERROR",
        message: "حدث خطأ غير متوقع في الجسر السحابي.",
        details: err?.message || String(err)
      }, 500, origin);
    }
  }
};

/* ============================================================================
 * 1. التحقق من هوية Firebase والصلاحيات الثلاثية (مطور / إدارة / موظف)
 * ========================================================================== */

function extractBearerToken(request) {
  const auth = request.headers.get("Authorization") || "";
  if (auth.startsWith("Bearer ")) {
    return auth.slice(7).trim();
  }
  return null;
}

async function verifyFirebaseUser(idToken) {
  if (!idToken) return null;

  const res = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${FIREBASE_API_KEY}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idToken })
    }
  );

  if (!res.ok) return null;
  const data = await res.json();
  const user = data?.users?.[0];
  if (!user || !user.localId || !user.email) return null;

  return {
    uid: user.localId,
    email: user.email.toLowerCase().trim(),
    idToken
  };
}

async function fetchFirestoreDoc(collectionPath, docId, idToken) {
  const safeId = encodeURIComponent(docId);
  const endpoint = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/(default)/documents/${collectionPath}/${safeId}`;

  const res = await fetch(endpoint, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${idToken}`
    }
  });

  if (!res.ok) return null;
  const raw = await res.json();
  return parseFirestoreFields(raw.fields || {});
}

function parseFirestoreFields(fields) {
  const out = {};
  for (const [k, v] of Object.entries(fields)) {
    out[k] = unwrapFirestoreValue(v);
  }
  return out;
}

function unwrapFirestoreValue(val) {
  if (!val || typeof val !== "object") return null;
  if ("stringValue" in val) return val.stringValue;
  if ("booleanValue" in val) return val.booleanValue;
  if ("integerValue" in val) return Number(val.integerValue);
  if ("doubleValue" in val) return Number(val.doubleValue);
  if ("timestampValue" in val) return val.timestampValue;
  if ("nullValue" in val) return null;
  if ("mapValue" in val) return parseFirestoreFields(val.mapValue.fields || {});
  if ("arrayValue" in val) {
    return (val.arrayValue.values || []).map(unwrapFirestoreValue);
  }
  return null;
}

async function resolveUserRole(user) {
  if (!user) return { role: "guest", permissions: {} };

  // المطور الأساسي
  if (user.email === PRIMARY_DEV_EMAIL) {
    return { role: "developer", permissions: { all: true } };
  }

  // التحقق من حسابات المطورين الاحتياطية
  const devDoc = await fetchFirestoreDoc("dev_accounts", user.email, user.idToken);
  if (devDoc && devDoc.active === true) {
    return { role: "developer", permissions: { all: true } };
  }

  // الإدارة الأساسية
  if (user.email === PRIMARY_ADMIN_EMAIL) {
    return { role: "admin", permissions: { all: true } };
  }

  // التحقق من حسابات الإدارة الإضافية
  const adminDoc = await fetchFirestoreDoc("admin_accounts", user.email, user.idToken);
  if (adminDoc && adminDoc.active === true) {
    return { role: "admin", permissions: { all: true } };
  }

  // التحقق من حسابات الموظفين وصلاحياتهم التفصيلية
  const staffDoc = await fetchFirestoreDoc("staff_accounts", user.email, user.idToken);
  if (staffDoc && staffDoc.active === true) {
    return { role: "staff", permissions: staffDoc.permissions || {} };
  }

  return { role: "user", permissions: {} };
}

function hasRolePerm(roleInfo, permName) {
  if (roleInfo.role === "developer" || roleInfo.role === "admin") return true;
  if (roleInfo.role === "staff" && roleInfo.permissions?.[permName] === true) return true;
  return false;
}

function isNotExpired(expiresAt) {
  if (!expiresAt) return true; // اشتراك دائم بدون تاريخ انتهاء
  const ts = typeof expiresAt === "number" ? expiresAt : Date.parse(expiresAt);
  if (Number.isNaN(ts)) return false;
  return ts > Date.now();
}

/* ============================================================================
 * 2. معالجة تحميل الكتب المحمية (Protected Digital Books)
 * ========================================================================== */

async function handleProtectedDownload(request, env, url, path, origin) {
  const token = extractBearerToken(request);
  const user = await verifyFirebaseUser(token);

  if (!user) {
    return jsonResponse({
      ok: false,
      code: "UNAUTHORIZED",
      message: "يرجى تسجيل الدخول للوصول إلى هذا الكتاب."
    }, 401, origin);
  }

  const key = path.replace(/^\/protected\//, "");
  if (!key || !key.startsWith("books/") || key.includes("..")) {
    return jsonResponse({
      ok: false,
      code: "INVALID_KEY",
      message: "مسار الملف غير صالح."
    }, 400, origin);
  }

  const roleInfo = await resolveUserRole(user);
  let allowed = roleInfo.role === "developer" || roleInfo.role === "admin" || roleInfo.role === "staff";

  // التحقق من الاشتراك السحابي عبر البريد الإلكتروني
  if (!allowed) {
    const subDoc = await fetchFirestoreDoc("subscriptions", user.email, user.idToken);
    if (subDoc && subDoc.status === "active" && isNotExpired(subDoc.expiresAt)) {
      allowed = true;
    }
  }

  // التحقق من مجانية الكتاب أو كون المستخدم هو المؤلف المرتبط بالكتاب
  if (!allowed) {
    const bookId = url.searchParams.get("bookId") || inferBookIdFromKey(key);
    if (bookId) {
      const bookDoc = await fetchFirestoreDoc("books", bookId, user.idToken);
      if (bookDoc) {
        if (bookDoc.isFree === true) {
          allowed = true;
        } else if (
          typeof bookDoc.authorEmail === "string" &&
          bookDoc.authorEmail.toLowerCase().trim() === user.email
        ) {
          allowed = true;
        }
      }
    }
  }

  if (!allowed) {
    return jsonResponse({
      ok: false,
      code: "SUBSCRIPTION_REQUIRED",
      message: "يتطلب فتح هذا الكتاب اشتراكاً فعالاً في المنصة."
    }, 403, origin);
  }

  return await serveR2Object(request, env.SAFAQAT_BUCKET, key, origin, false);
}

function inferBookIdFromKey(key) {
  // يدعم النمط: books/{bookId}/filename.pdf
  const parts = key.split("/");
  if (parts.length >= 3 && parts[0] === "books") {
    return parts[1];
  }
  return null;
}

/* ============================================================================
 * 3. معالجة رفع الملفات (Upload)
 * ========================================================================== */

async function handleUpload(request, env, origin) {
  const token = extractBearerToken(request);
  const user = await verifyFirebaseUser(token);

  if (!user) {
    return jsonResponse({
      ok: false,
      code: "UNAUTHORIZED",
      message: "يجب تسجيل الدخول لرفع الملفات."
    }, 401, origin);
  }

  const roleInfo = await resolveUserRole(user);
  const contentTypeHeader = request.headers.get("Content-Type") || "";

  let fileData = null;
  let fileName = "";
  let fileType = "application/octet-stream";
  let fileSize = 0;
  let folder = "";
  let bookId = "";

  if (contentTypeHeader.includes("multipart/form-data")) {
    const form = await request.formData();
    const file = form.get("file");
    folder = String(form.get("folder") || "").trim().replace(/^\/+|\/+$/g, "");
    bookId = String(form.get("bookId") || "").trim();

    if (!file || typeof file === "string") {
      return jsonResponse({
        ok: false,
        code: "NO_FILE",
        message: "لم يتم إرفاق أي ملف للرفع."
      }, 400, origin);
    }

    fileName = file.name || "file";
    fileType = file.type || guessMimeType(fileName);
    fileSize = file.size;
    fileData = await file.arrayBuffer();
  } else {
    folder = (request.headers.get("X-Folder") || "").trim().replace(/^\/+|\/+$/g, "");
    fileName = decodeURIComponent(request.headers.get("X-File-Name") || "file");
    bookId = (request.headers.get("X-Book-Id") || "").trim();
    fileType = contentTypeHeader || guessMimeType(fileName);
    fileData = await request.arrayBuffer();
    fileSize = fileData.byteLength;
  }

  if (!fileSize || fileSize <= 0) {
    return jsonResponse({
      ok: false,
      code: "EMPTY_FILE",
      message: "الملف المرفق فارغ."
    }, 400, origin);
  }

  // التحقق من الصلاحيات حسب المجلد المستهدف
  const cleanName = sanitizeFileName(fileName);
  const timestamp = Date.now();
  let targetKey = "";
  let isPublic = true;

  if (folder === "books") {
    if (!hasRolePerm(roleInfo, "books")) {
      return forbiddenResponse(origin, "ليس لديك صلاحية رفع الكتب الرقمية.");
    }
    if (fileSize > MAX_SIZES.book) {
      return sizeExceededResponse(origin, "150 ميجابايت");
    }
    const ext = getExtension(cleanName);
    if (!["pdf", "epub"].includes(ext)) {
      return jsonResponse({
        ok: false,
        code: "INVALID_BOOK_FORMAT",
        message: "صيغ الكتب المدعومة هي PDF و EPUB فقط."
      }, 400, origin);
    }
    const safeBookId = sanitizeSegment(bookId || `book_${timestamp}`);
    targetKey = `books/${safeBookId}/${timestamp}_${cleanName}`;
    isPublic = false;

  } else if (folder === "public/apk") {
    if (roleInfo.role !== "developer") {
      return forbiddenResponse(origin, "رفع تحديثات التطبيق (APK) حصري لاستوديو المطور.");
    }
    if (fileSize > MAX_SIZES.apk) {
      return sizeExceededResponse(origin, "200 ميجابايت");
    }
    if (getExtension(cleanName) !== "apk") {
      return jsonResponse({
        ok: false,
        code: "INVALID_APK",
        message: "يُسمح برفع ملفات بصيغة APK فقط في هذا القسم."
      }, 400, origin);
    }
    targetKey = `public/apk/${timestamp}_${cleanName}`;
    fileType = "application/vnd.android.package-archive";

  } else if (folder === "public/avatars") {
    // مسموح للإدارة/الموظفين أو لأي مؤلف/مستخدم بتحديث صورته الشخصية فقط
    const isPrivileged = hasRolePerm(roleInfo, "authors") || hasRolePerm(roleInfo, "books");
    if (!isPrivileged && fileSize > MAX_SIZES.userAvatar) {
      return sizeExceededResponse(origin, "4 ميجابايت");
    }
    if (!isValidImage(cleanName, fileType)) {
      return jsonResponse({
        ok: false,
        code: "INVALID_IMAGE",
        message: "يرجى رفع صورة صالحة (JPG, PNG, WEBP, SVG)."
      }, 400, origin);
    }
    const ownerPrefix = isPrivileged ? "staff" : sanitizeSegment(user.uid);
    targetKey = `public/avatars/${ownerPrefix}_${timestamp}_${cleanName}`;

  } else if (ALLOWED_PUBLIC_FOLDERS.has(folder)) {
    const canUploadPublic =
      hasRolePerm(roleInfo, "books") ||
      hasRolePerm(roleInfo, "events") ||
      hasRolePerm(roleInfo, "coupons") ||
      hasRolePerm(roleInfo, "authors");

    if (!canUploadPublic) {
      return forbiddenResponse(origin, "ليس لديك صلاحية رفع الملفات العامة.");
    }
    if (fileSize > MAX_SIZES.image) {
      return sizeExceededResponse(origin, "10 ميجابايت");
    }
    if (!isValidImage(cleanName, fileType)) {
      return jsonResponse({
        ok: false,
        code: "INVALID_IMAGE",
        message: "يرجى رفع صورة صالحة (JPG, PNG, WEBP, SVG)."
      }, 400, origin);
    }
    targetKey = `${folder}/${timestamp}_${cleanName}`;

  } else {
    return jsonResponse({
      ok: false,
      code: "INVALID_FOLDER",
      message: "المجلد المستهدف غير مدعوم."
    }, 400, origin);
  }

  await env.SAFAQAT_BUCKET.put(targetKey, fileData, {
    httpMetadata: {
      contentType: fileType
    },
    customMetadata: {
      uploadedBy: user.email,
      uploadedAt: new Date().toISOString(),
      originalName: cleanName
    }
  });

  const baseUrl = new URL(request.url).origin;
  const accessUrl = isPublic
    ? `${baseUrl}/${targetKey}`
    : `${baseUrl}/protected/${targetKey}`;

  return jsonResponse({
    ok: true,
    key: targetKey,
    url: accessUrl,
    isPublic,
    size: fileSize,
    contentType: fileType
  }, 201, origin);
}

/* ============================================================================
 * 4. حذف الملفات، الإحصائيات، ومستعرض الخزنة
 * ========================================================================== */

async function handleDelete(request, env, url, origin) {
  const token = extractBearerToken(request);
  const user = await verifyFirebaseUser(token);
  if (!user) return jsonResponse({ ok: false, message: "غير مصرح." }, 401, origin);

  const roleInfo = await resolveUserRole(user);

  let key = url.searchParams.get("key") || "";
  if (!key && request.method === "POST") {
    try {
      const body = await request.json();
      key = String(body?.key || "").trim();
    } catch (_) {}
  }

  key = key.replace(/^\/+/, "");
  if (!key || key.includes("..")) {
    return jsonResponse({ ok: false, message: "مفتاح الملف غير صالح." }, 400, origin);
  }

  if (key.startsWith("public/apk/") && roleInfo.role !== "developer") {
    return forbiddenResponse(origin, "حذف ملفات تحديث التطبيق حصري للمطور.");
  }

  const canDelete =
    roleInfo.role === "developer" ||
    roleInfo.role === "admin" ||
    hasRolePerm(roleInfo, "books") ||
    hasRolePerm(roleInfo, "events");

  if (!canDelete) {
    return forbiddenResponse(origin, "ليس لديك صلاحية حذف الملفات.");
  }

  await env.SAFAQAT_BUCKET.delete(key);
  return jsonResponse({ ok: true, deletedKey: key }, 200, origin);
}

async function handleStorageStats(request, env, origin) {
  const token = extractBearerToken(request);
  const user = await verifyFirebaseUser(token);
  if (!user) return jsonResponse({ ok: false, message: "غير مصرح." }, 401, origin);

  const roleInfo = await resolveUserRole(user);
  if (roleInfo.role !== "developer" && roleInfo.role !== "admin") {
    return forbiddenResponse(origin, "عرض إحصائيات الخزنة متاح للمطور والإدارة فقط.");
  }

  const stats = {
    totalFiles: 0,
    totalBytes: 0,
    breakdown: {
      books: { files: 0, bytes: 0 },
      public: { files: 0, bytes: 0 },
      apk: { files: 0, bytes: 0 },
      other: { files: 0, bytes: 0 }
    }
  };

  let cursor = undefined;
  let guard = 0;
  do {
    const listed = await env.SAFAQAT_BUCKET.list({ cursor, limit: 1000 });
    for (const obj of listed.objects) {
      stats.totalFiles += 1;
      stats.totalBytes += obj.size;

      if (obj.key.startsWith("books/")) {
        stats.breakdown.books.files += 1;
        stats.breakdown.books.bytes += obj.size;
      } else if (obj.key.startsWith("public/apk/")) {
        stats.breakdown.apk.files += 1;
        stats.breakdown.apk.bytes += obj.size;
      } else if (obj.key.startsWith("public/")) {
        stats.breakdown.public.files += 1;
        stats.breakdown.public.bytes += obj.size;
      } else {
        stats.breakdown.other.files += 1;
        stats.breakdown.other.bytes += obj.size;
      }
    }
    cursor = listed.truncated ? listed.cursor : undefined;
    guard += 1;
  } while (cursor && guard < 20);

  return jsonResponse({ ok: true, stats }, 200, origin);
}

async function handleListFiles(request, env, url, origin) {
  const token = extractBearerToken(request);
  const user = await verifyFirebaseUser(token);
  if (!user) return jsonResponse({ ok: false, message: "غير مصرح." }, 401, origin);

  const roleInfo = await resolveUserRole(user);
  if (roleInfo.role !== "developer") {
    return forbiddenResponse(origin, "مستعرض الخزنة حصري لاستوديو المطور.");
  }

  const prefix = url.searchParams.get("prefix") || "";
  const cursor = url.searchParams.get("cursor") || undefined;
  const limit = Math.min(Number(url.searchParams.get("limit") || 100), 500);

  const listed = await env.SAFAQAT_BUCKET.list({ prefix, cursor, limit });

  return jsonResponse({
    ok: true,
    truncated: listed.truncated,
    cursor: listed.cursor || null,
    files: listed.objects.map((o) => ({
      key: o.key,
      size: o.size,
      uploaded: o.uploaded,
      etag: o.httpEtag
    }))
  }, 200, origin);
}

/* ============================================================================
 * 5. تقديم الملفات من R2 مع دعم Range Requests (مهم للإنترنت الضعيف و PDF)
 * ========================================================================== */

async function serveR2Object(request, bucket, key, origin, isPublic) {
  const rangeHeader = request.headers.get("Range");

  // استعلام مبدئي للرأس للتحقق من الحجم
  if (request.method === "HEAD") {
    const head = await bucket.head(key);
    if (!head) {
      return jsonResponse({ ok: false, message: "الملف غير موجود." }, 404, origin);
    }
    const headers = buildObjectHeaders(head, origin, isPublic, key);
    return new Response(null, { status: 200, headers });
  }

  let object = null;
  let status = 200;
  let contentRange = null;

  if (rangeHeader && rangeHeader.startsWith("bytes=")) {
    const head = await bucket.head(key);
    if (!head) {
      return jsonResponse({ ok: false, message: "الملف غير موجود." }, 404, origin);
    }

    const totalSize = head.size;
    const [startStr, endStr] = rangeHeader.replace("bytes=", "").split("-");
    const start = startStr ? parseInt(startStr, 10) : 0;
    const end = endStr ? Math.min(parseInt(endStr, 10), totalSize - 1) : totalSize - 1;

    if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= totalSize) {
      return new Response(null, {
        status: 416,
        headers: {
          ...buildCorsHeaders(origin),
          "Content-Range": `bytes */${totalSize}`
        }
      });
    }

    const length = end - start + 1;
    object = await bucket.get(key, { range: { offset: start, length } });
    status = 206;
    contentRange = `bytes ${start}-${end}/${totalSize}`;
  } else {
    object = await bucket.get(key);
  }

  if (!object) {
    return jsonResponse({ ok: false, message: "الملف غير موجود." }, 404, origin);
  }

  const headers = buildObjectHeaders(object, origin, isPublic, key);
  if (contentRange) {
    headers.set("Content-Range", contentRange);
  }

  return new Response(object.body, { status, headers });
}

function buildObjectHeaders(obj, origin, isPublic, key) {
  const headers = new Headers(buildCorsHeaders(origin));
  const contentType = obj.httpMetadata?.contentType || guessMimeType(key);

  headers.set("Content-Type", contentType);
  headers.set("Accept-Ranges", "bytes");
  headers.set("X-Content-Type-Options", "nosniff");

  if (obj.httpEtag) {
    headers.set("ETag", obj.httpEtag);
  }

  if (isPublic) {
    headers.set("Cache-Control", "public, max-age=31536000, immutable");
    if (key.endsWith(".apk")) {
      const fileName = key.split("/").pop() || "safaqat-update.apk";
      headers.set("Content-Disposition", `attachment; filename="${fileName}"`);
      headers.set("Cache-Control", "public, max-age=3600");
    }
  } else {
    headers.set("Cache-Control", "private, no-store, no-cache, must-revalidate");
    headers.set("Content-Disposition", "inline");
    headers.set("X-Safaqat-Protected", "true");
  }

  return headers;
}

/* ============================================================================
 * 6. أدوات مساعدة عامة
 * ========================================================================== */

function buildCorsHeaders(origin) {
  return {
    "Access-Control-Allow-Origin": origin || "*",
    "Access-Control-Allow-Methods": "GET, HEAD, POST, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, Range, X-File-Name, X-Folder, X-Book-Id",
    "Access-Control-Expose-Headers": "Content-Length, Content-Range, Accept-Ranges, ETag, X-Safaqat-Protected",
    "Access-Control-Max-Age": "86400"
  };
}

function jsonResponse(payload, status = 200, origin = "*") {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      ...buildCorsHeaders(origin),
      "Content-Type": "application/json; charset=utf-8"
    }
  });
}

function forbiddenResponse(origin, message) {
  return jsonResponse({ ok: false, code: "FORBIDDEN", message }, 403, origin);
}

function sizeExceededResponse(origin, maxLabel) {
  return jsonResponse({
    ok: false,
    code: "FILE_TOO_LARGE",
    message: `حجم الملف يتجاوز الحد الأقصى المسموح به (${maxLabel}).`
  }, 413, origin);
}

function sanitizeFileName(name) {
  const base = String(name || "file").split(/[\\/]/).pop();
  return base
    .replace(/[^a-zA-Z0-9._-]/g, "_")
    .replace(/_+/g, "_")
    .slice(0, 100) || "file.bin";
}

function sanitizeSegment(seg) {
  return String(seg || "item").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64) || "item";
}

function getExtension(name) {
  const parts = String(name).toLowerCase().split(".");
  return parts.length > 1 ? parts.pop() : "";
}

function isValidImage(fileName, mime) {
  const ext = getExtension(fileName);
  const allowedExt = ["jpg", "jpeg", "png", "webp", "svg", "gif", "avif"];
  return allowedExt.includes(ext) || String(mime).startsWith("image/");
}

function guessMimeType(key) {
  const ext = getExtension(key);
  const map = {
    pdf: "application/pdf",
    epub: "application/epub+zip",
    apk: "application/vnd.android.package-archive",
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    webp: "image/webp",
    svg: "image/svg+xml",
    gif: "image/gif",
    avif: "image/avif"
  };
  return map[ext] || "application/octet-stream";
}
