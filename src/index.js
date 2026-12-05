/* ==========================================================================
   دار صفقات كتابية — الجسر السحابي السيادي المحدّث (safaqat-bridge)
   Cloudflare Worker + R2 + Firebase Auth & Firestore REST
   - دعم كامل لقراء تطبيق «ص» (saad-app01) وقراء «صفقات كتابية» (safaqat-kitabiya)
   - معالجة ذكية لمسار القراءة (/read) سواء ورد معرّف الكتاب أو مسار R2 (books/...)
   - التحقق الآلي من اشتراكات «ص» الموحدة أو اشتراكات دار صفقات كتابية
   - دعم مجلدات الباقات (bundles) والمخطوطات (manuscripts) مع منع أرشفتها في محركات البحث
   - توليد خريطة الموقع الحية (sitemap.xml) لمحركات بحث جوجل
   ========================================================================== */

const DEFAULT_PROJECT_ID = "safaqat-kitabiya";
const DEFAULT_API_KEY = "AIzaSyAI6_5EC1Z5dRZ0TKAhOv038KrvmjQyogI";
const DEFAULT_SITE_URL = "https://safaqatkitabiya.com";

// بيانات مشروع تطبيق القراءة «ص» للتحقق من هوية واشتراكات القراء القادمين منه
const DEFAULT_SAAD_PROJECT_ID = "saad-app01";
const DEFAULT_SAAD_API_KEY = "AIzaSyDb6xRfUCCyU5fsV-_uKrZF6Xnxsaw7dSg";

const FALLBACK_SYSADMINS = [
  "a1hmedrashad@gmail.com",
  "rawialshamal@gmail.com"
];
const FALLBACK_OWNER_EMAIL = "safaqatkitabiya@gmail.com";

const ALLOWED_FOLDERS = new Set([
  "covers",
  "authors",
  "events",
  "bookstores",
  "branding",
  "bundles",
  "previews",
  "books",
  "manuscripts",
  "receipts",
  "general"
]);

/* ==========================================================================
   1. أدوات مساعدة + ترويسات CORS المرنة
   ========================================================================== */

function getCorsHeaders(request) {
  const origin = request.headers.get("Origin") || "*";
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Expose-Headers": "Content-Type, Content-Length, X-Book-Format",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin"
  };
}

function jsonResponse(request, data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...getCorsHeaders(request)
    }
  });
}

function normalizeEmail(email) {
  return String(email || "").trim().toLowerCase();
}

function getBucket(env) {
  return env.SAFAQAT_BUCKET || env.BUCKET || env.R2_BUCKET || null;
}

function getFirebaseConfig(env) {
  return {
    projectId: env.FIREBASE_PROJECT_ID || DEFAULT_PROJECT_ID,
    apiKey: env.FIREBASE_API_KEY || DEFAULT_API_KEY
  };
}

function getSaadFirebaseConfig(env) {
  return {
    projectId: env.SAAD_PROJECT_ID || DEFAULT_SAAD_PROJECT_ID,
    apiKey: env.SAAD_API_KEY || DEFAULT_SAAD_API_KEY
  };
}

function sanitizeFileName(name) {
  const raw = String(name || "file").trim();
  const dotIdx = raw.lastIndexOf(".");
  const ext = dotIdx > 0 ? raw.slice(dotIdx).toLowerCase().replace(/[^a-z0-9.]/g, "") : "";
  const base = (dotIdx > 0 ? raw.slice(0, dotIdx) : raw)
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48) || "asset";
  return `${base}${ext}`;
}

function guessContentType(key, fallback = "application/octet-stream") {
  const lower = String(key || "").toLowerCase();
  if (lower.endsWith(".epub")) return "application/epub+zip";
  if (lower.endsWith(".pdf")) return "application/pdf";
  if (lower.endsWith(".doc")) return "application/msword";
  if (lower.endsWith(".docx")) return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".svg")) return "image/svg+xml";
  if (lower.endsWith(".ico")) return "image/x-icon";
  return fallback;
}

