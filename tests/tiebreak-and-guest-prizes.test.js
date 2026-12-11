import { describe, it, expect } from "vitest";
import {
  StrokePlayEngine,
  resolvePreferLowerHdcOnTie,
  isGuestClubTag,
  isGuestAutoExcluded,
  isPlayerEffectivelyExcluded,
  canGolferWinPrize
} from "../js/engines/stroke-play-engine.js";
import { buildOfficialExportModel } from "../js/services/export/official-model.js";
import { ExcelService } from "../js/services/excel-service.js";
import { computeFlightProgress } from "../js/ui/admin/score-entry-model.js";

function makeParScores(overrides = {}) {
  // Sân AB Par chuẩn từng hố:
  // Front 1-9:  4, 4, 3, 5, 4, 4, 5, 3, 4  (Par 36)
  // Back 10-18: 4, 4, 3, 5, 4, 4, 3, 5, 4  (Par 36)
  const pars = [4, 4, 3, 5, 4, 4, 5, 3, 4, 4, 4, 3, 5, 4, 4, 3, 5, 4];
  const out = {};
  pars.forEach((p, idx) => {
    const h = idx + 1;
    out[String(h)] = overrides[h] !== undefined ? overrides[h] : p;
  });
  return out;
}

describe("Phân tách phân xử hòa ưu tiên HDC thấp hơn (Best Net vs Các Bảng đấu)", () => {
  it("1. Tách riêng: Bảng đấu ưu tiên HDC thấp hơn trước Countback, còn Best Net hòa là Countback luôn", () => {
    // Cả 2 golfer đều ở Bảng A (0-20), không cắt âm:
    // - Player LowHDC:  HDC = 10, Gross = 80 (Front 38, Back 42) -> RawNet = 70, OfficialNet = 70
    // - Player HighHDC: HDC = 18, Gross = 88 (Front 48, Back 40) -> RawNet = 70, OfficialNet = 70
    // => Cùng Net 70!
    // - Nếu ưu tiên HDC thấp hơn: LowHDC (HDC 10) thắng HighHDC (HDC 18).
    // - Nếu Countback 9 hố sau:   HighHDC (Back 9 = 40) thắng LowHDC (Back 9 = 42)!
    const lowHdcScores = makeParScores({
      1: 5,
      2: 5, // Front = 38 (+2)
      10: 5,
      11: 5,
      12: 4,
      13: 6,
      14: 5,
      15: 5 // Back = 42 (+6) -> Gross 80, Net 70
    });
    const highHdcScores = makeParScores({
      1: 6,
      2: 6,
      3: 5,
      4: 7,
      5: 6,
      6: 6, // Front = 48 (+12)
      10: 5,
      11: 5,
      12: 4,
      13: 6 // Back = 40 (+4) -> Gross 88, Net 70
    });
    // Thêm 1 golfer Best Gross rõ ràng để không bị lấy mất 2 golfer trên khi xét giải
    const scratchScores = makeParScores({ 1: 3 }); // Gross 71, HDC 0 -> Best Gross

    const tournament = {
      settings: {
        name: "Giải Test Tách Tiebreak",
        formatType: "stroke_net",
        courseCombo: "AB",
        activeCourseCombos: ["AB"],
        maxScoreCap: "none",
        countbackRule: "9_6_3_1",
        countbackShotgunMode: "course_card",
        preferLowerHdcOnTieDivision: true,
        preferLowerHdcOnTieBestNet: false,
        divisions: [{ id: "div_a", name: "A", minHdc: 0, maxHdc: 20, negCutLimit: null }],
        prizeConfig: {
          enableBestGross: true,
          enableBestNet: true,
          divisionPrizesCount: 3,
          preferLowerHdcOnTieDivision: true,
          preferLowerHdcOnTieBestNet: false
        }
      },
      flights: [
        {
          id: "fl_01",
          flightNumber: 1,
          flightName: "Flight 01",
          courseCombo: "AB",
          startHole: 1,
          players: [
            { id: "p_bg", name: "Golfer Scratch", hdc: 0, divisionId: "div_a" },
            { id: "p_low", name: "Golfer HDC Thấp", hdc: 10, divisionId: "div_a" },
            { id: "p_high", name: "Golfer HDC Cao", hdc: 18, divisionId: "div_a" }
          ],
          scores: {
            p_bg: scratchScores,
            p_low: lowHdcScores,
            p_high: highHdcScores
          }
        }
      ]
    };

    expect(resolvePreferLowerHdcOnTie(tournament.settings, "division")).toBe(true);
    expect(resolvePreferLowerHdcOnTie(tournament.settings, "best_net")).toBe(false);
    expect(resolvePreferLowerHdcOnTie(tournament.settings, "gross")).toBe(false);

    const ev = StrokePlayEngine.evaluateTournament(tournament);

    // 1) Ở bảng Best Net (netLeaderboard): preferLowerHdcOnTieBestNet = false -> Countback 9 hố sau (40 vs 42) -> HighHDC xếp trên LowHDC và đoạt BEST NET!
    const bnIndexHigh = ev.netLeaderboard.findIndex((g) => g.id === "p_high");
    const bnIndexLow = ev.netLeaderboard.findIndex((g) => g.id === "p_low");
    expect(bnIndexHigh).toBeLessThan(bnIndexLow);
    expect(ev.prizeByGolferId.get("p_high")?.code).toBe("BEST_NET");

    // 2) Ở bảng đấu A (divisionLeaderboards.div_a): preferLowerHdcOnTieDivision = true -> LowHDC (HDC 10) xếp trên HighHDC (HDC 18)!
    const divIndexLow = ev.divisionLeaderboards.div_a.findIndex((g) => g.id === "p_low");
    const divIndexHigh = ev.divisionLeaderboards.div_a.findIndex((g) => g.id === "p_high");
    expect(divIndexLow).toBeLessThan(divIndexHigh);
    expect(ev.prizeByGolferId.get("p_low")?.code).toBe("DIV_div_a_1");

    // 3) Official Export tie-break note cho Best Net phải ghi rõ thắng Countback 9 hố sau (40 so với 42), KHÔNG ghi thắng do HDC!
    const exportModel = buildOfficialExportModel(tournament);
    const bnRow = exportModel.mainPrizes.grandPrizes.find((r) => r.prizeCode === "BEST_NET");
    expect(bnRow.golferName).toBe("Golfer HDC Cao");
    expect(bnRow.tieBreakNote).toContain("countback 9 hố sau");
    expect(bnRow.tieBreakNote).toContain("40 gậy so với 42 gậy");
  });

  it("2. Ngược lại: Bảng đấu tắt ưu tiên HDC (Countback luôn), còn Best Net bật ưu tiên HDC thấp hơn", () => {
    const lowHdcScores = makeParScores({ 1: 5, 2: 5, 10: 5, 11: 5, 12: 4, 13: 6, 14: 5, 15: 5 }); // Gross 80, HDC 10, Net 70, Back 42
    const highHdcScores = makeParScores({ 1: 6, 2: 6, 3: 5, 4: 7, 5: 6, 6: 6, 10: 5, 11: 5, 12: 4, 13: 6 }); // Gross 88, HDC 18, Net 70, Back 40

    const tournament = {
      settings: {
        name: "Giải Test Ngược",
        formatType: "stroke_net",
        courseCombo: "AB",
        maxScoreCap: "none",
        preferLowerHdcOnTieDivision: false,
        preferLowerHdcOnTieBestNet: true,
        divisions: [{ id: "div_a", name: "A", minHdc: 0, maxHdc: 20, negCutLimit: null }],
        prizeConfig: {
          enableBestGross: false,
          enableBestNet: true,
          divisionPrizesCount: 3
        }
      },
      flights: [
        {
          id: "fl_01",
          flightNumber: 1,
          courseCombo: "AB",
          players: [
            { id: "p_low", name: "Golfer HDC Thấp", hdc: 10, divisionId: "div_a" },
            { id: "p_high", name: "Golfer HDC Cao", hdc: 18, divisionId: "div_a" }
          ],
          scores: { p_low: lowHdcScores, p_high: highHdcScores }
        }
      ]
    };

    const ev = StrokePlayEngine.evaluateTournament(tournament);
    // Best Net ưu tiên HDC thấp hơn -> LowHDC thắng Best Net
    expect(ev.prizeByGolferId.get("p_low")?.code).toBe("BEST_NET");
    // Bảng đấu A tắt ưu tiên HDC -> HighHDC (Back 40) xếp trên LowHDC (Back 42)
    expect(ev.divisionLeaderboards.div_a[0].id).toBe("p_high");
    expect(ev.prizeByGolferId.get("p_high")?.code).toBe("DIV_div_a_1");
  });

  it("3. Tương thích ngược với cấu hình giải cũ chỉ có preferLowerHdcOnTie", () => {
    expect(resolvePreferLowerHdcOnTie({ preferLowerHdcOnTie: false }, "division")).toBe(false);
    expect(resolvePreferLowerHdcOnTie({ preferLowerHdcOnTie: false }, "best_net")).toBe(false);
    expect(resolvePreferLowerHdcOnTie({ preferLowerHdcOnTie: true }, "division")).toBe(true);
    expect(resolvePreferLowerHdcOnTie({ preferLowerHdcOnTie: true }, "best_net")).toBe(true);
    expect(resolvePreferLowerHdcOnTie({}, "division")).toBe(true);
    expect(resolvePreferLowerHdcOnTie({}, "best_net")).toBe(true);
  });
});

