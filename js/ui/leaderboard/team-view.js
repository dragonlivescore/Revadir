/**
 * Giao diện Tab Giải Đồng Đội (Stroke Play Team Competition) cho Desktop, Mobile & TV Mode.
 * Hiển thị Bảng Tổng Sắp CLB (Top 9 Net & Tổng HDC) và Chi tiết 12 VĐV từng CLB / từng Bảng A-B-C.
 */

import { escapeHtml, escapeJsStr } from "../../utils/dom.js";
import {
  renderClubLogoImgHTML,
  formatToParColorClass,
  formatMobileToParColorClass
} from "./helpers.js";
import {
  resetElementCache,
  patchHtmlIfChanged,
  patchTextIfChanged,
  patchClassIfChanged,
  patchKeyedCells,
  patchKeyedSlots,
  patchKeyedList
} from "./keyed-patcher.js";

function findTeamSlotElement(root, slotKey) {
  if (!root) return null;
  if (typeof root.querySelector === "function") {
    return root.querySelector(`[data-slot-key="${slotKey}"]`);
  }
  const walk = (node) => {
    const children = node?.children;
    if (!children) return null;
    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      const key = child.dataset?.slotKey ?? child.getAttribute?.("data-slot-key");
      if (key === slotKey) return child;
      const deep = walk(child);
      if (deep) return deep;
    }
    return null;
  };
  return walk(root);
}

function buildTeamStandingVersion(team, divisions) {
  let ver =
    `${team.clubKey ?? ""}|${team.clubName ?? ""}|${team.logoUrl ?? ""}|${team.rank ?? ""}|${team.rankLabel ?? ""}|` +
    `${team.award?.label ?? ""}|${team.award?.tier ?? ""}|${team.needsDrawLot ? 1 : 0}|${team.tieBreakNote ?? ""}|` +
    `${team.rosterCount ?? ""}|${team.targetRosterTotal ?? ""}|${team.countedTotal ?? ""}|${team.targetCountedTotal ?? ""}|` +
    `${team.isAllCountedFinished ? 1 : 0}|${team.totalOfficialNet ?? ""}|${team.totalNetToPar ?? ""}|` +
    `${team.totalNetToParText ?? ""}|${team.totalProjectedNet ?? ""}|${team.totalTeamHdc ?? ""}|` +
    `${team.isFullRosterFinished ? 1 : 0}|${team.progressLabel ?? ""}|D:`;
  for (let i = 0; i < divisions.length; i++) {
    const d = divisions[i];
    const dr = team.divisions.find((x) => x.code === d.code);
    ver += dr
      ? `${d.code}^${dr.countedCount}^${dr.targetCounted}^${dr.isAllCountedFinished ? 1 : 0}^${dr.totalOfficialNet ?? ""}^${dr.totalNetToPar ?? ""}^${dr.totalNetToParText ?? ""}^${dr.totalTeamHdc ?? ""}^${dr.totalProjectedNet ?? ""};`
      : `${d.code}^-;`;
  }
  return ver;
}

