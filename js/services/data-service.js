/**
 * ============================================================================
 * DỊCH VỤ ĐỒNG BỘ ĐA TẦNG (POCKETBASE VPS CHÍNH ⇄ FIREBASE RTDB DỰ PHÒNG)
 * ============================================================================
 * Tập hợp các module chuyên biệt trong `js/services/data/`:
 * - `constants.js`       : Hằng số, factory giải đấu, helper dùng chung
 * - `branding.js`        : Chuẩn hóa & bảo toàn Logo giải/đội/CLB và `club` golfer
 * - `offline-queue.js`   : Hàng đợi lưu điểm ngoại tuyến bền vững & timeout guard
 * - `auth.js`            : Khởi tạo PocketBase / Firebase RTDB Auth & System Admin Auth
 * - `pin.js`             : Xác thực PIN băm SHA-256, kho PIN bí mật & phiên Caddie
 * - `migration.js`       : Đóng gói công khai & đồng bộ giải Sharded v2 sang PocketBase / RTDB
 * - `portal-index.js`    : Quản lý danh mục giải đấu trên Portal (PB ⇄ RTDB)
 * - `sync.js`            : Edge Cache, PocketBase SSE, RTDB REST/WS, Failover 2 chiều & đổi DB nóng
 * - `backup.js`          : Sao lưu & khôi phục giải đấu trên Server (PB ⇄ RTDB)
 * - `mutations.js`       : Chuẩn hóa dữ liệu & ghi điểm Stroke Play / Match Play
 */

import { ERROR_CODES, createAppError } from "../utils/errors.js";
import {
  DEFAULT_PRIMARY_ENGINE,
  MAX_LOCAL_SNAPSHOTS,
  SERVER_BACKUP_INTERVAL_MS,
  sanitizeTournamentSlug,
  formatDateRangeVN,
  classifyPortalTournamentStatus,
  createOfficialTournament,
  createBlankTournament as _origCreateBlankTournament
} from "./data/constants.js";
import {
  MAX_TOURNAMENT_LOGOS,
  MAX_BANNER_URL_LENGTH,
  MAX_BANNER_THUMB_LENGTH,
  BANNER_WIDE_RATIO_THRESHOLD,
  sanitizeLogoUrl,
  sanitizeBannerUrl,
  sanitizeBannerThumbUrl,
  normalizeBannerDisplayMode,
  normalizeBannerMetaPosition,
  normalizeBannerOverlaySize,
  normalizeBannerAspectRatio,
  resolveEffectiveBannerLayout,
  normalizeTournamentLogoUrls,
  sanitizeClubName,
  normalizeClubsList,
  applyLogoFieldsToSettings,
  attachBrandingPreservation,
  brandingMixin
} from "./data/branding.js";
import { offlineQueueMixin } from "./data/offline-queue.js";
import { authMixin } from "./data/auth.js";
import { pinMixin } from "./data/pin.js";
import { migrationMixin } from "./data/migration.js";
import { portalIndexMixin } from "./data/portal-index.js";
import { syncMixin } from "./data/sync.js";
import { backupMixin } from "./data/backup.js";
import { mutationsMixin } from "./data/mutations.js";
import { auditMixin } from "./data/audit.js";
import {
  buildEngineTelemetryReport,
  createTelemetryStore,
  computeFreshnessStatus,
  FAILOVER_STATES
} from "./engine-telemetry.js";
import { appScheduler } from "./lifecycle-scheduler.js";
import { createDataServiceRuntime } from "./domain/index.js";

function _mixHashInt(h, v) {
  h ^= v | 0;
  return Math.imul(h, 0x01000193);
}

function _mixHashStr(h, str) {
  const s = String(str ?? "");
  h = _mixHashInt(h, s.length);
  for (let i = 0; i < s.length; i++) {
    h = _mixHashInt(h, s.charCodeAt(i));
  }
  return h;
}

export function createBlankTournament(customSettings = {}, ...rest) {
  const t = _origCreateBlankTournament(customSettings, ...rest);
  if (t && t.settings) {
    const patch = DataService._pendingSettingsLogoPatch || null;
    applyLogoFieldsToSettings(t.settings, customSettings, patch);
  }
  return t;
}

export {
  DEFAULT_PRIMARY_ENGINE,
  MAX_LOCAL_SNAPSHOTS,
  SERVER_BACKUP_INTERVAL_MS,
  MAX_TOURNAMENT_LOGOS,
  MAX_BANNER_URL_LENGTH,
  MAX_BANNER_THUMB_LENGTH,
  BANNER_WIDE_RATIO_THRESHOLD,
  sanitizeTournamentSlug,
  formatDateRangeVN,
  classifyPortalTournamentStatus,
  createOfficialTournament,
  sanitizeLogoUrl,
  sanitizeBannerUrl,
  sanitizeBannerThumbUrl,
  normalizeBannerDisplayMode,
  normalizeBannerMetaPosition,
  normalizeBannerOverlaySize,
  normalizeBannerAspectRatio,
  resolveEffectiveBannerLayout,
  normalizeTournamentLogoUrls,
  sanitizeClubName,
  normalizeClubsList
};

