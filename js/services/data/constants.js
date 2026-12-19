/**
 * Hằng số cấu hình, hàm tiện ích chung & factory khởi tạo giải đấu cho DataService.
 */

import { normalizeCourseComboId, normalizeActiveCourseCombos } from "../../config/courses.js";
import {
  MatchPlayEngine,
  DEFAULT_MATCH_HANDICAP_CONFIG,
  normalizeMatchHandicapConfig
} from "../../engines/match-play-engine.js";
import {
  StrokePlayEngine,
  getDefaultDivisions,
  getDefaultPrizeConfig,
  getDefaultGuestConfig,
  normalizeGuestConfig,
  normalizeManualPrizes,
  normalizeNegCutLimitValue,
  getDefaultTeamCompetitionConfig,
  normalizeTeamCompetitionConfig,
  resolvePreferLowerHdcOnTie,
  isStrokePlayFormat,
  isPeoriaFormat,
  getDefaultPeoriaConfigForFormat,
  normalizePeoriaConfig
} from "../../engines/stroke-play-engine.js";
import { normalizeResultStatus } from "../audit-service.js";
import { ERROR_CODES } from "../../utils/errors.js";

export const MAX_LOCAL_SNAPSHOTS = 15;
export const SERVER_BACKUP_INTERVAL_MS = 15 * 60 * 1000;
export const DEFAULT_PRIMARY_ENGINE = "pocketbase";

export const SYSTEM_CONFIG_COLLECTION = "system_config";
export const SYSTEM_ADMINS_COLLECTION = "system_admins";
export const TOURNAMENTS_INDEX_DOC_ID = "tournaments_index";
export const LOCAL_INDEX_STORAGE_KEY = "dragon_ls_tournaments_index_v1";
export const LOCAL_ADMIN_HASH_KEY = "dragon_ls_local_admin_hash_v2";
export const DEFAULT_ADMIN_EMAIL_DOMAIN = "dragon-livescore.local";
export const PIN_HASH_NAMESPACE = "dgl_pin_v2";

// Precomputed SHA-256 of "dgl_local_admin_v2:admin:8386" CHỈ dùng cho chế độ Demo Offline (Local Mode)
export const DEFAULT_LOCAL_DEMO_PASS = "8386";

export const ECO_ACTIVE_POLL_MS = 30 * 1000;
export const ECO_TV_POLL_MS = 20 * 1000;
export const ECO_SEMI_IDLE_POLL_MS = 75 * 1000;
export const ECO_DEEP_IDLE_PAUSE_MS = 8 * 60 * 1000;
export const PB_ECO_ACTIVE_POLL_MS = 8 * 1000;
export const PB_ECO_TV_POLL_MS = 5 * 1000;
export const PB_ECO_SEMI_IDLE_POLL_MS = 20 * 1000;
export const PB_ECO_DEEP_IDLE_POLL_MS = 30 * 1000;
export const PB_VISIBILITY_RESUME_GAP_MS = 3 * 1000;
export const CADDIE_REST_POLL_MS = 25 * 1000;
export const CADDIE_REST_IDLE_POLL_MS = 60 * 1000;
export const CADDIE_REST_DEEP_IDLE_PAUSE_MS = 15 * 60 * 1000;
export const VISIBILITY_RESUME_GAP_MS = 15 * 1000;
export const RTDB_HIDDEN_OFFLINE_MS = 45 * 1000;
export const REST_PRESENCE_EXPIRE_MS = 180 * 1000;
export const MANUAL_REFRESH_COOLDOWN_MS = 4 * 1000;
export const OFFLINE_QUEUE_RETRY_MS = 8 * 1000;

/**
 * Hằng số cấu hình mặc định tĩnh (loại bỏ việc cấp phát thừa 29 trận Match Play
 * của `createOfficialTournament()` trên mỗi lần gọi `normalizeTournament`).
 */
