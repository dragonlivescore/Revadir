/**
 * ============================================================================
 * CADDIE UI — CHẾ ĐỘ NHẬP RIÊNG TỪNG GOLFER (1–2 NGƯỜI / CADDIE)
 * ============================================================================
 * - Dùng chung mã PIN Flight, mỗi caddie chọn 1 người (mặc định) hoặc tối đa 2 người
 *   (khi cần nhập hộ đồng nghiệp), chuyển qua lại 1 chạm ngay trên header.
 * - Hiển thị trọn 18 hố dạng 2 khối ngang OUT (1–9) & IN (10–18) cố định theo cụm sân,
 *   kèm cả điểm thực (Gross) lẫn Over từng hố + tổng OUT / IN / TOT để đối chiếu thẻ giấy.
 * - Không khóa mềm từng hố: chạm trực tiếp vào ô hố trên thẻ để sửa ngay (1–2 chạm),
 *   kết hợp Toast Hoàn tác (Undo) và Pocket Guard chống chạm túi.
 */

import { StrokePlayEngine } from "../../engines/stroke-play-engine.js";
import { DataService } from "../../services/data-service.js";
import { escapeHtml, isActiveInputInside } from "../../utils/dom.js";
import { setElText, setElHtml, toggleElHidden } from "./status.js";
import { getScoreNotation, findMissingHolesBefore } from "./score-guards.js";
import {
  getCellValue,
  getCircledNumber,
  getPlayerNumberColorClass
} from "./scorecard-grid.js";
import {
  canUseDomBottomSheet,
  hideMissingHolesBanner,
  showMissingHolesBanner
} from "./bottom-sheet.js";
import { LandscapeScorecard } from "./landscape-scorecard.js";
import { PocketGuard } from "./pocket-guard.js";

export const MAX_CLAIMED_PLAYERS = 2;

export function formatHoleOver(strokes, par) {
  if (strokes === null || strokes === undefined || strokes === "") return "";
  const s = Number(strokes);
  const p = Number(par);
  if (!Number.isFinite(s) || s < 1 || !Number.isFinite(p) || p < 1) return "";
  const diff = s - p;
  if (diff === 0) return "E";
  return diff > 0 ? `+${diff}` : String(diff);
}

export function formatTotalOver(over, played) {
  if (!played || played <= 0 || over === null || over === undefined || !Number.isFinite(Number(over))) {
    return "";
  }
  const n = Number(over);
  if (n === 0) return "E";
  return n > 0 ? `+${n}` : String(n);
}

export function getOverColorClass(diff) {
  if (diff === null || diff === undefined || !Number.isFinite(Number(diff))) return "text-slate-400";
  const d = Number(diff);
  if (d <= -2) return "text-orange-700 font-black";
  if (d === -1) return "text-rose-600 font-black";
  if (d === 0) return "text-slate-600 font-bold";
  if (d === 1) return "text-sky-700 font-extrabold";
  return "text-indigo-950 font-black";
}

export function normalizeClaimedPlayerIds(flight, rawIds = []) {
  const validIds = new Set((flight?.players || []).map((p) => p.id));
  const out = [];
  for (const id of Array.isArray(rawIds) ? rawIds : []) {
    if (typeof id === "string" && validIds.has(id) && !out.includes(id)) {
      out.push(id);
      if (out.length >= MAX_CLAIMED_PLAYERS) break;
    }
  }
  return out;
}

export function computeSinglePlayerStats(app, flight, player, course) {
  let frontPlayed = 0;
  let frontGross = 0;
  let frontParPlayed = 0;
  let backPlayed = 0;
  let backGross = 0;
  let backParPlayed = 0;

  for (const h of course.frontNine.holes) {
    const { val } = getCellValue(app, flight, player, h.holeNumber);
    const num = val !== null && val !== undefined ? Number(val) : NaN;
    if (Number.isFinite(num) && num >= 1) {
      frontPlayed++;
      frontGross += num;
      frontParPlayed += h.par;
    }
  }
  for (const h of course.backNine.holes) {
    const { val } = getCellValue(app, flight, player, h.holeNumber);
    const num = val !== null && val !== undefined ? Number(val) : NaN;
    if (Number.isFinite(num) && num >= 1) {
      backPlayed++;
      backGross += num;
      backParPlayed += h.par;
    }
  }

  const totalPlayed = frontPlayed + backPlayed;
  const totalGross = frontGross + backGross;
  const totalParPlayed = frontParPlayed + backParPlayed;

  return {
    front: {
      played: frontPlayed,
      gross: frontPlayed > 0 ? frontGross : null,
      over: frontPlayed > 0 ? frontGross - frontParPlayed : null
    },
    back: {
      played: backPlayed,
      gross: backPlayed > 0 ? backGross : null,
      over: backPlayed > 0 ? backGross - backParPlayed : null
    },
    total: {
      played: totalPlayed,
      gross: totalPlayed > 0 ? totalGross : null,
      over: totalPlayed > 0 ? totalGross - totalParPlayed : null,
      isFinished: totalPlayed === 18
    }
  };
}

/**
 * Tìm hố chưa có điểm kế tiếp cho RIÊNG 1 golfer theo vòng tròn từ `startHole` (`flight.stats.order`).
 * Nếu tất cả 18 hố của golfer này đã có điểm, trả về `null`.
 */
export function findNextUnscoredHoleForPlayer(app, flight, player, afterHole = null) {
  if (!flight || !player) return null;
  const order = Array.isArray(flight.stats?.order) ? flight.stats.order : [];
  if (order.length === 0) return null;

  const isUnscored = (hNum) => {
    const { val } = getCellValue(app, flight, player, hNum);
    return val === null || val === undefined || Number(val) < 1;
  };

  if (afterHole !== null && afterHole !== undefined) {
    const startIdx = order.indexOf(Number(afterHole));
    if (startIdx >= 0) {
      for (let i = startIdx + 1; i < order.length; i++) {
        if (isUnscored(order[i])) return order[i];
      }
      for (let i = 0; i < startIdx; i++) {
        if (isUnscored(order[i])) return order[i];
      }
      return null;
    }
  }

  for (const hNum of order) {
    if (isUnscored(hNum)) return hNum;
  }
  return null;
}

function getShortDisplayName(fullName, maxWords = 2) {
  const parts = String(fullName || "").trim().split(/\s+/).filter(Boolean);
  if (parts.length <= maxWords) return parts.join(" ") || "Golfer";
  return parts.slice(-maxWords).join(" ");
}

