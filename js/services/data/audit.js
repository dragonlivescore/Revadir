/**
 * Mixin Audit Log bất biến & Chuyển đổi trạng thái kết quả giải đấu (Task P0.2).
 * - Ghi append-only lên PocketBase (`audit_logs`) hoặc Firebase RTDB (`audit_logs/{slug}/{eventId}`)
 *   và bộ nhớ cục bộ.
 * - Idempotent theo `eventId` (retry không tạo event trùng).
 * - Fail-safe: khi ghi audit thất bại, phát cảnh báo `onAuditWriteWarning` và đưa vào hàng đợi retry nếu lỗi mạng tạm.
 */

import { RTDB_SERVER_TIMESTAMP } from "../firebase-lazy.js";
import {
  buildAuditEventRecord,
  canTransitionResultStatus,
  normalizeResultStatus,
  validateAdminCorrectionReason
} from "../audit-service.js";
import { isTransientNetworkError } from "./constants.js";
import { normalizeManualPrizes, MANUAL_PRIZE_CODE_REGEX } from "../../engines/stroke-play/config.js";
import { ERROR_CODES, classifyErrorCode, createAppError } from "../../utils/errors.js";
import { createLogger } from "../../utils/logger.js";

const log = createLogger("audit");
const MAX_LOCAL_AUDIT_EVENTS = 200;
const MAX_WRITTEN_AUDIT_IDS = 300;

function isAlreadyExistsError(err) {
  const code = String(err?.code || "").toLowerCase();
  const legacyCode = String(err?.legacyCode || "").toLowerCase();
  const msg = String(err?.message || "").toLowerCase();
  let dataStr = "";
  try {
    dataStr = JSON.stringify(err?.data || err?.cause?.data || "").toLowerCase();
  } catch (_) {}
  return (
    code.includes("already-exists") ||
    legacyCode.includes("already-exists") ||
    msg.includes("already exists") ||
    dataStr.includes("validation_not_unique") ||
    msg.includes("validation_not_unique") ||
    legacyCode.includes("validation_not_unique")
  );
}

