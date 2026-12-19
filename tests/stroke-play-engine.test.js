import { describe, it, expect } from "vitest";
import {
  getCourseData,
  getCourseHoleNumbersWithPrimaryNine,
  getSharedNineCode
} from "../js/config/courses.js";
import {
  StrokePlayEngine,
  MAX_SCORE_CAP_OPTIONS,
  AUTO_SYS36_HDC_SENTINEL,
  COUNTBACK_SHOTGUN_OPTIONS,
  NO_DIVISION_ID,
  isAutoSys36Hdc,
  isStrokePlayFormat,
  getDefaultDivisions
} from "../js/engines/stroke-play-engine.js";
import { buildOfficialExportModel, buildTieBreakExplanation } from "../js/services/export/official-model.js";
import { createBlankTournament, DataService } from "../js/services/data-service.js";
import { adminActionsMixin } from "../js/app/admin-actions.js";
import { buildHtmlResultReport } from "../js/services/export/html-report.js";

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

  it("áp dụng đúng trần điểm tối đa (none, double_par, quadruple_bogey, net_double_bogey)", () => {
    const capOptionIds = MAX_SCORE_CAP_OPTIONS.map((o) => o.id);
    expect(capOptionIds).toContain("peoria_nsi");
    expect(capOptionIds).toContain("triple_bogey");
    expect(capOptionIds).toContain("quadruple_bogey");
    const nsiOpt = MAX_SCORE_CAP_OPTIONS.find((o) => o.id === "peoria_nsi");
    expect(nsiOpt?.label).toMatch(/Peoria chuẩn NSI/i);
    expect(StrokePlayEngine.applyMaxScoreCap(7, 3, 0, "peoria_nsi")).toEqual({
      rawGross: 7,
      adjustedGross: 6,
      isCapped: true,
      capLimit: 6
    });
    expect(StrokePlayEngine.applyMaxScoreCap(8, 4, 0, "peoria_nsi")).toEqual({
      rawGross: 8,
      adjustedGross: 7,
      isCapped: true,
      capLimit: 7
    });
    expect(StrokePlayEngine.applyMaxScoreCap(9, 5, 0, "peoria_nsi")).toEqual({
      rawGross: 9,
      adjustedGross: 9,
      isCapped: false,
      capLimit: 9
    });
    expect(StrokePlayEngine.applyMaxScoreCap(10, 5, 0, "peoria_nsi")).toEqual({
      rawGross: 10,
      adjustedGross: 9,
      isCapped: true,
      capLimit: 9
    });
    const tripleOpt = MAX_SCORE_CAP_OPTIONS.find((o) => o.id === "triple_bogey");
    expect(tripleOpt?.label).toMatch(/Triple Bogey/i);
    const quadOpt = MAX_SCORE_CAP_OPTIONS.find((o) => o.id === "quadruple_bogey");
    expect(quadOpt?.label).toMatch(/Quadruple Bogey/i);

    expect(StrokePlayEngine.applyMaxScoreCap(8, 4, 0, "triple_bogey")).toEqual({
      rawGross: 8,
      adjustedGross: 7,
      isCapped: true,
      capLimit: 7
    });
    expect(StrokePlayEngine.applyMaxScoreCap(6, 3, 0, "triple_bogey").isCapped).toBe(false);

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

    // Quadruple Bogey (+4): Par 3 tối đa 7, Par 4 tối đa 8, Par 5 tối đa 9 (không phụ thuộc SI/gậy chấp)
    expect(StrokePlayEngine.applyMaxScoreCap(7, 3, 0, "quadruple_bogey")).toEqual({
      rawGross: 7,
      adjustedGross: 7,
      isCapped: false,
      capLimit: 7
    });
    expect(StrokePlayEngine.applyMaxScoreCap(9, 3, 2, "quadruple_bogey")).toEqual({
      rawGross: 9,
      adjustedGross: 7,
      isCapped: true,
      capLimit: 7
    });
    expect(StrokePlayEngine.applyMaxScoreCap(8, 4, 1, "quadruple_bogey")).toEqual({
      rawGross: 8,
      adjustedGross: 8,
      isCapped: false,
      capLimit: 8
    });
    expect(StrokePlayEngine.applyMaxScoreCap(11, 4, 1, "quadruple_bogey")).toEqual({
      rawGross: 11,
      adjustedGross: 8,
      isCapped: true,
      capLimit: 8
    });
    expect(StrokePlayEngine.applyMaxScoreCap(9, 5, 0, "quadruple_bogey")).toEqual({
      rawGross: 9,
      adjustedGross: 9,
      isCapped: false,
      capLimit: 9
    });
    expect(StrokePlayEngine.applyMaxScoreCap(12, 5, 2, "quadruple_bogey")).toEqual({
      rawGross: 12,
      adjustedGross: 9,
      isCapped: true,
      capLimit: 9
    });

    // Net Double Bogey: Par 4 + 2 + 1 gậy chấp = 7
    expect(StrokePlayEngine.applyMaxScoreCap(9, 4, 1, "net_double_bogey")).toEqual({
      rawGross: 9,
      adjustedGross: 7,
      isCapped: true,
      capLimit: 7
    });
  });

  it("evaluateGolfer áp dụng đúng trần Quadruple Bogey (+4) trên các hố Par 3, Par 4, Par 5", () => {
    const course = getCourseData("AB");
    const par3Hole = course.holes.find((h) => h.par === 3);
    const par4Hole = course.holes.find((h) => h.par === 4);
    const par5Hole = course.holes.find((h) => h.par === 5);

    // Đánh vượt +4 trên 3 hố (Par 3 đánh 10 -> 7; Par 4 đánh 11 -> 8; Par 5 đánh 12 -> 9), các hố còn lại Even Par
    const scores = makeEvenParScores("AB", {
      [par3Hole.holeNumber]: 10,
      [par4Hole.holeNumber]: 11,
      [par5Hole.holeNumber]: 12
    });
    const noCutDivs = [{ id: "div_a", name: "A", minHdc: 0, maxHdc: 36, negCutLimit: null }];
    const ev = StrokePlayEngine.evaluateGolfer(
      { id: "p_quad", name: "Quad Bogey Golfer", hdc: 10 },
      scores,
      makeFlightMeta({ courseCombo: "AB" }),
      { formatType: "stroke_net", courseCombo: "AB", maxScoreCap: "quadruple_bogey" },
      noCutDivs
    );

    expect(ev.played).toBe(18);
    expect(ev.isFinished).toBe(true);
    // Raw Gross = 72 + (10-3) + (11-4) + (12-5) = 72 + 21 = 93
    expect(ev.rawGrossTotal).toBe(93);
    // Adjusted Gross = 72 + 4 + 4 + 4 = 84
    expect(ev.adjustedGrossTotal).toBe(84);
    expect(ev.cappedHolesCount).toBe(3);
    expect(ev.rawNet).toBe(74);
    expect(ev.officialNet).toBe(74);
    expect(ev.holeDetails[par3Hole.holeNumber]).toMatchObject({
      rawGross: 10,
      adjustedGross: 7,
      isCapped: true,
      capLimit: 7
    });
    expect(ev.holeDetails[par4Hole.holeNumber]).toMatchObject({
      rawGross: 11,
      adjustedGross: 8,
      isCapped: true,
      capLimit: 8
    });
    expect(ev.holeDetails[par5Hole.holeNumber]).toMatchObject({
      rawGross: 12,
      adjustedGross: 9,
      isCapped: true,
      capLimit: 9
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

  it("mặc định tạo giải không cắt âm ở tất cả các bảng và addDivision mới cũng không cắt âm", () => {
    const defDivs = getDefaultDivisions();
    expect(defDivs).toHaveLength(3);
    for (const d of defDivs) {
      expect(d.negCutLimit).toBeNull();
    }

    const blank = createBlankTournament({ name: "Giải Mặc Định Không Cắt Âm" });
    expect(blank.settings.noDivisions).toBe(false);
    expect(blank.settings.noDivisionNegCutLimit).toBeNull();
    for (const d of blank.settings.divisions) {
      expect(d.negCutLimit).toBeNull();
    }

    const createMock = {
      ...adminActionsMixin,
      state: {
        createTournamentDraft: {
          divisions: [...getDefaultDivisions()]
        }
      }
    };
    createMock.addCreateDivision();
    expect(createMock.state.createTournamentDraft.divisions[3].negCutLimit).toBeNull();

    const setupMock = {
      ...adminActionsMixin,
      state: {
        setupDraft: {
          divisions: [...getDefaultDivisions()]
        }
      }
    };
    setupMock.addSetupDivision();
    expect(setupMock.state.setupDraft.divisions[3].negCutLimit).toBeNull();
  });

  it("chế độ Không chia bảng (noDivisions): gộp chung 1 bảng và quy giải thưởng về Giải Nhất / Nhì / Ba theo divisionPrizesCount", () => {
    const baseSettings = {
      name: "Giải Không Chia Bảng 2026",
      formatType: "stroke_net",
      courseCombo: "AB",
      activeCourseCombos: ["AB"],
      noDivisions: true,
      noDivisionNegCutLimit: null,
      divisions: getDefaultDivisions(),
      prizeConfig: {
        enableBestGross: true,
        enableBestNet: false,
        divisionPrizesCount: 3
      }
    };
    const flights = [
      {
        id: "fl_1",
        flightNumber: 1,
        flightName: "Flight 01",
        courseCombo: "AB",
        startHole: 1,
        players: [
          { id: "p_bg", name: "Best Gross Player", hdc: 2, divisionId: "div_a" },
          { id: "p_1", name: "Top 1 Net", hdc: 20, divisionId: "div_b" },
          { id: "p_2", name: "Top 2 Net", hdc: 28, divisionId: "div_c" },
          { id: "p_3", name: "Top 3 Net", hdc: 15, divisionId: "div_a" }
        ],
        scores: {
          p_bg: makeEvenParScores("AB", { 1: 3 }), // Gross 71 -> Best Gross
          p_1: makeEvenParScores("AB", { 1: 5 }), // Gross 73, HDC 20 -> Net 53 (Giải Nhì)
          p_2: makeEvenParScores("AB", { 1: 5, 2: 5 }), // Gross 74, HDC 28 -> Net 46 (Giải Nhất)
          p_3: makeEvenParScores("AB") // Gross 72, HDC 15 -> Net 57 (Giải Ba)
        }
      }
    ];

    const normalized = DataService.normalizeTournament({ settings: baseSettings, flights });
    expect(normalized.settings.noDivisions).toBe(true);
    expect(normalized.settings.noDivisionNegCutLimit).toBeNull();
    expect(normalized.settings.divisions).toHaveLength(3);

    const evTop3 = StrokePlayEngine.evaluateTournament(normalized);
    expect(evTop3.noDivisions).toBe(true);
    expect(evTop3.divisions).toHaveLength(1);
    expect(evTop3.divisions[0].id).toBe(NO_DIVISION_ID);
    expect(evTop3.divisions[0].isNoDivision).toBe(true);

    expect(evTop3.prizeByGolferId.get("p_bg")?.label).toBe("🏆 BEST GROSS");
    expect(evTop3.prizeByGolferId.get("p_2")).toMatchObject({
      code: `DIV_${NO_DIVISION_ID}_1`,
      label: "🥇 GIẢI NHẤT",
      isNoDivision: true
    });
    expect(evTop3.prizeByGolferId.get("p_1")).toMatchObject({
      code: `DIV_${NO_DIVISION_ID}_2`,
      label: "🥈 GIẢI NHÌ",
      isNoDivision: true
    });
    expect(evTop3.prizeByGolferId.get("p_3")).toMatchObject({
      code: `DIV_${NO_DIVISION_ID}_3`,
      label: "🥉 GIẢI BA",
      isNoDivision: true
    });

    // Kiểm tra giữ nguyên dropdown số giải = Top 2
    const evTop2 = StrokePlayEngine.evaluateTournament({
      ...normalized,
      settings: {
        ...normalized.settings,
        prizeConfig: { ...normalized.settings.prizeConfig, divisionPrizesCount: 2 }
      }
    });
    expect(evTop2.prizeByGolferId.get("p_2")?.label).toBe("🥇 GIẢI NHẤT");
    expect(evTop2.prizeByGolferId.get("p_1")?.label).toBe("🥈 GIẢI NHÌ");
    expect(evTop2.prizeByGolferId.get("p_3")).toBeUndefined();

    // Kiểm tra Word Official Model & HTML Export (VI & EN)
    const exportModel = buildOfficialExportModel(normalized, evTop3, { includeScorecards: false });
    expect(exportModel.mainPrizes.divisionTables).toHaveLength(1);
    expect(exportModel.mainPrizes.divisionTables[0].headerTitle).toBe("TOÀN GIẢI");
    expect(exportModel.mainPrizes.divisionTables[0].rows.map((r) => r.awardLabel)).toEqual([
      "GIẢI NHẤT",
      "GIẢI NHÌ",
      "GIẢI BA"
    ]);

    const htmlVi = buildHtmlResultReport(normalized, evTop3, { lang: "vi", criteria: "all_combined" });
    expect(htmlVi.fragment).toContain("Giải Nhất");
    expect(htmlVi.fragment).toContain("Giải Nhì");
    expect(htmlVi.fragment).toContain("Giải Ba");
    expect(htmlVi.fragment).not.toContain("Giải Nhất (Bảng");
    expect(htmlVi.fragment).not.toContain("(-10-54)");

    const htmlEn = buildHtmlResultReport(normalized, evTop3, { lang: "en", criteria: "all_combined" });
    expect(htmlEn.fragment).toContain("Champion");
    expect(htmlEn.fragment).toContain('1<sup style="font-size:0.68em;line-height:0;">st</sup> Runner-up');
    expect(htmlEn.fragment).not.toContain("Division Overall");
  });

  it("tính chính xác Gross, Adjusted Gross, Net và Cắt âm (negCutLimit) cho Golfer hoàn thành 18 hố", () => {
    const divisions = [
      { id: "div_a", name: "A", minHdc: 0, maxHdc: 15, negCutLimit: -3 },
      { id: "div_b", name: "B", minHdc: 16, maxHdc: 24, negCutLimit: -3 },
      { id: "div_c", name: "C", minHdc: 25, maxHdc: 36, negCutLimit: -4 }
    ]; // Bảng A: 0-15, negCutLimit -3 (Net tối thiểu 69)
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

  it("cấu hình đường Countback không còn chữ 'Mặc định', hỗ trợ 9 hố đường đầu (front_nine) và 9 hố đường sau", () => {
    expect(COUNTBACK_SHOTGUN_OPTIONS.map((o) => o.id)).toEqual([
      "course_card",
      "front_nine",
      "playing_order"
    ]);
    expect(COUNTBACK_SHOTGUN_OPTIONS[0].label).not.toMatch(/mặc định/i);
    expect(COUNTBACK_SHOTGUN_OPTIONS[1].label).toMatch(/9 hố đường đầu/i);

    const noCutDivs = [{ id: "div_a", name: "A", minHdc: 0, maxHdc: 36, negCutLimit: null }];
    // Sân AB:
    // - Golfer A: đường A (1-9) = 35 (-1), đường B (10-18) = 37 (+1) -> Tổng Gross 72
    // - Golfer B: đường A (1-9) = 37 (+1), đường B (10-18) = 35 (-1) -> Tổng Gross 72
    const scoresA = makeEvenParScores("AB", { 1: 3, 18: 6 });
    const scoresB = makeEvenParScores("AB", { 1: 5, 18: 4 });

    const settingsBack = {
      formatType: "stroke_net",
      courseCombo: "AB",
      countbackRule: "9_6_3_1",
      countbackShotgunMode: "course_card",
      preferLowerHdcOnTie: false
    };
    const settingsFront = { ...settingsBack, countbackShotgunMode: "front_nine" };

    // Chọn 9 hố đường sau (đường B): Golfer B (35) thắng Golfer A (37)
    const gABack = StrokePlayEngine.evaluateGolfer({ id: "a", name: "Golfer A", hdc: 10 }, scoresA, makeFlightMeta(), settingsBack, noCutDivs);
    const gBBack = StrokePlayEngine.evaluateGolfer({ id: "b", name: "Golfer B", hdc: 10 }, scoresB, makeFlightMeta(), settingsBack, noCutDivs);
    expect(StrokePlayEngine.rankGolfers([gABack, gBBack], "net", settingsBack)[0].id).toBe("b");

    // Chọn 9 hố đường đầu (đường A): Golfer A (35) thắng Golfer B (37)
    const gAFront = StrokePlayEngine.evaluateGolfer({ id: "a", name: "Golfer A", hdc: 10 }, scoresA, makeFlightMeta(), settingsFront, noCutDivs);
    const gBFront = StrokePlayEngine.evaluateGolfer({ id: "b", name: "Golfer B", hdc: 10 }, scoresB, makeFlightMeta(), settingsFront, noCutDivs);
    const rankedFront = StrokePlayEngine.rankGolfers([gAFront, gBFront], "net", settingsFront);
    expect(rankedFront[0].id).toBe("a");
    expect(rankedFront[1].id).toBe("b");

    // Kiểm tra chú thích countback Official Export cho 9 hố đường đầu
    const tieNote = buildTieBreakExplanation(rankedFront[0], rankedFront[1], "net", settingsFront);
    expect(tieNote).toContain("countback 9 hố đường đầu");
    expect(tieNote).toContain("35 gậy so với 37 gậy");

    // Kiểm tra 6-3-1 trên đường đầu (cả 2 bằng 9 hố đầu A = 36, Golfer A thắng 6 hố cuối đường đầu 4..9: 23 vs 24)
    const scoresA6 = makeEvenParScores("AB", { 1: 5, 6: 3 }); // H1 bogey, H6 birdie -> Front A = 36, Last 6 of A (4..9) = -1
    const scoresB6 = makeEvenParScores("AB", { 1: 3, 6: 5 }); // H1 birdie, H6 bogey -> Front A = 36, Last 6 of A (4..9) = +1
    const gA6 = StrokePlayEngine.evaluateGolfer({ id: "a6", name: "Golfer A6", hdc: 10 }, scoresA6, makeFlightMeta(), settingsFront, noCutDivs);
    const gB6 = StrokePlayEngine.evaluateGolfer({ id: "b6", name: "Golfer B6", hdc: 10 }, scoresB6, makeFlightMeta(), settingsFront, noCutDivs);
    const ranked6 = StrokePlayEngine.rankGolfers([gB6, gA6], "net", settingsFront);
    expect(ranked6[0].id).toBe("a6");
    expect(buildTieBreakExplanation(ranked6[0], ranked6[1], "net", settingsFront)).toContain("6 hố cuối đường đầu");
  });

  it("giải nhiều cụm sân: cùng cụm xét theo đường đã chọn, khác cụm tự động xét đường 9 hố trùng nhau (VD: CA & BC → đường C)", () => {
    expect(getSharedNineCode("CA", "BC")).toBe("C");
    expect(getSharedNineCode("BC", "CA")).toBe("C");
    expect(getSharedNineCode("AB", "BC")).toBe("B");
    expect(getSharedNineCode("BC", "AB")).toBe("B");
    expect(getSharedNineCode("AB", "CA")).toBe("A");
    expect(getSharedNineCode("CA", "AB")).toBe("A");
    expect(getSharedNineCode("BC", "BC")).toBeNull();
    expect(getCourseHoleNumbersWithPrimaryNine("CA", "C").slice(9, 18)).toEqual([19, 20, 21, 22, 23, 24, 25, 26, 27]);
    expect(getCourseHoleNumbersWithPrimaryNine("BC", "C").slice(9, 18)).toEqual([19, 20, 21, 22, 23, 24, 25, 26, 27]);

    const noCutDivs = [{ id: "div_a", name: "A", minHdc: 0, maxHdc: 36, negCutLimit: null }];
    // Golfer CA (sân CA = C trước, A sau):
    // - Đường C (19-27): +2 (38 gậy)
    // - Đường A (1-9):   -2 (34 gậy) -> Tổng Gross 72 (E)
    // (Nếu so 9 hố sau ngây thơ của từng cụm thì CA có A=34 sẽ thắng BC có C=37, nhưng theo đường trùng nhau C thì BC 37 thắng CA 38!)
    const scoresCA = makeEvenParScores("CA", { 19: 5, 20: 5, 1: 3, 2: 3 });
    // Golfer BC (sân BC = B trước, C sau):
    // - Đường B (10-18): -1 (35 gậy)
    // - Đường C (19-27): +1 (37 gậy) -> Tổng Gross 72 (E)
    const scoresBC = makeEvenParScores("BC", { 10: 3, 19: 5 });

    // Kiểm tra cả 3 chế độ course_card / front_nine / playing_order: khác cụm CA vs BC LUÔN xét đường C -> BC thắng!
    for (const mode of ["course_card", "front_nine", "playing_order"]) {
      const settings = {
        formatType: "stroke_net",
        courseCombo: "BC",
        activeCourseCombos: ["BC", "CA"],
        countbackRule: "9_6_3_1",
        countbackShotgunMode: mode,
        preferLowerHdcOnTie: false
      };
      const gCA = StrokePlayEngine.evaluateGolfer(
        { id: "p_ca", name: "Golfer CA", hdc: 10 },
        scoresCA,
        makeFlightMeta({ id: "fl_ca", flightNumber: 1, courseCombo: "CA", startHole: 19 }),
        settings,
        noCutDivs
      );
      const gBC = StrokePlayEngine.evaluateGolfer(
        { id: "p_bc", name: "Golfer BC", hdc: 10 },
        scoresBC,
        makeFlightMeta({ id: "fl_bc", flightNumber: 2, courseCombo: "BC", startHole: 10 }),
        settings,
        noCutDivs
      );

      const ranked = StrokePlayEngine.rankGolfers([gCA, gBC], "net", settings);
      expect(ranked[0].id).toBe("p_bc");
      expect(ranked[1].id).toBe("p_ca");

      // Đảm bảo phản đối xứng: đổi thứ tự đầu vào vẫn ra đúng BC thắng
      const rankedRev = StrokePlayEngine.rankGolfers([gBC, gCA], "net", settings);
      expect(rankedRev[0].id).toBe("p_bc");

      const note = buildTieBreakExplanation(ranked[0], ranked[1], "net", settings);
      expect(note).toContain("countback 9 hố đường C");
      expect(note).toContain("37 gậy so với 38 gậy");
    }

    // Kiểm tra cặp AB vs BC -> lấy đường B (10-18)
    const settingsMulti = {
      formatType: "stroke_net",
      courseCombo: "AB",
      activeCourseCombos: ["AB", "BC", "CA"],
      countbackRule: "9_6_3_1",
      countbackShotgunMode: "front_nine",
      preferLowerHdcOnTie: false
    };
    // Golfer AB: đường A = 35 (-1), đường B = 37 (+1) -> Gross 72
    // Golfer BC2: đường B = 35 (-1), đường C = 37 (+1) -> Gross 72
    // Đường trùng nhau là B -> BC2 (35) thắng AB (37)!
    const gAB = StrokePlayEngine.evaluateGolfer(
      { id: "p_ab", name: "Golfer AB", hdc: 10 },
      makeEvenParScores("AB", { 1: 3, 10: 5 }),
      makeFlightMeta({ id: "fl_ab", flightNumber: 1, courseCombo: "AB", startHole: 1 }),
      settingsMulti,
      noCutDivs
    );
    const gBC2 = StrokePlayEngine.evaluateGolfer(
      { id: "p_bc2", name: "Golfer BC2", hdc: 10 },
      makeEvenParScores("BC", { 10: 3, 19: 5 }),
      makeFlightMeta({ id: "fl_bc2", flightNumber: 2, courseCombo: "BC", startHole: 10 }),
      settingsMulti,
      noCutDivs
    );
    const rankedAbBc = StrokePlayEngine.rankGolfers([gAB, gBC2], "net", settingsMulti);
    expect(rankedAbBc[0].id).toBe("p_bc2");
    expect(buildTieBreakExplanation(rankedAbBc[0], rankedAbBc[1], "net", settingsMulti)).toContain("9 hố đường B");

    // Kiểm tra cặp AB vs CA -> lấy đường A (1-9)
    // Golfer AB3: đường A = 35 (-1), đường B = 37 (+1) -> Gross 72
    // Golfer CA3: đường C = 35 (-1), đường A = 37 (+1) -> Gross 72
    // Đường trùng nhau là A -> AB3 (35) thắng CA3 (37)!
    const gAB3 = StrokePlayEngine.evaluateGolfer(
      { id: "p_ab3", name: "Golfer AB3", hdc: 10 },
      makeEvenParScores("AB", { 1: 3, 10: 5 }),
      makeFlightMeta({ id: "fl_ab3", flightNumber: 1, courseCombo: "AB", startHole: 1 }),
      settingsMulti,
      noCutDivs
    );
    const gCA3 = StrokePlayEngine.evaluateGolfer(
      { id: "p_ca3", name: "Golfer CA3", hdc: 10 },
      makeEvenParScores("CA", { 19: 3, 1: 5 }),
      makeFlightMeta({ id: "fl_ca3", flightNumber: 2, courseCombo: "CA", startHole: 19 }),
      settingsMulti,
      noCutDivs
    );
    const rankedAbCa = StrokePlayEngine.rankGolfers([gCA3, gAB3], "net", settingsMulti);
    expect(rankedAbCa[0].id).toBe("p_ab3");
    expect(buildTieBreakExplanation(rankedAbCa[0], rankedAbCa[1], "net", settingsMulti)).toContain("9 hố đường A");

    // Kiểm tra 2 người CÙNG cụm BC trong giải nhiều cụm vẫn tuân theo cấu hình `front_nine` (đường B)!
    const gBCSame1 = StrokePlayEngine.evaluateGolfer(
      { id: "bc_s1", name: "BC Same 1", hdc: 10 },
      makeEvenParScores("BC", { 10: 3, 19: 5 }), // B = 35, C = 37
      makeFlightMeta({ id: "fl_bcs1", flightNumber: 1, courseCombo: "BC", startHole: 10 }),
      settingsMulti,
      noCutDivs
    );
    const gBCSame2 = StrokePlayEngine.evaluateGolfer(
      { id: "bc_s2", name: "BC Same 2", hdc: 10 },
      makeEvenParScores("BC", { 10: 5, 19: 3 }), // B = 37, C = 35
      makeFlightMeta({ id: "fl_bcs2", flightNumber: 2, courseCombo: "BC", startHole: 10 }),
      settingsMulti,
      noCutDivs
    );
    const rankedSameBc = StrokePlayEngine.rankGolfers([gBCSame2, gBCSame1], "net", settingsMulti);
    expect(rankedSameBc[0].id).toBe("bc_s1");

    // Kiểm tra HTML export (VI & EN) hiển thị ghi chú 9 hố đường đầu + quy tắc đường trùng nhau cho giải nhiều cụm
    const multiTournament = {
      settings: {
        ...settingsMulti,
        name: "Giải Nhiều Cụm Test",
        divisions: noCutDivs,
        prizeConfig: { enableBestGross: true, enableBestNet: true, divisionPrizesCount: 3 }
      },
      flights: [
        {
          id: "fl_1",
          flightNumber: 1,
          courseCombo: "CA",
          startHole: 19,
          players: [{ id: "p_ca", name: "Golfer CA", hdc: 10, divisionId: "div_a" }],
          scores: { p_ca: scoresCA }
        },
        {
          id: "fl_2",
          flightNumber: 2,
          courseCombo: "BC",
          startHole: 10,
          players: [{ id: "p_bc", name: "Golfer BC", hdc: 10, divisionId: "div_a" }],
          scores: { p_bc: scoresBC }
        }
      ]
    };
    const htmlVi = buildHtmlResultReport(multiTournament, null, { lang: "vi", criteria: "all_combined" }).fragment;
    expect(htmlVi).toContain("9 hố đường đầu");
    expect(htmlVi).toContain("đường 9 hố trùng nhau");
    const htmlEn = buildHtmlResultReport(multiTournament, null, { lang: "en", criteria: "all_combined" }).fragment;
    expect(htmlEn).toContain("front 9 holes");
    expect(htmlEn).toContain("shared 9-hole loop");
  });
});
