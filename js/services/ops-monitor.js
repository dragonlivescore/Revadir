/**
 * Bộ tổng hợp trạng thái vận hành giải đấu (pure functions, không phụ thuộc DOM).
 * Phục vụ Dashboard giám sát vận hành BTC (Task P0.1).
 */

import {
  MatchPlayEngine,
  resolveAutoLockDelayMs
} from "../engines/match-play-engine.js";
import {
  StrokePlayEngine,
  isStrokePlayFormat
} from "../engines/stroke-play-engine.js";
import {
  FAILOVER_STATES,
  createFailoverStateMachineState,
  summarizePerformanceMetrics
} from "./engine-telemetry.js";

export const UNKNOWN_LABEL = "Chưa xác định";
export const STALE_HEARTBEAT_MS = 90 * 1000;

function toPositiveMs(val) {
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function formatRelativeAgeVN(ts, now = Date.now()) {
  const ms = toPositiveMs(ts);
  if (!ms) return UNKNOWN_LABEL;
  const refNow = toPositiveMs(now) || Date.now();
  const diffSec = Math.max(0, Math.round((refNow - ms) / 1000));
  if (diffSec < 10) return "Vừa xong";
  if (diffSec < 60) return `${diffSec} giây trước`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} phút trước`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} giờ trước`;
  const diffDay = Math.floor(diffHour / 24);
  return `${diffDay} ngày trước`;
}

function resolveEngineLabel(engine, mode) {
  if (engine === "pocketbase") return "PocketBase (VPS)";
  if (engine === "rtdb") return "Firebase RTDB";
  if (engine === "local" || mode === "local") return "Local Mode";
  return UNKNOWN_LABEL;
}

function resolveTransportLabel(engine, mode, rtdbTransportMode, pbTransportMode) {
  if (engine === "local" || mode === "local") return "Lưu cục bộ trên trình duyệt";
  if (engine === "pocketbase") {
    if (pbTransportMode === "admin_sse") return "Admin SSE Realtime";
    if (pbTransportMode === "tv_sse") return "TV Mode SSE Realtime";
    if (pbTransportMode === "caddie_sse") return "Caddie SSE nhánh hẹp";
    if (pbTransportMode === "edge_rest") return "Edge/REST (0 SSE)";
    return "PocketBase HTTP/SSE";
  }
  if (engine === "rtdb") {
    if (rtdbTransportMode === "full_realtime") return "Admin Realtime";
    if (rtdbTransportMode === "caddie_rest") return "Caddie HTTP REST (0 WebSocket)";
    if (rtdbTransportMode === "caddie_narrow") return "Caddie nhánh hẹp";
    if (rtdbTransportMode === "edge_rest") return "Edge/REST (0 WebSocket)";
    return UNKNOWN_LABEL;
  }
  return UNKNOWN_LABEL;
}

function resolveStorageLayoutLabel(storageLayout) {
  if (storageLayout === "sharded_v2") return "Sharded v2";
  if (storageLayout === "legacy_v1") return "Legacy v1";
  return UNKNOWN_LABEL;
}

function resolveConnectedLabel(mode, connected) {
  if (mode === "local") return "Local Mode";
  if (connected === true) return "Trực tuyến";
  if (connected === false) return "Mất kết nối";
  return UNKNOWN_LABEL;
}

function computeLastDataUpdatedAt(tournament) {
  if (!tournament || typeof tournament !== "object") return null;
  let maxTs = toPositiveMs(tournament.updatedAt) || 0;
  if (Array.isArray(tournament.flights)) {
    for (const fl of tournament.flights) {
      const ts = toPositiveMs(fl?.updatedAt);
      if (ts && ts > maxTs) maxTs = ts;
    }
  }
  if (Array.isArray(tournament.matches)) {
    for (const m of tournament.matches) {
      const ts = toPositiveMs(m?.updatedAt);
      if (ts && ts > maxTs) maxTs = ts;
    }
  }
  return maxTs > 0 ? maxTs : null;
}

function safeEvaluateTournament(tournament, evaluation) {
  if (evaluation && typeof evaluation === "object") return evaluation;
  if (!tournament || typeof tournament !== "object") return null;
  try {
    const isStroke = isStrokePlayFormat(tournament.settings?.formatType);
    return isStroke
      ? StrokePlayEngine.evaluateTournament(tournament)
      : MatchPlayEngine.evaluateTournament(tournament);
  } catch (e) {
    return null;
  }
}

