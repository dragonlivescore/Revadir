/**
 * Các thao tác ghi dữ liệu Đấu Gậy (Stroke Play — Flight CRUD, Start Hole, Score, Lock, PIN).
 */

import { clampHoleForCombo, normalizeCourseComboId } from "../../config/courses.js";
import { StrokePlayEngine, normalizeSearchKey, normalizeTeamDivisionCode } from "../../engines/stroke-play-engine.js";
import { sanitizeClubName } from "./branding.js";
import { firebase } from "../firebase-adapter.js";
import {
  canActorEditScores,
  generateAuditEventId,
  hasScoreValueChanged,
  validateAdminCorrectionReason
} from "../audit-service.js";
import { isTransientNetworkError } from "./constants.js";
import { ERROR_CODES, classifyErrorCode, createAppError } from "../../utils/errors.js";

export const mutationsStrokeMixin = {
  async upsertFlight(flightObj) {
    this._requireAdmin("thêm/sửa Flight");
    const current = this._cloneCurrent();
    const existing = current.flights.find((f) => f.id === flightObj.id);
    if (existing) {
      // Nếu Flight đã tồn tại -> bắt buộc đi qua updateFlightMeta để TUYỆT ĐỐI KHÔNG ghi đè `scores`!
      return this.updateFlightMeta(existing.id, flightObj);
    }

    const now = this.nowServer();
    const normalizedPin = this._normalizePinValue(flightObj.pin, false);
    const withPin = this._serializeFlight({ ...flightObj, pin: normalizedPin }, current.settings, { includePin: true, updatedAt: now });
    const publicFlight = this._serializeFlight({ ...flightObj, pin: normalizedPin }, current.settings, { includePin: false, updatedAt: now });
    current.flights.push(withPin);

    const savedLocal = this.writeLocal(current);
    this._deliverData(savedLocal, true);

    if (this.mode === "firebase") {
      const isSharded = this.storageLayout === "sharded_v2";
      const entityPayload = isSharded ? publicFlight : withPin;
      if (isSharded) {
        this._shardedEntitiesCache.flights[publicFlight.id] = publicFlight;
      }

      await this._writeEntityPatchRemote({
        subCollection: "flights",
        entityId: entityPayload.id,
        rtdbUpdates: { [`flights/${entityPayload.id}`]: entityPayload, updatedAt: now },
        shardedPatch: publicFlight,
        legacyPatch: { [`flights.${withPin.id}`]: withPin, updatedAt: now },
        shardedMode: "set_merge"
      });

      if (isSharded) {
        await this._ensurePrivateVaultLoaded(this.tournamentSlug);
        await this._syncPinVaultAndClaims(
          this.tournamentSlug,
          this._extractVaultFromNormalized(current, this.tournamentSlug)
        );
      }
    }
  },

  async updateFlightMeta(flightId, metaFields) {
    this._requireAdmin("cập nhật thông tin Flight");
    const current = this._cloneCurrent();
    const existing = current.flights.find((f) => f.id === flightId);
    if (!existing) return;

    const access = canActorEditScores(current.settings?.resultStatus, "admin");
    if (!access.allowed) {
      throw createAppError(classifyErrorCode(access.code), {
        legacyCode: access.code,
        message: access.message,
        userMessage: access.message,
        affectsData: false
      });
    }

    const comboId = normalizeCourseComboId(metaFields.courseCombo || existing.courseCombo || current.settings.courseCombo);
    const flightNumber = Number(metaFields.flightNumber) || existing.flightNumber;
    const cleanPlayers = this.normalizeFlightPlayers(metaFields.players || existing.players);
    const nextPin =
      this._normalizePinValue(metaFields.pin, false) ||
      this._normalizePinValue(existing.pin, false);
    const pinChanged = Boolean(nextPin && nextPin !== this._normalizePinValue(existing.pin, false));

    const publicMeta = {
      order: flightNumber,
      day: Number(metaFields.day) || existing.day || 1,
      flightNumber,
      flightName: String(metaFields.flightName || existing.flightName || `Flight ${String(flightNumber).padStart(2, "0")}`).trim(),
      teeTime: String(metaFields.teeTime ?? existing.teeTime ?? "").trim(),
      courseCombo: comboId,
      startHole: clampHoleForCombo(metaFields.startHole ?? existing.startHole, comboId),
      startHoleExplicit: Boolean(metaFields.startHoleExplicit ?? existing.startHoleExplicit),
      players: cleanPlayers
    };

    Object.assign(existing, publicMeta, { pin: nextPin });

    // Nếu bỏ OB hoặc thêm golfer khiến nhóm chưa đủ 18 hố nữa -> xóa `finishedAt` cũ để không bị auto-lock nhầm trên Firebase Rules
    let clearedFinishedAt = false;
    if (existing.finishedAt) {
      const postEval = StrokePlayEngine.evaluateSingleFlight(existing, current.settings);
      if (!postEval.stats.isFinished) {
        existing.finishedAt = null;
        clearedFinishedAt = true;
      }
    }

    const savedLocal = this.writeLocal(current);
    this._deliverData(savedLocal, true);

    if (this.mode === "firebase") {
      const now = this.nowServer();
      const isSharded = this.storageLayout === "sharded_v2";
      const patchBase = isSharded ? { ...publicMeta, updatedAt: now } : { ...publicMeta, pin: nextPin };
      if (clearedFinishedAt) {
        patchBase.finishedAt = firebase.firestore.FieldValue.delete();
      }
      if (isSharded && this._shardedEntitiesCache.flights[flightId]) {
        Object.assign(this._shardedEntitiesCache.flights[flightId], publicMeta, { updatedAt: now });
        if (clearedFinishedAt) this._shardedEntitiesCache.flights[flightId].finishedAt = null;
      }

      const rtdbUpdates = { updatedAt: now };
      const fsUpdates = { updatedAt: now };
      Object.entries(patchBase).forEach(([k, v]) => {
        rtdbUpdates[`flights/${flightId}/${k}`] = k === "finishedAt" && clearedFinishedAt ? null : v;
        fsUpdates[`flights.${flightId}.${k}`] = v;
      });

      await this._writeEntityPatchRemote({
        subCollection: "flights",
        entityId: flightId,
        rtdbUpdates,
        shardedPatch: patchBase,
        legacyPatch: fsUpdates,
        shardedMode: "set_merge"
      });

      if (clearedFinishedAt && this.rtdbControlRef) {
        this.rtdbControlRef
          .update({
            [`flightLocks/${flightId}/finishedAt`]: null,
            lockUpdatedAt: now
          })
          .catch(() => {});
      }

      if (isSharded && (pinChanged || nextPin)) {
        await this._ensurePrivateVaultLoaded(this.tournamentSlug);
        await this._syncPinVaultAndClaims(
          this.tournamentSlug,
          this._extractVaultFromNormalized(current, this.tournamentSlug)
        );
      }
    }
  },

  async deleteFlight(flightId) {
    this._requireAdmin("xóa Flight");
    const current = this._cloneCurrent();
    current.flights = current.flights.filter((f) => f.id !== flightId);
    const savedLocal = this.writeLocal(current);
    this._deliverData(savedLocal, true);

    if (this.mode === "firebase") {
      const now = this.nowServer();
      const isSharded = this.storageLayout === "sharded_v2";
      if (isSharded) {
        delete this._shardedEntitiesCache.flights[flightId];
      }

      await this._writeEntityPatchRemote({
        subCollection: "flights",
        entityId: flightId,
        rtdbUpdates: { [`flights/${flightId}`]: null, updatedAt: now },
        legacyPatch: {
          [`flights.${flightId}`]: firebase.firestore.FieldValue.delete(),
          updatedAt: now
        },
        shardedMode: "delete"
      });

      if (isSharded) {
        await this._ensurePrivateVaultLoaded(this.tournamentSlug);
        await this._syncPinVaultAndClaims(
          this.tournamentSlug,
          this._extractVaultFromNormalized(current, this.tournamentSlug)
        );
      }
    }
  },

  async _writeFlightStartHoleRemote(flightId, cleanHole, now) {
    // Chỉ ghi đúng nhánh con `flights/{flightId}/*` mà Caddie có quyền trong `database.rules.json`
    const rtdbUpdates = {
      [`flights/${flightId}/startHole`]: cleanHole,
      [`flights/${flightId}/startHoleExplicit`]: true,
      [`flights/${flightId}/updatedAt`]: now
    };
    const shardedPatch = {
      startHole: cleanHole,
      startHoleExplicit: true,
      updatedAt: now
    };
    const legacyPatch = {
      [`flights.${flightId}.startHole`]: cleanHole,
      [`flights.${flightId}.startHoleExplicit`]: true,
      updatedAt: now
    };

    await this._writeEntityPatchRemote({
      subCollection: "flights",
      entityId: flightId,
      rtdbUpdates,
      shardedPatch,
      legacyPatch,
      shardedMode: "update",
      useOfflineGuard: true
    });
  },

  async updateFlightStartHole(flightId, startHole) {
    const current = this._cloneCurrent();
    const target = current.flights.find((f) => f.id === flightId);
    if (!target) return;

    const actor = this._resolveAuditActor();
    const access = canActorEditScores(current.settings?.resultStatus, actor.role);
    if (!access.allowed) {
      throw createAppError(classifyErrorCode(access.code), {
        legacyCode: access.code,
        message: access.message,
        userMessage: access.message,
        affectsData: false
      });
    }

    const now = this.nowServer();
    const flEval = StrokePlayEngine.evaluateSingleFlight(target, current.settings);
    const lockState = StrokePlayEngine.getFlightLockState(target, flEval.stats, current.settings, now);
    if (lockState.isLocked && !(actor.role === "admin" && lockState.reason === "draft")) {
      throw createAppError(ERROR_CODES.LOCKED, {
        legacyCode: "MATCH_LOCKED",
        message: `FLIGHT_LOCKED: ${lockState.label}`,
        userMessage: lockState.label,
        affectsData: false
      });
    }

    const comboId = normalizeCourseComboId(target.courseCombo || current.settings.courseCombo);
    const cleanHole = clampHoleForCombo(startHole, comboId);
    const prevStartHole = target.startHole;
    const prevExplicit = Boolean(target.startHoleExplicit);
    const prevUpdatedAt = target.updatedAt || 0;
    target.startHole = cleanHole;
    target.startHoleExplicit = true;
    target.updatedAt = now;
    this._recordEntityWriteWatermark?.("flight", flightId, now);
    const savedLocal = this.writeLocal(current);
    this._deliverData(savedLocal, true);

    if (this.mode === "firebase") {
      try {
        await this._writeFlightStartHoleRemote(flightId, cleanHole, now);
        this._clearOfflineQueueEntry(`fl_sh_${flightId}`);
      } catch (err) {
        if (isTransientNetworkError(err)) {
          this._enqueueOfflineMutation({
            kind: "flight_start_hole",
            dedupKey: `fl_sh_${flightId}`,
            flightId,
            startHole: cleanHole,
            updatedAt: now
          });
          return;
        }
        this._clearEntityWriteWatermark?.("flight", flightId, now);
        const latestNow = this._cloneCurrent();
        const curFl = latestNow.flights.find((f) => f.id === flightId);
        if (curFl) {
          curFl.startHole = prevStartHole;
          curFl.startHoleExplicit = prevExplicit;
          if ((Number(curFl.updatedAt) || 0) <= now) {
            if (prevUpdatedAt) curFl.updatedAt = prevUpdatedAt;
            else delete curFl.updatedAt;
          }
          const reverted = this.writeLocal(latestNow);
          this._deliverData(reverted, true);
        }
        throw err;
      }
    }
  },

  async _writeFlightHoleRemote(flightId, holeKey, cleanPatch, autoStartHole, nextFinishedAt, now) {
    // Chỉ ghi đúng nhánh con `flights/{flightId}/*` để khớp tuyệt đối quyền Caddie trong `database.rules.json`
    const rtdbUpdates = { [`flights/${flightId}/updatedAt`]: now };
    const shardedPatch = { updatedAt: now };
    const legacyPatch = { updatedAt: now };

    Object.entries(cleanPatch).forEach(([pid, val]) => {
      rtdbUpdates[`flights/${flightId}/scores/${pid}/${holeKey}`] = val;
      const fsVal = val !== null ? val : firebase.firestore.FieldValue.delete();
      shardedPatch[`scores.${pid}.${holeKey}`] = fsVal;
      legacyPatch[`flights.${flightId}.scores.${pid}.${holeKey}`] = fsVal;
    });

    if (autoStartHole !== null) {
      rtdbUpdates[`flights/${flightId}/startHole`] = autoStartHole;
      shardedPatch.startHole = autoStartHole;
      legacyPatch[`flights.${flightId}.startHole`] = autoStartHole;
    }
    if (nextFinishedAt !== undefined) {
      rtdbUpdates[`flights/${flightId}/finishedAt`] = nextFinishedAt;
      const fsFin = nextFinishedAt !== null ? nextFinishedAt : firebase.firestore.FieldValue.delete();
      shardedPatch.finishedAt = fsFin;
      legacyPatch[`flights.${flightId}.finishedAt`] = fsFin;
    }

    await this._writeEntityPatchRemote({
      subCollection: "flights",
      entityId: flightId,
      rtdbUpdates,
      shardedPatch,
      legacyPatch,
      shardedMode: "update",
      useOfflineGuard: true
    });
  },

  async setFlightHoleScores(flightId, holeNumber, playerStrokeMap = {}, options = {}) {
    const optimistic = this._cloneCurrent();
    const target = optimistic.flights.find((f) => f.id === flightId);
    if (!target) return;

    const actor = this._resolveAuditActor();
    const access = canActorEditScores(optimistic.settings?.resultStatus, actor.role);
    if (!access.allowed) {
      throw createAppError(classifyErrorCode(access.code), {
        legacyCode: access.code,
        message: access.message,
        userMessage: access.message,
        affectsData: false
      });
    }

    const now = this.nowServer();
    // Chỉ tính toán đúng 1 Flight thay vì đánh giá lại cả 144 golfer trên toàn giải!
    const preFlEval = StrokePlayEngine.evaluateSingleFlight(target, optimistic.settings);
    const lockState = StrokePlayEngine.getFlightLockState(target, preFlEval.stats, optimistic.settings, now);
    if (lockState.isLocked && !(actor.role === "admin" && lockState.reason === "draft")) {
      throw createAppError(ERROR_CODES.LOCKED, {
        legacyCode: "MATCH_LOCKED",
        message: `FLIGHT_LOCKED: ${lockState.label}`,
        userMessage: lockState.label,
        affectsData: false
      });
    }

    const comboId = normalizeCourseComboId(target.courseCombo || optimistic.settings.courseCombo);
    const cleanHoleNum = clampHoleForCombo(holeNumber, comboId);
    const holeKey = String(cleanHoleNum);

    // Lưu giá trị cũ của riêng hố này để rollback phẫu thuật nếu Server báo khóa
    const prevHoleVals = {};
    const validPlayerIds = new Set(target.players.map((p) => p.id));
    if (!target.scores || typeof target.scores !== "object") {
      target.scores = {};
    }

    const cleanPatch = {};
    let hasAnyWrite = false;
    let hasPositiveStroke = false;

    Object.entries(playerStrokeMap || {}).forEach(([pid, rawVal]) => {
      if (!validPlayerIds.has(pid)) return;
      prevHoleVals[pid] = target.scores?.[pid]?.[holeKey] ?? null;
      const parsed = rawVal === null || rawVal === "" || rawVal === undefined ? null : parseInt(rawVal, 10);
      const val = Number.isFinite(parsed) && parsed >= 1 && parsed <= 25 ? parsed : null;
      cleanPatch[pid] = val;
      hasAnyWrite = true;

      if (!target.scores[pid]) target.scores[pid] = {};
      if (val !== null) {
        target.scores[pid][holeKey] = val;
        hasPositiveStroke = true;
      } else {
        delete target.scores[pid][holeKey];
      }
    });

    if (!hasAnyWrite) return;

    const modifiesExisting = Object.entries(cleanPatch).some(
      ([pid, nextV]) => prevHoleVals[pid] !== null && prevHoleVals[pid] !== nextV
    );
    const isAdminCorrection =
      options.auditSource === "admin_correction" ||
      (actor.role === "admin" && modifiesExisting && !options.allowAdminWithoutReason);

    let cleanReason = String(options.auditReason || "").trim();
    if (isAdminCorrection) {
      const reasonCheck = validateAdminCorrectionReason(cleanReason);
      if (!reasonCheck.ok) {
        throw createAppError(ERROR_CODES.VALIDATION, {
          legacyCode: reasonCheck.code,
          message: reasonCheck.message,
          userMessage: reasonCheck.message,
          affectsData: false
        });
      }
      cleanReason = reasonCheck.reason;
    }

    const auditEventId = options.auditEventId || generateAuditEventId("aud_fl");
    const affectedPlayers = target.players
      .filter((p) => Object.prototype.hasOwnProperty.call(cleanPatch, p.id))
      .map((p) => ({ id: p.id, name: p.name }));
    const auditPayload = {
      eventId: auditEventId,
      entityType: "flight",
      entityId: flightId,
      scope: "hole",
      holeNumber: cleanHoleNum,
      players: affectedPlayers,
      oldValue: { ...prevHoleVals },
      newValue: { ...cleanPatch },
      actorUid: actor.actorUid,
      actorLabel: actor.actorLabel,
      role: actor.role,
      clientTimestamp: now,
      source: isAdminCorrection ? "admin_correction" : options.auditSource || "realtime",
      reason: cleanReason
    };

    const prevStartHole = target.startHole;
    const prevFinishedAt = target.finishedAt || null;
    const prevUpdatedAt = target.updatedAt || 0;
    const shouldApplyAutoStart =
      hasPositiveStroke && options.autoStartHole && !target.startHoleExplicit;
    const autoStartHole = shouldApplyAutoStart
      ? clampHoleForCombo(options.autoStartHole, comboId)
      : null;
    if (autoStartHole !== null) {
      target.startHole = autoStartHole;
    }

    let nextFinishedAt = undefined;
    const postFlEval = StrokePlayEngine.evaluateSingleFlight(target, optimistic.settings);
    if (postFlEval.stats.isFinished) {
      if (!target.finishedAt) {
        nextFinishedAt = now;
        target.finishedAt = now;
      }
    } else if (target.finishedAt) {
      nextFinishedAt = null;
      target.finishedAt = null;
    }

    target.updatedAt = now;
    this._recordEntityWriteWatermark?.("flight", flightId, now);
    const savedLocal = this.writeLocal(optimistic);
    this._deliverData(savedLocal);

    if (this.mode === "firebase") {
      const holeDedupKey = `fl_${flightId}_h_${holeKey}`;
      const savedPlayerIds = Object.keys(cleanPatch);
      try {
        await this._writeFlightHoleRemote(flightId, holeKey, cleanPatch, autoStartHole, nextFinishedAt, now);
        // Xóa bản ghi cũ của đúng các golfer vừa ghi thành công khỏi offlineQueue (ngăn ghi đè ngược sau timeout 8s!)
        this._clearOfflineQueueEntry(holeDedupKey, { savedPlayerIds });
      } catch (err) {
        if (this.engine === "firestore" && this._isQuotaExhaustedError(err) && (this.rtdbRef || this.isRtdbConfigured())) {
          const switched = await this._tryAutoFailoverToRtdb();
          if (switched) {
            await this._writeFlightHoleRemote(flightId, holeKey, cleanPatch, autoStartHole, nextFinishedAt, now);
            this._clearOfflineQueueEntry(holeDedupKey, { savedPlayerIds });
            const auditRes = hasScoreValueChanged(prevHoleVals, cleanPatch)
              ? await this.recordAuditEvent(auditPayload)
              : null;
            return {
              queuedOffline: false,
              auditOk: auditRes ? auditRes.ok : true,
              auditWarning: auditRes ? !auditRes.ok : false,
              auditError: auditRes?.errorCode || "",
              auditEventId
            };
          }
        }

        // Mất sóng / mạng chập chờn trên sân -> xếp vào Offline Queue, giữ nguyên điểm trên màn hình Caddie!
        if (isTransientNetworkError(err)) {
          this._enqueueOfflineMutation({
            kind: "flight_hole",
            dedupKey: holeDedupKey,
            flightId,
            holeNumber: cleanHoleNum,
            playerStrokeMap: cleanPatch,
            autoStartHole,
            nextFinishedAt,
            updatedAt: now,
            options,
            auditMeta: auditPayload
          });
          return { queuedOffline: true, auditEventId };
        }

        // Bị từ chối cứng từ Server (PERMISSION_DENIED / khóa giải) -> chỉ hoàn tác đúng hố `holeKey` này!
        this._clearEntityWriteWatermark?.("flight", flightId, now);
        const latestNow = this._cloneCurrent();
        const curFl = latestNow.flights.find((f) => f.id === flightId);
        if (curFl) {
          Object.entries(prevHoleVals).forEach(([pid, oldV]) => {
            if (!curFl.scores) curFl.scores = {};
            if (!curFl.scores[pid]) curFl.scores[pid] = {};
            if (oldV !== null) curFl.scores[pid][holeKey] = oldV;
            else delete curFl.scores[pid][holeKey];
          });
          if (autoStartHole !== null && !curFl.startHoleExplicit) {
            curFl.startHole = prevStartHole;
          }
          if (nextFinishedAt !== undefined && (curFl.finishedAt || null) === nextFinishedAt) {
            curFl.finishedAt = prevFinishedAt;
          }
          if ((Number(curFl.updatedAt) || 0) <= now) {
            if (prevUpdatedAt) curFl.updatedAt = prevUpdatedAt;
            else delete curFl.updatedAt;
          }
          const reverted = this.writeLocal(latestNow);
          this._deliverData(reverted, true);
        }
        throw err;
      }
    }

    const auditRes = hasScoreValueChanged(prevHoleVals, cleanPatch)
      ? await this.recordAuditEvent(auditPayload)
      : null;
    return {
      queuedOffline: false,
      auditOk: auditRes ? auditRes.ok : true,
      auditWarning: auditRes ? !auditRes.ok : false,
      auditError: auditRes?.errorCode || "",
      auditEventId
    };
  },

  async _writeFlightBulkScoresRemote(flightId, cleanHoles, nextFinishedAt, now) {
    const rtdbUpdates = { [`flights/${flightId}/updatedAt`]: now };
    const shardedPatch = { updatedAt: now };
    const legacyPatch = { updatedAt: now };

    Object.entries(cleanHoles || {}).forEach(([holeKey, pMap]) => {
      Object.entries(pMap || {}).forEach(([pid, val]) => {
        rtdbUpdates[`flights/${flightId}/scores/${pid}/${holeKey}`] = val;
        const fsVal = val !== null ? val : firebase.firestore.FieldValue.delete();
        shardedPatch[`scores.${pid}.${holeKey}`] = fsVal;
        legacyPatch[`flights.${flightId}.scores.${pid}.${holeKey}`] = fsVal;
      });
    });

    if (nextFinishedAt !== undefined) {
      rtdbUpdates[`flights/${flightId}/finishedAt`] = nextFinishedAt;
      const fsFin = nextFinishedAt !== null ? nextFinishedAt : firebase.firestore.FieldValue.delete();
      shardedPatch.finishedAt = fsFin;
      legacyPatch[`flights.${flightId}.finishedAt`] = fsFin;
    }

    await this._writeEntityPatchRemote({
      subCollection: "flights",
      entityId: flightId,
      rtdbUpdates,
      shardedPatch,
      legacyPatch,
      shardedMode: "update",
      useOfflineGuard: true
    });
  },

  /**
   * Ghi gộp nhiều hố của 1 Flight trong ĐÚNG 1 lệnh cập nhật nguyên tử (RTDB / Firestore)
   * + 1 lần render cục bộ + 1 bản ghi Audit Log gom nhóm (dùng cho trang Admin Nhập Điểm Tay).
   */
  async setFlightBulkScores(flightId, holePatchesMap = {}, options = {}) {
    const optimistic = this._cloneCurrent();
    const target = optimistic.flights.find((f) => f.id === flightId);
    if (!target) {
      return { changedCells: 0, holeCount: 0, queuedOffline: false, auditOk: true, auditWarning: false };
    }

    const actor = this._resolveAuditActor();
    const access = canActorEditScores(optimistic.settings?.resultStatus, actor.role);
    if (!access.allowed) {
      throw createAppError(classifyErrorCode(access.code), {
        legacyCode: access.code,
        message: access.message,
        userMessage: access.message,
        affectsData: false
      });
    }

    const now = this.nowServer();
    const preFlEval = StrokePlayEngine.evaluateSingleFlight(target, optimistic.settings);
    const lockState = StrokePlayEngine.getFlightLockState(target, preFlEval.stats, optimistic.settings, now);
    if (lockState.isLocked && !(actor.role === "admin" && lockState.reason === "draft")) {
      throw createAppError(ERROR_CODES.LOCKED, {
        legacyCode: "MATCH_LOCKED",
        message: `FLIGHT_LOCKED: ${lockState.label}`,
        userMessage: lockState.label,
        affectsData: false
      });
    }

    const comboId = normalizeCourseComboId(target.courseCombo || optimistic.settings.courseCombo);
    const validPlayerIds = new Set(target.players.map((p) => p.id));
    if (!target.scores || typeof target.scores !== "object") {
      target.scores = {};
    }

    const cleanHoles = {};
    const prevByHole = {};
    const affectedPlayerIdSet = new Set();
    let changedCells = 0;
    let modifiesExisting = false;

    Object.entries(holePatchesMap || {}).forEach(([rawHole, playerMap]) => {
      if (!playerMap || typeof playerMap !== "object") return;
      const cleanHoleNum = clampHoleForCombo(rawHole, comboId);
      const holeKey = String(cleanHoleNum);

      Object.entries(playerMap).forEach(([pid, rawVal]) => {
        if (!validPlayerIds.has(pid)) return;
        const prevVal = target.scores?.[pid]?.[holeKey] ?? null;
        const parsed = rawVal === null || rawVal === "" || rawVal === undefined ? null : parseInt(rawVal, 10);
        const val = Number.isFinite(parsed) && parsed >= 1 && parsed <= 25 ? parsed : null;
        if (prevVal === val) return;

        if (!cleanHoles[holeKey]) cleanHoles[holeKey] = {};
        if (!prevByHole[holeKey]) prevByHole[holeKey] = {};
        cleanHoles[holeKey][pid] = val;
        prevByHole[holeKey][pid] = prevVal;
        affectedPlayerIdSet.add(pid);
        changedCells++;
        if (prevVal !== null) modifiesExisting = true;

        if (!target.scores[pid]) target.scores[pid] = {};
        if (val !== null) target.scores[pid][holeKey] = val;
        else delete target.scores[pid][holeKey];
      });
    });

    const holeKeys = Object.keys(cleanHoles).sort((a, b) => Number(a) - Number(b));
    if (changedCells === 0 || holeKeys.length === 0) {
      return { changedCells: 0, holeCount: 0, queuedOffline: false, auditOk: true, auditWarning: false };
    }

    const isAdminCorrection =
      options.auditSource === "admin_correction" ||
      (actor.role === "admin" && modifiesExisting && !options.allowAdminWithoutReason);

    let cleanReason = String(options.auditReason || "").trim();
    if (isAdminCorrection) {
      const reasonCheck = validateAdminCorrectionReason(cleanReason);
      if (!reasonCheck.ok) {
        throw createAppError(ERROR_CODES.VALIDATION, {
          legacyCode: reasonCheck.code,
          message: reasonCheck.message,
          userMessage: reasonCheck.message,
          affectsData: false
        });
      }
      cleanReason = reasonCheck.reason;
    }

    const auditEventId = options.auditEventId || generateAuditEventId("aud_flb");
    const affectedPlayers = target.players
      .filter((p) => affectedPlayerIdSet.has(p.id))
      .map((p) => ({ id: p.id, name: p.name }));
    const isSingleHole = holeKeys.length === 1;
    const singleHoleKey = isSingleHole ? holeKeys[0] : null;

    // Gắn tiền tố `h` cho key hố trong `flight_bulk` để Firebase RTDB không ép object thành mảng thưa khi đọc lại
    const toRtdbSafeHoleMap = (srcMap) => {
      const out = {};
      Object.entries(srcMap || {}).forEach(([hk, pMap]) => {
        const inner = {};
        Object.entries(pMap || {}).forEach(([pid, v]) => {
          inner[pid] = v === null || v === undefined ? "" : v;
        });
        out[`h${hk}`] = inner;
      });
      return out;
    };

    const auditPayload = {
      eventId: auditEventId,
      entityType: "flight",
      entityId: flightId,
      scope: isSingleHole ? "hole" : "flight_bulk",
      holeNumber: isSingleHole ? Number(singleHoleKey) : null,
      players: affectedPlayers,
      oldValue: isSingleHole ? { ...prevByHole[singleHoleKey] } : toRtdbSafeHoleMap(prevByHole),
      newValue: isSingleHole ? { ...cleanHoles[singleHoleKey] } : toRtdbSafeHoleMap(cleanHoles),
      actorUid: actor.actorUid,
      actorLabel: actor.actorLabel,
      role: actor.role,
      clientTimestamp: now,
      source: isAdminCorrection ? "admin_correction" : options.auditSource || "realtime",
      reason: cleanReason
    };

    const prevFinishedAt = target.finishedAt || null;
    const prevUpdatedAt = target.updatedAt || 0;
    let nextFinishedAt = undefined;
    const postFlEval = StrokePlayEngine.evaluateSingleFlight(target, optimistic.settings);
    if (postFlEval.stats.isFinished) {
      if (!target.finishedAt) {
        nextFinishedAt = now;
        target.finishedAt = now;
      }
    } else if (target.finishedAt) {
      nextFinishedAt = null;
      target.finishedAt = null;
    }

    target.updatedAt = now;
    this._recordEntityWriteWatermark?.("flight", flightId, now);
    const savedLocal = this.writeLocal(optimistic);
    this._deliverData(savedLocal);

    const clearQueueForAllHoles = () => {
      holeKeys.forEach((hk) => {
        this._clearOfflineQueueEntry?.(`fl_${flightId}_h_${hk}`, {
          savedPlayerIds: Object.keys(cleanHoles[hk])
        });
      });
    };

    if (this.mode === "firebase") {
      try {
        await this._writeFlightBulkScoresRemote(flightId, cleanHoles, nextFinishedAt, now);
        clearQueueForAllHoles();
      } catch (err) {
        if (this.engine === "firestore" && this._isQuotaExhaustedError(err) && (this.rtdbRef || this.isRtdbConfigured())) {
          const switched = await this._tryAutoFailoverToRtdb();
          if (switched) {
            await this._writeFlightBulkScoresRemote(flightId, cleanHoles, nextFinishedAt, now);
            clearQueueForAllHoles();
            const auditRes = await this.recordAuditEvent(auditPayload);
            return {
              changedCells,
              holeCount: holeKeys.length,
              queuedOffline: false,
              auditOk: auditRes ? auditRes.ok : true,
              auditWarning: auditRes ? !auditRes.ok : false,
              auditError: auditRes?.errorCode || "",
              auditEventId
            };
          }
        }

        if (isTransientNetworkError(err)) {
          holeKeys.forEach((hk, idx) => {
            const pMap = cleanHoles[hk];
            const prevMap = prevByHole[hk];
            const holeModifies = Object.entries(pMap).some(([pid, v]) => prevMap[pid] !== null && prevMap[pid] !== v);
            const holeAuditId = isSingleHole ? auditEventId : generateAuditEventId("aud_fl");
            this._enqueueOfflineMutation({
              kind: "flight_hole",
              dedupKey: `fl_${flightId}_h_${hk}`,
              flightId,
              holeNumber: Number(hk),
              playerStrokeMap: pMap,
              autoStartHole: null,
              nextFinishedAt: idx === holeKeys.length - 1 ? nextFinishedAt : undefined,
              updatedAt: now,
              options: holeModifies ? { auditSource: "admin_correction", auditReason: cleanReason } : {},
              auditMeta: {
                eventId: holeAuditId,
                entityType: "flight",
                entityId: flightId,
                scope: "hole",
                holeNumber: Number(hk),
                players: target.players
                  .filter((p) => Object.prototype.hasOwnProperty.call(pMap, p.id))
                  .map((p) => ({ id: p.id, name: p.name })),
                oldValue: { ...prevMap },
                newValue: { ...pMap },
                actorUid: actor.actorUid,
                actorLabel: actor.actorLabel,
                role: actor.role,
                clientTimestamp: now,
                source: holeModifies ? "admin_correction" : options.auditSource || "realtime",
                reason: holeModifies ? cleanReason : ""
              }
            });
          });
          return {
            changedCells,
            holeCount: holeKeys.length,
            queuedOffline: true,
            auditOk: true,
            auditWarning: false,
            auditEventId
          };
        }

        // Từ chối cứng từ Server -> hoàn tác đúng các ô đã chạm trong lần lưu gộp này
        this._clearEntityWriteWatermark?.("flight", flightId, now);
        const latestNow = this._cloneCurrent();
        const curFl = latestNow.flights.find((f) => f.id === flightId);
        if (curFl) {
          if (!curFl.scores) curFl.scores = {};
          holeKeys.forEach((hk) => {
            Object.entries(prevByHole[hk]).forEach(([pid, oldV]) => {
              if (!curFl.scores[pid]) curFl.scores[pid] = {};
              if (oldV !== null) curFl.scores[pid][hk] = oldV;
              else delete curFl.scores[pid][hk];
            });
          });
          if (nextFinishedAt !== undefined && (curFl.finishedAt || null) === nextFinishedAt) {
            curFl.finishedAt = prevFinishedAt;
          }
          if ((Number(curFl.updatedAt) || 0) <= now) {
            if (prevUpdatedAt) curFl.updatedAt = prevUpdatedAt;
            else delete curFl.updatedAt;
          }
          const reverted = this.writeLocal(latestNow);
          this._deliverData(reverted, true);
        }
        throw err;
      }
    }

    const auditRes = await this.recordAuditEvent(auditPayload);
    return {
      changedCells,
      holeCount: holeKeys.length,
      queuedOffline: false,
      auditOk: auditRes ? auditRes.ok : true,
      auditWarning: auditRes ? !auditRes.ok : false,
      auditError: auditRes?.errorCode || "",
      auditEventId
    };
  },

  async adminCorrectFlightHole(flightId, holeNumber, playerStrokeMap, reason, options = {}) {
    this._requireAdmin("chỉnh sửa điểm Flight (Admin Correction)");
    const check = validateAdminCorrectionReason(reason);
    if (!check.ok) {
      throw createAppError(ERROR_CODES.VALIDATION, {
        legacyCode: check.code,
        message: check.message,
        userMessage: check.message,
        affectsData: false
      });
    }
    return this.setFlightHoleScores(flightId, holeNumber, playerStrokeMap, {
      ...options,
      auditSource: "admin_correction",
      auditReason: check.reason
    });
  },

  async setFlightLock(flightId, lockPatch = {}) {
    return this._applyEntityLockPatch({
      subCollection: "flights",
      controlMapKey: "flightLocks",
      entityId: flightId,
      lockPatch,
      adminActionLabel: "mở khóa sửa điểm Flight"
    });
  },

  async batchUpdateFlightTeamDivisions(playerDivMap = {}) {
    this._requireAdmin("cập nhật đội hình Giải Đồng Đội");
    const current = this._cloneCurrent();
    const access = canActorEditScores(current.settings?.resultStatus, "admin");
    if (!access.allowed) {
      throw createAppError(classifyErrorCode(access.code), {
        legacyCode: access.code,
        message: access.message,
        userMessage: access.message,
        affectsData: false
      });
    }

    const entries =
      playerDivMap instanceof Map
        ? playerDivMap
        : new Map(Object.entries(playerDivMap || {}));
    if (entries.size === 0) return { changedFlights: 0, changedPlayers: 0 };

    const teamDivs = current.settings?.teamCompetition?.divisions || null;
    const touchedFlights = [];
    let changedPlayers = 0;

    current.flights.forEach((fl) => {
      let flightChanged = false;
      const nextPlayers = (fl.players || []).map((p) => {
        if (!entries.has(p.id)) return p;
        const nextCode = normalizeTeamDivisionCode(entries.get(p.id), teamDivs);
        const curCode = normalizeTeamDivisionCode(p.teamDivision, teamDivs);
        if (nextCode === curCode) return p;
        flightChanged = true;
        changedPlayers++;
        return { ...p, teamDivision: nextCode };
      });
      if (flightChanged) {
        fl.players = this.normalizeFlightPlayers(nextPlayers);
        touchedFlights.push(fl);
      }
    });

    if (touchedFlights.length === 0) {
      return { changedFlights: 0, changedPlayers: 0 };
    }

    const now = this.nowServer();
    touchedFlights.forEach((fl) => {
      fl.updatedAt = now;
    });

    const savedLocal = this.writeLocal(current);
    this._deliverData(savedLocal, true);

    if (this.mode === "firebase") {
      const isSharded = this.storageLayout === "sharded_v2";
      for (const fl of touchedFlights) {
        if (isSharded && this._shardedEntitiesCache.flights[fl.id]) {
          this._shardedEntitiesCache.flights[fl.id].players = fl.players;
          this._shardedEntitiesCache.flights[fl.id].updatedAt = now;
        }
        await this._writeEntityPatchRemote({
          subCollection: "flights",
          entityId: fl.id,
          rtdbUpdates: {
            [`flights/${fl.id}/players`]: fl.players,
            [`flights/${fl.id}/updatedAt`]: now,
            updatedAt: now
          },
          shardedPatch: { players: fl.players, updatedAt: now },
          legacyPatch: {
            [`flights.${fl.id}.players`]: fl.players,
            updatedAt: now
          },
          shardedMode: "set_merge"
        });
      }
    }

    return { changedFlights: touchedFlights.length, changedPlayers };
  },

  async batchRenamePlayerClubs(renamePairs = []) {
    this._requireAdmin("đổi tên CLB đồng loạt cho Golfer");
    const current = this._cloneCurrent();
    const renameMap = new Map(); // normOldKey -> newCleanName

    const addPair = (fromName, toName) => {
      const oldKey = normalizeSearchKey(fromName);
      const nextName = sanitizeClubName(toName);
      if (!oldKey || !nextName) return;
      renameMap.set(oldKey, nextName);
    };

    if (renamePairs instanceof Map) {
      renamePairs.forEach((toVal, fromKey) => addPair(fromKey, toVal));
    } else if (Array.isArray(renamePairs)) {
      renamePairs.forEach((pair) => {
        if (pair && typeof pair === "object") addPair(pair.from, pair.to);
      });
    } else if (renamePairs && typeof renamePairs === "object") {
      Object.entries(renamePairs).forEach(([fromKey, toVal]) => addPair(fromKey, toVal));
    }

    if (renameMap.size === 0) return { changedFlights: 0, changedPlayers: 0 };

    const touchedFlights = [];
    let changedPlayers = 0;

    current.flights.forEach((fl) => {
      let flightChanged = false;
      const nextPlayers = (fl.players || []).map((p) => {
        const curName = sanitizeClubName(p.club);
        const curKey = normalizeSearchKey(curName);
        if (!curKey || !renameMap.has(curKey)) return p;
        const targetName = renameMap.get(curKey);
        if (curName === targetName) return p;
        flightChanged = true;
        changedPlayers++;
        return { ...p, club: targetName };
      });
      if (flightChanged) {
        fl.players = this.normalizeFlightPlayers(nextPlayers);
        touchedFlights.push(fl);
      }
    });

    if (touchedFlights.length === 0) {
      return { changedFlights: 0, changedPlayers: 0 };
    }

    const now = this.nowServer();
    touchedFlights.forEach((fl) => {
      fl.updatedAt = now;
    });

    const savedLocal = this.writeLocal(current);
    this._deliverData(savedLocal, true);

    if (this.mode === "firebase") {
      const isSharded = this.storageLayout === "sharded_v2";
      for (const fl of touchedFlights) {
        if (isSharded && this._shardedEntitiesCache.flights[fl.id]) {
          this._shardedEntitiesCache.flights[fl.id].players = fl.players;
          this._shardedEntitiesCache.flights[fl.id].updatedAt = now;
        }
        await this._writeEntityPatchRemote({
          subCollection: "flights",
          entityId: fl.id,
          rtdbUpdates: {
            [`flights/${fl.id}/players`]: fl.players,
            [`flights/${fl.id}/updatedAt`]: now,
            updatedAt: now
          },
          shardedPatch: { players: fl.players, updatedAt: now },
          legacyPatch: {
            [`flights.${fl.id}.players`]: fl.players,
            updatedAt: now
          },
          shardedMode: "set_merge"
        });
      }
    }

    return { changedFlights: touchedFlights.length, changedPlayers };
  },

  async updateFlightPins(pinPairs) {
    this._requireAdmin("cập nhật mã PIN Flight");
    if (!Array.isArray(pinPairs) || pinPairs.length === 0) return;
    if (this.mode === "firebase" && this.storageLayout === "sharded_v2") {
      await this._ensurePrivateVaultLoaded(this.tournamentSlug);
    }
    const current = this._cloneCurrent();
    const map = new Map(pinPairs.map((p) => [p.id, this._normalizePinValue(p.pin, false)]));
    current.flights = current.flights.map((f) => (map.has(f.id) ? { ...f, pin: map.get(f.id) } : f));
    const savedLocal = this.writeLocal(current);
    this._deliverData(savedLocal, true);

    if (this.mode === "firebase") {
      if (this.storageLayout === "sharded_v2") {
        await this._syncPinVaultAndClaims(
          this.tournamentSlug,
          this._extractVaultFromNormalized(current, this.tournamentSlug)
        );
      } else {
        const now = this.nowServer();
        const rtdbUpdates = { updatedAt: now };
        const fsUpdates = { updatedAt: now };
        pinPairs.forEach(({ id, pin }) => {
          const cleanPin = this._normalizePinValue(pin, false);
          rtdbUpdates[`flights/${id}/pin`] = cleanPin;
          fsUpdates[`flights.${id}.pin`] = cleanPin;
        });
        await this._writeEntityPatchRemote({
          subCollection: "flights",
          entityId: "",
          rtdbUpdates,
          legacyPatch: fsUpdates
        });
      }
    }
  }
};
