/**
 * ============================================================================
 * ENGINE THUẦN: KHỚP GOLFER & ĐỐI CHIẾU THẺ ĐIỂM GIẤY 3 TẦNG
 * ============================================================================
 * - 100% JavaScript thuần (0 DOM, 0 mạng, 0 circular import).
 * - Chỉ import cấu hình sân từ `../../config/courses.js`.
 * - Được gói trong chunk lazy `admin-ui` (không tăng dung lượng `core-shell`).
 * - Mọi đối chiếu luôn dùng khóa số hố thực in trên thẻ (`"1".."27"`) để không
 *   bao giờ tráo Front 9 / Back 9 trên tổ hợp sân `CA` (Hố 19–27 rồi 1–9).
 */

import {
  NINE_HOLE_COURSES,
  COURSE_COMBINATIONS,
  normalizeCourseComboId,
  getCourseData
} from "../../config/courses.js";

const PANEL_CODES = ["A", "B", "C"];
const PANEL_HOLE_RANGES = {
  A: { min: 1, max: 9 },
  B: { min: 10, max: 18 },
  C: { min: 19, max: 27 }
};

const HONORIFIC_PREFIXES = new Set([
  "MR",
  "MRS",
  "MS",
  "MISS",
  "DR",
  "PROF",
  "ANH",
  "CHI",
  "ONG",
  "BA",
  "GOLFER"
]);

const MAX_ROSTER_HINTS = 250;
const GROSS_MIN = 1;
const GROSS_MAX = 25;
const OVER_MIN = -4;
const OVER_MAX = 25;

function clampNullableInt(raw, min, max) {
  if (raw === null || raw === undefined || raw === "" || typeof raw === "boolean") {
    return null;
  }
  const num = Number(raw);
  if (!Number.isFinite(num)) return null;
  const rounded = Math.round(num);
  if (rounded < min || rounded > max) return null;
  return rounded;
}

function cleanText(raw, maxLen = 120) {
  return String(raw ?? "")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

function findPanelForHole(holeNum) {
  if (holeNum >= 1 && holeNum <= 9) return "A";
  if (holeNum >= 10 && holeNum <= 18) return "B";
  if (holeNum >= 19 && holeNum <= 27) return "C";
  return null;
}

function getPanelParMap(panelCode) {
  const nine = NINE_HOLE_COURSES[panelCode];
  const map = new Map();
  if (!nine || !Array.isArray(nine.holes)) return map;
  for (const h of nine.holes) {
    map.set(h.holeNumber, h.par);
  }
  return map;
}

function getExpectedPanelsForCombo(comboId) {
  const combo = COURSE_COMBINATIONS[comboId] || COURSE_COMBINATIONS.AB;
  return [combo.frontNineCode, combo.backNineCode];
}

function panelSetsEqual(panelsA, panelsB) {
  if (!Array.isArray(panelsA) || !Array.isArray(panelsB)) return false;
  const setA = new Set(panelsA);
  const setB = new Set(panelsB);
  if (setA.size !== setB.size || setA.size === 0) return false;
  for (const code of setA) {
    if (!setB.has(code)) return false;
  }
  return true;
}

function readValidLiveGross(flight, playerId, holeNumber) {
  if (!flight || !playerId) return null;
  const scoresByPlayer = flight.scores && typeof flight.scores === "object" ? flight.scores[playerId] : null;
  if (!scoresByPlayer || typeof scoresByPlayer !== "object") return null;
  const raw = scoresByPlayer[String(holeNumber)];
  return clampNullableInt(raw, GROSS_MIN, GROSS_MAX);
}

/**
 * Chuẩn hóa giá trị ô dòng `Over` trên thẻ giấy.
 * - `0`, `"0"`, `"+0"`, `"-0"`, `"-"`, `"E"`, `"EVEN"`, `"PAR"` → `0`
 * - `"+2"`, `"2"`, `2` → `2`
 * - `"-1"`, `"−1"`, `-1` → `-1`
 * - Rỗng hoặc ngoài biên `[-4, 25]` → `null`
 */
export function normalizeOverCellValue(raw) {
  if (raw === null || raw === undefined || typeof raw === "boolean") {
    return null;
  }
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) return null;
    const rounded = Math.round(raw);
    return rounded >= OVER_MIN && rounded <= OVER_MAX ? rounded : null;
  }
  const str = String(raw)
    .trim()
    .toUpperCase()
    .replace(/[−–—]/g, "-");
  if (!str) return null;
  if (str === "-" || str === "E" || str === "EVEN" || str === "PAR" || str === "+0" || str === "-0") {
    return 0;
  }
  if (!/^[+-]?\d+$/.test(str)) return null;
  const parsed = Number.parseInt(str, 10);
  if (!Number.isFinite(parsed) || parsed < OVER_MIN || parsed > OVER_MAX) {
    return null;
  }
  return parsed === 0 ? 0 : parsed;
}

