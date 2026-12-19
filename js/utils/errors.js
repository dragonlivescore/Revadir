/**
 * ============================================================================
 * CHUẨN HÓA MÃ LỖI, PHÂN LOẠI MỨC ĐỘ & THÔNG ĐIỆP AN TOÀN CHO NGƯỜI DÙNG
 * ============================================================================
 * Module thuần (0 import ngoài), dùng chung cho tầng DataService, Engines, App & UI.
 */

export const LOG_LEVELS = Object.freeze({
  DEBUG: "DEBUG",
  INFO: "INFO",
  WARN: "WARN",
  ERROR: "ERROR",
  USER_ACTION_REQUIRED: "USER_ACTION_REQUIRED"
});

export const ERROR_CODES = Object.freeze({
  OFFLINE: "ERR_OFFLINE",
  TIMEOUT: "ERR_TIMEOUT",
  PERMISSION_DENIED: "ERR_PERMISSION_DENIED",
  PIN_INVALID: "ERR_PIN_INVALID",
  PIN_SYNC_FAILED: "ERR_PIN_SYNC_FAILED",
  LOCKED: "ERR_LOCKED",
  RESULT_OFFICIAL_LOCKED: "ERR_RESULT_OFFICIAL_LOCKED",
  TOURNAMENT_ARCHIVED: "ERR_TOURNAMENT_ARCHIVED",
  TOURNAMENT_DRAFT: "ERR_TOURNAMENT_DRAFT",
  QUOTA_EXCEEDED: "ERR_QUOTA_EXCEEDED",
  STORAGE_QUOTA: "ERR_STORAGE_QUOTA",
  VALIDATION: "ERR_VALIDATION",
  SAFETY_BLOCK: "ERR_SAFETY_BLOCK",
  CONFLICT: "ERR_CONFLICT",
  ENGINE_UNAVAILABLE: "ERR_ENGINE_UNAVAILABLE",
  MODULE_LOAD_FAILED: "ERR_MODULE_LOAD_FAILED",
  UNKNOWN: "ERR_UNKNOWN"
});

