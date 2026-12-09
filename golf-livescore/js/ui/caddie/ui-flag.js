/**
 * ============================================================================
 * CADDIE UI — FEATURE FLAG (mặc định v2, giữ dự phòng quay lại v1)
 * ============================================================================
 * Giao diện Caddie v2 là mặc định khi deploy.
 * Vẫn hỗ trợ chuyển nhanh về v1 khi cần qua localStorage (`dgl_caddie_ui`)
 * hoặc tham số URL `?caddieUi=v1` / `?caddieUi=v2`.
 */

import { DataService } from "../../services/data-service.js";

export const CADDIE_UI_FLAG_KEY = "dgl_caddie_ui";
export const CADDIE_UI_DEFAULT_VERSION = "v2";

function normalizeVersion(raw) {
  const clean = String(raw || "").trim().toLowerCase();
  if (clean === "v2") return "v2";
  if (clean === "v1") return "v1";
  return null;
}

function safeReadStorage(key) {
  try {
    if (typeof localStorage === "undefined") return null;
    return localStorage.getItem(key);
  } catch (_) {
    return null;
  }
}

function safeWriteStorage(key, value) {
  try {
    if (typeof DataService._safeSetLocalStorage === "function") {
      DataService._safeSetLocalStorage(key, String(value));
      return true;
    }
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(key, String(value));
      return true;
    }
  } catch (_) {}
  return false;
}

/**
 * Đọc tham số `?caddieUi=v2` hoặc `?caddieUi=v1` từ URL (nếu có) và lưu xuống localStorage.
 */
export function syncCaddieUiFlagFromUrl() {
  try {
    if (typeof window === "undefined" || !window.location?.search) return null;
    const params = new URLSearchParams(window.location.search);
    const fromUrl = normalizeVersion(params.get("caddieUi"));
    if (fromUrl) {
      safeWriteStorage(CADDIE_UI_FLAG_KEY, fromUrl);
      return fromUrl;
    }
  } catch (_) {}
  return null;
}

export function setCaddieUiVersion(version) {
  const norm = normalizeVersion(version) || CADDIE_UI_DEFAULT_VERSION;
  safeWriteStorage(CADDIE_UI_FLAG_KEY, norm);
  return norm;
}

export function getCaddieUiVersion() {
  const fromUrl = syncCaddieUiFlagFromUrl();
  if (fromUrl) return fromUrl;
  const stored = normalizeVersion(safeReadStorage(CADDIE_UI_FLAG_KEY));
  return stored || CADDIE_UI_DEFAULT_VERSION;
}

export function isCaddieUiV2() {
  return getCaddieUiVersion() === "v2";
}
