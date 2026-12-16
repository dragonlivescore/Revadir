/**
 * ============================================================================
 * CẤU HÌNH THÔNG SỐ SÂN 27 HỐ (HARDCODED COURSE CONFIGURATION)
 * Sân mặc định: DRAGON GOLF LINKS (Greg Norman Golf Course Design - 27 Hố)
 * ============================================================================
 * Hướng dẫn cho Quản trị viên khi đổi sân thi đấu:
 * - Chỉnh sửa trực tiếp `VENUE_INFO` và 3 vòng 9 hố `NINE_HOLE_COURSES` (A, B, C) bên dưới.
 * - Trên thẻ điểm sân 27 hố, mỗi vòng 9 hố có `nineStrokeIndex` (1–9). Khi ghép thành
 *   tổ hợp 18 hố (`AB`, `BC`, `CA`), 9 hố đầu nhận SI lẻ (2*SI - 1: 1,3,5..17) và
 *   9 hố sau nhận SI chẵn (2*SI: 2,4,6..18) theo chuẩn USGA / R&A ("Index after change").
 * - Hỗ trợ giải đấu chơi trên 1, 2 hoặc đồng thời cả 3 cụm sân (`AB`, `BC`, `CA`).
 */

export const VENUE_INFO = {
  id: "dragon-golf-links",
  name: "Dragon Golf Links",
  designer: "Greg Norman Golf Course Design",
  totalHoles: 27,
  slopeRatings: {
    AB: { black: 134, blue: 129, white: 122, red: 123 },
    BC: { black: 136, blue: 134, white: 125, red: 123 },
    CA: { black: 136, blue: 134, white: 125, red: 123 }
  }
};

/**
 * Khai báo độc lập 3 vòng 9 hố: Sân A (1–9), Sân B (10–18), Sân C (19–27)
 * Đọc chính xác 100% từ thẻ điểm thực tế của sân Dragon Golf Links:
 * - Sân A (Par 36): Par [4,4,3,5,4,4,5,3,4] | 9-Hole Stroke Index [7,8,4,3,9,1,2,6,5]
 * - Sân B (Par 36): Par [4,4,3,5,4,4,3,4,5] | 9-Hole Stroke Index [4,7,9,2,8,1,5,6,3]
 * - Sân C (Par 36): Par [4,4,5,3,4,5,4,3,4] | 9-Hole Stroke Index [2,4,1,7,6,3,8,9,5]
 */
