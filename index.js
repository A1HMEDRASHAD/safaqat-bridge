const CONFIG = {
  FIREBASE_PROJECT_ID: "safaqat-kitabiya",
  FIREBASE_API_KEY: "AIzaSyAI6_5EC1Z5dRZ0TKAhOv038KrvmjQyogI",
  PUBLIC_R2_BASE: "https://pub-6438e1897c944bcfa8fc1ffe8b58cbca.r2.dev",
  DEFAULT_OWNER_EMAIL: "safaqatkitabiya@gmail.com",
  SYSTEM_ADMINS: [
    "rawialshamal@gmail.com",
    "a1hmedrashad@gmail.com"
  ],
  DEFAULT_SITE_URL: "https://safaqatkitabiya.com"
};

const ALLOWED_IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/svg+xml",
  "image/gif"
]);

const ALLOWED_FOLDERS = new Set([
  "covers",
  "authors",
  "branding",
  "accessories",
  "events",
  "previews",
  "books",
  "receipts"
]);

function corsHeaders(extra = {}) {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Max-Age": "86400",
    ...extra
  };
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: corsHeaders({ "Content-Type": "application/json; charset=utf-8" })
  });
}

function extractBearerToken(request) {
  const auth = request.headers.get("Authorization") || "";
  if (!auth.startsWith("Bearer ")) return null;
  return auth.slice(7).trim();
}

async function verifyFirebaseToken(idToken) {
  if (!idToken) return null;
  const res = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${CONFIG.FIREBASE_API_KEY}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ idToken })
    }
  );
  if (!res.ok) return null;
  const data = await res.json();
  const user = data?.users?.[0];
  if (!user || !user.email) return null;
  return {
    uid: user.localId,
    email: user.email.toLowerCase()
  };
}

async function fetchFirestoreDoc(docPath, idToken = null) {
  const url = `https://firestore.googleapis.com/v1/projects/${CONFIG.FIREBASE_PROJECT_ID}/databases/(default)/documents/${docPath}`;
  const headers = idToken ? { Authorization: `Bearer ${idToken}` } : {};
  const res = await fetch(url, { headers });
  if (!res.ok) return null;
  return await res.json();
}

async function fetchFirestoreCollection(collectionName, pageSize = 500) {
  const url = `https://firestore.googleapis.com/v1/projects/${CONFIG.FIREBASE_PROJECT_ID}/databases/(default)/documents/${collectionName}?pageSize=${pageSize}`;
  const res = await fetch(url);
  if (!res.ok) return [];
  const data = await res.json();
  return data.documents || [];
}

function getFieldValue(doc, field) {
  const f = doc?.fields?.[field];
  if (!f) return null;
  if ("stringValue" in f) return f.stringValue;
  if ("booleanValue" in f) return f.booleanValue;
  if ("integerValue" in f) return Number(f.integerValue);
  if ("doubleValue" in f) return Number(f.doubleValue);
  if ("timestampValue" in f) return f.timestampValue;
  return null;
}

async function getUserRole(email, idToken) {
  if (CONFIG.SYSTEM_ADMINS.includes(email)) {
    return "sysadmin";
  }

  // التحقق من صلاحية المالك
  const accessDoc = await fetchFirestoreDoc("system/access", idToken);
  if (accessDoc) {
    const ownerEmail = (getFieldValue(accessDoc, "ownerEmail") || CONFIG.DEFAULT_OWNER_EMAIL).toLowerCase();
    if (email === ownerEmail) return "owner";
  } else if (email === CONFIG.DEFAULT_OWNER_EMAIL) {
    return "owner";
  }

  // التحقق من صلاحية الموظف النشط
  const staffDoc = await fetchFirestoreDoc(`staff/${encodeURIComponent(email)}`, idToken);
  if (staffDoc && getFieldValue(staffDoc, "active") === true) {
    return "staff";
  }

  return "user";
}

function getSafeExtension(filename, contentType, isBook) {
  const parts = (filename || "").toLowerCase().split(".");
  const rawExt = parts.length > 1 ? parts.pop().replace(/[^a-z0-9]/g, "") : "";
  if (isBook) {
    if (rawExt === "epub" || rawExt === "pdf") return rawExt;
    return contentType === "application/pdf" ? "pdf" : "epub";
  }
  const map = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "image/svg+xml": "svg",
    "image/gif": "gif"
  };
  return map[contentType] || (["jpg", "jpeg", "png", "webp", "svg", "gif"].includes(rawExt) ? rawExt : "webp");
}

function escapeXml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

