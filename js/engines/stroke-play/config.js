/**
 * Hằng số thể thức, cấu hình trần điểm, luật Countback & helper mặc định của Stroke Play.
 */

export const TOURNAMENT_FORMATS = [
  {
    id: "stroke_net",
    mode: "stroke",
    label: "Đấu Gậy (Stroke Play) — Net Score (Theo HDC)",
    shortLabel: "Stroke Play • Net HDC"
  },
  {
    id: "stroke_sys36",
    mode: "stroke",
    label: "Đấu Gậy (Stroke Play) — System 36",
    shortLabel: "Stroke Play • System 36"
  },
  {
    id: "stroke_stableford",
    mode: "stroke",
    label: "Đấu Gậy (Stroke Play) — Stableford",
    shortLabel: "Stroke Play • Stableford"
  },
  {
    id: "stroke_peoria",
    mode: "stroke",
    label: "Đấu Gậy (Stroke Play) — Peoria (6 hố ẩn • Không Live)",
    shortLabel: "Stroke Play • Peoria"
  },
  {
    id: "stroke_double_peoria",
    mode: "stroke",
    label: "Đấu Gậy (Stroke Play) — Double Peoria (12 hố ẩn • Không Live)",
    shortLabel: "Stroke Play • Double Peoria"
  },
  {
    id: "stroke_modified_peoria",
    mode: "stroke",
    label: "Đấu Gậy (Stroke Play) — Modified Peoria (Tùy biến • Không Live)",
    shortLabel: "Stroke Play • Modified Peoria"
  },
  {
    id: "match_up_cap",
    mode: "matchplay",
    label: "Đối Kháng (Match Play) — Chấp UP đầu trận",
    shortLabel: "Match Play • Chấp UP"
  },
  {
    id: "match_scratch",
    mode: "matchplay",
    label: "Đối Kháng (Match Play) — Không chấp (Scratch / 0 UP)",
    shortLabel: "Match Play • Scratch"
  }
];

export const MAX_SCORE_CAP_OPTIONS = [
  { id: "none", label: "Không giới hạn (Tính gậy thực tế)" },
  {
    id: "peoria_nsi",
    label: "Peoria chuẩn NSI (Par 3 tối đa 6/+3, Par 4 tối đa 7/+3, Par 5 tối đa 9/+4)"
  },
  { id: "triple_bogey", label: "Triple Bogey (+3 — Par 3 tối đa 6, Par 4 tối đa 7, Par 5 tối đa 8)" },
  { id: "double_par", label: "Double Par (Par 3 tối đa 6, Par 4 tối đa 8, Par 5 tối đa 10)" },
  { id: "quadruple_bogey", label: "Quadruple Bogey (+4 — Par 3 tối đa 7, Par 4 tối đa 8, Par 5 tối đa 9)" },
  { id: "net_double_bogey", label: "Net Double Bogey (Par + 2 + gậy chấp hố theo Stroke Index)" }
];

export const COUNTBACK_RULE_OPTIONS = [
  { id: "9_6_3_1", label: "Chuẩn 9 - 6 - 3 - 1 (9 hố → 6 hố cuối → 3 hố cuối → Hố cuối)" },
  { id: "18_to_1", label: "Từng hố ngược từ Hố 18 về Hố 1 (theo đường xét Countback)" }
];

export const COUNTBACK_SHOTGUN_OPTIONS = [
  { id: "course_card", label: "9 hố đường sau của cụm sân (AB → đường B, BC → đường C, CA → đường A)" },
  { id: "front_nine", label: "9 hố đường đầu của cụm sân (AB → đường A, BC → đường B, CA → đường C)" },
  { id: "playing_order", label: "Theo 9/6/3/1 hố cuối thực tế của nhóm xuất phát" }
];

/**
 * Giá trị sentinel lưu trong trường số `hdc` khi Golfer để trống HDC (nhận diện tự tính System 36).
 * Tương thích hoàn toàn với PocketBase/RTDB mà phân biệt tuyệt đối với HDC = 0.
 */
