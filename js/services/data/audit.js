/**
 * Mixin Audit Log bất biến & Chuyển đổi trạng thái kết quả giải đấu (Task P0.2).
 * - Ghi append-only lên RTDB (`audit_logs/{slug}/{eventId}`), Firestore (`tournaments/{slug}/audit_logs/{eventId}`),
 *   và bộ nhớ cục bộ.
 * - Idempotent theo `eventId` (retry không tạo event trùng).
 * - Fail-safe: khi ghi audit thất bại, phát cảnh báo `onAuditWriteWarning` và đưa vào hàng đợi retry nếu lỗi mạng tạm.
 */

import { firebase } from "../firebase-adapter.js";
import {
  buildAuditEventRecord,
  canTransitionResultStatus,
  normalizeResultStatus,
  validateAdminCorrectionReason
} from "../audit-service.js";
import { isTransientNetworkError } from "./constants.js";
import { ERROR_CODES, classifyErrorCode, createAppError } from "../../utils/errors.js";
import { createLogger } from "../../utils/logger.js";

const log = createLogger("audit");
const MAX_LOCAL_AUDIT_EVENTS = 200;
const MAX_WRITTEN_AUDIT_IDS = 300;

function isAlreadyExistsError(err) {
  const code = String(err?.code || "").toLowerCase();
  const msg = String(err?.message || "").toLowerCase();
  return code.includes("already-exists") || msg.includes("already exists");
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

    if (this.engine === "rtdb") {
      if (this._isCaddieRestMode?.()) {
        await this._runRemoteWriteWithOfflineGuard(() =>
          this._rtdbRestPut(
            `${this.rtdbPath}/audit_logs/${this.tournamentSlug}/${cleanRecord.eventId}`,
            {
              ...cleanRecord,
              serverTimestamp: { ".sv": "timestamp" }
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
        const svTimestamp = firebase?.database?.ServerValue?.TIMESTAMP ?? this.nowServer();
        await this._runRemoteWriteWithOfflineGuard(() =>
          this.rtdbAuditRef.child(cleanRecord.eventId).set({
            ...cleanRecord,
            serverTimestamp: svTimestamp
          })
        );
        this.stats.rtdbWrites++;
        this._bumpStats();
        return "rtdb";
      }
    }

    if (this.docRef) {
      const fsTimestamp =
        firebase?.firestore?.FieldValue?.serverTimestamp?.() ?? this.nowServer();
      const docPayload = {
        ...cleanRecord,
        serverTimestamp: fsTimestamp
      };
      await this._runRemoteWriteWithOfflineGuard(() =>
        this.docRef.collection("audit_logs").doc(cleanRecord.eventId).set(docPayload)
      );
      this.stats.firestoreWrites++;
      this._bumpStats();

      if (this.isRtdbConfigured()) {
        if (this.rtdbAuditRef) {
          try {
            const svTimestamp = firebase?.database?.ServerValue?.TIMESTAMP ?? this.nowServer();
            Promise.resolve(
              this.rtdbAuditRef.child(cleanRecord.eventId).set({
                ...cleanRecord,
                serverTimestamp: svTimestamp
              })
            ).catch(() => {});
          } catch (_) {}
        } else if (this._canUseAuthenticatedRtdbRest?.() && this.tournamentSlug) {
          this._rtdbRestPut(
            `${this.rtdbPath}/audit_logs/${this.tournamentSlug}/${cleanRecord.eventId}`,
            {
              ...cleanRecord,
              serverTimestamp: { ".sv": "timestamp" }
            },
            { requireAuth: true, silent: true, timeoutMs: 6000 }
          ).catch(() => {});
        }
      }
      return "firestore";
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

    if (this.engine === "pocketbase" && this.isPocketBaseConfigured()) {
      try {
        const pbAdapter = await this._loadPocketBaseAdapter();
        const res = await pbAdapter.listAuditLogs(cleanSlug, { limit: limitCount });
        const items = Array.isArray(res?.items) ? res.items : [];
        items.forEach((row) => {
          const ev = row?.payload && typeof row.payload === "object" ? row.payload : row;
          if (ev && ev.eventId) byId.set(ev.eventId, ev);
        });
      } catch (_) {}
    }

    if (this.mode === "firebase") {
      if (this.engine === "rtdb" && this.rtdbAuditRef) {
        try {
          const snap = await this.rtdbAuditRef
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
      } else if (this.docRef) {
        try {
          const snap = await this.docRef
            .collection("audit_logs")
            .orderBy("clientTimestamp", "desc")
            .limit(limitCount)
            .get();
          this.stats.firestoreReads += snap.size || 1;
          this._bumpStats();
          snap.forEach((doc) => {
            const data = doc.data() || {};
            const rawServerTs = data.serverTimestamp;
            const serverTsMs =
              rawServerTs && typeof rawServerTs.toMillis === "function"
                ? rawServerTs.toMillis()
                : Number(rawServerTs) || null;
            const rec = buildAuditEventRecord({
              ...data,
              eventId: data.eventId || doc.id,
              serverTimestamp: serverTsMs
            });
            byId.set(rec.eventId, rec);
          });
        } catch (err) {
          log.warn("listAuditLogs Firestore error", {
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
    const fsLegacyUpdates = {
      "settings.resultStatus": toStatus,
      "settings.resultStatusUpdatedAt": now,
      "settings.resultStatusUpdatedBy": current.settings.resultStatusUpdatedBy,
      "settings.resultStatusReason": cleanReason,
      "settings.scoringLocked": nextScoringLocked,
      updatedAt: now
    };
    const controlUpdates = {
      resultStatus: toStatus,
      scoringLocked: nextScoringLocked,
      lockUpdatedAt: now
    };

    const subOps = [];
    if (toStatus === "OFFICIAL" || toStatus === "ARCHIVED") {
      const clearOverrides = (list, subCol, lockMapKey) => {
        list.forEach((item) => {
          if (item.adminUnlockedOverride) {
            item.adminUnlockedOverride = false;
            rtdbUpdates[`${subCol}/${item.id}/adminUnlockedOverride`] = false;
            fsLegacyUpdates[`${subCol}.${item.id}.adminUnlockedOverride`] = false;
            controlUpdates[`${lockMapKey}/${item.id}/adminUnlockedOverride`] = false;
            if (this.docRef) {
              subOps.push({
                type: "update",
                ref: this.docRef.collection(subCol).doc(item.id),
                data: { adminUnlockedOverride: false, updatedAt: now }
              });
            }
          }
        });
      };
      clearOverrides(current.matches, "matches", "matchLocks");
      clearOverrides(current.flights, "flights", "flightLocks");
    }

    const savedLocal = this.writeLocal(current);
    this._deliverData(savedLocal, true);

    if (this.mode === "firebase") {
      if (this.engine === "rtdb" && this.rtdbRef) {
        await this.rtdbRef.update(rtdbUpdates);
        this.stats.rtdbWrites++;
        this._bumpStats();
      } else if (this.storageLayout === "sharded_v2" && this.docRef) {
        subOps.unshift({
          type: "update",
          ref: this.docRef,
          data: fsLegacyUpdates
        });
        await this._commitFirestoreOpsInChunks(subOps);
        this._mirrorRtdbSilently((ref) => ref.update(rtdbUpdates));
      } else if (this.docRef) {
        await this.docRef.update(fsLegacyUpdates);
        this.stats.firestoreWrites++;
        this._bumpStats();
        this._mirrorRtdbSilently((ref) => ref.update(rtdbUpdates));
      }

      if (this.rtdbControlRef) {
        this.rtdbControlRef.update(controlUpdates).catch(() => {});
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
  }
};
