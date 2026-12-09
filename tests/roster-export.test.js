import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect, vi, afterEach } from "vitest";

import { ExcelService } from "../js/services/excel-service.js";
import { DataService, createBlankTournament } from "../js/services/data-service.js";
import { AUTO_SYS36_HDC_SENTINEL } from "../js/engines/stroke-play-engine.js";
import { App } from "../js/main.js";
import {
  ADMIN_VIEW_INNER_HTML,
  DASHBOARD_VIEW_INNER_HTML,
  ADMIN_MODALS_HTML,
  SCORE_ENTRY_VIEW_INNER_HTML
} from "../js/ui/admin-templates.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function makeStrokeTournament({ teamEnabled = false } = {}) {
  const base = createBlankTournament({
    name: "Giải Vô Địch Mùa Thu 2026",
    formatType: "stroke_net",
    courseCombo: "AB",
    activeCourseCombos: ["AB", "BC"],
    adminPin: "999999",
    clubs: [
      { id: "c1", name: "Hà Nội", logoUrl: "" },
      { id: "c2", name: "Hải Phòng", logoUrl: "" }
    ]
  });

  if (teamEnabled) {
    base.settings.teamCompetition.enabled = true;
  }

  const divA = base.settings.divisions[0];
  const divB = base.settings.divisions[1];

  base.flights = [
    {
      id: "fl_01",
      order: 1,
      day: 1,
      flightNumber: 1,
      flightName: "Flight 01",
      pin: "007",
      teeTime: "06:30",
      courseCombo: "AB",
      startHole: 1,
      startHoleExplicit: false,
      players: [
        {
          id: "p1",
          name: "Nguyễn Văn An",
          vga: "00123",
          club: "Hà Nội",
          hdc: 12,
          divisionId: divB.id,
          isAutoDivision: false,
          teamDivision: teamEnabled ? "B" : ""
        },
        {
          id: "p2",
          name: "Trần Minh Tuấn",
          vga: "20519",
          club: "Hải Phòng",
          hdc: 0,
          divisionId: divA.id,
          isAutoDivision: false,
          teamDivision: teamEnabled ? "A" : ""
        },
        {
          id: "p3",
          name: "Lê Hoàng Nam",
          vga: "",
          club: "",
          hdc: AUTO_SYS36_HDC_SENTINEL,
          useSystem36: true,
          divisionId: "",
          isAutoDivision: true,
          teamDivision: ""
        }
      ],
      scores: {}
    },
    {
      id: "fl_02",
      order: 2,
      day: 1,
      flightNumber: 2,
      flightName: "Flight 02",
      pin: "102",
      teeTime: "06:38",
      courseCombo: "BC",
      startHole: 10,
      startHoleExplicit: false,
      players: [
        {
          id: "p4",
          name: "Đặng Thu Trang",
          vga: "09876",
          club: "Hà Nội",
          hdc: 18,
          divisionId: "",
          isAutoDivision: true,
          teamDivision: teamEnabled ? "C" : ""
        }
      ],
      scores: {}
    }
  ];

  return base;
}

function makeMatchTournament() {
  const base = createBlankTournament({
    name: "Cup Đối Kháng Tiger vs Lion",
    formatType: "match_up_cap",
    courseCombo: "AB",
    activeCourseCombos: ["AB", "BC"],
    multiDayMatchPlay: true,
    matchDaysCount: 2,
    day1CourseCombo: "AB",
    day2CourseCombo: "BC",
    adminPin: "999999",
    teamAName: "Tiger",
    teamBName: "Lion"
  });

  base.matches = [
    {
      id: "d1_m01",
      order: 101,
      day: 1,
      matchNumber: 1,
      format: "4B",
      pin: "0101",
      teeTime: "12:00",
      courseCombo: "AB",
      startHole: 1,
      teamAPlayers: [
        { name: "Nguyễn Văn An", hdc: 10 },
        { name: "Trần Minh Tuấn", hdc: -2 }
      ],
      teamBPlayers: [
        { name: "Lê Hoàng Nam", hdc: 12 },
        { name: "Phạm Quốc Bảo", hdc: 15 }
      ],
      startingUp: 1.5,
      holes: {}
    },
    {
      id: "d2_m02",
      order: 202,
      day: 2,
      matchNumber: 2,
      format: "SM",
      pin: "0201",
      teeTime: "07:15",
      courseCombo: "BC",
      startHole: 10,
      teamAPlayers: [{ name: "Vũ Đức Thắng", hdc: 8 }],
      teamBPlayers: [{ name: "Hoàng Gia Huy", hdc: 11 }],
      startingUp: -0.5,
      holes: {}
    }
  ];

  return base;
}

