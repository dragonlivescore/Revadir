/**
 * Modal Phiếu Điểm Chi Tiết 18 Hố (Scorecard) cho cả Đấu Gậy (Golfer) lẫn Đối Kháng (Trận đấu).
 */

import { getCourseData } from "../../config/courses.js";
import { MatchPlayEngine } from "../../engines/match-play-engine.js";
import {
  isPeoriaFormat,
  isPeoriaPublicRevealed,
  formatPeoriaNumber
} from "../../engines/stroke-play-engine.js";
import { escapeHtml, escapeJsStr } from "../../utils/dom.js";
import {
  buildClubLogoMap,
  resolveGolferClubInfo,
  renderClubLogoImgHTML,
  formatOverValue,
  getOverTextColorClass,
  getStablefordTextColorClass,
  setElText,
  setElHtml,
  formatDivisionDisplay,
  renderGolfScoreCell,
  renderPrizeBadgeHTML,
  getTeamShort
} from "./helpers.js";

/**
 * Dựng bảng 9 hố (OUT hoặc IN) responsive cho cả Modal và Inline Expand.
 */
function buildNineCardTable(golfer, nineObj, isFront, fmtType, showOverSubRow, compact = false, showPeoriaHidden = false) {
  const holes = nineObj.holes;
  const holeDetails = golfer.holeDetails || {};
  const sumColLabel = isFront ? "OUT" : "IN";
  const subRowTitle =
    fmtType === "stroke_stableford"
      ? `<span class="sm:hidden">Stb</span><span class="hidden sm:inline">Điểm Stb</span>`
      : showOverSubRow
        ? "Over"
        : `<span class="sm:hidden">Net</span><span class="hidden sm:inline">Net Hố</span>`;

  let holeHeaders = "";
  let parCells = "";
  let grossCells = "";
  let subCells = "";
  let halfPlayed = 0;
  let halfParPlayed = 0;
  let halfSubMetric = 0;
  let halfGross = 0;

  holes.forEach((h) => {
    const d = holeDetails[h.holeNumber];
    const isStart = golfer.startHole === h.holeNumber;
    const isNtp = h.par === 3;
    const isHiddenHole = Boolean(showPeoriaHidden && d?.isHiddenHole);
    const thCls = isHiddenHole
      ? isStart
        ? "border-r border-amber-300 bg-amber-100 text-amber-950 ring-1 ring-inset ring-amber-500"
        : "border-r border-amber-200 bg-amber-50 text-amber-900"
      : isStart
        ? "border-r border-emerald-800/70 bg-emerald-800 text-amber-200 ring-1 ring-inset ring-amber-400/70"
        : "border-r border-emerald-800/70 bg-emerald-900 text-white";

    holeHeaders += `
      <th class="sc-col-hole py-1.5 sm:py-2 px-0.5 sm:px-1 text-center text-[10px] sm:text-[11px] font-extrabold tabular-nums ${thCls}">
        ${h.holeNumber}${isHiddenHole ? `<span class="text-amber-600 ml-0.5">★</span>` : ""}
        ${
          isStart
            ? `<span class="block text-[8px] font-black ${isHiddenHole ? "text-amber-800" : "text-amber-300"} leading-none mt-0.5"><span class="sm:hidden">🚩</span><span class="hidden sm:inline">🚩XP</span></span>`
            : isNtp
              ? `<span class="block text-[8px] font-bold ${isHiddenHole ? "text-amber-700" : "text-emerald-200/85"} leading-none mt-0.5"><span class="sm:hidden">P3</span><span class="hidden sm:inline">Par3</span></span>`
              : ""
        }
      </th>
    `;
    parCells += `<td class="sc-col-hole py-1 sm:py-1.5 px-0.5 sm:px-1 text-center text-[10px] sm:text-[11px] font-semibold text-slate-400 bg-slate-100/90 border-r border-slate-100 border-b-2 border-slate-300 tabular-nums">${h.par}</td>`;
    grossCells += `<td class="sc-col-hole py-2 sm:py-2.5 px-0.5 sm:px-1 text-center bg-white border-r border-slate-100">${renderGolfScoreCell(d)}</td>`;

    let subVal = `<span class="text-slate-300">-</span>`;
    if (d && d.rawGross !== null) {
      halfPlayed++;
      halfParPlayed += h.par;
      halfGross += d.rawGross;
      if (fmtType === "stroke_stableford") {
        const pts = Number(d.stablefordPoints) || 0;
        halfSubMetric += pts;
        subVal = `<span class="text-[10px] sm:text-[11px] ${getStablefordTextColorClass(pts)}">${pts}</span>`;
      } else if (showOverSubRow) {
        const diff = d.rawGross - h.par;
        halfSubMetric += diff;
        subVal = `<span class="text-[10px] sm:text-[11px] ${getOverTextColorClass(diff)}">${formatOverValue(diff)}</span>`;
      } else {
        const netHole = Number(d.netHoleScore) || 0;
        const netDiff = netHole - h.par;
        halfSubMetric += netHole;
        subVal = `<span class="text-[10px] sm:text-[11px] ${getOverTextColorClass(netDiff)}">${netHole}</span>`;
      }
    }
    subCells += `<td class="sc-col-hole py-1 sm:py-1.5 px-0.5 sm:px-1 text-center bg-emerald-50/60 border-t border-slate-200 border-r border-slate-100 tabular-nums">${subVal}</td>`;
  });

  let sumSubHtml = `<span class="text-slate-300">-</span>`;
  if (halfPlayed > 0) {
    if (showOverSubRow) {
      sumSubHtml = `<span class="${getOverTextColorClass(halfSubMetric)}">${formatOverValue(halfSubMetric)}</span>`;
    } else if (fmtType === "stroke_stableford") {
      sumSubHtml = `<span class="text-emerald-900 font-black">${halfSubMetric}</span>`;
    } else {
      sumSubHtml = `<span class="${getOverTextColorClass(halfSubMetric - halfParPlayed)}">${halfSubMetric}</span>`;
    }
  }

  const cardCls = compact
    ? "rounded-xl border border-slate-200 bg-white overflow-hidden shadow-xs"
    : "rounded-2xl border border-slate-200 bg-white overflow-hidden shadow-xs";
  const headerCls = compact
    ? "px-2.5 sm:px-3 py-1.5 bg-slate-100 border-b border-slate-200 flex items-center justify-between"
    : "px-3 sm:px-3.5 py-1.5 sm:py-2 bg-slate-100 border-b border-slate-200 flex items-center justify-between";

  return `
    <div class="${cardCls}">
      <div class="${headerCls}">
        <span class="text-[11px] sm:text-xs font-extrabold uppercase tracking-wider text-slate-800">${escapeHtml(nineObj.label)}</span>
        <span class="text-[10px] sm:text-[11px] font-bold text-slate-500">Par ${nineObj.par}</span>
      </div>
      <div class="overflow-x-auto">
        <table class="sc-nine-table w-full border-collapse">
          <thead>
            <tr>
              <th class="sc-col-label py-1.5 sm:py-2 px-1.5 sm:px-2.5 text-left text-[10px] sm:text-[11px] font-extrabold text-emerald-100 bg-emerald-900 border-r border-emerald-800/80 sm:w-14">Hố</th>
              ${holeHeaders}
              <th class="sc-col-sum py-1.5 sm:py-2 px-1 sm:px-2 text-center text-[10px] sm:text-[11px] font-black text-amber-300 bg-emerald-950 border-l border-emerald-800 sm:w-11">${sumColLabel}</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td class="sc-col-label py-1 sm:py-1.5 px-1.5 sm:px-2.5 text-[10px] sm:text-[11px] font-bold text-slate-400 bg-slate-100/90 border-r border-slate-200/80 border-b-2 border-slate-300">Par</td>
              ${parCells}
              <td class="sc-col-sum py-1 sm:py-1.5 px-1 sm:px-2 text-center text-[10px] sm:text-[11px] font-extrabold text-slate-500 bg-slate-200/70 border-l border-slate-300 border-b-2 border-slate-300 tabular-nums">${nineObj.par}</td>
            </tr>
            <tr>
              <td class="sc-col-label py-2 sm:py-2.5 px-1.5 sm:px-2.5 text-[10px] sm:text-xs font-extrabold text-slate-800 bg-white border-r border-slate-100">Gross</td>
              ${grossCells}
              <td class="sc-col-sum py-2 sm:py-2.5 px-1 sm:px-2 text-center text-xs sm:text-sm font-black text-slate-900 bg-amber-50/70 border-l border-slate-200 tabular-nums">${halfPlayed > 0 ? halfGross : "-"}</td>
            </tr>
            <tr>
              <td class="sc-col-label py-1 sm:py-1.5 px-1.5 sm:px-2.5 text-[10px] sm:text-[11px] font-extrabold text-emerald-900 bg-emerald-50/60 border-t border-slate-200 border-r border-slate-100 whitespace-nowrap">${subRowTitle}</td>
              ${subCells}
              <td class="sc-col-sum py-1 sm:py-1.5 px-1 sm:px-2 text-center text-[11px] sm:text-xs font-black bg-emerald-100/70 border-t border-slate-200 border-l border-slate-200 tabular-nums">${sumSubHtml}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function buildCompact3ColKpiHtml(ctx, visibilityCls = "", tight = false) {
  const { golfer, course, hdcShortLabel, divDisplay, grossText, hdcCardMain, netShortLabel, netCardMain } = ctx;
  const padCls = tight ? "p-1.5" : "p-2";
  const wrapCls = visibilityCls ? `${visibilityCls} space-y-1.5` : "space-y-1.5";
  return `
    <div class="${wrapCls}">
      <div class="grid grid-cols-3 gap-1.5 text-center">
        <div class="rounded-xl ${padCls} bg-slate-900 text-white">
          <div class="text-[9px] font-bold uppercase text-slate-400">GROSS</div>
          <div class="text-base sm:text-lg font-black tabular-nums leading-tight mt-0.5">${grossText}</div>
          <div class="text-[10px] font-bold text-amber-300 truncate">${escapeHtml(golfer.grossToParText)} • ${escapeHtml(golfer.thruLabel)}</div>
        </div>
        <div class="rounded-xl ${padCls} bg-white border border-slate-200">
          <div class="text-[9px] font-bold uppercase text-slate-500">${escapeHtml(hdcShortLabel)}</div>
          <div class="text-base sm:text-lg font-black text-slate-900 tabular-nums leading-tight mt-0.5">${escapeHtml(hdcCardMain)}</div>
          <div class="text-[10px] font-semibold text-slate-500 truncate">${escapeHtml(divDisplay)} • ${escapeHtml(course.name)}</div>
        </div>
        <div class="rounded-xl ${padCls} bg-emerald-50 border border-emerald-200">
          <div class="text-[9px] font-bold uppercase text-emerald-800">${escapeHtml(netShortLabel)}</div>
          <div class="text-sm font-black text-emerald-950 tabular-nums leading-tight mt-1 truncate">${escapeHtml(netCardMain)}</div>
          ${golfer.isGrossCapped ? `<div class="text-[9px] font-semibold text-emerald-700 truncate">Trần: ${golfer.adjustedGrossTotal}</div>` : ""}
        </div>
      </div>
      ${
        golfer.prizeBadge
          ? `<div class="flex items-center justify-between gap-2 px-2.5 py-1 rounded-xl bg-amber-50 border border-amber-200"><span class="text-[10px] font-bold uppercase text-amber-800">Danh hiệu</span>${renderPrizeBadgeHTML(golfer.prizeBadge)}</div>`
          : ""
      }
    </div>
  `;
}

function buildMobileActionBarHtml(ctx) {
  const { golfer, course, isSys36Player } = ctx;
  const golferIdJs = escapeJsStr(golfer.id);
  const metaParts = [
    golfer.flightName ? escapeHtml(golfer.flightName) : "",
    escapeHtml(course.name),
    `XP Hố ${golfer.startHole}`,
    golfer.vga ? `VGA ${escapeHtml(golfer.vga)}` : ""
  ].filter(Boolean);

  return `
    <div class="flex items-center justify-between gap-2">
      <div class="min-w-0 flex flex-wrap items-center gap-1 text-[10px] font-semibold text-slate-600">
        <span class="truncate">${metaParts.join(" • ")}</span>
        ${golfer.excluded ? `<span class="px-1.5 py-0.5 rounded bg-rose-600 text-white text-[9px] font-black uppercase">OB</span>` : ""}
        ${isSys36Player ? `<span class="px-1.5 py-0.5 rounded bg-indigo-50 border border-indigo-200 text-indigo-900 text-[9px] font-extrabold tabular-nums">S36: ${golfer.sys36PointsTotal}đ</span>` : ""}
      </div>
      <div class="flex items-center gap-1.5 shrink-0">
        <button type="button" onclick="event.stopPropagation(); App.openGolferScorecard('${golferIdJs}')" class="px-2 py-1 rounded-lg bg-white border border-slate-300 text-[11px] font-extrabold text-slate-700 hover:bg-slate-50 active:scale-95 transition whitespace-nowrap">⤢ Chi tiết</button>
        <button type="button" onclick="event.stopPropagation(); App.toggleGolferExpanded('${golferIdJs}')" class="px-2 py-1 rounded-lg bg-emerald-700 text-white text-[11px] font-extrabold hover:bg-emerald-800 active:scale-95 transition whitespace-nowrap">▴ Thu gọn</button>
      </div>
    </div>
  `;
}

function buildInlineDesktopSummaryHtml(ctx) {
  const {
    golfer,
    settings,
    course,
    clubInfo,
    isSys36Player,
    hdcShortLabel,
    divDisplay,
    grossText,
    hdcCardMain,
    netCardTitle,
    netCardMain,
    sym
  } = ctx;

  const metaItems = [
    golfer.flightName ? `<span class="font-bold text-slate-700">${escapeHtml(golfer.flightName)}</span>` : "",
    `<span>${escapeHtml(course.fullLabel)}</span>`,
    `<span>Xuất phát Hố ${golfer.startHole}</span>`,
    golfer.teeTime ? `<span>Tee ${escapeHtml(golfer.teeTime)}</span>` : "",
    golfer.vga ? `<span>VGA: ${escapeHtml(golfer.vga)}</span>` : ""
  ].filter(Boolean);

  const badgeParts = [];
  if (golfer.excluded) {
    badgeParts.push(
      `<span class="px-2 py-0.5 rounded bg-rose-600 text-white text-[10px] font-black uppercase">${golfer.excludedByGuestPolicy ? "OB • Khách mời" : "OB • Không tính giải"}</span>`
    );
  }
  if (settings?.guestConfig?.enabled && golfer.isGuest) {
    badgeParts.push(`<span class="px-2 py-0.5 rounded bg-amber-100 border border-amber-300 text-amber-900 text-[10px] font-extrabold">🎫 Khách mời</span>`);
  } else if (clubInfo) {
    badgeParts.push(
      `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-700 text-[10px] font-bold">${renderClubLogoImgHTML(clubInfo, "w-3.5 h-3.5")}${escapeHtml(clubInfo.name)}</span>`
    );
  }

  return `
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div class="flex flex-wrap items-center gap-1.5">
        <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-slate-900 text-white text-xs">
          <span class="text-[10px] font-bold uppercase text-slate-400">Gross</span>
          <strong class="text-sm font-black tabular-nums">${grossText}</strong>
          <span class="text-[11px] font-bold text-amber-300">${escapeHtml(golfer.grossToParText)} (${escapeHtml(golfer.thruLabel)})</span>
        </span>
        <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-white border border-slate-200 text-slate-800 text-xs">
          <span class="text-[10px] font-bold uppercase text-slate-500">${escapeHtml(hdcShortLabel)}</span>
          <strong class="text-sm font-black tabular-nums">${escapeHtml(hdcCardMain)}</strong>
          <span class="text-[11px] font-semibold text-slate-500">${escapeHtml(divDisplay)} • ${escapeHtml(course.name)}</span>
        </span>
        <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-emerald-100/80 border border-emerald-300 text-emerald-950 text-xs">
          <span class="text-[10px] font-bold uppercase text-emerald-800">${escapeHtml(netCardTitle)}</span>
          <strong class="text-sm font-black tabular-nums">${escapeHtml(netCardMain)}</strong>
          ${golfer.isGrossCapped ? `<span class="text-[10px] font-semibold text-emerald-800">• Trần ${golfer.adjustedGrossTotal}</span>` : ""}
        </span>
        ${golfer.prizeBadge ? renderPrizeBadgeHTML(golfer.prizeBadge) : ""}
      </div>
      <div class="flex flex-wrap items-center gap-2 text-[11px] font-bold text-slate-700">
        <span class="inline-flex items-center gap-1"><span class="golf-sym-eagle !w-5 !h-5 !text-[10px]">E</span><span class="tabular-nums">${sym.eagle}</span></span>
        <span class="inline-flex items-center gap-1"><span class="golf-sym-birdie !w-5 !h-5 !text-[10px]">B</span><span class="tabular-nums">${sym.birdie}</span></span>
        <span class="inline-flex items-center gap-1"><span class="golf-sym-par !w-5 !h-5 !text-[10px]">P</span><span class="tabular-nums">${sym.par}</span></span>
        <span class="inline-flex items-center gap-1"><span class="golf-sym-bogey !w-5 !h-5 !text-[10px]">+1</span><span class="tabular-nums">${sym.bogey}</span></span>
        <span class="inline-flex items-center gap-1"><span class="golf-sym-double !w-5 !h-5 !text-[10px]">+2</span><span class="tabular-nums">${sym.double}</span></span>
        ${isSys36Player ? `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-indigo-50 border border-indigo-200 text-indigo-900 font-extrabold tabular-nums">S36: ${golfer.sys36PointsTotal}</span>` : ""}
      </div>
    </div>
    <div class="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] font-medium text-slate-600">
      ${metaItems.join('<span class="text-slate-300">•</span>')}
      ${badgeParts.join("")}
    </div>
  `;
}

function buildTransparencyAlertsHtml(golfer, settings = {}, showPeoriaHidden = false) {
  const fmtType = settings?.formatType || "stroke_net";
  const isPeoria = isPeoriaFormat(fmtType);
  const transparencyAlerts = [];
  if (golfer.isGrossCapped) {
    transparencyAlerts.push(
      `• <strong>Áp dụng Điểm Trần (Max Score Cap):</strong> Tổng Gross thực tế <strong>${golfer.rawGrossTotal} gậy</strong> → Gross điều chỉnh tính Net: <strong>${golfer.adjustedGrossTotal} gậy</strong> (${golfer.cappedHolesCount} hố chạm trần).`
    );
  }
  if (golfer.isNetCut) {
    const rawNetStr = isPeoria
      ? formatPeoriaNumber(golfer.rawNet, golfer.peoriaRoundingMode)
      : String(golfer.rawNet);
    const officialNetStr = isPeoria
      ? formatPeoriaNumber(golfer.officialNet, golfer.peoriaRoundingMode)
      : String(golfer.officialNet);
    transparencyAlerts.push(
      `• <strong>Áp dụng Cắt Âm (${escapeHtml(golfer.divisionName)}):</strong> Điểm Net thực tế <strong>${escapeHtml(rawNetStr)}</strong> vượt mức cắt âm (${golfer.divisionNegCutLimit}) → Điểm Net xét bảng cá nhân chốt ở <strong>${escapeHtml(officialNetStr)}</strong> (không cắt âm khi xét giải Best Net).`
    );
  }
  if (isPeoria && showPeoriaHidden && golfer.peoriaReady) {
    const hiddenHoles = Array.isArray(golfer.peoriaHiddenHoles) ? golfer.peoriaHiddenHoles : [];
    const overVal = Number(golfer.peoriaHiddenOver) || 0;
    const overStr = overVal > 0 ? `+${overVal}` : String(overVal);
    const multNum = Number(golfer.peoriaMultiplier);
    const multStr = Number.isFinite(multNum)
      ? Number.isInteger(multNum)
        ? String(multNum)
        : String(Math.round(multNum * 1000) / 1000)
      : "-";
    const allowStr = Number.isFinite(Number(golfer.peoriaAllowancePct)) ? String(golfer.peoriaAllowancePct) : "80";
    const fmtHdc = formatPeoriaNumber(golfer.peoriaHdc, golfer.peoriaRoundingMode);
    const rawHdcNum = Number(golfer.peoriaRawHdc);
    const rawHdcStr = Number.isFinite(rawHdcNum) ? String(Math.round(rawHdcNum * 100) / 100) : "";
    const hasClampOrRound =
      golfer.peoriaRawHdc !== null &&
      golfer.peoriaRawHdc !== undefined &&
      golfer.peoriaHdc !== null &&
      golfer.peoriaHdc !== undefined &&
      Number.isFinite(rawHdcNum) &&
      Math.abs(rawHdcNum - Number(golfer.peoriaHdc)) > 1e-6;
    const clampNote = hasClampOrRound ? ` (từ ${rawHdcStr}, đã làm tròn/giới hạn HDC)` : "";
    transparencyAlerts.push(
      `• <strong>Công thức Peoria HDC:</strong> Over ${hiddenHoles.length} hố ẩn: <strong>${escapeHtml(overStr)}</strong> × ${escapeHtml(multStr)} × ${escapeHtml(allowStr)}% = <strong>${escapeHtml(fmtHdc)} HDC</strong>${escapeHtml(clampNote)}.`
    );
  }
  return transparencyAlerts.length > 0
    ? `<div class="rounded-xl bg-amber-50 border border-amber-300 px-3 py-2 sm:p-3 text-[11px] sm:text-xs text-amber-950 space-y-1 leading-relaxed">${transparencyAlerts.join("<br/>")}</div>`
    : "";
}

/**
 * Tạo HTML phần thân bảng điểm 18 hố của Golfer dùng chung cho Modal và Inline Expand.
 * @param {object} golfer
 * @param {object} settings
 * @param {{ variant?: "modal"|"inline-desktop"|"inline-mobile"|"inline-responsive", clubInfo?: object|null, useRawNet?: boolean, showPeoriaHidden?: boolean }} [options]
 */
export function buildGolferScorecardBodyHTML(golfer, settings, options = {}) {
  if (!golfer) return "";

  const variant = options.variant || "modal";
  const safeSettings = settings || {};
  const course = getCourseData(golfer.courseCombo);
  const fmtType = safeSettings.formatType || "stroke_net";
  const isPeoria = isPeoriaFormat(fmtType);
  const showPeoriaHidden =
    options?.showPeoriaHidden !== undefined
      ? Boolean(options.showPeoriaHidden)
      : isPeoriaPublicRevealed(safeSettings);
  const isSys36Player = !isPeoria && (fmtType === "stroke_sys36" || Boolean(golfer.useSystem36));
  const showOverSubRow =
    fmtType === "stroke_sys36" ||
    isPeoria ||
    (Boolean(golfer.useSystem36) && fmtType !== "stroke_stableford");
  const clubInfo =
    options.clubInfo !== undefined
      ? options.clubInfo
      : resolveGolferClubInfo(golfer, buildClubLogoMap(safeSettings.clubs));

  const isBestNetWinner = golfer.prizeBadge?.code === "BEST_NET" && fmtType !== "stroke_stableford";
  const useRawNet = typeof options.useRawNet === "boolean" ? options.useRawNet : isBestNetWinner;

  const peoriaTag =
    fmtType === "stroke_peoria" ? "PEORIA" : fmtType === "stroke_modified_peoria" ? "MP" : "DP";
  const hdcShortLabel = isPeoria ? `HDC ${peoriaTag}` : isSys36Player ? "HDC S36" : "HDC";
  const hdcCardTitle = isPeoria ? `HDC ${peoriaTag}` : isSys36Player ? "HDC SYSTEM 36" : "COURSE HDC";

  const hasBestNetPrize = Boolean(safeSettings.prizeConfig?.enableBestNet) || isBestNetWinner;
  const netCardTitle =
    fmtType === "stroke_stableford"
      ? "ĐIỂM STABLEFORD"
      : fmtType === "stroke_sys36"
        ? "NET SYSTEM 36"
        : isPeoria
          ? `NET (${peoriaTag})`
          : useRawNet
            ? hasBestNetPrize
              ? "NET BEST NET"
              : "NET THỰC TẾ"
            : "NET XÉT GIẢI";
  const netShortLabel =
    fmtType === "stroke_stableford"
      ? "STABLEFORD"
      : fmtType === "stroke_sys36"
        ? "NET S36"
        : isPeoria
          ? `NET (${peoriaTag})`
          : useRawNet
            ? hasBestNetPrize
              ? "BEST NET"
              : "NET"
            : "NET";

  let netCardMain;
  if (golfer.played === 0) {
    netCardMain = "-";
  } else if (fmtType === "stroke_stableford") {
    netCardMain = `${golfer.stablefordTotal} đ`;
  } else if (isPeoria) {
    if (golfer.peoriaReady) {
      const val = useRawNet ? golfer.rawNet : golfer.officialNet;
      const toParTxt = useRawNet ? golfer.rawNetToParText || golfer.netToParText : golfer.netToParText;
      netCardMain =
        val !== null && val !== undefined && Number.isFinite(Number(val))
          ? `${formatPeoriaNumber(val, golfer.peoriaRoundingMode)} (${toParTxt})`
          : "-";
    } else {
      netCardMain = golfer.peoriaReason === "missing_hidden_holes" ? "Chưa chọn hố ẩn" : "Chờ đủ 18 hố";
    }
  } else if (golfer.isFinished) {
    netCardMain = useRawNet
      ? `${golfer.rawNet} (${golfer.rawNetToParText || golfer.netToParText})`
      : `${golfer.officialNet} (${golfer.netToParText})`;
  } else {
    netCardMain = `${useRawNet ? golfer.rawNetToParText || golfer.netToParText : golfer.netToParText}`;
  }

  const hdcCardMain = isPeoria
    ? golfer.peoriaReady
      ? formatPeoriaNumber(golfer.peoriaHdc, golfer.peoriaRoundingMode)
      : "-"
    : isSys36Player
      ? golfer.isFinished
        ? `${golfer.sys36Hdc}`
        : "-"
      : String(golfer.inputHdc);

  const sym = golfer.symbolCounts || { eagle: 0, birdie: 0, par: 0, bogey: 0, double: 0 };
  const ctx = {
    golfer,
    settings: safeSettings,
    course,
    clubInfo,
    isSys36Player,
    hdcShortLabel,
    hdcCardTitle,
    divDisplay: formatDivisionDisplay(golfer.divisionName),
    grossText: golfer.played > 0 ? String(golfer.rawGrossTotal) : "-",
    hdcCardMain,
    netCardTitle,
    netShortLabel,
    netCardMain,
    sym
  };

  const isCompactTable = variant !== "modal";
  const front9 = buildNineCardTable(golfer, course.frontNine, true, fmtType, showOverSubRow, isCompactTable, showPeoriaHidden);
  const back9 = buildNineCardTable(golfer, course.backNine, false, fmtType, showOverSubRow, isCompactTable, showPeoriaHidden);
  const alertsHtml = buildTransparencyAlertsHtml(golfer, safeSettings, showPeoriaHidden);

  if (variant === "inline-mobile") {
    return `
      <div class="bg-slate-200/70 border-l-4 border-emerald-600 border-t border-slate-300 border-b-2 border-b-slate-300 shadow-inner px-2.5 py-2.5 space-y-2">
        ${buildMobileActionBarHtml(ctx)}
        ${buildCompact3ColKpiHtml(ctx, "", true)}
        ${alertsHtml}
        <div class="space-y-2">${front9}${back9}</div>
      </div>
    `;
  }

  if (variant === "inline-desktop") {
    return `
      <div class="bg-slate-200/70 border-l-4 border-emerald-600 border-t border-slate-300 shadow-inner px-4 py-3 space-y-2.5">
        <div class="flex items-center justify-between gap-2 pb-1 border-b border-slate-300/80">
          <span class="inline-flex items-center gap-1.5 text-[11px] font-black uppercase tracking-wider text-emerald-900">
            <span class="w-1.5 h-1.5 rounded-full bg-emerald-600"></span>
            Bảng điểm 18 hố • ${escapeHtml(golfer.name)}
          </span>
          <span class="text-[11px] font-bold text-slate-600">${escapeHtml(course.fullLabel)}</span>
        </div>
        ${buildInlineDesktopSummaryHtml(ctx)}
        ${alertsHtml}
        <div class="grid grid-cols-1 xl:grid-cols-2 gap-2.5">${front9}${back9}</div>
      </div>
    `;
  }

  if (variant === "inline-responsive") {
    return `
      <div class="bg-slate-200/70 border-l-4 border-emerald-600 border-t border-slate-300 border-b-2 border-b-slate-300 shadow-inner px-2.5 sm:px-4 py-2.5 space-y-2">
        <div class="md:hidden space-y-2">
          ${buildMobileActionBarHtml(ctx)}
          ${buildCompact3ColKpiHtml(ctx, "", true)}
        </div>
        <div class="hidden md:block space-y-2">
          <div class="flex items-center justify-between gap-2 pb-1 border-b border-slate-300/80">
            <span class="inline-flex items-center gap-1.5 text-[11px] font-black uppercase tracking-wider text-emerald-900">
              <span class="w-1.5 h-1.5 rounded-full bg-emerald-600"></span>
              Bảng điểm 18 hố • ${escapeHtml(golfer.name)}
            </span>
            <span class="text-[11px] font-bold text-slate-600">${escapeHtml(course.fullLabel)}</span>
          </div>
          ${buildInlineDesktopSummaryHtml(ctx)}
        </div>
        ${alertsHtml}
        <div class="grid grid-cols-1 xl:grid-cols-2 gap-2.5">${front9}${back9}</div>
      </div>
    `;
  }

  // Default: "modal"
  return `
    ${buildCompact3ColKpiHtml(ctx, "sm:hidden", false)}
    <div class="hidden sm:grid sm:grid-cols-4 gap-2.5 text-center">
      <div class="rounded-2xl p-3 bg-slate-900 text-white">
        <div class="text-[10px] font-bold uppercase text-slate-400">GROSS THỰC TẾ</div>
        <div class="text-2xl font-black tabular-nums mt-0.5">${ctx.grossText}</div>
        <div class="text-xs font-bold text-amber-300">${escapeHtml(golfer.grossToParText)} (${escapeHtml(golfer.thruLabel)})</div>
      </div>
      <div class="rounded-2xl p-3 bg-slate-50 border border-slate-200">
        <div class="text-[10px] font-bold uppercase text-slate-500">${escapeHtml(ctx.hdcCardTitle)}</div>
        <div class="text-xl font-black text-slate-900 tabular-nums mt-1">${escapeHtml(hdcCardMain)}</div>
        <div class="text-[11px] font-semibold text-slate-500">${escapeHtml(ctx.divDisplay)} • ${escapeHtml(course.name)}</div>
      </div>
      <div class="rounded-2xl p-3 bg-emerald-50 border border-emerald-200">
        <div class="text-[10px] font-bold uppercase text-emerald-800">${escapeHtml(netCardTitle)}</div>
        <div class="text-xl font-black text-emerald-950 tabular-nums mt-1">${escapeHtml(netCardMain)}</div>
        ${golfer.isGrossCapped ? `<div class="text-[11px] font-semibold text-emerald-700 mt-0.5">Gross trần: ${golfer.adjustedGrossTotal}</div>` : ""}
      </div>
      <div class="rounded-2xl p-3 bg-amber-50 border border-amber-200 flex flex-col items-center justify-center">
        <div class="text-[10px] font-bold uppercase text-amber-800 mb-1">DANH HIỆU</div>
        ${renderPrizeBadgeHTML(golfer.prizeBadge)}
      </div>
    </div>

    ${alertsHtml}

    <div class="grid grid-cols-5 sm:flex sm:flex-wrap items-center sm:justify-between gap-1 sm:gap-2 px-2 sm:px-3.5 py-1.5 sm:py-2 rounded-xl bg-slate-50 border border-slate-200 text-[11px] sm:text-xs font-bold">
      <span class="inline-flex items-center justify-center sm:justify-start gap-1 sm:gap-1.5"><span class="golf-sym-eagle !w-5 !h-5 !text-[10px]">E</span><span class="hidden sm:inline">Eagle-:</span> <span class="tabular-nums">${sym.eagle}</span></span>
      <span class="inline-flex items-center justify-center sm:justify-start gap-1 sm:gap-1.5"><span class="golf-sym-birdie !w-5 !h-5 !text-[10px]">B</span><span class="hidden sm:inline">Birdie:</span> <span class="tabular-nums">${sym.birdie}</span></span>
      <span class="inline-flex items-center justify-center sm:justify-start gap-1 sm:gap-1.5"><span class="golf-sym-par !w-5 !h-5 !text-[10px]">P</span><span class="hidden sm:inline">Par:</span> <span class="tabular-nums">${sym.par}</span></span>
      <span class="inline-flex items-center justify-center sm:justify-start gap-1 sm:gap-1.5"><span class="golf-sym-bogey !w-5 !h-5 !text-[10px]">+1</span><span class="hidden sm:inline">Bogey:</span> <span class="tabular-nums">${sym.bogey}</span></span>
      <span class="inline-flex items-center justify-center sm:justify-start gap-1 sm:gap-1.5"><span class="golf-sym-double !w-5 !h-5 !text-[10px]">+2</span><span class="hidden sm:inline">Double+:</span> <span class="tabular-nums">${sym.double}</span></span>
      ${
        isSys36Player
          ? `<span class="col-span-5 sm:col-span-1 inline-flex items-center justify-center gap-1 px-2.5 py-0.5 rounded-lg bg-indigo-50 border border-indigo-200 text-indigo-900 font-extrabold tabular-nums">Điểm S36: ${golfer.sys36PointsTotal}</span>`
          : ""
      }
    </div>

    ${front9}
    ${back9}
  `;
}

export const scorecardModalMixin = {
  renderGolferScorecardModal(app, golferId) {
    const ev = app.state.evaluation;
    const settings = app.state.tournament?.settings || {};
    if (!ev || ev.mode !== "stroke") return false;

    const golfer =
      ev.grossLeaderboard.find((g) => g.id === golferId) ||
      (Array.isArray(ev.excludedGolfers) ? ev.excludedGolfers.find((g) => g.id === golferId) : null);
    if (!golfer) return false;

    const course = getCourseData(golfer.courseCombo);
    const clubMap = buildClubLogoMap(settings.clubs);
    const clubInfo = resolveGolferClubInfo(golfer, clubMap);

    setElText("sc-match-label", `${golfer.flightName} • ${formatDivisionDisplay(golfer.divisionName)}`);
    setElText(
      "sc-match-meta",
      [
        course.fullLabel,
        `Xuất phát Hố ${golfer.startHole}`,
        golfer.teeTime ? `Tee ${golfer.teeTime}` : "",
        golfer.thruLabel
      ]
        .filter(Boolean)
        .join(" • ")
    );
    setElHtml(
      "sc-match-title",
      `<span class="inline-flex items-center gap-2 flex-wrap">
        ${clubInfo?.logoUrl ? `<img src="${escapeHtml(clubInfo.logoUrl)}" alt="${escapeHtml(clubInfo.name)}" onerror="this.style.display='none'" class="h-8 w-auto max-w-[48px] object-contain club-logo-on-dark shrink-0" />` : ""}
        <span>${escapeHtml(golfer.name)}${golfer.vga ? ` (VGA: ${escapeHtml(golfer.vga)})` : ""}</span>
        ${golfer.excluded ? `<span class="px-2 py-0.5 rounded-md bg-rose-600 text-white text-[10px] font-black uppercase">${golfer.excludedByGuestPolicy ? "OB • Khách mời không tính điểm" : "OB • Không tính điểm giải"}</span>` : ""}
        ${
          settings?.guestConfig?.enabled && golfer.isGuest
            ? `<span class="px-2 py-0.5 rounded-md bg-amber-500/20 border border-amber-400/40 text-amber-200 text-[11px] font-extrabold">🎫 Khách mời (KM)</span>`
            : clubInfo
              ? `<span class="px-2 py-0.5 rounded-md bg-emerald-500/20 border border-emerald-400/35 text-emerald-200 text-[11px] font-bold">${escapeHtml(clubInfo.name)}</span>`
              : ""
        }
      </span>`
    );

    const isPeoria = isPeoriaFormat(settings.formatType);
    const isAdminViewer = !app?.state?.tvMode && Boolean(app?.state?.adminUnlocked || app?.state?.systemAdminLoggedIn);
    const canRevealPeoria = !isPeoria || isPeoriaPublicRevealed(settings) || isAdminViewer;

    if (isPeoria && !canRevealPeoria) {
      const peoriaFormatName =
        settings.formatType === "stroke_peoria"
          ? "Peoria"
          : settings.formatType === "stroke_modified_peoria"
            ? "Modified Peoria"
            : "Double Peoria";
      setElHtml(
        "sc-modal-body",
        `
        <div class="rounded-2xl border border-emerald-200 bg-emerald-50/70 p-6 text-center space-y-2.5">
          <div class="w-12 h-12 rounded-2xl bg-white border border-emerald-200 text-emerald-700 flex items-center justify-center mx-auto text-xl shadow-xs">🔒</div>
          <div class="text-sm sm:text-base font-extrabold text-slate-900">
            Phiếu điểm ${escapeHtml(peoriaFormatName)} đang được bảo mật
          </div>
          <p class="text-xs sm:text-sm font-medium text-slate-600 leading-relaxed max-w-md mx-auto">
            Giải đấu áp dụng thể thức ${escapeHtml(peoriaFormatName)} (Tính điểm sau trận) — Chi tiết hố điểm, hố ẩn và kết quả Net sẽ được công bố sau khi BTC hoàn tất nhập điểm.
          </p>
        </div>
      `
      );
      return true;
    }

    const hasTabState = Boolean(app?.state?.strokeDivisionTab);
    const isIndividualTable = app?.state?.strokeCompetitionTab !== "team" && app?.state?.strokeDisplayMode !== "flights";
    const modalUseRawNet =
      hasTabState && isIndividualTable
        ? (app.state.strokeDivisionTab === "gross" ||
            app.state.strokeDivisionTab === "net_all" ||
            app.state.strokeDivisionTab === "overall") &&
          settings.formatType !== "stroke_stableford"
        : undefined;

    setElHtml(
      "sc-modal-body",
      buildGolferScorecardBodyHTML(golfer, settings, {
        variant: "modal",
        clubInfo,
        useRawNet: modalUseRawNet,
        showPeoriaHidden: canRevealPeoria
      })
    );
    return true;
  },

  // ==========================================================================
  // 3. BẢNG TỔNG SẮP & SCORECARD ĐỐI KHÁNG (1–3 NGÀY & ĐA CỤM SÂN AB/BC/CA)
  // ==========================================================================

  renderMatchScorecardModal(app, matchId) {
    const ev = app.state.evaluation;
    if (!ev || ev.mode !== "matchplay") return false;
    const match = ev.evaluatedMatches.find((m) => m.id === matchId);
    if (!match) return false;

    const { settings } = app.state.tournament;
    const shortA = getTeamShort(settings.teamAName, "Đội A");
    const shortB = getTeamShort(settings.teamBName, "Đội B");
    const initA = shortA.charAt(0).toUpperCase() || "A";
    const initB = shortB.charAt(0).toUpperCase() || "B";
    const s = match.stats;
    const course = s.courseData;

    const namesA = match.teamAPlayers.map((p) => `${p.name} (${p.hdc})`).join(" & ");
    const namesB = match.teamBPlayers.map((p) => `${p.name} (${p.hdc})`).join(" & ");

    setElText("sc-match-label", `${match.matchCode} • ${match.format === "4B" ? "Fourball (4B)" : "Single Match (SM)"}`);
    setElText(
      "sc-match-meta",
      [
        `${ev.hasMultiDay ? `Ngày ${match.day} • ` : ""}${course.fullLabel}`,
        s.hasKnownStartHole ? `Xuất phát Hố ${s.startHole}` : "",
        match.teeTime ? `Tee ${match.teeTime}` : "",
        s.thruLabel
      ]
        .filter(Boolean)
        .join(" • ")
    );
    setElText("sc-match-title", `${namesA}  vs  ${namesB}`);

    let bannerBg = "bg-slate-100 text-slate-800 border-slate-200";
    if (s.winner === "A" || (!s.isFinished && s.leader === "A")) bannerBg = "badge-tiger border-transparent";
    else if (s.winner === "B" || (!s.isFinished && s.leader === "B")) bannerBg = "badge-lion border-transparent";
    else if (s.state !== "upcoming") bannerBg = "bg-amber-100 text-amber-950 border-amber-300";

    const formatRunningCell = (val) => {
      if (val === null || val === undefined) return `<span class="text-slate-300 text-[11px]">·</span>`;
      if (val > 0) return `<span class="text-[11px] font-black text-team-a tabular-nums">${escapeHtml(initA)}+${MatchPlayEngine.formatUp(val)}</span>`;
      if (val < 0) return `<span class="text-[11px] font-black text-blue-900 tabular-nums">${escapeHtml(initB)}+${MatchPlayEngine.formatUp(Math.abs(val))}</span>`;
      return `<span class="text-[10px] font-extrabold text-slate-600">TIED</span>`;
    };

    const buildNineTable = (title, rangeLabel, holesList, includeStartCol) => {
      let headerCells = "";
      let parSiCells = "";
      let resultCells = "";
      let runningCells = "";

      if (includeStartCol) {
        headerCells += `<th class="py-2 px-1.5 text-center text-[10px] font-extrabold text-amber-800 bg-amber-50 border-b border-r border-slate-200">Chấp</th>`;
        parSiCells += `<td class="py-1 px-1 text-center text-[10px] text-amber-700 bg-amber-50/40 border-b border-r border-slate-100">—</td>`;
        const startBadge =
          s.startingUp > 0
            ? `<span class="inline-flex items-center justify-center px-1.5 h-7 rounded-lg bg-orange-100 text-orange-900 text-[10px] font-black">+${MatchPlayEngine.formatUp(s.startingUp)}</span>`
            : s.startingUp < 0
              ? `<span class="inline-flex items-center justify-center px-1.5 h-7 rounded-lg bg-blue-100 text-blue-950 text-[10px] font-black">+${MatchPlayEngine.formatUp(Math.abs(s.startingUp))}</span>`
              : `<span class="text-slate-400 text-[11px] font-bold">0</span>`;
        resultCells += `<td class="py-2.5 px-1 text-center bg-amber-50/40 border-b border-r border-slate-100">${startBadge}</td>`;
        runningCells += `<td class="py-1.5 px-1 text-center bg-amber-50/60 border-r border-slate-200">${formatRunningCell(s.startingUp)}</td>`;
      }

      holesList.forEach((h, idx) => {
        const res = s.holes[String(h)];
        const run = s.runningByHole[h];
        const hMeta = course.holeMap.get(h);
        const isNtp = hMeta?.par === 3;
        const isStartCell = includeStartCol && idx === 0 && s.hasKnownStartHole;

        headerCells += `<th class="py-2 px-1 text-center text-[11px] font-extrabold ${isStartCell ? "text-emerald-800 bg-emerald-50" : "text-slate-600 bg-slate-50"} border-b border-slate-200">${h}${isStartCell ? `<span class="block text-[8px] text-emerald-700 leading-none">XP</span>` : isNtp ? `<span class="block text-[8px] text-amber-600 leading-none">NTP</span>` : ""}</th>`;
        parSiCells += `<td class="py-1 px-1 text-center text-[10px] text-slate-400 border-b border-slate-100 tabular-nums">P${hMeta?.par || 4}•S${hMeta?.strokeIndex || "-"}</td>`;

        let cellHtml = `<span class="text-slate-300 font-bold">-</span>`;
        if (res === "TIGER") {
          cellHtml = `<span class="inline-flex items-center justify-center w-7 h-7 rounded-lg bg-team-a text-white text-xs font-black shadow-sm">${escapeHtml(initA)}</span>`;
        } else if (res === "LION") {
          cellHtml = `<span class="inline-flex items-center justify-center w-7 h-7 rounded-lg bg-team-b text-amber-300 border border-amber-400/50 text-xs font-black shadow-sm">${escapeHtml(initB)}</span>`;
        } else if (res === "TIED") {
          cellHtml = `<span class="inline-flex items-center justify-center px-1 min-w-[2rem] h-7 rounded-lg bg-amber-100 text-amber-900 border border-amber-300 text-[10px] font-extrabold">TIED</span>`;
        }
        resultCells += `<td class="py-2.5 px-1 text-center border-b border-slate-100">${cellHtml}</td>`;
        runningCells += `<td class="py-1.5 px-1 text-center bg-slate-50/70">${formatRunningCell(run)}</td>`;
      });

      return `
        <div class="rounded-2xl border border-slate-200 overflow-hidden">
          <div class="px-3 sm:px-3.5 py-1.5 sm:py-2 bg-slate-100 border-b border-slate-200 flex items-center justify-between">
            <span class="text-xs font-extrabold uppercase tracking-wider text-slate-700">${escapeHtml(title)}</span>
            <span class="text-[11px] text-slate-500 font-medium">${escapeHtml(rangeLabel)}</span>
          </div>
          <div class="overflow-x-auto">
            <table class="w-full min-w-[340px] sm:min-w-[390px] border-collapse">
              <thead>
                <tr>
                  <th class="py-2 px-2 sm:px-2.5 text-left text-[11px] font-bold text-slate-500 bg-slate-50 border-b border-slate-200 w-14 sm:w-16">Hố</th>
                  ${headerCells}
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td class="py-1 px-2 sm:px-2.5 text-left text-[10px] font-semibold text-slate-400 border-b border-slate-100">Par•SI</td>
                  ${parSiCells}
                </tr>
                <tr>
                  <td class="py-2.5 px-2 sm:px-2.5 text-left text-[11px] font-bold text-slate-600 border-b border-slate-100">Kết quả</td>
                  ${resultCells}
                </tr>
                <tr>
                  <td class="py-1.5 px-2 sm:px-2.5 text-left text-[11px] font-semibold text-slate-500 bg-slate-50/70">Tỷ số</td>
                  ${runningCells}
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      `;
    };

    const upText = MatchPlayEngine.getStartingUpLabel(s.startingUp, shortA, shortB);
    const isDefaultStart = s.startHole === course.defaultStartHole;

    setElHtml(
      "sc-modal-body",
      `
      <div class="rounded-2xl border p-3 sm:p-4 ${bannerBg}">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div class="text-xs font-bold uppercase tracking-wider opacity-85">
              ${s.isFinished ? "KẾT QUẢ CHÍNH THỨC" : s.state === "live" ? "ĐANG THI ĐẤU" : "CHƯA BẮT ĐẦU"}
              ${s.isDormie ? " • DORMIE" : ""}
            </div>
            <div class="text-lg sm:text-2xl font-black mt-0.5">${escapeHtml(s.fullStatus)}</div>
            <div class="text-xs font-semibold opacity-90 mt-1">Chấp đầu trận: ${escapeHtml(upText)}</div>
          </div>
          <div class="text-right">
            <div class="text-2xl sm:text-3xl font-black tabular-nums">${escapeHtml(s.shortStatus)}</div>
            <div class="text-xs font-semibold opacity-85">${escapeHtml(s.thruLabel)}</div>
          </div>
        </div>
      </div>

      <div class="grid grid-cols-3 gap-1.5 sm:gap-2.5 text-center">
        <div class="rounded-2xl p-2 sm:p-3 bg-orange-50/70 border border-orange-200">
          <div class="text-[11px] font-black uppercase text-orange-700">${escapeHtml(shortA)}</div>
          <div class="text-xs font-bold text-slate-800 mt-0.5 leading-snug">${escapeHtml(namesA)}</div>
          <div class="text-xl font-black text-team-a tabular-nums mt-1">${s.winsA} <span class="text-[11px] font-semibold text-slate-500">hố thắng</span></div>
          <div class="text-[10px] font-bold text-slate-500">Tổng HDC: ${s.totalHdcA}</div>
        </div>

        <div class="rounded-2xl p-2 sm:p-3 bg-slate-50 border border-slate-200 flex flex-col justify-center">
          <div class="text-[11px] font-bold text-slate-500 uppercase">HÒA HỐ (TIED)</div>
          <div class="text-2xl font-black text-amber-600 tabular-nums mt-0.5">${s.halved}</div>
          <div class="text-[11px] text-slate-500 font-semibold mt-1">Còn lại: ${s.remaining} hố</div>
        </div>

        <div class="rounded-2xl p-2 sm:p-3 bg-blue-50/70 border border-blue-200">
          <div class="text-[11px] font-black uppercase text-blue-900">${escapeHtml(shortB)}</div>
          <div class="text-xs font-bold text-slate-800 mt-0.5 leading-snug">${escapeHtml(namesB)}</div>
          <div class="text-xl font-black text-blue-900 tabular-nums mt-1">${s.winsB} <span class="text-[11px] font-semibold text-slate-500">hố thắng</span></div>
          <div class="text-[10px] font-bold text-slate-500">Tổng HDC: ${s.totalHdcB}</div>
        </div>
      </div>

      ${buildNineTable(
        isDefaultStart ? course.frontNine.label : `9 Hố Đánh Trước (Xuất phát Hố ${s.startHole})`,
        `Hố ${s.order[0]} → Hố ${s.order[8]}`,
        s.order.slice(0, 9),
        true
      )}
      ${buildNineTable(
        isDefaultStart ? course.backNine.label : "9 Hố Đánh Sau",
        `Hố ${s.order[9]} → Hố ${s.order[17]}`,
        s.order.slice(9, 18),
        false
      )}
    `
    );
    return true;
  }
};
