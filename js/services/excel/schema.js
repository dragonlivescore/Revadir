/**
 * Schema, sanitization, SheetJS lazy loader & CSV/value parsers cho ExcelService.
 */

import { MatchPlayEngine } from "../../engines/match-play-engine.js";

export const SHEETJS_CDN_URL = "https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js";
export const SHEETJS_CDN_INTEGRITY = "sha384-EnyY0/GSHQGSxSgMwaIPzSESbqoOLSexfnSMN2AP+39Ckmn92stwABZynq1JyzdT";
export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_UPLOAD_ROWS = 2000;

let _sheetJsLoadPromise = null;

export function ensureSheetJsLoaded() {
  if (typeof window !== "undefined" && typeof window.XLSX !== "undefined") {
    return Promise.resolve(window.XLSX);
  }
  if (_sheetJsLoadPromise) return _sheetJsLoadPromise;

  _sheetJsLoadPromise = new Promise((resolve) => {
    if (typeof document === "undefined") {
      resolve(null);
      return;
    }
    const script = document.createElement("script");
    script.src = SHEETJS_CDN_URL;
    script.integrity = SHEETJS_CDN_INTEGRITY;
    script.crossOrigin = "anonymous";
    script.async = true;
    const timer = setTimeout(() => {
      _sheetJsLoadPromise = null;
      resolve(null);
    }, 12000);

    script.onload = () => {
      clearTimeout(timer);
      resolve(window.XLSX || null);
    };
    script.onerror = () => {
      clearTimeout(timer);
      _sheetJsLoadPromise = null;
      resolve(null);
    };
    document.head.appendChild(script);
  });

  return _sheetJsLoadPromise;
}

export function normalizeHeaderText(str) {
  return String(str == null ? "" : str)
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/\s+/g, " ");
}

export function sanitizeFileSlug(name) {
  return (
    String(name || "Golf_Tournament")
      .trim()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/đ/gi, "d")
      .replace(/[^a-zA-Z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 42) || "Golf_Tournament"
  );
}

/**
 * Chống thực thi công thức độc hại khi mở file `.xlsx` / `.csv` bằng Microsoft Excel.
 */
export function sanitizeSpreadsheetCell(cell) {
  if (cell === null || cell === undefined) return "";
  if (typeof cell === "number" || typeof cell === "boolean") return cell;
  const s = String(cell);
  if (/^[\t\r]/.test(s) || /^[=+\-@]/.test(s.trimStart())) {
    return `'${s}`;
  }
  return s;
}

export function sanitizeSheetRows(rows) {
  return rows.map((row) => row.map(sanitizeSpreadsheetCell));
}

/**
 * Chuẩn hóa ô Giờ Tee-off từ mọi định dạng của Excel (Date, float 0..1 như `0.270833`,
 * chuỗi `6:30:00 AM`, `6h30`...) về chuỗi gọn `HH:MM`.
 */
export function normalizeTeeTimeCell(rawVal) {
  if (rawVal === null || rawVal === undefined || rawVal === "") return "";

  if (rawVal instanceof Date && !Number.isNaN(rawVal.getTime())) {
    const hh = String(rawVal.getHours()).padStart(2, "0");
    const mm = String(rawVal.getMinutes()).padStart(2, "0");
    return `${hh}:${mm}`;
  }

  // Số thập phân ngày của Excel (VD: 06:30 -> 0.2708333333)
  const asNum = typeof rawVal === "number" ? rawVal : Number(String(rawVal).trim());
  if (Number.isFinite(asNum) && asNum >= 0 && asNum < 1 && String(rawVal).includes(".")) {
    const totalMinutes = Math.round(asNum * 24 * 60) % (24 * 60);
    const hh = String(Math.floor(totalMinutes / 60)).padStart(2, "0");
    const mm = String(totalMinutes % 60).padStart(2, "0");
    return `${hh}:${mm}`;
  }

  const s = String(rawVal).trim();
  const ampmMatch = s.match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)$/i);
  if (ampmMatch) {
    let h = parseInt(ampmMatch[1], 10);
    const m = ampmMatch[2];
    const mer = ampmMatch[3].toUpperCase();
    if (mer === "PM" && h < 12) h += 12;
    if (mer === "AM" && h === 12) h = 0;
    return `${String(h).padStart(2, "0")}:${m}`;
  }

  const hmMatch = s.match(/^(\d{1,2})\s*[:hH]\s*(\d{1,2})(?::\d{2})?$/);
  if (hmMatch) {
    const h = parseInt(hmMatch[1], 10);
    const m = parseInt(hmMatch[2], 10);
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59) {
      return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
    }
  }

  return s.slice(0, 20);
}

