/**
 * ============================================================================
 * Dragon Golf Links — Shared JSVM Helpers for PocketBase v0.40.6
 * ============================================================================
 * Lưu ý PocketBase JSVM: file helper KHÔNG đặt đuôi `.pb.js` và được nạp qua
 * `require(`${__hooks}/dgl_lib.js`)` BÊN TRONG mỗi handler callback.
 */

const PIN_HASH_NAMESPACE = "dgl_pin_v2";
const AUTO_LOCK_GRACE_MS = 5000;
const DEFAULT_AUTO_LOCK_DELAY_SEC = 60;

/**
 * Tạo ApiError có mang mã lỗi chuẩn DGL trong `data.code.code` (PocketBase v0.40.6
 * chỉ giữ lại các giá trị kiểu `ValidationError` trong `ApiError.data`).
 */
function fail(status, code, message) {
  return new ApiError(status, message, {
    code: new ValidationError(String(code || "UNKNOWN"), String(message || ""))
  });
}

/**
 * Chuẩn hóa slug giải đấu giống hệt `sanitizeTournamentSlug` ở frontend.
 */
function sanitizeSlug(rawSlug) {
  let clean = String(rawSlug || "")
    .trim()
    .replace(/^\/+|\/+$/g, "")
    .toLowerCase();
  if (!clean || clean === "index.html") return "";
  try {
    clean = clean.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  } catch (_) {}
  return clean
    .replace(/đ/g, "d")
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 80);
}

/**
 * Chuẩn hóa mã PIN giống hệt `pin.js` ở frontend.
 */
function normalizePinValue(rawPin, isAdmin) {
  if (rawPin === null || rawPin === undefined) return "";
  const trimmed = String(rawPin).trim();
  if (!trimmed) return "";
  return isAdmin ? trimmed : trimmed.toUpperCase().replace(/\s+/g, "");
}

/**
 * Tính mã băm SHA-256 của PIN giống hệt `computePinHash` trong `pin.js`.
 */
function computePinHash(slug, rawPin) {
  const cleanSlug = sanitizeSlug(slug);
  const cleanPin = normalizePinValue(rawPin, false);
  if (!cleanSlug || !cleanPin) return "";
  return $security.sha256(`${PIN_HASH_NAMESPACE}:${cleanSlug}:${cleanPin}`);
}

/**
 * Đọc an toàn trường JSON trên PocketBase Record trong JSVM v0.40.6.
 */
function readJsonField(record, fieldName, fallback) {
  if (!record) return fallback;
  try {
    const rawStr = record.getString(fieldName);
    if (!rawStr || rawStr === "null") return fallback;
    const parsed = JSON.parse(rawStr);
    return parsed !== null && parsed !== undefined ? parsed : fallback;
  } catch (_) {
    return fallback;
  }
}

/**
 * Lọc bỏ `adminPin` khỏi `settings` trước khi trả ra public / mirror.
 */
function sanitizeSettingsForPublic(settings) {
  const src = settings && typeof settings === "object" ? settings : {};
  const copy = Object.assign({}, src);
  const hasAdminPin = Boolean(copy.adminPin || copy.hasAdminPin);
  delete copy.adminPin;
  copy.hasAdminPin = hasAdminPin;
  return copy;
}

/**
 * Tìm bản ghi `tournaments` theo `slug` (trả về null nếu không thấy).
 */
function findTournamentBySlug(app, rawSlug) {
  const slug = sanitizeSlug(rawSlug);
  if (!slug) return null;
  try {
    return app.findFirstRecordByFilter("tournaments", "slug = {:slug}", { slug: slug });
  } catch (_) {
    return null;
  }
}

/**
 * Tìm bản ghi `flights` hoặc `matches` theo `(tournamentId, entityId)`.
 */
function findEntityRecord(app, entityType, tournamentId, entityId) {
  const cleanId = String(entityId || "").trim();
  if (!tournamentId || !cleanId) return null;
  const colName = entityType === "match" ? "matches" : "flights";
  const keyField = entityType === "match" ? "match_id" : "flight_id";
  try {
    return app.findFirstRecordByFilter(
      colName,
      `tournament = {:tid} && ${keyField} = {:eid}`,
      { tid: tournamentId, eid: cleanId }
    );
  } catch (_) {
    return null;
  }
}

