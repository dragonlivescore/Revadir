/**
 * ============================================================================
 * CADDIE UI — STROKE PLAY V2 (MỘT HỐ MỘT MÀN HÌNH + BÀN PHÍM SỐ CỐ ĐỊNH ĐÁY)
 * ============================================================================
 * - 4 chạm số + 1 chạm xác nhận cho 1 hố 4 golfer, không cần cuộn trang.
 * - Dùng đúng 1 listener Event Delegation (`data-action`) trên `#view-caddie`.
 * - Patch DOM cục bộ cho ô điểm/dòng golfer/bàn phím khi chỉ đổi dữ liệu,
 *   tránh ghi lại toàn bộ HTML gây giật hoặc mất trạng thái thao tác.
 * - Tôn trọng khóa mềm theo hố, khóa cứng BTC, nháp offline và điểm bất thường.
 */

import { StrokePlayEngine } from "../../engines/stroke-play-engine.js";
import { DataService } from "../../services/data-service.js";
import { escapeHtml, isActiveInputInside } from "../../utils/dom.js";
import { setElText, setElHtml, toggleElHidden } from "./status.js";
import { getScoreNotation } from "./score-guards.js";
import { getDockMode } from "./dock-mode.js";
import { getCircledNumber, getPlayerNumberColorClass } from "./scorecard-grid.js";
import { LandscapeScorecard } from "./landscape-scorecard.js";
import { PocketGuard } from "./pocket-guard.js";

const HOLD_CLEAR_MS = 500;
const HOLD_DRAG_TOLERANCE_PX = 20;

let _v2BoundApp = null;
let _v2EventsBound = false;
let _v2ClearHoldState = null;
let _v2DockResizeObserver = null;
let _v2LastScrolledTargetKey = "";

function setDockHeightCssVar(px) {
  if (typeof document === "undefined") return;
  const val = `${Math.max(0, Math.round(Number(px) || 0))}px`;
  const viewEl = typeof document.getElementById === "function" ? document.getElementById("view-caddie") : null;
  if (viewEl?.style?.setProperty) viewEl.style.setProperty("--caddie-dock-h", val);
  if (document.documentElement?.style?.setProperty) {
    document.documentElement.style.setProperty("--caddie-dock-h", val);
  }
}

function cleanupDockHeightObserver() {
  if (_v2DockResizeObserver) {
    try {
      _v2DockResizeObserver.disconnect();
    } catch (_) {}
    _v2DockResizeObserver = null;
  }
  if (typeof document !== "undefined") {
    const viewEl = typeof document.getElementById === "function" ? document.getElementById("view-caddie") : null;
    viewEl?.style?.removeProperty?.("--caddie-dock-h");
    document.documentElement?.style?.removeProperty?.("--caddie-dock-h");
  }
}

function syncDockHeightObserver(dockEl) {
  if (!dockEl) return;
  const measure = () => {
    if (!dockEl || dockEl.classList?.contains?.("hidden")) {
      setDockHeightCssVar(0);
      return;
    }
    const h = typeof dockEl.getBoundingClientRect === "function" ? dockEl.getBoundingClientRect().height : 0;
    if (h > 0) setDockHeightCssVar(h);
  };
  measure();
  if (!_v2DockResizeObserver && typeof ResizeObserver === "function") {
    _v2DockResizeObserver = new ResizeObserver(() => measure());
    _v2DockResizeObserver.observe(dockEl);
  }
}

function getEffectivePlayerStroke(flight, player, holeNum, pendingHoleDraft) {
  const savedVal = player.holeDetails?.[holeNum]?.rawGross ?? null;
  if (pendingHoleDraft && Object.prototype.hasOwnProperty.call(pendingHoleDraft, player.id)) {
    return pendingHoleDraft[player.id];
  }
  return savedVal;
}

function getHoleScoreStatus(app, flight, holeNum) {
  const pendingHoleDraft = app.getPendingFlightHoleDraft?.(flight.id, holeNum) || null;
  const hasPendingSave = Boolean(pendingHoleDraft && Object.keys(pendingHoleDraft).length > 0);
  const allPlayers = flight.players || [];
  const activePlayers = allPlayers.filter((p) => !p.excluded);
  const targetPlayers = activePlayers.length > 0 ? activePlayers : allPlayers;
  const totalPlayers = targetPlayers.length;
  let scoredCount = 0;
  let savedCount = 0;

  for (const p of targetPlayers) {
    const savedVal = p.holeDetails?.[holeNum]?.rawGross ?? null;
    if (savedVal !== null && savedVal >= 1) savedCount++;
    const curVal = getEffectivePlayerStroke(flight, p, holeNum, pendingHoleDraft);
    if (curVal !== null && curVal >= 1) scoredCount++;
  }

  return {
    pendingHoleDraft,
    hasPendingSave,
    totalPlayers,
    scoredCount,
    savedCount,
    allFilled: totalPlayers > 0 && scoredCount === totalPlayers,
    isSavedComplete: totalPlayers > 0 && savedCount === totalPlayers && !hasPendingSave
  };
}

function pickDefaultPlayerForHole(app, flight, holeNum) {
  const allPlayers = flight.players || [];
  if (allPlayers.length === 0) return null;
  const activePlayers = allPlayers.filter((p) => !p.excluded);
  const players = activePlayers.length > 0 ? activePlayers : allPlayers;
  const pendingHoleDraft = app.getPendingFlightHoleDraft?.(flight.id, holeNum) || null;
  const firstUnscored = players.find((p) => {
    const val = getEffectivePlayerStroke(flight, p, holeNum, pendingHoleDraft);
    return val === null || val === undefined || val < 1;
  });
  return (firstUnscored || players[0]).id;
}

function pickNextUnscoredPlayer(app, flight, holeNum, afterPlayerId) {
  const allPlayers = flight.players || [];
  if (allPlayers.length === 0) return null;
  const activePlayers = allPlayers.filter((p) => !p.excluded);
  const players = activePlayers.length > 0 ? activePlayers : allPlayers;
  const pendingHoleDraft = app.getPendingFlightHoleDraft?.(flight.id, holeNum) || null;
  const startIdx = Math.max(0, players.findIndex((p) => p.id === afterPlayerId));

  // Tìm golfer kế tiếp (chưa bị OB) sau `afterPlayerId` chưa có điểm
  for (let offset = 1; offset <= players.length; offset++) {
    const cand = players[(startIdx + offset) % players.length];
    const val = getEffectivePlayerStroke(flight, cand, holeNum, pendingHoleDraft);
    if (val === null || val === undefined || val < 1) {
      return cand.id;
    }
  }
  return afterPlayerId || players[0].id;
}

