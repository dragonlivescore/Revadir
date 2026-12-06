import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { StrokePlayEngine } from "../js/engines/stroke-play-engine.js";
import {
  checkScoreOutlier,
  findMissingHolesBefore,
  getScoreNotation
} from "../js/ui/caddie/score-guards.js";
import {
  CADDIE_UI_FLAG_KEY,
  getCaddieUiVersion,
  setCaddieUiVersion,
  isCaddieUiV2
} from "../js/ui/caddie/ui-flag.js";
import {
  POCKET_GUARD_IDLE_STORAGE_KEY,
  POCKET_GUARD_DEFAULT_IDLE_S,
  clampIdleLockSeconds,
  getPocketGuardIdleSeconds,
  setPocketGuardIdleSeconds,
  PocketGuard
} from "../js/ui/caddie/pocket-guard.js";
import { CaddieUI } from "../js/ui/caddie-ui.js";
import { caddieActionsMixin } from "../js/app/caddie-actions.js";
import { DataService } from "../js/services/data-service.js";
import { getCourseData } from "../js/config/courses.js";

describe("Caddie Score Guards — checkScoreOutlier", () => {
  it("Par 3 nhập 1 -> confirm và ghi rõ Hole-in-one", () => {
    const res = checkScoreOutlier(1, 3);
    expect(res.level).toBe("confirm");
    expect(res.reason).toBe("hole_in_one");
    expect(res.message.toLowerCase()).toContain("hole-in-one");
  });

  it("Par 4 nhập 2 -> confirm (Eagle hoặc tốt hơn)", () => {
    const res = checkScoreOutlier(2, 4);
    expect(res.level).toBe("confirm");
    expect(res.reason).toBe("eagle_or_better");
    expect(res.message).toContain("2");
    expect(res.message).toContain("Par 4");
  });

  it("Par 4 nhập 1 -> confirm và ghi rõ Hole-in-one", () => {
    const res = checkScoreOutlier(1, 4);
    expect(res.level).toBe("confirm");
    expect(res.reason).toBe("hole_in_one");
    expect(res.message.toLowerCase()).toContain("hole-in-one");
  });

  it("Par 5 nhập 3 -> confirm (Eagle)", () => {
    const res = checkScoreOutlier(3, 5);
    expect(res.level).toBe("confirm");
    expect(res.reason).toBe("eagle_or_better");
  });

  it("Par 4 nhập 3/4/5/6/7 -> ok", () => {
    for (const s of [3, 4, 5, 6, 7]) {
      const res = checkScoreOutlier(s, 4);
      expect(res.level, `strokes=${s}`).toBe("ok");
    }
  });

  it("Par 4 nhập 8 (+4) và Par 3 nhập 7 (+4) -> confirm", () => {
    const r4 = checkScoreOutlier(8, 4);
    expect(r4.level).toBe("confirm");
    expect(r4.reason).toBe("high_score");
    expect(r4.message).toContain("+4");

    const r3 = checkScoreOutlier(7, 3);
    expect(r3.level).toBe("confirm");
    expect(r3.reason).toBe("high_score");
    expect(r3.message).toContain("+4");
  });

  it("Giá trị rỗng/null trả về ok", () => {
    expect(checkScoreOutlier(null, 4).level).toBe("ok");
    expect(checkScoreOutlier(undefined, 4).level).toBe("ok");
    expect(checkScoreOutlier(0, 4).level).toBe("ok");
  });
});

