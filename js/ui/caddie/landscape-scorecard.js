/**
 * ============================================================================
 * CADDIE UI — CHẾ ĐỘ CHỐT ĐIỂM XOAY NGANG (LANDSCAPE 22 CỘT CHỈ ĐỌC)
 * ============================================================================
 * - Tự mở lớp phủ toàn màn hình khi điện thoại xoay ngang (`max-height: 520px`)
 *   trong màn caddie Stroke Play UI v2.
 * - Hiển thị cả 18 hố + OUT + IN + TOT trên 1 hàng để đối chiếu với thẻ giấy.
 * - Hoàn toàn chỉ đọc: chạm ô chỉ đặt trước vị trí hố/golfer và hiện toast nhắc xoay dọc.
 * - Khi mở, tạm tắt đồng hồ tự khóa idle của PocketGuard (vẫn khóa khi ẩn trang / khóa tay).
 */

import { escapeHtml } from "../../utils/dom.js";
import { getScoreNotation } from "./score-guards.js";
import {
  getCellValue,
  formatNineTotal,
  formatGrandTotal,
  getCircledNumber,
  getPlayerNumberColorClass
} from "./scorecard-grid.js";
import { PocketGuard } from "./pocket-guard.js";
import { isCaddieUiV2 } from "./ui-flag.js";

export const LANDSCAPE_MEDIA_QUERY = "(orientation: landscape) and (max-height: 520px)";

export function shouldShowLandscapeScorecard({
  isLandscapeCompact = false,
  isStrokePlay = false,
  isCaddieView = false,
  isV2 = true,
  dismissed = false
} = {}) {
  return Boolean(isLandscapeCompact && isStrokePlay && isCaddieView && isV2 && !dismissed);
}

function buildLandscapeHoleHeader(hMeta, startHole, activeHole) {
  const hNum = hMeta.holeNumber;
  const isStart = hNum === startHole;
  const isActive = hNum === activeHole;
  const bgCls = isStart
    ? "bg-emerald-900 text-white border-emerald-700"
    : "bg-slate-900 text-white border-slate-800";
  const activeBorder = isActive ? "border-b-[3px] border-b-orange-500" : "";

  return `
    <div class="h-7 px-0.5 border-x border-t flex flex-col items-center justify-center leading-none tabular-nums overflow-hidden ${bgCls} ${activeBorder}">
      ${isStart ? `<span class="text-[7px] font-black leading-none text-emerald-200 whitespace-nowrap tracking-tighter">🚩 XP</span>` : ""}
      <span class="text-[11px] font-black leading-none">${hNum}</span>
    </div>
  `;
}

function buildLandscapeParCell(hMeta, startHole) {
  const cls =
    hMeta.holeNumber === startHole ? "bg-emerald-100 text-emerald-950" : "bg-slate-100 text-slate-800";
  return `<div class="h-5 border border-slate-200 flex items-center justify-center text-[10px] font-extrabold tabular-nums ${cls}">${hMeta.par}</div>`;
}

function buildLandscapeScoreCell(app, flight, player, playerIdx, hMeta, activeHole) {
  const hNum = hMeta.holeNumber;
  const { val, isPending } = getCellValue(app, flight, player, hNum);
  const hasVal = val !== null && val !== undefined && Number(val) >= 1;
  const notation = getScoreNotation(hasVal ? val : null, hMeta.par);
  const isActiveCol = hNum === activeHole;

  const cellBg = !hasVal
    ? "bg-amber-50/90"
    : isActiveCol
      ? "bg-orange-50/70"
      : "bg-white";

  const content = hasVal
    ? `<span class="caddie-grid-score-box ${notation.cssClass}">${escapeHtml(val)}</span>`
    : `<span class="caddie-grid-score-box caddie-grid-empty-box" aria-label="Chưa nhập">—</span>`;

  return `
    <button type="button"
      data-landscape-action="landscape-cell-tap"
      data-hole="${hNum}"
      data-player-id="${escapeHtml(player.id)}"
      data-player-index="${playerIdx + 1}"
      aria-label="Golfer ${playerIdx + 1} Hố ${hNum}"
      class="caddie-landscape-row relative w-full border border-slate-200 flex items-center justify-center transition active:scale-95 hover:bg-orange-100/60 touch-manipulation ${cellBg}">
      ${content}
      ${isPending ? `<span class="absolute top-0.5 right-0.5 w-1.5 h-1.5 rounded-full bg-orange-500"></span>` : ""}
    </button>
  `;
}

