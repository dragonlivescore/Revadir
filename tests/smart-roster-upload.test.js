import { describe, it, expect } from "vitest";
import { ExcelService } from "../js/services/excel-service.js";
import { createBlankTournament } from "../js/services/data-service.js";
import { AUTO_SYS36_HDC_SENTINEL } from "../js/engines/stroke-play-engine.js";
import {
  parseSmartStartHole,
  normalizeSmartFlightLabel,
  normalizeHeaderKey,
  columnLetter
} from "../js/services/excel/smart-roster.js";

const strokeTournament = (extra = {}) =>
  createBlankTournament({
    name: "Giải Test Upload BTC",
    formatType: "stroke_net",
    courseCombo: "AB",
    activeCourseCombos: ["AB", "BC", "CA"],
    adminPin: "999999",
    ...extra
  });

const merge = (r1, c1, r2, c2) => ({ s: { r: r1, c: c1 }, e: { r: r2, c: c2 } });

function runSmart(sheets, tournament = strokeTournament(), fileName = "DS_BTC.xlsx") {
  const session = ExcelService.createSmartRosterSession({ fileName, sheets }, tournament);
  const result = ExcelService.parseSmartRosterSession(session, tournament);
  return { session, result, tournament };
}

/** Lưới 12 cột: banner gộp 7 dòng đầu + bảng thống kê size áo bên phải (cột M..R). */
function bannerRows() {
  const rows = [];
  for (let r = 0; r < 7; r++) {
    const row = new Array(18).fill("");
    if (r === 0) row[0] = "GIẢI GOLF HẢI PHÒNG ĐỎ MỞ RỘNG";
    if (r === 2) row[0] = "DANH SÁCH GOLFER THAM DỰ - SÁNG 6H30";
    row[12] = ["Size", "S", "M", "L", "XL", "Tổng", ""][r];
    row[13] = ["SL", "5", "10", "8", "2", "25", ""][r];
    row[15] = ["Bảng", "A", "B", "C", "KM", "", ""][r];
    row[16] = ["Số", "4", "4", "3", "1", "", ""][r];
    rows.push(row);
  }
  return rows;
}

