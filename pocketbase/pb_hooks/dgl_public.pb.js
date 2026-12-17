/// <reference path="../pb_data/types.d.ts" />
/**
 * ============================================================================
 * Dragon Golf Links — Public Read, Portal Index, Telemetry & Admin Sync Hooks
 * ============================================================================
 *   - GET  /api/dgl/public/{slug}                       (dữ liệu sharded_v2 + ETag/304 + projection)
 *   - GET  /api/dgl/public/{slug}/scorecard/{entityId}  (chi tiết 1 phiếu điểm on-demand + ETag/304)
 *   - GET  /api/dgl/portal-index                        (danh sách giải phân trang gọn nhẹ + ETag/304)
 *   - GET  /api/dgl/stats                               (Admin: số kết nối SSE + presence)
 *   - POST /api/dgl/admin/sync-tournament               (Admin: ghi/đồng bộ nguyên tử toàn bộ giải + PIN claims)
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
      if (!tourn) {
        if (!actor.isSystemAdmin) {
          throw lib.fail(403, "PERMISSION_DENIED", "Chỉ Admin hệ thống mới được tạo giải đấu mới.");
        }
        tourn = new Record(tournCol);
        tourn.set("slug", slug);
        tourn.set("mirroredRev", 0);
      }

      const cleanSettings = lib.sanitizeSettingsForPublic(body.settings || {});
      const meta = body.meta && typeof body.meta === "object" ? body.meta : {};
      const nextTournRev = (tourn.getInt("rev") || 0) + 1;

      tourn.set("schemaVersion", Number(body.schemaVersion) || 6);
      tourn.set("storageLayout", String(body.storageLayout || "sharded_v2"));
      tourn.set(
        "isPublicOnPortal",
        Boolean(
          body.isPublicOnPortal !== undefined
            ? body.isPublicOnPortal
            : meta.isPublicOnPortal !== undefined
              ? meta.isPublicOnPortal
              : tourn.getBool("isPublicOnPortal")
        )
      );
      tourn.set("settings", cleanSettings);
      tourn.set("hideLaterDays", lib.shouldHideMatchPlayLaterDays(cleanSettings));
      tourn.set("meta", meta);
      tourn.set("updatedAt", nowMs);
      tourn.set("rev", nextTournRev);
      txApp.save(tourn);

      const tid = tourn.id;
      let flightCount = 0;
      let matchCount = 0;

      // Đồng bộ danh sách flights (nếu caller truyền `flights`)
      if (body.flights && typeof body.flights === "object") {
        const flCol = txApp.findCollectionByNameOrId("flights");
        const existingFlights = txApp.findRecordsByFilter("flights", "tournament = {:tid}", "", 500, 0, {
          tid: tid
        });
        const existingMap = {};
        for (let i = 0; i < existingFlights.length; i++) {
          existingMap[existingFlights[i].getString("flight_id")] = existingFlights[i];
        }

        const incomingList = Array.isArray(body.flights) ? body.flights : Object.values(body.flights);
        const keepIds = {};
        for (let i = 0; i < incomingList.length; i++) {
          const item = incomingList[i];
          if (!item || typeof item !== "object") continue;
          const fid = String(item.id || item.flight_id || "").trim();
          if (!fid) continue;
          keepIds[fid] = true;

          let rec = existingMap[fid];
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
          rec.set("finishedAt", Number(item.finishedAt) > 0 ? Number(item.finishedAt) : 0);
          rec.set("players", Array.isArray(item.players) ? item.players : []);
          rec.set("scores", item.scores && typeof item.scores === "object" ? item.scores : {});
          rec.set("updatedAt", nowMs);
          rec.set("rev", (rec.getInt("rev") || 0) + 1);
          txApp.save(rec);
          flightCount++;
        }

        if (body.pruneMissing !== false) {
          for (let i = 0; i < existingFlights.length; i++) {
            const ef = existingFlights[i];
            if (!keepIds[ef.getString("flight_id")]) {
              txApp.delete(ef);
            }
          }
        }
      }

      // Đồng bộ danh sách matches (nếu caller truyền `matches`)
      if (body.matches && typeof body.matches === "object") {
        const mCol = txApp.findCollectionByNameOrId("matches");
        const existingMatches = txApp.findRecordsByFilter("matches", "tournament = {:tid}", "", 500, 0, {
          tid: tid
        });
        const existingMap = {};
        for (let i = 0; i < existingMatches.length; i++) {
          existingMap[existingMatches[i].getString("match_id")] = existingMatches[i];
        }

        const incomingList = Array.isArray(body.matches) ? body.matches : Object.values(body.matches);
        const keepIds = {};
        for (let i = 0; i < incomingList.length; i++) {
          const item = incomingList[i];
          if (!item || typeof item !== "object") continue;
          const mid = String(item.id || item.match_id || "").trim();
          if (!mid) continue;
          keepIds[mid] = true;

          let rec = existingMap[mid];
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
          rec.set("finishedAt", Number(item.finishedAt) > 0 ? Number(item.finishedAt) : 0);
          rec.set("holes", item.holes && typeof item.holes === "object" ? item.holes : {});
          rec.set("updatedAt", nowMs);
          rec.set("rev", (rec.getInt("rev") || 0) + 1);
          txApp.save(rec);
          matchCount++;
        }

        if (body.pruneMissing !== false) {
          for (let i = 0; i < existingMatches.length; i++) {
            const em = existingMatches[i];
            if (!keepIds[em.getString("match_id")]) {
              txApp.delete(em);
            }
          }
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
        if (!vaultRec) {
          const vCol = txApp.findCollectionByNameOrId("private_pins");
          vaultRec = new Record(vCol);
          vaultRec.set("tournament", tid);
          vaultRec.set("slug", slug);
        }
        vaultRec.set("data", body.privatePins);
        vaultRec.set("updatedAt", nowMs);
        txApp.save(vaultRec);
      }

      // Đồng bộ pin_claims (nếu có: map { [pinHash]: { role, entityType, entityId } } hoặc mảng)
      let pinClaimCount = 0;
      if (body.pinClaims && typeof body.pinClaims === "object") {
        const pcCol = txApp.findCollectionByNameOrId("pin_claims");
        const oldClaims = txApp.findRecordsByFilter("pin_claims", "slug = {:slug}", "", 1000, 0, {
          slug: slug
        });
        for (let i = 0; i < oldClaims.length; i++) {
          txApp.delete(oldClaims[i]);
        }

        const entries = Array.isArray(body.pinClaims)
          ? body.pinClaims
          : Object.keys(body.pinClaims).map((h) => Object.assign({ pin_hash: h }, body.pinClaims[h]));

        const validClaimByHash = {};
        for (let i = 0; i < entries.length; i++) {
          const c = entries[i];
          const hash = String(c.pin_hash || c.pinHash || "").trim().toLowerCase();
          if (!/^[a-f0-9]{64}$/.test(hash)) continue;
          const nextRole = c.role === "admin" ? "admin" : "caddie";
          const nextEntityType =
            c.entityType === "match" ? "match" : c.entityType === "tournament" ? "tournament" : "flight";
          const nextEntityId = String(c.entityId || "admin");
          const rec = new Record(pcCol);
          rec.set("tournament", tid);
          rec.set("slug", slug);
          rec.set("pin_hash", hash);
          rec.set("role", nextRole);
          rec.set("entityType", nextEntityType);
          rec.set("entityId", nextEntityId);
          rec.set("updatedAt", nowMs);
          txApp.save(rec);
          validClaimByHash[hash] = {
            role: nextRole,
            entityType: nextEntityType,
            entityId: nextEntityId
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
  }
  return e.next();
};
if (typeof onRecordCreate === "function") {
  onRecordCreate(syncTournamentHideLaterDaysHook, "tournaments");
}
if (typeof onRecordUpdate === "function") {
  onRecordUpdate(syncTournamentHideLaterDaysHook, "tournaments");
}
