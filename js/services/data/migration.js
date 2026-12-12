/**
 * Đóng gói payload công khai không chứa PIN & nâng cấp giải cũ (legacy_v1 -> sharded_v2).
 */

import { clampHoleForCombo, normalizeCourseComboId } from "../../config/courses.js";
import { MatchPlayEngine, normalizeMatchDay } from "../../engines/match-play-engine.js";
import { StrokePlayEngine, isStrokePlayFormat, normalizeTeamDivisionCode } from "../../engines/stroke-play-engine.js";
import { sanitizeClubName } from "./branding.js";
import { FIRESTORE_COLLECTION, sanitizeTournamentSlug } from "./constants.js";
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
      excluded: Boolean(p.excluded === true)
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
  _buildFirestoreDocument(data, { includePins = true } = {}) {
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

  async _writeFullTournamentToPocketBase(slug, normalizedData, options = {}) {
    const cleanSlug = sanitizeTournamentSlug(slug);
    if (!cleanSlug || !this.isPocketBaseConfigured()) return null;

    await this._ensurePrivateVaultLoaded(cleanSlug);
    const normalized = this.normalizeTournament(normalizedData);
    const now = this.nowServer();
    const publicSettings = this._sanitizeSettingsForPublic(normalized.settings);
    const includeEntities = options.includeEntities !== false;
    const includePins = options.includePins !== false;

    const payload = {
      slug: cleanSlug,
      schemaVersion: 6,
      storageLayout: "sharded_v2",
      settings: publicSettings,
      meta: {
        name: String(publicSettings.name || publicSettings.tournamentName || cleanSlug),
        subtitle: String(publicSettings.subtitle || "Dragon Golf Links"),
        startDate: String(publicSettings.startDate || ""),
        endDate: String(publicSettings.endDate || ""),
        formatType: String(publicSettings.formatType || "stroke_net"),
        courseCombo: String(publicSettings.courseCombo || "AB"),
        activeCourseCombos: Array.isArray(publicSettings.activeCourseCombos)
          ? publicSettings.activeCourseCombos
          : [String(publicSettings.courseCombo || "AB")],
        bannerThumbUrl: String(publicSettings.bannerThumbUrl || "")
      }
    };

    if (includeEntities) {
      payload.flights = normalized.flights.map((fl) =>
        this._serializeFlight(fl, normalized.settings, { includePin: false, updatedAt: now })
      );
      payload.matches = normalized.matches.map((m) =>
        this._serializeMatch(m, normalized.settings, { includePin: false, updatedAt: now })
      );
    }

    if (includePins) {
      const vault = this._extractVaultFromNormalized(normalized, cleanSlug);
      payload.privatePins = {
        adminPin: vault.adminPin || "",
        flightPins: vault.flightPins || {},
        matchPins: vault.matchPins || {},
        updatedAt: now
      };
      const pinClaims = {};
      if (vault.adminPin) {
        const h = await this.computePinHash(cleanSlug, vault.adminPin);
        if (h) pinClaims[h] = { role: "admin", entityType: "tournament", entityId: "admin" };
      }
      for (const [fid, rawP] of Object.entries(vault.flightPins || {})) {
        const h = await this.computePinHash(cleanSlug, rawP);
        if (h) pinClaims[h] = { role: "caddie", entityType: "flight", entityId: fid };
      }
      for (const [mid, rawP] of Object.entries(vault.matchPins || {})) {
        const h = await this.computePinHash(cleanSlug, rawP);
        if (h) pinClaims[h] = { role: "caddie", entityType: "match", entityId: mid };
      }
      payload.pinClaims = pinClaims;
    }

    const pbAdapter = await this._loadPocketBaseAdapter();
    const res = await pbAdapter.syncTournamentAdmin(payload);
    this.stats.pbWrites = (this.stats.pbWrites || 0) + 1;
    this._bumpStats();
    return res;
  },

  /**
   * Ghi toàn bộ giải đấu theo chuẩn Sharded v2 lên RTDB (chính), Firestore (dự phòng) hoặc PocketBase.
   * - Ưu tiên ghi engine yêu cầu (`requiredEngine` hoặc engine đang hoạt động) trước.
   * - Engine dự phòng được đồng bộ kèm (không chặn luồng nếu engine dự phòng lỗi/hết quota,
   *   trừ khi caller yêu cầu đích danh engine đó qua `requiredEngine`).
   */
  async _writeFullShardedTournamentRemote(slug, normalizedData, options = {}) {
    const cleanSlug = sanitizeTournamentSlug(slug);
    if (!cleanSlug || this.mode !== "firebase") return;

    const requiredEngine =
      options.requiredEngine === "rtdb" ||
      options.requiredEngine === "firestore" ||
      options.requiredEngine === "pocketbase"
        ? options.requiredEngine
        : this.engine === "firestore" || this.engine === "rtdb" || this.engine === "pocketbase"
          ? this.engine
          : this.getEffectiveEngine();

    if (requiredEngine === "pocketbase") {
      await this._writeFullTournamentToPocketBase(cleanSlug, normalizedData, options);
      if (cleanSlug === this.tournamentSlug) {
        this.storageLayout = "sharded_v2";
        this._deltaCursorAt = this.nowServer();
      }
      return;
    }

    await this._ensurePrivateVaultLoaded(cleanSlug);
    const normalized = this.normalizeTournament(normalizedData);
    const now = this.nowServer();
    const publicSettings = this._sanitizeSettingsForPublic(normalized.settings);
    const vault = this._extractVaultFromNormalized(normalized, cleanSlug);

    const publicFlightsMap = {};
    normalized.flights.forEach((fl) => {
      publicFlightsMap[fl.id] = this._serializeFlight(fl, normalized.settings, { includePin: false, updatedAt: now });
    });

    const publicMatchesMap = {};
    normalized.matches.forEach((m) => {
      publicMatchesMap[m.id] = this._serializeMatch(m, normalized.settings, { includePin: false, updatedAt: now });
    });

    const writeRtdb = async () => {
      if (!this.rtdb) return false;
      const rtdbPublicPayload = {
        schemaVersion: 6,
        storageLayout: "sharded_v2",
        settings: publicSettings,
        flights: publicFlightsMap,
        matches: publicMatchesMap,
        updatedAt: now
      };
      await this.rtdb.ref(`${this.rtdbPath}/tournaments/${cleanSlug}`).set(rtdbPublicPayload);
      this.stats.rtdbWrites++;
      this.stats.rtdbBytesWritten =
        (this.stats.rtdbBytesWritten || 0) + estimatePayloadBytes(rtdbPublicPayload);
      this._bumpStats();
      return true;
    };

    const writeFirestore = async () => {
      if (!this.db) return false;
      const tRef = this.db.collection(FIRESTORE_COLLECTION).doc(cleanSlug);
      const ops = [
        {
          type: "set",
          ref: tRef,
          data: {
            schemaVersion: 6,
            storageLayout: "sharded_v2",
            settings: publicSettings,
            updatedAt: now
          }
        }
      ];

      // Xóa các document flight/match cũ không còn trong danh sách mới
      try {
        const [oldFlSnap, oldMchSnap] = await Promise.all([
          tRef.collection("flights").get(),
          tRef.collection("matches").get()
        ]);
        oldFlSnap.forEach((doc) => {
          if (!publicFlightsMap[doc.id]) ops.push({ type: "delete", ref: doc.ref });
        });
        oldMchSnap.forEach((doc) => {
          if (!publicMatchesMap[doc.id]) ops.push({ type: "delete", ref: doc.ref });
        });
      } catch (e) {}

      Object.entries(publicFlightsMap).forEach(([id, flDoc]) => {
        ops.push({ type: "set", ref: tRef.collection("flights").doc(id), data: flDoc });
      });
      Object.entries(publicMatchesMap).forEach(([id, mDoc]) => {
        ops.push({ type: "set", ref: tRef.collection("matches").doc(id), data: mDoc });
      });

      await this._commitFirestoreOpsInChunks(ops);
      this.stats.firestoreBytesWritten =
        (this.stats.firestoreBytesWritten || 0) +
        estimatePayloadBytes({ settings: publicSettings, flights: publicFlightsMap, matches: publicMatchesMap });
      this._bumpStats();
      return true;
    };

    await this._syncPinVaultAndClaims(cleanSlug, vault, { requiredEngine });

    if (requiredEngine === "rtdb") {
      let rtdbOk = false;
      if (this.rtdb) {
        await writeRtdb();
        rtdbOk = true;
      }
      if (this.db) {
        try {
          await writeFirestore();
        } catch (fsErr) {
          log.warn("Standby Firestore full-sync warning", { details: { code: fsErr?.code || "", message: fsErr?.message || "" } });
          if (!rtdbOk) throw fsErr;
        }
      }
    } else {
      let fsOk = false;
      if (this.db) {
        await writeFirestore();
        fsOk = true;
      }
      if (this.rtdb) {
        try {
          await writeRtdb();
        } catch (rtdbErr) {
          log.warn("Standby RTDB full-sync warning", { details: { code: rtdbErr?.code || "", message: rtdbErr?.message || "" } });
          if (!fsOk) throw rtdbErr;
        }
      }
    }

    if (cleanSlug === this.tournamentSlug) {
      this.storageLayout = "sharded_v2";
      this._shardedEntitiesCache = {
        flights: { ...publicFlightsMap },
        matches: { ...publicMatchesMap }
      };
      this._deltaCursorAt = now;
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
      this._refreshFirestoreTransport();
    }
    return { ok: true, slug: this.tournamentSlug };
  }
};
