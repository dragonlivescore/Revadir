/// <reference path="../pb_data/types.d.ts" />
/**
 * ============================================================================
 * Dragon Golf Links Live Score — PocketBase v0.40.6 Initial Schema Migration
 * ============================================================================
 * Tương thích 1:1 với cấu trúc `sharded_v2` trên RTDB / Firestore:
 *   - admins             (auth: tài khoản BTC đăng nhập email/password)
 *   - tournaments        (base: cấu hình giải đấu, branding, settings công khai)
 *   - flights            (base: nhóm đấu gậy, scores JSON)
 *   - matches            (base: trận đấu đối kháng, holes JSON)
 *   - pin_claims         (base: bảng tra cứu SHA-256 PIN — chỉ server hook đọc)
 *   - private_pins       (base: kho PIN giải đấu — chỉ Admin)
 *   - caddies            (auth: phiên đăng nhập PIN do /api/dgl/pin-login cấp token)
 *   - audit_logs         (base: nhật ký sửa điểm append-only bất biến)
 *   - tournament_backups (base: snapshot JSON sao lưu của Admin)
 *   - presence           (base: theo dõi kết nối Caddie/Admin đang hoạt động)
 *   - applied_ops        (base: bảng chống ghi trùng opId cho hàng đợi offline)
 */

