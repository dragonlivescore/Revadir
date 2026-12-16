import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { DataService } from "../js/services/data-service.js";
import { StrokePlayEngine } from "../js/engines/stroke-play-engine.js";
import { MatchPlayEngine } from "../js/engines/match-play-engine.js";
import { LeaderboardUI } from "../js/ui/leaderboard-ui.js";
import { patchHtmlIfChanged, patchTextIfChanged } from "../js/ui/leaderboard/keyed-patcher.js";
import { navigationMixin } from "../js/app/navigation.js";
import { buildTvRotationSequence } from "../js/app/tv-mode.js";

function createDomEnvironment() {
  const metrics = {
    created: 0,
    innerHtmlWrites: 0,
    textWrites: 0,
    classWrites: 0,
    inserts: 0,
    removes: 0,
    reset() {
      this.created = 0;
      this.innerHtmlWrites = 0;
      this.textWrites = 0;
      this.classWrites = 0;
      this.inserts = 0;
      this.removes = 0;
    }
  };

  const VOID_TAGS = new Set(["img", "input", "br", "hr", "meta", "link"]);
  const idMap = new Map();

  function parseHtmlIntoChildren(parent, htmlStr) {
    parent.children.length = 0;
    const str = String(htmlStr || "");
    if (!str.includes("<")) return;

    const stack = [parent];
    const tagRe = /<\/?([a-zA-Z0-9-]+)([^>]*)>/g;
    let match;
    while ((match = tagRe.exec(str)) !== null) {
      const full = match[0];
      const tag = match[1].toLowerCase();
      const attrs = match[2] || "";
      if (full.startsWith("</")) {
        if (stack.length > 1) stack.pop();
        continue;
      }

      const el = new FakeElement(tag, false);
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
      const sfilterM = /\bdata-sfilter="([^"]*)"/.exec(attrs);
      if (sfilterM) el.dataset.sfilter = sfilterM[1];
      const filterM = /\bdata-filter="([^"]*)"/.exec(attrs);
      if (filterM) el.dataset.filter = filterM[1];

      const top = stack[stack.length - 1];
      el.parentNode = top;
      top.children.push(el);

      const selfClosing = VOID_TAGS.has(tag) || full.endsWith("/>");
      if (!selfClosing) {
        stack.push(el);
      }
    }
  }

  class FakeElement {
    constructor(tagName = "div", countCreate = true) {
      this.tagName = tagName.toUpperCase();
      this.id = "";
      this.children = [];
      this.parentNode = null;
      this.dataset = {};
      this.style = {};
      this.scrollLeft = 0;
      this.onclick = null;
      this._className = "";
      this._innerHTML = "";
      this._textContent = "";
      if (countCreate) metrics.created++;
    }

    get firstChild() {
      return this.children[0] || null;
    }

    get className() {
      return this._className;
    }

    set className(val) {
      this._className = String(val ?? "");
      metrics.classWrites++;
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
      metrics.innerHtmlWrites++;
      parseHtmlIntoChildren(this, this._innerHTML);
    }

    get textContent() {
      return this._textContent;
    }

    set textContent(val) {
      this._textContent = String(val ?? "");
      metrics.textWrites++;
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

    removeAttribute() {}

    appendChild(child) {
      if (!child) return child;
      if (child.parentNode) {
        child.parentNode.removeChild(child);
      }
      child.parentNode = this;
      this.children.push(child);
      metrics.inserts++;
      return child;
    }

    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        child.parentNode = null;
        metrics.removes++;
      }
      return child;
    }

    insertBefore(newNode, refNode) {
      if (!refNode) return this.appendChild(newNode);
      if (newNode.parentNode) {
        newNode.parentNode.removeChild(newNode);
      }
      const idx = this.children.indexOf(refNode);
      newNode.parentNode = this;
      if (idx >= 0) this.children.splice(idx, 0, newNode);
      else this.children.push(newNode);
      metrics.inserts++;
      return newNode;
    }

    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    }

    querySelectorAll(sel) {
      const results = [];
      const walk = (node) => {
        for (const child of node.children) {
          let match = false;
          if (sel === "[data-slot-key]") {
            match = child.dataset.slotKey !== undefined;
          } else if (sel.startsWith('[data-slot-key="')) {
            const target = sel.slice(16, -2);
            match = child.dataset.slotKey === target;
          } else if (sel.startsWith(".")) {
            const cls = sel.slice(1);
            match = child._className.split(/\s+/).includes(cls);
          }
          if (match) results.push(child);
          walk(child);
        }
      };
      walk(this);
      return results;
    }
  }

  const registerId = (id, tag = "div") => {
    const el = new FakeElement(tag, false);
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
    "stroke-division-tabs",
    "stroke-course-filters",
    "btn-stroke-mode-table",
    "btn-stroke-mode-flights",
    "stroke-leaderboard-body",
    "stroke-empty-state",
    "matches-grid",
    "matches-empty",
    "matches-empty-title",
    "matches-empty-desc",
    "lb-total-matches-pill",
    "lb-tournament-name",
    "lb-tournament-subtitle",
    "lb-match-result-status-wrap",
    "lb-hero-eyebrow",
    "lb-right-crest",
    "lb-mobile-tournament-logo",
    "lb-team-a-logo-wrap",
    "lb-team-b-logo-wrap",
    "lb-team-a-name",
    "lb-team-b-name",
    "lb-captain-a",
    "lb-captain-b",
    "lb-confirmed-a",
    "lb-confirmed-b",
    "lb-projected-a",
    "lb-projected-b",
    "lb-target-badge",
    "lb-days-breakdown",
    "lb-match-counts",
    "lb-bar-a",
    "lb-bar-b",
    "lb-victory-banner",
    "lb-victory-text",
    "lb-ntp-note",
    "lb-day-tabs",
    "lb-section-heading"
  ].forEach((id) => registerId(id));

  const documentMock = {
    hidden: false,
    title: "",
    activeElement: null,
    documentElement: { style: { setProperty: vi.fn() } },
    body: { classList: { toggle: vi.fn() }, style: {} },
    getElementById: (id) => idMap.get(id) || null,
    querySelector: (sel) => (sel === ".stroke-desktop-table" ? idMap.get("stroke-leaderboard-body")?.querySelector(".stroke-desktop-table") || null : null),
    querySelectorAll: () => [],
    createElement: (tag) => new FakeElement(tag, true),
    addEventListener: vi.fn()
  };

  return { documentMock, idMap, metrics, FakeElement };
}

