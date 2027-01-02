/// <reference path="../pb_data/types.d.ts" />
/**
 * ============================================================================
 * Dragon Golf Links — Harden Peoria Privacy (Close REST Filter Oracle)
 * ============================================================================
 * Dành cho DB VPS đang vận hành:
 *  1. Thêm cột bool `hidePeoria` lên `tournaments` và backfill phân trang bằng
 *     `t.getString("settings")` chuẩn Goja (tránh lỗi `types.JSONRaw` `[]byte`).
 *  2. Siết `listRule`/`viewRule` trên `tournaments` và `flights` để chặn khách
 *     công khai dò hố ẩn / điểm Peoria bằng SQL WHERE/ORDER BY oracle.
 */

migrate(
  (app) => {
    const IS_TOURNAMENT_ADMIN =
      '@request.auth.collectionName = "admins" || (@request.auth.collectionName = "caddies" && @request.auth.role = "admin" && @request.auth.slug = slug)';
    const IS_TOURNAMENT_ADMIN_CHILD =
      '@request.auth.collectionName = "admins" || (@request.auth.collectionName = "caddies" && @request.auth.role = "admin" && @request.auth.slug = slug && tournament.slug = slug)';

    const isPeoriaFmt = (fmt) => {
      const f = String(fmt || "").trim().toLowerCase();
      return f === "stroke_peoria" || f === "stroke_double_peoria" || f === "stroke_modified_peoria";
    };
    const shouldHidePeoria = (s) => {
      if (!s || typeof s !== "object") return false;
      if (!isPeoriaFmt(s.formatType)) return false;
      const status = String(s.resultStatus || "").trim().toUpperCase();
      if (status === "OFFICIAL" || status === "ARCHIVED") return false;
      const pCfg = s.peoriaConfig && typeof s.peoriaConfig === "object" ? s.peoriaConfig : {};
      return !pCfg.revealPublic;
    };

    const logger = typeof app.logger === "function" ? app.logger() : null;
    const logErr = (msg, err) => {
      if (logger && typeof logger.error === "function") {
        logger.error(msg, "error", String(err));
      }
    };

    // 1. Thêm trường hidePeoria và backfill phân trang
    try {
      const tournCol = app.findCollectionByNameOrId("tournaments");
      if (!tournCol) {
        throw new Error("Missing tournaments collection");
      }
      if (!tournCol.fields.getByName("hidePeoria")) {
        tournCol.fields.add(new BoolField({ name: "hidePeoria" }));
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
            logErr("dgl_harden_peoria_privacy: parse settings failed", parseErr);
            rawSettings = {};
          }
          const hidePeoria = shouldHidePeoria(rawSettings);
          if (t.getBool("hidePeoria") !== hidePeoria) {
            t.set("hidePeoria", hidePeoria);
            app.save(t);
          }
        }

        if (page.length < PAGE_SIZE) break;
        offset += PAGE_SIZE;
      }

      // 2. Siết rule REST trên tournaments & flights
      const freshTournCol = app.findCollectionByNameOrId("tournaments");
      freshTournCol.listRule = `(isPublicOnPortal = true && hidePeoria != true) || ${IS_TOURNAMENT_ADMIN}`;
      freshTournCol.viewRule = `hidePeoria != true || ${IS_TOURNAMENT_ADMIN}`;
      app.save(freshTournCol);

      const flightsCol = app.findCollectionByNameOrId("flights");
      if (flightsCol) {
        flightsCol.listRule = `tournament.hidePeoria != true || ${IS_TOURNAMENT_ADMIN_CHILD}`;
        flightsCol.viewRule = `tournament.hidePeoria != true || ${IS_TOURNAMENT_ADMIN_CHILD}`;
        app.save(flightsCol);
      }
    } catch (err) {
      logErr("dgl_harden_peoria_privacy: migration failed", err);
      throw err;
    }
  },
  (app) => {
    const IS_TOURNAMENT_ADMIN =
      '@request.auth.collectionName = "admins" || (@request.auth.collectionName = "caddies" && @request.auth.role = "admin" && @request.auth.slug = slug)';
    try {
      const tournCol = app.findCollectionByNameOrId("tournaments");
      if (tournCol) {
        tournCol.listRule = `isPublicOnPortal = true || ${IS_TOURNAMENT_ADMIN}`;
        tournCol.viewRule = "";
        if (tournCol.fields.getByName("hidePeoria")) {
          tournCol.fields.removeByName("hidePeoria");
        }
        app.save(tournCol);
      }
      const flightsCol = app.findCollectionByNameOrId("flights");
      if (flightsCol) {
        flightsCol.listRule = "";
        flightsCol.viewRule = "";
        app.save(flightsCol);
      }
    } catch (_) {}
  }
);
