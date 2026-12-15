import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

import { DataService, createBlankTournament } from "../js/services/data-service.js";
import { StrokePlayEngine } from "../js/engines/stroke-play-engine.js";
import { LeaderboardUI } from "../js/ui/leaderboard-ui.js";
import { buildGolferScorecardBodyHTML } from "../js/ui/leaderboard/scorecard-modal.js";
import { navigationMixin } from "../js/app/navigation.js";
import { modalsUtilsMixin } from "../js/app/modals-utils.js";
import { tvModeMixin } from "../js/app/tv-mode.js";
import { App } from "../js/main.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");

function createInlineScorecardDom() {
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
  const docListeners = new Map();
  const winListeners = new Map();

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
        const textChunk = str.slice(lastIndex, match.index);
        const curTop = stack[stack.length - 1];
        curTop._textContent += textChunk;
      }
      lastIndex = tagRe.lastIndex;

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
      const onclickM = /\bonclick="([^"]*)"/.exec(attrs);
      if (onclickM) el.attributes.onclick = onclickM[1];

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
      this.attributes = {};
      this.style = {
        _props: {},
        setProperty: (k, v) => {
          this.style._props[k] = v;
        },
        removeProperty: (k) => {
          delete this.style._props[k];
        }
      };
      this.scrollLeft = 0;
      this.scrollTop = 0;
      this.colSpan = 1;
      this.onclick = null;
      this._listeners = new Map();
      this._className = "";
      this._innerHTML = "";
      this._textContent = "";
      if (countCreate) metrics.created++;
    }

    get firstChild() {
      return this.children[0] || null;
    }

    get firstElementChild() {
      return this.children.find((c) => c && c.nodeType !== 3) || null;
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
      if (this.children.length === 0) return this._textContent;
      return this._textContent + this.children.map((c) => c.textContent).join("");
    }

    set textContent(val) {
      this.children.length = 0;
      this._textContent = String(val ?? "");
      metrics.textWrites++;
    }

    getAttribute(name) {
      if (name === "data-slot-key") return this.dataset.slotKey ?? null;
      if (name === "data-row-key") return this.dataset.rowKey ?? null;
      if (name === "data-cell-key") return this.dataset.cellKey ?? null;
      if (name === "data-shell-mode") return this.dataset.shellMode ?? null;
      return this.attributes[name] ?? null;
    }

    setAttribute(name, val) {
      if (name === "data-slot-key") this.dataset.slotKey = String(val);
      else if (name === "data-row-key") this.dataset.rowKey = String(val);
      else if (name === "data-cell-key") this.dataset.cellKey = String(val);
      else if (name === "data-shell-mode") this.dataset.shellMode = String(val);
      else this.attributes[name] = String(val);
    }

    removeAttribute(name) {
      delete this.attributes[name];
    }

    addEventListener(evt, cb) {
      if (!this._listeners.has(evt)) this._listeners.set(evt, new Set());
      this._listeners.get(evt).add(cb);
    }

    removeEventListener(evt, cb) {
      this._listeners.get(evt)?.delete(cb);
    }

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
          if (!child || child.nodeType === 3) continue;
          let match = false;
          if (sel === "[data-slot-key]") {
            match = child.dataset.slotKey !== undefined;
          } else if (sel.startsWith('[data-slot-key="')) {
            const target = sel.slice(16, -2);
            match = child.dataset.slotKey === target;
          } else if (sel.startsWith('[data-row-key="')) {
            const target = sel.slice(15, -2);
            match = child.dataset.rowKey === target;
          } else if (sel.startsWith('[data-cell-key="')) {
            const target = sel.slice(16, -2);
            match = child.dataset.cellKey === target;
          } else if (sel.startsWith(".")) {
            const cls = sel.slice(1);
            match = child._className.split(/\s+/).includes(cls);
          } else if (sel.startsWith("#")) {
            match = child.id === sel.slice(1);
          } else if (/^[a-zA-Z0-9-]+$/.test(sel)) {
            match = child.tagName.toLowerCase() === sel.toLowerCase();
          }
          if (match) results.push(child);
          walk(child);
        }
      };
      walk(this);
      return results;
    }
  }

  const registerId = (id, tag = "div", initialCls = "") => {
    const el = new FakeElement(tag, false);
    el.id = id;
    if (initialCls) el._className = initialCls;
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
    "stroke-individual-panel",
    "stroke-team-panel",
    "stroke-division-tabs",
    "stroke-course-filters",
    "stroke-search-input",
    "btn-stroke-mode-table",
    "btn-stroke-mode-flights",
    "stroke-leaderboard-body",
    "stroke-empty-state",
    "leaderboard-freshness-bar",
    "leaderboard-freshness-dot",
    "leaderboard-freshness-text",
    "leaderboard-freshness-pill",
    "sc-modal-panel",
    "sc-modal-header",
    "sc-modal-body",
    "sc-match-label",
    "sc-match-meta",
    "sc-match-title",
    "tv-header",
    "tv-header-title",
    "tv-header-subtitle",
    "tv-header-logos",
    "tv-active-tab-badge",
    "tv-live-clock",
    "tv-ticker",
    "tv-footer",
    "tv-conn-dot",
    "tv-conn-text",
    "tv-pause-badge",
    "tv-page-wrap",
    "tv-page-indicator",
    "tv-page-progress-bar",
    "btn-tv-exit-float",
    "btn-tv-mode-label",
    "tv-fullscreen-prompt",
    "tv-sponsor-overlay",
    "tv-banner-overlay",
    "sw-update-banner",
    "toast",
    "loading-slug-text"
  ].forEach((id) => registerId(id));

  registerId("modal-scorecard", "div", "hidden");

  const body = new FakeElement("body", false);
  const documentElement = new FakeElement("html", false);
  documentElement.requestFullscreen = vi.fn(() => Promise.resolve());

  const documentMock = {
    hidden: false,
    title: "",
    activeElement: null,
    head: new FakeElement("head", false),
    body,
    documentElement,
    exitFullscreen: vi.fn(() => Promise.resolve()),
    getElementById: (id) => idMap.get(id) || null,
    querySelector: (sel) => {
      if (sel === ".stroke-desktop-table") {
        return idMap.get("stroke-leaderboard-body")?.querySelector(".stroke-desktop-table") || null;
      }
      if (sel.startsWith("#stroke-leaderboard-body ")) {
        const sub = sel.slice("#stroke-leaderboard-body ".length);
        return idMap.get("stroke-leaderboard-body")?.querySelector(sub) || null;
      }
      return null;
    },
    querySelectorAll: () => [],
    createElement: (tag) => new FakeElement(tag, true),
    addEventListener: (evt, cb) => {
      if (!docListeners.has(evt)) docListeners.set(evt, new Set());
      docListeners.get(evt).add(cb);
    },
    removeEventListener: (evt, cb) => {
      docListeners.get(evt)?.delete(cb);
    },
    dispatchEvent: (ev) => {
      (docListeners.get(ev.type) || []).forEach((cb) => cb(ev));
    }
  };

  const historyMock = {
    state: {},
    pushState: vi.fn((stateObj) => {
      historyMock.state = stateObj;
    }),
    replaceState: vi.fn((stateObj) => {
      historyMock.state = stateObj;
    }),
    back: vi.fn()
  };

  const windowMock = {
    innerWidth: 1280,
    innerHeight: 800,
    scrollTo: vi.fn(),
    matchMedia: () => ({ matches: false }),
    location: { origin: "https://demo.test", pathname: "/giai-test", search: "", hash: "", href: "https://demo.test/giai-test" },
    history: historyMock,
    addEventListener: (evt, cb) => {
      if (!winListeners.has(evt)) winListeners.set(evt, new Set());
      winListeners.get(evt).add(cb);
    },
    removeEventListener: (evt, cb) => {
      winListeners.get(evt)?.delete(cb);
    },
    dispatchEvent: (ev) => {
      (winListeners.get(ev.type) || []).forEach((cb) => cb(ev));
    }
  };

  return { documentMock, windowMock, historyMock, idMap, metrics, docListeners, winListeners, FakeElement };
}

