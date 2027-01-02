/**
 * Hàng đợi lưu điểm offline bền vững trên localStorage (kèm fallback RAM & tự dọn khi đầy bộ nhớ)
 * + bảo vệ timeout ghi mạng, chống race condition và báo lỗi rõ khi Server từ chối.
 */

import { OFFLINE_QUEUE_RETRY_MS, isTransientNetworkError } from "./constants.js";
import { hasScoreValueChanged } from "../audit-service.js";
import { ERROR_CODES, classifyErrorCode, createAppError, normalizeError } from "../../utils/errors.js";
import { appScheduler } from "../lifecycle-scheduler.js";
import { createLogger } from "../../utils/logger.js";

const log = createLogger("offline-queue");
const MAX_REJECTED_HISTORY = 20;
const OFFLINE_QUEUE_MAX_RETRY_DELAY_MS = 60 * 1000;
const OFFLINE_QUEUE_JITTER_RATIO = 0.2;

function mergeQueuedAuditMeta(prevMeta, incomingMeta) {
  if (!prevMeta && !incomingMeta) return undefined;
  if (!prevMeta) return incomingMeta;
  if (!incomingMeta) return prevMeta;

  const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);
  let mergedOld = prevMeta.oldValue;
  if (isObj(prevMeta.oldValue) && isObj(incomingMeta.oldValue)) {
    mergedOld = { ...incomingMeta.oldValue, ...prevMeta.oldValue };
  }
  const mergedPlayersMap = new Map();
  [...(prevMeta.players || []), ...(incomingMeta.players || [])].forEach((p) => {
    if (p && p.id) mergedPlayersMap.set(p.id, p);
  });

  return {
    ...prevMeta,
    ...incomingMeta,
    eventId: prevMeta.eventId || incomingMeta.eventId,
    oldValue: mergedOld,
    players: Array.from(mergedPlayersMap.values()),
    reason: incomingMeta.reason || prevMeta.reason || ""
  };
}