export const AUTO_SYS36_HDC_SENTINEL = -999;

export function isAutoSys36Hdc(rawHdc, useSystem36Flag = false) {
  if (useSystem36Flag === true) return true;
  if (rawHdc === null || rawHdc === undefined) return true;
  const s = String(rawHdc).trim();
  if (s === "") return true;
  const upper = s.toUpperCase();
  if (upper === "SYS36" || upper === "S36" || upper === "SYSTEM36" || upper === "AUTO") return true;
  const n = Number(s.replace(",", "."));
  if (Number.isFinite(n) && n <= -900) return true;
  return false;
}

export function isStrokePlayFormat(formatType) {
  return String(formatType || "").startsWith("stroke_");
}

export const NO_DIVISION_ID = "div_all";

export function normalizeNegCutLimitValue(raw) {
  if (raw === null || raw === undefined || raw === "" || raw === "none") return null;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return null;
  if (parsed === 0) return 0;
  return -Math.abs(Math.round(parsed));
}

export function getNoDivisionFallback(settings = {}) {
  return {
    id: NO_DIVISION_ID,
    name: "Toàn giải",
    minHdc: -10,
    maxHdc: 54,
    negCutLimit: normalizeNegCutLimitValue(settings?.noDivisionNegCutLimit),
    isNoDivision: true
  };
}

export function getDefaultDivisions() {
  return [
    { id: "div_a", name: "A", minHdc: 0, maxHdc: 15, negCutLimit: null },
    { id: "div_b", name: "B", minHdc: 16, maxHdc: 24, negCutLimit: null },
    { id: "div_c", name: "C", minHdc: 25, maxHdc: 36, negCutLimit: null }
  ];
}

export function getDefaultPrizeConfig() {
  return {
    enableBestGross: true,
    enableBestNet: false,
    divisionPrizesCount: 3,
    preferLowerHdcOnTie: true,
    preferLowerHdcOnTieDivision: true,
    preferLowerHdcOnTieBestNet: true,
    autoLockEnabled: true,
    autoLockDelaySeconds: 60
  };
}

export function resolvePreferLowerHdcOnTie(settings = {}, scope = "division") {
  const scopeKey = String(scope || "division").toLowerCase();
  if (scopeKey === "gross") return false;

  const legacyFlag =
    settings?.preferLowerHdcOnTie !== undefined
      ? settings.preferLowerHdcOnTie
      : settings?.prizeConfig?.preferLowerHdcOnTie;
  const legacyDefault = legacyFlag !== false;

  if (scopeKey === "best_net" || scopeKey === "raw_net" || scopeKey === "best_stableford") {
    const bestNetFlag =
      settings?.preferLowerHdcOnTieBestNet !== undefined
        ? settings.preferLowerHdcOnTieBestNet
        : settings?.prizeConfig?.preferLowerHdcOnTieBestNet;
    return bestNetFlag !== undefined ? Boolean(bestNetFlag) : legacyDefault;
  }

  const divisionFlag =
    settings?.preferLowerHdcOnTieDivision !== undefined
      ? settings.preferLowerHdcOnTieDivision
      : settings?.prizeConfig?.preferLowerHdcOnTieDivision;
  return divisionFlag !== undefined ? Boolean(divisionFlag) : legacyDefault;
}

export function getDefaultGuestConfig() {
  return {
    enabled: false,
    mode: "limited_prizes",
    allowBestGross: false,
    allowBestNet: false,
    allowDivisionFirst: false,
    allowDivisionSecond: true,
    allowDivisionThird: true,
    allowedDivisionIds: []
  };
}

