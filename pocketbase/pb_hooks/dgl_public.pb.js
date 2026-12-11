/// <reference path="../pb_data/types.d.ts" />
/**
 * ============================================================================
 * Dragon Golf Links — Public Read, Portal Index, Telemetry & Admin Sync Hooks
 * ============================================================================
 *   - GET  /api/dgl/public/{slug}           (dữ liệu sharded_v2 cho Cloudflare _worker.js)
 *   - GET  /api/dgl/portal-index            (danh sách giải trên Trang chủ)
 *   - GET  /api/dgl/stats                   (Admin: số kết nối SSE + presence)
 *   - POST /api/dgl/admin/sync-tournament   (Admin: ghi/đồng bộ nguyên tử toàn bộ giải + PIN claims)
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

  const payload = lib.buildPublicTournamentPayload($app, tournament);
  return e.json(200, {
    ok: true,
    slug: slug,
    sourceEngine: "pocketbase",
    serverTime: Date.now(),
    data: payload
  });
});

routerAdd("GET", "/api/dgl/portal-index", (e) => {
  const lib = require(`${__hooks}/dgl_lib.js`);
  const isAdmin = Boolean(
    e.auth &&
      ((typeof e.auth.isSuperuser === "function" && e.auth.isSuperuser()) ||
        (e.auth.collection && e.auth.collection().name === "admins"))
  );

  const filter = isAdmin ? "" : "isPublicOnPortal = true";
  const records = $app.findRecordsByFilter("tournaments", filter, "-updatedAt", 200, 0);
  const items = [];
  let maxUpdatedAt = 0;

  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    const settings = lib.sanitizeSettingsForPublic(lib.readJsonField(rec, "settings", {}));
    const meta = lib.readJsonField(rec, "meta", {});
    const updatedAt = Number(rec.getFloat("updatedAt")) || 0;
    if (updatedAt > maxUpdatedAt) maxUpdatedAt = updatedAt;

    items.push({
      slug: rec.getString("slug"),
      pbId: rec.id,
      name: String(meta.name || settings.tournamentName || rec.getString("slug")),
      subtitle: String(meta.subtitle || settings.subtitle || "Dragon Golf Links"),
      startDate: String(meta.startDate || settings.startDate || ""),
      endDate: String(meta.endDate || settings.endDate || ""),
      dateRangeText: String(meta.dateRangeText || settings.dateRangeText || ""),
      formatType: String(meta.formatType || settings.formatType || "stroke_net"),
      courseCombo: String(meta.courseCombo || settings.courseCombo || "AB"),
      activeCourseCombos: Array.isArray(meta.activeCourseCombos)
        ? meta.activeCourseCombos
        : Array.isArray(settings.activeCourseCombos)
          ? settings.activeCourseCombos
          : [String(settings.courseCombo || "AB")],
      bannerThumbUrl: String(meta.bannerThumbUrl || settings.bannerThumbUrl || ""),
      isPublicOnPortal: rec.getBool("isPublicOnPortal"),
      status: String(meta.status || settings.resultStatus || "active"),
      createdAt: Number(meta.createdAt) || updatedAt,
      updatedAt: updatedAt
    });
  }

  return e.json(200, {
    ok: true,
    updatedAt: maxUpdatedAt,
    tournaments: items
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

        for (let i = 0; i < entries.length; i++) {
          const c = entries[i];
          const hash = String(c.pin_hash || c.pinHash || "").trim().toLowerCase();
          if (!/^[a-f0-9]{64}$/.test(hash)) continue;
          const rec = new Record(pcCol);
          rec.set("tournament", tid);
          rec.set("slug", slug);
          rec.set("pin_hash", hash);
          rec.set("role", c.role === "admin" ? "admin" : "caddie");
          rec.set(
            "entityType",
            c.entityType === "match" ? "match" : c.entityType === "tournament" ? "tournament" : "flight"
          );
          rec.set("entityId", String(c.entityId || "admin"));
          rec.set("updatedAt", nowMs);
          txApp.save(rec);
          pinClaimCount++;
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
