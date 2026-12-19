/**
 * ============================================================================
 * FACADE DỊCH VỤ EXPORT KẾT QUẢ CHÍNH THỨC (OFFICIAL EXPORT SERVICE — TASK P1.5)
 * ============================================================================
 * Tách theo miền nghiệp vụ trong `js/services/export/`:
 * - `zip-writer.js`           : Đóng gói ZIP (STORE + CRC-32) thuần client
 * - `official-model.js`       : Chiếu dữ liệu Leaderboard/Scorecard & placeholder Giải kỹ thuật
 * - `official-preview-html.js`: Render Preview A4 & bản in HTML
 * - `official-docx.js`        : Sinh tệp Word (.docx / OOXML) & tải xuống
 */

import {
  DEFAULT_EXPORT_OPTIONS,
  resolveExportOptions,
  buildOfficialExportFilename,
  buildTieBreakExplanation,
  buildTechnicalPrizePlaceholders,
  buildOfficialExportModel
} from "./export/official-model.js";
import {
  EXPORT_TIMEZONE,
  EXPORT_MANIFEST_SCHEMA_VERSION,
  formatVietnamDateStamp,
  computeExportChecksum,
  sanitizeManifestOptions,
  buildExportManifest
} from "./export/manifest.js";
import {
  renderOfficialExportPreviewHtml,
  buildPrintableDocumentHtml
} from "./export/official-preview-html.js";
import {
  listHtmlReportCriteria,
  resolveHtmlReportOptions,
  buildHtmlResultFilename,
  buildHtmlResultReport,
  buildHtmlResultFragment,
  buildHtmlResultDocument,
  downloadHtmlResultReport
} from "./export/html-report.js";
import {
  escapeXml,
  buildOfficialDocxBytes,
  downloadOfficialDocx
} from "./export/official-docx.js";
import { isPeoriaFormat } from "../engines/stroke-play-engine.js";
import { readZipEntries, readZipTextEntries } from "./export/zip-writer.js";

function sanitizeCsvCell(cell) {
  if (cell === null || cell === undefined) return "";
  if (typeof cell === "number" || typeof cell === "boolean") return cell;
  const str = String(cell);
  if (/^[\t\r]/.test(str) || /^[=+\-@]/.test(str.trimStart())) {
    return `'${str}`;
  }
  return str;
}

function encodeCsvRows(rows) {
  const lines = rows.map((row) =>
    row
      .map((cell) => {
        const safe = sanitizeCsvCell(cell);
        return `"${String(safe == null ? "" : safe).replace(/"/g, '""')}"`;
      })
      .join(",")
  );
  return `\uFEFF${lines.join("\r\n")}`;
}

/**
 * Sinh file CSV UTF-8 BOM dự phòng cho kết quả chính thức (Stroke Play hoặc Match Play),
 * tuyệt đối không chứa mã PIN, sắp xếp tất định và kèm khối manifest đối chiếu.
 */
