import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

import { getCourseData } from "../js/config/courses.js";
import {
  StrokePlayEngine,
  isPeoriaFormat,
  isNoLiveScoreFormat,
  isPeoriaPublicRevealed,
  getDefaultPeoriaConfigForFormat,
  normalizePeoriaConfig,
  roundPeoriaValue,
  formatPeoriaNumber,
  drawBalancedHiddenHoles,
  calculatePeoriaHandicap
} from "../js/engines/stroke-play-engine.js";
import { DataService, createBlankTournament } from "../js/services/data-service.js";
import {
  PREFLIGHT_STATUS,
  evaluateTournamentPreflight
} from "../js/services/preflight-service.js";
import { computeDisplayMetrics } from "../js/ui/admin/score-entry-model.js";
import { LeaderboardUI } from "../js/ui/leaderboard-ui.js";
import { buildGolferScorecardBodyHTML } from "../js/ui/leaderboard/scorecard-modal.js";
import {
  buildOfficialExportModel,
  buildTieBreakExplanation,
  buildOfficialDocxBytes,
  renderOfficialExportPreviewHtml,
  readZipTextEntries,
  OfficialExportService
} from "../js/services/official-export-service.js";
import { ExcelService } from "../js/services/excel-service.js";
import worker, {
  sanitizePublicTournamentPayload,
  buildTournamentMetaTags
} from "../public/_worker.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");

function loadDglLibCjs() {
  const src = fs.readFileSync(path.resolve(ROOT_DIR, "pocketbase/pb_hooks/dgl_lib.js"), "utf8");
  const mod = { exports: {} };
  vm.runInNewContext(src, { module: mod, exports: mod.exports });
  return mod.exports;
}

const dglLib = loadDglLibCjs();

function makeScoresFromOffsets(comboId = "AB", offsetsByHole = {}, defaultDelta = 0) {
  const course = getCourseData(comboId);
  const scores = {};
  for (const h of course.holes) {
    const delta = offsetsByHole[h.holeNumber] !== undefined ? offsetsByHole[h.holeNumber] : defaultDelta;
    scores[String(h.holeNumber)] = Math.max(1, h.par + delta);
  }
  return scores;
}

/**
 * Tạo bảng điểm 18 hố có tổng Gross thực tế = `targetGross`, trong đó tổng over-par trên `hiddenHoles`
 * đúng bằng `targetHiddenOver` (hợp lệ khi 0 <= targetHiddenOver <= 18*3).
 */
function makeExactPeoriaScores(comboId, hiddenHoles, targetHiddenOver, targetGross) {
  const course = getCourseData(comboId);
  const hiddenSet = new Set(hiddenHoles);
  const visibleHoles = course.holes.filter((h) => !hiddenSet.has(h.holeNumber));
  const hiddenList = course.holes.filter((h) => hiddenSet.has(h.holeNumber));

  const targetTotalOver = targetGross - course.totalPar;
  const targetVisibleOver = targetTotalOver - targetHiddenOver;

  const distribute = (holes, totalDelta) => {
    const map = {};
    holes.forEach((h) => {
      map[h.holeNumber] = h.par;
    });
    let remaining = totalDelta;
    let guard = 0;
    while (remaining !== 0 && guard < 200) {
      guard++;
      for (const h of holes) {
        if (remaining === 0) break;
        if (remaining > 0 && map[h.holeNumber] < 15) {
          map[h.holeNumber] += 1;
          remaining -= 1;
        } else if (remaining < 0 && map[h.holeNumber] > 1) {
          map[h.holeNumber] -= 1;
          remaining += 1;
        }
      }
    }
    return map;
  };

  const hMap = distribute(hiddenList, targetHiddenOver);
  const vMap = distribute(visibleHoles, targetVisibleOver);
  const merged = {};
  for (const h of course.holes) {
    merged[String(h.holeNumber)] = hMap[h.holeNumber] ?? vMap[h.holeNumber];
  }
  return merged;
}

function makeFakePbRecord(id, fields = {}) {
  const store = { ...fields };
  const rec = {
    id,
    _customData: false,
    withCustomData(val) {
      rec._customData = Boolean(val);
    },
    getString(k) {
      const v = store[k];
      if (v === null || v === undefined) return "";
      return typeof v === "object" ? JSON.stringify(v) : String(v);
    },
    getInt(k) {
      return parseInt(String(store[k] ?? 0), 10) || 0;
    },
    getFloat(k) {
      return Number(store[k]) || 0;
    },
    getBool(k) {
      return Boolean(store[k]);
    },
    get(k) {
      return store[k];
    },
    set(k, v) {
      store[k] = v;
    },
    _dump() {
      return store;
    }
  };
  return rec;
}

function createFakeEdgeEnv() {
  const cacheStore = new Map();
  const fakeCache = {
    match: vi.fn(async (req) => cacheStore.get(req.url)?.clone() || undefined),
    put: vi.fn(async (req, resp) => {
      cacheStore.set(req.url, resp.clone());
    })
  };
  const waitPromises = [];
  const ctx = { waitUntil: (p) => waitPromises.push(p) };
  const env = {
    POCKETBASE_URL: "https://api.dragonlivescore.com",
    FIREBASE_RTDB_URL: "https://rtdb.example.com",
    FIREBASE_TOURNAMENT_PATH: "dragon_livescore_tournament"
  };
  return { fakeCache, waitPromises, ctx, env };
}

function createPeoriaDomEnv() {
  const VOID_TAGS = new Set(["img", "input", "br", "hr", "meta", "link"]);
  const idMap = new Map();

  function parseHtmlIntoChildren(parent, htmlStr) {
    parent.children.length = 0;
    const str = String(htmlStr || "");
    if (!str.includes("<")) return;

    const stack = [parent];
    const tagRe = /<\/?([a-zA-Z0-9-]+)([^>]*)>/g;
    let match;
    let lastIndex = 0;
    while ((match = tagRe.exec(str)) !== null) {
      if (match.index > lastIndex) {
        stack[stack.length - 1]._textContent += str.slice(lastIndex, match.index);
      }
      lastIndex = tagRe.lastIndex;

      const full = match[0];
      const tag = match[1].toLowerCase();
      const attrs = match[2] || "";
      if (full.startsWith("</")) {
        if (stack.length > 1) stack.pop();
        continue;
      }

      const el = new FakeElement(tag);
      const idM = /\bid="([^"]*)"/.exec(attrs);
      if (idM) {
        el.id = idM[1];
        idMap.set(el.id, el);
      }
      const clsM = /\bclass="([^"]*)"/.exec(attrs);
      if (clsM) el._className = clsM[1];
      const slotM = /\bdata-slot-key="([^"]*)"/.exec(attrs);
      if (slotM) el.dataset.slotKey = slotM[1];
      const cellM = /\bdata-cell-key="([^"]*)"/.exec(attrs);
      if (cellM) el.dataset.cellKey = cellM[1];
      const rowM = /\bdata-row-key="([^"]*)"/.exec(attrs);
      if (rowM) el.dataset.rowKey = rowM[1];

      const top = stack[stack.length - 1];
      el.parentNode = top;
      top.children.push(el);

      if (!VOID_TAGS.has(tag) && !full.endsWith("/>")) {
        stack.push(el);
      }
    }
  }

  class FakeElement {
    constructor(tagName = "div") {
      this.tagName = tagName.toUpperCase();
      this.id = "";
      this.children = [];
      this.parentNode = null;
      this.dataset = {};
      this.style = {};
      this.scrollLeft = 0;
      this.colSpan = 1;
      this.onclick = null;
      this._className = "";
      this._innerHTML = "";
      this._textContent = "";
    }

    get firstChild() {
      return this.children[0] || null;
    }

    get firstElementChild() {
      return this.children[0] || null;
    }

    get className() {
      return this._className;
    }

    set className(val) {
      this._className = String(val ?? "");
    }

    get classList() {
      const self = this;
      return {
        add: (...cls) => {
          const set = new Set(self._className.split(/\s+/).filter(Boolean));
          cls.forEach((c) => c && set.add(c));
          self._className = Array.from(set).join(" ");
        },
        remove: (...cls) => {
          const rm = new Set(cls);
          self._className = self._className
            .split(/\s+/)
            .filter((c) => c && !rm.has(c))
            .join(" ");
        },
        toggle: (c, force) => {
          const has = self._className.split(/\s+/).includes(c);
          const next = force === undefined ? !has : Boolean(force);
          if (next) {
            if (!has) self._className = `${self._className} ${c}`.trim();
          } else {
            self._className = self._className
              .split(/\s+/)
              .filter((x) => x && x !== c)
              .join(" ");
          }
          return next;
        },
        contains: (c) => self._className.split(/\s+/).includes(c)
      };
    }

    get innerHTML() {
      return this._innerHTML;
    }

    set innerHTML(val) {
      this._innerHTML = String(val ?? "");
      parseHtmlIntoChildren(this, this._innerHTML);
    }

    get textContent() {
      return this._textContent;
    }

    set textContent(val) {
      this._textContent = String(val ?? "");
    }

    getAttribute(name) {
      if (name === "data-slot-key") return this.dataset.slotKey ?? null;
      if (name === "data-row-key") return this.dataset.rowKey ?? null;
      if (name === "data-cell-key") return this.dataset.cellKey ?? null;
      return null;
    }

    setAttribute(name, val) {
      if (name === "data-slot-key") this.dataset.slotKey = String(val);
      if (name === "data-row-key") this.dataset.rowKey = String(val);
      if (name === "data-cell-key") this.dataset.cellKey = String(val);
    }

    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
      return child;
    }

    insertBefore(newNode, refNode) {
      if (!refNode) return this.appendChild(newNode);
      const idx = this.children.indexOf(refNode);
      if (idx === -1) return this.appendChild(newNode);
      newNode.parentNode = this;
      this.children.splice(idx, 0, newNode);
      return newNode;
    }

    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx !== -1) {
        this.children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }

    querySelector(selector) {
      const slotM = /^\[data-slot-key="([^"]+)"\]$/.exec(selector);
      const clsM = /^\.([a-zA-Z0-9_-]+)$/.exec(selector);
      const walk = (node) => {
        for (const c of node.children) {
          if (slotM && c.dataset?.slotKey === slotM[1]) return c;
          if (clsM && c.className.split(/\s+/).includes(clsM[1])) return c;
          const deep = walk(c);
          if (deep) return deep;
        }
        return null;
      };
      return walk(this);
    }

    querySelectorAll() {
      return [];
    }
  }

  const registerId = (id, tag = "div") => {
    const el = new FakeElement(tag);
    el.id = id;
    idMap.set(id, el);
    return el;
  };

  [
    "stroke-competition-tabs",
    "stroke-individual-panel",
    "stroke-team-panel",
    "hero-strokeplay-inner",
    "stroke-division-tabs",
    "stroke-course-filters",
    "btn-stroke-mode-table",
    "btn-stroke-mode-flights",
    "stroke-filter-row",
    "btn-stroke-filter-toggle",
    "stroke-filter-dot",
    "stroke-leaderboard-body",
    "stroke-empty-state",
    "sc-match-label",
    "sc-match-meta",
    "sc-match-title",
    "sc-modal-body"
  ].forEach((id) => registerId(id));

  const documentMock = {
    title: "",
    getElementById: (id) => idMap.get(id) || null,
    createElement: (tag) => new FakeElement(tag),
    querySelectorAll: () => []
  };

  return { documentMock, idMap };
}

