/// <reference path="../pb_data/types.d.ts" />
/**
 * ============================================================================
 * Dragon Golf Links — Warm-Standby Mirror to Firebase RTDB & Housekeeping Crons
 * ============================================================================
 * 1. `dgl_mirror_rtdb` (mỗi 5 phút):
 *    - Đọc biến môi trường `RTDB_URL`, `RTDB_PATH`, `RTDB_SECRET` từ `/opt/pocketbase/.env`.
 *    - Chỉ chép các `tournaments` / `flights` / `matches` có `rev > mirroredRev`.
 *    - Gửi HTTP PATCH sang RTDB REST API (chỉ GHI, 0 RTDB reads).
 *    - Khi VPS sập, chỉ cần đổi `defaultEngine = "rtdb"` là có ngay dữ liệu mới nhất.
 *
 * 2. `dgl_cleanup_ops` (mỗi 6 giờ):
 *    - Xóa `applied_ops` cũ hơn 48 giờ và `presence` quá 5 phút để SQLite luôn gọn nhẹ.
 */

cronAdd("dgl_mirror_rtdb", "*/5 * * * *", () => {
  const lib = require(`${__hooks}/dgl_lib.js`);
  const env = lib.readRtdbPurgeEnv(typeof $os !== "undefined" ? $os : null);
  const rtdbUrl = env.rtdbUrl;
  const rtdbPath = env.rtdbPath;
  const rtdbSecret = env.rtdbSecret;

  // Chưa cấu hình `.env` -> bỏ qua êm ái, không spam log
  if (!rtdbUrl || !rtdbSecret) return;

  const startPurgeEpoch = lib.readFirebasePurgeEpoch($app);

  const sanitizeFlightForMirror = (flRec, hidePeoria) => {
    const serialized = lib.serializeFlightRecord(flRec);
    delete serialized.pbId;
    delete serialized.rev;
    serialized.scores = lib.sanitizeNestedScoreMap(serialized.scores);
    if (hidePeoria) {
      const redacted = lib.redactFlightForPeoriaPrivacy(serialized);
      delete redacted.pbId;
      delete redacted.rev;
      return redacted;
    }
    return serialized;
  };

  const sanitizeMatchForMirror = (mRec) => {
    const serialized = lib.serializeMatchRecord(mRec);
    delete serialized.pbId;
    delete serialized.rev;
    serialized.holes = lib.sanitizePlainObjectKeys(serialized.holes);
    return serialized;
  };

  // Đọc phân trang toàn bộ tournaments (không cắt cụt ở 500 bản ghi)
  // Chỉ mirror các giải đang LIVE / PROVISIONAL và chưa bị tạm dừng sau lệnh xóa trắng 100%
  const allTournaments = lib.findAllTournaments($app);
  const eligibleBySlug = Object.create(null);
  const isFinalFlushBySlug = Object.create(null);
  const settingsBySlug = Object.create(null);
  const hideLaterDaysBySlug = Object.create(null);
  const hidePeoriaBySlug = Object.create(null);
  const eligiblePortalItems = [];

  for (let i = 0; i < allTournaments.length; i++) {
    const tRec = allTournaments[i];
    const slug = lib.sanitizeSlug(tRec.getString("slug"));
    if (!slug || lib.isForbiddenObjectKey(slug)) continue;
    const cleanSettings = lib.sanitizeSettingsForPublic(lib.readJsonField(tRec, "settings", {}));
    if (lib.isTournamentMirrorPaused(tRec, cleanSettings)) {
      continue;
    }
    const isActiveEligible = lib.isMirrorEligibleStatus(cleanSettings);
    const prevMirroredRev = Number(tRec.getInt("mirroredRev")) || 0;
    const rawMeta = lib.readJsonField(tRec, "meta", {});
    const finalFlushedAt = Number(rawMeta && rawMeta.rtdbFinalFlushedAt) || 0;
    const wasEverMirrored = prevMirroredRev > 0 || Boolean(rawMeta && rawMeta.rtdbEverMirrored);
    if (!isActiveEligible) {
      // Cho phép ĐÚNG 1 nhịp mirror cuối cùng khi giải đã từng mirror chuyển sang OFFICIAL/ARCHIVED
      if (!wasEverMirrored || finalFlushedAt > 0) continue;
      isFinalFlushBySlug[slug] = true;
    }
    eligibleBySlug[slug] = tRec;
    settingsBySlug[slug] = cleanSettings;
    hideLaterDaysBySlug[slug] = lib.shouldHideMatchPlayLaterDays(cleanSettings);
    hidePeoriaBySlug[slug] = lib.shouldHidePeoriaResults(cleanSettings);
    // Chỉ xuất hiện trên `system_config/tournaments_index` công khai nếu đang LIVE/PROVISIONAL và `isPublicOnPortal = true`
    if (isActiveEligible && tRec.getBool("isPublicOnPortal")) {
      eligiblePortalItems.push(lib.projectPortalIndexRecord(tRec));
    }
  }

  const eligibleSlugs = Object.keys(eligibleBySlug);
  if (!eligibleSlugs.length) return;

  const bySlug = Object.create(null);
  const bootstrapDone = Object.create(null);

  const ensureBucket = (slug) => {
    if (!Object.prototype.hasOwnProperty.call(bySlug, slug)) {
      bySlug[slug] = {
        patch: Object.create(null),
        tournaments: [],
        flights: [],
        matches: [],
        tournamentIds: Object.create(null),
        flightIds: Object.create(null),
        matchIds: Object.create(null)
      };
    }
    return bySlug[slug];
  };

  const trackTournament = (b, id, rev) => {
    if (!id || b.tournamentIds[id]) return;
    b.tournamentIds[id] = true;
    b.tournaments.push({ id: id, rev: rev });
  };
  const trackFlight = (b, id, rev) => {
    if (!id || b.flightIds[id]) return;
    b.flightIds[id] = true;
    b.flights.push({ id: id, rev: rev });
  };
  const trackMatch = (b, id, rev) => {
    if (!id || b.matchIds[id]) return;
    b.matchIds[id] = true;
    b.matches.push({ id: id, rev: rev });
  };

  const populatePinPatchForSlug = (b, slug) => {
    const pinStage = Object.create(null);
    const claimRecords = $app.findRecordsByFilter(
      "pin_claims",
      "slug = {:slug}",
      "",
      1000,
      0,
      { slug: slug }
    );
    const pinClaimsMap = Object.create(null);
    let claimCount = 0;
    for (let k = 0; k < claimRecords.length; k++) {
      const cr = claimRecords[k];
      const hash = String(cr.getString("pin_hash") || "").trim().toLowerCase();
      if (!/^[a-f0-9]{64}$/.test(hash) || lib.isForbiddenObjectKey(hash)) continue;
      pinClaimsMap[hash] = {
        role: cr.getString("role") === "admin" ? "admin" : "caddie",
        entityType:
          cr.getString("entityType") === "match"
            ? "match"
            : cr.getString("entityType") === "tournament"
              ? "tournament"
              : "flight",
        entityId: String(cr.getString("entityId") || "admin"),
        updatedAt: Number(cr.getFloat("updatedAt")) || 0
      };
      claimCount++;
    }
    pinStage[`pin_claims/${slug}`] = claimCount > 0 ? pinClaimsMap : null;

    const vaultRows = $app.findRecordsByFilter(
      "private_pins",
      "slug = {:slug}",
      "",
      1,
      0,
      { slug: slug }
    );
    if (vaultRows && vaultRows.length > 0) {
      const vaultData = lib.readJsonField(vaultRows[0], "data", null);
      if (vaultData && typeof vaultData === "object" && !Array.isArray(vaultData)) {
        pinStage[`private_pins/${slug}`] = lib.sanitizeNestedPinVault(vaultData);
      }
    }

    const stageKeys = Object.keys(pinStage);
    for (let k = 0; k < stageKeys.length; k++) {
      const sk = stageKeys[k];
      b.patch[sk] = pinStage[sk];
    }
  };

  const findAllEntitiesForTournament = (colName, tid) => {
    const out = [];
    const PAGE_SIZE = 250;
    let offset = 0;
    while (offset < 10000) {
      const page = $app.findRecordsByFilter(colName, "tournament = {:tid}", "", PAGE_SIZE, offset, { tid: tid });
      if (!page || page.length === 0) break;
      for (let i = 0; i < page.length; i++) {
        out.push(page[i]);
      }
      if (page.length < PAGE_SIZE) break;
      offset += PAGE_SIZE;
    }
    return out;
  };

  const queueStaleRtdbEntityRemovals = (b, slug, tid) => {
    try {
      const flShallowUrl = `${rtdbUrl}/${rtdbPath}/tournaments/${slug}/flights.json?shallow=true&auth=${encodeURIComponent(rtdbSecret)}`;
      const flRes = $http.send({ url: flShallowUrl, method: "GET", timeout: 10 });
      if (flRes && flRes.statusCode >= 200 && flRes.statusCode < 300) {
        const remoteFl = lib.parseHttpJsonBody(flRes);
        if (remoteFl && typeof remoteFl === "object" && !Array.isArray(remoteFl)) {
          const allFl = findAllEntitiesForTournament("flights", tid);
          const liveFlIds = Object.create(null);
          for (let k = 0; k < allFl.length; k++) {
            const fid = String(allFl[k].getString("flight_id") || "").trim();
            if (fid && !lib.isForbiddenObjectKey(fid)) liveFlIds[fid] = true;
          }
          const remoteIds = Object.keys(remoteFl);
          for (let k = 0; k < remoteIds.length; k++) {
            const rid = remoteIds[k];
            if (!rid || lib.isForbiddenObjectKey(rid)) continue;
            if (!liveFlIds[rid]) {
              b.patch[`tournaments/${slug}/flights/${rid}`] = null;
            }
          }
        }
      }
    } catch (_) {}

    try {
      const mShallowUrl = `${rtdbUrl}/${rtdbPath}/tournaments/${slug}/matches.json?shallow=true&auth=${encodeURIComponent(rtdbSecret)}`;
      const mRes = $http.send({ url: mShallowUrl, method: "GET", timeout: 10 });
      if (mRes && mRes.statusCode >= 200 && mRes.statusCode < 300) {
        const remoteM = lib.parseHttpJsonBody(mRes);
        if (remoteM && typeof remoteM === "object" && !Array.isArray(remoteM)) {
          const allM = findAllEntitiesForTournament("matches", tid);
          const liveMIds = Object.create(null);
          for (let k = 0; k < allM.length; k++) {
            const mid = String(allM[k].getString("match_id") || "").trim();
            if (mid && !lib.isForbiddenObjectKey(mid)) liveMIds[mid] = true;
          }
          const remoteIds = Object.keys(remoteM);
          for (let k = 0; k < remoteIds.length; k++) {
            const rid = remoteIds[k];
            if (!rid || lib.isForbiddenObjectKey(rid)) continue;
            if (!liveMIds[rid]) {
              b.patch[`tournaments/${slug}/matches/${rid}`] = null;
              b.patch[`private_matches/${slug}/${rid}`] = null;
            }
          }
        }
      }
    } catch (_) {}
  };

  const runFullBootstrapForSlug = (slug, tRec) => {
    if (bootstrapDone[slug]) return;
    bootstrapDone[slug] = true;
    const b = ensureBucket(slug);
    const cleanSettings = settingsBySlug[slug] || lib.sanitizeSettingsForPublic(lib.readJsonField(tRec, "settings", {}));
    const hideLaterDays = Boolean(hideLaterDaysBySlug[slug]);
    const hidePeoria = Boolean(hidePeoriaBySlug[slug]);

    b.patch[`tournaments/${slug}/schemaVersion`] = Number(tRec.getInt("schemaVersion")) || 6;
    b.patch[`tournaments/${slug}/storageLayout`] = tRec.getString("storageLayout") || "sharded_v2";
    b.patch[`tournaments/${slug}/settings`] = hidePeoria
      ? lib.redactPeoriaSettingsForPublic(cleanSettings)
      : cleanSettings;
    b.patch[`tournaments/${slug}/updatedAt`] = Number(tRec.getFloat("updatedAt")) || 0;
    trackTournament(b, tRec.id, Number(tRec.getInt("rev")) || 0);

    try {
      const tournMeta = lib.readJsonField(tRec, "meta", {});
      const liveFlightIds = Object.create(null);
      const allFlights = $app.findRecordsByFilter(
        "flights",
        "tournament = {:tid}",
        "",
        500,
        0,
        { tid: tRec.id }
      );
      for (let k = 0; k < allFlights.length; k++) {
        const fl = allFlights[k];
        const fid = String(fl.getString("flight_id") || "").trim();
        if (!fid || lib.isForbiddenObjectKey(fid)) continue;
        liveFlightIds[fid] = true;
        const payload = sanitizeFlightForMirror(fl, hidePeoria);
        b.patch[`tournaments/${slug}/flights/${fid}`] = payload;
        b.patch[`tournaments/${slug}/updatedAt`] = Math.max(
          Number(b.patch[`tournaments/${slug}/updatedAt`]) || 0,
          Number(payload.updatedAt) || 0
        );
        trackFlight(b, fl.id, Number(fl.getInt("rev")) || 0);
      }
      if (Array.isArray(tournMeta.rtdbDeletedFlights)) {
        for (let d = 0; d < tournMeta.rtdbDeletedFlights.length; d++) {
          const df = String(tournMeta.rtdbDeletedFlights[d] || "").trim();
          if (df && !lib.isForbiddenObjectKey(df) && !liveFlightIds[df]) {
            b.patch[`tournaments/${slug}/flights/${df}`] = null;
          }
        }
      }

      if (!hideLaterDays) {
        b.patch[`private_matches/${slug}`] = null;
      }
      const liveMatchIds = Object.create(null);
      const allMatches = $app.findRecordsByFilter(
        "matches",
        "tournament = {:tid}",
        "",
        500,
        0,
        { tid: tRec.id }
      );
      for (let k = 0; k < allMatches.length; k++) {
        const m = allMatches[k];
        const mid = String(m.getString("match_id") || "").trim();
        if (!mid || lib.isForbiddenObjectKey(mid)) continue;
        liveMatchIds[mid] = true;
        const serialized = sanitizeMatchForMirror(m);
        if (hideLaterDays && Number(serialized.day) >= 2) {
          const redacted = lib.redactMatchForPrivacy(serialized);
          delete redacted.pbId;
          delete redacted.rev;
          b.patch[`tournaments/${slug}/matches/${mid}`] = redacted;
          b.patch[`private_matches/${slug}/${mid}`] = serialized;
        } else {
          b.patch[`tournaments/${slug}/matches/${mid}`] = serialized;
        }
        b.patch[`tournaments/${slug}/updatedAt`] = Math.max(
          Number(b.patch[`tournaments/${slug}/updatedAt`]) || 0,
          Number(serialized.updatedAt) || 0
        );
        trackMatch(b, m.id, Number(m.getInt("rev")) || 0);
      }
      if (Array.isArray(tournMeta.rtdbDeletedMatches)) {
        for (let d = 0; d < tournMeta.rtdbDeletedMatches.length; d++) {
          const dm = String(tournMeta.rtdbDeletedMatches[d] || "").trim();
          if (dm && !lib.isForbiddenObjectKey(dm) && !liveMatchIds[dm]) {
            b.patch[`tournaments/${slug}/matches/${dm}`] = null;
            if (hideLaterDays) {
              b.patch[`private_matches/${slug}/${dm}`] = null;
            }
          }
        }
      }

      populatePinPatchForSlug(b, slug);
    } catch (err) {
      // Không được advance mirroredRev nếu Full Bootstrap thiếu dữ liệu/PIN claims
      $app.logger().error("dgl_mirror_rtdb bootstrap aborted", "slug", slug, "error", String(err));
      delete bySlug[slug];
    }
  };

  // Quét bản ghi bẩn THEO TỪNG giải đủ điều kiện (không để các giải OFFICIAL/ARCHIVED làm nghẽn LIMIT!)
  for (let i = 0; i < eligibleSlugs.length; i++) {
    const slug = eligibleSlugs[i];
    const tRec = eligibleBySlug[slug];
    const tRev = Number(tRec.getInt("rev")) || 0;
    const tMirroredRev = Number(tRec.getInt("mirroredRev")) || 0;
    const tid = tRec.id;

    let dirtyFlights = [];
    let dirtyMatches = [];
    try {
      dirtyFlights = $app.findRecordsByFilter(
        "flights",
        "tournament = {:tid} && rev > mirroredRev",
        "",
        500,
        0,
        { tid: tid }
      );
      dirtyMatches = $app.findRecordsByFilter(
        "matches",
        "tournament = {:tid} && rev > mirroredRev",
        "",
        500,
        0,
        { tid: tid }
      );
    } catch (err) {
      $app.logger().error("dgl_mirror_rtdb dirty scan failed", "slug", slug, "error", String(err));
      continue;
    }

    const hasDirtyTournament = tRev > tMirroredRev;
    if (!hasDirtyTournament && !dirtyFlights.length && !dirtyMatches.length) {
      continue;
    }

    if (tMirroredRev === 0) {
      runFullBootstrapForSlug(slug, tRec);
      continue;
    }

    const b = ensureBucket(slug);
    const cleanSettings = settingsBySlug[slug];
    const hideLaterDays = Boolean(hideLaterDaysBySlug[slug]);
    const hidePeoria = Boolean(hidePeoriaBySlug[slug]);

    if (hasDirtyTournament) {
      const tournMeta = lib.readJsonField(tRec, "meta", {});
      b.patch[`tournaments/${slug}/schemaVersion`] = Number(tRec.getInt("schemaVersion")) || 6;
      b.patch[`tournaments/${slug}/storageLayout`] = tRec.getString("storageLayout") || "sharded_v2";
      b.patch[`tournaments/${slug}/settings`] = hidePeoria
        ? lib.redactPeoriaSettingsForPublic(cleanSettings)
        : cleanSettings;
      b.patch[`tournaments/${slug}/updatedAt`] = Number(tRec.getFloat("updatedAt")) || 0;

      let pinSyncOk = true;
      try {
        populatePinPatchForSlug(b, slug);
      } catch (pinErr) {
        pinSyncOk = false;
        $app.logger().error("dgl_mirror_rtdb pin sync failed", "slug", slug, "error", String(pinErr));
      }
      if (pinSyncOk) {
        trackTournament(b, tRec.id, tRev);
      }
      queueStaleRtdbEntityRemovals(b, slug, tid);

      if (Array.isArray(tournMeta.rtdbDeletedFlights)) {
        for (let d = 0; d < tournMeta.rtdbDeletedFlights.length; d++) {
          const df = String(tournMeta.rtdbDeletedFlights[d] || "").trim();
          if (df && !lib.isForbiddenObjectKey(df) && !lib.findEntityRecord($app, "flight", tid, df)) {
            b.patch[`tournaments/${slug}/flights/${df}`] = null;
          }
        }
      }
      if (Array.isArray(tournMeta.rtdbDeletedMatches)) {
        for (let d = 0; d < tournMeta.rtdbDeletedMatches.length; d++) {
          const dm = String(tournMeta.rtdbDeletedMatches[d] || "").trim();
          if (dm && !lib.isForbiddenObjectKey(dm) && !lib.findEntityRecord($app, "match", tid, dm)) {
            b.patch[`tournaments/${slug}/matches/${dm}`] = null;
            if (hideLaterDays) {
              b.patch[`private_matches/${slug}/${dm}`] = null;
            }
          }
        }
      }

      if (!hideLaterDays) {
        b.patch[`private_matches/${slug}`] = null;
        if (cleanSettings.multiDayMatchPlay && cleanSettings.showDay2Public) {
          try {
            const dayMatches = $app.findRecordsByFilter(
              "matches",
              "tournament = {:tid} && day >= 2",
              "",
              500,
              0,
              { tid: tid }
            );
            for (let k = 0; k < dayMatches.length; k++) {
              const dm = dayMatches[k];
              const mid = String(dm.getString("match_id") || "").trim();
              if (!mid || lib.isForbiddenObjectKey(mid)) continue;
              b.patch[`tournaments/${slug}/matches/${mid}`] = sanitizeMatchForMirror(dm);
            }
          } catch (_) {}
        }
      } else if (cleanSettings.multiDayMatchPlay) {
        // Khi showDay2Public bị TẮT lại (re-hide), chủ động che kín lại các trận Day >= 2 trên public RTDB
        try {
          const dayMatches = $app.findRecordsByFilter(
            "matches",
            "tournament = {:tid} && day >= 2",
            "",
            500,
            0,
            { tid: tid }
          );
          for (let k = 0; k < dayMatches.length; k++) {
            const dm = dayMatches[k];
            const mid = String(dm.getString("match_id") || "").trim();
            if (!mid || lib.isForbiddenObjectKey(mid)) continue;
            const serialized = sanitizeMatchForMirror(dm);
            const redacted = lib.redactMatchForPrivacy(serialized);
            delete redacted.pbId;
            delete redacted.rev;
            b.patch[`tournaments/${slug}/matches/${mid}`] = redacted;
            b.patch[`private_matches/${slug}/${mid}`] = serialized;
          }
        } catch (_) {}
      }

      if (lib.isPeoriaFormat(cleanSettings.formatType)) {
        try {
          const peoriaFlights = $app.findRecordsByFilter(
            "flights",
            "tournament = {:tid}",
            "",
            500,
            0,
            { tid: tid }
          );
          for (let k = 0; k < peoriaFlights.length; k++) {
            const pf = peoriaFlights[k];
            const fid = String(pf.getString("flight_id") || "").trim();
            if (!fid || lib.isForbiddenObjectKey(fid)) continue;
            // Áp dụng đúng chế độ hiện/ẩn lại (re-hide) cho điểm Peoria trên public RTDB
            b.patch[`tournaments/${slug}/flights/${fid}`] = sanitizeFlightForMirror(pf, hidePeoria);
          }
        } catch (_) {}
      }
    }

    for (let k = 0; k < dirtyFlights.length; k++) {
      const fl = dirtyFlights[k];
      const fid = String(fl.getString("flight_id") || "").trim();
      if (!fid || lib.isForbiddenObjectKey(fid)) continue;
      const payload = sanitizeFlightForMirror(fl, hidePeoria);
      b.patch[`tournaments/${slug}/flights/${fid}`] = payload;
      b.patch[`tournaments/${slug}/updatedAt`] = Math.max(
        Number(b.patch[`tournaments/${slug}/updatedAt`]) || 0,
        Number(payload.updatedAt) || 0
      );
      trackFlight(b, fl.id, Number(fl.getInt("rev")) || 0);
    }

    for (let k = 0; k < dirtyMatches.length; k++) {
      const m = dirtyMatches[k];
      const mid = String(m.getString("match_id") || "").trim();
      if (!mid || lib.isForbiddenObjectKey(mid)) continue;
      const serialized = sanitizeMatchForMirror(m);
      if (hideLaterDays && Number(serialized.day) >= 2) {
        const redacted = lib.redactMatchForPrivacy(serialized);
        delete redacted.pbId;
        delete redacted.rev;
        b.patch[`tournaments/${slug}/matches/${mid}`] = redacted;
        b.patch[`private_matches/${slug}/${mid}`] = serialized;
      } else {
        b.patch[`tournaments/${slug}/matches/${mid}`] = serialized;
      }
      b.patch[`tournaments/${slug}/updatedAt`] = Math.max(
        Number(b.patch[`tournaments/${slug}/updatedAt`]) || 0,
        Number(serialized.updatedAt) || 0
      );
      trackMatch(b, m.id, Number(m.getInt("rev")) || 0);
    }
  }

  const slugs = Object.keys(bySlug);
  if (!slugs.length) return;

  const rootEndpoint = `${rtdbUrl}/${rtdbPath}.json?auth=${encodeURIComponent(rtdbSecret)}`;
  let succeededCount = 0;
  for (let i = 0; i < slugs.length; i++) {
    const slug = slugs[i];
    const bucket = bySlug[slug];

    // Chặn race condition nếu System Admin vừa gọi firebase-purge trong lúc cron đang chạy
    if (lib.readFirebasePurgeEpoch($app) !== startPurgeEpoch) {
      return;
    }
    const freshTourn = lib.findTournamentBySlug($app, slug);
    const freshSettings = freshTourn
      ? lib.sanitizeSettingsForPublic(lib.readJsonField(freshTourn, "settings", {}))
      : null;
    const freshMeta = freshTourn ? lib.readJsonField(freshTourn, "meta", {}) : {};
    const freshFinalFlushedAt = Number(freshMeta && freshMeta.rtdbFinalFlushedAt) || 0;
    const freshEverMirrored =
      (Number(freshTourn && freshTourn.getInt("mirroredRev")) || 0) > 0 ||
      Boolean(freshMeta && freshMeta.rtdbEverMirrored);
    if (
      !freshTourn ||
      lib.isTournamentMirrorPaused(freshTourn, freshSettings) ||
      (!lib.isMirrorEligibleStatus(freshSettings) &&
        !(isFinalFlushBySlug[slug] && freshEverMirrored && freshFinalFlushedAt <= 0))
    ) {
      continue;
    }

    try {
      const res = $http.send({
        url: rootEndpoint,
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(bucket.patch),
        timeout: 20
      });

      if (res.statusCode < 200 || res.statusCode >= 300) {
        $app.logger().error("dgl_mirror_rtdb failed", "slug", slug, "status", res.statusCode);
        continue;
      }

      succeededCount++;
      // Cập nhật đúng cột `mirroredRev` bằng SQL để KHÔNG ghi đè bản ghi cũ trong RAM lên điểm mới vừa lưu
      const nowFlushMs = Date.now();
      $app.runInTransaction((txApp) => {
        for (let j = 0; j < bucket.tournaments.length; j++) {
          const item = bucket.tournaments[j];
          txApp
            .db()
            .newQuery("UPDATE tournaments SET mirroredRev = {:rev} WHERE id = {:id} AND mirroredRev < {:rev}")
            .bind({ id: item.id, rev: item.rev })
            .execute();
        }
        if (isFinalFlushBySlug[slug]) {
          try {
            txApp
              .db()
              .newQuery(
                "UPDATE tournaments SET meta = json_set(COALESCE(NULLIF(meta, ''), '{}'), '$.rtdbFinalFlushedAt', {:ts}, '$.rtdbEverMirrored', json('true')) WHERE id = {:id}"
              )
              .bind({ id: freshTourn.id, ts: nowFlushMs })
              .execute();
          } catch (_) {}
        } else {
          try {
            if (freshFinalFlushedAt > 0) {
              txApp
                .db()
                .newQuery(
                  "UPDATE tournaments SET meta = json_set(json_remove(COALESCE(NULLIF(meta, ''), '{}'), '$.rtdbFinalFlushedAt'), '$.rtdbEverMirrored', json('true')) WHERE id = {:id}"
                )
                .bind({ id: freshTourn.id })
                .execute();
            } else if (!freshMeta || !freshMeta.rtdbEverMirrored) {
              txApp
                .db()
                .newQuery(
                  "UPDATE tournaments SET meta = json_set(COALESCE(NULLIF(meta, ''), '{}'), '$.rtdbEverMirrored', json('true')) WHERE id = {:id}"
                )
                .bind({ id: freshTourn.id })
                .execute();
            }
          } catch (_) {}
        }
        for (let j = 0; j < bucket.flights.length; j++) {
          const item = bucket.flights[j];
          txApp
            .db()
            .newQuery("UPDATE flights SET mirroredRev = {:rev} WHERE id = {:id} AND mirroredRev < {:rev}")
            .bind({ id: item.id, rev: item.rev })
            .execute();
        }
        for (let j = 0; j < bucket.matches.length; j++) {
          const item = bucket.matches[j];
          txApp
            .db()
            .newQuery("UPDATE matches SET mirroredRev = {:rev} WHERE id = {:id} AND mirroredRev < {:rev}")
            .bind({ id: item.id, rev: item.rev })
            .execute();
        }
      });
    } catch (err) {
      $app.logger().error("dgl_mirror_rtdb exception", "slug", slug, "error", String(err));
    }
  }

  if (succeededCount > 0 && lib.readFirebasePurgeEpoch($app) === startPurgeEpoch) {
    try {
      const indexPatch = Object.create(null);
      indexPatch["system_config/tournaments_index"] =
        eligiblePortalItems.length > 0
          ? { initialized: true, items: eligiblePortalItems, updatedAt: Date.now() }
          : null;
      const idxRes = $http.send({
        url: rootEndpoint,
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(indexPatch),
        timeout: 15
      });
      if (idxRes.statusCode < 200 || idxRes.statusCode >= 300) {
        $app.logger().error("dgl_mirror_rtdb index sync failed", "status", idxRes.statusCode);
      }
    } catch (err) {
      $app.logger().error("dgl_mirror_rtdb index sync exception", "error", String(err));
    }
  }
});

cronAdd("dgl_cleanup_ops", "0 */6 * * *", () => {
  const opsCutoff = Date.now() - 48 * 60 * 60 * 1000;
  const presenceCutoff = Date.now() - 5 * 60 * 1000;

  try {
    const oldOps = $app.findRecordsByFilter("applied_ops", "appliedAt < {:cutoff}", "", 1000, 0, {
      cutoff: opsCutoff
    });
    for (let i = 0; i < oldOps.length; i++) {
      $app.delete(oldOps[i]);
    }
  } catch (_) {}

  try {
    const stalePresence = $app.findRecordsByFilter("presence", "lastSeen < {:cutoff}", "", 500, 0, {
      cutoff: presenceCutoff
    });
    for (let i = 0; i < stalePresence.length; i++) {
      $app.delete(stalePresence[i]);
    }
  } catch (_) {}

  try {
    const attemptsCutoff = Date.now() - 24 * 60 * 60 * 1000;
    $app
      .db()
      .newQuery("DELETE FROM pin_login_attempts WHERE lastAttemptAt < {:cutoff}")
      .bind({ cutoff: attemptsCutoff })
      .execute();
  } catch (_) {}
});
