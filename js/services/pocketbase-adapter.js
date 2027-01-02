/**
 * ============================================================================
 * POCKETBASE SDK ADAPTER (v0.29+ ESM <-> PocketBase Server v0.40.6)
 * ============================================================================
 * Giao diện chuẩn hóa kết nối PocketBase cho toàn bộ tầng `js/services/data/*`:
 *   - Tương thích PocketBase JS SDK ^0.29.0 (`authStore.record`, `autoCancellation(false)`).
 *   - Chuẩn hóa lỗi HTTP/hook về `ERROR_CODES` của ứng dụng để `isTransientNetworkError`
 *     và `offline-queue.js` hoạt động đồng nhất giữa PocketBase (chính) và RTDB (dự phòng).
 *   - Hỗ trợ SSE Realtime hẹp: Caddie chỉ subscribe đúng 1 bản ghi flight/match + settings;
 *     khán giả không mở kết nối SSE trực tiếp vào VPS (đi qua Cloudflare `_worker.js`).
 */

import PocketBase, { LocalAuthStore } from "pocketbase";
import { ERROR_CODES, createAppError } from "../utils/errors.js";

export const POCKETBASE_AUTH_STORAGE_KEY = "dgl_pb_auth_v1";
export const POCKETBASE_DEVICE_ID_STORAGE_KEY = "dgl_device_id_v1";
const DEFAULT_REQUEST_TIMEOUT_MS = 10000;
let _fallbackClientDeviceId = "";

export function getOrCreateClientDeviceId() {
  const isValid = (val) => typeof val === "string" && /^[a-zA-Z0-9_-]{8,64}$/.test(val);
  try {
    if (typeof localStorage !== "undefined") {
      const existing = localStorage.getItem(POCKETBASE_DEVICE_ID_STORAGE_KEY);
      if (isValid(existing)) return existing;
    }
  } catch (_) {}

  if (isValid(_fallbackClientDeviceId)) return _fallbackClientDeviceId;

  let generated = "";
  try {
    if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
      const bytes = new Uint8Array(12);
      crypto.getRandomValues(bytes);
      generated = "dgl_" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    }
  } catch (_) {}
  if (!isValid(generated)) {
    generated =
      "dgl_" +
      Date.now().toString(36) +
      "_" +
      Math.random().toString(36).slice(2, 12) +
      Math.random().toString(36).slice(2, 10);
  }
  _fallbackClientDeviceId = generated;
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(POCKETBASE_DEVICE_ID_STORAGE_KEY, generated);
    }
  } catch (_) {}
  return generated;
}

let _pbInstance = null;
let _pbBaseUrl = "";
const _activeUnsubscribers = new Map();
const _subOpSeq = new Map();
let _unsubscribeAllSeq = 0;
let _realtimeLifecycleHandlers = { onDisconnect: null, onReconnect: null };
let _boundRealtimeClient = null;
let _origRealtimeOnDisconnect = null;
let _pbConnectUnsub = null;
let _hasConnectedRealtimeOnce = false;
let _realtimeLifecycleGen = 0;

/**
 * Đọc cấu hình PocketBase từ `window.APP_CONFIG` (đặt trong `public/firebase-config.js`).
 */
export function getPocketBaseConfig() {
  const cfg = typeof window !== "undefined" && window.APP_CONFIG && typeof window.APP_CONFIG === "object"
    ? window.APP_CONFIG
    : {};
  const rawUrl = String(cfg.pocketbaseUrl || "").trim().replace(/\/+$/, "");
  const defaultEngine = String(cfg.defaultEngine || "pocketbase").trim().toLowerCase();
  return {
    pocketbaseUrl: rawUrl,
    defaultEngine: defaultEngine === "rtdb" ? "rtdb" : "pocketbase"
  };
}

export function isPocketBaseConfigured(overrideUrl = "") {
  const url = String(overrideUrl || getPocketBaseConfig().pocketbaseUrl || "").trim();
  return /^https?:\/\/.+/i.test(url);
}

/**
 * Chuẩn hóa lỗi trả về từ PocketBase SDK (`ClientResponseError` hoặc lỗi mạng/timeout)
 * thành AppError tương thích 100% với `isTransientNetworkError` và UI toast.
 */
