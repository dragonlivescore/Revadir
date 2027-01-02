/**
 * ============================================================================
 * UPLOAD DANH SÁCH GOLFER THÔNG MINH (NHẬN DIỆN CỘT & Ô MERGE)
 * ============================================================================
 * Đọc thẳng file danh sách gốc của BTC (`.xlsx`, `.xls`, `.csv`) mà không cần copy sang file mẫu:
 * - Quét toàn bộ sheet, chấm điểm tìm dòng tiêu đề trong 35 dòng đầu (hỗ trợ header gộp 2 dòng).
 * - Bộ từ điển từ khóa tiếng Việt/Anh nhận diện cột (bỏ dấu, chữ thường, nén khoảng trắng).
 * - Giải nén `ws["!merges"]` cho các cột cấp Nhóm (Fly, Hố, Giờ Tee, Cụm sân, PIN) + `ffill` cột Fly.
 * - Hố Shotgun `10A/10B`, tiền tố đường sân `A1..C9`, lọc dòng rác / tiêu đề lặp / dòng tổng kết.
 * - HDC trống → System 36, `Bảng = KM` → Khách mời.
 * Kết quả cuối cùng được chuẩn hóa thành lưới cột chuẩn rồi đi qua đúng pipeline kiểm tra
 * `_parseStrokeRosterSheet` / `_parseMatchRosterSheet` hiện có (giữ nguyên 100% quy tắc nghiệp vụ).
 */

import { parseCourseComboInput } from "../../config/courses.js";
import { StrokePlayEngine, isStrokePlayFormat, isGuestClubTag } from "../../engines/stroke-play-engine.js";
import { ERROR_CODES } from "../../utils/errors.js";
import {
  MAX_UPLOAD_BYTES,
  MAX_UPLOAD_ROWS,
  ensureSheetJsLoaded,
  normalizeHeaderText,
  normalizeTeeTimeCell,
  parseCsvText
} from "./schema.js";

export const SMART_HEADER_SCAN_ROWS = 35;
export const SMART_DEFAULT_GROUP_SIZE = 4;
export const SMART_GROUP_SIZE_OPTIONS = Object.freeze([3, 4]);

/** Danh sách trường dữ liệu hiển thị trên Modal ánh xạ cột (theo thứ tự hiển thị). */
export const SMART_ROSTER_FIELDS = Object.freeze([
  { key: "name", label: "Họ tên khách", required: true },
  { key: "namePrefix", label: "Họ (ghép trước Tên)" },
  { key: "flight", label: "Flight / Nhóm" },
  { key: "startHole", label: "Hố xuất phát" },
  { key: "vga", label: "Mã VGA" },
  { key: "hdc", label: "HDC" },
  { key: "division", label: "Bảng đấu" },
  { key: "club", label: "CLB / Đội" },
  { key: "tee", label: "Giờ Tee" },
  { key: "course", label: "Cụm sân" },
  { key: "pin", label: "Mã PIN nhóm" },
  { key: "teamDivision", label: "Bảng Đồng Đội" }
]);

const SMART_FIELD_KEYS = SMART_ROSTER_FIELDS.map((f) => f.key);
const GROUP_LEVEL_FIELDS = ["flight", "startHole", "tee", "course", "pin"];
const IGNORED_SHEET_KEYS = ["huong dan", "dgl manifest", "manifest", "instruction", "readme"];
const MAX_MERGE_AREA = 5000;

/**
 * Bộ từ điển nhận diện cột. `exact` = toàn bộ tiêu đề trùng khớp (3 điểm), `phrases` = cụm từ
 * nằm trọn trong tiêu đề theo ranh giới từ (2 điểm), `exclude` = cụm từ loại trừ (0 điểm).
 */
const FIELD_RULES = {
  teamDivision: {
    exact: ["dong doi", "bang dd", "bang dong doi", "doi hinh", "team div", "team group", "team roster"],
    phrases: ["dong doi", "bang dd", "doi hinh", "team div", "team group", "team roster"],
    exclude: []
  },
  name: {
    priorityExact: [
      "ho va ten",
      "ho ten",
      "ho va ten golfer",
      "ho va ten khach",
      "ho va ten vdv",
      "ten golfer",
      "ten khach hang",
      "player name",
      "golfer name",
      "full name",
      "fullname"
    ],
    priorityPhrases: [
      "ho va ten",
      "ho ten",
      "ten golfer",
      "ten vdv",
      "ten nguoi choi",
      "ten van dong vien",
      "player name",
      "golfer name",
      "full name"
    ],
    exact: [
      "ten khach",
      "ten vdv",
      "ten nguoi choi",
      "player",
      "golfer",
      "khach hang",
      "vdv",
      "name",
      "ten"
    ],
    phrases: [
      "ten khach",
      "fullname",
      "khach hang ten",
      "golfer ten"
    ],
    exclude: [
      "ten doi",
      "ten clb",
      "ten giai",
      "ten san",
      "ten bang",
      "ten khach san",
      "khach san",
      "caddie",
      "caddy",
      "doi a",
      "doi b",
      "team a",
      "team b"
    ]
  },
  vga: {
    exact: ["vga", "ma vga", "so vga", "vga id", "vga code", "vga no", "id vga", "ghin", "handicap id", "ma so vga"],
    phrases: ["vga", "ghin", "handicap id"],
    exclude: []
  },
  hdc: {
    priorityExact: [
      "hdc san",
      "handicap san",
      "course hdc",
      "course handicap",
      "chdc",
      "playing hdc",
      "playing handicap",
      "hdc thi dau"
    ],
    priorityPhrases: ["hdc san", "handicap san", "course hdc", "course handicap", "playing hdc", "playing handicap"],
    exact: ["hdc", "handicap", "hcp", "diem chap", "chap"],
    phrases: ["hdc", "handicap", "hcp", "diem chap"],
    fallbackExact: ["hdc index", "handicap index", "hcp index", "vga index", "chi so hdc"],
    weakExact: ["index"],
    exclude: ["vga", "handicap id", "hdc a", "hdc b", "doi a", "doi b"]
  },
  flight: {
    exact: [
      "flight",
      "fly",
      "fl",
      "flt",
      "group",
      "nhom",
      "nhom dau",
      "so fly",
      "so flight",
      "flight no",
      "fly no",
      "so nhom",
      "stt fly",
      "stt flight",
      "fly so"
    ],
    phrases: ["flight", "fly", "nhom dau", "group"],
    exclude: ["ma nhom", "bang", "pin", "id", "team group"]
  },
  pin: {
    exact: ["ma pin", "pin", "pin caddie", "ma nhom", "pin nhom", "ma pin nhom", "pin flight"],
    phrases: ["pin"],
    exclude: ["nhap diem"]
  },
  startHole: {
    exact: [
      "ho",
      "ho xp",
      "ho xuat phat",
      "xuat phat",
      "hole",
      "hole no",
      "start hole",
      "starting hole",
      "start",
      "tee hole",
      "ho bat dau",
      "ho so"
    ],
    phrases: ["ho xuat phat", "xuat phat", "start hole", "starting hole", "tee hole", "hole"],
    exclude: ["gio", "time"]
  },
  tee: {
    exact: [
      "tee time",
      "teetime",
      "gio",
      "gio tee",
      "gio xp",
      "gio xuat phat",
      "start time",
      "time",
      "tee off",
      "gio danh",
      "gio khoi tranh"
    ],
    phrases: ["tee time", "gio tee", "gio xuat phat", "gio xp", "start time", "tee off"],
    exclude: []
  },
  course: {
    exact: ["cum san", "san", "san dau", "duong", "duong san", "course", "course combo", "cum", "san thi dau"],
    phrases: ["cum san", "course combo", "duong san"],
    exclude: ["ten san"]
  },
  division: {
    exact: ["bang", "bang dau", "division", "div", "hang bang", "bang thi dau", "nhom bang"],
    phrases: ["bang dau", "division", "bang thi dau"],
    exclude: ["dong doi", "bang dd", "team", "size"]
  },
  club: {
    exact: [
      "clb",
      "cau lac bo",
      "club",
      "clb doi",
      "doi clb",
      "don vi",
      "cong ty",
      "organization",
      "doi",
      "team",
      "ten clb",
      "ten doi"
    ],
    phrases: ["clb", "cau lac bo", "club", "don vi"],
    exclude: ["team div", "dong doi", "team group", "team roster"]
  },
  stt: {
    exact: ["stt", "no", "tt", "#", "so tt", "so thu tu"],
    phrases: [],
    exclude: []
  }
};

