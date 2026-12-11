import { describe, it, expect, vi, afterEach } from "vitest";
import { StrokePlayEngine } from "../js/engines/stroke-play-engine.js";
import { MatchPlayEngine } from "../js/engines/match-play-engine.js";
import { getCourseData } from "../js/config/courses.js";
import { createBlankTournament } from "../js/services/data/constants.js";
import { caddieActionsMixin } from "../js/app/caddie-actions.js";
import { CaddieUI } from "../js/ui/caddie-ui.js";
import { findMissingHolesBefore } from "../js/ui/caddie/score-guards.js";
import { buildLandscapeScorecardHTML } from "../js/ui/caddie/landscape-scorecard.js";
import {
  formatHoleOver,
  formatTotalOver,
  normalizeClaimedPlayerIds,
  computeSinglePlayerStats,
  findNextUnscoredHoleForPlayer,
  buildSinglePlayerScorecardHTML,
  buildPlayerPickerHTML
} from "../js/ui/caddie/single-player-entry.js";

function makeFlight({ startHole = 1, scores = {}, players = null } = {}) {
  const settings = { formatType: "stroke_net", courseCombo: "AB", caddieScoringMode: "single_player" };
  return StrokePlayEngine.evaluateSingleFlight(
    {
      id: "fl_sp_1",
      flightNumber: 1,
      flightName: "Flight 01",
      courseCombo: "AB",
      startHole,
      startHoleExplicit: true,
      players: players || [
        { id: "p1", name: "Nguyễn Văn An", hdc: 12 },
        { id: "p2", name: "Trần Thị Bình", hdc: 16 },
        { id: "p3", name: "Lê Quốc Cường", hdc: 18 },
        { id: "p4", name: "Phạm Minh Dũng", hdc: 20 }
      ],
      scores
    },
    settings
  );
}

describe("Thiết lập giải — caddieScoringMode", () => {
  it("Mặc định là 'flight' và hỗ trợ lưu 'single_player'", () => {
    const defT = createBlankTournament({ name: "Giải A" });
    expect(defT.settings.caddieScoringMode).toBe("flight");

    const spT = createBlankTournament({ name: "Giải B", caddieScoringMode: "single_player" });
    expect(spT.settings.caddieScoringMode).toBe("single_player");

    const fallbackT = createBlankTournament({ name: "Giải C", caddieScoringMode: "invalid" });
    expect(fallbackT.settings.caddieScoringMode).toBe("flight");
  });
});

