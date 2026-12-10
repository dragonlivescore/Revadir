/**
 * Hằng số mẫu Hero & các hàm tiện ích định dạng dùng chung cho Leaderboard và Scorecard Modal.
 */

import { sanitizeLogoUrl, normalizeTournamentLogoUrls } from "../../services/data-service.js";
import { escapeHtml } from "../../utils/dom.js";
import { patchHtmlIfChanged, patchTextIfChanged } from "./keyed-patcher.js";

export const DEFAULT_RIGHT_CREST_HTML = `
  <div class="px-3 py-2 rounded-2xl bg-white/5 border border-emerald-400/25 backdrop-blur-sm text-right">
    <div class="text-[10px] font-black tracking-[0.16em] uppercase text-emerald-300">27 HOLES</div>
    <div class="text-xs font-extrabold text-white mt-0.5">Greg Norman</div>
    <div class="text-[10px] font-semibold text-amber-200/85">Golf Course Design</div>
  </div>
`;

export const HERO_MATCHPLAY_TEMPLATE_HTML = `
  <div class="max-w-7xl mx-auto px-3 sm:px-6 py-5 sm:py-7">
    <div id="lb-match-hero-grid" class="grid grid-cols-1 sm:grid-cols-12 items-center gap-y-3 sm:gap-x-4 mb-5">
      <!-- Left: Dragon Golf Links Official Logo (+ Mobile Tournament Logo Pair) -->
      <div id="lb-match-left-col" class="sm:col-span-2 flex items-center justify-center sm:justify-start gap-3 flex-wrap">
        <div class="w-16 h-16 sm:w-20 sm:h-20 lg:w-24 lg:h-24 rounded-2xl dragon-logo-card p-1.5 flex items-center justify-center overflow-hidden shrink-0">
          <img src="/logo-dragon.jpg" alt="Logo Dragon Golf Links" class="w-full h-full object-contain" />
        </div>
        <div id="lb-mobile-tournament-logo" class="hidden sm:hidden items-center justify-center gap-1.5 sm:gap-2 shrink-0"></div>
      </div>

      <!-- Center: Tournament Identity & Title -->
      <div id="lb-match-center-col" class="sm:col-span-8 text-center">
        <div class="inline-flex items-center gap-2 text-[10px] sm:text-xs font-black tracking-[0.22em] uppercase text-emerald-300 mb-1.5">
          <span class="hidden sm:inline-block w-6 h-px bg-emerald-400/45"></span>
          <span>DRAGON GOLF LINKS • OFFICIAL LIVE SCORE</span>
          <span class="hidden sm:inline-block w-6 h-px bg-emerald-400/45"></span>
        </div>
        <div class="flex justify-center mb-2">
          <div class="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white/10 border border-emerald-300/30 text-amber-200 text-[11px] sm:text-xs font-bold tracking-wide">
            <span class="w-2 h-2 rounded-full bg-emerald-400 live-dot"></span>
            <span id="lb-tournament-subtitle">Dragon Golf Links</span>
          </div>
        </div>
        <h1 id="lb-tournament-name" class="text-2xl sm:text-3xl lg:text-5xl font-black tracking-tight text-white drop-shadow-sm">
          DRAGON GOLF LINKS LIVE SCORE
        </h1>
        <div id="lb-match-result-status-wrap" class="hidden mt-2 flex justify-center"></div>
      </div>

      <!-- Right: Tournament / Club Logo (or default 27 Holes Greg Norman Crest) -->
      <div id="lb-right-crest" class="hidden sm:flex sm:col-span-2 justify-end items-center">
        ${DEFAULT_RIGHT_CREST_HTML}
      </div>
    </div>

    <!-- Hero Match Play Scoreboard -->
    <div class="rounded-3xl bg-black/35 backdrop-blur-md border border-white/15 p-4 sm:p-5 shadow-2xl space-y-3.5">
      <div class="flex flex-wrap items-center justify-between gap-2 text-[11px] font-bold">
        <span id="lb-hero-eyebrow" class="uppercase tracking-[0.16em] text-emerald-300 font-black">TỔNG TỶ SỐ ĐỐI KHÁNG</span>
        <span id="lb-target-badge" class="px-2.5 py-0.5 rounded-full bg-amber-400/20 text-amber-200 border border-amber-300/30 font-extrabold"></span>
      </div>

      <div id="lb-victory-banner" class="hidden rounded-2xl bg-gradient-to-r from-amber-400 via-yellow-300 to-amber-400 text-slate-950 px-4 py-2.5 text-center font-black text-xs sm:text-base shadow-lg">
        <span id="lb-victory-text"></span>
      </div>

      <div class="grid grid-cols-12 items-center gap-2 sm:gap-4 py-1">
        <!-- Team A (Left) -->
        <div class="col-span-4 flex flex-col sm:flex-row items-center gap-2 sm:gap-3 min-w-0">
          <div id="lb-team-a-logo-wrap" class="hidden w-12 h-12 sm:w-16 sm:h-16 lg:w-20 lg:h-20 rounded-2xl bg-white p-1 shadow-lg ring-2 ring-orange-400/70 shrink-0 items-center justify-center overflow-hidden">
            <img id="lb-team-a-logo-img" src="" alt="Logo Đội A" onerror="this.closest('#lb-team-a-logo-wrap')?.classList.add('hidden');this.closest('#lb-team-a-logo-wrap')?.classList.remove('flex')" class="w-full h-full object-contain" />
          </div>
          <div class="min-w-0 text-center sm:text-left">
            <div class="inline-flex sm:flex items-center gap-1.5 justify-center sm:justify-start max-w-full">
              <span class="w-2.5 h-2.5 rounded-full bg-team-a shrink-0 ring-2 ring-white/30"></span>
              <span id="lb-team-a-name" class="text-xs sm:text-lg lg:text-2xl font-black uppercase tracking-tight text-white truncate">ĐỘI A</span>
            </div>
            <div id="lb-captain-a" class="text-[10px] sm:text-xs font-semibold text-orange-200/85 truncate mt-0.5"></div>
          </div>
        </div>

        <!-- Center Score -->
        <div class="col-span-4 flex flex-col items-center justify-center text-center">
          <div class="flex items-baseline justify-center gap-1.5 sm:gap-3 tabular-nums">
            <span id="lb-confirmed-a" class="text-3xl sm:text-5xl lg:text-6xl font-black text-orange-400 leading-none">0</span>
            <span class="text-lg sm:text-2xl font-black text-white/35 leading-none">–</span>
            <span id="lb-confirmed-b" class="text-3xl sm:text-5xl lg:text-6xl font-black text-amber-300 leading-none">0</span>
          </div>
          <div class="mt-1.5 inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-white/10 border border-white/15 text-[10px] sm:text-xs font-bold text-slate-200 tabular-nums">
            <span class="text-slate-400 uppercase tracking-wider text-[9px] sm:text-[10px]">Tạm</span>
            <span id="lb-projected-a" class="text-orange-300 font-black">0</span>
            <span class="text-white/40">–</span>
            <span id="lb-projected-b" class="text-amber-200 font-black">0</span>
          </div>
        </div>

        <!-- Team B (Right) -->
        <div class="col-span-4 flex flex-col-reverse sm:flex-row items-center justify-end gap-2 sm:gap-3 min-w-0">
          <div class="min-w-0 text-center sm:text-right">
            <div class="inline-flex sm:flex items-center gap-1.5 justify-center sm:justify-end max-w-full">
              <span id="lb-team-b-name" class="text-xs sm:text-lg lg:text-2xl font-black uppercase tracking-tight text-white truncate">ĐỘI B</span>
              <span class="w-2.5 h-2.5 rounded-full bg-team-b shrink-0 ring-2 ring-amber-400/70"></span>
            </div>
            <div id="lb-captain-b" class="text-[10px] sm:text-xs font-semibold text-amber-200/85 truncate mt-0.5"></div>
          </div>
          <div id="lb-team-b-logo-wrap" class="hidden w-12 h-12 sm:w-16 sm:h-16 lg:w-20 lg:h-20 rounded-2xl bg-white p-1 shadow-lg ring-2 ring-amber-400/70 shrink-0 items-center justify-center overflow-hidden">
            <img id="lb-team-b-logo-img" src="" alt="Logo Đội B" onerror="this.closest('#lb-team-b-logo-wrap')?.classList.add('hidden');this.closest('#lb-team-b-logo-wrap')?.classList.remove('flex')" class="w-full h-full object-contain" />
          </div>
        </div>
      </div>

      <!-- Projected Progress Bar -->
      <div class="flex items-center justify-between h-2.5 rounded-full bg-white/10 tv-bar-bg overflow-hidden">
        <div id="lb-bar-a" class="h-full bg-team-a transition-all duration-500" style="width:0%"></div>
        <div id="lb-bar-b" class="h-full bg-team-b transition-all duration-500" style="width:0%"></div>
      </div>

      <!-- Multi-day Breakdown -->
      <div id="lb-days-breakdown" class="hidden"></div>

      <!-- Match Counts & Par 3 NTP -->
      <div class="pt-2 border-t border-white/10 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-200">
        <div id="lb-match-counts" class="flex items-center gap-1.5 flex-wrap font-semibold"></div>
        <div id="lb-ntp-note" class="text-[11px] text-amber-200/90 font-semibold flex flex-wrap items-center gap-1"></div>
      </div>
    </div>
  </div>
`;

