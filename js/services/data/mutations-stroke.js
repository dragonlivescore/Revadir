/**
 * Các thao tác ghi dữ liệu Đấu Gậy (Stroke Play — Flight CRUD, Start Hole, Score, Lock, PIN).
 */

import { clampHoleForCombo, getCourseData, normalizeCourseComboId } from "../../config/courses.js";
import { StrokePlayEngine, normalizeSearchKey, normalizeTeamDivisionCode } from "../../engines/stroke-play-engine.js";
import { sanitizeClubName } from "./branding.js";
import { estimatePayloadBytes } from "../engine-telemetry.js";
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
    const isSameSession = this._captureSessionGuard();
    const current = this._cloneCurrent();
    const existing = current.flights.find((f) => f.id === flightObj.id);
    if (existing) {
      // Nếu Flight đã tồn tại -> bắt buộc đi qua updateFlightMeta để TUYỆT ĐỐI KHÔNG ghi đè `scores`!
      return this.updateFlightMeta(existing.id, flightObj);
    }
    this._assertAdminStatusEditable(current);

    const now = this.nowServer();
    const normalizedPin = this._normalizePinValue(flightObj.pin, false);
    const withPin = this._serializeFlight({ ...flightObj, pin: normalizedPin }, current.settings, { includePin: true, updatedAt: now });
    const publicFlight = this._serializeFlight({ ...flightObj, pin: normalizedPin }, current.settings, { includePin: false, updatedAt: now });
    current.flights.push(withPin);

    const revertVault = normalizedPin
      ? this._applyLocalPinVaultPatch?.(this.tournamentSlug, { flightPins: { [publicFlight.id]: normalizedPin } })
      : null;

    const savedLocal = this.writeLocal(current);
    this._deliverData(savedLocal, true);

    if (this.mode === "firebase") {
      let entityCreatedRemote = false;
      try {
        if (this.engine === "pocketbase") {
          const { scores: rawScores, ...metaWithoutScores } = publicFlight;
          const hasInitialScores = rawScores && Object.keys(rawScores).length > 0;
          await this._writePocketBaseEntityMeta(this.tournamentSlug, {
            entityType: "flight",
            entityId: publicFlight.id,
            action: "upsert",
            meta: metaWithoutScores,
            ...(hasInitialScores ? { scorePlayerPatches: rawScores } : {})
          });
          entityCreatedRemote = true;
          if (normalizedPin) {
            await this._patchPocketBaseEntityPins(this.tournamentSlug, {
              flightPins: { [publicFlight.id]: normalizedPin }
            });
          }
          return;
        }
        const isSharded = this.storageLayout === "sharded_v2";
        const entityPayload = isSharded ? publicFlight : withPin;
        if (isSharded) {
          this._shardedEntitiesCache.flights[publicFlight.id] = publicFlight;
        }

        if (isSharded) {
          await this._ensurePrivateVaultLoaded(this.tournamentSlug, { strict: true });
          await this._syncPinVaultAndClaims(
            this.tournamentSlug,
            this._extractVaultFromNormalized(current, this.tournamentSlug),
            { requiredEngine: "rtdb" }
          );
        }

        await this._writeEntityPatchRemote({
          rtdbUpdates: { [`flights/${entityPayload.id}`]: entityPayload, updatedAt: now }
        });
      } catch (err) {
        revertVault?.();
        if (isSameSession()) {
          const latest = this._cloneCurrent();
          if (entityCreatedRemote) {
            latest.flights = latest.flights.map((f) => (f.id === publicFlight.id ? { ...f, pin: "" } : f));
          } else {
            latest.flights = latest.flights.filter((f) => f.id !== publicFlight.id);
            if (this._shardedEntitiesCache?.flights) {
              delete this._shardedEntitiesCache.flights[publicFlight.id];
            }
          }
          const rolled = this.writeLocal(latest, { immediate: true });
          this._deliverData(rolled, true);
        }
        throw err;
      }
    }
  },

  async updateFlightMeta(flightId, metaFields) {
    this._requireAdmin("cập nhật thông tin Flight");
    const isSameSession = this._captureSessionGuard();
    const current = this._cloneCurrent();
    const existing = current.flights.find((f) => f.id === flightId);
    if (!existing) return;
    this._assertAdminStatusEditable(current);

    const comboId = normalizeCourseComboId(metaFields.courseCombo || existing.courseCombo || current.settings.courseCombo);
    const flightNumber = Number(metaFields.flightNumber) || existing.flightNumber;
    const cleanPlayers = this.normalizeFlightPlayers(metaFields.players || existing.players);
    const hasExplicitPin = Boolean(metaFields && Object.prototype.hasOwnProperty.call(metaFields, "pin"));
    const prevPin = this._normalizePinValue(existing.pin, false);
    const nextPin = hasExplicitPin ? this._normalizePinValue(metaFields.pin, false) : prevPin;
    const pinChanged = Boolean(hasExplicitPin && nextPin !== prevPin);
    const prevMetaSnapshot = {
      order: existing.order,
      day: existing.day,
      flightNumber: existing.flightNumber,
      flightName: existing.flightName,
      teeTime: existing.teeTime,
      courseCombo: existing.courseCombo,
      startHole: existing.startHole,
      startHoleExplicit: existing.startHoleExplicit,
      players: existing.players,
      finishedAt: existing.finishedAt
    };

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

    const revertVault = pinChanged
      ? this._applyLocalPinVaultPatch?.(this.tournamentSlug, { flightPins: { [flightId]: nextPin || null } })
      : null;

    const savedLocal = this.writeLocal(current);
    this._deliverData(savedLocal, true);

    if (this.mode === "firebase") {
      let pinCommittedRemote = false;
      try {
        if (this.engine === "pocketbase") {
          if (pinChanged) {
            await this._patchPocketBaseEntityPins(this.tournamentSlug, {
              flightPins: { [flightId]: nextPin || null }
            });
            pinCommittedRemote = true;
          }
          await this._writePocketBaseEntityMeta(this.tournamentSlug, {
            entityType: "flight",
            entityId: flightId,
            action: "patch",
            meta: publicMeta,
            clearFinishedAt: clearedFinishedAt
          });
          return;
        }
        const now = this.nowServer();
        const isSharded = this.storageLayout === "sharded_v2";
        const patchBase = isSharded ? { ...publicMeta, updatedAt: now } : { ...publicMeta, pin: nextPin };
        if (isSharded && this._shardedEntitiesCache.flights[flightId]) {
          Object.assign(this._shardedEntitiesCache.flights[flightId], publicMeta, { updatedAt: now });
          if (clearedFinishedAt) this._shardedEntitiesCache.flights[flightId].finishedAt = null;
        }

        const rtdbUpdates = { updatedAt: now };
        Object.entries(patchBase).forEach(([k, v]) => {
          rtdbUpdates[`flights/${flightId}/${k}`] = v;
        });
        if (clearedFinishedAt) {
          rtdbUpdates[`flights/${flightId}/finishedAt`] = null;
        }

        if (isSharded && pinChanged) {
          await this._ensurePrivateVaultLoaded(this.tournamentSlug, { strict: true });
          const revertAfterEnsure = this._applyLocalPinVaultPatch?.(this.tournamentSlug, {
            flightPins: { [flightId]: nextPin || null }
          });
          try {
            await this._syncPinVaultAndClaims(
              this.tournamentSlug,
              this._extractVaultFromNormalized(current, this.tournamentSlug),
              { requiredEngine: "rtdb" }
            );
            pinCommittedRemote = true;
          } catch (pinErr) {
            revertAfterEnsure?.();
            throw pinErr;
          }
        }

        await this._writeEntityPatchRemote({ rtdbUpdates });

        if (clearedFinishedAt && this.rtdbControlRef) {
          this.rtdbControlRef
            .update({
              [`flightLocks/${flightId}/finishedAt`]: null,
              lockUpdatedAt: now
            })
            .catch(() => {});
        }
      } catch (err) {
        if (!pinCommittedRemote) {
          revertVault?.();
        }
        if (isSameSession()) {
          const latest = this._cloneCurrent();
          latest.flights = latest.flights.map((f) => {
            if (f.id !== flightId) return f;
            return {
              ...f,
              ...prevMetaSnapshot,
              pin: pinCommittedRemote ? nextPin : prevPin
            };
          });
          const rolled = this.writeLocal(latest, { immediate: true });
          this._deliverData(rolled, true);
        }
        throw err;
      }
    }
  },

  /**
   * Đổi chéo 2 Golfer giữa 2 Flight khác nhau (hoặc chuyển 1 chiều khi `targetPlayerId` rỗng).
   * Bảo toàn đầy đủ thông tin (Tên, VGA, CLB, HDC/Sys36, Bảng cá nhân, Bảng đồng đội, OB)
   * và điểm số các hố đã nhập của từng Golfer, tự xử lý chống trùng `player.id` trong Flight đích.
   */
  async swapFlightPlayers(sourceFlightId, sourcePlayerId, targetFlightId, targetPlayerId = "") {
    this._requireAdmin("đổi Golfer giữa 2 Flight");
    const srcFlId = String(sourceFlightId || "").trim();
    const tgtFlId = String(targetFlightId || "").trim();
    const srcPid = String(sourcePlayerId || "").trim();
    const tgtPid = String(targetPlayerId || "").trim();

    if (!srcFlId || !tgtFlId) {
      throw createAppError(ERROR_CODES.VALIDATION, {
        message: "Vui lòng chọn đầy đủ cả 2 Flight cần đổi Golfer.",
        userMessage: "Vui lòng chọn đầy đủ cả 2 Flight cần đổi Golfer.",
        affectsData: false
      });
    }
    if (srcFlId === tgtFlId) {
      throw createAppError(ERROR_CODES.VALIDATION, {
        message: "Vui lòng chọn 2 Flight khác nhau để đổi Golfer.",
        userMessage: "Vui lòng chọn 2 Flight khác nhau để đổi Golfer.",
        affectsData: false
      });
    }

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

    const flightA = current.flights.find((f) => f.id === srcFlId);
    const flightB = current.flights.find((f) => f.id === tgtFlId);
    if (!flightA || !flightB) {
      throw createAppError(ERROR_CODES.VALIDATION, {
        message: "Không tìm thấy 1 trong 2 Flight đã chọn.",
        userMessage: "Không tìm thấy 1 trong 2 Flight đã chọn.",
        affectsData: false
      });
    }

    const playersA = this.normalizeFlightPlayers(flightA.players);
    const playersB = this.normalizeFlightPlayers(flightB.players);
    const idxA = playersA.findIndex((p) => p.id === srcPid);
    if (idxA < 0) {
      throw createAppError(ERROR_CODES.VALIDATION, {
        message: "Không tìm thấy Golfer nguồn trong Flight 1.",
        userMessage: "Không tìm thấy Golfer nguồn trong Flight 1.",
        affectsData: false
      });
    }

    const isSwap = Boolean(tgtPid);
    let idxB = -1;
    if (isSwap) {
      idxB = playersB.findIndex((p) => p.id === tgtPid);
      if (idxB < 0) {
        throw createAppError(ERROR_CODES.VALIDATION, {
          message: "Không tìm thấy Golfer đích trong Flight 2.",
          userMessage: "Không tìm thấy Golfer đích trong Flight 2.",
          affectsData: false
        });
      }
    } else {
      if (playersB.length >= 5) {
        throw createAppError(ERROR_CODES.VALIDATION, {
          message: `${flightB.flightName} đã đạt tối đa 5 Golfer, hãy chọn 1 Golfer ở ${flightB.flightName} để đổi chéo.`,
          userMessage: `${flightB.flightName} đã đạt tối đa 5 Golfer, hãy chọn 1 Golfer ở ${flightB.flightName} để đổi chéo.`,
          affectsData: false
        });
      }
    }

    const now = this.nowServer();
    const resolveUniqueId = (preferredId, occupiedIds, suffix) => {
      if (preferredId && !occupiedIds.has(preferredId)) return preferredId;
      let candidate = `p_${now.toString(36)}_${suffix}`;
      let counter = 1;
      while (occupiedIds.has(candidate)) {
        candidate = `p_${now.toString(36)}_${suffix}${counter++}`;
      }
      return candidate;
    };

    const filterScoresForCombo = (rawScoreMap, comboId) => {
      const allowed = new Set(getCourseData(comboId).holeNumbers.map(String));
      const kept = {};
      let keptCount = 0;
      let droppedCount = 0;
      if (rawScoreMap && typeof rawScoreMap === "object") {
        Object.entries(rawScoreMap).forEach(([hk, val]) => {
          const parsed = parseInt(val, 10);
          if (!Number.isFinite(parsed) || parsed < 1 || parsed > 25) return;
          if (allowed.has(String(hk))) {
            kept[String(hk)] = parsed;
            keptCount++;
          } else {
            droppedCount++;
          }
        });
      }
      return { kept, keptCount, droppedCount };
    };

    const playerA = { ...playersA[idxA] };
    const playerB = isSwap ? { ...playersB[idxB] } : null;

    const remainingIdsB = new Set(
      playersB.filter((_, i) => (isSwap ? i !== idxB : true)).map((p) => p.id)
    );
    const nextIdA = resolveUniqueId(playerA.id, remainingIdsB, "a");
    const movedPlayerA = { ...playerA, id: nextIdA };

    let nextIdB = "";
    let movedPlayerB = null;
    if (isSwap && playerB) {
      const remainingIdsA = new Set(playersA.filter((_, i) => i !== idxA).map((p) => p.id));
      nextIdB = resolveUniqueId(playerB.id, remainingIdsA, "b");
      movedPlayerB = { ...playerB, id: nextIdB };
    }

    const nextPlayersA = [...playersA];
    const nextPlayersB = [...playersB];
    if (isSwap && movedPlayerB) {
      nextPlayersA[idxA] = movedPlayerB;
      nextPlayersB[idxB] = movedPlayerA;
    } else {
      nextPlayersA.splice(idxA, 1);
      nextPlayersB.push(movedPlayerA);
    }

    const scoresA = flightA.scores && typeof flightA.scores === "object" ? { ...flightA.scores } : {};
    const scoresB = flightB.scores && typeof flightB.scores === "object" ? { ...flightB.scores } : {};
    const rawScoresA = scoresA[playerA.id] ? { ...scoresA[playerA.id] } : null;
    const rawScoresB = isSwap && playerB && scoresB[playerB.id] ? { ...scoresB[playerB.id] } : null;

    delete scoresA[playerA.id];
    if (isSwap && playerB) {
      delete scoresB[playerB.id];
    }

    const comboA = normalizeCourseComboId(flightA.courseCombo || current.settings.courseCombo);
    const comboB = normalizeCourseComboId(flightB.courseCombo || current.settings.courseCombo);

    const transferredA = filterScoresForCombo(rawScoresA, comboB);
    if (transferredA.keptCount > 0) {
      scoresB[nextIdA] = transferredA.kept;
    }

    const transferredB = isSwap && playerB
      ? filterScoresForCombo(rawScoresB, comboA)
      : { kept: {}, keptCount: 0, droppedCount: 0 };
    if (isSwap && nextIdB && transferredB.keptCount > 0) {
      scoresA[nextIdB] = transferredB.kept;
    }

    const removeEmptySourceFlight = !isSwap && nextPlayersA.length === 0;
    if (removeEmptySourceFlight) {
      current.flights = current.flights.filter((f) => f.id !== flightA.id);
    } else {
      flightA.players = this.normalizeFlightPlayers(nextPlayersA);
      flightA.scores = scoresA;
      flightA.updatedAt = now;
    }
    flightB.players = this.normalizeFlightPlayers(nextPlayersB);
    flightB.scores = scoresB;
    flightB.updatedAt = now;

    const syncFinished = (fl) => {
      const postEval = StrokePlayEngine.evaluateSingleFlight(fl, current.settings);
      if (postEval.stats.isFinished) {
        if (!fl.finishedAt) {
          fl.finishedAt = now;
          return "set";
        }
        return "unchanged";
      }
      if (fl.finishedAt) {
        fl.finishedAt = null;
        return "cleared";
      }
      return "unchanged";
    };

    const finStateA = removeEmptySourceFlight ? "removed" : syncFinished(flightA);
    const finStateB = syncFinished(flightB);

    this._recordEntityWriteWatermark?.("flight", flightA.id, now);
    this._recordEntityWriteWatermark?.("flight", flightB.id, now);
    const savedLocal = this.writeLocal(current);
    this._deliverData(savedLocal, true);

    if (this.mode === "firebase") {
      if (this.engine === "pocketbase") {
        const { executePbSwapFlights } = await import("../pocketbase-admin-sync.js");
        await executePbSwapFlights(this, {
          removeEmptySourceFlight,
          flightA,
          flightB,
          playerA,
          playerB,
          isSwap,
          nextIdA,
          nextIdB,
          transferredA,
          transferredB,
          finStateA,
          finStateB,
          now
        });
      } else {
        const isSharded = this.storageLayout === "sharded_v2";
        const rtdbUpdates = { updatedAt: now };
        const clearedControlLocks = {};

        if (removeEmptySourceFlight) {
          rtdbUpdates[`flights/${flightA.id}`] = null;
          clearedControlLocks[`flightLocks/${flightA.id}`] = null;
          if (isSharded) {
            delete this._shardedEntitiesCache.flights[flightA.id];
          }
        }

        const flightsToSync = removeEmptySourceFlight
          ? [{ fl: flightB, finState: finStateB }]
          : [
              { fl: flightA, finState: finStateA },
              { fl: flightB, finState: finStateB }
            ];

        flightsToSync.forEach(({ fl, finState }) => {
          const cleanScores = fl.scores && Object.keys(fl.scores).length > 0 ? fl.scores : {};
          rtdbUpdates[`flights/${fl.id}/players`] = fl.players;
          rtdbUpdates[`flights/${fl.id}/scores`] = Object.keys(cleanScores).length > 0 ? cleanScores : null;
          rtdbUpdates[`flights/${fl.id}/updatedAt`] = now;

          if (finState === "set") {
            rtdbUpdates[`flights/${fl.id}/finishedAt`] = now;
          } else if (finState === "cleared") {
            rtdbUpdates[`flights/${fl.id}/finishedAt`] = null;
            clearedControlLocks[`flightLocks/${fl.id}/finishedAt`] = null;
          }

          if (isSharded && this._shardedEntitiesCache.flights[fl.id]) {
            Object.assign(this._shardedEntitiesCache.flights[fl.id], {
              players: fl.players,
              scores: cleanScores,
              updatedAt: now
            });
            if (finState === "set") this._shardedEntitiesCache.flights[fl.id].finishedAt = now;
            else if (finState === "cleared") this._shardedEntitiesCache.flights[fl.id].finishedAt = null;
          }
        });

        if (!this.rtdb && !this.rtdbRef && this.isRtdbConfigured?.()) {
          await this.ensureFirebaseRuntimeLoaded?.().catch(() => false);
        }
        if (!this.rtdbRef && this.rtdb) this._ensureRtdbRefs?.();
        if (this.rtdbRef) {
          await this.rtdbRef.update(rtdbUpdates);
          this.stats.rtdbWrites++;
          this.stats.rtdbBytesWritten =
            (this.stats.rtdbBytesWritten || 0) + estimatePayloadBytes(rtdbUpdates);
          if (this.standbyState && this.standbyState.targetEngine === "pocketbase") {
            this.standbyState.inSync = false;
            this.standbyState.scoreLag = (Number(this.standbyState.scoreLag) || 0) + 1;
          }
          this._bumpStats();
        }

        if (isSharded && removeEmptySourceFlight) {
          await this._ensurePrivateVaultLoaded(this.tournamentSlug, { strict: true });
          await this._syncPinVaultAndClaims(
            this.tournamentSlug,
            this._extractVaultFromNormalized(current, this.tournamentSlug),
            { requiredEngine: "rtdb" }
          );
        }

        if (Object.keys(clearedControlLocks).length > 0 && this.rtdbControlRef) {
          this.rtdbControlRef
            .update({
              ...clearedControlLocks,
              lockUpdatedAt: now
            })
            .catch(() => {});
        }
      }
    }

    return {
      mode: isSwap ? "swap" : "move",
      sourceFlightId: flightA.id,
      targetFlightId: flightB.id,
      sourceFlightName: flightA.flightName,
      targetFlightName: flightB.flightName,
      sourcePlayerName: playerA.name,
      targetPlayerName: playerB?.name || "",
      sourceNewPlayerId: nextIdA,
      targetNewPlayerId: nextIdB,
      movedScoresA: transferredA.keptCount,
      movedScoresB: transferredB.keptCount,
      droppedCrossCourseHoles: transferredA.droppedCount + transferredB.droppedCount,
      removedEmptySourceFlight: removeEmptySourceFlight
    };
  },

  async deleteFlight(flightId) {
    this._requireAdmin("xóa Flight");
    const isSameSession = this._captureSessionGuard();
    const current = this._cloneCurrent();
    this._assertAdminStatusEditable(current);
    const deletedFlight = current.flights.find((f) => f.id === flightId) || null;
    current.flights = current.flights.filter((f) => f.id !== flightId);
    const revertVault = this._applyLocalPinVaultPatch?.(this.tournamentSlug, {
      flightPins: { [flightId]: null }
    });
    const savedLocal = this.writeLocal(current);
    this._deliverData(savedLocal, true);

    if (this.mode === "firebase") {
      let entityDeletedRemote = false;
      try {
        if (this.engine === "pocketbase") {
          await this._writePocketBaseEntityMeta(this.tournamentSlug, {
            entityType: "flight",
            entityId: flightId,
            action: "delete"
          });
          entityDeletedRemote = true;
          await this._patchPocketBaseEntityPins(this.tournamentSlug, {
            flightPins: { [flightId]: null }
          });
          return;
        }
        const now = this.nowServer();
        const isSharded = this.storageLayout === "sharded_v2";
        if (isSharded) {
          delete this._shardedEntitiesCache.flights[flightId];
        }

        if (isSharded) {
          await this._ensurePrivateVaultLoaded(this.tournamentSlug, { strict: true });
          const revertAfterEnsure = this._applyLocalPinVaultPatch?.(this.tournamentSlug, {
            flightPins: { [flightId]: null }
          });
          try {
            await this._syncPinVaultAndClaims(
              this.tournamentSlug,
              this._extractVaultFromNormalized(current, this.tournamentSlug),
              { requiredEngine: "rtdb" }
            );
          } catch (pinErr) {
            revertAfterEnsure?.();
            throw pinErr;
          }
        }

        await this._writeEntityPatchRemote({
          rtdbUpdates: { [`flights/${flightId}`]: null, updatedAt: now }
        });
      } catch (err) {
        if (!entityDeletedRemote) {
          revertVault?.();
          if (deletedFlight && isSameSession()) {
            const latest = this._cloneCurrent();
            if (!latest.flights.some((f) => f.id === flightId)) {
              latest.flights.push(deletedFlight);
            }
            const rolled = this.writeLocal(latest, { immediate: true });
            this._deliverData(rolled, true);
          }
        }
        throw err;
      }
    }
  },

  async _writeFlightStartHoleRemote(flightId, cleanHole, now, opId = "") {
    if (this.engine === "pocketbase") {
      const pbAdapter = await this._loadPocketBaseAdapter();
      await this._runRemoteWriteWithOfflineGuard(() =>
        pbAdapter.writeStartHole({
          slug: this.tournamentSlug,
          entityType: "flight",
          entityId: flightId,
          startHole: cleanHole,
          opId: opId || undefined
        })
      );
      this.stats.pbWrites = (this.stats.pbWrites || 0) + 1;
      if (this.standbyState && this.standbyState.targetEngine === "rtdb") {
        this.standbyState.inSync = false;
        this.standbyState.scoreLag = (Number(this.standbyState.scoreLag) || 0) + 1;
      }
      this._bumpStats();
      return;
    }

    // Chỉ ghi đúng nhánh con `flights/{flightId}/*` mà Caddie có quyền trong `database.rules.json`
    const rtdbUpdates = {
      [`flights/${flightId}/startHole`]: cleanHole,
      [`flights/${flightId}/startHoleExplicit`]: true,
      [`flights/${flightId}/updatedAt`]: now
    };

    await this._writeEntityPatchRemote({
      rtdbUpdates,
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

  async _writeFlightHoleRemote(flightId, holeKey, cleanPatch, autoStartHole, nextFinishedAt, now, opId = "") {
    if (this.engine === "pocketbase") {
      const pbAdapter = await this._loadPocketBaseAdapter();
      const body = {
        slug: this.tournamentSlug,
        flightId,
        holeKey: String(holeKey),
        playerStrokeMap: cleanPatch,
        opId: opId || undefined
      };
      if (autoStartHole !== null && autoStartHole !== undefined) {
        body.autoStartHole = autoStartHole;
      }
      if (nextFinishedAt !== undefined) {
        body.nextFinishedAt = nextFinishedAt;
      }
      await this._runRemoteWriteWithOfflineGuard(() => pbAdapter.writeFlightHole(body));
      this.stats.pbWrites = (this.stats.pbWrites || 0) + 1;
      this.stats.pbBytesWritten = (this.stats.pbBytesWritten || 0) + estimatePayloadBytes(body);
      if (this.standbyState && this.standbyState.targetEngine === "rtdb") {
        this.standbyState.inSync = false;
        this.standbyState.scoreLag = (Number(this.standbyState.scoreLag) || 0) + 1;
      }
      this._bumpStats();
      return;
    }

    // Chỉ ghi đúng nhánh con `flights/{flightId}/*` để khớp tuyệt đối quyền Caddie trong `database.rules.json`
    const rtdbUpdates = { [`flights/${flightId}/updatedAt`]: now };

    Object.entries(cleanPatch).forEach(([pid, val]) => {
      rtdbUpdates[`flights/${flightId}/scores/${pid}/${holeKey}`] = val;
    });

    if (autoStartHole !== null) {
      rtdbUpdates[`flights/${flightId}/startHole`] = autoStartHole;
    }
    if (nextFinishedAt !== undefined) {
      rtdbUpdates[`flights/${flightId}/finishedAt`] = nextFinishedAt;
    }

    await this._writeEntityPatchRemote({
      rtdbUpdates,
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
        let activeErr = err;
        if (this.engine === "pocketbase" && this._isPocketBaseFailoverError?.(err) && this.isRtdbConfigured()) {
          const failRes = await this._reportEngineFailure?.(
            "pocketbase",
            err,
            err?.legacyCode || err?.standardCode || "POCKETBASE_UNAVAILABLE"
          );
          if (failRes?.failedOver) {
            try {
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
            } catch (retryErr) {
              activeErr = retryErr;
            }
          }
        } else if (this.engine === "rtdb" && this._isRtdbFailoverError?.(err) && this.isPocketBaseConfigured()) {
          const failRes = await this._reportEngineFailure?.("rtdb", err, err?.code || "RTDB_ERROR");
          if (failRes?.failedOver) {
            try {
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
            } catch (retryErr) {
              activeErr = retryErr;
            }
          }
        }

        // Mất sóng / mạng chập chờn trên sân -> xếp vào Offline Queue, giữ nguyên điểm trên màn hình Caddie!
        if (isTransientNetworkError(activeErr)) {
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
        throw activeErr;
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

  async _writeFlightBulkScoresRemote(flightId, cleanHoles, nextFinishedAt, now, opId = "") {
    if (this.engine === "pocketbase") {
      const pbAdapter = await this._loadPocketBaseAdapter();
      const holeKeys = Object.keys(cleanHoles || {}).sort((a, b) => Number(a) - Number(b));
      let useLegacyLoop = typeof pbAdapter.writeFlightBulkHoles !== "function";

      if (!useLegacyLoop) {
        const bulkBody = {
          slug: this.tournamentSlug,
          flightId,
          holePatches: cleanHoles
        };
        if (nextFinishedAt !== undefined) {
          bulkBody.nextFinishedAt = nextFinishedAt;
        }
        if (opId) {
          bulkBody.opId = String(opId);
        }
        try {
          await this._runRemoteWriteWithOfflineGuard(() => pbAdapter.writeFlightBulkHoles(bulkBody));
          this.stats.pbWrites = (this.stats.pbWrites || 0) + 1;
          this.stats.pbBytesWritten = (this.stats.pbBytesWritten || 0) + estimatePayloadBytes(bulkBody);
          if (this.standbyState && this.standbyState.targetEngine === "rtdb") {
            this.standbyState.inSync = false;
            this.standbyState.scoreLag = (Number(this.standbyState.scoreLag) || 0) + holeKeys.length;
          }
          this._bumpStats();
          return;
        } catch (bulkErr) {
          // Chỉ fallback vòng lặp từng hố khi VPS cũ chưa có route `/api/dgl/flight-bulk-holes` (HTTP 404)
          const isRouteMissing =
            (bulkErr?.cause?.status === 404 || bulkErr?.status === 404 || bulkErr?.legacyCode === "HTTP_404") &&
            String(bulkErr?.legacyCode || "").toUpperCase() !== "TOURNAMENT_NOT_FOUND" &&
            String(bulkErr?.legacyCode || "").toUpperCase() !== "ENTITY_NOT_FOUND";
          if (!isRouteMissing) throw bulkErr;
          useLegacyLoop = true;
        }
      }

      if (useLegacyLoop) {
        const succeededHoleKeys = new Set();
        let finishedAtCommitted = false;
        try {
          for (let idx = 0; idx < holeKeys.length; idx++) {
            const hk = holeKeys[idx];
            const body = {
              slug: this.tournamentSlug,
              flightId,
              holeKey: String(hk),
              playerStrokeMap: cleanHoles[hk]
            };
            const sendsFinishedAt = idx === holeKeys.length - 1 && nextFinishedAt !== undefined;
            if (sendsFinishedAt) {
              body.nextFinishedAt = nextFinishedAt;
            }
            await this._runRemoteWriteWithOfflineGuard(() => pbAdapter.writeFlightHole(body));
            succeededHoleKeys.add(hk);
            if (sendsFinishedAt) finishedAtCommitted = true;
            this.stats.pbWrites = (this.stats.pbWrites || 0) + 1;
            this.stats.pbBytesWritten = (this.stats.pbBytesWritten || 0) + estimatePayloadBytes(body);
          }
        } catch (loopErr) {
          if (loopErr && typeof loopErr === "object" && succeededHoleKeys.size > 0) {
            loopErr._partialSucceededHoleKeys = succeededHoleKeys;
            loopErr._finishedAtCommitted = finishedAtCommitted;
          }
          throw loopErr;
        }
        if (this.standbyState && this.standbyState.targetEngine === "rtdb") {
          this.standbyState.inSync = false;
          this.standbyState.scoreLag = (Number(this.standbyState.scoreLag) || 0) + holeKeys.length;
        }
        this._bumpStats();
        return;
      }
    }

    const rtdbUpdates = { [`flights/${flightId}/updatedAt`]: now };

    Object.entries(cleanHoles || {}).forEach(([holeKey, pMap]) => {
      Object.entries(pMap || {}).forEach(([pid, val]) => {
        rtdbUpdates[`flights/${flightId}/scores/${pid}/${holeKey}`] = val;
      });
    });

    if (nextFinishedAt !== undefined) {
      rtdbUpdates[`flights/${flightId}/finishedAt`] = nextFinishedAt;
    }

    await this._writeEntityPatchRemote({
      rtdbUpdates,
      useOfflineGuard: true
    });
  },

  /**
   * Ghi gộp nhiều hố của 1 Flight trong ĐÚNG 1 lệnh cập nhật nguyên tử (PocketBase / RTDB)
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
        await this._writeFlightBulkScoresRemote(flightId, cleanHoles, nextFinishedAt, now, auditEventId);
        clearQueueForAllHoles();
      } catch (err) {
        let activeErr = err;
        if (this.engine === "pocketbase" && this._isPocketBaseFailoverError?.(err) && this.isRtdbConfigured()) {
          const failRes = await this._reportEngineFailure?.(
            "pocketbase",
            err,
            err?.legacyCode || err?.standardCode || "POCKETBASE_UNAVAILABLE"
          );
          if (failRes?.failedOver) {
            try {
              await this._writeFlightBulkScoresRemote(flightId, cleanHoles, nextFinishedAt, now, auditEventId);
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
            } catch (retryErr) {
              activeErr = retryErr;
            }
          }
        } else if (this.engine === "rtdb" && this._isRtdbFailoverError?.(err) && this.isPocketBaseConfigured()) {
          const failRes = await this._reportEngineFailure?.("rtdb", err, err?.code || "RTDB_ERROR");
          if (failRes?.failedOver) {
            try {
              await this._writeFlightBulkScoresRemote(flightId, cleanHoles, nextFinishedAt, now, auditEventId);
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
            } catch (retryErr) {
              activeErr = retryErr;
            }
          }
        }

        const partialSucceeded =
          activeErr?._partialSucceededHoleKeys instanceof Set
            ? activeErr._partialSucceededHoleKeys
            : err?._partialSucceededHoleKeys instanceof Set
              ? err._partialSucceededHoleKeys
              : null;
        const finishedAtCommitted = Boolean(activeErr?._finishedAtCommitted || err?._finishedAtCommitted);
        const failedHoleKeys = partialSucceeded
          ? holeKeys.filter((hk) => !partialSucceeded.has(hk))
          : holeKeys;

        if (isTransientNetworkError(activeErr)) {
          failedHoleKeys.forEach((hk, idx) => {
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
              nextFinishedAt: idx === failedHoleKeys.length - 1 ? nextFinishedAt : undefined,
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

        // Từ chối cứng từ Server -> hoàn tác đúng các ô CHƯA ghi lên DB
        this._clearEntityWriteWatermark?.("flight", flightId, now);
        const latestNow = this._cloneCurrent();
        const curFl = latestNow.flights.find((f) => f.id === flightId);
        if (curFl) {
          if (!curFl.scores) curFl.scores = {};
          failedHoleKeys.forEach((hk) => {
            Object.entries(prevByHole[hk]).forEach(([pid, oldV]) => {
              if (!curFl.scores[pid]) curFl.scores[pid] = {};
              if (oldV !== null) curFl.scores[pid][hk] = oldV;
              else delete curFl.scores[pid][hk];
            });
          });
          if (!finishedAtCommitted && nextFinishedAt !== undefined && (curFl.finishedAt || null) === nextFinishedAt) {
            curFl.finishedAt = prevFinishedAt;
          }
          if (!partialSucceeded && (Number(curFl.updatedAt) || 0) <= now) {
            if (prevUpdatedAt) curFl.updatedAt = prevUpdatedAt;
            else delete curFl.updatedAt;
          }
          const reverted = this.writeLocal(latestNow);
          this._deliverData(reverted, true);
        }
        throw activeErr;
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
    const patchesByFlight = new Map();
    let changedPlayers = 0;

    current.flights.forEach((fl) => {
      let flightChanged = false;
      const flPatches = {};
      const nextPlayers = (fl.players || []).map((p) => {
        if (!entries.has(p.id)) return p;
        const nextCode = normalizeTeamDivisionCode(entries.get(p.id), teamDivs);
        const curCode = normalizeTeamDivisionCode(p.teamDivision, teamDivs);
        if (nextCode === curCode) return p;
        flightChanged = true;
        changedPlayers++;
        flPatches[p.id] = { teamDivision: nextCode };
        return { ...p, teamDivision: nextCode };
      });
      if (flightChanged) {
        fl.players = this.normalizeFlightPlayers(nextPlayers);
        patchesByFlight.set(fl.id, flPatches);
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
      if (this.engine === "pocketbase") {
        await this._writePocketBaseEntityMeta(this.tournamentSlug, {
          entities: touchedFlights.map((fl) => ({
            entityType: "flight",
            entityId: fl.id,
            action: "patch",
            playerPatches: patchesByFlight.get(fl.id) || {}
          }))
        });
      } else {
        const isSharded = this.storageLayout === "sharded_v2";
        for (const fl of touchedFlights) {
          if (isSharded && this._shardedEntitiesCache.flights[fl.id]) {
            this._shardedEntitiesCache.flights[fl.id].players = fl.players;
            this._shardedEntitiesCache.flights[fl.id].updatedAt = now;
          }
          await this._writeEntityPatchRemote({
            rtdbUpdates: {
              [`flights/${fl.id}/players`]: fl.players,
              [`flights/${fl.id}/updatedAt`]: now,
              updatedAt: now
            }
          });
        }
      }
    }

    return { changedFlights: touchedFlights.length, changedPlayers };
  },

  async batchRenamePlayerClubs(renamePairs = []) {
    this._requireAdmin("đổi tên CLB đồng loạt cho Golfer");
    const current = this._cloneCurrent();
    this._assertAdminStatusEditable(current);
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
    const patchesByFlight = new Map();
    let changedPlayers = 0;

    current.flights.forEach((fl) => {
      let flightChanged = false;
      const flPatches = {};
      const nextPlayers = (fl.players || []).map((p) => {
        const curName = sanitizeClubName(p.club);
        const curKey = normalizeSearchKey(curName);
        if (!curKey || !renameMap.has(curKey)) return p;
        const targetName = renameMap.get(curKey);
        if (curName === targetName) return p;
        flightChanged = true;
        changedPlayers++;
        flPatches[p.id] = { club: targetName };
        return { ...p, club: targetName };
      });
      if (flightChanged) {
        fl.players = this.normalizeFlightPlayers(nextPlayers);
        patchesByFlight.set(fl.id, flPatches);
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
      if (this.engine === "pocketbase") {
        await this._writePocketBaseEntityMeta(this.tournamentSlug, {
          entities: touchedFlights.map((fl) => ({
            entityType: "flight",
            entityId: fl.id,
            action: "patch",
            playerPatches: patchesByFlight.get(fl.id) || {}
          }))
        });
      } else {
        const isSharded = this.storageLayout === "sharded_v2";
        for (const fl of touchedFlights) {
          if (isSharded && this._shardedEntitiesCache.flights[fl.id]) {
            this._shardedEntitiesCache.flights[fl.id].players = fl.players;
            this._shardedEntitiesCache.flights[fl.id].updatedAt = now;
          }
          await this._writeEntityPatchRemote({
            rtdbUpdates: {
              [`flights/${fl.id}/players`]: fl.players,
              [`flights/${fl.id}/updatedAt`]: now,
              updatedAt: now
            }
          });
        }
      }
    }

    return { changedFlights: touchedFlights.length, changedPlayers };
  },

  async setFlightPlayersPaperVerified(flightId, playerIds = [], verified = true) {
    this._requireAdmin("cập nhật trạng thái đối chiếu thẻ giấy");
    const ids = new Set(
      (Array.isArray(playerIds) ? playerIds : [])
        .map((id) => String(id || "").trim())
        .filter(Boolean)
    );
    if (!flightId || ids.size === 0) {
      return { changedPlayers: 0, paperVerifiedAt: 0 };
    }
    const current = this._cloneCurrent();
    const existing = current.flights.find((f) => f.id === flightId);
    if (!existing) {
      return { changedPlayers: 0, paperVerifiedAt: 0 };
    }
    const access = canActorEditScores(current.settings?.resultStatus, "admin");
    if (!access.allowed) {
      throw createAppError(classifyErrorCode(access.code), {
        legacyCode: access.code,
        message: access.message,
        userMessage: access.message,
        affectsData: false
      });
    }

    const now = this.nowServer();
    const stamp = verified ? now : 0;
    let changedPlayers = 0;
    const playerPatches = {};
    const nextPlayers = this.normalizeFlightPlayers(existing.players).map((p) => {
      if (!ids.has(p.id)) return p;
      const prev = Number(p.paperVerifiedAt) > 0 ? Math.round(Number(p.paperVerifiedAt)) : 0;
      if (prev !== stamp) {
        changedPlayers++;
        playerPatches[p.id] = { paperVerifiedAt: stamp };
      }
      return { ...p, paperVerifiedAt: stamp };
    });
    if (changedPlayers === 0) {
      return { changedPlayers: 0, paperVerifiedAt: stamp };
    }

    existing.players = nextPlayers;
    existing.updatedAt = now;
    const savedLocal = this.writeLocal(current);
    this._deliverData(savedLocal, true);

    if (this.mode === "firebase") {
      if (this.engine === "pocketbase") {
        await this._writePocketBaseEntityMeta(this.tournamentSlug, {
          entityType: "flight",
          entityId: flightId,
          action: "patch",
          playerPatches
        });
      } else {
        const isSharded = this.storageLayout === "sharded_v2";
        if (isSharded && this._shardedEntitiesCache.flights[flightId]) {
          this._shardedEntitiesCache.flights[flightId].players = nextPlayers;
          this._shardedEntitiesCache.flights[flightId].updatedAt = now;
        }
        await this._writeEntityPatchRemote({
          rtdbUpdates: {
            [`flights/${flightId}/players`]: nextPlayers,
            [`flights/${flightId}/updatedAt`]: now,
            updatedAt: now
          }
        });
      }
    }
    return { changedPlayers, paperVerifiedAt: stamp };
  },

  async updateFlightPins(pinPairs) {
    this._requireAdmin("cập nhật mã PIN Flight");
    if (!Array.isArray(pinPairs) || pinPairs.length === 0) return;
    if (this.mode === "firebase" && this.storageLayout === "sharded_v2" && this.engine !== "pocketbase") {
      await this._ensurePrivateVaultLoaded(this.tournamentSlug, { strict: true });
    }
    const isSameSession = this._captureSessionGuard();
    const current = this._cloneCurrent();
    const map = new Map(pinPairs.map((p) => [p.id, this._normalizePinValue(p.pin, false)]));
    const prevPinMap = new Map();
    const flightPinsPatch = {};
    map.forEach((pinVal, id) => {
      flightPinsPatch[id] = pinVal || null;
    });
    current.flights = current.flights.map((f) => {
      if (!map.has(f.id)) return f;
      prevPinMap.set(f.id, this._normalizePinValue(f.pin, false));
      return { ...f, pin: map.get(f.id) };
    });
    const revertVault = this._applyLocalPinVaultPatch?.(this.tournamentSlug, {
      flightPins: flightPinsPatch
    });
    const savedLocal = this.writeLocal(current);
    this._deliverData(savedLocal, true);

    if (this.mode === "firebase") {
      try {
        if (this.engine === "pocketbase") {
          await this._patchPocketBaseEntityPins(this.tournamentSlug, {
            flightPins: flightPinsPatch
          });
          return;
        }
        if (this.storageLayout === "sharded_v2") {
          await this._syncPinVaultAndClaims(
            this.tournamentSlug,
            this._extractVaultFromNormalized(current, this.tournamentSlug),
            { requiredEngine: "rtdb" }
          );
        } else {
          const now = this.nowServer();
          const rtdbUpdates = { updatedAt: now };
          pinPairs.forEach(({ id, pin }) => {
            const cleanPin = this._normalizePinValue(pin, false);
            rtdbUpdates[`flights/${id}/pin`] = cleanPin;
          });
          await this._writeEntityPatchRemote({ rtdbUpdates });
        }
      } catch (err) {
        revertVault?.();
        if (isSameSession()) {
          const latest = this._cloneCurrent();
          latest.flights = latest.flights.map((f) =>
            prevPinMap.has(f.id) ? { ...f, pin: prevPinMap.get(f.id) } : f
          );
          const rolled = this.writeLocal(latest, { immediate: true });
          this._deliverData(rolled, true);
        }
        throw err;
      }
    }
  }
};
