/**
 * ============================================================================
 * CLOUDFLARE PAGES EDGE WORKER — LEADERBOARD & PORTAL CACHE
 * ============================================================================
 * - Chỉ kích hoạt cho đường dẫn `/api/*` (nhờ `_routes.json`), 100% file tĩnh
 *   (`/`, `/<slug>`, `/assets/*`) vẫn đi thẳng qua CDN miễn phí không tốn request Worker.
 * - Lưu cache tại Cloudflare Edge (`caches.default`) 15 giây (`s-maxage=15`,
 *   `stale-while-revalidate=30`): dù có 500–2.000 người xem cùng lúc, Firebase Spark
 *   chỉ tốn ~4 lượt đọc/phút (~1.000 lượt đọc cho cả giải đấu 4 tiếng).
 * - Tự động hỗ trợ cả cấu trúc Sharded v2 (`storageLayout: "sharded_v2"`) lẫn v1 cũ.
 * - Tự động lọc bỏ mọi thông tin nhạy cảm (`adminPin`, `pin`, và danh sách cặp đấu
 *   Ngày 2/3 đang ẩn công khai) ngay tại tầng Edge trước khi trả về trình duyệt!
 */

const DEFAULT_FIREBASE_PROJECT_ID = "dragon-livescore";
const DEFAULT_RTDB_URL = "https://dragon-livescore-default-rtdb.asia-southeast1.firebasedatabase.app";
const DEFAULT_RTDB_PATH = "dragon_livescore_tournament";
const DEFAULT_POCKETBASE_URL = "https://api.dragonlivescore.com";

const EDGE_TTL_SECONDS = 15;
const EDGE_SWR_SECONDS = 30;
const BROWSER_MAX_AGE_SECONDS = 5;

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

function decodeFirestoreValue(val) {
  if (!val || typeof val !== "object") return null;
  if ("nullValue" in val) return null;
  if ("booleanValue" in val) return Boolean(val.booleanValue);
  if ("integerValue" in val) return Number(val.integerValue);
  if ("doubleValue" in val) return Number(val.doubleValue);
  if ("stringValue" in val) return String(val.stringValue);
  if ("timestampValue" in val) {
    const ms = Date.parse(val.timestampValue);
    return Number.isFinite(ms) ? ms : val.timestampValue;
  }
  if ("arrayValue" in val) {
    const values = Array.isArray(val.arrayValue?.values) ? val.arrayValue.values : [];
    return values.map(decodeFirestoreValue);
  }
  if ("mapValue" in val) {
    return decodeFirestoreFields(val.mapValue?.fields || {});
  }
  return null;
}

