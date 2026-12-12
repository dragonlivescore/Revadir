/**
 * Chuẩn hóa dữ liệu giải đấu, bộ đệm cục bộ, helper ghi 2-DB (PocketBase CHÍNH / RTDB DỰ PHÒNG)
 * và các thao tác cấp toàn giải (`updateSettings`, `setGlobalScoringLock`, `resetAllScores`).
 */

import { clampHoleForCombo, normalizeCourseComboId, normalizeActiveCourseCombos } from "../../config/courses.js";
import { MatchPlayEngine, normalizeMatchDay } from "../../engines/match-play-engine.js";
import {
  StrokePlayEngine,
  getDefaultPrizeConfig,
  normalizeGuestConfig,
  normalizeTeamCompetitionConfig,
  normalizeTeamDivisionCode,
  resolvePreferLowerHdcOnTie
} from "../../engines/stroke-play-engine.js";
import { sanitizeClubName } from "./branding.js";
import { DEFAULT_TOURNAMENT_SETTINGS, createBlankTournament } from "./constants.js";
import { normalizeResultStatus } from "../audit-service.js";
import { estimatePayloadBytes } from "../engine-telemetry.js";

export const mutationsCommonMixin = {
  normalizeMatchPlayers(rawPlayers, fallbackName, format) {
    let arr = [];
    if (Array.isArray(rawPlayers)) {
      arr = rawPlayers.filter(Boolean);
    } else if (rawPlayers && typeof rawPlayers === "object") {
      arr = Object.keys(rawPlayers)
        .sort()
        .map((k) => rawPlayers[k])
        .filter(Boolean);
    }

    if (arr.length === 0) {
      arr = [{ name: fallbackName || "Golfer", hdc: 0 }];
    }

    const limit = format === "4B" ? 2 : 1;
    const cleaned = arr.slice(0, limit).map((p) => ({
      name: String(p.name || "Golfer").trim(),
      hdc: Number(p.hdc) || 0
    }));

    if (format === "4B" && cleaned.length < 2) {
      cleaned.push({ name: "Golfer 2", hdc: 0 });
    }
    return cleaned;
  },

  normalizeFlightPlayers(rawPlayers) {
    let arr = [];
    if (Array.isArray(rawPlayers)) {
      arr = rawPlayers.filter(Boolean);
    } else if (rawPlayers && typeof rawPlayers === "object") {
      arr = Object.keys(rawPlayers)
        .sort()
        .map((k) => rawPlayers[k])
        .filter(Boolean);
    }
    return arr.map((p, idx) => ({
      id: String(p.id || `p${idx + 1}`).trim(),
      name: String(p.name || `Golfer ${idx + 1}`).trim(),
      vga: String(p.vga || "").trim(),
      club: sanitizeClubName(p.club),
      hdc: Math.round(Number(p.hdc) || 0),
      divisionId: String(p.divisionId || "").trim(),
      teamDivision: normalizeTeamDivisionCode(p.teamDivision),
      excluded: Boolean(p.excluded === true)
    }));
  },

  normalizeTournament(raw) {
    const safeRaw = raw && typeof raw === "object" ? raw : {};
    const rawSettings = safeRaw.settings || {};
    const activeVault =
      this.clientContext.adminUnlocked &&
      this._privateVaultCache &&
      this._privateVaultCache.slug === this.tournamentSlug
        ? this._privateVaultCache
        : null;

    let formatType = rawSettings.formatType;
    if (!formatType) {
      if (safeRaw.flights && !safeRaw.matches) formatType = "stroke_net";
      else formatType = "match_up_cap";
    }

    const courseCombo = normalizeCourseComboId(rawSettings.courseCombo || "AB", "AB");
    const day1CourseCombo = normalizeCourseComboId(rawSettings.day1CourseCombo || courseCombo, courseCombo);
    const day2CourseCombo = normalizeCourseComboId(rawSettings.day2CourseCombo || "BC", "BC");
    const day3CourseCombo = normalizeCourseComboId(rawSettings.day3CourseCombo || "CA", "CA");
    const multiDayDefault =
      typeof rawSettings.multiDayMatchPlay === "boolean"
        ? rawSettings.multiDayMatchPlay
        : !rawSettings.formatType;
    const matchDaysCount = Math.min(
      3,
      Math.max(1, Number(rawSettings.matchDaysCount) || (multiDayDefault ? 2 : 1))
    );
    const activeCourseCombos = normalizeActiveCourseCombos(
      rawSettings.activeCourseCombos || (matchDaysCount >= 2 ? [day1CourseCombo, day2CourseCombo] : [courseCombo]),
      courseCombo
    );

    const rawAdminPin = rawSettings.adminPin ? String(rawSettings.adminPin).trim() : "";
    const resolvedAdminPin = rawAdminPin || activeVault?.adminPin || "";

    const settings = {
      ...DEFAULT_TOURNAMENT_SETTINGS,
      ...rawSettings,
      formatType,
      courseCombo,
      activeCourseCombos,
      day1CourseCombo,
      day2CourseCombo,
      day3CourseCombo,
      multiDayMatchPlay: matchDaysCount >= 2,
      matchDaysCount,
      matchHandicapRule:
        formatType === "match_scratch"
          ? "scratch"
          : rawSettings.matchHandicapRule || "up_headstart",
      maxScoreCap: rawSettings.maxScoreCap || "double_par",
      preferLowerHdcOnTie: resolvePreferLowerHdcOnTie(rawSettings, "division"),
      preferLowerHdcOnTieDivision: resolvePreferLowerHdcOnTie(rawSettings, "division"),
      preferLowerHdcOnTieBestNet: resolvePreferLowerHdcOnTie(rawSettings, "best_net"),
      countbackRule: rawSettings.countbackRule || "9_6_3_1",
      countbackShotgunMode: rawSettings.countbackShotgunMode || "course_card",
      caddieScoringMode: rawSettings.caddieScoringMode === "single_player" ? "single_player" : "flight",
      sys36MaxHdc: Math.max(0, Number(rawSettings.sys36MaxHdc) || 36),
      divisions: StrokePlayEngine.normalizeDivisions(rawSettings.divisions),
      prizeConfig: {
        ...getDefaultPrizeConfig(),
        ...(rawSettings.prizeConfig || {}),
        preferLowerHdcOnTie: resolvePreferLowerHdcOnTie(rawSettings, "division"),
        preferLowerHdcOnTieDivision: resolvePreferLowerHdcOnTie(rawSettings, "division"),
        preferLowerHdcOnTieBestNet: resolvePreferLowerHdcOnTie(rawSettings, "best_net")
      },
      guestConfig: normalizeGuestConfig(rawSettings.guestConfig),
      teamCompetition: normalizeTeamCompetitionConfig(rawSettings.teamCompetition),
      subtitle: String(rawSettings.subtitle || DEFAULT_TOURNAMENT_SETTINGS.subtitle).replace(
        /sân\s*(?:golf|gôn)\s*đồi\s*rồng/gi,
        "Dragon Golf Links"
      ),
      adminPin: resolvedAdminPin,
      hasAdminPin: Boolean(resolvedAdminPin || rawSettings.hasAdminPin),
      showDay2Public: Boolean(rawSettings.showDay2Public === true),
      scoringLocked: Boolean(rawSettings.scoringLocked === true),
      resultStatus: normalizeResultStatus(rawSettings.resultStatus, "LIVE"),
      resultStatusUpdatedAt: Number(rawSettings.resultStatusUpdatedAt) || 0,
      resultStatusUpdatedBy: String(rawSettings.resultStatusUpdatedBy || "").trim(),
      resultStatusReason: String(rawSettings.resultStatusReason || "").trim()
    };

    let matchesArr = [];
    if (Array.isArray(safeRaw.matches)) {
      matchesArr = safeRaw.matches.filter(Boolean);
    } else if (safeRaw.matches && typeof safeRaw.matches === "object") {
      matchesArr = Object.keys(safeRaw.matches)
        .map((key) => (safeRaw.matches[key] ? { id: key, ...safeRaw.matches[key] } : null))
        .filter(Boolean);
    }

    matchesArr.sort((a, b) => {
      const dayDiff = (Number(a.day) || 1) - (Number(b.day) || 1);
      if (dayDiff !== 0) return dayDiff;
      const numDiff = (Number(a.matchNumber) || a.order || 999) - (Number(b.matchNumber) || b.order || 999);
      if (numDiff !== 0) return numDiff;
      return (a.order || 999) - (b.order || 999);
    });

    const strategyId = MatchPlayEngine.resolveHandicapStrategyId(settings);
    matchesArr = matchesArr.map((m, i) => {
      const day = normalizeMatchDay(m.day);
      const format = m.format === "4B" ? "4B" : "SM";
      const matchNumber = Number(m.matchNumber) || i + 1;
      const id = m.id || `d${day}_m${matchNumber}_${i}`;
      const teamAPlayers = m.hiddenByPrivacy
        ? [{ name: "Đang ẩn danh sách", hdc: 0 }, ...(format === "4B" ? [{ name: "Đang ẩn danh sách", hdc: 0 }] : [])]
        : this.normalizeMatchPlayers(m.teamAPlayers, m.golferA, format);
      const teamBPlayers = m.hiddenByPrivacy
        ? [{ name: "Đang ẩn danh sách", hdc: 0 }, ...(format === "4B" ? [{ name: "Đang ẩn danh sách", hdc: 0 }] : [])]
        : this.normalizeMatchPlayers(m.teamBPlayers, m.golferB, format);
      const calc = MatchPlayEngine.calculateStartingUp(format, teamAPlayers, teamBPlayers, strategyId);
      const startingUp =
        typeof m.startingUp === "number" && Number.isFinite(m.startingUp)
          ? MatchPlayEngine.roundHalf(m.startingUp)
          : calc.startingUp;
      const mCombo = MatchPlayEngine.resolveCourseCombo(day, settings, m);
      const explicitPin = this._normalizePinValue(m.pin, false);
      const vaultPin = activeVault?.matchPins?.[id] || "";
      const pinVal = explicitPin || this._normalizePinValue(vaultPin, false);

      return {
        id,
        order: day * 100 + matchNumber,
        day,
        matchNumber,
        format,
        pin: pinVal,
        teeTime: m.teeTime || "",
        courseCombo: mCombo,
        startHole: clampHoleForCombo(m.startHole, mCombo),
        startHoleExplicit: Boolean(m.startHoleExplicit),
        teamAPlayers,
        teamBPlayers,
        startingUp,
        locked: Boolean(m.locked === true),
        adminUnlockedOverride: Boolean(m.adminUnlockedOverride === true),
        finishedAt: Number(m.finishedAt) > 0 ? Number(m.finishedAt) : null,
        holes: MatchPlayEngine.normalizeHoles(m.holes, day, settings, { ...m, courseCombo: mCombo }),
        updatedAt: Number(m.updatedAt) || 0
      };
    });

    let flightsArr = [];
    if (Array.isArray(safeRaw.flights)) {
      flightsArr = safeRaw.flights.filter(Boolean);
    } else if (safeRaw.flights && typeof safeRaw.flights === "object") {
      flightsArr = Object.keys(safeRaw.flights)
        .map((key) => (safeRaw.flights[key] ? { id: key, ...safeRaw.flights[key] } : null))
        .filter(Boolean);
    }

    flightsArr.sort((a, b) => {
      const numDiff = (Number(a.flightNumber) || a.order || 999) - (Number(b.flightNumber) || b.order || 999);
      if (numDiff !== 0) return numDiff;
      return String(a.id || "").localeCompare(String(b.id || ""));
    });

    flightsArr = flightsArr.map((fl, idx) => {
      const flightNumber = Number(fl.flightNumber) || idx + 1;
      const id = String(fl.id || `fl_${String(flightNumber).padStart(2, "0")}_${idx}`);
      const flCombo = normalizeCourseComboId(fl.courseCombo || settings.courseCombo || "AB", settings.courseCombo);
      const players = this.normalizeFlightPlayers(fl.players);
      const rawScores = fl.scores && typeof fl.scores === "object" ? fl.scores : {};
      const cleanedScores = {};
      players.forEach((p) => {
        const ps = StrokePlayEngine.normalizePlayerScores(rawScores[p.id], flCombo);
        if (Object.keys(ps).length > 0) {
          cleanedScores[p.id] = ps;
        }
      });
      const explicitPin = this._normalizePinValue(fl.pin, false);
      const vaultPin = activeVault?.flightPins?.[id] || "";
      const pinVal = explicitPin || this._normalizePinValue(vaultPin, false);

      return {
        id,
        order: Number(fl.order) || flightNumber,
        day: Number(fl.day) || 1,
        flightNumber,
        flightName: String(fl.flightName || `Flight ${String(flightNumber).padStart(2, "0")}`).trim(),
        pin: pinVal,
        teeTime: String(fl.teeTime || "").trim(),
        courseCombo: flCombo,
        startHole: clampHoleForCombo(fl.startHole, flCombo),
        startHoleExplicit: Boolean(fl.startHoleExplicit),
        locked: Boolean(fl.locked === true),
        adminUnlockedOverride: Boolean(fl.adminUnlockedOverride === true),
        finishedAt: Number(fl.finishedAt) > 0 ? Number(fl.finishedAt) : null,
        players,
        scores: cleanedScores,
        updatedAt: Number(fl.updatedAt) || 0
      };
    });

    return {
      schemaVersion: Number(safeRaw.schemaVersion) || 6,
      storageLayout: safeRaw.storageLayout || this.storageLayout || "sharded_v2",
      settings,
      matches: matchesArr,
      flights: flightsArr,
      updatedAt: safeRaw.updatedAt || Date.now()
    };
  },

  _stripPinsIfFirebase(normalized) {
    if (this.mode !== "firebase") return normalized;
    return {
      ...normalized,
      settings: this._sanitizeSettingsForPublic(normalized.settings),
      flights: (normalized.flights || []).map(({ pin, ...rest }) => ({ ...rest, pin: "" })),
      matches: (normalized.matches || []).map(({ pin, ...rest }) => ({ ...rest, pin: "" }))
    };
  },

  loadLocal() {
    if (!this.tournamentSlug) return null;
    try {
      const stored = localStorage.getItem(this.getCacheStorageKey());
      if (stored) {
        return this.normalizeTournament(JSON.parse(stored));
      }
    } catch (e) {}
    return null;
  },

  writeLocal(data) {
    const normalized = this.normalizeTournament(data);
    normalized.updatedAt = this.nowServer();
    if (this.tournamentSlug) {
      // Không bao giờ lưu mã PIN xuống localStorage khi đang chạy chế độ Firebase!
      const safeCache = this._stripPinsIfFirebase(normalized);
      this._safeSetLocalStorage(this.getCacheStorageKey(), JSON.stringify(safeCache), { critical: false });
    }
    return normalized;
  },

  _cloneCurrent() {
    const base = this._currentData || this.loadLocal() || createBlankTournament();
    return this.normalizeTournament(JSON.parse(JSON.stringify(base)));
  },

  /**
   * Helper điều phối ghi lên RTDB (REST / WebSocket) dùng chung cho Đấu Gậy (`flights`) và Đối Kháng (`matches`).
   */
  async _writeEntityPatchRemote({
    rtdbUpdates,
    useOfflineGuard = false
  }) {
    const exec = (factory) =>
      useOfflineGuard ? this._runRemoteWriteWithOfflineGuard(factory) : Promise.resolve().then(factory);

    if (this.engine === "rtdb") {
      if (this._isCaddieRestMode?.()) {
        await exec(() =>
          this._rtdbRestPatch(`${this.rtdbPath}/tournaments/${this.tournamentSlug}`, rtdbUpdates, {
            requireAuth: true,
            silent: true,
            timeoutMs: 8000
          })
        );
        this.stats.rtdbWrites++;
        if (this.standbyState && this.standbyState.targetEngine === "pocketbase") {
          this.standbyState.inSync = false;
          this.standbyState.scoreLag = (Number(this.standbyState.scoreLag) || 0) + 1;
        }
        this._bumpStats();
        return "rtdb_rest";
      }

      if (!this.rtdbRef && this._shouldUseRtdbWebSocket?.()) {
        this._ensureRtdbRefs?.();
      }
      if (this.rtdbRef) {
        await exec(() => this.rtdbRef.update(rtdbUpdates));
        this.stats.rtdbWrites++;
        this.stats.rtdbBytesWritten =
          (this.stats.rtdbBytesWritten || 0) + estimatePayloadBytes(rtdbUpdates);
        if (this.standbyState && this.standbyState.targetEngine === "pocketbase") {
          this.standbyState.inSync = false;
          this.standbyState.scoreLag = (Number(this.standbyState.scoreLag) || 0) + 1;
        }
        this._bumpStats();
        return "rtdb";
      }
    }

    return "";
  },

  /**
   * Helper khóa / mở khóa dùng chung cho cả Flight (`flights`) và Match (`matches`).
   * Tự động bảo vệ quyền RTDB khi Caddie bấm "Khóa Ngay" (không ghi `updatedAt` gốc / `adminUnlockedOverride`).
   */
  async _applyEntityLockPatch({ subCollection, controlMapKey, entityId, lockPatch = {}, adminActionLabel }) {
    if (lockPatch.locked === false || lockPatch.adminUnlockedOverride === true) {
      this._requireAdmin(adminActionLabel);
    }
    const current = this._cloneCurrent();
    const list = current[subCollection] || [];
    const target = list.find((item) => item.id === entityId);
    if (!target) return;

    const now = this.nowServer();
    const isAdminActor = Boolean(this.clientContext.adminUnlocked || this.authStatus.isSystemAdmin);
    const rtdbUpdates = { [`${subCollection}/${entityId}/updatedAt`]: now };
    if (isAdminActor) rtdbUpdates.updatedAt = now;

    if (Object.prototype.hasOwnProperty.call(lockPatch, "locked")) {
      const val = Boolean(lockPatch.locked);
      target.locked = val;
      rtdbUpdates[`${subCollection}/${entityId}/locked`] = val;
    }
    if (Object.prototype.hasOwnProperty.call(lockPatch, "adminUnlockedOverride")) {
      const val = Boolean(lockPatch.adminUnlockedOverride);
      target.adminUnlockedOverride = val;
      if (isAdminActor) {
        rtdbUpdates[`${subCollection}/${entityId}/adminUnlockedOverride`] = val;
      }
    }
    if (Object.prototype.hasOwnProperty.call(lockPatch, "finishedAt")) {
      const val = Number(lockPatch.finishedAt) > 0 ? Number(lockPatch.finishedAt) : null;
      target.finishedAt = val;
      rtdbUpdates[`${subCollection}/${entityId}/finishedAt`] = val;
    }

    const savedLocal = this.writeLocal(current);
    this._deliverData(savedLocal, true);

    if (this.mode === "firebase") {
      if (this.engine === "pocketbase") {
        const pbAdapter = await this._loadPocketBaseAdapter();
        const pbLockPayload = {
          slug: this.tournamentSlug,
          entityType: subCollection === "matches" ? "match" : "flight",
          entityId
        };
        if (Object.prototype.hasOwnProperty.call(lockPatch, "locked")) {
          pbLockPayload.locked = Boolean(lockPatch.locked);
        }
        if (Object.prototype.hasOwnProperty.call(lockPatch, "adminUnlockedOverride")) {
          pbLockPayload.adminUnlockedOverride = Boolean(lockPatch.adminUnlockedOverride);
        }
        if (Object.prototype.hasOwnProperty.call(lockPatch, "finishedAt")) {
          pbLockPayload.finishedAt = Number(lockPatch.finishedAt) > 0 ? Number(lockPatch.finishedAt) : null;
        }
        await pbAdapter.writeEntityLock(pbLockPayload);
        this.stats.pbWrites = (this.stats.pbWrites || 0) + 1;
        if (this.standbyState && this.standbyState.targetEngine === "rtdb") {
          this.standbyState.inSync = false;
          this.standbyState.scoreLag = (Number(this.standbyState.scoreLag) || 0) + 1;
        }
        this._bumpStats();
        return;
      }

      await this._writeEntityPatchRemote({
        rtdbUpdates,
        useOfflineGuard: false
      });

      if (isAdminActor && this.rtdbControlRef) {
        this.rtdbControlRef
          .update({
            [`${controlMapKey}/${entityId}`]: {
              locked: Boolean(target.locked),
              adminUnlockedOverride: Boolean(target.adminUnlockedOverride),
              finishedAt: target.finishedAt || null
            },
            lockUpdatedAt: now
          })
          .catch(() => {});
      }
    }
  },

  /**
   * Cập nhật từng trường của `settings` và tự động cất `adminPin` vào kho bí mật `private_pins`.
   */
  async updateSettings(newSettings) {
    this._requireAdmin("cập nhật cấu hình giải đấu");
    const current = this._cloneCurrent();
    const incomingPin = newSettings?.adminPin !== undefined ? String(newSettings.adminPin || "").trim() : undefined;
    current.settings = { ...current.settings, ...newSettings };
    if (incomingPin !== undefined && incomingPin) {
      current.settings.adminPin = incomingPin;
      current.settings.hasAdminPin = true;
    }

    const savedLocal = this.writeLocal(current);
    this._deliverData(savedLocal, true);

    if (this.mode === "firebase") {
      if (this.engine === "pocketbase") {
        await this._writeFullTournamentToPocketBase(this.tournamentSlug, current, {
          includeEntities: false,
          includePins: incomingPin !== undefined && Boolean(incomingPin)
        });
        return;
      }
      const now = this.nowServer();
      const publicPatch = this._sanitizeSettingsForPublic(newSettings);
      const rtdbUpdates = { updatedAt: now };

      Object.entries(publicPatch).forEach(([k, v]) => {
        if (v !== undefined) {
          rtdbUpdates[`settings/${k}`] = v;
        }
      });

      if (!this.rtdbRef && this.rtdb) this._ensureRtdbRefs?.();
      if (this.rtdbRef) {
        await this.rtdbRef.update(rtdbUpdates);
        this.stats.rtdbWrites++;
        this._bumpStats();
      }

      if (incomingPin && this.tournamentSlug) {
        await this._ensurePrivateVaultLoaded(this.tournamentSlug);
        const vault = this._extractVaultFromNormalized(current, this.tournamentSlug);
        vault.adminPin = incomingPin;
        await this._syncPinVaultAndClaims(this.tournamentSlug, vault, { requiredEngine: "rtdb" });
      }
    }
  },

  async setGlobalScoringLock(isLocked) {
    this._requireAdmin("khóa/mở khóa toàn giải");
    const lockedBool = Boolean(isLocked);
    const current = this._cloneCurrent();
    current.settings = { ...current.settings, scoringLocked: lockedBool };

    const now = this.nowServer();
    const rtdbUpdates = {
      "settings/scoringLocked": lockedBool,
      updatedAt: now
    };
    const controlUpdates = {
      scoringLocked: lockedBool,
      lockUpdatedAt: now
    };

    let clearedAnyOverride = false;
    if (lockedBool) {
      const clearOverrideForList = (list, subCol, lockMapKey) => {
        list.forEach((item) => {
          if (item.adminUnlockedOverride) {
            item.adminUnlockedOverride = false;
            clearedAnyOverride = true;
            rtdbUpdates[`${subCol}/${item.id}/adminUnlockedOverride`] = false;
            controlUpdates[`${lockMapKey}/${item.id}/adminUnlockedOverride`] = false;
          }
        });
      };
      clearOverrideForList(current.matches, "matches", "matchLocks");
      clearOverrideForList(current.flights, "flights", "flightLocks");
    }

    const savedLocal = this.writeLocal(current);
    this._deliverData(savedLocal, true);

    if (this.mode === "firebase") {
      if (this.engine === "pocketbase" && this.isPocketBaseConfigured()) {
        await this._writeFullTournamentToPocketBase(this.tournamentSlug, current, {
          includeEntities: clearedAnyOverride,
          includePins: false
        });
        return;
      }

      if (!this.rtdbRef && this.rtdb) {
        this._ensureRtdbRefs?.();
      }
      if (this.rtdbRef) {
        await this.rtdbRef.update(rtdbUpdates);
        this.stats.rtdbWrites++;
        this._bumpStats();
      }

      if (this.rtdbControlRef) {
        this.rtdbControlRef.update(controlUpdates).catch(() => {});
      }
    }
  },

  async resetAllScores() {
    this._requireAdmin("reset toàn bộ điểm về 0");
    const current = this._cloneCurrent();
    const matchIds = current.matches.map((m) => m.id);
    const flightIds = current.flights.map((f) => f.id);

    current.matches = current.matches.map((m) => ({
      ...m,
      holes: {},
      locked: false,
      adminUnlockedOverride: false,
      finishedAt: null
    }));
    current.flights = current.flights.map((f) => ({
      ...f,
      scores: {},
      locked: false,
      adminUnlockedOverride: false,
      finishedAt: null
    }));

    this._writeOfflineQueue([], this.tournamentSlug);
    this.clearRejectedOfflineMutations(this.tournamentSlug);
    this._resetSnapshotWatermarks?.();
    const savedLocal = this.writeLocal(current);
    this._deliverData(savedLocal, true);

    if (this.mode === "firebase") {
      if (this.engine === "pocketbase" && this.isPocketBaseConfigured()) {
        await this._writeFullTournamentToPocketBase(this.tournamentSlug, current, {
          includeEntities: true,
          includePins: false
        });
      } else {
        const now = this.nowServer();
        const rtdbUpdates = { updatedAt: now };

        matchIds.forEach((id) => {
          rtdbUpdates[`matches/${id}/holes`] = null;
          rtdbUpdates[`matches/${id}/locked`] = false;
          rtdbUpdates[`matches/${id}/adminUnlockedOverride`] = false;
          rtdbUpdates[`matches/${id}/finishedAt`] = null;
          rtdbUpdates[`matches/${id}/updatedAt`] = now;
        });
        flightIds.forEach((id) => {
          rtdbUpdates[`flights/${id}/scores`] = null;
          rtdbUpdates[`flights/${id}/locked`] = false;
          rtdbUpdates[`flights/${id}/adminUnlockedOverride`] = false;
          rtdbUpdates[`flights/${id}/finishedAt`] = null;
          rtdbUpdates[`flights/${id}/updatedAt`] = now;
        });

        if (!this.rtdbRef && this.rtdb) {
          this._ensureRtdbRefs?.();
        }
        if (this.rtdbRef) {
          await this.rtdbRef.update(rtdbUpdates);
          this.stats.rtdbWrites++;
          this._bumpStats();
        }

        // Xóa luôn cờ khóa cũ trên kênh RTDB Control để không tự khóa lại trên máy Caddie!
        if (this.rtdbControlRef) {
          this.rtdbControlRef
            .update({
              matchLocks: null,
              flightLocks: null,
              lockUpdatedAt: now
            })
            .catch(() => {});
        }
      }
    }

    // Ghi nhận thao tác reset điểm vào Audit Log (TUYỆT ĐỐI KHÔNG xóa lịch sử Audit Log cũ!)
    const actor = this._resolveAuditActor?.() || { actorUid: "admin", actorLabel: "", role: "admin" };
    await this.recordAuditEvent?.({
      entityType: "tournament",
      entityId: "_tournament",
      scope: "reset_scores",
      holeNumber: null,
      players: [],
      oldValue: { matchesCount: matchIds.length, flightsCount: flightIds.length },
      newValue: { resetToZero: true },
      actorUid: actor.actorUid,
      actorLabel: actor.actorLabel,
      role: "admin",
      source: "admin_correction",
      reason: "Admin reset toàn bộ điểm về 0"
    });
  }
};
