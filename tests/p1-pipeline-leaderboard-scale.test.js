import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { DataService, createBlankTournament } from "../js/services/data-service.js";
import { StrokePlayEngine } from "../js/engines/stroke-play-engine.js";
import {
  createEvaluationCache,
  evaluateTournamentCached,
  resetEvaluationCache
} from "../js/services/evaluation-cache.js";
import { patchKeyedList, resetElementCache } from "../js/ui/leaderboard/keyed-patcher.js";
import { LeaderboardUI } from "../js/ui/leaderboard-ui.js";
import { navigationMixin } from "../js/app/navigation.js";

function generateLargeStrokeTournament(golferCount, { withExcluded = false, withTeams = false } = {}) {
  const numFlights = Math.ceil(golferCount / 4);
  const clubs = ["CLB Hà Nội", "CLB Hải Phòng", "CLB Quảng Ninh", "CLB Đà Nẵng"];
  const t = createBlankTournament({
    name: `Benchmark ${golferCount} Golfers`,
    formatType: "stroke_net",
    courseCombo: "AB",
    clubs: withTeams ? clubs.map((name) => ({ name, logoUrl: "" })) : [],
    teamCompetition: withTeams
      ? {
          enabled: true,
          title: "Bảng Đồng Đội CLB",
          mode: "by_division",
          topCountPerDivision: 2
        }
      : { enabled: false }
  });
  t.slug = `bench-${golferCount}`;
  t.flights = [];

  let pSeq = 1;
  for (let f = 1; f <= numFlights; f++) {
    const flId = `fl_${String(f).padStart(3, "0")}`;
    const players = [];
    const scores = {};
    for (let slot = 0; slot < 4 && pSeq <= golferCount; slot++) {
      const pid = `p_${String(pSeq).padStart(4, "0")}`;
      const hdc = (pSeq * 3) % 28;
      const isExcluded = withExcluded && pSeq <= 3;
      const club = withTeams ? clubs[(pSeq - 1) % clubs.length] : "";
      players.push({
        id: pid,
        name: `Golfer ${String(pSeq).padStart(4, "0")}`,
        hdc,
        club,
        teamDivision: withTeams ? (pSeq % 2 === 0 ? "A" : "B") : "",
        excluded: isExcluded
      });
      const holes = {};
      // Deterministic realistic 9-18 hole scores
      const holeCount = f % 2 === 0 ? 18 : 9;
      for (let h = 1; h <= holeCount; h++) {
        holes[String(h)] = 3 + ((pSeq + h) % 4);
      }
      scores[pid] = holes;
      pSeq++;
    }
    t.flights.push({
      id: flId,
      order: f,
      flightNumber: f,
      flightName: `Flight ${String(f).padStart(3, "0")}`,
      courseCombo: "AB",
      startHole: 1,
      players,
      scores,
      rev: 1,
      updatedAt: 1700000000000 + f
    });
  }
  return DataService.normalizeTournament(t);
}

