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
const MAX_BACKUPS_PER_TOURNAMENT = 30;
const PIN_RATE_LIMIT_CONFIG = {
  maxFailuresBeforeLock: 5,
  ipWindowMs: 15 * 60 * 1000,
  globalWindowMs: 2 * 60 * 1000,
  globalAdminThreshold: 20,
  globalAdminLockSec: 30,
  globalCaddieThreshold: 60,
  globalCaddieLockSec: 20
};

/**
 * Chuẩn hóa địa chỉ IP client: tách port/ngoặc vuông, gom IPv6 về prefix /64
 * để chống xoay địa chỉ trong cùng mạng /64.
 */
function normalizeClientIp(rawIp) {
  let s = String(rawIp || "").trim();
  if (!s) return "unknown";

  if (s.charAt(0) === "[") {
    const closeIdx = s.indexOf("]");
    if (closeIdx > 1) {
      s = s.slice(1, closeIdx);
    }
  } else {
    const firstColon = s.indexOf(":");
    const lastColon = s.lastIndexOf(":");
    if (firstColon > 0 && firstColon === lastColon) {
      // IPv4:port
      s = s.slice(0, firstColon);
    }
  }

  s = s.trim().toLowerCase();
  if (!s) return "unknown";

  // Bóc IPv4-mapped IPv6 (`::ffff:192.0.2.1` hoặc `0:0:0:0:0:ffff:192.0.2.1`) về IPv4 thường
  const v4Mapped = s.match(/^(?:::ffff:|0:0:0:0:0:ffff:)(\d{1,3}(?:\.\d{1,3}){3})$/i);
  if (v4Mapped) {
    return v4Mapped[1];
  }

  // Loại bỏ ký tự không hợp lệ
  if (s.indexOf(":") !== -1) {
    // IPv6: mở rộng đơn giản phần đầu về prefix /64 (4 hextets đầu)
    const zoneIdx = s.indexOf("%");
    if (zoneIdx !== -1) s = s.slice(0, zoneIdx);
    const dblIdx = s.indexOf("::");
    let parts = [];
    if (dblIdx !== -1) {
      const left = s.slice(0, dblIdx).split(":").filter(Boolean);
      const right = s.slice(dblIdx + 2).split(":").filter(Boolean);
      const fillCount = Math.max(0, 8 - left.length - right.length);
      parts = left.slice();
      for (let i = 0; i < fillCount; i++) parts.push("0");
      parts = parts.concat(right);
    } else {
      parts = s.split(":");
    }
    const prefix = [];
    for (let i = 0; i < 4; i++) {
      const seg = String(parts[i] || "0").replace(/[^0-9a-f]/g, "");
      const norm = seg.replace(/^0+/, "") || "0";
      prefix.push(norm);
    }
    return prefix.join(":") + "::/64";
  }

  return s.replace(/[^0-9.a-z_-]/g, "").slice(0, 64) || "unknown";
}

/**
 * Trích xuất IP client an toàn: chỉ tin `CF-Connecting-IP` khi có mặt `CF-Ray`
 * (tránh giả mạo header khi kết nối thẳng vào VPS).
 */
function extractClientIp(e) {
  const cfRay = getRequestHeader(e, "CF-Ray");
  const cfIp = getRequestHeader(e, "CF-Connecting-IP");
  if (cfRay && cfIp) {
    return normalizeClientIp(cfIp);
  }
  try {
    if (e && typeof e.realIP === "function") {
      const rip = e.realIP();
      if (rip) return normalizeClientIp(rip);
    }
  } catch (_) {}
  try {
    if (e && e.request && e.request.remoteAddr) {
      return normalizeClientIp(e.request.remoteAddr);
    }
  } catch (_) {}
  return "unknown";
}

/**
 * Băm IP trước khi lưu khóa rate-limit vào SQLite (không lưu IP thô).
 */
function hashIpKey(ip) {
  return hashStringShort("dgl_ip_v1:" + normalizeClientIp(ip));
}

/**
 * Tính số giây khóa tạm thời lũy tiến dựa trên số lần nhập sai PIN.
 */
function computeLockoutSeconds(failCount, isGlobal, targetRole) {
  const count = Number(failCount) || 0;
  if (isGlobal) {
    const isAdmin = String(targetRole || "").toLowerCase() === "admin";
    const threshold = isAdmin
      ? PIN_RATE_LIMIT_CONFIG.globalAdminThreshold
      : PIN_RATE_LIMIT_CONFIG.globalCaddieThreshold;
    if (count >= threshold) {
      return isAdmin
        ? PIN_RATE_LIMIT_CONFIG.globalAdminLockSec
        : PIN_RATE_LIMIT_CONFIG.globalCaddieLockSec;
    }
    return 0;
  }

  if (count < PIN_RATE_LIMIT_CONFIG.maxFailuresBeforeLock) return 0;
  if (count <= 6) return 120;
  if (count <= 8) return 300;
  return 900;
}

/**
 * Chặn các khóa nguy hiểm gây Prototype Pollution trong JavaScript / JSVM.
 */
function isForbiddenObjectKey(key) {
  const k = String(key || "");
  return k === "__proto__" || k === "constructor" || k === "prototype";
}

