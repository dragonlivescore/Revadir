/// <reference path="../pb_data/types.d.ts" />
/**
 * ============================================================================
 * Dragon Golf Links — Security Hardening Migration (PocketBase v0.40.6)
 * ============================================================================
 * Áp dụng cho các DB đã khởi tạo trước đó:
 *  1. Thêm trường `hideLaterDays` lên `tournaments` và backfill từ `settings`.
 *  2. Chặn filter/sort oracle trên `matches` khi `multiDayMatchPlay && !showDay2Public`.
 *  3. Khóa ghi trực tiếp `flights`, `matches`, `pin_claims` chỉ cho `admins`.
 *  4. Ràng buộc `tournament.slug = slug` và `role = @request.auth.role` để chống
 *     ghi chéo giải đấu và giả mạo audit_logs / presence.
 */

migrate(
  (app) => {
    const IS_SYSTEM_ADMIN = '@request.auth.collectionName = "admins"';
    const IS_TOURNAMENT_ADMIN_CHILD =
      '@request.auth.collectionName = "admins" || (@request.auth.collectionName = "caddies" && @request.auth.role = "admin" && @request.auth.slug = slug && tournament.slug = slug)';
    const MATCHES_PUBLIC_OR_ADMIN_RULE =
      'day < 2 || tournament.hideLaterDays != true || @request.auth.collectionName = "admins" || (@request.auth.collectionName = "caddies" && @request.auth.role = "admin" && @request.auth.slug = slug && tournament.slug = slug)';

    try {
      const tournCol = app.findCollectionByNameOrId("tournaments");
      if (tournCol && !tournCol.fields.getByName("hideLaterDays")) {
        tournCol.fields.add(new BoolField({ name: "hideLaterDays" }));
        app.save(tournCol);
      }

      // Backfill hideLaterDays cho toàn bộ giải đấu hiện có
      const allTournaments = app.findRecordsByFilter("tournaments", "", "", 500, 0);
      for (let i = 0; i < allTournaments.length; i++) {
        const t = allTournaments[i];
        let rawSettings = {};
        try {
          const val = typeof t.getString === "function" ? t.getString("settings") : t.get("settings");
          if (typeof val === "string") {
            rawSettings = val ? JSON.parse(val) : {};
          } else if (val && typeof val === "object") {
            rawSettings = JSON.parse(JSON.stringify(val));
          }
        } catch (_) {
          rawSettings = {};
        }
        const fmt = String(rawSettings?.formatType || "");
        const isStroke = fmt.indexOf("stroke_") === 0;
        const hideLaterDays = Boolean(!isStroke && rawSettings?.multiDayMatchPlay && !rawSettings?.showDay2Public);
        if (t.getBool("hideLaterDays") !== hideLaterDays) {
          t.set("hideLaterDays", hideLaterDays);
          app.save(t);
        }
      }
    } catch (_) {}

    const patchRules = (name, rules) => {
      try {
        const col = app.findCollectionByNameOrId(name);
        if (!col) return;
        Object.keys(rules).forEach((k) => {
          col[k] = rules[k];
        });
        app.save(col);
      } catch (_) {}
    };

    patchRules("flights", {
      createRule: IS_SYSTEM_ADMIN,
      updateRule: IS_SYSTEM_ADMIN,
      deleteRule: IS_SYSTEM_ADMIN
    });

    patchRules("matches", {
      listRule: MATCHES_PUBLIC_OR_ADMIN_RULE,
      viewRule: MATCHES_PUBLIC_OR_ADMIN_RULE,
      createRule: IS_SYSTEM_ADMIN,
      updateRule: IS_SYSTEM_ADMIN,
      deleteRule: IS_SYSTEM_ADMIN
    });

    patchRules("pin_claims", {
      listRule: null,
      viewRule: null,
      createRule: IS_SYSTEM_ADMIN,
      updateRule: IS_SYSTEM_ADMIN,
      deleteRule: IS_SYSTEM_ADMIN
    });

    patchRules("private_pins", {
      listRule: IS_TOURNAMENT_ADMIN_CHILD,
      viewRule: IS_TOURNAMENT_ADMIN_CHILD,
      createRule: IS_TOURNAMENT_ADMIN_CHILD,
      updateRule: IS_TOURNAMENT_ADMIN_CHILD,
      deleteRule: IS_TOURNAMENT_ADMIN_CHILD
    });

    patchRules("tournament_backups", {
      listRule: IS_TOURNAMENT_ADMIN_CHILD,
      viewRule: IS_TOURNAMENT_ADMIN_CHILD,
      createRule: IS_TOURNAMENT_ADMIN_CHILD,
      updateRule: IS_TOURNAMENT_ADMIN_CHILD,
      deleteRule: IS_TOURNAMENT_ADMIN_CHILD
    });

    patchRules("audit_logs", {
      listRule: IS_TOURNAMENT_ADMIN_CHILD,
      viewRule: IS_TOURNAMENT_ADMIN_CHILD,
      createRule:
        '@request.auth.id != "" && actorUid = @request.auth.id && tournament.slug = slug && (@request.auth.collectionName = "admins" || (@request.auth.collectionName = "caddies" && @request.auth.slug = slug && role = @request.auth.role))',
      updateRule: null,
      deleteRule: null
    });

    patchRules("presence", {
      listRule: IS_TOURNAMENT_ADMIN_CHILD + ' || (@request.auth.id != "" && uid = @request.auth.id)',
      viewRule: IS_TOURNAMENT_ADMIN_CHILD + ' || (@request.auth.id != "" && uid = @request.auth.id)',
      createRule:
        '@request.auth.id != "" && uid = @request.auth.id && tournament.slug = slug && (@request.auth.collectionName = "admins" || (@request.auth.collectionName = "caddies" && @request.auth.slug = slug && role = @request.auth.role))',
      updateRule:
        '@request.auth.id != "" && uid = @request.auth.id && tournament.slug = slug && (@request.auth.collectionName = "admins" || (@request.auth.collectionName = "caddies" && @request.auth.slug = slug && role = @request.auth.role))',
      deleteRule: '@request.auth.id != "" && (uid = @request.auth.id || @request.auth.collectionName = "admins")'
    });
  },
  (app) => {
    const IS_TOURNAMENT_ADMIN =
      '@request.auth.collectionName = "admins" || (@request.auth.collectionName = "caddies" && @request.auth.role = "admin" && @request.auth.slug = slug)';
    const revert = (name, rules) => {
      try {
        const col = app.findCollectionByNameOrId(name);
        if (!col) return;
        Object.keys(rules).forEach((k) => {
          col[k] = rules[k];
        });
        app.save(col);
      } catch (_) {}
    };

    revert("flights", {
      createRule: IS_TOURNAMENT_ADMIN,
      updateRule: IS_TOURNAMENT_ADMIN,
      deleteRule: IS_TOURNAMENT_ADMIN
    });
    revert("matches", {
      listRule: "",
      viewRule: "",
      createRule: IS_TOURNAMENT_ADMIN,
      updateRule: IS_TOURNAMENT_ADMIN,
      deleteRule: IS_TOURNAMENT_ADMIN
    });
    revert("pin_claims", {
      createRule: IS_TOURNAMENT_ADMIN,
      updateRule: IS_TOURNAMENT_ADMIN,
      deleteRule: IS_TOURNAMENT_ADMIN
    });
    revert("private_pins", {
      listRule: IS_TOURNAMENT_ADMIN,
      viewRule: IS_TOURNAMENT_ADMIN,
      createRule: IS_TOURNAMENT_ADMIN,
      updateRule: IS_TOURNAMENT_ADMIN,
      deleteRule: IS_TOURNAMENT_ADMIN
    });
    revert("tournament_backups", {
      listRule: IS_TOURNAMENT_ADMIN,
      viewRule: IS_TOURNAMENT_ADMIN,
      createRule: IS_TOURNAMENT_ADMIN,
      updateRule: IS_TOURNAMENT_ADMIN,
      deleteRule: IS_TOURNAMENT_ADMIN
    });
    revert("audit_logs", {
      listRule: IS_TOURNAMENT_ADMIN,
      viewRule: IS_TOURNAMENT_ADMIN,
      createRule:
        '@request.auth.id != "" && actorUid = @request.auth.id && (@request.auth.collectionName = "admins" || (@request.auth.collectionName = "caddies" && @request.auth.slug = slug))'
    });
    revert("presence", {
      listRule: IS_TOURNAMENT_ADMIN,
      viewRule: IS_TOURNAMENT_ADMIN,
      createRule: '@request.auth.id != "" && uid = @request.auth.id',
      updateRule: '@request.auth.id != "" && uid = @request.auth.id'
    });
    try {
      const tournCol = app.findCollectionByNameOrId("tournaments");
      if (tournCol && tournCol.fields.getByName("hideLaterDays")) {
        tournCol.fields.removeByName("hideLaterDays");
        app.save(tournCol);
      }
    } catch (_) {}
  }
);
