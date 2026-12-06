/**
 * ============================================================================
 * CADDIE OVERLAYS — BOTTOM SHEET XÁC NHẬN & BANNER CẢNH BÁO HỐ SÓT
 * ============================================================================
 * Mount độc lập trong `#caddie-overlay-root` (không bị xóa khi CaddieUI.render chạy lại).
 * Không dùng window.confirm / window.alert để tránh bị chặn trong WebView.
 */

import { escapeHtml } from "../../utils/dom.js";

let _activeSheetCleanup = null;
let _activeBannerEl = null;

function getOverlayRoot() {
  if (typeof document === "undefined" || typeof document.createElement !== "function") {
    return null;
  }
  return document.getElementById("caddie-overlay-root") || document.body || null;
}

export function canUseDomBottomSheet() {
  return Boolean(getOverlayRoot());
}

export function closeActiveCaddieSheet() {
  if (typeof _activeSheetCleanup === "function") {
    const fn = _activeSheetCleanup;
    _activeSheetCleanup = null;
    fn(false);
  }
}

/**
 * Hiển thị bottom sheet xác nhận 2 lựa chọn cỡ lớn (≥ 52px) cho thao tác một tay.
 *
 * @param {object} opts
 * @param {string} opts.title
 * @param {string} opts.message
 * @param {string} [opts.detail]
 * @param {string} [opts.confirmText]
 * @param {string} [opts.cancelText]
 * @param {"amber"|"emerald"|"rose"} [opts.tone]
 * @returns {Promise<boolean>}
 */
export function showCaddieConfirmSheet({
  title = "Xác nhận",
  message = "",
  detail = "",
  confirmText = "Đúng",
  cancelText = "Hủy",
  tone = "amber"
} = {}) {
  const root = getOverlayRoot();
  if (!root) {
    return Promise.resolve(true);
  }

  closeActiveCaddieSheet();

  return new Promise((resolve) => {
    let settled = false;

    const backdrop = document.createElement("div");
    backdrop.id = "caddie-confirm-sheet-backdrop";
    backdrop.setAttribute("role", "dialog");
    backdrop.setAttribute("aria-modal", "true");
    backdrop.className =
      "fixed inset-0 z-[55] bg-slate-950/65 backdrop-blur-[2px] flex items-end justify-center p-0 sm:items-center sm:p-4";

    const confirmBtnCls =
      tone === "rose"
        ? "bg-rose-600 hover:bg-rose-700 text-white border-rose-700"
        : tone === "emerald"
          ? "bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-700"
          : "bg-orange-600 hover:bg-orange-700 text-white border-orange-700";

    const badgeIcon = tone === "rose" ? "⚠️" : tone === "emerald" ? "⛳" : "⚠️";

    backdrop.innerHTML = `
      <div class="caddie-sheet-panel w-full max-w-lg bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl border-t-2 sm:border-2 border-slate-200 overflow-hidden" style="padding-bottom: calc(1rem + env(safe-area-inset-bottom, 0px));">
        <div class="w-12 h-1.5 rounded-full bg-slate-300 mx-auto mt-2.5 sm:hidden"></div>
        <div class="px-5 pt-4 pb-3 space-y-2.5">
          <div class="flex items-start gap-3">
            <div class="w-11 h-11 rounded-2xl bg-amber-100 text-amber-900 border border-amber-300 flex items-center justify-center text-xl font-black shrink-0">${badgeIcon}</div>
            <div class="min-w-0">
              <h3 class="text-base sm:text-lg font-black text-slate-950 leading-snug">${escapeHtml(title)}</h3>
              <p class="text-sm sm:text-base font-bold text-slate-800 mt-1 leading-relaxed">${escapeHtml(message)}</p>
              ${detail ? `<p class="text-xs sm:text-sm font-medium text-slate-600 mt-1 leading-relaxed">${escapeHtml(detail)}</p>` : ""}
            </div>
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2">
            <button type="button" data-sheet-action="confirm"
              class="min-h-[54px] w-full px-4 py-3 rounded-2xl border-2 text-base font-black shadow-sm transition active:scale-[0.98] touch-manipulation ${confirmBtnCls}">
              ${escapeHtml(confirmText)}
            </button>
            <button type="button" data-sheet-action="cancel"
              class="min-h-[52px] w-full px-4 py-3 rounded-2xl border-2 border-slate-300 bg-slate-100 hover:bg-slate-200 text-slate-900 text-base font-extrabold transition active:scale-[0.98] touch-manipulation">
              ${escapeHtml(cancelText)}
            </button>
          </div>
        </div>
      </div>
    `;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (_activeSheetCleanup === finish) {
        _activeSheetCleanup = null;
      }
      document.removeEventListener("keydown", onKeyDown);
      backdrop.remove();
      resolve(Boolean(result));
    };

    const onKeyDown = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        finish(false);
      }
    };

    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) {
        finish(false);
        return;
      }
      const btn = e.target.closest?.("[data-sheet-action]");
      if (!btn) return;
      finish(btn.dataset.sheetAction === "confirm");
    });

    document.addEventListener("keydown", onKeyDown);
    _activeSheetCleanup = finish;
    root.appendChild(backdrop);
  });
}