function buildTeamDesktopCells(team, divisions) {
  const clubInfo = { name: team.clubName, logoUrl: team.logoUrl };
  const primaryNetText =
    team.countedTotal > 0
      ? team.isAllCountedFinished
        ? String(team.totalOfficialNet)
        : team.totalNetToParText
      : "-";
  const primaryNetSub =
    team.countedTotal > 0
      ? team.isAllCountedFinished
        ? `${team.totalNetToParText} (Chính thức)`
        : `Tạm tính: ${team.totalProjectedNet}`
      : "Chưa có điểm";
  const netCls =
    team.countedTotal <= 0
      ? "text-slate-400"
      : team.isAllCountedFinished
        ? "text-emerald-800 font-black"
        : formatToParColorClass(team.totalNetToPar, 1);

  const cells = [
    {
      key: "rank",
      className: "py-3.5 px-3 text-center align-middle",
      html: renderTeamRankBadge(team)
    },
    {
      key: "club",
      className: "py-3.5 px-3 align-middle",
      html: `
        <div class="flex items-center gap-3 min-w-0">
          ${
            clubInfo.logoUrl
              ? renderClubLogoImgHTML(clubInfo, "h-12 w-16 sm:h-14 sm:w-[72px]")
              : `<div class="w-12 h-12 rounded-xl bg-emerald-100 text-emerald-800 flex items-center justify-center font-black text-sm shrink-0">${escapeHtml(team.clubName.slice(0, 2).toUpperCase())}</div>`
          }
          <div class="min-w-0">
            <div class="flex items-center gap-2 flex-wrap">
              <span class="text-sm sm:text-base font-black text-slate-900 tv-section-title">${escapeHtml(team.clubName)}</span>
              ${renderTeamAwardPill(team)}
            </div>
            ${
              team.tieBreakNote
                ? `<div class="text-[11px] font-bold ${team.needsDrawLot ? "text-rose-700" : "text-indigo-700"} mt-0.5">${escapeHtml(team.tieBreakNote)}</div>`
                : `<div class="text-[11px] text-slate-500 tv-subtext font-semibold mt-0.5">Đội hình: ${team.rosterCount}/${team.targetRosterTotal} VĐV • Tính điểm: ${team.countedTotal}/${team.targetCountedTotal}</div>`
            }
          </div>
        </div>
      `
    }
  ];

  divisions.forEach((d) => {
    const divRes = team.divisions.find((x) => x.code === d.code);
    cells.push({
      key: `div_${d.code}`,
      className: "py-3.5 px-2.5 text-center align-middle",
      html: renderDivSubCell(divRes)
    });
  });

  cells.push(
    {
      key: "totalNet",
      className: "py-3.5 px-3 text-center align-middle bg-emerald-50/40",
      html: `
        <div class="text-lg sm:text-xl font-black tabular-nums leading-none ${netCls}">${escapeHtml(primaryNetText)}</div>
        <div class="text-[10.5px] font-bold text-slate-500 tv-subtext mt-1 tabular-nums">${escapeHtml(primaryNetSub)}</div>
      `
    },
    {
      key: "totalHdc",
      className: "py-3.5 px-3 text-center align-middle",
      html: `
        <div class="text-sm sm:text-base font-black text-slate-800 tabular-nums">${team.totalTeamHdc !== null ? escapeHtml(String(team.totalTeamHdc)) : "-"}</div>
        <div class="text-[10px] font-semibold text-slate-400">Top ${team.targetCountedTotal}</div>
      `
    },
    {
      key: "progress",
      className: "py-3.5 px-3 text-center align-middle",
      html: `
        <span class="inline-flex items-center px-2.5 py-1 rounded-lg text-[11px] font-extrabold whitespace-nowrap ${
          team.isFullRosterFinished
            ? "bg-emerald-100 text-emerald-900"
            : team.countedTotal > 0
              ? "bg-amber-100 text-amber-950"
              : "bg-slate-100 text-slate-500"
        }">
          ${escapeHtml(team.progressLabel)}
        </span>
      `
    }
  );

  return cells;
}

function buildTeamMobileCardSlots(team, divisions) {
  const clubInfo = { name: team.clubName, logoUrl: team.logoUrl };
  const primaryNetText =
    team.countedTotal > 0
      ? team.isAllCountedFinished
        ? String(team.totalOfficialNet)
        : team.totalNetToParText
      : "-";
  const netCls =
    team.countedTotal <= 0
      ? "text-slate-400"
      : team.isAllCountedFinished
        ? "text-emerald-800"
        : formatMobileToParColorClass(team.totalNetToPar, 1);
  const mobileDivCols =
    divisions.length <= 2 ? "grid-cols-2" : divisions.length === 3 ? "grid-cols-3" : "grid-cols-2 sm:grid-cols-4";

  const topHtml = `
    <div class="flex items-center gap-2.5 min-w-0">
      ${renderTeamRankBadge(team)}
      ${clubInfo.logoUrl ? renderClubLogoImgHTML(clubInfo, "h-11 w-14") : ""}
      <div class="min-w-0">
        <div class="text-sm font-black text-slate-900 truncate">${escapeHtml(team.clubName)}</div>
        <div class="mt-0.5 flex flex-wrap items-center gap-1">${renderTeamAwardPill(team)}</div>
      </div>
    </div>
    <div class="text-right shrink-0">
      <div class="text-xl font-black tabular-nums leading-none ${netCls}">${escapeHtml(primaryNetText)}</div>
      <div class="text-[10px] font-bold text-slate-500 mt-0.5 tabular-nums">
        ${team.countedTotal > 0 ? (team.isAllCountedFinished ? `${team.totalNetToParText} • HDC ${team.totalTeamHdc}` : `Tạm ${team.totalProjectedNet} • HDC ${team.totalTeamHdc}`) : "Chưa đấu"}
      </div>
    </div>
  `;

  const tieNoteHtml = team.tieBreakNote
    ? `<div class="rounded-lg px-2.5 py-1 text-[11px] font-bold ${team.needsDrawLot ? "bg-rose-50 text-rose-800 border border-rose-200" : "bg-indigo-50 text-indigo-800 border border-indigo-200"}">${escapeHtml(team.tieBreakNote)}</div>`
    : "";

  const divsHtml = divisions
    .map((d) => {
      const dr = team.divisions.find((x) => x.code === d.code);
      const val =
        dr && dr.countedCount > 0
          ? dr.isAllCountedFinished
            ? String(dr.totalOfficialNet)
            : dr.totalNetToParText
          : "-";
      return `
        <div class="rounded-xl bg-slate-50 border border-slate-200/80 px-2 py-1.5 text-center">
          <div class="text-[10px] font-black text-slate-500 uppercase">${escapeHtml(d.name)}</div>
          <div class="text-sm font-black text-slate-900 tabular-nums mt-0.5">${escapeHtml(val)}</div>
          <div class="text-[9.5px] font-semibold text-slate-400 tabular-nums">${dr ? `${dr.countedCount}/${dr.targetCounted}` : "0"} VĐV</div>
        </div>
      `;
    })
    .join("");

  const footerHtml = `
    <span>Đội hình: ${team.rosterCount}/${team.targetRosterTotal} VĐV</span>
    <span>${escapeHtml(team.progressLabel)}</span>
  `;

  return [
    { key: "top", html: topHtml },
    { key: "tie", className: team.tieBreakNote ? "" : "hidden", html: tieNoteHtml },
    { key: "divs", className: `grid ${mobileDivCols} gap-1.5`, html: divsHtml },
    { key: "footer", html: footerHtml }
  ];
}

