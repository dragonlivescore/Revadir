/**
 * Quản lý danh mục giải đấu trên Trang chủ (Portal Index), tạo/nhân bản/xóa giải độc lập
 * và quét khôi phục các giải bị thiếu khỏi `system_config/tournaments_index`.
 */

import { normalizeCourseComboId, normalizeActiveCourseCombos } from "../../config/courses.js";
import { isStrokePlayFormat } from "../../engines/stroke-play-engine.js";
import { createLogger } from "../../utils/logger.js";
import { sanitizeBannerThumbUrl } from "./branding.js";
import {
  SYSTEM_CONFIG_COLLECTION,
  TOURNAMENTS_INDEX_DOC_ID,
  LOCAL_INDEX_STORAGE_KEY,
  sanitizeTournamentSlug,
  formatDateRangeVN,
  createOfficialTournament,
  hasValidTournamentPayload
} from "./constants.js";

const log = createLogger("portal-index");

function extractRawIndexUpdatedAt(raw, normalizedList = []) {
  const docUpdatedAt = raw && typeof raw === "object" ? Number(raw.updatedAt) || 0 : 0;
  let maxItemAt = 0;
  for (const it of normalizedList) {
    const u = Number(it?.updatedAt) || 0;
    if (u > maxItemAt) maxItemAt = u;
  }
  return Math.max(docUpdatedAt, maxItemAt);
}

function isMirrorEligiblePortalStatus(rawStatus) {
  const s = String(rawStatus || "").trim().toUpperCase();
  return !s || s === "LIVE" || s === "PROVISIONAL" || s === "ACTIVE";
}

/**
 * Chiếu 1 bản ghi giải đấu sang mục Portal Index gọn nhẹ (P1.8).
 * Luôn loại bỏ mọi trường nặng ngoài ý muốn (`flights`, `matches`, `auditLog`, `settings`, `bannerUrl` thô).
 */
export function projectPortalIndexEntry(entry) {
  if (!entry || typeof entry !== "object") return null;
  const slug = sanitizeTournamentSlug(entry.slug || entry.id);
  if (!slug) return null;
  const primaryCombo = normalizeCourseComboId(entry.courseCombo || "AB");
  const startDate = String(entry.startDate || "").trim();
  const endDate = String(entry.endDate || "").trim();
  const formattedRange = formatDateRangeVN(startDate, endDate);
  const dateRangeText = String(formattedRange || entry.dateRangeText || "").trim();
  const projectFields = {
    slug,
    name: String(entry.name || slug).trim(),
    subtitle: String(entry.subtitle || "Dragon Golf Links").trim(),
    startDate,
    endDate,
    dateRangeText,
    formatType: String(entry.formatType || "stroke_net").trim(),
    courseCombo: primaryCombo,
    activeCourseCombos: normalizeActiveCourseCombos(entry.activeCourseCombos, primaryCombo),
    bannerThumbUrl: sanitizeBannerThumbUrl(entry.bannerThumbUrl, entry.bannerUrl),
    isPublicOnPortal: Boolean(entry.isPublicOnPortal === true),
    status: String(entry.status || "active").trim(),
    createdAt: Number(entry.createdAt) || 0,
    updatedAt: Number(entry.updatedAt) || 0
  };
  const projected = projectFields;
  if (entry.pbId) {
    projected.pbId = String(entry.pbId).trim();
  }
  return projected;
}

