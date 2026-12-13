/**
 * Bộ đo lường, đối chiếu toàn vẹn dữ liệu & báo cáo vận hành hai engine PocketBase VPS (chính) / Firebase RTDB (dự phòng).
 * Module thuần túy không phụ thuộc DOM hay SDK để dùng chung cho runtime & unit test (Task P1.1).
 */

import { isStrokePlayFormat } from "../engines/stroke-play-engine.js";

export const ENGINE_ROLES = Object.freeze({
  PRIMARY: "pocketbase",
  STANDBY: "rtdb"
});

export const SPARK_FREE_LIMITS = Object.freeze({
  rtdbMaxConnections: 100,
  rtdbMonthlyBandwidthBytes: 10 * 1024 * 1024 * 1024
});

export const ENGINE_MIRROR_MATRIX = Object.freeze([
  Object.freeze({
    domain: "tournament_public",
    label: "Điểm số & Cấu hình giải",
    primaryEngine: "pocketbase",
    standbyEngine: "rtdb",
    syncPolicy: "realtime_plus_warm_mirror",
    note: "Ghi chính nguyên tử lên PocketBase VPS; cron dự phòng ấm tự chép sang RTDB mỗi 5 phút & hỗ trợ chuyển nóng 1-click."
  }),
  Object.freeze({
    domain: "pin_vault_and_claims",
    label: "Kho mã PIN & Claims bảo mật",
    primaryEngine: "pocketbase",
    standbyEngine: "rtdb",
    syncPolicy: "dual_sync_on_switch",
    note: "PIN hash SHA-256 đồng bộ trọn vẹn giữa PocketBase & RTDB khi chép dự phòng / chuyển đổi engine."
  }),
  Object.freeze({
    domain: "audit_logs",
    label: "Nhật ký thay đổi điểm (Audit Log)",
    primaryEngine: "pocketbase",
    standbyEngine: "rtdb",
    syncPolicy: "append_only_with_merged_read",
    note: "Ghi append-only theo eventId trên engine đang chạy và tự gộp lịch sử từ cả PocketBase + RTDB khi tra cứu."
  }),
  Object.freeze({
    domain: "server_backups",
    label: "Bản sao lưu Server (Backup)",
    primaryEngine: "pocketbase",
    standbyEngine: "rtdb",
    syncPolicy: "active_write_fallback_read",
    note: "Lưu trên engine đang chạy và tự động fallback đọc bản sao lưu từ engine còn lại."
  }),
  Object.freeze({
    domain: "portal_index",
    label: "Danh mục giải Portal công khai",
    primaryEngine: "pocketbase",
    standbyEngine: "rtdb",
    syncPolicy: "edge_pb_first_rtdb_fallback",
    note: "Cloudflare Edge Worker ưu tiên đọc PocketBase `/api/dgl/portal-index`, tự fallback sang RTDB khi cần."
  }),
  Object.freeze({
    domain: "realtime_presence",
    label: "Kênh Realtime SSE / Presence kết nối",
    primaryEngine: "pocketbase",
    standbyEngine: "rtdb",
    syncPolicy: "engine_native",
    note: "PocketBase dùng SSE hẹp cho Caddie/Admin (khán giả 0 SSE qua Edge Cache); RTDB dùng HTTP REST cho Caddie/Khán giả (0 WS)."
  })
]);

const textEncoder = typeof TextEncoder !== "undefined" ? new TextEncoder() : null;

/**
 * Ước lượng kích thước JSON theo byte UTF-8 để đo băng thông đọc/ghi PocketBase & RTDB.
 */
export function estimatePayloadBytes(value) {
  if (value === null || value === undefined) return 0;
  try {
    const serialized = typeof value === "string" ? value : JSON.stringify(value);
    if (!serialized) return 0;
    return textEncoder ? textEncoder.encode(serialized).length : serialized.length;
  } catch (e) {
    return 0;
  }
}

