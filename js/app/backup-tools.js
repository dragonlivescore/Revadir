/**
 * Khóa toàn giải, chuyển đổi DB PocketBase/RTDB, sao lưu/khôi phục & công cụ BTC (Zalo PIN, test score).
 */

import { getCourseData, normalizeCourseComboId, normalizeActiveCourseCombos } from "../config/courses.js";
import { MatchPlayEngine } from "../engines/match-play-engine.js";
import {
  isStrokePlayFormat,
  normalizeManualPrizes,
  AUTO_SYS36_HDC_SENTINEL,
  isAutoSys36Hdc
} from "../engines/stroke-play-engine.js";
import {
  DataService,
  MAX_LOCAL_SNAPSHOTS,
  SERVER_BACKUP_INTERVAL_MS,
  createOfficialTournament
} from "../services/data-service.js";
import { getAdminUI, loadAdminUI, loadOfficialExportService, toggleElHidden } from "./helpers.js";
import { confirmAction, promptAction } from "./dialog-helpers.js";
import { ERROR_CODES } from "../utils/errors.js";
import { appScheduler } from "../services/lifecycle-scheduler.js";
import { createLogger } from "../utils/logger.js";

const log = createLogger("backup-tools");

export const backupToolsMixin = {
  async toggleGlobalScoringLock() {
    if (!this.state.tournament) return;
    if (!this.state.adminUnlocked) {
      this.openPinModal("admin");
      return;
    }
    const cur = Boolean(this.state.tournament.settings.scoringLocked);
    const ok = await this.showConfirmDialog({
      title: cur ? "Mở khóa sửa điểm toàn giải" : "Khóa sửa điểm toàn giải",
      message: cur
        ? "Cho phép Caddie và Admin tiếp tục chỉnh sửa điểm số trên toàn giải?"
        : "Tạm khóa chỉnh sửa điểm trên toàn giải đấu? Caddie sẽ không thể sửa điểm cho đến khi mở khóa lại.",
      confirmText: cur ? "Mở khóa toàn giải" : "Khóa toàn giải",
      cancelText: "Hủy",
      tone: cur ? "amber" : "rose",
      icon: cur ? "🔓" : "🔒"
    });
    if (!ok) return;
    await DataService.setGlobalScoringLock(!cur);
    this.showToast(!cur ? "🔒 Đã KHÓA sửa điểm toàn giải!" : "🔓 Đã MỞ KHÓA sửa điểm toàn giải!");
  },

  async openEngineModal() {
    if (!this.state.adminUnlocked) {
      this._openEngineModalAfterPin = true;
      this.openPinModal("admin");
      return;
    }
    let ui;
    try {
      ui = await loadAdminUI();
    } catch (err) {
      log.logError(err, { code: ERROR_CODES.MODULE_LOAD_FAILED, details: { modal: "engine-switch" } });
      this.showToast("⚠️ Không tải được hộp thoại chuyển DB. Kiểm tra mạng!");
      return;
    }
    this.state.engineModalOpen = true;
    ui.renderEngineControlUI(this);
    toggleElHidden("modal-engine-switch", false);
    document.body.style.overflow = "hidden";
  },

  closeEngineModal() {
    this.state.engineModalOpen = false;
    if (this.state.firebasePurgeState) {
      // Giữ nguyên cờ inFlight/loadingInspect nếu request mạng đang chạy để chặn double-submit khi mở lại modal
      this.state.firebasePurgeState.open = false;
      this.state.firebasePurgeState.confirmText = "";
      this.state.firebasePurgeState.error = "";
    }
    document.getElementById("modal-engine-switch")?.classList.add("hidden");
    if (!this.state.openScorecardId && !this.state.opsDashboardOpen && !this.state.auditModalOpen && !this.state.officialExportModalOpen && !this.state.htmlExportModalOpen && !this.state.preflightModalOpen) {
      document.body.style.overflow = "";
    }
  },

  _clearOpsRefreshTimer() {
    appScheduler.cancel("ops:refresh");
    this._opsRefreshTimer = null;
  },

  _safeRenderOpsDashboard() {
    try {
      getAdminUI()?.renderOpsDashboard?.(this);
    } catch (err) {
      log.logError(err, { details: { action: "_safeRenderOpsDashboard" } });
    }
  },

  async openOpsDashboard() {
    if (!this.state.adminUnlocked && !this.state.systemAdminLoggedIn) {
      this.openPinModal("admin");
      return;
    }
    let ui;
    try {
      ui = await loadAdminUI();
    } catch (err) {
      log.logError(err, { code: ERROR_CODES.MODULE_LOAD_FAILED, details: { modal: "ops-dashboard" } });
      this.showToast("⚠️ Không tải được Dashboard giám sát. Kiểm tra mạng!");
      return;
    }
    this.state.opsDashboardOpen = true;
    try {
      ui.renderOpsDashboard?.(this);
    } catch (err) {
      log.logError(err, { details: { action: "openOpsDashboard.render" } });
    }
    toggleElHidden("modal-ops-dashboard", false);
    document.body.style.overflow = "hidden";
    this._clearOpsRefreshTimer();
    this._opsRefreshTimer = appScheduler.scheduleInterval(
      "ops:refresh",
      () => {
        if (!this.state.opsDashboardOpen || (typeof document !== "undefined" && document.hidden)) {
          return;
        }
        this._safeRenderOpsDashboard();
      },
      5000,
      { group: "ops", pauseWhenHidden: true }
    );
  },

  closeOpsDashboard() {
    this.state.opsDashboardOpen = false;
    this._clearOpsRefreshTimer();
    document.getElementById("modal-ops-dashboard")?.classList.add("hidden");
    if (!this.state.openScorecardId && !this.state.engineModalOpen && !this.state.auditModalOpen && !this.state.officialExportModalOpen && !this.state.htmlExportModalOpen && !this.state.preflightModalOpen) {
      document.body.style.overflow = "";
    }
  },

  setOpsDashboardFilter(filter) {
    this.state.opsDashboardFilter = String(filter || "all");
    this._safeRenderOpsDashboard();
  },

  async refreshOpsDashboard() {
    try {
      await DataService.manualRefresh();
    } catch (e) {}
    this._safeRenderOpsDashboard();
  },

  clearLocalRejectedOps() {
    DataService.clearRejectedOfflineMutations();
    this._safeRenderOpsDashboard();
    this.showToast("Đã xóa log mutation bị từ chối trên máy này.");
  },

  _safeRenderAuditModal(options = {}) {
    try {
      getAdminUI()?.renderAuditModal?.(this, options);
    } catch (err) {
      log.logError(err, { details: { action: "_safeRenderAuditModal" } });
    }
  },

  async openAuditModal({ scrollToManualPrizes = false } = {}) {
    if (!this.state.adminUnlocked && !this.state.systemAdminLoggedIn) {
      this.openPinModal("admin");
      return;
    }
    try {
      await loadAdminUI();
    } catch (err) {
      log.logError(err, { code: ERROR_CODES.MODULE_LOAD_FAILED, details: { modal: "audit-log" } });
      this.showToast("⚠️ Không tải được giao diện Audit Log. Kiểm tra mạng!");
      return;
    }
    this.state.auditModalOpen = true;
    this._safeRenderAuditModal();
    toggleElHidden("modal-audit-log", false);
    document.body.style.overflow = "hidden";
    if (scrollToManualPrizes) {
      document.getElementById("audit-manual-prizes-panel")?.scrollIntoView({
        behavior: "smooth",
        block: "start"
      });
    }
    await this.refreshAuditLogs();
  },

  closeAuditModal() {
    this.state.auditModalOpen = false;
    document.getElementById("modal-audit-log")?.classList.add("hidden");
    if (!this.state.openScorecardId && !this.state.engineModalOpen && !this.state.opsDashboardOpen && !this.state.officialExportModalOpen && !this.state.htmlExportModalOpen && !this.state.preflightModalOpen) {
      document.body.style.overflow = "";
    }
  },

  async _safeRenderOfficialExportModal() {
    if (!this.state.officialExportModalOpen) return;
    try {
      const [ui, exportSvc] = await Promise.all([loadAdminUI(), loadOfficialExportService()]);
      ui.renderOfficialExportModal?.(this, exportSvc);
    } catch (err) {
      log.logError(err, { details: { action: "_safeRenderOfficialExportModal" } });
    }
  },

  async openOfficialExportModal() {
    if (!this.state.tournament) return;
    if (!this.state.adminUnlocked && !this.state.systemAdminLoggedIn) {
      this.openPinModal("admin");
      return;
    }
    let ui;
    let exportSvc;
    try {
      [ui, exportSvc] = await Promise.all([loadAdminUI(), loadOfficialExportService()]);
    } catch (err) {
      log.logError(err, { code: ERROR_CODES.MODULE_LOAD_FAILED, details: { modal: "official-export" } });
      this.showToast("⚠️ Không tải được giao diện xuất kết quả Word. Kiểm tra mạng!");
      return;
    }
    if (!this.state.officialExportOptions) {
      this.state.officialExportOptions = exportSvc.resolveExportOptions(this.state.tournament);
    }
    this.state.officialExportModalOpen = true;
    ui.renderOfficialExportModal?.(this, exportSvc);
    toggleElHidden("modal-official-export", false);
    document.body.style.overflow = "hidden";
  },

  closeOfficialExportModal() {
    this.state.officialExportModalOpen = false;
    document.getElementById("modal-official-export")?.classList.add("hidden");
    if (!this.state.openScorecardId && !this.state.engineModalOpen && !this.state.opsDashboardOpen && !this.state.auditModalOpen && !this.state.htmlExportModalOpen && !this.state.preflightModalOpen) {
      document.body.style.overflow = "";
    }
  },

  async _safeRenderHtmlExportModal() {
    if (!this.state.htmlExportModalOpen) return;
    try {
      const [ui, exportSvc] = await Promise.all([loadAdminUI(), loadOfficialExportService()]);
      ui.renderHtmlExportModal?.(this, exportSvc);
    } catch (err) {
      log.logError(err, { details: { action: "_safeRenderHtmlExportModal" } });
    }
  },

  async openHtmlExportModal() {
    if (!this.state.tournament) return;
    if (!this.state.adminUnlocked && !this.state.systemAdminLoggedIn) {
      this.openPinModal("admin");
      return;
    }
    let ui;
    let exportSvc;
    try {
      [ui, exportSvc] = await Promise.all([loadAdminUI(), loadOfficialExportService()]);
    } catch (err) {
      log.logError(err, { code: ERROR_CODES.MODULE_LOAD_FAILED, details: { modal: "html-export" } });
      this.showToast("⚠️ Không tải được giao diện xuất kết quả HTML. Kiểm tra mạng!");
      return;
    }
    this.state.htmlExportOptions = exportSvc.resolveHtmlReportOptions(
      this.state.tournament,
      this.state.evaluation,
      this.state.htmlExportOptions || {}
    );
    this.state.htmlExportModalOpen = true;
    ui.renderHtmlExportModal?.(this, exportSvc);
    toggleElHidden("modal-html-export", false);
    document.body.style.overflow = "hidden";
  },

  closeHtmlExportModal() {
    this.state.htmlExportModalOpen = false;
    document.getElementById("modal-html-export")?.classList.add("hidden");
    if (!this.state.openScorecardId && !this.state.engineModalOpen && !this.state.opsDashboardOpen && !this.state.auditModalOpen && !this.state.officialExportModalOpen && !this.state.preflightModalOpen) {
      document.body.style.overflow = "";
    }
  },

  async setHtmlExportOption(key, value) {
    if (!this.state.tournament) return;
    try {
      const [ui, exportSvc] = await Promise.all([loadAdminUI(), loadOfficialExportService()]);
      const next = { ...(this.state.htmlExportOptions || {}), [key]: value };
      this.state.htmlExportOptions = exportSvc.resolveHtmlReportOptions(
        this.state.tournament,
        this.state.evaluation,
        next
      );
      ui.renderHtmlExportModal?.(this, exportSvc);
    } catch (err) {
      log.logError(err, { details: { action: "setHtmlExportOption", key } });
    }
  },

  async downloadHtmlResultReport() {
    if (!this.state.tournament) return null;
    try {
      const exportSvc = await loadOfficialExportService();
      const options = exportSvc.resolveHtmlReportOptions(
        this.state.tournament,
        this.state.evaluation,
        this.state.htmlExportOptions || {}
      );
      const res = exportSvc.downloadHtmlResultReport(this.state.tournament, this.state.evaluation, {
        ...options,
        slug: this.state.currentSlug || this.state.slug || DataService.tournamentSlug || ""
      });
      this.showToast(`📥 Đã tải file kết quả HTML: ${res.fileName}`);
      return res;
    } catch (err) {
      log.logError(err, { details: { action: "downloadHtmlResultReport" } });
      this.showToast("⚠️ Không thể xuất file HTML. Vui lòng thử lại!");
      return null;
    }
  },

  async copyHtmlResultForExcel() {
    if (!this.state.tournament) return false;
    try {
      const slug = this.state.currentSlug || this.state.slug || DataService.tournamentSlug || "";
      const buildPromise = loadOfficialExportService().then((exportSvc) => {
        const options = exportSvc.resolveHtmlReportOptions(
          this.state.tournament,
          this.state.evaluation,
          this.state.htmlExportOptions || {}
        );
        return exportSvc.buildHtmlResultReport(this.state.tournament, this.state.evaluation, {
          ...options,
          slug
        });
      });

      if (
        typeof navigator !== "undefined" &&
        navigator.clipboard &&
        typeof navigator.clipboard.write === "function" &&
        typeof ClipboardItem !== "undefined"
      ) {
        let buildErr = null;
        const guardedBuild = buildPromise.catch((e) => {
          buildErr = e;
          throw e;
        });
        guardedBuild.catch(() => {});
        const htmlBlobPromise = guardedBuild.then((b) => new Blob([b.fragment], { type: "text/html" }));
        const textBlobPromise = guardedBuild.then((b) => new Blob([b.tsv], { type: "text/plain" }));
        htmlBlobPromise.catch(() => {});
        textBlobPromise.catch(() => {});
        try {
          await navigator.clipboard.write([
            new ClipboardItem({
              "text/html": htmlBlobPromise,
              "text/plain": textBlobPromise
            })
          ]);
          this.showToast("✅ Đã copy bảng kết quả (có màu) — bấm Ctrl+V để dán thẳng vào Excel!");
          return true;
        } catch (_) {
          if (buildErr) throw buildErr;
          try {
            const builtNow = await guardedBuild;
            await navigator.clipboard.write([
              new ClipboardItem({
                "text/html": new Blob([builtNow.fragment], { type: "text/html" }),
                "text/plain": new Blob([builtNow.tsv], { type: "text/plain" })
              })
            ]);
            this.showToast("✅ Đã copy bảng kết quả (có màu) — bấm Ctrl+V để dán thẳng vào Excel!");
            return true;
          } catch (__) {
            if (buildErr) throw buildErr;
          }
        }
      }

      const built = await buildPromise;
      const stageEl = typeof document !== "undefined" ? document.getElementById("html-export-preview-stage") : null;
      if (stageEl && typeof window !== "undefined" && typeof window.getSelection === "function" && typeof document.createRange === "function") {
        const range = document.createRange();
        range.selectNodeContents(stageEl);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        const ok = document.execCommand?.("copy");
        sel.removeAllRanges();
        if (ok) {
          this.showToast("✅ Đã copy bảng kết quả (có màu) — bấm Ctrl+V để dán thẳng vào Excel!");
          return true;
        }
      }

      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(built.tsv);
        this.showToast("📋 Đã copy dữ liệu bảng (TSV) — dán vào Excel bằng Ctrl+V.");
        return true;
      }
      this.showToast("⚠️ Trình duyệt không hỗ trợ copy tự động — hãy dùng nút Tải HTML rồi mở bằng Excel!");
      return false;
    } catch (err) {
      log.logError(err, { details: { action: "copyHtmlResultForExcel" } });
      this.showToast("⚠️ Không copy được vào clipboard — hãy dùng nút Tải File HTML (.html)!");
      return false;
    }
  },

  async printHtmlResultReport() {
    if (!this.state.tournament) return;
    try {
      const exportSvc = await loadOfficialExportService();
      const options = exportSvc.resolveHtmlReportOptions(
        this.state.tournament,
        this.state.evaluation,
        this.state.htmlExportOptions || {}
      );
      const html = exportSvc.buildHtmlResultDocument(this.state.tournament, this.state.evaluation, {
        ...options,
        slug: this.state.currentSlug || this.state.slug || DataService.tournamentSlug || ""
      });
      const win = typeof window !== "undefined" ? window.open("", "_blank", "width=960,height=1000") : null;
      if (!win) {
        this.showToast("⚠️ Trình duyệt đang chặn popup In — hãy dùng nút Tải File HTML (.html)!");
        return;
      }
      win.document.open();
      win.document.write(html);
      win.document.close();
      win.focus();
      setTimeout(() => {
        try {
          win.print();
        } catch (_) {}
      }, 250);
    } catch (err) {
      log.logError(err, { details: { action: "printHtmlResultReport" } });
      this.showToast("⚠️ Không mở được bản in HTML!");
    }
  },

  async toggleOfficialExportOption(key, checked) {
    if (!this.state.tournament) return;
    try {
      const [ui, exportSvc] = await Promise.all([loadAdminUI(), loadOfficialExportService()]);
      const base = exportSvc.resolveExportOptions(this.state.tournament, this.state.officialExportOptions || {});
      base[key] = Boolean(checked);
      this.state.officialExportOptions = base;
      ui.renderOfficialExportModal?.(this, exportSvc);
    } catch (err) {
      log.logError(err, { details: { action: "toggleOfficialExportOption", key } });
    }
  },

  async setOfficialExportOption(key, value) {
    if (!this.state.tournament) return;
    try {
      const [ui, exportSvc] = await Promise.all([loadAdminUI(), loadOfficialExportService()]);
      const next = { ...(this.state.officialExportOptions || {}), [key]: value };
      this.state.officialExportOptions = exportSvc.resolveExportOptions(this.state.tournament, next);
      ui.renderOfficialExportModal?.(this, exportSvc);
    } catch (err) {
      log.logError(err, { details: { action: "setOfficialExportOption", key } });
    }
  },

  async downloadOfficialExportWord() {
    if (!this.state.tournament) return null;
    try {
      const exportSvc = await loadOfficialExportService();
      const options = exportSvc.resolveExportOptions(this.state.tournament, this.state.officialExportOptions || {});
      const slug = this.state.currentSlug || this.state.slug || DataService.tournamentSlug || "";
      const sourceEngine = this.state.connection?.engine || DataService.engine || "pocketbase";
      const res = await exportSvc.downloadOfficialDocx(this.state.tournament, this.state.evaluation, {
        ...options,
        slug,
        sourceEngine,
        onProgress: (pct, label) => {
          this.state.officialExportProgress = { pct, label };
          const ui = getAdminUI();
          if (ui?.renderOfficialExportProgress) {
            ui.renderOfficialExportProgress(this);
          } else {
            ui?.renderOfficialExportModal?.(this, exportSvc);
          }
        }
      });
      const ck = res?.manifest?.parityChecksum ? ` (#${res.manifest.parityChecksum})` : "";
      this.showToast(`📥 Đã tải file Word chính thức: ${res.fileName}${ck}`);
      return res;
    } catch (err) {
      log.logError(err, { details: { action: "downloadOfficialExportWord" } });
      this.showToast("⚠️ Không thể xuất file Word. Vui lòng thử lại!");
      return null;
    } finally {
      this.state.officialExportProgress = null;
      getAdminUI()?.renderOfficialExportProgress?.(this);
    }
  },

  downloadOfficialDocx() {
    return this.downloadOfficialExportWord();
  },

  async downloadOfficialCsvFallback() {
    if (!this.state.tournament) return null;
    try {
      const exportSvc = await loadOfficialExportService();
      const options = exportSvc.resolveExportOptions(this.state.tournament, this.state.officialExportOptions || {});
      const slug = this.state.currentSlug || this.state.slug || DataService.tournamentSlug || "";
      const sourceEngine = this.state.connection?.engine || DataService.engine || "pocketbase";
      const res = exportSvc.downloadOfficialCsvFallback(this.state.tournament, this.state.evaluation, {
        ...options,
        slug,
        sourceEngine
      });
      const ck = res?.manifest?.parityChecksum ? ` (#${res.manifest.parityChecksum})` : "";
      this.showToast(`📄 Đã tải CSV dự phòng: ${res.fileName}${ck}`);
      return res;
    } catch (err) {
      log.logError(err, { details: { action: "downloadOfficialCsvFallback" } });
      this.showToast("⚠️ Không thể xuất file CSV dự phòng. Vui lòng thử lại!");
      return null;
    }
  },

  async openPreflightModal() {
    if (!this.state.adminUnlocked && !this.state.systemAdminLoggedIn) {
      this.openPinModal("admin");
      return;
    }
    let ui;
    try {
      ui = await loadAdminUI();
    } catch (err) {
      log.logError(err, { code: ERROR_CODES.MODULE_LOAD_FAILED, details: { modal: "preflight" } });
      this.showToast("⚠️ Không tải được hộp thoại kiểm tra trước giải. Kiểm tra mạng!");
      return;
    }
    this.state.preflightModalOpen = true;
    toggleElHidden("modal-preflight", false);
    if (typeof document !== "undefined" && document.body?.style) {
      document.body.style.overflow = "hidden";
    }
    ui.renderPreflightModal?.(this);
    await this.runAdminPreflight();
  },

  closePreflightModal() {
    this.state.preflightModalOpen = false;
    document.getElementById("modal-preflight")?.classList.add("hidden");
    if (
      !this.state.openScorecardId &&
      !this.state.engineModalOpen &&
      !this.state.opsDashboardOpen &&
      !this.state.auditModalOpen &&
      !this.state.officialExportModalOpen &&
      !this.state.htmlExportModalOpen &&
      typeof document !== "undefined" &&
      document.body?.style
    ) {
      document.body.style.overflow = "";
    }
  },

  async runAdminPreflight() {
    this.state.preflightLoading = true;
    getAdminUI()?.renderPreflightModal?.(this);

    try {
      const tournament = this.state.tournament || {};
      const slug = this.state.currentSlug || this.state.slug || DataService.tournamentSlug || "";

      const privateVault =
        typeof DataService.getCachedPrivatePins === "function"
          ? DataService.getCachedPrivatePins(slug)
          : DataService._privateVaultCache &&
              (!slug || !DataService._privateVaultCache.slug || DataService._privateVaultCache.slug === slug)
            ? DataService._privateVaultCache
            : null;

      const localSnapshots = typeof this.loadLocalSnapshots === "function" ? this.loadLocalSnapshots() : [];
      if (
        DataService.mode === "firebase" &&
        !this.state.serverBackupsLoadedOnce &&
        typeof DataService.listServerBackups === "function"
      ) {
        try {
          let backupTimer = null;
          const fetchedBackups = await Promise.race([
            DataService.listServerBackups(5),
            new Promise((resolve) => {
              backupTimer = setTimeout(() => resolve(null), 2000);
            })
          ]).finally(() => {
            if (backupTimer) clearTimeout(backupTimer);
          });
          if (Array.isArray(fetchedBackups)) {
            this.state.serverBackups = fetchedBackups;
            this.state.serverBackupsLoadedOnce = true;
          }
        } catch (_) {}
      }
      const serverBackups = Array.isArray(this.state.serverBackups) ? this.state.serverBackups : [];

      // Parity report: tận dụng standbyState / lastDryRunParity + tùy chọn dry-run nhẹ khi đủ 2 engine
      const bothEnginesConfigured = Boolean(
        DataService.mode === "firebase" &&
          DataService.isPocketBaseConfigured?.() &&
          DataService.isRtdbConfigured?.()
      );
      let parityReport = null;
      const telemetryStandby =
        typeof DataService.getEngineTelemetryReport === "function"
          ? DataService.getEngineTelemetryReport()?.standby
          : null;

      if (!bothEnginesConfigured) {
        parityReport = {
          singleEngine: true,
          standbyConfigured: false,
          readinessStatus: "STANDBY_UNAVAILABLE",
          summaryText:
            DataService.mode === "local"
              ? "Đang chạy Local Mode cục bộ."
              : "Chưa cấu hình đồng thời cả PocketBase và Firebase RTDB."
        };
      } else {
        let dryRun = this.state.lastDryRunParity || null;
        if (
          !dryRun &&
          (this.state.adminUnlocked || this.state.systemAdminLoggedIn) &&
          typeof DataService.dryRunParityCheck === "function" &&
          slug
        ) {
          try {
            dryRun = await Promise.race([
              DataService.dryRunParityCheck(slug),
              new Promise((resolve) => setTimeout(() => resolve(null), 2500))
            ]);
            if (dryRun) this.state.lastDryRunParity = dryRun;
          } catch (_) {}
        }

        if (dryRun) {
          parityReport = {
            standbyConfigured: true,
            inSync: Boolean(dryRun.match),
            scoreLag: Number(dryRun.scoreLag || 0),
            missingInTarget: dryRun.differences?.missingInTarget || [],
            extraInTarget: dryRun.differences?.extraInTarget || [],
            entityDiffs: dryRun.differences?.entityDiffs || [],
            sourceDigest: dryRun.primaryDigest || (dryRun.primaryChecksum ? { checksum: dryRun.primaryChecksum } : null),
            targetDigest: dryRun.standbyDigest || (dryRun.standbyChecksum ? { checksum: dryRun.standbyChecksum } : null),
            summaryText: dryRun.summary || "",
            error: dryRun.errors?.standby || dryRun.errors?.primary || ""
          };
        } else if (DataService.standbyState && DataService.standbyState.lastParityCheckAt) {
          parityReport = {
            standbyConfigured: telemetryStandby?.configured ?? true,
            readinessStatus: telemetryStandby?.readinessStatus,
            inSync: Boolean(DataService.standbyState.inSync),
            scoreLag: Number(DataService.standbyState.scoreLag || 0),
            sourceDigest: DataService.standbyState.sourceChecksum
              ? { checksum: DataService.standbyState.sourceChecksum }
              : null,
            targetDigest: DataService.standbyState.targetChecksum
              ? { checksum: DataService.standbyState.targetChecksum }
              : null,
            error: DataService.standbyState.error || ""
          };
        }
      }

      // Endpoint health probe nhẹ (tuyệt đối an toàn khi offline / môi trường test)
      let endpointHealth = null;
      const pbConfigured = Boolean(DataService.isPocketBaseConfigured?.());
      const pbMode = String(DataService._pbTransportMode || "");
      const connected = DataService.connected;
      const fallbackActive = Boolean(DataService.failoverState?.active);
      let edgeOk = null;
      let edgeMsg = "";

      if (
        typeof fetch === "function" &&
        typeof window !== "undefined" &&
        window.location?.protocol?.startsWith("http") &&
        slug
      ) {
        let timer = null;
        try {
          const controller = typeof AbortController === "function" ? new AbortController() : null;
          if (controller) {
            timer = setTimeout(() => controller.abort(), 2500);
          }
          const resp = await fetch(`/api/leaderboard?slug=${encodeURIComponent(slug)}`, {
            method: "GET",
            cache: "no-store",
            ...(controller ? { signal: controller.signal } : {})
          });
          edgeOk = Boolean(resp && (resp.ok || resp.status === 304));
          if (!edgeOk) edgeMsg = `Edge trả mã HTTP ${resp?.status || "?"}`;
        } catch (_) {
          edgeOk = false;
          edgeMsg = "Không gọi được /api/leaderboard trong 2.5s";
        } finally {
          if (timer) clearTimeout(timer);
        }
      }

      const pbOk =
        DataService.engine === "pocketbase"
          ? connected === true
            ? true
            : connected === false
              ? false
              : null
          : pbConfigured
            ? !fallbackActive
            : null;
      const sseOk =
        pbMode === "admin_sse" || pbMode === "tv_sse" || pbMode === "caddie_sse"
          ? connected !== false
          : null;

      if (edgeOk !== null || pbOk !== null || sseOk !== null || fallbackActive) {
        endpointHealth = {
          edgeOk: edgeOk === null ? undefined : edgeOk,
          pbOk: pbOk === null ? undefined : pbOk,
          sseOk: sseOk === null ? undefined : sseOk,
          fallbackActive,
          message: edgeMsg || (DataService.lastPocketBaseError ? String(DataService.lastPocketBaseError) : "")
        };
      }

      // Service Worker & Cache version inspection (an toàn trong Node/test)
      let swStatus = null;
      if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
        let registered = false;
        let active = false;
        let hasUpdate = Boolean(this._swWaitingWorker);
        let version = "";
        try {
          const reg = await Promise.race([
            navigator.serviceWorker.getRegistration?.() || Promise.resolve(null),
            new Promise((resolve) => setTimeout(() => resolve(null), 1200))
          ]);
          if (reg) {
            registered = true;
            active = Boolean(reg.active);
            if (reg.waiting) hasUpdate = true;
          }
        } catch (_) {}
        try {
          if (typeof caches !== "undefined" && typeof caches.keys === "function") {
            const keys = await caches.keys();
            if (Array.isArray(keys) && keys.length > 0) {
              const dglKey = keys.find((k) => /dgl|dragon|golf/i.test(String(k))) || keys[keys.length - 1];
              version = String(dglKey || "");
            }
          }
        } catch (_) {}
        swStatus = {
          supported: true,
          registered,
          active,
          hasUpdate,
          version
        };
      } else {
        swStatus = { supported: false };
      }

      const { evaluateTournamentPreflight } = await import("../services/preflight-service.js");
      const report = evaluateTournamentPreflight({
        tournament,
        slug,
        privateVault,
        localSnapshots,
        serverBackups,
        parityReport,
        endpointHealth,
        swStatus,
        now: typeof DataService.nowServer === "function" ? DataService.nowServer() : Date.now()
      });

      this.state.preflightReport = report;
      return report;
    } catch (err) {
      log.logError(err, { details: { action: "runAdminPreflight" } });
      this.showToast("⚠️ Không thể hoàn tất kiểm tra trước giải.");
      return null;
    } finally {
      this.state.preflightLoading = false;
      getAdminUI()?.renderPreflightModal?.(this);
    }
  },

  jumpToPreflightIssue(action, arg = "") {
    this.closePreflightModal();
    const safeAction = String(action || "").trim();
    const safeArg = String(arg || "").trim();

    switch (safeAction) {
      case "editAdminFlight":
        if (safeArg && typeof this.editAdminFlight === "function") {
          this.editAdminFlight(safeArg);
        } else {
          document.getElementById("admin-flights-list")?.scrollIntoView?.({ behavior: "smooth", block: "start" });
        }
        return true;
      case "editAdminMatch":
        if (safeArg && typeof this.editAdminMatch === "function") {
          this.editAdminMatch(safeArg);
        } else {
          document.getElementById("admin-matches-list")?.scrollIntoView?.({ behavior: "smooth", block: "start" });
        }
        return true;
      case "setAdminFlightSearch":
        this.setAdminFlightSearch?.(safeArg);
        document.getElementById("admin-flight-search-input")?.focus?.();
        return true;
      case "quickAddRosterItem":
        this.quickAddRosterItem?.();
        return true;
      case "openNewTournamentWizard":
        this.openNewTournamentWizard?.();
        return true;
      case "toggleAdminAccordion":
        if (safeArg) {
          if (this.state.openAdminAccordion !== safeArg) {
            this.toggleAdminAccordion?.(safeArg);
          }
          document.querySelector?.(`[data-acc-card="${safeArg}"]`)?.scrollIntoView?.({
            behavior: "smooth",
            block: "start"
          });
        }
        return true;
      case "openEngineModal":
        this.openEngineModal?.();
        return true;
      case "openOpsDashboard":
        this.openOpsDashboard?.();
        return true;
      case "applyServiceWorkerUpdate":
        if (this._swWaitingWorker) {
          this.applyServiceWorkerUpdate?.();
        } else {
          if (typeof navigator !== "undefined" && navigator.serviceWorker?.getRegistration) {
            Promise.resolve(navigator.serviceWorker.getRegistration())
              .then((reg) => reg?.update?.())
              .catch(() => {});
          }
          this.showToast?.("ℹ️ Chưa có bản cập nhật Service Worker đang chờ — đang kiểm tra lại ngầm.");
        }
        return true;
      case "openAuditModal":
        this.openAuditModal?.();
        return true;
      default:
        return false;
    }
  },

  async runFailoverDryRunParity() {
    if (!this.state.adminUnlocked && !this.state.systemAdminLoggedIn) {
      this.openPinModal("admin");
      return null;
    }
    this.state.lastEngineErrorDetail = "";
    try {
      const slug = this.state.currentSlug || this.state.slug || DataService.tournamentSlug || "";
      const res = await DataService.dryRunParityCheck?.(slug);
      this.state.lastDryRunParity = res || null;
      this._safeRenderOpsDashboard?.();
      getAdminUI()?.renderEngineControlUI?.(this);
      if (!res) {
        this.showToast("⚠️ Chưa hỗ trợ kiểm tra Parity (Dry-run) lúc này.");
        return null;
      }
      if (res.match) {
        this.showToast(`✅ Dry-run Parity khớp 100% (#${res.primaryChecksum || "—"})!`);
      } else if (!res.ok) {
        const errTxt = res.errors?.standby || res.errors?.primary || "Lỗi đọc engine";
        this.showToast(`⚠️ Dry-run Parity gặp lỗi: ${errTxt}`);
      } else {
        this.showToast(`⚠️ Dry-run Parity lệch dữ liệu: ${res.summary || `Lệch ${res.scoreLag || 0} lượt điểm`}`);
      }
      return res;
    } catch (err) {
      const msg = String(err?.userMessage || err?.message || err?.code || "Lỗi kiểm tra Dry-run Parity");
      this.state.lastEngineErrorDetail = msg;
      this._safeRenderOpsDashboard?.();
      getAdminUI()?.renderEngineControlUI?.(this);
      this.showToast(`⚠️ ${msg}`);
      return null;
    }
  },

  async syncStandbyBeforeFailback() {
    if (!this.state.adminUnlocked && !this.state.systemAdminLoggedIn) {
      this.openPinModal("admin");
      return null;
    }
    this.state.lastEngineErrorDetail = "";
    try {
      const slug = this.state.currentSlug || this.state.slug || DataService.tournamentSlug || "";
      const res = await DataService.syncStandbyBeforeFailback?.(slug);
      if (res?.postParity) {
        this.state.lastDryRunParity = res.postParity;
      }
      this._safeRenderOpsDashboard?.();
      getAdminUI()?.renderEngineControlUI?.(this);
      if (!res) {
        this.showToast("⚠️ Chưa hỗ trợ đồng bộ Standby trước Failback.");
        return null;
      }
      if (res.readyForFailback) {
        const ck = res.postParity?.standbyChecksum ? ` (#${res.postParity.standbyChecksum})` : "";
        this.showToast(`✅ Đã đồng bộ ${String(res.targetEngine || "").toUpperCase()} khớp 100%${ck} — sẵn sàng Failback!`);
      } else {
        this.showToast(`⚠️ Đã đồng bộ ${String(res.targetEngine || "").toUpperCase()} nhưng đối chiếu vẫn còn sai khác!`);
      }
      return res;
    } catch (err) {
      const msg = String(err?.userMessage || err?.message || err?.code || "Lỗi đồng bộ Standby trước Failback");
      this.state.lastEngineErrorDetail = msg;
      this._safeRenderOpsDashboard?.();
      getAdminUI()?.renderEngineControlUI?.(this);
      this.showToast(`⚠️ ${msg}`);
      return null;
    }
  },

  async printOfficialExportPreview() {
    if (!this.state.tournament) return;
    try {
      const exportSvc = await loadOfficialExportService();
      const options = exportSvc.resolveExportOptions(this.state.tournament, this.state.officialExportOptions || {});
      const sourceEngine = this.state.connection?.engine || DataService.engine || "pocketbase";
      const model = exportSvc.buildOfficialExportModel(this.state.tournament, this.state.evaluation, {
        ...options,
        slug: this.state.currentSlug || this.state.slug || DataService.tournamentSlug || "",
        sourceEngine
      });
      const html = exportSvc.buildPrintableDocumentHtml(model, options);
      const win = typeof window !== "undefined" ? window.open("", "_blank", "width=900,height=1000") : null;
      if (!win) {
        this.showToast("⚠️ Trình duyệt đang chặn cửa sổ popup In — vui lòng dùng nút Tải File Word (.docx)!");
        return;
      }
      win.document.open();
      win.document.write(html);
      win.document.close();
      win.focus();
      setTimeout(() => {
        try {
          win.print();
        } catch (_) {}
      }, 250);
    } catch (err) {
      log.logError(err, { details: { action: "printOfficialExportPreview" } });
      this.showToast("⚠️ Không mở được bản in!");
    }
  },

  async refreshAuditLogs() {
    if (!this.state.adminUnlocked && !this.state.systemAdminLoggedIn) return;
    this.state.auditLoading = true;
    this._safeRenderAuditModal({ logsOnly: true });
    try {
      const list = await DataService.listAuditLogs({
        limitCount: 100,
        entityId: this.state.auditEntityFilter || "all"
      });
      this.state.auditLogs = Array.isArray(list) ? list : [];
    } catch (err) {
      log.logError(err, { details: { action: "refreshAuditLogs" } });
      this.showToast("⚠️ Không tải được Audit Log từ máy chủ.");
    } finally {
      this.state.auditLoading = false;
      this._safeRenderAuditModal({ logsOnly: true });
    }
  },

  setAuditEntityFilter(val) {
    this.state.auditEntityFilter = String(val || "all");
    this.refreshAuditLogs();
  },

  async changeTournamentResultStatus(nextStatus) {
    if (!this.state.tournament) return;
    if (!this.state.adminUnlocked && !this.state.systemAdminLoggedIn) {
      this.openPinModal("admin");
      return;
    }
    const prevStatus = String(this.state.tournament.settings?.resultStatus || "LIVE").toUpperCase();
    const cleanNext = String(nextStatus || "").trim().toUpperCase();
    if (!cleanNext || prevStatus === cleanNext) return;

    const needsReason = prevStatus === "OFFICIAL" || prevStatus === "ARCHIVED";
    let reason = "";
    if (needsReason) {
      const typed = await promptAction(this, {
        title: `Chuyển trạng thái sang ${cleanNext}`,
        message: `Giải đấu đang ở trạng thái ${prevStatus}.\nNhập lý do chuyển sang ${cleanNext} (bắt buộc cho Audit Log):`,
        placeholder: "Nhập lý do tối thiểu 2 ký tự...",
        confirmText: "Xác nhận",
        tone: "amber",
        icon: "📝"
      });
      if (typed === null) return;
      reason = String(typed).trim();
      if (reason.length < 2) {
        this.showToast("⚠️ Vui lòng nhập lý do tối thiểu 2 ký tự để mở khóa!");
        return;
      }
    } else {
      const confirmMsg =
        cleanNext === "OFFICIAL"
          ? "🏆 Chốt kết quả CHÍNH THỨC (OFFICIAL)?\nCaddie sẽ bị khóa sửa điểm hoàn toàn; chỉ Admin có thể mở lại có lý do."
          : cleanNext === "ARCHIVED"
            ? "📦 Đóng giải đấu & chuyển sang CHỈ ĐỌC (ARCHIVED)?"
            : `Chuyển trạng thái kết quả từ ${prevStatus} → ${cleanNext}?`;
      if (
        !(await confirmAction(this, {
          title: `Chuyển sang ${cleanNext}`,
          message: confirmMsg,
          confirmText: cleanNext === "OFFICIAL" ? "Chốt OFFICIAL" : cleanNext === "ARCHIVED" ? "Đóng giải" : "Chuyển trạng thái",
          tone: cleanNext === "ARCHIVED" ? "rose" : "amber",
          icon: cleanNext === "OFFICIAL" ? "🏆" : cleanNext === "ARCHIVED" ? "📦" : "🔄"
        }))
      )
        return;
    }

    try {
      const res = await DataService.setTournamentResultStatus(cleanNext, { reason });
      if (this.state.currentSlug) {
        await DataService.upsertTournamentIndexEntry(this.state.currentSlug, { status: cleanNext })
          .then((updated) => {
            this.state.tournamentsIndex = updated;
            this.state.portalPublicTournaments = updated;
          })
          .catch(() => {});
      }
      if (cleanNext === "LIVE") {
        this.maybeSchedulePeriodicServerBackup?.(this.state.tournament);
      } else {
        this._clearPeriodicBackupTimer?.();
      }
      this._safeRenderAuditModal();
      this._safeRenderOpsDashboard?.();
      getAdminUI()?.renderScoringLockCard?.(this);
      await this.refreshAuditLogs();
      if (res?.auditResult && !res.auditResult.ok) {
        this.showToast(`⚠️ Đã chuyển sang ${cleanNext} nhưng CHƯA ghi được Audit Log lên máy chủ!`);
      } else if (cleanNext === "LIVE") {
        this.showToast(`✅ Đã chuyển trạng thái sang LIVE — Tự động lưu trên máy mỗi 15 phút (0 tốn Firebase)!`);
      } else {
        this.showToast(`✅ Đã chuyển trạng thái kết quả sang ${cleanNext}!`);
      }
    } catch (err) {
      this.showToast(`⚠️ ${err?.message || "Không thể chuyển trạng thái kết quả!"}`);
    }
  },

  async openManualPrizeOverrideFromExport() {
    this.closeOfficialExportModal?.();
    this.closeHtmlExportModal?.();
    await this.openAuditModal({ scrollToManualPrizes: true });
  },

  async saveManualPrizeOverride(prizeCode, prizeLabel, domKey) {
    if (!this.state.tournament) return;
    if (!this.state.adminUnlocked && !this.state.systemAdminLoggedIn) {
      this.openPinModal("admin");
      return;
    }
    const selectEl = document.getElementById(`manual-prize-golfer-${domKey}`);
    const reasonEl = document.getElementById(`manual-prize-reason-${domKey}`);
    const golferId = String(selectEl?.value || "").trim();
    const reason = String(reasonEl?.value || "").trim();
    const prevManualMap = normalizeManualPrizes(this.state.tournament.settings?.manualPrizes);
    const hasPrev = Boolean(prevManualMap[prizeCode]);

    if (!golferId) {
      if (hasPrev) {
        return this.clearManualPrizeOverride(prizeCode, prizeLabel, domKey);
      }
      this.showToast("⚠️ Vui lòng chọn Golfer nhận giải trước khi lưu!");
      selectEl?.focus();
      return;
    }

    if (reason.length < 2) {
      this.showToast("⚠️ Vui lòng nhập lý do chỉ định giải (tối thiểu 2 ký tự) để lưu Audit Log!");
      reasonEl?.focus();
      return;
    }

    const selectedOpt = selectEl?.options?.[selectEl.selectedIndex];
    const golferName =
      String(selectedOpt?.dataset?.name || "").trim() ||
      (this.state.tournament.flights || [])
        .flatMap((fl) => fl?.players || [])
        .find((p) => p?.id === golferId)?.name ||
      golferId;

    try {
      await DataService.setManualPrizeOverride({
        prizeCode,
        prizeLabel,
        golferId,
        golferName,
        reason
      });
      this._safeRenderAuditModal();
      await this.refreshAuditLogs?.();
      this.showToast(`✅ Đã chỉ định ${prizeLabel} cho ${golferName} & ghi Audit Log!`);
    } catch (err) {
      this.showToast(`⚠️ ${err?.message || "Không thể lưu chỉ định giải thưởng!"}`);
    }
  },

  async clearManualPrizeOverride(prizeCode, prizeLabel, domKey) {
    if (!this.state.tournament) return;
    if (!this.state.adminUnlocked && !this.state.systemAdminLoggedIn) {
      this.openPinModal("admin");
      return;
    }
    const prevManualMap = normalizeManualPrizes(this.state.tournament.settings?.manualPrizes);
    const prevEntry = prevManualMap[prizeCode];
    if (!prevEntry) return;

    const reasonEl = document.getElementById(`manual-prize-reason-${domKey}`);
    const typedReason = String(reasonEl?.value || "").trim();
    const cleanReason =
      typedReason && typedReason !== prevEntry.reason
        ? typedReason
        : "Hủy chỉ định thủ công, hoàn tác về xếp hạng tự động";

    try {
      await DataService.setManualPrizeOverride({
        prizeCode,
        prizeLabel,
        golferId: "",
        golferName: "",
        reason: cleanReason
      });
      this._safeRenderAuditModal();
      await this.refreshAuditLogs?.();
      this.showToast(`↩️ Đã hoàn tác ${prizeLabel} về xếp hạng tự động & ghi Audit Log!`);
    } catch (err) {
      this.showToast(`⚠️ ${err?.message || "Không thể hoàn tác chỉ định giải thưởng!"}`);
    }
  },

  async retryPendingAuditLogs() {
    try {
      const res = await DataService.flushPendingAuditEvents();
      this._safeRenderAuditModal();
      await this.refreshAuditLogs();
      if (res.flushed > 0) {
        this.showToast(`✅ Đã gửi bù ${res.flushed} sự kiện Audit Log lên máy chủ!`);
      } else if (res.failed > 0) {
        this.showToast("⚠️ Một số sự kiện Audit Log vẫn bị từ chối!");
      } else {
        this.showToast("Không có Audit Log nào cần gửi bù.");
      }
    } catch (err) {
      this.showToast("⚠️ Lỗi gửi lại Audit Log!");
    }
  },

  async switchGlobalEngine(targetEngine) {
    if (targetEngine === "pocketbase" && !DataService.getPocketBaseAuthSummary?.().isAdmin) {
      this.showToast("🔑 Vui lòng đăng nhập tài khoản Admin/Superuser PocketBase trước khi chuyển sang PocketBase!");
      document.getElementById("pb-admin-email")?.focus();
      return;
    }
    const targetName =
      targetEngine === "pocketbase"
        ? "PocketBase (VPS)"
        : "Firebase Realtime DB (RTDB)";
    if (
      !(await confirmAction(this, {
        title: "Chuyển hệ quản trị dữ liệu",
        message: `Chuyển TOÀN HỆ THỐNG sang ${targetName}? (Tự đồng bộ, kiểm chứng checksum 100% điểm số rồi mới chuyển)`,
        confirmText: "Chuyển DB",
        tone: "amber",
        icon: "🔄"
      }))
    )
      return;
    this.state.lastEngineErrorDetail = "";
    this.captureSnapshot(`Tự lưu trước khi chuyển DB sang ${targetEngine.toUpperCase()}`, true);
    try {
      const res = await DataService.switchDatabaseEngine(targetEngine, "global");
      if (this.state.firebasePurgeState) {
        this.state.firebasePurgeState.confirmText = "";
      }
      getAdminUI()?.renderEngineControlUI(this, { force: true });
      const ck = res?.switchRecord?.postSwitchChecksum ? ` (#${res.switchRecord.postSwitchChecksum})` : "";
      this.showToast(`✅ Đã đồng bộ, kiểm chứng & chuyển toàn hệ thống sang ${targetName}${ck}!`);
    } catch (err) {
      const msg = String(err?.message || err?.code || "Lỗi kết nối");
      this.state.lastEngineErrorDetail = msg.toUpperCase().includes("PERMISSION") ? "PERMISSION_DENIED_RTDB" : msg;
      getAdminUI()?.renderEngineControlUI(this);
      this.showToast(`Không thể chuyển DB: ${msg}`);
    }
  },

  async switchDeviceOnlyEngine(targetEngine) {
    if (targetEngine === "pocketbase" && !DataService.getPocketBaseAuthSummary?.().isAdmin) {
      this.showToast("🔑 Vui lòng đăng nhập tài khoản Admin/Superuser PocketBase trước khi chuyển sang PocketBase!");
      document.getElementById("pb-admin-email")?.focus();
      return;
    }
    this.state.lastEngineErrorDetail = "";
    try {
      await DataService.switchDatabaseEngine(targetEngine, "device");
      if (this.state.firebasePurgeState) {
        this.state.firebasePurgeState.confirmText = "";
      }
      getAdminUI()?.renderEngineControlUI(this, { force: true });
      this.showToast(`📱 Đã chuyển thử riêng máy này sang ${targetEngine.toUpperCase()}!`);
    } catch (err) {
      this.state.lastEngineErrorDetail = String(err?.message || "Lỗi kết nối");
      getAdminUI()?.renderEngineControlUI(this);
    }
  },

  clearDeviceEnginePin() {
    DataService.clearDeviceEngineOverride();
    getAdminUI()?.renderEngineControlUI(this);
    this.showToast("Đã bỏ ghim riêng máy này!");
  },

  _isFirebasePurgeSystemAdmin() {
    return Boolean(
      DataService.authStatus?.isSystemAdmin || DataService.getPocketBaseAuthSummary?.()?.isSystemAdmin
    );
  },

  _ensureFirebasePurgeState() {
    if (!this.state.firebasePurgeState || typeof this.state.firebasePurgeState !== "object") {
      this.state.firebasePurgeState = {
        open: false,
        mode: "inactive_only",
        confirmText: "",
        loadingInspect: false,
        inFlight: false,
        opGen: 0,
        inspectReport: null,
        lastResult: null,
        error: ""
      };
    }
    return this.state.firebasePurgeState;
  },

  onFirebasePurgeDetailsToggle(isOpen) {
    if (!this._isFirebasePurgeSystemAdmin()) return;
    const st = this._ensureFirebasePurgeState();
    st.open = Boolean(isOpen);
  },

  async inspectFirebasePurgeTargets() {
    const st = this._ensureFirebasePurgeState();
    if (st.loadingInspect || st.inFlight) return;
    const myGen = (st.opGen = (Number(st.opGen) || 0) + 1);
    st.open = true;
    st.loadingInspect = true;
    st.error = "";
    getAdminUI()?.renderEngineControlUI(this, { force: true });
    try {
      const report = await DataService.inspectFirebaseRtdbData();
      if (this.state.firebasePurgeState !== st || st.opGen !== myGen) return;
      st.inspectReport = report;
      if (this.state.engineModalOpen) {
        const total = Array.isArray(report?.rtdbSlugs) ? report.rtdbSlugs.length : 0;
        const inactive = Array.isArray(report?.inactiveOrOrphanSlugs)
          ? report.inactiveOrOrphanSlugs.length
          : 0;
        this.showToast(`🔍 Đã quét Firebase RTDB: ${total} giải (${inactive} giải cũ/mồ côi).`);
      }
    } catch (err) {
      if (this.state.firebasePurgeState !== st || st.opGen !== myGen) return;
      const msg = String(err?.userMessage || err?.message || "Không quét được dữ liệu Firebase RTDB.");
      st.error = msg;
      if (this.state.engineModalOpen) {
        this.showToast(`⚠️ ${msg}`);
      }
    } finally {
      if (this.state.firebasePurgeState === st && st.opGen === myGen) {
        st.loadingInspect = false;
        if (this.state.engineModalOpen) {
          getAdminUI()?.renderEngineControlUI(this, { force: true });
        }
      }
    }
  },

  setFirebasePurgeMode(mode) {
    if (!this._isFirebasePurgeSystemAdmin()) return;
    const st = this._ensureFirebasePurgeState();
    st.open = true;
    st.mode = mode === "all" ? "all" : "inactive_only";
    st.error = "";
    getAdminUI()?.renderEngineControlUI(this, { force: true });
  },

  onFirebasePurgeConfirmInput(value) {
    if (!this._isFirebasePurgeSystemAdmin()) return;
    const st = this._ensureFirebasePurgeState();
    st.open = true;
    st.confirmText = String(value || "");
    const btn = document.getElementById("btn-execute-firebase-purge");
    if (!btn) return;
    const lockedByEngine = Boolean(
      DataService.engine === "rtdb" || DataService.failoverState?.active
    );
    const enabled =
      !lockedByEngine &&
      !st.inFlight &&
      st.confirmText.trim().toUpperCase() === "XOA FIREBASE";
    btn.disabled = !enabled;
    btn.className = enabled
      ? "w-full py-2.5 px-3 rounded-xl text-xs font-black transition bg-rose-600 hover:bg-rose-700 text-white shadow-sm cursor-pointer"
      : "w-full py-2.5 px-3 rounded-xl text-xs font-black transition bg-slate-200 text-slate-500 cursor-not-allowed";
  },

  async executeFirebasePurge() {
    const st = this._ensureFirebasePurgeState();
    if (st.inFlight) return;
    st.open = true;
    st.error = "";
    const confirmToken = String(st.confirmText || "").trim().toUpperCase();
    if (confirmToken !== "XOA FIREBASE") {
      st.error = "Vui lòng nhập chính xác cụm từ xác nhận: XOA FIREBASE.";
      getAdminUI()?.renderEngineControlUI(this, { force: true });
      this.showToast("⚠️ Vui lòng nhập chính xác XOA FIREBASE.");
      return;
    }

    const myGen = (st.opGen = (Number(st.opGen) || 0) + 1);
    st.inFlight = true;
    st.lastResult = null;
    getAdminUI()?.renderEngineControlUI(this, { force: true });
    let purgedOk = false;
    try {
      const res = await DataService.purgeFirebaseRtdbData({
        mode: st.mode,
        confirmToken
      });
      if (this.state.firebasePurgeState !== st || st.opGen !== myGen) return;
      st.confirmText = "";
      st.lastResult = res;
      st.inFlight = false;
      purgedOk = true;
      if (this.state.engineModalOpen) {
        getAdminUI()?.renderEngineControlUI(this, { force: true });
        this.showToast(
          res?.mode === "all"
            ? "✅ Đã xóa trắng 100% dữ liệu giải đấu trên Firebase RTDB!"
            : "✅ Đã dọn sạch các giải cũ trên Firebase RTDB!"
        );
      }
    } catch (err) {
      if (this.state.firebasePurgeState !== st || st.opGen !== myGen) return;
      const msg = String(err?.userMessage || err?.message || "Xóa dữ liệu Firebase RTDB thất bại.");
      st.error = msg;
      st.inFlight = false;
      if (this.state.engineModalOpen) {
        this.showToast(`⚠️ ${msg}`);
        getAdminUI()?.renderEngineControlUI(this, { force: true });
      }
      return;
    }

    if (purgedOk && this.state.firebasePurgeState === st && st.opGen === myGen && this.state.engineModalOpen) {
      st.loadingInspect = true;
      getAdminUI()?.renderEngineControlUI(this, { force: true });
      try {
        const nextReport = await DataService.inspectFirebaseRtdbData();
        if (this.state.firebasePurgeState === st && st.opGen === myGen) {
          st.inspectReport = nextReport;
        }
      } catch (_) {}
      if (this.state.firebasePurgeState === st && st.opGen === myGen) {
        st.loadingInspect = false;
        if (this.state.engineModalOpen) {
          getAdminUI()?.renderEngineControlUI(this, { force: true });
        }
      }
    }
  },

  async loginPocketBaseAdminUI() {
    const emailEl = document.getElementById("pb-admin-email");
    const passEl = document.getElementById("pb-admin-password");
    const email = String(emailEl?.value || "").trim();
    const pass = String(passEl?.value || "");
    if (!email || !pass) {
      this.showToast("Vui lòng nhập Email và Mật khẩu tài khoản Admin/Superuser PocketBase!");
      emailEl?.focus();
      return;
    }
    this.state.lastEngineErrorDetail = "";
    const res = await DataService.loginPocketBaseAdmin(email, pass);
    if (!res.ok) {
      this.state.lastEngineErrorDetail = res.error;
      getAdminUI()?.renderEngineControlUI(this);
      this.showToast(`Đăng nhập PocketBase thất bại: ${res.error}`);
      return;
    }
    if (passEl) passEl.value = "";
    getAdminUI()?.renderEngineControlUI(this);
    this.showToast(`🔑 Đã đăng nhập PocketBase (${res.email})! Bấm "Chép giải → PocketBase" để đồng bộ.`);
  },

  async syncToPocketBaseNow() {
    if (!this.state.tournament) return;
    const pbAuth = DataService.getPocketBaseAuthSummary();
    if (!pbAuth.isAdmin) {
      this.showToast("🔑 Vui lòng đăng nhập tài khoản Admin/Superuser PocketBase ở khung bên dưới trước khi chép giải!");
      document.getElementById("pb-admin-email")?.focus();
      return;
    }
    this.state.lastEngineErrorDetail = "";
    try {
      const res = await DataService.syncTournamentToPocketBase(this.state.tournament);
      getAdminUI()?.renderEngineControlUI(this);
      this.showToast(`🚀 Đã chép giải (${res.itemCount} nhóm/trận + PIN) sang PocketBase!`);
    } catch (err) {
      const msg = String(err?.userMessage || err?.message || "Lỗi kết nối PocketBase");
      this.state.lastEngineErrorDetail = msg;
      getAdminUI()?.renderEngineControlUI(this);
      this.showToast(`Không thể chép sang PocketBase: ${msg}`);
    }
  },

  async syncStandbyNow() {
    if (!this.state.tournament) return;
    this.state.lastEngineErrorDetail = "";
    try {
      const res = await DataService.syncToStandbyDatabase(this.state.tournament);
      getAdminUI()?.renderEngineControlUI(this, { force: true });
      const statusSuffix = res?.parity?.inSync ? ` • Khớp 100% (#${res.parity.sourceDigest.checksum})` : "";
      if (res?.pauseClearError) {
        this.showToast(`⚠️ Đã chép dự phòng sang ${res.targetEngine.toUpperCase()}${statusSuffix}, nhưng chưa mở lại cron 5 phút: ${res.pauseClearError}`);
      } else {
        this.showToast(`🔄 Đã sao chép dự phòng sang ${res.targetEngine.toUpperCase()}${statusSuffix}!`);
      }
    } catch (err) {
      this.state.lastEngineErrorDetail = String(err?.message || "Lỗi đồng bộ");
      getAdminUI()?.renderEngineControlUI(this);
      this.showToast("Lỗi sao chép dự phòng!");
    }
  },

  async verifyEngineParityUI() {
    if (!this.state.tournament) return;
    this.state.lastEngineErrorDetail = "";
    try {
      const parity = await DataService.verifyEngineParity();
      getAdminUI()?.renderEngineControlUI(this);
      this.showToast(parity.inSync ? `✅ ${parity.summaryText}` : `⚠️ ${parity.summaryText}`);
    } catch (err) {
      const msg = String(err?.message || err?.code || "Không kiểm tra được dữ liệu hai DB");
      this.state.lastEngineErrorDetail = msg;
      getAdminUI()?.renderEngineControlUI(this);
      this.showToast(`⚠️ ${msg}`);
    }
  },

  async rollbackEngineSwitchUI() {
    if (!this.state.tournament) return;
    const prevTarget = DataService.lastSwitchRecord?.fromEngine || (DataService.engine === "rtdb" ? "pocketbase" : "rtdb");
    const targetName = prevTarget === "pocketbase" ? "PocketBase (VPS)" : "Firebase Realtime DB";
    if (
      !(await confirmAction(this, {
        title: "Hoàn tác chuyển DB",
        message: `↩️ Hoàn tác (Rollback) toàn hệ thống về ${targetName} và giữ 100% điểm mới nhất?`,
        confirmText: "Hoàn tác",
        tone: "amber",
        icon: "↩️"
      }))
    )
      return;
    this.state.lastEngineErrorDetail = "";
    this.captureSnapshot(`Tự lưu trước khi rollback DB về ${prevTarget.toUpperCase()}`, true);
    try {
      const res = await DataService.rollbackLastEngineSwitch();
      getAdminUI()?.renderEngineControlUI(this);
      this.showToast(`↩️ Đã rollback an toàn về ${res.engine.toUpperCase()}!`);
    } catch (err) {
      const msg = String(err?.message || err?.code || "Lỗi rollback DB");
      this.state.lastEngineErrorDetail = msg;
      getAdminUI()?.renderEngineControlUI(this);
      this.showToast(`⚠️ Không thể rollback DB: ${msg}`);
    }
  },

  exportEngineTelemetryReport() {
    if (typeof DataService.getEngineTelemetryReport !== "function") return null;
    const report = DataService.getEngineTelemetryReport();
    try {
      const slug = report.slug || this.state.currentSlug || "tournament";
      const fileName = `db-telemetry-${slug}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.json`;
      const blob = new Blob([JSON.stringify(report, null, 2)], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      this.showToast(`📊 Đã xuất báo cáo số liệu DB: ${fileName}`);
    } catch (e) {
      this.showToast("📊 Đã tạo báo cáo số liệu DB.");
    }
    return report;
  },

  async upgradeCurrentTournamentToV2() {
    if (!this.state.tournament) return;
    if (
      !(await confirmAction(this, {
        title: "Nâng cấp lên Sharded v2",
        message: "Nâng cấp giải đấu này sang chuẩn Sharded v2?",
        details: [
          "Tự động sao lưu trước khi nâng cấp.",
          "Tách riêng từng Flight/Trận thành document độc lập (chống nghẽn 36 Caddie).",
          "Cất toàn bộ mã PIN vào kho bí mật riêng cho Admin.",
          "Giữ nguyên 100% điểm số hiện tại."
        ],
        confirmText: "Nâng cấp v2",
        tone: "emerald",
        icon: "🛡️"
      }))
    ) {
      return;
    }
    this.captureSnapshot("Tự lưu trước khi nâng cấp lên Sharded v2", true);
    try {
      await DataService.upgradeCurrentTournamentToV2();
      getAdminUI()?.renderEngineControlUI(this);
      this.showToast("🛡️ Đã nâng cấp giải đấu lên chuẩn Sharded v2 thành công!");
    } catch (err) {
      this.showToast(`Lỗi nâng cấp Sharded v2: ${err?.message || "Kiểm tra quyền Admin!"}`);
    }
  },

  async copyRtdbRules() {
    const rtdbPath = String(window.FIREBASE_TOURNAMENT_PATH || "dragon_livescore_tournament").trim();
    const isAdminOrClause =
      `root.child('${rtdbPath}/system_admins/' + auth.uid).exists() || ` +
      `(root.child('${rtdbPath}/caddie_sessions/' + $slug + '/' + auth.uid + '/role').val() === 'admin' && ` +
      `root.child('${rtdbPath}/caddie_sessions/' + $slug + '/' + auth.uid + '/pinHash').isString() && ` +
      `root.child('${rtdbPath}/pin_claims/' + $slug + '/' + root.child('${rtdbPath}/caddie_sessions/' + $slug + '/' + auth.uid + '/pinHash').val() + '/role').val() === 'admin')`;
    const isAdminExpr = `auth != null && (${isAdminOrClause})`;

    const buildCaddieScope = (entityType, idVar) =>
      `root.child('${rtdbPath}/caddie_sessions/' + $slug + '/' + auth.uid + '/role').val() === 'caddie' && ` +
      `root.child('${rtdbPath}/caddie_sessions/' + $slug + '/' + auth.uid + '/entityType').val() === '${entityType}' && ` +
      `root.child('${rtdbPath}/caddie_sessions/' + $slug + '/' + auth.uid + '/entityId').val() === ${idVar} && ` +
      `root.child('${rtdbPath}/caddie_sessions/' + $slug + '/' + auth.uid + '/pinHash').isString() && ` +
      `root.child('${rtdbPath}/pin_claims/' + $slug + '/' + root.child('${rtdbPath}/caddie_sessions/' + $slug + '/' + auth.uid + '/pinHash').val() + '/entityId').val() === ${idVar}`;

    const buildCaddieAuth = (entityType, idVar) => `auth != null && ${buildCaddieScope(entityType, idVar)}`;

    const statusNotLockedExpr =
      `root.child('${rtdbPath}/tournaments/' + $slug + '/settings/resultStatus').val() !== 'OFFICIAL' && ` +
      `root.child('${rtdbPath}/tournaments/' + $slug + '/settings/resultStatus').val() !== 'ARCHIVED' && ` +
      `root.child('${rtdbPath}/tournaments/' + $slug + '/settings/resultStatus').val() !== 'DRAFT'`;

    const entityTimeOpenExpr =
      `data.parent().child('locked').val() !== true && (` +
      `data.parent().child('adminUnlockedOverride').val() === true || (` +
      `root.child('${rtdbPath}/tournaments/' + $slug + '/settings/scoringLocked').val() !== true && (` +
      `!data.parent().child('finishedAt').exists() || ` +
      `root.child('${rtdbPath}/tournaments/' + $slug + '/settings/autoLockEnabled').val() === false || ` +
      `now <= data.parent().child('finishedAt').val() + ((root.child('${rtdbPath}/tournaments/' + $slug + '/settings/autoLockDelaySeconds').isNumber() ? root.child('${rtdbPath}/tournaments/' + $slug + '/settings/autoLockDelaySeconds').val() : 60) * 1000) + 5000)))`;

    const buildCaddieWriteOpen = (entityType, idVar) =>
      `auth != null && ${statusNotLockedExpr} && ${buildCaddieScope(entityType, idVar)} && ${entityTimeOpenExpr}`;

    const flAuth = buildCaddieAuth("flight", "$flightId");
    const mchAuth = buildCaddieAuth("match", "$matchId");
    const flOpen = buildCaddieWriteOpen("flight", "$flightId");
    const mchOpen = buildCaddieWriteOpen("match", "$matchId");

    const rulesObj = {
      rules: {
        [rtdbPath]: {
          system_admins: {
            ".read": "auth != null",
            ".write": `auth != null && auth.token.firebase.sign_in_provider === 'password' && (!data.exists() || root.child('${rtdbPath}/system_admins/' + auth.uid).exists())`
          },
          system_config: {
            tournaments_index: {
              ".read": true,
              ".write": `auth != null && root.child('${rtdbPath}/system_admins/' + auth.uid).exists()`
            },
            admin: { ".read": false, ".write": false }
          },
          control: {
            "$slug": {
              ".read": "auth != null",
              ".write": isAdminExpr
            }
          },
          presence: {
            "$slug": {
              ".read": isAdminExpr,
              "$sessionId": {
                ".write": `auth != null && (newData.exists() ? (newData.child('uid').val() === auth.uid && (!data.exists() || data.child('uid').val() === auth.uid)) : (data.child('uid').val() === auth.uid || root.child('${rtdbPath}/system_admins/' + auth.uid).exists()))`
              }
            }
          },
          private_pins: {
            "$slug": {
              ".read": isAdminExpr,
              ".write": isAdminExpr
            }
          },
          private_matches: {
            "$slug": {
              ".read": isAdminExpr,
              ".write": isAdminExpr
            }
          },
          pin_claims: {
            "$slug": {
              ".write": isAdminExpr,
              "$pinHash": { ".read": "auth != null" }
            }
          },
          caddie_sessions: {
            "$slug": {
              "$uid": {
                ".read": `auth != null && (auth.uid === $uid || root.child('${rtdbPath}/system_admins/' + auth.uid).exists())`,
                ".write":
                  `auth != null && auth.uid === $uid && (!newData.exists() || (` +
                  `newData.child('pinHash').isString() && newData.child('pinHash').val().matches(/^[a-f0-9]{64}$/) && ` +
                  `root.child('${rtdbPath}/pin_claims/' + $slug + '/' + newData.child('pinHash').val()).exists() && ` +
                  `root.child('${rtdbPath}/pin_claims/' + $slug + '/' + newData.child('pinHash').val() + '/role').val() === newData.child('role').val() && ` +
                  `root.child('${rtdbPath}/pin_claims/' + $slug + '/' + newData.child('pinHash').val() + '/entityType').val() === newData.child('entityType').val() && ` +
                  `root.child('${rtdbPath}/pin_claims/' + $slug + '/' + newData.child('pinHash').val() + '/entityId').val() === newData.child('entityId').val()))`
              }
            }
          },
          tournament_backups: {
            "$slug": {
              ".indexOn": ["createdAt"],
              ".read": isAdminExpr,
              ".write": isAdminExpr
            }
          },
          audit_logs: {
            "$slug": {
              ".indexOn": ["clientTimestamp", "entityId"],
              ".read": isAdminExpr,
              "$eventId": {
                ".write":
                  `auth != null && !data.exists() && newData.exists() && ` +
                  `newData.child('eventId').isString() && newData.child('actorUid').val() === auth.uid && ` +
                  `(${isAdminOrClause} || (root.child('${rtdbPath}/caddie_sessions/' + $slug + '/' + auth.uid + '/role').val() === 'caddie' && root.child('${rtdbPath}/caddie_sessions/' + $slug + '/' + auth.uid + '/pinHash').isString() && root.child('${rtdbPath}/pin_claims/' + $slug + '/' + root.child('${rtdbPath}/caddie_sessions/' + $slug + '/' + auth.uid + '/pinHash').val() + '/entityId').val() === root.child('${rtdbPath}/caddie_sessions/' + $slug + '/' + auth.uid + '/entityId').val() && newData.child('role').val() === 'caddie' && newData.child('entityType').val() === root.child('${rtdbPath}/caddie_sessions/' + $slug + '/' + auth.uid + '/entityType').val() && newData.child('entityId').val() === root.child('${rtdbPath}/caddie_sessions/' + $slug + '/' + auth.uid + '/entityId').val()))`,
                ".validate":
                  "newData.child('eventId').isString() && newData.child('eventId').val().length <= 120 && (!newData.child('reason').exists() || (newData.child('reason').isString() && newData.child('reason').val().length <= 500))"
              }
            }
          },
          tournaments: {
            ".read": `auth != null && root.child('${rtdbPath}/system_admins/' + auth.uid).exists()`,
            "$slug": {
              ".read": true,
              ".write": isAdminExpr,
              flights: {
                "$flightId": {
                  scores: {
                    ".write": flOpen,
                    "$playerId": {
                      "$holeKey": {
                        ".validate": "newData.isNumber() && newData.val() >= 1 && newData.val() <= 25 && newData.val() % 1 === 0 && $holeKey.matches(/^([1-9]|1[0-9]|2[0-7])$/)"
                      }
                    }
                  },
                  startHole: {
                    ".write": flOpen,
                    ".validate": "newData.isNumber() && newData.val() >= 1 && newData.val() <= 27 && newData.val() % 1 === 0"
                  },
                  startHoleExplicit: { ".write": flOpen },
                  finishedAt: {
                    ".write": `${flOpen} && (!newData.exists() || (!data.exists() && newData.isNumber() && newData.val() <= now + 15000 && newData.val() >= now - 60000))`
                  },
                  locked: { ".write": `${flAuth} && newData.val() === true` },
                  adminUnlockedOverride: { ".write": `${flAuth} && newData.val() === false` },
                  updatedAt: { ".write": flAuth }
                }
              },
              matches: {
                "$matchId": {
                  holes: {
                    ".write": mchOpen,
                    "$holeKey": {
                      ".validate": "$holeKey.matches(/^([1-9]|1[0-9]|2[0-7])$/) && newData.isString() && (newData.val() === 'TIGER' || newData.val() === 'LION' || newData.val() === 'TIED' || newData.val() === 'A' || newData.val() === 'B' || newData.val() === 'H' || newData.val() === 'AS')"
                    }
                  },
                  startHole: {
                    ".write": mchOpen,
                    ".validate": "newData.isNumber() && newData.val() >= 1 && newData.val() <= 27 && newData.val() % 1 === 0"
                  },
                  startHoleExplicit: { ".write": mchOpen },
                  finishedAt: {
                    ".write": `${mchOpen} && (!newData.exists() || (!data.exists() && newData.isNumber() && newData.val() <= now + 15000 && newData.val() >= now - 60000))`
                  },
                  locked: { ".write": `${mchAuth} && newData.val() === true` },
                  adminUnlockedOverride: { ".write": `${mchAuth} && newData.val() === false` },
                  updatedAt: { ".write": mchAuth }
                }
              }
            }
          }
        }
      }
    };
    const rules = JSON.stringify(rulesObj, null, 2);
    try {
      await navigator.clipboard.writeText(rules);
      this.showToast("📋 Đã copy Rules Realtime Database chuẩn bảo mật (kèm auto-lock giờ máy chủ)!");
    } catch (e) {
      await promptAction(this, {
        title: "Copy Rules Realtime Database",
        message: "Nhấn giữ hoặc Ctrl+C để sao chép nội dung Rules:",
        defaultValue: rules,
        readOnly: true,
        selectAll: true,
        multiline: true,
        cancelText: null,
        confirmText: "Đóng",
        icon: "📋"
      });
    }
  },

  _clearPeriodicBackupTimer() {
    appScheduler.cancel("backup:periodic");
    this._periodicBackupTimer = null;
  },

  // --- Backups & Snapshots ---
  formatTimestampVN(ts) {
    const d = new Date(ts || Date.now());
    const pad = (n) => String(n).padStart(2, "0");
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())} • ${pad(d.getDate())}/${pad(d.getMonth() + 1)}`;
  },

  loadLocalSnapshots() {
    try {
      const raw = localStorage.getItem(DataService.getSnapshotsStorageKey());
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      return [];
    }
  },

  saveLocalSnapshots(list) {
    try {
      localStorage.setItem(DataService.getSnapshotsStorageKey(), JSON.stringify(list.slice(0, MAX_LOCAL_SNAPSHOTS)));
    } catch (e) {}
  },

  captureSnapshot(label, isAuto = false, opts = {}) {
    if (!this.state.tournament) return null;
    const syncServer = opts?.syncServer !== false;
    const cleanData = DataService.normalizeTournament(this.state.tournament);
    const compactData =
      typeof DataService.stripInlineBase64Logos === "function"
        ? DataService.stripInlineBase64Logos(cleanData)
        : cleanData;
    const summary = DataService.buildSummaryForBackup(cleanData);
    const snapshot = {
      id: "snap_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
      createdAt: Date.now(),
      label: String(label || "Bản lưu thủ công").trim(),
      isAuto: Boolean(isAuto),
      summary,
      data: compactData
    };

    const existing = this.loadLocalSnapshots();
    existing.unshift(snapshot);
    this.saveLocalSnapshots(existing);
    getAdminUI()?.renderSnapshotsList(this);

    if (syncServer && this.state.adminUnlocked && DataService.mode === "firebase" && summary.totalHolesScored > 0 && isAuto) {
      DataService.saveServerBackup(cleanData, label, true).catch(() => {});
    }
    return snapshot;
  },

  _computeScoresHash(tournament) {
    if (isStrokePlayFormat(tournament?.settings?.formatType)) {
      return (tournament?.flights || [])
        .map((fl) => JSON.stringify(fl.scores || {}))
        .join("|");
    }
    return (tournament?.matches || [])
      .map((m) => JSON.stringify(m.holes || {}))
      .join("|");
  },

  _readLastServerBackupMeta() {
    const backupMetaKey = DataService.getLastServerBackupMetaKey();
    let lastMeta = { at: 0, sig: "" };
    try {
      const raw = localStorage.getItem(backupMetaKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") lastMeta = parsed;
      }
    } catch (e) {}
    return lastMeta;
  },

  maybeSchedulePeriodicServerBackup(tournament) {
    if (!this.state.adminUnlocked || !tournament) {
      this._clearPeriodicBackupTimer();
      return;
    }

    // CHỈ tự động sao lưu định kỳ mỗi 15 phút (lưu cục bộ trên máy Admin, 0 tốn lưu lượng Firebase) khi giải đang LIVE
    const status = String(tournament?.settings?.resultStatus || "LIVE").trim().toUpperCase();
    if (status !== "LIVE") {
      this._clearPeriodicBackupTimer();
      return;
    }

    if (this._periodicBackupTimer || this._periodicBackupRunning) return;

    const lastMeta = this._readLastServerBackupMeta();
    const elapsed = Date.now() - (Number(lastMeta.at) || 0);
    const hasScores = DataService.countScoredEntries(tournament) > 0;
    const currentSig = this._computeScoresHash(tournament);
    const hasChanged = Boolean(hasScores && currentSig && currentSig !== lastMeta.sig);

    // Nếu đã đủ 15p và có điểm mới -> debounce nhẹ 1.2s rồi lưu; ngược lại hẹn đúng thời gian còn lại tới mốc 15p
    const delayMs =
      elapsed >= SERVER_BACKUP_INTERVAL_MS && hasChanged
        ? 1200
        : Math.max(1200, SERVER_BACKUP_INTERVAL_MS - Math.max(0, elapsed));

    this._periodicBackupTimer = appScheduler.scheduleTimeout(
      "backup:periodic",
      () => {
        this._periodicBackupTimer = null;
        const latest = this.state.tournament;
        if (!this.state.adminUnlocked || !latest) return;
        const latestStatus = String(latest?.settings?.resultStatus || "LIVE").trim().toUpperCase();
        if (latestStatus !== "LIVE") return;

        const freshMeta = this._readLastServerBackupMeta();
        const freshElapsed = Date.now() - (Number(freshMeta.at) || 0);
        const latestSig = this._computeScoresHash(latest);
        const latestHasScores = DataService.countScoredEntries(latest) > 0;

        if (freshElapsed >= SERVER_BACKUP_INTERVAL_MS && latestHasScores && latestSig && latestSig !== freshMeta.sig) {
          this._periodicBackupRunning = true;
          try {
            const created = this.captureSnapshot(
              `Tự động lưu định kỳ (${this.formatTimestampVN(Date.now())})`,
              true,
              { syncServer: false }
            );
            if (created) {
              try {
                localStorage.setItem(
                  DataService.getLastServerBackupMetaKey(),
                  JSON.stringify({ at: Date.now(), sig: latestSig })
                );
              } catch (_) {}
            }
          } catch (e) {
          } finally {
            this._periodicBackupRunning = false;
          }
        }

        // Tiếp tục duy trì chu kỳ 15 phút tiếp theo chừng nào giải vẫn đang LIVE
        if (this.state.adminUnlocked && this.state.tournament) {
          this.maybeSchedulePeriodicServerBackup(this.state.tournament);
        }
      },
      delayMs,
      { group: "backup" }
    );
  },

  async saveManualServerBackup() {
    if (!this.state.tournament) return;
    if (DataService.mode !== "firebase") {
      this.showToast("Đang chạy Local Mode (chưa kết nối Firebase).");
      return;
    }
    const defaultName = `Lưu Server lúc ${this.formatTimestampVN(Date.now())}`;
    const label = await promptAction(this, {
      title: "Lưu bản sao lưu Server",
      message: "Đặt tên bản lưu trên Server:",
      defaultValue: defaultName,
      confirmText: "Lưu Server",
      icon: "☁️"
    });
    if (label === null) return;
    try {
      const created = await DataService.saveServerBackup(this.state.tournament, label.trim() || defaultName, false);
      if (created) {
        this.state.serverBackups = [created, ...(this.state.serverBackups || [])].slice(0, 10);
        this.state.serverBackupsLoadedOnce = true;
        getAdminUI()?.renderServerBackupsList(this);
      }
      this.showToast("☁️ Đã lưu bản sao lưu lên Server!");
    } catch (e) {
      this.showToast("Lỗi lưu lên Server!");
    }
  },

  async refreshServerBackups(silent = false) {
    const listEl = document.getElementById("admin-server-backups-list");
    if (!silent && listEl) {
      listEl.innerHTML = `<div class="text-center py-3 text-xs text-slate-500">Đang tải danh sách từ Server...</div>`;
    }
    try {
      const list = await DataService.listServerBackups(10);
      this.state.serverBackups = list;
      this.state.serverBackupsLoadedOnce = true;
      getAdminUI()?.renderServerBackupsList(this);
      if (!silent) this.showToast(`Đã tải ${list.length} bản lưu Server!`);
    } catch (e) {
      if (listEl) listEl.innerHTML = `<div class="text-center py-3 text-xs text-rose-600">Không tải được danh sách Server.</div>`;
    }
  },

  async restoreFromServerBackup(backupId) {
    const item = (this.state.serverBackups || []).find((b) => b.id === backupId);
    if (!item || !item.tournament) return;
    if (
      !(await confirmAction(this, {
        title: "Khôi phục từ Server",
        message: `Khôi phục giải đấu từ bản lưu Server:\n"${item.label}"?`,
        confirmText: "Khôi phục",
        tone: "amber",
        icon: "☁️"
      }))
    )
      return;
    this.captureSnapshot(`Tự lưu trước khi khôi phục bản Server "${item.label}"`, true);
    const mergedWithLogos =
      typeof DataService.mergePreservedLogos === "function"
        ? DataService.mergePreservedLogos(item.tournament, this.state.tournament)
        : item.tournament;
    const normalized = DataService.normalizeTournament(mergedWithLogos);
    await DataService.setFullTournament(normalized);
    getAdminUI()?.initSetupDraftFromCurrent(this);
    if (isStrokePlayFormat(normalized.settings?.formatType)) getAdminUI()?.initStrokeFlightDraft(this, null);
    else this.resetMatchForm();
    getAdminUI()?.renderAll(this);
    this.showToast("✅ Đã khôi phục thành công từ Server!");
  },

  exportServerBackup(backupId) {
    const item = (this.state.serverBackups || []).find((b) => b.id === backupId);
    if (!item || !item.tournament) return;
    const hydrated =
      typeof DataService.mergePreservedLogos === "function"
        ? DataService.mergePreservedLogos(item.tournament, this.state.tournament)
        : item.tournament;
    this._downloadBackupJson(hydrated, item.label || "Server Backup");
  },

  async saveManualSnapshot() {
    if (!this.state.tournament) return;
    const defaultName = `Mốc lưu lúc ${this.formatTimestampVN(Date.now())}`;
    const label = await promptAction(this, {
      title: "Lưu mốc khôi phục",
      message: "Đặt tên mốc sao lưu trên trình duyệt:",
      defaultValue: defaultName,
      confirmText: "Lưu mốc",
      icon: "📌"
    });
    if (label === null) return;
    this.captureSnapshot(label.trim() || defaultName, false);
    this.showToast("📌 Đã lưu mốc khôi phục trên máy này!");
  },

  _downloadBackupJson(tournamentData, note) {
    const normalized = DataService.normalizeTournament(tournamentData);
    const payload = {
      backupVersion: 2,
      app: "Universal Golf Live Score Framework",
      exportedAt: new Date().toISOString(),
      exportedAtText: this.formatTimestampVN(Date.now()),
      note,
      summary: DataService.buildSummaryForBackup(normalized),
      tournament: DataService._buildTournamentBackupDocument(normalized)
    };
    const d = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    const fileName = `Golf_Backup_${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}.json`;
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    this.showToast(`📥 Đã tải file backup: ${fileName}`);
  },

  exportTournamentBackup(snapshotId = null) {
    if (snapshotId) {
      const snap = this.loadLocalSnapshots().find((s) => s.id === snapshotId);
      if (snap) this._downloadBackupJson(snap.data, snap.label);
      return;
    }
    if (this.state.tournament) {
      this._downloadBackupJson(this.state.tournament, "Sao lưu trực tiếp");
    }
  },

  handleBackupFileUpload(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) {
      this.state.pendingBackupRestore = {
        fileName: file.name,
        valid: false,
        error: "File backup vượt quá giới hạn 10 MB."
      };
      event.target.value = "";
      getAdminUI()?.renderBackupRestorePreview(this);
      return;
    }
    const isPlainObj = (v) => Boolean(v && typeof v === "object" && !Array.isArray(v));
    const reader = new FileReader();
    reader.onerror = () => {
      this.state.pendingBackupRestore = {
        fileName: file.name,
        valid: false,
        error: "Không đọc được file backup. Vui lòng thử lại."
      };
      event.target.value = "";
      getAdminUI()?.renderBackupRestorePreview(this);
    };
    reader.onload = (e) => {
      try {
        const parsed = JSON.parse(e.target.result);
        if (!isPlainObj(parsed)) {
          throw new Error("Cấu trúc JSON gốc không hợp lệ.");
        }
        const rawT = parsed.tournament !== undefined ? parsed.tournament : parsed;
        if (!isPlainObj(rawT)) {
          throw new Error("Dữ liệu giải đấu trong file backup không hợp lệ.");
        }
        if (rawT.settings !== undefined && !isPlainObj(rawT.settings)) {
          throw new Error("Trường `settings` trong file backup bị hỏng.");
        }
        if (
          rawT.flights !== undefined &&
          !Array.isArray(rawT.flights) &&
          !isPlainObj(rawT.flights)
        ) {
          throw new Error("Trường `flights` trong file backup không hợp lệ.");
        }
        if (
          rawT.matches !== undefined &&
          !Array.isArray(rawT.matches) &&
          !isPlainObj(rawT.matches)
        ) {
          throw new Error("Trường `matches` trong file backup không hợp lệ.");
        }
        if (!rawT.settings && !rawT.matches && !rawT.flights) {
          throw new Error("File không chứa dữ liệu giải đấu hợp lệ.");
        }
        const normalized = DataService.normalizeTournament(rawT);
        this.state.pendingBackupRestore = {
          fileName: file.name,
          valid: true,
          summary: DataService.buildSummaryForBackup(normalized),
          tournament: normalized
        };
      } catch (err) {
        this.state.pendingBackupRestore = {
          fileName: file.name,
          valid: false,
          error: `Lỗi đọc file JSON: ${err.message}`
        };
      }
      event.target.value = "";
      getAdminUI()?.renderBackupRestorePreview(this);
    };
    reader.readAsText(file, "utf-8");
  },

  cancelBackupRestore() {
    this.state.pendingBackupRestore = null;
    getAdminUI()?.renderBackupRestorePreview(this);
  },

  async applyBackupRestore(mode) {
    if (!this.state.adminUnlocked && !this.state.systemAdminLoggedIn) {
      this.showToast("Vui lòng mở khóa quyền Quản trị trước khi khôi phục dữ liệu.");
      return;
    }
    const pending = this.state.pendingBackupRestore;
    if (!pending || !pending.valid) return;
    if (
      !(await confirmAction(this, {
        title: mode === "scores" ? "Khôi phục điểm các hố" : "Khôi phục toàn bộ giải đấu",
        message: mode === "scores" ? "Chỉ khôi phục ĐIỂM CÁC HỐ từ file backup?" : "Khôi phục TOÀN BỘ giải đấu từ file backup?",
        confirmText: "Khôi phục",
        tone: "amber",
        icon: "♻️"
      }))
    )
      return;

    try {
      this.captureSnapshot(`Tự lưu trước khi nạp backup ${pending.fileName}`, true);
      if (mode === "scores") {
        const count = await DataService.restoreScoresOnlyFromBackup(pending.tournament);
        this.showToast(`✅ Đã khôi phục điểm cho ${count} nhóm/trận!`);
      } else {
        await DataService.setFullTournament(pending.tournament);
        getAdminUI()?.initSetupDraftFromCurrent(this);
        if (isStrokePlayFormat(pending.tournament.settings?.formatType)) getAdminUI()?.initStrokeFlightDraft(this, null);
        else this.resetMatchForm();
        this.showToast("✅ Đã khôi phục toàn bộ giải đấu!");
      }
      this.state.pendingBackupRestore = null;
      getAdminUI()?.renderAll(this);
    } catch (err) {
      log.logError(err, { details: { action: "applyBackupRestore", mode } });
      this.showToast(`⚠️ Khôi phục thất bại: ${err?.userMessage || err?.message || "Lỗi kết nối máy chủ."}`);
    }
  },

  async restoreFromSnapshot(snapshotId) {
    if (!this.state.adminUnlocked && !this.state.systemAdminLoggedIn) {
      this.showToast("Vui lòng mở khóa quyền Quản trị trước khi khôi phục dữ liệu.");
      return;
    }
    const snap = this.loadLocalSnapshots().find((s) => s.id === snapshotId);
    if (!snap) return;
    if (
      !(await confirmAction(this, {
        title: "Khôi phục mốc sao lưu",
        message: `Khôi phục về mốc "${snap.label}"?`,
        confirmText: "Khôi phục",
        tone: "amber",
        icon: "📌"
      }))
    )
      return;
    try {
      this.captureSnapshot(`Tự lưu trước khi quay lui về "${snap.label}"`, true);
      const hydrated =
        typeof DataService.mergePreservedLogos === "function"
          ? DataService.mergePreservedLogos(snap.data, this.state.tournament)
          : snap.data;
      await DataService.setFullTournament(hydrated);
      getAdminUI()?.initSetupDraftFromCurrent(this);
      if (isStrokePlayFormat(hydrated?.settings?.formatType)) getAdminUI()?.initStrokeFlightDraft(this, null);
      else this.resetMatchForm();
      getAdminUI()?.renderAll(this);
      this.showToast(`✅ Đã khôi phục về mốc "${snap.label}"!`);
    } catch (err) {
      log.logError(err, { details: { action: "restoreFromSnapshot", snapshotId } });
      this.showToast(`⚠️ Khôi phục thất bại: ${err?.userMessage || err?.message || "Lỗi kết nối máy chủ."}`);
    }
  },

  deleteLocalSnapshot(snapshotId) {
    this.saveLocalSnapshots(this.loadLocalSnapshots().filter((s) => s.id !== snapshotId));
    getAdminUI()?.renderSnapshotsList(this);
  },

  // ==========================================================================
  // 7. CÔNG CỤ BTC (COPY ZALO PIN, GIẢ LẬP ĐIỂM TEST, RESET, MẪU ICT)
  // ==========================================================================
  async copyPinSummary() {
    if (!this.state.tournament || !this.state.evaluation) return;
    const { settings } = this.state.tournament;
    const isStroke = isStrokePlayFormat(settings.formatType);
    const baseUrl = this.state.currentSlug
      ? `${window.location.origin}/${encodeURIComponent(this.state.currentSlug)}`
      : window.location.origin + window.location.pathname;
    const hasHttp = window.location.protocol.startsWith("http");

    const lines = [
      `⛳ ${settings.name}`,
      `📍 ${settings.subtitle}`,
      `📋 BẢNG MÃ PIN CADDIE (NỘI BỘ BTC)`,
      hasHttp ? `🔗 Link Live Leaderboard: ${baseUrl}` : "",
      `--------------------------------`
    ].filter(Boolean);

    if (isStroke) {
      this.state.evaluation.evaluatedFlights.forEach((fl) => {
        const gNames = fl.players.map((p) => `${p.name} (HDC ${p.inputHdc})`).join(", ");
        const link = hasHttp ? `\n   Link nhập thẳng: ${baseUrl}?pin=${encodeURIComponent(fl.pin)}` : "";
        lines.push(`• ${fl.flightName} | Sân ${fl.courseCombo} • XP Hố ${fl.stats.startHole} | Mã PIN: ${fl.pin}\n   Golfer: ${gNames}${link}`);
      });
    } else {
      this.state.evaluation.evaluatedMatches.forEach((m) => {
        const aStr = m.teamAPlayers.map((p) => `${p.name} (${p.hdc})`).join(" & ");
        const bStr = m.teamBPlayers.map((p) => `${p.name} (${p.hdc})`).join(" & ");
        const link = hasHttp ? ` | Link: ${baseUrl}?pin=${encodeURIComponent(m.pin)}` : "";
        lines.push(`${m.matchCode} (${m.format}•N${m.day}•Sân ${m.stats.courseCombo}•XP H${m.stats.startHole}) | Mã PIN: ${m.pin}\n   ${aStr} vs ${bStr}${link}`);
      });
    }

    const text = lines.join("\n");
    try {
      await navigator.clipboard.writeText(text);
      this.showToast("📋 Đã copy bảng Mã PIN Caddie! Sẵn sàng gửi Zalo.");
    } catch (e) {
      await promptAction(this, {
        title: "Copy bảng Mã PIN Caddie",
        message: "Nhấn giữ hoặc Ctrl+C để sao chép bảng Mã PIN:",
        defaultValue: text,
        readOnly: true,
        selectAll: true,
        multiline: true,
        cancelText: null,
        confirmText: "Đóng",
        icon: "📋"
      });
    }
  },

  async loadSimulatedScores() {
    if (!this.state.tournament) return;
    const isStroke = isStrokePlayFormat(this.state.tournament.settings.formatType);
    if (
      !(await confirmAction(this, {
        title: "Nạp điểm giả lập",
        message: "Điền dữ liệu điểm giả lập để kiểm tra Live Leaderboard, Giải thưởng & TV Mode? (Tự động sao lưu trước khi điền)",
        confirmText: "Điền điểm giả lập",
        tone: "amber",
        icon: "🧪"
      }))
    )
      return;

    this.captureSnapshot("Tự lưu trước khi chạy điểm giả lập", true);

    if (isStroke) {
      const settings = this.state.tournament.settings;
      const activeCombos = normalizeActiveCourseCombos(settings.activeCourseCombos, settings.courseCombo);
      let flights = JSON.parse(JSON.stringify(this.state.tournament.flights || []));

      // Nếu giải mới tinh chưa có Flight nào -> tạo luôn 3 Flight mẫu (12 Golfer, có cả Golfer trống HDC tính System 36) trải đều theo các cụm sân đang bật!
      if (flights.length === 0) {
        const sampleNames = [
          ["Nguyễn Quốc Anh", 8], ["Trần Minh Đức", 11], ["Lê Hoàng Việt", 14], ["Phạm Gia Bảo", AUTO_SYS36_HDC_SENTINEL],
          ["Vũ Thành Trung", 17], ["Đặng Tuấn Kiệt", 19], ["Hoàng Xuân Bách", 22], ["Bùi Quang Huy", 24],
          ["Ngô Thanh Tùng", 26], ["Đỗ Minh Khôi", 28], ["Lý Thu Trang", 20], ["Phan Hải Đăng", AUTO_SYS36_HDC_SENTINEL]
        ];
        for (let f = 0; f < 3; f++) {
          const comboId = activeCombos[f % activeCombos.length];
          const flCourse = getCourseData(comboId);
          const slice = sampleNames.slice(f * 4, f * 4 + 4);
          flights.push({
            id: `fl_0${f + 1}`,
            order: f + 1,
            day: 1,
            flightNumber: f + 1,
            flightName: `Flight 0${f + 1}`,
            pin: String(101 + f),
            teeTime: `06:${30 + f * 8}`,
            courseCombo: flCourse.id,
            startHole: flCourse.holeNumbers[(f * 3) % 18] || flCourse.defaultStartHole,
            startHoleExplicit: f > 0,
            players: slice.map(([n, h], idx) => ({
              id: `p_${f + 1}_${idx + 1}`,
              name: n,
              vga: h === AUTO_SYS36_HDC_SENTINEL ? "" : `VGA${10000 + f * 100 + idx}`,
              hdc: h,
              divisionId: ""
            })),
            scores: {}
          });
        }
      }

      // Điền điểm giả lập theo ĐÚNG danh sách 18 số hố của cụm sân từng Flight (AB, BC hoặc CA)
      flights.forEach((fl, fIdx) => {
        const flCourse = getCourseData(fl.courseCombo || settings.courseCombo);
        const holesToPlay = fIdx < Math.max(2, flights.length - 1) ? 18 : 12;
        const order = flCourse.holeNumbers;
        fl.scores = {};
        fl.players.forEach((p, pIdx) => {
          fl.scores[p.id] = {};
          const effectiveSimHdc = isAutoSys36Hdc(p.hdc, p.useSystem36) ? 18 : Number(p.hdc) || 16;
          const avgOverPerHole = effectiveSimHdc / 18;
          for (let i = 0; i < holesToPlay; i++) {
            const hNum = order[i];
            const par = flCourse.holeMap.get(hNum).par;
            const wave = ((i * 3 + pIdx * 5 + fIdx * 2) % 5) - 1; // -1 (Birdie) .. +3
            const delta = Math.max(-1, Math.round(avgOverPerHole * 0.85 + wave * 0.55));
            fl.scores[p.id][String(hNum)] = Math.max(2, par + delta);
          }
        });
      });

      await DataService.setFullTournament({ ...this.state.tournament, flights });
      if (!this.state.flightFormDraft?.editId) {
        getAdminUI()?.initStrokeFlightDraft(this, null);
        if (this.state.view === "admin") getAdminUI()?.renderStrokeFlightForm(this);
      }
      this.showToast("🧪 Đã nạp điểm giả lập Đấu Gậy! Mở Leaderboard / TV Mode để kiểm tra.");
      return;
    }

    // Match Play simulation
    const matches = this.state.tournament.matches.map((m, idx) => {
      if (idx > 5) return m;
      const course = MatchPlayEngine.getCourseForDay(m.day, this.state.tournament.settings, m);
      const count = idx < 3 ? 16 : 10;
      const holes = {};
      const pattern = ["TIGER", "TIED", "LION", "TIGER", "TIED"];
      for (let i = 0; i < count; i++) {
        holes[String(course.holeNumbers[i])] = pattern[(i + idx) % pattern.length];
      }
      return { ...m, holes };
    });
    await DataService.setFullTournament({ ...this.state.tournament, matches });
    this.showToast("🧪 Đã nạp điểm giả lập Đối Kháng!");
  },

  async resetScoresOnly() {
    if (!this.state.tournament) return;
    const scored = DataService.countScoredEntries(this.state.tournament);
    if (
      !(await confirmAction(this, {
        title: "Reset toàn bộ điểm về 0",
        message: "⚠️ Xóa toàn bộ điểm các hố về 0 (giữ nguyên Golfer/Cặp đấu & PIN)?",
        confirmText: "Tiếp tục",
        tone: "rose",
        icon: "⚠️"
      }))
    )
      return;
    if (scored > 0) {
      const typed = await promptAction(this, {
        title: "Xác nhận reset điểm",
        message: `Đang có ${scored} lượt điểm! Gõ đúng chữ XOA để xác nhận reset về 0:`,
        placeholder: "XOA",
        confirmText: "Reset về 0",
        tone: "rose",
        icon: "⚠️"
      });
      if (String(typed || "").trim().toUpperCase() !== "XOA") {
        this.showToast("Đã hủy thao tác Reset!");
        return;
      }
    }
    this.captureSnapshot("Tự lưu trước khi Reset điểm về 0", true);
    await DataService.resetAllScores();
    this.showToast("✅ Đã reset toàn bộ điểm về 0!");
  },

  async restoreOfficialTournament() {
    const scored = DataService.countScoredEntries(this.state.tournament);
    if (
      !(await confirmAction(this, {
        title: "Khôi phục dữ liệu mẫu ICT 2026",
        message: "Khôi phục dữ liệu mẫu giải Đối kháng ICT Team Cup 2026 (điểm về 0)?",
        confirmText: "Tiếp tục",
        tone: "amber",
        icon: "🔄"
      }))
    )
      return;
    if (scored > 0) {
      const typed = await promptAction(this, {
        title: "Xác nhận ghi đè dữ liệu",
        message: `Đang có ${scored} lượt điểm! Gõ XOA để xác nhận:`,
        placeholder: "XOA",
        confirmText: "Xác nhận ghi đè",
        tone: "rose",
        icon: "⚠️"
      });
      if (String(typed || "").trim().toUpperCase() !== "XOA") return;
    }
    this.captureSnapshot("Tự lưu trước khi khôi phục giải mẫu ICT 2026", true);
    await DataService.setFullTournament(createOfficialTournament());
    getAdminUI()?.initSetupDraftFromCurrent(this);
    getAdminUI()?.renderAll(this);
    this.showToast("✅ Đã nạp dữ liệu mẫu ICT Team Cup 2026!");
  }
};