export function mapPocketBaseError(err, fallbackMessage = "Lỗi kết nối máy chủ PocketBase.") {
  if (!err) {
    return createAppError(ERROR_CODES.UNKNOWN, { message: fallbackMessage, userMessage: fallbackMessage });
  }
  if (err.standardCode && Object.values(ERROR_CODES).includes(err.standardCode)) {
    return err;
  }

  const status = Number(err?.status ?? err?.response?.status ?? 0) || 0;
  const data = err?.data || err?.response || {};
  const rawCodeField = data?.data?.code;
  const hookCode = String(
    (rawCodeField && typeof rawCodeField === "object" ? rawCodeField.code : rawCodeField) ||
      data?.code ||
      err?.code ||
      ""
  )
    .trim()
    .toUpperCase();
  const rawMessage = String(data?.message || err?.message || fallbackMessage).trim();
  const isAbort =
    err?.isAbort === true ||
    err?.name === "AbortError" ||
    rawMessage.toLowerCase().includes("timeout") ||
    rawMessage.toLowerCase().includes("aborted");

  if (hookCode === "TOURNAMENT_ARCHIVED") {
    return createAppError(ERROR_CODES.TOURNAMENT_ARCHIVED, {
      legacyCode: "TOURNAMENT_ARCHIVED",
      message: rawMessage,
      userMessage: rawMessage,
      cause: err
    });
  }
  if (hookCode === "RESULT_OFFICIAL_LOCKED" || hookCode === "TOURNAMENT_OFFICIAL") {
    return createAppError(ERROR_CODES.RESULT_OFFICIAL_LOCKED, {
      legacyCode: "RESULT_OFFICIAL_LOCKED",
      message: rawMessage,
      userMessage: rawMessage,
      cause: err
    });
  }
  if (hookCode === "TOURNAMENT_DRAFT") {
    return createAppError(ERROR_CODES.TOURNAMENT_DRAFT, {
      legacyCode: "TOURNAMENT_DRAFT",
      message: rawMessage,
      userMessage: rawMessage,
      cause: err
    });
  }
  if (hookCode === "MATCH_LOCKED" || hookCode === "FLIGHT_LOCKED") {
    return createAppError(ERROR_CODES.LOCKED, {
      legacyCode: "MATCH_LOCKED",
      message: rawMessage,
      userMessage: rawMessage,
      cause: err
    });
  }
  if (
    hookCode === "PIN_INVALID" ||
    hookCode === "PIN_RATE_LIMITED" ||
    hookCode === "WRONG_ROLE" ||
    hookCode === "DAY_HIDDEN" ||
    hookCode === "EMPTY_PIN"
  ) {
    return createAppError(ERROR_CODES.PIN_INVALID, {
      legacyCode: hookCode,
      message: rawMessage,
      userMessage: rawMessage,
      caddieMessage: rawMessage,
      cause: err
    });
  }
  if (hookCode === "PERMISSION_DENIED" || hookCode === "UNAUTHENTICATED" || status === 401 || status === 403) {
    return createAppError(ERROR_CODES.PERMISSION_DENIED, {
      legacyCode: hookCode || (status === 401 ? "UNAUTHENTICATED" : "PERMISSION_DENIED"),
      message: rawMessage,
      userMessage: rawMessage,
      cause: err
    });
  }
  if (hookCode === "SAFETY_BLOCK") {
    return createAppError(ERROR_CODES.SAFETY_BLOCK, {
      legacyCode: "SAFETY_BLOCK",
      message: rawMessage,
      userMessage: rawMessage,
      cause: err
    });
  }
  if (hookCode === "PIN_CONFLICT") {
    return createAppError(ERROR_CODES.CONFLICT, {
      legacyCode: "PIN_CONFLICT",
      message: rawMessage,
      userMessage: rawMessage,
      retryable: false,
      cause: err
    });
  }
  if (hookCode === "VALIDATION" || hookCode === "INVALID_SLUG" || status === 400 || status === 422) {
    return createAppError(ERROR_CODES.VALIDATION, {
      legacyCode: hookCode || "VALIDATION",
      message: rawMessage,
      userMessage: rawMessage,
      cause: err
    });
  }
  if (isAbort) {
    return createAppError(ERROR_CODES.TIMEOUT, {
      legacyCode: "TIMEOUT",
      message: rawMessage || "Hết thời gian chờ máy chủ PocketBase.",
      cause: err
    });
  }
  if (status === 429) {
    const rateMsg =
      rawMessage && !rawMessage.toLowerCase().startsWith("something went wrong")
        ? rawMessage
        : "Thao tác quá nhanh. Vui lòng đợi giây lát rồi thử lại.";
    return createAppError(ERROR_CODES.CONFLICT, {
      legacyCode: hookCode || "HTTP_429",
      message: rateMsg,
      userMessage: rateMsg,
      caddieMessage: rateMsg,
      retryable: false,
      cause: err
    });
  }
  if (status === 0 || status >= 500) {
    return createAppError(ERROR_CODES.OFFLINE, {
      legacyCode: status >= 500 ? `HTTP_${status}` : "NETWORK_UNAVAILABLE",
      message: rawMessage || "Không kết nối được tới máy chủ PocketBase.",
      cause: err
    });
  }

  return createAppError(ERROR_CODES.UNKNOWN, {
    legacyCode: hookCode || (status ? `HTTP_${status}` : "UNKNOWN"),
    message: rawMessage,
    userMessage: rawMessage,
    cause: err
  });
}

/**
 * Tạo/trả về PocketBase client singleton.
 * Tắt `autoCancellation` để các luồng ghi điểm đồng thời và SSE không hủy chéo nhau.
 */
export function getPocketBaseClient(overrideUrl = "", options = {}) {
  const targetUrl = String(overrideUrl || getPocketBaseConfig().pocketbaseUrl || "")
    .trim()
    .replace(/\/+$/, "");

  if (!targetUrl) {
    throw createAppError(ERROR_CODES.ENGINE_UNAVAILABLE, {
      message: "Chưa cấu hình URL máy chủ PocketBase (window.APP_CONFIG.pocketbaseUrl)."
    });
  }

  if (_pbInstance && _pbBaseUrl === targetUrl && !options.forceNew) {
    return _pbInstance;
  }

  const authStore =
    options.authStore ||
    (typeof localStorage !== "undefined" ? new LocalAuthStore(POCKETBASE_AUTH_STORAGE_KEY) : undefined);

  const client = new PocketBase(targetUrl, authStore);
  client.autoCancellation(false);

  if (!options.forceNew) {
    _pbInstance = client;
    _pbBaseUrl = targetUrl;
  }
  return client;
}

export async function resetPocketBaseClient() {
  await unsubscribeAll();
  if (_pbInstance) {
    try {
      _pbInstance.authStore.clear();
    } catch (_) {}
  }
  _pbInstance = null;
  _pbBaseUrl = "";
}

