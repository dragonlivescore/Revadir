/**
 * Kết nối giải đấu, dọn trạng thái khi ngắt kết nối, metadata engine & fallback cache.
 */

import {
  DEFAULT_PRIMARY_ENGINE,
  FIRESTORE_COLLECTION,
  sanitizeTournamentSlug,
  hasValidTournamentPayload
} from "../constants.js";

export const syncConnectionMixin = {
  _emitNotFound(slug) {
    if (this._notFoundEmitted) return;
    this._notFoundEmitted = true;
    this._currentData = null;
    this._hasDeliveredOnce = false;
    if (this.onNotFound) {
      this.onNotFound(slug || this.tournamentSlug);
    }
  },

  _shouldUseRtdbWebSocket() {
    if (this.mode !== "firebase" || !this.isRtdbConfigured()) return false;
    if (this.getEffectiveEngine() === "pocketbase" || this.engine === "pocketbase") return false;
    if (this.clientContext.adminUnlocked || this.authStatus.isSystemAdmin) return true;
    // Caddie chỉ dùng WebSocket fallback khi môi trường không hỗ trợ REST có auth (VD: unit test giả lập hoặc ?rtdb=ws)
    if (this.clientContext.view === "caddie" && !this._isCaddieRestMode()) {
      return true;
    }
    return false;
  },

  _ensureRtdbRefs() {
    if (!this.rtdb || !this.tournamentSlug) return false;
    const cleanSlug = this.tournamentSlug;
    if (!this.rtdbRef) {
      this.rtdbRef = this.rtdb.ref(`${this.rtdbPath}/tournaments/${cleanSlug}`);
    }
    if (!this.rtdbControlRef) {
      this.rtdbControlRef = this.rtdb.ref(`${this.rtdbPath}/control/${cleanSlug}`);
    }
    if (!this.rtdbBackupRef) {
      this.rtdbBackupRef = this.rtdb.ref(`${this.rtdbPath}/tournament_backups/${cleanSlug}`);
    }
    if (!this.rtdbAuditRef) {
      this.rtdbAuditRef = this.rtdb.ref(`${this.rtdbPath}/audit_logs/${cleanSlug}`);
    }
    if (!this.rtdbConnectedRef) {
      this.rtdbConnectedRef = this.rtdb.ref(".info/connected");
    }
    if (!this.rtdbServerOffsetRef) {
      this.rtdbServerOffsetRef = this.rtdb.ref(".info/serverTimeOffset");
    }
    return true;
  },

  _clearRtdbRefs() {
    this.rtdbRef = null;
    this.rtdbControlRef = null;
    this.rtdbBackupRef = null;
    this.rtdbAuditRef = null;
    this.rtdbConnectedRef = null;
    this.rtdbServerOffsetRef = null;
  },

  _ensureRtdbSocketOnline() {
    if (this.rtdb && typeof this.rtdb.goOnline === "function") {
      this.rtdb.goOnline();
    }
    this._rtdbSocketOfflineByIdle = false;
  },

  _releaseRtdbSocketIfIdle() {
    if (this._rtdbHiddenOfflineTimer) {
      clearTimeout(this._rtdbHiddenOfflineTimer);
      this._rtdbHiddenOfflineTimer = null;
    }
    this._rtdbSocketOfflineByIdle = false;
    if (this.rtdb && typeof this.rtdb.goOffline === "function") {
      if (typeof this.rtdb.isSocketActive === "function" && !this.rtdb.isSocketActive()) {
        return false;
      }
      return this.rtdb.goOffline();
    }
    return false;
  },

  _syncRtdbAuthUpgrade() {
    if (this.mode !== "firebase" || !this.tournamentSlug) return;
    if (this._shouldUseRtdbWebSocket()) {
      this._ensureRtdbSocketOnline();
      this._ensureRtdbRefs();
      if (this._shouldConnectRtdbControl()) {
        this._startRtdbControlChannel();
      }
      if (this.clientContext.adminUnlocked || this.authStatus.isSystemAdmin) {
        this._startRtdbPresenceWatch();
      }
      if (this.engine === "rtdb") {
        this._refreshRtdbTransport();
      }
    }
  },

  disconnectTournament() {
    this._teardownActiveTransport();
    this._stopRtdbControlChannel();
    this._stopRtdbPresenceWatch();
    if (this._offlineFlushTimer) {
      clearTimeout(this._offlineFlushTimer);
      this._offlineFlushTimer = null;
    }
    if (this._rtdbPresenceExpiryTimer) {
      clearInterval(this._rtdbPresenceExpiryTimer);
      this._rtdbPresenceExpiryTimer = null;
    }
    this.tournamentSlug = "";
    this.docRef = null;
    this._clearRtdbRefs();
    this._releaseRtdbSocketIfIdle();
    this._currentData = null;
    this._serverConfirmedData = null;
    this._privateVaultCache = null;
    this._shardedEntitiesCache = { flights: {}, matches: {} };
    this._writtenAuditEventIds = new Set();
    this._flushingAuditQueue = false;
    this.lastAuditWarning = null;
    this._flushingOfflineQueue = false;
    this._flushingOfflineQueuePromise = null;
    this._completedOfflineOpIds = new Set();
    this._resetSnapshotWatermarks?.();
    this._deltaCursorAt = 0;
    this._lastDeliveredSig = "";
    this._hasDeliveredOnce = false;
    this._notFoundEmitted = false;
    this._lastFirestoreFetchAt = 0;
    this._lastRtdbRestFetchAt = 0;
    this._lastCaddieRestFetchAt = 0;
    this._fetchingCaddieRestPromise = null;
    this._caddieRestPausedByIdle = false;
    this._caddieRestLastSettingsSyncAt = 0;
    this._lastControlUpdatedAt = 0;
    this._lastLockControlAt = 0;
    this._ecoPausedByIdle = false;
    this.rtdbControlOk = false;
    this._rtdbTransportMode = "";
    this._rtdbNarrowTargetKey = "";
    this._pbTournamentId = "";
    this._pbEntityIdMap = { flights: {}, matches: {} };
    this._pbTransportMode = "";
    this._pbNarrowTargetKey = "";
    this._lastPbFetchAt = 0;
    this._fetchingPbPromise = null;
    this.lastPocketBaseError = "";
    this._lastRtdbPresenceRaw = null;
    this._lastSeenPresenceByEntity = {};
    this._failoverInFlight = false;
    this.presenceStats = {
      supported: true,
      total: 0,
      caddie: 0,
      admin: 0,
      wsTotal: 0,
      wsCaddie: 0,
      wsAdmin: 0,
      restCaddie: 0,
      peakTotal: 0,
      peakCaddie: 0,
      peakAdmin: 0,
      peakWsTotal: 0,
      peakWsAt: 0,
      peakAt: 0,
      updatedAt: 0,
      sessions: []
    };
    this.stats = {
      firestoreReads: 0,
      firestoreWrites: 0,
      firestoreBytesRead: 0,
      firestoreBytesWritten: 0,
      rtdbEvents: 0,
      rtdbWrites: 0,
      rtdbRestHits: 0,
      rtdbBytesRead: 0,
      rtdbBytesWritten: 0,
      edgeHits: 0,
      edgeCacheHits: 0,
      edgeCacheMisses: 0,
      edgeFallbackCount: 0,
      lastEdgeSourceEngine: "",
      lastSyncAt: 0
    };
    this.standbyState = {
      targetEngine: "firestore",
      lastSyncedAt: 0,
      lastParityCheckAt: 0,
      verified: false,
      inSync: false,
      sourceChecksum: "",
      targetChecksum: "",
      scoreLag: 0,
      error: ""
    };
    this.lastSwitchRecord = null;
    this.failoverHistory = [];
    this.failoverState = {
      active: false,
      attempted: false,
      fromEngine: "",
      toEngine: "",
      reason: "",
      error: "",
      at: 0
    };
  },

  _loadCachedEngineMeta() {
    this.globalEngine = this.getConfiguredDefaultEngine
      ? this.getConfiguredDefaultEngine()
      : DEFAULT_PRIMARY_ENGINE;
    this.deviceOverrideEngine = "";
    this.urlOverrideEngine = "";
    this.firestoreSyncMode = "eco";
    this._lastControlUpdatedAt = 0;

    try {
      const raw = localStorage.getItem(this.getEngineGlobalCacheKey());
      if (raw) {
        const parsed = JSON.parse(raw);
        if (
          parsed.activeEngine === "rtdb" ||
          parsed.activeEngine === "firestore" ||
          parsed.activeEngine === "pocketbase"
        ) {
          this.globalEngine = parsed.activeEngine;
        }
        if (parsed.firestoreSyncMode === "eco" || parsed.firestoreSyncMode === "realtime") {
          this.firestoreSyncMode = parsed.firestoreSyncMode;
        }
        this._lastControlUpdatedAt = Number(parsed.updatedAt) || 0;
      }
    } catch (e) {}

    try {
      const dev = localStorage.getItem(this.getEngineOverrideKey()) || "";
      if (dev === "rtdb" || dev === "firestore" || dev === "pocketbase") {
        this.deviceOverrideEngine = dev;
      }
    } catch (e) {}

    try {
      const params = new URLSearchParams(window.location.search);
      const dbParam = (params.get("db") || "").trim().toLowerCase();
      if (dbParam === "rtdb" || dbParam === "realtime") this.urlOverrideEngine = "rtdb";
      else if (dbParam === "firestore" || dbParam === "fs") this.urlOverrideEngine = "firestore";
      else if (dbParam === "pocketbase" || dbParam === "pb") this.urlOverrideEngine = "pocketbase";

      const syncParam = (params.get("sync") || "").trim().toLowerCase();
      if (syncParam === "realtime" || syncParam === "live") this.firestoreSyncMode = "realtime";
      else if (syncParam === "eco" || syncParam === "save") this.firestoreSyncMode = "eco";
    } catch (e) {}
  },

  _saveCachedEngineMeta() {
    try {
      localStorage.setItem(
        this.getEngineGlobalCacheKey(),
        JSON.stringify({
          activeEngine: this.globalEngine,
          firestoreSyncMode: this.firestoreSyncMode,
          updatedAt: this._lastControlUpdatedAt || this.nowServer()
        })
      );
    } catch (e) {}
  },

  connectTournament(slug, callbacks = {}) {
    const cleanSlug = sanitizeTournamentSlug(slug);
    this.disconnectTournament();

    this.onData = callbacks.onData || null;
    this.onNotFound = callbacks.onNotFound || null;
    this.onConnectionChange = callbacks.onConnectionChange || null;
    this.onStatsChange = callbacks.onStatsChange || null;
    this.onPresenceChange = callbacks.onPresenceChange || null;
    this.onOfflineMutationRejected = callbacks.onOfflineMutationRejected || null;
    this.onStorageError = callbacks.onStorageError || null;
    this.onAutoFailover = callbacks.onAutoFailover || null;
    this.onAuditWriteWarning = callbacks.onAuditWriteWarning || null;

    if (!cleanSlug) {
      this._emitNotFound(slug);
      return;
    }

    this.tournamentSlug = cleanSlug;
    this._loadCachedEngineMeta();
    this._bindLifecycleOptimizationEvents();

    if (this.ensureFirebaseReady()) {
      if (this.db) {
        this.docRef = this.db.collection(FIRESTORE_COLLECTION).doc(cleanSlug);
      }
      // CHỈ khởi tạo RTDB ref (và WebSocket SDK) cho Admin/BTC hoặc fallback WS;
      // Khán giả & Caddie HTTP REST tuyệt đối không gọi rtdb.ref() để giữ 0 kết nối WebSocket!
      if (this._shouldUseRtdbWebSocket()) {
        this._ensureRtdbSocketOnline();
        this._ensureRtdbRefs();
      } else {
        this._releaseRtdbSocketIfIdle();
      }

      this._emitConnection({ connected: navigator.onLine !== false });

      const existingCache = this._peekLocalCache();
      if (existingCache) {
        this._deliverData(this._applyOfflineQueueOverlay(existingCache));
      }

      if (this._shouldConnectRtdbControl()) {
        this._startRtdbControlChannel();
      }
      if (this.clientContext.adminUnlocked || this.authStatus.isSystemAdmin) {
        this._loadAdminPinVaultIfUnlocked().catch(() => {});
        this._startRtdbPresenceWatch();
      }

      this._activateEngine(this.getEffectiveEngine());
      this.flushOfflineQueue();
      this.flushPendingAuditEvents?.().catch(() => {});
      return;
    }

    this.mode = "local";
    this.engine = "local";
    this._emitConnection({ connected: true });

    const localData = this.loadLocal();
    if (localData) {
      this._deliverData(localData, true);
    } else {
      this._emitNotFound(cleanSlug);
    }

    if (!this._storageEventBound) {
      this._storageEventBound = true;
      window.addEventListener("storage", (e) => {
        if (this.mode === "local" && e.key === this.getCacheStorageKey() && e.newValue) {
          this._deliverData(this.loadLocal());
        }
      });
    }
  },

  _peekLocalCache() {
    try {
      const raw = localStorage.getItem(this.getCacheStorageKey());
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return hasValidTournamentPayload(parsed) ? this.normalizeTournament(parsed) : null;
    } catch (e) {
      return null;
    }
  },

  setClientContext(partial) {
    const prevView = this.clientContext.view;
    const prevTv = this.clientContext.tvMode;
    const prevAdmin = this.clientContext.adminUnlocked;
    const prevEntityType = this.clientContext.caddieEntityType || "";
    const prevEntityId = this.clientContext.caddieEntityId || "";
    this.clientContext = { ...this.clientContext, ...partial };

    if (this.mode === "firebase" && this.tournamentSlug) {
      const needsWs = this._shouldUseRtdbWebSocket();
      if (needsWs) {
        this._ensureRtdbSocketOnline();
        this._ensureRtdbRefs();
      }

      if (this._shouldConnectRtdbControl()) {
        this._startRtdbControlChannel();
      } else {
        this._stopRtdbControlChannel();
      }

      if (!prevAdmin && this.clientContext.adminUnlocked) {
        this._loadAdminPinVaultIfUnlocked().catch(() => {});
      }

      if (this.clientContext.adminUnlocked || this.authStatus.isSystemAdmin) {
        this._startRtdbPresenceWatch();
      } else {
        this._stopRtdbPresenceWatch();
      }

      // Cập nhật lại role/entityId trong nút presence nếu chuyển giữa Caddie <-> Admin
      if (
        this._shouldConnectRtdbControl() &&
        (prevView !== this.clientContext.view ||
          prevAdmin !== this.clientContext.adminUnlocked ||
          prevEntityType !== (this.clientContext.caddieEntityType || "") ||
          prevEntityId !== (this.clientContext.caddieEntityId || ""))
      ) {
        this._writeRtdbPresenceSelf().catch(() => {});
      }

      const contextChanged =
        prevView !== this.clientContext.view ||
        prevTv !== this.clientContext.tvMode ||
        prevAdmin !== this.clientContext.adminUnlocked ||
        prevEntityType !== (this.clientContext.caddieEntityType || "") ||
        prevEntityId !== (this.clientContext.caddieEntityId || "");

      if (this.engine === "rtdb" && contextChanged) {
        this._refreshRtdbTransport();
      } else if (this.engine === "pocketbase" && contextChanged) {
        this._refreshPocketBaseTransport?.();
      } else if (this.engine === "firestore" && (prevView !== this.clientContext.view || prevTv !== this.clientContext.tvMode)) {
        this._refreshFirestoreTransport();
      }

      if (!needsWs) {
        this._releaseRtdbSocketIfIdle();
      }
    }
  },

  _teardownActiveTransport() {
    this._detachFirestoreListenersOnly();
    this._detachRtdbListenersOnly();
    this._detachPocketBaseListenersOnly?.();
    if (this._ecoPollTimer) {
      clearTimeout(this._ecoPollTimer);
      this._ecoPollTimer = null;
    }
    if (this._caddieRestPollTimer) {
      clearTimeout(this._caddieRestPollTimer);
      this._caddieRestPollTimer = null;
    }
    if (this._hiddenDetachTimer) {
      clearTimeout(this._hiddenDetachTimer);
      this._hiddenDetachTimer = null;
    }
    if (this._rtdbHiddenOfflineTimer) {
      clearTimeout(this._rtdbHiddenOfflineTimer);
      this._rtdbHiddenOfflineTimer = null;
    }
    this._caddieRestPausedByIdle = false;
  },

  _activateEngine(targetEngine) {
    if (targetEngine !== "firestore" && targetEngine !== "rtdb" && targetEngine !== "pocketbase") return;
    this._teardownActiveTransport();
    this.engine = targetEngine;
    this.mode = "firebase";
    this._ecoPausedByIdle = false;

    if (targetEngine === "pocketbase") {
      this._releaseRtdbSocketIfIdle();
      this._refreshPocketBaseTransport?.();
    } else if (targetEngine === "rtdb") {
      this._refreshRtdbTransport();
    } else {
      this._refreshFirestoreTransport();
    }
  },

  async _handleMissingRemoteTournament(checkedEngine) {
    const slugAtCheck = this.tournamentSlug;
    if (!slugAtCheck) return;

    try {
      if (checkedEngine === "firestore" && this.isRtdbConfigured()) {
        let val = null;
        if (this._isPublicRtdbViewer() || this._isCaddieRestMode() || !this.rtdbRef) {
          const baseUrl = this.getRtdbDatabaseUrl();
          if (baseUrl) {
            const resp = await fetch(
              `${baseUrl}/${encodeURIComponent(this.rtdbPath)}/tournaments/${encodeURIComponent(slugAtCheck)}.json`,
              { headers: { Accept: "application/json" } }
            );
            if (resp.ok) {
              this.stats.rtdbRestHits = (this.stats.rtdbRestHits || 0) + 1;
              this._bumpStats();
              val = await resp.json();
            }
          }
        } else if (this.rtdbRef) {
          const snap = await this.rtdbRef.get();
          val = snap.val();
        }
        if (this.tournamentSlug !== slugAtCheck) return;
        if (hasValidTournamentPayload(val)) {
          this.storageLayout = val.storageLayout || "legacy_v1";
          const normalized = this.normalizeTournament(val);
          this.writeLocal(normalized);
          this._deliverData(normalized, true);
          return;
        }
      } else if (checkedEngine === "rtdb" && this.docRef) {
        const ok = await this.fetchFirestoreOnce(true);
        if (ok && this._hasDeliveredOnce) return;
      }
    } catch (e) {}

    if (this.tournamentSlug === slugAtCheck && !this._hasDeliveredOnce) {
      this._emitNotFound(slugAtCheck);
    }
  },

  _checkEmbeddedEngineHint(settings) {
    if (!settings || this.rtdbControlOk || this.urlOverrideEngine || this.deviceOverrideEngine) return;
    const hintAt = Number(settings.engineUpdatedAt) || 0;
    if (hintAt <= this._lastControlUpdatedAt) return;

    this._lastControlUpdatedAt = hintAt;
    let changed = false;
    if ((settings.preferredEngine === "rtdb" || settings.preferredEngine === "firestore") && settings.preferredEngine !== this.globalEngine) {
      this.globalEngine = settings.preferredEngine;
      changed = true;
    }
    if ((settings.firestoreSyncMode === "eco" || settings.firestoreSyncMode === "realtime") && settings.firestoreSyncMode !== this.firestoreSyncMode) {
      this.firestoreSyncMode = settings.firestoreSyncMode;
      changed = true;
    }
    if (changed) {
      this._saveCachedEngineMeta();
      const nextEffective = this.getEffectiveEngine();
      if (nextEffective !== this.engine) {
        this._activateEngine(nextEffective);
      } else if (this.engine === "firestore") {
        this._refreshFirestoreTransport();
      }
    }
  }
};
