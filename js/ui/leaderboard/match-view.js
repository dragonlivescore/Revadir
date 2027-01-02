/**
 * Giao diện Bảng Xếp Hạng Đối Kháng (Match Play — Hero 2 đội, Tab ngày/sân & Thẻ từng trận).
 */

import { getCourseData } from "../../config/courses.js";
import { MatchPlayEngine } from "../../engines/match-play-engine.js";
import {
  DataService,
  sanitizeLogoUrl,
  sanitizeBannerUrl,
  normalizeBannerMetaPosition,
  normalizeBannerOverlaySize,
  resolveEffectiveBannerLayout,
  normalizeTournamentLogoUrls
} from "../../services/data-service.js";
import { getResultStatusMeta, normalizeResultStatus } from "../../services/audit-service.js";
import { createRevisionMemoCache } from "../../services/evaluation-cache.js";
import { escapeHtml, escapeJsStr } from "../../utils/dom.js";
import { LEADERBOARD_MATCHPLAY_INNER_HTML } from "../matchplay-templates.js";
import {
  DEFAULT_RIGHT_CREST_HTML,
  HERO_MATCHPLAY_TEMPLATE_HTML,
  renderTournamentLogosStripHTML,
  renderTournamentBannerFrameHTML,
  renderBannerCornerOverlayHTML,
  getBannerOverlayHeightClasses,
  renderBannerVenueMetaStripHTML,
  setElText,
  setElHtml,
  toggleElHidden,
  formatPoints,
  getTeamShort
} from "./helpers.js";
import {
  patchHtmlIfChanged,
  patchClassIfChanged,
  patchKeyedSlots,
  patchKeyedList
} from "./keyed-patcher.js";

const matchEvalIds = new WeakMap();
let nextMatchEvalId = 1;
const matchFilterMemo = createRevisionMemoCache(16);

function getMatchEvalRevToken(ev, app) {
  if (!ev || typeof ev !== "object") return "none";
  let id = matchEvalIds.get(ev);
  if (!id) {
    id = nextMatchEvalId++;
    matchEvalIds.set(ev, id);
  }
  const revKey = app?.state?.evaluationRevisionKey || "";
  return revKey ? `${id}:${revKey}` : String(id);
}

function buildMatchCardVersion(m, settings, showDayTag, showCourseBadge, isFlashed, tvMode) {
  const s = m.stats || {};
  const lockState = MatchPlayEngine.getMatchLockState(m, s, settings, DataService.nowServer());
  const order = Array.isArray(s.order) ? s.order : [];
  let holesSig = "";
  for (let i = 0; i < order.length; i++) {
    holesSig += (s.holes?.[String(order[i])] || ".") + ",";
  }
  const teamASig = (m.teamAPlayers || []).map((p) => `${p.name ?? ""}:${p.hdc ?? ""}`).join(";");
  const teamBSig = (m.teamBPlayers || []).map((p) => `${p.name ?? ""}:${p.hdc ?? ""}`).join(";");
  return (
    `${m.id}|${m.matchCode ?? ""}|${m.format ?? ""}|${m.day ?? ""}|${m.teeTime ?? ""}|${s.courseCombo ?? ""}|` +
    `${s.state ?? ""}|${s.played ?? ""}|${s.shortStatus ?? ""}|${s.winner ?? ""}|${s.leader ?? ""}|` +
    `${s.isFinished ? 1 : 0}|${s.isEarlyFinish ? 1 : 0}|${s.isDormie ? 1 : 0}|${s.startingUp ?? ""}|` +
    `${s.thruLabel ?? ""}|${s.winsA ?? ""}|${s.winsB ?? ""}|${s.halved ?? ""}|` +
    `${s.totalHdcA ?? ""}|${s.totalHdcB ?? ""}|${s.startHole ?? ""}|${s.hasKnownStartHole ? 1 : 0}|` +
    `${lockState.isLocked ? 1 : 0}|${lockState.label || ""}|${isFlashed ? 1 : 0}|${showDayTag ? 1 : 0}|${showCourseBadge ? 1 : 0}|` +
    `${tvMode ? 1 : 0}|${settings?.teamAName ?? ""}|${settings?.teamBName ?? ""}|${teamASig}|${teamBSig}|${holesSig}`
  );
}

