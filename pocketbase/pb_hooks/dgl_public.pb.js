/// <reference path="../pb_data/types.d.ts" />
/**
 * ============================================================================
 * Dragon Golf Links — Public Read, Portal Index, Telemetry & Admin Sync Hooks
 * ============================================================================
 *   - GET  /api/dgl/public/{slug}                       (dữ liệu sharded_v2 + ETag/304 + projection)
 *   - GET  /api/dgl/public/{slug}/scorecard/{entityId}  (chi tiết 1 phiếu điểm on-demand + ETag/304)
 *   - GET  /api/dgl/portal-index                        (danh sách giải phân trang gọn nhẹ + ETag/304)
 *   - GET  /api/dgl/stats                               (Admin: số kết nối SSE + presence)
 *   - GET  /api/dgl/auth/verify-admin                   (Worker: xác thực phiên Admin theo slug)
 *   - POST /api/dgl/admin/sync-tournament               (Admin: ghi/đồng bộ nguyên tử toàn bộ giải + PIN claims)
 *   - POST /api/dgl/admin/scan-scorecard                (Admin: quét thẻ điểm giấy qua Gemini AI từ IP VPS)
 */

routerAdd("GET", "/api/dgl/public/{slug}", (e) => {
  const lib = require(`${__hooks}/dgl_lib.js`);
  const rawSlug = e.request ? e.request.pathValue("slug") : "";
  const slug = lib.sanitizeSlug(rawSlug);
  if (!slug) {
    throw lib.fail(400, "INVALID_SLUG", "Slug giải đấu không hợp lệ.");
  }

  const tournament = lib.findTournamentBySlug($app, slug);
  if (!tournament) {
    return e.json(404, { ok: false, notFound: true, slug: slug });
  }

  const q = e.requestInfo().query || {};
  const projection = lib.normalizeProjection(q.projection);
  const includePrivateDays = lib.isAuthorizedTournamentAdmin($app, e.auth, slug);
  const payload = lib.buildPublicTournamentPayload($app, tournament, {
    projection: projection,
    includePrivateDays: includePrivateDays
  });

  const revision = Number(tournament.getInt("rev")) || 0;
  const etag = lib.computePublicTournamentEtag(
    tournament,
    payload.flights,
    payload.matches,
    projection,
    includePrivateDays
  );

  lib.setResponseHeader(e, "ETag", etag);
  lib.setResponseHeader(e, "X-Tournament-Revision", String(revision));
  lib.setResponseHeader(e, "Vary", "If-None-Match, Authorization");
  lib.setResponseHeader(e, "Access-Control-Expose-Headers", "ETag, X-Tournament-Revision");

  const ifNoneMatch = lib.getRequestHeader(e, "If-None-Match");
  if (ifNoneMatch && lib.etagMatchesIfNoneMatch(ifNoneMatch, etag)) {
    return typeof e.noContent === "function" ? e.noContent(304) : e.string(304, "");
  }

  return e.json(200, {
    ok: true,
    slug: slug,
    sourceEngine: "pocketbase",
    revision: revision,
    etag: etag,
    projection: projection,
    serverTime: Date.now(),
    data: payload
  });
});

routerAdd("GET", "/api/dgl/public/{slug}/scorecard/{entityId}", (e) => {
  const lib = require(`${__hooks}/dgl_lib.js`);
  const rawSlug = e.request ? e.request.pathValue("slug") : "";
  const rawEntityId = e.request ? e.request.pathValue("entityId") : "";
  const slug = lib.sanitizeSlug(rawSlug);
  const entityId = String(rawEntityId || "").trim();

  if (!slug || !entityId) {
    throw lib.fail(400, "INVALID_PARAMS", "Thiếu slug giải đấu hoặc mã phiếu điểm.");
  }

  const tournament = lib.findTournamentBySlug($app, slug);
  if (!tournament) {
    return e.json(404, { ok: false, notFound: true, slug: slug, entityId: entityId });
  }

  const q = e.requestInfo().query || {};
  const entityType = String(q.type || "").trim().toLowerCase();
  const includePrivateDays = lib.isAuthorizedTournamentAdmin($app, e.auth, slug);

  const detail = lib.buildSingleScorecardDetailPayload($app, tournament, entityType, entityId, {
    includePrivateDays: includePrivateDays
  });

  if (!detail) {
    return e.json(404, { ok: false, notFound: true, slug: slug, entityId: entityId });
  }

  if (detail.hiddenByPrivacy) {
    lib.setResponseHeader(e, "Cache-Control", "no-store");
    return e.json(403, {
      ok: false,
      error: "DAY_HIDDEN",
      hiddenByPrivacy: true,
      slug: slug,
      entityType: detail.entityType,
      entityId: detail.entityId,
      data: detail.entity
    });
  }

  lib.setResponseHeader(e, "ETag", detail.etag);
  lib.setResponseHeader(e, "X-Tournament-Revision", String(detail.revision));
  lib.setResponseHeader(e, "Vary", "If-None-Match, Authorization");
  lib.setResponseHeader(e, "Access-Control-Expose-Headers", "ETag, X-Tournament-Revision");

  const ifNoneMatch = lib.getRequestHeader(e, "If-None-Match");
  if (ifNoneMatch && lib.etagMatchesIfNoneMatch(ifNoneMatch, detail.etag)) {
    return typeof e.noContent === "function" ? e.noContent(304) : e.string(304, "");
  }

  return e.json(200, {
    ok: true,
    slug: slug,
    sourceEngine: "pocketbase",
    entityType: detail.entityType,
    entityId: detail.entityId,
    revision: detail.revision,
    etag: detail.etag,
    peoriaHiddenByPrivacy: Boolean(detail.peoriaHiddenByPrivacy),
    settings: detail.settings,
    serverTime: Date.now(),
    data: detail.entity
  });
});

routerAdd("GET", "/api/dgl/portal-index", (e) => {
  const lib = require(`${__hooks}/dgl_lib.js`);
  const isAdmin = Boolean(
    e.auth &&
      ((typeof e.auth.isSuperuser === "function" && e.auth.isSuperuser()) ||
        (e.auth.collection && e.auth.collection().name === "admins"))
  );

  const q = e.requestInfo().query || {};
  const hasExplicitPage = q.page !== undefined && String(q.page).trim() !== "";
  const hasExplicitPerPage = q.perPage !== undefined && String(q.perPage).trim() !== "";
  const page = hasExplicitPage ? Math.max(1, parseInt(String(q.page), 10) || 1) : 1;
  const defaultPerPage = hasExplicitPage ? 24 : 200;
  const rawPerPage = hasExplicitPerPage ? parseInt(String(q.perPage), 10) : defaultPerPage;
  const perPage = Math.min(200, Math.max(1, isNaN(rawPerPage) ? defaultPerPage : rawPerPage));

  const filter = isAdmin ? "" : "isPublicOnPortal = true";
  let totalItems = 0;
  let maxUpdatedAt = 0;
  try {
    const agg = new DynamicModel({ cnt: 0, maxU: 0 });
    const sql = isAdmin
      ? "SELECT COUNT(*) AS cnt, COALESCE(MAX(updatedAt), 0) AS maxU FROM tournaments"
      : "SELECT COUNT(*) AS cnt, COALESCE(MAX(updatedAt), 0) AS maxU FROM tournaments WHERE isPublicOnPortal = 1";
    $app.db().newQuery(sql).one(agg);
    totalItems = Number(agg.cnt) || 0;
    maxUpdatedAt = Number(agg.maxU) || 0;
  } catch (_) {
    try {
      totalItems = isAdmin
        ? $app.countRecords("tournaments")
        : $app.countRecords("tournaments", $dbx.hashExp({ isPublicOnPortal: true }));
    } catch (_) {
      totalItems = 0;
    }
  }

  const offset = (page - 1) * perPage;
  const pageRecords = $app.findRecordsByFilter("tournaments", filter, "-updatedAt", perPage, offset);
  if (totalItems < offset + pageRecords.length) {
    totalItems = offset + pageRecords.length;
  }
  const totalPages = Math.max(1, Math.ceil(totalItems / perPage));
  const hasMore = page < totalPages;

  const items = [];
  for (let i = 0; i < pageRecords.length; i++) {
    const rec = pageRecords[i];
    const u = Number(rec.getFloat("updatedAt")) || 0;
    if (u > maxUpdatedAt) maxUpdatedAt = u;
    items.push(lib.projectPortalIndexRecord(rec));
  }

  const etag = lib.computePortalIndexEtag(items, page, perPage, totalItems);
  lib.setResponseHeader(e, "ETag", etag);
  lib.setResponseHeader(e, "Vary", "If-None-Match, Authorization");
  lib.setResponseHeader(e, "Access-Control-Expose-Headers", "ETag, X-Tournament-Revision");

  const ifNoneMatch = lib.getRequestHeader(e, "If-None-Match");
  if (ifNoneMatch && lib.etagMatchesIfNoneMatch(ifNoneMatch, etag)) {
    return typeof e.noContent === "function" ? e.noContent(304) : e.string(304, "");
  }

  return e.json(200, {
    ok: true,
    updatedAt: maxUpdatedAt,
    etag: etag,
    page: page,
    perPage: perPage,
    totalItems: totalItems,
    totalPages: totalPages,
    hasMore: hasMore,
    tournaments: items,
    items: items
  });
});

routerAdd(
  "GET",
  "/api/dgl/stats",
  (e) => {
    const lib = require(`${__hooks}/dgl_lib.js`);
    const q = e.requestInfo().query || {};
    const slug = lib.sanitizeSlug(q.slug || "");

    // Nếu không truyền slug, chỉ cho system admin / superuser
    if (!slug) {
      const isSysAdmin =
        (typeof e.auth.isSuperuser === "function" && e.auth.isSuperuser()) ||
        (e.auth.collection && e.auth.collection().name === "admins");
      if (!isSysAdmin) {
        throw lib.fail(403, "PERMISSION_DENIED", "Chỉ Admin hệ thống mới được xem thống kê tổng.");
      }
    } else {
      const actor = lib.resolveActor($app, e.auth, slug);
      if (!actor.isAdmin) {
        throw lib.fail(403, "PERMISSION_DENIED", "Chỉ Ban Tổ Chức mới được xem bộ đếm kết nối.");
      }
    }

    const sseClients = $app.subscriptionsBroker().totalClients();
    const activeCutoff = Date.now() - 2 * 60 * 1000;
    const presence = { total: 0, caddie: 0, admin: 0 };

    try {
      const filter = slug ? "slug = {:slug} && lastSeen >= {:cutoff}" : "lastSeen >= {:cutoff}";
      const params = slug ? { slug: slug, cutoff: activeCutoff } : { cutoff: activeCutoff };
      const rows = $app.findRecordsByFilter("presence", filter, "", 500, 0, params);
      for (let i = 0; i < rows.length; i++) {
        const role = rows[i].getString("role");
        presence.total++;
        if (role === "admin") presence.admin++;
        else presence.caddie++;
      }
    } catch (_) {}

    return e.json(200, {
      ok: true,
      slug: slug,
      sseClients: sseClients,
      presence: presence,
      serverTime: Date.now()
    });
  },
  $apis.requireAuth()
);

routerAdd(
  "GET",
  "/api/dgl/auth/verify-admin",
  (e) => {
    const lib = require(`${__hooks}/dgl_lib.js`);
    lib.setResponseHeader(e, "Cache-Control", "no-store");
    const q = e.requestInfo().query || {};
    const slug = lib.sanitizeSlug(q.slug || "");

    let actor = null;
    try {
      actor = lib.resolveActor($app, e.auth, slug);
    } catch (err) {
      const status = err && typeof err.status === "number" ? err.status : 403;
      return e.json(status, {
        ok: false,
        errorCode: status === 401 ? "UNAUTHENTICATED" : "FORBIDDEN",
        message: (err && err.message) || "Phiên Quản trị không hợp lệ hoặc đã hết hạn."
      });
    }

    if (!actor || !actor.isAdmin) {
      return e.json(403, {
        ok: false,
        errorCode: "FORBIDDEN",
        message: "Tài khoản không có quyền Quản trị cho giải đấu này."
      });
    }

    return e.json(200, {
      ok: true,
      role: "admin",
      isSystemAdmin: Boolean(actor.isSystemAdmin),
      label: String(actor.label || "admin")
    });
  },
  $apis.requireAuth()
);

