/**
 * ============================================================================
 * MÔ HÌNH DỮ LIỆU EXPORT KẾT QUẢ CHÍNH THỨC (PURE / WHITELIST-ONLY)
 * ============================================================================
 * - Tái sử dụng 100% kết quả từ StrokePlayEngine / MatchPlayEngine (khớp Leaderboard).
 * - Chỉ giữ field hiển thị công khai (tuyệt đối KHÔNG mang PIN, hash PIN hay thông tin nhạy cảm).
 * - Mục Giải kỹ thuật luôn là placeholder để trống để BTC tự nhập ngoài Word.
 */

import {
  COURSE_COMBINATIONS,
  VENUE_INFO,
  getCourseData,
  normalizeActiveCourseCombos,
  normalizeCourseComboId
} from "../../config/courses.js";
import { MatchPlayEngine, normalizeMatchDay } from "../../engines/match-play-engine.js";
import {
  StrokePlayEngine,
  TOURNAMENT_FORMATS,
  isStrokePlayFormat,
  isPeoriaFormat,
  formatPeoriaNumber,
  normalizePeoriaConfig,
  roundScore1dp,
  resolvePreferLowerHdcOnTie,
  normalizeGuestConfig,
  canGolferWinPrize
} from "../../engines/stroke-play-engine.js";
import { getResultStatusMeta, normalizeResultStatus } from "../audit-service.js";
import { sanitizeClubName, sanitizeLogoUrl, normalizeTournamentLogoUrls } from "../data/branding.js";
import { sanitizeTournamentSlug } from "../data/constants.js";
import { buildExportManifest, formatVietnamDateStamp } from "./manifest.js";

export const DEFAULT_EXPORT_OPTIONS = Object.freeze({
  lang: "vi",
  includeTechnicalPrizes: true,
  includeMainPrizes: true,
  includeGrossLeaderboard: false,
  includeNetLeaderboard: false,
  includeDivisionLeaderboards: false,
  includeTeamCompetition: false,
  includeMatchPlayByDay: true,
  includeScorecards: false,
  includeMetadata: true,
  includeWatermark: true
});

export function resolveExportOptions(tournament, overrides = {}) {
  const isStroke = isStrokePlayFormat(tournament?.settings?.formatType);
  const hasTeamCompetition = isStroke && Boolean(tournament?.settings?.teamCompetition?.enabled);
  const merged = {
    ...DEFAULT_EXPORT_OPTIONS,
    ...(overrides && typeof overrides === "object" ? overrides : {})
  };
  return {
    lang: merged.lang === "en" ? "en" : "vi",
    includeTechnicalPrizes: Boolean(merged.includeTechnicalPrizes),
    includeMainPrizes: Boolean(merged.includeMainPrizes),
    includeGrossLeaderboard: Boolean(merged.includeGrossLeaderboard),
    includeNetLeaderboard: Boolean(merged.includeNetLeaderboard),
    includeDivisionLeaderboards: Boolean(merged.includeDivisionLeaderboards),
    includeTeamCompetition: Boolean(
      overrides?.includeTeamCompetition !== undefined ? merged.includeTeamCompetition : hasTeamCompetition
    ),
    includeMatchPlayByDay: Boolean(
      overrides?.includeMatchPlayByDay !== undefined ? merged.includeMatchPlayByDay : !isStroke
    ),
    includeScorecards: Boolean(merged.includeScorecards),
    includeMetadata: Boolean(merged.includeMetadata),
    includeWatermark: Boolean(merged.includeWatermark)
  };
}

function formatDateYMDCompact(ts) {
  return formatVietnamDateStamp(ts);
}

function compareTextDeterministic(a, b) {
  return String(a || "").localeCompare(String(b || ""), "vi");
}

function compareFlightsDeterministic(a, b) {
  const numA = Number(a?.flightNumber);
  const numB = Number(b?.flightNumber);
  const safeA = Number.isFinite(numA) ? numA : Infinity;
  const safeB = Number.isFinite(numB) ? numB : Infinity;
  if (safeA !== safeB) return safeA - safeB;
  return compareTextDeterministic(a?.id, b?.id);
}

function compareMatchesDeterministic(a, b) {
  const dayA = normalizeMatchDay(a?.day);
  const dayB = normalizeMatchDay(b?.day);
  if (dayA !== dayB) return dayA - dayB;
  const numA = Number(a?.matchNumber);
  const numB = Number(b?.matchNumber);
  const safeA = Number.isFinite(numA) ? numA : Infinity;
  const safeB = Number.isFinite(numB) ? numB : Infinity;
  if (safeA !== safeB) return safeA - safeB;
  return compareTextDeterministic(a?.id, b?.id);
}

function compareExcludedGolfersDeterministic(a, b) {
  const flA = Number(a?.flightNumber);
  const flB = Number(b?.flightNumber);
  const safeFlA = Number.isFinite(flA) ? flA : Infinity;
  const safeFlB = Number.isFinite(flB) ? flB : Infinity;
  if (safeFlA !== safeFlB) return safeFlA - safeFlB;
  const nameCmp = compareTextDeterministic(a?.name, b?.name);
  if (nameCmp !== 0) return nameCmp;
  return compareTextDeterministic(a?.id, b?.id);
}

export function formatDateTimeVN(ts) {
  const ms = Number(ts);
  if (!Number.isFinite(ms) || ms <= 0) return "";
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())} ${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
}

const MONTH_ABBR_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function formatCourseLabel(cid, lang = "vi") {
  const cData = getCourseData(cid);
  const raw = String(cData.fullLabel || cData.name || cid || "");
  if (lang !== "en") return raw;
  return raw.replace(/^Sân\s+/i, "Course ").replace(/\bHố\s+/gi, "Holes ");
}

function formatCourseShortName(cid, lang = "vi") {
  const cData = getCourseData(cid);
  const raw = String(cData.name || cid || "");
  if (lang !== "en") return raw;
  return raw.replace(/^Sân\s+/i, "Course ");
}

function formatNineShortLabel(rawLabel, lang = "vi") {
  const raw = String(rawLabel || "");
  if (lang !== "en") return raw;
  return raw.replace(/^Sân\s+/i, "Course ");
}

function formatDivisionInlineName(rawName, isNoDivision = false, lang = "vi") {
  const raw = String(rawName || "").trim();
  if (lang !== "en") return raw;
  if (isNoDivision || /^toàn\s*giải$/i.test(raw)) return "Overall";
  if (/^bảng\s+/i.test(raw)) return `Division ${raw.replace(/^bảng\s+/i, "").trim()}`;
  return raw;
}

function formatPrizeBadgeLabel(prizeBadge, divisions = [], formatType = "stroke_net", lang = "vi") {
  if (!prizeBadge?.code) return "";
  if (lang !== "en") return String(prizeBadge.label || "");
  const code = String(prizeBadge.code);
  if (code === "BEST_GROSS") return "🏆 BEST GROSS";
  if (code === "BEST_NET") return formatType === "stroke_stableford" ? "👑 BEST POINTS" : "👑 BEST NET";
  if (code.startsWith("DIV_")) {
    const lastIdx = code.lastIndexOf("_");
    const divId = code.slice(4, lastIdx);
    const slotNum = parseInt(code.slice(lastIdx + 1), 10) || 1;
    const icons = ["🥇", "🥈", "🥉"];
    const slots = ["Champion", "1st Runner-up", "2nd Runner-up"];
    const icon = icons[slotNum - 1] || "🏅";
    const slotText = slots[slotNum - 1] || `#${slotNum}`;
    const divObj = (divisions || []).find((d) => d.id === divId);
    const isNoDiv = Boolean(prizeBadge.isNoDivision || divObj?.isNoDivision);
    if (isNoDiv) return `${icon} ${slotText}`;
    const divClean = formatDivisionInlineName(divObj?.name || divId, false, "en").toUpperCase();
    const divBadgeTitle = divClean.startsWith("DIVISION") ? divClean : `DIVISION ${divClean}`;
    return `${icon} ${slotText} ${divBadgeTitle}`;
  }
  return String(prizeBadge.label || "");
}

function formatMatchUpLabel(startingUp, teamAName, teamBName, lang = "vi") {
  if (lang !== "en") {
    return MatchPlayEngine.getStartingUpLabel(startingUp, teamAName, teamBName);
  }
  const num = Number(startingUp) || 0;
  const val = Math.round(num * 2) / 2;
  if (val > 0) return `${teamAName} +${MatchPlayEngine.formatUp(val)} UP`;
  if (val < 0) return `${teamBName} +${MatchPlayEngine.formatUp(Math.abs(val))} UP`;
  return "Even (0 UP)";
}