export function hideMissingHolesBanner() {
  if (_activeBannerEl) {
    _activeBannerEl.remove();
    _activeBannerEl = null;
  }
}

/**
 * Hiển thị banner KHÔNG CHẶN báo các hố trước đó còn thiếu điểm.
 *
 * @param {object} opts
 * @param {Array<{ hole: number, missingPlayerIds: string[] }>} opts.missingItems
 * @param {object} opts.flight
 * @param {(hole: number, firstPlayerId: string|null) => void} opts.onJumpToHole
 * @param {() => void} [opts.onDismiss]
 */
export function showMissingHolesBanner({ missingItems, flight, onJumpToHole, onDismiss } = {}) {
  hideMissingHolesBanner();
  const root = getOverlayRoot();
  if (!root || !Array.isArray(missingItems) || missingItems.length === 0) return;

  const first = missingItems[0];
  const playerMap = new Map((flight?.players || []).map((p) => [p.id, p.name]));
  const missingNames = first.missingPlayerIds
    .map((pid) => playerMap.get(pid) || pid)
    .slice(0, 4)
    .join(", ");
  const extraCount = missingItems.length - 1;
  const summaryText =
    extraCount > 0
      ? `Hố ${first.hole} còn thiếu: ${missingNames} (+${extraCount} hố khác)`
      : `Hố ${first.hole} còn thiếu: ${missingNames}`;

  const banner = document.createElement("div");
  banner.id = "caddie-missing-holes-banner";
  banner.className =
    "caddie-missing-banner fixed left-1/2 -translate-x-1/2 z-[52] w-[calc(100%-1.25rem)] max-w-xl rounded-2xl bg-amber-50 border-2 border-amber-500 text-slate-950 shadow-xl px-3.5 py-3";

  banner.innerHTML = `
    <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
      <div class="flex items-start gap-2 min-w-0">
        <span class="text-lg leading-none shrink-0 mt-0.5">⚠️</span>
        <div class="min-w-0">
          <div class="text-xs font-black uppercase tracking-wide text-amber-800">Có hố trước bị bỏ sót</div>
          <div class="text-sm font-extrabold text-slate-950 leading-snug break-words">${escapeHtml(summaryText)}</div>
        </div>
      </div>
      <div class="flex items-center gap-2 shrink-0">
        <button type="button" data-missing-action="jump"
          class="min-h-[48px] flex-1 sm:flex-none px-4 py-2 rounded-xl bg-orange-600 hover:bg-orange-700 text-white text-sm font-black shadow-sm transition active:scale-95 touch-manipulation">
          Nhập bù
        </button>
        <button type="button" data-missing-action="dismiss"
          class="min-h-[48px] flex-1 sm:flex-none px-4 py-2 rounded-xl bg-white hover:bg-slate-100 text-slate-800 border-2 border-slate-300 text-sm font-extrabold transition active:scale-95 touch-manipulation">
          Để sau
        </button>
      </div>
    </div>
  `;

  banner.addEventListener("click", (e) => {
    const btn = e.target.closest?.("[data-missing-action]");
    if (!btn) return;
    const act = btn.dataset.missingAction;
    hideMissingHolesBanner();
    if (act === "jump") {
      onJumpToHole?.(first.hole, first.missingPlayerIds[0] || null);
    } else {
      onDismiss?.();
    }
  });

  _activeBannerEl = banner;
  root.appendChild(banner);
}