export function normalizeGuestConfig(raw) {
  const defaults = getDefaultGuestConfig();
  if (!raw || typeof raw !== "object") {
    return { ...defaults, allowedDivisionIds: [] };
  }
  const mode = raw.mode === "exclude_all" ? "exclude_all" : "limited_prizes";
  const rawAllowedDivs = Array.isArray(raw.allowedDivisionIds)
    ? raw.allowedDivisionIds
    : raw.allowedDivisionIds && typeof raw.allowedDivisionIds === "object"
      ? Object.keys(raw.allowedDivisionIds)
          .sort((a, b) => Number(a) - Number(b))
          .map((k) => raw.allowedDivisionIds[k])
      : [];
  const seen = new Set();
  const allowedDivisionIds = [];
  rawAllowedDivs.forEach((id) => {
    const clean = String(id == null ? "" : id).trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    allowedDivisionIds.push(clean);
  });

  return {
    enabled: Boolean(raw.enabled === true),
    mode,
    allowBestGross: Boolean(raw.allowBestGross === true),
    allowBestNet: Boolean(raw.allowBestNet === true),
    allowDivisionFirst: Boolean(raw.allowDivisionFirst === true),
    allowDivisionSecond:
      raw.allowDivisionSecond !== undefined ? Boolean(raw.allowDivisionSecond) : defaults.allowDivisionSecond,
    allowDivisionThird:
      raw.allowDivisionThird !== undefined ? Boolean(raw.allowDivisionThird) : defaults.allowDivisionThird,
    allowedDivisionIds
  };
}

export function isGuestClubTag(rawClub) {
  const norm = normalizeSearchKey(rawClub);
  if (!norm) return false;
  return (
    norm === "km" ||
    norm === "k.m" ||
    norm === "khach moi" ||
    norm === "khachmoi" ||
    norm === "guest"
  );
}

export function isGuestGolfer(player) {
  if (!player || typeof player !== "object") return false;
  return isGuestClubTag(player.club);
}

export function isGuestAutoExcluded(guestConfig, prizeConfig = {}) {
  const cfg = normalizeGuestConfig(guestConfig);
  if (!cfg.enabled) return false;
  if (cfg.mode === "exclude_all") return true;
  const allowGross = Boolean(cfg.allowBestGross) && prizeConfig?.enableBestGross !== false;
  const allowNet = Boolean(cfg.allowBestNet) && prizeConfig?.enableBestNet !== false;
  const allowDiv1 = Boolean(cfg.allowDivisionFirst);
  const allowDiv2 = Boolean(cfg.allowDivisionSecond);
  const allowDiv3 = Boolean(cfg.allowDivisionThird) && Number(prizeConfig?.divisionPrizesCount) !== 2;
  return !(allowGross || allowNet || allowDiv1 || allowDiv2 || allowDiv3);
}

export function isPlayerEffectivelyExcluded(player, settings = {}) {
  if (!player || typeof player !== "object") return false;
  if (player.excluded === true) return true;
  return isGuestGolfer(player) && isGuestAutoExcluded(settings?.guestConfig, settings?.prizeConfig);
}

export function canGolferWinPrize(golfer, prizeTarget = {}, guestConfig = null) {
  const cfg = normalizeGuestConfig(guestConfig);
  if (!cfg.enabled) return true;
  const isGuest = Boolean(golfer?.isGuest || isGuestGolfer(golfer));
  if (!isGuest) return true;
  if (cfg.mode === "exclude_all") return false;

  const type = String(prizeTarget?.type || "").toLowerCase();
  if (type === "best_gross") return Boolean(cfg.allowBestGross);
  if (type === "best_net") return Boolean(cfg.allowBestNet);
  if (type === "division") {
    const divId = String(prizeTarget?.divisionId || "").trim();
    const isNoDiv = Boolean(prizeTarget?.isNoDivision || divId === NO_DIVISION_ID);
    if (!isNoDiv && cfg.allowedDivisionIds.length > 0 && divId && !cfg.allowedDivisionIds.includes(divId)) {
      return false;
    }
    const slot = Number(prizeTarget?.slot) || 0;
    if (slot === 1) return Boolean(cfg.allowDivisionFirst);
    if (slot === 2) return Boolean(cfg.allowDivisionSecond);
    if (slot === 3) return Boolean(cfg.allowDivisionThird);
  }
  return false;
}

