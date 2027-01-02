/**
 * Đóng gói payload công khai không chứa PIN & nâng cấp giải cũ (legacy_v1 -> sharded_v2).
 */

import { clampHoleForCombo, normalizeCourseComboId } from "../../config/courses.js";
import { MatchPlayEngine, normalizeMatchDay } from "../../engines/match-play-engine.js";
import { StrokePlayEngine, isStrokePlayFormat, isPeoriaFormat, normalizeTeamDivisionCode } from "../../engines/stroke-play-engine.js";
import { sanitizeClubName } from "./branding.js";
import { sanitizeTournamentSlug } from "./constants.js";
import { estimatePayloadBytes } from "../engine-telemetry.js";
import { createLogger } from "../../utils/logger.js";

const log = createLogger("migration");

export const migrationMixin = {
  _sanitizeSettingsForPublic(settings = {}) {
    const copy = { ...settings };
    const hasAdminPin = Boolean(copy.adminPin || copy.hasAdminPin);
    delete copy.adminPin;
    copy.hasAdminPin = hasAdminPin;
    return copy;
  },

  _serializeMatch(m, settings = {}, { includePin = false, updatedAt = null } = {}) {
    const day = normalizeMatchDay(m.day);
    const comboId = MatchPlayEngine.resolveCourseCombo(day, settings, m);
    const out = {
      id: m.id,
      order: day * 100 + m.matchNumber,
      day,
      matchNumber: m.matchNumber,
      format: m.format,
      teeTime: m.teeTime || "",
      courseCombo: comboId,
      startHole: clampHoleForCombo(m.startHole, comboId),
      startHoleExplicit: Boolean(m.startHoleExplicit),
      teamAPlayers: m.teamAPlayers,
      teamBPlayers: m.teamBPlayers,
      startingUp: MatchPlayEngine.roundHalf(m.startingUp),
      locked: Boolean(m.locked === true),
      adminUnlockedOverride: Boolean(m.adminUnlockedOverride === true),
      finishedAt: Number(m.finishedAt) > 0 ? Number(m.finishedAt) : null,
      holes: MatchPlayEngine.normalizeHoles(m.holes, day, settings, m),
      updatedAt: Number(updatedAt || m.updatedAt) || this.nowServer()
    };
    if (includePin && m.pin !== undefined && m.pin !== null && String(m.pin).trim()) {
      out.pin = this._normalizePinValue(m.pin, false);
    }
    return out;
  },

  _serializeFlight(fl, settings = {}, { includePin = false, updatedAt = null } = {}) {
    const comboId = normalizeCourseComboId(fl.courseCombo || settings.courseCombo || "AB");
    const flightNumber = Number(fl.flightNumber) || 1;
    const players = (Array.isArray(fl.players) ? fl.players : []).map((p, idx) => ({
      id: String(p.id || `p${idx + 1}`),
      name: String(p.name || `Golfer ${idx + 1}`).trim(),
      vga: String(p.vga || "").trim(),
      club: sanitizeClubName(p.club),
      hdc: Math.round(Number(p.hdc) || 0),
      divisionId: String(p.divisionId || "").trim(),
      teamDivision: normalizeTeamDivisionCode(p.teamDivision),
      excluded: Boolean(p.excluded === true),
      paperVerifiedAt: Number(p.paperVerifiedAt) > 0 ? Math.round(Number(p.paperVerifiedAt)) : 0
    }));

    const scoresObj = {};
    const rawScores = fl.scores && typeof fl.scores === "object" ? fl.scores : {};
    players.forEach((p) => {
      const cleaned = StrokePlayEngine.normalizePlayerScores(rawScores[p.id], comboId);
      if (Object.keys(cleaned).length > 0) {
        scoresObj[p.id] = cleaned;
      }
    });

    const out = {
      id: String(fl.id || `fl_${String(flightNumber).padStart(2, "0")}`),
      order: Number(fl.order) || flightNumber,
      day: Number(fl.day) || 1,
      flightNumber,
      flightName: String(fl.flightName || `Flight ${String(flightNumber).padStart(2, "0")}`).trim(),
      teeTime: String(fl.teeTime || "").trim(),
      courseCombo: comboId,
      startHole: clampHoleForCombo(fl.startHole, comboId),
      startHoleExplicit: Boolean(fl.startHoleExplicit),
      locked: Boolean(fl.locked === true),
      adminUnlockedOverride: Boolean(fl.adminUnlockedOverride === true),
      finishedAt: Number(fl.finishedAt) > 0 ? Number(fl.finishedAt) : null,
      players,
      scores: scoresObj,
      updatedAt: Number(updatedAt || fl.updatedAt) || this.nowServer()
    };
    if (includePin && fl.pin !== undefined && fl.pin !== null && String(fl.pin).trim()) {
      out.pin = this._normalizePinValue(fl.pin, false);
    }
    return out;
  },

  /**
   * Đóng gói đầy đủ (kèm PIN) dành riêng cho Backup Admin (`tournament_backups` & xuất JSON).
   */
  _buildTournamentBackupDocument(data, { includePins = true } = {}) {
    const normalized = this.normalizeTournament(data);
    const now = this.nowServer();
    const matchesObj = {};
    normalized.matches.forEach((m) => {
      matchesObj[m.id] = this._serializeMatch(m, normalized.settings, { includePin: includePins, updatedAt: now });
    });
    const flightsObj = {};
    normalized.flights.forEach((fl) => {
      flightsObj[fl.id] = this._serializeFlight(fl, normalized.settings, { includePin: includePins, updatedAt: now });
    });
    return {
      schemaVersion: 6,
      storageLayout: normalized.storageLayout || "sharded_v2",
      settings: includePins ? normalized.settings : this._sanitizeSettingsForPublic(normalized.settings),
      matches: matchesObj,
      flights: flightsObj,
      updatedAt: now
    };
  },

  async _writePocketBaseEntityMeta(slug, payload = {}) {
    const { executePbEntityMeta } = await import("../pocketbase-admin-sync.js");
    return executePbEntityMeta(this, slug, payload);
  },

  async _writeFullTournamentToPocketBase(slug, normalizedData, options = {}) {
    const cleanSlug = sanitizeTournamentSlug(slug);
    if (!cleanSlug || !this.isPocketBaseConfigured()) return null;
    const { executePbFullTournamentSync } = await import("../pocketbase-admin-sync.js");
    return executePbFullTournamentSync(this, cleanSlug, normalizedData, options);
  },

  /**
   * Ghi toàn bộ giải đấu theo chuẩn Sharded v2 lên PocketBase (CHÍNH) hoặc Firebase RTDB (DỰ PHÒNG).
   */
  async _writeFullShardedTournamentRemote(slug, normalizedData, options = {}) {
    const cleanSlug = sanitizeTournamentSlug(slug);
    if (!cleanSlug || this.mode !== "firebase") return;

    const requiredEngine =
      options.requiredEngine === "rtdb" || options.requiredEngine === "pocketbase"
        ? options.requiredEngine
        : this.engine === "pocketbase" || this.engine === "rtdb"
          ? this.engine
          : this.getEffectiveEngine();

    if (requiredEngine === "pocketbase") {
      await this._writeFullTournamentToPocketBase(cleanSlug, normalizedData, {
        ...options,
        overwriteScores: options.overwriteScores !== false
      });
      if (cleanSlug === this.tournamentSlug) {
        this.storageLayout = "sharded_v2";
      }
      return;
    }

    // requiredEngine === "rtdb"
    if (!this.rtdb && this.isRtdbConfigured()) {
      await this.ensureFirebaseRuntimeLoaded?.();
    }
    const includePins = options.includePins !== false;
    const hasInlineAdminPin = Boolean(this._normalizePinValue(normalizedData?.settings?.adminPin, true));
    await this._ensurePrivateVaultLoaded(cleanSlug, {
      strict: includePins && !hasInlineAdminPin
    });
    const normalized = this.normalizeTournament(normalizedData);
    const now = this.nowServer();
    const publicSettings = this._sanitizeSettingsForPublic(normalized.settings);
    const vault = includePins ? this._extractVaultFromNormalized(normalized, cleanSlug) : null;

    const shouldHidePeoria =
      isPeoriaFormat(normalized.settings?.formatType) &&
      !normalized.settings?.peoriaConfig?.revealPublic &&
      !["OFFICIAL", "ARCHIVED"].includes(
        String(normalized.settings?.resultStatus || "").trim().toUpperCase()
      );
    const rtdbPublicSettings = shouldHidePeoria
      ? {
          ...publicSettings,
          peoriaConfig: {
            ...(publicSettings.peoriaConfig && typeof publicSettings.peoriaConfig === "object"
              ? publicSettings.peoriaConfig
              : {}),
            hiddenHolesByCombo: {}
          },
          peoriaHiddenByPrivacy: true
        }
      : publicSettings;

    const publicFlightsMap = {};
    normalized.flights.forEach((fl) => {
      const serializedFl = this._serializeFlight(fl, normalized.settings, {
        includePin: false,
        updatedAt: now
      });
      publicFlightsMap[fl.id] = shouldHidePeoria
        ? { ...serializedFl, scores: {} }
        : serializedFl;
    });

    const hideLaterDays = this._shouldHideMatchPlayLaterDays?.(normalized.settings);
    const publicMatchesMap = {};
    const privateMatchesMap = {};
    normalized.matches.forEach((m) => {
      const serialized = this._serializeMatch(m, normalized.settings, { includePin: false, updatedAt: now });
      if (hideLaterDays && Number(m.day) >= 2) {
        publicMatchesMap[m.id] = this._redactMatchForPublicRtdb(serialized);
        privateMatchesMap[m.id] = serialized;
      } else {
        publicMatchesMap[m.id] = serialized;
      }
    });

    if (includePins && vault) {
      await this._syncPinVaultAndClaims(cleanSlug, vault, { requiredEngine: "rtdb" });
    }

    if (this.rtdb) {
      if (typeof this.rtdb.ref === "function") {
        const privRef = this.rtdb.ref(`${this.rtdbPath}/private_matches/${cleanSlug}`);
        if (hideLaterDays && Object.keys(privateMatchesMap).length > 0) {
          await privRef.set(privateMatchesMap);
        } else {
          await privRef.remove().catch(() => {});
        }
      }
      const rtdbPublicPayload = {
        schemaVersion: 6,
        storageLayout: "sharded_v2",
        settings: rtdbPublicSettings,
        flights: publicFlightsMap,
        matches: publicMatchesMap,
        updatedAt: now
      };
      await this.rtdb.ref(`${this.rtdbPath}/tournaments/${cleanSlug}`).set(rtdbPublicPayload);
      this.stats.rtdbWrites++;
      this.stats.rtdbBytesWritten =
        (this.stats.rtdbBytesWritten || 0) + estimatePayloadBytes(rtdbPublicPayload);
      if (this.standbyState && this.standbyState.targetEngine === "pocketbase") {
        this.standbyState.inSync = false;
        this.standbyState.scoreLag = (Number(this.standbyState.scoreLag) || 0) + 1;
      }
      this._bumpStats();
    }

    if (cleanSlug === this.tournamentSlug) {
      this.storageLayout = "sharded_v2";
      this._shardedEntitiesCache = {
        flights: { ...publicFlightsMap },
        matches: { ...publicMatchesMap }
      };
    }
  },

  /**
   * Công cụ nâng cấp 1-click giải đấu cũ (`legacy_v1`) đang chạy trực tiếp sang chuẩn `sharded_v2`
   * mà giữ nguyên 100% điểm các hố, cấu hình giải và mã PIN hiện có!
   */
  async upgradeCurrentTournamentToV2() {
    this._requireAdmin("nâng cấp cấu trúc dữ liệu giải đấu");
    if (!this.tournamentSlug || !this._currentData) {
      throw new Error("Không có dữ liệu giải đấu để nâng cấp.");
    }
    const latest = await this._readLatestFromEngine(this.engine);
    await this.saveServerBackup(latest, "Tự sao lưu trước khi nâng cấp Sharded v2", true).catch(() => {});
    latest.storageLayout = "sharded_v2";
    await this._writeFullShardedTournamentRemote(this.tournamentSlug, latest);
    const saved = this.writeLocal(latest);
    this._deliverData(saved, true);
    if (this.engine === "rtdb") {
      this._refreshRtdbTransport();
    } else {
      this._refreshPocketBaseTransport?.();
    }
    return { ok: true, slug: this.tournamentSlug };
  }
};
