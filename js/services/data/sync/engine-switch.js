/**
 * Đối chiếu toàn vẹn 2 DB, chép dự phòng, chuyển đổi nóng & Rollback giữa RTDB <-> Cloud Firestore.
 */

import { normalizeCourseComboId } from "../../../config/courses.js";
import { MatchPlayEngine, normalizeMatchDay } from "../../../engines/match-play-engine.js";
import { StrokePlayEngine, isStrokePlayFormat } from "../../../engines/stroke-play-engine.js";
import { FIRESTORE_COLLECTION, hasValidTournamentPayload } from "../constants.js";
import {
  computeTournamentParityDigest,
  compareEnginePayloads,
  estimatePayloadBytes
} from "../../engine-telemetry.js";
import { ERROR_CODES, createAppError } from "../../../utils/errors.js";

export const syncEngineSwitchMixin = {
  async _readLatestFromEngine(sourceEngine) {
    if (sourceEngine === "pocketbase" && this.isPocketBaseConfigured()) {
      await this.fetchPocketBaseOnce?.(true).catch(() => {});
      if (this._currentData) return this._cloneCurrent();
    } else if (sourceEngine === "firestore" && this.docRef) {
      await this.fetchFirestoreOnce(true).catch(() => {});
      if (this._currentData) return this._cloneCurrent();
    } else if (sourceEngine === "rtdb" && this.rtdbRef) {
      try {
        const snap = await this.rtdbRef.get();
        this.stats.rtdbEvents++;
        this._bumpStats();
        if (hasValidTournamentPayload(snap.val())) {
          return this.normalizeTournament(snap.val());
        }
      } catch (err) {}
    }
    return this._currentData || this.loadLocal();
  },

  countScoredEntries(tournamentData) {
    if (!tournamentData) return 0;
    let total = 0;
    const settings = tournamentData.settings || {};

    if (Array.isArray(tournamentData.matches)) {
      tournamentData.matches.forEach((m) => {
        const day = normalizeMatchDay(m.day);
        total += Object.keys(MatchPlayEngine.normalizeHoles(m.holes, day, settings, m)).length;
      });
    }
    if (Array.isArray(tournamentData.flights)) {
      tournamentData.flights.forEach((fl) => {
        const combo = normalizeCourseComboId(fl.courseCombo || settings.courseCombo || "AB");
        const scores = fl.scores || {};
        Object.keys(scores).forEach((pid) => {
          total += Object.keys(StrokePlayEngine.normalizePlayerScores(scores[pid], combo)).length;
        });
      });
    }
    return total;
  },

  async _readEngineSnapshotRaw(targetEngine) {
    if (targetEngine === "pocketbase") {
      if (!this.isPocketBaseConfigured() || !this.tournamentSlug) {
        return { supported: false, data: null };
      }
      const pbAdapter = await this._loadPocketBaseAdapter();
      try {
        const res = await pbAdapter.fetchPublicTournament(this.tournamentSlug);
        if (!res?.ok || !hasValidTournamentPayload(res.data)) {
          return { supported: true, data: null };
        }
        return { supported: true, data: this.normalizeTournament(res.data) };
      } catch (err) {
        if (err?.cause?.status === 404) {
          return { supported: true, data: null };
        }
        throw err;
      }
    }

    if (targetEngine === "rtdb") {
      if (!this.rtdbRef && this._shouldUseRtdbWebSocket?.()) {
        this._ensureRtdbRefs?.();
      }
      const ref =
        this.rtdbRef ||
        (this.rtdb && this.tournamentSlug
          ? this.rtdb.ref(`${this.rtdbPath}/tournaments/${this.tournamentSlug}`)
          : null);
      if (!ref || typeof ref.get !== "function") {
        return { supported: false, data: null };
      }
      const snap = await ref.get();
      const val = snap && typeof snap.val === "function" ? snap.val() : null;
      this.stats.rtdbEvents++;
      this.stats.rtdbBytesRead = (this.stats.rtdbBytesRead || 0) + estimatePayloadBytes(val);
      this._bumpStats();
      if (!hasValidTournamentPayload(val)) {
        return { supported: true, data: null };
      }
      return { supported: true, data: this.normalizeTournament(val) };
    }

    if (targetEngine === "firestore") {
      const docRef =
        this.docRef ||
        (this.db && this.tournamentSlug
          ? this.db.collection(FIRESTORE_COLLECTION).doc(this.tournamentSlug)
          : null);
      if (!docRef || typeof docRef.get !== "function") {
        return { supported: false, data: null };
      }
      const snap = await docRef.get();
      this.stats.firestoreReads++;
      if (!snap || !snap.exists) {
        this._bumpStats();
        return { supported: true, data: null };
      }
      const root = snap.data() || {};
      if (!hasValidTournamentPayload(root)) {
        this._bumpStats();
        return { supported: true, data: null };
      }
      let fullRaw = root;
      let bytesRead = estimatePayloadBytes(root);
      if (root.storageLayout === "sharded_v2" && typeof docRef.collection === "function") {
        const isStroke = isStrokePlayFormat(root.settings?.formatType);
        const subName = isStroke ? "flights" : "matches";
        const subSnap = await docRef.collection(subName).get();
        this.stats.firestoreReads += Math.max(1, subSnap.size || 0);
        const map = {};
        subSnap.forEach((d) => {
          map[d.id] = { id: d.id, ...d.data() };
        });
        bytesRead += estimatePayloadBytes(map);
        fullRaw = {
          ...root,
          flights: isStroke ? map : {},
          matches: isStroke ? {} : map
        };
      }
      this.stats.firestoreBytesRead = (this.stats.firestoreBytesRead || 0) + bytesRead;
      this._bumpStats();
      return { supported: true, data: this.normalizeTournament(fullRaw) };
    }

    return { supported: false, data: null };
  },

  async _peekTargetScoredEntries(targetEngine) {
    try {
      const readRes = await this._readEngineSnapshotRaw(targetEngine);
      if (readRes.data) {
        return {
          name: readRes.data.settings?.name || "",
          scored: this.countScoredEntries(readRes.data),
          digest: computeTournamentParityDigest(readRes.data)
        };
      }
    } catch (e) {}
    return { name: "", scored: 0, digest: null };
  },

  async verifyEngineParity() {
    this._requireAdmin("kiểm tra khớp dữ liệu giữa 2 Database");
    const activeEngine = this.engine === "firestore" ? "firestore" : "rtdb";
    const standbyEngine = activeEngine === "rtdb" ? "firestore" : "rtdb";

    let sourceNorm = null;
    try {
      const srcRes = await this._readEngineSnapshotRaw(activeEngine);
      sourceNorm = srcRes.data;
    } catch (e) {}
    if (!sourceNorm && this._currentData) {
      sourceNorm = this._cloneCurrent();
    }

    let targetNorm = null;
    let targetReadErr = "";
    try {
      const tgtRes = await this._readEngineSnapshotRaw(standbyEngine);
      targetNorm = tgtRes.data;
    } catch (err) {
      targetReadErr = err?.code || err?.message || "READ_ERROR";
    }

    const parity = compareEnginePayloads(sourceNorm, targetNorm, {
      sourceEngine: activeEngine,
      targetEngine: standbyEngine
    });
    const now = this.nowServer();
    this.standbyState = {
      targetEngine: standbyEngine,
      lastSyncedAt: Number(this.standbyState?.lastSyncedAt) || 0,
      lastParityCheckAt: now,
      verified: Boolean(targetNorm),
      inSync: parity.inSync,
      sourceChecksum: parity.sourceDigest.checksum,
      targetChecksum: targetNorm ? parity.targetDigest.checksum : "",
      scoreLag: parity.scoreLag,
      error: targetReadErr || (!targetNorm ? "TARGET_EMPTY" : "")
    };
    this._bumpStats();
    return parity;
  },

  async syncToStandbyDatabase(currentTournament) {
    this._requireAdmin("đồng bộ dự phòng giữa 2 Database");
    if (typeof this.flushOfflineQueue === "function") {
      await this.flushOfflineQueue().catch(() => {});
    }
    const sourceEngine = this.engine === "firestore" ? "firestore" : "rtdb";
    const targetEngine = sourceEngine === "firestore" ? "rtdb" : "firestore";
    const latest = currentTournament
      ? this.normalizeTournament(currentTournament)
      : await this._readLatestFromEngine(sourceEngine);
    if (!latest) {
      throw createAppError(ERROR_CODES.VALIDATION, {
        message: "Không có dữ liệu giải đấu để đồng bộ.",
        userMessage: "Không có dữ liệu giải đấu để đồng bộ.",
        affectsData: false
      });
    }

    const sourceScored = this.countScoredEntries(latest);
    const targetInfo = await this._peekTargetScoredEntries(targetEngine);
    if (targetInfo.name === latest.settings?.name && targetInfo.scored > sourceScored) {
      const msg = `CHẶN AN TOÀN: ${targetEngine.toUpperCase()} đích đang có ${targetInfo.scored} lượt điểm, nhiều hơn nguồn hiện tại (${sourceScored}). Hãy bấm "Làm mới" trước!`;
      throw createAppError(ERROR_CODES.SAFETY_BLOCK, {
        message: msg,
        userMessage: msg,
        affectsData: false
      });
    }

    await this._writeFullShardedTournamentRemote(this.tournamentSlug, latest, {
      requiredEngine: targetEngine
    });

    const now = this.nowServer();
    let parity = null;
    let verifyErr = "";
    try {
      const targetBack = await this._readEngineSnapshotRaw(targetEngine);
      if (targetBack.supported) {
        parity = compareEnginePayloads(latest, targetBack.data, {
          sourceEngine,
          targetEngine
        });
      }
    } catch (err) {
      verifyErr = err?.code || err?.message || "VERIFY_FAILED";
    }

    const srcDigest = computeTournamentParityDigest(latest);
    this.standbyState = {
      targetEngine,
      lastSyncedAt: now,
      lastParityCheckAt: now,
      verified: Boolean(parity),
      inSync: parity ? parity.inSync : !verifyErr,
      sourceChecksum: srcDigest.checksum,
      targetChecksum: parity ? parity.targetDigest.checksum : srcDigest.checksum,
      scoreLag: parity ? parity.scoreLag : 0,
      error: verifyErr
    };
    this._bumpStats();

    const itemCount = isStrokePlayFormat(latest.settings.formatType)
      ? latest.flights.length
      : latest.matches.length;
    return { targetEngine, itemCount, parity };
  },

  async syncTournamentToPocketBase(currentTournament) {
    this._requireAdmin("chép giải đấu sang PocketBase");
    if (!this.isPocketBaseConfigured()) {
      throw createAppError(ERROR_CODES.ENGINE_UNAVAILABLE, {
        message: "Chưa cấu hình URL PocketBase (window.APP_CONFIG.pocketbaseUrl).",
        userMessage: "Chưa cấu hình địa chỉ máy chủ PocketBase.",
        affectsData: false
      });
    }
    if (typeof this.flushOfflineQueue === "function") {
      await this.flushOfflineQueue().catch(() => {});
    }
    const latest = currentTournament
      ? this.normalizeTournament(currentTournament)
      : await this._readLatestFromEngine(this.engine);
    if (!latest) {
      throw createAppError(ERROR_CODES.VALIDATION, {
        message: "Không có dữ liệu giải đấu để chép sang PocketBase.",
        userMessage: "Không có dữ liệu giải đấu để chép sang PocketBase.",
        affectsData: false
      });
    }
    const res = await this._writeFullTournamentToPocketBase(this.tournamentSlug, latest);
    const itemCount = isStrokePlayFormat(latest.settings.formatType)
      ? latest.flights.length
      : latest.matches.length;
    return { targetEngine: "pocketbase", itemCount, result: res };
  },

  async switchDatabaseEngine(targetEngine, scope = "global", options = {}) {
    this._requireAdmin("chuyển đổi Database");
    if (targetEngine !== "firestore" && targetEngine !== "rtdb" && targetEngine !== "pocketbase") {
      throw createAppError(ERROR_CODES.VALIDATION, {
        message: "Engine không hợp lệ.",
        userMessage: "Engine cơ sở dữ liệu không hợp lệ.",
        affectsData: false
      });
    }
    if (this._switchingEngine) {
      throw createAppError(ERROR_CODES.CONFLICT, {
        message: "Đang xử lý chuyển đổi, vui lòng đợi giây lát...",
        userMessage: "Đang xử lý chuyển đổi, vui lòng đợi giây lát...",
        retryable: true,
        affectsData: false
      });
    }

    this._switchingEngine = true;
    try {
      if (typeof this.flushOfflineQueue === "function") {
        await this.flushOfflineQueue().catch(() => {});
      }

      const previousEngine =
        this.engine === "pocketbase"
          ? "pocketbase"
          : this.engine === "firestore"
            ? "firestore"
            : "rtdb";
      const sourceData = await this._readLatestFromEngine(this.engine);
      if (!sourceData) {
        throw createAppError(ERROR_CODES.VALIDATION, {
          message: "Không tìm thấy dữ liệu giải đấu để đồng bộ sang cơ sở dữ liệu đích.",
          userMessage: "Không tìm thấy dữ liệu giải đấu để đồng bộ sang cơ sở dữ liệu đích.",
          affectsData: false
        });
      }

      const sourceScored = this.countScoredEntries(sourceData);
      const targetInfo = await this._peekTargetScoredEntries(targetEngine);
      if (
        !options.forceOverwrite &&
        targetInfo.name === sourceData.settings?.name &&
        targetInfo.scored > sourceScored
      ) {
        const msg = `CHẶN AN TOÀN: ${targetEngine.toUpperCase()} đang có ${targetInfo.scored} lượt điểm, nhiều hơn dữ liệu nguồn (${sourceScored}). Đã hủy ghi đè để bảo toàn điểm số!`;
        throw createAppError(ERROR_CODES.SAFETY_BLOCK, {
          message: msg,
          userMessage: msg,
          affectsData: false
        });
      }

      const now = this.nowServer();
      const enriched = {
        ...sourceData,
        storageLayout: "sharded_v2",
        settings: {
          ...sourceData.settings,
          ...(scope === "global"
            ? {
                preferredEngine: targetEngine,
                firestoreSyncMode: this.firestoreSyncMode,
                engineUpdatedAt: now
              }
            : {})
        }
      };

      const preSwitchDigest = computeTournamentParityDigest(enriched);
      await this._writeFullShardedTournamentRemote(this.tournamentSlug, enriched, {
        requiredEngine: targetEngine
      });

      // Đọc kiểm chứng ngay trên DB đích trước khi phát tín hiệu chuyển toàn giải!
      let parity = null;
      const verifyRes = await this._readEngineSnapshotRaw(targetEngine).catch((err) => {
        const msg = `Không đọc kiểm chứng được dữ liệu trên ${targetEngine.toUpperCase()}: ${err?.message || err?.code || "READ_ERROR"}`;
        throw createAppError(ERROR_CODES.ENGINE_UNAVAILABLE, {
          message: msg,
          userMessage: msg,
          cause: err,
          retryable: true,
          affectsData: false
        });
      });
      if (verifyRes.supported) {
        if (!verifyRes.data) {
          const msg = `CHẶN AN TOÀN: ${targetEngine.toUpperCase()} chưa trả về dữ liệu sau khi ghi — giữ nguyên engine hiện tại!`;
          throw createAppError(ERROR_CODES.SAFETY_BLOCK, {
            message: msg,
            userMessage: msg,
            affectsData: false
          });
        }
        parity = compareEnginePayloads(enriched, verifyRes.data, {
          sourceEngine: previousEngine,
          targetEngine
        });
        if (!parity.inSync && (parity.missingInTarget.length > 0 || parity.scoreLag > 0)) {
          const msg = `CHẶN AN TOÀN: Kiểm chứng ${targetEngine.toUpperCase()} bị lệch (${parity.summaryText}) — đã giữ nguyên engine hiện tại!`;
          throw createAppError(ERROR_CODES.SAFETY_BLOCK, {
            message: msg,
            userMessage: msg,
            affectsData: false
          });
        }
      }

      if (scope === "device") {
        this.deviceOverrideEngine = targetEngine;
        try {
          localStorage.setItem(this.getEngineOverrideKey(), targetEngine);
        } catch (e) {}
      } else {
        this.deviceOverrideEngine = "";
        this.urlOverrideEngine = "";
        try {
          localStorage.removeItem(this.getEngineOverrideKey());
        } catch (e) {}

        this.globalEngine = targetEngine;
        this._lastControlUpdatedAt = now;
        this._saveCachedEngineMeta();

        if (this.rtdbControlRef) {
          await this.rtdbControlRef
            .update({
              activeEngine: targetEngine,
              firestoreSyncMode: this.firestoreSyncMode,
              updatedAt: now
            })
            .catch(() => {});
        }
      }

      this.lastSwitchRecord = {
        fromEngine: previousEngine,
        toEngine: targetEngine,
        scope,
        switchedAt: now,
        preSwitchChecksum: preSwitchDigest.checksum,
        postSwitchChecksum: parity?.targetDigest?.checksum || preSwitchDigest.checksum,
        parityVerified: Boolean(parity ? parity.inSync : false),
        scoredEntries: sourceScored
      };

      const newStandby = targetEngine === "firestore" ? "rtdb" : "firestore";
      this.standbyState = {
        targetEngine: newStandby,
        lastSyncedAt: now,
        lastParityCheckAt: now,
        verified: Boolean(parity),
        inSync: true,
        sourceChecksum: parity?.targetDigest?.checksum || preSwitchDigest.checksum,
        targetChecksum: preSwitchDigest.checksum,
        scoreLag: 0,
        error: ""
      };

      const savedLocal = this.writeLocal(enriched);
      this.failoverState = {
        active: false,
        attempted: false,
        fromEngine: "",
        toEngine: "",
        reason: "",
        error: "",
        at: 0
      };
      this._deliverData(savedLocal, true);
      this._activateEngine(this.getEffectiveEngine());
      return {
        ok: true,
        engine: this.engine,
        scope,
        parity,
        switchRecord: { ...this.lastSwitchRecord }
      };
    } finally {
      this._switchingEngine = false;
    }
  },

  async rollbackLastEngineSwitch() {
    this._requireAdmin("hoàn tác (rollback) chuyển đổi Database");
    const targetEngine =
      this.lastSwitchRecord?.fromEngine || (this.engine === "firestore" ? "rtdb" : "firestore");
    const scope = this.lastSwitchRecord?.scope || "global";
    const res = await this.switchDatabaseEngine(targetEngine, scope);
    return { ...res, rolledBack: true };
  },

  clearDeviceEngineOverride() {
    this.deviceOverrideEngine = "";
    try {
      localStorage.removeItem(this.getEngineOverrideKey());
    } catch (e) {}
    const next = this.getEffectiveEngine();
    if (next !== this.engine) {
      this._activateEngine(next);
    } else {
      this._emitConnection({ connected: this.connected });
    }
  },

  async setFirestoreReadMode(newSyncMode, broadcastGlobal = true) {
    if (newSyncMode !== "eco" && newSyncMode !== "realtime") return;
    this.firestoreSyncMode = newSyncMode;
    const now = this.nowServer();
    this._lastControlUpdatedAt = now;
    this._saveCachedEngineMeta();

    if (broadcastGlobal && this.rtdbControlRef && this.clientContext.adminUnlocked) {
      this.rtdbControlRef
        .update({
          activeEngine: this.globalEngine,
          firestoreSyncMode: newSyncMode,
          updatedAt: now
        })
        .catch(() => {});
    }

    if (this.engine === "firestore") {
      this._refreshFirestoreTransport();
    }
    this._emitConnection({ connected: this.connected });
  }
};