function createMockDom() {
  const VOID_TAGS = new Set(["img", "input", "br", "hr", "meta", "link"]);
  const idMap = new Map();

  function parseHtmlIntoChildren(parent, htmlStr) {
    parent.children.length = 0;
    const str = String(htmlStr || "");
    if (!str.includes("<")) return;
    const stack = [parent];
    const tagRe = /<\/?([a-zA-Z0-9-]+)([^>]*)>/g;
    let m;
    while ((m = tagRe.exec(str)) !== null) {
      const full = m[0];
      const tag = m[1].toLowerCase();
      const attrs = m[2] || "";
      if (full.startsWith("</")) {
        if (stack.length > 1) stack.pop();
        continue;
      }
      const el = new FakeEl(tag);
      const idM = /\bid="([^"]*)"/.exec(attrs);
      if (idM) {
        el.id = idM[1];
        idMap.set(el.id, el);
      }
      const clsM = /\bclass="([^"]*)"/.exec(attrs);
      if (clsM) el._className = clsM[1];
      const slotM = /\bdata-slot-key="([^"]*)"/.exec(attrs);
      if (slotM) el.dataset.slotKey = slotM[1];
      const rowM = /\bdata-row-key="([^"]*)"/.exec(attrs);
      if (rowM) el.dataset.rowKey = rowM[1];
      const cellM = /\bdata-cell-key="([^"]*)"/.exec(attrs);
      if (cellM) el.dataset.cellKey = cellM[1];
      const top = stack[stack.length - 1];
      el.parentNode = top;
      top.children.push(el);
      if (!VOID_TAGS.has(tag) && !full.endsWith("/>")) stack.push(el);
    }
  }

  class FakeEl {
    constructor(tagName = "div") {
      this.tagName = tagName.toUpperCase();
      this.id = "";
      this.children = [];
      this.parentNode = null;
      this.dataset = {};
      this.style = {};
      this.scrollLeft = 0;
      this.value = "";
      this.onclick = null;
      this._className = "";
      this._innerHTML = "";
      this._textContent = "";
    }
    get firstChild() {
      return this.children[0] || null;
    }
    get className() {
      return this._className;
    }
    set className(v) {
      this._className = String(v ?? "");
    }
    get classList() {
      const self = this;
      return {
        add: (...cls) => {
          const s = new Set(self._className.split(/\s+/).filter(Boolean));
          cls.forEach((c) => c && s.add(c));
          self._className = Array.from(s).join(" ");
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
    set innerHTML(v) {
      this._innerHTML = String(v ?? "");
      parseHtmlIntoChildren(this, this._innerHTML);
    }
    get textContent() {
      return this._textContent;
    }
    set textContent(v) {
      this._textContent = String(v ?? "");
    }
    getAttribute(name) {
      if (name === "data-slot-key") return this.dataset.slotKey ?? null;
      if (name === "data-row-key") return this.dataset.rowKey ?? null;
      if (name === "data-cell-key") return this.dataset.cellKey ?? null;
      if (name === "data-shell-mode") return this.dataset.shellMode ?? null;
      return null;
    }
    setAttribute(name, val) {
      if (name === "data-slot-key") this.dataset.slotKey = String(val);
      if (name === "data-row-key") this.dataset.rowKey = String(val);
      if (name === "data-cell-key") this.dataset.cellKey = String(val);
      if (name === "data-shell-mode") this.dataset.shellMode = String(val);
    }
    removeAttribute(name) {
      if (name === "data-shell-mode") delete this.dataset.shellMode;
    }
    appendChild(child) {
      if (!child) return child;
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }
    insertBefore(newNode, refNode) {
      if (!refNode) return this.appendChild(newNode);
      if (newNode.parentNode) newNode.parentNode.removeChild(newNode);
      const idx = this.children.indexOf(refNode);
      newNode.parentNode = this;
      if (idx >= 0) this.children.splice(idx, 0, newNode);
      else this.children.push(newNode);
      return newNode;
    }
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    }
    querySelectorAll(sel) {
      const res = [];
      const walk = (node) => {
        for (const c of node.children) {
          let ok = false;
          if (sel === "[data-slot-key]") ok = c.dataset.slotKey !== undefined;
          else if (sel.startsWith('[data-slot-key="')) ok = c.dataset.slotKey === sel.slice(16, -2);
          else if (sel.startsWith(".")) ok = c._className.split(/\s+/).includes(sel.slice(1));
          if (ok) res.push(c);
          walk(c);
        }
      };
      walk(this);
      return res;
    }
  }

  const reg = (id, tag = "div") => {
    const el = new FakeEl(tag);
    el.id = id;
    idMap.set(id, el);
    return el;
  };
  [
    "hero-matchplay",
    "hero-strokeplay",
    "hero-strokeplay-inner",
    "leaderboard-matchplay-section",
    "leaderboard-strokeplay-section",
    "nav-title",
    "nav-subtitle",
    "stroke-competition-tabs",
    "stroke-division-tabs",
    "stroke-course-filters",
    "btn-stroke-mode-table",
    "btn-stroke-mode-flights",
    "stroke-leaderboard-body",
    "stroke-team-panel",
    "stroke-empty-state",
    "stroke-search-input",
    "leaderboard-freshness-bar",
    "leaderboard-freshness-dot",
    "leaderboard-freshness-text",
    "leaderboard-freshness-pill",
    "matches-grid"
  ].forEach((id) => reg(id));

  return {
    idMap,
    FakeEl,
    documentMock: {
      hidden: false,
      visibilityState: "visible",
      title: "",
      documentElement: { style: { setProperty: vi.fn() } },
      body: { classList: { toggle: vi.fn() }, style: {} },
      getElementById: (id) => idMap.get(id) || null,
      querySelector: (sel) => idMap.get("stroke-leaderboard-body")?.querySelector(sel) || null,
      querySelectorAll: () => [],
      createElement: (tag) => new FakeEl(tag),
      addEventListener: vi.fn()
    }
  };
}

describe("P1.4 & P1.5 Structural Sharing, Revision Tracking & Delivery Dedupe", () => {
  beforeEach(() => {
    DataService.tournamentSlug = "giai-structural";
    DataService._tournamentRevision = 0;
    DataService._entityMap = { flights: new Map(), matches: new Map() };
    DataService._hasDeliveredOnce = false;
    DataService._lastDeliveredRevision = -1;
    DataService._lastDeliveredEntitySig = "";
    DataService._lastDeliveredSig = "";
    DataService._lastDeliveredPayloadRef = null;
    DataService.onData = null;
  });

  afterEach(() => {
    DataService.onData = null;
  });

  it("patchTournamentEntity updates ONLY the affected flight/match, preserves === identity for untouched entities, and bumps revision monotonically", () => {
    const base = generateLargeStrokeTournament(40); // 10 flights
    DataService._rebuildEntityMaps(base);
    DataService._bumpRevision(base, 1);

    const untouchedRefsBefore = base.flights.filter((fl) => fl.id !== "fl_005");
    const targetBefore = base.flights.find((fl) => fl.id === "fl_005");

    const patched1 = DataService.patchTournamentEntity(
      base,
      "flight",
      "fl_005",
      {
        ...targetBefore,
        scores: {
          ...targetBefore.scores,
          [targetBefore.players[0].id]: { ...targetBefore.scores[targetBefore.players[0].id], "10": 3 }
        },
        rev: 2,
        updatedAt: 1700000099000
      },
      { serverRev: 2 }
    );

    expect(patched1).not.toBe(base);
    expect(patched1.revision).toBeGreaterThan(base.revision);
    expect(patched1.flights).not.toBe(base.flights);

    const targetAfter = patched1.flights.find((fl) => fl.id === "fl_005");
    expect(targetAfter).not.toBe(targetBefore);
    expect(targetAfter.scores[targetBefore.players[0].id]["10"]).toBe(3);

    // Every single untouched flight MUST preserve exact === object reference identity
    const untouchedRefsAfter = patched1.flights.filter((fl) => fl.id !== "fl_005");
    expect(untouchedRefsAfter.length).toBe(untouchedRefsBefore.length);
    for (let i = 0; i < untouchedRefsBefore.length; i++) {
      expect(untouchedRefsAfter[i]).toBe(untouchedRefsBefore[i]);
    }

    // Second patch bumps revision monotonically again
    const patched2 = DataService.patchTournamentEntity(
      patched1,
      "flight",
      "fl_005",
      { ...targetAfter, rev: 3, updatedAt: 1700000105000 },
      { serverRev: 3 }
    );
    expect(patched2.revision).toBeGreaterThan(patched1.revision);

    // Match Play entity structural sharing
    const mpBase = DataService.normalizeTournament(
      createBlankTournament({ name: "MP Share", formatType: "match_play" })
    );
    mpBase.matches = [
      { id: "m1", day: 1, matchNumber: 1, format: "Fourball", teamAPlayers: [], teamBPlayers: [], holes: { "1": "A" }, rev: 1 },
      { id: "m2", day: 1, matchNumber: 2, format: "Fourball", teamAPlayers: [], teamBPlayers: [], holes: { "1": "B" }, rev: 1 }
    ];
    DataService._rebuildEntityMaps(mpBase);
    const mpPatched = DataService.patchTournamentEntity(
      mpBase,
      "match",
      "m1",
      { ...mpBase.matches[0], holes: { "1": "A", "2": "A" }, rev: 2 },
      { serverRev: 2 }
    );
    expect(mpPatched.matches[0]).not.toBe(mpBase.matches[0]);
    expect(mpPatched.matches[1]).toBe(mpBase.matches[1]); // untouched match preserved ===
  });

  it("cheap signature / revision dedupe skips identical payloads while delivering changed revisions", () => {
    const delivered = [];
    DataService.onData = (d) => delivered.push(d);

    const t1 = generateLargeStrokeTournament(12);
    DataService._bumpRevision(t1, 1);
    t1._revisionToken = t1.revision;

    // 1st delivery -> emitted
    expect(DataService._deliverData(t1, false)).toBe(true);
    expect(delivered.length).toBe(1);

    // Identical revision & signature -> skipped (returns false)
    const t1Copy = { ...t1, flights: t1.flights.slice() };
    expect(DataService._deliverData(t1Copy, false)).toBe(false);
    expect(delivered.length).toBe(1);

    // Changed revision via patchTournamentEntity -> delivered
    const target = t1.flights[0];
    const t2 = DataService.patchTournamentEntity(
      t1,
      "flight",
      target.id,
      {
        ...target,
        scores: { ...target.scores, [target.players[0].id]: { "1": 2 } },
        rev: 2,
        updatedAt: Date.now()
      },
      { serverRev: 2 }
    );
    expect(DataService._deliverData(t2, false)).toBe(true);
    expect(delivered.length).toBe(2);
  });
});

describe("P1.6 Persistence Optimization & Telemetry", () => {
  let setItemSpy;
  let storageMap;

  beforeEach(() => {
    vi.useFakeTimers();
    storageMap = new Map();
    setItemSpy = vi.fn((k, v) => storageMap.set(k, String(v)));
    vi.stubGlobal("localStorage", {
      getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: setItemSpy,
      removeItem: (k) => storageMap.delete(k)
    });

    DataService.mode = "firebase";
    DataService.tournamentSlug = "giai-persist-p1";
    DataService._lastPersistedRevision = -1;
    DataService._lastPersistedSlug = "";
    DataService._pendingPersistPayload = null;
    if (DataService._persistTimer) {
      clearTimeout(DataService._persistTimer);
      DataService._persistTimer = null;
    }
    DataService._persistenceStats = {
      stringifyMs: 0,
      setItemMs: 0,
      lastBytes: 0,
      writeTimestamps: [],
      skippedWrites: 0,
      debouncedWrites: 0,
      immediateWrites: 0
    };
  });

  afterEach(() => {
    if (DataService._persistTimer) {
      clearTimeout(DataService._persistTimer);
      DataService._persistTimer = null;
    }
    DataService._pendingPersistPayload = null;
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("writeLocal writes immediately & synchronously; writeLocalDebounced coalesces rapid SSE events into 1 write and skips unchanged revisions", () => {
    const t1 = generateLargeStrokeTournament(16);
    t1.revision = 1;

    // 1. Mutation path: writeLocal writes synchronously
    DataService.writeLocal(t1, { alreadyNormalized: true, immediate: true });
    expect(setItemSpy).toHaveBeenCalledTimes(1);
    expect(DataService._persistenceStats.immediateWrites).toBe(1);
    expect(DataService._persistenceStats.lastBytes).toBeGreaterThan(0);
    expect(typeof DataService._persistenceStats.stringifyMs).toBe("number");
    expect(typeof DataService._persistenceStats.setItemMs).toBe("number");

    // 2. Unchanged revision on writeLocalDebounced -> skipped, increments skippedWrites
    setItemSpy.mockClear();
    DataService.writeLocalDebounced(t1, { delayMs: 400, alreadyNormalized: true, reason: "sse_dup" });
    vi.advanceTimersByTime(1000);
    expect(setItemSpy).not.toHaveBeenCalled();
    expect(DataService._persistenceStats.skippedWrites).toBe(1);

    // 3. Burst of 5 rapid SSE events (revisions 2..6 within 200ms) -> coalesced into strictly 1 localStorage.setItem write
    for (let r = 2; r <= 6; r++) {
      const next = { ...t1, revision: r };
      DataService.writeLocalDebounced(next, { delayMs: 400, alreadyNormalized: true, reason: "pb_sse" });
      vi.advanceTimersByTime(50);
    }
    // Not written yet before debounce window elapses
    expect(setItemSpy).not.toHaveBeenCalled();

    // Advance past debounce delay (400ms) -> exactly 1 write with latest revision (6)
    vi.advanceTimersByTime(450);
    expect(setItemSpy).toHaveBeenCalledTimes(1);
    expect(DataService._persistenceStats.debouncedWrites).toBe(1);
    expect(DataService._lastPersistedRevision).toBe(6);

    const summary = DataService.getPersistenceTelemetrySummary();
    expect(summary).toMatchObject({
      immediateWrites: 1,
      debouncedWrites: 1,
      skippedWrites: 1
    });
    expect(summary.lastBytes).toBeGreaterThan(0);
    expect(summary.writesPerMin).toBe(2);
  });
});

describe("P1.4 Evaluation Cache & Scale Benchmarks (144, 500, 1.000 Golfers)", () => {
  beforeEach(() => {
    resetEvaluationCache();
  });

  it("evaluateTournamentCached transitions: full -> cache_hit (0 recompute) -> incremental (single flight) -> full on scoring config change", () => {
    const t = generateLargeStrokeTournament(144);
    DataService._rebuildEntityMaps(t);

    // 1. Initial full evaluation
    const r1 = evaluateTournamentCached(t);
    expect(r1.mode).toBe("full");
    expect(r1.cacheHit).toBe(false);
    expect(r1.computedEntities).toBe(t.flights.length);
    expect(r1.reusedEntities).toBe(0);

    // 2. Identical tournament -> cache_hit with 0 recompute
    const r2 = evaluateTournamentCached(t);
    expect(r2.mode).toBe("cache_hit");
    expect(r2.cacheHit).toBe(true);
    expect(r2.computedEntities).toBe(0);
    expect(r2.reusedEntities).toBe(t.flights.length);
    expect(r2.evaluation).toBe(r1.evaluation);

    // 3. Single-flight score patch -> incremental evaluation reuses 35/36 flights
    const targetFl = t.flights[10];
    const patched = DataService.patchTournamentEntity(t, "flight", targetFl.id, {
      ...targetFl,
      scores: {
        ...targetFl.scores,
        [targetFl.players[0].id]: { ...targetFl.scores[targetFl.players[0].id], "10": 3 }
      },
      rev: 2,
      updatedAt: Date.now()
    });
    const r3 = evaluateTournamentCached(patched);
    expect(r3.mode).toBe("incremental");
    expect(r3.cacheHit).toBe(false);
    expect(r3.computedEntities).toBe(1);
    expect(r3.reusedEntities).toBe(t.flights.length - 1);

    // 4. Scoring config change (maxScoreCap / countbackRule) -> falls back to full recompute
    const configChanged = {
      ...patched,
      settings: {
        ...patched.settings,
        maxScoreCap: patched.settings.maxScoreCap === "triple_bogey" ? "none" : "triple_bogey",
        countbackRule: "last_9_6_3_1"
      }
    };
    const r4 = evaluateTournamentCached(configChanged);
    expect(r4.mode).toBe("full");
    expect(r4.cacheHit).toBe(false);
    expect(r4.computedEntities).toBe(t.flights.length);
    expect(r4.reusedEntities).toBe(0);
  });

  for (const count of [144, 500, 1000]) {
    it(`Benchmark (${count} golfers): incremental single-flight update + evaluation is fast and matches fresh full StrokePlayEngine.evaluateTournament`, () => {
      const cache = createEvaluationCache();
      const t = generateLargeStrokeTournament(count);
      DataService._rebuildEntityMaps(t);

      // Warm full evaluation
      const tFull0 = performance.now();
      const initial = cache.evaluate(t);
      const initialFullMs = performance.now() - tFull0;
      expect(initial.mode).toBe("full");

      // Patch 1 flight in the middle with guaranteed score change
      const midIdx = Math.floor(t.flights.length / 2);
      const fl = t.flights[midIdx];
      const pid = fl.players[0].id;
      const prevH11 = Number(fl.scores?.[pid]?.["11"]) || 4;
      const nextH11 = prevH11 === 3 ? 6 : 3;
      const tPatch0 = performance.now();
      const patched = DataService.patchTournamentEntity(t, "flight", fl.id, {
        ...fl,
        scores: {
          ...fl.scores,
          [pid]: { ...fl.scores[pid], "11": nextH11, "12": 2 }
        },
        rev: 2,
        updatedAt: Date.now()
      });
      const incRes = cache.evaluate(patched);
      const incTotalMs = performance.now() - tPatch0;

      // Fresh reference full evaluation
      const tRef0 = performance.now();
      const refEval = StrokePlayEngine.evaluateTournament(patched);
      const refFullMs = performance.now() - tRef0;

      console.log(
        `[BENCHMARK ${count} golfers] initialFull=${initialFullMs.toFixed(2)}ms | patch+incremental=${incTotalMs.toFixed(2)}ms | freshFull=${refFullMs.toFixed(2)}ms | reused=${incRes.reusedEntities}/${t.flights.length}`
      );

      expect(incRes.mode).toBe("incremental");
      expect(incRes.computedEntities).toBe(1);
      expect(incRes.reusedEntities).toBe(t.flights.length - 1);
      // Generous upper bound for CI/Windows while proving real speed (higher margin under V8 coverage instrumentation)
      const maxIncMs = process.env.VITEST_COVERAGE === "1" ? 350 : 150;
      expect(incTotalMs).toBeLessThan(maxIncMs);

      // Exact parity on rankings, gross, net across ALL golfers
      const incList = incRes.evaluation.grossLeaderboard;
      const refList = refEval.grossLeaderboard;
      expect(incList.length).toBe(refList.length);
      expect(incList.length).toBe(count);

      for (let i = 0; i < refList.length; i++) {
        expect(incList[i].id).toBe(refList[i].id);
        expect(incList[i].rank).toBe(refList[i].rank);
        expect(incList[i].grossTotal).toBe(refList[i].grossTotal);
        expect(incList[i].netTotal).toBe(refList[i].netTotal);
      }

      // Division leaderboards parity
      expect(incRes.evaluation.divisions.length).toBe(refEval.divisions.length);
      for (const div of refEval.divisions) {
        const incDiv = incRes.evaluation.divisionLeaderboards[div.id] || [];
        const refDiv = refEval.divisionLeaderboards[div.id] || [];
        expect(incDiv.length).toBe(refDiv.length);
        for (let j = 0; j < refDiv.length; j++) {
          expect(incDiv[j].id).toBe(refDiv[j].id);
          expect(incDiv[j].rank).toBe(refDiv[j].rank);
          expect(incDiv[j].netTotal).toBe(refDiv[j].netTotal);
        }
      }
    });
  }
});

describe("P1.5 Large-Scale Leaderboard (keyed-patcher, excluded golfers, team standings, windowing, deep-links)", () => {
  let dom;

  beforeEach(() => {
    dom = createMockDom();
    vi.stubGlobal("document", dom.documentMock);
    vi.stubGlobal("window", {
      location: { origin: "https://dragonlivescore.com", pathname: "/giai-scale", search: "", hash: "" },
      history: { replaceState: vi.fn(), pushState: vi.fn() }
    });
    vi.stubGlobal("navigator", { onLine: true });
    LeaderboardUI.resetRenderCache();
  });

  afterEach(() => {
    LeaderboardUI.resetRenderCache();
    vi.unstubAllGlobals();
  });

  it("getItemVersion skips unchanged rows on 500 golfers (only 1 row patched on single-golfer score update)", () => {
    const container = dom.documentMock.createElement("tbody");
    const items = Array.from({ length: 500 }, (_, i) => ({
      id: `g_${i + 1}`,
      score: 72 + (i % 10),
      rank: i + 1
    }));

    const patchSpy = vi.fn((node, item) => {
      node.textContent = `${item.rank}:${item.score}`;
      return { mutated: true, cellsPatched: 1 };
    });

    const opts = {
      getKey: (g) => g.id,
      getItemVersion: (g) => `${g.rank}|${g.score}`,
      createNode: (g) => {
        const tr = dom.documentMock.createElement("tr");
        tr.textContent = `${g.rank}:${g.score}`;
        return tr;
      },
      patchNode: patchSpy
    };

    const s1 = patchKeyedList(container, items, opts);
    expect(s1.created).toBe(500);
    expect(patchSpy).not.toHaveBeenCalled();

    // Update only 1 golfer out of 500
    const nextItems = items.map((g, idx) => (idx === 250 ? { ...g, score: g.score - 1 } : g));
    const s2 = patchKeyedList(container, nextItems, opts);

    expect(s2.created).toBe(0);
    expect(s2.reused).toBe(500);
    expect(s2.nodesPatched).toBe(1);
    expect(patchSpy).toHaveBeenCalledTimes(1);
    expect(patchSpy.mock.calls[0][1].id).toBe("g_251");

    resetElementCache(container);
  });

  it("excluded golfers list uses keyed patching and reuses existing DOM nodes on update", () => {
    const t = generateLargeStrokeTournament(16, { withExcluded: true });
    const ev1 = StrokePlayEngine.evaluateTournament(t);
    expect(ev1.excludedGolfers.length).toBe(3);

    const app = {
      state: {
        view: "leaderboard",
        tvMode: false,
        tournament: t,
        evaluation: ev1,
        strokeCompetitionTab: "individual",
        strokeDivisionTab: "gross",
        strokeCourseFilter: "all",
        strokeStatusFilter: "all",
        strokeDisplayMode: "table",
        strokeSearchQuery: "",
        connection: { mode: "local", connected: true }
      },
      openGolferScorecard: vi.fn()
    };

    LeaderboardUI.render(app);

    const bodyEl = dom.idMap.get("stroke-leaderboard-body");
    const excludedRowsWrap = bodyEl.querySelector('[data-slot-key="excluded-rows"]');
    expect(excludedRowsWrap).not.toBeNull();
    expect(excludedRowsWrap.children.length).toBe(3);
    const firstNodeRefs = excludedRowsWrap.children.slice();

    // Update score of 1st excluded golfer and re-render
    const fl1 = t.flights[0];
    const exPid = fl1.players[0].id;
    const t2 = DataService.patchTournamentEntity(t, "flight", fl1.id, {
      ...fl1,
      scores: { ...fl1.scores, [exPid]: { ...fl1.scores[exPid], "10": 5 } },
      rev: 2
    });
    app.state.tournament = t2;
    app.state.evaluation = StrokePlayEngine.evaluateTournament(t2);

    LeaderboardUI.render(app, new Set([exPid]));

    const afterRefs = excludedRowsWrap.children.slice();
    expect(afterRefs.length).toBe(3);
    // Exact same DOM node instances reused (keyed patching, not innerHTML wipe!)
    for (let i = 0; i < 3; i++) {
      expect(afterRefs[i]).toBe(firstNodeRefs[i]);
    }
  });

  it("Team Standings Tier 1 uses keyed patching and reuses existing DOM rows on score updates", () => {
    const t = generateLargeStrokeTournament(32, { withTeams: true });
    const ev1 = StrokePlayEngine.evaluateTournament(t);
    expect(ev1.teamCompetition?.enabled).toBe(true);
    expect(ev1.teamCompetition.teams.length).toBeGreaterThan(0);

    const app = {
      state: {
        view: "leaderboard",
        tvMode: false,
        tournament: t,
        evaluation: ev1,
        strokeCompetitionTab: "team",
        strokeDivisionTab: "gross",
        strokeCourseFilter: "all",
        strokeStatusFilter: "all",
        strokeDisplayMode: "table",
        strokeTeamViewMode: "by_club",
        strokeTeamClubFilter: "all",
        strokeTeamDivisionFilter: "all",
        strokeSearchQuery: "",
        connection: { mode: "local", connected: true }
      },
      openGolferScorecard: vi.fn()
    };

    LeaderboardUI.render(app);

    const teamPanel = dom.idMap.get("stroke-team-panel");
    const desktopTbody = teamPanel.querySelector('[data-slot-key="team-desktop-tbody"]');
    expect(desktopTbody).not.toBeNull();
    const initialNodesByKey = new Map(desktopTbody.children.map((tr) => [tr.dataset.rowKey, tr]));
    expect(initialNodesByKey.size).toBe(ev1.teamCompetition.teams.length);

    // Patch a golfer score and re-render team standings
    const fl1 = t.flights[0];
    const pid = fl1.players[0].id;
    const t2 = DataService.patchTournamentEntity(t, "flight", fl1.id, {
      ...fl1,
      scores: { ...fl1.scores, [pid]: { ...fl1.scores[pid], "10": 2 } },
      rev: 2
    });
    app.state.tournament = t2;
    app.state.evaluation = StrokePlayEngine.evaluateTournament(t2);

    LeaderboardUI.render(app, new Set([pid]));

    expect(LeaderboardUI._lastTeamPatchStats.desktop.created).toBe(0);
    expect(LeaderboardUI._lastTeamPatchStats.desktop.reused).toBe(initialNodesByKey.size);
    for (const tr of desktopTbody.children) {
      expect(tr).toBe(initialNodesByKey.get(tr.dataset.rowKey));
    }
  });

  it("enables progressive windowing for >500 golfers (initial 200 + expand button) and disables windowing in TV Mode", () => {
    const t = generateLargeStrokeTournament(520);
    const ev = StrokePlayEngine.evaluateTournament(t);

    const app = {
      state: {
        view: "leaderboard",
        tvMode: false,
        strokeShowAllRows: false,
        strokeVisibleRowLimit: 200,
        tournament: t,
        evaluation: ev,
        strokeCompetitionTab: "individual",
        strokeDivisionTab: "gross",
        strokeCourseFilter: "all",
        strokeStatusFilter: "all",
        strokeDisplayMode: "table",
        strokeSearchQuery: "",
        connection: { mode: "local", connected: true }
      },
      openGolferScorecard: vi.fn()
    };

    // Normal mode (>500 golfers): renders initial 200 + expand button
    LeaderboardUI.render(app);
    expect(LeaderboardUI._lastPatchStats.totalFiltered).toBe(520);
    expect(LeaderboardUI._lastPatchStats.renderedCount).toBe(200);

    const bodyEl = dom.idMap.get("stroke-leaderboard-body");
    const desktopTbody = bodyEl.querySelector('[data-slot-key="desktop-tbody"]');
    const windowFooter = bodyEl.querySelector('[data-slot-key="window-footer"]');
    expect(desktopTbody.children.length).toBe(200);
    expect(windowFooter.classList.contains("hidden")).toBe(false);
    expect(windowFooter.innerHTML).toContain("App.expandStrokeLeaderboardWindow()");
    expect(windowFooter.innerHTML).toContain("200/520");

    // TV Mode: disables windowing and renders all 520 rows
    app.state.tvMode = true;
    LeaderboardUI.render(app);
    expect(LeaderboardUI._lastPatchStats.renderedCount).toBe(520);
    expect(desktopTbody.children.length).toBe(520);
    expect(windowFooter.classList.contains("hidden")).toBe(true);
  });

  it("parses Leaderboard deep-link URL params (?division=&status=&q=&flight=&golfer=) while preserving ?pin= and ?tv=", () => {
    const t = generateLargeStrokeTournament(12, { withTeams: true });
    const ev = StrokePlayEngine.evaluateTournament(t);

    const makeNavHost = (searchStr) => {
      vi.stubGlobal("window", {
        location: {
          origin: "https://dragonlivescore.com",
          pathname: "/giai-deeplink",
          search: searchStr,
          hash: ""
        },
        history: { replaceState: vi.fn(), pushState: vi.fn() }
      });

      const host = {
        ...navigationMixin,
        state: {
          currentSlug: "giai-deeplink",
          tournament: t,
          evaluation: ev,
          strokeCompetitionTab: "individual",
          strokeDivisionTab: "gross",
          strokeStatusFilter: "all",
          strokeSearchQuery: "",
          strokeDisplayMode: "table",
          strokeFiltersOpen: false,
          highlightedGolferId: "",
          leaderboardFilter: "all",
          matchSearchQuery: "",
          systemAdminLoggedIn: false
        },
        _stopLeaderboardFreshnessTimer: vi.fn(),
        flushAllPendingCaddieDrafts: vi.fn(),
        clearCaddieLockTimer: vi.fn(),
        _clearPeriodicBackupTimer: vi.fn(),
        _clearCaddieSessionCache: vi.fn(),
        getRouteSlugFromLocation: () => "giai-deeplink",
        navigate: vi.fn(),
        loadPortalTournaments: vi.fn(),
        refreshSystemDashboard: vi.fn(),
        connectTournament: vi.fn(),
        openTournamentSlug: vi.fn()
      };
      return host;
    };

    // 1. Standard deep link with division, status, q, golfer
    const targetGolferId = ev.grossLeaderboard[2].id;
    const host1 = makeNavHost(`?division=team&status=playing&q=Golfer&golfer=${targetGolferId}`);
    // Parse query params (same logic as handleRouteChange)
    const p1 = new URLSearchParams(window.location.search);
    host1._pendingUrlPin = p1.get("pin") ? p1.get("pin").trim().toUpperCase() : null;
    host1._pendingLeaderboardDeepLink = {
      division: p1.get("division") || "",
      status: (p1.get("status") || "").toLowerCase(),
      q: p1.get("q") || "",
      flight: p1.get("flight") || "",
      golfer: p1.get("golfer") || ""
    };

    const openedGolferId = host1._applyPendingLeaderboardDeepLink(t, ev, true);
    expect(openedGolferId).toBe(targetGolferId);
    expect(host1.state.strokeStatusFilter).toBe("live");
    expect(host1.state.strokeSearchQuery).toBe("Golfer");
    expect(host1.state.highlightedGolferId).toBe(targetGolferId);

    // 2. Flight deep link switches to flights mode
    const hostFlight = makeNavHost("?flight=fl_002");
    hostFlight._pendingUrlPin = null;
    hostFlight._pendingLeaderboardDeepLink = { division: "", status: "", q: "", flight: "fl_002", golfer: "" };
    hostFlight._applyPendingLeaderboardDeepLink(t, ev, true);
    expect(hostFlight.state.strokeDisplayMode).toBe("flights");
    expect(hostFlight.state.strokeSearchQuery).toBe("Flight 002");

    // 3. Preserves ?pin= (deep link does NOT hijack caddie PIN flow)
    const hostPin = makeNavHost("?pin=4821&division=team&status=live");
    hostPin._pendingUrlPin = "4821";
    hostPin._pendingLeaderboardDeepLink = { division: "team", status: "live", q: "", flight: "", golfer: "" };
    const resPin = hostPin._applyPendingLeaderboardDeepLink(t, ev, true);
    expect(resPin).toBe("");
    expect(hostPin.state.strokeCompetitionTab).toBe("individual");
    expect(hostPin._pendingUrlPin).toBe("4821");

    // 4. Preserves ?tv=1 alongside deep-link params via handleRouteChange parsing
    const origConnect = DataService.connectTournament;
    DataService.connectTournament = vi.fn();
    try {
      const hostTv = makeNavHost("?tv=1&division=team&status=finished");
      hostTv.handleRouteChange();
      expect(hostTv._pendingUrlTvConfig).toBeTruthy();
      expect(hostTv._pendingUrlTvConfig.enabled).toBe(true);
      expect(hostTv._pendingLeaderboardDeepLink).toMatchObject({
        division: "team",
        status: "finished"
      });
    } finally {
      DataService.connectTournament = origConnect;
    }

    // 5. buildLeaderboardDeepLink produces expected URL
    const builtUrl = host1.buildLeaderboardDeepLink({ flight: "fl_001" });
    expect(builtUrl).toContain("https://dragonlivescore.com/giai-deeplink?");
    expect(builtUrl).toContain("status=live");
    expect(builtUrl).toContain("q=Golfer");
    expect(builtUrl).toContain(`golfer=${targetGolferId}`);
    expect(builtUrl).toContain("flight=fl_001");
  });
});