function buildSingleBlockHTML(app, flight, player, holes, startHole, activeHole, summaryCol) {
  const headersHtml = holes
    .map((h) => {
      const hNum = h.holeNumber;
      const isStart = hNum === startHole;
      const isActive = hNum === activeHole;
      const cls = isActive
        ? "bg-orange-500 text-white border-orange-600"
        : isStart
          ? "bg-emerald-900 text-white border-emerald-700"
          : "bg-slate-900 text-white border-slate-800";
      return `
        <div role="columnheader" class="h-6 px-0.5 border-x border-t flex flex-col items-center justify-center leading-none tabular-nums overflow-hidden ${cls}">
          ${isStart ? `<span class="text-[7px] font-black leading-none ${isActive ? "text-amber-100" : "text-emerald-200"} whitespace-nowrap tracking-tighter">🚩XP</span>` : ""}
          <span class="text-[11px] font-black leading-none">${hNum}</span>
        </div>
      `;
    })
    .join("");

  const parsHtml = holes
    .map((h) => {
      const isActive = h.holeNumber === activeHole;
      const isStart = h.holeNumber === startHole;
      const cls = isActive
        ? "bg-orange-100 text-orange-950 font-black"
        : isStart
          ? "bg-emerald-100 text-emerald-950 font-extrabold"
          : "bg-slate-100 text-slate-700 font-bold";
      return `<div class="h-[18px] border border-slate-200 flex items-center justify-center text-[10px] tabular-nums ${cls}">${h.par}</div>`;
    })
    .join("");

  const scoreCellsHtml = holes
    .map((h) => {
      const hNum = h.holeNumber;
      const { val, isPending } = getCellValue(app, flight, player, hNum);
      const hasVal = val !== null && val !== undefined && Number(val) >= 1;
      const notation = getScoreNotation(hasVal ? val : null, h.par);
      const overText = hasVal ? formatHoleOver(val, h.par) : "·";
      const overCls = hasVal ? getOverColorClass(Number(val) - h.par) : "text-slate-300";
      const isActive = hNum === activeHole;

      const cellBg = isActive
        ? "bg-orange-50 ring-2 ring-inset ring-orange-500 z-10"
        : !hasVal
          ? "bg-amber-50/70"
          : "bg-white";

      const scoreInner = hasVal
        ? `<span class="caddie-sp-score-box ${notation.cssClass}">${escapeHtml(val)}</span>`
        : `<span class="caddie-sp-score-box caddie-grid-empty-box" aria-label="Chưa nhập">—</span>`;

      return `
        <button type="button"
          data-action="sp-select-hole"
          data-hole="${hNum}"
          aria-label="Hố ${hNum} Par ${h.par}${hasVal ? ` Điểm ${val} (${overText})` : " Chưa nhập"}"
          class="relative w-full min-h-[50px] py-1 border border-slate-200 flex flex-col items-center justify-center gap-0.5 transition active:scale-95 touch-manipulation ${cellBg}">
          ${scoreInner}
          <span class="text-[10px] leading-none tabular-nums ${overCls}">${escapeHtml(overText)}</span>
          ${isPending ? `<span class="absolute top-0.5 right-0.5 w-1.5 h-1.5 rounded-full bg-orange-500" title="Đang lưu"></span>` : ""}
        </button>
      `;
    })
    .join("");

  const hasTotCol = Boolean(summaryCol.tot);
  const blockCls = hasTotCol ? "caddie-sp-grid-in" : "caddie-sp-grid-out";

  return `
    <div class="${blockCls} bg-white border border-slate-300 rounded-xl overflow-hidden shadow-xs">
      <div class="h-6 bg-slate-950 text-white border border-slate-700 flex items-center justify-center text-[10px] font-black">Hố</div>
      ${headersHtml}
      <div class="h-6 ${summaryCol.headerCls} border flex items-center justify-center text-[10px] font-black uppercase">${escapeHtml(summaryCol.label)}</div>
      ${
        hasTotCol
          ? `<div class="h-6 bg-slate-950 text-amber-300 border border-slate-700 flex items-center justify-center text-[10px] font-black uppercase">TOT</div>`
          : ""
      }

      <div class="h-[18px] bg-slate-200 text-slate-800 border border-slate-300 flex items-center justify-center text-[9px] font-black">Par</div>
      ${parsHtml}
      <div class="h-[18px] ${summaryCol.parCls} border border-slate-300 flex items-center justify-center text-[10px] font-black tabular-nums">${summaryCol.par}</div>
      ${
        hasTotCol
          ? `<div class="h-[18px] bg-slate-800 text-white border border-slate-700 flex items-center justify-center text-[10px] font-black tabular-nums">${summaryCol.tot.par}</div>`
          : ""
      }

      <div class="min-h-[50px] bg-slate-50 border border-slate-200 flex flex-col items-center justify-center leading-tight text-[9px] font-black text-slate-600 px-0.5">
        <span>Gậy</span>
        <span class="text-[8px] font-bold text-slate-400">±Par</span>
      </div>
      ${scoreCellsHtml}
      <div class="min-h-[50px] border border-slate-300 ${summaryCol.valBgCls} flex flex-col items-center justify-center leading-tight tabular-nums px-0.5">
        <span class="text-[13px] font-black ${summaryCol.valTextCls}">${escapeHtml(summaryCol.grossText)}</span>
        <span class="text-[10px] font-extrabold ${summaryCol.overCls}">${escapeHtml(summaryCol.overText || "—")}</span>
      </div>
      ${
        hasTotCol
          ? `
            <div class="min-h-[50px] border border-slate-700 bg-slate-900 text-white flex flex-col items-center justify-center leading-tight tabular-nums px-0.5">
              <span class="text-[13px] font-black text-white">${escapeHtml(summaryCol.tot.grossText)}</span>
              <span class="text-[10px] font-black text-amber-300">${escapeHtml(summaryCol.tot.overText || "—")}</span>
            </div>
          `
          : ""
      }
    </div>
  `;
}