routerAdd(
  "POST",
  "/api/dgl/admin/sync-tournament",
  (e) => {
    const lib = require(`${__hooks}/dgl_lib.js`);
    const body = e.requestInfo().body || {};
    const slug = lib.sanitizeSlug(body.slug);

    if (!slug) {
      throw lib.fail(400, "INVALID_SLUG", "Thiếu slug giải đấu.");
    }

    const nowMs = Date.now();
    let result = null;

    $app.runInTransaction((txApp) => {
      const actor = lib.resolveActor(txApp, e.auth, slug);
      if (!actor.isAdmin) {
        throw lib.fail(403, "PERMISSION_DENIED", "Chỉ Admin mới có quyền đồng bộ toàn bộ giải đấu.");
      }

      const tournCol = txApp.findCollectionByNameOrId("tournaments");
      let tourn = lib.findTournamentBySlug(txApp, slug);
      const isNewTournament = !tourn;
      if (!tourn) {
        if (!actor.isSystemAdmin) {
          throw lib.fail(403, "PERMISSION_DENIED", "Chỉ Admin hệ thống mới được tạo giải đấu mới.");
        }
        tourn = new Record(tournCol);
        tourn.set("slug", slug);
        tourn.set("mirroredRev", 0);
      }

      const prevSettings = !isNewTournament ? lib.readJsonField(tourn, "settings", {}) : {};
      const existingMeta = !isNewTournament ? lib.readJsonField(tourn, "meta", {}) : {};
      const cleanSettings = lib.sanitizePlainObjectKeys(
        lib.sanitizeSettingsForPublic(body.settings || {})
      );
      const incomingMeta =
        body.meta && typeof body.meta === "object" && !Array.isArray(body.meta) ? body.meta : {};

      // Bảo toàn các khóa nội bộ server (đặc biệt `rtdbPurgedAt` & danh sách xóa mirror) & chống Prototype Pollution (Wave 3)
      const mergedMeta = lib.sanitizePlainObjectKeys(existingMeta);
      const incomingMetaKeys = Object.keys(incomingMeta);
      for (let i = 0; i < incomingMetaKeys.length; i++) {
        const k = incomingMetaKeys[i];
        if (
          !k ||
          lib.isForbiddenObjectKey(k) ||
          k === "rtdbPurgedAt" ||
          k === "rtdbDeletedFlights" ||
          k === "rtdbDeletedMatches" ||
          k === "rtdbFinalFlushedAt" ||
          k === "rtdbEverMirrored"
        ) {
          continue;
        }
        mergedMeta[k] = incomingMeta[k];
      }

      if (!actor.isSystemAdmin) {
        // Tournament PIN Admin không bao giờ được tự đặt/kéo dài `resultStatusUpdatedAt` để lách lệnh tạm dừng mirror
        const prevUpdatedAt = Number(prevSettings && prevSettings.resultStatusUpdatedAt) || 0;
        if (prevUpdatedAt > 0) {
          cleanSettings.resultStatusUpdatedAt = prevUpdatedAt;
        } else {
          delete cleanSettings.resultStatusUpdatedAt;
        }
      }

      if (actor.isSystemAdmin) {
        const hasExplicitStatus =
          body.settings &&
          typeof body.settings === "object" &&
          body.settings.resultStatus !== undefined &&
          body.settings.resultStatus !== null &&
          String(body.settings.resultStatus).trim() !== "";
        const prevStatus = String(prevSettings && prevSettings.resultStatus ? prevSettings.resultStatus : "LIVE")
          .trim()
          .toUpperCase();
        const nextStatus = hasExplicitStatus
          ? String(cleanSettings.resultStatus).trim().toUpperCase()
          : prevStatus;
        if (!hasExplicitStatus && !isNewTournament && prevSettings && prevSettings.resultStatus !== undefined) {
          cleanSettings.resultStatus = prevSettings.resultStatus;
        }
        const statusChangedToEligible =
          !isNewTournament &&
          hasExplicitStatus &&
          nextStatus !== prevStatus &&
          lib.isMirrorEligibleStatus(cleanSettings);
        if (isNewTournament || body.clearRtdbPurgePause === true || statusChangedToEligible) {
          delete mergedMeta.rtdbPurgedAt;
          if (!isNewTournament && (body.clearRtdbPurgePause === true || statusChangedToEligible)) {
            tourn.set("mirroredRev", 0);
          }
        }
      }

      const nextTournRev = (tourn.getInt("rev") || 0) + 1;

      tourn.set("schemaVersion", Number(body.schemaVersion) || 6);
      tourn.set("storageLayout", String(body.storageLayout || "sharded_v2"));
      if (actor.isSystemAdmin) {
        tourn.set(
          "isPublicOnPortal",
          Boolean(
            body.isPublicOnPortal !== undefined
              ? body.isPublicOnPortal
              : mergedMeta.isPublicOnPortal !== undefined
                ? mergedMeta.isPublicOnPortal
                : tourn.getBool("isPublicOnPortal")
          )
        );
      }
      tourn.set("settings", cleanSettings);
      tourn.set("hideLaterDays", lib.shouldHideMatchPlayLaterDays(cleanSettings));
      tourn.set("hidePeoria", lib.shouldHidePeoriaResults(cleanSettings));
      tourn.set("meta", mergedMeta);
      tourn.set("updatedAt", nowMs);
      tourn.set("rev", nextTournRev);
      txApp.save(tourn);

      const tid = tourn.id;
      const overwriteScores = body.overwriteScores === true && body.preserveScores !== true;
      const preserveScores = !overwriteScores;
      const allowClearFinishedAt = body.allowClearFinishedAt === true;
      let flightCount = 0;
      let matchCount = 0;

      // Đồng bộ danh sách flights (nếu caller truyền `flights`)
      if (body.flights && typeof body.flights === "object") {
        const flCol = txApp.findCollectionByNameOrId("flights");
        const existingFlights = txApp.findRecordsByFilter("flights", "tournament = {:tid}", "", 500, 0, {
          tid: tid
        });
        const existingMap = Object.create(null);
        for (let i = 0; i < existingFlights.length; i++) {
          const efid = existingFlights[i].getString("flight_id");
          if (!efid || lib.isForbiddenObjectKey(efid)) continue;
          existingMap[efid] = existingFlights[i];
        }

        const incomingList = Array.isArray(body.flights) ? body.flights : Object.values(body.flights);
        const keepIds = Object.create(null);
        for (let i = 0; i < incomingList.length; i++) {
          const item = incomingList[i];
          if (!item || typeof item !== "object") continue;
          const fid = String(item.id || item.flight_id || "").trim();
          if (!fid || lib.isForbiddenObjectKey(fid)) continue;
          keepIds[fid] = true;

          let rec = existingMap[fid];
          const isExisting = Boolean(rec);
          if (!rec) {
            rec = new Record(flCol);
            rec.set("tournament", tid);
            rec.set("slug", slug);
            rec.set("flight_id", fid);
            rec.set("mirroredRev", 0);
          }
          rec.set("order", Number(item.order) || Number(item.flightNumber) || i + 1);
          rec.set("day", Number(item.day) || 1);
          rec.set("flightNumber", Number(item.flightNumber) || i + 1);
          rec.set("flightName", String(item.flightName || fid));
          rec.set("teeTime", String(item.teeTime || ""));
          rec.set("courseCombo", String(item.courseCombo || cleanSettings.courseCombo || "AB"));
          rec.set("startHole", Number(item.startHole) || 1);
          rec.set("startHoleExplicit", Boolean(item.startHoleExplicit));
          rec.set("locked", Boolean(item.locked));
          rec.set("adminUnlockedOverride", Boolean(item.adminUnlockedOverride));
          const incomingFin = Number(item.finishedAt) > 0 ? Number(item.finishedAt) : 0;
          if (isExisting && preserveScores && !allowClearFinishedAt) {
            rec.set("finishedAt", Math.max(Number(rec.getFloat("finishedAt")) || 0, incomingFin));
          } else {
            rec.set("finishedAt", incomingFin);
          }
          rec.set("players", Array.isArray(item.players) ? item.players : []);
          if (!isExisting || !preserveScores) {
            rec.set("scores", lib.sanitizeNestedScoreMap(item.scores));
          }
          rec.set("updatedAt", nowMs);
          rec.set("rev", (rec.getInt("rev") || 0) + 1);
          txApp.save(rec);
          flightCount++;
        }

        const prevDeletedFlCount = Array.isArray(mergedMeta.rtdbDeletedFlights)
          ? mergedMeta.rtdbDeletedFlights.length
          : 0;
        const deletedFlightSet = Object.create(null);
        if (Array.isArray(mergedMeta.rtdbDeletedFlights)) {
          for (let d = 0; d < mergedMeta.rtdbDeletedFlights.length; d++) {
            const dfid = String(mergedMeta.rtdbDeletedFlights[d] || "").trim();
            if (dfid && !lib.isForbiddenObjectKey(dfid) && !keepIds[dfid]) {
              deletedFlightSet[dfid] = true;
            }
          }
        }
        if (body.pruneMissing !== false) {
          for (let i = 0; i < existingFlights.length; i++) {
            const ef = existingFlights[i];
            const efid = ef.getString("flight_id");
            if (!keepIds[efid]) {
              txApp.delete(ef);
              if (efid && !lib.isForbiddenObjectKey(efid)) {
                deletedFlightSet[efid] = true;
              }
            }
          }
        }
        mergedMeta.rtdbDeletedFlights = Object.keys(deletedFlightSet);
        if (mergedMeta.rtdbDeletedFlights.length !== prevDeletedFlCount || mergedMeta.rtdbDeletedFlights.length > 0) {
          tourn.set("meta", mergedMeta);
        }
      }

      // Xóa đích danh flights theo `deleteFlightIds` (không cần gửi cả mảng `flights`)
      if (Array.isArray(body.deleteFlightIds) && body.deleteFlightIds.length > 0) {
        const delFlSet = Object.create(null);
        for (let i = 0; i < body.deleteFlightIds.length; i++) {
          const dfid = String(body.deleteFlightIds[i] || "").trim();
          if (dfid && !lib.isForbiddenObjectKey(dfid)) delFlSet[dfid] = true;
        }
        const deletedFlightSet = Object.create(null);
        if (Array.isArray(mergedMeta.rtdbDeletedFlights)) {
          for (let d = 0; d < mergedMeta.rtdbDeletedFlights.length; d++) {
            const dfid = String(mergedMeta.rtdbDeletedFlights[d] || "").trim();
            if (dfid && !lib.isForbiddenObjectKey(dfid)) deletedFlightSet[dfid] = true;
          }
        }
        const flRows = txApp.findRecordsByFilter("flights", "tournament = {:tid}", "", 500, 0, {
          tid: tid
        });
        let anyDeletedFl = false;
        for (let i = 0; i < flRows.length; i++) {
          const efid = flRows[i].getString("flight_id");
          if (efid && delFlSet[efid]) {
            txApp.delete(flRows[i]);
            deletedFlightSet[efid] = true;
            anyDeletedFl = true;
          }
        }
        if (anyDeletedFl) {
          mergedMeta.rtdbDeletedFlights = Object.keys(deletedFlightSet);
          tourn.set("meta", mergedMeta);
          txApp.save(tourn);
        }
      }

      // Đồng bộ danh sách matches (nếu caller truyền `matches`)
      if (body.matches && typeof body.matches === "object") {
        const mCol = txApp.findCollectionByNameOrId("matches");
        const existingMatches = txApp.findRecordsByFilter("matches", "tournament = {:tid}", "", 500, 0, {
          tid: tid
        });
        const existingMap = Object.create(null);
        for (let i = 0; i < existingMatches.length; i++) {
          const emid = existingMatches[i].getString("match_id");
          if (!emid || lib.isForbiddenObjectKey(emid)) continue;
          existingMap[emid] = existingMatches[i];
        }

        const incomingList = Array.isArray(body.matches) ? body.matches : Object.values(body.matches);
        const keepIds = Object.create(null);
        for (let i = 0; i < incomingList.length; i++) {
          const item = incomingList[i];
          if (!item || typeof item !== "object") continue;
          const mid = String(item.id || item.match_id || "").trim();
          if (!mid || lib.isForbiddenObjectKey(mid)) continue;
          keepIds[mid] = true;

          let rec = existingMap[mid];
          const isExisting = Boolean(rec);
          if (!rec) {
            rec = new Record(mCol);
            rec.set("tournament", tid);
            rec.set("slug", slug);
            rec.set("match_id", mid);
            rec.set("mirroredRev", 0);
          }
          rec.set("order", Number(item.order) || Number(item.matchNumber) || i + 1);
          rec.set("day", Number(item.day) || 1);
          rec.set("matchNumber", Number(item.matchNumber) || i + 1);
          rec.set("format", String(item.format || "Fourball"));
          rec.set("teeTime", String(item.teeTime || ""));
          rec.set("courseCombo", String(item.courseCombo || cleanSettings.courseCombo || "AB"));
          rec.set("startHole", Number(item.startHole) || 1);
          rec.set("startHoleExplicit", Boolean(item.startHoleExplicit));
          rec.set("teamAPlayers", Array.isArray(item.teamAPlayers) ? item.teamAPlayers : []);
          rec.set("teamBPlayers", Array.isArray(item.teamBPlayers) ? item.teamBPlayers : []);
          rec.set("startingUp", Number(item.startingUp) || 0);
          rec.set("locked", Boolean(item.locked));
          rec.set("adminUnlockedOverride", Boolean(item.adminUnlockedOverride));
          const incomingFin = Number(item.finishedAt) > 0 ? Number(item.finishedAt) : 0;
          if (isExisting && preserveScores && !allowClearFinishedAt) {
            rec.set("finishedAt", Math.max(Number(rec.getFloat("finishedAt")) || 0, incomingFin));
          } else {
            rec.set("finishedAt", incomingFin);
          }
          if (!isExisting || !preserveScores) {
            rec.set("holes", lib.sanitizePlainObjectKeys(item.holes));
          }
          rec.set("updatedAt", nowMs);
          rec.set("rev", (rec.getInt("rev") || 0) + 1);
          txApp.save(rec);
          matchCount++;
        }

        const prevDeletedMCount = Array.isArray(mergedMeta.rtdbDeletedMatches)
          ? mergedMeta.rtdbDeletedMatches.length
          : 0;
        const deletedMatchSet = Object.create(null);
        if (Array.isArray(mergedMeta.rtdbDeletedMatches)) {
          for (let d = 0; d < mergedMeta.rtdbDeletedMatches.length; d++) {
            const dmid = String(mergedMeta.rtdbDeletedMatches[d] || "").trim();
            if (dmid && !lib.isForbiddenObjectKey(dmid) && !keepIds[dmid]) {
              deletedMatchSet[dmid] = true;
            }
          }
        }
        if (body.pruneMissing !== false) {
          for (let i = 0; i < existingMatches.length; i++) {
            const em = existingMatches[i];
            const emid = em.getString("match_id");
            if (!keepIds[emid]) {
              txApp.delete(em);
              if (emid && !lib.isForbiddenObjectKey(emid)) {
                deletedMatchSet[emid] = true;
              }
            }
          }
        }
        mergedMeta.rtdbDeletedMatches = Object.keys(deletedMatchSet);
        if (mergedMeta.rtdbDeletedMatches.length !== prevDeletedMCount || mergedMeta.rtdbDeletedMatches.length > 0) {
          tourn.set("meta", mergedMeta);
        }
      }

      // Đồng bộ private_pins & pin_claims có khóa an toàn chống C-03 (không xóa trắng PIN khi vault rỗng)
      const allowClearAllPins = body.allowClearAllPins === true;
      const allowClearAdminPin = allowClearAllPins || body.allowClearAdminPin === true;

      let parsedPinClaims = null;
      let incomingHasAdminClaim = false;
      if (body.pinClaims && typeof body.pinClaims === "object") {
        const entries = Array.isArray(body.pinClaims)
          ? body.pinClaims
          : Object.keys(body.pinClaims).map((h) => Object.assign({ pin_hash: h }, body.pinClaims[h]));
        parsedPinClaims = [];
        const seenHashes = Object.create(null);
        for (let i = 0; i < entries.length; i++) {
          const c = entries[i];
          if (!c || typeof c !== "object") continue;
          const hash = String(c.pin_hash || c.pinHash || "").trim().toLowerCase();
          if (!/^[a-f0-9]{64}$/.test(hash) || seenHashes[hash]) continue;
          seenHashes[hash] = true;
          const nextRole = c.role === "admin" ? "admin" : "caddie";
          const nextEntityType =
            c.entityType === "match" ? "match" : c.entityType === "tournament" ? "tournament" : "flight";
          const nextEntityId = String(c.entityId || "admin");
          if (nextRole === "admin") incomingHasAdminClaim = true;
          parsedPinClaims.push({
            hash: hash,
            role: nextRole,
            entityType: nextEntityType,
            entityId: nextEntityId
          });
        }

        const existingClaimsCheck = txApp.findRecordsByFilter("pin_claims", "slug = {:slug}", "", 1000, 0, {
          slug: slug
        });
        if (existingClaimsCheck.length > 0 && parsedPinClaims.length === 0 && !allowClearAllPins) {
          throw lib.fail(
            409,
            "SAFETY_BLOCK",
            "Chặn bảo vệ: Không cho phép xóa trắng toàn bộ bảng mã PIN hiện có khi không có cờ xác nhận tường minh."
          );
        }
        let oldHasAdminClaim = false;
        for (let i = 0; i < existingClaimsCheck.length; i++) {
          if (existingClaimsCheck[i].getString("role") === "admin") {
            oldHasAdminClaim = true;
            break;
          }
        }
        if (oldHasAdminClaim && !incomingHasAdminClaim && !allowClearAdminPin) {
          throw lib.fail(
            409,
            "SAFETY_BLOCK",
            "Chặn bảo vệ: Dữ liệu đồng bộ thiếu mã PIN Admin hiện có. Vui lòng tải lại trang rồi thử lại."
          );
        }
      }

      // Xóa đích danh matches theo `deleteMatchIds` (không cần gửi cả mảng `matches`)
      if (Array.isArray(body.deleteMatchIds) && body.deleteMatchIds.length > 0) {
        const delMSet = Object.create(null);
        for (let i = 0; i < body.deleteMatchIds.length; i++) {
          const dmid = String(body.deleteMatchIds[i] || "").trim();
          if (dmid && !lib.isForbiddenObjectKey(dmid)) delMSet[dmid] = true;
        }
        const deletedMatchSet = Object.create(null);
        if (Array.isArray(mergedMeta.rtdbDeletedMatches)) {
          for (let d = 0; d < mergedMeta.rtdbDeletedMatches.length; d++) {
            const dmid = String(mergedMeta.rtdbDeletedMatches[d] || "").trim();
            if (dmid && !lib.isForbiddenObjectKey(dmid)) deletedMatchSet[dmid] = true;
          }
        }
        const mRows = txApp.findRecordsByFilter("matches", "tournament = {:tid}", "", 500, 0, {
          tid: tid
        });
        let anyDeletedM = false;
        for (let i = 0; i < mRows.length; i++) {
          const emid = mRows[i].getString("match_id");
          if (emid && delMSet[emid]) {
            txApp.delete(mRows[i]);
            deletedMatchSet[emid] = true;
            anyDeletedM = true;
          }
        }
        if (anyDeletedM) {
          mergedMeta.rtdbDeletedMatches = Object.keys(deletedMatchSet);
          tourn.set("meta", mergedMeta);
          txApp.save(tourn);
        }
      }

      // Đồng bộ private_pins (nếu có)
      if (body.privatePins && typeof body.privatePins === "object") {
        let vaultRec = null;
        try {
          vaultRec = txApp.findFirstRecordByFilter("private_pins", "slug = {:slug}", { slug: slug });
        } catch (_) {
          vaultRec = null;
        }
        const incomingVault = lib.sanitizeNestedPinVault(body.privatePins);
        if (vaultRec) {
          const prevVault = lib.readJsonField(vaultRec, "data", {});
          const prevAdminPin = lib.normalizePinValue(prevVault && prevVault.adminPin, true);
          const nextAdminPin = lib.normalizePinValue(incomingVault && incomingVault.adminPin, true);
          if (prevAdminPin && !nextAdminPin && !allowClearAdminPin) {
            throw lib.fail(
              409,
              "SAFETY_BLOCK",
              "Chặn bảo vệ: Kho mã PIN gửi lên thiếu mã PIN Admin hiện có. Vui lòng tải lại trang rồi thử lại."
            );
          }
        } else {
          const vCol = txApp.findCollectionByNameOrId("private_pins");
          vaultRec = new Record(vCol);
          vaultRec.set("tournament", tid);
          vaultRec.set("slug", slug);
        }
        vaultRec.set("data", incomingVault);
        vaultRec.set("updatedAt", nowMs);
        txApp.save(vaultRec);
      }

      // Đồng bộ pin_claims (nếu có: map { [pinHash]: { role, entityType, entityId } } hoặc mảng)
      let pinClaimCount = 0;
      if (parsedPinClaims !== null) {
        const pcCol = txApp.findCollectionByNameOrId("pin_claims");
        const oldClaims = txApp.findRecordsByFilter("pin_claims", "slug = {:slug}", "", 1000, 0, {
          slug: slug
        });
        for (let i = 0; i < oldClaims.length; i++) {
          txApp.delete(oldClaims[i]);
        }

        const validClaimByHash = {};
        for (let i = 0; i < parsedPinClaims.length; i++) {
          const c = parsedPinClaims[i];
          const rec = new Record(pcCol);
          rec.set("tournament", tid);
          rec.set("slug", slug);
          rec.set("pin_hash", c.hash);
          rec.set("role", c.role);
          rec.set("entityType", c.entityType);
          rec.set("entityId", c.entityId);
          rec.set("updatedAt", nowMs);
          txApp.save(rec);
          validClaimByHash[c.hash] = {
            role: c.role,
            entityType: c.entityType,
            entityId: c.entityId
          };
          pinClaimCount++;
        }

        // Thu hồi tức thì các phiên auth `caddies` có PIN bị đổi/xóa để không vượt rule REST trực tiếp
        const oldCaddies = txApp.findRecordsByFilter("caddies", "slug = {:slug}", "", 1000, 0, {
          slug: slug
        });
        for (let i = 0; i < oldCaddies.length; i++) {
          const cadRec = oldCaddies[i];
          const cadHash = cadRec.getString("pin_hash");
          const nextClaim = validClaimByHash[cadHash];
          if (
            !nextClaim ||
            cadRec.getString("role") !== nextClaim.role ||
            cadRec.getString("entityType") !== nextClaim.entityType ||
            cadRec.getString("entityId") !== nextClaim.entityId
          ) {
            txApp.delete(cadRec);
          }
        }
      }

      if (
        parsedPinClaims !== null ||
        (body.privatePins && typeof body.privatePins === "object") ||
        Array.isArray(mergedMeta.rtdbDeletedFlights) ||
        Array.isArray(mergedMeta.rtdbDeletedMatches)
      ) {
        if (parsedPinClaims !== null || (body.privatePins && typeof body.privatePins === "object")) {
          if ((Number(tourn.getInt("mirroredRev")) || 0) > 0) {
            mergedMeta.rtdbEverMirrored = true;
          }
          tourn.set("mirroredRev", 0);
        }
        tourn.set("meta", mergedMeta);
        txApp.save(tourn);
      }

      result = {
        ok: true,
        pbId: tid,
        slug: slug,
        rev: nextTournRev,
        flightCount: flightCount,
        matchCount: matchCount,
        pinClaimCount: pinClaimCount,
        updatedAt: nowMs
      };
    });

    return e.json(200, result);
  },
  $apis.requireAuth()
);