export const ERROR_CATALOG = Object.freeze({
  [ERROR_CODES.OFFLINE]: Object.freeze({
    code: ERROR_CODES.OFFLINE,
    category: "offline",
    level: LOG_LEVELS.WARN,
    retryable: true,
    affectsData: false,
    userMessage: "Thiết bị đang ngoại tuyến hoặc mất kết nối máy chủ. Hệ thống sẽ tự đồng bộ khi có mạng.",
    caddieMessage: "Mất kết nối mạng — điểm đã lưu tạm trên máy và sẽ tự gửi khi có sóng."
  }),
  [ERROR_CODES.TIMEOUT]: Object.freeze({
    code: ERROR_CODES.TIMEOUT,
    category: "timeout",
    level: LOG_LEVELS.WARN,
    retryable: true,
    affectsData: false,
    userMessage: "Kết nối máy chủ phản hồi quá chậm (hết thời gian chờ). Dữ liệu đã được giữ an toàn để thử lại.",
    caddieMessage: "Mạng yếu, hết thời gian chờ — điểm đã lưu tạm trên máy để tự gửi lại."
  }),
  [ERROR_CODES.PERMISSION_DENIED]: Object.freeze({
    code: ERROR_CODES.PERMISSION_DENIED,
    category: "permission",
    level: LOG_LEVELS.USER_ACTION_REQUIRED,
    retryable: false,
    affectsData: true,
    userMessage: "Không có quyền thực hiện thao tác hoặc phiên xác thực đã hết hạn. Vui lòng đăng nhập lại.",
    caddieMessage: "Hết quyền ghi điểm hoặc phiên đã hết hạn. Vui lòng nhập lại PIN hoặc báo BTC."
  }),
  [ERROR_CODES.PIN_INVALID]: Object.freeze({
    code: ERROR_CODES.PIN_INVALID,
    category: "permission",
    level: LOG_LEVELS.USER_ACTION_REQUIRED,
    retryable: false,
    affectsData: false,
    userMessage: "Mã PIN không chính xác hoặc chưa được mở công khai.",
    caddieMessage: "Mã PIN không hợp lệ. Vui lòng kiểm tra lại phiếu mã từ BTC."
  }),
  [ERROR_CODES.PIN_SYNC_FAILED]: Object.freeze({
    code: ERROR_CODES.PIN_SYNC_FAILED,
    category: "sync",
    level: LOG_LEVELS.USER_ACTION_REQUIRED,
    retryable: true,
    affectsData: true,
    userMessage: "Chưa đồng bộ được bảng mã PIN lên máy chủ. Caddie có thể chưa đăng nhập được bằng PIN mới.",
    caddieMessage: "Chưa đồng bộ được mã PIN. Vui lòng báo Ban Tổ Chức kiểm tra lại."
  }),
  [ERROR_CODES.LOCKED]: Object.freeze({
    code: ERROR_CODES.LOCKED,
    category: "lock",
    level: LOG_LEVELS.USER_ACTION_REQUIRED,
    retryable: false,
    affectsData: true,
    userMessage: "Bảng điểm đã khóa, không thể chỉnh sửa thêm.",
    caddieMessage: "Bảng điểm đã khóa — không thể sửa điểm. Liên hệ BTC nếu cần mở khóa."
  }),
  [ERROR_CODES.RESULT_OFFICIAL_LOCKED]: Object.freeze({
    code: ERROR_CODES.RESULT_OFFICIAL_LOCKED,
    category: "lock",
    level: LOG_LEVELS.USER_ACTION_REQUIRED,
    retryable: false,
    affectsData: true,
    userMessage: "Kết quả giải đấu đã chốt CHÍNH THỨC (OFFICIAL) — chỉ Admin có lý do mới có thể mở khóa.",
    caddieMessage: "Kết quả giải đã chốt CHÍNH THỨC — không thể sửa điểm."
  }),
  [ERROR_CODES.TOURNAMENT_ARCHIVED]: Object.freeze({
    code: ERROR_CODES.TOURNAMENT_ARCHIVED,
    category: "lock",
    level: LOG_LEVELS.USER_ACTION_REQUIRED,
    retryable: false,
    affectsData: true,
    userMessage: "Giải đấu đã đóng (ARCHIVED) và chuyển sang chế độ chỉ đọc.",
    caddieMessage: "Giải đấu đã kết thúc và khóa lưu trữ — không thể sửa điểm."
  }),
  [ERROR_CODES.TOURNAMENT_DRAFT]: Object.freeze({
    code: ERROR_CODES.TOURNAMENT_DRAFT,
    category: "lock",
    level: LOG_LEVELS.USER_ACTION_REQUIRED,
    retryable: false,
    affectsData: true,
    userMessage: "Giải đấu đang ở trạng thái NHÁP (DRAFT) — chưa mở nhập điểm cho Caddie.",
    caddieMessage: "Giải đấu chưa mở nhập điểm chính thức. Vui lòng chờ thông báo từ BTC."
  }),
  [ERROR_CODES.QUOTA_EXCEEDED]: Object.freeze({
    code: ERROR_CODES.QUOTA_EXCEEDED,
    category: "quota",
    level: LOG_LEVELS.ERROR,
    retryable: false,
    affectsData: true,
    userMessage: "Database đã chạm giới hạn quota hoặc kết nối đồng thời. Cần chuyển sang DB dự phòng.",
    caddieMessage: "Hệ thống đang quá tải — vui lòng chờ giây lát hoặc báo Ban Tổ Chức."
  }),
  [ERROR_CODES.STORAGE_QUOTA]: Object.freeze({
    code: ERROR_CODES.STORAGE_QUOTA,
    category: "storage",
    level: LOG_LEVELS.USER_ACTION_REQUIRED,
    retryable: false,
    affectsData: true,
    userMessage: "Bộ nhớ trình duyệt (localStorage) đã đầy hoặc không khả dụng. Vui lòng giữ kết nối mạng ổn định.",
    caddieMessage: "Bộ nhớ máy bị đầy — hãy giữ nguyên màn hình và đảm bảo có sóng mạng để lưu trực tiếp."
  }),
  [ERROR_CODES.VALIDATION]: Object.freeze({
    code: ERROR_CODES.VALIDATION,
    category: "validation",
    level: LOG_LEVELS.USER_ACTION_REQUIRED,
    retryable: false,
    affectsData: false,
    userMessage: "Dữ liệu nhập chưa hợp lệ hoặc còn thiếu thông tin bắt buộc.",
    caddieMessage: "Thông tin nhập chưa hợp lệ. Vui lòng kiểm tra lại."
  }),
  [ERROR_CODES.SAFETY_BLOCK]: Object.freeze({
    code: ERROR_CODES.SAFETY_BLOCK,
    category: "validation",
    level: LOG_LEVELS.USER_ACTION_REQUIRED,
    retryable: false,
    affectsData: false,
    userMessage: "Thao tác bị chặn để bảo toàn dữ liệu hiện có trên máy chủ.",
    caddieMessage: "Thao tác tạm bị chặn để bảo vệ dữ liệu. Vui lòng báo BTC."
  }),
  [ERROR_CODES.CONFLICT]: Object.freeze({
    code: ERROR_CODES.CONFLICT,
    category: "sync",
    level: LOG_LEVELS.WARN,
    retryable: true,
    affectsData: false,
    userMessage: "Thao tác khác đang chạy song song. Vui lòng đợi giây lát rồi thử lại.",
    caddieMessage: "Hệ thống đang xử lý lượt trước, vui lòng đợi giây lát."
  }),
  [ERROR_CODES.ENGINE_UNAVAILABLE]: Object.freeze({
    code: ERROR_CODES.ENGINE_UNAVAILABLE,
    category: "sync",
    level: LOG_LEVELS.ERROR,
    retryable: true,
    affectsData: false,
    userMessage: "Cơ sở dữ liệu hiện không khả dụng hoặc chưa được cấu hình.",
    caddieMessage: "Máy chủ tạm gián đoạn — vui lòng chờ giây lát hoặc thử làm mới."
  }),
  [ERROR_CODES.MODULE_LOAD_FAILED]: Object.freeze({
    code: ERROR_CODES.MODULE_LOAD_FAILED,
    category: "system",
    level: LOG_LEVELS.ERROR,
    retryable: true,
    affectsData: false,
    userMessage: "Không tải được module chức năng. Vui lòng kiểm tra kết nối mạng và thử lại.",
    caddieMessage: "Không tải được màn hình. Vui lòng kiểm tra sóng mạng và thử lại."
  }),
  [ERROR_CODES.UNKNOWN]: Object.freeze({
    code: ERROR_CODES.UNKNOWN,
    category: "system",
    level: LOG_LEVELS.ERROR,
    retryable: false,
    affectsData: false,
    userMessage: "Đã xảy ra lỗi không xác định. Vui lòng thử lại hoặc kiểm tra kết nối.",
    caddieMessage: "Có lỗi tạm thời — vui lòng thử lại hoặc báo Ban Tổ Chức."
  })
});

