/**
 * ============================================================================
 * CADDIE UI — THẺ ĐIỂM DẠNG LƯỚI GỌN (2 KHỐI OUT/IN, CỘT SỐ THỨ TỰ)
 * ============================================================================
 * - Giữ chiều ngang giống thẻ giấy (golfer = hàng, hố = cột) để caddie đối chiếu nhanh.
 * - Hai khối xếp chồng (OUT rồi IN) dùng chung lưới CSS Grid (không cuộn ngang ở 360px).
 * - Cột tên chỉ hiện số thứ tự (1–4) khớp tab Nhập điểm; bỏ hàng SI; giữ cột TOT.
 * - Giữ dấu `🚩 XP` gọn trên hố xuất phát; chạm ô nhảy về màn nhập đúng hố, đúng golfer.
 */

import { escapeHtml } from "../../utils/dom.js";
import { setElHtml } from "./status.js";
import { getScoreNotation } from "./score-guards.js";

const CIRCLED_NUMBERS = ["①", "②", "③", "④", "⑤", "⑥"];

const PLAYER_BADGE_COLORS = [
  "bg-slate-900 text-white",
  "bg-sky-700 text-white",
  "bg-emerald-700 text-white",
  "bg-purple-700 text-white",
  "bg-amber-700 text-white",
  "bg-rose-700 text-white"
];

export function getCircledNumber(idx) {
  const i = Number(idx) || 0;
  return CIRCLED_NUMBERS[i] || `#${i + 1}`;
}

export function getPlayerNumberColorClass(idx) {
  const i = Math.max(0, Number(idx) || 0);
  return PLAYER_BADGE_COLORS[i % PLAYER_BADGE_COLORS.length];
}

export function getCellValue(app, flight, player, hNum) {
  const pendingHoleDraft = app?.getPendingFlightHoleDraft?.(flight.id, hNum) || null;
  if (pendingHoleDraft && Object.prototype.hasOwnProperty.call(pendingHoleDraft, player.id)) {
    return { val: pendingHoleDraft[player.id], isPending: true };
  }
  return { val: player.holeDetails?.[hNum]?.rawGross ?? null, isPending: false };
}

export function formatNineTotal(nineStats) {
  if (!nineStats || !nineStats.played || nineStats.played <= 0) return "—";
  return nineStats.played < 9 ? `${nineStats.rawGross}*` : String(nineStats.rawGross);
}

export function formatGrandTotal(player) {
  if (!player || !player.played || player.played <= 0 || player.rawGrossTotal == null) return "—";
  return player.played < 18 ? `${player.rawGrossTotal}*` : String(player.rawGrossTotal);
}

function buildHoleHeaderCell(hMeta, startHole, activeHole) {
  const hNum = hMeta.holeNumber;
  const isStart = hNum === startHole;
  const isActive = hNum === activeHole;

  const bgCls = isStart
    ? "bg-emerald-900 text-white border-emerald-700"
    : "bg-slate-900 text-white border-slate-800";
  const activeBorder = isActive ? "border-b-[3px] border-b-orange-500" : "";

  return `
    <div role="columnheader" class="h-8 px-0.5 border-x border-t flex flex-col items-center justify-center leading-none tabular-nums overflow-hidden ${bgCls} ${activeBorder}">
      ${isStart ? `<span class="text-[8px] font-black leading-none text-emerald-200 whitespace-nowrap tracking-tighter mb-0.5">🚩 XP</span>` : ""}
      <span class="text-[12px] font-black leading-none">${hNum}</span>
    </div>
  `;
}

function buildParCell(hMeta, startHole) {
  const cls =
    hMeta.holeNumber === startHole ? "bg-emerald-100 text-emerald-950" : "bg-slate-100 text-slate-800";
  return `<div class="h-6 border border-slate-200 flex items-center justify-center text-[11px] font-extrabold tabular-nums ${cls}">${hMeta.par}</div>`;
}