export function formatBytesVN(bytes) {
  const num = Number(bytes);
  if (!Number.isFinite(num) || num <= 0) return "0 B";
  if (num < 1024) return `${Math.round(num)} B`;
  if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
  if (num < 1024 * 1024 * 1024) return `${(num / (1024 * 1024)).toFixed(2)} MB`;
  return `${(num / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function fnv1a32Hex(str) {
  let hash = 0x811c9dc5;
  const input = String(str || "");
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function toEntityMap(listOrObj) {
  const map = new Map();
  if (Array.isArray(listOrObj)) {
    listOrObj.forEach((item, idx) => {
      if (!item || typeof item !== "object") return;
      const id = String(item.id || `item_${idx}`);
      map.set(id, item);
    });
  } else if (listOrObj && typeof listOrObj === "object") {
    Object.entries(listOrObj).forEach(([k, item]) => {
      if (!item || typeof item !== "object") return;
      const id = String(item.id || k);
      map.set(id, item);
    });
  }
  return map;
}

function canonicalizeFlight(fl) {
  const players = (Array.isArray(fl.players) ? fl.players : [])
    .filter(Boolean)
    .map((p, idx) => `${String(p.id || `p${idx + 1}`)}${p.excluded ? ":OB" : ""}`)
    .sort();
  const rawScores = fl.scores && typeof fl.scores === "object" ? fl.scores : {};
  const cleanScores = {};
  let scoredCount = 0;

  Object.keys(rawScores)
    .sort()
    .forEach((pid) => {
      const holeMap = rawScores[pid];
      if (!holeMap || typeof holeMap !== "object") return;
      const sortedHoles = {};
      Object.keys(holeMap)
        .sort((a, b) => Number(a) - Number(b))
        .forEach((hKey) => {
          const val = Number(holeMap[hKey]);
          if (Number.isFinite(val) && val >= 1 && val <= 25) {
            sortedHoles[String(hKey)] = val;
            scoredCount++;
          }
        });
      if (Object.keys(sortedHoles).length > 0) {
        cleanScores[pid] = sortedHoles;
      }
    });

  return {
    scoredCount,
    locked: Boolean(fl.locked === true),
    canonical: {
      id: String(fl.id || ""),
      startHole: Number(fl.startHole) || 1,
      startHoleExplicit: Boolean(fl.startHoleExplicit),
      locked: Boolean(fl.locked === true),
      adminUnlockedOverride: Boolean(fl.adminUnlockedOverride === true),
      finishedAt: Number(fl.finishedAt) > 0 ? Number(fl.finishedAt) : null,
      players,
      scores: cleanScores
    }
  };
}

function canonicalizeMatch(m) {
  const rawHoles = m.holes && typeof m.holes === "object" ? m.holes : {};
  const sortedHoles = {};
  let scoredCount = 0;

  Object.keys(rawHoles)
    .sort((a, b) => Number(a) - Number(b))
    .forEach((hKey) => {
      const val = String(rawHoles[hKey] || "").trim().toUpperCase();
      if (val) {
        sortedHoles[String(hKey)] = val;
        scoredCount++;
      }
    });

  return {
    scoredCount,
    locked: Boolean(m.locked === true),
    canonical: {
      id: String(m.id || ""),
      day: Number(m.day) || 1,
      startHole: Number(m.startHole) || 1,
      startHoleExplicit: Boolean(m.startHoleExplicit),
      locked: Boolean(m.locked === true),
      adminUnlockedOverride: Boolean(m.adminUnlockedOverride === true),
      finishedAt: Number(m.finishedAt) > 0 ? Number(m.finishedAt) : null,
      holes: sortedHoles
    }
  };
}

/**
 * Tính chữ ký chuẩn hóa (FNV-1a 32-bit hex) & thống kê tổng điểm của một giải đấu.
 */
export function computeTournamentParityDigest(normalized) {
  if (!normalized || typeof normalized !== "object") {
    return {
      name: "",
      formatType: "",
      storageLayout: "",
      resultStatus: "LIVE",
      scoringLocked: false,
      flightCount: 0,
      matchCount: 0,
      golferCount: 0,
      scoredEntries: 0,
      lockedEntitiesCount: 0,
      checksum: fnv1a32Hex("EMPTY")
    };
  }

  const settings = normalized.settings || {};
  const flightsMap = toEntityMap(normalized.flights);
  const matchesMap = toEntityMap(normalized.matches);

  const canonicalFlights = [];
  const canonicalMatches = [];
  let scoredEntries = 0;
  let lockedEntitiesCount = 0;
  let golferCount = 0;

  Array.from(flightsMap.keys())
    .sort()
    .forEach((id) => {
      const rawFl = { ...flightsMap.get(id), id };
      golferCount += Array.isArray(rawFl.players) ? rawFl.players.length : 0;
      const c = canonicalizeFlight(rawFl);
      scoredEntries += c.scoredCount;
      if (c.locked) lockedEntitiesCount++;
      canonicalFlights.push(c.canonical);
    });

  Array.from(matchesMap.keys())
    .sort()
    .forEach((id) => {
      const rawM = { ...matchesMap.get(id), id };
      golferCount +=
        (Array.isArray(rawM.teamAPlayers) ? rawM.teamAPlayers.length : 0) +
        (Array.isArray(rawM.teamBPlayers) ? rawM.teamBPlayers.length : 0);
      const c = canonicalizeMatch(rawM);
      scoredEntries += c.scoredCount;
      if (c.locked) lockedEntitiesCount++;
      canonicalMatches.push(c.canonical);
    });

  const activeCombos = Array.isArray(settings.activeCourseCombos)
    ? [...settings.activeCourseCombos].map(String).sort()
    : [];

  const canonicalSettings = {
    name: String(settings.name || "").trim(),
    formatType: String(settings.formatType || "stroke_net"),
    scoringLocked: Boolean(settings.scoringLocked === true),
    resultStatus: String(settings.resultStatus || "LIVE").trim().toUpperCase(),
    courseCombo: String(settings.courseCombo || "AB"),
    activeCourseCombos: activeCombos
  };

  const checksum = fnv1a32Hex(
    JSON.stringify({
      settings: canonicalSettings,
      flights: canonicalFlights,
      matches: canonicalMatches
    })
  );

  return {
    name: canonicalSettings.name,
    formatType: canonicalSettings.formatType,
    storageLayout: String(normalized.storageLayout || "sharded_v2"),
    resultStatus: canonicalSettings.resultStatus,
    scoringLocked: canonicalSettings.scoringLocked,
    flightCount: canonicalFlights.length,
    matchCount: canonicalMatches.length,
    golferCount,
    scoredEntries,
    lockedEntitiesCount,
    checksum
  };
}

/**
 * So sánh dữ liệu thực tế giữa engine nguồn (chính) và engine đích (dự phòng).
 */
export function compareEnginePayloads(
  sourceData,
  targetData,
  { sourceEngine = "pocketbase", targetEngine = "rtdb" } = {}
) {
  const sourceDigest = computeTournamentParityDigest(sourceData);
  const targetDigest = computeTournamentParityDigest(targetData);

  if (!sourceData || !targetData) {
    const missingInTarget = [];
    if (sourceData && !targetData) {
      toEntityMap(sourceData.flights).forEach((_, id) => missingInTarget.push(`flight:${id}`));
      toEntityMap(sourceData.matches).forEach((_, id) => missingInTarget.push(`match:${id}`));
    }
    const scoreLag = Math.max(0, sourceDigest.scoredEntries - targetDigest.scoredEntries);
    return {
      inSync: false,
      sourceEngine,
      targetEngine,
      sourceDigest,
      targetDigest,
      missingInTarget,
      extraInTarget: [],
      entityDiffs: [],
      scoreLag,
      summaryText: !targetData
        ? `${targetEngine.toUpperCase()} chưa có dữ liệu giải đấu (lệch ${scoreLag} lượt điểm).`
        : `${sourceEngine.toUpperCase()} chưa có dữ liệu giải đấu để đối chiếu.`
    };
  }

  const missingInTarget = [];
  const extraInTarget = [];
  const entityDiffs = [];

  if (sourceDigest.scoringLocked !== targetDigest.scoringLocked) {
    entityDiffs.push("settings:scoringLocked");
  }
  if (sourceDigest.resultStatus !== targetDigest.resultStatus) {
    entityDiffs.push("settings:resultStatus");
  }

  const diffGroup = (prefix, srcGroup, tgtGroup, canonicalizer) => {
    const srcMap = toEntityMap(srcGroup);
    const tgtMap = toEntityMap(tgtGroup);
    const allIds = Array.from(new Set([...srcMap.keys(), ...tgtMap.keys()])).sort();
    for (const id of allIds) {
      const sItem = srcMap.get(id);
      const tItem = tgtMap.get(id);
      if (sItem && !tItem) {
        missingInTarget.push(`${prefix}:${id}`);
        continue;
      }
      if (!sItem && tItem) {
        extraInTarget.push(`${prefix}:${id}`);
        continue;
      }
      const sCanon = JSON.stringify(canonicalizer({ ...sItem, id }).canonical);
      const tCanon = JSON.stringify(canonicalizer({ ...tItem, id }).canonical);
      if (sCanon !== tCanon) {
        entityDiffs.push(`${prefix}:${id}`);
      }
    }
  };

  const isStroke = isStrokePlayFormat(sourceDigest.formatType || targetDigest.formatType);
  if (isStroke || sourceDigest.flightCount > 0 || targetDigest.flightCount > 0) {
    diffGroup("flight", sourceData.flights, targetData.flights, canonicalizeFlight);
  }
  if (!isStroke || sourceDigest.matchCount > 0 || targetDigest.matchCount > 0) {
    diffGroup("match", sourceData.matches, targetData.matches, canonicalizeMatch);
  }

  const scoreLag = sourceDigest.scoredEntries - targetDigest.scoredEntries;
  const inSync =
    missingInTarget.length === 0 &&
    extraInTarget.length === 0 &&
    entityDiffs.length === 0 &&
    sourceDigest.checksum === targetDigest.checksum;

  const summaryText = inSync
    ? `Khớp 100% giữa ${sourceEngine.toUpperCase()} & ${targetEngine.toUpperCase()} (${sourceDigest.scoredEntries} lượt điểm • #${sourceDigest.checksum}).`
    : `Lệch dữ liệu giữa ${sourceEngine.toUpperCase()} (${sourceDigest.scoredEntries} điểm) và ${targetEngine.toUpperCase()} (${targetDigest.scoredEntries} điểm): thiếu ${missingInTarget.length}, thừa ${extraInTarget.length}, khác ${entityDiffs.length}.`;

  return {
    inSync,
    sourceEngine,
    targetEngine,
    sourceDigest,
    targetDigest,
    missingInTarget,
    extraInTarget,
    entityDiffs,
    scoreLag,
    summaryText
  };
}

export const DEFAULT_LATENCY_SAMPLE_CAP = 60;

export const FRESHNESS_THRESHOLDS = Object.freeze({
  sseHealthySec: 5,
  edgeHealthySec: 15,
  warningSec: 30,
  criticalSec: 60
});

export const FAILOVER_STATES = Object.freeze({
  HEALTHY: "healthy",
  DEGRADED: "degraded",
  FAILOVER_PENDING: "failover_pending",
  FAILED_OVER: "failed_over",
  RECOVERING: "recovering"
});

export const FAILOVER_DEFAULTS = Object.freeze({
  failureThreshold: 3,
  cooldownMs: 60000,
  recoverySuccessThreshold: 3
});

const VALID_FAILOVER_STATUSES = new Set(Object.values(FAILOVER_STATES));

function toPositiveMs(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function roundOneDecimal(value) {
  return Math.round(value * 10) / 10;
}

/**
 * Tính phân vị (p50, p95...) cho mảng mẫu thời gian (ms), làm tròn 1 chữ số thập phân.
 * Trả về `null` nếu không có mẫu hợp lệ.
 */
export function computePercentile(samples, pct) {
  if (!Array.isArray(samples) || samples.length === 0) return null;
  const clean = [];
  for (let i = 0; i < samples.length; i++) {
    const num = Number(samples[i]);
    if (Number.isFinite(num) && num >= 0) {
      clean.push(num);
    }
  }
  if (clean.length === 0) return null;
  clean.sort((a, b) => a - b);
  const clampedPct = Math.min(100, Math.max(0, Number(pct) || 0));
  if (clean.length === 1) return roundOneDecimal(clean[0]);
  const rank = (clampedPct / 100) * (clean.length - 1);
  const lower = Math.floor(rank);
  const upper = Math.ceil(rank);
  if (lower === upper) return roundOneDecimal(clean[lower]);
  const weight = rank - lower;
  return roundOneDecimal(clean[lower] + (clean[upper] - clean[lower]) * weight);
}

function pushRollingSample(list, value, cap = DEFAULT_LATENCY_SAMPLE_CAP) {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return Array.isArray(list) ? list : [];
  const next = Array.isArray(list) ? list : [];
  next.push(roundOneDecimal(num));
  const limit = Math.max(1, Number(cap) || DEFAULT_LATENCY_SAMPLE_CAP);
  if (next.length > limit) {
    next.splice(0, next.length - limit);
  }
  return next;
}

export function buildDimensionKey({
  engine = "unknown",
  transport = "unknown",
  view = "unknown",
  visibility = "visible"
} = {}) {
  const e = String(engine || "unknown").trim().toLowerCase() || "unknown";
  const t = String(transport || "unknown").trim().toLowerCase() || "unknown";
  const v = String(view || "unknown").trim().toLowerCase() || "unknown";
  const vis = String(visibility || "visible").trim().toLowerCase() || "visible";
  return `${e}|${t}|${v}|${vis}`;
}

export function ensurePerformanceStats(stats = {}) {
  const target = stats && typeof stats === "object" ? stats : {};
  if (!Array.isArray(target.fetchLatencySamples)) target.fetchLatencySamples = [];
  if (!Number.isFinite(Number(target.lastFetchLatencyMs))) target.lastFetchLatencyMs = null;
  if (!Number.isFinite(Number(target.fetchCount))) target.fetchCount = 0;
  if (!Number.isFinite(Number(target.sseReconnectCount))) target.sseReconnectCount = 0;
  if (!Number.isFinite(Number(target.sseConnectedDurationMs))) target.sseConnectedDurationMs = 0;
  if (!Number.isFinite(Number(target.sseConnectedSince))) target.sseConnectedSince = 0;
  if (!Number.isFinite(Number(target.sseFallbackCount))) target.sseFallbackCount = 0;
  if (!Number.isFinite(Number(target.lastEventAt))) target.lastEventAt = 0;
  if (!Number.isFinite(Number(target.fullRenderCount))) target.fullRenderCount = 0;
  if (!Number.isFinite(Number(target.incrementalRenderCount))) target.incrementalRenderCount = 0;
  if (!Array.isArray(target.renderDurationSamples)) target.renderDurationSamples = [];
  if (!Number.isFinite(Number(target.lastRenderDurationMs))) target.lastRenderDurationMs = null;
  if (!Number.isFinite(Number(target.edgeHitCount))) target.edgeHitCount = 0;
  if (!Number.isFinite(Number(target.edgeMissCount))) target.edgeMissCount = 0;
  if (!Number.isFinite(Number(target.edgeBypassCount))) target.edgeBypassCount = 0;
  if (!Number.isFinite(Number(target.fallbackCount))) target.fallbackCount = 0;
  if (!Number.isFinite(Number(target.offlineQueueOldestAgeMs))) target.offlineQueueOldestAgeMs = 0;
  if (!Number.isFinite(Number(target.offlineQueueOldestQueuedAt))) target.offlineQueueOldestQueuedAt = 0;
  if (!Number.isFinite(Number(target.offlineQueueRetryCount))) target.offlineQueueRetryCount = 0;
  if (!Number.isFinite(Number(target.offlineQueueNextRetryAt))) target.offlineQueueNextRetryAt = 0;
  if (!target.byDimension || typeof target.byDimension !== "object") target.byDimension = {};
  return target;
}

function getOrCreateDimensionBucket(stats, dimInput = {}) {
  const engine = String(dimInput.engine || "unknown").trim().toLowerCase() || "unknown";
  const transport = String(dimInput.transport || "unknown").trim().toLowerCase() || "unknown";
  const view = String(dimInput.view || "unknown").trim().toLowerCase() || "unknown";
  const visibility = String(dimInput.visibility || "visible").trim().toLowerCase() || "visible";
  const key = buildDimensionKey({ engine, transport, view, visibility });
  if (!stats.byDimension[key]) {
    stats.byDimension[key] = {
      engine,
      transport,
      view,
      visibility,
      count: 0,
      errorCount: 0,
      lastSyncAt: 0,
      lastEventAt: 0,
      samples: []
    };
  }
  return stats.byDimension[key];
}

export function recordFetchMetric(
  stats,
  {
    latencyMs = null,
    engine = "unknown",
    transport = "unknown",
    view = "unknown",
    visibility = "visible",
    ok = true,
    edgeCache = "",
    fallback = false,
    now = Date.now(),
    cap = DEFAULT_LATENCY_SAMPLE_CAP
  } = {}
) {
  const target = ensurePerformanceStats(stats);
  const ts = toPositiveMs(now) || Date.now();
  const bucket = getOrCreateDimensionBucket(target, { engine, transport, view, visibility });

  target.fetchCount++;
  bucket.count++;

  if (latencyMs !== null && latencyMs !== undefined && Number.isFinite(Number(latencyMs)) && Number(latencyMs) >= 0) {
    const rounded = roundOneDecimal(Number(latencyMs));
    target.fetchLatencySamples = pushRollingSample(target.fetchLatencySamples, rounded, cap);
    target.lastFetchLatencyMs = rounded;
    bucket.samples = pushRollingSample(bucket.samples, rounded, cap);
  }

  if (ok) {
    bucket.lastSyncAt = ts;
    target.lastSyncAt = Math.max(toPositiveMs(target.lastSyncAt), ts);
  } else {
    bucket.errorCount++;
  }

  const normEdge = String(edgeCache || "").trim().toUpperCase();
  if (normEdge === "HIT") {
    target.edgeHitCount++;
  } else if (normEdge === "MISS") {
    target.edgeMissCount++;
  } else if (normEdge === "BYPASS") {
    target.edgeBypassCount++;
  }

  if (fallback) {
    target.fallbackCount++;
  }

  return target;
}

export function recordSseLifecycleMetric(
  stats,
  {
    event = "event",
    engine = "pocketbase",
    transport = "tv_sse",
    view = "tv",
    visibility = "visible",
    now = Date.now()
  } = {}
) {
  const target = ensurePerformanceStats(stats);
  const ts = toPositiveMs(now) || Date.now();
  const bucket = getOrCreateDimensionBucket(target, { engine, transport, view, visibility });

  if (event === "connected") {
    if (!target.sseConnectedSince) {
      target.sseConnectedSince = ts;
    }
  } else if (event === "reconnect") {
    target.sseReconnectCount++;
    if (target.sseConnectedSince > 0 && ts > target.sseConnectedSince) {
      target.sseConnectedDurationMs += ts - target.sseConnectedSince;
    }
    target.sseConnectedSince = ts;
  } else if (event === "disconnected") {
    if (target.sseConnectedSince > 0 && ts > target.sseConnectedSince) {
      target.sseConnectedDurationMs += ts - target.sseConnectedSince;
    }
    target.sseConnectedSince = 0;
  } else if (event === "event") {
    target.lastEventAt = Math.max(toPositiveMs(target.lastEventAt), ts);
    bucket.lastEventAt = ts;
    bucket.count++;
  } else if (event === "fallback") {
    target.sseFallbackCount++;
    target.fallbackCount++;
    bucket.errorCount++;
    if (target.sseConnectedSince > 0 && ts > target.sseConnectedSince) {
      target.sseConnectedDurationMs += ts - target.sseConnectedSince;
    }
    target.sseConnectedSince = 0;
  }

  return target;
}

export function recordRenderMetric(
  stats,
  { mode = "incremental", durationMs = null, cap = DEFAULT_LATENCY_SAMPLE_CAP } = {}
) {
  const target = ensurePerformanceStats(stats);
  if (mode === "full") {
    target.fullRenderCount++;
  } else {
    target.incrementalRenderCount++;
  }
  if (durationMs !== null && durationMs !== undefined && Number.isFinite(Number(durationMs)) && Number(durationMs) >= 0) {
    const rounded = roundOneDecimal(Number(durationMs));
    target.renderDurationSamples = pushRollingSample(target.renderDurationSamples, rounded, cap);
    target.lastRenderDurationMs = rounded;
  }
  return target;
}

export function recordOfflineQueueTelemetry(
  stats,
  { queue = [], retryCount, nextRetryAt, now = Date.now() } = {}
) {
  const target = ensurePerformanceStats(stats);
  const ts = toPositiveMs(now) || Date.now();
  const items = Array.isArray(queue) ? queue : [];

  let oldestQueuedAt = 0;
  let maxRetry = 0;
  let earliestNextRetryAt = 0;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item || typeof item !== "object") continue;
    const qAt = toPositiveMs(item.queuedAt || item.createdAt);
    if (qAt > 0 && (oldestQueuedAt === 0 || qAt < oldestQueuedAt)) {
      oldestQueuedAt = qAt;
    }
    const rCount = Math.max(0, Number(item.retryCount) || 0);
    if (rCount > maxRetry) maxRetry = rCount;
    const nRetry = toPositiveMs(item.nextRetryAt);
    if (nRetry > 0 && (earliestNextRetryAt === 0 || nRetry < earliestNextRetryAt)) {
      earliestNextRetryAt = nRetry;
    }
  }

  target.offlineQueueOldestQueuedAt = oldestQueuedAt;
  target.offlineQueueOldestAgeMs = oldestQueuedAt > 0 ? Math.max(0, ts - oldestQueuedAt) : 0;
  target.offlineQueueRetryCount =
    retryCount !== undefined && retryCount !== null ? Math.max(0, Number(retryCount) || 0) : maxRetry;
  target.offlineQueueNextRetryAt =
    nextRetryAt !== undefined && nextRetryAt !== null ? toPositiveMs(nextRetryAt) : earliestNextRetryAt;

  return target;
}