export const matchViewMixin = {
  _resetMatchViewMemoCache() {
    matchFilterMemo.clear();
  },
  ensureMatchPlayMounted() {
    const heroEl = document.getElementById("hero-matchplay");
    if (heroEl && heroEl.dataset.mounted !== "1") {
      heroEl.innerHTML = HERO_MATCHPLAY_TEMPLATE_HTML;
      heroEl.dataset.mounted = "1";
    }
    const secEl = document.getElementById("leaderboard-matchplay-section");
    if (secEl && secEl.dataset.mounted !== "1") {
      secEl.innerHTML = LEADERBOARD_MATCHPLAY_INNER_HTML;
      secEl.dataset.mounted = "1";
    }
  },


  renderMatchLeaderboard(app, changedMatchIds = new Set(), options = {}) {
    const { settings } = app.state.tournament;
    const ev = app.state.evaluation;
    const hasMultiDay = ev.hasMultiDay;
    const daysCount = ev.effectiveDaysCount || 1;
    const showDay2 = hasMultiDay ? Boolean(settings.showDay2Public) : false;
    const shortA = getTeamShort(settings.teamAName, "Đội A");
    const shortB = getTeamShort(settings.teamBName, "Đội B");

    const day1Course = MatchPlayEngine.getCourseForDay(1, settings);
    const day2Course = MatchPlayEngine.getCourseForDay(2, settings);
    const day3Course = MatchPlayEngine.getCourseForDay(3, settings);

    const pub = !hasMultiDay ? ev.overall : showDay2 ? ev.overall : ev.day1;
    const pubTarget = pub.totalMatches > 0 ? pub.totalMatches / 2 + 0.5 : 0;
    const pubChampion = !hasMultiDay || showDay2 ? ev.champion : null;

    document.title = `${settings.name} • Dragon Golf Links Live Score`;
    setElText("lb-tournament-name", settings.name);
    setElText("lb-tournament-subtitle", settings.subtitle || "Dragon Golf Links");
    const statusWrap = document.getElementById("lb-match-result-status-wrap");
    if (statusWrap) {
      const resultStatus = normalizeResultStatus(settings.resultStatus, "LIVE");
      if (resultStatus === "LIVE") {
        patchHtmlIfChanged(statusWrap, "");
        statusWrap.classList.add("hidden");
      } else {
        const meta = getResultStatusMeta(resultStatus);
        patchHtmlIfChanged(
          statusWrap,
          `<span class="px-3 py-0.5 rounded-full border text-[11px] font-black ${meta.badgeCls}">${escapeHtml(meta.badgeText)}</span>`
        );
        statusWrap.classList.remove("hidden");
      }
    }
    setElText(
      "lb-hero-eyebrow",
      hasMultiDay
        ? `TỔNG TỶ SỐ TOÀN GIẢI (CỘNG DỒN ${daysCount} NGÀY THI ĐẤU)`
        : `TỔNG TỶ SỐ ĐỐI KHÁNG • ${ev.usedCourseCombos.map((c) => `SÂN ${c}`).join(" + ")}`
    );

    // Logo Giải / CLB tổ chức ở góc phải (1–4 logo cân xứng với Logo Dragon Golf Links bên trái)
    const tournamentLogoUrls = normalizeTournamentLogoUrls(
      settings.tournamentLogoUrls,
      settings.tournamentLogoUrl
    );
    const hasWideMultiLogos = tournamentLogoUrls.length === 2 || tournamentLogoUrls.length === 3;
    const heroGridEl = document.getElementById("lb-match-hero-grid");
    const leftColEl = document.getElementById("lb-match-left-col");
    const centerColEl = document.getElementById("lb-match-center-col");
    const rightCrestEl = document.getElementById("lb-right-crest");
    const mobileTourLogoEl = document.getElementById("lb-mobile-tournament-logo");

    // Banner giải đấu (Banner lớn phủ thẻ đáy / 2 cột trên PC / Toàn chiều rộng)
    const bannerUrl = sanitizeBannerUrl(settings.bannerUrl);
    const hasBanner = Boolean(bannerUrl);
    const hideDefaultHeader = hasBanner && settings.bannerHideDefaultHeader !== false;
    const detectedRatio = Number(settings.bannerAspectRatio) || Number(settings._detectedBannerAspectRatio) || 0;
    const effectiveBannerLayout = hasBanner
      ? resolveEffectiveBannerLayout(settings.bannerDisplayMode, detectedRatio)
      : "none";
    const bannerMetaPosition = normalizeBannerMetaPosition(settings.bannerMetaPosition);
    const bannerOverlaySize = normalizeBannerOverlaySize(settings.bannerOverlaySize);
    const useOverlayBanner = Boolean(hasBanner && hideDefaultHeader && effectiveBannerLayout === "overlay");
    const useSplitBanner = Boolean(hasBanner && hideDefaultHeader && effectiveBannerLayout === "split");

    const matchMainEl = document.getElementById("lb-match-hero-main");
    const matchBannerColEl = document.getElementById("lb-match-banner-col");
    const matchScoreboardColEl = document.getElementById("lb-match-scoreboard-col");
    const matchBannerMetaEl = document.getElementById("lb-match-banner-meta");
    const matchScoreboardCardEl = document.getElementById("lb-match-scoreboard-card");

    const resultStatus = normalizeResultStatus(settings.resultStatus, "LIVE");
    const statusBadge =
      resultStatus !== "LIVE"
        ? `<span class="px-2.5 py-0.5 rounded-full border text-[11px] font-black ${getResultStatusMeta(resultStatus).badgeCls}">${escapeHtml(getResultStatusMeta(resultStatus).badgeText)}</span>`
        : "";
    const coursesPill = `<span class="px-2.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-200 border border-emerald-400/30">⛳ ${escapeHtml(ev.usedCourseCombos.map((c) => `Sân ${c}`).join(" + "))}</span>`;
    const formatPill = `<span class="px-2.5 py-0.5 rounded-full bg-orange-500/20 text-orange-200 border border-orange-400/30">⚔️ Đối Kháng${hasMultiDay ? ` • ${daysCount} Ngày` : ""}</span>`;
    const matchBadgesNoStatus = `${coursesPill}${formatPill}`;
    const matchBadgesAll = `${matchBadgesNoStatus}${statusBadge}`;

    if (heroGridEl) {
      if (hideDefaultHeader) {
        patchClassIfChanged(heroGridEl, "hidden");
      } else {
        patchClassIfChanged(
          heroGridEl,
          hasWideMultiLogos
            ? "grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,2.15fr)_minmax(0,1fr)] items-center gap-y-3 lg:gap-x-4 mb-5"
            : "grid grid-cols-1 sm:grid-cols-12 items-center gap-y-3 sm:gap-x-4 mb-5"
        );
      }
    }
    if (matchMainEl) {
      if (useOverlayBanner) {
        const overlayHeightCls = getBannerOverlayHeightClasses(bannerOverlaySize);
        patchClassIfChanged(
          matchMainEl,
          `hero-banner-overlay-stage hero-match-overlay-stage relative rounded-2xl sm:rounded-3xl md:overflow-hidden md:border md:border-white/20 md:shadow-2xl md:bg-slate-950 md:flex md:flex-col md:justify-end ${overlayHeightCls}`
        );
      } else if (useSplitBanner) {
        patchClassIfChanged(
          matchMainEl,
          "hero-match-split-grid grid grid-cols-1 lg:grid-cols-12 gap-3.5 lg:gap-4 items-stretch"
        );
      } else {
        patchClassIfChanged(matchMainEl, "space-y-3.5");
      }
    }
    if (matchBannerColEl) {
      if (useOverlayBanner) {
        const cornerOverlayHtml = renderBannerCornerOverlayHTML({
          metaPosition: bannerMetaPosition,
          badgesHtml: matchBadgesNoStatus,
          statusBadgeHtml: statusBadge
        });
        patchClassIfChanged(
          matchBannerColEl,
          "hero-banner-wrap hero-banner-overlay-media relative w-full aspect-[16/9] md:aspect-auto md:absolute md:inset-0 md:h-full rounded-2xl md:rounded-none overflow-hidden border border-white/20 md:border-0 shadow-xl md:shadow-none bg-slate-950"
        );
        patchHtmlIfChanged(
          matchBannerColEl,
          `
            <img src="${escapeHtml(bannerUrl)}" alt="" aria-hidden="true" class="hero-banner-blur-bg md:hidden" />
            <img src="${escapeHtml(bannerUrl)}" alt="${escapeHtml(settings.name || "Banner Giải Đấu")}"
              onload="window.App?.onHeroBannerImageLoad?.(this)"
              onerror="this.closest('.hero-banner-overlay-media')?.classList.add('hidden')"
              class="relative z-10 w-full h-full object-contain md:object-cover md:object-top block" />
            <div class="hero-banner-overlay-scrim hidden md:block pointer-events-none absolute inset-x-0 bottom-0 h-[55%] bg-gradient-to-t from-slate-950/92 via-slate-950/55 to-transparent z-[12]"></div>
            ${cornerOverlayHtml}
          `
        );
      } else if (hasBanner) {
        const useCornersOnFull = hideDefaultHeader && !useSplitBanner && bannerMetaPosition !== "bar";
        const fullCornerOverlayHtml = useCornersOnFull
          ? renderBannerCornerOverlayHTML({
              metaPosition: bannerMetaPosition,
              badgesHtml: matchBadgesNoStatus,
              statusBadgeHtml: statusBadge
            })
          : "";
        patchClassIfChanged(
          matchBannerColEl,
          useSplitBanner
            ? "hero-banner-wrap lg:col-span-5 flex flex-col"
            : "hero-banner-wrap block"
        );
        patchHtmlIfChanged(
          matchBannerColEl,
          renderTournamentBannerFrameHTML(
            bannerUrl,
            settings.name,
            useSplitBanner ? "split" : "full",
            fullCornerOverlayHtml
          )
        );
      } else {
        patchClassIfChanged(matchBannerColEl, "hidden hero-banner-wrap");
        patchHtmlIfChanged(matchBannerColEl, "");
      }
    }
    if (matchScoreboardColEl) {
      if (useOverlayBanner) {
        patchClassIfChanged(
          matchScoreboardColEl,
          "hero-banner-overlay-bottom relative z-20 mt-2.5 md:mt-auto md:px-4 md:pb-4 lg:px-5 lg:pb-5 space-y-2.5 min-w-0"
        );
      } else if (useSplitBanner) {
        patchClassIfChanged(
          matchScoreboardColEl,
          "lg:col-span-7 flex flex-col justify-between gap-2.5 min-w-0"
        );
      } else {
        patchClassIfChanged(matchScoreboardColEl, "space-y-3 min-w-0");
      }
    }
    if (matchScoreboardCardEl) {
      if (useOverlayBanner) {
        patchClassIfChanged(
          matchScoreboardCardEl,
          "rounded-3xl bg-slate-950/75 backdrop-blur-md border border-white/20 p-4 sm:p-5 shadow-2xl space-y-3.5"
        );
      } else {
        patchClassIfChanged(
          matchScoreboardCardEl,
          useSplitBanner
            ? "rounded-3xl bg-black/35 backdrop-blur-md border border-white/15 p-4 sm:p-5 shadow-2xl space-y-3.5 flex-1 flex flex-col justify-between"
            : "rounded-3xl bg-black/35 backdrop-blur-md border border-white/15 p-4 sm:p-5 shadow-2xl space-y-3.5"
        );
      }
    }
    if (matchBannerMetaEl) {
      if (hideDefaultHeader) {
        const useCornerMode = !useSplitBanner && bannerMetaPosition !== "bar";
        patchClassIfChanged(
          matchBannerMetaEl,
          useCornerMode ? "hero-banner-meta-strip md:hidden block" : "hero-banner-meta-strip block"
        );
        patchHtmlIfChanged(
          matchBannerMetaEl,
          renderBannerVenueMetaStripHTML({
            badgesHtml: matchBadgesAll,
            compact: useSplitBanner || useOverlayBanner
          })
        );
      } else {
        patchClassIfChanged(matchBannerMetaEl, "hidden hero-banner-meta-strip");
        patchHtmlIfChanged(matchBannerMetaEl, "");
      }
    }
    if (leftColEl) {
      patchClassIfChanged(
        leftColEl,
        hasWideMultiLogos
          ? "flex items-center justify-center lg:justify-start gap-2.5 sm:gap-3 flex-wrap"
          : "sm:col-span-2 flex items-center justify-center sm:justify-start gap-3"
      );
    }
    if (centerColEl) {
      patchClassIfChanged(centerColEl, hasWideMultiLogos ? "text-center min-w-0" : "sm:col-span-8 text-center");
    }
    if (rightCrestEl) {
      patchClassIfChanged(
        rightCrestEl,
        hasWideMultiLogos
          ? "hidden lg:flex justify-end items-center"
          : "hidden sm:flex sm:col-span-2 justify-end items-center"
      );
      patchHtmlIfChanged(
        rightCrestEl,
        tournamentLogoUrls.length > 0
          ? renderTournamentLogosStripHTML(tournamentLogoUrls, settings.name, "desktop")
          : DEFAULT_RIGHT_CREST_HTML
      );
    }
    if (mobileTourLogoEl) {
      if (tournamentLogoUrls.length > 0) {
        patchClassIfChanged(
          mobileTourLogoEl,
          `${hasWideMultiLogos ? "lg:hidden" : "sm:hidden"} inline-flex items-center justify-center gap-2 sm:gap-2.5 shrink-0`
        );
        patchHtmlIfChanged(
          mobileTourLogoEl,
          renderTournamentLogosStripHTML(tournamentLogoUrls, settings.name, "mobile")
        );
      } else {
        patchClassIfChanged(mobileTourLogoEl, "hidden");
        patchHtmlIfChanged(mobileTourLogoEl, "");
      }
    }

    // Logo Đội A & Đội B hai bên bảng tổng tỷ số (tự ẩn khung ảnh nếu đội không có logo)
    const teamALogoUrl = sanitizeLogoUrl(settings.teamALogoUrl);
    const teamBLogoUrl = sanitizeLogoUrl(settings.teamBLogoUrl);
    const teamALogoWrap = document.getElementById("lb-team-a-logo-wrap");
    const teamALogoImg = document.getElementById("lb-team-a-logo-img");
    if (teamALogoWrap && teamALogoImg) {
      if (teamALogoUrl) {
        teamALogoImg.src = teamALogoUrl;
        teamALogoImg.alt = settings.teamAName || "Logo Đội A";
        teamALogoWrap.classList.remove("hidden");
        teamALogoWrap.classList.add("flex");
      } else {
        teamALogoImg.removeAttribute("src");
        teamALogoWrap.classList.add("hidden");
        teamALogoWrap.classList.remove("flex");
      }
    }
    const teamBLogoWrap = document.getElementById("lb-team-b-logo-wrap");
    const teamBLogoImg = document.getElementById("lb-team-b-logo-img");
    if (teamBLogoWrap && teamBLogoImg) {
      if (teamBLogoUrl) {
        teamBLogoImg.src = teamBLogoUrl;
        teamBLogoImg.alt = settings.teamBName || "Logo Đội B";
        teamBLogoWrap.classList.remove("hidden");
        teamBLogoWrap.classList.add("flex");
      } else {
        teamBLogoImg.removeAttribute("src");
        teamBLogoWrap.classList.add("hidden");
        teamBLogoWrap.classList.remove("flex");
      }
    }

    setElText("lb-team-a-name", settings.teamAName);
    setElText("lb-team-b-name", settings.teamBName);
    setElText("lb-captain-a", settings.captainA ? `Captain: ${settings.captainA}` : "");
    setElText("lb-captain-b", settings.captainB ? `Captain: ${settings.captainB}` : "");

    setElText("lb-confirmed-a", formatPoints(pub.confirmedA));
    setElText("lb-confirmed-b", formatPoints(pub.confirmedB));
    setElText("lb-projected-a", formatPoints(pub.projectedA));
    setElText("lb-projected-b", formatPoints(pub.projectedB));
    setElText("lb-target-badge", pub.totalMatches > 0 ? `Quá bán: ${formatPoints(pubTarget)}` : "");

    const dayBreakdownBox = document.getElementById("lb-days-breakdown");
    if (dayBreakdownBox) {
      dayBreakdownBox.classList.toggle("hidden", !hasMultiDay);
      if (hasMultiDay) {
        const buildDayPill = (label, cName, bucket, hiddenLock = false) =>
          hiddenLock
            ? `<div class="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-white/5 border border-white/10"><span class="font-bold text-slate-300">${escapeHtml(label)} <span class="text-slate-400 font-normal">(${escapeHtml(cName)})</span></span><span class="text-slate-400 font-medium italic">🔒 Chưa công bố</span></div>`
            : `<div class="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-white/5 border border-white/10"><span class="font-bold text-slate-300">${escapeHtml(label)} <span class="text-slate-400 font-normal">(${escapeHtml(cName)})</span></span><span class="font-extrabold tabular-nums"><span class="text-orange-400">${escapeHtml(shortA)} ${formatPoints(bucket.confirmedA)}</span><span class="text-white/40 mx-1">–</span><span class="text-amber-300">${formatPoints(bucket.confirmedB)} ${escapeHtml(shortB)}</span> <span class="text-[11px] font-medium text-slate-400">(Tạm: ${formatPoints(bucket.projectedA)}–${formatPoints(bucket.projectedB)})</span></span></div>`;

        dayBreakdownBox.className = `grid grid-cols-1 ${daysCount >= 3 ? "sm:grid-cols-3" : "sm:grid-cols-2"} gap-2 text-xs`;
        patchHtmlIfChanged(
          dayBreakdownBox,
          [
            buildDayPill("Ngày 1", day1Course.name, ev.day1, false),
            buildDayPill("Ngày 2", day2Course.name, ev.day2, !showDay2),
            daysCount >= 3 ? buildDayPill("Ngày 3", day3Course.name, ev.day3, !showDay2) : ""
          ].join("")
        );
      }
    }

    setElHtml(
      "lb-match-counts",
      `
      <span class="px-2 py-0.5 rounded-md bg-emerald-500/20 text-emerald-300 border border-emerald-400/25">Đang chơi: ${pub.countLive}</span>
      <span class="px-2 py-0.5 rounded-md bg-white/10 text-white/90 border border-white/15">Đã xong: ${pub.countFinished}/${pub.totalMatches}</span>
      ${pub.countUpcoming > 0 ? `<span class="px-2 py-0.5 rounded-md bg-white/5 text-slate-300 border border-white/10">Chưa đấu: ${pub.countUpcoming}</span>` : ""}
    `
    );

    const totalPts = Math.max(1, pub.totalMatches);
    const pctA = Math.min(100, (pub.projectedA / totalPts) * 100);
    const pctB = Math.min(100 - pctA, (pub.projectedB / totalPts) * 100);
    const barA = document.getElementById("lb-bar-a");
    const barB = document.getElementById("lb-bar-b");
    if (barA) barA.style.width = `${pctA}%`;
    if (barB) barB.style.width = `${pctB}%`;

    if (pubChampion === "A") {
      toggleElHidden("lb-victory-banner", false);
      setElText("lb-victory-text", `🏆 CHÚC MỪNG ${settings.teamAName.toUpperCase()} CHIẾN THẮNG CHUNG CUỘC!`);
    } else if (pubChampion === "B") {
      toggleElHidden("lb-victory-banner", false);
      setElText("lb-victory-text", `🏆 CHÚC MỪNG ${settings.teamBName.toUpperCase()} CHIẾN THẮNG CHUNG CUỘC!`);
    } else if (pubChampion === "TIE") {
      toggleElHidden("lb-victory-banner", false);
      setElText("lb-victory-text", `🤝 HAI ĐỘI HÒA CHUNG CUỘC (${formatPoints(pub.confirmedA)} - ${formatPoints(pub.confirmedB)}) — ĐÁNH PLAY-OFF THEO ĐIỀU LỆ!`);
    } else {
      toggleElHidden("lb-victory-banner", true);
    }

    const ntpNoteEl = document.getElementById("lb-ntp-note");
    if (ntpNoteEl) {
      const ntpParts = ev.usedCourseCombos.map((cid) => {
        const c = getCourseData(cid);
        const list = Array.from(c.par3Holes)
          .map((h) => String(h).padStart(2, "0"))
          .join(", ");
        return `<span><strong class="text-white">${escapeHtml(c.name)}:</strong> Hố ${list}</span>`;
      });
      patchHtmlIfChanged(
        ntpNoteEl,
        `<span class="font-extrabold text-amber-300 uppercase tracking-wide">🎯 Hố Par 3 (Nearest to the Pin):</span> ${ntpParts.join(`<span class="text-white/30 hidden sm:inline">|</span>`)}`
      );
    }

    const dayTabsWrap = document.getElementById("lb-day-tabs");
    if (!hasMultiDay) {
      app.state.leaderboardDay = "1";
      if (dayTabsWrap) dayTabsWrap.classList.add("hidden");
    } else if (dayTabsWrap) {
      dayTabsWrap.classList.remove("hidden");
      if (!showDay2 && (app.state.leaderboardDay === "all" || app.state.leaderboardDay === "3")) {
        app.state.leaderboardDay = "1";
      }
      const tabsData = [
        { d: "1", label: `Ngày 1 • ${day1Course.name} (${ev.day1.totalMatches})` },
        { d: "2", label: showDay2 ? `Ngày 2 • ${day2Course.name} (${ev.day2.totalMatches})` : `Ngày 2 • ${day2Course.name} 🔒` },
        ...(daysCount >= 3
          ? [{ d: "3", label: showDay2 ? `Ngày 3 • ${day3Course.name} (${ev.day3.totalMatches})` : `Ngày 3 • ${day3Course.name} 🔒` }]
          : []),
        ...(showDay2 ? [{ d: "all", label: `Tất cả (${ev.totalMatches})` }] : [])
      ];

      patchHtmlIfChanged(
        dayTabsWrap,
        tabsData
          .map((t) => {
            const active = t.d === app.state.leaderboardDay;
            return `<button type="button" onclick="App.setLeaderboardDay('${escapeJsStr(t.d)}')" class="day-tab flex-1 sm:flex-none px-3.5 sm:px-4 py-2 rounded-xl text-xs sm:text-sm ${
              active
                ? "font-extrabold transition whitespace-nowrap bg-slate-900 text-amber-300 shadow-sm"
                : "font-bold transition whitespace-nowrap text-slate-600 hover:text-slate-900 tv-subtext"
            }">${escapeHtml(t.label)}</button>`;
          })
          .join("")
      );
    }

    if (!hasMultiDay) {
      setElText(
        "lb-section-heading",
        `Danh Sách Cặp Đấu Đối Kháng (${ev.usedCourseCombos.map((c) => `Sân ${c}`).join(" + ")})`
      );
    } else if (app.state.leaderboardDay === "1") {
      setElText("lb-section-heading", `Ngày 1 — ${day1Course.fullLabel}`);
    } else if (app.state.leaderboardDay === "2") {
      setElText("lb-section-heading", `Ngày 2 — ${day2Course.fullLabel}`);
    } else if (app.state.leaderboardDay === "3") {
      setElText("lb-section-heading", `Ngày 3 — ${day3Course.fullLabel}`);
    } else {
      setElText("lb-section-heading", `Tất Cả Các Trận Đấu (${daysCount} Ngày)`);
    }

    document.querySelectorAll("#lb-filter-tabs .filter-tab").forEach((btn) => {
      const active = btn.dataset.filter === app.state.leaderboardFilter;
      btn.className = active
        ? "filter-tab px-3 py-1.5 rounded-xl text-xs font-bold transition whitespace-nowrap bg-slate-900 text-white shadow-sm"
        : "filter-tab px-3 py-1.5 rounded-xl text-xs font-bold transition whitespace-nowrap bg-white text-slate-600 hover:bg-slate-200 border border-slate-200";
    });

    const grid = document.getElementById("matches-grid");
    const emptyEl = document.getElementById("matches-empty");
    if (!grid || !emptyEl) return;

    const searchInputEl = document.getElementById("match-search-input");
    const curMatchSearch = String(app.state.matchSearchQuery || "");
    if (searchInputEl && document.activeElement !== searchInputEl && searchInputEl.value !== curMatchSearch) {
      searchInputEl.value = curMatchSearch;
    }

    const isAdminViewer = !app?.state?.tvMode && Boolean(app?.state?.adminUnlocked || app?.state?.systemAdminLoggedIn);
    const forceFullRender = Boolean(options?.forceFullRender);

    if (hasMultiDay && (app.state.leaderboardDay === "2" || app.state.leaderboardDay === "3") && !showDay2) {
      setElText("lb-total-matches-pill", "Chưa công bố");
      patchKeyedList(grid, [], { getKey: (m) => m.id, forceFullRebuild: forceFullRender });
      grid.classList?.add("hidden");
      emptyEl.classList?.remove("hidden");
      setElText("matches-empty-title", `🔒 Lịch thi đấu Ngày ${app.state.leaderboardDay} chưa được công bố`);
      setElText(
        "matches-empty-desc",
        "Danh sách các cặp đấu đang được Ban Tổ Chức bảo mật và sẽ mở công khai trước giờ thi đấu."
      );
      toggleElHidden("matches-empty-admin-btn", true);
      return;
    }

    const evalRevToken = getMatchEvalRevToken(ev, app);
    const searchQ = String(app.state.matchSearchQuery || "").trim().toLowerCase();
    const filterKey = `${app.state.leaderboardDay}|${app.state.leaderboardFilter}|${searchQ}|${app.state.tvMode ? 1 : 0}|${showDay2 ? 1 : 0}|${hasMultiDay ? 1 : 0}`;
    const filtered = matchFilterMemo.getOrCompute(evalRevToken, filterKey, () => {
      const dayMatches = ev.evaluatedMatches.filter((m) => {
        if (hasMultiDay && !showDay2 && m.day >= 2) return false;
        if (!hasMultiDay || app.state.leaderboardDay === "all") return true;
        return String(m.day) === app.state.leaderboardDay;
      });

      const rawFiltered = dayMatches.filter((m) => {
        const f = app.state.leaderboardFilter;
        if (f !== "all") {
          if (f === "4B" || f === "SM") {
            if (m.format !== f) return false;
          } else if (m.stats.state !== f) {
            return false;
          }
        }
        if (!searchQ) return true;
        if (String(m.matchCode || "").toLowerCase().includes(searchQ)) return true;
        const players = [...(m.teamAPlayers || []), ...(m.teamBPlayers || [])];
        return players.some((p) => String(p?.name || "").toLowerCase().includes(searchQ));
      });

      return app.state.tvMode
        ? [...rawFiltered].sort((a, b) => {
            const order = { live: 0, finished: 1, upcoming: 2 };
            return (order[a.stats?.state] ?? 2) - (order[b.stats?.state] ?? 2);
          })
        : rawFiltered;
    });

    setElText("lb-total-matches-pill", `${filtered.length} trận`);

    if (filtered.length === 0) {
      patchKeyedList(grid, [], { getKey: (m) => m.id, forceFullRebuild: forceFullRender });
      grid.classList?.add("hidden");
      emptyEl.classList?.remove("hidden");
      setElText(
        "matches-empty-title",
        ev.totalMatches === 0 ? "Chưa có cặp đấu nào trong giải" : "Không có trận đấu nào phù hợp bộ lọc"
      );
      setElText(
        "matches-empty-desc",
        ev.totalMatches === 0
          ? isAdminViewer
            ? "Vào trang Quản trị (Admin) để tải lên file Excel hoặc thêm các cặp đấu mới."
            : "Danh sách các cặp đấu đang được Ban Tổ Chức cập nhật."
          : "Thử xóa từ khóa tìm kiếm hoặc chọn bộ lọc 'Tất cả' để xem toàn bộ các trận đấu."
      );
      toggleElHidden("matches-empty-admin-btn", !(isAdminViewer && ev.totalMatches === 0));
      this._lastPatchStats = {
        mode: "match",
        matches: { total: 0, created: 0, reused: 0, moved: 0, removed: 0, nodesPatched: 0, cellsPatched: 0 }
      };
      return;
    }

    emptyEl.classList?.add("hidden");
    grid.classList?.remove("hidden");
    const showCourseBadge = ev.usedCourseCombos.length > 1;
    const showDayTag = app.state.leaderboardDay === "all";
    const invokeMatchScorecard = (matchId) => {
      const targetApp = typeof window !== "undefined" && window.App ? window.App : app;
      targetApp.openScorecardModal(matchId);
    };

    const matchStats = patchKeyedList(grid, filtered, {
      getKey: (m) => m.id,
      getItemVersion: (m) =>
        buildMatchCardVersion(m, settings, showDayTag, showCourseBadge, changedMatchIds.has(m.id), Boolean(app.state.tvMode)),
      forceFullRebuild: forceFullRender,
      createNode: (m) => {
        const card = document.createElement("article");
        const flashClass = changedMatchIds.has(m.id) ? "match-flash" : "";
        card.className = `match-card ${flashClass} cursor-pointer bg-white rounded-2xl border border-slate-200/90 shadow-sm p-3.5 sm:p-4 flex flex-col justify-between gap-2.5`;
        card.onclick = () => invokeMatchScorecard(m.id);
        card.innerHTML = `
          <div data-slot-key="header" class="flex items-center justify-between gap-1.5 pb-2 border-b border-slate-100 tv-divider flex-wrap"></div>
          <div class="grid grid-cols-12 items-center gap-2 py-0.5">
            <div data-slot-key="teamA" class="col-span-5 min-w-0"></div>
            <div data-slot-key="status" class="col-span-2 flex flex-col items-center justify-center text-center"></div>
            <div data-slot-key="teamB" class="col-span-5 min-w-0 text-right"></div>
          </div>
          <div data-slot-key="progress" class="pt-1"></div>
        `;
        patchKeyedSlots(card, this._buildMatchCardSlots(m, settings, showDayTag, showCourseBadge));
        return card;
      },
      patchNode: (card, m) => {
        const flashClass = changedMatchIds.has(m.id) ? "match-flash" : "";
        const nextCls = `match-card ${flashClass} cursor-pointer bg-white rounded-2xl border border-slate-200/90 shadow-sm p-3.5 sm:p-4 flex flex-col justify-between gap-2.5`;
        const clsChanged = patchClassIfChanged(card, nextCls);
        const slotRes = patchKeyedSlots(card, this._buildMatchCardSlots(m, settings, showDayTag, showCourseBadge));
        return {
          mutated: clsChanged || slotRes.mutated,
          cellsPatched: slotRes.slotsPatched
        };
      }
    });

    this._lastPatchStats = {
      mode: "match",
      matches: matchStats
    };
  },

  _buildPlayersColumnHTML(players, format, totalHdc, alignRight, isWinner) {
    const rows = players
      .map(
        (p) => `
          <div class="flex items-center ${alignRight ? "justify-end" : "justify-start"} gap-1 text-xs sm:text-sm ${isWinner ? "font-black" : "font-bold"} leading-snug">
            <span class="truncate">${escapeHtml(p.name)}</span>
            <span class="px-1.5 py-0.2 rounded bg-slate-100 tv-pill-bg text-slate-600 text-[10px] font-extrabold tabular-nums shrink-0">${escapeHtml(p.hdc)}</span>
          </div>`
      )
      .join("");

    const totalBadge =
      format === "4B"
        ? `<div class="text-[10px] font-bold text-slate-400 tv-subtext mt-0.5 tabular-nums ${alignRight ? "text-right" : "text-left"}">Tổng HDC: ${totalHdc}</div>`
        : "";
    return rows + totalBadge;
  },

  _buildStartingUpPillHTML(startingUp, shortA, shortB) {
    const v = MatchPlayEngine.roundHalf(startingUp);
    if (v > 0) {
      return `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-orange-100 text-orange-900 border border-orange-300 text-[10px] sm:text-[11px] font-extrabold">${escapeHtml(shortA)} +${MatchPlayEngine.formatUp(v)} UP</span>`;
    }
    if (v < 0) {
      return `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-blue-100 text-blue-950 border border-blue-300 text-[10px] sm:text-[11px] font-extrabold">${escapeHtml(shortB)} +${MatchPlayEngine.formatUp(Math.abs(v))} UP</span>`;
    }
    return `<span class="inline-flex items-center px-2 py-0.5 rounded-md bg-slate-100 tv-pill-bg text-slate-600 border border-slate-200 text-[10px] sm:text-[11px] font-bold">Đánh đồng (0 UP)</span>`;
  },

  _buildMatchCardSlots(match, settings, showDayTag, showCourseBadge = false) {
    const s = match.stats;
    const shortA = getTeamShort(settings.teamAName, "Đội A");
    const shortB = getTeamShort(settings.teamBName, "Đội B");

    let statusBadgeStyle = "bg-slate-100 text-slate-600 border border-slate-200 tv-pill-bg";
    let leaderSubLabel = "";

    if (s.state === "upcoming") {
      if (s.startingUp > 0) {
        statusBadgeStyle = "bg-orange-50 text-orange-700 border border-orange-300";
        leaderSubLabel = `${shortA} dẫn trước`;
      } else if (s.startingUp < 0) {
        statusBadgeStyle = "bg-blue-50 text-blue-900 border border-blue-300";
        leaderSubLabel = `${shortB} dẫn trước`;
      } else {
        leaderSubLabel = "Đánh đồng";
      }
    } else if (s.winner === "A" || (!s.isFinished && s.leader === "A")) {
      statusBadgeStyle = "badge-tiger shadow-sm";
      leaderSubLabel = s.isFinished ? `${shortA} thắng` : `${shortA} dẫn`;
    } else if (s.winner === "B" || (!s.isFinished && s.leader === "B")) {
      statusBadgeStyle = "badge-lion shadow-sm";
      leaderSubLabel = s.isFinished ? `${shortB} thắng` : `${shortB} dẫn`;
    } else {
      statusBadgeStyle = s.isFinished
        ? "bg-slate-700 text-white"
        : "bg-amber-100 text-amber-950 border border-amber-300";
      leaderSubLabel = s.isFinished ? "Hòa • 0.5 điểm" : "Đang hòa";
    }

    let stateTag = "";
    if (s.state === "live") {
      stateTag = `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800"><span class="w-1.5 h-1.5 rounded-full bg-emerald-500 live-dot"></span>${escapeHtml(s.thruLabel)}</span>`;
    } else if (s.state === "finished") {
      stateTag = `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-extrabold bg-slate-900 text-amber-300">FINAL${s.isEarlyFinish ? ` • ${s.played} Hố` : ""}</span>`;
    } else {
      stateTag = `<span class="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold bg-slate-100 text-slate-500 tv-pill-bg">${match.teeTime ? `Tee ${escapeHtml(match.teeTime)}` : "Chưa đấu"}</span>`;
    }

    const formatBadge =
      match.format === "4B"
        ? `<span class="px-2 py-0.5 rounded-md bg-slate-900 text-amber-300 text-[11px] font-black tracking-wide">4B</span>`
        : `<span class="px-2 py-0.5 rounded-md bg-slate-200 text-slate-800 tv-pill-bg text-[11px] font-black tracking-wide">SM</span>`;

    const dayTag = showDayTag
      ? `<span class="px-1.5 py-0.5 rounded bg-slate-100 tv-pill-bg text-slate-500 text-[10px] font-bold">N${match.day}</span>`
      : "";

    const courseTag = showCourseBadge
      ? `<span class="px-1.5 py-0.5 rounded-md bg-amber-50 text-amber-900 border border-amber-200 tv-pill-bg text-[10px] font-extrabold">Sân ${escapeHtml(s.courseCombo)}</span>`
      : "";

    const startHoleTag = s.hasKnownStartHole
      ? `<span class="px-1.5 py-0.5 rounded-md bg-emerald-50 text-emerald-800 border border-emerald-200 tv-pill-bg text-[10px] font-extrabold whitespace-nowrap">🚩 XP Hố ${s.startHole}</span>`
      : "";

    const lockState = MatchPlayEngine.getMatchLockState(match, s, settings, DataService.nowServer());
    const lockBadge = lockState.isLocked
      ? `<span class="px-1.5 py-0.5 rounded-md bg-slate-800 text-amber-200 border border-slate-700 text-[10px] font-extrabold whitespace-nowrap" title="${escapeHtml(lockState.label)}">🔒 Đã khóa</span>`
      : "";

    let miniDotsHTML = "";
    s.order.forEach((h, idx) => {
      const res = s.holes[String(h)];
      let cls = "bg-slate-200 tv-bar-bg";
      if (res === "TIGER") cls = "bg-team-a";
      else if (res === "LION") cls = "bg-blue-700";
      else if (res === "TIED") cls = "bg-amber-400";
      miniDotsHTML += `<div class="h-1.5 rounded-full flex-1 ${cls}" title="Lượt ${idx + 1}: Hố ${h}"></div>`;
    });

    const headerHtml = `
      <div class="flex items-center gap-1.5 flex-wrap">
        <span class="px-2 py-0.5 rounded-lg bg-slate-100 tv-pill-bg text-slate-900 text-xs font-black tabular-nums">${escapeHtml(match.matchCode)}</span>
        ${formatBadge}
        ${dayTag}
        ${courseTag}
        ${startHoleTag}
        ${lockBadge}
        ${this._buildStartingUpPillHTML(s.startingUp, shortA, shortB)}
        ${s.isDormie ? `<span class="px-2 py-0.5 rounded-md bg-amber-400 text-amber-950 text-[10px] font-black uppercase">DORMIE</span>` : ""}
      </div>
      <div class="shrink-0">${stateTag}</div>
    `;

    const teamAHtml = `
      <div class="flex items-center gap-1 mb-1">
        <span class="w-2.5 h-2.5 rounded-full bg-team-a shrink-0"></span>
        <span class="text-[10px] font-black uppercase tracking-wider text-team-a tv-tiger-label truncate">${escapeHtml(shortA)}</span>
        ${s.winner === "A" ? `<span class="text-amber-500 text-xs">★</span>` : ""}
      </div>
      ${this._buildPlayersColumnHTML(match.teamAPlayers, match.format, s.totalHdcA, false, s.winner === "A")}
    `;

    const statusHtml = `
      <div class="inline-flex items-center justify-center gap-0.5 px-2 sm:px-2.5 py-1.5 rounded-xl text-xs sm:text-base font-black tabular-nums tracking-tight whitespace-nowrap ${statusBadgeStyle}">
        ${s.leader === "A" && !s.isFinished ? `<span class="text-[9px]">◀</span>` : ""}
        <span>${escapeHtml(s.shortStatus)}</span>
        ${s.leader === "B" && !s.isFinished ? `<span class="text-[9px]">▶</span>` : ""}
      </div>
      <span class="text-[10px] font-semibold text-slate-500 tv-subtext mt-1 leading-tight truncate max-w-full">${escapeHtml(leaderSubLabel)}</span>
    `;

    const teamBHtml = `
      <div class="flex items-center justify-end gap-1 mb-1">
        ${s.winner === "B" ? `<span class="text-amber-500 text-xs">★</span>` : ""}
        <span class="text-[10px] font-black uppercase tracking-wider text-blue-900 tv-lion-label truncate">${escapeHtml(shortB)}</span>
        <span class="w-2.5 h-2.5 rounded-full bg-team-b ring-1 ring-amber-400 shrink-0"></span>
      </div>
      ${this._buildPlayersColumnHTML(match.teamBPlayers, match.format, s.totalHdcB, true, s.winner === "B")}
    `;

    const progressHtml = `
      <div class="flex items-center gap-0.5 sm:gap-1">${miniDotsHTML}</div>
      <div class="flex items-center justify-between text-[10px] text-slate-400 tv-subtext mt-1 font-medium tabular-nums">
        <span>${escapeHtml(shortA)}: ${s.winsA} hố</span>
        <span>${s.halved} hòa • ${s.played}/18 hố</span>
        <span>${escapeHtml(shortB)}: ${s.winsB} hố</span>
      </div>
    `;

    return [
      { key: "header", html: headerHtml },
      { key: "teamA", html: teamAHtml },
      { key: "status", html: statusHtml },
      { key: "teamB", html: teamBHtml },
      { key: "progress", html: progressHtml }
    ];
  },

  _buildMatchCardHTML(match, settings, shouldFlash, showDayTag, showCourseBadge = false) {
    const flashClass = shouldFlash ? "match-flash" : "";
    const slots = this._buildMatchCardSlots(match, settings, showDayTag, showCourseBadge);
    const byKey = Object.fromEntries(slots.map((s) => [s.key, s.html]));
    return `
      <article onclick="App.openScorecardModal('${escapeJsStr(match.id)}')" class="match-card ${flashClass} cursor-pointer bg-white rounded-2xl border border-slate-200/90 shadow-sm p-3.5 sm:p-4 flex flex-col justify-between gap-2.5">
        <div class="flex items-center justify-between gap-1.5 pb-2 border-b border-slate-100 tv-divider flex-wrap">
          ${byKey.header}
        </div>
        <div class="grid grid-cols-12 items-center gap-2 py-0.5">
          <div class="col-span-5 min-w-0">${byKey.teamA}</div>
          <div class="col-span-2 flex flex-col items-center justify-center text-center">${byKey.status}</div>
          <div class="col-span-5 min-w-0 text-right">${byKey.teamB}</div>
        </div>
        <div class="pt-1">${byKey.progress}</div>
      </article>
    `;
  },

};
