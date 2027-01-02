/**
 * Bộ tính điểm & chuẩn hóa cấu hình Peoria, Double Peoria và Modified Peoria.
 * Module thuần, không phụ thuộc UI hay trạng thái công bố ngoài `settings.peoriaConfig`.
 */

import { getCourseData, COURSE_COMBO_ORDER, normalizeCourseComboId } from "../../config/courses.js";

export const PEORIA_FORMAT_IDS = Object.freeze([
  "stroke_peoria",
  "stroke_double_peoria",
  "stroke_modified_peoria"
]);

export const PEORIA_ROUNDING_OPTIONS = Object.freeze([
  { id: "decimal_1", label: "Số thập phân 1 chữ số (0.1 — VD: 14.4)" },
  { id: "integer", label: "Làm tròn số nguyên (VD: 14)" }
]);

export const PEORIA_CAP_SCOPE_OPTIONS = Object.freeze([
  {
    id: "hidden_only",
    label: "Chỉ chặn trần trên các hố ẩn khi tính Peoria HDC (Net = Gross thực - HDC)"
  },
  {
    id: "all_holes",
    label: "Áp trần điểm cho toàn bộ 18 hố (Net = Gross sau trần - HDC)"
  }
]);

export const DEFAULT_PEORIA_CONFIG = Object.freeze({
  hiddenHoleCount: 12,
  multiplier: 1.5,
  autoMultiplier: true,
  allowancePct: 80,
  roundingMode: "decimal_1",
  holeCapScope: "hidden_only",
  minHdc: 0,
  maxHdc: 36,
  autoAssignDivision: true,
  revealPublic: false,
  hiddenHolesByCombo: Object.freeze({
    AB: Object.freeze([]),
    BC: Object.freeze([]),
    CA: Object.freeze([])
  })
});

function cleanZero(val) {
  return Object.is(val, -0) ? 0 : val;
}

export function isPeoriaFormat(formatType) {
  const key = String(formatType || "").trim().toLowerCase();
  return PEORIA_FORMAT_IDS.includes(key);
}

export function isNoLiveScoreFormat(formatType) {
  return isPeoriaFormat(formatType);
}

export function isPeoriaPublicRevealed(settings) {
  return Boolean(
    settings?.peoriaConfig?.revealPublic ||
      ["OFFICIAL", "ARCHIVED"].includes(String(settings?.resultStatus || "").trim().toUpperCase())
  );
}

export function getDefaultPeoriaConfigForFormat(formatType) {
  const fmt = String(formatType || "").trim().toLowerCase();
  let hiddenHoleCount = 12;
  let multiplier = 1.5;

  if (fmt === "stroke_peoria") {
    hiddenHoleCount = 6;
    multiplier = 3.0;
  } else if (fmt === "stroke_double_peoria") {
    hiddenHoleCount = 12;
    multiplier = 1.5;
  } else if (fmt === "stroke_modified_peoria") {
    hiddenHoleCount = 12;
    multiplier = 1.5;
  }

  return {
    ...DEFAULT_PEORIA_CONFIG,
    hiddenHoleCount,
    multiplier,
    autoMultiplier: true,
    allowancePct: 80,
    hiddenHolesByCombo: {
      AB: [],
      BC: [],
      CA: []
    }
  };
}

export function roundScore1dp(val) {
  if (val === null || val === undefined || val === "") return null;
  const n = Number(val);
  if (!Number.isFinite(n)) return null;
  return cleanZero(Math.round(n * 10) / 10);
}

export function roundPeoriaValue(val, roundingMode = "decimal_1") {
  if (val === null || val === undefined || val === "") return null;
  const n = Number(val);
  if (!Number.isFinite(n)) return null;
  const r = roundingMode === "integer" ? Math.round(n) : Math.round(n * 10) / 10;
  return cleanZero(r);
}