function formatMatchResultStatus(s, teamAName, teamBName, lang = "vi") {
  if (lang !== "en") {
    return String(s?.fullStatus || s?.shortStatus || "Chưa đánh");
  }
  if (!s || (Number(s.played) || 0) === 0) {
    const up = Math.round((Number(s?.startingUp) || 0) * 2) / 2;
    if (up === 0) return "Not Started (Even)";
    const upStr = MatchPlayEngine.formatUp(Math.abs(up));
    return up > 0
      ? `Not Started • ${teamAName} starts +${upStr} UP`
      : `Not Started • ${teamBName} starts +${upStr} UP`;
  }
  const shortText = String(s.shortStatus || "-");
  if (s.isFinished) {
    if (s.winner === "A") return `${teamAName} won ${shortText}`;
    if (s.winner === "B") return `${teamBName} won ${shortText}`;
    return "Halved (TIED)";
  }
  if (s.leader === "A") return `${teamAName} leads ${shortText}${s.isDormie ? " (Dormie)" : ""}`;
  if (s.leader === "B") return `${teamBName} leads ${shortText}${s.isDormie ? " (Dormie)" : ""}`;
  return "All Square (TIED)";
}

function formatTeamAwardShort(team, lang = "vi") {
  if (lang !== "en") return team?.award?.shortLabel || "";
  const rank = Number(team?.rank);
  if (!Number.isFinite(rank) || rank <= 0) return "";
  if (rank === 1) return team.needsDrawLot ? "Co-Champion (Draw)" : "Team Champion";
  if (rank === 2) return team.needsDrawLot ? "Tied 1st Runner-up (Draw)" : "1st Runner-up";
  if (rank === 3) return team.needsDrawLot ? "Tied 2nd Runner-up (Draw)" : "2nd Runner-up";
  return `Rank ${team.rankLabel || rank}`;
}

function formatTeamTieBreakText(team, lang = "vi") {
  const raw = String(team?.tieBreakNote || "");
  if (lang !== "en" || !raw) return raw;
  if (team?.needsDrawLot) {
    return "Tied on Total Net & Total HDC — Decided by draw";
  }
  const winMatch = /^Thắng (.+) nhờ Tổng HDC thấp hơn \((.+) so với (.+)\)$/.exec(raw);
  if (winMatch) {
    return `Won tie-break over ${winMatch[1]} on lower Total HDC (${winMatch[2]} vs ${winMatch[3]})`;
  }
  const behindMatch = /^Xếp sau (.+) do Tổng HDC cao hơn \((.+) so với (.+)\)$/.exec(raw);
  if (behindMatch) {
    return `Ranked behind ${behindMatch[1]} on higher Total HDC (${behindMatch[2]} vs ${behindMatch[3]})`;
  }
  return raw;
}

function formatFormalDateLine(settings = {}, fallbackTs = Date.now(), lang = "vi") {
  const venueUpper = String(VENUE_INFO.name || "DRAGON GOLF LINKS").toUpperCase();
  const rawDate = String(settings.endDate || settings.startDate || "").trim();
  const ymdMatch = rawDate.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  let day;
  let month;
  let year;
  if (ymdMatch) {
    day = ymdMatch[3].padStart(2, "0");
    month = ymdMatch[2].padStart(2, "0");
    year = ymdMatch[1];
  } else {
    const d = new Date(Number(fallbackTs) || Date.now());
    day = String(d.getDate()).padStart(2, "0");
    month = String(d.getMonth() + 1).padStart(2, "0");
    year = String(d.getFullYear());
  }
  if (lang === "en") {
    const monthIdx = Math.max(0, Math.min(11, parseInt(month, 10) - 1));
    return `${venueUpper}, ${day}-${MONTH_ABBR_EN[monthIdx]}-${year}`;
  }
  return `${venueUpper}, ngày ${day} tháng ${month} năm ${year}`;
}

function buildResultHeadline(rawName, lang = "vi") {
  const upper = String(rawName || (lang === "en" ? "GOLF TOURNAMENT" : "GIẢI GOLF")).trim().toUpperCase();
  if (lang === "en") {
    if (!upper) return "TOURNAMENT RESULTS";
    if (upper.startsWith("TOURNAMENT RESULTS") || upper.startsWith("RESULTS")) return upper;
    return `TOURNAMENT RESULTS — ${upper}`;
  }
  if (!upper) return "KẾT QUẢ GIẢI GOLF";
  if (upper.startsWith("KẾT QUẢ")) return upper;
  if (upper.startsWith("GIẢI ")) return `KẾT QUẢ ${upper}`;
  return `KẾT QUẢ GIẢI ${upper}`;
}

export function buildOfficialExportFilename(tournament, exportedAt = Date.now(), slugOverride = "") {
  const settings = tournament?.settings || {};
  const rawSlug = slugOverride || tournament?.slug || settings.slug || settings.name || "giai-golf";
  const safeSlug = sanitizeTournamentSlug(rawSlug) || "giai-golf";
  const datePart = formatDateYMDCompact(exportedAt);
  const status = normalizeResultStatus(settings.resultStatus, "LIVE");
  return `KetQua_${safeSlug}_${datePart}_${status}.docx`;
}

function getFormatLabel(formatType, lang = "vi") {
  if (lang === "en") {
    if (formatType === "stroke_sys36") return "Stroke Play • System 36";
    if (formatType === "stroke_stableford") return "Stroke Play • Stableford";
    if (formatType === "stroke_peoria") return "Stroke Play • Peoria";
    if (formatType === "stroke_double_peoria") return "Stroke Play • Double Peoria";
    if (formatType === "stroke_modified_peoria") return "Stroke Play • Modified Peoria";
    if (formatType === "match_scratch") return "Match Play • Scratch (0 UP)";
    if (formatType === "match_up_cap") return "Match Play • Starting UP";
    return "Stroke Play • Net Score";
  }
  const found = TOURNAMENT_FORMATS.find((f) => f.id === formatType);
  return found ? found.label : "Đấu Gậy (Stroke Play)";
}

function sumSliceStats(golferEval, holeNumsSlice) {
  let sumStrokes = 0;
  let sumPar = 0;
  let count = 0;
  for (const hNum of holeNumsSlice) {
    const d = golferEval?.holeDetails?.[hNum];
    if (d && d.rawGross !== null && d.rawGross !== undefined) {
      sumStrokes += Number(d.rawGross) || 0;
      sumPar += Number(d.par) || 0;
      count++;
    }
  }
  return count > 0 ? { strokes: sumStrokes, par: sumPar } : null;
}

