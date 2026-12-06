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
