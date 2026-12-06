/**
 * Quản lý danh mục giải đấu trên Trang chủ (Portal Index) & tạo/xóa giải độc lập.
 */

import { normalizeCourseComboId, normalizeActiveCourseCombos } from "../../config/courses.js";
import { createLogger } from "../../utils/logger.js";
import {
  FIRESTORE_COLLECTION,
  FIRESTORE_BACKUP_COLLECTION,
  SYSTEM_CONFIG_COLLECTION,
  TOURNAMENTS_INDEX_DOC_ID,
  LOCAL_INDEX_STORAGE_KEY,
  sanitizeTournamentSlug,
  formatDateRangeVN,
  createOfficialTournament,
  createBlankTournament,
  hasValidTournamentPayload
} from "./constants.js";

const log = createLogger("portal-index");

export const portalIndexMixin = {
  _normalizeIndexEntry(raw) {
    if (!raw || typeof raw !== "object") return null;
    const slug = sanitizeTournamentSlug(raw.slug || raw.id);
    if (!slug) return null;
    const primaryCombo = normalizeCourseComboId(raw.courseCombo || "AB");
    const startDate = String(raw.startDate || "").trim();
    const endDate = String(raw.endDate || "").trim();
    const dateRangeText = String(raw.dateRangeText || formatDateRangeVN(startDate, endDate) || "").trim();
    return {
      slug,
      name: String(raw.name || slug).trim(),
      subtitle: String(raw.subtitle || "Dragon Golf Links").trim(),
      startDate,
      endDate,
      dateRangeText,
      formatType: String(raw.formatType || "stroke_net").trim(),
      courseCombo: primaryCombo,
      activeCourseCombos: normalizeActiveCourseCombos(raw.activeCourseCombos, primaryCombo),
      isPublicOnPortal: Boolean(raw.isPublicOnPortal === true),
      status: String(raw.status || "active").trim(),
      createdAt: Number(raw.createdAt) || Date.now(),
      updatedAt: Number(raw.updatedAt) || Date.now()
    };
  },

  _normalizeIndexList(rawList) {
    let arr = [];
    if (Array.isArray(rawList)) {
      arr = rawList;
    } else if (rawList && typeof rawList === "object") {
      if (Array.isArray(rawList.items)) arr = rawList.items;
      else if (rawList.items && typeof rawList.items === "object") arr = Object.values(rawList.items);
      else if (!Object.prototype.hasOwnProperty.call(rawList, "initialized")) arr = Object.values(rawList);
    }
    const seen = new Map();
    arr.forEach((item) => {
      const norm = this._normalizeIndexEntry(item);
      if (norm) seen.set(norm.slug, norm);
    });
    return Array.from(seen.values()).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  },

  async tournamentExistsOnServer(slug) {
    const cleanSlug = sanitizeTournamentSlug(slug);
    if (!cleanSlug) return false;
    this.ensureFirebaseReady();

    if (this.mode === "firebase") {
      const checkRtdb = async () => {
        if (!this.rtdb) return false;
        try {
          const snap = await this.rtdb.ref(`${this.rtdbPath}/tournaments/${cleanSlug}`).get();
          this.stats.rtdbEvents++;
          this._bumpStats();
          return hasValidTournamentPayload(snap.val());
        } catch (err) {
          return false;
        }
      };

      const checkFirestore = async () => {
        if (!this.db) return false;
        try {
          const snap = await this.db.collection(FIRESTORE_COLLECTION).doc(cleanSlug).get();
          this.stats.firestoreReads++;
          this._bumpStats();
          return Boolean(snap.exists && hasValidTournamentPayload(snap.data()));
        } catch (err) {
          return false;
        }
      };

      if (this.getEffectiveEngine() === "rtdb") {
        if (await checkRtdb()) return true;
        return await checkFirestore();
      }
      if (await checkFirestore()) return true;
      return await checkRtdb();
    }

    try {
      const raw = localStorage.getItem(this.getCacheStorageKey(cleanSlug));
      return Boolean(raw && hasValidTournamentPayload(JSON.parse(raw)));
    } catch (e) {
      return false;
    }
  },

  async seedTournamentIfMissing(slug, tournamentData) {
    const cleanSlug = sanitizeTournamentSlug(slug);
    if (!cleanSlug) return { seeded: false, existed: false };
    this.ensureFirebaseReady();

    const existed = await this.tournamentExistsOnServer(cleanSlug);
    if (existed) {
      return { seeded: false, existed: true };
    }

    const normalized = this.normalizeTournament(tournamentData);
    try {
      localStorage.setItem(this.getCacheStorageKey(cleanSlug), JSON.stringify(this._stripPinsIfFirebase(normalized)));
    } catch (e) {}

    if (this.mode === "firebase") {
      await this._writeFullShardedTournamentRemote(cleanSlug, normalized).catch((e) =>
        log.warn("seedTournamentIfMissing skipped", { details: { slug: cleanSlug, code: e?.code || "", message: e?.message || "" } })
      );
    }
    return { seeded: true, existed: false };
  },

  async loadTournamentsIndex({ seedIctIfFirstTime = false } = {}) {
    this.ensureFirebaseReady();

    // Khán giả mở Trang chủ `/` trên Cloudflare Pages -> ưu tiên Edge Cache `/api/portal-index` (0 Firestore Read!)
    if (
      this.mode === "firebase" &&
      !seedIctIfFirstTime &&
      !this.authStatus.isSystemAdmin &&
      this._edgeApiSupported !== false
    ) {
      try {
        const resp = await fetch("/api/portal-index", { headers: { Accept: "application/json" } });
        const ct = String(resp.headers.get("Content-Type") || "");
        if (resp.ok && ct.includes("application/json")) {
          this._edgeApiSupported = true;
          this._updateServerOffsetFromHttpDate(resp.headers);
          this.stats.edgeHits++;
          this._bumpStats();
          const json = await resp.json();
          if (json && Array.isArray(json.items)) {
            return this._normalizeIndexList(json.items);
          }
        } else if (ct.includes("text/html")) {
          this._edgeApiSupported = false;
        }
      } catch (e) {}
    }

    let foundDoc = false;
    let list = [];

    if (this.mode === "firebase") {
      const preferRtdb = this.getEffectiveEngine() === "rtdb";
      const isPublicPortalViewer = !this.authStatus.isSystemAdmin && !this.clientContext.adminUnlocked;

      const tryReadRtdbIndex = async () => {
        // Khán giả mở Trang chủ cục bộ / khi Worker lỗi -> dùng RTDB REST `.json` (0 WebSocket!)
        if (isPublicPortalViewer) {
          const baseUrl = this.getRtdbDatabaseUrl();
          if (!baseUrl) return false;
          try {
            const resp = await fetch(
              `${baseUrl}/${encodeURIComponent(this.rtdbPath)}/${SYSTEM_CONFIG_COLLECTION}/${TOURNAMENTS_INDEX_DOC_ID}.json`,
              { headers: { Accept: "application/json" } }
            );
            this._updateServerOffsetFromHttpDate(resp.headers);
            if (resp.ok) {
              this.stats.rtdbRestHits = (this.stats.rtdbRestHits || 0) + 1;
              this._bumpStats();
              const val = await resp.json();
              if (val) {
                foundDoc = true;
                list = this._normalizeIndexList(val);
                return true;
              }
            }
          } catch (err) {}
          return false;
        }

        if (!this.rtdb) return false;
        try {
          const snap = await this.rtdb
            .ref(`${this.rtdbPath}/${SYSTEM_CONFIG_COLLECTION}/${TOURNAMENTS_INDEX_DOC_ID}`)
            .get();
          this.stats.rtdbEvents++;
          this._bumpStats();
          const val = snap.val();
          if (val) {
            foundDoc = true;
            list = this._normalizeIndexList(val);
            return true;
          }
        } catch (err) {}
        return false;
      };

      const tryReadFirestoreIndex = async () => {
        if (!this.db) return false;
        try {
          const snap = await this.db.collection(SYSTEM_CONFIG_COLLECTION).doc(TOURNAMENTS_INDEX_DOC_ID).get();
          this.stats.firestoreReads++;
          this._bumpStats();
          if (snap.exists) {
            foundDoc = true;
            list = this._normalizeIndexList(snap.data());
            return true;
          }
        } catch (err) {
          log.warn("Firestore system_config/tournaments_index read fallback", { details: { code: err?.code || "", message: err?.message || "" } });
        }
        return false;
      };

      if (preferRtdb) {
        await tryReadRtdbIndex();
        if (!foundDoc) await tryReadFirestoreIndex();
      } else {
        await tryReadFirestoreIndex();
        if (!foundDoc) await tryReadRtdbIndex();
      }
    } else {
      try {
        const cachedRaw = localStorage.getItem(LOCAL_INDEX_STORAGE_KEY);
        if (cachedRaw !== null) {
          foundDoc = true;
          list = this._normalizeIndexList(JSON.parse(cachedRaw));
        }
      } catch (e) {}
    }

    if (foundDoc) {
      try {
        localStorage.setItem(LOCAL_INDEX_STORAGE_KEY, JSON.stringify({ initialized: true, items: list }));
      } catch (e) {}
      return list;
    }

    if (seedIctIfFirstTime && (this.mode === "local" || this.authStatus.isSystemAdmin || this.clientContext.adminUnlocked)) {
      const official = createOfficialTournament();
      official.settings.startDate = "2026-11-28";
      official.settings.endDate = "2026-11-29";
      await this.seedTournamentIfMissing("ict-teamcup", official);

      const now = this.nowServer();
      const seededEntry = {
        slug: "ict-teamcup",
        name: "ICT Golf Club Team Cup 2026",
        subtitle: "Dragon Golf Links • Đối kháng 2 ngày (Sân AB & Sân BC)",
        startDate: "2026-11-28",
        endDate: "2026-11-29",
        dateRangeText: "28/11/2026 - 29/11/2026",
        formatType: "match_up_cap",
        courseCombo: "AB",
        activeCourseCombos: ["AB", "BC"],
        isPublicOnPortal: false,
        status: "active",
        createdAt: now,
        updatedAt: now
      };
      return await this.saveTournamentsIndex([seededEntry]);
    }

    try {
      const cached = localStorage.getItem(LOCAL_INDEX_STORAGE_KEY);
      if (cached) {
        return this._normalizeIndexList(JSON.parse(cached));
      }
    } catch (e) {}
    return [];
  },

  async saveTournamentsIndex(list) {
    this._requireAdmin("cập nhật danh mục giải đấu");
    this.ensureFirebaseReady();
    const items = this._normalizeIndexList(list);
    const payload = {
      initialized: true,
      items,
      updatedAt: this.nowServer()
    };

    try {
      localStorage.setItem(LOCAL_INDEX_STORAGE_KEY, JSON.stringify(payload));
    } catch (e) {}

    if (this.mode === "firebase") {
      const preferRtdb = this.getEffectiveEngine() === "rtdb";
      let wroteRtdb = false;
      let wroteFirestore = false;

      const writeRtdb = async () => {
        if (!this.rtdb) return;
        await this.rtdb
          .ref(`${this.rtdbPath}/${SYSTEM_CONFIG_COLLECTION}/${TOURNAMENTS_INDEX_DOC_ID}`)
          .set(payload);
        this.stats.rtdbWrites++;
        this._bumpStats();
        wroteRtdb = true;
      };

      const writeFirestore = async () => {
        if (!this.db) return;
        await this.db.collection(SYSTEM_CONFIG_COLLECTION).doc(TOURNAMENTS_INDEX_DOC_ID).set(payload);
        this.stats.firestoreWrites++;
        this._bumpStats();
        wroteFirestore = true;
      };

      if (preferRtdb) {
        try {
          await writeRtdb();
        } catch (err) {
          log.warn("RTDB saveTournamentsIndex failed", { details: { code: err?.code || "", message: err?.message || "" } });
          if (!this.db) throw err;
        }
        try {
          await writeFirestore();
        } catch (err) {
          log.warn("Standby Firestore saveTournamentsIndex warning", { details: { code: err?.code || "", message: err?.message || "" } });
          if (!wroteRtdb) throw err;
        }
      } else {
        try {
          await writeFirestore();
        } catch (err) {
          log.warn("Firestore saveTournamentsIndex failed", { details: { code: err?.code || "", message: err?.message || "" } });
          if (!this.rtdb) throw err;
        }
        try {
          await writeRtdb();
        } catch (err) {
          if (!wroteFirestore) throw err;
        }
      }
    }

    return items;
  },

  async createTournamentDocument(slug, tournamentData, indexMeta = {}, currentIndexList = null) {
    this._requireAdmin("khởi tạo giải đấu mới");
    const cleanSlug = sanitizeTournamentSlug(slug);
    if (!cleanSlug) throw new Error("Đường dẫn (Slug URL) không hợp lệ.");
    this.ensureFirebaseReady();

    const normalized = this.normalizeTournament(tournamentData);
    normalized.storageLayout = "sharded_v2";

    try {
      localStorage.setItem(
        this.getCacheStorageKey(cleanSlug),
        JSON.stringify(this._stripPinsIfFirebase(normalized))
      );
    } catch (e) {}

    if (this.mode === "firebase") {
      await this._writeFullShardedTournamentRemote(cleanSlug, normalized);
    }

    const existingList = Array.isArray(currentIndexList) ? currentIndexList : await this.loadTournamentsIndex();
    const s = normalized.settings;
    const now = this.nowServer();
    const startDate = String(indexMeta.startDate ?? s.startDate ?? "").trim();
    const endDate = String(indexMeta.endDate ?? s.endDate ?? "").trim();
    const summaryEntry = {
      slug: cleanSlug,
      name: String(indexMeta.name || s.name || cleanSlug).trim(),
      subtitle: String(indexMeta.subtitle || s.subtitle || "Dragon Golf Links").trim(),
      startDate,
      endDate,
      dateRangeText: String(indexMeta.dateRangeText || formatDateRangeVN(startDate, endDate) || "").trim(),
      formatType: s.formatType || "stroke_net",
      courseCombo: s.courseCombo || "AB",
      activeCourseCombos: normalizeActiveCourseCombos(s.activeCourseCombos, s.courseCombo),
      isPublicOnPortal: Boolean(indexMeta.isPublicOnPortal === true),
      status: "active",
      createdAt: now,
      updatedAt: now
    };

    const nextList = [summaryEntry, ...existingList.filter((item) => item.slug !== cleanSlug)];
    const savedIndex = await this.saveTournamentsIndex(nextList);

    return { slug: cleanSlug, tournament: normalized, indexList: savedIndex };
  },

  async upsertTournamentIndexEntry(slug, patch = {}, currentIndexList = null) {
    this._requireAdmin("cập nhật danh mục giải đấu");
    const cleanSlug = sanitizeTournamentSlug(slug);
    if (!cleanSlug) return currentIndexList || [];
    const existingList = Array.isArray(currentIndexList) ? [...currentIndexList] : await this.loadTournamentsIndex();
    const idx = existingList.findIndex((x) => x.slug === cleanSlug);
    const now = this.nowServer();

    if (idx >= 0) {
      const merged = {
        ...existingList[idx],
        ...patch,
        slug: cleanSlug,
        updatedAt: now
      };
      if (patch.startDate !== undefined || patch.endDate !== undefined) {
        merged.dateRangeText = formatDateRangeVN(merged.startDate, merged.endDate);
      }
      existingList[idx] = merged;
    } else {
      existingList.unshift({
        slug: cleanSlug,
        isPublicOnPortal: false,
        createdAt: now,
        updatedAt: now,
        ...patch
      });
    }

    return await this.saveTournamentsIndex(existingList);
  },

  async deleteTournamentCompletely(slug, currentIndexList = null) {
    this._requireAdmin("xóa giải đấu");
    const cleanSlug = sanitizeTournamentSlug(slug);
    if (!cleanSlug) throw new Error("Slug giải đấu không hợp lệ.");
    this.ensureFirebaseReady();

    if (this.tournamentSlug === cleanSlug) {
      this.disconnectTournament();
    }

    if (this.mode === "firebase") {
      if (this.db) {
        try {
          const tRef = this.db.collection(FIRESTORE_COLLECTION).doc(cleanSlug);
          const subCols = ["flights", "matches", "private_pins", "pin_claims", "caddie_sessions"];
          const ops = [];
          for (const sub of subCols) {
            try {
              const snap = await tRef.collection(sub).get();
              snap.forEach((d) => ops.push({ type: "delete", ref: d.ref }));
            } catch (e) {}
          }
          try {
            const bkpSnap = await this.db
              .collection(FIRESTORE_BACKUP_COLLECTION)
              .where("tournamentSlug", "==", cleanSlug)
              .limit(100)
              .get();
            bkpSnap.forEach((d) => ops.push({ type: "delete", ref: d.ref }));
          } catch (e) {}
          ops.push({ type: "delete", ref: tRef });
          await this._commitFirestoreOpsInChunks(ops);
        } catch (err) {
          log.warn("Firestore deleteTournamentCompletely warning", { details: { slug: cleanSlug, code: err?.code || "", message: err?.message || "" } });
        }
      }
      if (this.rtdb) {
        try {
          await Promise.all([
            this.rtdb.ref(`${this.rtdbPath}/tournaments/${cleanSlug}`).remove(),
            this.rtdb.ref(`${this.rtdbPath}/control/${cleanSlug}`).remove(),
            this.rtdb.ref(`${this.rtdbPath}/private_pins/${cleanSlug}`).remove(),
            this.rtdb.ref(`${this.rtdbPath}/pin_claims/${cleanSlug}`).remove(),
            this.rtdb.ref(`${this.rtdbPath}/caddie_sessions/${cleanSlug}`).remove(),
            this.rtdb.ref(`${this.rtdbPath}/presence/${cleanSlug}`).remove(),
            this.rtdb.ref(`${this.rtdbPath}/tournament_backups/${cleanSlug}`).remove()
          ]);
          this.stats.rtdbWrites++;
          this._bumpStats();
        } catch (err) {}
      }
    }

    try {
      localStorage.removeItem(this.getCacheStorageKey(cleanSlug));
      localStorage.removeItem(this.getSnapshotsStorageKey(cleanSlug));
      localStorage.removeItem(this.getLastServerBackupMetaKey(cleanSlug));
      localStorage.removeItem(this.getEngineOverrideKey(cleanSlug));
      localStorage.removeItem(this.getEngineGlobalCacheKey(cleanSlug));
      localStorage.removeItem(this.getOfflineQueueStorageKey(cleanSlug));
      localStorage.removeItem(this.getRejectedOfflineQueueKey(cleanSlug));
    } catch (e) {}

    const existingList = Array.isArray(currentIndexList) ? currentIndexList : await this.loadTournamentsIndex();
    const remaining = existingList.filter((item) => item.slug !== cleanSlug);
    return await this.saveTournamentsIndex(remaining);
  }
};
