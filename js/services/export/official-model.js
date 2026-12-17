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

function formatFormalDateLine(settings = {}, fallbackTs = Date.now()) {
  const venueUpper = String(VENUE_INFO.name || "DRAGON GOLF LINKS").toUpperCase();
  const rawDate = String(settings.endDate || settings.startDate || "").trim();
  const ymdMatch = rawDate.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (ymdMatch) {
    const day = ymdMatch[3].padStart(2, "0");
    const month = ymdMatch[2].padStart(2, "0");
    const year = ymdMatch[1];
    return `${venueUpper}, ngày ${day} tháng ${month} năm ${year}`;
  }
  const d = new Date(Number(fallbackTs) || Date.now());
  const day = String(d.getDate()).padStart(2, "0");
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const year = d.getFullYear();
  return `${venueUpper}, ngày ${day} tháng ${month} năm ${year}`;
}

function buildResultHeadline(rawName) {
  const upper = String(rawName || "GIẢI GOLF").trim().toUpperCase();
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

function getFormatLabel(formatType) {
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

function formatManualPrizeNote(reason) {
  const clean = String(reason == null ? "" : reason).trim();
  if (!clean) return "";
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
export function buildTieBreakExplanation(winner, runnerUp, rankingMode, settings = {}) {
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
    return `(thắng do HDC thấp hơn: ${formatHdcLabel(winner)} so với ${formatHdcLabel(runnerUp)} của ${runnerName})`;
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
        return `(thắng countback ${label} bằng ${statsA.strokes} gậy so với ${statsB.strokes} gậy của ${runnerName})`;
      }
    }
    return `(thắng countback ${label} trước ${runnerName})`;
  };

  if (rule === "9_6_3_1") {
    const slices =
      cbCtx.mode === "shared_nine" && cbCtx.sharedNineCode
        ? [
            [9, 18, `9 hố đường ${cbCtx.sharedNineCode}`],
            [12, 18, `6 hố cuối đường ${cbCtx.sharedNineCode}`],
            [15, 18, `3 hố cuối đường ${cbCtx.sharedNineCode}`],
            [17, 18, `hố cuối đường ${cbCtx.sharedNineCode}`]
          ]
        : cbCtx.mode === "front_nine"
          ? [
              [9, 18, "9 hố đường đầu"],
              [12, 18, "6 hố cuối đường đầu"],
              [15, 18, "3 hố cuối đường đầu"],
              [17, 18, "hố cuối đường đầu"]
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
      const holeLabel = hA && hA === hB ? `hố #${hA}` : `lượt ${idx + 1}`;
      return `(thắng countback ${holeLabel} trước ${runnerName})`;
    }
  }

  if (hasMetricDiff(winner.numericHdc, runnerUp.numericHdc)) {
    return `(thắng nhờ HDC thấp hơn: ${formatHdcLabel(winner)} so với ${formatHdcLabel(runnerUp)} của ${runnerName})`;
  }
  return "";
}

/**
 * Khu vực Giải kỹ thuật luôn là placeholder để trống để BTC điền tay ngoài file Word.
 * Tuyệt đối không đồng bộ dữ liệu live vào đây.
 */
export function buildTechnicalPrizePlaceholders(usedCourseCombos = ["AB"]) {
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
    title: "I. GIẢI KỸ THUẬT:",
    isManualPlaceholder: true,
    longestDriveRows,
    nearestToPinRows
  };
}

function projectGolferPublicRow(g, { useRawNet = false, settings = null } = {}) {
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

  return {
    id: String(g.id || ""),
    rank: g.rank ?? null,
    rankLabel: String(g.rankLabel || "-"),
    name: String(g.name || ""),
    vga: String(g.vga || ""),
    club: sanitizeClubName(g.club),
    divisionId: String(g.divisionId || ""),
    divisionName: String(g.divisionName || ""),
    flightNumber: Number(g.flightNumber) || 1,
    flightCode: String(g.flightCode || ""),
    flightName: String(g.flightName || ""),
    courseCombo: String(g.courseCombo || "AB"),
    courseName: String(g.courseName || "Sân AB"),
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
    prizeLabel: g.prizeBadge?.label || "",
    isManualPrize: Boolean(g.prizeBadge?.isManualOverride),
    manualPrizeReason: String(g.prizeBadge?.manualReason || "")
  };
}