function cancelClearHold() {
  if (!_v2ClearHoldState) return;
  const st = _v2ClearHoldState;
  _v2ClearHoldState = null;
  if (st.timerId) clearTimeout(st.timerId);
  if (st.rafId && typeof cancelAnimationFrame === "function") {
    cancelAnimationFrame(st.rafId);
  }
  if (st.btn) st.btn.classList.remove("is-holding-clear");
  if (st.barEl) st.barEl.style.transform = "scaleX(0)";
}

function toggleV2BodyClasses(enabled) {
  if (typeof document === "undefined") return;
  const viewEl = typeof document.getElementById === "function" ? document.getElementById("view-caddie") : null;
  if (viewEl?.classList?.toggle) viewEl.classList.toggle("caddie-v2-active", Boolean(enabled));
  if (document.body?.classList?.toggle) document.body.classList.toggle("caddie-v2-active", Boolean(enabled));
}

function renderHandicapDots(strokesReceived) {
  const n = Math.max(0, Math.min(3, Number(strokesReceived) || 0));
  if (n <= 0) return "";
  const dots = "•".repeat(n);
  return `<span class="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-emerald-100 text-emerald-900 border border-emerald-300 text-xs font-black leading-none" title="Được chấp ${n} gậy tại hố này">${dots} +${n}</span>`;
}

