import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { getCourseData } from "../js/config/courses.js";
import { StrokePlayEngine } from "../js/engines/stroke-play-engine.js";
import { DataService } from "../js/services/data-service.js";
import { findMissingHolesBefore } from "../js/ui/caddie/score-guards.js";
import { buildOfficialExportModel } from "../js/services/export/official-model.js";
import { adminScoreEntryMixin } from "../js/ui/admin/score-entry-view.js";
import {
  reduceCellKey,
  moveCell,
  diffScores,
  buildBulkHolePatches,
  mergeLiveScoresIntoDraft,
  cloneScores,
  clonePlayerMeta,
  diffPlayerMeta,
  mergeLivePlayerMetaIntoDraft,
  classifyCell,
  findSuspiciousCells,
  halfTotals,
  countMissing,
  computeFlightProgress,
  computeDisplayMetrics,
  searchFlightsAndGolfers
} from "../js/ui/admin/score-entry-model.js";

const cell = (value = null, extra = {}) => ({ value, pendingTens: false, fresh: false, ...extra });

describe("reduceCellKey — chế độ Tự nhảy ô (phím 1 chờ số thứ 2, 2–9 nhảy ngay)", () => {
  it("gõ 2–9 nhập luôn và nhảy ô kế", () => {
    const r = reduceCellKey(cell(), "5");
    expect(r.value).toBe(5);
    expect(r.pendingTens).toBe(false);
    expect(r.move).toBe("next");
  });

  it("gõ 1 giữ tạm giá trị 1 và ĐỨNG YÊN chờ chữ số thứ 2 (10–19); gõ tiếp số thứ 2 mới nhảy", () => {
    const a = reduceCellKey(cell(), "1");
    expect(a.value).toBe(1);
    expect(a.pendingTens).toBe(true);
    expect(a.move).toBeNull();

    const b = reduceCellKey(cell(a.value, { pendingTens: a.pendingTens }), "3");
    expect(b.value).toBe(13);
    expect(b.pendingTens).toBe(false);
    expect(b.move).toBe("next");

    const c = reduceCellKey(cell(a.value, { pendingTens: a.pendingTens }), "0");
    expect(c.value).toBe(10);
    expect(c.pendingTens).toBe(false);
    expect(c.move).toBe("next");
  });

  it("Hole-in-One: gõ 1 rồi Enter/Tab/Arrow giữ nguyên 1 và chuyển ô; gõ 1 rồi Backspace xóa về trống", () => {
    const a = reduceCellKey(cell(), "1");
    const keep1 = reduceCellKey(cell(a.value, { pendingTens: a.pendingTens }), "Enter");
    expect(keep1).toMatchObject({ value: 1, pendingTens: false, move: "next" });

    const erase1 = reduceCellKey(cell(a.value, { pendingTens: a.pendingTens }), "Backspace");
    expect(erase1).toMatchObject({ value: null, pendingTens: false, move: null });
  });

  it("0 rồi Backspace trên ô đã có Hole-in-One (1) giữ nguyên số 1, không xóa nhầm", () => {
    const a = reduceCellKey(cell(1), "0");
    expect(a).toMatchObject({ value: 1, pendingTens: true, pendingOrigin: "0", move: null });
    const b = reduceCellKey(a, "Backspace");
    expect(b).toMatchObject({ value: 1, pendingTens: false, move: null });
  });

  it("0 rồi chữ số = 10–19 vẫn hoạt động tương thích", () => {
    const a = reduceCellKey(cell(), "0");
    expect(a.pendingTens).toBe(true);
    expect(a.move).toBeNull();
    const b = reduceCellKey(cell(null, { pendingTens: true }), "4");
    expect(b).toMatchObject({ value: 14, pendingTens: false, move: "next" });
  });

  it("Delete xóa và đứng yên; Backspace xóa, ô trống thì lùi; '-'/'x' xóa và đi tiếp", () => {
    expect(reduceCellKey(cell(4), "Delete")).toMatchObject({ value: null, move: null });
    expect(reduceCellKey(cell(4), "Backspace")).toMatchObject({ value: null, move: null });
    expect(reduceCellKey(cell(null), "Backspace")).toMatchObject({ value: null, move: "prev" });
    expect(reduceCellKey(cell(6), "Enter")).toMatchObject({ value: 6, move: "next" });
    expect(reduceCellKey(cell(null), "Tab")).toMatchObject({ value: null, move: "next" });
    expect(reduceCellKey(cell(7), "x")).toMatchObject({ value: null, move: "next" });
    expect(reduceCellKey(cell(7), "-")).toMatchObject({ value: null, move: "next" });
    expect(reduceCellKey(cell(), "F5").handled).toBe(false);
  });
});