describe("Upload danh sách golfer thông minh — nhận diện cột & ô merge", () => {
  it("1. Bỏ qua banner gộp 7 dòng + bảng phụ size áo, bắt đúng header ở dòng 8", () => {
    const rows = [
      ...bannerRows(),
      ["STT", "Fly", "Hố", "Họ và tên", "VGA", "HDC", "Bảng", "Size áo", "SĐT"],
      ["1", "1", "1", "Nguyễn Văn An", "0123", "12", "A", "L", "0912345678"],
      ["2", "1", "1", "Trần Văn Bình", "0456", "18", "B", "M", "0987654321"],
      ["3", "2", "2", "Lê Thị Cúc", "0789", "26", "C", "S", "0901234567"]
    ];
    const { session, result } = runSmart([
      { name: "Sheet1", rows, merges: [merge(0, 0, 0, 11), merge(2, 0, 2, 11)] }
    ]);
    expect(session.headerRowIdx).toBe(7);
    expect(session.mapping.name).toBe(3);
    expect(session.mapping.flight).toBe(1);
    expect(session.mapping.startHole).toBe(2);
    expect(session.mapping.vga).toBe(4);
    expect(session.mapping.hdc).toBe(5);
    expect(session.mapping.division).toBe(6);
    expect(result.valid).toBe(true);
    expect(result.totalFlights).toBe(2);
    expect(result.totalGolfers).toBe(3);
    expect(result.flights[0].players.map((p) => p.vga)).toEqual(["0123", "0456"]);
    expect(result.flights[0].startHole).toBe(1);
    expect(result.flights[1].startHole).toBe(2);
    expect(result.columns.find((c) => c.index === 3).letter).toBe("D");
  });

  it("2. Giải nén ô gộp Fly & Hố với nhóm 3/4/5 người, Shotgun 10A/10B và tiền tố C1", () => {
    const header = ["STT", "Fly", "Hố", "Họ và tên", "VGA", "HDC", "Bảng"];
    const names = [
      "Golfer 01", "Golfer 02", "Golfer 03",
      "Golfer 04", "Golfer 05", "Golfer 06", "Golfer 07",
      "Golfer 08", "Golfer 09", "Golfer 10", "Golfer 11", "Golfer 12"
    ];
    const rows = [["DANH SÁCH GOLFER", "", "", "", "", "", ""], header];
    names.forEach((n, i) => {
      const r = rows.length;
      const isTop = r === 2 || r === 5 || r === 9;
      const fly = r === 2 ? "Fly 1" : r === 5 ? "Fly 2" : r === 9 ? "Fly 3" : "";
      const hole = r === 2 ? "10A" : r === 5 ? "10B" : r === 9 ? "C1" : "";
      rows.push([String(i + 1), isTop ? fly : "", isTop ? hole : "", n, `V${i + 1}`, String(10 + i), ""]);
    });
    const merges = [
      merge(0, 0, 0, 6),
      merge(2, 1, 4, 1), merge(2, 2, 4, 2),
      merge(5, 1, 8, 1), merge(5, 2, 8, 2),
      merge(9, 1, 13, 1), merge(9, 2, 13, 2)
    ];
    const { result } = runSmart([{ name: "Danh sách", rows, merges }]);
    expect(result.valid).toBe(true);
    expect(result.flights.map((f) => f.flightName)).toEqual(["Flight 01", "Flight 02", "Flight 03"]);
    expect(result.flights.map((f) => f.players.length)).toEqual([3, 4, 5]);
    expect(result.flights.map((f) => f.startHole)).toEqual([10, 10, 19]);
    expect(result.flights[2].courseCombo).toBe("BC");
    expect(result.smart.mergeFillCounts.flight).toBe(9);
    expect(result.smart.holeLabels["Flight 01"]).toBe("10A");
    expect(result.warnings.some((w) => w.includes("5 golfer"))).toBe(true);
  });

  it("3. Không merge nhưng để trống Fly (ffill) + dừng ở dòng TỔNG CỘNG / GHI CHÚ", () => {
    const rows = [
      ["No", "Flight", "Player Name", "HDC", "Tee Time"],
      ["1", "F01", "Phạm Tuấn   Hiệp ", "10", "6h30"],
      ["2", "", "Hoàng Minh", "11", ""],
      ["3", "", "Vũ Lan", "12", ""],
      ["", "", "", "", ""],
      ["4", "F02", "Đỗ Hùng", "20", "6h38"],
      ["5", "", "Tống Văn Nam", "21", ""],
      ["", "TỔNG CỘNG: 5 golfer", "", "", ""],
      ["", "", "GHI CHÚ: có mặt trước 30 phút", "", ""],
      ["6", "", "Không Được Đọc", "5", ""]
    ];
    const { result } = runSmart([{ name: "Sheet1", rows, merges: [] }]);
    expect(result.valid).toBe(true);
    expect(result.totalGolfers).toBe(5);
    expect(result.flights.map((f) => f.players.length)).toEqual([3, 2]);
    expect(result.flights[0].players[0].name).toBe("Phạm Tuấn Hiệp");
    expect(result.flights[1].players[1].name).toBe("Tống Văn Nam");
    expect(result.flights[0].teeTime).toBe("06:30");
    expect(result.flights[1].teeTime).toBe("06:38");
    expect(result.smart.ffillCount).toBe(3);
    expect(result.smart.footerLine).toBe(8);
  });

  it("4. Cột MÃ NHẬP ĐIỂM cá nhân không bị nhận làm PIN; mã PIN khác nhau trong 1 Flight bị bỏ qua", () => {
    const rows = [
      ["Fly", "Họ và tên", "HDC", "Mã nhập điểm"],
      ["1", "A Một", "10", "001"],
      ["1", "B Hai", "11", "002"],
      ["2", "C Ba", "12", "003"],
      ["2", "D Bốn", "13", "004"]
    ];
    const { session, result } = runSmart([{ name: "S", rows, merges: [] }]);
    expect(session.mapping.pin).toBe(-1);
    expect(result.valid).toBe(true);
    expect(result.flights.map((f) => f.pin)).toEqual(["101", "102"]);

    const rowsPin = rows.map((r, i) => (i === 0 ? ["Fly", "Họ và tên", "HDC", "Mã PIN"] : r));
    const res2 = runSmart([{ name: "S", rows: rowsPin, merges: [] }]).result;
    expect(res2.valid).toBe(true);
    expect(res2.smart.pinDropped).toBe(true);
    expect(res2.flights.map((f) => f.pin)).toEqual(["101", "102"]);
  });

  it("5. HDC trống / '-' / N/A và file không có cột HDC → Sys36; Bảng = KM → Khách mời", () => {
    const rows = [
      ["Fly", "Họ và tên", "HDC", "Bảng", "CLB"],
      ["1", "Golfer Một", "", "", "HN Queen"],
      ["1", "Golfer Hai", "-", "", ""],
      ["1", "Golfer Ba", "N/A", "KM", ""],
      ["1", "Golfer Bốn", "15,4", "A", "QN Ladies"]
    ];
    const { result } = runSmart([{ name: "S", rows, merges: [] }]);
    expect(result.valid).toBe(true);
    const players = result.flights[0].players;
    expect(players.slice(0, 3).every((p) => p.hdc === AUTO_SYS36_HDC_SENTINEL)).toBe(true);
    expect(players[3].hdc).toBe(15);
    expect(players[2].club).toBe("KM");
    expect(result.smart.sys36Count).toBe(3);
    expect(result.smart.guestTagCount).toBe(1);

    const noHdcRows = [
      ["Fly", "Tên golfer"],
      ["1", "Golfer X"],
      ["1", "Golfer Y"]
    ];
    const res2 = runSmart([{ name: "S", rows: noHdcRows, merges: [] }]).result;
    expect(res2.valid).toBe(true);
    expect(res2.flights[0].players.every((p) => p.hdc === AUTO_SYS36_HDC_SENTINEL)).toBe(true);
  });

  it("6. Đổi ánh xạ cột thủ công trên Modal Preview → parse lại chính xác", () => {
    const tournament = strokeTournament();
    const rows = [
      ["Fly", "Họ và tên", "HDC", "Ghi chú 1"],
      ["1", "Golfer Một", "10", "OPG Club"],
      ["1", "Golfer Hai", "12", "HP Ladies"]
    ];
    const session = ExcelService.createSmartRosterSession({ fileName: "x.xlsx", sheets: [{ name: "S", rows }] }, tournament);
    expect(session.mapping.club).toBe(-1);
    const before = ExcelService.parseSmartRosterSession(session, tournament);
    expect(before.flights[0].players[0].club).toBe("");

    const next = ExcelService.updateSmartRosterMapping(session, "club", 3);
    const after = ExcelService.parseSmartRosterSession(next, tournament);
    expect(after.flights[0].players.map((p) => p.club)).toEqual(["OPG Club", "HP Ladies"]);

    // Gán cột HDC sang trường VGA → HDC tự gỡ (mỗi cột chỉ thuộc 1 trường)
    const swapped = ExcelService.updateSmartRosterMapping(next, "vga", 2);
    expect(swapped.mapping.hdc).toBe(-1);
    const res3 = ExcelService.parseSmartRosterSession(swapped, tournament);
    expect(res3.flights[0].players[0].vga).toBe("10");
    expect(res3.flights[0].players[0].hdc).toBe(AUTO_SYS36_HDC_SENTINEL);
  });

  it("7. Danh sách phẳng không có Fly/khối gộp Hố → chia mặc định 4 golfer, đổi sang 3 golfer/Flight", () => {
    const tournament = strokeTournament();
    const rows = [["STT", "Họ và tên", "HDC"]];
    for (let i = 1; i <= 9; i++) rows.push([String(i), `Golfer ${i}`, String(i)]);
    const session = ExcelService.createSmartRosterSession({ fileName: "x.csv", sheets: [{ name: "CSV", rows }] }, tournament);
    const r4 = ExcelService.parseSmartRosterSession(session, tournament);
    expect(r4.smart.groupingMode).toBe("chunk");
    expect(r4.flights.map((f) => f.players.length)).toEqual([4, 4, 1]);
    const r3 = ExcelService.parseSmartRosterSession(ExcelService.updateSmartRosterGroupSize(session, 3), tournament);
    expect(r3.flights.map((f) => f.players.length)).toEqual([3, 3, 3]);
  });

  it("8. Không có cột Fly nhưng gộp ô cột Hố → mỗi khối gộp là 1 Flight", () => {
    const rows = [
      ["Hố", "Họ và tên", "HDC"],
      ["1", "G1", "10"],
      ["", "G2", "10"],
      ["", "G3", "10"],
      ["2", "G4", "10"],
      ["", "G5", "10"]
    ];
    const { result } = runSmart([{ name: "S", rows, merges: [merge(1, 0, 3, 0), merge(4, 0, 5, 0)] }]);
    expect(result.smart.groupingMode).toBe("hole");
    expect(result.flights.map((f) => f.players.length)).toEqual([3, 2]);
    expect(result.flights.map((f) => f.startHole)).toEqual([1, 2]);
  });

  it("9. Tự chọn sheet dữ liệu, bỏ qua sheet Hướng dẫn; hỗ trợ cột Họ + Tên tách riêng", () => {
    const guide = { name: "Huong_Dan", rows: [["Họ và tên", "HDC"], ["Mẫu", "1"]] };
    const blank = { name: "Ghi chú", rows: [["Ghi chú chung"], ["..."]] };
    const data = {
      name: "Danh sách",
      rows: [
        ["Fly", "Họ", "Tên", "HDC"],
        ["1", "Nguyễn Văn", "An", "9"],
        ["1", "Trần", "Bình", "10"]
      ]
    };
    const { session, result } = runSmart([guide, blank, data]);
    expect(session.sheets.map((s) => s.name)).toEqual(["Ghi chú", "Danh sách"]);
    expect(session.sheetIdx).toBe(1);
    expect(session.mapping.namePrefix).toBe(1);
    expect(session.mapping.name).toBe(2);
    expect(result.flights[0].players.map((p) => p.name)).toEqual(["Nguyễn Văn An", "Trần Bình"]);
  });

  it("10. Giải mã Hố xuất phát & chuẩn hóa nhãn Flight", () => {
    expect(parseSmartStartHole("10")?.hole).toBe(10);
    expect(parseSmartStartHole("Hố 10")?.hole).toBe(10);
    expect(parseSmartStartHole("Hole 10")?.hole).toBe(10);
    expect(parseSmartStartHole("#10")?.hole).toBe(10);
    expect(parseSmartStartHole("18B")).toMatchObject({ hole: 18, lane: "B" });
    expect(parseSmartStartHole("1A")).toMatchObject({ hole: 1, lane: "A" });
    expect(parseSmartStartHole("A1")?.hole).toBe(1);
    expect(parseSmartStartHole("B1")?.hole).toBe(10);
    expect(parseSmartStartHole("C9")?.hole).toBe(27);
    expect(parseSmartStartHole("abc")).toBeNull();
    expect(parseSmartStartHole("")).toBeNull();

    ["1", "01", "F1", "F01", "Fly 1", "FLY 01", "Flight 1", "Group 1", "Nhóm 1"].forEach((l) => {
      expect(normalizeSmartFlightLabel(l).name).toBe("Flight 01");
    });
    expect(normalizeSmartFlightLabel("VIP A").name).toBe("VIP A");
    expect(normalizeHeaderKey("HỌ VÀ\nTÊN")).toBe("ho va ten");
    expect(columnLetter(0)).toBe("A");
    expect(columnLetter(27)).toBe("AB");
  });

  it("11. Sắp xếp Flight theo số tự nhiên (1, 2, 10 — không phải 1, 10, 2)", () => {
    const rows = [["Fly", "Họ và tên"], ["10", "G10"], ["2", "G2"], ["1", "G1"]];
    const { result } = runSmart([{ name: "S", rows }]);
    expect(result.flights.map((f) => f.flightName)).toEqual(["Flight 01", "Flight 02", "Flight 10"]);
    expect(result.flights.map((f) => f.pin)).toEqual(["101", "102", "103"]);
  });

  it("12. Giải Đối Kháng: giải nén ô gộp Ngày / Hố và nhận cột Đội A / Đội B", () => {
    const tournament = createBlankTournament({ name: "Match", formatType: "match_up_cap", courseCombo: "AB" });
    const rows = [
      ["LỊCH THI ĐẤU", "", "", "", ""],
      ["Ngày", "Số trận", "Hố", "Đội A", "Đội B"],
      ["Ngày 1", "1", "1", "An", "Bình"],
      ["", "2", "", "Cúc", "Dũng"]
    ];
    const { session, result } = runSmart(
      [{ name: "S", rows, merges: [merge(2, 0, 3, 0), merge(2, 2, 3, 2)] }],
      tournament
    );
    expect(session.mode).toBe("match");
    expect(session.headerRowIdx).toBe(1);
    expect(result.importKind).toBe("match_roster");
    expect(result.valid).toBe(true);
    expect(result.totalMatches).toBe(2);
    expect(result.matches.every((m) => m.day === 1)).toBe(true);
  });

  it("13. Không tìm thấy cột Họ tên → báo lỗi rõ ràng, không ném exception", () => {
    const { result } = runSmart([{ name: "S", rows: [["A", "B"], ["1", "2"]] }]);
    expect(result.valid).toBe(false);
    expect(result.errors.length).toBeGreaterThan(0);
  });
});