export const offlineQueueMixin = {
  // ==========================================================================
  // LƯU TRỮ LOCALSTORAGE AN TOÀN (TỰ DỌN SNAPSHOT CŨ KHI ĐẦY + CẢNH BÁO)
  // ==========================================================================
  _evictStaleLocalStorage() {
    if (typeof localStorage === "undefined") return;
    try {
      const activeCacheKey = this.tournamentSlug ? this.getCacheStorageKey(this.tournamentSlug) : "";
      const keys = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k) keys.push(k);
      }

      // 1. Cắt bớt danh sách snapshot cục bộ (thường nặng nhất do chứa bản sao full + logo base64)
      keys
        .filter((k) => k.startsWith("dragon_ls_snapshots_"))
        .forEach((k) => {
          try {
            const parsed = JSON.parse(localStorage.getItem(k) || "[]");
            if (!Array.isArray(parsed)) {
              localStorage.removeItem(k);
              return;
            }
            if (parsed.length > 2) {
              const kept = parsed
                .slice()
                .sort(
                  (a, b) =>
                    Number(b?.updatedAt || b?.savedAt || 0) - Number(a?.updatedAt || a?.savedAt || 0)
                )
                .slice(0, 2);
              localStorage.setItem(k, JSON.stringify(kept));
              log.info?.("Evicted stale local snapshots", {
                details: { key: k, before: parsed.length, after: kept.length, reason: "storage_quota" }
              });
            }
          } catch (e) {
            try {
              localStorage.removeItem(k);
            } catch (_) {}
          }
        });

      // 2. Xóa cache của các giải KHÁC (không động vào giải đang mở, hàng đợi offline hay phiên Caddie)
      keys
        .filter((k) => k.startsWith("dragon_ls_cache_") && k !== activeCacheKey)
        .forEach((k) => {
          try {
            localStorage.removeItem(k);
          } catch (e) {}
        });
    } catch (e) {}
  },

  _safeSetLocalStorage(key, serializedValue, { critical = false } = {}) {
    if (typeof localStorage === "undefined") {
      return {
        ok: false,
        error: createAppError(ERROR_CODES.STORAGE_QUOTA, {
          technicalMessage: "LOCAL_STORAGE_UNAVAILABLE",
          affectsData: critical
        })
      };
    }
    try {
      localStorage.setItem(key, serializedValue);
      return { ok: true, error: null };
    } catch (firstErr) {
      log.warn("localStorage setItem failed, attempting cleanup", {
        code: ERROR_CODES.STORAGE_QUOTA,
        details: { key, error: firstErr?.name || firstErr?.message }
      });
      this._evictStaleLocalStorage();
      try {
        localStorage.setItem(key, serializedValue);
        return { ok: true, error: null, evicted: true };
      } catch (retryErr) {
        const norm = normalizeError(retryErr, {
          code: ERROR_CODES.STORAGE_QUOTA,
          affectsData: critical,
          retryable: false
        });
        log.userActionRequired(`localStorage still full for "${key}"`, {
          code: norm.code,
          userMessage: norm.userMessage,
          affectsData: norm.affectsData,
          retryable: false,
          details: { key, error: retryErr?.name || retryErr?.message }
        });
        if (critical && typeof this.onStorageError === "function") {
          try {
            this.onStorageError({
              key,
              errorName: String(retryErr?.name || "StorageError"),
              errorMessage: String(retryErr?.message || ""),
              standardCode: ERROR_CODES.STORAGE_QUOTA,
              code: ERROR_CODES.STORAGE_QUOTA,
              retryable: false,
              affectsData: true,
              userMessage: norm.userMessage
            });
          } catch (_) {}
        }
        return { ok: false, error: retryErr };
      }
    }
  },

  // ==========================================================================
  // HÀNG ĐỢI LƯU ĐIỂM OFFLINE BỀN VỮNG CHO CADDIE VÙNG SÓNG YẾU
  // ==========================================================================
  _nextOfflineOpId() {
    this._offlineOpSeq = (Number(this._offlineOpSeq) || 0) + 1;
    return `op_${Date.now().toString(36)}_${this._offlineOpSeq}`;
  },

  _readOfflineQueue(slug = this.tournamentSlug) {
    if (!slug) return [];
    // Nếu lần ghi localStorage gần nhất bị đầy (QuotaExceededError) -> bản trong RAM mới hơn bản cũ trên localStorage!
    if (this._offlineQueueStorageDirty?.[slug]) {
      const mem = this._memoryOfflineQueues?.[slug];
      return Array.isArray(mem) ? mem.map((item) => ({ ...item })) : [];
    }
    try {
      const raw = localStorage.getItem(this.getOfflineQueueStorageKey(slug));
      if (raw !== null) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          if (!this._memoryOfflineQueues) this._memoryOfflineQueues = {};
          this._memoryOfflineQueues[slug] = parsed.map((item) => ({ ...item }));
          return parsed;
        }
      }
    } catch (e) {
      log.warn("Read offline queue warning, falling back to RAM queue", {
        details: { error: e?.message || String(e) }
      });
    }
    const mem = this._memoryOfflineQueues?.[slug];
    return Array.isArray(mem) ? mem.map((item) => ({ ...item })) : [];
  },

  _writeOfflineQueue(items, slug = this.tournamentSlug) {
    if (!slug) return { ok: true };
    const cleanItems = Array.isArray(items) ? items : [];
    if (!this._memoryOfflineQueues) this._memoryOfflineQueues = {};
    if (!this._offlineQueueStorageDirty) this._offlineQueueStorageDirty = {};
    this._memoryOfflineQueues[slug] = cleanItems.map((item) => ({ ...item }));

    let writeRes = { ok: true };
    if (cleanItems.length === 0) {
      this._offlineQueueStorageDirty[slug] = false;
      try {
        localStorage.removeItem(this.getOfflineQueueStorageKey(slug));
      } catch (e) {
        log.warn("Remove offline queue key warning", {
          details: { error: e?.message || String(e) }
        });
      }
    } else {
      writeRes = this._safeSetLocalStorage(
        this.getOfflineQueueStorageKey(slug),
        JSON.stringify(cleanItems),
        { critical: true }
      );
      this._offlineQueueStorageDirty[slug] = !writeRes.ok;
    }

    if (slug === this.tournamentSlug) {
      this._emitConnection({ connected: this.connected });
      try {
        this._schedulePresenceTelemetrySync?.();
      } catch (e) {}
    }
    return writeRes;
  },

  getOfflineQueueCount(slug = this.tournamentSlug) {
    return this._readOfflineQueue(slug).length;
  },

  isOfflineQueueStorageDirty(slug = this.tournamentSlug) {
    return Boolean(slug && this._offlineQueueStorageDirty?.[slug]);
  },

  getRejectedOfflineMutations(slug = this.tournamentSlug) {
    if (!slug) return [];
    try {
      const raw = localStorage.getItem(this.getRejectedOfflineQueueKey(slug));
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      return [];
    }
  },

  clearRejectedOfflineMutations(slug = this.tournamentSlug) {
    if (!slug) return;
    try {
      localStorage.removeItem(this.getRejectedOfflineQueueKey(slug));
    } catch (e) {}
  },

  _appendRejectedOfflineMutation(op, err, slug = this.tournamentSlug) {
    if (!slug || !op) return null;
    const norm = normalizeError(err, { affectsData: true, retryable: false });
    const errorCode = String(err?.code || norm.code || "SERVER_REJECTED");
    const errorMessage = String(err?.message || norm.userMessage || "Máy chủ từ chối thao tác lưu điểm.");
    const record = {
      ...op,
      rejectedAt: this.nowServer(),
      errorCode,
      errorMessage,
      standardCode: norm.code,
      userMessage: norm.caddieMessage,
      retryable: false,
      affectsData: true
    };
    const prev = this.getRejectedOfflineMutations(slug);
    const next = [record, ...prev].slice(0, MAX_REJECTED_HISTORY);
    this._safeSetLocalStorage(this.getRejectedOfflineQueueKey(slug), JSON.stringify(next), { critical: false });
    if (slug === this.tournamentSlug) {
      try {
        this._schedulePresenceTelemetrySync?.();
        this._emitConnection({ connected: this.connected, error: "OFFLINE_MUTATION_REJECTED" });
      } catch (e) {}
    }
    return { record, count: next.length };
  },

  _enqueueOfflineMutation(op) {
    const slug = this.tournamentSlug;
    if (!slug) return;
    const queue = this._readOfflineQueue(slug);
    const dedupKey = op.dedupKey || `${op.kind}_${Date.now()}`;
    const existingIdx = queue.findIndex((item) => item.dedupKey === dedupKey);
    const freshOpId = this._nextOfflineOpId();
    const now = this.nowServer();

    if (existingIdx >= 0 && op.kind === "flight_hole" && queue[existingIdx].kind === "flight_hole") {
      const prev = queue[existingIdx];
      const mergedAutoStart =
        op.autoStartHole !== undefined && op.autoStartHole !== null
          ? op.autoStartHole
          : prev.autoStartHole ?? null;
      const mergedNextFinishedAt =
        op.nextFinishedAt !== undefined ? op.nextFinishedAt : prev.nextFinishedAt;

      queue[existingIdx] = {
        ...prev,
        ...op,
        opId: freshOpId,
        dedupKey,
        playerStrokeMap: {
          ...(prev.playerStrokeMap || {}),
          ...(op.playerStrokeMap || {})
        },
        options: { ...(prev.options || {}), ...(op.options || {}) },
        autoStartHole: mergedAutoStart,
        nextFinishedAt: mergedNextFinishedAt,
        auditMeta: mergeQueuedAuditMeta(prev.auditMeta, op.auditMeta),
        retryCount: Number(prev.retryCount) || 0,
        queuedAt: now
      };
    } else if (existingIdx >= 0) {
      const prev = queue[existingIdx];
      queue[existingIdx] = {
        ...op,
        opId: freshOpId,
        dedupKey,
        auditMeta: mergeQueuedAuditMeta(prev.auditMeta, op.auditMeta),
        retryCount: Number(prev.retryCount) || 0,
        queuedAt: now
      };
    } else {
      queue.push({ ...op, opId: freshOpId, dedupKey, retryCount: Number(op.retryCount) || 0, queuedAt: now });
    }

    this._writeOfflineQueue(queue, slug);
    this._scheduleOfflineQueueFlush();
  },

  /**
   * Xóa (hoặc cắt bớt các golfer vừa gửi thành công) khỏi hàng đợi offline khi lệnh ghi trực tiếp
   * đã lên Server thành công — ngăn tuyệt đối bản ghi cũ từ timeout 8s trước đó flush đè lên điểm mới!
   */
  _clearOfflineQueueEntry(dedupKey, { slug = this.tournamentSlug, savedPlayerIds = null } = {}) {
    if (!slug || !dedupKey) return false;
    const queue = this._readOfflineQueue(slug);
    const idx = queue.findIndex((item) => item.dedupKey === dedupKey);
    if (idx < 0) return false;

    const existing = queue[idx];
    if (
      existing.kind === "flight_hole" &&
      Array.isArray(savedPlayerIds) &&
      savedPlayerIds.length > 0 &&
      existing.playerStrokeMap &&
      typeof existing.playerStrokeMap === "object"
    ) {
      const nextMap = { ...existing.playerStrokeMap };
      let changed = false;
      savedPlayerIds.forEach((pid) => {
        if (Object.prototype.hasOwnProperty.call(nextMap, pid)) {
          delete nextMap[pid];
          changed = true;
        }
      });
      if (!changed) return false;

      if (Object.keys(nextMap).length === 0) {
        queue.splice(idx, 1);
      } else {
        queue[idx] = {
          ...existing,
          opId: this._nextOfflineOpId(),
          playerStrokeMap: nextMap
        };
      }
      this._writeOfflineQueue(queue, slug);
      return true;
    }

    queue.splice(idx, 1);
    this._writeOfflineQueue(queue, slug);
    return true;
  },

  _applyOfflineQueueOverlay(normalized) {
    if (!normalized || !this.tournamentSlug) return normalized;
    const queue = this._readOfflineQueue(this.tournamentSlug);
    if (queue.length === 0) return normalized;

    for (const op of queue) {
      if (op.kind === "flight_hole") {
        const fl = normalized.flights.find((f) => f.id === op.flightId);
        if (!fl) continue;
        if (!fl.scores) fl.scores = {};
        const hKey = String(op.holeNumber);
        Object.entries(op.playerStrokeMap || {}).forEach(([pid, val]) => {
          if (!fl.scores[pid]) fl.scores[pid] = {};
          if (val !== null && val >= 1 && val <= 25) fl.scores[pid][hKey] = val;
          else delete fl.scores[pid][hKey];
        });
        const effStart = op.autoStartHole ?? op.options?.autoStartHole;
        if (effStart && !fl.startHoleExplicit) {
          fl.startHole = effStart;
        }
        if (op.nextFinishedAt !== undefined) {
          fl.finishedAt = op.nextFinishedAt;
        }
        if (op.updatedAt) {
          fl.updatedAt = Math.max(Number(fl.updatedAt) || 0, Number(op.updatedAt) || 0);
        }
      } else if (op.kind === "flight_start_hole") {
        const fl = normalized.flights.find((f) => f.id === op.flightId);
        if (fl) {
          if (op.resetStartHole) {
            fl.startHole = null;
            fl.startHoleExplicit = false;
          } else {
            fl.startHole = op.startHole;
            fl.startHoleExplicit = true;
          }
          if (op.updatedAt) {
            fl.updatedAt = Math.max(Number(fl.updatedAt) || 0, Number(op.updatedAt) || 0);
          }
        }
      } else if (op.kind === "match_hole") {
        const m = normalized.matches.find((x) => x.id === op.matchId);
        if (!m) continue;
        if (!m.holes) m.holes = {};
        const hKey = String(op.holeNumber);
        if (op.cleanVal) m.holes[hKey] = op.cleanVal;
        else delete m.holes[hKey];
        const effStart = op.autoStartHole ?? op.options?.autoStartHole;
        if (effStart && !m.startHoleExplicit) {
          m.startHole = effStart;
        }
        if (op.resetStartHole && !m.startHoleExplicit) {
          m.startHole = op.resetStartHole;
        }
        if (op.nextFinishedAt !== undefined) m.finishedAt = op.nextFinishedAt;
        if (op.updatedAt) {
          m.updatedAt = Math.max(Number(m.updatedAt) || 0, Number(op.updatedAt) || 0);
        }
      } else if (op.kind === "match_start_hole") {
        const m = normalized.matches.find((x) => x.id === op.matchId);
        if (m) {
          if (op.resetStartHole) {
            m.startHole = null;
            m.startHoleExplicit = false;
          } else {
            m.startHole = op.startHole;
            m.startHoleExplicit = true;
          }
          if (op.updatedAt) {
            m.updatedAt = Math.max(Number(m.updatedAt) || 0, Number(op.updatedAt) || 0);
          }
        }
      }
    }
    return normalized;
  },

  _recordEntityWriteWatermark(entityType, entityId, ts) {
    if (!entityType || !entityId) return;
    const key = `${entityType}:${entityId}`;
    const numTs = Number(ts) || 0;
    if (!this._localEntityWriteWatermarks) this._localEntityWriteWatermarks = {};
    this._localEntityWriteWatermarks[key] = Math.max(
      Number(this._localEntityWriteWatermarks[key]) || 0,
      numTs
    );
  },

  _clearEntityWriteWatermark(entityType, entityId, ts) {
    if (!entityType || !entityId || !this._localEntityWriteWatermarks) return;
    const key = `${entityType}:${entityId}`;
    const cur = Number(this._localEntityWriteWatermarks[key]) || 0;
    if (!ts || cur <= Number(ts)) {
      delete this._localEntityWriteWatermarks[key];
    }
  },

  _resetSnapshotWatermarks() {
    this._localEntityWriteWatermarks = {};
    this._lastServerEntityUpdatedAt = {};
  },

  _guardAgainstStaleSnapshot(incoming, { forceAccept = false } = {}) {
    if (!incoming || typeof incoming !== "object") return incoming;
    if (!this._localEntityWriteWatermarks) this._localEntityWriteWatermarks = {};
    if (!this._lastServerEntityUpdatedAt) this._lastServerEntityUpdatedAt = {};

    const fallbackState = this._currentData || this._serverConfirmedData || null;
    const entityGroups = [
      { type: "flight", prop: "flights" },
      { type: "match", prop: "matches" }
    ];

    let result = incoming;
    let clonedRoot = false;

    for (const { type, prop } of entityGroups) {
      let list = result[prop];
      if (!Array.isArray(list)) continue;
      let clonedList = false;
      const fallbackList = Array.isArray(fallbackState?.[prop]) ? fallbackState[prop] : null;

      for (let i = 0; i < list.length; i++) {
        const item = list[i];
        if (!item || !item.id) continue;
        const key = `${type}:${item.id}`;
        const incomingTs = Number(item.updatedAt) || 0;
        const prevServerTs = Number(this._lastServerEntityUpdatedAt[key]) || 0;
        const localWm = Number(this._localEntityWriteWatermarks[key]) || 0;

        if (!forceAccept) {
          const olderThanLocalWrite = localWm > 0 && incomingTs < localWm;
          const olderThanPrevServer = prevServerTs > 0 && incomingTs > 0 && incomingTs < prevServerTs;
          if (olderThanLocalWrite || olderThanPrevServer) {
            const fallbackItem = fallbackList?.find((x) => x && x.id === item.id);
            const fallbackTs = Number(fallbackItem?.updatedAt) || 0;
            if (fallbackItem && fallbackTs >= incomingTs) {
              if (!clonedRoot) {
                result = { ...result };
                clonedRoot = true;
              }
              if (!clonedList) {
                list = list.slice();
                result[prop] = list;
                clonedList = true;
              }
              list[i] = JSON.parse(JSON.stringify(fallbackItem));
              continue;
            }
          }
        }

        if (incomingTs > 0) {
          this._lastServerEntityUpdatedAt[key] = forceAccept
            ? incomingTs
            : Math.max(prevServerTs, incomingTs);
          if (localWm > 0 && incomingTs >= localWm) {
            delete this._localEntityWriteWatermarks[key];
          }
        } else if (forceAccept && localWm > 0) {
          delete this._localEntityWriteWatermarks[key];
        }
      }
    }

    return result;
  },

  _revertRejectedQueuedOp(op, slug = this.tournamentSlug) {
    if (!op) return;
    if (op.kind === "flight_hole" || op.kind === "flight_start_hole") {
      this._clearEntityWriteWatermark("flight", op.flightId, op.updatedAt);
    } else if (op.kind === "match_hole" || op.kind === "match_start_hole") {
      this._clearEntityWriteWatermark("match", op.matchId, op.updatedAt);
    }

    if (this._serverConfirmedData) {
      const confirmedBase = JSON.parse(JSON.stringify(this._serverConfirmedData));
      const restored = this._applyOfflineQueueOverlay(confirmedBase);
      const saved = this.writeLocal(restored, slug);
      this._deliverData(saved, true);
      return;
    }

    const base = this._cloneCurrent();
    if (op.kind === "flight_hole") {
      const fl = base.flights.find((f) => f.id === op.flightId);
      if (fl) {
        const hKey = String(op.holeNumber);
        const oldMap =
          op.auditMeta?.oldValue && typeof op.auditMeta.oldValue === "object"
            ? op.auditMeta.oldValue
            : null;
        if (!fl.scores) fl.scores = {};
        Object.keys(op.playerStrokeMap || {}).forEach((pid) => {
          if (!fl.scores[pid]) fl.scores[pid] = {};
          const prevVal = oldMap ? oldMap[pid] : undefined;
          if (prevVal !== undefined && prevVal !== null && prevVal >= 1 && prevVal <= 25) {
            fl.scores[pid][hKey] = prevVal;
          } else {
            delete fl.scores[pid][hKey];
          }
        });
      }
    } else if (op.kind === "match_hole") {
      const m = base.matches.find((x) => x.id === op.matchId);
      if (m) {
        const hKey = String(op.holeNumber);
        const oldVal = op.auditMeta?.oldValue;
        if (!m.holes) m.holes = {};
        if (oldVal) m.holes[hKey] = oldVal;
        else delete m.holes[hKey];
      }
    }
    const restored = this._applyOfflineQueueOverlay(base);
    const saved = this.writeLocal(restored, slug);
    this._deliverData(saved, true);
  },

  _computeOfflineQueueRetryDelay(retryCount = 0) {
    const attempt = Math.max(0, Number(retryCount) || 0);
    const base = Math.min(OFFLINE_QUEUE_MAX_RETRY_DELAY_MS, OFFLINE_QUEUE_RETRY_MS * 2 ** Math.min(attempt, 8));
    const jitter = base * OFFLINE_QUEUE_JITTER_RATIO * (Math.random() * 2 - 1);
    return Math.max(250, Math.round(base + jitter));
  },

  _scheduleOfflineQueueFlush(delayMs = OFFLINE_QUEUE_RETRY_MS, { reason = "scheduled" } = {}) {
    const scheduler = this._scheduler || appScheduler;
    scheduler.cancel("offline:flush");
    this._offlineFlushTimer = null;
    if (!this.tournamentSlug || this.mode !== "firebase") return;
    if (this.getOfflineQueueCount() === 0) return;

    const safeDelay = Math.max(250, Number(delayMs) || OFFLINE_QUEUE_RETRY_MS);
    scheduler.scheduleTimeout(
      "offline:flush",
      () => {
        this._offlineFlushTimer = null;
        this.flushOfflineQueue();
      },
      safeDelay,
      { group: "offline" }
    );
    this._offlineFlushTimer = scheduler.getHandle("offline:flush");
    this._offlineFlushTimerReason = reason;
  },

  _removeProcessedOpFromFreshQueue(op, slug) {
    const latestQueue = this._readOfflineQueue(slug);
    const idx = latestQueue.findIndex((item) => {
      if (op.opId && item.opId) return item.opId === op.opId;
      return item.dedupKey === op.dedupKey && item.queuedAt === op.queuedAt;
    });
    if (idx >= 0) {
      latestQueue.splice(idx, 1);
      this._writeOfflineQueue(latestQueue, slug);
      return true;
    }
    // Nếu opId đã đổi (Caddie vừa sửa hố đó với giá trị mới hơn trong lúc đang await gửi bản cũ)
    // -> GIỮ NGUYÊN bản mới trong queue để vòng lặp kế tiếp gửi giá trị mới nhất!
    return false;
  },

  flushOfflineQueue() {
    if (this._flushingOfflineQueuePromise) {
      return this._flushingOfflineQueuePromise;
    }
    if (this._flushingOfflineQueue || this.mode !== "firebase" || !this.tournamentSlug) {
      return Promise.resolve({ flushed: 0, rejected: 0 });
    }
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      this._scheduleOfflineQueueFlush();
      return Promise.resolve({ flushed: 0, rejected: 0 });
    }

    const slugAtStart = this.tournamentSlug;
    if (this._readOfflineQueue(slugAtStart).length === 0) {
      return Promise.resolve({ flushed: 0, rejected: 0 });
    }

    if (!this._completedOfflineOpIds) this._completedOfflineOpIds = new Set();
    this._flushingOfflineQueue = true;

    const runFlush = async () => {
      let flushed = 0;
      let rejected = 0;
      let safetyIterations = 0;
      let stoppedByTransientError = false;
      let stoppedByAuthRequired = false;

      while (this.tournamentSlug === slugAtStart && safetyIterations < 200) {
          safetyIterations++;
          // Luôn đọc lại bản queue mới nhất từ storage trên mỗi vòng lặp để KHÔNG BAO GIỜ ghi đè mất hố mới xếp hàng!
          const currentQueue = this._readOfflineQueue(slugAtStart);
          if (currentQueue.length === 0) break;

          const op = { ...currentQueue[0] };
          if (op.opId && this._completedOfflineOpIds.has(op.opId)) {
            this._removeProcessedOpFromFreshQueue(op, slugAtStart);
            continue;
          }

          try {
            await this._executeQueuedMutationRemote(op);
            if (op.opId) {
              this._completedOfflineOpIds.add(op.opId);
              if (this._completedOfflineOpIds.size > 500) {
                const oldestKey = this._completedOfflineOpIds.values().next().value;
                this._completedOfflineOpIds.delete(oldestKey);
              }
            }
            this._removeProcessedOpFromFreshQueue(op, slugAtStart);
            flushed++;
            if (op.auditMeta && typeof this.recordAuditEvent === "function") {
              const nextVal =
                op.kind === "flight_hole"
                  ? op.playerStrokeMap
                  : op.kind === "match_hole"
                    ? op.cleanVal
                    : op.auditMeta.newValue;
              if (hasScoreValueChanged(op.auditMeta.oldValue, nextVal)) {
                const auditSource =
                  (Number(op.retryCount) || 0) > 0
                    ? "retry"
                    : op.auditMeta.source === "admin_correction"
                      ? "admin_correction"
                      : "offline_queue";
                await this.recordAuditEvent(
                  {
                    ...op.auditMeta,
                    newValue: nextVal,
                    source: auditSource
                  },
                  { slug: slugAtStart }
                );
              }
            }
          } catch (err) {
            if (isTransientNetworkError(err)) {
              stoppedByTransientError = true;
              const latestQ = this._readOfflineQueue(slugAtStart);
              const retryIdx = latestQ.findIndex((item) => item && item.opId === op.opId);
              if (retryIdx >= 0) {
                latestQ[retryIdx] = {
                  ...latestQ[retryIdx],
                  retryCount: (Number(latestQ[retryIdx].retryCount) || 0) + 1
                };
                this._writeOfflineQueue(latestQ, slugAtStart);
              }
              this._scheduleOfflineQueueFlush(
                this._computeOfflineQueueRetryDelay((Number(latestQ[retryIdx]?.retryCount) || 1) - 1),
                { reason: "transient_error" }
              );
              break;
            }
            const errStdCode = classifyErrorCode(err);
            const isFailoverAuthError =
              Boolean(this.failoverState?.active) && errStdCode === ERROR_CODES.PERMISSION_DENIED;
            if (isFailoverAuthError) {
              // Sau auto-failover sang engine dự phòng chưa có phiên PIN -> GIỮ NGUYÊN hàng đợi, tuyệt đối không xóa/hoàn tác điểm!
              stoppedByAuthRequired = true;
              log.warn("Offline queue paused: re-authentication required on failover engine", {
                code: errStdCode,
                details: { engine: this.engine, kind: op.kind }
              });
              this._emitConnection({
                connected: false,
                error: "FAILOVER_REAUTH_REQUIRED",
                standardCode: ERROR_CODES.PERMISSION_DENIED
              });
              break;
            }
            // Lỗi cứng từ Server (VD: PERMISSION_DENIED / giải đã bị khóa) -> lưu vết lỗi + hoàn tác ngay về bản xác nhận của Server + cảnh báo Caddie!
            const rejNorm = log.logError(err, {
              affectsData: true,
              retryable: false,
              details: {
                kind: op.kind,
                flightId: op.flightId || null,
                matchId: op.matchId || null,
                holeNumber: op.holeNumber ?? null
              }
            });
            this._removeProcessedOpFromFreshQueue(op, slugAtStart);
            rejected++;
            const saved = this._appendRejectedOfflineMutation(op, err, slugAtStart);
            this._revertRejectedQueuedOp(op, slugAtStart);
            if (typeof this.onOfflineMutationRejected === "function") {
              try {
                this.onOfflineMutationRejected({
                  op,
                  errorCode: saved?.record?.errorCode || String(err?.code || "SERVER_REJECTED"),
                  errorMessage: saved?.record?.errorMessage || String(err?.message || ""),
                  standardCode: saved?.record?.standardCode || rejNorm.code,
                  userMessage: saved?.record?.userMessage || rejNorm.caddieMessage,
                  retryable: false,
                  affectsData: true,
                  rejectedCount: saved?.count || 1
                });
              } catch (_) {}
            }
          }
        }

      const queueStillHasItems =
        this.tournamentSlug === slugAtStart && this._readOfflineQueue(slugAtStart).length > 0;
      if (queueStillHasItems && safetyIterations >= 200) {
        const nextOp = this._readOfflineQueue(slugAtStart)[0];
        this._scheduleOfflineQueueFlush(
          this._computeOfflineQueueRetryDelay(Number(nextOp?.retryCount) || 0),
          { reason: "limit_reached" }
        );
      }
      if (flushed > 0 && !stoppedByTransientError && !stoppedByAuthRequired) {
        this._emitConnection({ connected: true });
      } else if (stoppedByTransientError) {
        this._emitConnection({ connected: false });
      }
      if (typeof this.flushPendingAuditEvents === "function") {
        await this.flushPendingAuditEvents(slugAtStart).catch(() => {});
      }
      return { flushed, rejected };
    };

    const activePromise = runFlush().finally(() => {
      this._flushingOfflineQueue = false;
      if (this._flushingOfflineQueuePromise === activePromise) {
        this._flushingOfflineQueuePromise = null;
      }
    });
    this._flushingOfflineQueuePromise = activePromise;
    return activePromise;
  },

  async _runRemoteWriteWithOfflineGuard(promiseFactory, timeoutMs = 8000) {
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      throw createAppError(ERROR_CODES.OFFLINE, {
        technicalMessage: "Thiết bị đang ngoại tuyến (offline)",
        retryable: true,
        affectsData: false
      });
    }
    let timer = null;
    try {
      return await Promise.race([
        Promise.resolve().then(promiseFactory),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            reject(
              createAppError(ERROR_CODES.TIMEOUT, {
                technicalMessage: "Hết thời gian chờ kết nối máy chủ (timeout)",
                retryable: true,
                affectsData: false,
                details: { timeoutMs }
              })
            );
          }, timeoutMs);
        })
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  },

  async _executeQueuedMutationRemote(op) {
    const now = this.nowServer();
    const opId = op.opId || "";
    if (op.kind === "flight_hole") {
      await this._writeFlightHoleRemote(
        op.flightId,
        String(op.holeNumber),
        op.playerStrokeMap || {},
        op.autoStartHole ?? null,
        op.nextFinishedAt,
        now,
        opId
      );
      this._recordEntityWriteWatermark("flight", op.flightId, now);
    } else if (op.kind === "flight_start_hole") {
      await this._writeFlightStartHoleRemote(op.flightId, op.startHole, now, opId);
      this._recordEntityWriteWatermark("flight", op.flightId, now);
    } else if (op.kind === "match_hole") {
      await this._writeMatchHoleRemote(
        op.matchId,
        String(op.holeNumber),
        op.cleanVal,
        op.autoStartHole ?? null,
        op.resetStartHole ?? null,
        op.nextFinishedAt,
        now,
        opId
      );
      this._recordEntityWriteWatermark("match", op.matchId, now);
    } else if (op.kind === "match_start_hole") {
      await this._writeMatchStartHoleRemote(op.matchId, op.startHole, now, opId);
      this._recordEntityWriteWatermark("match", op.matchId, now);
    }
  }
};
