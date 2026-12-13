/**
 * Cơ chế tự động failover 2 chiều giữa PocketBase (CHÍNH) <-> Firebase RTDB (DỰ PHÒNG).
 */

import { hasValidTournamentPayload } from "../constants.js";
import { ERROR_CODES, classifyErrorCode } from "../../../utils/errors.js";
import { createLogger } from "../../../utils/logger.js";
import {
  FAILOVER_STATES,
  FAILOVER_DEFAULTS,
  createFailoverStateMachineState,
  recordFailoverFailure,
  markFailoverCommitted,
  recordFailoverRecoveryProbe,
  recordHealthyChecksum,
  computeTournamentParityDigest
} from "../../engine-telemetry.js";

const log = createLogger("sync-failover");
const HEALTHY_CHECKSUM_THROTTLE_MS = 30 * 1000;

export const syncFailoverMixin = {
  _ensureFailoverState() {
    const prev = this.failoverState && typeof this.failoverState === "object" ? this.failoverState : {};
    const normalized = createFailoverStateMachineState(prev);
    if (prev.standardCode) {
      normalized.standardCode = prev.standardCode;
    }
    this.failoverState = normalized;
    return this.failoverState;
  },

  _recordFailoverEvent(entry) {
    if (!entry) return;
    if (!Array.isArray(this.failoverHistory)) {
      this.failoverHistory = [];
    }
    this.failoverHistory.unshift({
      at: Date.now(),
      ...entry
    });
    if (this.failoverHistory.length > 20) {
      this.failoverHistory.length = 20;
    }
  },

  _recordEngineSuccess(engine = this.engine, checksumOrOptions = null, maybeOptions = {}) {
    const cur = this._ensureFailoverState();
    const now = typeof this.nowServer === "function" ? this.nowServer() : Date.now();
    const isOptsArg = Boolean(checksumOrOptions && typeof checksumOrOptions === "object");
    const explicitChecksum = isOptsArg
      ? ""
      : checksumOrOptions
        ? String(checksumOrOptions).trim()
        : "";
    const options = isOptsArg
      ? checksumOrOptions
      : maybeOptions && typeof maybeOptions === "object"
        ? maybeOptions
        : {};

    let effectiveChecksum = explicitChecksum;
    if (!effectiveChecksum && this._currentData) {
      const currentRef = this._currentData;
      const currentRev =
        Number(currentRef.revision ?? currentRef.rev ?? this._tournamentRevision) || 0;
      const dataUnchanged =
        currentRef === this._lastChecksumDataRef && currentRev === this._lastChecksumRevision;
      const withinThrottleWindow =
        Number(this._lastChecksumComputedAt) > 0 &&
        now - Number(this._lastChecksumComputedAt) < HEALTHY_CHECKSUM_THROTTLE_MS;
      const needsChecksum =
        options.forceChecksum === true ||
        cur.status !== FAILOVER_STATES.HEALTHY ||
        !cur.lastKnownGoodChecksum ||
        (!options.notModified && !dataUnchanged && !withinThrottleWindow);
      if (needsChecksum) {
        try {
          effectiveChecksum = computeTournamentParityDigest(currentRef).checksum;
          this._lastChecksumDataRef = currentRef;
          this._lastChecksumRevision = currentRev;
          this._lastChecksumComputedAt = now;
        } catch (_) {}
      }
    }

    let nextState = cur;
    if (
      cur.status === FAILOVER_STATES.DEGRADED ||
      cur.status === FAILOVER_STATES.FAILOVER_PENDING
    ) {
      const recovered = recordFailoverRecoveryProbe(cur, {
        now,
        ok: true,
        reason: `${String(engine || this.engine || "engine").toUpperCase()}_RECOVERED`
      });
      nextState = recovered.state;
      this._recordFailoverEvent({
        from: cur.status,
        to: nextState.status,
        engine: String(engine || this.engine || ""),
        reason: "ENGINE_RECOVERED",
        ok: true
      });
    }

    if (nextState.status === FAILOVER_STATES.HEALTHY && effectiveChecksum) {
      nextState = recordHealthyChecksum(nextState, { checksum: effectiveChecksum, now });
    }

    this.failoverState = nextState;
    return this.failoverState;
  },

  async _reportEngineFailure(engine, err, reason = "", options = {}) {
    const cur = this._ensureFailoverState();
    const now = Number(options.now) || (typeof this.nowServer === "function" ? this.nowServer() : Date.now());
    const targetEngine = String(engine || this.engine || "pocketbase");
    const cleanReason = String(
      reason ||
        err?.standardCode ||
        err?.legacyCode ||
        err?.code ||
        (targetEngine === "rtdb" ? "RTDB_ERROR" : "POCKETBASE_UNAVAILABLE")
    );
    const cleanError = String(err?.message || err?.code || cleanReason);
    const threshold =
      options.immediate === true
        ? 1
        : Math.max(1, Number(options.failureThreshold) || FAILOVER_DEFAULTS.failureThreshold);
    const cooldownMs =
      options.cooldownMs !== undefined ? Math.max(0, Number(options.cooldownMs) || 0) : FAILOVER_DEFAULTS.cooldownMs;

    const baseState = options.ignoreCooldown === true ? { ...cur, cooldownUntil: 0 } : cur;
    const prevStatus = cur.status;
    const transition = recordFailoverFailure(baseState, {
      now,
      reason: cleanReason,
      error: cleanError,
      engine: targetEngine,
      failureThreshold: threshold,
      cooldownMs
    });

    this.failoverState = transition.state;

    if (transition.skippedByCooldown) {
      this._recordFailoverEvent({
        from: prevStatus,
        to: this.failoverState.status,
        engine: targetEngine,
        reason: cleanReason,
        error: cleanError,
        consecutiveFailures: this.failoverState.consecutiveFailures,
        skippedByCooldown: true,
        cooldownUntil: this.failoverState.cooldownUntil,
        ok: false
      });
      log.warn("Failover skipped due to active cooldown", {
        details: {
          engine: targetEngine,
          reason: cleanReason,
          consecutiveFailures: this.failoverState.consecutiveFailures,
          cooldownUntil: this.failoverState.cooldownUntil
        }
      });
    } else if (this.failoverState.status !== prevStatus || transition.shouldTriggerFailover) {
      this._recordFailoverEvent({
        from: prevStatus,
        to: this.failoverState.status,
        engine: targetEngine,
        reason: cleanReason,
        error: cleanError,
        consecutiveFailures: this.failoverState.consecutiveFailures,
        ok: false
      });
      log.warn("Failover state machine transition", {
        details: {
          from: prevStatus,
          to: this.failoverState.status,
          engine: targetEngine,
          reason: cleanReason,
          consecutiveFailures: this.failoverState.consecutiveFailures
        }
      });
    }

    this._bumpStats?.();

    let failedOver = false;
    if (transition.shouldTriggerFailover && options.autoTrigger !== false) {
      if (targetEngine === "pocketbase") {
        failedOver = await this._tryAutoFailoverToRtdb(cleanReason, {
          fromStateMachine: true,
          enforceCooldown: options.ignoreCooldown !== true,
          ignoreCooldown: options.ignoreCooldown === true,
          cooldownMs
        });
      } else if (targetEngine === "rtdb") {
        failedOver = await this._tryAutoFailoverToPocketBase(cleanReason, {
          fromStateMachine: true,
          enforceCooldown: options.ignoreCooldown !== true,
          ignoreCooldown: options.ignoreCooldown === true,
          cooldownMs
        });
      }
    }

    return {
      state: this.failoverState,
      shouldTriggerFailover: transition.shouldTriggerFailover,
      skippedByCooldown: transition.skippedByCooldown,
      failedOver
    };
  },

  async probePrimaryRecovery(options = {}) {
    const cur = this._ensureFailoverState();
    const now = Number(options.now) || (typeof this.nowServer === "function" ? this.nowServer() : Date.now());
    const primaryEngine = String(
      options.primaryEngine || cur.fromEngine || (this.engine === "rtdb" ? "pocketbase" : "rtdb")
    );
    const threshold = Math.max(
      1,
      Number(options.recoverySuccessThreshold) || FAILOVER_DEFAULTS.recoverySuccessThreshold
    );

    let probeOk = false;
    let probeErr = "";
    try {
      const readRes = await this._readEngineSnapshotRaw(primaryEngine);
      probeOk = Boolean(readRes && readRes.supported && readRes.data);
      if (!probeOk) {
        probeErr = readRes?.supported ? "PRIMARY_PAYLOAD_MISSING" : "PRIMARY_NOT_CONFIGURED";
      }
    } catch (err) {
      probeOk = false;
      probeErr = String(err?.standardCode || err?.code || err?.message || "PRIMARY_PROBE_FAILED");
    }

    const prevStatus = cur.status;
    const probeRes = recordFailoverRecoveryProbe(cur, {
      now,
      ok: probeOk,
      reason: probeOk ? "PRIMARY_PROBE_OK" : probeErr,
      recoverySuccessThreshold: threshold,
      keepActiveUntilFailback: options.keepActiveUntilFailback !== false
    });
    this.failoverState = probeRes.state;

    this._recordFailoverEvent({
      from: prevStatus,
      to: this.failoverState.status,
      primaryEngine,
      reason: probeOk ? "PRIMARY_PROBE_OK" : probeErr,
      consecutiveRecoverySuccesses: this.failoverState.consecutiveRecoverySuccesses,
      readyForFailback: probeRes.readyForFailback,
      ok: probeOk
    });
    log.warn("Primary recovery probe evaluated", {
      details: {
        primaryEngine,
        probeOk,
        from: prevStatus,
        to: this.failoverState.status,
        consecutiveRecoverySuccesses: this.failoverState.consecutiveRecoverySuccesses,
        threshold,
        readyForFailback: probeRes.readyForFailback
      }
    });
    this._bumpStats?.();

    return {
      ok: probeOk,
      primaryEngine,
      state: this.failoverState,
      readyForFailback: probeRes.readyForFailback,
      recovered: probeRes.recovered,
      consecutiveRecoverySuccesses: this.failoverState.consecutiveRecoverySuccesses,
      threshold,
      error: probeErr
    };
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

  async _tryAutoFailoverToRtdb(reason = "POCKETBASE_UNAVAILABLE", options = {}) {
    if (this._failoverInFlight || this.engine === "rtdb") {
      return false;
    }
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      return false;
    }

    const curState = this._ensureFailoverState();
    const now = Number(options.now) || (typeof this.nowServer === "function" ? this.nowServer() : Date.now());
    const retryCooldownMs =
      options.cooldownMs !== undefined
        ? Math.max(0, Number(options.cooldownMs) || 0)
        : FAILOVER_DEFAULTS.cooldownMs;
    const shouldEnforceCooldown =
      options.ignoreCooldown !== true &&
      (options.enforceCooldown === true || options.fromStateMachine === true);
    if (
      shouldEnforceCooldown &&
      curState.cooldownUntil > 0 &&
      now < curState.cooldownUntil
    ) {
      this._recordFailoverEvent({
        from: curState.status,
        to: curState.status,
        fromEngine: this.engine || "pocketbase",
        toEngine: "rtdb",
        reason: String(reason || "POCKETBASE_UNAVAILABLE"),
        skippedByCooldown: true,
        cooldownUntil: curState.cooldownUntil,
        ok: false
      });
      return false;
    }

    const canUseRestFailover = Boolean(
      this.isRtdbConfigured() &&
        this.tournamentSlug &&
        this.getRtdbDatabaseUrl() &&
        typeof fetch === "function"
    );
    if (!this.rtdbRef && !this.rtdb && !canUseRestFailover && this.isRtdbConfigured()) {
      await this.ensureFirebaseRuntimeLoaded?.().catch(() => false);
    }
    if (!this.isRtdbConfigured() || (!this.rtdbRef && !this.rtdb && !canUseRestFailover)) {
      this.failoverState = {
        ...curState,
        status: FAILOVER_STATES.DEGRADED,
        active: false,
        attempted: true,
        readyForFailback: false,
        fromEngine: this.engine || "pocketbase",
        toEngine: "rtdb",
        reason: String(reason || "POCKETBASE_UNAVAILABLE"),
        standardCode: ERROR_CODES.ENGINE_UNAVAILABLE,
        error: "RTDB_NOT_CONFIGURED",
        at: now,
        lastTransitionAt: now,
        consecutiveFailures: 0,
        cooldownUntil: now + retryCooldownMs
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
        const cleanReason = String(reason || "POCKETBASE_UNAVAILABLE");
        const prevStatus = curState.status;

        const committed = markFailoverCommitted(curState, {
          now,
          fromEngine: "pocketbase",
          toEngine: "rtdb",
          reason: cleanReason,
          error: "",
          standbyLagWarning: lag > 0 ? lag : 0,
          cooldownMs: options.cooldownMs ?? FAILOVER_DEFAULTS.cooldownMs
        });
        this.failoverState = {
          ...committed,
          standardCode: classifyErrorCode(cleanReason)
        };
        this._recordFailoverEvent({
          from: prevStatus,
          to: FAILOVER_STATES.FAILED_OVER,
          ...this.failoverState,
          ok: true
        });
        log.warn("Auto-failed over from PocketBase to RTDB", {
          code: this.failoverState.standardCode,
          details: {
            from: prevStatus,
            to: this.failoverState.status,
            reason: this.failoverState.reason,
            standbyLagWarning: this.failoverState.standbyLagWarning,
            cooldownUntil: this.failoverState.cooldownUntil
          }
        });
        this._activateEngine("rtdb");
        if (this.onAutoFailover) this.onAutoFailover("rtdb");
        if (typeof this.flushOfflineQueue === "function") {
          this.flushOfflineQueue();
        }
        return true;
      }

      this.failoverState = {
        ...curState,
        status: FAILOVER_STATES.DEGRADED,
        active: false,
        attempted: true,
        readyForFailback: false,
        fromEngine: "pocketbase",
        toEngine: "rtdb",
        reason: String(reason || "POCKETBASE_UNAVAILABLE"),
        standardCode: ERROR_CODES.ENGINE_UNAVAILABLE,
        error: "RTDB_PAYLOAD_MISSING",
        at: now,
        lastTransitionAt: now,
        consecutiveFailures: 0,
        cooldownUntil: now + retryCooldownMs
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
        ...curState,
        status: FAILOVER_STATES.DEGRADED,
        active: false,
        attempted: true,
        readyForFailback: false,
        fromEngine: "pocketbase",
        toEngine: "rtdb",
        reason: String(reason || "POCKETBASE_UNAVAILABLE"),
        standardCode: stdCode,
        error: this.lastRtdbError,
        at: now,
        lastTransitionAt: now,
        consecutiveFailures: 0,
        cooldownUntil: now + retryCooldownMs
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

  async _tryAutoFailoverToPocketBase(reason = "RTDB_ERROR", options = {}) {
    if (this._failoverInFlight || this.engine !== "rtdb") {
      return false;
    }
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      return false;
    }

    const curState = this._ensureFailoverState();
    const now = Number(options.now) || (typeof this.nowServer === "function" ? this.nowServer() : Date.now());
    const retryCooldownMs =
      options.cooldownMs !== undefined
        ? Math.max(0, Number(options.cooldownMs) || 0)
        : FAILOVER_DEFAULTS.cooldownMs;
    const shouldEnforceCooldown =
      options.ignoreCooldown !== true &&
      (options.enforceCooldown === true || options.fromStateMachine === true);
    if (
      shouldEnforceCooldown &&
      curState.cooldownUntil > 0 &&
      now < curState.cooldownUntil
    ) {
      this._recordFailoverEvent({
        from: curState.status,
        to: curState.status,
        fromEngine: "rtdb",
        toEngine: "pocketbase",
        reason: String(reason || "RTDB_ERROR"),
        skippedByCooldown: true,
        cooldownUntil: curState.cooldownUntil,
        ok: false
      });
      return false;
    }

    if (!this.isPocketBaseConfigured()) {
      this.failoverState = {
        ...curState,
        status: FAILOVER_STATES.DEGRADED,
        active: false,
        attempted: true,
        readyForFailback: false,
        fromEngine: "rtdb",
        toEngine: "pocketbase",
        reason: String(reason || "RTDB_ERROR"),
        standardCode: ERROR_CODES.ENGINE_UNAVAILABLE,
        error: "POCKETBASE_NOT_CONFIGURED",
        at: now,
        lastTransitionAt: now,
        consecutiveFailures: 0,
        cooldownUntil: now + retryCooldownMs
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
        const cleanReason = String(reason || "RTDB_ERROR");
        const prevStatus = curState.status;

        const committed = markFailoverCommitted(curState, {
          now,
          fromEngine: "rtdb",
          toEngine: "pocketbase",
          reason: cleanReason,
          error: "",
          standbyLagWarning: lag > 0 ? lag : 0,
          cooldownMs: options.cooldownMs ?? FAILOVER_DEFAULTS.cooldownMs
        });
        this.failoverState = {
          ...committed,
          standardCode: classifyErrorCode(cleanReason)
        };
        this._recordFailoverEvent({
          from: prevStatus,
          to: FAILOVER_STATES.FAILED_OVER,
          ...this.failoverState,
          ok: true
        });
        log.warn("Auto-failed over from RTDB to PocketBase", {
          code: this.failoverState.standardCode,
          details: {
            from: prevStatus,
            to: this.failoverState.status,
            reason: this.failoverState.reason,
            standbyLagWarning: this.failoverState.standbyLagWarning,
            cooldownUntil: this.failoverState.cooldownUntil
          }
        });
        this._activateEngine("pocketbase");
        if (this.onAutoFailover) this.onAutoFailover("pocketbase");
        if (typeof this.flushOfflineQueue === "function") {
          this.flushOfflineQueue();
        }
        return true;
      }

      this.failoverState = {
        ...curState,
        status: FAILOVER_STATES.DEGRADED,
        active: false,
        attempted: true,
        readyForFailback: false,
        fromEngine: "rtdb",
        toEngine: "pocketbase",
        reason: String(reason || "RTDB_ERROR"),
        standardCode: ERROR_CODES.ENGINE_UNAVAILABLE,
        error: "POCKETBASE_PAYLOAD_MISSING",
        at: now,
        lastTransitionAt: now,
        consecutiveFailures: 0,
        cooldownUntil: now + retryCooldownMs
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
        ...curState,
        status: FAILOVER_STATES.DEGRADED,
        active: false,
        attempted: true,
        readyForFailback: false,
        fromEngine: "rtdb",
        toEngine: "pocketbase",
        reason: String(reason || "RTDB_ERROR"),
        standardCode: stdCode,
        error: this.lastPocketBaseError,
        at: now,
        lastTransitionAt: now,
        consecutiveFailures: 0,
        cooldownUntil: now + retryCooldownMs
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