async function handleUpload(request, env) {
  if (!env.SAFAQAT_BUCKET) {
    return jsonResponse({ ok: false, error: "R2 bucket binding SAFAQAT_BUCKET is missing." }, 500);
  }

  const idToken = extractBearerToken(request);
  const user = await verifyFirebaseToken(idToken);
  if (!user) {
    return jsonResponse({ ok: false, error: "Unauthorized" }, 401);
  }

  const formData = await request.formData();
  const file = formData.get("file");
  const folder = String(formData.get("folder") || "covers").trim().toLowerCase();

  if (!file || typeof file.arrayBuffer !== "function") {
    return jsonResponse({ ok: false, error: "No file provided" }, 400);
  }
  if (!ALLOWED_FOLDERS.has(folder)) {
    return jsonResponse({ ok: false, error: "Invalid folder" }, 400);
  }

  const role = await getUserRole(user.email, idToken);
  const isAdmin = role === "sysadmin" || role === "owner" || role === "staff";

  if (folder !== "receipts" && !isAdmin) {
    return jsonResponse({ ok: false, error: "Forbidden" }, 403);
  }

  const isBookFolder = folder === "books" || folder === "previews";
  const contentType = file.type || (isBookFolder ? "application/epub+zip" : "application/octet-stream");
  const lowerName = (file.name || "").toLowerCase();

  if (isBookFolder) {
    const validBook =
      lowerName.endsWith(".epub") ||
      lowerName.endsWith(".pdf") ||
      contentType === "application/epub+zip" ||
      contentType === "application/pdf";
    if (!validBook) {
      return jsonResponse({ ok: false, error: "Only EPUB or PDF files are allowed here" }, 400);
    }
    if (file.size > 50 * 1024 * 1024) {
      return jsonResponse({ ok: false, error: "Book file exceeds 50MB limit" }, 400);
    }
  } else {
    if (!ALLOWED_IMAGE_TYPES.has(contentType)) {
      return jsonResponse({ ok: false, error: "Only JPG, PNG, WEBP, GIF, or SVG images are allowed" }, 400);
    }
    const maxBytes = folder === "receipts" ? 5 * 1024 * 1024 : 8 * 1024 * 1024;
    if (file.size > maxBytes) {
      return jsonResponse({ ok: false, error: "Image file is too large" }, 400);
    }
  }

  const ext = getSafeExtension(file.name, contentType, isBookFolder);
  const uniqueId = `${Date.now()}-${crypto.randomUUID()}`;
  const prefix = folder === "books" ? "private/books" : folder;
  const key = `${prefix}/${uniqueId}.${ext}`;

  await env.SAFAQAT_BUCKET.put(key, await file.arrayBuffer(), {
    httpMetadata: {
      contentType: isBookFolder && ext === "epub" ? "application/epub+zip" : contentType,
      cacheControl: folder === "books" ? "private, no-store" : "public, max-age=31536000, immutable"
    }
  });

  const isPrivate = folder === "books";
  return jsonResponse({
    ok: true,
    key,
    isPrivate,
    url: isPrivate ? null : `${CONFIG.PUBLIC_R2_BASE}/${key}`,
    size: file.size,
    contentType
  });
}

async function handleDelete(request, env) {
  if (!env.SAFAQAT_BUCKET) {
    return jsonResponse({ ok: false, error: "R2 bucket binding SAFAQAT_BUCKET is missing." }, 500);
  }

  const idToken = extractBearerToken(request);
  const user = await verifyFirebaseToken(idToken);
  if (!user) return jsonResponse({ ok: false, error: "Unauthorized" }, 401);

  const role = await getUserRole(user.email, idToken);
  if (!["sysadmin", "owner", "staff"].includes(role)) {
    return jsonResponse({ ok: false, error: "Forbidden" }, 403);
  }

  const body = await request.json().catch(() => ({}));
  const key = String(body.key || "").trim();
  if (!key || key.includes("..") || key.startsWith("/")) {
    return jsonResponse({ ok: false, error: "Invalid file key" }, 400);
  }

  await env.SAFAQAT_BUCKET.delete(key);
  return jsonResponse({ ok: true, deleted: key });
}

