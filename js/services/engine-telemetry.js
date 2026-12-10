/**
 * Bộ đo lường, đối chiếu toàn vẹn dữ liệu & báo cáo vận hành hai engine RTDB (chính) / Firestore (dự phòng).
 * Module thuần túy không phụ thuộc DOM hay Firebase SDK để dùng chung cho runtime & unit test (Task P1.1).
 */

import { isStrokePlayFormat } from "../engines/stroke-play-engine.js";

export const ENGINE_ROLES = Object.freeze({
  PRIMARY: "rtdb",
  STANDBY: "firestore"
});

export const SPARK_FREE_LIMITS = Object.freeze({
  rtdbMaxConnections: 100,
  rtdbMonthlyBandwidthBytes: 10 * 1024 * 1024 * 1024,
  firestoreDailyReads: 50000,
  firestoreDailyWrites: 20000
});

export const ENGINE_MIRROR_MATRIX = Object.freeze([
  Object.freeze({
    domain: "tournament_public",
    label: "Điểm số & Cấu hình giải",
    primaryEngine: "rtdb",
    standbyEngine: "firestore",
    syncPolicy: "realtime_plus_standby",
    note: "Ghi chính lên RTDB; đồng bộ toàn giải & chuyển đổi nóng sang Firestore qua Sharded v2."
  }),
  Object.freeze({
    domain: "pin_vault_and_claims",
    label: "Kho mã PIN & Claims bảo mật",
    primaryEngine: "firestore",
    standbyEngine: "rtdb",
    syncPolicy: "dual_sync_strict",
    note: "PIN hash luôn đồng bộ sang cả hai DB để Caddie/Admin đổi engine tức thì không cần cấp lại PIN."
  }),
  Object.freeze({
    domain: "audit_logs",
    label: "Nhật ký thay đổi điểm (Audit Log)",
    primaryEngine: "rtdb",
    standbyEngine: "firestore",
    syncPolicy: "dual_append_only",
    note: "Ghi append-only song song với cùng eventId vào RTDB audit_logs & Firestore subcollection audit_logs."
  }),
  Object.freeze({
    domain: "server_backups",
    label: "Bản sao lưu Server (Backup)",
    primaryEngine: "rtdb",
    standbyEngine: "firestore",
    syncPolicy: "dual_with_fallback_read",
    note: "Lưu trên engine đang chạy (tự mirror khi chạy Firestore) và đọc fallback từ engine còn lại."
  }),
  Object.freeze({
    domain: "portal_index",
    label: "Danh mục giải Portal công khai",
    primaryEngine: "rtdb",
    standbyEngine: "firestore",
    syncPolicy: "dual_write_rtdb_edge_first",
    note: "Edge Worker ưu tiên đọc RTDB REST (0 Firestore reads), fallback Firestore khi chưa có."
  }),
  Object.freeze({
    domain: "rtdb_control_and_presence",
    label: "Kênh Control & Presence kết nối",
    primaryEngine: "rtdb",
    standbyEngine: "none",
    syncPolicy: "rtdb_only",
    note: "Chỉ Admin giữ WebSocket RTDB (1–5 máy); Khán giả & Caddie dùng HTTP REST (0 kết nối đồng thời)."
  })
]);

const textEncoder = typeof TextEncoder !== "undefined" ? new TextEncoder() : null;

/**
 * Ước lượng kích thước JSON theo byte UTF-8 để đo băng thông đọc/ghi RTDB & Firestore.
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
  { sourceEngine = "rtdb", targetEngine = "firestore" } = {}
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

/**
 * Tổng hợp báo cáo số liệu vận hành theo tiêu chí Task P1.1.
 */
