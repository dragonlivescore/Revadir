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
import { DataService } from "../services/data-service.js";
import { computeFreshnessStatus } from "../services/engine-telemetry.js";
import { escapeHtml } from "../utils/dom.js";
import { setElText, toggleElHidden } from "./leaderboard/helpers.js";
import { resetElementCache, patchTextIfChanged, patchClassIfChanged } from "./leaderboard/keyed-patcher.js";
import { strokeViewMixin } from "./leaderboard/stroke-view.js";
import { strokeTeamViewMixin } from "./leaderboard/team-view.js";
import { matchViewMixin } from "./leaderboard/match-view.js";
import { scorecardModalMixin } from "./leaderboard/scorecard-modal.js";

const FRESHNESS_PILL_CLASSES = Object.freeze({
  healthy:
    "inline-flex items-center gap-2 px-2.5 py-1 rounded-xl border text-xs font-bold bg-emerald-50 border-emerald-200 text-emerald-800 min-w-0",
  warning:
    "inline-flex items-center gap-2 px-2.5 py-1 rounded-xl border text-xs font-bold bg-amber-50 border-amber-300 text-amber-900 min-w-0",
  critical:
    "inline-flex items-center gap-2 px-2.5 py-1 rounded-xl border text-xs font-bold bg-red-50 border-red-300 text-red-800 min-w-0",
  offline:
    "inline-flex items-center gap-2 px-2.5 py-1 rounded-xl border text-xs font-bold bg-rose-50 border-rose-300 text-rose-800 min-w-0",
  syncing:
    "inline-flex items-center gap-2 px-2.5 py-1 rounded-xl border text-xs font-bold bg-slate-100 border-slate-200 text-slate-600 min-w-0"
});

const FRESHNESS_DOT_CLASSES = Object.freeze({
  healthy: "w-2 h-2 rounded-full bg-emerald-500 live-dot shrink-0",
  warning: "w-2 h-2 rounded-full bg-amber-500 animate-pulse shrink-0",
  critical: "w-2 h-2 rounded-full bg-red-500 animate-pulse shrink-0",
  offline: "w-2 h-2 rounded-full bg-rose-600 shrink-0",
  syncing: "w-2 h-2 rounded-full bg-slate-400 animate-pulse shrink-0"
});

export function buildLiveMarqueeInnerHTML({ text = "", holeInOne = false } = {}) {
  const cleanText = String(text || "")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
  if (!cleanText) return "";
  const safeText = escapeHtml(cleanText);
  const badgeHtml = holeInOne
    ? `<span class="dgl-marquee-badge">⛳ HOLE IN ONE ✨</span>`
    : `<span class="dgl-marquee-badge">📢 THÔNG BÁO</span>`;
  const itemInner = holeInOne
    ? `<span class="dgl-marquee-sparkle" aria-hidden="true">✦</span><span class="dgl-marquee-text--hio">${safeText}</span><span class="dgl-marquee-sparkle" aria-hidden="true">✨ ⛳ ✨</span>`
    : `<span>${safeText}</span><span class="dgl-marquee-sep" aria-hidden="true">•</span>`;
  // Lặp 4 bản (2 nửa giống hệt nhau, mỗi nửa 2 lần) để dòng chữ ngắn cũng lấp kín màn hình rộng và cuộn mượt không đứt quãng
  const halfTrack = `<span class="dgl-marquee-item">${itemInner}</span><span class="dgl-marquee-item">${itemInner}</span>`;
  return `
    ${badgeHtml}
    <div class="dgl-marquee-viewport">
      <div class="dgl-marquee-track">
        ${halfTrack}
        ${halfTrack}
      </div>
    </div>
  `;
}