export const NINE_HOLE_COURSES = {
  A: {
    code: "A",
    name: "Sân A",
    label: "Sân A (Hố 1–9)",
    parTotal: 36,
    holes: [
      { holeNumber: 1, par: 4, nineStrokeIndex: 7, strokeIndex: { AB: 13, CA: 14 }, yards: { black: 376, blue: 360, white: 320, red: 286 } },
      { holeNumber: 2, par: 4, nineStrokeIndex: 8, strokeIndex: { AB: 15, CA: 16 }, yards: { black: 366, blue: 352, white: 320, red: 280 } },
      { holeNumber: 3, par: 3, nineStrokeIndex: 4, strokeIndex: { AB: 7,  CA: 8  }, yards: { black: 232, blue: 208, white: 170, red: 148 } },
      { holeNumber: 4, par: 5, nineStrokeIndex: 3, strokeIndex: { AB: 5,  CA: 6  }, yards: { black: 594, blue: 570, white: 508, red: 478 } },
      { holeNumber: 5, par: 4, nineStrokeIndex: 9, strokeIndex: { AB: 17, CA: 18 }, yards: { black: 319, blue: 319, white: 268, red: 238 } },
      { holeNumber: 6, par: 4, nineStrokeIndex: 1, strokeIndex: { AB: 1,  CA: 2  }, yards: { black: 418, blue: 395, white: 327, red: 294 } },
      { holeNumber: 7, par: 5, nineStrokeIndex: 2, strokeIndex: { AB: 3,  CA: 4  }, yards: { black: 576, blue: 548, white: 464, red: 430 } },
      { holeNumber: 8, par: 3, nineStrokeIndex: 6, strokeIndex: { AB: 11, CA: 12 }, yards: { black: 209, blue: 199, white: 160, red: 141 } },
      { holeNumber: 9, par: 4, nineStrokeIndex: 5, strokeIndex: { AB: 9,  CA: 10 }, yards: { black: 450, blue: 410, white: 361, red: 321 } }
    ]
  },

  B: {
    code: "B",
    name: "Sân B",
    label: "Sân B (Hố 10–18)",
    parTotal: 36,
    holes: [
      { holeNumber: 10, par: 4, nineStrokeIndex: 4, strokeIndex: { BC: 7,  AB: 8  }, yards: { black: 432, blue: 395, white: 354, red: 301 } },
      { holeNumber: 11, par: 4, nineStrokeIndex: 7, strokeIndex: { BC: 13, AB: 14 }, yards: { black: 400, blue: 378, white: 330, red: 290 } },
      { holeNumber: 12, par: 3, nineStrokeIndex: 9, strokeIndex: { BC: 17, AB: 18 }, yards: { black: 139, blue: 123, white: 103, red: 90  } },
      { holeNumber: 13, par: 5, nineStrokeIndex: 2, strokeIndex: { BC: 3,  AB: 4  }, yards: { black: 618, blue: 594, white: 552, red: 486 } },
      { holeNumber: 14, par: 4, nineStrokeIndex: 8, strokeIndex: { BC: 15, AB: 16 }, yards: { black: 374, blue: 353, white: 315, red: 271 } },
      { holeNumber: 15, par: 4, nineStrokeIndex: 1, strokeIndex: { BC: 1,  AB: 2  }, yards: { black: 493, blue: 436, white: 405, red: 376 } },
      { holeNumber: 16, par: 3, nineStrokeIndex: 5, strokeIndex: { BC: 9,  AB: 10 }, yards: { black: 205, blue: 189, white: 166, red: 140 } },
      { holeNumber: 17, par: 4, nineStrokeIndex: 6, strokeIndex: { BC: 11, AB: 12 }, yards: { black: 460, blue: 440, white: 387, red: 360 } },
      { holeNumber: 18, par: 5, nineStrokeIndex: 3, strokeIndex: { BC: 5,  AB: 6  }, yards: { black: 593, blue: 555, white: 490, red: 460 } }
    ]
  },

  C: {
    code: "C",
    name: "Sân C",
    label: "Sân C (Hố 19–27)",
    parTotal: 36,
    holes: [
      { holeNumber: 19, par: 4, nineStrokeIndex: 2, strokeIndex: { CA: 3,  BC: 4  }, yards: { black: 430, blue: 410, white: 377, red: 312 } },
      { holeNumber: 20, par: 4, nineStrokeIndex: 4, strokeIndex: { CA: 7,  BC: 8  }, yards: { black: 383, blue: 363, white: 318, red: 285 } },
      { holeNumber: 21, par: 5, nineStrokeIndex: 1, strokeIndex: { CA: 1,  BC: 2  }, yards: { black: 564, blue: 554, white: 496, red: 465 } },
      { holeNumber: 22, par: 3, nineStrokeIndex: 7, strokeIndex: { CA: 13, BC: 14 }, yards: { black: 198, blue: 161, white: 140, red: 124 } },
      { holeNumber: 23, par: 4, nineStrokeIndex: 6, strokeIndex: { CA: 11, BC: 12 }, yards: { black: 360, blue: 346, white: 313, red: 278 } },
      { holeNumber: 24, par: 5, nineStrokeIndex: 3, strokeIndex: { CA: 5,  BC: 6  }, yards: { black: 542, blue: 530, white: 487, red: 440 } },
      { holeNumber: 25, par: 4, nineStrokeIndex: 8, strokeIndex: { CA: 15, BC: 16 }, yards: { black: 342, blue: 328, white: 286, red: 236 } },
      { holeNumber: 26, par: 3, nineStrokeIndex: 9, strokeIndex: { CA: 17, BC: 18 }, yards: { black: 183, blue: 161, white: 132, red: 108 } },
      { holeNumber: 27, par: 4, nineStrokeIndex: 5, strokeIndex: { CA: 9,  BC: 10 }, yards: { black: 363, blue: 357, white: 325, red: 275 } }
    ]
  }
};

export const COURSE_COMBO_ORDER = ["AB", "BC", "CA"];