export function buildSinglePlayerScorecardHTML(app, flight, player, playerIdx, course, activeHole, lockState, settings = {}) {
  const s = flight.stats;
  const startHole = s.startHole;
  const stats = computeSinglePlayerStats(app, flight, player, course);
  const nextUnscored = findNextUnscoredHoleForPlayer(app, flight, player, activeHole);
  const isEditingOtherHole = nextUnscored !== null && nextUnscored !== activeHole;
  const showStartPicker = Boolean(app?.state?.caddieStartHolePickerOpen) && !lockState?.isLocked;

  const frontGrossText =
    stats.front.gross !== null ? (stats.front.played < 9 ? `${stats.front.gross}*` : String(stats.front.gross)) : "—";
  const backGrossText =
    stats.back.gross !== null ? (stats.back.played < 9 ? `${stats.back.gross}*` : String(stats.back.gross)) : "—";
  const totGrossText =
    stats.total.gross !== null ? (stats.total.played < 18 ? `${stats.total.gross}*` : String(stats.total.gross)) : "—";

  const frontOverText = formatTotalOver(stats.front.over, stats.front.played);
  const backOverText = formatTotalOver(stats.back.over, stats.back.played);
  const totOverText = formatTotalOver(stats.total.over, stats.total.played);

  const outBlockHtml = buildSingleBlockHTML(app, flight, player, course.frontNine.holes, startHole, activeHole, {
    label: "OUT",
    par: course.frontPar,
    headerCls: "bg-emerald-800 text-white border-emerald-700",
    parCls: "bg-emerald-100 text-emerald-950",
    valBgCls: "bg-emerald-50",
    valTextCls: "text-emerald-950",
    grossText: frontGrossText,
    overText: frontOverText,
    overCls: getOverColorClass(stats.front.over)
  });

  const inBlockHtml = buildSingleBlockHTML(app, flight, player, course.backNine.holes, startHole, activeHole, {
    label: "IN",
    par: course.backPar,
    headerCls: "bg-sky-800 text-white border-sky-700",
    parCls: "bg-sky-100 text-sky-950",
    valBgCls: "bg-sky-50",
    valTextCls: "text-sky-950",
    grossText: backGrossText,
    overText: backOverText,
    overCls: getOverColorClass(stats.back.over),
    tot: {
      par: course.totalPar,
      grossText: totGrossText,
      overText: totOverText
    }
  });

  const startHoleSelectHtml = showStartPicker
    ? `
      <div class="rounded-xl bg-emerald-50 border border-emerald-300 px-2.5 py-1.5 flex items-center justify-between gap-2 text-xs">
        <span class="font-extrabold text-emerald-950">🚩 Chọn Hố xuất phát (hiển thị Livescore):</span>
        <select data-change-action="change-start-hole"
          class="px-2 py-1 rounded-lg bg-white text-slate-950 border border-emerald-400 text-base sm:text-xs font-black outline-none">
          ${course.holeNumbers
            .map((hNum) => `<option value="${hNum}" ${hNum === startHole ? "selected" : ""}>Hố ${hNum}</option>`)
            .join("")}
        </select>
      </div>
    `
    : "";

  const fmtType = settings.formatType || "stroke_net";
  const netOrStbBadge =
    stats.total.played > 0 && fmtType === "stroke_stableford"
      ? `<span class="px-1.5 py-0.5 rounded-md bg-amber-100 text-amber-950 font-black">Stb ${player.stablefordTotal}đ</span>`
      : `<span class="px-1.5 py-0.5 rounded-md bg-slate-200 text-slate-800 font-extrabold">HDC ${escapeHtml(player.inputHdc)}</span>`;

  const finishedBannerHtml = stats.total.isFinished
    ? `
      <div class="rounded-xl bg-emerald-50 border border-emerald-400 px-2.5 py-1.5 text-[11px] font-extrabold text-emerald-950 flex items-center justify-between gap-2">
        <span>✅ Đủ 18 hố · Tổng <strong>${totGrossText} (${totOverText || "E"})</strong> — xoay ngang để đối chiếu thẻ giấy ↻</span>
      </div>
    `
    : "";

  return `
    <div data-sp-entry-shell class="caddie-v2-entry-wrap space-y-1.5">
      <!-- Dòng tổng hợp gọn (XP + HDC + Tiến độ + Nút về hố đang đánh) -->
      <div class="flex items-center justify-between gap-1.5 px-0.5 text-[11px] flex-wrap">
        <div class="flex items-center gap-1.5 min-w-0">
          ${
            !lockState?.isLocked
              ? `<button type="button" data-action="sp-toggle-start-picker"
                  class="px-2 py-1 rounded-lg bg-emerald-100 hover:bg-emerald-200 text-emerald-950 border border-emerald-300 font-black whitespace-nowrap active:scale-95 transition touch-manipulation">
                  🚩 XP Hố ${startHole} ${showStartPicker ? "▴" : "▾"}
                </button>`
              : `<span class="px-2 py-1 rounded-lg bg-emerald-50 text-emerald-900 border border-emerald-200 font-black whitespace-nowrap">🚩 XP Hố ${startHole}</span>`
          }
          ${netOrStbBadge}
        </div>
        <div class="flex items-center gap-1.5 shrink-0">
          ${
            isEditingOtherHole
              ? `<button type="button" data-action="sp-jump-next-unscored"
                  class="px-2 py-1 rounded-lg bg-orange-500 hover:bg-orange-400 text-white font-black whitespace-nowrap shadow-xs active:scale-95 transition touch-manipulation">
                  ↩ Hố ${nextUnscored}
                </button>`
              : ""
          }
          <span class="px-2 py-1 rounded-lg ${
            stats.total.isFinished
              ? "bg-emerald-600 text-white"
              : "bg-slate-900 text-white"
          } font-black tabular-nums whitespace-nowrap">
            ${stats.total.played}/18${stats.total.gross !== null ? ` · ${totGrossText} (${totOverText || "E"})` : ""}
          </span>
        </div>
      </div>

      ${startHoleSelectHtml}
      ${finishedBannerHtml}

      <!-- Khối 1: 9 hố OUT (1-9) -->
      ${outBlockHtml}

      <!-- Khối 2: 9 hố IN (10-18) + TOT -->
      ${inBlockHtml}
    </div>
  `;
}