export function summarizePerformanceMetrics(stats = {}, { now = Date.now(), localOfflineQueue = null } = {}) {
  const s = stats && typeof stats === "object" ? stats : {};
  const ts = toPositiveMs(now) || Date.now();

  const fetchSamples = Array.isArray(s.fetchLatencySamples) ? s.fetchLatencySamples : [];
  const fetchLatencyMs = {
    p50: fetchSamples.length > 0 ? computePercentile(fetchSamples, 50) : s.fetchLatencyMs?.p50 ?? null,
    p95: fetchSamples.length > 0 ? computePercentile(fetchSamples, 95) : s.fetchLatencyMs?.p95 ?? null,
    last:
      s.lastFetchLatencyMs !== undefined && s.lastFetchLatencyMs !== null && Number.isFinite(Number(s.lastFetchLatencyMs))
        ? roundOneDecimal(Number(s.lastFetchLatencyMs))
        : fetchSamples.length > 0
          ? roundOneDecimal(Number(fetchSamples[fetchSamples.length - 1]))
          : s.fetchLatencyMs?.last ?? null,
    count: Math.max(fetchSamples.length, Number(s.fetchCount) || Number(s.fetchLatencyMs?.count) || 0)
  };

  const renderSamples = Array.isArray(s.renderDurationSamples) ? s.renderDurationSamples : [];
  const renderDurationMs = {
    p50: renderSamples.length > 0 ? computePercentile(renderSamples, 50) : s.renderDurationMs?.p50 ?? null,
    p95: renderSamples.length > 0 ? computePercentile(renderSamples, 95) : s.renderDurationMs?.p95 ?? null,
    last:
      s.lastRenderDurationMs !== undefined && s.lastRenderDurationMs !== null && Number.isFinite(Number(s.lastRenderDurationMs))
        ? roundOneDecimal(Number(s.lastRenderDurationMs))
        : renderSamples.length > 0
          ? roundOneDecimal(Number(renderSamples[renderSamples.length - 1]))
          : s.renderDurationMs?.last ?? null,
    count: Math.max(
      renderSamples.length,
      (Number(s.fullRenderCount) || 0) + (Number(s.incrementalRenderCount) || 0),
      Number(s.renderDurationMs?.count) || 0
    )
  };

  const sseConnectedSince = toPositiveMs(s.sseConnectedSince);
  const activeSseMs = sseConnectedSince > 0 && ts > sseConnectedSince ? ts - sseConnectedSince : 0;
  const sseConnectedDurationMs = Math.max(0, Math.round((Number(s.sseConnectedDurationMs) || 0) + activeSseMs));
  const sseReconnectCount = Math.max(0, Number(s.sseReconnectCount) || 0);
  const lastEventAt = toPositiveMs(s.lastEventAt);
  const lastSyncAt = toPositiveMs(s.lastSyncAt);
  const latestUpdateAt = Math.max(lastEventAt, lastSyncAt);
  const leaderboardFreshnessMs =
    latestUpdateAt > 0
      ? Math.max(0, ts - latestUpdateAt)
      : Number.isFinite(Number(s.leaderboardFreshnessMs)) && Number(s.leaderboardFreshnessMs) >= 0
        ? Math.round(Number(s.leaderboardFreshnessMs))
        : null;

  const edgeBypassCount = Math.max(0, Number(s.edgeBypassCount) || 0);
  const edgeHitCount = Math.max(
    Math.max(0, Number(s.edgeHitCount) || 0),
    Math.max(0, Number(s.edgeCacheHits) || 0)
  );
  const rawEdgeMiss = Math.max(0, Number(s.edgeMissCount) || 0);
  const compatEdgeMiss = Math.max(0, (Number(s.edgeCacheMisses) || 0) - edgeBypassCount);
  const edgeMissCount = rawEdgeMiss > 0 ? rawEdgeMiss : compatEdgeMiss;

  const fallbackCount = Math.max(
    Math.max(0, Number(s.fallbackCount) || 0),
    Math.max(0, Number(s.edgeFallbackCount) || 0) + Math.max(0, Number(s.sseFallbackCount) || 0)
  );

  // Offline queue telemetry: ưu tiên dữ liệu queue trực tiếp nếu được truyền vào
  let offlineQueueOldestQueuedAt = toPositiveMs(s.offlineQueueOldestQueuedAt);
  let offlineQueueOldestAgeMs =
    offlineQueueOldestQueuedAt > 0
      ? Math.max(0, ts - offlineQueueOldestQueuedAt)
      : Math.max(0, Number(s.offlineQueueOldestAgeMs) || 0);
  let offlineQueueRetryCount = Math.max(0, Number(s.offlineQueueRetryCount) || 0);
  let offlineQueueNextRetryAt = toPositiveMs(s.offlineQueueNextRetryAt);

  if (Array.isArray(localOfflineQueue)) {
    const tmp = {};
    recordOfflineQueueTelemetry(tmp, { queue: localOfflineQueue, now: ts });
    if (localOfflineQueue.length > 0) {
      offlineQueueOldestQueuedAt = tmp.offlineQueueOldestQueuedAt;
      offlineQueueOldestAgeMs = tmp.offlineQueueOldestAgeMs;
      offlineQueueRetryCount = Math.max(offlineQueueRetryCount, tmp.offlineQueueRetryCount);
      if (tmp.offlineQueueNextRetryAt > 0) {
        offlineQueueNextRetryAt = tmp.offlineQueueNextRetryAt;
      }
    } else if (!offlineQueueOldestQueuedAt) {
      offlineQueueOldestAgeMs = 0;
    }
  }

  const byDimension = {};
  const rawDims = s.byDimension && typeof s.byDimension === "object" ? s.byDimension : {};
  for (const [key, bucket] of Object.entries(rawDims)) {
    if (!bucket || typeof bucket !== "object") continue;
    const bSamples = Array.isArray(bucket.samples) ? bucket.samples : [];
    byDimension[key] = {
      engine: String(bucket.engine || "unknown"),
      transport: String(bucket.transport || "unknown"),
      view: String(bucket.view || "unknown"),
      visibility: String(bucket.visibility || "visible"),
      count: Math.max(0, Number(bucket.count) || 0),
      errorCount: Math.max(0, Number(bucket.errorCount) || 0),
      lastSyncAt: toPositiveMs(bucket.lastSyncAt),
      lastEventAt: toPositiveMs(bucket.lastEventAt),
      p50Ms: bSamples.length > 0 ? computePercentile(bSamples, 50) : bucket.p50Ms ?? null,
      p95Ms: bSamples.length > 0 ? computePercentile(bSamples, 95) : bucket.p95Ms ?? null
    };
  }

  return {
    fetchLatencyMs,
    sseReconnectCount,
    sseConnectedDurationMs,
    lastEventAt,
    leaderboardFreshnessMs,
    fullRenderCount: Math.max(0, Number(s.fullRenderCount) || 0),
    incrementalRenderCount: Math.max(0, Number(s.incrementalRenderCount) || 0),
    renderDurationMs,
    edgeHitCount,
    edgeMissCount,
    edgeBypassCount,
    fallbackCount,
    offlineQueueOldestAgeMs,
    offlineQueueOldestQueuedAt,
    offlineQueueRetryCount,
    offlineQueueNextRetryAt,
    byDimension
  };
}