/**
 * Định nghĩa 3 tổ hợp thi đấu 18 hố chuẩn: AB, BC, CA
 */
export const COURSE_COMBINATIONS = {
  AB: {
    id: "AB",
    name: "Sân AB",
    fullLabel: "Sân AB (Hố 1–18)",
    shortRangeLabel: "Hố 1–18",
    frontNineCode: "A",
    backNineCode: "B",
    ntpDefaultHoles: [3, 8, 12, 16]
  },
  BC: {
    id: "BC",
    name: "Sân BC",
    fullLabel: "Sân BC (Hố 10–27)",
    shortRangeLabel: "Hố 10–27",
    frontNineCode: "B",
    backNineCode: "C",
    ntpDefaultHoles: [12, 16, 22, 26]
  },
  CA: {
    id: "CA",
    name: "Sân CA",
    fullLabel: "Sân CA (Hố 19–27 & 1–9)",
    shortRangeLabel: "Hố 19–27 & 1–9",
    frontNineCode: "C",
    backNineCode: "A",
    ntpDefaultHoles: [22, 26, 3, 8]
  }
};

/**
 * Nhận diện mã tổ hợp sân từ chuỗi bất kỳ (VD: "AB", "Sân BC", "C-A", "10-27"...).
 */
export function parseCourseComboInput(rawInput) {
  const clean = String(rawInput || "")
    .trim()
    .toUpperCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Z0-9]/g, "");
  if (!clean) return null;
  if (clean === "AB" || clean.endsWith("SANAB") || clean === "118") return "AB";
  if (clean === "BC" || clean.endsWith("SANBC") || clean === "1027") return "BC";
  if (clean === "CA" || clean === "AC" || clean.endsWith("SANCA") || clean === "1927") return "CA";
  if (COURSE_COMBINATIONS[clean]) return clean;
  return null;
}

export function normalizeCourseComboId(comboId, fallback = "AB") {
  const parsed = parseCourseComboInput(comboId);
  if (parsed && COURSE_COMBINATIONS[parsed]) return parsed;
  const fb = parseCourseComboInput(fallback);
  return fb && COURSE_COMBINATIONS[fb] ? fb : "AB";
}

/**
 * Chuẩn hóa danh sách các cụm sân được phép thi đấu trong giải (1, 2 hoặc cả 3 cụm sân AB, BC, CA).
 */
export function normalizeActiveCourseCombos(rawList, fallbackPrimary = "AB") {
  const primary = normalizeCourseComboId(fallbackPrimary, "AB");
  const arr = Array.isArray(rawList) ? rawList : typeof rawList === "string" ? rawList.split(/[,\s+/|]+/) : [];
  const validSet = new Set();
  arr.forEach((item) => {
    const parsed = parseCourseComboInput(item);
    if (parsed) validSet.add(parsed);
  });
  if (validSet.size === 0) {
    validSet.add(primary);
  }
  return COURSE_COMBO_ORDER.filter((id) => validSet.has(id));
}

/**
 * Tự động đoán tổ hợp sân từ số Hố xuất phát nếu người dùng không ghi cột Cụm Sân trong Excel.
 */
export function inferCourseComboFromHole(holeNum, allowedCombos = ["AB", "BC", "CA"], defaultCombo = "AB") {
  const cleanAllowed = normalizeActiveCourseCombos(allowedCombos, defaultCombo);
  const pref = cleanAllowed.includes(defaultCombo) ? defaultCombo : cleanAllowed[0];
  const parsedH = parseInt(holeNum, 10);
  if (!Number.isFinite(parsedH)) return pref;

  // Nếu cụm sân mặc định có chứa hố này thì ưu tiên giữ cụm mặc định
  if (getCourseData(pref).holeMap.has(parsedH)) {
    return pref;
  }
  // Ngược lại tìm trong các cụm sân đang bật của giải
  for (const cid of cleanAllowed) {
    if (getCourseData(cid).holeMap.has(parsedH)) {
      return cid;
    }
  }
  // Cuối cùng tìm trên toàn bộ 3 cụm sân 27 hố
  for (const cid of COURSE_COMBO_ORDER) {
    if (getCourseData(cid).holeMap.has(parsedH)) {
      return cid;
    }
  }
  return pref;
}