function decodeFirestoreFields(fields) {
  const out = {};
  if (!fields || typeof fields !== "object") return out;
  for (const [k, v] of Object.entries(fields)) {
    out[k] = decodeFirestoreValue(v);
  }
  return out;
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

async function fetchFirestoreJson(url) {
  const resp = await fetch(url, {
    headers: { Accept: "application/json" }
  });
  if (resp.status === 404) return { status: 404, data: null };
  if (!resp.ok) {
    const err = new Error(`FIRESTORE_HTTP_${resp.status}`);
    err.status = resp.status;
    throw err;
  }
  return { status: 200, data: await resp.json() };
}

async function fetchCollectionDocsAll(baseDocUrl, subcollectionName) {
  const docsMap = {};
  let pageToken = "";
  for (let page = 0; page < 4; page++) {
    const q = new URLSearchParams({ pageSize: "200" });
    if (pageToken) q.set("pageToken", pageToken);
    const { status, data } = await fetchFirestoreJson(`${baseDocUrl}/${subcollectionName}?${q.toString()}`);
    if (status === 404 || !data) break;
    const docs = Array.isArray(data.documents) ? data.documents : [];
    for (const doc of docs) {
      const parts = String(doc.name || "").split("/");
      const id = parts[parts.length - 1];
      const decoded = decodeFirestoreFields(doc.fields || {});
      decoded.id = decoded.id || id;
      docsMap[decoded.id] = decoded;
    }
    if (!data.nextPageToken) break;
    pageToken = data.nextPageToken;
  }
  return docsMap;
}

async function loadTournamentFromFirestore(projectId, slug) {
  const baseDocUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    projectId
  )}/databases/(default)/documents/tournaments/${encodeURIComponent(slug)}`;

  const rootRes = await fetchFirestoreJson(baseDocUrl);
  if (rootRes.status === 404 || !rootRes.data?.fields) {
    return null;
  }

  const rootData = decodeFirestoreFields(rootRes.data.fields);
  if (rootData.storageLayout === "sharded_v2") {
    const fmt = String(rootData.settings?.formatType || "stroke_net");
    const isStroke = fmt.startsWith("stroke_");
    if (isStroke) {
      rootData.flights = await fetchCollectionDocsAll(baseDocUrl, "flights");
      rootData.matches = {};
    } else {
      rootData.matches = await fetchCollectionDocsAll(baseDocUrl, "matches");
      rootData.flights = {};
    }
  }
  return rootData;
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

async function handleLeaderboardRequest(request, env, ctx, url) {
  const slug = sanitizeSlug(url.searchParams.get("slug"));
  if (!slug) {
    return jsonResponse({ ok: false, error: "INVALID_SLUG" }, 400, { "Cache-Control": "no-store" });
  }

  const rawEngineParam = String(url.searchParams.get("engine") || "").trim().toLowerCase();
  const engineHint =
    rawEngineParam === "pocketbase" || rawEngineParam === "pb"
      ? "pocketbase"
      : rawEngineParam === "firestore"
        ? "firestore"
        : "rtdb";
  const cacheKeyUrl = new URL(url.origin + "/api/leaderboard");
  cacheKeyUrl.searchParams.set("slug", slug);
  cacheKeyUrl.searchParams.set("engine", engineHint);
  const cacheKey = new Request(cacheKeyUrl.toString(), { method: "GET" });

  const cache = caches.default;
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

  const projectId = String(env?.FIREBASE_PROJECT_ID || DEFAULT_FIREBASE_PROJECT_ID).trim();
  const rtdbUrl = String(env?.FIREBASE_RTDB_URL || DEFAULT_RTDB_URL).trim();
  const rtdbPath = String(env?.FIREBASE_TOURNAMENT_PATH || DEFAULT_RTDB_PATH).trim();
  const pbUrl = String(env?.POCKETBASE_URL || DEFAULT_POCKETBASE_URL).trim();

  let rawTournament = null;
  let sourceEngine = engineHint;

  try {
    if (engineHint === "pocketbase") {
      try {
        rawTournament = await loadTournamentFromPocketBase(pbUrl, slug);
      } catch (pbErr) {
        rawTournament = await loadTournamentFromRtdb(rtdbUrl, rtdbPath, slug);
        if (rawTournament) sourceEngine = "rtdb";
        else throw pbErr;
      }
      if (!rawTournament) {
        rawTournament = await loadTournamentFromRtdb(rtdbUrl, rtdbPath, slug);
        if (rawTournament) sourceEngine = "rtdb";
      }
    } else if (engineHint === "rtdb") {
      rawTournament = await loadTournamentFromRtdb(rtdbUrl, rtdbPath, slug);
      if (!rawTournament) {
        rawTournament = await loadTournamentFromFirestore(projectId, slug);
        if (rawTournament) sourceEngine = "firestore";
      }
    } else {
      try {
        rawTournament = await loadTournamentFromFirestore(projectId, slug);
      } catch (fsErr) {
        rawTournament = await loadTournamentFromRtdb(rtdbUrl, rtdbPath, slug);
        if (rawTournament) sourceEngine = "rtdb";
        else throw fsErr;
      }
      if (!rawTournament) {
        rawTournament = await loadTournamentFromRtdb(rtdbUrl, rtdbPath, slug);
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

  const response = jsonResponse(bodyPayload, 200, {
    "Cache-Control": `public, max-age=${BROWSER_MAX_AGE_SECONDS}, s-maxage=${EDGE_TTL_SECONDS}, stale-while-revalidate=${EDGE_SWR_SECONDS}`,
    "X-Edge-Cache": "MISS",
    "X-Source-Engine": sourceEngine
  });

  if (ctx && typeof ctx.waitUntil === "function") {
    ctx.waitUntil(cache.put(cacheKey, response.clone()));
  }
  return response;
}

async function handlePortalIndexRequest(request, env, ctx, url) {
  const cacheKey = new Request(url.origin + "/api/portal-index", { method: "GET" });
  const cache = caches.default;
  const cached = await cache.match(cacheKey);
  if (cached) {
    const h = new Headers(cached.headers);
    h.set("X-Edge-Cache", "HIT");
    return new Response(cached.body, { status: cached.status, headers: h });
  }

  const projectId = String(env?.FIREBASE_PROJECT_ID || DEFAULT_FIREBASE_PROJECT_ID).trim();
  const rtdbUrl = String(env?.FIREBASE_RTDB_URL || DEFAULT_RTDB_URL).trim();
  const rtdbPath = String(env?.FIREBASE_TOURNAMENT_PATH || DEFAULT_RTDB_PATH).trim();

  let rawData = null;
  let sourceEngine = "rtdb";

  // Ưu tiên đọc danh mục giải từ RTDB trước (0 Firestore reads!), tự fallback sang Firestore nếu chưa đồng bộ
  if (rtdbUrl) {
    try {
      const resp = await fetch(
        `${rtdbUrl.replace(/\/+$/, "")}/${encodeURIComponent(rtdbPath)}/system_config/tournaments_index.json`,
        { headers: { Accept: "application/json" } }
      );
      if (resp.ok) {
        const parsed = await resp.json();
        if (parsed && typeof parsed === "object") rawData = parsed;
      }
    } catch (e) {}
  }

  if (!rawData && projectId) {
    try {
      const docUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
        projectId
      )}/databases/(default)/documents/system_config/tournaments_index`;
      const res = await fetchFirestoreJson(docUrl);
      if (res.status === 200 && res.data?.fields) {
        rawData = decodeFirestoreFields(res.data.fields);
        sourceEngine = "firestore";
      }
    } catch (e) {}
  }

  const items = Array.isArray(rawData?.items)
    ? rawData.items.filter((it) => it && it.isPublicOnPortal === true)
    : [];

  const response = jsonResponse(
    { ok: true, sourceEngine, items, cachedAt: Date.now() },
    200,
    {
      "Cache-Control": "public, max-age=10, s-maxage=25, stale-while-revalidate=60",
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
