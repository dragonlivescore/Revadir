/**
 * Xuất File Excel / CSV mẫu động & Xuất danh sách Golfer hiện tại
 * cho Đấu Gậy (Stroke Play) & Đối Kháng (Match Play).
 */

import {
  getCourseData,
  normalizeCourseComboId,
  normalizeActiveCourseCombos
} from "../../config/courses.js";
import { MatchPlayEngine, normalizeMatchDay } from "../../engines/match-play-engine.js";
import {
  StrokePlayEngine,
  isStrokePlayFormat,
  isAutoSys36Hdc,
  normalizeTeamCompetitionConfig,
  normalizeTeamDivisionCode
} from "../../engines/stroke-play-engine.js";
import {
  ensureSheetJsLoaded,
  sanitizeFileSlug,
  sanitizeSheetRows,
  downloadCsvFallback
} from "./schema.js";

function formatDateYYYYMMDD(date = new Date()) {
  const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}${m}${day}`;
}

function formatDateDisplayVN(date = new Date()) {
  const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function forceTextColumnsInWorksheet(ws, colIndexes = [], rowCount = 0, XLSX = null) {
  if (!ws || !XLSX?.utils?.encode_cell) return;
  for (let r = 1; r < rowCount; r++) {
    for (const c of colIndexes) {
      const addr = XLSX.utils.encode_cell({ r, c });
      const cell = ws[addr];
      if (cell && cell.v !== undefined && cell.v !== null && cell.v !== "") {
        cell.t = "s";
        cell.v = String(cell.v);
        cell.z = "@";
      }
    }
  }
}

function buildRosterSummarySheetData(tournament, isStroke, date = new Date()) {
  const settings = tournament?.settings || {};
  const lines = [
    ["TỔNG HỢP DANH SÁCH GIẢI ĐẤU", settings.name || "Dragon Golf Links"],
    ["Ngày xuất file", formatDateDisplayVN(date)],
    ["Thể thức", isStroke ? "Đấu Gậy (Stroke Play)" : "Đối Kháng (Match Play)"],
    [""]
  ];

  if (isStroke) {
    const flights = Array.isArray(tournament?.flights) ? tournament.flights : [];
    const divisions = StrokePlayEngine.normalizeDivisions(settings.divisions);
    const divCountMap = new Map(divisions.map((d) => [d.id, { name: d.name, count: 0 }]));
    const clubCountMap = new Map();
    let totalGolfers = 0;
    let sys36Count = 0;

    flights.forEach((fl) => {
      (fl.players || []).forEach((p) => {
        totalGolfers++;
        const isBlank = isAutoSys36Hdc(p.hdc, p.useSystem36);
        if (isBlank) {
          sys36Count++;
        } else {
          let divId = p.divisionId && divCountMap.has(p.divisionId) ? p.divisionId : "";
          if (!divId && !p.isAutoDivision) {
            const resolved = StrokePlayEngine.resolveDivisionForPlayer("", Number(p.hdc) || 0, divisions);
            if (resolved?.division?.id && divCountMap.has(resolved.division.id)) {
              divId = resolved.division.id;
            }
          } else if (!divId) {
            const resolved = StrokePlayEngine.resolveDivisionForPlayer("", Number(p.hdc) || 0, divisions);
            if (resolved?.division?.id && divCountMap.has(resolved.division.id)) {
              divId = resolved.division.id;
            }
          }
          if (divId && divCountMap.has(divId)) {
            divCountMap.get(divId).count++;
          }
        }
        const clubName = String(p.club || "").trim() || "(Chưa khai báo CLB)";
        clubCountMap.set(clubName, (clubCountMap.get(clubName) || 0) + 1);
      });
    });

    lines.push(["Tổng số Flight", flights.length]);
    lines.push(["Tổng số Golfer", totalGolfers]);
    lines.push([""]);
    lines.push(["THỐNG KÊ THEO BẢNG ĐẤU", "Số Golfer"]);
    divCountMap.forEach((item) => {
      lines.push([`Bảng ${item.name}`, item.count]);
    });
    if (sys36Count > 0) {
      lines.push(["Chưa có HDC (System 36 tự động)", sys36Count]);
    }
    lines.push([""]);
    lines.push(["THỐNG KÊ THEO CLB / ĐỘI", "Số Golfer"]);
    Array.from(clubCountMap.entries())
      .sort((a, b) => b[1] - a[1])
      .forEach(([clubName, count]) => {
        lines.push([clubName, count]);
      });
  } else {
    const matches = Array.isArray(tournament?.matches) ? tournament.matches : [];
    let totalGolfers = 0;
    const dayCounts = { 1: 0, 2: 0, 3: 0 };
    let count4B = 0;
    let countSM = 0;

    matches.forEach((m) => {
      const d = normalizeMatchDay(m.day);
      dayCounts[d] = (dayCounts[d] || 0) + 1;
      if (m.format === "4B") count4B++;
      else countSM++;
      totalGolfers += (m.teamAPlayers?.length || 0) + (m.teamBPlayers?.length || 0);
    });

    lines.push(["Tổng số Trận đấu", matches.length]);
    lines.push(["Tổng số Golfer", totalGolfers]);
    lines.push(["Số trận Fourball (4B)", count4B]);
    lines.push(["Số trận Single Match (SM)", countSM]);
    lines.push([""]);
    lines.push(["THỐNG KÊ THEO NGÀY ĐẤU", "Số Trận"]);
    [1, 2, 3].forEach((d) => {
      if (dayCounts[d] > 0) {
        lines.push([`Ngày ${d}`, dayCounts[d]]);
      }
    });
  }

  return sanitizeSheetRows(lines);
}

export const excelExportMixin = {
  buildStrokeSheetData(tournament, { allowSample = true, includePins = true, slug = "", date = new Date() } = {}) {
    const settings = tournament?.settings || {};
    const primaryCombo = normalizeCourseComboId(settings.courseCombo || "AB");
    const activeCombos = normalizeActiveCourseCombos(settings.activeCourseCombos, primaryCombo);
    const divisions = StrokePlayEngine.normalizeDivisions(settings.divisions);
    const teamCfg = normalizeTeamCompetitionConfig(settings.teamCompetition);
    const includeTeamCol = Boolean(teamCfg.enabled);
    const teamDivCodesHint = (teamCfg.divisions || []).map((d) => d.code).join("/");
    const flights = Array.isArray(tournament?.flights) ? tournament.flights : [];

    const headers = [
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
      ...(includeTeamCol ? [`Đồng Đội (${teamDivCodesHint || "A/B/C"})`] : [])
    ];

    const configuredClubs = Array.isArray(settings.clubs)
      ? settings.clubs.map((c) => String(c?.name || "").trim()).filter(Boolean)
      : [];

    const rows = [];
    if (flights.length > 0) {
      const divNameById = new Map(divisions.map((d) => [d.id, d.name]));
      flights.forEach((fl) => {
        const flCombo = normalizeCourseComboId(fl.courseCombo || primaryCombo, primaryCombo);
        const flCourse = getCourseData(flCombo);
        (fl.players || []).forEach((p) => {
          const blankSys36 = isAutoSys36Hdc(p.hdc, p.useSystem36);
          const pinVal = !includePins
            ? ""
            : fl.pin !== undefined && fl.pin !== null
              ? String(fl.pin).trim()
              : "";
          const vgaVal = p.vga !== undefined && p.vga !== null ? String(p.vga).trim() : "";
          const teeVal = allowSample ? (fl.teeTime || "06:30") : (fl.teeTime || "");
          const rowArr = [
            fl.flightName || `Flight ${String(fl.flightNumber).padStart(2, "0")}`,
            flCombo,
            teeVal,
            fl.startHole || flCourse.defaultStartHole,
            pinVal,
            p.name || "",
            vgaVal,
            blankSys36 ? "" : p.hdc ?? 0,
            p.isAutoDivision ? "" : p.divisionId ? divNameById.get(p.divisionId) || p.divisionId : "",
            p.club || ""
          ];
          if (includeTeamCol) {
            rowArr.push(normalizeTeamDivisionCode(p.teamDivision, teamCfg.divisions) || "");
          }
          rows.push(rowArr);
        });
      });
    }

    const hasData = rows.length > 0;

    if (flights.length === 0 && allowSample) {
      const sampleGroups = [
        [
          ["Nguyễn Văn An", "VGA10234", 10, "A"],
          ["Trần Minh Tuấn", "VGA20519", 14, ""],
          ["Lê Hoàng Nam", "VGA31820", 19, ""],
          ["Phạm Quốc Bảo", "", "", ""]
        ],
        [
          ["Đặng Thu Trang", "VGA51200", 18, divisions[divisions.length - 1]?.name || "C"],
          ["Vũ Đức Thắng", "VGA60115", 12, ""],
          ["Hoàng Gia Huy", "VGA71408", 22, ""],
          ["Bùi Thanh Sơn", "VGA82309", 0, "A"]
        ],
        [
          ["Ngô Quốc Khánh", "VGA90112", 9, ""],
          ["Phan Anh Dũng", "VGA90231", 17, ""],
          ["Đỗ Minh Quân", "VGA90544", 23, ""],
          ["Lý Thành Đạt", "", "", ""]
        ]
      ];
      const numFlights = Math.max(2, activeCombos.length);
      for (let i = 0; i < numFlights; i++) {
        const cId = activeCombos[i % activeCombos.length];
        const cData = getCourseData(cId);
        const startH = cData.holeNumbers[i < activeCombos.length ? 0 : 1] || cData.defaultStartHole;
        const fLabel = `Flight ${String(i + 1).padStart(2, "0")}`;
        const fPin = String(101 + i);
        const tee = `06:${String(30 + i * 8).padStart(2, "0")}`;
        sampleGroups[i % sampleGroups.length].forEach(([name, vga, hdc, div], pIdx) => {
          const sampleClub =
            configuredClubs.length > 0 ? configuredClubs[(i * 4 + pIdx) % configuredClubs.length] : "";
          const rowArr = [fLabel, cId, tee, startH, fPin, name, vga, hdc, div, sampleClub];
          if (includeTeamCol) {
            const sampleTeamDiv =
              pIdx < 3 && teamCfg.divisions?.[pIdx]?.code ? teamCfg.divisions[pIdx].code : "";
            rowArr.push(sampleTeamDiv);
          }
          rows.push(rowArr);
        });
      }
    }

    const sheetData = sanitizeSheetRows([headers, ...rows]);
    const fileSlug = sanitizeFileSlug(settings.name);
    const exportSlug = sanitizeFileSlug(slug || settings.name);
    const dateStamp = formatDateYYYYMMDD(date);

    const combosGuideLines = activeCombos.map((cid) => {
      const c = getCourseData(cid);
      return `   * ${cid} (${c.fullLabel} • Par ${c.totalPar}): Các hố hợp lệ = ${c.holeNumbers.join(", ")}`;
    });

    const divGuideLines = divisions.map(
      (d) =>
        `   * Bảng ${d.name} (điền "${d.name}"): HDC từ ${d.minHdc} đến ${d.maxHdc}` +
        (d.negCutLimit !== null ? ` (Cắt âm tối đa ${d.negCutLimit} gậy)` : " (Không cắt âm)")
    );

    const guideData = sanitizeSheetRows([
      [`HƯỚNG DẪN NHẬP DANH SÁCH GOLFER ĐẤU GẬY — ${settings.name || "GIẢI GOLF"}`],
      [""],
      [`1. Cụm sân thi đấu của giải (${activeCombos.join(", ")}):`],
      ...combosGuideLines.map((l) => [l]),
      ["   (Nếu giải chia nhiều nhóm đánh trên 2 hoặc cả 3 cụm sân AB, BC, CA cùng lúc, chỉ cần điền 'AB', 'BC' hoặc 'CA' vào cột 'Cụm Sân (AB/BC/CA)' cho từng Flight!)"],
      ["2. Các golfer chung 1 nhóm điền CÙNG tên nhóm ở cột 'Nhóm (Flight)' (VD: Flight 01, Flight 02...) — thông thường 1–4 golfer/nhóm."],
      ["3. Cột 'Mã Nhóm / PIN Caddie': Nên dùng mã 3 số (VD: 101, 102... hoặc 201, 202...). Chỉ cần điền mã PIN cho 1–2 Flight đầu để chọn đầu số, các Flight để trống phía sau sẽ tự động đánh số nối tiếp theo đầu số đó."],
      ["4. Cột 'HDC Sân': Nhập số nguyên (kể cả HDC = 0). Nếu ĐỂ TRỐNG ô HDC Sân, hệ thống sẽ tự động tính HDC ngày theo System 36, tự phân bảng và tính điểm Net chính thức."],
      ["5. Cột 'Bảng Đấu': Có thể ĐỂ TRỐNG để hệ thống tự động phân bảng theo khoảng HDC, hoặc điền tên bảng ngắn gọn (VD: A, B, C, Nữ — gõ 'A' hay 'Bảng A' đều khớp)."],
      ["6. Cột 'CLB / Đội' (TÙY CHỌN): Có thể ĐỂ TRỐNG nếu không chia CLB. Nếu điền trùng tên CLB đã khai báo logo trong Admin, Bảng Xếp Hạng sẽ tự động hiển thị logo CLB bên cạnh tên Golfer."],
      ...(includeTeamCol
        ? [
            [
              `7. Cột 'Đồng Đội (${teamDivCodesHint || "A/B/C"})' (GIẢI ĐỒNG ĐỘI): Chỉ điền mã bảng (${(teamCfg.divisions || [])
                .map((d) => `${d.code}: ${d.minHdc}-${d.maxHdc}`)
                .join(", ")}) cho các VĐV chính thức thi đấu đồng đội (${teamCfg.rosterSizePerDivision} VĐV/bảng, lấy ${teamCfg.countBestPerDivision} điểm Net tốt nhất). Để TRỐNG cho khách mời, dự bị hoặc hội viên chỉ đánh cá nhân. Nếu gõ 'X', hệ thống tự suy bảng theo HDC.`
            ],
            ["8. Cấu hình Bảng đấu cá nhân hiện tại:"]
          ]
        : [["7. Cấu hình Bảng đấu hiện tại:"]]),
      ...divGuideLines.map((l) => [l]),
      [`${includeTeamCol ? "9" : "8"}. Lưu file (.xlsx) và tải lên trong trang Admin -> Xem trước (Preview) -> Xác Nhận Nạp Lên Server.`]
    ]);

    const colWidths = [
      { wch: 14 },
      { wch: 18 },
      { wch: 12 },
      { wch: 14 },
      { wch: 22 },
      { wch: 28 },
      { wch: 14 },
      { wch: 11 },
      { wch: 18 },
      { wch: 22 },
      ...(includeTeamCol ? [{ wch: 18 }] : [])
    ];

    return {
      headers,
      rows,
      sheetData,
      guideData,
      summaryData: buildRosterSummarySheetData(tournament, true, date),
      colWidths,
      sheetName: "Danh_Sach_Golfer",
      textColIndexes: [4, 6],
      xlsxName: `${fileSlug}_DanhSach_StrokePlay.xlsx`,
      csvName: `${fileSlug}_DanhSach_StrokePlay.csv`,
      exportXlsxName: `${exportSlug}_DanhSachGolfer_${dateStamp}.xlsx`,
      exportCsvName: `${exportSlug}_DanhSachGolfer_${dateStamp}.csv`,
      hasData
    };
  },

  buildMatchSheetData(tournament, { allowSample = true, includePins = true, slug = "", date = new Date() } = {}) {
    const settings = tournament?.settings || {};
    const matches = Array.isArray(tournament?.matches) ? tournament.matches : [];
    const day1Course = MatchPlayEngine.getCourseForDay(1, settings);
    const day2Course = MatchPlayEngine.getCourseForDay(2, settings);
    const day3Course = MatchPlayEngine.getCourseForDay(3, settings);

    const headers = [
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
    ];

    let rows = [];
    if (matches.length > 0) {
      rows = matches.map((m) => {
        const day = normalizeMatchDay(m.day);
        const mCourse = MatchPlayEngine.getCourseForDay(day, settings, m);
        // Xuất UP Chấp dưới dạng số thực (number) thay vì chuỗi `+1`/`-0.5` để Excel không báo lỗi công thức!
        const numericUp = MatchPlayEngine.roundHalf(m.startingUp || 0);
        const pinVal = !includePins
          ? ""
          : m.pin !== undefined && m.pin !== null
            ? String(m.pin).trim()
            : "";
        const teeVal = allowSample ? (m.teeTime || "12:00") : (m.teeTime || "");
        return [
          day,
          m.matchNumber,
          mCourse.id,
          m.format,
          teeVal,
          m.startHole || mCourse.defaultStartHole,
          pinVal,
          (m.teamAPlayers || []).map((p) => p.name).join(" & "),
          (m.teamAPlayers || []).map((p) => p.hdc).join(" & "),
          (m.teamBPlayers || []).map((p) => p.name).join(" & "),
          (m.teamBPlayers || []).map((p) => p.hdc).join(" & "),
          numericUp
        ];
      });
    }

    const hasData = rows.length > 0;

    if (matches.length === 0 && allowSample) {
      rows = [
        [1, 1, day1Course.id, "4B", "12:00", day1Course.defaultStartHole, "1001", "Nguyễn Văn An & Trần Minh Tuấn", "8 & 10", "Lê Hoàng Nam & Phạm Quốc Bảo", "9 & 12", "AUTO"],
        [1, 2, day1Course.id, "SM", "12:08", day1Course.defaultStartHole, "1002", "Vũ Đức Thắng", "14", "Hoàng Gia Huy", "16", "AUTO"]
      ];
    }

    const sheetData = sanitizeSheetRows([headers, ...rows]);
    const fileSlug = sanitizeFileSlug(settings.name);
    const exportSlug = sanitizeFileSlug(slug || settings.name);
    const dateStamp = formatDateYYYYMMDD(date);

    const daysCount = Number(settings.matchDaysCount) || (settings.multiDayMatchPlay ? 2 : 1);
    const guideData = sanitizeSheetRows([
      [`HƯỚNG DẪN NHẬP CẶP ĐẤU ĐỐI KHÁNG (MATCH PLAY) — ${settings.name || "GIẢI GOLF"}`],
      [""],
      [`1. Đội A: ${settings.teamAName || "Đội A"} | Đội B: ${settings.teamBName || "Đội B"}`],
      [
        `2. Cụm sân mặc định: Ngày 1 = ${day1Course.fullLabel}` +
          (daysCount >= 2 ? ` | Ngày 2 = ${day2Course.fullLabel}` : "") +
          (daysCount >= 3 ? ` | Ngày 3 = ${day3Course.fullLabel}` : "")
      ],
      ["   (Cột 'Cụm Sân (AB/BC/CA)' cho phép chỉ định riêng AB, BC hoặc CA cho từng trận nếu giải chia nhiều sân trong cùng 1 ngày; để trống sẽ lấy theo Ngày đấu.)"],
      ["3. Cột 'Thể Thức 4B/SM': Nhập '4B' (Fourball 2v2, ngăn cách 2 tên và 2 HDC bằng dấu '&') hoặc 'SM' (Single Match 1v1)."],
      ["4. Cột 'UP Chấp': Để trống hoặc ghi 'AUTO' để hệ thống tự tính theo luật giải; hoặc nhập 1, -0.5, 0 nếu BTC chốt riêng."],
      ["5. Cột 'Mã Trận PIN': Mỗi trận có 1 mã PIN bí mật riêng biệt để phát cho Caddie nhập điểm."],
      ["6. Lưu file (.xlsx) và tải lên ở mục Admin -> Xem trước (Preview) -> Xác Nhận Nạp Lên Server."]
    ]);

    const colWidths = [
      { wch: 7 },
      { wch: 10 },
      { wch: 18 },
      { wch: 15 },
      { wch: 12 },
      { wch: 14 },
      { wch: 15 },
      { wch: 36 },
      { wch: 12 },
      { wch: 36 },
      { wch: 12 },
      { wch: 14 }
    ];

    return {
      headers,
      rows,
      sheetData,
      guideData,
      summaryData: buildRosterSummarySheetData(tournament, false, date),
      colWidths,
      sheetName: "Danh_Sach_Tran_Dau",
      textColIndexes: [6],
      xlsxName: `${fileSlug}_DanhSach_MatchPlay.xlsx`,
      csvName: `${fileSlug}_DanhSach_MatchPlay.csv`,
      exportXlsxName: `${exportSlug}_DanhSachGolfer_${dateStamp}.xlsx`,
      exportCsvName: `${exportSlug}_DanhSachGolfer_${dateStamp}.csv`,
      hasData
    };
  },

  async downloadDynamicTemplate(tournament) {
    await ensureSheetJsLoaded();
    const settings = tournament?.settings || {};
    const isStroke = isStrokePlayFormat(settings.formatType);
    if (isStroke) {
      return this.downloadStrokePlayTemplate(tournament);
    }
    return this.downloadMatchPlayTemplate(tournament);
  },

  downloadStrokePlayTemplate(tournament) {
    const built = this.buildStrokeSheetData(tournament, { allowSample: true, includePins: true });
    if (typeof window !== "undefined" && typeof window.XLSX !== "undefined") {
      const wb = window.XLSX.utils.book_new();
      const ws = window.XLSX.utils.aoa_to_sheet(built.sheetData);
      ws["!cols"] = built.colWidths;
      window.XLSX.utils.book_append_sheet(wb, ws, built.sheetName);

      const wsGuide = window.XLSX.utils.aoa_to_sheet(built.guideData);
      wsGuide["!cols"] = [{ wch: 115 }];
      window.XLSX.utils.book_append_sheet(wb, wsGuide, "Huong_Dan");

      window.XLSX.writeFile(wb, built.xlsxName);
      return built.xlsxName;
    }

    downloadCsvFallback(built.sheetData, built.csvName);
    return built.csvName;
  },

  downloadMatchPlayTemplate(tournament) {
    const built = this.buildMatchSheetData(tournament, { allowSample: true, includePins: true });
    if (typeof window !== "undefined" && typeof window.XLSX !== "undefined") {
      const wb = window.XLSX.utils.book_new();
      const ws = window.XLSX.utils.aoa_to_sheet(built.sheetData);
      ws["!cols"] = built.colWidths;
      window.XLSX.utils.book_append_sheet(wb, ws, built.sheetName);

      const wsGuide = window.XLSX.utils.aoa_to_sheet(built.guideData);
      wsGuide["!cols"] = [{ wch: 115 }];
      window.XLSX.utils.book_append_sheet(wb, wsGuide, "Huong_Dan");

      window.XLSX.writeFile(wb, built.xlsxName);
      return built.xlsxName;
    }

    downloadCsvFallback(built.sheetData, built.csvName);
    return built.csvName;
  },

  async downloadRosterExport(tournament, { includePins = true, slug = "", date = new Date() } = {}) {
    if (!tournament) return null;
    const settings = tournament?.settings || {};
    const isStroke = isStrokePlayFormat(settings.formatType);
    const built = isStroke
      ? this.buildStrokeSheetData(tournament, { allowSample: false, includePins, slug, date })
      : this.buildMatchSheetData(tournament, { allowSample: false, includePins, slug, date });

    if (!built.hasData) {
      return null;
    }

    await ensureSheetJsLoaded();

    if (typeof window !== "undefined" && typeof window.XLSX !== "undefined") {
      const wb = window.XLSX.utils.book_new();
      const ws = window.XLSX.utils.aoa_to_sheet(built.sheetData);
      ws["!cols"] = built.colWidths;
      forceTextColumnsInWorksheet(ws, built.textColIndexes, built.sheetData.length, window.XLSX);
      window.XLSX.utils.book_append_sheet(wb, ws, built.sheetName);

      const wsGuide = window.XLSX.utils.aoa_to_sheet(built.guideData);
      wsGuide["!cols"] = [{ wch: 115 }];
      window.XLSX.utils.book_append_sheet(wb, wsGuide, "Huong_Dan");

      const wsSummary = window.XLSX.utils.aoa_to_sheet(built.summaryData);
      wsSummary["!cols"] = [{ wch: 32 }, { wch: 48 }];
      window.XLSX.utils.book_append_sheet(wb, wsSummary, "Tong_Hop");

      window.XLSX.writeFile(wb, built.exportXlsxName);
      return built.exportXlsxName;
    }

    downloadCsvFallback(built.sheetData, built.exportCsvName);
    return built.exportCsvName;
  },

  buildStrokeScoreSummaryRows(tournament, evaluation = null) {
    const settings = tournament?.settings || {};
    const formatType = settings.formatType || "stroke_net";
    const isStableford = formatType === "stroke_stableford";
    const resolvedEval =
      evaluation && evaluation.mode === "stroke"
        ? evaluation
        : StrokePlayEngine.evaluateTournament(tournament || {});

    const rawCompeting = Array.isArray(resolvedEval?.netLeaderboard) ? resolvedEval.netLeaderboard : [];
    const competing =
      isStableford || rawCompeting.length === 0
        ? rawCompeting
        : StrokePlayEngine.rankGolfers(rawCompeting, "net", settings);
    const excluded = Array.isArray(resolvedEval?.excludedGolfers) ? resolvedEval.excludedGolfers : [];
    const allRows = [...competing, ...excluded];

    const headers = [
      "STT",
      "Flight",
      "Họ và Tên Golfer",
      "CLB / Đội",
      "Bảng Đấu",
      "HDC Sân",
      "Gross",
      isStableford ? "Điểm Stableford" : "Net",
      "+/- Par",
      "Số hố",
      "Trạng thái",
      "Giải thưởng dự kiến"
    ];

    const rows = allRows.map((g, idx) => {
      const flightLabel =
        g.flightName || (g.flightNumber ? `Flight ${String(g.flightNumber).padStart(2, "0")}` : "");
      const hasNumericHdc =
        g.effectiveHdc !== "" &&
        g.effectiveHdc !== null &&
        g.effectiveHdc !== undefined &&
        Number.isFinite(Number(g.effectiveHdc));
      const hdcCell = hasNumericHdc ? Number(g.effectiveHdc) : g.effectiveHdc || "";
      const played = Number(g.played) || 0;
      const grossCell = played > 0 && Number.isFinite(g.rawGrossTotal) ? g.rawGrossTotal : "";
      const netCell =
        played > 0
          ? isStableford
            ? Number.isFinite(g.stablefordTotal)
              ? g.stablefordTotal
              : ""
            : Number.isFinite(g.officialNet)
              ? g.officialNet
              : ""
          : "";
      const toParCell =
        !isStableford && played > 0 && Number.isFinite(g.officialNetToPar) ? g.officialNetToPar : "";
      const statusText = g.excluded
        ? g.excludedByGuestPolicy
          ? "OB (KM)"
          : "OB"
        : g.isFinished
          ? "Hoàn thành"
          : played > 0
            ? "Đang đánh"
            : "Chưa xuất phát";

      return [
        idx + 1,
        flightLabel,
        g.name || "",
        g.club || "",
        g.divisionName || "",
        hdcCell,
        grossCell,
        netCell,
        toParCell,
        played,
        statusText,
        g.prizeBadge?.label || ""
      ];
    });

    return {
      headers,
      rows,
      sheetData: sanitizeSheetRows([headers, ...rows]),
      slug: sanitizeFileSlug(settings.name),
      evaluation: resolvedEval
    };
  },

  buildTeamScoreSummarySheet(tournament, evaluation = null) {
    const resolvedEval =
      evaluation && evaluation.mode === "stroke"
        ? evaluation
        : StrokePlayEngine.evaluateTournament(tournament || {});
    const teamEval = resolvedEval?.teamCompetition;
    if (!teamEval || !teamEval.enabled) return null;

    const settings = tournament?.settings || {};
    const cfg = teamEval.config || {};
    const divs = Array.isArray(teamEval.divisions) ? teamEval.divisions : [];
    const teams = Array.isArray(teamEval.teams) ? teamEval.teams : [];
    const totalCols = Math.max(10, 7 + divs.length);
    const lastColIdx = totalCols - 1;
    const padRow = (arr) => {
      const out = [...arr];
      while (out.length < totalCols) out.push("");
      return out;
    };

    const courseComboText = (resolvedEval.usedCourseCombos || [resolvedEval.course?.id || "AB"]).join(" + ");
    const divCodesText = divs.map((d) => d.code).join(", ");
    const merges = [];
    const aoa = [];
    const pushMerge = (r, c1, c2) => {
      if (c2 > c1) merges.push({ s: { r, c: c1 }, e: { r, c: c2 } });
    };

    // Tiêu đề tổng quan
    aoa.push(padRow([`TỔNG HỢP KẾT QUẢ ĐỒNG ĐỘI — ${(cfg.title || settings.name || "GIẢI ĐẤU").toUpperCase()}`]));
    pushMerge(0, 0, lastColIdx);
    aoa.push(
      padRow([
        `${resolvedEval.course?.venueName || "Dragon Golf Links"} (Cụm sân ${courseComboText}) • Tính tổng Net ${teamEval.countBestPerDiv} VĐV tốt nhất mỗi bảng ${divCodesText} (${teamEval.targetCountedTotal} VĐV/đội) • Tie-break: Tổng HDC ${teamEval.targetCountedTotal} VĐV thấp hơn`
      ])
    );
    pushMerge(1, 0, lastColIdx);
    aoa.push(padRow([]));

    // Phần I: Bảng xếp hạng đồng đội
    const sec1Row = aoa.length;
    aoa.push(padRow(["I. BẢNG XẾP HẠNG ĐỒNG ĐỘI"]));
    pushMerge(sec1Row, 0, lastColIdx);

    aoa.push(
      padRow([
        "Hạng",
        "Đội / CLB",
        ...divs.map((d) => `Net ${d.name} (Top ${teamEval.countBestPerDiv})`),
        `TỔNG NET ${teamEval.targetCountedTotal} VĐV`,
        `TỔNG HDC ${teamEval.targetCountedTotal} VĐV (Tie-break)`,
        "Số VĐV đủ điểm",
        "Giải thưởng",
        "Ghi chú"
      ])
    );

    if (teams.length === 0) {
      const emptyTeamRow = aoa.length;
      aoa.push(padRow(["Chưa có dữ liệu CLB / VĐV thi đấu Đồng Đội."]));
      pushMerge(emptyTeamRow, 0, lastColIdx);
    } else {
      teams.forEach((team) => {
        const rankCell =
          team.rank === null ? "-" : team.isTied ? team.rankLabel : team.rank;
        const divCells = divs.map((d) => {
          const dr = (team.divisions || []).find((x) => x.code === d.code);
          if (!dr || dr.countedCount <= 0) return "";
          return dr.isAllCountedFinished ? dr.totalOfficialNet : dr.totalNetToParText;
        });
        const totalNetCell =
          team.countedTotal <= 0
            ? ""
            : team.isAllCountedFinished
              ? team.totalOfficialNet
              : team.totalNetToParText;
        const totalHdcCell = team.totalTeamHdc !== null ? team.totalTeamHdc : "";
        aoa.push(
          padRow([
            rankCell,
            team.clubName || "",
            ...divCells,
            totalNetCell,
            totalHdcCell,
            team.countedTotal,
            team.award?.label || "",
            team.tieBreakNote || ""
          ])
        );
      });
    }

    aoa.push(padRow([]));

    // Phần II: Danh sách chi tiết từng CLB theo bảng đấu
    const sec2Row = aoa.length;
    aoa.push(padRow([`II. DANH SÁCH VĐV CHÍNH THỨC CÁC ĐỘI (${teamEval.targetRosterTotal} VĐV/ĐỘI)`]));
    pushMerge(sec2Row, 0, lastColIdx);

    teams.forEach((team) => {
      aoa.push(padRow([]));
      const divBreakdown = (team.divisions || []).map((d) => `${d.rosterCount}${d.code}`).join(" • ");
      const teamBannerRow = aoa.length;
      aoa.push(
        padRow([
          `ĐỘI TUYỂN ${String(team.clubName || "").toUpperCase()} (${team.rosterCount}/${team.targetRosterTotal} VĐV: ${divBreakdown})`
        ])
      );
      pushMerge(teamBannerRow, 0, 9);

      aoa.push(
        padRow([
          "STT",
          "Bảng ĐĐ",
          "HDC Tối Đa",
          "Họ và Tên VĐV",
          "Gross",
          "HDC App",
          "HDC Áp Dụng ĐĐ",
          "Net Đồng Đội",
          "Trạng thái",
          `Kết quả Top ${teamEval.countBestPerDiv}`
        ])
      );

      let stt = 0;
      (team.divisions || []).forEach((divRes) => {
        (divRes.members || []).forEach((m) => {
          stt++;
          const grossCell = m.played > 0 && Number.isFinite(m.rawGrossTotal) ? m.rawGrossTotal : "";
          const appHdcCell = Number.isFinite(Number(m.originalHdc)) ? Number(m.originalHdc) : "";
          const teamHdcCell = Number.isFinite(Number(m.teamHdc)) ? Number(m.teamHdc) : "";
          const teamNetCell =
            m.excluded || m.played <= 0
              ? ""
              : m.isFinished
                ? m.teamNet
                : m.teamNetToParText;
          const statusLabel = m.excluded
            ? "OB"
            : m.isFinished
              ? "Hoàn thành"
              : m.played > 0
                ? `Đang đánh (${m.played} hố)`
                : "Chưa xuất phát";
          const roleLabel =
            m.role === "counted"
              ? "Tính điểm"
              : m.role === "dropped"
                ? "Bỏ (cao nhất)"
                : m.role === "excluded"
                  ? "OB (Không tính)"
                  : "Chưa đủ điểm";

          aoa.push(
            padRow([
              stt,
              divRes.code,
              divRes.maxHdc,
              m.name || "",
              grossCell,
              appHdcCell,
              teamHdcCell,
              teamNetCell,
              statusLabel,
              roleLabel
            ])
          );
        });
      });

      const sumRowIdx = aoa.length;
      const sumNetCell =
        team.countedTotal <= 0
          ? ""
          : team.isAllCountedFinished
            ? team.totalOfficialNet
            : team.totalNetToParText;
      aoa.push(
        padRow([
          `TỔNG KẾT ${String(team.clubName || "").toUpperCase()} (TOP ${teamEval.countBestPerDiv} MỖI BẢNG = ${team.targetCountedTotal} VĐV)`,
          "",
          "",
          "",
          "",
          "",
          team.totalTeamHdc !== null ? team.totalTeamHdc : "",
          sumNetCell,
          "",
          `${team.countedTotal}/${team.targetCountedTotal} VĐV`
        ])
      );
      pushMerge(sumRowIdx, 0, 5);
    });

    const colWidths = [
      { wch: 8 },
      { wch: 18 },
      { wch: 16 },
      { wch: 28 },
      { wch: 16 },
      { wch: 18 },
      { wch: 20 },
      { wch: 16 },
      { wch: 22 },
      { wch: 24 }
    ];
    while (colWidths.length < totalCols) colWidths.push({ wch: 18 });

    return {
      sheetData: sanitizeSheetRows(aoa),
      merges,
      colWidths
    };
  },

  async downloadStrokeScoreSummary(tournament, evaluation = null) {
    await ensureSheetJsLoaded();
    const { sheetData, slug, evaluation: resolvedEval } = this.buildStrokeScoreSummaryRows(
      tournament,
      evaluation
    );
    const teamSheet = this.buildTeamScoreSummarySheet(tournament, resolvedEval);
    const xlsxName = `${slug}_KetQua_Diem.xlsx`;

    if (typeof window !== "undefined" && typeof window.XLSX !== "undefined") {
      const wb = window.XLSX.utils.book_new();
      const ws = window.XLSX.utils.aoa_to_sheet(sheetData);
      ws["!cols"] = [6, 12, 28, 18, 12, 10, 10, 14, 10, 9, 16, 26].map((wch) => ({ wch }));
      ws["!autofilter"] = { ref: `A1:L${Math.max(2, sheetData.length)}` };
      window.XLSX.utils.book_append_sheet(wb, ws, "Data");

      if (teamSheet) {
        const wsTeam = window.XLSX.utils.aoa_to_sheet(teamSheet.sheetData);
        wsTeam["!cols"] = teamSheet.colWidths;
        if (teamSheet.merges.length > 0) {
          wsTeam["!merges"] = teamSheet.merges;
        }
        window.XLSX.utils.book_append_sheet(wb, wsTeam, "Dong_Doi");
      }

      window.XLSX.writeFile(wb, xlsxName);
      return xlsxName;
    }

    const csvName = `${slug}_KetQua_Diem.csv`;
    downloadCsvFallback(sheetData, csvName);
    return csvName;
  }
};