describe("reduceCellKey — chế độ thủ công (quick=false)", () => {
  it("gõ 2 chữ số nối nhau, tối đa 25, không tự nhảy", () => {
    let r = reduceCellKey(cell(null, { fresh: true }), "1", { quick: false });
    expect(r).toMatchObject({ value: 1, move: null });
    r = reduceCellKey(cell(r.value, { fresh: r.fresh }), "2", { quick: false });
    expect(r.value).toBe(12);
    r = reduceCellKey(cell(2, { fresh: false }), "5", { quick: false });
    expect(r.value).toBe(25);
    r = reduceCellKey(cell(2, { fresh: false }), "6", { quick: false });
    expect(r.value).toBe(6);
    expect(reduceCellKey(cell(7, { fresh: true }), "4", { quick: false }).value).toBe(4);
  });
});

describe("moveCell — dừng ở hố 18, KHÔNG tự nhảy sang golfer tiếp theo", () => {
  it("next/prev chỉ di chuyển trong 18 hố của cùng 1 golfer", () => {
    expect(moveCell({ p: 0, i: 8 }, "next", 4)).toEqual({ p: 0, i: 9 });
    expect(moveCell({ p: 0, i: 17 }, "next", 4)).toBeNull(); // KHÔNG nhảy sang p: 1
    expect(moveCell({ p: 1, i: 0 }, "prev", 4)).toBeNull(); // KHÔNG lùi sang p: 0
    expect(moveCell({ p: 1, i: 5 }, "prev", 4)).toEqual({ p: 1, i: 4 });
  });

  it("mũi tên lên/xuống vẫn cho phép chủ động chuyển giữa các golfer", () => {
    expect(moveCell({ p: 0, i: 0 }, "left", 4)).toBeNull();
    expect(moveCell({ p: 0, i: 8 }, "right", 4)).toBeNull();
    expect(moveCell({ p: 0, i: 3 }, "down", 4)).toEqual({ p: 0, i: 12 });
    expect(moveCell({ p: 0, i: 12 }, "down", 4)).toEqual({ p: 1, i: 3 });
    expect(moveCell({ p: 1, i: 3 }, "up", 4)).toEqual({ p: 0, i: 12 });
  });
});

