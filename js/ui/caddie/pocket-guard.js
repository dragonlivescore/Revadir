/**
 * ============================================================================
 * CADDIE POCKET GUARD — KHÓA CHỐNG CHẠM NHẦM TRONG TÚI
 * ============================================================================
 * - Bổ sung lớp bảo vệ toàn màn hình bên cạnh khóa mềm theo từng hố.
 * - Tự bật khi không có thao tác `pointerdown` sau N giây (10–30s, mặc định 15s),
 *   khi trang chuyển ẩn (`visibilitychange`), hoặc khi caddie bấm nút "🔒 Khóa túi".
 * - Mở khóa bằng giữ nút 600ms (Pointer Events + vòng tiến độ SVG).
 * - KHÔNG dùng navigator.wakeLock; KHÔNG chặn timer flush nháp hay offline queue.
 */

import { DataService } from "../../services/data-service.js";
import { escapeHtml } from "../../utils/dom.js";

export const POCKET_GUARD_IDLE_STORAGE_KEY = "dgl_caddie_idle_lock_s";
export const POCKET_GUARD_DEFAULT_IDLE_S = 15;
export const POCKET_GUARD_MIN_IDLE_S = 10;
export const POCKET_GUARD_MAX_IDLE_S = 30;
export const POCKET_GUARD_HOLD_MS = 600;
const POCKET_GUARD_DRAG_TOLERANCE_PX = 24;
const RING_RADIUS = 52;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

export function clampIdleLockSeconds(rawSec) {
  const n = Number(rawSec);
  if (!Number.isFinite(n)) return POCKET_GUARD_DEFAULT_IDLE_S;
  return Math.min(POCKET_GUARD_MAX_IDLE_S, Math.max(POCKET_GUARD_MIN_IDLE_S, Math.round(n)));
}

export function getPocketGuardIdleSeconds() {
  try {
    if (typeof localStorage === "undefined") return POCKET_GUARD_DEFAULT_IDLE_S;
    const raw = localStorage.getItem(POCKET_GUARD_IDLE_STORAGE_KEY);
    if (raw === null || raw === "") return POCKET_GUARD_DEFAULT_IDLE_S;
    return clampIdleLockSeconds(raw);
  } catch (_) {
    return POCKET_GUARD_DEFAULT_IDLE_S;
  }
}

export function setPocketGuardIdleSeconds(seconds) {
  const clean = clampIdleLockSeconds(seconds);
  try {
    if (typeof DataService._safeSetLocalStorage === "function") {
      DataService._safeSetLocalStorage(POCKET_GUARD_IDLE_STORAGE_KEY, String(clean));
    } else if (typeof localStorage !== "undefined") {
      localStorage.setItem(POCKET_GUARD_IDLE_STORAGE_KEY, String(clean));
    }
  } catch (_) {}
  return clean;
}

function getStatusSnapshot(app) {
  const active = typeof app?._getActiveCaddieEntityEval === "function" ? app._getActiveCaddieEntityEval() : null;
  const labelEl = typeof document !== "undefined" ? document.getElementById("caddie-match-label") : null;
  const entityName =
    active?.flightName ||
    (active?.matchCode ? `Trận ${active.matchCode}` : "") ||
    (labelEl?.textContent || "").trim() ||
    "Caddie Live Score";

  const holeNum =
    app?.state?.caddieActiveHole ||
    active?.stats?.nextHole ||
    (active?.stats?.order ? active.stats.order[active.stats.order.length - 1] : null);
  const holeLabel = active?.stats?.isFinished
    ? "Đã xong 18 hố"
    : holeNum
      ? `Hố ${holeNum}`
      : "Đang chấm điểm";

  const syncTextEl = typeof document !== "undefined" ? document.getElementById("caddie-sync-text") : null;
  const savingCount = app?._savingHoleKeys?.size || 0;
  const pendingQueue = Number(app?.state?.connection?.pendingQueueCount) || 0;
  const hasDraft =
    app?.state?.activeCaddieFlightId && typeof app?._hasAnyPendingDraftForFlight === "function"
      ? app._hasAnyPendingDraftForFlight(app.state.activeCaddieFlightId)
      : false;

  let syncText = (syncTextEl?.textContent || "").trim() || "Đã lưu";
  let syncTone = "emerald";
  if (savingCount > 0 || hasDraft) {
    syncText = "Đang lưu…";
    syncTone = "sky";
  } else if (pendingQueue > 0) {
    syncText = `Chờ đồng bộ (${pendingQueue})`;
    syncTone = "amber";
  } else if (app?.state?.connection?.mode === "firebase" && !app?.state?.connection?.connected) {
    syncText = "Ngoại tuyến";
    syncTone = "rose";
  } else if (syncText === "Đã lưu") {
    syncText = "✓ Đã lưu";
    syncTone = "emerald";
  }

  return { entityName, holeLabel, syncText, syncTone };
}

