/// <reference path="../pb_data/types.d.ts" />
/**
 * ============================================================================
 * Dragon Golf Links — Fix Presence Self-Read & Goja hideLaterDays Backfill
 * ============================================================================
 * Dành cho DB VPS đang vận hành (đã chạy qua `1765800000_dgl_harden_rules.js`):
 *  1. Cho phép Caddie/Admin đọc lại đúng bản ghi `presence` của chính `uid` mình
 *     để heartbeat mỗi 45s cập nhật `lastSeen` thay vì vấp unique index HTTP 400.
 *  2. Phân trang backfill lại `hideLaterDays` từ `t.getString("settings")` (tránh
 *     lỗi đọc `types.JSONRaw` `[]byte` của Goja trên migration trước).
 */

migrate(
  (app) => {
    const IS_TOURNAMENT_ADMIN_CHILD =
      '@request.auth.collectionName = "admins" || (@request.auth.collectionName = "caddies" && @request.auth.role = "admin" && @request.auth.slug = slug && tournament.slug = slug)';
    const PRESENCE_READ_RULE =
      IS_TOURNAMENT_ADMIN_CHILD + ' || (@request.auth.id != "" && uid = @request.auth.id)';

    const logger = typeof app.logger === "function" ? app.logger() : null;
    const logErr = (msg, err) => {
      if (logger && typeof logger.error === "function") {
        logger.error(msg, "error", String(err));
      }
    };

    // 1. Sửa presence.listRule / viewRule
    try {
      const presenceCol = app.findCollectionByNameOrId("presence");
      if (presenceCol) {
        presenceCol.listRule = PRESENCE_READ_RULE;
        presenceCol.viewRule = PRESENCE_READ_RULE;
        app.save(presenceCol);
      }
    } catch (err) {
      logErr("dgl_fix_presence_and_backfill: update presence rules failed", err);
      throw err;
    }

    // 2. Backfill phân trang hideLaterDays chuẩn Goja (dùng getString cho cột JSON)
    try {
      const tournCol = app.findCollectionByNameOrId("tournaments");
      if (tournCol && !tournCol.fields.getByName("hideLaterDays")) {
        tournCol.fields.add(new BoolField({ name: "hideLaterDays" }));
        app.save(tournCol);
      }

      const PAGE_SIZE = 200;
      let offset = 0;
      while (offset < 10000) {
        const page = app.findRecordsByFilter("tournaments", "", "id", PAGE_SIZE, offset);
        if (!page || page.length === 0) break;

        for (let i = 0; i < page.length; i++) {
          const t = page[i];
          let rawSettings = {};
          try {
            const rawStr = typeof t.getString === "function" ? t.getString("settings") : "";
            if (rawStr && typeof rawStr === "string") {
              const parsed = JSON.parse(rawStr);
              if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
                rawSettings = parsed;
              }
            }
          } catch (parseErr) {
            logErr("dgl_fix_presence_and_backfill: parse settings failed", parseErr);
            rawSettings = {};
          }

          const fmt = String(rawSettings.formatType || "").trim().toLowerCase();
          const isStroke = fmt.indexOf("stroke_") === 0;
          const hideLaterDays = Boolean(!isStroke && rawSettings.multiDayMatchPlay && !rawSettings.showDay2Public);
          if (t.getBool("hideLaterDays") !== hideLaterDays) {
            t.set("hideLaterDays", hideLaterDays);
            app.save(t);
          }
        }

        if (page.length < PAGE_SIZE) break;
        offset += PAGE_SIZE;
      }
    } catch (err) {
      logErr("dgl_fix_presence_and_backfill: backfill hideLaterDays failed", err);
      throw err;
    }
  },
  (app) => {
    const IS_TOURNAMENT_ADMIN_CHILD =
      '@request.auth.collectionName = "admins" || (@request.auth.collectionName = "caddies" && @request.auth.role = "admin" && @request.auth.slug = slug && tournament.slug = slug)';
    try {
      const presenceCol = app.findCollectionByNameOrId("presence");
      if (presenceCol) {
        presenceCol.listRule = IS_TOURNAMENT_ADMIN_CHILD;
        presenceCol.viewRule = IS_TOURNAMENT_ADMIN_CHILD;
        app.save(presenceCol);
      }
    } catch (_) {}
  }
);