describe("Sửa trực tiếp Tên / HDC / Bảng & tự động phân bảng", () => {
  const settings = {
    formatType: "stroke_net",
    courseCombo: "AB",
    divisions: [
      { id: "div_a", name: "A", minHdc: 0, maxHdc: 15, negCutLimit: -3 },
      { id: "div_b", name: "B", minHdc: 16, maxHdc: 24, negCutLimit: -3 },
      { id: "div_c", name: "C", minHdc: 25, maxHdc: 36, negCutLimit: -4 }
    ]
  };

  it("sửa HDC khi đang ở chế độ Tự động (divisionId='') -> tự phân về bảng mới; chọn cứng Bảng -> không tự đổi bảng", () => {
    const flAuto = {
      id: "fl_1",
      flightNumber: 1,
      courseCombo: "AB",
      players: [{ id: "p1", name: "Nguyễn A", hdc: 10, divisionId: "" }],
      scores: { p1: { 1: 4 } }
    };
    const evBefore = StrokePlayEngine.evaluateSingleFlight(flAuto, settings).players[0];
    expect(evBefore.divisionName).toBe("A");

    // Đổi HDC 10 -> 20 (divisionId vẫn là "" = Tự động) -> tự động nhảy sang Bảng B
    const flHdcEdited = {
      ...flAuto,
      players: [{ ...flAuto.players[0], hdc: 20 }]
    };
    const evAutoMoved = StrokePlayEngine.evaluateSingleFlight(flHdcEdited, settings).players[0];
    expect(evAutoMoved.divisionName).toBe("B");

    // Sửa tay chọn cứng Bảng A (divisionId='div_a'), sau đó đổi HDC lên 28 -> giữ nguyên Bảng A
    const flManualDiv = {
      ...flAuto,
      players: [{ ...flAuto.players[0], hdc: 28, divisionId: "div_a" }]
    };
    const evManualPinned = StrokePlayEngine.evaluateSingleFlight(flManualDiv, settings).players[0];
    expect(evManualPinned.divisionName).toBe("A");
    expect(evManualPinned.isAutoDivision).toBe(false);
  });

  it("diffPlayerMeta & mergeLivePlayerMetaIntoDraft giữ nguyên trường Admin đang sửa và hợp nhất trường khác", () => {
    const saved = clonePlayerMeta({
      players: [
        { id: "p1", name: "A cũ", vga: "V1", club: "DGL", hdc: 12, divisionId: "", excluded: false },
        { id: "p2", name: "B cũ", vga: "V2", club: "", hdc: 18, divisionId: "", excluded: false }
      ]
    });
    const draft = saved.map((p) => (p.id === "p1" ? { ...p, name: "A mới", hdc: 22 } : { ...p }));
    const live = saved.map((p) => (p.id === "p2" ? { ...p, excluded: true } : { ...p }));

    const merged = mergeLivePlayerMetaIntoDraft(live, draft, saved);
    expect(merged.playerDrafts[0]).toMatchObject({ name: "A mới", hdc: 22 });
    expect(merged.playerDrafts[1]).toMatchObject({ excluded: true });
    expect(merged.hasMetaChanges).toBe(true);

    const diff = diffPlayerMeta(live, merged.playerDrafts, merged.playerBaseline);
    expect(diff.hasChanges).toBe(true);
    expect(diff.changedPlayers).toBe(1);
    expect(diff.updatedPlayers[0]).toMatchObject({ name: "A mới", hdc: 22, vga: "V1", club: "DGL" });
    expect(diff.updatedPlayers[1]).toMatchObject({ excluded: true });
  });
});

