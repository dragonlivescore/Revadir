/**
 * ============================================================================
 * XUẤT BÁO CÁO KẾT QUẢ HTML CÓ MÀU (SONG NGỮ VI / EN • COPY TRỰC TIẾP SANG EXCEL)
 * ============================================================================
 * - Bố cục bảng kết quả sạch, giữ màu sắc & căn lề bằng inline styles tương thích Excel.
 * - Hỗ trợ lọc theo từng tiêu chí giải: Tổng hợp, Best Gross, Best Net, từng Bảng đấu,
 *   Danh sách đạt giải, Giải Đồng Đội, và từng Ngày của Match Play.
 * - Có cột chú thích Giải Đạt Được (và ghi chú cắt âm / countback) bên cạnh từng Golfer.
 * - Tuyệt đối không đưa mã PIN, token hay thông tin nhạy cảm vào báo cáo HTML.
 */

import { getCourseData, normalizeActiveCourseCombos } from "../../config/courses.js";
import { MatchPlayEngine, normalizeMatchDay } from "../../engines/match-play-engine.js";
import {
  StrokePlayEngine,
  TOURNAMENT_FORMATS,
  isStrokePlayFormat,
  isPeoriaFormat,
  formatPeoriaNumber,
  normalizePeoriaConfig
} from "../../engines/stroke-play-engine.js";
import { sanitizeTournamentSlug } from "../data/constants.js";
import { escapeHtml } from "../../utils/dom.js";
import { formatVietnamDateStamp } from "./manifest.js";

const COLOR_HEADER_BG = "#005a32";
const COLOR_HEADER_FG = "#ffffff";
const COLOR_TITLE_TEXT = "#005a32";
const COLOR_META_TEXT = "#0000cc";
const COLOR_BORDER = "#d1d5db";
const COLOR_GRAND_BG = "#fef3c7";
const COLOR_GRAND_FG = "#92400e";
const COLOR_PRIZE_BG = "#dcfce7";
const COLOR_PRIZE_FG = "#166534";
const COLOR_STRIPE_BG = "#f8fafc";
const COLOR_TEAM_A_BG = "#ffedd5";
const COLOR_TEAM_A_FG = "#9a3412";
const COLOR_TEAM_B_BG = "#dbeafe";
const COLOR_TEAM_B_FG = "#1e3a8a";
const COLOR_TIE_BG = "#f1f5f9";
const COLOR_TIE_FG = "#334155";

const MONTH_ABBR_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function sanitizeFormulaPrefix(val) {
  const s = String(val == null ? "" : val).replace(/[\t\r\n]+/g, " ").trim();
  if (!s) return "";
  if (/^[=+\-@]/.test(s) && s !== "-" && !/^[+-]\d+(\.\d+)?$/.test(s)) {
    return `'${s}`;
  }
  return s;
}

function sanitizeTsvCell(val) {
  return sanitizeFormulaPrefix(val);
}

function sanitizeExcelHtmlText(val) {
  return escapeHtml(sanitizeFormulaPrefix(val));
}

function pushTsvRow(tsvLines, cols) {
  tsvLines.push(cols.map(sanitizeTsvCell).join("\t"));
}

function formatOrdinalSuperscriptHtml(text, enabled = true) {
  const safe = sanitizeExcelHtmlText(text);
  if (!enabled) return safe;
  return safe.replace(/\b(\d+)(st|nd|rd|th)\b/gi, '$1<sup style="font-size:0.68em;line-height:0;">$2</sup>');
}

