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
  const clientIp = lib.extractClientIp(e);
  const ipHash = lib.hashIpKey(clientIp);
  const rawDeviceId = body.clientDeviceId || lib.getRequestHeader(e, "X-DGL-Device-Id") || "";
  const deviceHash = lib.hashDeviceKey(clientIp, rawDeviceId);
  const deviceScopeKey = `dev:${slug}:${roleScope}:${deviceHash}`;
  const ipScopeKey = `ip:${slug}:${roleScope}:${ipHash}`;
  const globalScopeKey = `global:${slug}:${roleScope}`;

  const formatRateLimitMessage = (scopeKind, waitSec) => {
    if (scopeKind === "global") {
      return `Cổng nhập mã PIN đang tạm bảo vệ chống dò tự động. Vui lòng thử lại sau ${waitSec} giây.`;
    }
    if (scopeKind === "ip") {
      return `Mạng Wi-Fi/4G hiện tại có quá nhiều lượt nhập sai mã PIN liên tiếp. Vui lòng thử lại sau ${waitSec} giây.`;
    }
    return `Nhập sai mã PIN quá ${lib.PIN_RATE_LIMIT_CONFIG.maxFailuresBeforeLock} lần trên thiết bị này. Vui lòng thử lại sau ${waitSec} giây.`;
  };

  const checkRateLimit = (scopeKey, scopeKind) => {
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
      throw lib.fail(429, "PIN_RATE_LIMITED", formatRateLimitMessage(scopeKind, waitSec));
    }
  };

  const getScopeWindowMs = (scopeKind) => {
    if (scopeKind === "global") return lib.PIN_RATE_LIMIT_CONFIG.globalWindowMs;
    if (scopeKind === "ip") return lib.PIN_RATE_LIMIT_CONFIG.ipWindowMs;
    return lib.PIN_RATE_LIMIT_CONFIG.deviceWindowMs || 15 * 60 * 1000;
  };

  const recordPinFailuresAtomic = () => {
    const out = {
      device: { failCount: 0, lockSec: 0 },
      ip: { failCount: 0, lockSec: 0 },
      global: { failCount: 0, lockSec: 0 }
    };
    const updateOne = (txApp, scopeKey, scopeKind) => {
      const windowMs = getScopeWindowMs(scopeKind);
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
      // H-01: Bắt buộc reset `failCount` về 0 ngay khi hết thời gian khóa (`lockExpired`) ở MỌI tầng
      let nextCount = lockExpired || windowExpired ? 0 : rec.getInt("failCount") || 0;
      nextCount += 1;
      const lockSec = lib.computeLockoutSeconds(nextCount, scopeKind, roleScope);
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
        out.device = updateOne(txApp, deviceScopeKey, "device");
        out.ip = updateOne(txApp, ipScopeKey, "ip");
        out.global = updateOne(txApp, globalScopeKey, "global");
      });
    } catch (err) {
      try {
        $app.logger().warn("pin_login_attempts update skipped", "error", String(err));
      } catch (_) {}
    }
    return out;
  };

  const clearDeviceRateLimit = () => {
    try {
      const rec = $app.findFirstRecordByFilter(
        "pin_login_attempts",
        "scope_key = {:k}",
        { k: deviceScopeKey }
      );
      if (rec) {
        $app.delete(rec);
      }
    } catch (_) {}
  };

  const rejectWithRateLimit = (status, code, baseMsg) => {
    const state = recordPinFailuresAtomic();
    if (state.device.lockSec > 0) {
      throw lib.fail(429, "PIN_RATE_LIMITED", formatRateLimitMessage("device", state.device.lockSec));
    }
    if (state.ip.lockSec > 0) {
      throw lib.fail(429, "PIN_RATE_LIMITED", formatRateLimitMessage("ip", state.ip.lockSec));
    }
    if (state.global.lockSec > 0) {
      throw lib.fail(429, "PIN_RATE_LIMITED", formatRateLimitMessage("global", state.global.lockSec));
    }
    const remaining = lib.PIN_RATE_LIMIT_CONFIG.maxFailuresBeforeLock - state.device.failCount;
    const hint = remaining >= 1 && remaining <= 2 ? ` (còn ${remaining} lần thử)` : "";
    throw lib.fail(status, code, `${baseMsg}${hint}`);
  };

  checkRateLimit(globalScopeKey, "global");
  checkRateLimit(ipScopeKey, "ip");
  checkRateLimit(deviceScopeKey, "device");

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

  clearDeviceRateLimit();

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
