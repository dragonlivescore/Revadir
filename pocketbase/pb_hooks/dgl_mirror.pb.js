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
  const ensureBucket = (slug) => {
    if (!bySlug[slug]) {
      bySlug[slug] = {
        patch: {},
        tournaments: [],
        flights: [],
        matches: []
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
    b.patch["schemaVersion"] = Number(t.getInt("schemaVersion")) || 6;
    b.patch["storageLayout"] = t.getString("storageLayout") || "sharded_v2";
    b.patch["settings"] = lib.sanitizeSettingsForPublic(lib.readJsonField(t, "settings", {}));
    b.patch["updatedAt"] = Number(t.getFloat("updatedAt")) || nowMs;
    b.tournaments.push({ rec: t, rev: t.getInt("rev") });
  }

  for (let i = 0; i < dirtyFlights.length; i++) {
    const fl = dirtyFlights[i];
    const slug = fl.getString("slug");
    const fid = fl.getString("flight_id");
    if (!slug || !fid) continue;
    const b = ensureBucket(slug);
    const serialized = lib.serializeFlightRecord(fl);
    delete serialized.pbId;
    delete serialized.rev;
    b.patch[`flights/${fid}`] = serialized;
    b.patch["updatedAt"] = Math.max(Number(b.patch["updatedAt"]) || 0, serialized.updatedAt || nowMs);
    b.flights.push({ rec: fl, rev: fl.getInt("rev") });
  }

  for (let i = 0; i < dirtyMatches.length; i++) {
    const m = dirtyMatches[i];
    const slug = m.getString("slug");
    const mid = m.getString("match_id");
    if (!slug || !mid) continue;
    const b = ensureBucket(slug);
    const serialized = lib.serializeMatchRecord(m);
    delete serialized.pbId;
    delete serialized.rev;
    b.patch[`matches/${mid}`] = serialized;
    b.patch["updatedAt"] = Math.max(Number(b.patch["updatedAt"]) || 0, serialized.updatedAt || nowMs);
    b.matches.push({ rec: m, rev: m.getInt("rev") });
  }

  const slugs = Object.keys(bySlug);
  for (let i = 0; i < slugs.length; i++) {
    const slug = slugs[i];
    const bucket = bySlug[slug];
    const endpoint = `${rtdbUrl}/${rtdbPath}/tournaments/${encodeURIComponent(slug)}.json?auth=${encodeURIComponent(rtdbSecret)}`;

    try {
      const res = $http.send({
        url: endpoint,
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(bucket.patch),
        timeout: 20
      });

      if (res.statusCode < 200 || res.statusCode >= 300) {
        $app.logger().error("dgl_mirror_rtdb failed", "slug", slug, "status", res.statusCode);
        continue;
      }

      // Đánh dấu mirroredRev = rev đã gửi thành công (không làm tăng rev)
      $app.runInTransaction((txApp) => {
        for (let j = 0; j < bucket.tournaments.length; j++) {
          const item = bucket.tournaments[j];
          item.rec.set("mirroredRev", item.rev);
          txApp.save(item.rec);
        }
        for (let j = 0; j < bucket.flights.length; j++) {
          const item = bucket.flights[j];
          item.rec.set("mirroredRev", item.rev);
          txApp.save(item.rec);
        }
        for (let j = 0; j < bucket.matches.length; j++) {
          const item = bucket.matches[j];
          item.rec.set("mirroredRev", item.rev);
          txApp.save(item.rec);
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