describe("Bỏ khóa mềm Đấu gậy — Giữ nguyên khóa mềm Đấu Đối Kháng & Toast Hoàn tác", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("isCaddieHoleSoftLocked luôn trả false cho Đấu gậy nhưng vẫn trả true cho Đấu Đối Kháng đã có điểm", () => {
    const strokeFlight = makeFlight({
      scores: {
        p1: { 1: 4 },
        p2: { 1: 5 },
        p3: { 1: 4 },
        p4: { 1: 5 }
      }
    });
    const strokeApp = {
      ...caddieActionsMixin,
      state: {
        caddieSoftUnlockedHoles: {},
        caddiePendingDrafts: {},
        tournament: { settings: { formatType: "stroke_net", courseCombo: "AB" }, flights: [strokeFlight] },
        evaluation: { mode: "stroke", evaluatedFlights: [strokeFlight], evaluatedMatches: [] }
      }
    };
    expect(strokeApp.isCaddieHoleSoftLocked("fl_sp_1", 1)).toBe(false);

    // Đấu đối kháng phải giữ nguyên khóa mềm từng hố
    const matchSettings = { formatType: "match_up_cap", courseCombo: "AB", matchHandicapRule: "up_headstart" };
    const rawMatch = {
      id: "d1_m01",
      day: 1,
      matchNumber: 1,
      format: "SM",
      courseCombo: "AB",
      startHole: 1,
      teamAPlayers: [{ name: "A1", hdc: 10 }],
      teamBPlayers: [{ name: "B1", hdc: 10 }],
      startingUp: 0,
      holes: { 1: "TIGER" }
    };
    const evalMatch = MatchPlayEngine.evaluateTournament({ settings: matchSettings, matches: [rawMatch] }).evaluatedMatches[0];
    const matchApp = {
      ...caddieActionsMixin,
      state: {
        caddieSoftUnlockedHoles: {},
        tournament: { settings: matchSettings, matches: [rawMatch] },
        evaluation: { mode: "match", evaluatedMatches: [evalMatch], evaluatedFlights: [] }
      }
    };
    expect(matchApp.isCaddieHoleSoftLocked("d1_m01", 1)).toBe(true);
    expect(matchApp.isCaddieHoleSoftLocked("d1_m01", 2)).toBe(false);
  });

  it("Ghi đè điểm cũ bật Toast có nút ↩ Hoàn tác và bấm Hoàn tác trả về số gậy cũ", () => {
    vi.spyOn(CaddieUI, "render").mockImplementation(() => {});
    const toastSpy = vi.fn();
    const flight = makeFlight({ scores: { p1: { 5: 4 } } });
    const mockApp = {
      ...caddieActionsMixin,
      state: {
        currentSlug: "test-undo",
        view: "caddie",
        activeCaddieFlightId: "fl_sp_1",
        caddiePendingDrafts: {},
        caddieSoftUnlockedHoles: {},
        caddieActiveHole: 5,
        caddieActivePlayerId: "p1",
        caddieClaimedPlayerIds: ["p1"],
        tournament: {
          settings: { formatType: "stroke_net", courseCombo: "AB", caddieScoringMode: "single_player" },
          flights: [flight]
        },
        evaluation: { mode: "stroke", evaluatedFlights: [flight] }
      },
      _caddieBatchTimers: {},
      showToast: toastSpy,
      flushFlightHoleDraft: vi.fn().mockResolvedValue(true)
    };

    // Ghi đè Hố 5 từ 4 -> 5
    mockApp.setGolferHoleStroke("fl_sp_1", 5, "p1", 5, { skipGuards: true });
    expect(mockApp.state.caddiePendingDrafts.fl_sp_1["5"].p1).toBe(5);
    expect(toastSpy).toHaveBeenCalledTimes(1);
    const [msg, opts] = toastSpy.mock.calls[0];
    expect(msg).toContain("Hố 5");
    expect(msg).toContain("4 → 5");
    expect(opts.actionLabel).toContain("Hoàn tác");
    expect(typeof opts.onAction).toBe("function");

    // Bấm Hoàn tác -> trả về 4
    opts.onAction();
    expect(mockApp.state.caddiePendingDrafts.fl_sp_1["5"].p1).toBe(4);
    Object.values(mockApp._caddieBatchTimers).forEach((t) => clearTimeout(t));
  });
});