/* ==========================================================================
   2. تحويل مستندات Firestore REST إلى كائنات JavaScript عادية
   ========================================================================== */

function parseFirestoreValue(val) {
  if (!val || typeof val !== "object") return null;
  if ("stringValue" in val) return val.stringValue;
  if ("booleanValue" in val) return Boolean(val.booleanValue);
  if ("integerValue" in val) return Number(val.integerValue);
  if ("doubleValue" in val) return Number(val.doubleValue);
  if ("timestampValue" in val) return val.timestampValue;
  if ("nullValue" in val) return null;
  if ("arrayValue" in val) {
    return (val.arrayValue.values || []).map(parseFirestoreValue);
  }
  if ("mapValue" in val) {
    return parseFirestoreFields(val.mapValue.fields || {});
  }
  return null;
}

function parseFirestoreFields(fields = {}) {
  const out = {};
  for (const [k, v] of Object.entries(fields)) {
    out[k] = parseFirestoreValue(v);
  }
  return out;
}

async function fetchFirestoreDocByProject(projectId, docPath, idToken = "") {
  const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/${docPath}`;
  const headers = {};
  if (idToken) headers["Authorization"] = `Bearer ${idToken}`;

  const res = await fetch(url, { headers });
  if (!res.ok) return null;

  const json = await res.json().catch(() => null);
  if (!json || !json.fields) return null;
  const id = String(json.name || "").split("/").pop();
  return { id, ...parseFirestoreFields(json.fields) };
}

async function fetchFirestoreDoc(env, docPath, idToken = "") {
  const { projectId } = getFirebaseConfig(env);
  return fetchFirestoreDocByProject(projectId, docPath, idToken);
}

async function fetchFirestoreCollectionByProject(projectId, collectionName, idToken = "") {
  const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/${collectionName}?pageSize=300`;
  const headers = {};
  if (idToken) headers["Authorization"] = `Bearer ${idToken}`;

  const res = await fetch(url, { headers });
  if (!res.ok) return [];
  const json = await res.json().catch(() => ({}));
  return (json.documents || []).map((doc) => ({
    id: String(doc.name || "").split("/").pop(),
    ...parseFirestoreFields(doc.fields || {})
  }));
}

async function fetchFirestoreCollection(env, collectionName) {
  const { projectId } = getFirebaseConfig(env);
  return fetchFirestoreCollectionByProject(projectId, collectionName);
}