describe("Phần C — Xuất Excel Danh Sách Golfer (Round-trip & Template Parity)", () => {
  it("1. Round-trip Đấu Gậy (cả giải thường & giải đồng đội): nạp lại giữ nguyên dữ liệu & PIN", () => {
    for (const teamEnabled of [false, true]) {
      const tournament = makeStrokeTournament({ teamEnabled });
      const built = ExcelService.buildStrokeSheetData(tournament, {
        allowSample: false,
        includePins: true,
        slug: "giai-thu-2026",
        date: new Date("2026-12-09T09:00:00Z")
      });

      expect(built.hasData).toBe(true);
      expect(built.sheetName).toBe("Danh_Sach_Golfer");
      expect(built.exportXlsxName).toBe("giai_thu_2026_DanhSachGolfer_20261209.xlsx");

      const parsed = ExcelService.validateAndParseRows(built.sheetData, tournament);
      expect(parsed.valid).toBe(true);
      expect(parsed.errors).toEqual([]);
      expect(parsed.importKind).toBe("stroke_roster");
      expect(parsed.totalFlights).toBe(2);
      expect(parsed.totalGolfers).toBe(4);

      // Flight 01
      const f1 = parsed.flights[0];
      expect(f1.flightName).toBe("Flight 01");
      expect(f1.pin).toBe("007");
      expect(f1.courseCombo).toBe("AB");
      expect(f1.startHole).toBe(1);
      expect(f1.teeTime).toBe("06:30");
      expect(f1.players[0]).toMatchObject({
        name: "Nguyễn Văn An",
        vga: "00123",
        club: "Hà Nội",
        hdc: 12,
        divisionId: tournament.settings.divisions[1].id,
        teamDivision: teamEnabled ? "B" : ""
      });
      expect(f1.players[1]).toMatchObject({
        name: "Trần Minh Tuấn",
        vga: "20519",
        club: "Hải Phòng",
        hdc: 0,
        divisionId: tournament.settings.divisions[0].id,
        teamDivision: teamEnabled ? "A" : ""
      });
      expect(f1.players[2]).toMatchObject({
        name: "Lê Hoàng Nam",
        vga: "",
        club: "",
        hdc: AUTO_SYS36_HDC_SENTINEL,
        divisionId: "",
        teamDivision: ""
      });
      expect(f1.previewPlayers[2].useSystem36).toBe(true);
      expect(f1.previewPlayers[2].isAutoDivision).toBe(true);

      // Flight 02
      const f2 = parsed.flights[1];
      expect(f2.flightName).toBe("Flight 02");
      expect(f2.pin).toBe("102");
      expect(f2.courseCombo).toBe("BC");
      expect(f2.startHole).toBe(10);
      expect(f2.teeTime).toBe("06:38");
      expect(f2.players[0]).toMatchObject({
        name: "Đặng Thu Trang",
        vga: "09876",
        club: "Hà Nội",
        hdc: 18,
        teamDivision: teamEnabled ? "C" : ""
      });
    }
  });

  it("2. Round-trip Đối Kháng (1–2 ngày, 4B/SM, HDC âm, UP chấp, PIN): nạp lại khớp 100%", () => {
    const tournament = makeMatchTournament();
    const built = ExcelService.buildMatchSheetData(tournament, {
      allowSample: false,
      includePins: true,
      slug: "cup-doi-khang",
      date: new Date("2026-12-09T09:00:00Z")
    });

    expect(built.hasData).toBe(true);
    expect(built.sheetName).toBe("Danh_Sach_Tran_Dau");

    const parsed = ExcelService.validateAndParseRows(built.sheetData, tournament);
    expect(parsed.valid).toBe(true);
    expect(parsed.errors).toEqual([]);
    expect(parsed.importKind).toBe("match_roster");
    expect(parsed.totalMatches).toBe(2);

    expect(parsed.matches[0]).toMatchObject({
      day: 1,
      matchNumber: 1,
      format: "4B",
      pin: "0101",
      teeTime: "12:00",
      courseCombo: "AB",
      startHole: 1,
      startingUp: 1.5,
      teamAPlayers: [
        { name: "Nguyễn Văn An", hdc: 10 },
        { name: "Trần Minh Tuấn", hdc: -2 }
      ],
      teamBPlayers: [
        { name: "Lê Hoàng Nam", hdc: 12 },
        { name: "Phạm Quốc Bảo", hdc: 15 }
      ]
    });

    expect(parsed.matches[1]).toMatchObject({
      day: 2,
      matchNumber: 2,
      format: "SM",
      pin: "0201",
      teeTime: "07:15",
      courseCombo: "BC",
      startHole: 10,
      startingUp: -0.5,
      teamAPlayers: [{ name: "Vũ Đức Thắng", hdc: 8 }],
      teamBPlayers: [{ name: "Hoàng Gia Huy", hdc: 11 }]
    });
  });

  it("3. Tiêu đề & thứ tự cột của file xuất === file mẫu, đồng thời giữ snapshot file mẫu không đổi", () => {
    const strokeTour = makeStrokeTournament({ teamEnabled: false });
    const strokeExport = ExcelService.buildStrokeSheetData(strokeTour, { allowSample: false });
    const strokeSample = ExcelService.buildStrokeSheetData(strokeTour, { allowSample: true });
    expect(strokeExport.headers).toEqual(strokeSample.headers);
    expect(strokeSample.headers).toEqual([
      "Nhóm (Flight)",
      "Cụm Sân (AB/BC/CA)",
      "Giờ Tee-off",
      "Hố Xuất Phát",
      "Mã Nhóm / PIN Caddie",
      "Họ và Tên Golfer",
      "Mã VGA",
      "HDC Sân",
      "Bảng Đấu",
      "CLB / Đội"
    ]);

    const teamTour = makeStrokeTournament({ teamEnabled: true });
    const teamExport = ExcelService.buildStrokeSheetData(teamTour, { allowSample: false });
    const teamSample = ExcelService.buildStrokeSheetData(teamTour, { allowSample: true });
    expect(teamExport.headers).toEqual(teamSample.headers);
    expect(teamSample.headers).toEqual([
      "Nhóm (Flight)",
      "Cụm Sân (AB/BC/CA)",
      "Giờ Tee-off",
      "Hố Xuất Phát",
      "Mã Nhóm / PIN Caddie",
      "Họ và Tên Golfer",
      "Mã VGA",
      "HDC Sân",
      "Bảng Đấu",
      "CLB / Đội",
      "Đồng Đội (A/B/C)"
    ]);

    const matchTour = makeMatchTournament();
    const matchExport = ExcelService.buildMatchSheetData(matchTour, { allowSample: false });
    const matchSample = ExcelService.buildMatchSheetData(matchTour, { allowSample: true });
    expect(matchExport.headers).toEqual(matchSample.headers);
    expect(matchSample.headers).toEqual([
      "Ngày",
      "Số Trận",
      "Cụm Sân (AB/BC/CA)",
      "Thể Thức 4B/SM",
      "Giờ Tee-off",
      "Hố Xuất Phát",
      "Mã Trận PIN",
      "Golfer Đội A",
      "HDC A",
      "Golfer Đội B",
      "HDC B",
      "UP Chấp"
    ]);
  });

  it("4. Giải rỗng (allowSample: false) trả hasData: false & downloadRosterExport trả null; file mẫu vẫn sinh dữ liệu mẫu", async () => {
    const emptyStroke = createBlankTournament({ name: "Giải Rỗng", formatType: "stroke_net" });
    expect(ExcelService.buildStrokeSheetData(emptyStroke, { allowSample: false }).hasData).toBe(false);
    expect(ExcelService.buildStrokeSheetData(emptyStroke, { allowSample: true }).rows.length).toBeGreaterThan(0);

    const emptyPlayersFlight = createBlankTournament({ name: "Giải Flight Rỗng", formatType: "stroke_net" });
    emptyPlayersFlight.flights = [{ id: "f1", flightName: "Flight 01", players: [] }];
    expect(ExcelService.buildStrokeSheetData(emptyPlayersFlight, { allowSample: false }).hasData).toBe(false);

    const writeSpy = vi.fn();
    vi.stubGlobal("window", {
      XLSX: {
        utils: { book_new: vi.fn(), aoa_to_sheet: vi.fn(), book_append_sheet: vi.fn() },
        writeFile: writeSpy
      }
    });

    const resStroke = await ExcelService.downloadRosterExport(emptyStroke);
    expect(resStroke).toBeNull();
    expect(writeSpy).not.toHaveBeenCalled();

    const emptyMatch = createBlankTournament({ name: "Giải Match Rỗng", formatType: "match_up_cap" });
    expect(ExcelService.buildMatchSheetData(emptyMatch, { allowSample: false }).hasData).toBe(false);
    expect(ExcelService.buildMatchSheetData(emptyMatch, { allowSample: true }).rows.length).toBe(2);
    const resMatch = await ExcelService.downloadRosterExport(emptyMatch);
    expect(resMatch).toBeNull();
    expect(writeSpy).not.toHaveBeenCalled();
  });

  it("5. Tên golfer/CLB bắt đầu bằng =, +, -, @ bị vô hiệu hóa công thức và nạp lại ra đúng tên gốc", () => {
    const t = makeStrokeTournament({ teamEnabled: false });
    t.flights[0].players[0].name = "=SUM(A1:A2)";
    t.flights[0].players[0].club = "@CLB_VIP";
    t.flights[0].players[1].name = "+84901234567";
    t.flights[1].players[0].name = "-TestName";

    const built = ExcelService.buildStrokeSheetData(t, { allowSample: false });
    expect(built.sheetData[1][5]).toBe("'=SUM(A1:A2)");
    expect(built.sheetData[1][9]).toBe("'@CLB_VIP");
    expect(built.sheetData[2][5]).toBe("'+84901234567");
    expect(built.sheetData[4][5]).toBe("'-TestName");

    const parsed = ExcelService.validateAndParseRows(built.sheetData, t);
    expect(parsed.valid).toBe(true);
    expect(parsed.flights[0].players[0].name).toBe("=SUM(A1:A2)");
    expect(parsed.flights[0].players[0].club).toBe("@CLB_VIP");
    expect(parsed.flights[0].players[1].name).toBe("+84901234567");
    expect(parsed.flights[1].players[0].name).toBe("-TestName");
  });

  it("6. Không có window.XLSX -> rơi về CSV có BOM UTF-8", async () => {
    const t = makeStrokeTournament();
    const capturedBlobs = [];
    const mockAnchor = { href: "", download: "", click: vi.fn(), remove: vi.fn() };
    vi.stubGlobal("window", {});
    vi.stubGlobal("document", {
      head: { appendChild: vi.fn() },
      body: { appendChild: vi.fn() },
      createElement: vi.fn((tag) => {
        if (tag === "script") {
          const s = { src: "", async: false, onload: null, onerror: null };
          queueMicrotask(() => s.onerror && s.onerror());
          return s;
        }
        return mockAnchor;
      })
    });
    vi.stubGlobal(
      "Blob",
      class MockBlob {
        constructor(parts, opts) {
          this.parts = parts;
          this.type = opts?.type || "";
          capturedBlobs.push(this);
        }
      }
    );
    vi.stubGlobal("URL", {
      createObjectURL: vi.fn(() => "blob:mock-csv"),
      revokeObjectURL: vi.fn()
    });

    const outName = await ExcelService.downloadRosterExport(t, {
      slug: "giai-csv",
      date: new Date("2026-12-09T09:00:00Z")
    });
    expect(outName).toBe("giai_csv_DanhSachGolfer_20261209.csv");
    expect(mockAnchor.click).toHaveBeenCalledTimes(1);
    expect(capturedBlobs).toHaveLength(1);
    expect(String(capturedBlobs[0].parts[0]).startsWith("\uFEFF")).toBe(true);
    expect(String(capturedBlobs[0].parts[0])).toContain("Nguyễn Văn An");
  });

  it("7. Sheet dữ liệu nằm đầu tiên trong workbook, ép text cho PIN/VGA, và hỗ trợ includePins: false", async () => {
    const t = makeStrokeTournament();
    const appendedSheets = [];
    const writeFileSpy = vi.fn();

    vi.stubGlobal("window", {
      XLSX: {
        utils: {
          book_new: () => ({ SheetNames: [], Sheets: {} }),
          aoa_to_sheet: (aoa) => {
            const ws = {};
            aoa.forEach((row, r) => {
              row.forEach((val, c) => {
                ws[`R${r}C${c}`] = { v: val, t: typeof val === "number" ? "n" : "s" };
              });
            });
            return ws;
          },
          encode_cell: ({ r, c }) => `R${r}C${c}`,
          book_append_sheet: (_wb, ws, name) => {
            appendedSheets.push({ name, ws });
          }
        },
        writeFile: writeFileSpy
      }
    });

    const fileName = await ExcelService.downloadRosterExport(t, {
      includePins: true,
      slug: "giai-test",
      date: new Date("2026-12-09T09:00:00Z")
    });

    expect(fileName).toBe("giai_test_DanhSachGolfer_20261209.xlsx");
    expect(appendedSheets.map((s) => s.name)).toEqual(["Danh_Sach_Golfer", "Huong_Dan", "Tong_Hop"]);
    expect(appendedSheets[0].ws["R1C4"]).toMatchObject({ v: "007", t: "s", z: "@" });
    expect(appendedSheets[0].ws["R1C6"]).toMatchObject({ v: "00123", t: "s", z: "@" });
    expect(writeFileSpy).toHaveBeenCalledTimes(1);

    const noPinBuilt = ExcelService.buildStrokeSheetData(t, { allowSample: false, includePins: false });
    expect(noPinBuilt.rows.every((r) => r[4] === "")).toBe(true);
  });

  it("7b. Nạp lại Excel với mã PIN mới không bị _privateVaultCache ghi đè ngược về PIN cũ", () => {
    const prevSlug = DataService.tournamentSlug;
    const prevVault = DataService._privateVaultCache;
    const prevUnlocked = DataService.clientContext.adminUnlocked;
    try {
      DataService.tournamentSlug = "giai-pin-bug";
      DataService.clientContext.adminUnlocked = true;
      DataService._privateVaultCache = {
        slug: "giai-pin-bug",
        adminPin: "8386",
        flightPins: { fl_01: "101", fl_02: "102" },
        matchPins: { d1_m01: "1001" }
      };

      // 1. Khi nạp lại Excel với PIN mới (201, 202) -> phải giữ PIN mới, không revert về 101, 102
      const updatedTour = makeStrokeTournament();
      updatedTour.flights[0].id = "fl_01";
      updatedTour.flights[0].pin = "201";
      updatedTour.flights[1].id = "fl_02";
      updatedTour.flights[1].pin = "202";
      const normUpdated = DataService.normalizeTournament(updatedTour);
      expect(normUpdated.flights.map((f) => f.pin)).toEqual(["201", "202"]);

      // 2. Khi nhận dữ liệu public sharded_v2 từ Firebase (pin: "") -> vẫn nạp từ vault
      const publicSnap = makeStrokeTournament();
      publicSnap.flights[0].id = "fl_01";
      publicSnap.flights[0].pin = "";
      publicSnap.flights[1].id = "fl_02";
      publicSnap.flights[1].pin = "";
      const normPublic = DataService.normalizeTournament(publicSnap);
      expect(normPublic.flights.map((f) => f.pin)).toEqual(["101", "102"]);
    } finally {
      DataService.tournamentSlug = prevSlug;
      DataService._privateVaultCache = prevVault;
      DataService.clientContext.adminUnlocked = prevUnlocked;
    }
  });
});