describe("Caddie Score Guards — findMissingHolesBefore", () => {
  const settings = { formatType: "stroke_net", courseCombo: "AB" };

  it("Xuất phát hố 1, đang ở hố 5, hố 3 thiếu 1 golfer -> trả đúng hố 3 và id golfer thiếu", () => {
    const flight = StrokePlayEngine.evaluateSingleFlight(
      {
        id: "fl_1",
        flightNumber: 1,
        courseCombo: "AB",
        startHole: 1,
        startHoleExplicit: true,
        players: [
          { id: "an", name: "An", hdc: 10 },
          { id: "binh", name: "Bình", hdc: 12 },
          { id: "cuong", name: "Cường", hdc: 15 }
        ],
        scores: {
          an: { 1: 4, 2: 4, 3: 3, 4: 5, 5: 4 },
          binh: { 1: 5, 2: 4, 3: 4, 4: 5, 5: 4 },
          cuong: { 1: 4, 2: 5, /* thiếu hố 3 */ 4: 6, 5: 5 }
        }
      },
      settings
    );

    const missing = findMissingHolesBefore(flight, 5);
    expect(missing).toEqual([{ hole: 3, missingPlayerIds: ["cuong"] }]);
  });

  it("Shotgun xuất phát hố 10 (thứ tự 10..18, 1..9): tính 'trước' theo s.order chứ KHÔNG theo số hố", () => {
    const allScores = {};
    // Điền đủ hố 10..18 và hố 1 cho An & Bình, riêng Cường bỏ sót hố 12 và hố 1
    const fullHoles = [10, 11, 12, 13, 14, 15, 16, 17, 18, 1, 2];
    const sAn = {};
    const sBinh = {};
    const sCuong = {};
    for (const h of fullHoles) {
      sAn[h] = 4;
      sBinh[h] = 5;
      if (h !== 12 && h !== 1) sCuong[h] = 4;
    }
    // Cố tình để trống các hố đứng SAU hố 2 (3..9) -> không được tính là 'trước' hố 2!
    allScores.an = sAn;
    allScores.binh = sBinh;
    allScores.cuong = sCuong;

    const flight = StrokePlayEngine.evaluateSingleFlight(
      {
        id: "fl_sg",
        flightNumber: 2,
        courseCombo: "AB",
        startHole: 10,
        startHoleExplicit: true,
        players: [
          { id: "an", name: "An", hdc: 10 },
          { id: "binh", name: "Bình", hdc: 12 },
          { id: "cuong", name: "Cường", hdc: 14 }
        ],
        scores: allScores
      },
      settings
    );

    expect(flight.stats.order.slice(0, 11)).toEqual([10, 11, 12, 13, 14, 15, 16, 17, 18, 1, 2]);
    const missingBefore2 = findMissingHolesBefore(flight, 2);
    expect(missingBefore2).toEqual([
      { hole: 12, missingPlayerIds: ["cuong"] },
      { hole: 1, missingPlayerIds: ["cuong"] }
    ]);

    // Đang ở hố 10 (hố đầu tiên trong s.order) -> không có hố nào đứng trước
    expect(findMissingHolesBefore(flight, 10)).toEqual([]);

    // Đang ở hố 13 -> chỉ phát hiện hố 12, KHÔNG báo hố 1 vì hố 1 đứng sau hố 13 trong s.order
    expect(findMissingHolesBefore(flight, 13)).toEqual([{ hole: 12, missingPlayerIds: ["cuong"] }]);
  });

  it("Tính cả điểm nháp cục bộ (pendingDraftsByHole) để không báo sót giả hoặc bỏ sót điểm vừa xóa", () => {
    const flight = StrokePlayEngine.evaluateSingleFlight(
      {
        id: "fl_draft",
        flightNumber: 3,
        courseCombo: "AB",
        startHole: 1,
        startHoleExplicit: true,
        players: [
          { id: "an", name: "An", hdc: 10 },
          { id: "binh", name: "Bình", hdc: 12 }
        ],
        scores: {
          an: { 1: 4, 2: 4 },
          binh: { 1: 5 } // thiếu hố 2 trên server
        }
      },
      settings
    );

    // Nếu nháp đã có điểm hố 2 của Bình -> không báo sót
    expect(findMissingHolesBefore(flight, 3, { "2": { binh: 4 } })).toEqual([]);
    // Nếu nháp xóa điểm hố 1 của An -> báo sót hố 1 & hố 2
    expect(findMissingHolesBefore(flight, 3, { "1": { an: null } })).toEqual([
      { hole: 1, missingPlayerIds: ["an"] },
      { hole: 2, missingPlayerIds: ["binh"] }
    ]);
  });
});

describe("Caddie Score Guards — getScoreNotation", () => {
  it("Phân loại đúng đầy đủ các mức eagle / birdie / par / bogey / double / +3 / empty", () => {
    expect(getScoreNotation(1, 3)).toMatchObject({ shape: "double-circle", text: "Hole-in-one" });
    expect(getScoreNotation(2, 4)).toMatchObject({ shape: "double-circle", text: "Eagle" });
    expect(getScoreNotation(2, 5)).toMatchObject({ shape: "double-circle" });
    expect(getScoreNotation(3, 4)).toMatchObject({ shape: "circle", text: "Birdie" });
    expect(getScoreNotation(4, 4)).toMatchObject({ shape: "none", text: "Par" });
    expect(getScoreNotation(5, 4)).toMatchObject({ shape: "square", text: "Bogey" });
    expect(getScoreNotation(6, 4)).toMatchObject({ shape: "double-square", text: "Double" });
    expect(getScoreNotation(7, 4)).toMatchObject({ shape: "double-square", text: "+3" });
    expect(getScoreNotation(null, 4)).toMatchObject({ shape: "empty", text: "—" });
  });
});

