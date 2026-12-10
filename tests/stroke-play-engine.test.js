import { describe, it, expect } from "vitest";
import { getCourseData } from "../js/config/courses.js";
import {
  StrokePlayEngine,
  AUTO_SYS36_HDC_SENTINEL,
  isAutoSys36Hdc,
  isStrokePlayFormat,
  getDefaultDivisions
} from "../js/engines/stroke-play-engine.js";

function makeEvenParScores(comboId = "AB", overrides = {}) {
  const course = getCourseData(comboId);
  const scores = {};
  for (const h of course.holes) {
    scores[String(h.holeNumber)] = overrides[h.holeNumber] ?? h.par;
  }
  return scores;
}

function makeFlightMeta(overrides = {}) {
  const comboId = overrides.courseCombo || "AB";
  const course = getCourseData(comboId);
  return {
    id: "fl_1",
    flightNumber: 1,
    flightCode: "#01",
    flightName: "Flight 01",
    teeTime: "07:00",
    startHole: course.defaultStartHole,
    hasKnownStartHole: true,
    playingOrder: course.holeNumbers,
    courseCombo: comboId,
    ...overrides
  };
}

describe("stroke-play-engine.js — Tính điểm Đấu gậy (Net, Sys36, Stableford)", () => {
  it("nhận diện đúng thể thức đấu gậy và giá trị HDC System 36 tự động", () => {
    expect(isStrokePlayFormat("stroke_net")).toBe(true);
    expect(isStrokePlayFormat("stroke_sys36")).toBe(true);
    expect(isStrokePlayFormat("stroke_stableford")).toBe(true);
    expect(isStrokePlayFormat("match_up_cap")).toBe(false);

    expect(isAutoSys36Hdc(null)).toBe(true);
    expect(isAutoSys36Hdc("")).toBe(true);
    expect(isAutoSys36Hdc("SYS36")).toBe(true);
    expect(isAutoSys36Hdc(AUTO_SYS36_HDC_SENTINEL)).toBe(true);
    expect(isAutoSys36Hdc(0)).toBe(false);
    expect(isAutoSys36Hdc(12)).toBe(false);
  });

  it("phân bổ đúng gậy chấp theo Stroke Index (HDC = 0, 10, 18, 22, 36 và Plus HDC -2)", () => {
    expect(StrokePlayEngine.getHandicapStrokesOnHole(0, 1)).toBe(0);

    // HDC 10 -> SI 1..10 nhận 1 gậy, SI 11..18 nhận 0 gậy
    expect(StrokePlayEngine.getHandicapStrokesOnHole(10, 1)).toBe(1);
    expect(StrokePlayEngine.getHandicapStrokesOnHole(10, 10)).toBe(1);
    expect(StrokePlayEngine.getHandicapStrokesOnHole(10, 11)).toBe(0);

    // HDC 18 -> mọi hố nhận 1 gậy
    expect(StrokePlayEngine.getHandicapStrokesOnHole(18, 1)).toBe(1);
    expect(StrokePlayEngine.getHandicapStrokesOnHole(18, 18)).toBe(1);

    // HDC 22 -> SI 1..4 nhận 2 gậy, SI 5..18 nhận 1 gậy
    expect(StrokePlayEngine.getHandicapStrokesOnHole(22, 4)).toBe(2);
    expect(StrokePlayEngine.getHandicapStrokesOnHole(22, 5)).toBe(1);

    // HDC 36 -> mọi hố nhận 2 gậy
    expect(StrokePlayEngine.getHandicapStrokesOnHole(36, 18)).toBe(2);

    // Plus HDC -2 -> 2 hố dễ nhất (SI 17, 18) trả lại 1 gậy (-1), các hố khác bằng 0 về mặt toán học
    expect(StrokePlayEngine.getHandicapStrokesOnHole(-2, 16) === 0).toBe(true);
    expect(StrokePlayEngine.getHandicapStrokesOnHole(-2, 17)).toBe(-1);
    expect(StrokePlayEngine.getHandicapStrokesOnHole(-2, 18)).toBe(-1);
  });

  it.fails("BUG phát hiện: getHandicapStrokesOnHole trả về -0 (Object.is) thay vì +0 cho Plus HDC ở hố 0 gậy", () => {
    expect(StrokePlayEngine.getHandicapStrokesOnHole(-2, 16)).toBe(0);
  });

  it("áp dụng đúng trần điểm tối đa (none, double_par, net_double_bogey)", () => {
    expect(StrokePlayEngine.applyMaxScoreCap(11, 4, 1, "none")).toEqual({
      rawGross: 11,
      adjustedGross: 11,
      isCapped: false,
      capLimit: null
    });

    // Double Par: Par 4 tối đa 8, Par 3 tối đa 6
    expect(StrokePlayEngine.applyMaxScoreCap(10, 4, 1, "double_par")).toEqual({
      rawGross: 10,
      adjustedGross: 8,
      isCapped: true,
      capLimit: 8
    });
    expect(StrokePlayEngine.applyMaxScoreCap(6, 3, 0, "double_par").isCapped).toBe(false);

    // Net Double Bogey: Par 4 + 2 + 1 gậy chấp = 7
    expect(StrokePlayEngine.applyMaxScoreCap(9, 4, 1, "net_double_bogey")).toEqual({
      rawGross: 9,
      adjustedGross: 7,
      isCapped: true,
      capLimit: 7
    });
  });

  it("tính đúng điểm quy đổi System 36 và Stableford", () => {
    // System 36: Par trở xuống = 2đ, Bogey = 1đ, Double trở lên = 0đ
    expect(StrokePlayEngine.calcSystem36Points(3, 4)).toBe(2);
    expect(StrokePlayEngine.calcSystem36Points(4, 4)).toBe(2);
    expect(StrokePlayEngine.calcSystem36Points(5, 4)).toBe(1);
    expect(StrokePlayEngine.calcSystem36Points(6, 4)).toBe(0);

    // Stableford (Par 4, được chấp 1 gậy):
    // Gross 5 -> Net 4 (Par) = 2đ; Gross 4 -> Net 3 (Birdie) = 3đ; Gross 3 -> Net 2 (Eagle) = 4đ
    expect(StrokePlayEngine.calcStablefordPoints(5, 4, 1)).toBe(2);
    expect(StrokePlayEngine.calcStablefordPoints(4, 4, 1)).toBe(3);
    expect(StrokePlayEngine.calcStablefordPoints(3, 4, 1)).toBe(4);
    expect(StrokePlayEngine.calcStablefordPoints(7, 4, 1)).toBe(0);
  });

  it("tính chính xác Gross, Adjusted Gross, Net và Cắt âm (negCutLimit) cho Golfer hoàn thành 18 hố", () => {
    const divisions = getDefaultDivisions(); // Bảng A: 0-15, negCutLimit -3 (Net tối thiểu 69)
    const scores = makeEvenParScores("AB", { 1: 10 }); // Hố 1 Par 4 đánh 10 (vượt Double Par 8)
    // Raw gross = 72 + 6 = 78; Adjusted gross (double_par) = 72 + 4 = 76; HDC = 10 -> rawNet = 66 < 69 -> bị cắt âm về 69
    const ev = StrokePlayEngine.evaluateGolfer(
      { id: "p1", name: "Nguyen Van A", hdc: 10 },
      scores,
      makeFlightMeta(),
      { formatType: "stroke_net", courseCombo: "AB", maxScoreCap: "double_par" },
      divisions
    );

    expect(ev.played).toBe(18);
    expect(ev.isFinished).toBe(true);
    expect(ev.rawGrossTotal).toBe(78);
    expect(ev.adjustedGrossTotal).toBe(76);
    expect(ev.cappedHolesCount).toBe(1);
    expect(ev.rawNet).toBe(66);
    expect(ev.isNetCut).toBe(true);
    expect(ev.netCutMinAllowed).toBe(69);
    expect(ev.officialNet).toBe(69);
    expect(ev.officialNetToPar).toBe(-3);
    expect(ev.divisionId).toBe("div_a");
  });

  it("xử lý đúng hố chưa nhập (upcoming & live giữa vòng)", () => {
    const divisions = getDefaultDivisions();
    const upcoming = StrokePlayEngine.evaluateGolfer(
      { id: "p_up", name: "Chua Danh", hdc: 18 },
      {},
      makeFlightMeta({ teeTime: "08:30" }),
      { formatType: "stroke_net", courseCombo: "AB" },
      divisions
    );
    expect(upcoming.state).toBe("upcoming");
    expect(upcoming.played).toBe(0);
    expect(upcoming.rawGrossTotal).toBeNull();
    expect(upcoming.officialNet).toBeNull();
    expect(upcoming.thruLabel).toBe("Tee 08:30");

    // Đánh 2 hố trên sân AB (Hố 1 Par 4 SI 13, Hố 6 Par 4 SI 1) với HDC 10:
    // Hố 1: 0 gậy chấp, đánh 5 -> net 5 (+1); Hố 6: 1 gậy chấp, đánh 4 -> net 3 (-1) => Live Net = E (0)
    const live = StrokePlayEngine.evaluateGolfer(
      { id: "p_live", name: "Dang Danh", hdc: 10 },
      { 1: 5, 6: 4 },
      makeFlightMeta(),
      { formatType: "stroke_net", courseCombo: "AB" },
      divisions
    );
    expect(live.state).toBe("live");
    expect(live.played).toBe(2);
    expect(live.remaining).toBe(16);
    expect(live.thruLabel).toBe("Thru 2");
    expect(live.rawGrossTotal).toBe(9);
    expect(live.officialNet).toBe(8);
    expect(live.officialNetToPar).toBe(0);
    expect(live.netToParText).toBe("E");
  });

  it("tự tính HDC System 36 và phân bảng khi golfer để trống HDC", () => {
    const divisions = getDefaultDivisions();
    // Đánh bogey cả 18 hố -> 18 điểm Sys36 -> sys36Hdc = 36 - 18 = 18 -> tự xếp Bảng B (16..24)
    const course = getCourseData("AB");
    const bogeyScores = {};
    for (const h of course.holes) bogeyScores[String(h.holeNumber)] = h.par + 1;

    const ev = StrokePlayEngine.evaluateGolfer(
      { id: "p_s36", name: "Khach Moi", hdc: AUTO_SYS36_HDC_SENTINEL },
      bogeyScores,
      makeFlightMeta(),
      { formatType: "stroke_sys36", courseCombo: "AB" },
      divisions
    );
    expect(ev.sys36PointsTotal).toBe(18);
    expect(ev.sys36Hdc).toBe(18);
    expect(ev.divisionId).toBe("div_b");
    expect(ev.rawGrossTotal).toBe(90);
    expect(ev.officialNet).toBe(72);
    expect(ev.officialNetToPar).toBe(0);
  });

  it("xếp hạng đồng điểm ưu tiên HDC thấp hơn và countback 9-6-3-1 (kể cả khi xuất phát Shotgun)", () => {
    const divisions = getDefaultDivisions();
    const settingsNoHdcPref = {
      formatType: "stroke_net",
      courseCombo: "AB",
      countbackRule: "9_6_3_1",
      countbackShotgunMode: "course_card",
      preferLowerHdcOnTie: false
    };

    // Cả 2 cùng HDC 10, tổng Gross 72 (Net 62 -> không bật negCutLimit bằng cách truyền negCutLimit: null)
    const noCutDivs = [{ id: "div_a", name: "A", minHdc: 0, maxHdc: 36, negCutLimit: null }];
    // Golfer A: 9 hố đầu -1 (hố 1 birdie), 9 hố sau +1 (hố 18 bogey) -> 9 hố sau = +1
    const scoresA = makeEvenParScores("AB", { 1: 3, 18: 6 });
    // Golfer B: 9 hố đầu +1 (hố 1 bogey), 9 hố sau -1 (hố 18 birdie) -> 9 hố sau = -1 (thắng countback!)
    const scoresB = makeEvenParScores("AB", { 1: 5, 18: 4 });

    const gA = StrokePlayEngine.evaluateGolfer({ id: "a", name: "Golfer A", hdc: 10 }, scoresA, makeFlightMeta(), settingsNoHdcPref, noCutDivs);
    const gB = StrokePlayEngine.evaluateGolfer({ id: "b", name: "Golfer B", hdc: 10 }, scoresB, makeFlightMeta(), settingsNoHdcPref, noCutDivs);

    const rankedCountback = StrokePlayEngine.rankGolfers([gA, gB], "net", settingsNoHdcPref);
    expect(rankedCountback[0].id).toBe("b");
    expect(rankedCountback[0].rank).toBe(1);
    expect(rankedCountback[1].rank).toBe(2);

    // Khi bật preferLowerHdcOnTie = true: cùng Net nhưng HDC 8 thắng HDC 12 dù countback kém hơn
    const settingsHdcPref = { ...settingsNoHdcPref, preferLowerHdcOnTie: true };
    const lowHdcScores = makeEvenParScores("AB", { 18: 6 }); // Gross 73, HDC 1 -> Net 72 (E)
    const highHdcScores = makeEvenParScores("AB", { 1: 6, 2: 6, 3: 4, 4: 6, 5: 5 }); // Gross 77, HDC 5 -> Net 72 (E)
    const gLow = StrokePlayEngine.evaluateGolfer({ id: "low", name: "Low HDC", hdc: 1 }, lowHdcScores, makeFlightMeta(), settingsHdcPref, noCutDivs);
    const gHigh = StrokePlayEngine.evaluateGolfer({ id: "high", name: "High HDC", hdc: 5 }, highHdcScores, makeFlightMeta(), settingsHdcPref, noCutDivs);

    const rankedHdc = StrokePlayEngine.rankGolfers([gHigh, gLow], "net", settingsHdcPref);
    expect(rankedHdc[0].id).toBe("low");

    // Khi bằng Net sau cắt âm và tắt preferLowerHdcOnTie: countback mặc định theo Gross 9 hố sau (37 thắng 39 dù Net 9 hố sau là 31 vs 30)
    const cutDivs = [{ id: "div_a", name: "A", minHdc: 0, maxHdc: 20, negCutLimit: -2 }];
    const bcSettings = { ...settingsNoHdcPref, courseCombo: "BC" };
    // Golfer 1: HDC 18, OUT 43 (+7), IN 39 (+3) -> Gross 82, Raw Net 64 -> Cắt âm chốt Net 70 (-2), Net IN = 30
    const scoresG1 = makeEvenParScores("BC", { 11: 5, 14: 5, 15: 5, 16: 5, 17: 5, 18: 6, 19: 5, 21: 4, 23: 5, 25: 5, 27: 5 });
    // Golfer 2: HDC 12, OUT 42 (+6), IN 37 (+1) -> Gross 79, Raw Net 67 -> Cắt âm chốt Net 70 (-2), Net IN = 31
    const scoresG2 = makeEvenParScores("BC", { 11: 6, 13: 6, 17: 6, 18: 6, 22: 4, 25: 3, 26: 4 });
    const g1 = StrokePlayEngine.evaluateGolfer({ id: "g1", name: "Golfer 39", hdc: 18 }, scoresG1, makeFlightMeta({ courseCombo: "BC", startHole: 10 }), bcSettings, cutDivs);
    const g2 = StrokePlayEngine.evaluateGolfer({ id: "g2", name: "Golfer 37", hdc: 12 }, scoresG2, makeFlightMeta({ courseCombo: "BC", startHole: 11 }), bcSettings, cutDivs);
    expect(g1.officialNet).toBe(70);
    expect(g2.officialNet).toBe(70);
    const rankedGrossCb = StrokePlayEngine.rankGolfers([g1, g2], "net", bcSettings);
    expect(rankedGrossCb[0].id).toBe("g2");
    expect(rankedGrossCb[1].id).toBe("g1");
  });

  it("đánh giá Flight xuất phát Shotgun trên sân BC và chống trùng giải thưởng toàn giải", () => {
    const bcCourse = getCourseData("BC");
    const evenBC = makeEvenParScores("BC");
    const underBC = makeEvenParScores("BC", { 10: 3, 11: 3 }); // Gross 70 (-2)

    const tournament = {
      settings: {
        formatType: "stroke_net",
        courseCombo: "BC",
        activeCourseCombos: ["BC"],
        divisions: [{ id: "div_a", name: "A", minHdc: 0, maxHdc: 36, negCutLimit: null }],
        prizeConfig: { enableBestGross: true, enableBestNet: true, divisionPrizesCount: 2 }
      },
      flights: [
        {
          id: "fl_bc_1",
          flightNumber: 1,
          flightName: "Flight BC-01",
          courseCombo: "BC",
          startHole: 15,
          startHoleExplicit: true,
          players: [
            { id: "p1", name: "Best Gross Winner", hdc: 2 },
            { id: "p2", name: "Best Net Winner", hdc: 15 },
            { id: "p3", name: "Div A First", hdc: 10 }
          ],
          scores: {
            p1: underBC, // Gross 70, Net 68 -> ăn Best Gross
            p2: evenBC,  // Gross 72, Net 57 -> ăn Best Net
            p3: evenBC   // Gross 72, Net 62 -> ăn Nhất Bảng A (không trùng giải)
          }
        }
      ]
    };

    const ev = StrokePlayEngine.evaluateTournament(tournament);
    expect(ev.evaluatedFlights[0].stats.startHole).toBe(15);
    expect(ev.evaluatedFlights[0].stats.order[0]).toBe(15);
    expect(ev.evaluatedFlights[0].stats.order[17]).toBe(14);
    expect(ev.evaluatedFlights[0].stats.courseData.id).toBe(bcCourse.id);

    expect(ev.prizeByGolferId.get("p1")?.code).toBe("BEST_GROSS");
    expect(ev.prizeByGolferId.get("p2")?.code).toBe("BEST_NET");
    expect(ev.prizeByGolferId.get("p3")?.code).toBe("DIV_div_a_1");
  });

  it("giải Best Net không áp dụng cắt âm; cắt âm chỉ áp dụng tại các bảng cá nhân", () => {
    const tournament = {
      settings: {
        formatType: "stroke_net",
        courseCombo: "BC",
        activeCourseCombos: ["BC"],
        divisions: [
          { id: "div_a", name: "A", minHdc: 0, maxHdc: 14, negCutLimit: -2 }, // Net tối thiểu bảng A: 70
          { id: "div_b", name: "B", minHdc: 15, maxHdc: 20, negCutLimit: -4 } // Net tối thiểu bảng B: 68
        ],
        prizeConfig: { enableBestGross: true, enableBestNet: true, divisionPrizesCount: 3 }
      },
      flights: [
        {
          id: "fl_1",
          flightNumber: 1,
          flightName: "Flight 01",
          courseCombo: "BC",
          startHole: 10,
          players: [
            { id: "bg", name: "Best Gross", hdc: 2, divisionId: "div_a" },
            { id: "p_a", name: "Golfer Bảng A", hdc: 14, divisionId: "div_a" }, // Gross 80 -> Raw Net 66 (-6), Cut -2 => 70
            { id: "p_b", name: "Golfer Bảng B", hdc: 18, divisionId: "div_b" }  // Gross 86 -> Raw Net 68 (-4), Cut -4 => 68
          ],
          scores: {
            bg: makeEvenParScores("BC", { 10: 3 }), // Gross 71, Net 69
            // BC: H11(4), H12(3), H13(5), H14(4) -> +8 => Gross 80, HDC 14 => Raw Net 66, Cut -2 => 70
            p_a: makeEvenParScores("BC", { 11: 6, 12: 5, 13: 7, 14: 6 }),
            // BC: H11..H17 (+2 mỗi hố = +14) => Gross 86, HDC 18 => Raw Net 68, Cut -4 => 68
            p_b: makeEvenParScores("BC", { 11: 6, 12: 5, 13: 7, 14: 6, 15: 6, 16: 5, 17: 6 })
          }
        }
      ]
    };

    const ev = StrokePlayEngine.evaluateTournament(tournament);
    // Ở giải Best Net (không cắt âm): p_a (Raw Net 66) xếp trên p_b (Raw Net 68) và ăn BEST NET
    expect(ev.netLeaderboard[0].id).toBe("p_a");
    expect(ev.netLeaderboard[0].rawNet).toBe(66);
    expect(ev.prizeByGolferId.get("p_a")?.code).toBe("BEST_NET");

    // Ở bảng cá nhân Bảng A: p_a vẫn bị cắt âm -2 chốt Net 70
    const pAInDiv = ev.divisionLeaderboards.div_a.find((g) => g.id === "p_a");
    expect(pAInDiv.officialNet).toBe(70);
    expect(pAInDiv.isNetCut).toBe(true);
  });
});
