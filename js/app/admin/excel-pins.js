/**
 * ============================================================================
 * ADMIN ACTIONS — EXCEL IMPORT / TEMPLATE & RANDOM PIN GENERATION
 * ============================================================================
 */

import { isStrokePlayFormat } from "../../engines/stroke-play-engine.js";
import { DataService } from "../../services/data-service.js";
import { getAdminUI, loadAdminUI, loadExcelService } from "../helpers.js";
import { confirmAction, alertAction } from "../dialog-helpers.js";
import { ERROR_CODES } from "../../utils/errors.js";
import { createLogger } from "../../utils/logger.js";

const log = createLogger("admin-excel-pins");

export const adminExcelPinsMixin = {
  // ==========================================================================
  // 5. EXCEL MẪU, UPLOAD PREVIEW & RANDOM PIN
  // ==========================================================================
  async downloadDynamicExcelTemplate() {
    if (!this.state.tournament) return;
    this.showToast("⏳ Đang chuẩn bị file Excel mẫu...");
    try {
      const excelSvc = await loadExcelService();
      const fileName = await excelSvc.downloadDynamicTemplate(this.state.tournament);
      this.showToast(`📥 Đã tải file mẫu: ${fileName}`);
    } catch (err) {
      log.logError(err, { code: ERROR_CODES.MODULE_LOAD_FAILED, details: { action: "downloadDynamicExcelTemplate" } });
      this.showToast("⚠️ Không tải được module Excel. Kiểm tra kết nối mạng!");
    }
  },

  async downloadScoreResultsExcel() {
    if (!this.state.tournament) return;
    if (!isStrokePlayFormat(this.state.tournament.settings?.formatType)) {
      this.showToast("⚠️ Tính năng xuất Excel kết quả điểm áp dụng cho giải Đấu Gậy (Stroke Play).");
      return;
    }
    this.showToast("⏳ Đang xuất file Excel kết quả điểm...");
    try {
      const excelSvc = await loadExcelService();
      const fileName = await excelSvc.downloadStrokeScoreSummary(this.state.tournament, this.state.evaluation);
      this.showToast(`📥 Đã tải file kết quả điểm: ${fileName}`);
    } catch (err) {
      log.logError(err, { code: ERROR_CODES.MODULE_LOAD_FAILED, details: { action: "downloadScoreResultsExcel" } });
      this.showToast("⚠️ Không xuất được file Excel kết quả điểm. Kiểm tra kết nối mạng!");
    }
  },

  async exportGolferRosterExcel(options = {}) {
    if (!this.state.tournament || this._exportingRosterExcel) return null;
    const isStroke = isStrokePlayFormat(this.state.tournament.settings?.formatType);
    const hasRosterData = isStroke
      ? (this.state.tournament.flights || []).some((fl) => Array.isArray(fl?.players) && fl.players.length > 0)
      : (this.state.tournament.matches || []).length > 0;

    if (!hasRosterData) {
      this.showToast("⚠️ Chưa có golfer nào để xuất. Hãy tải file mẫu để điền danh sách.");
      return null;
    }

    let includePins = true;
    if (typeof options?.includePins === "boolean") {
      includePins = options.includePins;
    } else if (typeof document !== "undefined") {
      const hidePinsEl = document.getElementById("opt-export-roster-hide-pins");
      if (hidePinsEl && hidePinsEl.checked) includePins = false;
    }

    const actionButtons =
      typeof document !== "undefined"
        ? Array.from(document.querySelectorAll('[data-action="export-roster-excel"]'))
        : [];
    this._exportingRosterExcel = true;
    actionButtons.forEach((btn) => {
      btn.disabled = true;
      btn.classList.add("opacity-60", "cursor-wait");
    });

    this.showToast("⏳ Đang chuẩn bị file danh sách golfer...");
    try {
      const excelSvc = await loadExcelService();
      const fileName = await excelSvc.downloadRosterExport(this.state.tournament, {
        includePins,
        slug: this.state.currentSlug || ""
      });
      if (!fileName) {
        this.showToast("⚠️ Chưa có golfer nào để xuất. Hãy tải file mẫu để điền danh sách.");
        return null;
      }
      const isCsv = String(fileName).toLowerCase().endsWith(".csv");
      if (isCsv) {
        this.showToast(
          includePins
            ? `📥 Không tải được thư viện Excel (offline) — đã xuất CSV: ${fileName}`
            : `📥 Đã xuất CSV (đã ẩn mã PIN, chỉ để in/gửi — KHÔNG dùng để nạp lại): ${fileName}`
        );
      } else if (!includePins) {
        this.showToast(`📥 Đã tải: ${fileName} (đã ẩn mã PIN — chỉ để in/gửi, KHÔNG dùng để nạp lại)`);
      } else {
        this.showToast(`📥 Đã tải: ${fileName} — sửa xong có thể tải lên lại ở bước 2`);
      }
      return fileName;
    } catch (err) {
      log.logError(err, { code: ERROR_CODES.MODULE_LOAD_FAILED, details: { action: "exportGolferRosterExcel" } });
      this.showToast("⚠️ Không thể xuất file danh sách golfer. Kiểm tra kết nối mạng!");
      return null;
    } finally {
      this._exportingRosterExcel = false;
      actionButtons.forEach((btn) => {
        btn.disabled = false;
        btn.classList.remove("opacity-60", "cursor-wait");
      });
    }
  },

  async handleExcelUpload(event) {
    const input = event.target;
    const file = input.files && input.files[0];
    if (!file || !this.state.tournament) return;
    try {
      const [excelSvc, ui] = await Promise.all([loadExcelService(), loadAdminUI()]);
      const parsed = await excelSvc.readUploadedFile(file, this.state.tournament);
      this.state.pendingExcelImport = parsed;
      input.value = "";
      ui.renderExcelImportPreview(this);
    } catch (err) {
      log.logError(err, { code: ERROR_CODES.MODULE_LOAD_FAILED, details: { action: "handleExcelUpload" } });
      input.value = "";
      this.showToast("⚠️ Lỗi nạp module đọc file Excel. Kiểm tra kết nối mạng!");
    }
  },

  cancelPendingExcelImport() {
    this.state.pendingExcelImport = null;
    getAdminUI()?.renderExcelImportPreview(this);
  },

  async applyPendingExcelImport(mode = "replace") {
    const pending = this.state.pendingExcelImport;
    if (!pending || !pending.valid || !this.state.tournament) return;

    const capturePreImportSnapshot = () => {
      const prevPendingClubs = DataService._pendingFlightClubsMap;
      DataService._pendingFlightClubsMap = null;
      try {
        this.captureSnapshot(`Tự lưu trước khi nạp Excel (${pending.fileName})`, true);
      } finally {
        DataService._pendingFlightClubsMap = prevPendingClubs;
      }
    };

    try {
      if (pending.importKind === "pins_only") {
        capturePreImportSnapshot();
        const pairs = pending.changes.map((c) => ({ id: c.id, pin: String(c.newPin ?? "").trim() }));
        if (pending.isStroke) await DataService.updateFlightPins(pairs);
        else await DataService.updateMatchPins(pairs);
        this.state.pendingExcelImport = null;
        getAdminUI()?.renderExcelImportPreview(this);
        this.showToast(`✅ Đã cập nhật & đồng bộ mã PIN cho ${pairs.length} mục!`);
        return;
      }

      if (pending.importKind === "stroke_roster") {
        const preparedFlights = pending.flights.map(({ previewPlayers, pinAutoGenerated, ...rest }) => ({
          flight: {
            ...rest,
            pin: rest.pin !== undefined && rest.pin !== null ? String(rest.pin).trim().toUpperCase().replace(/\s+/g, "") : ""
          },
          pinAutoGenerated: Boolean(pinAutoGenerated)
        }));
        if (mode === "append") {
          const existingPins = new Map();
          const adminPinNorm = String(this.state.tournament?.settings?.adminPin || "")
            .trim()
            .toUpperCase()
            .replace(/\s+/g, "");
          if (adminPinNorm) {
            existingPins.set(adminPinNorm, "PIN Admin giải");
          }
          (this.state.tournament?.flights || []).forEach((ef) => {
            const ep = String(ef?.pin || "").trim().toUpperCase().replace(/\s+/g, "");
            if (ep) existingPins.set(ep, ef.flightName || ef.id || "Flight đang có");
          });
          const blockedPins = new Set(existingPins.keys());
          for (let i = 0; i < preparedFlights.length; i++) {
            const { flight, pinAutoGenerated } = preparedFlights[i];
            if (!pinAutoGenerated && flight.pin) {
              if (existingPins.has(flight.pin)) {
                const conflictLabel = existingPins.get(flight.pin);
                this.showToast(
                  `⚠️ Mã PIN "${flight.pin}" bị trùng với ${conflictLabel} — vui lòng đổi PIN trước khi nối thêm!`
                );
                return;
              }
              blockedPins.add(flight.pin);
            }
          }

          if (preparedFlights.some((item) => item.pinAutoGenerated)) {
            const excelSvc = await loadExcelService();
            const existingStubs = (this.state.tournament?.flights || []).map((ef) => ({
              pin: String(ef?.pin || "").trim().toUpperCase().replace(/\s+/g, "")
            }));
            const incomingStubs = preparedFlights.map((item) => ({
              pin: item.pinAutoGenerated ? "" : item.flight.pin
            }));
            const combined = [...existingStubs, ...incomingStubs];
            excelSvc.fillSequentialPins(combined, {
              defaultStart: 101,
              usedPins: blockedPins,
              adminPin: adminPinNorm
            });
            preparedFlights.forEach((item, idx) => {
              if (item.pinAutoGenerated) {
                item.flight.pin = incomingStubs[idx].pin;
              }
            });
          }

          capturePreImportSnapshot();
          const startSlug = this.state.currentSlug || "";
          const batchToken = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
          const baseNum = (this.state.tournament?.flights || []).reduce(
            (mx, f) => Math.max(mx, Number(f?.flightNumber) || 0),
            this.state.tournament?.flights?.length || 0
          );
          for (let i = 0; i < preparedFlights.length; i++) {
            if ((this.state.currentSlug || "") !== startSlug || !this.state.tournament) return;
            const srcFlight = preparedFlights[i].flight;
            const fl = {
              ...srcFlight,
              id: `fl_${batchToken}_${i + 1}`,
              flightNumber: baseNum + i + 1,
              order: baseNum + i + 1,
              players: (srcFlight.players || []).map((p, pIdx) => ({
                ...p,
                id: `p_${batchToken}_${i + 1}_${pIdx + 1}`
              }))
            };
            await DataService.upsertFlight(fl);
          }
          this.showToast(`✅ Đã nối thêm ${preparedFlights.length} Flight mới (giữ nguyên điểm nhóm cũ)!`);
        } else {
          capturePreImportSnapshot();
          const cleanFlights = preparedFlights.map((item) => item.flight);
          await DataService.setFullTournament({
            ...this.state.tournament,
            flights: cleanFlights
          });
          this.showToast(`✅ Đã nạp thành công ${cleanFlights.length} Flight (${pending.totalGolfers} Golfer) lên Server!`);
        }
        this.state.pendingExcelImport = null;
        getAdminUI()?.initStrokeFlightDraft(this, null);
        getAdminUI()?.renderAll(this);
        return;
      }

      if (pending.importKind === "match_roster") {
        capturePreImportSnapshot();
        const cleanMatches = (pending.matches || []).map((m) => ({
          ...m,
          pin: m.pin !== undefined && m.pin !== null ? String(m.pin).trim().toUpperCase().replace(/\s+/g, "") : ""
        }));
        await DataService.setFullTournament({
          ...this.state.tournament,
          matches: cleanMatches
        });
        this.state.pendingExcelImport = null;
        this.resetMatchForm();
        getAdminUI()?.renderAll(this);
        this.showToast(`✅ Đã nạp thành công ${pending.totalMatches} trận đấu lên Server!`);
      }
    } catch (err) {
      log.logError(err, { details: { action: "applyPendingExcelImport", importKind: pending.importKind } });
      const msg = err?.message || "Lỗi nạp Excel hoặc đồng bộ bảng mã PIN lên máy chủ!";
      this.showToast(`⚠️ ${msg}`);
      if (err?.code === "PIN_SYNC_FAILED") {
        await alertAction(this, {
          title: "Cảnh báo đồng bộ mã PIN",
          message: msg
        });
      }
    }
  },

  // ==========================================================================
  // 6. UPLOAD DANH SÁCH GOLFER THÔNG MINH (FILE GỐC BTC — NHẬN DIỆN CỘT & Ô MERGE)
  // ==========================================================================
  triggerSmartRosterUpload() {
    if (typeof document === "undefined") return;
    const input = document.getElementById("smart-golfer-roster-upload");
    if (input) input.click();
  },

  handleSmartRosterDragOver(event) {
    event?.preventDefault?.();
    event?.currentTarget?.classList?.add("ring-2", "ring-indigo-300");
  },

  handleSmartRosterDragLeave(event) {
    event?.currentTarget?.classList?.remove("ring-2", "ring-indigo-300");
  },

  handleSmartRosterDrop(event) {
    event?.preventDefault?.();
    event?.currentTarget?.classList?.remove("ring-2", "ring-indigo-300");
    const file = event?.dataTransfer?.files && event.dataTransfer.files[0];
    if (file) {
      this.handleSmartRosterUpload({ target: { files: [file], value: "" } });
    }
  },

  async handleSmartRosterUpload(event) {
    const input = event?.target;
    const file = input?.files && input.files[0];
    if (input) input.value = "";
    if (!file || !this.state.tournament) return;

    const startSlug = this.state.currentSlug || "";
    const uploadSeq = (this._smartRosterUploadSeq = (this._smartRosterUploadSeq || 0) + 1);
    const isStale = () =>
      this._smartRosterUploadSeq !== uploadSeq ||
      this.state.view !== "admin" ||
      !this.state.tournament ||
      (this.state.currentSlug || "") !== startSlug;

    this.showToast("⏳ Đang đọc & nhận diện danh sách golfer...");
    try {
      const [excelSvc, ui] = await Promise.all([loadExcelService(), loadAdminUI()]);
      if (isStale()) return;
      const session = await excelSvc.readSmartRosterFile(file, this.state.tournament);
      if (isStale()) return;
      this.state.smartRosterUpload = {
        ...session,
        submitting: false,
        result: excelSvc.parseSmartRosterSession(session, this.state.tournament)
      };
      ui.renderSmartRosterUploadModal(this);
    } catch (err) {
      log.logError(err, { code: ERROR_CODES.MODULE_LOAD_FAILED, details: { action: "handleSmartRosterUpload" } });
      this.showToast("⚠️ Lỗi nạp module đọc file Excel. Kiểm tra kết nối mạng!");
    }
  },

  async _updateSmartRosterSession(mutator) {
    const st = this.state.smartRosterUpload;
    if (!st || st.submitting || !this.state.tournament) return;
    const startSlug = this.state.currentSlug || "";
    const startFile = st.fileName;
    try {
      const excelSvc = await loadExcelService();
      const current = this.state.smartRosterUpload;
      if (
        !current ||
        current.submitting ||
        current.fileName !== startFile ||
        !this.state.tournament ||
        (this.state.currentSlug || "") !== startSlug
      ) {
        return;
      }
      const next = mutator(excelSvc, current);
      if (!next) return;
      this.state.smartRosterUpload = {
        ...next,
        submitting: false,
        result: excelSvc.parseSmartRosterSession(next, this.state.tournament)
      };
      getAdminUI()?.renderSmartRosterUploadModal(this);
    } catch (err) {
      log.logError(err, { code: ERROR_CODES.MODULE_LOAD_FAILED, details: { action: "updateSmartRosterSession" } });
      this.showToast("⚠️ Không cập nhật được bản xem trước. Kiểm tra kết nối mạng!");
    }
  },

  selectSmartRosterSheet(sheetIdx) {
    return this._updateSmartRosterSession((svc, st) =>
      svc.selectSmartRosterSheet(st, Number(sheetIdx), this.state.tournament)
    );
  },

  updateSmartRosterColumnMap(field, colIdx) {
    return this._updateSmartRosterSession((svc, st) => svc.updateSmartRosterMapping(st, field, Number(colIdx)));
  },

  updateSmartRosterDefaultGroupSize(size) {
    return this._updateSmartRosterSession((svc, st) => svc.updateSmartRosterGroupSize(st, Number(size)));
  },

  async applySmartRosterImport(mode = "replace") {
    const st = this.state.smartRosterUpload;
    if (!st || st.submitting || !st.result?.valid || !this.state.tournament) return;
    const startSlug = this.state.currentSlug || "";
    const submittingState = { ...st, submitting: true };
    this.state.smartRosterUpload = submittingState;
    getAdminUI()?.renderSmartRosterUploadModal(this);

    const prevPending = this.state.pendingExcelImport;
    const smartPending = { ...st.result, fileName: st.fileName };
    this._suppressExcelImportPreview = true;
    this.state.pendingExcelImport = smartPending;
    try {
      // Tái sử dụng trọn vẹn pipeline lưu an toàn (tự tạo Snapshot trước khi ghi) của luồng Import cũ
      await this.applyPendingExcelImport(mode);
    } finally {
      this._suppressExcelImportPreview = false;
      const stillSameTournament = (this.state.currentSlug || "") === startSlug && Boolean(this.state.tournament);
      const succeeded = stillSameTournament && this.state.pendingExcelImport === null;
      if (succeeded) {
        this.closeSmartRosterUploadModal({ force: true });
        getAdminUI()?.renderExcelImportPreview(this);
      } else {
        if (this.state.pendingExcelImport === smartPending) this.state.pendingExcelImport = prevPending;
        if (stillSameTournament) {
          getAdminUI()?.renderExcelImportPreview(this);
        }
        if (this.state.smartRosterUpload === submittingState) {
          this.state.smartRosterUpload = { ...submittingState, submitting: false };
          getAdminUI()?.renderSmartRosterUploadModal(this);
        }
      }
    }
  },

  closeSmartRosterUploadModal({ force = false } = {}) {
    if (this.state.smartRosterUpload?.submitting && !force) return;
    this._smartRosterUploadSeq = (this._smartRosterUploadSeq || 0) + 1;
    this.state.smartRosterUpload = null;
    if (typeof document === "undefined") return;
    const modal = document.getElementById("modal-smart-roster-upload");
    if (modal) modal.classList.add("hidden");
    const body = document.getElementById("modal-smart-roster-upload-body");
    if (body) body.innerHTML = "";
  },

  async randomizeAllPins() {
    if (!this.state.tournament) return;
    const isStroke = isStrokePlayFormat(this.state.tournament.settings.formatType);
    const items = isStroke ? this.state.tournament.flights : this.state.tournament.matches;
    if (!items.length) {
      this.showToast("Chưa có Flight / Trận đấu nào để tạo mã PIN!");
      return;
    }
    if (
      !(await confirmAction(this, {
        title: "Tạo lại toàn bộ mã PIN",
        message: `Tạo mới ngẫu nhiên mã PIN 4 chữ số cho toàn bộ ${items.length} ${isStroke ? "Flight" : "trận đấu"}?`,
        confirmText: "Tạo PIN mới",
        tone: "amber",
        icon: "🎲"
      }))
    )
      return;

    const adminPin = String(this.state.tournament.settings.adminPin || "8386").toUpperCase();
    const used = new Set([adminPin, "1111", "2222", "3333", "4444", "5555", "6666", "7777", "8888", "9999", "1234"]);
    const nextPin = () => {
      let c = "";
      do {
        c = String(Math.floor(1000 + Math.random() * 9000));
      } while (used.has(c));
      used.add(c);
      return c;
    };
    const pairs = items.map((it) => ({ id: it.id, pin: nextPin() }));
    try {
      if (isStroke) await DataService.updateFlightPins(pairs);
      else await DataService.updateMatchPins(pairs);
      this.showToast("🎲 Đã tạo mã PIN 4 chữ số ngẫu nhiên! Bấm 'Tải File Excel Mẫu' hoặc 'Copy Zalo PIN' để phát Caddie.");
    } catch (err) {
      log.logError(err, { details: { action: "randomizeAllPins", count: pairs.length } });
      const msg = err?.message || "Lỗi đồng bộ mã PIN mới lên máy chủ!";
      this.showToast(`⚠️ ${msg}`);
      if (err?.code === "PIN_SYNC_FAILED") {
        await alertAction(this, {
          title: "Cảnh báo đồng bộ mã PIN",
          message: msg
        });
      }
    }
  }
};
