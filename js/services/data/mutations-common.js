/**
 * Chuẩn hóa dữ liệu giải đấu, bộ đệm cục bộ, helper ghi 2-DB (PocketBase CHÍNH / RTDB DỰ PHÒNG)
 * và các thao tác cấp toàn giải (`updateSettings`, `setGlobalScoringLock`, `resetAllScores`).
 */

import { clampHoleForCombo, normalizeCourseComboId, normalizeActiveCourseCombos } from "../../config/courses.js";
import {
  MatchPlayEngine,
  normalizeMatchDay,
  normalizeMatchHandicapConfig
} from "../../engines/match-play-engine.js";
import {
  StrokePlayEngine,
  getDefaultPrizeConfig,
  normalizeGuestConfig,
  normalizeManualPrizes,
  normalizeNegCutLimitValue,
  normalizeTeamCompetitionConfig,
  normalizeTeamDivisionCode,
  resolvePreferLowerHdcOnTie,
  isPeoriaFormat,
  normalizePeoriaConfig,
  isPeoriaPublicRevealed
} from "../../engines/stroke-play-engine.js";
import {
  sanitizeClubName,
  applyLogoFieldsToSettings,
  enrichPlayersWithClub
} from "./branding.js";
import { DEFAULT_TOURNAMENT_SETTINGS, createBlankTournament } from "./constants.js";
import { canActorEditScores, normalizeResultStatus } from "../audit-service.js";
import { estimatePayloadBytes } from "../engine-telemetry.js";
import { appScheduler } from "../lifecycle-scheduler.js";
import { classifyErrorCode, createAppError } from "../../utils/errors.js";