function getCatalogEntry(standardCode) {
  return ERROR_CATALOG[standardCode] || ERROR_CATALOG[ERROR_CODES.UNKNOWN];
}

export function classifyErrorCode(err) {
  if (!err) return ERROR_CODES.UNKNOWN;

  if (typeof err === "object" && err.standardCode && ERROR_CATALOG[err.standardCode]) {
    return err.standardCode;
  }

  const rawCode =
    typeof err === "string"
      ? err
      : String(err?.code || err?.errorCode || err?.name || "");
  const codeLower = rawCode.trim().toLowerCase();
  const codeUpper = rawCode.trim().toUpperCase();
  const msg = typeof err === "string" ? err : String(err?.message || "");
  const msgLower = msg.toLowerCase();

  if (codeUpper === "ERROR" || codeUpper === "TYPEERROR" || codeUpper === "REFERENCEERROR") {
    // Do not let native Error constructor names mask more specific message hints below
  }

  // 1. Lock codes (strictly before generic checks)
  if (codeUpper === "RESULT_OFFICIAL_LOCKED" || codeUpper === ERROR_CODES.RESULT_OFFICIAL_LOCKED) {
    return ERROR_CODES.RESULT_OFFICIAL_LOCKED;
  }
  if (codeUpper === "TOURNAMENT_ARCHIVED" || codeUpper === ERROR_CODES.TOURNAMENT_ARCHIVED) {
    return ERROR_CODES.TOURNAMENT_ARCHIVED;
  }
  if (codeUpper === "TOURNAMENT_DRAFT" || codeUpper === ERROR_CODES.TOURNAMENT_DRAFT) {
    return ERROR_CODES.TOURNAMENT_DRAFT;
  }
  if (
    codeUpper === "MATCH_LOCKED" ||
    codeUpper === "FLIGHT_LOCKED" ||
    codeUpper === ERROR_CODES.LOCKED
  ) {
    return ERROR_CODES.LOCKED;
  }

  // 2. Validation & safety block
  if (
    codeUpper === "AUDIT_REASON_REQUIRED" ||
    codeUpper === "INVALID_STATUS" ||
    codeUpper === "SAME_STATUS" ||
    codeUpper === "EXCEL_VALIDATION_FAILED" ||
    codeUpper === "INVALID_INPUT" ||
    codeUpper === "EMPTY_PIN" ||
    codeUpper === ERROR_CODES.VALIDATION
  ) {
    return ERROR_CODES.VALIDATION;
  }
  if (codeUpper === ERROR_CODES.SAFETY_BLOCK || msg.includes("CHẶN AN TOÀN")) {
    return ERROR_CODES.SAFETY_BLOCK;
  }

  // 3. PIN codes
  if (codeUpper === "PIN_SYNC_FAILED" || codeUpper === ERROR_CODES.PIN_SYNC_FAILED) {
    return ERROR_CODES.PIN_SYNC_FAILED;
  }
  if (
    codeUpper === "WRONG_PIN" ||
    codeUpper === "WRONG_ROLE" ||
    codeUpper === "PIN_RATE_LIMITED" ||
    codeUpper === "CLAIM_NOT_FOUND" ||
    codeUpper === "DAY_HIDDEN" ||
    codeUpper === "NOT_READY" ||
    codeUpper === ERROR_CODES.PIN_INVALID
  ) {
    return ERROR_CODES.PIN_INVALID;
  }

  // 4. Permission / Auth codes
  if (
    codeLower === "permission-denied" ||
    codeLower === "permission_denied" ||
    codeLower.includes("permission-denied") ||
    codeLower.includes("permission_denied") ||
    codeLower.includes("unauthenticated") ||
    codeUpper === "RULES_DENIED" ||
    codeUpper === "AUTH_ERR" ||
    codeUpper === "AUTH_NOT_CONFIGURED" ||
    codeUpper === "AUTH_NOT_ENABLED" ||
    codeUpper === "EMPTY_ANON_USER" ||
    codeUpper === ERROR_CODES.PERMISSION_DENIED ||
    msgLower.includes("insufficient permissions")
  ) {
    return ERROR_CODES.PERMISSION_DENIED;
  }

  // 5. Storage quota
  if (
    codeLower === "quotaexceedederror" ||
    codeLower === "ns_error_dom_quota_reached" ||
    codeUpper === "LOCAL_STORAGE_UNAVAILABLE" ||
    codeUpper === ERROR_CODES.STORAGE_QUOTA ||
    msgLower.includes("quotaexceedederror")
  ) {
    return ERROR_CODES.STORAGE_QUOTA;
  }

  // 6. Cloud database quota / connections / bandwidth
  if (
    codeLower.includes("resource-exhausted") ||
    codeUpper === "QUOTA_EXCEEDED" ||
    codeUpper === ERROR_CODES.QUOTA_EXCEEDED ||
    codeLower.includes("max_connections") ||
    codeLower.includes("bandwidth") ||
    codeLower.includes("rtdb_rest_402") ||
    msgLower.includes("quota exceeded") ||
    msgLower.includes("resource-exhausted")
  ) {
    return ERROR_CODES.QUOTA_EXCEEDED;
  }

  // 7. Timeout
  if (
    codeLower.includes("deadline-exceeded") ||
    codeUpper === ERROR_CODES.TIMEOUT ||
    codeLower === "aborted" ||
    msgLower.includes("timeout") ||
    msgLower.includes("hết thời gian chờ")
  ) {
    return ERROR_CODES.TIMEOUT;
  }

  // 8. Offline / transient network
  if (
    codeLower.includes("unavailable") ||
    codeUpper === "NETWORK_ERR" ||
    codeUpper === ERROR_CODES.OFFLINE ||
    codeLower.includes("network") ||
    msgLower.includes("failed to fetch") ||
    msgLower.includes("network") ||
    msgLower.includes("offline") ||
    msgLower.includes("ngoại tuyến") ||
    msgLower.includes("disconnected")
  ) {
    return ERROR_CODES.OFFLINE;
  }

  const hasSpecificNonNetworkCode =
    Boolean(codeUpper) && !["ERROR", "TYPEERROR", "DOMEXCEPTION"].includes(codeUpper);
  if (!hasSpecificNonNetworkCode && typeof navigator !== "undefined" && navigator.onLine === false) {
    return ERROR_CODES.OFFLINE;
  }

  // 9. Conflict / concurrent operation
  if (codeUpper === ERROR_CODES.CONFLICT || codeUpper === "SWITCH_IN_PROGRESS") {
    return ERROR_CODES.CONFLICT;
  }

  // 10. Dynamic module load failure
  if (
    codeUpper === ERROR_CODES.MODULE_LOAD_FAILED ||
    msgLower.includes("dynamically imported module") ||
    msgLower.includes("module script failed") ||
    msgLower.includes("loading chunk")
  ) {
    return ERROR_CODES.MODULE_LOAD_FAILED;
  }

  // 11. Engine unavailable / unconfigured
  if (
    codeUpper === "RTDB_NOT_CONFIGURED" ||
    codeUpper === "POCKETBASE_NOT_CONFIGURED" ||
    codeUpper === "RTDB_PAYLOAD_MISSING" ||
    codeUpper === "POCKETBASE_PAYLOAD_MISSING" ||
    codeUpper === "RTDB_ERROR" ||
    codeUpper === "POCKETBASE_ERROR" ||
    codeUpper === "POCKETBASE_UNAVAILABLE" ||
    codeUpper === "PB_ERROR" ||
    codeLower.includes("rtdb_rest_503") ||
    codeLower.includes("service_unavailable") ||
    codeUpper === ERROR_CODES.ENGINE_UNAVAILABLE
  ) {
    return ERROR_CODES.ENGINE_UNAVAILABLE;
  }

  return ERROR_CODES.UNKNOWN;
}