function buildPlayerScoreCell(app, flight, player, playerIdx, hMeta, activeHole) {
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

  const cellContent = hasVal
    ? `<span class="caddie-grid-score-box ${notation.cssClass}">${escapeHtml(val)}</span>`
    : `<span class="caddie-grid-score-box caddie-grid-empty-box" aria-label="Chưa nhập">—</span>`;

  return `
    <button type="button"
      data-action="scorecard-cell-click"
      data-hole="${hNum}"
      data-player-id="${escapeHtml(player.id)}"
      aria-label="Golfer ${playerIdx + 1} Hố ${hNum} Par ${hMeta.par}"
      class="relative w-full min-h-[48px] border border-slate-200 flex items-center justify-center transition active:scale-95 hover:bg-orange-100/60 touch-manipulation ${cellBg}">
      ${cellContent}
      ${isPending ? `<span class="absolute top-0.5 right-0.5 w-1.5 h-1.5 rounded-full bg-orange-500" title="Nháp đang chờ gửi"></span>` : ""}
    </button>
  `;
}

function buildNumberBadgeCell(player, idx) {
  const colorCls = getPlayerNumberColorClass(idx);
  return `
    <button type="button"
      data-action="show-player-name"
      data-player-id="${escapeHtml(player.id)}"
      data-player-index="${idx + 1}"
      aria-label="Xem tên golfer số ${idx + 1}"
      class="w-full min-h-[48px] border border-slate-200 bg-white hover:bg-slate-50 flex items-center justify-center touch-manipulation active:scale-95">
      <span class="w-[22px] h-[22px] rounded-md ${colorCls} text-xs font-black flex items-center justify-center tabular-nums leading-none shadow-xs">${idx + 1}</span>
    </button>
  `;
}