/**
 * Bọc request có giới hạn thời gian (`AbortController`) để không treo trên mạng 4G yếu.
 */
async function _withTimeout(fn, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS) {
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  let timer = null;
  if (controller && timeoutMs > 0) {
    timer = setTimeout(() => {
      try {
        controller.abort();
      } catch (_) {}
    }, timeoutMs);
  }
  try {
    return await fn(controller ? controller.signal : undefined);
  } catch (err) {
    throw mapPocketBaseError(err);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * ============================================================================
 * AUTHENTICATION (Admin Email/Password + Caddie/Admin PIN Login)
 * ============================================================================
 */

export function getAuthState(client = null) {
  const pb = client || _pbInstance;
  if (!pb || !pb.authStore || !pb.authStore.isValid) {
    return {
      isAuthenticated: false,
      token: "",
      record: null,
      collectionName: "",
      isSystemAdmin: false,
      isTournamentAdmin: false,
      isCaddie: false,
      role: "",
      slug: "",
      entityType: "",
      entityId: "",
      uid: "",
      email: ""
    };
  }
  const rec = pb.authStore.record || null;
  const colName = String(rec?.collectionName || "");
  const isSuperuser = Boolean(pb.authStore.isSuperuser);
  const isSystemAdmin = isSuperuser || colName === "admins";
  const recRole = String(rec?.role || "");
  const isTournamentAdmin = isSystemAdmin || (colName === "caddies" && recRole === "admin");
  const isCaddie = colName === "caddies" && recRole === "caddie";

  return {
    isAuthenticated: true,
    token: pb.authStore.token,
    record: rec,
    collectionName: colName,
    isSystemAdmin,
    isTournamentAdmin,
    isCaddie,
    role: isTournamentAdmin ? "admin" : isCaddie ? "caddie" : "",
    slug: String(rec?.slug || ""),
    entityType: String(rec?.entityType || ""),
    entityId: String(rec?.entityId || ""),
    uid: String(rec?.id || ""),
    email: String(rec?.email || "")
  };
}

export function onAuthChange(callback, fireImmediately = false, client = null) {
  const pb = client || getPocketBaseClient();
  return pb.authStore.onChange(() => {
    callback(getAuthState(pb));
  }, fireImmediately);
}

/**
 * Đăng nhập Admin hệ thống (collection `admins`, hoặc fallback `_superusers` nếu bật `allowSuperuser`).
 */
export async function loginAdminWithPassword(email, password, options = {}) {
  const pb = options.client || getPocketBaseClient(options.baseUrl);
  const cleanEmail = String(email || "").trim();
  const cleanPassword = String(password || "");
  const collection = options.collection || "admins";

  return _withTimeout(async (signal) => {
    try {
      const authData = await pb.collection(collection).authWithPassword(cleanEmail, cleanPassword, {
        signal,
        requestKey: null
      });
      return {
        ok: true,
        token: authData.token,
        record: authData.record,
        authState: getAuthState(pb)
      };
    } catch (err) {
      if (options.allowSuperuser && collection !== "_superusers" && (err?.status === 400 || err?.status === 404)) {
        const superAuth = await pb.collection("_superusers").authWithPassword(cleanEmail, cleanPassword, {
          signal,
          requestKey: null
        });
        return {
          ok: true,
          token: superAuth.token,
          record: superAuth.record,
          authState: getAuthState(pb)
        };
      }
      throw err;
    }
  }, options.timeoutMs || DEFAULT_REQUEST_TIMEOUT_MS);
}

/**
 * Đăng nhập bằng mã PIN qua `POST /api/dgl/pin-login` và tự động lưu token vào `pb.authStore`.
 * Nếu thiết bị đang đăng nhập sẵn bằng phiên System Admin (`admins` / `_superusers`),
 * giữ nguyên token System Admin (không ghi đè bằng phiên `caddies`) để tránh mất quyền tạo/quản trị giải khác.
 */
export async function loginWithPin(slug, pin, targetRole = "caddie", options = {}) {
  const pb = options.client || getPocketBaseClient(options.baseUrl);
  const prevAuth = getAuthState(pb);
  const keepSystemAdmin = prevAuth.isSystemAdmin && options.overwriteSystemAdmin !== true;
  const clientDeviceId = options.clientDeviceId || getOrCreateClientDeviceId();
  return _withTimeout(async (signal) => {
    const res = await pb.send("/api/dgl/pin-login", {
      method: "POST",
      body: { slug, pin, targetRole, clientDeviceId },
      signal,
      requestKey: null
    });

    if (res?.token && res?.record && !keepSystemAdmin) {
      pb.authStore.save(res.token, res.record);
    }

    return {
      ok: true,
      token: keepSystemAdmin ? prevAuth.token : res?.token || "",
      record: keepSystemAdmin ? prevAuth.record : res?.record || null,
      preservedSystemAdmin: keepSystemAdmin,
      claim: res?.meta?.claim || {
        slug: res?.record?.slug || slug,
        role: res?.record?.role || targetRole,
        entityType: res?.record?.entityType || "",
        entityId: res?.record?.entityId || "",
        pinHash: res?.record?.pin_hash || ""
      },
      authState: getAuthState(pb)
    };
  }, options.timeoutMs || DEFAULT_REQUEST_TIMEOUT_MS);
}

export async function refreshAuth(options = {}) {
  const pb = options.client || getPocketBaseClient(options.baseUrl);
  const state = getAuthState(pb);
  if (!state.isAuthenticated || !state.collectionName) return state;

  return _withTimeout(async (signal) => {
    await pb.collection(state.collectionName).authRefresh({ signal, requestKey: null });
    return getAuthState(pb);
  }, options.timeoutMs || DEFAULT_REQUEST_TIMEOUT_MS);
}

export function logout(client = null) {
  const pb = client || _pbInstance;
  if (pb?.authStore) {
    pb.authStore.clear();
  }
}

/**
 * ============================================================================
 * PUBLIC READS, PORTAL INDEX & TELEMETRY
 * ============================================================================
 */

export async function healthCheck(options = {}) {
  const pb = options.client || getPocketBaseClient(options.baseUrl);
  return _withTimeout(
    (signal) => pb.health.check({ signal, requestKey: null }),
    options.timeoutMs || 5000
  );
}

function _getHeaderValue(headers, name) {
  if (!headers) return "";
  if (typeof headers.get === "function") {
    return String(headers.get(name) || headers.get(name.toLowerCase()) || "").trim();
  }
  if (typeof headers === "object") {
    const lower = name.toLowerCase();
    for (const [k, v] of Object.entries(headers)) {
      if (String(k).toLowerCase() === lower) {
        return String(v || "").trim();
      }
    }
  }
  return "";
}

function _parseRevisionHeader(headers) {
  const raw = _getHeaderValue(headers, "x-tournament-revision");
  if (!raw) return null;
  const num = Number(raw);
  return Number.isFinite(num) ? num : null;
}

export async function fetchPublicTournament(slug, options = {}) {
  const pb = options.client || getPocketBaseClient(options.baseUrl);
  const encoded = encodeURIComponent(String(slug || "").trim());
  const projection = String(options.projection || "").trim();
  const path = projection
    ? `/api/dgl/public/${encoded}?projection=${encodeURIComponent(projection)}`
    : `/api/dgl/public/${encoded}`;

  const headers = { ...(options.headers || {}) };
  const requestEtag = String(options.etag || "").trim();
  if (requestEtag) {
    headers["If-None-Match"] = requestEtag;
  }

  let capturedResponse = null;
  const baseFetch =
    typeof options.fetch === "function"
      ? options.fetch
      : typeof fetch === "function"
        ? fetch.bind(globalThis)
        : null;

  const sendOptions = {
    method: "GET",
    requestKey: null
  };
  if (Object.keys(headers).length > 0) {
    sendOptions.headers = headers;
  }
  if (baseFetch) {
    sendOptions.fetch = async (url, init) => {
      const resp = await baseFetch(url, init);
      capturedResponse = resp;
      return resp;
    };
  }

  return _withTimeout(async (signal) => {
    let res = null;
    try {
      res = await pb.send(path, { ...sendOptions, signal });
    } catch (err) {
      const status = Number(err?.status ?? err?.response?.status ?? capturedResponse?.status ?? 0);
      if (status === 304) {
        const respHeaders = capturedResponse?.headers || err?.response?.headers || err?.headers;
        return {
          ok: true,
          notModified: true,
          etag: _getHeaderValue(respHeaders, "etag") || requestEtag,
          revision: _parseRevisionHeader(respHeaders)
        };
      }
      throw err;
    }

    if (capturedResponse?.status === 304 || res?.status === 304 || res?.notModified === true) {
      const respHeaders = capturedResponse?.headers || res?.headers;
      return {
        ok: true,
        notModified: true,
        etag: _getHeaderValue(respHeaders, "etag") || String(res?.etag || requestEtag),
        revision:
          _parseRevisionHeader(respHeaders) ??
          (Number.isFinite(Number(res?.revision)) ? Number(res.revision) : null)
      };
    }

    const respEtag = _getHeaderValue(capturedResponse?.headers, "etag");
    const respRevision = _parseRevisionHeader(capturedResponse?.headers);
    if (res && typeof res === "object" && !Array.isArray(res) && (respEtag || respRevision !== null)) {
      return {
        ...res,
        ...(respEtag ? { etag: respEtag } : {}),
        ...(respRevision !== null ? { revision: respRevision } : {})
      };
    }
    return res;
  }, options.timeoutMs || DEFAULT_REQUEST_TIMEOUT_MS);
}

export async function fetchPortalIndex(options = {}) {
  const pb = options.client || getPocketBaseClient(options.baseUrl);
  const params = new URLSearchParams();
  if (Number.isFinite(Number(options.page)) && Number(options.page) > 0) {
    params.set("page", String(Math.floor(Number(options.page))));
  }
  if (Number.isFinite(Number(options.perPage)) && Number(options.perPage) > 0) {
    params.set("perPage", String(Math.floor(Number(options.perPage))));
  }
  const qs = params.toString();
  const path = qs ? `/api/dgl/portal-index?${qs}` : "/api/dgl/portal-index";

  const headers = { ...(options.headers || {}) };
  const requestEtag = String(options.etag || "").trim();
  if (requestEtag) {
    headers["If-None-Match"] = requestEtag;
  }

  let capturedResponse = null;
  const baseFetch =
    typeof options.fetch === "function"
      ? options.fetch
      : typeof fetch === "function"
        ? fetch.bind(globalThis)
        : null;

  const sendOptions = {
    method: "GET",
    requestKey: null
  };
  if (Object.keys(headers).length > 0) {
    sendOptions.headers = headers;
  }
  if (baseFetch) {
    sendOptions.fetch = async (url, init) => {
      const resp = await baseFetch(url, init);
      capturedResponse = resp;
      return resp;
    };
  }

  return _withTimeout(async (signal) => {
    let res = null;
    try {
      res = await pb.send(path, { ...sendOptions, signal });
    } catch (err) {
      const status = Number(err?.status ?? err?.response?.status ?? capturedResponse?.status ?? 0);
      if (status === 304) {
        const respHeaders = capturedResponse?.headers || err?.response?.headers || err?.headers;
        return {
          ok: true,
          notModified: true,
          etag: _getHeaderValue(respHeaders, "etag") || requestEtag,
          revision: _parseRevisionHeader(respHeaders)
        };
      }
      throw err;
    }

    if (capturedResponse?.status === 304 || res?.status === 304 || res?.notModified === true) {
      const respHeaders = capturedResponse?.headers || res?.headers;
      return {
        ok: true,
        notModified: true,
        etag: _getHeaderValue(respHeaders, "etag") || String(res?.etag || requestEtag),
        revision:
          _parseRevisionHeader(respHeaders) ??
          (Number.isFinite(Number(res?.revision)) ? Number(res.revision) : null)
      };
    }

    const respEtag = _getHeaderValue(capturedResponse?.headers, "etag");
    const respRevision = _parseRevisionHeader(capturedResponse?.headers);
    if (res && typeof res === "object" && !Array.isArray(res) && (respEtag || respRevision !== null)) {
      return {
        ...res,
        ...(respEtag ? { etag: respEtag } : {}),
        ...(respRevision !== null ? { revision: respRevision } : {})
      };
    }
    return res;
  }, options.timeoutMs || DEFAULT_REQUEST_TIMEOUT_MS);
}

export async function fetchServerStats(slug = "", options = {}) {
  const pb = options.client || getPocketBaseClient(options.baseUrl);
  const query = slug ? { slug: String(slug).trim() } : {};
  return _withTimeout(
    (signal) =>
      pb.send("/api/dgl/stats", {
        method: "GET",
        query,
        signal,
        requestKey: null
      }),
    options.timeoutMs || 6000
  );
}

/**
 * ============================================================================
 * TRANSACTIONAL SCORE / LOCK / ADMIN SYNC MUTATIONS (qua `pb_hooks`)
 * ============================================================================
 */

export async function writeFlightHole(payload, options = {}) {
  const pb = options.client || getPocketBaseClient(options.baseUrl);
  return _withTimeout(
    (signal) =>
      pb.send("/api/dgl/flight-hole", {
        method: "POST",
        body: payload,
        signal,
        requestKey: null
      }),
    options.timeoutMs || 8000
  );
}

export async function writeFlightBulkHoles(payload, options = {}) {
  const pb = options.client || getPocketBaseClient(options.baseUrl);
  return _withTimeout(
    (signal) =>
      pb.send("/api/dgl/flight-bulk-holes", {
        method: "POST",
        body: payload,
        signal,
        requestKey: null
      }),
    options.timeoutMs || 12000
  );
}

export async function writeMatchHole(payload, options = {}) {
  const pb = options.client || getPocketBaseClient(options.baseUrl);
  return _withTimeout(
    (signal) =>
      pb.send("/api/dgl/match-hole", {
        method: "POST",
        body: payload,
        signal,
        requestKey: null
      }),
    options.timeoutMs || 8000
  );
}

export async function writeStartHole(payload, options = {}) {
  const pb = options.client || getPocketBaseClient(options.baseUrl);
  return _withTimeout(
    (signal) =>
      pb.send("/api/dgl/start-hole", {
        method: "POST",
        body: payload,
        signal,
        requestKey: null
      }),
    options.timeoutMs || 8000
  );
}

export async function writeEntityLock(payload, options = {}) {
  const pb = options.client || getPocketBaseClient(options.baseUrl);
  return _withTimeout(
    (signal) =>
      pb.send("/api/dgl/lock", {
        method: "POST",
        body: payload,
        signal,
        requestKey: null
      }),
    options.timeoutMs || 8000
  );
}

export async function syncTournamentAdmin(payload, options = {}) {
  const pb = options.client || getPocketBaseClient(options.baseUrl);
  return _withTimeout(
    (signal) =>
      pb.send("/api/dgl/admin/sync-tournament", {
        method: "POST",
        body: payload,
        signal,
        requestKey: null
      }),
    options.timeoutMs || 20000
  );
}

export async function patchEntityMetaAdmin(payload, options = {}) {
  const pb = options.client || getPocketBaseClient(options.baseUrl);
  return _withTimeout(
    (signal) =>
      pb.send("/api/dgl/admin/entity-meta", {
        method: "POST",
        body: payload,
        signal,
        requestKey: null
      }),
    options.timeoutMs || 12000
  );
}

export async function patchEntityPinsAdmin(payload, options = {}) {
  const pb = options.client || getPocketBaseClient(options.baseUrl);
  return _withTimeout(
    (signal) =>
      pb.send("/api/dgl/admin/entity-pins", {
        method: "POST",
        body: payload,
        signal,
        requestKey: null
      }),
    options.timeoutMs || 12000
  );
}

export async function inspectFirebaseStandbyAdmin(options = {}) {
  const pb = options.client || getPocketBaseClient(options.baseUrl);
  return _withTimeout(
    (signal) =>
      pb.send("/api/dgl/admin/firebase-inspect", {
        method: "GET",
        signal,
        requestKey: null
      }),
    options.timeoutMs || 20000
  );
}

export async function purgeFirebaseStandbyAdmin(payload, options = {}) {
  const pb = options.client || getPocketBaseClient(options.baseUrl);
  return _withTimeout(
    (signal) =>
      pb.send("/api/dgl/admin/firebase-purge", {
        method: "POST",
        body: payload,
        signal,
        requestKey: null
      }),
    options.timeoutMs || 30000
  );
}

/**
 * ============================================================================
 * COLLECTION CRUD HELPERS (Audit Logs, Backups, Private PINs, Presence)
 * ============================================================================
 */

export async function getPrivatePins(slug, options = {}) {
  const pb = options.client || getPocketBaseClient(options.baseUrl);
  return _withTimeout(async (signal) => {
    try {
      const rec = await pb.collection("private_pins").getFirstListItem(
        pb.filter("slug = {:slug}", { slug }),
        { signal, requestKey: null }
      );
      return rec?.data || null;
    } catch (err) {
      if (err?.status === 404) return null;
      throw err;
    }
  }, options.timeoutMs || DEFAULT_REQUEST_TIMEOUT_MS);
}

export async function appendAuditLog(recordPayload, options = {}) {
  const pb = options.client || getPocketBaseClient(options.baseUrl);
  return _withTimeout(
    (signal) => pb.collection("audit_logs").create(recordPayload, { signal, requestKey: null }),
    options.timeoutMs || 8000
  );
}

export async function listAuditLogs(slug, options = {}) {
  const pb = options.client || getPocketBaseClient(options.baseUrl);
  const perPage = Number(options.limit) || 100;
  return _withTimeout(
    (signal) =>
      pb.collection("audit_logs").getList(1, perPage, {
        filter: pb.filter("slug = {:slug}", { slug }),
        sort: "-clientTimestamp",
        signal,
        requestKey: null
      }),
    options.timeoutMs || DEFAULT_REQUEST_TIMEOUT_MS
  );
}

export async function listBackups(slug, options = {}) {
  const pb = options.client || getPocketBaseClient(options.baseUrl);
  const perPage = Number(options.limit) || 30;
  return _withTimeout(
    (signal) =>
      pb.collection("tournament_backups").getList(1, perPage, {
        filter: pb.filter("slug = {:slug}", { slug }),
        sort: "-createdAt",
        signal,
        requestKey: null
      }),
    options.timeoutMs || DEFAULT_REQUEST_TIMEOUT_MS
  );
}

export async function createBackup(recordPayload, options = {}) {
  const pb = options.client || getPocketBaseClient(options.baseUrl);
  return _withTimeout(
    (signal) => pb.collection("tournament_backups").create(recordPayload, { signal, requestKey: null }),
    options.timeoutMs || 15000
  );
}

export async function deleteBackup(recordId, options = {}) {
  const pb = options.client || getPocketBaseClient(options.baseUrl);
  return _withTimeout(
    (signal) => pb.collection("tournament_backups").delete(recordId, { signal, requestKey: null }),
    options.timeoutMs || 8000
  );
}

export async function deleteTournamentBySlug(slug, options = {}) {
  const pb = options.client || getPocketBaseClient(options.baseUrl);
  return _withTimeout(async (signal) => {
    try {
      const rec = await pb.collection("tournaments").getFirstListItem(
        pb.filter("slug = {:slug}", { slug }),
        { signal, requestKey: null }
      );
      if (!rec?.id) return { ok: true, deleted: false };
      await pb.collection("tournaments").delete(rec.id, { signal, requestKey: null });
      return { ok: true, deleted: true, id: rec.id };
    } catch (err) {
      if (err?.status === 404) return { ok: true, deleted: false };
      throw err;
    }
  }, options.timeoutMs || DEFAULT_REQUEST_TIMEOUT_MS);
}

export async function updateTournamentPortalMeta(slug, patch = {}, options = {}) {
  const pb = options.client || getPocketBaseClient(options.baseUrl);
  return _withTimeout(async (signal) => {
    const rec = await pb.collection("tournaments").getFirstListItem(
      pb.filter("slug = {:slug}", { slug }),
      { signal, requestKey: null }
    );
    const body = {};
    if (typeof patch.isPublicOnPortal === "boolean") {
      body.isPublicOnPortal = patch.isPublicOnPortal;
    }
    if (patch.meta && typeof patch.meta === "object") {
      body.meta = { ...(rec.meta && typeof rec.meta === "object" ? rec.meta : {}), ...patch.meta };
    }
    if (Object.keys(body).length === 0) return rec;
    body.updatedAt = Date.now();
    return pb.collection("tournaments").update(rec.id, body, { signal, requestKey: null });
  }, options.timeoutMs || DEFAULT_REQUEST_TIMEOUT_MS);
}

export async function upsertPresence(payload, options = {}) {
  const pb = options.client || getPocketBaseClient(options.baseUrl);
  return _withTimeout(async (signal) => {
    const slug = String(payload?.slug || "");
    const sessionId = String(payload?.sessionId || "");
    if (!slug || !sessionId) return null;

    const patchBody = {
      role: payload.role || "caddie",
      entityType: payload.entityType || "",
      entityId: payload.entityId || "",
      lastSeen: Date.now()
    };

    const cachedRecordId = String(payload?.recordId || "").trim();
    if (cachedRecordId) {
      try {
        return await pb.collection("presence").update(cachedRecordId, patchBody, {
          signal,
          requestKey: null
        });
      } catch (err) {
        if (err?.status !== 404) throw err;
      }
    }

    let existing = null;
    try {
      existing = await pb.collection("presence").getFirstListItem(
        pb.filter("slug = {:slug} && sessionId = {:sid}", { slug, sid: sessionId }),
        { signal, requestKey: null }
      );
    } catch (err) {
      if (err?.status !== 404) throw err;
    }

    if (existing) {
      return pb.collection("presence").update(existing.id, patchBody, {
        signal,
        requestKey: null
      });
    }

    return pb.collection("presence").create(
      {
        tournament: payload.tournamentPbId,
        slug,
        sessionId,
        role: payload.role || "caddie",
        uid: payload.uid || getAuthState(pb).uid,
        entityType: payload.entityType || "",
        entityId: payload.entityId || "",
        lastSeen: Date.now()
      },
      { signal, requestKey: null }
    );
  }, options.timeoutMs || 6000);
}

export async function deletePresence(recordId, options = {}) {
  if (!recordId) return;
  const pb = options.client || getPocketBaseClient(options.baseUrl);
  try {
    await _withTimeout(
      (signal) => pb.collection("presence").delete(recordId, { signal, requestKey: null }),
      options.timeoutMs || 5000
    );
  } catch (_) {}
}

/**
 * ============================================================================
 * REALTIME SSE SUBSCRIPTIONS (Hẹp theo entity cho Caddie, toàn giải cho Admin)
 * ============================================================================
 */

async function _detachRealtimeLifecycle() {
  _realtimeLifecycleGen += 1;
  const unsub = _pbConnectUnsub;
  _pbConnectUnsub = null;
  if (_boundRealtimeClient && _boundRealtimeClient.realtime) {
    try {
      _boundRealtimeClient.realtime.onDisconnect = _origRealtimeOnDisconnect;
    } catch (_) {}
  }
  _boundRealtimeClient = null;
  _origRealtimeOnDisconnect = null;
  _hasConnectedRealtimeOnce = false;
  if (typeof unsub === "function") {
    try {
      await unsub();
    } catch (_) {}
  }
}

function _wireRealtimeLifecycle(pb) {
  if (!pb || !pb.realtime || typeof pb.realtime !== "object") return;
  if (_activeUnsubscribers.size === 0) return;
  if (!_realtimeLifecycleHandlers.onDisconnect && !_realtimeLifecycleHandlers.onReconnect) {
    return;
  }
  if (_boundRealtimeClient === pb) return;

  if (_boundRealtimeClient) {
    void _detachRealtimeLifecycle();
  }
  const myGen = ++_realtimeLifecycleGen;
  _boundRealtimeClient = pb;
  _origRealtimeOnDisconnect =
    typeof pb.realtime.onDisconnect === "function" ? pb.realtime.onDisconnect : null;

  pb.realtime.onDisconnect = (activeSubscriptions) => {
    if (typeof _origRealtimeOnDisconnect === "function") {
      try {
        _origRealtimeOnDisconnect(activeSubscriptions);
      } catch (_) {}
    }
    if (Array.isArray(activeSubscriptions)) {
      const realTopics = activeSubscriptions.filter((s) => String(s || "") !== "PB_CONNECT");
      if (realTopics.length === 0) {
        return;
      }
    }
    if (typeof _realtimeLifecycleHandlers.onDisconnect === "function") {
      try {
        _realtimeLifecycleHandlers.onDisconnect(activeSubscriptions);
      } catch (_) {}
    }
  };

  if (typeof pb.realtime.subscribe === "function" && _realtimeLifecycleHandlers.onReconnect) {
    try {
      const subPromise = pb.realtime.subscribe("PB_CONNECT", (ev) => {
        if (myGen !== _realtimeLifecycleGen) return;
        if (_hasConnectedRealtimeOnce) {
          if (typeof _realtimeLifecycleHandlers.onReconnect === "function") {
            try {
              _realtimeLifecycleHandlers.onReconnect(ev);
            } catch (_) {}
          }
        } else {
          _hasConnectedRealtimeOnce = true;
        }
      });
      Promise.resolve(subPromise)
        .then((unsub) => {
          if (
            myGen === _realtimeLifecycleGen &&
            _boundRealtimeClient === pb &&
            _activeUnsubscribers.size > 0 &&
            typeof unsub === "function"
          ) {
            _pbConnectUnsub = unsub;
          } else if (typeof unsub === "function") {
            try {
              unsub();
            } catch (_) {}
          }
        })
        .catch(() => {});
    } catch (_) {}
  }
}

export function setRealtimeLifecycleHandlers({ onDisconnect, onReconnect } = {}, options = {}) {
  _realtimeLifecycleHandlers = {
    onDisconnect: typeof onDisconnect === "function" ? onDisconnect : null,
    onReconnect: typeof onReconnect === "function" ? onReconnect : null
  };
  const pb = options.client || _pbInstance;
  if (!_realtimeLifecycleHandlers.onDisconnect && !_realtimeLifecycleHandlers.onReconnect) {
    void _detachRealtimeLifecycle();
    return;
  }
  if (pb && _activeUnsubscribers.size > 0) {
    if (_boundRealtimeClient === pb) {
      void _detachRealtimeLifecycle();
    }
    _wireRealtimeLifecycle(pb);
  }
}

async function _registerSubscription(key, subscribeFn, pb = null) {
  const nextSeq = (_subOpSeq.get(key) || 0) + 1;
  _subOpSeq.set(key, nextSeq);
  const allSeqAtStart = _unsubscribeAllSeq;

  await unsubscribeKey(key, { preserveSeq: true });

  if (_subOpSeq.get(key) !== nextSeq || _unsubscribeAllSeq !== allSeqAtStart) {
    if (_activeUnsubscribers.size === 0) {
      await _detachRealtimeLifecycle();
    }
    return async () => {};
  }

  let unsub;
  try {
    unsub = await subscribeFn();
  } catch (err) {
    if (_activeUnsubscribers.size === 0) {
      await _detachRealtimeLifecycle();
    }
    throw err;
  }

  if (_subOpSeq.get(key) !== nextSeq || _unsubscribeAllSeq !== allSeqAtStart) {
    if (typeof unsub === "function") {
      try {
        await unsub();
      } catch (_) {}
    }
    if (_activeUnsubscribers.size === 0) {
      await _detachRealtimeLifecycle();
    }
    return async () => {};
  }

  _activeUnsubscribers.set(key, unsub);
  if (pb) {
    _wireRealtimeLifecycle(pb);
  }
  return async () => {
    if (_subOpSeq.get(key) === nextSeq) {
      await unsubscribeKey(key);
    }
  };
}

export async function unsubscribeKey(key, { preserveSeq = false } = {}) {
  if (!preserveSeq) {
    _subOpSeq.set(key, (_subOpSeq.get(key) || 0) + 1);
  }
  const prev = _activeUnsubscribers.get(key);
  if (prev) {
    _activeUnsubscribers.delete(key);
    try {
      await prev();
    } catch (_) {}
  }
  if (!preserveSeq && _activeUnsubscribers.size === 0) {
    await _detachRealtimeLifecycle();
  }
}

export async function unsubscribeAll() {
  _unsubscribeAllSeq++;
  _realtimeLifecycleHandlers = { onDisconnect: null, onReconnect: null };
  await _detachRealtimeLifecycle();
  const entries = Array.from(_activeUnsubscribers.entries());
  _activeUnsubscribers.clear();
  for (const [, unsub] of entries) {
    try {
      await unsub();
    } catch (_) {}
  }
}

export async function subscribeTournamentSettings(tournamentPbId, callback, options = {}) {
  const pb = options.client || getPocketBaseClient(options.baseUrl);
  const key = `tournaments:${tournamentPbId}`;
  return _registerSubscription(
    key,
    () => pb.collection("tournaments").subscribe(tournamentPbId, (ev) => callback(ev)),
    pb
  );
}

/**
 * Caddie Stroke Play: chỉ subscribe đúng 1 bản ghi flight theo `pbId` (giảm 95% băng thông).
 */
export async function subscribeSingleFlight(flightPbId, callback, options = {}) {
  const pb = options.client || getPocketBaseClient(options.baseUrl);
  const key = `flights:${flightPbId}`;
  return _registerSubscription(
    key,
    () => pb.collection("flights").subscribe(flightPbId, (ev) => callback(ev)),
    pb
  );
}

/**
 * Caddie Match Play: chỉ subscribe đúng 1 bản ghi match theo `pbId`.
 */
export async function subscribeSingleMatch(matchPbId, callback, options = {}) {
  const pb = options.client || getPocketBaseClient(options.baseUrl);
  const key = `matches:${matchPbId}`;
  return _registerSubscription(
    key,
    () => pb.collection("matches").subscribe(matchPbId, (ev) => callback(ev)),
    pb
  );
}

/**
 * Admin: subscribe toàn bộ flights của 1 giải đấu (dùng filter server-side của PocketBase v0.23+).
 */
export async function subscribeTournamentFlights(slug, callback, options = {}) {
  const pb = options.client || getPocketBaseClient(options.baseUrl);
  const key = `flights_slug:${slug}`;
  return _registerSubscription(
    key,
    () =>
      pb.collection("flights").subscribe(
        "*",
        (ev) => callback(ev),
        { filter: pb.filter("slug = {:slug}", { slug }) }
      ),
    pb
  );
}

/**
 * Admin: subscribe toàn bộ matches của 1 giải đấu.
 */
export async function subscribeTournamentMatches(slug, callback, options = {}) {
  const pb = options.client || getPocketBaseClient(options.baseUrl);
  const key = `matches_slug:${slug}`;
  return _registerSubscription(
    key,
    () =>
      pb.collection("matches").subscribe(
        "*",
        (ev) => callback(ev),
        { filter: pb.filter("slug = {:slug}", { slug }) }
      ),
    pb
  );
}

export const PocketBaseAdapter = Object.freeze({
  POCKETBASE_AUTH_STORAGE_KEY,
  POCKETBASE_DEVICE_ID_STORAGE_KEY,
  getOrCreateClientDeviceId,
  getPocketBaseConfig,
  isPocketBaseConfigured,
  mapPocketBaseError,
  getPocketBaseClient,
  resetPocketBaseClient,
  getAuthState,
  onAuthChange,
  loginAdminWithPassword,
  loginWithPin,
  refreshAuth,
  logout,
  healthCheck,
  fetchPublicTournament,
  fetchPortalIndex,
  fetchServerStats,
  writeFlightHole,
  writeFlightBulkHoles,
  writeMatchHole,
  writeStartHole,
  writeEntityLock,
  syncTournamentAdmin,
  patchEntityMetaAdmin,
  patchEntityPinsAdmin,
  inspectFirebaseStandbyAdmin,
  purgeFirebaseStandbyAdmin,
  getPrivatePins,
  appendAuditLog,
  listAuditLogs,
  listBackups,
  createBackup,
  deleteBackup,
  deleteTournamentBySlug,
  updateTournamentPortalMeta,
  upsertPresence,
  deletePresence,
  subscribeTournamentSettings,
  subscribeSingleFlight,
  subscribeSingleMatch,
  subscribeTournamentFlights,
  subscribeTournamentMatches,
  setRealtimeLifecycleHandlers,
  unsubscribeKey,
  unsubscribeAll
});

export default PocketBaseAdapter;
