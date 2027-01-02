/**
 * Kênh truyền tải Firebase Realtime Database (RTDB):
 * - Khán giả: Zero-WebSocket HTTP (Cloudflare Edge Cache -> RTDB REST `.json`)
 * - Caddie: Zero-WebSocket HTTP REST (`caddie_rest` với `?auth=<idToken>` & `print=silent` = 0 kết nối WS!),
 *   tự động fallback sang nhánh hẹp (`caddie_narrow`) nếu không có Auth REST
 * - Admin: Realtime toàn giải + kênh Control + Presence (`onDisconnect` + TTL lọc phiên REST)
 */

import {
  CADDIE_REST_POLL_MS,
  CADDIE_REST_IDLE_POLL_MS,
  CADDIE_REST_DEEP_IDLE_PAUSE_MS,
  REST_PRESENCE_EXPIRE_MS,
  hasValidTournamentPayload
} from "./constants.js";
import { normalizeResultStatus } from "../audit-service.js";
import { estimatePayloadBytes } from "../engine-telemetry.js";
import { appScheduler } from "../lifecycle-scheduler.js";

const PRESENCE_HEARTBEAT_MS = 30 * 1000;
const PRESENCE_SESSION_STORAGE_KEY = "dragon_ls_presence_sid_v1";
const CADDIE_SETTINGS_REFRESH_MS = 60 * 1000;