export function createTelemetryStore(initial = {}) {
  const stats = ensurePerformanceStats({ ...(initial && typeof initial === "object" ? initial : {}) });
  return {
    stats,
    recordFetch(opts = {}) {
      return recordFetchMetric(stats, opts);
    },
    recordSse(opts = {}) {
      return recordSseLifecycleMetric(stats, opts);
    },
    recordRender(opts = {}) {
      return recordRenderMetric(stats, opts);
    },
    recordOfflineQueue(opts = {}) {
      return recordOfflineQueueTelemetry(stats, opts);
    },
    getSummary(opts = {}) {
      return summarizePerformanceMetrics(stats, opts);
    },
    reset() {
      Object.keys(stats).forEach((k) => {
        delete stats[k];
      });
      return ensurePerformanceStats(stats);
    }
  };
}

/**
 * Đánh giá độ tươi dữ liệu (P1.3) cho Leaderboard / TV Mode với nhãn văn bản rõ ràng.
 */
export function computeFreshnessStatus({
  now = Date.now(),
  lastSyncAt = 0,
  lastEventAt = 0,
  sseHeartbeatAt = 0,
  transport = "",
  isOnline = true,
  connected = null,
  isTvMode = false
} = {}) {
  const refNow = toPositiveMs(now) || Date.now();
  const normTransport = String(transport || "").trim().toLowerCase();
  const isSse =
    normTransport === "tv_sse" || normTransport === "caddie_sse" || normTransport === "admin_sse";
  const isEdgeRest = normTransport === "edge_rest";
  const isRtdb =
    normTransport === "rtdb_rest" ||
    normTransport === "caddie_rest" ||
    normTransport === "rtdb_ws" ||
    normTransport === "full_realtime" ||
    normTransport === "caddie_narrow";

  const transportLabel = isSse
    ? "Trực tiếp SSE"
    : isEdgeRest
      ? "Cập nhật Edge"
      : isRtdb
        ? "Cập nhật trực tiếp"
        : isTvMode
          ? "Cập nhật TV"
          : "Cập nhật Edge";

  const syncTs = toPositiveMs(lastSyncAt);
  const eventTs = toPositiveMs(lastEventAt);
  const hbTs = toPositiveMs(sseHeartbeatAt);
  const refTs = Math.max(syncTs, eventTs) || hbTs;

  if (isOnline === false) {
    if (refTs > 0) {
      const ageSec = Math.max(0, Math.floor((refNow - refTs) / 1000));
      return {
        level: "offline",
        ageSec,
        label: `Mất kết nối • ${ageSec} giây trước`,
        transportLabel,
        isStale: true
      };
    }
    return {
      level: "offline",
      ageSec: null,
      label: "Mất kết nối • Chưa có dữ liệu",
      transportLabel,
      isStale: true
    };
  }

  if (!refTs) {
    return {
      level: "syncing",
      ageSec: null,
      label: "Đang đồng bộ...",
      transportLabel,
      isStale: false
    };
  }

  const ageSec = Math.max(0, Math.floor((refNow - refTs) / 1000));

  if (isSse) {
    if (connected === false) {
      if (ageSec > FRESHNESS_THRESHOLDS.criticalSec) {
        return {
          level: "critical",
          ageSec,
          label: `Dữ liệu có thể đã cũ • ${ageSec} giây trước`,
          transportLabel,
          isStale: true
        };
      }
      return {
        level: "warning",
        ageSec,
        label:
          ageSec > FRESHNESS_THRESHOLDS.warningSec
            ? `Cập nhật chậm • ${ageSec} giây trước`
            : `Mất kết nối SSE • ${ageSec} giây trước`,
        transportLabel,
        isStale: true
      };
    }

    const hbAgeSec = hbTs > 0 ? Math.max(0, Math.floor((refNow - hbTs) / 1000)) : null;
    const sseHeartbeatFresh =
      connected === true && hbAgeSec !== null && hbAgeSec <= FRESHNESS_THRESHOLDS.warningSec;

    if (
      ageSec <= FRESHNESS_THRESHOLDS.sseHealthySec ||
      sseHeartbeatFresh ||
      (connected === true && ageSec <= FRESHNESS_THRESHOLDS.warningSec)
    ) {
      return {
        level: "healthy",
        ageSec,
        label: `Trực tiếp SSE • ${ageSec} giây trước`,
        transportLabel,
        isStale: false
      };
    }

    if (ageSec <= FRESHNESS_THRESHOLDS.warningSec) {
      return {
        level: "healthy",
        ageSec,
        label: `Trực tiếp SSE • ${ageSec} giây trước`,
        transportLabel,
        isStale: false
      };
    }

    if (ageSec <= FRESHNESS_THRESHOLDS.criticalSec) {
      return {
        level: "warning",
        ageSec,
        label: `Cập nhật chậm • ${ageSec} giây trước`,
        transportLabel,
        isStale: true
      };
    }

    return {
      level: "critical",
      ageSec,
      label: `Dữ liệu có thể đã cũ • ${ageSec} giây trước`,
      transportLabel,
      isStale: true
    };
  }

  if (ageSec <= FRESHNESS_THRESHOLDS.warningSec) {
    return {
      level: "healthy",
      ageSec,
      label: `${transportLabel} • ${ageSec} giây trước`,
      transportLabel,
      isStale: false
    };
  }

  if (ageSec <= FRESHNESS_THRESHOLDS.criticalSec) {
    return {
      level: "warning",
      ageSec,
      label: `Cập nhật chậm • ${ageSec} giây trước`,
      transportLabel,
      isStale: true
    };
  }

  return {
    level: "critical",
    ageSec,
    label: `Dữ liệu có thể đã cũ • ${ageSec} giây trước`,
    transportLabel,
    isStale: true
  };
}

