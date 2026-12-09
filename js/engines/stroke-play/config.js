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
  { id: "double_par", label: "Double Par (Par 3 tối đa 6, Par 4 tối đa 8, Par 5 tối đa 10)" },
  { id: "net_double_bogey", label: "Net Double Bogey (Par + 2 + gậy chấp hố theo Stroke Index)" }
];

export const COUNTBACK_RULE_OPTIONS = [
  { id: "9_6_3_1", label: "Chuẩn 9 - 6 - 3 - 1 (9 hố sau → 6 hố cuối → 3 hố cuối → Hố cuối)" },
  { id: "18_to_1", label: "Từng hố ngược từ Hố 18 về Hố 1 (theo cụm sân)" }
];

export const COUNTBACK_SHOTGUN_OPTIONS = [
  { id: "course_card", label: "Mặc định 9 hố sau của cụm sân (AB → đường B, BC → đường C, CA → đường A)" },
  { id: "playing_order", label: "Theo 9/6/3/1 hố cuối thực tế của nhóm xuất phát" }
];

/**
 * Giá trị sentinel lưu trong trường số `hdc` khi Golfer để trống HDC (nhận diện tự tính System 36).
 * Tương thích hoàn toàn với Firestore/RTDB mà phân biệt tuyệt đối với HDC = 0.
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

export function getDefaultDivisions() {
  return [
    { id: "div_a", name: "A", minHdc: 0, maxHdc: 15, negCutLimit: -3 },
    { id: "div_b", name: "B", minHdc: 16, maxHdc: 24, negCutLimit: -3 },
    { id: "div_c", name: "C", minHdc: 25, maxHdc: 36, negCutLimit: -4 }
  ];
}

export function getDefaultPrizeConfig() {
  return {
    enableBestGross: true,
    enableBestNet: false,
    divisionPrizesCount: 3,
    preferLowerHdcOnTie: true,
    autoLockEnabled: true,
    autoLockDelaySeconds: 60
  };
}

export function resolvePreferLowerHdcOnTie(settings = {}) {
  const flag =
    settings?.preferLowerHdcOnTie !== undefined
      ? settings.preferLowerHdcOnTie
      : settings?.prizeConfig?.preferLowerHdcOnTie;
  return flag !== false;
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