function normalizeSessions(rawSessions) {
  if (!Array.isArray(rawSessions)) return [];
  return rawSessions
    .filter((s) => s && typeof s === "object")
    .map((s) => ({
      sessionId: String(s.sessionId || ""),
      uid: String(s.uid || ""),
      role: s.role === "admin" ? "admin" : "caddie",
      view: String(s.view || ""),
      transport: String(s.transport || "ws"),
      entityType: String(s.entityType || ""),
      entityId: String(s.entityId || ""),
      engine: String(s.engine || ""),
      pendingQueueCount: Math.max(0, Number(s.pendingQueueCount) || 0),
      pendingByEntity: s.pendingByEntity && typeof s.pendingByEntity === "object" ? s.pendingByEntity : {},
      rejectedCount: Math.max(0, Number(s.rejectedCount) || 0),
      lastSyncAt: toPositiveMs(s.lastSyncAt),
      ts: toPositiveMs(s.ts)
    }));
}

function groupOpsByEntity(ops) {
  const map = new Map();
  if (!Array.isArray(ops)) return map;
  for (const op of ops) {
    if (!op || typeof op !== "object") continue;
    const entityId = String(op.flightId || op.matchId || "").trim();
    if (!entityId) continue;
    if (!map.has(entityId)) {
      map.set(entityId, { count: 0, holes: new Set(), items: [] });
    }
    const bucket = map.get(entityId);
    bucket.count++;
    bucket.items.push(op);
    if (op.holeNumber !== undefined && op.holeNumber !== null && op.holeNumber !== "") {
      const h = Number(op.holeNumber);
      if (Number.isFinite(h)) bucket.holes.add(h);
    }
  }
  return map;
}

function resolveFailoverSummary(failoverState) {
  const machine = createFailoverStateMachineState(failoverState || {});
  const active = Boolean(failoverState?.active);
  const attempted = Boolean(failoverState?.attempted);
  const fromEngine = String(failoverState?.fromEngine || "");
  const toEngine = String(failoverState?.toEngine || "");
  const reason = String(failoverState?.reason || "");
  const error = String(failoverState?.error || "");
  const at = toPositiveMs(failoverState?.at);
  const status = machine.status;

  let severity = "none";
  let statusLabel = "Bình thường (Không có failover)";
  if (attempted && !active && error) {
    severity = "critical";
    statusLabel = "Failover thất bại (cần kiểm tra ngay)";
  } else if (status === FAILOVER_STATES.RECOVERING) {
    severity = "warning";
    statusLabel = `Đang kiểm tra hồi phục: ${(fromEngine || "POCKETBASE").toUpperCase()} (${machine.consecutiveRecoverySuccesses} lần đạt)`;
  } else if (active || status === FAILOVER_STATES.FAILED_OVER) {
    severity = "warning";
    statusLabel = `Đã tự động failover: ${(fromEngine || "POCKETBASE").toUpperCase()} → ${(toEngine || "RTDB").toUpperCase()}`;
  } else if (status === FAILOVER_STATES.DEGRADED || status === FAILOVER_STATES.FAILOVER_PENDING) {
    severity = "warning";
    statusLabel = `Engine chính đang suy giảm (${machine.consecutiveFailures} lỗi liên tiếp)`;
  }

  return {
    status,
    active,
    attempted,
    fromEngine,
    toEngine,
    reason,
    error,
    at,
    severity,
    statusLabel
  };
}

