/**
 * Nghiệp vụ quản trị nâng cao cho danh mục giải đấu: Nhân bản giải (Clone) & Quét khôi phục giải bị ẩn.
 * Tách sang lazy chunk `admin-actions` để giảm dung lượng initial bundle `data-core`.
 */

import { createLogger } from "../../utils/logger.js";
import { sanitizeTournamentSlug, formatDateRangeVN, hasValidTournamentPayload } from "./constants.js";

const log = createLogger("portal-index-admin");

export async function cloneTournamentDocumentImpl(svc, sourceSlug, targetSlug, options = {}) {
  svc._requireAdmin("nhân bản giải đấu");
  const cleanSource = sanitizeTournamentSlug(sourceSlug);
  const cleanTarget = sanitizeTournamentSlug(targetSlug);
  if (!cleanTarget) throw new Error("Đường dẫn (Slug URL) giải mới không hợp lệ.");
  if (cleanSource && cleanTarget === cleanSource) {
    throw new Error("Đường dẫn giải mới phải khác đường dẫn của giải gốc!");
  }

  svc.ensureFirebaseReady();

  const targetExists = await svc.tournamentExistsOnServer(cleanTarget);
  if (targetExists) {
    throw new Error(`Đường dẫn "/${cleanTarget}" đã tồn tại trên máy chủ! Hãy chọn slug khác.`);
  }

  const rawSource =
    options.sourceDataOverride || (cleanSource ? await svc.loadTournamentSnapshotBySlug(cleanSource) : null);
  if (!rawSource || !hasValidTournamentPayload(rawSource)) {
    throw new Error(`Không tải được dữ liệu giải gốc "/${cleanSource || ""}" để nhân bản.`);
  }

  const normalizedSource = svc.normalizeTournament(rawSource);
  const now = svc.nowServer();
  const overrideSettings =
    options.settingsOverride && typeof options.settingsOverride === "object" ? options.settingsOverride : {};
  const randomPin = String(Math.floor(100000 + Math.random() * 900000));

  const nextSettings = {
    ...JSON.parse(JSON.stringify(normalizedSource.settings || {})),
    ...JSON.parse(JSON.stringify(overrideSettings)),
    name: String(
      options.name || overrideSettings.name || `${normalizedSource.settings?.name || cleanSource} (Bản sao)`
    ).trim(),
    subtitle: String(
      options.subtitle ?? overrideSettings.subtitle ?? normalizedSource.settings?.subtitle ?? "Dragon Golf Links"
    ).trim(),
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

  return await svc.createTournamentDocument(cleanTarget, clonedTournament, {
    name: nextSettings.name,
    subtitle: nextSettings.subtitle,
    startDate: nextSettings.startDate,
    endDate: nextSettings.endDate,
    dateRangeText: formatDateRangeVN(nextSettings.startDate, nextSettings.endDate),
    isPublicOnPortal: Boolean(options.isPublicOnPortal === true)
  });
}

export async function recoverMissingTournamentsFromServerImpl(svc, { manualSlugs = [] } = {}) {
  svc._requireAdmin("quét và khôi phục danh sách giải đấu");
  svc.ensureFirebaseReady();

  const authRead = await svc._readAuthoritativeTournamentsIndex({ mergeRemoteSources: false });
  if (svc.mode === "firebase" && !authRead.anyReadOk) {
    throw new Error("Không thể kết nối máy chủ để đọc danh sách giải đấu hiện tại.");
  }

  const existingList = [...authRead.list];
  const existingBySlug = new Map(existingList.map((it) => [it.slug, it]));
  const discovered = new Map();
  const scannedSources = { pocketbase: 0, rtdb: 0, localCache: 0, manual: 0 };

  if (svc.mode === "firebase") {
    // 1. Quét danh sách giải trên PocketBase (chính)
    if (svc.isPocketBaseConfigured()) {
      try {
        const pbRes = await svc._readPocketBaseIndex();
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
    await svc._ensureRtdb?.();
    if (svc.rtdb) {
      try {
        const snap = await svc.rtdb.ref(`${svc.rtdbPath}/tournaments`).get();
        svc.stats.rtdbEvents++;
        svc._bumpStats();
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
    (Array.isArray(manualSlugs) ? manualSlugs : []).map((s) => sanitizeTournamentSlug(s)).filter(Boolean)
  );
  manualSet.forEach((s) => candidateSlugs.add(s));

  for (const slug of candidateSlugs) {
    if (discovered.has(slug)) continue;
    if (svc.mode === "firebase") {
      let payload = null;
      if (svc.isPocketBaseConfigured()) {
        try {
          const pbAdapter = await svc._loadPocketBaseAdapter();
          const res = await pbAdapter.fetchPublicTournament(slug);
          if (res?.ok && hasValidTournamentPayload(res.data)) payload = res.data;
        } catch (e) {}
      }
      if (!payload && svc.rtdb) {
        try {
          const snap = await svc.rtdb.ref(`${svc.rtdbPath}/tournaments/${slug}`).get();
          svc.stats.rtdbEvents++;
          svc._bumpStats();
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
        const raw = localStorage.getItem(svc.getCacheStorageKey(slug));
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
    const entry = svc._buildIndexEntryFromTournament(slug, payload, null);
    if (entry) recovered.push(entry);
  });

  if (recovered.length === 0) {
    return { recovered: [], indexList: existingList, total: existingList.length, scannedSources };
  }

  const merged = svc._mergeIndexLists(existingList, recovered);
  const savedIndex = await svc.saveTournamentsIndex(merged);
  return {
    recovered,
    indexList: savedIndex,
    total: savedIndex.length,
    scannedSources
  };
}