function buildDivisionHeaderTitle(div) {
  if (div?.isNoDivision) return "TOÀN GIẢI";
  const rawName = String(div?.name || "").trim();
  const upper = rawName.toUpperCase();
  if (upper === "TOÀN GIẢI") return "TOÀN GIẢI";
  const prefix = upper.startsWith("BẢNG") ? upper : `BẢNG ${upper}`;
  const hasRangeInName = /\(\s*-?\d+\s*[-–]\s*-?\d+\s*\)/.test(upper);
  const isSpecialGroup = /LADY|NỮ|WOMAN|LADIES/.test(upper);
  if (!hasRangeInName && !isSpecialGroup && Number.isFinite(div?.minHdc) && Number.isFinite(div?.maxHdc)) {
    return `${prefix} (${div.minHdc}-${div.maxHdc})`;
  }
  return prefix;
}

function buildStrokeMainPrizes(ev, settings, formatType) {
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
        ? formatManualPrizeNote(winner.prizeBadge.manualReason)
        : "";
    grandPrizes.push({
      prizeCode: "BEST_GROSS",
      awardLabel: "BEST GROSS",
      golferName: winner ? winner.name : "Chưa có dữ liệu",
      tieBreakNote: manualBgNote || (winner ? buildTieBreakExplanation(winner, runnerUp, "gross", settings) : ""),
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
        ? formatManualPrizeNote(winner.prizeBadge.manualReason)
        : "";
    grandPrizes.push({
      prizeCode: "BEST_NET",
      awardLabel: formatType === "stroke_stableford" ? "BEST POINTS" : "BEST NET",
      golferName: winner ? winner.name : "Chưa có dữ liệu",
      tieBreakNote: manualBnNote || (winner ? buildTieBreakExplanation(winner, runnerUp, bestNetModeKey, settings) : ""),
      isManualOverride: Boolean(winner?.prizeBadge?.isManualOverride),
      manualReason: String(winner?.prizeBadge?.manualReason || ""),
      grossText: winner && winner.rawGrossTotal !== null ? String(winner.rawGrossTotal) : "-",
      hdcText: formatWinnerHdc(winner, ""),
      netText: formatWinnerNet(winner, bestNetVal)
    });
  }

  const maxDivPrizes = Number(prizeConfig.divisionPrizesCount) === 2 ? 2 : 3;
  const awardLabels = ["GIẢI NHẤT", "GIẢI NHÌ", "GIẢI BA"].slice(0, maxDivPrizes);
  const netModeKey = formatType === "stroke_stableford" ? "stableford" : "net";

  const divisionTables = (ev.divisions || []).map((div) => {
    const divList = ev.divisionLeaderboards?.[div.id] || [];
    const cutText =
      formatType !== "stroke_stableford" &&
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
          ? formatManualPrizeNote(winner.prizeBadge.manualReason)
          : "";
      const tieBreakNote =
        manualDivNote || (winner ? buildTieBreakExplanation(winner, nextSameDiv, netModeKey, settings) : "");
      return {
        prizeCode,
        awardLabel,
        golferName: winner ? winner.name : "Chưa có dữ liệu",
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
      headerTitle: buildDivisionHeaderTitle(div),
      netColumnLabel: formatType === "stroke_stableford" ? "ĐIỂM" : "NET",
      netHeaderSub: cutText,
      rows
    };
  });

  return {
    title: "II. GIẢI THƯỞNG CHÍNH",
    grandPrizes,
    divisionTables
  };
}

function buildStrokeTeamExportSection(ev) {
  const tc = ev?.teamCompetition;
  if (!tc || !tc.enabled) return null;

  const divisions = (tc.divisions || []).map((d) => ({
    code: String(d.code || ""),
    name: String(d.name || `Bảng ${d.code}`),
    minHdc: Number(d.minHdc) || 0,
    maxHdc: Number(d.maxHdc) || 36,
    headerLabel: `${String(d.name || `Bảng ${d.code}`).toUpperCase()} (${d.minHdc}-${d.maxHdc})`
  }));

  const standings = (tc.teams || []).map((team) => {
    const awardText = team.award?.shortLabel
      ? team.award.shortLabel.toUpperCase()
      : team.rankLabel !== "-"
        ? `HẠNG ${team.rankLabel}`
        : "-";

    const divScores = divisions.map((d) => {
      const dr = (team.divisions || []).find((x) => x.code === d.code);
      if (!dr || dr.countedCount <= 0) {
        return { code: d.code, text: "-", subText: "" };
      }
      const primary = dr.isAllCountedFinished
        ? String(dr.totalOfficialNet)
        : `${dr.totalNetToParText} (Tạm ${dr.totalProjectedNet})`;
      return {
        code: d.code,
        text: primary,
        subText: dr.isAllCountedFinished ? `HDC ${dr.totalTeamHdc}` : `${dr.countedCount}/${dr.targetCounted} VĐV`
      };
    });

    const totalNetText =
      team.countedTotal > 0
        ? team.isAllCountedFinished
          ? String(team.totalOfficialNet)
          : `${team.totalNetToParText} (Tạm ${team.totalProjectedNet})`
        : "-";

    return {
      clubKey: String(team.clubKey || ""),
      clubName: sanitizeClubName(team.clubName),
      rank: team.rank ?? null,
      rankLabel: String(team.rankLabel || "-"),
      awardLabel: awardText,
      isTied: Boolean(team.isTied),
      needsDrawLot: Boolean(team.needsDrawLot),
      tieBreakNote: String(team.tieBreakNote || ""),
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
    const awardText = team.award?.shortLabel || (team.rankLabel !== "-" ? `Hạng ${team.rankLabel}` : "Chưa có điểm");
    const totalNetSummary =
      team.countedTotal > 0
        ? team.isAllCountedFinished
          ? `Tổng Net: ${team.totalOfficialNet} (${team.totalNetToParText}) | Tổng HDC: ${team.totalTeamHdc}`
          : `Net tạm: ${team.totalNetToParText} (Quy đổi ${team.totalProjectedNet}) | Tổng HDC: ${team.totalTeamHdc}`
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
              : `${m.teamNetToParText} (Tạm ${m.projectedTeamNet})`
            : "-";
        const statusLabel =
          m.role === "counted"
            ? "Tính điểm"
            : m.role === "dropped"
              ? "Bỏ điểm"
              : m.role === "excluded"
                ? "OB (Loại)"
                : "Chưa đấu";

        rows.push({
          divisionCode: String(dr.code || ""),
          divisionName: String(dr.name || `Bảng ${dr.code}`),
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
      tieBreakNote: String(team.tieBreakNote || ""),
      rows
    };
  });

  const title = String(tc.config?.title || "Giải Đồng Đội").trim();
  const ruleSummary = `Mỗi bảng lấy ${tc.countBestPerDiv}/${tc.targetRosterPerDiv} VĐV có điểm Net tốt nhất (Tổng ${tc.targetCountedTotal} VĐV) • Không cắt âm • Vượt bảng áp trần HDC tối đa của bảng • Đồng điểm Net xét Tổng HDC ${tc.targetCountedTotal} VĐV thấp hơn, tiếp tục hòa sẽ bốc thăm.`;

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

function buildStrokeScorecards(ev, formatType, settings = null) {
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
      const row = projectGolferPublicRow(p, { settings });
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
          subtitle: `${fl.flightName} • ${course.name} • HDC ${row.effectiveHdc} • ${row.divisionName}`,
          summaryLine:
            formatType === "stroke_stableford"
              ? `Gross: ${row.grossText} | Điểm Stableford: ${row.stablefordTotal}`
              : `Gross: ${row.grossText} (${row.grossToParText}) | Net: ${row.netText} (${row.netToParText})`,
          frontLabel: course.frontNine.shortLabel,
          backLabel: course.backNine.shortLabel,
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

function buildMatchPlayExportSection(ev, settings) {
  const teamAName = String(settings.teamAName || "ĐỘI A").trim();
  const teamBName = String(settings.teamBName || "ĐỘI B").trim();
  const matches = [...(ev.evaluatedMatches || [])].sort(compareMatchesDeterministic);
  const daysPresent = Array.from(
    new Set(matches.map((m) => normalizeMatchDay(m.day)))
  ).sort((a, b) => a - b);
  const daysToBuild = daysPresent.length > 0 ? daysPresent : [1];

  const daySections = daysToBuild.map((dayNum) => {
    const dayMatches = matches.filter((m) => normalizeMatchDay(m.day) === dayNum);
    const bucket = dayNum === 3 ? ev.day3 : dayNum === 2 ? ev.day2 : ev.day1;
    const course = MatchPlayEngine.getCourseForDay(dayNum, settings);
    return {
      day: dayNum,
      title: `NGÀY ${dayNum} — ${course.name}`,
      courseName: course.name,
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
        const upLabel = MatchPlayEngine.getStartingUpLabel(s.startingUp || 0, teamAName, teamBName);
        return {
          id: String(m.id || ""),
          matchNumber: m.matchNumber,
          matchCode: String(m.matchCode || `#${m.matchNumber}`),
          format: String(m.format || "SM"),
          courseCombo: String(s.courseCombo || course.id),
          courseName: String(s.courseData?.name || course.name),
          teeTime: String(m.teeTime || ""),
          teamAText,
          teamBText,
          upLabel,
          thruLabel: String(s.thruLabel || "Chưa đánh"),
          resultText: String(s.fullStatus || s.shortStatus || "Chưa đánh"),
          shortStatus: String(s.shortStatus || "-"),
          winner: s.winner || null,
          ptsA: s.confirmedA ?? 0,
          ptsB: s.confirmedB ?? 0
        };
      })
    };
  });

  let championLabel = "Đang thi đấu";
  if (ev.champion === "A") championLabel = `${teamAName} VÔ ĐỊCH`;
  else if (ev.champion === "B") championLabel = `${teamBName} VÔ ĐỊCH`;
  else if (ev.champion === "TIE") championLabel = "HÒA TOÀN GIẢI (TIED)";

  return {
    teamAName,
    teamBName,
    confirmedA: ev.confirmedA ?? 0,
    confirmedB: ev.confirmedB ?? 0,
    projectedA: ev.projectedA ?? 0,
    projectedB: ev.projectedB ?? 0,
    totalMatches: ev.totalMatches ?? 0,
    countFinished: ev.countFinished ?? 0,
    targetToWin: ev.targetToWin ?? 0,
    champion: ev.champion || null,
    championLabel,
    days: daySections
  };
}

function buildMatchPlayScorecards(ev, settings) {
  const teamAName = String(settings.teamAName || "ĐỘI A").trim();
  const teamBName = String(settings.teamBName || "ĐỘI B").trim();
  const shortA = String(settings.teamAShort || teamAName).trim();
  const shortB = String(settings.teamBShort || teamBName).trim();

  const sortedMatches = [...(ev.evaluatedMatches || [])].sort(compareMatchesDeterministic);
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
      title: `Ngày ${normalizeMatchDay(m.day)} • Trận ${m.matchCode} (${m.format})`,
      subtitle: `${teamAText} (${shortA}) vs ${teamBText} (${shortB}) • ${course.name}`,
      summaryLine: `Kết quả: ${s.fullStatus || s.shortStatus || "Chưa đánh"} (${s.thruLabel || "0/18"})`,
      frontLabel: course.frontNine.shortLabel,
      backLabel: course.backNine.shortLabel,
      frontPar: course.frontPar,
      backPar: course.backPar,
      totalPar: course.totalPar,
      frontHoles: course.frontNine.holes.map(mapHole),
      backHoles: course.backNine.holes.map(mapHole)
    };
  });
}