export function buildLandscapeScorecardHTML(app, flight, course, settings = {}) {
  const s = flight.stats;
  const startHole = s.startHole;
  const activeHole = Number(app?.state?.caddieActiveHole) || s.nextHole || startHole;
  const frontHoles = course.frontNine.holes;
  const backHoles = course.backNine.holes;
  const fmtType = settings.formatType || "stroke_net";
  const isSingleMode = settings?.caddieScoringMode === "single_player";
  const claimedIds = isSingleMode && Array.isArray(app?.state?.caddieClaimedPlayerIds)
    ? app.state.caddieClaimedPlayerIds
    : [];
  const allPlayersWithIdx = (flight.players || []).map((p, idx) => ({ p, idx }));
  const visiblePlayersWithIdx =
    isSingleMode && claimedIds.length > 0
      ? allPlayersWithIdx.filter(({ p }) => claimedIds.includes(p.id))
      : allPlayersWithIdx;
  const playersForGrid = visiblePlayersWithIdx.length > 0 ? visiblePlayersWithIdx : allPlayersWithIdx;
  const playerCount = Math.max(1, playersForGrid.length);

  const activePlayers = playersForGrid.map(({ p }) => p).filter((p) => !p.excluded);
  const targetPlayers = activePlayers.length > 0 ? activePlayers : playersForGrid.map(({ p }) => p);
  const totalMissingCells = course.holeNumbers.reduce((acc, hNum) => {
    let miss = 0;
    for (const p of targetPlayers) {
      const { val } = getCellValue(app, flight, p, hNum);
      if (val === null || val === undefined || Number(val) < 1) miss++;
    }
    return acc + miss;
  }, 0);

  const frontHeaders = frontHoles.map((h) => buildLandscapeHoleHeader(h, startHole, activeHole)).join("");
  const backHeaders = backHoles.map((h) => buildLandscapeHoleHeader(h, startHole, activeHole)).join("");
  const frontPars = frontHoles.map((h) => buildLandscapeParCell(h, startHole)).join("");
  const backPars = backHoles.map((h) => buildLandscapeParCell(h, startHole)).join("");

  const formatOverLabel = (diff) => {
    if (diff === null || diff === undefined || !Number.isFinite(diff)) return "—";
    if (diff === 0) return "E";
    return diff > 0 ? `+${diff}` : String(diff);
  };

  const rowsHtml = playersForGrid
    .map(({ p, idx }) => {
      const colorCls = getPlayerNumberColorClass(idx);
      const frontCells = frontHoles.map((h) => buildLandscapeScoreCell(app, flight, p, idx, h, activeHole)).join("");
      const backCells = backHoles.map((h) => buildLandscapeScoreCell(app, flight, p, idx, h, activeHole)).join("");
      const outVal = formatNineTotal(p.outStats);
      const inVal = formatNineTotal(p.inStats);
      const totVal = formatGrandTotal(p);
      const grossSub =
        p.played > 0
          ? fmtType === "stroke_stableford"
            ? `${p.stablefordTotal}đ`
            : p.grossToParText
          : "";

      let overRowHtml = "";
      if (isSingleMode) {
        let outOver = 0;
        let outPlayed = 0;
        let inOver = 0;
        let inPlayed = 0;
        const buildOverCell = (h, isFront) => {
          const { val } = getCellValue(app, flight, p, h.holeNumber);
          const hasVal = val !== null && val !== undefined && Number(val) >= 1;
          if (!hasVal) {
            return `<div class="h-5 border border-slate-200 bg-slate-50/70 flex items-center justify-center text-[10px] text-slate-300 tabular-nums">·</div>`;
          }
          const diff = Number(val) - h.par;
          if (isFront) {
            outOver += diff;
            outPlayed++;
          } else {
            inOver += diff;
            inPlayed++;
          }
          const cls =
            diff <= -2
              ? "text-orange-700 font-black"
              : diff === -1
                ? "text-rose-600 font-black"
                : diff === 0
                  ? "text-slate-600 font-bold"
                  : diff === 1
                    ? "text-sky-700 font-extrabold"
                    : "text-indigo-950 font-black";
          return `<div class="h-5 border border-slate-200 bg-slate-50/70 flex items-center justify-center text-[10px] tabular-nums ${cls}">${escapeHtml(formatOverLabel(diff))}</div>`;
        };
        const frontOverCells = frontHoles.map((h) => buildOverCell(h, true)).join("");
        const backOverCells = backHoles.map((h) => buildOverCell(h, false)).join("");
        const totOver = outPlayed + inPlayed > 0 ? outOver + inOver : null;
        overRowHtml = `
          <div class="h-5 border border-slate-200 bg-slate-100 text-[9px] font-black text-slate-500 flex items-center justify-center">±P</div>
          ${frontOverCells}
          <div class="h-5 border border-slate-300 bg-emerald-100/70 text-[10px] font-black text-emerald-950 flex items-center justify-center tabular-nums">${outPlayed > 0 ? escapeHtml(formatOverLabel(outOver)) : "—"}</div>
          ${backOverCells}
          <div class="h-5 border border-slate-300 bg-sky-100/70 text-[10px] font-black text-sky-950 flex items-center justify-center tabular-nums">${inPlayed > 0 ? escapeHtml(formatOverLabel(inOver)) : "—"}</div>
          <div class="h-5 border border-slate-700 bg-slate-800 text-[10px] font-black text-amber-300 flex items-center justify-center tabular-nums">${totOver !== null ? escapeHtml(formatOverLabel(totOver)) : "—"}</div>
        `;
      }

      return `
        <button type="button"
          data-landscape-action="show-player-name"
          data-player-id="${escapeHtml(p.id)}"
          data-player-index="${idx + 1}"
          aria-label="Xem tên golfer số ${idx + 1}"
          class="caddie-landscape-row w-full border border-slate-200 bg-white hover:bg-slate-50 flex items-center justify-center touch-manipulation active:scale-95">
          <span class="w-[22px] h-[22px] rounded-md ${colorCls} text-xs font-black flex items-center justify-center tabular-nums leading-none">${idx + 1}</span>
        </button>
        ${frontCells}
        <div class="caddie-landscape-row border border-slate-300 bg-emerald-50 flex items-center justify-center font-black text-sm tabular-nums text-emerald-950">
          ${escapeHtml(outVal)}
        </div>
        ${backCells}
        <div class="caddie-landscape-row border border-slate-300 bg-sky-50 flex items-center justify-center font-black text-sm tabular-nums text-sky-950">
          ${escapeHtml(inVal)}
        </div>
        <div class="caddie-landscape-row border border-slate-700 bg-slate-900 text-white flex flex-col items-center justify-center leading-none tabular-nums">
          <span class="text-sm font-black leading-none">${escapeHtml(totVal)}</span>
          ${grossSub ? `<span class="text-[10px] font-extrabold text-amber-300 leading-none mt-0.5">${escapeHtml(grossSub)}</span>` : ""}
        </div>
        ${overRowHtml}
      `;
    })
    .join("");

  return `
    <div class="h-9 bg-[#07111e] text-white px-2.5 flex items-center justify-between gap-2 shrink-0 border-b border-white/10">
      <div class="flex items-center gap-2 min-w-0">
        <span class="text-xs sm:text-sm font-black truncate">📋 Chốt điểm · ${escapeHtml(flight.flightName)} · ${escapeHtml(course.name)}</span>
      </div>
      <div class="flex items-center gap-2 shrink-0">
        <span class="px-2 py-0.5 rounded-md bg-emerald-500/20 text-emerald-200 border border-emerald-400/30 text-[11px] font-black tabular-nums">${escapeHtml(s.thruLabel)}</span>
        <button type="button" data-landscape-action="close" aria-label="Đóng chế độ chốt điểm" title="Đóng chế độ chốt điểm"
          class="w-7 h-7 rounded-lg bg-white/10 hover:bg-white/20 text-white text-sm font-black flex items-center justify-center transition active:scale-95 touch-manipulation">✕</button>
      </div>
    </div>

    <div class="flex-1 p-1.5 overflow-y-auto overflow-x-hidden flex flex-col justify-between gap-1.5" style="--n-players: ${playerCount};">
      <div class="caddie-landscape-grid bg-white border border-slate-300 rounded-xl overflow-hidden shadow-sm">
        <div class="h-7 bg-slate-950 text-white border border-slate-700 flex items-center justify-center text-[11px] font-black">Hố</div>
        ${frontHeaders}
        <div class="h-7 bg-emerald-800 text-white border border-emerald-700 flex items-center justify-center text-[11px] font-black uppercase">OUT</div>
        ${backHeaders}
        <div class="h-7 bg-sky-800 text-white border border-sky-700 flex items-center justify-center text-[11px] font-black uppercase">IN</div>
        <div class="h-7 bg-slate-950 text-amber-300 border border-slate-700 flex items-center justify-center text-[11px] font-black uppercase">TOT</div>

        <div class="h-5 bg-slate-200 text-slate-900 border border-slate-300 flex items-center justify-center text-[10px] font-black">Par</div>
        ${frontPars}
        <div class="h-5 bg-emerald-100 text-emerald-950 border border-slate-300 flex items-center justify-center text-[11px] font-black tabular-nums">${course.frontPar}</div>
        ${backPars}
        <div class="h-5 bg-sky-100 text-sky-950 border border-slate-300 flex items-center justify-center text-[11px] font-black tabular-nums">${course.backPar}</div>
        <div class="h-5 bg-slate-800 text-white border border-slate-700 flex items-center justify-center text-[11px] font-black tabular-nums">${course.totalPar}</div>

        ${rowsHtml}
      </div>

      <div class="flex items-center justify-between gap-2 px-1 text-[11px] font-bold text-slate-600 shrink-0">
        ${
          totalMissingCells > 0
            ? `<span class="px-2 py-0.5 rounded-full bg-amber-100 border border-amber-400 text-amber-950 font-black">Còn ${totalMissingCells} ô trống</span>`
            : `<span class="px-2 py-0.5 rounded-full bg-emerald-100 border border-emerald-400 text-emerald-950 font-black">✓ Đủ 18 hố</span>`
        }
        <span class="truncate">Chạm số xem tên • Chạm ô để đánh dấu vị trí, xoay dọc để sửa</span>
      </div>
    </div>
  `;
}