function makeStrokeTournamentWithExcluded() {
  const base = createBlankTournament({
    name: "Giải Inline Scorecard Test",
    formatType: "stroke_net",
    courseCombo: "AB",
    activeCourseCombos: ["AB"],
    clubs: [
      { id: "c1", name: "CLB Rồng", logoUrl: "" }
    ]
  });
  const divA = base.settings.divisions[0];
  const divB = base.settings.divisions[1];

  base.flights = [
    {
      id: "fl_01",
      order: 1,
      day: 1,
      flightNumber: 1,
      flightName: "Flight 01",
      teeTime: "07:00",
      courseCombo: "AB",
      startHole: 1,
      players: [
        { id: "p_01", name: "Nguyễn Văn An", vga: "11111", club: "CLB Rồng", hdc: 10, divisionId: divA.id },
        { id: "p_02", name: "Trần Minh Bình", vga: "22222", club: "CLB Rồng", hdc: 12, divisionId: divA.id },
        { id: "p_03", name: "Lê Hoàng Cường", vga: "33333", club: "", hdc: 16, divisionId: divB.id },
        { id: "p_04", name: "Phạm Quốc Dũng", vga: "44444", club: "", hdc: 18, divisionId: divB.id }
      ],
      scores: {
        p_01: { "1": 4, "2": 4, "3": 3 },
        p_02: { "1": 5, "2": 5, "3": 4 },
        p_03: { "1": 6, "2": 6, "3": 5 },
        p_04: { "1": 7, "2": 7, "3": 6 }
      }
    },
    {
      id: "fl_02",
      order: 2,
      day: 1,
      flightNumber: 2,
      flightName: "Flight 02",
      teeTime: "07:10",
      courseCombo: "AB",
      startHole: 1,
      players: [
        { id: "ex_01", name: "Khách OB Một", vga: "90001", club: "", hdc: 14, divisionId: divB.id, excluded: true },
        { id: "ex_02", name: "Khách OB Hai", vga: "90002", club: "", hdc: 15, divisionId: divB.id, excluded: true }
      ],
      scores: {
        ex_01: { "1": 4, "2": 5, "3": 4 },
        ex_02: { "1": 5, "2": 6, "3": 5 }
      }
    }
  ];

  return DataService.normalizeTournament(base);
}

function createAppHarness(tournament) {
  const evaluation = StrokePlayEngine.evaluateTournament(tournament);
  const app = {
    ...navigationMixin,
    ...modalsUtilsMixin,
    ...tvModeMixin,
    state: {
      currentSlug: "giai-test",
      tournament,
      evaluation,
      view: "leaderboard",
      strokeCompetitionTab: "individual",
      strokeDivisionTab: "gross",
      strokeDisplayMode: "table",
      strokeStatusFilter: "all",
      strokeCourseFilter: "all",
      strokeSearchQuery: "",
      expandedGolferIds: new Set(),
      highlightedGolferId: "",
      openScorecardType: null,
      openScorecardId: null,
      tvMode: false,
      tvConfig: { pageSec: 12, rotateEnabled: false, rotateSec: 18 },
      tvCurrentPage: 0,
      tvTotalPages: 1,
      tvPausedUntil: 0,
      tvLastDataUpdatedAt: 0,
      tvRankDeltaMap: {},
      prevItemSignatures: {},
      connection: { mode: "local", engine: "local", connected: true }
    },
    _scorecardModalPushedHistory: false,
    _scorecardBackPendingCount: 0,
    _scorecardPopTimer: null,
    _tvTimers: {},
    _tvListenersBound: false,
    _startLeaderboardFreshnessTimer: vi.fn(),
    _stopLeaderboardFreshnessTimer: vi.fn(),
    _renderTvChrome: vi.fn(),
    _scheduleTvPagingRecalc: vi.fn(),
    _syncTvRotationIndexToCurrentState: vi.fn(),
    _bindTvListeners: vi.fn(),
    _unbindTvListeners: vi.fn(),
    _startTvClockAndStatusTimers: vi.fn(),
    _resetTvCursorTimer: vi.fn(),
    _acquireTvWakeLock: vi.fn(),
    _releaseTvWakeLock: vi.fn(),
    _clearAllTvTimers: vi.fn(),
    _scheduleNextTvCycleStep: vi.fn(),
    flushAllPendingCaddieDrafts: vi.fn(),
    clearCaddieLockTimer: vi.fn(),
    _clearPeriodicBackupTimer: vi.fn(),
    _loadPersistedCaddieDrafts: vi.fn(),
    closeOpsDashboard: vi.fn(),
    closeAuditModal: vi.fn(),
    closePreflightModal: vi.fn(),
    closeOfficialExportModal: vi.fn(),
    navigate: vi.fn((view) => {
      app.state.view = view;
    }),
    showToast: vi.fn(),
    applyTeamThemeColors: vi.fn(),
    _tryResumeCaddieSession: vi.fn(),
    loadPortalTournaments: vi.fn(),
    refreshSystemDashboard: vi.fn()
  };
  return app;
}

function runInlineOnclick(expr, eventObj, AppRef) {
  const fn = new Function("event", "App", expr);
  return fn(eventObj, AppRef);
}