/**
 * ============================================================================
 * P1.11 FAILOVER STATE MACHINE (Thuần túy, chống flapping bằng hysteresis + cooldown)
 * ============================================================================
 */
export function createFailoverStateMachineState(initial = {}) {
  const raw = initial && typeof initial === "object" ? initial : {};
  let status = String(raw.status || "").trim().toLowerCase();
  if (!VALID_FAILOVER_STATUSES.has(status)) {
    status = raw.active ? FAILOVER_STATES.FAILED_OVER : FAILOVER_STATES.HEALTHY;
  }
  return {
    status,
    active: Boolean(raw.active),
    attempted: Boolean(raw.attempted),
    readyForFailback: Boolean(raw.readyForFailback),
    fromEngine: raw.fromEngine ? String(raw.fromEngine) : null,
    toEngine: raw.toEngine ? String(raw.toEngine) : null,
    reason: raw.reason ? String(raw.reason) : null,
    error: raw.error ? String(raw.error) : null,
    at: toPositiveMs(raw.at),
    consecutiveFailures: Math.max(0, Number(raw.consecutiveFailures) || 0),
    consecutiveRecoverySuccesses: Math.max(0, Number(raw.consecutiveRecoverySuccesses) || 0),
    lastTransitionAt: toPositiveMs(raw.lastTransitionAt),
    cooldownUntil: toPositiveMs(raw.cooldownUntil),
    lastKnownGoodChecksum: raw.lastKnownGoodChecksum ? String(raw.lastKnownGoodChecksum) : null,
    lastKnownGoodAt: toPositiveMs(raw.lastKnownGoodAt),
    standbyLagWarning: Math.max(0, Number(raw.standbyLagWarning) || 0),
    history: Array.isArray(raw.history) ? raw.history.slice(0, 20) : []
  };
}