// ============================================================================
// 1. stroke_peoria (6 hidden holes)
// ============================================================================
describe("1. stroke_peoria (6 hố ẩn)", () => {
  it("áp dụng công thức hiddenOver * 3 * 0.8 ở cả decimal_1 (14.4, Net 71.6) và integer (14, Net 72)", () => {
    expect(isPeoriaFormat("stroke_peoria")).toBe(true);
    expect(isNoLiveScoreFormat("stroke_peoria")).toBe(true);
    expect(isPeoriaPublicRevealed({ resultStatus: "LIVE", peoriaConfig: { revealPublic: false } })).toBe(false);
    expect(isPeoriaPublicRevealed({ resultStatus: "LIVE", peoriaConfig: { revealPublic: true } })).toBe(true);
    expect(isPeoriaPublicRevealed({ resultStatus: "OFFICIAL", peoriaConfig: { revealPublic: false } })).toBe(true);
    expect(getDefaultPeoriaConfigForFormat("stroke_peoria")).toMatchObject({ hiddenHoleCount: 6, multiplier: 3 });
    expect(normalizePeoriaConfig({ hiddenHoleCount: 12, multiplier: 1.5 }, "stroke_peoria")).toMatchObject({
      hiddenHoleCount: 6,
      multiplier: 3,
      autoMultiplier: true
    });
    expect(roundPeoriaValue(14.45, "decimal_1")).toBe(14.5);
    expect(roundPeoriaValue(14.45, "integer")).toBe(14);
    expect(formatPeoriaNumber(14, "decimal_1")).toBe("14.0");
    expect(formatPeoriaNumber(14.4, "integer")).toBe("14");
    expect(
      calculatePeoriaHandicap({}, "AB", {
        formatType: "stroke_peoria",
        peoriaConfig: { hiddenHolesByCombo: { AB: [] } }
      })
    ).toMatchObject({ ready: false, reason: "missing_hidden_holes", peoriaHdc: null });

    const hidden6 = [1, 3, 7, 10, 14, 18];
    const scores = makeExactPeoriaScores("AB", hidden6, 6, 86); // Gross 86, over 6 hố ẩn = +6 -> 6 * 3 * 0.8 = 14.4
    const noCutDivs = [{ id: "div_a", name: "A", minHdc: 0, maxHdc: 36, negCutLimit: null }];

    const evDec = StrokePlayEngine.evaluateGolfer(
      { id: "p_dec", name: "Peoria Decimal", hdc: null },
      scores,
      { id: "fl_1", flightNumber: 1, courseCombo: "AB", startHole: 1 },
      {
        formatType: "stroke_peoria",
        courseCombo: "AB",
        peoriaConfig: {
          hiddenHoleCount: 12, // phải bị ép về 6 cho stroke_peoria
          multiplier: 1.5, // phải bị ép về 3 cho stroke_peoria
          roundingMode: "decimal_1",
          hiddenHolesByCombo: { AB: hidden6 }
        }
      },
      noCutDivs
    );

    expect(evDec.peoriaReady).toBe(true);
    expect(evDec.peoriaMultiplier).toBe(3);
    expect(evDec.peoriaHiddenHoles).toEqual(hidden6);
    expect(evDec.peoriaHiddenOver).toBe(6);
    expect(evDec.peoriaRawHdc).toBeCloseTo(14.4, 8);
    expect(evDec.peoriaHdc).toBe(14.4);
    expect(evDec.rawGrossTotal).toBe(86);
    expect(evDec.rawNet).toBe(71.6);
    expect(evDec.officialNet).toBe(71.6);
    expect(evDec.officialNetToPar).toBe(-0.4);
    expect(evDec.effectiveHdc).toBe("14.4");

    const evInt = StrokePlayEngine.evaluateGolfer(
      { id: "p_int", name: "Peoria Integer", hdc: null },
      scores,
      { id: "fl_1", flightNumber: 1, courseCombo: "AB", startHole: 1 },
      {
        formatType: "stroke_peoria",
        courseCombo: "AB",
        peoriaConfig: {
          roundingMode: "integer",
          hiddenHolesByCombo: { AB: hidden6 }
        }
      },
      noCutDivs
    );

    expect(evInt.peoriaReady).toBe(true);
    expect(evInt.peoriaRawHdc).toBeCloseTo(14.4, 8);
    expect(evInt.peoriaHdc).toBe(14);
    expect(evInt.rawNet).toBe(72);
    expect(evInt.officialNet).toBe(72);
    expect(evInt.officialNetToPar).toBe(0);
    expect(evInt.effectiveHdc).toBe("14");
  });
});

