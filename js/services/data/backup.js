/**
 * Sao lưu & khôi phục dữ liệu giải đấu trên Firestore / RTDB.
 */

import { normalizeCourseComboId } from "../../config/courses.js";
import { MatchPlayEngine } from "../../engines/match-play-engine.js";
import { StrokePlayEngine, isStrokePlayFormat } from "../../engines/stroke-play-engine.js";
import { firebase } from "../firebase-adapter.js";
import { FIRESTORE_BACKUP_COLLECTION } from "./constants.js";

function isInlineDataImageUrl(val) {
  return typeof val === "string" && /^data:image\//i.test(val.trim());
}

export const backupMixin = {
  /**
   * Lược bỏ chuỗi ảnh base64 (`data:image/...`) khỏi bản sao lưu/snapshot để tránh
   * vượt trần 1 MiB/doc của Firestore và 5 MiB `localStorage` trên điện thoại.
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

  async setFullTournament(data) {
    this._requireAdmin("ghi đè toàn bộ giải đấu");
    const normalized = this.normalizeTournament(data);
    normalized.storageLayout = "sharded_v2";
    this._resetSnapshotWatermarks?.();
    const savedLocal = this.writeLocal(normalized);
    this._deliverData(savedLocal, true);

    if (this.mode === "firebase" && this.tournamentSlug) {
      await this._writeFullShardedTournamentRemote(this.tournamentSlug, normalized);
      this._deliverData(this.normalizeTournament(normalized), true);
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
      tournament: this.stripInlineBase64Logos(this._buildFirestoreDocument(normalized, { includePins: true }))
    };

    if (this.engine === "pocketbase" && this.isPocketBaseConfigured() && this._pbTournamentId) {
      const pbAdapter = await this._loadPocketBaseAdapter();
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

    if (this.engine === "rtdb") {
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
      if (!this.rtdbBackupRef) {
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

    if (this.db) {
      const added = await this.db.collection(FIRESTORE_BACKUP_COLLECTION).add(docPayload);
      this.stats.firestoreWrites++;
      this._bumpStats();
      if (this.rtdbBackupRef) {
        this.rtdbBackupRef.push(docPayload).catch(() => {});
      }
      return { id: added.id, ...docPayload };
    }
    return null;
  },

  async listServerBackups(limitCount = 10) {
    if (this.mode !== "firebase") return [];
    this._requireAdmin("đọc danh sách sao lưu Server");
    const currentSlug = this.tournamentSlug || "default";

    if (this.engine === "pocketbase" && this.isPocketBaseConfigured()) {
      try {
        const pbAdapter = await this._loadPocketBaseAdapter();
        const res = await pbAdapter.listBackups(currentSlug, { limit: limitCount });
        const items = Array.isArray(res?.items) ? res.items : [];
        return items.map((row) => ({
          id: row.id,
          ...(row.snapshot && typeof row.snapshot === "object" ? row.snapshot : {}),
          label: row.label || row.snapshot?.label || "Sao lưu PocketBase",
          createdAt: Number(row.createdAt) || Number(row.snapshot?.createdAt) || 0
        }));
      } catch (_) {
        return [];
      }
    }

    const readFromRtdb = async () => {
      if (!this.rtdbBackupRef) return [];
      const snap = await this.rtdbBackupRef.orderByChild("createdAt").limitToLast(limitCount).get();
      this.stats.rtdbEvents++;
      this._bumpStats();
      const raw = snap.val() || {};
      return Object.keys(raw)
        .map((id) => ({ id, ...raw[id] }))
        .sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
    };

    const readFromFirestore = async () => {
      if (!this.db) return [];
      const fetchLimit = Math.max(25, limitCount * 3);
      const snap = await this.db
        .collection(FIRESTORE_BACKUP_COLLECTION)
        .orderBy("createdAt", "desc")
        .limit(fetchLimit)
        .get();
      this.stats.firestoreReads += snap.size || 1;
      this._bumpStats();
      const list = [];
      snap.forEach((doc) => {
        const data = doc.data() || {};
        if (!data.tournamentSlug || data.tournamentSlug === currentSlug) {
          list.push({ id: doc.id, ...data });
        }
      });
      return list.slice(0, limitCount);
    };

    if (this.engine === "rtdb") {
      try {
        const rtdbList = await readFromRtdb();
        if (rtdbList.length > 0) return rtdbList;
      } catch (e) {}
      if (this.db) {
        try {
          return await readFromFirestore();
        } catch (e) {}
      }
      return [];
    }

    try {
      const fsList = await readFromFirestore();
      if (fsList.length > 0) return fsList;
    } catch (e) {}
    if (this.rtdbBackupRef) {
      try {
        return await readFromRtdb();
      } catch (e) {}
    }
    return [];
  },

  async restoreScoresOnlyFromBackup(backupTournament) {
    this._requireAdmin("khôi phục điểm từ bản sao lưu");
    const current = this._cloneCurrent();
    const isStroke = isStrokePlayFormat(current.settings.formatType);
    const now = this.nowServer();
    const rtdbUpdates = { updatedAt: now };
    const fsLegacyUpdates = { updatedAt: now };
    const subOps = [];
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
        fsLegacyUpdates[`flights.${fl.id}.scores`] = cleanedScores;
        if (this.docRef) {
          subOps.push({
            type: "update",
            ref: this.docRef.collection("flights").doc(fl.id),
            data: {
              scores: cleanedScores,
              locked: false,
              finishedAt: firebase.firestore.FieldValue.delete(),
              updatedAt: now
            }
          });
        }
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
        fsLegacyUpdates[`matches.${m.id}.holes`] = normHoles;
        if (this.docRef) {
          subOps.push({
            type: "update",
            ref: this.docRef.collection("matches").doc(m.id),
            data: {
              holes: normHoles,
              locked: false,
              finishedAt: firebase.firestore.FieldValue.delete(),
              updatedAt: now
            }
          });
        }
        return { ...m, holes: normHoles, locked: false, finishedAt: null };
      });
    }

    if (restoredCount === 0) return 0;
    this._writeOfflineQueue([], this.tournamentSlug);
    this._resetSnapshotWatermarks?.();
    const savedLocal = this.writeLocal(current);
    this._deliverData(savedLocal, true);

    if (this.mode === "firebase") {
      if (this.engine === "rtdb" && this.rtdbRef) {
        await this.rtdbRef.update(rtdbUpdates);
        this.stats.rtdbWrites++;
        this._bumpStats();
      } else if (this.storageLayout === "sharded_v2" && this.docRef) {
        subOps.unshift({ type: "update", ref: this.docRef, data: { updatedAt: now } });
        await this._commitFirestoreOpsInChunks(subOps);
        this._mirrorRtdbSilently((ref) => ref.update(rtdbUpdates));
      } else if (this.docRef) {
        await this.docRef.update(fsLegacyUpdates);
        this.stats.firestoreWrites++;
        this._bumpStats();
        this._mirrorRtdbSilently((ref) => ref.update(rtdbUpdates));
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
    return restoredCount;
  }
};