export function buildOpsMonitorSnapshot(input = {}) {
  const {
    tournament = null,
    evaluation: rawEvaluation = null,
    mode = "",
    engine = "",
    globalEngine = "",
    deviceOverrideEngine = "",
    urlOverrideEngine = "",
    pbTransportMode = "",
    rtdbTransportMode = "",
    storageLayout = "",
    connected = null,
    isPocketBaseConfigured = false,
    isRtdbConfigured = false,
    lastPocketBaseError = "",
    lastRtdbError = "",
    stats = null,
    presenceStats = null,
    lastSeenByEntity = null,
    currentSessionId = "",
    localOfflineQueue = [],
    localRejectedMutations = [],
    failoverState = null,
    failoverHistory = null,
    scheduler = null,
    now: rawNow = Date.now()
  } = input || {};

  const now = toPositiveMs(rawNow) || Date.now();
  const evaluation = safeEvaluateTournament(tournament, rawEvaluation);
  const hasSettings = Boolean(tournament && tournament.settings);
  const isStroke = hasSettings
    ? isStrokePlayFormat(tournament.settings.formatType)
    : evaluation?.mode === "stroke";
  const unitLabel = isStroke ? "Flight" : "trận";

  const presenceSupported = Boolean(
    mode === "firebase" &&
      (isRtdbConfigured || isPocketBaseConfigured) &&
      presenceStats &&
      presenceStats.supported === true
  );

  // 1. Connection & Engine
  const effectiveStorageLayout = storageLayout || tournament?.storageLayout || "";
  const connBool = typeof connected === "boolean" ? connected : null;
  const lastError =
    engine === "pocketbase"
      ? String(lastPocketBaseError || lastRtdbError || "")
      : String(lastRtdbError || lastPocketBaseError || "");

  const connection = {
    mode: mode || "",
    engine: engine || "",
    engineLabel: resolveEngineLabel(engine, mode),
    globalEngine: globalEngine || "",
    deviceOverrideEngine: deviceOverrideEngine || "",
    urlOverrideEngine: urlOverrideEngine || "",
    pbTransportMode: pbTransportMode || "",
    rtdbTransportMode: rtdbTransportMode || "",
    transportLabel: resolveTransportLabel(engine, mode, rtdbTransportMode, pbTransportMode),
    storageLayout: effectiveStorageLayout,
    storageLayoutLabel: resolveStorageLayoutLabel(effectiveStorageLayout),
    connected: connBool,
    connectedLabel: resolveConnectedLabel(mode, connBool),
    lastDataUpdatedAt: computeLastDataUpdatedAt(tournament),
    lastSyncAt: toPositiveMs(stats?.lastSyncAt),
    lastPresenceAt: presenceSupported ? toPositiveMs(presenceStats?.updatedAt) : null,
    lastError
  };

  // 2. Failover & Performance Telemetry (P1.2 + P1.11)
  const failover = resolveFailoverSummary(failoverState);
  const failoverMachineRaw = createFailoverStateMachineState(failoverState || {});
  const failoverMachine = {
    status: failoverMachineRaw.status,
    consecutiveFailures: failoverMachineRaw.consecutiveFailures,
    consecutiveRecoverySuccesses: failoverMachineRaw.consecutiveRecoverySuccesses,
    lastTransitionAt: failoverMachineRaw.lastTransitionAt,
    cooldownUntil: failoverMachineRaw.cooldownUntil,
    inCooldown: Boolean(failoverMachineRaw.cooldownUntil > 0 && now < failoverMachineRaw.cooldownUntil),
    lastKnownGoodChecksum: failoverMachineRaw.lastKnownGoodChecksum,
    lastKnownGoodAt: failoverMachineRaw.lastKnownGoodAt,
    history:
      Array.isArray(failoverHistory) && failoverHistory.length > 0
        ? failoverHistory.slice(0, 10)
        : failoverMachineRaw.history.slice(0, 10)
  };
  const performance = summarizePerformanceMetrics(stats || {}, {
    now,
    localOfflineQueue
  });

  // 3. Presence sessions & counts
  const sessions = normalizeSessions(presenceStats?.sessions);
  const onlineCaddieSessions = sessions.filter((s) => s.role !== "admin");
  const onlineAdminSessions = sessions.filter((s) => s.role === "admin");

  const onlineCaddieCount = presenceSupported
    ? onlineCaddieSessions.length > 0
      ? onlineCaddieSessions.length
      : Number(presenceStats?.caddie) || 0
    : null;
  const onlineAdminCount = presenceSupported
    ? onlineAdminSessions.length > 0
      ? onlineAdminSessions.length
      : Number(presenceStats?.admin) || 0
    : null;
  const totalRtdbConnections = presenceSupported
    ? Number(presenceStats?.total) || sessions.length
    : null;
  const hasExplicitWsStats = Boolean(
    presenceSupported && typeof presenceStats?.wsTotal === "number"
  );
  const restCaddieCount = presenceSupported
    ? typeof presenceStats?.restCaddie === "number"
      ? presenceStats.restCaddie
      : onlineCaddieSessions.filter((s) => s.transport === "caddie_rest" || s.transport === "rest").length
    : null;
  const wsConnections = presenceSupported
    ? hasExplicitWsStats
      ? Number(presenceStats.wsTotal) || 0
      : Math.max(0, (totalRtdbConnections || 0) - (restCaddieCount || 0))
    : null;
  const peakTotal = presenceSupported
    ? Math.max(totalRtdbConnections || 0, Number(presenceStats?.peakTotal) || 0)
    : null;
  const peakWsConnections = presenceSupported
    ? Math.max(
        wsConnections || 0,
        Number(hasExplicitWsStats ? presenceStats?.peakWsTotal : presenceStats?.peakTotal) || 0
      )
    : null;

  // Group online caddie sessions and local queues/rejects by entityId
  const sessionsByEntity = new Map();
  const unassignedSessions = [];
  const entityList = isStroke
    ? evaluation?.evaluatedFlights || []
    : evaluation?.evaluatedMatches || [];
  const knownEntityIds = new Set(entityList.map((e) => e?.id).filter(Boolean));

  for (const s of onlineCaddieSessions) {
    if (s.entityId && knownEntityIds.has(s.entityId)) {
      if (!sessionsByEntity.has(s.entityId)) sessionsByEntity.set(s.entityId, []);
      sessionsByEntity.get(s.entityId).push(s);
    } else {
      unassignedSessions.push(s);
    }
  }

  const localQueueByEntity = groupOpsByEntity(localOfflineQueue);
  const localRejectByEntity = groupOpsByEntity(localRejectedMutations);
  const remoteUnknown = Boolean(mode === "firebase" && !presenceSupported);

  let finishedCount = 0;
  let inProgressCount = 0;
  let notStartedCount = 0;
  let partialHoleGapCount = 0;
  const incompleteEntities = [];

  let lockedCount = 0;
  let gracePeriodCount = 0;
  let adminOverrideCount = 0;
  let openCount = 0;
  const gracePeriodItems = [];
  const adminOverrideItems = [];

  let offlineCaddieCount = presenceSupported ? 0 : null;
  let staleCaddieCount = presenceSupported ? 0 : null;
  let onlineAssignedEntitiesCount = presenceSupported ? 0 : null;

  const caddieRows = entityList.map((item) => {
    const entityId = String(item.id || "");
    const label = isStroke
      ? item.flightName || `Flight ${item.flightNumber || ""}`.trim()
      : `Trận ${item.matchCode || `#${item.matchNumber || ""}`}`;
    const subLabel = isStroke
      ? `Sân ${item.courseCombo || "?"} • ${(item.players || []).length} Golfer`
      : `${item.format || "SM"} • N${item.day || 1} • Sân ${item.courseCombo || "?"}`;

    const onlineSessions = sessionsByEntity.get(entityId) || [];
    const lastSeen =
      lastSeenByEntity && typeof lastSeenByEntity === "object"
        ? lastSeenByEntity[entityId] || null
        : null;

    let onlineStatus = "unknown";
    let onlineLabel = UNKNOWN_LABEL;
    let lastHeartbeatAt = null;

    if (!presenceSupported) {
      onlineStatus = "unknown";
      onlineLabel = UNKNOWN_LABEL;
    } else if (onlineSessions.length > 0) {
      onlineAssignedEntitiesCount++;
      const latestHb = onlineSessions.reduce((acc, s) => (s.ts && s.ts > acc ? s.ts : acc), 0);
      lastHeartbeatAt = latestHb > 0 ? latestHb : null;
      if (lastHeartbeatAt && now - lastHeartbeatAt > STALE_HEARTBEAT_MS) {
        onlineStatus = "stale";
        onlineLabel = "Chậm nhịp";
        staleCaddieCount++;
      } else {
        onlineStatus = "online";
        onlineLabel = "Online";
      }
    } else if (lastSeen) {
      onlineStatus = "offline";
      onlineLabel = "Offline (Mất kết nối)";
      lastHeartbeatAt = toPositiveMs(lastSeen.lastSeenAt);
      offlineCaddieCount++;
    } else {
      onlineStatus = "offline";
      onlineLabel = "Offline";
      offlineCaddieCount++;
    }

    const activeView = onlineSessions.length > 0 ? onlineSessions[0].view || "" : lastSeen?.view || "";
    const maxSessionSyncAt = onlineSessions.reduce(
      (acc, s) => (s.lastSyncAt && s.lastSyncAt > acc ? s.lastSyncAt : acc),
      0
    );
    const lastSeenSyncAt = toPositiveMs(lastSeen?.lastSyncAt) || 0;
    const entityUpdatedAt = toPositiveMs(item.updatedAt) || 0;
    const maxSync = Math.max(maxSessionSyncAt, lastSeenSyncAt, entityUpdatedAt);
    const lastSyncAt = maxSync > 0 ? maxSync : null;

    const holesPlayed = Number.isFinite(item.stats?.played) ? item.stats.played : null;
    const anyPlayedCount = isStroke
      ? Number.isFinite(item.stats?.anyPlayedCount)
        ? item.stats.anyPlayedCount
        : holesPlayed
      : holesPlayed;
    const isFinished = Boolean(item.stats?.isFinished);
    const isIncomplete = !isFinished;
    const hasPartialHoleGap = Boolean(
      isStroke && anyPlayedCount !== null && holesPlayed !== null && anyPlayedCount > holesPlayed
    );
    const progressLabel = item.stats?.thruLabel || UNKNOWN_LABEL;

    if (isFinished) {
      finishedCount++;
    } else {
      incompleteEntities.push({
        entityId,
        label,
        subLabel,
        progressLabel,
        holesPlayed,
        hasPartialHoleGap
      });
      if ((anyPlayedCount || 0) > 0) inProgressCount++;
      else notStartedCount++;
    }
    if (hasPartialHoleGap) {
      partialHoleGapCount++;
    }

    // Queue pending
    const localQueueBucket = localQueueByEntity.get(entityId);
    const localPendingCount = localQueueBucket ? localQueueBucket.count : 0;
    const localPendingHoles = localQueueBucket
      ? Array.from(localQueueBucket.holes).sort((a, b) => a - b)
      : [];

    let remotePendingCount = null;
    if (presenceSupported) {
      let sum = 0;
      if (onlineSessions.length > 0) {
        for (const s of onlineSessions) {
          if (currentSessionId && s.sessionId === currentSessionId) continue;
          const byEnt =
            s.pendingByEntity && Object.prototype.hasOwnProperty.call(s.pendingByEntity, entityId)
              ? Number(s.pendingByEntity[entityId]) || 0
              : null;
          sum += byEnt !== null ? byEnt : s.pendingQueueCount || 0;
        }
      } else if (lastSeen && (!currentSessionId || lastSeen.sessionId !== currentSessionId)) {
        sum = Math.max(0, Number(lastSeen.pendingQueueCount) || 0);
      }
      remotePendingCount = sum;
    }

    const pendingQueueCount =
      remotePendingCount === null
        ? mode === "local"
          ? localPendingCount
          : localPendingCount > 0
            ? localPendingCount
            : null
        : localPendingCount + remotePendingCount;

    // Rejected mutations
    const localRejectBucket = localRejectByEntity.get(entityId);
    const localRejectedCount = localRejectBucket ? localRejectBucket.count : 0;

    let remoteRejectedCount = null;
    if (presenceSupported) {
      let sum = 0;
      if (onlineSessions.length > 0) {
        for (const s of onlineSessions) {
          if (currentSessionId && s.sessionId === currentSessionId) continue;
          sum += s.rejectedCount || 0;
        }
      } else if (lastSeen && (!currentSessionId || lastSeen.sessionId !== currentSessionId)) {
        sum = Math.max(0, Number(lastSeen.rejectedCount) || 0);
      }
      remoteRejectedCount = sum;
    }

    const rejectedCount =
      remoteRejectedCount === null
        ? mode === "local"
          ? localRejectedCount
          : localRejectedCount > 0
            ? localRejectedCount
            : null
        : localRejectedCount + remoteRejectedCount;

    // Lock state
    const lockState = hasSettings
      ? isStroke
        ? StrokePlayEngine.getFlightLockState(item, item.stats, tournament.settings, now)
        : MatchPlayEngine.getMatchLockState(item, item.stats, tournament.settings, now)
      : { isLocked: false, reason: "unknown", remainingMs: 0, label: UNKNOWN_LABEL };

    if (lockState.isLocked) {
      lockedCount++;
    } else if (lockState.reason === "grace_period") {
      gracePeriodCount++;
      openCount++;
      gracePeriodItems.push({
        entityId,
        label,
        remainingSec: Math.ceil((Number(lockState.remainingMs) || 0) / 1000)
      });
    } else if (lockState.reason === "admin_unlocked") {
      adminOverrideCount++;
      openCount++;
      adminOverrideItems.push({ entityId, label });
    } else if (hasSettings) {
      openCount++;
    }

    return {
      entityType: isStroke ? "flight" : "match",
      entityId,
      label,
      subLabel,
      unassigned: false,
      onlineStatus,
      onlineLabel,
      activeView,
      deviceCount: onlineSessions.length,
      lastHeartbeatAt,
      lastSyncAt,
      holesPlayed,
      anyPlayedCount,
      isFinished,
      isIncomplete,
      hasPartialHoleGap,
      progressLabel,
      localPendingCount,
      localPendingHoles,
      remotePendingCount,
      pendingQueueCount,
      localRejectedCount,
      remoteRejectedCount,
      rejectedCount,
      lockState
    };
  });

  // Append unassigned or unknown-entity online Caddie sessions
  unassignedSessions.forEach((s, idx) => {
    const isStale = Boolean(s.ts && now - s.ts > STALE_HEARTBEAT_MS);
    if (presenceSupported && isStale) staleCaddieCount++;
    const label = s.entityId
      ? `${s.entityId} (Không có trong danh sách)`
      : `Caddie #${idx + 1} (Chưa gán ${unitLabel})`;
    const remotePending =
      currentSessionId && s.sessionId === currentSessionId ? 0 : s.pendingQueueCount || 0;
    const remoteRejected =
      currentSessionId && s.sessionId === currentSessionId ? 0 : s.rejectedCount || 0;

    caddieRows.push({
      entityType: s.entityType || (isStroke ? "flight" : "match"),
      entityId: s.entityId || s.sessionId || `unassigned_${idx}`,
      label,
      subLabel: s.view ? `Màn hình: ${s.view}` : UNKNOWN_LABEL,
      unassigned: true,
      onlineStatus: isStale ? "stale" : "online",
      onlineLabel: isStale ? "Chậm nhịp" : "Online",
      activeView: s.view || "",
      deviceCount: 1,
      lastHeartbeatAt: s.ts,
      lastSyncAt: s.lastSyncAt,
      holesPlayed: null,
      anyPlayedCount: null,
      isFinished: false,
      isIncomplete: false,
      hasPartialHoleGap: false,
      progressLabel: UNKNOWN_LABEL,
      localPendingCount: 0,
      localPendingHoles: [],
      remotePendingCount: remotePending,
      pendingQueueCount: remotePending,
      localRejectedCount: 0,
      remoteRejectedCount: remoteRejected,
      rejectedCount: remoteRejected,
      lockState: { isLocked: false, reason: "unknown", remainingMs: 0, label: UNKNOWN_LABEL }
    });
  });

  // Aggregate Queue Summary
  const localPendingCount = Array.isArray(localOfflineQueue) ? localOfflineQueue.length : 0;
  let remotePendingCount = null;
  if (presenceSupported) {
    let remoteSum = 0;
    for (const s of onlineCaddieSessions) {
      if (currentSessionId && s.sessionId === currentSessionId) continue;
      remoteSum += s.pendingQueueCount || 0;
    }
    // Include offline lastSeen pending counts if entity currently has no online sessions
    for (const row of caddieRows) {
      if (!row.unassigned && row.deviceCount === 0 && (row.remotePendingCount || 0) > 0) {
        remoteSum += row.remotePendingCount;
      }
    }
    remotePendingCount = remoteSum;
  }
  const totalPendingCount = remoteUnknown
    ? localPendingCount > 0
      ? localPendingCount
      : null
    : localPendingCount + (remotePendingCount || 0);

  const entitiesWithPending = caddieRows.filter((r) => (r.pendingQueueCount || 0) > 0);

  // Aggregate Rejected Summary
  const localRejectedList = Array.isArray(localRejectedMutations) ? localRejectedMutations : [];
  const localRejectedCount = localRejectedList.length;
  let remoteRejectedCount = null;
  if (presenceSupported) {
    let remoteSum = 0;
    for (const s of onlineCaddieSessions) {
      if (currentSessionId && s.sessionId === currentSessionId) continue;
      remoteSum += s.rejectedCount || 0;
    }
    for (const row of caddieRows) {
      if (!row.unassigned && row.deviceCount === 0 && (row.remoteRejectedCount || 0) > 0) {
        remoteSum += row.remoteRejectedCount;
      }
    }
    remoteRejectedCount = remoteSum;
  }
  const totalRejectedCount = remoteUnknown
    ? localRejectedCount > 0
      ? localRejectedCount
      : null
    : localRejectedCount + (remoteRejectedCount || 0);

  const entitiesWithRejected = caddieRows.filter((r) => (r.rejectedCount || 0) > 0);
  const recentLocalItems = localRejectedList.slice(0, 10).map((item) => ({
    entityId: String(item.flightId || item.matchId || ""),
    kind: String(item.kind || ""),
    holeNumber: item.holeNumber ?? null,
    errorCode: String(item.errorCode || "SERVER_REJECTED"),
    errorMessage: String(item.errorMessage || "Máy chủ từ chối thao tác lưu điểm."),
    rejectedAt: toPositiveMs(item.rejectedAt)
  }));

  // Lock warnings
  const globalScoringLocked = hasSettings ? Boolean(tournament.settings.scoringLocked) : null;
  const autoDelayMs = hasSettings ? resolveAutoLockDelayMs(tournament.settings) : undefined;
  const autoLockEnabled = autoDelayMs === undefined ? null : autoDelayMs !== null;
  const autoLockDelaySeconds =
    typeof autoDelayMs === "number" ? Math.round(autoDelayMs / 1000) : null;

  const lockWarnings = [];
  if (globalScoringLocked === true) {
    lockWarnings.push({
      level: "critical",
      code: "GLOBAL_SCORING_LOCKED",
      title: "Đang khóa sửa điểm toàn giải",
      detail: "Tất cả Caddie tạm thời không thể nhập hoặc sửa điểm cho tới khi BTC mở khóa."
    });
  }
  if (autoLockEnabled === false) {
    lockWarnings.push({
      level: "warning",
      code: "AUTO_LOCK_DISABLED",
      title: "Tự động khóa đang TẮT",
      detail: `${isStroke ? "Flight" : "Trận"} sau khi hoàn thành sẽ không tự động khóa. BTC cần khóa thủ công sau khi kiểm tra.`
    });
  }
  if (gracePeriodCount > 0) {
    lockWarnings.push({
      level: "warning",
      code: "AUTO_LOCK_GRACE_ACTIVE",
      title: `${gracePeriodCount} ${unitLabel} đang đếm ngược tự khóa`,
      detail: gracePeriodItems
        .slice(0, 5)
        .map((x) => `${x.label} (${x.remainingSec}s)`)
        .join(", ")
    });
  }
  if (adminOverrideCount > 0) {
    lockWarnings.push({
      level: "warning",
      code: "ADMIN_OVERRIDE_UNLOCKED",
      title: `${adminOverrideCount} ${unitLabel} đang mở khóa ngoại lệ`,
      detail: adminOverrideItems
        .slice(0, 5)
        .map((x) => x.label)
        .join(", ")
    });
  }

  const alertsCount =
    (failover.severity !== "none" ? 1 : 0) +
    lockWarnings.length +
    ((totalPendingCount || 0) > 0 ? 1 : 0) +
    ((totalRejectedCount || 0) > 0 ? 1 : 0) +
    ((staleCaddieCount || 0) > 0 ? 1 : 0);

  return {
    generatedAt: now,
    hasTournament: Boolean(tournament),
    tournamentName: String(tournament?.settings?.name || UNKNOWN_LABEL),
    isStroke,
    unitLabel,
    connection,
    failover,
    failoverMachine,
    performance,
    presence: {
      supported: presenceSupported,
      onlineCaddieCount,
      offlineCaddieCount,
      staleCaddieCount,
      onlineAdminCount,
      totalRtdbConnections,
      wsConnections,
      peakWsConnections,
      restCaddieCount,
      peakTotal,
      caddieRows
    },
    progress: {
      totalEntities: entityList.length,
      finishedCount,
      inProgressCount,
      notStartedCount,
      incompleteCount: incompleteEntities.length,
      partialHoleGapCount,
      incompleteEntities
    },
    queue: {
      localPendingCount,
      remotePendingCount,
      remoteUnknown,
      totalPendingCount,
      entitiesWithPending
    },
    rejected: {
      localRejectedCount,
      remoteRejectedCount,
      remoteUnknown,
      totalRejectedCount,
      recentLocalItems,
      entitiesWithRejected
    },
    locks: {
      globalScoringLocked,
      autoLockEnabled,
      autoLockDelaySeconds,
      lockedCount,
      gracePeriodCount,
      adminOverrideCount,
      openCount,
      warnings: lockWarnings
    },
    scheduler: scheduler && typeof scheduler === "object" ? { ...scheduler } : null,
    alertsCount
  };
}