/**
 * Làm sạch dữ liệu JSON trích xuất từ Worker Gemini, chuẩn hóa theo 3 cụm sân A/B/C
 * và sinh các bản đồ tra cứu trực tiếp theo khóa số hố thực in trên thẻ (`"1".."27"`).
 */
export function normalizeScannedExtraction(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const rawOrientation = Number(src.orientationDegrees);
  const orientationDegrees = [0, 90, 180, 270].includes(rawOrientation) ? rawOrientation : 0;

  const panelsSrc = src.panels && typeof src.panels === "object" ? src.panels : {};
  const panels = {};
  const cardGrossByHole = {};
  const cardOverByHole = {};
  const cardUncertainByHole = {};
  const activePanels = [];

  for (const code of PANEL_CODES) {
    const range = PANEL_HOLE_RANGES[code];
    const pSrc = panelsSrc[code] && typeof panelsSrc[code] === "object" ? panelsSrc[code] : {};
    const rawHoles = Array.isArray(pSrc.holes) ? pSrc.holes : [];
    const holeMap = new Map();

    for (let i = 0; i < rawHoles.length; i++) {
      const item = rawHoles[i];
      if (!item || typeof item !== "object") continue;
      const holeNum = clampNullableInt(item.hole, range.min, range.max);
      if (holeNum === null || holeMap.has(holeNum)) continue;
      const gross = clampNullableInt(item.gross, GROSS_MIN, GROSS_MAX);
      const over = normalizeOverCellValue(item.over);
      const uncertain = Boolean(item.uncertain);
      holeMap.set(holeNum, { hole: holeNum, gross, over, uncertain });
    }

    const holes = Array.from(holeMap.values()).sort((a, b) => a.hole - b.hole);
    const hasAnyValue = holes.some((h) => h.gross !== null || h.over !== null);
    const hasScores = Boolean(pSrc.hasScores) && hasAnyValue;

    if (hasScores) {
      activePanels.push(code);
      for (const h of holes) {
        const key = String(h.hole);
        if (h.gross !== null) cardGrossByHole[key] = h.gross;
        if (h.over !== null) cardOverByHole[key] = h.over;
        if (h.uncertain) cardUncertainByHole[key] = true;
      }
    }

    panels[code] = {
      hasScores,
      holes: hasScores ? holes : [],
      writtenGrossTotal: hasScores ? clampNullableInt(pSrc.writtenGrossTotal, 9, 225) : null,
      writtenOverTotal: hasScores ? clampNullableInt(pSrc.writtenOverTotal, -36, 189) : null
    };
  }

  const notes = (Array.isArray(src.notes) ? src.notes : [])
    .map((n) => cleanText(n, 200))
    .filter(Boolean)
    .slice(0, 10);

  return {
    orientationDegrees,
    stickerPlayerNameRaw: cleanText(src.stickerPlayerNameRaw, 120),
    stickerPlayerNameLatin: cleanText(src.stickerPlayerNameLatin, 100),
    stickerFlightNumber: clampNullableInt(src.stickerFlightNumber, 1, 999),
    handwrittenCaddieCode: cleanText(src.handwrittenCaddieCode, 40),
    handwrittenHdc: clampNullableInt(src.handwrittenHdc, -10, 60),
    suggestedPlayerId: cleanText(src.suggestedPlayerId, 80),
    activePanels,
    panels,
    cardGrossByHole,
    cardOverByHole,
    cardUncertainByHole,
    writtenGrandGrossTotal: clampNullableInt(src.writtenGrandGrossTotal, 18, 450),
    writtenGrandOverTotal: clampNullableInt(src.writtenGrandOverTotal, -72, 378),
    notes
  };
}

/**
 * Tạo danh sách gợi ý golfer siêu gọn gửi kèm lên Worker (`<= 250` người).
 * Chỉ chứa `{ id, name, fl, combo }` — tuyệt đối không kèm PIN, scores hay auditLog.
 * Ưu tiên golfer chưa bị OB/excluded và chưa đánh dấu `paperVerifiedAt > 0` lên đầu.
 */