describe("Tính năng OB (excluded = true) — ẩn khỏi BXH chính & đưa xuống cuối BXH", () => {
  const course = getCourseData("AB");
  const fullPar = {};
  const fullBirdie = {};
  course.holes.forEach((h) => {
    fullPar[String(h.holeNumber)] = h.par;
    fullBirdie[String(h.holeNumber)] = Math.max(2, h.par - 1);
  });

  it("Golfer đánh dấu OB bị ẩn khỏi grossLeaderboard/netLeaderboard/divisionLeaderboards & giải thưởng, nhưng vẫn lưu điểm để bỏ tích tính lại", () => {
    const raw = DataService.normalizeTournament({
      settings: {
        name: "Giải Test OB",
        formatType: "stroke_net",
        courseCombo: "AB",
        prizeConfig: { enableBestGross: true, enableBestNet: true, divisionPrizesCount: 3 }
      },
      flights: {
        fl_1: {
          id: "fl_1",
          flightNumber: 1,
          flightName: "Flight 01",
          courseCombo: "AB",
          players: [
            { id: "p_ob", name: "Golfer OB", hdc: 5, excluded: true },
            { id: "p_ok", name: "Golfer Hợp Lệ", hdc: 10, excluded: false }
          ],
          scores: {
            p_ob: { ...fullBirdie }, // điểm rất tốt nhưng bị OB -> KHÔNG được Best Gross
            p_ok: { ...fullPar }
          }
        }
      }
    });

    expect(raw.flights[0].players[0].excluded).toBe(true);
    const ev = StrokePlayEngine.evaluateTournament(raw);

    expect(ev.grossLeaderboard.map((g) => g.id)).toEqual(["p_ok"]);
    expect(ev.netLeaderboard.map((g) => g.id)).toEqual(["p_ok"]);
    expect(ev.grossLeaderboard[0].prizeBadge?.code).toBe("BEST_GROSS");
    expect(ev.excludedGolfers).toHaveLength(1);
    expect(ev.excludedGolfers[0]).toMatchObject({
      id: "p_ob",
      excluded: true,
      rank: null,
      rankText: "OB",
      prizeBadge: null,
      played: 18
    });

    // Bỏ tích OB -> lập tức tính lại & nhận Best Gross với nguyên điểm cũ
    raw.flights[0].players[0].excluded = false;
    const evRestored = StrokePlayEngine.evaluateTournament(raw);
    expect(evRestored.excludedGolfers).toHaveLength(0);
    expect(evRestored.grossLeaderboard).toHaveLength(2);
    expect(evRestored.grossLeaderboard[0].id).toBe("p_ob");
    expect(evRestored.grossLeaderboard[0].prizeBadge?.code).toBe("BEST_GROSS");
  });

  it("Golfer OB bỏ trống điểm không làm kẹt trạng thái đủ 18 hố của Flight", () => {
    const fl = {
      id: "fl_2",
      flightNumber: 2,
      courseCombo: "AB",
      players: [
        { id: "p1", name: "A", hdc: 10, excluded: false },
        { id: "p2", name: "B (OB)", hdc: 12, excluded: true }
      ],
      scores: { p1: { ...fullPar }, p2: {} }
    };
    expect(computeFlightProgress(fl)).toMatchObject({ isComplete: true, completedHoles: 18, excludedPlayers: 1 });
    const evFl = StrokePlayEngine.evaluateSingleFlight(fl, { formatType: "stroke_net", courseCombo: "AB" });
    expect(evFl.stats.isFinished).toBe(true);
  });
});

describe("diffScores, buildBulkHolePatches & mergeLiveScoresIntoDraft", () => {
  const course = getCourseData("AB");
  const players = [
    { id: "p1", name: "Nguyễn Văn A" },
    { id: "p2", name: "Trần Văn B" }
  ];

  it("nhập mới không cần lý do; sửa/xóa ô đã lưu đặt modifiesExisting=true", () => {
    const d1 = diffScores({}, { p1: { 1: 4, 2: 5 }, p2: {} }, course);
    expect(d1.changedCells).toBe(2);
    expect(d1.modifiesExisting).toBe(false);
    expect(buildBulkHolePatches(d1)).toEqual({ 1: { p1: 4 }, 2: { p1: 5 } });

    const saved = { p1: { 1: 4 }, p2: {} };
    expect(diffScores(saved, { p1: { 1: 5 }, p2: {} }, course).modifiesExisting).toBe(true);
    const del = diffScores(saved, { p1: {}, p2: {} }, course);
    expect(del.modifiesExisting).toBe(true);
    expect(del.holes[0].patch).toEqual({ p1: null });
  });

  it("mergeLiveScoresIntoDraft hợp nhất hố Caddie mới nhập mà giữ nguyên nháp Admin", () => {
    const baseline = { p1: { 1: 4 }, p2: {} };
    const draft = { p1: { 1: 4, 2: 5 }, p2: {} };
    const live = { p1: { 1: 4 }, p2: { 10: 3 } };

    const merged = mergeLiveScoresIntoDraft(live, draft, baseline, course, players);
    expect(merged.mergedCount).toBe(1);
    expect(merged.draft.p2["10"]).toBe(3);
    expect(merged.draft.p1["2"]).toBe(5);
    expect(merged.dirty).toBe(true);

    const diff = diffScores(live, merged.draft, course, merged.baseline);
    expect(buildBulkHolePatches(diff)).toEqual({ 2: { p1: 5 } });
  });
});

