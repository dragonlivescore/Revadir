/**
 * Kênh HTTP REST không WebSocket cho Firebase Realtime Database (`?auth=<idToken>`):
 * - Khán giả công khai, bước xác thực PIN và toàn bộ thiết bị Caddie chạy hoàn toàn qua HTTP REST
 *   (0 kết nối WebSocket đồng thời trên giới hạn 100 connections của gói Spark!).
 * - Hỗ trợ multi-path atomic PATCH (giống `ref.update`), `print=silent` (HTTP 204 tiết kiệm băng thông),
 *   `keepalive` khi đóng tab (`pagehide`), tự động làm mới ID Token 1 lần khi gặp HTTP 401 hết hạn.
 */

import { ERROR_CODES, createAppError } from "../../utils/errors.js";
import { estimatePayloadBytes } from "../engine-telemetry.js";

function encodeRtdbPathSegments(relativePath) {
  return String(relativePath || "")
    .split("/")
    .map((seg) => seg.trim())
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join("/");
}

function createRtdbRestError(status, rawMessage = "") {
  const cleanMsg = String(rawMessage || "").trim();
  const msgLower = cleanMsg.toLowerCase();

  if (status === 401 || status === 403) {
    const isAuthProblem =
      msgLower.includes("expired") ||
      msgLower.includes("parse auth") ||
      msgLower.includes("invalid auth") ||
      msgLower.includes("credential");
    const err = new Error(cleanMsg || (isAuthProblem ? "UNAUTHENTICATED" : "PERMISSION_DENIED"));
    err.code = isAuthProblem ? "UNAUTHENTICATED" : "PERMISSION_DENIED";
    err.httpStatus = status;
    return err;
  }

  if (status === 402 || status === 429) {
    const err = new Error(cleanMsg || `RTDB_REST_${status}`);
    err.code = `RTDB_REST_${status}`;
    err.httpStatus = status;
    return err;
  }

  if (status >= 500) {
    const err = new Error(cleanMsg || `RTDB_REST_${status} unavailable`);
    err.code = status === 503 ? "unavailable" : `RTDB_REST_${status}`;
    err.rtdbRestCode = `RTDB_REST_${status}`;
    err.httpStatus = status;
    return err;
  }

  const err = new Error(cleanMsg || `RTDB_REST_${status}`);
  err.code = `RTDB_REST_${status}`;
  err.httpStatus = status;
  return err;
}