export function buildCompactRosterHints(flights = [], settings = {}) {
  const defaultCombo = normalizeCourseComboId(settings?.courseCombo || "AB", "AB");
  const rows = [];
  const flightList = Array.isArray(flights) ? flights : [];

  for (let fi = 0; fi < flightList.length; fi++) {
    const fl = flightList[fi];
    if (!fl || typeof fl !== "object") continue;
    const flNum = clampNullableInt(fl.flightNumber ?? fl.order, 1, 999);
    const combo = normalizeCourseComboId(fl.courseCombo || defaultCombo, defaultCombo);
    const players = Array.isArray(fl.players) ? fl.players : [];

    for (let pi = 0; pi < players.length; pi++) {
      const p = players[pi];
      if (!p || typeof p !== "object") continue;
      const id = cleanText(p.id, 80);
      const name = cleanText(p.name, 100);
      if (!id || !name) continue;
      const excluded = Boolean(p.excluded === true);
      const verified = Number(p.paperVerifiedAt) > 0;
      const priority = excluded ? 2 : verified ? 1 : 0;
      rows.push({
        priority,
        flightOrder: flNum ?? 9999,
        playerOrder: pi,
        hint: { id, name, fl: flNum, combo }
      });
    }
  }

  rows.sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    if (a.flightOrder !== b.flightOrder) return a.flightOrder - b.flightOrder;
    return a.playerOrder - b.playerOrder;
  });

  return rows.slice(0, MAX_ROSTER_HINTS).map((item) => item.hint);
}

/**
 * Tách và chuẩn hóa chuỗi tên golfer đa ngôn ngữ (Hangul Hàn + Latinh/Tiếng Việt bỏ dấu).
 */
export function normalizeGolferIdentity(rawName) {
  const source = String(rawName || "").trim();
  const hangulTokens = source.match(/[\uAC00-\uD7AF]+/g) || [];

  const withoutHangul = source.replace(/[\uAC00-\uD7AF]+/g, " ");
  const asciiUpper = withoutHangul
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9\s]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  const rawTokens = asciiUpper ? asciiUpper.split(" ").filter(Boolean) : [];
  let startIdx = 0;
  while (startIdx < rawTokens.length && HONORIFIC_PREFIXES.has(rawTokens[startIdx])) {
    startIdx++;
  }
  const latinTokens = rawTokens.slice(startIdx);

  return {
    hangulTokens,
    latinTokens,
    latinKeySorted: [...latinTokens].sort().join(" ")
  };
}

function scoreLatinTokenOverlap(scanTokens, rosterTokens) {
  if (!scanTokens.length || !rosterTokens.length) return 0;

  const scanSet = new Set(scanTokens);
  const rosterSet = new Set(rosterTokens);

  // Khớp chính xác tập hợp token (không phân biệt thứ tự họ–tên / dấu phẩy)
  if (scanSet.size === rosterSet.size) {
    let allExact = true;
    for (const tok of scanSet) {
      if (!rosterSet.has(tok)) {
        allExact = false;
        break;
      }
    }
    if (allExact) return 60;
  }

  // Khớp một phần theo tỉ lệ Jaccard + hỗ trợ tiền tố viết tắt (vd: "NG" cho "NGUYEN")
  const matchedScan = new Set();
  const matchedRoster = new Set();
  let weightedMatches = 0;

  for (let i = 0; i < scanTokens.length; i++) {
    const st = scanTokens[i];
    for (let j = 0; j < rosterTokens.length; j++) {
      if (matchedRoster.has(j)) continue;
      if (st === rosterTokens[j]) {
        matchedScan.add(i);
        matchedRoster.add(j);
        weightedMatches += 1;
        break;
      }
    }
  }

  for (let i = 0; i < scanTokens.length; i++) {
    if (matchedScan.has(i)) continue;
    const st = scanTokens[i];
    for (let j = 0; j < rosterTokens.length; j++) {
      if (matchedRoster.has(j)) continue;
      const rt = rosterTokens[j];
      const shorter = st.length <= rt.length ? st : rt;
      const longer = st.length <= rt.length ? rt : st;
      if (shorter.length >= 2 && longer.startsWith(shorter)) {
        matchedScan.add(i);
        matchedRoster.add(j);
        weightedMatches += 0.65;
        break;
      }
    }
  }

  if (weightedMatches <= 0) return 0;
  const unionSize = scanTokens.length + rosterTokens.length - matchedScan.size;
  const jaccard = unionSize > 0 ? weightedMatches / unionSize : 0;
  return Math.min(45, Math.round(jaccard * 45));
}