function isBlockingModalVisible() {
  if (typeof document === "undefined") return false;
  const pinModal = document.getElementById("modal-pin");
  return Boolean(pinModal && !pinModal.classList.contains("hidden"));
}

function isActiveEntityFinished(app) {
  const active = typeof app?._getActiveCaddieEntityEval === "function" ? app._getActiveCaddieEntityEval() : null;
  return Boolean(active?.stats?.isFinished);
}

export const PocketGuard = {
  _app: null,
  _initialized: false,
  _engaged: false,
  _idlePaused: false,
  _disabledForFinished: false,
  _idleTimer: null,
  _overlayEl: null,
  _prevBodyOverflow: null,
  _holdState: null,

  _boundOnPointerDown: null,
  _boundOnVisibilityChange: null,

  isEngaged() {
    return Boolean(this._engaged);
  },

  getIdleSeconds() {
    return getPocketGuardIdleSeconds();
  },

  setIdleSeconds(sec) {
    const clean = setPocketGuardIdleSeconds(sec);
    if (this._initialized && !this._engaged) {
      this._resetIdleTimer();
    }
    return clean;
  },

  init(app) {
    if (typeof document === "undefined" || typeof document.createElement !== "function") {
      return;
    }
    this.destroy();
    this._app = app || null;
    this._initialized = true;
    this._engaged = false;
    this._idlePaused = false;
    this._disabledForFinished = isActiveEntityFinished(this._app);

    this._boundOnPointerDown = () => {
      if (!this._engaged) {
        this.touchActivity();
      }
    };

    this._boundOnVisibilityChange = () => {
      if (!this._initialized || !this._app || this._app.state?.view !== "caddie") return;
      if (document.hidden) {
        this.engage();
      } else if (this._engaged) {
        this.refreshOverlay();
      }
    };

    const viewEl = document.getElementById("view-caddie");
    if (viewEl) {
      viewEl.addEventListener("pointerdown", this._boundOnPointerDown, { passive: true, capture: true });
    }
    document.addEventListener("visibilitychange", this._boundOnVisibilityChange);

    this._resetIdleTimer();
  },

  setIdleLockPaused(paused) {
    this._idlePaused = Boolean(paused);
    if (this._idlePaused) {
      this._clearIdleTimer();
    } else if (this._initialized && !this._engaged && !this._disabledForFinished) {
      this._resetIdleTimer();
    }
  },

  setDisabledForFinished(disabled) {
    this._disabledForFinished = Boolean(disabled);
    if (this._disabledForFinished) {
      this._clearIdleTimer();
      if (this._engaged) {
        this.release();
      }
    } else if (this._initialized && !this._engaged && !this._idlePaused) {
      this._resetIdleTimer();
    }
  },

  touchActivity() {
    if (!this._initialized || this._engaged) return;
    this._resetIdleTimer();
  },

  _clearIdleTimer() {
    if (this._idleTimer) {
      clearTimeout(this._idleTimer);
      this._idleTimer = null;
    }
  },

  _resetIdleTimer() {
    this._clearIdleTimer();
    if (
      !this._initialized ||
      this._engaged ||
      this._idlePaused ||
      this._disabledForFinished ||
      isActiveEntityFinished(this._app)
    ) {
      return;
    }
    const delayMs = getPocketGuardIdleSeconds() * 1000;
    this._idleTimer = setTimeout(() => {
      this._idleTimer = null;
      if (!this._initialized || this._engaged) return;
      if (this._app?.state?.view !== "caddie") return;
      if (this._disabledForFinished || isActiveEntityFinished(this._app)) return;
      if (isBlockingModalVisible()) {
        this._resetIdleTimer();
        return;
      }
      this.engage();
    }, delayMs);
  },

  engage(opts = {}) {
    if (!this._initialized) return;
    if (this._app && this._app.state?.view !== "caddie") return;
    const isManual = Boolean(opts && opts.manual);
    if (!isManual && (this._disabledForFinished || isActiveEntityFinished(this._app))) {
      if (this._engaged) this.release();
      return;
    }
    if (this._engaged) {
      this.refreshOverlay();
      return;
    }

    this._clearIdleTimer();
    this._engaged = true;
    this._mountOverlay();
    this.refreshOverlay();
  },

  release() {
    if (!this._engaged) return;
    this._cancelHold();
    this._engaged = false;
    this._unmountOverlay();
    if (this._initialized) {
      this._resetIdleTimer();
    }
  },

  destroy() {
    this._clearIdleTimer();
    this._cancelHold();
    this._engaged = false;
    this._unmountOverlay();

    if (typeof document !== "undefined") {
      const viewEl = document.getElementById("view-caddie");
      if (viewEl && this._boundOnPointerDown) {
        viewEl.removeEventListener("pointerdown", this._boundOnPointerDown, { capture: true });
      }
      if (this._boundOnVisibilityChange) {
        document.removeEventListener("visibilitychange", this._boundOnVisibilityChange);
      }
    }

    this._boundOnPointerDown = null;
    this._boundOnVisibilityChange = null;
    this._app = null;
    this._initialized = false;
    this._idlePaused = false;
    this._disabledForFinished = false;
  },

  refreshOverlay() {
    if (!this._engaged || !this._overlayEl) return;
    const snap = getStatusSnapshot(this._app);
    const nameEl = this._overlayEl.querySelector("[data-pg-entity]");
    const holeEl = this._overlayEl.querySelector("[data-pg-hole]");
    const syncEl = this._overlayEl.querySelector("[data-pg-sync]");

    if (nameEl) nameEl.textContent = snap.entityName;
    if (holeEl) holeEl.textContent = snap.holeLabel;
    if (syncEl) {
      syncEl.textContent = snap.syncText;
      const toneCls =
        snap.syncTone === "sky"
          ? "bg-sky-500/25 text-sky-200 border-sky-400/40"
          : snap.syncTone === "amber"
            ? "bg-amber-500/25 text-amber-200 border-amber-400/40"
            : snap.syncTone === "rose"
              ? "bg-rose-500/25 text-rose-200 border-rose-400/40"
              : "bg-emerald-500/25 text-emerald-200 border-emerald-400/40";
      syncEl.className = `inline-flex items-center px-3 py-1 rounded-full border text-sm font-extrabold ${toneCls}`;
    }
  },

  _mountOverlay() {
    if (typeof document === "undefined" || typeof document.createElement !== "function") return;
    if (this._overlayEl) return;

    const root = document.getElementById("caddie-overlay-root") || document.body;
    if (!root) return;

    if (document.body) {
      this._prevBodyOverflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
    }

    const snap = getStatusSnapshot(this._app);
    const el = document.createElement("div");
    el.id = "caddie-pocket-guard-overlay";
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-modal", "true");
    el.setAttribute("aria-label", "Khóa chống chạm túi");
    el.className =
      "pocket-guard-overlay fixed inset-0 z-[70] bg-slate-950/90 backdrop-blur-md text-white flex flex-col items-center justify-between px-6 py-10 select-none";
    el.style.paddingBottom = "calc(2.5rem + env(safe-area-inset-bottom, 0px))";
    el.style.paddingTop = "calc(2.5rem + env(safe-area-inset-top, 0px))";

    el.innerHTML = `
      <div class="w-full max-w-sm text-center space-y-2.5 mt-4">
        <div class="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/10 border border-white/20 text-xs font-black tracking-wider uppercase text-amber-300">
          <span>🔒</span>
          <span>KHÓA CHỐNG CHẠM TÚI</span>
        </div>
        <h2 data-pg-entity class="text-xl sm:text-2xl font-black text-white tracking-tight leading-snug">${escapeHtml(snap.entityName)}</h2>
        <div class="flex items-center justify-center gap-2 flex-wrap pt-1">
          <span data-pg-hole class="inline-flex items-center px-3.5 py-1 rounded-full bg-white/15 border border-white/20 text-sm font-black text-white">${escapeHtml(snap.holeLabel)}</span>
          <span data-pg-sync class="inline-flex items-center px-3 py-1 rounded-full bg-emerald-500/25 text-emerald-200 border border-emerald-400/40 text-sm font-extrabold">${escapeHtml(snap.syncText)}</span>
        </div>
      </div>

      <div class="flex flex-col items-center gap-4">
        <button type="button" data-pg-unlock-btn
          class="pocket-guard-hold-btn relative w-36 h-36 rounded-full bg-white/10 border-2 border-white/25 flex flex-col items-center justify-center text-center shadow-2xl transition-transform active:scale-[0.98]"
          aria-label="Giữ 0.6 giây để mở khóa">
          <svg class="absolute inset-0 w-full h-full -rotate-90 pointer-events-none" viewBox="0 0 120 120" aria-hidden="true">
            <circle cx="60" cy="60" r="${RING_RADIUS}" fill="none" stroke="rgba(255,255,255,0.16)" stroke-width="7"></circle>
            <circle data-pg-ring cx="60" cy="60" r="${RING_RADIUS}" fill="none" stroke="#f59e0b" stroke-width="7" stroke-linecap="round"
              stroke-dasharray="${RING_CIRCUMFERENCE.toFixed(2)}"
              stroke-dashoffset="${RING_CIRCUMFERENCE.toFixed(2)}"></circle>
          </svg>
          <span class="text-3xl leading-none pointer-events-none">🔓</span>
          <span data-pg-btn-label class="mt-2 text-sm font-black tracking-wide text-white pointer-events-none">GIỮ ĐỂ MỞ</span>
          <span class="text-[11px] font-bold text-slate-300 mt-0.5 pointer-events-none">0.6 giây</span>
        </button>
        <p class="text-xs sm:text-sm font-semibold text-slate-300 text-center max-w-xs leading-relaxed">
          Chạm lướt trong túi sẽ không làm thay đổi điểm. Điểm nháp vẫn tự động đồng bộ nền.
        </p>
      </div>

      <div class="text-[11px] font-bold text-slate-400 tracking-wide">
        Dragon Golf Links • Tự khóa sau ${getPocketGuardIdleSeconds()}s không thao tác
      </div>
    `;

    // Chặn mọi sự kiện chạm/cuộn lọt xuống lớp bên dưới
    const stopPropagation = (e) => {
      e.stopPropagation();
    };
    el.addEventListener("click", stopPropagation);
    el.addEventListener("pointerdown", stopPropagation);
    el.addEventListener("touchmove", (e) => {
      e.preventDefault();
      e.stopPropagation();
    }, { passive: false });
    el.addEventListener("contextmenu", (e) => e.preventDefault());

    const unlockBtn = el.querySelector("[data-pg-unlock-btn]");
    const ringEl = el.querySelector("[data-pg-ring]");
    const labelEl = el.querySelector("[data-pg-btn-label]");

    if (unlockBtn) {
      unlockBtn.addEventListener("contextmenu", (e) => e.preventDefault());

      unlockBtn.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (this._holdState) return;

        try {
          unlockBtn.setPointerCapture?.(e.pointerId);
        } catch (_) {}

        const startX = e.clientX;
        const startY = e.clientY;
        const startAt = typeof performance !== "undefined" ? performance.now() : Date.now();
        unlockBtn.classList.add("is-holding");
        if (labelEl) labelEl.textContent = "ĐANG MỞ…";

        const tick = () => {
          if (!this._holdState) return;
          const now = typeof performance !== "undefined" ? performance.now() : Date.now();
          const ratio = Math.min(1, Math.max(0, (now - startAt) / POCKET_GUARD_HOLD_MS));
          if (ringEl) {
            ringEl.style.strokeDashoffset = (RING_CIRCUMFERENCE * (1 - ratio)).toFixed(2);
          }
          if (ratio >= 1) {
            if (typeof navigator !== "undefined" && navigator.vibrate) {
              navigator.vibrate(30);
            }
            this.release();
            return;
          }
          if (typeof requestAnimationFrame === "function") {
            this._holdState.rafId = requestAnimationFrame(tick);
          }
        };

        const timerId = setTimeout(() => {
          if (!this._holdState) return;
          if (typeof navigator !== "undefined" && navigator.vibrate) {
            navigator.vibrate(30);
          }
          this.release();
        }, POCKET_GUARD_HOLD_MS + 16);

        this._holdState = {
          pointerId: e.pointerId,
          startX,
          startY,
          timerId,
          rafId: typeof requestAnimationFrame === "function" ? requestAnimationFrame(tick) : null,
          unlockBtn,
          ringEl,
          labelEl
        };
      });

      unlockBtn.addEventListener("pointermove", (e) => {
        if (!this._holdState || e.pointerId !== this._holdState.pointerId) return;
        const dx = e.clientX - this._holdState.startX;
        const dy = e.clientY - this._holdState.startY;
        if (Math.hypot(dx, dy) > POCKET_GUARD_DRAG_TOLERANCE_PX) {
          this._cancelHold();
        }
      });

      const onEnd = (e) => {
        if (!this._holdState) return;
        if (e.pointerId !== undefined && e.pointerId !== this._holdState.pointerId) return;
        this._cancelHold();
      };

      unlockBtn.addEventListener("pointerup", onEnd);
      unlockBtn.addEventListener("pointercancel", onEnd);
      unlockBtn.addEventListener("lostpointercapture", onEnd);
    }

    this._overlayEl = el;
    root.appendChild(el);
  },

  _cancelHold() {
    if (!this._holdState) return;
    const st = this._holdState;
    this._holdState = null;
    if (st.timerId) clearTimeout(st.timerId);
    if (st.rafId && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(st.rafId);
    }
    if (st.unlockBtn) st.unlockBtn.classList.remove("is-holding");
    if (st.ringEl) st.ringEl.style.strokeDashoffset = RING_CIRCUMFERENCE.toFixed(2);
    if (st.labelEl) st.labelEl.textContent = "GIỮ ĐỂ MỞ";
  },

  _unmountOverlay() {
    if (this._overlayEl) {
      this._overlayEl.remove();
      this._overlayEl = null;
    }
    if (typeof document !== "undefined" && document.body && this._prevBodyOverflow !== null) {
      document.body.style.overflow = this._prevBodyOverflow;
      this._prevBodyOverflow = null;
    }
  }
};