function renderTeamRankBadge(team) {
  if (team.rank === null) {
    return `<span class="inline-flex items-center justify-center w-8 h-8 rounded-xl bg-slate-100 text-slate-400 font-black text-sm">-</span>`;
  }
  if (team.rank === 1) {
    return `<span class="inline-flex items-center justify-center w-9 h-9 rounded-xl bg-gradient-to-br from-amber-300 via-yellow-400 to-amber-500 text-slate-950 font-black text-base shadow-sm ring-2 ring-amber-200">${escapeHtml(team.rankLabel)}</span>`;
  }
  if (team.rank === 2) {
    return `<span class="inline-flex items-center justify-center w-9 h-9 rounded-xl bg-gradient-to-br from-slate-200 to-slate-300 text-slate-900 font-black text-base shadow-sm">${escapeHtml(team.rankLabel)}</span>`;
  }
  if (team.rank === 3) {
    return `<span class="inline-flex items-center justify-center w-9 h-9 rounded-xl bg-gradient-to-br from-orange-200 to-amber-300 text-amber-950 font-black text-base shadow-sm">${escapeHtml(team.rankLabel)}</span>`;
  }
  return `<span class="inline-flex items-center justify-center w-8 h-8 rounded-xl bg-slate-100 text-slate-700 font-black text-sm">${escapeHtml(team.rankLabel)}</span>`;
}

function renderTeamAwardPill(team) {
  if (!team.award) return "";
  if (team.needsDrawLot) {
    return `<span class="inline-flex items-center px-2 py-0.5 rounded-full bg-rose-100 text-rose-800 border border-rose-300 text-[10px] font-black">${escapeHtml(team.award.label)}</span>`;
  }
  if (team.award.tier === "gold") {
    return `<span class="inline-flex items-center px-2 py-0.5 rounded-full bg-amber-100 text-amber-950 border border-amber-300 text-[10px] font-black">${escapeHtml(team.award.label)}</span>`;
  }
  if (team.award.tier === "silver") {
    return `<span class="inline-flex items-center px-2 py-0.5 rounded-full bg-slate-200 text-slate-900 border border-slate-300 text-[10px] font-black">${escapeHtml(team.award.label)}</span>`;
  }
  if (team.award.tier === "bronze") {
    return `<span class="inline-flex items-center px-2 py-0.5 rounded-full bg-orange-100 text-orange-950 border border-orange-300 text-[10px] font-black">${escapeHtml(team.award.label)}</span>`;
  }
  return "";
}

function renderDivSubCell(divRes) {
  if (!divRes || divRes.countedCount <= 0) {
    return `<span class="text-slate-400 font-semibold text-xs">-</span>`;
  }
  const primaryText = divRes.isAllCountedFinished
    ? String(divRes.totalOfficialNet)
    : divRes.totalNetToParText;
  const subText = divRes.isAllCountedFinished
    ? `${divRes.totalNetToParText} • HDC ${divRes.totalTeamHdc}`
    : `${divRes.countedCount}/${divRes.targetCounted} VĐV • Tạm ${divRes.totalProjectedNet}`;
  const cls = divRes.isAllCountedFinished
    ? "text-slate-900 font-black"
    : formatToParColorClass(divRes.totalNetToPar, 1);

  return `
    <div class="leading-tight">
      <div class="text-sm sm:text-base tabular-nums ${cls}">${escapeHtml(primaryText)}</div>
      <div class="text-[10px] text-slate-500 tv-subtext font-semibold tabular-nums mt-0.5">${escapeHtml(subText)}</div>
    </div>
  `;
}

