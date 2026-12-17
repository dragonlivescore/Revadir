import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { ExcelService } from "../js/services/excel-service.js";
import { DataService, createBlankTournament } from "../js/services/data-service.js";
import { AUTO_SYS36_HDC_SENTINEL, isGuestGolfer } from "../js/engines/stroke-play-engine.js";
import { App } from "../js/main.js";
import { adminExcelPinsMixin } from "../js/app/admin/excel-pins.js";
import { applyAdminBrandingWrappers } from "../js/app/admin/branding-actions.js";
import { navigationMixin } from "../js/app/navigation.js";
import { adminSmartUploadMixin } from "../js/ui/admin/smart-upload-view.js";
import { parseCsvText } from "../js/services/excel/schema.js";
import {
  parseSmartStartHole,
  normalizeSmartFlightLabel,
  normalizeHeaderKey,
  columnLetter,
  extractSmartSheetsFromWorkbook
} from "../js/services/excel/smart-roster.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");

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

function createMemoryStorage() {
  const store = new Map();
  return {
    get length() {
      return store.size;
    },
    key: (idx) => Array.from(store.keys())[idx] ?? null,
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k)
  };
}

describe("Hồi quy 10 lỗi Critical — Upload danh sách golfer", () => {
  const origLocalStorage = globalThis.localStorage;
  const origDocument = globalThis.document;
  const origWindow = globalThis.window;
  const origFileReader = globalThis.FileReader;

  beforeEach(() => {
    globalThis.localStorage = createMemoryStorage();
  });

  afterEach(() => {
    globalThis.localStorage = origLocalStorage;
    globalThis.document = origDocument;
    globalThis.window = origWindow;
    globalThis.FileReader = origFileReader;
    DataService._pendingFlightClubsMap = null;
    vi.restoreAllMocks();
  });

  it("C1 & C2. Append nối thêm Flight không bị kẹt trùng PIN 101, cấp lại player.id mới và giữ nguyên CLB golfer cũ", async () => {
    const base = strokeTournament();
    base.flights = [
      {
        id: "fl_01",
        order: 1,
        day: 1,
        flightNumber: 1,
        flightName: "Flight 01",
        pin: "101",
        courseCombo: "AB",
        startHole: 1,
        players: [{ id: "p1_f1_1", name: "Golfer Cũ", vga: "001", club: "HN Queen", hdc: 12 }],
        scores: { p1_f1_1: { 1: 4 } }
      }
    ];
    const normalized = DataService.normalizeTournament(base);
    DataService.mode = "local";
    DataService.engine = "local";
    DataService.tournamentSlug = "test-append";
    DataService.authStatus.isSystemAdmin = true;
    DataService.clientContext.adminUnlocked = true;
    DataService._currentData = normalized;
    DataService.writeLocal(normalized);

    const toasts = [];
    const app = applyAdminBrandingWrappers({
      ...adminExcelPinsMixin,
      state: { tournament: normalized, currentSlug: "test-append", view: "admin", pendingExcelImport: null },
      showToast: (m) => toasts.push(m),
      captureSnapshot: vi.fn()
    });

    // File không có cột PIN → tự sinh PIN 101, 102 trong preview
    const parsed = runSmart(
      [
        {
          name: "S",
          rows: [
            ["Fly", "Họ và tên", "HDC", "CLB"],
            ["1", "Golfer Mới 1", "10", "OPG"],
            ["2", "Golfer Mới 2", "15", ""]
          ]
        }
      ],
      normalized
    ).result;
    expect(parsed.flights.map((f) => f.pin)).toEqual(["101", "102"]);
    expect(parsed.flights.every((f) => f.pinAutoGenerated === true)).toBe(true);

    app.state.pendingExcelImport = parsed;
    await app.applyPendingExcelImport("append");

    expect(DataService._currentData.flights).toHaveLength(3);
    expect(DataService._currentData.flights[0].players[0].id).toBe("p1_f1_1");
    expect(DataService._currentData.flights[0].players[0].club).toBe("HN Queen");
    expect(DataService._currentData.flights[1].pin).toBe("102");
    expect(DataService._currentData.flights[2].pin).toBe("103");
    expect(DataService._currentData.flights[1].players[0].id).not.toBe("p1_f1_1");
    expect(DataService._currentData.flights[1].players[0].club).toBe("OPG");
    expect(toasts.some((t) => t.includes("Đã nối thêm 2 Flight"))).toBe(true);

    // PIN tường minh trùng 101 vẫn bị chặn đúng quy tắc
    const explicitConflict = runSmart(
      [
        {
          name: "S",
          rows: [
            ["Fly", "Mã PIN", "Họ và tên", "HDC"],
            ["1", "101", "Golfer Trùng PIN", "12"]
          ]
        }
      ],
      DataService._currentData
    ).result;
    app.state.tournament = DataService._currentData;
    app.state.pendingExcelImport = explicitConflict;
    await app.applyPendingExcelImport("append");
    expect(DataService._currentData.flights).toHaveLength(3);
    expect(toasts.some((t) => t.includes('Mã PIN "101" bị trùng'))).toBe(true);
  });

  it("C3. Match Play chuẩn hóa cột Hố (10A/B1/Hố 18), Giờ xuất phát, HDC Đội A đứng trước và dòng footer", () => {
    const t1 = createBlankTournament({ name: "Match", formatType: "match_up_cap", courseCombo: "AB", activeCourseCombos: ["AB", "BC", "CA"] });
    const r1 = runSmart(
      [
        {
          name: "S",
          rows: [
            ["Ngày", "Trận", "Hố", "Giờ xuất phát", "HDC Đội A", "Đội A", "Đội B", "HDC Đội B"],
            ["Ngày 1", "1", "10A", "06:30", "10", "Nguyễn An", "Trần Bình", "12"],
            ["", "2", "B1", "06:38", "8", "Lê Cúc", "Phạm Dũng", "9"],
            ["", "3", "Hố 18", "06:46", "6", "Đỗ Em", "Vũ Giang", "7"],
            ["", "", "", "", "", "", "TỔNG CỘNG: 3 trận", ""]
          ]
        }
      ],
      t1
    ).result;
    expect(r1.valid).toBe(true);
    expect(r1.totalMatches).toBe(3);
    expect(r1.matches.map((m) => m.startHole)).toEqual([10, 10, 18]);
    expect(r1.matches[0].teeTime).toBe("06:30");
    expect(r1.matches[0].teamAPlayers[0]).toEqual({ name: "Nguyễn An", hdc: 10 });
    expect(r1.matches[0].teamBPlayers[0]).toEqual({ name: "Trần Bình", hdc: 12 });

    const t2 = createBlankTournament({
      name: "Tiger vs Lion",
      formatType: "match_up_cap",
      teamAName: "Tiger",
      teamBName: "Lion"
    });
    const r2 = runSmart(
      [
        {
          name: "S",
          rows: [
            ["Trận", "Tiger", "HDC Tiger", "Lion", "HDC Lion"],
            ["1", "Hoàng A", "11", "Ngô B", "14"]
          ]
        }
      ],
      t2
    ).result;
    expect(r2.valid).toBe(true);
    expect(r2.matches[0].teamAPlayers[0]).toEqual({ name: "Hoàng A", hdc: 11 });
    expect(r2.matches[0].teamBPlayers[0]).toEqual({ name: "Ngô B", hdc: 14 });
  });

  it("C4. Zombie modal & async race: chuyển giải/rời admin đóng modal; upload dở khi rời giải không bật lại modal", async () => {
    const classSet = new Set(["hidden"]);
    const modalEl = {
      classList: {
        add: (c) => classSet.add(c),
        remove: (c) => classSet.delete(c),
        contains: (c) => classSet.has(c)
      }
    };
    const bodyEl = { innerHTML: "" };
    globalThis.document = {
      title: "",
      querySelector: () => null,
      getElementById: (id) =>
        id === "modal-smart-roster-upload" ? modalEl : id === "modal-smart-roster-upload-body" ? bodyEl : null
    };

    const app = {
      ...navigationMixin,
      ...adminExcelPinsMixin,
      state: {
        view: "admin",
        currentSlug: "giai-a",
        tournament: strokeTournament(),
        smartRosterUpload: { fileName: "a.xlsx" },
        expandedGolferIds: new Set()
      },
      showToast: vi.fn()
    };
    modalEl.classList.remove("hidden");
    bodyEl.innerHTML = "<div>Preview</div>";

    app._resetTournamentSessionState();
    expect(app.state.smartRosterUpload).toBeNull();
    expect(modalEl.classList.contains("hidden")).toBe(true);
    expect(bodyEl.innerHTML).toBe("");

    // Test race condition khi rời giải trong lúc đọc file
    let resolveRead;
    vi.spyOn(ExcelService, "readSmartRosterFile").mockImplementation(
      () => new Promise((resolve) => { resolveRead = resolve; })
    );
    app.state.tournament = strokeTournament();
    app.state.currentSlug = "giai-a";
    app.state.view = "admin";
    const input = { files: [{ name: "chậm.xlsx", size: 100 }], value: "fake" };
    const uploadPromise = app.handleSmartRosterUpload({ target: input });
    expect(input.value).toBe("");

    // Đợi tới khi readSmartRosterFile được gọi rồi đổi sang giải B
    await vi.waitFor(() => expect(typeof resolveRead).toBe("function"), { timeout: 5000 });
    app.state.currentSlug = "giai-b";
    resolveRead(ExcelService.createSmartRosterSession({ fileName: "chậm.xlsx", sheets: [] }, strokeTournament()));
    await uploadPromise;

    expect(app.state.smartRosterUpload).toBeNull();
    expect(modalEl.classList.contains("hidden")).toBe(true);
  });

  it("C5. Quét hết 35 dòng bỏ qua dòng metadata và bắt chuẩn header gộp 2 dòng (Stroke & Match Play)", () => {
    const strokeRows = [
      ["Tên:", "Giải Golf Mở Rộng", "CLB:", "Dragon"],
      ["", "", "", "", "", "", "", ""],
      ["STT", "Fly", "Hố", "Khách hàng", "", "", "Handicap", ""],
      ["", "", "", "Họ đệm", "Tên", "VGA", "Index", "Sân"],
      ["1", "1", "1", "Nguyễn Văn", "An", "1001", "14.2", "15"]
    ];
    const strokeRes = runSmart([
      {
        name: "S",
        rows: strokeRows,
        merges: [
          merge(2, 0, 3, 0),
          merge(2, 1, 3, 1),
          merge(2, 2, 3, 2),
          merge(2, 3, 2, 5),
          merge(2, 6, 2, 7)
        ]
      }
    ]);
    expect(strokeRes.session.headerRowIdx).toBe(3);
    expect(strokeRes.result.valid).toBe(true);
    expect(strokeRes.result.totalGolfers).toBe(1);
    expect(strokeRes.result.flights[0].players[0].name).toBe("Nguyễn Văn An");
    expect(strokeRes.result.flights[0].players[0].hdc).toBe(15);

    const matchTournament = createBlankTournament({ name: "M", formatType: "match_up_cap" });
    const matchRows = [
      ["Ngày", "Trận", "Đội A", "", "Đội B", ""],
      ["", "", "Golfer", "HDC", "Golfer", "HDC"],
      ["Ngày 1", "1", "An", "10", "Bình", "12"]
    ];
    const matchRes = runSmart(
      [{ name: "M", rows: matchRows, merges: [merge(0, 0, 1, 0), merge(0, 1, 1, 1), merge(0, 2, 0, 3), merge(0, 4, 0, 5)] }],
      matchTournament
    );
    expect(matchRes.session.headerRowIdx).toBe(1);
    expect(matchRes.result.valid).toBe(true);
    expect(matchRes.result.totalMatches).toBe(1);
    expect(matchRes.result.matches[0].teamAPlayers[0]).toEqual({ name: "An", hdc: 10 });
  });

  it("C6. extractSmartSheetsFromWorkbook cắt !ref định dạng thừa A1:L1048576 và bỏ qua sheet dữ liệu quá giới hạn", () => {
    const mockXlsx = {
      utils: {
        decode_range: (ref) => {
          if (ref === "A1:E1048576") return { s: { r: 0, c: 0 }, e: { r: 1048575, c: 4 } };
          return { s: { r: 0, c: 0 }, e: { r: 5000, c: 2 } };
        },
        decode_cell: (addr) => {
          const m = addr.match(/^([A-Z]+)(\d+)$/);
          return { r: parseInt(m[2], 10) - 1, c: m[1].charCodeAt(0) - 65 };
        },
        sheet_to_json: (_ws, opts) => {
          expect(opts.range.e.r).toBeLessThan(20);
          return [
            ["Fly", "Họ và tên", "HDC"],
            ["1", "Nguyễn An", "12"]
          ];
        }
      }
    };
    const wb = {
      SheetNames: ["HopLe", "QuaDai"],
      Sheets: {
        HopLe: { "!ref": "A1:E1048576", A1: { v: "Fly" }, B1: { v: "Họ và tên" }, C2: { v: "12" } },
        QuaDai: { "!ref": "A1:C5001", A1: { v: "Fly" }, B3500: { v: "Golfer 3500" } }
      }
    };
    const extracted = extractSmartSheetsFromWorkbook(wb, mockXlsx);
    expect(extracted[0].rows).toHaveLength(2);
    expect(extracted[1].oversizedRowCount).toBe(3500);

    const callerWarnings = [];
    const session = ExcelService.createSmartRosterSession({ fileName: "big.xlsx", sheets: extracted, warnings: callerWarnings }, strokeTournament());
    expect(callerWarnings).toHaveLength(0);
    expect(session.sheets).toHaveLength(1);
    expect(session.warnings.some((w) => w.includes("QuaDai") && w.includes("vượt giới hạn"))).toBe(true);
  });

  it("C7. Bảng = KM kèm tên CLB riêng → chuyển club thành KM để giữ cờ isGuestGolfer", () => {
    const rows = [
      ["Fly", "Họ và tên", "HDC", "Bảng", "CLB"],
      ["1", "Khách VIP", "14", "KM", "CLB Hà Nội"]
    ];
    const { result } = runSmart([{ name: "S", rows }]);
    expect(result.valid).toBe(true);
    const p = result.flights[0].players[0];
    expect(p.club).toBe("KM");
    expect(isGuestGolfer(p)).toBe(true);
    expect(result.warnings.some((w) => w.includes("chuyển CLB thành \"KM\""))).toBe(true);
  });

  it("C8. isFooterRow bắt chuẩn 'TỔNG CỘNG' cạnh ô số đếm và 'TONG CONG' không dấu, nhưng giữ 'Tổng GĐ' & 'Tống'", () => {
    const rows = [
      ["STT", "Fly", "Họ và tên", "HDC"],
      ["1", "1", "Tống Văn Nam", "10"],
      ["2", "1", "Tổng GĐ Nguyễn Văn A", "12"],
      ["", "TỔNG CỘNG", "2 người", ""],
      ["", "", "Trưởng ban tổ chức", ""],
      ["3", "2", "Không Được Đọc", "14"]
    ];
    const res1 = runSmart([{ name: "S", rows }]).result;
    expect(res1.totalGolfers).toBe(2);
    expect(res1.flights[0].players.map((p) => p.name)).toEqual(["Tống Văn Nam", "Tổng GĐ Nguyễn Văn A"]);
    expect(res1.smart.footerLine).toBe(4);

    const res2 = runSmart([
      {
        name: "S",
        rows: [
          ["Fly", "Họ và tên"],
          ["1", "An"],
          ["", "TONG CONG"],
          ["2", "Bình"]
        ]
      }
    ]).result;
    expect(res2.totalGolfers).toBe(1);
  });

  it("C9. Ưu tiên Course HDC / HDC Sân hơn HDC Index và không để cột Index (STT) cướp cột HDC", () => {
    const r1 = runSmart([
      {
        name: "S",
        rows: [
          ["Fly", "Họ và tên", "HDC Index", "Course HDC"],
          ["1", "An", "12.4", "15"]
        ]
      }
    ]);
    expect(r1.session.mapping.hdc).toBe(3);
    expect(r1.result.flights[0].players[0].hdc).toBe(15);

    const r2 = runSmart([
      {
        name: "S",
        rows: [
          ["Index", "Fly", "Họ và tên", "HDC"],
          ["1", "1", "An", "18"],
          ["2", "1", "Bình", "20"],
          ["3", "1", "Cúc", "22"]
        ]
      }
    ]);
    expect(r2.session.mapping.hdc).toBe(3);
    expect(r2.result.flights[0].players.map((p) => p.hdc)).toEqual([18, 20, 22]);
  });

  it("C10. Giữ check xung đột Cụm sân/Hố trong 1 Flight; gom Flight theo cột Hố không merge & Shotgun không liền kề", () => {
    const conflictCourse = runSmart([
      {
        name: "S",
        rows: [
          ["Fly", "Cụm sân", "Hố", "Họ và tên", "HDC"],
          ["1", "AB", "1", "An", "10"],
          ["1", "BC", "1", "Bình", "12"]
        ]
      }
    ]).result;
    expect(conflictCourse.valid).toBe(false);
    expect(conflictCourse.errors.some((e) => e.includes("2 cụm sân khác nhau"))).toBe(true);

    const conflictHole = runSmart([
      {
        name: "S",
        rows: [
          ["Fly", "Hố", "Họ và tên", "HDC"],
          ["1", "1", "An", "10"],
          ["1", "10", "Bình", "12"]
        ]
      }
    ]).result;
    expect(conflictHole.warnings.some((w) => w.includes("nhiều Hố xuất phát khác nhau"))).toBe(true);

    const unmergedHoles = runSmart([
      {
        name: "S",
        rows: [
          ["Hố", "Họ và tên", "HDC"],
          ["1", "G1", "10"],
          ["1", "G2", "11"],
          ["1", "G3", "12"],
          ["2", "G4", "13"],
          ["2", "G5", "14"],
          ["2", "G6", "15"]
        ]
      }
    ]).result;
    expect(unmergedHoles.smart.groupingMode).toBe("hole");
    expect(unmergedHoles.flights.map((f) => f.players.length)).toEqual([3, 3]);
    expect(unmergedHoles.flights.map((f) => f.startHole)).toEqual([1, 2]);

    const interleavedShotgun = runSmart([
      {
        name: "S",
        rows: [
          ["Hố", "Họ và tên", "HDC"],
          ["10A", "A1", "10"],
          ["10B", "B1", "10"],
          ["10A", "A2", "10"],
          ["10B", "B2", "10"]
        ]
      }
    ]).result;
    expect(interleavedShotgun.flights).toHaveLength(2);
    expect(interleavedShotgun.flights.map((f) => f.players.length)).toEqual([2, 2]);
  });
});