export const mutationsCommonMixin = {
  _assertAdminStatusEditable(tournament) {
    const access = canActorEditScores(tournament?.settings?.resultStatus, "admin");
    if (!access.allowed) {
      throw createAppError(classifyErrorCode(access.code), {
        legacyCode: access.code,
        message: access.message,
        userMessage: access.message,
        affectsData: false
      });
    }
  },

  _captureSessionGuard() {
    const slug = this.tournamentSlug;
    const gen = this._connectionGen || 0;
    const engine = this.engine;
    return () =>
      this.tournamentSlug === slug &&
      (this._connectionGen || 0) === gen &&
      this.engine === engine;
  },

  _shouldHideMatchPlayLaterDays(settings) {
    if (!settings || typeof settings !== "object") return false;
    const fmt = String(settings.formatType || "").trim().toLowerCase();
    if (fmt.startsWith("stroke_")) return false;
    return Boolean(settings.multiDayMatchPlay && !settings.showDay2Public);
  },

  _redactMatchForPublicRtdb(serializedMatch) {
    if (!serializedMatch || typeof serializedMatch !== "object") return serializedMatch;
    const copy = { ...serializedMatch };
    delete copy.pin;
    delete copy.pinHash;
    copy.teamAPlayers = [];
    copy.teamBPlayers = [];
    copy.holes = {};
    copy.startingUp = 0;
    copy.hiddenByPrivacy = true;
    return copy;
  },

  _mergePrivateMatchesIntoRaw(raw, privateMatchesMap) {
    if (!raw || typeof raw !== "object" || !privateMatchesMap || typeof privateMatchesMap !== "object") {
      return raw;
    }
    const keys = Object.keys(privateMatchesMap);
    if (keys.length === 0) return raw;
    const next = { ...raw };
    if (Array.isArray(raw.matches)) {
      const seen = new Set();
      next.matches = raw.matches.map((m) => {
        const mid = m?.id;
        if (mid && privateMatchesMap[mid] && typeof privateMatchesMap[mid] === "object") {
          seen.add(mid);
          return { ...m, ...privateMatchesMap[mid], id: mid, hiddenByPrivacy: false };
        }
        return m;
      });
      keys.forEach((mid) => {
        if (!seen.has(mid) && privateMatchesMap[mid] && typeof privateMatchesMap[mid] === "object") {
          next.matches.push({ id: mid, ...privateMatchesMap[mid], hiddenByPrivacy: false });
        }
      });
    } else {
      const nextMatches = { ...(raw.matches && typeof raw.matches === "object" ? raw.matches : {}) };
      keys.forEach((mid) => {
        const pm = privateMatchesMap[mid];
        if (pm && typeof pm === "object") {
          nextMatches[mid] = { ...(nextMatches[mid] || {}), ...pm, id: mid, hiddenByPrivacy: false };
        }
      });
      next.matches = nextMatches;
    }
    return next;
  },

  _isHiddenDayMatchInCurrent(matchId) {
    const data = this._currentData;
    if (!data || !this._shouldHideMatchPlayLaterDays(data.settings)) return false;
    const target = Array.isArray(data.matches) ? data.matches.find((m) => m?.id === matchId) : null;
    return Boolean(target && Number(target.day) >= 2);
  },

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
      excluded: Boolean(p.excluded === true),
      paperVerifiedAt: Number(p.paperVerifiedAt) > 0 ? Math.round(Number(p.paperVerifiedAt)) : 0
    }));
  },

  normalizeTournament(raw) {
    const isPlainObj = (v) => Boolean(v && typeof v === "object" && !Array.isArray(v));
    const isForbiddenKey = (k) => k === "__proto__" || k === "constructor" || k === "prototype";
    const stripForbidden = (obj) => {
      if (!isPlainObj(obj)) return {};
      const out = {};
      Object.keys(obj).forEach((k) => {
        if (!isForbiddenKey(k)) out[k] = obj[k];
      });
      return out;
    };

    const safeRaw = isPlainObj(raw) ? raw : {};
    const rawSettings = stripForbidden(safeRaw.settings);
    const isVaultAuthorized = Boolean(
      this._isAdminVaultAuthorized
        ? this._isAdminVaultAuthorized()
        : this.clientContext.adminUnlocked || this.authStatus.isSystemAdmin
    );
    const activeVault =
      isVaultAuthorized &&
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
      matchHandicapConfig: normalizeMatchHandicapConfig(rawSettings.matchHandicapConfig),
      maxScoreCap: rawSettings.maxScoreCap || (isPeoriaFormat(formatType) ? "peoria_nsi" : "none"),
      preferLowerHdcOnTie: resolvePreferLowerHdcOnTie(rawSettings, "division"),
      preferLowerHdcOnTieDivision: resolvePreferLowerHdcOnTie(rawSettings, "division"),
      preferLowerHdcOnTieBestNet: resolvePreferLowerHdcOnTie(rawSettings, "best_net"),
      countbackRule: rawSettings.countbackRule || "9_6_3_1",
      countbackShotgunMode: rawSettings.countbackShotgunMode || "course_card",
      caddieScoringMode: rawSettings.caddieScoringMode === "single_player" ? "single_player" : "flight",
      sys36MaxHdc: Math.max(0, Number(rawSettings.sys36MaxHdc) || 36),
      peoriaConfig: normalizePeoriaConfig(rawSettings.peoriaConfig, formatType),
      peoriaHiddenByPrivacy: Boolean(rawSettings.peoriaHiddenByPrivacy === true),
      divisions: StrokePlayEngine.normalizeDivisions(rawSettings.divisions),
      noDivisions: Boolean(rawSettings.noDivisions === true),
      noDivisionNegCutLimit: normalizeNegCutLimitValue(rawSettings.noDivisionNegCutLimit),
      prizeConfig: {
        ...getDefaultPrizeConfig(),
        ...(rawSettings.prizeConfig || {}),
        preferLowerHdcOnTie: resolvePreferLowerHdcOnTie(rawSettings, "division"),
        preferLowerHdcOnTieDivision: resolvePreferLowerHdcOnTie(rawSettings, "division"),
        preferLowerHdcOnTieBestNet: resolvePreferLowerHdcOnTie(rawSettings, "best_net")
      },
      guestConfig: normalizeGuestConfig(rawSettings.guestConfig),
      manualPrizes: normalizeManualPrizes(rawSettings.manualPrizes),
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
      resultStatusReason: String(rawSettings.resultStatusReason || "").trim(),
      marqueeEnabled: Boolean(rawSettings.marqueeEnabled === true),
      marqueeText: String(rawSettings.marqueeText || "")
        .replace(/[\u0000-\u001f\u007f]+/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 300),
      marqueeHoleInOne: Boolean(rawSettings.marqueeHoleInOne === true)
    };

    let matchesArr = [];
    if (Array.isArray(safeRaw.matches)) {
      matchesArr = safeRaw.matches.filter(Boolean);
    } else if (isPlainObj(safeRaw.matches)) {
      matchesArr = Object.keys(safeRaw.matches)
        .filter((key) => !isForbiddenKey(key))
        .map((key) => (safeRaw.matches[key] && typeof safeRaw.matches[key] === "object" ? { id: key, ...safeRaw.matches[key] } : null))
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
      const calc = MatchPlayEngine.calculateStartingUp(
        format,
        teamAPlayers,
        teamBPlayers,
        strategyId,
        settings.matchHandicapConfig
      );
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
        ...(m.hiddenByPrivacy ? { hiddenByPrivacy: true } : {}),
        rev: Number(m.rev) || 0,
        updatedAt: Number(m.updatedAt) || 0
      };
    });

    let flightsArr = [];
    if (Array.isArray(safeRaw.flights)) {
      flightsArr = safeRaw.flights.filter(Boolean);
    } else if (isPlainObj(safeRaw.flights)) {
      flightsArr = Object.keys(safeRaw.flights)
        .filter((key) => !isForbiddenKey(key))
        .map((key) => (safeRaw.flights[key] && typeof safeRaw.flights[key] === "object" ? { id: key, ...safeRaw.flights[key] } : null))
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
        rev: Number(fl.rev) || 0,
        updatedAt: Number(fl.updatedAt) || 0
      };
    });

    const rootRev = Number(safeRaw.rev ?? safeRaw.revision) || 0;
    const rootRevision = Number(safeRaw.revision ?? safeRaw.rev) || 0;
    const resolvedSlug = String(safeRaw.slug || rawSettings.slug || "").trim();

    return {
      ...(resolvedSlug ? { slug: resolvedSlug } : {}),
      schemaVersion: Number(safeRaw.schemaVersion) || 6,
      storageLayout: safeRaw.storageLayout || this.storageLayout || "sharded_v2",
      rev: rootRev,
      revision: rootRevision,
      settings,
      matches: matchesArr,
      flights: flightsArr,
      updatedAt: safeRaw.updatedAt || Date.now()
    };
  },

  _normalizeSingleFlightEntity(fl, settings, fallbackIndex = 0, existingPin = "") {
    const isVaultAuthorized = Boolean(
      this._isAdminVaultAuthorized ? this._isAdminVaultAuthorized() : this.clientContext.adminUnlocked || this.authStatus.isSystemAdmin
    );
    const activeVault =
      isVaultAuthorized &&
      this._privateVaultCache &&
      this._privateVaultCache.slug === this.tournamentSlug
        ? this._privateVaultCache
        : null;
    const flightNumber = Number(fl.flightNumber) || fallbackIndex + 1;
    const id = String(fl.id || `fl_${String(flightNumber).padStart(2, "0")}_${fallbackIndex}`);
    const flCombo = normalizeCourseComboId(fl.courseCombo || settings?.courseCombo || "AB", settings?.courseCombo);
    const players = enrichPlayersWithClub(
      this.normalizeFlightPlayers(fl.players),
      fl.players,
      this._pendingFlightClubsMap,
      id
    );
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
    const pinVal = explicitPin || this._normalizePinValue(vaultPin, false) || existingPin || "";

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
      rev: Number(fl.rev) || 0,
      updatedAt: Number(fl.updatedAt) || 0
    };
  },

  _normalizeSingleMatchEntity(m, settings, fallbackIndex = 0, existingPin = "") {
    const isVaultAuthorized = Boolean(
      this._isAdminVaultAuthorized ? this._isAdminVaultAuthorized() : this.clientContext.adminUnlocked || this.authStatus.isSystemAdmin
    );
    const activeVault =
      isVaultAuthorized &&
      this._privateVaultCache &&
      this._privateVaultCache.slug === this.tournamentSlug
        ? this._privateVaultCache
        : null;
    const strategyId = MatchPlayEngine.resolveHandicapStrategyId(settings || {});
    const day = normalizeMatchDay(m.day);
    const format = m.format === "4B" ? "4B" : "SM";
    const matchNumber = Number(m.matchNumber) || fallbackIndex + 1;
    const id = m.id || `d${day}_m${matchNumber}_${fallbackIndex}`;
    const teamAPlayers = m.hiddenByPrivacy
      ? [{ name: "Đang ẩn danh sách", hdc: 0 }, ...(format === "4B" ? [{ name: "Đang ẩn danh sách", hdc: 0 }] : [])]
      : this.normalizeMatchPlayers(m.teamAPlayers, m.golferA, format);
    const teamBPlayers = m.hiddenByPrivacy
      ? [{ name: "Đang ẩn danh sách", hdc: 0 }, ...(format === "4B" ? [{ name: "Đang ẩn danh sách", hdc: 0 }] : [])]
      : this.normalizeMatchPlayers(m.teamBPlayers, m.golferB, format);
    const calc = MatchPlayEngine.calculateStartingUp(
      format,
      teamAPlayers,
      teamBPlayers,
      strategyId,
      settings?.matchHandicapConfig
    );
    const startingUp =
      typeof m.startingUp === "number" && Number.isFinite(m.startingUp)
        ? MatchPlayEngine.roundHalf(m.startingUp)
        : calc.startingUp;
    const mCombo = MatchPlayEngine.resolveCourseCombo(day, settings || {}, m);
    const explicitPin = this._normalizePinValue(m.pin, false);
    const vaultPin = activeVault?.matchPins?.[id] || "";
    const pinVal = explicitPin || this._normalizePinValue(vaultPin, false) || existingPin || "";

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
      holes: MatchPlayEngine.normalizeHoles(m.holes, day, settings || {}, { ...m, courseCombo: mCombo }),
      ...(m.hiddenByPrivacy ? { hiddenByPrivacy: true } : {}),
      rev: Number(m.rev) || 0,
      updatedAt: Number(m.updatedAt) || 0
    };
  },

  /**
   * P1.4 Structural sharing: chỉ shallow-copy object giải đấu ngoài cùng và đúng mảng `flights`/`matches`
   * chứa phần tử thay đổi (O(1) tra cứu qua `_entityMap`, KHÔNG `JSON.parse(JSON.stringify)` toàn giải!).
   */
  patchTournamentEntity(base, kind, entityId, nextEntity, { deleted = false, serverRev = 0 } = {}) {
    if (!base || typeof base !== "object" || !entityId) return base;
    const prop = kind === "match" || kind === "matches" ? "matches" : "flights";
    const prevList = Array.isArray(base[prop]) ? base[prop] : [];
    const nextList = prevList.slice();
    if (!this._entityMap || !(this._entityMap.flights instanceof Map) || !(this._entityMap.matches instanceof Map)) {
      this._rebuildEntityMaps?.(base);
    }
    const entityMap = this._entityMap?.[prop];
    let idx = -1;
    let existing = null;
    if (entityMap && entityMap.has(entityId)) {
      const cached = entityMap.get(entityId);
      const cachedIdx = nextList.indexOf(cached);
      if (cachedIdx >= 0) {
        idx = cachedIdx;
        existing = cached;
      }
    }
    if (idx < 0) {
      idx = nextList.findIndex((item) => item && item.id === entityId);
      if (idx >= 0) existing = nextList[idx];
    }

    let changed = false;
    if (deleted || !nextEntity || typeof nextEntity !== "object") {
      if (idx >= 0) {
        nextList.splice(idx, 1);
        entityMap?.delete(entityId);
        changed = true;
      }
    } else {
      const mergedRaw = existing ? { ...existing, ...nextEntity, id: entityId } : { ...nextEntity, id: entityId };
      const normalizedItem =
        prop === "matches"
          ? this._normalizeSingleMatchEntity(
              mergedRaw,
              base.settings,
              idx >= 0 ? idx : nextList.length,
              existing?.pin || ""
            )
          : this._normalizeSingleFlightEntity(
              mergedRaw,
              base.settings,
              idx >= 0 ? idx : nextList.length,
              existing?.pin || ""
            );

      if (idx >= 0) {
        nextList[idx] = normalizedItem;
      } else {
        nextList.push(normalizedItem);
        if (prop === "matches") {
          nextList.sort((a, b) => {
            const dayDiff = (Number(a.day) || 1) - (Number(b.day) || 1);
            if (dayDiff !== 0) return dayDiff;
            const numDiff = (Number(a.matchNumber) || a.order || 999) - (Number(b.matchNumber) || b.order || 999);
            if (numDiff !== 0) return numDiff;
            return (a.order || 999) - (b.order || 999);
          });
        } else {
          nextList.sort((a, b) => {
            const numDiff = (Number(a.flightNumber) || a.order || 999) - (Number(b.flightNumber) || b.order || 999);
            if (numDiff !== 0) return numDiff;
            return String(a.id || "").localeCompare(String(b.id || ""));
          });
        }
      }
      entityMap?.set(entityId, normalizedItem);
      changed = true;
    }

    if (!changed) return base;

    const next = {
      ...base,
      [prop]: nextList,
      updatedAt: Math.max(
        Number(base.updatedAt) || 0,
        Number(nextEntity?.updatedAt) || 0,
        typeof this.nowServer === "function" ? this.nowServer() : Date.now()
      )
    };
    const nextRev = this._bumpRevision?.(next, serverRev || nextEntity?.rev || 0);
    if (nextRev) {
      next._revisionToken = nextRev;
    }
    return next;
  },

  /**
   * P1.4 Structural sharing cho cập nhật `settings` (giữ nguyên tham chiếu mảng `flights`/`matches`).
   */
  patchTournamentSettings(base, rawSettingsPatch, { serverRev = 0 } = {}) {
    if (!base || typeof base !== "object" || !rawSettingsPatch || typeof rawSettingsPatch !== "object") {
      return base;
    }
    const mergedRawSettings = { ...(base.settings || {}), ...rawSettingsPatch };
    const normalizedShell = this.normalizeTournament({
      schemaVersion: base.schemaVersion,
      storageLayout: base.storageLayout,
      rev: serverRev || base.rev || 0,
      revision: base.revision || 0,
      settings: mergedRawSettings,
      flights: [],
      matches: [],
      updatedAt: base.updatedAt
    });
    if (normalizedShell?.settings) {
      if (
        !Object.prototype.hasOwnProperty.call(rawSettingsPatch || {}, "peoriaHiddenByPrivacy") &&
        isPeoriaPublicRevealed(normalizedShell.settings)
      ) {
        normalizedShell.settings.peoriaHiddenByPrivacy = false;
      }
      applyLogoFieldsToSettings(
        normalizedShell.settings,
        mergedRawSettings,
        this._pendingSettingsLogoPatch
      );
    }
    const next = {
      ...base,
      settings: normalizedShell.settings,
      updatedAt: Math.max(
        Number(base.updatedAt) || 0,
        Number(rawSettingsPatch.updatedAt) || 0,
        typeof this.nowServer === "function" ? this.nowServer() : Date.now()
      )
    };
    const nextRev = this._bumpRevision?.(next, serverRev);
    if (nextRev) {
      next._revisionToken = nextRev;
    }
    return next;
  },

  /**
   * Clone nông chỉ những flight/match đang có trong offline queue để `_applyOfflineQueueOverlay`
   * không đột biến `_serverConfirmedData` mà vẫn tránh deep-clone khi queue rỗng (0ms).
   */
  _cloneForOfflineOverlay(normalized) {
    if (!normalized || !this.tournamentSlug) return normalized;
    let queue = [];
    try {
      queue = this._readOfflineQueue?.(this.tournamentSlug) || [];
    } catch (_) {}
    if (!Array.isArray(queue) || queue.length === 0) return normalized;

    const dirtyFlights = new Set();
    const dirtyMatches = new Set();
    for (let i = 0; i < queue.length; i++) {
      const op = queue[i];
      if (op?.flightId) dirtyFlights.add(op.flightId);
      if (op?.matchId) dirtyMatches.add(op.matchId);
    }
    if (dirtyFlights.size === 0 && dirtyMatches.size === 0) return normalized;

    const copy = { ...normalized };
    if (dirtyFlights.size > 0 && Array.isArray(normalized.flights)) {
      copy.flights = normalized.flights.map((fl) => {
        if (!fl || !dirtyFlights.has(fl.id)) return fl;
        const nextScores = {};
        if (fl.scores && typeof fl.scores === "object") {
          for (const [pid, holes] of Object.entries(fl.scores)) {
            nextScores[pid] = holes && typeof holes === "object" ? { ...holes } : holes;
          }
        }
        return { ...fl, scores: nextScores };
      });
    }
    if (dirtyMatches.size > 0 && Array.isArray(normalized.matches)) {
      copy.matches = normalized.matches.map((m) =>
        m && dirtyMatches.has(m.id) ? { ...m, holes: { ...(m.holes || {}) } } : m
      );
    }
    return copy;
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

  writeLocal(data, optionsOrSlug = {}) {
    const options =
      optionsOrSlug && typeof optionsOrSlug === "object"
        ? optionsOrSlug
        : { slug: typeof optionsOrSlug === "string" ? optionsOrSlug : "" };

    const alreadyNormalized = options.alreadyNormalized === true;
    const immediate = options.immediate !== false;
    const skipIfUnchanged = options.skipIfUnchanged !== false;
    const targetSlug = String(options.slug || this.tournamentSlug || "");

    const normalized = alreadyNormalized ? data : this.normalizeTournament(data);
    if (!normalized || typeof normalized !== "object") return normalized;

    if (!alreadyNormalized) {
      normalized.updatedAt = this.nowServer();
      this._bumpRevision?.(normalized);
      normalized._revisionToken = normalized.revision;
    } else if (!normalized.updatedAt) {
      normalized.updatedAt = this.nowServer();
    }

    if (!this._persistenceStats || typeof this._persistenceStats !== "object") {
      this._persistenceStats = {
        stringifyMs: 0,
        setItemMs: 0,
        lastBytes: 0,
        writeTimestamps: [],
        skippedWrites: 0,
        debouncedWrites: 0,
        immediateWrites: 0
      };
    }

    if (targetSlug) {
      const rev = Number(normalized.revision ?? normalized.rev) || 0;
      if (
        skipIfUnchanged &&
        !immediate &&
        targetSlug === this._lastPersistedSlug &&
        rev > 0 &&
        rev === this._lastPersistedRevision
      ) {
        this._persistenceStats.skippedWrites = (Number(this._persistenceStats.skippedWrites) || 0) + 1;
        return normalized;
      }

      if (immediate) {
        (this._scheduler || appScheduler).cancel("persist:snapshot");
        this._persistTimer = null;
        this._pendingPersistPayload = null;
      }

      const perfNow = () =>
        typeof performance !== "undefined" && typeof performance.now === "function"
          ? performance.now()
          : Date.now();

      // Không bao giờ lưu mã PIN xuống localStorage khi đang chạy chế độ Firebase!
      const safeCache = this._stripPinsIfFirebase(normalized);
      const t0 = perfNow();
      const serialized = JSON.stringify(safeCache);
      const stringifyMs = Math.max(0, Math.round((perfNow() - t0) * 100) / 100);
      const t1 = perfNow();
      this._safeSetLocalStorage(this.getCacheStorageKey(targetSlug), serialized, { critical: false });
      const setItemMs = Math.max(0, Math.round((perfNow() - t1) * 100) / 100);

      const now = Date.now();
      const cutoff = now - 60000;
      const tsList = Array.isArray(this._persistenceStats.writeTimestamps)
        ? this._persistenceStats.writeTimestamps.filter((ts) => Number(ts) >= cutoff)
        : [];
      tsList.push(now);

      this._persistenceStats.stringifyMs = stringifyMs;
      this._persistenceStats.setItemMs = setItemMs;
      this._persistenceStats.lastBytes = estimatePayloadBytes(serialized);
      this._persistenceStats.writeTimestamps = tsList;
      if (options._fromDebounce) {
        this._persistenceStats.debouncedWrites = (Number(this._persistenceStats.debouncedWrites) || 0) + 1;
      } else {
        this._persistenceStats.immediateWrites = (Number(this._persistenceStats.immediateWrites) || 0) + 1;
      }

      this._lastPersistedRevision = rev;
      this._lastPersistedSlug = targetSlug;
    }
    return normalized;
  },

  writeLocalDebounced(data, { delayMs = 400, alreadyNormalized = true, reason = "snapshot" } = {}) {
    if (!data || typeof data !== "object") return data;
    const targetSlug = this.tournamentSlug;
    if (!targetSlug) return data;

    const rev = Number(data.revision ?? data.rev) || 0;
    if (
      targetSlug === this._lastPersistedSlug &&
      rev > 0 &&
      rev === this._lastPersistedRevision
    ) {
      if (this._persistenceStats) {
        this._persistenceStats.skippedWrites = (Number(this._persistenceStats.skippedWrites) || 0) + 1;
      }
      return data;
    }

    const scheduler = this._scheduler || appScheduler;
    const safeDelay = Math.max(0, Math.min(1000, Number(delayMs ?? 400) || 0));
    this._pendingPersistPayload = {
      data,
      alreadyNormalized: Boolean(alreadyNormalized),
      reason: String(reason || "snapshot"),
      slug: targetSlug
    };

    scheduler.scheduleTimeout(
      "persist:snapshot",
      () => {
        this._persistTimer = null;
        this.flushPendingPersistence();
      },
      safeDelay,
      { group: "persistence" }
    );
    this._persistTimer = scheduler.getHandle("persist:snapshot");

    return data;
  },

  flushPendingPersistence() {
    (this._scheduler || appScheduler).cancel("persist:snapshot");
    if (this._persistTimer) {
      this._persistTimer = null;
    }
    const pending = this._pendingPersistPayload;
    this._pendingPersistPayload = null;
    if (!pending || !pending.data) return false;
    this.writeLocal(pending.data, {
      alreadyNormalized: pending.alreadyNormalized,
      immediate: false,
      _fromDebounce: true,
      skipIfUnchanged: true,
      slug: pending.slug || this.tournamentSlug
    });
    return true;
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

      if (!this.rtdb && !this.rtdbRef && this.isRtdbConfigured?.()) {
        await this.ensureFirebaseRuntimeLoaded?.().catch(() => false);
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
    const slugAtCall = this.tournamentSlug;
    const genAtCall = this._connectionGen || 0;
    const engineAtCall = this.engine;
    const prevEntityFields = {
      locked: target.locked,
      adminUnlockedOverride: target.adminUnlockedOverride,
      finishedAt: target.finishedAt
    };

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
      try {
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

        if (subCollection === "matches" && this._isHiddenDayMatchInCurrent(entityId) && this.engine === "rtdb") {
          const privPatch = {};
          if (Object.prototype.hasOwnProperty.call(lockPatch, "locked")) {
            privPatch.locked = Boolean(lockPatch.locked);
          }
          if (Object.prototype.hasOwnProperty.call(lockPatch, "adminUnlockedOverride") && isAdminActor) {
            privPatch.adminUnlockedOverride = Boolean(lockPatch.adminUnlockedOverride);
          }
          if (Object.prototype.hasOwnProperty.call(lockPatch, "finishedAt")) {
            privPatch.finishedAt = target.finishedAt || null;
          }
          privPatch.updatedAt = now;
          if (this.rtdb && typeof this.rtdb.ref === "function" && this.tournamentSlug) {
            await this.rtdb
              .ref(`${this.rtdbPath}/private_matches/${this.tournamentSlug}/${entityId}`)
              .update(privPatch)
              .catch(() => {});
          }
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
      } catch (err) {
        if (
          this.tournamentSlug === slugAtCall &&
          (this._connectionGen || 0) === genAtCall &&
          this.engine === engineAtCall
        ) {
          const latest = this._cloneCurrent();
          const latestTarget = (latest[subCollection] || []).find((item) => item.id === entityId);
          if (latestTarget) {
            if (Object.prototype.hasOwnProperty.call(lockPatch, "locked")) {
              latestTarget.locked = prevEntityFields.locked;
            }
            if (Object.prototype.hasOwnProperty.call(lockPatch, "adminUnlockedOverride")) {
              latestTarget.adminUnlockedOverride = prevEntityFields.adminUnlockedOverride;
            }
            if (Object.prototype.hasOwnProperty.call(lockPatch, "finishedAt")) {
              latestTarget.finishedAt = prevEntityFields.finishedAt;
            }
            this.writeLocal(latest, { alreadyNormalized: true, immediate: true });
            this._deliverData(latest, true);
          }
        }
        throw err;
      }
    }
  },

  /**
   * Cập nhật từng trường của `settings` và tự động cất `adminPin` vào kho bí mật `private_pins`.
   */
  async updateSettings(newSettings) {
    this._requireAdmin("cập nhật cấu hình giải đấu");
    const slugAtCall = this.tournamentSlug;
    const genAtCall = this._connectionGen || 0;
    const engineAtCall = this.engine;
    const current = this._cloneCurrent();
    const incomingPin = newSettings?.adminPin !== undefined ? String(newSettings.adminPin || "").trim() : undefined;
    const prevSettings = current.settings && typeof current.settings === "object" ? current.settings : {};
    const keysToTrack = new Set(Object.keys(newSettings || {}));
    if (incomingPin !== undefined && incomingPin) {
      keysToTrack.add("adminPin");
      keysToTrack.add("hasAdminPin");
    }
    const prevSettingsEntries = {};
    keysToTrack.forEach((k) => {
      prevSettingsEntries[k] = {
        existed: Object.prototype.hasOwnProperty.call(prevSettings, k),
        value: prevSettings[k]
      };
    });
    current.settings = { ...current.settings, ...newSettings };
    const hasIncomingAdminPin = incomingPin !== undefined && Boolean(incomingPin);
    if (hasIncomingAdminPin) {
      current.settings.adminPin = incomingPin;
      current.settings.hasAdminPin = true;
    }

    const revertVault = hasIncomingAdminPin
      ? this._applyLocalPinVaultPatch?.(this.tournamentSlug, { adminPin: incomingPin })
      : null;

    const savedLocal = this.writeLocal(current);
    this._deliverData(savedLocal, true);

    if (this.mode === "firebase") {
      let pinCommittedRemote = false;
      try {
        if (this.engine === "pocketbase") {
          if (hasIncomingAdminPin) {
            // Đổi adminPin TRƯỚC để fail-fast nếu 409 PIN_CONFLICT, tránh ghi hasAdminPin=true mồ côi
            await this._patchPocketBaseEntityPins(this.tournamentSlug, {
              adminPin: incomingPin
            });
            pinCommittedRemote = true;
          }
          await this._writeFullTournamentToPocketBase(this.tournamentSlug, current, {
            includeEntities: false,
            includePins: false
          });
          return;
        }
        const now = this.nowServer();
        const publicPatch = this._sanitizeSettingsForPublic(newSettings);
        const shouldHidePeoria =
          isPeoriaFormat(current.settings?.formatType) &&
          !current.settings?.peoriaConfig?.revealPublic &&
          !["OFFICIAL", "ARCHIVED"].includes(String(current.settings?.resultStatus || "").trim().toUpperCase());
        const rtdbUpdates = { updatedAt: now };

        if (shouldHidePeoria) {
          if (publicPatch.peoriaConfig && typeof publicPatch.peoriaConfig === "object") {
            publicPatch.peoriaConfig = { ...publicPatch.peoriaConfig, hiddenHolesByCombo: {} };
          } else {
            rtdbUpdates["settings/peoriaConfig/hiddenHolesByCombo"] = {};
          }
          rtdbUpdates["settings/peoriaHiddenByPrivacy"] = true;
        } else if (isPeoriaFormat(current.settings?.formatType)) {
          rtdbUpdates["settings/peoriaHiddenByPrivacy"] = false;
        }

        Object.entries(publicPatch).forEach(([k, v]) => {
          if (v !== undefined) {
            if (k === "manualPrizes" && v && typeof v === "object" && Object.keys(v).length === 0) {
              rtdbUpdates[`settings/${k}`] = null;
            } else {
              rtdbUpdates[`settings/${k}`] = v;
            }
          }
        });

        if (!this.rtdb && !this.rtdbRef && this.isRtdbConfigured?.()) {
          await this.ensureFirebaseRuntimeLoaded?.().catch(() => false);
        }
        if (!this.rtdbRef && this.rtdb) this._ensureRtdbRefs?.();

        const affectsPrivacy =
          newSettings?.showDay2Public !== undefined ||
          newSettings?.multiDayMatchPlay !== undefined ||
          newSettings?.formatType !== undefined;
        let privateMatchesPayload = null;
        let clearPrivateMatches = false;
        if (affectsPrivacy && Array.isArray(current.matches)) {
          const hideLaterDays = this._shouldHideMatchPlayLaterDays(current.settings);
          if (hideLaterDays) {
            privateMatchesPayload = {};
            current.matches.forEach((m) => {
              if (Number(m.day) >= 2) {
                const fullMatch = this._serializeMatch(m, current.settings, { includePin: false, updatedAt: now });
                rtdbUpdates[`matches/${m.id}`] = this._redactMatchForPublicRtdb(fullMatch);
                privateMatchesPayload[m.id] = fullMatch;
              }
            });
          } else {
            clearPrivateMatches = true;
            current.matches.forEach((m) => {
              if (Number(m.day) >= 2) {
                rtdbUpdates[`matches/${m.id}`] = this._serializeMatch(m, current.settings, {
                  includePin: false,
                  updatedAt: now
                });
              }
            });
          }
        }

        if (incomingPin && this.tournamentSlug) {
          await this._ensurePrivateVaultLoaded(this.tournamentSlug, { strict: true });
          const vault = this._extractVaultFromNormalized(current, this.tournamentSlug);
          vault.adminPin = incomingPin;
          await this._syncPinVaultAndClaims(this.tournamentSlug, vault, { requiredEngine: "rtdb" });
        }

        const privRef =
          this.rtdb && typeof this.rtdb.ref === "function" && this.tournamentSlug
            ? this.rtdb.ref(`${this.rtdbPath}/private_matches/${this.tournamentSlug}`)
            : null;
        const hasPrivateBackupToWrite = Boolean(
          privRef && privateMatchesPayload && Object.keys(privateMatchesPayload).length > 0
        );

        // Ghi bản sao riêng tư trước khi ẩn cặp đấu Ngày 2/3 trên node công khai để tránh mất dữ liệu nếu bước ghi lỗi
        if (hasPrivateBackupToWrite) {
          await privRef.set(privateMatchesPayload);
        }

        if (this.rtdbRef) {
          await this.rtdbRef.update(rtdbUpdates);
          this.stats.rtdbWrites++;
          this._bumpStats();
        }

        if (
          privRef &&
          !hasPrivateBackupToWrite &&
          (clearPrivateMatches || (privateMatchesPayload && Object.keys(privateMatchesPayload).length === 0))
        ) {
          await privRef.remove();
        }
      } catch (err) {
        if (!pinCommittedRemote) {
          revertVault?.();
        }
        if (
          this.tournamentSlug === slugAtCall &&
          (this._connectionGen || 0) === genAtCall &&
          this.engine === engineAtCall
        ) {
          const latest = this._cloneCurrent();
          if (!latest.settings || typeof latest.settings !== "object") {
            latest.settings = {};
          }
          Object.entries(prevSettingsEntries).forEach(([k, entry]) => {
            if (pinCommittedRemote && (k === "adminPin" || k === "hasAdminPin")) {
              return;
            }
            if (entry.existed) {
              latest.settings[k] = entry.value;
            } else {
              delete latest.settings[k];
            }
          });
          const rolled = this.writeLocal(latest, { immediate: true });
          this._deliverData(rolled, true);
        }
        throw err;
      }
    }
  },

  async setGlobalScoringLock(isLocked) {
    this._requireAdmin("khóa/mở khóa toàn giải");
    const lockedBool = Boolean(isLocked);
    const slugAtCall = this.tournamentSlug;
    const genAtCall = this._connectionGen || 0;
    const engineAtCall = this.engine;
    const current = this._cloneCurrent();
    const prevScoringLocked = Boolean(current.settings?.scoringLocked);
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

    const clearedEntities = [];
    const clearedFlightIds = [];
    const clearedMatchIds = [];
    if (lockedBool) {
      const clearOverrideForList = (list, subCol, lockMapKey, idBucket) => {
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
      clearOverrideForList(current.matches, "matches", "matchLocks", clearedMatchIds);
      clearOverrideForList(current.flights, "flights", "flightLocks", clearedFlightIds);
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
              entities: clearedEntities
            });
          }
          return;
        }

        if (!this.rtdb && !this.rtdbRef && this.isRtdbConfigured?.()) {
          await this.ensureFirebaseRuntimeLoaded?.().catch(() => false);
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
            latest.settings.scoringLocked = prevScoringLocked;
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
        throw err;
      }
    }
  },

  async resetAllScores() {
    this._requireAdmin("reset toàn bộ điểm về 0");
    const current = this._cloneCurrent();
    this._assertAdminStatusEditable(current);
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
    current.settings = {
      ...current.settings,
      manualPrizes: {}
    };

    this._writeOfflineQueue([], this.tournamentSlug);
    this.clearRejectedOfflineMutations(this.tournamentSlug);
    this._resetSnapshotWatermarks?.();
    const savedLocal = this.writeLocal(current);
    this._deliverData(savedLocal, true);

    if (this.mode === "firebase") {
      if (this.engine === "pocketbase" && this.isPocketBaseConfigured()) {
        await this._writeFullTournamentToPocketBase(this.tournamentSlug, current, {
          includeEntities: true,
          includePins: false,
          overwriteScores: true
        });
      } else {
        const now = this.nowServer();
        const rtdbUpdates = {
          updatedAt: now,
          "settings/manualPrizes": null
        };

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

        if (!this.rtdb && this.isRtdbConfigured?.()) {
          await this.ensureFirebaseRuntimeLoaded?.().catch(() => false);
        }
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
