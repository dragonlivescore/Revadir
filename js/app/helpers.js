/**
 * Hằng số dùng chung, tiện ích DOM nhẹ và bộ nạp động (lazy-load) cho AdminUI & ExcelService.
 */

export const CADDIE_HOLE_BATCH_DELAY_MS = 850; // Gom các cú chạm trên cùng 1 hố thành ĐÚNG 1 lệnh update Firebase
export const SYSTEM_ADMIN_SESSION_KEY = "dragon_ls_sys_admin_session_v1";
export const CADDIE_RESUME_STORAGE_KEY = "dgl_caddie_resume_v1";
export const CADDIE_RESUME_MAX_AGE_MS = 24 * 60 * 60 * 1000; // 24 giờ

let _adminUiModule = null;
let _adminUiLoadPromise = null;
let _excelServiceModule = null;
let _excelServiceLoadPromise = null;
let _officialExportModule = null;
let _officialExportLoadPromise = null;

export function getAdminUI() {
  return _adminUiModule;
}

export async function loadAdminUI() {
  if (_adminUiModule) {
    _adminUiModule.ensureMounted();
    return _adminUiModule;
  }
  if (!_adminUiLoadPromise) {
    _adminUiLoadPromise = import("../ui/admin-ui.js")
      .then((mod) => {
        _adminUiModule = mod.AdminUI;
        _adminUiModule.ensureMounted();
        return _adminUiModule;
      })
      .catch((err) => {
        _adminUiLoadPromise = null;
        throw err;
      });
  }
  return _adminUiLoadPromise;
}

export async function loadExcelService() {
  if (_excelServiceModule) return _excelServiceModule;
  if (!_excelServiceLoadPromise) {
    _excelServiceLoadPromise = import("../services/excel-service.js")
      .then((mod) => {
        _excelServiceModule = mod.ExcelService;
        return _excelServiceModule;
      })
      .catch((err) => {
        _excelServiceLoadPromise = null;
        throw err;
      });
  }
  return _excelServiceLoadPromise;
}

export async function loadOfficialExportService() {
  if (_officialExportModule) return _officialExportModule;
  if (!_officialExportLoadPromise) {
    _officialExportLoadPromise = import("../services/official-export-service.js")
      .then((mod) => {
        _officialExportModule = mod.OfficialExportService;
        return _officialExportModule;
      })
      .catch((err) => {
        _officialExportLoadPromise = null;
        throw err;
      });
  }
  return _officialExportLoadPromise;
}

export function getFormatShortBadge(formatType) {
  switch (formatType) {
    case "stroke_net":
      return "Đấu Gậy • Net HDC";
    case "stroke_sys36":
      return "Đấu Gậy • System 36";
    case "stroke_stableford":
      return "Đấu Gậy • Stableford";
    case "stroke_peoria":
      return "Peoria";
    case "stroke_double_peoria":
      return "Double Peoria";
    case "stroke_modified_peoria":
      return "Modified Peoria";
    case "match_scratch":
      return "Đối Kháng • Không chấp";
    case "match_up_cap":
      return "Đối Kháng • Chấp UP";
    default:
      return "Live Score";
  }
}

export function setElVal(id, val) {
  const el = document.getElementById(id);
  if (el) el.value = val == null ? "" : String(val);
}

export function getElVal(id, fallback = "") {
  const el = document.getElementById(id);
  return el && el.value !== undefined ? String(el.value) : fallback;
}

export function setElText(id, text) {
  const el = document.getElementById(id);
  if (el) el.textContent = text == null ? "" : String(text);
}

export function toggleElHidden(id, hide) {
  const el = document.getElementById(id);
  if (el) el.classList.toggle("hidden", Boolean(hide));
}

export function syncCaddieUiFlagFromUrl() {
  try {
    if (typeof window === "undefined" || !window.location?.search) return null;
    const params = new URLSearchParams(window.location.search);
    const raw = String(params.get("caddieUi") || "").trim().toLowerCase();
    if (raw === "v1" || raw === "v2") {
      try {
        if (typeof localStorage !== "undefined") {
          localStorage.setItem("dgl_caddie_ui", raw);
        }
      } catch (_) {}
      return raw;
    }
  } catch (_) {}
  return null;
}