async function queryFirestoreByField(projectId, collectionName, fieldPath, stringValue, idToken = "") {
  const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents:runQuery`;
  const headers = { "Content-Type": "application/json" };
  if (idToken) headers["Authorization"] = `Bearer ${idToken}`;

  const res = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: collectionName }],
        where: {
          fieldFilter: {
            field: { fieldPath },
            op: "EQUAL",
            value: { stringValue }
          }
        }
      }
    })
  });

  if (!res.ok) return [];
  const rows = await res.json().catch(() => []);
  if (!Array.isArray(rows)) return [];

  return rows
    .filter((row) => row && row.document && row.document.fields)
    .map((row) => ({
      id: String(row.document.name || "").split("/").pop(),
      ...parseFirestoreFields(row.document.fields)
    }));
}

/* ==========================================================================
   3. التحقق من هوية المستخدم وصلاحياته (صفقات كتابية + تطبيق «ص»)
   ========================================================================== */

function extractBearerToken(request) {
  const auth = request.headers.get("Authorization") || "";
  if (auth.startsWith("Bearer ")) return auth.slice(7).trim();
  return "";
}

async function lookupFirebaseToken(apiKey, idToken, source) {
  if (!idToken || !apiKey) return null;
  const res = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${apiKey}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ idToken })
  });
  if (!res.ok) return null;
  const data = await res.json().catch(() => null);
  const user = data?.users?.[0];
  if (!user || !user.email) return null;

  return {
    uid: user.localId,
    email: normalizeEmail(user.email),
    emailVerified: Boolean(user.emailVerified),
    displayName: user.displayName || "",
    source
  };
}

async function verifyFirebaseUser(env, idToken) {
  const { apiKey } = getFirebaseConfig(env);
  return lookupFirebaseToken(apiKey, idToken, "safaqat");
}

async function verifyAnyReaderUser(env, idToken) {
  if (!idToken) return null;
  const safaqatUser = await verifyFirebaseUser(env, idToken);
  if (safaqatUser) return safaqatUser;

  const { apiKey: saadApiKey } = getSaadFirebaseConfig(env);
  return lookupFirebaseToken(saadApiKey, idToken, "saad");
}

async function resolveAdminOrStaff(env, user, idToken) {
  if (!user || !user.email) return { role: "guest", perms: [] };
  const email = user.email;

  const envSysadmins = String(env.SYSADMIN_EMAILS || "")
    .split(/[,،\s]+/)
    .map(normalizeEmail)
    .filter(Boolean);

  const envOwner = normalizeEmail(env.OWNER_EMAIL || FALLBACK_OWNER_EMAIL);
  const staticSysadmins = new Set([...FALLBACK_SYSADMINS, ...envSysadmins]);

  if (staticSysadmins.has(email)) {
    return { role: "sysadmin", perms: ["all"] };
  }

  // إذا كان الرمز صادراً من مشروع صفقات كتابية نفحص صلاحيات الدار والموظفين
  if (user.source === "safaqat") {
    const accessDoc = await fetchFirestoreDoc(env, "settings/access", idToken);
    if (accessDoc) {
      const dbSysadmins = [
        ...(Array.isArray(accessDoc.sysadminEmails) ? accessDoc.sysadminEmails : []),
        ...(Array.isArray(accessDoc.sysadmins) ? accessDoc.sysadmins : [])
      ].map(normalizeEmail);

      if (dbSysadmins.includes(email)) {
        return { role: "sysadmin", perms: ["all"] };
      }
      const dbOwner = normalizeEmail(accessDoc.ownerEmail || envOwner);
      if (email === dbOwner) {
        return { role: "owner", perms: ["owner"] };
      }
    } else if (email === envOwner) {
      return { role: "owner", perms: ["owner"] };
    }

    const staffDoc = await fetchFirestoreDoc(env, `staff/${encodeURIComponent(email)}`, idToken);
    if (staffDoc && staffDoc.active !== false) {
      return {
        role: "staff",
        perms: Array.isArray(staffDoc.perms) ? staffDoc.perms : []
      };
    }
  } else if (user.source === "saad") {
    if (email === envOwner) return { role: "owner", perms: ["owner"] };
    const { projectId: saadProjectId } = getSaadFirebaseConfig(env);
    const saadAccess = await fetchFirestoreDocByProject(saadProjectId, "settings/access", idToken);
    const backups = Array.isArray(saadAccess?.backupAdmins)
      ? saadAccess.backupAdmins.map(normalizeEmail)
      : [];
    if (backups.includes(email)) {
      return { role: "sysadmin", perms: ["all"] };
    }
  }

  return { role: "reader", perms: [] };
}

function canUploadToFolder(roleInfo, folder) {
  if (roleInfo.role === "sysadmin" || roleInfo.role === "owner") return true;
  if (roleInfo.role === "staff") {
    if (folder === "branding") return false;
    return true;
  }
  // القراء والكتّاب المسجلون يحق لهم رفع صور الإيصالات أو ملفات المخطوطات فقط
  return roleInfo.role === "reader" && (folder === "receipts" || folder === "manuscripts");
}

function isSubscriptionActive(sub) {
  if (!sub || sub.active !== true) return false;
  if (sub.lifetime === true) return true;
  if (!sub.expiresAt) return false;
  const expMs = Date.parse(sub.expiresAt);
  return !Number.isNaN(expMs) && expMs > Date.now();
}

/* ==========================================================================
   4. مسار الرفع (/upload) والحذف (/delete) وعرض الملفات العامة (/files/)
   ========================================================================== */

async function handleUpload(request, env) {
  const bucket = getBucket(env);
  if (!bucket) return jsonResponse(request, { ok: false, error: "حاوية التخزين R2 غير مربوطة." }, 500);

  const idToken = extractBearerToken(request);
  const user = await verifyFirebaseUser(env, idToken);
  if (!user) return jsonResponse(request, { ok: false, error: "يرجى تسجيل الدخول أولاً." }, 401);

  const roleInfo = await resolveAdminOrStaff(env, user, idToken);

  const formData = await request.formData().catch(() => null);
  if (!formData) return jsonResponse(request, { ok: false, error: "بيانات الرفع غير صالحة." }, 400);

  const file = formData.get("file");
  if (!file || typeof file.arrayBuffer !== "function") {
    return jsonResponse(request, { ok: false, error: "لم يتم إرفاق أي ملف." }, 400);
  }

  const rawFolder = String(formData.get("folder") || "general").trim().toLowerCase();
  const folder = ALLOWED_FOLDERS.has(rawFolder) ? rawFolder : "general";

  if (!canUploadToFolder(roleInfo, folder)) {
    return jsonResponse(request, { ok: false, error: "لا تملك صلاحية الرفع في هذا المجلد." }, 403);
  }

  // حد أقصى 80 ميجابايت للكتب والعينات والمخطوطات و 12 ميجابايت للصور والإيصالات
  const maxBytes = (folder === "books" || folder === "previews" || folder === "manuscripts")
    ? 80 * 1024 * 1024
    : 12 * 1024 * 1024;
  if (file.size > maxBytes) {
    return jsonResponse(request, { ok: false, error: "حجم الملف يتجاوز الحد المسموح به." }, 413);
  }

  const safeName = sanitizeFileName(file.name);
  const rand = Math.random().toString(36).slice(2, 8);
  const key = `${folder}/${Date.now()}-${rand}-${safeName}`;
  const contentType = file.type || guessContentType(safeName);

  await bucket.put(key, await file.arrayBuffer(), {
    httpMetadata: { contentType },
    customMetadata: { uploadedBy: user.email, folder }
  });

  // ملفات الكتب الرقمية (books/) محمية ولا تُمنح رابطاً عاماً مباشراً
  let publicUrl = "";
  if (folder !== "books") {
    const r2PublicBase = String(env.R2_PUBLIC_URL || "").replace(/\/+$/, "");
    const workerOrigin = new URL(request.url).origin;
    publicUrl = r2PublicBase ? `${r2PublicBase}/${key}` : `${workerOrigin}/files/${key}`;
  }

  return jsonResponse(request, {
    ok: true,
    key,
    url: publicUrl,
    contentType,
    size: file.size
  });
}

async function handleDelete(request, env) {
  const bucket = getBucket(env);
  if (!bucket) return jsonResponse(request, { ok: false, error: "حاوية التخزين R2 غير مربوطة." }, 500);

  const idToken = extractBearerToken(request);
  const user = await verifyFirebaseUser(env, idToken);
  if (!user) return jsonResponse(request, { ok: false, error: "غير مصرح." }, 401);

  const roleInfo = await resolveAdminOrStaff(env, user, idToken);
  if (!["sysadmin", "owner", "staff"].includes(roleInfo.role)) {
    return jsonResponse(request, { ok: false, error: "صلاحية الحذف مقتصرة على فريق الإدارة." }, 403);
  }

  const body = await request.json().catch(() => ({}));
  const key = String(body.key || "").trim().replace(/^\/+/, "");
  if (!key) return jsonResponse(request, { ok: false, error: "مفتاح الملف مطلوب." }, 400);

  await bucket.delete(key);
  return jsonResponse(request, { ok: true, deleted: key });
}

async function handlePublicFile(request, env, pathname) {
  const bucket = getBucket(env);
  if (!bucket) return new Response("Storage not configured", { status: 500, headers: getCorsHeaders(request) });

  const key = decodeURIComponent(pathname.replace(/^\/files\//, "")).replace(/^\/+/, "");
  // حماية صارمة: منع فتح الكتب الرقمية المحمية عبر الرابط العام نهائياً
  if (!key || key.startsWith("books/") || key.includes("..")) {
    return jsonResponse(request, { ok: false, error: "الوصول المباشر لهذا الملف محمي." }, 403);
  }

  const obj = await bucket.get(key);
  if (!obj) return new Response("Not Found", { status: 404, headers: getCorsHeaders(request) });

  const headers = new Headers(getCorsHeaders(request));
  obj.writeHttpMetadata(headers);
  if (!headers.get("Content-Type")) headers.set("Content-Type", guessContentType(key));

  // المخطوطات والإيصالات لا تُفهرس في محركات البحث ولا تُخزن مؤقتاً بشكل عام
  if (key.startsWith("manuscripts/") || key.startsWith("receipts/")) {
    headers.set("Cache-Control", "private, no-store");
    headers.set("X-Robots-Tag", "noindex, nofollow");
  } else {
    headers.set("Cache-Control", "public, max-age=31536000, immutable");
  }
  headers.set("ETag", obj.httpEtag);

  return new Response(obj.body, { status: 200, headers });
}

/* ==========================================================================
   5. بوابة القراءة المحمية (/read) — متوافقة مع «ص» و«صفقات كتابية»
   ========================================================================== */

async function resolveProductForRead(env, rawBookId) {
  const cleanId = String(rawBookId || "").trim();
  if (!cleanId) return null;

  // 1) إذا كان المعرّف هو مسار ملف في R2 مثل books/... (المزامَن حالياً)
  if (cleanId.startsWith("books/")) {
    const { projectId } = getFirebaseConfig(env);
    const matched = await queryFirestoreByField(projectId, "products", "epubKey", cleanId);
    if (matched.length > 0) return matched[0];

    const allProducts = await fetchFirestoreCollection(env, "products");
    return allProducts.find((p) => String(p.epubKey || "").trim() === cleanId) || null;
  }

  // 2) البحث المباشر بمعرّف المستند في مجموعة products
  const direct = await fetchFirestoreDoc(env, `products/${encodeURIComponent(cleanId)}`);
  if (direct) return direct;

  // 3) في حال ورد المعرّف مسبوقاً ببادئة الشريك (partnerId_productId)
  const underscoreIdx = cleanId.indexOf("_");
  if (underscoreIdx > 0 && underscoreIdx < cleanId.length - 1) {
    const strippedId = cleanId.slice(underscoreIdx + 1);
    const byStripped = await fetchFirestoreDoc(env, `products/${encodeURIComponent(strippedId)}`);
    if (byStripped) return byStripped;
  }

  return null;
}

async function hasActiveSaadSubscription(env, user, idToken, workerOrigin, product) {
  const { projectId: saadProjectId } = getSaadFirebaseConfig(env);

  // جلب اشتراكات هذا القارئ من مشروع «ص» باستخدام بطاقة هويته
  const [userSubs, partners] = await Promise.all([
    queryFirestoreByField(saadProjectId, "subscriptions", "email", user.email, idToken),
    fetchFirestoreCollectionByProject(saadProjectId, "partners")
  ]);

  if (!userSubs.length) return false;

  // تحديد معرّف (أو معرّفات) دار صفقات كتابية في تطبيق «ص» عبر تطابق رابط الجسر
  const normOrigin = workerOrigin.replace(/\/+$/, "").toLowerCase();
  const matchedPartnerIds = new Set();
  if (env.SAAD_PARTNER_ID) matchedPartnerIds.add(String(env.SAAD_PARTNER_ID).trim());

  partners.forEach((p) => {
    const bUrl = String(p.bridgeUrl || "").replace(/\/+$/, "").toLowerCase();
    if (bUrl && bUrl === normOrigin) matchedPartnerIds.add(p.id);
  });

  const targetBookIds = new Set([product.id]);
  matchedPartnerIds.forEach((pid) => targetBookIds.add(`${pid}_${product.id}`));

  return userSubs.some((sub) => {
    if (!isSubscriptionActive(sub)) return false;
    if (sub.scope === "all") return true;
    if (sub.partnerId && matchedPartnerIds.has(sub.partnerId)) return true;
    if (Array.isArray(sub.ownedBookIds) && sub.ownedBookIds.some((bid) => targetBookIds.has(bid))) {
      return true;
    }
    return false;
  });
}

async function handleProtectedRead(request, env, url) {
  const bucket = getBucket(env);
  if (!bucket) return jsonResponse(request, { ok: false, error: "حاوية التخزين R2 غير مربوطة." }, 500);

  const pathPart = url.pathname.replace(/^\/read\/?/, "").trim();
  const rawBookId = decodeURIComponent(url.searchParams.get("bookId") || pathPart || "").trim();
  if (!rawBookId) {
    return jsonResponse(request, { ok: false, error: "معرّف الكتاب مطلوب." }, 400);
  }

  // 1. جلب بيانات الكتاب من Firestore (يدعم معرّف الكتاب أو مسار books/... مباشرة)
  const product = await resolveProductForRead(env, rawBookId);
  if (!product || product.trashed === true || product.published === false) {
    return jsonResponse(request, { ok: false, error: "هذا الكتاب غير متوفر حالياً." }, 404);
  }

  const epubKey = String(product.epubKey || "").trim();
  if (!epubKey) {
    return jsonResponse(request, { ok: false, error: "لم يُرفع ملف رقمي لهذا الكتاب بعد." }, 404);
  }

  // 2. التحقق من صلاحية الوصول (مجاني للجميع | الإدارة | المؤلف | اشتراك نشط في صفقات أو ص)
  let authorized = product.freeRead === true;

  if (!authorized) {
    const idToken = extractBearerToken(request);
    const user = await verifyAnyReaderUser(env, idToken);
    if (!user) {
      return jsonResponse(request, {
        ok: false,
        code: "AUTH_REQUIRED",
        error: "يرجى تسجيل الدخول بحساب Google لقراءة هذا الكتاب."
      }, 401);
    }

    const roleInfo = await resolveAdminOrStaff(env, user, idToken);
    if (["sysadmin", "owner", "staff"].includes(roleInfo.role)) {
      authorized = true;
    }

    // السماح للمؤلف بقراءة كتابه مجاناً تلقائياً
    if (!authorized && product.authorFree !== false && product.authorEmail) {
      if (normalizeEmail(product.authorEmail) === user.email) {
        authorized = true;
      }
    }

    // التحقق من الاشتراك النشط حسب مصدر تسجيل دخول القارئ
    if (!authorized && user.source === "safaqat") {
      const subDoc = await fetchFirestoreDoc(env, `subscriptions/${encodeURIComponent(user.email)}`, idToken);
      if (isSubscriptionActive(subDoc)) {
        authorized = true;
      }
    } else if (!authorized && user.source === "saad") {
      authorized = await hasActiveSaadSubscription(env, user, idToken, url.origin, product);
    }
  }

  if (!authorized) {
    return jsonResponse(request, {
      ok: false,
      code: "SUBSCRIPTION_REQUIRED",
      error: "هذا الكتاب متاح للمشتركين في المكتبة الرقمية لدار صفقات كتابية."
    }, 403);
  }

  // 3. بث ملف الكتاب من R2 بأمان
  const obj = await bucket.get(epubKey);
  if (!obj) {
    return jsonResponse(request, { ok: false, error: "ملف الكتاب غير موجود في المخزن السحابي." }, 404);
  }

  const isPdf = epubKey.toLowerCase().endsWith(".pdf");
  const contentType = isPdf ? "application/pdf" : "application/epub+zip";

  const headers = new Headers(getCorsHeaders(request));
  headers.set("Content-Type", contentType);
  headers.set("Content-Disposition", "inline");
  headers.set("X-Book-Format", isPdf ? "pdf" : "epub");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Cache-Control", "private, max-age=300");
  if (typeof obj.size === "number") headers.set("Content-Length", String(obj.size));

  return new Response(obj.body, { status: 200, headers });
}

/* ==========================================================================
   6. مولّد خريطة الموقع الحية (sitemap.xml) لمحركات بحث جوجل
   ========================================================================== */

function escapeXml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

async function handleSitemap(request, env) {
  const [storeDoc, products, authors, bookstores, events, pages] = await Promise.all([
    fetchFirestoreDoc(env, "settings/store"),
    fetchFirestoreCollection(env, "products"),
    fetchFirestoreCollection(env, "authors"),
    fetchFirestoreCollection(env, "bookstores"),
    fetchFirestoreCollection(env, "events"),
    fetchFirestoreCollection(env, "pages")
  ]);

  const baseUrl = String(storeDoc?.siteUrl || storeDoc?.storeUrl || DEFAULT_SITE_URL).replace(/\/+$/, "");
  const today = new Date().toISOString().split("T")[0];
  const entries = [
    { loc: `${baseUrl}/`, lastmod: today, changefreq: "daily", priority: "1.0" }
  ];

  products
    .filter((p) => p.trashed !== true && p.published !== false)
    .forEach((p) => {
      const slug = encodeURIComponent(p.slug || p.id);
      const dt = p.updatedAt ? String(p.updatedAt).split("T")[0] : today;
      entries.push({ loc: `${baseUrl}/?book=${slug}`, lastmod: dt, changefreq: "weekly", priority: "0.9" });
    });

  authors
    .filter((a) => a.visible !== false)
    .forEach((a) => {
      const slug = encodeURIComponent(a.slug || a.id);
      entries.push({ loc: `${baseUrl}/?author=${slug}`, lastmod: today, changefreq: "monthly", priority: "0.7" });
    });

  bookstores
    .filter((b) => b.visible !== false)
    .forEach((b) => {
      entries.push({ loc: `${baseUrl}/?bookstore=${encodeURIComponent(b.id)}`, lastmod: today, changefreq: "monthly", priority: "0.6" });
    });

  events
    .filter((e) => e.published !== false)
    .forEach((e) => {
      entries.push({ loc: `${baseUrl}/?event=${encodeURIComponent(e.id)}`, lastmod: today, changefreq: "weekly", priority: "0.7" });
    });

  pages
    .filter((pg) => pg.published !== false)
    .forEach((pg) => {
      entries.push({ loc: `${baseUrl}/?page=${encodeURIComponent(pg.id)}`, lastmod: today, changefreq: "yearly", priority: "0.5" });
    });

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${entries.map((u) => `  <url>
    <loc>${escapeXml(u.loc)}</loc>
    <lastmod>${escapeXml(u.lastmod)}</lastmod>
    <changefreq>${u.changefreq}</changefreq>
    <priority>${u.priority}</priority>
  </url>`).join("\n")}
</urlset>`;

  return new Response(xml, {
    status: 200,
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      "Cache-Control": "public, max-age=1800",
      ...getCorsHeaders(request)
    }
  });
}