function appendFailoverHistory(history, entry) {
  const prev = Array.isArray(history) ? history : [];
  return [entry, ...prev].slice(0, 20);
}

export function recordFailoverFailure(
  state,
  {
    now = Date.now(),
    reason = "",
    error = "",
    engine = null,
    failureThreshold = FAILOVER_DEFAULTS.failureThreshold,
    cooldownMs = FAILOVER_DEFAULTS.cooldownMs
  } = {}
) {
  const cur = createFailoverStateMachineState(state);
  const ts = toPositiveMs(now) || Date.now();
  const threshold = Math.max(1, Number(failureThreshold) || FAILOVER_DEFAULTS.failureThreshold);
  const nextFailures = cur.consecutiveFailures + 1;
  const inCooldown = cur.cooldownUntil > 0 && ts < cur.cooldownUntil;
  const cleanReason = reason ? String(reason) : cur.reason;
  const cleanError = error ? String(error) : cur.error;

  if (nextFailures >= threshold) {
    if (inCooldown) {
      const nextStatus =
        cur.status === FAILOVER_STATES.HEALTHY ? FAILOVER_STATES.DEGRADED : cur.status;
      const nextState = {
        ...cur,
        status: nextStatus,
        reason: cleanReason,
        error: cleanError,
        consecutiveFailures: nextFailures,
        consecutiveRecoverySuccesses: 0,
        lastTransitionAt: nextStatus !== cur.status ? ts : cur.lastTransitionAt,
        history: appendFailoverHistory(cur.history, {
          at: ts,
          from: cur.status,
          to: nextStatus,
          engine: engine || cur.fromEngine || null,
          reason: cleanReason || "COOLDOWN_ACTIVE",
          error: cleanError || "",
          skippedByCooldown: true
        })
      };
      return { state: nextState, shouldTriggerFailover: false, skippedByCooldown: true };
    }

    const nextState = {
      ...cur,
      status: FAILOVER_STATES.FAILOVER_PENDING,
      reason: cleanReason,
      error: cleanError,
      consecutiveFailures: nextFailures,
      consecutiveRecoverySuccesses: 0,
      lastTransitionAt: ts,
      history: appendFailoverHistory(cur.history, {
        at: ts,
        from: cur.status,
        to: FAILOVER_STATES.FAILOVER_PENDING,
        engine: engine || cur.fromEngine || null,
        reason: cleanReason || "FAILURE_THRESHOLD_REACHED",
        error: cleanError || "",
        cooldownMs: Math.max(0, Number(cooldownMs) || FAILOVER_DEFAULTS.cooldownMs)
      })
    };
    return { state: nextState, shouldTriggerFailover: true, skippedByCooldown: false };
  }

  const nextStatus =
    cur.status === FAILOVER_STATES.RECOVERING
      ? FAILOVER_STATES.FAILED_OVER
      : cur.status === FAILOVER_STATES.FAILED_OVER
        ? FAILOVER_STATES.FAILED_OVER
        : FAILOVER_STATES.DEGRADED;

  const statusChanged = nextStatus !== cur.status;
  const nextState = {
    ...cur,
    status: nextStatus,
    reason: cleanReason,
    error: cleanError,
    consecutiveFailures: nextFailures,
    consecutiveRecoverySuccesses: 0,
    lastTransitionAt: statusChanged ? ts : cur.lastTransitionAt,
    history: statusChanged
      ? appendFailoverHistory(cur.history, {
          at: ts,
          from: cur.status,
          to: nextStatus,
          engine: engine || cur.fromEngine || null,
          reason: cleanReason || "ENGINE_FAILURE",
          error: cleanError || ""
        })
      : cur.history
  };
  return { state: nextState, shouldTriggerFailover: false, skippedByCooldown: false };
}