function formatManualPrizeNote(reason, lang = "vi") {
  const clean = String(reason == null ? "" : reason).trim();
  if (!clean) return "";
  if (lang === "en") {
    if (/^\(Committee decision:/i.test(clean)) return clean;
    return `(Committee decision: ${clean})`;
  }
  if (/^\(BTC xác nhận:/i.test(clean)) return clean;
  return `(BTC xác nhận: ${clean})`;
}

function approxEqualMetric(a, b, eps = 1e-6) {
  if (a === null || a === undefined || a === "" || b === null || b === undefined || b === "") {
    return false;
  }
  const na = Number(a);
  const nb = Number(b);
  return Number.isFinite(na) && Number.isFinite(nb) && Math.abs(na - nb) <= eps;
}

function hasMetricDiff(a, b, eps = 1e-6) {
  if (a === null || a === undefined || a === "" || b === null || b === undefined || b === "") {
    return false;
  }
  const na = Number(a);
  const nb = Number(b);
  return Number.isFinite(na) && Number.isFinite(nb) && Math.abs(na - nb) > eps;
}

/**
 * Tạo giải thích countback / phân hạng khi đồng điểm giữa golfer đoạt giải và người xếp ngay sau cùng bảng/tiêu chí.
 */
export function buildTieBreakExplanation(winner, runnerUp, rankingMode, settings = {}, lang = "vi") {
  if (!winner || !runnerUp) return "";
  if ((Number(winner.played) || 0) <= 0 || (Number(runnerUp.played) || 0) <= 0) return "";
  if (Boolean(winner.isFinished) !== Boolean(runnerUp.isFinished)) return "";
  if (winner.played !== runnerUp.played) return "";

  const formatType = settings.formatType || "stroke_net";
  const isPeoria = isPeoriaFormat(formatType);
  const peoriaCfg = isPeoria ? normalizePeoriaConfig(settings.peoriaConfig, formatType) : null;
  const formatHdcLabel = (g) => {
    if (!isPeoria) return String(g.effectiveHdc ?? "");
    return g.peoriaReady ? formatPeoriaNumber(g.peoriaHdc, g.peoriaRoundingMode || peoriaCfg.roundingMode) : "-";
  };

  const isStablefordRank =
    rankingMode === "stableford" || rankingMode === "best_stableford" || formatType === "stroke_stableford";
  const isBestNetScope = rankingMode === "raw_net" || rankingMode === "best_stableford";
  let isTiedOnPrimary = false;
  if (rankingMode === "gross") {
    isTiedOnPrimary = approxEqualMetric(winner.grossToPar, runnerUp.grossToPar);
  } else if (isStablefordRank) {
    isTiedOnPrimary = approxEqualMetric(winner.stablefordTotal, runnerUp.stablefordTotal);
  } else if (rankingMode === "raw_net") {
    isTiedOnPrimary = approxEqualMetric(
      winner.rawNetToPar ?? winner.officialNetToPar,
      runnerUp.rawNetToPar ?? runnerUp.officialNetToPar
    );
  } else {
    isTiedOnPrimary = approxEqualMetric(winner.officialNetToPar, runnerUp.officialNetToPar);
  }
  if (!isTiedOnPrimary) return "";

  const runnerName = String(runnerUp.name || "").trim();
  const preferLowerHdc =
    rankingMode !== "gross" &&
    resolvePreferLowerHdcOnTie(settings, isBestNetScope ? "best_net" : "division");
  if (preferLowerHdc && hasMetricDiff(winner.numericHdc, runnerUp.numericHdc)) {
    return lang === "en"
      ? `(won on lower Handicap: ${formatHdcLabel(winner)} vs ${formatHdcLabel(runnerUp)} of ${runnerName})`
      : `(thắng do HDC thấp hơn: ${formatHdcLabel(winner)} so với ${formatHdcLabel(runnerUp)} của ${runnerName})`;
  }

  const rule = settings.countbackRule || "9_6_3_1";
  const cbCtx = StrokePlayEngine.resolvePairCountbackContext(winner, runnerUp, settings);
  const orderA = Array.isArray(cbCtx.orderA) ? cbCtx.orderA : [];
  const orderB = Array.isArray(cbCtx.orderB) ? cbCtx.orderB : [];
  const sameCombo = winner.courseCombo && winner.courseCombo === runnerUp.courseCombo;
  const canShowRawStrokes = sameCombo || cbCtx.mode === "shared_nine";

  const inspectSlice = (startIdx, endIdx, label) => {
    const sliceA = orderA.slice(startIdx, endIdx);
    const sliceB = orderB.slice(startIdx, endIdx);
    const valA = StrokePlayEngine._getCountbackSliceMetric(winner, sliceA, rankingMode, formatType);
    const valB = StrokePlayEngine._getCountbackSliceMetric(runnerUp, sliceB, rankingMode, formatType);
    if (Math.abs(valA - valB) <= 1e-6) return "";

    const isGrossCountback = !isStablefordRank;
    if (isGrossCountback && canShowRawStrokes) {
      const statsA = sumSliceStats(winner, sliceA);
      const statsB = sumSliceStats(runnerUp, sliceB);
      if (statsA && statsB && statsA.par === statsB.par) {
        return lang === "en"
          ? `(won countback ${label}: ${statsA.strokes} vs ${statsB.strokes} of ${runnerName})`
          : `(thắng countback ${label} bằng ${statsA.strokes} gậy so với ${statsB.strokes} gậy của ${runnerName})`;
      }
    }
    return lang === "en"
      ? `(won countback ${label} over ${runnerName})`
      : `(thắng countback ${label} trước ${runnerName})`;
  };

  if (rule === "9_6_3_1") {
    const slices =
      cbCtx.mode === "shared_nine" && cbCtx.sharedNineCode
        ? lang === "en"
          ? [
              [9, 18, `Course ${cbCtx.sharedNineCode} 9 holes`],
              [12, 18, `Course ${cbCtx.sharedNineCode} last 6`],
              [15, 18, `Course ${cbCtx.sharedNineCode} last 3`],
              [17, 18, `Course ${cbCtx.sharedNineCode} last hole`]
            ]
          : [
              [9, 18, `9 hố đường ${cbCtx.sharedNineCode}`],
              [12, 18, `6 hố cuối đường ${cbCtx.sharedNineCode}`],
              [15, 18, `3 hố cuối đường ${cbCtx.sharedNineCode}`],
              [17, 18, `hố cuối đường ${cbCtx.sharedNineCode}`]
            ]
        : cbCtx.mode === "front_nine"
          ? lang === "en"
            ? [
                [9, 18, "front 9"],
                [12, 18, "front last 6"],
                [15, 18, "front last 3"],
                [17, 18, "front last hole"]
              ]
            : [
                [9, 18, "9 hố đường đầu"],
                [12, 18, "6 hố cuối đường đầu"],
                [15, 18, "3 hố cuối đường đầu"],
                [17, 18, "hố cuối đường đầu"]
              ]
          : lang === "en"
            ? [
                [9, 18, "back 9"],
                [12, 18, "last 6"],
                [15, 18, "last 3"],
                [17, 18, "last hole"]
              ]
            : [
                [9, 18, "9 hố sau"],
                [12, 18, "6 hố cuối"],
                [15, 18, "3 hố cuối"],
                [17, 18, "hố cuối"]
              ];
    for (const [sIdx, eIdx, label] of slices) {
      const txt = inspectSlice(sIdx, eIdx, label);
      if (txt) return txt;
    }
  }

  for (let idx = 17; idx >= 0; idx--) {
    const hA = orderA[idx];
    const hB = orderB[idx];
    const valA = StrokePlayEngine._getCountbackSliceMetric(winner, [hA], rankingMode, formatType);
    const valB = StrokePlayEngine._getCountbackSliceMetric(runnerUp, [hB], rankingMode, formatType);
    if (Math.abs(valA - valB) > 1e-6) {
      const holeLabel =
        hA && hA === hB
          ? lang === "en"
            ? `hole #${hA}`
            : `hố #${hA}`
          : lang === "en"
            ? `step ${idx + 1}`
            : `lượt ${idx + 1}`;
      return lang === "en"
        ? `(won countback ${holeLabel} over ${runnerName})`
        : `(thắng countback ${holeLabel} trước ${runnerName})`;
    }
  }

  if (hasMetricDiff(winner.numericHdc, runnerUp.numericHdc)) {
    return lang === "en"
      ? `(won on lower Handicap: ${formatHdcLabel(winner)} vs ${formatHdcLabel(runnerUp)} of ${runnerName})`
      : `(thắng nhờ HDC thấp hơn: ${formatHdcLabel(winner)} so với ${formatHdcLabel(runnerUp)} của ${runnerName})`;
  }
  return "";
}

/**
 * Khu vực Giải kỹ thuật luôn là placeholder để trống để BTC điền tay ngoài file Word.
 * Tuyệt đối không đồng bộ dữ liệu live vào đây.
 */
export function buildTechnicalPrizePlaceholders(usedCourseCombos = ["AB"], lang = "vi") {
  const combos = Array.isArray(usedCourseCombos) && usedCourseCombos.length > 0 ? usedCourseCombos : ["AB"];
  const ntpSet = new Set();
  combos.forEach((cid) => {
    const def = COURSE_COMBINATIONS[cid];
    (def?.ntpDefaultHoles || []).forEach((h) => ntpSet.add(h));
  });
  const sortedNtp = Array.from(ntpSet).sort((a, b) => a - b);

  let ldHoleLady = "";
  let ldHoleMen = "";
  if (combos.length === 1) {
    if (combos[0] === "AB") {
      ldHoleLady = " #07";
      ldHoleMen = " #18";
    } else if (combos[0] === "BC") {
      ldHoleLady = " #13";
      ldHoleMen = " #18";
    } else if (combos[0] === "CA") {
      ldHoleLady = " #21";
      ldHoleMen = " #07";
    }
  }

  const longestDriveRows = [
    {
      code: "LONGEST_DRIVE_LADY",
      label: `LONGEST DRIVE${ldHoleLady} (FOR LADY):`,
      golferName: "",
      distance: "",
      unitHint: "yard"
    },
    {
      code: "LONGEST_DRIVE_MEN",
      label: `LONGEST DRIVE${ldHoleMen} (FOR MEN):`,
      golferName: "",
      distance: "",
      unitHint: "yard"
    }
  ];

  const nearestToPinRows = sortedNtp.map((holeNum) => ({
    code: `NTP_${holeNum}`,
    holeNumber: holeNum,
    label: `NEAREST TO THE PIN #${String(holeNum).padStart(2, "0")}:`,
    golferName: "",
    distance: "",
    unitHint: "m"
  }));

  return {
    title: lang === "en" ? "I. TECHNICAL PRIZES:" : "I. GIẢI KỸ THUẬT:",
    isManualPlaceholder: true,
    longestDriveRows,
    nearestToPinRows
  };
}

function projectGolferPublicRow(g, { useRawNet = false, settings = null, divisions = null, lang = "vi" } = {}) {
  const formatType = settings?.formatType || "stroke_net";
  const isPeoria = isPeoriaFormat(formatType);
  const peoriaCfg = isPeoria ? normalizePeoriaConfig(settings?.peoriaConfig, formatType) : null;
  const roundingMode = g.peoriaRoundingMode || peoriaCfg?.roundingMode || "decimal_1";

  const rawCutDelta =
    !useRawNet && g.rawNet !== null && g.officialNet !== null && g.isNetCut
      ? g.officialNet - g.rawNet
      : 0;
  const rawCutVal = isPeoria ? (roundScore1dp(rawCutDelta) ?? 0) : rawCutDelta;
  const effectiveNet = useRawNet ? (g.rawNet ?? g.officialNet ?? null) : (g.officialNet ?? null);
  const effectiveNetToParText = useRawNet
    ? String(g.rawNetToParText || g.netToParText || "-")
    : String(g.netToParText || "-");
  const effectiveHdc = isPeoria
    ? g.peoriaReady
      ? formatPeoriaNumber(g.peoriaHdc, roundingMode)
      : "-"
    : (g.effectiveHdc ?? "");
  const netText = isPeoria
    ? g.peoriaReady && effectiveNet !== null && Number.isFinite(Number(effectiveNet))
      ? formatPeoriaNumber(effectiveNet, roundingMode)
      : "-"
    : g.played > 0 && effectiveNet !== null
      ? String(effectiveNet)
      : "-";
  const comboId = String(g.courseCombo || "AB");

  return {
    id: String(g.id || ""),
    rank: g.rank ?? null,
    rankLabel: String(g.rankLabel || "-"),
    name: String(g.name || ""),
    vga: String(g.vga || ""),
    club: sanitizeClubName(g.club),
    divisionId: String(g.divisionId || ""),
    divisionName: formatDivisionInlineName(g.divisionName, Boolean(g.isNoDivision), lang),
    flightNumber: Number(g.flightNumber) || 1,
    flightCode: String(g.flightCode || ""),
    flightName: String(g.flightName || ""),
    courseCombo: comboId,
    courseName: lang === "en" ? formatCourseShortName(comboId, "en") : String(g.courseName || "Sân AB"),
    played: Number(g.played) || 0,
    thruLabel: String(g.thruLabel || "-"),
    isFinished: Boolean(g.isFinished),
    effectiveHdc,
    inputHdc: g.inputHdc ?? "",
    rawGrossTotal: g.rawGrossTotal ?? null,
    grossText: g.played > 0 && g.rawGrossTotal !== null ? String(g.rawGrossTotal) : "-",
    grossToParText: String(g.grossToParText || "-"),
    officialNet: effectiveNet,
    netText,
    netToParText: effectiveNetToParText,
    isNetCut: !useRawNet && Boolean(g.isNetCut),
    netCutDelta: rawCutVal,
    stablefordTotal: Number(g.stablefordTotal) || 0,
    sys36Hdc: Number(g.sys36Hdc) || 0,
    outRawGross: g.outStats?.rawGross ?? null,
    inRawGross: g.inStats?.rawGross ?? null,
    prizeCode: g.prizeBadge?.code || "",
    prizeLabel: formatPrizeBadgeLabel(g.prizeBadge, divisions, formatType, lang),
    isManualPrize: Boolean(g.prizeBadge?.isManualOverride),
    manualPrizeReason: String(g.prizeBadge?.manualReason || "")
  };
}

function buildDivisionHeaderTitle(div, lang = "vi") {
  if (div?.isNoDivision) return lang === "en" ? "OVERALL" : "TOÀN GIẢI";
  const rawName = String(div?.name || "").trim();
  const upper = rawName.toUpperCase();
  if (upper === "TOÀN GIẢI" || upper === "OVERALL") return lang === "en" ? "OVERALL" : "TOÀN GIẢI";
  const prefix =
    lang === "en"
      ? upper.startsWith("DIVISION")
        ? upper
        : upper.startsWith("BẢNG ")
          ? `DIVISION ${upper.replace(/^BẢNG\s+/, "").trim()}`
          : `DIVISION ${upper}`
      : upper.startsWith("BẢNG")
        ? upper
        : `BẢNG ${upper}`;
  const hasRangeInName = /\(\s*-?\d+\s*[-–]\s*-?\d+\s*\)/.test(upper);
  const isSpecialGroup = /LADY|NỮ|WOMAN|LADIES/.test(upper);
  if (!hasRangeInName && !isSpecialGroup && Number.isFinite(div?.minHdc) && Number.isFinite(div?.maxHdc)) {
    return `${prefix} (${div.minHdc}-${div.maxHdc})`;
  }
  return prefix;
}

function buildStrokeMainPrizes(ev, settings, formatType, lang = "vi") {
  const prizeConfig = ev.prizeConfig || {};
  const guestConfig = normalizeGuestConfig(ev.guestConfig || settings?.guestConfig);
  const isPeoria = isPeoriaFormat(formatType);
  const peoriaCfg = isPeoria ? normalizePeoriaConfig(settings?.peoriaConfig, formatType) : null;
  const grandPrizes = [];

  const formatWinnerHdc = (g, fallback = "") => {
    if (!g) return fallback;
    if (!isPeoria) return String(g.effectiveHdc ?? "");
    return g.peoriaReady ? formatPeoriaNumber(g.peoriaHdc, g.peoriaRoundingMode || peoriaCfg.roundingMode) : "-";
  };

  const formatWinnerNet = (g, val) => {
    if (!g) return "-";
    if (formatType === "stroke_stableford") return String(g.stablefordTotal);
    if (isPeoria) {
      return g.peoriaReady && val !== null && val !== undefined && Number.isFinite(Number(val))
        ? formatPeoriaNumber(val, g.peoriaRoundingMode || peoriaCfg.roundingMode)
        : "-";
    }
    return val !== null && val !== undefined ? String(val) : "-";
  };

  if (prizeConfig.enableBestGross) {
    const winner = ev.grossLeaderboard.find((g) => g.prizeBadge?.code === "BEST_GROSS") || null;
    const winnerIdx = winner ? ev.grossLeaderboard.findIndex((g) => g.id === winner.id) : -1;
    const runnerUp =
      winnerIdx >= 0
        ? ev.grossLeaderboard
            .slice(winnerIdx + 1)
            .find(
              (g) =>
                (isPeoria ? g.isFinished : g.played > 0) &&
                canGolferWinPrize(g, { type: "best_gross" }, guestConfig)
            ) || null
        : null;
    const manualBgNote =
      winner?.prizeBadge?.isManualOverride && winner.prizeBadge.manualReason
        ? formatManualPrizeNote(winner.prizeBadge.manualReason, lang)
        : "";
    grandPrizes.push({
      prizeCode: "BEST_GROSS",
      awardLabel: "BEST GROSS",
      golferName: winner ? winner.name : lang === "en" ? "No data yet" : "Chưa có dữ liệu",
      tieBreakNote: manualBgNote || (winner ? buildTieBreakExplanation(winner, runnerUp, "gross", settings, lang) : ""),
      isManualOverride: Boolean(winner?.prizeBadge?.isManualOverride),
      manualReason: String(winner?.prizeBadge?.manualReason || ""),
      grossText: winner && winner.rawGrossTotal !== null ? String(winner.rawGrossTotal) : "-",
      hdcText: "",
      netText: ""
    });
  }

  if (prizeConfig.enableBestNet) {
    const bestNetModeKey = formatType === "stroke_stableford" ? "best_stableford" : "raw_net";
    const winner = ev.netLeaderboard.find((g) => g.prizeBadge?.code === "BEST_NET") || null;
    const winnerIdx = winner ? ev.netLeaderboard.findIndex((g) => g.id === winner.id) : -1;
    const runnerUp =
      winnerIdx >= 0
        ? ev.netLeaderboard
            .slice(winnerIdx + 1)
            .find(
              (g) =>
                (isPeoria ? g.isFinished && g.officialNet !== null : g.played > 0) &&
                g.prizeBadge?.code !== "BEST_GROSS" &&
                canGolferWinPrize(g, { type: "best_net" }, guestConfig)
            ) || null
        : null;
    const bestNetVal = winner ? (winner.rawNet ?? winner.officialNet) : null;
    const manualBnNote =
      winner?.prizeBadge?.isManualOverride && winner.prizeBadge.manualReason
        ? formatManualPrizeNote(winner.prizeBadge.manualReason, lang)
        : "";
    grandPrizes.push({
      prizeCode: "BEST_NET",
      awardLabel: formatType === "stroke_stableford" ? "BEST POINTS" : "BEST NET",
      golferName: winner ? winner.name : lang === "en" ? "No data yet" : "Chưa có dữ liệu",
      tieBreakNote: manualBnNote || (winner ? buildTieBreakExplanation(winner, runnerUp, bestNetModeKey, settings, lang) : ""),
      isManualOverride: Boolean(winner?.prizeBadge?.isManualOverride),
      manualReason: String(winner?.prizeBadge?.manualReason || ""),
      grossText: winner && winner.rawGrossTotal !== null ? String(winner.rawGrossTotal) : "-",
      hdcText: formatWinnerHdc(winner, ""),
      netText: formatWinnerNet(winner, bestNetVal)
    });
  }

  const maxDivPrizes = Number(prizeConfig.divisionPrizesCount) === 2 ? 2 : 3;
  const awardLabels = (lang === "en" ? ["Champion", "1st Runner-up", "2nd Runner-up"] : ["GIẢI NHẤT", "GIẢI NHÌ", "GIẢI BA"]).slice(0, maxDivPrizes);
  const netModeKey = formatType === "stroke_stableford" ? "stableford" : "net";

  const divisionTables = (ev.divisions || []).map((div) => {
    const divList = ev.divisionLeaderboards?.[div.id] || [];
    const cutText =
      formatType !== "stroke_stableford" &&
      formatType !== "stroke_sys36" &&
      div.negCutLimit !== null &&
      div.negCutLimit !== undefined &&
      Number.isFinite(Number(div.negCutLimit))
        ? `(CUT ${Number(div.negCutLimit)})`
        : "";
    const rows = awardLabels.map((awardLabel, idx) => {
      const slotNum = idx + 1;
      const prizeCode = `DIV_${div.id}_${slotNum}`;
      const winner = divList.find((g) => g.prizeBadge?.code === prizeCode) || null;
      const winnerIdx = winner ? divList.findIndex((g) => g.id === winner.id) : -1;
      const nextSameDiv =
        winnerIdx >= 0
          ? divList
              .slice(winnerIdx + 1)
              .find(
                (g) =>
                  (isPeoria ? g.isFinished && g.officialNet !== null : g.played > 0) &&
                  g.prizeBadge?.code !== "BEST_GROSS" &&
                  g.prizeBadge?.code !== "BEST_NET" &&
                  canGolferWinPrize(g, { type: "division", slot: slotNum, divisionId: div.id }, guestConfig)
              ) || null
          : null;
      const manualDivNote =
        winner?.prizeBadge?.isManualOverride && winner.prizeBadge.manualReason
          ? formatManualPrizeNote(winner.prizeBadge.manualReason, lang)
          : "";
      const tieBreakNote =
        manualDivNote || (winner ? buildTieBreakExplanation(winner, nextSameDiv, netModeKey, settings, lang) : "");
      return {
        prizeCode,
        awardLabel,
        golferName: winner ? winner.name : lang === "en" ? "No data yet" : "Chưa có dữ liệu",
        tieBreakNote,
        isManualOverride: Boolean(winner?.prizeBadge?.isManualOverride),
        manualReason: String(winner?.prizeBadge?.manualReason || ""),
        grossText: winner && winner.rawGrossTotal !== null ? String(winner.rawGrossTotal) : "-",
        hdcText: formatWinnerHdc(winner, "-"),
        netText: formatWinnerNet(winner, winner?.officialNet ?? null)
      };
    });

    return {
      divisionId: div.id,
      headerTitle: buildDivisionHeaderTitle(div, lang),
      netColumnLabel: formatType === "stroke_stableford" ? (lang === "en" ? "POINTS" : "ĐIỂM") : "NET",
      netHeaderSub: cutText,
      rows
    };
  });

  return {
    title: lang === "en" ? "II. MAIN PRIZES" : "II. GIẢI THƯỞNG CHÍNH",
    grandPrizes,
    divisionTables
  };
}

function buildStrokeTeamExportSection(ev, lang = "vi") {
  const tc = ev?.teamCompetition;
  if (!tc || !tc.enabled) return null;

  const divisions = (tc.divisions || []).map((d) => {
    const rawDivName = String(d.name || (lang === "en" ? `Division ${d.code}` : `Bảng ${d.code}`));
    const localizedDivName = formatDivisionInlineName(rawDivName, false, lang);
    return {
      code: String(d.code || ""),
      name: localizedDivName,
      minHdc: Number(d.minHdc) || 0,
      maxHdc: Number(d.maxHdc) || 36,
      headerLabel: `${localizedDivName.toUpperCase()} (${d.minHdc}-${d.maxHdc})`
    };
  });

  const standings = (tc.teams || []).map((team) => {
    const shortAward = formatTeamAwardShort(team, lang);
    const awardText = shortAward
      ? shortAward.toUpperCase()
      : team.rankLabel !== "-"
        ? lang === "en"
          ? `RANK ${team.rankLabel}`
          : `HẠNG ${team.rankLabel}`
        : "-";

    const divScores = divisions.map((d) => {
      const dr = (team.divisions || []).find((x) => x.code === d.code);
      if (!dr || dr.countedCount <= 0) {
        return { code: d.code, text: "-", subText: "" };
      }
      const primary = dr.isAllCountedFinished
        ? String(dr.totalOfficialNet)
        : `${dr.totalNetToParText} (${lang === "en" ? "Proj" : "Tạm"} ${dr.totalProjectedNet})`;
      return {
        code: d.code,
        text: primary,
        subText: dr.isAllCountedFinished
          ? `HDC ${dr.totalTeamHdc}`
          : `${dr.countedCount}/${dr.targetCounted} ${lang === "en" ? "Players" : "VĐV"}`
      };
    });

    const totalNetText =
      team.countedTotal > 0
        ? team.isAllCountedFinished
          ? String(team.totalOfficialNet)
          : `${team.totalNetToParText} (${lang === "en" ? "Proj" : "Tạm"} ${team.totalProjectedNet})`
        : "-";

    return {
      clubKey: String(team.clubKey || ""),
      clubName: sanitizeClubName(team.clubName),
      rank: team.rank ?? null,
      rankLabel: String(team.rankLabel || "-"),
      awardLabel: awardText,
      isTied: Boolean(team.isTied),
      needsDrawLot: Boolean(team.needsDrawLot),
      tieBreakNote: formatTeamTieBreakText(team, lang),
      rosterCount: Number(team.rosterCount) || 0,
      targetRosterTotal: Number(team.targetRosterTotal) || 0,
      countedTotal: Number(team.countedTotal) || 0,
      targetCountedTotal: Number(team.targetCountedTotal) || 0,
      isAllCountedFinished: Boolean(team.isAllCountedFinished),
      divisionScores: divScores,
      totalNetText,
      totalNetToParText: String(team.totalNetToParText || "-"),
      totalTeamHdcText: team.totalTeamHdc !== null && team.totalTeamHdc !== undefined ? String(team.totalTeamHdc) : "-",
      progressLabel: String(team.progressLabel || "")
    };
  });

  const teamDetails = (tc.teams || []).map((team) => {
    const awardText =
      formatTeamAwardShort(team, lang) ||
      (team.rankLabel !== "-"
        ? lang === "en"
          ? `Rank ${team.rankLabel}`
          : `Hạng ${team.rankLabel}`
        : lang === "en"
          ? "No score yet"
          : "Chưa có điểm");
    const totalNetSummary =
      team.countedTotal > 0
        ? team.isAllCountedFinished
          ? lang === "en"
            ? `Total Net: ${team.totalOfficialNet} (${team.totalNetToParText}) | Total HDC: ${team.totalTeamHdc}`
            : `Tổng Net: ${team.totalOfficialNet} (${team.totalNetToParText}) | Tổng HDC: ${team.totalTeamHdc}`
          : lang === "en"
            ? `Live Net: ${team.totalNetToParText} (Proj ${team.totalProjectedNet}) | Total HDC: ${team.totalTeamHdc}`
            : `Net tạm: ${team.totalNetToParText} (Quy đổi ${team.totalProjectedNet}) | Tổng HDC: ${team.totalTeamHdc}`
        : lang === "en"
          ? "No score yet"
          : "Chưa có điểm";

    const rows = [];
    (team.divisions || []).forEach((dr) => {
      (dr.members || []).forEach((m) => {
        const hdcText = m.isHdcCapped ? `${m.teamHdc}* (${m.originalHdc}→${m.teamHdc})` : String(m.teamHdc);
        const grossText = m.played > 0 && m.rawGrossTotal !== null ? String(m.rawGrossTotal) : "-";
        const netText =
          m.played > 0
            ? m.isFinished
              ? String(m.teamNet)
              : `${m.teamNetToParText} (${lang === "en" ? "Proj" : "Tạm"} ${m.projectedTeamNet})`
            : "-";
        const statusLabel =
          m.role === "counted"
            ? lang === "en"
              ? "Counted"
              : "Tính điểm"
            : m.role === "dropped"
              ? lang === "en"
                ? "Dropped"
                : "Bỏ điểm"
              : m.role === "excluded"
                ? lang === "en"
                  ? "DQ / OB"
                  : "OB (Loại)"
                : lang === "en"
                  ? "Not Started"
                  : "Chưa đấu";

        rows.push({
          divisionCode: String(dr.code || ""),
          divisionName: formatDivisionInlineName(
            String(dr.name || (lang === "en" ? `Division ${dr.code}` : `Bảng ${dr.code}`)),
            false,
            lang
          ),
          name: String(m.name || ""),
          vga: String(m.vga || ""),
          flightName: String(m.flightName || ""),
          thruLabel: String(m.thruLabel || "-"),
          grossText,
          hdcText,
          isHdcCapped: Boolean(m.isHdcCapped),
          netText,
          statusLabel,
          isCounted: m.role === "counted",
          isDropped: m.role === "dropped",
          isExcluded: m.role === "excluded"
        });
      });
    });

    return {
      clubName: sanitizeClubName(team.clubName),
      rankLabel: String(team.rankLabel || "-"),
      awardLabel: awardText,
      summaryLine: totalNetSummary,
      tieBreakNote: formatTeamTieBreakText(team, lang),
      rows
    };
  });

  const rawTcTitle = String(tc.config?.title || "").trim();
  const title =
    lang === "en" && (!rawTcTitle || /^giải\s*đồng\s*đội$/i.test(rawTcTitle))
      ? "Team Competition"
      : rawTcTitle || (lang === "en" ? "Team Competition" : "Giải Đồng Đội");
  const ruleSummary =
    lang === "en"
      ? `Top ${tc.countBestPerDiv}/${tc.targetRosterPerDiv} Net scores per division (Total ${tc.targetCountedTotal} players) • No negative cut • Division cap applies max division HDC • Net ties broken by lower Total HDC of ${tc.targetCountedTotal} counted players, then draw.`
      : `Mỗi bảng lấy ${tc.countBestPerDiv}/${tc.targetRosterPerDiv} VĐV có điểm Net tốt nhất (Tổng ${tc.targetCountedTotal} VĐV) • Không cắt âm • Vượt bảng áp trần HDC tối đa của bảng • Đồng điểm Net xét Tổng HDC ${tc.targetCountedTotal} VĐV thấp hơn, tiếp tục hòa sẽ bốc thăm.`;

  return {
    enabled: true,
    title,
    ruleSummary,
    countBestPerDiv: tc.countBestPerDiv,
    targetRosterPerDiv: tc.targetRosterPerDiv,
    targetCountedTotal: tc.targetCountedTotal,
    targetRosterTotal: tc.targetRosterTotal,
    totalTeams: tc.totalTeams || standings.length,
    totalAssignedGolfers: tc.totalAssignedGolfers || 0,
    divisions,
    standings,
    teamDetails
  };
}

function buildStrokeScorecards(ev, formatType, settings = null, lang = "vi") {
  const rankById = new Map();
  const primaryBoard =
    formatType === "stroke_gross"
      ? ev.grossLeaderboard || []
      : ev.netLeaderboard || ev.grossLeaderboard || [];
  primaryBoard.forEach((g, idx) => {
    const gid = String(g?.id || "");
    if (!gid) return;
    const numericRank = Number(g?.rank);
    rankById.set(gid, Number.isFinite(numericRank) ? numericRank : idx + 1);
  });

  const sortedFlights = [...(ev.evaluatedFlights || [])].sort(compareFlightsDeterministic);
  const cardEntries = [];
  sortedFlights.forEach((fl) => {
    const course = fl.stats?.courseData || getCourseData(fl.courseCombo || "AB");
    const frontHoles = course.frontNine.holes;
    const backHoles = course.backNine.holes;
    const flightNum = Number(fl?.flightNumber);
    const safeFlightNum = Number.isFinite(flightNum) ? flightNum : Infinity;
    (fl.players || []).forEach((p) => {
      if (p.excluded) return;
      const row = projectGolferPublicRow(p, { settings, divisions: ev.divisions, lang });
      const mapHole = (h) => {
        const d = p.holeDetails?.[h.holeNumber];
        return {
          holeNumber: h.holeNumber,
          par: h.par,
          rawGross: d?.rawGross ?? null,
          text: d?.rawGross !== null && d?.rawGross !== undefined ? String(d.rawGross) : "-"
        };
      };
      const rankNum = rankById.has(row.id)
        ? rankById.get(row.id)
        : Number.isFinite(Number(row.rank))
          ? Number(row.rank)
          : Infinity;
      cardEntries.push({
        sortRank: rankNum,
        sortFlight: safeFlightNum,
        sortName: row.name,
        sortId: row.id,
        card: {
          kind: "stroke",
          entityId: row.id,
          title: row.name,
          subtitle: `${fl.flightName} • ${formatCourseShortName(course.id, lang)} • HDC ${row.effectiveHdc} • ${row.divisionName}`,
          summaryLine:
            formatType === "stroke_stableford"
              ? `Gross: ${row.grossText} | ${lang === "en" ? "Stableford Pts" : "Điểm Stableford"}: ${row.stablefordTotal}`
              : `Gross: ${row.grossText} (${row.grossToParText}) | Net: ${row.netText} (${row.netToParText})`,
          frontLabel: formatNineShortLabel(course.frontNine.shortLabel, lang),
          backLabel: formatNineShortLabel(course.backNine.shortLabel, lang),
          frontPar: course.frontPar,
          backPar: course.backPar,
          totalPar: course.totalPar,
          frontOutGross: p.outStats?.rawGross ?? "-",
          backInGross: p.inStats?.rawGross ?? "-",
          totalGross: row.grossText,
          frontHoles: frontHoles.map(mapHole),
          backHoles: backHoles.map(mapHole)
        }
      });
    });
  });

  cardEntries.sort((a, b) => {
    if (a.sortRank !== b.sortRank) return a.sortRank - b.sortRank;
    if (a.sortFlight !== b.sortFlight) return a.sortFlight - b.sortFlight;
    const nameCmp = compareTextDeterministic(a.sortName, b.sortName);
    if (nameCmp !== 0) return nameCmp;
    return compareTextDeterministic(a.sortId, b.sortId);
  });

  return cardEntries.map((entry) => entry.card);
}

function isMatchPlayLaterDaysHidden(settings, options = {}) {
  if (options?.includeHiddenLaterDays === true) return false;
  const status = String(settings?.resultStatus || "").trim().toUpperCase();
  if (status === "OFFICIAL" || status === "ARCHIVED") return false;
  return Boolean(settings?.multiDayMatchPlay && !settings?.showDay2Public);
}

function buildMatchPlayExportSection(ev, settings, lang = "vi", options = {}) {
  const teamAName = String(settings.teamAName || (lang === "en" ? "TEAM A" : "ĐỘI A")).trim();
  const teamBName = String(settings.teamBName || (lang === "en" ? "TEAM B" : "ĐỘI B")).trim();
  const hideLaterDays = isMatchPlayLaterDaysHidden(settings, options);
  const matches = [...(ev.evaluatedMatches || [])]
    .filter((m) => !hideLaterDays || normalizeMatchDay(m.day) < 2)
    .sort(compareMatchesDeterministic);
  const daysPresent = Array.from(
    new Set(matches.map((m) => normalizeMatchDay(m.day)))
  ).sort((a, b) => a - b);
  const daysToBuild = daysPresent.length > 0 ? daysPresent : [1];

  const daySections = daysToBuild.map((dayNum) => {
    const dayMatches = matches.filter((m) => normalizeMatchDay(m.day) === dayNum);
    const bucket = dayNum === 3 ? ev.day3 : dayNum === 2 ? ev.day2 : ev.day1;
    const course = MatchPlayEngine.getCourseForDay(dayNum, settings);
    const courseShort = formatCourseShortName(course.id, lang);
    return {
      day: dayNum,
      title: lang === "en" ? `DAY ${dayNum} — ${courseShort}` : `NGÀY ${dayNum} — ${courseShort}`,
      courseName: courseShort,
      totalMatches: dayMatches.length,
      finishedMatches: bucket?.countFinished || 0,
      confirmedA: bucket?.confirmedA ?? 0,
      confirmedB: bucket?.confirmedB ?? 0,
      matches: dayMatches.map((m) => {
        const s = m.stats || {};
        const teamAText = (m.teamAPlayers || [])
          .map((p) => `${p.name} (${p.hdc})`)
          .join(" / ");
        const teamBText = (m.teamBPlayers || [])
          .map((p) => `${p.name} (${p.hdc})`)
          .join(" / ");
        const upLabel = formatMatchUpLabel(s.startingUp || 0, teamAName, teamBName, lang);
        return {
          id: String(m.id || ""),
          matchNumber: m.matchNumber,
          matchCode: String(m.matchCode || `#${m.matchNumber}`),
          format: String(m.format || "SM"),
          courseCombo: String(s.courseCombo || course.id),
          courseName: formatCourseShortName(s.courseData?.id || course.id, lang),
          teeTime: String(m.teeTime || ""),
          teamAText,
          teamBText,
          upLabel,
          thruLabel: String(s.thruLabel || (lang === "en" ? "Not Started" : "Chưa đánh")),
          resultText: formatMatchResultStatus(s, teamAName, teamBName, lang),
          shortStatus: String(s.shortStatus || "-"),
          winner: s.winner || null,
          ptsA: s.confirmedA ?? 0,
          ptsB: s.confirmedB ?? 0
        };
      })
    };
  });

  const visibleConfirmedA = hideLaterDays
    ? matches.reduce((sum, m) => sum + (Number(m.stats?.confirmedA) || 0), 0)
    : ev.confirmedA ?? 0;
  const visibleConfirmedB = hideLaterDays
    ? matches.reduce((sum, m) => sum + (Number(m.stats?.confirmedB) || 0), 0)
    : ev.confirmedB ?? 0;
  const visibleProjectedA = hideLaterDays
    ? matches.reduce((sum, m) => sum + (Number(m.stats?.projectedA) || 0), 0)
    : ev.projectedA ?? 0;
  const visibleProjectedB = hideLaterDays
    ? matches.reduce((sum, m) => sum + (Number(m.stats?.projectedB) || 0), 0)
    : ev.projectedB ?? 0;
  const visibleCountFinished = hideLaterDays
    ? matches.filter((m) => m.stats?.isFinished).length
    : ev.countFinished ?? 0;
  const visibleChampion = hideLaterDays ? null : ev.champion || null;

  let championLabel = lang === "en" ? "In Progress" : "Đang thi đấu";
  if (visibleChampion === "A") championLabel = lang === "en" ? `${teamAName} CHAMPION` : `${teamAName} VÔ ĐỊCH`;
  else if (visibleChampion === "B") championLabel = lang === "en" ? `${teamBName} CHAMPION` : `${teamBName} VÔ ĐỊCH`;
  else if (visibleChampion === "TIE") championLabel = lang === "en" ? "MATCH TIED" : "HÒA TOÀN GIẢI (TIED)";

  return {
    teamAName,
    teamBName,
    confirmedA: visibleConfirmedA,
    confirmedB: visibleConfirmedB,
    projectedA: visibleProjectedA,
    projectedB: visibleProjectedB,
    totalMatches: hideLaterDays ? matches.length : ev.totalMatches ?? 0,
    countFinished: visibleCountFinished,
    targetToWin: hideLaterDays ? 0 : ev.targetToWin ?? 0,
    champion: visibleChampion,
    championLabel,
    days: daySections
  };
}

function buildMatchPlayScorecards(ev, settings, lang = "vi", options = {}) {
  const teamAName = String(settings.teamAName || (lang === "en" ? "TEAM A" : "ĐỘI A")).trim();
  const teamBName = String(settings.teamBName || (lang === "en" ? "TEAM B" : "ĐỘI B")).trim();
  const shortA = String(settings.teamAShort || teamAName).trim();
  const shortB = String(settings.teamBShort || teamBName).trim();

  const hideLaterDays = isMatchPlayLaterDaysHidden(settings, options);
  const sortedMatches = [...(ev.evaluatedMatches || [])]
    .filter((m) => !hideLaterDays || normalizeMatchDay(m.day) < 2)
    .sort(compareMatchesDeterministic);
  return sortedMatches.map((m) => {
    const s = m.stats || {};
    const course = s.courseData || MatchPlayEngine.getCourseForDay(normalizeMatchDay(m.day), settings, m);
    const mapHole = (h) => {
      const raw = s.holes?.[String(h.holeNumber)] || "";
      const text =
        raw === "TIGER"
          ? "A"
          : raw === "LION"
            ? "B"
            : raw === "TIED"
              ? "="
              : "-";
      return {
        holeNumber: h.holeNumber,
        par: h.par,
        winner: raw,
        text
      };
    };
    const teamAText = (m.teamAPlayers || []).map((p) => `${p.name} (${p.hdc})`).join(" / ");
    const teamBText = (m.teamBPlayers || []).map((p) => `${p.name} (${p.hdc})`).join(" / ");
    return {
      kind: "matchplay",
      entityId: String(m.id || ""),
      title:
        lang === "en"
          ? `Day ${normalizeMatchDay(m.day)} • Match ${m.matchCode} (${m.format})`
          : `Ngày ${normalizeMatchDay(m.day)} • Trận ${m.matchCode} (${m.format})`,
      subtitle: `${teamAText} (${shortA}) vs ${teamBText} (${shortB}) • ${formatCourseShortName(course.id, lang)}`,
      summaryLine:
        lang === "en"
          ? `Result: ${formatMatchResultStatus(s, teamAName, teamBName, "en")} (${s.thruLabel || "0/18"})`
          : `Kết quả: ${s.fullStatus || s.shortStatus || "Chưa đánh"} (${s.thruLabel || "0/18"})`,
      frontLabel: formatNineShortLabel(course.frontNine.shortLabel, lang),
      backLabel: formatNineShortLabel(course.backNine.shortLabel, lang),
      frontPar: course.frontPar,
      backPar: course.backPar,
      totalPar: course.totalPar,
      frontHoles: course.frontNine.holes.map(mapHole),
      backHoles: course.backNine.holes.map(mapHole)
    };
  });
}

function buildPeoriaSummaryText(settings = {}, usedCombos = [], lang = "vi") {
  const formatType = settings?.formatType || "";
  if (!isPeoriaFormat(formatType)) return "";
  const cfg = normalizePeoriaConfig(settings?.peoriaConfig, formatType);
  const combos =
    Array.isArray(usedCombos) && usedCombos.length > 0
      ? usedCombos
      : normalizeActiveCourseCombos(settings?.activeCourseCombos, settings?.courseCombo || "AB");

  const comboParts = [];
  let firstLen = 0;
  for (const cid of combos) {
    const normCid = normalizeCourseComboId(cid);
    const holes = cfg.hiddenHolesByCombo?.[normCid] || [];
    if (holes.length > 0) {
      if (!firstLen) firstLen = holes.length;
      const courseShort = formatCourseShortName(normCid, lang);
      const holesStr = holes.map((h) => `#${h}`).join(", ");
      comboParts.push(
        lang === "en"
          ? `Secret holes ${courseShort} (${holes.length} holes): ${holesStr}`
          : `Hố ẩn ${courseShort} (${holes.length} hố): ${holesStr}`
      );
    }
  }
  if (comboParts.length === 0) return "";

  const multVal =
    cfg.autoMultiplier && firstLen > 0 ? Math.round((18 / firstLen) * 1000) / 1000 : cfg.multiplier;
  if (lang === "en") {
    const roundingLabelEn = cfg.roundingMode === "integer" ? "Integer" : "1 decimal (0.1)";
    return `${comboParts.join(" • ")} | Multiplier ×${multVal} × ${cfg.allowancePct}% (${roundingLabelEn})`;
  }
  const roundingLabel = cfg.roundingMode === "integer" ? "Làm tròn nguyên" : "Thập phân 0.1";
  return `${comboParts.join(" • ")} | Hệ số ×${multVal} × ${cfg.allowancePct}% (${roundingLabel})`;
}

/**
 * Tạo mô hình dữ liệu công khai đầy đủ cho Preview & Export Word chính thức.
 */
export function buildOfficialExportModel(tournament, evaluation = null, rawOptions = {}) {
  const safeTournament = tournament && typeof tournament === "object" ? tournament : {};
  const settings = safeTournament.settings && typeof safeTournament.settings === "object" ? safeTournament.settings : {};
  const formatType = settings.formatType || "stroke_net";
  const isStroke = isStrokePlayFormat(formatType);
  const isEvaluationObj = Boolean(evaluation && typeof evaluation === "object" && evaluation.mode);
  const effectiveRawOptions =
    !isEvaluationObj &&
    evaluation &&
    typeof evaluation === "object" &&
    (!rawOptions || Object.keys(rawOptions).length === 0)
      ? evaluation
      : rawOptions && typeof rawOptions === "object"
        ? rawOptions
        : {};
  const ev = isEvaluationObj
    ? evaluation
    : isStroke
      ? StrokePlayEngine.evaluateTournament(safeTournament)
      : MatchPlayEngine.evaluateTournament(safeTournament);

  const options = resolveExportOptions(safeTournament, effectiveRawOptions);
  const lang = options.lang;
  const rawExportedAt = effectiveRawOptions.exportedAt;
  const exportedAt =
    rawExportedAt instanceof Date
      ? rawExportedAt.getTime()
      : Number(rawExportedAt) || Date.now();
  const resultStatus = normalizeResultStatus(settings.resultStatus, "LIVE");
  const statusMeta = getResultStatusMeta(resultStatus);
  const statusLabelEn =
    resultStatus === "OFFICIAL"
      ? "Official (Locked)"
      : resultStatus === "ARCHIVED"
        ? "Archived"
        : resultStatus === "DRAFT"
          ? "Draft"
          : "In Progress";
  const hideLaterDays = !isStroke && isMatchPlayLaterDaysHidden(settings, options);
  const visibleMatchEvalList = hideLaterDays
    ? (ev.evaluatedMatches || []).filter((m) => normalizeMatchDay(m.day) < 2)
    : ev.evaluatedMatches || [];
  const usedCombos = hideLaterDays
    ? Array.from(
        new Set(
          visibleMatchEvalList
            .map((m) => m.stats?.courseCombo || MatchPlayEngine.getCourseForDay(normalizeMatchDay(m.day), settings, m).id)
            .filter(Boolean)
        )
      )
    : Array.isArray(ev.usedCourseCombos) && ev.usedCourseCombos.length > 0
      ? ev.usedCourseCombos
      : normalizeActiveCourseCombos(settings.activeCourseCombos, settings.courseCombo || "AB");
  const finalUsedCombos =
    usedCombos.length > 0
      ? usedCombos
      : [MatchPlayEngine.getCourseForDay(1, settings).id];

  const coursesText = finalUsedCombos.map((cid) => formatCourseLabel(cid, lang)).join(" • ");
  const officialLockedTs =
    Number(settings.resultStatusUpdatedAt) > 0 ? Number(settings.resultStatusUpdatedAt) : exportedAt;

  const header = {
    title: buildResultHeadline(settings.name, lang),
    tournamentName: String(settings.name || (lang === "en" ? "GOLF LIVE SCORE" : "GIẢI GOLF LIVE SCORE")).trim(),
    subtitle: String(settings.subtitle || "").trim(),
    dateLine: formatFormalDateLine(settings, exportedAt, lang),
    venueName: VENUE_INFO.name,
    coursesText,
    usedCourseCombos: finalUsedCombos,
    formatType,
    formatLabel: getFormatLabel(formatType, lang),
    resultStatus,
    resultStatusLabel: lang === "en" ? statusLabelEn : statusMeta.label,
    isOfficial: resultStatus === "OFFICIAL" || resultStatus === "ARCHIVED",
    officialLockedAtText: formatDateTimeVN(officialLockedTs),
    exportedAtText: formatDateTimeVN(exportedAt),
    venueLogoUrl: "/logo-dragon.jpg",
    logoUrl: normalizeTournamentLogoUrls(settings.tournamentLogoUrls, settings.tournamentLogoUrl)[0] || "/logo-dragon.jpg",
    logoUrls: normalizeTournamentLogoUrls(settings.tournamentLogoUrls, settings.tournamentLogoUrl),
    peoriaSummaryText: buildPeoriaSummaryText(settings, finalUsedCombos, lang)
  };

  const technicalPrizes = buildTechnicalPrizePlaceholders(finalUsedCombos, lang);

  const resolvedSlug = String(effectiveRawOptions?.slug || safeTournament.slug || settings.slug || "").trim();
  const fileName = buildOfficialExportFilename(safeTournament, exportedAt, effectiveRawOptions?.slug || "");
  const manifest = buildExportManifest({
    tournament: safeTournament,
    slug: resolvedSlug,
    sourceEngine: effectiveRawOptions?.sourceEngine || safeTournament.sourceEngine || "pocketbase",
    officialStatus: resultStatus,
    exportKind: "result",
    options,
    generatedAt: new Date(exportedAt).toISOString()
  });

  if (isStroke) {
    const mainPrizes = buildStrokeMainPrizes(ev, settings, formatType, lang);
    const useRawBestNet = formatType !== "stroke_stableford";
    const rowOpts = { settings, divisions: ev.divisions, lang };
    const grossLeaderboard = (ev.grossLeaderboard || []).map((g) => projectGolferPublicRow(g, rowOpts));
    const netLeaderboard = (ev.netLeaderboard || []).map((g) =>
      projectGolferPublicRow(g, { ...rowOpts, useRawNet: useRawBestNet })
    );
    const excludedGolfers = [...(ev.excludedGolfers || [])]
      .sort(compareExcludedGolfersDeterministic)
      .map((g) => projectGolferPublicRow(g, rowOpts));
    const divisionLeaderboards = (ev.divisions || []).map((div) => ({
      divisionId: div.id,
      headerTitle: div.isNoDivision
        ? lang === "en"
          ? "OVERALL STANDINGS"
          : "BẢNG XẾP HẠNG TOÀN GIẢI"
        : buildDivisionHeaderTitle(div, lang),
      netColumnLabel: formatType === "stroke_stableford" ? (lang === "en" ? "POINTS" : "ĐIỂM") : "NET",
      rows: (ev.divisionLeaderboards?.[div.id] || []).map((g) => projectGolferPublicRow(g, rowOpts))
    }));
    const teamCompetition = buildStrokeTeamExportSection(ev, lang);
    const scorecards = options.includeScorecards ? buildStrokeScorecards(ev, formatType, settings, lang) : [];

    return {
      mode: "stroke",
      formatType,
      fileName,
      exportedAt,
      manifest,
      options,
      header,
      summary: {
        totalFlights: ev.totalFlights || 0,
        flightsFinished: ev.flightsFinished || 0,
        totalGolfers: ev.totalGolfers || 0,
        golfersFinished: ev.golfersFinished || 0
      },
      technicalPrizes,
      mainPrizes,
      grossLeaderboard,
      netLeaderboard,
      excludedGolfers,
      divisionLeaderboards,
      teamCompetition,
      matchPlay: null,
      scorecards
    };
  }

  const matchPlay = buildMatchPlayExportSection(ev, settings, lang, options);
  const scorecards = options.includeScorecards ? buildMatchPlayScorecards(ev, settings, lang, options) : [];

  return {
    mode: "matchplay",
    formatType,
    fileName,
    exportedAt,
    manifest,
    options,
    header,
    summary: {
      totalMatches: matchPlay.totalMatches,
      countFinished: matchPlay.countFinished
    },
    technicalPrizes,
    mainPrizes: null,
    grossLeaderboard: [],
    netLeaderboard: [],
    excludedGolfers: [],
    divisionLeaderboards: [],
    teamCompetition: null,
    matchPlay,
    scorecards
  };
}