function make144GolferStrokeTournament() {
  const flights = {};
  for (let f = 1; f <= 36; f++) {
    const fId = `fl_${String(f).padStart(2, "0")}`;
    const players = [];
    const scores = {};
    for (let j = 1; j <= 4; j++) {
      const pIdx = (f - 1) * 4 + j;
      const pId = `p_${String(pIdx).padStart(3, "0")}`;
      const hdc = pIdx % 25;
      players.push({ id: pId, name: `Golfer ${pIdx}`, hdc, divisionId: hdc <= 12 ? "div_a" : "div_b" });
      scores[pId] = { "1": 4, "2": 4, "3": 4 };
    }
    flights[fId] = {
      id: fId,
      flightNumber: f,
      flightName: `Flight ${String(f).padStart(2, "0")}`,
      courseCombo: "AB",
      startHole: 1,
      players,
      scores
    };
  }
  return DataService.normalizeTournament({
    schemaVersion: 6,
    storageLayout: "sharded_v2",
    settings: {
      name: "Giải 144 Golfer Test",
      formatType: "stroke_net",
      courseCombo: "AB",
      activeCourseCombos: ["AB"]
    },
    flights,
    matches: {}
  });
}

function makeMatchTournament(count = 20) {
  const matches = {};
  for (let i = 1; i <= count; i++) {
    const id = `d1_m${String(i).padStart(2, "0")}`;
    matches[id] = {
      id,
      day: 1,
      matchNumber: i,
      format: "SM",
      courseCombo: "AB",
      startHole: 1,
      teamAPlayers: [{ name: `Tiger ${i}`, hdc: 10 }],
      teamBPlayers: [{ name: `Lion ${i}`, hdc: 10 }],
      holes: { "1": i % 2 === 0 ? "TIGER" : "LION" }
    };
  }
  return DataService.normalizeTournament({
    schemaVersion: 6,
    storageLayout: "sharded_v2",
    settings: {
      name: "Giải Match Play P1.2",
      formatType: "match_up_cap",
      multiDayMatchPlay: false,
      matchDaysCount: 1,
      teamAName: "ICT TIGER",
      teamBName: "ICT LION"
    },
    matches,
    flights: {}
  });
}