export const rtdbRestMixin = {
  _isRtdbWsForcedByUrl() {
    try {
      const search = typeof window !== "undefined" ? window.location?.search || "" : "";
      if (!search) return false;
      const params = new URLSearchParams(search);
      const val = String(params.get("rtdb") || "").trim().toLowerCase();
      return val === "ws" || val === "socket";
    } catch (e) {
      return false;
    }
  },

  _canUseAuthenticatedRtdbRest() {
    if (this.mode !== "firebase") return false;
    if (!this.getRtdbDatabaseUrl()) return false;
    if (typeof fetch !== "function") return false;
    if (this._forceRtdbRestForCaddie === true) return true;
    return Boolean(
      this.auth &&
        (typeof this.auth.currentUser?.getIdToken === "function" ||
          typeof this.auth.signInAnonymously === "function")
    );
  },

  _isCaddieRestMode() {
    return Boolean(
      this.mode === "firebase" &&
        this.engine === "rtdb" &&
        this.clientContext.view === "caddie" &&
        !this.clientContext.adminUnlocked &&
        !this.authStatus.isSystemAdmin &&
        !this._isRtdbWsForcedByUrl() &&
        this._canUseAuthenticatedRtdbRest()
    );
  },

  async _getRtdbRestAuthToken({ forceRefresh = false, ensureAnonymous = false } = {}) {
    if (!this.auth && this.isAuthConfigured?.()) {
      await this.ensureFirebaseRuntimeLoaded?.().catch(() => false);
    }
    if (!this.auth) return this._lastRtdbIdToken || "";

    let user = this.auth.currentUser || null;
    if (!user && ensureAnonymous && typeof this._ensureAuthUserForPinSession === "function") {
      const res = await this._ensureAuthUserForPinSession();
      user = res?.user || this.auth.currentUser || null;
    }

    if (user && typeof user.getIdToken === "function") {
      try {
        const token = await user.getIdToken(Boolean(forceRefresh));
        if (token) {
          this._lastRtdbIdToken = String(token);
          return this._lastRtdbIdToken;
        }
      } catch (e) {}
    }

    return this._lastRtdbIdToken || "";
  },

  _buildRtdbRestUrl(relativePath, { authToken = "", silent = false, shallow = false } = {}) {
    const baseUrl = this.getRtdbDatabaseUrl();
    if (!baseUrl) return "";
    const encodedPath = encodeRtdbPathSegments(relativePath);
    const params = new URLSearchParams();
    if (authToken) params.set("auth", authToken);
    if (silent) params.set("print", "silent");
    if (shallow) params.set("shallow", "true");
    const qs = params.toString();
    return `${baseUrl}/${encodedPath}.json${qs ? `?${qs}` : ""}`;
  },

  async _rtdbRestRequest(
    relativePath,
    {
      method = "GET",
      body = undefined,
      requireAuth = false,
      ensureAnonymous = false,
      silent = false,
      shallow = false,
      timeoutMs = 8000,
      keepalive = false
    } = {}
  ) {
    if (typeof fetch !== "function") {
      throw createAppError(ERROR_CODES.OFFLINE, {
        technicalMessage: "FETCH_UNAVAILABLE",
        retryable: true,
        affectsData: false
      });
    }
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      throw createAppError(ERROR_CODES.OFFLINE, {
        technicalMessage: "Thiết bị đang ngoại tuyến (offline)",
        retryable: true,
        affectsData: false
      });
    }

    const baseUrl = this.getRtdbDatabaseUrl();
    if (!baseUrl) {
      throw createAppError(ERROR_CODES.ENGINE_UNAVAILABLE, {
        technicalMessage: "RTDB_URL_MISSING",
        retryable: false,
        affectsData: false
      });
    }

    const upperMethod = String(method || "GET").toUpperCase();
    const isWrite = upperMethod !== "GET" && upperMethod !== "HEAD";
    const serializedBody = body !== undefined ? JSON.stringify(body) : undefined;

    const executeOnce = async (forceRefreshToken) => {
      const token = requireAuth
        ? await this._getRtdbRestAuthToken({
            forceRefresh: forceRefreshToken,
            ensureAnonymous: ensureAnonymous || !forceRefreshToken
          })
        : "";

      const url = this._buildRtdbRestUrl(relativePath, {
        authToken: token,
        silent: Boolean(silent && isWrite),
        shallow: Boolean(shallow && !isWrite)
      });

      const controller =
        !keepalive && typeof AbortController === "function" && timeoutMs > 0
          ? new AbortController()
          : null;
      let timer = null;
      if (controller) {
        timer = setTimeout(() => {
          try {
            controller.abort();
          } catch (_) {}
        }, timeoutMs);
      }

      try {
        const init = {
          method: upperMethod,
          headers: { Accept: "application/json" }
        };
        if (serializedBody !== undefined) {
          init.headers["Content-Type"] = "application/json; charset=utf-8";
          init.body = serializedBody;
        }
        if (controller) init.signal = controller.signal;
        if (keepalive) init.keepalive = true;

        const resp = await fetch(url, init);
        this._updateServerOffsetFromHttpDate?.(resp.headers);
        return resp;
      } catch (fetchErr) {
        if (fetchErr?.name === "AbortError") {
          throw createAppError(ERROR_CODES.TIMEOUT, {
            technicalMessage: "Hết thời gian chờ phản hồi RTDB REST (timeout)",
            retryable: true,
            affectsData: false,
            details: { timeoutMs, method: upperMethod }
          });
        }
        throw fetchErr;
      } finally {
        if (timer) clearTimeout(timer);
      }
    };

    let resp = await executeOnce(false);

    // Tự động làm mới Firebase ID Token đúng 1 lần nếu gặp HTTP 401 (token quá hạn sau 1 giờ)
    if (resp.status === 401 && requireAuth && this.auth?.currentUser?.getIdToken) {
      let firstErrMsg = "";
      try {
        const parsedErr = await resp.clone().json();
        firstErrMsg = String(parsedErr?.error || "");
      } catch (_) {}
      const refreshedToken = await this._getRtdbRestAuthToken({ forceRefresh: true });
      if (refreshedToken) {
        resp = await executeOnce(true);
      } else if (firstErrMsg) {
        throw createRtdbRestError(401, firstErrMsg);
      }
    }

    if (!resp.ok) {
      let errMsg = "";
      try {
        const errJson = await resp.json();
        errMsg = String(errJson?.error || "");
      } catch (_) {}
      throw createRtdbRestError(resp.status, errMsg);
    }

    if (isWrite) {
      if (serializedBody) {
        this.stats.rtdbBytesWritten =
          (this.stats.rtdbBytesWritten || 0) + estimatePayloadBytes(serializedBody);
      }
      this.stats.lastSyncAt = Date.now();
    } else {
      this.stats.rtdbRestHits = (this.stats.rtdbRestHits || 0) + 1;
      this.stats.lastSyncAt = Date.now();
    }

    if (resp.status === 204) {
      return { ok: true, status: 204, data: null };
    }

    let data = null;
    try {
      data = await resp.json();
    } catch (_) {
      data = null;
    }

    if (!isWrite && data !== null && data !== undefined) {
      this.stats.rtdbBytesRead = (this.stats.rtdbBytesRead || 0) + estimatePayloadBytes(data);
    }

    return { ok: true, status: resp.status, data };
  },

  async _rtdbRestGet(relativePath, opts = {}) {
    const res = await this._rtdbRestRequest(relativePath, { ...opts, method: "GET" });
    return res.data;
  },

  async _rtdbRestPut(relativePath, payload, opts = {}) {
    return this._rtdbRestRequest(relativePath, {
      requireAuth: true,
      silent: true,
      ...opts,
      method: "PUT",
      body: payload
    });
  },

  async _rtdbRestPatch(relativePath, updates, opts = {}) {
    return this._rtdbRestRequest(relativePath, {
      requireAuth: true,
      silent: true,
      ...opts,
      method: "PATCH",
      body: updates
    });
  },

  async _rtdbRestDelete(relativePath, opts = {}) {
    return this._rtdbRestRequest(relativePath, {
      requireAuth: true,
      silent: true,
      ...opts,
      method: "DELETE"
    });
  },

  _fireKeepaliveRtdbRestDelete(relativePath) {
    if (typeof fetch !== "function" || !this._lastRtdbIdToken) return false;
    const url = this._buildRtdbRestUrl(relativePath, {
      authToken: this._lastRtdbIdToken,
      silent: true
    });
    if (!url) return false;
    try {
      fetch(url, { method: "DELETE", keepalive: true }).catch(() => {});
      return true;
    } catch (_) {
      return false;
    }
  }
};
