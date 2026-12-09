/**
 * ============================================================================
 * BỘ GHI LOG CẤU TRÚC THỐNG NHẤT (5 CẤP ĐỘ, REDACT BÍ MẬT & IM LẶNG TRONG TEST)
 * ============================================================================
 * Chỉ import `./errors.js` để tuyệt đối không tạo vòng lặp phụ thuộc.
 */

import { LOG_LEVELS, normalizeError } from "./errors.js";

export { LOG_LEVELS };

const LEVEL_RANK = Object.freeze({
  [LOG_LEVELS.DEBUG]: 10,
  [LOG_LEVELS.INFO]: 20,
  [LOG_LEVELS.WARN]: 30,
  [LOG_LEVELS.ERROR]: 40,
  [LOG_LEVELS.USER_ACTION_REQUIRED]: 50
});

const SENSITIVE_KEY_PATTERN = /(?:pin|password|secret|token|authorization|credential)/i;
const DEFAULT_BUFFER_SIZE = 100;

export function isTestEnvironment() {
  try {
    if (typeof process !== "undefined" && process.env) {
      if (process.env.VITEST || process.env.NODE_ENV === "test") {
        return true;
      }
    }
  } catch (_) {}
  try {
    if (import.meta?.env?.MODE === "test" || import.meta?.env?.VITEST) {
      return true;
    }
  } catch (_) {}
  return false;
}

function isDevEnvironment() {
  try {
    if (import.meta?.env?.DEV) return true;
  } catch (_) {}
  try {
    if (
      typeof window !== "undefined" &&
      window.location &&
      /^(localhost|127\.0\.0\.1)$/i.test(String(window.location.hostname || ""))
    ) {
      return true;
    }
  } catch (_) {}
  return false;
}

function resolveDefaultMinLevel() {
  if (isTestEnvironment()) return LOG_LEVELS.DEBUG;
  try {
    if (typeof localStorage !== "undefined") {
      const stored = String(localStorage.getItem("dragon_ls_log_level") || "").trim().toUpperCase();
      if (stored && LEVEL_RANK[stored]) return stored;
    }
  } catch (_) {}
  return isDevEnvironment() ? LOG_LEVELS.DEBUG : LOG_LEVELS.WARN;
}

export function sanitizeLogDetails(value, depth = 0, seen = new WeakSet()) {
  if (value === null || value === undefined) return value;
  const t = typeof value;
  if (t === "number" || t === "boolean") return value;
  if (t === "string") return value.length > 500 ? `${value.slice(0, 500)}…` : value;
  if (t === "function") return "[Function]";
  if (value instanceof Error) {
    return {
      name: value.name,
      code: value.standardCode || value.code || "",
      message: value.message
    };
  }
  if (t !== "object") return String(value);

  if (seen.has(value)) return "[Circular]";
  if (depth >= 3) return "[MaxDepth]";
  seen.add(value);

  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => sanitizeLogDetails(item, depth + 1, seen));
  }

  const out = {};
  Object.entries(value).forEach(([k, v]) => {
    if (SENSITIVE_KEY_PATTERN.test(k)) {
      out[k] = "[REDACTED]";
    } else {
      out[k] = sanitizeLogDetails(v, depth + 1, seen);
    }
  });
  return out;
}

const state = {
  minLevel: resolveDefaultMinLevel(),
  silentInTest: true,
  maxBufferSize: DEFAULT_BUFFER_SIZE,
  sink: null,
  buffer: []
};

function emitToConsole(entry) {
  if (isTestEnvironment() && state.silentInTest) return;
  const rank = LEVEL_RANK[entry.level] ?? LEVEL_RANK[LOG_LEVELS.INFO];
  const minRank = LEVEL_RANK[state.minLevel] ?? LEVEL_RANK[LOG_LEVELS.WARN];
  if (rank < minRank) return;

  const prefix = `[DGL][${entry.level}][${entry.scope}]${entry.code ? `[${entry.code}]` : ""}`;
  const line = `${prefix} ${entry.message}`;
  const payload = entry.details || entry.technical ? { details: entry.details, technical: entry.technical } : undefined;

  if (entry.level === LOG_LEVELS.DEBUG) {
    if (payload) console.debug(line, payload);
    else console.debug(line);
  } else if (entry.level === LOG_LEVELS.INFO) {
    if (payload) console.info(line, payload);
    else console.info(line);
  } else if (entry.level === LOG_LEVELS.WARN) {
    if (payload) console.warn(line, payload);
    else console.warn(line);
  } else {
    if (payload) console.error(line, payload);
    else console.error(line);
  }
}