export function markFailoverCommitted(
  state,
  {
    now = Date.now(),
    fromEngine = null,
    toEngine = null,
    reason = null,
    error = "",
    standbyLagWarning = 0,
    cooldownMs = FAILOVER_DEFAULTS.cooldownMs
  } = {}
) {
  const cur = createFailoverStateMachineState(state);
  const ts = toPositiveMs(now) || Date.now();
  const cd = Math.max(0, Number(cooldownMs ?? FAILOVER_DEFAULTS.cooldownMs) || 0);
  const cleanFrom = fromEngine ? String(fromEngine) : cur.fromEngine;
  const cleanTo = toEngine ? String(toEngine) : cur.toEngine;
  const cleanReason = reason ? String(reason) : cur.reason;
  const cleanError = error ? String(error) : "";

  return {
    ...cur,
    status: FAILOVER_STATES.FAILED_OVER,
    active: true,
    attempted: true,
    readyForFailback: false,
    fromEngine: cleanFrom,
    toEngine: cleanTo,
    reason: cleanReason,
    error: cleanError,
    at: ts,
    consecutiveFailures: 0,
    consecutiveRecoverySuccesses: 0,
    lastTransitionAt: ts,
    cooldownUntil: ts + cd,
    standbyLagWarning: Math.max(0, Number(standbyLagWarning) || 0),
    history: appendFailoverHistory(cur.history, {
      at: ts,
      from: cur.status,
      to: FAILOVER_STATES.FAILED_OVER,
      fromEngine: cleanFrom,
      toEngine: cleanTo,
      reason: cleanReason,
      error: cleanError,
      ok: true
    })
  };
}

export function recordFailoverRecoveryProbe(
  state,
  {
    now = Date.now(),
    ok = false,
    reason = "",
    recoverySuccessThreshold = FAILOVER_DEFAULTS.recoverySuccessThreshold,
    keepActiveUntilFailback = false
  } = {}
) {
  const cur = createFailoverStateMachineState(state);
  const ts = toPositiveMs(now) || Date.now();
  const threshold = Math.max(
    1,
    Number(recoverySuccessThreshold) || FAILOVER_DEFAULTS.recoverySuccessThreshold
  );

  if (cur.status !== FAILOVER_STATES.FAILED_OVER && cur.status !== FAILOVER_STATES.RECOVERING) {
    if (ok) {
      const changed = cur.status !== FAILOVER_STATES.HEALTHY;
      const nextState = {
        ...cur,
        status: FAILOVER_STATES.HEALTHY,
        readyForFailback: false,
        consecutiveFailures: 0,
        lastTransitionAt: changed ? ts : cur.lastTransitionAt,
        history: changed
          ? appendFailoverHistory(cur.history, {
              at: ts,
              from: cur.status,
              to: FAILOVER_STATES.HEALTHY,
              reason: reason || "HEALTHY_PROBE",
              ok: true
            })
          : cur.history
      };
      return { state: nextState, readyForFailback: false, recovered: true };
    }
    return { state: cur, readyForFailback: false, recovered: false };
  }

  if (!ok) {
    const changed = cur.status !== FAILOVER_STATES.FAILED_OVER || cur.readyForFailback;
    const nextState = {
      ...cur,
      status: FAILOVER_STATES.FAILED_OVER,
      readyForFailback: false,
      consecutiveRecoverySuccesses: 0,
      lastTransitionAt: changed ? ts : cur.lastTransitionAt,
      history: changed
        ? appendFailoverHistory(cur.history, {
            at: ts,
            from: cur.status,
            to: FAILOVER_STATES.FAILED_OVER,
            reason: reason || "RECOVERY_PROBE_FAILED",
            ok: false
          })
        : cur.history
    };
    return { state: nextState, readyForFailback: false, recovered: false };
  }

  const nextSuccesses = cur.consecutiveRecoverySuccesses + 1;
  if (nextSuccesses >= threshold) {
    if (keepActiveUntilFailback === true) {
      const changed = cur.status !== FAILOVER_STATES.RECOVERING || !cur.readyForFailback;
      const nextState = {
        ...cur,
        status: FAILOVER_STATES.RECOVERING,
        active: true,
        readyForFailback: true,
        consecutiveFailures: 0,
        consecutiveRecoverySuccesses: nextSuccesses,
        lastTransitionAt: changed ? ts : cur.lastTransitionAt,
        history: appendFailoverHistory(cur.history, {
          at: ts,
          from: cur.status,
          to: FAILOVER_STATES.RECOVERING,
          reason: reason || "RECOVERY_VERIFIED",
          ok: true,
          readyForFailback: true,
          consecutiveRecoverySuccesses: nextSuccesses
        })
      };
      return { state: nextState, readyForFailback: true, recovered: true };
    }
    const nextState = {
      ...cur,
      status: FAILOVER_STATES.HEALTHY,
      active: false,
      readyForFailback: false,
      consecutiveFailures: 0,
      consecutiveRecoverySuccesses: nextSuccesses,
      lastTransitionAt: ts,
      history: appendFailoverHistory(cur.history, {
        at: ts,
        from: cur.status,
        to: FAILOVER_STATES.HEALTHY,
        reason: reason || "RECOVERY_VERIFIED",
        ok: true,
        consecutiveRecoverySuccesses: nextSuccesses
      })
    };
    return { state: nextState, readyForFailback: true, recovered: true };
  }

  const changed = cur.status !== FAILOVER_STATES.RECOVERING;
  const nextState = {
    ...cur,
    status: FAILOVER_STATES.RECOVERING,
    readyForFailback: false,
    consecutiveRecoverySuccesses: nextSuccesses,
    lastTransitionAt: changed ? ts : cur.lastTransitionAt,
    history: changed
      ? appendFailoverHistory(cur.history, {
          at: ts,
          from: cur.status,
          to: FAILOVER_STATES.RECOVERING,
          reason: reason || "RECOVERY_PROBE_OK",
          ok: true,
          consecutiveRecoverySuccesses: nextSuccesses
        })
      : cur.history
  };
  return { state: nextState, readyForFailback: false, recovered: false };
}

export function recordHealthyChecksum(state, { checksum, now = Date.now() } = {}) {
  const cur = createFailoverStateMachineState(state);
  const cleanChecksum = checksum ? String(checksum).trim() : "";
  if (!cleanChecksum || cur.status !== FAILOVER_STATES.HEALTHY) {
    return cur;
  }
  const ts = toPositiveMs(now) || Date.now();
  return {
    ...cur,
    lastKnownGoodChecksum: cleanChecksum,
    lastKnownGoodAt: ts
  };
}

/**
 * Tổng hợp báo cáo số liệu vận hành theo tiêu chí Task P1.1 & P1.2.
 */