describe("computeDisplayMetrics, searchFlightsAndGolfers & Giao diện (bỏ Par, chống XSS)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("System 36 & Stableford tính đúng HC và Net", () => {
    const s36 = { formatType: "stroke_sys36", courseCombo: "AB", maxScoreCap: "none" };
    const evS36 = StrokePlayEngine.evaluateSingleFlight(
      { id: "fl_s36", flightNumber: 1, courseCombo: "AB", players: [{ id: "p1", name: "Đặng Minh", hdc: 15 }], scores: { p1: { 1: 4, 2: 5 } } },
      s36
    ).players[0];
    expect(computeDisplayMetrics(evS36, "stroke_sys36")).toMatchObject({
      grossText: "9",
      hcText: "1",
      netText: "8",
      isProvisionalNet: true,
      netLabel: "Net (S36)"
    });

    const evStb = StrokePlayEngine.evaluateSingleFlight(
      { id: "fl_stb", flightNumber: 1, courseCombo: "AB", players: [{ id: "p1", name: "Lê Anh", hdc: 0 }], scores: { p1: { 1: 4 } } },
      { formatType: "stroke_stableford", courseCombo: "AB" }
    ).players[0];
    expect(computeDisplayMetrics(evStb, "stroke_stableford")).toMatchObject({ netText: "2", netLabel: "Stableford" });
  });

  it("tìm kiếm tức thời không dấu, theo VGA, số nhóm, bộ lọc & tiện ích phụ", () => {
    const courseAB = getCourseData("AB");
    const full18 = {};
    courseAB.holes.forEach((h) => (full18[String(h.holeNumber)] = h.par));
    const flights = [
      {
        id: "fl_1",
        flightNumber: 1,
        flightName: "Flight 01",
        teeTime: "07:00",
        courseCombo: "AB",
        players: [{ id: "p1", name: "Đặng Quốc Hùng", vga: "VGA101", club: "Dragon" }],
        scores: { p1: { ...full18 } }
      },
      {
        id: "fl_2",
        flightNumber: 2,
        flightName: "Flight 02",
        teeTime: "07:10",
        courseCombo: "BC",
        players: [{ id: "p3", name: "Trần Thị Hùng Anh", vga: "VGA205", club: "Hanoi" }],
        scores: { p3: { 10: 4 } }
      }
    ];
    expect(searchFlightsAndGolfers(flights, "dang quoc").matchedGolfers[0].playerId).toBe("p1");
    expect(searchFlightsAndGolfers(flights, "VGA205").matchedGolfers[0].playerId).toBe("p3");
    expect(searchFlightsAndGolfers(flights, "", { statusFilter: "incomplete" }).filteredFlights.map((x) => x.flight.id)).toEqual(["fl_2"]);
    expect(searchFlightsAndGolfers(flights, "", { courseFilter: "BC" }).filteredFlights.map((x) => x.flight.id)).toEqual(["fl_2"]);

    expect(cloneScores({ players: [{ id: "p1" }], scores: { p1: { 1: 4, 2: 0, 3: 99, 4: "5" } } })).toEqual({ p1: { 1: 4, 4: 5 } });
    const sc = {};
    courseAB.holes.forEach((h, i) => (sc[h.holeNumber] = i < 9 ? 5 : 4));
    expect(halfTotals(sc, courseAB)).toEqual({ out: 45, inn: 36, outN: 9, inN: 9 });
    expect(countMissing({ p1: { 1: 4 } }, courseAB, [{ id: "p1" }])).toEqual({ p1: 17 });
    expect(classifyCell(3, 4)).toBe("birdie");
    expect(classifyCell(3, 5)).toBe("eagle");
    expect(findSuspiciousCells({ p1: { 1: 1, 2: 9 } }, courseAB, [{ id: "p1", name: "A" }]).map((x) => x.kind).sort()).toEqual(["ace", "high"]);
  });

  it("lưới nhập điểm bỏ hàng số Par dưới số hố, có ô sửa Tên/HDC/Bảng/OB và chống XSS", () => {
    const XSS = `<img src=x onerror=alert(1)>'" onclick="alert(2)"`;
    const nodes = new Map();
    const makeEl = () => ({ innerHTML: "", dataset: {}, className: "", textContent: "" });
    nodes.set("se-sidebar-list", makeEl());
    nodes.set("se-grid", makeEl());
    vi.stubGlobal("document", { getElementById: (id) => nodes.get(id) || null });

    const playerObj = { id: `p_${XSS}`, name: XSS, vga: XSS, hdc: 10, divisionId: "", excluded: false };
    const fakeApp = {
      state: {
        tournament: {
          settings: { formatType: "stroke_net", courseCombo: "AB", divisions: [] },
          flights: [
            {
              id: `fl_${XSS}`,
              flightNumber: 1,
              flightName: `Flight ${XSS}`,
              courseCombo: "AB",
              players: [playerObj],
              scores: {}
            }
          ]
        },
        scoreEntry: {
          open: true,
          flightId: `fl_${XSS}`,
          draft: { [playerObj.id]: {} },
          baseline: { [playerObj.id]: {} },
          playerDrafts: [playerObj],
          playerBaseline: [playerObj],
          active: { p: 0, i: 0 },
          searchQuery: "img",
          statusFilter: "all",
          courseFilter: "all",
          saving: false,
          dirty: false
        }
      }
    };

    adminScoreEntryMixin.renderScoreEntrySidebarList(fakeApp);
    adminScoreEntryMixin.renderScoreEntryGrid(fakeApp);

    const sidebarHtml = nodes.get("se-sidebar-list").innerHTML;
    const gridHtml = nodes.get("se-grid").innerHTML;
    // Số hố dòng trên đặt phía trên dòng trên (>1<), dòng dưới đặt phía dưới dòng dưới (>10<), KHÔNG có Par (4/4) hay thanh trượt ngang
    expect(gridHtml).toContain(">1<");
    expect(gridHtml).toContain(">10<");
    expect(gridHtml).not.toContain(">1/10<");
    expect(gridHtml).not.toContain(">4/4<");
    expect(gridHtml).not.toContain("overflow-x-auto");
    expect(gridHtml.indexOf(">1<")).toBeLessThan(gridHtml.indexOf('data-p="0" data-i="0"'));
    expect(gridHtml.indexOf(">10<")).toBeGreaterThan(gridHtml.indexOf('data-p="0" data-i="9"'));
    // Có ô sửa Tên, HDC, Bảng và tích OB
    expect(gridHtml).toContain("data-se-meta-name=");
    expect(gridHtml).toContain("data-se-meta-hdc=");
    expect(gridHtml).toContain("data-se-meta-div=");
    expect(gridHtml).toContain("data-se-meta-ob=");
    for (const html of [sidebarHtml, gridHtml]) {
      expect(html).not.toContain("<img src=x");
      expect(html).not.toContain(`onclick="alert(2)"`);
      expect(html).toContain("&lt;img src=x");
    }
  });
});