/**
 * Cập nhật nguyên tử metadata của 1 hoặc nhiều Flight/Match mà TUYỆT ĐỐI KHÔNG ghi đè
 * điểm live (`scores` / `holes`) của Caddie và KHÔNG chạm vào `pin_claims` / `caddies` (C-01, C-03).
 */
routerAdd(
  "POST",
  "/api/dgl/admin/entity-meta",
  (e) => {
    const lib = require(`${__hooks}/dgl_lib.js`);
    const body = e.requestInfo().body || {};
    const slug = lib.sanitizeSlug(body.slug);

    if (!slug) {
      throw lib.fail(400, "INVALID_SLUG", "Thiếu slug giải đấu.");
    }

    const rawOps = Array.isArray(body.entities) ? body.entities : [body];
    if (rawOps.length === 0 || rawOps.length > 500) {
      throw lib.fail(400, "VALIDATION", "Danh sách thực thể cập nhật metadata không hợp lệ.");
    }

    const ALLOWED_PLAYER_PATCH_KEYS = [
      "name",
      "vga",
      "club",
      "hdc",
      "divisionId",
      "teamDivision",
      "excluded",
      "paperVerifiedAt"
    ];

    const sanitizePlayerList = (rawPlayers, prevPaperMap, preservePaperVerified) => {
      if (!Array.isArray(rawPlayers)) return [];
      const out = [];
      for (let i = 0; i < rawPlayers.length; i++) {
        const p = rawPlayers[i];
        if (!p || typeof p !== "object" || Array.isArray(p)) continue;
        const cleanP = lib.sanitizePlainObjectKeys(p, { skipKeys: ["pin", "pinHash"] });
        const pid = String(cleanP.id || `p${i + 1}`).trim();
        if (!pid || lib.isForbiddenObjectKey(pid)) continue;
        const plainP = Object.assign({}, cleanP, { id: pid });
        if (
          preservePaperVerified &&
          prevPaperMap &&
          prevPaperMap[pid] > 0 &&
          (Number(plainP.paperVerifiedAt) || 0) <= 0
        ) {
          plainP.paperVerifiedAt = prevPaperMap[pid];
        }
        out.push(plainP);
      }
      return out;
    };

    const nowMs = Date.now();
    let result = null;

    $app.runInTransaction((txApp) => {
      const actor = lib.resolveActor(txApp, e.auth, slug);
      if (!actor.isAdmin) {
        throw lib.fail(403, "PERMISSION_DENIED", "Chỉ Admin mới có quyền cập nhật thông tin nhóm/trận.");
      }

      const tourn = lib.findTournamentBySlug(txApp, slug);
      if (!tourn) {
        throw lib.fail(404, "TOURNAMENT_NOT_FOUND", "Không tìm thấy giải đấu.");
      }

      const tournSettings = lib.readJsonField(tourn, "settings", {});
      const resultStatus = String(tournSettings.resultStatus || "LIVE").trim().toUpperCase();
      const isLockCleanupOnlyOp = (op) => {
        if (!op || typeof op !== "object") return false;
        const act = String(op.action || "patch").trim().toLowerCase();
        if (act !== "patch") return false;
        if (op.playerPatches || op.scorePlayerPatches || op.clearFinishedAt || op.nextFinishedAt) {
          return false;
        }
        const metaObj = op.meta;
        if (!metaObj || typeof metaObj !== "object" || Array.isArray(metaObj)) return false;
        const mKeys = Object.keys(metaObj);
        if (mKeys.length === 0) return false;
        for (let k = 0; k < mKeys.length; k++) {
          if (mKeys[k] !== "adminUnlockedOverride" && mKeys[k] !== "locked") return false;
        }
        return true;
      };
      const isAllLockCleanupOnly = rawOps.every(isLockCleanupOnlyOp);
      if (resultStatus === "ARCHIVED" && !(body.allowInArchived === true && isAllLockCleanupOnly)) {
        throw lib.fail(403, "TOURNAMENT_ARCHIVED", "Giải đấu đã đóng và lưu trữ (ARCHIVED) — chỉ đọc.");
      }
      if (resultStatus === "OFFICIAL" && !isAllLockCleanupOnly) {
        throw lib.fail(
          403,
          "RESULT_OFFICIAL_LOCKED",
          "Kết quả đã chốt CHÍNH THỨC (OFFICIAL) — chỉ Admin có quyền mở khóa trạng thái trước khi chỉnh sửa."
        );
      }

      const tid = tourn.id;
      const updatedEntities = [];
      const tournMeta = lib.sanitizePlainObjectKeys(lib.readJsonField(tourn, "meta", {}));
      const deletedFlightSet = Object.create(null);
      const deletedMatchSet = Object.create(null);
      if (Array.isArray(tournMeta.rtdbDeletedFlights)) {
        for (let i = 0; i < tournMeta.rtdbDeletedFlights.length; i++) {
          const df = String(tournMeta.rtdbDeletedFlights[i] || "").trim();
          if (df && !lib.isForbiddenObjectKey(df)) deletedFlightSet[df] = true;
        }
      }
      if (Array.isArray(tournMeta.rtdbDeletedMatches)) {
        for (let i = 0; i < tournMeta.rtdbDeletedMatches.length; i++) {
          const dm = String(tournMeta.rtdbDeletedMatches[i] || "").trim();
          if (dm && !lib.isForbiddenObjectKey(dm)) deletedMatchSet[dm] = true;
        }
      }
      let touchedMetaDeleteList = false;

      for (let idx = 0; idx < rawOps.length; idx++) {
        const op = rawOps[idx];
        if (!op || typeof op !== "object") {
          throw lib.fail(400, "VALIDATION", "Dữ liệu thao tác entity-meta không hợp lệ.");
        }
        const entityType = String(op.entityType || "").trim().toLowerCase();
        if (entityType !== "flight" && entityType !== "match") {
          throw lib.fail(400, "VALIDATION", "entityType phải là 'flight' hoặc 'match'.");
        }
        const entityId = String(op.entityId || "").trim();
        if (!entityId || lib.isForbiddenObjectKey(entityId)) {
          throw lib.fail(400, "VALIDATION", "Thiếu hoặc sai entityId.");
        }
        const action = String(op.action || "patch").trim().toLowerCase();
        if (action !== "upsert" && action !== "patch" && action !== "delete") {
          throw lib.fail(400, "VALIDATION", "action không hợp lệ (chỉ nhận upsert, patch, delete).");
        }

        if (action === "delete") {
          const rec = lib.findEntityRecord(txApp, entityType, tid, entityId);
          if (rec) {
            txApp.delete(rec);
          }
          if (entityType === "match") {
            deletedMatchSet[entityId] = true;
          } else {
            deletedFlightSet[entityId] = true;
          }
          touchedMetaDeleteList = true;
          updatedEntities.push({
            entityType: entityType,
            entityId: entityId,
            deleted: true,
            updatedAt: nowMs
          });
          continue;
        }

        if (entityType === "match" && deletedMatchSet[entityId]) {
          delete deletedMatchSet[entityId];
          touchedMetaDeleteList = true;
        } else if (entityType === "flight" && deletedFlightSet[entityId]) {
          delete deletedFlightSet[entityId];
          touchedMetaDeleteList = true;
        }

        const meta = op.meta && typeof op.meta === "object" && !Array.isArray(op.meta) ? op.meta : null;

        if (entityType === "flight") {
          let rec = lib.findEntityRecord(txApp, "flight", tid, entityId);
          const isNew = !rec;
          if (isNew) {
            if (action !== "upsert" && !meta) {
              throw lib.fail(404, "ENTITY_NOT_FOUND", `Không tìm thấy Flight: ${entityId}`);
            }
            const flCol = txApp.findCollectionByNameOrId("flights");
            rec = new Record(flCol);
            rec.set("tournament", tid);
            rec.set("slug", slug);
            rec.set("flight_id", entityId);
            rec.set("mirroredRev", 0);
            rec.set("order", 1);
            rec.set("day", 1);
            rec.set("flightNumber", 1);
            rec.set("flightName", entityId);
            rec.set("teeTime", "");
            rec.set("courseCombo", String(tournSettings.courseCombo || "AB"));
            rec.set("startHole", 1);
            rec.set("startHoleExplicit", false);
            rec.set("locked", false);
            rec.set("adminUnlockedOverride", false);
            rec.set("finishedAt", 0);
            rec.set("players", []);
            rec.set("scores", {});
          }

          let activePlayers = lib.readJsonField(rec, "players", []);
          const prevPaperMap = Object.create(null);
          if (Array.isArray(activePlayers)) {
            for (let pIdx = 0; pIdx < activePlayers.length; pIdx++) {
              const ep = activePlayers[pIdx];
              if (ep && ep.id && Number(ep.paperVerifiedAt) > 0) {
                prevPaperMap[String(ep.id)] = Math.round(Number(ep.paperVerifiedAt));
              }
            }
          }

          if (meta) {
            if (meta.order !== undefined) rec.set("order", Number(meta.order) || 1);
            if (meta.day !== undefined) rec.set("day", Number(meta.day) || 1);
            if (meta.flightNumber !== undefined) rec.set("flightNumber", Number(meta.flightNumber) || 1);
            if (meta.flightName !== undefined) rec.set("flightName", String(meta.flightName || entityId));
            if (meta.teeTime !== undefined) rec.set("teeTime", String(meta.teeTime || ""));
            if (meta.courseCombo !== undefined) {
              rec.set("courseCombo", String(meta.courseCombo || tournSettings.courseCombo || "AB"));
            }
            if (meta.startHole !== undefined) {
              rec.set("startHole", lib.clampHoleNumber(meta.startHole) || 1);
            }
            if (meta.startHoleExplicit !== undefined) {
              rec.set("startHoleExplicit", Boolean(meta.startHoleExplicit));
            }
            if (meta.locked !== undefined) rec.set("locked", Boolean(meta.locked));
            if (meta.adminUnlockedOverride !== undefined) {
              rec.set("adminUnlockedOverride", Boolean(meta.adminUnlockedOverride));
            }
            if (meta.finishedAt !== undefined) {
              rec.set("finishedAt", Number(meta.finishedAt) > 0 ? Number(meta.finishedAt) : 0);
            }
            if (Array.isArray(meta.players)) {
              activePlayers = sanitizePlayerList(
                meta.players,
                prevPaperMap,
                op.preservePaperVerified !== false
              );
              rec.set("players", activePlayers);
            }
          }

          if (op.playerPatches && typeof op.playerPatches === "object" && !Array.isArray(op.playerPatches)) {
            const safePatches = lib.sanitizePlainObjectKeys(op.playerPatches);
            const curList = Array.isArray(activePlayers) ? activePlayers : [];
            const nextPlayers = [];
            for (let pIdx = 0; pIdx < curList.length; pIdx++) {
              const curP = curList[pIdx];
              if (!curP || typeof curP !== "object") continue;
              const pid = String(curP.id || "").trim();
              const patchForPlayer = pid ? safePatches[pid] : null;
              if (!patchForPlayer || typeof patchForPlayer !== "object" || Array.isArray(patchForPlayer)) {
                nextPlayers.push(curP);
                continue;
              }
              const copyP = Object.assign({}, curP);
              for (let kIdx = 0; kIdx < ALLOWED_PLAYER_PATCH_KEYS.length; kIdx++) {
                const field = ALLOWED_PLAYER_PATCH_KEYS[kIdx];
                if (Object.prototype.hasOwnProperty.call(patchForPlayer, field)) {
                  if (field === "paperVerifiedAt") {
                    const num = Number(patchForPlayer.paperVerifiedAt);
                    copyP.paperVerifiedAt = !isNaN(num) && num > 0 ? Math.round(num) : 0;
                  } else if (field === "hdc") {
                    copyP.hdc = Math.round(Number(patchForPlayer.hdc) || 0);
                  } else if (field === "excluded") {
                    copyP.excluded = Boolean(patchForPlayer.excluded === true);
                  } else {
                    copyP[field] = String(patchForPlayer[field] == null ? "" : patchForPlayer[field]).trim();
                  }
                }
              }
              nextPlayers.push(copyP);
            }
            activePlayers = nextPlayers;
            rec.set("players", activePlayers);
          }

          // Chỉ dùng khi swapFlightPlayers chuyển điểm của đúng golfer được đổi nhóm (giữ nguyên điểm các golfer còn lại!)
          if (
            op.scorePlayerPatches &&
            typeof op.scorePlayerPatches === "object" &&
            !Array.isArray(op.scorePlayerPatches)
          ) {
            const curScores = lib.sanitizeNestedScoreMap(lib.readJsonField(rec, "scores", {}));
            const pKeys = Object.keys(op.scorePlayerPatches);
            for (let sIdx = 0; sIdx < pKeys.length; sIdx++) {
              const pid = String(pKeys[sIdx] || "").trim();
              if (!pid || lib.isForbiddenObjectKey(pid)) continue;
              const holeMap = op.scorePlayerPatches[pid];
              if (holeMap === null) {
                delete curScores[pid];
              } else if (holeMap && typeof holeMap === "object" && !Array.isArray(holeMap)) {
                const cleanHoles = {};
                const hKeys = Object.keys(holeMap);
                let validCount = 0;
                for (let hIdx = 0; hIdx < hKeys.length; hIdx++) {
                  const hNum = lib.clampHoleNumber(hKeys[hIdx]);
                  if (hNum === null) continue;
                  const strokes = parseInt(String(holeMap[hKeys[hIdx]]), 10);
                  if (!isNaN(strokes) && strokes >= 1 && strokes <= 25) {
                    cleanHoles[String(hNum)] = strokes;
                    validCount++;
                  }
                }
                if (validCount > 0) {
                  curScores[pid] = cleanHoles;
                } else {
                  delete curScores[pid];
                }
              }
            }
            const plainScores = {};
            const outPids = Object.keys(curScores);
            for (let oIdx = 0; oIdx < outPids.length; oIdx++) {
              plainScores[outPids[oIdx]] = curScores[outPids[oIdx]];
            }
            rec.set("scores", plainScores);
          }

          if (op.clearFinishedAt === true) {
            rec.set("finishedAt", 0);
          } else if (Object.prototype.hasOwnProperty.call(op, "nextFinishedAt")) {
            const nf = Number(op.nextFinishedAt);
            rec.set("finishedAt", !isNaN(nf) && nf > 0 ? nf : 0);
          }

          const nextRev = (rec.getInt("rev") || 0) + 1;
          rec.set("rev", nextRev);
          rec.set("updatedAt", nowMs);
          txApp.save(rec);

          updatedEntities.push({
            entityType: "flight",
            entityId: entityId,
            deleted: false,
            pbId: rec.id,
            rev: nextRev,
            updatedAt: nowMs,
            entity: lib.serializeFlightRecord(rec)
          });
        } else {
          // entityType === "match"
          let rec = lib.findEntityRecord(txApp, "match", tid, entityId);
          const isNew = !rec;
          if (isNew) {
            if (action !== "upsert" && !meta) {
              throw lib.fail(404, "ENTITY_NOT_FOUND", `Không tìm thấy trận đấu: ${entityId}`);
            }
            const mCol = txApp.findCollectionByNameOrId("matches");
            rec = new Record(mCol);
            rec.set("tournament", tid);
            rec.set("slug", slug);
            rec.set("match_id", entityId);
            rec.set("mirroredRev", 0);
            rec.set("order", 1);
            rec.set("day", 1);
            rec.set("matchNumber", 1);
            rec.set("format", "Fourball");
            rec.set("teeTime", "");
            rec.set("courseCombo", String(tournSettings.courseCombo || "AB"));
            rec.set("startHole", 1);
            rec.set("startHoleExplicit", false);
            rec.set("teamAPlayers", []);
            rec.set("teamBPlayers", []);
            rec.set("startingUp", 0);
            rec.set("locked", false);
            rec.set("adminUnlockedOverride", false);
            rec.set("finishedAt", 0);
            rec.set("holes", {});
          }

          if (meta) {
            if (meta.order !== undefined) rec.set("order", Number(meta.order) || 1);
            if (meta.day !== undefined) rec.set("day", Number(meta.day) || 1);
            if (meta.matchNumber !== undefined) rec.set("matchNumber", Number(meta.matchNumber) || 1);
            if (meta.format !== undefined) rec.set("format", String(meta.format || "Fourball"));
            if (meta.teeTime !== undefined) rec.set("teeTime", String(meta.teeTime || ""));
            if (meta.courseCombo !== undefined) {
              rec.set("courseCombo", String(meta.courseCombo || tournSettings.courseCombo || "AB"));
            }
            if (meta.startHole !== undefined) {
              rec.set("startHole", lib.clampHoleNumber(meta.startHole) || 1);
            }
            if (meta.startHoleExplicit !== undefined) {
              rec.set("startHoleExplicit", Boolean(meta.startHoleExplicit));
            }
            if (Array.isArray(meta.teamAPlayers)) {
              rec.set(
                "teamAPlayers",
                meta.teamAPlayers
                  .filter((p) => p && typeof p === "object" && !Array.isArray(p))
                  .map((p) => Object.assign({}, lib.sanitizePlainObjectKeys(p, { skipKeys: ["pin", "pinHash"] })))
              );
            }
            if (Array.isArray(meta.teamBPlayers)) {
              rec.set(
                "teamBPlayers",
                meta.teamBPlayers
                  .filter((p) => p && typeof p === "object" && !Array.isArray(p))
                  .map((p) => Object.assign({}, lib.sanitizePlainObjectKeys(p, { skipKeys: ["pin", "pinHash"] })))
              );
            }
            if (meta.startingUp !== undefined) rec.set("startingUp", Number(meta.startingUp) || 0);
            if (meta.locked !== undefined) rec.set("locked", Boolean(meta.locked));
            if (meta.adminUnlockedOverride !== undefined) {
              rec.set("adminUnlockedOverride", Boolean(meta.adminUnlockedOverride));
            }
            if (meta.finishedAt !== undefined) {
              rec.set("finishedAt", Number(meta.finishedAt) > 0 ? Number(meta.finishedAt) : 0);
            }
          }

          if (op.clearFinishedAt === true) {
            rec.set("finishedAt", 0);
          } else if (Object.prototype.hasOwnProperty.call(op, "nextFinishedAt")) {
            const nf = Number(op.nextFinishedAt);
            rec.set("finishedAt", !isNaN(nf) && nf > 0 ? nf : 0);
          }

          const nextRev = (rec.getInt("rev") || 0) + 1;
          rec.set("rev", nextRev);
          rec.set("updatedAt", nowMs);
          txApp.save(rec);

          updatedEntities.push({
            entityType: "match",
            entityId: entityId,
            deleted: false,
            pbId: rec.id,
            rev: nextRev,
            updatedAt: nowMs,
            entity: lib.serializeMatchRecord(rec)
          });
        }
      }

      if (touchedMetaDeleteList) {
        tournMeta.rtdbDeletedFlights = Object.keys(deletedFlightSet);
        tournMeta.rtdbDeletedMatches = Object.keys(deletedMatchSet);
        tourn.set("meta", tournMeta);
        tourn.set("updatedAt", nowMs);
        tourn.set("rev", (tourn.getInt("rev") || 0) + 1);
        txApp.save(tourn);
      }

      result = {
        ok: true,
        pbId: tid,
        slug: slug,
        updatedAt: nowMs,
        entities: updatedEntities
      };
    });

    return e.json(200, result);
  },
  $apis.requireAuth()
);