export const portalIndexMixin = {
  projectPortalIndexEntry(entry) {
    return projectPortalIndexEntry(entry);
  },

  _normalizeIndexEntry(raw) {
    return projectPortalIndexEntry(raw);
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

  _mergeIndexLists(...lists) {
    const merged = new Map();
    for (const rawList of lists) {
      const normalized = this._normalizeIndexList(rawList);
      for (const item of normalized) {
        const prev = merged.get(item.slug);
        if (!prev) {
          merged.set(item.slug, item);
        } else if ((item.updatedAt || 0) > (prev.updatedAt || 0)) {
          merged.set(item.slug, {
            ...prev,
            ...item,
            createdAt: Math.min(prev.createdAt || item.createdAt, item.createdAt || prev.createdAt)
          });
        } else if ((item.updatedAt || 0) === (prev.updatedAt || 0) && prev.name === prev.slug && item.name !== item.slug) {
          merged.set(item.slug, { ...prev, ...item });
        }
      }
    }
    return Array.from(merged.values()).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  },

  _buildIndexEntryFromTournament(slug, rawData, existingEntry = null) {
    const cleanSlug = sanitizeTournamentSlug(slug);
    if (!cleanSlug || !rawData || typeof rawData !== "object") return null;
    const s = rawData.settings && typeof rawData.settings === "object" ? rawData.settings : {};
    const primaryCombo = normalizeCourseComboId(s.courseCombo || existingEntry?.courseCombo || "AB");
    const activeCourseCombos = normalizeActiveCourseCombos(
      s.activeCourseCombos || existingEntry?.activeCourseCombos,
      primaryCombo
    );
    const startDate = String(s.startDate ?? existingEntry?.startDate ?? "").trim();
    const endDate = String(s.endDate ?? existingEntry?.endDate ?? "").trim();
    const updatedAt = Number(rawData.updatedAt) || Number(existingEntry?.updatedAt) || this.nowServer();
    const createdAt = Number(existingEntry?.createdAt) || updatedAt;

    const hasBannerField =
      Object.prototype.hasOwnProperty.call(s, "bannerUrl") ||
      Object.prototype.hasOwnProperty.call(s, "bannerThumbUrl");
    const bannerThumbUrl = hasBannerField
      ? sanitizeBannerThumbUrl(s.bannerThumbUrl, s.bannerUrl)
      : sanitizeBannerThumbUrl(existingEntry?.bannerThumbUrl);

    return this._normalizeIndexEntry({
      slug: cleanSlug,
      name: String(s.name || existingEntry?.name || cleanSlug).trim(),
      subtitle: String(s.subtitle || existingEntry?.subtitle || "Dragon Golf Links").trim(),
      startDate,
      endDate,
      dateRangeText: String(formatDateRangeVN(startDate, endDate) || existingEntry?.dateRangeText || "").trim(),
      formatType: String(s.formatType || existingEntry?.formatType || "stroke_net").trim(),
      courseCombo: primaryCombo,
      activeCourseCombos,
      bannerThumbUrl,
      isPublicOnPortal: Boolean(existingEntry?.isPublicOnPortal === true),
      status: String(s.resultStatus || existingEntry?.status || "LIVE").trim(),
      createdAt,
      updatedAt
    });
  },

  async _readRtdbIndexNode({ useRest = false } = {}) {
    if (useRest) {
      const baseUrl = this.getRtdbDatabaseUrl();
      if (!baseUrl) return { configured: false, ok: false, exists: false, list: [], updatedAt: 0, error: null };
      try {
        const resp = await fetch(
          `${baseUrl}/${encodeURIComponent(this.rtdbPath)}/${SYSTEM_CONFIG_COLLECTION}/${TOURNAMENTS_INDEX_DOC_ID}.json`,
          { headers: { Accept: "application/json" } }
        );
        this._updateServerOffsetFromHttpDate(resp.headers);
        if (!resp.ok) {
          return { configured: true, ok: false, exists: false, list: [], updatedAt: 0, error: new Error(`RTDB_HTTP_${resp.status}`) };
        }
        this.stats.rtdbRestHits = (this.stats.rtdbRestHits || 0) + 1;
        this._bumpStats();
        const val = await resp.json();
        const list = val ? this._normalizeIndexList(val) : [];
        return {
          configured: true,
          ok: true,
          exists: Boolean(val),
          list,
          updatedAt: extractRawIndexUpdatedAt(val, list),
          error: null
        };
      } catch (err) {
        return { configured: true, ok: false, exists: false, list: [], updatedAt: 0, error: err };
      }
    }

    if (!this.rtdb && this.isRtdbConfigured?.()) {
      await this.ensureFirebaseRuntimeLoaded?.().catch(() => false);
    }
    if (!this.rtdb) return { configured: false, ok: false, exists: false, list: [], updatedAt: 0, error: null };
    try {
      const snap = await this.rtdb
        .ref(`${this.rtdbPath}/${SYSTEM_CONFIG_COLLECTION}/${TOURNAMENTS_INDEX_DOC_ID}`)
        .get();
      this.stats.rtdbEvents++;
      this._bumpStats();
      const val = snap.val();
      const list = val ? this._normalizeIndexList(val) : [];
      return {
        configured: true,
        ok: true,
        exists: Boolean(val),
        list,
        updatedAt: extractRawIndexUpdatedAt(val, list),
        error: null
      };
    } catch (err) {
      log.warn("RTDB system_config/tournaments_index read warning", {
        details: { code: err?.code || "", message: err?.message || "" }
      });
      return { configured: true, ok: false, exists: false, list: [], updatedAt: 0, error: err };
    }
  },

  async _readPocketBaseIndex() {
    if (!this.isPocketBaseConfigured()) {
      return { configured: false, ok: false, exists: false, list: [], updatedAt: 0, error: null };
    }
    try {
      const pbAdapter = await this._loadPocketBaseAdapter();
      const res = await pbAdapter.fetchPortalIndex();
      this.stats.pbHits = (this.stats.pbHits || 0) + 1;
      this._bumpStats();
      if (!res?.ok || !Array.isArray(res.tournaments)) {
        return { configured: true, ok: true, exists: false, list: [], updatedAt: 0, error: null };
      }
      const list = this._normalizeIndexList(res.tournaments);
      return {
        configured: true,
        ok: true,
        exists: list.length > 0,
        list,
        updatedAt: extractRawIndexUpdatedAt(res, list),
        error: null
      };
    } catch (err) {
      log.warn("PocketBase portal-index read fallback", {
        details: { code: err?.standardCode || err?.code || "", message: err?.message || "" }
      });
      return { configured: true, ok: false, exists: false, list: [], updatedAt: 0, error: err };
    }
  },

  _pickBestIndexReadResult(
    primaryRes,
    secondaryRes,
    { mergeWhenBothHaveData = false, primaryAuthoritative = false } = {}
  ) {
    const anyReadOk = Boolean(primaryRes?.ok || secondaryRes?.ok);
    const pExists = Boolean(primaryRes?.ok && primaryRes?.exists);
    const sExists = Boolean(secondaryRes?.ok && secondaryRes?.exists);

    if (pExists && !sExists) {
      return { anyReadOk, foundDoc: true, list: primaryRes.list, updatedAt: primaryRes.updatedAt, error: null };
    }
    if (!pExists && sExists) {
      return { anyReadOk, foundDoc: true, list: secondaryRes.list, updatedAt: secondaryRes.updatedAt, error: null };
    }
    if (pExists && sExists) {
      const pLen = primaryRes.list.length;
      const sLen = secondaryRes.list.length;
      const pAt = Number(primaryRes.updatedAt) || 0;
      const sAt = Number(secondaryRes.updatedAt) || 0;

      // Bảo vệ trường hợp RTDB trống (hoặc `{ initialized: true }` rỗng) có updatedAt mới hơn PocketBase
      if (pLen === 0 && sLen > 0) {
        return { anyReadOk, foundDoc: true, list: secondaryRes.list, updatedAt: sAt, error: null };
      }
      if (sLen === 0 && pLen > 0) {
        return { anyReadOk, foundDoc: true, list: primaryRes.list, updatedAt: pAt, error: null };
      }

      // Khi PocketBase đang là engine chính và đọc thành công có dữ liệu, luôn ưu tiên danh mục đầy đủ của VPS
      if (primaryAuthoritative && pLen > 0) {
        return { anyReadOk, foundDoc: true, list: primaryRes.list, updatedAt: pAt, error: null };
      }

      if (mergeWhenBothHaveData && pLen > 0 && sLen > 0) {
        return {
          anyReadOk,
          foundDoc: true,
          list: this._mergeIndexLists(primaryRes.list, secondaryRes.list),
          updatedAt: Math.max(pAt, sAt),
          error: null
        };
      }

      if (sAt > pAt) {
        return { anyReadOk, foundDoc: true, list: secondaryRes.list, updatedAt: sAt, error: null };
      }
      return { anyReadOk, foundDoc: true, list: primaryRes.list, updatedAt: pAt, error: null };
    }

    return {
      anyReadOk,
      foundDoc: false,
      list: [],
      updatedAt: 0,
      error: primaryRes?.error || secondaryRes?.error || null
    };
  },

  /**
   * Đọc danh sách giải đấu chính thức trực tiếp từ server (KHÔNG qua `/api/portal-index`, KHÔNG tin mảng rỗng từ UI).
   * Dùng trước mọi thao tác ghi `tournaments_index` để đảm bảo không bao giờ ghi đè làm mất các giải cũ.
   */
  async _readAuthoritativeTournamentsIndex({ fallbackList = null, mergeRemoteSources = true } = {}) {
    this.ensureFirebaseReady();

    if (this.mode !== "firebase") {
      try {
        const cachedRaw = localStorage.getItem(LOCAL_INDEX_STORAGE_KEY);
        if (cachedRaw !== null) {
          return {
            anyReadOk: true,
            foundDoc: true,
            list: this._normalizeIndexList(JSON.parse(cachedRaw)),
            error: null
          };
        }
      } catch (e) {}
      return {
        anyReadOk: true,
        foundDoc: Array.isArray(fallbackList) && fallbackList.length > 0,
        list: Array.isArray(fallbackList) ? this._normalizeIndexList(fallbackList) : [],
        error: null
      };
    }

    const preferPb = this.getEffectiveEngine() === "pocketbase";
    const [pbRes, rtdbRes] = await Promise.all([
      this._readPocketBaseIndex(),
      this._readRtdbIndexNode({ useRest: false })
    ]);

    const primaryRes = preferPb ? pbRes : rtdbRes;
    const secondaryRes = preferPb ? rtdbRes : pbRes;
    const picked = this._pickBestIndexReadResult(primaryRes, secondaryRes, {
      mergeWhenBothHaveData: mergeRemoteSources,
      primaryAuthoritative: preferPb && Boolean(primaryRes?.ok)
    });

    if (picked.foundDoc) {
      try {
        localStorage.setItem(LOCAL_INDEX_STORAGE_KEY, JSON.stringify({ initialized: true, items: picked.list }));
      } catch (e) {}
    }

    return picked;
  },

  async tournamentExistsOnServer(slug) {
    const cleanSlug = sanitizeTournamentSlug(slug);
    if (!cleanSlug) return false;
    this.ensureFirebaseReady();

    if (this.mode === "firebase") {
      const checkPocketBase = async () => {
        if (!this.isPocketBaseConfigured()) return false;
        try {
          const pbAdapter = await this._loadPocketBaseAdapter();
          const res = await pbAdapter.fetchPublicTournament(cleanSlug);
          return Boolean(res?.ok && hasValidTournamentPayload(res.data));
        } catch (err) {
          return false;
        }
      };

      const checkRtdb = async () => {
        if (!this.rtdb && this.isRtdbConfigured?.()) {
          await this.ensureFirebaseRuntimeLoaded?.().catch(() => false);
        }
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

      if (this.getEffectiveEngine() === "rtdb") {
        if (await checkRtdb()) return true;
        return await checkPocketBase();
      }
      if (await checkPocketBase()) return true;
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
        log.warn("seedTournamentIfMissing skipped", {
          details: { slug: cleanSlug, code: e?.code || "", message: e?.message || "" }
        })
      );
    }
    return { seeded: true, existed: false };
  },

  /**
   * Tải 1 trang danh mục giải đấu công khai gọn nhẹ có phân trang + ETag/304 (P1.8).
   * Tự động fallback về `loadTournamentsIndex()` + cắt trang phía client nếu không có Edge Worker.
   */
  async loadPublicPortalPage({ page = 1, perPage = 24, fresh = false } = {}) {
    this.ensureFirebaseReady();
    const safePage = Math.max(1, parseInt(String(page), 10) || 1);
    const safePerPage = Math.min(200, Math.max(1, parseInt(String(perPage), 10) || 24));
    const effectiveEngine = this.getEffectiveEngine();
    const engineKey = effectiveEngine === "rtdb" ? "rtdb" : "pocketbase";
    const bypassEdgeCache = Boolean(
      fresh ||
        this.authStatus?.isSystemAdmin ||
        (this._portalDirtyAt && Date.now() - this._portalDirtyAt < 35000)
    );

    if (!this._portalPageCache) {
      this._portalPageCache = new Map();
    }
    const cacheKey = `${engineKey}:${safePage}:${safePerPage}`;
    const cachedPage = bypassEdgeCache ? null : this._portalPageCache.get(cacheKey) || null;

    if (this.mode === "firebase" && this._edgeApiSupported !== false && typeof fetch === "function") {
      try {
        const edgeUrl = `/api/portal-index?engine=${encodeURIComponent(engineKey)}&page=${safePage}&perPage=${safePerPage}${
          bypassEdgeCache ? "&fresh=1" : ""
        }`;
        const headers = { Accept: "application/json" };
        if (cachedPage?.etag) {
          headers["If-None-Match"] = cachedPage.etag;
        }
        const resp = await fetch(edgeUrl, { headers });
        if (resp.status === 304 && cachedPage) {
          this._edgeApiSupported = true;
          this._updateServerOffsetFromHttpDate(resp.headers);
          this.stats.edgeHits = (this.stats.edgeHits || 0) + 1;
          this.stats.edgeNotModifiedHits = (this.stats.edgeNotModifiedHits || 0) + 1;
          this._bumpStats();
          return {
            ...cachedPage,
            items: cachedPage.items.map((it) => ({ ...it })),
            notModified: true
          };
        }
        const ct = String(resp.headers?.get?.("Content-Type") || "");
        if (resp.ok && ct.includes("application/json")) {
          this._edgeApiSupported = true;
          this._updateServerOffsetFromHttpDate(resp.headers);
          this.stats.edgeHits = (this.stats.edgeHits || 0) + 1;
          this._bumpStats();
          const json = await resp.json();
          if (json && Array.isArray(json.items)) {
            const items = this._normalizeIndexList(json.items).filter((it) => it.isPublicOnPortal === true);
            const totalItems = typeof json.totalItems === "number" ? json.totalItems : items.length;
            const totalPages =
              typeof json.totalPages === "number"
                ? Math.max(1, json.totalPages)
                : Math.max(1, Math.ceil(totalItems / safePerPage));
            const hasMore = typeof json.hasMore === "boolean" ? json.hasMore : safePage < totalPages;
            const etag = String(resp.headers?.get?.("ETag") || json.etag || "").trim();
            const pageResult = {
              items,
              page: Number(json.page) || safePage,
              perPage: Number(json.perPage) || safePerPage,
              totalItems,
              totalPages,
              hasMore,
              etag,
              sourceEngine: String(json.sourceEngine || engineKey),
              notModified: false
            };
            this._portalPageCache.set(cacheKey, {
              ...pageResult,
              items: items.map((it) => ({ ...it }))
            });
            return pageResult;
          }
        } else if (ct.includes("text/html")) {
          this._edgeApiSupported = false;
        }
      } catch (e) {}
    }

    const fullList = await this.loadTournamentsIndex({ seedIctIfFirstTime: false, forceServer: false });
    const publicList = this._normalizeIndexList(fullList).filter((it) => it.isPublicOnPortal === true);
    const totalItems = publicList.length;
    const totalPages = Math.max(1, Math.ceil(totalItems / safePerPage));
    const startIdx = (safePage - 1) * safePerPage;
    const items = publicList.slice(startIdx, startIdx + safePerPage);
    return {
      items,
      page: safePage,
      perPage: safePerPage,
      totalItems,
      totalPages,
      hasMore: safePage < totalPages,
      etag: "",
      sourceEngine: this.mode === "firebase" ? engineKey : "local",
      notModified: false
    };
  },

  async loadTournamentsIndex({ seedIctIfFirstTime = false, forceServer = false } = {}) {
    this.ensureFirebaseReady();

    const isAdminViewer = Boolean(
      seedIctIfFirstTime || forceServer || this.authStatus.isSystemAdmin || this.clientContext.adminUnlocked
    );
    const effectiveEngine = this.getEffectiveEngine();

    // Khán giả mở Trang chủ `/` trên Cloudflare Pages -> ưu tiên Edge Cache `/api/portal-index` (hỗ trợ ETag/304)
    if (this.mode === "firebase" && !isAdminViewer && this._edgeApiSupported !== false) {
      try {
        if (!this._portalPageCache) this._portalPageCache = new Map();
        const engineKey = effectiveEngine === "rtdb" ? "rtdb" : "pocketbase";
        const edgeCacheKey = `${engineKey}:all`;
        const cachedEdge = this._portalPageCache.get(edgeCacheKey) || null;
        const edgeUrl = `/api/portal-index?engine=${encodeURIComponent(engineKey)}`;
        const headers = { Accept: "application/json" };
        if (cachedEdge?.etag) {
          headers["If-None-Match"] = cachedEdge.etag;
        }
        const resp = await fetch(edgeUrl, { headers });
        if (resp.status === 304 && cachedEdge && Array.isArray(cachedEdge.items)) {
          this._edgeApiSupported = true;
          this._updateServerOffsetFromHttpDate(resp.headers);
          this.stats.edgeHits = (this.stats.edgeHits || 0) + 1;
          this.stats.edgeNotModifiedHits = (this.stats.edgeNotModifiedHits || 0) + 1;
          this._bumpStats();
          return cachedEdge.items.map((it) => ({ ...it }));
        }
        const ct = String(resp.headers.get("Content-Type") || "");
        if (resp.ok && ct.includes("application/json")) {
          this._edgeApiSupported = true;
          this._updateServerOffsetFromHttpDate(resp.headers);
          this.stats.edgeHits++;
          this._bumpStats();
          const json = await resp.json();
          if (json && Array.isArray(json.items)) {
            const normalized = this._normalizeIndexList(json.items);
            const etag = String(resp.headers.get("ETag") || json.etag || "").trim();
            if (etag) {
              this._portalPageCache.set(edgeCacheKey, {
                etag,
                items: normalized.map((it) => ({ ...it }))
              });
            }
            return normalized;
          }
        } else if (ct.includes("text/html")) {
          this._edgeApiSupported = false;
        }
      } catch (e) {}
    }

    let foundDoc = false;
    let anyReadOk = false;
    let list = [];
    let lastError = null;

    if (this.mode === "firebase") {
      const preferPb = effectiveEngine === "pocketbase";
      const realAdapterIdle =
        typeof this.rtdb?.isSocketStarted === "function" &&
        !this.rtdb.isSocketStarted() &&
        Boolean(this.getRtdbDatabaseUrl()) &&
        typeof fetch === "function";
      const useRtdbRest = !isAdminViewer || realAdapterIdle;

      const primaryRes = preferPb
        ? await this._readPocketBaseIndex()
        : await this._readRtdbIndexNode({ useRest: useRtdbRest });

      let secondaryRes = { configured: false, ok: false, exists: false, list: [], updatedAt: 0, error: null };
      const needSecondary =
        !primaryRes.ok ||
        !primaryRes.exists ||
        primaryRes.list.length === 0 ||
        Boolean(forceServer);

      if (needSecondary) {
        secondaryRes = preferPb
          ? await this._readRtdbIndexNode({ useRest: useRtdbRest })
          : await this._readPocketBaseIndex();
      }

      const picked = this._pickBestIndexReadResult(primaryRes, secondaryRes, {
        mergeWhenBothHaveData: isAdminViewer,
        primaryAuthoritative: preferPb && Boolean(primaryRes?.ok)
      });
      anyReadOk = picked.anyReadOk;
      foundDoc = picked.foundDoc;
      list = picked.list;
      lastError = picked.error;

      // Nếu cả PocketBase và RTDB đều đọc lỗi -> KHÔNG BAO GIỜ tự seed ghi đè server!
      if (!anyReadOk && (seedIctIfFirstTime || forceServer)) {
        throw lastError || new Error("Không thể tải danh sách giải đấu từ máy chủ.");
      }
    } else {
      anyReadOk = true;
      try {
        const cachedRaw = localStorage.getItem(LOCAL_INDEX_STORAGE_KEY);
        if (cachedRaw !== null) {
          foundDoc = true;
          list = this._normalizeIndexList(JSON.parse(cachedRaw));
        }
      } catch (e) {}
    }

    if (foundDoc) {
      if (isAdminViewer || this.mode === "local") {
        try {
          localStorage.setItem(LOCAL_INDEX_STORAGE_KEY, JSON.stringify({ initialized: true, items: list }));
        } catch (e) {}
      }
      return list;
    }

    // CHỈ seed giải mẫu lần đầu khi xác nhận server đọc thành công (anyReadOk === true) và thực sự chưa có `tournaments_index`
    if (
      anyReadOk &&
      seedIctIfFirstTime &&
      (this.mode === "local" || this.authStatus.isSystemAdmin || this.clientContext.adminUnlocked)
    ) {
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

    if (this.mode === "firebase" && !this.rtdb && this.isRtdbConfigured?.()) {
      await this.ensureFirebaseRuntimeLoaded?.().catch(() => false);
    }
    if (this.mode === "firebase" && this.rtdb) {
      try {
        const indexRef = this.rtdb.ref(
          `${this.rtdbPath}/${SYSTEM_CONFIG_COLLECTION}/${TOURNAMENTS_INDEX_DOC_ID}`
        );
        const onPocketBase =
          this.getEffectiveEngine() === "pocketbase" && this.isPocketBaseConfigured();
        if (onPocketBase) {
          // Chỉ đồng bộ danh mục giải LIVE / PROVISIONAL và đang công khai lên RTDB khi chạy chính trên PocketBase
          const rtdbItems = items.filter(
            (it) => isMirrorEligiblePortalStatus(it?.status) && it?.isPublicOnPortal === true
          );
          if (rtdbItems.length === 0) {
            await indexRef.remove();
          } else {
            await indexRef.set({
              initialized: true,
              items: rtdbItems,
              updatedAt: payload.updatedAt
            });
          }
        } else {
          await indexRef.set(payload);
        }
        this.stats.rtdbWrites++;
        this._bumpStats();
      } catch (err) {
        log.warn("RTDB saveTournamentsIndex warning", {
          details: { code: err?.code || "", message: err?.message || "" }
        });
        if (!this.isPocketBaseConfigured()) throw err;
      }
    }

    this._portalDirtyAt = Date.now();
    this._portalPageCache?.clear?.();
    return items;
  },

  async createTournamentDocument(slug, tournamentData, indexMeta = {}, currentIndexList = null) {
    this._requireAdmin("khởi tạo giải đấu mới");
    const cleanSlug = sanitizeTournamentSlug(slug);
    if (!cleanSlug) throw new Error("Đường dẫn (Slug URL) không hợp lệ.");
    this.ensureFirebaseReady();

    if (
      this.mode === "firebase" &&
      this.getEffectiveEngine() === "pocketbase" &&
      this.isPocketBaseConfigured()
    ) {
      const pbAdapter = await this._loadPocketBaseAdapter();
      const pbAuth = pbAdapter?.getAuthState?.();
      if (pbAuth && !pbAuth.isSystemAdmin) {
        throw new Error(
          "Phiên Quản trị hệ thống PocketBase đã hết hạn hoặc đang dùng phiên PIN của giải khác. Vui lòng Đăng xuất và Đăng nhập lại bằng tài khoản Admin hệ thống!"
        );
      }
    }

    // Đọc danh sách giải đấu mới nhất trực tiếp từ server trước khi ghi để TUYỆT ĐỐI không ghi đè mất các giải cũ
    const authRead = await this._readAuthoritativeTournamentsIndex({
      fallbackList: currentIndexList,
      mergeRemoteSources: true
    });
    if (this.mode === "firebase" && !authRead.anyReadOk) {
      throw new Error(
        "Không đọc được danh sách giải đấu hiện tại từ máy chủ. Đã hủy thao tác để bảo vệ các giải đấu cũ — vui lòng kiểm tra mạng và thử lại!"
      );
    }

    const normalized = this.normalizeTournament(tournamentData);
    normalized.storageLayout = "sharded_v2";

    try {
      localStorage.setItem(
        this.getCacheStorageKey(cleanSlug),
        JSON.stringify(this._stripPinsIfFirebase(normalized))
      );
    } catch (e) {}

    if (this.mode === "firebase") {
      await this._writeFullShardedTournamentRemote(cleanSlug, normalized, {
        isPublicOnPortal: Boolean(indexMeta.isPublicOnPortal === true)
      });
    }

    const existingList = authRead.list;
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
      bannerThumbUrl: sanitizeBannerThumbUrl(indexMeta.bannerThumbUrl ?? s.bannerThumbUrl, s.bannerUrl),
      isPublicOnPortal: Boolean(indexMeta.isPublicOnPortal === true),
      status: String(s.resultStatus || "LIVE").trim(),
      createdAt: now,
      updatedAt: now
    };

    const nextList = [summaryEntry, ...existingList.filter((item) => item.slug !== cleanSlug)];
    const savedIndex = await this.saveTournamentsIndex(nextList);

    return { slug: cleanSlug, tournament: normalized, indexList: savedIndex };
  },

  /**
   * Đọc toàn bộ bản chụp (snapshot) của 1 giải đấu theo slug (dùng cho Nhân bản giải / Khôi phục).
   */
  async loadTournamentSnapshotBySlug(slug) {
    const cleanSlug = sanitizeTournamentSlug(slug);
    if (!cleanSlug) return null;
    this.ensureFirebaseReady();

    if (cleanSlug === this.tournamentSlug && this._currentData && hasValidTournamentPayload(this._currentData)) {
      return JSON.parse(JSON.stringify(this._currentData));
    }

    if (this.mode !== "firebase") {
      try {
        const raw = localStorage.getItem(this.getCacheStorageKey(cleanSlug));
        if (raw) {
          const parsed = JSON.parse(raw);
          if (hasValidTournamentPayload(parsed)) return this.normalizeTournament(parsed);
        }
      } catch (e) {}
      return null;
    }

    const readPocketBase = async () => {
      if (!this.isPocketBaseConfigured()) return null;
      try {
        const pbAdapter = await this._loadPocketBaseAdapter();
        const res = await pbAdapter.fetchPublicTournament(cleanSlug);
        this.stats.pbHits = (this.stats.pbHits || 0) + 1;
        this._bumpStats();
        return res?.ok && hasValidTournamentPayload(res.data) ? res.data : null;
      } catch (e) {
        return null;
      }
    };

    const readRtdb = async () => {
      if (!this.rtdb && this.isRtdbConfigured?.()) {
        await this.ensureFirebaseRuntimeLoaded?.().catch(() => false);
      }
      if (!this.rtdb) return null;
      try {
        const snap = await this.rtdb.ref(`${this.rtdbPath}/tournaments/${cleanSlug}`).get();
        this.stats.rtdbEvents++;
        this._bumpStats();
        const val = snap.val();
        return hasValidTournamentPayload(val) ? val : null;
      } catch (e) {
        return null;
      }
    };

    let raw = null;
    if (this.getEffectiveEngine() === "rtdb") {
      raw = (await readRtdb()) || (await readPocketBase());
    } else {
      raw = (await readPocketBase()) || (await readRtdb());
    }

    if (!raw) return null;
    const normalized = this.normalizeTournament(raw);

    // Nếu Admin đang mở quyền, thử đọc thêm kho PIN bí mật của giải nguồn để giữ PIN khi nhân bản kèm danh sách
    if (this.authStatus.isSystemAdmin || this.clientContext.adminUnlocked) {
      try {
        const vault = await this._readPrivateVaultRemote(cleanSlug);
        if (vault && typeof vault === "object") {
          if (vault.adminPin) normalized.settings.adminPin = String(vault.adminPin).trim();
          const flightPins = vault.flightPins && typeof vault.flightPins === "object" ? vault.flightPins : {};
          const matchPins = vault.matchPins && typeof vault.matchPins === "object" ? vault.matchPins : {};
          normalized.flights.forEach((fl) => {
            if (!fl.pin && flightPins[fl.id]) fl.pin = String(flightPins[fl.id]).trim();
          });
          normalized.matches.forEach((m) => {
            if (!m.pin && matchPins[m.id]) m.pin = String(matchPins[m.id]).trim();
          });
        }
      } catch (e) {}
    }

    return normalized;
  },

  /**
   * Nhân bản (Clone) một giải đấu sang đường dẫn (slug) MỚI hoàn toàn độc lập.
   * Giải gốc và tất cả các giải đấu khác được giữ nguyên 100%.
   */
  async cloneTournamentDocument(sourceSlug, targetSlug, options = {}) {
    this._requireAdmin("nhân bản giải đấu");
    const cleanSource = sanitizeTournamentSlug(sourceSlug);
    const cleanTarget = sanitizeTournamentSlug(targetSlug);
    if (!cleanTarget) throw new Error("Đường dẫn (Slug URL) giải mới không hợp lệ.");
    if (cleanSource && cleanTarget === cleanSource) {
      throw new Error("Đường dẫn giải mới phải khác đường dẫn của giải gốc!");
    }

    this.ensureFirebaseReady();

    const targetExists = await this.tournamentExistsOnServer(cleanTarget);
    if (targetExists) {
      throw new Error(`Đường dẫn "/${cleanTarget}" đã tồn tại trên máy chủ! Hãy chọn slug khác.`);
    }

    const rawSource = options.sourceDataOverride || (cleanSource ? await this.loadTournamentSnapshotBySlug(cleanSource) : null);
    if (!rawSource || !hasValidTournamentPayload(rawSource)) {
      throw new Error(`Không tải được dữ liệu giải gốc "/${cleanSource || ""}" để nhân bản.`);
    }

    const normalizedSource = this.normalizeTournament(rawSource);
    const now = this.nowServer();
    const overrideSettings = options.settingsOverride && typeof options.settingsOverride === "object" ? options.settingsOverride : {};
    const randomPin = String(Math.floor(100000 + Math.random() * 900000));

    const nextSettings = {
      ...JSON.parse(JSON.stringify(normalizedSource.settings || {})),
      ...JSON.parse(JSON.stringify(overrideSettings)),
      name: String(options.name || overrideSettings.name || `${normalizedSource.settings?.name || cleanSource} (Bản sao)`).trim(),
      subtitle: String(options.subtitle ?? overrideSettings.subtitle ?? normalizedSource.settings?.subtitle ?? "Dragon Golf Links").trim(),
      startDate: String(options.startDate ?? overrideSettings.startDate ?? normalizedSource.settings?.startDate ?? "").trim(),
      endDate: String(options.endDate ?? overrideSettings.endDate ?? normalizedSource.settings?.endDate ?? "").trim(),
      adminPin: String(options.adminPin || overrideSettings.adminPin || randomPin).trim(),
      hasAdminPin: true,
      manualPrizes: {},
      showDay2Public: false,
      scoringLocked: false,
      resultStatus: "LIVE",
      resultStatusUpdatedAt: 0,
      resultStatusUpdatedBy: "",
      resultStatusReason: ""
    };

    const includeRoster = Boolean(options.includeRoster === true);
    let clonedFlights = [];
    let clonedMatches = [];

    if (includeRoster) {
      clonedFlights = (normalizedSource.flights || []).map((fl) => ({
        ...JSON.parse(JSON.stringify(fl)),
        scores: {},
        locked: false,
        adminUnlockedOverride: false,
        finishedAt: null,
        updatedAt: now
      }));
      clonedMatches = (normalizedSource.matches || []).map((m) => ({
        ...JSON.parse(JSON.stringify(m)),
        holes: {},
        locked: false,
        adminUnlockedOverride: false,
        finishedAt: null,
        updatedAt: now
      }));
    }

    const clonedTournament = {
      schemaVersion: 6,
      storageLayout: "sharded_v2",
      settings: nextSettings,
      flights: clonedFlights,
      matches: clonedMatches,
      updatedAt: now
    };

    return await this.createTournamentDocument(cleanTarget, clonedTournament, {
      name: nextSettings.name,
      subtitle: nextSettings.subtitle,
      startDate: nextSettings.startDate,
      endDate: nextSettings.endDate,
      dateRangeText: formatDateRangeVN(nextSettings.startDate, nextSettings.endDate),
      isPublicOnPortal: Boolean(options.isPublicOnPortal === true)
    });
  },

  async upsertTournamentIndexEntry(slug, patch = {}, currentIndexList = null) {
    this._requireAdmin("cập nhật danh mục giải đấu");
    const cleanSlug = sanitizeTournamentSlug(slug);
    if (!cleanSlug) return Array.isArray(currentIndexList) ? currentIndexList : [];

    // LUÔN đọc danh sách mới nhất từ server trước khi cập nhật — không bao giờ dùng mảng `[]` từ UI để ghi đè server
    const authRead = await this._readAuthoritativeTournamentsIndex({
      fallbackList: currentIndexList,
      mergeRemoteSources: true
    });
    if (this.mode === "firebase" && !authRead.anyReadOk) {
      throw new Error("Không đọc được danh sách giải đấu hiện tại từ máy chủ. Hủy cập nhật để tránh mất giải cũ!");
    }

    const existingList = [...authRead.list];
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

    if (this.mode === "firebase" && this.isPocketBaseConfigured()) {
      try {
        const pbAdapter = await this._loadPocketBaseAdapter();
        const pbAuth = typeof pbAdapter.getAuthState === "function" ? pbAdapter.getAuthState() : null;
        if (pbAuth?.isSystemAdmin && typeof pbAdapter.updateTournamentPortalMeta === "function") {
          const entry = existingList.find((x) => x.slug === cleanSlug);
          await pbAdapter.updateTournamentPortalMeta(cleanSlug, {
            isPublicOnPortal: typeof patch.isPublicOnPortal === "boolean" ? patch.isPublicOnPortal : undefined,
            meta: entry ? {
              name: entry.name,
              subtitle: entry.subtitle,
              startDate: entry.startDate,
              endDate: entry.endDate,
              dateRangeText: entry.dateRangeText,
              formatType: entry.formatType,
              courseCombo: entry.courseCombo,
              activeCourseCombos: entry.activeCourseCombos,
              bannerThumbUrl: entry.bannerThumbUrl,
              status: entry.status
            } : undefined
          }).catch(() => {});
        }
      } catch (_) {}
    }

    if (this.mode === "firebase") {
      try {
        return await this.saveTournamentsIndex(existingList);
      } catch (err) {
        this._portalDirtyAt = Date.now();
        this._portalPageCache?.clear?.();
        throw err;
      }
    }
    return await this.saveTournamentsIndex(existingList);
  },

  async deleteTournamentCompletely(slug, currentIndexList = null) {
    this._requireAdmin("xóa giải đấu");
    const cleanSlug = sanitizeTournamentSlug(slug);
    if (!cleanSlug) throw new Error("Slug giải đấu không hợp lệ.");
    this.ensureFirebaseReady();

    // Đọc danh mục mới nhất từ server trước để không làm mất các giải khác
    const authRead = await this._readAuthoritativeTournamentsIndex({
      fallbackList: currentIndexList,
      mergeRemoteSources: true
    });
    if (this.mode === "firebase" && !authRead.anyReadOk) {
      throw new Error("Không đọc được danh sách giải đấu từ máy chủ. Vui lòng kiểm tra mạng trước khi xóa!");
    }

    if (this.mode === "firebase") {
      if (this.isPocketBaseConfigured()) {
        try {
          const pbAdapter = await this._loadPocketBaseAdapter();
          if (typeof pbAdapter.deleteTournamentBySlug === "function") {
            await pbAdapter.deleteTournamentBySlug(cleanSlug);
            this.stats.pbWrites = (this.stats.pbWrites || 0) + 1;
            this._bumpStats();
          }
        } catch (err) {
          const errStatus = Number(err?.status ?? err?.cause?.status ?? 0);
          const errCode = String(err?.standardCode || err?.legacyCode || err?.code || "").toUpperCase();
          const isNotFound = errStatus === 404 || errCode.includes("404") || errCode.includes("NOT_FOUND");
          log.warn("PocketBase deleteTournamentCompletely warning", {
            details: { slug: cleanSlug, code: errCode, message: err?.message || "" }
          });
          if (!isNotFound) {
            throw new Error(
              `Không thể xóa giải đấu trên máy chủ PocketBase (${err?.message || errCode || "lỗi kết nối"}). Vui lòng thử lại để tránh sót dữ liệu mồ côi.`
            );
          }
        }
      }
      if (!this.rtdb && this.isRtdbConfigured?.()) {
        await this.ensureFirebaseRuntimeLoaded?.().catch(() => false);
      }
      if (this.rtdb) {
        const rtdbTargets = [
          { name: "tournaments", critical: true, path: `${this.rtdbPath}/tournaments/${cleanSlug}` },
          { name: "private_matches", critical: true, path: `${this.rtdbPath}/private_matches/${cleanSlug}` },
          { name: "control", critical: false, path: `${this.rtdbPath}/control/${cleanSlug}` },
          { name: "private_pins", critical: true, path: `${this.rtdbPath}/private_pins/${cleanSlug}` },
          { name: "pin_claims", critical: true, path: `${this.rtdbPath}/pin_claims/${cleanSlug}` },
          { name: "caddie_sessions", critical: false, path: `${this.rtdbPath}/caddie_sessions/${cleanSlug}` },
          { name: "presence", critical: false, path: `${this.rtdbPath}/presence/${cleanSlug}` },
          { name: "tournament_backups", critical: false, path: `${this.rtdbPath}/tournament_backups/${cleanSlug}` }
        ];
        const settled = await Promise.allSettled(rtdbTargets.map((t) => this.rtdb.ref(t.path).remove()));
        this.stats.rtdbWrites++;
        this._bumpStats();

        const failedCritical = [];
        settled.forEach((res, idx) => {
          if (res.status !== "rejected") return;
          const target = rtdbTargets[idx];
          const err = res.reason;
          const errStatus = Number(err?.status ?? err?.cause?.status ?? 0);
          const errCode = String(err?.standardCode || err?.legacyCode || err?.code || "").toUpperCase();
          const isNotFound = errStatus === 404 || errCode.includes("404") || errCode.includes("NOT_FOUND");
          if (target.critical && !isNotFound) {
            failedCritical.push(target.name);
          }
        });
        if (failedCritical.length > 0) {
          throw new Error(
            `Không thể xóa dữ liệu trên Firebase RTDB (${failedCritical.join(", ")}). Vui lòng kiểm tra quyền/mạng và thử lại.`
          );
        }
      }
    }

    if (this.tournamentSlug === cleanSlug) {
      this.disconnectTournament();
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

    const remaining = authRead.list.filter((item) => item.slug !== cleanSlug);
    return await this.saveTournamentsIndex(remaining);
  },

  /**
   * Quét các giải đấu thực tế đang tồn tại trên PocketBase, RTDB, cache cục bộ hoặc danh sách slug nhập tay
   * và tự động nạp lại vào danh mục giải đấu mà không làm mất giải đang có.
   */
  async recoverMissingTournamentsFromServer({ manualSlugs = [] } = {}) {
    this._requireAdmin("quét và khôi phục danh sách giải đấu");
    this.ensureFirebaseReady();

    const authRead = await this._readAuthoritativeTournamentsIndex({ mergeRemoteSources: false });
    if (this.mode === "firebase" && !authRead.anyReadOk) {
      throw new Error("Không thể kết nối máy chủ để đọc danh sách giải đấu hiện tại.");
    }

    const existingList = [...authRead.list];
    const existingBySlug = new Map(existingList.map((it) => [it.slug, it]));
    const discovered = new Map();
    const scannedSources = { pocketbase: 0, rtdb: 0, localCache: 0, manual: 0 };

    if (this.mode === "firebase") {
      // 1. Quét danh sách giải trên PocketBase (chính)
      if (this.isPocketBaseConfigured()) {
        try {
          const pbRes = await this._readPocketBaseIndex();
          if (pbRes.ok && Array.isArray(pbRes.list)) {
            pbRes.list.forEach((item) => {
              if (item?.slug) {
                discovered.set(item.slug, {
                  settings: {
                    name: item.name,
                    subtitle: item.subtitle,
                    startDate: item.startDate,
                    endDate: item.endDate,
                    formatType: item.formatType,
                    courseCombo: item.courseCombo,
                    activeCourseCombos: item.activeCourseCombos,
                    bannerThumbUrl: item.bannerThumbUrl
                  },
                  updatedAt: item.updatedAt
                });
                scannedSources.pocketbase++;
              }
            });
          }
        } catch (err) {
          log.warn("PocketBase recover scan warning", {
            details: { code: err?.code || "", message: err?.message || "" }
          });
        }
      }

      // 2. Quét nhánh `tournaments` trên RTDB (dự phòng)
      if (!this.rtdb && this.isRtdbConfigured?.()) {
        await this.ensureFirebaseRuntimeLoaded?.().catch(() => false);
      }
      if (this.rtdb) {
        try {
          const snap = await this.rtdb.ref(`${this.rtdbPath}/tournaments`).get();
          this.stats.rtdbEvents++;
          this._bumpStats();
          const tree = snap.val();
          if (tree && typeof tree === "object") {
            Object.entries(tree).forEach(([rawSlug, payload]) => {
              const slug = sanitizeTournamentSlug(rawSlug);
              if (slug && hasValidTournamentPayload(payload)) {
                const prev = discovered.get(slug);
                if (!prev || (Number(payload.updatedAt) || 0) >= (Number(prev.updatedAt) || 0)) {
                  discovered.set(slug, payload);
                }
                scannedSources.rtdb++;
              }
            });
          }
        } catch (err) {
          // Bỏ qua nhẹ nhàng nếu RTDB rules cũ chỉ mở `.read` ở từng `$slug`
        }
      }
    }

    // 3. Quét các slug từng mở trên trình duyệt này (từ localStorage `dragon_ls_cache_<slug>`) + slug nhập tay
    const candidateSlugs = new Set();
    try {
      const prefix = "dragon_ls_cache_";
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && key.startsWith(prefix)) {
          const slug = sanitizeTournamentSlug(key.slice(prefix.length));
          if (slug && slug !== "default") candidateSlugs.add(slug);
        }
      }
    } catch (e) {}

    const manualSet = new Set(
      (Array.isArray(manualSlugs) ? manualSlugs : [])
        .map((s) => sanitizeTournamentSlug(s))
        .filter(Boolean)
    );
    manualSet.forEach((s) => candidateSlugs.add(s));

    for (const slug of candidateSlugs) {
      if (discovered.has(slug)) continue;
      if (this.mode === "firebase") {
        let payload = null;
        if (this.isPocketBaseConfigured()) {
          try {
            const pbAdapter = await this._loadPocketBaseAdapter();
            const res = await pbAdapter.fetchPublicTournament(slug);
            if (res?.ok && hasValidTournamentPayload(res.data)) payload = res.data;
          } catch (e) {}
        }
        if (!payload && this.rtdb) {
          try {
            const snap = await this.rtdb.ref(`${this.rtdbPath}/tournaments/${slug}`).get();
            this.stats.rtdbEvents++;
            this._bumpStats();
            if (hasValidTournamentPayload(snap.val())) payload = snap.val();
          } catch (e) {}
        }
        if (payload) {
          discovered.set(slug, payload);
          if (manualSet.has(slug)) scannedSources.manual++;
          else scannedSources.localCache++;
        }
      } else {
        try {
          const raw = localStorage.getItem(this.getCacheStorageKey(slug));
          if (raw) {
            const parsed = JSON.parse(raw);
            if (hasValidTournamentPayload(parsed)) {
              discovered.set(slug, parsed);
              if (manualSet.has(slug)) scannedSources.manual++;
              else scannedSources.localCache++;
            }
          }
        } catch (e) {}
      }
    }

    const recovered = [];
    discovered.forEach((payload, slug) => {
      if (existingBySlug.has(slug)) return;
      const entry = this._buildIndexEntryFromTournament(slug, payload, null);
      if (entry) recovered.push(entry);
    });

    if (recovered.length === 0) {
      return { recovered: [], indexList: existingList, total: existingList.length, scannedSources };
    }

    const merged = this._mergeIndexLists(existingList, recovered);
    const savedIndex = await this.saveTournamentsIndex(merged);
    return {
      recovered,
      indexList: savedIndex,
      total: savedIndex.length,
      scannedSources
    };
  }
};