describe("Caddie UI Feature Flag (dgl_caddie_ui)", () => {
  let store;

  beforeEach(() => {
    store = new Map();
    vi.stubGlobal("localStorage", {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k)
    });
    vi.stubGlobal("window", { location: { search: "" } });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("Mặc định là v2, vẫn hỗ trợ đổi về v1/v2 qua setCaddieUiVersion hoặc ?caddieUi=...", () => {
    expect(getCaddieUiVersion()).toBe("v2");
    expect(isCaddieUiV2()).toBe(true);

    setCaddieUiVersion("v1");
    expect(store.get(CADDIE_UI_FLAG_KEY)).toBe("v1");
    expect(isCaddieUiV2()).toBe(false);

    store.clear();
    vi.stubGlobal("window", { location: { search: "?caddieUi=v1" } });
    expect(getCaddieUiVersion()).toBe("v1");
    expect(store.get(CADDIE_UI_FLAG_KEY)).toBe("v1");

    vi.stubGlobal("window", { location: { search: "?caddieUi=v2" } });
    expect(getCaddieUiVersion()).toBe("v2");
    expect(store.get(CADDIE_UI_FLAG_KEY)).toBe("v2");
  });
});

describe("Pocket Guard — Cấu hình idle lock & giới hạn an toàn", () => {
  let store;

  beforeEach(() => {
    store = new Map();
    vi.stubGlobal("localStorage", {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k)
    });
  });

  afterEach(() => {
    PocketGuard.destroy();
    vi.unstubAllGlobals();
  });

  it("Mặc định 15s và giới hạn cấu hình trong khoảng 10–30s", () => {
    expect(getPocketGuardIdleSeconds()).toBe(POCKET_GUARD_DEFAULT_IDLE_S);
    expect(clampIdleLockSeconds(5)).toBe(10);
    expect(clampIdleLockSeconds(60)).toBe(30);
    expect(clampIdleLockSeconds("abc")).toBe(15);

    setPocketGuardIdleSeconds(22);
    expect(store.get(POCKET_GUARD_IDLE_STORAGE_KEY)).toBe("22");
    expect(getPocketGuardIdleSeconds()).toBe(22);

    setPocketGuardIdleSeconds(3);
    expect(getPocketGuardIdleSeconds()).toBe(10);
  });

  it("Export đủ API vòng đời init / engage / release / touchActivity / destroy", () => {
    expect(typeof PocketGuard.init).toBe("function");
    expect(typeof PocketGuard.engage).toBe("function");
    expect(typeof PocketGuard.release).toBe("function");
    expect(typeof PocketGuard.touchActivity).toBe("function");
    expect(typeof PocketGuard.destroy).toBe("function");
  });
});