const BLANK_TOKENS = new Set(["", "-", "--", "---", "nan", "none", "null", "undefined", "n/a", "na", "#n/a"]);
const HDC_BLANK_TOKENS = new Set([
  ...BLANK_TOKENS,
  "–",
  "—",
  "sys36",
  "sys 36",
  "s36",
  "system36",
  "system 36",
  "auto",
  "x",
  "chua co",
  "khong co"
]);
const FOOTER_EXACT_TOKENS = new Set([
  "tong",
  "tong cong",
  "tong so",
  "total",
  "subtotal",
  "sub total",
  "ghi chu",
  "luu y",
  "chu y",
  "ban to chuc",
  "btc",
  "nguoi lap",
  "nguoi lap bieu",
  "truong ban to chuc",
  "note",
  "notes"
]);
const FOOTER_PATTERNS = [
  /^tong\s+(?:cong|so)(?:\s*$|\s*[:=\-–(]|\s+\d+\b|\s+(?:golfer|vdv|khach|nguoi|flight|tran|pax|nhom|doi)\b)/,
  /^tong\s*(?:[:=\-–(]|\d+\b)/,
  /^(?:sub\s*)?total\b/,
  /^(?:ghi\s+chu|luu\s+y|chu\s+y|ban\s+to\s+chuc|nguoi\s+lap|truong\s+ban\s+to\s+chuc)\b/,
  /^(?:btc|notes?)(?:\s*[:\-–]|$)/
];
const STROKE_PARENT_CHILD_KEYS = new Set(["san", "index", "hdc", "hcp", "ho dem", "ten", "ho", "ma", "so"]);

// ============================================================================
// Chuẩn hóa chuỗi & tiện ích lưới
// ============================================================================

export function normalizeHeaderKey(cell) {
  return normalizeHeaderText(cell)
    .replace(/[^a-z0-9#]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function containsPhrase(key, phrase) {
  return ` ${key} `.includes(` ${phrase} `);
}

export function scoreFieldMatch(field, key) {
  const rule = FIELD_RULES[field];
  if (!rule || !key) return 0;
  if (rule.exclude.some((p) => containsPhrase(key, p))) return 0;
  if (Array.isArray(rule.priorityExact) && rule.priorityExact.includes(key)) return 5;
  if (Array.isArray(rule.priorityPhrases) && rule.priorityPhrases.some((p) => containsPhrase(key, p))) return 4;
  if (rule.exact.includes(key)) return 3;
  if (Array.isArray(rule.fallbackExact) && rule.fallbackExact.includes(key)) return 1.5;
  if (Array.isArray(rule.weakExact) && rule.weakExact.includes(key)) return 1;
  if (rule.phrases.some((p) => containsPhrase(key, p))) {
    if (field === "hdc" && containsPhrase(key, "index")) return 1.5;
    return 2.5;
  }
  return 0;
}

function anyFieldMatches(key) {
  if (!key) return false;
  return Object.keys(FIELD_RULES).some((field) => scoreFieldMatch(field, key) > 0);
}

export function columnLetter(index) {
  let n = Number(index);
  if (!Number.isInteger(n) || n < 0) return "";
  let s = "";
  n += 1;
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function cellText(grid, r, c) {
  const row = grid[r];
  if (!Array.isArray(row) || c < 0) return "";
  const v = row[c];
  if (v === null || v === undefined) return "";
  if (v instanceof Date && !Number.isNaN(v.getTime())) return normalizeTeeTimeCell(v);
  return String(v).replace(/^'/, "").replace(/\s+/g, " ").trim();
}

function isBlankToken(value) {
  return BLANK_TOKENS.has(String(value == null ? "" : value).trim().toLowerCase());
}

function getMaxCols(grid) {
  let max = 0;
  for (const row of grid) {
    if (Array.isArray(row) && row.length > max) max = row.length;
  }
  return max;
}

function buildMergeIndex(sheet) {
  if (sheet._mergeIndex) return sheet._mergeIndex;
  const index = new Map();
  (Array.isArray(sheet.merges) ? sheet.merges : []).forEach((m, id) => {
    if (!m || !m.s || !m.e) return;
    const area = (m.e.r - m.s.r + 1) * (m.e.c - m.s.c + 1);
    if (area <= 1 || area > MAX_MERGE_AREA) return;
    for (let r = m.s.r; r <= m.e.r; r++) {
      for (let c = m.s.c; c <= m.e.c; c++) {
        index.set(`${r},${c}`, { ...m, id });
      }
    }
  });
  Object.defineProperty(sheet, "_mergeIndex", { value: index, enumerable: false, configurable: true });
  return index;
}

// ============================================================================
// Nhận diện giá trị (Giờ Tee, Hố, SĐT)
// ============================================================================

export function isTimeLikeValue(value) {
  const s = String(value == null ? "" : value).trim();
  if (!s) return false;
  if (/^\d{1,2}\s*[:hH]\s*\d{2}(?::\d{2})?(\s*(am|pm))?$/i.test(s)) return true;
  if (/^\d{1,2}\s*(am|pm)$/i.test(s)) return true;
  const n = Number(s);
  return Number.isFinite(n) && n > 0 && n < 1 && s.includes(".");
}

/**
 * Giải mã Hố xuất phát: `10`, `Hố 10`, `Hole 10`, `#10`, Shotgun `10A/10B/18B`, tiền tố đường sân `A1..C9`.
 * @returns {{ hole: number, lane: string, label: string } | null}
 */
export function parseSmartStartHole(rawValue) {
  const label = String(rawValue == null ? "" : rawValue).trim();
  if (!label) return null;
  let s = normalizeHeaderText(label)
    .replace(/^(?:ho xuat phat|ho so|hole no\.?|hole|ho|tee|start)\s*[:.#\-]*\s*/, "")
    .replace(/^#\s*/, "")
    .replace(/\s+/g, "");
  if (!s) return null;

  const numeric = s.match(/^0*(\d{1,2})(?:\.0+)?(?:[\-/]?([a-d]))?$/);
  if (numeric) {
    const hole = parseInt(numeric[1], 10);
    if (hole >= 1 && hole <= 27) {
      return { hole, lane: (numeric[2] || "").toUpperCase(), label };
    }
    return null;
  }

  const prefixed = s.match(/^([abc])-?0*([1-9])(?:[\-/]?([a-d]))?$/);
  if (prefixed) {
    const offset = { a: 0, b: 9, c: 18 }[prefixed[1]];
    return { hole: offset + parseInt(prefixed[2], 10), lane: (prefixed[3] || "").toUpperCase(), label };
  }
  return null;
}

function isPhoneLikeValue(value) {
  const digits = String(value == null ? "" : value).replace(/[\s.\-()+]/g, "");
  return /^(0|84)\d{9,10}$/.test(digits);
}

function sampleColumn(grid, c, fromRow, max = 12) {
  const out = [];
  for (let r = fromRow; r < grid.length && out.length < max; r++) {
    const v = cellText(grid, r, c);
    if (v && !isBlankToken(v)) out.push(v);
  }
  return out;
}

function majority(samples, predicate) {
  if (!samples.length) return false;
  const hits = samples.filter(predicate).length;
  return hits / samples.length >= 0.6;
}

// ============================================================================
// Bước 2 & 3 — Dòng tiêu đề & Ánh xạ cột
// ============================================================================

function emptyMapping() {
  const m = {};
  SMART_FIELD_KEYS.forEach((k) => {
    m[k] = -1;
  });
  return m;
}

/** Ghép nhãn tiêu đề phẳng cho dòng `r` (kế thừa nhãn merge dọc và nhãn cha merge ngang 2 dòng). */
export function buildHeaderLabels(sheet, r, mode = "stroke") {
  const grid = sheet.rows || [];
  const mergeIndex = buildMergeIndex(sheet);
  const maxCols = getMaxCols(grid);
  const labels = [];
  for (let c = 0; c < maxCols; c++) {
    let s = cellText(grid, r, c);
    if (!s) {
      const m = mergeIndex.get(`${r},${c}`);
      if (m && m.s.r < r && m.e.r >= r && m.e.r - m.s.r <= 2) {
        s = cellText(grid, m.s.r, m.s.c);
      }
    } else if (r > 0) {
      const mParent = mergeIndex.get(`${r - 1},${c}`);
      if (
        mParent &&
        mParent.e.c > mParent.s.c &&
        mParent.e.c - mParent.s.c <= 4 &&
        mParent.e.r === r - 1
      ) {
        const parent = cellText(grid, mParent.s.r, mParent.s.c);
        if (parent && parent.length <= 30) {
          const normParent = normalizeHeaderText(parent);
          const normChild = normalizeHeaderText(s);
          if (!normChild.includes(normParent)) {
            if (mode === "match" || STROKE_PARENT_CHILD_KEYS.has(normalizeHeaderKey(s))) {
              s = `${parent} ${s}`;
            }
          }
        }
      }
    }
    labels.push(s);
  }
  return labels;
}

/** Tự động ánh xạ cột theo bộ từ điển (mỗi cột chỉ gán cho đúng 1 trường). */
export function detectColumnMapping(labels, grid, dataStartRow) {
  const keys = labels.map(normalizeHeaderKey);
  const mapping = emptyMapping();
  const used = new Set();
  const forced = {};

  // Cột mơ hồ: "Họ"/"Hố" (cùng bỏ dấu thành "ho") và "Tee" / "Tee Box" → phân biệt theo dấu & dữ liệu mẫu
  keys.forEach((k, c) => {
    const rawLower = String(labels[c] || "").normalize("NFC").trim().toLowerCase();
    const hasHoAccentO = rawLower.includes("ố");
    const hasHoAccentDot = rawLower.includes("ọ");
    const isHoCol = k === "ho" || k === "ho dem" || k.endsWith(" ho") || k.endsWith(" ho dem");
    const nextKey = keys[c + 1] || "";
    const nextIsTen =
      nextKey === "ten" ||
      nextKey.endsWith(" ten") ||
      ["ten khach", "ten golfer", "ten vdv"].includes(nextKey);
    if (k === "ho" && hasHoAccentO) {
      if (forced.startHole === undefined) forced.startHole = c;
    } else if (k === "ho" && hasHoAccentDot) {
      if (nextIsTen) {
        forced.namePrefix = c;
        forced.name = c + 1;
      } else {
        used.add(c);
      }
    } else if (isHoCol) {
      const samples = sampleColumn(grid, c, dataStartRow);
      const holeLike = k === "ho" && majority(samples, (v) => parseSmartStartHole(v) !== null);
      if (nextIsTen && !holeLike) {
        forced.namePrefix = c;
        forced.name = c + 1;
      } else if (k === "ho" && (holeLike || samples.length === 0)) {
        if (forced.startHole === undefined) forced.startHole = c;
      } else if (k === "ho") {
        used.add(c);
      }
    } else if (k === "tee" || k === "tee box") {
      const samples = sampleColumn(grid, c, dataStartRow);
      if (majority(samples, isTimeLikeValue)) {
        if (forced.tee === undefined) forced.tee = c;
      } else if (majority(samples, (v) => parseSmartStartHole(v) !== null)) {
        if (forced.startHole === undefined) forced.startHole = c;
      } else {
        used.add(c);
      }
    }
  });
  Object.entries(forced).forEach(([field, c]) => {
    mapping[field] = c;
    used.add(c);
  });

  const pick = (field, accept) => {
    if (mapping[field] >= 0) return;
    let best = -1;
    let bestScore = 0;
    keys.forEach((k, c) => {
      if (!k || used.has(c)) return;
      const s = scoreFieldMatch(field, k);
      if (s > bestScore && (!accept || accept(c, k))) {
        best = c;
        bestScore = s;
      }
    });
    if (best >= 0) {
      mapping[field] = best;
      used.add(best);
    }
  };

  pick("teamDivision");
  pick("name");
  pick("vga", (c) => !majority(sampleColumn(grid, c, dataStartRow), isPhoneLikeValue));
  pick("hdc", (c, k) => {
    if (k !== "index") return true;
    const samples = sampleColumn(grid, c, dataStartRow);
    if (samples.length === 0) return false;
    if (samples.length >= 3 && samples.every((v, idx) => Number(String(v).replace(",", ".")) === idx + 1)) {
      return false;
    }
    const validHdcCount = samples.filter((v) => {
      if (HDC_BLANK_TOKENS.has(String(v).trim().toLowerCase())) return true;
      const normalized = normalizeSmartHdcCell(v);
      if (!normalized) return true;
      const num = Number(normalized);
      return Number.isFinite(num) && num >= -10 && num <= 60;
    }).length;
    return (samples.length - validHdcCount) / samples.length < 0.4;
  });
  pick("flight");
  pick("pin");
  pick("startHole");
  pick("tee");
  pick("course");
  pick("division");
  pick("club");
  return mapping;
}

function scoreStrokeHeader(labels, mapping, grid, r) {
  if (mapping.name < 0) return 0;
  const keys = labels.map(normalizeHeaderKey);
  const rawNameLabel = grid ? cellText(grid, r, mapping.name) : labels[mapping.name] || "";
  if (rawNameLabel.endsWith(":") && (mapping.name + 1 >= keys.length || !anyFieldMatches(keys[mapping.name + 1]))) {
    return 0;
  }
  let score = 5;
  if (mapping.flight >= 0) score += 3;
  if (mapping.hdc >= 0) score += 3;
  if (mapping.vga >= 0) score += 3;
  if (mapping.startHole >= 0) score += 2;
  if (mapping.division >= 0) score += 2;
  if (mapping.tee >= 0) score += 1;
  if (mapping.club >= 0) score += 1;
  if (keys.some((k) => scoreFieldMatch("stt", k) === 3)) score += 1;
  return score;
}

export function detectMatchColumnMapping(labels, grid, dataStartRow, settings = {}) {
  const keys = labels.map(normalizeHeaderKey);
  const normTeamA = normalizeHeaderKey(settings.teamAName || "");
  const normTeamB = normalizeHeaderKey(settings.teamBName || "");
  const isHdcKey = (k) =>
    k === "hdc" || k.startsWith("hdc ") || k.endsWith(" hdc") || k.includes("handicap") || k === "hcp" || k.startsWith("hcp ");
  const used = new Set();
  const pickCol = (predicate) => {
    const idx = keys.findIndex((k, c) => k && !used.has(c) && predicate(k, c));
    if (idx >= 0) used.add(idx);
    return idx;
  };

  const teamACol = pickCol(
    (k) =>
      !isHdcKey(k) &&
      (containsPhrase(k, "golfer doi a") ||
        containsPhrase(k, "doi a") ||
        containsPhrase(k, "team a") ||
        (normTeamA && containsPhrase(k, normTeamA)))
  );
  const teamBCol = pickCol(
    (k) =>
      !isHdcKey(k) &&
      (containsPhrase(k, "golfer doi b") ||
        containsPhrase(k, "doi b") ||
        containsPhrase(k, "team b") ||
        (normTeamB && containsPhrase(k, normTeamB)))
  );

  let hdcACol = pickCol(
    (k) =>
      isHdcKey(k) &&
      (k === "hdc a" ||
        containsPhrase(k, "hdc doi a") ||
        containsPhrase(k, "doi a hdc") ||
        containsPhrase(k, "hdc team a") ||
        containsPhrase(k, "team a hdc") ||
        containsPhrase(k, "handicap a") ||
        (normTeamA && containsPhrase(k, normTeamA)))
  );
  if (hdcACol < 0 && teamACol >= 0) {
    for (const adj of [teamACol + 1, teamACol - 1]) {
      const ak = keys[adj];
      if (ak && !used.has(adj) && (ak === "hdc" || ak === "handicap" || ak === "hcp")) {
        hdcACol = adj;
        used.add(adj);
        break;
      }
    }
  }

  let hdcBCol = pickCol(
    (k) =>
      isHdcKey(k) &&
      (k === "hdc b" ||
        containsPhrase(k, "hdc doi b") ||
        containsPhrase(k, "doi b hdc") ||
        containsPhrase(k, "hdc team b") ||
        containsPhrase(k, "team b hdc") ||
        containsPhrase(k, "handicap b") ||
        (normTeamB && containsPhrase(k, normTeamB)))
  );
  if (hdcBCol < 0 && teamBCol >= 0) {
    for (const adj of [teamBCol + 1, teamBCol - 1]) {
      const ak = keys[adj];
      if (ak && !used.has(adj) && (ak === "hdc" || ak === "handicap" || ak === "hcp")) {
        hdcBCol = adj;
        used.add(adj);
        break;
      }
    }
  }

  let teeCol = -1;
  let startCol = -1;
  keys.forEach((k, c) => {
    if (k !== "tee" || used.has(c)) return;
    const samples = sampleColumn(grid, c, dataStartRow);
    if (teeCol < 0 && majority(samples, isTimeLikeValue)) {
      teeCol = c;
      used.add(c);
    } else if (startCol < 0 && majority(samples, (v) => parseSmartStartHole(v) !== null)) {
      startCol = c;
      used.add(c);
    }
  });

  if (teeCol < 0) teeCol = pickCol((k) => scoreFieldMatch("tee", k) > 0);
  if (startCol < 0) startCol = pickCol((k) => scoreFieldMatch("startHole", k) > 0);

  const dayCol = pickCol((k) => k === "ngay" || k === "day" || containsPhrase(k, "ngay"));
  const numCol = pickCol(
    (k) =>
      !containsPhrase(k, "ma tran") &&
      (containsPhrase(k, "so tran") || k === "tran" || k === "match" || k === "match no" || k === "#")
  );
  const courseCol = pickCol((k) => scoreFieldMatch("course", k) > 0);
  const fmtCol = pickCol(
    (k) => containsPhrase(k, "the thuc") || containsPhrase(k, "format") || containsPhrase(k, "hinh thuc")
  );
  const pinCol = pickCol(
    (k) => scoreFieldMatch("pin", k) > 0 || containsPhrase(k, "ma tran") || containsPhrase(k, "pin tran")
  );
  const upCol = pickCol(
    (k) =>
      !isHdcKey(k) &&
      (containsPhrase(k, "up chap") || containsPhrase(k, "chap up") || k === "up" || k === "chap")
  );

  return { teamACol, teamBCol, hdcACol, hdcBCol, dayCol, numCol, courseCol, fmtCol, teeCol, startCol, pinCol, upCol };
}

function hasChildHeaderMerge(sheet, parentRow, childRow) {
  const grid = sheet.rows || [];
  const childGridRow = Array.isArray(grid[childRow]) ? grid[childRow] : [];
  return (sheet.merges || []).some((m) => {
    if (!m || !m.s || !m.e) return false;
    if (m.s.r <= parentRow && m.e.r >= childRow && m.e.r - m.s.r <= 2) return true;
    if (m.s.r <= parentRow && m.e.r >= parentRow && m.e.c > m.s.c && m.e.c - m.s.c <= 5) {
      for (let c = m.s.c; c <= m.e.c; c++) {
        if (String(childGridRow[c] == null ? "" : childGridRow[c]).trim() !== "") return true;
      }
    }
    return false;
  });
}

/** Tìm dòng tiêu đề trong 35 dòng đầu của 1 sheet (quét hết để chọn điểm cao nhất). */
export function detectSheetHeader(sheet, mode = "stroke", settings = {}) {
  const grid = sheet.rows || [];
  const limit = Math.min(SMART_HEADER_SCAN_ROWS, grid.length);
  let best = null;
  for (let r = 0; r < limit; r++) {
    const labels = buildHeaderLabels(sheet, r, mode);
    const nonEmptyCount = labels.filter(Boolean).length;
    if (nonEmptyCount === 0) continue;

    if (mode === "match") {
      if (nonEmptyCount < 2) continue;
      const cols = detectMatchColumnMapping(labels, grid, r + 1, settings);
      if (cols.teamACol === -1 || cols.teamBCol === -1) continue;
      let score = 10;
      if (cols.numCol !== -1) score += 2;
      if (cols.startCol !== -1) score += 1;
      if (cols.dayCol !== -1) score += 1;
      if (cols.hdcACol !== -1) score += 1;
      if (cols.hdcBCol !== -1) score += 1;
      const shouldReplace =
        !best ||
        score > best.score ||
        (r === best.headerRowIdx + 1 && score >= best.score && hasChildHeaderMerge(sheet, best.headerRowIdx, r));
      if (shouldReplace) {
        best = { headerRowIdx: r, score, mapping: emptyMapping() };
      }
      continue;
    }

    const mapping = detectColumnMapping(labels, grid, r + 1);
    if (nonEmptyCount === 1) {
      if (mapping.name < 0) continue;
      const nameKey = normalizeHeaderKey(labels[mapping.name]);
      if (scoreFieldMatch("name", nameKey) < 2.5) continue;
      const hasGolferSample = sampleColumn(grid, mapping.name, r + 1, 3).some(isValidGolferName);
      if (!hasGolferSample) continue;
    }
    const score = scoreStrokeHeader(labels, mapping, grid, r);
    if (score < 5) continue;
    const shouldReplace =
      !best ||
      score > best.score ||
      (r === best.headerRowIdx + 1 && score >= best.score && hasChildHeaderMerge(sheet, best.headerRowIdx, r));
    if (shouldReplace) {
      best = { headerRowIdx: r, score, mapping };
    }
  }
  return best || { headerRowIdx: -1, score: 0, mapping: emptyMapping() };
}

// ============================================================================
// Bước 1 — Đọc Workbook (giữ nguyên tọa độ để khớp `!merges`)
// ============================================================================

function isIgnoredSheetName(name) {
  const key = normalizeHeaderKey(name);
  return IGNORED_SHEET_KEYS.some((k) => key.includes(k));
}

function trimTrailingBlankRows(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return [];
  let end = rows.length - 1;
  while (end >= 0) {
    const r = rows[end];
    if (Array.isArray(r) && r.some((v) => String(v == null ? "" : v).trim() !== "")) break;
    end--;
  }
  return end >= 0 ? rows.slice(0, end + 1) : [];
}

function decodeCellRef(ref, XLSX) {
  if (typeof XLSX?.utils?.decode_cell === "function") {
    return XLSX.utils.decode_cell(ref);
  }
  const m = String(ref || "").match(/^([A-Z]+)(\d+)$/i);
  if (!m) return null;
  let col = 0;
  const letters = m[1].toUpperCase();
  for (let i = 0; i < letters.length; i++) {
    col = col * 26 + (letters.charCodeAt(i) - 64);
  }
  return { r: parseInt(m[2], 10) - 1, c: col - 1 };
}

/** Đọc toàn bộ sheet của Workbook SheetJS thành lưới thô + vùng merge cùng hệ tọa độ. */
export function extractSmartSheetsFromWorkbook(wb, XLSX) {
  const out = [];
  (wb?.SheetNames || []).forEach((name) => {
    const ws = wb.Sheets?.[name];
    if (!ws || !ws["!ref"]) return;
    const range = XLSX.utils.decode_range(ws["!ref"]);
    let hasPopulatedCell = false;
    let lastPopulatedRow = range.s.r;
    let lastPopulatedCol = range.s.c;

    for (const key of Object.keys(ws)) {
      if (key.startsWith("!")) continue;
      const cell = ws[key];
      const val = cell?.w ?? cell?.v;
      if (val === undefined || val === null || String(val).trim() === "") continue;
      const coord = decodeCellRef(key, XLSX);
      if (!coord || coord.r < range.s.r || coord.c < range.s.c) continue;
      hasPopulatedCell = true;
      if (coord.r > lastPopulatedRow) lastPopulatedRow = coord.r;
      if (coord.c > lastPopulatedCol) lastPopulatedCol = coord.c;
    }

    const effectiveEndRow = hasPopulatedCell
      ? Math.min(range.e.r, lastPopulatedRow)
      : Math.min(range.e.r, range.s.r + MAX_UPLOAD_ROWS);
    const effectiveEndCol = hasPopulatedCell
      ? Math.min(range.e.c, Math.max(lastPopulatedCol, range.s.c))
      : Math.min(range.e.c, range.s.c + 100);
    const rowSpan = effectiveEndRow - range.s.r + 1;

    if (hasPopulatedCell && rowSpan > MAX_UPLOAD_ROWS) {
      out.push({ name, rows: [], merges: [], rowOffset: range.s.r, colOffset: range.s.c, oversizedRowCount: rowSpan });
      return;
    }

    const rows = trimTrailingBlankRows(
      XLSX.utils.sheet_to_json(ws, {
        header: 1,
        defval: "",
        raw: false,
        blankrows: true,
        range: { s: range.s, e: { r: effectiveEndRow, c: effectiveEndCol } }
      })
    );
    const merges = (ws["!merges"] || [])
      .map((m) => ({
        s: { r: m.s.r - range.s.r, c: m.s.c - range.s.c },
        e: { r: m.e.r - range.s.r, c: m.e.c - range.s.c }
      }))
      .filter((m) => m.e.r >= 0 && m.e.c >= 0)
      .map((m) => ({ s: { r: Math.max(0, m.s.r), c: Math.max(0, m.s.c) }, e: m.e }));
    out.push({ name, rows, merges, rowOffset: range.s.r, colOffset: range.s.c });
  });
  return out;
}

function normalizeSheetsInput(sheets) {
  const list = (Array.isArray(sheets) ? sheets : [])
    .filter((s) => s && Array.isArray(s.rows))
    .map((s, i) => ({
      name: String(s.name || `Sheet${i + 1}`),
      rows: trimTrailingBlankRows(s.rows),
      merges: Array.isArray(s.merges) ? s.merges : [],
      rowOffset: Number(s.rowOffset || 0),
      colOffset: Number(s.colOffset || 0),
      oversizedRowCount: Number(s.oversizedRowCount || 0)
    }));
  const usable = list.filter((s) => !isIgnoredSheetName(s.name));
  return usable.length > 0 ? usable : list;
}

function resolveSessionMode(tournament) {
  return isStrokePlayFormat(tournament?.settings?.formatType) ? "stroke" : "match";
}

/**
 * Khởi tạo phiên Upload thông minh: chấm điểm mọi sheet và chọn sheet có dòng tiêu đề khớp tốt nhất.
 */
export function createSmartRosterSession({ fileName = "", sheets = [], warnings = [] } = {}, tournament) {
  const mode = resolveSessionMode(tournament);
  const settings = tournament?.settings || {};
  const localWarnings = Array.isArray(warnings) ? [...warnings] : [];
  const safeSheets = normalizeSheetsInput(sheets).filter((s) => {
    const rowCount = s.oversizedRowCount || s.rows.length;
    if (rowCount > MAX_UPLOAD_ROWS) {
      localWarnings.push(`Sheet "${s.name}" có ${rowCount} dòng (vượt giới hạn ${MAX_UPLOAD_ROWS} dòng) → đã bỏ qua.`);
      return false;
    }
    return true;
  });

  const detections = safeSheets.map((s) => detectSheetHeader(s, mode, settings));
  let sheetIdx = 0;
  let bestScore = -1;
  detections.forEach((d, i) => {
    if (d.headerRowIdx >= 0 && d.score > bestScore) {
      bestScore = d.score;
      sheetIdx = i;
    }
  });
  const det = detections[sheetIdx] || { headerRowIdx: -1, mapping: emptyMapping() };

  return {
    fileName,
    mode,
    sheets: safeSheets,
    sheetOptions: safeSheets.map((s, i) => ({
      index: i,
      name: s.name,
      valid: detections[i].headerRowIdx >= 0,
      score: detections[i].score
    })),
    sheetIdx,
    headerRowIdx: det.headerRowIdx,
    mapping: { ...det.mapping },
    autoMapping: { ...det.mapping },
    groupSize: SMART_DEFAULT_GROUP_SIZE,
    warnings: localWarnings,
    fatalErrors: safeSheets.length === 0 ? ["File không có sheet dữ liệu nào đọc được."] : []
  };
}

/** Đổi sheet → nhận diện lại dòng tiêu đề & ánh xạ cột của sheet mới. */
export function selectSmartRosterSheet(session, sheetIdx, tournament) {
  const idx = Number(sheetIdx);
  if (!session || !Number.isInteger(idx) || !session.sheets?.[idx]) return session;
  const det = detectSheetHeader(session.sheets[idx], session.mode, tournament?.settings || {});
  return {
    ...session,
    sheetIdx: idx,
    headerRowIdx: det.headerRowIdx,
    mapping: { ...det.mapping },
    autoMapping: { ...det.mapping }
  };
}

/** Chỉnh tay ánh xạ 1 trường (cột đã dùng ở trường khác sẽ được gỡ khỏi trường đó). */
export function updateSmartRosterMapping(session, field, colIdx) {
  if (!session || !SMART_FIELD_KEYS.includes(field)) return session;
  const c = Number(colIdx);
  const next = { ...session.mapping };
  const value = Number.isInteger(c) && c >= 0 ? c : -1;
  if (value >= 0) {
    SMART_FIELD_KEYS.forEach((k) => {
      if (k !== field && next[k] === value) next[k] = -1;
    });
  }
  next[field] = value;
  return { ...session, mapping: next };
}

export function updateSmartRosterGroupSize(session, size) {
  if (!session) return session;
  const n = Number(size);
  return { ...session, groupSize: SMART_GROUP_SIZE_OPTIONS.includes(n) ? n : SMART_DEFAULT_GROUP_SIZE };
}

/** Danh sách cột hiển thị cho dropdown ánh xạ. */
export function getSmartRosterColumns(session) {
  const sheet = session?.sheets?.[session.sheetIdx];
  if (!sheet || session.headerRowIdx < 0) return [];
  const colOffset = Number(sheet.colOffset || 0);
  const labels = buildHeaderLabels(sheet, session.headerRowIdx, session.mode || "stroke");
  const cols = [];
  labels.forEach((label, index) => {
    const hasData = sampleColumn(sheet.rows, index, session.headerRowIdx + 1, 1).length > 0;
    if (!label && !hasData) return;
    cols.push({ index, letter: columnLetter(index + colOffset), label: label || "(Không tiêu đề)" });
  });
  return cols;
}

// ============================================================================
// Bước 4 & 5 — Giải nén merge, ffill, gom Flight, lọc dòng rác
// ============================================================================

function isFooterText(text) {
  const rawLower = String(text == null ? "" : text).normalize("NFC").trim().toLowerCase();
  if (!rawLower) return false;
  // Bảo toàn họ tiếng Việt "Tống" (VD: "Tống Công Minh", "Tống Sơ Hùng") — không nhầm với "Tổng cộng" / "Tổng số"
  if (/^tống\s+/i.test(rawLower)) return false;
  const norm = normalizeHeaderText(text).replace(/\s+/g, " ").trim();
  if (!norm) return false;
  if (FOOTER_EXACT_TOKENS.has(norm)) return true;
  return FOOTER_PATTERNS.some((re) => re.test(norm));
}

function isCountLikeText(text) {
  const norm = normalizeHeaderText(text).replace(/\s+/g, " ").trim();
  if (!norm) return true;
  return /^\d+(?:[.,]\d+)?\s*(?:golfer|nguoi|vdv|khach|flight|tran|pax|nguoi choi)?$/.test(norm);
}

function isFooterRow(row, primaryValues = [], maxScanCols = 16) {
  if (primaryValues.some((v) => isFooterText(v))) return true;
  const allEmptyOrCount = primaryValues.every((v) => isCountLikeText(v));
  if (!allEmptyOrCount) return false;
  const limit = Math.min(Array.isArray(row) ? row.length : 0, maxScanCols);
  for (let c = 0; c < limit; c++) {
    const val = String(row[c] == null ? "" : row[c]).trim();
    if (val && isFooterText(val)) return true;
  }
  return false;
}

function isValidGolferName(name) {
  if (!name || name.length < 2) return false;
  if (/^[-–—_.\s]+$/.test(name)) return false;
  if (isBlankToken(name)) return false;
  if (/^#(?:ref|value|name|div\/0|num|null|n\/a|calc|spill)[!?]?$/i.test(name.trim())) return false;
  if (/^\d+([.,]\d+)?$/.test(name)) return false;
  return true;
}

function normalizeSmartHdcCell(raw) {
  const s = String(raw == null ? "" : raw).replace(/^'/, "").trim();
  const norm = normalizeHeaderText(s).replace(/\s+/g, " ").trim();
  if (HDC_BLANK_TOKENS.has(s.toLowerCase()) || HDC_BLANK_TOKENS.has(norm)) return "";
  // HDC cộng ("+2" = tốt hơn scratch) → HDC âm theo chuẩn tính điểm hiện tại
  const plus = s.match(/^\+\s*(\d+(?:[.,]\d+)?)$/);
  if (plus) return `-${plus[1].replace(",", ".")}`;
  return s.replace(",", ".");
}

const FLIGHT_LABEL_RE = /^(?:flight|fly|flt|fl|f|group|nhom dau|nhom|so)?\s*(?:no\.?|so)?\s*[#.:\-]?\s*0*(\d{1,3})$/;

/** Chuẩn hóa nhãn Flight của BTC: `1`, `01`, `F1`, `Fly 01`, `Group 1`, `Nhóm 1` → `Flight 01`. */
export function normalizeSmartFlightLabel(raw) {
  const label = String(raw == null ? "" : raw).replace(/^'/, "").replace(/\s+/g, " ").trim();
  if (!label) return { name: "", key: "", number: null };
  const m = normalizeHeaderText(label).match(FLIGHT_LABEL_RE);
  if (m) {
    const num = parseInt(m[1], 10);
    return { name: `Flight ${String(num).padStart(2, "0")}`, key: `#${num}`, number: num };
  }
  const name = label.slice(0, 40);
  return { name, key: normalizeHeaderText(name), number: null };
}

function findGuestDivision(divisions) {
  return (divisions || []).find((d) => isGuestClubTag(d.name) || isGuestClubTag(d.id));
}

function remapLineNumbers(messages, lineMap) {
  return (messages || []).map((msg) =>
    String(msg).replace(/Dòng (\d+)/g, (full, n) => {
      const orig = lineMap.get(Number(n));
      return orig ? `Dòng ${orig}` : full;
    })
  );
}

function invalidResult(importKind, errors, extra = {}) {
  return {
    valid: false,
    errorCode: ERROR_CODES.VALIDATION,
    importKind,
    errors,
    warnings: [],
    ...extra
  };
}

function collectGolferRows(session) {
  const sheet = session.sheets[session.sheetIdx];
  const grid = sheet.rows;
  const rowOffset = Number(sheet.rowOffset || 0);
  const { mapping, headerRowIdx } = session;
  const mergeIndex = buildMergeIndex(sheet);
  const mergeFillCounts = {};
  GROUP_LEVEL_FIELDS.forEach((f) => {
    mergeFillCounts[f] = 0;
  });
  let mergeBlocksOnHole = 0;
  const holeMergeIds = new Set();

  const readGroupCell = (r, field) => {
    const c = mapping[field];
    if (c < 0) return { value: "", mergeId: null };
    let value = cellText(grid, r, c);
    const m = mergeIndex.get(`${r},${c}`);
    if (m && m.s.r > headerRowIdx && (m.e.r > m.s.r || m.e.c > m.s.c)) {
      if (!value && (m.s.r !== r || m.s.c !== c)) {
        value = cellText(grid, m.s.r, m.s.c);
        if (value) mergeFillCounts[field]++;
      }
      if (field === "startHole" && m.e.r > m.s.r && !holeMergeIds.has(m.id)) {
        holeMergeIds.add(m.id);
        mergeBlocksOnHole++;
      }
      return { value, mergeId: m.id };
    }
    return { value, mergeId: null };
  };
  const readCell = (r, field) => (mapping[field] >= 0 ? cellText(grid, r, mapping[field]) : "");

  const golfers = [];
  let skippedRows = 0;
  let repeatedHeaders = 0;
  let footerLine = 0;
  // Nhãn Fly (kèm Hố/Giờ/Sân/PIN) ghi trên dòng phân cách riêng → áp cho golfer kế tiếp
  let carriedGroup = null;

  for (let r = headerRowIdx + 1; r < grid.length; r++) {
    const row = grid[r];
    if (!Array.isArray(row)) continue;
    const nonEmpty = row.some((v) => String(v == null ? "" : v).trim() !== "");
    if (!nonEmpty) continue;

    const prefix = readCell(r, "namePrefix");
    const rawName = readCell(r, "name");
    const name = [prefix, rawName].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();

    const hasGolferMeta = Boolean(
      readCell(r, "vga") ||
        readCell(r, "division") ||
        readCell(r, "club") ||
        readCell(r, "teamDivision") ||
        (mapping.hdc >= 0 && String(row[mapping.hdc] == null ? "" : row[mapping.hdc]).trim() !== "")
    );
    const sepFlightCell = mapping.flight >= 0 && !rawName ? readGroupCell(r, "flight") : null;
    const sepCandidateLabel = sepFlightCell ? sepFlightCell.value : "";
    const isFlightSepRow = Boolean(
      sepCandidateLabel &&
        !isFooterText(sepCandidateLabel) &&
        (normalizeSmartFlightLabel(sepCandidateLabel).number !== null || mapping.flight > 0)
    );
    const nameIsExplicitFooter = Boolean(rawName && isFooterText(rawName));
    if (nameIsExplicitFooter || (!hasGolferMeta && !isFlightSepRow && isFooterRow(row, [rawName]))) {
      footerLine = r + 1 + rowOffset;
      break;
    }
    if (!isValidGolferName(name)) {
      skippedRows++;
      if (isFlightSepRow) {
        carriedGroup = {
          flight: sepCandidateLabel,
          startHole: readGroupCell(r, "startHole").value,
          tee: readGroupCell(r, "tee").value,
          course: readGroupCell(r, "course").value,
          pin: readGroupCell(r, "pin").value
        };
      }
      continue;
    }
    if (scoreFieldMatch("name", normalizeHeaderKey(rawName)) >= 2.5) {
      repeatedHeaders++;
      continue;
    }

    const applyCarried = (cell, field) =>
      !cell.value && carriedGroup && carriedGroup[field]
        ? { value: carriedGroup[field], mergeId: cell.mergeId }
        : cell;
    const flightCell = applyCarried(readGroupCell(r, "flight"), "flight");
    const startHoleCell = applyCarried(readGroupCell(r, "startHole"), "startHole");
    const teeCell = applyCarried(readGroupCell(r, "tee"), "tee");
    const courseCell = applyCarried(readGroupCell(r, "course"), "course");
    const pinCell = applyCarried(readGroupCell(r, "pin"), "pin");
    carriedGroup = null;

    golfers.push({
      r,
      name: name.slice(0, 120),
      flight: flightCell,
      startHole: startHoleCell,
      tee: teeCell,
      course: courseCell,
      pin: pinCell,
      vga: readCell(r, "vga"),
      hdc: mapping.hdc >= 0 ? cellText(grid, r, mapping.hdc) : "",
      division: readCell(r, "division"),
      club: readCell(r, "club"),
      teamDivision: readCell(r, "teamDivision")
    });
  }

  return { golfers, mergeFillCounts, mergeBlocksOnHole, skippedRows, repeatedHeaders, footerLine };
}

function groupGolfers(golfers, session, meta) {
  const { mapping } = session;
  const groupSize = SMART_GROUP_SIZE_OPTIONS.includes(Number(session.groupSize))
    ? Number(session.groupSize)
    : SMART_DEFAULT_GROUP_SIZE;
  const hasLaneSuffix = golfers.some((g) => {
    const parsed = parseSmartStartHole(g.startHole.value);
    return parsed && parsed.lane;
  });
  const distinctHoleKeys = new Set(golfers.map((g) => normalizeHeaderText(g.startHole.value)).filter(Boolean));

  let mode = "chunk";
  if (mapping.flight >= 0) mode = "flight";
  else if (
    mapping.startHole >= 0 &&
    (meta.mergeBlocksOnHole > 0 || hasLaneSuffix || distinctHoleKeys.size >= 2)
  ) {
    mode = "hole";
  }

  const groups = new Map();
  const ensureGroup = (key, init) => {
    if (!groups.has(key)) groups.set(key, { key, order: groups.size, rows: [], ...init });
    return groups.get(key);
  };

  let ffillCount = 0;
  if (mode === "flight") {
    let prevLabel = "";
    golfers.forEach((g, idx) => {
      let label = g.flight.value;
      if (!label && prevLabel) {
        label = prevLabel;
        ffillCount++;
      }
      if (label) prevLabel = label;
      const norm = label
        ? normalizeSmartFlightLabel(label)
        : { name: "", key: `__auto_${Math.floor(idx / groupSize)}`, number: null };
      ensureGroup(norm.key, { name: norm.name, number: norm.number }).rows.push(g);
    });
  } else if (mode === "hole") {
    if (meta.mergeBlocksOnHole > 0) {
      let prevKey = null;
      let counter = 0;
      golfers.forEach((g) => {
        const cell = g.startHole;
        let key;
        if (cell.mergeId !== null) key = `m${cell.mergeId}`;
        else if (cell.value) key = `v${normalizeHeaderText(cell.value)}`;
        else key = prevKey || "v";
        if (key !== prevKey) counter++;
        prevKey = key;
        ensureGroup(`h${counter}`, { name: "", number: null }).rows.push(g);
      });
    } else {
      let prevValKey = "";
      golfers.forEach((g) => {
        const rawNorm = normalizeHeaderText(g.startHole.value);
        const valKey = rawNorm || prevValKey || "__blank";
        if (rawNorm) prevValKey = rawNorm;
        ensureGroup(`v_${valKey}`, { name: "", number: null }).rows.push(g);
      });
    }
  } else {
    golfers.forEach((g, idx) => {
      ensureGroup(`c${Math.floor(idx / groupSize)}`, { name: "", number: null }).rows.push(g);
    });
  }

  let list = Array.from(groups.values());
  if (mode === "flight") {
    list = list.sort((a, b) => {
      const an = a.number === null ? Number.POSITIVE_INFINITY : a.number;
      const bn = b.number === null ? Number.POSITIVE_INFINITY : b.number;
      return an !== bn ? an - bn : a.order - b.order;
    });
  }
  const usedNames = new Set(list.map((g) => g.name).filter(Boolean));
  let autoSeq = 0;
  list.forEach((g) => {
    if (g.name) return;
    let name = "";
    do {
      autoSeq++;
      name = `Flight ${String(autoSeq).padStart(2, "0")}`;
    } while (usedNames.has(name));
    usedNames.add(name);
    g.name = name;
  });

  return { mode, groups: list, ffillCount, groupSize };
}

function firstGroupValue(rows, field) {
  for (const g of rows) {
    if (g[field].value) return g[field].value;
  }
  return "";
}

/**
 * Parse phiên Upload Đấu Gậy → kết quả cùng định dạng `stroke_roster` của luồng Import cũ (kèm `smart` meta).
 */
function parseStrokeSession(service, session, tournament) {
  const settings = tournament?.settings || {};
  const sheet = session.sheets[session.sheetIdx];
  if (!sheet || session.headerRowIdx < 0) {
    return invalidResult("stroke_roster", [
      "Không tìm thấy dòng tiêu đề chứa cột 'Họ và tên' trong 35 dòng đầu của các sheet. Hãy kiểm tra lại file hoặc chọn sheet khác."
    ]);
  }
  if (session.mapping.name < 0) {
    return invalidResult("stroke_roster", [
      "Chưa xác định được cột 'Họ tên khách'. Vui lòng chọn cột tương ứng trong mục Ánh xạ cột."
    ]);
  }

  const collected = collectGolferRows(session);
  const warnings = [...(session.warnings || [])];
  if (collected.golfers.length === 0) {
    return invalidResult("stroke_roster", ["Không tìm thấy golfer nào bên dưới dòng tiêu đề đã chọn."], {
      smart: { mergeFillCounts: collected.mergeFillCounts }
    });
  }

  const grouping = groupGolfers(collected.golfers, session, collected);
  const divisions = StrokePlayEngine.normalizeDivisions(settings.divisions);
  const guestDivision = findGuestDivision(divisions);

  // PIN nhóm: chỉ bỏ qua toàn cột nếu đa số nhóm có nhiều mã khác nhau (dấu hiệu mã cá nhân)
  let pinDropped = false;
  if (session.mapping.pin >= 0) {
    const multiPlayerGroups = grouping.groups.filter((grp) => grp.rows.length > 1);
    const conflictGroups = multiPlayerGroups.filter((grp) => {
      const pins = new Set(grp.rows.map((g) => g.pin.value.toUpperCase().replace(/\s+/g, "")).filter(Boolean));
      return pins.size > 1;
    });
    if (
      conflictGroups.length > 0 &&
      (conflictGroups.length >= 2 ||
        multiPlayerGroups.length <= 2 ||
        conflictGroups.length / multiPlayerGroups.length >= 0.5)
    ) {
      pinDropped = true;
      const conflict = conflictGroups[0];
      const sample = conflict.rows
        .map((g) => g.pin.value)
        .filter(Boolean)
        .slice(0, 4)
        .join(", ");
      warnings.push(
        `Cột Mã PIN có mã khác nhau trong cùng ${conflict.name} (${sample}) → giống mã nhập điểm cá nhân, đã bỏ qua để tự sinh PIN nhóm nối tiếp (101, 102...).`
      );
    }
  }

  const headers = [
    "Flight",
    "Cụm Sân",
    "Giờ Tee",
    "Hố Xuất Phát",
    "Mã PIN",
    "Họ và Tên Golfer",
    "Mã VGA",
    "HDC Sân",
    "Bảng",
    "CLB / Đội",
    "Bảng Đồng Đội"
  ];
  const rows = [headers];
  const lineMap = new Map();
  const holeLabels = new Map();
  let sys36Count = 0;
  let guestTagCount = 0;
  let guestClubReplacedTotal = 0;
  const guestClubReplacedSamples = [];
  let guestTeamConflictTotal = 0;
  const guestTeamConflictSamples = [];
  let invalidCourseCount = 0;

  grouping.groups.forEach((grp) => {
    const rawHole = firstGroupValue(grp.rows, "startHole");
    const parsedHole = parseSmartStartHole(rawHole);
    const distinctHoles = new Map();
    grp.rows.forEach((g) => {
      if (!g.startHole.value) return;
      const p = parseSmartStartHole(g.startHole.value);
      const key = p ? String(p.hole) : normalizeHeaderText(g.startHole.value);
      if (!distinctHoles.has(key)) distinctHoles.set(key, g.startHole.value);
    });
    if (distinctHoles.size > 1) {
      warnings.push(
        `Nhóm "${grp.name}" có nhiều Hố xuất phát khác nhau (${Array.from(distinctHoles.values()).join(", ")}) → đang dùng Hố ${parsedHole ? parsedHole.hole : rawHole}. Kiểm tra lại cột Fly/Hố (có thể thiếu nhãn Fly mới).`
      );
    }

    let groupCourse = "";
    for (const g of grp.rows) {
      if (g.course.value) {
        const parsedCourse = parseCourseComboInput(g.course.value);
        if (parsedCourse) {
          groupCourse = parsedCourse;
          break;
        }
      }
    }
    const tee = firstGroupValue(grp.rows, "tee");
    const groupPin = pinDropped ? "" : firstGroupValue(grp.rows, "pin").toUpperCase().replace(/\s+/g, "");
    const rowOffset = Number(sheet.rowOffset || 0);
    if (rawHole) holeLabels.set(grp.name, rawHole);

    grp.rows.forEach((g) => {
      const rowPin = pinDropped
        ? ""
        : g.pin.value
          ? g.pin.value.toUpperCase().replace(/\s+/g, "")
          : groupPin;
      const hdc = normalizeSmartHdcCell(g.hdc);
      if (!hdc) sys36Count++;
      let rowCourse = groupCourse;
      if (g.course.value) {
        const parsedRowCourse = parseCourseComboInput(g.course.value);
        if (parsedRowCourse) {
          rowCourse = parsedRowCourse;
        } else {
          invalidCourseCount++;
        }
      }
      let division = g.division;
      let club = g.club.slice(0, 80);
      if (division && isGuestClubTag(division)) {
        if (guestDivision) {
          guestTagCount++;
          division = guestDivision.name;
        } else {
          division = "";
          if (isGuestClubTag(club)) {
            guestTagCount++;
          } else if (!club) {
            club = "KM";
            guestTagCount++;
          } else if (g.teamDivision) {
            guestTeamConflictTotal++;
            if (guestTeamConflictSamples.length < 5) {
              guestTeamConflictSamples.push(`${g.name} (${club})`);
            }
          } else {
            guestClubReplacedTotal++;
            if (guestClubReplacedSamples.length < 5) {
              guestClubReplacedSamples.push(`${g.name}: "${club}" → "KM"`);
            }
            club = "KM";
            guestTagCount++;
          }
        }
      }
      rows.push([
        grp.name,
        rowCourse,
        tee,
        parsedHole ? String(parsedHole.hole) : rawHole,
        rowPin,
        g.name,
        g.vga,
        hdc,
        division,
        club,
        g.teamDivision
      ]);
      lineMap.set(rows.length, g.r + 1 + rowOffset);
    });
  });

  if (invalidCourseCount > 0) {
    warnings.push(`${invalidCourseCount} dòng có Cụm sân không hợp lệ (chỉ nhận AB, BC, CA) → tự suy ra theo Hố xuất phát.`);
  }
  if (grouping.mode === "chunk") {
    warnings.push(
      `File không có cột Fly/Flight hay khối gộp cột Hố → tự chia ${grouping.groupSize} golfer / Flight theo thứ tự danh sách.`
    );
  }
  if (collected.repeatedHeaders > 0) {
    warnings.push(`Đã bỏ qua ${collected.repeatedHeaders} dòng tiêu đề lặp lại giữa bảng.`);
  }
  if (collected.footerLine > 0) {
    warnings.push(`Dừng đọc tại dòng ${collected.footerLine} (dòng tổng kết / ghi chú cuối bảng).`);
  }
  if (guestTagCount > 0 && !guestDivision) {
    warnings.push(
      `${guestTagCount} golfer ghi "KM" ở cột Bảng → đã gắn thẻ Khách mời (KM) vào CLB và tự phân bảng theo HDC / Sys36.`
    );
  }
  if (guestClubReplacedTotal > 0) {
    const more =
      guestClubReplacedTotal > guestClubReplacedSamples.length
        ? ` (+${guestClubReplacedTotal - guestClubReplacedSamples.length} khác)`
        : "";
    warnings.push(
      `${guestClubReplacedTotal} golfer ghi "KM" ở cột Bảng kèm tên CLB riêng → đã chuyển CLB thành "KM" để áp dụng đúng quy chế Khách mời (${guestClubReplacedSamples.join("; ")}${more}).`
    );
  }
  if (guestTeamConflictTotal > 0) {
    const more =
      guestTeamConflictTotal > guestTeamConflictSamples.length
        ? ` (+${guestTeamConflictTotal - guestTeamConflictSamples.length} khác)`
        : "";
    warnings.push(
      `${guestTeamConflictTotal} golfer vừa ghi "KM" ở cột Bảng vừa đánh dấu Đồng Đội → giữ nguyên tên CLB để không lệch đội hình Đồng Đội, chưa gắn cờ Khách mời (${guestTeamConflictSamples.join("; ")}${more}).`
    );
  }

  const parsed = service._parseStrokeRosterSheet(rows, 0, headers.map(normalizeHeaderText), tournament);
  const holeCounts = {};
  (parsed.flights || []).forEach((fl) => {
    const label = `Hố ${fl.startHole}`;
    holeCounts[label] = (holeCounts[label] || 0) + 1;
  });

  return {
    ...parsed,
    errors: remapLineNumbers(parsed.errors, lineMap),
    warnings: [...warnings, ...remapLineNumbers(parsed.warnings, lineMap)],
    smart: {
      mode: "stroke",
      groupingMode: grouping.mode,
      groupSize: grouping.groupSize,
      mergeFillCounts: collected.mergeFillCounts,
      ffillCount: grouping.ffillCount,
      sys36Count,
      guestTagCount,
      pinDropped,
      skippedRows: collected.skippedRows,
      repeatedHeaders: collected.repeatedHeaders,
      footerLine: collected.footerLine,
      holeCounts,
      holeLabels: Object.fromEntries(holeLabels)
    }
  };
}

/**
 * Parse phiên Upload Đối Kháng: giải nén merge các cột cấp trận (Ngày, Số trận, Hố, Giờ Tee, Thể thức...)
 * rồi đưa qua `_parseMatchRosterSheet` hiện có.
 */
function parseMatchSession(service, session, tournament) {
  const settings = tournament?.settings || {};
  const sheet = session.sheets[session.sheetIdx];
  if (!sheet || session.headerRowIdx < 0) {
    return invalidResult("match_roster", [
      "Không tìm thấy dòng tiêu đề chứa 2 cột 'Đội A' / 'Đội B' (hoặc tên 2 đội) trong 35 dòng đầu của các sheet."
    ]);
  }
  const grid = sheet.rows;
  const rowOffset = Number(sheet.rowOffset || 0);
  const headerRowIdx = session.headerRowIdx;
  const labels = buildHeaderLabels(sheet, headerRowIdx, "match");
  const cols = detectMatchColumnMapping(labels, grid, headerRowIdx + 1, settings);
  if (cols.teamACol === -1 || cols.teamBCol === -1) {
    return invalidResult("match_roster", [
      "Không tìm thấy cột 'Golfer Đội A' và 'Golfer Đội B' (hoặc tên 2 đội) trong dòng tiêu đề."
    ]);
  }

  const mergeIndex = buildMergeIndex(sheet);
  const warnings = [...(session.warnings || [])];
  const canonicalHeaders = [
    "Ngày",
    "Số Trận",
    "Cụm Sân",
    "Thể Thức",
    "Giờ Tee",
    "Hố Xuất Phát",
    "Mã PIN",
    "Golfer Đội A",
    "HDC A",
    "Golfer Đội B",
    "HDC B",
    "UP Chấp"
  ];
  const rows = [canonicalHeaders];
  const lineMap = new Map();
  let prevDay = "";
  let footerLine = 0;

  const readMatchCell = (r, c, isGroupLevel) => {
    if (c < 0) return "";
    let v = cellText(grid, r, c);
    if (!v && isGroupLevel) {
      const m = mergeIndex.get(`${r},${c}`);
      if (m && m.s.r > headerRowIdx) v = cellText(grid, m.s.r, m.s.c);
    }
    return v;
  };

  for (let r = headerRowIdx + 1; r < grid.length; r++) {
    const row = grid[r];
    if (!Array.isArray(row)) continue;
    const nonEmpty = row.some((v) => String(v == null ? "" : v).trim() !== "");
    if (!nonEmpty) continue;

    const a = readMatchCell(r, cols.teamACol, false);
    const b = readMatchCell(r, cols.teamBCol, false);
    if (isFooterRow(row, [a, b])) {
      footerLine = r + 1 + rowOffset;
      break;
    }
    if (!a && !b) continue;
    if (nameIsHeaderRepeat(a) || nameIsHeaderRepeat(b)) continue;

    let day = readMatchCell(r, cols.dayCol, true);
    if (cols.dayCol >= 0) {
      if (day) prevDay = day;
      else if (prevDay) day = prevDay;
    }
    const matchNum = readMatchCell(r, cols.numCol, true);
    const rawCourse = readMatchCell(r, cols.courseCol, true);
    const parsedCourse = rawCourse ? parseCourseComboInput(rawCourse) || rawCourse : "";
    const format = readMatchCell(r, cols.fmtCol, true);
    const tee = readMatchCell(r, cols.teeCol, true);
    const rawHole = readMatchCell(r, cols.startCol, true);
    const parsedHole = parseSmartStartHole(rawHole);
    const holeCell = parsedHole ? String(parsedHole.hole) : rawHole;
    const pin = readMatchCell(r, cols.pinCol, true);
    const hdcA = readMatchCell(r, cols.hdcACol, false);
    const hdcB = readMatchCell(r, cols.hdcBCol, false);
    const up = readMatchCell(r, cols.upCol, true);

    rows.push([day, matchNum, parsedCourse, format, tee, holeCell, pin, a, hdcA, b, hdcB, up]);
    lineMap.set(rows.length, r + 1 + rowOffset);
  }
  if (footerLine > 0) warnings.push(`Dừng đọc tại dòng ${footerLine} (dòng tổng kết / ghi chú cuối bảng).`);

  const parsed = service._parseMatchRosterSheet(rows, 0, canonicalHeaders.map(normalizeHeaderText), tournament);
  return {
    ...parsed,
    errors: remapLineNumbers(parsed.errors, lineMap),
    warnings: [...warnings, ...remapLineNumbers(parsed.warnings, lineMap)],
    smart: {
      mode: "match",
      matchColumns: {
        teamA: cols.teamACol,
        teamB: cols.teamBCol,
        hdcA: cols.hdcACol,
        hdcB: cols.hdcBCol
      },
      footerLine
    }
  };
}

function nameIsHeaderRepeat(value) {
  const h = normalizeHeaderText(value);
  return h.includes("golfer doi a") || h.includes("golfer doi b") || h === "doi a" || h === "doi b";
}

// ============================================================================
// Mixin gộp vào ExcelService
// ============================================================================

export const smartRosterMixin = {
  createSmartRosterSession(input, tournament) {
    return createSmartRosterSession(input, tournament);
  },

  selectSmartRosterSheet(session, sheetIdx, tournament) {
    return selectSmartRosterSheet(session, sheetIdx, tournament);
  },

  updateSmartRosterMapping(session, field, colIdx) {
    return updateSmartRosterMapping(session, field, colIdx);
  },

  updateSmartRosterGroupSize(session, size) {
    return updateSmartRosterGroupSize(session, size);
  },

  getSmartRosterColumns(session) {
    return getSmartRosterColumns(session);
  },

  parseSmartRosterSession(session, tournament) {
    if (!session) return invalidResult("stroke_roster", ["Chưa có file danh sách golfer."]);
    if (Array.isArray(session.fatalErrors) && session.fatalErrors.length > 0) {
      return invalidResult(session.mode === "match" ? "match_roster" : "stroke_roster", [...session.fatalErrors]);
    }
    const result =
      session.mode === "match"
        ? parseMatchSession(this, session, tournament)
        : parseStrokeSession(this, session, tournament);
    return {
      ...result,
      fileName: session.fileName,
      columns: getSmartRosterColumns(session),
      fieldDefs: SMART_ROSTER_FIELDS,
      groupSizeOptions: SMART_GROUP_SIZE_OPTIONS
    };
  },

  async readSmartRosterFile(file, tournament) {
    const fail = (errors, errorCode = ERROR_CODES.VALIDATION) => ({
      ...createSmartRosterSession({ fileName: file?.name || "", sheets: [] }, tournament),
      fatalErrors: errors,
      errorCode
    });
    if (!file) return fail(["Chưa chọn tệp tải lên."]);
    if (file.size > MAX_UPLOAD_BYTES) {
      return fail([
        `Tệp "${file.name}" quá lớn (${(file.size / 1024 / 1024).toFixed(1)} MB). Dung lượng tối đa cho phép là 5 MB.`
      ]);
    }
    const isCsv = file.name.toLowerCase().endsWith(".csv");
    if (!isCsv) await ensureSheetJsLoaded();

    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = (e) => {
        try {
          let sheets = [];
          if (isCsv) {
            sheets = [{ name: "CSV", rows: parseCsvText(e.target.result), merges: [] }];
          } else if (typeof window.XLSX !== "undefined") {
            const wb = window.XLSX.read(new Uint8Array(e.target.result), {
              type: "array",
              codepage: 65001,
              cellDates: true
            });
            sheets = extractSmartSheetsFromWorkbook(wb, window.XLSX);
          } else {
            resolve(
              fail(
                ["Không tải được thư viện đọc file Excel (.xlsx). Vui lòng kiểm tra mạng hoặc lưu file dạng .CSV (UTF-8)."],
                ERROR_CODES.MODULE_LOAD_FAILED
              )
            );
            return;
          }
          resolve(createSmartRosterSession({ fileName: file.name, sheets }, tournament));
        } catch (err) {
          resolve(fail([`Không đọc được file "${file.name}": ${err.message}`]));
        }
      };
      reader.onerror = () => resolve(fail([`Lỗi đọc tệp "${file.name}".`]));
      if (isCsv) reader.readAsText(file, "utf-8");
      else reader.readAsArrayBuffer(file);
    });
  }
};
