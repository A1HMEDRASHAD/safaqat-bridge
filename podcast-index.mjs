/* Ext-02 bridge module (deployed 2026-12-22 by Ahmed order): Podcast Index proxy +
   SSRF-hardened podcast-RSS resolver. Wire in safaqat-bridge _worker.js:
     import { handleGlobalPodcasts } from "./podcast-index.mjs";
     if (url.pathname.startsWith("/api/podcasts/global/")) return handleGlobalPodcasts(request, env, ctx);
   Secrets (Cloudflare): PODCAST_INDEX_API_KEY, PODCAST_INDEX_API_SECRET
   Free registration: https://api.podcastindex.org  (keys never in the APK) */
const UA = "SAAD-App/2.0 (+https://safaqatkitabiya.com)";
const PRIVATE_HOST = /^(localhost|.*\.(local|internal)|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|169\.254\.\d+\.\d+|::1|fc[0-9a-f]{2}:.*|fd[0-9a-f]{2}:.*)$/i;
export function isSafePublicHttps(raw) {
  try {
    const u = new URL(String(raw || ""));
    return u.protocol === "https:" && !PRIVATE_HOST.test(u.hostname) && !u.username && !u.password;
  } catch (_) { return false; }
}
export function isAudioPodcastFeed(xml) {
  const s = String(xml || "");
  return /<enclosure[^>]+(?:type\s*=\s*["']audio\/|url\s*=\s*["'][^"']+\.(mp3|m4a|aac|ogg)(\?|["']))/i.test(s);
}
let CORS = {};
function json(body, status = 200, cache = "") {
  const h = { ...CORS, "Content-Type": "application/json; charset=utf-8" };
  if (cache) h["Cache-Control"] = cache;
  return new Response(JSON.stringify(body), { status, headers: h });
}
async function sha1Hex(text) {
  const buf = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function piFetch(env, path, params) {
  const key = env.PODCAST_INDEX_API_KEY, secret = env.PODCAST_INDEX_API_SECRET;
  if (!key || !secret) return null;
  const date = String(Math.floor(Date.now() / 1000));
  const qs = new URLSearchParams(params);
  const res = await fetch(`https://api.podcastindex.org/api/1.0/${path}?${qs}`, {
    headers: { "User-Agent": UA, "X-Auth-Date": date, "X-Auth-Key": key,
      Authorization: await sha1Hex(key + secret + date) },
    signal: AbortSignal.timeout(8000)
  });
  if (!res.ok) throw new Error(`podcastindex_${res.status}`);
  return res.json();
}
const cleanShow = (f = {}) => ({ id: f.id ? `pi-${f.id}` : "", feedId: f.id || null,
  title: f.title || "", author: f.author || "", description: String(f.description || "").replace(/<[^>]+>/g, " ").trim(),
  coverUrl: f.artwork || f.image || "", feedUrl: f.url || "", language: f.language || "",
  categories: f.categories ? Object.values(f.categories) : [], episodeCount: f.episodeCount || 0,
  explicit: Boolean(f.explicit), origin: "external" });
const cleanEp = (e = {}) => ({ id: `pi-ep-${e.id}`, showId: e.feedId ? `pi-${e.feedId}` : "",
  showTitle: e.feedTitle || "", title: e.title || "",
  description: String(e.description || "").replace(/<[^>]+>/g, " ").trim(), author: e.feedAuthor || "",
  coverUrl: e.image || e.feedImage || "", audioUrl: e.enclosureUrl || "",
  audioSizeBytes: e.enclosureLength || 0, audioMimeType: e.enclosureType || "audio/mpeg",
  durationSec: e.duration || 0, publishedAt: e.datePublished ? new Date(e.datePublished * 1000).toISOString() : "",
  origin: "external" });
async function edgeCached(request, ctx, ttl, produce) {
  const cache = caches.default, hit = await cache.match(request);
  if (hit) return hit;
  const res = await produce();
  if (res.ok && ctx?.waitUntil) ctx.waitUntil(cache.put(request, res.clone()));
  return res;
}
export async function resolveFeed(url) {
  let current = url;
  for (let hop = 0; hop <= 3; hop++) {
    if (!isSafePublicHttps(current)) return { ok: false, code: "unsafe_url" };
    const res = await fetch(current, { redirect: "manual", signal: AbortSignal.timeout(7000),
      headers: { "User-Agent": UA, Accept: "application/rss+xml, application/xml, text/xml" } });
    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const loc = res.headers.get("Location"); if (!loc) return { ok: false, code: "bad_redirect" };
      current = new URL(loc, current).toString(); continue;
    }
    if (!res.ok) return { ok: false, code: `feed_http_${res.status}` };
    const buf = await res.arrayBuffer();
    if (buf.byteLength > 2 * 1024 * 1024) return { ok: false, code: "feed_too_large" };
    const xml = new TextDecoder().decode(buf);
    if (!isAudioPodcastFeed(xml)) return { ok: false, code: "not_audio_podcast" };
    const pick = (re) => (xml.match(re)?.[1] || "").replace(/<!\[CDATA\[|\]\]>/g, "").trim();
    const show = { title: pick(/<channel>[\s\S]*?<title>([\s\S]*?)<\/title>/i),
      author: pick(/<itunes:author>([\s\S]*?)<\/itunes:author>/i),
      coverUrl: pick(/<itunes:image[^>]+href=["']([^"']+)["']/i), feedUrl: current, origin: "external" };
    const episodes = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)].slice(0, 40).map(([, item], i) => {
      const g = (re) => (item.match(re)?.[1] || "").replace(/<!\[CDATA\[|\]\]>/g, "").trim();
      return { id: `rss-ep-${i}-${g(/<guid[^>]*>([\s\S]*?)<\/guid>/i).slice(0, 40)}`, showTitle: show.title,
        title: g(/<title>([\s\S]*?)<\/title>/i), description: g(/<description>([\s\S]*?)<\/description>/i).replace(/<[^>]+>/g, " "),
        author: show.author, coverUrl: show.coverUrl,
        audioUrl: g(/<enclosure[^>]+url=["']([^"']+)["']/i),
        audioSizeBytes: Number(g(/<enclosure[^>]+length=["'](\d+)["']/i) || 0),
        audioMimeType: g(/<enclosure[^>]+type=["']([^"']+)["']/i) || "audio/mpeg",
        durationSec: 0, publishedAt: g(/<pubDate>([\s\S]*?)<\/pubDate>/i), origin: "external" };
    }).filter((e) => e.audioUrl);
    return { ok: true, show, episodes };
  }
  return { ok: false, code: "too_many_redirects" };
}
export async function handleGlobalPodcasts(request, env, ctx, corsHeaders = {}) {
  CORS = corsHeaders || {};
  const url = new URL(request.url), p = url.pathname;
  if (request.method === "OPTIONS") return json({ ok: true });
  try {
    if (p.endsWith("/resolve-feed")) {
      const target = url.searchParams.get("url") || "";
      const out = await resolveFeed(target);
      return json(out, out.ok ? 200 : 422, "public, max-age=300, s-maxage=900");
    }
    if (!env.PODCAST_INDEX_API_KEY || !env.PODCAST_INDEX_API_SECRET)
      return json({ ok: false, code: "service_not_configured" }, 503);
    if (p.endsWith("/search")) {
      const q = (url.searchParams.get("q") || "").trim().slice(0, 120);
      if (q.length < 2) return json({ ok: false, code: "query_too_short" }, 400);
      return edgeCached(request, ctx, 600, async () => {
        const lang = url.searchParams.get("lang") || "all";
        const data = await piFetch(env, "search/byterm",
          { q, max: Math.min(30, Number(url.searchParams.get("max") || 20)), ...(lang !== "all" ? { lang } : {}) });
        return json({ ok: true, results: (data.feeds || []).map(cleanShow) }, 200,
          "public, max-age=120, s-maxage=600, stale-while-revalidate=600");
      });
    }
    if (p.endsWith("/trending")) {
      return edgeCached(request, ctx, 3600, async () => {
        const lang = url.searchParams.get("lang") || "ar";
        const data = await piFetch(env, "podcasts/trending",
          { max: Math.min(30, Number(url.searchParams.get("max") || 15)), lang });
        return json({ ok: true, results: (data.feeds || []).map(cleanShow) }, 200,
          "public, max-age=300, s-maxage=3600, stale-while-revalidate=900");
      });
    }
    if (p.endsWith("/episodes")) {
      return edgeCached(request, ctx, 900, async () => {
        const max = Math.min(50, Number(url.searchParams.get("max") || 30));
        const feedId = url.searchParams.get("feedId"), feedUrl = url.searchParams.get("feedUrl");
        const data = feedId ? await piFetch(env, "episodes/byfeedid", { id: feedId, max })
          : feedUrl ? await piFetch(env, "episodes/byfeedurl", { url: feedUrl, max }).catch(() => null) : null;
        if (data?.items?.length) return json({ ok: true, results: data.items.map(cleanEp) }, 200,
          "public, max-age=180, s-maxage=900, stale-while-revalidate=600");
        if (feedUrl) { const out = await resolveFeed(feedUrl);
          return json(out.ok ? { ok: true, results: out.episodes } : out, out.ok ? 200 : 422); }
        return json({ ok: false, code: "feed_required" }, 400);
      });
    }
    return json({ ok: false, code: "not_found" }, 404);
  } catch (_) { return json({ ok: false, code: "upstream_error" }, 502); }
}