/**
 * Cập nhật cục bộ mã PIN của từng Flight/Match/Admin trong transaction trên SQLite mà không cần
 * client phải gửi lại toàn bộ bảng `pin_claims` (triệt tiêu hoàn toàn nguy cơ C-03 khi mạng chập chờn).
 */
routerAdd(
  "POST",
  "/api/dgl/admin/entity-pins",
  (e) => {
    const lib = require(`${__hooks}/dgl_lib.js`);
    const body = e.requestInfo().body || {};
    const slug = lib.sanitizeSlug(body.slug);

    if (!slug) {
      throw lib.fail(400, "INVALID_SLUG", "Thiếu slug giải đấu.");
    }

    const nowMs = Date.now();
    let result = null;

    $app.runInTransaction((txApp) => {
      const actor = lib.resolveActor(txApp, e.auth, slug);
      if (!actor.isAdmin) {
        throw lib.fail(403, "PERMISSION_DENIED", "Chỉ Admin mới có quyền cập nhật mã PIN giải đấu.");
      }

      const tourn = lib.findTournamentBySlug(txApp, slug);
      if (!tourn) {
        throw lib.fail(404, "TOURNAMENT_NOT_FOUND", "Không tìm thấy giải đấu.");
      }
      const pinTournSettings = lib.readJsonField(tourn, "settings", {});
      const pinResultStatus = String(pinTournSettings.resultStatus || "LIVE").trim().toUpperCase();
      if (pinResultStatus === "ARCHIVED") {
        throw lib.fail(403, "TOURNAMENT_ARCHIVED", "Giải đấu đã đóng và lưu trữ (ARCHIVED) — chỉ đọc.");
      }
      const tid = tourn.id;

      let vaultRec = null;
      try {
        vaultRec = txApp.findFirstRecordByFilter("private_pins", "slug = {:slug}", { slug: slug });
      } catch (_) {
        vaultRec = null;
      }
      if (!vaultRec) {
        const vCol = txApp.findCollectionByNameOrId("private_pins");
        vaultRec = new Record(vCol);
        vaultRec.set("tournament", tid);
        vaultRec.set("slug", slug);
      }

      const prevData = lib.sanitizeNestedPinVault(lib.readJsonField(vaultRec, "data", {}));
      const flightPins = Object.assign({}, prevData.flightPins || {});
      const matchPins = Object.assign({}, prevData.matchPins || {});
      let adminPin = lib.normalizePinValue(prevData.adminPin, true);

      const pcCol = txApp.findCollectionByNameOrId("pin_claims");
      const pendingOps = [];
      let touchedAdminPin = false;

      const queueClaimOp = (role, entityType, entityId, cleanPinVal) => {
        const newHash = cleanPinVal ? lib.computePinHash(slug, cleanPinVal) : "";
        pendingOps.push({
          role: role,
          entityType: entityType,
          entityId: entityId,
          newHash: newHash
        });
      };

      if (Object.prototype.hasOwnProperty.call(body, "adminPin")) {
        const nextAdminPin =
          body.adminPin === null ? "" : lib.normalizePinValue(body.adminPin, true);
        if (!nextAdminPin && adminPin && body.allowClearAdminPin !== true) {
          throw lib.fail(409, "SAFETY_BLOCK", "Không cho phép xóa trắng mã PIN Admin khi không có cờ xác nhận.");
        }
        adminPin = nextAdminPin;
        touchedAdminPin = true;
        queueClaimOp("admin", "tournament", "admin", adminPin);
      }

      if (body.flightPins && typeof body.flightPins === "object" && !Array.isArray(body.flightPins)) {
        const fKeys = Object.keys(body.flightPins);
        for (let i = 0; i < fKeys.length; i++) {
          const fid = String(fKeys[i] || "").trim();
          if (!fid || lib.isForbiddenObjectKey(fid)) continue;
          const rawP = body.flightPins[fid];
          const cleanP = rawP === null ? "" : lib.normalizePinValue(rawP, false);
          if (cleanP) flightPins[fid] = cleanP;
          else delete flightPins[fid];
          queueClaimOp("caddie", "flight", fid, cleanP);
        }
      }

      if (body.matchPins && typeof body.matchPins === "object" && !Array.isArray(body.matchPins)) {
        const mKeys = Object.keys(body.matchPins);
        for (let i = 0; i < mKeys.length; i++) {
          const mid = String(mKeys[i] || "").trim();
          if (!mid || lib.isForbiddenObjectKey(mid)) continue;
          const rawP = body.matchPins[mid];
          const cleanP = rawP === null ? "" : lib.normalizePinValue(rawP, false);
          if (cleanP) matchPins[mid] = cleanP;
          else delete matchPins[mid];
          queueClaimOp("caddie", "match", mid, cleanP);
        }
      }

      // 1. Kiểm tra trùng mã PIN ngay bên trong cùng 1 batch trước
      const batchSeenHashes = Object.create(null);
      for (let i = 0; i < pendingOps.length; i++) {
        const op = pendingOps[i];
        if (!op.newHash) continue;
        const targetKey = `${op.role}:${op.entityType}:${op.entityId}`;
        if (batchSeenHashes[op.newHash] && batchSeenHashes[op.newHash] !== targetKey) {
          throw lib.fail(409, "PIN_CONFLICT", "Mã PIN vừa nhập bị trùng giữa 2 nhóm/trận trong cùng danh sách.");
        }
        batchSeenHashes[op.newHash] = targetKey;
      }

      // 2. Xóa các claim cũ của các thực thể trong batch trước (cho phép đổi chéo PIN A <-> B trong cùng batch!)
      const revokeCaddieAuthByHash = (oldHash) => {
        if (!oldHash) return;
        let cadRows = [];
        try {
          cadRows = txApp.findRecordsByFilter(
            "caddies",
            "slug = {:slug} && pin_hash = {:hash}",
            "",
            50,
            0,
            { slug: slug, hash: oldHash }
          );
        } catch (_) {
          cadRows = [];
        }
        for (let i = 0; i < cadRows.length; i++) {
          txApp.delete(cadRows[i]);
        }
      };

      for (let i = 0; i < pendingOps.length; i++) {
        const op = pendingOps[i];
        let oldClaims = [];
        try {
          oldClaims = txApp.findRecordsByFilter(
            "pin_claims",
            "slug = {:slug} && role = {:role} && entityType = {:etype} && entityId = {:eid}",
            "",
            50,
            0,
            { slug: slug, role: op.role, etype: op.entityType, eid: op.entityId }
          );
        } catch (_) {
          oldClaims = [];
        }
        op.alreadySameHash = false;
        for (let k = 0; k < oldClaims.length; k++) {
          const oc = oldClaims[k];
          const oldHash = oc.getString("pin_hash");
          if (op.newHash && oldHash === op.newHash && !op.alreadySameHash) {
            oc.set("updatedAt", nowMs);
            txApp.save(oc);
            op.alreadySameHash = true;
          } else {
            txApp.delete(oc);
            revokeCaddieAuthByHash(oldHash);
          }
        }
      }

      // 3. Đối chiếu xung đột với các thực thể còn lại trong DB rồi ghi claim mới
      let changedCount = 0;
      for (let i = 0; i < pendingOps.length; i++) {
        const op = pendingOps[i];
        if (op.newHash && !op.alreadySameHash) {
          let conflict = null;
          try {
            conflict = txApp.findFirstRecordByFilter(
              "pin_claims",
              "slug = {:slug} && pin_hash = {:hash}",
              { slug: slug, hash: op.newHash }
            );
          } catch (_) {
            conflict = null;
          }
          if (
            conflict &&
            (conflict.getString("role") !== op.role ||
              conflict.getString("entityType") !== op.entityType ||
              conflict.getString("entityId") !== op.entityId)
          ) {
            throw lib.fail(409, "PIN_CONFLICT", "Mã PIN vừa nhập bị trùng với nhóm/trận hoặc Admin khác trong giải.");
          }

          const rec = new Record(pcCol);
          rec.set("tournament", tid);
          rec.set("slug", slug);
          rec.set("pin_hash", op.newHash);
          rec.set("role", op.role);
          rec.set("entityType", op.entityType);
          rec.set("entityId", op.entityId);
          rec.set("updatedAt", nowMs);
          txApp.save(rec);
        }
        changedCount++;
      }

      if (touchedAdminPin) {
        const curSettings = lib.sanitizeSettingsForPublic(lib.readJsonField(tourn, "settings", {}));
        curSettings.hasAdminPin = Boolean(adminPin);
        tourn.set("settings", curSettings);
        tourn.set("updatedAt", nowMs);
        tourn.set("rev", (tourn.getInt("rev") || 0) + 1);
      }
      if (changedCount > 0) {
        if ((tourn.getInt("rev") || 0) <= 0) {
          tourn.set("rev", 1);
        }
        if ((Number(tourn.getInt("mirroredRev")) || 0) > 0) {
          const pinTournMeta = lib.sanitizePlainObjectKeys(lib.readJsonField(tourn, "meta", {}));
          pinTournMeta.rtdbEverMirrored = true;
          tourn.set("meta", pinTournMeta);
        }
        tourn.set("mirroredRev", 0);
        txApp.save(tourn);
      }

      vaultRec.set("data", {
        adminPin: adminPin,
        flightPins: flightPins,
        matchPins: matchPins,
        updatedAt: nowMs
      });
      vaultRec.set("updatedAt", nowMs);
      txApp.save(vaultRec);

      result = {
        ok: true,
        pbId: tid,
        slug: slug,
        changedCount: changedCount,
        updatedAt: nowMs
      };
    });

    return e.json(200, result);
  },
  $apis.requireAuth()
);