async function handleProtectedEpub(request, env, url) {
  if (!env.SAFAQAT_BUCKET) {
    return jsonResponse({ ok: false, error: "R2 bucket binding SAFAQAT_BUCKET is missing." }, 500);
  }

  const bookId = url.searchParams.get("bookId");
  if (!bookId) return jsonResponse({ ok: false, error: "Missing bookId" }, 400);

  const idToken = extractBearerToken(request);
  const user = await verifyFirebaseToken(idToken);
  if (!user) return jsonResponse({ ok: false, error: "Unauthorized" }, 401);

  // قواعد أمان Firestore تتحقق تلقائياً من صلاحية الإدارة أو الاشتراك النشط أو الكاتب المخول
  const assetDoc = await fetchFirestoreDoc(`digital_assets/${encodeURIComponent(bookId)}`, idToken);
  if (!assetDoc) {
    return jsonResponse({ ok: false, error: "Active subscription required or file not found" }, 403);
  }

  const fileKey = getFieldValue(assetDoc, "fileKey");
  if (!fileKey) {
    return jsonResponse({ ok: false, error: "Digital file key missing" }, 404);
  }

  const object = await env.SAFAQAT_BUCKET.get(fileKey);
  if (!object) {
    return jsonResponse({ ok: false, error: "File not found in storage" }, 404);
  }

  const headers = corsHeaders({
    "Content-Type": object.httpMetadata?.contentType || "application/epub+zip",
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff"
  });
  return new Response(object.body, { status: 200, headers });
}

async function handleSitemap() {
  const [storeDoc, products, authors, pages] = await Promise.all([
    fetchFirestoreDoc("settings/store"),
    fetchFirestoreCollection("products", 500),
    fetchFirestoreCollection("authors", 500),
    fetchFirestoreCollection("pages", 100)
  ]);

  const rawSiteUrl = getFieldValue(storeDoc, "siteUrl") || CONFIG.DEFAULT_SITE_URL;
  const siteUrl = rawSiteUrl.replace(/\/+$/, "");
  const today = new Date().toISOString().split("T")[0];

  const urls = [
    { loc: `${siteUrl}/`, lastmod: today, changefreq: "daily", priority: "1.0" }
  ];

  for (const doc of products) {
    if (getFieldValue(doc, "published") === false) continue;
    const id = doc.name.split("/").pop();
    const slug = getFieldValue(doc, "slug") || id;
    const isBook = getFieldValue(doc, "sectionType") !== "accessory";
    const updated = (doc.updateTime || "").split("T")[0] || today;
    urls.push({
      loc: `${siteUrl}/${isBook ? "book" : "item"}/${encodeURIComponent(slug)}`,
      lastmod: updated,
      changefreq: "weekly",
      priority: "0.9"
    });
  }

  for (const doc of authors) {
    if (getFieldValue(doc, "visible") === false) continue;
    const id = doc.name.split("/").pop();
    const slug = getFieldValue(doc, "slug") || id;
    const updated = (doc.updateTime || "").split("T")[0] || today;
    urls.push({
      loc: `${siteUrl}/author/${encodeURIComponent(slug)}`,
      lastmod: updated,
      changefreq: "weekly",
      priority: "0.8"
    });
  }

  for (const doc of pages) {
    if (getFieldValue(doc, "published") === false) continue;
    const id = doc.name.split("/").pop();
    const updated = (doc.updateTime || "").split("T")[0] || today;
    urls.push({
      loc: `${siteUrl}/page/${encodeURIComponent(id)}`,
      lastmod: updated,
      changefreq: "monthly",
      priority: "0.5"
    });
  }

  const xmlItems = urls
    .map(
      (u) => `  <url>
    <loc>${escapeXml(u.loc)}</loc>
    <lastmod>${escapeXml(u.lastmod)}</lastmod>
    <changefreq>${u.changefreq}</changefreq>
    <priority>${u.priority}</priority>
  </url>`
    )
    .join("\n");

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${xmlItems}
</urlset>`;

  return new Response(xml, {
    status: 200,
    headers: corsHeaders({
      "Content-Type": "application/xml; charset=utf-8",
      "Cache-Control": "public, max-age=600"
    })
  });
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    const url = new URL(request.url);
    const path = url.pathname;

    try {
      if (path === "/health" && request.method === "GET") {
        return jsonResponse({
          ok: true,
          service: "safaqat-bridge",
          r2Bound: Boolean(env.SAFAQAT_BUCKET)
        });
      }
      if (path === "/upload" && request.method === "POST") {
        return await handleUpload(request, env);
      }
      if (path === "/delete" && request.method === "DELETE") {
        return await handleDelete(request, env);
      }
      if (path === "/epub" && request.method === "GET") {
        return await handleProtectedEpub(request, env, url);
      }
      if (path === "/sitemap.xml" && request.method === "GET") {
        return await handleSitemap();
      }
      return jsonResponse({ ok: false, error: "Not Found" }, 404);
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message || "Internal Server Error" }, 500);
    }
  }
};