// ============================================================================
// 2. stroke_double_peoria (12 hidden holes)
// ============================================================================
describe("2. stroke_double_peoria (12 hố ẩn, 4 maxScoreCap, holeCapScope, negCutLimit)", () => {
  const hidden12 = [1, 2, 3, 4, 6, 7, 10, 11, 13, 14, 15, 18];
  const visible6 = [5, 8, 9, 12, 16, 17];

  it("tính đúng công thức hiddenOver * 1.5 * 0.8 = hiddenOver * 1.2", () => {
    const scores = makeExactPeoriaScores("AB", hidden12, 10, 90);
    const ev = StrokePlayEngine.evaluateGolfer(
      { id: "p_dp", name: "Double Peoria Golfer" },
      scores,
      { id: "fl_1", flightNumber: 1, courseCombo: "AB", startHole: 1 },
      {
        formatType: "stroke_double_peoria",
        courseCombo: "AB",
        peoriaConfig: { roundingMode: "decimal_1", hiddenHolesByCombo: { AB: hidden12 } }
      },
      [{ id: "div_a", name: "A", minHdc: 0, maxHdc: 36, negCutLimit: null }]
    );

    expect(ev.peoriaReady).toBe(true);
    expect(ev.peoriaMultiplier).toBe(1.5);
    expect(ev.peoriaHiddenOver).toBe(10);
    expect(ev.peoriaHdc).toBe(12); // 10 * 1.5 * 0.8 = 12.0
    expect(ev.rawGrossTotal).toBe(90);
    expect(ev.officialNet).toBe(78);
  });

  it("hỗ trợ đủ 4 maxScoreCap (none, double_par, quadruple_bogey, net_double_bogey) và 2 holeCapScope (hidden_only vs all_holes)", () => {
    // Hố ẩn #3 (Par 3) đánh 10; hố ẩn #1 (Par 4) đánh 11; hố ẩn #4 (Par 5) đánh 12;
    // Hố không ẩn #5 (Par 4) đánh 11; tất cả các hố khác đánh Par.
    // Over hố ẩn chưa trần: (10-3) + (11-4) + (12-5) = 7 + 7 + 7 = 21
    // Over hố không ẩn: 11 - 4 = 7 -> Raw Gross = 72 + 28 = 100
    const scores = makeScoresFromOffsets("AB", { 3: 7, 1: 7, 4: 7, 5: 7 }, 0);
    const noCutDivs = [{ id: "div_a", name: "A", minHdc: 0, maxHdc: 36, negCutLimit: null }];

    const runCap = (maxScoreCap, holeCapScope) =>
      StrokePlayEngine.evaluateGolfer(
        { id: "p_cap", name: "Cap Golfer" },
        scores,
        { id: "fl_1", flightNumber: 1, courseCombo: "AB", startHole: 1 },
        {
          formatType: "stroke_double_peoria",
          courseCombo: "AB",
          maxScoreCap,
          peoriaConfig: {
            roundingMode: "decimal_1",
            holeCapScope,
            hiddenHolesByCombo: { AB: hidden12 }
          }
        },
        noCutDivs
      );

    // 1. none: hiddenOver = 21 -> 21 * 1.2 = 25.2; Net = 100 - 25.2 = 74.8
    const evNoneHidden = runCap("none", "hidden_only");
    expect(evNoneHidden.rawGrossTotal).toBe(100);
    expect(evNoneHidden.peoriaHiddenOver).toBe(21);
    expect(evNoneHidden.peoriaHdc).toBe(25.2);
    expect(evNoneHidden.officialNet).toBe(74.8);
    expect(evNoneHidden.isGrossCapped).toBe(false);

    // 2. double_par:
    //   hidden #3(P3->6:+3), #1(P4->8:+4), #4(P5->10:+5) -> hiddenOver = 12 -> 12*1.2 = 14.4
    //   hidden_only: Net = rawGross(100) - 14.4 = 85.6; isGrossCapped = false
    const evDpHidden = runCap("double_par", "hidden_only");
    expect(evDpHidden.peoriaHiddenOver).toBe(12);
    expect(evDpHidden.peoriaHdc).toBe(14.4);
    expect(evDpHidden.officialNet).toBe(85.6);
    expect(evDpHidden.isGrossCapped).toBe(false);

    //   all_holes: visible #5(P4->8:+4) -> adjustedGross = 72 + 12 + 4 = 88 -> Net = 88 - 14.4 = 73.6; isGrossCapped = true
    const evDpAll = runCap("double_par", "all_holes");
    expect(evDpAll.peoriaHdc).toBe(14.4);
    expect(evDpAll.adjustedGrossTotal).toBe(88);
    expect(evDpAll.officialNet).toBe(73.6);
    expect(evDpAll.isGrossCapped).toBe(true);

    // 3. quadruple_bogey (Par + 4 trên mọi par):
    //   hidden #3(P3->7:+4), #1(P4->8:+4), #4(P5->9:+4) -> hiddenOver = 12 -> 14.4
    //   all_holes: #5(P4->8:+4) -> adjustedGross = 72 + 16 = 88 -> Net = 88 - 14.4 = 73.6
    const evQuadHidden = runCap("quadruple_bogey", "hidden_only");
    expect(evQuadHidden.peoriaHiddenOver).toBe(12);
    expect(evQuadHidden.peoriaHdc).toBe(14.4);
    expect(evQuadHidden.officialNet).toBe(85.6);

    const evQuadAll = runCap("quadruple_bogey", "all_holes");
    expect(evQuadAll.adjustedGrossTotal).toBe(88);
    expect(evQuadAll.officialNet).toBe(73.6);

    // 3b. triple_bogey (Par + 3 trên mọi par):
    //   hidden #3(P3->6:+3), #1(P4->7:+3), #4(P5->8:+3) -> hiddenOver = 9 -> 9*1.2 = 10.8
    //   hidden_only: Net = rawGross(100) - 10.8 = 89.2; isGrossCapped = false
    const evTbHidden = runCap("triple_bogey", "hidden_only");
    expect(evTbHidden.peoriaHiddenOver).toBe(9);
    expect(evTbHidden.peoriaHdc).toBe(10.8);
    expect(evTbHidden.officialNet).toBe(89.2);
    expect(evTbHidden.isGrossCapped).toBe(false);

    //   all_holes: visible #5(P4->7:+3) -> adjustedGross = 72 + 12 = 84 -> Net = 84 - 10.8 = 73.2; isGrossCapped = true
    const evTbAll = runCap("triple_bogey", "all_holes");
    expect(evTbAll.peoriaHdc).toBe(10.8);
    expect(evTbAll.adjustedGrossTotal).toBe(84);
    expect(evTbAll.officialNet).toBe(73.2);
    expect(evTbAll.isGrossCapped).toBe(true);

    // 3c. peoria_nsi (Par 3/4: +3, Par 5: +4):
    //   hidden #3(P3->6:+3), #1(P4->7:+3), #4(P5->9:+4) -> hiddenOver = 10 -> 10*1.2 = 12
    //   hidden_only: Net = rawGross(100) - 12 = 88; isGrossCapped = false
    const evNsiHidden = runCap("peoria_nsi", "hidden_only");
    expect(evNsiHidden.peoriaHiddenOver).toBe(10);
    expect(evNsiHidden.peoriaHdc).toBe(12);
    expect(evNsiHidden.officialNet).toBe(88);
    expect(evNsiHidden.isGrossCapped).toBe(false);

    //   all_holes: visible #5(P4->7:+3) -> adjustedGross = 72 + 13 = 85 -> Net = 85 - 12 = 73; isGrossCapped = true
    const evNsiAll = runCap("peoria_nsi", "all_holes");
    expect(evNsiAll.peoriaHdc).toBe(12);
    expect(evNsiAll.adjustedGrossTotal).toBe(85);
    expect(evNsiAll.officialNet).toBe(73);
    expect(evNsiAll.isGrossCapped).toBe(true);

    // 4. net_double_bogey trong Peoria (strokesReceived = 0 -> trần Par + 2):
    //   hidden #3(P3->5:+2), #1(P4->6:+2), #4(P5->7:+2) -> hiddenOver = 6 -> 6*1.2 = 7.2
    const evNdbHidden = runCap("net_double_bogey", "hidden_only");
    expect(evNdbHidden.peoriaHiddenOver).toBe(6);
    expect(evNdbHidden.peoriaHdc).toBe(7.2);
    expect(evNdbHidden.officialNet).toBe(92.8);

    const evNdbAll = runCap("net_double_bogey", "all_holes");
    // visible #5(P4->6:+2) -> adjustedGross = 72 + 8 = 80 -> Net = 80 - 7.2 = 72.8
    expect(evNdbAll.peoriaHdc).toBe(7.2);
    expect(evNdbAll.adjustedGrossTotal).toBe(80);
    expect(evNdbAll.officialNet).toBe(72.8);
    expect(visible6.includes(5)).toBe(true);
  });

  it("áp dụng đúng negCutLimit ở Bảng đấu (nhưng giữ nguyên rawNet không cắt âm ở Best Net)", () => {
    // Gross 78 (+6), 12 hố ẩn over +10 -> HDC = 12.0 -> rawNet = 66.0 (-6)
    // Bảng A (0-15) có negCutLimit = -3 -> netCutMinAllowed = 69 -> officialNet = 69, isNetCut = true
    const scores = makeExactPeoriaScores("AB", hidden12, 10, 78);
    const t = DataService.normalizeTournament({
      settings: {
        name: "Double Peoria Cut Test",
        formatType: "stroke_double_peoria",
        courseCombo: "AB",
        divisions: [{ id: "div_a", name: "A", minHdc: 0, maxHdc: 36, negCutLimit: -3 }],
        prizeConfig: { enableBestGross: false, enableBestNet: true, divisionPrizesCount: 3 },
        peoriaConfig: { roundingMode: "decimal_1", hiddenHolesByCombo: { AB: hidden12 } }
      },
      flights: [
        {
          id: "fl_1",
          flightNumber: 1,
          courseCombo: "AB",
          players: [{ id: "p1", name: "Golfer Cut", divisionId: "" }],
          scores: { p1: scores }
        }
      ]
    });

    const ev = StrokePlayEngine.evaluateTournament(t);
    const divPlayer = ev.divisionLeaderboards.div_a[0];
    expect(divPlayer.rawNet).toBe(66);
    expect(divPlayer.isNetCut).toBe(true);
    expect(divPlayer.netCutMinAllowed).toBe(69);
    expect(divPlayer.officialNet).toBe(69);
    expect(divPlayer.officialNetToPar).toBe(-3);
    // Best Net dùng rawNet không cắt âm
    expect(ev.netLeaderboard[0].rawNet).toBe(66);
    expect(ev.netLeaderboard[0].rawNetToPar).toBe(-6);
  });
});

// ============================================================================
// 3. stroke_modified_peoria (tùy biến)
// ============================================================================
describe("3. stroke_modified_peoria (tùy biến hoàn toàn)", () => {
  const hidden9 = [1, 3, 5, 7, 9, 10, 12, 15, 18];

  it("hỗ trợ custom hiddenHoleCount (9), custom multiplier (autoMultiplier: false), allowancePct = 100", () => {
    // 9 hố ẩn, over = +5, custom multiplier = 2.5 (thay vì 18/9 = 2.0), allowance = 100% -> HDC = 5 * 2.5 * 1.0 = 12.5
    const scores = makeExactPeoriaScores("AB", hidden9, 5, 85);
    const ev = StrokePlayEngine.evaluateGolfer(
      { id: "p_mp", name: "Modified Golfer" },
      scores,
      { id: "fl_1", flightNumber: 1, courseCombo: "AB", startHole: 1 },
      {
        formatType: "stroke_modified_peoria",
        courseCombo: "AB",
        peoriaConfig: {
          hiddenHoleCount: 9,
          autoMultiplier: false,
          multiplier: 2.5,
          allowancePct: 100,
          roundingMode: "decimal_1",
          minHdc: 0,
          maxHdc: 36,
          hiddenHolesByCombo: { AB: hidden9 }
        }
      },
      [{ id: "div_a", name: "A", minHdc: 0, maxHdc: 36, negCutLimit: null }]
    );

    expect(ev.peoriaReady).toBe(true);
    expect(ev.peoriaMultiplier).toBe(2.5);
    expect(ev.peoriaAllowancePct).toBe(100);
    expect(ev.peoriaHdc).toBe(12.5);
    expect(ev.officialNet).toBe(72.5);
  });

  it("kẹp minHdc/maxHdc chính xác ở cả 0..36 và minHdc âm (-10)", () => {
    const divs = [{ id: "div_a", name: "A", minHdc: -10, maxHdc: 36, negCutLimit: null }];
    const flight = { id: "fl_1", flightNumber: 1, courseCombo: "AB", startHole: 1 };

    // Quá cao: over +25 * 2 * 1.0 = 50 -> kẹp về maxHdc = 36
    const highScores = makeExactPeoriaScores("AB", hidden9, 25, 97);
    const evHigh = StrokePlayEngine.evaluateGolfer(
      { id: "p_hi", name: "High" },
      highScores,
      flight,
      {
        formatType: "stroke_modified_peoria",
        courseCombo: "AB",
        peoriaConfig: {
          hiddenHoleCount: 9,
          autoMultiplier: true,
          allowancePct: 100,
          minHdc: 0,
          maxHdc: 36,
          hiddenHolesByCombo: { AB: hidden9 }
        }
      },
      divs
    );
    expect(evHigh.peoriaRawHdc).toBe(50);
    expect(evHigh.peoriaHdc).toBe(36);
    expect(evHigh.officialNet).toBe(61);

    // Điểm âm: over -4 * 2 * 0.8 = -6.4
    const negScores = makeExactPeoriaScores("AB", hidden9, -4, 68);
    // Khi minHdc = 0 -> kẹp về 0
    const evClamp0 = StrokePlayEngine.evaluateGolfer(
      { id: "p_c0", name: "Clamp 0" },
      negScores,
      flight,
      {
        formatType: "stroke_modified_peoria",
        courseCombo: "AB",
        peoriaConfig: {
          hiddenHoleCount: 9,
          autoMultiplier: true,
          allowancePct: 80,
          minHdc: 0,
          maxHdc: 36,
          hiddenHolesByCombo: { AB: hidden9 }
        }
      },
      divs
    );
    expect(evClamp0.peoriaRawHdc).toBe(-6.4);
    expect(evClamp0.peoriaHdc).toBe(0);
    expect(evClamp0.officialNet).toBe(68);

    // Khi minHdc = -10 -> giữ nguyên -6.4, Net = 68 - (-6.4) = 74.4
    const evClampNeg10 = StrokePlayEngine.evaluateGolfer(
      { id: "p_c10", name: "Clamp -10" },
      negScores,
      flight,
      {
        formatType: "stroke_modified_peoria",
        courseCombo: "AB",
        peoriaConfig: {
          hiddenHoleCount: 9,
          autoMultiplier: true,
          allowancePct: 80,
          minHdc: -10,
          maxHdc: 36,
          hiddenHolesByCombo: { AB: hidden9 }
        }
      },
      divs
    );
    expect(evClampNeg10.peoriaHdc).toBe(-6.4);
    expect(evClampNeg10.officialNet).toBe(74.4);
  });

  it("autoAssignDivision: true phân bảng theo Peoria HDC; false phân bảng theo HDC nhập (fallback 0)", () => {
    const divs = [
      { id: "div_a", name: "A", minHdc: 0, maxHdc: 15, negCutLimit: null },
      { id: "div_b", name: "B", minHdc: 16, maxHdc: 24, negCutLimit: null },
      { id: "div_c", name: "C", minHdc: 25, maxHdc: 36, negCutLimit: null }
    ];
    // Over +10 -> 10 * 2 * 1.0 = 20.0 (nằm ở Bảng B)
    const scores = makeExactPeoriaScores("AB", hidden9, 10, 90);
    const flight = { id: "fl_1", flightNumber: 1, courseCombo: "AB", startHole: 1 };

    const evAuto = StrokePlayEngine.evaluateGolfer(
      { id: "p_a", name: "Auto Div", hdc: 5, divisionId: "" },
      scores,
      flight,
      {
        formatType: "stroke_modified_peoria",
        courseCombo: "AB",
        peoriaConfig: {
          hiddenHoleCount: 9,
          autoMultiplier: true,
          allowancePct: 100,
          autoAssignDivision: true,
          hiddenHolesByCombo: { AB: hidden9 }
        }
      },
      divs
    );
    expect(evAuto.peoriaHdc).toBe(20);
    expect(evAuto.divisionId).toBe("div_b");

    const evManual = StrokePlayEngine.evaluateGolfer(
      { id: "p_m", name: "Manual Div", hdc: 5, divisionId: "" },
      scores,
      flight,
      {
        formatType: "stroke_modified_peoria",
        courseCombo: "AB",
        peoriaConfig: {
          hiddenHoleCount: 9,
          autoMultiplier: true,
          allowancePct: 100,
          autoAssignDivision: false,
          hiddenHolesByCombo: { AB: hidden9 }
        }
      },
      divs
    );
    expect(evManual.peoriaHdc).toBe(20);
    expect(evManual.divisionId).toBe("div_a"); // theo hdc=5
  });
});