routerAdd(
  "GET",
  "/api/dgl/admin/firebase-inspect",
  (e) => {
    const lib = require(`${__hooks}/dgl_lib.js`);
    if (!lib.isSystemAdminAuthRecord(e.auth)) {
      throw lib.fail(403, "PERMISSION_DENIED", "Chỉ Admin hệ thống mới được quét dữ liệu Firebase RTDB.");
    }

    const env = lib.readRtdbPurgeEnv(typeof $os !== "undefined" ? $os : null);
    if (!env.rtdbUrl || !env.rtdbSecret) {
      return e.json(200, {
        ok: true,
        configuredOnVps: false,
        rtdbSlugs: [],
        activeLiveSlugs: [],
        pausedLiveSlugs: [],
        inactiveOrOrphanSlugs: [],
        activeBranches: [],
        protectedBranches: ["system_admins"],
        checkedAt: Date.now()
      });
    }

    const authQs = `auth=${encodeURIComponent(env.rtdbSecret)}&shallow=true`;
    const rootRes = $http.send({
      url: `${env.rtdbUrl}/${env.rtdbPath}.json?${authQs}`,
      method: "GET",
      timeout: 15
    });
    if (rootRes.statusCode < 200 || rootRes.statusCode >= 300) {
      throw lib.fail(502, "RTDB_INSPECT_FAILED", `Không đọc được danh sách nhánh Firebase RTDB (HTTP ${rootRes.statusCode}).`);
    }

    const rootShallow = lib.parseHttpJsonBody(rootRes);
    const rootKeys =
      rootShallow && typeof rootShallow === "object" && !Array.isArray(rootShallow)
        ? Object.keys(rootShallow)
        : [];
    const activeBranches = [];
    const rootHasBranch = Object.create(null);
    for (let i = 0; i < rootKeys.length; i++) {
      const k = rootKeys[i];
      if (!k || lib.isForbiddenObjectKey(k) || k === "system_admins") continue;
      rootHasBranch[k] = true;
      if (lib.RTDB_PURGE_SLUG_BRANCHES.indexOf(k) !== -1 || k === "system_config") {
        activeBranches.push(k);
      }
    }

    const rtdbSlugSet = Object.create(null);
    for (let b = 0; b < lib.RTDB_PURGE_SLUG_BRANCHES.length; b++) {
      const br = lib.RTDB_PURGE_SLUG_BRANCHES[b];
      if (!rootHasBranch[br]) continue;
      try {
        const brRes = $http.send({
          url: `${env.rtdbUrl}/${env.rtdbPath}/${br}.json?${authQs}`,
          method: "GET",
          timeout: 10
        });
        if (brRes.statusCode < 200 || brRes.statusCode >= 300) continue;
        const brShallow = lib.parseHttpJsonBody(brRes);
        if (!brShallow || typeof brShallow !== "object" || Array.isArray(brShallow)) continue;
        const keys = Object.keys(brShallow);
        for (let i = 0; i < keys.length; i++) {
          const rawKey = keys[i];
          if (!rawKey || lib.isForbiddenObjectKey(rawKey)) continue;
          rtdbSlugSet[rawKey] = true;
        }
      } catch (_) {}
    }

    const pbRecords = lib.findAllTournaments($app);
    const activeLiveMap = Object.create(null);
    const pausedLiveMap = Object.create(null);
    for (let i = 0; i < pbRecords.length; i++) {
      const rec = pbRecords[i];
      const slug = lib.sanitizeSlug(rec.getString("slug"));
      if (!slug || lib.isForbiddenObjectKey(slug)) continue;
      const settings = lib.readJsonField(rec, "settings", {});
      if (!lib.isMirrorEligibleStatus(settings)) continue;
      if (lib.isTournamentMirrorPaused(rec, settings)) {
        pausedLiveMap[slug] = true;
      } else {
        activeLiveMap[slug] = true;
      }
    }

    const rtdbSlugs = Object.keys(rtdbSlugSet);
    const inactiveOrOrphanSlugs = [];
    for (let i = 0; i < rtdbSlugs.length; i++) {
      const rawKey = rtdbSlugs[i];
      const cleanKey = lib.sanitizeSlug(rawKey);
      if (!activeLiveMap[rawKey] && (!cleanKey || !activeLiveMap[cleanKey])) {
        inactiveOrOrphanSlugs.push(rawKey);
      }
    }

    return e.json(200, {
      ok: true,
      configuredOnVps: true,
      rtdbSlugs: rtdbSlugs,
      activeLiveSlugs: Object.keys(activeLiveMap),
      pausedLiveSlugs: Object.keys(pausedLiveMap),
      inactiveOrOrphanSlugs: inactiveOrOrphanSlugs,
      activeBranches: activeBranches,
      protectedBranches: ["system_admins"],
      checkedAt: Date.now()
    });
  },
  $apis.requireAuth()
);