export class AppError extends Error {
  constructor(standardCode = ERROR_CODES.UNKNOWN, options = {}) {
    const entry = getCatalogEntry(standardCode);
    const userMessage = String(options.userMessage || entry.userMessage);
    const caddieMessage = String(options.caddieMessage || entry.caddieMessage || userMessage);
    const technicalMessage = String(
      options.technicalMessage || options.message || options.cause?.message || userMessage
    );
    const message = String(options.message || userMessage || technicalMessage);

    super(message);
    this.name = "AppError";
    this.standardCode = entry.code;
    this.code = options.legacyCode ? String(options.legacyCode) : entry.code;
    this.category = entry.category;
    this.level = options.level || entry.level;
    this.userMessage = userMessage;
    this.caddieMessage = caddieMessage;
    this.technicalMessage = technicalMessage;
    this.retryable =
      options.retryable !== undefined ? Boolean(options.retryable) : Boolean(entry.retryable);
    this.affectsData =
      options.affectsData !== undefined
        ? Boolean(options.affectsData)
        : Boolean(entry.affectsData);
    this.details = options.details ?? null;
    if (options.cause !== undefined) {
      this.cause = options.cause;
    }
  }
}

export function createAppError(standardCode, options = {}) {
  return new AppError(standardCode, options);
}

