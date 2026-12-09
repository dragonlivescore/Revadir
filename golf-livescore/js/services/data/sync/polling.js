/**
 * Vòng đời ẩn tab, online/offline, Eco Polling & Làm mới thủ công (`manualRefresh`).
 */

import {
  ECO_ACTIVE_POLL_MS,
  ECO_TV_POLL_MS,
  ECO_SEMI_IDLE_POLL_MS,
  ECO_DEEP_IDLE_PAUSE_MS,
  VISIBILITY_RESUME_GAP_MS,
  REALTIME_HIDDEN_DETACH_MS,
  MANUAL_REFRESH_COOLDOWN_MS,
  hasValidTournamentPayload
} from "../constants.js";

export const syncPollingMixin = {
  _isEcoPollingActive() {
    return Boolean(
      (this.engine === "firestore" && this.firestoreSyncMode === "eco") ||
        (this.engine === "rtdb" && this._rtdbTransportMode === "edge_rest")
    );
  },

  _bindLifecycleOptimizationEvents() {
    if (this._lifecycleBound) return;
    this._lifecycleBound = true;

    const markActive = () => {
      if (!this.tournamentSlug) return;
      const wasPaused = this._ecoPausedByIdle;
      this._lastUserActivityAt = Date.now();
      if (wasPaused && this._isEcoPollingActive()) {
        this._ecoPausedByIdle = false;
        this._emitConnection({ connected: navigator.onLine !== false });
        if (!document.hidden && this.clientContext.view !== "caddie") {
          this._pollActiveEngineOnce(false);
          this._scheduleNextEcoPoll();
        }
      }
    };

    ["pointerdown", "keydown", "touchstart", "scroll"].forEach((evt) => {
      window.addEventListener(evt, markActive, { passive: true });
    });

    document.addEventListener("visibilitychange", () => {
      if (this.mode !== "firebase" || !this.tournamentSlug) return;

      if (document.hidden) {
        if (this._ecoPollTimer) {
          clearTimeout(this._ecoPollTimer);
          this._ecoPollTimer = null;
        }
        if (this.engine === "firestore" && this.firestoreSyncMode === "realtime") {
          clearTimeout(this._hiddenDetachTimer);
          this._hiddenDetachTimer = setTimeout(() => {
            if (document.hidden) {
              this._detachFirestoreListenersOnly();
            }
          }, REALTIME_HIDDEN_DETACH_MS);
        }
      } else {
        clearTimeout(this._hiddenDetachTimer);
        this._hiddenDetachTimer = null;
        this._lastUserActivityAt = Date.now();
        this._ecoPausedByIdle = false;
        this.flushOfflineQueue();
        this.flushPendingAuditEvents?.().catch(() => {});

        if (this.engine === "firestore") {
          if (this.clientContext.view === "caddie") return;
          if (this.firestoreSyncMode === "realtime") {
            if (!this.unsubscribeFirestore) this._attachFirestoreRealtime();
          } else {
            const elapsed = Date.now() - this._lastFirestoreFetchAt;
            if (elapsed >= VISIBILITY_RESUME_GAP_MS) {
              this.fetchFirestoreOnce(false);
            }
            this._scheduleNextEcoPoll();
          }
        } else if (this.engine === "rtdb" && this._rtdbTransportMode === "edge_rest") {
          const elapsed = Date.now() - this._lastRtdbRestFetchAt;
          if (elapsed >= VISIBILITY_RESUME_GAP_MS) {
            this.fetchRtdbRestOnce(false);
          }
          this._scheduleNextEcoPoll();
        }
      }
    });

    window.addEventListener("online", () => {
      if (this.mode === "firebase" && this.tournamentSlug) {
        this._emitConnection({ connected: true });
        this.flushOfflineQueue();
        this.flushPendingAuditEvents?.().catch(() => {});
        if (!document.hidden && this.clientContext.view !== "caddie") {
          if (this.engine === "firestore") {
            this.fetchFirestoreOnce(false);
            if (this.firestoreSyncMode === "eco") this._scheduleNextEcoPoll();
          } else if (this.engine === "rtdb" && this._rtdbTransportMode === "edge_rest") {
            this.fetchRtdbRestOnce(false);
            this._scheduleNextEcoPoll();
          }
        }
      }
    });

    window.addEventListener("offline", () => {
      if (this.mode === "firebase" && this.tournamentSlug) {
        this._emitConnection({ connected: false });
      }
    });
  },

  _pollActiveEngineOnce(isManual = false) {
    if (this.engine === "rtdb") {
      return this.fetchRtdbRestOnce(isManual);
    }
    return this.fetchFirestoreOnce(isManual);
  },

  _scheduleNextEcoPoll() {
    if (this._ecoPollTimer) {
      clearTimeout(this._ecoPollTimer);
      this._ecoPollTimer = null;
    }
    if (this.mode !== "firebase") return;
    if (!this._isEcoPollingActive()) return;
    if (document.hidden || this.clientContext.view === "caddie") return;

    const idleMs = Date.now() - this._lastUserActivityAt;
    if (!this.clientContext.tvMode && idleMs >= ECO_DEEP_IDLE_PAUSE_MS) {
      this._ecoPausedByIdle = true;
      this._emitConnection({ connected: navigator.onLine !== false });
      return;
    }

    let interval = ECO_ACTIVE_POLL_MS;
    if (this.clientContext.tvMode) {
      interval = ECO_TV_POLL_MS;
    } else if (idleMs >= 3 * 60 * 1000) {
      interval = ECO_SEMI_IDLE_POLL_MS;
    }

    this._ecoPollTimer = setTimeout(async () => {
      this._ecoPollTimer = null;
      if (document.hidden || this.clientContext.view === "caddie") return;
      await this._pollActiveEngineOnce(false);
      this._scheduleNextEcoPoll();
    }, interval);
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

    if (this.clientContext.view === "leaderboard" && !this.clientContext.adminUnlocked && this._edgeApiSupported !== false) {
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
        try {
          const snap = await this.rtdbRef.get();
          this.stats.rtdbEvents++;
          this.stats.lastSyncAt = Date.now();
          this._bumpStats();
          const val = snap.val();
          if (hasValidTournamentPayload(val)) {
            const normalized = this._guardAgainstStaleSnapshot(this.normalizeTournament(val), {
              forceAccept: true
            });
            this._serverConfirmedData = JSON.parse(JSON.stringify(normalized));
            const withQueue = this._applyOfflineQueueOverlay(normalized);
            this.writeLocal(withQueue);
            this._deliverData(withQueue, true);
          }
          this._emitConnection({ connected: true, error: "" });
          return { ok: true, throttled: false };
        } catch (err) {
          this.lastRtdbError = err?.code || err?.message || "RTDB_ERROR";
          return { ok: false, error: this.lastRtdbError };
        }
      }
    }

    if (this.engine === "firestore") {
      const ok = await this.fetchFirestoreOnce(true);
      if (this.firestoreSyncMode === "eco" && this.clientContext.view !== "caddie") {
        this._scheduleNextEcoPoll();
      }
      return { ok, throttled: false, error: this.lastFirestoreError };
    }

    return { ok: true, throttled: false };
  }
};