function scoreHangulOverlap(scanTokens, rosterTokens) {
  if (!scanTokens.length || !rosterTokens.length) return 0;
  const scanJoined = scanTokens.join("");
  const rosterJoined = rosterTokens.join("");
  if (scanJoined.length >= 2 && rosterJoined.length >= 2 && scanJoined === rosterJoined) {
    return 60;
  }
  const rosterSet = new Set(rosterTokens);
  for (const tok of scanTokens) {
    if (tok.length >= 2 && rosterSet.has(tok)) {
      return 60;
    }
  }
  return 0;
}

/**
 * Thuật toán khớp golfer đa ngôn ngữ (Hangul + Tiếng Việt bỏ dấu + Tiếng Anh đảo họ tên
 * + Flight number + cụm sân `activePanels` + gợi ý `suggestedPlayerId`).
 */
export function matchScannedGolferToRoster(extracted, flights = [], settings = {}) {
  const ext = normalizeScannedExtraction(extracted);
  const defaultCombo = normalizeCourseComboId(settings?.courseCombo || "AB", "AB");

  const scanRawIdentity = normalizeGolferIdentity(ext.stickerPlayerNameRaw);
  const scanLatinIdentity = normalizeGolferIdentity(ext.stickerPlayerNameLatin);
  const scanHangulTokens =
    scanRawIdentity.hangulTokens.length > 0 ? scanRawIdentity.hangulTokens : scanLatinIdentity.hangulTokens;
  const scanLatinTokens =
    scanLatinIdentity.latinTokens.length > 0 ? scanLatinIdentity.latinTokens : scanRawIdentity.latinTokens;

  const scored = [];
  const flightList = Array.isArray(flights) ? flights : [];

  for (let fi = 0; fi < flightList.length; fi++) {
    const fl = flightList[fi];
    if (!fl || typeof fl !== "object") continue;
    const flNum = clampNullableInt(fl.flightNumber ?? fl.order, 1, 999);
    const comboId = normalizeCourseComboId(fl.courseCombo || defaultCombo, defaultCombo);
    const expectedPanels = getExpectedPanelsForCombo(comboId);
    const players = Array.isArray(fl.players) ? fl.players : [];

    for (let pi = 0; pi < players.length; pi++) {
      const p = players[pi];
      if (!p || typeof p !== "object" || !p.id) continue;

      const rosterId = normalizeGolferIdentity(p.name);
      const hangulScore = scoreHangulOverlap(scanHangulTokens, rosterId.hangulTokens);
      const latinScore = scoreLatinTokenOverlap(scanLatinTokens, rosterId.latinTokens);
      const nameScore = Math.max(hangulScore, latinScore);

      let score = nameScore;
      const reasons = [];

      if (hangulScore === 60) reasons.push("Khớp tên tiếng Hàn");
      else if (latinScore === 60) reasons.push("Khớp tên chính xác");
      else if (latinScore > 0) reasons.push("Khớp tên một phần");

      if (ext.stickerFlightNumber !== null && flNum !== null) {
        if (ext.stickerFlightNumber === flNum) {
          score += 25;
          reasons.push(`Trùng FL ${flNum}`);
        } else {
          score -= 15;
          reasons.push(`Lệch FL (${ext.stickerFlightNumber} ≠ ${flNum})`);
        }
      }

      if (ext.activePanels.length > 0 && panelSetsEqual(ext.activePanels, expectedPanels)) {
        score += 10;
        reasons.push(`Khớp sân ${comboId}`);
      }

      if (ext.suggestedPlayerId && String(p.id) === ext.suggestedPlayerId) {
        score += 10;
        reasons.push("AI gợi ý");
      }

      if (!(Number(p.paperVerifiedAt) > 0)) {
        score += 3;
      }

      scored.push({
        flight: fl,
        player: p,
        score,
        nameScore,
        comboId,
        flightNumber: flNum,
        reasons
      });
    }
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.nameScore !== a.nameScore) return b.nameScore - a.nameScore;
    return String(a.player.name || "").localeCompare(String(b.player.name || ""));
  });

  const top = scored[0] || null;
  const second = scored[1] || null;
  const gap = top && second ? top.score - second.score : top ? top.score : 0;

  let confidence = "low";
  let matchedFlight = null;
  let matchedPlayer = null;

  if (top && top.score >= 70 && (!second || gap >= 15)) {
    confidence = "high";
    matchedFlight = top.flight;
    matchedPlayer = top.player;
  } else if (top && top.score >= 45) {
    confidence = "medium";
    matchedFlight = top.flight;
    matchedPlayer = top.player;
  }

  return {
    matchedFlight,
    matchedPlayer,
    confidence,
    candidates: scored.slice(0, 8)
  };
}