routerAdd(
  "POST",
  "/api/dgl/admin/firebase-purge",
  (e) => {
    const lib = require(`${__hooks}/dgl_lib.js`);
    if (!lib.isSystemAdminAuthRecord(e.auth)) {
      throw lib.fail(403, "PERMISSION_DENIED", "Chỉ Admin hệ thống mới có quyền xóa dữ liệu Firebase RTDB.");
    }

    const body = e.requestInfo().body || {};
    const confirmToken = String(body.confirmToken || "").trim().toUpperCase();
    if (confirmToken !== "XOA FIREBASE") {
      throw lib.fail(400, "INVALID_CONFIRM_TOKEN", "Vui lòng nhập chính xác cụm từ xác nhận: XOA FIREBASE.");
    }

    const mode = String(body.mode || "inactive_only").trim().toLowerCase();
    if (mode !== "inactive_only" && mode !== "all") {
      throw lib.fail(400, "INVALID_MODE", "Chế độ xóa không hợp lệ (chỉ hỗ trợ inactive_only hoặc all).");
    }

    const env = lib.readRtdbPurgeEnv(typeof $os !== "undefined" ? $os : null);
    if (!env.rtdbUrl || !env.rtdbSecret) {
      return e.json(200, {
        ok: true,
        configuredOnVps: false,
        mode: mode,
        keptBranches: ["system_admins"]
      });
    }

    const nowMs = Date.now();
    const lastPurgeAt = lib.readLastFirebasePurgeAt($app);
    if (
      lastPurgeAt > 0 &&
      nowMs >= lastPurgeAt &&
      nowMs - lastPurgeAt < lib.FIREBASE_PURGE_COOLDOWN_MS
    ) {
      throw lib.fail(
        429,
        "RATE_LIMITED",
        "Vui lòng đợi tối thiểu 5 giây trước khi thực hiện lệnh xóa Firebase RTDB tiếp theo."
      );
    }

    const rootEndpoint = `${env.rtdbUrl}/${env.rtdbPath}.json?auth=${encodeURIComponent(env.rtdbSecret)}`;

    if (mode === "all") {
      // Tăng epoch ngay trước khi xóa để mọi cron dgl_mirror_rtdb đang chạy song song tự hủy PATCH cũ
      lib.bumpFirebasePurgeEpoch($app);

      const patch = Object.create(null);
      for (let i = 0; i < lib.RTDB_PURGE_SLUG_BRANCHES.length; i++) {
        patch[lib.RTDB_PURGE_SLUG_BRANCHES[i]] = null;
      }
      patch["system_config/tournaments_index"] = null;

      const patchRes = $http.send({
        url: rootEndpoint,
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
        timeout: 25
      });
      if (patchRes.statusCode < 200 || patchRes.statusCode >= 300) {
        throw lib.fail(502, "RTDB_PURGE_FAILED", `Xóa trắng Firebase RTDB thất bại (HTTP ${patchRes.statusCode}).`);
      }

      const pausedSlugs = [];
      let dbResetErr = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          pausedSlugs.length = 0;
          $app.runInTransaction((txApp) => {
            txApp.db().newQuery("UPDATE tournaments SET mirroredRev = 0").execute();
            txApp.db().newQuery("UPDATE flights SET mirroredRev = 0").execute();
            txApp.db().newQuery("UPDATE matches SET mirroredRev = 0").execute();

            const allTourns = lib.findAllTournaments(txApp);
            for (let i = 0; i < allTourns.length; i++) {
              const tRec = allTourns[i];
              const settings = lib.readJsonField(tRec, "settings", {});
              const existingMeta = lib.readJsonField(tRec, "meta", {});
              const nextMeta = lib.sanitizePlainObjectKeys(existingMeta);
              delete nextMeta.rtdbEverMirrored;
              delete nextMeta.rtdbFinalFlushedAt;
              if (!lib.isMirrorEligibleStatus(settings)) {
                if (existingMeta && (existingMeta.rtdbEverMirrored || existingMeta.rtdbFinalFlushedAt)) {
                  tRec.set("meta", nextMeta);
                  txApp.save(tRec);
                }
                continue;
              }
              nextMeta.rtdbPurgedAt = nowMs;
              tRec.set("meta", nextMeta);
              tRec.set("mirroredRev", 0);
              txApp.save(tRec);
              const cleanSlug = lib.sanitizeSlug(tRec.getString("slug"));
              if (cleanSlug) pausedSlugs.push(cleanSlug);
            }
          });
          dbResetErr = null;
          break;
        } catch (err) {
          dbResetErr = err;
        }
      }
      if (dbResetErr) {
        lib.writeLastFirebasePurgeAt($app, nowMs);
        throw lib.fail(
          500,
          "PURGE_DB_RESET_FAILED",
          "Firebase RTDB đã được xóa trắng nhưng đặt lại trạng thái mirror SQLite gặp lỗi. Vui lòng chạy lại lệnh xóa sau 5 giây hoặc kiểm tra khóa SQLite."
        );
      }

      lib.writeLastFirebasePurgeAt($app, nowMs);
      return e.json(200, {
        ok: true,
        configuredOnVps: true,
        mode: "all",
        clearedBranches: lib.RTDB_PURGE_SLUG_BRANCHES.concat(["system_config/tournaments_index"]),
        keptBranches: ["system_admins"],
        pausedSlugs: pausedSlugs,
        purgedAt: nowMs
      });
    }

    // mode === "inactive_only"
    const allTourns = lib.findAllTournaments($app);
    const keepSlugsMap = Object.create(null);
    const keepPortalItems = [];
    for (let i = 0; i < allTourns.length; i++) {
      const tRec = allTourns[i];
      const slug = lib.sanitizeSlug(tRec.getString("slug"));
      if (!slug || lib.isForbiddenObjectKey(slug)) continue;
      const settings = lib.readJsonField(tRec, "settings", {});
      if (!lib.isMirrorEligibleStatus(settings) || lib.isTournamentMirrorPaused(tRec, settings)) {
        continue;
      }
      keepSlugsMap[slug] = true;
      if (tRec.getBool("isPublicOnPortal")) {
        keepPortalItems.push(lib.projectPortalIndexRecord(tRec));
      }
    }

    const authQs = `auth=${encodeURIComponent(env.rtdbSecret)}&shallow=true`;
    const patch = Object.create(null);
    const purgedSlugsMap = Object.create(null);
    let patchCount = 0;

    for (let b = 0; b < lib.RTDB_PURGE_SLUG_BRANCHES.length; b++) {
      const br = lib.RTDB_PURGE_SLUG_BRANCHES[b];
      const brRes = $http.send({
        url: `${env.rtdbUrl}/${env.rtdbPath}/${br}.json?${authQs}`,
        method: "GET",
        timeout: 15
      });
      if (brRes.statusCode < 200 || brRes.statusCode >= 300) {
        throw lib.fail(502, "RTDB_INSPECT_FAILED", `Không đọc được nhánh ${br} trên Firebase RTDB (HTTP ${brRes.statusCode}).`);
      }
      const brShallow = lib.parseHttpJsonBody(brRes);
      if (!brShallow || typeof brShallow !== "object" || Array.isArray(brShallow)) continue;
      const keys = Object.keys(brShallow);
      for (let i = 0; i < keys.length; i++) {
        const rawKey = keys[i];
        if (!rawKey || lib.isForbiddenObjectKey(rawKey)) continue;
        const cleanKey = lib.sanitizeSlug(rawKey);
        if (keepSlugsMap[rawKey] || (cleanKey && keepSlugsMap[cleanKey])) {
          continue;
        }
        patch[`${br}/${rawKey}`] = null;
        purgedSlugsMap[rawKey] = true;
        patchCount++;
      }
    }

    patch["system_config/tournaments_index"] =
      keepPortalItems.length > 0
        ? { initialized: true, items: keepPortalItems, updatedAt: nowMs }
        : null;

    const patchRes = $http.send({
      url: rootEndpoint,
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
      timeout: 25
    });
    if (patchRes.statusCode < 200 || patchRes.statusCode >= 300) {
      throw lib.fail(502, "RTDB_PURGE_FAILED", `Dọn dữ liệu giải cũ trên Firebase RTDB thất bại (HTTP ${patchRes.statusCode}).`);
    }

    lib.writeLastFirebasePurgeAt($app, nowMs);
    return e.json(200, {
      ok: true,
      configuredOnVps: true,
      mode: "inactive_only",
      purgedSlugs: Object.keys(purgedSlugsMap),
      keptSlugs: Object.keys(keepSlugsMap),
      removedPathsCount: patchCount,
      keptBranches: ["system_admins"],
      purgedAt: nowMs
    });
  },
  $apis.requireAuth()
);