describe("Task P1.2 — Keyed Patching & Render Batching cho Leaderboard", () => {
  let dom;

  beforeEach(() => {
    dom = createDomEnvironment();
    vi.stubGlobal("document", dom.documentMock);
    vi.stubGlobal("window", {
      scrollTo: vi.fn(),
      addEventListener: vi.fn(),
      location: { search: "", pathname: "/test-p12", origin: "http://localhost:4173" }
    });
    vi.stubGlobal("navigator", { onLine: true });
    LeaderboardUI.resetRenderCache();
  });

  afterEach(() => {
    LeaderboardUI.resetRenderCache();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("1. Stroke Play 144 golfer: cập nhật 1 golfer tái sử dụng 100% node tr/mobile, chỉ patch đúng row/cell đổi và giữ handler + scrollLeft", () => {
    const tournament = make144GolferStrokeTournament();
    // Cho golfer cuối bảng (p_144) có điểm kém nhất ngay từ đầu để luôn giữ nguyên vị trí 144 khi cộng thêm điểm hố 4
    tournament.flights[35].scores.p_144 = { "1": 8, "2": 8, "3": 8 };
    const evaluation = StrokePlayEngine.evaluateTournament(tournament);
    const openScorecardSpy = vi.fn();

    const app = {
      state: {
        tournament,
        evaluation,
        view: "leaderboard",
        strokeDivisionTab: "gross",
        strokeDisplayMode: "table",
        strokeStatusFilter: "all",
        strokeCourseFilter: "all",
        strokeSearchQuery: ""
      },
      openGolferScorecard: openScorecardSpy
    };
    globalThis.window.App = app;

    LeaderboardUI.render(app, new Set());
    expect(LeaderboardUI._lastPatchStats.desktop.total).toBe(144);
    expect(LeaderboardUI._lastPatchStats.desktop.created).toBe(144);

    const bodyEl = dom.idMap.get("stroke-leaderboard-body");
    const tbody = bodyEl.querySelector('[data-slot-key="desktop-tbody"]');
    const scrollBox = bodyEl.querySelector(".stroke-desktop-table");
    scrollBox.scrollLeft = 240;

    // Lưu tham chiếu node & focus input để kiểm tra giữ nguyên danh tính DOM sau patch
    const firstRowRef = tbody.children[0];
    const unchangedRowRef = tbody.children[50];
    const unchangedCells = unchangedRowRef.children.slice();
    const searchInput = { id: "stroke-search-input" };
    dom.documentMock.activeElement = searchInput;

    // Cập nhật điểm hố 4 cho đúng 1 golfer đang đứng cuối (Golfer p_144) -> chỉ đổi 1 golfer, chưa vượt hạng
    dom.metrics.reset();
    tournament.flights[35].scores.p_144["4"] = 9; // +5 ở hố 4 để giữ vị trí cuối bảng, chỉ đổi Thru/Gross/ToPar/Net
    app.state.evaluation = StrokePlayEngine.evaluateTournament(tournament);

    LeaderboardUI.render(app, new Set(["p_144"]));

    expect(LeaderboardUI._lastPatchStats.desktop.reused).toBe(144);
    expect(LeaderboardUI._lastPatchStats.desktop.created).toBe(0);
    expect(LeaderboardUI._lastPatchStats.desktop.moved).toBe(0);
    expect(LeaderboardUI._lastPatchStats.desktop.nodesPatched).toBe(1);
    expect(LeaderboardUI._lastPatchStats.desktop.cellsPatched).toBeGreaterThanOrEqual(4);
    expect(LeaderboardUI._lastPatchStats.desktop.cellsPatched).toBeLessThanOrEqual(6);

    // Node <tr> và <td> của golfer không đổi được giữ nguyên danh tính 100%
    expect(tbody.children[0]).toBe(firstRowRef);
    expect(tbody.children[50]).toBe(unchangedRowRef);
    expect(unchangedRowRef.children[4]).toBe(unchangedCells[4]);
    expect(dom.metrics.created).toBe(0);

    // Scroll & activeElement & click handler trên node cũ vẫn nguyên vẹn
    expect(scrollBox.scrollLeft).toBe(240);
    expect(dom.documentMock.activeElement).toBe(searchInput);
    tbody.children[0].onclick();
    expect(openScorecardSpy).toHaveBeenCalledTimes(1);
  });

  it("2. Đảo hạng khi 1 golfer bứt lên giữ nguyên danh tính row và khớp thứ tự StrokePlayEngine", () => {
    const tournament = make144GolferStrokeTournament();
    const app = {
      state: {
        tournament,
        evaluation: StrokePlayEngine.evaluateTournament(tournament),
        view: "leaderboard",
        strokeDivisionTab: "gross",
        strokeDisplayMode: "table",
        strokeStatusFilter: "all",
        strokeCourseFilter: "all",
        strokeSearchQuery: ""
      },
      openGolferScorecard: vi.fn()
    };

    LeaderboardUI.render(app);
    const tbody = dom.idMap.get("stroke-leaderboard-body").querySelector('[data-slot-key="desktop-tbody"]');
    const targetOldRef = tbody.children.find((r) => r.dataset.rowKey === "p_144");

    // Golfer p_144 ghi chuỗi birdie hố 4..6 -> leo lên top 1!
    tournament.flights[35].scores.p_144 = { "1": 3, "2": 3, "3": 3, "4": 3, "5": 3 };
    app.state.evaluation = StrokePlayEngine.evaluateTournament(tournament);
    LeaderboardUI.render(app, new Set(["p_144"]));

    expect(app.state.evaluation.grossLeaderboard[0].id).toBe("p_144");
    expect(tbody.children[0].dataset.rowKey).toBe("p_144");
    expect(tbody.children[0]).toBe(targetOldRef);
    expect(LeaderboardUI._lastPatchStats.desktop.created).toBe(0);
    expect(LeaderboardUI._lastPatchStats.desktop.reused).toBe(144);
  });

  it("3. Filter/search, chuyển division tab (intentional full rebuild) và chế độ Flight Grid", () => {
    const tournament = make144GolferStrokeTournament();
    const app = {
      ...navigationMixin,
      state: {
        tournament,
        evaluation: StrokePlayEngine.evaluateTournament(tournament),
        view: "leaderboard",
        strokeDivisionTab: "gross",
        strokeDisplayMode: "table",
        strokeStatusFilter: "all",
        strokeCourseFilter: "all",
        strokeSearchQuery: ""
      },
      openGolferScorecard: vi.fn()
    };

    LeaderboardUI.render(app);
    expect(LeaderboardUI._lastPatchStats.desktop.total).toBe(144);

    // Search đúng tên "Golfer 99"
    app.state.strokeSearchQuery = "Golfer 99";
    app.setStrokeStatusFilter("live");
    expect(LeaderboardUI._lastPatchStats.desktop.total).toBe(1);

    // Bỏ search -> khôi phục đủ 144
    app.state.strokeSearchQuery = "";
    app.setStrokeStatusFilter("all");
    expect(LeaderboardUI._lastPatchStats.desktop.total).toBe(144);

    // Đổi sang Bảng khác có chủ đích -> forceFullRender tạo lại node sạch
    app.setStrokeDivisionTab("div_a");
    expect(LeaderboardUI._lastPatchStats.desktop.created).toBe(LeaderboardUI._lastPatchStats.desktop.total);

    // Chuyển sang Flight Grid & patch đúng 1 flight thay đổi (dùng điểm cao để không đảo danh hiệu prize badge giữa các flight)
    app.setStrokeDisplayMode("flights");
    expect(LeaderboardUI._lastPatchStats.mode).toBe("stroke_flights");
    expect(LeaderboardUI._lastPatchStats.flights.total).toBe(36);

    tournament.flights[35].scores.p_144["4"] = 9;
    app.state.evaluation = StrokePlayEngine.evaluateTournament(tournament);
    LeaderboardUI.render(app, new Set(["p_144"]));
    expect(LeaderboardUI._lastPatchStats.flights.reused).toBe(36);
    expect(LeaderboardUI._lastPatchStats.flights.nodesPatched).toBe(1);
  });

  it("4. Match Play keyed card patching: chỉ sửa card trận thay đổi và giữ nguyên node/handler các trận khác", () => {
    const tournament = makeMatchTournament(20);
    const openMatchSpy = vi.fn();
    const app = {
      state: {
        tournament,
        evaluation: MatchPlayEngine.evaluateTournament(tournament),
        view: "leaderboard",
        leaderboardDay: "1",
        leaderboardFilter: "all"
      },
      openScorecardModal: openMatchSpy
    };
    globalThis.window.App = app;

    LeaderboardUI.render(app);
    expect(LeaderboardUI._lastPatchStats.mode).toBe("match");
    expect(LeaderboardUI._lastPatchStats.matches.total).toBe(20);

    const grid = dom.idMap.get("matches-grid");
    const untouchedCard = grid.children[10];
    const changedCard = grid.children[0];

    dom.metrics.reset();
    tournament.matches[0].holes["2"] = "TIGER";
    app.state.evaluation = MatchPlayEngine.evaluateTournament(tournament);
    LeaderboardUI.render(app, new Set(["d1_m01"]));

    expect(LeaderboardUI._lastPatchStats.matches.reused).toBe(20);
    expect(LeaderboardUI._lastPatchStats.matches.created).toBe(0);
    expect(LeaderboardUI._lastPatchStats.matches.nodesPatched).toBe(1);
    expect(grid.children[10]).toBe(untouchedCard);
    expect(grid.children[0]).toBe(changedCard);

    changedCard.onclick();
    expect(openMatchSpy).toHaveBeenCalledWith("d1_m01");
  });

  it("5. Coalescing nhiều event cùng tick trong handleDataUpdate & debounce search", async () => {
    const tournament = make144GolferStrokeTournament();
    const renderSpy = vi.spyOn(LeaderboardUI, "render");
    const app = {
      ...navigationMixin,
      state: {
        tournament: null,
        evaluation: null,
        prevItemSignatures: {},
        view: "leaderboard",
        strokeDivisionTab: "gross",
        strokeDisplayMode: "table",
        strokeStatusFilter: "all",
        strokeCourseFilter: "all",
        strokeSearchQuery: "",
        openScorecardId: null
      },
      applyTeamThemeColors: vi.fn(),
      _tryResumeCaddieSession: vi.fn(),
      openGolferScorecard: vi.fn()
    };

    // Bắn 5 handleDataUpdate liên tiếp trong cùng 1 tick -> gộp thành 1 lần LeaderboardUI.render duy nhất!
    for (let k = 1; k <= 5; k++) {
      const clone = JSON.parse(JSON.stringify(tournament));
      clone.flights[0].scores.p_001["4"] = k + 2;
      app.handleDataUpdate(clone);
    }

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(renderSpy).toHaveBeenCalledTimes(1);

    // Search gõ liên tiếp -> debounce chỉ render 1 lần sau 80ms
    vi.useFakeTimers();
    try {
      renderSpy.mockClear();
      app.onStrokeSearchInput("G");
      app.onStrokeSearchInput("Go");
      app.onStrokeSearchInput("Golfer 1");
      expect(renderSpy).not.toHaveBeenCalled();

      vi.advanceTimersByTime(85);
      expect(renderSpy).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("6. Benchmark đơn giản với 144 golfer: 20 lượt cập nhật liên tiếp chỉ chạm < 2% số ô DOM", () => {
    const tournament = make144GolferStrokeTournament();
    const app = {
      state: {
        tournament,
        evaluation: StrokePlayEngine.evaluateTournament(tournament),
        view: "leaderboard",
        strokeDivisionTab: "gross",
        strokeDisplayMode: "table",
        strokeStatusFilter: "all",
        strokeCourseFilter: "all",
        strokeSearchQuery: ""
      },
      openGolferScorecard: vi.fn()
    };

    LeaderboardUI.render(app);
    dom.metrics.reset();

    let totalCellsPatched = 0;
    let renderElapsedMs = 0;
    for (let i = 0; i < 20; i++) {
      // Sửa điểm hố 4 ở đúng golfer đứng cuối bảng (p_144) để đo chi phí update tuần tự
      tournament.flights[35].scores.p_144["4"] = 8 + (i % 2);
      app.state.evaluation = StrokePlayEngine.evaluateTournament(tournament);
      const tRender0 = performance.now();
      LeaderboardUI.render(app, new Set(["p_144"]));
      renderElapsedMs += performance.now() - tRender0;
      totalCellsPatched += LeaderboardUI._lastPatchStats.desktop.cellsPatched;
    }

    // Nếu rebuild toàn bộ 20 lần: 20 * 144 * 9 = 25,920 ô; keyed patching chỉ sửa đúng dòng đổi (< 2% số ô)
    const fullRebuildCells = 20 * 144 * 9;
    expect(totalCellsPatched).toBeLessThan(fullRebuildCells * 0.02);
    expect(dom.metrics.created).toBe(0);
    const maxElapsedMs = process.env.VITEST_COVERAGE === "1" ? 10000 : 8000;
    expect(renderElapsedMs).toBeLessThan(maxElapsedMs);
  });

  it("7. Hero không hiển thị Trần hố, thẻ Dẫn đầu đủ line-height không cắt dấu tiếng Việt, tab Best Gross ẩn Cắt âm", () => {
    const scores18 = {};
    for (let h = 1; h <= 18; h++) scores18[String(h)] = h === 1 ? 10 : 4; // Hố 1 (Par 4) chạm trần double par -> 8; Gross 78, Adjusted Gross 76, HDC 15 -> Raw Net 61 (-11) -> Cắt âm -2 chốt 70
    const tournament = DataService.normalizeTournament({
      schemaVersion: 6,
      storageLayout: "sharded_v2",
      settings: {
        name: "Giải Test Hiển Thị Leaderboard",
        formatType: "stroke_net",
        courseCombo: "AB",
        maxScoreCap: "double_par",
        divisions: [{ id: "A", name: "Bảng A", minHdc: 0, maxHdc: 36, negCutLimit: -2 }]
      },
      flights: [
        {
          id: "fl_1",
          name: "Flight 01",
          courseCombo: "AB",
          startHole: 1,
          players: [{ id: "p_cut", name: "Nguyễn Văn Ẫm", hdc: 15, divisionId: "A" }],
          scores: { p_cut: scores18 }
        }
      ],
      matches: []
    });
    const evaluation = StrokePlayEngine.evaluateTournament(tournament);
    const app = {
      state: {
        tournament,
        evaluation,
        view: "leaderboard",
        strokeDivisionTab: "gross",
        strokeDisplayMode: "table",
        strokeStatusFilter: "all",
        strokeCourseFilter: "all",
        strokeSearchQuery: ""
      },
      openGolferScorecard: vi.fn()
    };

    LeaderboardUI.render(app);

    const heroHtml = dom.idMap.get("hero-strokeplay-inner").innerHTML;
    expect(heroHtml).not.toContain("Trần hố:");
    expect(heroHtml).toContain("leading-relaxed pt-0.5");

    const bodyEl = dom.idMap.get("stroke-leaderboard-body");
    const desktopRowGross = bodyEl.querySelector('[data-slot-key="desktop-tbody"]').children[0];
    const mobileRowGross = bodyEl.querySelector('[data-slot-key="mobile-rows"]').children[0];
    const grossCellHtml = desktopRowGross.children[4].innerHTML;
    const netCellGrossTabHtml = desktopRowGross.children[7].innerHTML;
    const mobileNetGrossTabHtml = mobileRowGross.querySelector('[data-slot-key="net"]').innerHTML;
    expect(grossCellHtml).toContain("78");
    expect(grossCellHtml).not.toContain("Trần:");
    expect(netCellGrossTabHtml).toContain("61");
    expect(netCellGrossTabHtml).not.toContain("Cắt âm");
    expect(mobileNetGrossTabHtml).toContain("61");
    expect(mobileNetGrossTabHtml).not.toContain("Cắt âm");

    // Chuyển sang tab Bảng A: vẫn hiển thị Net sau cắt âm (70) và nhãn Cắt âm như bình thường
    app.state.strokeDivisionTab = "A";
    LeaderboardUI.render(app);
    const desktopRowDiv = bodyEl.querySelector('[data-slot-key="desktop-tbody"]').children[0];
    const mobileRowDiv = bodyEl.querySelector('[data-slot-key="mobile-rows"]').children[0];
    const netCellDivTabHtml = desktopRowDiv.children[7].innerHTML;
    const mobileNetDivTabHtml = mobileRowDiv.querySelector('[data-slot-key="net"]').innerHTML;
    expect(netCellDivTabHtml).toContain("70");
    expect(netCellDivTabHtml).toContain("Cắt âm");
    expect(mobileNetDivTabHtml).toContain("70");
    expect(mobileNetDivTabHtml).toContain("Cắt âm");
  });

  it("8. Khi tắt cả Best Gross và Best Net: hiển thị tab Bảng Tổng gộp chung các bảng, không hiện Best Gross, TV xoay theo Bảng Tổng và dùng nhãn Đang chơi", () => {
    const scoresLive = { 1: 4, 2: 4, 3: 3 }; // Par AB holes 1-3 -> E (3 hố đang chơi)
    const scoresBetter = { 1: 3, 2: 4, 3: 3 }; // -1
    const tournament = DataService.normalizeTournament({
      schemaVersion: 6,
      storageLayout: "sharded_v2",
      settings: {
        name: "Giải Chỉ Có Giải Bảng",
        formatType: "stroke_sys36",
        courseCombo: "AB",
        prizeConfig: { enableBestGross: false, enableBestNet: false, divisionPrizesCount: 3 },
        divisions: [
          { id: "A", name: "Bảng A", minHdc: 0, maxHdc: 15, negCutLimit: null },
          { id: "B", name: "Bảng B", minHdc: 16, maxHdc: 25, negCutLimit: null },
          { id: "C", name: "Bảng C", minHdc: 26, maxHdc: 36, negCutLimit: null }
        ]
      },
      flights: [
        {
          id: "fl_1",
          name: "Flight 01",
          courseCombo: "AB",
          startHole: 1,
          players: [
            { id: "p_a", name: "Golfer A", hdc: 10, divisionId: "A" },
            { id: "p_b", name: "Golfer B", hdc: 20, divisionId: "B" },
            { id: "p_c", name: "Golfer C", hdc: 30, divisionId: "C" }
          ],
          scores: {
            p_a: scoresLive,
            p_b: scoresBetter,
            p_c: scoresLive
          }
        }
      ],
      matches: []
    });
    const evaluation = StrokePlayEngine.evaluateTournament(tournament);
    const app = {
      state: {
        tournament,
        evaluation,
        view: "leaderboard",
        strokeDivisionTab: "gross",
        strokeDisplayMode: "table",
        strokeStatusFilter: "all",
        strokeCourseFilter: "all",
        strokeSearchQuery: ""
      },
      openGolferScorecard: vi.fn()
    };

    LeaderboardUI.render(app);

    // Tự chuyển tab mặc định sang "overall" (Bảng Tổng)
    expect(app.state.strokeDivisionTab).toBe("overall");

    // Hero hiển thị "Đang chơi" thay vì "Đang đánh"
    const heroHtml = dom.idMap.get("hero-strokeplay-inner").innerHTML;
    expect(heroHtml).toContain("Đang chơi: 3");
    expect(heroHtml).not.toContain("Đang đánh:");

    // Thanh tabs hiển thị Bảng Tổng (3) thay vì Best Gross / Best Net
    const tabsHtml = dom.idMap.get("stroke-division-tabs").innerHTML;
    expect(tabsHtml).toContain("Bảng Tổng (3)");
    expect(tabsHtml).not.toContain("Best Gross");
    expect(tabsHtml).not.toContain("Best Net");

    // Tiêu đề bảng và số dòng gộp đủ 3 golfer các bảng, cột Bảng không bị ẩn
    const bodyEl = dom.idMap.get("stroke-leaderboard-body");
    expect(bodyEl.querySelector('[data-slot-key="section-title"]').textContent).toContain("Bảng Tổng Hợp Toàn Giải");
    expect(bodyEl.querySelector('[data-slot-key="desktop-tbody"]').children.length).toBe(3);
    expect(bodyEl.querySelector('[data-slot-key="div-col-header"]').className).not.toContain("hidden");

    // TV Mode rotation dùng "overall" / "Bảng Tổng" thay vì "Best Gross"
    const tvSeq = buildTvRotationSequence(tournament, evaluation);
    expect(tvSeq[0]).toMatchObject({ divisionTab: "overall", label: "Bảng Tổng" });
    expect(tvSeq.some((s) => s.divisionTab === "gross" || s.divisionTab === "net_all")).toBe(false);

    // Nếu tắt Best Gross nhưng bật Best Net: ẩn Best Gross, mặc định vào Best Net
    const tOnlyBestNet = DataService.normalizeTournament({
      ...tournament,
      settings: {
        ...tournament.settings,
        prizeConfig: { enableBestGross: false, enableBestNet: true, divisionPrizesCount: 3 }
      }
    });
    const evOnlyBestNet = StrokePlayEngine.evaluateTournament(tOnlyBestNet);
    app.state.tournament = tOnlyBestNet;
    app.state.evaluation = evOnlyBestNet;
    app.state.strokeDivisionTab = "gross";
    LeaderboardUI.render(app);
    expect(app.state.strokeDivisionTab).toBe("net_all");
    const tabsBestNetHtml = dom.idMap.get("stroke-division-tabs").innerHTML;
    expect(tabsBestNetHtml).toContain("Best Net (3)");
    expect(tabsBestNetHtml).not.toContain("Best Gross");
    expect(tabsBestNetHtml).not.toContain("Bảng Tổng");
  });

  it("8. patchHtmlIfChanged & patchTextIfChanged xóa cache chéo nhau và resetRenderCache dọn modal scorecard", () => {
    const titleEl = dom.idMap.get("sc-match-title") || { id: "sc-match-title", innerHTML: "", textContent: "" };
    dom.idMap.set("sc-match-title", titleEl);
    const htmlA = "<span>Golfer A</span>";

    // Stroke Play (HTML) -> Match Play (text) -> Stroke Play (cùng HTML A)
    expect(patchHtmlIfChanged(titleEl, htmlA)).toBe(true);
    expect(titleEl.innerHTML).toBe(htmlA);

    expect(patchTextIfChanged(titleEl, "Match 01 vs Match 02")).toBe(true);
    expect(titleEl.textContent).toBe("Match 01 vs Match 02");

    // Nếu không xóa htmlCache khi gọi patchTextIfChanged, lần patchHtmlIfChanged(htmlA) thứ 2 sẽ bị bỏ qua!
    expect(patchHtmlIfChanged(titleEl, htmlA)).toBe(true);
    expect(titleEl.innerHTML).toBe(htmlA);

    // Chiều ngược lại: text -> HTML trùng chuỗi -> text trùng chuỗi cũ
    expect(patchTextIfChanged(titleEl, "Same Title")).toBe(true);
    expect(patchHtmlIfChanged(titleEl, "<b>Same Title</b>")).toBe(true);
    expect(patchTextIfChanged(titleEl, "Same Title")).toBe(true);
    expect(titleEl.textContent).toBe("Same Title");

    // resetRenderCache xóa sạch htmlCache trên #sc-match-title
    expect(patchHtmlIfChanged(titleEl, htmlA)).toBe(true);
    LeaderboardUI.resetRenderCache();
    expect(patchHtmlIfChanged(titleEl, htmlA)).toBe(true);
  });
});