function resolve18HoleStrokeIndex(holeDef, comboKey, isFrontNine) {
  if (holeDef.strokeIndex && typeof holeDef.strokeIndex === "object") {
    const explicit = Number(holeDef.strokeIndex[comboKey]);
    if (Number.isFinite(explicit) && explicit >= 1 && explicit <= 18) {
      return explicit;
    }
  }
  if (typeof holeDef.strokeIndex === "number" && holeDef.strokeIndex >= 1 && holeDef.strokeIndex <= 18) {
    return holeDef.strokeIndex;
  }
  const nineSi = Math.min(9, Math.max(1, Number(holeDef.nineStrokeIndex) || 5));
  return isFrontNine ? nineSi * 2 - 1 : nineSi * 2;
}

const _courseCache = new Map();

/**
 * Lấy thông tin đầy đủ 18 hố của một tổ hợp sân (`AB`, `BC`, hoặc `CA`) theo đúng thứ tự thẻ điểm.
 */
export function getCourseData(comboId = "AB") {
  const key = normalizeCourseComboId(comboId);
  if (_courseCache.has(key)) return _courseCache.get(key);

  const combo = COURSE_COMBINATIONS[key];
  const frontNine = NINE_HOLE_COURSES[combo.frontNineCode];
  const backNine = NINE_HOLE_COURSES[combo.backNineCode];

  const frontHoles = frontNine.holes.map((h, idx) => ({
    cardIndex: idx,
    cardOrder: idx + 1,
    holeNumber: h.holeNumber,
    par: h.par,
    nineStrokeIndex: h.nineStrokeIndex,
    strokeIndex: resolve18HoleStrokeIndex(h, key, true),
    nineCode: frontNine.code,
    nineName: frontNine.name,
    half: "front",
    yards: { ...h.yards }
  }));

  const backHoles = backNine.holes.map((h, idx) => ({
    cardIndex: 9 + idx,
    cardOrder: 10 + idx,
    holeNumber: h.holeNumber,
    par: h.par,
    nineStrokeIndex: h.nineStrokeIndex,
    strokeIndex: resolve18HoleStrokeIndex(h, key, false),
    nineCode: backNine.code,
    nineName: backNine.name,
    half: "back",
    yards: { ...h.yards }
  }));

  const holes = [...frontHoles, ...backHoles];
  const holeNumbers = holes.map((h) => h.holeNumber);
  const holeMap = new Map(holes.map((h) => [h.holeNumber, h]));
  const frontPar = frontHoles.reduce((s, h) => s + h.par, 0);
  const backPar = backHoles.reduce((s, h) => s + h.par, 0);
  const totalPar = frontPar + backPar;

  const built = {
    id: key,
    name: combo.name,
    fullLabel: combo.fullLabel,
    shortRangeLabel: combo.shortRangeLabel,
    venueName: VENUE_INFO.name,
    slopeRating: VENUE_INFO.slopeRatings[key] || {},
    frontNine: {
      code: frontNine.code,
      name: frontNine.name,
      label: `9 Hố Đầu (${frontNine.name}: Hố ${frontHoles[0].holeNumber}–${frontHoles[8].holeNumber})`,
      shortLabel: frontNine.name,
      rangeText: `${frontHoles[0].holeNumber}–${frontHoles[8].holeNumber}`,
      par: frontPar,
      holes: frontHoles
    },
    backNine: {
      code: backNine.code,
      name: backNine.name,
      label: `9 Hố Sau (${backNine.name}: Hố ${backHoles[0].holeNumber}–${backHoles[8].holeNumber})`,
      shortLabel: backNine.name,
      rangeText: `${backHoles[0].holeNumber}–${backHoles[8].holeNumber}`,
      par: backPar,
      holes: backHoles
    },
    frontPar,
    backPar,
    totalPar,
    holes,
    holeNumbers,
    holeMap,
    defaultStartHole: holeNumbers[0],
    par3Holes: new Set(holes.filter((h) => h.par === 3).map((h) => h.holeNumber))
  };

  _courseCache.set(key, built);
  return built;
}