routerAdd(
  "POST",
  "/api/dgl/admin/scan-scorecard",
  (e) => {
    const lib = require(`${__hooks}/dgl_lib.js`);
    lib.setResponseHeader(e, "Cache-Control", "no-store");

    const body = (e.requestInfo && e.requestInfo().body) || {};
    const slug = lib.sanitizeSlug(body.slug || "");
    if (!slug) {
      return e.json(400, {
        ok: false,
        errorCode: "INVALID_SLUG",
        message: "Thiếu hoặc sai định dạng mã giải đấu (slug)."
      });
    }

    const imageBase64 = String(body.imageBase64 || "").trim();
    if (imageBase64.length > lib.SCAN_MAX_BODY_BYTES) {
      return e.json(413, {
        ok: false,
        errorCode: "PAYLOAD_TOO_LARGE",
        message: "Ảnh thẻ điểm vượt quá giới hạn 1.5 MB."
      });
    }

    const mimeType = String(body.mimeType || "").trim().toLowerCase();
    if (!lib.SCAN_ALLOWED_MIME_TYPES[mimeType]) {
      return e.json(400, {
        ok: false,
        errorCode: "UNSUPPORTED_MIME",
        message: "Định dạng ảnh không được hỗ trợ (chỉ JPEG/WEBP/PNG)."
      });
    }

    if (!imageBase64 || imageBase64.indexOf("data:") === 0) {
      return e.json(400, {
        ok: false,
        errorCode: "INVALID_IMAGE",
        message: "Dữ liệu ảnh base64 không hợp lệ."
      });
    }

    let actor = null;
    try {
      actor = lib.resolveActor($app, e.auth, slug);
    } catch (err) {
      const status = err && typeof err.status === "number" ? err.status : 403;
      return e.json(status, {
        ok: false,
        errorCode: status === 401 ? "UNAUTHENTICATED" : "FORBIDDEN",
        message: (err && err.message) || "Phiên Quản trị không hợp lệ hoặc đã hết hạn."
      });
    }

    if (!actor || !actor.isAdmin || actor.role !== "admin") {
      return e.json(403, {
        ok: false,
        errorCode: "FORBIDDEN",
        message: "Tài khoản không có quyền Quản trị cho giải đấu này."
      });
    }

    const scanEnv = lib.readGeminiScanEnv(typeof $os !== "undefined" ? $os : null);
    const rateKey = lib.hashIpKey(lib.extractClientIp(e)) + ":" + slug;
    const rate = lib.checkScanRateLimit($app, rateKey, scanEnv.maxRpm);
    if (!rate.allowed) {
      lib.setResponseHeader(e, "Retry-After", String(rate.retryAfterSec));
      return e.json(429, {
        ok: false,
        errorCode: "RATE_LIMITED",
        message: "Bạn quét quá nhanh, vui lòng thử lại sau ít giây."
      });
    }

    if (!scanEnv.apiKey) {
      return e.json(503, {
        ok: false,
        errorCode: "SCAN_NOT_CONFIGURED",
        message: "Chưa cấu hình GEMINI_API_KEY trong /opt/pocketbase/.env trên VPS."
      });
    }

    const activeCombos = [];
    const rawCombos = Array.isArray(body.activeCombos) ? body.activeCombos : [];
    for (let i = 0; i < rawCombos.length && activeCombos.length < 6; i++) {
      const combo = lib.sanitizeScanText(rawCombos[i], 8).toUpperCase();
      if (/^[ABC]{2}$/.test(combo)) {
        activeCombos.push(combo);
      }
    }

    const rosterHints = [];
    const rawHints = Array.isArray(body.rosterHints) ? body.rosterHints : [];
    for (let j = 0; j < rawHints.length && j < 250; j++) {
      const item = rawHints[j];
      if (!item || typeof item !== "object") continue;
      const id = lib.sanitizeScanText(item.id, 80);
      const name = lib.sanitizeScanText(item.name, 100);
      if (!id || !name) continue;
      rosterHints.push({
        id: id,
        name: name,
        fl: lib.clampNullableInt(item.fl, 1, 999),
        combo: lib.sanitizeScanText(item.combo, 8).toUpperCase()
      });
    }

    const contextLines = [];
    if (activeCombos.length > 0) {
      contextLines.push("Các tổ hợp sân đang thi đấu: " + activeCombos.join(", ") + ".");
    }
    if (rosterHints.length > 0) {
      contextLines.push("Danh sách gợi ý golfer (rosterHints JSON): " + JSON.stringify(rosterHints));
    } else {
      contextLines.push("Không có danh sách gợi ý golfer.");
    }
    const userContext = contextLines.join("\n");

    const systemPrompt = [
      lib.SCORECARD_SCAN_SYSTEM_PROMPT,
      "Lưu ý bổ sung chống nhầm chữ viết tay:",
      "- Phân biệt (3) khoanh tròn với 5: Caddie sân hay khoanh tròn điểm Par. Ở hố Par 3, nét vòng tròn quanh số 3 rất dễ nhìn nhầm thành 5 — luôn đối chiếu với dòng điểm Over (điểm chênh) ngay bên dưới (nếu dòng dưới ghi 0 thì điểm gross bắt buộc bằng Par của hố đó).",
      "- Tự cộng kiểm chéo (Self-check) trước khi xuất JSON: Cộng tổng 9 hố vừa đọc và so với số viết tay ở cột TOTAL của sân đó; nếu bị lệch, rà soát lại các ô có khoanh tròn hoặc nét dễ nhầm (3/5, 7/6, 4/9) cùng dòng Over bên dưới để chốt số khớp nhất."
    ].join("\n");

    const geminiUrl = lib.buildGeminiGenerateContentUrl(scanEnv.model, scanEnv.apiKey);
    const geminiPayload = {
      systemInstruction: {
        parts: [{ text: systemPrompt }]
      },
      contents: [
        {
          role: "user",
          parts: [
            { text: userContext },
            {
              inlineData: {
                mimeType: mimeType,
                data: imageBase64
              }
            }
          ]
        }
      ],
      generationConfig: {
        temperature: 0,
        responseMimeType: "application/json",
        responseSchema: lib.SCORECARD_SCAN_RESPONSE_SCHEMA
      }
    };

    let geminiRes = null;
    try {
      geminiRes = $http.send({
        url: geminiUrl,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": scanEnv.apiKey
        },
        body: JSON.stringify(geminiPayload),
        timeout: 30
      });
    } catch (err) {
      const rawErr = String((err && err.message) || err || "");
      const errDetail = lib.sanitizeScanText(rawErr.split(scanEnv.apiKey).join("[redacted]"), 180);
      const errRes = {
        ok: false,
        errorCode: "SCAN_UPSTREAM_ERROR",
        upstreamStage: "gemini",
        upstreamStatus: 0,
        message: errDetail
          ? "Không kết nối được tới dịch vụ AI quét thẻ điểm (" + errDetail + ")."
          : "Không kết nối được tới dịch vụ AI quét thẻ điểm."
      };
      if (errDetail) {
        errRes.upstreamDetail = errDetail;
      }
      return e.json(500, errRes);
    }

    if (geminiRes.statusCode === 429) {
      return e.json(429, {
        ok: false,
        errorCode: "SCAN_QUOTA_EXCEEDED",
        upstreamStage: "gemini",
        upstreamStatus: 429,
        message: "Dịch vụ AI đang tạm giới hạn lượt gọi. Vui lòng thử lại sau ít giây."
      });
    }

    if (geminiRes.statusCode < 200 || geminiRes.statusCode >= 300) {
      const errJson = lib.parseHttpJsonBody(geminiRes);
      const upstreamCode = lib.sanitizeScanText(
        errJson && errJson.error && errJson.error.status ? errJson.error.status : "",
        40
      );
      const rawDetail = String(
        errJson && errJson.error && errJson.error.message ? errJson.error.message : ""
      )
        .split(scanEnv.apiKey)
        .join("[redacted]");
      const upstreamDetail = lib.sanitizeScanText(rawDetail, 200);
      const codeSuffix = upstreamCode ? " " + upstreamCode : "";
      const upstreamErrPayload = {
        ok: false,
        errorCode: "SCAN_UPSTREAM_ERROR",
        upstreamStage: "gemini",
        upstreamStatus: geminiRes.statusCode,
        message: upstreamDetail
          ? "Dịch vụ AI trả lỗi (HTTP " + geminiRes.statusCode + codeSuffix + "): " + upstreamDetail
          : "Dịch vụ AI trả lỗi (HTTP " + geminiRes.statusCode + codeSuffix + ")."
      };
      if (upstreamCode) upstreamErrPayload.upstreamCode = upstreamCode;
      if (upstreamDetail) upstreamErrPayload.upstreamDetail = upstreamDetail;
      return e.json(500, upstreamErrPayload);
    }

    const geminiJson = lib.parseHttpJsonBody(geminiRes);
    if (!geminiJson || typeof geminiJson !== "object") {
      return e.json(500, {
        ok: false,
        errorCode: "SCAN_INVALID_RESPONSE",
        upstreamStage: "gemini",
        upstreamStatus: geminiRes.statusCode,
        message: "Phản hồi từ AI không phải JSON hợp lệ."
      });
    }

    const firstCandidate =
      geminiJson.candidates && Array.isArray(geminiJson.candidates) && geminiJson.candidates[0]
        ? geminiJson.candidates[0]
        : null;
    const firstPart =
      firstCandidate &&
      firstCandidate.content &&
      Array.isArray(firstCandidate.content.parts) &&
      firstCandidate.content.parts[0]
        ? firstCandidate.content.parts[0]
        : null;
    const candidateText = String((firstPart && firstPart.text) || "").trim();
    if (!candidateText) {
      const finishReason = lib.sanitizeScanText(
        (firstCandidate && firstCandidate.finishReason) ||
          (geminiJson.promptFeedback && geminiJson.promptFeedback.blockReason) ||
          "",
        60
      );
      const emptyPayload = {
        ok: false,
        errorCode: "SCAN_EMPTY_RESPONSE",
        upstreamStage: "gemini",
        upstreamStatus: geminiRes.statusCode,
        message: finishReason
          ? "AI không trích xuất được dữ liệu từ ảnh này (" + finishReason + ")."
          : "AI không trích xuất được dữ liệu từ ảnh này."
      };
      if (finishReason) emptyPayload.upstreamDetail = finishReason;
      return e.json(500, emptyPayload);
    }

    let parsedExtracted = null;
    try {
      parsedExtracted = JSON.parse(candidateText);
    } catch (_) {
      return e.json(500, {
        ok: false,
        errorCode: "SCAN_INVALID_RESPONSE",
        upstreamStage: "gemini",
        upstreamStatus: geminiRes.statusCode,
        message: "Kết quả AI trích xuất không đúng định dạng JSON."
      });
    }

    const extracted = lib.sanitizeGeminiExtractedPayload(parsedExtracted);
    return e.json(200, {
      ok: true,
      model: scanEnv.model,
      extracted: extracted
    });
  },
  $apis.requireAuth()
);

