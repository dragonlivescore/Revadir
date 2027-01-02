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
import {
  MatchPlayEngine,
  MATCH_UP_PRESETS,
  normalizeMatchHandicapConfig,
  DEFAULT_AUTO_LOCK_DELAY_SECONDS
} from "../../engines/match-play-engine.js";
import {
  StrokePlayEngine,
  isStrokePlayFormat,
  getDefaultTeamDivisions,
  normalizeGuestConfig,
  normalizeNegCutLimitValue,
  normalizeSearchKey,
  normalizeTeamCompetitionConfig,
  isPeoriaFormat,
  getDefaultPeoriaConfigForFormat,
  normalizePeoriaConfig,
  drawBalancedHiddenHoles
} from "../../engines/stroke-play-engine.js";
import { DataService, sanitizeBannerThumbUrl, formatDateRangeVN } from "../../services/data-service.js";
import { getAdminUI } from "../helpers.js";
import { alertAction } from "../dialog-helpers.js";
import { createLogger } from "../../utils/logger.js";

const log = createLogger("admin-setup");

export const adminTournamentSetupMixin = {
  toggleAdminAccordion(sectionKey) {
    this.state.openAdminAccordion = this.state.openAdminAccordion === sectionKey ? null : sectionKey;
    getAdminUI()?.renderAccordionsState(this);
  },

  previewMarqueeDraft() {
    const enabled = Boolean(document.getElementById("admin-marquee-enabled")?.checked);
    const text = String(document.getElementById("admin-marquee-text")?.value || "");
    const holeInOne = Boolean(document.getElementById("admin-marquee-hio")?.checked);
    getAdminUI()?.renderMarqueePreview?.(text, holeInOne, enabled);
  },

  applyMarqueeHioTemplate() {
    const enabledEl = document.getElementById("admin-marquee-enabled");
    const textEl = document.getElementById("admin-marquee-text");
    const hioEl = document.getElementById("admin-marquee-hio");
    if (enabledEl) enabledEl.checked = true;
    if (hioEl) hioEl.checked = true;
    if (textEl) {
      textEl.value = "CHÚC MỪNG GOLFER [TÊN GOLFER] XUẤT SẮC GHI HOLE IN ONE TẠI HỐ [SỐ HỐ] PAR 3!";
      textEl.focus();
    }
    this.previewMarqueeDraft();
  },

  async saveMarqueeSettings() {
    if (!this.state.tournament) return;
    if (!this.state.adminUnlocked && !this.state.systemAdminLoggedIn) {
      this.showToast?.("⚠️ Vui lòng đăng nhập Quản trị (Admin) trước khi lưu!");
      return;
    }
    const enabledEl = document.getElementById("admin-marquee-enabled");
    const textEl = document.getElementById("admin-marquee-text");
    const hioEl = document.getElementById("admin-marquee-hio");
    const text = String(textEl?.value || "")
      .replace(/[\u0000-\u001f\u007f]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 300);
    const holeInOne = Boolean(hioEl?.checked);
    const enabled = Boolean(enabledEl?.checked);

    if (enabled && !text) {
      this.showToast?.("⚠️ Vui lòng nhập nội dung thông báo trước khi bật!");
      textEl?.focus();
      return;
    }

    try {
      await DataService.updateSettings({
        marqueeEnabled: enabled,
        marqueeText: text,
        marqueeHoleInOne: holeInOne
      });
      getAdminUI()?.renderMarqueeCard?.(this, { skipBodyIfFocused: false });
      if (enabled) {
        this.showToast?.(
          holeInOne
            ? "✨ Đã phát thông báo Hole-in-One lấp lánh trên Live Score!"
            : "📢 Đã phát dòng thông báo chạy ngang trên Live Score!"
        );
      } else {
        this.showToast?.("Đã lưu và tắt dòng thông báo chạy ngang.");
      }
    } catch (err) {
      log.logError(err, { details: { action: "saveMarqueeSettings" } });
      this.showToast?.(`⚠️ ${err?.message || "Không thể lưu dòng thông báo. Vui lòng thử lại!"}`);
    }
  },

  async disableMarqueeSettings() {
    if (!this.state.tournament) return;
    if (!this.state.adminUnlocked && !this.state.systemAdminLoggedIn) {
      this.showToast?.("⚠️ Vui lòng đăng nhập Quản trị (Admin) trước khi thao tác!");
      return;
    }
    try {
      await DataService.updateSettings({ marqueeEnabled: false });
      getAdminUI()?.renderMarqueeCard?.(this, { skipBodyIfFocused: false });
      this.showToast?.("Đã tắt dòng thông báo chạy ngang.");
    } catch (err) {
      log.logError(err, { details: { action: "disableMarqueeSettings" } });
      this.showToast?.(`⚠️ ${err?.message || "Không thể tắt dòng thông báo. Vui lòng thử lại!"}`);
    }
  },

  toggleAdminFlightForm(forceState) {
    this.state.adminFlightFormOpen =
      typeof forceState === "boolean" ? forceState : !this.state.adminFlightFormOpen;
    getAdminUI()?.renderAdminFormCollapsibleState?.(this);
  },

  toggleAdminMatchForm(forceState) {
    this.state.adminMatchFormOpen =
      typeof forceState === "boolean" ? forceState : !this.state.adminMatchFormOpen;
    getAdminUI()?.renderAdminFormCollapsibleState?.(this);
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
      this.state.adminFlightFormOpen = true;
      this.cancelEditFlight();
      getAdminUI()?.renderAdminFormCollapsibleState?.(this);
      const el = document.getElementById("admin-stroke-flight-form-card");
      if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
      setTimeout(() => document.getElementById("input-flight-name")?.focus(), 80);
    } else {
      this.state.adminMatchFormOpen = true;
      this.resetMatchForm();
      getAdminUI()?.renderAdminFormCollapsibleState?.(this);
      const el = document.getElementById("admin-match-form-card");
      if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
      setTimeout(() => document.getElementById("input-a1-name")?.focus(), 80);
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
    const d = this.state.setupDraft;
    const prevFormat = d.formatType;
    d.formatType = formatType;
    if (formatType === "match_scratch") {
      d.matchHandicapRule = "scratch";
    } else if (formatType === "match_up_cap") {
      d.matchHandicapRule = "up_headstart";
    } else if (isPeoriaFormat(formatType)) {
      const nextDefaults = getDefaultPeoriaConfigForFormat(formatType);
      const prevCfg = d.peoriaConfig ? normalizePeoriaConfig(d.peoriaConfig, prevFormat) : null;
      const nextHiddenByCombo = {};
      for (const cid of COURSE_COMBO_ORDER) {
        const prevList = prevCfg?.hiddenHolesByCombo?.[cid] || [];
        nextHiddenByCombo[cid] =
          prevList.length === nextDefaults.hiddenHoleCount || formatType === "stroke_modified_peoria"
            ? [...prevList]
            : [];
      }
      if (isPeoriaFormat(prevFormat) && prevCfg) {
        d.peoriaConfig = normalizePeoriaConfig(
          {
            ...prevCfg,
            hiddenHoleCount:
              formatType === "stroke_modified_peoria" ? prevCfg.hiddenHoleCount : nextDefaults.hiddenHoleCount,
            multiplier: formatType === "stroke_modified_peoria" ? prevCfg.multiplier : nextDefaults.multiplier,
            autoMultiplier: formatType === "stroke_modified_peoria" ? prevCfg.autoMultiplier : true,
            hiddenHolesByCombo: nextHiddenByCombo
          },
          formatType
        );
      } else {
        d.maxScoreCap = "peoria_nsi";
        d.peoriaConfig = normalizePeoriaConfig(
          { ...nextDefaults, holeCapScope: "hidden_only", hiddenHolesByCombo: nextHiddenByCombo },
          formatType
        );
      }
    } else if (isPeoriaFormat(prevFormat)) {
      d.maxScoreCap = "none";
    }
    getAdminUI()?.renderTournamentSetupPanel(this);
  },

  updateSetupPeoriaField(field, value, rerender = true) {
    if (!this.state.setupDraft) getAdminUI()?.initSetupDraftFromCurrent(this);
    const d = this.state.setupDraft;
    const raw = { ...normalizePeoriaConfig(d.peoriaConfig, d.formatType) };
    if (field === "autoMultiplier" || field === "autoAssignDivision" || field === "revealPublic") {
      raw[field] = Boolean(value);
    } else if (field === "roundingMode" || field === "holeCapScope") {
      raw[field] = String(value || "");
    } else {
      const trimmed = String(value ?? "").trim();
      if (trimmed !== "" && Number.isFinite(Number(trimmed))) {
        raw[field] = Number(trimmed);
      }
    }
    d.peoriaConfig = normalizePeoriaConfig(raw, d.formatType);
    if (rerender) {
      getAdminUI()?.renderTournamentSetupPanel(this);
    } else {
      getAdminUI()?.updatePeoriaPreviewDOM?.("setup", d.formatType, d.peoriaConfig);
    }
  },

  toggleSetupPeoriaHole(comboId, holeNum) {
    if (!this.state.setupDraft) getAdminUI()?.initSetupDraftFromCurrent(this);
    const d = this.state.setupDraft;
    const cid = normalizeCourseComboId(comboId);
    const parsedHole = parseInt(holeNum, 10);
    if (!Number.isFinite(parsedHole)) return;
    const cfg = normalizePeoriaConfig(d.peoriaConfig, d.formatType);
    const current = [...(cfg.hiddenHolesByCombo[cid] || [])];
    const idx = current.indexOf(parsedHole);
    if (idx >= 0) {
      current.splice(idx, 1);
    } else {
      if (current.length >= cfg.hiddenHoleCount) {
        this.showToast(`Sân ${cid} đã chọn đủ ${cfg.hiddenHoleCount} hố ẩn! Bỏ chọn 1 hố hoặc bấm Rút ngẫu nhiên.`);
        return;
      }
      current.push(parsedHole);
    }
    cfg.hiddenHolesByCombo = { ...cfg.hiddenHolesByCombo, [cid]: current };
    d.peoriaConfig = normalizePeoriaConfig(cfg, d.formatType);
    getAdminUI()?.renderTournamentSetupPanel(this);
  },

  drawSetupPeoriaHoles(comboId) {
    if (!this.state.setupDraft) getAdminUI()?.initSetupDraftFromCurrent(this);
    const d = this.state.setupDraft;
    const cid = normalizeCourseComboId(comboId);
    const cfg = normalizePeoriaConfig(d.peoriaConfig, d.formatType);
    const drawn = drawBalancedHiddenHoles(cid, cfg.hiddenHoleCount);
    cfg.hiddenHolesByCombo = { ...cfg.hiddenHolesByCombo, [cid]: drawn };
    d.peoriaConfig = normalizePeoriaConfig(cfg, d.formatType);
    getAdminUI()?.renderTournamentSetupPanel(this);
  },

  clearSetupPeoriaHoles(comboId) {
    if (!this.state.setupDraft) getAdminUI()?.initSetupDraftFromCurrent(this);
    const d = this.state.setupDraft;
    const cid = normalizeCourseComboId(comboId);
    const cfg = normalizePeoriaConfig(d.peoriaConfig, d.formatType);
    cfg.hiddenHolesByCombo = { ...cfg.hiddenHolesByCombo, [cid]: [] };
    d.peoriaConfig = normalizePeoriaConfig(cfg, d.formatType);
    getAdminUI()?.renderTournamentSetupPanel(this);
  },

  onSetupMatchStrategyChange(strategyId) {
    if (!this.state.setupDraft) getAdminUI()?.initSetupDraftFromCurrent(this);
    this.state.setupDraft.matchHandicapRule = strategyId;
    this.state.setupDraft.formatType = strategyId === "scratch" ? "match_scratch" : "match_up_cap";
    this.state.confirmRecalcUpPending = false;
    getAdminUI()?.renderTournamentSetupPanel(this);
  },

  updateSetupMatchHandicapField(field, value, rerender = false) {
    if (!this.state.setupDraft) getAdminUI()?.initSetupDraftFromCurrent(this);
    const d = this.state.setupDraft;
    const raw = { ...normalizeMatchHandicapConfig(d.matchHandicapConfig) };
    if (field === "roundingMode") {
      raw.roundingMode = String(value || "btc_half_first");
    } else if (field === "maxUpCap") {
      const trimmed = String(value == null ? "" : value).trim();
      raw.maxUpCap = trimmed === "" ? null : Number(trimmed);
    } else {
      raw[field] = Number(value);
    }
    d.matchHandicapConfig = normalizeMatchHandicapConfig(raw);
    this.state.confirmRecalcUpPending = false;
    if (rerender) {
      getAdminUI()?.renderTournamentSetupPanel(this);
    } else {
      getAdminUI()?.updateMatchFormulaPreviewDOM?.("setup", d.matchHandicapConfig);
    }
  },

  applySetupMatchHandicapPreset(presetId) {
    if (!this.state.setupDraft) getAdminUI()?.initSetupDraftFromCurrent(this);
    const preset = MATCH_UP_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    this.state.setupDraft.matchHandicapConfig = normalizeMatchHandicapConfig(preset.config);
    this.state.confirmRecalcUpPending = false;
    getAdminUI()?.renderTournamentSetupPanel(this);
  },

  cancelRecalculateMatchesStartingUp() {
    this.state.confirmRecalcUpPending = false;
    getAdminUI()?.renderTournamentSetupPanel(this);
  },

  async recalculateMatchesStartingUp(confirmed = false) {
    if (!this.state.tournament || !this.state.setupDraft) return;
    if (!confirmed) {
      this.state.confirmRecalcUpPending = true;
      getAdminUI()?.renderTournamentSetupPanel(this);
      return;
    }
    this.state.confirmRecalcUpPending = false;

    const d = this.state.setupDraft;
    const cfg = normalizeMatchHandicapConfig(d.matchHandicapConfig);
    d.matchHandicapConfig = cfg;
    const strategyId = d.formatType === "match_scratch" ? "scratch" : d.matchHandicapRule || "up_headstart";

    const matches = Array.isArray(this.state.tournament.matches) ? this.state.tournament.matches : [];
    this.captureSnapshot("Tự lưu trước khi tính lại UP chấp đầu trận", true);

    const nextSettings = {
      ...this.state.tournament.settings,
      formatType: d.formatType,
      matchHandicapRule: strategyId,
      matchHandicapConfig: cfg
    };

    const updatedMatches = matches.map((m) => {
      const fmt = m.format === "4B" ? "4B" : "SM";
      const calc = MatchPlayEngine.calculateStartingUp(fmt, m.teamAPlayers, m.teamBPlayers, strategyId, cfg);
      return {
        ...m,
        startingUp: calc.startingUp
      };
    });

    try {
      await DataService.setFullTournament(
        {
          ...this.state.tournament,
          settings: nextSettings,
          matches: updatedMatches
        },
        {
          overwriteScores: false,
          includePins: false
        }
      );
      this.resetMatchForm();
      getAdminUI()?.renderTournamentSetupPanel(this);
      this.showToast(`✅ Đã lưu công thức mới & tính lại UP đầu trận cho ${updatedMatches.length} trận (giữ nguyên 100% điểm các hố)!`);
    } catch (err) {
      log.logError(err, { details: { action: "recalculateMatchesStartingUp" } });
      this.showToast(`⚠️ ${err?.message || "Lỗi tính lại UP chấp đầu trận!"}`);
    }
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
      negCutLimit: null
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
    getAdminUI()?.renderTournamentSetupPanel(this);
  },

  _ensureSetupGuestConfig() {
    if (!this.state.setupDraft) getAdminUI()?.initSetupDraftFromCurrent(this);
    if (!this.state.setupDraft.guestConfig) {
      this.state.setupDraft.guestConfig = normalizeGuestConfig(
        this.state.tournament?.settings?.guestConfig
      );
    }
    return this.state.setupDraft.guestConfig;
  },

  updateSetupGuestConfig(field, value) {
    const gc = this._ensureSetupGuestConfig();
    if (field === "mode") {
      gc.mode = value === "exclude_all" ? "exclude_all" : "limited_prizes";
    } else {
      gc[field] = Boolean(value);
    }
    getAdminUI()?.renderTournamentSetupPanel(this);
  },

  toggleSetupGuestDivision(divId) {
    const gc = this._ensureSetupGuestConfig();
    const clean = String(divId || "").trim();
    if (!clean) {
      gc.allowedDivisionIds = [];
    } else {
      const cur = Array.isArray(gc.allowedDivisionIds) ? gc.allowedDivisionIds : [];
      gc.allowedDivisionIds = cur.includes(clean)
        ? cur.filter((id) => id !== clean)
        : [...cur, clean];
    }
    getAdminUI()?.renderTournamentSetupPanel(this);
  },

  _ensureSetupTeamConfig() {
    if (!this.state.setupDraft) getAdminUI()?.initSetupDraftFromCurrent(this);
    if (!this.state.setupDraft.teamCompetition) {
      this.state.setupDraft.teamCompetition = normalizeTeamCompetitionConfig(
        this.state.tournament?.settings?.teamCompetition
      );
    }
    return this.state.setupDraft.teamCompetition;
  },

  updateSetupTeamCompetitionField(field, value, rerender = true) {
    const tc = this._ensureSetupTeamConfig();
    if (field === "enabled" || field === "capHdcToDivisionMax" || field === "applyNegativeNetCut") {
      tc[field] = Boolean(value);
    } else if (field === "rosterSizePerDivision") {
      const n = Math.min(20, Math.max(1, Math.round(Number(value) || 4)));
      tc.rosterSizePerDivision = n;
      if (tc.countBestPerDivision > n) tc.countBestPerDivision = n;
    } else if (field === "countBestPerDivision") {
      const maxN = Math.max(1, Number(tc.rosterSizePerDivision) || 4);
      tc.countBestPerDivision = Math.min(maxN, Math.max(1, Math.round(Number(value) || 3)));
    } else {
      tc[field] = String(value == null ? "" : value);
    }
    if (rerender) getAdminUI()?.renderTournamentSetupPanel(this);
  },

  updateSetupTeamDivision(idx, field, val) {
    const tc = this._ensureSetupTeamConfig();
    const div = tc.divisions?.[idx];
    if (!div) return;
    if (field === "code") {
      div.code = String(val || "").trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "").slice(0, 12);
    } else if (field === "name") {
      div.name = String(val || "");
    } else if (field === "minHdc" || field === "maxHdc") {
      div[field] = Number(val) || 0;
    }
  },

  addSetupTeamDivision() {
    const tc = this._ensureSetupTeamConfig();
    if (!Array.isArray(tc.divisions)) tc.divisions = getDefaultTeamDivisions();
    const nextCode = String.fromCharCode(65 + tc.divisions.length);
    const prevMax = tc.divisions.length > 0 ? Number(tc.divisions[tc.divisions.length - 1].maxHdc) || 26 : 0;
    tc.divisions.push({
      code: nextCode,
      name: `Bảng ${nextCode}`,
      minHdc: prevMax + 1,
      maxHdc: Math.min(36, prevMax + 10)
    });
    getAdminUI()?.renderTournamentSetupPanel(this);
  },

  removeSetupTeamDivision(idx) {
    const tc = this._ensureSetupTeamConfig();
    if (!Array.isArray(tc.divisions) || tc.divisions.length <= 1) return;
    tc.divisions.splice(idx, 1);
    getAdminUI()?.renderTournamentSetupPanel(this);
  },

  resetSetupTeamDivisionsDefault() {
    const tc = this._ensureSetupTeamConfig();
    tc.divisions = getDefaultTeamDivisions();
    tc.rosterSizePerDivision = 4;
    tc.countBestPerDivision = 3;
    tc.capHdcToDivisionMax = true;
    tc.applyNegativeNetCut = false;
    getAdminUI()?.renderTournamentSetupPanel(this);
  },

  toggleSetupTeamClub(clubName) {
    const tc = this._ensureSetupTeamConfig();
    const clean = String(clubName || "").trim();
    if (!clean) return;
    const list = Array.isArray(tc.participatingClubs) ? [...tc.participatingClubs] : [];
    const idx = list.findIndex((c) => String(c).trim().toLowerCase() === clean.toLowerCase());
    if (idx >= 0) list.splice(idx, 1);
    else list.push(clean);
    tc.participatingClubs = list;
    getAdminUI()?.renderTournamentSetupPanel(this);
  },

  applyPresetThreeLadiesClubs() {
    const tc = this._ensureSetupTeamConfig();
    if (!Array.isArray(this.state.setupDraft.clubs)) this.state.setupDraft.clubs = [];
    const presets = [
      { id: "club_hp", name: "Hải Phòng", logoUrl: "" },
      { id: "club_hn", name: "Hà Nội", logoUrl: "" },
      { id: "club_qn", name: "Quảng Ninh", logoUrl: "" }
    ];
    presets.forEach((p) => {
      const exists = this.state.setupDraft.clubs.some(
        (c) => String(c?.name || "").trim().toLowerCase() === p.name.toLowerCase()
      );
      if (!exists) {
        this.state.setupDraft.clubs.push({ ...p });
      }
    });
    tc.enabled = true;
    tc.participatingClubs = ["Hải Phòng", "Hà Nội", "Quảng Ninh"];
    getAdminUI()?.renderTournamentSetupPanel(this);
    this.showToast("✨ Đã tạo nhanh 3 CLB: Hải Phòng, Hà Nội, Quảng Ninh! Hãy bấm Lưu để áp dụng.");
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

    // Phát hiện các CLB bị đổi tên (so khớp theo club.id giữa cấu hình cũ và cấu hình mới)
    const oldClubs = Array.isArray(this.state.tournament.settings?.clubs) ? this.state.tournament.settings.clubs : [];
    const nextClubs = Array.isArray(d.clubs) ? d.clubs : [];
    const nextClubById = new Map(nextClubs.filter((c) => c && c.id).map((c) => [c.id, c]));
    const clubRenamePairs = [];
    const renameKeyMap = new Map();
    oldClubs.forEach((oc) => {
      if (!oc || !oc.id) return;
      const nc = nextClubById.get(oc.id);
      if (!nc) return;
      const oldName = String(oc.name || "").trim();
      const newName = String(nc.name || "").trim();
      if (oldName && newName && oldName !== newName) {
        clubRenamePairs.push({ from: oldName, to: newName });
        const oldKey = normalizeSearchKey(oldName);
        if (oldKey) renameKeyMap.set(oldKey, newName);
      }
    });

    const normalizedTeamCfg = normalizeTeamCompetitionConfig(d.teamCompetition);
    const validClubKeys = new Set(
      nextClubs.map((c) => normalizeSearchKey(c?.name)).filter(Boolean)
    );
    if (Array.isArray(normalizedTeamCfg.participatingClubs) && normalizedTeamCfg.participatingClubs.length > 0) {
      const seenKeys = new Set();
      const remapped = [];
      normalizedTeamCfg.participatingClubs.forEach((cn) => {
        const clean = String(cn || "").trim();
        const k = normalizeSearchKey(clean);
        if (!clean || !k) return;
        const mapped = renameKeyMap.get(k) || clean;
        const mk = normalizeSearchKey(mapped);
        if (!mk || seenKeys.has(mk)) return;
        // Tự động xóa các tên CLB cũ không còn nằm trong danh sách `settings.clubs` mới nhất
        if (validClubKeys.size > 0 && !validClubKeys.has(mk)) return;
        seenKeys.add(mk);
        remapped.push(mapped);
      });
      normalizedTeamCfg.participatingClubs = remapped;
      if (d.teamCompetition) {
        d.teamCompetition.participatingClubs = [...remapped];
      }
    }

    const normalizedDivisions = StrokePlayEngine.normalizeDivisions(d.divisions);
    const validDivIds = new Set(normalizedDivisions.map((dv) => dv.id));
    const normalizedGuestCfg = normalizeGuestConfig(d.guestConfig);
    normalizedGuestCfg.allowedDivisionIds = normalizedGuestCfg.allowedDivisionIds.filter((id) =>
      validDivIds.has(id)
    );
    const preferLowHdcDiv = d.preferLowerHdcOnTieDivision !== false;
    const preferLowHdcBestNet = d.preferLowerHdcOnTieBestNet !== false;
    const startDate = String(d.startDate || "").trim();
    const endDate = String(d.endDate || startDate || "").trim();
    const dateRangeText = formatDateRangeVN(startDate, endDate);

    const nextSettings = {
      ...this.state.tournament.settings,
      name: String(d.name || "").trim() || "GIẢI GOLF LIVE SCORE",
      subtitle: String(d.subtitle || "").trim(),
      startDate,
      endDate,
      adminPin: String(d.adminPin || "").trim() || this.state.tournament?.settings?.adminPin || "",
      courseCombo: primaryCombo,
      activeCourseCombos,
      day1CourseCombo: normalizeCourseComboId(multiDayMatchPlay ? d.day1CourseCombo : primaryCombo),
      day2CourseCombo: normalizeCourseComboId(d.day2CourseCombo || "BC"),
      day3CourseCombo: normalizeCourseComboId(d.day3CourseCombo || "CA"),
      formatType: d.formatType,
      maxScoreCap: d.maxScoreCap,
      preferLowerHdcOnTie: preferLowHdcDiv,
      preferLowerHdcOnTieDivision: preferLowHdcDiv,
      preferLowerHdcOnTieBestNet: preferLowHdcBestNet,
      countbackRule: d.countbackRule || "9_6_3_1",
      countbackShotgunMode: d.countbackShotgunMode || "course_card",
      caddieScoringMode: d.caddieScoringMode === "single_player" ? "single_player" : "flight",
      autoLockEnabled: d.autoLockEnabled !== false,
      autoLockDelaySeconds: cleanAutoLockSec,
      sys36MaxHdc: Math.max(0, Number(d.sys36MaxHdc) || 36),
      divisions: normalizedDivisions,
      noDivisions: Boolean(d.noDivisions === true),
      noDivisionNegCutLimit: normalizeNegCutLimitValue(d.noDivisionNegCutLimit),
      prizeConfig: {
        ...d.prizeConfig,
        preferLowerHdcOnTie: preferLowHdcDiv,
        preferLowerHdcOnTieDivision: preferLowHdcDiv,
        preferLowerHdcOnTieBestNet: preferLowHdcBestNet,
        autoLockEnabled: d.autoLockEnabled !== false,
        autoLockDelaySeconds: cleanAutoLockSec
      },
      guestConfig: normalizedGuestCfg,
      teamCompetition: normalizedTeamCfg,
      peoriaConfig: normalizePeoriaConfig(d.peoriaConfig, d.formatType),
      matchHandicapRule: d.formatType === "match_scratch" ? "scratch" : d.matchHandicapRule,
      matchHandicapConfig: normalizeMatchHandicapConfig(d.matchHandicapConfig),
      multiDayMatchPlay,
      matchDaysCount,
      teamAName: String(d.teamAName || "").trim() || "ĐỘI A",
      teamAShort: "",
      captainA: String(d.captainA || "").trim(),
      teamAColor: d.teamAColor || "#ea580c",
      teamBName: String(d.teamBName || "").trim() || "ĐỘI B",
      teamBShort: "",
      captainB: String(d.captainB || "").trim(),
      teamBColor: d.teamBColor || "#1e3a8a"
    };

    try {
      await DataService.updateSettings(nextSettings);
    } catch (err) {
      log.logError(err, { details: { action: "saveSetupToCurrentTournament" } });
      const msg = err?.message || "Lỗi lưu cấu hình hoặc đồng bộ mã PIN lên máy chủ!";
      this.showToast(`⚠️ ${msg}`);
      if (err?.code === "PIN_SYNC_FAILED") {
        await alertAction(this, {
          title: "Cảnh báo đồng bộ mã PIN",
          message: msg
        });
      }
      return;
    }

    let renamedPlayersCount = 0;
    if (clubRenamePairs.length > 0 && isStrokePlayFormat(nextSettings.formatType)) {
      try {
        const renameRes = await DataService.batchRenamePlayerClubs(clubRenamePairs);
        renamedPlayersCount = Number(renameRes?.changedPlayers) || 0;
      } catch (err) {
        log.logError(err, { details: { action: "batchRenamePlayerClubs" } });
        this.showToast("⚠️ Đã lưu tên CLB mới nhưng chưa cập nhật hết trên danh sách Golfer — hãy dùng nút Chuyển CLB ở bảng Đội hình Đồng đội!");
      }
    }

    if (this.state.currentSlug) {
      const savedSettings = this.state.tournament?.settings || nextSettings;
      await DataService.upsertTournamentIndexEntry(this.state.currentSlug, {
        name: nextSettings.name,
        subtitle: nextSettings.subtitle,
        startDate,
        endDate,
        dateRangeText,
        formatType: nextSettings.formatType,
        courseCombo: nextSettings.courseCombo,
        activeCourseCombos: nextSettings.activeCourseCombos,
        status: nextSettings.resultStatus || "LIVE",
        bannerThumbUrl: sanitizeBannerThumbUrl(
          d.bannerUrl ? d.bannerThumbUrl ?? savedSettings.bannerThumbUrl : "",
          d.bannerUrl || ""
        )
      })
        .then((updated) => {
          this.state.tournamentsIndex = updated;
          this.state.portalPublicTournaments = updated;
        })
        .catch(() => {});
    }
    if (isStrokePlayFormat(nextSettings.formatType)) {
      getAdminUI()?.initStrokeFlightDraft(this, null);
    } else {
      this.resetMatchForm();
    }
    this.showToast(
      renamedPlayersCount > 0
        ? `✅ Đã lưu cấu hình & tự động cập nhật tên CLB mới cho ${renamedPlayersCount} Golfer (giữ nguyên 100% điểm số)!`
        : "✅ Đã lưu cấu hình giải đấu! (100% điểm số đang có được giữ nguyên)"
    );
  },

  async createNewTournamentFromWizard() {
    if (!this.state.setupDraft || !this.state.tournament) return;
    if (!this.state.currentSlug) {
      this.showToast("⚠️ Không xác định được giải hiện tại để nhân bản!");
      return;
    }
    const d = this.state.setupDraft;
    const activeCombos = normalizeActiveCourseCombos(d.activeCourseCombos, d.courseCombo);
    const defaultCourseSubtitle =
      activeCombos.length > 1
        ? `Dragon Golf Links • ${activeCombos.map((cid) => `Sân ${cid}`).join(" + ")}`
        : `Dragon Golf Links • ${getCourseData(activeCombos[0]).fullLabel}`;
    const cleanAutoLockSec = Math.max(
      0,
      Math.round(Number(d.autoLockDelaySeconds ?? DEFAULT_AUTO_LOCK_DELAY_SECONDS) || 0)
    );

    // Mở hộp thoại Nhân bản thành giải đấu mới trên đường dẫn (slug) độc lập — TUYỆT ĐỐI không ghi đè giải cũ!
    await this.openCloneTournamentModal(this.state.currentSlug, {
      ...d,
      courseCombo: activeCombos[0],
      activeCourseCombos: activeCombos,
      subtitle: String(d.subtitle || "").trim() || defaultCourseSubtitle,
      preferLowerHdcOnTie: d.preferLowerHdcOnTieDivision !== false,
      preferLowerHdcOnTieDivision: d.preferLowerHdcOnTieDivision !== false,
      preferLowerHdcOnTieBestNet: d.preferLowerHdcOnTieBestNet !== false,
      countbackRule: d.countbackRule || "9_6_3_1",
      countbackShotgunMode: d.countbackShotgunMode || "course_card",
      caddieScoringMode: d.caddieScoringMode === "single_player" ? "single_player" : "flight",
      autoLockEnabled: d.autoLockEnabled !== false,
      autoLockDelaySeconds: cleanAutoLockSec,
      guestConfig: normalizeGuestConfig(d.guestConfig),
      peoriaConfig: normalizePeoriaConfig(d.peoriaConfig, d.formatType),
      prizeConfig: {
        ...(d.prizeConfig || {}),
        preferLowerHdcOnTie: d.preferLowerHdcOnTieDivision !== false,
        preferLowerHdcOnTieDivision: d.preferLowerHdcOnTieDivision !== false,
        preferLowerHdcOnTieBestNet: d.preferLowerHdcOnTieBestNet !== false,
        autoLockEnabled: d.autoLockEnabled !== false,
        autoLockDelaySeconds: cleanAutoLockSec
      }
    });
  }
};