export const DataService = {
  mode: "local",
  tournamentSlug: "",
  _connectionGen: 0,
  storageLayout: "sharded_v2",
  onData: null,
  onNotFound: null,
  onConnectionChange: null,
  onStatsChange: null,
  onPresenceChange: null,
  onOfflineMutationRejected: null,
  onStorageError: null,
  onAutoFailover: null,
  onAuditWriteWarning: null,
  _onAuthListeners: [],

  engine: "local",
  globalEngine: DEFAULT_PRIMARY_ENGINE,
  urlOverrideEngine: "",
  deviceOverrideEngine: "",

  auth: null,
  rtdb: null,
  rtdbPath: "dragon_livescore_tournament",
  rtdbRef: null,
  rtdbControlRef: null,
  rtdbBackupRef: null,
  rtdbAuditRef: null,
  rtdbConnectedRef: null,
  rtdbServerOffsetRef: null,

  _rtdbValueHandler: null,
  _rtdbEntityRef: null,
  _rtdbEntityHandler: null,
  _rtdbSettingsRef: null,
  _rtdbSettingsHandler: null,
  _rtdbConnHandler: null,
  _rtdbControlHandler: null,
  _rtdbOffsetHandler: null,
  _rtdbPresenceSelfRef: null,
  _rtdbPresenceConnHandler: null,
  _rtdbPresenceWatchRef: null,
  _rtdbPresenceWatchHandler: null,
  _rtdbPresenceSessionId: "",
  _rtdbPresenceHeartbeatTimer: null,
  _rtdbPresenceSyncTimer: null,
  _rtdbPresenceExpiryTimer: null,
  _lastRtdbPresenceRaw: null,
  _lastSeenPresenceByEntity: {},
  _rtdbTransportMode: "", // "edge_rest" | "caddie_rest" | "caddie_narrow" | "full_realtime" | ""
  _caddieRestPollTimer: null,
  _lastCaddieRestFetchAt: 0,
  _fetchingCaddieRestPromise: null,
  _caddieRestPausedByIdle: false,
  _caddieRestLastSettingsSyncAt: 0,
  _rtdbHiddenOfflineTimer: null,
  _rtdbSocketOfflineByIdle: false,
  _lastRtdbIdToken: "",
  _forceRtdbRestForCaddie: false,
  _ecoPollTimer: null,
  _hiddenDetachTimer: null,
  _offlineFlushTimer: null,
  _flushingOfflineQueue: false,
  _flushingAuditQueue: false,
  _writtenAuditEventIds: new Set(),
  lastAuditWarning: null,
  _memoryOfflineQueues: {},
  _offlineQueueStorageDirty: {},
  _offlineOpSeq: 0,
  _flushingOfflineQueuePromise: null,
  _completedOfflineOpIds: new Set(),
  _localEntityWriteWatermarks: {},
  _lastServerEntityUpdatedAt: {},
  _firebaseInitialized: false,
  _authListenerBound: false,
  _storageEventBound: false,
  _edgeApiSupported: null, // null = untested, true = Cloudflare Worker active, false = local Vite

  connected: false,
  rtdbControlOk: false,
  lastRtdbError: "",
  lastPocketBaseError: "",
  _pbTournamentId: "",
  _pbEntityIdMap: { flights: {}, matches: {} },
  _pbPresenceRecordId: "",
  _pbPresenceTimer: null,
  _pbStatsTimer: null,
  _pbTransportMode: "",
  _pbNarrowTargetKey: "",
  _pbTransportToken: 0,
  _pbSubGeneration: 0,
  _pbDetachPromise: null,
  _lastPbFetchAt: 0,
  _fetchingPbPromise: null,
  _lastSseHeartbeatAt: 0,
  _lastServerEntityRev: new Map(),
  _telemetryStore: createTelemetryStore(),
  _tournamentRevision: 0,
  _entityMap: { flights: new Map(), matches: new Map() },
  _etagCache: new Map(),
  _lastPersistedRevision: -1,
  _lastPersistedSlug: "",
  _persistTimer: null,
  _pendingPersistPayload: null,
  _persistenceStats: {
    stringifyMs: 0,
    setItemMs: 0,
    lastBytes: 0,
    writeTimestamps: [],
    skippedWrites: 0,
    debouncedWrites: 0,
    immediateWrites: 0
  },
  _lastFallbackReason: "",
  _serverTimeOffsetMs: 0,
  _lastControlUpdatedAt: 0,
  _lastLockControlAt: 0,
  _lastRtdbRestFetchAt: 0,
  _fetchingRtdbRestPromise: null,
  _shardedEntitiesCache: { flights: {}, matches: {} },
  _privateVaultCache: null, // { slug, adminPin, flightPins, matchPins }
  _serverConfirmedData: null,
  _lastManualRefreshAt: 0,
  _lastUserActivityAt: Date.now(),
  _ecoPausedByIdle: false,
  _currentData: null,
  _lastDeliveredSig: "",
  _lastDeliveredRevision: -1,
  _lastDeliveredEntitySig: "",
  _lastDeliveredPayloadRef: null,
  _hasDeliveredOnce: false,
  _notFoundEmitted: false,
  _switchingEngine: false,
  _pendingSettingsLogoPatch: null,
  _pendingFlightClubsMap: null,
  _writeMutationSeq: 0,

  authStatus: {
    initialized: false,
    uid: "",
    email: "",
    isAnonymous: false,
    isSystemAdmin: false,
    anonymousSupported: true,
    emailAuthSupported: true
  },

  clientContext: {
    view: "leaderboard",
    tvMode: false,
    adminUnlocked: false,
    caddieEntityType: "",
    caddieEntityId: ""
  },

  stats: {
    pbHits: 0,
    pbWrites: 0,
    pbSseEvents: 0,
    pbBytesRead: 0,
    pbBytesWritten: 0,
    rtdbEvents: 0,
    rtdbWrites: 0,
    rtdbRestHits: 0,
    rtdbBytesRead: 0,
    rtdbBytesWritten: 0,
    edgeHits: 0,
    edgeCacheHits: 0,
    edgeCacheMisses: 0,
    edgeHitCount: 0,
    edgeMissCount: 0,
    edgeBypassCount: 0,
    edgeFallbackCount: 0,
    fallbackCount: 0,
    sseReconnectCount: 0,
    sseFallbackCount: 0,
    lastEventAt: 0,
    lastEdgeSourceEngine: "",
    lastSyncAt: 0
  },

  presenceStats: {
    supported: true,
    total: 0,
    caddie: 0,
    admin: 0,
    wsTotal: 0,
    wsCaddie: 0,
    wsAdmin: 0,
    restCaddie: 0,
    sseClients: 0,
    peakTotal: 0,
    peakCaddie: 0,
    peakAdmin: 0,
    peakWsTotal: 0,
    peakWsAt: 0,
    peakAt: 0,
    updatedAt: 0,
    sessions: []
  },

  standbyState: {
    targetEngine: "rtdb",
    lastSyncedAt: 0,
    lastParityCheckAt: 0,
    verified: false,
    inSync: false,
    sourceChecksum: "",
    targetChecksum: "",
    scoreLag: 0,
    error: ""
  },

  lastSwitchRecord: null,
  failoverHistory: [],

  failoverState: {
    active: false,
    attempted: false,
    fromEngine: "",
    toEngine: "",
    reason: "",
    error: "",
    at: 0
  },

  _ensureTelemetryStore() {
    if (!this._telemetryStore || typeof this._telemetryStore.recordFetch !== "function") {
      this._telemetryStore = createTelemetryStore();
    }
    return this._telemetryStore;
  },

  _getActiveTransportName() {
    if (this.engine === "pocketbase") {
      return this._pbTransportMode || (this._isPublicPocketBaseViewer?.() ? "edge_rest" : "pb_rest");
    }
    if (this.engine === "rtdb") {
      return this._rtdbTransportMode || "rtdb_rest";
    }
    return "local";
  },

  _getTelemetryContext(overrides = {}) {
    const visibility =
      typeof document !== "undefined" && (document.visibilityState === "hidden" || document.hidden === true)
        ? "hidden"
        : "visible";
    return {
      engine: this.engine || "local",
      transport: this._getActiveTransportName(),
      view: this.clientContext?.view || "leaderboard",
      visibility,
      ...overrides
    };
  },

  recordFetchTelemetry({
    latencyMs = null,
    engine,
    transport,
    edgeCache = "",
    ok = true,
    fallback = false,
    now = Date.now()
  } = {}) {
    const store = this._ensureTelemetryStore();
    const ts = Number(now) || Date.now();
    const ctx = this._getTelemetryContext({
      ...(engine ? { engine } : {}),
      ...(transport ? { transport } : {})
    });
    store.recordFetch({
      latencyMs,
      ...ctx,
      edgeCache,
      ok,
      fallback,
      now: ts
    });
    if (!this.stats || typeof this.stats !== "object") {
      this.stats = {};
    }
    const normEdge = String(edgeCache || "").trim().toUpperCase();
    if (normEdge === "HIT") {
      this.stats.edgeCacheHits = (Number(this.stats.edgeCacheHits) || 0) + 1;
      this.stats.edgeHitCount = Math.max(
        Number(this.stats.edgeHitCount) || 0,
        Number(store.stats.edgeHitCount) || 0
      );
    } else if (normEdge === "MISS") {
      this.stats.edgeCacheMisses = (Number(this.stats.edgeCacheMisses) || 0) + 1;
      this.stats.edgeMissCount = Math.max(
        Number(this.stats.edgeMissCount) || 0,
        Number(store.stats.edgeMissCount) || 0
      );
    } else if (normEdge === "BYPASS") {
      this.stats.edgeBypassCount = Math.max(
        (Number(this.stats.edgeBypassCount) || 0) + 1,
        Number(store.stats.edgeBypassCount) || 0
      );
    }
    if (fallback) {
      this.stats.fallbackCount = Math.max(
        (Number(this.stats.fallbackCount) || 0) + 1,
        Number(store.stats.fallbackCount) || 0
      );
    }
    if (ok) {
      this.stats.lastSyncAt = Math.max(Number(this.stats.lastSyncAt) || 0, ts);
    }
    return store.stats;
  },

  recordSseTelemetry({ event = "event", engine, transport, now = Date.now() } = {}) {
    const store = this._ensureTelemetryStore();
    const ts = Number(now) || Date.now();
    const ctx = this._getTelemetryContext({
      engine: engine || "pocketbase",
      transport: transport || this._pbTransportMode || "tv_sse"
    });
    store.recordSse({ event, ...ctx, now: ts });
    if (!this.stats || typeof this.stats !== "object") {
      this.stats = {};
    }
    if (event === "connected" || event === "reconnect" || event === "event") {
      this._lastSseHeartbeatAt = Math.max(Number(this._lastSseHeartbeatAt) || 0, ts);
    }
    if (event === "event") {
      this.stats.lastEventAt = Math.max(Number(this.stats.lastEventAt) || 0, ts);
    } else if (event === "reconnect") {
      this.stats.sseReconnectCount = Number(store.stats.sseReconnectCount) || 0;
    } else if (event === "fallback") {
      this.stats.sseFallbackCount = Number(store.stats.sseFallbackCount) || 0;
      this.stats.fallbackCount = Number(store.stats.fallbackCount) || 0;
    }
    return store.stats;
  },

  recordRenderMetric({ mode = "incremental", durationMs = null, now = Date.now() } = {}) {
    const store = this._ensureTelemetryStore();
    return store.recordRender({ mode, durationMs, now });
  },

  recordFallbackEvent(kind = "generic", reason = "") {
    const store = this._ensureTelemetryStore();
    this._lastFallbackReason = String(reason || "");
    if (kind === "sse") {
      return this.recordSseTelemetry({ event: "fallback", now: Date.now() });
    }
    store.stats.fallbackCount = (Number(store.stats.fallbackCount) || 0) + 1;
    if (!this.stats || typeof this.stats !== "object") {
      this.stats = {};
    }
    this.stats.fallbackCount = Math.max(
      (Number(this.stats.fallbackCount) || 0) + 1,
      Number(store.stats.fallbackCount) || 0
    );
    return store.stats;
  },

  getFreshnessSnapshot(now = Date.now()) {
    const refNow = Number(now) || Date.now();
    const transport = this._getActiveTransportName();
    const lastSyncAt = Math.max(
      Number(this.stats?.lastSyncAt) || 0,
      Number(this._telemetryStore?.stats?.lastSyncAt) || 0
    );
    const lastEventAt = Math.max(
      Number(this.stats?.lastEventAt) || 0,
      Number(this._telemetryStore?.stats?.lastEventAt) || 0
    );
    const sseHeartbeatAt = Number(this._lastSseHeartbeatAt) || 0;
    const isOnline = typeof navigator !== "undefined" ? navigator.onLine !== false : true;
    const connected = Boolean(this.connected);
    const status = computeFreshnessStatus({
      now: refNow,
      lastSyncAt,
      lastEventAt,
      sseHeartbeatAt,
      transport,
      isOnline,
      connected,
      isTvMode: Boolean(this.clientContext?.tvMode)
    });
    return {
      now: refNow,
      lastSyncAt,
      lastEventAt,
      sseHeartbeatAt,
      transport,
      engine: this.engine || "local",
      isOnline,
      connected,
      revision: Number(this._tournamentRevision) || 0,
      status
    };
  },

  getPersistenceTelemetrySummary(now = Date.now()) {
    const refNow = Number(now) || Date.now();
    const ps = this._persistenceStats || {};
    const cutoff = refNow - 60000;
    const recent = Array.isArray(ps.writeTimestamps)
      ? ps.writeTimestamps.filter((ts) => Number(ts) >= cutoff)
      : [];
    if (ps.writeTimestamps) {
      ps.writeTimestamps = recent;
    }
    return {
      stringifyMs: Number(ps.stringifyMs) || 0,
      setItemMs: Number(ps.setItemMs) || 0,
      lastBytes: Number(ps.lastBytes) || 0,
      writesPerMin: recent.length,
      skippedWrites: Number(ps.skippedWrites) || 0,
      debouncedWrites: Number(ps.debouncedWrites) || 0,
      immediateWrites: Number(ps.immediateWrites) || 0
    };
  },

  _rebuildEntityMaps(data) {
    if (!this._entityMap || !(this._entityMap.flights instanceof Map) || !(this._entityMap.matches instanceof Map)) {
      this._entityMap = { flights: new Map(), matches: new Map() };
    }
    const fMap = this._entityMap.flights;
    const mMap = this._entityMap.matches;
    fMap.clear();
    mMap.clear();
    if (!data || typeof data !== "object") return this._entityMap;
    if (Array.isArray(data.flights)) {
      for (let i = 0; i < data.flights.length; i++) {
        const fl = data.flights[i];
        if (fl && fl.id) fMap.set(fl.id, fl);
      }
    }
    if (Array.isArray(data.matches)) {
      for (let i = 0; i < data.matches.length; i++) {
        const m = data.matches[i];
        if (m && m.id) mMap.set(m.id, m);
      }
    }
    return this._entityMap;
  },

  _bumpRevision(data, serverRev = 0) {
    const srvNum = Number(serverRev) || 0;
    const dataRev = Number(data?.rev ?? data?.revision) || 0;
    const nextRev = Math.max((Number(this._tournamentRevision) || 0) + 1, srvNum, dataRev);
    this._tournamentRevision = nextRev;
    if (data && typeof data === "object") {
      data.revision = nextRev;
      if (srvNum > 0) {
        data.rev = Math.max(Number(data.rev) || 0, srvNum);
      }
    }
    return nextRev;
  },

  _getMergedTelemetryStats(localOfflineQueue = null, now = this.nowServer()) {
    const store = this._ensureTelemetryStore();
    if (Array.isArray(localOfflineQueue)) {
      store.recordOfflineQueue({ queue: localOfflineQueue, now });
    }
    const teleStats = store.stats || {};
    const rawStats = this.stats || {};
    return {
      ...teleStats,
      ...rawStats,
      fetchLatencySamples: teleStats.fetchLatencySamples || [],
      lastFetchLatencyMs: teleStats.lastFetchLatencyMs ?? null,
      fetchCount: Math.max(Number(teleStats.fetchCount) || 0, Number(rawStats.fetchCount) || 0),
      sseReconnectCount: Math.max(Number(teleStats.sseReconnectCount) || 0, Number(rawStats.sseReconnectCount) || 0),
      sseConnectedDurationMs: Math.max(
        Number(teleStats.sseConnectedDurationMs) || 0,
        Number(rawStats.sseConnectedDurationMs) || 0
      ),
      sseConnectedSince: Number(teleStats.sseConnectedSince) || Number(rawStats.sseConnectedSince) || 0,
      sseFallbackCount: Math.max(Number(teleStats.sseFallbackCount) || 0, Number(rawStats.sseFallbackCount) || 0),
      lastEventAt: Math.max(Number(teleStats.lastEventAt) || 0, Number(rawStats.lastEventAt) || 0),
      fullRenderCount: Math.max(Number(teleStats.fullRenderCount) || 0, Number(rawStats.fullRenderCount) || 0),
      incrementalRenderCount: Math.max(
        Number(teleStats.incrementalRenderCount) || 0,
        Number(rawStats.incrementalRenderCount) || 0
      ),
      renderDurationSamples: teleStats.renderDurationSamples || [],
      lastRenderDurationMs: teleStats.lastRenderDurationMs ?? null,
      edgeHitCount: Math.max(Number(teleStats.edgeHitCount) || 0, Number(rawStats.edgeHitCount) || 0),
      edgeMissCount: Math.max(Number(teleStats.edgeMissCount) || 0, Number(rawStats.edgeMissCount) || 0),
      edgeBypassCount: Math.max(Number(teleStats.edgeBypassCount) || 0, Number(rawStats.edgeBypassCount) || 0),
      fallbackCount: Math.max(Number(teleStats.fallbackCount) || 0, Number(rawStats.fallbackCount) || 0),
      byDimension: teleStats.byDimension || {}
    };
  },

  getEngineTelemetryReport() {
    const now = this.nowServer();
    let localOfflineQueue = [];
    try {
      localOfflineQueue = this._readOfflineQueue?.(this.tournamentSlug) || [];
    } catch (_) {}
    const store = this._ensureTelemetryStore();
    const mergedStats = this._getMergedTelemetryStats(localOfflineQueue, now);

    const report = buildEngineTelemetryReport({
      slug: this.tournamentSlug,
      mode: this.mode,
      engine: this.engine,
      storageLayout: this.storageLayout,
      pbTransportMode: this._pbTransportMode,
      rtdbTransportMode: this._rtdbTransportMode,
      pocketbaseConfigured: this.isPocketBaseConfigured(),
      rtdbConfigured: this.isRtdbConfigured(),
      edgeApiSupported: this._edgeApiSupported,
      stats: mergedStats,
      telemetryStore: store,
      persistenceStats: this._persistenceStats,
      offlineQueue: this.offlineQueue || localOfflineQueue,
      localOfflineQueue,
      presenceStats: this.presenceStats,
      standbyState: this.standbyState,
      failoverState: this.failoverState,
      failoverHistory: this.failoverHistory,
      lastSwitchRecord: this.lastSwitchRecord,
      currentData: this._currentData,
      now
    });
    if (report && typeof report === "object" && !report.persistence) {
      report.persistence = this.getPersistenceTelemetrySummary(now);
    }
    if (report && typeof report === "object") {
      report.scheduler = (this._scheduler || appScheduler).getSnapshot();
    }
    return report;
  },

  getOpsMonitorInput() {
    const now = this.nowServer();
    let localOfflineQueue = [];
    let localRejectedMutations = [];
    try {
      localOfflineQueue = this._readOfflineQueue(this.tournamentSlug);
    } catch (e) {}
    try {
      localRejectedMutations = this.getRejectedOfflineMutations(this.tournamentSlug);
    } catch (e) {}
    const mergedStats = this._getMergedTelemetryStats(localOfflineQueue, now);

    return {
      mode: this.mode,
      engine: this.engine,
      globalEngine: this.globalEngine,
      deviceOverrideEngine: this.deviceOverrideEngine,
      urlOverrideEngine: this.urlOverrideEngine,
      pbTransportMode: this._pbTransportMode || "",
      rtdbTransportMode: this._rtdbTransportMode || "",
      storageLayout: this.storageLayout || "",
      connected: this.connected,
      isPocketBaseConfigured: this.isPocketBaseConfigured(),
      isRtdbConfigured: this.isRtdbConfigured(),
      lastPocketBaseError: this.lastPocketBaseError || "",
      lastRtdbError: this.lastRtdbError || "",
      stats: mergedStats,
      presenceStats: {
        ...(this.presenceStats || {}),
        sessions: Array.isArray(this.presenceStats?.sessions)
          ? this.presenceStats.sessions.map((s) => ({ ...s }))
          : []
      },
      lastSeenByEntity: { ...(this._lastSeenPresenceByEntity || {}) },
      currentSessionId: this._rtdbPresenceSessionId || "",
      localOfflineQueue,
      localRejectedMutations,
      standbyState: { ...(this.standbyState || {}) },
      lastSwitchRecord: this.lastSwitchRecord ? { ...this.lastSwitchRecord } : null,
      failoverHistory: Array.isArray(this.failoverHistory) ? [...this.failoverHistory] : [],
      failoverState: { ...(this.failoverState || {}) },
      scheduler: (this._scheduler || appScheduler).getSnapshot(),
      now
    };
  },

  nowServer() {
    return Math.round(Date.now() + (Number(this._serverTimeOffsetMs) || 0));
  },

  _updateServerOffsetFromHttpDate(headers) {
    try {
      const dateStr = headers && typeof headers.get === "function" ? headers.get("Date") : "";
      if (!dateStr) return;
      const serverMs = Date.parse(dateStr);
      if (Number.isFinite(serverMs)) {
        const diff = serverMs - Date.now();
        if (Math.abs(diff) < 365 * 24 * 3600 * 1000) {
          this._serverTimeOffsetMs = diff;
        }
      }
    } catch (e) {}
  },

  getRtdbDatabaseUrl() {
    const raw = String(
      (typeof window !== "undefined" ? window.FIREBASE_CONFIG?.databaseURL : "") || ""
    ).trim();
    return raw.replace(/\/+$/, "");
  },

  isRtdbConfigured() {
    const cfg = typeof window !== "undefined" ? window.FIREBASE_CONFIG : null;
    return Boolean(
      cfg &&
        typeof cfg.apiKey === "string" &&
        cfg.apiKey.trim().length > 5 &&
        typeof cfg.databaseURL === "string" &&
        cfg.databaseURL.trim().startsWith("http")
    );
  },

  isAuthConfigured() {
    return this.isRtdbConfigured();
  },

  isFirebaseConfigured() {
    return this.isRtdbConfigured();
  },

  isPocketBaseConfigured() {
    const url = String(
      (typeof window !== "undefined" ? window.APP_CONFIG?.pocketbaseUrl : "") || ""
    ).trim();
    return /^https?:\/\/.+/i.test(url);
  },

  isCloudConfigured() {
    return this.isPocketBaseConfigured() || this.isRtdbConfigured();
  },

  getConfiguredDefaultEngine() {
    const raw = String(
      (typeof window !== "undefined" ? window.APP_CONFIG?.defaultEngine : "") || ""
    )
      .trim()
      .toLowerCase();
    if (raw === "pocketbase" && this.isPocketBaseConfigured()) return "pocketbase";
    if (raw === "rtdb" && this.isRtdbConfigured()) return "rtdb";
    if (this.isPocketBaseConfigured()) return "pocketbase";
    if (this.isRtdbConfigured()) return "rtdb";
    return DEFAULT_PRIMARY_ENGINE;
  },

  getEffectiveEngine() {
    const pick =
      this.urlOverrideEngine ||
      this.deviceOverrideEngine ||
      this.globalEngine ||
      this.getConfiguredDefaultEngine();
    if (pick === "pocketbase" && this.isPocketBaseConfigured()) return "pocketbase";
    if (pick === "rtdb" && this.isRtdbConfigured()) return "rtdb";
    if (this.isPocketBaseConfigured()) return "pocketbase";
    if (this.isRtdbConfigured()) return "rtdb";
    return "local";
  },

  _requireAdmin(actionLabel = "thao tác quản trị") {
    if (this.mode === "firebase" && !this.clientContext.adminUnlocked && !this.authStatus.isSystemAdmin) {
      throw createAppError(ERROR_CODES.PERMISSION_DENIED, {
        legacyCode: "PERMISSION_DENIED",
        message: `PERMISSION_DENIED: Chỉ Ban Tổ Chức (Admin) mới có quyền thực hiện ${actionLabel}.`,
        userMessage: `Chỉ Ban Tổ Chức (Admin) mới có quyền thực hiện ${actionLabel}.`,
        technicalMessage: `Admin privilege required for ${actionLabel}`,
        affectsData: false
      });
    }
  },

  _emitConnection(extra = {}) {
    if (typeof extra.connected === "boolean") {
      this.connected = extra.connected;
    }
    const info = {
      mode: this.mode,
      engine: this.engine,
      storageLayout: this.storageLayout,
      pbTransportMode: this._pbTransportMode || "",
      rtdbTransportMode: this._rtdbTransportMode || "",
      connected: this.connected,
      ecoPausedByIdle: this._ecoPausedByIdle,
      deviceOverrideEngine: this.deviceOverrideEngine,
      urlOverrideEngine: this.urlOverrideEngine,
      globalEngine: this.globalEngine,
      pendingQueueCount: this.getOfflineQueueCount(),
      storageDirty: typeof this.isOfflineQueueStorageDirty === "function"
        ? this.isOfflineQueueStorageDirty()
        : false,
      rejectedCount: typeof this.getRejectedOfflineMutations === "function"
        ? this.getRejectedOfflineMutations().length
        : 0,
      ...extra
    };
    if (this.onConnectionChange) {
      this.onConnectionChange(info);
    }
  },

  _bumpStats() {
    if (this.onStatsChange) {
      this.onStatsChange({ ...this.stats });
    }
  },

  _computeCheapSignature(normalized) {
    if (!normalized || typeof normalized !== "object") return "EMPTY";
    const s = normalized.settings || {};
    // Do NOT include synthetic local monotonic normalized.revision here; use server rev + entity revs + content hashes
    const serverRev = Number(normalized.rev) || 0;

    let settingsHash = 0x811c9dc5;
    settingsHash = _mixHashStr(settingsHash, s.teamAName || "");
    settingsHash = _mixHashStr(settingsHash, s.teamBName || "");
    settingsHash = _mixHashStr(settingsHash, s.bannerUrl || "");
    settingsHash = _mixHashStr(settingsHash, s.bannerThumbUrl || "");
    settingsHash = _mixHashStr(settingsHash, s.bannerDisplayMode || "");
    settingsHash = _mixHashStr(settingsHash, s.tournamentLogoUrl || "");
    settingsHash = _mixHashStr(settingsHash, s.teamALogoUrl || "");
    settingsHash = _mixHashStr(settingsHash, s.teamBLogoUrl || "");
    settingsHash = _mixHashStr(settingsHash, s.countbackRule || "");
    settingsHash = _mixHashStr(settingsHash, s.countbackShotgunMode || "");
    settingsHash = _mixHashStr(settingsHash, s.subtitle || "");
    settingsHash = _mixHashStr(settingsHash, s.startDate || "");
    settingsHash = _mixHashStr(settingsHash, s.endDate || "");
    settingsHash = _mixHashStr(settingsHash, s.marqueeEnabled ? "1" : "0");
    settingsHash = _mixHashStr(settingsHash, s.marqueeHoleInOne ? "1" : "0");
    settingsHash = _mixHashStr(settingsHash, s.marqueeText || "");
    const sKeys = Object.keys(s);
    const autoLockKeys = [];
    for (let i = 0; i < sKeys.length; i++) {
      if (sKeys[i].startsWith("autoLock")) autoLockKeys.push(sKeys[i]);
    }
    autoLockKeys.sort();
    for (let i = 0; i < autoLockKeys.length; i++) {
      settingsHash = _mixHashStr(settingsHash, autoLockKeys[i]);
      settingsHash = _mixHashStr(settingsHash, String(s[autoLockKeys[i]] ?? ""));
    }
    try {
      settingsHash = _mixHashStr(
        settingsHash,
        JSON.stringify([
          s.divisions ?? null,
          s.noDivisions ? 1 : 0,
          s.noDivisionNegCutLimit ?? null,
          s.prizeConfig ?? null,
          s.guestConfig ?? null,
          s.manualPrizes ?? null,
          s.teamCompetition ?? null,
          s.clubs ?? null,
          s.tournamentLogoUrls ?? null,
          s.peoriaConfig ?? null
        ])
      );
    } catch (_) {}

    const parts = [
      String(this.tournamentSlug || ""),
      String(normalized.storageLayout || ""),
      String(serverRev),
      String(s.name || ""),
      String(s.formatType || ""),
      String(s.courseCombo || ""),
      String(s.updatedAt || 0),
      String(s.resultStatus || ""),
      String(s.resultStatusUpdatedAt || 0),
      s.showDay2Public ? "1" : "0",
      s.peoriaHiddenByPrivacy ? "1" : "0",
      s.scoringLocked ? "1" : "0",
      String(s.scoringMethod || s.maxScoreCap || ""),
      String(s.preferredEngine || ""),
      String(s.engineUpdatedAt || 0),
      String(settingsHash >>> 0)
    ];

    const flights = Array.isArray(normalized.flights) ? normalized.flights : [];
    parts.push(`F:${flights.length}`);
    for (let i = 0; i < flights.length; i++) {
      const fl = flights[i];
      if (!fl) continue;
      let scoreCount = 0;
      let scoreHash = 0x811c9dc5;
      const scores = fl.scores;
      if (scores && typeof scores === "object") {
        const pids = Object.keys(scores).sort();
        for (let p = 0; p < pids.length; p++) {
          const pid = pids[p];
          const hMap = scores[pid];
          if (!hMap || typeof hMap !== "object") continue;
          scoreHash = _mixHashStr(scoreHash, pid);
          const hKeys = Object.keys(hMap).sort();
          for (let h = 0; h < hKeys.length; h++) {
            const hk = hKeys[h];
            const val = Number(hMap[hk]);
            if (Number.isFinite(val)) {
              scoreCount++;
              scoreHash = _mixHashStr(scoreHash, hk);
              scoreHash = _mixHashInt(scoreHash, val);
            }
          }
        }
      }
      let metaHash = 0x811c9dc5;
      metaHash = _mixHashStr(metaHash, fl.flightName || "");
      metaHash = _mixHashStr(metaHash, fl.teeTime || "");
      metaHash = _mixHashStr(metaHash, fl.courseCombo || "");
      metaHash = _mixHashStr(metaHash, fl.pin || "");
      const players = Array.isArray(fl.players) ? fl.players : [];
      for (let p = 0; p < players.length; p++) {
        const pl = players[p];
        if (!pl || typeof pl !== "object") continue;
        metaHash = _mixHashStr(metaHash, pl.id || "");
        metaHash = _mixHashStr(metaHash, pl.name || "");
        metaHash = _mixHashStr(metaHash, pl.hdc ?? "");
        metaHash = _mixHashStr(metaHash, pl.vga || "");
        metaHash = _mixHashStr(metaHash, pl.club || "");
        metaHash = _mixHashStr(metaHash, pl.divisionId || "");
        metaHash = _mixHashStr(metaHash, pl.teamDivision || "");
        metaHash = _mixHashInt(metaHash, pl.excluded ? 1 : 0);
        metaHash = _mixHashInt(metaHash, pl.useSystem36 ? 1 : 0);
        metaHash = _mixHashInt(
          metaHash,
          Number(pl.paperVerifiedAt) > 0 ? Math.floor(Number(pl.paperVerifiedAt) / 1000) : 0
        );
      }
      parts.push(
        `${fl.id || i}:${Number(fl.rev) || 0}:${Number(fl.updatedAt) || 0}:${fl.locked ? 1 : 0}:${fl.adminUnlockedOverride ? 1 : 0}:${Number(fl.finishedAt) || 0}:${Number(fl.startHole) || 1}:${fl.startHoleExplicit ? 1 : 0}:${players.length}:${metaHash >>> 0}:${scoreCount}:${scoreHash >>> 0}`
      );
    }

    const matches = Array.isArray(normalized.matches) ? normalized.matches : [];
    parts.push(`M:${matches.length}`);
    for (let i = 0; i < matches.length; i++) {
      const m = matches[i];
      if (!m) continue;
      let holeCount = 0;
      let holeHash = 0x811c9dc5;
      const holes = m.holes;
      if (holes && typeof holes === "object") {
        const hKeys = Object.keys(holes).sort();
        for (let h = 0; h < hKeys.length; h++) {
          const hk = hKeys[h];
          const val = String(holes[hk] ?? "").trim();
          if (val) {
            holeCount++;
            holeHash = _mixHashStr(holeHash, hk);
            holeHash = _mixHashStr(holeHash, val);
          }
        }
      }
      let mMetaHash = 0x811c9dc5;
      mMetaHash = _mixHashStr(mMetaHash, m.format || "");
      mMetaHash = _mixHashStr(mMetaHash, m.teeTime || "");
      mMetaHash = _mixHashStr(mMetaHash, m.courseCombo || "");
      mMetaHash = _mixHashStr(mMetaHash, m.pin || "");
      const teamA = Array.isArray(m.teamAPlayers) ? m.teamAPlayers : [];
      const teamB = Array.isArray(m.teamBPlayers) ? m.teamBPlayers : [];
      mMetaHash = _mixHashInt(mMetaHash, teamA.length);
      for (let j = 0; j < teamA.length; j++) {
        mMetaHash = _mixHashStr(
          mMetaHash,
          teamA[j] && typeof teamA[j] === "object" ? JSON.stringify(teamA[j]) : String(teamA[j] || "")
        );
      }
      mMetaHash = _mixHashInt(mMetaHash, teamB.length);
      for (let j = 0; j < teamB.length; j++) {
        mMetaHash = _mixHashStr(
          mMetaHash,
          teamB[j] && typeof teamB[j] === "object" ? JSON.stringify(teamB[j]) : String(teamB[j] || "")
        );
      }
      parts.push(
        `${m.id || i}:${Number(m.rev) || 0}:${Number(m.updatedAt) || 0}:${m.locked ? 1 : 0}:${m.adminUnlockedOverride ? 1 : 0}:${Number(m.finishedAt) || 0}:${Number(m.startHole) || 1}:${m.startHoleExplicit ? 1 : 0}:${Number(m.startingUp) || 0}:${mMetaHash >>> 0}:${holeCount}:${holeHash >>> 0}`
      );
    }

    return parts.join("|");
  },

  _computeSignature(normalized) {
    try {
      return JSON.stringify({
        l: normalized.storageLayout,
        s: normalized.settings,
        m: normalized.matches,
        f: normalized.flights
      });
    } catch (e) {
      return String(Date.now());
    }
  },

  _deliverData(normalized, forceEmit = false) {
    this._notFoundEmitted = false;
    this._currentData = normalized;
    this._rebuildEntityMaps(normalized);

    const incomingRev = Number(normalized?.revision ?? normalized?.rev) || 0;
    const cheapSig = this._computeCheapSignature(normalized);

    if (!forceEmit && this._hasDeliveredOnce) {
      const prevRef = this._lastDeliveredPayloadRef;
      const sameRef = Boolean(prevRef && prevRef === normalized);
      if (sameRef && cheapSig === this._lastDeliveredEntitySig) {
        return false;
      }
      if (cheapSig === this._lastDeliveredEntitySig) {
        const prevFullSig =
          this._lastDeliveredSig || (prevRef ? this._computeSignature(prevRef) : "");
        const nextFullSig = this._computeSignature(normalized);
        this._lastDeliveredSig = prevFullSig;
        if (prevFullSig && nextFullSig === prevFullSig) {
          return false;
        }
        this._lastDeliveredSig = nextFullSig;
      } else {
        this._lastDeliveredSig = "";
      }
    } else {
      this._lastDeliveredSig = "";
    }

    // Increment monotonic local revision ONLY on real change (or when already freshly bumped by a local mutation / structural patch)
    const curRev = Number(this._tournamentRevision) || 0;
    const srvRev = Number(normalized?.rev) || 0;
    const tokenRev = Number(normalized?._revisionToken) || 0;
    let deliveredRev;
    if (tokenRev > 0 && tokenRev >= curRev) {
      deliveredRev = Math.max(tokenRev, srvRev);
    } else {
      deliveredRev = Math.max(curRev + 1, srvRev, incomingRev);
    }
    this._tournamentRevision = deliveredRev;
    if (normalized && typeof normalized === "object") {
      normalized.revision = deliveredRev;
      normalized._revisionToken = deliveredRev;
    }

    this._lastDeliveredRevision = deliveredRev;
    this._lastDeliveredEntitySig = cheapSig;
    this._lastDeliveredPayloadRef = normalized;
    this._hasDeliveredOnce = true;
    if (this.onData) {
      this.onData(normalized);
    }
    return true;
  },

  getCacheStorageKey(slug = this.tournamentSlug) {
    const s = sanitizeTournamentSlug(slug) || "default";
    return `dragon_ls_cache_${s}`;
  },

  getSnapshotsStorageKey(slug = this.tournamentSlug) {
    const s = sanitizeTournamentSlug(slug) || "default";
    return `dragon_ls_snapshots_${s}`;
  },

  getLastServerBackupMetaKey(slug = this.tournamentSlug) {
    const s = sanitizeTournamentSlug(slug) || "default";
    return `dragon_ls_last_srv_bkp_${s}`;
  },

  getEngineOverrideKey(slug = this.tournamentSlug) {
    const s = sanitizeTournamentSlug(slug) || "default";
    return `dragon_ls_engine_override_${s}`;
  },

  getEngineGlobalCacheKey(slug = this.tournamentSlug) {
    const s = sanitizeTournamentSlug(slug) || "default";
    return `dragon_ls_engine_global_${s}`;
  },

  getOfflineQueueStorageKey(slug = this.tournamentSlug) {
    const s = sanitizeTournamentSlug(slug) || "default";
    return `dragon_ls_offline_queue_${s}`;
  },

  getRejectedOfflineQueueKey(slug = this.tournamentSlug) {
    const s = sanitizeTournamentSlug(slug) || "default";
    return `dragon_ls_offline_rejected_${s}`;
  },

  getAuditLogStorageKey(slug = this.tournamentSlug) {
    const s = sanitizeTournamentSlug(slug) || "default";
    return `dragon_ls_audit_log_${s}`;
  },

  getPendingAuditStorageKey(slug = this.tournamentSlug) {
    const s = sanitizeTournamentSlug(slug) || "default";
    return `dragon_ls_audit_pending_${s}`;
  },

  getWrittenAuditIdsStorageKey(slug = this.tournamentSlug) {
    const s = sanitizeTournamentSlug(slug) || "default";
    return `dragon_ls_audit_written_${s}`;
  }
};

