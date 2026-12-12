/**
 * Cơ chế tự động failover 2 chiều giữa PocketBase (CHÍNH) <-> Firebase RTDB (DỰ PHÒNG).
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

  _isPocketBaseFailoverError(errOrCode) {
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      return false;
    }
    const status = Number(errOrCode?.cause?.status ?? errOrCode?.status ?? 0) || 0;
    if (status >= 500 || status === 502 || status === 503 || status === 504) {
      return true;
    }
    const stdCode = String(errOrCode?.standardCode || "").toUpperCase();
    if (stdCode === ERROR_CODES.ENGINE_UNAVAILABLE) return true;
    const rawCode =
      typeof errOrCode === "string"
        ? errOrCode
        : `${errOrCode?.legacyCode || ""} ${errOrCode?.code || ""} ${errOrCode?.message || ""}`;
    const norm = String(rawCode || "").toLowerCase();
    if (!norm) return false;
    return (
      norm.includes("pb_http_5") ||
      norm.includes("http_500") ||
      norm.includes("http_502") ||
      norm.includes("http_503") ||
      norm.includes("http_504") ||
      norm.includes("pb_unavailable") ||
      norm.includes("pocketbase_unavailable") ||
      norm.includes("engine_unavailable") ||
      norm.includes("service_unavailable") ||
      norm.includes("bad gateway") ||
      norm.includes("gateway timeout")
    );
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

  async _tryAutoFailoverToRtdb(reason = "POCKETBASE_UNAVAILABLE") {
    if (this._failoverInFlight || this.engine === "rtdb") {
      return false;
    }
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      return false;
    }

    const canUseRestFailover = Boolean(
      this.isRtdbConfigured() &&
        this.tournamentSlug &&
        this.getRtdbDatabaseUrl() &&
        typeof fetch === "function"
    );
    if (!this.isRtdbConfigured() || (!this.rtdbRef && !this.rtdb && !canUseRestFailover)) {
      this.failoverState = {
        active: false,
        attempted: true,
        fromEngine: this.engine || "pocketbase",
        toEngine: "rtdb",
        reason: String(reason || "POCKETBASE_UNAVAILABLE"),
        standardCode: ERROR_CODES.ENGINE_UNAVAILABLE,
        error: "RTDB_NOT_CONFIGURED",
        at: Date.now()
      };
      this._recordFailoverEvent({ ...this.failoverState, ok: false });
      log.userActionRequired("Auto-failover to RTDB blocked: RTDB not configured", {
        code: ERROR_CODES.ENGINE_UNAVAILABLE,
        affectsData: true,
        retryable: false
      });
      this._emitConnection({
        connected: false,
        error: this.failoverState.reason,
        standardCode: ERROR_CODES.ENGINE_UNAVAILABLE
      });
      return false;
    }

    this._failoverInFlight = true;
    try {
      let val = null;
      if (this.rtdbRef) {
        const snap = await this.rtdbRef.get();
        val = snap && typeof snap.val === "function" ? snap.val() : null;
      } else if (this.rtdb && this.tournamentSlug) {
        const snap = await this.rtdb.ref(`${this.rtdbPath}/tournaments/${this.tournamentSlug}`).get();
        val = snap && typeof snap.val === "function" ? snap.val() : null;
      } else {
        val = await this._rtdbRestGet(`${this.rtdbPath}/tournaments/${this.tournamentSlug}`, {
          requireAuth: false,
          timeoutMs: 8000
        });
      }

      if (hasValidTournamentPayload(val)) {
        const rtdbNorm = this.normalizeTournament(val);
        const localScored = this.countScoredEntries(this._currentData);
        const rtdbScored = this.countScoredEntries(rtdbNorm);
        const lag = Math.max(0, localScored - rtdbScored);

        this.globalEngine = "rtdb";
        this._lastControlUpdatedAt = this.nowServer();
        this._saveCachedEngineMeta();
        this.failoverState = {
          active: true,
          attempted: true,
          fromEngine: "pocketbase",
          toEngine: "rtdb",
          reason: String(reason || "POCKETBASE_UNAVAILABLE"),
          standardCode: classifyErrorCode(reason),
          error: "",
          standbyLagWarning: lag > 0 ? lag : 0,
          at: Date.now()
        };
        this._recordFailoverEvent({ ...this.failoverState, ok: true });
        log.warn("Auto-failed over from PocketBase to RTDB", {
          code: this.failoverState.standardCode,
          details: { reason: this.failoverState.reason, standbyLagWarning: this.failoverState.standbyLagWarning }
        });
        this._activateEngine("rtdb");
        if (this.onAutoFailover) this.onAutoFailover("rtdb");
        if (typeof this.flushOfflineQueue === "function") {
          this.flushOfflineQueue();
        }
        return true;
      }

      this.failoverState = {
        active: false,
        attempted: true,
        fromEngine: "pocketbase",
        toEngine: "rtdb",
        reason: String(reason || "POCKETBASE_UNAVAILABLE"),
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
        fromEngine: "pocketbase",
        toEngine: "rtdb",
        reason: String(reason || "POCKETBASE_UNAVAILABLE"),
        standardCode: stdCode,
        error: this.lastRtdbError,
        at: Date.now()
      };
      this._recordFailoverEvent({ ...this.failoverState, ok: false });
      log.logError(rtdbErr, { code: stdCode, affectsData: true, details: { target: "rtdb" } });
    } finally {
      this._failoverInFlight = false;
    }

    this._emitConnection({
      connected: false,
      error: String(reason || "POCKETBASE_UNAVAILABLE"),
      standardCode: classifyErrorCode(reason)
    });
    return false;
  },

  async _tryAutoFailoverToPocketBase(reason = "RTDB_ERROR") {
    if (this._failoverInFlight || this.engine !== "rtdb") {
      return false;
    }
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      return false;
    }
    if (!this.isPocketBaseConfigured()) {
      this.failoverState = {
        active: false,
        attempted: true,
        fromEngine: "rtdb",
        toEngine: "pocketbase",
        reason: String(reason || "RTDB_ERROR"),
        standardCode: ERROR_CODES.ENGINE_UNAVAILABLE,
        error: "POCKETBASE_NOT_CONFIGURED",
        at: Date.now()
      };
      this._recordFailoverEvent({ ...this.failoverState, ok: false });
      log.userActionRequired("Auto-failover to PocketBase blocked: PocketBase not configured", {
        code: ERROR_CODES.ENGINE_UNAVAILABLE,
        affectsData: true,
        details: { reason: this.failoverState.reason }
      });
      this._emitConnection({
        connected: false,
        error: this.failoverState.reason,
        standardCode: ERROR_CODES.ENGINE_UNAVAILABLE
      });
      return false;
    }

    this._failoverInFlight = true;
    try {
      const readRes = await this._readEngineSnapshotRaw("pocketbase");
      if (readRes.data) {
        const pbNorm = readRes.data;
        const localScored = this.countScoredEntries(this._currentData);
        const pbScored = this.countScoredEntries(pbNorm);
        const lag = Math.max(0, localScored - pbScored);

        this.globalEngine = "pocketbase";
        this._lastControlUpdatedAt = this.nowServer();
        this._saveCachedEngineMeta();
        this.failoverState = {
          active: true,
          attempted: true,
          fromEngine: "rtdb",
          toEngine: "pocketbase",
          reason: String(reason || "RTDB_ERROR"),
          standardCode: classifyErrorCode(reason),
          error: "",
          standbyLagWarning: lag > 0 ? lag : 0,
          at: Date.now()
        };
        this._recordFailoverEvent({ ...this.failoverState, ok: true });
        log.warn("Auto-failed over from RTDB to PocketBase", {
          code: this.failoverState.standardCode,
          details: { reason: this.failoverState.reason, standbyLagWarning: this.failoverState.standbyLagWarning }
        });
        this._activateEngine("pocketbase");
        if (this.onAutoFailover) this.onAutoFailover("pocketbase");
        if (typeof this.flushOfflineQueue === "function") {
          this.flushOfflineQueue();
        }
        return true;
      }

      this.failoverState = {
        active: false,
        attempted: true,
        fromEngine: "rtdb",
        toEngine: "pocketbase",
        reason: String(reason || "RTDB_ERROR"),
        standardCode: ERROR_CODES.ENGINE_UNAVAILABLE,
        error: "POCKETBASE_PAYLOAD_MISSING",
        at: Date.now()
      };
      this._recordFailoverEvent({ ...this.failoverState, ok: false });
      log.error("Auto-failover to PocketBase failed: payload missing", {
        code: ERROR_CODES.ENGINE_UNAVAILABLE,
        affectsData: true
      });
    } catch (pbErr) {
      this.lastPocketBaseError = pbErr?.standardCode || pbErr?.code || pbErr?.message || "POCKETBASE_ERROR";
      const stdCode = classifyErrorCode(pbErr);
      this.failoverState = {
        active: false,
        attempted: true,
        fromEngine: "rtdb",
        toEngine: "pocketbase",
        reason: String(reason || "RTDB_ERROR"),
        standardCode: stdCode,
        error: this.lastPocketBaseError,
        at: Date.now()
      };
      this._recordFailoverEvent({ ...this.failoverState, ok: false });
      log.logError(pbErr, { code: stdCode, affectsData: true, details: { target: "pocketbase" } });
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
