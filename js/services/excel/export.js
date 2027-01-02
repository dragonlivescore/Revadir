/**
 * Xuất File Excel / CSV mẫu động & Xuất danh sách Golfer hiện tại
 * cho Đấu Gậy (Stroke Play) & Đối Kháng (Match Play).
 */

import {
  getCourseData,
  normalizeCourseComboId,
  normalizeActiveCourseCombos
} from "../../config/courses.js";
import {
  MatchPlayEngine,
  normalizeMatchDay,
  formatMatchHandicapSummary
} from "../../engines/match-play-engine.js";
import {
  StrokePlayEngine,
  isStrokePlayFormat,
  isPeoriaFormat,
  normalizePeoriaConfig,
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
import { buildExportManifest, formatVietnamDateStamp } from "../export/manifest.js";

function emitProgress(onProgress, percent, label) {
  if (typeof onProgress !== "function") return;
  try {
    const safePct = Math.max(0, Math.min(100, Math.round(Number(percent) || 0)));
    onProgress(safePct, String(label || ""));
  } catch (_) {}
}

async function ensureSheetJsWithRetry(maxAttempts = 2) {
  if (typeof window !== "undefined" && typeof window.XLSX !== "undefined") {
    return window.XLSX;
  }
  const attempts = Math.max(1, Number(maxAttempts) || 2);
  for (let i = 0; i < attempts; i++) {
    const loaded = await ensureSheetJsLoaded();
    if (loaded || (typeof window !== "undefined" && typeof window.XLSX !== "undefined")) {
      return loaded || window.XLSX;
    }
  }
  return null;
}

function compareTextDeterministic(a, b) {
  return String(a || "").localeCompare(String(b || ""), "vi");
}

function compareFlightsDeterministic(a, b) {
  const numA = Number(a?.flightNumber);
  const numB = Number(b?.flightNumber);
  const safeA = Number.isFinite(numA) ? numA : Infinity;
  const safeB = Number.isFinite(numB) ? numB : Infinity;
  if (safeA !== safeB) return safeA - safeB;
  return compareTextDeterministic(a?.id, b?.id);
}

function compareMatchesDeterministic(a, b) {
  const dayA = normalizeMatchDay(a?.day);
  const dayB = normalizeMatchDay(b?.day);
  if (dayA !== dayB) return dayA - dayB;
  const numA = Number(a?.matchNumber);
  const numB = Number(b?.matchNumber);
  const safeA = Number.isFinite(numA) ? numA : Infinity;
  const safeB = Number.isFinite(numB) ? numB : Infinity;
  if (safeA !== safeB) return safeA - safeB;
  return compareTextDeterministic(a?.id, b?.id);
}

function compareExcludedGolfersDeterministic(a, b) {
  const flA = Number(a?.flightNumber);
  const flB = Number(b?.flightNumber);
  const safeFlA = Number.isFinite(flA) ? flA : Infinity;
  const safeFlB = Number.isFinite(flB) ? flB : Infinity;
  if (safeFlA !== safeFlB) return safeFlA - safeFlB;
  const nameCmp = compareTextDeterministic(a?.name, b?.name);
  if (nameCmp !== 0) return nameCmp;
  return compareTextDeterministic(a?.id, b?.id);
}

function buildManifestSheetRows(manifest) {
  if (!manifest || typeof manifest !== "object") return [];
  return sanitizeSheetRows([
    ["Thuộc tính", "Giá trị"],
    ["tournamentSlug", manifest.tournamentSlug || ""],
    ["generatedAt", manifest.generatedAt || ""],
    ["timezone", manifest.timezone || "Asia/Ho_Chi_Minh"],
    ["officialStatus", manifest.officialStatus || "DRAFT"],
    ["sourceEngine", manifest.sourceEngine || "pocketbase"],
    ["revision", manifest.revision ?? 0],
    ["parityChecksum", manifest.parityChecksum || ""],
    ["exportKind", manifest.exportKind || "result"],
    ["schemaVersion", manifest.schemaVersion ?? 1]
  ]);
}

function formatDateYYYYMMDD(date = new Date()) {
  return formatVietnamDateStamp(date);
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
    const divisions = StrokePlayEngine.getEffectiveDivisions(settings);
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
      .sort((a, b) => (b[1] - a[1]) || compareTextDeterministic(a[0], b[0]))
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
  buildStrokeSheetData(
    tournament,
    { allowSample = true, includePins = true, slug = "", date = new Date(), exportKind = "", sourceEngine = "pocketbase" } = {}
  ) {
    const settings = tournament?.settings || {};
    const primaryCombo = normalizeCourseComboId(settings.courseCombo || "AB");
    const activeCombos = normalizeActiveCourseCombos(settings.activeCourseCombos, primaryCombo);
    const divisions = StrokePlayEngine.getEffectiveDivisions(settings);
    const teamCfg = normalizeTeamCompetitionConfig(settings.teamCompetition);
    const includeTeamCol = Boolean(teamCfg.enabled);
    const teamDivCodesHint = (teamCfg.divisions || []).map((d) => d.code).join("/");
    const flights = Array.isArray(tournament?.flights)
      ? [...tournament.flights].sort(compareFlightsDeterministic)
      : [];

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

    const showNegCutInGuide =
      settings.formatType !== "stroke_stableford" && settings.formatType !== "stroke_sys36";
    const divGuideLines = settings.noDivisions
      ? [
          `   * Giải đấu đang bật chế độ KHÔNG CHIA BẢNG — toàn bộ Golfer thi đấu chung 1 bảng (có thể để trống cột 'Bảng Đấu')` +
            (showNegCutInGuide
              ? divisions[0]?.negCutLimit !== null && divisions[0]?.negCutLimit !== undefined
                ? ` (Cắt âm tối đa ${divisions[0].negCutLimit} gậy)`
                : " (Không cắt âm)"
              : "")
        ]
      : divisions.map(
          (d) =>
            `   * Bảng ${d.name} (điền "${d.name}"): HDC từ ${d.minHdc} đến ${d.maxHdc}` +
            (showNegCutInGuide
              ? d.negCutLimit !== null
                ? ` (Cắt âm tối đa ${d.negCutLimit} gậy)`
                : " (Không cắt âm)"
              : "")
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

    const resolvedExportKind = exportKind || (allowSample ? "template" : "roster");
    const manifest = buildExportManifest({
      tournament,
      slug: slug || tournament?.slug || settings.slug || "",
      sourceEngine,
      officialStatus: settings.resultStatus || "DRAFT",
      exportKind: resolvedExportKind,
      options: {
        allowSample: Boolean(allowSample),
        includeTeamCol
      },
      generatedAt: date instanceof Date && !Number.isNaN(date.getTime()) ? date.toISOString() : undefined
    });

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
      hasData,
      exportKind: resolvedExportKind,
      manifest
    };
  },

  buildMatchSheetData(
    tournament,
    { allowSample = true, includePins = true, slug = "", date = new Date(), exportKind = "", sourceEngine = "pocketbase" } = {}
  ) {
    const settings = tournament?.settings || {};
    const hideLaterDays =
      includePins === false &&
      !["OFFICIAL", "ARCHIVED"].includes(String(settings.resultStatus || "").trim().toUpperCase()) &&
      Boolean(settings.multiDayMatchPlay && !settings.showDay2Public);
    const matches = Array.isArray(tournament?.matches)
      ? [...tournament.matches]
          .filter((m) => !hideLaterDays || normalizeMatchDay(m.day) < 2)
          .sort(compareMatchesDeterministic)
      : [];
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
          (!hideLaterDays && daysCount >= 2 ? ` | Ngày 2 = ${day2Course.fullLabel}` : "") +
          (!hideLaterDays && daysCount >= 3 ? ` | Ngày 3 = ${day3Course.fullLabel}` : "")
      ],
      ["   (Cột 'Cụm Sân (AB/BC/CA)' cho phép chỉ định riêng AB, BC hoặc CA cho từng trận nếu giải chia nhiều sân trong cùng 1 ngày; để trống sẽ lấy theo Ngày đấu.)"],
      ["3. Cột 'Thể Thức 4B/SM': Nhập '4B' (Fourball 2v2, ngăn cách 2 tên và 2 HDC bằng dấu '&') hoặc 'SM' (Single Match 1v1)."],
      ["4. Cột 'UP Chấp': Để trống hoặc ghi 'AUTO' để hệ thống tự tính theo luật giải (" +
        (settings.formatType === "match_scratch" || settings.matchHandicapRule === "scratch"
          ? "Không chấp 0 UP"
          : formatMatchHandicapSummary(settings.matchHandicapConfig)) +
        "); hoặc nhập 1, -0.5, 0 nếu BTC chốt riêng."],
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

    const resolvedExportKind = exportKind || (allowSample ? "template" : "roster");
    const manifest = buildExportManifest({
      tournament,
      slug: slug || tournament?.slug || settings.slug || "",
      sourceEngine,
      officialStatus: settings.resultStatus || "DRAFT",
      exportKind: resolvedExportKind,
      options: {
        allowSample: Boolean(allowSample)
      },
      generatedAt: date instanceof Date && !Number.isNaN(date.getTime()) ? date.toISOString() : undefined
    });

    const summaryTournament = hideLaterDays ? { ...tournament, matches } : tournament;
    return {
      headers,
      rows,
      sheetData,
      guideData,
      summaryData: buildRosterSummarySheetData(summaryTournament, false, date),
      colWidths,
      sheetName: "Danh_Sach_Tran_Dau",
      textColIndexes: [6],
      xlsxName: `${fileSlug}_DanhSach_MatchPlay.xlsx`,
      csvName: `${fileSlug}_DanhSach_MatchPlay.csv`,
      exportXlsxName: `${exportSlug}_DanhSachGolfer_${dateStamp}.xlsx`,
      exportCsvName: `${exportSlug}_DanhSachGolfer_${dateStamp}.csv`,
      hasData,
      exportKind: resolvedExportKind,
      manifest
    };
  },

  async downloadDynamicTemplate(tournament, options = {}) {
    await ensureSheetJsWithRetry(2);
    const settings = tournament?.settings || {};
    const isStroke = isStrokePlayFormat(settings.formatType);
    if (isStroke) {
      return this.downloadStrokePlayTemplate(tournament, options);
    }
    return this.downloadMatchPlayTemplate(tournament, options);
  },

  downloadStrokePlayTemplate(tournament, options = {}) {
    const built = this.buildStrokeSheetData(tournament, {
      allowSample: true,
      includePins: true,
      exportKind: "template",
      slug: options?.slug || "",
      sourceEngine: options?.sourceEngine || "pocketbase"
    });
    if (typeof window !== "undefined" && typeof window.XLSX !== "undefined") {
      const wb = window.XLSX.utils.book_new();
      const ws = window.XLSX.utils.aoa_to_sheet(built.sheetData);
      forceTextColumnsInWorksheet(ws, built.textColIndexes, built.sheetData.length, window.XLSX);
      ws["!cols"] = built.colWidths;
      window.XLSX.utils.book_append_sheet(wb, ws, built.sheetName);

      const wsGuide = window.XLSX.utils.aoa_to_sheet(built.guideData);
      wsGuide["!cols"] = [{ wch: 115 }];
      window.XLSX.utils.book_append_sheet(wb, wsGuide, "Huong_Dan");

      if (options?.includeManifestSheet === true) {
        const wsManifest = window.XLSX.utils.aoa_to_sheet(buildManifestSheetRows(built.manifest));
        wsManifest["!cols"] = [{ wch: 24 }, { wch: 48 }];
        window.XLSX.utils.book_append_sheet(wb, wsManifest, "Manifest");
      }

      window.XLSX.writeFile(wb, built.xlsxName);
      this._lastExportResult = { filename: built.xlsxName, manifest: built.manifest, usedFallback: false };
      return options?.returnMeta === true ? this._lastExportResult : built.xlsxName;
    }

    downloadCsvFallback(built.sheetData, built.csvName);
    this._lastExportResult = { filename: built.csvName, manifest: built.manifest, usedFallback: true };
    return options?.returnMeta === true ? this._lastExportResult : built.csvName;
  },

  downloadMatchPlayTemplate(tournament, options = {}) {
    const built = this.buildMatchSheetData(tournament, {
      allowSample: true,
      includePins: true,
      exportKind: "template",
      slug: options?.slug || "",
      sourceEngine: options?.sourceEngine || "pocketbase"
    });
    if (typeof window !== "undefined" && typeof window.XLSX !== "undefined") {
      const wb = window.XLSX.utils.book_new();
      const ws = window.XLSX.utils.aoa_to_sheet(built.sheetData);
      forceTextColumnsInWorksheet(ws, built.textColIndexes, built.sheetData.length, window.XLSX);
      ws["!cols"] = built.colWidths;
      window.XLSX.utils.book_append_sheet(wb, ws, built.sheetName);

      const wsGuide = window.XLSX.utils.aoa_to_sheet(built.guideData);
      wsGuide["!cols"] = [{ wch: 115 }];
      window.XLSX.utils.book_append_sheet(wb, wsGuide, "Huong_Dan");

      if (options?.includeManifestSheet === true) {
        const wsManifest = window.XLSX.utils.aoa_to_sheet(buildManifestSheetRows(built.manifest));
        wsManifest["!cols"] = [{ wch: 24 }, { wch: 48 }];
        window.XLSX.utils.book_append_sheet(wb, wsManifest, "Manifest");
      }

      window.XLSX.writeFile(wb, built.xlsxName);
      this._lastExportResult = { filename: built.xlsxName, manifest: built.manifest, usedFallback: false };
      return options?.returnMeta === true ? this._lastExportResult : built.xlsxName;
    }

    downloadCsvFallback(built.sheetData, built.csvName);
    this._lastExportResult = { filename: built.csvName, manifest: built.manifest, usedFallback: true };
    return options?.returnMeta === true ? this._lastExportResult : built.csvName;
  },

  async downloadRosterExport(
    tournament,
    {
      includePins = true,
      slug = "",
      date = new Date(),
      onProgress = null,
      includeManifestSheet = false,
      sourceEngine = "pocketbase",
      returnMeta = false
    } = {}
  ) {
    if (!tournament) return null;
    emitProgress(onProgress, 15, "Đang tổng hợp danh sách golfer...");
    const settings = tournament?.settings || {};
    const isStroke = isStrokePlayFormat(settings.formatType);
    const built = isStroke
      ? this.buildStrokeSheetData(tournament, {
          allowSample: false,
          includePins,
          slug,
          date,
          exportKind: "roster",
          sourceEngine
        })
      : this.buildMatchSheetData(tournament, {
          allowSample: false,
          includePins,
          slug,
          date,
          exportKind: "roster",
          sourceEngine
        });

    if (!built.hasData) {
      return null;
    }

    emitProgress(onProgress, 45, "Đang tải thư viện Excel (SheetJS)...");
    await ensureSheetJsWithRetry(2);

    if (typeof window !== "undefined" && typeof window.XLSX !== "undefined") {
      emitProgress(onProgress, 75, "Đang tạo tệp Excel danh sách golfer...");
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

      if (includeManifestSheet === true) {
        const wsManifest = window.XLSX.utils.aoa_to_sheet(buildManifestSheetRows(built.manifest));
        wsManifest["!cols"] = [{ wch: 24 }, { wch: 48 }];
        window.XLSX.utils.book_append_sheet(wb, wsManifest, "Manifest");
      }

      window.XLSX.writeFile(wb, built.exportXlsxName);
      emitProgress(onProgress, 100, "Hoàn tất xuất tệp Excel danh sách golfer");
      const meta = { filename: built.exportXlsxName, manifest: built.manifest, usedFallback: false };
      this._lastExportResult = meta;
      return returnMeta ? meta : built.exportXlsxName;
    }

    emitProgress(onProgress, 80, "Chuyển sang xuất tệp CSV UTF-8 dự phòng...");
    downloadCsvFallback(built.sheetData, built.exportCsvName);
    emitProgress(onProgress, 100, "Hoàn tất xuất tệp CSV danh sách golfer");
    const meta = { filename: built.exportCsvName, manifest: built.manifest, usedFallback: true };
    this._lastExportResult = meta;
    return returnMeta ? meta : built.exportCsvName;
  },

  async downloadGolferRosterExcel(tournament, options = {}) {
    const safeOpts = options && typeof options === "object" ? options : {};
    return this.downloadRosterExport(tournament, {
      ...safeOpts,
      returnMeta: safeOpts.returnMeta !== undefined ? safeOpts.returnMeta : true
    });
  },

  buildStrokeScoreSummaryRows(tournament, evaluation = null, options = {}) {
    const isEvalObj = Boolean(evaluation && typeof evaluation === "object" && evaluation.mode);
    const resolvedOptions =
      !isEvalObj &&
      evaluation &&
      typeof evaluation === "object" &&
      (!options || Object.keys(options).length === 0)
        ? evaluation
        : options && typeof options === "object"
          ? options
          : {};
    const settings = tournament?.settings || {};
    const formatType = settings.formatType || "stroke_net";
    const isStableford = formatType === "stroke_stableford";
    const isPeoria = isPeoriaFormat(formatType);
    const resolvedEval =
      isEvalObj && evaluation.mode === "stroke"
        ? evaluation
        : StrokePlayEngine.evaluateTournament(tournament || {});

    const rawCompeting = Array.isArray(resolvedEval?.netLeaderboard) ? resolvedEval.netLeaderboard : [];
    const competing =
      isStableford || rawCompeting.length === 0
        ? rawCompeting
        : StrokePlayEngine.rankGolfers(rawCompeting, "net", settings);
    const excluded = Array.isArray(resolvedEval?.excludedGolfers)
      ? [...resolvedEval.excludedGolfers].sort(compareExcludedGolfersDeterministic)
      : [];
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
      const played = Number(g.played) || 0;
      let hdcCell;
      let netCell;
      let toParCell;
      if (isPeoria) {
        hdcCell =
          g.peoriaReady &&
          g.peoriaHdc !== null &&
          g.peoriaHdc !== undefined &&
          Number.isFinite(Number(g.peoriaHdc))
            ? Number(g.peoriaHdc)
            : "";
        netCell =
          played > 0 &&
          g.peoriaReady &&
          g.officialNet !== null &&
          g.officialNet !== undefined &&
          Number.isFinite(g.officialNet)
            ? g.officialNet
            : "";
        toParCell =
          played > 0 &&
          g.peoriaReady &&
          g.officialNetToPar !== null &&
          g.officialNetToPar !== undefined &&
          Number.isFinite(g.officialNetToPar)
            ? g.officialNetToPar
            : "";
      } else {
        const hasNumericHdc =
          g.effectiveHdc !== "" &&
          g.effectiveHdc !== null &&
          g.effectiveHdc !== undefined &&
          Number.isFinite(Number(g.effectiveHdc));
        hdcCell = hasNumericHdc ? Number(g.effectiveHdc) : g.effectiveHdc || "";
        netCell =
          played > 0
            ? isStableford
              ? Number.isFinite(g.stablefordTotal)
                ? g.stablefordTotal
                : ""
              : Number.isFinite(g.officialNet)
                ? g.officialNet
                : ""
            : "";
        toParCell =
          !isStableford && played > 0 && Number.isFinite(g.officialNetToPar) ? g.officialNetToPar : "";
      }
      const grossCell = played > 0 && Number.isFinite(g.rawGrossTotal) ? g.rawGrossTotal : "";
      const statusText = g.excluded
        ? g.excludedByGuestPolicy
          ? "OB (KM)"
          : "OB"
        : g.isFinished
          ? "Hoàn thành"
          : played > 0
            ? "Đang chơi"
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

    const manifest = buildExportManifest({
      tournament,
      slug: resolvedOptions?.slug || tournament?.slug || settings.slug || "",
      sourceEngine: resolvedOptions?.sourceEngine || tournament?.sourceEngine || "pocketbase",
      officialStatus: settings.resultStatus || "DRAFT",
      exportKind: "result",
      options: {
        formatType,
        includeTeamCompetition: Boolean(resolvedEval?.teamCompetition?.enabled)
      }
    });

    const sheetRowsInput = [headers, ...rows];
    if (isPeoria) {
      const peoriaCfg = normalizePeoriaConfig(settings.peoriaConfig, formatType);
      const usedCombos =
        Array.isArray(resolvedEval?.usedCourseCombos) && resolvedEval.usedCourseCombos.length > 0
          ? resolvedEval.usedCourseCombos
          : normalizeActiveCourseCombos(settings.activeCourseCombos, settings.courseCombo || "AB");
      const comboNotes = [];
      let firstLen = 0;
      for (const cid of usedCombos) {
        const normCid = normalizeCourseComboId(cid);
        const holes = peoriaCfg.hiddenHolesByCombo?.[normCid] || [];
        if (holes.length > 0) {
          if (!firstLen) firstLen = holes.length;
          comboNotes.push(`${getCourseData(normCid).name} (${holes.length} hố): ${holes.map((h) => `#${h}`).join(", ")}`);
        }
      }
      if (comboNotes.length > 0) {
        const multVal =
          peoriaCfg.autoMultiplier && firstLen > 0
            ? Math.round((18 / firstLen) * 1000) / 1000
            : peoriaCfg.multiplier;
        const roundingLabel = peoriaCfg.roundingMode === "integer" ? "Làm tròn nguyên" : "Thập phân 0.1";
        sheetRowsInput.push([""]);
        sheetRowsInput.push([
          `Hố ẩn Peoria: ${comboNotes.join(" • ")} | Hệ số ×${multVal} × ${peoriaCfg.allowancePct}% (${roundingLabel})`
        ]);
      }
    }

    return {
      headers,
      rows,
      sheetData: sanitizeSheetRows(sheetRowsInput),
      slug: sanitizeFileSlug(settings.name),
      evaluation: resolvedEval,
      exportKind: "result",
      manifest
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
                ? `Đang chơi (${m.played} hố)`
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

  async downloadStrokeScoreSummary(tournament, evaluation = null, options = {}) {
    const isEvalObj = Boolean(evaluation && typeof evaluation === "object" && evaluation.mode);
    const resolvedEvalInput = isEvalObj ? evaluation : null;
    const resolvedOptions =
      !isEvalObj &&
      evaluation &&
      typeof evaluation === "object" &&
      (!options || Object.keys(options).length === 0)
        ? evaluation
        : options && typeof options === "object"
          ? options
          : {};
    const onProgress = typeof resolvedOptions.onProgress === "function" ? resolvedOptions.onProgress : null;
    const includeManifestSheet = resolvedOptions.includeManifestSheet === true;
    const returnMeta = resolvedOptions.returnMeta === true;

    emitProgress(onProgress, 15, "Đang tải thư viện Excel (SheetJS)...");
    await ensureSheetJsWithRetry(2);

    emitProgress(onProgress, 45, "Đang tổng hợp bảng điểm kết quả...");
    const { rows, sheetData, slug, evaluation: resolvedEval, manifest } = this.buildStrokeScoreSummaryRows(
      tournament,
      resolvedEvalInput,
      resolvedOptions
    );
    const teamSheet = this.buildTeamScoreSummarySheet(tournament, resolvedEval);
    const xlsxName = `${slug}_KetQua_Diem.xlsx`;

    if (typeof window !== "undefined" && typeof window.XLSX !== "undefined") {
      emitProgress(onProgress, 75, "Đang ghi tệp Excel kết quả điểm...");
      const wb = window.XLSX.utils.book_new();
      const ws = window.XLSX.utils.aoa_to_sheet(sheetData);
      ws["!cols"] = [6, 12, 28, 18, 12, 10, 10, 14, 10, 9, 16, 26].map((wch) => ({ wch }));
      ws["!autofilter"] = { ref: `A1:L${Math.max(2, Array.isArray(rows) ? rows.length + 1 : sheetData.length)}` };
      window.XLSX.utils.book_append_sheet(wb, ws, "Data");

      if (teamSheet) {
        const wsTeam = window.XLSX.utils.aoa_to_sheet(teamSheet.sheetData);
        wsTeam["!cols"] = teamSheet.colWidths;
        if (teamSheet.merges.length > 0) {
          wsTeam["!merges"] = teamSheet.merges;
        }
        window.XLSX.utils.book_append_sheet(wb, wsTeam, "Dong_Doi");
      }

      if (includeManifestSheet) {
        const wsManifest = window.XLSX.utils.aoa_to_sheet(buildManifestSheetRows(manifest));
        wsManifest["!cols"] = [{ wch: 24 }, { wch: 48 }];
        window.XLSX.utils.book_append_sheet(wb, wsManifest, "Manifest");
      }

      window.XLSX.writeFile(wb, xlsxName);
      emitProgress(onProgress, 100, "Hoàn tất xuất tệp Excel kết quả điểm");
      const meta = { filename: xlsxName, manifest, usedFallback: false };
      this._lastExportResult = meta;
      return returnMeta ? meta : xlsxName;
    }

    emitProgress(onProgress, 80, "Chuyển sang xuất tệp CSV UTF-8 dự phòng...");
    const csvName = `${slug}_KetQua_Diem.csv`;
    downloadCsvFallback(sheetData, csvName);
    emitProgress(onProgress, 100, "Hoàn tất xuất tệp CSV kết quả điểm");
    const meta = { filename: csvName, manifest, usedFallback: true };
    this._lastExportResult = meta;
    return returnMeta ? meta : csvName;
  },

  getLastExportResult() {
    return this._lastExportResult || null;
  }
};
