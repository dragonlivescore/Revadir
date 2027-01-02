/**
 * Sao lưu & khôi phục dữ liệu giải đấu trên PocketBase (CHÍNH) / Firebase RTDB (DỰ PHÒNG).
 */

import { normalizeCourseComboId } from "../../config/courses.js";
import { MatchPlayEngine } from "../../engines/match-play-engine.js";
import { StrokePlayEngine, isStrokePlayFormat } from "../../engines/stroke-play-engine.js";

function isInlineDataImageUrl(val) {
  return typeof val === "string" && /^data:image\//i.test(val.trim());
}

export const backupMixin = {
  /**
   * Lược bỏ chuỗi ảnh base64 (`data:image/...`) khỏi bản sao lưu/snapshot để tránh
   * phình dung lượng gói tin trên máy chủ và vượt trần 5 MiB `localStorage` trên điện thoại.
   * Các đường dẫn URL ảnh tĩnh (`/logo-...`, `https://...`) vẫn được giữ nguyên.
   */
  stripInlineBase64Logos(tournamentData) {
    if (!tournamentData || typeof tournamentData !== "object") return tournamentData;
    const clone = JSON.parse(JSON.stringify(tournamentData));
    const s = clone.settings;
    if (!s || typeof s !== "object") return clone;

    let stripped = false;
    if (isInlineDataImageUrl(s.tournamentLogoUrl)) {
      s.tournamentLogoUrl = "";
      stripped = true;
    }
    if (Array.isArray(s.tournamentLogoUrls)) {
      const nextUrls = s.tournamentLogoUrls.filter((u) => {
        if (isInlineDataImageUrl(u)) {
          stripped = true;
          return false;
        }
        return Boolean(u);
      });
      s.tournamentLogoUrls = nextUrls;
      if (!s.tournamentLogoUrl && nextUrls.length > 0) {
        s.tournamentLogoUrl = nextUrls[0];
      }
    }
    if (isInlineDataImageUrl(s.teamALogoUrl)) {
      s.teamALogoUrl = "";
      stripped = true;
    }
    if (isInlineDataImageUrl(s.teamBLogoUrl)) {
      s.teamBLogoUrl = "";
      stripped = true;
    }
    if (isInlineDataImageUrl(s.bannerUrl)) {
      s.bannerUrl = "";
      stripped = true;
    }
    if (isInlineDataImageUrl(s.bannerThumbUrl)) {
      s.bannerThumbUrl = "";
      stripped = true;
    }
    if (Array.isArray(s.clubs)) {
      s.clubs = s.clubs.map((c) => {
        if (c && typeof c === "object" && isInlineDataImageUrl(c.logoUrl)) {
          stripped = true;
          return { ...c, logoUrl: "" };
        }
        return c;
      });
    }
    if (stripped) {
      s._inlineLogosStrippedForBackup = true;
    }
    return clone;
  },

  /**
   * Khôi phục lại logo base64 từ giải hiện tại khi nạp bản backup/snapshot đã rút gọn ảnh,
   * đảm bảo khôi phục điểm/cấu hình không bao giờ làm mất logo giải & logo CLB đã tải lên.
   */
  mergePreservedLogos(targetTournament, fallbackSourceTournament) {
    if (!targetTournament || typeof targetTournament !== "object") return targetTournament;
    const out = JSON.parse(JSON.stringify(targetTournament));
    const ts = out.settings;
    const fs = fallbackSourceTournament?.settings;
    if (!ts || typeof ts !== "object") return out;

    const wasStripped = Boolean(ts._inlineLogosStrippedForBackup);
    delete ts._inlineLogosStrippedForBackup;
    if (!fs || typeof fs !== "object") return out;

    const targetUrls = Array.isArray(ts.tournamentLogoUrls) ? ts.tournamentLogoUrls.filter(Boolean) : [];
    const fallbackUrls = Array.isArray(fs.tournamentLogoUrls) ? fs.tournamentLogoUrls.filter(Boolean) : [];
    if ((wasStripped || (targetUrls.length === 0 && !ts.tournamentLogoUrl)) && (fallbackUrls.length > 0 || fs.tournamentLogoUrl)) {
      const merged = [...targetUrls];
      const srcList = fallbackUrls.length > 0 ? fallbackUrls : [fs.tournamentLogoUrl];
      srcList.forEach((u) => {
        if (u && !merged.includes(u)) merged.push(u);
      });
      ts.tournamentLogoUrls = merged;
      if (!ts.tournamentLogoUrl && merged.length > 0) {
        ts.tournamentLogoUrl = merged[0];
      }
    }
    if (!ts.teamALogoUrl && fs.teamALogoUrl) {
      ts.teamALogoUrl = fs.teamALogoUrl;
    }
    if (!ts.teamBLogoUrl && fs.teamBLogoUrl) {
      ts.teamBLogoUrl = fs.teamBLogoUrl;
    }
    if (!ts.bannerUrl && fs.bannerUrl) {
      ts.bannerUrl = fs.bannerUrl;
      if (!ts.bannerThumbUrl && fs.bannerThumbUrl) {
        ts.bannerThumbUrl = fs.bannerThumbUrl;
      }
      if (!ts.bannerAspectRatio && fs.bannerAspectRatio) {
        ts.bannerAspectRatio = fs.bannerAspectRatio;
      }
    } else if (!ts.bannerThumbUrl && fs.bannerThumbUrl && ts.bannerUrl) {
      ts.bannerThumbUrl = fs.bannerThumbUrl;
    }
    if (Array.isArray(ts.clubs) && Array.isArray(fs.clubs) && fs.clubs.length > 0) {
      const byId = new Map();
      const byName = new Map();
      fs.clubs.forEach((c) => {
        if (!c || !c.logoUrl) return;
        if (c.id) byId.set(String(c.id), c.logoUrl);
        const normName = String(c.name || "").trim().toLowerCase();
        if (normName) byName.set(normName, c.logoUrl);
      });
      ts.clubs = ts.clubs.map((c) => {
        if (!c || typeof c !== "object" || c.logoUrl) return c;
        const normName = String(c.name || "").trim().toLowerCase();
        const restoredLogo = (c.id && byId.get(String(c.id))) || (normName && byName.get(normName)) || "";
        return restoredLogo ? { ...c, logoUrl: restoredLogo } : c;
      });
    }
    return out;
  },

  async setFullTournament(data, options = {}) {
    this._requireAdmin("ghi đè toàn bộ giải đấu");
    const overwriteScores = options.overwriteScores !== false;
    const normalized = this.normalizeTournament(data);
    normalized.storageLayout = "sharded_v2";
    if (overwriteScores) {
      this._resetSnapshotWatermarks?.();
    }
    const savedLocal = this.writeLocal(normalized);
    this._deliverData(savedLocal, true);

    if (this.mode === "firebase" && this.tournamentSlug) {
      await this._writeFullShardedTournamentRemote(this.tournamentSlug, normalized, {
        ...options,
        overwriteScores
      });
      let postData = normalized;
      if (!overwriteScores && this._currentData) {
        const liveFlights = new Map((this._currentData.flights || []).map((f) => [f.id, f]));
        const liveMatches = new Map((this._currentData.matches || []).map((m) => [m.id, m]));
        postData = {
          ...normalized,
          flights: (normalized.flights || []).map((f) => {
            const live = liveFlights.get(f.id);
            return live?.scores ? { ...f, scores: live.scores } : f;
          }),
          matches: (normalized.matches || []).map((m) => {
            const live = liveMatches.get(m.id);
            return live?.holes ? { ...m, holes: live.holes } : m;
          })
        };
      }
      const finalNormalized = this.normalizeTournament(postData);
      this._serverConfirmedData = finalNormalized;
      this._deliverData(finalNormalized, true);
    }
  },

  buildSummaryForBackup(normalized) {
    const isStroke = isStrokePlayFormat(normalized.settings?.formatType);
    const totalHolesScored = this.countScoredEntries(normalized);
    if (isStroke) {
      const ev = StrokePlayEngine.evaluateTournament(normalized);
      return {
        mode: "stroke",
        formatType: normalized.settings.formatType,
        totalFlights: ev.totalFlights,
        totalGolfers: ev.totalGolfers,
        golfersFinished: ev.golfersFinished,
        totalHolesScored
      };
    }
    const ev = MatchPlayEngine.evaluateTournament(normalized);
    return {
      mode: "matchplay",
      formatType: normalized.settings.formatType,
      day1Matches: ev.day1.totalMatches,
      day2Matches: ev.day2.totalMatches,
      day3Matches: ev.day3.totalMatches,
      totalMatches: ev.totalMatches,
      totalHolesScored,
      confirmedA: ev.overall.confirmedA,
      confirmedB: ev.overall.confirmedB,
      projectedA: ev.overall.projectedA,
      projectedB: ev.overall.projectedB
    };
  },

  async saveServerBackup(tournamentData, label = "Tự động lưu server", isAuto = true) {
    if (this.mode !== "firebase") return null;
    this._requireAdmin("sao lưu lên Server");
    const normalized = this.normalizeTournament(tournamentData);
    const now = this.nowServer();
    const docPayload = {
      tournamentSlug: this.tournamentSlug || "default",
      createdAt: now,
      label: String(label || "Sao lưu server").trim(),
      isAuto: Boolean(isAuto),
      summary: this.buildSummaryForBackup(normalized),
      tournament: this.stripInlineBase64Logos(this._buildTournamentBackupDocument(normalized, { includePins: true }))
    };

    if (this.engine === "pocketbase" && this.isPocketBaseConfigured()) {
      const pbAdapter = await this._loadPocketBaseAdapter();
      if (!this._pbTournamentId && this.tournamentSlug) {
        const pub = await pbAdapter.fetchPublicTournament(this.tournamentSlug).catch(() => null);
        if (pub?.data?.pbId) this._pbTournamentId = String(pub.data.pbId);
      }
      if (this._pbTournamentId) {
        const backupId = `bkp_${now.toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
        const created = await pbAdapter.createBackup({
          tournament: this._pbTournamentId,
          slug: this.tournamentSlug,
          backupId,
          label: docPayload.label,
          createdAt: now,
          createdBy: this.authStatus?.email || "admin",
          snapshot: docPayload
        });
        this.stats.pbWrites = (this.stats.pbWrites || 0) + 1;
        this._bumpStats();
        return { id: created?.id || backupId, ...docPayload };
      }
    }

    if (this.isRtdbConfigured() || this.rtdbBackupRef) {
      // Nếu tab Admin đang ẩn (WebSocket tạm ngắt qua goOffline) -> vẫn lưu thành công qua RTDB REST!
      if (this._rtdbSocketOfflineByIdle && this._canUseAuthenticatedRtdbRest?.() && this.tournamentSlug) {
        const backupId = `bkp_${now.toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
        await this._rtdbRestPut(
          `${this.rtdbPath}/tournament_backups/${this.tournamentSlug}/${backupId}`,
          docPayload,
          { requireAuth: true, silent: true, timeoutMs: 12000 }
        );
        this.stats.rtdbWrites++;
        this._bumpStats();
        return { id: backupId, ...docPayload };
      }
      if (!this.rtdb && !this.rtdbBackupRef && this.isRtdbConfigured?.()) {
        await this.ensureFirebaseRuntimeLoaded?.().catch(() => false);
      }
      if (!this.rtdbBackupRef && this.rtdb) {
        this._ensureRtdbRefs?.();
      }
      if (this.rtdbBackupRef) {
        const pushed = this.rtdbBackupRef.push();
        await pushed.set(docPayload);
        this.stats.rtdbWrites++;
        this._bumpStats();
        return { id: pushed.key, ...docPayload };
      }
    }
    return null;
  },

  async listServerBackups(limitCount = 10) {
    if (this.mode !== "firebase") return [];
    this._requireAdmin("đọc danh sách sao lưu Server");
    const currentSlug = this.tournamentSlug || "default";

    const readFromPocketBase = async () => {
      if (!this.isPocketBaseConfigured()) return [];
      const pbAdapter = await this._loadPocketBaseAdapter();
      const res = await pbAdapter.listBackups(currentSlug, { limit: limitCount });
      const items = Array.isArray(res?.items) ? res.items : [];
      return items.map((row) => ({
        id: row.id,
        ...(row.snapshot && typeof row.snapshot === "object" ? row.snapshot : {}),
        label: row.label || row.snapshot?.label || "Sao lưu PocketBase",
        createdAt: Number(row.createdAt) || Number(row.snapshot?.createdAt) || 0
      }));
    };

    const readFromRtdb = async () => {
      if (!this.rtdb && !this.rtdbBackupRef && this.isRtdbConfigured?.()) {
        await this.ensureFirebaseRuntimeLoaded?.().catch(() => false);
      }
      const bkpRef =
        this.rtdbBackupRef ||
        (this.rtdb && currentSlug ? this.rtdb.ref(`${this.rtdbPath}/tournament_backups/${currentSlug}`) : null);
      if (!bkpRef) return [];
      const snap = await bkpRef.orderByChild("createdAt").limitToLast(limitCount).get();
      this.stats.rtdbEvents++;
      this._bumpStats();
      const raw = snap.val() || {};
      return Object.keys(raw)
        .map((id) => ({ id, ...raw[id] }))
        .sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
    };

    if (this.engine === "rtdb") {
      try {
        const rtdbList = await readFromRtdb();
        if (rtdbList.length > 0) return rtdbList;
      } catch (e) {}
      try {
        return await readFromPocketBase();
      } catch (e) {}
      return [];
    }

    try {
      const pbList = await readFromPocketBase();
      if (pbList.length > 0) return pbList;
    } catch (e) {}
    try {
      return await readFromRtdb();
    } catch (e) {}
    return [];
  },

  async restoreScoresOnlyFromBackup(backupTournament) {
    this._requireAdmin("khôi phục điểm từ bản sao lưu");
    const current = this._cloneCurrent();
    const isStroke = isStrokePlayFormat(current.settings.formatType);
    const now = this.nowServer();
    const rtdbUpdates = { updatedAt: now };
    let restoredCount = 0;

    if (isStroke) {
      const backupFlightById = new Map((backupTournament.flights || []).map((f) => [f.id, f]));
      current.flights = current.flights.map((fl) => {
        const bFl = backupFlightById.get(fl.id);
        if (!bFl) return fl;
        restoredCount++;
        const cleanedScores = {};
        const combo = normalizeCourseComboId(fl.courseCombo || current.settings.courseCombo);
        fl.players.forEach((p) => {
          const ps = StrokePlayEngine.normalizePlayerScores(bFl.scores?.[p.id], combo);
          if (Object.keys(ps).length > 0) cleanedScores[p.id] = ps;
        });
        rtdbUpdates[`flights/${fl.id}/scores`] = Object.keys(cleanedScores).length > 0 ? cleanedScores : null;
        rtdbUpdates[`flights/${fl.id}/locked`] = false;
        rtdbUpdates[`flights/${fl.id}/finishedAt`] = null;
        rtdbUpdates[`flights/${fl.id}/updatedAt`] = now;
        return { ...fl, scores: cleanedScores, locked: false, finishedAt: null };
      });
    } else {
      const backupMatchById = new Map((backupTournament.matches || []).map((m) => [m.id, m]));
      current.matches = current.matches.map((m) => {
        const bM = backupMatchById.get(m.id);
        if (!bM) return m;
        restoredCount++;
        const normHoles = MatchPlayEngine.normalizeHoles(bM.holes, m.day, current.settings, m);
        rtdbUpdates[`matches/${m.id}/holes`] = Object.keys(normHoles).length > 0 ? normHoles : null;
        rtdbUpdates[`matches/${m.id}/locked`] = false;
        rtdbUpdates[`matches/${m.id}/finishedAt`] = null;
        rtdbUpdates[`matches/${m.id}/updatedAt`] = now;
        return { ...m, holes: normHoles, locked: false, finishedAt: null };
      });
    }

    if (restoredCount === 0) return 0;
    this._writeOfflineQueue([], this.tournamentSlug);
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
        if (!this.rtdb && !this.rtdbRef && this.isRtdbConfigured?.()) {
          await this.ensureFirebaseRuntimeLoaded?.().catch(() => false);
        }
        if (!this.rtdbRef && this.rtdb) this._ensureRtdbRefs?.();
        if (this.rtdbRef) {
          await this.rtdbRef.update(rtdbUpdates);
          this.stats.rtdbWrites++;
          this._bumpStats();
        }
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
    return restoredCount;
  }
};