export function buildOfficialCsvFallback(tournament, evaluation = null, rawOptions = {}) {
  const model = buildOfficialExportModel(tournament, evaluation, rawOptions);
  const manifest = model.manifest;
  const rows = [
    ["EXPORT_MANIFEST", "Dragon Golf Links Official Result"],
    ["tournamentSlug", manifest.tournamentSlug],
    ["generatedAt", manifest.generatedAt],
    ["timezone", manifest.timezone],
    ["officialStatus", manifest.officialStatus],
    ["sourceEngine", manifest.sourceEngine],
    ["revision", manifest.revision],
    ["parityChecksum", manifest.parityChecksum],
    ["exportKind", manifest.exportKind],
    ["schemaVersion", manifest.schemaVersion],
    [""]
  ];

  if (model.mode === "stroke") {
    const isEn = model.options?.lang === "en";
    const isStableford = model.formatType === "stroke_stableford";
    const isPeoria = isPeoriaFormat(tournament?.settings?.formatType);
    const mainRows =
      model.formatType === "stroke_gross" ? model.grossLeaderboard || [] : model.netLeaderboard || [];
    const excludedRows = model.excludedGolfers || [];

    rows.push(
      isEn
        ? [
            "Rank",
            "Golfer Name",
            "Club / Team",
            "Division",
            "Flight",
            "Course",
            "Thru",
            "HDC",
            "Gross",
            isStableford ? "Stableford Points" : "Net",
            "Status",
            "Award"
          ]
        : [
            "Hạng",
            "Họ và Tên Golfer",
            "CLB / Đội",
            "Bảng Đấu",
            "Flight",
            "Cụm Sân",
            "Thru",
            "HDC",
            "Gross",
            isStableford ? "Điểm Stableford" : "Net",
            "Trạng thái",
            "Giải thưởng"
          ]
    );

    mainRows.forEach((g) => {
      const statusText = g.isFinished
        ? isEn
          ? "Finished"
          : "Hoàn thành"
        : (Number(g.played) || 0) > 0
          ? isEn
            ? "In Progress"
            : "Đang chơi"
          : isEn
            ? "Not Started"
            : "Chưa xuất phát";
      rows.push([
        g.rankLabel,
        g.name,
        g.club,
        g.divisionName,
        g.flightName || (g.flightNumber ? `Flight ${String(g.flightNumber).padStart(2, "0")}` : ""),
        g.courseCombo,
        g.thruLabel,
        g.effectiveHdc,
        g.played > 0 && g.rawGrossTotal !== null ? g.rawGrossTotal : "",
        isPeoria ? g.netText ?? "-" : g.played > 0 ? (isStableford ? g.stablefordTotal : g.officialNet ?? "") : "",
        statusText,
        g.prizeLabel
      ]);
    });

    excludedRows.forEach((g) => {
      rows.push([
        "OB",
        g.name,
        g.club,
        g.divisionName,
        g.flightName || (g.flightNumber ? `Flight ${String(g.flightNumber).padStart(2, "0")}` : ""),
        g.courseCombo,
        g.thruLabel,
        g.effectiveHdc,
        g.played > 0 && g.rawGrossTotal !== null ? g.rawGrossTotal : "",
        "",
        "OB",
        ""
      ]);
    });
  } else if (model.matchPlay) {
    const isEn = model.options?.lang === "en";
    const mp = model.matchPlay;
    rows.push([
      isEn ? "OVERALL SCORE" : "TỔNG TỶ SỐ",
      mp.teamAName,
      mp.confirmedA,
      mp.teamBName,
      mp.confirmedB,
      mp.championLabel
    ]);
    rows.push([""]);
    rows.push(
      isEn
        ? [
            "Day",
            "Match",
            "Format",
            "Course",
            mp.teamAName,
            mp.teamBName,
            "Handicap",
            "Thru",
            "Result",
            `${mp.teamAName} Pts`,
            `${mp.teamBName} Pts`
          ]
        : [
            "Ngày",
            "Trận",
            "Thể Thức",
            "Cụm Sân",
            mp.teamAName,
            mp.teamBName,
            "Chấp",
            "Thru",
            "Kết Quả",
            `Điểm ${mp.teamAName}`,
            `Điểm ${mp.teamBName}`
          ]
    );

    (mp.days || []).forEach((day) => {
      (day.matches || []).forEach((m) => {
        rows.push([
          day.day,
          m.matchCode,
          m.format,
          m.courseCombo,
          m.teamAText,
          m.teamBText,
          m.upLabel,
          m.thruLabel,
          m.resultText,
          m.ptsA,
          m.ptsB
        ]);
      });
    });
  }

  const csv = encodeCsvRows(rows);
  const filename = String(model.fileName || "KetQua_giai-golf.docx").replace(/\.docx$/i, ".csv");
  const byteLength =
    typeof TextEncoder !== "undefined" ? new TextEncoder().encode(csv).length : csv.length;

  return {
    csv,
    filename,
    fileName: filename,
    manifest,
    byteLength
  };
}

/**
 * Tạo và kích hoạt tải xuống file CSV UTF-8 BOM dự phòng trên trình duyệt.
 */
export function downloadOfficialCsvFallback(tournament, evaluation = null, rawOptions = {}) {
  const built = buildOfficialCsvFallback(tournament, evaluation, rawOptions);
  if (typeof document !== "undefined" && typeof URL !== "undefined" && typeof Blob !== "undefined") {
    const blob = new Blob([built.csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = built.filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }
  return {
    ok: true,
    filename: built.filename,
    fileName: built.filename,
    manifest: built.manifest,
    byteLength: built.byteLength
  };
}

export {
  DEFAULT_EXPORT_OPTIONS,
  resolveExportOptions,
  buildOfficialExportFilename,
  buildTieBreakExplanation,
  buildTechnicalPrizePlaceholders,
  buildOfficialExportModel,
  EXPORT_TIMEZONE,
  EXPORT_MANIFEST_SCHEMA_VERSION,
  formatVietnamDateStamp,
  computeExportChecksum,
  sanitizeManifestOptions,
  buildExportManifest,
  renderOfficialExportPreviewHtml,
  buildPrintableDocumentHtml,
  listHtmlReportCriteria,
  resolveHtmlReportOptions,
  buildHtmlResultFilename,
  buildHtmlResultReport,
  buildHtmlResultFragment,
  buildHtmlResultDocument,
  downloadHtmlResultReport,
  escapeXml,
  buildOfficialDocxBytes,
  downloadOfficialDocx,
  readZipEntries,
  readZipTextEntries
};

export const OfficialExportService = {
  DEFAULT_EXPORT_OPTIONS,
  resolveExportOptions,
  buildOfficialExportFilename,
  buildTieBreakExplanation,
  buildTechnicalPrizePlaceholders,
  buildOfficialExportModel,
  EXPORT_TIMEZONE,
  EXPORT_MANIFEST_SCHEMA_VERSION,
  formatVietnamDateStamp,
  computeExportChecksum,
  sanitizeManifestOptions,
  buildExportManifest,
  buildOfficialCsvFallback,
  downloadOfficialCsvFallback,
  renderOfficialExportPreviewHtml,
  buildPrintableDocumentHtml,
  listHtmlReportCriteria,
  resolveHtmlReportOptions,
  buildHtmlResultFilename,
  buildHtmlResultReport,
  buildHtmlResultFragment,
  buildHtmlResultDocument,
  downloadHtmlResultReport,
  escapeXml,
  buildOfficialDocxBytes,
  downloadOfficialDocx
};