function recordEntry(level, scope, message, meta = {}) {
  const normalizedLevel = LEVEL_RANK[level] ? level : LOG_LEVELS.INFO;
  const entry = {
    timestamp: Date.now(),
    level: normalizedLevel,
    scope: String(scope || "app"),
    code: meta.code ? String(meta.code) : "",
    message: String(message || ""),
    userMessage: meta.userMessage ? String(meta.userMessage) : "",
    retryable: typeof meta.retryable === "boolean" ? meta.retryable : undefined,
    affectsData: typeof meta.affectsData === "boolean" ? meta.affectsData : undefined,
    details: meta.details !== undefined ? sanitizeLogDetails(meta.details) : undefined,
    technical: meta.technical !== undefined ? sanitizeLogDetails(meta.technical) : undefined
  };

  state.buffer.push(entry);
  if (state.buffer.length > state.maxBufferSize) {
    state.buffer.splice(0, state.buffer.length - state.maxBufferSize);
  }

  emitToConsole(entry);

  if (typeof state.sink === "function") {
    try {
      state.sink(entry);
    } catch (_) {}
  }

  return entry;
}

export const logger = {
  debug(scope, message, meta) {
    return recordEntry(LOG_LEVELS.DEBUG, scope, message, meta);
  },

  info(scope, message, meta) {
    return recordEntry(LOG_LEVELS.INFO, scope, message, meta);
  },

  warn(scope, message, meta) {
    return recordEntry(LOG_LEVELS.WARN, scope, message, meta);
  },

  error(scope, message, meta) {
    return recordEntry(LOG_LEVELS.ERROR, scope, message, meta);
  },

  userActionRequired(scope, message, meta) {
    return recordEntry(LOG_LEVELS.USER_ACTION_REQUIRED, scope, message, meta);
  },

  logError(scope, err, meta = {}) {
    const norm = normalizeError(err, meta);
    const level = meta.level || norm.level || LOG_LEVELS.ERROR;
    const message = meta.message || norm.technicalMessage || norm.userMessage;
    recordEntry(level, scope, message, {
      code: norm.code,
      userMessage: norm.userMessage,
      retryable: norm.retryable,
      affectsData: norm.affectsData,
      details: meta.details ?? norm.details,
      technical: {
        rawCode: norm.rawCode,
        category: norm.category,
        technicalMessage: norm.technicalMessage
      }
    });
    return norm;
  },

  configure(options = {}) {
    if (options.minLevel && LEVEL_RANK[options.minLevel]) {
      state.minLevel = options.minLevel;
    }
    if (typeof options.silentInTest === "boolean") {
      state.silentInTest = options.silentInTest;
    }
    if (Number.isFinite(Number(options.maxBufferSize)) && Number(options.maxBufferSize) >= 1) {
      state.maxBufferSize = Math.round(Number(options.maxBufferSize));
    }
    if (options.sink === null || typeof options.sink === "function") {
      state.sink = options.sink;
    }
  },

  resetConfig() {
    state.minLevel = resolveDefaultMinLevel();
    state.silentInTest = true;
    state.maxBufferSize = DEFAULT_BUFFER_SIZE;
    state.sink = null;
  },

  getRecentLogs(filter = {}) {
    return state.buffer.filter((entry) => {
      if (filter.level && entry.level !== filter.level) return false;
      if (filter.scope && entry.scope !== filter.scope) return false;
      if (filter.code && entry.code !== filter.code) return false;
      return true;
    });
  },

  clearLogs() {
    state.buffer = [];
  }
};

export function createLogger(scope) {
  const fixedScope = String(scope || "app");
  return {
    debug: (message, meta) => logger.debug(fixedScope, message, meta),
    info: (message, meta) => logger.info(fixedScope, message, meta),
    warn: (message, meta) => logger.warn(fixedScope, message, meta),
    error: (message, meta) => logger.error(fixedScope, message, meta),
    userActionRequired: (message, meta) => logger.userActionRequired(fixedScope, message, meta),
    logError: (err, meta) => logger.logError(fixedScope, err, meta)
  };
}