export function formatPeoriaNumber(val, roundingMode = "decimal_1") {
  if (val === null || val === undefined || val === "") return "-";
  const n = Number(val);
  if (!Number.isFinite(n)) return "-";
  if (roundingMode === "integer") {
    return String(cleanZero(Math.round(n)));
  }
  const r = cleanZero(Math.round(n * 10) / 10);
  return r.toFixed(1);
}

function parseFiniteOrNull(val) {
  if (val === null || val === undefined || val === "") return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

export function normalizePeoriaConfig(raw, formatType = "stroke_double_peoria") {
  const fmt = String(formatType || "stroke_double_peoria").trim().toLowerCase();
  const defaults = getDefaultPeoriaConfigForFormat(fmt);
  const src = raw && typeof raw === "object" ? raw : {};

  let hiddenHoleCount = defaults.hiddenHoleCount;
  let autoMultiplier = true;
  let multiplier = defaults.multiplier;

  if (fmt === "stroke_peoria") {
    hiddenHoleCount = 6;
    autoMultiplier = true;
    multiplier = 3.0;
  } else if (fmt === "stroke_double_peoria") {
    hiddenHoleCount = 12;
    autoMultiplier = true;
    multiplier = 1.5;
  } else {
    const parsedCount = parseFiniteOrNull(src.hiddenHoleCount);
    hiddenHoleCount =
      parsedCount !== null ? Math.max(1, Math.min(18, Math.round(parsedCount))) : defaults.hiddenHoleCount;
    autoMultiplier = src.autoMultiplier !== false;
    if (autoMultiplier) {
      multiplier = Math.round((18 / hiddenHoleCount) * 1000) / 1000;
    } else {
      const parsedMult = parseFiniteOrNull(src.multiplier);
      multiplier =
        parsedMult !== null
          ? Math.round(Math.max(0.1, Math.min(6, parsedMult)) * 1000) / 1000
          : Math.round((18 / hiddenHoleCount) * 1000) / 1000;
    }
  }

  const parsedAllow = parseFiniteOrNull(src.allowancePct);
  const allowancePct =
    parsedAllow !== null ? Math.round(Math.max(10, Math.min(150, parsedAllow)) * 100) / 100 : defaults.allowancePct;

  const roundingMode = src.roundingMode === "integer" ? "integer" : "decimal_1";
  const holeCapScope = src.holeCapScope === "all_holes" ? "all_holes" : "hidden_only";

  const parsedMin = parseFiniteOrNull(src.minHdc);
  const minHdc =
    parsedMin !== null ? cleanZero(Math.max(-18, Math.min(36, Math.round(parsedMin * 10) / 10))) : defaults.minHdc;

  const parsedMax = parseFiniteOrNull(src.maxHdc);
  let maxHdc =
    parsedMax !== null ? cleanZero(Math.max(0, Math.min(54, Math.round(parsedMax * 10) / 10))) : defaults.maxHdc;
  if (minHdc > maxHdc) {
    maxHdc = minHdc;
  }

  const autoAssignDivision = src.autoAssignDivision !== false;
  const revealPublic = Boolean(src.revealPublic);

  const rawMap = src.hiddenHolesByCombo && typeof src.hiddenHolesByCombo === "object" ? src.hiddenHolesByCombo : {};
  const hiddenHolesByCombo = {};
  for (const cid of COURSE_COMBO_ORDER) {
    const course = getCourseData(cid);
    const rawList = rawMap[cid];
    const arr = Array.isArray(rawList)
      ? rawList
      : rawList && typeof rawList === "object"
        ? Object.keys(rawList)
            .sort((a, b) => Number(a) - Number(b))
            .map((k) => rawList[k])
        : [];
    const seen = new Set();
    const valid = [];
    for (const item of arr) {
      const h = parseInt(item, 10);
      if (!Number.isFinite(h) || seen.has(h) || !course.holeMap.has(h)) continue;
      seen.add(h);
      valid.push(h);
    }
    valid.sort((a, b) => course.holeNumbers.indexOf(a) - course.holeNumbers.indexOf(b));
    hiddenHolesByCombo[cid] = valid;
  }

  return {
    hiddenHoleCount,
    multiplier,
    autoMultiplier,
    allowancePct,
    roundingMode,
    holeCapScope,
    minHdc,
    maxHdc,
    autoAssignDivision,
    revealPublic,
    hiddenHolesByCombo
  };
}

function shuffleWithRng(arr, rng) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.min(i, Math.max(0, Math.floor(rng() * (i + 1))));
    const tmp = copy[i];
    copy[i] = copy[j];
    copy[j] = tmp;
  }
  return copy;
}