export const LeaderboardUI = {
  _renderCount: 0,
  _fullRenderCount: 0,
  _incrementalRenderCount: 0,
  _lastPatchStats: null,
  _lastMarqueeSig: "",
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
    this._lastMarqueeSig = "";
    this._resetStrokeViewMemoCache?.();
    this._resetMatchViewMemoCache?.();
    if (typeof document !== "undefined") {
      const strokeBody = document.getElementById("stroke-leaderboard-body");
      if (strokeBody) {
        if (strokeBody.dataset) delete strokeBody.dataset.shellMode;
        else strokeBody.removeAttribute?.("data-shell-mode");
        resetElementCache(strokeBody);
      }
      const teamPanel = document.getElementById("stroke-team-panel");
      if (teamPanel) {
        if (teamPanel.dataset) {
          delete teamPanel.dataset.shellMode;
          delete teamPanel.dataset.divisionsSig;
        } else {
          teamPanel.removeAttribute?.("data-shell-mode");
          teamPanel.removeAttribute?.("data-divisions-sig");
        }
        resetElementCache(teamPanel);
      }
      resetElementCache(document.getElementById("hero-strokeplay-inner"));
      resetElementCache(document.getElementById("stroke-competition-tabs"));
      resetElementCache(document.getElementById("stroke-division-tabs"));
      resetElementCache(document.getElementById("stroke-course-filters"));
      resetElementCache(document.getElementById("matches-grid"));
      resetElementCache(document.getElementById("sc-match-title"));
      resetElementCache(document.getElementById("sc-match-label"));
      resetElementCache(document.getElementById("sc-match-meta"));
      resetElementCache(document.getElementById("nav-title"));
      resetElementCache(document.getElementById("nav-subtitle"));
      resetElementCache(document.getElementById("sc-modal-body"));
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
    const renderStartMs =
      typeof performance !== "undefined" && typeof performance.now === "function"
        ? performance.now()
        : Date.now();
    this._renderCount++;
    const renderMode = forceFullRender ? "full" : "incremental";
    if (forceFullRender) {
      this._fullRenderCount++;
    } else {
      this._incrementalRenderCount++;
    }
    const { settings } = app.state.tournament;
    const isStroke = isStrokePlayFormat(settings.formatType);

    if (!isStroke) {
      this.ensureMatchPlayMounted();
    }

    toggleElHidden("hero-matchplay", isStroke);
    toggleElHidden("hero-strokeplay", !isStroke);
    toggleElHidden("leaderboard-matchplay-section", isStroke);
    toggleElHidden("leaderboard-strokeplay-section", !isStroke);

    this.renderMarqueeBar(app);

    setElText("nav-title", settings.name || "GOLF LIVE SCORE");
    setElText("nav-subtitle", settings.subtitle || "Dragon Golf Links");

    const renderOpts = { ...options, forceFullRender };
    if (isStroke) {
      this.renderStrokeLeaderboard(app, mergedIds, renderOpts);
    } else {
      this.renderMatchLeaderboard(app, mergedIds, renderOpts);
    }

    const renderEndMs =
      typeof performance !== "undefined" && typeof performance.now === "function"
        ? performance.now()
        : Date.now();
    const durationMs = Math.max(0, Math.round((renderEndMs - renderStartMs) * 10) / 10);
    DataService.recordRenderMetric?.({ mode: renderMode, durationMs });

    this.renderFreshnessBar(app);

    if (app.state.tvMode) {
      app._renderTvChrome?.();
      app._scheduleTvPagingRecalc?.(false);
    }
  },

  renderMarqueeBar(app) {
    if (typeof document === "undefined") return;
    const barEl = document.getElementById("live-marquee-bar");
    if (!barEl) return;

    const settings = app?.state?.tournament?.settings || {};
    const enabled = Boolean(settings.marqueeEnabled === true);
    const text = String(settings.marqueeText || "").trim();
    const holeInOne = Boolean(settings.marqueeHoleInOne === true);
    const shouldShow = enabled && text.length > 0;
    const sig = shouldShow ? `1|${holeInOne ? "1" : "0"}|${text}` : "0";

    if (sig === this._lastMarqueeSig) return;
    this._lastMarqueeSig = sig;

    barEl.classList.toggle("hidden", !shouldShow);
    barEl.classList.toggle("dgl-marquee-bar--hio", shouldShow && holeInOne);

    if (!shouldShow) {
      barEl.innerHTML = "";
      return;
    }

    const durationSec = Math.max(16, Math.min(46, Math.round(text.length * 0.28 + 10)));
    if (barEl.style && typeof barEl.style.setProperty === "function") {
      barEl.style.setProperty("--marquee-duration", `${durationSec}s`);
    }
    barEl.innerHTML = buildLiveMarqueeInnerHTML({ text, holeInOne });
  },

  renderFreshnessBar(app) {
    if (typeof document === "undefined") return;
    const barEl = document.getElementById("leaderboard-freshness-bar");
    const dotEl = document.getElementById("leaderboard-freshness-dot");
    const textEl = document.getElementById("leaderboard-freshness-text");
    const pillEl = document.getElementById("leaderboard-freshness-pill");
    if (!barEl || !textEl) return;

    const shouldShow = Boolean(
      app?.state?.tournament &&
        app?.state?.view === "leaderboard" &&
        !app?.state?.tvMode
    );
    barEl.classList.toggle("hidden", !shouldShow);
    if (!shouldShow) return;

    const nowMs = Date.now();
    const isLocalMode = (app?.state?.connection?.mode || DataService.mode) === "local";
    if (isLocalMode) {
      if (pillEl) patchClassIfChanged(pillEl, FRESHNESS_PILL_CLASSES.syncing);
      if (dotEl) patchClassIfChanged(dotEl, FRESHNESS_DOT_CLASSES.syncing);
      patchTextIfChanged(textEl, "Chế độ Local • Dữ liệu lưu trên thiết bị");
      return;
    }

    const snap =
      typeof DataService.getFreshnessSnapshot === "function"
        ? DataService.getFreshnessSnapshot(nowMs)
        : null;
    const status =
      snap?.status ||
      computeFreshnessStatus({
        now: nowMs,
        lastSyncAt: Number(app?.state?.lastDataUpdatedAt) || 0,
        isOnline: typeof navigator !== "undefined" ? navigator.onLine !== false : true,
        connected: app?.state?.connection?.connected !== false,
        transport: snap?.transport || ""
      });

    const level = FRESHNESS_PILL_CLASSES[status.level] ? status.level : "syncing";
    if (pillEl) patchClassIfChanged(pillEl, FRESHNESS_PILL_CLASSES[level]);
    if (dotEl) patchClassIfChanged(dotEl, FRESHNESS_DOT_CLASSES[level]);
    patchTextIfChanged(textEl, status.label || "Đang đồng bộ...");
  },

  // ==========================================================================
  // 1. BẢNG XẾP HẠNG ĐẤU GẬY (HỖ TRỢ 1, 2 HOẶC CẢ 3 CỤM SÂN AB, BC, CA)
  // ==========================================================================

  ...strokeViewMixin,
  ...strokeTeamViewMixin,
  ...matchViewMixin,
  ...scorecardModalMixin
};