describe("Phân chia Khách mời (KM) — Giới hạn giải thưởng & Tự động OB", () => {
  it("4. Nhận diện chính xác thẻ KM / Khách mời / Guest ở cột CLB/Đội (không nhầm tên CLB chứa chữ KM)", () => {
    expect(isGuestClubTag("KM")).toBe(true);
    expect(isGuestClubTag("km")).toBe(true);
    expect(isGuestClubTag("  K.M  ")).toBe(true);
    expect(isGuestClubTag("Khách mời")).toBe(true);
    expect(isGuestClubTag("KHACH MOI")).toBe(true);
    expect(isGuestClubTag("Guest")).toBe(true);
    expect(isGuestClubTag("KMC Golf")).toBe(false);
    expect(isGuestClubTag("CLB Hải Phòng")).toBe(false);
    expect(isGuestClubTag("")).toBe(false);
  });

  it("5. Điều lệ giống mẫu BTC: Khách mời chỉ được xét giải Nhì, Ba hai bảng A, B (không xét Best Gross, Best Net, Nhất bảng và không xét bảng Lady)", () => {
    // Thiết kế điểm số để Khách mời đánh tốt hơn Hội viên ở cả Gross lẫn Net:
    // Bảng A:
    // - km_a1 (KM): Gross 72, HDC 10 -> Net 62 (tốt nhất toàn giải Gross & Net!)
    // - km_a2 (KM): Gross 76, HDC 10 -> Net 66
    // - hv_a1 (HV): Gross 75, HDC 8  -> Net 67 -> phải nhận BEST GROSS (vì km_a1 là KM không được nhận Best Gross)
    // - hv_a2 (HV): Gross 82, HDC 14 -> Net 68 -> phải nhận BEST NET (vì km_a1, km_a2 là KM không được nhận Best Net)
    // - hv_a3 (HV): Gross 84, HDC 14 -> Net 70 -> phải nhận NHẤT BẢNG A (vì KM không được nhận Nhất bảng!)
    // => Vậy:
    //   - BEST GROSS = hv_a1
    //   - BEST NET   = hv_a2
    //   - NHẤT A     = hv_a3 (Hội viên xuất sắc tiếp theo)
    //   - NHÌ A      = km_a1 (Khách mời xuất sắc nhất bảng A được xuống xét Nhì!)
    //   - BA A       = km_a2 (Khách mời thứ 2 bảng A)
    // Bảng Lady (không nằm trong allowedDivisionIds = ["div_a", "div_b"]):
    // - km_lady (KM): Gross 80, HDC 15 -> Net 65 (tốt nhất bảng Lady nhưng KHÔNG được xét bảng Lady)
    // - hv_lady1 (HV): Gross 86, HDC 16 -> Net 70 -> NHẤT LADY
    // - hv_lady2 (HV): Gross 88, HDC 16 -> Net 72 -> NHÌ LADY
    const scoreForGross = (targetGross) => {
      const diff = targetGross - 72;
      const overrides = {};
      if (diff !== 0) {
        overrides[1] = 4 + diff;
      }
      return makeParScores(overrides);
    };

    const tournament = {
      settings: {
        name: "Giải CLB & Khách Mời",
        formatType: "stroke_net",
        courseCombo: "AB",
        maxScoreCap: "none",
        divisions: [
          { id: "div_a", name: "A", minHdc: 0, maxHdc: 18, negCutLimit: null },
          { id: "div_b", name: "B", minHdc: 19, maxHdc: 36, negCutLimit: null },
          { id: "div_lady", name: "Lady", minHdc: 0, maxHdc: 36, negCutLimit: null }
        ],
        prizeConfig: {
          enableBestGross: true,
          enableBestNet: true,
          divisionPrizesCount: 3
        },
        guestConfig: {
          enabled: true,
          mode: "limited_prizes",
          allowBestGross: false,
          allowBestNet: false,
          allowDivisionFirst: false,
          allowDivisionSecond: true,
          allowDivisionThird: true,
          allowedDivisionIds: ["div_a", "div_b"]
        }
      },
      flights: [
        {
          id: "fl_01",
          flightNumber: 1,
          courseCombo: "AB",
          players: [
            { id: "km_a1", name: "Khách Mời A1", club: "KM", hdc: 10, divisionId: "div_a" },
            { id: "km_a2", name: "Khách Mời A2", club: "Khách mời", hdc: 10, divisionId: "div_a" },
            { id: "hv_a1", name: "Hội Viên A1", club: "CLB Chính", hdc: 8, divisionId: "div_a" },
            { id: "hv_a2", name: "Hội Viên A2", club: "CLB Chính", hdc: 14, divisionId: "div_a" }
          ],
          scores: {
            km_a1: scoreForGross(72),
            km_a2: scoreForGross(76),
            hv_a1: scoreForGross(75),
            hv_a2: scoreForGross(82)
          }
        },
        {
          id: "fl_02",
          flightNumber: 2,
          courseCombo: "AB",
          players: [
            { id: "hv_a3", name: "Hội Viên A3", club: "CLB Chính", hdc: 14, divisionId: "div_a" },
            { id: "km_lady", name: "Khách Mời Nữ", club: "KM", hdc: 15, divisionId: "div_lady" },
            { id: "hv_lady1", name: "Hội Viên Nữ 1", club: "CLB Chính", hdc: 16, divisionId: "div_lady" },
            { id: "hv_lady2", name: "Hội Viên Nữ 2", club: "CLB Chính", hdc: 16, divisionId: "div_lady" }
          ],
          scores: {
            hv_a3: scoreForGross(84),
            km_lady: scoreForGross(80),
            hv_lady1: scoreForGross(86),
            hv_lady2: scoreForGross(88)
          }
        }
      ]
    };

    const ev = StrokePlayEngine.evaluateTournament(tournament);
    expect(ev.guestAutoExcluded).toBe(false);
    expect(ev.excludedGolfers).toHaveLength(0);

    // Best Gross & Best Net thuộc về Hội viên
    expect(ev.prizeByGolferId.get("hv_a1")?.code).toBe("BEST_GROSS");
    expect(ev.prizeByGolferId.get("hv_a2")?.code).toBe("BEST_NET");

    // Bảng A: Nhất = Hội viên A3; Nhì = Khách mời A1; Ba = Khách mời A2
    expect(ev.prizeByGolferId.get("hv_a3")?.code).toBe("DIV_div_a_1");
    expect(ev.prizeByGolferId.get("km_a1")?.code).toBe("DIV_div_a_2");
    expect(ev.prizeByGolferId.get("km_a2")?.code).toBe("DIV_div_a_3");

    // Bảng Lady: Khách mời Nữ KHÔNG được nhận bất kỳ giải nào dù Net 65 tốt nhất bảng!
    expect(ev.prizeByGolferId.has("km_lady")).toBe(false);
    expect(ev.prizeByGolferId.get("hv_lady1")?.code).toBe("DIV_div_lady_1");
    expect(ev.prizeByGolferId.get("hv_lady2")?.code).toBe("DIV_div_lady_2");
  });

  it("6. Chọn 'Khách mời không tính điểm' HOẶC không chọn giải nào -> tự động đánh dấu OB toàn bộ cột CLB/Đội ghi KM", () => {
    const baseTournament = {
      settings: {
        name: "Giải Khách Mời OB",
        formatType: "stroke_net",
        courseCombo: "AB",
        divisions: [{ id: "div_a", name: "A", minHdc: 0, maxHdc: 36, negCutLimit: null }],
        prizeConfig: { enableBestGross: true, enableBestNet: false, divisionPrizesCount: 3 },
        guestConfig: {
          enabled: true,
          mode: "limited_prizes",
          // Không tích giải thưởng nào!
          allowBestGross: false,
          allowBestNet: false,
          allowDivisionFirst: false,
          allowDivisionSecond: false,
          allowDivisionThird: false,
          allowedDivisionIds: []
        }
      },
      flights: [
        {
          id: "fl_01",
          flightNumber: 1,
          courseCombo: "AB",
          players: [
            { id: "p_km", name: "Anh Khách Mời", club: "KM", hdc: 10, divisionId: "div_a", excluded: false },
            { id: "p_hv", name: "Anh Hội Viên", club: "CLB Đồi Rồng", hdc: 12, divisionId: "div_a", excluded: false }
          ],
          scores: {
            p_km: makeParScores(), // Gross 72 -> nếu không OB sẽ đứng nhất!
            p_hv: makeParScores({ 1: 6 }) // Gross 74
          }
        }
      ]
    };

    // Trường hợp A: Không chọn giải nào -> isGuestAutoExcluded = true -> tự động OB
    expect(isGuestAutoExcluded(baseTournament.settings.guestConfig, baseTournament.settings.prizeConfig)).toBe(true);
    expect(isPlayerEffectivelyExcluded(baseTournament.flights[0].players[0], baseTournament.settings)).toBe(true);
    expect(isPlayerEffectivelyExcluded(baseTournament.flights[0].players[1], baseTournament.settings)).toBe(false);

    const evNoPrize = StrokePlayEngine.evaluateTournament(baseTournament);
    expect(evNoPrize.guestAutoExcluded).toBe(true);
    expect(evNoPrize.totalGolfers).toBe(1);
    expect(evNoPrize.grossLeaderboard.map((g) => g.id)).toEqual(["p_hv"]);
    expect(evNoPrize.excludedGolfers).toHaveLength(1);
    expect(evNoPrize.excludedGolfers[0]).toMatchObject({
      id: "p_km",
      isGuest: true,
      excluded: true,
      excludedByGuestPolicy: true,
      manualExcluded: false
    });
    expect(evNoPrize.prizeByGolferId.get("p_hv")?.code).toBe("BEST_GROSS");
    expect(evNoPrize.prizeByGolferId.has("p_km")).toBe(false);

    // Trường hợp B: Chế độ "exclude_all" dù có để flag allowDivisionSecond=true -> vẫn tự động OB
    const excludeAllTournament = {
      ...baseTournament,
      settings: {
        ...baseTournament.settings,
        guestConfig: {
          ...baseTournament.settings.guestConfig,
          mode: "exclude_all",
          allowDivisionSecond: true
        }
      }
    };
    const evExAll = StrokePlayEngine.evaluateTournament(excludeAllTournament);
    expect(evExAll.guestAutoExcluded).toBe(true);
    expect(evExAll.excludedGolfers.map((g) => g.id)).toEqual(["p_km"]);

    // Flight progress trong Admin Score Entry không bị kẹt 18/18 khi Khách mời OB chưa nhập điểm
    const flMissingKmScore = {
      ...excludeAllTournament.flights[0],
      scores: { p_hv: makeParScores() }
    };
    const prog = computeFlightProgress(flMissingKmScore, excludeAllTournament.settings);
    expect(prog).toMatchObject({ isComplete: true, activePlayers: 1, excludedPlayers: 1 });

    // Excel import cảnh báo rõ số lượng Khách mời (KM) tự động đánh dấu OB
    const excelParsed = ExcelService.validateAndParseRows(
      [
        ["Flight", "Họ và Tên Golfer", "HDC Sân", "CLB / Đội"],
        ["Flight 01", "Anh Hội Viên", "12", "CLB Chính"],
        ["Flight 01", "Anh Khách Mời", "10", "KM"]
      ],
      excludeAllTournament
    );
    expect(excelParsed.valid).toBe(true);
    expect(excelParsed.warnings.some((w) => w.includes("Khách mời") && w.includes("OB"))).toBe(true);

    // Khi BTC đổi ý tắt giới hạn Khách mời -> KM lập tức quay lại BXH bình thường
    const turnedOffTournament = {
      ...baseTournament,
      settings: {
        ...baseTournament.settings,
        guestConfig: { ...baseTournament.settings.guestConfig, enabled: false }
      }
    };
    const evRestored = StrokePlayEngine.evaluateTournament(turnedOffTournament);
    expect(evRestored.excludedGolfers).toHaveLength(0);
    expect(evRestored.totalGolfers).toBe(2);
    expect(evRestored.prizeByGolferId.get("p_km")?.code).toBe("BEST_GROSS");
    expect(canGolferWinPrize({ isGuest: true }, { type: "best_gross" }, turnedOffTournament.settings.guestConfig)).toBe(
      true
    );
  });
});