export const auditMixin = {
  _resolveAuditActor() {
    const isAdmin = Boolean(this.clientContext?.adminUnlocked || this.authStatus?.isSystemAdmin);
    const role = isAdmin ? "admin" : "caddie";
    const actorUid =
      this.auth?.currentUser?.uid ||
      this.authStatus?.uid ||
      (isAdmin ? "local_admin" : "local_caddie");
    const actorLabel = String(this.authStatus?.email || "").trim();
    return { actorUid, actorLabel, role };
  },

  _readWrittenAuditIds(slug = this.tournamentSlug) {
    if (!slug || typeof localStorage === "undefined") return [];
    try {
      const raw = localStorage.getItem(this.getWrittenAuditIdsStorageKey(slug));
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      return [];
    }
  },

  _hasWrittenAuditEvent(eventId, slug = this.tournamentSlug) {
    if (!eventId) return false;
    const key = `${slug || ""}:${eventId}`;
    if (this._writtenAuditEventIds?.has(key)) return true;
    const stored = this._readWrittenAuditIds(slug);
    if (stored.includes(eventId)) {
      if (!this._writtenAuditEventIds) this._writtenAuditEventIds = new Set();
      this._writtenAuditEventIds.add(key);
      return true;
    }
    return false;
  },

  _markAuditEventWritten(eventId, slug = this.tournamentSlug) {
    if (!eventId) return;
    if (!this._writtenAuditEventIds) this._writtenAuditEventIds = new Set();
    this._writtenAuditEventIds.add(`${slug || ""}:${eventId}`);
    if (!slug || typeof localStorage === "undefined") return;
    const prev = this._readWrittenAuditIds(slug).filter((id) => id !== eventId);
    prev.unshift(eventId);
    this._safeSetLocalStorage(
      this.getWrittenAuditIdsStorageKey(slug),
      JSON.stringify(prev.slice(0, MAX_WRITTEN_AUDIT_IDS)),
      { critical: false }
    );
  },

  getLocalAuditLogs(slug = this.tournamentSlug) {
    if (!slug || typeof localStorage === "undefined") return [];
    try {
      const raw = localStorage.getItem(this.getAuditLogStorageKey(slug));
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      return [];
    }
  },

  _appendLocalAuditLog(record, slug = this.tournamentSlug) {
    if (!slug || !record || !record.eventId || typeof localStorage === "undefined") return;
    const existing = this.getLocalAuditLogs(slug);
    const idx = existing.findIndex((item) => item && item.eventId === record.eventId);
    let next;
    if (idx >= 0) {
      next = [...existing];
      next[idx] = { ...existing[idx], ...record };
    } else {
      next = [record, ...existing].slice(0, MAX_LOCAL_AUDIT_EVENTS);
    }
    this._safeSetLocalStorage(this.getAuditLogStorageKey(slug), JSON.stringify(next), {
      critical: false
    });
  },

  _readPendingAuditQueue(slug = this.tournamentSlug) {
    if (!slug || typeof localStorage === "undefined") return [];
    try {
      const raw = localStorage.getItem(this.getPendingAuditStorageKey(slug));
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      return [];
    }
  },

  _writePendingAuditQueue(items, slug = this.tournamentSlug) {
    if (!slug || typeof localStorage === "undefined") return;
    const clean = Array.isArray(items) ? items : [];
    if (clean.length === 0) {
      try {
        localStorage.removeItem(this.getPendingAuditStorageKey(slug));
      } catch (e) {}
      return;
    }
    this._safeSetLocalStorage(this.getPendingAuditStorageKey(slug), JSON.stringify(clean), {
      critical: false
    });
  },

  getPendingAuditCount(slug = this.tournamentSlug) {
    return this._readPendingAuditQueue(slug).length;
  },

  _enqueuePendingAuditEvent(record, slug = this.tournamentSlug) {
    if (!slug || !record || !record.eventId) return;
    const queue = this._readPendingAuditQueue(slug);
    const idx = queue.findIndex((item) => item && item.eventId === record.eventId);
    if (idx >= 0) {
      queue[idx] = { ...queue[idx], ...record };
    } else {
      queue.push(record);
    }
    this._writePendingAuditQueue(queue, slug);
  },

  _removePendingAuditEvent(eventId, slug = this.tournamentSlug) {
    if (!slug || !eventId) return;
    const queue = this._readPendingAuditQueue(slug);
    const next = queue.filter((item) => item && item.eventId !== eventId);
    if (next.length !== queue.length) {
      this._writePendingAuditQueue(next, slug);
    }
  },

  _emitAuditWarning(warning) {
    this.lastAuditWarning = warning;
    if (typeof this.onAuditWriteWarning === "function") {
      try {
        this.onAuditWriteWarning(warning);
      } catch (_) {}
    }
  },

  async _persistAuditEventRemote(record) {
    const cleanRecord = { ...record };
    if (this.engine === "pocketbase" && this.isPocketBaseConfigured()) {
      const pbAdapter = await this._loadPocketBaseAdapter();
      if (!this._pbTournamentId && this.tournamentSlug) {
        const pub = await pbAdapter.fetchPublicTournament(this.tournamentSlug).catch(() => null);
        if (pub?.data?.pbId) this._pbTournamentId = String(pub.data.pbId);
      }
      const authState = pbAdapter.getAuthState();
      if (this._pbTournamentId && authState.isAuthenticated) {
        await this._runRemoteWriteWithOfflineGuard(() =>
          pbAdapter.appendAuditLog({
            tournament: this._pbTournamentId,
            slug: this.tournamentSlug,
            eventId: cleanRecord.eventId,
            actorUid: authState.uid || cleanRecord.actorUid || "pb_actor",
            actorLabel: cleanRecord.actorLabel || authState.email || "",
            role: cleanRecord.role === "admin" ? "admin" : "caddie",
            action: String(cleanRecord.action || ""),
            entityType: String(cleanRecord.entityType || ""),
            entityId: String(cleanRecord.entityId || ""),
            clientTimestamp: Number(cleanRecord.clientTimestamp) || Date.now(),
            payload: cleanRecord
          })
        );
        this.stats.pbWrites = (this.stats.pbWrites || 0) + 1;
        this._bumpStats();
        return "pocketbase";
      }
    }

    if (this.engine === "rtdb" || this.rtdbAuditRef || this.rtdb) {
      if (!this.rtdb && !this.rtdbAuditRef && this.isRtdbConfigured?.()) {
        await this.ensureFirebaseRuntimeLoaded?.({ skipTransportRefresh: true }).catch(() => false);
      }
      if (this._isCaddieRestMode?.()) {
        await this._runRemoteWriteWithOfflineGuard(() =>
          this._rtdbRestPut(
            `${this.rtdbPath}/audit_logs/${this.tournamentSlug}/${cleanRecord.eventId}`,
            {
              ...cleanRecord,
              serverTimestamp: RTDB_SERVER_TIMESTAMP
            },
            { requireAuth: true, silent: true, timeoutMs: 8000 }
          )
        );
        this.stats.rtdbWrites++;
        this._bumpStats();
        return "rtdb_rest";
      }

      if (!this.rtdbAuditRef && this._shouldUseRtdbWebSocket?.()) {
        this._ensureRtdbRefs?.();
      }
      if (this.rtdbAuditRef) {
        await this._runRemoteWriteWithOfflineGuard(() =>
          this.rtdbAuditRef.child(cleanRecord.eventId).set({
            ...cleanRecord,
            serverTimestamp: RTDB_SERVER_TIMESTAMP
          })
        );
        this.stats.rtdbWrites++;
        this._bumpStats();
        return "rtdb";
      }
    }

    throw createAppError(ERROR_CODES.OFFLINE, {
      technicalMessage: "AUDIT_REMOTE_UNAVAILABLE",
      retryable: true,
      affectsData: false
    });
  },

  async recordAuditEvent(params, { slug = this.tournamentSlug } = {}) {
    const targetSlug = slug || this.tournamentSlug;
    const actor = this._resolveAuditActor();
    const record = buildAuditEventRecord({
      ...params,
      tournamentSlug: targetSlug,
      actorUid: params?.actorUid || actor.actorUid,
      actorLabel: params?.actorLabel ?? actor.actorLabel,
      role: params?.role || actor.role,
      clientTimestamp: params?.clientTimestamp || this.nowServer()
    });

    if (this._hasWrittenAuditEvent(record.eventId, targetSlug)) {
      return {
        ok: true,
        skippedDuplicate: true,
        eventId: record.eventId,
        event: record
      };
    }

    if (this.mode !== "firebase") {
      record.serverTimestamp = record.serverTimestamp || this.nowServer();
      this._appendLocalAuditLog(record, targetSlug);
      this._markAuditEventWritten(record.eventId, targetSlug);
      return {
        ok: true,
        localOnly: true,
        eventId: record.eventId,
        event: record
      };
    }

    this._appendLocalAuditLog(record, targetSlug);

    try {
      await this._persistAuditEventRemote(record);
      this._markAuditEventWritten(record.eventId, targetSlug);
      this._removePendingAuditEvent(record.eventId, targetSlug);
      this.lastAuditWarning = null;
      return {
        ok: true,
        eventId: record.eventId,
        event: record
      };
    } catch (err) {
      if (isAlreadyExistsError(err)) {
        this._markAuditEventWritten(record.eventId, targetSlug);
        this._removePendingAuditEvent(record.eventId, targetSlug);
        return {
          ok: true,
          skippedDuplicate: true,
          eventId: record.eventId,
          event: record
        };
      }

      const transient = isTransientNetworkError(err);
      if (transient) {
        this._enqueuePendingAuditEvent(record, targetSlug);
      }

      const warning = {
        eventId: record.eventId,
        entityType: record.entityType,
        entityId: record.entityId,
        holeNumber: record.holeNumber,
        errorCode: String(err?.code || "AUDIT_WRITE_FAILED"),
        errorMessage: String(err?.message || "Không ghi được Audit Log lên máy chủ."),
        queuedForRetry: transient,
        at: Date.now()
      };
      this._emitAuditWarning(warning);

      return {
        ok: false,
        warning: true,
        queuedForRetry: transient,
        errorCode: warning.errorCode,
        errorMessage: warning.errorMessage,
        eventId: record.eventId,
        event: record
      };
    }
  },

  async flushPendingAuditEvents(slug = this.tournamentSlug) {
    if (this._flushingAuditQueue || this.mode !== "firebase" || !slug) {
      return { flushed: 0, failed: 0 };
    }
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      return { flushed: 0, failed: 0 };
    }
    const queue = this._readPendingAuditQueue(slug);
    if (queue.length === 0) {
      return { flushed: 0, failed: 0 };
    }

    this._flushingAuditQueue = true;
    let flushed = 0;
    let failed = 0;

    try {
      for (const item of queue) {
        if (this.tournamentSlug && slug !== this.tournamentSlug) break;
        if (!item || !item.eventId) continue;
        if (this._hasWrittenAuditEvent(item.eventId, slug)) {
          this._removePendingAuditEvent(item.eventId, slug);
          continue;
        }
        const retryRecord = buildAuditEventRecord({
          ...item,
          source: item.source === "admin_correction" ? "admin_correction" : "retry"
        });
        try {
          await this._persistAuditEventRemote(retryRecord);
          this._appendLocalAuditLog(retryRecord, slug);
          this._markAuditEventWritten(retryRecord.eventId, slug);
          this._removePendingAuditEvent(retryRecord.eventId, slug);
          flushed++;
        } catch (err) {
          if (isAlreadyExistsError(err)) {
            this._markAuditEventWritten(retryRecord.eventId, slug);
            this._removePendingAuditEvent(retryRecord.eventId, slug);
            flushed++;
            continue;
          }
          if (isTransientNetworkError(err)) {
            break;
          }
          this._removePendingAuditEvent(retryRecord.eventId, slug);
          failed++;
          this._emitAuditWarning({
            eventId: retryRecord.eventId,
            entityType: retryRecord.entityType,
            entityId: retryRecord.entityId,
            holeNumber: retryRecord.holeNumber,
            errorCode: String(err?.code || "AUDIT_WRITE_FAILED"),
            errorMessage: String(err?.message || "Không ghi được Audit Log lên máy chủ."),
            queuedForRetry: false,
            at: Date.now()
          });
        }
      }
      if (flushed > 0 && this.getPendingAuditCount(slug) === 0) {
        this.lastAuditWarning = null;
      }
    } finally {
      this._flushingAuditQueue = false;
    }
    return { flushed, failed };
  },

  async listAuditLogs({ limitCount = 80, entityId = "" } = {}) {
    this._requireAdmin("xem lịch sử thay đổi điểm (Audit Log)");
    const cleanSlug = this.tournamentSlug;
    const byId = new Map();

    this.getLocalAuditLogs(cleanSlug).forEach((ev) => {
      if (ev && ev.eventId) byId.set(ev.eventId, ev);
    });

    if (this.mode === "firebase") {
      if (this.isPocketBaseConfigured()) {
        try {
          const pbAdapter = await this._loadPocketBaseAdapter();
          const res = await pbAdapter.listAuditLogs(cleanSlug, { limit: limitCount });
          const items = Array.isArray(res?.items) ? res.items : [];
          items.forEach((row) => {
            const ev = row?.payload && typeof row.payload === "object" ? row.payload : row;
            if (ev && ev.eventId) byId.set(ev.eventId, buildAuditEventRecord(ev));
          });
        } catch (err) {
          log.warn("listAuditLogs PocketBase error", {
            code: classifyErrorCode(err),
            details: { rawCode: err?.code || "", error: err?.message || "" }
          });
        }
      }

      if (this.engine === "rtdb" && !this.rtdb && !this.rtdbAuditRef && this.isRtdbConfigured?.()) {
        await this.ensureFirebaseRuntimeLoaded?.({ skipTransportRefresh: true }).catch(() => false);
      }
      const rtdbAuditTarget =
        this.rtdbAuditRef ||
        (this.engine === "rtdb" && this.rtdb && cleanSlug
          ? this.rtdb.ref(`${this.rtdbPath}/audit_logs/${cleanSlug}`)
          : null);
      if (rtdbAuditTarget) {
        try {
          const snap = await rtdbAuditTarget
            .orderByChild("clientTimestamp")
            .limitToLast(limitCount)
            .get();
          this.stats.rtdbEvents++;
          this._bumpStats();
          const val = snap && typeof snap.val === "function" ? snap.val() : null;
          if (val && typeof val === "object") {
            Object.entries(val).forEach(([k, item]) => {
              if (!item || typeof item !== "object") return;
              const rec = buildAuditEventRecord({ ...item, eventId: item.eventId || k });
              byId.set(rec.eventId, rec);
            });
          }
        } catch (err) {
          log.warn("listAuditLogs RTDB error", {
            code: classifyErrorCode(err),
            details: { rawCode: err?.code || "", error: err?.message || "" }
          });
        }
      }
    }

    let list = Array.from(byId.values());
    if (entityId && entityId !== "all") {
      list = list.filter((ev) => ev.entityId === entityId);
    }
    list.sort((a, b) => {
      const tb = Number(b.serverTimestamp || b.clientTimestamp) || 0;
      const ta = Number(a.serverTimestamp || a.clientTimestamp) || 0;
      return tb - ta;
    });
    return list.slice(0, limitCount);
  },

  async setTournamentResultStatus(nextStatus, { reason = "", unlockScoring = undefined } = {}) {
    this._requireAdmin("thay đổi trạng thái kết quả giải đấu");
    const current = this._cloneCurrent();
    const prevStatus = normalizeResultStatus(current.settings?.resultStatus, "LIVE");
    const check = canTransitionResultStatus(prevStatus, nextStatus, "admin");
    if (!check.ok) {
      throw createAppError(classifyErrorCode(check.code), {
        legacyCode: check.code,
        message: check.message,
        userMessage: check.message,
        affectsData: false
      });
    }

    let cleanReason = String(reason == null ? "" : reason).trim();
    if (check.requiresReason) {
      const reasonCheck = validateAdminCorrectionReason(cleanReason);
      if (!reasonCheck.ok) {
        throw createAppError(classifyErrorCode(reasonCheck.code), {
          legacyCode: reasonCheck.code,
          message: reasonCheck.message,
          userMessage: reasonCheck.message,
          affectsData: false
        });
      }
      cleanReason = reasonCheck.reason;
    }

    const toStatus = check.toStatus;
    const actor = this._resolveAuditActor();
    const now = this.nowServer();

    let nextScoringLocked = Boolean(current.settings?.scoringLocked);
    if (toStatus === "OFFICIAL" || toStatus === "ARCHIVED") {
      nextScoringLocked = true;
    } else if (unlockScoring === true || (check.requiresReason && toStatus === "LIVE")) {
      nextScoringLocked = false;
    } else if (unlockScoring === false) {
      nextScoringLocked = true;
    }

    const slugAtCall = this.tournamentSlug;
    const genAtCall = this._connectionGen || 0;
    const engineAtCall = this.engine;
    const prevSettings = current.settings && typeof current.settings === "object" ? current.settings : {};
    const statusFieldKeys = [
      "resultStatus",
      "resultStatusUpdatedAt",
      "resultStatusUpdatedBy",
      "resultStatusReason",
      "scoringLocked"
    ];
    const prevFields = {};
    statusFieldKeys.forEach((k) => {
      prevFields[k] = {
        existed: Object.prototype.hasOwnProperty.call(prevSettings, k),
        value: prevSettings[k]
      };
    });

    current.settings = {
      ...current.settings,
      resultStatus: toStatus,
      resultStatusUpdatedAt: now,
      resultStatusUpdatedBy: actor.actorLabel || actor.actorUid || "admin",
      resultStatusReason: cleanReason,
      scoringLocked: nextScoringLocked
    };

    const rtdbUpdates = {
      "settings/resultStatus": toStatus,
      "settings/resultStatusUpdatedAt": now,
      "settings/resultStatusUpdatedBy": current.settings.resultStatusUpdatedBy,
      "settings/resultStatusReason": cleanReason,
      "settings/scoringLocked": nextScoringLocked,
      updatedAt: now
    };
    const controlUpdates = {
      resultStatus: toStatus,
      scoringLocked: nextScoringLocked,
      lockUpdatedAt: now
    };

    const clearedEntities = [];
    const clearedFlightIds = [];
    const clearedMatchIds = [];
    if (toStatus === "OFFICIAL" || toStatus === "ARCHIVED") {
      const clearOverrides = (list, subCol, lockMapKey, idBucket) => {
        const entityType = subCol === "matches" ? "match" : "flight";
        list.forEach((item) => {
          if (item.adminUnlockedOverride) {
            item.adminUnlockedOverride = false;
            idBucket.push(item.id);
            clearedEntities.push({
              entityType,
              entityId: item.id,
              action: "patch",
              meta: { adminUnlockedOverride: false }
            });
            rtdbUpdates[`${subCol}/${item.id}/adminUnlockedOverride`] = false;
            controlUpdates[`${lockMapKey}/${item.id}/adminUnlockedOverride`] = false;
          }
        });
      };
      clearOverrides(current.matches, "matches", "matchLocks", clearedMatchIds);
      clearOverrides(current.flights, "flights", "flightLocks", clearedFlightIds);
    }

    const savedLocal = this.writeLocal(current);
    this._deliverData(savedLocal, true);

    if (this.mode === "firebase") {
      let settingsCommittedRemote = false;
      try {
        if (this.engine === "pocketbase" && this.isPocketBaseConfigured()) {
          await this._writeFullTournamentToPocketBase(this.tournamentSlug, current, {
            includeEntities: false,
            includePins: false
          });
          settingsCommittedRemote = true;
          if (clearedEntities.length > 0) {
            await this._writePocketBaseEntityMeta(this.tournamentSlug, {
              entities: clearedEntities,
              allowInArchived: true
            });
          }
        } else {
          if (!this.rtdb && !this.rtdbRef && this.isRtdbConfigured?.()) {
            await this.ensureFirebaseRuntimeLoaded?.({ skipTransportRefresh: true }).catch(() => false);
          }
          if (!this.rtdbRef && this.rtdb) this._ensureRtdbRefs?.();
          if (this.rtdbRef) {
            await this.rtdbRef.update(rtdbUpdates);
            this.stats.rtdbWrites++;
            this._bumpStats();
          }
          if (this.rtdbControlRef) {
            this.rtdbControlRef.update(controlUpdates).catch(() => {});
          }
        }
      } catch (err) {
        if (
          this.tournamentSlug === slugAtCall &&
          (this._connectionGen || 0) === genAtCall &&
          this.engine === engineAtCall
        ) {
          const latest = this._cloneCurrent();
          if (!latest.settings || typeof latest.settings !== "object") {
            latest.settings = {};
          }
          if (!settingsCommittedRemote) {
            Object.entries(prevFields).forEach(([k, entry]) => {
              if (entry.existed) {
                latest.settings[k] = entry.value;
              } else {
                delete latest.settings[k];
              }
            });
          }
          if (clearedFlightIds.length > 0 && Array.isArray(latest.flights)) {
            const fSet = new Set(clearedFlightIds);
            latest.flights.forEach((f) => {
              if (f && fSet.has(f.id)) f.adminUnlockedOverride = true;
            });
          }
          if (clearedMatchIds.length > 0 && Array.isArray(latest.matches)) {
            const mSet = new Set(clearedMatchIds);
            latest.matches.forEach((m) => {
              if (m && mSet.has(m.id)) m.adminUnlockedOverride = true;
            });
          }
          const rolled = this.writeLocal(latest, { immediate: true });
          this._deliverData(rolled, true);
        }
        if (settingsCommittedRemote) {
          // Bước 1 đã chuyển trạng thái trên Server -> vẫn phải ghi nhận Audit Log trước khi báo lỗi bước 2
          await this.recordAuditEvent({
            entityType: "tournament",
            entityId: "_tournament",
            scope: "result_status",
            holeNumber: null,
            players: [],
            oldValue: prevStatus,
            newValue: toStatus,
            actorUid: actor.actorUid,
            actorLabel: actor.actorLabel,
            role: "admin",
            clientTimestamp: now,
            source: "admin_correction",
            reason: cleanReason
          }).catch(() => {});
        }
        throw err;
      }
    }

    const auditResult = await this.recordAuditEvent({
      entityType: "tournament",
      entityId: "_tournament",
      scope: "result_status",
      holeNumber: null,
      players: [],
      oldValue: prevStatus,
      newValue: toStatus,
      actorUid: actor.actorUid,
      actorLabel: actor.actorLabel,
      role: "admin",
      clientTimestamp: now,
      source: "admin_correction",
      reason: cleanReason
    });

    return {
      ok: true,
      prevStatus,
      nextStatus: toStatus,
      auditResult
    };
  },

  async setManualPrizeOverride({
    prizeCode,
    prizeLabel = "",
    golferId = "",
    golferName = "",
    reason = ""
  } = {}) {
    this._requireAdmin("chỉ định người đạt giải thưởng");
    const cleanCode = String(prizeCode || "").trim();
    if (!MANUAL_PRIZE_CODE_REGEX.test(cleanCode)) {
      throw createAppError(ERROR_CODES.VALIDATION, {
        legacyCode: "INVALID_PRIZE_CODE",
        message: `Mã giải thưởng "${cleanCode}" không hợp lệ.`,
        userMessage: `Mã giải thưởng "${cleanCode}" không hợp lệ.`,
        affectsData: false
      });
    }

    const reasonCheck = validateAdminCorrectionReason(reason);
    if (!reasonCheck.ok) {
      throw createAppError(classifyErrorCode(reasonCheck.code), {
        legacyCode: reasonCheck.code,
        message: reasonCheck.message,
        userMessage: reasonCheck.message,
        affectsData: false
      });
    }
    const cleanReason = reasonCheck.reason.slice(0, 400);
    const cleanGolferId = String(golferId || "").trim();
    const cleanGolferName = String(golferName || "").trim();
    const cleanPrizeLabel = String(prizeLabel || cleanCode).trim();

    const actor = this._resolveAuditActor();
    const now = this.nowServer();
    const slugAtCall = this.tournamentSlug;
    const genAtCall = this._connectionGen || 0;
    const engineAtCall = this.engine;
    const current = this._cloneCurrent();
    const status = normalizeResultStatus(current.settings?.resultStatus, "LIVE");
    if (status === "ARCHIVED" || status === "OFFICIAL") {
      const legacyCode = status === "ARCHIVED" ? "TOURNAMENT_ARCHIVED" : "RESULT_OFFICIAL_LOCKED";
      const msg =
        status === "ARCHIVED"
          ? "Giải đấu đã đóng (ARCHIVED) — vui lòng mở lại trạng thái trước khi chỉnh sửa giải thưởng."
          : "Kết quả đã chốt CHÍNH THỨC (OFFICIAL) — vui lòng mở khóa trạng thái trước khi điều chỉnh người đạt giải.";
      throw createAppError(classifyErrorCode(legacyCode), {
        legacyCode,
        message: msg,
        userMessage: msg,
        affectsData: false
      });
    }

    const prevMap = normalizeManualPrizes(current.settings?.manualPrizes);
    const prevEntry = prevMap[cleanCode] || null;

    const nextMap = { ...prevMap };
    if (cleanGolferId) {
      nextMap[cleanCode] = {
        golferId: cleanGolferId,
        reason: cleanReason,
        updatedAt: now,
        updatedBy: actor.role === "admin" ? "admin" : "caddie"
      };
    } else {
      delete nextMap[cleanCode];
    }

    current.settings = {
      ...current.settings,
      manualPrizes: nextMap
    };

    const savedLocal = this.writeLocal(current);
    this._deliverData(savedLocal, true);

    if (this.mode === "firebase") {
      try {
        if (this.engine === "pocketbase" && this.isPocketBaseConfigured()) {
          await this._writeFullTournamentToPocketBase(this.tournamentSlug, current, {
            includeEntities: false,
            includePins: false
          });
        } else {
          if (!this.rtdb && !this.rtdbRef && this.isRtdbConfigured?.()) {
            await this.ensureFirebaseRuntimeLoaded?.({ skipTransportRefresh: true }).catch(() => false);
          }
          if (!this.rtdbRef && this.rtdb) this._ensureRtdbRefs?.();
          if (this.rtdbRef) {
            await this.rtdbRef.update({
              "settings/manualPrizes": Object.keys(nextMap).length > 0 ? nextMap : null,
              updatedAt: now
            });
            this.stats.rtdbWrites++;
            this._bumpStats();
          }
        }
        if (
          this.tournamentSlug === slugAtCall &&
          (this._connectionGen || 0) === genAtCall &&
          this.engine === engineAtCall
        ) {
          const baseConfirmed = this._serverConfirmedData || savedLocal;
          if (typeof this.patchTournamentSettings === "function") {
            this._serverConfirmedData = this.patchTournamentSettings(baseConfirmed, {
              ...baseConfirmed.settings,
              manualPrizes: nextMap
            });
          } else {
            this._serverConfirmedData = {
              ...baseConfirmed,
              settings: { ...baseConfirmed.settings, manualPrizes: nextMap }
            };
          }
        }
      } catch (err) {
        if (
          this.tournamentSlug === slugAtCall &&
          (this._connectionGen || 0) === genAtCall &&
          this.engine === engineAtCall
        ) {
          const latest = this._cloneCurrent();
          const curMap = { ...normalizeManualPrizes(latest.settings?.manualPrizes) };
          if (prevEntry) {
            curMap[cleanCode] = prevEntry;
          } else {
            delete curMap[cleanCode];
          }
          latest.settings = { ...latest.settings, manualPrizes: curMap };
          const rolled = this.writeLocal(latest, { immediate: true });
          this._deliverData(rolled, true);
        }
        throw err;
      }
    }

    const prevGolferName = prevEntry
      ? current.flights
          ?.flatMap((fl) => fl?.players || [])
          .find((p) => p?.id === prevEntry.golferId)?.name || prevEntry.golferId
      : "";

    const auditResult = await this.recordAuditEvent({
      entityType: "tournament",
      entityId: "_tournament",
      scope: "prize_override",
      holeNumber: null,
      players: cleanGolferId ? [{ id: cleanGolferId, name: cleanGolferName || cleanGolferId }] : [],
      oldValue: prevEntry
        ? {
            prizeCode: cleanCode,
            prizeLabel: cleanPrizeLabel,
            golferId: prevEntry.golferId,
            golferName: prevGolferName,
            reason: prevEntry.reason
          }
        : {
            prizeCode: cleanCode,
            prizeLabel: cleanPrizeLabel,
            mode: "auto"
          },
      newValue: cleanGolferId
        ? {
            prizeCode: cleanCode,
            prizeLabel: cleanPrizeLabel,
            golferId: cleanGolferId,
            golferName: cleanGolferName || cleanGolferId,
            reason: cleanReason
          }
        : {
            prizeCode: cleanCode,
            prizeLabel: cleanPrizeLabel,
            mode: "auto"
          },
      actorUid: actor.actorUid,
      actorLabel: actor.actorLabel,
      role: "admin",
      clientTimestamp: now,
      source: "admin_correction",
      reason: cleanReason
    });

    return {
      ok: true,
      prizeCode: cleanCode,
      manualPrizes: nextMap,
      auditResult
    };
  }
};