migrate(
  (app) => {
    const upsertCollection = (config) => {
      try {
        const existing = app.findCollectionByNameOrId(config.name);
        if (existing) return existing;
      } catch (_) {
        // Collection chưa tồn tại -> tạo mới
      }
      const col = new Collection(config);
      app.save(col);
      return app.findCollectionByNameOrId(config.name);
    };

    const IS_SYSTEM_ADMIN = '@request.auth.collectionName = "admins"';
    const IS_TOURNAMENT_ADMIN =
      '@request.auth.collectionName = "admins" || (@request.auth.collectionName = "caddies" && @request.auth.role = "admin" && @request.auth.slug = slug)';
    const IS_TOURNAMENT_ADMIN_CHILD =
      '@request.auth.collectionName = "admins" || (@request.auth.collectionName = "caddies" && @request.auth.role = "admin" && @request.auth.slug = slug && tournament.slug = slug)';
    const MATCHES_PUBLIC_OR_ADMIN_RULE =
      'day < 2 || tournament.hideLaterDays != true || @request.auth.collectionName = "admins" || (@request.auth.collectionName = "caddies" && @request.auth.role = "admin" && @request.auth.slug = slug && tournament.slug = slug)';

    // 1. admins (auth collection — BTC đăng nhập email + password)
    upsertCollection({
      type: "auth",
      name: "admins",
      listRule: IS_SYSTEM_ADMIN,
      viewRule: `@request.auth.id = id || ${IS_SYSTEM_ADMIN}`,
      createRule: null,
      updateRule: null,
      deleteRule: null,
      passwordAuth: {
        enabled: true,
        identityFields: ["email"]
      },
      fields: [
        { name: "displayName", type: "text", max: 120 },
        { name: "isSystemAdmin", type: "bool" }
      ]
    });

    // 2. tournaments (cấu hình giải đấu — KHÔNG lưu adminPin trong settings)
    const tournaments = upsertCollection({
      type: "base",
      name: "tournaments",
      listRule: `(isPublicOnPortal = true && hidePeoria != true) || ${IS_TOURNAMENT_ADMIN}`,
      viewRule: `hidePeoria != true || ${IS_TOURNAMENT_ADMIN}`,
      createRule: IS_SYSTEM_ADMIN,
      updateRule: IS_SYSTEM_ADMIN,
      deleteRule: IS_SYSTEM_ADMIN,
      fields: [
        { name: "slug", type: "text", required: true, min: 1, max: 120 },
        { name: "schemaVersion", type: "number", onlyInt: true },
        { name: "storageLayout", type: "text", max: 40 },
        { name: "isPublicOnPortal", type: "bool" },
        { name: "hideLaterDays", type: "bool" },
        { name: "hidePeoria", type: "bool" },
        { name: "settings", type: "json", maxSize: 5242880 },
        { name: "meta", type: "json", maxSize: 2097152 },
        { name: "updatedAt", type: "number" },
        { name: "rev", type: "number", onlyInt: true },
        { name: "mirroredRev", type: "number", onlyInt: true }
      ],
      indexes: [
        "CREATE UNIQUE INDEX idx_dgl_tournaments_slug ON tournaments (slug)",
        "CREATE INDEX idx_dgl_tournaments_portal ON tournaments (isPublicOnPortal, updatedAt)"
      ]
    });

    // 3. flights (Đấu gậy — ghi điểm nguyên tử qua /api/dgl/* hooks)
    upsertCollection({
      type: "base",
      name: "flights",
      listRule: `tournament.hidePeoria != true || ${IS_TOURNAMENT_ADMIN_CHILD}`,
      viewRule: `tournament.hidePeoria != true || ${IS_TOURNAMENT_ADMIN_CHILD}`,
      createRule: IS_SYSTEM_ADMIN,
      updateRule: IS_SYSTEM_ADMIN,
      deleteRule: IS_SYSTEM_ADMIN,
      fields: [
        {
          name: "tournament",
          type: "relation",
          required: true,
          maxSelect: 1,
          collectionId: tournaments.id,
          cascadeDelete: true
        },
        { name: "slug", type: "text", required: true, max: 120 },
        { name: "flight_id", type: "text", required: true, max: 80 },
        { name: "order", type: "number" },
        { name: "day", type: "number", onlyInt: true },
        { name: "flightNumber", type: "number", onlyInt: true },
        { name: "flightName", type: "text", max: 120 },
        { name: "teeTime", type: "text", max: 40 },
        { name: "courseCombo", type: "text", max: 20 },
        { name: "startHole", type: "number", onlyInt: true },
        { name: "startHoleExplicit", type: "bool" },
        { name: "locked", type: "bool" },
        { name: "adminUnlockedOverride", type: "bool" },
        { name: "finishedAt", type: "number" },
        { name: "players", type: "json", maxSize: 1048576 },
        { name: "scores", type: "json", maxSize: 1048576 },
        { name: "updatedAt", type: "number" },
        { name: "rev", type: "number", onlyInt: true },
        { name: "mirroredRev", type: "number", onlyInt: true }
      ],
      indexes: [
        "CREATE UNIQUE INDEX idx_dgl_flights_tourn_fid ON flights (tournament, flight_id)",
        "CREATE INDEX idx_dgl_flights_slug_fid ON flights (slug, flight_id)",
        "CREATE INDEX idx_dgl_flights_mirror ON flights (rev, mirroredRev)"
      ]
    });

    // 4. matches (Đối kháng — ghi điểm nguyên tử qua /api/dgl/* hooks)
    upsertCollection({
      type: "base",
      name: "matches",
      listRule: MATCHES_PUBLIC_OR_ADMIN_RULE,
      viewRule: MATCHES_PUBLIC_OR_ADMIN_RULE,
      createRule: IS_SYSTEM_ADMIN,
      updateRule: IS_SYSTEM_ADMIN,
      deleteRule: IS_SYSTEM_ADMIN,
      fields: [
        {
          name: "tournament",
          type: "relation",
          required: true,
          maxSelect: 1,
          collectionId: tournaments.id,
          cascadeDelete: true
        },
        { name: "slug", type: "text", required: true, max: 120 },
        { name: "match_id", type: "text", required: true, max: 80 },
        { name: "order", type: "number" },
        { name: "day", type: "number", onlyInt: true },
        { name: "matchNumber", type: "number", onlyInt: true },
        { name: "format", type: "text", max: 60 },
        { name: "teeTime", type: "text", max: 40 },
        { name: "courseCombo", type: "text", max: 20 },
        { name: "startHole", type: "number", onlyInt: true },
        { name: "startHoleExplicit", type: "bool" },
        { name: "teamAPlayers", type: "json", maxSize: 262144 },
        { name: "teamBPlayers", type: "json", maxSize: 262144 },
        { name: "startingUp", type: "number" },
        { name: "locked", type: "bool" },
        { name: "adminUnlockedOverride", type: "bool" },
        { name: "finishedAt", type: "number" },
        { name: "holes", type: "json", maxSize: 262144 },
        { name: "updatedAt", type: "number" },
        { name: "rev", type: "number", onlyInt: true },
        { name: "mirroredRev", type: "number", onlyInt: true }
      ],
      indexes: [
        "CREATE UNIQUE INDEX idx_dgl_matches_tourn_mid ON matches (tournament, match_id)",
        "CREATE INDEX idx_dgl_matches_slug_mid ON matches (slug, match_id)",
        "CREATE INDEX idx_dgl_matches_mirror ON matches (rev, mirroredRev)"
      ]
    });

    // 5. pin_claims (bảng tra cứu băm SHA-256 PIN — cấm public đọc & cấm ghi trực tiếp qua REST)
    upsertCollection({
      type: "base",
      name: "pin_claims",
      listRule: null,
      viewRule: null,
      createRule: IS_SYSTEM_ADMIN,
      updateRule: IS_SYSTEM_ADMIN,
      deleteRule: IS_SYSTEM_ADMIN,
      fields: [
        {
          name: "tournament",
          type: "relation",
          required: true,
          maxSelect: 1,
          collectionId: tournaments.id,
          cascadeDelete: true
        },
        { name: "slug", type: "text", required: true, max: 120 },
        { name: "pin_hash", type: "text", required: true, min: 64, max: 64 },
        { name: "role", type: "select", required: true, maxSelect: 1, values: ["caddie", "admin"] },
        { name: "entityType", type: "select", required: true, maxSelect: 1, values: ["flight", "match", "tournament"] },
        { name: "entityId", type: "text", required: true, max: 80 },
        { name: "updatedAt", type: "number" }
      ],
      indexes: [
        "CREATE UNIQUE INDEX idx_dgl_pin_claims_slug_hash ON pin_claims (slug, pin_hash)",
        "CREATE INDEX idx_dgl_pin_claims_tourn ON pin_claims (tournament)"
      ]
    });

    // 6. private_pins (kho PIN hiển thị cho Admin)
    upsertCollection({
      type: "base",
      name: "private_pins",
      listRule: IS_TOURNAMENT_ADMIN_CHILD,
      viewRule: IS_TOURNAMENT_ADMIN_CHILD,
      createRule: IS_TOURNAMENT_ADMIN_CHILD,
      updateRule: IS_TOURNAMENT_ADMIN_CHILD,
      deleteRule: IS_TOURNAMENT_ADMIN_CHILD,
      fields: [
        {
          name: "tournament",
          type: "relation",
          required: true,
          maxSelect: 1,
          collectionId: tournaments.id,
          cascadeDelete: true
        },
        { name: "slug", type: "text", required: true, max: 120 },
        { name: "data", type: "json", maxSize: 2097152 },
        { name: "updatedAt", type: "number" }
      ],
      indexes: ["CREATE UNIQUE INDEX idx_dgl_private_pins_slug ON private_pins (slug)"]
    });

    // 7. caddies (auth collection — chỉ cấp token qua POST /api/dgl/pin-login)
    upsertCollection({
      type: "auth",
      name: "caddies",
      listRule: IS_SYSTEM_ADMIN,
      viewRule: `@request.auth.id = id || ${IS_SYSTEM_ADMIN}`,
      createRule: null,
      updateRule: null,
      deleteRule: IS_SYSTEM_ADMIN,
      passwordAuth: {
        enabled: false
      },
      fields: [
        {
          name: "tournament",
          type: "relation",
          required: true,
          maxSelect: 1,
          collectionId: tournaments.id,
          cascadeDelete: true
        },
        { name: "slug", type: "text", required: true, max: 120 },
        { name: "pin_hash", type: "text", required: true, min: 64, max: 64 },
        { name: "role", type: "select", required: true, maxSelect: 1, values: ["caddie", "admin"] },
        { name: "entityType", type: "select", required: true, maxSelect: 1, values: ["flight", "match", "tournament"] },
        { name: "entityId", type: "text", required: true, max: 80 }
      ],
      indexes: ["CREATE UNIQUE INDEX idx_dgl_caddies_slug_hash ON caddies (slug, pin_hash)"]
    });

    // 8. audit_logs (nhật ký sửa điểm bất biến — chỉ thêm mới, không sửa/xóa)
    upsertCollection({
      type: "base",
      name: "audit_logs",
      listRule: IS_TOURNAMENT_ADMIN_CHILD,
      viewRule: IS_TOURNAMENT_ADMIN_CHILD,
      createRule:
        '@request.auth.id != "" && actorUid = @request.auth.id && tournament.slug = slug && (@request.auth.collectionName = "admins" || (@request.auth.collectionName = "caddies" && @request.auth.slug = slug && role = @request.auth.role && (@request.auth.role = "admin" || (entityType = @request.auth.entityType && entityId = @request.auth.entityId))))',
      updateRule: null,
      deleteRule: null,
      fields: [
        {
          name: "tournament",
          type: "relation",
          required: true,
          maxSelect: 1,
          collectionId: tournaments.id,
          cascadeDelete: true
        },
        { name: "slug", type: "text", required: true, max: 120 },
        { name: "eventId", type: "text", required: true, max: 120 },
        { name: "actorUid", type: "text", required: true, max: 120 },
        { name: "actorLabel", type: "text", max: 160 },
        { name: "role", type: "select", required: true, maxSelect: 1, values: ["caddie", "admin"] },
        { name: "action", type: "text", max: 80 },
        { name: "entityType", type: "text", max: 40 },
        { name: "entityId", type: "text", max: 80 },
        { name: "clientTimestamp", type: "number" },
        { name: "payload", type: "json", maxSize: 32768 }
      ],
      indexes: [
        "CREATE UNIQUE INDEX idx_dgl_audit_slug_event ON audit_logs (slug, eventId)",
        "CREATE INDEX idx_dgl_audit_slug_ts ON audit_logs (slug, clientTimestamp)",
        "CREATE INDEX idx_dgl_audit_slug_entity ON audit_logs (slug, entityId)"
      ]
    });

    // 9. tournament_backups (snapshot JSON của Admin)
    upsertCollection({
      type: "base",
      name: "tournament_backups",
      listRule: IS_TOURNAMENT_ADMIN_CHILD,
      viewRule: IS_TOURNAMENT_ADMIN_CHILD,
      createRule: IS_TOURNAMENT_ADMIN_CHILD,
      updateRule: IS_TOURNAMENT_ADMIN_CHILD,
      deleteRule: IS_TOURNAMENT_ADMIN_CHILD,
      fields: [
        {
          name: "tournament",
          type: "relation",
          required: true,
          maxSelect: 1,
          collectionId: tournaments.id,
          cascadeDelete: true
        },
        { name: "slug", type: "text", required: true, max: 120 },
        { name: "backupId", type: "text", required: true, max: 120 },
        { name: "label", type: "text", max: 200 },
        { name: "createdAt", type: "number" },
        { name: "createdBy", type: "text", max: 160 },
        { name: "snapshot", type: "json", maxSize: 10485760 }
      ],
      indexes: [
        "CREATE UNIQUE INDEX idx_dgl_backups_slug_bid ON tournament_backups (slug, backupId)",
        "CREATE INDEX idx_dgl_backups_slug_created ON tournament_backups (slug, createdAt)"
      ]
    });

    // 10. presence (đếm kết nối Caddie/Admin đang hoạt động)
    upsertCollection({
      type: "base",
      name: "presence",
      listRule: IS_TOURNAMENT_ADMIN_CHILD + ' || (@request.auth.id != "" && uid = @request.auth.id)',
      viewRule: IS_TOURNAMENT_ADMIN_CHILD + ' || (@request.auth.id != "" && uid = @request.auth.id)',
      createRule:
        '@request.auth.id != "" && uid = @request.auth.id && tournament.slug = slug && (@request.auth.collectionName = "admins" || (@request.auth.collectionName = "caddies" && @request.auth.slug = slug && role = @request.auth.role && (@request.auth.role = "admin" || ((entityType = "" || entityType = @request.auth.entityType) && (entityId = "" || entityId = @request.auth.entityId)))))',
      updateRule:
        '@request.auth.id != "" && uid = @request.auth.id && (@request.body.uid:isset = false || @request.body.uid = @request.auth.id) && tournament.slug = slug && (@request.body.slug:isset = false || @request.body.slug = slug) && (@request.auth.collectionName = "admins" || (@request.auth.collectionName = "caddies" && @request.auth.slug = slug && role = @request.auth.role && (@request.body.role:isset = false || @request.body.role = @request.auth.role) && (@request.auth.role = "admin" || ((@request.body.entityType:isset = false || @request.body.entityType = "" || @request.body.entityType = @request.auth.entityType) && (@request.body.entityId:isset = false || @request.body.entityId = "" || @request.body.entityId = @request.auth.entityId)))))',
      deleteRule: '@request.auth.id != "" && (uid = @request.auth.id || @request.auth.collectionName = "admins")',
      fields: [
        {
          name: "tournament",
          type: "relation",
          required: true,
          maxSelect: 1,
          collectionId: tournaments.id,
          cascadeDelete: true
        },
        { name: "slug", type: "text", required: true, max: 120 },
        { name: "sessionId", type: "text", required: true, max: 120 },
        { name: "role", type: "select", required: true, maxSelect: 1, values: ["caddie", "admin"] },
        { name: "uid", type: "text", required: true, max: 120 },
        { name: "entityType", type: "text", max: 40 },
        { name: "entityId", type: "text", max: 80 },
        { name: "lastSeen", type: "number" }
      ],
      indexes: [
        "CREATE UNIQUE INDEX idx_dgl_presence_slug_sid ON presence (slug, sessionId)",
        "CREATE INDEX idx_dgl_presence_slug_seen ON presence (slug, lastSeen)"
      ]
    });

    // 11. applied_ops (bảng chống ghi trùng opId cho offline-queue — chỉ server hook)
    upsertCollection({
      type: "base",
      name: "applied_ops",
      listRule: null,
      viewRule: null,
      createRule: null,
      updateRule: null,
      deleteRule: null,
      fields: [
        { name: "slug", type: "text", required: true, max: 120 },
        { name: "opId", type: "text", required: true, max: 160 },
        { name: "entityType", type: "text", max: 40 },
        { name: "entityId", type: "text", max: 80 },
        { name: "appliedAt", type: "number" }
      ],
      indexes: [
        "CREATE UNIQUE INDEX idx_dgl_ops_slug_opid ON applied_ops (slug, opId)",
        "CREATE INDEX idx_dgl_ops_applied ON applied_ops (appliedAt)"
      ]
    });

    // 12. pin_login_attempts (chống brute-force mã PIN — chỉ server hook)
    upsertCollection({
      type: "base",
      name: "pin_login_attempts",
      listRule: null,
      viewRule: null,
      createRule: null,
      updateRule: null,
      deleteRule: null,
      fields: [
        { name: "scope_key", type: "text", required: true, min: 1, max: 160 },
        { name: "slug", type: "text", max: 120 },
        { name: "failCount", type: "number", onlyInt: true },
        { name: "lastAttemptAt", type: "number" },
        { name: "lockedUntil", type: "number" }
      ],
      indexes: [
        "CREATE UNIQUE INDEX idx_dgl_pin_attempts_scope ON pin_login_attempts (scope_key)",
        "CREATE INDEX idx_dgl_pin_attempts_last ON pin_login_attempts (lastAttemptAt)"
      ]
    });
  },
  (app) => {
    const names = [
      "pin_login_attempts",
      "applied_ops",
      "presence",
      "tournament_backups",
      "audit_logs",
      "caddies",
      "private_pins",
      "pin_claims",
      "matches",
      "flights",
      "tournaments",
      "admins"
    ];
    for (let i = 0; i < names.length; i++) {
      try {
        const col = app.findCollectionByNameOrId(names[i]);
        if (col) app.delete(col);
      } catch (_) {}
    }
  }
);