/**
 * Sao chép nông một object vào map an toàn (null-prototype), bỏ qua khóa nguy hiểm.
 */
function sanitizePlainObjectKeys(obj, options) {
  const out = Object.create(null);
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return out;
  const skipKeys = options && Array.isArray(options.skipKeys) ? options.skipKeys : null;
  const keys = Object.keys(obj);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (!k || isForbiddenObjectKey(k)) continue;
    if (skipKeys && skipKeys.indexOf(k) !== -1) continue;
    out[k] = obj[k];
  }
  return out;
}

const RTDB_PURGE_SLUG_BRANCHES = [
  "tournaments",
  "private_matches",
  "private_pins",
  "pin_claims",
  "control",
  "tournament_backups",
  "presence",
  "caddie_sessions",
  "audit_logs"
];
const FIREBASE_PURGE_COOLDOWN_MS = 5000;
const FIREBASE_PURGE_STORE_KEY = "dgl_last_firebase_purge_at";
const FIREBASE_PURGE_EPOCH_STORE_KEY = "dgl_firebase_purge_epoch";

/**
 * Kiểm tra quyền System Admin (superuser hoặc collection `admins`).
 */
function isSystemAdminAuthRecord(authRecord) {
  if (!authRecord) return false;
  if (typeof authRecord.isSuperuser === "function" && authRecord.isSuperuser()) {
    return true;
  }
  return Boolean(authRecord.collection && authRecord.collection().name === "admins");
}

/**
 * Đọc biến môi trường kết nối Firebase RTDB từ `/opt/pocketbase/.env`.
 */
function readRtdbPurgeEnv(osRef) {
  const osObj = osRef || (typeof $os !== "undefined" ? $os : null);
  const getenv = (k) => (osObj && typeof osObj.getenv === "function" ? osObj.getenv(k) : "");
  const rtdbUrl = String(getenv("RTDB_URL") || "").trim().replace(/\/+$/, "");
  const rtdbPath = String(getenv("RTDB_PATH") || "dragon_livescore_tournament")
    .trim()
    .replace(/^\/+|\/+$/g, "");
  const rtdbSecret = String(getenv("RTDB_SECRET") || "").trim();
  return { rtdbUrl: rtdbUrl, rtdbPath: rtdbPath, rtdbSecret: rtdbSecret };
}

/**
 * Đọc/ghi mốc cooldown xóa Firebase qua `$app.store()` (chia sẻ giữa mọi Goja VM của PocketBase).
 */
function readLastFirebasePurgeAt(app) {
  try {
    if (app && typeof app.store === "function") {
      return Number(app.store().get(FIREBASE_PURGE_STORE_KEY)) || 0;
    }
  } catch (_) {}
  return 0;
}

function writeLastFirebasePurgeAt(app, ts) {
  try {
    if (app && typeof app.store === "function") {
      app.store().set(FIREBASE_PURGE_STORE_KEY, Number(ts) || Date.now());
    }
  } catch (_) {}
}

/**
 * Đọc/tăng epoch mỗi lần xóa trắng Firebase để cron `dgl_mirror_rtdb` đang chạy song song tự hủy PATCH cũ.
 */
function readFirebasePurgeEpoch(app) {
  try {
    if (app && typeof app.store === "function") {
      return Number(app.store().get(FIREBASE_PURGE_EPOCH_STORE_KEY)) || 0;
    }
  } catch (_) {}
  return 0;
}

function bumpFirebasePurgeEpoch(app) {
  try {
    if (app && typeof app.store === "function") {
      const next = (Number(app.store().get(FIREBASE_PURGE_EPOCH_STORE_KEY)) || 0) + 1;
      app.store().set(FIREBASE_PURGE_EPOCH_STORE_KEY, next);
      return next;
    }
  } catch (_) {}
  return 0;
}

/**
 * Parse JSON an toàn từ response của `$http.send` trong PocketBase Goja JSVM.
 * Ưu tiên chuỗi raw/body trước `res.json` để tránh khác biệt kiểu Go map/slice.
 */
function parseHttpJsonBody(res) {
  if (!res) return null;
  try {
    const raw =
      typeof res.raw === "string" && res.raw.length > 0
        ? res.raw
        : typeof toString === "function" && res.body != null
          ? toString(res.body)
          : typeof res.body === "string"
            ? res.body
            : "";
    if (raw) {
      if (raw === "null") return null;
      return JSON.parse(raw);
    }
  } catch (_) {}
  if (res.json && typeof res.json === "object") return res.json;
  return null;
}

/**
 * Đọc toàn bộ bản ghi `tournaments` theo phân trang (không bao giờ cắt cụt ở ngưỡng 500 bản ghi).
 */
function findAllTournaments(app) {
  const out = [];
  const batchSize = 500;
  let offset = 0;
  while (true) {
    const batch = app.findRecordsByFilter("tournaments", "", "-updatedAt", batchSize, offset);
    if (!batch || !batch.length) break;
    for (let i = 0; i < batch.length; i++) {
      out.push(batch[i]);
    }
    if (batch.length < batchSize) break;
    offset += batch.length;
    if (offset > 50000) break;
  }
  return out;
}

/**
 * Sao chép an toàn map điểm 2 cấp `{ [playerId]: { [holeKey]: stroke } }`, loại khóa gây Prototype Pollution.
 */