const I18N = {
  vi: {
    systemTitle: "Dragon Golf Links — Bảng Kết Quả Giải Đấu",
    formatPrefix: "Thể thức",
    coursePrefix: "Sân",
    statusPrefix: "Trạng thái",
    criteriaTitle: {
      all_combined: "Tổng Hợp Kết Quả Toàn Giải",
      best_gross: "Kết Quả Toàn Giải - Điểm Gross (Best Gross)",
      best_net: "Kết Quả Toàn Giải - Điểm Net (Best Net)",
      best_points: "Kết Quả Toàn Giải - Điểm Stableford",
      prizes_only: "Tổng Hợp Danh Sách Golfer Đạt Giải",
      team_competition: "Kết Quả Giải Đồng Đội",
      match_all: "Kết Quả Đối Kháng Toàn Giải"
    },
    divisionHeading: (divName, minHdc, maxHdc, hasRange) =>
      hasRange ? `Kết Quả ${divName} (${minHdc}-${maxHdc}) - Điểm Net` : `Kết Quả ${divName} - Điểm Net`,
    divisionStablefordHeading: (divName, minHdc, maxHdc, hasRange) =>
      hasRange ? `Kết Quả ${divName} (${minHdc}-${maxHdc}) - Điểm Stableford` : `Kết Quả ${divName} - Điểm Stableford`,
    matchDayHeading: (dayNum, courseName) => `Kết Quả Đối Kháng Ngày ${dayNum} — ${courseName}`,
    cols: {
      rank: "Hạng",
      golfer: "Golfer",
      club: "CLB / Đội",
      division: "Bảng",
      score: "Gross",
      out: "OUT",
      in: "IN",
      gross: "Gross",
      secretOver: "Over Hố Ẩn",
      peoriaHcp: "HDC Peoria",
      hcpIndex: "HDC Index",
      courseHcp: "HDC Sân",
      hcpAllow: "% HDC",
      netHcp: "HDC Net",
      net: "Net",
      points: "Điểm",
      thru: "Thru",
      award: "Giải Đạt Được / Ghi Chú"
    },
    matchCols: {
      match: "Trận",
      format: "Thể thức",
      teamA: "Đội A",
      teamB: "Đội B",
      handicap: "Chấp UP",
      thru: "Thru",
      result: "Kết Quả / Ghi Chú",
      points: "Điểm"
    },
    teamCols: {
      rank: "Hạng",
      club: "CLB / Đội",
      totalNet: "Tổng Net",
      totalHdc: "Tổng HDC",
      award: "Giải Đạt Được / Ghi Chú"
    },
    awards: {
      bestGross: "Best Gross",
      bestNet: "Best Net",
      bestPoints: "Best Points",
      divSlots: ["Giải Nhất", "Giải Nhì", "Giải Ba"],
      teamSlots: ["Vô Địch Đồng Đội", "Giải Nhì Đồng Đội", "Giải Ba Đồng Đội"],
      manualReasonTag: (reason) => `Lý do BTC: ${reason}`,
      netCutTag: (cutVal) => `Cắt âm ${cutVal}`,
      obTag: "OB (Loại)",
      notStarted: "Chưa xuất phát",
      playing: (thru) => `Đang chơi (${thru})`
    },
    excludedHeader: "Các golfer sau bị loại (OB) và không đưa vào bảng xếp hạng:",
    tieNote9631:
      "Các trường hợp đồng điểm được phân hạng bằng phương pháp Countback '9-6-3-1' (9 hố đường sau, 6 hố cuối, 3 hố cuối và hố cuối cùng). Nếu áp dụng ưu tiên HDC thấp hơn, người có HDC thấp hơn được xếp trên trước khi xét Countback.",
    tieNote9631Front:
      "Các trường hợp đồng điểm được phân hạng bằng phương pháp Countback '9-6-3-1' theo 9 hố đường đầu (9 hố đường đầu, 6 hố cuối đường đầu, 3 hố cuối đường đầu và hố cuối đường đầu). Nếu áp dụng ưu tiên HDC thấp hơn, người có HDC thấp hơn được xếp trên trước khi xét Countback.",
    tieNote18to1:
      "Các trường hợp đồng điểm được phân hạng bằng phương pháp Countback từng hố ngược từ Hố 18 về Hố 1 theo đường xét Countback. Nếu áp dụng ưu tiên HDC thấp hơn, người có HDC thấp hơn được xếp trên trước khi xét Countback.",
    tieNoteMultiComboSuffix:
      " Với giải nhiều cụm sân: 2 golfer cùng cụm xét theo đường đã chọn; khác cụm tự động xét đường 9 hố trùng nhau (VD: CA & BC → đường C).",
    tieNoteGross:
      "Giải Best Gross xét tổng gậy Gross thực tế thấp nhất (không áp dụng Handicap, đồng điểm xét Countback trực tiếp).",
    emptyRows: "Chưa có dữ liệu golfer phù hợp với tiêu chí đã chọn.",
    matchSummary: (teamA, ptsA, teamB, ptsB, statusText) =>
      `Tổng tỷ số: ${teamA} ${ptsA} — ${ptsB} ${teamB} • ${statusText}`,
    matchChampion: {
      A: (name) => `${name} Vô Địch`,
      B: (name) => `${name} Vô Địch`,
      TIE: "Hòa Toàn Giải (TIED)",
      LIVE: "Đang thi đấu"
    }
  },
  en: {
    systemTitle: "Dragon Golf Links — Tournament Manager",
    formatPrefix: "Format",
    coursePrefix: "Course",
    statusPrefix: "Status",
    criteriaTitle: {
      all_combined: "Full Tournament Results Summary",
      best_gross: "Traditional Results - Gross Scores (Best Gross)",
      best_net: "Traditional Results - Net Scores",
      best_points: "Stableford Results - Points",
      prizes_only: "Official Award Winners Summary",
      team_competition: "Team Competition Results",
      match_all: "Match Play Results - Overall"
    },
    divisionHeading: (divName, minHdc, maxHdc, hasRange) =>
      hasRange ? `${divName} (${minHdc}-${maxHdc}) - Net Scores` : `${divName} - Net Scores`,
    divisionStablefordHeading: (divName, minHdc, maxHdc, hasRange) =>
      hasRange ? `${divName} (${minHdc}-${maxHdc}) - Stableford Points` : `${divName} - Stableford Points`,
    matchDayHeading: (dayNum, courseName) => `Match Play Day ${dayNum} — ${courseName}`,
    cols: {
      rank: "Rank",
      golfer: "Golfer",
      club: "Club / Team",
      division: "Division",
      score: "Score",
      out: "Out",
      in: "In",
      gross: "Gross",
      secretOver: "Secret (+/-)",
      peoriaHcp: "Peoria Hcap",
      hcpIndex: "Handicap Index",
      courseHcp: "Course Hcap",
      hcpAllow: "Hcap Allow",
      netHcp: "Net Hcap",
      net: "Net",
      points: "Points",
      thru: "Thru",
      award: "Award / Note"
    },
    matchCols: {
      match: "Match",
      format: "Format",
      teamA: "Team A",
      teamB: "Team B",
      handicap: "Starting UP",
      thru: "Thru",
      result: "Result / Note",
      points: "Points"
    },
    teamCols: {
      rank: "Rank",
      club: "Club / Team",
      totalNet: "Total Net",
      totalHdc: "Total Hcap",
      award: "Award / Note"
    },
    awards: {
      bestGross: "Best Gross",
      bestNet: "Best Net",
      bestPoints: "Best Points",
      divSlots: ["Champion", "1st Runner-up", "2nd Runner-up"],
      teamSlots: ["Team Champion", "1st Runner-up Team", "2nd Runner-up Team"],
      manualReasonTag: (reason) => `Committee decision: ${reason}`,
      netCutTag: (cutVal) => `Net Cut ${cutVal}`,
      obTag: "DQ / OB",
      notStarted: "Not Started",
      playing: (thru) => `In Progress (${thru})`
    },
    excludedHeader: "The following golfers were disqualified / excluded from the results:",
    tieNote9631:
      "Ties have been broken using the 'Last 9631' method by examining the accumulated scores over the back 9 holes, final 6 holes, final 3 holes and the final 1 hole. Where lower handicap priority is enabled, lower Handicap Index ranks ahead prior to countback.",
    tieNote9631Front:
      "Ties have been broken using the 'Last 9631' method over the front 9 holes (front 9 holes, last 6 holes, last 3 holes and last 1 hole of the front nine). Where lower handicap priority is enabled, lower Handicap Index ranks ahead prior to countback.",
    tieNote18to1:
      "Ties have been broken using hole-by-hole countback backward from hole 18 to hole 1 of the countback order. Where lower handicap priority is enabled, lower Handicap Index ranks ahead prior to countback.",
    tieNoteMultiComboSuffix:
      " For multi-course tournaments: tied golfers on the same course combo follow the configured 9-hole route; golfers on different combos are compared on their shared 9-hole loop (e.g., CA & BC → Course C).",
    tieNoteGross:
      "Best Gross is awarded based on lowest total gross strokes without handicap allowance; ties are broken by countback.",
    emptyRows: "No golfers match the selected category.",
    matchSummary: (teamA, ptsA, teamB, ptsB, statusText) =>
      `Overall Score: ${teamA} ${ptsA} — ${ptsB} ${teamB} • ${statusText}`,
    matchChampion: {
      A: (name) => `${name} Champion`,
      B: (name) => `${name} Champion`,
      TIE: "Match Tied",
      LIVE: "In Progress"
    }
  }
};

function formatDateLine(settings = {}, lang = "vi", fallbackTs = Date.now()) {
  const rawDate = String(settings.endDate || settings.startDate || "").trim();
  const ymd = rawDate.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  let dayStr;
  let monthIdx;
  let yearStr;
  if (ymd) {
    yearStr = ymd[1];
    monthIdx = Math.max(0, Math.min(11, parseInt(ymd[2], 10) - 1));
    dayStr = ymd[3].padStart(2, "0");
  } else {
    const d = new Date(Number(fallbackTs) || Date.now());
    yearStr = String(d.getFullYear());
    monthIdx = d.getMonth();
    dayStr = String(d.getDate()).padStart(2, "0");
  }
  if (lang === "en") {
    return `${dayStr}-${MONTH_ABBR_EN[monthIdx]}-${yearStr}`;
  }
  return `${dayStr}/${String(monthIdx + 1).padStart(2, "0")}/${yearStr}`;
}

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

function getFormatDisplayName(formatType, lang = "vi") {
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
  return found ? found.shortLabel : "Đấu Gậy (Stroke Play)";
}

function formatDivisionLabel(div, lang = "vi") {
  if (div?.isNoDivision) return lang === "en" ? "Overall" : "Toàn giải";
  const raw = String(div?.name || "").trim();
  if (!raw) return lang === "en" ? "Division A" : "Bảng A";
  if (/^toàn\s*giải$/i.test(raw)) return lang === "en" ? "Overall" : "Toàn giải";
  if (lang === "en") {
    if (/^bảng\s+/i.test(raw)) {
      return `Division ${raw.replace(/^bảng\s+/i, "").trim()}`;
    }
    if (/^division\s+/i.test(raw)) return raw;
    return `Division ${raw}`;
  }
  return /^bảng\b/i.test(raw) ? raw : `Bảng ${raw}`;
}