export function buildPlayerPickerHTML(app, flight, selectedIds, course) {
  const selectedSet = new Set(selectedIds);
  const canConfirm = selectedIds.length >= 1;
  const savedBefore = normalizeClaimedPlayerIds(flight, app?.state?.caddieClaimedPlayerIds || []);

  const cardsHtml = (flight.players || [])
    .map((p, idx) => {
      const checked = selectedSet.has(p.id);
      const badgeColor = getPlayerNumberColorClass(idx);
      const st = computeSinglePlayerStats(app, flight, p, course);
      const overText = formatTotalOver(st.total.over, st.total.played);
      const progressBadge =
        st.total.played > 0
          ? `<span class="px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-900 border border-emerald-300 text-[11px] font-extrabold tabular-nums">Đã nhập ${st.total.played}/18 · ${st.total.gross} (${overText || "E"})</span>`
          : `<span class="px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 border border-slate-200 text-[11px] font-bold">Chưa nhập điểm</span>`;

      return `
        <button type="button"
          data-action="sp-toggle-pick-player"
          data-player-id="${escapeHtml(p.id)}"
          class="w-full min-h-[64px] rounded-2xl border-2 px-3 py-2.5 text-left flex items-center justify-between gap-2.5 transition active:scale-[0.99] touch-manipulation ${
            checked
              ? "border-orange-500 bg-orange-50 shadow-sm"
              : "border-slate-200 bg-white hover:border-slate-300"
          }">
          <div class="flex items-center gap-2.5 min-w-0 flex-1">
            <span class="w-8 h-8 rounded-xl ${badgeColor} text-sm font-black flex items-center justify-center shrink-0 tabular-nums shadow-xs">${idx + 1}</span>
            <div class="min-w-0 flex-1">
              <div class="text-[15px] font-black text-slate-950 leading-tight truncate">${escapeHtml(p.name)}</div>
              <div class="flex items-center gap-1.5 flex-wrap mt-1">
                <span class="text-xs font-bold text-slate-600 tabular-nums">HDC ${escapeHtml(p.inputHdc)}</span>
                ${progressBadge}
              </div>
            </div>
          </div>
          <span class="w-7 h-7 rounded-full border-2 flex items-center justify-center text-sm font-black shrink-0 ${
            checked
              ? "bg-orange-500 border-orange-600 text-white"
              : "bg-white border-slate-300 text-transparent"
          }">✓</span>
        </button>
      `;
    })
    .join("");

  const confirmText =
    selectedIds.length === 0
      ? "Chọn ít nhất 1 Golfer để bắt đầu"
      : selectedIds.length === 1
        ? `✓ Bắt đầu nhập cho ${getShortDisplayName(
            (flight.players || []).find((p) => p.id === selectedIds[0])?.name || ""
          )}`
        : `✓ Bắt đầu nhập (2 Golfer — chuyển nhanh 1 chạm)`;

  return `
    <div class="space-y-3 pb-8">
      <div class="rounded-2xl bg-white border border-slate-200 p-3.5 shadow-sm space-y-2.5">
        <div>
          <h2 class="text-base font-black text-slate-950">👤 Chọn Golfer bạn phụ trách</h2>
          <p class="text-xs font-medium text-slate-600 mt-0.5">
            Mỗi caddie chọn <strong>1 golfer</strong> của mình (hoặc chọn <strong>tối đa 2 người</strong> nếu nhập hộ đồng nghiệp).
          </p>
        </div>

        <div class="space-y-2">
          ${cardsHtml}
        </div>

        <div class="pt-1 flex items-center gap-2">
          ${
            savedBefore.length > 0
              ? `<button type="button" data-action="sp-cancel-picker"
                  class="min-h-[48px] px-4 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-300 text-sm font-black transition active:scale-95 touch-manipulation">
                  Quay lại
                </button>`
              : ""
          }
          <button type="button" data-action="sp-confirm-picker" ${canConfirm ? "" : "disabled"}
            class="min-h-[48px] flex-1 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-300 disabled:text-slate-500 text-white text-sm sm:text-base font-black shadow-md transition active:scale-[0.99] touch-manipulation">
            ${escapeHtml(confirmText)}
          </button>
        </div>
      </div>

      <p class="text-[11px] font-semibold text-slate-500 text-center px-2">
        💡 Dùng chung mã PIN ${escapeHtml(flight.flightName)} — điểm của từng golfer được lưu riêng biệt, không ghi đè lẫn nhau.
      </p>
    </div>
  `;
}

