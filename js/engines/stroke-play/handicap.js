/**
 * Phân bảng, phân bổ gậy Handicap, trần điểm (Max Score Cap), System 36 & Stableford.
 */

import { getCourseData } from "../../config/courses.js";
import {
  getDefaultDivisions,
  getNoDivisionFallback,
  normalizeNegCutLimitValue,
  normalizeSearchKey
} from "./config.js";

export const strokeHandicapMixin = {
  normalizeDivisions(rawDivisions) {
    const arr = Array.isArray(rawDivisions) ? rawDivisions.filter(Boolean) : [];
    if (arr.length === 0) return getDefaultDivisions();
    return arr.map((d, idx) => {
      const minHdc = Number.isFinite(Number(d.minHdc)) ? Number(d.minHdc) : 0;
      const maxHdc = Number.isFinite(Number(d.maxHdc)) ? Number(d.maxHdc) : 36;
      const negCutLimit = normalizeNegCutLimitValue(d.negCutLimit);
      return {
        id: String(d.id || `div_${idx + 1}`).trim(),
        name: String(d.name || String.fromCharCode(65 + idx)).trim(),
        minHdc: Math.min(minHdc, maxHdc),
        maxHdc: Math.max(minHdc, maxHdc),
        negCutLimit,
        ...(d.isNoDivision ? { isNoDivision: true } : {})
      };
    });
  },

  getEffectiveDivisions(settings = {}) {
    if (settings && settings.noDivisions === true) {
      return [getNoDivisionFallback(settings)];
    }
    return this.normalizeDivisions(settings?.divisions);
  },

  getHandicapStrokesOnHole(courseHdc, strokeIndex) {
    const h = Math.round(Number(courseHdc) || 0);
    const si = Math.min(18, Math.max(1, Number(strokeIndex) || 18));
    if (h === 0) return 0;
    if (h > 0) {
      const base = Math.floor(h / 18);
      const rem = h % 18;
      return base + (si <= rem ? 1 : 0);
    }
    const absH = Math.abs(h);
    const base = Math.floor(absH / 18);
    const rem = absH % 18;
    return -(base + (si > 18 - rem ? 1 : 0));
  },

  applyMaxScoreCap(rawGross, par, strokesReceived, maxScoreCap = "none") {
    const gross = Math.round(Number(rawGross) || 0);
    if (gross <= 0) {
      return { rawGross: null, adjustedGross: null, isCapped: false, capLimit: null };
    }

    if (maxScoreCap === "peoria_nsi") {
      const capLimit = par >= 5 ? par + 4 : par + 3;
      const adjustedGross = Math.min(gross, capLimit);
      return {
        rawGross: gross,
        adjustedGross,
        isCapped: adjustedGross < gross,
        capLimit
      };
    }

    if (maxScoreCap === "triple_bogey") {
      const capLimit = par + 3;
      const adjustedGross = Math.min(gross, capLimit);
      return {
        rawGross: gross,
        adjustedGross,
        isCapped: adjustedGross < gross,
        capLimit
      };
    }

    if (maxScoreCap === "double_par") {
      const capLimit = par * 2;
      const adjustedGross = Math.min(gross, capLimit);
      return {
        rawGross: gross,
        adjustedGross,
        isCapped: adjustedGross < gross,
        capLimit
      };
    }

    if (maxScoreCap === "quadruple_bogey") {
      const capLimit = par + 4;
      const adjustedGross = Math.min(gross, capLimit);
      return {
        rawGross: gross,
        adjustedGross,
        isCapped: adjustedGross < gross,
        capLimit
      };
    }

    if (maxScoreCap === "net_double_bogey") {
      const capLimit = Math.max(par + 1, par + 2 + strokesReceived);
      const adjustedGross = Math.min(gross, capLimit);
      return {
        rawGross: gross,
        adjustedGross,
        isCapped: adjustedGross < gross,
        capLimit
      };
    }

    return {
      rawGross: gross,
      adjustedGross: gross,
      isCapped: false,
      capLimit: null
    };
  },

  calcSystem36Points(rawGross, par) {
    const diff = rawGross - par;
    if (diff <= 0) return 2;
    if (diff === 1) return 1;
    return 0;
  },

  calcStablefordPoints(rawGross, par, strokesReceived) {
    const netScore = rawGross - strokesReceived;
    const netDiff = netScore - par;
    if (netDiff <= -3) return 5;
    return Math.max(0, 2 - netDiff);
  },

  classifyGolfSymbol(score, par) {
    if (!score || score <= 0) return "empty";
    const diff = score - par;
    if (diff <= -2) return "eagle";
    if (diff === -1) return "birdie";
    if (diff === 0) return "par";
    if (diff === 1) return "bogey";
    return "double";
  },

  formatToPar(diff, playedCount = 18) {
    if (!playedCount || playedCount <= 0 || diff === null || diff === undefined || !Number.isFinite(diff)) {
      return "-";
    }
    const rounded = Math.round(diff * 10) / 10;
    if (rounded === 0) return "E";
    const str = Number.isInteger(rounded) ? String(Math.abs(rounded)) : Math.abs(rounded).toFixed(1);
    return rounded > 0 ? `+${str}` : `-${str}`;
  },

  normalizePlayerScores(rawScores, comboId = "AB") {
    const cleaned = {};
    if (!rawScores || typeof rawScores !== "object") return cleaned;
    const course = getCourseData(comboId);
    for (const h of course.holeNumbers) {
      const raw = rawScores[String(h)] ?? rawScores[h] ?? rawScores["h" + h];
      const strokes = parseInt(raw, 10);
      if (Number.isFinite(strokes) && strokes >= 1 && strokes <= 25) {
        cleaned[String(h)] = strokes;
      }
    }
    return cleaned;
  },

  resolveDivisionForPlayer(rawDivisionInput, hdcValue, divisions) {
    const divs = this.normalizeDivisions(divisions);
    const cleanInput = String(rawDivisionInput || "").trim();

    if (cleanInput && cleanInput.toUpperCase() !== "AUTO") {
      const byId = divs.find((d) => d.id.toLowerCase() === cleanInput.toLowerCase());
      if (byId) return { division: byId, isAuto: false };

      const normIn = normalizeSearchKey(cleanInput);
      const normStripped = normIn.replace(/^(?:bang|division|div)\s+/, "").trim();
      const byName = divs.find((d) => {
        const dn = normalizeSearchKey(d.name);
        const dnShort = dn.replace(/^(?:bang|division|div)\s+/, "").trim();
        return dn === normIn || dnShort === normStripped;
      });
      if (byName) return { division: byName, isAuto: false };
    }

    const numHdc = Number.isFinite(Number(hdcValue)) && Number(hdcValue) > -900 ? Number(hdcValue) : 0;
    const matched = divs.find((d) => numHdc >= d.minHdc && numHdc <= d.maxHdc);
    if (matched) return { division: matched, isAuto: true };

    const floored = Math.floor(numHdc);
    const matchedFloored = divs.find((d) => floored >= d.minHdc && floored <= d.maxHdc);
    if (matchedFloored) return { division: matchedFloored, isAuto: true };

    const sorted = [...divs].sort((a, b) => a.minHdc - b.minHdc);
    if (numHdc < sorted[0].minHdc) return { division: sorted[0], isAuto: true };
    return { division: sorted[sorted.length - 1], isAuto: true };
  }
};