export const DEFAULT_TOURNAMENT_SETTINGS = Object.freeze({
  name: "GIẢI GOLF DRAGON GOLF LINKS",
  subtitle: "Dragon Golf Links • 27-Hole Championship Course",
  startDate: "",
  endDate: "",
  formatType: "stroke_net",
  courseCombo: "AB",
  activeCourseCombos: ["AB"],
  day1CourseCombo: "AB",
  day2CourseCombo: "BC",
  day3CourseCombo: "CA",
  multiDayMatchPlay: false,
  matchDaysCount: 1,
  matchHandicapRule: "up_headstart",
  matchHandicapConfig: { ...DEFAULT_MATCH_HANDICAP_CONFIG },
  maxScoreCap: "none",
  preferLowerHdcOnTie: true,
  preferLowerHdcOnTieDivision: true,
  preferLowerHdcOnTieBestNet: true,
  countbackRule: "9_6_3_1",
  countbackShotgunMode: "course_card",
  caddieScoringMode: "flight",
  autoLockEnabled: true,
  autoLockDelaySeconds: 60,
  sys36MaxHdc: 36,
  peoriaConfig: getDefaultPeoriaConfigForFormat("stroke_double_peoria"),
  teamAName: "ĐỘI A",
  teamAShort: "",
  captainA: "",
  teamAColor: "#ea580c",
  teamBName: "ĐỘI B",
  teamBShort: "",
  captainB: "",
  teamBColor: "#1e3a8a",
  tournamentLogoUrl: "",
  tournamentLogoUrls: [],
  teamALogoUrl: "",
  teamBLogoUrl: "",
  bannerUrl: "",
  bannerThumbUrl: "",
  bannerAspectRatio: 0,
  bannerDisplayMode: "auto",
  bannerMetaPosition: "corners",
  bannerOverlaySize: "standard",
  bannerHideDefaultHeader: true,
  bannerTvInterlude: true,
  marqueeEnabled: false,
  marqueeText: "",
  marqueeHoleInOne: false,
  clubs: [],
  guestConfig: getDefaultGuestConfig(),
  manualPrizes: {},
  noDivisions: false,
  noDivisionNegCutLimit: null,
  teamCompetition: getDefaultTeamCompetitionConfig(),
  hasAdminPin: true,
  showDay2Public: false,
  scoringLocked: false,
  resultStatus: "LIVE",
  resultStatusUpdatedAt: 0,
  resultStatusUpdatedBy: "",
  resultStatusReason: ""
});