function renderMemberRowHTML(m) {
  const isCounted = m.role === "counted";
  const isDropped = m.role === "dropped";
  const isExcluded = m.role === "excluded";

  const rowBgCls = isCounted
    ? "bg-emerald-50/75 hover:bg-emerald-100/70 border-emerald-200/80"
    : isExcluded
      ? "bg-rose-50/60 border-rose-200/70 opacity-75"
      : isDropped
        ? "bg-slate-50/80 hover:bg-slate-100/80 border-slate-200/70 opacity-75"
        : "bg-white hover:bg-slate-50 border-slate-200/70";

  const roleBadgeHtml = isCounted
    ? `<span class="px-1.5 py-0.5 rounded-md bg-emerald-600 text-white text-[9.5px] font-black whitespace-nowrap">✓ Tính điểm</span>`
    : isDropped
      ? `<span class="px-1.5 py-0.5 rounded-md bg-slate-200 text-slate-600 text-[9.5px] font-extrabold whitespace-nowrap">Bỏ điểm</span>`
      : isExcluded
        ? `<span class="px-1.5 py-0.5 rounded-md bg-rose-600 text-white text-[9.5px] font-black whitespace-nowrap">OB</span>`
        : `<span class="px-1.5 py-0.5 rounded-md bg-slate-100 text-slate-400 text-[9.5px] font-bold whitespace-nowrap">Chưa đấu</span>`;

  const hdcCellHtml = m.isHdcCapped
    ? `<span class="inline-flex items-center gap-0.5 font-black text-amber-800" title="Áp trần Điều lệ II.1.3: HDC gốc ${m.originalHdc} → trần bảng = ${m.teamHdc}">${m.teamHdc}*<span class="text-[9.5px] font-bold text-amber-700 bg-amber-100 px-1 rounded">(${m.originalHdc}→${m.teamHdc})</span></span>`
    : `<span class="font-bold text-slate-700">${m.teamHdc}</span>`;

  const netPrimary =
    m.played > 0
      ? m.isFinished
        ? String(m.teamNet)
        : m.teamNetToParText
      : "-";

  const netSub =
    m.played > 0
      ? m.isFinished
        ? `(${m.teamNetToParText})`
        : `Tạm ${m.projectedTeamNet}`
      : "";

  const netColorCls =
    m.played <= 0
      ? "text-slate-300"
      : isDropped
        ? "text-slate-500 line-through"
        : m.isFinished
          ? "text-emerald-800 font-black"
          : formatToParColorClass(m.teamNetToPar, m.played);

  return `
    <div onclick="App.openGolferScorecard('${escapeJsStr(m.id)}')"
      class="cursor-pointer rounded-xl border px-2.5 py-2 transition flex items-center justify-between gap-2 ${rowBgCls}">
      <div class="min-w-0 flex-1">
        <div class="flex items-center gap-1.5 flex-wrap">
          <span class="text-xs sm:text-sm font-extrabold ${isExcluded ? "line-through text-rose-700" : "text-slate-900"} truncate">${escapeHtml(m.name)}</span>
          ${roleBadgeHtml}
        </div>
        <div class="text-[10.5px] text-slate-500 font-semibold mt-0.5 flex items-center gap-1.5 flex-wrap">
          <span>${escapeHtml(m.flightName || "")}</span>
          <span>•</span>
          <span>HDC: ${hdcCellHtml}</span>
          <span>•</span>
          <span class="${m.isFinished ? "text-emerald-700 font-extrabold" : ""}">${escapeHtml(m.thruLabel)}</span>
          ${m.played > 0 ? `<span>• Gross <strong class="text-slate-800">${m.rawGrossTotal}</strong></span>` : ""}
        </div>
      </div>
      <div class="text-right shrink-0 tabular-nums">
        <div class="text-sm sm:text-base font-black leading-none ${netColorCls}">${escapeHtml(netPrimary)}</div>
        ${netSub ? `<div class="text-[10px] font-bold text-slate-500 mt-0.5">${escapeHtml(netSub)}</div>` : ""}
      </div>
    </div>
  `;
}

