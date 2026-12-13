/**
 * ============================================================================
 * CLOUDFLARE PAGES EDGE WORKER — LEADERBOARD & PORTAL CACHE
 * ============================================================================
 * - Chỉ kích hoạt cho đường dẫn `/api/*` (nhờ `_routes.json`), 100% file tĩnh
 *   (`/`, `/<slug>`, `/assets/*`) vẫn đi thẳng qua CDN miễn phí không tốn request Worker.
 * - Lưu cache tại Cloudflare Edge (`caches.default`) 15 giây (`s-maxage=15`,
 *   `stale-while-revalidate=30`): dù có 500–2.000 người xem cùng lúc, PocketBase VPS
 *   / Firebase RTDB chỉ tốn ~4 lượt đọc/phút (~1.000 lượt đọc cho cả giải đấu 4 tiếng).
 * - Kiến trúc 2 DB: PocketBase (CHÍNH) ⇄ Firebase RTDB (DỰ PHÒNG), tự fallback 2 chiều.
 * - Tự động lọc bỏ mọi thông tin nhạy cảm (`adminPin`, `pin`, và danh sách cặp đấu
 *   Ngày 2/3 đang ẩn công khai) ngay tại tầng Edge trước khi trả về trình duyệt!
 */

const DEFAULT_RTDB_URL = "https://dragon-livescore-default-rtdb.asia-southeast1.firebasedatabase.app";
const DEFAULT_RTDB_PATH = "dragon_livescore_tournament";
const DEFAULT_POCKETBASE_URL = "https://api.dragonlivescore.com";

const PB_EDGE_TTL_SECONDS = 4;
const PB_EDGE_SWR_SECONDS = 5;
const PB_BROWSER_MAX_AGE_SECONDS = 0;

const RTDB_EDGE_TTL_SECONDS = 15;
const RTDB_EDGE_SWR_SECONDS = 30;
const RTDB_BROWSER_MAX_AGE_SECONDS = 5;

function sanitizeSlug(raw) {
  const s = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return s;
}

function sanitizePublicTournamentPayload(raw) {
  if (!raw || typeof raw !== "object") return null;
  const settings = raw.settings && typeof raw.settings === "object" ? { ...raw.settings } : {};
  const hasAdminPin = Boolean(settings.adminPin || settings.hasAdminPin);
  delete settings.adminPin;
  settings.hasAdminPin = hasAdminPin;

  const hideLaterDays = Boolean(settings.multiDayMatchPlay && !settings.showDay2Public);

  const cleanEntityMapOrArray = (collection, isMatch) => {
    const result = {};
    const entries = Array.isArray(collection)
      ? collection.filter(Boolean).map((item, idx) => [item.id || `item_${idx}`, item])
      : collection && typeof collection === "object"
        ? Object.entries(collection)
        : [];

    for (const [key, item] of entries) {
      if (!item || typeof item !== "object") continue;
      const copy = { ...item, id: item.id || key };
      delete copy.pin;
      delete copy.pinHash;

      if (isMatch && hideLaterDays && Number(copy.day) >= 2) {
        // Ẩn danh tính cặp đấu Ngày 2/3 trên API công khai khi BTC chưa bật showDay2Public
        copy.teamAPlayers = [];
        copy.teamBPlayers = [];
        copy.holes = {};
        copy.hiddenByPrivacy = true;
      }
      result[copy.id] = copy;
    }
    return result;
  };

  return {
    schemaVersion: Number(raw.schemaVersion) || 6,
    storageLayout: raw.storageLayout || "legacy_v1",
    settings,
    flights: cleanEntityMapOrArray(raw.flights, false),
    matches: cleanEntityMapOrArray(raw.matches, true),
    updatedAt: Number(raw.updatedAt) || Date.now(),
    servedByEdge: true
  };
}

async function loadTournamentFromRtdb(rtdbUrl, rtdbPath, slug) {
  const cleanBase = String(rtdbUrl || "").replace(/\/+$/, "");
  if (!cleanBase) return null;
  const resp = await fetch(`${cleanBase}/${encodeURIComponent(rtdbPath)}/tournaments/${encodeURIComponent(slug)}.json`, {
    headers: { Accept: "application/json" }
  });
  if (!resp.ok) return null;
  const val = await resp.json();
  if (!val || typeof val !== "object") return null;
  return val;
}

async function loadTournamentFromPocketBase(pbUrl, slug) {
  const base = String(pbUrl || "").trim().replace(/\/+$/, "");
  if (!base) return null;
  const endpoint = `${base}/api/dgl/public/${encodeURIComponent(slug)}`;
  const resp = await fetch(endpoint, { headers: { Accept: "application/json" } });
  if (resp.status === 404) return null;
  if (!resp.ok) {
    throw new Error(`PB_HTTP_${resp.status}`);
  }
  const json = await resp.json();
  if (!json?.ok || !json?.data || typeof json.data !== "object") return null;
  return json.data;
}