/**
 * Xác định vai trò & phạm vi quyền của `e.auth` (superuser / admins / caddies).
 * Với `caddies`: đối chiếu lại trực tiếp trong `pin_claims` để thu hồi PIN có hiệu lực tức thì.
 */
function resolveActor(app, authRecord, rawSlug) {
  const slug = sanitizeSlug(rawSlug);
  if (!authRecord) {
    throw fail(401, "UNAUTHENTICATED", "Phiên đăng nhập không hợp lệ hoặc đã hết hạn.");
  }

  if (typeof authRecord.isSuperuser === "function" && authRecord.isSuperuser()) {
    return {
      isAdmin: true,
      isSystemAdmin: true,
      isCaddie: false,
      role: "admin",
      entityType: "tournament",
      entityId: "admin",
      uid: authRecord.id,
      label: authRecord.getString("email") || "superuser"
    };
  }

  const colName = authRecord.collection ? authRecord.collection().name : "";
  if (colName === "admins") {
    return {
      isAdmin: true,
      isSystemAdmin: true,
      isCaddie: false,
      role: "admin",
      entityType: "tournament",
      entityId: "admin",
      uid: authRecord.id,
      label: authRecord.getString("email") || authRecord.getString("displayName") || authRecord.id
    };
  }

  if (colName === "caddies") {
    const recSlug = sanitizeSlug(authRecord.getString("slug"));
    const pinHash = authRecord.getString("pin_hash");
    if (!slug || recSlug !== slug || !pinHash) {
      throw fail(403, "PERMISSION_DENIED", "Phiên PIN không thuộc giải đấu này.");
    }

    let claim = null;
    try {
      claim = app.findFirstRecordByFilter(
        "pin_claims",
        "slug = {:slug} && pin_hash = {:hash}",
        { slug: slug, hash: pinHash }
      );
    } catch (_) {
      claim = null;
    }

    if (!claim) {
      throw fail(403, "PERMISSION_DENIED", "Mã PIN đã bị thay đổi hoặc thu hồi. Vui lòng nhập lại PIN mới.");
    }

    const claimRole = claim.getString("role");
    const claimEntityType = claim.getString("entityType");
    const claimEntityId = claim.getString("entityId");

    if (claimRole === "admin") {
      return {
        isAdmin: true,
        isSystemAdmin: false,
        isCaddie: false,
        role: "admin",
        entityType: "tournament",
        entityId: "admin",
        uid: authRecord.id,
        label: "admin_pin"
      };
    }

    return {
      isAdmin: false,
      isSystemAdmin: false,
      isCaddie: true,
      role: "caddie",
      entityType: claimEntityType,
      entityId: claimEntityId,
      uid: authRecord.id,
      label: `caddie:${claimEntityId}`
    };
  }

  throw fail(403, "PERMISSION_DENIED", "Tài khoản không có quyền truy cập.");
}

/**
 * Kiểm tra quyền ghi điểm & trạng thái khóa giống hệt `database.rules.json` + `canActorEditScores`.
 */