function formatPrizeAnnotation(golfer, lang = "vi", divisions = [], formatType = "stroke_net") {
  const t = I18N[lang] || I18N.vi;
  const code = String(golfer?.prizeBadge?.code || "");
  const parts = [];

  if (code === "BEST_GROSS") {
    parts.push(t.awards.bestGross);
  } else if (code === "BEST_NET") {
    parts.push(formatType === "stroke_stableford" ? t.awards.bestPoints : t.awards.bestNet);
  } else if (code.startsWith("DIV_")) {
    const lastUnderscore = code.lastIndexOf("_");
    const divId = code.slice(4, lastUnderscore);
    const slotNum = parseInt(code.slice(lastUnderscore + 1), 10) || 1;
    const divObj = (divisions || []).find((d) => d.id === divId) || { name: golfer?.divisionName || "" };
    const isNoDiv = Boolean(golfer?.prizeBadge?.isNoDivision || divObj?.isNoDivision || golfer?.isNoDivision);
    const divLabel = formatDivisionLabel(divObj, lang);
    const slotLabel = t.awards.divSlots[slotNum - 1] || `#${slotNum}`;
    parts.push(isNoDiv ? slotLabel : `${slotLabel} (${divLabel})`);
  }

  if (golfer?.prizeBadge?.isManualOverride && golfer.prizeBadge.manualReason) {
    parts.push(t.awards.manualReasonTag(golfer.prizeBadge.manualReason));
  }

  if (golfer?.isNetCut) {
    const divObj = (divisions || []).find((d) => d.id === golfer?.divisionId);
    const cutVal = divObj?.negCutLimit;
    if (cutVal !== null && cutVal !== undefined) {
      parts.push(t.awards.netCutTag(cutVal));
    }
  }

  if (golfer && Number(golfer.played) > 0 && !golfer.isFinished) {
    parts.push(t.awards.playing(golfer.thruLabel || `${golfer.played}/18`));
  }

  return {
    code,
    hasPrize: Boolean(code),
    isGrand: code === "BEST_GROSS" || code === "BEST_NET",
    text: parts.join(" • ")
  };
}

function formatHandicapIndexText(golfer, settings = null) {
  if (!golfer) return "";
  if (isPeoriaFormat(settings?.formatType)) {
    if (!golfer.peoriaReady) return "-";
    const roundingMode =
      golfer.peoriaRoundingMode || normalizePeoriaConfig(settings?.peoriaConfig, settings?.formatType).roundingMode;
    return formatPeoriaNumber(golfer.peoriaHdc, roundingMode);
  }
  if (golfer.useSystem36) {
    return golfer.played > 0 ? `${Number(golfer.numericHdc || 0).toFixed(1)}` : "Sys36";
  }
  const n = Number(golfer.numericHdc ?? golfer.effectiveHdc);
  return Number.isFinite(n) ? n.toFixed(1) : "";
}

function formatCourseHcpText(golfer, settings = null) {
  if (!golfer) return "";
  if (isPeoriaFormat(settings?.formatType)) {
    if (!golfer.peoriaReady) return "-";
    const roundingMode =
      golfer.peoriaRoundingMode || normalizePeoriaConfig(settings?.peoriaConfig, settings?.formatType).roundingMode;
    return formatPeoriaNumber(golfer.peoriaHdc, roundingMode);
  }
  if (golfer.useSystem36 && golfer.played === 0) return "-";
  const n = Number(golfer.effectiveHdc ?? golfer.numericHdc);
  return Number.isFinite(n) ? String(Math.round(n)) : "";
}

function isMatchPlayLaterDaysHidden(settings, options = {}) {
  if (options?.includeHiddenLaterDays === true) return false;
  const status = String(settings?.resultStatus || "").trim().toUpperCase();
  if (status === "OFFICIAL" || status === "ARCHIVED") return false;
  return Boolean(settings?.multiDayMatchPlay && !settings?.showDay2Public);
}

function buildCriteriaList(tournament, evaluation, lang = "vi", options = {}) {
  const isEn = lang === "en";
  const settings = tournament?.settings || {};
  const formatType = settings.formatType || "stroke_net";
  const isStroke = isStrokePlayFormat(formatType);
  const ev =
    evaluation && evaluation.mode === (isStroke ? "stroke" : "matchplay")
      ? evaluation
      : isStroke
        ? StrokePlayEngine.evaluateTournament(tournament || {})
        : MatchPlayEngine.evaluateTournament(tournament || {});

  if (isStroke) {
    const items = [
      { id: "all_combined", label: isEn ? "All Categories (Full)" : "Tổng hợp đầy đủ" },
      { id: "best_gross", label: "Best Gross" },
      {
        id: "best_net",
        label: formatType === "stroke_stableford" ? "Best Points (Stableford)" : "Best Net"
      }
    ];
    (ev.divisions || []).forEach((div) => {
      const divName = formatDivisionLabel(div, lang);
      const hasRange =
        !div?.isNoDivision &&
        Number.isFinite(div?.minHdc) &&
        Number.isFinite(div?.maxHdc) &&
        !/LADY|NỮ|WOMAN|LADIES/i.test(String(div?.name || ""));
      items.push({
        id: `div:${div.id}`,
        label: hasRange ? `${divName} (${div.minHdc}–${div.maxHdc})` : divName
      });
    });
    items.push({ id: "prizes_only", label: isEn ? "Award Winners Only" : "DS Đạt Giải Thưởng" });
    if (ev.teamCompetition?.enabled) {
      items.push({ id: "team_competition", label: isEn ? "Team Competition" : "Giải Đồng Đội" });
    }
    return { items, ev, isStroke: true };
  }

  const items = [{ id: "match_all", label: isEn ? "All Match Play Days" : "Toàn giải Đối kháng" }];
  const hideLaterDays = isMatchPlayLaterDaysHidden(settings, options);
  const daysPresent = Array.from(
    new Set(
      (ev.evaluatedMatches || [])
        .map((m) => normalizeMatchDay(m.day))
        .filter((d) => !hideLaterDays || d < 2)
    )
  ).sort((a, b) => a - b);
  daysPresent.forEach((d) => {
    items.push({ id: `match_day_${d}`, label: isEn ? `Day ${d}` : `Ngày ${d}` });
  });
  return { items, ev, isStroke: false };
}

export function listHtmlReportCriteria(tournament, evaluation = null, lang = "vi") {
  return buildCriteriaList(tournament, evaluation, lang).items;
}

export function resolveHtmlReportOptions(tournament, evaluation = null, rawOverrides = {}) {
  const ov = rawOverrides && typeof rawOverrides === "object" ? rawOverrides : {};
  const lang = ov.lang === "en" ? "en" : "vi";
  const { items } = buildCriteriaList(tournament, evaluation, lang);
  const validIds = new Set(items.map((it) => it.id));
  const defaultCriteria = items[0]?.id || "all_combined";
  const criteria = validIds.has(ov.criteria) ? ov.criteria : defaultCriteria;
  return {
    lang,
    criteria,
    showClub: Boolean(ov.showClub),
    groupEvery5: ov.groupEvery5 !== false,
    onlyScored: Boolean(ov.onlyScored)
  };
}

export function buildHtmlResultFilename(tournament, options = {}, exportedAt = Date.now(), slugOverride = "") {
  const settings = tournament?.settings || {};
  const rawSlug = slugOverride || tournament?.slug || settings.slug || settings.name || "giai-golf";
  const safeSlug = sanitizeTournamentSlug(rawSlug) || "giai-golf";
  const datePart = formatVietnamDateStamp(exportedAt);
  const langPart = options.lang === "en" ? "EN" : "VI";
  const critRaw = String(options.criteria || "all").replace(/^div:/, "div-").replace(/[^a-zA-Z0-9_-]+/g, "-");
  return `KetQua_${safeSlug}_${critRaw}_${langPart}_${datePart}.html`;
}

