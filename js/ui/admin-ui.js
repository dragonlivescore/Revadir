/**
 * ============================================================================
 * GIAO DIỆN QUẢN TRỊ GIẢI ĐẤU ĐA NĂNG (LAZY-LOADED ADMIN CHUNK)
 * ============================================================================
 * Tổ hợp các module chuyên biệt trong `js/ui/admin/`:
 * - `helpers.js`          : Màu sắc đội, định dạng & trình nén/chọn ảnh Logo/CLB
 * - `setup-view.js`       : Biểu mẫu cấu hình thể thức, sân, bảng đấu & giải thưởng
 * - `roster-view.js`      : Quản lý Flight (Đấu Gậy) & Trận đấu (Đối Kháng)
 * - `tools-view.js`       : Khóa điểm, xem trước Excel, chuyển DB + bộ đếm RTDB & Backup
 * - `dashboard-create.js` : System Admin Dashboard & Modal tạo giải mới
 */

import { normalizeActiveCourseCombos } from "../config/courses.js";
import { isStrokePlayFormat, isNoLiveScoreFormat } from "../engines/stroke-play-engine.js";
import { isActiveInputInside } from "../utils/dom.js";
import {
  DASHBOARD_VIEW_INNER_HTML,
  ADMIN_VIEW_INNER_HTML,
  ADMIN_MODALS_HTML,
  SCORE_ENTRY_VIEW_INNER_HTML
} from "./admin-templates.js";
import {
  TEAM_COLOR_PRESETS,
  adminBrandingMixin,
  updateMatchFormulaPreviewDOM,
  updatePeoriaPreviewDOM
} from "./admin/helpers.js";
import { adminSetupMixin } from "./admin/setup-view.js";
import { adminRosterMixin } from "./admin/roster-view.js";
import { adminToolsMixin } from "./admin/tools-view.js";
import { adminDashboardCreateMixin } from "./admin/dashboard-create.js";
import { adminOpsMixin } from "./admin/ops-view.js";
import { adminAuditMixin } from "./admin/audit-view.js";
import { adminExportMixin } from "./admin/export-view.js";
import { adminScoreEntryMixin } from "./admin/score-entry-view.js";
import { adminScorecardScanMixin } from "./admin/scorecard-scan-view.js";
import { adminTeamRosterMixin } from "./admin/team-roster-view.js";
import { adminSmartUploadMixin } from "./admin/smart-upload-view.js";
import { createLogger } from "../utils/logger.js";

const log = createLogger("admin-ui");

export { TEAM_COLOR_PRESETS };