async function loadPortalIndexFromPocketBase(pbUrl) {
  const base = String(pbUrl || "").trim().replace(/\/+$/, "");
  if (!base) return null;
  const resp = await fetch(`${base}/api/dgl/portal-index`, {
    headers: { Accept: "application/json" }
  });
  if (!resp.ok) return null;
  const json = await resp.json();
  if (!json?.ok || !Array.isArray(json.tournaments)) return null;
  return { items: json.tournaments, updatedAt: Number(json.updatedAt) || Date.now() };
}

async function loadPortalIndexFromRtdb(rtdbUrl, rtdbPath) {
  const cleanBase = String(rtdbUrl || "").trim().replace(/\/+$/, "");
  if (!cleanBase) return null;
  const resp = await fetch(
    `${cleanBase}/${encodeURIComponent(rtdbPath)}/system_config/tournaments_index.json`,
    { headers: { Accept: "application/json" } }
  );
  if (!resp.ok) return null;
  const parsed = await resp.json();
  if (!parsed || typeof parsed !== "object") return null;
  return parsed;
}

async function handleLeaderboardRequest(request, env, ctx, url) {
  const slug = sanitizeSlug(url.searchParams.get("slug"));
  if (!slug) {
    return jsonResponse({ ok: false, error: "INVALID_SLUG" }, 400, { "Cache-Control": "no-store" });
  }

  const rawEngineParam = String(url.searchParams.get("engine") || "").trim().toLowerCase();
  const engineHint = rawEngineParam === "rtdb" || rawEngineParam === "realtime" ? "rtdb" : "pocketbase";
  const wantsFresh =
    url.searchParams.get("fresh") === "1" ||
    String(url.searchParams.get("fresh") || "").toLowerCase() === "true";
  const bypassEdgeRead = wantsFresh && engineHint === "pocketbase";
  const cacheKeyUrl = new URL(url.origin + "/api/leaderboard");
  cacheKeyUrl.searchParams.set("slug", slug);
  cacheKeyUrl.searchParams.set("engine", engineHint);
  const cacheKey = new Request(cacheKeyUrl.toString(), { method: "GET" });

  const cache = caches.default;
  if (!bypassEdgeRead) {
    const cached = await cache.match(cacheKey);
    if (cached) {
      const hitHeaders = new Headers(cached.headers);
      hitHeaders.set("X-Edge-Cache", "HIT");
      hitHeaders.set("Server-Timing", "edge;desc=HIT");
      return new Response(cached.body, {
        status: cached.status,
        headers: hitHeaders
      });
    }
  }

  const rtdbUrl = String(env?.FIREBASE_RTDB_URL || DEFAULT_RTDB_URL).trim();
  const rtdbPath = String(env?.FIREBASE_TOURNAMENT_PATH || DEFAULT_RTDB_PATH).trim();
  const pbUrl = String(env?.POCKETBASE_URL || DEFAULT_POCKETBASE_URL).trim();

  let rawTournament = null;
  let sourceEngine = engineHint;

  try {
    if (engineHint === "rtdb") {
      try {
        rawTournament = await loadTournamentFromRtdb(rtdbUrl, rtdbPath, slug);
      } catch (rtdbErr) {
        rawTournament = await loadTournamentFromPocketBase(pbUrl, slug);
        if (rawTournament) sourceEngine = "pocketbase";
        else throw rtdbErr;
      }
      if (!rawTournament) {
        rawTournament = await loadTournamentFromPocketBase(pbUrl, slug).catch(() => null);
        if (rawTournament) sourceEngine = "pocketbase";
      }
    } else {
      try {
        rawTournament = await loadTournamentFromPocketBase(pbUrl, slug);
      } catch (pbErr) {
        rawTournament = await loadTournamentFromRtdb(rtdbUrl, rtdbPath, slug);
        if (rawTournament) sourceEngine = "rtdb";
        else throw pbErr;
      }
      if (!rawTournament) {
        rawTournament = await loadTournamentFromRtdb(rtdbUrl, rtdbPath, slug).catch(() => null);
        if (rawTournament) sourceEngine = "rtdb";
      }
    }
  } catch (err) {
    return jsonResponse(
      { ok: false, error: err?.message || "UPSTREAM_ERROR" },
      502,
      { "Cache-Control": "no-store" }
    );
  }

  if (!rawTournament) {
    const notFoundResp = jsonResponse(
      { ok: false, notFound: true, slug },
      404,
      {
        "Cache-Control": "public, max-age=3, s-maxage=8",
        "X-Edge-Cache": "MISS"
      }
    );
    if (ctx && typeof ctx.waitUntil === "function") {
      ctx.waitUntil(cache.put(cacheKey, notFoundResp.clone()));
    }
    return notFoundResp;
  }

  const sanitized = sanitizePublicTournamentPayload(rawTournament);
  const bodyPayload = {
    ok: true,
    slug,
    sourceEngine,
    cachedAt: Date.now(),
    tournament: sanitized
  };

  const isPocketBaseSource = sourceEngine === "pocketbase";
  const edgeTtl = isPocketBaseSource ? PB_EDGE_TTL_SECONDS : RTDB_EDGE_TTL_SECONDS;
  const edgeSwr = isPocketBaseSource ? PB_EDGE_SWR_SECONDS : RTDB_EDGE_SWR_SECONDS;
  const browserMaxAge = isPocketBaseSource ? PB_BROWSER_MAX_AGE_SECONDS : RTDB_BROWSER_MAX_AGE_SECONDS;
  const cacheControlHeader = `public, max-age=${browserMaxAge}, s-maxage=${edgeTtl}, stale-while-revalidate=${edgeSwr}`;

  const cacheableResponse = jsonResponse(bodyPayload, 200, {
    "Cache-Control": cacheControlHeader,
    "X-Edge-Cache": "MISS",
    "X-Source-Engine": sourceEngine
  });

  if (ctx && typeof ctx.waitUntil === "function") {
    ctx.waitUntil(cache.put(cacheKey, bypassEdgeRead ? cacheableResponse : cacheableResponse.clone()));
  }

  if (bypassEdgeRead) {
    return jsonResponse(bodyPayload, 200, {
      "Cache-Control": "no-store",
      "X-Edge-Cache": "BYPASS",
      "X-Source-Engine": sourceEngine
    });
  }
  return cacheableResponse;
}