function renderStrokeSectionHtml(sectionTitle, rows, options, context) {
  const { lang, showClub, groupEvery5 } = options;
  const { formatType, settings = null, divisions, useRawNet = false, showDivisionCol = false, tsvLines = [] } = context;
  const t = I18N[lang] || I18N.vi;
  const isStableford = formatType === "stroke_stableford";
  const isPeoria = isPeoriaFormat(formatType);
  const peoriaCfg = isPeoria ? normalizePeoriaConfig(settings?.peoriaConfig, formatType) : null;

  const headers = isPeoria
    ? [
        t.cols.rank,
        t.cols.golfer,
        ...(showClub ? [t.cols.club] : []),
        ...(showDivisionCol ? [t.cols.division] : []),
        t.cols.out,
        t.cols.in,
        t.cols.gross,
        t.cols.secretOver,
        t.cols.peoriaHcp,
        t.cols.net,
        t.cols.award
      ]
    : [
        t.cols.rank,
        t.cols.golfer,
        ...(showClub ? [t.cols.club] : []),
        ...(showDivisionCol ? [t.cols.division] : []),
        t.cols.score,
        t.cols.hcpIndex,
        t.cols.courseHcp,
        t.cols.hcpAllow,
        t.cols.netHcp,
        isStableford ? t.cols.points : t.cols.net,
        t.cols.award
      ];

  pushTsvRow(tsvLines, [sectionTitle]);
  pushTsvRow(tsvLines, headers);

  const thStyle =
    `background-color:${COLOR_HEADER_BG};color:${COLOR_HEADER_FG};font-weight:700;` +
    `padding:6px 8px;border:1px solid #004225;text-align:center;font-size:12px;white-space:nowrap;`;

  if (!rows || rows.length === 0) {
    return `
      <div style="margin:14px 0 18px 0;">
        <h2 style="text-align:center;color:${COLOR_TITLE_TEXT};font-size:18px;font-weight:700;margin:0 0 10px 0;">${escapeHtml(sectionTitle)}</h2>
        <div style="text-align:center;font-style:italic;color:#475569;padding:12px 0;font-size:13px;">${escapeHtml(t.emptyRows)}</div>
      </div>
    `;
  }

  const bodyRowsHtml = [];
  rows.forEach((g, idx) => {
    if (groupEvery5 && idx > 0 && idx % 5 === 0) {
      bodyRowsHtml.push(
        `<tr><td colspan="${headers.length}" style="height:10px;border:none;background-color:#ffffff;padding:0;"></td></tr>`
      );
    }

    const prizeInfo = formatPrizeAnnotation(g, lang, divisions, formatType);
    const rowBg = prizeInfo.isGrand
      ? COLOR_GRAND_BG
      : prizeInfo.hasPrize
        ? COLOR_PRIZE_BG
        : idx % 2 === 1
          ? COLOR_STRIPE_BG
          : "#ffffff";

    const grossText = g.played > 0 && g.rawGrossTotal !== null ? String(g.rawGrossTotal) : "-";
    const outText = g.outStats?.played > 0 && g.outStats.rawGross !== null ? String(g.outStats.rawGross) : "-";
    const inText = g.inStats?.played > 0 && g.inStats.rawGross !== null ? String(g.inStats.rawGross) : "-";
    const secretOverText =
      isPeoria && g.peoriaReady && g.peoriaHiddenOver !== null && g.peoriaHiddenOver !== undefined
        ? g.peoriaHiddenOver > 0
          ? `+${g.peoriaHiddenOver}`
          : String(g.peoriaHiddenOver)
        : "-";
    const hcpIdxText = formatHandicapIndexText(g, settings || { formatType });
    const courseHcpText = formatCourseHcpText(g, settings || { formatType });
    const allowText = isPeoria
      ? g.peoriaReady
        ? String(peoriaCfg.allowancePct)
        : "-"
      : formatType === "stroke_sys36" && g.played === 0
        ? "-"
        : "100";
    const netHcpText = courseHcpText;
    const netVal = useRawNet ? (g.rawNet ?? g.officialNet) : g.officialNet;
    const netOrPtsText = isPeoria
      ? g.peoriaReady && netVal !== null && netVal !== undefined && Number.isFinite(Number(netVal))
        ? formatPeoriaNumber(netVal, g.peoriaRoundingMode || peoriaCfg.roundingMode)
        : "-"
      : g.played > 0
        ? isStableford
          ? String(g.stablefordTotal)
          : netVal !== null && netVal !== undefined
            ? String(netVal)
            : "-"
        : "-";

    const rankDisp = g.played > 0 ? String(g.rankLabel || "-") : "-";
    const divObjForRow = showDivisionCol
      ? (divisions || []).find((d) => d.id === g.divisionId) || {
          name: g.divisionName || "",
          isNoDivision: Boolean(g.isNoDivision)
        }
      : null;
    const divCellText = showDivisionCol
      ? g.divisionName
        ? formatDivisionLabel(divObjForRow, lang)
        : ""
      : "";
    const tdBase = `padding:4px 8px;border-bottom:1px solid ${COLOR_BORDER};font-size:12.5px;background-color:${rowBg};color:#111827;`;
    const awardColor = prizeInfo.isGrand ? COLOR_GRAND_FG : prizeInfo.hasPrize ? COLOR_PRIZE_FG : "#475569";
    const awardWeight = prizeInfo.hasPrize ? "font-weight:700;" : "font-weight:400;";

    const metricCells = isPeoria
      ? [outText, inText, grossText, secretOverText, courseHcpText, netOrPtsText]
      : [grossText, hcpIdxText, courseHcpText, allowText, netHcpText, netOrPtsText];

    pushTsvRow(tsvLines, [
      rankDisp,
      g.name,
      ...(showClub ? [g.club || ""] : []),
      ...(showDivisionCol ? [divCellText] : []),
      ...metricCells,
      prizeInfo.text
    ]);

    const metricCellsHtml = isPeoria
      ? `
        <td style="${tdBase}text-align:right;">${escapeHtml(outText)}</td>
        <td style="${tdBase}text-align:right;">${escapeHtml(inText)}</td>
        <td style="${tdBase}text-align:right;font-weight:700;">${escapeHtml(grossText)}</td>
        <td style="${tdBase}text-align:right;">${escapeHtml(secretOverText)}</td>
        <td style="${tdBase}text-align:right;">${escapeHtml(courseHcpText)}</td>
        <td style="${tdBase}text-align:right;font-weight:700;">${escapeHtml(netOrPtsText)}</td>
      `
      : `
        <td style="${tdBase}text-align:right;font-weight:700;">${escapeHtml(grossText)}</td>
        <td style="${tdBase}text-align:right;">${escapeHtml(hcpIdxText)}</td>
        <td style="${tdBase}text-align:right;">${escapeHtml(courseHcpText)}</td>
        <td style="${tdBase}text-align:right;">${escapeHtml(allowText)}</td>
        <td style="${tdBase}text-align:right;">${escapeHtml(netHcpText)}</td>
        <td style="${tdBase}text-align:right;font-weight:700;">${escapeHtml(netOrPtsText)}</td>
      `;

    bodyRowsHtml.push(`
      <tr>
        <td style="${tdBase}text-align:right;font-weight:700;width:48px;">${escapeHtml(rankDisp)}</td>
        <td style="${tdBase}text-align:left;font-weight:${prizeInfo.hasPrize ? "700" : "500"};white-space:nowrap;">${sanitizeExcelHtmlText(g.name)}</td>
        ${showClub ? `<td style="${tdBase}text-align:left;">${sanitizeExcelHtmlText(g.club || "")}</td>` : ""}
        ${showDivisionCol ? `<td style="${tdBase}text-align:center;">${sanitizeExcelHtmlText(divCellText)}</td>` : ""}
        ${metricCellsHtml}
        <td style="${tdBase}text-align:left;color:${awardColor};${awardWeight}">${formatOrdinalSuperscriptHtml(prizeInfo.text, lang === "en")}</td>
      </tr>
    `);
  });

  return `
    <div style="margin:14px 0 20px 0;">
      <h2 style="text-align:center;color:${COLOR_TITLE_TEXT};font-size:18px;font-weight:700;margin:0 0 10px 0;">${escapeHtml(sectionTitle)}</h2>
      <table style="width:100%;border-collapse:collapse;margin:0 auto;font-family:'Times New Roman',Georgia,serif;">
        <thead>
          <tr>
            ${headers
              .map((h, i) => {
                const align = i === 1 || i === headers.length - 1 ? "left" : i === 0 ? "center" : "right";
                return `<th style="${thStyle}text-align:${align};">${sanitizeExcelHtmlText(h)}</th>`;
              })
              .join("")}
          </tr>
        </thead>
        <tbody>
          ${bodyRowsHtml.join("")}
        </tbody>
      </table>
    </div>
  `;
}

