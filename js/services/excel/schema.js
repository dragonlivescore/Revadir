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
    // Mốc thời gian Excel (1899-12-30 UTC): dùng UTC để tránh lệch giờ LMT địa phương (+07:06:30 ở VN)
    const isExcelEpochDate = rawVal.getUTCFullYear() <= 1901;
    const hh = String(isExcelEpochDate ? rawVal.getUTCHours() : rawVal.getHours()).padStart(2, "0");
    const mm = String(isExcelEpochDate ? rawVal.getUTCMinutes() : rawVal.getMinutes()).padStart(2, "0");
    return `${hh}:${mm}`;
  }

  // Số thập phân ngày hoặc serial datetime của Excel (VD: 0 -> 00:00, 0.270833 -> 06:30, 45382.270833 -> 06:30)
  const rawStr = String(rawVal).trim();
  const asNum = typeof rawVal === "number" ? rawVal : Number(rawStr);
  if (Number.isFinite(asNum)) {
    if (typeof rawVal === "number" && asNum === 0) {
      return "00:00";
    }
    const isDayFraction = asNum >= 0 && asNum < 1 && rawStr.includes(".");
    const isSerialDatetime =
      asNum >= 20000 && asNum <= 80000 && (typeof rawVal === "number" || rawStr.includes("."));
    if (isDayFraction || isSerialDatetime) {
      const frac = asNum - Math.floor(asNum);
      const totalMinutes = Math.round(frac * 24 * 60) % (24 * 60);
      const hh = String(Math.floor(totalMinutes / 60)).padStart(2, "0");
      const mm = String(totalMinutes % 60).padStart(2, "0");
      return `${hh}:${mm}`;
    }
  }

  const s = rawStr;
  const dateTimeMatch = s.match(/^\d{1,4}[\/\-]\d{1,2}[\/\-]\d{1,4}[\sT]+(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (dateTimeMatch) {
    return `${String(parseInt(dateTimeMatch[1], 10)).padStart(2, "0")}:${dateTimeMatch[2]}`;
  }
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

export {
  parseSequentialPinPattern,
  formatSequentialPin,
  fillSequentialPins,
  suggestNextSequentialPin
} from "../../utils/sequential-pin.js";