describe("Leaderboard Inline 18-Hole Scorecard & Modal Mobile UX Regression Suite", () => {
  let dom;

  beforeEach(() => {
    dom = createInlineScorecardDom();
    vi.stubGlobal("document", dom.documentMock);
    vi.stubGlobal("window", dom.windowMock);
    vi.stubGlobal("navigator", { onLine: true });
    LeaderboardUI.resetRenderCache();
  });

  afterEach(() => {
    LeaderboardUI.resetRenderCache();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("1. Multi-expand 2+ golfers simultaneously (desktop & mobile) + single collapse + collapseAllExpandedGolfers() + Thu gọn tất cả visibility", () => {
    const tournament = makeStrokeTournamentWithExcluded();
    const app = createAppHarness(tournament);
    dom.windowMock.App = app;

    LeaderboardUI.render(app, new Set());
    const bodyEl = dom.idMap.get("stroke-leaderboard-body");
    const desktopTbody = bodyEl.querySelector('[data-slot-key="desktop-tbody"]');
    const mobileRowsWrap = bodyEl.querySelector('[data-slot-key="mobile-rows"]');
    const collapseBtn = bodyEl.querySelector('[data-slot-key="collapse-all-btn"]');

    expect(desktopTbody.children.length).toBe(4);
    expect(desktopTbody.querySelectorAll(".stroke-detail-row").length).toBe(0);
    expect(collapseBtn.classList.contains("hidden")).toBe(true);
    expect(mobileRowsWrap.children.every((r) => r.querySelector('[data-slot-key="detail"]').classList.contains("hidden"))).toBe(true);

    // Expand golfer 1
    app.toggleGolferExpanded("p_01");
    expect(app.state.expandedGolferIds.has("p_01")).toBe(true);
    expect(app.state.expandedGolferIds.size).toBe(1);

    let detailRows = desktopTbody.querySelectorAll(".stroke-detail-row");
    expect(detailRows.length).toBe(1);
    expect(detailRows[0].dataset.rowKey).toBe("detail:p_01");
    expect(desktopTbody.children.length).toBe(5);
    expect(collapseBtn.classList.contains("hidden")).toBe(true);

    const p01MobileDetail = mobileRowsWrap.children
      .find((r) => r.dataset.rowKey === "p_01")
      .querySelector('[data-slot-key="detail"]');
    expect(p01MobileDetail.classList.contains("hidden")).toBe(false);
    expect(p01MobileDetail.classList.contains("block")).toBe(true);
    expect(p01MobileDetail.innerHTML).toContain("sc-nine-table");

    // Expand golfer 2 without collapsing golfer 1
    app.toggleGolferExpanded("p_02");
    expect(app.state.expandedGolferIds.has("p_01")).toBe(true);
    expect(app.state.expandedGolferIds.has("p_02")).toBe(true);
    expect(app.state.expandedGolferIds.size).toBe(2);

    detailRows = desktopTbody.querySelectorAll(".stroke-detail-row");
    expect(detailRows.length).toBe(2);
    expect(detailRows.map((r) => r.dataset.rowKey)).toEqual(["detail:p_01", "detail:p_02"]);
    expect(desktopTbody.children.length).toBe(6);

    const p02MobileDetail = mobileRowsWrap.children
      .find((r) => r.dataset.rowKey === "p_02")
      .querySelector('[data-slot-key="detail"]');
    expect(p01MobileDetail.classList.contains("block")).toBe(true);
    expect(p02MobileDetail.classList.contains("block")).toBe(true);

    expect(collapseBtn.classList.contains("hidden")).toBe(false);
    expect(collapseBtn.textContent).toBe("Thu gọn tất cả (2)");

    // Collapse single golfer (p_01) -> p_02 remains expanded, collapse-all-btn hides
    app.toggleGolferExpanded("p_01");
    expect(app.state.expandedGolferIds.has("p_01")).toBe(false);
    expect(app.state.expandedGolferIds.has("p_02")).toBe(true);
    detailRows = desktopTbody.querySelectorAll(".stroke-detail-row");
    expect(detailRows.length).toBe(1);
    expect(detailRows[0].dataset.rowKey).toBe("detail:p_02");
    expect(p01MobileDetail.classList.contains("hidden")).toBe(true);
    expect(p02MobileDetail.classList.contains("block")).toBe(true);
    expect(collapseBtn.classList.contains("hidden")).toBe(true);

    // Re-expand p_01 -> trigger collapseAllExpandedGolfers via button onclick attribute
    app.toggleGolferExpanded("p_01");
    expect(collapseBtn.classList.contains("hidden")).toBe(false);
    expect(collapseBtn.textContent).toBe("Thu gọn tất cả (2)");
    expect(collapseBtn.getAttribute("onclick")).toBe("App.collapseAllExpandedGolfers()");

    runInlineOnclick(collapseBtn.getAttribute("onclick"), { stopPropagation: vi.fn() }, app);
    expect(app.state.expandedGolferIds.size).toBe(0);
    expect(desktopTbody.querySelectorAll(".stroke-detail-row").length).toBe(0);
    expect(desktopTbody.children.length).toBe(4);
    expect(p01MobileDetail.classList.contains("hidden")).toBe(true);
    expect(p02MobileDetail.classList.contains("hidden")).toBe(true);
    expect(collapseBtn.classList.contains("hidden")).toBe(true);
  });

  it("2. Right-side Chi tiết button triggers App.openGolferScorecard with stopPropagation() on both desktop and mobile", () => {
    const tournament = makeStrokeTournamentWithExcluded();
    const app = createAppHarness(tournament);
    const openSpy = vi.spyOn(app, "openGolferScorecard");
    const toggleSpy = vi.spyOn(app, "toggleGolferExpanded");
    dom.windowMock.App = app;

    app.toggleGolferExpanded("p_01");
    toggleSpy.mockClear();

    const bodyEl = dom.idMap.get("stroke-leaderboard-body");
    const desktopTbody = bodyEl.querySelector('[data-slot-key="desktop-tbody"]');
    const mobileRowsWrap = bodyEl.querySelector('[data-slot-key="mobile-rows"]');

    // Desktop action cell
    const p01Row = desktopTbody.children.find((r) => r.dataset.rowKey === "p_01");
    const actionCell = p01Row.querySelector('[data-cell-key="action"]');
    const desktopBtn = actionCell.querySelectorAll("button").find((b) => b.textContent.includes("Chi tiết"));
    expect(desktopBtn).toBeTruthy();
    const desktopOnclick = desktopBtn.getAttribute("onclick");
    expect(desktopOnclick).toContain("event.stopPropagation()");
    expect(desktopOnclick).toContain("App.openGolferScorecard('p_01')");

    const desktopEvt = { stopPropagation: vi.fn() };
    runInlineOnclick(desktopOnclick, desktopEvt, app);
    expect(desktopEvt.stopPropagation).toHaveBeenCalledTimes(1);
    expect(openSpy).toHaveBeenCalledWith("p_01");
    expect(toggleSpy).not.toHaveBeenCalled();

    // Mobile expanded top bar
    app.closeScorecardModal({ fromPopstate: true });
    openSpy.mockClear();

    const p01MobileRow = mobileRowsWrap.children.find((r) => r.dataset.rowKey === "p_01");
    const p01MobileDetail = p01MobileRow.querySelector('[data-slot-key="detail"]');
    const mobileBtn = p01MobileDetail.querySelectorAll("button").find((b) => b.textContent.includes("Chi tiết"));
    expect(mobileBtn).toBeTruthy();
    const mobileOnclick = mobileBtn.getAttribute("onclick");
    expect(mobileOnclick).toContain("event.stopPropagation()");
    expect(mobileOnclick).toContain("App.openGolferScorecard('p_01')");

    const mobileEvt = { stopPropagation: vi.fn() };
    runInlineOnclick(mobileOnclick, mobileEvt, app);
    expect(mobileEvt.stopPropagation).toHaveBeenCalledTimes(1);
    expect(openSpy).toHaveBeenCalledWith("p_01");
    expect(toggleSpy).not.toHaveBeenCalled();
  });

  it("3. Excluded/OB golfers expand & collapse inline while keeping excludedRowsWrap.children.length === list.length and node identity", () => {
    const tournament = makeStrokeTournamentWithExcluded();
    const app = createAppHarness(tournament);
    dom.windowMock.App = app;

    LeaderboardUI.render(app, new Set());
    const bodyEl = dom.idMap.get("stroke-leaderboard-body");
    const excludedSection = bodyEl.querySelector('[data-slot-key="excluded-section"]');
    const excludedRowsWrap = excludedSection.querySelector('[data-slot-key="excluded-rows"]');
    const collapseBtn = bodyEl.querySelector('[data-slot-key="collapse-all-btn"]');

    expect(excludedSection.classList.contains("hidden")).toBe(false);
    expect(excludedRowsWrap.children.length).toBe(2);

    const wrapRef = excludedRowsWrap;
    const ex01NodeRef = excludedRowsWrap.children.find((r) => r.dataset.rowKey === "excluded:ex_01");
    const ex02NodeRef = excludedRowsWrap.children.find((r) => r.dataset.rowKey === "excluded:ex_02");
    expect(ex01NodeRef).toBeTruthy();
    expect(ex02NodeRef).toBeTruthy();
    const ex01Idx = excludedRowsWrap.children.indexOf(ex01NodeRef);
    const ex02Idx = excludedRowsWrap.children.indexOf(ex02NodeRef);

    // Click ex_01 excluded row header to expand inline
    ex01NodeRef.firstChild.onclick();
    expect(app.state.expandedGolferIds.has("ex_01")).toBe(true);
    expect(excludedSection.querySelector('[data-slot-key="excluded-rows"]')).toBe(wrapRef);
    expect(excludedRowsWrap.children.length).toBe(2);
    expect(excludedRowsWrap.children[ex01Idx]).toBe(ex01NodeRef);
    expect(excludedRowsWrap.children[ex02Idx]).toBe(ex02NodeRef);

    const ex01Detail = ex01NodeRef.querySelector('[data-slot-key="detail"]');
    const ex02Detail = ex02NodeRef.querySelector('[data-slot-key="detail"]');
    expect(ex01Detail.classList.contains("block")).toBe(true);
    expect(ex01Detail.classList.contains("hidden")).toBe(false);
    expect(ex01Detail.innerHTML).toContain("sc-nine-table");
    expect(ex01Detail.innerHTML).toContain("VGA 90001");
    expect(ex01Detail.innerHTML).toContain("App.openGolferScorecard('ex_01')");
    expect(ex01NodeRef.querySelector('[data-slot-key="info"]').innerHTML).toContain("Khách OB Một");
    expect(ex02Detail.classList.contains("hidden")).toBe(true);

    // Excluded Chi tiết button also uses stopPropagation()
    const exBtn = ex01NodeRef
      .querySelector('[data-slot-key="score"]')
      .querySelectorAll("button")
      .find((b) => b.textContent.includes("Chi tiết"));
    expect(exBtn).toBeTruthy();
    expect(exBtn.getAttribute("onclick")).toContain("event.stopPropagation()");
    expect(exBtn.getAttribute("onclick")).toContain("App.openGolferScorecard('ex_01')");

    // Expanding 2nd excluded golfer turns on collapse-all-btn with count (2)
    ex02NodeRef.firstChild.onclick();
    expect(excludedRowsWrap.children.length).toBe(2);
    expect(collapseBtn.classList.contains("hidden")).toBe(false);
    expect(collapseBtn.textContent).toBe("Thu gọn tất cả (2)");

    // Collapse first excluded golfer -> keeps length === 2 and node identity
    ex01NodeRef.firstChild.onclick();
    expect(app.state.expandedGolferIds.has("ex_01")).toBe(false);
    expect(excludedRowsWrap).toBe(wrapRef);
    expect(excludedRowsWrap.children.length).toBe(2);
    expect(excludedRowsWrap.children[ex01Idx]).toBe(ex01NodeRef);
    expect(excludedRowsWrap.children[ex02Idx]).toBe(ex02NodeRef);
    expect(ex01Detail.classList.contains("hidden")).toBe(true);
    expect(ex01Detail.innerHTML).toBe("");
    expect(ex02Detail.classList.contains("block")).toBe(true);
  });

  it("4. Live score update patches expanded golfer's 18-hole scorecard immediately while leaving other expanded/collapsed rows untouched", () => {
    const tournament = makeStrokeTournamentWithExcluded();
    const app = createAppHarness(tournament);
    dom.windowMock.App = app;

    app.toggleGolferExpanded("p_01");
    app.toggleGolferExpanded("p_02");

    const bodyEl = dom.idMap.get("stroke-leaderboard-body");
    const desktopTbody = bodyEl.querySelector('[data-slot-key="desktop-tbody"]');
    const mobileRowsWrap = bodyEl.querySelector('[data-slot-key="mobile-rows"]');

    const p01RowRef = desktopTbody.children.find((r) => r.dataset.rowKey === "p_01");
    const p01DetailRef = desktopTbody.children.find((r) => r.dataset.rowKey === "detail:p_01");
    const p01DetailTdRef = p01DetailRef.firstChild;
    const p01DetailHtmlBefore = p01DetailTdRef.innerHTML;

    const p02RowRef = desktopTbody.children.find((r) => r.dataset.rowKey === "p_02");
    const p02DetailRef = desktopTbody.children.find((r) => r.dataset.rowKey === "detail:p_02");
    const p02DetailTdRef = p02DetailRef.firstChild;
    const p02DetailHtmlBefore = p02DetailTdRef.innerHTML;

    const p03CollapsedRef = desktopTbody.children.find((r) => r.dataset.rowKey === "p_03");
    const p03CellsBefore = p03CollapsedRef.children.slice();

    const p01MobileRowRef = mobileRowsWrap.children.find((r) => r.dataset.rowKey === "p_01");
    const p01MobileDetailBefore = p01MobileRowRef.querySelector('[data-slot-key="detail"]').innerHTML;
    const p02MobileRowRef = mobileRowsWrap.children.find((r) => r.dataset.rowKey === "p_02");
    const p02MobileDetailEl = p02MobileRowRef.querySelector('[data-slot-key="detail"]');
    const p02MobileDetailBefore = p02MobileDetailEl.innerHTML;

    // Update p_02 hole 4 score (gross rises 14 -> 20, rank stays #2 so order does not shuffle)
    dom.metrics.reset();
    tournament.flights[0].scores.p_02["4"] = 6;
    app.state.evaluation = StrokePlayEngine.evaluateTournament(tournament);
    LeaderboardUI.render(app, new Set(["p_02"]));

    expect(LeaderboardUI._lastPatchStats.desktop.created).toBe(0);
    expect(LeaderboardUI._lastPatchStats.desktop.reused).toBe(6);
    expect(LeaderboardUI._lastPatchStats.desktop.nodesPatched).toBe(2); // p_02 row + detail:p_02 row

    // Node identities preserved
    expect(desktopTbody.children.find((r) => r.dataset.rowKey === "p_01")).toBe(p01RowRef);
    expect(desktopTbody.children.find((r) => r.dataset.rowKey === "detail:p_01")).toBe(p01DetailRef);
    expect(desktopTbody.children.find((r) => r.dataset.rowKey === "p_02")).toBe(p02RowRef);
    expect(desktopTbody.children.find((r) => r.dataset.rowKey === "detail:p_02")).toBe(p02DetailRef);
    expect(desktopTbody.children.find((r) => r.dataset.rowKey === "p_03")).toBe(p03CollapsedRef);
    expect(p03CollapsedRef.children[0]).toBe(p03CellsBefore[0]);

    // p_02 detail HTML updated immediately on both desktop & mobile
    expect(p02DetailTdRef.innerHTML).not.toBe(p02DetailHtmlBefore);
    expect(p02DetailTdRef.innerHTML).toContain(">20<");
    expect(p02MobileDetailEl.innerHTML).not.toBe(p02MobileDetailBefore);
    expect(p02MobileDetailEl.innerHTML).toContain(">20<");

    // p_01 expanded detail HTML untouched
    expect(p01DetailTdRef.innerHTML).toBe(p01DetailHtmlBefore);
    expect(p01MobileRowRef.querySelector('[data-slot-key="detail"]').innerHTML).toBe(p01MobileDetailBefore);
  });

  it("5. Mobile inline omits Par/Bogey legend & min-w-[420px]; Desktop inline & Modal include full KPI, alerts (Max Cap / Neg Cut), legend, and 18-hole tables", () => {
    const holeDetails = {};
    for (let h = 1; h <= 18; h++) {
      holeDetails[h] = {
        holeNumber: h,
        par: h % 3 === 0 ? 3 : h % 5 === 0 ? 5 : 4,
        rawGross: h === 1 ? 10 : 5,
        adjustedGross: h === 1 ? 8 : 5,
        netHoleScore: 4,
        stablefordPoints: 2,
        isCapped: h === 1
      };
    }

    const golfer = {
      id: "g_cap_cut",
      name: "Golfer Điểm Trần & Cắt Âm",
      vga: "55555",
      flightName: "Flight 01",
      divisionName: "Bảng A",
      courseCombo: "AB",
      startHole: 1,
      teeTime: "07:00",
      played: 18,
      isFinished: true,
      thruLabel: "F (18)",
      inputHdc: 25,
      effectiveHdc: 25,
      rawGrossTotal: 95,
      adjustedGrossTotal: 90,
      grossToParText: "+23",
      cappedHolesCount: 1,
      isGrossCapped: true,
      rawNet: 65,
      rawNetToParText: "-7",
      officialNet: 68,
      netToParText: "-4",
      divisionNegCutLimit: -4,
      isNetCut: true,
      symbolCounts: { eagle: 1, birdie: 2, par: 8, bogey: 5, double: 2 },
      prizeBadge: { code: "DIV_A_1", label: "Nhất Bảng A", isOfficial: true },
      holeDetails
    };

    const settings = { formatType: "stroke_net", clubs: [] };

    // Variant 1: inline-mobile
    const mobileHtml = buildGolferScorecardBodyHTML(golfer, settings, { variant: "inline-mobile" });
    expect(mobileHtml).toContain("sc-nine-table");
    expect(mobileHtml).not.toContain("Birdie:");
    expect(mobileHtml).not.toContain("Bogey:");
    expect(mobileHtml).not.toContain("Double+:");
    expect(mobileHtml).not.toContain("min-w-[420px]");
    expect(mobileHtml).toContain("App.openGolferScorecard('g_cap_cut')");
    expect(mobileHtml).toContain("App.toggleGolferExpanded('g_cap_cut')");

    // Variant 2: inline-desktop
    const desktopHtml = buildGolferScorecardBodyHTML(golfer, settings, { variant: "inline-desktop" });
    expect(desktopHtml).toContain("sc-nine-table");
    expect(desktopHtml).toContain("OUT");
    expect(desktopHtml).toContain("IN");
    expect(desktopHtml).toContain("Gross");
    expect(desktopHtml).toContain("HDC");
    expect(desktopHtml).toContain("NET XÉT GIẢI");
    expect(desktopHtml).toContain("Áp dụng Điểm Trần (Max Score Cap)");
    expect(desktopHtml).toContain("Áp dụng Cắt Âm");
    expect(desktopHtml).toContain("golf-sym-eagle");
    expect(desktopHtml).toContain("golf-sym-birdie");
    expect(desktopHtml).toContain("golf-sym-par");
    expect(desktopHtml).toContain("golf-sym-bogey");
    expect(desktopHtml).toContain("golf-sym-double");
    expect(desktopHtml).not.toContain("min-w-[420px]");

    // Variant 3: modal
    const modalHtml = buildGolferScorecardBodyHTML(golfer, settings, { variant: "modal" });
    expect(modalHtml).toContain("sc-nine-table");
    expect(modalHtml).toContain("OUT");
    expect(modalHtml).toContain("IN");
    expect(modalHtml).toContain("GROSS THỰC TẾ");
    expect(modalHtml).toContain("COURSE HDC");
    expect(modalHtml).toContain("NET XÉT GIẢI");
    expect(modalHtml).toContain("DANH HIỆU");
    expect(modalHtml).toContain("Áp dụng Điểm Trần (Max Score Cap)");
    expect(modalHtml).toContain("Áp dụng Cắt Âm");
    expect(modalHtml).toContain("Eagle-:");
    expect(modalHtml).toContain("Birdie:");
    expect(modalHtml).toContain("Par:");
    expect(modalHtml).toContain("Bogey:");
    expect(modalHtml).toContain("Double+:");
  });

  it("6. TV Mode renders zero .stroke-detail-row elements and clears expanded state + modal on entry", () => {
    const tournament = makeStrokeTournamentWithExcluded();
    const app = createAppHarness(tournament);
    dom.windowMock.App = app;

    app.toggleGolferExpanded("p_01");
    app.toggleGolferExpanded("p_02");
    app.openGolferScorecard("p_01");

    const bodyEl = dom.idMap.get("stroke-leaderboard-body");
    expect(bodyEl.querySelectorAll(".stroke-detail-row").length).toBe(2);
    expect(dom.idMap.get("modal-scorecard").classList.contains("hidden")).toBe(false);

    // Enter TV Mode
    app.setTvMode(true, { skipFullscreen: true });
    expect(app.state.tvMode).toBe(true);
    expect(app.state.expandedGolferIds.size).toBe(0);
    expect(app.state.openScorecardId).toBeNull();
    expect(dom.idMap.get("modal-scorecard").classList.contains("hidden")).toBe(true);
    expect(bodyEl.querySelectorAll(".stroke-detail-row").length).toBe(0);

    // Even if expandedGolferIds is manually populated while tvMode is true, LeaderboardUI.render ignores it
    app.state.expandedGolferIds.add("p_01");
    app.state.expandedGolferIds.add("ex_01");
    LeaderboardUI.render(app, new Set(), { forceFullRender: true });

    expect(bodyEl.querySelectorAll(".stroke-detail-row").length).toBe(0);
    expect(bodyEl.querySelector('[data-slot-key="collapse-all-btn"]').classList.contains("hidden")).toBe(true);
    const mobileDetails = bodyEl.querySelector('[data-slot-key="mobile-rows"]').querySelectorAll('[data-slot-key="detail"]');
    expect(mobileDetails.every((el) => el.classList.contains("hidden") && el.innerHTML === "")).toBe(true);
  });

  it("7. Modal mobile UX contract: index.html structure + history pushState / popstate handling", () => {
    const html = fs.readFileSync(path.join(ROOT_DIR, "index.html"), "utf8");
    expect(html).toContain('id="modal-scorecard"');
    expect(html).toContain('id="sc-modal-panel"');
    expect(html).toContain('id="sc-modal-header"');
    expect(html).toContain("← Quay lại Bảng Xếp Hạng");
    expect(html).toContain("Đóng");

    // Verify modalsUtilsMixin history pushState / back contract
    const tournament = makeStrokeTournamentWithExcluded();
    const app = createAppHarness(tournament);

    expect(app.openGolferScorecard("p_01")).toBeUndefined(); // opens modal (returns undefined, sets state)
    expect(app.state.openScorecardType).toBe("golfer");
    expect(app.state.openScorecardId).toBe("p_01");
    expect(dom.idMap.get("modal-scorecard").classList.contains("hidden")).toBe(false);
    expect(dom.documentMock.body.style.overflow).toBe("hidden");
    expect(dom.historyMock.pushState).toHaveBeenCalledTimes(1);
    expect(dom.historyMock.pushState.mock.calls[0][0]).toMatchObject({ __dglScorecardModal: true });
    expect(app._scorecardModalPushedHistory).toBe(true);

    // Closing via fromPopstate: true does NOT call history.back()
    app.closeScorecardModal({ fromPopstate: true });
    expect(app.state.openScorecardId).toBeNull();
    expect(app.state.openScorecardType).toBeNull();
    expect(dom.idMap.get("modal-scorecard").classList.contains("hidden")).toBe(true);
    expect(dom.documentMock.body.style.overflow).toBe("");
    expect(app._scorecardModalPushedHistory).toBe(false);
    expect(dom.historyMock.back).not.toHaveBeenCalled();

    // Opening again and closing normally triggers history.back()
    app.openGolferScorecard("p_02");
    expect(app._scorecardModalPushedHistory).toBe(true);
    app.closeScorecardModal();
    expect(app.state.openScorecardId).toBeNull();
    expect(app._scorecardModalPushedHistory).toBe(false);
    expect(app._scorecardBackPendingCount).toBe(1);
    expect(dom.historyMock.back).toHaveBeenCalledTimes(1);

    // Verify actual window popstate listener wired by App.init()
    vi.spyOn(DataService, "ensureFirebaseReady").mockImplementation(() => {});
    vi.spyOn(DataService, "onSystemAuthStateChange").mockImplementation(() => () => {});
    const handleRouteSpy = vi.spyOn(App, "handleRouteChange").mockImplementation(() => {});

    App.state.tournament = tournament;
    App.state.evaluation = StrokePlayEngine.evaluateTournament(tournament);
    App.state.openScorecardType = null;
    App.state.openScorecardId = null;
    App._scorecardModalPushedHistory = false;
    App._scorecardBackPendingCount = 0;
    App._scorecardSwipeBound = false;

    App.init();
    handleRouteSpy.mockClear();
    dom.historyMock.back.mockClear();

    App.openGolferScorecard("p_01");
    expect(App.state.openScorecardId).toBe("p_01");
    expect(App._scorecardModalPushedHistory).toBe(true);

    // Simulate mobile hardware/browser Back button firing popstate
    dom.windowMock.dispatchEvent({ type: "popstate" });
    expect(App.state.openScorecardId).toBeNull();
    expect(App._scorecardModalPushedHistory).toBe(false);
    expect(dom.idMap.get("modal-scorecard").classList.contains("hidden")).toBe(true);
    expect(dom.historyMock.back).not.toHaveBeenCalled();
    expect(handleRouteSpy).not.toHaveBeenCalled();

    // Simulate user clicking Close button -> triggers history.back() -> subsequent popstate consumes _scorecardBackPendingCount
    App.openGolferScorecard("p_02");
    App.closeScorecardModal();
    expect(App._scorecardBackPendingCount).toBe(1);
    expect(dom.historyMock.back).toHaveBeenCalledTimes(1);

    dom.windowMock.dispatchEvent({ type: "popstate" });
    expect(App._scorecardBackPendingCount).toBe(0);
    expect(handleRouteSpy).not.toHaveBeenCalled();

    // Clean up App global state
    App.state.tournament = null;
    App.state.evaluation = null;
    App.state.openScorecardId = null;
    App.state.openScorecardType = null;
    App._scorecardModalPushedHistory = false;
    App._scorecardBackPendingCount = 0;
    App._scorecardSwipeBound = false;
  });

  it("8. Switching tournament / returning to portal clears expandedGolferIds", async () => {
    const tournament = makeStrokeTournamentWithExcluded();
    const app = createAppHarness(tournament);
    vi.spyOn(DataService, "connectTournament").mockImplementation(() => {});
    vi.spyOn(DataService, "disconnectTournament").mockImplementation(() => {});

    // Case A: openTournamentSlug (switching tournament)
    app.state.expandedGolferIds = new Set(["p_01", "p_02"]);
    app.openTournamentSlug("giai-moi", { pushHistory: false });
    expect(app.state.expandedGolferIds instanceof Set).toBe(true);
    expect(app.state.expandedGolferIds.size).toBe(0);

    // Case B: navigateToPortal (returning to portal)
    app.state.expandedGolferIds = new Set(["p_01", "ex_01"]);
    await app.navigateToPortal();
    expect(app.state.expandedGolferIds instanceof Set).toBe(true);
    expect(app.state.expandedGolferIds.size).toBe(0);

    // Case C: handleRouteChange with empty slug (browser back to "/")
    dom.windowMock.location.pathname = "/";
    dom.windowMock.location.search = "";
    app.state.expandedGolferIds = new Set(["p_01", "p_02"]);
    app.handleRouteChange();
    expect(app.state.expandedGolferIds instanceof Set).toBe(true);
    expect(app.state.expandedGolferIds.size).toBe(0);
  });

  it("9. Real-browser leading #text child node before .stroke-mobile-summary & .stroke-excluded-header still expands/collapses and patches summary class", () => {
    const tournament = makeStrokeTournamentWithExcluded();
    const app = createAppHarness(tournament);
    dom.windowMock.App = app;

    LeaderboardUI.render(app, new Set());
    const bodyEl = dom.idMap.get("stroke-leaderboard-body");
    const mobileRowsWrap = bodyEl.querySelector('[data-slot-key="mobile-rows"]');
    const excludedRowsWrap = bodyEl.querySelector('[data-slot-key="excluded-rows"]');

    const p01MobileRow = mobileRowsWrap.children.find((r) => r.dataset.rowKey === "p_01");
    const ex01Row = excludedRowsWrap.children.find((r) => r.dataset.rowKey === "excluded:ex_01");

    const mobileTextNode = { nodeType: 3, nodeName: "#text", textContent: "\n  " };
    const excludedTextNode = { nodeType: 3, nodeName: "#text", textContent: "\n  " };
    p01MobileRow.children.unshift(mobileTextNode);
    ex01Row.children.unshift(excludedTextNode);

    expect(p01MobileRow.firstChild).toBe(mobileTextNode);
    expect(p01MobileRow.firstElementChild.classList.contains("stroke-mobile-summary")).toBe(true);
    expect(ex01Row.firstChild).toBe(excludedTextNode);
    expect(ex01Row.firstElementChild.classList.contains("stroke-excluded-header")).toBe(true);

    // Re-render (incremental patch) to ensure patchNode binds & patches summaryEl/headerEl (not the #text node)
    LeaderboardUI.render(app, new Set());
    expect(mobileTextNode.onclick).toBeUndefined();
    expect(mobileTextNode.className).toBeUndefined();
    expect(excludedTextNode.onclick).toBeUndefined();
    expect(excludedTextNode.className).toBeUndefined();

    // Expand & collapse mobile row via firstElementChild
    p01MobileRow.firstElementChild.onclick();
    expect(app.state.expandedGolferIds.has("p_01")).toBe(true);
    expect(p01MobileRow.firstElementChild.classList.contains("bg-emerald-50/75")).toBe(true);
    expect(p01MobileRow.querySelector('[data-slot-key="detail"]').classList.contains("block")).toBe(true);
    expect(mobileTextNode.className).toBeUndefined();

    p01MobileRow.firstElementChild.onclick();
    expect(app.state.expandedGolferIds.has("p_01")).toBe(false);
    expect(p01MobileRow.firstElementChild.classList.contains("bg-emerald-50/75")).toBe(false);
    expect(p01MobileRow.querySelector('[data-slot-key="detail"]').classList.contains("hidden")).toBe(true);

    // Expand & collapse excluded row via firstElementChild
    ex01Row.firstElementChild.onclick();
    expect(app.state.expandedGolferIds.has("ex_01")).toBe(true);
    expect(ex01Row.querySelector('[data-slot-key="detail"]').classList.contains("block")).toBe(true);
    expect(excludedTextNode.className).toBeUndefined();

    ex01Row.firstElementChild.onclick();
    expect(app.state.expandedGolferIds.has("ex_01")).toBe(false);
    expect(ex01Row.querySelector('[data-slot-key="detail"]').classList.contains("hidden")).toBe(true);
  });

  it("10. useRawNet consistency across net_all (Best Net) vs Division A tab for inline expand and Scorecard Modal", () => {
    const base = createBlankTournament({
      name: "Giải Best Net & Cắt Âm",
      formatType: "stroke_net",
      courseCombo: "AB",
      activeCourseCombos: ["AB"]
    });
    const divA = base.settings.divisions[0];
    divA.negCutLimit = -3;
    base.settings.prizeConfig = {
      enableBestGross: true,
      enableBestNet: true,
      divisionAwardDepth: 1
    };
    const scores18Best = {};
    const scores18CutDivA = {};
    for (let h = 1; h <= 18; h++) {
      scores18Best[String(h)] = 4;
      scores18CutDivA[String(h)] = 4;
    }
    base.flights = [
      {
        id: "fl_01",
        order: 1,
        day: 1,
        flightNumber: 1,
        flightName: "Flight 01",
        courseCombo: "AB",
        startHole: 1,
        players: [
          { id: "g_best", name: "Golfer Best Net", vga: "10001", hdc: 8, divisionId: divA.id },
          { id: "g_cut", name: "Golfer Cắt Âm Bảng A", vga: "10002", hdc: 7, divisionId: divA.id }
        ],
        scores: {
          g_best: scores18Best,
          g_cut: scores18CutDivA
        }
      }
    ];
    const tournament = DataService.normalizeTournament(base);
    const app = createAppHarness(tournament);
    dom.windowMock.App = app;

    const bestEval = app.state.evaluation.grossLeaderboard.find((g) => g.id === "g_best");
    const cutEval = app.state.evaluation.grossLeaderboard.find((g) => g.id === "g_cut");
    expect(bestEval.isNetCut).toBe(true);
    expect(bestEval.prizeBadge?.code).toBe("BEST_NET");
    expect(cutEval.isNetCut).toBe(true);
    expect(cutEval.prizeBadge?.code).not.toBe("BEST_NET");

    // Tab net_all: both inline expand and Scorecard Modal use rawNet (NET BEST NET)
    app.state.strokeDivisionTab = "net_all";
    app.toggleGolferExpanded("g_best");
    const bodyEl = dom.idMap.get("stroke-leaderboard-body");
    let detailTd = bodyEl.querySelector('[data-row-key="detail:g_best"]').firstChild;
    expect(detailTd.innerHTML).toContain("NET BEST NET");
    expect(detailTd.innerHTML).toContain(`${bestEval.rawNet} (${bestEval.rawNetToParText})`);

    const modalBody = dom.idMap.get("sc-modal-body");
    app.openGolferScorecard("g_best");
    expect(modalBody.innerHTML).toContain("NET BEST NET");
    expect(modalBody.innerHTML).toContain(`${bestEval.rawNet} (${bestEval.rawNetToParText})`);
    app.closeScorecardModal({ skipHistoryBack: true });

    app.openGolferScorecard("g_cut");
    expect(modalBody.innerHTML).toContain("NET BEST NET");
    expect(modalBody.innerHTML).toContain(`${cutEval.rawNet} (${cutEval.rawNetToParText})`);
    app.closeScorecardModal({ skipHistoryBack: true });

    // Switch to Division A tab: both inline expand and Scorecard Modal use officialNet (NET XÉT GIẢI)
    app.state.strokeDivisionTab = divA.id;
    LeaderboardUI.render(app, new Set());
    detailTd = bodyEl.querySelector('[data-row-key="detail:g_best"]').firstChild;
    expect(detailTd.innerHTML).toContain("NET XÉT GIẢI");
    expect(detailTd.innerHTML).toContain(`${bestEval.officialNet} (${bestEval.netToParText})`);

    app.openGolferScorecard("g_best");
    expect(modalBody.innerHTML).toContain("NET XÉT GIẢI");
    expect(modalBody.innerHTML).toContain(`${bestEval.officialNet} (${bestEval.netToParText})`);
    app.closeScorecardModal({ skipHistoryBack: true });

    app.openGolferScorecard("g_cut");
    expect(modalBody.innerHTML).toContain("NET XÉT GIẢI");
    expect(modalBody.innerHTML).toContain(`${cutEval.officialNet} (${cutEval.netToParText})`);
    app.closeScorecardModal({ skipHistoryBack: true });
  });

  it("11. Updating inputHdc, useSystem36, and isGuest when played === 0 refreshes expanded desktop detail cell", () => {
    const tournament = makeStrokeTournamentWithExcluded();
    tournament.flights[0].scores.p_01 = {};
    tournament.settings.guestConfig = { enabled: true, mode: "custom", allowBestGross: true };
    const app = createAppHarness(tournament);
    dom.windowMock.App = app;

    app.toggleGolferExpanded("p_01");
    const bodyEl = dom.idMap.get("stroke-leaderboard-body");
    const detailTd = bodyEl.querySelector('[data-row-key="detail:p_01"]').firstChild;
    expect(detailTd.innerHTML).toContain(">10<");
    expect(detailTd.innerHTML).not.toContain("HDC S36");
    expect(detailTd.innerHTML).not.toContain("Khách mời");

    // Step 1: Mutate inputHdc while played === 0
    tournament.flights[0].players[0].hdc = 18;
    app.state.evaluation = StrokePlayEngine.evaluateTournament(tournament);
    LeaderboardUI.render(app, new Set(["p_01"]));
    expect(detailTd.innerHTML).toContain(">18<");

    // Step 2: Mutate useSystem36 and isGuest (club="KM") while played remains 0
    tournament.flights[0].players[0].useSystem36 = true;
    tournament.flights[0].players[0].club = "KM";
    app.state.evaluation = StrokePlayEngine.evaluateTournament(tournament);
    LeaderboardUI.render(app, new Set(["p_01"]));

    expect(detailTd.innerHTML).toContain("HDC S36");
    expect(detailTd.innerHTML).toContain("Khách mời");
  });

  it("12. popstate races, Browser Forward marker cleanup, Escape overflow protection, swipe reset & ?tv=1&golfer deep-link guard", async () => {
    const tournament = makeStrokeTournamentWithExcluded();
    vi.spyOn(DataService, "ensureFirebaseReady").mockImplementation(() => {});
    vi.spyOn(DataService, "onSystemAuthStateChange").mockImplementation(() => () => {});
    const handleRouteSpy = vi.spyOn(App, "handleRouteChange").mockImplementation(() => {});

    App.state.tournament = tournament;
    App.state.evaluation = StrokePlayEngine.evaluateTournament(tournament);
    App.state.currentSlug = "giai-test";
    App.state.view = "leaderboard";
    App.state.openScorecardType = null;
    App.state.openScorecardId = null;
    App._scorecardModalPushedHistory = false;
    App._scorecardBackPendingCount = 0;
    App._scorecardSwipeBound = false;

    App.init();
    handleRouteSpy.mockClear();
    dom.historyMock.back.mockClear();
    dom.historyMock.replaceState.mockClear();

    // Case A: Rapid Close Modal A -> Reopen Modal B before delayed popstate from Modal A arrives
    App.openGolferScorecard("p_01");
    App.closeScorecardModal();
    expect(App._scorecardBackPendingCount).toBe(1);
    App.openGolferScorecard("p_02");
    expect(App.state.openScorecardId).toBe("p_02");
    expect(App._scorecardModalPushedHistory).toBe(true);

    dom.windowMock.dispatchEvent({ type: "popstate" });
    expect(App._scorecardBackPendingCount).toBe(0);
    expect(App.state.openScorecardId).toBe("p_02");
    expect(dom.idMap.get("modal-scorecard").classList.contains("hidden")).toBe(false);
    expect(handleRouteSpy).not.toHaveBeenCalled();

    // Case B: Browser Forward onto an old __dglScorecardModal entry when no modal is open
    App.closeScorecardModal({ skipHistoryBack: true });
    expect(App.state.openScorecardId).toBeNull();
    dom.historyMock.replaceState.mockClear();
    dom.windowMock.dispatchEvent({
      type: "popstate",
      state: { slug: "giai-test", __dglScorecardModal: true }
    });
    expect(dom.historyMock.replaceState).toHaveBeenCalledTimes(1);
    expect(dom.historyMock.replaceState.mock.calls[0][0]).toEqual({ slug: "giai-test" });
    expect(handleRouteSpy).not.toHaveBeenCalled();

    // Case C: Calling closeScorecardModal() when scorecard modal is already closed does NOT clobber document.body.style.overflow
    dom.documentMock.body.style.overflow = "hidden";
    expect(dom.idMap.get("modal-scorecard").classList.contains("hidden")).toBe(true);
    App.closeScorecardModal();
    expect(dom.documentMock.body.style.overflow).toBe("hidden");
    dom.documentMock.body.style.overflow = "";

    // Case D: Navigating away from leaderboard skips history.back() and strips marker; ?tv=1&golfer does not open modal
    const app = createAppHarness(tournament);
    app.openGolferScorecard("p_01");
    dom.historyMock.back.mockClear();
    dom.historyMock.replaceState.mockClear();
    app.navigate = navigationMixin.navigate;
    app.navigate("admin");
    expect(app.state.openScorecardId).toBeNull();
    expect(app._scorecardModalPushedHistory).toBe(false);
    expect(dom.historyMock.back).not.toHaveBeenCalled();
    expect(dom.historyMock.replaceState).toHaveBeenCalled();

    app.state.view = "loading";
    app._pendingUrlTvConfig = { enabled: true, pageSec: 12, rotateEnabled: false, rotateSec: 18 };
    app._pendingLeaderboardDeepLink = { golfer: "p_01" };
    const openSpy = vi.spyOn(app, "openGolferScorecard");
    app.handleDataUpdate(tournament);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(openSpy).not.toHaveBeenCalled();
    app.setTvMode?.(false);
    app._clearAllTvTimers?.();

    // Case E: Multi-touch & external close mid-drag reset swipe state cleanly
    app._scorecardSwipeBound = false;
    app._bindScorecardModalSwipe();
    const headerEl = dom.idMap.get("sc-modal-header");
    const panelEl = dom.idMap.get("sc-modal-panel");
    const emitHeaderTouch = (type, evt) => {
      (headerEl._listeners.get(type) || []).forEach((cb) => cb(evt));
    };

    app.openGolferScorecard("p_01");
    emitHeaderTouch("touchstart", { touches: [{ clientY: 100 }], target: headerEl });
    emitHeaderTouch("touchmove", { touches: [{ clientY: 150 }], cancelable: true, preventDefault: vi.fn() });
    expect(panelEl.classList.contains("is-dragging")).toBe(true);
    expect(panelEl.style.transform).toBe("translateY(50px)");

    // Second finger added -> resets drag
    emitHeaderTouch("touchmove", { touches: [{ clientY: 150 }, { clientY: 180 }], cancelable: true, preventDefault: vi.fn() });
    expect(panelEl.classList.contains("is-dragging")).toBe(false);
    expect(panelEl.style.transform).toBe("");

    // External close mid-drag -> _resetScorecardSwipe resets tracking so subsequent touchend does not fire close again
    emitHeaderTouch("touchstart", { touches: [{ clientY: 100 }], target: headerEl });
    emitHeaderTouch("touchmove", { touches: [{ clientY: 185 }], cancelable: true, preventDefault: vi.fn() });
    expect(panelEl.classList.contains("is-dragging")).toBe(true);
    app.closeScorecardModal({ skipHistoryBack: true });
    expect(panelEl.classList.contains("is-dragging")).toBe(false);
    expect(panelEl.style.transform).toBe("");
    dom.historyMock.back.mockClear();
    emitHeaderTouch("touchend", { type: "touchend" });
    expect(dom.historyMock.back).not.toHaveBeenCalled();

    // Clean up App global state
    App.state.tournament = null;
    App.state.evaluation = null;
    App.state.openScorecardId = null;
    App.state.openScorecardType = null;
    App._scorecardModalPushedHistory = false;
    App._scorecardBackPendingCount = 0;
    App._scorecardSwipeBound = false;
  });
});