export const caddieStrokeKeypadMixin = {
  _isV2ClearHoldActive() {
    return Boolean(_v2ClearHoldState);
  },

  _syncV2DockHeight(dockEl) {
    syncDockHeightObserver(dockEl);
  },

  /**
   * Gỡ trạng thái UI v2 khi chuyển về v1 / Match Play / rời màn hình Caddie.
   */
  cleanupStrokeV2Ui() {
    cancelClearHold();
    cleanupDockHeightObserver();
    LandscapeScorecard.destroy();
    _v2LastScrolledTargetKey = "";
    toggleV2BodyClasses(false);
    if (typeof document !== "undefined" && typeof document.getElementById === "function") {
      const dock = document.getElementById("caddie-v2-keypad-dock");
      if (dock && typeof dock.remove === "function") dock.remove();
      const filterBar = document.getElementById("caddie-v1-filter-bar");
      if (filterBar?.classList?.remove) filterBar.classList.remove("hidden");
      const finishedDesc = document.getElementById("caddie-finished-desc");
      if (finishedDesc?.classList?.remove) finishedDesc.classList.remove("hidden");
      const pocketLockBtn = document.getElementById("btn-caddie-pocket-lock");
      if (pocketLockBtn?.classList?.remove) pocketLockBtn.classList.remove("hidden");
    }
  },

  /**
   * Hook được gọi sau khi 1 điểm đã ghi vào nháp (kể cả sau khi qua bottom sheet 4.2):
   * - Chế độ nhập từng golfer (single_player): ủy quyền cho `onSinglePlayerStrokeCommitted`.
   * - Chế độ nhập cả Flight (v2):
   *   + Nếu vừa nhập MỚI (ô trước đó trống): tự động nhảy sang golfer kế tiếp chưa có điểm.
   *   + Nếu vừa SỬA điểm cũ (ô trước đó đã có điểm): giữ nguyên golfer vừa sửa để tránh chạm nhầm đè người kế tiếp.
   */
  onStrokeCommitted(app, flightId, holeNum, playerId, strokesOrNull, meta = {}) {
    if (!app || app.state?.activeCaddieFlightId !== flightId) return;
    if (typeof this.isV2 === "function" && !this.isV2()) return;
    const flight = app.state?.evaluation?.evaluatedFlights?.find((f) => f.id === flightId);
    if (!flight) return;

    if (
      app.state?.tournament?.settings?.caddieScoringMode === "single_player" &&
      typeof this.onSinglePlayerStrokeCommitted === "function"
    ) {
      this.onSinglePlayerStrokeCommitted(app, flight, Number(holeNum), playerId, strokesOrNull, meta);
      return;
    }

    const hNum = Number(holeNum);
    if (Number(app.state.caddieActiveHole) !== hNum) {
      app.state.caddieActiveHole = hNum;
    }
    const wasEdit = meta && meta.prevVal !== null && meta.prevVal !== undefined && Number(meta.prevVal) >= 1;
    if (strokesOrNull !== null && strokesOrNull !== undefined && Number(strokesOrNull) >= 1) {
      app.state.caddieTenPlusOpen = false;
      if (wasEdit) {
        app.state.caddieActivePlayerId = playerId;
        app.state.caddieForceEntry = true;
      } else {
        app.state.caddieForceEntry = false;
        app.state.caddieActivePlayerId = pickNextUnscoredPlayer(app, flight, hNum, playerId);
      }
    } else {
      app.state.caddieActivePlayerId = playerId;
      app.state.caddieForceEntry = true;
    }
  },

  _ensureV2EventDelegation(app) {
    _v2BoundApp = app;
    if (_v2EventsBound || typeof document === "undefined") return;
    const viewEl = document.getElementById("view-caddie");
    if (!viewEl) return;

    _v2EventsBound = true;

    viewEl.addEventListener("click", (e) => {
      const target = e.target?.closest?.("[data-action]");
      if (!target || !_v2BoundApp) return;
      const action = target.dataset.action;
      if (!action) return;
      this._handleV2Action(_v2BoundApp, action, target, e);
    });

    viewEl.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      const row = e.target?.closest?.('[role="button"][data-action="select-player"]');
      if (!row || !_v2BoundApp) return;
      e.preventDefault();
      this._handleV2Action(_v2BoundApp, "select-player", row, e);
    });

    viewEl.addEventListener("change", (e) => {
      const target = e.target?.closest?.("[data-change-action]");
      if (!target || !_v2BoundApp) return;
      if (target.dataset.changeAction === "change-start-hole") {
        _v2BoundApp.changeCaddieStartHole(target.value);
      }
    });

    // Pointer Events cho nút giữ 500ms để xóa ô điểm (không xóa bằng 1 chạm)
    viewEl.addEventListener("pointerdown", (e) => {
      const clearBtn = e.target?.closest?.('[data-action="hold-clear"]');
      if (!clearBtn || clearBtn.disabled || !_v2BoundApp) return;
      e.preventDefault();
      cancelClearHold();

      try {
        clearBtn.setPointerCapture?.(e.pointerId);
      } catch (_) {}

      const barEl = clearBtn.querySelector("[data-clear-progress]");
      const startX = e.clientX;
      const startY = e.clientY;
      const startAt = typeof performance !== "undefined" ? performance.now() : Date.now();
      clearBtn.classList.add("is-holding-clear");

      const triggerClear = () => {
        const appRef = _v2BoundApp;
        cancelClearHold();
        if (!appRef) return;
        const flightId = clearBtn.dataset.flightId;
        const holeNum = Number(clearBtn.dataset.hole);
        const playerId = clearBtn.dataset.playerId;
        if (flightId && Number.isFinite(holeNum) && playerId) {
          if (typeof navigator !== "undefined" && navigator.vibrate) {
            navigator.vibrate(25);
          }
          appRef.setGolferHoleStroke(flightId, holeNum, playerId, null);
        }
      };

      const tick = () => {
        if (!_v2ClearHoldState) return;
        const now = typeof performance !== "undefined" ? performance.now() : Date.now();
        const ratio = Math.min(1, Math.max(0, (now - startAt) / HOLD_CLEAR_MS));
        if (barEl) barEl.style.transform = `scaleX(${ratio.toFixed(3)})`;
        if (ratio >= 1) {
          triggerClear();
          return;
        }
        if (typeof requestAnimationFrame === "function") {
          _v2ClearHoldState.rafId = requestAnimationFrame(tick);
        }
      };

      const timerId = setTimeout(triggerClear, HOLD_CLEAR_MS + 16);
      _v2ClearHoldState = {
        pointerId: e.pointerId,
        startX,
        startY,
        startAt,
        btn: clearBtn,
        barEl,
        timerId,
        rafId: typeof requestAnimationFrame === "function" ? requestAnimationFrame(tick) : null
      };
    });

    viewEl.addEventListener("pointermove", (e) => {
      if (!_v2ClearHoldState || e.pointerId !== _v2ClearHoldState.pointerId) return;
      const dist = Math.hypot(e.clientX - _v2ClearHoldState.startX, e.clientY - _v2ClearHoldState.startY);
      if (dist > HOLD_DRAG_TOLERANCE_PX) {
        cancelClearHold();
      }
    });

    const endClearHold = (e) => {
      if (!_v2ClearHoldState) return;
      if (e.pointerId !== undefined && e.pointerId !== _v2ClearHoldState.pointerId) return;
      const elapsed =
        (typeof performance !== "undefined" ? performance.now() : Date.now()) - _v2ClearHoldState.startAt;
      cancelClearHold();
      if (elapsed < HOLD_CLEAR_MS && _v2BoundApp) {
        _v2BoundApp.showToast?.("Giữ nút Xóa 0.5 giây để xóa điểm ô này");
      }
    };

    viewEl.addEventListener("pointerup", endClearHold);
    viewEl.addEventListener("pointercancel", endClearHold);
    viewEl.addEventListener("lostpointercapture", endClearHold);
    viewEl.addEventListener("contextmenu", (e) => {
      if (e.target?.closest?.('[data-action="hold-clear"]')) {
        e.preventDefault();
      }
    });
  },

  _handleV2Action(app, action, el) {
    const flight = app.state?.evaluation?.evaluatedFlights?.find((f) => f.id === app.state.activeCaddieFlightId);
    if (!flight) return;
    const s = flight.stats;
    const activeHole = Number(app.state.caddieActiveHole) || s.nextHole || s.order[0];

    switch (action) {
      case "switch-v2-tab": {
        const nextTab = el.dataset.tab === "scorecard" ? "scorecard" : "entry";
        if (app.state.caddieV2Tab !== nextTab) {
          app.state.caddieV2Tab = nextTab;
          app.state.caddieHolePickerOpen = false;
          app.state.caddieTenPlusOpen = false;
          app.state.caddieForceEntry = false;
          this.render(app);
        }
        break;
      }
      case "prev-hole": {
        const courseHoles = s.courseData?.holeNumbers || s.order;
        const idx = courseHoles.indexOf(activeHole);
        if (idx > 0) {
          app.jumpToCaddieHole(courseHoles[idx - 1], true);
        }
        break;
      }
      case "next-hole": {
        const courseHoles = s.courseData?.holeNumbers || s.order;
        const idx = courseHoles.indexOf(activeHole);
        if (idx >= 0 && idx < courseHoles.length - 1) {
          app.jumpToCaddieHole(courseHoles[idx + 1], true);
        }
        break;
      }
      case "toggle-hole-picker": {
        app.state.caddieHolePickerOpen = !app.state.caddieHolePickerOpen;
        this.render(app);
        break;
      }
      case "pick-hole": {
        const targetHole = Number(el.dataset.hole);
        if (Number.isFinite(targetHole)) {
          app.jumpToCaddieHole(targetHole, true);
        }
        break;
      }
      case "select-player": {
        const pid = el.dataset.playerId;
        if (!pid) return;
        app.state.caddieActivePlayerId = pid;
        app.state.caddieForceEntry = true;
        this.render(app);
        break;
      }
      case "keypad-digit": {
        const val = Number(el.dataset.value);
        const pid = app.state.caddieActivePlayerId || pickDefaultPlayerForHole(app, flight, activeHole);
        if (!pid || !Number.isFinite(val)) return;
        app.setGolferHoleStroke(flight.id, activeHole, pid, val);
        break;
      }
      case "toggle-ten-plus": {
        app.state.caddieTenPlusOpen = !app.state.caddieTenPlusOpen;
        this.render(app);
        break;
      }
      case "step-high-score": {
        const delta = Number(el.dataset.delta) || 0;
        const pid = app.state.caddieActivePlayerId || pickDefaultPlayerForHole(app, flight, activeHole);
        const player = flight.players.find((p) => p.id === pid);
        if (!player) return;
        const pendingHoleDraft = app.getPendingFlightHoleDraft?.(flight.id, activeHole) || null;
        const curVal = getEffectivePlayerStroke(flight, player, activeHole, pendingHoleDraft);
        const base = curVal && curVal >= 10 ? curVal : 15;
        const nextVal = Math.min(25, Math.max(10, base + delta));
        app.setGolferHoleStroke(flight.id, activeHole, pid, nextVal);
        break;
      }
      case "toggle-soft-lock": {
        app.state.caddieForceEntry = false;
        app.toggleCaddieHoleSoftLock(flight.id, activeHole);
        break;
      }
      case "save-and-lock-hole": {
        app.state.caddieForceEntry = false;
        app.saveAndLockCaddieHole(flight.id, activeHole);
        break;
      }
      case "confirm-and-advance": {
        app.state.caddieForceEntry = false;
        app.commitFlightHoleAndAdvance(flight.id, activeHole, { advanceOrderNext: true });
        break;
      }
      case "scorecard-cell-click": {
        const targetHole = Number(el.dataset.hole);
        const pid = el.dataset.playerId || null;
        if (!Number.isFinite(targetHole)) return;
        app.jumpToCaddieHole(targetHole, true, { playerId: pid, forceEntry: true });
        break;
      }
      case "show-player-name": {
        const pid = el.dataset.playerId;
        const idx = flight.players.findIndex((p) => p.id === pid);
        const player = idx >= 0 ? flight.players[idx] : null;
        if (player) {
          app.showToast?.(`${getCircledNumber(idx)} ${player.name} · HDC ${player.inputHdc}`);
        }
        break;
      }
      default: {
        if (typeof this._handleSinglePlayerAction === "function") {
          this._handleSinglePlayerAction(app, action, el);
        }
        break;
      }
    }
  },

  renderStrokeFlightV2View(app) {
    const ev = app.state.evaluation;
    const { settings } = app.state.tournament;
    const flight = ev.evaluatedFlights.find((f) => f.id === app.state.activeCaddieFlightId);
    if (!flight) return;

    this._ensureV2EventDelegation(app);
    toggleV2BodyClasses(true);

    const s = flight.stats;
    const course = s.courseData;
    const lockState = StrokePlayEngine.getFlightLockState(flight, s, settings, DataService.nowServer());
    const fmtType = settings.formatType || "stroke_net";

    // Khởi tạo/chuẩn hóa hố và golfer đang chọn
    if (!app.state.caddieActiveHole || !course.holeMap.has(Number(app.state.caddieActiveHole))) {
      app.state.caddieActiveHole = s.nextHole || s.order[s.order.length - 1] || course.defaultStartHole;
    }
    const activeHole = Number(app.state.caddieActiveHole);

    const hasValidPlayer = flight.players.some((p) => p.id === app.state.caddieActivePlayerId);
    if (!hasValidPlayer) {
      app.state.caddieActivePlayerId = pickDefaultPlayerForHole(app, flight, activeHole);
    }
    const activePlayerId = app.state.caddieActivePlayerId;

    const activeTab = app.state.caddieV2Tab === "scorecard" ? "scorecard" : "entry";

    setElText("caddie-match-label", `${flight.flightName} • ${course.name}`);
    this._renderV2CompactHeader(app, flight, s, course, lockState, fmtType, activeTab);
    this._renderLockBanner(app, flight.id, flight.flightName, lockState);
    app.syncCaddieCountdownTimer(flight, s, settings);

    toggleElHidden("caddie-dormie-banner", true);
    toggleElHidden("caddie-v1-filter-bar", true);
    toggleElHidden("btn-jump-next-hole", true);

    // Khi đã nhập đủ 18 hố thì tắt tự khóa idle Pocket Guard (nhưng vẫn giữ nút 🔒 bấm tay nếu chưa khóa cứng)
    PocketGuard.setDisabledForFinished(Boolean(s.isFinished));
    toggleElHidden("btn-caddie-pocket-lock", Boolean(lockState.isLocked));

    if (s.isFinished) {
      toggleElHidden("caddie-finished-banner", false);
      toggleElHidden("caddie-finished-desc", true);
      setElText(
        "caddie-finished-title",
        lockState.isLocked
          ? `Đã đủ 18 hố (${flight.flightName}) — Bảng điểm đã khóa an toàn.`
          : `Đủ 18 hố — xoay ngang điện thoại để chốt điểm với thẻ giấy ↻`
      );
    } else {
      toggleElHidden("caddie-finished-banner", true);
      toggleElHidden("caddie-finished-desc", false);
    }

    if (activeTab === "scorecard" && typeof this.renderStrokeScorecardGrid === "function") {
      const dock = document.getElementById("caddie-v2-keypad-dock");
      if (dock) dock.classList.add("hidden");
      setDockHeightCssVar(0);
      this.renderStrokeScorecardGrid(app, flight, course, lockState, settings);
      LandscapeScorecard.sync(app);
      return;
    }

    this._renderV2EntryBody(app, flight, activeHole, activePlayerId, course, lockState, settings);
    this._renderV2KeypadDock(app, flight, activeHole, activePlayerId, course, lockState);
    LandscapeScorecard.sync(app);
  },

  _renderV2CompactHeader(app, flight, s, course, lockState, fmtType, activeTab) {
    if (isActiveInputInside("caddie-header-stroke-box")) return;

    const entryTabCls =
      activeTab === "entry"
        ? "bg-orange-500 text-white shadow-sm"
        : "bg-transparent text-slate-200 hover:bg-white/10";
    const cardTabCls =
      activeTab === "scorecard"
        ? "bg-orange-500 text-white shadow-sm"
        : "bg-transparent text-slate-200 hover:bg-white/10";

    setElHtml(
      "caddie-header-stroke-box",
      `
        <div class="flex items-center justify-between gap-1.5">
          <div class="flex-1 flex items-center gap-1 bg-white/5 p-0.5 rounded-xl border border-white/10 min-w-0">
            <button type="button" data-action="switch-v2-tab" data-tab="entry"
              class="flex-1 min-h-[34px] px-2 py-1 rounded-lg text-xs sm:text-sm font-black whitespace-nowrap transition touch-manipulation ${entryTabCls}">
              ⌨️ Nhập điểm
            </button>
            <button type="button" data-action="switch-v2-tab" data-tab="scorecard"
              class="flex-1 min-h-[34px] px-2 py-1 rounded-lg text-xs sm:text-sm font-black whitespace-nowrap transition touch-manipulation ${cardTabCls}">
              📋 Thẻ điểm
            </button>
          </div>
          <span class="px-2 py-1.5 rounded-lg bg-emerald-500/20 text-emerald-200 border border-emerald-400/30 font-extrabold text-xs tabular-nums whitespace-nowrap shrink-0">
            ${escapeHtml(s.thruLabel)}
          </span>
        </div>
      `
    );
  },

  _renderV2EntryBody(app, flight, activeHole, activePlayerId, course, lockState, settings) {
    const listEl = document.getElementById("caddie-holes-list");
    if (!listEl) return;

    const s = flight.stats;
    const hMeta = course.holeMap.get(activeHole);
    const par = hMeta?.par || 4;
    const playIdx = s.order.indexOf(activeHole);
    const fmtType = settings.formatType || "stroke_net";

    const holeStatus = getHoleScoreStatus(app, flight, activeHole);
    const isHardLocked = lockState.isLocked;
    const isSoftUnlocked = false;
    const isSoftLocked = false;
    const dockMode = getDockMode({
      isHardLocked,
      isSoftLocked,
      isSoftUnlocked,
      allFilled: holeStatus.allFilled,
      forceEntry: Boolean(app.state.caddieForceEntry)
    });

    const expectedSig = `v2_entry:${flight.id}:${flight.players.map((p) => p.id).join(",")}`;
    let shell = listEl.querySelector("[data-v2-entry-shell]");

    // Dựng khung DOM một lần duy nhất cho cùng flight + danh sách golfer, sau đó chỉ patch nút/ô điểm!
    if (!shell || shell.dataset.sig !== expectedSig) {
      const playerRowsSkeleton = flight.players
        .map(
          (p, idx) => `
            <div role="button" tabindex="0" data-action="select-player" data-player-id="${escapeHtml(p.id)}" data-v2-player-row="${escapeHtml(p.id)}"
              class="caddie-v2-player-row w-full text-left rounded-2xl border-2 px-2.5 py-1.5 flex items-center justify-between gap-2 transition touch-manipulation cursor-pointer">
              <div class="flex items-center gap-2 min-w-0 flex-1">
                <span data-row-num class="w-7 h-7 rounded-lg ${getPlayerNumberColorClass(idx)} flex items-center justify-center text-xs font-black shrink-0 tabular-nums shadow-xs">${idx + 1}</span>
                <div class="min-w-0 flex-1">
                  <div class="flex items-baseline justify-between gap-2">
                    <div data-row-name class="text-[15px] sm:text-base font-black text-slate-950 leading-tight break-words line-clamp-2">${escapeHtml(p.name)}</div>
                    <span data-row-total class="text-[13px] font-black text-slate-700 tabular-nums whitespace-nowrap shrink-0"></span>
                  </div>
                  <div data-row-meta class="flex items-center gap-1.5 flex-wrap mt-0.5 text-xs font-bold text-slate-700"></div>
                </div>
              </div>
              <div class="flex items-center gap-1.5 shrink-0">
                <span data-row-cap class="hidden px-1.5 py-0.5 rounded bg-amber-100 text-amber-950 border border-amber-400 text-xs font-black"></span>
                <button type="button" data-action="hold-clear" data-row-clear-btn
                  data-flight-id="${escapeHtml(flight.id)}"
                  data-hole="${activeHole}"
                  data-player-id="${escapeHtml(p.id)}"
                  title="Giữ 0.5 giây để xóa điểm ô này"
                  aria-label="Giữ để xóa điểm"
                  class="hidden caddie-hold-clear-btn relative overflow-hidden w-11 h-11 min-w-[44px] min-h-[44px] rounded-xl border border-rose-300 bg-rose-50 hover:bg-rose-100 text-rose-700 text-base font-black items-center justify-center shrink-0 touch-manipulation select-none">
                  <span data-clear-progress class="caddie-hold-clear-bar absolute inset-0 bg-rose-500/75 origin-left pointer-events-none" style="transform: scaleX(0);"></span>
                  <span class="relative z-10 pointer-events-none leading-none">⌫</span>
                </button>
                <span data-row-score-box class="caddie-v2-score-box"></span>
              </div>
            </div>
          `
        )
        .join("");

      listEl.innerHTML = `
        <div data-v2-entry-shell data-sig="${escapeHtml(expectedSig)}" class="caddie-v2-entry-wrap space-y-1.5">
          <!-- Thanh điều hướng hố gộp 1 hàng (≤ 52px) -->
          <div class="rounded-2xl bg-white border-2 border-slate-300 shadow-sm p-1">
            <div class="flex items-center gap-1">
              <button type="button" data-action="prev-hole" data-v2-prev
                aria-label="Hố trước"
                class="min-h-[44px] w-11 rounded-xl bg-slate-100 hover:bg-slate-200 active:scale-95 text-slate-950 border border-slate-300 text-base font-black flex items-center justify-center shrink-0 disabled:opacity-35 transition touch-manipulation">
                ◀
              </button>

              <button type="button" data-action="toggle-hole-picker" data-v2-hole-trigger
                class="min-h-[44px] flex-1 min-w-0 px-2 py-1 rounded-xl bg-slate-900 text-white active:scale-[0.99] flex items-center justify-between gap-1.5 transition touch-manipulation">
                <div class="min-w-0 flex-1 text-left">
                  <div class="flex items-center justify-between gap-1.5">
                    <div class="flex items-center gap-1 min-w-0">
                      <span data-v2-hole-title class="text-sm sm:text-base font-black tracking-tight tabular-nums whitespace-nowrap"></span>
                      <span data-v2-xp-badge class="hidden px-1 py-0.5 rounded bg-emerald-500/25 text-emerald-200 border border-emerald-400/40 text-[10px] font-black leading-none whitespace-nowrap">🚩 XP</span>
                    </div>
                    <span data-v2-hole-chip class="px-1.5 py-0.5 rounded-md text-[11px] font-black leading-none whitespace-nowrap shrink-0"></span>
                  </div>
                  <div data-v2-hole-sub class="text-[11px] font-semibold text-slate-300 truncate leading-tight mt-0.5"></div>
                </div>
                <span data-v2-picker-caret class="text-xs font-black text-amber-300 shrink-0">▾</span>
              </button>

              <button type="button" data-action="next-hole" data-v2-next
                aria-label="Hố sau"
                class="min-h-[44px] w-11 rounded-xl bg-slate-100 hover:bg-slate-200 active:scale-95 text-slate-950 border border-slate-300 text-base font-black flex items-center justify-center shrink-0 disabled:opacity-35 transition touch-manipulation">
                ▶
              </button>
            </div>

            <!-- Lưới chọn nhanh 18 hố + Hố xuất phát (ẩn khi đóng) -->
            <div data-v2-hole-picker class="hidden mt-1.5 pt-1.5 border-t border-slate-200">
              <div data-v2-start-hole-row class="flex items-center justify-between gap-2 text-xs font-bold text-slate-700 mb-1.5 px-1 py-1 rounded-xl bg-emerald-50/80 border border-emerald-200"></div>
              <div class="flex items-center justify-between text-[11px] font-bold text-slate-500 mb-1 px-0.5">
                <span>Chọn nhanh hố</span>
                <span>✓ Đủ • Thiếu</span>
              </div>
              <div data-v2-hole-grid class="grid grid-cols-9 gap-1"></div>
            </div>
          </div>

          <!-- 4 dòng golfer -->
          <div data-v2-players-container class="space-y-1.5">
            ${playerRowsSkeleton}
          </div>
        </div>
      `;
      shell = listEl.querySelector("[data-v2-entry-shell]");
    }

    if (!shell) return;

    // 1. Patch thanh điều hướng hố (thứ tự hố cố định theo cụm sân, bỏ đẩy XP lên đầu)
    const courseHoles = course.holeNumbers;
    const courseIdx = courseHoles.indexOf(activeHole);
    const prevBtn = shell.querySelector("[data-v2-prev]");
    const nextBtn = shell.querySelector("[data-v2-next]");
    if (prevBtn) prevBtn.disabled = courseIdx <= 0;
    if (nextBtn) nextBtn.disabled = courseIdx < 0 || courseIdx >= courseHoles.length - 1;

    const titleEl = shell.querySelector("[data-v2-hole-title]");
    if (titleEl) titleEl.textContent = `Hố ${activeHole} · Par ${par}`;

    const xpBadge = shell.querySelector("[data-v2-xp-badge]");
    if (xpBadge) xpBadge.classList.toggle("hidden", activeHole !== s.startHole);

    const subEl = shell.querySelector("[data-v2-hole-sub]");
    if (subEl) subEl.textContent = `${hMeta?.nineName || ""} · Đã nhập ${s.played}/18`;

    const caretEl = shell.querySelector("[data-v2-picker-caret]");
    if (caretEl) caretEl.textContent = app.state.caddieHolePickerOpen ? "▴" : "▾";

    const chipEl = shell.querySelector("[data-v2-hole-chip]");
    if (chipEl) {
      if (isHardLocked) {
        chipEl.textContent = "🔒 Khóa";
        chipEl.className = "px-1.5 py-0.5 rounded-md bg-rose-500/25 text-rose-200 border border-rose-400/40 text-[11px] font-black leading-none whitespace-nowrap shrink-0";
      } else if (holeStatus.hasPendingSave) {
        chipEl.textContent = `⚠ chờ gửi`;
        chipEl.className = "px-1.5 py-0.5 rounded-md bg-orange-500/30 text-orange-200 border border-orange-400/50 text-[11px] font-black leading-none whitespace-nowrap shrink-0";
      } else if (holeStatus.allFilled) {
        chipEl.textContent = `✓ ${holeStatus.scoredCount}/${holeStatus.totalPlayers}`;
        chipEl.className = "px-1.5 py-0.5 rounded-md bg-emerald-500/25 text-emerald-200 border border-emerald-400/40 text-[11px] font-black leading-none whitespace-nowrap shrink-0";
      } else {
        chipEl.textContent = `● ${holeStatus.scoredCount}/${holeStatus.totalPlayers}`;
        chipEl.className = "px-1.5 py-0.5 rounded-md bg-white/15 text-slate-200 border border-white/20 text-[11px] font-black leading-none whitespace-nowrap shrink-0 tabular-nums";
      }
    }

    // 2. Patch lưới chọn 18 hố & Hố xuất phát khi mở
    const pickerWrap = shell.querySelector("[data-v2-hole-picker]");
    const startHoleRow = shell.querySelector("[data-v2-start-hole-row]");
    const gridEl = shell.querySelector("[data-v2-hole-grid]");
    if (pickerWrap && gridEl) {
      const open = Boolean(app.state.caddieHolePickerOpen);
      pickerWrap.classList.toggle("hidden", !open);
      if (open) {
        if (startHoleRow && !isActiveInputInside(startHoleRow)) {
          const canChangeStartHole = !isHardLocked;
          if (canChangeStartHole) {
            const startHoleOptions = course.holeNumbers
              .map((hNum) => `<option value="${hNum}" ${hNum === s.startHole ? "selected" : ""}>Hố ${hNum}</option>`)
              .join("");
            startHoleRow.innerHTML = `
              <span class="font-extrabold text-emerald-950">🚩 Hố xuất phát: <strong>Hố ${s.startHole}</strong></span>
              <label class="inline-flex items-center gap-1 shrink-0">
                <span class="text-emerald-900 font-bold">Đổi:</span>
                <select data-change-action="change-start-hole"
                  class="px-2 py-1 rounded-lg bg-white text-slate-950 border border-emerald-400 text-base sm:text-xs font-black outline-none">
                  ${startHoleOptions}
                </select>
              </label>
            `;
          } else {
            startHoleRow.innerHTML = `
              <span class="font-extrabold text-emerald-950">🚩 Hố xuất phát: <strong>Hố ${s.startHole}</strong></span>
              <span class="text-[11px] font-semibold text-slate-600">bảng điểm đã khóa</span>
            `;
          }
        }

        gridEl.innerHTML = course.holeNumbers
          .map((h) => {
            const st = getHoleScoreStatus(app, flight, h);
            const isCur = h === activeHole;
            const isStart = h === s.startHole;
            let cls = "bg-slate-100 text-slate-900 border-slate-300";
            let mark = "";
            if (st.allFilled) {
              cls = "bg-emerald-600 text-white border-emerald-700";
              mark = "✓";
            } else if (st.scoredCount > 0) {
              cls = "bg-amber-300 text-slate-950 border-amber-500";
              mark = "•";
            }
            const curRing = isCur ? "ring-2 ring-orange-600 ring-offset-1 font-black" : "";
            return `
              <button type="button" data-action="pick-hole" data-hole="${h}"
                class="relative min-h-[44px] rounded-xl border-2 flex flex-col items-center justify-center leading-none tabular-nums transition active:scale-95 touch-manipulation ${cls} ${curRing}">
                <span class="text-sm font-black">${h}</span>
                <span class="text-[11px] font-black mt-0.5 leading-none">${mark || "&nbsp;"}</span>
                ${isStart ? `<span class="absolute top-0.5 right-0.5 w-2 h-2 rounded-full bg-emerald-300 ring-1 ring-slate-900" title="Hố xuất phát"></span>` : ""}
              </button>
            `;
          })
          .join("");
      }
    }

    // 3. Patch 4 dòng golfer tại chỗ (chỉ thay text/class, không dựng lại DOM!)
    const playersWrap = shell.querySelector("[data-v2-players-container]");
    if (playersWrap) {
      playersWrap.className = isSoftLocked
        ? "space-y-1.5 caddie-v2-soft-locked"
        : "space-y-1.5";
    }

    for (let idx = 0; idx < flight.players.length; idx++) {
      const p = flight.players[idx];
      const rowEl = shell.querySelector(`[data-v2-player-row="${CSS?.escape ? CSS.escape(p.id) : p.id}"]`);
      if (!rowEl) continue;

      const curVal = getEffectivePlayerStroke(flight, p, activeHole, holeStatus.pendingHoleDraft);
      const isPendingCell = Boolean(
        holeStatus.pendingHoleDraft && Object.prototype.hasOwnProperty.call(holeStatus.pendingHoleDraft, p.id)
      );
      const strokesRecv = p.holeDetails?.[activeHole]?.strokesReceived ?? 0;
      const capInfo =
        curVal && fmtType !== "stroke_stableford"
          ? StrokePlayEngine.applyMaxScoreCap(curVal, par, strokesRecv, settings.maxScoreCap)
          : null;

      const notation = getScoreNotation(curVal, par);
      const isSelected = !isHardLocked && !isSoftLocked && p.id === activePlayerId;

      rowEl.className = isSelected
        ? "caddie-v2-player-row w-full text-left rounded-2xl border-2 border-orange-600 bg-orange-50 shadow-md px-2.5 py-1.5 flex items-center justify-between gap-2 transition touch-manipulation cursor-pointer"
        : curVal
          ? "caddie-v2-player-row w-full text-left rounded-2xl border-2 border-slate-300 bg-white px-2.5 py-1.5 flex items-center justify-between gap-2 transition touch-manipulation cursor-pointer"
          : "caddie-v2-player-row w-full text-left rounded-2xl border-2 border-dashed border-slate-300 bg-white/90 px-2.5 py-1.5 flex items-center justify-between gap-2 transition touch-manipulation cursor-pointer";

      const badgeColor = getPlayerNumberColorClass(idx);
      const numBadge = rowEl.querySelector("[data-row-num]");
      if (numBadge) {
        numBadge.className = isSelected
          ? `w-7 h-7 rounded-lg ${badgeColor} ring-2 ring-orange-500 ring-offset-1 flex items-center justify-center text-xs font-black shrink-0 tabular-nums shadow-xs`
          : `w-7 h-7 rounded-lg ${badgeColor} flex items-center justify-center text-xs font-black shrink-0 tabular-nums shadow-xs`;
      }

      const nameEl = rowEl.querySelector("[data-row-name]");
      if (nameEl && nameEl.textContent !== String(p.name || "")) {
        nameEl.textContent = String(p.name || "");
      }

      const totalEl = rowEl.querySelector("[data-row-total]");
      if (totalEl) {
        totalEl.textContent =
          p.played === 0
            ? "—"
            : fmtType === "stroke_stableford"
              ? `Σ ${p.stablefordTotal}đ`
              : `Σ ${p.rawGrossTotal} (${p.grossToParText})`;
      }

      const metaEl = rowEl.querySelector("[data-row-meta]");
      if (metaEl) {
        const metaHtml = `
          <span class="px-1.5 py-0.5 rounded bg-slate-200 text-slate-900 text-xs font-extrabold tabular-nums">HDC ${escapeHtml(p.inputHdc)}</span>
          ${renderHandicapDots(strokesRecv)}
          ${isPendingCell ? `<span class="text-xs font-extrabold text-orange-700">• Đang lưu</span>` : ""}
        `;
        if (metaEl.innerHTML !== metaHtml) metaEl.innerHTML = metaHtml;
      }

      const capEl = rowEl.querySelector("[data-row-cap]");
      if (capEl) {
        if (capInfo && capInfo.isCapped) {
          capEl.classList.remove("hidden");
          capEl.textContent = `Trần ${capInfo.adjustedGross}`;
        } else {
          capEl.classList.add("hidden");
        }
      }

      const scoreBox = rowEl.querySelector("[data-row-score-box]");
      if (scoreBox) {
        scoreBox.textContent = curVal ? String(curVal) : "—";
        scoreBox.className = `caddie-v2-score-box ${notation.cssClass}`;
      }

      const clearBtn = rowEl.querySelector("[data-row-clear-btn]");
      if (clearBtn && (!_v2ClearHoldState || _v2ClearHoldState.btn !== clearBtn)) {
        const canShowInlineClear =
          isSelected &&
          Boolean(curVal) &&
          (dockMode === "entry" || dockMode === "confirm" || dockMode === "editing");
        clearBtn.dataset.flightId = flight.id;
        clearBtn.dataset.hole = String(activeHole);
        clearBtn.dataset.playerId = p.id;
        clearBtn.disabled = !canShowInlineClear;
        clearBtn.classList.toggle("hidden", !canShowInlineClear);
        clearBtn.classList.toggle("inline-flex", canShowInlineClear);
      }
    }

    // Tự động cuộn dòng golfer đang chọn ra khỏi vùng che của bàn phím đáy
    const targetKey = `${activeHole}:${activePlayerId || ""}`;
    if (!isHardLocked && !isSoftLocked && activePlayerId && _v2LastScrolledTargetKey !== targetKey) {
      _v2LastScrolledTargetKey = targetKey;
      const activeRow = shell.querySelector(
        `[data-v2-player-row="${CSS?.escape ? CSS.escape(activePlayerId) : activePlayerId}"]`
      );
      if (activeRow && typeof activeRow.scrollIntoView === "function") {
        const runScroll = () => activeRow.scrollIntoView({ block: "nearest", behavior: "smooth" });
        if (typeof requestAnimationFrame === "function") requestAnimationFrame(runScroll);
        else runScroll();
      }
    }
  },

  _renderV2KeypadDock(app, flight, activeHole, activePlayerId, course, lockState) {
    if (typeof document === "undefined" || typeof document.createElement !== "function") return;
    const viewEl = document.getElementById("view-caddie");
    if (!viewEl) return;

    let dock = document.getElementById("caddie-v2-keypad-dock");
    if (!dock) {
      dock = document.createElement("div");
      dock.id = "caddie-v2-keypad-dock";
      dock.className =
        "caddie-v2-keypad-dock fixed bottom-0 left-0 right-0 z-[45] bg-slate-950 text-white border-t-2 border-slate-700 shadow-2xl";
      viewEl.appendChild(dock);
    }
    dock.classList.remove("hidden");

    const s = flight.stats;
    const hMeta = course.holeMap.get(activeHole);
    const par = hMeta?.par || 4;
    const playIdx = s.order.indexOf(activeHole);
    const nextOrderHole = playIdx >= 0 && playIdx < s.order.length - 1 ? s.order[playIdx + 1] : null;

    const holeStatus = getHoleScoreStatus(app, flight, activeHole);
    const isHardLocked = lockState.isLocked;
    const isSoftUnlocked = false;
    const isSoftLocked = false;
    const mode = getDockMode({
      isHardLocked,
      isSoftLocked,
      isSoftUnlocked,
      allFilled: holeStatus.allFilled,
      forceEntry: Boolean(app.state.caddieForceEntry)
    });

    const activePlayer = flight.players.find((p) => p.id === activePlayerId) || flight.players[0] || null;
    const activeVal = activePlayer
      ? getEffectivePlayerStroke(flight, activePlayer, activeHole, holeStatus.pendingHoleDraft)
      : null;

    const advanceLabel = nextOrderHole
      ? `Xác nhận → Hố ${nextOrderHole}`
      : `✓ Xác nhận hoàn tất Hố ${activeHole}`;

    const buildTenPlusHtml = () => {
      const showTenPlus = Boolean(app.state.caddieTenPlusOpen);
      if (!showTenPlus) return "";
      const highBase = activeVal && activeVal >= 10 ? activeVal : 15;
      return `
        <div class="pb-1.5 space-y-1.5">
          <div class="grid grid-cols-6 gap-1.5">
            ${[10, 11, 12, 13, 14, 15]
              .map((num) => {
                const isActive = activeVal === num;
                return `
                  <button type="button" data-action="keypad-digit" data-value="${num}"
                    class="min-h-[46px] rounded-xl border-2 text-lg font-black tabular-nums transition active:scale-95 touch-manipulation ${
                      isActive
                        ? "bg-orange-500 text-white border-orange-300"
                        : "bg-slate-800 text-white border-slate-600 hover:bg-slate-700"
                    }">
                    ${num}
                  </button>
                `;
              })
              .join("")}
          </div>
          <div class="flex items-center justify-between gap-2 bg-slate-900 rounded-xl px-2.5 py-1 border border-slate-700">
            <span class="text-xs font-bold text-slate-300">Trên 15 gậy (tối đa 25):</span>
            <div class="inline-flex items-center gap-1.5">
              <button type="button" data-action="step-high-score" data-delta="-1" ${highBase <= 10 ? "disabled" : ""}
                class="min-h-[42px] w-11 rounded-xl bg-slate-800 border border-slate-500 text-xl font-black text-white disabled:opacity-40 active:scale-95 touch-manipulation">−</button>
              <span class="min-w-[3rem] text-center text-base font-black tabular-nums text-amber-300">${highBase}</span>
              <button type="button" data-action="step-high-score" data-delta="1" ${highBase >= 25 ? "disabled" : ""}
                class="min-h-[42px] w-11 rounded-xl bg-slate-800 border border-slate-500 text-xl font-black text-white disabled:opacity-40 active:scale-95 touch-manipulation">+</button>
            </div>
          </div>
        </div>
      `;
    };

    const buildKeypadGridHtml = () => {
      const showTenPlus = Boolean(app.state.caddieTenPlusOpen);
      const keys = [1, 2, 3, 4, 5, 6, 7, 8, 9, "10+"];
      return `
        <div class="grid grid-cols-5 gap-1.5">
          ${keys
            .map((k) => {
              if (k === "10+") {
                const activeHigh = (activeVal && activeVal >= 10) || showTenPlus;
                return `
                  <button type="button" data-action="toggle-ten-plus"
                    class="caddie-v2-key min-h-[50px] h-[52px] rounded-xl border-2 flex flex-col items-center justify-center leading-none transition active:scale-95 touch-manipulation ${
                      activeHigh
                        ? "bg-amber-400 text-slate-950 border-amber-200"
                        : "bg-slate-800 text-amber-200 border-slate-600 hover:bg-slate-700"
                    }">
                    <span class="text-[19px] font-black tabular-nums">10+</span>
                    <span class="text-[10px] font-bold mt-0.5">${showTenPlus ? "Đóng" : "Khác"}</span>
                  </button>
                `;
              }

              const isParKey = k === par;
              const isCurrentKey = activeVal === k;
              let cls = "bg-white text-slate-950 border-slate-300 hover:bg-slate-100";
              if (isCurrentKey) {
                cls = "bg-orange-500 text-white border-orange-300 ring-2 ring-orange-300/60";
              } else if (isParKey) {
                cls = "bg-emerald-500 text-slate-950 border-emerald-200 ring-2 ring-emerald-300/50";
              }

              return `
                <button type="button" data-action="keypad-digit" data-value="${k}"
                  class="caddie-v2-key min-h-[50px] h-[52px] rounded-xl border-2 flex flex-col items-center justify-center leading-none transition active:scale-95 touch-manipulation ${cls}">
                  <span class="text-[22px] font-black tabular-nums leading-none">${k}</span>
                  ${isParKey ? `<span class="text-[10px] font-black tracking-wide mt-0.5 leading-none">PAR</span>` : ""}
                </button>
              `;
            })
            .join("")}
        </div>
      `;
    };

    let dockBodyHtml = "";

    if (mode === "readonly") {
      dockBodyHtml = `
        <div class="py-1 text-center text-xs sm:text-sm font-black text-rose-200 truncate">
          🔒 ${escapeHtml(lockState.label || "Bảng điểm đã khóa")} — chỉ đọc
        </div>
      `;
    } else if (mode === "locked") {
      dockBodyHtml = `
        <div class="flex items-center gap-2">
          <button type="button" data-action="toggle-soft-lock"
            class="min-h-[48px] px-3.5 py-2 rounded-xl bg-white/15 hover:bg-white/25 text-white border border-white/25 text-sm font-black shrink-0 transition active:scale-95 touch-manipulation">
            🔓 Mở sửa
          </button>
          <button type="button" data-action="confirm-and-advance"
            class="min-h-[48px] flex-1 px-3 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-base font-black shadow-md transition active:scale-[0.99] touch-manipulation truncate">
            ${escapeHtml(advanceLabel)}
          </button>
        </div>
      `;
    } else if (mode === "confirm") {
      const summaryLine = flight.players
        .map((p) => {
          const v = getEffectivePlayerStroke(flight, p, activeHole, holeStatus.pendingHoleDraft);
          const shortName = String(p.name || "").trim().split(/\s+/).slice(-1)[0] || p.name;
          return `${shortName} ${v ?? "—"}`;
        })
        .join(" · ");

      dockBodyHtml = `
        <div class="space-y-1.5">
          <div class="text-xs font-extrabold text-amber-200 text-center truncate px-1">
            Hố ${activeHole}: ${escapeHtml(summaryLine)}
          </div>
          <button type="button" data-action="confirm-and-advance"
            class="min-h-[48px] w-full px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 text-base font-black shadow-md transition active:scale-[0.99] touch-manipulation">
            ${escapeHtml(advanceLabel)}
          </button>
        </div>
      `;
    } else if (mode === "editing") {
      dockBodyHtml = `
        <div class="space-y-1.5">
          <button type="button" data-action="save-and-lock-hole"
            class="min-h-[44px] w-full px-3 py-1.5 rounded-xl bg-amber-400 hover:bg-amber-300 text-slate-950 text-sm font-black shadow-md transition active:scale-[0.99] touch-manipulation">
            🔒 Lưu &amp; Khóa Hố ${activeHole}
          </button>
          ${buildTenPlusHtml()}
          ${buildKeypadGridHtml()}
        </div>
      `;
    } else {
      // mode === "entry"
      const shortActiveName = activePlayer
        ? String(activePlayer.name || "").trim().split(/\s+/).slice(-2).join(" ") || activePlayer.name
        : "";
      const editingHint = activeVal ? ` (đang là ${activeVal})` : "";
      const promptText = activePlayer
        ? `Hố ${activeHole} · ${shortActiveName}${editingHint}`
        : `Hố ${activeHole} (Par ${par})`;
      const quickNextBtn = holeStatus.allFilled
        ? `<button type="button" data-action="confirm-and-advance"
            class="px-2.5 py-1 rounded-lg bg-emerald-500 hover:bg-emerald-400 active:scale-95 text-slate-950 text-xs font-black whitespace-nowrap shrink-0 transition touch-manipulation">
            ${nextOrderHole ? `→ Hố ${nextOrderHole}` : "✓ Xong"}
          </button>`
        : "";
      dockBodyHtml = `
        <div class="space-y-1.5">
          <div class="flex items-center justify-between gap-2 px-0.5">
            <span class="text-xs font-extrabold text-slate-200 truncate">${escapeHtml(promptText)}</span>
            ${quickNextBtn}
          </div>
          ${buildTenPlusHtml()}
          ${buildKeypadGridHtml()}
        </div>
      `;
    }

    // Nếu không đang giữ nút xóa thì mới cập nhật HTML dock (tránh ngắt pointer hold!)
    if (_v2ClearHoldState) return;

    dock.innerHTML = `
      <div class="max-w-2xl mx-auto px-2.5 pt-1.5" style="padding-bottom: calc(0.45rem + env(safe-area-inset-bottom, 0px));">
        ${dockBodyHtml}
      </div>
    `;
    syncDockHeightObserver(dock);
  }
};