export function sanitizeCaddieMessage(rawText, fallbackText = ERROR_CATALOG[ERROR_CODES.UNKNOWN].caddieMessage) {
  const safeFallback = String(
    fallbackText || ERROR_CATALOG[ERROR_CODES.UNKNOWN].caddieMessage
  );
  if (rawText === null || rawText === undefined) return safeFallback;
  let cleaned = String(rawText)
    .replace(/\r?\n\s*at\s+[\s\S]*/g, "")
    .replace(/\r?\n/g, " ")
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/file:\/\/\/\S+/gi, "")
    .replace(/[A-Za-z0-9_.-]+\.(?:m?js|ts)(?::\d+(?::\d+)?)?/g, "")
    .replace(/^(?:FirebaseError|TypeError|ReferenceError|SyntaxError|DOMException|QuotaExceededError|Error):\s*/i, "")
    .replace(/\s{2,}/g, " ")
    .trim();

  if (!cleaned || cleaned.length > 180) {
    return safeFallback;
  }
  return cleaned;
}

export function normalizeError(err, overrides = {}) {
  const standardCode =
    overrides.code && ERROR_CATALOG[overrides.code]
      ? overrides.code
      : classifyErrorCode(err);
  const entry = getCatalogEntry(standardCode);

  if (err instanceof AppError && !overrides.code) {
    return {
      code: overrides.code || err.standardCode,
      rawCode: String(err.code || err.standardCode),
      category: err.category,
      level: overrides.level || err.level,
      userMessage: overrides.userMessage || err.userMessage,
      caddieMessage: sanitizeCaddieMessage(
        overrides.caddieMessage || err.caddieMessage,
        entry.caddieMessage
      ),
      technicalMessage: overrides.technicalMessage || err.technicalMessage,
      retryable: overrides.retryable !== undefined ? Boolean(overrides.retryable) : err.retryable,
      affectsData:
        overrides.affectsData !== undefined ? Boolean(overrides.affectsData) : err.affectsData,
      details: overrides.details ?? err.details ?? null,
      cause: err.cause ?? err
    };
  }

  const rawCode =
    typeof err === "string"
      ? ""
      : String(err?.code || err?.errorCode || err?.name || "");
  const rawMessage =
    typeof err === "string" ? err : String(err?.message || err?.errorMessage || "");

  const technicalMessage = String(
    overrides.technicalMessage || rawMessage || rawCode || entry.userMessage
  );

  let userMessage = overrides.userMessage;
  if (!userMessage) {
    if (
      (standardCode === ERROR_CODES.VALIDATION ||
        standardCode === ERROR_CODES.SAFETY_BLOCK ||
        standardCode === ERROR_CODES.PIN_INVALID ||
        standardCode === ERROR_CODES.CONFLICT ||
        standardCode === ERROR_CODES.PIN_SYNC_FAILED) &&
      rawMessage &&
      !rawMessage.includes("\n    at ")
    ) {
      userMessage = rawMessage;
    } else {
      userMessage = entry.userMessage;
    }
  }

  let caddieMessage = overrides.caddieMessage;
  if (!caddieMessage) {
    caddieMessage =
      standardCode === ERROR_CODES.PIN_INVALID && rawMessage
        ? sanitizeCaddieMessage(rawMessage, entry.caddieMessage)
        : entry.caddieMessage;
  } else {
    caddieMessage = sanitizeCaddieMessage(caddieMessage, entry.caddieMessage);
  }

  return {
    code: entry.code,
    rawCode: rawCode || entry.code,
    category: entry.category,
    level: overrides.level || entry.level,
    userMessage: String(userMessage),
    caddieMessage,
    technicalMessage,
    retryable:
      overrides.retryable !== undefined ? Boolean(overrides.retryable) : Boolean(entry.retryable),
    affectsData:
      overrides.affectsData !== undefined
        ? Boolean(overrides.affectsData)
        : Boolean(entry.affectsData),
    details: overrides.details ?? err?.details ?? null,
    cause: err ?? null
  };
}