export function downloadCsvFallback(sheetData, fileNameCsv) {
  const safeRows = sanitizeSheetRows(sheetData);
  const csvLines = safeRows.map((row) =>
    row.map((cell) => `"${String(cell == null ? "" : cell).replace(/"/g, '""')}"`).join(",")
  );
  const blob = new Blob(["\uFEFF" + csvLines.join("\r\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileNameCsv;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

export function detectCsvDelimiter(sampleText) {
  const firstLines = String(sampleText || "")
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0)
    .slice(0, 15);
  if (firstLines.length === 0) return ",";
  const countOutsideQuotes = (line, ch) => {
    let c = 0;
    let inQ = false;
    for (let i = 0; i < line.length; i++) {
      if (line[i] === '"') inQ = !inQ;
      else if (!inQ && line[i] === ch) c++;
    }
    return c;
  };
  let bestDelim = ",";
  let bestScore = -1;
  for (const delim of [",", ";", "\t"]) {
    let linesWithDelim = 0;
    let totalCount = 0;
    const freqMap = new Map();
    for (const line of firstLines) {
      const cnt = countOutsideQuotes(line, delim);
      if (cnt >= 1) {
        linesWithDelim++;
        totalCount += cnt;
        freqMap.set(cnt, (freqMap.get(cnt) || 0) + 1);
      }
    }
    let maxModeFreq = 0;
    for (const f of freqMap.values()) {
      if (f > maxModeFreq) maxModeFreq = f;
    }
    const score = linesWithDelim * 4 + totalCount + (maxModeFreq >= 2 ? maxModeFreq * 6 : 0);
    if (score > bestScore) {
      bestScore = score;
      bestDelim = delim;
    }
  }
  return bestDelim;
}

export function parseCsvText(text) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  const clean = String(text || "").replace(/^\uFEFF/, "");
  const delimiter = detectCsvDelimiter(clean);

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    const next = clean[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = "";
    } else if (ch === "\r" && next === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      i++;
    } else if (ch === "\n" || ch === "\r") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

export function parseMatchSidePlayers(rawNames, rawHdcs, format) {
  const nameStr = String(rawNames || "").trim();
  const hdcStr = String(rawHdcs == null ? "" : rawHdcs).replace(/^'/, "").trim();

  const rawNameParts = nameStr
    .split(/\s*(?:&|\/|;|\||\n)\s*/)
    .map((s) => s.trim())
    .filter(Boolean);

  const rawHdcParts = hdcStr
    .split(/\s*(?:&|\/|;|,|\||\n)\s*/)
    .map((s) => s.trim())
    .filter((s) => s !== "");

  const count = format === "4B" ? 2 : 1;
  const players = [];

  for (let i = 0; i < count; i++) {
    let pName = rawNameParts[i] || "";
    let pHdc = rawHdcParts[i] !== undefined ? Number(rawHdcParts[i].replace(",", ".")) : NaN;
    let rawHdcProvided = rawHdcParts[i] !== undefined;

    // Chỉ coi số trong ngoặc cuối tên là HDC nếu nằm trong khoảng [-10..60] (tránh nhầm năm sinh VD "An (1985)")
    const inlineMatch = pName.match(/^(.*?)\(\s*([+-]?\d+(?:\.\d+)?)\s*\)\s*$/);
    if (inlineMatch) {
      const candidateHdc = Number(inlineMatch[2]);
      if (Number.isFinite(candidateHdc) && candidateHdc >= -10 && candidateHdc <= 60) {
        pName = inlineMatch[1].trim();
        if (!Number.isFinite(pHdc)) {
          pHdc = candidateHdc;
          rawHdcProvided = true;
        }
      }
    }

    const outOfBounds = rawHdcProvided && (!Number.isFinite(pHdc) || pHdc < -10 || pHdc > 60);

    players.push({
      name: pName,
      hdc: Number.isFinite(pHdc) && !outOfBounds ? Math.round(pHdc) : 0,
      invalidHdc: outOfBounds ? rawHdcParts[i] : null
    });
  }

  return players;
}

export function parseExplicitUpValue(rawUpCell, teamAName = "Đội A", teamBName = "Đội B") {
  const raw = String(rawUpCell == null ? "" : rawUpCell).trim();
  if (!raw) return { isAuto: true, value: null };
  const norm = normalizeHeaderText(raw);
  if (norm === "auto" || norm === "tu dong" || norm === "tudong") {
    return { isAuto: true, value: null };
  }
  if (norm.includes("danh dong") || norm === "0" || norm === "0 up" || norm === "scratch") {
    return { isAuto: false, value: 0 };
  }

  const directNum = Number(raw.replace(/^'/, "").replace(/\s*up\s*$/i, "").replace(",", "."));
  if (Number.isFinite(directNum)) {
    return { isAuto: false, value: MatchPlayEngine.roundHalf(directNum) };
  }

  const magMatch = raw.replace(",", ".").match(/([+-]?\d+(?:\.\d+)?)/);
  if (!magMatch) return { isAuto: true, value: null };
  const mag = Math.abs(Number(magMatch[1]));
  if (!Number.isFinite(mag)) return { isAuto: true, value: null };

  const normTeamA = normalizeHeaderText(teamAName);
  const normTeamB = normalizeHeaderText(teamBName);
  if (
    (normTeamB && norm.includes(normTeamB)) ||
    norm.includes("doi b") ||
    norm.includes("team b")
  ) {
    return { isAuto: false, value: -MatchPlayEngine.roundHalf(mag) };
  }
  if (
    (normTeamA && norm.includes(normTeamA)) ||
    norm.includes("doi a") ||
    norm.includes("team a")
  ) {
    return { isAuto: false, value: MatchPlayEngine.roundHalf(mag) };
  }
  if (norm.includes("lion")) {
    return { isAuto: false, value: -MatchPlayEngine.roundHalf(mag) };
  }
  if (norm.includes("tiger")) {
    return { isAuto: false, value: MatchPlayEngine.roundHalf(mag) };
  }

  return { isAuto: true, value: null };
}

export function parseSequentialPinPattern(rawPin) {
  const clean = String(rawPin ?? "")
    .replace(/^'/, "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "");
  if (!clean) return null;
  const m = clean.match(/^([A-Z_-]*)(\d+)$/);
  if (!m) return null;
  const prefix = m[1] || "";
  const digits = m[2];
  const num = parseInt(digits, 10);
  if (!Number.isFinite(num)) return null;
  return { prefix, num, width: Math.max(prefix ? digits.length : 3, digits.length) };
}

export function formatSequentialPin(prefix, num, width = 3) {
  const safeNum = Math.max(0, Math.round(Number(num) || 0));
  const padded = String(safeNum).padStart(Math.max(1, width), "0");
  return `${prefix || ""}${padded}`;
}

/**
 * Tự động điền mã PIN 3 số nối tiếp cho các Flight / Trận đấu để trống cột PIN:
 * - Kéo nối tiếp theo đầu số người dùng đặt ở 1–2 Flight đầu (VD: 101 -> 102, 103...; 201 -> 202, 203...).
 * - Nếu giữa danh sách người dùng đặt đầu số mới (VD: Flight 11 = 201), tự kéo nối tiếp 202, 203... từ đó trở đi.
 * - Nếu để trống toàn bộ cột PIN, mặc định đánh mã 3 chữ số bắt đầu từ `defaultStart` (101, 102...).
 */
export function fillSequentialPins(items, { defaultStart = 101, usedPins = new Set(), adminPin = "" } = {}) {
  const blocked = new Set(usedPins);
  const cleanAdminPin = String(adminPin || "").trim().toUpperCase();
  if (cleanAdminPin) blocked.add(cleanAdminPin);

  const list = Array.isArray(items) ? items : [];
  list.forEach((it) => {
    const p = String(it?.pin || "").trim().toUpperCase();
    if (p) blocked.add(p);
  });

  let cursor = { prefix: "", num: defaultStart - 1, width: 3 };
  const firstSeedIdx = list.findIndex((it) => parseSequentialPinPattern(it?.pin) !== null);
  if (firstSeedIdx > 0) {
    const seed = parseSequentialPinPattern(list[firstSeedIdx].pin);
    if (seed) {
      const inferredStart = seed.num - firstSeedIdx;
      cursor = {
        prefix: seed.prefix,
        num: inferredStart >= 1 ? inferredStart - 1 : defaultStart - 1,
        width: seed.width
      };
    }
  }

  const generated = [];
  list.forEach((it) => {
    const existing = String(it?.pin || "").trim().toUpperCase();
    if (existing) {
      const parsed = parseSequentialPinPattern(existing);
      if (parsed) {
        cursor = { prefix: parsed.prefix, num: parsed.num, width: parsed.width };
      }
      return;
    }

    let candidateNum = cursor.num + 1;
    let candidate = formatSequentialPin(cursor.prefix, candidateNum, cursor.width);
    let guard = 0;
    while (blocked.has(candidate) && guard < 10000) {
      candidateNum++;
      candidate = formatSequentialPin(cursor.prefix, candidateNum, cursor.width);
      guard++;
    }
    cursor.num = candidateNum;
    blocked.add(candidate);
    if (usedPins instanceof Set) usedPins.add(candidate);
    it.pin = candidate;
    generated.push(candidate);
  });

  return { count: generated.length, generated };
}

/**
 * Gợi ý mã PIN 3 số nối tiếp khi thêm Flight / Trận mới thủ công trên trang Admin.
 */
export function suggestNextSequentialPin(existingItems = [], { defaultStart = 101, adminPin = "" } = {}) {
  const blocked = new Set();
  const cleanAdmin = String(adminPin || "").trim().toUpperCase();
  if (cleanAdmin) blocked.add(cleanAdmin);

  const list = Array.isArray(existingItems) ? existingItems : [];
  list.forEach((it) => {
    const p = String(it?.pin || "").trim().toUpperCase();
    if (p) blocked.add(p);
  });

  let cursor = { prefix: "", num: defaultStart - 1, width: 3 };
  for (let i = list.length - 1; i >= 0; i--) {
    const parsed = parseSequentialPinPattern(list[i]?.pin);
    if (parsed) {
      cursor = parsed;
      break;
    }
  }

  let candidateNum = cursor.num + 1;
  let candidate = formatSequentialPin(cursor.prefix, candidateNum, cursor.width);
  let guard = 0;
  while (blocked.has(candidate) && guard < 10000) {
    candidateNum++;
    candidate = formatSequentialPin(cursor.prefix, candidateNum, cursor.width);
    guard++;
  }
  return candidate;
}