function pickByParQuotas(nineHoles, quotas, rng) {
  const selected = [];
  const selectedSet = new Set();

  for (const parVal of [3, 4, 5]) {
    const quota = quotas[parVal] || 0;
    if (quota <= 0) continue;
    const pool = shuffleWithRng(
      nineHoles.filter((h) => h.par === parVal),
      rng
    );
    for (const h of pool.slice(0, quota)) {
      selected.push(h);
      selectedSet.add(h.holeNumber);
    }
  }

  const totalWanted = (quotas[3] || 0) + (quotas[4] || 0) + (quotas[5] || 0);
  if (selected.length < totalWanted) {
    const remaining = shuffleWithRng(
      nineHoles.filter((h) => !selectedSet.has(h.holeNumber)),
      rng
    );
    for (const h of remaining.slice(0, totalWanted - selected.length)) {
      selected.push(h);
      selectedSet.add(h.holeNumber);
    }
  }

  return selected;
}

export function drawBalancedHiddenHoles(comboId, targetCount, rng = Math.random) {
  const course = getCourseData(normalizeCourseComboId(comboId));
  const target = Math.max(1, Math.min(18, Math.round(Number(targetCount) || 12)));
  const frontHoles = course.frontNine.holes;
  const backHoles = course.backNine.holes;

  let chosen = [];
  if (target === 6) {
    chosen = [
      ...pickByParQuotas(frontHoles, { 3: 1, 4: 1, 5: 1 }, rng),
      ...pickByParQuotas(backHoles, { 3: 1, 4: 1, 5: 1 }, rng)
    ];
  } else if (target === 12) {
    chosen = [
      ...pickByParQuotas(frontHoles, { 3: 1, 4: 4, 5: 1 }, rng),
      ...pickByParQuotas(backHoles, { 3: 1, 4: 4, 5: 1 }, rng)
    ];
  } else if (target === 9) {
    const frontFive = rng() < 0.5;
    const frontQuotas = frontFive ? { 3: 1, 4: 3, 5: 1 } : { 3: 1, 4: 2, 5: 1 };
    const backQuotas = frontFive ? { 3: 1, 4: 2, 5: 1 } : { 3: 1, 4: 3, 5: 1 };
    chosen = [
      ...pickByParQuotas(frontHoles, frontQuotas, rng),
      ...pickByParQuotas(backHoles, backQuotas, rng)
    ];
  } else {
    const frontTarget = Math.floor(target / 2);
    const backTarget = target - frontTarget;
    chosen = [
      ...shuffleWithRng(frontHoles, rng).slice(0, frontTarget),
      ...shuffleWithRng(backHoles, rng).slice(0, backTarget)
    ];
  }

  return chosen
    .map((h) => h.holeNumber)
    .sort((a, b) => course.holeNumbers.indexOf(a) - course.holeNumbers.indexOf(b));
}

