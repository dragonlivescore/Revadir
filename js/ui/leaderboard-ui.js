/**
 * ============================================================================
 * GIAO DIỆN LIVE LEADERBOARD, SCORECARD 18 HỐ & TV BROADCAST MODE
 * ============================================================================
 * Tổ hợp các module giao diện chuyên biệt trong `js/ui/leaderboard/`:
 * - `helpers.js`         : Hằng số mẫu Hero, logo CLB & helper định dạng điểm
 * - `stroke-view.js`     : Bảng xếp hạng Đấu Gậy (Stroke Play) & Lưới Flight
 * - `match-view.js`      : Bảng xếp hạng Đối Kháng (Match Play) & Thẻ trận đấu
 * - `scorecard-modal.js` : Modal Scorecard chi tiết 18 hố (Golfer & Match)
 */

import { isStrokePlayFormat } from "../engines/stroke-play-engine.js";
import { setElText, toggleElHidden } from "./leaderboard/helpers.js";
import { resetElementCache } from "./leaderboard/keyed-patcher.js";
import { strokeViewMixin } from "./leaderboard/stroke-view.js";
import { strokeTeamViewMixin } from "./leaderboard/team-view.js";
import { matchViewMixin } from "./leaderboard/match-view.js";
import { scorecardModalMixin } from "./leaderboard/scorecard-modal.js";

export const LeaderboardUI = {
  _renderCount: 0,
  _lastPatchStats: null,
  _pendingRender: {
    app: null,
    changedIds: new Set(),
    forceFullRender: false,
    rafId: null,
    timerId: null,
    microtaskScheduled: false
  },

  cancelScheduledRender() {
    const p = this._pendingRender;
    if (p.rafId !== null && typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
      window.cancelAnimationFrame(p.rafId);
    }
    if (p.timerId !== null) {
      clearTimeout(p.timerId);
    }
    p.rafId = null;
    p.timerId = null;
    p.microtaskScheduled = false;
    p.app = null;
    p.changedIds = new Set();
    p.forceFullRender = false;
  },

  resetRenderCache() {
    this.cancelScheduledRender();
    this._lastPatchStats = null;
    if (typeof document !== "undefined") {
      const strokeBody = document.getElementById("stroke-leaderboard-body");
      if (strokeBody) {
        if (strokeBody.dataset) delete strokeBody.dataset.shellMode;
        else strokeBody.removeAttribute?.("data-shell-mode");
        resetElementCache(strokeBody);
      }
      resetElementCache(document.getElementById("hero-strokeplay-inner"));
      resetElementCache(document.getElementById("stroke-competition-tabs"));
      resetElementCache(document.getElementById("stroke-team-panel"));
      resetElementCache(document.getElementById("stroke-division-tabs"));
      resetElementCache(document.getElementById("stroke-course-filters"));
      resetElementCache(document.getElementById("matches-grid"));
    }
  },

  scheduleRender(app, changedIds = new Set(), options = {}) {
    if (!app) return;
    const p = this._pendingRender;
    p.app = app;
    if (changedIds && typeof changedIds[Symbol.iterator] === "function") {
      for (const id of changedIds) {
        p.changedIds.add(id);
      }
    }
    if (options.forceFullRender) {
      p.forceFullRender = true;
    }

    const debounceMs = Number(options.debounceMs) || 0;
    if (debounceMs > 0) {
      if (p.rafId !== null && typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
        window.cancelAnimationFrame(p.rafId);
        p.rafId = null;
      }
      if (p.timerId !== null) clearTimeout(p.timerId);
      p.microtaskScheduled = false;
      p.timerId = setTimeout(() => {
        this.flushScheduledRender();
      }, debounceMs);
      return;
    }

    if (p.timerId !== null) {
      clearTimeout(p.timerId);
      p.timerId = null;
    }
    if (p.rafId !== null || p.microtaskScheduled) return;

    if (
      typeof window !== "undefined" &&
      typeof window.requestAnimationFrame === "function" &&
      (typeof document === "undefined" || !document.hidden)
    ) {
      p.rafId = window.requestAnimationFrame(() => {
        this.flushScheduledRender();
      });
    } else {
      p.microtaskScheduled = true;
      queueMicrotask(() => {
        if (this._pendingRender.microtaskScheduled) {
          this.flushScheduledRender();
        }
      });
    }
  },

  flushScheduledRender() {
    const p = this._pendingRender;
    if (!p.app) {
      this.cancelScheduledRender();
      return;
    }
    const app = p.app;
    const mergedIds = new Set(p.changedIds);
    const forceFullRender = p.forceFullRender;
    this.cancelScheduledRender();
    this.render(app, mergedIds, { forceFullRender });
  },

  render(app, changedIds = new Set(), options = {}) {
    const mergedIds = new Set(changedIds || []);
    let forceFullRender = Boolean(options?.forceFullRender);
    if (this._pendingRender.app === app) {
      for (const id of this._pendingRender.changedIds) {
        mergedIds.add(id);
      }
      if (this._pendingRender.forceFullRender) {
        forceFullRender = true;
      }
    }
    this.cancelScheduledRender();

    if (!app?.state?.tournament || !app?.state?.evaluation) return;
    this._renderCount++;
    const { settings } = app.state.tournament;
    const isStroke = isStrokePlayFormat(settings.formatType);

    if (!isStroke) {
      this.ensureMatchPlayMounted();
    }

    toggleElHidden("hero-matchplay", isStroke);
    toggleElHidden("hero-strokeplay", !isStroke);
    toggleElHidden("leaderboard-matchplay-section", isStroke);
    toggleElHidden("leaderboard-strokeplay-section", !isStroke);

    setElText("nav-title", settings.name || "GOLF LIVE SCORE");
    setElText("nav-subtitle", settings.subtitle || "Dragon Golf Links");

    const renderOpts = { ...options, forceFullRender };
    if (isStroke) {
      this.renderStrokeLeaderboard(app, mergedIds, renderOpts);
    } else {
      this.renderMatchLeaderboard(app, mergedIds, renderOpts);
    }
    if (app.state.tvMode) {
      app._renderTvChrome?.();
      app._scheduleTvPagingRecalc?.(false);
    }
  },

  // ==========================================================================
  // 1. BẢNG XẾP HẠNG ĐẤU GẬY (HỖ TRỢ 1, 2 HOẶC CẢ 3 CỤM SÂN AB, BC, CA)
  // ==========================================================================

  ...strokeViewMixin,
  ...strokeTeamViewMixin,
  ...matchViewMixin,
  ...scorecardModalMixin
};
