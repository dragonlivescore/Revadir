import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

import {
  LOG_LEVELS,
  ERROR_CODES,
  ERROR_CATALOG,
  AppError,
  createAppError,
  classifyErrorCode,
  normalizeError,
  sanitizeCaddieMessage,
  formatErrorForCaddie,
  formatErrorForUser,
  isRetryableError,
  isOfflineOrTimeoutError,
  isLockOrPermissionError,
  isQuotaError,
  hasErrorCode
} from "../js/utils/errors.js";
import { logger, createLogger, sanitizeLogDetails, isTestEnvironment } from "../js/utils/logger.js";
import { DataService } from "../js/services/data-service.js";
import { ExcelService } from "../js/services/excel-service.js";
import { caddieActionsMixin } from "../js/app/caddie-actions.js";
import { modalsUtilsMixin } from "../js/app/modals-utils.js";
import { navigationMixin } from "../js/app/navigation.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const JS_ROOT = path.resolve(__dirname, "../js");

function collectJsFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectJsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith(".js")) {
      results.push(full);
    }
  }
  return results;
}

function makeTestTournament() {
  return DataService.normalizeTournament({
    schemaVersion: 6,
    storageLayout: "sharded_v2",
    settings: {
      name: "Giải Test Logging Errors",
      formatType: "stroke_net",
      courseCombo: "AB",
      activeCourseCombos: ["AB"],
      scoringLocked: false,
      autoLockEnabled: true,
      autoLockDelaySeconds: 60
    },
    flights: {
      fl_01: {
        id: "fl_01",
        flightNumber: 1,
        flightName: "Flight 01",
        courseCombo: "AB",
        startHole: 1,
        players: [{ id: "p1", name: "Golfer 1", hdc: 10 }],
        scores: { p1: { "1": 4 } }
      }
    },
    matches: {
      d1_m01: {
        id: "d1_m01",
        day: 1,
        matchNumber: 1,
        format: "SM",
        courseCombo: "AB",
        startHole: 1,
        teamAPlayers: [{ name: "A1", hdc: 10 }],
        teamBPlayers: [{ name: "B1", hdc: 10 }],
        holes: { "1": "TIGER" }
      }
    }
  });
}

