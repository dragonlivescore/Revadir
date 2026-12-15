import { describe, it, expect, afterEach } from "vitest";
import { getCourseData } from "../js/config/courses.js";
import { StrokePlayEngine } from "../js/engines/stroke-play-engine.js";
import { ExcelService } from "../js/services/excel-service.js";
import { DataService } from "../js/services/data-service.js";
import { adminActionsMixin } from "../js/app/admin-actions.js";
import { ADMIN_VIEW_INNER_HTML } from "../js/ui/admin-templates.js";

function makeHoleScores(comboId, totalDelta = 0, holesCount = 18) {
  const course = getCourseData(comboId);
  const scores = {};
  const sign = totalDelta >= 0 ? 1 : -1;
  let remaining = Math.abs(totalDelta);
  course.holes.slice(0, holesCount).forEach((h) => {
    const add = remaining > 0 ? Math.min(2, remaining) * sign : 0;
    remaining -= Math.abs(add);
    scores[String(h.holeNumber)] = Math.max(1, h.par + add);
  });
  return scores;
}

describe("Xuất Excel Kết Quả Điểm Tổng Hợp (Sheet Data & Sheet Dong_Doi)", () => {
  const prevWindow = globalThis.window;

  afterEach(() => {
    if (prevWindow === undefined) {
      delete globalThis.window;
    } else {
      globalThis.window = prevWindow;
    }
  });

  it("1. Sheet Data xuất đúng 12 cột, không có Mã VGA và không có cột Countback", () => {
    const tournament = DataService.normalizeTournament({
      settings: {
        name: "Vô Địch Golf Nữ HP-HN-QN 2026",
        formatType: "stroke_net",
        courseCombo: "BC",
        activeCourseCombos: ["BC"],
        divisions: [
          { id: "div_a", name: "A", minHdc: 0, maxHdc: 14, negCutLimit: null },
          { id: "div_b", name: "B", minHdc: 15, maxHdc: 20, negCutLimit: null },
          { id: "div_c", name: "C", minHdc: 21, maxHdc: 26, negCutLimit: null }
        ]
      },
      flights: [
        {
          id: "fl_01",
          flightNumber: 1,
          flightName: "Flight 01",
          courseCombo: "BC",
          startHole: 10,
          players: [
            { id: "p1", name: "Nguyễn Thị Lan", vga: "VGA12345", club: "Hải Phòng", hdc: 12, divisionId: "div_a" }
          ],
          scores: {
            p1: makeHoleScores("BC", 10, 18)
          }
        }
      ]
    });

    const { headers, rows } = ExcelService.buildStrokeScoreSummaryRows(tournament);
    expect(headers).toEqual([
      "STT",
      "Flight",
      "Họ và Tên Golfer",
      "CLB / Đội",
      "Bảng Đấu",
      "HDC Sân",
      "Gross",
      "Net",
      "+/- Par",
      "Số hố",
      "Trạng thái",
      "Giải thưởng dự kiến"
    ]);
    expect(headers.some((h) => /vga|countback|cb/i.test(h))).toBe(false);
    expect(rows).toHaveLength(1);
    expect(rows[0]).not.toContain("VGA12345");
  });

  it("2. Giữ đúng kiểu number cho các cột số để Excel không thêm dấu nháy đơn", () => {
    const tournament = DataService.normalizeTournament({
      settings: {
        name: "Test Numeric Types",
        formatType: "stroke_net",
        courseCombo: "BC",
        divisions: [{ id: "div_a", name: "A", minHdc: 0, maxHdc: 14, negCutLimit: null }]
      },
      flights: [
        {
          id: "fl_01",
          flightNumber: 1,
          flightName: "Flight 01",
          courseCombo: "BC",
          startHole: 10,
          players: [
            { id: "p1", name: "Trần Thu Hà", club: "Hà Nội", hdc: 14, divisionId: "div_a" }
          ],
          scores: {
            p1: makeHoleScores("BC", 12, 18)
          }
        }
      ]
    });

    const { sheetData } = ExcelService.buildStrokeScoreSummaryRows(tournament);
    const row = sheetData[1];
    expect(typeof row[0]).toBe("number");
    expect(typeof row[5]).toBe("number");
    expect(typeof row[6]).toBe("number");
    expect(typeof row[7]).toBe("number");
    expect(typeof row[8]).toBe("number");
    expect(typeof row[9]).toBe("number");
    expect(row[5]).toBe(14);
    expect(row[6]).toBe(84);
    expect(row[7]).toBe(70);
    expect(row[8]).toBe(-2);
    expect(row[9]).toBe(18);
  });

  it("3. Xử lý đúng 4 trạng thái Hoàn thành, Đang đánh, Chưa xuất phát và OB", () => {
    const tournament = DataService.normalizeTournament({
      settings: {
        name: "Test Statuses",
        formatType: "stroke_net",
        courseCombo: "BC",
        divisions: [{ id: "div_a", name: "A", minHdc: 0, maxHdc: 14, negCutLimit: null }]
      },
      flights: [
        {
          id: "fl_01",
          flightNumber: 1,
          flightName: "Flight 01",
          courseCombo: "BC",
          startHole: 10,
          players: [
            { id: "p_done", name: "Golfer Xong", club: "Hải Phòng", hdc: 10, divisionId: "div_a" },
            { id: "p_live", name: "Golfer Đang Đánh", club: "Hà Nội", hdc: 12, divisionId: "div_a" },
            { id: "p_wait", name: "Golfer Chưa Đánh", club: "Quảng Ninh", hdc: 14, divisionId: "div_a" },
            { id: "p_ob", name: "Golfer OB", club: "Hải Phòng", hdc: 14, divisionId: "div_a", excluded: true }
          ],
          scores: {
            p_done: makeHoleScores("BC", 8, 18),
            p_live: makeHoleScores("BC", 4, 9),
            p_wait: {},
            p_ob: makeHoleScores("BC", 5, 5)
          }
        }
      ]
    });

    const { rows } = ExcelService.buildStrokeScoreSummaryRows(tournament);
    const byName = new Map(rows.map((r) => [r[2], r]));
    expect(byName.get("Golfer Xong")[10]).toBe("Hoàn thành");
    expect(byName.get("Golfer Đang Đánh")[10]).toBe("Đang đánh");
    expect(byName.get("Golfer Chưa Đánh")[10]).toBe("Chưa xuất phát");
    expect(byName.get("Golfer Chưa Đánh")[6]).toBe("");
    expect(byName.get("Golfer Chưa Đánh")[7]).toBe("");
    expect(rows[rows.length - 1][2]).toBe("Golfer OB");
    expect(rows[rows.length - 1][10]).toBe("OB");
  });

  it("4. Xuất kèm sheet Dong_Doi đúng form Bảng I (Tổng sắp) & Bảng II (Chi tiết từng CLB theo bảng) khi bật Đồng Đội", async () => {
    const tournament = DataService.normalizeTournament({
      settings: {
        name: "Giải 3 CLB Nữ HP HN QN 2026",
        formatType: "stroke_net",
        courseCombo: "BC",
        activeCourseCombos: ["BC"],
        divisions: [
          { id: "div_a", name: "A", minHdc: 0, maxHdc: 14, negCutLimit: null },
          { id: "div_b", name: "B", minHdc: 15, maxHdc: 20, negCutLimit: null }
        ],
        teamCompetition: {
          enabled: true,
          title: "Giải Đồng Đội 3 CLB",
          rosterSizePerDivision: 2,
          countBestPerDivision: 1,
          divisions: [
            { code: "A", name: "Bảng A", minHdc: 0, maxHdc: 14 },
            { code: "B", name: "Bảng B", minHdc: 15, maxHdc: 20 }
          ]
        }
      },
      flights: [
        {
          id: "fl_1",
          flightNumber: 1,
          flightName: "Flight 01",
          courseCombo: "BC",
          startHole: 10,
          players: [
            { id: "hp_a1", name: "HP A1", club: "Hải Phòng", hdc: 18, divisionId: "div_b", teamDivision: "A" },
            { id: "hp_a2", name: "HP A2", club: "Hải Phòng", hdc: 12, divisionId: "div_a", teamDivision: "A" },
            { id: "hp_b1", name: "HP B1", club: "Hải Phòng", hdc: 18, divisionId: "div_b", teamDivision: "B" },
            { id: "hn_a1", name: "HN A1", club: "Hà Nội", hdc: 10, divisionId: "div_a", teamDivision: "A" },
            { id: "hn_b1", name: "HN B1", club: "Hà Nội", hdc: 16, divisionId: "div_b", teamDivision: "B" }
          ],
          scores: {
            hp_a1: makeHoleScores("BC", 14, 18), // Gross 86, HDC gốc 18 -> trần ĐĐ 14 -> Net ĐĐ 72
            hp_a2: makeHoleScores("BC", 16, 18), // Gross 88, HDC 12 -> Net ĐĐ 76 (Bỏ)
            hp_b1: makeHoleScores("BC", 18, 18), // Gross 90, HDC 18 -> Net ĐĐ 72
            hn_a1: makeHoleScores("BC", 12, 18), // Gross 84, HDC 10 -> Net ĐĐ 74
            hn_b1: makeHoleScores("BC", 18, 18)  // Gross 90, HDC 16 -> Net ĐĐ 74
          }
        }
      ]
    });

    const teamSheet = ExcelService.buildTeamScoreSummarySheet(tournament);
    expect(teamSheet).not.toBeNull();
    expect(teamSheet.merges.length).toBeGreaterThan(0);

    const flatRows = teamSheet.sheetData;
    const headerI = flatRows.find((r) => r[0] === "Hạng" && r[1] === "Đội / CLB");
    expect(headerI).toBeTruthy();

    const hpStandings = flatRows.find((r) => r[1] === "Hải Phòng" && typeof r[0] === "number");
    expect(hpStandings[0]).toBe(1);
    expect(hpStandings[4]).toBe(144); // 72 + 72
    expect(hpStandings[5]).toBe(32);  // HDC 14 + 18

    const hpA1Row = flatRows.find((r) => r[3] === "HP A1");
    expect(hpA1Row[2]).toBe(14); // HDC Tối Đa
    expect(hpA1Row[5]).toBe(18); // HDC App
    expect(hpA1Row[6]).toBe(14); // HDC Áp Dụng ĐĐ bị hạ trần
    expect(hpA1Row[7]).toBe(72); // Net Đồng Đội
    expect(hpA1Row[9]).toBe("Tính điểm");

    const hpA2Row = flatRows.find((r) => r[3] === "HP A2");
    expect(hpA2Row[9]).toBe("Bỏ (cao nhất)");

    const appendedSheets = [];
    let writtenFile = "";
    globalThis.window = {
      XLSX: {
        utils: {
          book_new: () => ({ sheets: [] }),
          aoa_to_sheet: (aoa) => ({ aoa }),
          book_append_sheet: (_wb, ws, name) => appendedSheets.push({ name, ws })
        },
        writeFile: (_wb, fileName) => {
          writtenFile = fileName;
        }
      }
    };

    const fileName = await ExcelService.downloadStrokeScoreSummary(tournament);
    expect(fileName).toBe(writtenFile);
    expect(appendedSheets.map((s) => s.name)).toEqual(["Data", "Dong_Doi"]);
    expect(appendedSheets[0].ws["!autofilter"]).toEqual({ ref: "A1:L6" });
  });

  it("5. Admin action & template HTML chứa mục 'Import / Export Excel' và nút 'Xuất excel kết quả điểm' bên trong", () => {
    expect(typeof adminActionsMixin.downloadScoreResultsExcel).toBe("function");
    expect(ADMIN_VIEW_INNER_HTML).toContain("Import / Export Excel");
    expect(ADMIN_VIEW_INNER_HTML).toContain("Xuất excel kết quả điểm");
    expect(ADMIN_VIEW_INNER_HTML).toContain("App.downloadScoreResultsExcel()");
    const excelPanelStart = ADMIN_VIEW_INNER_HTML.indexOf('id="acc-panel-excel"');
    const excelBtnIdx = ADMIN_VIEW_INNER_HTML.indexOf('id="btn-admin-excel-results"');
    expect(excelPanelStart).toBeGreaterThan(-1);
    expect(excelBtnIdx).toBeGreaterThan(excelPanelStart);
  });
});
