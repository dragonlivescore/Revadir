/**
 * ============================================================================
 * FACADE DỊCH VỤ EXCEL MẪU ĐỘNG & KIỂM TRA DỮ LIỆU THÔNG MINH (EXCEL SERVICE)
 * ============================================================================
 * Tách module theo miền nghiệp vụ trong `js/services/excel/`:
 * - `schema.js` : Sanitization, chuẩn hóa giờ Tee-off, CSV parser & SheetJS loader
 * - `export.js` : Xuất file Excel/CSV mẫu động Stroke Play & Match Play
 * - `import.js` : Đọc file upload, validate Roster & cập nhật riêng Mã PIN
 * - `smart-roster.js` : Upload danh sách golfer gốc của BTC (nhận diện cột, ô merge Fly/Hố, Sys36)
 */

import { ensureSheetJsLoaded, fillSequentialPins, normalizeTeeTimeCell } from "./excel/schema.js";
import { excelExportMixin } from "./excel/export.js";
import { excelImportMixin } from "./excel/import.js";
import { smartRosterMixin } from "./excel/smart-roster.js";

export { normalizeTeeTimeCell };

export const ExcelService = {
  ensureSheetJsLoaded,
  fillSequentialPins,
  ...excelExportMixin,
  ...excelImportMixin,
  ...smartRosterMixin
};