// ============================================================================
// 4. drawBalancedHiddenHoles across AB, BC, CA
// ============================================================================
describe("4. drawBalancedHiddenHoles trên cả AB, BC, CA", () => {
  const deterministicRng = (seedStart) => {
    let s = seedStart;
    return () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 0x100000000;
    };
  };

  for (const comboId of ["AB", "BC", "CA"]) {
    it(`Sân ${comboId}: bốc 6 hố luôn đủ 3 Front + 3 Back và Tổng Par = 24`, () => {
      const course = getCourseData(comboId);
      const frontSet = new Set(course.frontNine.holes.map((h) => h.holeNumber));
      const backSet = new Set(course.backNine.holes.map((h) => h.holeNumber));

      for (let seed = 1; seed <= 10; seed++) {
        const picked = drawBalancedHiddenHoles(comboId, 6, deterministicRng(seed));
        expect(picked).toHaveLength(6);
        expect(new Set(picked).size).toBe(6);

        const frontCount = picked.filter((h) => frontSet.has(h)).length;
        const backCount = picked.filter((h) => backSet.has(h)).length;
        const totalPar = picked.reduce((acc, h) => acc + course.holeMap.get(h).par, 0);

        expect(frontCount).toBe(3);
        expect(backCount).toBe(3);
        expect(totalPar).toBe(24);

        const orderIndices = picked.map((h) => course.holeNumbers.indexOf(h));
        expect(orderIndices).toEqual([...orderIndices].sort((a, b) => a - b));
      }
    });

    it(`Sân ${comboId}: bốc 12 hố luôn đủ 6 Front + 6 Back và Tổng Par = 48`, () => {
      const course = getCourseData(comboId);
      const frontSet = new Set(course.frontNine.holes.map((h) => h.holeNumber));
      const backSet = new Set(course.backNine.holes.map((h) => h.holeNumber));

      for (let seed = 1; seed <= 10; seed++) {
        const picked = drawBalancedHiddenHoles(comboId, 12, deterministicRng(seed * 7));
        expect(picked).toHaveLength(12);
        expect(new Set(picked).size).toBe(12);

        const frontCount = picked.filter((h) => frontSet.has(h)).length;
        const backCount = picked.filter((h) => backSet.has(h)).length;
        const totalPar = picked.reduce((acc, h) => acc + course.holeMap.get(h).par, 0);

        expect(frontCount).toBe(6);
        expect(backCount).toBe(6);
        expect(totalPar).toBe(48);

        const orderIndices = picked.map((h) => course.holeNumbers.indexOf(h));
        expect(orderIndices).toEqual([...orderIndices].sort((a, b) => a - b));
      }
    });

    it(`Sân ${comboId}: bốc 9 hố và số tùy biến (5, 14) hợp lệ, không trùng, đúng thứ tự course.holeNumbers`, () => {
      const course = getCourseData(comboId);
      for (const count of [9, 5, 14]) {
        const picked = drawBalancedHiddenHoles(comboId, count, deterministicRng(count * 31));
        expect(picked).toHaveLength(count);
        expect(new Set(picked).size).toBe(count);
        picked.forEach((h) => expect(course.holeMap.has(h)).toBe(true));

        const indices = picked.map((h) => course.holeNumbers.indexOf(h));
        expect(indices).toEqual([...indices].sort((a, b) => a - b));
      }
    });
  }

  it("Sân CA sắp xếp các hố đường C (19..27) đứng trước đường A (1..9)", () => {
    const picked = drawBalancedHiddenHoles("CA", 12, deterministicRng(99));
    const firstPart = picked.slice(0, 6);
    const secondPart = picked.slice(6, 12);
    expect(firstPart.every((h) => h >= 19 && h <= 27)).toBe(true);
    expect(secondPart.every((h) => h >= 1 && h <= 9)).toBe(true);
  });
});

// ============================================================================
// 5. Regression Trap #1 (IEEE-754 float tie-break)
// ============================================================================
describe("5. Regression Trap #1: Tie-break số thập phân không bị kẹt bởi sai số IEEE-754", () => {
  it("hai golfer có cùng Net 69.6 (84 - 14.4 vs 86 - 16.4, NetToPar -2.4) kích hoạt đúng preferLowerHdc và Countback 9-6-3-1", () => {
    // Kiểm tra sai số IEEE-754 thô trong JS: (84 - 14.4) - 72 = -2.4000000000000057
    expect((84 - 14.4) - 72).not.toBe(-2.4);

    // Tạo giải Modified Peoria (10 hố ẩn, hệ số *1, allowance 20%? Dùng custom multiplier 1.0 & allowance 80% hoặc 100%):
    // Dùng custom multiplier = 0.2, allowancePct = 100?
    // Để có chính xác 14.4 và 16.4 trong engine: multiplier = 0.4, allowancePct = 100 -> 14.4 = 36*0.4? Hơn thế: multiplier = 1, allowancePct = 20 -> 0.2/over -> over 72 không đủ 10 hố.
    // Đơn giản nhất: multiplier = 2, allowancePct = 20 -> 0.4/over; hoặc multiplier = 1.0, allowancePct = 80 -> 0.8/over:
    // 18 * 0.8 = 14.4! (over +18 -> 14.4), và với 2 golfer khác HDC 14.4 vs 16.4 trên rankGolfers + buildOfficialExportModel:
    // Trước hết test trực tiếp `StrokePlayEngine.rankGolfers` & `buildTieBreakExplanation` với giá trị lệch IEEE-754
    const course = getCourseData("AB");
    const makeHoleDetails = (backDelta) => {
      const details = {};
      course.holes.forEach((h, idx) => {
        const extra = idx >= 9 && idx === 17 ? backDelta : 0;
        details[h.holeNumber] = {
          holeNumber: h.holeNumber,
          par: h.par,
          rawGross: h.par + extra,
          stablefordPoints: 2
        };
      });
      return details;
    };

    const g1 = {
      id: "g_14_4",
      name: "Golfer 14.4",
      flightNumber: 2,
      played: 18,
      isFinished: true,
      courseCombo: "AB",
      countbackOrder: course.holeNumbers,
      rawGrossTotal: 84,
      numericHdc: 14.4,
      peoriaHdc: 14.4,
      peoriaReady: true,
      peoriaRoundingMode: "decimal_1",
      rawNet: 84 - 14.4,
      rawNetToPar: (84 - 14.4) - 72, // -2.4000000000000057 (IEEE-754 drift!)
      officialNet: 69.6,
      officialNetToPar: -2.4,
      holeDetails: makeHoleDetails(5), // back nine tệ hơn
      prizeBadge: { code: "DIV_div_a_1", label: "NHẤT A" }
    };
    const g2 = {
      id: "g_16_4",
      name: "Golfer 16.4",
      flightNumber: 1,
      played: 18,
      isFinished: true,
      courseCombo: "AB",
      countbackOrder: course.holeNumbers,
      rawGrossTotal: 86,
      numericHdc: 16.4,
      peoriaHdc: 16.4,
      peoriaReady: true,
      peoriaRoundingMode: "decimal_1",
      rawNet: 86 - 16.4,
      rawNetToPar: -2.4,
      officialNet: 69.6,
      officialNetToPar: -2.4000000000000057,
      holeDetails: makeHoleDetails(1), // back nine tốt hơn
      prizeBadge: null
    };

    // 1. Khi preferLowerHdc = true -> Golfer 14.4 thắng do HDC thấp hơn dù flightNumber lớn hơn & back nine tệ hơn
    const settingsPreferHdc = {
      formatType: "stroke_modified_peoria",
      countbackRule: "9_6_3_1",
      prizeConfig: { preferLowerHdcOnTieDivision: true, preferLowerHdcOnTieBestNet: true }
    };
    const rankedPreferHdc = StrokePlayEngine.rankGolfers([g2, g1], "net", settingsPreferHdc);
    expect(rankedPreferHdc.map((g) => g.id)).toEqual(["g_14_4", "g_16_4"]);
    expect(buildTieBreakExplanation(g1, g2, "net", settingsPreferHdc)).toContain("HDC thấp hơn: 14.4 so với 16.4");

    // 2. Khi preferLowerHdc = false -> KHÔNG dừng ở so sánh float lệch, kích hoạt đúng Countback 9-6-3-1 -> Golfer 16.4 thắng
    const settingsCountback = {
      formatType: "stroke_modified_peoria",
      countbackRule: "9_6_3_1",
      prizeConfig: { preferLowerHdcOnTieDivision: false, preferLowerHdcOnTieBestNet: false }
    };
    const rankedCb = StrokePlayEngine.rankGolfers([g1, g2], "net", settingsCountback);
    expect(rankedCb.map((g) => g.id)).toEqual(["g_16_4", "g_14_4"]);
    expect(buildTieBreakExplanation(g2, g1, "net", settingsCountback)).toContain("thắng countback 9 hố sau");

    // 3. End-to-end qua StrokePlayEngine.evaluateTournament & buildOfficialExportModel
    //    8 hố ẩn (4 Par 3 + 4 Par 4 -> Par 28), 10 hố còn lại (Par 44):
    //    - Player 14.4: Gross 84, hiddenOver 36 (36 * 1.0 * 0.4 = 14.4) -> Net 69.6 (-2.4)
    //    - Player 16.4: Gross 86, hiddenOver 41 (41 * 1.0 * 0.4 = 16.4) -> Net 69.6 (-2.4)
    const hidden8 = [1, 2, 3, 5, 6, 8, 12, 16];
    const scores14_4 = makeExactPeoriaScores("AB", hidden8, 36, 84);
    const scores16_4 = makeExactPeoriaScores("AB", hidden8, 41, 86);

    const tournPrefer = DataService.normalizeTournament({
      settings: {
        name: "Tie Break IEEE-754",
        formatType: "stroke_modified_peoria",
        courseCombo: "AB",
        maxScoreCap: "none",
        countbackRule: "9_6_3_1",
        divisions: [{ id: "div_a", name: "A", minHdc: 0, maxHdc: 36, negCutLimit: null }],
        prizeConfig: {
          enableBestGross: false,
          enableBestNet: false,
          divisionPrizesCount: 3,
          preferLowerHdcOnTieDivision: true
        },
        peoriaConfig: {
          hiddenHoleCount: 8,
          autoMultiplier: false,
          multiplier: 1.0,
          allowancePct: 40,
          roundingMode: "decimal_1",
          hiddenHolesByCombo: { AB: hidden8 }
        }
      },
      flights: [
        {
          id: "fl_1",
          flightNumber: 1,
          courseCombo: "AB",
          players: [
            { id: "p_16", name: "Player 16.4", divisionId: "" },
            { id: "p_14", name: "Player 14.4", divisionId: "" }
          ],
          scores: {
            p_16: scores16_4,
            p_14: scores14_4
          }
        }
      ]
    });

    const evPrefer = StrokePlayEngine.evaluateTournament(tournPrefer);
    expect(evPrefer.divisionLeaderboards.div_a.map((g) => g.id)).toEqual(["p_14", "p_16"]);
    const modelPrefer = buildOfficialExportModel(tournPrefer, evPrefer);
    expect(modelPrefer.mainPrizes.divisionTables[0].rows[0].golferName).toBe("Player 14.4");
    expect(modelPrefer.mainPrizes.divisionTables[0].rows[0].tieBreakNote).toContain("HDC thấp hơn: 14.4 so với 16.4");

    // Chuyển preferLowerHdcOnTieDivision = false -> Countback 9-6-3-1 quyết định người thắng
    const tournCb = DataService.normalizeTournament({
      ...tournPrefer,
      settings: {
        ...tournPrefer.settings,
        preferLowerHdcOnTie: false,
        preferLowerHdcOnTieDivision: false,
        prizeConfig: {
          ...tournPrefer.settings.prizeConfig,
          preferLowerHdcOnTie: false,
          preferLowerHdcOnTieDivision: false
        }
      }
    });
    const evCb = StrokePlayEngine.evaluateTournament(tournCb);
    const modelCb = buildOfficialExportModel(tournCb, evCb);
    expect(modelCb.mainPrizes.divisionTables[0].rows[0].tieBreakNote).toMatch(/thắng countback/);
  });
});