export function normalizeSearchKey(str) {
  return String(str == null ? "" : str)
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/\s+/g, " ");
}

export function getDefaultTeamDivisions() {
  return [
    { code: "A", name: "Bảng A", minHdc: 0, maxHdc: 14 },
    { code: "B", name: "Bảng B", minHdc: 15, maxHdc: 20 },
    { code: "C", name: "Bảng C", minHdc: 21, maxHdc: 26 }
  ];
}

export function getDefaultTeamCompetitionConfig() {
  return {
    enabled: false,
    title: "Giải Đồng Đội",
    scoringFormat: "best_n_per_division_net",
    rosterSizePerDivision: 4,
    countBestPerDivision: 3,
    applyNegativeNetCut: false,
    capHdcToDivisionMax: true,
    tieBreaker: "total_hdc_then_draw",
    divisions: getDefaultTeamDivisions(),
    participatingClubs: []
  };
}

export function normalizeTeamCompetitionConfig(raw) {
  const defaults = getDefaultTeamCompetitionConfig();
  if (!raw || typeof raw !== "object") {
    return defaults;
  }

  const rawDivs = Array.isArray(raw.divisions)
    ? raw.divisions.filter(Boolean)
    : raw.divisions && typeof raw.divisions === "object"
      ? Object.keys(raw.divisions)
          .sort((a, b) => Number(a) - Number(b))
          .map((k) => raw.divisions[k])
          .filter(Boolean)
      : [];

  const seenCodes = new Set();
  const divisions = (rawDivs.length > 0 ? rawDivs : defaults.divisions).map((d, idx) => {
    const fallbackCode = String.fromCharCode(65 + idx);
    let code = String(d?.code || d?.name || fallbackCode)
      .trim()
      .toUpperCase()
      .replace(/^(?:BẢNG|BANG|DIV|DIVISION)\s+/i, "")
      .replace(/[^A-Z0-9_-]/g, "")
      .slice(0, 12);
    if (!code) code = fallbackCode;
    while (seenCodes.has(code)) {
      code = `${code}${idx + 1}`;
    }
    seenCodes.add(code);

    const rawName = String(d?.name || `Bảng ${code}`).trim().slice(0, 32);
    const name = rawName || `Bảng ${code}`;
    const minVal = Number.isFinite(Number(d?.minHdc)) ? Math.round(Number(d.minHdc)) : 0;
    const maxVal = Number.isFinite(Number(d?.maxHdc)) ? Math.round(Number(d.maxHdc)) : 36;
    return {
      code,
      name,
      minHdc: Math.min(minVal, maxVal),
      maxHdc: Math.max(minVal, maxVal)
    };
  });

  const rosterRaw = Math.round(Number(raw.rosterSizePerDivision));
  const rosterSizePerDivision =
    Number.isFinite(rosterRaw) && rosterRaw >= 1 && rosterRaw <= 20
      ? rosterRaw
      : defaults.rosterSizePerDivision;

  const countRaw = Math.round(Number(raw.countBestPerDivision));
  const countBestPerDivision =
    Number.isFinite(countRaw) && countRaw >= 1
      ? Math.min(rosterSizePerDivision, countRaw)
      : Math.min(rosterSizePerDivision, defaults.countBestPerDivision);

  const rawClubs = Array.isArray(raw.participatingClubs)
    ? raw.participatingClubs
    : raw.participatingClubs && typeof raw.participatingClubs === "object"
      ? Object.keys(raw.participatingClubs)
          .sort((a, b) => Number(a) - Number(b))
          .map((k) => raw.participatingClubs[k])
      : [];

  const seenClubKeys = new Set();
  const participatingClubs = [];
  rawClubs.forEach((c) => {
    const clean = String(c == null ? "" : c).trim().slice(0, 80);
    const key = normalizeSearchKey(clean);
    if (!clean || !key || seenClubKeys.has(key)) return;
    seenClubKeys.add(key);
    participatingClubs.push(clean);
  });

  const cleanTitle = String(raw.title || defaults.title).trim().slice(0, 60) || defaults.title;

  return {
    enabled: Boolean(raw.enabled === true),
    title: cleanTitle,
    scoringFormat: "best_n_per_division_net",
    rosterSizePerDivision,
    countBestPerDivision,
    applyNegativeNetCut: Boolean(raw.applyNegativeNetCut === true),
    capHdcToDivisionMax: raw.capHdcToDivisionMax !== false,
    tieBreaker: "total_hdc_then_draw",
    divisions,
    participatingClubs
  };
}