function _perfNow() {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

export const syncRtdbMixin = {
  _isPublicRtdbViewer() {
    return Boolean(
      this.clientContext.view !== "caddie" &&
        this.clientContext.view !== "admin" &&
        !this.clientContext.adminUnlocked &&
        !this.authStatus.isSystemAdmin
    );
  },

  _shouldConnectRtdbControl() {
    // Khán giả không mở kênh Control/Presence; Admin dùng WebSocket, Caddie dùng HTTP REST (0 WS!)
    if (this.mode !== "firebase" || !this.isRtdbConfigured()) return false;
    if (this._isPublicRtdbViewer()) return false;
    return Boolean(this._isCaddieRestMode() || this.rtdbControlRef || this.rtdb);
  },


  _applyLockPatchMapToList(list, lockMap) {
    let dirty = false;
    if (!Array.isArray(list) || !lockMap || typeof lockMap !== "object") return false;
    list.forEach((item) => {
      const patch = lockMap[item.id];
      if (!patch || typeof patch !== "object") return;
      if (typeof patch.locked === "boolean" && Boolean(item.locked) !== patch.locked) {
        item.locked = patch.locked;
        dirty = true;
      }
      if (typeof patch.adminUnlockedOverride === "boolean" && Boolean(item.adminUnlockedOverride) !== patch.adminUnlockedOverride) {
        item.adminUnlockedOverride = patch.adminUnlockedOverride;
        dirty = true;
      }
      if (Object.prototype.hasOwnProperty.call(patch, "finishedAt")) {
        const nextFin = Number(patch.finishedAt) > 0 ? Number(patch.finishedAt) : null;
        if ((Number(item.finishedAt) || null) !== nextFin) {
          item.finishedAt = nextFin;
          dirty = true;
        }
      }
    });
    return dirty;
  },

  _applyRtdbControlPayload(val) {
    this.rtdbControlOk = true;
    this.lastRtdbError = "";
    if (!val || typeof val !== "object") return;

    const incomingAt = Number(val.updatedAt) || 0;
    let engineChanged = false;

    const shouldApplyEngine =
      incomingAt > 0 ? incomingAt >= this._lastControlUpdatedAt : this._lastControlUpdatedAt === 0;
    if (shouldApplyEngine) {
      if (incomingAt > 0) {
        this._lastControlUpdatedAt = incomingAt;
      }
      if ((val.activeEngine === "pocketbase" || val.activeEngine === "rtdb") && val.activeEngine !== this.globalEngine) {
        this.globalEngine = val.activeEngine;
        engineChanged = true;
      }
    }

    if (engineChanged) {
      this._saveCachedEngineMeta();
    }

    const incomingLockAt = Number(val.lockUpdatedAt) || 0;
    const lastLockAt = Number(this._lastLockControlAt) || 0;
    // Chỉ áp dụng bản vá khóa từ kênh `control` khi `lockUpdatedAt` THỰC SỰ mới hơn lần trước
    // (tránh lỗi poll caddie_rest mỗi 25s ghi đè ngược cờ `locked: true` mà Caddie vừa bấm khóa!)
    const isFreshLockControl = incomingLockAt > 0 ? incomingLockAt > lastLockAt : lastLockAt === 0;
    if (
      this._currentData &&
      isFreshLockControl &&
      (typeof val.scoringLocked === "boolean" || val.matchLocks || val.flightLocks || typeof val.resultStatus === "string")
    ) {
      this._lastLockControlAt = incomingLockAt > 0 ? incomingLockAt : 1;
      let lockDirty = false;
      const nextLocal = this._cloneCurrent();
      if (typeof val.scoringLocked === "boolean" && Boolean(nextLocal.settings.scoringLocked) !== val.scoringLocked) {
        nextLocal.settings.scoringLocked = val.scoringLocked;
        lockDirty = true;
      }
      if (typeof val.resultStatus === "string" && val.resultStatus.trim()) {
        const nextStatus = normalizeResultStatus(val.resultStatus, nextLocal.settings.resultStatus || "LIVE");
        if (nextLocal.settings.resultStatus !== nextStatus) {
          nextLocal.settings.resultStatus = nextStatus;
          lockDirty = true;
        }
      }
      if (this._applyLockPatchMapToList(nextLocal.matches, val.matchLocks)) lockDirty = true;
      if (this._applyLockPatchMapToList(nextLocal.flights, val.flightLocks)) lockDirty = true;

      if (lockDirty) {
        const saved = this.writeLocal(nextLocal);
        this._deliverData(saved, true);
      }
    }

    const nextEffective = this.getEffectiveEngine();
    if (nextEffective !== this.engine) {
      this._activateEngine(nextEffective);
    }
  },

  _startRtdbControlChannel() {
    // Caddie HTTP REST: không mở WebSocket Control/Offset, chỉ chạy REST Presence + poll control
    if (this._isCaddieRestMode()) {
      if (this.rtdbControlRef && this._rtdbControlHandler) {
        this.rtdbControlRef.off("value", this._rtdbControlHandler);
        this._rtdbControlHandler = null;
      }
      if (this.rtdbServerOffsetRef && this._rtdbOffsetHandler) {
        this.rtdbServerOffsetRef.off("value", this._rtdbOffsetHandler);
        this._rtdbOffsetHandler = null;
      }
      this._registerRtdbPresence();
      return;
    }

    if (!this.rtdbControlRef) {
      this._ensureRtdbRefs?.();
    }
    if (!this.rtdbControlRef || this._rtdbControlHandler) return;

    if (this.rtdbServerOffsetRef && !this._rtdbOffsetHandler) {
      this._rtdbOffsetHandler = (snap) => {
        const offset = Number(snap?.val());
        if (Number.isFinite(offset)) {
          this._serverTimeOffsetMs = offset;
        }
      };
      this.rtdbServerOffsetRef.on("value", this._rtdbOffsetHandler);
    }

    this._rtdbControlHandler = (snap) => {
      const val = snap && typeof snap.val === "function" ? snap.val() : null;
      this._applyRtdbControlPayload(val);
    };

    this.rtdbControlRef.on("value", this._rtdbControlHandler, (err) => {
      this.rtdbControlOk = false;
      this.lastRtdbError = err?.code || err?.message || "RTDB_CONTROL_BLOCKED";
    });

    this._registerRtdbPresence();
  },

  _stopRtdbControlChannel({ keepalive = false } = {}) {
    this._unregisterRtdbPresence({ keepalive });
    if (this.rtdbControlRef && this._rtdbControlHandler) {
      this.rtdbControlRef.off("value", this._rtdbControlHandler);
      this._rtdbControlHandler = null;
    }
    if (this.rtdbServerOffsetRef && this._rtdbOffsetHandler) {
      this.rtdbServerOffsetRef.off("value", this._rtdbOffsetHandler);
      this._rtdbOffsetHandler = null;
    }
    this.rtdbControlOk = false;
  },

  _getPresenceSessionId() {
    if (!this._rtdbPresenceSessionId) {
      // Tái sử dụng sessionId theo từng tab qua sessionStorage để F5 reload không tạo phiên bóng (ghost session)!
      try {
        if (typeof sessionStorage !== "undefined") {
          const saved = String(sessionStorage.getItem(PRESENCE_SESSION_STORAGE_KEY) || "").trim();
          if (saved && /^tab_[a-z0-9_]{6,40}$/i.test(saved)) {
            this._rtdbPresenceSessionId = saved;
            return saved;
          }
        }
      } catch (e) {}

      this._rtdbPresenceSessionId = `tab_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
      try {
        if (typeof sessionStorage !== "undefined") {
          sessionStorage.setItem(PRESENCE_SESSION_STORAGE_KEY, this._rtdbPresenceSessionId);
        }
      } catch (e) {}
    }
    return this._rtdbPresenceSessionId;
  },

  _emitPresence() {
    if (typeof this.onPresenceChange === "function") {
      try {
        this.onPresenceChange({
          ...this.presenceStats,
          sessions: Array.isArray(this.presenceStats?.sessions)
            ? [...this.presenceStats.sessions]
            : []
        });
      } catch (e) {}
    }
  },

  _buildPresenceQueueTelemetry() {
    let pendingQueueCount = 0;
    const pendingByEntity = {};
    let rejectedCount = 0;
    try {
      const q = this._readOfflineQueue(this.tournamentSlug);
      if (Array.isArray(q)) {
        pendingQueueCount = q.length;
        for (const op of q) {
          const eid = String(op?.flightId || op?.matchId || "").trim();
          if (eid) {
            pendingByEntity[eid] = (pendingByEntity[eid] || 0) + 1;
          }
        }
      }
    } catch (e) {}
    try {
      const rej = this.getRejectedOfflineMutations(this.tournamentSlug);
      if (Array.isArray(rej)) {
        rejectedCount = rej.length;
      }
    } catch (e) {}
    return { pendingQueueCount, pendingByEntity, rejectedCount };
  },

  _schedulePresenceTelemetrySync(delayMs = 800) {
    if (
      this.mode !== "firebase" ||
      (!this._rtdbPresenceSelfRef && !this._rtdbPresenceRestPath) ||
      this._isPublicRtdbViewer()
    ) {
      return;
    }
    this._rtdbPresenceSyncTimer = (this._scheduler || appScheduler).scheduleTimeout(
      "rtdb:presence-sync",
      () => {
        this._rtdbPresenceSyncTimer = null;
        this._writeRtdbPresenceSelf().catch(() => {});
      },
      delayMs,
      { group: "presence" }
    );
  },

  _startRtdbPresenceHeartbeat() {
    this._stopRtdbPresenceHeartbeat();
    if (
      this.mode !== "firebase" ||
      (!this._rtdbPresenceSelfRef && !this._rtdbPresenceRestPath && !this._isCaddieRestMode()) ||
      this._isPublicRtdbViewer()
    ) {
      return;
    }
    this._rtdbPresenceHeartbeatTimer = (this._scheduler || appScheduler).scheduleInterval(
      "rtdb:presence-heartbeat",
      () => {
        if (typeof document !== "undefined" && document.hidden) return;
        if (typeof navigator !== "undefined" && navigator.onLine === false) return;
        this._writeRtdbPresenceSelf().catch(() => {});
      },
      PRESENCE_HEARTBEAT_MS,
      { group: "presence", pauseWhenHidden: true }
    );
  },

  _stopRtdbPresenceHeartbeat() {
    const scheduler = this._scheduler || appScheduler;
    scheduler.cancel("rtdb:presence-heartbeat");
    scheduler.cancel("rtdb:presence-sync");
    this._rtdbPresenceHeartbeatTimer = null;
    this._rtdbPresenceSyncTimer = null;
  },

  async _writeRtdbPresenceSelf() {
    if (this.mode !== "firebase" || !this.tournamentSlug || this._isPublicRtdbViewer()) {
      return;
    }
    const uid = this.auth?.currentUser?.uid || this.authStatus?.uid || "";
    if (!uid) return;

    const sessionId = this._getPresenceSessionId();
    const isAdmin = Boolean(this.clientContext.adminUnlocked || this.authStatus.isSystemAdmin);
    const useRest = !isAdmin && this._isCaddieRestMode();
    const { pendingQueueCount, pendingByEntity, rejectedCount } = this._buildPresenceQueueTelemetry();
    const payload = {
      uid,
      role: isAdmin ? "admin" : "caddie",
      view: String(this.clientContext.view || ""),
      entityType: isAdmin ? "" : String(this.clientContext.caddieEntityType || ""),
      entityId: isAdmin ? "" : String(this.clientContext.caddieEntityId || ""),
      engine: String(this.engine || ""),
      transport: useRest ? "caddie_rest" : "ws",
      pendingQueueCount,
      pendingByEntity,
      rejectedCount,
      lastSyncAt: Number(this.stats?.lastSyncAt) || 0,
      ts: this.nowServer()
    };

    const presencePath = `${this.rtdbPath}/presence/${this.tournamentSlug}/${sessionId}`;

    if (useRest) {
      this._rtdbPresenceRestPath = presencePath;
      try {
        await this._rtdbRestPut(presencePath, payload, {
          requireAuth: true,
          silent: true,
          timeoutMs: 6000
        });
      } catch (e) {
        // Bỏ qua im lặng nếu Rules cũ chưa có nhánh `presence` hoặc mạng tạm chập chờn
      }
      return;
    }

    if (!this.rtdb) return;
    const selfRef = this.rtdb.ref(presencePath);
    this._rtdbPresenceSelfRef = selfRef;

    try {
      if (typeof selfRef.onDisconnect === "function") {
        await selfRef.onDisconnect().remove();
      }
      await selfRef.set(payload);
    } catch (e) {
      // Bỏ qua im lặng nếu Rules cũ chưa có nhánh `presence`
    }
  },

  _registerRtdbPresence() {
    if (this.mode !== "firebase" || !this.tournamentSlug || this._isPublicRtdbViewer()) {
      return;
    }
    if (this._isCaddieRestMode()) {
      if (this.rtdbConnectedRef && this._rtdbPresenceConnHandler) {
        this.rtdbConnectedRef.off("value", this._rtdbPresenceConnHandler);
        this._rtdbPresenceConnHandler = null;
      }
      this._rtdbPresenceRestPath = `${this.rtdbPath}/presence/${this.tournamentSlug}/${this._getPresenceSessionId()}`;
      this._writeRtdbPresenceSelf().catch(() => {});
      this._startRtdbPresenceHeartbeat();
      return;
    }
    if (!this.rtdb) return;
    if (this.rtdbConnectedRef && !this._rtdbPresenceConnHandler) {
      this._rtdbPresenceConnHandler = (snap) => {
        if (snap && snap.val() === true) {
          this._writeRtdbPresenceSelf().catch(() => {});
          this._startRtdbPresenceHeartbeat();
        }
      };
      this.rtdbConnectedRef.on("value", this._rtdbPresenceConnHandler);
    } else {
      this._writeRtdbPresenceSelf().catch(() => {});
      this._startRtdbPresenceHeartbeat();
    }
  },

  _unregisterRtdbPresence({ keepalive = false } = {}) {
    this._stopRtdbPresenceHeartbeat();
    if (this.rtdbConnectedRef && this._rtdbPresenceConnHandler) {
      this.rtdbConnectedRef.off("value", this._rtdbPresenceConnHandler);
      this._rtdbPresenceConnHandler = null;
    }
    if (this._rtdbPresenceRestPath) {
      const restPath = this._rtdbPresenceRestPath;
      this._rtdbPresenceRestPath = "";
      if (keepalive) {
        this._fireKeepaliveRtdbRestDelete?.(restPath);
      } else {
        this._rtdbRestDelete?.(restPath, { requireAuth: true, silent: true, keepalive: true }).catch(() => {});
      }
    }
    if (this._rtdbPresenceSelfRef) {
      const refToClean = this._rtdbPresenceSelfRef;
      this._rtdbPresenceSelfRef = null;
      try {
        if (typeof refToClean.onDisconnect === "function") {
          Promise.resolve(refToClean.onDisconnect().cancel()).catch(() => {});
        }
        Promise.resolve(refToClean.remove()).catch(() => {});
      } catch (e) {}
    }
  },

  _recomputePresenceStatsFromRaw(val) {
    const now = this.nowServer();
    let total = 0;
    let caddie = 0;
    let admin = 0;
    let wsTotal = 0;
    let wsCaddie = 0;
    let wsAdmin = 0;
    let restCaddie = 0;
    const sessions = [];
    if (!this._lastSeenPresenceByEntity) {
      this._lastSeenPresenceByEntity = {};
    }
    if (val && typeof val === "object") {
      Object.entries(val).forEach(([sessionId, entry]) => {
        if (!entry || typeof entry !== "object") return;
        const role = entry.role === "admin" ? "admin" : "caddie";
        const entityId = String(entry.entityId || "");
        const entityType = String(entry.entityType || "");
        const view = String(entry.view || "");
        const transport = String(entry.transport || "ws");
        const isRestTransport = transport === "caddie_rest" || transport === "rest";
        const pendingQueueCount = Math.max(0, Number(entry.pendingQueueCount) || 0);
        const pendingByEntity =
          entry.pendingByEntity && typeof entry.pendingByEntity === "object"
            ? entry.pendingByEntity
            : {};
        const rejectedCount = Math.max(0, Number(entry.rejectedCount) || 0);
        const lastSyncAt = Number(entry.lastSyncAt) || 0;
        const ts = Number(entry.ts) || 0;

        // Phiên Caddie HTTP REST không có onDisconnect: tự động coi là Offline nếu quá hạn TTL (3 phút)
        if (isRestTransport && ts > 0 && now - ts > REST_PRESENCE_EXPIRE_MS) {
          if (role === "caddie" && entityId) {
            const prevSeen = this._lastSeenPresenceByEntity[entityId];
            if (!prevSeen || (ts >= (Number(prevSeen.lastSeenAt) || 0))) {
              this._lastSeenPresenceByEntity[entityId] = {
                uid: String(entry.uid || ""),
                sessionId,
                entityType,
                entityId,
                view,
                transport,
                lastSeenAt: ts,
                lastSyncAt,
                pendingQueueCount,
                rejectedCount
              };
            }
          }
          return;
        }

        total++;
        if (role === "admin") admin++;
        else caddie++;

        if (isRestTransport) {
          if (role !== "admin") restCaddie++;
        } else {
          wsTotal++;
          if (role === "admin") wsAdmin++;
          else wsCaddie++;
        }

        const normalizedSession = {
          sessionId,
          uid: String(entry.uid || ""),
          role,
          view,
          transport,
          entityType,
          entityId,
          engine: String(entry.engine || ""),
          pendingQueueCount,
          pendingByEntity,
          rejectedCount,
          lastSyncAt,
          ts
        };
        sessions.push(normalizedSession);

        if (role === "caddie" && entityId) {
          this._lastSeenPresenceByEntity[entityId] = {
            uid: normalizedSession.uid,
            sessionId,
            entityType,
            entityId,
            view,
            transport,
            lastSeenAt: ts || Date.now(),
            lastSyncAt,
            pendingQueueCount,
            rejectedCount
          };
        }
      });
    }
    const prevPeakTotal = Math.max(0, Number(this.presenceStats?.peakTotal) || 0);
    const prevPeakWsTotal = Math.max(0, Number(this.presenceStats?.peakWsTotal) || 0);
    const isNewPeak = total > prevPeakTotal;
    const isNewWsPeak = wsTotal > prevPeakWsTotal;
    this.presenceStats = {
      supported: true,
      total,
      caddie,
      admin,
      wsTotal,
      wsCaddie,
      wsAdmin,
      restCaddie,
      peakTotal: Math.max(prevPeakTotal, total),
      peakCaddie: Math.max(Number(this.presenceStats?.peakCaddie) || 0, caddie),
      peakAdmin: Math.max(Number(this.presenceStats?.peakAdmin) || 0, admin),
      peakWsTotal: Math.max(prevPeakWsTotal, wsTotal),
      peakWsAt: isNewWsPeak ? Date.now() : Number(this.presenceStats?.peakWsAt) || (wsTotal > 0 ? Date.now() : 0),
      peakAt: isNewPeak ? Date.now() : Number(this.presenceStats?.peakAt) || (total > 0 ? Date.now() : 0),
      updatedAt: Date.now(),
      sessions
    };
    this._emitPresence();
  },

  _startRtdbPresenceWatch() {
    if (
      this.mode !== "firebase" ||
      !this.rtdb ||
      !this.tournamentSlug ||
      (!this.clientContext.adminUnlocked && !this.authStatus.isSystemAdmin)
    ) {
      return;
    }
    if (this._rtdbPresenceWatchRef && this._rtdbPresenceWatchHandler) {
      return;
    }

    const watchRef = this.rtdb.ref(`${this.rtdbPath}/presence/${this.tournamentSlug}`);
    this._rtdbPresenceWatchRef = watchRef;
    this._rtdbPresenceWatchHandler = (snap) => {
      const val = snap && typeof snap.val === "function" ? snap.val() : null;
      this._lastRtdbPresenceRaw = val;
      this._recomputePresenceStatsFromRaw(val);
    };

    watchRef.on("value", this._rtdbPresenceWatchHandler, () => {
      this._lastRtdbPresenceRaw = null;
      this.presenceStats = {
        supported: false,
        total: 0,
        caddie: 0,
        admin: 0,
        wsTotal: 0,
        wsCaddie: 0,
        wsAdmin: 0,
        restCaddie: 0,
        peakTotal: Number(this.presenceStats?.peakTotal) || 0,
        peakCaddie: Number(this.presenceStats?.peakCaddie) || 0,
        peakAdmin: Number(this.presenceStats?.peakAdmin) || 0,
        peakWsTotal: Number(this.presenceStats?.peakWsTotal) || 0,
        peakWsAt: Number(this.presenceStats?.peakWsAt) || 0,
        peakAt: Number(this.presenceStats?.peakAt) || 0,
        updatedAt: Date.now(),
        sessions: []
      };
      this._emitPresence();
    });

    this._rtdbPresenceExpiryTimer = (this._scheduler || appScheduler).scheduleInterval(
      "rtdb:presence-expiry",
      () => {
        if (this._lastRtdbPresenceRaw && typeof this._lastRtdbPresenceRaw === "object") {
          this._recomputePresenceStatsFromRaw(this._lastRtdbPresenceRaw);
        }
      },
      PRESENCE_HEARTBEAT_MS,
      { group: "presence", pauseWhenHidden: true }
    );
  },

  _stopRtdbPresenceWatch() {
    (this._scheduler || appScheduler).cancel("rtdb:presence-expiry");
    this._rtdbPresenceExpiryTimer = null;
    this._lastRtdbPresenceRaw = null;
    if (this._rtdbPresenceWatchRef && this._rtdbPresenceWatchHandler) {
      this._rtdbPresenceWatchRef.off("value", this._rtdbPresenceWatchHandler);
    }
    this._rtdbPresenceWatchRef = null;
    this._rtdbPresenceWatchHandler = null;
  },


  _detachRtdbListenersOnly() {
    if (this.rtdbRef && this._rtdbValueHandler) {
      this.rtdbRef.off?.("value", this._rtdbValueHandler);
      this._rtdbValueHandler = null;
    }
    if (this._rtdbEntityRef && this._rtdbEntityHandler) {
      this._rtdbEntityRef.off?.("value", this._rtdbEntityHandler);
      this._rtdbEntityHandler = null;
    }
    this._rtdbEntityRef = null;
    if (this._rtdbSettingsRef && this._rtdbSettingsHandler) {
      this._rtdbSettingsRef.off?.("value", this._rtdbSettingsHandler);
      this._rtdbSettingsHandler = null;
    }
    this._rtdbSettingsRef = null;
    if (this._rtdbPrivateMatchesRef && this._rtdbPrivateMatchesHandler) {
      this._rtdbPrivateMatchesRef.off?.("value", this._rtdbPrivateMatchesHandler);
      this._rtdbPrivateMatchesHandler = null;
    }
    this._rtdbPrivateMatchesRef = null;
    this._rtdbPrivateMatchesCache = null;
    this._rtdbPrivateMatchesLoaded = false;
    this._lastRtdbPublicRaw = null;
    if (this.rtdbConnectedRef && this._rtdbConnHandler) {
      this.rtdbConnectedRef.off?.("value", this._rtdbConnHandler);
      this._rtdbConnHandler = null;
    }
    this._rtdbTransportMode = "";
    this._rtdbNarrowTargetKey = "";
  },

  _attachRtdbPrivateMatchesWatch() {
    if (
      !this.rtdb ||
      !this.tournamentSlug ||
      (!this.clientContext.adminUnlocked && !this.authStatus.isSystemAdmin)
    ) {
      return;
    }
    if (this._rtdbPrivateMatchesRef && this._rtdbPrivateMatchesHandler) {
      return;
    }
    const privRef = this.rtdb.ref(`${this.rtdbPath}/private_matches/${this.tournamentSlug}`);
    this._rtdbPrivateMatchesRef = privRef;
    this._rtdbPrivateMatchesHandler = (snap) => {
      const val = snap && typeof snap.val === "function" ? snap.val() : null;
      this._rtdbPrivateMatchesCache = val && typeof val === "object" ? val : null;
      this._rtdbPrivateMatchesLoaded = true;
      if (this._lastRtdbPublicRaw && this._shouldHideMatchPlayLaterDays?.(this._lastRtdbPublicRaw.settings)) {
        const merged =
          this._mergePrivateMatchesIntoRaw?.(this._lastRtdbPublicRaw, this._rtdbPrivateMatchesCache) ||
          this._lastRtdbPublicRaw;
        const normalized = this._guardAgainstStaleSnapshot(this.normalizeTournament(merged), {
          forceAccept: false
        });
        this._serverConfirmedData = normalized;
        const withQueue = this._applyOfflineQueueOverlay(
          this._cloneForOfflineOverlay ? this._cloneForOfflineOverlay(normalized) : normalized
        );
        const delivered = this._deliverData(withQueue);
        if (delivered) {
          this.writeLocalDebounced(withQueue, { alreadyNormalized: true, reason: "rtdb_private_matches" });
        }
      }
    };
    privRef.on?.("value", this._rtdbPrivateMatchesHandler, () => {
      this._rtdbPrivateMatchesLoaded = true;
    });
  },


  _attachRtdbConnectionIndicator() {
    if (!this.rtdbConnectedRef || this._rtdbConnHandler) return;
    this._rtdbConnHandler = (snap) => {
      const isConn = Boolean(snap && snap.val());
      if (this.engine === "rtdb") {
        this._emitConnection({ connected: isConn || navigator.onLine !== false });
      }
    };
    this.rtdbConnectedRef.on("value", this._rtdbConnHandler);
  },

  _applyNarrowRtdbEntityUpdate(subName, entityId, rawEntity, forceAccept = false) {
    if (rawEntity && typeof rawEntity === "object") {
      this.stats.rtdbBytesRead = (this.stats.rtdbBytesRead || 0) + estimatePayloadBytes(rawEntity);
      this._bumpStats();
    }
    const base = this._serverConfirmedData || this._currentData || this.loadLocal();
    if (!base) return;

    const kind = subName === "matches" ? "match" : "flight";
    const isDeleted = !rawEntity || typeof rawEntity !== "object";
    const patched = this.patchTournamentEntity(
      base,
      kind,
      entityId,
      isDeleted ? null : { id: entityId, ...rawEntity },
      { deleted: isDeleted }
    );

    const normalized = this._guardAgainstStaleSnapshot(patched, {
      forceAccept: Boolean(forceAccept)
    });
    this._serverConfirmedData = normalized;
    const withQueue = this._applyOfflineQueueOverlay(
      this._cloneForOfflineOverlay ? this._cloneForOfflineOverlay(normalized) : normalized
    );
    this.writeLocalDebounced(withQueue, { alreadyNormalized: true, reason: "rtdb_narrow_entity" });
    this._deliverData(withQueue);
    this._recordEngineSuccess?.("rtdb");
  },

  _applyNarrowRtdbSettingsUpdate(rawSettings) {
    if (!rawSettings || typeof rawSettings !== "object") return;
    const base = this._serverConfirmedData || this._currentData || this.loadLocal();
    if (!base) return;

    // Firebase RTDB lược bỏ các key null khỏi snapshot; khi `manualPrizes` bị xóa hết trên server
    // thì field này không có trong `rawSettings`, nên cần ép `{}` để xóa sạch bản ghi cũ ở local.
    const settingsPatch = Object.prototype.hasOwnProperty.call(rawSettings, "manualPrizes")
      ? rawSettings
      : { ...rawSettings, manualPrizes: {} };

    const normalized = this.patchTournamentSettings(base, settingsPatch);
    this._serverConfirmedData = normalized;
    this._checkEmbeddedEngineHint(normalized.settings);
    const withQueue = this._applyOfflineQueueOverlay(
      this._cloneForOfflineOverlay ? this._cloneForOfflineOverlay(normalized) : normalized
    );
    this.writeLocalDebounced(withQueue, { alreadyNormalized: true, reason: "rtdb_narrow_settings" });
    this._deliverData(withQueue);
  },

  _scheduleNextCaddieRestPoll() {
    const scheduler = this._scheduler || appScheduler;
    scheduler.cancel("rtdb:caddie-rest-poll");
    this._caddieRestPollTimer = null;
    if (this.mode !== "firebase" || this.engine !== "rtdb" || this._rtdbTransportMode !== "caddie_rest") {
      return;
    }
    if (typeof document !== "undefined" && document.hidden) return;

    const idleMs = Date.now() - (Number(this._lastUserActivityAt) || Date.now());
    if (idleMs >= CADDIE_REST_DEEP_IDLE_PAUSE_MS) {
      this._caddieRestPausedByIdle = true;
      return;
    }

    const interval = idleMs >= 3 * 60 * 1000 ? CADDIE_REST_IDLE_POLL_MS : CADDIE_REST_POLL_MS;
    scheduler.scheduleTimeout(
      "rtdb:caddie-rest-poll",
      async () => {
        this._caddieRestPollTimer = null;
        if (typeof document !== "undefined" && document.hidden) return;
        if (this._rtdbTransportMode !== "caddie_rest") return;
        await this.fetchCaddieRestOnce(false);
        this._scheduleNextCaddieRestPoll();
      },
      interval,
      { group: "sync", pauseWhenHidden: true }
    );
    this._caddieRestPollTimer = scheduler.getHandle("rtdb:caddie-rest-poll");
  },

  async fetchCaddieRestOnce(isManual = false) {
    if (!this.tournamentSlug || this._rtdbTransportMode !== "caddie_rest") return false;
    if (this._fetchingCaddieRestPromise) return this._fetchingCaddieRestPromise;

    const cType = this.clientContext.caddieEntityType;
    const cId = this.clientContext.caddieEntityId;
    if ((cType !== "flight" && cType !== "match") || !cId) {
      return this.fetchRtdbRestOnce(isManual);
    }

    const subName = cType === "flight" ? "flights" : "matches";
    const slugAtFetch = this.tournamentSlug;
    const genAtFetch = this._connectionGen || 0;

    const activePromise = (async () => {
      const t0 = _perfNow();
      try {
        const now = Date.now();
        const shouldFetchSettings =
          Boolean(isManual) ||
          !this._caddieRestLastSettingsSyncAt ||
          now - this._caddieRestLastSettingsSyncAt >= CADDIE_SETTINGS_REFRESH_MS;

        const entityPath = `${this.rtdbPath}/tournaments/${slugAtFetch}/${subName}/${cId}`;
        const controlPath = `${this.rtdbPath}/control/${slugAtFetch}`;
        const settingsPath = `${this.rtdbPath}/tournaments/${slugAtFetch}/settings`;

        const [entityVal, controlVal, settingsVal] = await Promise.all([
          this._rtdbRestGet(entityPath, { requireAuth: false, timeoutMs: 8000 }),
          this._rtdbRestGet(controlPath, { requireAuth: true, ensureAnonymous: false, timeoutMs: 6000 }).catch(() => null),
          shouldFetchSettings
            ? this._rtdbRestGet(settingsPath, { requireAuth: false, timeoutMs: 6000 }).catch(() => null)
            : Promise.resolve(null)
        ]);

        const latencyMs = Math.max(0, Math.round((_perfNow() - t0) * 10) / 10);
        if (
          this.tournamentSlug !== slugAtFetch ||
          (this._connectionGen || 0) !== genAtFetch ||
          this._rtdbTransportMode !== "caddie_rest"
        ) {
          return false;
        }

        const tsNow = Date.now();
        this.lastRtdbError = "";
        this._lastCaddieRestFetchAt = tsNow;
        this.stats.lastSyncAt = tsNow;
        this.recordFetchTelemetry?.({
          latencyMs,
          engine: "rtdb",
          transport: "caddie_rest",
          ok: true,
          now: tsNow
        });
        this._bumpStats();
        this._emitConnection({ connected: true, error: "" });

        if (settingsVal && typeof settingsVal === "object") {
          this._caddieRestLastSettingsSyncAt = tsNow;
          this._applyNarrowRtdbSettingsUpdate(settingsVal);
        }

        this._applyNarrowRtdbEntityUpdate(subName, cId, entityVal, isManual);

        if (controlVal && typeof controlVal === "object") {
          this._applyRtdbControlPayload(controlVal);
        }
        this._recordEngineSuccess?.("rtdb");
        return true;
      } catch (err) {
        if (
          this.tournamentSlug !== slugAtFetch ||
          (this._connectionGen || 0) !== genAtFetch ||
          this._rtdbTransportMode !== "caddie_rest"
        ) {
          return false;
        }
        const latencyMs = Math.max(0, Math.round((_perfNow() - t0) * 10) / 10);
        const code = err?.rtdbRestCode || err?.code || err?.message || "RTDB_REST_ERROR";
        this.lastRtdbError = code;
        this.recordFetchTelemetry?.({
          latencyMs,
          engine: "rtdb",
          transport: "caddie_rest",
          ok: false
        });
        if (this._isRtdbFailoverError?.(err || code)) {
          const failRes = await this._reportEngineFailure?.("rtdb", err, String(code));
          if ((this._connectionGen || 0) !== genAtFetch || failRes?.failedOver) return false;
        }
        this._emitConnection({ connected: navigator.onLine !== false, error: code });
        return false;
      } finally {
        if (this._fetchingCaddieRestPromise === activePromise) {
          this._fetchingCaddieRestPromise = null;
        }
      }
    })();

    this._fetchingCaddieRestPromise = activePromise;
    return activePromise;
  },

  _attachRtdbCaddieRest(entityType, entityId) {
    if (!entityId) return;
    const subName = entityType === "flight" ? "flights" : "matches";
    const targetKey = `${subName}/${entityId}`;

    this._detachRtdbListenersOnly();
    const scheduler = this._scheduler || appScheduler;
    scheduler.cancel("sync:eco-poll");
    scheduler.cancel("rtdb:caddie-rest-poll");
    this._ecoPollTimer = null;
    this._caddieRestPollTimer = null;

    this._rtdbTransportMode = "caddie_rest";
    this._rtdbNarrowTargetKey = targetKey;
    this._caddieRestPausedByIdle = false;
    this._caddieRestLastSettingsSyncAt = 0;
    this._releaseRtdbSocketIfIdle?.();
    this._emitConnection({ connected: navigator.onLine !== false, error: "" });

    if (typeof document === "undefined" || !document.hidden) {
      this.fetchCaddieRestOnce(false);
      this._scheduleNextCaddieRestPoll();
    }
  },

  _pauseRtdbSocketWhileHidden({ fromPageHide = false } = {}) {
    if (this.mode !== "firebase" || !this.rtdb || typeof this.rtdb.goOffline !== "function") {
      return false;
    }
    if (!this.rtdb.isSocketActive?.()) return false;
    // Không ngắt khi đang có điểm trong offline queue cần gửi
    if (typeof this.getOfflineQueueCount === "function" && this.getOfflineQueueCount() > 0) {
      return false;
    }
    this._stopRtdbPresenceHeartbeat();
    this._rtdbSocketOfflineByIdle = !fromPageHide;
    return this.rtdb.goOffline();
  },

  _resumeRtdbSocketFromHidden() {
    if (this.mode !== "firebase" || !this.tournamentSlug) return false;
    if (!this._shouldUseRtdbWebSocket?.()) return false;
    this._rtdbSocketOfflineByIdle = false;
    if (this.rtdb && typeof this.rtdb.goOnline === "function") {
      this.rtdb.goOnline();
    }
    if (this._shouldConnectRtdbControl()) {
      this._writeRtdbPresenceSelf().catch(() => {});
      this._startRtdbPresenceHeartbeat();
    }
    return true;
  },

  _attachRtdbCaddieNarrow(entityType, entityId) {
    if (!this.rtdbRef) {
      this._ensureRtdbRefs?.();
    }
    if (!this.rtdbRef || !entityId) return;
    const subName = entityType === "flight" ? "flights" : "matches";
    const targetKey = `${subName}/${entityId}`;

    this._detachRtdbListenersOnly();
    const scheduler = this._scheduler || appScheduler;
    scheduler.cancel("sync:eco-poll");
    scheduler.cancel("rtdb:caddie-rest-poll");
    this._ecoPollTimer = null;
    this._caddieRestPollTimer = null;

    this._rtdbTransportMode = "caddie_narrow";
    this._rtdbNarrowTargetKey = targetKey;
    this._attachRtdbConnectionIndicator();

    // Chỉ lắng nghe đúng nhánh Flight/Trận của Caddie (-95% băng thông tải xuống trên RTDB!)
    this._rtdbEntityRef = this.rtdbRef.child(targetKey);
    this._rtdbEntityHandler = (snap) => {
      this.stats.rtdbEvents++;
      this.stats.lastSyncAt = Date.now();
      this.lastRtdbError = "";
      this._bumpStats();
      this._emitConnection({ connected: true, error: "" });
      this._applyNarrowRtdbEntityUpdate(subName, entityId, snap.val());
    };
    this._rtdbEntityRef.on("value", this._rtdbEntityHandler, async (err) => {
      const code = err?.code || err?.message || "PERMISSION_DENIED";
      this.lastRtdbError = code;
      if (this._isRtdbFailoverError?.(err || code)) {
        const failRes = await this._reportEngineFailure?.("rtdb", err, String(code), { immediate: true });
        if (failRes?.failedOver) return;
      }
      this._emitConnection({ connected: false, error: code });
    });

    // Lắng nghe thêm nhánh `settings` (nhỏ ~2KB) để nhận tức thì cờ khóa giải / cấu hình đổi
    this._rtdbSettingsRef = this.rtdbRef.child("settings");
    this._rtdbSettingsHandler = (snap) => {
      const rawSettings = snap.val();
      if (!rawSettings || typeof rawSettings !== "object") return;
      this.stats.rtdbBytesRead = (this.stats.rtdbBytesRead || 0) + estimatePayloadBytes(rawSettings);
      this._bumpStats();
      this._applyNarrowRtdbSettingsUpdate(rawSettings);
    };
    this._rtdbSettingsRef.on("value", this._rtdbSettingsHandler, () => {});
    this._emitConnection({ connected: navigator.onLine !== false, error: "" });
  },

  _attachRtdbFullRealtime() {
    if (!this.rtdbRef) {
      this._ensureRtdbRefs?.();
    }
    if (!this.rtdbRef) return;
    this._detachRtdbListenersOnly();
    const scheduler = this._scheduler || appScheduler;
    scheduler.cancel("sync:eco-poll");
    scheduler.cancel("rtdb:caddie-rest-poll");
    this._ecoPollTimer = null;
    this._caddieRestPollTimer = null;

    this._rtdbTransportMode = "full_realtime";
    this._rtdbNarrowTargetKey = "";
    this._attachRtdbConnectionIndicator();
    if (this.clientContext.adminUnlocked || this.authStatus.isSystemAdmin) {
      this._attachRtdbPrivateMatchesWatch();
    }

    const genAtAttach = this._connectionGen || 0;
    this._rtdbValueHandler = async (snap) => {
      this.stats.rtdbEvents++;
      this.stats.lastSyncAt = Date.now();
      this.lastRtdbError = "";
      this._bumpStats();

      let raw = snap.val();
      if (!hasValidTournamentPayload(raw)) {
        this._emitConnection({ connected: navigator.onLine !== false, error: "" });
        if (!this._hasDeliveredOnce) {
          this._handleMissingRemoteTournament("rtdb", genAtAttach);
        }
        return;
      }

      if (
        (this.clientContext.adminUnlocked || this.authStatus.isSystemAdmin) &&
        this._shouldHideMatchPlayLaterDays?.(raw.settings)
      ) {
        this._lastRtdbPublicRaw = raw;
        if (!this._rtdbPrivateMatchesRef) {
          this._attachRtdbPrivateMatchesWatch();
        }
        if (!this._rtdbPrivateMatchesLoaded && this._rtdbPrivateMatchesRef?.get) {
          try {
            const privSnap = await this._rtdbPrivateMatchesRef.get();
            if ((this._connectionGen || 0) !== genAtAttach) return;
            const privVal = privSnap && typeof privSnap.val === "function" ? privSnap.val() : null;
            this._rtdbPrivateMatchesCache = privVal && typeof privVal === "object" ? privVal : null;
            this._rtdbPrivateMatchesLoaded = true;
          } catch (_) {}
        }
        raw = this._mergePrivateMatchesIntoRaw?.(raw, this._rtdbPrivateMatchesCache) || raw;
      }

      this.storageLayout = raw.storageLayout || "legacy_v1";
      this.stats.rtdbBytesRead = (this.stats.rtdbBytesRead || 0) + estimatePayloadBytes(raw);
      this._bumpStats();
      this._emitConnection({ connected: true, error: "" });
      const normalized = this._guardAgainstStaleSnapshot(this.normalizeTournament(raw), {
        forceAccept: false
      });
      this._serverConfirmedData = normalized;
      this._checkEmbeddedEngineHint(normalized.settings);
      const withQueue = this._applyOfflineQueueOverlay(
        this._cloneForOfflineOverlay ? this._cloneForOfflineOverlay(normalized) : normalized
      );
      if (!this._hasDeliveredOnce || !this._lastPersistedSlug) {
        this.writeLocal(withQueue, { alreadyNormalized: true, immediate: true });
        this._deliverData(withQueue);
      } else {
        const delivered = this._deliverData(withQueue);
        if (delivered) {
          this.writeLocalDebounced(withQueue, { alreadyNormalized: true, reason: "rtdb_full_realtime" });
        } else if (this._persistenceStats) {
          this._persistenceStats.skippedWrites = (Number(this._persistenceStats.skippedWrites) || 0) + 1;
        }
      }
      this._recordEngineSuccess?.("rtdb");
    };

    this.rtdbRef.on("value", this._rtdbValueHandler, async (err) => {
      const code = err?.code || err?.message || "PERMISSION_DENIED";
      this.lastRtdbError = code;
      if (this._isRtdbFailoverError?.(err || code)) {
        const failRes = await this._reportEngineFailure?.("rtdb", err, String(code), { immediate: true });
        if (failRes?.failedOver) return;
      }
      this._emitConnection({ connected: false, error: code });
    });
  },

  _refreshRtdbTransport() {
    if (this.engine !== "rtdb") return;

    // 1. Khán giả công khai: TUYỆT ĐỐI KHÔNG mở WebSocket RTDB!
    // Dùng Cloudflare Edge Cache (`/api/leaderboard?engine=rtdb`), fallback RTDB REST `.json` (0 kết nối đồng thời!)
    if (this._isPublicRtdbViewer()) {
      const alreadyEdgeRest = this._rtdbTransportMode === "edge_rest";
      if (!alreadyEdgeRest) {
        this._detachRtdbListenersOnly();
        (this._scheduler || appScheduler).cancel("rtdb:caddie-rest-poll");
        this._caddieRestPollTimer = null;
        this._rtdbTransportMode = "edge_rest";
        this._rtdbNarrowTargetKey = "";
        this._releaseRtdbSocketIfIdle?.();
        this._emitConnection({ connected: navigator.onLine !== false, error: "" });
      }
      if (!document.hidden) {
        if (!this._hasDeliveredOnce || Date.now() - this._lastRtdbRestFetchAt > 5000) {
          this.fetchRtdbRestOnce(false);
        }
        this._scheduleNextEcoPoll();
      }
      return;
    }

    // 2. Caddie thường (chưa mở Admin):
    const cType = this.clientContext.caddieEntityType;
    const cId = this.clientContext.caddieEntityId;
    if (
      this.clientContext.view === "caddie" &&
      !this.clientContext.adminUnlocked &&
      !this.authStatus.isSystemAdmin &&
      (cType === "flight" || cType === "match") &&
      cId &&
      this._currentData
    ) {
      const nextTargetKey = `${cType === "flight" ? "flights" : "matches"}/${cId}`;
      // 2a. Ưu tiên tuyệt đối Zero-WebSocket HTTP REST (`caddie_rest` = 0 kết nối đồng thời!)
      if (this._isCaddieRestMode()) {
        if (this._rtdbTransportMode === "caddie_rest" && this._rtdbNarrowTargetKey === nextTargetKey) {
          return;
        }
        this._attachRtdbCaddieRest(cType, cId);
        return;
      }

      // 2b. Fallback nhánh hẹp WebSocket (chỉ khi bật ?rtdb=ws hoặc môi trường test không mock REST)
      if (this._rtdbTransportMode === "caddie_narrow" && this._rtdbNarrowTargetKey === nextTargetKey) {
        return;
      }
      this._attachRtdbCaddieNarrow(cType, cId);
      return;
    }

    // Nếu Caddie vào chế độ REST nhưng chưa có dữ liệu cục bộ -> tải 1 lần bằng HTTP REST thay vì mở Full Realtime WS!
    if (this._isCaddieRestMode()) {
      this._detachRtdbListenersOnly();
      this._rtdbTransportMode = "caddie_rest";
      this._rtdbNarrowTargetKey = "";
      this._releaseRtdbSocketIfIdle?.();
      this.fetchRtdbRestOnce(false);
      return;
    }

    // 3. Admin / BTC (chỉ 1–5 máy BTC): gắn Full Realtime RTDB
    if (this._rtdbTransportMode === "full_realtime" && this._rtdbValueHandler) {
      return;
    }
    this._attachRtdbFullRealtime();
  },

  _attachRtdbTransport() {
    this._refreshRtdbTransport();
  },


  async fetchRtdbRestOnce(isManual = false) {
    if (!this.tournamentSlug) return false;
    if (this._fetchingRtdbRestPromise) return this._fetchingRtdbRestPromise;

    const scheduler = this._scheduler || appScheduler;
    const abortCtrl = scheduler.createAbortController("rtdb:rest-fetch", { group: "sync" });
    const activeRtdbRestPromise = (async () => {
      const slugAtFetch = this.tournamentSlug;
      const genAtFetch = this._connectionGen || 0;
      const t0 = _perfNow();
      try {
        // 1. Ưu tiên Cloudflare Edge Cache (0 kết nối RTDB, 0 băng thông Firebase khi HIT!)
        if (this._isPublicRtdbViewer() && !isManual && this._edgeApiSupported !== false) {
          const edgeRes = await this.fetchEdgeLeaderboardOnce(isManual);
          if ((this._connectionGen || 0) !== genAtFetch) return false;
          if (edgeRes.handled) return edgeRes.ok;
        }

        // 2. Fallback HTTP REST API trực tiếp tới RTDB (0 kết nối WebSocket đồng thời!)
        const baseUrl = this.getRtdbDatabaseUrl();
        if (!baseUrl) {
          if (!this._hasDeliveredOnce && (this._connectionGen || 0) === genAtFetch) {
            await this._handleMissingRemoteTournament("rtdb", genAtFetch);
          }
          return false;
        }

        const restUrl = `${baseUrl}/${encodeURIComponent(this.rtdbPath)}/tournaments/${encodeURIComponent(slugAtFetch)}.json`;
        const fetchOpts = { headers: { Accept: "application/json" } };
        if (abortCtrl?.signal) {
          fetchOpts.signal = abortCtrl.signal;
        }
        const resp = await fetch(restUrl, fetchOpts);
        const latencyMs = Math.max(0, Math.round((_perfNow() - t0) * 10) / 10);
        this._updateServerOffsetFromHttpDate(resp.headers);
        if (this.tournamentSlug !== slugAtFetch || (this._connectionGen || 0) !== genAtFetch) {
          return false;
        }

        const now = Date.now();
        this.stats.rtdbRestHits = (this.stats.rtdbRestHits || 0) + 1;
        this.stats.lastSyncAt = now;
        this._lastRtdbRestFetchAt = now;
        this._bumpStats();

        if (!resp.ok) {
          const code = `RTDB_REST_${resp.status}`;
          this.lastRtdbError = code;
          this.recordFetchTelemetry?.({
            latencyMs,
            engine: "rtdb",
            transport: "rtdb_rest",
            ok: false,
            now
          });
          if (this._isRtdbFailoverError?.(code)) {
            const failRes = await this._reportEngineFailure?.("rtdb", new Error(code), code);
            if ((this._connectionGen || 0) !== genAtFetch || failRes?.failedOver) return false;
          }
          this._emitConnection({ connected: false, error: code });
          if (!this._hasDeliveredOnce && (this._connectionGen || 0) === genAtFetch) {
            await this._handleMissingRemoteTournament("rtdb", genAtFetch);
          }
          return false;
        }

        const raw = await resp.json();
        if (this.tournamentSlug !== slugAtFetch || (this._connectionGen || 0) !== genAtFetch) {
          return false;
        }
        this.lastRtdbError = "";
        this.stats.rtdbBytesRead = (this.stats.rtdbBytesRead || 0) + estimatePayloadBytes(raw);
        this.recordFetchTelemetry?.({
          latencyMs,
          engine: "rtdb",
          transport: "rtdb_rest",
          ok: true,
          now
        });
        this._bumpStats();

        if (!hasValidTournamentPayload(raw)) {
          this._emitConnection({ connected: navigator.onLine !== false, error: "" });
          if (!this._hasDeliveredOnce && (this._connectionGen || 0) === genAtFetch) {
            await this._handleMissingRemoteTournament("rtdb", genAtFetch);
          }
          return true;
        }

        this.storageLayout = raw.storageLayout || "legacy_v1";
        this._emitConnection({ connected: true, error: "" });
        const normalized = this._guardAgainstStaleSnapshot(this.normalizeTournament(raw), {
          forceAccept: Boolean(isManual)
        });
        this._serverConfirmedData = normalized;
        this._checkEmbeddedEngineHint(normalized.settings);
        const withQueue = this._applyOfflineQueueOverlay(
          this._cloneForOfflineOverlay ? this._cloneForOfflineOverlay(normalized) : normalized
        );
        if (!this._hasDeliveredOnce || !this._lastPersistedSlug) {
          this.writeLocal(withQueue, { alreadyNormalized: true, immediate: true });
          this._deliverData(withQueue, isManual);
        } else {
          const delivered = this._deliverData(withQueue, isManual);
          if (delivered) {
            this.writeLocalDebounced(withQueue, { alreadyNormalized: true, reason: "rtdb_rest" });
          } else if (this._persistenceStats) {
            this._persistenceStats.skippedWrites = (Number(this._persistenceStats.skippedWrites) || 0) + 1;
          }
        }
        this._recordEngineSuccess?.("rtdb");
        return true;
      } catch (err) {
        if (err?.name === "AbortError" || (this._connectionGen || 0) !== genAtFetch) {
          return false;
        }
        const latencyMs = Math.max(0, Math.round((_perfNow() - t0) * 10) / 10);
        const code = err?.code || err?.message || "RTDB_REST_ERROR";
        this.lastRtdbError = code;
        this.recordFetchTelemetry?.({
          latencyMs,
          engine: "rtdb",
          transport: "rtdb_rest",
          ok: false
        });
        if (this._isRtdbFailoverError?.(err || code)) {
          const failRes = await this._reportEngineFailure?.("rtdb", err, String(code));
          if ((this._connectionGen || 0) !== genAtFetch || failRes?.failedOver) return false;
        }
        this._emitConnection({ connected: false, error: code });
        return false;
      } finally {
        scheduler.releaseAbortController("rtdb:rest-fetch", abortCtrl);
        if (this._fetchingRtdbRestPromise === activeRtdbRestPromise) {
          this._fetchingRtdbRestPromise = null;
        }
      }
    })();

    this._fetchingRtdbRestPromise = activeRtdbRestPromise;
    return activeRtdbRestPromise;
  },

  /**
   * Đọc Leaderboard qua Cloudflare Pages Edge Cache (`/api/leaderboard`).
   * Trả về `{ handled: true, ok }` nếu Edge Worker phản hồi JSON hợp lệ;
   * trả về `{ handled: false }` khi đang chạy `vite dev` / `vite preview` trên máy cục bộ.
   */
};
