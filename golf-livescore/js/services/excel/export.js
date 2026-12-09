/**
 * Xuất File Excel / CSV mẫu động cho Đấu Gậy (Stroke Play) & Đối Kháng (Match Play).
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
  isAutoSys36Hdc
} from "../../engines/stroke-play-engine.js";
import {
  ensureSheetJsLoaded,
  sanitizeFileSlug,
  sanitizeSheetRows,
  downloadCsvFallback
} from "./schema.js";

export const excelExportMixin = {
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
    const settings = tournament?.settings || {};
    const primaryCombo = normalizeCourseComboId(settings.courseCombo || "AB");
    const activeCombos = normalizeActiveCourseCombos(settings.activeCourseCombos, primaryCombo);
    const divisions = StrokePlayEngine.normalizeDivisions(settings.divisions);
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
      "CLB / Đội"
    ];

    const configuredClubs = Array.isArray(settings.clubs)
      ? settings.clubs.map((c) => String(c?.name || "").trim()).filter(Boolean)
      : [];

    let rows = [];
    if (flights.length > 0) {
      const divNameById = new Map(divisions.map((d) => [d.id, d.name]));
      flights.forEach((fl) => {
        const flCombo = normalizeCourseComboId(fl.courseCombo || primaryCombo, primaryCombo);
        const flCourse = getCourseData(flCombo);
        (fl.players || []).forEach((p) => {
          const blankSys36 = isAutoSys36Hdc(p.hdc, p.useSystem36);
          rows.push([
            fl.flightName || `Flight ${String(fl.flightNumber).padStart(2, "0")}`,
            flCombo,
            fl.teeTime || "06:30",
            fl.startHole || flCourse.defaultStartHole,
            fl.pin || "",
            p.name || "",
            p.vga || "",
            blankSys36 ? "" : p.hdc ?? 0,
            p.isAutoDivision ? "" : p.divisionId ? divNameById.get(p.divisionId) || p.divisionId : "",
            p.club || ""
          ]);
        });
      });
    } else {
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
        const fPin = String(1801 + i);
        const tee = `06:${String(30 + i * 8).padStart(2, "0")}`;
        sampleGroups[i % sampleGroups.length].forEach(([name, vga, hdc, div], pIdx) => {
          const sampleClub =
            configuredClubs.length > 0 ? configuredClubs[(i * 4 + pIdx) % configuredClubs.length] : "";
          rows.push([fLabel, cId, tee, startH, fPin, name, vga, hdc, div, sampleClub]);
        });
      }
    }

    const sheetData = sanitizeSheetRows([headers, ...rows]);
    const slug = sanitizeFileSlug(settings.name);
    const xlsxName = `${slug}_DanhSach_StrokePlay.xlsx`;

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
      ["3. Cột 'Mã Nhóm / PIN Caddie': Mỗi Flight dùng 1 mã PIN duy nhất. Có thể chỉ điền ở dòng đầu tiên của Flight hoặc để trống để hệ thống tự sinh mã 4 số."],
      ["4. Cột 'HDC Sân': Nhập số nguyên (kể cả HDC = 0). Nếu ĐỂ TRỐNG ô HDC Sân, hệ thống sẽ tự động tính HDC ngày theo System 36, tự phân bảng và tính điểm Net chính thức."],
      ["5. Cột 'Bảng Đấu': Có thể ĐỂ TRỐNG để hệ thống tự động phân bảng theo khoảng HDC, hoặc điền tên bảng ngắn gọn (VD: A, B, C, Nữ — gõ 'A' hay 'Bảng A' đều khớp)."],
      ["6. Cột 'CLB / Đội' (TÙY CHỌN): Có thể ĐỂ TRỐNG nếu không chia CLB. Nếu điền trùng tên CLB đã khai báo logo trong Admin, Bảng Xếp Hạng sẽ tự động hiển thị logo CLB bên cạnh tên Golfer."],
      ["7. Cấu hình Bảng đấu hiện tại:"],
      ...divGuideLines.map((l) => [l]),
      ["8. Lưu file (.xlsx) và tải lên trong trang Admin -> Xem trước (Preview) -> Xác Nhận Nạp Lên Server."]
    ]);

    if (typeof window.XLSX !== "undefined") {
      const wb = window.XLSX.utils.book_new();
      const ws = window.XLSX.utils.aoa_to_sheet(sheetData);
      ws["!cols"] = [
        { wch: 14 },
        { wch: 18 },
        { wch: 12 },
        { wch: 14 },
        { wch: 22 },
        { wch: 28 },
        { wch: 14 },
        { wch: 11 },
        { wch: 18 },
        { wch: 22 }
      ];
      window.XLSX.utils.book_append_sheet(wb, ws, "Danh_Sach_Golfer");

      const wsGuide = window.XLSX.utils.aoa_to_sheet(guideData);
      wsGuide["!cols"] = [{ wch: 115 }];
      window.XLSX.utils.book_append_sheet(wb, wsGuide, "Huong_Dan");

      window.XLSX.writeFile(wb, xlsxName);
      return xlsxName;
    }

    const csvName = `${slug}_DanhSach_StrokePlay.csv`;
    downloadCsvFallback(sheetData, csvName);
    return csvName;
  },

  downloadMatchPlayTemplate(tournament) {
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
        return [
          day,
          m.matchNumber,
          mCourse.id,
          m.format,
          m.teeTime || "12:00",
          m.startHole || mCourse.defaultStartHole,
          m.pin || "",
          (m.teamAPlayers || []).map((p) => p.name).join(" & "),
          (m.teamAPlayers || []).map((p) => p.hdc).join(" & "),
          (m.teamBPlayers || []).map((p) => p.name).join(" & "),
          (m.teamBPlayers || []).map((p) => p.hdc).join(" & "),
          numericUp
        ];
      });
    } else {
      rows = [
        [1, 1, day1Course.id, "4B", "12:00", day1Course.defaultStartHole, "1001", "Nguyễn Văn An & Trần Minh Tuấn", "8 & 10", "Lê Hoàng Nam & Phạm Quốc Bảo", "9 & 12", "AUTO"],
        [1, 2, day1Course.id, "SM", "12:08", day1Course.defaultStartHole, "1002", "Vũ Đức Thắng", "14", "Hoàng Gia Huy", "16", "AUTO"]
      ];
    }

    const sheetData = sanitizeSheetRows([headers, ...rows]);
    const slug = sanitizeFileSlug(settings.name);
    const xlsxName = `${slug}_DanhSach_MatchPlay.xlsx`;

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

    if (typeof window.XLSX !== "undefined") {
      const wb = window.XLSX.utils.book_new();
      const ws = window.XLSX.utils.aoa_to_sheet(sheetData);
      ws["!cols"] = [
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
      window.XLSX.utils.book_append_sheet(wb, ws, "Danh_Sach_Tran_Dau");

      const wsGuide = window.XLSX.utils.aoa_to_sheet(guideData);
      wsGuide["!cols"] = [{ wch: 115 }];
      window.XLSX.utils.book_append_sheet(wb, wsGuide, "Huong_Dan");

      window.XLSX.writeFile(wb, xlsxName);
      return xlsxName;
    }

    const csvName = `${slug}_DanhSach_MatchPlay.csv`;
    downloadCsvFallback(sheetData, csvName);
    return csvName;
  },

  buildStrokeScoreSummaryRows(tournament, evaluation = null) {
    const settings = tournament?.settings || {};
    const formatType = settings.formatType || "stroke_net";
    const isStableford = formatType === "stroke_stableford";
    const resolvedEval =
      evaluation && evaluation.mode === "stroke"
        ? evaluation
        : StrokePlayEngine.evaluateTournament(tournament || {});

    const competing = Array.isArray(resolvedEval?.netLeaderboard) ? resolvedEval.netLeaderboard : [];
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
        ? "OB"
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
      slug: sanitizeFileSlug(settings.name)
    };
  },

  async downloadStrokeScoreSummary(tournament, evaluation = null) {
    await ensureSheetJsLoaded();
    const { sheetData, slug } = this.buildStrokeScoreSummaryRows(tournament, evaluation);
    const xlsxName = `${slug}_KetQua_Diem.xlsx`;

    if (typeof window !== "undefined" && typeof window.XLSX !== "undefined") {
      const wb = window.XLSX.utils.book_new();
      const ws = window.XLSX.utils.aoa_to_sheet(sheetData);
      ws["!cols"] = [6, 12, 28, 18, 12, 10, 10, 14, 10, 9, 16, 26].map((wch) => ({ wch }));
      window.XLSX.utils.book_append_sheet(wb, ws, "KetQua_Diem");
      window.XLSX.writeFile(wb, xlsxName);
      return xlsxName;
    }

    const csvName = `${slug}_KetQua_Diem.csv`;
    downloadCsvFallback(sheetData, csvName);
    return csvName;
  }
};