function assertScoringAllowed(opts) {
  const settings = opts.settings && typeof opts.settings === "object" ? opts.settings : {};
  const entityRecord = opts.entityRecord;
  const entityType = opts.entityType; // "flight" | "match"
  const entityId = String(opts.entityId || "");
  const actor = opts.actor;
  const nowMs = Number(opts.nowMs) || Date.now();

  const resultStatus = String(settings.resultStatus || "LIVE").toUpperCase();
  if (resultStatus === "ARCHIVED") {
    throw fail(403, "TOURNAMENT_ARCHIVED", "Giải đấu đã đóng và lưu trữ (ARCHIVED) — chỉ đọc.");
  }
  if (resultStatus === "OFFICIAL") {
    throw fail(403, "RESULT_OFFICIAL_LOCKED", "Kết quả đã chốt CHÍNH THỨC (OFFICIAL) — chỉ Admin có quyền mở khóa.");
  }

  if (actor.isAdmin) {
    return;
  }

  if (resultStatus === "DRAFT") {
    throw fail(403, "TOURNAMENT_DRAFT", "Giải đang ở trạng thái cấu hình (DRAFT) — chưa mở nhập điểm.");
  }

  if (!actor.isCaddie || actor.entityType !== entityType || actor.entityId !== entityId) {
    throw fail(403, "PERMISSION_DENIED", "Mã PIN không có quyền ghi điểm cho nhóm/trận này.");
  }

  if (entityRecord.getBool("locked")) {
    throw fail(403, "MATCH_LOCKED", "Bảng điểm đã khóa, không thể chỉnh sửa thêm.");
  }

  const adminUnlockedOverride = entityRecord.getBool("adminUnlockedOverride");
  if (adminUnlockedOverride) {
    return;
  }

  if (settings.scoringLocked === true) {
    throw fail(403, "MATCH_LOCKED", "Ban Tổ Chức đang khóa nhập điểm toàn giải.");
  }

  const finishedAt = Number(entityRecord.getFloat("finishedAt")) || 0;
  const autoLockEnabled = settings.autoLockEnabled !== false;
  if (finishedAt > 0 && autoLockEnabled) {
    const delaySec =
      typeof settings.autoLockDelaySeconds === "number" && !isNaN(settings.autoLockDelaySeconds)
        ? settings.autoLockDelaySeconds
        : DEFAULT_AUTO_LOCK_DELAY_SEC;
    const deadlineMs = finishedAt + Math.max(0, delaySec) * 1000 + AUTO_LOCK_GRACE_MS;
    if (nowMs > deadlineMs) {
      throw fail(403, "MATCH_LOCKED", "Phiếu điểm đã tự động khóa sau khi hoàn thành vòng đấu.");
    }
  }
}

/**
 * Kiểm tra & ghi nhận `opId` trong transaction để đảm bảo idempotency cho `offline-queue.js`.
 * Trả về `true` nếu `opId` đã được áp dụng trước đó.
 */
function checkAndRecordOpId(txApp, slug, opId, entityType, entityId, nowMs) {
  const cleanOpId = String(opId || "").trim().slice(0, 160);
  if (!cleanOpId) return false;
  try {
    const existing = txApp.findFirstRecordByFilter(
      "applied_ops",
      "slug = {:slug} && opId = {:opId}",
      { slug: slug, opId: cleanOpId }
    );
    if (existing) return true;
  } catch (_) {
    // Chưa có -> ghi mới bên dưới
  }
  const col = txApp.findCollectionByNameOrId("applied_ops");
  const rec = new Record(col);
  rec.set("slug", slug);
  rec.set("opId", cleanOpId);
  rec.set("entityType", String(entityType || ""));
  rec.set("entityId", String(entityId || ""));
  rec.set("appliedAt", nowMs);
  txApp.save(rec);
  return false;
}

/**
 * Chuyển bản ghi `flights` PocketBase sang object đúng chuẩn `sharded_v2`.
 */
function serializeFlightRecord(rec) {
  const finishedAt = Number(rec.getFloat("finishedAt")) || 0;
  return {
    id: rec.getString("flight_id"),
    pbId: rec.id,
    order: Number(rec.getFloat("order")) || Number(rec.getInt("flightNumber")) || 1,
    day: Number(rec.getInt("day")) || 1,
    flightNumber: Number(rec.getInt("flightNumber")) || 1,
    flightName: rec.getString("flightName") || rec.getString("flight_id"),
    teeTime: rec.getString("teeTime") || "",
    courseCombo: rec.getString("courseCombo") || "AB",
    startHole: Number(rec.getInt("startHole")) || 1,
    startHoleExplicit: rec.getBool("startHoleExplicit"),
    locked: rec.getBool("locked"),
    adminUnlockedOverride: rec.getBool("adminUnlockedOverride"),
    finishedAt: finishedAt > 0 ? finishedAt : null,
    players: readJsonField(rec, "players", []),
    scores: readJsonField(rec, "scores", {}),
    updatedAt: Number(rec.getFloat("updatedAt")) || 0,
    rev: Number(rec.getInt("rev")) || 0
  };
}