/**
 * Tìm đường 9 hố trùng nhau (`"A" | "B" | "C"`) giữa 2 cụm sân khác nhau (VD: `CA` & `BC` -> `"C"`).
 * Trả về `null` nếu 2 cụm giống nhau hoặc không hợp lệ / không có đường chung.
 */
export function getSharedNineCode(comboA, comboB) {
  const parsedA = parseCourseComboInput(comboA);
  const parsedB = parseCourseComboInput(comboB);
  if (!parsedA || !parsedB || parsedA === parsedB) return null;
  const cA = COURSE_COMBINATIONS[parsedA];
  const cB = COURSE_COMBINATIONS[parsedB];
  if (!cA || !cB) return null;
  const ninesB = [cB.frontNineCode, cB.backNineCode];
  if (ninesB.includes(cA.backNineCode)) return cA.backNineCode;
  if (ninesB.includes(cA.frontNineCode)) return cA.frontNineCode;
  return null;
}

/**
 * Trả về mảng 18 số hố sao cho đường 9 hố ưu tiên xét Countback (`primaryNineCode`) luôn nằm ở vị trí `9..17`
 * (phục vụ chuẩn lát cắt `[9,18]` / `[12,18]` / `[15,18]` / `[17,18]` và duyệt ngược `17..0`).
 */
export function getCourseHoleNumbersWithPrimaryNine(comboId, primaryNineCode) {
  const course = getCourseData(comboId);
  const code = String(primaryNineCode || "")
    .trim()
    .toUpperCase();
  if (code && code === course.frontNine.code) {
    return [...course.holeNumbers.slice(9, 18), ...course.holeNumbers.slice(0, 9)];
  }
  return course.holeNumbers;
}

export function clampHoleForCombo(holeNum, comboId = "AB") {
  const course = getCourseData(comboId);
  const parsed = parseInt(holeNum, 10);
  if (Number.isFinite(parsed) && course.holeMap.has(parsed)) {
    return parsed;
  }
  return course.defaultStartHole;
}

export function getShotgunPlayingOrder(comboId = "AB", startHole = null) {
  const course = getCourseData(comboId);
  const cleanStart = clampHoleForCombo(startHole, comboId);
  const idx = course.holeNumbers.indexOf(cleanStart);
  if (idx <= 0) return [...course.holeNumbers];
  return [...course.holeNumbers.slice(idx), ...course.holeNumbers.slice(0, idx)];
}

export function inferStartHoleFromPlayed(comboId, rawStartHole, startHoleExplicit, playedHoleNumbers) {
  const course = getCourseData(comboId);
  const nums = course.holeNumbers;
  const defaultStart = course.defaultStartHole;
  const cleanStart = clampHoleForCombo(rawStartHole, comboId);

  const validPlayedIndices = (Array.isArray(playedHoleNumbers) ? playedHoleNumbers : [])
    .map((h) => nums.indexOf(parseInt(h, 10)))
    .filter((idx) => idx !== -1)
    .sort((a, b) => a - b);

  if (startHoleExplicit || cleanStart !== defaultStart) {
    return { startHole: cleanStart, hasKnownStartHole: true };
  }
  if (validPlayedIndices.length === 0) {
    return { startHole: defaultStart, hasKnownStartHole: false };
  }
  if (validPlayedIndices.length === 18) {
    return { startHole: defaultStart, hasKnownStartHole: true };
  }

  const playedIdxSet = new Set(validPlayedIndices);
  const candidateIndices = validPlayedIndices.filter((idx) => !playedIdxSet.has((idx + 17) % 18));
  if (candidateIndices.length === 0) {
    return { startHole: nums[validPlayedIndices[0]], hasKnownStartHole: true };
  }

  let bestIdx = candidateIndices[0];
  let bestSpan = 99;
  for (const candIdx of candidateIndices) {
    let maxDist = 0;
    for (const pIdx of validPlayedIndices) {
      const dist = (pIdx - candIdx + 18) % 18;
      if (dist > maxDist) maxDist = dist;
    }
    if (maxDist < bestSpan) {
      bestSpan = maxDist;
      bestIdx = candIdx;
    }
  }
  return { startHole: nums[bestIdx], hasKnownStartHole: true };
}

export function listCourseCombinations() {
  return COURSE_COMBO_ORDER.map((id) => getCourseData(id));
}