/**
 * Đối chiếu thẻ điểm giấy đã trích xuất với cấu hình sân `courses.js` và Live Score hiện tại.
 * - Tầng 1: kiểm `Gross - Par == Over` và tam giác hóa `over_pen_slip` vs `gross_conflict`.
 * - Tầng 2: kiểm tổng chặng 9 hố `TOTAL` & tổng 18 hố.
 * - Tầng 3: kiểm khớp `courseCombo` và đối chiếu từng hố theo khóa số hố `"1".."27"`.
 */
export function reconcileScannedScorecard({
  extracted,
  flight = null,
  player = null,
  settings = {},
  matchConfidence = "high"
} = {}) {
  const ext = normalizeScannedExtraction(extracted);
  const inferredCombo =
    ext.activePanels.length === 2
      ? ext.activePanels.includes("A") && ext.activePanels.includes("B")
        ? "AB"
        : ext.activePanels.includes("B") && ext.activePanels.includes("C")
          ? "BC"
          : "CA"
      : settings?.courseCombo || "AB";

  const comboId = normalizeCourseComboId(flight?.courseCombo || inferredCombo, "AB");
  const course = getCourseData(comboId);
  const expectedPanels = [course.frontNine.code, course.backNine.code];

  const courseComboMismatch =
    Boolean(flight) &&
    ext.activePanels.length > 0 &&
    (ext.activePanels.some((code) => !expectedPanels.includes(code)) ||
      ext.activePanels.length !== expectedPanels.length);

  // Tầng 1 & Tầng 2 cho từng cụm 9 hố trong `expectedPanels`
  const panelChecks = {};
  const holeFlagByNumber = {};
  let allExpectedPanelsCompleteAndExact = true;

  for (const panelCode of expectedPanels) {
    const panel = ext.panels[panelCode];
    const parMap = getPanelParMap(panelCode);
    const range = PANEL_HOLE_RANGES[panelCode];
    const panelParTotal = NINE_HOLE_COURSES[panelCode]?.parTotal || 36;

    let filledGrossCount = 0;
    let computedGross = 0;
    let computedOver = 0;
    let hasAllOver = true;

    for (let hNum = range.min; hNum <= range.max; hNum++) {
      const key = String(hNum);
      const gross = Object.prototype.hasOwnProperty.call(ext.cardGrossByHole, key)
        ? ext.cardGrossByHole[key]
        : null;
      const over = Object.prototype.hasOwnProperty.call(ext.cardOverByHole, key)
        ? ext.cardOverByHole[key]
        : null;
      if (gross !== null) {
        filledGrossCount++;
        computedGross += gross;
      }
      if (over !== null) {
        computedOver += over;
      } else {
        hasAllOver = false;
      }
    }

    const missingHolesCount = 9 - filledGrossCount;
    const computedGrossTotal = missingHolesCount === 0 ? computedGross : null;
    const computedOverTotal = hasAllOver ? computedOver : null;
    const writtenGrossTotal = panel ? panel.writtenGrossTotal : null;
    const writtenOverTotal = panel ? panel.writtenOverTotal : null;

    const grossSumMatchesWritten =
      computedGrossTotal !== null && writtenGrossTotal !== null && computedGrossTotal === writtenGrossTotal;
    const grossSumMismatch =
      computedGrossTotal !== null && writtenGrossTotal !== null && computedGrossTotal !== writtenGrossTotal;

    const writtenTotalsConsistent =
      writtenOverTotal === null || (writtenGrossTotal !== null && writtenGrossTotal - panelParTotal === writtenOverTotal);

    const canTriangulateOverSlip = grossSumMatchesWritten && writtenTotalsConsistent;

    if (missingHolesCount > 0 || !grossSumMatchesWritten) {
      allExpectedPanelsCompleteAndExact = false;
    }

    const overPenSlipHoles = [];
    const grossConflictHoles = [];
    const uncertainHoles = [];

    for (let hNum = range.min; hNum <= range.max; hNum++) {
      const key = String(hNum);
      const par = parMap.get(hNum) ?? 4;
      const gross = Object.prototype.hasOwnProperty.call(ext.cardGrossByHole, key)
        ? ext.cardGrossByHole[key]
        : null;
      const over = Object.prototype.hasOwnProperty.call(ext.cardOverByHole, key)
        ? ext.cardOverByHole[key]
        : null;
      const uncertain = Boolean(ext.cardUncertainByHole[key]);

      let holeFlag = "ok";
      if (gross !== null && over !== null && gross - par !== over) {
        if (canTriangulateOverSlip) {
          holeFlag = "over_pen_slip";
          overPenSlipHoles.push(hNum);
        } else {
          holeFlag = "gross_conflict";
          grossConflictHoles.push(hNum);
        }
      } else if (uncertain) {
        holeFlag = "uncertain";
        uncertainHoles.push(hNum);
      }
      holeFlagByNumber[hNum] = holeFlag;
    }

    panelChecks[panelCode] = {
      panelCode,
      parTotal: panelParTotal,
      filledGrossCount,
      missingHolesCount,
      computedGrossTotal,
      computedOverTotal,
      writtenGrossTotal,
      writtenOverTotal,
      grossSumMatchesWritten,
      grossSumMismatch,
      overPenSlipHoles,
      grossConflictHoles,
      uncertainHoles
    };
  }

  // Tổng 18 hố
  const frontCheck = panelChecks[expectedPanels[0]];
  const backCheck = panelChecks[expectedPanels[1]];
  const computedGrandGross =
    frontCheck.computedGrossTotal !== null && backCheck.computedGrossTotal !== null
      ? frontCheck.computedGrossTotal + backCheck.computedGrossTotal
      : null;
  const computedGrandOver =
    computedGrandGross !== null ? computedGrandGross - course.totalPar : null;

  let grandTotalFlag = "ok";
  if (
    computedGrandGross !== null &&
    ext.writtenGrandGrossTotal !== null &&
    computedGrandGross !== ext.writtenGrandGrossTotal
  ) {
    grandTotalFlag = allExpectedPanelsCompleteAndExact ? "grand_total_note" : "grand_total_mismatch";
  }

  // Tầng 3 — Duyệt đúng thứ tự 18 hố của `course.holes` (CA: 19–27 rồi 1–9)
  const holeComparisons = [];
  const holePatchesForApply = {};
  const diffValueHoles = [];
  const fillBlankLiveHoles = [];
  const missingOnCardHoles = [];
  const overPenSlipHoles = [];
  const grossConflictHoles = [];
  const uncertainHoles = [];

  for (const h of course.holes) {
    const hNum = h.holeNumber;
    const key = String(hNum);
    const cardGross = Object.prototype.hasOwnProperty.call(ext.cardGrossByHole, key)
      ? ext.cardGrossByHole[key]
      : null;
    const cardOver = Object.prototype.hasOwnProperty.call(ext.cardOverByHole, key)
      ? ext.cardOverByHole[key]
      : null;
    const uncertain = Boolean(ext.cardUncertainByHole[key]);
    const liveGross = player ? readValidLiveGross(flight, player.id, hNum) : null;
    const expectedOver = cardGross !== null ? cardGross - h.par : null;
    const holeFlag = holeFlagByNumber[hNum] || (uncertain ? "uncertain" : "ok");

    if (holeFlag === "over_pen_slip") overPenSlipHoles.push(hNum);
    else if (holeFlag === "gross_conflict") grossConflictHoles.push(hNum);
    else if (holeFlag === "uncertain") uncertainHoles.push(hNum);

    let diffKind = "same";
    if (cardGross === null) {
      diffKind = "missing_on_card";
      missingOnCardHoles.push(hNum);
    } else if (liveGross === null) {
      diffKind = "fill_blank_live";
      fillBlankLiveHoles.push(hNum);
    } else if (cardGross !== liveGross) {
      diffKind = "diff_value";
      diffValueHoles.push(hNum);
    }

    if (player && player.id && cardGross !== null && (diffKind === "diff_value" || diffKind === "fill_blank_live")) {
      holePatchesForApply[key] = { [player.id]: cardGross };
    }

    holeComparisons.push({
      holeNumber: hNum,
      par: h.par,
      nineCode: h.nineCode,
      half: h.half,
      liveGross,
      cardGross,
      cardOver,
      expectedOver,
      uncertain,
      holeFlag,
      diffKind
    });
  }

  const panelGrossSumMismatchPanels = expectedPanels.filter((c) => panelChecks[c].grossSumMismatch);
  const missingPanelHolesCount = frontCheck.missingHolesCount + backCheck.missingHolesCount;
  const applyHoleCount = Object.keys(holePatchesForApply).length;
  const missingIdentity = !flight || !player || matchConfidence === "low";

  // Phân nhóm trạng thái duyệt
  let status = "MATCH_CLEAN";
  if (
    missingIdentity ||
    courseComboMismatch ||
    diffValueHoles.length > 0 ||
    fillBlankLiveHoles.length > 0 ||
    missingOnCardHoles.length > 0 ||
    grossConflictHoles.length > 0 ||
    panelGrossSumMismatchPanels.length > 0 ||
    grandTotalFlag === "grand_total_mismatch"
  ) {
    status = "DIFF_ACTION";
  } else if (
    matchConfidence === "medium" ||
    overPenSlipHoles.length > 0 ||
    uncertainHoles.length > 0 ||
    grandTotalFlag === "grand_total_note"
  ) {
    status = "WARN_REVIEW";
  }

  // Thông điệp tóm tắt tiếng Việt ngắn gọn
  const summaryDetails = [];
  if (missingIdentity) {
    summaryDetails.push("Chưa định danh chắc chắn golfer — vui lòng chọn golfer trước khi xác nhận.");
  } else if (matchConfidence === "medium") {
    summaryDetails.push("Độ tin cậy khớp tên ở mức trung bình — vui lòng liếc kiểm tra lại tên golfer.");
  }

  if (courseComboMismatch) {
    summaryDetails.push(
      `Lệch cụm sân: Flight đăng ký sân ${comboId} (${expectedPanels.join("+")}) nhưng thẻ ghi điểm ở cụm ${ext.activePanels.join("+")}.`
    );
  }
  if (diffValueHoles.length > 0) {
    summaryDetails.push(`Lệch điểm so với Live Score tại hố: ${diffValueHoles.join(", ")}.`);
  }
  if (fillBlankLiveHoles.length > 0) {
    summaryDetails.push(`Live Score còn trống tại hố: ${fillBlankLiveHoles.join(", ")} (có điểm trên thẻ giấy).`);
  }
  if (missingOnCardHoles.length > 0) {
    summaryDetails.push(`Thẻ giấy thiếu điểm tại hố: ${missingOnCardHoles.join(", ")}.`);
  }
  if (grossConflictHoles.length > 0) {
    summaryDetails.push(`Nghi ngờ đọc nhầm chữ số hoặc cộng sai tổng tại hố: ${grossConflictHoles.join(", ")}.`);
  }
  for (const code of panelGrossSumMismatchPanels) {
    const pc = panelChecks[code];
    const diff = pc.computedGrossTotal - pc.writtenGrossTotal;
    const sign = diff > 0 ? `+${diff}` : String(diff);
    summaryDetails.push(
      `Tổng Sân ${code} lệch: cộng 9 hố = ${pc.computedGrossTotal}, ghi tay = ${pc.writtenGrossTotal} (${sign}).`
    );
  }
  if (grandTotalFlag === "grand_total_mismatch") {
    summaryDetails.push(
      `Tổng 18 hố lệch: cộng 18 hố = ${computedGrandGross}, ghi tay = ${ext.writtenGrandGrossTotal}.`
    );
  } else if (grandTotalFlag === "grand_total_note") {
    summaryDetails.push(
      `Hai cụm 9 hố đều khớp, riêng tổng 18 hố ghi tay là ${ext.writtenGrandGrossTotal} (cộng đúng = ${computedGrandGross}).`
    );
  }
  if (overPenSlipHoles.length > 0) {
    summaryDetails.push(
      `Lưu ý: Caddie ghi nhầm dòng Over tại hố ${overPenSlipHoles.join(", ")} (Gross vẫn khớp tổng 9 hố).`
    );
  }
  if (uncertainHoles.length > 0) {
    summaryDetails.push(`Có nét chữ mờ/gạch xóa cần lưu ý tại hố: ${uncertainHoles.join(", ")}.`);
  }

  if (summaryDetails.length === 0) {
    summaryDetails.push("Khớp 100% toàn bộ 18 hố giữa thẻ giấy và Live Score.");
  }

  let summaryBadgeText = "Khớp 100% (18/18 hố)";
  if (status === "DIFF_ACTION") {
    if (missingIdentity) summaryBadgeText = "Cần chọn golfer";
    else if (courseComboMismatch) summaryBadgeText = "Lệch cụm sân";
    else if (diffValueHoles.length > 0) summaryBadgeText = `Lệch ${diffValueHoles.length} hố so với Live`;
    else if (fillBlankLiveHoles.length > 0) summaryBadgeText = `Bổ sung ${fillBlankLiveHoles.length} hố còn trống`;
    else if (missingPanelHolesCount > 0) summaryBadgeText = `Thiếu ${missingPanelHolesCount} hố trên thẻ`;
    else summaryBadgeText = "Cần kiểm tra lệch số";
  } else if (status === "WARN_REVIEW") {
    if (overPenSlipHoles.length > 0) {
      summaryBadgeText = `Khớp Gross 18/18 • Nhầm Over hố ${overPenSlipHoles.join(", ")}`;
    } else if (uncertainHoles.length > 0) {
      summaryBadgeText = `Khớp Gross 18/18 • Lưu ý hố ${uncertainHoles.join(", ")}`;
    } else if (grandTotalFlag === "grand_total_note") {
      summaryBadgeText = "Khớp Gross 18/18 • Lưu ý tổng 18 hố";
    } else {
      summaryBadgeText = "Khớp Gross 18/18 • Xác nhận tên";
    }
  }

  return {
    status,
    comboId,
    expectedPanels,
    matchConfidence,
    summaryBadgeText,
    summaryDetails,
    flags: {
      missingIdentity,
      courseComboMismatch,
      grandTotalFlag,
      panelGrossSumMismatchPanels,
      overPenSlipHoles,
      grossConflictHoles,
      uncertainHoles,
      diffValueHoles,
      fillBlankLiveHoles,
      missingOnCardHoles
    },
    panelChecks,
    totals: {
      computedGrandGross,
      computedGrandOver,
      writtenGrandGrossTotal: ext.writtenGrandGrossTotal,
      writtenGrandOverTotal: ext.writtenGrandOverTotal,
      courseParTotal: course.totalPar
    },
    holeComparisons,
    holePatchesForApply,
    applyHoleCount,
    _context: {
      extracted: ext,
      flight,
      player,
      settings,
      matchConfidence
    }
  };
}