Object.assign(
  DataService,
  brandingMixin,
  offlineQueueMixin,
  authMixin,
  pinMixin,
  migrationMixin,
  portalIndexMixin,
  syncMixin,
  backupMixin,
  mutationsMixin,
  auditMixin
);

attachBrandingPreservation(DataService, [
  mutationsMixin,
  portalIndexMixin,
  migrationMixin,
  syncMixin
]);

const _origDisconnectTournament = DataService.disconnectTournament;
if (typeof _origDisconnectTournament === "function") {
  DataService.disconnectTournament = function (...args) {
    try {
      this.flushPendingPersistence?.();
    } catch (_) {}
    const res = _origDisconnectTournament.apply(this, args);
    this.services?.stopAll?.();
    const scheduler = this._scheduler || appScheduler;
    scheduler.cancelGroup("sync");
    scheduler.cancelGroup("presence");
    scheduler.cancelGroup("stats");
    scheduler.cancelGroup("persistence");
    scheduler.cancelGroup("offline");
    this._persistTimer = null;
    this._pendingPersistPayload = null;
    this._telemetryStore?.reset?.();
    this._etagCache?.clear?.();
    this._portalPageCache?.clear?.();
    this._lastServerEntityRev?.clear?.();
    this._lastChecksumDataRef = null;
    this._lastChecksumRevision = -1;
    this._lastChecksumComputedAt = 0;
    this._entityMap?.flights?.clear?.();
    this._entityMap?.matches?.clear?.();
    this._tournamentRevision = 0;
    this._lastDeliveredRevision = -1;
    this._lastDeliveredEntitySig = "";
    this._lastDeliveredPayloadRef = null;
    this._lastPersistedRevision = -1;
    this._lastPersistedSlug = "";
    this._lastSseHeartbeatAt = 0;
    this._lastFallbackReason = "";
    this._pbTransportToken = (Number(this._pbTransportToken) || 0) + 1;
    this._pbSubGeneration = (Number(this._pbSubGeneration) || 0) + 1;
    this._persistenceStats = {
      stringifyMs: 0,
      setItemMs: 0,
      lastBytes: 0,
      writeTimestamps: [],
      skippedWrites: 0,
      debouncedWrites: 0,
      immediateWrites: 0
    };
    if (this.stats && typeof this.stats === "object") {
      this.stats.edgeHitCount = 0;
      this.stats.edgeMissCount = 0;
      this.stats.edgeBypassCount = 0;
      this.stats.fallbackCount = 0;
      this.stats.lastEventAt = 0;
      this.stats.sseReconnectCount = 0;
      this.stats.sseFallbackCount = 0;
    }
    return res;
  };
}

DataService._scheduler = appScheduler;
DataService.services = createDataServiceRuntime(DataService, { scheduler: appScheduler });
DataService.createIsolatedRuntime = function (customHost = {}, options = {}) {
  return createDataServiceRuntime(customHost, options);
};

export { FAILOVER_STATES, createDataServiceRuntime };