function sanitizeNestedScoreMap(rawScores) {
  const out = Object.create(null);
  if (!rawScores || typeof rawScores !== "object" || Array.isArray(rawScores)) return out;
  const playerKeys = Object.keys(rawScores);
  for (let i = 0; i < playerKeys.length; i++) {
    const pid = playerKeys[i];
    if (!pid || isForbiddenObjectKey(pid)) continue;
    const holes = rawScores[pid];
    if (!holes || typeof holes !== "object" || Array.isArray(holes)) continue;
    out[pid] = sanitizePlainObjectKeys(holes);
  }
  return out;
}

/**
 * Sao chép an toàn kho `private_pins` (cả cấp gốc lẫn map lồng `flightPins` / `matchPins`).
 */
function sanitizeNestedPinVault(vaultData) {
  const out = sanitizePlainObjectKeys(vaultData);
  if (out.flightPins && typeof out.flightPins === "object" && !Array.isArray(out.flightPins)) {
    out.flightPins = sanitizePlainObjectKeys(out.flightPins);
  }
  if (out.matchPins && typeof out.matchPins === "object" && !Array.isArray(out.matchPins)) {
    out.matchPins = sanitizePlainObjectKeys(out.matchPins);
  }
  return out;
}

/**
 * Chỉ mirror tự động sang Firebase RTDB các giải đang LIVE / PROVISIONAL (hoặc alias cũ ACTIVE).
 * Bỏ qua DRAFT, OFFICIAL, ARCHIVED để tránh lưu dữ liệu cá nhân dài hạn trên máy chủ nước ngoài.
 */
function isMirrorEligibleStatus(settings) {
  const src = settings && typeof settings === "object" ? settings : {};
  const raw =
    src.resultStatus !== undefined && src.resultStatus !== null && String(src.resultStatus).trim() !== ""
      ? src.resultStatus
      : src.status;
  const normalized = String(raw || "LIVE").trim().toUpperCase();
  return normalized === "LIVE" || normalized === "PROVISIONAL" || normalized === "ACTIVE";
}

/**
 * Kiểm tra xem giải đấu đang bị tạm dừng mirror sang Firebase RTDB sau lệnh xóa trắng 100% hay không.
 */
function isTournamentMirrorPaused(tournRecord, settings) {
  if (!tournRecord) return false;
  const meta = readJsonField(tournRecord, "meta", {});
  const pausedAt = Number(meta && meta.rtdbPurgedAt) || 0;
  if (pausedAt <= 0) return false;
  const srcSettings =
    settings && typeof settings === "object" ? settings : readJsonField(tournRecord, "settings", {});
  const statusUpdatedAt = Number(srcSettings && srcSettings.resultStatusUpdatedAt) || 0;
  return statusUpdatedAt <= pausedAt;
}

/**
 * Dựng bảng tra cứu null-prototype chứa các player.id hợp lệ thuộc flight.players.
 */
function buildAllowedFlightPlayerIds(flightRecord) {
  const allowed = Object.create(null);
  const players = readJsonField(flightRecord, "players", []);
  if (!Array.isArray(players)) return allowed;
  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    if (!p || typeof p !== "object") continue;
    const pid = String(p.id || "").trim();
    if (!pid || isForbiddenObjectKey(pid)) continue;
    allowed[pid] = true;
  }
  return allowed;
}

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
    .replace(/[^a-z0-9_-]+/g, "-")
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

const SETTINGS_LEADERBOARD_STRIP_KEYS = [
  "auditLog",
  "auditLogs",
  "backups",
  "backupHistory",
  "importDraft",
  "importDrafts",
  "excelImportDraft",
  "rawImport",
  "rawImportRows",
  "draftRoster",
  "setupDraft",
  "caddieNotes",
  "internalNotes",
  "internalSync",
  "syncDebug",
  "debugState",
  "migrationLog",
  "snapshots"
];

const SETTINGS_TV_STRIP_KEYS = [
  "caddieScoringMode",
  "autoLockEnabled",
  "autoLockDelaySeconds",
  "resultStatusReason",
  "resultStatusUpdatedBy"
];

const ENTITY_LEADERBOARD_STRIP_KEYS = [
  "pin",
  "pinHash",
  "caddieNote",
  "caddieNotes",
  "notes",
  "internalNote",
  "syncMeta",
  "internalSync",
  "auditLog",
  "history",
  "draftScores"
];

const ENTITY_TV_STRIP_KEYS = [
  "adminUnlockedOverride",
  "startHoleExplicit"
];

/**
 * Chuẩn hóa tên projection công khai: "full" | "leaderboard" | "tv".
 */
function normalizeProjection(rawProjection) {
  const val = String(rawProjection || "").trim().toLowerCase();
  if (val === "leaderboard" || val === "tv") return val;
  return "full";
}

/**
 * Băm nhanh chuỗi sang 16 ký tự hex ổn định (dùng $security.sha256 trong PocketBase,
 * fallback FNV-1a kép khi chạy unit test Node.js).
 */
function hashStringShort(input) {
  const str = String(input || "");
  if (typeof $security !== "undefined" && $security && typeof $security.sha256 === "function") {
    try {
      return String($security.sha256(str)).slice(0, 16);
    } catch (_) {}
  }
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= ch + ((i & 0xff) << 1);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0");
}

