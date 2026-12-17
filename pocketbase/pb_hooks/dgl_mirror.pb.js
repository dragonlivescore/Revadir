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
  const rtdbUrl = String($os.getenv("RTDB_URL") || "").trim().replace(/\/+$/, "");
  const rtdbPath = String($os.getenv("RTDB_PATH") || "dragon_livescore_tournament").trim().replace(/^\/+|\/+$/g, "");
  const rtdbSecret = String($os.getenv("RTDB_SECRET") || "").trim();

  // Chưa cấu hình `.env` -> bỏ qua êm ái, không spam log
  if (!rtdbUrl || !rtdbSecret) return;

  const dirtyTournaments = $app.findRecordsByFilter(
    "tournaments",
    "rev > mirroredRev",
    "",
    100,
    0
  );
  const dirtyFlights = $app.findRecordsByFilter(
    "flights",
    "rev > mirroredRev",
    "",
    500,
    0
  );
  const dirtyMatches = $app.findRecordsByFilter(
    "matches",
    "rev > mirroredRev",
    "",
    500,
    0
  );

  if (!dirtyTournaments.length && !dirtyFlights.length && !dirtyMatches.length) {
    return;
  }

  // Gom thay đổi theo từng slug giải đấu
  const bySlug = {};
  const settingsBySlug = {};
  const hideLaterDaysBySlug = {};
  const hidePeoriaBySlug = {};
  const ensureSlugPolicy = (slug) => {
    if (Object.prototype.hasOwnProperty.call(hideLaterDaysBySlug, slug)) {
      return hideLaterDaysBySlug[slug];
    }
    const tRec = lib.findTournamentBySlug($app, slug);
    const settings = tRec ? lib.sanitizeSettingsForPublic(lib.readJsonField(tRec, "settings", {})) : {};
    settingsBySlug[slug] = settings;
    const hide = lib.shouldHideMatchPlayLaterDays(settings);
    hideLaterDaysBySlug[slug] = hide;
    hidePeoriaBySlug[slug] = lib.shouldHidePeoriaResults(settings);
    return hide;
  };
  const ensureSlugPeoriaPolicy = (slug) => {
    if (Object.prototype.hasOwnProperty.call(hidePeoriaBySlug, slug)) {
      return hidePeoriaBySlug[slug];
    }
    let settings = settingsBySlug[slug];
    if (!settings) {
      const tRec = lib.findTournamentBySlug($app, slug);
      settings = tRec ? lib.sanitizeSettingsForPublic(lib.readJsonField(tRec, "settings", {})) : {};
      settingsBySlug[slug] = settings;
    }
    const hide = lib.shouldHidePeoriaResults(settings);
    hidePeoriaBySlug[slug] = hide;
    if (!Object.prototype.hasOwnProperty.call(hideLaterDaysBySlug, slug)) {
      hideLaterDaysBySlug[slug] = lib.shouldHideMatchPlayLaterDays(settings);
    }
    return hide;
  };
  const ensureBucket = (slug) => {
    if (!bySlug[slug]) {
      bySlug[slug] = {
        patch: {},
        tournaments: [],
        flights: [],
        matches: [],
        tournamentIds: {}
      };
    }
    return bySlug[slug];
  };

  const nowMs = Date.now();

  for (let i = 0; i < dirtyTournaments.length; i++) {
    const t = dirtyTournaments[i];
    const slug = t.getString("slug");
    if (!slug) continue;
    const b = ensureBucket(slug);
    const cleanSettings = lib.sanitizeSettingsForPublic(lib.readJsonField(t, "settings", {}));
    const hideLaterDays = lib.shouldHideMatchPlayLaterDays(cleanSettings);
    const hidePeoria = lib.shouldHidePeoriaResults(cleanSettings);
    settingsBySlug[slug] = cleanSettings;
    hideLaterDaysBySlug[slug] = hideLaterDays;
    hidePeoriaBySlug[slug] = hidePeoria;

    b.patch[`tournaments/${slug}/schemaVersion`] = Number(t.getInt("schemaVersion")) || 6;
    b.patch[`tournaments/${slug}/storageLayout`] = t.getString("storageLayout") || "sharded_v2";
    b.patch[`tournaments/${slug}/settings`] = hidePeoria
      ? lib.redactPeoriaSettingsForPublic(cleanSettings)
      : cleanSettings;
    b.patch[`tournaments/${slug}/updatedAt`] = Number(t.getFloat("updatedAt")) || nowMs;
    b.tournaments.push({ id: t.id, rev: t.getInt("rev") });
    b.tournamentIds[t.id] = true;

    if (!hideLaterDays) {
      b.patch[`private_matches/${slug}`] = null;
      // Khi showDay2Public vừa bật công khai, đồng bộ lại các trận Day >= 2 ra nhánh public RTDB
      if (cleanSettings.multiDayMatchPlay && cleanSettings.showDay2Public) {
        try {
          const dayMatches = $app.findRecordsByFilter(
            "matches",
            "tournament = {:tid} && day >= 2",
            "",
            500,
            0,
            { tid: t.id }
          );
          for (let k = 0; k < dayMatches.length; k++) {
            const dm = dayMatches[k];
            const mid = dm.getString("match_id");
            if (!mid) continue;
            const serialized = lib.serializeMatchRecord(dm);
            delete serialized.pbId;
            delete serialized.rev;
            b.patch[`tournaments/${slug}/matches/${mid}`] = serialized;
          }
        } catch (_) {}
      }
    }

    if (!hidePeoria && lib.isPeoriaFormat(cleanSettings.formatType)) {
      try {
        const peoriaFlights = $app.findRecordsByFilter(
          "flights",
          "tournament = {:tid}",
          "",
          500,
          0,
          { tid: t.id }
        );
        for (let k = 0; k < peoriaFlights.length; k++) {
          const pf = peoriaFlights[k];
          const fid = pf.getString("flight_id");
          if (!fid) continue;
          const serialized = lib.serializeFlightRecord(pf);
          delete serialized.pbId;
          delete serialized.rev;
          b.patch[`tournaments/${slug}/flights/${fid}`] = serialized;
        }
      } catch (_) {}
    }
  }

  for (let i = 0; i < dirtyFlights.length; i++) {
    const fl = dirtyFlights[i];
    const slug = fl.getString("slug");
    const fid = fl.getString("flight_id");
    if (!slug || !fid) continue;
    const b = ensureBucket(slug);
    const hidePeoria = ensureSlugPeoriaPolicy(slug);
    const serialized = lib.serializeFlightRecord(fl);
    delete serialized.pbId;
    delete serialized.rev;
    if (hidePeoria) {
      const redacted = lib.redactFlightForPeoriaPrivacy(serialized);
      delete redacted.pbId;
      delete redacted.rev;
      b.patch[`tournaments/${slug}/flights/${fid}`] = redacted;
    } else {
      b.patch[`tournaments/${slug}/flights/${fid}`] = serialized;
    }
    b.patch[`tournaments/${slug}/updatedAt`] = Math.max(
      Number(b.patch[`tournaments/${slug}/updatedAt`]) || 0,
      serialized.updatedAt || nowMs
    );
    b.flights.push({ id: fl.id, rev: fl.getInt("rev") });
  }

  for (let i = 0; i < dirtyMatches.length; i++) {
    const m = dirtyMatches[i];
    const slug = m.getString("slug");
    const mid = m.getString("match_id");
    if (!slug || !mid) continue;
    const b = ensureBucket(slug);
    const hideLaterDays = ensureSlugPolicy(slug);
    const serialized = lib.serializeMatchRecord(m);
    delete serialized.pbId;
    delete serialized.rev;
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
      serialized.updatedAt || nowMs
    );
    b.matches.push({ id: m.id, rev: m.getInt("rev") });
  }

  const slugs = Object.keys(bySlug);
  const rootEndpoint = `${rtdbUrl}/${rtdbPath}.json?auth=${encodeURIComponent(rtdbSecret)}`;
  for (let i = 0; i < slugs.length; i++) {
    const slug = slugs[i];
    const bucket = bySlug[slug];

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

      // Cập nhật đúng cột `mirroredRev` bằng SQL để KHÔNG ghi đè bản ghi cũ trong RAM lên điểm mới vừa lưu
      $app.runInTransaction((txApp) => {
        for (let j = 0; j < bucket.tournaments.length; j++) {
          const item = bucket.tournaments[j];
          txApp
            .db()
            .newQuery("UPDATE tournaments SET mirroredRev = {:rev} WHERE id = {:id} AND mirroredRev < {:rev}")
            .bind({ id: item.id, rev: item.rev })
            .execute();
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
});
