/// <reference path="../pb_data/types.d.ts" />
/**
 * ============================================================================
 * Dragon Golf Links — REST Rules & PIN Rate-Limit Migration (PocketBase v0.40.6)
 * ============================================================================
 * Áp dụng cho các DB đã khởi tạo trước đó:
 *  1. Tạo collection `pin_login_attempts` (toàn bộ rule = null, chỉ server hook truy cập).
 *  2. Khóa `tournaments.updateRule` chỉ cho System Admin (`admins`).
 *  3. Hạ `audit_logs.payload.maxSize` xuống 32 KB (32768 bytes) và ràng buộc Caddie
 *     chỉ ghi log đúng `entityType` / `entityId` của nhóm mình.
 *  4. Ràng buộc `presence` create/update chỉ cho phép Caddie ghi đúng nhóm mình (hoặc rỗng).
 */

migrate(
  (app) => {
    const IS_SYSTEM_ADMIN = '@request.auth.collectionName = "admins"';
    const AUDIT_CREATE_RULE =
      '@request.auth.id != "" && actorUid = @request.auth.id && tournament.slug = slug && (@request.auth.collectionName = "admins" || (@request.auth.collectionName = "caddies" && @request.auth.slug = slug && role = @request.auth.role && (@request.auth.role = "admin" || (entityType = @request.auth.entityType && entityId = @request.auth.entityId))))';
    const PRESENCE_CREATE_RULE =
      '@request.auth.id != "" && uid = @request.auth.id && tournament.slug = slug && (@request.auth.collectionName = "admins" || (@request.auth.collectionName = "caddies" && @request.auth.slug = slug && role = @request.auth.role && (@request.auth.role = "admin" || ((entityType = "" || entityType = @request.auth.entityType) && (entityId = "" || entityId = @request.auth.entityId)))))';
    const PRESENCE_UPDATE_RULE =
      '@request.auth.id != "" && uid = @request.auth.id && (@request.body.uid:isset = false || @request.body.uid = @request.auth.id) && tournament.slug = slug && (@request.body.slug:isset = false || @request.body.slug = slug) && (@request.auth.collectionName = "admins" || (@request.auth.collectionName = "caddies" && @request.auth.slug = slug && role = @request.auth.role && (@request.body.role:isset = false || @request.body.role = @request.auth.role) && (@request.auth.role = "admin" || ((@request.body.entityType:isset = false || @request.body.entityType = "" || @request.body.entityType = @request.auth.entityType) && (@request.body.entityId:isset = false || @request.body.entityId = "" || @request.body.entityId = @request.auth.entityId)))))';

    // 1. Tạo collection `pin_login_attempts` (chỉ server hook đọc/ghi)
    try {
      app.findCollectionByNameOrId("pin_login_attempts");
    } catch (_) {
      const col = new Collection({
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
      app.save(col);
    }

    // 2. Siết `tournaments.updateRule` chỉ cho System Admin
    try {
      const tournCol = app.findCollectionByNameOrId("tournaments");
      if (tournCol) {
        tournCol.updateRule = IS_SYSTEM_ADMIN;
        app.save(tournCol);
      }
    } catch (_) {}

    // 3. Siết `audit_logs` (payload 32 KB + entity binding cho Caddie)
    try {
      const auditCol = app.findCollectionByNameOrId("audit_logs");
      if (auditCol) {
        auditCol.createRule = AUDIT_CREATE_RULE;
        const payloadField = auditCol.fields.getByName("payload");
        if (payloadField) {
          payloadField.maxSize = 32768;
        }
        app.save(auditCol);
      }
    } catch (_) {}

    // 4. Siết `presence` (entity binding cho Caddie)
    try {
      const presCol = app.findCollectionByNameOrId("presence");
      if (presCol) {
        presCol.createRule = PRESENCE_CREATE_RULE;
        presCol.updateRule = PRESENCE_UPDATE_RULE;
        app.save(presCol);
      }
    } catch (_) {}
  },
  (app) => {
    const IS_TOURNAMENT_ADMIN =
      '@request.auth.collectionName = "admins" || (@request.auth.collectionName = "caddies" && @request.auth.role = "admin" && @request.auth.slug = slug)';
    const PREV_AUDIT_CREATE =
      '@request.auth.id != "" && actorUid = @request.auth.id && tournament.slug = slug && (@request.auth.collectionName = "admins" || (@request.auth.collectionName = "caddies" && @request.auth.slug = slug && role = @request.auth.role))';
    const PREV_PRESENCE_WRITE =
      '@request.auth.id != "" && uid = @request.auth.id && tournament.slug = slug && (@request.auth.collectionName = "admins" || (@request.auth.collectionName = "caddies" && @request.auth.slug = slug && role = @request.auth.role))';

    try {
      const tournCol = app.findCollectionByNameOrId("tournaments");
      if (tournCol) {
        tournCol.updateRule = IS_TOURNAMENT_ADMIN;
        app.save(tournCol);
      }
    } catch (_) {}

    try {
      const auditCol = app.findCollectionByNameOrId("audit_logs");
      if (auditCol) {
        auditCol.createRule = PREV_AUDIT_CREATE;
        const payloadField = auditCol.fields.getByName("payload");
        if (payloadField) {
          payloadField.maxSize = 524288;
        }
        app.save(auditCol);
      }
    } catch (_) {}

    try {
      const presCol = app.findCollectionByNameOrId("presence");
      if (presCol) {
        presCol.createRule = PREV_PRESENCE_WRITE;
        presCol.updateRule = PREV_PRESENCE_WRITE;
        app.save(presCol);
      }
    } catch (_) {}

    try {
      const attemptsCol = app.findCollectionByNameOrId("pin_login_attempts");
      if (attemptsCol) {
        app.delete(attemptsCol);
      }
    } catch (_) {}
  }
);
