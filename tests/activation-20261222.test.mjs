import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { handleGlobalPodcasts, isSafePublicHttps } from "../podcast-index.mjs";

test("Podcast Index route: 503 without keys, bridge CORS (no *)", async () => {
  const cors = { "Access-Control-Allow-Origin": "https://app.safaqatkitabiya.com" };
  const r = await handleGlobalPodcasts(
    new Request("https://api.safaqatkitabiya.com/api/podcasts/global/search?q=test"),
    {}, null, cors);
  assert.equal(r.status, 503);
  assert.equal(r.headers.get("access-control-allow-origin"), "https://app.safaqatkitabiya.com");
  assert.equal(isSafePublicHttps("https://127.0.0.1/feed.xml"), false);
});

test("easy-default disable + global route wired in worker", () => {
  const w = readFileSync(new URL("../_worker.js", import.meta.url), "utf8");
  assert.match(w, /confirmDisable===true/);
  assert.match(w, /api\/podcasts\/global\//);
  assert.match(w, /handleGlobalPodcasts\(request, env, ctx, corsHeaders\)/);
});