// ============================================================================
// 6. Regression Trap #2 (Decimal division gap)
// ============================================================================
describe("6. Regression Trap #2: Khoảng hở phân bảng số thập phân", () => {
  it("golfer có peoriaHdc = 15.6 với bảng A (0–15), B (16–24), C (25–36) phải vào Bảng A (không rơi xuống Bảng C)", () => {
    const divisions = [
      { id: "div_a", name: "A", minHdc: 0, maxHdc: 15, negCutLimit: null },
      { id: "div_b", name: "B", minHdc: 16, maxHdc: 24, negCutLimit: null },
      { id: "div_c", name: "C", minHdc: 25, maxHdc: 36, negCutLimit: null }
    ];

    // Modified Peoria: 10 hố ẩn, multiplier 1.0, allowance 40% -> over 39 * 0.4 = 15.6
    const hidden10 = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    const scores15_6 = makeExactPeoriaScores("AB", hidden10, 39, 90);
    const ev = StrokePlayEngine.evaluateGolfer(
      { id: "p_gap", name: "Decimal Gap Golfer", divisionId: "" },
      scores15_6,
      { id: "fl_1", flightNumber: 1, courseCombo: "AB", startHole: 1 },
      {
        formatType: "stroke_modified_peoria",
        courseCombo: "AB",
        peoriaConfig: {
          hiddenHoleCount: 10,
          autoMultiplier: false,
          multiplier: 1.0,
          allowancePct: 40,
          roundingMode: "decimal_1",
          autoAssignDivision: true,
          hiddenHolesByCombo: { AB: hidden10 }
        }
      },
      divisions
    );

    expect(ev.peoriaHdc).toBe(15.6);
    expect(ev.divisionId).toBe("div_a");
    expect(ev.divisionName).toBe("A");

    // Tương tự 24.4 -> Bảng B (16–24)
    const div24 = StrokePlayEngine.resolveDivisionForPlayer("", 24.4, divisions);
    expect(div24.division.id).toBe("div_b");
  });
});

// ============================================================================
// 7. Regression Trap #3 (Incomplete card < 18 holes)
// ============================================================================
describe("7. Regression Trap #3: Thẻ điểm chưa đủ 18 hố", () => {
  it("golfer đánh 10/18 hố có peoriaHdc=null, officialNet=null, peoriaReady=false, xếp SAU golfer đánh xong dương Par và không nhận giải", () => {
    const hidden12 = [1, 2, 3, 4, 6, 7, 10, 11, 13, 14, 15, 18];
    const course = getCourseData("AB");
    const partial10 = {};
    course.holes.slice(0, 10).forEach((h) => {
      partial10[String(h.holeNumber)] = h.par - 1; // đánh -10 sau 10 hố
    });
    const finishedOver = makeExactPeoriaScores("AB", hidden12, 5, 95); // Gross 95 (+23), HDC 6.0, Net 89 (+17)

    const t = DataService.normalizeTournament({
      settings: {
        name: "Incomplete Peoria Test",
        formatType: "stroke_double_peoria",
        courseCombo: "AB",
        divisions: [{ id: "div_a", name: "A", minHdc: 0, maxHdc: 36, negCutLimit: null }],
        prizeConfig: { enableBestGross: true, enableBestNet: true, divisionPrizesCount: 3 },
        peoriaConfig: { hiddenHolesByCombo: { AB: hidden12 } }
      },
      flights: [
        {
          id: "fl_1",
          flightNumber: 1,
          courseCombo: "AB",
          players: [
            { id: "p_inc", name: "Incomplete -10", divisionId: "" },
            { id: "p_fin", name: "Finished Over +23", divisionId: "" }
          ],
          scores: {
            p_inc: partial10,
            p_fin: finishedOver
          }
        }
      ]
    });

    const ev = StrokePlayEngine.evaluateTournament(t);
    const incEval = ev.evaluatedFlights[0].players.find((p) => p.id === "p_inc");
    expect(incEval.played).toBe(10);
    expect(incEval.isFinished).toBe(false);
    expect(incEval.peoriaHdc).toBeNull();
    expect(incEval.officialNet).toBeNull();
    expect(incEval.peoriaReady).toBe(false);
    expect(incEval.peoriaReason).toBe("incomplete_round");

    // Xếp hạng Net & Division: người xong (+17) phải xếp hạng 1, người 10/18 xếp sau với rank=null, rankLabel="-"
    expect(ev.netLeaderboard.map((g) => g.id)).toEqual(["p_fin", "p_inc"]);
    expect(ev.netLeaderboard[0].rank).toBe(1);
    expect(ev.netLeaderboard[1].rank).toBeNull();
    expect(ev.netLeaderboard[1].rankLabel).toBe("-");

    expect(ev.divisionLeaderboards.div_a.map((g) => g.id)).toEqual(["p_fin", "p_inc"]);
    expect(ev.divisionLeaderboards.div_a[1].rank).toBeNull();

    // Không được trao bất kỳ giải Best Gross / Best Net / Nhất bảng nào
    expect(incEval.prizeBadge).toBeNull();
    expect(ev.prizeByGolferId.has("p_inc")).toBe(false);
  });
});