function buildPeoriaSummaryText(settings = {}, usedCombos = []) {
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
      const course = getCourseData(normCid);
      comboParts.push(`Hố ẩn ${course.name} (${holes.length} hố): ${holes.map((h) => `#${h}`).join(", ")}`);
    }
  }
  if (comboParts.length === 0) return "";

  const multVal =
    cfg.autoMultiplier && firstLen > 0 ? Math.round((18 / firstLen) * 1000) / 1000 : cfg.multiplier;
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
  const rawExportedAt = effectiveRawOptions.exportedAt;
  const exportedAt =
    rawExportedAt instanceof Date
      ? rawExportedAt.getTime()
      : Number(rawExportedAt) || Date.now();
  const resultStatus = normalizeResultStatus(settings.resultStatus, "LIVE");
  const statusMeta = getResultStatusMeta(resultStatus);
  const usedCombos = Array.isArray(ev.usedCourseCombos) && ev.usedCourseCombos.length > 0
    ? ev.usedCourseCombos
    : normalizeActiveCourseCombos(settings.activeCourseCombos, settings.courseCombo || "AB");

  const coursesText = usedCombos.map((cid) => getCourseData(cid).fullLabel).join(" • ");
  const officialLockedTs =
    Number(settings.resultStatusUpdatedAt) > 0 ? Number(settings.resultStatusUpdatedAt) : exportedAt;

  const header = {
    title: buildResultHeadline(settings.name),
    tournamentName: String(settings.name || "GIẢI GOLF LIVE SCORE").trim(),
    subtitle: String(settings.subtitle || "").trim(),
    dateLine: formatFormalDateLine(settings, exportedAt),
    venueName: VENUE_INFO.name,
    coursesText,
    usedCourseCombos: usedCombos,
    formatType,
    formatLabel: getFormatLabel(formatType),
    resultStatus,
    resultStatusLabel: statusMeta.label,
    isOfficial: resultStatus === "OFFICIAL" || resultStatus === "ARCHIVED",
    officialLockedAtText: formatDateTimeVN(officialLockedTs),
    exportedAtText: formatDateTimeVN(exportedAt),
    venueLogoUrl: "/logo-dragon.jpg",
    logoUrl: normalizeTournamentLogoUrls(settings.tournamentLogoUrls, settings.tournamentLogoUrl)[0] || "/logo-dragon.jpg",
    logoUrls: normalizeTournamentLogoUrls(settings.tournamentLogoUrls, settings.tournamentLogoUrl),
    peoriaSummaryText: buildPeoriaSummaryText(settings, usedCombos)
  };

  const technicalPrizes = buildTechnicalPrizePlaceholders(usedCombos);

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
    const mainPrizes = buildStrokeMainPrizes(ev, settings, formatType);
    const useRawBestNet = formatType !== "stroke_stableford";
    const grossLeaderboard = (ev.grossLeaderboard || []).map((g) => projectGolferPublicRow(g, { settings }));
    const netLeaderboard = (ev.netLeaderboard || []).map((g) =>
      projectGolferPublicRow(g, { useRawNet: useRawBestNet, settings })
    );
    const excludedGolfers = [...(ev.excludedGolfers || [])]
      .sort(compareExcludedGolfersDeterministic)
      .map((g) => projectGolferPublicRow(g, { settings }));
    const divisionLeaderboards = (ev.divisions || []).map((div) => ({
      divisionId: div.id,
      headerTitle: div.isNoDivision ? "BẢNG XẾP HẠNG TOÀN GIẢI" : buildDivisionHeaderTitle(div),
      netColumnLabel: formatType === "stroke_stableford" ? "ĐIỂM" : "NET",
      rows: (ev.divisionLeaderboards?.[div.id] || []).map((g) => projectGolferPublicRow(g, { settings }))
    }));
    const teamCompetition = buildStrokeTeamExportSection(ev);
    const scorecards = options.includeScorecards ? buildStrokeScorecards(ev, formatType, settings) : [];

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

  const matchPlay = buildMatchPlayExportSection(ev, settings);
  const scorecards = options.includeScorecards ? buildMatchPlayScorecards(ev, settings) : [];

  return {
    mode: "matchplay",
    formatType,
    fileName,
    exportedAt,
    manifest,
    options,
    header,
    summary: {
      totalMatches: ev.totalMatches || 0,
      countFinished: ev.countFinished || 0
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