/**
 * Chuẩn hóa 1 token ETag về phần chuỗi bên trong dấu ngoặc kép (hỗ trợ so sánh yếu RFC 7232).
 */
function stripWeakPrefix(tag) {
  const trimmed = String(tag || "").trim();
  if (trimmed.startsWith("W/") || trimmed.startsWith("w/")) {
    return trimmed.slice(2).trim();
  }
  return trimmed;
}

/**
 * Kiểm tra header `If-None-Match` (hỗ trợ danh sách phân tách dấu phẩy, `*`, weak/strong ETag).
 */
function etagMatchesIfNoneMatch(ifNoneMatchHeader, etag) {
  const raw = String(ifNoneMatchHeader || "").trim();
  const target = stripWeakPrefix(etag);
  if (!raw || !target) return false;
  if (raw === "*") return true;
  const parts = raw.split(",");
  for (let i = 0; i < parts.length; i++) {
    const candidate = stripWeakPrefix(parts[i]);
    if (candidate === "*" || (candidate && candidate === target)) {
      return true;
    }
  }
  return false;
}

/**
 * Đọc header request an toàn trong PocketBase JSVM v0.40.6.
 */
function getRequestHeader(e, headerName) {
  if (!e) return "";
  try {
    if (e.request && e.request.header && typeof e.request.header.get === "function") {
      const val = e.request.header.get(headerName);
      if (val) return String(val);
    }
  } catch (_) {}
  try {
    const info = typeof e.requestInfo === "function" ? e.requestInfo() : null;
    const headers = info && info.headers ? info.headers : null;
    if (headers) {
      const lower = String(headerName || "").toLowerCase();
      const under = lower.replace(/-/g, "_");
      const val = headers[under] || headers[lower] || headers[headerName];
      if (val) return String(val);
    }
  } catch (_) {}
  return "";
}

/**
 * Ghi header response an toàn trong PocketBase JSVM v0.40.6.
 */
function setResponseHeader(e, name, value) {
  if (!e || !e.response) return;
  try {
    const hdr = typeof e.response.header === "function" ? e.response.header() : e.response.header;
    if (hdr && typeof hdr.set === "function") {
      hdr.set(String(name), String(value));
    }
  } catch (_) {}
}

/**
 * Lọc bỏ `adminPin` và mọi trường PIN nhạy cảm khỏi `settings` trước khi trả ra public / mirror.
 */
function sanitizeSettingsForPublic(settings) {
  const src = settings && typeof settings === "object" ? settings : {};
  const copy = Object.assign({}, src);
  const hasAdminPin = Boolean(copy.adminPin || copy.hasAdminPin);
  delete copy.adminPin;
  delete copy.pin;
  delete copy.pinHash;
  delete copy.privatePins;
  delete copy.pinClaims;
  copy.hasAdminPin = hasAdminPin;
  return copy;
}

/**
 * Kiểm tra xem Match Play Ngày 2/3 có phải đang ẩn công khai hay không.
 */
function shouldHideMatchPlayLaterDays(settings, opts) {
  if (opts && opts.includePrivateDays === true) return false;
  if (!settings || typeof settings !== "object") return false;
  const fmt = String(settings.formatType || "").trim().toLowerCase();
  if (fmt.startsWith("stroke_")) return false;
  return Boolean(settings.multiDayMatchPlay && !settings.showDay2Public);
}

/**
 * Kiểm tra xem formatType có thuộc nhóm thể thức Peoria hay không.
 */
function isPeoriaFormat(formatType) {
  const fmt = String(formatType || "").trim().toLowerCase();
  return (
    fmt === "stroke_peoria" ||
    fmt === "stroke_double_peoria" ||
    fmt === "stroke_modified_peoria"
  );
}

/**
 * Kiểm tra xem kết quả & hố ẩn Peoria có đang phải ẩn công khai hay không.
 */
function shouldHidePeoriaResults(settings, opts) {
  if (opts && opts.includePrivateDays === true) return false;
  if (!settings || typeof settings !== "object") return false;
  if (!isPeoriaFormat(settings.formatType)) return false;
  if (settings.peoriaConfig && settings.peoriaConfig.revealPublic) return false;
  const status = String(settings.resultStatus || "").trim().toUpperCase();
  return status !== "OFFICIAL" && status !== "ARCHIVED";
}

/**
 * Che kín cấu hình hố ẩn Peoria khi chưa công bố công khai.
 */
function redactPeoriaSettingsForPublic(settings) {
  const src = settings && typeof settings === "object" ? settings : {};
  const copy = Object.assign({}, src);
  const rawPeoria =
    src.peoriaConfig && typeof src.peoriaConfig === "object" ? src.peoriaConfig : {};
  const peoriaCopy = Object.assign({}, rawPeoria);
  peoriaCopy.hiddenHolesByCombo = {};
  copy.peoriaConfig = peoriaCopy;
  copy.peoriaHiddenByPrivacy = true;
  return copy;
}

/**
 * Xóa điểm số từng hố của flight Peoria khi chưa công bố công khai.
 */