/**
 * Chuyển bản ghi `matches` PocketBase sang object đúng chuẩn `sharded_v2`.
 */
function serializeMatchRecord(rec) {
  const finishedAt = Number(rec.getFloat("finishedAt")) || 0;
  return {
    id: rec.getString("match_id"),
    pbId: rec.id,
    order: Number(rec.getFloat("order")) || Number(rec.getInt("matchNumber")) || 1,
    day: Number(rec.getInt("day")) || 1,
    matchNumber: Number(rec.getInt("matchNumber")) || 1,
    format: rec.getString("format") || "Fourball",
    teeTime: rec.getString("teeTime") || "",
    courseCombo: rec.getString("courseCombo") || "AB",
    startHole: Number(rec.getInt("startHole")) || 1,
    startHoleExplicit: rec.getBool("startHoleExplicit"),
    teamAPlayers: readJsonField(rec, "teamAPlayers", []),
    teamBPlayers: readJsonField(rec, "teamBPlayers", []),
    startingUp: Number(rec.getFloat("startingUp")) || 0,
    locked: rec.getBool("locked"),
    adminUnlockedOverride: rec.getBool("adminUnlockedOverride"),
    finishedAt: finishedAt > 0 ? finishedAt : null,
    holes: readJsonField(rec, "holes", {}),
    updatedAt: Number(rec.getFloat("updatedAt")) || 0,
    rev: Number(rec.getInt("rev")) || 0
  };
}

/**
 * Đóng gói payload công khai `sharded_v2` cho 1 giải đấu (dùng bởi `/api/dgl/public/{slug}` & mirror).
 */
function buildPublicTournamentPayload(app, tournamentRecord) {
  const tid = tournamentRecord.id;
  const settings = sanitizeSettingsForPublic(readJsonField(tournamentRecord, "settings", {}));

  const flightRecords = app.findRecordsByFilter(
    "flights",
    "tournament = {:tid}",
    "order,flightNumber",
    500,
    0,
    { tid: tid }
  );
  const flightsMap = {};
  let maxUpdated = Number(tournamentRecord.getFloat("updatedAt")) || 0;
  for (let i = 0; i < flightRecords.length; i++) {
    const fl = serializeFlightRecord(flightRecords[i]);
    flightsMap[fl.id] = fl;
    if (fl.updatedAt > maxUpdated) maxUpdated = fl.updatedAt;
  }

  const matchRecords = app.findRecordsByFilter(
    "matches",
    "tournament = {:tid}",
    "order,matchNumber",
    500,
    0,
    { tid: tid }
  );
  const matchesMap = {};
  for (let i = 0; i < matchRecords.length; i++) {
    const m = serializeMatchRecord(matchRecords[i]);
    matchesMap[m.id] = m;
    if (m.updatedAt > maxUpdated) maxUpdated = m.updatedAt;
  }

  return {
    pbId: tid,
    slug: tournamentRecord.getString("slug"),
    schemaVersion: Number(tournamentRecord.getInt("schemaVersion")) || 6,
    storageLayout: tournamentRecord.getString("storageLayout") || "sharded_v2",
    settings: settings,
    flights: flightsMap,
    matches: matchesMap,
    updatedAt: maxUpdated || Date.now()
  };
}

/**
 * Chuẩn hóa số hố hợp lệ (1..27).
 */
function clampHoleNumber(rawHole) {
  const n = parseInt(String(rawHole), 10);
  if (isNaN(n) || n < 1 || n > 27) return null;
  return n;
}

module.exports = {
  PIN_HASH_NAMESPACE,
  AUTO_LOCK_GRACE_MS,
  DEFAULT_AUTO_LOCK_DELAY_SEC,
  fail,
  sanitizeSlug,
  normalizePinValue,
  computePinHash,
  readJsonField,
  sanitizeSettingsForPublic,
  findTournamentBySlug,
  findEntityRecord,
  resolveActor,
  assertScoringAllowed,
  checkAndRecordOpId,
  serializeFlightRecord,
  serializeMatchRecord,
  buildPublicTournamentPayload,
  clampHoleNumber
};
