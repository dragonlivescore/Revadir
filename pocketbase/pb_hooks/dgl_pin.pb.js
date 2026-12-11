/// <reference path="../pb_data/types.d.ts" />
/**
 * ============================================================================
 * Dragon Golf Links — PIN Login Hook (PocketBase v0.40.6)
 * ============================================================================
 * Route: POST /api/dgl/pin-login
 * Body:  { slug, pin, targetRole?: "caddie" | "admin" }
 *
 * Tính SHA-256 giống hệt `pin.js`, tra `pin_claims`, tạo/tái sử dụng bản ghi
 * auth `caddies` và trả về PocketBase auth token chuẩn qua `$apis.recordAuthResponse`.
 */

routerAdd("POST", "/api/dgl/pin-login", (e) => {
  const lib = require(`${__hooks}/dgl_lib.js`);
  const body = e.requestInfo().body || {};

  const slug = lib.sanitizeSlug(body.slug);
  const targetRole = String(body.targetRole || "").trim().toLowerCase();
  const isAdminTarget = targetRole === "admin";
  const cleanPin = lib.normalizePinValue(body.pin, isAdminTarget);

  if (!slug) {
    throw lib.fail(400, "INVALID_SLUG", "Thiếu hoặc sai mã đường dẫn giải đấu (slug).");
  }
  if (!cleanPin) {
    throw lib.fail(400, "EMPTY_PIN", "Vui lòng nhập mã PIN!");
  }

  const tournament = lib.findTournamentBySlug($app, slug);
  if (!tournament) {
    throw lib.fail(404, "TOURNAMENT_NOT_FOUND", "Không tìm thấy giải đấu.");
  }

  const pinHash = lib.computePinHash(slug, cleanPin);
  let claim = null;
  try {
    claim = $app.findFirstRecordByFilter(
      "pin_claims",
      "slug = {:slug} && pin_hash = {:hash}",
      { slug: slug, hash: pinHash }
    );
  } catch (_) {
    claim = null;
  }

  if (!claim) {
    throw lib.fail(401, "PIN_INVALID", "Mã PIN không chính xác!");
  }

  const role = claim.getString("role");
  const entityType = claim.getString("entityType");
  const entityId = claim.getString("entityId");

  if (targetRole === "admin" && role !== "admin") {
    throw lib.fail(403, "WRONG_ROLE", "Mã PIN Admin không chính xác!");
  }
  if (targetRole === "caddie" && role !== "caddie") {
    throw lib.fail(403, "WRONG_ROLE", "Mã PIN nhóm/trận không hợp lệ!");
  }

  // Kiểm tra ẩn lịch Ngày 2 đối với Match Play (giống pin.js)
  if (role === "caddie" && entityType === "match") {
    const settings = lib.readJsonField(tournament, "settings", {});
    if (settings.multiDayMatchPlay && !settings.showDay2Public) {
      const matchRec = lib.findEntityRecord($app, "match", tournament.id, entityId);
      if (matchRec && matchRec.getInt("day") >= 2) {
        throw lib.fail(403, "DAY_HIDDEN", "Lịch thi đấu ngày này chưa được BTC mở công khai!");
      }
    }
  }

  // Tạo hoặc cập nhật bản ghi auth trong collection `caddies` theo (slug, pin_hash)
  let caddieRec = null;
  $app.runInTransaction((txApp) => {
    try {
      caddieRec = txApp.findFirstRecordByFilter(
        "caddies",
        "slug = {:slug} && pin_hash = {:hash}",
        { slug: slug, hash: pinHash }
      );
    } catch (_) {
      caddieRec = null;
    }

    if (!caddieRec) {
      const caddiesCol = txApp.findCollectionByNameOrId("caddies");
      caddieRec = new Record(caddiesCol);
      const syntheticEmail = `${pinHash.slice(0, 20)}@caddie.dgl.local`;
      caddieRec.set("email", syntheticEmail);
      caddieRec.set("verified", true);
      caddieRec.setPassword($security.randomString(32));
    }

    caddieRec.set("tournament", tournament.id);
    caddieRec.set("slug", slug);
    caddieRec.set("pin_hash", pinHash);
    caddieRec.set("role", role);
    caddieRec.set("entityType", entityType);
    caddieRec.set("entityId", entityId);
    txApp.save(caddieRec);
  });

  // Lấy pbId của flight/match mục tiêu để Caddie subscribe chính xác 1 bản ghi SSE
  let entityPbId = "";
  if (role === "caddie" && (entityType === "flight" || entityType === "match")) {
    const ent = lib.findEntityRecord($app, entityType, tournament.id, entityId);
    if (ent) entityPbId = ent.id;
  }

  return $apis.recordAuthResponse(e, caddieRec, "pin", {
    claim: {
      slug: slug,
      tournamentPbId: tournament.id,
      role: role,
      entityType: entityType,
      entityId: entityId,
      entityPbId: entityPbId,
      pinHash: pinHash
    }
  });
});
