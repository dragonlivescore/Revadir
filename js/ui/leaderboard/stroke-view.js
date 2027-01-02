/**
 * Giao diện Bảng Xếp Hạng Đấu Gậy (Stroke Play — Bảng tổng sắp Desktop/Mobile & Lưới Flight).
 */

import { getCourseData } from "../../config/courses.js";
import {
  StrokePlayEngine,
  TOURNAMENT_FORMATS,
  isPeoriaFormat,
  isPeoriaPublicRevealed,
  formatPeoriaNumber,
  normalizePeoriaConfig
} from "../../engines/stroke-play-engine.js";
import {
  DataService,
  sanitizeBannerUrl,
  normalizeBannerMetaPosition,
  normalizeBannerOverlaySize,
  resolveEffectiveBannerLayout,
  normalizeTournamentLogoUrls
} from "../../services/data-service.js";
import { getResultStatusMeta, normalizeResultStatus } from "../../services/audit-service.js";
import { createRevisionMemoCache } from "../../services/evaluation-cache.js";
import { escapeHtml, escapeJsStr } from "../../utils/dom.js";
import {
  DEFAULT_RIGHT_CREST_HTML,
  buildClubLogoMap,
  resolveGolferClubInfo,
  renderClubLogoImgHTML,
  renderTournamentLogosStripHTML,
  renderTournamentBannerFrameHTML,
  renderBannerCornerOverlayHTML,
  getBannerOverlayHeightClasses,
  renderBannerVenueMetaStripHTML,
  formatOverValue,
  getOverTextColorClass,
  getStablefordTextColorClass,
  setElText,
  setElHtml,
  toggleElHidden,
  formatDivisionDisplay,
  renderGolfScoreCell,
  renderPrizeBadgeHTML,
  formatToParColorClass,
  formatMobileToParColorClass,
  renderMobilePrizeBadgeHTML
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
import { buildGolferScorecardBodyHTML } from "./scorecard-modal.js";

function findSlotElement(root, slotKey) {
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

function getShellMode(el) {
  if (!el) return "";
  if (el.dataset && el.dataset.shellMode !== undefined) return String(el.dataset.shellMode);
  return typeof el.getAttribute === "function" ? String(el.getAttribute("data-shell-mode") || "") : "";
}

function setShellMode(el, mode) {
  if (!el) return;
  if (el.dataset) el.dataset.shellMode = mode;
  else if (typeof el.setAttribute === "function") el.setAttribute("data-shell-mode", mode);
}

const STROKE_LARGE_LIST_THRESHOLD = 500;
const STROKE_WINDOW_STEP = 200;

const strokeEvalIds = new WeakMap();
let nextStrokeEvalId = 1;
const strokeGolferFilterMemo = createRevisionMemoCache(24);
const strokeFlightFilterMemo = createRevisionMemoCache(16);
const strokeExcludedFilterMemo = createRevisionMemoCache(16);

function getStrokeEvalRevToken(ev, app) {
  if (!ev || typeof ev !== "object") return "none";
  let id = strokeEvalIds.get(ev);
  if (!id) {
    id = nextStrokeEvalId++;
    strokeEvalIds.set(ev, id);
  }
  const revKey = app?.state?.evaluationRevisionKey || "";
  return revKey ? `${id}:${revKey}` : String(id);
}

function buildGolferDetailVersion(g, settings, clubMap, rowViewOpts) {
  const clubInfo = resolveGolferClubInfo(g, clubMap);
  const pb = g.prizeBadge;
  const details = g.holeDetails || {};
  let holesSig = "";
  for (let h = 1; h <= 27; h++) {
    const d = details[h] || details[String(h)];
    if (!d) {
      holesSig += ";";
    } else {
      holesSig += `${d.rawGross ?? ""}:${d.adjustedGross ?? ""}:${d.netHoleScore ?? ""}:${d.stablefordPoints ?? ""}:${d.isCapped ? 1 : 0}:${d.isHiddenHole ? 1 : 0};`;
    }
  }
  return (
    `${g.id}|${g.name ?? ""}|${g.played ?? ""}|${g.rawGrossTotal ?? ""}|${g.adjustedGrossTotal ?? ""}|` +
    `${g.cappedHolesCount ?? ""}|${g.rawNet ?? ""}|${g.officialNet ?? ""}|${g.stablefordTotal ?? ""}|` +
    `${g.inputHdc ?? ""}|${g.useSystem36 ? 1 : 0}|${g.isGuest ? 1 : 0}|` +
    `${g.sys36Hdc ?? ""}|${g.sys36PointsTotal ?? ""}|${g.divisionNegCutLimit ?? ""}|` +
    `${g.isGrossCapped ? 1 : 0}|${g.isNetCut ? 1 : 0}|${g.excluded ? 1 : 0}|` +
    `${g.excludedByGuestPolicy ? 1 : 0}|${g.vga ?? ""}|` +
    `${g.peoriaHdc ?? ""}|${g.peoriaReady ? 1 : 0}|${g.peoriaReason ?? ""}|${g.peoriaHiddenOver ?? ""}|${g.peoriaRoundingMode || ""}|${g.peoriaMultiplier ?? ""}|${g.peoriaAllowancePct ?? ""}|${g.peoriaRawHdc ?? ""}|` +
    `${pb?.code ?? ""}|${pb?.label ?? ""}|${pb?.tier ?? ""}|${pb?.isOfficial ? 1 : 0}|` +
    `${g.startHole ?? ""}|${g.teeTime ?? ""}|${g.thruLabel ?? ""}|${g.courseCombo ?? ""}|` +
    `${g.flightName ?? ""}|${g.divisionName ?? ""}|` +
    `${settings?.formatType ?? ""}|${settings?.guestConfig?.enabled ? 1 : 0}|` +
    `${settings?.prizeConfig?.enableBestNet ? 1 : 0}|` +
    `${rowViewOpts?.useRawNet ? 1 : 0}|${rowViewOpts?.hideDivision ? 1 : 0}|${rowViewOpts?.showPeoriaHidden ? 1 : 0}|` +
    `${clubInfo?.name ?? ""}|${clubInfo?.logoUrl ?? ""}|H:${holesSig}`
  );
}

function invokeToggleExpand(app, golferId) {
  const targetApp = typeof window !== "undefined" && window.App ? window.App : app;
  if (typeof targetApp?.toggleGolferExpanded === "function") {
    targetApp.toggleGolferExpanded(golferId);
  } else {
    targetApp?.openGolferScorecard?.(golferId);
  }
}

function buildStrokeGolferRowVersion(g, settings, isMultiCourse, clubMap, app, rowViewOpts, isFlashed) {
  const clubInfo = resolveGolferClubInfo(g, clubMap);
  const rankDelta = app?.state?.tvMode ? Number(app.state.tvRankDeltaMap?.[g.id] || 0) : 0;
  const isHighlighted = Boolean(app?.state?.highlightedGolferId && app.state.highlightedGolferId === g.id);
  const isExpanded = Boolean(rowViewOpts?.expandedSet?.has(g.id));
  const pb = g.prizeBadge;
  return (
    `${g.rank ?? ""}|${g.name ?? ""}|${g.vga ?? ""}|${g.divisionId ?? ""}|${g.divisionName ?? ""}|` +
    `${g.flightName ?? ""}|${g.teeTime ?? ""}|${g.startHole ?? ""}|${g.hasKnownStartHole ? 1 : 0}|` +
    `${g.courseCombo ?? ""}|${g.inputHdc ?? ""}|${g.effectiveHdc ?? ""}|${g.sys36Hdc ?? ""}|${g.sys36PointsTotal ?? ""}|` +
    `${g.peoriaHdc ?? ""}|${g.peoriaReady ? 1 : 0}|${g.peoriaReason ?? ""}|${g.peoriaRoundingMode || ""}|` +
    `${g.state ?? ""}|${g.played ?? ""}|${g.isFinished ? 1 : 0}|${g.thruLabel ?? ""}|` +
    `${g.rawGrossTotal ?? ""}|${g.grossToPar ?? ""}|${g.grossToParText ?? ""}|` +
    `${g.rawNet ?? ""}|${g.rawNetToPar ?? ""}|${g.rawNetToParText ?? ""}|` +
    `${g.officialNet ?? ""}|${g.officialNetToPar ?? ""}|${g.netToParText ?? ""}|${g.isNetCut ? 1 : 0}|` +
    `${g.stablefordTotal ?? ""}|${g.isGuest ? 1 : 0}|${clubInfo?.name ?? ""}|${clubInfo?.logoUrl ?? ""}|` +
    `${pb?.code ?? ""}|${pb?.label ?? ""}|${pb?.tier ?? ""}|${pb?.isOfficial ? 1 : 0}|` +
    `${isFlashed ? 1 : 0}|${isHighlighted ? 1 : 0}|${rankDelta}|` +
    `${settings?.formatType ?? ""}|${settings?.guestConfig?.enabled ? 1 : 0}|${isMultiCourse ? 1 : 0}|` +
    `${rowViewOpts?.hideDivision ? 1 : 0}|${rowViewOpts?.sortCol ?? ""}|${rowViewOpts?.useRawNet ? 1 : 0}|` +
    `${rowViewOpts?.showPeoriaHidden ? 1 : 0}|${rowViewOpts?.peoriaHiddenForViewer ? 1 : 0}|` +
    `${app?.state?.tvMode ? 1 : 0}|${isExpanded ? 1 : 0}`
  );
}

function buildStrokeFlightCardVersion(fl, settings, clubMap, viewOpts = {}) {
  const s = fl.stats || {};
  const lockState = StrokePlayEngine.getFlightLockState(fl, s, settings, DataService.nowServer());
  let ver =
    `${fl.id}|${fl.flightName ?? ""}|${fl.teeTime ?? ""}|${s.courseCombo ?? ""}|${s.startHole ?? ""}|` +
    `${s.thruLabel ?? ""}|${s.state ?? ""}|${s.played ?? ""}|${lockState.isLocked ? 1 : 0}|` +
    `${settings?.formatType ?? ""}|${settings?.guestConfig?.enabled ? 1 : 0}|` +
    `${viewOpts?.showPeoriaHidden ? 1 : 0}|${viewOpts?.peoriaHiddenForViewer ? 1 : 0}|P:`;
  const players = Array.isArray(fl.players) ? fl.players : [];
  for (let i = 0; i < players.length; i++) {
    const p = players[i];
    const clubInfo = resolveGolferClubInfo(p, clubMap);
    const pb = p.prizeBadge;
    ver +=
      `${p.id}^${p.name ?? ""}^${clubInfo?.name ?? ""}^${clubInfo?.logoUrl ?? ""}^` +
      `${p.excluded ? 1 : 0}^${p.excludedByGuestPolicy ? 1 : 0}^${p.isGuest ? 1 : 0}^` +
      `${p.divisionName ?? ""}^${p.effectiveHdc ?? ""}^${p.played ?? ""}^${p.isFinished ? 1 : 0}^` +
      `${p.peoriaHdc ?? ""}^${p.peoriaReady ? 1 : 0}^${p.peoriaReason ?? ""}^${p.peoriaRoundingMode || ""}^` +
      `${p.rawGrossTotal ?? ""}^${p.grossToParText ?? ""}^${p.officialNet ?? ""}^` +
      `${p.netToParText ?? ""}^${p.stablefordTotal ?? ""}^${p.thruLabel ?? ""}^` +
      `${pb?.code ?? ""}^${pb?.tier ?? ""}^${pb?.label ?? ""}^${pb?.isOfficial ? 1 : 0};`;
  }
  return ver;
}

function buildExcludedGolferVersion(g, isMultiCourse, clubMap, settings, isExpanded = false, viewOpts = {}) {
  const clubInfo = resolveGolferClubInfo(g, clubMap);
  const base =
    `${g.id}|${g.name ?? ""}|${g.excludedByGuestPolicy ? 1 : 0}|${clubInfo?.name ?? ""}|${clubInfo?.logoUrl ?? ""}|` +
    `${g.flightName ?? ""}|${g.divisionName ?? ""}|${g.effectiveHdc ?? ""}|${g.courseCombo ?? ""}|` +
    `${g.peoriaHdc ?? ""}|${g.peoriaReady ? 1 : 0}|${g.peoriaReason ?? ""}|${g.peoriaRoundingMode || ""}|` +
    `${viewOpts?.showPeoriaHidden ? 1 : 0}|${viewOpts?.peoriaHiddenForViewer ? 1 : 0}|` +
    `${isMultiCourse ? 1 : 0}|${g.played ?? ""}|${g.rawGrossTotal ?? ""}|${g.grossToParText ?? ""}|${g.thruLabel ?? ""}|${isExpanded ? 1 : 0}`;
  if (!isExpanded) return base;
  return `${base}|D:${buildGolferDetailVersion(g, settings, clubMap, {
    useRawNet: false,
    hideDivision: false,
    showPeoriaHidden: Boolean(viewOpts?.showPeoriaHidden)
  })}`;
}

export const strokeViewMixin = {
  _resetStrokeViewMemoCache() {
    strokeGolferFilterMemo.clear();
    strokeFlightFilterMemo.clear();
    strokeExcludedFilterMemo.clear();
  },
  renderStrokeLeaderboard(app, changedIds = new Set(), options = {}) {
    const { settings } = app.state.tournament;
    const ev = app.state.evaluation;
    const isPeoria = isPeoriaFormat(settings.formatType);
    const isAdminViewer = !app?.state?.tvMode && Boolean(app?.state?.adminUnlocked || app?.state?.systemAdminLoggedIn);
    const canRevealPeoria = !isPeoria || isPeoriaPublicRevealed(settings) || isAdminViewer;
    const peoriaHiddenForViewer = isPeoria && !canRevealPeoria;
    const peoriaFormatName =
      settings.formatType === "stroke_peoria"
        ? "Peoria"
        : settings.formatType === "stroke_modified_peoria"
          ? "Modified Peoria"
          : "Double Peoria";
    const usedCombos = ev.usedCourseCombos || [ev.course.id];
    const isMultiCourse = usedCombos.length > 1;
    const fmtMeta = TOURNAMENT_FORMATS.find((f) => f.id === settings.formatType) || TOURNAMENT_FORMATS[0];
    const tournamentLogoUrls = normalizeTournamentLogoUrls(
      settings.tournamentLogoUrls,
      settings.tournamentLogoUrl
    );
    const hasWideMultiLogos = tournamentLogoUrls.length === 2 || tournamentLogoUrls.length === 3;
    const clubMap = buildClubLogoMap(settings.clubs);
    const teamEval = ev.teamCompetition;
    const hasTeamComp = Boolean(teamEval && teamEval.enabled && !peoriaHiddenForViewer);
    if (!hasTeamComp && app.state.strokeCompetitionTab === "team") {
      app.state.strokeCompetitionTab = "individual";
    }
    const isTeamTabActive = hasTeamComp && app.state.strokeCompetitionTab === "team";

    // Thanh chuyển nhanh giữa Giải Cá Nhân (mặc định) và Giải Đồng Đội
    const compTabsEl = document.getElementById("stroke-competition-tabs");
    const indivPanelEl = document.getElementById("stroke-individual-panel");
    const teamPanelEl = document.getElementById("stroke-team-panel");
    if (compTabsEl) {
      if (!hasTeamComp) {
        compTabsEl.classList.add("hidden");
        patchHtmlIfChanged(compTabsEl, "");
      } else {
        compTabsEl.classList.remove("hidden");
        const teamTitle = teamEval.config?.title || "Giải Đồng Đội";
        const compTabsHtml = `
          <div class="inline-flex w-full sm:w-auto p-1.5 rounded-2xl bg-slate-900/95 border border-emerald-400/30 shadow-md gap-1.5">
            <button type="button" onclick="App.setStrokeCompetitionTab('individual')"
              class="flex-1 sm:flex-none inline-flex items-center justify-center gap-2 px-4 sm:px-5 py-2.5 rounded-xl text-xs sm:text-sm font-black transition whitespace-nowrap ${
                !isTeamTabActive
                  ? "bg-gradient-to-r from-emerald-500 to-teal-500 text-slate-950 shadow-sm"
                  : "text-slate-200 hover:text-white hover:bg-white/10"
              }">
              <span>👤 Giải Cá Nhân</span>
              <span class="px-1.5 py-0.5 rounded-md text-[10px] font-black tabular-nums ${
                !isTeamTabActive ? "bg-slate-950/15 text-slate-950" : "bg-white/10 text-slate-300"
              }">${ev.totalGolfers}</span>
            </button>
            <button type="button" onclick="App.setStrokeCompetitionTab('team')"
              class="flex-1 sm:flex-none inline-flex items-center justify-center gap-2 px-4 sm:px-5 py-2.5 rounded-xl text-xs sm:text-sm font-black transition whitespace-nowrap ${
                isTeamTabActive
                  ? "bg-gradient-to-r from-amber-400 to-yellow-300 text-slate-950 shadow-sm"
                  : "text-amber-200 hover:text-amber-100 hover:bg-white/10"
              }">
              <span>🏆 ${escapeHtml(teamTitle)}</span>
              <span class="px-1.5 py-0.5 rounded-md text-[10px] font-black tabular-nums ${
                isTeamTabActive ? "bg-slate-950/15 text-slate-950" : "bg-amber-400/20 text-amber-200"
              }">${teamEval.totalTeams} Đội</span>
            </button>
          </div>
        `;
        patchHtmlIfChanged(compTabsEl, compTabsHtml);
      }
    }
    if (indivPanelEl) indivPanelEl.classList.toggle("hidden", isTeamTabActive);
    if (teamPanelEl) teamPanelEl.classList.toggle("hidden", !isTeamTabActive);

    document.title = `${settings.name} • Dragon Golf Links Live Score`;

    const coursesHeaderBadge = isMultiCourse
      ? `⛳ Đa cụm sân: ${usedCombos.map((id) => `Sân ${id}`).join(" + ")} • Par 72`
      : `⛳ ${ev.course.fullLabel} • Par ${ev.course.totalPar}`;

    const heroEl = document.getElementById("hero-strokeplay-inner");
    if (heroEl) {
      const guestPolicyEnabled = Boolean(ev.guestConfig?.enabled);
      const isStableford = settings.formatType === "stroke_stableford";
      const showBestGrossCard = !peoriaHiddenForViewer && ev.prizeConfig?.enableBestGross !== false;
      const showBestNetCard = !peoriaHiddenForViewer && Boolean(ev.prizeConfig?.enableBestNet);
      const bestGrossLeader = showBestGrossCard
        ? (ev.prizeConfig?.enableBestGross
            ? ev.grossLeaderboard.find((g) => g.prizeBadge?.code === "BEST_GROSS")
            : null) ||
          ev.grossLeaderboard.find((g) => g.played > 0) ||
          null
        : null;
      const bestNetLeader = showBestNetCard
        ? (ev.netLeaderboard || []).find((g) => g.prizeBadge?.code === "BEST_NET") ||
          (ev.netLeaderboard || []).find((g) => (isPeoria ? g.isFinished && g.officialNet !== null : g.played > 0)) ||
          null
        : null;
      const divisionLeaders = peoriaHiddenForViewer
        ? []
        : ev.divisions.map((div) => {
            const list = ev.divisionLeaderboards[div.id] || [];
            const leader =
              (guestPolicyEnabled
                ? list.find((g) => g.prizeBadge?.code === `DIV_${div.id}_1`)
                : null) ||
              list.find((g) => (isPeoria ? g.isFinished && g.officialNet !== null : g.played > 0)) ||
              null;
            return { div, leader };
          });

      const formatSpotlightNetMetric = (g, useRaw) => {
        if (!g) return "Chưa có điểm";
        if (isStableford) return `${g.stablefordTotal} điểm`;
        const val = useRaw ? g.rawNet : g.officialNet;
        const toParTxt = useRaw ? g.rawNetToParText || g.netToParText : g.netToParText;
        if (isPeoria) {
          if (g.peoriaReady && val !== null && Number.isFinite(Number(val))) {
            return `Net ${formatPeoriaNumber(val, g.peoriaRoundingMode)} (${toParTxt})`;
          }
          return g.peoriaReason === "missing_hidden_holes" ? "Chưa chọn hố ẩn" : "Chờ đủ 18 hố";
        }
        return g.isFinished ? `Net ${val} (${toParTxt})` : `Net ${toParTxt}`;
      };

      const spotlightCards = [
        ...(showBestGrossCard
          ? [
              {
                icon: "🏆",
                shortLabel: "BEST GROSS",
                accent: "border-amber-400/50 bg-amber-500/15 text-amber-200",
                golfer: bestGrossLeader,
                metric: bestGrossLeader
                  ? `${bestGrossLeader.rawGrossTotal} (${bestGrossLeader.grossToParText})`
                  : "Chưa có điểm"
              }
            ]
          : []),
        ...(showBestNetCard
          ? [
              {
                icon: "👑",
                shortLabel: isStableford ? "BEST POINTS" : "BEST NET",
                accent: "border-sky-400/50 bg-sky-500/15 text-sky-200",
                golfer: bestNetLeader,
                metric: formatSpotlightNetMetric(bestNetLeader, true)
              }
            ]
          : []),
        ...divisionLeaders.map(({ div, leader }) => ({
          icon: "🥇",
          shortLabel: formatDivisionDisplay(div.name).toUpperCase(),
          accent: "border-emerald-400/35 bg-white/5 text-emerald-200",
          golfer: leader,
          metric: formatSpotlightNetMetric(leader, false)
        }))
      ];

      const cbNineTag =
        settings.countbackShotgunMode === "front_nine"
          ? " (9 hố đầu)"
          : settings.countbackShotgunMode === "playing_order"
            ? " (Hố cuối thực tế)"
            : "";
      const cbShort =
        (settings.countbackRule === "18_to_1" ? "Countback: 18→1" : "Countback: 9-6-3-1") + cbNineTag;
      const resultStatus = normalizeResultStatus(settings.resultStatus, "LIVE");
      const resultStatusBadgeHtml =
        resultStatus !== "LIVE"
          ? `<span class="px-2.5 py-0.5 rounded-full border text-[11px] font-black ${getResultStatusMeta(resultStatus).badgeCls}">${escapeHtml(getResultStatusMeta(resultStatus).badgeText)}</span>`
          : "";

      const rightHeroSlotHtml =
        tournamentLogoUrls.length > 0
          ? renderTournamentLogosStripHTML(tournamentLogoUrls, settings.name, "desktop")
          : DEFAULT_RIGHT_CREST_HTML;

      const mobileTournamentLogosHtml =
        tournamentLogoUrls.length > 0
          ? `<div class="${hasWideMultiLogos ? "lg:hidden" : "sm:hidden"} inline-flex items-center justify-center gap-2 sm:gap-2.5 shrink-0">${renderTournamentLogosStripHTML(tournamentLogoUrls, settings.name, "mobile")}</div>`
          : "";

      const heroGridCls = hasWideMultiLogos
        ? "hero-stroke-header grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,2.15fr)_minmax(0,1fr)] items-center gap-y-3 lg:gap-x-4 mb-5"
        : "hero-stroke-header grid grid-cols-1 sm:grid-cols-12 items-center gap-y-3 sm:gap-x-4 mb-5";
      const leftColCls = hasWideMultiLogos
        ? "flex items-center justify-center lg:justify-start gap-2.5 sm:gap-3 flex-wrap"
        : "sm:col-span-2 flex items-center justify-center sm:justify-start gap-3";
      const centerColCls = hasWideMultiLogos ? "text-center min-w-0" : "sm:col-span-8 text-center";
      const rightColCls = hasWideMultiLogos
        ? "hidden lg:flex items-center justify-end"
        : "hidden sm:flex sm:col-span-2 items-center justify-end";

      const bannerUrl = sanitizeBannerUrl(settings.bannerUrl);
      const hasBanner = Boolean(bannerUrl);
      const hideDefaultHeader = hasBanner && settings.bannerHideDefaultHeader !== false;
      const detectedRatio = Number(settings.bannerAspectRatio) || Number(settings._detectedBannerAspectRatio) || 0;
      const rawBannerLayout = hasBanner
        ? resolveEffectiveBannerLayout(settings.bannerDisplayMode, detectedRatio)
        : "none";
      const bannerMetaPosition = normalizeBannerMetaPosition(settings.bannerMetaPosition);
      const bannerOverlaySize = normalizeBannerOverlaySize(settings.bannerOverlaySize);
      const useOverlayBanner = Boolean(hasBanner && hideDefaultHeader && rawBannerLayout === "overlay" && !isTeamTabActive);
      const useSplitBanner = Boolean(hasBanner && hideDefaultHeader && rawBannerLayout === "split" && !isTeamTabActive);
      const effectiveBannerLayout = useOverlayBanner ? "overlay" : useSplitBanner ? "split" : "full";

      const spotlightDesktopColsCls = useSplitBanner
        ? `sm:grid-cols-2 ${spotlightCards.length >= 5 ? "xl:grid-cols-3" : ""}`
        : `sm:grid-cols-2 ${
            spotlightCards.length >= 6
              ? "lg:grid-cols-3 xl:grid-cols-6"
              : spotlightCards.length === 5
                ? "lg:grid-cols-5"
                : spotlightCards.length === 3
                  ? "lg:grid-cols-3"
                  : "lg:grid-cols-4"
          }`;
      const tvSpotlightCols = Math.max(1, Math.min(spotlightCards.length, 6));

      const spotlightGridHtml = isTeamTabActive
        ? (() => {
            const teamCards = this.buildTeamHeroSpotlightCards(teamEval);
            const colsCls =
              teamCards.length <= 2
                ? "grid-cols-1 sm:grid-cols-2"
                : teamCards.length === 3
                  ? "grid-cols-1 sm:grid-cols-3"
                  : "grid-cols-2 lg:grid-cols-4";
            // Ẩn trên web thường vì Bảng Tổng Sắp Đồng Đội ngay bên dưới đã hiển thị đủ các đội
            // (TV Mode vẫn hiện nhờ CSS `.hero-stroke-spotlight-grid` ép display:grid).
            return `
              <div class="hero-stroke-spotlight-grid hidden grid ${colsCls} gap-2 sm:gap-3">
                ${teamCards
                  .map(
                    (card) => `
                      <div class="min-w-0 rounded-2xl border p-2.5 sm:p-3.5 backdrop-blur-md ${card.accent}">
                        <div class="text-[10px] sm:text-[11px] leading-relaxed pt-0.5 font-black uppercase tracking-wider opacity-95 truncate">${escapeHtml(card.eyebrow)}</div>
                        <div class="flex items-center gap-2.5 mt-1 min-w-0">
                          ${card.logoUrl ? renderClubLogoImgHTML({ name: card.clubName, logoUrl: card.logoUrl }, "h-10 w-auto max-w-[58px] sm:h-11 sm:max-w-[66px]", { onDark: true }) : ""}
                          <div class="text-sm sm:text-base leading-normal pt-0.5 font-black text-white truncate">${escapeHtml(card.clubName)}</div>
                        </div>
                        <div class="flex items-center justify-between gap-1.5 mt-1 text-[11px] sm:text-xs leading-normal">
                          <span class="font-black text-amber-300 tabular-nums truncate">${escapeHtml(card.metric)}</span>
                          <span class="text-[10px] sm:text-[11px] text-slate-300 font-semibold shrink-0">${escapeHtml(card.subText)}</span>
                        </div>
                      </div>
                    `
                  )
                  .join("")}
              </div>
            `;
          })()
        : peoriaHiddenForViewer
          ? `
            <div class="hero-stroke-spotlight-grid grid grid-cols-1 gap-2 sm:gap-3" style="--spotlight-cols: 1">
              <div class="min-w-0 rounded-xl sm:rounded-2xl border border-emerald-400/30 bg-white/5 px-3.5 py-2.5 sm:p-4 backdrop-blur-md">
                <div class="text-[10px] sm:text-[11px] leading-relaxed pt-0.5 font-black uppercase tracking-wider text-amber-300">
                  🔒 THỂ THỨC ${escapeHtml(peoriaFormatName.toUpperCase())} • TÍNH ĐIỂM SAU TRẬN
                </div>
                <div class="text-xs sm:text-sm font-bold text-slate-200 mt-1 leading-relaxed">
                  Bảng xếp hạng, điểm số và danh sách hố ẩn sẽ được BTC công bố sau khi hoàn tất nhập điểm 18 hố.
                </div>
              </div>
            </div>
          `
          : `
          <div class="hero-stroke-spotlight-grid grid grid-cols-2 ${spotlightDesktopColsCls} gap-1.5 sm:gap-3" style="--spotlight-cols: ${tvSpotlightCols}">
            ${spotlightCards
              .map((card, idx) => {
                const oddLastCls =
                  spotlightCards.length % 2 === 1 && idx === spotlightCards.length - 1
                    ? "col-span-2 sm:col-span-1"
                    : "";
                const eyebrowHtml = `${escapeHtml(card.icon)} <span class="hidden sm:inline">DẪN ĐẦU </span>${escapeHtml(card.shortLabel)}`;
                if (!card.golfer) {
                  return `
                    <div class="${oddLastCls} min-w-0 rounded-xl sm:rounded-2xl border border-white/10 bg-white/5 px-2.5 py-1.5 sm:p-3.5 backdrop-blur-md">
                      <div class="text-[10px] sm:text-[11px] leading-relaxed pt-0.5 font-black uppercase tracking-wide text-slate-300 truncate">${eyebrowHtml}</div>
                      <div class="text-[11px] sm:text-sm font-bold text-slate-400 mt-0.5 sm:mt-1 leading-normal">Chưa có điểm</div>
                    </div>
                  `;
                }
                const cardClub = resolveGolferClubInfo(card.golfer, clubMap);
                return `
                  <div onclick="App.openGolferScorecard('${escapeJsStr(card.golfer.id)}')" class="${oddLastCls} cursor-pointer min-w-0 rounded-xl sm:rounded-2xl border px-2.5 py-1.5 sm:p-3.5 backdrop-blur-md transition hover:brightness-110 ${card.accent}">
                    <div class="text-[10px] sm:text-[11px] leading-relaxed pt-0.5 font-black uppercase tracking-wide opacity-90 truncate">${eyebrowHtml}</div>
                    <div class="flex items-center gap-1.5 sm:gap-2 mt-0.5 sm:mt-1 min-w-0">
                      ${renderClubLogoImgHTML(cardClub, "h-4 sm:h-6 w-auto max-w-[24px] sm:max-w-[36px]", { onDark: true })}
                      <div class="text-[11.5px] sm:text-base font-black text-white leading-normal pt-0.5 truncate">${escapeHtml(card.golfer.name)}</div>
                    </div>
                    <div class="flex items-center justify-between gap-1 sm:gap-1.5 mt-0.5 sm:mt-1 text-[10.5px] sm:text-xs leading-normal">
                      <span class="font-black text-amber-300 tabular-nums truncate">${escapeHtml(card.metric)}</span>
                      <span class="text-[9.5px] sm:text-[11px] text-slate-300 font-semibold shrink-0">${isMultiCourse ? `Sân ${escapeHtml(card.golfer.courseCombo)} • ` : ""}${escapeHtml(card.golfer.thruLabel)}</span>
                    </div>
                  </div>
                `;
              })
              .join("")}
          </div>
        `;

      const opBadgesNoStatusHtml = `
        <span class="px-2.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-200 border border-emerald-400/30">${escapeHtml(coursesHeaderBadge)}</span>
        <span class="px-2.5 py-0.5 rounded-full bg-orange-500/20 text-orange-200 border border-orange-400/30">🏅 ${escapeHtml(fmtMeta.shortLabel)}</span>
        <span class="hidden sm:inline px-2.5 py-0.5 rounded-full bg-white/10 text-slate-200 border border-white/15">${escapeHtml(cbShort)}</span>
      `;
      const opBadgesHtml = `
        ${opBadgesNoStatusHtml}
        ${resultStatusBadgeHtml}
      `;

      const defaultHeaderHtml = `
        <div class="${heroGridCls}">
          <!-- Dragon Golf Links Official Logo (+ paired Tournament Logos on Mobile/Tablet) -->
          <div class="${leftColCls}">
            <div class="w-16 h-16 sm:w-20 sm:h-20 lg:w-24 lg:h-24 rounded-2xl dragon-logo-card p-1.5 flex items-center justify-center overflow-hidden shrink-0">
              <img src="/logo-dragon.jpg" alt="Logo Dragon Golf Links" class="w-full h-full object-contain" />
            </div>
            ${mobileTournamentLogosHtml}
          </div>

          <!-- Center Title & Dragon Golf Links Identity -->
          <div class="${centerColCls}">
            <div class="hidden sm:inline-flex items-center gap-2 text-[10px] sm:text-xs font-black tracking-[0.22em] uppercase text-emerald-300 mb-1.5">
              <span class="hidden sm:inline-block w-6 h-px bg-emerald-400/45"></span>
              <span>DRAGON GOLF LINKS • OFFICIAL LIVE SCORE</span>
              <span class="hidden sm:inline-block w-6 h-px bg-emerald-400/45"></span>
            </div>
            <div class="flex justify-center mb-2">
              <div class="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white/10 border border-emerald-300/30 text-amber-200 text-[11px] sm:text-xs font-bold tracking-wide">
                <span class="w-2 h-2 rounded-full bg-emerald-400 live-dot"></span>
                <span>${escapeHtml(settings.subtitle || `${ev.course.venueName}`)}</span>
              </div>
            </div>
            <h1 class="text-2xl sm:text-3xl lg:text-5xl font-black tracking-tight text-white drop-shadow-sm">
              ${escapeHtml(settings.name)}
            </h1>
            <div class="flex flex-wrap items-center justify-center gap-1.5 sm:gap-2 mt-2.5 text-[11px] font-bold">
              ${opBadgesHtml}
            </div>
          </div>

          <!-- Right Tournament Logos / Venue Signature Crest -->
          <div class="${rightColCls}">
            ${rightHeroSlotHtml}
          </div>
        </div>
      `;

      const statsBarHtml = `
        <div class="hero-stroke-stats-bar mt-2 sm:mt-3.5 px-2.5 py-1.5 sm:px-3.5 sm:py-2.5 rounded-xl sm:rounded-2xl bg-black/35 border border-white/10 flex flex-wrap items-center justify-between gap-1.5 sm:gap-2 text-[11px] sm:text-xs text-slate-200">
          <div class="flex items-center gap-1.5 sm:gap-2 flex-wrap font-semibold">
            <span class="px-2 sm:px-2.5 py-0.5 rounded-lg bg-white/10 text-white font-bold">👥 ${ev.totalGolfers} Golfer (${ev.totalFlights} Flight)</span>
            <span class="px-2 sm:px-2.5 py-0.5 rounded-lg bg-emerald-500/20 text-emerald-300 border border-emerald-400/25">Đang chơi: ${ev.golfersLive}</span>
            <span class="px-2 sm:px-2.5 py-0.5 rounded-lg bg-amber-500/20 text-amber-200 border border-amber-400/25">Hoàn thành 18 hố: ${ev.golfersFinished}/${ev.totalGolfers}</span>
          </div>
        </div>
      `;

      let heroHtml = "";
      if (useOverlayBanner) {
        const overlayHeightCls = getBannerOverlayHeightClasses(bannerOverlaySize);
        const cornerOverlayHtml = renderBannerCornerOverlayHTML({
          metaPosition: bannerMetaPosition,
          badgesHtml: opBadgesNoStatusHtml,
          statusBadgeHtml: resultStatusBadgeHtml
        });
        const mobileOrExternalMetaHtml =
          bannerMetaPosition === "bar"
            ? `<div class="mt-3">${renderBannerVenueMetaStripHTML({ badgesHtml: opBadgesHtml })}</div>`
            : `<div class="md:hidden mt-2.5">${renderBannerVenueMetaStripHTML({ badgesHtml: opBadgesHtml, compact: true })}</div>`;

        heroHtml = `
          <div class="hero-banner-overlay-stage relative rounded-2xl sm:rounded-3xl md:overflow-hidden md:border md:border-white/20 md:shadow-2xl md:bg-slate-950 md:flex md:flex-col md:justify-end ${overlayHeightCls}">
            <div class="hero-banner-overlay-media relative w-full aspect-[16/9] md:aspect-auto md:absolute md:inset-0 md:h-full rounded-2xl md:rounded-none overflow-hidden border border-white/20 md:border-0 shadow-xl md:shadow-none bg-slate-950">
              <img src="${escapeHtml(bannerUrl)}" alt="" aria-hidden="true" class="hero-banner-blur-bg md:hidden" />
              <img src="${escapeHtml(bannerUrl)}" alt="${escapeHtml(settings.name || "Banner Giải Đấu")}"
                onload="window.App?.onHeroBannerImageLoad?.(this)"
                onerror="this.closest('.hero-banner-overlay-media')?.classList.add('hidden')"
                class="relative z-10 w-full h-full object-contain md:object-cover md:object-top block" />
            </div>
            <div class="hero-banner-overlay-scrim hidden md:block pointer-events-none absolute inset-x-0 bottom-0 h-[50%] bg-gradient-to-t from-slate-950/92 via-slate-950/55 to-transparent z-[12]"></div>
            ${cornerOverlayHtml}
            ${bannerMetaPosition !== "bar" ? mobileOrExternalMetaHtml : ""}
            <div class="hero-banner-overlay-bottom relative z-20 mt-2.5 md:mt-auto md:px-4 md:pb-4 lg:px-5 lg:pb-5">
              ${spotlightGridHtml}
            </div>
          </div>
          ${bannerMetaPosition === "bar" ? mobileOrExternalMetaHtml : ""}
          ${statsBarHtml}
        `;
      } else if (useSplitBanner) {
        const bannerFrameHtml = renderTournamentBannerFrameHTML(bannerUrl, settings.name, "split");
        const metaStripHtml = renderBannerVenueMetaStripHTML({
          badgesHtml: opBadgesHtml,
          compact: true
        });
        heroHtml = `
          <div class="hero-stroke-split-grid grid grid-cols-1 lg:grid-cols-12 gap-3.5 lg:gap-4 items-stretch">
            <div class="hero-banner-wrap lg:col-span-5 flex flex-col">
              ${bannerFrameHtml}
            </div>
            <div class="hero-stroke-right-col lg:col-span-7 flex flex-col justify-between gap-2.5 min-w-0">
              ${metaStripHtml}
              ${spotlightGridHtml}
            </div>
          </div>
          ${statsBarHtml}
        `;
      } else if (hasBanner) {
        const useCornersOnFull = hideDefaultHeader && bannerMetaPosition !== "bar";
        const fullCornerOverlayHtml = useCornersOnFull
          ? renderBannerCornerOverlayHTML({
              metaPosition: bannerMetaPosition,
              badgesHtml: opBadgesNoStatusHtml,
              statusBadgeHtml: resultStatusBadgeHtml
            })
          : "";
        const bannerFrameHtml = renderTournamentBannerFrameHTML(
          bannerUrl,
          settings.name,
          effectiveBannerLayout,
          fullCornerOverlayHtml
        );
        const topMetaOrHeaderHtml = !hideDefaultHeader
          ? defaultHeaderHtml
          : useCornersOnFull
            ? `<div class="md:hidden mb-3">${renderBannerVenueMetaStripHTML({ badgesHtml: opBadgesHtml, compact: true })}</div>`
            : `<div class="mb-3.5">${renderBannerVenueMetaStripHTML({ badgesHtml: opBadgesHtml })}</div>`;
        heroHtml = `
          <div class="hero-banner-wrap ${hideDefaultHeader ? (useCornersOnFull ? "mb-3 md:mb-3.5" : "mb-2.5") : "mb-4"}">
            ${bannerFrameHtml}
          </div>
          ${topMetaOrHeaderHtml}
          ${spotlightGridHtml}
          ${statsBarHtml}
        `;
      } else {
        heroHtml = `
          ${defaultHeaderHtml}
          ${spotlightGridHtml}
          ${statsBarHtml}
        `;
      }
      patchHtmlIfChanged(heroEl, heroHtml);
    }

    if (isTeamTabActive) {
      this.renderStrokeTeamCompetition(app, options);
      return;
    }

    // 2. Division Tabs:
    // - Bật Best Gross -> hiện tab Best Gross
    // - Bật Best Net -> hiện tab Best Net
    // - Tắt cả Best Gross lẫn Best Net (giải chỉ trao thưởng các bảng) -> hiển thị tab "Bảng Tổng" gộp chung các bảng
    const showBestGrossTab = settings.prizeConfig?.enableBestGross !== false;
    const showBestNetTab = Boolean(settings.prizeConfig?.enableBestNet);
    const showOverallTab = !showBestGrossTab && !showBestNetTab;
    const defaultTabId = showBestGrossTab ? "gross" : showBestNetTab ? "net_all" : "overall";
    const validTabIds = new Set([
      ...(showBestGrossTab ? ["gross"] : []),
      ...(showBestNetTab ? ["net_all"] : []),
      ...(showOverallTab ? ["overall"] : []),
      ...ev.divisions.map((d) => d.id)
    ]);
    if (!validTabIds.has(app.state.strokeDivisionTab)) {
      app.state.strokeDivisionTab = defaultTabId;
    }
    const activeTab = app.state.strokeDivisionTab;

    const divTabsEl = document.getElementById("stroke-division-tabs");
    if (divTabsEl) {
      const tabs = [
        ...(showBestGrossTab ? [{ id: "gross", label: `🏆 Best Gross (${ev.totalGolfers})` }] : []),
        ...(showBestNetTab ? [{ id: "net_all", label: `👑 Best Net (${ev.totalGolfers})` }] : []),
        ...(showOverallTab ? [{ id: "overall", label: `📋 Bảng Tổng (${ev.totalGolfers})` }] : []),
        ...ev.divisions.map((d) => ({
          id: d.id,
          label:
            d.isNoDivision || ev.noDivisions
              ? `🏅 Toàn Giải (${(ev.divisionLeaderboards[d.id] || []).length})`
              : `${formatDivisionDisplay(d.name)} (${(ev.divisionLeaderboards[d.id] || []).length})`
        }))
      ];

      patchHtmlIfChanged(
        divTabsEl,
        tabs
          .map((t) => {
            const isAct = t.id === activeTab && app.state.strokeDisplayMode !== "flights";
            return `
            <button type="button" onclick="App.setStrokeDivisionTab('${escapeJsStr(t.id)}')" class="px-3.5 py-2 rounded-xl text-xs sm:text-sm transition whitespace-nowrap ${
              isAct
                ? "bg-slate-900 text-amber-300 font-extrabold shadow-sm"
                : "text-slate-600 hover:text-slate-900 font-bold tv-subtext"
            }">
              ${escapeHtml(t.label)}
            </button>
          `;
          })
          .join("")
      );
    }

    // 3. Bộ lọc Cụm sân khi giải đấu có từ 2 cụm sân trở lên (AB, BC, CA)
    const courseFilterEl = document.getElementById("stroke-course-filters");
    if (courseFilterEl) {
      if (!isMultiCourse) {
        app.state.strokeCourseFilter = "all";
        courseFilterEl.classList.add("hidden");
        patchHtmlIfChanged(courseFilterEl, "");
      } else {
        courseFilterEl.classList.remove("hidden");
        const curCourseFilter = app.state.strokeCourseFilter || "all";
        const countByCombo = new Map();
        ev.grossLeaderboard.forEach((g) => {
          countByCombo.set(g.courseCombo, (countByCombo.get(g.courseCombo) || 0) + 1);
        });
        const cBtns = [
          { id: "all", label: "⛳ Tất cả cụm sân" },
          ...usedCombos.map((cid) => ({
            id: cid,
            label: `Sân ${cid} (${countByCombo.get(cid) || 0})`
          }))
        ];
        patchHtmlIfChanged(
          courseFilterEl,
          cBtns
            .map(
              (b) => `
              <button type="button" onclick="App.setStrokeCourseFilter('${escapeJsStr(b.id)}')" class="px-2.5 py-1.5 rounded-xl text-xs font-extrabold transition whitespace-nowrap ${
                curCourseFilter === b.id
                  ? "bg-amber-500 text-slate-950 shadow-sm"
                  : "bg-white text-slate-600 border border-slate-200 hover:bg-slate-100"
              }">
                ${escapeHtml(b.label)}
              </button>
            `
            )
            .join("")
        );
      }
    }

    // View mode buttons & Status filters
    const btnModeTable = document.getElementById("btn-stroke-mode-table");
    const btnModeFlights = document.getElementById("btn-stroke-mode-flights");
    if (btnModeTable && btnModeFlights) {
      const isFlights = app.state.strokeDisplayMode === "flights";
      btnModeTable.className = !isFlights
        ? "px-3 py-1.5 rounded-xl text-xs font-extrabold bg-slate-900 text-white shadow-sm transition"
        : "px-3 py-1.5 rounded-xl text-xs font-bold bg-white text-slate-600 border border-slate-200 hover:bg-slate-100 transition";
      btnModeFlights.className = isFlights
        ? "px-3 py-1.5 rounded-xl text-xs font-extrabold bg-slate-900 text-white shadow-sm transition"
        : "px-3 py-1.5 rounded-xl text-xs font-bold bg-white text-slate-600 border border-slate-200 hover:bg-slate-100 transition";
    }

    // Mobile: gom Bộ lọc trạng thái + Ô tìm kiếm sau nút "🔍 Lọc / Tìm" (desktop luôn hiện)
    const filterRowEl = document.getElementById("stroke-filter-row");
    if (filterRowEl) {
      const filtersOpen = Boolean(app.state.strokeFiltersOpen);
      patchClassIfChanged(
        filterRowEl,
        `tv-hide ${filtersOpen ? "flex" : "hidden"} sm:flex flex-wrap items-center justify-between gap-2.5`
      );
    }
    const filterToggleBtn = document.getElementById("btn-stroke-filter-toggle");
    if (filterToggleBtn) {
      const hasActiveFilter =
        String(app.state.strokeSearchQuery || "").trim() !== "" ||
        (app.state.strokeStatusFilter || "all") !== "all";
      patchClassIfChanged(
        filterToggleBtn,
        `sm:hidden relative inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-bold transition ${
          app.state.strokeFiltersOpen
            ? "bg-emerald-700 text-white shadow-sm"
            : "bg-white text-slate-600 border border-slate-200"
        }`
      );
      const dotEl = document.getElementById("stroke-filter-dot");
      if (dotEl) dotEl.classList.toggle("hidden", !hasActiveFilter);
    }

    document.querySelectorAll("#stroke-status-filters .sfilter-btn").forEach((btn) => {
      const active = btn.dataset.sfilter === app.state.strokeStatusFilter;
      btn.className = active
        ? "sfilter-btn px-3 py-1.5 rounded-xl text-xs font-bold bg-emerald-700 text-white shadow-sm transition whitespace-nowrap"
        : "sfilter-btn px-3 py-1.5 rounded-xl text-xs font-bold bg-white text-slate-600 border border-slate-200 hover:bg-slate-100 transition whitespace-nowrap";
    });

    const bodyEl = document.getElementById("stroke-leaderboard-body");
    const emptyEl = document.getElementById("stroke-empty-state");
    if (!bodyEl || !emptyEl) return;

    const forceFullRender = Boolean(options?.forceFullRender);

    if (ev.totalGolfers === 0 && (ev.excludedGolfersCount || 0) === 0) {
      setShellMode(bodyEl, "");
      patchHtmlIfChanged(bodyEl, "");
      bodyEl.classList.add("hidden");
      emptyEl.classList.remove("hidden");
      setElText(
        "stroke-empty-desc",
        isAdminViewer
          ? "Vào trang Admin để tải File Excel Mẫu (.xlsx), nạp danh sách các Flight hoặc bấm chạy thử điểm giả lập!"
          : "Danh sách Golfer và các nhóm đấu đang được Ban Tổ Chức cập nhật."
      );
      toggleElHidden("stroke-empty-admin-btn", !isAdminViewer);
      return;
    }
    bodyEl.classList.remove("hidden");
    emptyEl.classList.add("hidden");

    const searchQ = String(app.state.strokeSearchQuery || "").trim().toLowerCase();
    const statusFilter = app.state.strokeStatusFilter || "all";
    const courseFilter = isMultiCourse ? app.state.strokeCourseFilter || "all" : "all";
    const evalRevToken = getStrokeEvalRevToken(ev, app);

    if (app.state.strokeDisplayMode === "flights") {
      const flightFilterKey = `flights|${statusFilter}|${courseFilter}|${searchQ}|${app.state.tvMode ? 1 : 0}`;
      const flightsFiltered = strokeFlightFilterMemo.getOrCompute(evalRevToken, flightFilterKey, () =>
        ev.evaluatedFlights.filter((fl) => {
          if (courseFilter !== "all" && fl.courseCombo !== courseFilter) return false;
          if (statusFilter !== "all" && fl.stats.state !== statusFilter) return false;
          if (!searchQ) return true;
          if (fl.flightName.toLowerCase().includes(searchQ)) return true;
          return fl.players.some(
            (p) =>
              p.name.toLowerCase().includes(searchQ) ||
              String(p.vga || "").toLowerCase().includes(searchQ) ||
              String(p.club || "").toLowerCase().includes(searchQ)
          );
        })
      );

      if (getShellMode(bodyEl) !== "stroke_flights" || forceFullRender) {
        resetElementCache(bodyEl);
        bodyEl.innerHTML = `
          <div data-slot-key="flights-empty" class="hidden text-center py-12 bg-white tv-surface rounded-2xl border border-slate-200 text-sm text-slate-500">Không tìm thấy Flight nào khớp bộ lọc.</div>
          <div data-slot-key="flights-grid" class="grid grid-cols-1 md:grid-cols-2 gap-4"></div>
        `;
        setShellMode(bodyEl, "stroke_flights");
      }

      const flightsEmptyEl = findSlotElement(bodyEl, "flights-empty");
      const flightsGridEl = findSlotElement(bodyEl, "flights-grid");
      if (flightsEmptyEl) flightsEmptyEl.classList.toggle("hidden", flightsFiltered.length > 0);
      if (flightsGridEl) {
        const flightViewOpts = { showPeoriaHidden: canRevealPeoria, peoriaHiddenForViewer };
        const flightStats = patchKeyedList(flightsGridEl, flightsFiltered, {
          getKey: (fl) => fl.id,
          getItemVersion: (fl) => buildStrokeFlightCardVersion(fl, settings, clubMap, flightViewOpts),
          forceFullRebuild: forceFullRender,
          createNode: (fl) => {
            const card = document.createElement("article");
            card.className = "bg-white tv-surface rounded-2xl border border-slate-200 shadow-sm p-4 space-y-2.5";
            card.innerHTML = `
              <div data-slot-key="header" class="flex items-center justify-between gap-2 pb-2 border-b border-slate-100 tv-divider flex-wrap"></div>
              <div data-slot-key="players" class="divide-y divide-slate-100 tv-divider"></div>
            `;
            patchKeyedSlots(card, this._buildStrokeFlightCardSlots(fl, settings, clubMap, flightViewOpts));
            return card;
          },
          patchNode: (card, fl) => {
            const res = patchKeyedSlots(card, this._buildStrokeFlightCardSlots(fl, settings, clubMap, flightViewOpts));
            return { mutated: res.mutated, cellsPatched: res.slotsPatched };
          }
        });
        this._lastPatchStats = { mode: "stroke_flights", flights: flightStats };
      }
      return;
    }

    if (peoriaHiddenForViewer) {
      if (getShellMode(bodyEl) !== "peoria_hidden" || forceFullRender) {
        resetElementCache(bodyEl);
        bodyEl.innerHTML = `
          <div class="bg-white tv-surface rounded-2xl border border-emerald-200 shadow-sm p-6 sm:p-10 text-center space-y-4">
            <div class="w-14 h-14 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-700 flex items-center justify-center mx-auto text-2xl">📋</div>
            <div class="max-w-2xl mx-auto space-y-2">
              <h3 data-slot-key="peoria-hidden-title" class="text-base sm:text-lg font-extrabold text-slate-900 tv-section-title"></h3>
              <p data-slot-key="peoria-hidden-msg" class="text-xs sm:text-sm font-semibold text-slate-600 tv-subtext leading-relaxed"></p>
            </div>
            <div class="tv-hide pt-1 flex flex-wrap items-center justify-center gap-2">
              <button type="button" onclick="App.setStrokeDisplayMode('flights')" class="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-amber-300 text-xs sm:text-sm font-extrabold shadow-sm transition">
                <span>⛳ Xem Danh sách Flight &amp; Tee-off</span>
              </button>
            </div>
          </div>
        `;
        setShellMode(bodyEl, "peoria_hidden");
      }
      patchTextIfChanged(
        findSlotElement(bodyEl, "peoria-hidden-title"),
        `Thể thức ${peoriaFormatName} — Tính điểm sau trận`
      );
      patchTextIfChanged(
        findSlotElement(bodyEl, "peoria-hidden-msg"),
        `📋 Giải đấu áp dụng thể thức ${peoriaFormatName} (Tính điểm sau trận) — Bảng xếp hạng và danh sách hố ẩn sẽ được công bố sau khi BTC hoàn tất nhập điểm.`
      );
      this._lastPatchStats = { mode: "peoria_hidden" };
      return;
    }

    let sourceList = [];
    let sectionTitle = "";
    let subRuleHint = "";

    if (activeTab === "gross") {
      sourceList = ev.grossLeaderboard;
      sectionTitle = "Bảng Xếp Hạng Best Gross";
      subRuleHint = "Xếp theo +/- Par Gross thấp nhất • Đồng điểm phân hạng bằng Countback Gross";
    } else if (activeTab === "net_all") {
      sourceList = ev.netLeaderboard;
      sectionTitle =
        settings.formatType === "stroke_stableford"
          ? "Bảng Xếp Hạng Best Net (Stableford)"
          : settings.formatType === "stroke_sys36"
            ? "Bảng Xếp Hạng Best Net (System 36)"
            : "Bảng Xếp Hạng Best Net";
      subRuleHint =
        settings.formatType === "stroke_stableford"
          ? "Tổng điểm Stableford cao nhất xếp trên"
          : "Điểm Net thực tế (không cắt âm) so với Par thấp nhất xếp trên";
    } else if (activeTab === "overall") {
      sourceList = ev.netLeaderboard;
      sectionTitle =
        settings.formatType === "stroke_stableford"
          ? "Bảng Tổng Hợp Toàn Giải (Stableford)"
          : settings.formatType === "stroke_sys36"
            ? "Bảng Tổng Hợp Toàn Giải (System 36)"
            : "Bảng Tổng Hợp Toàn Giải";
      subRuleHint =
        settings.formatType === "stroke_stableford"
          ? "Gộp chung toàn bộ các bảng theo điểm Stableford (chỉ tổng hợp tra cứu, giải thưởng xét riêng từng bảng)"
          : "Gộp chung toàn bộ các bảng theo điểm Net thực tế không cắt âm (chỉ tổng hợp tra cứu, giải thưởng xét riêng từng bảng)";
    } else {
      const divObj = ev.divisions.find((d) => d.id === activeTab);
      sourceList = ev.divisionLeaderboards[activeTab] || [];
      sectionTitle = divObj
        ? divObj.isNoDivision || ev.noDivisions
          ? settings.formatType === "stroke_stableford"
            ? "Bảng Xếp Hạng Toàn Giải (Stableford)"
            : "Bảng Xếp Hạng Giải Chính (Net)"
          : `${formatDivisionDisplay(divObj.name)} (HDC ${divObj.minHdc} – ${divObj.maxHdc})`
        : "Bảng Đấu";
      subRuleHint =
        divObj && divObj.negCutLimit !== null && (settings.formatType === "stroke_net" || isPeoria)
          ? `Cắt âm tối đa ${divObj.negCutLimit} gậy (Net tối thiểu ${72 + divObj.negCutLimit})`
          : "Không giới hạn cắt âm";
    }

    const golferFilterKey = `${activeTab}|${statusFilter}|${courseFilter}|${searchQ}|${app.state.strokeDisplayMode || "table"}|${app.state.tvMode ? 1 : 0}`;
    const filteredGolfers = strokeGolferFilterMemo.getOrCompute(evalRevToken, golferFilterKey, () =>
      sourceList.filter((g) => {
        if (courseFilter !== "all" && g.courseCombo !== courseFilter) return false;
        if (statusFilter !== "all" && g.state !== statusFilter) return false;
        if (!searchQ) return true;
        return (
          g.name.toLowerCase().includes(searchQ) ||
          String(g.vga || "").toLowerCase().includes(searchQ) ||
          String(g.club || "").toLowerCase().includes(searchQ) ||
          g.flightName.toLowerCase().includes(searchQ) ||
          g.divisionName.toLowerCase().includes(searchQ) ||
          g.courseCombo.toLowerCase().includes(searchQ)
        );
      })
    );

    const hdcColHeader =
      settings.formatType === "stroke_peoria"
        ? "HDC (Peoria)"
        : settings.formatType === "stroke_double_peoria"
          ? "HDC (DP)"
          : settings.formatType === "stroke_modified_peoria"
            ? "HDC (MP)"
            : settings.formatType === "stroke_sys36"
              ? "HDC / Sys36"
              : "HDC";
    const netColHeader =
      settings.formatType === "stroke_stableford"
        ? "Điểm Stableford"
        : settings.formatType === "stroke_sys36"
          ? "Net (Sys36)"
          : settings.formatType === "stroke_peoria"
            ? "Net (Peoria)"
            : settings.formatType === "stroke_double_peoria"
              ? "Net (DP)"
              : settings.formatType === "stroke_modified_peoria"
                ? "Net (MP)"
                : "Net";
    const mobileNetColHeader = settings.formatType === "stroke_stableford" ? "Điểm" : "Net";

    const expandedSet =
      !app?.state?.tvMode && app?.state?.expandedGolferIds instanceof Set ? app.state.expandedGolferIds : null;

    const needsTableShell = getShellMode(bodyEl) !== "stroke_table" || forceFullRender;
    if (needsTableShell) {
      const prevScrollEl = bodyEl.querySelector?.(".stroke-desktop-table");
      const prevScrollLeft = prevScrollEl ? prevScrollEl.scrollLeft : 0;
      resetElementCache(bodyEl);
      bodyEl.innerHTML = `
        <div class="bg-white tv-surface rounded-2xl border border-slate-200 shadow-sm overflow-x-clip">
          <div class="px-3.5 sm:px-5 py-3 sm:py-3.5 rounded-t-2xl border-b border-slate-200 tv-divider flex flex-wrap items-center justify-between gap-2 bg-slate-50/80 tv-surface">
            <div class="min-w-0">
              <h3 data-slot-key="section-title" class="text-sm sm:text-base font-extrabold text-slate-900 tv-section-title leading-snug"></h3>
              <p data-slot-key="section-hint" class="text-[11px] text-slate-500 tv-subtext mt-0.5 leading-snug"></p>
            </div>
            <div class="flex items-center gap-2 shrink-0">
              <button type="button" data-slot-key="collapse-all-btn" onclick="App.collapseAllExpandedGolfers()" class="hidden tv-hide px-2.5 py-1 rounded-full text-[11px] font-extrabold bg-emerald-100 hover:bg-emerald-200 text-emerald-900 border border-emerald-200 transition shrink-0"></button>
              <span data-slot-key="golfer-count" class="px-2.5 py-1 rounded-full text-xs font-extrabold bg-slate-200 text-slate-800 tv-pill-bg shrink-0"></span>
            </div>
          </div>
          <div data-slot-key="peoria-holes-bar" class="hidden"></div>

          <!-- Mobile-first (< 768px): Danh sách thẻ gọn 100% chiều ngang, không cuộn ngang -->
          <div class="stroke-mobile-list block md:hidden rounded-b-2xl">
            <div class="sticky top-14 z-10 flex items-center justify-between gap-2 px-2.5 py-2 bg-slate-100/95 backdrop-blur-sm border-b border-slate-200 text-[10px] font-extrabold uppercase tracking-wider text-slate-500">
              <div class="flex-1 min-w-0 pl-0.5">Hạng • Golfer</div>
              <div class="shrink-0 flex items-center gap-1.5 text-right tabular-nums">
                <span class="w-[38px]">Thru</span>
                <span class="w-[46px]">Gross</span>
                <span data-slot-key="mobile-net-header" class="w-[56px] text-slate-800"></span>
              </div>
            </div>
            <div data-slot-key="mobile-rows" class="divide-y divide-slate-100"></div>
          </div>

          <!-- Desktop / Tablet / TV Mode (>= 768px hoặc body.tv-mode): Bảng 10 cột đầy đủ -->
          <div class="stroke-desktop-table hidden md:block overflow-x-auto rounded-b-2xl">
            <table class="w-full text-left border-collapse min-w-[760px]">
              <thead>
                <tr class="bg-slate-100/90 tv-surface text-[11px] font-extrabold uppercase tracking-wider text-slate-600 tv-subtext border-b border-slate-200 tv-divider">
                  <th class="tv-col-rank py-3 px-3 text-center w-14">Hạng</th>
                  <th class="tv-col-golfer py-3 px-3">Golfer (HDC)</th>
                  <th data-slot-key="div-col-header" class="tv-col-div py-3 px-2.5 text-center">Bảng</th>
                  <th class="tv-col-thru py-3 px-2.5 text-center">Thru</th>
                  <th data-slot-key="gross-col-header" class="tv-col-gross py-3 px-2.5 text-center">Gross</th>
                  <th data-slot-key="topar-col-header" class="tv-col-topar py-3 px-2.5 text-center">+/- Par</th>
                  <th data-slot-key="hdc-col-header" class="tv-col-hdc tv-hide py-3 px-2.5 text-center"></th>
                  <th data-slot-key="net-col-header" class="tv-col-net py-3 px-3 text-center"></th>
                  <th class="tv-col-prize py-3 px-3 text-right">Danh hiệu dự kiến</th>
                  <th class="tv-hide py-3 px-2.5 text-right w-[96px]">Chi tiết</th>
                </tr>
              </thead>
              <tbody data-slot-key="desktop-tbody" class="divide-y divide-slate-100 tv-divider text-xs sm:text-sm"></tbody>
            </table>
          </div>
          <div data-slot-key="window-footer" class="tv-hide hidden px-4 py-3 border-t border-slate-200 bg-slate-50/90 flex flex-wrap items-center justify-between gap-2.5 rounded-b-2xl"></div>
        </div>
        <div data-slot-key="excluded-section" class="hidden mt-5"></div>
      `;
      setShellMode(bodyEl, "stroke_table");
      if (prevScrollLeft > 0) {
        const nextScrollEl = bodyEl.querySelector?.(".stroke-desktop-table");
        if (nextScrollEl) nextScrollEl.scrollLeft = prevScrollLeft;
      }
    }

    patchTextIfChanged(findSlotElement(bodyEl, "section-title"), sectionTitle);
    patchHtmlIfChanged(
      findSlotElement(bodyEl, "section-hint"),
      `<span class="hidden sm:inline">${escapeHtml(subRuleHint)} • </span>Bấm vào dòng Golfer để xổ bảng 18 hố so sánh.`
    );
    patchTextIfChanged(findSlotElement(bodyEl, "golfer-count"), `${filteredGolfers.length} Golfer`);
    patchTextIfChanged(findSlotElement(bodyEl, "mobile-net-header"), mobileNetColHeader);
    patchTextIfChanged(findSlotElement(bodyEl, "hdc-col-header"), hdcColHeader);
    patchTextIfChanged(findSlotElement(bodyEl, "net-col-header"), netColHeader);

    const peoriaBarEl = findSlotElement(bodyEl, "peoria-holes-bar");
    if (peoriaBarEl) {
      if (isPeoria && canRevealPeoria) {
        const peoriaCfg = normalizePeoriaConfig(settings.peoriaConfig, settings.formatType);
        const barParts = usedCombos.map((cid) => {
          const holes = peoriaCfg.hiddenHolesByCombo?.[cid] || [];
          if (holes.length === 0) {
            return `<span class="text-rose-700">⚠️ Sân ${escapeHtml(cid)}: Chưa chọn hố ẩn</span>`;
          }
          const holeTags = holes.map((h) => `#${h}`).join(", ");
          return `<span>🎯 Hố ẩn Sân ${escapeHtml(cid)} (${holes.length} hố): <strong class="font-black text-amber-900">${escapeHtml(holeTags)}</strong></span>`;
        });
        patchClassIfChanged(
          peoriaBarEl,
          "px-3.5 sm:px-5 py-2 border-b border-amber-200 bg-amber-50/80 tv-surface flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] sm:text-xs font-bold text-amber-950"
        );
        patchHtmlIfChanged(peoriaBarEl, barParts.join(""));
      } else {
        patchClassIfChanged(peoriaBarEl, "hidden");
        patchHtmlIfChanged(peoriaBarEl, "");
      }
    }

    // Ẩn cột "Bảng" khi đang xem riêng 1 bảng đấu hoặc giải ở chế độ Không chia bảng; tô nổi cột đang dùng để xếp hạng
    const isOverallScopeTab = activeTab === "gross" || activeTab === "net_all" || activeTab === "overall";
    const isDivisionTab = !isOverallScopeTab;
    const hideDivisionCol = isDivisionTab || Boolean(ev.noDivisions);
    const sortCol = activeTab === "gross" ? "gross" : "net";
    // Cắt âm chỉ áp dụng và hiển thị ở tab bảng cá nhân; Best Gross, Best Net & Bảng Tổng hiển thị Net thực tế không cắt âm
    const useRawNet = isOverallScopeTab && settings.formatType !== "stroke_stableford";
    const rowViewOpts = {
      hideDivision: hideDivisionCol,
      sortCol,
      useRawNet,
      expandedSet,
      showPeoriaHidden: canRevealPeoria,
      peoriaHiddenForViewer
    };
    const grossSortCls = sortCol === "gross" ? " lb-sort-col" : "";
    const netSortCls = sortCol === "net" ? " lb-sort-col" : "";
    patchClassIfChanged(
      findSlotElement(bodyEl, "div-col-header"),
      `tv-col-div py-3 px-2.5 text-center${hideDivisionCol ? " hidden" : ""}`
    );
    patchClassIfChanged(findSlotElement(bodyEl, "gross-col-header"), `tv-col-gross py-3 px-2.5 text-center${grossSortCls}`);
    patchClassIfChanged(findSlotElement(bodyEl, "topar-col-header"), `tv-col-topar py-3 px-2.5 text-center${grossSortCls}`);
    patchClassIfChanged(findSlotElement(bodyEl, "net-col-header"), `tv-col-net py-3 px-3 text-center${netSortCls}`);

    const desktopTbody = findSlotElement(bodyEl, "desktop-tbody");
    const mobileRowsWrap = findSlotElement(bodyEl, "mobile-rows");
    const windowFooterEl = findSlotElement(bodyEl, "window-footer");

    if (filteredGolfers.length === 0) {
      if (windowFooterEl) {
        windowFooterEl.classList.add("hidden");
        patchHtmlIfChanged(windowFooterEl, "");
      }
      if (desktopTbody) {
        patchKeyedList(desktopTbody, [], { getKey: (g) => g.id, forceFullRebuild: forceFullRender });
        const emptyColSpan = rowViewOpts.hideDivision ? 9 : 10;
        const emptyRow = document.createElement("tr");
        emptyRow.innerHTML = `<td colspan="${emptyColSpan}" class="py-10 text-center text-sm text-slate-400">Không có Golfer nào khớp điều kiện lọc.</td>`;
        desktopTbody.appendChild(emptyRow);
      }
      if (mobileRowsWrap) {
        patchKeyedList(mobileRowsWrap, [], { getKey: (g) => g.id, forceFullRebuild: forceFullRender });
        const emptyMobile = document.createElement("div");
        emptyMobile.className = "py-10 px-4 text-center text-sm text-slate-400";
        emptyMobile.textContent = "Không có Golfer nào khớp điều kiện lọc.";
        mobileRowsWrap.appendChild(emptyMobile);
      }
      const expandedExcludedCount = this._renderExcludedGolfersSection(bodyEl, ev, settings, {
        courseFilter,
        statusFilter,
        searchQ,
        activeTab,
        isMultiCourse,
        clubMap,
        evalRevToken,
        app,
        expandedSet,
        showPeoriaHidden: canRevealPeoria,
        peoriaHiddenForViewer
      });
      this._updateStrokeCollapseAllButton(bodyEl, expandedExcludedCount);
      this._lastPatchStats = {
        mode: "stroke_table",
        desktop: { total: 0, created: 0, reused: 0, moved: 0, removed: 0, nodesPatched: 0, cellsPatched: 0 },
        mobile: { total: 0, created: 0, reused: 0, moved: 0, removed: 0, nodesPatched: 0, cellsPatched: 0 }
      };
      return;
    }

    // Phân trang tiến bộ (Progressive Windowing) cho giải quy mô lớn (> 500 golfer, không áp dụng ở TV Mode)
    const shouldWindow =
      filteredGolfers.length > STROKE_LARGE_LIST_THRESHOLD &&
      !app.state.tvMode &&
      !app.state.strokeShowAllRows;
    let visibleGolfers = filteredGolfers;
    if (shouldWindow) {
      let limit = Math.max(STROKE_WINDOW_STEP, Number(app.state.strokeVisibleRowLimit) || STROKE_WINDOW_STEP);
      if (app.state.highlightedGolferId) {
        const hlIdx = filteredGolfers.findIndex((g) => g.id === app.state.highlightedGolferId);
        if (hlIdx >= limit) {
          limit = Math.ceil((hlIdx + 1) / STROKE_WINDOW_STEP) * STROKE_WINDOW_STEP;
          app.state.strokeVisibleRowLimit = limit;
        }
      }
      if (limit < filteredGolfers.length) {
        visibleGolfers = filteredGolfers.slice(0, limit);
      }
    }

    if (windowFooterEl) {
      if (visibleGolfers.length < filteredGolfers.length) {
        windowFooterEl.classList.remove("hidden");
        patchHtmlIfChanged(
          windowFooterEl,
          `
            <span class="text-xs font-bold text-slate-600 tabular-nums">Đang hiển thị ${visibleGolfers.length}/${filteredGolfers.length} golfer</span>
            <div class="flex items-center gap-2">
              <button type="button" onclick="App.expandStrokeLeaderboardWindow()"
                class="px-3.5 py-1.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-extrabold shadow-xs transition">
                Hiển thị thêm golfer (đang hiện ${visibleGolfers.length}/${filteredGolfers.length})
              </button>
              <button type="button" onclick="App.showAllStrokeLeaderboardRows()"
                class="px-3 py-1.5 rounded-xl bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 text-xs font-bold transition">
                Hiện tất cả
              </button>
            </div>
          `
        );
      } else {
        windowFooterEl.classList.add("hidden");
        patchHtmlIfChanged(windowFooterEl, "");
      }
    }

    const desktopItems = [];
    let expandedMainCount = 0;
    for (let i = 0; i < visibleGolfers.length; i++) {
      const g = visibleGolfers[i];
      const isExpanded = Boolean(expandedSet?.has(g.id));
      if (isExpanded) expandedMainCount++;
      desktopItems.push({ kind: "golfer", key: g.id, golfer: g, isExpanded });
      if (isExpanded) {
        desktopItems.push({ kind: "detail", key: `detail:${g.id}`, golfer: g });
      }
    }

    const getDesktopItemVersion = (entry) =>
      entry.kind === "detail"
        ? `detail|${buildGolferDetailVersion(entry.golfer, settings, clubMap, rowViewOpts)}`
        : buildStrokeGolferRowVersion(
            entry.golfer,
            settings,
            isMultiCourse,
            clubMap,
            app,
            rowViewOpts,
            changedIds.has(entry.golfer.id)
          );

    const getMobileRowVersion = (g) => {
      const isExpanded = Boolean(expandedSet?.has(g.id));
      const baseVer = buildStrokeGolferRowVersion(
        g,
        settings,
        isMultiCourse,
        clubMap,
        app,
        rowViewOpts,
        changedIds.has(g.id)
      );
      return isExpanded
        ? `${baseVer}|exp:1|D:${buildGolferDetailVersion(g, settings, clubMap, rowViewOpts)}`
        : `${baseVer}|exp:0`;
    };

    const desktopStats = desktopTbody
      ? patchKeyedList(desktopTbody, desktopItems, {
          getKey: (entry) => entry.key,
          getItemVersion: getDesktopItemVersion,
          forceFullRebuild: forceFullRender,
          createNode: (entry) => {
            if (entry.kind === "detail") {
              const g = entry.golfer;
              const tr = document.createElement("tr");
              tr.className = "stroke-detail-row tv-hide";
              const td = document.createElement("td");
              td.className = "p-0 bg-slate-200/70 border-t border-slate-300 border-b-[3px] border-b-slate-300";
              td.colSpan = rowViewOpts.hideDivision ? 9 : 10;
              patchHtmlIfChanged(
                td,
                buildGolferScorecardBodyHTML(g, settings, {
                  variant: "inline-desktop",
                  clubInfo: resolveGolferClubInfo(g, clubMap),
                  useRawNet: rowViewOpts.useRawNet,
                  showPeoriaHidden: rowViewOpts.showPeoriaHidden
                })
              );
              tr.appendChild(td);
              return tr;
            }
            const g = entry.golfer;
            const tr = document.createElement("tr");
            const flashCls = changedIds.has(g.id) ? "match-flash" : "";
            const hlCls =
              app?.state?.highlightedGolferId && app.state.highlightedGolferId === g.id
                ? "bg-emerald-50/70 ring-2 ring-inset ring-emerald-400"
                : "";
            const expCls = entry.isExpanded ? "stroke-row-expanded" : "";
            tr.className = `cursor-pointer hover:bg-orange-50/50 transition ${expCls} ${hlCls} ${flashCls}`.trim();
            tr.onclick = () => invokeToggleExpand(app, g.id);
            patchKeyedCells(tr, this._buildStrokeGolferRowCells(g, settings, isMultiCourse, clubMap, app, rowViewOpts));
            return tr;
          },
          patchNode: (tr, entry) => {
            if (entry.kind === "detail") {
              const td = tr.firstChild;
              if (!td) return { mutated: false, cellsPatched: 0 };
              const nextColSpan = rowViewOpts.hideDivision ? 9 : 10;
              let spanChanged = false;
              if (td.colSpan !== nextColSpan) {
                td.colSpan = nextColSpan;
                spanChanged = true;
              }
              const htmlChanged = patchHtmlIfChanged(
                td,
                buildGolferScorecardBodyHTML(entry.golfer, settings, {
                  variant: "inline-desktop",
                  clubInfo: resolveGolferClubInfo(entry.golfer, clubMap),
                  useRawNet: rowViewOpts.useRawNet,
                  showPeoriaHidden: rowViewOpts.showPeoriaHidden
                })
              );
              const mutated = spanChanged || htmlChanged;
              return { mutated, cellsPatched: mutated ? 1 : 0 };
            }
            const g = entry.golfer;
            const flashCls = changedIds.has(g.id) ? "match-flash" : "";
            const hlCls =
              app?.state?.highlightedGolferId && app.state.highlightedGolferId === g.id
                ? "bg-emerald-50/70 ring-2 ring-inset ring-emerald-400"
                : "";
            const expCls = entry.isExpanded ? "stroke-row-expanded" : "";
            const nextCls = `cursor-pointer hover:bg-orange-50/50 transition ${expCls} ${hlCls} ${flashCls}`.trim();
            const clsChanged = patchClassIfChanged(tr, nextCls);
            tr.onclick = () => invokeToggleExpand(app, g.id);
            const cellRes = patchKeyedCells(
              tr,
              this._buildStrokeGolferRowCells(g, settings, isMultiCourse, clubMap, app, rowViewOpts)
            );
            return {
              mutated: clsChanged || cellRes.mutated,
              cellsPatched: cellRes.cellsPatched
            };
          }
        })
      : null;

    const mobileStats = mobileRowsWrap
      ? patchKeyedList(mobileRowsWrap, visibleGolfers, {
          getKey: (g) => g.id,
          getItemVersion: getMobileRowVersion,
          forceFullRebuild: forceFullRender,
          createNode: (g) => {
            const row = document.createElement("div");
            const isExpanded = Boolean(expandedSet?.has(g.id));
            const flashCls = changedIds.has(g.id) ? "match-flash" : "";
            const hlCls =
              app?.state?.highlightedGolferId && app.state.highlightedGolferId === g.id
                ? "bg-emerald-50/70 ring-2 ring-inset ring-emerald-400"
                : "";
            const expCls = isExpanded ? "bg-emerald-50/75 border-l-4 border-l-emerald-600" : "";
            row.innerHTML = `
              <div class="stroke-mobile-summary cursor-pointer px-2.5 py-2.5 active:bg-orange-50/70 hover:bg-orange-50/40 transition ${expCls} ${hlCls} ${flashCls}">
                <div class="flex items-center justify-between gap-2">
                  <div class="flex items-start gap-2 flex-1 min-w-0">
                    <div data-slot-key="rank" class="mt-0.5"></div>
                    <div data-slot-key="identity" class="flex-1 min-w-0"></div>
                  </div>
                  <div class="shrink-0 flex items-center gap-1.5 text-right tabular-nums">
                    <div data-slot-key="thru" class="w-[38px]"></div>
                    <div data-slot-key="gross" class="w-[46px]"></div>
                    <div data-slot-key="net" class="w-[56px]"></div>
                  </div>
                </div>
                <div data-slot-key="prize" class="hidden"></div>
              </div>
              <div data-slot-key="detail" class="hidden"></div>
            `;
            const summaryEl = row.querySelector?.(".stroke-mobile-summary") || row.firstElementChild || row.firstChild;
            if (summaryEl) {
              summaryEl.onclick = () => invokeToggleExpand(app, g.id);
            }
            patchKeyedSlots(row, this._buildStrokeGolferMobileSlots(g, settings, isMultiCourse, clubMap, rowViewOpts));
            return row;
          },
          patchNode: (row, g) => {
            const isExpanded = Boolean(expandedSet?.has(g.id));
            const flashCls = changedIds.has(g.id) ? "match-flash" : "";
            const hlCls =
              app?.state?.highlightedGolferId && app.state.highlightedGolferId === g.id
                ? "bg-emerald-50/70 ring-2 ring-inset ring-emerald-400"
                : "";
            const expCls = isExpanded ? "bg-emerald-50/75 border-l-4 border-l-emerald-600" : "";
            const nextSummaryCls =
              `stroke-mobile-summary cursor-pointer px-2.5 py-2.5 active:bg-orange-50/70 hover:bg-orange-50/40 transition ${expCls} ${hlCls} ${flashCls}`.trim();
            const summaryEl = row.querySelector?.(".stroke-mobile-summary") || row.firstElementChild || row.firstChild;
            const clsChanged = summaryEl ? patchClassIfChanged(summaryEl, nextSummaryCls) : false;
            if (summaryEl) {
              summaryEl.onclick = () => invokeToggleExpand(app, g.id);
            }
            const slotRes = patchKeyedSlots(
              row,
              this._buildStrokeGolferMobileSlots(g, settings, isMultiCourse, clubMap, rowViewOpts)
            );
            return {
              mutated: clsChanged || slotRes.mutated,
              cellsPatched: slotRes.slotsPatched
            };
          }
        })
      : null;

    const expandedExcludedCount = this._renderExcludedGolfersSection(bodyEl, ev, settings, {
      courseFilter,
      statusFilter,
      searchQ,
      activeTab,
      isMultiCourse,
      clubMap,
      evalRevToken,
      app,
      expandedSet,
      showPeoriaHidden: canRevealPeoria,
      peoriaHiddenForViewer
    });
    this._updateStrokeCollapseAllButton(bodyEl, expandedMainCount + expandedExcludedCount);

    this._lastPatchStats = {
      mode: "stroke_table",
      desktop: desktopStats,
      mobile: mobileStats,
      totalFiltered: filteredGolfers.length,
      renderedCount: visibleGolfers.length
    };
  },

  _updateStrokeCollapseAllButton(bodyEl, expandedCount) {
    const btn = findSlotElement(bodyEl, "collapse-all-btn");
    if (!btn) return;
    if (expandedCount >= 2) {
      btn.classList.remove("hidden");
      patchTextIfChanged(btn, `Thu gọn tất cả (${expandedCount})`);
    } else {
      btn.classList.add("hidden");
      patchTextIfChanged(btn, "");
    }
  },

  _buildExcludedGolferSlots(g, isMultiCourse, clubMap, settings = {}, isExpanded = false, viewOpts = {}) {
    const clubInfo = resolveGolferClubInfo(g, clubMap);
    const grossText = g.played > 0 ? String(g.rawGrossTotal) : "-";
    const toParText = g.played > 0 ? g.grossToParText : "-";
    const infoHtml = `
      <span class="px-2 py-0.5 rounded-md bg-rose-100 border border-rose-200 text-rose-800 text-[10px] font-black shrink-0">${g.excludedByGuestPolicy ? "OB·KM" : "OB"}</span>
      <div class="min-w-0">
        <div class="flex items-center gap-2 flex-wrap">
          ${renderClubLogoImgHTML(clubInfo, "h-6 w-8")}
          <span class="text-xs sm:text-sm font-bold text-slate-700 tv-section-title truncate">${escapeHtml(g.name)}</span>
          ${
            g.excludedByGuestPolicy
              ? `<span class="px-1.5 py-0.2 rounded bg-amber-100 text-amber-900 border border-amber-200 tv-pill-bg text-[10px] font-bold">🎫 Khách mời</span>`
              : clubInfo
                ? `<span class="px-1.5 py-0.2 rounded bg-slate-100 text-slate-600 tv-pill-bg text-[10px] font-bold">${escapeHtml(clubInfo.name)}</span>`
                : ""
          }
        </div>
        <div class="text-[11px] font-semibold text-slate-500 tv-subtext mt-0.5 flex items-center gap-1.5 flex-wrap">
          <span>${escapeHtml(g.flightName)} · ${escapeHtml(formatDivisionDisplay(g.divisionName))} · HDC ${escapeHtml(g.effectiveHdc)}${
            isMultiCourse ? ` · Sân ${escapeHtml(g.courseCombo)}` : ""
          }</span>
          <span class="md:hidden text-[10px] font-bold ${isExpanded ? "text-emerald-700" : "text-slate-400"}">${isExpanded ? "▴ Ẩn" : "▾ 18 hố"}</span>
        </div>
      </div>
    `;
    const scoreHtml = `
      <div>
        <div class="text-xs sm:text-sm font-black text-slate-700 tv-section-title">${escapeHtml(grossText)} <span class="text-[11px] font-bold text-slate-400 tv-subtext">(${escapeHtml(toParText)})</span></div>
        <div class="text-[10px] font-bold text-slate-400 tv-subtext">${escapeHtml(g.thruLabel)}</div>
      </div>
      <button type="button" onclick="event.stopPropagation(); App.openGolferScorecard('${escapeJsStr(g.id)}')" class="hidden md:inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-100 hover:bg-emerald-100 text-slate-700 hover:text-emerald-900 text-[11px] font-extrabold border border-slate-200 transition" title="Mở bảng điểm dạng cửa sổ"><span>⤢</span><span>Chi tiết</span></button>
      <span class="hidden md:inline-block text-slate-400 text-xs font-black stroke-expand-chevron${isExpanded ? " is-open" : ""}" aria-hidden="true">▾</span>
    `;
    return [
      { key: "info", html: infoHtml },
      { key: "score", html: scoreHtml },
      {
        key: "detail",
        className: isExpanded ? "block" : "hidden",
        html: isExpanded
          ? buildGolferScorecardBodyHTML(g, settings, {
              variant: "inline-responsive",
              clubInfo,
              useRawNet: false,
              showPeoriaHidden: Boolean(viewOpts?.showPeoriaHidden)
            })
          : ""
      }
    ];
  },

  _renderExcludedGolfersSection(
    bodyEl,
    ev,
    settings,
    {
      courseFilter,
      statusFilter,
      searchQ,
      activeTab,
      isMultiCourse,
      clubMap,
      evalRevToken = "",
      app = null,
      expandedSet = null,
      showPeoriaHidden = false,
      peoriaHiddenForViewer = false
    }
  ) {
    const slot = findSlotElement(bodyEl, "excluded-section");
    if (!slot) return 0;
    const rawExcluded = Array.isArray(ev?.excludedGolfers) ? ev.excludedGolfers : [];
    const exFilterKey = `ex|${activeTab}|${courseFilter}|${statusFilter}|${searchQ}`;
    const list = strokeExcludedFilterMemo.getOrCompute(evalRevToken || "ex", exFilterKey, () =>
      rawExcluded.filter((g) => {
        if (activeTab !== "gross" && activeTab !== "net_all" && activeTab !== "overall" && g.divisionId !== activeTab) {
          return false;
        }
        if (courseFilter !== "all" && g.courseCombo !== courseFilter) return false;
        if (statusFilter !== "all" && g.state !== statusFilter) return false;
        if (!searchQ) return true;
        return (
          g.name.toLowerCase().includes(searchQ) ||
          String(g.vga || "").toLowerCase().includes(searchQ) ||
          String(g.club || "").toLowerCase().includes(searchQ) ||
          g.flightName.toLowerCase().includes(searchQ) ||
          g.divisionName.toLowerCase().includes(searchQ) ||
          g.courseCombo.toLowerCase().includes(searchQ)
        );
      })
    );

    if (list.length === 0) {
      slot.classList.add("hidden");
      const existingRows = findSlotElement(slot, "excluded-rows");
      if (existingRows) {
        patchKeyedList(existingRows, [], { getKey: (g) => `excluded:${g.id}` });
      }
      return 0;
    }

    slot.classList.remove("hidden");
    if (getShellMode(slot) !== "excluded_list") {
      slot.innerHTML = `
        <div class="bg-white/90 tv-surface rounded-2xl border border-rose-200/80 shadow-xs overflow-hidden">
          <div class="px-3.5 sm:px-5 py-3 border-b border-rose-100 tv-divider bg-rose-50/60 tv-surface flex flex-wrap items-center justify-between gap-2">
            <div class="min-w-0">
              <h3 class="text-xs sm:text-sm font-extrabold text-rose-900 tv-section-title">🚫 Golfer Không Tính Điểm Giải (OB / Không Xếp Hạng)</h3>
              <p class="text-[11px] text-slate-500 tv-subtext mt-0.5">Ẩn khỏi bảng xếp hạng chính và không xét giải thưởng • Bấm vào dòng để xổ bảng 18 hố.</p>
            </div>
            <span data-slot-key="excluded-count" class="px-2.5 py-0.5 rounded-full text-xs font-extrabold bg-rose-100 text-rose-800 tv-pill-bg shrink-0"></span>
          </div>
          <div data-slot-key="excluded-rows" class="divide-y divide-slate-100 tv-divider"></div>
        </div>
      `;
      setShellMode(slot, "excluded_list");
    }

    patchTextIfChanged(findSlotElement(slot, "excluded-count"), `${list.length} Golfer`);
    const rowsWrap = findSlotElement(slot, "excluded-rows");
    if (!rowsWrap) return 0;

    let expandedExcludedCount = 0;
    for (let i = 0; i < list.length; i++) {
      if (expandedSet?.has(list[i].id)) expandedExcludedCount++;
    }

    const exViewOpts = { showPeoriaHidden, peoriaHiddenForViewer };
    patchKeyedList(rowsWrap, list, {
      getKey: (g) => `excluded:${g.id}`,
      getItemVersion: (g) =>
        buildExcludedGolferVersion(g, isMultiCourse, clubMap, settings, Boolean(expandedSet?.has(g.id)), exViewOpts),
      createNode: (g) => {
        const isExpanded = Boolean(expandedSet?.has(g.id));
        const row = document.createElement("div");
        row.className = isExpanded ? "bg-emerald-50/20" : "";
        row.innerHTML = `
          <div class="stroke-excluded-header cursor-pointer px-3.5 sm:px-5 py-2.5 hover:bg-rose-50/40 transition flex items-center justify-between gap-3">
            <div data-slot-key="info" class="flex items-center gap-2.5 min-w-0"></div>
            <div data-slot-key="score" class="flex items-center gap-2.5 text-right shrink-0 tabular-nums"></div>
          </div>
          <div data-slot-key="detail" class="hidden"></div>
        `;
        const headerEl = row.querySelector?.(".stroke-excluded-header") || row.firstElementChild || row.firstChild;
        if (headerEl) {
          headerEl.onclick = () => invokeToggleExpand(app, g.id);
        }
        patchKeyedSlots(row, this._buildExcludedGolferSlots(g, isMultiCourse, clubMap, settings, isExpanded, exViewOpts));
        return row;
      },
      patchNode: (row, g) => {
        const isExpanded = Boolean(expandedSet?.has(g.id));
        const clsChanged = patchClassIfChanged(row, isExpanded ? "bg-emerald-50/20" : "");
        const headerEl = row.querySelector?.(".stroke-excluded-header") || row.firstElementChild || row.firstChild;
        if (headerEl) {
          headerEl.onclick = () => invokeToggleExpand(app, g.id);
        }
        const res = patchKeyedSlots(
          row,
          this._buildExcludedGolferSlots(g, isMultiCourse, clubMap, settings, isExpanded, exViewOpts)
        );
        return { mutated: clsChanged || res.mutated, cellsPatched: res.slotsPatched };
      }
    });
    return expandedExcludedCount;
  },

  _buildStrokeGolferMobileSlots(g, settings, showCourseTag = false, clubMap = null, viewOpts = {}) {
    const useRawNet = Boolean(viewOpts?.useRawNet);
    const isExpanded = Boolean(viewOpts?.expandedSet?.has(g.id));
    const clubInfo = resolveGolferClubInfo(g, clubMap);
    let rankBadge = `<span class="inline-flex items-center justify-center w-6 h-6 rounded-full bg-slate-100 text-slate-400 font-bold text-[11px] shrink-0">-</span>`;
    if (g.rank === 1) {
      rankBadge = `<span class="inline-flex items-center justify-center w-6 h-6 rounded-full bg-amber-400 text-slate-950 font-black text-[11px] shadow-xs shrink-0">1</span>`;
    } else if (g.rank === 2) {
      rankBadge = `<span class="inline-flex items-center justify-center w-6 h-6 rounded-full bg-slate-300 text-slate-900 font-black text-[11px] shrink-0">2</span>`;
    } else if (g.rank === 3) {
      rankBadge = `<span class="inline-flex items-center justify-center w-6 h-6 rounded-full bg-orange-200 text-orange-950 font-black text-[11px] shrink-0">3</span>`;
    } else if (g.rank) {
      rankBadge = `<span class="inline-flex items-center justify-center w-6 h-6 rounded-full bg-slate-100 text-slate-700 font-extrabold text-[11px] tabular-nums shrink-0">${g.rank}</span>`;
    }

    const rawDiv = String(g.divisionName || "").replace(/^bảng\s+/i, "").trim();
    const divLabel = rawDiv ? (rawDiv.length <= 2 ? `Bảng ${rawDiv}` : rawDiv) : "Bảng A";

    const isPeoria = isPeoriaFormat(settings?.formatType);
    let hdcMetaText = `HDC ${g.inputHdc}`;
    if (settings.formatType === "stroke_sys36") {
      if (g.isFinished) hdcMetaText = `Sys36: ${g.sys36Hdc}`;
      else if (g.played > 0) hdcMetaText = `Sys36 • ${g.sys36PointsTotal}đ`;
      else hdcMetaText = "Sys36";
    } else if (isPeoria) {
      if (g.peoriaReady) hdcMetaText = `HDC ${formatPeoriaNumber(g.peoriaHdc, g.peoriaRoundingMode)}`;
      else if (g.peoriaReason === "missing_hidden_holes") hdcMetaText = "Chưa chọn hố ẩn";
      else hdcMetaText = "Chờ 18 hố";
    }

    const courseMetaHtml = showCourseTag
      ? `<span class="px-1 py-0.2 rounded bg-amber-100 text-amber-900 font-extrabold">Sân ${escapeHtml(g.courseCombo)}</span>`
      : "";

    let thruMobileHtml = `<span class="text-[10px] font-semibold text-slate-400">${escapeHtml(g.teeTime ? String(g.teeTime).slice(0, 5) : "-")}</span>`;
    if (g.state === "finished") {
      thruMobileHtml = `<span class="inline-flex items-center justify-center px-1.5 py-0.5 rounded-md bg-slate-900 text-amber-300 text-[10px] font-black leading-none">F</span>`;
    } else if (g.state === "live") {
      thruMobileHtml = `<span class="inline-flex items-center justify-end gap-0.5 text-[11px] font-extrabold text-emerald-700 leading-none"><span class="w-1.5 h-1.5 rounded-full bg-emerald-500 live-dot shrink-0"></span>T${g.played}</span>`;
    }

    let grossMobileHtml = `<span class="text-xs font-semibold text-slate-300">-</span>`;
    if (g.played > 0) {
      grossMobileHtml = `
        <div class="text-[13px] font-extrabold text-slate-900 leading-tight">${g.rawGrossTotal}</div>
        <div class="text-[10px] leading-tight ${formatMobileToParColorClass(g.grossToPar, g.played)}">${escapeHtml(g.grossToParText)}</div>
      `;
    }

    let netMobileHtml = `<span class="text-xs font-semibold text-slate-300">-</span>`;
    if (g.played > 0) {
      if (settings.formatType === "stroke_stableford") {
        netMobileHtml = `<div class="text-[15px] font-black text-emerald-800 leading-tight">${g.stablefordTotal}<span class="text-[10px] font-bold ml-0.5">đ</span></div>`;
      } else if (isPeoria) {
        const netVal = useRawNet ? g.rawNet : g.officialNet;
        const netParVal = useRawNet ? (g.rawNetToPar ?? g.officialNetToPar) : g.officialNetToPar;
        const netParTxt = useRawNet ? (g.rawNetToParText || g.netToParText) : g.netToParText;
        if (g.peoriaReady && netVal !== null) {
          netMobileHtml = `
            <div class="text-[15px] font-black text-slate-950 leading-tight">${escapeHtml(formatPeoriaNumber(netVal, g.peoriaRoundingMode))}</div>
            <div class="text-[10px] leading-tight ${formatMobileToParColorClass(netParVal, 18)}">(${escapeHtml(netParTxt)})</div>
            ${!useRawNet && g.isNetCut ? `<div class="text-[9px] font-extrabold text-rose-600 leading-none mt-0.5">Cắt âm</div>` : ""}
          `;
        } else {
          netMobileHtml = `<div class="text-[10px] font-semibold leading-tight ${g.peoriaReason === "missing_hidden_holes" ? "text-amber-700" : "text-slate-400"}">${
            g.peoriaReason === "missing_hidden_holes" ? "Chưa chọn hố ẩn" : "Chờ đủ 18 hố"
          }</div>`;
        }
      } else if (g.isFinished) {
        const netDisplay = useRawNet ? g.rawNet : g.officialNet;
        const netParVal = useRawNet ? (g.rawNetToPar ?? g.officialNetToPar) : g.officialNetToPar;
        const netParTxt = useRawNet ? (g.rawNetToParText || g.netToParText) : g.netToParText;
        netMobileHtml = `
          <div class="text-[15px] font-black text-slate-950 leading-tight">${netDisplay}</div>
          <div class="text-[10px] leading-tight ${formatMobileToParColorClass(netParVal, 18)}">(${escapeHtml(netParTxt)})</div>
          ${!useRawNet && g.isNetCut ? `<div class="text-[9px] font-extrabold text-rose-600 leading-none mt-0.5">Cắt âm</div>` : ""}
        `;
      } else {
        const liveNetParTxt = useRawNet ? (g.rawNetToParText || g.netToParText) : g.netToParText;
        const liveNetParVal = useRawNet ? (g.rawNetToPar ?? g.officialNetToPar) : g.officialNetToPar;
        netMobileHtml = `
          <div class="text-[14px] font-black leading-tight ${formatMobileToParColorClass(liveNetParVal, g.played)}">${escapeHtml(liveNetParTxt)}</div>
          <div class="text-[9.5px] font-semibold text-slate-400 leading-tight">Tạm</div>
        `;
      }
    }

    const rankBadgeHtml = rankBadge;
    const identityHtml = `
      <div class="flex items-center gap-2 min-w-0">
        ${renderClubLogoImgHTML(clubInfo, "h-6 w-8")}
        <div class="text-[13px] font-extrabold text-slate-900 leading-snug line-clamp-2 break-words min-w-0">${escapeHtml(g.name)}</div>
      </div>
      <div class="mt-0.5 flex items-center gap-1 flex-wrap text-[10px] font-semibold text-slate-500 leading-tight">
        <span class="px-1.5 py-0.2 rounded bg-slate-100 text-slate-700 font-extrabold">${escapeHtml(divLabel)}</span>
        <span class="tabular-nums">${escapeHtml(hdcMetaText)}</span>
        ${
          settings?.guestConfig?.enabled && g.isGuest
            ? `<span class="px-1.5 py-0.2 rounded bg-amber-50 text-amber-900 border border-amber-300/80 font-extrabold whitespace-nowrap" title="Khách mời (xét giải theo điều lệ)">🎫 KM</span>`
            : clubInfo && !clubInfo.logoUrl
              ? `<span class="px-1.5 py-0.2 rounded bg-emerald-50 text-emerald-800 border border-emerald-200/80 font-bold truncate max-w-[130px]">${escapeHtml(clubInfo.name)}</span>`
              : ""
        }
        ${courseMetaHtml}
        <span class="ml-auto text-[10px] font-bold ${isExpanded ? "text-emerald-700" : "text-slate-400"}">${isExpanded ? "▴ Ẩn" : "▾ 18 hố"}</span>
      </div>
    `;
    const prizeHtml = g.prizeBadge ? renderMobilePrizeBadgeHTML(g.prizeBadge) : "";

    return [
      { key: "rank", className: "mt-0.5", html: rankBadgeHtml },
      { key: "identity", className: "flex-1 min-w-0", html: identityHtml },
      { key: "thru", className: "w-[38px]", html: thruMobileHtml },
      { key: "gross", className: "w-[46px]", html: grossMobileHtml },
      { key: "net", className: "w-[56px]", html: netMobileHtml },
      { key: "prize", className: g.prizeBadge ? "mt-1.5 pl-8" : "hidden", html: prizeHtml },
      {
        key: "detail",
        className: isExpanded ? "block" : "hidden",
        html: isExpanded
          ? buildGolferScorecardBodyHTML(g, settings, {
              variant: "inline-mobile",
              clubInfo,
              useRawNet,
              showPeoriaHidden: Boolean(viewOpts?.showPeoriaHidden)
            })
          : ""
      }
    ];
  },

  _buildStrokeGolferMobileRowHTML(g, settings, shouldFlash, showCourseTag = false, clubMap = null) {
    const flashCls = shouldFlash ? "match-flash" : "";
    const slots = this._buildStrokeGolferMobileSlots(g, settings, showCourseTag, clubMap);
    const byKey = Object.fromEntries(slots.map((s) => [s.key, s]));
    return `
      <div onclick="App.openGolferScorecard('${escapeJsStr(g.id)}')" class="cursor-pointer px-2.5 py-2.5 active:bg-orange-50/70 hover:bg-orange-50/40 transition ${flashCls}">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-start gap-2 flex-1 min-w-0">
            <div class="${byKey.rank.className}">${byKey.rank.html}</div>
            <div class="${byKey.identity.className}">${byKey.identity.html}</div>
          </div>

          <div class="shrink-0 flex items-center gap-1.5 text-right tabular-nums">
            <div class="${byKey.thru.className}">${byKey.thru.html}</div>
            <div class="${byKey.gross.className}">${byKey.gross.html}</div>
            <div class="${byKey.net.className}">${byKey.net.html}</div>
          </div>
        </div>
        ${byKey.prize.html ? `<div class="${byKey.prize.className}">${byKey.prize.html}</div>` : ""}
      </div>
    `;
  },

  _buildStrokeGolferRowCells(g, settings, showCourseTag = false, clubMap = null, app = null, viewOpts = {}) {
    const hideDivision = Boolean(viewOpts?.hideDivision);
    const sortCol = viewOpts?.sortCol || "";
    const useRawNet = Boolean(viewOpts?.useRawNet);
    const isExpanded = Boolean(viewOpts?.expandedSet?.has(g.id));
    const grossSortCls = sortCol === "gross" ? " lb-sort-col" : "";
    const netSortCls = sortCol === "net" ? " lb-sort-col" : "";
    const clubInfo = resolveGolferClubInfo(g, clubMap);
    const rankDelta = app?.state?.tvMode ? Number(app.state.tvRankDeltaMap?.[g.id] || 0) : 0;
    const rankDeltaHtml =
      rankDelta > 0
        ? `<span class="tv-rank-delta text-emerald-400 font-black ml-1">▲</span>`
        : rankDelta < 0
          ? `<span class="tv-rank-delta text-rose-400 font-black ml-1">▼</span>`
          : "";
    let rankBadge = `<span class="text-slate-400 font-bold">-</span>`;
    if (g.rank === 1) {
      rankBadge = `<span class="inline-flex items-center justify-center w-7 h-7 rounded-full bg-amber-400 text-slate-950 font-black text-xs shadow-sm">1</span>${rankDeltaHtml}`;
    } else if (g.rank === 2) {
      rankBadge = `<span class="inline-flex items-center justify-center w-7 h-7 rounded-full bg-slate-300 text-slate-900 font-black text-xs">2</span>${rankDeltaHtml}`;
    } else if (g.rank === 3) {
      rankBadge = `<span class="inline-flex items-center justify-center w-7 h-7 rounded-full bg-orange-200 text-orange-950 font-black text-xs">3</span>${rankDeltaHtml}`;
    } else if (g.rank) {
      rankBadge = `<span class="font-extrabold text-slate-700 tv-section-title tabular-nums">${g.rank}</span>${rankDeltaHtml}`;
    }

    let thruHtml = `<span class="text-xs text-slate-400 tv-subtext">${escapeHtml(g.thruLabel)}</span>`;
    if (g.state === "live") {
      thruHtml = `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[11px] font-bold whitespace-nowrap"><span class="w-1.5 h-1.5 rounded-full bg-emerald-500 live-dot"></span>${escapeHtml(g.thruLabel)}</span>`;
    } else if (g.state === "finished") {
      thruHtml = `<span class="inline-flex items-center px-2 py-0.5 rounded-full bg-slate-900 text-amber-300 text-[11px] font-black">F (18)</span>`;
    }

    let grossHtml = `<span class="text-slate-300">-</span>`;
    if (g.played > 0) {
      grossHtml = `<span class="font-extrabold text-slate-900 tv-section-title tabular-nums">${g.rawGrossTotal}</span>`;
    }

    const toParCls = formatToParColorClass(g.grossToPar, g.played);
    const toParHtml = `<span class="tabular-nums ${toParCls}">${escapeHtml(g.grossToParText)}</span>`;

    const isPeoria = isPeoriaFormat(settings?.formatType);
    let hdcCellHtml = `<span class="font-bold text-slate-600 tv-subtext tabular-nums">${escapeHtml(g.inputHdc)}</span>`;
    if (settings.formatType === "stroke_sys36") {
      if (g.isFinished) {
        hdcCellHtml = `
          <div class="leading-tight tabular-nums">
            <span class="font-extrabold text-indigo-700 tv-lion-label">${g.sys36Hdc}</span>
            <span class="block text-[10px] text-slate-400">${g.sys36PointsTotal} đ</span>
          </div>
        `;
      } else if (g.played > 0) {
        hdcCellHtml = `<span class="px-2 py-0.5 rounded-md bg-indigo-50 text-indigo-800 text-[11px] font-bold tabular-nums whitespace-nowrap">${g.sys36PointsTotal} đ</span>`;
      } else {
        hdcCellHtml = `<span class="text-slate-400 text-xs">Sys36</span>`;
      }
    } else if (isPeoria) {
      if (g.peoriaReady) {
        hdcCellHtml = `<span class="font-extrabold text-indigo-700 tv-lion-label tabular-nums">${escapeHtml(formatPeoriaNumber(g.peoriaHdc, g.peoriaRoundingMode))}</span>`;
      } else if (g.peoriaReason === "missing_hidden_holes") {
        hdcCellHtml = `<span class="text-amber-700 text-xs font-bold">Chưa chọn hố ẩn</span>`;
      } else {
        hdcCellHtml = `<span class="text-slate-400 text-xs font-semibold">Chờ 18 hố</span>`;
      }
    }

    let netCellHtml = `<span class="text-slate-300">-</span>`;
    if (g.played > 0) {
      if (settings.formatType === "stroke_stableford") {
        netCellHtml = `<span class="inline-flex items-center px-2.5 py-1 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 font-black tabular-nums">${g.stablefordTotal} đ</span>`;
      } else if (isPeoria) {
        const netVal = useRawNet ? g.rawNet : g.officialNet;
        const netParVal = useRawNet ? (g.rawNetToPar ?? g.officialNetToPar) : g.officialNetToPar;
        const netParTxt = useRawNet ? (g.rawNetToParText || g.netToParText) : g.netToParText;
        if (g.peoriaReady && netVal !== null) {
          const formattedNet = formatPeoriaNumber(netVal, g.peoriaRoundingMode);
          const formattedRawNet = formatPeoriaNumber(g.rawNet, g.peoriaRoundingMode);
          netCellHtml = `
            <div class="leading-tight tabular-nums">
              <span class="font-black text-base text-slate-900 tv-section-title">${escapeHtml(formattedNet)}</span>
              <span class="text-[11px] font-bold ml-0.5 ${formatToParColorClass(netParVal, 18)}">(${escapeHtml(netParTxt)})</span>
              ${
                !useRawNet && g.isNetCut
                  ? `<span class="block text-[10px] font-extrabold text-rose-600" title="Điểm Net thực tế ${escapeHtml(formattedRawNet)}, bị cắt âm chốt ở ${escapeHtml(formattedNet)}">Cắt âm (Gốc ${escapeHtml(formattedRawNet)})</span>`
                  : ""
              }
            </div>
          `;
        } else {
          netCellHtml = `<span class="text-xs font-semibold ${g.peoriaReason === "missing_hidden_holes" ? "text-amber-700" : "text-slate-400"}">${
            g.peoriaReason === "missing_hidden_holes" ? "Chưa chọn hố ẩn" : "Chờ đủ 18 hố"
          }</span>`;
        }
      } else if (settings.formatType === "stroke_sys36") {
        if (g.isFinished) {
          netCellHtml = `
            <div class="leading-tight tabular-nums">
              <span class="font-black text-base text-slate-900 tv-section-title">${g.officialNet}</span>
              <span class="block text-[10px] font-bold ${formatToParColorClass(g.officialNetToPar, 18)}">(${escapeHtml(g.netToParText)})</span>
            </div>
          `;
        } else {
          netCellHtml = `
            <div class="leading-tight tabular-nums">
              <span class="text-xs font-extrabold text-slate-600 tv-subtext">Tạm ${escapeHtml(g.netToParText)}</span>
              <span class="block text-[10px] text-slate-400">Chờ đủ 18 hố</span>
            </div>
          `;
        }
      } else {
        if (g.isFinished) {
          const netDisplay = useRawNet ? g.rawNet : g.officialNet;
          const netParVal = useRawNet ? (g.rawNetToPar ?? g.officialNetToPar) : g.officialNetToPar;
          const netParTxt = useRawNet ? (g.rawNetToParText || g.netToParText) : g.netToParText;
          netCellHtml = `
            <div class="leading-tight tabular-nums">
              <span class="font-black text-base text-slate-900 tv-section-title">${netDisplay}</span>
              <span class="text-[11px] font-bold ml-0.5 ${formatToParColorClass(netParVal, 18)}">(${escapeHtml(netParTxt)})</span>
              ${
                !useRawNet && g.isNetCut
                  ? `<span class="block text-[10px] font-extrabold text-rose-600" title="Điểm Net thực tế ${g.rawNet}, bị cắt âm chốt ở ${g.officialNet}">Cắt âm (Gốc ${g.rawNet})</span>`
                  : ""
              }
            </div>
          `;
        } else {
          const liveNetParTxt = useRawNet ? (g.rawNetToParText || g.netToParText) : g.netToParText;
          netCellHtml = `
            <div class="leading-tight tabular-nums">
              <span class="font-extrabold text-slate-800 tv-section-title">${escapeHtml(liveNetParTxt)}</span>
              <span class="block text-[10px] text-slate-400">Tạm (${g.played} hố)</span>
            </div>
          `;
        }
      }
    }

    // Chỉ hiện cụm sân khi giải dùng nhiều cụm (1 cụm thì Hero đã ghi rõ tên sân)
    const courseTag = showCourseTag
      ? `<span class="px-1.5 py-0.2 rounded bg-amber-100 text-amber-900 text-[10px] font-extrabold">⛳ Sân ${escapeHtml(g.courseCombo)}</span>`
      : "";
    const shotgunTag = g.hasKnownStartHole
      ? `<span class="text-[10px] font-bold text-emerald-700">🚩 Hố ${g.startHole}</span>`
      : "";

    const golferHtml = `
      <div class="flex items-center gap-2 flex-wrap tv-golfer-primary-row">
        ${renderClubLogoImgHTML(clubInfo, "h-7 w-9")}
        <span class="tv-golfer-name font-extrabold text-slate-900 tv-section-title truncate">${escapeHtml(g.name)}</span>
        ${
          settings?.guestConfig?.enabled && g.isGuest
            ? `<span class="tv-club-pill px-1.5 py-0.2 rounded bg-amber-50 border border-amber-300/80 tv-pill-bg text-amber-900 text-[10px] font-extrabold whitespace-nowrap" title="Khách mời (xét giải theo điều lệ)">🎫 KM</span>`
            : clubInfo
              ? `<span class="tv-club-pill px-1.5 py-0.2 rounded bg-emerald-50 border border-emerald-200/80 tv-pill-bg text-emerald-900 text-[10px] font-bold whitespace-nowrap">${escapeHtml(clubInfo.name)}</span>`
              : ""
        }
      </div>
      <div class="tv-hide flex items-center gap-2 text-[11px] text-slate-500 tv-subtext mt-0.5 flex-wrap">
        <span class="font-semibold">${escapeHtml(g.flightName)}</span>
        ${courseTag}
        ${shotgunTag}
      </div>
    `;

    return [
      { key: "rank", className: "tv-col-rank py-3 px-3 text-center", html: rankBadge },
      { key: "golfer", className: "tv-col-golfer py-3 px-3", html: golferHtml },
      {
        key: "division",
        className: `tv-col-div py-3 px-2.5 text-center${hideDivision ? " hidden" : ""}`,
        html: `<span class="px-2 py-0.5 rounded-lg bg-slate-100 tv-pill-bg text-slate-700 text-[11px] font-bold whitespace-nowrap">${escapeHtml(g.divisionName)}</span>`
      },
      { key: "thru", className: "tv-col-thru py-3 px-2.5 text-center", html: thruHtml },
      { key: "gross", className: `tv-col-gross py-3 px-2.5 text-center${grossSortCls}`, html: grossHtml },
      { key: "toPar", className: `tv-col-topar py-3 px-2.5 text-center${grossSortCls}`, html: toParHtml },
      { key: "hdc", className: "tv-col-hdc tv-hide py-3 px-2.5 text-center", html: hdcCellHtml },
      { key: "net", className: `tv-col-net py-3 px-3 text-center${netSortCls}`, html: netCellHtml },
      { key: "prize", className: "tv-col-prize py-3 px-3 text-right", html: renderPrizeBadgeHTML(g.prizeBadge) },
      {
        key: "action",
        className: "tv-hide py-3 px-2.5 text-right whitespace-nowrap",
        html: `<button type="button" onclick="event.stopPropagation(); App.openGolferScorecard('${escapeJsStr(g.id)}')" class="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-100 hover:bg-emerald-100 text-slate-700 hover:text-emerald-900 text-[11px] font-extrabold border border-slate-200 transition" title="Mở bảng điểm dạng cửa sổ"><span>⤢</span><span>Chi tiết</span></button><span class="inline-block ml-1.5 text-slate-400 text-xs font-black stroke-expand-chevron${isExpanded ? " is-open" : ""}" aria-hidden="true">▾</span>`
      }
    ];
  },

  _buildStrokeGolferRowHTML(g, settings, shouldFlash, showCourseTag = false, clubMap = null) {
    const flashCls = shouldFlash ? "match-flash" : "";
    const cells = this._buildStrokeGolferRowCells(g, settings, showCourseTag, clubMap);
    return `
      <tr onclick="App.openGolferScorecard('${escapeJsStr(g.id)}')" class="cursor-pointer hover:bg-orange-50/50 transition ${flashCls}">
        ${cells.map((c) => `<td class="${c.className}">${c.html}</td>`).join("")}
      </tr>
    `;
  },

  _buildStrokeFlightCardSlots(fl, settings, clubMap = null, viewOpts = {}) {
    const s = fl.stats;
    const isPeoria = isPeoriaFormat(settings?.formatType);
    const peoriaHiddenForViewer = Boolean(viewOpts?.peoriaHiddenForViewer);
    const lockState = StrokePlayEngine.getFlightLockState(fl, s, settings, DataService.nowServer());
    const playersHtml = fl.players
      .map((p) => {
        const clubInfo = resolveGolferClubInfo(p, clubMap);
        const primaryMetric =
          p.played === 0
            ? "-"
            : settings.formatType === "stroke_stableford"
              ? `${p.stablefordTotal} đ`
              : isPeoria
                ? p.peoriaReady && p.officialNet !== null
                  ? `Net ${formatPeoriaNumber(p.officialNet, p.peoriaRoundingMode)}`
                  : p.peoriaReason === "missing_hidden_holes"
                    ? "Chưa chọn hố ẩn"
                    : "Chờ 18 hố"
                : p.isFinished
                  ? `Net ${p.officialNet}`
                  : `Net ${p.netToParText}`;
        return `
          <div onclick="App.openGolferScorecard('${escapeJsStr(p.id)}')" class="cursor-pointer py-2 px-2.5 rounded-xl hover:bg-slate-50 tv-surface flex items-center justify-between gap-2 border border-transparent hover:border-slate-200 transition ${
            p.excluded ? "opacity-65" : ""
          }">
            <div class="min-w-0">
              <div class="flex items-center gap-2 min-w-0">
                ${renderClubLogoImgHTML(clubInfo, "h-7 w-9")}
                <div class="text-xs sm:text-sm font-bold text-slate-900 tv-section-title truncate">
                  ${escapeHtml(p.name)}
                  ${p.excluded ? `<span class="ml-1 px-1.5 py-0.2 rounded bg-rose-100 border border-rose-200 text-rose-800 text-[10px] font-black">${p.excludedByGuestPolicy ? "OB·KM" : "OB"}</span>` : ""}
                  ${
                    settings?.guestConfig?.enabled && p.isGuest
                      ? `<span class="ml-1 px-1.5 py-0.2 rounded bg-amber-50 border border-amber-300/80 tv-pill-bg text-amber-900 text-[10px] font-extrabold">🎫 KM</span>`
                      : clubInfo
                        ? `<span class="ml-1 px-1.5 py-0.2 rounded bg-emerald-50 border border-emerald-200/80 tv-pill-bg text-emerald-900 text-[10px] font-bold">${escapeHtml(clubInfo.name)}</span>`
                        : ""
                  }
                  <span class="text-[11px] font-semibold text-slate-500">(${
                    peoriaHiddenForViewer
                      ? escapeHtml(p.divisionName)
                      : `${escapeHtml(p.divisionName)} • HDC ${escapeHtml(p.effectiveHdc)}`
                  })</span>
                </div>
              </div>
              ${!peoriaHiddenForViewer && p.prizeBadge ? `<div class="mt-0.5">${renderPrizeBadgeHTML(p.prizeBadge)}</div>` : ""}
            </div>
            <div class="text-right shrink-0 tabular-nums">
              ${
                peoriaHiddenForViewer
                  ? `
                    <div class="text-xs sm:text-sm font-bold text-slate-500 tv-subtext">Chờ công bố</div>
                    <div class="text-[11px] font-semibold text-slate-400">${escapeHtml(p.thruLabel)}</div>
                  `
                  : `
                    <div class="text-xs sm:text-sm font-black text-slate-900 tv-section-title">
                      ${p.played > 0 ? `Gross ${p.rawGrossTotal} (${escapeHtml(p.grossToParText)})` : "Chưa đánh"}
                    </div>
                    <div class="text-[11px] font-bold text-emerald-700">${escapeHtml(primaryMetric)} • ${escapeHtml(p.thruLabel)}</div>
                  `
              }
            </div>
          </div>
        `;
      })
      .join("");

    const headerHtml = `
      <div class="flex items-center gap-1.5 flex-wrap">
        <span class="px-2.5 py-0.5 rounded-lg bg-slate-900 text-amber-300 text-xs font-black">${escapeHtml(fl.flightName)}</span>
        <span class="px-2 py-0.5 rounded-md bg-amber-100 text-amber-900 text-[11px] font-extrabold">⛳ Sân ${escapeHtml(s.courseCombo)}</span>
        <span class="px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-800 border border-emerald-200 text-[11px] font-extrabold">🚩 XP Hố ${s.startHole}</span>
        ${fl.teeTime ? `<span class="text-xs text-slate-500 font-semibold">Tee ${escapeHtml(fl.teeTime)}</span>` : ""}
        ${lockState.isLocked ? `<span class="px-2 py-0.5 rounded-md bg-slate-800 text-amber-200 text-[10px] font-extrabold">🔒 Đã khóa</span>` : ""}
      </div>
      <span class="text-xs font-extrabold text-slate-700 tv-subtext">${escapeHtml(s.thruLabel)}</span>
    `;

    return [
      { key: "header", html: headerHtml },
      { key: "players", html: playersHtml }
    ];
  },

  _buildStrokeFlightCardHTML(fl, settings, clubMap = null) {
    const slots = this._buildStrokeFlightCardSlots(fl, settings, clubMap);
    return `
      <article class="bg-white tv-surface rounded-2xl border border-slate-200 shadow-sm p-4 space-y-2.5">
        <div class="flex items-center justify-between gap-2 pb-2 border-b border-slate-100 tv-divider flex-wrap">
          ${slots[0].html}
        </div>
        <div class="divide-y divide-slate-100 tv-divider">
          ${slots[1].html}
        </div>
      </article>
    `;
  },

  // ==========================================================================
  // 2. MODAL SCORECARD 18 HỐ CHO GOLFER ĐẤU GẬY
  // ==========================================================================
};