export const caddieScorecardGridMixin = {
  buildStrokeScorecardGridHTML(app, flight, course, lockState, settings = {}) {
    const s = flight.stats;
    const startHole = s.startHole;
    const activeHole = Number(app?.state?.caddieActiveHole) || s.nextHole || startHole;
    const frontHoles = course.frontNine.holes;
    const backHoles = course.backNine.holes;
    const fmtType = settings.formatType || "stroke_net";

    const activePlayers = (flight.players || []).filter((p) => !p.excluded);
    const targetPlayers = activePlayers.length > 0 ? activePlayers : flight.players || [];
    const totalMissingCells = course.holeNumbers.reduce((acc, hNum) => {
      let miss = 0;
      for (const p of targetPlayers) {
        const { val } = getCellValue(app, flight, p, hNum);
        if (val === null || val === undefined || Number(val) < 1) miss++;
      }
      return acc + miss;
    }, 0);

    const frontHeaderHtml = frontHoles.map((h) => buildHoleHeaderCell(h, startHole, activeHole)).join("");
    const backHeaderHtml = backHoles.map((h) => buildHoleHeaderCell(h, startHole, activeHole)).join("");

    const frontParHtml = frontHoles.map((h) => buildParCell(h, startHole)).join("");
    const backParHtml = backHoles.map((h) => buildParCell(h, startHole)).join("");

    const outRowsHtml = flight.players
      .map((p, idx) => {
        const frontCells = frontHoles.map((h) => buildPlayerScoreCell(app, flight, p, idx, h, activeHole)).join("");
        const outVal = formatNineTotal(p.outStats);
        return `
          ${buildNumberBadgeCell(p, idx)}
          ${frontCells}
          <div class="col-span-2 min-h-[48px] border border-slate-300 bg-emerald-50 flex items-center justify-center font-black text-sm tabular-nums text-emerald-950">
            ${escapeHtml(outVal)}
          </div>
        `;
      })
      .join("");

    const inRowsHtml = flight.players
      .map((p, idx) => {
        const backCells = backHoles.map((h) => buildPlayerScoreCell(app, flight, p, idx, h, activeHole)).join("");
        const inVal = formatNineTotal(p.inStats);
        const totVal = formatGrandTotal(p);
        const grossSub =
          p.played > 0
            ? fmtType === "stroke_stableford"
              ? `${p.stablefordTotal}đ`
              : p.grossToParText
            : "";
        return `
          ${buildNumberBadgeCell(p, idx)}
          ${backCells}
          <div class="min-h-[48px] border border-slate-300 bg-sky-50 flex items-center justify-center font-black text-sm tabular-nums text-sky-950">
            ${escapeHtml(inVal)}
          </div>
          <div class="min-h-[48px] border border-slate-700 bg-slate-900 text-white flex items-center justify-center font-black text-sm tabular-nums" title="${escapeHtml(grossSub)}">
            ${escapeHtml(totVal)}
          </div>
        `;
      })
      .join("");

    const landscapeHintBanner = s.isFinished
      ? `
        <div class="rounded-xl bg-emerald-50 border border-emerald-400 px-3 py-2 text-xs font-extrabold text-emerald-950 flex items-center gap-2">
          <span>✅</span>
          <span>Đủ 18 hố — <strong>xoay ngang điện thoại để chốt điểm với thẻ giấy</strong> ↻</span>
        </div>
      `
      : "";

    const finishedCheckBox = s.isFinished
      ? `
        <div class="rounded-2xl bg-emerald-50 border-2 border-emerald-500 p-3 space-y-2 shadow-sm">
          <div class="flex items-center gap-2 text-sm font-black text-emerald-950">
            <span>✅</span>
            <span>Đối chiếu thẻ điểm giấy trước khi khóa (${escapeHtml(flight.flightName)})</span>
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
            ${flight.players
              .map(
                (p, idx) => `
                  <div class="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl bg-white border border-emerald-200 text-xs sm:text-sm">
                    <span class="font-black text-slate-950 truncate">${getCircledNumber(idx)} ${escapeHtml(p.name)}</span>
                    <span class="font-black tabular-nums text-slate-900 shrink-0">
                      OUT ${escapeHtml(p.outStats?.rawGross ?? "—")} · IN ${escapeHtml(p.inStats?.rawGross ?? "—")} · <span class="text-emerald-800">G ${escapeHtml(p.rawGrossTotal ?? "—")}</span>
                    </span>
                  </div>
                `
              )
              .join("")}
          </div>
        </div>
      `
      : "";

    return `
      <div data-v2-scorecard-grid class="space-y-2 pb-6">
        <div class="rounded-2xl bg-white border border-slate-300 shadow-sm px-2.5 py-2 flex flex-wrap items-center justify-between gap-1.5">
          <div class="min-w-0">
            <div class="text-xs sm:text-sm font-black text-slate-950 truncate">
              📋 ${escapeHtml(course.name)} • OUT (${escapeHtml(course.frontNine.shortLabel)}) / IN (${escapeHtml(course.backNine.shortLabel)})
            </div>
            <div class="text-[11px] font-bold text-slate-600">
              🚩 Xuất phát: <strong>Hố ${startHole}</strong> • Chạm số để xem tên, chạm ô để nhập
            </div>
          </div>
          <div class="flex items-center gap-1.5 shrink-0">
            ${
              totalMissingCells > 0
                ? `<span class="px-2 py-0.5 rounded-full bg-amber-100 border border-amber-400 text-amber-950 text-[11px] font-black">Còn ${totalMissingCells} ô trống</span>`
                : `<span class="px-2 py-0.5 rounded-full bg-emerald-100 border border-emerald-400 text-emerald-950 text-[11px] font-black">✓ Đủ 18 hố</span>`
            }
            <button type="button" data-action="switch-v2-tab" data-tab="entry"
              class="min-h-[38px] px-2.5 py-1 rounded-xl bg-orange-600 hover:bg-orange-700 text-white text-xs font-black shadow-sm transition active:scale-95 touch-manipulation">
              ← Nhập điểm
            </button>
          </div>
        </div>

        ${landscapeHintBanner}

        <!-- Khối OUT (9 hố đầu + OUT) -->
        <div class="rounded-2xl bg-white border-2 border-slate-300 shadow-sm overflow-hidden">
          <div class="overflow-x-auto">
            <div class="caddie-grid-block min-w-[330px]" role="grid" aria-label="Bảng điểm 9 hố đầu">
              <div class="h-8 bg-slate-950 text-white border border-slate-700 flex items-center justify-center text-xs font-black">#</div>
              ${frontHeaderHtml}
              <div class="col-span-2 h-8 bg-emerald-800 text-white border border-emerald-700 flex flex-col items-center justify-center leading-none">
                <span class="text-[11px] font-black uppercase">OUT</span>
                <span class="text-[9px] font-bold text-emerald-200">${escapeHtml(course.frontNine.shortLabel)}</span>
              </div>

              <div class="h-6 bg-slate-200 text-slate-900 border border-slate-300 flex items-center justify-center text-[10px] font-black">Par</div>
              ${frontParHtml}
              <div class="col-span-2 h-6 bg-emerald-100 text-emerald-950 border border-slate-300 flex items-center justify-center text-xs font-black tabular-nums">${course.frontPar}</div>

              ${outRowsHtml}
            </div>
          </div>
        </div>

        <!-- Khối IN (9 hố sau + IN + TOT) -->
        <div class="rounded-2xl bg-white border-2 border-slate-300 shadow-sm overflow-hidden">
          <div class="overflow-x-auto">
            <div class="caddie-grid-block min-w-[330px]" role="grid" aria-label="Bảng điểm 9 hố sau">
              <div class="h-8 bg-slate-950 text-white border border-slate-700 flex items-center justify-center text-xs font-black">#</div>
              ${backHeaderHtml}
              <div class="h-8 bg-sky-800 text-white border border-sky-700 flex flex-col items-center justify-center leading-none">
                <span class="text-[11px] font-black uppercase">IN</span>
                <span class="text-[9px] font-bold text-sky-200">${escapeHtml(course.backNine.shortLabel)}</span>
              </div>
              <div class="h-8 bg-slate-950 text-amber-300 border border-slate-700 flex items-center justify-center text-[11px] font-black uppercase">TOT</div>

              <div class="h-6 bg-slate-200 text-slate-900 border border-slate-300 flex items-center justify-center text-[10px] font-black">Par</div>
              ${backParHtml}
              <div class="h-6 bg-sky-100 text-sky-950 border border-slate-300 flex items-center justify-center text-xs font-black tabular-nums">${course.backPar}</div>
              <div class="h-6 bg-slate-800 text-white border border-slate-700 flex items-center justify-center text-xs font-black tabular-nums">${course.totalPar}</div>

              ${inRowsHtml}
            </div>
          </div>
        </div>

        ${finishedCheckBox}

        <div class="rounded-xl bg-white border border-slate-200 px-2.5 py-1.5 flex flex-wrap items-center justify-center gap-x-2.5 gap-y-1 text-[11px] font-bold text-slate-800">
          <span class="inline-flex items-center gap-1"><span class="caddie-grid-legend-box caddie-sym-eagle">2</span> Eagle−</span>
          <span class="inline-flex items-center gap-1"><span class="caddie-grid-legend-box caddie-sym-birdie">3</span> Birdie</span>
          <span class="inline-flex items-center gap-1"><span class="caddie-grid-legend-box caddie-sym-par">4</span> Par</span>
          <span class="inline-flex items-center gap-1"><span class="caddie-grid-legend-box caddie-sym-bogey">5</span> Bogey</span>
          <span class="inline-flex items-center gap-1"><span class="caddie-grid-legend-box caddie-sym-double">6</span> Double+</span>
          <span class="inline-flex items-center gap-1"><span class="caddie-grid-legend-box caddie-grid-empty-box">—</span> Ô trống</span>
        </div>
      </div>
    `;
  },

  renderStrokeScorecardGrid(app, flight, course, lockState, settings) {
    const html = this.buildStrokeScorecardGridHTML(app, flight, course, lockState, settings);
    setElHtml("caddie-holes-list", html);
  }
};
