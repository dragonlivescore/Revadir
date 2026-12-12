/**
 * ============================================================================
 * DỊCH VỤ ĐỒNG BỘ ĐA TẦNG SIÊU TIẾT KIỆM QUOTA (RTDB-FIRST + FIRESTORE STANDBY)
 * ============================================================================
 * Tập hợp các module chuyên biệt trong `js/services/data/`:
 * - `constants.js`     : Hằng số, factory giải đấu, helper dùng chung
 * - `branding.js`      : Chuẩn hóa & bảo toàn Logo giải/đội/CLB và `club` golfer
 * - `offline-queue.js` : Hàng đợi lưu điểm ngoại tuyến bền vững & timeout guard
 * - `auth.js`          : Khởi tạo Firebase SDK, Anonymous & System Admin Auth
 * - `pin.js`           : Xác thực PIN băm SHA-256, kho PIN bí mật & caddie_sessions
 * - `migration.js`     : Đóng gói công khai & nâng cấp legacy_v1 -> sharded_v2
 * - `portal-index.js`  : Quản lý danh mục giải đấu trên Portal
 * - `sync.js`          : Edge Cache, RTDB REST Fallback, Narrow Caddie Sync, Firestore Delta & đổi DB
 * - `backup.js`        : Sao lưu & khôi phục giải đấu trên Server
 * - `mutations.js`     : Chuẩn hóa dữ liệu & ghi điểm Stroke Play / Match Play
 */