export function sanitizeTournamentSlug(rawSlug) {
  const clean = String(rawSlug || "")
    .trim()
    .replace(/^\/+|\/+$/g, "")
    .toLowerCase();
  if (!clean || clean === "index.html") return "";
  return clean
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

export function formatDateRangeVN(startDate, endDate) {
  const fmtOne = (raw) => {
    const s = String(raw || "").trim();
    const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (m) return `${m[3]}/${m[2]}/${m[1]}`;
    return s;
  };
  const a = fmtOne(startDate);
  const b = fmtOne(endDate);
  if (a && b && a !== b) return `${a} - ${b}`;
  return a || b || "";
}

function extractIsoDateForPortal(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  const isoMatch = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
  const vnMatch = s.match(/(\d{2})\/(\d{2})\/(\d{4})/);
  if (vnMatch) return `${vnMatch[3]}-${vnMatch[2]}-${vnMatch[1]}`;
  return "";
}

export function classifyPortalTournamentStatus(item, todayIso = "") {
  const rawStatus = String(item?.status || item?.resultStatus || "").trim().toUpperCase();
  if (rawStatus === "ARCHIVED") return "ended";

  let today = extractIsoDateForPortal(todayIso);
  if (!today) {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    today = `${y}-${m}-${day}`;
  }

  const startIso =
    extractIsoDateForPortal(item?.startDate) ||
    extractIsoDateForPortal(item?.dateRangeText);
  if (startIso && today < startIso) {
    return "upcoming";
  }
  return "ongoing";
}

function buildOfficialMatch(day, matchNumber, format, pin, teamAPlayers, teamBPlayers, teeTime = "12:00", overrideStartingUp = null) {
  const calc = MatchPlayEngine.calculateStartingUp(format, teamAPlayers, teamBPlayers, "up_headstart");
  const startingUp =
    typeof overrideStartingUp === "number" && Number.isFinite(overrideStartingUp)
      ? MatchPlayEngine.roundHalf(overrideStartingUp)
      : calc.startingUp;
  return {
    id: `d${day}_m${String(matchNumber).padStart(2, "0")}`,
    order: day * 100 + matchNumber,
    day,
    matchNumber,
    format,
    pin: String(pin),
    teeTime,
    startHole: day === 2 ? 10 : 1,
    courseCombo: day === 2 ? "BC" : "AB",
    teamAPlayers,
    teamBPlayers,
    startingUp,
    locked: false,
    adminUnlockedOverride: false,
    finishedAt: null,
    holes: {}
  };
}

export function createOfficialTournament() {
  return {
    schemaVersion: 6,
    storageLayout: "sharded_v2",
    settings: {
      name: "ICT GOLF CLUB TEAM CUP 2026",
      subtitle: "Dragon Golf Links (Ngày 1: 28/11/2026 - Sân AB | Ngày 2: 29/11/2026 - Sân BC)",
      formatType: "match_up_cap",
      courseCombo: "AB",
      activeCourseCombos: ["AB", "BC"],
      day1CourseCombo: "AB",
      day2CourseCombo: "BC",
      day3CourseCombo: "CA",
      multiDayMatchPlay: true,
      matchDaysCount: 2,
      matchHandicapRule: "up_headstart",
      maxScoreCap: "double_par",
      countbackRule: "9_6_3_1",
      countbackShotgunMode: "course_card",
      caddieScoringMode: "flight",
      sys36MaxHdc: 36,
      divisions: getDefaultDivisions(),
      prizeConfig: getDefaultPrizeConfig(),
      teamAName: "ICT TIGER TEAM",
      teamAShort: "Tiger",
      captainA: "Mr. Nguyễn Xuân Hòa",
      teamAColor: "#ea580c",
      teamBName: "ICT LION TEAM",
      teamBShort: "Lion",
      captainB: "Mr. Trần Công Quỳnh Lân",
      teamBColor: "#1e3a8a",
      adminPin: "8386",
      hasAdminPin: true,
      showDay2Public: false,
      scoringLocked: false,
      resultStatus: "LIVE",
      resultStatusUpdatedAt: 0,
      resultStatusUpdatedBy: "",
      resultStatusReason: ""
    },
    matches: [
      buildOfficialMatch(1, 1, "4B", "101", [{ name: "Phạm Việt Thắng", hdc: 7 }, { name: "Nguyễn Tiến Sỹ", hdc: 8 }], [{ name: "Bùi Tất Đạt", hdc: 7 }, { name: "Nguyễn Thành Trung", hdc: 11 }], "12:00", -1),
      buildOfficialMatch(1, 2, "4B", "102", [{ name: "Nguyễn Thành Lâm", hdc: 8 }, { name: "Đặng Văn Nam", hdc: 10 }], [{ name: "Nguyễn Hưng Thanh", hdc: 10 }, { name: "Trần Tuấn Anh", hdc: 12 }], "12:00", -1),
      buildOfficialMatch(1, 3, "4B", "103", [{ name: "Trần Việt Phương", hdc: 11 }, { name: "Đoàn Anh Tuấn", hdc: 15 }], [{ name: "Nguyễn Thanh Sơn", hdc: 11 }, { name: "Đỗ Mạnh Tuân", hdc: 12 }], "12:00", +1),
      buildOfficialMatch(1, 4, "4B", "104", [{ name: "Đinh Sỹ Hùng", hdc: 14 }, { name: "Đặng Nguyễn Hoàng Nam", hdc: 17 }], [{ name: "Mai Tất Thắng", hdc: 16 }, { name: "Phùng Gia Tân", hdc: 16 }], "12:00", -0.5),
      buildOfficialMatch(1, 5, "4B", "105", [{ name: "Nguyễn Quốc Tuấn", hdc: 21 }, { name: "Vũ Đức Trung", hdc: 21 }], [{ name: "Nguyễn Thị Vân Anh", hdc: 20 }, { name: "Nguyễn Thế Triều", hdc: 22 }], "12:00", 0),
      buildOfficialMatch(1, 6, "4B", "106", [{ name: "Nguyễn Xuân Hòa", hdc: 25 }, { name: "Nguyễn Kim Hòa", hdc: 27 }], [{ name: "Khuất Thùy Linh", hdc: 27 }, { name: "Võ Thụy Cam Tuyền", hdc: 28 }], "12:00", -1),
      buildOfficialMatch(1, 7, "SM", "107", [{ name: "Nguyễn Tiến Thắng", hdc: 11 }], [{ name: "Nguyễn Đình Quản", hdc: 11 }], "12:00", 0),
      buildOfficialMatch(1, 8, "SM", "108", [{ name: "Tô Hải Châu", hdc: 13 }], [{ name: "Bùi Hồng Nhung", hdc: 14 }], "12:00", -0.5),
      buildOfficialMatch(1, 9, "SM", "109", [{ name: "Nguyễn Thị Quyên", hdc: 15 }], [{ name: "Nguyễn Việt Hà", hdc: 15 }], "12:00", 0),
      buildOfficialMatch(1, 10, "SM", "110", [{ name: "Hồ Lý Tuấn", hdc: 16 }], [{ name: "Vũ Lương Thiện", hdc: 15 }], "12:00", +0.5),
      buildOfficialMatch(1, 11, "SM", "111", [{ name: "Nguyễn Hải Sơn", hdc: 18 }], [{ name: "Nguyễn Trung Kiên", hdc: 17 }], "12:00", +0.5),
      buildOfficialMatch(1, 12, "SM", "112", [{ name: "Trần Ngọc Vinh", hdc: 18 }], [{ name: "Phạm Thế Hưng", hdc: 17 }], "12:00", +0.5),
      buildOfficialMatch(1, 13, "SM", "113", [{ name: "La Thu Huyền", hdc: 18 }], [{ name: "Đặng Vũ Toàn", hdc: 19 }], "12:00", -0.5),
      buildOfficialMatch(1, 14, "SM", "114", [{ name: "Nguyễn Quốc Thắng", hdc: 18 }], [{ name: "Phạm Quang Tuyến", hdc: 20 }], "12:00", -1),
      buildOfficialMatch(1, 16, "SM", "116", [{ name: "Lê Thanh Hải", hdc: 21 }], [{ name: "Phạm Thành Sơn", hdc: 22 }], "12:00", -0.5),
      buildOfficialMatch(1, 17, "SM", "117", [{ name: "Lê Xuân Hải", hdc: 22 }], [{ name: "Phạm Quốc Khánh", hdc: 30 }], "12:00", -3),
      buildOfficialMatch(2, 1, "4B", "201", [{ name: "Nguyễn Thành Lâm", hdc: 8 }, { name: "Trần Việt Phương", hdc: 11 }], [{ name: "Bùi Tất Đạt", hdc: 7 }, { name: "Nguyễn Thành Trung", hdc: 11 }], "06:30", +0.5),
      buildOfficialMatch(2, 2, "4B", "202", [{ name: "Nguyễn Tiến Sỹ", hdc: 8 }, { name: "Nguyễn Tiến Thắng", hdc: 11 }], [{ name: "Nguyễn Hưng Thanh", hdc: 10 }, { name: "Nguyễn Thanh Sơn", hdc: 11 }], "06:30", -0.5),
      buildOfficialMatch(2, 3, "4B", "203", [{ name: "Tô Hải Châu", hdc: 13 }, { name: "Đoàn Anh Tuấn", hdc: 15 }], [{ name: "Đỗ Mạnh Tuân", hdc: 12 }, { name: "Trần Thành Trung", hdc: 15 }], "06:30", +0.5),
      buildOfficialMatch(2, 4, "4B", "204", [{ name: "Nguyễn Mạnh Hùng (CM)", hdc: 12 }, { name: "Nguyễn Thị Quyên", hdc: 15 }], [{ name: "Trần Tuấn Anh", hdc: 12 }, { name: "Bùi Hồng Nhung", hdc: 14 }], "06:30", +0.5),
      buildOfficialMatch(2, 5, "4B", "205", [{ name: "Nguyễn Đức Bình", hdc: 16 }, { name: "Đặng Nguyễn Hoàng Nam", hdc: 17 }], [{ name: "Vũ Lương Thiện", hdc: 15 }, { name: "Nguyễn Anh Quốc", hdc: 18 }], "06:30", 0),
      buildOfficialMatch(2, 6, "4B", "206", [{ name: "La Thu Huyền", hdc: 18 }, { name: "Trần Ngọc Vinh", hdc: 18 }], [{ name: "Hoàng Quang Huy", hdc: 16 }, { name: "Nguyễn Ngọc Minh", hdc: 17 }], "06:30", +1),
      buildOfficialMatch(2, 7, "4B", "207", [{ name: "Nguyễn Hoàng Nguyên", hdc: 19 }, { name: "Phạm Văn Ngọc, Jimmy", hdc: 20 }], [{ name: "Phạm Thế Hưng", hdc: 17 }, { name: "Đặng Vũ Toàn", hdc: 19 }], "06:30", +1),
      buildOfficialMatch(2, 8, "SM", "208", [{ name: "Nguyễn Vĩnh Trường", hdc: 20 }], [{ name: "Phạm Quang Tuyến", hdc: 20 }], "06:30", 0),
      buildOfficialMatch(2, 9, "SM", "209", [{ name: "Vũ Đức Trung", hdc: 21 }], [{ name: "Nguyễn Thị Vân Anh", hdc: 20 }], "06:30", +0.5),
      buildOfficialMatch(2, 10, "SM", "210", [{ name: "Phạm Văn Nghị", hdc: 22 }], [{ name: "Phạm Thành Sơn", hdc: 22 }], "06:30", 0),
      buildOfficialMatch(2, 11, "SM", "211", [{ name: "Văn Anh Tuấn", hdc: 23 }], [{ name: "Nguyễn Thế Triều", hdc: 22 }], "06:30", +0.5),
      buildOfficialMatch(2, 12, "SM", "212", [{ name: "Nguyễn Xuân Hòa", hdc: 25 }], [{ name: "Khuất Thùy Linh", hdc: 27 }], "06:30", -1),
      buildOfficialMatch(2, 13, "SM", "213", [{ name: "Đào Phương Vân", hdc: 32 }], [{ name: "Võ Thụy Cam Tuyền", hdc: 28 }], "06:30", +2)
    ],
    flights: [],
    updatedAt: Date.now()
  };
}

export function createBlankTournament(customSettings = {}) {
  const activeCourseCombos = normalizeActiveCourseCombos(
    customSettings.activeCourseCombos,
    customSettings.courseCombo || "AB"
  );
  const courseCombo = normalizeCourseComboId(customSettings.courseCombo || activeCourseCombos[0], activeCourseCombos[0]);
  const formatType = customSettings.formatType || "stroke_net";
  const matchDaysCount = Math.min(
    3,
    Math.max(1, Number(customSettings.matchDaysCount) || (customSettings.multiDayMatchPlay ? 2 : 1))
  );
  const multiDayMatchPlay = matchDaysCount >= 2;
  const matchHandicapRule =
    formatType === "match_scratch"
      ? "scratch"
      : customSettings.matchHandicapRule || "up_headstart";

  const startDate = String(customSettings.startDate || "").trim();
  const endDate = String(customSettings.endDate || "").trim();
  const dateText = formatDateRangeVN(startDate, endDate);
  const defaultSubtitle = dateText ? `Dragon Golf Links • ${dateText}` : "Dragon Golf Links";
  const randomDefaultAdminPin = String(Math.floor(100000 + Math.random() * 900000));

  return {
    schemaVersion: 6,
    storageLayout: "sharded_v2",
    settings: {
      name: String(customSettings.name || "").trim() || "GIẢI GOLF MỚI",
      subtitle: String(customSettings.subtitle || "").trim() || defaultSubtitle,
      startDate,
      endDate,
      adminPin: String(customSettings.adminPin || "").trim() || randomDefaultAdminPin,
      hasAdminPin: true,
      formatType,
      courseCombo,
      activeCourseCombos,
      day1CourseCombo: normalizeCourseComboId(customSettings.day1CourseCombo || courseCombo, courseCombo),
      day2CourseCombo: normalizeCourseComboId(customSettings.day2CourseCombo || "BC", "BC"),
      day3CourseCombo: normalizeCourseComboId(customSettings.day3CourseCombo || "CA", "CA"),
      multiDayMatchPlay,
      matchDaysCount,
      matchHandicapRule,
      matchHandicapConfig: normalizeMatchHandicapConfig(customSettings.matchHandicapConfig),
      maxScoreCap: customSettings.maxScoreCap || (isPeoriaFormat(formatType) ? "peoria_nsi" : "none"),
      preferLowerHdcOnTie: resolvePreferLowerHdcOnTie(customSettings, "division"),
      preferLowerHdcOnTieDivision: resolvePreferLowerHdcOnTie(customSettings, "division"),
      preferLowerHdcOnTieBestNet: resolvePreferLowerHdcOnTie(customSettings, "best_net"),
      countbackRule: customSettings.countbackRule || "9_6_3_1",
      countbackShotgunMode: customSettings.countbackShotgunMode || "course_card",
      caddieScoringMode: customSettings.caddieScoringMode === "single_player" ? "single_player" : "flight",
      autoLockEnabled: customSettings.autoLockEnabled !== false,
      autoLockDelaySeconds:
        customSettings.autoLockDelaySeconds !== undefined ? Number(customSettings.autoLockDelaySeconds) : 60,
      sys36MaxHdc: Math.max(0, Number(customSettings.sys36MaxHdc) || 36),
      peoriaConfig: normalizePeoriaConfig(customSettings.peoriaConfig, formatType),
      divisions: StrokePlayEngine.normalizeDivisions(customSettings.divisions),
      noDivisions: Boolean(customSettings.noDivisions === true),
      noDivisionNegCutLimit: normalizeNegCutLimitValue(customSettings.noDivisionNegCutLimit),
      prizeConfig: {
        ...getDefaultPrizeConfig(),
        ...(customSettings.prizeConfig || {}),
        preferLowerHdcOnTie: resolvePreferLowerHdcOnTie(customSettings, "division"),
        preferLowerHdcOnTieDivision: resolvePreferLowerHdcOnTie(customSettings, "division"),
        preferLowerHdcOnTieBestNet: resolvePreferLowerHdcOnTie(customSettings, "best_net")
      },
      guestConfig: normalizeGuestConfig(customSettings.guestConfig),
      manualPrizes: normalizeManualPrizes(customSettings.manualPrizes),
      teamCompetition: normalizeTeamCompetitionConfig(customSettings.teamCompetition),
      teamAName: String(customSettings.teamAName || "").trim() || "ĐỘI A",
      teamAShort: String(customSettings.teamAShort || "").trim(),
      captainA: String(customSettings.captainA || "").trim(),
      teamAColor: customSettings.teamAColor || "#ea580c",
      teamBName: String(customSettings.teamBName || "").trim() || "ĐỘI B",
      teamBShort: String(customSettings.teamBShort || "").trim(),
      captainB: String(customSettings.captainB || "").trim(),
      teamBColor: customSettings.teamBColor || "#1e3a8a",
      showDay2Public: Boolean(multiDayMatchPlay ? customSettings.showDay2Public : false),
      scoringLocked: false,
      resultStatus: normalizeResultStatus(customSettings.resultStatus, "LIVE"),
      resultStatusUpdatedAt: Number(customSettings.resultStatusUpdatedAt) || 0,
      resultStatusUpdatedBy: String(customSettings.resultStatusUpdatedBy || ""),
      resultStatusReason: String(customSettings.resultStatusReason || "")
    },
    matches: [],
    flights: [],
    updatedAt: Date.now()
  };
}

export function hasValidTournamentPayload(raw) {
  return Boolean(
    raw &&
      typeof raw === "object" &&
      (raw.settings || raw.matches || raw.flights || raw.schemaVersion || raw.storageLayout)
  );
}

export function isTransientNetworkError(err) {
  const code = String(err?.code || "").toLowerCase();
  const stdCode = String(err?.standardCode || "").toUpperCase();
  const msg = String(err?.message || "").toLowerCase();
  if (
    stdCode === ERROR_CODES.PERMISSION_DENIED ||
    stdCode === ERROR_CODES.LOCKED ||
    stdCode === ERROR_CODES.RESULT_OFFICIAL_LOCKED ||
    stdCode === ERROR_CODES.TOURNAMENT_ARCHIVED ||
    stdCode === ERROR_CODES.TOURNAMENT_DRAFT ||
    stdCode === ERROR_CODES.VALIDATION ||
    stdCode === ERROR_CODES.QUOTA_EXCEEDED ||
    stdCode === ERROR_CODES.STORAGE_QUOTA ||
    stdCode === ERROR_CODES.SAFETY_BLOCK ||
    code.includes("permission-denied") ||
    code.includes("permission_denied") ||
    code.includes("match_locked") ||
    code.includes("unauthenticated") ||
    code.includes("audit_reason_required") ||
    code.includes("result_official_locked") ||
    code.includes("tournament_archived") ||
    code.includes("tournament_draft") ||
    code.includes("failed-precondition")
  ) {
    return false;
  }
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true;
  return (
    stdCode === ERROR_CODES.OFFLINE ||
    stdCode === ERROR_CODES.TIMEOUT ||
    code.includes("unavailable") ||
    code.includes("deadline-exceeded") ||
    code.includes("aborted") ||
    code.includes("network") ||
    msg.includes("network") ||
    msg.includes("failed to fetch") ||
    msg.includes("offline") ||
    msg.includes("disconnected") ||
    msg.includes("timeout")
  );
}
