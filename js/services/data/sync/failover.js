/**
 * Cơ chế tự động failover 2 chiều giữa Cloud Firestore <-> Firebase RTDB.
 */

import { hasValidTournamentPayload } from "../constants.js";
import { ERROR_CODES, classifyErrorCode } from "../../../utils/errors.js";
import { createLogger } from "../../../utils/logger.js";

const log = createLogger("sync-failover");

export const syncFailoverMixin = {
  _recordFailoverEvent(entry) {
    if (!entry) return;
    if (!Array.isArray(this.failoverHistory)) {
      this.failoverHistory = [];
    }
    this.failoverHistory.unshift({
      at: Date.now(),
      ...entry
    });
    if (this.failoverHistory.length > 10) {
      this.failoverHistory.length = 10;
    }
  },

  _isQuotaExhaustedError(err) {
    const code = String(err?.code || "").toLowerCase();
    const msg = String(err?.message || "").toLowerCase();
    return code.includes("resource-exhausted") || msg.includes("quota exceeded") || msg.includes("resource-exhausted");
  },

  _isRtdbFailoverError(errOrCode) {
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      return false;
    }
    const rawCode =
      typeof errOrCode === "string"
        ? errOrCode
        : `${errOrCode?.code || ""} ${errOrCode?.message || ""}`;
    const norm = String(rawCode || "").toLowerCase();
    if (!norm) return false;
    return (
      norm.includes("max_connections") ||
      norm.includes("bandwidth") ||
      norm.includes("quota") ||
      norm.includes("resource-exhausted") ||
      norm.includes("rtdb_rest_402") ||
      norm.includes("rtdb_rest_503") ||
      norm.includes("service_unavailable") ||
      norm.includes("permission_denied") ||
      norm.includes("rtdb_error")
    );
  },

  async _tryAutoFailoverToRtdb() {
    const canUseRestFailover = Boolean(
      this.isRtdbConfigured() &&
        this.tournamentSlug &&
        this.getRtdbDatabaseUrl() &&
        typeof fetch === "function" &&
        (this._isPublicRtdbViewer?.() || this._canUseAuthenticatedRtdbRest?.())
    );
    if (!this.rtdbRef && this._shouldUseRtdbWebSocket?.()) {
      this._ensureRtdbRefs?.();
    }
    if (!this.isRtdbConfigured() || (!this.rtdbRef && !canUseRestFailover) || this.engine === "rtdb") {
      this.failoverState = {
        active: false,
        attempted: true,
        fromEngine: this.engine || "firestore",
        toEngine: "rtdb",
        reason: "QUOTA_EXCEEDED",
        standardCode: ERROR_CODES.QUOTA_EXCEEDED,
        error: "RTDB_NOT_CONFIGURED",
        at: Date.now()
      };
      this._recordFailoverEvent({ ...this.failoverState, ok: false });
      log.userActionRequired("Auto-failover to RTDB blocked: RTDB not configured", {
        code: ERROR_CODES.QUOTA_EXCEEDED,
        affectsData: true,
        retryable: false
      });
      this._emitConnection({ connected: false, error: "QUOTA_EXCEEDED", standardCode: ERROR_CODES.QUOTA_EXCEEDED });
      return false;
    }
    try {
      let val = null;
      if (this.rtdbRef) {
        const snap = await this.rtdbRef.get();
        val = snap.val();
      } else {
        val = await this._rtdbRestGet(`${this.rtdbPath}/tournaments/${this.tournamentSlug}`, {
          requireAuth: false,
          timeoutMs: 8000
        });
      }
      if (hasValidTournamentPayload(val)) {
        this.globalEngine = "rtdb";
        this._lastControlUpdatedAt = this.nowServer();
        this._saveCachedEngineMeta();
        this.failoverState = {
          active: true,
          attempted: true,
          fromEngine: "firestore",
          toEngine: "rtdb",
          reason: "QUOTA_EXCEEDED",
          standardCode: ERROR_CODES.QUOTA_EXCEEDED,
          error: "",
          at: Date.now()
        };
        this._recordFailoverEvent({ ...this.failoverState, ok: true });
        log.warn("Auto-failed over from Firestore to RTDB", {
          code: ERROR_CODES.QUOTA_EXCEEDED,
          affectsData: false
        });
        this._activateEngine("rtdb");
        if (this.onAutoFailover) this.onAutoFailover("rtdb");
        return true;
      }
      this.failoverState = {
        active: false,
        attempted: true,
        fromEngine: "firestore",
        toEngine: "rtdb",
        reason: "QUOTA_EXCEEDED",
        standardCode: ERROR_CODES.ENGINE_UNAVAILABLE,
        error: "RTDB_PAYLOAD_MISSING",
        at: Date.now()
      };
      this._recordFailoverEvent({ ...this.failoverState, ok: false });
      log.error("Auto-failover to RTDB failed: payload missing", {
        code: ERROR_CODES.ENGINE_UNAVAILABLE,
        affectsData: true
      });
    } catch (rtdbErr) {
      this.lastRtdbError = rtdbErr?.code || rtdbErr?.message || "PERMISSION_DENIED";
      const stdCode = classifyErrorCode(rtdbErr);
      this.failoverState = {
        active: false,
        attempted: true,
        fromEngine: "firestore",
        toEngine: "rtdb",
        reason: "QUOTA_EXCEEDED",
        standardCode: stdCode,
        error: this.lastRtdbError,
        at: Date.now()
      };
      this._recordFailoverEvent({ ...this.failoverState, ok: false });
      log.logError(rtdbErr, { code: stdCode, affectsData: true, details: { target: "rtdb" } });
    }
    this._emitConnection({ connected: false, error: "QUOTA_EXCEEDED", standardCode: ERROR_CODES.QUOTA_EXCEEDED });
    return false;
  },

  async _tryAutoFailoverToFirestore(reason = "RTDB_ERROR") {
    if (this._failoverInFlight || this.engine !== "rtdb") {
      return false;
    }
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      return false;
    }
    if (!this.isFirestoreConfigured() || !this.docRef) {
      this.failoverState = {
        active: false,
        attempted: true,
        fromEngine: "rtdb",
        toEngine: "firestore",
        reason: String(reason || "RTDB_ERROR"),
        standardCode: ERROR_CODES.ENGINE_UNAVAILABLE,
        error: "FIRESTORE_NOT_CONFIGURED",
        at: Date.now()
      };
      this._recordFailoverEvent({ ...this.failoverState, ok: false });
      log.userActionRequired("Auto-failover to Firestore blocked: Firestore not configured", {
        code: ERROR_CODES.ENGINE_UNAVAILABLE,
        affectsData: true,
        details: { reason: this.failoverState.reason }
      });
      this._emitConnection({ connected: false, error: this.failoverState.reason, standardCode: ERROR_CODES.ENGINE_UNAVAILABLE });
      return false;
    }

    this._failoverInFlight = true;
    try {
      const readRes = await this._readEngineSnapshotRaw("firestore");
      if (readRes.data) {
        const fsNorm = readRes.data;
        const localScored = this.countScoredEntries(this._currentData);
        const fsScored = this.countScoredEntries(fsNorm);
        const lag = Math.max(0, localScored - fsScored);

        this.globalEngine = "firestore";
        this._lastControlUpdatedAt = this.nowServer();
        this._saveCachedEngineMeta();
        this.failoverState = {
          active: true,
          attempted: true,
          fromEngine: "rtdb",
          toEngine: "firestore",
          reason: String(reason || "RTDB_ERROR"),
          standardCode: classifyErrorCode(reason),
          error: "",
          standbyLagWarning: lag > 0 ? lag : 0,
          at: Date.now()
        };
        this._recordFailoverEvent({ ...this.failoverState, ok: true });
        log.warn("Auto-failed over from RTDB to Firestore", {
          code: this.failoverState.standardCode,
          details: { reason: this.failoverState.reason, standbyLagWarning: this.failoverState.standbyLagWarning }
        });
        this._activateEngine("firestore");
        if (this.onAutoFailover) this.onAutoFailover("firestore");
        if (typeof this.flushOfflineQueue === "function") {
          this.flushOfflineQueue();
        }
        return true;
      }

      this.failoverState = {
        active: false,
        attempted: true,
        fromEngine: "rtdb",
        toEngine: "firestore",
        reason: String(reason || "RTDB_ERROR"),
        standardCode: ERROR_CODES.ENGINE_UNAVAILABLE,
        error: "FIRESTORE_PAYLOAD_MISSING",
        at: Date.now()
      };
      this._recordFailoverEvent({ ...this.failoverState, ok: false });
      log.error("Auto-failover to Firestore failed: payload missing", {
        code: ERROR_CODES.ENGINE_UNAVAILABLE,
        affectsData: true
      });
    } catch (fsErr) {
      this.lastFirestoreError = fsErr?.code || fsErr?.message || "FIRESTORE_ERROR";
      const stdCode = classifyErrorCode(fsErr);
      this.failoverState = {
        active: false,
        attempted: true,
        fromEngine: "rtdb",
        toEngine: "firestore",
        reason: String(reason || "RTDB_ERROR"),
        standardCode: stdCode,
        error: this.lastFirestoreError,
        at: Date.now()
      };
      this._recordFailoverEvent({ ...this.failoverState, ok: false });
      log.logError(fsErr, { code: stdCode, affectsData: true, details: { target: "firestore" } });
    } finally {
      this._failoverInFlight = false;
    }
    this._emitConnection({
      connected: false,
      error: String(reason || "RTDB_ERROR"),
      standardCode: classifyErrorCode(reason)
    });
    return false;
  }
};