/* ==========================================================================
   7. نقطة الدخول الرئيسية للـ Worker
   ========================================================================== */

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: getCorsHeaders(request) });
    }

    const url = new URL(request.url);
    const { pathname } = url;

    try {
      if (pathname === "/" || pathname === "/health") {
        const bucket = getBucket(env);
        return jsonResponse(request, {
          ok: true,
          service: "safaqat-bridge",
          r2Connected: Boolean(bucket),
          bucketBound: Boolean(bucket),
          readerGateway: true,
          saadCompatible: true,
          timestamp: new Date().toISOString()
        });
      }

      if (pathname === "/sitemap.xml" && request.method === "GET") {
        return handleSitemap(request, env);
      }

      if (pathname === "/upload" && request.method === "POST") {
        return handleUpload(request, env);
      }

      if (pathname === "/delete" && request.method === "POST") {
        return handleDelete(request, env);
      }

      if (pathname.startsWith("/files/") && request.method === "GET") {
        return handlePublicFile(request, env, pathname);
      }

      if ((pathname === "/read" || pathname.startsWith("/read/")) && request.method === "GET") {
        return handleProtectedRead(request, env, url);
      }

      return jsonResponse(request, { ok: false, error: "المسار غير موجود." }, 404);
    } catch (err) {
      return jsonResponse(request, { ok: false, error: err?.message || "خطأ داخلي في الخادم." }, 500);
    }
  }
};
