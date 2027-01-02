/**
 * ============================================================================
 * CLOUDFLARE PAGES EDGE WORKER — LEADERBOARD & PORTAL CACHE
 * ============================================================================
 * - Xử lý `/api/*` (cache bảng xếp hạng, scorecard, portal-index, manifest, og-image)
 *   và bơm thẻ Open Graph động cho các đường dẫn giải đấu (`/<slug>`, `/?t=<slug>`)
 *   để link chia sẻ trên Zalo/Messenger/Telegram hiển thị đúng tên, ngày, thể thức và ảnh giải.
 *   Toàn bộ file tĩnh (`/assets/*`, logo, CSS, `sw.js`, ...) vẫn được loại trừ trong `_routes.json`
 *   để đi thẳng qua CDN miễn phí không tốn request Worker.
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

const FRESH_COALESCE_TTL_SECONDS = 2;

const SETTINGS_LEADERBOARD_STRIP_KEYS = [
  "auditLog",
  "auditLogs",
  "backups",
  "backupHistory",
  "importDraft",
  "importDrafts",
  "excelImportDraft",
  "rawImport",
  "rawImportRows",
  "draftRoster",
  "setupDraft",
  "caddieNotes",
  "internalNotes",
  "internalSync",
  "syncDebug",
  "debugState",
  "migrationLog",
  "snapshots"
];

const SETTINGS_TV_STRIP_KEYS = [
  "caddieScoringMode",
  "autoLockEnabled",
  "autoLockDelaySeconds",
  "resultStatusReason",
  "resultStatusUpdatedBy"
];

const ENTITY_LEADERBOARD_STRIP_KEYS = [
  "pin",
  "pinHash",
  "caddieNote",
  "caddieNotes",
  "notes",
  "internalNote",
  "syncMeta",
  "internalSync",
  "auditLog",
  "history",
  "draftScores"
];

const ENTITY_TV_STRIP_KEYS = [
  "adminUnlockedOverride",
  "startHoleExplicit"
];

export function normalizeProjection(raw) {
  const val = String(raw || "").trim().toLowerCase();
  if (val === "leaderboard" || val === "tv") return val;
  return "full";
}

function normalizeScorecardType(raw) {
  const val = String(raw || "").trim().toLowerCase();
  if (val === "flight" || val === "match") return val;
  return "";
}

function hashStringShort(input) {
  const str = String(input || "");
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= ch + ((i & 0xff) << 1);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0");
}

export function computeWeakEtag(prefix, data) {
  const safePrefix = sanitizeSlug(prefix) || "dgl";
  const serialized = typeof data === "string" ? data : JSON.stringify(data);
  return `W/"${safePrefix}-${hashStringShort(serialized)}"`;
}

function stripWeakPrefix(tag) {
  const trimmed = String(tag || "").trim();
  if (trimmed.startsWith("W/") || trimmed.startsWith("w/")) {
    return trimmed.slice(2).trim();
  }
  return trimmed;
}

export function etagMatchesIfNoneMatch(ifNoneMatchHeader, etag) {
  const raw = String(ifNoneMatchHeader || "").trim();
  const target = stripWeakPrefix(etag);
  if (!raw || !target) return false;
  if (raw === "*") return true;
  const parts = raw.split(",");
  for (let i = 0; i < parts.length; i++) {
    const candidate = stripWeakPrefix(parts[i]);
    if (candidate === "*" || (candidate && candidate === target)) {
      return true;
    }
  }
  return false;
}

function shouldHideMatchPlayLaterDays(settings) {
  if (!settings || typeof settings !== "object") return false;
  const fmt = String(settings.formatType || "").trim().toLowerCase();
  if (fmt.startsWith("stroke_")) return false;
  return Boolean(settings.multiDayMatchPlay && !settings.showDay2Public);
}

export function isPeoriaFormat(formatType) {
  const fmt = String(formatType || "").trim().toLowerCase();
  return (
    fmt === "stroke_peoria" ||
    fmt === "stroke_double_peoria" ||
    fmt === "stroke_modified_peoria"
  );
}

export function shouldHidePeoriaResults(settings) {
  if (!settings || typeof settings !== "object") return false;
  if (!isPeoriaFormat(settings.formatType)) return false;
  if (settings.peoriaConfig && settings.peoriaConfig.revealPublic) return false;
  const status = String(settings.resultStatus || "").trim().toUpperCase();
  return status !== "OFFICIAL" && status !== "ARCHIVED";
}

function redactMatchForPrivacy(match) {
  const copy = { ...match };
  delete copy.pin;
  delete copy.pinHash;
  copy.teamAPlayers = [];
  copy.teamBPlayers = [];
  copy.holes = {};
  copy.scores = {};
  copy.startingUp = 0;
  copy.hiddenByPrivacy = true;
  return copy;
}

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

export function sanitizePublicTournamentPayload(raw, projection = "full") {
  if (!raw || typeof raw !== "object") return null;
  const proj = normalizeProjection(projection);
  const rawSettings = raw.settings && typeof raw.settings === "object" ? raw.settings : {};
  const settings = { ...rawSettings };
  const hasAdminPin = Boolean(settings.adminPin || settings.hasAdminPin);
  delete settings.adminPin;
  delete settings.pin;
  delete settings.pinHash;
  delete settings.privatePins;
  delete settings.pinClaims;
  settings.hasAdminPin = hasAdminPin;

  if (proj !== "full") {
    for (const key of SETTINGS_LEADERBOARD_STRIP_KEYS) {
      delete settings[key];
    }
    if (proj === "tv") {
      for (const key of SETTINGS_TV_STRIP_KEYS) {
        delete settings[key];
      }
    }
  }

  const hideLaterDays = shouldHideMatchPlayLaterDays(rawSettings);
  const hidePeoria = shouldHidePeoriaResults(rawSettings);
  if (hidePeoria) {
    const prevPeoria =
      settings.peoriaConfig && typeof settings.peoriaConfig === "object"
        ? settings.peoriaConfig
        : {};
    settings.peoriaConfig = { ...prevPeoria, hiddenHolesByCombo: {} };
    settings.peoriaHiddenByPrivacy = true;
  }

  const cleanEntityMapOrArray = (collection, isMatch) => {
    const result = {};
    const entries = Array.isArray(collection)
      ? collection.filter(Boolean).map((item, idx) => [item.id || `item_${idx}`, item])
      : collection && typeof collection === "object"
        ? Object.entries(collection)
        : [];

    for (const [key, item] of entries) {
      if (!item || typeof item !== "object") continue;
      let copy = { ...item, id: item.id || key };
      delete copy.pin;
      delete copy.pinHash;

      if (isMatch && hideLaterDays && Number(copy.day || 1) >= 2) {
        // Ẩn danh tính cặp đấu Ngày 2/3 trên API công khai khi BTC chưa bật showDay2Public
        copy = redactMatchForPrivacy(copy);
      } else if (!isMatch && hidePeoria) {
        // Ẩn điểm từng hố trên API công khai khi Peoria chưa công bố kết quả
        copy.scores = {};
      }

      if (proj !== "full") {
        for (const stripKey of ENTITY_LEADERBOARD_STRIP_KEYS) {
          delete copy[stripKey];
        }
        if (proj === "tv") {
          for (const tvKey of ENTITY_TV_STRIP_KEYS) {
            delete copy[tvKey];
          }
        }
      }
      result[copy.id] = copy;
    }
    return result;
  };

  const rev = Number(raw.rev ?? raw.revision) || 0;
  return {
    schemaVersion: Number(raw.schemaVersion) || 6,
    storageLayout: raw.storageLayout || "legacy_v1",
    rev,
    revision: rev,
    projection: proj,
    settings,
    flights: cleanEntityMapOrArray(raw.flights, false),
    matches: cleanEntityMapOrArray(raw.matches, true),
    updatedAt: Number(raw.updatedAt) || 0,
    servedByEdge: true
  };
}

export function projectPortalIndexItem(raw) {
  if (!raw || typeof raw !== "object") return null;
  const slug = sanitizeSlug(raw.slug || raw.id);
  if (!slug) return null;
  const courseCombo = String(raw.courseCombo || "AB").trim() || "AB";
  const projected = {
    slug,
    name: String(raw.name || slug).trim(),
    subtitle: String(raw.subtitle || "Dragon Golf Links").trim(),
    startDate: String(raw.startDate || "").trim(),
    endDate: String(raw.endDate || "").trim(),
    dateRangeText: String(raw.dateRangeText || "").trim(),
    formatType: String(raw.formatType || "stroke_net").trim(),
    courseCombo,
    activeCourseCombos: Array.isArray(raw.activeCourseCombos) && raw.activeCourseCombos.length > 0
      ? raw.activeCourseCombos
      : [courseCombo],
    bannerThumbUrl: String(raw.bannerThumbUrl || "").trim(),
    isPublicOnPortal: Boolean(raw.isPublicOnPortal === true),
    status: String(raw.status || "active").trim(),
    createdAt: Number(raw.createdAt) || Number(raw.updatedAt) || 0,
    updatedAt: Number(raw.updatedAt) || 0
  };
  if (raw.pbId) {
    projected.pbId = String(raw.pbId).trim();
  }
  return projected;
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
  return { data: val, etag: "", revision: Number(val.rev ?? val.revision) || 0, projection: "full" };
}

async function loadTournamentFromPocketBase(pbUrl, slug, { projection = "full" } = {}) {
  const base = String(pbUrl || "").trim().replace(/\/+$/, "");
  if (!base) return null;
  const proj = normalizeProjection(projection);
  const query = proj !== "full" ? `?projection=${encodeURIComponent(proj)}` : "";
  const endpoint = `${base}/api/dgl/public/${encodeURIComponent(slug)}${query}`;
  const resp = await fetch(endpoint, { headers: { Accept: "application/json" } });
  if (resp.status === 404) return null;
  if (!resp.ok) {
    throw new Error(`PB_HTTP_${resp.status}`);
  }
  const upstreamEtag = resp.headers?.get?.("ETag") || "";
  const upstreamRevHeader = resp.headers?.get?.("X-Tournament-Revision") || "";
  const json = await resp.json();
  if (!json?.ok || !json?.data || typeof json.data !== "object") return null;
  const revision = Number(json.revision ?? json.data.rev ?? upstreamRevHeader) || 0;
  return {
    data: json.data,
    etag: upstreamEtag || String(json.etag || ""),
    revision,
    projection: normalizeProjection(json.projection || json.data.projection || "full")
  };
}

async function loadScorecardFromPocketBase(pbUrl, slug, entityId, entityType) {
  const base = String(pbUrl || "").trim().replace(/\/+$/, "");
  if (!base) return null;
  const query = entityType ? `?type=${encodeURIComponent(entityType)}` : "";
  const endpoint = `${base}/api/dgl/public/${encodeURIComponent(slug)}/scorecard/${encodeURIComponent(entityId)}${query}`;
  const resp = await fetch(endpoint, { headers: { Accept: "application/json" } });
  if (resp.status === 404) return { notFound: true };
  if (resp.status === 403) {
    const errJson = await resp.json().catch(() => ({}));
    const respType = normalizeScorecardType(errJson?.entityType || entityType) || "match";
    if (respType === "flight") {
      const flightData =
        errJson?.data && typeof errJson.data === "object"
          ? { ...errJson.data, scores: {} }
          : { id: entityId, scores: {} };
      delete flightData.pin;
      delete flightData.pinHash;
      return {
        hiddenByPrivacy: false,
        peoriaHiddenByPrivacy: true,
        entityType: "flight",
        entityId: errJson?.entityId || entityId,
        data: flightData,
        settings:
          errJson?.settings && typeof errJson.settings === "object"
            ? {
                ...errJson.settings,
                peoriaConfig: {
                  ...(errJson.settings.peoriaConfig && typeof errJson.settings.peoriaConfig === "object"
                    ? errJson.settings.peoriaConfig
                    : {}),
                  hiddenHolesByCombo: {}
                },
                peoriaHiddenByPrivacy: true
              }
            : undefined
      };
    }
    return {
      hiddenByPrivacy: true,
      entityType: respType,
      entityId: errJson?.entityId || entityId,
      data: redactMatchForPrivacy(errJson?.data || { id: entityId })
    };
  }
  if (!resp.ok) {
    throw new Error(`PB_HTTP_${resp.status}`);
  }
  const upstreamEtag = resp.headers?.get?.("ETag") || "";
  const upstreamRevHeader = resp.headers?.get?.("X-Tournament-Revision") || "";
  const json = await resp.json();
  if (!json?.ok || !json?.data || typeof json.data !== "object") return { notFound: true };
  const resolvedType = normalizeScorecardType(json.entityType || entityType) || "flight";
  const redactedSettings =
    json.settings && typeof json.settings === "object"
      ? shouldHidePeoriaResults(json.settings)
        ? {
            ...json.settings,
            peoriaConfig: {
              ...(json.settings.peoriaConfig && typeof json.settings.peoriaConfig === "object"
                ? json.settings.peoriaConfig
                : {}),
              hiddenHolesByCombo: {}
            },
            peoriaHiddenByPrivacy: true
          }
        : json.settings
      : undefined;
  return {
    entityType: resolvedType,
    entityId: json.entityId || entityId,
    data: json.data,
    settings: redactedSettings,
    peoriaHiddenByPrivacy: Boolean(json.peoriaHiddenByPrivacy || redactedSettings?.peoriaHiddenByPrivacy),
    etag: upstreamEtag || String(json.etag || ""),
    revision: Number(json.revision ?? upstreamRevHeader) || 0,
    hiddenByPrivacy: Boolean(resolvedType === "match" && json.data.hiddenByPrivacy)
  };
}

async function loadPortalIndexFromPocketBase(pbUrl, { page, perPage, hasExplicitPage, hasExplicitPerPage } = {}) {
  const base = String(pbUrl || "").trim().replace(/\/+$/, "");
  if (!base) return null;
  const params = new URLSearchParams();
  if (hasExplicitPage) params.set("page", String(page));
  if (hasExplicitPerPage || hasExplicitPage) params.set("perPage", String(perPage));
  const qs = params.toString();
  const resp = await fetch(`${base}/api/dgl/portal-index${qs ? `?${qs}` : ""}`, {
    headers: { Accept: "application/json" }
  });
  if (!resp.ok) return null;
  const json = await resp.json();
  const list = Array.isArray(json?.items) ? json.items : Array.isArray(json?.tournaments) ? json.tournaments : null;
  if (!json?.ok || !list) return null;
  return {
    items: list,
    updatedAt: Number(json.updatedAt) || 0,
    paginatedByUpstream: typeof json.totalItems === "number",
    totalItems: typeof json.totalItems === "number" ? json.totalItems : list.length,
    totalPages: typeof json.totalPages === "number" ? json.totalPages : undefined,
    hasMore: typeof json.hasMore === "boolean" ? json.hasMore : undefined
  };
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

function buildNotModifiedResponse(headersObj) {
  return new Response(null, {
    status: 304,
    headers: {
      "X-Content-Type-Options": "nosniff",
      "Access-Control-Allow-Origin": "*",
      ...headersObj
    }
  });
}

async function handleLeaderboardRequest(request, env, ctx, url) {
  const slug = sanitizeSlug(url.searchParams.get("slug"));
  if (!slug) {
    return jsonResponse({ ok: false, error: "INVALID_SLUG" }, 400, { "Cache-Control": "no-store" });
  }

  const rawEngineParam = String(url.searchParams.get("engine") || "").trim().toLowerCase();
  const engineHint = rawEngineParam === "rtdb" || rawEngineParam === "realtime" ? "rtdb" : "pocketbase";
  const projection = normalizeProjection(url.searchParams.get("projection"));
  const wantsFresh =
    url.searchParams.get("fresh") === "1" ||
    String(url.searchParams.get("fresh") || "").toLowerCase() === "true";
  const bypassEdgeRead = wantsFresh && engineHint === "pocketbase";
  const clientIfNoneMatch = request.headers?.get?.("If-None-Match") || "";

  const cacheKeyUrl = new URL(url.origin + "/api/leaderboard");
  cacheKeyUrl.searchParams.set("slug", slug);
  cacheKeyUrl.searchParams.set("engine", engineHint);
  if (projection !== "full") {
    cacheKeyUrl.searchParams.set("projection", projection);
  }
  const cacheKey = new Request(cacheKeyUrl.toString(), { method: "GET" });

  const freshCacheKeyUrl = new URL(cacheKeyUrl.toString());
  freshCacheKeyUrl.searchParams.set("__fresh", "1");
  const freshCacheKey = new Request(freshCacheKeyUrl.toString(), { method: "GET" });

  const cache = caches.default;
  if (bypassEdgeRead) {
    const freshCached = await cache.match(freshCacheKey);
    if (freshCached) {
      const cachedEtag = freshCached.headers.get("ETag") || "";
      if (clientIfNoneMatch && cachedEtag && etagMatchesIfNoneMatch(clientIfNoneMatch, cachedEtag)) {
        const notModHeaders = {
          "X-Edge-Cache": "FRESH-HIT",
          "Server-Timing": "edge;desc=FRESH-HIT",
          ETag: cachedEtag,
          "Cache-Control": "no-store",
          Vary: "If-None-Match",
          "Access-Control-Allow-Origin": "*"
        };
        const cachedRev = freshCached.headers.get("X-Tournament-Revision");
        if (cachedRev !== null) notModHeaders["X-Tournament-Revision"] = cachedRev;
        const cachedSource = freshCached.headers.get("X-Source-Engine");
        if (cachedSource) notModHeaders["X-Source-Engine"] = cachedSource;
        return buildNotModifiedResponse(notModHeaders);
      }
      const freshHitHeaders = new Headers(freshCached.headers);
      freshHitHeaders.set("Cache-Control", "no-store");
      freshHitHeaders.set("X-Edge-Cache", "FRESH-HIT");
      freshHitHeaders.set("Server-Timing", "edge;desc=FRESH-HIT");
      return new Response(freshCached.body, {
        status: freshCached.status,
        headers: freshHitHeaders
      });
    }
  } else {
    const cached = await cache.match(cacheKey);
    if (cached) {
      const cachedEtag = cached.headers.get("ETag") || "";
      if (clientIfNoneMatch && cachedEtag && etagMatchesIfNoneMatch(clientIfNoneMatch, cachedEtag)) {
        const notModHeaders = {
          "X-Edge-Cache": "HIT",
          "Server-Timing": "edge;desc=HIT",
          ETag: cachedEtag,
          "Cache-Control": cached.headers.get("Cache-Control") || "public, max-age=0, s-maxage=4, stale-while-revalidate=5",
          Vary: "If-None-Match",
          "Access-Control-Allow-Origin": "*"
        };
        const cachedRev = cached.headers.get("X-Tournament-Revision");
        if (cachedRev !== null) notModHeaders["X-Tournament-Revision"] = cachedRev;
        const cachedSource = cached.headers.get("X-Source-Engine");
        if (cachedSource) notModHeaders["X-Source-Engine"] = cachedSource;
        return buildNotModifiedResponse(notModHeaders);
      }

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

  let upstreamResult = null;
  let sourceEngine = engineHint;

  try {
    if (engineHint === "rtdb") {
      try {
        upstreamResult = await loadTournamentFromRtdb(rtdbUrl, rtdbPath, slug);
      } catch (rtdbErr) {
        upstreamResult = await loadTournamentFromPocketBase(pbUrl, slug, { projection });
        if (upstreamResult) sourceEngine = "pocketbase";
        else throw rtdbErr;
      }
      if (!upstreamResult) {
        upstreamResult = await loadTournamentFromPocketBase(pbUrl, slug, { projection }).catch(() => null);
        if (upstreamResult) sourceEngine = "pocketbase";
      }
    } else {
      try {
        upstreamResult = await loadTournamentFromPocketBase(pbUrl, slug, { projection });
      } catch (pbErr) {
        upstreamResult = await loadTournamentFromRtdb(rtdbUrl, rtdbPath, slug);
        if (upstreamResult) sourceEngine = "rtdb";
        else throw pbErr;
      }
      if (!upstreamResult) {
        upstreamResult = await loadTournamentFromRtdb(rtdbUrl, rtdbPath, slug).catch(() => null);
        if (upstreamResult) sourceEngine = "rtdb";
      }
    }
  } catch (err) {
    return jsonResponse(
      { ok: false, error: err?.message || "UPSTREAM_ERROR" },
      502,
      { "Cache-Control": "no-store" }
    );
  }

  const rawTournament = upstreamResult?.data || null;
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
      if (bypassEdgeRead) {
        const freshNotFound = jsonResponse(
          { ok: false, notFound: true, slug },
          404,
          {
            "Cache-Control": `public, max-age=0, s-maxage=${FRESH_COALESCE_TTL_SECONDS}`,
            "X-Edge-Cache": "FRESH-HIT"
          }
        );
        ctx.waitUntil(cache.put(freshCacheKey, freshNotFound));
      }
    }
    return notFoundResp;
  }

  const sanitized = sanitizePublicTournamentPayload(rawTournament, projection);
  const revision = Number(sanitized.revision || upstreamResult?.revision) || 0;
  sanitized.rev = revision;
  sanitized.revision = revision;

  // Compute deterministic ETag excluding ephemeral timestamps (`cachedAt`, fallback `Date.now()`)
  const canReuseUpstreamEtag =
    sourceEngine === "pocketbase" &&
    Boolean(upstreamResult?.etag) &&
    upstreamResult?.projection === projection;
  const etag = canReuseUpstreamEtag
    ? upstreamResult.etag
    : computeWeakEtag(`${slug}-${projection}`, {
        schemaVersion: sanitized.schemaVersion,
        storageLayout: sanitized.storageLayout,
        revision,
        projection,
        settings: sanitized.settings,
        flights: sanitized.flights,
        matches: sanitized.matches,
        updatedAt: Number(rawTournament.updatedAt) || 0
      });

  const bodyPayload = {
    ok: true,
    slug,
    sourceEngine,
    revision,
    etag,
    projection,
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
    ETag: etag,
    "X-Tournament-Revision": String(revision),
    Vary: "If-None-Match",
    "X-Edge-Cache": "MISS",
    "X-Source-Engine": sourceEngine,
    "Access-Control-Allow-Origin": "*"
  });

  if (ctx && typeof ctx.waitUntil === "function") {
    ctx.waitUntil(cache.put(cacheKey, cacheableResponse.clone()));
    if (bypassEdgeRead) {
      const freshCoalesceResp = jsonResponse(bodyPayload, 200, {
        "Cache-Control": `public, max-age=0, s-maxage=${FRESH_COALESCE_TTL_SECONDS}`,
        ETag: etag,
        "X-Tournament-Revision": String(revision),
        Vary: "If-None-Match",
        "X-Edge-Cache": "FRESH-HIT",
        "X-Source-Engine": sourceEngine,
        "Access-Control-Allow-Origin": "*"
      });
      ctx.waitUntil(cache.put(freshCacheKey, freshCoalesceResp));
    }
  }

  if (clientIfNoneMatch && etagMatchesIfNoneMatch(clientIfNoneMatch, etag)) {
    return buildNotModifiedResponse({
      "Cache-Control": bypassEdgeRead ? "no-store" : cacheControlHeader,
      ETag: etag,
      "X-Tournament-Revision": String(revision),
      Vary: "If-None-Match",
      "X-Edge-Cache": bypassEdgeRead ? "BYPASS" : "MISS",
      "X-Source-Engine": sourceEngine
    });
  }

  if (bypassEdgeRead) {
    return jsonResponse(bodyPayload, 200, {
      "Cache-Control": "no-store",
      ETag: etag,
      "X-Tournament-Revision": String(revision),
      Vary: "If-None-Match",
      "X-Edge-Cache": "BYPASS",
      "X-Source-Engine": sourceEngine,
      "Access-Control-Allow-Origin": "*"
    });
  }
  return cacheableResponse;
}

async function handleScorecardRequest(request, env, ctx, url) {
  const slug = sanitizeSlug(url.searchParams.get("slug"));
  const entityId = String(url.searchParams.get("id") || url.searchParams.get("entityId") || "").trim();
  const entityType = normalizeScorecardType(url.searchParams.get("type"));
  if (!slug || !entityId || !/^[a-zA-Z0-9_.:-]{1,80}$/.test(entityId)) {
    return jsonResponse({ ok: false, error: "INVALID_PARAMS" }, 400, { "Cache-Control": "no-store" });
  }

  const rawEngineParam = String(url.searchParams.get("engine") || "").trim().toLowerCase();
  const engineHint = rawEngineParam === "rtdb" || rawEngineParam === "realtime" ? "rtdb" : "pocketbase";
  const clientIfNoneMatch = request.headers?.get?.("If-None-Match") || "";

  const cacheKeyUrl = new URL(url.origin + "/api/scorecard");
  cacheKeyUrl.searchParams.set("slug", slug);
  cacheKeyUrl.searchParams.set("id", entityId);
  cacheKeyUrl.searchParams.set("type", entityType || "auto");
  cacheKeyUrl.searchParams.set("engine", engineHint);
  const cacheKey = new Request(cacheKeyUrl.toString(), { method: "GET" });

  const cache = caches.default;
  const cached = await cache.match(cacheKey);
  if (cached) {
    const cachedEtag = cached.headers.get("ETag") || "";
    if (clientIfNoneMatch && cachedEtag && etagMatchesIfNoneMatch(clientIfNoneMatch, cachedEtag)) {
      const notModHeaders = {
        "X-Edge-Cache": "HIT",
        "Server-Timing": "edge;desc=HIT",
        ETag: cachedEtag,
        "Cache-Control": cached.headers.get("Cache-Control") || "public, max-age=0, s-maxage=4, stale-while-revalidate=5",
        Vary: "If-None-Match",
        "Access-Control-Allow-Origin": "*"
      };
      const cachedRev = cached.headers.get("X-Tournament-Revision");
      if (cachedRev !== null) notModHeaders["X-Tournament-Revision"] = cachedRev;
      const cachedSourceEngine = cached.headers.get("X-Source-Engine");
      if (cachedSourceEngine) notModHeaders["X-Source-Engine"] = cachedSourceEngine;
      return buildNotModifiedResponse(notModHeaders);
    }
    const hitHeaders = new Headers(cached.headers);
    hitHeaders.set("X-Edge-Cache", "HIT");
    hitHeaders.set("Server-Timing", "edge;desc=HIT");
    return new Response(cached.body, { status: cached.status, headers: hitHeaders });
  }

  const pbUrl = String(env?.POCKETBASE_URL || DEFAULT_POCKETBASE_URL).trim();
  const rtdbUrl = String(env?.FIREBASE_RTDB_URL || DEFAULT_RTDB_URL).trim();
  const rtdbPath = String(env?.FIREBASE_TOURNAMENT_PATH || DEFAULT_RTDB_PATH).trim();

  const extractFromRtdb = async () => {
    const rtdbRes = await loadTournamentFromRtdb(rtdbUrl, rtdbPath, slug);
    const raw = rtdbRes?.data;
    if (!raw) return { notFound: true };
    const sanitized = sanitizePublicTournamentPayload(raw, "full");
    const tryOrder = entityType ? [entityType] : ["flight", "match"];
    for (const t of tryOrder) {
      const bucket = t === "match" ? sanitized.matches : sanitized.flights;
      if (bucket && bucket[entityId]) {
        const entity = bucket[entityId];
        return {
          entityType: t,
          entityId,
          data: entity,
          settings: sanitized.settings,
          peoriaHiddenByPrivacy: Boolean(t === "flight" && sanitized.settings?.peoriaHiddenByPrivacy),
          revision: sanitized.revision || 0,
          etag: "",
          hiddenByPrivacy: Boolean(t === "match" && entity.hiddenByPrivacy)
        };
      }
    }
    return { notFound: true };
  };

  let result = null;
  let sourceEngine = engineHint;
  try {
    if (engineHint === "rtdb") {
      try {
        result = await extractFromRtdb();
      } catch (rtdbErr) {
        result = await loadScorecardFromPocketBase(pbUrl, slug, entityId, entityType);
        if (result && !result.notFound) sourceEngine = "pocketbase";
        else throw rtdbErr;
      }
      if (!result || result.notFound) {
        const pbAlt = await loadScorecardFromPocketBase(pbUrl, slug, entityId, entityType).catch(() => null);
        if (pbAlt && !pbAlt.notFound) {
          result = pbAlt;
          sourceEngine = "pocketbase";
        }
      }
    } else {
      try {
        result = await loadScorecardFromPocketBase(pbUrl, slug, entityId, entityType);
      } catch (pbErr) {
        result = await extractFromRtdb();
        if (result && !result.notFound) sourceEngine = "rtdb";
        else throw pbErr;
      }
      if (!result || result.notFound) {
        const rtdbAlt = await extractFromRtdb().catch(() => null);
        if (rtdbAlt && !rtdbAlt.notFound) {
          result = rtdbAlt;
          sourceEngine = "rtdb";
        }
      }
    }
  } catch (err) {
    return jsonResponse(
      { ok: false, error: err?.message || "UPSTREAM_ERROR" },
      502,
      { "Cache-Control": "no-store" }
    );
  }

  if (!result || result.notFound) {
    const notFoundResp = jsonResponse(
      { ok: false, notFound: true, slug, entityId },
      404,
      { "Cache-Control": "public, max-age=3, s-maxage=8", "X-Edge-Cache": "MISS" }
    );
    if (ctx && typeof ctx.waitUntil === "function") {
      ctx.waitUntil(cache.put(cacheKey, notFoundResp.clone()));
    }
    return notFoundResp;
  }

  if (result.hiddenByPrivacy && result.entityType !== "flight") {
    return jsonResponse(
      {
        ok: false,
        error: "DAY_HIDDEN",
        hiddenByPrivacy: true,
        slug,
        entityType: result.entityType || "match",
        entityId,
        data: redactMatchForPrivacy(result.data || { id: entityId })
      },
      403,
      { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" }
    );
  }

  const cleanEntity = { ...result.data };
  delete cleanEntity.pin;
  delete cleanEntity.pinHash;
  if (result.peoriaHiddenByPrivacy && result.entityType === "flight") {
    cleanEntity.scores = {};
  }

  const revision = Number(result.revision) || 0;
  const etag = result.etag || computeWeakEtag(`${slug}-${entityId}`, {
    entityType: result.entityType,
    revision,
    peoriaHiddenByPrivacy: Boolean(result.peoriaHiddenByPrivacy),
    data: cleanEntity
  });

  const isPb = sourceEngine === "pocketbase";
  const cacheControlHeader = isPb
    ? `public, max-age=${PB_BROWSER_MAX_AGE_SECONDS}, s-maxage=${PB_EDGE_TTL_SECONDS}, stale-while-revalidate=${PB_EDGE_SWR_SECONDS}`
    : `public, max-age=${RTDB_BROWSER_MAX_AGE_SECONDS}, s-maxage=${RTDB_EDGE_TTL_SECONDS}, stale-while-revalidate=${RTDB_EDGE_SWR_SECONDS}`;

  const bodyPayload = {
    ok: true,
    slug,
    sourceEngine,
    entityType: result.entityType,
    entityId: result.entityId || entityId,
    revision,
    etag,
    cachedAt: Date.now(),
    data: cleanEntity
  };
  if (result.peoriaHiddenByPrivacy) {
    bodyPayload.peoriaHiddenByPrivacy = true;
  }
  if (result.settings && typeof result.settings === "object") {
    bodyPayload.settings = result.settings;
  }

  const response = jsonResponse(bodyPayload, 200, {
    "Cache-Control": cacheControlHeader,
    ETag: etag,
    "X-Tournament-Revision": String(revision),
    Vary: "If-None-Match",
    "X-Edge-Cache": "MISS",
    "X-Source-Engine": sourceEngine,
    "Access-Control-Allow-Origin": "*"
  });

  if (ctx && typeof ctx.waitUntil === "function") {
    ctx.waitUntil(cache.put(cacheKey, response.clone()));
  }

  if (clientIfNoneMatch && etagMatchesIfNoneMatch(clientIfNoneMatch, etag)) {
    return buildNotModifiedResponse({
      "Cache-Control": cacheControlHeader,
      ETag: etag,
      "X-Tournament-Revision": String(revision),
      Vary: "If-None-Match",
      "X-Edge-Cache": "MISS",
      "X-Source-Engine": sourceEngine
    });
  }

  return response;
}

async function handlePortalIndexRequest(request, env, ctx, url) {
  const rawEngineParam = String(url.searchParams.get("engine") || "").trim().toLowerCase();
  const engineHint = rawEngineParam === "rtdb" || rawEngineParam === "realtime" ? "rtdb" : "pocketbase";
  const hasExplicitPage = url.searchParams.has("page") && String(url.searchParams.get("page") || "").trim() !== "";
  const hasExplicitPerPage = url.searchParams.has("perPage") && String(url.searchParams.get("perPage") || "").trim() !== "";
  const page = hasExplicitPage ? Math.max(1, parseInt(url.searchParams.get("page"), 10) || 1) : 1;
  const defaultPerPage = hasExplicitPage ? 24 : 200;
  const rawPerPage = hasExplicitPerPage ? parseInt(url.searchParams.get("perPage"), 10) : defaultPerPage;
  const perPage = Math.min(200, Math.max(1, Number.isFinite(rawPerPage) ? rawPerPage : defaultPerPage));
  const wantsFresh =
    url.searchParams.get("fresh") === "1" ||
    String(url.searchParams.get("fresh") || "").toLowerCase() === "true";
  const clientIfNoneMatch = request.headers?.get?.("If-None-Match") || "";

  const cacheKeyUrl = new URL(url.origin + "/api/portal-index");
  cacheKeyUrl.searchParams.set("engine", engineHint);
  cacheKeyUrl.searchParams.set("page", String(page));
  cacheKeyUrl.searchParams.set("perPage", String(perPage));
  const cacheKey = new Request(cacheKeyUrl.toString(), { method: "GET" });
  const freshCacheKeyUrl = new URL(cacheKeyUrl.toString());
  freshCacheKeyUrl.searchParams.set("__fresh", "1");
  const freshCacheKey = new Request(freshCacheKeyUrl.toString(), { method: "GET" });

  const cache = caches.default;
  const cached = wantsFresh ? await cache.match(freshCacheKey) : await cache.match(cacheKey);
  if (cached) {
    const cachedEtag = cached.headers.get("ETag") || "";
    const hitMode = wantsFresh ? "FRESH-HIT" : "HIT";
    if (clientIfNoneMatch && cachedEtag && etagMatchesIfNoneMatch(clientIfNoneMatch, cachedEtag)) {
      return buildNotModifiedResponse({
        "X-Edge-Cache": hitMode,
        ETag: cachedEtag,
        "Cache-Control": wantsFresh
          ? "no-store"
          : cached.headers.get("Cache-Control") || "public, max-age=0, s-maxage=10, stale-while-revalidate=20",
        Vary: "If-None-Match",
        "X-Source-Engine": cached.headers.get("X-Source-Engine") || engineHint
      });
    }
    const h = new Headers(cached.headers);
    if (wantsFresh) {
      h.set("Cache-Control", "no-store");
    }
    h.set("X-Edge-Cache", hitMode);
    return new Response(cached.body, { status: cached.status, headers: h });
  }

  const pbUrl = String(env?.POCKETBASE_URL || DEFAULT_POCKETBASE_URL).trim();
  const rtdbUrl = String(env?.FIREBASE_RTDB_URL || DEFAULT_RTDB_URL).trim();
  const rtdbPath = String(env?.FIREBASE_TOURNAMENT_PATH || DEFAULT_RTDB_PATH).trim();

  let rawData = null;
  let sourceEngine = engineHint;
  const pbPageOpts = { page, perPage, hasExplicitPage, hasExplicitPerPage };

  // Ưu tiên đọc từ PocketBase (chính), tự động fallback sang RTDB dự phòng (hoặc ngược lại khi ?engine=rtdb)
  if (engineHint === "rtdb") {
    try {
      rawData = await loadPortalIndexFromRtdb(rtdbUrl, rtdbPath);
    } catch (e) {}
    if (!rawData && pbUrl) {
      try {
        rawData = await loadPortalIndexFromPocketBase(pbUrl, pbPageOpts);
        if (rawData) sourceEngine = "pocketbase";
      } catch (e) {}
    }
  } else {
    try {
      rawData = await loadPortalIndexFromPocketBase(pbUrl, pbPageOpts);
    } catch (e) {}
    if (!rawData && rtdbUrl) {
      try {
        rawData = await loadPortalIndexFromRtdb(rtdbUrl, rtdbPath);
        if (rawData) sourceEngine = "rtdb";
      } catch (e) {}
    }
  }

  const rawList = Array.isArray(rawData?.items)
    ? rawData.items
    : rawData?.items && typeof rawData.items === "object"
      ? Object.values(rawData.items)
      : [];

  const projectedPublic = rawList
    .map((it) => projectPortalIndexItem(it))
    .filter((it) => it && it.isPublicOnPortal === true);

  let items;
  let totalItems;
  let totalPages;
  let hasMore;

  if (rawData?.paginatedByUpstream) {
    items = projectedPublic;
    totalItems = Number(rawData.totalItems) || items.length;
    totalPages = Number(rawData.totalPages) || Math.max(1, Math.ceil(totalItems / perPage));
    hasMore = typeof rawData.hasMore === "boolean" ? rawData.hasMore : page < totalPages;
  } else {
    projectedPublic.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    totalItems = projectedPublic.length;
    totalPages = Math.max(1, Math.ceil(totalItems / perPage));
    hasMore = page < totalPages;
    const startIdx = (page - 1) * perPage;
    items = projectedPublic.slice(startIdx, startIdx + perPage);
  }

  const etag = computeWeakEtag(`portal-${page}-${perPage}`, {
    page,
    perPage,
    totalItems,
    items
  });

  const portalCacheControl =
    sourceEngine === "pocketbase"
      ? "public, max-age=0, s-maxage=10, stale-while-revalidate=20"
      : "public, max-age=10, s-maxage=25, stale-while-revalidate=60";

  const response = jsonResponse(
    {
      ok: true,
      sourceEngine,
      items,
      page,
      perPage,
      totalItems,
      totalPages,
      hasMore,
      etag,
      cachedAt: Date.now()
    },
    200,
    {
      "Cache-Control": portalCacheControl,
      ETag: etag,
      Vary: "If-None-Match",
      "X-Edge-Cache": "MISS",
      "X-Source-Engine": sourceEngine,
      "Access-Control-Allow-Origin": "*"
    }
  );
  if (ctx && typeof ctx.waitUntil === "function") {
    ctx.waitUntil(cache.put(cacheKey, response.clone()));
    if (wantsFresh) {
      const freshResp = response.clone();
      const freshHeaders = new Headers(freshResp.headers);
      freshHeaders.set("Cache-Control", `public, max-age=0, s-maxage=${FRESH_COALESCE_TTL_SECONDS}`);
      freshHeaders.set("X-Edge-Cache", "FRESH-HIT");
      ctx.waitUntil(cache.put(freshCacheKey, new Response(freshResp.body, { status: freshResp.status, headers: freshHeaders })));
    }
  }

  if (clientIfNoneMatch && etagMatchesIfNoneMatch(clientIfNoneMatch, etag)) {
    return buildNotModifiedResponse({
      "Cache-Control": portalCacheControl,
      ETag: etag,
      Vary: "If-None-Match",
      "X-Edge-Cache": "MISS",
      "X-Source-Engine": sourceEngine
    });
  }

  if (wantsFresh) {
    return jsonResponse(
      {
        ok: true,
        sourceEngine,
        items,
        page,
        perPage,
        totalItems,
        totalPages,
        hasMore,
        etag,
        cachedAt: Date.now()
      },
      200,
      {
        "Cache-Control": "no-store",
        ETag: etag,
        Vary: "If-None-Match",
        "X-Edge-Cache": "BYPASS",
        "X-Source-Engine": sourceEngine,
        "Access-Control-Allow-Origin": "*"
      }
    );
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

function sanitizeManifestLabel(raw, maxLen) {
  const cleaned = String(raw || "")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

export function buildDynamicManifest(url) {
  const slug = sanitizeSlug(url?.searchParams?.get("t") || "");
  const rawUi = String(url?.searchParams?.get("caddieUi") || "").trim().toLowerCase();
  const caddieUi = rawUi === "v1" || rawUi === "v2" ? rawUi : "";
  const customName = sanitizeManifestLabel(url?.searchParams?.get("name") || "", 80);

  let startUrl = slug ? `/${encodeURIComponent(slug)}` : "/";
  if (caddieUi) {
    startUrl += `?caddieUi=${encodeURIComponent(caddieUi)}`;
  }

  const name = customName ? `${customName} • Dragon Score` : "Dragon Golf Links • Live Score";
  const shortName = customName ? sanitizeManifestLabel(customName, 24) : "Dragon Score";

  return {
    id: slug ? `/${encodeURIComponent(slug)}` : "/",
    name,
    short_name: shortName,
    description: customName
      ? `Live Score trực tuyến — ${customName} • Dragon Golf Links`
      : "Hệ thống Live Score trực tuyến 27 hố — Dragon Golf Links",
    start_url: startUrl,
    scope: "/",
    display: "standalone",
    orientation: "any",
    background_color: "#051814",
    theme_color: "#051814",
    lang: "vi",
    icons: [
      {
        src: "/logo-dragon.jpg",
        sizes: "192x192",
        type: "image/jpeg",
        purpose: "any"
      },
      {
        src: "/logo-dragon.jpg",
        sizes: "512x512",
        type: "image/jpeg",
        purpose: "any"
      }
    ]
  };
}

function handleManifestRequest(request, url) {
  const manifest = buildDynamicManifest(url);
  const body = request.method === "HEAD" ? null : JSON.stringify(manifest);
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "application/manifest+json; charset=utf-8",
      "Cache-Control": "public, max-age=300, s-maxage=300",
      "X-Content-Type-Options": "nosniff"
    }
  });
}

const OG_UPSTREAM_TIMEOUT_MS = 2000;
const OG_META_EDGE_TTL_SECONDS = 60;
const OG_META_EDGE_SWR_SECONDS = 300;
const OG_IMAGE_EDGE_TTL_SECONDS = 600;
const OG_IMAGE_EDGE_SWR_SECONDS = 3600;

function escapeHtmlAttr(raw) {
  return String(raw == null ? "" : raw)
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function formatIsoDateVN(raw) {
  const s = String(raw || "").trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (!m) return "";
  return `${m[3]}/${m[2]}/${m[1]}`;
}

function formatDateRangeForOg(settings) {
  const direct = sanitizeManifestLabel(settings?.dateRangeText || "", 60);
  if (direct) return direct;
  const start = formatIsoDateVN(settings?.startDate);
  const end = formatIsoDateVN(settings?.endDate);
  if (start && end && start !== end) {
    return `${start} – ${end}`;
  }
  return start || end || "";
}

function formatCourseComboForOg(settings) {
  const combos = [];
  if (Array.isArray(settings?.activeCourseCombos)) {
    for (const c of settings.activeCourseCombos) {
      const clean = String(c || "").trim().toUpperCase();
      if (/^(AB|BC|CA)$/.test(clean) && !combos.includes(clean)) {
        combos.push(clean);
      }
    }
  }
  if (combos.length === 0) {
    const primary = String(settings?.courseCombo || "").trim().toUpperCase();
    if (/^(AB|BC|CA)$/.test(primary)) combos.push(primary);
  }
  return combos.length > 0 ? `Sân ${combos.join(" • ")}` : "";
}

function formatFormatTypeForOg(formatType) {
  const fmt = String(formatType || "").trim().toLowerCase();
  if (!fmt) return "";
  if (fmt === "match_play" || fmt === "match") return "Đối kháng (Match Play)";
  if (fmt === "stroke_gross") return "Đấu gậy (Best Gross)";
  if (fmt === "stroke_sys36" || fmt === "stroke_system36") return "Đấu gậy (System 36)";
  if (fmt === "stroke_stableford") return "Đấu gậy (Stableford)";
  if (fmt === "stroke_peoria") return "Đấu Gậy (Peoria)";
  if (fmt === "stroke_double_peoria") return "Đấu Gậy (Double Peoria)";
  if (fmt === "stroke_modified_peoria") return "Đấu Gậy (Modified Peoria)";
  if (fmt.startsWith("stroke_")) return "Đấu gậy (Stroke Play • Net HDC)";
  return "";
}

function pickRawTournamentImage(settings) {
  if (!settings || typeof settings !== "object") return "";
  const candidates = [
    settings.bannerUrl,
    settings.bannerThumbUrl,
    Array.isArray(settings.tournamentLogoUrls) ? settings.tournamentLogoUrls[0] : "",
    settings.tournamentLogoUrl
  ];
  for (const raw of candidates) {
    const val = String(raw || "").trim();
    if (!val) continue;
    if (/^https?:\/\/[^\s"'<>]+$/i.test(val)) return val;
    if (/^\/[^\s"'<>]+$/.test(val)) return val;
    if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i.test(val)) {
      return val.replace(/\s+/g, "");
    }
  }
  return "";
}

function decodeDataImageUri(dataUri) {
  const m = /^data:(image\/(?:png|jpeg|jpg|webp|gif));base64,([A-Za-z0-9+/=]+)$/i.exec(String(dataUri || "").trim());
  if (!m) return null;
  let mimeType = m[1].toLowerCase();
  if (mimeType === "image/jpg") mimeType = "image/jpeg";
  try {
    const binary = atob(m[2]);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return { mimeType, bytes };
  } catch {
    return null;
  }
}

export function isStaticAssetPathname(pathname) {
  const clean = String(pathname || "").trim();
  if (!clean || clean === "/") return false;
  if (clean.startsWith("/assets/")) return true;
  const lastSeg = clean.replace(/\/+$/, "").split("/").pop() || "";
  if (!lastSeg) return false;
  if (lastSeg.toLowerCase() === "index.html") return false;
  return /\.[a-z0-9]{1,10}$/i.test(lastSeg);
}

export function extractSlugFromPageUrl(url) {
  if (!url) return "";
  const querySlug = sanitizeSlug(url.searchParams?.get("t") || "");
  if (querySlug) return querySlug;
  const pathname = String(url.pathname || "");
  if (isStaticAssetPathname(pathname)) return "";
  const trimmed = pathname.replace(/^\/+|\/+$/g, "");
  if (!trimmed || trimmed.toLowerCase() === "index.html") return "";
  const firstSeg = trimmed.split("/")[0] || "";
  if (!firstSeg || firstSeg.toLowerCase() === "api") return "";
  let decoded = firstSeg;
  try {
    decoded = decodeURIComponent(firstSeg);
  } catch {
    decoded = firstSeg;
  }
  return sanitizeSlug(decoded);
}

export function buildTournamentMetaTags(slug, settings, origin = "https://dragonlivescore.com", revision = 0) {
  const cleanOrigin = String(origin || "https://dragonlivescore.com").trim().replace(/\/+$/, "");
  const cleanSlug = sanitizeSlug(slug);
  const name = sanitizeManifestLabel(settings?.name || "", 100);
  const title = name
    ? `${name} • Dragon Golf Links`
    : "Dragon Golf Links • Hệ Thống Live Score";
  const ogTitle = name || "Dragon Golf Links • Hệ Thống Live Score";

  const parts = [];
  const dateText = formatDateRangeForOg(settings);
  if (dateText) parts.push(dateText);
  const courseText = formatCourseComboForOg(settings);
  if (courseText) parts.push(courseText);
  const formatText = formatFormatTypeForOg(settings?.formatType);
  if (formatText) parts.push(formatText);
  parts.push("Theo dõi bảng xếp hạng trực tuyến tại Dragon Golf Links");
  const description = sanitizeManifestLabel(parts.join(" • "), 220);

  const rawImg = pickRawTournamentImage(settings);
  let image = `${cleanOrigin}/logo-livescore-light.png`;
  if (rawImg) {
    if (/^https?:\/\//i.test(rawImg)) {
      image = rawImg;
    } else if (rawImg.startsWith("/")) {
      image = `${cleanOrigin}${rawImg}`;
    } else if (/^data:image\//i.test(rawImg) && cleanSlug) {
      const revNum = Number(revision) || 0;
      const revQs = revNum > 0 ? `&v=${revNum}` : "";
      image = `${cleanOrigin}/api/og-image?slug=${encodeURIComponent(cleanSlug)}${revQs}`;
    }
  }

  const canonicalUrl = cleanSlug
    ? `${cleanOrigin}/${encodeURIComponent(cleanSlug)}`
    : `${cleanOrigin}/`;

  return {
    title,
    ogTitle,
    description,
    image,
    url: canonicalUrl
  };
}

function upsertMetaTag(html, attrName, attrValue, content) {
  const safeContent = escapeHtmlAttr(content);
  const escapedAttrVal = attrValue.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(
    `<meta\\s+[^>]*${attrName}=["']${escapedAttrVal}["'][^>]*>`,
    "i"
  );
  const tag = `<meta ${attrName}="${attrValue}" content="${safeContent}" />`;
  if (pattern.test(html)) {
    return html.replace(pattern, () => tag);
  }
  return html.replace(/<\/head>/i, () => `  ${tag}\n</head>`);
}

export function rewriteHtmlWithTournamentMeta(html, meta) {
  if (typeof html !== "string" || !html || !meta) return html;
  let out = html;
  const safeTitle = escapeHtmlAttr(meta.title || "Dragon Golf Links • Hệ Thống Live Score");
  if (/<title>[\s\S]*?<\/title>/i.test(out)) {
    out = out.replace(/<title>[\s\S]*?<\/title>/i, () => `<title>${safeTitle}</title>`);
  } else {
    out = out.replace(/<\/head>/i, () => `  <title>${safeTitle}</title>\n</head>`);
  }

  out = upsertMetaTag(out, "name", "description", meta.description);
  out = upsertMetaTag(out, "property", "og:title", meta.ogTitle || meta.title);
  out = upsertMetaTag(out, "property", "og:description", meta.description);
  out = upsertMetaTag(out, "property", "og:image", meta.image);
  out = upsertMetaTag(out, "property", "og:url", meta.url);
  out = upsertMetaTag(out, "name", "twitter:title", meta.ogTitle || meta.title);
  out = upsertMetaTag(out, "name", "twitter:description", meta.description);
  out = upsertMetaTag(out, "name", "twitter:image", meta.image);
  return out;
}

function withTimeout(promise, ms) {
  let timer = null;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("OG_UPSTREAM_TIMEOUT")), ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

async function loadPublicSettingsForOg(slug, env, ctx, origin) {
  const cleanSlug = sanitizeSlug(slug);
  if (!cleanSlug) return null;

  const cache = typeof caches !== "undefined" ? caches.default : null;

  // 1. Reuse warm Edge cache from /api/leaderboard (zero extra upstream calls)
  if (cache) {
    try {
      const lbKeyUrl = new URL(`${origin}/api/leaderboard`);
      lbKeyUrl.searchParams.set("slug", cleanSlug);
      lbKeyUrl.searchParams.set("engine", "pocketbase");
      lbKeyUrl.searchParams.set("projection", "leaderboard");
      const lbHit = await cache.match(new Request(lbKeyUrl.toString(), { method: "GET" }));
      if (lbHit && lbHit.ok) {
        const lbJson = await lbHit.json();
        if (lbJson?.ok && lbJson?.tournament?.settings) {
          return {
            settings: lbJson.tournament.settings,
            revision: Number(lbJson.revision || lbJson.tournament.revision) || 0
          };
        }
      }
    } catch {
      // ignore cache read failure
    }
  }

  // 2. Check dedicated lightweight OG metadata Edge cache
  const ogCacheKeyUrl = new URL(`${origin}/api/__og-meta`);
  ogCacheKeyUrl.searchParams.set("slug", cleanSlug);
  const ogCacheKey = new Request(ogCacheKeyUrl.toString(), { method: "GET" });
  if (cache) {
    try {
      const ogHit = await cache.match(ogCacheKey);
      if (ogHit && ogHit.ok) {
        const ogJson = await ogHit.json();
        if (ogJson?.notFound) return null;
        if (ogJson?.settings) {
          return {
            settings: ogJson.settings,
            revision: Number(ogJson.revision) || 0
          };
        }
      }
    } catch {
      // ignore cache read failure
    }
  }

  // 3. Upstream fetch (PocketBase primary -> RTDB fallback) with strict timeout
  const rtdbUrl = String(env?.FIREBASE_RTDB_URL || DEFAULT_RTDB_URL).trim();
  const rtdbPath = String(env?.FIREBASE_TOURNAMENT_PATH || DEFAULT_RTDB_PATH).trim();
  const pbUrl = String(env?.POCKETBASE_URL || DEFAULT_POCKETBASE_URL).trim();

  let upstreamResult = null;
  try {
    upstreamResult = await withTimeout(
      (async () => {
        let res = null;
        try {
          res = await loadTournamentFromPocketBase(pbUrl, cleanSlug, { projection: "leaderboard" });
        } catch {
          res = null;
        }
        if (!res) {
          res = await loadTournamentFromRtdb(rtdbUrl, rtdbPath, cleanSlug).catch(() => null);
        }
        return res;
      })(),
      OG_UPSTREAM_TIMEOUT_MS
    );
  } catch {
    return null;
  }

  const rawTournament = upstreamResult?.data || null;
  if (!rawTournament || typeof rawTournament !== "object") {
    if (cache && ctx && typeof ctx.waitUntil === "function") {
      const missResp = jsonResponse({ notFound: true }, 200, {
        "Cache-Control": "public, max-age=15, s-maxage=15"
      });
      ctx.waitUntil(cache.put(ogCacheKey, missResp));
    }
    return null;
  }

  const sanitized = sanitizePublicTournamentPayload(rawTournament, "leaderboard");
  const revision = Number(sanitized.revision || upstreamResult?.revision) || 0;
  const rawSettings = sanitized.settings && typeof sanitized.settings === "object" ? sanitized.settings : {};
  const minimalSettings = {
    name: rawSettings.name || "",
    subtitle: rawSettings.subtitle || "",
    startDate: rawSettings.startDate || "",
    endDate: rawSettings.endDate || "",
    dateRangeText: rawSettings.dateRangeText || "",
    courseCombo: rawSettings.courseCombo || "",
    activeCourseCombos: Array.isArray(rawSettings.activeCourseCombos) ? rawSettings.activeCourseCombos : [],
    formatType: rawSettings.formatType || "",
    bannerUrl: rawSettings.bannerUrl || "",
    bannerThumbUrl: rawSettings.bannerThumbUrl || "",
    tournamentLogoUrls: Array.isArray(rawSettings.tournamentLogoUrls) ? rawSettings.tournamentLogoUrls : [],
    tournamentLogoUrl: rawSettings.tournamentLogoUrl || ""
  };

  if (cache && ctx && typeof ctx.waitUntil === "function") {
    const cacheResp = jsonResponse({ settings: minimalSettings, revision }, 200, {
      "Cache-Control": `public, max-age=${OG_META_EDGE_TTL_SECONDS}, s-maxage=${OG_META_EDGE_TTL_SECONDS}, stale-while-revalidate=${OG_META_EDGE_SWR_SECONDS}`
    });
    ctx.waitUntil(cache.put(ogCacheKey, cacheResp));
  }

  return { settings: minimalSettings, revision };
}

async function handleOgImageRequest(request, env, ctx, url) {
  const slug = sanitizeSlug(url.searchParams.get("slug") || url.searchParams.get("t"));
  const fallbackLogoUrl = `${url.origin}/logo-livescore-light.png`;
  if (!slug) {
    return Response.redirect(fallbackLogoUrl, 302);
  }

  const cache = typeof caches !== "undefined" ? caches.default : null;
  const imgCacheKeyUrl = new URL(`${url.origin}/api/og-image`);
  imgCacheKeyUrl.searchParams.set("slug", slug);
  const versionParam = String(url.searchParams.get("v") || "")
    .replace(/[^a-zA-Z0-9_.-]/g, "")
    .slice(0, 32);
  if (versionParam) imgCacheKeyUrl.searchParams.set("v", versionParam);
  const imgCacheKey = new Request(imgCacheKeyUrl.toString(), { method: "GET" });

  if (cache) {
    const hit = await cache.match(imgCacheKey);
    if (hit) {
      if (request.method === "HEAD") {
        return new Response(null, { status: hit.status, headers: hit.headers });
      }
      return hit;
    }
  }

  const metaData = await loadPublicSettingsForOg(slug, env, ctx, url.origin);
  const rawImg = pickRawTournamentImage(metaData?.settings);
  if (!rawImg) {
    return Response.redirect(fallbackLogoUrl, 302);
  }

  if (/^https?:\/\//i.test(rawImg)) {
    return Response.redirect(fallbackLogoUrl, 302);
  }
  if (rawImg.startsWith("/") && !/^\/[\/\\]/.test(rawImg)) {
    try {
      const target = new URL(rawImg, url.origin);
      if (target.origin === url.origin) {
        return Response.redirect(target.toString(), 302);
      }
    } catch (_) {}
    return Response.redirect(fallbackLogoUrl, 302);
  }

  const decoded = decodeDataImageUri(rawImg);
  if (!decoded) {
    return Response.redirect(fallbackLogoUrl, 302);
  }

  const imgHeaders = {
    "Content-Type": decoded.mimeType,
    "Cache-Control": `public, max-age=300, s-maxage=${OG_IMAGE_EDGE_TTL_SECONDS}, stale-while-revalidate=${OG_IMAGE_EDGE_SWR_SECONDS}`,
    "X-Content-Type-Options": "nosniff"
  };

  if (cache && ctx && typeof ctx.waitUntil === "function") {
    const cacheableImg = new Response(decoded.bytes, { status: 200, headers: imgHeaders });
    ctx.waitUntil(cache.put(imgCacheKey, cacheableImg));
  }

  return new Response(request.method === "HEAD" ? null : decoded.bytes, {
    status: 200,
    headers: imgHeaders
  });
}

const DEFAULT_GEMINI_MODEL = "gemini-2.5-flash";
const SCAN_MAX_BODY_BYTES = 1_500_000;
const SCAN_ALLOWED_MIME_TYPES = new Set(["image/jpeg", "image/webp", "image/png"]);
const SCAN_ADMIN_CACHE_TTL_MS = 15_000;
const SCAN_RATE_WINDOW_MS = 60_000;
const SCAN_DEFAULT_MAX_RPM = 30;
const SCAN_CACHE_MAX_ENTRIES = 256;
const _scanAdminVerifyCache = new Map();
const _scanRateLimitMap = new Map();

const SCAN_PANEL_RANGES = {
  A: { min: 1, max: 9 },
  B: { min: 10, max: 18 },
  C: { min: 19, max: 27 }
};

const SCORECARD_SCAN_SYSTEM_PROMPT = [
  "Bạn là chuyên gia số hóa thẻ điểm golf viết tay tại sân Dragon Golf Links (27 hố: Cụm A 1-9, Cụm B 10-18, Cụm C 19-27).",
  "Trả về duy nhất JSON đúng schema được yêu cầu và tuân thủ tuyệt đối 9 quy tắc sau:",
  "1. Chỉ đọc thẻ chính ở trung tâm ảnh: Bỏ qua hoàn toàn mọi thẻ điểm khác xếp chồng hoặc lấp ló ở rìa trên/dưới/trái/phải của ảnh.",
  "2. Tự động nhận diện hướng xoay ảnh (0, 90, 180 hoặc 270 độ): Căn theo dòng tiêu đề in sẵn HOLE 1..9, 10..18, 19..27 trước khi đọc các cột số.",
  "3. Đọc tem dán ở góc trên bên trái (Sân A): Trích xuất nguyên văn stickerPlayerNameRaw (gồm cả chữ Hàn/Việt/Anh nếu có), tách phần chữ Latinh vào stickerPlayerNameLatin, đọc số FL: vào stickerFlightNumber, mã CD viết tay vào handwrittenCaddieCode, HDC viết tay (nếu có) vào handwrittenHdc, và khớp thử vào danh sách rosterHints để gợi ý suggestedPlayerId (nếu không chắc chắn trả chuỗi rỗng).",
  "4. Cấu trúc cố định 3 cụm 9 hố của sân Dragon Golf Links: Cụm A là hố 1..9 Par [4,4,3,5,4,4,5,3,4] (Tổng Par 36); Cụm B là hố 10..18 Par [4,4,3,5,4,4,3,4,5] (Tổng Par 36); Cụm C là hố 19..27 Par [4,4,5,3,4,5,4,3,4] (Tổng Par 36). Xác định đúng các cụm có chữ số viết tay (activePanels, thường là 2 cụm). Cụm để trống trả hasScores: false, holes: [], writtenGrossTotal: null, writtenOverTotal: null.",
  "5. Vị trí hàng linh hoạt: Trong mỗi cụm có điểm, tìm 2 hàng số viết tay nằm dưới dòng PAR. Hàng số nằm phía trên là gross (số gậy thực, thường từ 1 đến 15). Hàng số nằm phía dưới là over (điểm so với Par; lưu ý có thẻ bỏ cách 1 hàng trống ở giữa rồi mới viết hàng over ở hàng thứ 3). Bỏ qua hoàn toàn chữ ký ngoằn ngoèo ở các hàng dưới cùng.",
  "6. Quy ước vòng tròn khoanh số: Caddie tại sân khoanh tròn điểm đạt PAR (ví dụ (4) ở hố Par 4, (3) ở hố Par 3) và khoanh tròn các ô tổng (44), (51), (87). Chỉ đọc con số bên trong vòng tròn; không coi vòng tròn là điểm âm/Birdie và chú ý nét vòng tròn chạm vào chữ số (như (3) dễ nhìn giống 5).",
  "7. Quy ước viết dòng over: Số dương viết không có dấu + (1, 2, 3 nghĩa là +1, +2, +3); 0, -, E nghĩa là 0; chỉ điểm dưới Par mới có dấu trừ phía trước (-1, -2). Nếu ô bỏ trống trả null.",
  "8. Vị trí Tổng 9 hố & Tổng 18 hố: Tổng 9 hố của mỗi cụm nằm ở cột TOTAL cuối cụm đó (writtenGrossTotal ở hàng Gross, writtenOverTotal ở hàng Over). Tổng 18 hố (writtenGrandGrossTotal, writtenGrandOverTotal) không có ô in sẵn, thường được viết tay (hay khoanh tròn) ở lề trắng bên phải cột TOTAL của cụm sân kết thúc (mép phải Sân C, khe giữa Sân B và Sân C, hoặc mép phải Sân A).",
  "9. Nguyên tắc trung thực tuyệt đối — KHÔNG TỰ SỬA SỐ: Đọc đúng chữ số thực tế nhìn thấy trong từng ô gross và over một cách độc lập. Tuyệt đối không tự ý sửa giá trị gross hoặc over cho khớp phép cộng hay khớp Par, để bộ kiểm chéo toán học phía ứng dụng tự phát hiện lỗi ghi nhầm của caddie. Đánh dấu uncertain: true cho bất kỳ hố nào có vết gạch xóa, viết đè, nhòe mực, bóng tối che khuất hoặc nét chữ ký cắt ngang con số.",
  "10. Chú ý phân biệt chữ số 7 viết tay kiểu Việt Nam (thường có nét gạch ngang ở giữa thân) với số 6 hoặc 4."
].join("\n");

const SCORECARD_PANEL_SCHEMA = {
  type: "OBJECT",
  properties: {
    hasScores: { type: "BOOLEAN" },
    holes: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          hole: { type: "INTEGER" },
          gross: { type: "INTEGER", nullable: true },
          over: { type: "INTEGER", nullable: true },
          uncertain: { type: "BOOLEAN" }
        },
        required: ["hole", "gross", "over", "uncertain"]
      }
    },
    writtenGrossTotal: { type: "INTEGER", nullable: true },
    writtenOverTotal: { type: "INTEGER", nullable: true }
  },
  required: ["hasScores", "holes", "writtenGrossTotal", "writtenOverTotal"]
};

const SCORECARD_SCAN_RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    orientationDegrees: { type: "INTEGER" },
    stickerPlayerNameRaw: { type: "STRING" },
    stickerPlayerNameLatin: { type: "STRING" },
    stickerFlightNumber: { type: "INTEGER", nullable: true },
    handwrittenCaddieCode: { type: "STRING" },
    handwrittenHdc: { type: "INTEGER", nullable: true },
    suggestedPlayerId: { type: "STRING" },
    activePanels: {
      type: "ARRAY",
      items: { type: "STRING" }
    },
    panels: {
      type: "OBJECT",
      properties: {
        A: SCORECARD_PANEL_SCHEMA,
        B: SCORECARD_PANEL_SCHEMA,
        C: SCORECARD_PANEL_SCHEMA
      },
      required: ["A", "B", "C"]
    },
    writtenGrandGrossTotal: { type: "INTEGER", nullable: true },
    writtenGrandOverTotal: { type: "INTEGER", nullable: true },
    notes: {
      type: "ARRAY",
      items: { type: "STRING" }
    }
  },
  required: [
    "orientationDegrees",
    "stickerPlayerNameRaw",
    "stickerPlayerNameLatin",
    "stickerFlightNumber",
    "handwrittenCaddieCode",
    "handwrittenHdc",
    "suggestedPlayerId",
    "activePanels",
    "panels",
    "writtenGrandGrossTotal",
    "writtenGrandOverTotal",
    "notes"
  ]
};

function scanJsonResponse(obj, status = 200, extraHeaders = {}) {
  return Response.json(obj, {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
      ...extraHeaders
    }
  });
}

function createTimeoutSignal(ms) {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    return { signal: AbortSignal.timeout(ms), cleanup() {} };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new DOMException("Timeout", "TimeoutError")), ms);
  return {
    signal: controller.signal,
    cleanup() {
      clearTimeout(timer);
    }
  };
}

function resolveScanPocketBaseBase(env, requestOrigin) {
  const raw = String(env?.POCKETBASE_URL || DEFAULT_POCKETBASE_URL)
    .trim()
    .replace(/\/+$/, "");
  try {
    const parsed = new URL(raw);
    if ((parsed.protocol === "https:" || parsed.protocol === "http:") && parsed.origin !== requestOrigin) {
      return parsed.origin;
    }
  } catch (_) {
    // fallback to DEFAULT_POCKETBASE_URL
  }
  return DEFAULT_POCKETBASE_URL;
}

function pruneExpiredMapEntries(map, nowMs, isExpired) {
  for (const [k, v] of map.entries()) {
    if (isExpired(v, nowMs)) {
      map.delete(k);
    }
  }
  while (map.size > SCAN_CACHE_MAX_ENTRIES) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    map.delete(oldestKey);
  }
}

async function sha256Hex(str) {
  const bytes = new TextEncoder().encode(String(str || ""));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const arr = new Uint8Array(digest);
  let out = "";
  for (let i = 0; i < arr.length; i++) {
    out += arr[i].toString(16).padStart(2, "0");
  }
  return out;
}

function checkScanRateLimit(request, env, slug) {
  const nowMs = Date.now();
  if (_scanRateLimitMap.size > SCAN_CACHE_MAX_ENTRIES) {
    pruneExpiredMapEntries(_scanRateLimitMap, nowMs, (entry, t) => !entry || entry.resetAt <= t);
  }
  const ip =
    String(request.headers.get("CF-Connecting-IP") || "").trim() ||
    String(request.headers.get("X-Forwarded-For") || "")
      .split(",")[0]
      .trim() ||
    "unknown";
  const maxRpm = Math.max(1, Math.min(300, Number(env?.SCAN_MAX_RPM_PER_IP) || SCAN_DEFAULT_MAX_RPM));
  const key = `${ip}:${slug || "_"}`;
  let entry = _scanRateLimitMap.get(key);
  if (!entry || entry.resetAt <= nowMs) {
    entry = { count: 0, resetAt: nowMs + SCAN_RATE_WINDOW_MS };
  }
  if (entry.count >= maxRpm) {
    const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - nowMs) / 1000));
    return { allowed: false, retryAfterSec };
  }
  entry.count += 1;
  _scanRateLimitMap.set(key, entry);
  return { allowed: true, retryAfterSec: 0 };
}

function decodeJwtPayloadUid(token) {
  try {
    const parts = String(token || "").split(".");
    if (parts.length !== 3 || !parts[1]) return "";
    const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    const decoded = atob(padded);
    const payload = JSON.parse(decoded);
    const uid = String(payload?.user_id || payload?.sub || "").trim();
    return /^[A-Za-z0-9:_-]{4,128}$/.test(uid) ? uid : "";
  } catch (_) {
    return "";
  }
}

async function verifyScanAdminRequest(request, env, slug, requestOrigin = "", options = {}) {
  const nowMs = Date.now();
  if (_scanAdminVerifyCache.size > SCAN_CACHE_MAX_ENTRIES) {
    pruneExpiredMapEntries(_scanAdminVerifyCache, nowMs, (entry, t) => !entry || entry.expiresAt <= t);
  }

  const authHeader = String(request.headers.get("Authorization") || "").trim();
  const bearerMatch = authHeader.match(/^Bearer\s+(.+)$/i);
  const pbToken = bearerMatch ? bearerMatch[1].trim() : "";
  const fbToken = String(request.headers.get("X-Firebase-Id-Token") || "").trim();

  if (!pbToken && !fbToken) {
    return {
      ok: false,
      status: 401,
      errorCode: "UNAUTHORIZED",
      upstreamStage: "verify_admin",
      upstreamStatus: 401,
      message: "Phiên Quản trị không hợp lệ hoặc đã hết hạn."
    };
  }

  let pbUnavailable = false;
  let pbUpstreamStatus = 0;
  if (pbToken && !options?.skipPbVerify) {
    const pbCacheKey = `pb:${slug}:${await sha256Hex(pbToken)}`;
    const cachedPb = _scanAdminVerifyCache.get(pbCacheKey);
    if (cachedPb && cachedPb.expiresAt > nowMs) {
      return { ok: true, role: "admin", label: cachedPb.label };
    }
    const pbBase = resolveScanPocketBaseBase(env, requestOrigin);
    const pbTimeout = createTimeoutSignal(8000);
    try {
      const res = await fetch(`${pbBase}/api/dgl/auth/verify-admin?slug=${encodeURIComponent(slug)}`, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${pbToken}`,
          Accept: "application/json"
        },
        signal: pbTimeout.signal
      });
      if (res.ok) {
        const data = await res.json().catch(() => null);
        if (data && data.ok === true && data.role === "admin") {
          const label = String(data.label || "admin");
          _scanAdminVerifyCache.set(pbCacheKey, { label, expiresAt: nowMs + SCAN_ADMIN_CACHE_TTL_MS });
          return { ok: true, role: "admin", label };
        }
        if (data && typeof data === "object") {
          return {
            ok: false,
            status: 403,
            errorCode: "FORBIDDEN",
            upstreamStage: "verify_admin",
            upstreamStatus: res.status,
            message: "Tài khoản không có quyền Quản trị cho giải đấu này."
          };
        }
        console.error("[scan-scorecard][verify_admin] invalid JSON from PB", res.status, pbBase);
        pbUnavailable = true;
        pbUpstreamStatus = res.status;
      } else {
        await res.body?.cancel?.().catch(() => {});
        if (res.status === 401) {
          if (!fbToken) {
            return {
              ok: false,
              status: 401,
              errorCode: "UNAUTHORIZED",
              upstreamStage: "verify_admin",
              upstreamStatus: 401,
              message: "Phiên Quản trị không hợp lệ hoặc đã hết hạn."
            };
          }
        } else if (res.status === 403) {
          if (!fbToken) {
            return {
              ok: false,
              status: 403,
              errorCode: "FORBIDDEN",
              upstreamStage: "verify_admin",
              upstreamStatus: 403,
              message: "Tài khoản không có quyền Quản trị cho giải đấu này."
            };
          }
        } else {
          console.error("[scan-scorecard][verify_admin] PB upstream status", res.status, pbBase);
          pbUnavailable = true;
          pbUpstreamStatus = res.status;
        }
      }
    } catch (err) {
      console.error("[scan-scorecard][verify_admin] PB fetch error", pbBase, err?.message || err);
      pbUnavailable = true;
      pbUpstreamStatus = err?.name === "TimeoutError" || err?.name === "AbortError" ? 504 : 0;
    } finally {
      pbTimeout.cleanup();
    }

    if (pbUnavailable && !fbToken) {
      return {
        ok: false,
        status: 503,
        errorCode: "AUTH_BACKEND_UNAVAILABLE",
        upstreamStage: "verify_admin",
        upstreamStatus: pbUpstreamStatus,
        message: "Không thể xác thực phiên Quản trị lúc này."
      };
    }
  }

  if (fbToken) {
    const fbCacheKey = `fb:${await sha256Hex(fbToken)}`;
    const cachedFb = _scanAdminVerifyCache.get(fbCacheKey);
    if (cachedFb && cachedFb.expiresAt > nowMs) {
      return { ok: true, role: "admin", label: cachedFb.label };
    }

    let uid = "";
    const fbWebApiKey = String(env?.FIREBASE_WEB_API_KEY || "").trim();
    if (fbWebApiKey) {
      const lookupTimeout = createTimeoutSignal(8000);
      try {
        const lookupRes = await fetch(
          `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(fbWebApiKey)}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ idToken: fbToken }),
            signal: lookupTimeout.signal
          }
        );
        if (!lookupRes.ok) {
          console.error("[scan-scorecard][verify_admin] Firebase lookup status", lookupRes.status);
          await lookupRes.body?.cancel?.().catch(() => {});
          return {
            ok: false,
            status: 401,
            errorCode: "UNAUTHORIZED",
            upstreamStage: "verify_admin",
            upstreamStatus: lookupRes.status,
            message: "Phiên Quản trị không hợp lệ hoặc đã hết hạn."
          };
        }
        const lookupData = await lookupRes.json().catch(() => null);
        uid = String(lookupData?.users?.[0]?.localId || "").trim();
      } catch (err) {
        console.error("[scan-scorecard][verify_admin] Firebase lookup error", err?.message || err);
        const isTimeout = err?.name === "TimeoutError" || err?.name === "AbortError";
        return {
          ok: false,
          status: 503,
          errorCode: "AUTH_BACKEND_UNAVAILABLE",
          upstreamStage: "verify_admin",
          upstreamStatus: isTimeout ? 504 : 0,
          message: "Không thể xác thực phiên Quản trị lúc này."
        };
      } finally {
        lookupTimeout.cleanup();
      }
    } else {
      uid = decodeJwtPayloadUid(fbToken);
    }

    if (!uid || !/^[A-Za-z0-9:_-]{4,128}$/.test(uid)) {
      return {
        ok: false,
        status: 401,
        errorCode: "UNAUTHORIZED",
        upstreamStage: "verify_admin",
        upstreamStatus: 401,
        message: "Phiên Quản trị không hợp lệ hoặc đã hết hạn."
      };
    }

    const rtdbUrl = String(env?.FIREBASE_RTDB_URL || DEFAULT_RTDB_URL)
      .trim()
      .replace(/\/+$/, "");
    const rtdbPath = String(env?.FIREBASE_TOURNAMENT_PATH || env?.FIREBASE_RTDB_PATH || DEFAULT_RTDB_PATH)
      .trim()
      .replace(/^\/+|\/+$/g, "");
    const rtdbTimeout = createTimeoutSignal(8000);
    try {
      const rtdbRes = await fetch(
        `${rtdbUrl}/${rtdbPath}/system_admins/${encodeURIComponent(uid)}.json?auth=${encodeURIComponent(fbToken)}`,
        {
          method: "GET",
          headers: { Accept: "application/json" },
          signal: rtdbTimeout.signal
        }
      );
      if (rtdbRes.ok) {
        const flag = await rtdbRes.json().catch(() => false);
        if (flag === true) {
          _scanAdminVerifyCache.set(fbCacheKey, {
            label: "firebase_admin",
            expiresAt: nowMs + SCAN_ADMIN_CACHE_TTL_MS
          });
          return { ok: true, role: "admin", label: "firebase_admin" };
        }
        return {
          ok: false,
          status: 403,
          errorCode: "FORBIDDEN",
          upstreamStage: "verify_admin",
          upstreamStatus: rtdbRes.status,
          message: "Tài khoản không có quyền Quản trị cho giải đấu này."
        };
      }
      console.error("[scan-scorecard][verify_admin] RTDB admin check status", rtdbRes.status);
      await rtdbRes.body?.cancel?.().catch(() => {});
      if (rtdbRes.status === 401) {
        return {
          ok: false,
          status: 401,
          errorCode: "UNAUTHORIZED",
          upstreamStage: "verify_admin",
          upstreamStatus: 401,
          message: "Phiên Quản trị không hợp lệ hoặc đã hết hạn."
        };
      }
      return {
        ok: false,
        status: 403,
        errorCode: "FORBIDDEN",
        upstreamStage: "verify_admin",
        upstreamStatus: rtdbRes.status,
        message: "Tài khoản không có quyền Quản trị cho giải đấu này."
      };
    } catch (err) {
      console.error("[scan-scorecard][verify_admin] RTDB fetch error", err?.message || err);
      const isTimeout = err?.name === "TimeoutError" || err?.name === "AbortError";
      return {
        ok: false,
        status: 503,
        errorCode: "AUTH_BACKEND_UNAVAILABLE",
        upstreamStage: "verify_admin",
        upstreamStatus: isTimeout ? 504 : 0,
        message: "Không thể xác thực phiên Quản trị lúc này."
      };
    } finally {
      rtdbTimeout.cleanup();
    }
  }

  return {
    ok: false,
    status: 401,
    errorCode: "UNAUTHORIZED",
    upstreamStage: "verify_admin",
    upstreamStatus: 401,
    message: "Phiên Quản trị không hợp lệ hoặc đã hết hạn."
  };
}

function clampNullableInt(val, min, max) {
  if (val === null || val === undefined || val === "") return null;
  const n = Number(val);
  if (!Number.isFinite(n)) return null;
  const rounded = Math.round(n);
  if (rounded < min || rounded > max) return null;
  return rounded;
}

function sanitizeScanText(val, maxLen = 120) {
  return String(val || "")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

function sanitizeGeminiPanel(rawPanel, panelKey) {
  const range = SCAN_PANEL_RANGES[panelKey];
  const src = rawPanel && typeof rawPanel === "object" ? rawPanel : {};
  const rawHoles = Array.isArray(src.holes) ? src.holes : [];
  const seen = new Set();
  const holes = [];
  for (let i = 0; i < rawHoles.length; i++) {
    const item = rawHoles[i];
    if (!item || typeof item !== "object") continue;
    const holeNum = clampNullableInt(item.hole, range.min, range.max);
    if (holeNum === null || seen.has(holeNum)) continue;
    seen.add(holeNum);
    holes.push({
      hole: holeNum,
      gross: clampNullableInt(item.gross, 1, 20),
      over: clampNullableInt(item.over, -4, 20),
      uncertain: Boolean(item.uncertain)
    });
  }
  holes.sort((a, b) => a.hole - b.hole);
  const hasScores = Boolean(src.hasScores) && holes.some((h) => h.gross !== null || h.over !== null);
  return {
    hasScores,
    holes: hasScores ? holes : [],
    writtenGrossTotal: hasScores ? clampNullableInt(src.writtenGrossTotal, 9, 180) : null,
    writtenOverTotal: hasScores ? clampNullableInt(src.writtenOverTotal, -36, 144) : null
  };
}

function sanitizeGeminiExtractedPayload(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const rawOrientation = Number(src.orientationDegrees);
  const orientationDegrees = [0, 90, 180, 270].includes(rawOrientation) ? rawOrientation : 0;

  const panelsSrc = src.panels && typeof src.panels === "object" ? src.panels : {};
  const panels = {
    A: sanitizeGeminiPanel(panelsSrc.A, "A"),
    B: sanitizeGeminiPanel(panelsSrc.B, "B"),
    C: sanitizeGeminiPanel(panelsSrc.C, "C")
  };

  const activePanels = [];
  const rawActive = Array.isArray(src.activePanels) ? src.activePanels : [];
  for (let i = 0; i < rawActive.length; i++) {
    const key = String(rawActive[i] || "").trim().toUpperCase();
    if ((key === "A" || key === "B" || key === "C") && !activePanels.includes(key) && panels[key].hasScores) {
      activePanels.push(key);
    }
  }
  if (activePanels.length === 0) {
    for (const key of ["A", "B", "C"]) {
      if (panels[key].hasScores) activePanels.push(key);
    }
  }

  const rawNotes = Array.isArray(src.notes) ? src.notes : [];
  const notes = rawNotes
    .map((item) => sanitizeScanText(item, 200))
    .filter(Boolean)
    .slice(0, 10);

  return {
    orientationDegrees,
    stickerPlayerNameRaw: sanitizeScanText(src.stickerPlayerNameRaw, 120),
    stickerPlayerNameLatin: sanitizeScanText(src.stickerPlayerNameLatin, 100),
    stickerFlightNumber: clampNullableInt(src.stickerFlightNumber, 1, 999),
    handwrittenCaddieCode: sanitizeScanText(src.handwrittenCaddieCode, 40),
    handwrittenHdc: clampNullableInt(src.handwrittenHdc, -10, 60),
    suggestedPlayerId: sanitizeScanText(src.suggestedPlayerId, 80),
    activePanels,
    panels,
    writtenGrandGrossTotal: clampNullableInt(src.writtenGrandGrossTotal, 18, 360),
    writtenGrandOverTotal: clampNullableInt(src.writtenGrandOverTotal, -72, 288),
    notes
  };
}

async function proxyScanScorecardToPocketBase(_request, env, rawText, requestOrigin, authHeader) {
  const pbBase = resolveScanPocketBaseBase(env, requestOrigin);
  const targetUrl = `${pbBase}/api/dgl/admin/scan-scorecard`;
  const proxyTimeout = createTimeoutSignal(35_000);
  let pbRes = null;
  try {
    pbRes = await fetch(targetUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: authHeader
      },
      body: rawText,
      signal: proxyTimeout.signal
    });
  } catch (err) {
    const isTimeout = err?.name === "TimeoutError" || err?.name === "AbortError";
    const errDetail = sanitizeScanText(String(err?.message || err || ""), 180);
    console.error("[scan-scorecard][vps_proxy] fetch error", isTimeout ? "timeout" : errDetail);
    return scanJsonResponse(
      {
        ok: false,
        errorCode: isTimeout ? "SCAN_TIMEOUT" : "SCAN_UPSTREAM_ERROR",
        upstreamStage: "vps_proxy",
        upstreamStatus: isTimeout ? 504 : 0,
        ...(errDetail ? { upstreamDetail: errDetail } : {}),
        message: isTimeout
          ? "Máy chủ VPS quét thẻ điểm phản hồi quá chậm (hết thời gian chờ 35 giây). Vui lòng thử quét lại."
          : errDetail
            ? `Không kết nối được tới máy chủ VPS quét thẻ điểm (${errDetail}).`
            : "Không kết nối được tới máy chủ VPS quét thẻ điểm."
      },
      500
    );
  } finally {
    proxyTimeout.cleanup();
  }

  const pbText = await pbRes.text().catch(() => "");
  let parsed = null;
  try {
    parsed = pbText ? JSON.parse(pbText) : null;
  } catch (_) {
    parsed = null;
  }

  if (parsed && typeof parsed === "object") {
    const safeStatus = pbRes.status === 502 ? 500 : pbRes.status;
    const retryAfter = pbRes.headers.get("Retry-After");
    const extraHeaders = retryAfter ? { "Retry-After": retryAfter } : {};
    return scanJsonResponse(parsed, safeStatus, extraHeaders);
  }

  console.error("[scan-scorecard][vps_proxy] non-JSON response", pbRes.status);
  return scanJsonResponse(
    {
      ok: false,
      errorCode: "SCAN_UPSTREAM_ERROR",
      upstreamStage: "vps_proxy",
      upstreamStatus: pbRes.status,
      message: `Máy chủ VPS quét thẻ điểm trả phản hồi không hợp lệ (HTTP ${pbRes.status}).`
    },
    500
  );
}

export async function handleScanScorecardRequest(request, env, _ctx) {
  try {
    if (request.method !== "POST") {
      return scanJsonResponse(
        { ok: false, errorCode: "METHOD_NOT_ALLOWED", message: "Chỉ hỗ trợ phương thức POST." },
        405,
        { Allow: "POST" }
      );
    }

    const contentLength = Number(request.headers.get("Content-Length") || 0);
    if (Number.isFinite(contentLength) && contentLength > SCAN_MAX_BODY_BYTES) {
      return scanJsonResponse(
        { ok: false, errorCode: "PAYLOAD_TOO_LARGE", message: "Ảnh thẻ điểm vượt quá giới hạn 1.5 MB." },
        413
      );
    }

    let rawText = "";
    try {
      rawText = await request.text();
    } catch (_) {
      return scanJsonResponse(
        { ok: false, errorCode: "INVALID_REQUEST", message: "Không đọc được nội dung yêu cầu." },
        400
      );
    }
    if (new TextEncoder().encode(rawText).byteLength > SCAN_MAX_BODY_BYTES) {
      return scanJsonResponse(
        { ok: false, errorCode: "PAYLOAD_TOO_LARGE", message: "Ảnh thẻ điểm vượt quá giới hạn 1.5 MB." },
        413
      );
    }

    let body = null;
    try {
      body = JSON.parse(rawText);
    } catch (_) {
      return scanJsonResponse(
        { ok: false, errorCode: "INVALID_JSON", message: "Dữ liệu JSON gửi lên không hợp lệ." },
        400
      );
    }

    const slug = sanitizeSlug(body?.slug || "");
    if (!slug) {
      return scanJsonResponse(
        { ok: false, errorCode: "INVALID_SLUG", message: "Thiếu hoặc sai định dạng mã giải đấu (slug)." },
        400
      );
    }

    const rate = checkScanRateLimit(request, env, slug);
    if (!rate.allowed) {
      return scanJsonResponse(
        { ok: false, errorCode: "RATE_LIMITED", message: "Bạn quét quá nhanh, vui lòng thử lại sau ít giây." },
        429,
        { "Retry-After": String(rate.retryAfterSec) }
      );
    }

    let requestOrigin = "";
    try {
      requestOrigin = new URL(request.url).origin;
    } catch (_) {
      requestOrigin = "";
    }

    const authHeader = String(request.headers.get("Authorization") || "").trim();
    const hasBearerToken = /^Bearer\s+\S+/i.test(authHeader);
    const forceEdgeGemini = String(env?.SCAN_FORCE_EDGE_GEMINI || "").trim() === "1";
    let fellBackFromPbProxy = false;
    if (hasBearerToken && !forceEdgeGemini) {
      const proxyRes = await proxyScanScorecardToPocketBase(request, env, rawText, requestOrigin, authHeader);
      const canFallbackToEdge =
        proxyRes.status >= 500 &&
        Boolean(String(env?.GEMINI_API_KEY || "").trim()) &&
        Boolean(String(request.headers.get("X-Firebase-Id-Token") || "").trim());
      if (!canFallbackToEdge) {
        return proxyRes;
      }
      fellBackFromPbProxy = true;
    }

    const authRes = await verifyScanAdminRequest(request, env, slug, requestOrigin, {
      skipPbVerify: fellBackFromPbProxy
    });
    if (!authRes.ok) {
      return scanJsonResponse(
        {
          ok: false,
          errorCode: authRes.errorCode,
          ...(authRes.upstreamStage ? { upstreamStage: authRes.upstreamStage } : {}),
          ...(typeof authRes.upstreamStatus === "number" ? { upstreamStatus: authRes.upstreamStatus } : {}),
          message: authRes.message
        },
        authRes.status
      );
    }

    const apiKey = String(env?.GEMINI_API_KEY || "").trim();
    if (!apiKey) {
      return scanJsonResponse(
        {
          ok: false,
          errorCode: "SCAN_NOT_CONFIGURED",
          message: "Chưa cấu hình khóa GEMINI_API_KEY trên Cloudflare Worker."
        },
        503
      );
    }

    const mimeType = String(body?.mimeType || "").trim().toLowerCase();
    if (!SCAN_ALLOWED_MIME_TYPES.has(mimeType)) {
      return scanJsonResponse(
        { ok: false, errorCode: "UNSUPPORTED_MIME", message: "Định dạng ảnh không được hỗ trợ (chỉ JPEG/WEBP/PNG)." },
        400
      );
    }

    const imageBase64 = String(body?.imageBase64 || "").trim();
    if (!imageBase64 || imageBase64.startsWith("data:")) {
      return scanJsonResponse(
        { ok: false, errorCode: "INVALID_IMAGE", message: "Dữ liệu ảnh base64 không hợp lệ." },
        400
      );
    }

    const activeCombos = Array.isArray(body?.activeCombos)
      ? body.activeCombos
          .map((c) => sanitizeScanText(c, 8).toUpperCase())
          .filter((c) => /^[ABC]{2}$/.test(c))
          .slice(0, 6)
      : [];

    const rosterHints = Array.isArray(body?.rosterHints)
      ? body.rosterHints
          .slice(0, 250)
          .map((item) => ({
            id: sanitizeScanText(item?.id, 80),
            name: sanitizeScanText(item?.name, 100),
            fl: clampNullableInt(item?.fl, 1, 999),
            combo: sanitizeScanText(item?.combo, 8).toUpperCase()
          }))
          .filter((item) => item.id && item.name)
      : [];

    const model = sanitizeScanText(env?.GEMINI_MODEL || DEFAULT_GEMINI_MODEL, 80) || DEFAULT_GEMINI_MODEL;
    const userContext = [
      activeCombos.length > 0 ? `Các tổ hợp sân đang thi đấu: ${activeCombos.join(", ")}.` : "",
      rosterHints.length > 0
        ? `Danh sách gợi ý golfer (rosterHints JSON): ${JSON.stringify(rosterHints)}`
        : "Không có danh sách gợi ý golfer."
    ]
      .filter(Boolean)
      .join("\n");

    const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const geminiPayload = {
      systemInstruction: {
        parts: [{ text: SCORECARD_SCAN_SYSTEM_PROMPT }]
      },
      contents: [
        {
          role: "user",
          parts: [
            { text: userContext },
            {
              inlineData: {
                mimeType,
                data: imageBase64
              }
            }
          ]
        }
      ],
      generationConfig: {
        temperature: 0,
        responseMimeType: "application/json",
        responseSchema: SCORECARD_SCAN_RESPONSE_SCHEMA
      }
    };

    let geminiRes = null;
    const geminiTimeout = createTimeoutSignal(25_000);
    try {
      geminiRes = await fetch(geminiUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey
        },
        body: JSON.stringify(geminiPayload),
        signal: geminiTimeout.signal
      });
    } catch (err) {
      const isTimeout = err?.name === "TimeoutError" || err?.name === "AbortError";
      const errDetail = sanitizeScanText(String(err?.message || err || "").replaceAll(apiKey, "[redacted]"), 180);
      console.error("[scan-scorecard][gemini] fetch error", isTimeout ? "timeout" : errDetail);
      return scanJsonResponse(
        {
          ok: false,
          errorCode: isTimeout ? "SCAN_TIMEOUT" : "SCAN_UPSTREAM_ERROR",
          upstreamStage: "gemini",
          upstreamStatus: isTimeout ? 504 : 0,
          ...(errDetail ? { upstreamDetail: errDetail } : {}),
          message: isTimeout
            ? "AI phản hồi quá chậm (hết thời gian chờ 25 giây). Vui lòng thử quét lại."
            : errDetail
              ? `Không kết nối được tới dịch vụ AI quét thẻ điểm (${errDetail}).`
              : "Không kết nối được tới dịch vụ AI quét thẻ điểm."
        },
        500
      );
    } finally {
      geminiTimeout.cleanup();
    }

    if (geminiRes.status === 429) {
      console.error("[scan-scorecard][gemini] rate limited", geminiRes.status);
      await geminiRes.body?.cancel?.().catch(() => {});
      return scanJsonResponse(
        {
          ok: false,
          errorCode: "SCAN_QUOTA_EXCEEDED",
          upstreamStage: "gemini",
          upstreamStatus: 429,
          message: "Dịch vụ AI đang tạm giới hạn lượt gọi. Vui lòng thử lại sau ít giây."
        },
        429
      );
    }

    if (!geminiRes.ok) {
      const errText = await geminiRes.text().catch(() => "");
      let errJson = null;
      try {
        errJson = errText ? JSON.parse(errText) : null;
      } catch (_) {
        errJson = null;
      }
      const upstreamCode = sanitizeScanText(errJson?.error?.status || "", 40);
      const rawDetail = String(errJson?.error?.message || "").replaceAll(apiKey, "[redacted]");
      const upstreamDetail = sanitizeScanText(rawDetail, 200);
      console.error("[scan-scorecard][gemini] upstream error", geminiRes.status, upstreamCode, upstreamDetail);
      const codeSuffix = upstreamCode ? ` ${upstreamCode}` : "";
      return scanJsonResponse(
        {
          ok: false,
          errorCode: "SCAN_UPSTREAM_ERROR",
          upstreamStage: "gemini",
          upstreamStatus: geminiRes.status,
          ...(upstreamCode ? { upstreamCode } : {}),
          ...(upstreamDetail ? { upstreamDetail } : {}),
          message: upstreamDetail
            ? `Dịch vụ AI trả lỗi (HTTP ${geminiRes.status}${codeSuffix}): ${upstreamDetail}`
            : `Dịch vụ AI trả lỗi (HTTP ${geminiRes.status}${codeSuffix}).`
        },
        500
      );
    }

    let geminiJson = null;
    try {
      geminiJson = await geminiRes.json();
    } catch (err) {
      console.error("[scan-scorecard][gemini] invalid JSON response", geminiRes.status, err?.message || err);
      return scanJsonResponse(
        {
          ok: false,
          errorCode: "SCAN_INVALID_RESPONSE",
          upstreamStage: "gemini",
          upstreamStatus: geminiRes.status,
          message: "Phản hồi từ AI không phải JSON hợp lệ."
        },
        500
      );
    }

    const candidateText = String(geminiJson?.candidates?.[0]?.content?.parts?.[0]?.text || "").trim();
    if (!candidateText) {
      const finishReason = sanitizeScanText(
        geminiJson?.candidates?.[0]?.finishReason || geminiJson?.promptFeedback?.blockReason || "",
        60
      );
      console.error("[scan-scorecard][gemini] empty candidate text", geminiRes.status, finishReason);
      return scanJsonResponse(
        {
          ok: false,
          errorCode: "SCAN_EMPTY_RESPONSE",
          upstreamStage: "gemini",
          upstreamStatus: geminiRes.status,
          ...(finishReason ? { upstreamDetail: finishReason } : {}),
          message: finishReason
            ? `AI không trích xuất được dữ liệu từ ảnh này (${finishReason}).`
            : "AI không trích xuất được dữ liệu từ ảnh này."
        },
        500
      );
    }

    let parsedExtracted = null;
    try {
      parsedExtracted = JSON.parse(candidateText);
    } catch (err) {
      console.error("[scan-scorecard][gemini] candidate JSON parse error", geminiRes.status, err?.message || err);
      return scanJsonResponse(
        {
          ok: false,
          errorCode: "SCAN_INVALID_RESPONSE",
          upstreamStage: "gemini",
          upstreamStatus: geminiRes.status,
          message: "Kết quả AI trích xuất không đúng định dạng JSON."
        },
        500
      );
    }

    const extracted = sanitizeGeminiExtractedPayload(parsedExtracted);
    return scanJsonResponse({ ok: true, model, extracted }, 200);
  } catch (err) {
    console.error("[scan-scorecard]", err);
    return scanJsonResponse(
      {
        ok: false,
        errorCode: "WORKER_INTERNAL_ERROR",
        message: String(err?.message || err)
      },
      500
    );
  }
}

async function handlePageRequest(request, env, ctx, url) {
  if (!env?.ASSETS || typeof env.ASSETS.fetch !== "function") {
    return jsonResponse({ ok: false, error: "NOT_FOUND" }, 404, { "Cache-Control": "no-store" });
  }

  // Static files not listed in _routes.json exclude pass straight through
  if (isStaticAssetPathname(url.pathname)) {
    return env.ASSETS.fetch(request);
  }

  const slug = extractSlugFromPageUrl(url);
  if (!slug) {
    return env.ASSETS.fetch(request);
  }

  // Always fetch index.html from Pages ASSETS for SPA routes (/<slug>)
  const indexUrl = new URL("/index.html", url.origin);
  const assetResp = await env.ASSETS.fetch(new Request(indexUrl.toString(), { method: "GET" }));
  if (!assetResp || !assetResp.ok) {
    return env.ASSETS.fetch(request);
  }

  const metaData = await loadPublicSettingsForOg(slug, env, ctx, url.origin);
  if (!metaData?.settings) {
    if (request.method === "HEAD") {
      return new Response(null, { status: assetResp.status, headers: assetResp.headers });
    }
    return assetResp;
  }

  const html = await assetResp.text();
  const meta = buildTournamentMetaTags(slug, metaData.settings, url.origin, metaData.revision);
  const rewrittenHtml = rewriteHtmlWithTournamentMeta(html, meta);

  const headers = new Headers(assetResp.headers);
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Cache-Control", "no-cache");
  headers.delete("Content-Length");
  headers.delete("ETag");

  return new Response(request.method === "HEAD" ? null : rewrittenHtml, {
    status: 200,
    headers
  });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const pathname = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, "") : url.pathname;
    if (pathname === "/api/admin/scan-scorecard") {
      try {
        return await handleScanScorecardRequest(request, env, ctx);
      } catch (err) {
        console.error("[scan-scorecard]", err);
        return scanJsonResponse(
          {
            ok: false,
            errorCode: "WORKER_INTERNAL_ERROR",
            message: String(err?.message || err)
          },
          500
        );
      }
    }

    if (request.method !== "GET" && request.method !== "HEAD") {
      return jsonResponse({ ok: false, error: "METHOD_NOT_ALLOWED" }, 405, { Allow: "GET, HEAD" });
    }

    if (url.pathname === "/api/manifest") {
      return handleManifestRequest(request, url);
    }
    if (url.pathname === "/api/og-image") {
      return handleOgImageRequest(request, env, ctx, url);
    }
    if (url.pathname === "/api/leaderboard") {
      return handleLeaderboardRequest(request, env, ctx, url);
    }
    if (url.pathname === "/api/scorecard") {
      return handleScorecardRequest(request, env, ctx, url);
    }
    if (url.pathname === "/api/portal-index") {
      return handlePortalIndexRequest(request, env, ctx, url);
    }
    if (url.pathname === "/api/health") {
      return jsonResponse({ ok: true, service: "dragon-livescore-edge-cache", ts: Date.now() }, 200, {
        "Cache-Control": "no-store"
      });
    }
    if (url.pathname.startsWith("/api/")) {
      return jsonResponse({ ok: false, error: "NOT_FOUND" }, 404, { "Cache-Control": "no-store" });
    }

    return handlePageRequest(request, env, ctx, url);
  }
};