function renderTeamCompetitionHtml(ev, options, tsvLines) {
  const { lang } = options;
  const t = I18N[lang] || I18N.vi;
  const tc = ev?.teamCompetition;
  if (!tc || !tc.enabled) return "";

  const teams = Array.isArray(tc.teams) ? tc.teams : [];
  const divs = Array.isArray(tc.divisions) ? tc.divisions : [];
  const title = t.criteriaTitle.team_competition;

  const headers = [
    t.teamCols.rank,
    t.teamCols.club,
    ...divs.map((d) => `${formatDivisionLabel({ name: d.name }, lang)} (Top ${tc.countBestPerDiv})`),
    t.teamCols.totalNet,
    t.teamCols.totalHdc,
    t.teamCols.award
  ];
  pushTsvRow(tsvLines, [title]);
  pushTsvRow(tsvLines, headers);

  const thStyle =
    `background-color:${COLOR_HEADER_BG};color:${COLOR_HEADER_FG};font-weight:700;` +
    `padding:6px 8px;border:1px solid #004225;text-align:center;font-size:12px;`;

  const rowsHtml = teams
    .map((team, idx) => {
      const hasAward = Boolean(team.award?.shortLabel);
      const rowBg = idx === 0 && hasAward ? COLOR_GRAND_BG : hasAward ? COLOR_PRIZE_BG : idx % 2 === 1 ? COLOR_STRIPE_BG : "#ffffff";
      const tdBase = `padding:5px 8px;border-bottom:1px solid ${COLOR_BORDER};font-size:12.5px;background-color:${rowBg};color:#111827;`;
      const netText =
        team.countedTotal > 0
          ? team.isAllCountedFinished
            ? String(team.totalOfficialNet)
            : `${team.totalNetToParText} (${team.totalProjectedNet})`
          : "-";
      const hdcText = team.totalTeamHdc !== null && team.totalTeamHdc !== undefined ? String(team.totalTeamHdc) : "-";
      let localizedTeamAward = team.award?.shortLabel || "";
      let localizedTeamTieNote = String(team.tieBreakNote || "");
      if (lang === "en") {
        const tRank = Number(team.rank);
        if (tRank === 1) localizedTeamAward = team.needsDrawLot ? "Co-Champion (Draw)" : t.awards.teamSlots[0];
        else if (tRank === 2) localizedTeamAward = team.needsDrawLot ? "Tied 1st Runner-up (Draw)" : t.awards.teamSlots[1];
        else if (tRank === 3) localizedTeamAward = team.needsDrawLot ? "Tied 2nd Runner-up (Draw)" : t.awards.teamSlots[2];
        else if (Number.isFinite(tRank) && tRank > 3) localizedTeamAward = `Rank ${team.rankLabel || tRank}`;

        if (team.needsDrawLot && localizedTeamTieNote) {
          localizedTeamTieNote = "Tied on Total Net & Total HDC — Decided by draw";
        } else {
          const winM = /^Thắng (.+) nhờ Tổng HDC thấp hơn \((.+) so với (.+)\)$/.exec(localizedTeamTieNote);
          const behindM = /^Xếp sau (.+) do Tổng HDC cao hơn \((.+) so với (.+)\)$/.exec(localizedTeamTieNote);
          if (winM) localizedTeamTieNote = `Won tie-break over ${winM[1]} on lower Total HDC (${winM[2]} vs ${winM[3]})`;
          else if (behindM) localizedTeamTieNote = `Ranked behind ${behindM[1]} on higher Total HDC (${behindM[2]} vs ${behindM[3]})`;
        }
      }
      const awardText =
        localizedTeamAward ||
        (idx < 3 && team.countedTotal > 0 ? t.awards.teamSlots[idx] : "") ||
        localizedTeamTieNote ||
        "";

      const divCells = divs.map((d) => {
        const dr = (team.divisions || []).find((x) => x.code === d.code);
        if (!dr || dr.countedCount <= 0) return "-";
        return dr.isAllCountedFinished ? String(dr.totalOfficialNet) : `${dr.totalNetToParText}`;
      });

      pushTsvRow(tsvLines, [team.rankLabel || "-", team.clubName, ...divCells, netText, hdcText, awardText]);

      return `
        <tr>
          <td style="${tdBase}text-align:center;font-weight:700;">${escapeHtml(String(team.rankLabel || "-"))}</td>
          <td style="${tdBase}text-align:left;font-weight:700;">${sanitizeExcelHtmlText(team.clubName || "")}</td>
          ${divCells.map((val) => `<td style="${tdBase}text-align:center;">${escapeHtml(val)}</td>`).join("")}
          <td style="${tdBase}text-align:right;font-weight:700;">${escapeHtml(netText)}</td>
          <td style="${tdBase}text-align:right;">${escapeHtml(hdcText)}</td>
          <td style="${tdBase}text-align:left;font-weight:${hasAward ? "700" : "400"};color:${hasAward ? COLOR_PRIZE_FG : "#475569"};">${formatOrdinalSuperscriptHtml(awardText, lang === "en")}</td>
        </tr>
      `;
    })
    .join("");

  return `
    <div style="margin:14px 0 20px 0;">
      <h2 style="text-align:center;color:${COLOR_TITLE_TEXT};font-size:18px;font-weight:700;margin:0 0 10px 0;">${escapeHtml(title)}</h2>
      <table style="width:100%;border-collapse:collapse;margin:0 auto;font-family:'Times New Roman',Georgia,serif;">
        <thead>
          <tr>${headers.map((h) => `<th style="${thStyle}">${escapeHtml(h)}</th>`).join("")}</tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    </div>
  `;
}