describe("Chế độ Nhập riêng từng Golfer (1–2 người, 2 khối OUT/IN Gross+Over)", () => {
  it("normalizeClaimedPlayerIds lọc ID hợp lệ và giới hạn tối đa 2 người", () => {
    const flight = makeFlight();
    expect(normalizeClaimedPlayerIds(flight, ["p1", "p2", "p3", "ghost", "p1"])).toEqual(["p1", "p2"]);
    expect(normalizeClaimedPlayerIds(flight, ["ghost"])).toEqual([]);
  });

  it("computeSinglePlayerStats tính đúng OUT/IN/TOT Gross & Over gồm cả điểm nháp chưa flush", () => {
    const course = getCourseData("AB");
    const flight = makeFlight({
      scores: {
        p1: { 1: 4, 2: 5, 10: 3 } // H1 Par4 (0), H2 Par4 (+1), H10 Par4 (-1)
      }
    });
    const fakeApp = {
      getPendingFlightHoleDraft: (fid, hNum) => (hNum === 3 ? { p1: 5 } : null) // H3 Par3 (+2)
    };

    const st = computeSinglePlayerStats(fakeApp, flight, flight.players[0], course);
    expect(st.front.played).toBe(3);
    expect(st.front.gross).toBe(14);
    expect(st.front.over).toBe(14 - (course.holeMap.get(1).par + course.holeMap.get(2).par + course.holeMap.get(3).par));
    expect(st.back.played).toBe(1);
    expect(st.back.gross).toBe(3);
    expect(st.total.played).toBe(4);
    expect(st.total.gross).toBe(17);
    expect(st.total.isFinished).toBe(false);
    expect(formatHoleOver(4, 4)).toBe("E");
    expect(formatHoleOver(3, 4)).toBe("-1");
    expect(formatHoleOver(6, 4)).toBe("+2");
    expect(formatTotalOver(0, 5)).toBe("E");
  });

  it("findNextUnscoredHoleForPlayer đi vòng Shotgun theo đúng golfer mình, không bị kẹt bởi golfer khác", () => {
    const flight = makeFlight({
      startHole: 12,
      scores: {
        p1: { 12: 4, 13: 5, 14: 4, 15: 4, 16: 4, 17: 4, 18: 4 },
        p2: {} // Golfer 2 của caddie khác chưa nhập gì
      }
    });
    const fakeApp = { getPendingFlightHoleDraft: () => null };
    // p1 đã nhập 12..18 -> hố kế tiếp của p1 phải vòng sang Hố 1!
    expect(findNextUnscoredHoleForPlayer(fakeApp, flight, flight.players[0], 18)).toBe(1);
    // p2 chưa nhập gì -> bắt đầu tại hố xuất phát 12
    expect(findNextUnscoredHoleForPlayer(fakeApp, flight, flight.players[1])).toBe(12);
  });

  it("Thẻ 2 khối OUT/IN cố định thứ tự 1..9 và 10..18 (không đẩy XP lên đầu), hiện cả Gross & Over", () => {
    const course = getCourseData("AB");
    const flight = makeFlight({
      startHole: 12,
      scores: {
        p1: { 1: 4, 12: 5 }
      }
    });
    const fakeApp = {
      state: { caddieActiveHole: 12, caddieStartHolePickerOpen: false },
      getPendingFlightHoleDraft: () => null
    };
    const html = buildSinglePlayerScorecardHTML(
      fakeApp,
      flight,
      flight.players[0],
      0,
      course,
      12,
      { isLocked: false },
      { formatType: "stroke_net" }
    );

    const idxOutBlock = html.indexOf("caddie-sp-grid-out");
    const idxInBlock = html.indexOf("caddie-sp-grid-in");
    const idxH1 = html.indexOf('data-hole="1"');
    const idxH9 = html.indexOf('data-hole="9"');
    const idxOut = html.indexOf(">OUT<");
    const idxH10 = html.indexOf('data-hole="10"');
    const idxH12 = html.indexOf('data-hole="12"');
    const idxH18 = html.indexOf('data-hole="18"');
    const idxIn = html.indexOf(">IN<");
    const idxTot = html.indexOf(">TOT<");

    expect(idxOutBlock).toBeGreaterThan(-1);
    expect(idxInBlock).toBeGreaterThan(idxOutBlock);
    expect(idxOut).toBeLessThan(idxIn);
    expect(idxIn).toBeLessThan(idxTot);
    expect(idxH1).toBeGreaterThan(idxOutBlock);
    expect(idxH1).toBeLessThan(idxH9);
    expect(idxH9).toBeLessThan(idxInBlock);
    expect(idxH10).toBeGreaterThan(idxInBlock);
    expect(idxH10).toBeLessThan(idxH12);
    expect(idxH12).toBeLessThan(idxH18);

    // Có dấu 🚩XP và nút chọn Hố xuất phát 12
    expect(html).toContain("🚩XP");
    expect(html).toContain("🚩 XP Hố 12");
    // Có hiển thị hàng ±Par (Over)
    expect(html).toContain("±Par");
    expect(html).toContain("caddie-sp-grid-out");
    expect(html).toContain("caddie-sp-grid-in");
  });

  it("buildPlayerPickerHTML hiện tiến độ từng golfer và chống XSS", () => {
    const course = getCourseData("AB");
    const flight = makeFlight({
      players: [
        { id: "p1", name: "An <img src=x onerror=alert(1)>", hdc: 10 },
        { id: "p2", name: "Bình", hdc: 15 }
      ],
      scores: { p2: { 1: 4, 2: 4 } }
    });
    const fakeApp = { state: { caddieClaimedPlayerIds: [] }, getPendingFlightHoleDraft: () => null };
    const html = buildPlayerPickerHTML(fakeApp, flight, ["p1"], course);

    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).toContain("Đã nhập 2/18");
    expect(html).toContain("Chưa nhập điểm");
  });

  it("onSinglePlayerStrokeCommitted: nhập mới tự nhảy hố trống kế tiếp; sửa điểm cũ giữ nguyên hố", () => {
    const flight = makeFlight({
      startHole: 1,
      scores: { p1: { 1: 4, 2: 5 } }
    });
    const mockApp = {
      state: {
        caddieActiveHole: 3,
        caddieTenPlusOpen: true,
        caddiePendingDrafts: { fl_sp_1: { "3": { p1: 4 } } }
      },
      getPendingFlightHoleDraft: (fid, h) => mockApp.state.caddiePendingDrafts[fid]?.[String(h)] || null
    };

    // Nhập MỚI hố 3 (prevVal = null) -> tự nhảy sang hố 4
    CaddieUI.onSinglePlayerStrokeCommitted(mockApp, flight, 3, "p1", 4, { prevVal: null });
    expect(mockApp.state.caddieActiveHole).toBe(4);
    expect(mockApp.state.caddieTenPlusOpen).toBe(false);

    // SỬA điểm cũ hố 2 (prevVal = 5 -> 4) -> GIỮ NGUYÊN ở hố 2 để tránh chạm nhầm hố 3
    mockApp.state.caddieActiveHole = 2;
    CaddieUI.onSinglePlayerStrokeCommitted(mockApp, flight, 2, "p1", 4, { prevVal: 5 });
    expect(mockApp.state.caddieActiveHole).toBe(2);
  });

  it("findMissingHolesBefore với playerIdFilter chỉ kiểm tra sót hố của golfer được chọn", () => {
    const flight = makeFlight({
      startHole: 1,
      scores: {
        p1: { 1: 4, 2: 4, 3: 4 },
        p2: { 1: 5 } // p2 thiếu hố 2
      }
    });
    expect(findMissingHolesBefore(flight, 3, null, ["p1"])).toEqual([]);
    expect(findMissingHolesBefore(flight, 3, null, ["p2"])).toEqual([{ hole: 2, missingPlayerIds: ["p2"] }]);
  });

  it("Landscape Scorecard ở chế độ single_player chỉ hiển thị golfer đang phụ trách kèm hàng Over (±P)", () => {
    const course = getCourseData("AB");
    const flight = makeFlight({
      scores: { p1: { 1: 4, 2: 5 }, p2: { 1: 6 } }
    });
    const fakeApp = {
      state: { caddieActiveHole: 2, caddieClaimedPlayerIds: ["p1"] },
      getPendingFlightHoleDraft: () => null
    };
    const html = buildLandscapeScorecardHTML(fakeApp, flight, course, {
      formatType: "stroke_net",
      caddieScoringMode: "single_player"
    });
    expect(html).toContain('data-player-id="p1"');
    expect(html).not.toContain('data-player-id="p2"');
    expect(html).toContain("±P");
  });
});