function redactFlightForPeoriaPrivacy(flight) {
  if (!flight || typeof flight !== "object") return flight;
  const copy = Object.assign({}, flight);
  delete copy.pin;
  delete copy.pinHash;
  copy.scores = {};
  return copy;
}

/**
 * Che kín thông tin cặp đấu & điểm của trận Match Play Ngày 2/3 đang ẩn công khai.
 */
function redactMatchForPrivacy(match) {
  if (!match || typeof match !== "object") return match;
  const copy = Object.assign({}, match);
  delete copy.pin;
  delete copy.pinHash;
  copy.teamAPlayers = [];
  copy.teamBPlayers = [];
  copy.holes = {};
  copy.scores = {};
  copy.startingUp = 0;
  copy.hiddenByPrivacy = true;
  return copy;
}

/**
 * Lọc projection cho `settings` (giữ 100% trường cần render Leaderboard/TV).
 */
function projectSettingsForPublic(settings, projection) {
  const clean = sanitizeSettingsForPublic(settings);
  const proj = normalizeProjection(projection);
  if (proj === "full") return clean;

  for (let i = 0; i < SETTINGS_LEADERBOARD_STRIP_KEYS.length; i++) {
    delete clean[SETTINGS_LEADERBOARD_STRIP_KEYS[i]];
  }
  if (proj === "tv") {
    for (let i = 0; i < SETTINGS_TV_STRIP_KEYS.length; i++) {
      delete clean[SETTINGS_TV_STRIP_KEYS[i]];
    }
  }
  return clean;
}

/**
 * Lọc projection cho 1 flight công khai (giữ nguyên `scores` & `players` để tính điểm chuẩn).
 */
function projectFlightForPublic(flight, projection) {
  if (!flight || typeof flight !== "object") return flight;
  const copy = Object.assign({}, flight);
  delete copy.pin;
  delete copy.pinHash;
  const proj = normalizeProjection(projection);
  if (proj === "full") return copy;

  for (let i = 0; i < ENTITY_LEADERBOARD_STRIP_KEYS.length; i++) {
    delete copy[ENTITY_LEADERBOARD_STRIP_KEYS[i]];
  }
  if (proj === "tv") {
    for (let i = 0; i < ENTITY_TV_STRIP_KEYS.length; i++) {
      delete copy[ENTITY_TV_STRIP_KEYS[i]];
    }
  }
  return copy;
}

/**
 * Lọc projection + privacy cho 1 match công khai.
 */
function projectMatchForPublic(match, projection, hideLaterDays) {
  if (!match || typeof match !== "object") return match;
  let copy = Object.assign({}, match);
  delete copy.pin;
  delete copy.pinHash;
  if (hideLaterDays && Number(copy.day || 1) >= 2) {
    copy = redactMatchForPrivacy(copy);
  }
  const proj = normalizeProjection(projection);
  if (proj === "full") return copy;

  for (let i = 0; i < ENTITY_LEADERBOARD_STRIP_KEYS.length; i++) {
    delete copy[ENTITY_LEADERBOARD_STRIP_KEYS[i]];
  }
  if (proj === "tv") {
    for (let i = 0; i < ENTITY_TV_STRIP_KEYS.length; i++) {
      delete copy[ENTITY_TV_STRIP_KEYS[i]];
    }
  }
  return copy;
}

/**
 * Kiểm tra xem `authRecord` có phải là Admin hợp lệ của giải đấu hay không.
 */