describe("DataService.setFlightBulkScores — ghi gộp nguyên tử 1 lần & Audit gom nhóm", () => {
  let rtdbRef;
  let rtdbAuditRef;

  function makeFakeRef(label = "") {
    const children = new Map();
    return {
      label,
      set: vi.fn(async () => {}),
      update: vi.fn(async () => {}),
      child: vi.fn((k) => {
        if (!children.has(k)) children.set(k, makeFakeRef(`${label}/${k}`));
        return children.get(k);
      }),
      _children: children
    };
  }

  function makeStorage() {
    const m = new Map();
    return {
      get length() {
        return m.size;
      },
      key: (i) => Array.from(m.keys())[i] ?? null,
      getItem: (k) => (m.has(k) ? m.get(k) : null),
      setItem: (k, v) => m.set(k, String(v)),
      removeItem: (k) => m.delete(k)
    };
  }

  beforeEach(() => {
    vi.stubGlobal("localStorage", makeStorage());
    vi.stubGlobal("navigator", { onLine: true });
    vi.stubGlobal("window", { location: { search: "", pathname: "/test-bulk" }, addEventListener: vi.fn() });
    vi.stubGlobal("document", { hidden: false, addEventListener: vi.fn(), getElementById: vi.fn(() => null) });

    DataService.disconnectTournament();
    rtdbRef = makeFakeRef("tournaments/test-bulk");
    rtdbAuditRef = makeFakeRef("audit_logs/test-bulk");

    DataService.mode = "firebase";
    DataService.engine = "rtdb";
    DataService.tournamentSlug = "test-bulk";
    DataService.rtdbRef = rtdbRef;
    DataService.rtdbAuditRef = rtdbAuditRef;
    DataService.rtdbControlRef = makeFakeRef("control/test-bulk");
    DataService.auth = { currentUser: { uid: "admin_uid_1" } };
    DataService.authStatus = {
      initialized: true,
      uid: "admin_uid_1",
      email: "admin@dragon.golf",
      isAnonymous: false,
      isSystemAdmin: true
    };
    DataService.clientContext = {
      view: "admin",
      tvMode: false,
      adminUnlocked: true,
      caddieEntityType: "",
      caddieEntityId: ""
    };
    DataService._currentData = DataService.normalizeTournament({
      schemaVersion: 6,
      storageLayout: "sharded_v2",
      settings: { name: "Test Bulk", formatType: "stroke_net", courseCombo: "AB", resultStatus: "LIVE" },
      flights: {
        fl_01: {
          id: "fl_01",
          flightNumber: 1,
          flightName: "Flight 01",
          courseCombo: "AB",
          players: [
            { id: "p1", name: "A", hdc: 10 },
            { id: "p2", name: "B", hdc: 14 }
          ],
          scores: { p1: { 1: 4 } }
        }
      }
    });
    DataService.onDataCallback = vi.fn();
  });

  afterEach(() => {
    DataService.disconnectTournament();
    vi.unstubAllGlobals();
  });

  it("nhập mới nhiều hố chỉ gọi ĐÚNG 1 lần rtdbRef.update() và 1 Audit Log scope='flight_bulk'", async () => {
    const patches = { 2: { p1: 5, p2: 4 }, 3: { p1: 3, p2: 3 }, 4: { p1: 5, p2: 6 } };
    const res = await DataService.setFlightBulkScores("fl_01", patches);
    expect(res).toMatchObject({ changedCells: 6, holeCount: 3, queuedOffline: false, auditOk: true });
    expect(rtdbRef.update).toHaveBeenCalledTimes(1);
    expect(rtdbAuditRef.child).toHaveBeenCalledTimes(1);
    const auditEvent = rtdbAuditRef._children.get(res.auditEventId).set.mock.calls[0][0];
    expect(auditEvent.scope).toBe("flight_bulk");
    expect(auditEvent.source).toBe("realtime");
    expect(auditEvent.newValue).toEqual({
      h2: { p1: 5, p2: 4 },
      h3: { p1: 3, p2: 3 },
      h4: { p1: 5, p2: 6 }
    });
  });

  it("QA regression: _serializeFlight giữ nguyên OB, updateFlightMeta giữ tên nhóm tùy chỉnh, xóa finishedAt khi bỏ OB, chặn OFFICIAL", async () => {
    const fl01 = DataService._currentData.flights[0];
    fl01.flightName = "Nhóm VIP 01";
    fl01.players[1].excluded = true;
    // Cho p1 đủ 18 hố và đặt finishedAt
    const course = getCourseData("AB");
    fl01.scores.p1 = {};
    course.holes.forEach((h) => (fl01.scores.p1[String(h.holeNumber)] = h.par));
    fl01.finishedAt = Date.now() - 120000;

    // 1. _serializeFlight không được xóa cờ excluded
    const serialized = DataService._serializeFlight(fl01, DataService._currentData.settings);
    expect(serialized.players[1].excluded).toBe(true);

    // 2. findMissingHolesBefore bỏ qua golfer OB
    const evFlWithOB = StrokePlayEngine.evaluateSingleFlight(fl01, DataService._currentData.settings);
    expect(findMissingHolesBefore(evFlWithOB, 18)).toEqual([]);

    // 3. Official Export bỏ golfer OB khỏi cả bảng xếp hạng lẫn phiếu 18 hố
    const evTour = StrokePlayEngine.evaluateTournament(DataService._currentData);
    const expModel = buildOfficialExportModel(DataService._currentData, evTour, { includeScorecards: true });
    expect(expModel.scorecards.map((c) => c.entityId)).toEqual(["p1"]);

    // 4. Bỏ OB qua updateFlightMeta -> giữ nguyên "Nhóm VIP 01" VÀ xóa finishedAt cũ
    const nextPlayers = fl01.players.map((p) => ({ ...p, excluded: false }));
    await DataService.updateFlightMeta("fl_01", { players: nextPlayers });
    const updated = DataService._currentData.flights[0];
    expect(updated.flightName).toBe("Nhóm VIP 01");
    expect(updated.finishedAt).toBeNull();

    // 5. Khi giải đã chốt OFFICIAL -> chặn sửa meta Flight
    DataService._currentData.settings.resultStatus = "OFFICIAL";
    await expect(DataService.updateFlightMeta("fl_01", { players: nextPlayers })).rejects.toThrow();
  });

  it("sửa ô đã có điểm bắt buộc lý do; có lý do thì ghi 1 lần với source='admin_correction'", async () => {
    await expect(DataService.setFlightBulkScores("fl_01", { 1: { p1: 5 }, 2: { p1: 4 } })).rejects.toThrow();
    expect(rtdbRef.update).not.toHaveBeenCalled();

    const res = await DataService.setFlightBulkScores(
      "fl_01",
      { 1: { p1: 5 }, 2: { p1: 4 } },
      { auditSource: "admin_correction", auditReason: "Đối chiếu phiếu giấy" }
    );
    expect(res.changedCells).toBe(2);
    expect(rtdbRef.update).toHaveBeenCalledTimes(1);
    const auditEvent = rtdbAuditRef._children.get(res.auditEventId).set.mock.calls[0][0];
    expect(auditEvent.source).toBe("admin_correction");
    expect(auditEvent.reason).toBe("Đối chiếu phiếu giấy");
  });

  it("khi Server từ chối cứng (PERMISSION_DENIED) thì hoàn tác sạch các ô mới, giữ nguyên điểm cũ", async () => {
    rtdbRef.update.mockRejectedValueOnce(Object.assign(new Error("Permission denied"), { code: "PERMISSION_DENIED" }));
    await expect(DataService.setFlightBulkScores("fl_01", { 2: { p1: 5 }, 3: { p2: 4 } })).rejects.toThrow();
    const fl = DataService._currentData.flights.find((f) => f.id === "fl_01");
    expect(fl.scores.p1["1"]).toBe(4);
    expect(fl.scores.p1["2"]).toBeUndefined();
    expect(fl.scores.p2?.["3"]).toBeUndefined();
  });
});