export const strokeTeamViewMixin = {
  buildTeamHeroSpotlightCards(teamEval) {
    if (!teamEval || !teamEval.enabled) return [];
    const topTeams = (teamEval.teams || []).slice(0, 4);
    if (topTeams.length === 0) {
      return [
        {
          eyebrow: "🏆 GIẢI ĐỒNG ĐỘI",
          accent: "border-emerald-400/35 bg-white/5 text-emerald-200",
          clubName: "Chưa có dữ liệu CLB",
          logoUrl: "",
          metric: "Vào Admin để đánh dấu VĐV",
          subText: ""
        }
      ];
    }

    const accentByIdx = [
      "border-amber-400/55 bg-amber-500/15 text-amber-200",
      "border-slate-300/40 bg-white/10 text-slate-200",
      "border-orange-400/40 bg-orange-500/10 text-orange-200",
      "border-emerald-400/35 bg-white/5 text-emerald-200"
    ];

    return topTeams.map((team, idx) => {
      const eyebrow =
        team.award?.label ||
        (team.rank ? `HẠNG ${team.rank}` : `ĐỘI #${idx + 1}`);
      let metric = "Chưa có điểm";
      if (team.countedTotal > 0) {
        metric = team.isAllCountedFinished
          ? `Net ${team.totalOfficialNet} (${team.totalNetToParText})`
          : `Net ${team.totalNetToParText} (Tạm ${team.totalProjectedNet})`;
      }
      const subText =
        team.countedTotal > 0
          ? `Tổng HDC: ${team.totalTeamHdc} • ${team.finishedMembersCount}/${team.rosterCount || team.targetRosterTotal} xong`
          : `${team.rosterCount}/${team.targetRosterTotal} VĐV`;

      return {
        eyebrow,
        accent: accentByIdx[idx] || accentByIdx[3],
        clubKey: team.clubKey,
        clubName: team.clubName,
        logoUrl: team.logoUrl,
        metric,
        subText
      };
    });
  },

  renderStrokeTeamCompetition(app, options = {}) {
    const panel = document.getElementById("stroke-team-panel");
    if (!panel || !app.state.evaluation) return;
    const forceFullRender = Boolean(options?.forceFullRender);

    const teamEval = app.state.evaluation.teamCompetition;
    if (!teamEval || !teamEval.enabled) {
      panel.classList.add("hidden");
      if (panel.dataset) {
        delete panel.dataset.shellMode;
        delete panel.dataset.divisionsSig;
      }
      patchHtmlIfChanged(panel, "");
      return;
    }

    panel.classList.remove("hidden");

    const teams = teamEval.teams || [];
    const divisions = teamEval.divisions || [];
    const cfg = teamEval.config;
    const viewMode = app.state.strokeTeamViewMode === "by_division" ? "by_division" : "by_club";
    const clubFilter = app.state.strokeTeamClubFilter || "all";

    if (teams.length === 0 || teamEval.totalAssignedGolfers === 0) {
      if (panel.dataset) {
        delete panel.dataset.shellMode;
        delete panel.dataset.divisionsSig;
      }
      const showAdminCta = !app?.state?.tvMode && Boolean(app?.state?.adminUnlocked || app?.state?.systemAdminLoggedIn);
      const emptyHtml = `
        <div class="text-center py-14 px-6 bg-white tv-surface rounded-2xl border border-slate-200 shadow-sm space-y-3">
          <div class="w-14 h-14 rounded-2xl bg-emerald-50 text-emerald-700 flex items-center justify-center mx-auto text-2xl">🏆</div>
          <h4 class="text-base font-extrabold text-slate-900 tv-section-title">Chưa có danh sách VĐV thi đấu ${escapeHtml(cfg.title)}</h4>
          <p class="text-xs sm:text-sm text-slate-500 tv-subtext max-w-xl mx-auto leading-relaxed">
            ${
              showAdminCta
                ? `Vào trang <strong>Admin</strong> → mục <strong>Chọn Nhanh Đội Hình Đồng Đội</strong> (hoặc điền cột <code>Đồng Đội (A/B/C)</code> trong file Excel mẫu) để đánh dấu <strong>${teamEval.targetRosterTotal} VĐV chính thức</strong> cho từng CLB.`
                : "Danh sách đội hình VĐV chính thức của các CLB đang được Ban Tổ Chức cập nhật."
            }
          </p>
          <div class="tv-hide flex flex-wrap items-center justify-center gap-2 pt-1">
            ${showAdminCta ? `<button type="button" onclick="App.openPinModal('admin')" class="px-4 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs sm:text-sm font-extrabold shadow-sm transition">Mở Trang Quản Trị (Admin)</button>` : ""}
            <button type="button" onclick="App.setStrokeCompetitionTab('individual')" class="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs sm:text-sm font-bold transition">← Quay lại Giải Cá Nhân</button>
          </div>
        </div>
      `;
      patchHtmlIfChanged(panel, emptyHtml);
      return;
    }

    const divisionsSig = divisions
      .map((d) => `${d.code}:${d.name}:${d.minHdc}:${d.maxHdc}:${teamEval.countBestPerDiv}:${teamEval.targetCountedTotal}`)
      .join("|");
    const needsShell =
      forceFullRender ||
      panel.dataset?.shellMode !== "team_standings" ||
      panel.dataset?.divisionsSig !== divisionsSig;

    if (needsShell) {
      resetElementCache(panel);
      panel.innerHTML = `
        <!-- TẦNG 1: BẢNG TỔNG SẮP ĐỒNG ĐỘI -->
        <section class="bg-white tv-surface rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
          <div class="px-4 py-3.5 bg-gradient-to-r from-[#071a16] via-[#0b2a23] to-[#071a16] text-white flex flex-wrap items-center justify-between gap-2">
            <div>
              <div class="text-[10px] font-black tracking-[0.18em] uppercase text-emerald-300">BẢNG TỔNG SẮP ĐỒNG ĐỘI</div>
              <h2 data-slot-key="team-title" class="text-base sm:text-lg font-black text-white mt-0.5"></h2>
            </div>
          </div>

          <!-- Desktop / TV Standings Table -->
          <div class="hidden md:block overflow-x-auto tv-team-scroll-viewport">
            <table class="w-full text-left border-collapse">
              <thead>
                <tr class="bg-slate-100/90 tv-surface-muted border-b border-slate-200 text-[11px] font-black uppercase text-slate-600">
                  <th class="py-2.5 px-3 text-center w-16">Hạng</th>
                  <th class="py-2.5 px-3">CLB / Đội</th>
                  ${divisions
                    .map(
                      (d) =>
                        `<th class="py-2.5 px-2.5 text-center">${escapeHtml(d.name)}<span class="block text-[9.5px] font-bold text-slate-400 normal-case">Top ${teamEval.countBestPerDiv} (${d.minHdc}–${d.maxHdc})</span></th>`
                    )
                    .join("")}
                  <th class="py-2.5 px-3 text-center bg-emerald-50/70 text-emerald-900">Tổng Net<span class="block text-[9.5px] font-bold text-emerald-700 normal-case">Top ${teamEval.targetCountedTotal} VĐV</span></th>
                  <th class="py-2.5 px-3 text-center">Tổng HDC<span class="block text-[9.5px] font-bold text-slate-400 normal-case">Phân xử hòa</span></th>
                  <th class="py-2.5 px-3 text-center">Tiến độ</th>
                </tr>
              </thead>
              <tbody data-slot-key="team-desktop-tbody"></tbody>
            </table>
          </div>

          <!-- Mobile Standings Cards -->
          <div data-slot-key="team-mobile-cards" class="md:hidden p-3 space-y-2.5 bg-slate-50/70"></div>
        </section>

        <!-- TẦNG 2: CHI TIẾT ĐỘI HÌNH TỪNG CLB / TỪNG BẢNG -->
        <div data-slot-key="team-detail-controls" class="tv-hide"></div>
        <div data-slot-key="team-detail-body" class="tv-hide space-y-4"></div>
      `;
      if (panel.dataset) {
        panel.dataset.shellMode = "team_standings";
        panel.dataset.divisionsSig = divisionsSig;
      }
    }

    patchTextIfChanged(
      findTeamSlotElement(panel, "team-title"),
      `🏆 ${cfg.title} (${teams.length} Đội • ${teamEval.totalAssignedGolfers} VĐV)`
    );

    const desktopTbody = findTeamSlotElement(panel, "team-desktop-tbody");
    const mobileCardsWrap = findTeamSlotElement(panel, "team-mobile-cards");
    const getTeamKey = (team) => `team:${team.clubKey || team.clubName}`;
    const getTeamVersion = (team) => buildTeamStandingVersion(team, divisions);

    const desktopStats = desktopTbody
      ? patchKeyedList(desktopTbody, teams, {
          getKey: getTeamKey,
          getItemVersion: getTeamVersion,
          forceFullRebuild: forceFullRender,
          createNode: (team) => {
            const tr = document.createElement("tr");
            const isFirst = team.rank === 1 && team.countedTotal > 0;
            tr.className = `border-b border-slate-100 tv-divider transition ${isFirst ? "bg-amber-50/55" : "hover:bg-slate-50/70"}`;
            patchKeyedCells(tr, buildTeamDesktopCells(team, divisions));
            return tr;
          },
          patchNode: (tr, team) => {
            const isFirst = team.rank === 1 && team.countedTotal > 0;
            const clsChanged = patchClassIfChanged(
              tr,
              `border-b border-slate-100 tv-divider transition ${isFirst ? "bg-amber-50/55" : "hover:bg-slate-50/70"}`
            );
            const cellRes = patchKeyedCells(tr, buildTeamDesktopCells(team, divisions));
            return {
              mutated: clsChanged || cellRes.mutated,
              cellsPatched: cellRes.cellsPatched
            };
          }
        })
      : null;

    const mobileStats = mobileCardsWrap
      ? patchKeyedList(mobileCardsWrap, teams, {
          getKey: getTeamKey,
          getItemVersion: getTeamVersion,
          forceFullRebuild: forceFullRender,
          createNode: (team) => {
            const card = document.createElement("article");
            const isFirst = team.rank === 1 && team.countedTotal > 0;
            card.className = `rounded-2xl border p-3.5 space-y-3 shadow-xs ${
              isFirst ? "border-amber-300 bg-amber-50/40" : "border-slate-200 bg-white"
            }`;
            card.innerHTML = `
              <div data-slot-key="top" class="flex items-start justify-between gap-2.5"></div>
              <div data-slot-key="tie" class="hidden"></div>
              <div data-slot-key="divs"></div>
              <div data-slot-key="footer" class="flex items-center justify-between text-[11px] text-slate-500 font-semibold pt-1 border-t border-slate-100"></div>
            `;
            patchKeyedSlots(card, buildTeamMobileCardSlots(team, divisions));
            return card;
          },
          patchNode: (card, team) => {
            const isFirst = team.rank === 1 && team.countedTotal > 0;
            const clsChanged = patchClassIfChanged(
              card,
              `rounded-2xl border p-3.5 space-y-3 shadow-xs ${
                isFirst ? "border-amber-300 bg-amber-50/40" : "border-slate-200 bg-white"
              }`
            );
            const slotRes = patchKeyedSlots(card, buildTeamMobileCardSlots(team, divisions));
            return {
              mutated: clsChanged || slotRes.mutated,
              cellsPatched: slotRes.slotsPatched
            };
          }
        })
      : null;

    this._lastTeamPatchStats = {
      desktop: desktopStats,
      mobile: mobileStats
    };

    if (app.state.tvMode) {
      return;
    }

    const detailControlsHtml = `
      <div class="flex flex-wrap items-center justify-between gap-2.5">
        <div class="inline-flex p-1 rounded-xl bg-slate-200/80 border border-slate-300/60">
          <button type="button" onclick="App.setStrokeTeamViewMode('by_club')"
            class="px-3 py-1.5 rounded-lg text-xs font-extrabold transition ${
              viewMode === "by_club" ? "bg-slate-900 text-amber-300 shadow-xs" : "text-slate-600 hover:text-slate-900"
            }">
            👥 Chi tiết theo CLB
          </button>
          <button type="button" onclick="App.setStrokeTeamViewMode('by_division')"
            class="px-3 py-1.5 rounded-lg text-xs font-extrabold transition ${
              viewMode === "by_division" ? "bg-slate-900 text-amber-300 shadow-xs" : "text-slate-600 hover:text-slate-900"
            }">
            📊 So sánh theo Bảng (${escapeHtml(divisions.map((d) => d.code).join("/"))})
          </button>
        </div>

        ${
          viewMode === "by_club" && teams.length > 1
            ? `
              <div class="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                <button type="button" onclick="App.setStrokeTeamClubFilter('all')"
                  class="px-2.5 py-1.5 rounded-xl text-xs font-extrabold transition whitespace-nowrap ${
                    clubFilter === "all"
                      ? "bg-emerald-700 text-white shadow-xs"
                      : "bg-white text-slate-600 border border-slate-200 hover:bg-slate-100"
                  }">Tất cả CLB (${teams.length})</button>
                ${teams
                  .map(
                    (t) => `
                    <button type="button" onclick="App.setStrokeTeamClubFilter('${escapeJsStr(t.clubKey)}')"
                      class="px-2.5 py-1.5 rounded-xl text-xs font-extrabold transition whitespace-nowrap ${
                        clubFilter === t.clubKey
                          ? "bg-emerald-700 text-white shadow-xs"
                          : "bg-white text-slate-600 border border-slate-200 hover:bg-slate-100"
                      }">${escapeHtml(t.clubName)}</button>
                  `
                  )
                  .join("")}
              </div>
            `
            : ""
        }
      </div>
    `;

    const divGridColsCls = divisions.length <= 2 ? "lg:grid-cols-2" : "lg:grid-cols-3";
    const teamGridColsCls = teams.length <= 1 ? "lg:grid-cols-1" : teams.length === 2 ? "lg:grid-cols-2" : "lg:grid-cols-3";

    let detailBodyHtml = "";
    if (viewMode === "by_club") {
      const visibleTeams =
        clubFilter === "all" ? teams : teams.filter((t) => t.clubKey === clubFilter);
      detailBodyHtml = visibleTeams
        .map((team) => {
          const clubInfo = { name: team.clubName, logoUrl: team.logoUrl };
          const teamScoreText =
            team.countedTotal > 0
              ? team.isAllCountedFinished
                ? `Tổng Net: ${team.totalOfficialNet} (${team.totalNetToParText}) • Tổng HDC: ${team.totalTeamHdc}`
                : `Net Live: ${team.totalNetToParText} (Tạm ${team.totalProjectedNet}) • Tổng HDC: ${team.totalTeamHdc}`
              : "Chưa có điểm";

          const divCardsHtml = team.divisions
            .map(
              (divRes) => `
                <div class="rounded-2xl bg-slate-50/70 border border-slate-200 p-3 space-y-2">
                  <div class="flex items-center justify-between gap-2 pb-1.5 border-b border-slate-200/80">
                    <div>
                      <span class="text-xs sm:text-sm font-black text-slate-900">${escapeHtml(divRes.name)}</span>
                      <span class="ml-1 text-[11px] font-bold text-slate-500">(HDC ${divRes.minHdc}–${divRes.maxHdc})</span>
                    </div>
                    <div class="text-right tabular-nums">
                      ${
                        divRes.countedCount > 0
                          ? `<span class="px-2 py-0.5 rounded-lg bg-emerald-100 text-emerald-900 text-xs font-black">${
                              divRes.isAllCountedFinished
                                ? `Net ${divRes.totalOfficialNet}`
                                : `${divRes.totalNetToParText}`
                            }</span>`
                          : `<span class="text-[11px] font-bold text-slate-400">Chưa có điểm</span>`
                      }
                    </div>
                  </div>
                  <div class="space-y-1.5">
                    ${
                      divRes.members.length > 0
                        ? divRes.members.map(renderMemberRowHTML).join("")
                        : `<div class="text-center py-4 text-xs text-slate-400 italic">Chưa gán VĐV cho ${escapeHtml(divRes.name)}</div>`
                    }
                  </div>
                </div>
              `
            )
            .join("");

          return `
            <section class="bg-white tv-surface rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
              <div class="px-4 py-3.5 bg-slate-900 text-white flex flex-wrap items-center justify-between gap-2.5">
                <div class="flex items-center gap-2.5 min-w-0">
                  ${renderTeamRankBadge(team)}
                  ${clubInfo.logoUrl ? renderClubLogoImgHTML(clubInfo, "h-11 w-14 sm:h-12 sm:w-16", { onDark: true }) : ""}
                  <div class="min-w-0">
                    <div class="flex items-center gap-2 flex-wrap">
                      <h3 class="text-sm sm:text-base font-black text-white truncate">${escapeHtml(team.clubName)}</h3>
                      ${renderTeamAwardPill(team)}
                    </div>
                    <div class="text-[11px] text-emerald-300 font-bold mt-0.5">${escapeHtml(teamScoreText)}</div>
                  </div>
                </div>
                <div class="text-[11px] font-bold text-slate-300">
                  ${team.rosterCount}/${team.targetRosterTotal} VĐV • Lấy Top ${team.targetCountedTotal}
                </div>
              </div>
              <div class="p-3.5 sm:p-4 grid grid-cols-1 ${divGridColsCls} gap-3">
                ${divCardsHtml}
              </div>
            </section>
          `;
        })
        .join("");
    } else {
      detailBodyHtml = divisions
        .map((divDef) => {
          const teamColsHtml = teams
            .map((team) => {
              const divRes = team.divisions.find((x) => x.code === divDef.code);
              const clubInfo = { name: team.clubName, logoUrl: team.logoUrl };
              return `
                <div class="rounded-2xl bg-slate-50/80 border border-slate-200 p-3 space-y-2">
                  <div class="flex items-center justify-between gap-2 pb-1.5 border-b border-slate-200">
                    <div class="flex items-center gap-2 min-w-0">
                      ${clubInfo.logoUrl ? renderClubLogoImgHTML(clubInfo, "h-7 w-9") : ""}
                      <span class="text-xs sm:text-sm font-black text-slate-900 truncate">${escapeHtml(team.clubName)}</span>
                    </div>
                    <span class="px-2 py-0.5 rounded-lg bg-emerald-100 text-emerald-900 text-xs font-black tabular-nums shrink-0">
                      ${
                        divRes && divRes.countedCount > 0
                          ? divRes.isAllCountedFinished
                            ? `Net ${divRes.totalOfficialNet}`
                            : `${divRes.totalNetToParText}`
                          : "-"
                      }
                    </span>
                  </div>
                  <div class="space-y-1.5">
                    ${
                      divRes && divRes.members.length > 0
                        ? divRes.members.map(renderMemberRowHTML).join("")
                        : `<div class="text-center py-4 text-xs text-slate-400 italic">Chưa có VĐV</div>`
                    }
                  </div>
                </div>
              `;
            })
            .join("");

          return `
            <section class="bg-white tv-surface rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
              <div class="px-4 py-3 bg-emerald-900 text-white flex flex-wrap items-center justify-between gap-2">
                <div class="font-black text-sm sm:text-base">
                  🏅 ${escapeHtml(divDef.name)} <span class="text-emerald-200 font-bold text-xs sm:text-sm">(HDC ${divDef.minHdc}–${divDef.maxHdc} • Lấy ${teamEval.countBestPerDiv}/${teamEval.targetRosterPerDiv} tốt nhất)</span>
                </div>
                <span class="text-[11px] font-bold text-amber-200">Trần HDC bảng: ≤ ${divDef.maxHdc}</span>
              </div>
              <div class="p-3.5 sm:p-4 grid grid-cols-1 ${teamGridColsCls} gap-3">
                ${teamColsHtml}
              </div>
            </section>
          `;
        })
        .join("");
    }

    patchHtmlIfChanged(findTeamSlotElement(panel, "team-detail-controls"), detailControlsHtml);
    patchHtmlIfChanged(findTeamSlotElement(panel, "team-detail-body"), detailBodyHtml);
  }
};
