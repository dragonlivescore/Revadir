/**
 * ============================================================================
 * TV URL PARAMS & DEFAULTS (P2.1)
 * ============================================================================
 * Tách khỏi `tv-mode.js` để `main.js` và `navigation.js` không kéo chunk TV Mode
 * vào bundle khởi động khi người dùng xem Leaderboard thông thường.
 */

export const TV_DEFAULT_PAGE_SEC = 12;
export const TV_MIN_PAGE_SEC = 5;
export const TV_MAX_PAGE_SEC = 60;
export const TV_DEFAULT_ROTATE_SEC = 15;

/**
 * Đọc tham số TV Mode từ URL (`?tv=1&page=12&rotate=1`).
 */
export function parseTvUrlParams(search = "") {
  try {
    const raw = String(search || "");
    const params = new URLSearchParams(raw.startsWith("?") ? raw : `?${raw}`);
    const tvRaw = (params.get("tv") || "").trim().toLowerCase();
    const enabled = tvRaw === "1" || tvRaw === "true";

    const rawPage = Number.parseInt(String(params.get("page") ?? ""), 10);
    const pageSec =
      Number.isFinite(rawPage) && rawPage > 0
        ? Math.max(TV_MIN_PAGE_SEC, Math.min(TV_MAX_PAGE_SEC, rawPage))
        : TV_DEFAULT_PAGE_SEC;

    const rotRaw = (params.get("rotate") || "").trim().toLowerCase();
    let rotateEnabled = true;
    let rotateSec = TV_DEFAULT_ROTATE_SEC;
    if (rotRaw === "0" || rotRaw === "false") {
      rotateEnabled = false;
    } else if (rotRaw && rotRaw !== "1" && rotRaw !== "true") {
      const parsedRot = Number.parseInt(rotRaw, 10);
      if (Number.isFinite(parsedRot)) {
        rotateSec = Math.max(TV_MIN_PAGE_SEC, Math.min(120, parsedRot));
      }
    }

    const hasPin = Boolean((params.get("pin") || "").trim());
    return { enabled, pageSec, rotateEnabled, rotateSec, hasPin };
  } catch {
    return {
      enabled: false,
      pageSec: TV_DEFAULT_PAGE_SEC,
      rotateEnabled: true,
      rotateSec: TV_DEFAULT_ROTATE_SEC,
      hasPin: false
    };
  }
}