describe("Phần A & B & D6 — Toàn vẹn giao diện Admin, Handler App.*, ID duy nhất & Badge Credit", () => {
  it("8. Mọi handler App.xxx() trong index.html và admin-templates.js đều tồn tại, không trùng ID, đủ ID bắt buộc và giữ badge credit", () => {
    const indexHtml = fs.readFileSync(path.join(ROOT_DIR, "index.html"), "utf8");
    const combinedTemplates = [
      indexHtml,
      DASHBOARD_VIEW_INNER_HTML,
      ADMIN_VIEW_INNER_HTML,
      ADMIN_MODALS_HTML,
      SCORE_ENTRY_VIEW_INNER_HTML
    ].join("\n");

    // 1. Mọi App.xxx( đều là hàm hợp lệ trên App
    const handlerRegex = /\bApp\.([A-Za-z0-9_]+)\s*\(/g;
    const missingHandlers = [];
    let match;
    while ((match = handlerRegex.exec(combinedTemplates)) !== null) {
      const fnName = match[1];
      if (typeof App[fnName] !== "function") {
        missingHandlers.push(fnName);
      }
    }
    expect(missingHandlers, `Missing App handlers: ${missingHandlers.join(", ")}`).toEqual([]);

    // 2. Không trùng ID giữa index.html và các template tĩnh
    const idRegex = /\bid=["']([^"']+)["']/g;
    const seenIds = new Map();
    const dupIds = [];
    while ((match = idRegex.exec(combinedTemplates)) !== null) {
      const id = match[1];
      seenIds.set(id, (seenIds.get(id) || 0) + 1);
      if (seenIds.get(id) === 2) dupIds.push(id);
    }
    expect(dupIds, `Duplicate IDs found: ${dupIds.join(", ")}`).toEqual([]);

    // 3. Toàn bộ ID cốt lõi của Admin vẫn hiện diện
    const requiredAdminIds = [
      "btn-admin-global-lock-top",
      "btn-admin-quick-engine",
      "btn-admin-ops-dashboard",
      "btn-admin-ops-badge",
      "btn-admin-audit-badge",
      "btn-admin-quick-add",
      "btn-admin-export-roster",
      "btn-excel-export-roster",
      "admin-rtdb-presence-pill",
      "admin-header-title",
      "admin-header-eyebrow",
      "acc-badge-setup",
      "acc-badge-lock",
      "acc-badge-backup",
      "acc-chevron-setup",
      "acc-chevron-excel",
      "acc-chevron-lock",
      "acc-chevron-day2",
      "acc-chevron-backup",
      "acc-chevron-tools",
      "acc-panel-setup",
      "acc-panel-excel",
      "acc-panel-lock",
      "acc-panel-day2",
      "acc-panel-backup",
      "acc-panel-tools",
      "admin-flight-search-input",
      "admin-match-search-input"
    ];
    for (const reqId of requiredAdminIds) {
      expect(seenIds.has(reqId), `Missing required ID #${reqId}`).toBe(true);
    }

    // 4. Badge credit vẫn tồn tại trong footer và không còn class fixed
    const creditMatch = indexHtml.match(/<div[^>]*dragon-corner-credit[^>]*>/);
    expect(creditMatch).not.toBeNull();
    expect(creditMatch[0]).not.toContain("fixed");
    expect(indexHtml).toContain("by phihung");
    const footerStart = indexHtml.indexOf("<footer");
    const footerEnd = indexHtml.indexOf("</footer>");
    expect(footerStart).toBeGreaterThan(-1);
    expect(footerEnd).toBeGreaterThan(footerStart);
    expect(indexHtml.slice(footerStart, footerEnd)).toContain("dragon-corner-credit");
  });
});