export function calculatePeoriaHandicap(scores, comboId, settings, applyCapFn) {
  const formatType = settings?.formatType || "stroke_double_peoria";
  const cfg = normalizePeoriaConfig(settings?.peoriaConfig, formatType);
  const course = getCourseData(normalizeCourseComboId(comboId));
  const hiddenHoles = cfg.hiddenHolesByCombo[course.id] || [];

  if (hiddenHoles.length === 0) {
    return {
      ready: false,
      reason: "missing_hidden_holes",
      hiddenHoles: [],
      hiddenParTotal: 0,
      hiddenGrossRawTotal: 0,
      hiddenGrossCappedTotal: 0,
      hiddenOverTotal: 0,
      effectiveMultiplier: cfg.multiplier,
      allowancePct: cfg.allowancePct,
      roundingMode: cfg.roundingMode,
      rawPeoriaHdc: null,
      peoriaHdc: null
    };
  }

  if (hiddenHoles.length !== cfg.hiddenHoleCount) {
    return {
      ready: false,
      reason: "invalid_hidden_holes_count",
      hiddenHoles,
      hiddenParTotal: 0,
      hiddenGrossRawTotal: 0,
      hiddenGrossCappedTotal: 0,
      hiddenOverTotal: 0,
      effectiveMultiplier: cfg.multiplier,
      allowancePct: cfg.allowancePct,
      roundingMode: cfg.roundingMode,
      rawPeoriaHdc: null,
      peoriaHdc: null
    };
  }

  const scoreObj = scores && typeof scores === "object" ? scores : {};
  let played = 0;
  for (const hNum of course.holeNumbers) {
    const raw = Number(scoreObj[String(hNum)] ?? scoreObj[hNum]);
    if (Number.isFinite(raw) && raw > 0) played++;
  }

  const allHiddenScored = hiddenHoles.every((hNum) => {
    const raw = Number(scoreObj[String(hNum)] ?? scoreObj[hNum]);
    return Number.isFinite(raw) && raw > 0;
  });

  const effectiveMultiplier = cfg.autoMultiplier ? 18 / hiddenHoles.length : cfg.multiplier;

  if (played < 18 || !allHiddenScored) {
    return {
      ready: false,
      reason: "incomplete_round",
      hiddenHoles,
      hiddenParTotal: 0,
      hiddenGrossRawTotal: 0,
      hiddenGrossCappedTotal: 0,
      hiddenOverTotal: 0,
      effectiveMultiplier,
      allowancePct: cfg.allowancePct,
      roundingMode: cfg.roundingMode,
      rawPeoriaHdc: null,
      peoriaHdc: null
    };
  }

  const capMode = settings?.maxScoreCap || "none";
  let hiddenParTotal = 0;
  let hiddenGrossRawTotal = 0;
  let hiddenGrossCappedTotal = 0;
  let hiddenOverTotal = 0;

  for (const hNum of hiddenHoles) {
    const holeInfo = course.holeMap.get(hNum);
    if (!holeInfo) continue;
    const rawStroke = Number(scoreObj[String(hNum)] ?? scoreObj[hNum]);
    const par = holeInfo.par;
    const capped =
      typeof applyCapFn === "function" ? applyCapFn(rawStroke, par, 0, capMode).adjustedGross : rawStroke;
    hiddenParTotal += par;
    hiddenGrossRawTotal += rawStroke;
    hiddenGrossCappedTotal += capped;
    hiddenOverTotal += capped - par;
  }

  const rawPeoriaHdc = cleanZero(hiddenOverTotal * effectiveMultiplier * (cfg.allowancePct / 100));
  const rounded = roundPeoriaValue(rawPeoriaHdc, cfg.roundingMode);
  const clamped = cleanZero(Math.min(cfg.maxHdc, Math.max(cfg.minHdc, rounded)));

  return {
    ready: true,
    reason: "",
    hiddenHoles,
    hiddenParTotal,
    hiddenGrossRawTotal,
    hiddenGrossCappedTotal,
    hiddenOverTotal,
    effectiveMultiplier,
    allowancePct: cfg.allowancePct,
    roundingMode: cfg.roundingMode,
    rawPeoriaHdc,
    peoriaHdc: clamped
  };
}