/**
 * Chuẩn hóa mã bảng đồng đội lưu trên từng Golfer (`""` = không đánh đồng đội, `"A"|"B"|"C"|...`).
 * Nếu `allowAutoToken = true` (dùng khi nhập Excel), các ký hiệu `X / 1 / Có / Yes / Auto` trả về `"AUTO"`.
 */
export function normalizeTeamDivisionCode(raw, divisions = null, { allowAutoToken = false } = {}) {
  const str = String(raw == null ? "" : raw).trim();
  if (!str) return "";
  const norm = normalizeSearchKey(str);
  if (
    !norm ||
    norm === "0" ||
    norm === "-" ||
    norm === "khong" ||
    norm === "ko" ||
    norm === "k" ||
    norm === "no" ||
    norm === "none" ||
    norm === "false" ||
    norm === "du bi" ||
    norm === "dubi" ||
    norm === "reserve" ||
    norm === "khach moi" ||
    norm === "guest"
  ) {
    return "";
  }

  if (
    allowAutoToken &&
    (norm === "x" ||
      norm === "1" ||
      norm === "co" ||
      norm === "yes" ||
      norm === "true" ||
      norm === "auto" ||
      norm === "tu dong" ||
      norm === "doi" ||
      norm === "dong doi" ||
      norm === "chinh thuc")
  ) {
    return "AUTO";
  }

  const stripped = norm
    .replace(/^(?:dong doi|team|doi|dd)\s*[-:·•]?\s*/i, "")
    .replace(/^(?:bang|division|div)\s*/i, "")
    .trim();

  if (Array.isArray(divisions) && divisions.length > 0) {
    const matched = divisions.find((d) => {
      const codeKey = normalizeSearchKey(d?.code);
      const nameKey = normalizeSearchKey(d?.name);
      const nameShort = nameKey.replace(/^(?:bang|division|div)\s*/i, "").trim();
      return (
        norm === codeKey ||
        norm === nameKey ||
        stripped === codeKey ||
        stripped === nameShort
      );
    });
    if (matched) return String(matched.code).toUpperCase();
  }

  const token = stripped.toUpperCase().replace(/[^A-Z0-9_-]/g, "").slice(0, 12);
  return token;
}

export const MANUAL_PRIZE_CODE_REGEX = /^(BEST_GROSS|BEST_NET|DIV_.+_[123])$/;

/**
 * Chuẩn hóa bản đồ chỉ định người đạt giải thủ công của BTC (`settings.manualPrizes`).
 */
export function normalizeManualPrizes(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out = {};
  for (const key of Object.keys(raw).sort()) {
    const cleanCode = String(key || "").trim();
    if (!MANUAL_PRIZE_CODE_REGEX.test(cleanCode)) continue;
    const item = raw[key];
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const golferId = String(item.golferId || "").trim();
    const reason = String(item.reason == null ? "" : item.reason).trim().slice(0, 400);
    if (!golferId || !reason) continue;
    const rawTs = Number(item.updatedAt);
    const updatedAt = Number.isFinite(rawTs) && rawTs >= 0 ? Math.round(rawTs) : 0;
    const updatedBy = String(item.updatedBy || "").trim().slice(0, 120);
    out[cleanCode] = {
      golferId,
      reason,
      updatedAt,
      updatedBy
    };
  }
  return out;
}