export const LandscapeScorecard = {
  _app: null,
  _mql: null,
  _boundOnChange: null,
  _overlayEl: null,
  _dismissed: false,

  isOpen() {
    return Boolean(this._overlayEl);
  },

  _ensureListener() {
    if (this._mql || typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    this._mql = window.matchMedia(LANDSCAPE_MEDIA_QUERY);
    this._boundOnChange = (e) => {
      if (!e.matches) {
        this._dismissed = false;
      }
      if (this._app) {
        this.sync(this._app);
      } else if (!e.matches) {
        this._unmount();
      }
    };
    if (typeof this._mql.addEventListener === "function") {
      this._mql.addEventListener("change", this._boundOnChange);
    } else if (typeof this._mql.addListener === "function") {
      this._mql.addListener(this._boundOnChange);
    }
  },

  sync(app) {
    this._app = app || null;
    this._ensureListener();

    const isLandscapeCompact = Boolean(this._mql?.matches);
    if (!isLandscapeCompact) {
      this._dismissed = false;
    }

    const isCaddieView = app?.state?.view === "caddie";
    const isStrokePlay = app?.state?.evaluation?.mode === "stroke";
    const isV2 = isCaddieUiV2();
    const isPickingPlayers =
      app?.state?.tournament?.settings?.caddieScoringMode === "single_player" &&
      Boolean(app?.state?.caddiePlayerPickerOpen);

    const show = shouldShowLandscapeScorecard({
      isLandscapeCompact,
      isStrokePlay,
      isCaddieView,
      isV2: isV2 && !isPickingPlayers,
      dismissed: this._dismissed
    });

    if (!show) {
      this._unmount();
      PocketGuard.setIdleLockPaused(false);
      return;
    }

    const flight = app?.state?.evaluation?.evaluatedFlights?.find(
      (f) => f.id === app?.state?.activeCaddieFlightId
    );
    if (!flight) {
      this._unmount();
      PocketGuard.setIdleLockPaused(false);
      return;
    }

    const course = flight.stats.courseData;
    const settings = app.state.tournament?.settings || {};
    this._mountOrUpdate(app, flight, course, settings);
    PocketGuard.setIdleLockPaused(true);
  },

  closeManual() {
    this._dismissed = true;
    this._unmount();
    PocketGuard.setIdleLockPaused(false);
  },

  _mountOrUpdate(app, flight, course, settings) {
    if (typeof document === "undefined" || typeof document.createElement !== "function") return;
    const root = document.getElementById("caddie-overlay-root") || document.body;
    if (!root) return;

    if (!this._overlayEl) {
      const el = document.createElement("div");
      el.id = "caddie-landscape-overlay";
      el.setAttribute("role", "dialog");
      el.setAttribute("aria-modal", "true");
      el.setAttribute("aria-label", "Chế độ chốt điểm xoay ngang");
      el.className = "fixed inset-0 z-[50] bg-slate-100 flex flex-col select-none";
      el.style.paddingLeft = "env(safe-area-inset-left, 0px)";
      el.style.paddingRight = "env(safe-area-inset-right, 0px)";
      el.style.paddingBottom = "env(safe-area-inset-bottom, 0px)";

      el.addEventListener("click", (e) => {
        const target = e.target?.closest?.("[data-landscape-action]");
        if (!target) return;
        const act = target.dataset.landscapeAction;
        if (act === "close") {
          this.closeManual();
          return;
        }

        const curApp = this._app;
        const curFlight = curApp?.state?.evaluation?.evaluatedFlights?.find(
          (f) => f.id === curApp?.state?.activeCaddieFlightId
        );
        if (!curApp || !curFlight) return;

        if (act === "landscape-cell-tap") {
          const hNum = Number(target.dataset.hole);
          const pid = target.dataset.playerId;
          const pIdx = Number(target.dataset.playerIndex) || 1;
          if (Number.isFinite(hNum) && pid) {
            curApp.state.caddieActiveHole = hNum;
            curApp.state.caddieActivePlayerId = pid;
            this._mountOrUpdate(
              curApp,
              curFlight,
              curFlight.stats.courseData,
              curApp.state.tournament?.settings || {}
            );
            curApp.showToast?.(
              `Đã chọn Hố ${hNum} · ${getCircledNumber(pIdx - 1)} — xoay dọc để sửa`
            );
          }
          return;
        }

        if (act === "show-player-name") {
          const pid = target.dataset.playerId;
          const idx = curFlight.players.findIndex((p) => p.id === pid);
          const player = idx >= 0 ? curFlight.players[idx] : null;
          if (player) {
            curApp.showToast?.(`${getCircledNumber(idx)} ${player.name} · HDC ${player.inputHdc}`);
          }
        }
      });

      this._overlayEl = el;
      root.appendChild(el);
    }

    if (document.body?.classList?.add) {
      document.body.classList.add("caddie-landscape-open");
    }
    this._overlayEl.innerHTML = buildLandscapeScorecardHTML(app, flight, course, settings);
  },

  _unmount() {
    if (this._overlayEl) {
      this._overlayEl.remove();
      this._overlayEl = null;
    }
    if (typeof document !== "undefined" && document.body?.classList?.remove) {
      document.body.classList.remove("caddie-landscape-open");
    }
  },

  destroy() {
    this._unmount();
    PocketGuard.setIdleLockPaused(false);
    this._dismissed = false;
    if (this._mql && this._boundOnChange) {
      if (typeof this._mql.removeEventListener === "function") {
        this._mql.removeEventListener("change", this._boundOnChange);
      } else if (typeof this._mql.removeListener === "function") {
        this._mql.removeListener(this._boundOnChange);
      }
    }
    this._mql = null;
    this._boundOnChange = null;
    this._app = null;
  }
};