/**
 * Tái tính đối chiếu 3 tầng ngay lập tức khi Admin chạm sửa trực tiếp 1 ô `Gross`
 * trên giao diện duyệt (copy-on-write, không mutate dữ liệu cũ, không gọi lại AI).
 */
export function recomputeReconciliationWithEditedCardGross(reconciliation, holeNumber, newGrossValue) {
  const ctx = reconciliation && reconciliation._context ? reconciliation._context : null;
  if (!ctx) return reconciliation;

  const hNum = clampNullableInt(holeNumber, 1, 27);
  const panelCode = hNum !== null ? findPanelForHole(hNum) : null;
  if (!panelCode) return reconciliation;

  const nextGross = clampNullableInt(newGrossValue, GROSS_MIN, GROSS_MAX);
  const prevExt = ctx.extracted;
  const prevPanel = prevExt.panels[panelCode];
  const prevHoles = Array.isArray(prevPanel?.holes) ? prevPanel.holes : [];

  let found = false;
  const nextHoles = prevHoles.map((h) => {
    if (h.hole !== hNum) return { ...h };
    found = true;
    return { ...h, gross: nextGross, over: null, uncertain: false };
  });
  if (!found && nextGross !== null) {
    nextHoles.push({ hole: hNum, gross: nextGross, over: null, uncertain: false });
    nextHoles.sort((a, b) => a.hole - b.hole);
  }

  const nextPanelHasScores = nextHoles.some((h) => h.gross !== null || h.over !== null);
  const nextPanels = {
    A: panelCode === "A" ? { ...prevExt.panels.A, hasScores: nextPanelHasScores, holes: nextHoles } : prevExt.panels.A,
    B: panelCode === "B" ? { ...prevExt.panels.B, hasScores: nextPanelHasScores, holes: nextHoles } : prevExt.panels.B,
    C: panelCode === "C" ? { ...prevExt.panels.C, hasScores: nextPanelHasScores, holes: nextHoles } : prevExt.panels.C
  };

  const nextActivePanels = PANEL_CODES.filter((code) => nextPanels[code]?.hasScores);
  const nextExtracted = {
    ...prevExt,
    activePanels: nextActivePanels,
    panels: nextPanels
  };

  return reconcileScannedScorecard({
    extracted: nextExtracted,
    flight: ctx.flight,
    player: ctx.player,
    settings: ctx.settings,
    matchConfidence: ctx.matchConfidence
  });
}
