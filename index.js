/* ==========================================================================
   دار صفقات كتابية — الجسر السحابي السيادي المحدّث (safaqat-bridge)
   Cloudflare Worker + R2 + Firebase Auth & Firestore REST
   - بوابة قراءة (/read) محصّنة تطابق مباشرةً جسر «ص» (تتحقق من safaqat-kitabiya و saad-app01 معاً)
   - دعم كامل لقراء تطبيق «ص» (saad-app01) وقراء «صفقات كتابية» (safaqat-kitabiya)
   - معالجة مرنة لمعرّف الكتاب أو مسار R2 (books/...) أو المعرّف المركّب (partnerId_bookId)
   - دعم مجلدات الباقات (bundles) والمخطوطات (manuscripts) مع منع أرشفتها
   - توليد خريطة الموقع الحية (sitemap.xml)
   ========================================================================== */

const DEFAULT_PROJECT_ID = "safaqat-kitabiya";
const DEFAULT_API_KEY = "AIzaSyAI6_5EC1Z5dRZ0TKAhOv038KrvmjQyogI";
const DEFAULT_SITE_URL = "https://safaqatkitabiya.com";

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
    "Access-Control-Allow-Methods": "GET, POST, HEAD, OPTIONS",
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

function safeDecode(str) {
  try {
    return decodeURIComponent(str);
  } catch {
    return str;
  }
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

async function fetchFirestoreDocByProject(projectId, apiKey, docPath, idToken = "") {
  const qs = !idToken && apiKey ? `?key=${encodeURIComponent(apiKey)}` : "";
  const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/${docPath}${qs}`;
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
  const { projectId, apiKey } = getFirebaseConfig(env);
  return fetchFirestoreDocByProject(projectId, apiKey, docPath, idToken);
}

async function fetchFirestoreCollectionByProject(projectId, apiKey, collectionName, idToken = "") {
  const keyParam = !idToken && apiKey ? `&key=${encodeURIComponent(apiKey)}` : "";
  const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/${collectionName}?pageSize=300${keyParam}`;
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
  const { projectId, apiKey } = getFirebaseConfig(env);
  return fetchFirestoreCollectionByProject(projectId, apiKey, collectionName);
}

async function queryFirestoreByField(projectId, apiKey, collectionName, fieldPath, stringValue, idToken = "") {
  const qs = !idToken && apiKey ? `?key=${encodeURIComponent(apiKey)}` : "";
  const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents:runQuery${qs}`;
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
    const { projectId: saadProjectId, apiKey: saadApiKey } = getSaadFirebaseConfig(env);
    const saadAccess = await fetchFirestoreDocByProject(saadProjectId, saadApiKey, "settings/access", idToken);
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

  const key = safeDecode(pathname.replace(/^\/files\//, "")).replace(/^\/+/, "");
  if (!key || key.startsWith("books/") || key.includes("..")) {
    return jsonResponse(request, { ok: false, error: "الوصول المباشر لهذا الملف محمي." }, 403);
  }

  const obj = await bucket.get(key);
  if (!obj) return new Response("Not Found", { status: 404, headers: getCorsHeaders(request) });

  const headers = new Headers(getCorsHeaders(request));
  obj.writeHttpMetadata(headers);
  if (!headers.get("Content-Type")) headers.set("Content-Type", guessContentType(key));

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
   5. بوابة القراءة المحمية (/read) — متوافقة مع «ص» و«صفقات كتابية» معاً
   ========================================================================== */

async function resolveBookContextForRead(env, rawBookId) {
  const cleanId = String(rawBookId || "").trim().replace(/^\/+/, "");
  if (!cleanId) return { product: null, saadBook: null, r2Key: "" };

  const { projectId, apiKey } = getFirebaseConfig(env);
  const { projectId: saadProjectId, apiKey: saadApiKey } = getSaadFirebaseConfig(env);

  let product = null;
  let saadBook = null;

  if (cleanId.startsWith("books/")) {
    // مسار ملف R2 مباشر (الأسرع والأدق — مطابق لآلية جسر «ص»)
    const [prodMatches, saadMatches] = await Promise.all([
      queryFirestoreByField(projectId, apiKey, "products", "epubKey", cleanId),
      queryFirestoreByField(saadProjectId, saadApiKey, "books", "externalId", cleanId)
    ]);

    product = prodMatches[0] || null;
    saadBook = saadMatches[0] || null;

    if (!product && !saadBook) {
      const [allProds, allSaadBooks] = await Promise.all([
        fetchFirestoreCollectionByProject(projectId, apiKey, "products"),
        fetchFirestoreCollectionByProject(saadProjectId, saadApiKey, "books")
      ]);
      product = allProds.find((p) => String(p.epubKey || "").trim() === cleanId) || null;
      saadBook = allSaadBooks.find((b) => String(b.externalId || "").trim() === cleanId) || null;
    }
  } else {
    // معرّف مستند مباشر أو مركّب (partnerId_productId)
    const [directProd, directSaad] = await Promise.all([
      fetchFirestoreDocByProject(projectId, apiKey, `products/${encodeURIComponent(cleanId)}`),
      fetchFirestoreDocByProject(saadProjectId, saadApiKey, `books/${encodeURIComponent(cleanId)}`)
    ]);

    product = directProd;
    saadBook = directSaad;

    if (!product && saadBook?.sourceBookId) {
      product = await fetchFirestoreDocByProject(projectId, apiKey, `products/${encodeURIComponent(saadBook.sourceBookId)}`);
    }

    if (!product && cleanId.includes("_")) {
      const firstPart = cleanId.slice(cleanId.indexOf("_") + 1);
      const lastPart = cleanId.slice(cleanId.lastIndexOf("_") + 1);
      product = await fetchFirestoreDocByProject(projectId, apiKey, `products/${encodeURIComponent(firstPart)}`);
      if (!product && lastPart !== firstPart) {
        product = await fetchFirestoreDocByProject(projectId, apiKey, `products/${encodeURIComponent(lastPart)}`);
      }
    }
  }

  const r2Key = String(
    product?.epubKey ||
    product?.fileKey ||
    (saadBook?.externalId && String(saadBook.externalId).startsWith("books/") ? saadBook.externalId : "") ||
    (cleanId.startsWith("books/") ? cleanId : "")
  ).trim();

  return { product, saadBook, r2Key };
}

async function hasActiveSaadSubscription(env, user, idToken, workerOrigin, product, saadBook) {
  const { projectId: saadProjectId, apiKey: saadApiKey } = getSaadFirebaseConfig(env);

  const [userSubs, partners] = await Promise.all([
    queryFirestoreByField(saadProjectId, saadApiKey, "subscriptions", "email", user.email, idToken),
    fetchFirestoreCollectionByProject(saadProjectId, saadApiKey, "partners")
  ]);

  if (!userSubs.length) return false;

  const normOrigin = workerOrigin.replace(/\/+$/, "").toLowerCase();
  const matchedPartnerIds = new Set();
  if (env.SAAD_PARTNER_ID) matchedPartnerIds.add(String(env.SAAD_PARTNER_ID).trim());
  if (saadBook?.partnerId) matchedPartnerIds.add(String(saadBook.partnerId).trim());

  partners.forEach((p) => {
    const bUrl = String(p.bridgeUrl || "").replace(/\/+$/, "").toLowerCase();
    if (bUrl && bUrl === normOrigin) matchedPartnerIds.add(p.id);
  });

  const targetBookIds = new Set();
  if (product?.id) targetBookIds.add(product.id);
  if (saadBook?.id) targetBookIds.add(saadBook.id);
  matchedPartnerIds.forEach((pid) => {
    if (product?.id) targetBookIds.add(`${pid}_${product.id}`);
  });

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

  const qsBookId = url.searchParams.get("bookId");
  const pathPart = safeDecode(url.pathname.replace(/^\/read\/?/, "").trim());
  const rawBookId = String(qsBookId || pathPart || "").trim();

  if (!rawBookId) {
    return jsonResponse(request, { ok: false, error: "معرّف الكتاب مطلوب." }, 400);
  }

  // 1. جلب سياق الكتاب من «صفقات كتابية» أو «ص» وتحديد مفتاح R2 الفعلي
  const { product, saadBook, r2Key } = await resolveBookContextForRead(env, rawBookId);

  if (!product && !saadBook) {
    return jsonResponse(request, { ok: false, error: "هذا الكتاب غير مسجّل في القاعدة.", bookId: rawBookId }, 404);
  }

  if (
    (product && (product.trashed === true || product.published === false)) ||
    (!product && saadBook && (saadBook.trashed === true || saadBook.published === false))
  ) {
    return jsonResponse(request, { ok: false, error: "هذا الكتاب غير منشور حالياً." }, 404);
  }

  if (!r2Key) {
    return jsonResponse(request, { ok: false, error: "لم يُرفع ملف رقمي (PDF/EPUB) لهذا الكتاب بعد." }, 404);
  }

  // 2. التحقق من الصلاحية (مجاني | الإدارة | المؤلف | اشتراك نشط)
  let authorized = Boolean(product?.freeRead === true || saadBook?.freeRead === true);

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

    if (!authorized && product && product.authorFree !== false && product.authorEmail) {
      if (normalizeEmail(product.authorEmail) === user.email) {
        authorized = true;
      }
    }

    if (!authorized && user.source === "safaqat") {
      const subDoc = await fetchFirestoreDoc(env, `subscriptions/${encodeURIComponent(user.email)}`, idToken);
      if (isSubscriptionActive(subDoc)) authorized = true;
    } else if (!authorized && user.source === "saad") {
      authorized = await hasActiveSaadSubscription(env, user, idToken, url.origin, product, saadBook);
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
  const obj = await bucket.get(r2Key);
  if (!obj) {
    return jsonResponse(request, { ok: false, error: "ملف الكتاب غير موجود في حاوية R2.", key: r2Key }, 404);
  }

  const isPdf = r2Key.toLowerCase().endsWith(".pdf");
  const contentType = isPdf ? "application/pdf" : "application/epub+zip";

  const headers = new Headers(getCorsHeaders(request));
  headers.set("Content-Type", contentType);
  headers.set("Content-Disposition", "inline");
  headers.set("X-Book-Format", isPdf ? "pdf" : "epub");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Cache-Control", "private, max-age=300");
  if (typeof obj.size === "number") headers.set("Content-Length", String(obj.size));

  return new Response(request.method === "HEAD" ? null : obj.body, { status: 200, headers });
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
          version: "2.1",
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

      if ((pathname === "/read" || pathname.startsWith("/read/")) && (request.method === "GET" || request.method === "HEAD")) {
        return handleProtectedRead(request, env, url);
      }

      return jsonResponse(request, { ok: false, error: "المسار غير موجود." }, 404);
    } catch (err) {
      return jsonResponse(request, { ok: false, error: err?.message || "خطأ داخلي في الخادم." }, 500);
    }
  }
};
