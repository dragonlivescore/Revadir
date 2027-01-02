/**
 * Các thao tác ghi dữ liệu Đối Kháng (Match Play — Match CRUD, Start Hole, Hole Result, Lock, PIN).
 */

import { clampHoleForCombo } from "../../config/courses.js";
import { MatchPlayEngine, normalizeMatchDay } from "../../engines/match-play-engine.js";
import { estimatePayloadBytes } from "../engine-telemetry.js";
import {
  canActorEditScores,
  generateAuditEventId,
  hasScoreValueChanged,
  validateAdminCorrectionReason
} from "../audit-service.js";
import { isTransientNetworkError } from "./constants.js";
import { ERROR_CODES, classifyErrorCode, createAppError } from "../../utils/errors.js";

export const mutationsMatchMixin = {
  async syncOfficialDay2Roster(day2Matches) {
    this._requireAdmin("cập nhật danh sách Ngày 2");
    const current = this._cloneCurrent();
    this._assertAdminStatusEditable(current);
    const existingById = new Map(current.matches.map((m) => [m.id, m]));
    const now = this.nowServer();

    day2Matches.forEach((fresh) => {
      const prev = existingById.get(fresh.id);
      const merged = this._serializeMatch(
        {
          ...fresh,
          pin: prev && prev.pin ? prev.pin : fresh.pin,
          startHole: prev && prev.startHoleExplicit ? prev.startHole : 10,
          startHoleExplicit: Boolean(prev && prev.startHoleExplicit),
          locked: Boolean(prev && prev.locked),
          adminUnlockedOverride: Boolean(prev && prev.adminUnlockedOverride),
          finishedAt: prev && prev.finishedAt ? prev.finishedAt : null,
          holes: prev && prev.holes ? prev.holes : {}
        },
        current.settings,
        { includePin: true, updatedAt: now }
      );
      if (prev) Object.assign(prev, merged);
      else current.matches.push(merged);
    });

    await this.setFullTournament(current, { overwriteScores: false });
    return day2Matches.length;
  },

  async updateMatchMeta(matchId, metaFields) {
    this._requireAdmin("cập nhật thông tin trận đấu");
    const isSameSession = this._captureSessionGuard();
    const current = this._cloneCurrent();
    const existing = current.matches.find((m) => m.id === matchId);
    if (!existing) return;
    this._assertAdminStatusEditable(current);

    const day = normalizeMatchDay(metaFields.day ?? existing.day);
    const comboId = MatchPlayEngine.resolveCourseCombo(day, current.settings, metaFields);
    const hasExplicitPin = Boolean(metaFields && Object.prototype.hasOwnProperty.call(metaFields, "pin"));
    const prevPin = this._normalizePinValue(existing.pin, false);
    const nextPin = hasExplicitPin ? this._normalizePinValue(metaFields.pin, false) : prevPin;
    const pinChanged = Boolean(hasExplicitPin && nextPin !== prevPin);
    const prevMetaSnapshot = {
      order: existing.order,
      day: existing.day,
      matchNumber: existing.matchNumber,
      format: existing.format,
      teeTime: existing.teeTime,
      courseCombo: existing.courseCombo,
      startHole: existing.startHole,
      startHoleExplicit: existing.startHoleExplicit,
      teamAPlayers: existing.teamAPlayers,
      teamBPlayers: existing.teamBPlayers,
      startingUp: existing.startingUp
    };

    const publicMeta = {
      order: day * 100 + Number(metaFields.matchNumber || existing.matchNumber),
      day,
      matchNumber: Number(metaFields.matchNumber || existing.matchNumber),
      format: metaFields.format === "4B" ? "4B" : "SM",
      teeTime: metaFields.teeTime || "",
      courseCombo: comboId,
      startHole: clampHoleForCombo(metaFields.startHole, comboId),
      startHoleExplicit: Boolean(metaFields.startHoleExplicit),
      teamAPlayers: metaFields.teamAPlayers,
      teamBPlayers: metaFields.teamBPlayers,
      startingUp: MatchPlayEngine.roundHalf(metaFields.startingUp)
    };

    Object.assign(existing, publicMeta, { pin: nextPin });
    const revertVault = pinChanged
      ? this._applyLocalPinVaultPatch?.(this.tournamentSlug, { matchPins: { [matchId]: nextPin || null } })
      : null;
    const savedLocal = this.writeLocal(current);
    this._deliverData(savedLocal, true);

    if (this.mode === "firebase") {
      let pinCommittedRemote = false;
      try {
        if (this.engine === "pocketbase") {
          if (pinChanged) {
            await this._patchPocketBaseEntityPins(this.tournamentSlug, {
              matchPins: { [matchId]: nextPin || null }
            });
            pinCommittedRemote = true;
          }
          await this._writePocketBaseEntityMeta(this.tournamentSlug, {
            entityType: "match",
            entityId: matchId,
            action: "patch",
            meta: publicMeta
          });
          return;
        }
        const now = this.nowServer();
        const isSharded = this.storageLayout === "sharded_v2";
        const isHiddenDay =
          day >= 2 && Boolean(this._shouldHideMatchPlayLaterDays?.(current.settings));
        const fullSerialized = this._serializeMatch(existing, current.settings, {
          includePin: isSharded ? false : true,
          updatedAt: now
        });
        const patchBase = isSharded ? { ...publicMeta, updatedAt: now } : { ...publicMeta, pin: nextPin };
        const publicPatch = isHiddenDay
          ? {
              ...patchBase,
              teamAPlayers: [],
              teamBPlayers: [],
              holes: {},
              startingUp: 0,
              hiddenByPrivacy: true
            }
          : patchBase;
        if (isSharded && this._shardedEntitiesCache.matches[matchId]) {
          Object.assign(this._shardedEntitiesCache.matches[matchId], publicPatch);
        }

        const rtdbUpdates = { updatedAt: now };
        Object.entries(publicPatch).forEach(([k, v]) => {
          rtdbUpdates[`matches/${matchId}/${k}`] = v;
        });

        if (isSharded && pinChanged) {
          await this._ensurePrivateVaultLoaded(this.tournamentSlug, { strict: true });
          const revertAfterEnsure = this._applyLocalPinVaultPatch?.(this.tournamentSlug, {
            matchPins: { [matchId]: nextPin || null }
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

        if (isHiddenDay && this.rtdb && typeof this.rtdb.ref === "function" && this.tournamentSlug) {
          await this.rtdb
            .ref(`${this.rtdbPath}/private_matches/${this.tournamentSlug}/${matchId}`)
            .set(fullSerialized);
        } else if (!isHiddenDay && this.rtdb && typeof this.rtdb.ref === "function" && this.tournamentSlug) {
          await this.rtdb
            .ref(`${this.rtdbPath}/private_matches/${this.tournamentSlug}/${matchId}`)
            .remove()
            .catch(() => {});
        }

        await this._writeEntityPatchRemote({ rtdbUpdates });
      } catch (err) {
        if (!pinCommittedRemote) {
          revertVault?.();
        }
        if (isSameSession()) {
          const latest = this._cloneCurrent();
          latest.matches = latest.matches.map((m) => {
            if (m.id !== matchId) return m;
            return {
              ...m,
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

  async upsertMatch(matchObj) {
    this._requireAdmin("thêm/sửa trận đấu");
    const isSameSession = this._captureSessionGuard();
    const current = this._cloneCurrent();
    const existing = current.matches.find((m) => m.id === matchObj.id);
    if (existing) {
      return this.updateMatchMeta(existing.id, matchObj);
    }
    this._assertAdminStatusEditable(current);

    const now = this.nowServer();
    const normalizedPin = this._normalizePinValue(matchObj.pin, false);
    const withPin = this._serializeMatch({ ...matchObj, pin: normalizedPin }, current.settings, { includePin: true, updatedAt: now });
    const publicMatch = this._serializeMatch({ ...matchObj, pin: normalizedPin }, current.settings, { includePin: false, updatedAt: now });
    current.matches.push(withPin);

    const revertVault = normalizedPin
      ? this._applyLocalPinVaultPatch?.(this.tournamentSlug, { matchPins: { [publicMatch.id]: normalizedPin } })
      : null;

    const savedLocal = this.writeLocal(current);
    this._deliverData(savedLocal, true);

    if (this.mode === "firebase") {
      let entityCreatedRemote = false;
      try {
        if (this.engine === "pocketbase") {
          const { holes: _ignoredHoles, ...metaWithoutHoles } = publicMatch;
          await this._writePocketBaseEntityMeta(this.tournamentSlug, {
            entityType: "match",
            entityId: publicMatch.id,
            action: "upsert",
            meta: metaWithoutHoles
          });
          entityCreatedRemote = true;
          if (normalizedPin) {
            await this._patchPocketBaseEntityPins(this.tournamentSlug, {
              matchPins: { [publicMatch.id]: normalizedPin }
            });
          }
          return;
        }
        const isSharded = this.storageLayout === "sharded_v2";
        const entityPayload = isSharded ? publicMatch : withPin;
        const isHiddenDay =
          Number(entityPayload.day) >= 2 && Boolean(this._shouldHideMatchPlayLaterDays?.(current.settings));
        const publicEntityPayload = isHiddenDay ? this._redactMatchForPublicRtdb(entityPayload) : entityPayload;
        if (isSharded) {
          this._shardedEntitiesCache.matches[publicMatch.id] = publicEntityPayload;
        }

        if (isSharded) {
          await this._ensurePrivateVaultLoaded(this.tournamentSlug, { strict: true });
          await this._syncPinVaultAndClaims(
            this.tournamentSlug,
            this._extractVaultFromNormalized(current, this.tournamentSlug),
            { requiredEngine: "rtdb" }
          );
        }

        if (isHiddenDay && this.rtdb && typeof this.rtdb.ref === "function" && this.tournamentSlug) {
          await this.rtdb
            .ref(`${this.rtdbPath}/private_matches/${this.tournamentSlug}/${entityPayload.id}`)
            .set(entityPayload);
        }

        await this._writeEntityPatchRemote({
          rtdbUpdates: { [`matches/${entityPayload.id}`]: publicEntityPayload, updatedAt: now }
        });
      } catch (err) {
        revertVault?.();
        if (isSameSession()) {
          const latest = this._cloneCurrent();
          if (entityCreatedRemote) {
            latest.matches = latest.matches.map((m) => (m.id === publicMatch.id ? { ...m, pin: "" } : m));
          } else {
            latest.matches = latest.matches.filter((m) => m.id !== publicMatch.id);
            if (this._shardedEntitiesCache?.matches) {
              delete this._shardedEntitiesCache.matches[publicMatch.id];
            }
          }
          const rolled = this.writeLocal(latest, { immediate: true });
          this._deliverData(rolled, true);
        }
        throw err;
      }
    }
  },

  async deleteMatch(matchId) {
    this._requireAdmin("xóa trận đấu");
    const isSameSession = this._captureSessionGuard();
    const current = this._cloneCurrent();
    this._assertAdminStatusEditable(current);
    const deletedMatch = current.matches.find((m) => m.id === matchId) || null;
    current.matches = current.matches.filter((m) => m.id !== matchId);
    const revertVault = this._applyLocalPinVaultPatch?.(this.tournamentSlug, {
      matchPins: { [matchId]: null }
    });
    const savedLocal = this.writeLocal(current);
    this._deliverData(savedLocal, true);

    if (this.mode === "firebase") {
      let entityDeletedRemote = false;
      try {
        if (this.engine === "pocketbase") {
          await this._writePocketBaseEntityMeta(this.tournamentSlug, {
            entityType: "match",
            entityId: matchId,
            action: "delete"
          });
          entityDeletedRemote = true;
          await this._patchPocketBaseEntityPins(this.tournamentSlug, {
            matchPins: { [matchId]: null }
          });
          return;
        }
        const now = this.nowServer();
        const isSharded = this.storageLayout === "sharded_v2";
        if (isSharded) {
          delete this._shardedEntitiesCache.matches[matchId];
        }

        if (isSharded) {
          await this._ensurePrivateVaultLoaded(this.tournamentSlug, { strict: true });
          const revertAfterEnsure = this._applyLocalPinVaultPatch?.(this.tournamentSlug, {
            matchPins: { [matchId]: null }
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

        if (this.rtdb && typeof this.rtdb.ref === "function" && this.tournamentSlug) {
          await this.rtdb
            .ref(`${this.rtdbPath}/private_matches/${this.tournamentSlug}/${matchId}`)
            .remove()
            .catch(() => {});
        }

        await this._writeEntityPatchRemote({
          rtdbUpdates: { [`matches/${matchId}`]: null, updatedAt: now }
        });
      } catch (err) {
        if (!entityDeletedRemote) {
          revertVault?.();
          if (deletedMatch && isSameSession()) {
            const latest = this._cloneCurrent();
            if (!latest.matches.some((m) => m.id === matchId)) {
              latest.matches.push(deletedMatch);
            }
            const rolled = this.writeLocal(latest, { immediate: true });
            this._deliverData(rolled, true);
          }
        }
        throw err;
      }
    }
  },

  async updateMatchPins(pinPairs) {
    this._requireAdmin("cập nhật mã PIN trận đấu");
    if (!Array.isArray(pinPairs) || pinPairs.length === 0) return;
    if (this.mode === "firebase" && this.storageLayout === "sharded_v2" && this.engine !== "pocketbase") {
      await this._ensurePrivateVaultLoaded(this.tournamentSlug, { strict: true });
    }
    const isSameSession = this._captureSessionGuard();
    const current = this._cloneCurrent();
    const map = new Map(pinPairs.map((p) => [p.id, this._normalizePinValue(p.pin, false)]));
    const prevPinMap = new Map();
    const matchPinsPatch = {};
    map.forEach((pinVal, id) => {
      matchPinsPatch[id] = pinVal || null;
    });
    current.matches = current.matches.map((m) => {
      if (!map.has(m.id)) return m;
      prevPinMap.set(m.id, this._normalizePinValue(m.pin, false));
      return { ...m, pin: map.get(m.id) };
    });
    const revertVault = this._applyLocalPinVaultPatch?.(this.tournamentSlug, {
      matchPins: matchPinsPatch
    });
    const savedLocal = this.writeLocal(current);
    this._deliverData(savedLocal, true);

    if (this.mode === "firebase") {
      try {
        if (this.engine === "pocketbase") {
          await this._patchPocketBaseEntityPins(this.tournamentSlug, {
            matchPins: matchPinsPatch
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
            const clean = this._normalizePinValue(pin, false);
            rtdbUpdates[`matches/${id}/pin`] = clean;
          });
          await this._writeEntityPatchRemote({ rtdbUpdates });
        }
      } catch (err) {
        revertVault?.();
        if (isSameSession()) {
          const latest = this._cloneCurrent();
          latest.matches = latest.matches.map((m) =>
            prevPinMap.has(m.id) ? { ...m, pin: prevPinMap.get(m.id) } : m
          );
          const rolled = this.writeLocal(latest, { immediate: true });
          this._deliverData(rolled, true);
        }
        throw err;
      }
    }
  },

  async setMatchLock(matchId, lockPatch = {}) {
    return this._applyEntityLockPatch({
      subCollection: "matches",
      controlMapKey: "matchLocks",
      entityId: matchId,
      lockPatch,
      adminActionLabel: "mở khóa sửa điểm trận đấu"
    });
  },

  async _writeMatchStartHoleRemote(matchId, cleanHole, now, opId = "") {
    if (this.engine === "pocketbase") {
      const pbAdapter = await this._loadPocketBaseAdapter();
      await this._runRemoteWriteWithOfflineGuard(() =>
        pbAdapter.writeStartHole({
          slug: this.tournamentSlug,
          entityType: "match",
          entityId: matchId,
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

    // Chỉ ghi đúng nhánh con `matches/{matchId}/*` để khớp quyền Caddie trong `database.rules.json`
    const rtdbUpdates = {
      [`matches/${matchId}/startHole`]: cleanHole,
      [`matches/${matchId}/startHoleExplicit`]: true,
      [`matches/${matchId}/updatedAt`]: now
    };

    if (this._isHiddenDayMatchInCurrent?.(matchId) && this.rtdb && typeof this.rtdb.ref === "function" && this.tournamentSlug) {
      await this.rtdb
        .ref(`${this.rtdbPath}/private_matches/${this.tournamentSlug}/${matchId}`)
        .update({
          startHole: cleanHole,
          startHoleExplicit: true,
          updatedAt: now
        })
        .catch(() => {});
    }

    await this._writeEntityPatchRemote({
      rtdbUpdates,
      useOfflineGuard: true
    });
  },

  async updateMatchStartHole(matchId, startHole) {
    const current = this._cloneCurrent();
    const target = current.matches.find((m) => m.id === matchId);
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
    const preStats = MatchPlayEngine.evaluateMatch(
      target,
      current.settings?.teamAName || "ĐỘI A",
      current.settings?.teamBName || "ĐỘI B",
      current.settings
    );
    const lockState = MatchPlayEngine.getMatchLockState(target, preStats, current.settings, now);
    if (lockState.isLocked && !(actor.role === "admin" && lockState.reason === "draft")) {
      throw createAppError(ERROR_CODES.LOCKED, {
        legacyCode: "MATCH_LOCKED",
        message: `MATCH_LOCKED: ${lockState.label}`,
        userMessage: lockState.label,
        affectsData: false
      });
    }

    const comboId = MatchPlayEngine.resolveCourseCombo(target.day, current.settings, target);
    const cleanHole = clampHoleForCombo(startHole, comboId);
    const prevStartHole = target.startHole;
    const prevExplicit = Boolean(target.startHoleExplicit);
    const prevUpdatedAt = target.updatedAt || 0;
    target.startHole = cleanHole;
    target.startHoleExplicit = true;
    target.updatedAt = now;
    this._recordEntityWriteWatermark?.("match", matchId, now);
    const savedLocal = this.writeLocal(current);
    this._deliverData(savedLocal, true);

    if (this.mode === "firebase") {
      try {
        await this._writeMatchStartHoleRemote(matchId, cleanHole, now);
        this._clearOfflineQueueEntry(`mch_sh_${matchId}`);
      } catch (err) {
        if (isTransientNetworkError(err)) {
          this._enqueueOfflineMutation({
            kind: "match_start_hole",
            dedupKey: `mch_sh_${matchId}`,
            matchId,
            startHole: cleanHole,
            updatedAt: now
          });
          return;
        }
        this._clearEntityWriteWatermark?.("match", matchId, now);
        const latestNow = this._cloneCurrent();
        const curM = latestNow.matches.find((m) => m.id === matchId);
        if (curM) {
          curM.startHole = prevStartHole;
          curM.startHoleExplicit = prevExplicit;
          if ((Number(curM.updatedAt) || 0) <= now) {
            if (prevUpdatedAt) curM.updatedAt = prevUpdatedAt;
            else delete curM.updatedAt;
          }
          const reverted = this.writeLocal(latestNow);
          this._deliverData(reverted, true);
        }
        throw err;
      }
    }
  },

  async _writeMatchHoleRemote(matchId, holeKey, cleanVal, autoStartHole, resetStartHole, nextFinishedAt, now, opId = "") {
    if (this.engine === "pocketbase") {
      const pbAdapter = await this._loadPocketBaseAdapter();
      // Chuẩn hóa về mã A/B/H tương thích tuyệt đối với hook PocketBase VPS cả cũ lẫn mới
      const pbVal =
        cleanVal === "TIGER"
          ? "A"
          : cleanVal === "LION"
            ? "B"
            : cleanVal === "TIED"
              ? "H"
              : cleanVal !== undefined
                ? cleanVal
                : null;
      const body = {
        slug: this.tournamentSlug,
        matchId,
        holeKey: String(holeKey),
        value: pbVal,
        opId: opId || undefined
      };
      if (autoStartHole !== null && autoStartHole !== undefined) {
        body.autoStartHole = autoStartHole;
      }
      if (resetStartHole !== null && resetStartHole !== undefined) {
        body.resetStartHole = resetStartHole;
      }
      if (nextFinishedAt !== undefined) {
        body.nextFinishedAt = nextFinishedAt;
      }
      await this._runRemoteWriteWithOfflineGuard(() => pbAdapter.writeMatchHole(body));
      this.stats.pbWrites = (this.stats.pbWrites || 0) + 1;
      this.stats.pbBytesWritten = (this.stats.pbBytesWritten || 0) + estimatePayloadBytes(body);
      if (this.standbyState && this.standbyState.targetEngine === "rtdb") {
        this.standbyState.inSync = false;
        this.standbyState.scoreLag = (Number(this.standbyState.scoreLag) || 0) + 1;
      }
      this._bumpStats();
      return;
    }

    // Chỉ ghi đúng nhánh con `matches/{matchId}/*` để khớp quyền Caddie trong `database.rules.json`
    const nextStart = autoStartHole !== null ? autoStartHole : resetStartHole !== null ? resetStartHole : null;
    const isHiddenDay = Boolean(this._isHiddenDayMatchInCurrent?.(matchId));
    const rtdbUpdates = {
      [`matches/${matchId}/updatedAt`]: now
    };
    if (!isHiddenDay) {
      rtdbUpdates[`matches/${matchId}/holes/${holeKey}`] = cleanVal !== null ? cleanVal : null;
    }

    if (nextStart !== null) {
      rtdbUpdates[`matches/${matchId}/startHole`] = nextStart;
    }
    if (nextFinishedAt !== undefined) {
      rtdbUpdates[`matches/${matchId}/finishedAt`] = nextFinishedAt;
    }

    if (isHiddenDay && this.rtdb && typeof this.rtdb.ref === "function" && this.tournamentSlug) {
      const privUpdates = {
        [`holes/${holeKey}`]: cleanVal !== null ? cleanVal : null,
        updatedAt: now
      };
      if (nextStart !== null) privUpdates.startHole = nextStart;
      if (nextFinishedAt !== undefined) privUpdates.finishedAt = nextFinishedAt;
      await this._runRemoteWriteWithOfflineGuard(() =>
        this.rtdb.ref(`${this.rtdbPath}/private_matches/${this.tournamentSlug}/${matchId}`).update(privUpdates)
      );
    }

    await this._writeEntityPatchRemote({
      rtdbUpdates,
      useOfflineGuard: true
    });
  },

  async setHoleResult(matchId, holeNumber, value, options = {}) {
    const optimistic = this._cloneCurrent();
    const target = optimistic.matches.find((m) => m.id === matchId);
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
    const teamAName = optimistic.settings?.teamAName || "ĐỘI A";
    const teamBName = optimistic.settings?.teamBName || "ĐỘI B";

    const preStats = MatchPlayEngine.evaluateMatch(target, teamAName, teamBName, optimistic.settings);
    const lockState = MatchPlayEngine.getMatchLockState(target, preStats, optimistic.settings, now);
    if (lockState.isLocked && !(actor.role === "admin" && lockState.reason === "draft")) {
      throw createAppError(ERROR_CODES.LOCKED, {
        legacyCode: "MATCH_LOCKED",
        message: `MATCH_LOCKED: ${lockState.label}`,
        userMessage: lockState.label,
        affectsData: false
      });
    }

    const day = normalizeMatchDay(options.day || target.day);
    const comboId = MatchPlayEngine.resolveCourseCombo(day, optimistic.settings, target);
    const holeRange = MatchPlayEngine.getHoleRange(day, optimistic.settings, target);

    const cleanHoleNum = clampHoleForCombo(holeNumber, comboId);
    const holeKey = String(cleanHoleNum);
    const prevHoleVal = target.holes?.[holeKey] ?? null;
    const prevStartHole = target.startHole;
    const prevFinishedAt = target.finishedAt || null;

    const upper = String(value || "").trim().toUpperCase();
    let cleanVal = null;
    if (upper === "A" || upper === "TIGER") cleanVal = "TIGER";
    else if (upper === "B" || upper === "LION") cleanVal = "LION";
    else if (upper === "AS" || upper === "TIED") cleanVal = "TIED";

    const modifiesExisting = prevHoleVal !== null && prevHoleVal !== cleanVal;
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

    const auditEventId = options.auditEventId || generateAuditEventId("aud_mch");
    const matchPlayers = [...(target.teamAPlayers || []), ...(target.teamBPlayers || [])].map(
      (p, idx) => ({
        id: String(p?.id || `p_${idx + 1}`),
        name: String(p?.name || "")
      })
    );
    const auditPayload = {
      eventId: auditEventId,
      entityType: "match",
      entityId: matchId,
      scope: "hole",
      holeNumber: cleanHoleNum,
      players: matchPlayers,
      oldValue: prevHoleVal,
      newValue: cleanVal,
      actorUid: actor.actorUid,
      actorLabel: actor.actorLabel,
      role: actor.role,
      clientTimestamp: now,
      source: isAdminCorrection ? "admin_correction" : options.auditSource || "realtime",
      reason: cleanReason
    };

    const prevUpdatedAt = target.updatedAt || 0;
    const autoStartHole =
      cleanVal !== null && options.autoStartHole && !target.startHoleExplicit
        ? clampHoleForCombo(options.autoStartHole, comboId)
        : null;
    const resetStartHole =
      cleanVal === null && options.resetAutoStartHole && !target.startHoleExplicit ? holeRange.min : null;

    let nextFinishedAt = undefined;
    if (!target.holes) target.holes = {};
    if (cleanVal) {
      target.holes[holeKey] = cleanVal;
      if (autoStartHole !== null) target.startHole = autoStartHole;
    } else {
      delete target.holes[holeKey];
      if (resetStartHole !== null) target.startHole = resetStartHole;
    }

    const postStats = MatchPlayEngine.evaluateMatch(target, teamAName, teamBName, optimistic.settings);
    // VÁ LỖI RESET BỘ ĐẾM 60 GIÂY VÔ HẠN: chỉ gắn `finishedAt` lần đầu khi trận vừa chạm trạng thái kết thúc!
    if (postStats.isFinished) {
      if (!target.finishedAt) {
        nextFinishedAt = now;
        target.finishedAt = now;
      }
    } else if (target.finishedAt) {
      nextFinishedAt = null;
      target.finishedAt = null;
    }

    target.updatedAt = now;
    this._recordEntityWriteWatermark?.("match", matchId, now);
    const savedLocal = this.writeLocal(optimistic);
    this._deliverData(savedLocal);

    if (this.mode === "firebase") {
      const holeDedupKey = `mch_${matchId}_h_${holeKey}`;
      try {
        await this._writeMatchHoleRemote(
          matchId,
          holeKey,
          cleanVal,
          autoStartHole,
          resetStartHole,
          nextFinishedAt,
          now
        );
        this._clearOfflineQueueEntry(holeDedupKey);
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
              await this._writeMatchHoleRemote(
                matchId,
                holeKey,
                cleanVal,
                autoStartHole,
                resetStartHole,
                nextFinishedAt,
                now
              );
              this._clearOfflineQueueEntry(holeDedupKey);
              const auditRes = hasScoreValueChanged(prevHoleVal, cleanVal)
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
              await this._writeMatchHoleRemote(
                matchId,
                holeKey,
                cleanVal,
                autoStartHole,
                resetStartHole,
                nextFinishedAt,
                now
              );
              this._clearOfflineQueueEntry(holeDedupKey);
              const auditRes = hasScoreValueChanged(prevHoleVal, cleanVal)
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

        if (isTransientNetworkError(activeErr)) {
          this._enqueueOfflineMutation({
            kind: "match_hole",
            dedupKey: holeDedupKey,
            matchId,
            holeNumber: cleanHoleNum,
            cleanVal,
            autoStartHole,
            resetStartHole,
            nextFinishedAt,
            updatedAt: now,
            options,
            auditMeta: auditPayload
          });
          return { queuedOffline: true, auditEventId };
        }

        // Rollback phẫu thuật đúng 1 hố `holeKey`
        this._clearEntityWriteWatermark?.("match", matchId, now);
        const latestNow = this._cloneCurrent();
        const curM = latestNow.matches.find((m) => m.id === matchId);
        if (curM) {
          if (!curM.holes) curM.holes = {};
          if (prevHoleVal) curM.holes[holeKey] = prevHoleVal;
          else delete curM.holes[holeKey];
          if ((autoStartHole !== null || resetStartHole !== null) && !curM.startHoleExplicit) {
            curM.startHole = prevStartHole;
          }
          if (nextFinishedAt !== undefined && (curM.finishedAt || null) === nextFinishedAt) {
            curM.finishedAt = prevFinishedAt;
          }
          if ((Number(curM.updatedAt) || 0) <= now) {
            if (prevUpdatedAt) curM.updatedAt = prevUpdatedAt;
            else delete curM.updatedAt;
          }
          const reverted = this.writeLocal(latestNow);
          this._deliverData(reverted, true);
        }
        throw activeErr;
      }
    }

    const auditRes = hasScoreValueChanged(prevHoleVal, cleanVal)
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

  async adminCorrectMatchHole(matchId, holeNumber, value, reason, options = {}) {
    this._requireAdmin("chỉnh sửa điểm trận đấu (Admin Correction)");
    const check = validateAdminCorrectionReason(reason);
    if (!check.ok) {
      throw createAppError(ERROR_CODES.VALIDATION, {
        legacyCode: check.code,
        message: check.message,
        userMessage: check.message,
        affectsData: false
      });
    }
    return this.setHoleResult(matchId, holeNumber, value, {
      ...options,
      auditSource: "admin_correction",
      auditReason: check.reason
    });
  }
};