export function buildEngineTelemetryReport(input = {}) {
  const mode = String(input.mode || "local");
  const activeEngine = String(input.engine || mode || "local");
  const stats = input.stats || {};
  const presenceStats = input.presenceStats || {};
  const standbyState = input.standbyState || {};
  const failoverState = input.failoverState || {};
  const failoverMachine = createFailoverStateMachineState(failoverState);
  const failoverHistory = Array.isArray(input.failoverHistory)
    ? input.failoverHistory
    : failoverMachine.history;
  const generatedAt = Number(input.now) || Date.now();
  const performance = summarizePerformanceMetrics(stats, {
    now: generatedAt,
    localOfflineQueue: input.localOfflineQueue
  });

  const rtdbEvents = Math.max(0, Number(stats.rtdbEvents) || 0);
  const rtdbWrites = Math.max(0, Number(stats.rtdbWrites) || 0);
  const rtdbRestHits = Math.max(0, Number(stats.rtdbRestHits) || 0);
  const rtdbBytesRead = Math.max(0, Number(stats.rtdbBytesRead) || 0);
  const rtdbBytesWritten = Math.max(0, Number(stats.rtdbBytesWritten) || 0);
  const rtdbTotalBytes = rtdbBytesRead + rtdbBytesWritten;

  const pbHits = Math.max(0, Number(stats.pbHits) || 0);
  const pbWrites = Math.max(0, Number(stats.pbWrites) || 0);
  const pbSseEvents = Math.max(0, Number(stats.pbSseEvents) || 0);
  const pbBytesRead = Math.max(0, Number(stats.pbBytesRead) || 0);
  const pbBytesWritten = Math.max(0, Number(stats.pbBytesWritten) || 0);
  const pbTotalBytes = pbBytesRead + pbBytesWritten;

  const edgeHits = Math.max(0, Number(stats.edgeHits) || 0);
  const edgeCacheHits = Math.max(0, Number(stats.edgeCacheHits) || 0);
  const edgeCacheMisses = Math.max(0, Number(stats.edgeCacheMisses) || 0);
  const edgeObservedTotal = edgeCacheHits + edgeCacheMisses;
  const hitRatePct =
    edgeObservedTotal > 0 ? Math.round((edgeCacheHits / edgeObservedTotal) * 1000) / 10 : null;

  const currentTotal = Math.max(0, Number(presenceStats.total) || 0);
  const peakTotal = Math.max(currentTotal, Number(presenceStats.peakTotal) || 0);
  const peakCaddie = Math.max(Number(presenceStats.caddie) || 0, Number(presenceStats.peakCaddie) || 0);
  const peakAdmin = Math.max(Number(presenceStats.admin) || 0, Number(presenceStats.peakAdmin) || 0);
  const hasWsMetrics = typeof presenceStats.wsTotal === "number";
  const currentWsTotal = hasWsMetrics ? Math.max(0, Number(presenceStats.wsTotal) || 0) : currentTotal;
  const restCaddie = Math.max(0, Number(presenceStats.restCaddie) || 0);
  const sseClients = Math.max(0, Number(presenceStats.sseClients) || 0);
  const peakWsTotal = hasWsMetrics
    ? Math.max(currentWsTotal, Number(presenceStats.peakWsTotal) || 0)
    : peakTotal;
  const peakWsAt = hasWsMetrics ? Number(presenceStats.peakWsAt) || 0 : Number(presenceStats.peakAt) || 0;

  const standbyConfigured = Boolean(
    mode === "firebase" &&
      (activeEngine === "pocketbase" ? input.rtdbConfigured !== false : input.pocketbaseConfigured !== false)
  );
  const targetStandbyEngine = activeEngine === "rtdb" ? "pocketbase" : "rtdb";
  const readinessStatus = !standbyConfigured
    ? "STANDBY_UNAVAILABLE"
    : standbyState.inSync && Number(standbyState.scoreLag || 0) === 0
      ? "READY_INSTANT"
      : "SYNC_RECOMMENDED";

  const digest = computeTournamentParityDigest(input.currentData || null);

  return {
    generatedAt,
    slug: String(input.slug || ""),
    mode,
    activeEngine,
    primaryRole: ENGINE_ROLES.PRIMARY,
    standbyRole: ENGINE_ROLES.STANDBY,
    storageLayout: String(input.storageLayout || ""),
    pbTransportMode: String(input.pbTransportMode || ""),
    rtdbTransportMode: String(input.rtdbTransportMode || ""),
    connections: {
      supported: presenceStats.supported !== false,
      currentTotal,
      currentCaddie: Math.max(0, Number(presenceStats.caddie) || 0),
      currentAdmin: Math.max(0, Number(presenceStats.admin) || 0),
      currentWsTotal,
      restCaddie,
      sseClients,
      peakTotal,
      peakCaddie,
      peakAdmin,
      peakWsTotal,
      peakWsAt,
      peakAt: Number(presenceStats.peakAt) || 0,
      sparkLimit: SPARK_FREE_LIMITS.rtdbMaxConnections,
      peakUtilizationPct: Math.min(
        100,
        Math.round((peakWsTotal / SPARK_FREE_LIMITS.rtdbMaxConnections) * 1000) / 10
      )
    },
    pocketbaseUsage: {
      pbHits,
      pbWrites,
      pbSseEvents,
      pbBytesRead,
      pbBytesWritten,
      pbTotalBytes,
      sseClients,
      formattedRead: formatBytesVN(pbBytesRead),
      formattedWritten: formatBytesVN(pbBytesWritten),
      formattedTotal: formatBytesVN(pbTotalBytes)
    },
    rtdbBandwidth: {
      rtdbEvents,
      rtdbWrites,
      rtdbRestHits,
      rtdbBytesRead,
      rtdbBytesWritten,
      rtdbTotalBytes,
      formattedRead: formatBytesVN(rtdbBytesRead),
      formattedWritten: formatBytesVN(rtdbBytesWritten),
      formattedTotal: formatBytesVN(rtdbTotalBytes),
      avgBytesPerEvent: rtdbEvents > 0 ? Math.round(rtdbBytesRead / rtdbEvents) : 0,
      monthlyLimitPct:
        Math.round((rtdbTotalBytes / SPARK_FREE_LIMITS.rtdbMonthlyBandwidthBytes) * 100000) / 1000
    },
    edgeCache: {
      edgeHits,
      edgeCacheHits,
      edgeCacheMisses,
      edgeHitCount: performance.edgeHitCount,
      edgeMissCount: performance.edgeMissCount,
      edgeBypassCount: performance.edgeBypassCount,
      edgeFallbackCount: Math.max(0, Number(stats.edgeFallbackCount) || 0),
      hitRatePct,
      lastEdgeSourceEngine: String(stats.lastEdgeSourceEngine || ""),
      edgeApiSupported: input.edgeApiSupported ?? null
    },
    performance,
    standby: {
      targetEngine: String(standbyState.targetEngine || targetStandbyEngine),
      configured: standbyConfigured,
      readinessStatus,
      lastSyncedAt: Number(standbyState.lastSyncedAt) || 0,
      lastParityCheckAt: Number(standbyState.lastParityCheckAt) || 0,
      verified: Boolean(standbyState.verified),
      inSync: Boolean(standbyState.inSync),
      sourceChecksum: String(standbyState.sourceChecksum || digest.checksum),
      targetChecksum: String(standbyState.targetChecksum || ""),
      scoreLag: Number(standbyState.scoreLag) || 0,
      error: String(standbyState.error || "")
    },
    failover: {
      status: failoverMachine.status,
      active: Boolean(failoverState.active),
      attempted: Boolean(failoverState.attempted),
      fromEngine: String(failoverState.fromEngine || ""),
      toEngine: String(failoverState.toEngine || ""),
      reason: String(failoverState.reason || ""),
      error: String(failoverState.error || ""),
      at: Number(failoverState.at) || 0,
      consecutiveFailures: failoverMachine.consecutiveFailures,
      consecutiveRecoverySuccesses: failoverMachine.consecutiveRecoverySuccesses,
      lastTransitionAt: failoverMachine.lastTransitionAt,
      cooldownUntil: failoverMachine.cooldownUntil,
      lastKnownGoodChecksum: failoverMachine.lastKnownGoodChecksum,
      lastKnownGoodAt: failoverMachine.lastKnownGoodAt,
      history: failoverHistory.slice(0, 10)
    },
    lastSwitchRecord: input.lastSwitchRecord ? { ...input.lastSwitchRecord } : null,
    tournamentDigest: digest,
    mirrorMatrix: ENGINE_MIRROR_MATRIX
  };
}
