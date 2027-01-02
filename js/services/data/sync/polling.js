/**
 * Vòng đời ẩn tab, online/offline, Eco Polling & Làm mới thủ công (`manualRefresh`).
 */

import {
  ECO_ACTIVE_POLL_MS,
  ECO_TV_POLL_MS,
  ECO_SEMI_IDLE_POLL_MS,
  ECO_DEEP_IDLE_PAUSE_MS,
  PB_ECO_ACTIVE_POLL_MS,
  PB_ECO_TV_POLL_MS,
  PB_ECO_SEMI_IDLE_POLL_MS,
  PB_ECO_DEEP_IDLE_POLL_MS,
  PB_VISIBILITY_RESUME_GAP_MS,
  VISIBILITY_RESUME_GAP_MS,
  RTDB_HIDDEN_OFFLINE_MS,
  MANUAL_REFRESH_COOLDOWN_MS,
  hasValidTournamentPayload
} from "../constants.js";
import { appScheduler } from "../../lifecycle-scheduler.js";

export const syncPollingMixin = {
  _isEcoPollingActive() {
    if (this.engine === "pocketbase") {
      if (
        this._pbTransportMode === "tv_sse" ||
        this._pbTransportMode === "admin_sse" ||
        this._pbTransportMode === "caddie_sse"
      ) {
        return false;
      }
      return Boolean(this._isPublicPocketBaseViewer?.());
    }
    return Boolean(this.engine === "rtdb" && this._rtdbTransportMode === "edge_rest");
  },

  _getEcoPollIntervalMs(idleMs = 0) {
    const safeIdle = Math.max(0, Number(idleMs) || 0);
    if (this.engine === "pocketbase") {
      if (this.clientContext.tvMode) {
        return PB_ECO_TV_POLL_MS;
      }
      if (safeIdle >= ECO_DEEP_IDLE_PAUSE_MS) {
        return PB_ECO_DEEP_IDLE_POLL_MS;
      }
      if (safeIdle >= 3 * 60 * 1000) {
        return PB_ECO_SEMI_IDLE_POLL_MS;
      }
      return PB_ECO_ACTIVE_POLL_MS;
    }

    if (!this.clientContext.tvMode && safeIdle >= ECO_DEEP_IDLE_PAUSE_MS) {
      return null;
    }
    if (this.clientContext.tvMode) {
      return ECO_TV_POLL_MS;
    }
    if (safeIdle >= 3 * 60 * 1000) {
      return ECO_SEMI_IDLE_POLL_MS;
    }
    return ECO_ACTIVE_POLL_MS;
  },

  _bindLifecycleOptimizationEvents() {
    if (this._lifecycleBound) return;
    this._lifecycleBound = true;

    const markActive = () => {
      if (!this.tournamentSlug) return;
      const wasPaused = this._ecoPausedByIdle;
      const wasCaddiePaused = this._caddieRestPausedByIdle;
      this._lastUserActivityAt = Date.now();
      if (wasPaused && this._isEcoPollingActive()) {
        this._ecoPausedByIdle = false;
        this._emitConnection({ connected: navigator.onLine !== false });
        if (!document.hidden && this.clientContext.view !== "caddie") {
          this._pollActiveEngineOnce(false);
          this._scheduleNextEcoPoll();
        }
      }
      if (wasCaddiePaused && this.engine === "rtdb" && this._rtdbTransportMode === "caddie_rest") {
        this._caddieRestPausedByIdle = false;
        if (!document.hidden) {
          this.fetchCaddieRestOnce?.(false);
          this._scheduleNextCaddieRestPoll?.();
        }
      }
    };

    ["pointerdown", "keydown", "touchstart", "scroll"].forEach((evt) => {
      window.addEventListener(evt, markActive, { passive: true });
    });

    (this._scheduler || appScheduler).bindLifecycleEvents();

    document.addEventListener("visibilitychange", () => {
      (this._scheduler || appScheduler).setHidden(Boolean(document.hidden));
      if (this.mode !== "firebase" || !this.tournamentSlug) return;

      if (document.hidden) {
        this._stopEcoPolling();
        this.flushPendingPersistence?.();
        const scheduler = this._scheduler || appScheduler;
        scheduler.cancel("rtdb:caddie-rest-poll");
        if (this._caddieRestPollTimer) {
          this._caddieRestPollTimer = null;
        }
        if (this._shouldUseRtdbWebSocket?.() && this.rtdb?.isSocketActive?.()) {
          // Ngắt WebSocket RTDB khi tab Admin/WS bị ẩn lâu (>45s) để giải phóng slot kết nối ngay
          scheduler.scheduleTimeout(
            "sync:rtdb-hidden-offline",
            () => {
              this._rtdbHiddenOfflineTimer = null;
              if (document.hidden) {
                this._pauseRtdbSocketWhileHidden?.({ fromPageHide: false });
              }
            },
            RTDB_HIDDEN_OFFLINE_MS,
            { group: "sync" }
          );
          this._rtdbHiddenOfflineTimer = scheduler.getHandle("sync:rtdb-hidden-offline");
        }
      } else {
        (this._scheduler || appScheduler).cancel("sync:rtdb-hidden-offline");
        this._rtdbHiddenOfflineTimer = null;
        this._lastUserActivityAt = Date.now();
        this._ecoPausedByIdle = false;
        this._caddieRestPausedByIdle = false;

        if (this._rtdbSocketOfflineByIdle) {
          this._resumeRtdbSocketFromHidden?.();
        }

        this.flushOfflineQueue();
        this.flushPendingAuditEvents?.().catch(() => {});

        if (this.engine === "pocketbase") {
          const elapsed = Date.now() - (Number(this._lastPbFetchAt) || 0);
          if (elapsed >= PB_VISIBILITY_RESUME_GAP_MS) {
            this.fetchPocketBaseOnce?.(false);
          }
          if (this._isEcoPollingActive()) {
            this._scheduleNextEcoPoll();
          }
        } else if (this.engine === "rtdb" && this._rtdbTransportMode === "edge_rest") {
          const elapsed = Date.now() - this._lastRtdbRestFetchAt;
          if (elapsed >= VISIBILITY_RESUME_GAP_MS) {
            this.fetchRtdbRestOnce(false);
          }
          this._scheduleNextEcoPoll();
        } else if (this.engine === "rtdb" && this._rtdbTransportMode === "caddie_rest") {
          const elapsed = Date.now() - (Number(this._lastCaddieRestFetchAt) || 0);
          if (elapsed >= VISIBILITY_RESUME_GAP_MS) {
            this.fetchCaddieRestOnce?.(false);
          }
          this._scheduleNextCaddieRestPoll?.();
          this._writeRtdbPresenceSelf?.().catch(() => {});
          this._startRtdbPresenceHeartbeat?.();
        }
      }
    });

    window.addEventListener("pagehide", () => {
      this.flushPendingPersistence?.();
      if (this.mode !== "firebase" || !this.tournamentSlug) return;
      if (this._rtdbTransportMode === "caddie_rest" && this._rtdbPresenceRestPath) {
        this._unregisterRtdbPresence?.({ keepalive: true });
      } else if (this.rtdb?.isSocketActive?.()) {
        // Giải phóng WebSocket ngay lập tức khi đóng tab / vào bfcache (tránh giữ socket bóng 30–60s!)
        this._pauseRtdbSocketWhileHidden?.({ fromPageHide: true });
      }
    });

    window.addEventListener("beforeunload", () => {
      this.flushPendingPersistence?.();
    });

    const wantsPbSse = () =>
      this.clientContext.view === "caddie" ||
      !this._isPublicPocketBaseViewer?.() ||
      (Boolean(this.clientContext?.tvMode) &&
        (typeof this._canAttachPocketBaseTvSse !== "function" || this._canAttachPocketBaseTvSse(this._currentData)));

    window.addEventListener("pageshow", (evt) => {
      if (!evt?.persisted || this.mode !== "firebase" || !this.tournamentSlug) return;
      this.flushOfflineQueue?.();
      this.flushPendingAuditEvents?.().catch(() => {});
      if (document.hidden) return;
      if (this.engine === "pocketbase") {
        if (wantsPbSse() && typeof this._refreshPocketBaseTransport === "function") {
          this._pbSawOffline = false;
          this._refreshPocketBaseTransport();
        } else {
          this.fetchPocketBaseOnce?.(false);
          if (this._isEcoPollingActive?.()) this._scheduleNextEcoPoll?.();
        }
        return;
      }
      if (this._shouldUseRtdbWebSocket?.()) {
        this._resumeRtdbSocketFromHidden?.();
      } else if (this.engine === "rtdb" && this._rtdbTransportMode === "caddie_rest") {
        this._registerRtdbPresence?.();
        this.fetchCaddieRestOnce?.(false);
        this._scheduleNextCaddieRestPoll?.();
      } else if (this.engine === "rtdb" && this._rtdbTransportMode === "edge_rest") {
        this.fetchRtdbRestOnce?.(false);
        this._scheduleNextEcoPoll?.();
      }
    });

    window.addEventListener("online", () => {
      if (this.mode === "firebase" && this.tournamentSlug) {
        this._emitConnection({ connected: true });
        if (this._rtdbSocketOfflineByIdle && !document.hidden) {
          this._resumeRtdbSocketFromHidden?.();
        }
        this.flushOfflineQueue();
        this.flushPendingAuditEvents?.().catch(() => {});
        if (!document.hidden && this.engine === "pocketbase") {
          if (wantsPbSse()) {
            const sseActive =
              this._pbTransportMode === "tv_sse" ||
              this._pbTransportMode === "caddie_sse" ||
              this._pbTransportMode === "admin_sse";
            const sseAge = Date.now() - (Number(this._lastSseHeartbeatAt) || 0);
            if (this._pbSawOffline || !sseActive || sseAge > 45000) {
              this._pbSawOffline = false;
              this._refreshPocketBaseTransport?.();
            } else {
              this.fetchPocketBaseOnce?.(false, { skipEdge: true });
            }
          } else {
            this.fetchPocketBaseOnce?.(false);
            if (this._isEcoPollingActive?.()) this._scheduleNextEcoPoll?.();
          }
        } else if (!document.hidden && this.engine === "rtdb" && this._rtdbTransportMode === "caddie_rest") {
          this.fetchCaddieRestOnce?.(false);
          this._scheduleNextCaddieRestPoll?.();
          this._writeRtdbPresenceSelf?.().catch(() => {});
        } else if (!document.hidden && this.clientContext.view !== "caddie") {
          if (this.engine === "rtdb" && this._rtdbTransportMode === "edge_rest") {
            this.fetchRtdbRestOnce(false);
            this._scheduleNextEcoPoll();
          }
        }
      }
    });

    window.addEventListener("offline", () => {
      if (this.mode === "firebase" && this.tournamentSlug) {
        if (this.engine === "pocketbase") this._pbSawOffline = true;
        this._emitConnection({ connected: false });
      }
    });
  },

  _pollActiveEngineOnce(isManual = false) {
    if (this.engine === "rtdb") {
      return this.fetchRtdbRestOnce(isManual);
    }
    return this.fetchPocketBaseOnce?.(isManual);
  },

  _stopEcoPolling() {
    (this._scheduler || appScheduler).cancel("sync:eco-poll");
    this._ecoPollTimer = null;
  },

  _startEcoPolling({ immediate = false } = {}) {
    this._stopEcoPolling();
    if (this.mode !== "firebase") return false;
    if (!this._isEcoPollingActive()) return false;
    if (typeof document !== "undefined" && document.hidden) return false;
    if (this.clientContext.view === "caddie") return false;
    if (immediate) {
      Promise.resolve(this._pollActiveEngineOnce(false))
        .catch(() => {})
        .finally(() => {
          if (this._isEcoPollingActive()) {
            this._scheduleNextEcoPoll();
          }
        });
      return true;
    }
    this._scheduleNextEcoPoll();
    return true;
  },

  _scheduleNextEcoPoll() {
    this._stopEcoPolling();
    if (this.mode !== "firebase") return;
    if (!this._isEcoPollingActive()) return;
    if ((typeof document !== "undefined" && document.hidden) || this.clientContext.view === "caddie") return;

    const idleMs = Date.now() - this._lastUserActivityAt;
    const interval = this._getEcoPollIntervalMs(idleMs);
    if (interval === null) {
      this._ecoPausedByIdle = true;
      this._emitConnection({ connected: navigator.onLine !== false });
      return;
    }

    const scheduler = this._scheduler || appScheduler;
    scheduler.setIdle(false);
    scheduler.scheduleTimeout(
      "sync:eco-poll",
      async () => {
        this._ecoPollTimer = null;
        if ((typeof document !== "undefined" && document.hidden) || this.clientContext.view === "caddie") return;
        if (!this._isEcoPollingActive()) return;
        await this._pollActiveEngineOnce(false);
        if (this._isEcoPollingActive()) {
          this._scheduleNextEcoPoll();
        }
      },
      interval,
      { group: "sync", pauseWhenHidden: true }
    );
    this._ecoPollTimer = scheduler.getHandle("sync:eco-poll");
  },

  async manualRefresh() {
    if (!this.tournamentSlug) return { ok: false, throttled: false };
    if (this.mode !== "firebase") {
      const local = this.loadLocal();
      if (local) this._deliverData(local, true);
      return { ok: true, throttled: false };
    }

    const now = Date.now();
    if (now - this._lastManualRefreshAt < MANUAL_REFRESH_COOLDOWN_MS) {
      return { ok: true, throttled: true };
    }
    this._lastManualRefreshAt = now;
    this._lastUserActivityAt = now;
    this._ecoPausedByIdle = false;

    await this.flushOfflineQueue();
    await this.flushPendingAuditEvents?.().catch(() => {});

    if (
      this.clientContext.view === "leaderboard" &&
      !this.clientContext.adminUnlocked &&
      this._pbTransportMode !== "tv_sse" &&
      this._edgeApiSupported !== false
    ) {
      const edgeRes = await this.fetchEdgeLeaderboardOnce(true);
      if (edgeRes.handled && edgeRes.ok) {
        this._scheduleNextEcoPoll();
        return { ok: true, throttled: false };
      }
    }

    if (this.engine === "rtdb") {
      // Khán giả công khai: giữ nguyên chế độ HTTP (Edge Cache -> RTDB REST), 0 kết nối WebSocket!
      if (this._isPublicRtdbViewer()) {
        const ok = await this.fetchRtdbRestOnce(true);
        this._scheduleNextEcoPoll();
        return { ok, throttled: false, error: this.lastRtdbError };
      }

      // Caddie HTTP REST (0 WebSocket): làm mới đúng Flight/Trận + settings + control qua HTTP
      if (this._rtdbTransportMode === "caddie_rest") {
        const ok = await this.fetchCaddieRestOnce(true);
        this._scheduleNextCaddieRestPoll?.();
        return { ok, throttled: false, error: this.lastRtdbError };
      }

      // Caddie đang nghe hẹp 1 nhánh -> chỉ tải lại đúng nhánh Flight/Trận đó
      if (this._rtdbTransportMode === "caddie_narrow" && this._rtdbEntityRef) {
        try {
          const snap = await this._rtdbEntityRef.get();
          this.stats.rtdbEvents++;
          this.stats.lastSyncAt = Date.now();
          this._bumpStats();
          const subName = this.clientContext.caddieEntityType === "flight" ? "flights" : "matches";
          this._applyNarrowRtdbEntityUpdate(subName, this.clientContext.caddieEntityId, snap.val(), true);
          this._emitConnection({ connected: true, error: "" });
          return { ok: true, throttled: false };
        } catch (err) {
          this.lastRtdbError = err?.code || err?.message || "RTDB_ERROR";
          return { ok: false, error: this.lastRtdbError };
        }
      }

      if (this.rtdbRef) {
        const t0 =
          typeof performance !== "undefined" && typeof performance.now === "function"
            ? performance.now()
            : Date.now();
        try {
          const snap = await this.rtdbRef.get();
          const latencyMs = Math.max(
            0,
            Math.round(
              ((typeof performance !== "undefined" && typeof performance.now === "function"
                ? performance.now()
                : Date.now()) -
                t0) *
                10
            ) / 10
          );
          const tsNow = Date.now();
          this.stats.rtdbEvents++;
          this.stats.lastSyncAt = tsNow;
          this.recordFetchTelemetry?.({
            latencyMs,
            engine: "rtdb",
            transport: this._rtdbTransportMode || "full_realtime",
            ok: true,
            now: tsNow
          });
          this._bumpStats();
          const val = snap.val();
          if (hasValidTournamentPayload(val)) {
            const normalized = this._guardAgainstStaleSnapshot(this.normalizeTournament(val), {
              forceAccept: true
            });
            this._serverConfirmedData = normalized;
            const withQueue = this._applyOfflineQueueOverlay(
              this._cloneForOfflineOverlay ? this._cloneForOfflineOverlay(normalized) : normalized
            );
            this.writeLocal(withQueue, { alreadyNormalized: true, immediate: true });
            this._deliverData(withQueue, true);
            this._recordEngineSuccess?.("rtdb");
          }
          this._emitConnection({ connected: true, error: "" });
          return { ok: true, throttled: false };
        } catch (err) {
          this.lastRtdbError = err?.code || err?.message || "RTDB_ERROR";
          this.recordFetchTelemetry?.({
            engine: "rtdb",
            transport: this._rtdbTransportMode || "full_realtime",
            ok: false
          });
          return { ok: false, error: this.lastRtdbError };
        }
      }
    }

    if (this.engine === "pocketbase") {
      const ok = await this.fetchPocketBaseOnce?.(true, {
        skipEdge: this._pbTransportMode === "tv_sse"
      });
      if (this._isEcoPollingActive()) {
        this._scheduleNextEcoPoll();
      }
      return { ok: Boolean(ok), throttled: false, error: this.lastPocketBaseError };
    }

    return { ok: true, throttled: false };
  }
};