describe("Scorecard Grid — Quy chuẩn OUT / IN xếp chồng, cột số thứ tự & đánh dấu XP", () => {
  it("Shotgun xuất phát hố 10 (Sân AB): khối OUT (1..9) -> IN (10..18) -> TOT, giữ 🚩 XP ở hố 10, không hiện tên trong lưới và vẫn chống XSS khi chốt", () => {
    const settings = { formatType: "stroke_net", courseCombo: "AB" };
    const flight = StrokePlayEngine.evaluateSingleFlight(
      {
        id: "fl_grid",
        flightNumber: 1,
        flightName: "Flight 01",
        courseCombo: "AB",
        startHole: 10,
        startHoleExplicit: true,
        players: [
          { id: "p1", name: "Nguyễn <img src=x onerror=alert(1)> An", hdc: 12 },
          { id: "p2", name: "Trần Bình", hdc: 18 }
        ],
        scores: {
          p1: { 1: 4, 2: 5, 10: 4, 11: 3 },
          p2: { 10: 5 }
        }
      },
      settings
    );
    const course = getCourseData("AB");
    const fakeApp = {
      state: { caddieActiveHole: 10 },
      getPendingFlightHoleDraft: () => null,
      isCaddieHoleSoftLocked: () => false
    };

    const html = CaddieUI.buildStrokeScorecardGridHTML(fakeApp, flight, course, { isLocked: false }, settings);

    // Không chứa tên golfer trong lưới khi chưa hoàn thành 18 hố
    expect(html).not.toContain("<img src=x");
    expect(html).not.toContain("Trần Bình");
    expect(html).not.toContain("Nguyễn");

    // Thứ tự chuẩn OUT (1..9) -> IN (10..18) -> TOT không bị xoay dù startHole = 10
    const idxH1 = html.indexOf('data-hole="1"');
    const idxOut = html.indexOf(">OUT<");
    const idxH10 = html.indexOf('data-hole="10"');
    const idxIn = html.indexOf(">IN<");
    const idxTot = html.indexOf(">TOT<");

    expect(idxH1).toBeGreaterThan(-1);
    expect(idxOut).toBeGreaterThan(-1);
    expect(idxH10).toBeGreaterThan(-1);
    expect(idxIn).toBeGreaterThan(-1);
    expect(idxTot).toBeGreaterThan(-1);

    expect(idxOut).toBeLessThan(idxIn);
    expect(idxIn).toBeLessThan(idxTot);
    expect(idxH1).toBeLessThan(idxH10);

    // Chỉ có đúng 1 badge 🚩 XP đánh dấu hố xuất phát (Hố 10)
    const xpMatches = html.match(/🚩 XP/g) || [];
    expect(xpMatches).toHaveLength(1);
    expect(html).toContain("Hố 10");

    // Khi đã xong 18 hố, hộp đối chiếu thẻ giấy phải escape XSS đúng
    const fullScores = {};
    for (let h = 1; h <= 18; h++) fullScores[h] = 4;
    const finishedFlight = StrokePlayEngine.evaluateSingleFlight(
      {
        id: "fl_grid_done",
        flightNumber: 1,
        flightName: "Flight 01",
        courseCombo: "AB",
        startHole: 10,
        startHoleExplicit: true,
        players: [
          { id: "p1", name: "Nguyễn <img src=x onerror=alert(1)> An", hdc: 12 },
          { id: "p2", name: "Trần Bình", hdc: 18 }
        ],
        scores: { p1: fullScores, p2: fullScores }
      },
      settings
    );
    const doneHtml = CaddieUI.buildStrokeScorecardGridHTML(fakeApp, finishedFlight, course, { isLocked: false }, settings);
    expect(doneHtml).not.toContain("<img src=x");
    expect(doneHtml).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });
});

describe("Caddie Actions — Nhập điểm & đổi hố xuất phát kể cả sau khi đã có điểm", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("setGolferHoleStroke ghi nháp thành công và changeCaddieStartHole vẫn cho đổi hố xuất phát khi flight đã có điểm", async () => {
    const settings = { formatType: "stroke_net", courseCombo: "AB" };
    const flight = StrokePlayEngine.evaluateSingleFlight(
      {
        id: "fl_pin_test",
        flightNumber: 1,
        flightName: "Flight 01",
        courseCombo: "AB",
        startHole: 1,
        startHoleExplicit: true,
        players: [
          { id: "p1", name: "Golfer 1", hdc: 12 },
          { id: "p2", name: "Golfer 2", hdc: 15 }
        ],
        scores: { p1: { 1: 4 } }
      },
      settings
    );

    const updateStartSpy = vi.spyOn(DataService, "updateFlightStartHole").mockResolvedValue({});
    const renderSpy = vi.spyOn(CaddieUI, "render").mockImplementation(() => {});
    const toastSpy = vi.fn();

    const mockApp = {
      ...caddieActionsMixin,
      state: {
        currentSlug: "test-slug",
        view: "caddie",
        adminUnlocked: false,
        activeCaddieFlightId: "fl_pin_test",
        caddiePendingDrafts: {},
        caddieSoftUnlockedHoles: {},
        caddieHoleFilter: "all",
        tournament: { settings, flights: [flight] },
        evaluation: { mode: "stroke", evaluatedFlights: [flight] }
      },
      _caddieBatchTimers: {},
      showToast: toastSpy,
      scrollToNextHole: vi.fn()
    };

    // 1. Nhập điểm cho p2 ở hố 1 không lỗi ReferenceError
    mockApp.setGolferHoleStroke("fl_pin_test", 1, "p2", 5, { skipGuards: true });
    expect(mockApp.state.caddiePendingDrafts.fl_pin_test["1"].p2).toBe(5);
    expect(renderSpy).toHaveBeenCalled();

    // Dọn timer batch
    Object.values(mockApp._caddieBatchTimers).forEach((t) => clearTimeout(t));

    // 2. Caddie (không phải admin) vẫn đổi được hố xuất phát dù flight đã có điểm
    await mockApp.changeCaddieStartHole(10);
    expect(updateStartSpy).toHaveBeenCalledWith("fl_pin_test", 10);
    expect(toastSpy).toHaveBeenCalledWith("Đã đặt Hố xuất phát: Hố 10");
  });
});