export const AdminUI = {
  updateMatchFormulaPreviewDOM,
  updatePeoriaPreviewDOM,
  ensureMounted() {
    const dashEl = document.getElementById("view-dashboard");
    if (dashEl && dashEl.dataset.mounted !== "1") {
      dashEl.innerHTML = DASHBOARD_VIEW_INNER_HTML;
      dashEl.dataset.mounted = "1";
    }
    const adminEl = document.getElementById("view-admin");
    if (adminEl && adminEl.dataset.mounted !== "1") {
      adminEl.innerHTML = ADMIN_VIEW_INNER_HTML;
      adminEl.dataset.mounted = "1";
    }
    const modalsRoot = document.getElementById("admin-modals-root");
    if (modalsRoot && modalsRoot.dataset.mounted !== "1") {
      modalsRoot.innerHTML = ADMIN_MODALS_HTML;
      modalsRoot.dataset.mounted = "1";
    }
    const scoreEntryEl = document.getElementById("view-admin-score-entry");
    if (scoreEntryEl && scoreEntryEl.dataset.mounted !== "1") {
      scoreEntryEl.innerHTML = SCORE_ENTRY_VIEW_INNER_HTML;
      scoreEntryEl.dataset.mounted = "1";
    }
  },

  renderAll(app, options = {}) {
    this.ensureMounted();
    if (!app.state.tournament || !app.state.evaluation) return;
    const fromBg = Boolean(options && options.fromBackground === true);
    const { settings } = app.state.tournament;
    const isStroke = isStrokePlayFormat(settings.formatType);
    const activeCombos = normalizeActiveCourseCombos(settings.activeCourseCombos, settings.courseCombo);

    if (app.state.setupDraft && !app.state.setupDraft.adminPin && settings.adminPin) {
      app.state.setupDraft.adminPin = settings.adminPin;
    }

    const eyebrowEl = document.getElementById("admin-header-eyebrow");
    const titleEl = document.getElementById("admin-header-title");
    const quickAddBtn = document.getElementById("btn-admin-quick-add");
    const navTitleEl = document.getElementById("nav-title");
    const navSubtitleEl = document.getElementById("nav-subtitle");

    if (navTitleEl) navTitleEl.textContent = "Quản Trị Giải Đấu (Admin)";
    if (navSubtitleEl) navSubtitleEl.textContent = "Dragon Golf Links • Ban Tổ Chức";

    if (eyebrowEl) {
      const combosText = activeCombos.map((id) => `Sân ${id}`).join(" + ");
      eyebrowEl.textContent = `DRAGON GOLF LINKS • ${isStroke ? "ĐẤU GẬY" : "ĐỐI KHÁNG"} • ${combosText}`;
    }
    this.renderPresenceBadge(app);
    if (titleEl) {
      titleEl.textContent = settings.name || "Quản Trị Giải Đấu Golf";
    }
    if (quickAddBtn) {
      quickAddBtn.innerHTML = isStroke
        ? `<span>+ Thêm Flight</span>`
        : `<span>+ Thêm Trận</span>`;
    }

    const strokeCol = document.getElementById("admin-stroke-roster-col");
    const matchCol = document.getElementById("admin-match-roster-col");
    document.getElementById("btn-admin-score-entry")?.classList.toggle("hidden", !isStroke);
    document.getElementById("btn-admin-scorecard-scan")?.classList.toggle("hidden", !isStroke);
    document.getElementById("btn-admin-excel-results")?.classList.toggle("hidden", !isStroke);
    if (strokeCol) strokeCol.classList.toggle("hidden", !isStroke);
    if (matchCol) matchCol.classList.toggle("hidden", isStroke);

    const day2Card = document.getElementById("admin-day2-privacy-card");
    if (day2Card) {
      day2Card.classList.toggle("hidden", isStroke || !settings.multiDayMatchPlay);
    }

    this.renderAccordionsState(app);
    this.renderAdminFormCollapsibleState(app);
    if (!fromBg || !isActiveInputInside("admin-setup-wizard-body")) {
      this.renderTournamentSetupPanel(app);
    }
    this.renderMarqueeCard(app, { skipBodyIfFocused: fromBg });
    this.renderScoringLockCard(app, { skipBodyIfFocused: fromBg });
    const isNoLive = isNoLiveScoreFormat(settings.formatType);
    document.getElementById("admin-scoring-lock-card")?.classList.toggle("hidden", isNoLive);
    document.getElementById("btn-admin-global-lock-top")?.classList.toggle("hidden", isNoLive);
    document.querySelector('button[onclick="App.randomizeAllPins()"]')?.classList.toggle("hidden", isNoLive);
    document.querySelector('button[onclick="App.copyPinSummary()"]')?.classList.toggle("hidden", isNoLive);
    this.renderEngineControlUI(app);
    try {
      this.renderOpsDashboard(app);
    } catch (err) {
      log.logError(err, { details: { view: "ops-dashboard" } });
    }
    try {
      this.renderAuditModal(app, { skipBodyIfFocused: fromBg });
    } catch (err) {
      log.logError(err, { details: { view: "audit-modal" } });
    }
    this.renderExcelImportPreview(app);
    this.renderBackupRestorePreview(app);
    this.renderSnapshotsList(app);
    if (app.state.serverBackupsLoadedOnce) {
      this.renderServerBackupsList(app);
    }

    if (isStroke) {
      if (!fromBg || !isActiveInputInside("admin-team-roster-card")) {
        this.renderAdminTeamRosterCard(app);
      }
      if (!fromBg || !isActiveInputInside("admin-stroke-flight-form-body")) {
        this.renderStrokeFlightForm(app);
      }
      if (!fromBg || !isActiveInputInside("admin-flights-list")) {
        this.renderAdminFlightsList(app);
      }
      if (app.state.swapGolfersModal?.open && (!fromBg || !isActiveInputInside("modal-swap-golfers-body"))) {
        this.renderSwapGolfersModal(app);
      }
    } else {
      this.renderAdminDay2PrivacyCard(app);
      if (!fromBg || !isActiveInputInside("admin-matches-list")) {
        this.renderAdminMatchesList(app);
      }
      this.updateAdminTeamLabels(app);
    }
  },

  renderAccordionsState(app) {
    const keys = ["setup", "excel", "marquee", "lock", "day2", "backup", "tools"];
    keys.forEach((k) => {
      const panel = document.getElementById(`acc-panel-${k}`);
      const chevron = document.getElementById(`acc-chevron-${k}`);
      const card = document.querySelector(`[data-acc-card="${k}"]`);
      const header = document.querySelector(`[data-acc-header="${k}"]`);
      const isOpen = app.state.openAdminAccordion === k;
      if (panel) panel.classList.toggle("hidden", !isOpen);
      if (chevron) chevron.classList.toggle("rotate-180", isOpen);
      if (card) {
        card.classList.toggle("border-emerald-500", isOpen);
        card.classList.toggle("ring-1", isOpen);
        card.classList.toggle("ring-emerald-500/20", isOpen);
        card.classList.toggle("border-slate-200", !isOpen);
      }
      if (header) {
        header.classList.toggle("bg-emerald-50/60", isOpen);
      }
    });
  },

  renderAdminFormCollapsibleState(app) {
    const strokeOpen = Boolean(app.state.adminFlightFormOpen || app.state.flightFormDraft?.editId);
    const strokePanel = document.getElementById("admin-stroke-flight-form-panel");
    const strokeChevron = document.getElementById("admin-stroke-form-chevron");
    if (strokePanel) strokePanel.classList.toggle("hidden", !strokeOpen);
    if (strokeChevron) strokeChevron.classList.toggle("rotate-180", strokeOpen);

    const matchEditId =
      typeof document !== "undefined" ? document.getElementById("edit-match-id")?.value || "" : "";
    const matchOpen = Boolean(app.state.adminMatchFormOpen || matchEditId);
    const matchPanel = document.getElementById("admin-match-form-panel");
    const matchChevron = document.getElementById("admin-match-form-chevron");
    if (matchPanel) matchPanel.classList.toggle("hidden", !matchOpen);
    if (matchChevron) matchChevron.classList.toggle("rotate-180", matchOpen);
  },

  // ==========================================================================
  // 1. KHU VỰC "THIẾT LẬP CƠ CẤU GIẢI ĐẤU MỚI" (CHỌN 1, 2 HOẶC CẢ 3 CỤM SÂN)
  // ==========================================================================

  ...adminBrandingMixin,
  ...adminSetupMixin,
  ...adminRosterMixin,
  ...adminToolsMixin,
  ...adminDashboardCreateMixin,
  ...adminOpsMixin,
  ...adminAuditMixin,
  ...adminExportMixin,
  ...adminScoreEntryMixin,
  ...adminScorecardScanMixin,
  ...adminTeamRosterMixin,
  ...adminSmartUploadMixin
};
