import { describe, it, expect } from "vitest";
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

describe("Xuất Excel Kết Quả Điểm Tổng Hợp", () => {
  it("1. Xuất đúng 12 cột, không có Mã VGA và không có cột Countback", () => {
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
            p1: makeHoleScores("BC", 10, 18) // Gross 82, HDC 12 -> Net 70, -2 Par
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
            p1: makeHoleScores("BC", 12, 18) // Gross 84, HDC 14, Net 70, +/- Par -2
          }
        }
      ]
    });

    const { sheetData } = ExcelService.buildStrokeScoreSummaryRows(tournament);
    const row = sheetData[1];
    expect(typeof row[0]).toBe("number"); // STT
    expect(typeof row[5]).toBe("number"); // HDC Sân
    expect(typeof row[6]).toBe("number"); // Gross
    expect(typeof row[7]).toBe("number"); // Net
    expect(typeof row[8]).toBe("number"); // +/- Par (số âm -2 không bị thành '-2)
    expect(typeof row[9]).toBe("number"); // Số hố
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
    // Golfer OB nằm cuối cùng và có trạng thái OB
    expect(rows[rows.length - 1][2]).toBe("Golfer OB");
    expect(rows[rows.length - 1][10]).toBe("OB");
  });

  it("4. Cột Bảng Đấu nhận cả 'A', 'a' và 'Bảng A' với isAuto = false", () => {
    const divisions = [
      { id: "div_a", name: "A", minHdc: 0, maxHdc: 14, negCutLimit: null },
      { id: "div_b", name: "B", minHdc: 15, maxHdc: 20, negCutLimit: null },
      { id: "div_c", name: "C", minHdc: 21, maxHdc: 26, negCutLimit: null }
    ];

    for (const input of ["A", "a", "Bảng A", "Bang A"]) {
      const res = StrokePlayEngine.resolveDivisionForPlayer(input, 20, divisions);
      expect(res.division.id).toBe("div_a");
      expect(res.division.name).toBe("A");
      expect(res.isAuto).toBe(false);
    }
  });

  it("5. Admin action & template HTML chứa nút 'Xuất excel kết quả điểm'", () => {
    expect(typeof adminActionsMixin.downloadScoreResultsExcel).toBe("function");
    expect(ADMIN_VIEW_INNER_HTML).toContain("Xuất excel kết quả điểm");
    expect(ADMIN_VIEW_INNER_HTML).toContain("App.downloadScoreResultsExcel()");
  });
});