describe("Hồi quy 11 lỗi Moderate & 7 điểm Minor — Upload danh sách golfer", () => {
  const origLocalStorage = globalThis.localStorage;
  const origDocument = globalThis.document;
  const origWindow = globalThis.window;
  const origFileReader = globalThis.FileReader;

  beforeEach(() => {
    globalThis.localStorage = createMemoryStorage();
  });

  afterEach(() => {
    globalThis.localStorage = origLocalStorage;
    globalThis.document = origDocument;
    globalThis.window = origWindow;
    globalThis.FileReader = origFileReader;
    DataService._pendingFlightClubsMap = null;
    vi.restoreAllMocks();
  });

  it("M1, M2, M3, M4. Ghost Preview được dọn khi lỗi, Snapshot không nhiễm CLB mới/PIN lỗi, dropdown race & modal lock khi submitting", async () => {
    const t = strokeTournament();
    t.flights = [
      {
        id: "fl_01",
        order: 1,
        day: 1,
        flightNumber: 1,
        flightName: "Flight 01",
        pin: "101",
        courseCombo: "AB",
        startHole: 1,
        players: [{ id: "p_old", name: "Golfer Cũ", club: "CLB Cũ", hdc: 10 }],
        scores: {}
      }
    ];
    const normalized = DataService.normalizeTournament(t);
    DataService.mode = "local";
    DataService.engine = "local";
    DataService.tournamentSlug = "m-test";
    DataService.authStatus.isSystemAdmin = true;
    DataService.clientContext.adminUnlocked = true;
    DataService._currentData = normalized;
    DataService.writeLocal(normalized);

    const previewBox = { innerHTML: "OLD_PREVIEW", classList: { add: vi.fn(), remove: vi.fn() } };
    const modalEl = { classList: { add: vi.fn(), remove: vi.fn(), contains: () => false } };
    const modalBodyEl = { innerHTML: "" };
    globalThis.document = {
      getElementById: (id) =>
        id === "excel-import-preview"
          ? previewBox
          : id === "modal-smart-roster-upload"
            ? modalEl
            : id === "modal-smart-roster-upload-body"
              ? modalBodyEl
              : null
    };

    const snapshots = [];
    const renderPreviewCalls = [];
    const app = applyAdminBrandingWrappers({
      ...adminExcelPinsMixin,
      state: {
        tournament: normalized,
        currentSlug: "m-test",
        view: "admin",
        pendingExcelImport: {
          valid: true,
          fileName: "old.xlsx",
          importKind: "pins_only",
          changes: [],
          changedCount: 0
        },
        smartRosterUpload: null
      },
      showToast: vi.fn(),
      captureSnapshot: (label) => {
        snapshots.push({ label, pendingClubs: DataService._pendingFlightClubsMap, club: app.state.tournament.flights[0].players[0].club });
      }
    });

    // Chặn lỗi remote để test Ghost Preview & snapshot
    vi.spyOn(DataService, "setFullTournament").mockRejectedValueOnce(new Error("Mạng lỗi"));
    const parsed = runSmart(
      [{ name: "S", rows: [["Fly", "Họ và tên", "HDC", "CLB"], ["1", "Golfer Mới", "12", "CLB Mới"]] }],
      normalized
    ).result;
    app.state.smartRosterUpload = { fileName: "new.xlsx", mode: "replace", submitting: false, result: parsed };

    await app.applySmartRosterImport("replace");
    // M2: Snapshot không nhiễm _pendingFlightClubsMap mới
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0].pendingClubs).toBeNull();
    expect(snapshots[0].club).toBe("CLB Cũ");
    // M1: Khôi phục prevPending và mở khóa submitting
    expect(app.state.pendingExcelImport.fileName).toBe("old.xlsx");
    expect(app.state.smartRosterUpload.submitting).toBe(false);
    expect(app._suppressExcelImportPreview).toBe(false);

    // M2: Append PIN trùng tường minh không tạo snapshot rác
    const prevSnapCount = snapshots.length;
    const conflictParsed = runSmart(
      [{ name: "S", rows: [["Fly", "Mã PIN", "Họ và tên", "HDC"], ["1", "101", "Trùng PIN", "10"]] }],
      normalized
    ).result;
    app.state.pendingExcelImport = conflictParsed;
    await app.applyPendingExcelImport("append");
    expect(snapshots).toHaveLength(prevSnapCount);

    // M4: closeSmartRosterUploadModal bị chặn khi submitting=true, nhưng force=true đóng được
    app.state.smartRosterUpload = { fileName: "lock.xlsx", submitting: true };
    app.closeSmartRosterUploadModal();
    expect(app.state.smartRosterUpload).not.toBeNull();
    app.closeSmartRosterUploadModal({ force: true });
    expect(app.state.smartRosterUpload).toBeNull();

    // M3: Đổi 2 dropdown nhanh trong cùng tick giữ nguyên cả 2 thay đổi và không mở khóa nếu đang submitting
    const session = ExcelService.createSmartRosterSession(
      { name: "x", sheets: [{ name: "S", rows: [["Fly", "Họ và tên", "HDC", "Ghi chú 1", "Ghi chú 2"], ["1", "A", "10", "CLB1", "V123"]] }] },
      normalized
    );
    app.state.smartRosterUpload = { ...session, submitting: false, result: ExcelService.parseSmartRosterSession(session, normalized) };
    await Promise.all([
      app.updateSmartRosterColumnMap("club", 3),
      app.updateSmartRosterColumnMap("vga", 4)
    ]);
    expect(app.state.smartRosterUpload.mapping.club).toBe(3);
    expect(app.state.smartRosterUpload.mapping.vga).toBe(4);
    renderPreviewCalls.length = 0;
  });

  it("M6, M8, M9, M10, m1–m4. File 1 cột, sheet Tổng hợp, từ điển cột, mã hố/HDC/PIN, !ref offset, Date & CSV ';'", async () => {
    // M6: File 1 cột duy nhất
    const singleCol = runSmart([{ name: "S", rows: [["Họ và tên"], ["Nguyễn Văn An"], ["Trần Văn Bình"]] }]);
    expect(singleCol.session.headerRowIdx).toBe(0);
    expect(singleCol.result.valid).toBe(true);
    expect(singleCol.result.totalGolfers).toBe(2);

    // M8: Sheet "Danh sách tổng hợp" không bị ẩn
    const tongHop = runSmart([
      { name: "Danh sách tổng hợp", rows: [["Fly", "Họ và tên"], ["1", "Golfer 1"]] },
      { name: "CLB A", rows: [["Ghi chú"], ["..."]] }
    ]);
    expect(tongHop.session.sheets.some((s) => s.name === "Danh sách tổng hợp")).toBe(true);
    expect(tongHop.result.totalGolfers).toBe(1);

    // M9: Phân biệt Họ vs Hố có dấu, Tee Box màu, Hạng vs Bảng, Họ và tên thắng Tên, bỏ Họ tên Caddie & Tên khách sạn
    const dictRes = runSmart([
      {
        name: "S",
        rows: [
          ["Hạng", "Họ tên Caddie", "Tên khách sạn", "Tee Box", "Hố", "Họ và tên (có dấu)", "Tên", "Bảng", "HDC"],
          ["1", "Caddie 1", "KS A", "Blue", "Hố 10 (Sân B)", "Nguyễn Văn An", "An", "A", "–"],
          ["2", "Caddie 2", "KS B", "White", "Hố 10 (Sân B)", "Trần Văn Bình", "Bình", "B", "Sys 36"]
        ]
      }
    ]);
    expect(dictRes.session.mapping.name).toBe(5);
    expect(dictRes.session.mapping.startHole).toBe(4);
    expect(dictRes.session.mapping.division).toBe(7);
    expect(dictRes.result.flights[0].players[0].hdc).toBe(AUTO_SYS36_HDC_SENTINEL);
    expect(dictRes.result.flights[0].players[1].hdc).toBe(AUTO_SYS36_HDC_SENTINEL);

    // M9: parseSmartStartHole mở rộng
    expect(parseSmartStartHole("A01")?.hole).toBe(1);
    expect(parseSmartStartHole("B01")?.hole).toBe(10);
    expect(parseSmartStartHole("C09")?.hole).toBe(27);
    expect(parseSmartStartHole("B1A")).toMatchObject({ hole: 10, lane: "A" });
    expect(parseSmartStartHole("10-A")).toMatchObject({ hole: 10, lane: "A" });
    expect(parseSmartStartHole("10/B")).toMatchObject({ hole: 10, lane: "B" });
    expect(parseSmartStartHole("Hố số 10")?.hole).toBe(10);
    expect(parseSmartStartHole("Hố: 10")?.hole).toBe(10);

    // M9: 1 lỗi gõ nhầm PIN trong 4 Flight không xóa PIN cả giải
    const typoPin = runSmart([
      {
        name: "S",
        rows: [
          ["Fly", "Mã PIN", "Họ và tên", "HDC"],
          ["1", "101", "A1", "10"],
          ["1", "101", "A2", "11"],
          ["2", "102", "B1", "12"],
          ["2", "102", "B2", "13"],
          ["3", "103", "C1", "14"],
          ["3", "103", "C2", "15"],
          ["4", "104", "D1", "16"],
          ["4", "105", "D2", "17"]
        ]
      }
    ]).result;
    expect(typoPin.smart.pinDropped).toBe(false);
    expect(typoPin.valid).toBe(false);
    expect(typoPin.errors.some((e) => e.includes("Flight 04") && e.includes("2 mã PIN khác nhau"))).toBe(true);

    // M9 + m4 + m3: Merge ngang, lặp header phrase, carriedFlight kèm hố/giờ, lọc #REF! & #VALUE!
    const complexRes = runSmart([
      {
        name: "S",
        rows: [
          ["Fly", "Hố", "Giờ Tee", "Họ và tên", "HDC"],
          ["1", "5", "06:30", "An", "10"],
          ["", "", "", "#REF!", ""],
          ["2", "8", "07:00", "", ""],
          ["", "", "", "Họ và tên (VĐV)", ""],
          ["", "", "", "#VALUE!", ""],
          ["", "", "", "Bình", "12"]
        ],
        merges: [merge(1, 0, 1, 0)]
      }
    ]).result;
    expect(complexRes.valid).toBe(true);
    expect(complexRes.totalGolfers).toBe(2);
    expect(complexRes.flights[1].startHole).toBe(8);
    expect(complexRes.flights[1].teeTime).toBe("07:00");
    expect(complexRes.smart.repeatedHeaders).toBe(1);

    // M10 + m1: !ref bắt đầu từ B5 và cell Date giữ giờ địa phương
    const localTime = new Date(2026, 10, 1, 6, 45, 0);
    const offsetWb = {
      SheetNames: ["S"],
      Sheets: {
        S: {
          "!ref": "B5:E7",
          B5: { v: "Fly" },
          C5: { v: "Họ và tên" },
          D5: { v: "Giờ Tee" },
          E5: { v: "HDC" },
          E7: { v: "abc" }
        }
      }
    };
    const mockXlsxOffset = {
      utils: {
        decode_range: () => ({ s: { r: 4, c: 1 }, e: { r: 6, c: 4 } }),
        decode_cell: (addr) => ({ r: parseInt(addr.slice(1), 10) - 1, c: addr.charCodeAt(0) - 65 }),
        sheet_to_json: () => [
          ["Fly", "Họ và tên", "Giờ Tee", "HDC"],
          ["1", "An", localTime, "10"],
          ["1", "Bình", "", "abc"]
        ]
      }
    };
    const extractedOffset = extractSmartSheetsFromWorkbook(offsetWb, mockXlsxOffset);
    const offsetRes = runSmart(extractedOffset);
    expect(offsetRes.result.columns[0].letter).toBe("B");
    expect(offsetRes.result.flights[0].teeTime).toBe("06:45");
    expect(offsetRes.result.errors.some((e) => e.startsWith("Dòng 7:"))).toBe(true);

    // m2: CSV dùng ';' dù dòng 1 banner có dấu ','
    const csvRows = parseCsvText("GIẢI GOLF ABC, NGÀY 19/10\nFly;Họ và tên;HDC\n1;Nguyễn An;12\n1;Trần Bình;14");
    expect(csvRows[1]).toEqual(["Fly", "Họ và tên", "HDC"]);
    expect(csvRows[2]).toEqual(["1", "Nguyễn An", "12"]);

    // readSmartRosterFile: CSV thật & file > 5 MB
    globalThis.FileReader = class {
      readAsText(file) {
        setTimeout(() => this.onload?.({ target: { result: file._content } }), 0);
      }
    };
    const csvSession = await ExcelService.readSmartRosterFile(
      { name: "ds.csv", size: 64, _content: "Fly;Họ và tên;HDC\n1;Nguyễn An;12" },
      strokeTournament()
    );
    expect(ExcelService.parseSmartRosterSession(csvSession, strokeTournament()).totalGolfers).toBe(1);
    const bigSession = await ExcelService.readSmartRosterFile({ name: "big.xlsx", size: 6 * 1024 * 1024 }, strokeTournament());
    expect(bigSession.fatalErrors[0]).toContain("quá lớn");
  });

  it("M5, M7, M11, m5. Render UI Modal Smart Upload an toàn XSS, đủ bảng/đồng đội/toString/Match Play & đủ handler App.*", () => {
    const classSet = new Set(["hidden"]);
    const modalEl = {
      classList: {
        add: (c) => classSet.add(c),
        remove: (c) => classSet.delete(c),
        contains: (c) => classSet.has(c)
      }
    };
    const bodyEl = { innerHTML: "" };
    globalThis.document = {
      getElementById: (id) =>
        id === "modal-smart-roster-upload" ? modalEl : id === "modal-smart-roster-upload-body" ? bodyEl : null
    };

    const t = strokeTournament();
    t.settings.teamCompetition = {
      enabled: true,
      rosterSizePerDivision: 4,
      divisions: [
        { code: "A", name: "Bảng A", minHdc: 0, maxHdc: 15 },
        { code: "B", name: "Bảng B", minHdc: 16, maxHdc: 24 },
        { code: "C", name: "Bảng C", minHdc: 25, maxHdc: 36 }
      ]
    };
    const rows = [
      ["Fly", "Hố", "Họ và tên", "HDC", "Bảng", "CLB", "Bảng Đồng Đội"],
      ["toString", "Hố 10", '<script>alert(1)</script>', "", "A", '<img onerror=alert(2)>', "A"],
      ["toString", "Hố 10", "Golfer Tự Chia", "", "", "", ""]
    ];
    const session = ExcelService.createSmartRosterSession(
      { fileName: '"><svg onload=alert(1)>.xlsx', sheets: [{ name: "S", rows }] },
      t
    );
    const result = ExcelService.parseSmartRosterSession(session, t);

    adminSmartUploadMixin.renderSmartRosterUploadModal({
      state: {
        tournament: t,
        smartRosterUpload: { ...session, submitting: false, result }
      }
    });

    const html = bodyEl.innerHTML;
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<svg onload");
    expect(html).not.toContain("<img onerror");
    expect(html).not.toContain("function toString");
    expect(html).not.toContain("Hố 10 (Hố 10)");
    expect(html).toContain("📂 Chọn file khác");
    expect(html).toContain("Tự chia");
    expect(html).toContain("Bảng B:");
    expect(html).toContain("Bảng C:");
    expect(html).toContain("Đội hình Giải Đồng Đội");
    expect(html).toContain("ĐĐ: A");

    // Fatal error ẩn dòng "Chưa tìm thấy dòng tiêu đề"
    const fatalSession = {
      ...ExcelService.createSmartRosterSession({ fileName: "err.xlsx", sheets: [] }, t),
      fatalErrors: ["File quá lớn"]
    };
    const fatalResult = ExcelService.parseSmartRosterSession(fatalSession, t);
    adminSmartUploadMixin.renderSmartRosterUploadModal({
      state: { tournament: t, smartRosterUpload: { ...fatalSession, submitting: false, result: fatalResult } }
    });
    expect(bodyEl.innerHTML).not.toContain("Chưa tìm thấy dòng tiêu đề");

    // M7: Match Play render đủ 4B/SM, UP, PIN & "… và X trận khác"
    const matchT = createBlankTournament({ name: "M", formatType: "match_up_cap", matchDays: 1 });
    const manyMatches = Array.from({ length: 121 }, (_, idx) => ({
      day: 1,
      matchNumber: idx + 1,
      format: idx === 0 ? "4B" : "SM",
      courseCombo: "AB",
      startHole: 1,
      teeTime: "06:30",
      pin: String(101 + idx),
      startingUp: idx === 0 ? 2 : 0,
      teamAPlayers: [{ name: `A${idx}` }],
      teamBPlayers: [{ name: `B${idx}` }]
    }));
    adminSmartUploadMixin.renderSmartRosterUploadModal({
      state: {
        tournament: matchT,
        smartRosterUpload: {
          fileName: "match.xlsx",
          mode: "match",
          headerRowIdx: 0,
          submitting: false,
          result: {
            valid: true,
            importKind: "match_roster",
            totalMatches: 121,
            day1Count: 121,
            day2Count: 0,
            day3Count: 0,
            totalGolfers: 244,
            matches: manyMatches
          }
        }
      }
    });
    expect(bodyEl.innerHTML).toContain("4B: 1 • SM: 120");
    expect(bodyEl.innerHTML).toContain("… và 1 trận khác");
    expect(bodyEl.innerHTML).toContain("+2 A");
    expect(bodyEl.innerHTML).toContain("AS");
    expect(bodyEl.innerHTML).not.toContain("Ngày 2:");

    // Mọi App.xxx(...) trong smart-upload-view.js và admin-templates.js đều tồn tại trên App
    const viewSrc = fs.readFileSync(path.join(ROOT_DIR, "js/ui/admin/smart-upload-view.js"), "utf8");
    const tplSrc = fs.readFileSync(path.join(ROOT_DIR, "js/ui/admin-templates.js"), "utf8");
    const missing = [];
    for (const src of [viewSrc, tplSrc]) {
      const re = /\bApp\.([A-Za-z0-9_]+)\s*\(/g;
      let m;
      while ((m = re.exec(src)) !== null) {
        if (typeof App[m[1]] !== "function") missing.push(m[1]);
      }
    }
    expect(missing).toEqual([]);
  });
});