if (typeof onRecordEnrich === "function") {
  onRecordEnrich((e) => {
    const lib = require(`${__hooks}/dgl_lib.js`);
    const app = (e && e.app) || $app;
    const rec = e && e.record;
    if (!rec || !app) {
      return e.next();
    }

    const day = Number(typeof rec.getInt === "function" ? rec.getInt("day") : rec.get("day")) || 1;
    if (day < 2) {
      return e.next();
    }

    let slug = String(
      (typeof rec.getString === "function" ? rec.getString("slug") : rec.get("slug")) || ""
    ).trim();
    let tourn = slug ? lib.findTournamentBySlug(app, slug) : null;
    if (!tourn) {
      const tid = String(
        (typeof rec.getString === "function" ? rec.getString("tournament") : rec.get("tournament")) || ""
      ).trim();
      if (tid) {
        try {
          tourn = app.findRecordById("tournaments", tid);
          if (tourn && !slug) {
            slug = String(tourn.getString("slug") || "").trim();
          }
        } catch (_) {
          tourn = null;
        }
      }
    }
    if (!tourn) {
      return e.next();
    }

    const rawSettings = lib.readJsonField(tourn, "settings", {});
    if (!lib.shouldHideMatchPlayLaterDays(rawSettings)) {
      return e.next();
    }

    const authRecord = (e.requestInfo && e.requestInfo.auth) || e.auth || null;
    if (lib.isAuthorizedTournamentAdmin(app, authRecord, slug)) {
      return e.next();
    }

    rec.set("teamAPlayers", []);
    rec.set("teamBPlayers", []);
    rec.set("holes", {});
    try {
      rec.set("scores", {});
    } catch (_) {}
    rec.set("startingUp", 0);
    if (typeof rec.withCustomData === "function") {
      rec.withCustomData(true);
    }
    try {
      rec.set("hiddenByPrivacy", true);
    } catch (_) {}

    return e.next();
  }, "matches");

  onRecordEnrich((e) => {
    const lib = require(`${__hooks}/dgl_lib.js`);
    const app = (e && e.app) || $app;
    const rec = e && e.record;
    if (!rec || !app) {
      return e.next();
    }

    const rawSettings = lib.readJsonField(rec, "settings", {});
    if (!lib.shouldHidePeoriaResults(rawSettings)) {
      return e.next();
    }

    const slug = String(
      (typeof rec.getString === "function" ? rec.getString("slug") : rec.get("slug")) || ""
    ).trim();
    const authRecord = (e.requestInfo && e.requestInfo.auth) || e.auth || null;
    if (lib.isAuthorizedTournamentAdmin(app, authRecord, slug)) {
      return e.next();
    }

    rec.set("settings", lib.redactPeoriaSettingsForPublic(rawSettings));
    return e.next();
  }, "tournaments");

  onRecordEnrich((e) => {
    const lib = require(`${__hooks}/dgl_lib.js`);
    const app = (e && e.app) || $app;
    const rec = e && e.record;
    if (!rec || !app) {
      return e.next();
    }

    let slug = String(
      (typeof rec.getString === "function" ? rec.getString("slug") : rec.get("slug")) || ""
    ).trim();
    let tourn = slug ? lib.findTournamentBySlug(app, slug) : null;
    if (!tourn) {
      const tid = String(
        (typeof rec.getString === "function" ? rec.getString("tournament") : rec.get("tournament")) || ""
      ).trim();
      if (tid) {
        try {
          tourn = app.findRecordById("tournaments", tid);
          if (tourn && !slug) {
            slug = String(tourn.getString("slug") || "").trim();
          }
        } catch (_) {
          tourn = null;
        }
      }
    }
    if (!tourn) {
      return e.next();
    }

    const rawSettings = lib.readJsonField(tourn, "settings", {});
    if (!lib.shouldHidePeoriaResults(rawSettings)) {
      return e.next();
    }

    const authRecord = (e.requestInfo && e.requestInfo.auth) || e.auth || null;
    if (lib.isAuthorizedTournamentAdmin(app, authRecord, slug)) {
      return e.next();
    }

    rec.set("scores", {});
    return e.next();
  }, "flights");
}

if (typeof onRealtimeMessageSend === "function") {
  onRealtimeMessageSend((e) => {
    const lib = require(`${__hooks}/dgl_lib.js`);
    const msg = e && e.message;
    if (!msg) {
      return e.next();
    }

    const topic = String(msg.name || "");
    const isMatchesTopic =
      topic === "matches" ||
      topic.indexOf("matches/") === 0 ||
      topic.indexOf("matches?") === 0;
    const isFlightsTopic =
      topic === "flights" ||
      topic.indexOf("flights/") === 0 ||
      topic.indexOf("flights?") === 0;
    const isTournamentsTopic =
      topic === "tournaments" ||
      topic.indexOf("tournaments/") === 0 ||
      topic.indexOf("tournaments?") === 0;

    let rawText = "";
    try {
      if (typeof msg.data === "string") {
        rawText = msg.data;
      } else if (typeof toString === "function" && msg.data != null) {
        rawText = toString(msg.data);
      } else if (msg.data != null) {
        rawText = String(msg.data);
      }
    } catch (_) {
      rawText = "";
    }

    if (!rawText) {
      return e.next();
    }
    if (
      !isMatchesTopic &&
      !isFlightsTopic &&
      !isTournamentsTopic &&
      rawText.indexOf('"matches"') === -1 &&
      rawText.indexOf('"flights"') === -1 &&
      rawText.indexOf('"tournaments"') === -1
    ) {
      return e.next();
    }

    let parsed = null;
    try {
      parsed = JSON.parse(rawText);
    } catch (_) {
      parsed = null;
    }

    const rec = parsed && parsed.record && typeof parsed.record === "object" ? parsed.record : null;
    if (!rec) {
      return e.next();
    }

    const colName = String(rec.collectionName || "").trim();
    let targetCol = "";
    if (colName === "matches" || colName === "flights" || colName === "tournaments") {
      targetCol = colName;
    } else if (isMatchesTopic) {
      targetCol = "matches";
    } else if (isFlightsTopic) {
      targetCol = "flights";
    } else if (isTournamentsTopic) {
      targetCol = "tournaments";
    }
    if (!targetCol) {
      return e.next();
    }

    const app = (e && e.app) || $app;
    if (!app) {
      return e.next();
    }

    const authRecord =
      (e.client && typeof e.client.get === "function" ? e.client.get("auth") : null) ||
      (e.requestInfo && e.requestInfo.auth) ||
      null;

    if (targetCol === "tournaments") {
      let rawSettings = rec.settings;
      if (typeof rawSettings === "string") {
        try {
          rawSettings = JSON.parse(rawSettings);
        } catch (_) {
          rawSettings = {};
        }
      }
      if (!rawSettings || typeof rawSettings !== "object") {
        rawSettings = {};
      }
      if (!lib.shouldHidePeoriaResults(rawSettings)) {
        return e.next();
      }
      const slug = String(rec.slug || "").trim();
      if (lib.isAuthorizedTournamentAdmin(app, authRecord, slug)) {
        return e.next();
      }
      const nextRec = Object.assign({}, rec);
      nextRec.settings = lib.redactPeoriaSettingsForPublic(rawSettings);
      parsed.record = nextRec;
      msg.data = JSON.stringify(parsed);
      return e.next();
    }

    if (targetCol === "matches") {
      const day = Number(rec.day) || 1;
      if (day < 2) {
        return e.next();
      }
    }

    let slug = String(rec.slug || "").trim();
    let tourn = slug ? lib.findTournamentBySlug(app, slug) : null;
    if (!tourn && rec.tournament) {
      try {
        tourn = app.findRecordById("tournaments", String(rec.tournament));
        if (tourn && !slug) {
          slug = String(tourn.getString("slug") || "").trim();
        }
      } catch (_) {
        tourn = null;
      }
    }
    if (!tourn) {
      return e.next();
    }

    const rawSettings = lib.readJsonField(tourn, "settings", {});
    if (targetCol === "matches") {
      if (!lib.shouldHideMatchPlayLaterDays(rawSettings)) {
        return e.next();
      }
      if (lib.isAuthorizedTournamentAdmin(app, authRecord, slug)) {
        return e.next();
      }
      const redacted = lib.redactMatchForPrivacy(rec);
      redacted.startingUp = 0;
      parsed.record = redacted;
      msg.data = JSON.stringify(parsed);
      return e.next();
    }

    if (targetCol === "flights") {
      if (!lib.shouldHidePeoriaResults(rawSettings)) {
        return e.next();
      }
      if (lib.isAuthorizedTournamentAdmin(app, authRecord, slug)) {
        return e.next();
      }
      parsed.record = lib.redactFlightForPeoriaPrivacy(rec);
      msg.data = JSON.stringify(parsed);
      return e.next();
    }

    return e.next();
  });
}

const syncTournamentHideLaterDaysHook = (e) => {
  const lib = require(`${__hooks}/dgl_lib.js`);
  const rec = e && e.record;
  if (rec) {
    const rawSettings = lib.readJsonField(rec, "settings", {});
    rec.set("hideLaterDays", lib.shouldHideMatchPlayLaterDays(rawSettings));
    rec.set("hidePeoria", lib.shouldHidePeoriaResults(rawSettings));
  }
  return e.next();
};
if (typeof onRecordCreate === "function") {
  onRecordCreate(syncTournamentHideLaterDaysHook, "tournaments");
}
if (typeof onRecordUpdate === "function") {
  onRecordUpdate(syncTournamentHideLaterDaysHook, "tournaments");
}

if (typeof onRecordAfterCreateSuccess === "function") {
  onRecordAfterCreateSuccess((e) => {
    const lib = require(`${__hooks}/dgl_lib.js`);
    const app = (e && e.app) || $app;
    const rec = e && e.record;
    if (!app || !rec) return e.next();
    try {
      const slug = String(rec.getString("slug") || "").trim();
      if (!slug) return e.next();
      const maxKeep = Number(lib.MAX_BACKUPS_PER_TOURNAMENT) || 30;
      const rows = app.findRecordsByFilter(
        "tournament_backups",
        "slug = {:slug}",
        "-createdAt",
        200,
        0,
        { slug: slug }
      );
      if (rows && rows.length > maxKeep) {
        for (let i = maxKeep; i < rows.length; i++) {
          if (rows[i].id !== rec.id) {
            app.delete(rows[i]);
          }
        }
      }
    } catch (err) {
      try {
        app.logger().warn("tournament_backups pruning failed", "error", String(err));
      } catch (_) {}
    }
    return e.next();
  }, "tournament_backups");
}