export function formatErrorForCaddie(err, { prefix = "" } = {}) {
  const norm = normalizeError(err);
  const safeMsg = sanitizeCaddieMessage(norm.caddieMessage, getCatalogEntry(norm.code).caddieMessage);
  return prefix ? `${prefix}${safeMsg}` : safeMsg;
}

export function formatErrorForUser(err, { audience = "admin", prefix = "" } = {}) {
  if (audience === "caddie") {
    return formatErrorForCaddie(err, { prefix });
  }
  const norm = normalizeError(err);
  const cleanAdminMsg = sanitizeCaddieMessage(norm.userMessage, getCatalogEntry(norm.code).userMessage);
  return prefix ? `${prefix}${cleanAdminMsg}` : cleanAdminMsg;
}

export function isRetryableError(err) {
  return normalizeError(err).retryable;
}

export function isOfflineOrTimeoutError(err) {
  const code = classifyErrorCode(err);
  return code === ERROR_CODES.OFFLINE || code === ERROR_CODES.TIMEOUT;
}

export function isLockOrPermissionError(err) {
  const code = classifyErrorCode(err);
  return (
    code === ERROR_CODES.LOCKED ||
    code === ERROR_CODES.RESULT_OFFICIAL_LOCKED ||
    code === ERROR_CODES.TOURNAMENT_ARCHIVED ||
    code === ERROR_CODES.TOURNAMENT_DRAFT ||
    code === ERROR_CODES.PERMISSION_DENIED
  );
}

export function isQuotaError(err) {
  const code = classifyErrorCode(err);
  return code === ERROR_CODES.QUOTA_EXCEEDED || code === ERROR_CODES.STORAGE_QUOTA;
}

export function hasErrorCode(err, expectedCode) {
  if (!err || !expectedCode) return false;
  const target = String(expectedCode).toUpperCase();
  if (String(err.standardCode || "").toUpperCase() === target) return true;
  if (String(err.code || "").toUpperCase() === target) return true;
  if (String(err.errorCode || "").toUpperCase() === target) return true;
  return classifyErrorCode(err).toUpperCase() === target;
}