describe("Task P1.4 — Chuẩn hóa logging và trạng thái lỗi", () => {
  beforeEach(() => {
    logger.resetConfig();
    logger.clearLogs();
  });

  afterEach(() => {
    logger.resetConfig();
    logger.clearLogs();
    DataService.disconnectTournament();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("1. Hỗ trợ đủ 5 cấp độ log, redact thông tin nhạy cảm & im lặng trên console khi chạy test", () => {
    expect(isTestEnvironment()).toBe(true);
    expect(Object.keys(LOG_LEVELS)).toEqual([
      "DEBUG",
      "INFO",
      "WARN",
      "ERROR",
      "USER_ACTION_REQUIRED"
    ]);

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const capturedSink = [];
    logger.configure({ sink: (entry) => capturedSink.push(entry) });

    const modLog = createLogger("test-scope");
    modLog.debug("debug check");
    modLog.info("info check");
    modLog.warn("warn check", { code: ERROR_CODES.OFFLINE, details: { adminPin: "83862026", token: "abc" } });
    modLog.error("error check", { code: ERROR_CODES.ENGINE_UNAVAILABLE });
    modLog.userActionRequired("action required", {
      code: ERROR_CODES.PERMISSION_DENIED,
      retryable: false,
      affectsData: true,
      details: { pin: "1801", password: "secret", hole: 5 }
    });

    // Im lặng trên console mặc định khi test
    expect(warnSpy).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();

    const entries = logger.getRecentLogs({ scope: "test-scope" });
    expect(entries).toHaveLength(5);
    expect(entries.map((e) => e.level)).toEqual([
      LOG_LEVELS.DEBUG,
      LOG_LEVELS.INFO,
      LOG_LEVELS.WARN,
      LOG_LEVELS.ERROR,
      LOG_LEVELS.USER_ACTION_REQUIRED
    ]);
    expect(entries[2].details.adminPin).toBe("[REDACTED]");
    expect(entries[2].details.token).toBe("[REDACTED]");
    expect(entries[4].details.pin).toBe("[REDACTED]");
    expect(entries[4].details.password).toBe("[REDACTED]");
    expect(entries[4].details.hole).toBe(5);
    expect(entries[4].affectsData).toBe(true);
    expect(entries[4].retryable).toBe(false);
    expect(capturedSink).toHaveLength(5);

    // Kiểm tra ring buffer và sanitize circular
    const circular = { token: "tok_1" };
    circular.self = circular;
    const sanitized = sanitizeLogDetails(circular);
    expect(sanitized.token).toBe("[REDACTED]");
    expect(sanitized.self).toBe("[Circular]");

    // Khi bật silentInTest: false + minLevel WARN -> console chỉ nhận WARN trở lên
    logger.configure({ silentInTest: false, minLevel: LOG_LEVELS.WARN });
    modLog.debug("hidden debug");
    modLog.info("hidden info");
    modLog.warn("visible warn");
    modLog.userActionRequired("visible action");
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledTimes(1);
  });

  it("2. Phân loại đủ các nhóm lỗi chuẩn (offline, timeout, permission denied, lock, quota, validation) kèm metadata đầy đủ", () => {
    const cases = [
      {
        input: { code: "unavailable", message: "Network offline" },
        expectedCode: ERROR_CODES.OFFLINE,
        retryable: true,
        affectsData: false
      },
      {
        input: { code: "deadline-exceeded", message: "Request timeout after 8000ms" },
        expectedCode: ERROR_CODES.TIMEOUT,
        retryable: true,
        affectsData: false
      },
      {
        input: { code: "permission-denied", message: "Missing or insufficient permissions" },
        expectedCode: ERROR_CODES.PERMISSION_DENIED,
        retryable: false,
        affectsData: true
      },
      {
        input: { code: "MATCH_LOCKED", message: "FLIGHT_LOCKED: Đã khóa" },
        expectedCode: ERROR_CODES.LOCKED,
        retryable: false,
        affectsData: true
      },
      {
        input: { code: "RESULT_OFFICIAL_LOCKED", message: "Official" },
        expectedCode: ERROR_CODES.RESULT_OFFICIAL_LOCKED,
        retryable: false,
        affectsData: true
      },
      {
        input: { code: "resource-exhausted", message: "Quota exceeded" },
        expectedCode: ERROR_CODES.QUOTA_EXCEEDED,
        retryable: false,
        affectsData: true
      },
      {
        input: { name: "QuotaExceededError", message: "Storage full" },
        expectedCode: ERROR_CODES.STORAGE_QUOTA,
        retryable: false,
        affectsData: true
      },
      {
        input: { code: "AUDIT_REASON_REQUIRED", message: "Thiếu lý do" },
        expectedCode: ERROR_CODES.VALIDATION,
        retryable: false,
        affectsData: false
      },
      {
        input: new Error("CHẶN AN TOÀN: Không ghi đè"),
        expectedCode: ERROR_CODES.SAFETY_BLOCK,
        retryable: false,
        affectsData: false
      }
    ];

    for (const c of cases) {
      expect(classifyErrorCode(c.input)).toBe(c.expectedCode);
      const norm = normalizeError(c.input);
      expect(norm.code).toBe(c.expectedCode);
      expect(norm.retryable).toBe(c.retryable);
      expect(norm.affectsData).toBe(c.affectsData);
      expect(norm.userMessage.length).toBeGreaterThan(5);
      expect(norm.caddieMessage.length).toBeGreaterThan(5);
      expect(norm.technicalMessage.length).toBeGreaterThan(0);
      expect(ERROR_CATALOG[norm.code]).toBeDefined();
    }

    expect(isRetryableError({ code: "unavailable" })).toBe(true);
    expect(isOfflineOrTimeoutError({ code: "deadline-exceeded" })).toBe(true);
    expect(isLockOrPermissionError({ code: "permission-denied" })).toBe(true);
    expect(isQuotaError({ code: "resource-exhausted" })).toBe(true);
    expect(hasErrorCode(createAppError(ERROR_CODES.OFFLINE), ERROR_CODES.OFFLINE)).toBe(true);
  });

  it("3. Kiểm tra runtime error code trên DataService & ExcelService không phụ thuộc chuỗi message", async () => {
    vi.stubGlobal("window", {
      location: { search: "", pathname: "/test-p14", origin: "http://localhost:4173" },
      addEventListener: vi.fn()
    });
    vi.stubGlobal("document", { hidden: false, addEventListener: vi.fn() });
    const store = new Map();
    vi.stubGlobal("localStorage", {
      get length() {
        return store.size;
      },
      key: (i) => Array.from(store.keys())[i] ?? null,
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k)
    });

    DataService.mode = "firebase";
    DataService.engine = "rtdb";
    DataService.tournamentSlug = "test-p14";
    DataService.clientContext = { adminUnlocked: false };
    DataService.authStatus = { isSystemAdmin: false, initialized: true, uid: "u1" };
    DataService._currentData = makeTestTournament();

    // 3a. Offline guard -> ERR_OFFLINE
    vi.stubGlobal("navigator", { onLine: false });
    await expect(DataService._runRemoteWriteWithOfflineGuard(async () => "ok", 500)).rejects.toMatchObject({
      code: ERROR_CODES.OFFLINE,
      standardCode: ERROR_CODES.OFFLINE,
      retryable: true,
      affectsData: false
    });

    // 3b. Timeout guard -> ERR_TIMEOUT
    vi.stubGlobal("navigator", { onLine: true });
    await expect(
      DataService._runRemoteWriteWithOfflineGuard(() => new Promise(() => {}), 15)
    ).rejects.toMatchObject({
      code: ERROR_CODES.TIMEOUT,
      standardCode: ERROR_CODES.TIMEOUT,
      retryable: true,
      affectsData: false
    });

    // 3c. Permission denied on _requireAdmin -> legacy PERMISSION_DENIED + standard ERR_PERMISSION_DENIED
    await expect(DataService.switchDatabaseEngine("firestore", "global")).rejects.toMatchObject({
      code: "PERMISSION_DENIED",
      standardCode: ERROR_CODES.PERMISSION_DENIED
    });

    // 3d. Validation / Safety block on switchDatabaseEngine when admin unlocked
    DataService.clientContext.adminUnlocked = true;
    await expect(DataService.switchDatabaseEngine("invalid_engine", "global")).rejects.toMatchObject({
      code: ERROR_CODES.VALIDATION,
      standardCode: ERROR_CODES.VALIDATION
    });

    DataService.rtdbRef = { get: vi.fn(async () => ({ val: () => DataService._currentData })) };
    DataService.docRef = { collection: vi.fn() };
    DataService.isRtdbConfigured = () => true;
    DataService.isFirestoreConfigured = () => true;
    vi.spyOn(DataService, "_peekTargetScoredEntries").mockResolvedValue({
      name: DataService._currentData.settings.name,
      scored: 99
    });
    await expect(DataService.switchDatabaseEngine("firestore", "global")).rejects.toMatchObject({
      code: ERROR_CODES.SAFETY_BLOCK,
      standardCode: ERROR_CODES.SAFETY_BLOCK
    });

    // 3e. Flight locked -> legacy MATCH_LOCKED + standard ERR_LOCKED
    DataService._currentData.flights[0].locked = true;
    await expect(DataService.setFlightHoleScores("fl_01", 2, { p1: 4 })).rejects.toMatchObject({
      code: "MATCH_LOCKED",
      standardCode: ERROR_CODES.LOCKED
    });

    // 3f. Missing admin correction reason -> legacy AUDIT_REASON_REQUIRED + standard ERR_VALIDATION
    DataService._currentData.flights[0].locked = false;
    await expect(DataService.setFlightHoleScores("fl_01", 1, { p1: 5 })).rejects.toMatchObject({
      code: "AUDIT_REASON_REQUIRED",
      standardCode: ERROR_CODES.VALIDATION
    });

    // 3g. Excel empty rows validation -> errorCode: ERR_VALIDATION
    const parsed = ExcelService.validateAndParseRows([], DataService._currentData);
    expect(parsed.valid).toBe(false);
    expect(parsed.errorCode).toBe(ERROR_CODES.VALIDATION);
  });

  it("4. Caddie KHÔNG bao giờ thấy stack trace, URL hoặc chi tiết kỹ thuật dài trên UI", async () => {
    const uglyError = Object.assign(
      new Error(
        "FirebaseError: Failed at https://firestore.googleapis.com/v1/projects/dragon/doc.js:124:9\n    at eval (file:///D:/src/sync-firestore.js:88:12)\n    at async flushFlightHoleDraft (caddie-actions.js:546:11)"
      ),
      { code: "unavailable" }
    );

    const safeCaddieMsg = formatErrorForCaddie(uglyError);
    expect(safeCaddieMsg).not.toContain("at ");
    expect(safeCaddieMsg).not.toContain("https://");
    expect(safeCaddieMsg).not.toContain("sync-firestore.js");
    expect(safeCaddieMsg).not.toContain("FirebaseError");
    expect(safeCaddieMsg.length).toBeLessThanOrEqual(180);

    const sanitizedLong = sanitizeCaddieMessage("A".repeat(260) + "\n at foo (bar.js:10:2)", "Lỗi tạm thời");
    expect(sanitizedLong).toBe("Lỗi tạm thời");

    // Kiểm tra submitPinModal với targetRole='caddie' không lộ stack trace hay FirebaseError ra DOM
    const inputEl = {
      value: "1801",
      readOnly: false,
      classList: { add: vi.fn(), remove: vi.fn() },
      select: vi.fn(),
      focus: vi.fn()
    };
    const errEl = { textContent: "", classList: { add: vi.fn(), remove: vi.fn() } };
    vi.stubGlobal("document", {
      getElementById: (id) => (id === "pin-modal-input" ? inputEl : id === "pin-modal-error" ? errEl : null),
      querySelector: () => null
    });
    vi.spyOn(DataService, "verifyTournamentPin").mockRejectedValue(uglyError);

    const pinModalMock = {
      ...modalsUtilsMixin,
      state: { tournament: makeTestTournament(), pinModalTarget: "caddie" },
      _pinSubmitting: false
    };
    await pinModalMock.submitPinModal({ preventDefault: vi.fn() });
    expect(errEl.textContent).not.toContain("FirebaseError");
    expect(errEl.textContent).not.toContain("caddie-actions.js");
    expect(errEl.textContent).not.toContain("https://");

    // Kiểm tra tooltip lỗi trên pill đồng bộ của Caddie không chứa raw code dài
    const pillEl = { className: "", title: "" };
    const textEl = { textContent: "" };
    vi.stubGlobal("document", {
      hidden: false,
      addEventListener: vi.fn(),
      querySelector: () => null,
      getElementById: (id) => (id === "caddie-sync-pill" ? pillEl : id === "caddie-sync-text" ? textEl : null)
    });
    const navMock = {
      ...navigationMixin,
      state: { view: "caddie", connection: {} },
      _savingHoleKeys: new Set(),
      showToast: vi.fn()
    };
    navMock.handleConnectionUpdate({
      mode: "firebase",
      engine: "rtdb",
      connected: false,
      pendingQueueCount: 0,
      error: "PERMISSION_DENIED_LONG_RAW_TRACE"
    });
    expect(textEl.textContent).toBe("Lỗi đồng bộ");
    expect(pillEl.title).not.toContain("PERMISSION_DENIED_LONG_RAW_TRACE");

    // Kiểm tra AppError bảo toàn được stack thật cho technical monitoring còn userMessage sạch
    const appErr = createAppError(ERROR_CODES.OFFLINE, {
      technicalMessage: "WebSocket ECONNRESET"
    });
    expect(appErr).toBeInstanceOf(AppError);
    expect(formatErrorForUser(appErr, { audience: "caddie" })).toBe(ERROR_CATALOG[ERROR_CODES.OFFLINE].caddieMessage);

    // Kiểm tra caddieActionsMixin.lockEntityFromCaddie không lộ stack trace trong toast
    vi.stubGlobal("window", { confirm: () => true });
    vi.spyOn(DataService, "setFlightLock").mockRejectedValue(uglyError);
    const toasts = [];
    const caddieMock = {
      ...caddieActionsMixin,
      state: { tournament: makeTestTournament() },
      showToast: (m) => toasts.push(m)
    };
    await caddieMock.lockEntityFromCaddie("fl_01");
    expect(toasts[0]).not.toContain("FirebaseError");
    expect(toasts[0]).not.toContain("sync-firestore.js");
  });

  it("5. Không còn lời gọi console.* trực tiếp rải rác ngoài js/utils/logger.js", () => {
    const files = collectJsFiles(JS_ROOT);
    const offending = [];

    for (const file of files) {
      const rel = path.relative(JS_ROOT, file).replace(/\\/g, "/");
      if (rel === "utils/logger.js") continue;
      const content = fs.readFileSync(file, "utf8");
      const matches = content.match(/\bconsole\.(log|info|warn|error|debug)\s*\(/g);
      if (matches && matches.length > 0) {
        offending.push(`${rel} (${matches.length})`);
      }
    }

    expect(offending, `Direct console calls found outside logger.js: ${offending.join(", ")}`).toEqual([]);
  });
});