export function normalizeClubLookupKey(str) {
  return String(str == null ? "" : str)
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

export function normalizeClubAsciiKey(str) {
  return normalizeClubLookupKey(str)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d");
}

export function buildClubLogoMap(clubs) {
  const map = new Map();
  if (!Array.isArray(clubs)) return map;
  clubs.forEach((c) => {
    const name = String(c?.name || "").trim();
    const logoUrl = sanitizeLogoUrl(c?.logoUrl);
    if (!name) return;
    const entry = { name, logoUrl };
    const key = normalizeClubLookupKey(name);
    if (key) map.set(key, entry);
    const asciiKey = normalizeClubAsciiKey(name);
    if (asciiKey && !map.has(asciiKey)) map.set(asciiKey, entry);
  });
  return map;
}

export function resolveGolferClubInfo(golfer, clubMap) {
  const rawClub = String(golfer?.club || "").trim();
  if (!rawClub) return null;
  const key = normalizeClubLookupKey(rawClub);
  const asciiKey = normalizeClubAsciiKey(rawClub);
  const matched = (clubMap && (clubMap.get(key) || clubMap.get(asciiKey))) || null;
  return {
    name: rawClub,
    logoUrl: matched?.logoUrl || ""
  };
}

export function renderClubLogoImgHTML(clubInfo, sizeCls = "w-7 h-7", opts = {}) {
  if (!clubInfo || !clubInfo.logoUrl) return "";
  const extraCls = opts && opts.onDark ? " club-logo-on-dark" : "";
  return `<img src="${escapeHtml(clubInfo.logoUrl)}" alt="${escapeHtml(clubInfo.name)}" title="${escapeHtml(clubInfo.name)}" onerror="this.style.display='none'" class="${sizeCls} object-contain shrink-0${extraCls}" />`;
}

export function renderTournamentLogoImgHTML(logoUrl, altText, imgCls = "w-full h-full object-contain") {
  return `<img src="${escapeHtml(logoUrl)}" alt="${escapeHtml(altText || "Logo Giải đấu")}" onerror="this.style.display='none'" class="${imgCls}" />`;
}

/**
 * Render cụm logo giải đấu (1–4 logo) nền trong suốt, không khung vuông trắng, đối diện Logo Dragon Golf Links:
 * - 1 logo: kích thước lớn tương đương Logo sân (h-16..lg:h-24)
 * - 2 logo: 2 logo xếp ngang rộng thoáng (h-14..lg:h-20)
 * - 3 logo: 3 logo xếp ngang sắc nét (h-12..xl:h-[76px])
 * - 4 logo: 4 logo xếp hình hộp 2×2 cân xứng 1:1 với Logo sân
 */
export function renderTournamentLogosStripHTML(logoUrls, altBase = "Logo Giải đấu", mode = "desktop") {
  const urls = normalizeTournamentLogoUrls(logoUrls);
  if (urls.length === 0) return "";
  const count = urls.length;
  const isBoxGrid = count === 4;

  let imgCls = "";
  let wrapGapCls = "gap-3";
  if (mode === "mobile") {
    if (count === 1) {
      imgCls = "h-16 w-auto max-w-[104px]";
      wrapGapCls = "gap-2.5";
    } else if (count === 2) {
      imgCls = "h-14 w-auto max-w-[84px] sm:h-16 sm:max-w-[96px]";
      wrapGapCls = "gap-2.5 sm:gap-3";
    } else if (count === 3) {
      imgCls = "h-12 w-auto max-w-[74px] sm:h-14 sm:max-w-[88px]";
      wrapGapCls = "gap-2 sm:gap-2.5";
    } else {
      imgCls = "h-8 w-auto max-w-[46px]";
      wrapGapCls = "gap-1.5";
    }
  } else {
    if (count === 1) {
      imgCls = "h-16 w-auto max-w-[112px] sm:h-20 sm:max-w-[132px] lg:h-24 lg:max-w-[152px]";
      wrapGapCls = "gap-3";
    } else if (count === 2) {
      imgCls = "h-14 w-auto max-w-[92px] lg:h-20 lg:max-w-[128px]";
      wrapGapCls = "gap-3 lg:gap-4";
    } else if (count === 3) {
      imgCls = "h-14 w-auto max-w-[86px] lg:h-16 lg:max-w-[110px] xl:h-[76px] xl:max-w-[128px]";
      wrapGapCls = "gap-2.5 lg:gap-3.5";
    } else {
      imgCls = "h-9 w-auto max-w-[54px] sm:h-10 sm:max-w-[64px] lg:h-12 lg:max-w-[76px]";
      wrapGapCls = "gap-1.5 sm:gap-2";
    }
  }

  const cardsHtml = urls
    .map(
      (url, idx) => `
        <div class="tournament-logo-item flex items-center justify-center shrink-0">
          ${renderTournamentLogoImgHTML(url, count > 1 ? `${altBase} #${idx + 1}` : altBase, `${imgCls} object-contain tournament-logo-on-dark`)}
        </div>
      `
    )
    .join("");

  const containerHtml = isBoxGrid
    ? `<div class="inline-grid grid-cols-2 ${wrapGapCls} items-center justify-items-center">${cardsHtml}</div>`
    : `<div class="inline-flex items-center ${mode === "mobile" ? "justify-center" : "justify-end"} ${wrapGapCls}">${cardsHtml}</div>`;

  if (mode === "mobile") {
    return `
      <span class="w-px h-9 sm:h-11 bg-white/25 shrink-0" aria-hidden="true"></span>
      ${containerHtml}
    `;
  }
  return containerHtml;
}

export function formatOverValue(diff) {
  if (diff === null || diff === undefined || !Number.isFinite(diff)) return "-";
  if (diff === 0) return "0";
  return diff > 0 ? `+${diff}` : String(diff);
}

export function getOverTextColorClass(diff) {
  if (diff === null || diff === undefined || !Number.isFinite(diff)) return "text-slate-400";
  if (diff < 0) return "text-rose-600 font-black";
  if (diff === 0) return "text-slate-500 font-bold";
  if (diff === 1) return "text-blue-700 font-extrabold";
  return "text-indigo-800 font-black";
}

export function getStablefordTextColorClass(pts) {
  const n = Number(pts);
  if (!Number.isFinite(n)) return "text-slate-400";
  if (n >= 3) return "text-rose-600 font-black";
  if (n === 2) return "text-slate-600 font-bold";
  if (n === 1) return "text-blue-700 font-extrabold";
  return "text-indigo-800 font-black";
}

export function setElText(id, text) {
  const el = document.getElementById(id);
  if (el) patchTextIfChanged(el, text == null ? "" : String(text));
}

export function setElHtml(id, html) {
  const el = document.getElementById(id);
  if (el) patchHtmlIfChanged(el, html == null ? "" : String(html));
}

export function toggleElHidden(id, hide) {
  const el = document.getElementById(id);
  if (el) el.classList.toggle("hidden", Boolean(hide));
}

export function formatPoints(num) {
  const rounded = Math.round((Number(num) || 0) * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

export function getTeamShort(teamName, fallback) {
  const clean = String(teamName || "").trim();
  if (!clean) return fallback;
  const upper = clean.toUpperCase();
  if (upper.includes("TIGER")) return "Tiger";
  if (upper.includes("LION")) return "Lion";
  return clean.length > 14 ? clean.split(/\s+/).slice(-2).join(" ") : clean;
}

export function formatDivisionDisplay(divName) {
  const raw = String(divName || "").trim();
  if (!raw) return "Bảng A";
  return /^bảng\b/i.test(raw) ? raw : `Bảng ${raw}`;
}

export function renderGolfScoreCell(holeDetail) {
  if (!holeDetail || holeDetail.rawGross === null) {
    return `<span class="text-slate-300 font-semibold">-</span>`;
  }
  const score = holeDetail.rawGross;
  const capBadge = holeDetail.isCapped
    ? `<span class="block text-[9px] font-extrabold text-amber-700 leading-none mt-0.5" title="Điểm thực tế: ${score} • Điểm sau trần: ${holeDetail.adjustedGross}">Trần ${holeDetail.adjustedGross}</span>`
    : "";

  let symbolEl = "";
  switch (holeDetail.symbol) {
    case "eagle":
      symbolEl = `<span class="golf-sym-eagle">${score}</span>`;
      break;
    case "birdie":
      symbolEl = `<span class="golf-sym-birdie">${score}</span>`;
      break;
    case "bogey":
      symbolEl = `<span class="golf-sym-bogey">${score}</span>`;
      break;
    case "double":
      symbolEl = `<span class="golf-sym-double">${score}</span>`;
      break;
    default:
      symbolEl = `<span class="golf-sym-par">${score}</span>`;
  }
  return `<div class="flex flex-col items-center justify-center">${symbolEl}${capBadge}</div>`;
}

export function renderPrizeBadgeHTML(prizeBadge) {
  if (!prizeBadge) return `<span class="text-slate-300 text-xs tv-subtext">—</span>`;
  const suffix = prizeBadge.isOfficial ? "" : ` <span class="tv-hide opacity-75 font-semibold text-[9px]">(Dự kiến)</span>`;
  let cls = "bg-slate-100 text-slate-800 border-slate-300";
  if (prizeBadge.tier === "grand") {
    cls = "bg-gradient-to-r from-amber-400 via-yellow-300 to-amber-400 text-slate-950 border-amber-500 shadow-sm";
  } else if (prizeBadge.tier === "grand_net") {
    cls = "bg-gradient-to-r from-purple-600 to-indigo-600 text-white border-purple-400 shadow-sm";
  } else if (prizeBadge.tier === "gold") {
    cls = "bg-amber-100 text-amber-950 border-amber-400";
  } else if (prizeBadge.tier === "silver") {
    cls = "bg-slate-200 text-slate-900 border-slate-400";
  } else if (prizeBadge.tier === "bronze") {
    cls = "bg-orange-100 text-orange-950 border-orange-300";
  }
  return `<span class="inline-flex items-center gap-1 px-2.5 py-1 rounded-full border text-[10px] sm:text-[11px] font-black tracking-tight whitespace-nowrap ${cls}">${escapeHtml(prizeBadge.label)}${suffix}</span>`;
}

export function formatToParColorClass(diff, played) {
  if (!played || diff === null || diff === undefined) return "text-slate-400 tv-subtext";
  if (diff < 0) return "text-rose-600 tv-under-par font-black";
  if (diff === 0) return "text-emerald-700 tv-even-par font-extrabold";
  return "text-slate-800 tv-section-title font-bold";
}

export function formatMobileToParColorClass(diff, played) {
  if (!played || diff === null || diff === undefined) return "text-slate-400";
  if (diff < 0) return "text-rose-600 font-black";
  // Đồng bộ quy ước màu với bảng Desktop: dưới par đỏ • bằng par xanh lá • trên par xám đậm
  if (diff === 0) return "text-emerald-700 font-extrabold";
  return "text-slate-700 font-bold";
}

export function renderMobilePrizeBadgeHTML(prizeBadge) {
  if (!prizeBadge) return "";
  const suffix = prizeBadge.isOfficial ? "" : ` <span class="opacity-75 font-semibold text-[8.5px]">(Dự kiến)</span>`;
  let cls = "bg-slate-100 text-slate-800 border-slate-300";
  if (prizeBadge.tier === "grand") {
    cls = "bg-gradient-to-r from-amber-400 via-yellow-300 to-amber-400 text-slate-950 border-amber-500 shadow-xs";
  } else if (prizeBadge.tier === "grand_net") {
    cls = "bg-gradient-to-r from-purple-600 to-indigo-600 text-white border-purple-400 shadow-xs";
  } else if (prizeBadge.tier === "gold") {
    cls = "bg-amber-100 text-amber-950 border-amber-400";
  } else if (prizeBadge.tier === "silver") {
    cls = "bg-slate-200 text-slate-900 border-slate-400";
  } else if (prizeBadge.tier === "bronze") {
    cls = "bg-orange-100 text-orange-950 border-orange-300";
  }
  return `<span class="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full border text-[9.5px] font-black tracking-tight leading-tight max-w-full ${cls}">${escapeHtml(prizeBadge.label)}${suffix}</span>`;
}