import { firebase } from "./firebase-adapter.js";
import { ERROR_CODES, createAppError } from "../utils/errors.js";
import {
  DEFAULT_PRIMARY_ENGINE,
  MAX_LOCAL_SNAPSHOTS,
  SERVER_BACKUP_INTERVAL_MS,
  sanitizeTournamentSlug,
  formatDateRangeVN,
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
import { buildEngineTelemetryReport } from "./engine-telemetry.js";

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
  firestoreSyncMode: "eco",

  db: null,
  auth: null,
  docRef: null,
  rtdb: null,
  rtdbPath: "dragon_livescore_tournament",
  rtdbRef: null,
  rtdbControlRef: null,
  rtdbBackupRef: null,
  rtdbAuditRef: null,
  rtdbConnectedRef: null,
  rtdbServerOffsetRef: null,

  unsubscribeFirestore: null,
  unsubscribeFirestoreSub: null,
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
  lastFirestoreError: "",
  lastPocketBaseError: "",
  _pbTournamentId: "",
  _pbEntityIdMap: { flights: {}, matches: {} },
  _pbPresenceRecordId: "",
  _pbPresenceTimer: null,
  _pbStatsTimer: null,
  _pbTransportMode: "",
  _pbNarrowTargetKey: "",
  _lastPbFetchAt: 0,
  _fetchingPbPromise: null,
  _serverTimeOffsetMs: 0,
  _lastControlUpdatedAt: 0,
  _lastLockControlAt: 0,
  _lastFirestoreFetchAt: 0,
  _lastRtdbRestFetchAt: 0,
  _fetchingFirestorePromise: null,
  _fetchingRtdbRestPromise: null,
  _deltaCursorAt: 0,
  _shardedEntitiesCache: { flights: {}, matches: {} },
  _privateVaultCache: null, // { slug, adminPin, flightPins, matchPins }
  _serverConfirmedData: null,
  _lastManualRefreshAt: 0,
  _lastUserActivityAt: Date.now(),
  _ecoPausedByIdle: false,
  _currentData: null,
  _lastDeliveredSig: "",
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
    firestoreReads: 0,
    firestoreWrites: 0,
    firestoreBytesRead: 0,
    firestoreBytesWritten: 0,
    rtdbEvents: 0,
    rtdbWrites: 0,
    rtdbRestHits: 0,
    rtdbBytesRead: 0,
    rtdbBytesWritten: 0,
    pbHits: 0,
    pbWrites: 0,
    pbSseEvents: 0,
    edgeHits: 0,
    edgeCacheHits: 0,
    edgeCacheMisses: 0,
    edgeFallbackCount: 0,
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
    targetEngine: "firestore",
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

  getEngineTelemetryReport() {
    return buildEngineTelemetryReport({
      slug: this.tournamentSlug,
      mode: this.mode,
      engine: this.engine,
      storageLayout: this.storageLayout,
      rtdbTransportMode: this._rtdbTransportMode,
      firestoreSyncMode: this.firestoreSyncMode,
      rtdbConfigured: this.isRtdbConfigured(),
      firestoreConfigured: this.isFirestoreConfigured(),
      edgeApiSupported: this._edgeApiSupported,
      stats: this.stats,
      presenceStats: this.presenceStats,
      standbyState: this.standbyState,
      failoverState: this.failoverState,
      failoverHistory: this.failoverHistory,
      lastSwitchRecord: this.lastSwitchRecord,
      currentData: this._currentData,
      now: this.nowServer()
    });
  },

  getOpsMonitorInput() {
    let localOfflineQueue = [];
    let localRejectedMutations = [];
    try {
      localOfflineQueue = this._readOfflineQueue(this.tournamentSlug);
    } catch (e) {}
    try {
      localRejectedMutations = this.getRejectedOfflineMutations(this.tournamentSlug);
    } catch (e) {}

    return {
      mode: this.mode,
      engine: this.engine,
      globalEngine: this.globalEngine,
      deviceOverrideEngine: this.deviceOverrideEngine,
      urlOverrideEngine: this.urlOverrideEngine,
      firestoreSyncMode: this.firestoreSyncMode,
      rtdbTransportMode: this._rtdbTransportMode || "",
      storageLayout: this.storageLayout || "",
      connected: this.connected,
      isRtdbConfigured: this.isRtdbConfigured(),
      lastRtdbError: this.lastRtdbError || "",
      lastFirestoreError: this.lastFirestoreError || "",
      stats: { ...(this.stats || {}) },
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
      now: this.nowServer()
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

  isFirestoreConfigured() {
    const cfg = typeof window !== "undefined" ? window.FIREBASE_CONFIG : null;
    return Boolean(
      cfg &&
        typeof cfg.apiKey === "string" &&
        cfg.apiKey.trim().length > 5 &&
        typeof cfg.projectId === "string" &&
        cfg.projectId.trim().length > 2 &&
        typeof firebase !== "undefined" &&
        typeof firebase.firestore === "function"
    );
  },

  isRtdbConfigured() {
    const cfg = typeof window !== "undefined" ? window.FIREBASE_CONFIG : null;
    return Boolean(
      cfg &&
        typeof cfg.apiKey === "string" &&
        cfg.apiKey.trim().length > 5 &&
        typeof cfg.databaseURL === "string" &&
        cfg.databaseURL.trim().startsWith("http") &&
        typeof firebase !== "undefined" &&
        typeof firebase.database === "function"
    );
  },

  isAuthConfigured() {
    return Boolean(
      this.isFirebaseConfigured() &&
        typeof firebase !== "undefined" &&
        typeof firebase.auth === "function"
    );
  },

  isFirebaseConfigured() {
    return this.isRtdbConfigured() || this.isFirestoreConfigured();
  },

  isPocketBaseConfigured() {
    const url = String(
      (typeof window !== "undefined" ? window.APP_CONFIG?.pocketbaseUrl : "") || ""
    ).trim();
    return /^https?:\/\/.+/i.test(url);
  },

  getConfiguredDefaultEngine() {
    const raw = String(
      (typeof window !== "undefined" ? window.APP_CONFIG?.defaultEngine : "") || ""
    )
      .trim()
      .toLowerCase();
    if (raw === "pocketbase" && this.isPocketBaseConfigured()) return "pocketbase";
    if (raw === "firestore" && this.isFirestoreConfigured()) return "firestore";
    if (raw === "rtdb" && this.isRtdbConfigured()) return "rtdb";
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
    if (pick === "firestore" && this.isFirestoreConfigured()) return "firestore";
    if (this.isRtdbConfigured()) return "rtdb";
    if (this.isFirestoreConfigured()) return "firestore";
    if (this.isPocketBaseConfigured()) return "pocketbase";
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
      firestoreSyncMode: this.firestoreSyncMode,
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
    const sig = this._computeSignature(normalized);
    if (!forceEmit && this._hasDeliveredOnce && sig === this._lastDeliveredSig) {
      return false;
    }
    this._lastDeliveredSig = sig;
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
