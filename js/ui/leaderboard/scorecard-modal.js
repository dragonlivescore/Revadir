/**
 * Modal Phiếu Điểm Chi Tiết 18 Hố (Scorecard) cho cả Đấu Gậy (Golfer) lẫn Đối Kháng (Trận đấu).
 */

import { getCourseData } from "../../config/courses.js";
import { MatchPlayEngine } from "../../engines/match-play-engine.js";
import { StrokePlayEngine } from "../../engines/stroke-play-engine.js";
import { DataService } from "../../services/data-service.js";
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
  formatToParColorClass,
  getTeamShort
} from "./helpers.js";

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
    const fmtType = settings.formatType || "stroke_net";
    const isSys36Player = fmtType === "stroke_sys36" || Boolean(golfer.useSystem36);
    const showOverSubRow = fmtType === "stroke_sys36" || (Boolean(golfer.useSystem36) && fmtType !== "stroke_stableford");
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

    // Cố định thứ tự 2 bảng 9 hố theo đúng cấu trúc cụm sân (course.frontNine ở trên, course.backNine ở dưới)
    // bất kể Golfer xuất phát Shotgun ở hố nào; ẩn hoàn toàn dòng SI (Stroke Index).
    const buildNineCardTable = (nineObj, isFront) => {
      const holes = nineObj.holes;
      const sumColLabel = isFront ? "OUT" : "IN";
      const subRowTitle =
        fmtType === "stroke_stableford"
          ? "Điểm Stb"
          : showOverSubRow
            ? "Over"
            : "Net Hố";

      let holeHeaders = "";
      let parCells = "";
      let grossCells = "";
      let subCells = "";
      let halfPlayed = 0;
      let halfParPlayed = 0;
      let halfGross = 0;
      let halfSubMetric = 0;

      holes.forEach((h) => {
        const d = golfer.holeDetails[h.holeNumber];
        const isStart = golfer.startHole === h.holeNumber;
        const isNtp = h.par === 3;

        holeHeaders += `
          <th class="py-2 px-1 text-center text-[11px] font-extrabold border-r border-emerald-800/70 tabular-nums ${
            isStart ? "bg-emerald-800 text-amber-200 ring-1 ring-inset ring-amber-400/70" : "bg-emerald-900 text-white"
          }">
            ${h.holeNumber}
            ${
              isStart
                ? `<span class="block text-[8px] font-black text-amber-300 leading-none mt-0.5">🚩XP</span>`
                : isNtp
                  ? `<span class="block text-[8px] font-bold text-emerald-200/85 leading-none mt-0.5">Par3</span>`
                  : ""
            }
          </th>
        `;
        parCells += `<td class="py-1.5 px-1 text-center text-[11px] font-semibold text-slate-400 bg-slate-100/90 border-r border-slate-100 border-b-2 border-slate-300 tabular-nums">${h.par}</td>`;
        grossCells += `<td class="py-2.5 px-1 text-center bg-white border-r border-slate-100">${renderGolfScoreCell(d)}</td>`;

        let subVal = `<span class="text-slate-300">-</span>`;
        if (d && d.rawGross !== null) {
          halfPlayed++;
          halfParPlayed += h.par;
          halfGross += d.rawGross;
          if (fmtType === "stroke_stableford") {
            const pts = Number(d.stablefordPoints) || 0;
            halfSubMetric += pts;
            subVal = `<span class="text-[11px] ${getStablefordTextColorClass(pts)}">${pts}</span>`;
          } else if (showOverSubRow) {
            const diff = d.rawGross - h.par;
            halfSubMetric += diff;
            subVal = `<span class="text-[11px] ${getOverTextColorClass(diff)}">${formatOverValue(diff)}</span>`;
          } else {
            const netHole = Number(d.netHoleScore) || 0;
            const netDiff = netHole - h.par;
            halfSubMetric += netHole;
            subVal = `<span class="text-[11px] ${getOverTextColorClass(netDiff)}">${netHole}</span>`;
          }
        }
        subCells += `<td class="py-1.5 px-1 text-center bg-emerald-50/60 border-t border-slate-200 border-r border-slate-100 tabular-nums">${subVal}</td>`;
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

      return `
        <div class="rounded-2xl border border-slate-200 overflow-hidden shadow-xs">
          <div class="px-3.5 py-2 bg-slate-100 border-b border-slate-200 flex items-center justify-between">
            <span class="text-xs font-extrabold uppercase tracking-wider text-slate-800">${escapeHtml(nineObj.label)}</span>
            <span class="text-[11px] font-bold text-slate-500">Par ${nineObj.par}</span>
          </div>
          <div class="overflow-x-auto">
            <table class="w-full min-w-[420px] border-collapse">
              <thead>
                <tr>
                  <th class="py-2 px-2.5 text-left text-[11px] font-extrabold text-emerald-100 bg-emerald-900 border-r border-emerald-800/80 w-16">Hố</th>
                  ${holeHeaders}
                  <th class="py-2 px-2 text-center text-[11px] font-black text-amber-300 bg-emerald-950 border-l border-emerald-800 w-12">${sumColLabel}</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td class="py-1.5 px-2.5 text-[11px] font-bold text-slate-400 bg-slate-100/90 border-r border-slate-200/80 border-b-2 border-slate-300">Par</td>
                  ${parCells}
                  <td class="py-1.5 px-2 text-center text-[11px] font-extrabold text-slate-500 bg-slate-200/70 border-l border-slate-300 border-b-2 border-slate-300 tabular-nums">${nineObj.par}</td>
                </tr>
                <tr>
                  <td class="py-2.5 px-2.5 text-xs font-extrabold text-slate-800 bg-white border-r border-slate-100">Gross</td>
                  ${grossCells}
                  <td class="py-2.5 px-2 text-center text-sm font-black text-slate-900 bg-amber-50/70 border-l border-slate-200 tabular-nums">${halfPlayed > 0 ? halfGross : "-"}</td>
                </tr>
                <tr>
                  <td class="py-1.5 px-2.5 text-[11px] font-extrabold text-emerald-900 bg-emerald-50/60 border-t border-slate-200 border-r border-slate-100 whitespace-nowrap">${subRowTitle}</td>
                  ${subCells}
                  <td class="py-1.5 px-2 text-center text-xs font-black bg-emerald-100/70 border-t border-slate-200 border-l border-slate-200 tabular-nums">${sumSubHtml}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      `;
    };

    const transparencyAlerts = [];
    if (golfer.isGrossCapped) {
      transparencyAlerts.push(
        `• <strong>Áp dụng Điểm Trần (Max Score Cap):</strong> Tổng Gross thực tế <strong>${golfer.rawGrossTotal} gậy</strong> → Gross điều chỉnh tính Net: <strong>${golfer.adjustedGrossTotal} gậy</strong> (${golfer.cappedHolesCount} hố chạm trần).`
      );
    }
    if (golfer.isNetCut) {
      transparencyAlerts.push(
        `• <strong>Áp dụng Cắt Âm (${escapeHtml(golfer.divisionName)}):</strong> Điểm Net thực tế <strong>${golfer.rawNet}</strong> vượt mức cắt âm (${golfer.divisionNegCutLimit}) → Điểm Net xét bảng cá nhân chốt ở <strong>${golfer.officialNet}</strong> (không cắt âm khi xét giải Best Net).`
      );
    }

    const isBestNetWinner = golfer.prizeBadge?.code === "BEST_NET" && fmtType !== "stroke_stableford";
    const netCardTitle =
      fmtType === "stroke_stableford"
        ? "ĐIỂM STABLEFORD"
        : fmtType === "stroke_sys36"
          ? "NET SYSTEM 36"
          : isBestNetWinner
            ? "NET BEST NET"
            : "NET XÉT GIẢI";
    const netCardMain =
      golfer.played === 0
        ? "-"
        : fmtType === "stroke_stableford"
          ? `${golfer.stablefordTotal} đ`
          : golfer.isFinished
            ? isBestNetWinner
              ? `${golfer.rawNet} (${golfer.rawNetToParText || golfer.netToParText})`
              : `${golfer.officialNet} (${golfer.netToParText})`
            : `${golfer.netToParText}`;

    const hdcCardMain = isSys36Player
      ? golfer.isFinished
        ? `${golfer.sys36Hdc}`
        : "-"
      : String(golfer.inputHdc);

    setElHtml(
      "sc-modal-body",
      `
      <div class="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-center">
        <div class="rounded-2xl p-3 bg-slate-900 text-white">
          <div class="text-[10px] font-bold uppercase text-slate-400">GROSS THỰC TẾ</div>
          <div class="text-2xl font-black tabular-nums mt-0.5">${golfer.played > 0 ? golfer.rawGrossTotal : "-"}</div>
          <div class="text-xs font-bold text-amber-300">${escapeHtml(golfer.grossToParText)} (${escapeHtml(golfer.thruLabel)})</div>
        </div>
        <div class="rounded-2xl p-3 bg-slate-50 border border-slate-200">
          <div class="text-[10px] font-bold uppercase text-slate-500">${isSys36Player ? "HDC SYSTEM 36" : "COURSE HDC"}</div>
          <div class="text-xl font-black text-slate-900 tabular-nums mt-1">${escapeHtml(hdcCardMain)}</div>
          <div class="text-[11px] font-semibold text-slate-500">${escapeHtml(formatDivisionDisplay(golfer.divisionName))} • ${escapeHtml(course.name)}</div>
        </div>
        <div class="rounded-2xl p-3 bg-emerald-50 border border-emerald-200">
          <div class="text-[10px] font-bold uppercase text-emerald-800">${netCardTitle}</div>
          <div class="text-xl font-black text-emerald-950 tabular-nums mt-1">${escapeHtml(netCardMain)}</div>
          ${golfer.isGrossCapped ? `<div class="text-[11px] font-semibold text-emerald-700 mt-0.5">Gross trần: ${golfer.adjustedGrossTotal}</div>` : ""}
        </div>
        <div class="rounded-2xl p-3 bg-amber-50 border border-amber-200 flex flex-col items-center justify-center">
          <div class="text-[10px] font-bold uppercase text-amber-800 mb-1">DANH HIỆU</div>
          ${renderPrizeBadgeHTML(golfer.prizeBadge)}
        </div>
      </div>

      ${
        transparencyAlerts.length > 0
          ? `<div class="rounded-xl bg-amber-50 border border-amber-300 p-3 text-xs text-amber-950 space-y-1 leading-relaxed">${transparencyAlerts.join("<br/>")}</div>`
          : ""
      }

      <div class="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 rounded-xl bg-slate-50 border border-slate-200 text-xs font-bold">
        <span class="inline-flex items-center gap-1.5"><span class="golf-sym-eagle !w-5 !h-5 !text-[10px]">E</span> Eagle-: ${golfer.symbolCounts.eagle}</span>
        <span class="inline-flex items-center gap-1.5"><span class="golf-sym-birdie !w-5 !h-5 !text-[10px]">B</span> Birdie: ${golfer.symbolCounts.birdie}</span>
        <span class="inline-flex items-center gap-1.5"><span class="golf-sym-par !w-5 !h-5 !text-[10px]">P</span> Par: ${golfer.symbolCounts.par}</span>
        <span class="inline-flex items-center gap-1.5"><span class="golf-sym-bogey !w-5 !h-5 !text-[10px]">+1</span> Bogey: ${golfer.symbolCounts.bogey}</span>
        <span class="inline-flex items-center gap-1.5"><span class="golf-sym-double !w-5 !h-5 !text-[10px]">+2</span> Double+: ${golfer.symbolCounts.double}</span>
        ${
          isSys36Player
            ? `<span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg bg-indigo-50 border border-indigo-200 text-indigo-900 font-extrabold tabular-nums">Điểm S36: ${golfer.sys36PointsTotal}</span>`
            : ""
        }
      </div>

      ${buildNineCardTable(course.frontNine, true)}
      ${buildNineCardTable(course.backNine, false)}
    `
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
          <div class="px-3.5 py-2 bg-slate-100 border-b border-slate-200 flex items-center justify-between">
            <span class="text-xs font-extrabold uppercase tracking-wider text-slate-700">${escapeHtml(title)}</span>
            <span class="text-[11px] text-slate-500 font-medium">${escapeHtml(rangeLabel)}</span>
          </div>
          <div class="overflow-x-auto">
            <table class="w-full min-w-[390px] border-collapse">
              <thead>
                <tr>
                  <th class="py-2 px-2.5 text-left text-[11px] font-bold text-slate-500 bg-slate-50 border-b border-slate-200 w-16">Hố</th>
                  ${headerCells}
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td class="py-1 px-2.5 text-left text-[10px] font-semibold text-slate-400 border-b border-slate-100">Par•SI</td>
                  ${parSiCells}
                </tr>
                <tr>
                  <td class="py-2.5 px-2.5 text-left text-[11px] font-bold text-slate-600 border-b border-slate-100">Kết quả</td>
                  ${resultCells}
                </tr>
                <tr>
                  <td class="py-1.5 px-2.5 text-left text-[11px] font-semibold text-slate-500 bg-slate-50/70">Tỷ số</td>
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
      <div class="rounded-2xl border p-4 ${bannerBg}">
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

      <div class="grid grid-cols-3 gap-2.5 text-center">
        <div class="rounded-2xl p-3 bg-orange-50/70 border border-orange-200">
          <div class="text-[11px] font-black uppercase text-orange-700">${escapeHtml(shortA)}</div>
          <div class="text-xs font-bold text-slate-800 mt-0.5 leading-snug">${escapeHtml(namesA)}</div>
          <div class="text-xl font-black text-team-a tabular-nums mt-1">${s.winsA} <span class="text-[11px] font-semibold text-slate-500">hố thắng</span></div>
          <div class="text-[10px] font-bold text-slate-500">Tổng HDC: ${s.totalHdcA}</div>
        </div>

        <div class="rounded-2xl p-3 bg-slate-50 border border-slate-200 flex flex-col justify-center">
          <div class="text-[11px] font-bold text-slate-500 uppercase">HÒA HỐ (TIED)</div>
          <div class="text-2xl font-black text-amber-600 tabular-nums mt-0.5">${s.halved}</div>
          <div class="text-[11px] text-slate-500 font-semibold mt-1">Còn lại: ${s.remaining} hố</div>
        </div>

        <div class="rounded-2xl p-3 bg-blue-50/70 border border-blue-200">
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