export function buildEngineTelemetryReport(input = {}) {
  const mode = String(input.mode || "local");
  const activeEngine = String(input.engine || mode || "local");
  const stats = input.stats || {};
  const presenceStats = input.presenceStats || {};
  const standbyState = input.standbyState || {};
  const failoverState = input.failoverState || {};
  const failoverHistory = Array.isArray(input.failoverHistory) ? input.failoverHistory : [];

  const rtdbEvents = Math.max(0, Number(stats.rtdbEvents) || 0);
  const rtdbWrites = Math.max(0, Number(stats.rtdbWrites) || 0);
  const rtdbRestHits = Math.max(0, Number(stats.rtdbRestHits) || 0);
  const rtdbBytesRead = Math.max(0, Number(stats.rtdbBytesRead) || 0);
  const rtdbBytesWritten = Math.max(0, Number(stats.rtdbBytesWritten) || 0);
  const rtdbTotalBytes = rtdbBytesRead + rtdbBytesWritten;

  const firestoreReads = Math.max(0, Number(stats.firestoreReads) || 0);
  const firestoreWrites = Math.max(0, Number(stats.firestoreWrites) || 0);
  const firestoreBytesRead = Math.max(0, Number(stats.firestoreBytesRead) || 0);
  const firestoreBytesWritten = Math.max(0, Number(stats.firestoreBytesWritten) || 0);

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
  const peakWsTotal = hasWsMetrics
    ? Math.max(currentWsTotal, Number(presenceStats.peakWsTotal) || 0)
    : peakTotal;
  const peakWsAt = hasWsMetrics ? Number(presenceStats.peakWsAt) || 0 : Number(presenceStats.peakAt) || 0;

  const standbyConfigured = Boolean(
    mode === "firebase" &&
      (activeEngine === "rtdb" ? input.firestoreConfigured !== false : input.rtdbConfigured !== false)
  );
  const targetStandbyEngine = activeEngine === "firestore" ? "rtdb" : "firestore";
  const readinessStatus = !standbyConfigured
    ? "STANDBY_UNAVAILABLE"
    : standbyState.inSync && Number(standbyState.scoreLag || 0) === 0
      ? "READY_INSTANT"
      : "SYNC_RECOMMENDED";

  const digest = computeTournamentParityDigest(input.currentData || null);

  return {
    generatedAt: Number(input.now) || Date.now(),
    slug: String(input.slug || ""),
    mode,
    activeEngine,
    primaryRole: ENGINE_ROLES.PRIMARY,
    standbyRole: ENGINE_ROLES.STANDBY,
    storageLayout: String(input.storageLayout || ""),
    rtdbTransportMode: String(input.rtdbTransportMode || ""),
    firestoreSyncMode: String(input.firestoreSyncMode || "eco"),
    connections: {
      supported: presenceStats.supported !== false,
      currentTotal,
      currentCaddie: Math.max(0, Number(presenceStats.caddie) || 0),
      currentAdmin: Math.max(0, Number(presenceStats.admin) || 0),
      currentWsTotal,
      restCaddie,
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
    firestoreUsage: {
      firestoreReads,
      firestoreWrites,
      firestoreBytesRead,
      firestoreBytesWritten,
      formattedRead: formatBytesVN(firestoreBytesRead),
      formattedWritten: formatBytesVN(firestoreBytesWritten),
      readQuotaPct:
        Math.round((firestoreReads / SPARK_FREE_LIMITS.firestoreDailyReads) * 1000) / 10,
      writeQuotaPct:
        Math.round((firestoreWrites / SPARK_FREE_LIMITS.firestoreDailyWrites) * 1000) / 10
    },
    edgeCache: {
      edgeHits,
      edgeCacheHits,
      edgeCacheMisses,
      edgeFallbackCount: Math.max(0, Number(stats.edgeFallbackCount) || 0),
      hitRatePct,
      lastEdgeSourceEngine: String(stats.lastEdgeSourceEngine || ""),
      edgeApiSupported: input.edgeApiSupported ?? null
    },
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
      active: Boolean(failoverState.active),
      attempted: Boolean(failoverState.attempted),
      fromEngine: String(failoverState.fromEngine || ""),
      toEngine: String(failoverState.toEngine || ""),
      reason: String(failoverState.reason || ""),
      error: String(failoverState.error || ""),
      at: Number(failoverState.at) || 0,
      history: failoverHistory.slice(0, 10)
    },
    lastSwitchRecord: input.lastSwitchRecord ? { ...input.lastSwitchRecord } : null,
    tournamentDigest: digest,
    mirrorMatrix: ENGINE_MIRROR_MATRIX
  };
}