function renderMatchPlayHtml(ev, settings, options, tsvLines) {
  const { lang, criteria } = options;
  const isEn = lang === "en";
  const t = I18N[lang] || I18N.vi;
  const teamAName = String(settings.teamAName || (isEn ? "TEAM A" : "ĐỘI A")).trim();
  const teamBName = String(settings.teamBName || (isEn ? "TEAM B" : "ĐỘI B")).trim();
  const hideLaterDays = isMatchPlayLaterDaysHidden(settings, options);
  const matches = [...(ev.evaluatedMatches || [])]
    .filter((m) => !hideLaterDays || normalizeMatchDay(m.day) < 2)
    .sort((a, b) => {
      const dayDiff = normalizeMatchDay(a.day) - normalizeMatchDay(b.day);
      if (dayDiff !== 0) return dayDiff;
      return (Number(a.matchNumber) || 0) - (Number(b.matchNumber) || 0);
    });

  const dayFilterMatch = /^match_day_(\d+)$/.exec(criteria);
  const filterDayNum = dayFilterMatch ? Number(dayFilterMatch[1]) : null;
  const daysPresent = Array.from(new Set(matches.map((m) => normalizeMatchDay(m.day)))).sort((a, b) => a - b);
  const daysToShow =
    filterDayNum && (!hideLaterDays || filterDayNum < 2)
      ? [filterDayNum]
      : daysPresent.length > 0
        ? daysPresent
        : [1];

  const visibleConfirmedA = hideLaterDays
    ? matches.reduce((sum, m) => sum + (Number(m.stats?.confirmedA) || 0), 0)
    : ev.confirmedA ?? 0;
  const visibleConfirmedB = hideLaterDays
    ? matches.reduce((sum, m) => sum + (Number(m.stats?.confirmedB) || 0), 0)
    : ev.confirmedB ?? 0;
  const champStatus =
    !hideLaterDays && ev.champion === "A"
      ? t.matchChampion.A(teamAName)
      : !hideLaterDays && ev.champion === "B"
        ? t.matchChampion.B(teamBName)
        : !hideLaterDays && ev.champion === "TIE"
          ? t.matchChampion.TIE
          : t.matchChampion.LIVE;

  const summaryBanner = `
    <div style="text-align:center;background-color:#f0fdf4;border:1px solid #86efac;padding:8px 12px;margin:10px auto 14px auto;font-size:13.5px;font-weight:700;color:#14532d;">
      ${escapeHtml(t.matchSummary(teamAName, visibleConfirmedA, teamBName, visibleConfirmedB, champStatus))}
    </div>
  `;

  const thStyle =
    `background-color:${COLOR_HEADER_BG};color:${COLOR_HEADER_FG};font-weight:700;` +
    `padding:6px 8px;border:1px solid #004225;text-align:center;font-size:12px;`;

  const dayBlocks = daysToShow
    .map((dayNum) => {
      const course = MatchPlayEngine.getCourseForDay(dayNum, settings);
      const dayMatches = matches.filter((m) => normalizeMatchDay(m.day) === dayNum);
      const heading = t.matchDayHeading(dayNum, formatCourseShortName(course.id, lang));
      const headers = [
        t.matchCols.match,
        t.matchCols.format,
        teamAName,
        teamBName,
        t.matchCols.handicap,
        t.matchCols.thru,
        t.matchCols.result,
        t.matchCols.points
      ];
      pushTsvRow(tsvLines, [heading]);
      pushTsvRow(tsvLines, headers);

      const rowsHtml = dayMatches
        .map((m, idx) => {
          const s = m.stats || {};
          const teamAText = (m.teamAPlayers || []).map((p) => `${p.name} (${p.hdc})`).join(" / ");
          const teamBText = (m.teamBPlayers || []).map((p) => `${p.name} (${p.hdc})`).join(" / ");
          const rawUp = Math.round((Number(s.startingUp) || 0) * 2) / 2;
          const upLabel = isEn
            ? rawUp > 0
              ? `${teamAName} +${MatchPlayEngine.formatUp(rawUp)} UP`
              : rawUp < 0
                ? `${teamBName} +${MatchPlayEngine.formatUp(Math.abs(rawUp))} UP`
                : "Even (0 UP)"
            : MatchPlayEngine.getStartingUpLabel(s.startingUp || 0, teamAName, teamBName);
          let resultText = String(s.fullStatus || s.shortStatus || "-");
          if (isEn) {
            if ((Number(s.played) || 0) === 0) {
              const upStr = MatchPlayEngine.formatUp(Math.abs(rawUp));
              resultText =
                rawUp === 0
                  ? "Not Started (Even)"
                  : rawUp > 0
                    ? `Not Started • ${teamAName} starts +${upStr} UP`
                    : `Not Started • ${teamBName} starts +${upStr} UP`;
            } else if (s.isFinished) {
              resultText =
                s.winner === "A"
                  ? `${teamAName} won ${s.shortStatus || "-"}`
                  : s.winner === "B"
                    ? `${teamBName} won ${s.shortStatus || "-"}`
                    : "Halved (TIED)";
            } else {
              resultText =
                s.leader === "A"
                  ? `${teamAName} leads ${s.shortStatus || "-"}${s.isDormie ? " (Dormie)" : ""}`
                  : s.leader === "B"
                    ? `${teamBName} leads ${s.shortStatus || "-"}${s.isDormie ? " (Dormie)" : ""}`
                    : "All Square (TIED)";
            }
          }
          const ptsText = `${s.confirmedA ?? 0} - ${s.confirmedB ?? 0}`;

          let rowBg = idx % 2 === 1 ? COLOR_STRIPE_BG : "#ffffff";
          let resColor = "#111827";
          if (s.winner === "A") {
            rowBg = COLOR_TEAM_A_BG;
            resColor = COLOR_TEAM_A_FG;
          } else if (s.winner === "B") {
            rowBg = COLOR_TEAM_B_BG;
            resColor = COLOR_TEAM_B_FG;
          } else if (s.winner === "TIE") {
            rowBg = COLOR_TIE_BG;
            resColor = COLOR_TIE_FG;
          }

          const tdBase = `padding:5px 8px;border-bottom:1px solid ${COLOR_BORDER};font-size:12.5px;background-color:${rowBg};color:#111827;`;
          pushTsvRow(tsvLines, [
            m.matchCode || `#${m.matchNumber}`,
            m.format || "SM",
            teamAText,
            teamBText,
            upLabel,
            s.thruLabel || "-",
            resultText,
            ptsText
          ]);

          return `
            <tr>
              <td style="${tdBase}text-align:center;font-weight:700;">${sanitizeExcelHtmlText(m.matchCode || `#${m.matchNumber}`)}</td>
              <td style="${tdBase}text-align:center;">${sanitizeExcelHtmlText(m.format || "SM")}</td>
              <td style="${tdBase}text-align:left;">${sanitizeExcelHtmlText(teamAText)}</td>
              <td style="${tdBase}text-align:left;">${sanitizeExcelHtmlText(teamBText)}</td>
              <td style="${tdBase}text-align:center;">${sanitizeExcelHtmlText(upLabel)}</td>
              <td style="${tdBase}text-align:center;">${sanitizeExcelHtmlText(s.thruLabel || "-")}</td>
              <td style="${tdBase}text-align:left;font-weight:700;color:${resColor};">${sanitizeExcelHtmlText(resultText)}</td>
              <td style="${tdBase}text-align:center;font-weight:700;">${escapeHtml(ptsText)}</td>
            </tr>
          `;
        })
        .join("");

      return `
        <div style="margin:12px 0 20px 0;">
          <h2 style="text-align:center;color:${COLOR_TITLE_TEXT};font-size:18px;font-weight:700;margin:0 0 10px 0;">${escapeHtml(heading)}</h2>
          <table style="width:100%;border-collapse:collapse;margin:0 auto;font-family:'Times New Roman',Georgia,serif;">
            <thead>
              <tr>${headers.map((h) => `<th style="${thStyle}">${sanitizeExcelHtmlText(h)}</th>`).join("")}</tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
      `;
    })
    .join("");

  return `${summaryBanner}${dayBlocks}`;
}

export function buildHtmlResultReport(tournament, evaluation = null, rawOverrides = {}) {
  const safeTournament = tournament && typeof tournament === "object" ? tournament : {};
  const settings = safeTournament.settings && typeof safeTournament.settings === "object" ? safeTournament.settings : {};
  const formatType = settings.formatType || "stroke_net";
  const options = resolveHtmlReportOptions(safeTournament, evaluation, rawOverrides);
  const { lang, criteria, onlyScored } = options;
  const t = I18N[lang] || I18N.vi;
  const { items: criteriaList, ev, isStroke } = buildCriteriaList(safeTournament, evaluation, lang, options);

  const hideLaterDays = !isStroke && isMatchPlayLaterDaysHidden(settings, options);
  const visibleMatchList = hideLaterDays
    ? (ev.evaluatedMatches || []).filter((m) => normalizeMatchDay(m.day) < 2)
    : ev.evaluatedMatches || [];
  const rawUsedCombos = hideLaterDays
    ? Array.from(
        new Set(
          visibleMatchList
            .map((m) => m.stats?.courseCombo || MatchPlayEngine.getCourseForDay(normalizeMatchDay(m.day), settings, m).id)
            .filter(Boolean)
        )
      )
    : Array.isArray(ev.usedCourseCombos) && ev.usedCourseCombos.length > 0
      ? ev.usedCourseCombos
      : normalizeActiveCourseCombos(settings.activeCourseCombos, settings.courseCombo || "AB");
  const usedCombos =
    rawUsedCombos.length > 0
      ? rawUsedCombos
      : !isStroke
        ? [MatchPlayEngine.getCourseForDay(1, settings).id]
        : [];
  const coursesText = usedCombos.map((cid) => formatCourseLabel(cid, lang)).join(" • ");
  const dateText = formatDateLine(settings, lang);
  const criteriaMeta = criteriaList.find((it) => it.id === criteria);
  const metaLine = `${dateText} - ${coursesText}${criteriaMeta ? ` - ${criteriaMeta.label}` : ""}`;

  let secretHolesHeaderHtml = "";
  const tsvLines = [sanitizeTsvCell(settings.name || "Dragon Golf Links"), sanitizeTsvCell(metaLine)];
  if (isPeoriaFormat(formatType)) {
    const peoriaCfg = normalizePeoriaConfig(settings?.peoriaConfig, formatType);
    const comboHoleNotes = [];
    for (const cid of usedCombos) {
      const holes = peoriaCfg.hiddenHolesByCombo?.[cid] || [];
      if (holes.length > 0) {
        const courseShort = formatCourseShortName(cid, lang);
        const holesStr = holes.map((h) => `#${h}`).join(", ");
        comboHoleNotes.push(
          usedCombos.length > 1
            ? `${courseShort} (${holes.length}): ${holesStr}`
            : `${courseShort} (${holes.length} ${lang === "en" ? "holes" : "hố"}): ${holesStr}`
        );
      }
    }
    const secretVal =
      comboHoleNotes.length > 0 ? comboHoleNotes.join(" • ") : lang === "en" ? "Not selected" : "Chưa chọn";
    const secretLine =
      lang === "en" ? `Secret holes: ${secretVal}` : `Hố bí mật (Secret holes): ${secretVal}`;
    tsvLines.push(sanitizeTsvCell(secretLine));
    secretHolesHeaderHtml = `<div style="color:#0f172a;font-size:11.5px;font-weight:600;margin-top:4px;">${escapeHtml(secretLine)}</div>`;
  }
  tsvLines.push("");
  const bodyBlocks = [];

  if (isStroke) {
    const divisions = ev.divisions || [];
    const isStableford = formatType === "stroke_stableford";
    const filterScored = (arr) => (onlyScored ? (arr || []).filter((g) => (Number(g.played) || 0) > 0) : arr || []);

    if (criteria === "best_gross") {
      const rows = filterScored(ev.grossLeaderboard);
      bodyBlocks.push(
        renderStrokeSectionHtml(t.criteriaTitle.best_gross, rows, options, {
          formatType,
          settings,
          divisions,
          useRawNet: false,
          showDivisionCol: !ev.noDivisions,
          tsvLines
        })
      );
    } else if (criteria === "best_net") {
      const rows = filterScored(ev.netLeaderboard);
      const heading = isStableford ? t.criteriaTitle.best_points : t.criteriaTitle.best_net;
      bodyBlocks.push(
        renderStrokeSectionHtml(heading, rows, options, {
          formatType,
          settings,
          divisions,
          useRawNet: !isStableford,
          showDivisionCol: !ev.noDivisions,
          tsvLines
        })
      );
    } else if (criteria.startsWith("div:")) {
      const divId = criteria.slice(4);
      const divObj = divisions.find((d) => d.id === divId);
      const rows = filterScored(ev.divisionLeaderboards?.[divId] || []);
      const divName = formatDivisionLabel(divObj, lang);
      const hasRange =
        Boolean(divObj) &&
        !divObj.isNoDivision &&
        Number.isFinite(divObj.minHdc) &&
        Number.isFinite(divObj.maxHdc) &&
        !/LADY|NỮ|WOMAN|LADIES/i.test(String(divObj.name || ""));
      const heading = isStableford
        ? t.divisionStablefordHeading(divName, divObj?.minHdc, divObj?.maxHdc, hasRange)
        : t.divisionHeading(divName, divObj?.minHdc, divObj?.maxHdc, hasRange);
      bodyBlocks.push(
        renderStrokeSectionHtml(heading, rows, options, {
          formatType,
          settings,
          divisions,
          useRawNet: false,
          showDivisionCol: false,
          tsvLines
        })
      );
    } else if (criteria === "prizes_only") {
      const awardedMap = new Map();
      [...(ev.grossLeaderboard || []), ...(ev.netLeaderboard || [])].forEach((g) => {
        if (g?.prizeBadge?.code && !awardedMap.has(g.id)) {
          awardedMap.set(g.id, g);
        }
      });
      divisions.forEach((d) => {
        (ev.divisionLeaderboards?.[d.id] || []).forEach((g) => {
          if (g?.prizeBadge?.code && !awardedMap.has(g.id)) {
            awardedMap.set(g.id, g);
          }
        });
      });
      const prizeOrder = (g) => {
        const code = String(g?.prizeBadge?.code || "");
        if (code === "BEST_GROSS") return 1;
        if (code === "BEST_NET") return 2;
        const m = /^DIV_(.+)_(\d+)$/.exec(code);
        if (m) {
          const dIdx = divisions.findIndex((d) => d.id === m[1]);
          return 10 + Math.max(0, dIdx) * 10 + Number(m[2]);
        }
        return 999;
      };
      const prizeRows = Array.from(awardedMap.values()).sort((a, b) => prizeOrder(a) - prizeOrder(b));
      bodyBlocks.push(
        renderStrokeSectionHtml(t.criteriaTitle.prizes_only, prizeRows, options, {
          formatType,
          settings,
          divisions,
          useRawNet: false,
          showDivisionCol: !ev.noDivisions,
          tsvLines
        })
      );
    } else if (criteria === "team_competition") {
      bodyBlocks.push(renderTeamCompetitionHtml(ev, options, tsvLines));
    } else {
      // all_combined
      if (ev.prizeConfig?.enableBestGross !== false) {
        bodyBlocks.push(
          renderStrokeSectionHtml(t.criteriaTitle.best_gross, filterScored(ev.grossLeaderboard), options, {
            formatType,
            settings,
            divisions,
            useRawNet: false,
            showDivisionCol: !ev.noDivisions,
            tsvLines
          })
        );
      }
      if (ev.prizeConfig?.enableBestNet) {
        bodyBlocks.push(
          renderStrokeSectionHtml(
            isStableford ? t.criteriaTitle.best_points : t.criteriaTitle.best_net,
            filterScored(ev.netLeaderboard),
            options,
            {
              formatType,
              settings,
              divisions,
              useRawNet: !isStableford,
              showDivisionCol: !ev.noDivisions,
              tsvLines
            }
          )
        );
      }
      divisions.forEach((divObj) => {
        const divName = formatDivisionLabel(divObj, lang);
        const hasRange =
          !divObj?.isNoDivision &&
          Number.isFinite(divObj.minHdc) &&
          Number.isFinite(divObj.maxHdc) &&
          !/LADY|NỮ|WOMAN|LADIES/i.test(String(divObj.name || ""));
        const heading = isStableford
          ? t.divisionStablefordHeading(divName, divObj.minHdc, divObj.maxHdc, hasRange)
          : t.divisionHeading(divName, divObj.minHdc, divObj.maxHdc, hasRange);
        bodyBlocks.push(
          renderStrokeSectionHtml(heading, filterScored(ev.divisionLeaderboards?.[divObj.id] || []), options, {
            formatType,
            settings,
            divisions,
            useRawNet: false,
            showDivisionCol: false,
            tsvLines
          })
        );
      });
      if (ev.teamCompetition?.enabled) {
        bodyBlocks.push(renderTeamCompetitionHtml(ev, options, tsvLines));
      }
    }

    const excludedAll = Array.isArray(ev.excludedGolfers) ? ev.excludedGolfers : [];
    const excludedFiltered = criteria.startsWith("div:")
      ? excludedAll.filter((g) => g.divisionId === criteria.slice(4))
      : excludedAll;
    if (excludedFiltered.length > 0 && criteria !== "prizes_only" && criteria !== "team_competition") {
      bodyBlocks.push(`
        <div style="text-align:center;margin:18px auto 12px auto;font-size:12.5px;color:#1e293b;font-family:'Times New Roman',Georgia,serif;">
          <div style="margin-bottom:4px;">${escapeHtml(t.excludedHeader)}</div>
          ${excludedFiltered.map((g) => `<div style="font-weight:700;">${sanitizeExcelHtmlText(g.name)}</div>`).join("")}
        </div>
      `);
    }

    let tieExplain = "";
    if (criteria === "best_gross") tieExplain = t.tieNoteGross;
    else if (settings.countbackRule === "18_to_1") tieExplain = t.tieNote18to1;
    else if (settings.countbackShotgunMode === "front_nine") tieExplain = t.tieNote9631Front;
    else tieExplain = t.tieNote9631;
    if (usedCombos.length > 1) {
      tieExplain += t.tieNoteMultiComboSuffix;
    }

    let peoriaFooterNote = "";
    if (isPeoriaFormat(formatType)) {
      const peoriaCfg = normalizePeoriaConfig(settings?.peoriaConfig, formatType);
      const comboNotes = [];
      let firstLen = 0;
      for (const cid of usedCombos) {
        const holes = peoriaCfg.hiddenHolesByCombo?.[cid] || [];
        if (holes.length > 0) {
          if (!firstLen) firstLen = holes.length;
          const courseShort = formatCourseShortName(cid, lang);
          const holesStr = holes.map((h) => `#${h}`).join(", ");
          comboNotes.push(
            lang === "en"
              ? `${courseShort} (${holes.length} hidden holes): ${holesStr}`
              : `${courseShort} (${holes.length} hố ẩn): ${holesStr}`
          );
        }
      }
      if (comboNotes.length > 0) {
        const multVal =
          peoriaCfg.autoMultiplier && firstLen > 0
            ? Math.round((18 / firstLen) * 1000) / 1000
            : peoriaCfg.multiplier;
        if (lang === "en") {
          const roundingEn = peoriaCfg.roundingMode === "integer" ? "Integer" : "1 decimal (0.1)";
          peoriaFooterNote = `Peoria Hidden Holes — ${comboNotes.join(" • ")} | Multiplier ×${multVal} × ${peoriaCfg.allowancePct}% (${roundingEn}).`;
        } else {
          const roundingVi = peoriaCfg.roundingMode === "integer" ? "Làm tròn nguyên" : "Thập phân 0.1";
          peoriaFooterNote = `Hố ẩn Peoria — ${comboNotes.join(" • ")} | Hệ số ×${multVal} × ${peoriaCfg.allowancePct}% (${roundingVi}).`;
        }
      }
    }

    bodyBlocks.push(`
      <div style="text-align:center;margin:14px auto 4px auto;max-width:680px;font-size:12px;line-height:1.45;color:#1e293b;font-family:'Times New Roman',Georgia,serif;">
        <div>${escapeHtml(tieExplain)}</div>
        ${peoriaFooterNote ? `<div style="margin-top:6px;font-style:italic;color:#334155;">${escapeHtml(peoriaFooterNote)}</div>` : ""}
      </div>
    `);
  } else {
    bodyBlocks.push(renderMatchPlayHtml(ev, settings, options, tsvLines));
  }

  const fragment = `
    <div class="dgl-html-report" style="background-color:#ffffff;color:#111827;font-family:'Times New Roman',Georgia,serif;max-width:960px;margin:0 auto;padding:24px 28px;border:1px solid #cbd5e1;">
      <div style="text-align:center;margin-bottom:10px;">
        <div style="color:${COLOR_TITLE_TEXT};font-size:20px;font-weight:700;margin-bottom:6px;">${escapeHtml(t.systemTitle)}</div>
        <div style="color:${COLOR_META_TEXT};font-size:13.5px;font-weight:700;text-transform:uppercase;">${sanitizeExcelHtmlText(String(settings.name || "GIẢI GOLF DRAGON GOLF LINKS"))}</div>
        <div style="color:${COLOR_META_TEXT};font-size:12.5px;margin-top:2px;">${escapeHtml(metaLine)}</div>
        <div style="color:#475569;font-size:11px;margin-top:3px;">${escapeHtml(t.formatPrefix)}: ${escapeHtml(getFormatDisplayName(formatType, lang))} • ${escapeHtml(t.coursePrefix)}: ${escapeHtml(coursesText)}</div>
        ${secretHolesHeaderHtml}
        <div style="border-bottom:2px solid ${COLOR_HEADER_BG};margin:10px auto 0 auto;width:88%;"></div>
      </div>
      ${bodyBlocks.join("")}
    </div>
  `;

  const fileName = buildHtmlResultFilename(
    safeTournament,
    options,
    Date.now(),
    rawOverrides?.slug || ""
  );

  return {
    fragment,
    tsv: tsvLines.join("\n"),
    fileName,
    options,
    criteriaList
  };
}

export function buildHtmlResultFragment(tournament, evaluation = null, rawOverrides = {}) {
  return buildHtmlResultReport(tournament, evaluation, rawOverrides).fragment;
}

export function buildHtmlResultDocument(tournament, evaluation = null, rawOverrides = {}) {
  const built = buildHtmlResultReport(tournament, evaluation, rawOverrides);
  const title = escapeHtml(tournament?.settings?.name || "Dragon Golf Links Results");
  const htmlLang = built.options.lang === "en" ? "en" : "vi";
  return `<!DOCTYPE html>
<html lang="${htmlLang}" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${title}</title>
  <style>
    body { margin: 0; padding: 18px; background: #f8fafc; font-family: "Times New Roman", Georgia, serif; }
    @media print {
      body { background: #ffffff; padding: 0; }
      .dgl-html-report { border: none !important; max-width: none !important; padding: 8px 12px !important; }
    }
  </style>
</head>
<body>
  ${built.fragment}
</body>
</html>`;
}

export function downloadHtmlResultReport(tournament, evaluation = null, rawOverrides = {}) {
  const built = buildHtmlResultReport(tournament, evaluation, rawOverrides);
  const htmlDoc = buildHtmlResultDocument(tournament, evaluation, rawOverrides);
  if (typeof document !== "undefined" && typeof URL !== "undefined" && typeof Blob !== "undefined") {
    const blob = new Blob([`\uFEFF${htmlDoc}`], { type: "text/html;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = built.fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }
  return {
    ok: true,
    fileName: built.fileName,
    filename: built.fileName,
    options: built.options
  };
}