// ============================================================================
// 8. Regression Trap #4 (3-tier privacy)
// ============================================================================
describe("8. Regression Trap #4: Bảo mật 3 tầng (Worker, PocketBase hooks, sync-pocketbase)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function makeRawPeoriaTournament({ revealPublic = false, resultStatus = "LIVE" } = {}) {
    return {
      schemaVersion: 6,
      storageLayout: "sharded_v2",
      rev: 7,
      updatedAt: 1700000007000,
      settings: {
        name: "Peoria Privacy Cup",
        formatType: "stroke_double_peoria",
        courseCombo: "AB",
        resultStatus,
        adminPin: "SECRET_ADMIN_99",
        peoriaConfig: {
          hiddenHoleCount: 12,
          multiplier: 1.5,
          allowancePct: 80,
          roundingMode: "decimal_1",
          revealPublic,
          hiddenHolesByCombo: { AB: [1, 2, 3, 4, 6, 7, 10, 11, 13, 14, 15, 18], BC: [], CA: [] }
        }
      },
      flights: {
        fl_01: {
          id: "fl_01",
          flightNumber: 1,
          flightName: "Flight 01",
          courseCombo: "AB",
          pin: "FL_PIN_111",
          players: [{ id: "p1", name: "Nguyen Van A" }],
          scores: { p1: { "1": 4, "2": 5 } }
        }
      },
      matches: {}
    };
  }

  it("public/_worker.js: sanitizePublicTournamentPayload ẩn/hiện đúng, /api/scorecard trả 200 với scores={}, formatFormatTypeForOg hỗ trợ 3 thể thức Peoria", async () => {
    // 1. sanitizePublicTournamentPayload khi đang ẩn
    const hiddenPayload = sanitizePublicTournamentPayload(
      makeRawPeoriaTournament({ revealPublic: false, resultStatus: "LIVE" }),
      "leaderboard"
    );
    expect(hiddenPayload.settings.peoriaHiddenByPrivacy).toBe(true);
    expect(hiddenPayload.settings.peoriaConfig.hiddenHolesByCombo).toEqual({});
    expect(hiddenPayload.flights.fl_01.scores).toEqual({});
    expect(hiddenPayload.flights.fl_01.pin).toBeUndefined();

    // 2. revealPublic === true -> công bố đầy đủ
    const revealedFlagPayload = sanitizePublicTournamentPayload(
      makeRawPeoriaTournament({ revealPublic: true, resultStatus: "LIVE" }),
      "leaderboard"
    );
    expect(revealedFlagPayload.settings.peoriaHiddenByPrivacy).toBeUndefined();
    expect(revealedFlagPayload.settings.peoriaConfig.hiddenHolesByCombo.AB).toHaveLength(12);
    expect(revealedFlagPayload.flights.fl_01.scores).toEqual({ p1: { "1": 4, "2": 5 } });

    // 3. resultStatus === OFFICIAL -> công bố đầy đủ kể cả revealPublic=false
    const officialPayload = sanitizePublicTournamentPayload(
      makeRawPeoriaTournament({ revealPublic: false, resultStatus: "OFFICIAL" }),
      "leaderboard"
    );
    expect(officialPayload.settings.peoriaHiddenByPrivacy).toBeUndefined();
    expect(officialPayload.settings.peoriaConfig.hiddenHolesByCombo.AB).toHaveLength(12);
    expect(officialPayload.flights.fl_01.scores).toEqual({ p1: { "1": 4, "2": 5 } });

    // 4. formatFormatTypeForOg qua buildTournamentMetaTags cho cả 3 thể thức Peoria
    expect(buildTournamentMetaTags("s1", { formatType: "stroke_peoria" }).description).toContain(
      "Đấu Gậy (Peoria)"
    );
    expect(buildTournamentMetaTags("s2", { formatType: "stroke_double_peoria" }).description).toContain(
      "Đấu Gậy (Double Peoria)"
    );
    expect(buildTournamentMetaTags("s3", { formatType: "stroke_modified_peoria" }).description).toContain(
      "Đấu Gậy (Modified Peoria)"
    );

    // 5. /api/scorecard trên Worker trả 200 với scores={} và peoriaHiddenByPrivacy=true (không trả 403 như Match Play)
    const { fakeCache, waitPromises, ctx, env } = createFakeEdgeEnv();
    vi.stubGlobal("caches", { default: fakeCache });
    const rawHidden = makeRawPeoriaTournament({ revealPublic: false, resultStatus: "LIVE" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url) => {
        if (String(url).includes("/scorecard/fl_01")) {
          return new Response(
            JSON.stringify({
              ok: true,
              entityType: "flight",
              entityId: "fl_01",
              revision: 7,
              peoriaHiddenByPrivacy: true,
              settings: rawHidden.settings,
              data: { id: "fl_01", flightNumber: 1, players: rawHidden.flights.fl_01.players, scores: {} }
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        return new Response(JSON.stringify(rawHidden), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      })
    );

    const resp = await worker.fetch(
      new Request("https://dragonlivescore.com/api/scorecard?slug=peoria-cup&id=fl_01&type=flight&engine=pocketbase"),
      env,
      ctx
    );
    await Promise.all(waitPromises);
    expect(resp.status).toBe(200);
    const body = await resp.json();
    expect(body.ok).toBe(true);
    expect(body.peoriaHiddenByPrivacy).toBe(true);
    expect(body.data.scores).toEqual({});
    expect(body.settings.peoriaConfig.hiddenHolesByCombo).toEqual({});
  });

  it("pocketbase/pb_hooks/dgl_lib.js: buildPublicTournamentPayload, buildSingleScorecardDetailPayload (200) và ETag đổi khi revealPublic/resultStatus đổi", () => {
    const mkTourn = (revealPublic, resultStatus) =>
      makeFakePbRecord("pb_t_peoria", {
        slug: "peoria-pb",
        schemaVersion: 6,
        storageLayout: "sharded_v2",
        rev: 5,
        updatedAt: 1700000010000,
        settings: {
          name: "PB Peoria",
          formatType: "stroke_double_peoria",
          courseCombo: "AB",
          resultStatus,
          peoriaConfig: {
            revealPublic,
            hiddenHolesByCombo: { AB: [1, 2, 3, 4, 6, 7, 10, 11, 13, 14, 15, 18] }
          }
        }
      });

    const flRec = makeFakePbRecord("pb_fl_1", {
      flight_id: "fl_01",
      flightNumber: 1,
      flightName: "Flight 01",
      courseCombo: "AB",
      players: [{ id: "p1", name: "Golfer 1" }],
      scores: { p1: { "1": 4, "2": 5 } },
      rev: 3,
      updatedAt: 1700000011000
    });

    const fakeApp = {
      findRecordsByFilter: (col) => (col === "flights" ? [flRec] : []),
      findFirstRecordByFilter: (_col, filter, params) => {
        if (params && params.eid === "fl_01") return flRec;
        return null;
      }
    };

    const tHidden = mkTourn(false, "LIVE");
    const pubHidden = dglLib.buildPublicTournamentPayload(fakeApp, tHidden, {
      projection: "leaderboard",
      includePrivateDays: false
    });
    expect(pubHidden.settings.peoriaHiddenByPrivacy).toBe(true);
    expect(pubHidden.settings.peoriaConfig.hiddenHolesByCombo).toEqual({});
    expect(pubHidden.flights.fl_01.scores).toEqual({});

    const detailHidden = dglLib.buildSingleScorecardDetailPayload(fakeApp, tHidden, "flight", "fl_01", {
      includePrivateDays: false
    });
    expect(detailHidden.hiddenByPrivacy).toBe(false); // không phải Match Play 403
    expect(detailHidden.peoriaHiddenByPrivacy).toBe(true);
    expect(detailHidden.entity.scores).toEqual({});
    expect(detailHidden.settings.peoriaConfig.hiddenHolesByCombo).toEqual({});

    const etagHidden = dglLib.computePublicTournamentEtag(tHidden, [flRec], [], "leaderboard", false);
    const tRevealed = mkTourn(true, "LIVE");
    const etagRevealed = dglLib.computePublicTournamentEtag(tRevealed, [flRec], [], "leaderboard", false);
    const tOfficial = mkTourn(false, "OFFICIAL");
    const etagOfficial = dglLib.computePublicTournamentEtag(tOfficial, [flRec], [], "leaderboard", false);

    expect(etagHidden).not.toBe(etagRevealed);
    expect(etagHidden).not.toBe(etagOfficial);
    expect(etagRevealed).toBe(etagOfficial);
  });

  it("pocketbase/pb_hooks/dgl_public.pb.js: onRecordEnrich & onRealtimeMessageSend ẩn dữ liệu Peoria cho public nhưng giữ nguyên cho admin", () => {
    const publicSrc = fs.readFileSync(path.resolve(ROOT_DIR, "pocketbase/pb_hooks/dgl_public.pb.js"), "utf8");
    const enrichHandlers = {};
    const realtimeHandlers = [];

    const tournRec = makeFakePbRecord("pb_t1", {
      slug: "peoria-sse-test",
      settings: {
        name: "SSE Privacy",
        formatType: "stroke_double_peoria",
        resultStatus: "LIVE",
        peoriaConfig: {
          revealPublic: false,
          hiddenHolesByCombo: { AB: [1, 2, 3, 4, 6, 7, 10, 11, 13, 14, 15, 18] }
        }
      }
    });

    const fakeApp = {
      findRecordsByFilter: () => [],
      findFirstRecordByFilter: (col) => (col === "tournaments" ? tournRec : null),
      findRecordById: (col) => (col === "tournaments" ? tournRec : null)
    };

    const sandbox = {
      __hooks: "/hooks",
      $app: fakeApp,
      $apis: { requireAuth: () => () => {} },
      require: (p) => {
        if (p.includes("dgl_lib.js")) return dglLib;
        throw new Error("Unexpected require: " + p);
      },
      routerAdd: () => {},
      onRecordEnrich: (fn, col) => {
        enrichHandlers[col] = fn;
      },
      onRealtimeMessageSend: (fn) => {
        realtimeHandlers.push(fn);
      },
      onRecordCreate: () => {},
      onRecordUpdate: () => {},
      JSON,
      Object,
      Array,
      String,
      Number,
      Boolean,
      Date
    };

    vm.runInNewContext(publicSrc, sandbox);
    expect(typeof enrichHandlers.tournaments).toBe("function");
    expect(typeof enrichHandlers.flights).toBe("function");
    expect(realtimeHandlers.length).toBeGreaterThan(0);

    const adminAuth = {
      id: "su_1",
      isSuperuser: () => true,
      collection: () => ({ name: "_superusers" }),
      getString: () => "admin@dgl.test"
    };

    // 1. onRecordEnrich tournaments: public -> redact, admin -> preserve
    const pubTournRec = makeFakePbRecord("pb_t1", tournRec._dump());
    enrichHandlers.tournaments({ app: fakeApp, record: pubTournRec, requestInfo: { auth: null }, next: () => {} });
    expect(pubTournRec.get("settings").peoriaHiddenByPrivacy).toBe(true);
    expect(pubTournRec.get("settings").peoriaConfig.hiddenHolesByCombo).toEqual({});

    const admTournRec = makeFakePbRecord("pb_t1", tournRec._dump());
    enrichHandlers.tournaments({ app: fakeApp, record: admTournRec, requestInfo: { auth: adminAuth }, next: () => {} });
    expect(admTournRec.get("settings").peoriaHiddenByPrivacy).toBeUndefined();
    expect(admTournRec.get("settings").peoriaConfig.hiddenHolesByCombo.AB).toHaveLength(12);

    // 2. onRecordEnrich flights: public -> scores {}, admin -> preserve
    const pubFlightRec = makeFakePbRecord("pb_f1", {
      slug: "peoria-sse-test",
      tournament: "pb_t1",
      scores: { p1: { "1": 4 } }
    });
    enrichHandlers.flights({ app: fakeApp, record: pubFlightRec, requestInfo: { auth: null }, next: () => {} });
    expect(pubFlightRec.get("scores")).toEqual({});

    const admFlightRec = makeFakePbRecord("pb_f1", {
      slug: "peoria-sse-test",
      tournament: "pb_t1",
      scores: { p1: { "1": 4 } }
    });
    enrichHandlers.flights({ app: fakeApp, record: admFlightRec, requestInfo: { auth: adminAuth }, next: () => {} });
    expect(admFlightRec.get("scores")).toEqual({ p1: { "1": 4 } });

    // 3. onRealtimeMessageSend: tournaments & flights
    const rtHandler = realtimeHandlers[0];

    const pubTournMsg = {
      name: "tournaments",
      data: JSON.stringify({
        action: "update",
        record: {
          collectionName: "tournaments",
          slug: "peoria-sse-test",
          settings: tournRec.get("settings")
        }
      })
    };
    rtHandler({ app: fakeApp, message: pubTournMsg, client: { get: () => null }, next: () => {} });
    const parsedPubTourn = JSON.parse(pubTournMsg.data);
    expect(parsedPubTourn.record.settings.peoriaHiddenByPrivacy).toBe(true);
    expect(parsedPubTourn.record.settings.peoriaConfig.hiddenHolesByCombo).toEqual({});

    const pubFlightMsg = {
      name: "flights",
      data: JSON.stringify({
        action: "update",
        record: {
          collectionName: "flights",
          slug: "peoria-sse-test",
          tournament: "pb_t1",
          scores: { p1: { "1": 4 } }
        }
      })
    };
    rtHandler({ app: fakeApp, message: pubFlightMsg, client: { get: () => null }, next: () => {} });
    expect(JSON.parse(pubFlightMsg.data).record.scores).toEqual({});

    const admFlightMsg = {
      name: "flights",
      data: JSON.stringify({
        action: "update",
        record: {
          collectionName: "flights",
          slug: "peoria-sse-test",
          tournament: "pb_t1",
          scores: { p1: { "1": 4 } }
        }
      })
    };
    rtHandler({ app: fakeApp, message: admFlightMsg, client: { get: () => adminAuth }, next: () => {} });
    expect(JSON.parse(admFlightMsg.data).record.scores).toEqual({ p1: { "1": 4 } });
  });

  it("sync-pocketbase.js _canAttachPocketBaseTvSse trả false khi ẩn Peoria và true khi đã công bố", () => {
    const origEngine = DataService.engine;
    const origCtx = { ...DataService.clientContext };
    const origAuth = { ...DataService.authStatus };
    try {
      DataService.engine = "pocketbase";
      DataService.clientContext = { view: "leaderboard", tvMode: true, adminUnlocked: false };
      DataService.authStatus = { isSystemAdmin: false };

      expect(
        DataService._canAttachPocketBaseTvSse({
          settings: {
            formatType: "stroke_double_peoria",
            resultStatus: "LIVE",
            peoriaConfig: { revealPublic: false }
          }
        })
      ).toBe(false);

      expect(
        DataService._canAttachPocketBaseTvSse({
          settings: {
            formatType: "stroke_double_peoria",
            resultStatus: "LIVE",
            peoriaConfig: { revealPublic: true }
          }
        })
      ).toBe(true);

      expect(
        DataService._canAttachPocketBaseTvSse({
          settings: {
            formatType: "stroke_peoria",
            resultStatus: "OFFICIAL",
            peoriaConfig: { revealPublic: false }
          }
        })
      ).toBe(true);
    } finally {
      DataService.engine = origEngine;
      DataService.clientContext = origCtx;
      DataService.authStatus = origAuth;
    }
  });
});

// ============================================================================
// 9. Preflight, Score Entry, Leaderboard, Exports & Scale (144 golfers)
// ============================================================================
describe("9. Preflight, Score Entry, Leaderboard, Exports & Scale 144 Golfer", () => {
  const origDocument = globalThis.document;
  const origWindow = globalThis.window;

  afterEach(() => {
    if (origDocument === undefined) delete globalThis.document;
    else globalThis.document = origDocument;
    if (origWindow === undefined) delete globalThis.window;
    else globalThis.window = origWindow;
    vi.restoreAllMocks();
  });

  function makePeoriaTournamentForSuite({
    formatType = "stroke_double_peoria",
    roundingMode = "decimal_1",
    revealPublic = true,
    resultStatus = "OFFICIAL",
    courseCombo = "CA"
  } = {}) {
    const hiddenByCombo = {
      AB: [1, 2, 3, 4, 6, 7, 10, 11, 13, 14, 15, 18],
      BC: [10, 11, 12, 13, 15, 16, 19, 20, 22, 23, 25, 27],
      CA: [19, 20, 21, 22, 24, 25, 1, 2, 4, 5, 7, 9]
    };
    const hiddenForCombo = hiddenByCombo[courseCombo];
    const t = createBlankTournament({
      name: "Dragon Peoria Master Cup",
      subtitle: "Dragon Golf Links • Peoria",
      formatType,
      courseCombo,
      activeCourseCombos: [courseCombo],
      resultStatus,
      adminPin: "ADMIN_SECRET_8899",
      divisions: [
        { id: "div_a", name: "A", minHdc: 0, maxHdc: 15, negCutLimit: -3 },
        { id: "div_b", name: "B", minHdc: 16, maxHdc: 36, negCutLimit: -4 }
      ],
      prizeConfig: { enableBestGross: true, enableBestNet: true, divisionPrizesCount: 3 },
      peoriaConfig: {
        hiddenHoleCount: 12,
        multiplier: 1.5,
        allowancePct: 80,
        roundingMode,
        revealPublic,
        hiddenHolesByCombo: hiddenByCombo
      }
    });
    t.slug = "dragon-peoria-master";
    t.flights = [
      {
        id: "fl_01",
        flightNumber: 1,
        flightName: "Flight 01",
        courseCombo,
        startHole: courseCombo === "CA" ? 19 : 1,
        pin: "FL_SECRET_4455",
        players: [
          { id: "p1", name: "Nguyễn Văn An", club: "DGL", divisionId: "" },
          { id: "p2", name: "Trần Bình Minh", club: "Hanoi", divisionId: "" }
        ],
        scores: {
          p1: makeExactPeoriaScores(courseCombo, hiddenForCombo, 12, 86), // HDC 14.4 (dec) / 14 (int), Gross 86
          p2: makeExactPeoriaScores(courseCombo, hiddenForCombo, 18, 92) // HDC 21.6 (dec) / 22 (int), Gross 92
        }
      }
    ];
    return DataService.normalizeTournament(t);
  }

  it("evaluateTournamentPreflight: Peoria bỏ qua thiếu HDC & Caddie PIN, kiểm tra peoria_hidden_holes; non-Peoria vẫn đúng 10 checks", () => {
    const tPeoria = makePeoriaTournamentForSuite({ revealPublic: false, resultStatus: "LIVE" });
    tPeoria.flights[0].pin = ""; // Không cần Caddie PIN
    tPeoria.flights[0].players[0].hdc = ""; // Không cần HDC trước

    const resOk = evaluateTournamentPreflight({ tournament: tPeoria });
    const byIdOk = Object.fromEntries(resOk.checks.map((c) => [c.id, c]));
    expect(resOk.checks).toHaveLength(11);
    expect(byIdOk.missing_handicap.status).toBe(PREFLIGHT_STATUS.OK);
    expect(byIdOk.unsynced_pins.status).toBe(PREFLIGHT_STATUS.OK);
    expect(byIdOk.peoria_hidden_holes.status).toBe(PREFLIGHT_STATUS.OK);

    // Thiếu hố ẩn trên cụm sân đang bật -> BLOCKED
    const tMissingHoles = structuredClone(tPeoria);
    tMissingHoles.settings.peoriaConfig.hiddenHolesByCombo.CA = [];
    const resBlocked = evaluateTournamentPreflight({ tournament: tMissingHoles });
    expect(resBlocked.checks.find((c) => c.id === "peoria_hidden_holes").status).toBe(PREFLIGHT_STATUS.BLOCKED);

    // Số lượng hố ẩn không khớp (6/12) -> WARNING
    const tPartialHoles = structuredClone(tPeoria);
    tPartialHoles.settings.peoriaConfig.hiddenHolesByCombo.CA = [19, 20, 21, 22, 24, 25];
    const resWarn = evaluateTournamentPreflight({ tournament: tPartialHoles });
    expect(resWarn.checks.find((c) => c.id === "peoria_hidden_holes").status).toBe(PREFLIGHT_STATUS.WARNING);

    // Non-Peoria vẫn trả về đúng 10 checks
    const tNet = createBlankTournament({ name: "Net Standard", formatType: "stroke_net", courseCombo: "AB" });
    tNet.flights = [
      {
        id: "fl_1",
        flightNumber: 1,
        courseCombo: "AB",
        pin: "101",
        players: [
          { id: "p1", name: "A", hdc: 10 },
          { id: "p2", name: "B", hdc: 12 }
        ],
        scores: {}
      }
    ];
    const resNet = evaluateTournamentPreflight({ tournament: tNet });
    expect(resNet.checks).toHaveLength(10);
    expect(resNet.checks.some((c) => c.id === "peoria_hidden_holes")).toBe(false);
  });

  it("computeDisplayMetrics hiển thị peoriaHdc & officialNet ở cả decimal_1 và integer", () => {
    const tDec = makePeoriaTournamentForSuite({ roundingMode: "decimal_1" });
    const evDec = StrokePlayEngine.evaluateTournament(tDec);
    const mDec = computeDisplayMetrics(evDec.evaluatedFlights[0].players[0], "stroke_double_peoria");
    expect(mDec).toMatchObject({ grossText: "86", hcText: "14.4", netText: "71.6", netLabel: "Net (DP)" });

    const tInt = makePeoriaTournamentForSuite({ roundingMode: "integer" });
    const evInt = StrokePlayEngine.evaluateTournament(tInt);
    const mInt = computeDisplayMetrics(evInt.evaluatedFlights[0].players[0], "stroke_double_peoria");
    expect(mInt).toMatchObject({ grossText: "86", hcText: "14", netText: "72", netLabel: "Net (DP)" });

    // Chưa đủ 18 hố -> hcText "…", netText ""
    const tInc = makePeoriaTournamentForSuite({ roundingMode: "decimal_1" });
    tInc.flights[0].scores.p1 = { "19": 4, "20": 5 };
    const evInc = StrokePlayEngine.evaluateTournament(tInc);
    const mInc = computeDisplayMetrics(evInc.evaluatedFlights[0].players[0], "stroke_double_peoria");
    expect(mInc).toMatchObject({ grossText: "9", hcText: "…", netText: "" });
  });

  it("Leaderboard & Scorecard Modal: ẩn khi chưa công bố, hiện khi đã công bố/admin, và buildGolferDetailVersion đổi khi bật/tắt hố ẩn > 18 (CA)", () => {
    const { documentMock, idMap } = createPeoriaDomEnv();
    globalThis.document = documentMock;
    globalThis.window = {};

    // 1. Viewer công khai khi Peoria đang ẩn -> hiện card bảo mật & chặn scorecard modal
    const tHidden = makePeoriaTournamentForSuite({ revealPublic: false, resultStatus: "LIVE", courseCombo: "CA" });
    const evHidden = StrokePlayEngine.evaluateTournament(tHidden);
    const appHidden = {
      state: {
        tournament: tHidden,
        evaluation: evHidden,
        adminUnlocked: false,
        systemAdminLoggedIn: false,
        strokeDisplayMode: "table",
        strokeDivisionTab: "gross",
        expandedGolferIds: new Set()
      }
    };

    LeaderboardUI.renderStrokeLeaderboard(appHidden, new Set(), { forceFullRender: true });
    expect(idMap.get("hero-strokeplay-inner").innerHTML).toContain("TÍNH ĐIỂM SAU TRẬN");
    expect(idMap.get("stroke-leaderboard-body").innerHTML).toContain("peoria-hidden-title");
    expect(idMap.get("stroke-leaderboard-body").innerHTML).not.toContain("Nguyễn Văn An");

    LeaderboardUI.renderGolferScorecardModal(appHidden, "p1");
    expect(idMap.get("sc-modal-body").innerHTML).toContain("đang được bảo mật");
    expect(idMap.get("sc-modal-body").innerHTML).not.toContain("Công thức Peoria HDC");

    // 2. Đã công bố (revealPublic: true) + đang mở rộng inline golfer p1 trên sân CA (hố 19..27 & 1..9)
    const tShown = makePeoriaTournamentForSuite({ revealPublic: true, resultStatus: "LIVE", courseCombo: "CA" });
    const evShown = StrokePlayEngine.evaluateTournament(tShown);
    const appShown = {
      state: {
        tournament: tShown,
        evaluation: evShown,
        adminUnlocked: false,
        systemAdminLoggedIn: false,
        strokeDisplayMode: "table",
        strokeDivisionTab: "net_all",
        expandedGolferIds: new Set(["p1"])
      }
    };

    LeaderboardUI.renderStrokeLeaderboard(appShown, new Set(), { forceFullRender: true });
    const bodyEl = idMap.get("stroke-leaderboard-body");
    const peoriaBar = bodyEl.querySelector('[data-slot-key="peoria-holes-bar"]');
    expect(peoriaBar.innerHTML).toContain("Hố ẩn Sân CA (12 hố)");
    const desktopTbody = bodyEl.querySelector('[data-slot-key="desktop-tbody"]');
    // net_all tab: p2 (Net 70.4) hạng 1 -> children[0], p1 (Net 71.6, expanded) hạng 2 -> children[1], detail:p1 -> children[2]
    const p1RowHtml = desktopTbody.children[1].children.map((c) => c.innerHTML).join(" ");
    expect(p1RowHtml).toContain("14.4");
    expect(p1RowHtml).toContain("71.6");

    // Kiểm tra Scorecard Modal hiện đầy đủ công thức Peoria
    LeaderboardUI.renderGolferScorecardModal(appShown, "p1");
    expect(idMap.get("sc-modal-body").innerHTML).toContain("Công thức Peoria HDC");
    expect(idMap.get("sc-modal-body").innerHTML).toContain("14.4 HDC");

    // Kiểm tra trực tiếp buildGolferDetailVersion khi đảo trạng thái isHiddenHole ở hố > 18 (#21 vs #23 trên CA):
    // Bỏ hố 21 (par 5), thêm hố 23 (par 4)
    const tToggled = structuredClone(tShown);
    tToggled.settings.peoriaConfig.hiddenHolesByCombo.CA = [
      19, 20, 22, 23, 24, 25, 1, 2, 4, 5, 7, 9
    ]; // đổi #21 -> #23 (cả 2 đều > 18)
    const evToggled = StrokePlayEngine.evaluateTournament(tToggled);
    appShown.state.tournament = tToggled;
    appShown.state.evaluation = evToggled;

    // Render incremental KHÔNG forceFullRender -> chỉ cập nhật nếu buildGolferDetailVersion nhận ra đổi isHiddenHole trên hố > 18
    LeaderboardUI.renderStrokeLeaderboard(appShown, new Set(), { forceFullRender: false });
    const detailRow = desktopTbody.children.find((tr) => tr.className.includes("stroke-detail-row"));
    const detailCell = detailRow.children[0];
    expect(detailCell.innerHTML).toContain('23<span class="text-amber-600 ml-0.5">★</span>');
    expect(detailCell.innerHTML).not.toContain('21<span class="text-amber-600 ml-0.5">★</span>');

    // Kiểm tra buildGolferScorecardBodyHTML helper trực tiếp
    const modalHtml = buildGolferScorecardBodyHTML(evShown.evaluatedFlights[0].players[0], tShown.settings, {
      variant: "modal",
      showPeoriaHidden: true
    });
    expect(modalHtml).toContain("NET (DP)");
    expect(modalHtml).toContain("71.6");
  });

  it("Exports (official-model, official-docx, official-preview-html, html-report VI/EN, excel) sạch dữ liệu ở decimal_1 & integer, có peoriaSummaryText, không NaN/undefined/PIN", async () => {
    for (const roundingMode of ["decimal_1", "integer"]) {
      const t = makePeoriaTournamentForSuite({ roundingMode, courseCombo: "CA" });
      const ev = StrokePlayEngine.evaluateTournament(t);

      // Official Model + Preview HTML + DOCX
      const model = buildOfficialExportModel(t, ev, {
        includeTechnicalPrizes: true,
        includeMainPrizes: true,
        includeGrossLeaderboard: true,
        includeNetLeaderboard: true,
        includeDivisionLeaderboards: true,
        includeScorecards: true
      });
      expect(model.header.peoriaSummaryText).toContain("Hố ẩn Sân CA (12 hố)");
      expect(model.header.peoriaSummaryText).toContain(
        roundingMode === "integer" ? "Làm tròn nguyên" : "Thập phân 0.1"
      );

      const previewHtml = renderOfficialExportPreviewHtml(model, model.options);
      expect(previewHtml).toContain(model.header.peoriaSummaryText);
      expect(previewHtml).toContain(roundingMode === "integer" ? "14" : "14.4");
      expect(previewHtml).toContain(roundingMode === "integer" ? "72" : "71.6");
      expect(previewHtml).not.toContain("NaN");
      expect(previewHtml).not.toContain("undefined");
      expect(previewHtml).not.toContain("ADMIN_SECRET_8899");
      expect(previewHtml).not.toContain("FL_SECRET_4455");

      const docxBytes = buildOfficialDocxBytes(model, model.options);
      const entries = readZipTextEntries(docxBytes);
      const docXml = entries.get("word/document.xml") || "";
      expect(docXml).toContain("Hố ẩn Sân CA (12 hố)");
      expect(docXml).not.toContain("NaN");
      expect(docXml).not.toContain("undefined");
      expect(docXml).not.toContain("ADMIN_SECRET_8899");
      expect(docXml).not.toContain("FL_SECRET_4455");

      // HTML Report VI & EN
      for (const lang of ["vi", "en"]) {
        const htmlDoc = OfficialExportService.buildHtmlResultDocument(t, ev, {
          lang,
          criteria: "all_combined"
        });
        expect(htmlDoc).toContain(lang === "en" ? "Secret holes: Course CA" : "Hố bí mật (Secret holes): Sân CA");
        expect(htmlDoc).toContain(lang === "en" ? "Peoria Hidden Holes" : "Hố ẩn Peoria");
        if (lang === "en") {
          expect(htmlDoc).toContain("Course CA (Holes");
          expect(htmlDoc).not.toContain("Sân CA");
          expect(htmlDoc).toContain("Secret (+/-)");
          expect(htmlDoc).toContain("Peoria Hcap");
          expect(htmlDoc).not.toContain(">Handicap Index</th>");
          expect(htmlDoc).not.toContain(">Hcap Allow</th>");
        } else {
          expect(htmlDoc).toContain("Over Hố Ẩn");
          expect(htmlDoc).toContain("HDC Peoria");
          expect(htmlDoc).not.toContain(">HDC Index</th>");
          expect(htmlDoc).not.toContain(">% HDC</th>");
        }
        expect(htmlDoc).toContain(roundingMode === "integer" ? "14" : "14.4");
        expect(htmlDoc).toContain(roundingMode === "integer" ? "72" : "71.6");
        expect(htmlDoc).not.toContain("NaN");
        expect(htmlDoc).not.toContain("undefined");
        expect(htmlDoc).not.toContain("ADMIN_SECRET_8899");
        expect(htmlDoc).not.toContain("FL_SECRET_4455");
      }

      // Excel Export
      const summary = ExcelService.buildStrokeScoreSummaryRows(t, ev);
      const flatText = JSON.stringify(summary.sheetData);
      expect(flatText).toContain("Hố ẩn Peoria:");
      expect(flatText).not.toContain("NaN");
      expect(flatText).not.toContain("undefined");
      expect(flatText).not.toContain("ADMIN_SECRET_8899");
      expect(flatText).not.toContain("FL_SECRET_4455");
      const p1Row = summary.rows.find((r) => r[2] === "Nguyễn Văn An");
      expect(p1Row).toBeDefined();
      expect(p1Row[5]).toBe(roundingMode === "integer" ? 14 : 14.4);
      expect(p1Row[7]).toBe(roundingMode === "integer" ? 72 : 71.6);
    }
  });

  it("Performance Scale: 144 golfers đánh giá dưới stroke_double_peoria nhanh và chính xác", () => {
    const hidden12 = [1, 2, 3, 4, 6, 7, 10, 11, 13, 14, 15, 18];
    const flights = [];
    for (let f = 0; f < 36; f++) {
      const players = [];
      const scores = {};
      for (let p = 0; p < 4; p++) {
        const idx = f * 4 + p + 1;
        const pid = `g_${idx}`;
        players.push({ id: pid, name: `Golfer ${idx}`, divisionId: "" });
        const hiddenOver = (idx % 15) + 4; // 4..18
        const gross = 76 + (idx % 20);
        scores[pid] = makeExactPeoriaScores("AB", hidden12, hiddenOver, gross);
      }
      flights.push({
        id: `fl_${f + 1}`,
        flightNumber: f + 1,
        flightName: `Flight ${String(f + 1).padStart(2, "0")}`,
        courseCombo: "AB",
        startHole: (f % 18) + 1,
        players,
        scores
      });
    }

    const t = DataService.normalizeTournament({
      settings: {
        name: "144 Golfer Double Peoria",
        formatType: "stroke_double_peoria",
        courseCombo: "AB",
        divisions: [
          { id: "div_a", name: "A", minHdc: 0, maxHdc: 15, negCutLimit: -3 },
          { id: "div_b", name: "B", minHdc: 16, maxHdc: 24, negCutLimit: -3 },
          { id: "div_c", name: "C", minHdc: 25, maxHdc: 36, negCutLimit: -4 }
        ],
        prizeConfig: { enableBestGross: true, enableBestNet: true, divisionPrizesCount: 3 },
        peoriaConfig: { roundingMode: "decimal_1", hiddenHolesByCombo: { AB: hidden12 } }
      },
      flights
    });

    const t0 = performance.now();
    const ev = StrokePlayEngine.evaluateTournament(t);
    const elapsedMs = performance.now() - t0;

    expect(ev.totalGolfers).toBe(144);
    expect(ev.golfersFinished).toBe(144);
    expect(ev.grossLeaderboard).toHaveLength(144);
    expect(ev.netLeaderboard).toHaveLength(144);
    expect(ev.grossLeaderboard.every((g) => g.peoriaReady === true && Number.isFinite(g.officialNet))).toBe(true);
    expect(elapsedMs).toBeLessThan(1000);
  });
});