function isAuthorizedTournamentAdmin(app, authRecord, rawSlug) {
  if (!authRecord || !app) return false;
  try {
    const actor = resolveActor(app, authRecord, rawSlug);
    return Boolean(actor && actor.isAdmin);
  } catch (_) {
    return false;
  }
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

  if (actor && actor.isCaddie && isPeoriaFormat(settings && settings.formatType)) {
    throw fail(403, "PERMISSION_DENIED", "Thể thức Peoria không hỗ trợ Caddie nhập điểm trực tiếp.");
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
 * Trích xuất nhanh danh sách object/record từ mảng hoặc map `{ [id]: item }`.
 */
function toEntityList(collection) {
  if (!collection) return [];
  if (Array.isArray(collection)) return collection;
  if (typeof collection === "object") {
    const keys = Object.keys(collection);
    const out = [];
    for (let i = 0; i < keys.length; i++) {
      if (collection[keys[i]]) out.push(collection[keys[i]]);
    }
    return out;
  }
  return [];
}

/**
 * Đọc trường số nguyên / thực / chuỗi an toàn cho cả PocketBase Record lẫn plain JS object.
 */
function readRecInt(obj, field) {
  if (!obj) return 0;
  if (typeof obj.getInt === "function") return Number(obj.getInt(field)) || 0;
  return Number(obj[field]) || 0;
}

function readRecFloat(obj, field) {
  if (!obj) return 0;
  if (typeof obj.getFloat === "function") return Number(obj.getFloat(field)) || 0;
  return Number(obj[field]) || 0;
}

function readRecString(obj, field) {
  if (!obj) return "";
  if (typeof obj.getString === "function") return String(obj.getString(field) || "");
  return obj[field] !== undefined && obj[field] !== null ? String(obj[field]) : "";
}

/**
 * Tính ETag yếu ổn định cho payload giải đấu công khai.
 */
function computePublicTournamentEtag(tourn, flights, matches, projection, includePrivateDays) {
  const proj = normalizeProjection(projection);
  const slug = sanitizeSlug(readRecString(tourn, "slug")) || "t";
  const tournRev = readRecInt(tourn, "rev");
  const tournUpdated = readRecString(tourn, "updated") || String(readRecFloat(tourn, "updatedAt"));

  const settings =
    tourn && typeof tourn.getString === "function"
      ? readJsonField(tourn, "settings", {})
      : tourn && tourn.settings && typeof tourn.settings === "object"
        ? tourn.settings
        : {};
  const showDay2Public = settings && settings.showDay2Public ? "1" : "0";
  const multiDay = settings && settings.multiDayMatchPlay ? "1" : "0";
  const privFlag = includePrivateDays ? "1" : "0";
  const peoriaHidden = shouldHidePeoriaResults(settings, {
    includePrivateDays: includePrivateDays
  })
    ? "1"
    : "0";

  const summarizeEntities = (list, idField) => {
    const arr = toEntityList(list);
    let maxRev = 0;
    let sumRev = 0;
    let maxUpdated = 0;
    const parts = [];
    for (let i = 0; i < arr.length; i++) {
      const item = arr[i];
      if (!item) continue;
      const eid = readRecString(item, idField) || readRecString(item, "id") || String(i);
      const rev = readRecInt(item, "rev");
      const upd = readRecFloat(item, "updatedAt");
      if (rev > maxRev) maxRev = rev;
      sumRev += rev;
      if (upd > maxUpdated) maxUpdated = upd;
      parts.push(`${eid}:${rev}:${upd}`);
    }
    parts.sort();
    return `${arr.length}|${maxRev}|${sumRev}|${maxUpdated}|${parts.join(",")}`;
  };

  const flightSig = summarizeEntities(flights, "flight_id");
  const matchSig = summarizeEntities(matches, "match_id");

  const seed = [
    "dgl_pub_v1",
    slug,
    String(tournRev),
    tournUpdated,
    multiDay,
    showDay2Public,
    privFlag,
    peoriaHidden,
    proj,
    flightSig,
    matchSig
  ].join("#");

  return `W/"${slug}-${hashStringShort(seed)}"`;
}

/**
 * Tính ETag yếu ổn định cho 1 phiếu điểm đơn lẻ (`/api/dgl/public/{slug}/scorecard/{entityId}`).
 */
function computeScorecardEtag(slug, entityType, entity, tournRev, hiddenByPrivacy) {
  const cleanSlug = sanitizeSlug(slug) || "t";
  const eid = readRecString(entity, entityType === "match" ? "match_id" : "flight_id") || readRecString(entity, "id") || "e";
  const rev = readRecInt(entity, "rev");
  const upd = readRecFloat(entity, "updatedAt");
  const seed = [
    "dgl_sc_v1",
    cleanSlug,
    String(entityType || "flight"),
    eid,
    String(tournRev || 0),
    String(rev),
    String(upd),
    hiddenByPrivacy ? "1" : "0"
  ].join("#");
  return `W/"${cleanSlug}-${eid}-${hashStringShort(seed)}"`;
}

/**
 * Tính ETag yếu ổn định cho trang danh mục Portal Index.
 */
function computePortalIndexEtag(items, page, perPage, totalItems) {
  const arr = Array.isArray(items) ? items : [];
  const safePage = Number(page) || 1;
  const safePerPage = Number(perPage) || arr.length || 24;
  const total = typeof totalItems === "number" && !isNaN(totalItems) ? totalItems : arr.length;
  const parts = [];
  for (let i = 0; i < arr.length; i++) {
    const it = arr[i];
    if (!it) continue;
    parts.push(
      [
        String(it.slug || ""),
        String(Number(it.updatedAt) || 0),
        it.isPublicOnPortal ? "1" : "0",
        String(it.status || ""),
        String(it.name || ""),
        String(it.startDate || ""),
        String(it.endDate || ""),
        String(it.dateRangeText || ""),
        String(it.bannerThumbUrl || "")
      ].join(":")
    );
  }
  const seed = `dgl_portal_v1#${safePage}#${safePerPage}#${total}#${parts.join("|")}`;
  return `W/"portal-${safePage}-${safePerPage}-${hashStringShort(seed)}"`;
}

function formatDateRangeVN(startDate, endDate) {
  const fmtOne = (raw) => {
    const s = String(raw || "").trim();
    const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (m) return `${m[3]}/${m[2]}/${m[1]}`;
    return s;
  };
  const a = fmtOne(startDate);
  const b = fmtOne(endDate);
  if (a && b && a !== b) return `${a} - ${b}`;
  return a || b || "";
}

/**
 * Chiếu 1 bản ghi `tournaments` sang mục Portal Index gọn nhẹ (chuẩn P1.8).
 */
function projectPortalIndexRecord(rec) {
  const settings = sanitizeSettingsForPublic(readJsonField(rec, "settings", {}));
  const meta = readJsonField(rec, "meta", {});
  const updatedAt = Number(rec.getFloat("updatedAt")) || 0;
  const primaryCombo = String(meta.courseCombo || settings.courseCombo || "AB");
  const startDate = String(settings.startDate || meta.startDate || "");
  const endDate = String(settings.endDate || meta.endDate || "");
  const formattedDateRange = formatDateRangeVN(startDate, endDate);
  return {
    slug: rec.getString("slug"),
    pbId: rec.id,
    name: String(meta.name || settings.name || settings.tournamentName || rec.getString("slug")),
    subtitle: String(meta.subtitle || settings.subtitle || "Dragon Golf Links"),
    startDate: startDate,
    endDate: endDate,
    dateRangeText: String(formattedDateRange || meta.dateRangeText || settings.dateRangeText || ""),
    formatType: String(meta.formatType || settings.formatType || "stroke_net"),
    courseCombo: primaryCombo,
    activeCourseCombos: Array.isArray(meta.activeCourseCombos)
      ? meta.activeCourseCombos
      : Array.isArray(settings.activeCourseCombos)
        ? settings.activeCourseCombos
        : [primaryCombo],
    bannerThumbUrl: String(meta.bannerThumbUrl || settings.bannerThumbUrl || ""),
    isPublicOnPortal: rec.getBool("isPublicOnPortal"),
    status: String(settings.resultStatus || meta.status || "active"),
    createdAt: Number(meta.createdAt) || updatedAt,
    updatedAt: updatedAt
  };
}

/**
 * Đóng gói payload công khai `sharded_v2` cho 1 giải đấu (dùng bởi `/api/dgl/public/{slug}` & mirror).
 * Hỗ trợ cả chữ ký `(app, tournamentRecord, opts)` lẫn `(tournamentRecord, opts)`.
 */
function buildPublicTournamentPayload(appOrTournament, tournamentOrOpts, maybeOpts) {
  let app = appOrTournament;
  let tournamentRecord = tournamentOrOpts;
  let opts = maybeOpts && typeof maybeOpts === "object" ? maybeOpts : {};

  if (appOrTournament && typeof appOrTournament.findRecordsByFilter !== "function") {
    tournamentRecord = appOrTournament;
    opts = tournamentOrOpts && typeof tournamentOrOpts === "object" ? tournamentOrOpts : {};
    app = typeof $app !== "undefined" ? $app : null;
  }

  const projection = normalizeProjection(opts.projection);
  const tid = tournamentRecord.id;
  const rawSettings = readJsonField(tournamentRecord, "settings", {});
  const hidePeoria = shouldHidePeoriaResults(rawSettings, opts);
  let settings = projectSettingsForPublic(rawSettings, projection);
  if (hidePeoria) {
    settings = redactPeoriaSettingsForPublic(settings);
  }
  const hideLaterDays = shouldHideMatchPlayLaterDays(rawSettings, opts);
  const tournRev = Number(tournamentRecord.getInt("rev")) || 0;

  const flightRecords = app
    ? app.findRecordsByFilter(
        "flights",
        "tournament = {:tid}",
        "order,flightNumber",
        500,
        0,
        { tid: tid }
      )
    : [];
  const flightsMap = {};
  const tournUpdatedAt = Number(tournamentRecord.getFloat("updatedAt")) || 0;
  let maxUpdated = tournUpdatedAt;
  for (let i = 0; i < flightRecords.length; i++) {
    let fl = projectFlightForPublic(serializeFlightRecord(flightRecords[i]), projection);
    if (hidePeoria) {
      fl = redactFlightForPeoriaPrivacy(fl);
    }
    flightsMap[fl.id] = fl;
    if (fl.updatedAt > maxUpdated) maxUpdated = fl.updatedAt;
  }

  const matchRecords = app
    ? app.findRecordsByFilter(
        "matches",
        "tournament = {:tid}",
        "order,matchNumber",
        500,
        0,
        { tid: tid }
      )
    : [];
  const matchesMap = {};
  for (let i = 0; i < matchRecords.length; i++) {
    const m = projectMatchForPublic(serializeMatchRecord(matchRecords[i]), projection, hideLaterDays);
    matchesMap[m.id] = m;
    if (m.updatedAt > maxUpdated) maxUpdated = m.updatedAt;
  }

  return {
    pbId: tid,
    slug: tournamentRecord.getString("slug"),
    schemaVersion: Number(tournamentRecord.getInt("schemaVersion")) || 6,
    storageLayout: tournamentRecord.getString("storageLayout") || "sharded_v2",
    rev: tournRev,
    revision: tournRev,
    projection: projection,
    settings: settings,
    flights: flightsMap,
    matches: matchesMap,
    tournamentUpdatedAt: tournUpdatedAt,
    updatedAt: maxUpdated || 0
  };
}

/**
 * Đóng gói chi tiết 1 phiếu điểm đơn lẻ (flight hoặc match) cho endpoint on-demand.
 * Luôn tôn trọng quy tắc ẩn Match Play Ngày 2/3 cho người xem công khai.
 * Hỗ trợ cả `(app, tourn, entityType, entityId, opts)` lẫn `(tourn, entityType, entityId, opts)`.
 */
function buildSingleScorecardDetailPayload(appOrTourn, tournOrType, typeOrId, idOrOpts, maybeOpts) {
  let app = appOrTourn;
  let tourn = tournOrType;
  let entityType = typeOrId;
  let entityId = idOrOpts;
  let opts = maybeOpts && typeof maybeOpts === "object" ? maybeOpts : {};

  if (appOrTourn && typeof appOrTourn.findFirstRecordByFilter !== "function") {
    tourn = appOrTourn;
    entityType = tournOrType;
    entityId = typeOrId;
    opts = idOrOpts && typeof idOrOpts === "object" ? idOrOpts : {};
    app = typeof $app !== "undefined" ? $app : null;
  }

  const cleanId = String(entityId || "").trim();
  if (!app || !tourn || !cleanId) return null;

  const slug = tourn.getString("slug");
  const rawSettings = readJsonField(tourn, "settings", {});
  const hideLaterDays = shouldHideMatchPlayLaterDays(rawSettings, opts);
  const hidePeoria = shouldHidePeoriaResults(rawSettings, opts);
  let projectedSettings = projectSettingsForPublic(rawSettings, "leaderboard");
  if (hidePeoria) {
    projectedSettings = redactPeoriaSettingsForPublic(projectedSettings);
  }
  const tournRev = Number(tourn.getInt("rev")) || 0;
  const rawType = String(entityType || "").trim().toLowerCase();

  let resolvedType = rawType === "match" || rawType === "flight" ? rawType : "";
  let rec = null;

  if (resolvedType) {
    rec = findEntityRecord(app, resolvedType, tourn.id, cleanId);
  } else {
    const preferMatch = !String(rawSettings.formatType || "").toLowerCase().startsWith("stroke_");
    const order = preferMatch ? ["match", "flight"] : ["flight", "match"];
    for (let i = 0; i < order.length; i++) {
      const candidate = findEntityRecord(app, order[i], tourn.id, cleanId);
      if (candidate) {
        resolvedType = order[i];
        rec = candidate;
        break;
      }
    }
  }

  if (!rec || !resolvedType) return null;

  let entity = resolvedType === "match" ? serializeMatchRecord(rec) : serializeFlightRecord(rec);
  delete entity.pin;
  delete entity.pinHash;

  let hiddenByPrivacy = false;
  let peoriaHiddenByPrivacy = false;
  if (resolvedType === "match" && hideLaterDays && Number(entity.day || 1) >= 2) {
    entity = redactMatchForPrivacy(entity);
    hiddenByPrivacy = true;
  } else if (resolvedType === "flight" && hidePeoria) {
    entity = redactFlightForPeoriaPrivacy(entity);
    peoriaHiddenByPrivacy = true;
  }

  const etag = computeScorecardEtag(
    slug,
    resolvedType,
    entity,
    tournRev,
    Boolean(hiddenByPrivacy || hidePeoria)
  );
  return {
    slug: slug,
    entityType: resolvedType,
    entityId: entity.id || cleanId,
    hiddenByPrivacy: hiddenByPrivacy,
    peoriaHiddenByPrivacy: peoriaHiddenByPrivacy,
    settings: projectedSettings,
    rev: Number(entity.rev) || 0,
    tournamentRev: tournRev,
    revision: tournRev,
    updatedAt: Number(entity.updatedAt) || Number(tourn.getFloat("updatedAt")) || 0,
    etag: etag,
    entity: entity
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
  MAX_BACKUPS_PER_TOURNAMENT,
  PIN_RATE_LIMIT_CONFIG,
  normalizeClientIp,
  extractClientIp,
  hashIpKey,
  computeLockoutSeconds,
  isForbiddenObjectKey,
  RTDB_PURGE_SLUG_BRANCHES,
  FIREBASE_PURGE_COOLDOWN_MS,
  FIREBASE_PURGE_STORE_KEY,
  FIREBASE_PURGE_EPOCH_STORE_KEY,
  isSystemAdminAuthRecord,
  readRtdbPurgeEnv,
  readLastFirebasePurgeAt,
  writeLastFirebasePurgeAt,
  readFirebasePurgeEpoch,
  bumpFirebasePurgeEpoch,
  parseHttpJsonBody,
  findAllTournaments,
  sanitizePlainObjectKeys,
  sanitizeNestedScoreMap,
  sanitizeNestedPinVault,
  isMirrorEligibleStatus,
  isTournamentMirrorPaused,
  buildAllowedFlightPlayerIds,
  fail,
  sanitizeSlug,
  normalizePinValue,
  computePinHash,
  readJsonField,
  normalizeProjection,
  hashStringShort,
  etagMatchesIfNoneMatch,
  getRequestHeader,
  setResponseHeader,
  sanitizeSettingsForPublic,
  shouldHideMatchPlayLaterDays,
  isPeoriaFormat,
  shouldHidePeoriaResults,
  redactPeoriaSettingsForPublic,
  redactFlightForPeoriaPrivacy,
  redactMatchForPrivacy,
  projectSettingsForPublic,
  projectFlightForPublic,
  projectMatchForPublic,
  isAuthorizedTournamentAdmin,
  findTournamentBySlug,
  findEntityRecord,
  resolveActor,
  assertScoringAllowed,
  checkAndRecordOpId,
  serializeFlightRecord,
  serializeMatchRecord,
  computePublicTournamentEtag,
  computeScorecardEtag,
  computePortalIndexEtag,
  projectPortalIndexRecord,
  buildPublicTournamentPayload,
  buildSingleScorecardDetailPayload,
  clampHoleNumber
};
