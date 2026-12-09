/**
 * ============================================================================
 * ADMIN ACTIONS — TOURNAMENT SETUP, WIZARD & DIVISIONS
 * ============================================================================
 */

import {
  getCourseData,
  normalizeCourseComboId,
  normalizeActiveCourseCombos,
  COURSE_COMBO_ORDER
} from "../../config/courses.js";
import { DEFAULT_AUTO_LOCK_DELAY_SECONDS } from "../../engines/match-play-engine.js";
import { StrokePlayEngine, isStrokePlayFormat } from "../../engines/stroke-play-engine.js";
import { DataService, createBlankTournament } from "../../services/data-service.js";
import { getAdminUI } from "../helpers.js";
import { createLogger } from "../../utils/logger.js";

const log = createLogger("admin-setup");

export const adminTournamentSetupMixin = {
  toggleAdminAccordion(sectionKey) {
    this.state.openAdminAccordion = this.state.openAdminAccordion === sectionKey ? null : sectionKey;
    getAdminUI()?.renderAccordionsState(this);
  },

  openNewTournamentWizard() {
    this.state.openAdminAccordion = "setup";
    getAdminUI()?.renderAccordionsState(this);
    const el = document.getElementById("admin-setup-card");
    if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
  },

  quickAddRosterItem() {
    const isStroke = isStrokePlayFormat(this.state.tournament?.settings?.formatType);
    if (isStroke) {
      this.cancelEditFlight();
      const el = document.getElementById("admin-stroke-roster-col");
      if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
    } else {
      this.resetMatchForm();
      const el = document.getElementById("admin-match-form-card");
      if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  },

  updateSetupField(key, value, rerender = true) {
    if (!this.state.setupDraft) getAdminUI()?.initSetupDraftFromCurrent(this);
    this.state.setupDraft[key] = value;
    if (rerender) getAdminUI()?.renderTournamentSetupPanel(this);
  },

  toggleSetupCourseCombo(comboId) {
    if (!this.state.setupDraft) getAdminUI()?.initSetupDraftFromCurrent(this);
    const d = this.state.setupDraft;
    const clean = normalizeCourseComboId(comboId);
    const current = normalizeActiveCourseCombos(d.activeCourseCombos, d.courseCombo);
    let next;
    if (current.includes(clean)) {
      if (current.length <= 1) {
        this.showToast("Giải đấu cần chọn ít nhất 1 cụm sân 18 hố!");
        return;
      }
      next = current.filter((c) => c !== clean);
    } else {
      next = COURSE_COMBO_ORDER.filter((c) => current.includes(c) || c === clean);
    }
    d.activeCourseCombos = next;
    d.courseCombo = next[0];
    if (!d.multiDayMatchPlay) {
      d.day1CourseCombo = next[0];
    }
    getAdminUI()?.renderTournamentSetupPanel(this);
  },

  selectAllSetupCourses() {
    if (!this.state.setupDraft) getAdminUI()?.initSetupDraftFromCurrent(this);
    this.state.setupDraft.activeCourseCombos = [...COURSE_COMBO_ORDER];
    this.state.setupDraft.courseCombo = "AB";
    getAdminUI()?.renderTournamentSetupPanel(this);
  },

  onSetupCourseComboChange(comboId) {
    if (!this.state.setupDraft) getAdminUI()?.initSetupDraftFromCurrent(this);
    const clean = normalizeCourseComboId(comboId);
    this.state.setupDraft.courseCombo = clean;
    this.state.setupDraft.activeCourseCombos = normalizeActiveCourseCombos(
      this.state.setupDraft.activeCourseCombos,
      clean
    );
    if (!this.state.setupDraft.multiDayMatchPlay) {
      this.state.setupDraft.day1CourseCombo = clean;
    }
    getAdminUI()?.renderTournamentSetupPanel(this);
  },

  onSetupMatchDaysChange(daysVal) {
    if (!this.state.setupDraft) getAdminUI()?.initSetupDraftFromCurrent(this);
    const d = this.state.setupDraft;
    const days = Math.min(3, Math.max(1, Number(daysVal) || 1));
    d.matchDaysCount = days;
    d.multiDayMatchPlay = days >= 2;
    if (days === 2) {
      d.activeCourseCombos = normalizeActiveCourseCombos(
        [...(d.activeCourseCombos || []), d.day1CourseCombo, d.day2CourseCombo],
        d.day1CourseCombo
      );
    } else if (days === 3) {
      d.activeCourseCombos = [...COURSE_COMBO_ORDER];
    }
    getAdminUI()?.renderTournamentSetupPanel(this);
  },

  onSetupFormatTypeChange(formatType) {
    if (!this.state.setupDraft) getAdminUI()?.initSetupDraftFromCurrent(this);
    this.state.setupDraft.formatType = formatType;
    if (formatType === "match_scratch") {
      this.state.setupDraft.matchHandicapRule = "scratch";
    } else if (formatType === "match_up_cap") {
      this.state.setupDraft.matchHandicapRule = "up_headstart";
    }
    getAdminUI()?.renderTournamentSetupPanel(this);
  },

  onSetupMatchStrategyChange(strategyId) {
    if (!this.state.setupDraft) getAdminUI()?.initSetupDraftFromCurrent(this);
    this.state.setupDraft.matchHandicapRule = strategyId;
    this.state.setupDraft.formatType = strategyId === "scratch" ? "match_scratch" : "match_up_cap";
    getAdminUI()?.renderTournamentSetupPanel(this);
  },

  updateSetupDivision(idx, field, val) {
    const divs = this.state.setupDraft?.divisions;
    if (!divs || !divs[idx]) return;
    if (field === "name") {
      divs[idx].name = val;
      return;
    }
    if (field === "minHdc" || field === "maxHdc") {
      divs[idx][field] = Number(val) || 0;
      return;
    }
    if (field === "negCutLimit") {
      divs[idx].negCutLimit = val === "none" ? null : Number(val);
      getAdminUI()?.renderTournamentSetupPanel(this);
    }
  },

  addSetupDivision() {
    if (!this.state.setupDraft) getAdminUI()?.initSetupDraftFromCurrent(this);
    const divs = this.state.setupDraft.divisions;
    const nextLetter = String.fromCharCode(65 + divs.length);
    divs.push({
      id: `div_${Date.now().toString(36)}`,
      name: divs.length === 3 ? "Nữ" : nextLetter,
      minHdc: 0,
      maxHdc: 36,
      negCutLimit: -3
    });
    getAdminUI()?.renderTournamentSetupPanel(this);
  },

  removeSetupDivision(idx) {
    const divs = this.state.setupDraft?.divisions;
    if (!divs || divs.length <= 1) return;
    divs.splice(idx, 1);
    getAdminUI()?.renderTournamentSetupPanel(this);
  },

  updateSetupPrize(field, val) {
    if (!this.state.setupDraft) getAdminUI()?.initSetupDraftFromCurrent(this);
    if (field === "divisionPrizesCount") {
      this.state.setupDraft.prizeConfig.divisionPrizesCount = Number(val) === 2 ? 2 : 3;
    } else {
      this.state.setupDraft.prizeConfig[field] = Boolean(val);
    }
  },

  async saveQuickAutoLockConfig() {
    if (!this.state.tournament) return;
    const enabledEl = document.getElementById("quick-autolock-enabled");
    const secEl = document.getElementById("quick-autolock-seconds");
    const autoLockEnabled = enabledEl ? Boolean(enabledEl.checked) : true;
    const rawSec = secEl ? Number(secEl.value) : DEFAULT_AUTO_LOCK_DELAY_SECONDS;
    const autoLockDelaySeconds = Number.isFinite(rawSec) && rawSec >= 0 ? Math.round(rawSec) : DEFAULT_AUTO_LOCK_DELAY_SECONDS;

    if (this.state.setupDraft) {
      this.state.setupDraft.autoLockEnabled = autoLockEnabled;
      this.state.setupDraft.autoLockDelaySeconds = autoLockDelaySeconds;
    }

    await DataService.updateSettings({
      ...this.state.tournament.settings,
      autoLockEnabled,
      autoLockDelaySeconds,
      prizeConfig: {
        ...(this.state.tournament.settings.prizeConfig || {}),
        autoLockEnabled,
        autoLockDelaySeconds
      }
    });

    this.showToast(
      autoLockEnabled
        ? `✅ Đã lưu tự động khóa sau ${autoLockDelaySeconds} giây!`
        : "✅ Đã tắt tự động khóa bảng điểm!"
    );
  },

  async saveSetupToCurrentTournament() {
    if (!this.state.tournament || !this.state.setupDraft) return;
    const d = this.state.setupDraft;
    const activeCourseCombos = normalizeActiveCourseCombos(d.activeCourseCombos, d.courseCombo);
    const primaryCombo = activeCourseCombos[0];
    const matchDaysCount = Math.min(3, Math.max(1, Number(d.matchDaysCount) || (d.multiDayMatchPlay ? 2 : 1)));
    const multiDayMatchPlay = matchDaysCount >= 2;
    const cleanAutoLockSec = Math.max(
      0,
      Math.round(Number(d.autoLockDelaySeconds ?? DEFAULT_AUTO_LOCK_DELAY_SECONDS) || 0)
    );

    const nextSettings = {
      ...this.state.tournament.settings,
      name: String(d.name || "").trim() || "GIẢI GOLF LIVE SCORE",
      subtitle: String(d.subtitle || "").trim(),
      adminPin: String(d.adminPin || "").trim() || this.state.tournament?.settings?.adminPin || "",
      courseCombo: primaryCombo,
      activeCourseCombos,
      day1CourseCombo: normalizeCourseComboId(multiDayMatchPlay ? d.day1CourseCombo : primaryCombo),
      day2CourseCombo: normalizeCourseComboId(d.day2CourseCombo || "BC"),
      day3CourseCombo: normalizeCourseComboId(d.day3CourseCombo || "CA"),
      formatType: d.formatType,
      maxScoreCap: d.maxScoreCap,
      preferLowerHdcOnTie: d.preferLowerHdcOnTie !== false,
      countbackRule: d.countbackRule || "9_6_3_1",
      countbackShotgunMode: d.countbackShotgunMode || "course_card",
      autoLockEnabled: d.autoLockEnabled !== false,
      autoLockDelaySeconds: cleanAutoLockSec,
      sys36MaxHdc: Math.max(0, Number(d.sys36MaxHdc) || 36),
      divisions: StrokePlayEngine.normalizeDivisions(d.divisions),
      prizeConfig: {
        ...d.prizeConfig,
        preferLowerHdcOnTie: d.preferLowerHdcOnTie !== false,
        autoLockEnabled: d.autoLockEnabled !== false,
        autoLockDelaySeconds: cleanAutoLockSec
      },
      matchHandicapRule: d.formatType === "match_scratch" ? "scratch" : d.matchHandicapRule,
      multiDayMatchPlay,
      matchDaysCount,
      teamAName: String(d.teamAName || "").trim() || "ĐỘI A",
      captainA: String(d.captainA || "").trim(),
      teamAColor: d.teamAColor || "#ea580c",
      teamBName: String(d.teamBName || "").trim() || "ĐỘI B",
      captainB: String(d.captainB || "").trim(),
      teamBColor: d.teamBColor || "#1e3a8a"
    };

    try {
      await DataService.updateSettings(nextSettings);
    } catch (err) {
      log.logError(err, { details: { action: "saveSetupToCurrentTournament" } });
      const msg = err?.message || "Lỗi lưu cấu hình hoặc đồng bộ mã PIN lên Firestore!";
      this.showToast(`⚠️ ${msg}`);
      if (err?.code === "PIN_SYNC_FAILED") window.alert(`⚠️ CẢNH BÁO ĐỒNG BỘ MÃ PIN:\n\n${msg}`);
      return;
    }
    if (this.state.currentSlug) {
      DataService.upsertTournamentIndexEntry(
        this.state.currentSlug,
        {
          name: nextSettings.name,
          subtitle: nextSettings.subtitle,
          formatType: nextSettings.formatType,
          courseCombo: nextSettings.courseCombo,
          activeCourseCombos: nextSettings.activeCourseCombos
        },
        this.state.tournamentsIndex
      )
        .then((updated) => {
          this.state.tournamentsIndex = updated;
        })
        .catch(() => {});
    }
    if (isStrokePlayFormat(nextSettings.formatType)) {
      getAdminUI()?.initStrokeFlightDraft(this, null);
    } else {
      this.resetMatchForm();
    }
    this.showToast("✅ Đã lưu cấu hình giải đấu! (100% điểm số đang có được giữ nguyên)");
  },

  async createNewTournamentFromWizard() {
    if (!this.state.setupDraft || !this.state.tournament) return;
    const d = this.state.setupDraft;
    const scored = DataService.countScoredEntries(this.state.tournament);
    const newName = String(d.name || "").trim() || "GIẢI GOLF MỚI 2026";
    const activeCombos = normalizeActiveCourseCombos(d.activeCourseCombos, d.courseCombo);

    const ok = window.confirm(
      `🚀 KHỞI TẠO GIẢI ĐẤU MỚI TINH:\n"${newName}"\n\n• Hệ thống sẽ TỰ ĐỘNG SAO LƯU giải hiện tại (cả trên Máy này & trên Server Firebase) trước khi tạo giải mới.\n• Danh sách Flight/Trận đấu mới sẽ trống để bạn nạp file Excel hoặc thêm mới.\n\nBạn chắc chắn muốn tiếp tục?`
    );
    if (!ok) return;

    if (scored > 0) {
      const typed = window.prompt(
        `Giải hiện tại đang có ${scored} lượt hố đã nhập điểm! Gõ đúng chữ TAOMOI để xác nhận tạo giải mới (dữ liệu cũ vẫn được lưu trong mục Sao lưu & Khôi phục):`,
        ""
      );
      if (String(typed || "").trim().toUpperCase() !== "TAOMOI") {
        this.showToast("Đã hủy tạo giải mới — dữ liệu giải hiện tại giữ nguyên 100%!");
        return;
      }
    }

    // Tự động sao lưu cả Local Snapshot lẫn Server Backup trước khi tạo giải mới!
    const backupLabel = `Tự sao lưu trước khi tạo giải mới (${this.state.tournament.settings.name})`;
    this.captureSnapshot(backupLabel, true);
    if (DataService.mode === "firebase") {
      try {
        await DataService.saveServerBackup(this.state.tournament, backupLabel, true);
      } catch (e) {
        log.warn("Pre-new-tournament server backup skipped", { details: { error: e?.message || "" } });
      }
    }

    const defaultCourseSubtitle =
      activeCombos.length > 1
        ? `Dragon Golf Links • ${activeCombos.map((cid) => `Sân ${cid}`).join(" + ")}`
        : `Dragon Golf Links • ${getCourseData(activeCombos[0]).fullLabel}`;

    const cleanAutoLockSec = Math.max(
      0,
      Math.round(Number(d.autoLockDelaySeconds ?? DEFAULT_AUTO_LOCK_DELAY_SECONDS) || 0)
    );

    const freshTournament = createBlankTournament({
      ...d,
      courseCombo: activeCombos[0],
      activeCourseCombos: activeCombos,
      name: newName,
      subtitle: String(d.subtitle || "").trim() || defaultCourseSubtitle,
      adminPin: String(d.adminPin || "").trim() || this.state.tournament?.settings?.adminPin || "",
      preferLowerHdcOnTie: d.preferLowerHdcOnTie !== false,
      countbackRule: d.countbackRule || "9_6_3_1",
      countbackShotgunMode: d.countbackShotgunMode || "course_card",
      autoLockEnabled: d.autoLockEnabled !== false,
      autoLockDelaySeconds: cleanAutoLockSec,
      prizeConfig: {
        ...(d.prizeConfig || {}),
        preferLowerHdcOnTie: d.preferLowerHdcOnTie !== false,
        autoLockEnabled: d.autoLockEnabled !== false,
        autoLockDelaySeconds: cleanAutoLockSec
      }
    });
    freshTournament.settings.preferLowerHdcOnTie = d.preferLowerHdcOnTie !== false;
    freshTournament.settings.countbackShotgunMode = d.countbackShotgunMode || "course_card";
    freshTournament.settings.autoLockEnabled = d.autoLockEnabled !== false;
    freshTournament.settings.autoLockDelaySeconds = cleanAutoLockSec;

    await DataService.setFullTournament(freshTournament);
    this.state.pendingExcelImport = null;
    this.state.strokeCourseFilter = "all";
    this.state.adminFlightCourseFilter = "all";
    this.state.openAdminAccordion = "excel"; // Tự động mở ngay mục Tải Excel Mẫu cho BTC!
    if (isStrokePlayFormat(freshTournament.settings.formatType)) {
      getAdminUI()?.initStrokeFlightDraft(this, null);
    } else {
      this.resetMatchForm(1);
    }
    getAdminUI()?.renderAll(this);
    this.showToast(`🎉 Đã khởi tạo giải "${newName}"! Hãy tải File Excel Mẫu để nạp danh sách hoặc thêm trực tiếp.`);
  }
};