export const caddieSinglePlayerMixin = {
  getSinglePlayerNextHole(app, flight, playerId = null) {
    if (!flight) return null;
    const claimed = normalizeClaimedPlayerIds(flight, app?.state?.caddieClaimedPlayerIds || []);
    const targetId =
      (playerId && claimed.includes(playerId) ? playerId : null) ||
      (app?.state?.caddieActivePlayerId && claimed.includes(app.state.caddieActivePlayerId)
        ? app.state.caddieActivePlayerId
        : null) ||
      claimed[0] ||
      (flight.players || [])[0]?.id;
    const player = (flight.players || []).find((p) => p.id === targetId);
    if (!player) return flight.stats?.startHole || 1;
    return findNextUnscoredHoleForPlayer(app, flight, player) || flight.stats?.startHole || 1;
  },

  onSinglePlayerStrokeCommitted(app, flight, holeNum, playerId, strokesOrNull, meta = {}) {
    const hNum = Number(holeNum);
    app.state.caddieTenPlusOpen = false;
    const player = (flight.players || []).find((p) => p.id === playerId);
    if (!player) return;

    const wasEdit = meta && meta.prevVal !== null && meta.prevVal !== undefined && Number(meta.prevVal) >= 1;
    const isNewScore = !wasEdit && strokesOrNull !== null && strokesOrNull !== undefined && Number(strokesOrNull) >= 1;

    if (isNewScore) {
      // Cảnh báo sót hố đứng trước chỉ tính cho RIÊNG golfer này
      if (canUseDomBottomSheet()) {
        const missingItems = findMissingHolesBefore(
          flight,
          hNum,
          app.state.caddiePendingDrafts?.[flight.id] || null,
          [player.id]
        );
        if (missingItems.length > 0) {
          showMissingHolesBanner({
            missingItems,
            flight,
            onJumpToHole: (missingHole, firstPlayerId) => {
              app.jumpToCaddieHole(missingHole, true, { playerId: firstPlayerId });
            }
          });
        } else {
          hideMissingHolesBanner();
        }
      }

      // Nhập điểm mới -> tự nhảy sang hố chưa nhập kế tiếp theo vòng tròn Shotgun của riêng golfer này
      const nextHole = findNextUnscoredHoleForPlayer(app, flight, player, hNum);
      app.state.caddieActiveHole = nextHole || hNum;
    } else {
      // Sửa điểm cũ hoặc Xóa điểm -> giữ nguyên hố đang sửa để tránh chạm nhầm sang hố kế tiếp
      app.state.caddieActiveHole = hNum;
    }
  },

  _handleSinglePlayerAction(app, action, el) {
    const flight = app.state?.evaluation?.evaluatedFlights?.find((f) => f.id === app.state.activeCaddieFlightId);
    if (!flight) return false;
    const s = flight.stats;
    const course = s.courseData;

    switch (action) {
      case "sp-toggle-pick-player": {
        const pid = el.dataset.playerId;
        if (!pid) return true;
        const draft = normalizeClaimedPlayerIds(
          flight,
          Array.isArray(app.state._spPickerDraftIds)
            ? app.state._spPickerDraftIds
            : app.state.caddieClaimedPlayerIds || []
        );
        const idx = draft.indexOf(pid);
        if (idx >= 0) {
          draft.splice(idx, 1);
        } else {
          if (draft.length >= MAX_CLAIMED_PLAYERS) {
            app.showToast?.(`Tối đa chọn ${MAX_CLAIMED_PLAYERS} golfer — bỏ chọn 1 người trước để đổi`);
            return true;
          }
          draft.push(pid);
        }
        app.state._spPickerDraftIds = draft;
        this.render(app);
        return true;
      }
      case "sp-confirm-picker": {
        const draft = normalizeClaimedPlayerIds(
          flight,
          Array.isArray(app.state._spPickerDraftIds)
            ? app.state._spPickerDraftIds
            : app.state.caddieClaimedPlayerIds || []
        );
        if (draft.length === 0) {
          app.showToast?.("Vui lòng chọn ít nhất 1 Golfer!");
          return true;
        }
        app.state.caddieClaimedPlayerIds = draft;
        app.state._spPickerDraftIds = null;
        app.state.caddiePlayerPickerOpen = false;
        app.state.caddieSingleSubView = "entry";
        app.state.caddieStartHolePickerOpen = false;
        app._saveCaddieClaimedPlayers?.(flight.id, draft);

        if (!draft.includes(app.state.caddieActivePlayerId)) {
          app.state.caddieActivePlayerId = draft[0];
        }
        const activePlayer = flight.players.find((p) => p.id === app.state.caddieActivePlayerId) || flight.players[0];
        if (activePlayer) {
          app.state.caddieActiveHole =
            findNextUnscoredHoleForPlayer(app, flight, activePlayer) || s.startHole || course.defaultStartHole;
        }
        this.render(app);
        PocketGuard.refreshOverlay?.();
        return true;
      }
      case "sp-cancel-picker": {
        app.state._spPickerDraftIds = null;
        app.state.caddiePlayerPickerOpen = false;
        this.render(app);
        return true;
      }
      case "sp-open-picker": {
        app.state._spPickerDraftIds = normalizeClaimedPlayerIds(flight, app.state.caddieClaimedPlayerIds || []);
        app.state.caddiePlayerPickerOpen = true;
        app.state.caddieStartHolePickerOpen = false;
        this.render(app);
        return true;
      }
      case "sp-swap-player": {
        const pid = el.dataset.playerId;
        const claimed = normalizeClaimedPlayerIds(flight, app.state.caddieClaimedPlayerIds || []);
        if (!pid || !claimed.includes(pid)) return true;
        if (app.state.caddieActivePlayerId !== pid) {
          app.state.caddieActivePlayerId = pid;
          app.state.caddieSingleSubView = "entry";
          app.state.caddieTenPlusOpen = false;
          // Giữ nguyên hố hiện tại nếu 2 khách cùng đang ở hố này; nếu chưa có activeHole mới tự tìm
          if (!app.state.caddieActiveHole) {
            const p = flight.players.find((x) => x.id === pid);
            app.state.caddieActiveHole =
              findNextUnscoredHoleForPlayer(app, flight, p) || s.startHole || course.defaultStartHole;
          }
          this.render(app);
        }
        return true;
      }
      case "sp-toggle-flight-view": {
        app.state.caddieSingleSubView = app.state.caddieSingleSubView === "flight" ? "entry" : "flight";
        app.state.caddieStartHolePickerOpen = false;
        app.state.caddieTenPlusOpen = false;
        this.render(app);
        return true;
      }
      case "sp-toggle-start-picker": {
        app.state.caddieStartHolePickerOpen = !app.state.caddieStartHolePickerOpen;
        this.render(app);
        return true;
      }
      case "sp-select-hole": {
        const hNum = Number(el.dataset.hole);
        if (!Number.isFinite(hNum)) return true;
        app.state.caddieActiveHole = hNum;
        app.state.caddieTenPlusOpen = false;
        app.state.caddieStartHolePickerOpen = false;
        this.render(app);
        PocketGuard.refreshOverlay?.();
        return true;
      }
      case "sp-prev-hole": {
        const cur = Number(app.state.caddieActiveHole) || s.startHole || course.defaultStartHole;
        const idx = course.holeNumbers.indexOf(cur);
        if (idx > 0) {
          app.state.caddieActiveHole = course.holeNumbers[idx - 1];
          app.state.caddieTenPlusOpen = false;
          this.render(app);
        }
        return true;
      }
      case "sp-next-hole": {
        const cur = Number(app.state.caddieActiveHole) || s.startHole || course.defaultStartHole;
        const idx = course.holeNumbers.indexOf(cur);
        if (idx >= 0 && idx < course.holeNumbers.length - 1) {
          app.state.caddieActiveHole = course.holeNumbers[idx + 1];
          app.state.caddieTenPlusOpen = false;
          this.render(app);
        }
        return true;
      }
      case "sp-jump-next-unscored": {
        const claimed = normalizeClaimedPlayerIds(flight, app.state.caddieClaimedPlayerIds || []);
        const pid = claimed.includes(app.state.caddieActivePlayerId) ? app.state.caddieActivePlayerId : claimed[0];
        const player = flight.players.find((p) => p.id === pid);
        if (player) {
          const nextH = findNextUnscoredHoleForPlayer(app, flight, player, app.state.caddieActiveHole);
          if (nextH) {
            app.state.caddieActiveHole = nextH;
            app.state.caddieTenPlusOpen = false;
            this.render(app);
          }
        }
        return true;
      }
      case "sp-flight-cell-click": {
        const targetHole = Number(el.dataset.hole);
        const pid = el.dataset.playerId || null;
        const claimed = normalizeClaimedPlayerIds(flight, app.state.caddieClaimedPlayerIds || []);
        if (!Number.isFinite(targetHole)) return true;
        if (pid && claimed.includes(pid)) {
          app.state.caddieActivePlayerId = pid;
          app.state.caddieActiveHole = targetHole;
          app.state.caddieSingleSubView = "entry";
          this.render(app);
        } else {
          app.showToast?.("Golfer này không nằm trong danh sách bạn phụ trách — bấm ⇄ Đổi người nếu cần nhập hộ");
        }
        return true;
      }
      default:
        return false;
    }
  },

  renderStrokeSinglePlayerView(app) {
    const ev = app.state.evaluation;
    const { settings } = app.state.tournament;
    const flight = ev.evaluatedFlights.find((f) => f.id === app.state.activeCaddieFlightId);
    if (!flight) return;

    this._ensureV2EventDelegation(app);
    if (typeof document !== "undefined") {
      const viewEl = document.getElementById("view-caddie");
      viewEl?.classList?.add("caddie-v2-active");
      document.body?.classList?.add("caddie-v2-active");
    }

    const s = flight.stats;
    const course = s.courseData;
    const lockState = StrokePlayEngine.getFlightLockState(flight, s, settings, DataService.nowServer());

    // Chuẩn hóa danh sách golfer đã chọn (1–2 người)
    let claimed = normalizeClaimedPlayerIds(flight, app.state.caddieClaimedPlayerIds || []);
    if (claimed.length === 0 && (flight.players || []).length === 1) {
      claimed = [flight.players[0].id];
      app.state.caddieClaimedPlayerIds = claimed;
    }
    const isPickerOpen = Boolean(app.state.caddiePlayerPickerOpen) || claimed.length === 0;

    setElText("caddie-match-label", `${flight.flightName} • ${course.name}`);
    this._renderLockBanner(app, flight.id, flight.flightName, lockState);
    app.syncCaddieCountdownTimer(flight, s, settings);

    toggleElHidden("caddie-dormie-banner", true);
    toggleElHidden("caddie-v1-filter-bar", true);
    toggleElHidden("btn-jump-next-hole", true);
    toggleElHidden("caddie-finished-banner", true);

    // Kiểm tra tiến độ riêng của tập golfer caddie này phụ trách cho PocketGuard
    const claimedPlayers = claimed
      .map((id) => flight.players.find((p) => p.id === id))
      .filter(Boolean);
    const allClaimedFinished =
      claimedPlayers.length > 0 &&
      claimedPlayers.every((p) => computeSinglePlayerStats(app, flight, p, course).total.isFinished);

    // Tắt tự khóa idle khi đã xong 18 hố (hoặc đang chọn golfer), nhưng luôn giữ nút khóa tay 🔒 khi chưa khóa cứng
    PocketGuard.setDisabledForFinished(Boolean(allClaimedFinished || isPickerOpen));
    toggleElHidden("btn-caddie-pocket-lock", Boolean(lockState.isLocked || isPickerOpen));

    const hideDock = () => {
      if (typeof document === "undefined") return;
      const dock = document.getElementById("caddie-v2-keypad-dock");
      if (dock) dock.classList.add("hidden");
      const viewEl = document.getElementById("view-caddie");
      viewEl?.style?.setProperty?.("--caddie-dock-h", "0px");
      document.documentElement?.style?.setProperty?.("--caddie-dock-h", "0px");
    };

    // 1. Màn hình chọn 1–2 Golfer phụ trách
    if (isPickerOpen) {
      const draftIds = Array.isArray(app.state._spPickerDraftIds)
        ? normalizeClaimedPlayerIds(flight, app.state._spPickerDraftIds)
        : claimed;
      setElHtml(
        "caddie-header-stroke-box",
        `
          <div class="flex items-center justify-between gap-2 text-xs">
            <span class="font-extrabold text-amber-200 truncate">👤 Chọn 1–2 Golfer bạn phụ trách</span>
            <span class="px-2 py-0.5 rounded-md bg-white/10 text-slate-200 font-black tabular-nums shrink-0">${flight.players.length} khách</span>
          </div>
        `
      );
      hideDock();
      setElHtml("caddie-holes-list", buildPlayerPickerHTML(app, flight, draftIds, course));
      LandscapeScorecard.sync(app);
      return;
    }

    // Bảo đảm activePlayerId nằm trong claimed
    if (!claimed.includes(app.state.caddieActivePlayerId)) {
      app.state.caddieActivePlayerId = claimed[0];
    }
    const activePlayerId = app.state.caddieActivePlayerId;
    const activePlayerIdx = Math.max(
      0,
      flight.players.findIndex((p) => p.id === activePlayerId)
    );
    const activePlayer = flight.players[activePlayerIdx] || flight.players[0];

    // Khởi tạo activeHole theo tiến độ của RIÊNG activePlayer
    if (!app.state.caddieActiveHole || !course.holeMap.has(Number(app.state.caddieActiveHole))) {
      app.state.caddieActiveHole =
        findNextUnscoredHoleForPlayer(app, flight, activePlayer) || s.startHole || course.defaultStartHole;
    }
    const activeHole = Number(app.state.caddieActiveHole);
    const subView = app.state.caddieSingleSubView === "flight" ? "flight" : "entry";

    // 2. Render Header gọn (1 người hoặc 2 tab chuyển nhanh)
    this._renderSinglePlayerHeader(app, flight, claimed, activePlayer, activePlayerIdx, course, subView);

    // 3. Nếu đang xem nhanh thẻ cả Flight (đối chiếu)
    if (subView === "flight" && typeof this.buildStrokeScorecardGridHTML === "function") {
      hideDock();
      const rawFlightHtml = this.buildStrokeScorecardGridHTML(app, flight, course, lockState, settings);
      // Đổi data-action ô điểm trong chế độ xem cả flight để giữ phạm vi claimed players
      const scopedHtml = rawFlightHtml
        .replaceAll('data-action="scorecard-cell-click"', 'data-action="sp-flight-cell-click"')
        .replaceAll('data-action="switch-v2-tab"', 'data-action="sp-toggle-flight-view"');
      setElHtml("caddie-holes-list", scopedHtml);
      LandscapeScorecard.sync(app);
      return;
    }

    // 4. Render thân màn hình: Thẻ điểm 2 khối OUT/IN (Gross + Over)
    setElHtml(
      "caddie-holes-list",
      buildSinglePlayerScorecardHTML(app, flight, activePlayer, activePlayerIdx, course, activeHole, lockState, settings)
    );

    // 5. Render bàn phím đáy + thanh định vị Hố đang nhập
    this._renderSinglePlayerDock(app, flight, activePlayer, activeHole, course, lockState);
    LandscapeScorecard.sync(app);
  },

  _renderSinglePlayerHeader(app, flight, claimed, activePlayer, activePlayerIdx, course, subView) {
    if (isActiveInputInside("caddie-header-stroke-box")) return;

    if (subView === "flight") {
      setElHtml(
        "caddie-header-stroke-box",
        `
          <div class="flex items-center justify-between gap-2">
            <button type="button" data-action="sp-toggle-flight-view"
              class="min-h-[34px] px-2.5 py-1 rounded-lg bg-orange-500 hover:bg-orange-400 text-white text-xs font-black whitespace-nowrap active:scale-95 transition touch-manipulation">
              ← Về nhập điểm
            </button>
            <span class="text-xs font-extrabold text-slate-200 truncate">📋 Thẻ cả Flight (đối chiếu)</span>
            <span class="px-2 py-1 rounded-lg bg-emerald-500/20 text-emerald-200 border border-emerald-400/30 font-extrabold text-[11px] tabular-nums shrink-0">
              ${escapeHtml(flight.stats.thruLabel)}
            </span>
          </div>
        `
      );
      return;
    }

    if (claimed.length >= 2) {
      const swapTabsHtml = claimed
        .map((pid) => {
          const idx = flight.players.findIndex((p) => p.id === pid);
          const p = idx >= 0 ? flight.players[idx] : null;
          if (!p) return "";
          const isCur = pid === activePlayer.id;
          const st = computeSinglePlayerStats(app, flight, p, course);
          const overTxt = formatTotalOver(st.total.over, st.total.played);
          const shortName = getShortDisplayName(p.name, 2);
          const badgeColor = getPlayerNumberColorClass(idx);
          return `
            <button type="button" data-action="sp-swap-player" data-player-id="${escapeHtml(p.id)}"
              class="flex-1 min-w-0 min-h-[36px] px-2 py-1 rounded-lg flex items-center justify-between gap-1 transition active:scale-[0.98] touch-manipulation ${
                isCur
                  ? "bg-orange-500 text-white shadow-sm ring-1 ring-amber-200/70"
                  : "bg-white/10 text-slate-200 hover:bg-white/15"
              }">
              <span class="inline-flex items-center gap-1 min-w-0">
                <span class="w-4 h-4 rounded ${badgeColor} text-[10px] font-black flex items-center justify-center shrink-0 tabular-nums">${idx + 1}</span>
                <span class="text-xs font-black truncate">${escapeHtml(shortName)}</span>
              </span>
              <span class="text-[11px] font-black tabular-nums shrink-0 ${isCur ? "text-amber-100" : "text-slate-300"}">
                ${st.total.played > 0 ? escapeHtml(overTxt || "E") : "—"}
              </span>
            </button>
          `;
        })
        .join("");

      setElHtml(
        "caddie-header-stroke-box",
        `
          <div class="flex items-center gap-1">
            <div class="flex-1 flex items-center gap-1 min-w-0">${swapTabsHtml}</div>
            <button type="button" data-action="sp-toggle-flight-view" title="Xem thẻ cả Flight" aria-label="Xem thẻ cả Flight"
              class="w-9 h-9 min-h-[36px] rounded-lg bg-white/10 hover:bg-white/20 text-white text-sm font-black flex items-center justify-center shrink-0 active:scale-95 transition touch-manipulation">
              👥
            </button>
            <button type="button" data-action="sp-open-picker" title="Đổi golfer phụ trách" aria-label="Đổi golfer phụ trách"
              class="w-9 h-9 min-h-[36px] rounded-lg bg-white/10 hover:bg-white/20 text-amber-200 text-sm font-black flex items-center justify-center shrink-0 active:scale-95 transition touch-manipulation">
              ⇄
            </button>
          </div>
        `
      );
      return;
    }

    // 1 Golfer duy nhất
    const badgeColor = getPlayerNumberColorClass(activePlayerIdx);
    setElHtml(
      "caddie-header-stroke-box",
      `
        <div class="flex items-center justify-between gap-1.5">
          <div class="flex items-center gap-2 min-w-0 flex-1">
            <span class="w-6 h-6 rounded-md ${badgeColor} text-xs font-black flex items-center justify-center shrink-0 tabular-nums shadow-xs">${activePlayerIdx + 1}</span>
            <div class="min-w-0 flex-1">
              <div class="text-sm font-black text-white truncate leading-tight">${escapeHtml(activePlayer.name)}</div>
            </div>
          </div>
          <div class="flex items-center gap-1 shrink-0">
            <button type="button" data-action="sp-toggle-flight-view" title="Xem thẻ cả Flight"
              class="min-h-[34px] px-2 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-slate-100 text-[11px] font-extrabold whitespace-nowrap active:scale-95 transition touch-manipulation">
              👥 Flight
            </button>
            <button type="button" data-action="sp-open-picker" title="Đổi hoặc chọn thêm golfer"
              class="min-h-[34px] px-2 py-1 rounded-lg bg-orange-500/25 hover:bg-orange-500/35 text-amber-200 border border-orange-400/40 text-[11px] font-black whitespace-nowrap active:scale-95 transition touch-manipulation">
              ⇄ Đổi
            </button>
          </div>
        </div>
      `
    );
  },

  _renderSinglePlayerDock(app, flight, player, activeHole, course, lockState) {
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

    const hMeta = course.holeMap.get(activeHole);
    const par = hMeta?.par || 4;
    const courseIdx = course.holeNumbers.indexOf(activeHole);
    const { val: activeVal } = getCellValue(app, flight, player, activeHole);
    const hasVal = activeVal !== null && activeVal !== undefined && Number(activeVal) >= 1;
    const activeOver = hasVal ? formatHoleOver(activeVal, par) : "";
    const isHardLocked = Boolean(lockState?.isLocked);

    let dockBodyHtml = "";

    if (isHardLocked) {
      dockBodyHtml = `
        <div class="py-1.5 text-center text-xs sm:text-sm font-black text-rose-200 truncate">
          🔒 ${escapeHtml(lockState.label || "Bảng điểm đã khóa")} — chỉ đọc
        </div>
      `;
    } else {
      const showTenPlus = Boolean(app.state.caddieTenPlusOpen);
      const highBase = hasVal && Number(activeVal) >= 10 ? Number(activeVal) : 15;

      const tenPlusHtml = showTenPlus
        ? `
          <div class="pb-1 space-y-1">
            <div class="grid grid-cols-6 gap-1">
              ${[10, 11, 12, 13, 14, 15]
                .map((num) => {
                  const isActive = Number(activeVal) === num;
                  return `
                    <button type="button" data-action="keypad-digit" data-value="${num}"
                      class="min-h-[42px] rounded-xl border-2 text-base font-black tabular-nums transition active:scale-95 touch-manipulation ${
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
                  class="min-h-[38px] w-10 rounded-xl bg-slate-800 border border-slate-500 text-lg font-black text-white disabled:opacity-40 active:scale-95 touch-manipulation">−</button>
                <span class="min-w-[2.5rem] text-center text-base font-black tabular-nums text-amber-300">${highBase}</span>
                <button type="button" data-action="step-high-score" data-delta="1" ${highBase >= 25 ? "disabled" : ""}
                  class="min-h-[38px] w-10 rounded-xl bg-slate-800 border border-slate-500 text-lg font-black text-white disabled:opacity-40 active:scale-95 touch-manipulation">+</button>
              </div>
            </div>
          </div>
        `
        : "";

      const keys = [1, 2, 3, 4, 5, 6, 7, 8, 9, "10+"];
      const keypadHtml = `
        <div class="grid grid-cols-5 gap-1.5">
          ${keys
            .map((k) => {
              if (k === "10+") {
                const activeHigh = (hasVal && Number(activeVal) >= 10) || showTenPlus;
                return `
                  <button type="button" data-action="toggle-ten-plus"
                    class="caddie-v2-key min-h-[46px] h-[48px] rounded-xl border-2 flex flex-col items-center justify-center leading-none transition active:scale-95 touch-manipulation ${
                      activeHigh
                        ? "bg-amber-400 text-slate-950 border-amber-200"
                        : "bg-slate-800 text-amber-200 border-slate-600 hover:bg-slate-700"
                    }">
                    <span class="text-[18px] font-black tabular-nums">10+</span>
                    <span class="text-[9px] font-bold mt-0.5">${showTenPlus ? "Đóng" : "Khác"}</span>
                  </button>
                `;
              }

              const isParKey = k === par;
              const isCurrentKey = hasVal && Number(activeVal) === k;
              let cls = "bg-white text-slate-950 border-slate-300 hover:bg-slate-100";
              if (isCurrentKey) {
                cls = "bg-orange-500 text-white border-orange-300 ring-2 ring-orange-300/60";
              } else if (isParKey) {
                cls = "bg-emerald-500 text-slate-950 border-emerald-200 ring-2 ring-emerald-300/50";
              }

              return `
                <button type="button" data-action="keypad-digit" data-value="${k}"
                  class="caddie-v2-key min-h-[46px] h-[48px] rounded-xl border-2 flex flex-col items-center justify-center leading-none transition active:scale-95 touch-manipulation ${cls}">
                  <span class="text-[21px] font-black tabular-nums leading-none">${k}</span>
                  ${isParKey ? `<span class="text-[9px] font-black tracking-wide mt-0.5 leading-none">PAR</span>` : ""}
                </button>
              `;
            })
            .join("")}
        </div>
      `;

      const statusBadge = hasVal
        ? `<span class="px-1.5 py-0.5 rounded-md bg-orange-500/25 text-amber-200 border border-orange-400/40 text-[11px] font-black tabular-nums whitespace-nowrap">Sửa: ${escapeHtml(activeVal)} (${escapeHtml(activeOver)})</span>`
        : `<span class="px-1.5 py-0.5 rounded-md bg-white/10 text-slate-300 text-[11px] font-bold whitespace-nowrap">Nhập điểm</span>`;

      const holdClearBtn = hasVal
        ? `
          <button type="button" data-action="hold-clear"
            data-flight-id="${escapeHtml(flight.id)}"
            data-hole="${activeHole}"
            data-player-id="${escapeHtml(player.id)}"
            title="Giữ 0.5 giây để xóa điểm Hố ${activeHole}"
            aria-label="Giữ để xóa điểm"
            class="caddie-hold-clear-btn relative overflow-hidden w-10 h-10 min-w-[40px] min-h-[40px] rounded-xl border border-rose-400/60 bg-rose-950/60 hover:bg-rose-900/70 text-rose-200 text-sm font-black inline-flex items-center justify-center shrink-0 touch-manipulation select-none">
            <span data-clear-progress class="caddie-hold-clear-bar absolute inset-0 bg-rose-500/80 origin-left pointer-events-none" style="transform: scaleX(0);"></span>
            <span class="relative z-10 pointer-events-none leading-none">⌫</span>
          </button>
        `
        : "";

      dockBodyHtml = `
        <div class="space-y-1.5">
          <!-- Thanh định vị Hố đang chọn nằm ngay trên bàn phím -->
          <div class="flex items-center gap-1.5">
            <button type="button" data-action="sp-prev-hole" ${courseIdx <= 0 ? "disabled" : ""} aria-label="Hố trước"
              class="w-10 h-10 min-h-[40px] rounded-xl bg-slate-800 hover:bg-slate-700 text-white border border-slate-600 text-sm font-black flex items-center justify-center shrink-0 disabled:opacity-35 active:scale-95 transition touch-manipulation">
              ◀
            </button>
            <div class="flex-1 min-w-0 h-10 rounded-xl bg-slate-900 border border-slate-700 px-2.5 flex items-center justify-between gap-1.5">
              <span class="text-sm font-black text-white tabular-nums whitespace-nowrap">
                Hố ${activeHole} <span class="text-emerald-300">· Par ${par}</span>
              </span>
              ${statusBadge}
            </div>
            ${holdClearBtn}
            <button type="button" data-action="sp-next-hole" ${courseIdx < 0 || courseIdx >= course.holeNumbers.length - 1 ? "disabled" : ""} aria-label="Hố sau"
              class="w-10 h-10 min-h-[40px] rounded-xl bg-slate-800 hover:bg-slate-700 text-white border border-slate-600 text-sm font-black flex items-center justify-center shrink-0 disabled:opacity-35 active:scale-95 transition touch-manipulation">
              ▶
            </button>
          </div>
          ${tenPlusHtml}
          ${keypadHtml}
        </div>
      `;
    }

    if (typeof this._isV2ClearHoldActive === "function" && this._isV2ClearHoldActive()) return;

    dock.innerHTML = `
      <div class="max-w-2xl mx-auto px-2.5 pt-1.5" style="padding-bottom: calc(0.4rem + env(safe-area-inset-bottom, 0px));">
        ${dockBodyHtml}
      </div>
    `;
    if (typeof this._syncV2DockHeight === "function") {
      this._syncV2DockHeight(dock);
    }
  }
};