async function handlePortalIndexRequest(request, env, ctx, url) {
  const rawEngineParam = String(url.searchParams.get("engine") || "").trim().toLowerCase();
  const engineHint = rawEngineParam === "rtdb" || rawEngineParam === "realtime" ? "rtdb" : "pocketbase";
  const cacheKeyUrl = new URL(url.origin + "/api/portal-index");
  cacheKeyUrl.searchParams.set("engine", engineHint);
  const cacheKey = new Request(cacheKeyUrl.toString(), { method: "GET" });
  const cache = caches.default;
  const cached = await cache.match(cacheKey);
  if (cached) {
    const h = new Headers(cached.headers);
    h.set("X-Edge-Cache", "HIT");
    return new Response(cached.body, { status: cached.status, headers: h });
  }

  const pbUrl = String(env?.POCKETBASE_URL || DEFAULT_POCKETBASE_URL).trim();
  const rtdbUrl = String(env?.FIREBASE_RTDB_URL || DEFAULT_RTDB_URL).trim();
  const rtdbPath = String(env?.FIREBASE_TOURNAMENT_PATH || DEFAULT_RTDB_PATH).trim();

  let rawData = null;
  let sourceEngine = engineHint;

  // Ưu tiên đọc từ PocketBase (chính), tự động fallback sang RTDB dự phòng (hoặc ngược lại khi ?engine=rtdb)
  if (engineHint === "rtdb") {
    try {
      rawData = await loadPortalIndexFromRtdb(rtdbUrl, rtdbPath);
    } catch (e) {}
    if (!rawData && pbUrl) {
      try {
        rawData = await loadPortalIndexFromPocketBase(pbUrl);
        if (rawData) sourceEngine = "pocketbase";
      } catch (e) {}
    }
  } else {
    try {
      rawData = await loadPortalIndexFromPocketBase(pbUrl);
    } catch (e) {}
    if (!rawData && rtdbUrl) {
      try {
        rawData = await loadPortalIndexFromRtdb(rtdbUrl, rtdbPath);
        if (rawData) sourceEngine = "rtdb";
      } catch (e) {}
    }
  }

  const items = Array.isArray(rawData?.items)
    ? rawData.items.filter((it) => it && it.isPublicOnPortal === true)
    : [];

  const portalCacheControl =
    sourceEngine === "pocketbase"
      ? "public, max-age=0, s-maxage=10, stale-while-revalidate=20"
      : "public, max-age=10, s-maxage=25, stale-while-revalidate=60";

  const response = jsonResponse(
    { ok: true, sourceEngine, items, cachedAt: Date.now() },
    200,
    {
      "Cache-Control": portalCacheControl,
      "X-Edge-Cache": "MISS",
      "X-Source-Engine": sourceEngine
    }
  );
  if (ctx && typeof ctx.waitUntil === "function") {
    ctx.waitUntil(cache.put(cacheKey, response.clone()));
  }
  return response;
}

function jsonResponse(obj, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      ...extraHeaders
    }
  });
}

export default {
  async fetch(request, env, ctx) {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return jsonResponse({ ok: false, error: "METHOD_NOT_ALLOWED" }, 405, { Allow: "GET, HEAD" });
    }

    const url = new URL(request.url);
    if (url.pathname === "/api/leaderboard") {
      return handleLeaderboardRequest(request, env, ctx, url);
    }
    if (url.pathname === "/api/portal-index") {
      return handlePortalIndexRequest(request, env, ctx, url);
    }
    if (url.pathname === "/api/health") {
      return jsonResponse({ ok: true, service: "dragon-livescore-edge-cache", ts: Date.now() }, 200, {
        "Cache-Control": "no-store"
      });
    }

    return jsonResponse({ ok: false, error: "NOT_FOUND" }, 404, { "Cache-Control": "no-store" });
  }
};
