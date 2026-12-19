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
  const rawTargetRole = String(body.targetRole || "").trim().toLowerCase();
  if (rawTargetRole && rawTargetRole !== "admin" && rawTargetRole !== "caddie") {
    throw lib.fail(400, "VALIDATION", "Loại đăng nhập PIN không hợp lệ.");
  }
  const targetRole = rawTargetRole || "admin";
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

  const nowMs = Date.now();
  const roleScope = isAdminTarget ? "admin" : "caddie";
  const ipHash = lib.hashIpKey(lib.extractClientIp(e));
  const ipScopeKey = `ip:${slug}:${roleScope}:${ipHash}`;
  const globalScopeKey = `global:${slug}:${roleScope}`;

  const checkRateLimit = (scopeKey, isGlobal) => {
    let rec = null;
    try {
      rec = $app.findFirstRecordByFilter(
        "pin_login_attempts",
        "scope_key = {:k}",
        { k: scopeKey }
      );
    } catch (err) {
      const msg = String(err || "").toLowerCase();
      if (msg.indexOf("no rows") === -1 && msg.indexOf("not found") === -1) {
        try {
          $app.logger().warn("pin_login_attempts lookup skipped", "error", String(err));
        } catch (_) {}
      }
      return;
    }
    if (!rec) return;
    const lockedUntil = Number(rec.getFloat("lockedUntil")) || 0;
    if (lockedUntil > nowMs) {
      const waitSec = Math.max(1, Math.ceil((lockedUntil - nowMs) / 1000));
      const text = isGlobal
        ? `Cổng nhập mã PIN đang tạm bảo vệ chống dò tự động. Vui lòng thử lại sau ${waitSec} giây.`
        : `Nhập sai mã PIN quá ${lib.PIN_RATE_LIMIT_CONFIG.maxFailuresBeforeLock} lần. Vui lòng thử lại sau ${waitSec} giây.`;
      throw lib.fail(429, "PIN_RATE_LIMITED", text);
    }
  };

  const recordPinFailuresAtomic = () => {
    const out = {
      ip: { failCount: 0, lockSec: 0 },
      global: { failCount: 0, lockSec: 0 }
    };
    const updateOne = (txApp, scopeKey, isGlobal) => {
      const windowMs = isGlobal
        ? lib.PIN_RATE_LIMIT_CONFIG.globalWindowMs
        : lib.PIN_RATE_LIMIT_CONFIG.ipWindowMs;
      let rec = null;
      try {
        rec = txApp.findFirstRecordByFilter(
          "pin_login_attempts",
          "scope_key = {:k}",
          { k: scopeKey }
        );
      } catch (_) {
        rec = null;
      }
      if (!rec) {
        const col = txApp.findCollectionByNameOrId("pin_login_attempts");
        rec = new Record(col);
        rec.set("scope_key", scopeKey);
        rec.set("slug", slug);
        rec.set("failCount", 0);
        rec.set("lastAttemptAt", nowMs);
        rec.set("lockedUntil", 0);
      }
      const prevLast = Number(rec.getFloat("lastAttemptAt")) || 0;
      const prevLockedUntil = Number(rec.getFloat("lockedUntil")) || 0;
      const lockExpired = prevLockedUntil > 0 && nowMs >= prevLockedUntil;
      const windowExpired = prevLast > 0 && nowMs - prevLast > windowMs;
      let nextCount = lockExpired && isGlobal ? 0 : windowExpired ? 0 : rec.getInt("failCount") || 0;
      nextCount += 1;
      const lockSec = lib.computeLockoutSeconds(nextCount, isGlobal, roleScope);
      rec.set("failCount", nextCount);
      rec.set("lastAttemptAt", nowMs);
      if (lockSec > 0) {
        rec.set("lockedUntil", nowMs + lockSec * 1000);
      } else if (lockExpired) {
        rec.set("lockedUntil", 0);
      }
      txApp.save(rec);
      return { failCount: nextCount, lockSec: lockSec };
    };
    try {
      $app.runInTransaction((txApp) => {
        out.ip = updateOne(txApp, ipScopeKey, false);
        out.global = updateOne(txApp, globalScopeKey, true);
      });
    } catch (err) {
      try {
        $app.logger().warn("pin_login_attempts update skipped", "error", String(err));
      } catch (_) {}
    }
    return out;
  };

  const clearIpRateLimit = () => {
    try {
      const rec = $app.findFirstRecordByFilter(
        "pin_login_attempts",
        "scope_key = {:k}",
        { k: ipScopeKey }
      );
      if (rec) {
        $app.delete(rec);
      }
    } catch (_) {}
  };

  const rejectWithRateLimit = (status, code, baseMsg) => {
    const state = recordPinFailuresAtomic();
    const ipState = state.ip;
    const globalState = state.global;
    if (ipState.lockSec > 0) {
      throw lib.fail(
        429,
        "PIN_RATE_LIMITED",
        `Nhập sai mã PIN quá ${lib.PIN_RATE_LIMIT_CONFIG.maxFailuresBeforeLock} lần. Vui lòng thử lại sau ${ipState.lockSec} giây.`
      );
    }
    if (globalState.lockSec > 0) {
      throw lib.fail(
        429,
        "PIN_RATE_LIMITED",
        `Cổng nhập mã PIN đang tạm bảo vệ chống dò tự động. Vui lòng thử lại sau ${globalState.lockSec} giây.`
      );
    }
    const remaining = lib.PIN_RATE_LIMIT_CONFIG.maxFailuresBeforeLock - ipState.failCount;
    const hint = remaining >= 1 && remaining <= 2 ? ` (còn ${remaining} lần thử)` : "";
    throw lib.fail(status, code, `${baseMsg}${hint}`);
  };

  checkRateLimit(globalScopeKey, true);
  checkRateLimit(ipScopeKey, false);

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
    rejectWithRateLimit(401, "PIN_INVALID", "Mã PIN không chính xác!");
  }

  const role = claim.getString("role");
  const entityType = claim.getString("entityType");
  const entityId = claim.getString("entityId");

  if (targetRole === "admin" && role !== "admin") {
    rejectWithRateLimit(403, "WRONG_ROLE", "Mã PIN Admin không chính xác!");
  }
  if (targetRole === "caddie" && role !== "caddie") {
    rejectWithRateLimit(403, "WRONG_ROLE", "Mã PIN nhóm/trận không hợp lệ!");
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

  clearIpRateLimit();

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
