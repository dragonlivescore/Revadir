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
  renderOfficialExportPreviewHtml,
  buildPrintableDocumentHtml
} from "./export/official-preview-html.js";
import {
  escapeXml,
  buildOfficialDocxBytes,
  downloadOfficialDocx
} from "./export/official-docx.js";
import { readZipEntries, readZipTextEntries } from "./export/zip-writer.js";

export {
  DEFAULT_EXPORT_OPTIONS,
  resolveExportOptions,
  buildOfficialExportFilename,
  buildTieBreakExplanation,
  buildTechnicalPrizePlaceholders,
  buildOfficialExportModel,
  renderOfficialExportPreviewHtml,
  buildPrintableDocumentHtml,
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
  renderOfficialExportPreviewHtml,
  buildPrintableDocumentHtml,
  escapeXml,
  buildOfficialDocxBytes,
  downloadOfficialDocx
};
