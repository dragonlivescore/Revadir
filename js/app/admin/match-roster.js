/**
 * ============================================================================
 * ADMIN ACTIONS — MATCH PLAY ROSTER & SCHEDULE
 * ============================================================================
 */

import {
  getCourseData,
  clampHoleForCombo,
  normalizeCourseComboId
} from "../../config/courses.js";
import { MatchPlayEngine, normalizeMatchDay } from "../../engines/match-play-engine.js";
import { DataService, createOfficialTournament } from "../../services/data-service.js";
import { suggestNextSequentialPin } from "../../utils/sequential-pin.js";
import {
  getAdminUI,
  setElVal,
  getElVal,
  setElText,
  toggleElHidden
} from "../helpers.js";
import { confirmAction, alertAction } from "../dialog-helpers.js";
import { createLogger } from "../../utils/logger.js";

const log = createLogger("admin-match-roster");

export const adminMatchRosterMixin = {
  // --- Quản lý Trận Đấu Đối Kháng thủ công (1–3 Ngày & Đa Cụm Sân AB/BC/CA) ---
  populateStartHoleSelectForCombo(comboId, selectedHole) {
    const selectEl = document.getElementById("input-match-starthole");
    if (!selectEl) return;
    const course = getCourseData(comboId);
    const targetVal = clampHoleForCombo(selectedHole ?? course.defaultStartHole, course.id);
    selectEl.innerHTML = course.holeNumbers
      .map(
        (hNum, i) =>
          `<option value="${hNum}" ${hNum === targetVal ? "selected" : ""}>Hố ${hNum}${i === 0 ? " (Mặc định)" : ""}</option>`
      )
      .join("");
    selectEl.value = String(targetVal);
  },

  populateStartHoleSelect(day, selectedHole) {
    if (!this.state.tournament) return;
    const cleanDay = normalizeMatchDay(day);
    const course = MatchPlayEngine.getCourseForDay(cleanDay, this.state.tournament.settings);
    setElVal("input-match-course", course.id);
    this.populateStartHoleSelectForCombo(course.id, selectedHole ?? course.defaultStartHole);
  },

  onMatchCourseChange() {
    const comboId = normalizeCourseComboId(getElVal("input-match-course", "AB"));
    const course = getCourseData(comboId);
    this.populateStartHoleSelectForCombo(course.id, course.defaultStartHole);
  },

  suggestNextMatchNumber(day) {
    const cleanDay = normalizeMatchDay(day);
    const sameDay = (this.state.tournament?.matches || []).filter((m) => normalizeMatchDay(m.day) === cleanDay);
    if (sameDay.length === 0) return 1;
    return Math.max(...sameDay.map((m) => Number(m.matchNumber) || 0)) + 1;
  },

  suggestNextPin(day, matchNumber) {
    const cleanDay = normalizeMatchDay(day);
    const allMatches = this.state.tournament?.matches || [];
    const sameDay = allMatches
      .filter((m) => normalizeMatchDay(m.day) === cleanDay)
      .sort((a, b) => (Number(a.matchNumber) || 0) - (Number(b.matchNumber) || 0));
    const blocked = new Set(allMatches.map((m) => String(m.pin || "").trim().toUpperCase()).filter(Boolean));
    let candidate = suggestNextSequentialPin(sameDay, {
      defaultStart: cleanDay * 100 + Math.max(1, Number(matchNumber) || 1),
      adminPin: this.state.tournament?.settings?.adminPin || ""
    });
    while (blocked.has(candidate)) {
      candidate = suggestNextSequentialPin([...sameDay, { pin: candidate }], {
        defaultStart: cleanDay * 100 + 1,
        adminPin: this.state.tournament?.settings?.adminPin || ""
      });
    }
    return candidate;
  },

  onMatchDayChange() {
    const day = normalizeMatchDay(getElVal("input-match-day", "1"));
    this.populateStartHoleSelect(day, null);
    if (getElVal("edit-match-id")) return;
    const nextNum = this.suggestNextMatchNumber(day);
    setElVal("input-match-number", nextNum);
    setElVal("input-match-pin", this.suggestNextPin(day, nextNum));
    setElVal("input-match-teetime", day >= 2 ? "06:30" : "12:00");
  },

  onMatchFormatChange(preserveManualUp = false) {
    const format = getElVal("input-match-format", "SM");
    const is4B = format === "4B";
    toggleElHidden("row-a2", !is4B);
    toggleElHidden("row-b2", !is4B);
    const a2n = document.getElementById("input-a2-name");
    const a2h = document.getElementById("input-a2-hdc");
    const b2n = document.getElementById("input-b2-name");
    const b2h = document.getElementById("input-b2-hdc");
    if (a2n) a2n.required = is4B;
    if (a2h) a2h.required = is4B;
    if (b2n) b2n.required = is4B;
    if (b2h) b2h.required = is4B;
    this.updateUpPreview(preserveManualUp);
  },

  setManualUpInputs(startingUp) {
    const val = MatchPlayEngine.roundHalf(startingUp);
    const sideEl = document.getElementById("input-starting-up-side");
    const valEl = document.getElementById("input-starting-up-val");
    if (!sideEl || !valEl) return;
    if (val > 0) {
      sideEl.value = "A";
      valEl.value = MatchPlayEngine.formatUp(val);
    } else if (val < 0) {
      sideEl.value = "B";
      valEl.value = MatchPlayEngine.formatUp(Math.abs(val));
    } else {
      sideEl.value = "0";
      valEl.value = "0";
    }
  },

  readManualUpInputs() {
    const side = getElVal("input-starting-up-side", "0");
    const mag = Math.max(0, MatchPlayEngine.roundHalf(getElVal("input-starting-up-val", "0") || 0));
    if (side === "0" || mag === 0) return 0;
    return side === "A" ? mag : -mag;
  },

  renderUpBadgePreview(startingUp) {
    const badge = document.getElementById("preview-up-badge");
    if (!badge) return;
    const sA = this.state.tournament?.settings?.teamAName || "Đội A";
    const sB = this.state.tournament?.settings?.teamBName || "Đội B";
    badge.textContent = MatchPlayEngine.getStartingUpLabel(startingUp, sA, sB);
    if (startingUp > 0) {
      badge.className = "px-3 py-1.5 rounded-xl bg-orange-600 text-white text-xs sm:text-sm font-black shadow-sm";
    } else if (startingUp < 0) {
      badge.className = "px-3 py-1.5 rounded-xl bg-blue-900 text-amber-300 border border-amber-400/50 text-xs sm:text-sm font-black shadow-sm";
    } else {
      badge.className = "px-3 py-1.5 rounded-xl bg-white border border-amber-300 text-xs sm:text-sm font-black text-slate-800";
    }
  },

  onManualUpChange() {
    const sideEl = document.getElementById("input-starting-up-side");
    const valEl = document.getElementById("input-starting-up-val");
    if (!sideEl || !valEl) return;
    if (sideEl.value === "0") valEl.value = "0";
    else if (Number(valEl.value) === 0) valEl.value = "0.5";
    this.renderUpBadgePreview(this.readManualUpInputs());
  },

  resetManualUpToAuto() {
    this.updateUpPreview(false);
  },

  updateUpPreview(preserveManualUp = false) {
    const fmtEl = document.getElementById("input-match-format");
    if (!fmtEl) return;
    const format = fmtEl.value;
    const teamAPlayers = [
      { name: "A1", hdc: Number(getElVal("input-a1-hdc", "0")) || 0 },
      ...(format === "4B" ? [{ name: "A2", hdc: Number(getElVal("input-a2-hdc", "0")) || 0 }] : [])
    ];
    const teamBPlayers = [
      { name: "B1", hdc: Number(getElVal("input-b1-hdc", "0")) || 0 },
      ...(format === "4B" ? [{ name: "B2", hdc: Number(getElVal("input-b2-hdc", "0")) || 0 }] : [])
    ];

    const stratId = MatchPlayEngine.resolveHandicapStrategyId(this.state.tournament?.settings);
    const calc = MatchPlayEngine.calculateStartingUp(
      format,
      teamAPlayers,
      teamBPlayers,
      stratId,
      this.state.tournament?.settings?.matchHandicapConfig
    );

    setElText("preview-hdc-a", `Tổng HDC: ${calc.totalHdcA}`);
    setElText("preview-hdc-b", `Tổng HDC: ${calc.totalHdcB}`);
    setElText("preview-up-formula", calc.formulaText);

    if (!preserveManualUp) {
      this.setManualUpInputs(calc.startingUp);
    }
    this.renderUpBadgePreview(this.readManualUpInputs());
  },

  resetMatchForm(preferredDay) {
    const editEl = document.getElementById("edit-match-id");
    if (!editEl || !this.state.tournament) return;
    const settings = this.state.tournament.settings;
    const daysCount = Math.min(3, Math.max(1, Number(settings.matchDaysCount) || (settings.multiDayMatchPlay ? 2 : 1)));
    const hasMulti = daysCount >= 2;
    const filterDay = ["1", "2", "3"].includes(this.state.adminDayFilter) ? Number(this.state.adminDayFilter) : 1;
    const day = hasMulti ? Math.min(daysCount, normalizeMatchDay(preferredDay || filterDay)) : 1;
    const nextNum = this.suggestNextMatchNumber(day);
    const course = MatchPlayEngine.getCourseForDay(day, settings);

    toggleElHidden("wrap-input-match-day", !hasMulti);
    const optDay3 = document.getElementById("opt-match-day-3");
    if (optDay3) optDay3.hidden = daysCount < 3;

    editEl.value = "";
    setElVal("input-match-day", day);
    setElVal("input-match-format", "SM");
    setElVal("input-match-number", nextNum);
    setElVal("input-match-pin", this.suggestNextPin(day, nextNum));
    setElVal("input-match-teetime", day >= 2 ? "06:30" : "12:00");
    setElVal("input-match-course", course.id);
    this.populateStartHoleSelectForCombo(course.id, course.defaultStartHole);

    ["input-a1-name", "input-a1-hdc", "input-a2-name", "input-a2-hdc", "input-b1-name", "input-b1-hdc", "input-b2-name", "input-b2-hdc"].forEach((id) => {
      setElVal(id, "");
    });

    setElText("admin-match-form-title", "Thêm / Sửa Trận Đấu Đối Kháng");
    setElText("btn-submit-match", "+ Lưu Trận Đấu");
    toggleElHidden("btn-cancel-edit-match", true);
    this.onMatchFormatChange();
  },

  editAdminMatch(matchId) {
    const match = this.state.tournament?.matches?.find((m) => m.id === matchId);
    if (!match || !this.state.tournament) return;

    const matchDay = normalizeMatchDay(match.day);
    const matchCourse = MatchPlayEngine.getCourseForDay(matchDay, this.state.tournament.settings, match);

    setElVal("edit-match-id", match.id);
    setElVal("input-match-day", matchDay);
    setElVal("input-match-format", match.format || "SM");
    setElVal("input-match-number", match.matchNumber || 1);
    setElVal("input-match-pin", match.pin);
    setElVal("input-match-teetime", match.teeTime || "");
    setElVal("input-match-course", matchCourse.id);
    this.populateStartHoleSelectForCombo(matchCourse.id, match.startHole);

    const a1 = match.teamAPlayers[0] || { name: "", hdc: 0 };
    const a2 = match.teamAPlayers[1] || { name: "", hdc: 0 };
    const b1 = match.teamBPlayers[0] || { name: "", hdc: 0 };
    const b2 = match.teamBPlayers[1] || { name: "", hdc: 0 };

    setElVal("input-a1-name", a1.name);
    setElVal("input-a1-hdc", a1.hdc);
    setElVal("input-a2-name", a2.name);
    setElVal("input-a2-hdc", match.format === "4B" ? a2.hdc : "");
    setElVal("input-b1-name", b1.name);
    setElVal("input-b1-hdc", b1.hdc);
    setElVal("input-b2-name", b2.name);
    setElVal("input-b2-hdc", match.format === "4B" ? b2.hdc : "");

    this.setManualUpInputs(match.startingUp);
    this.onMatchFormatChange(true);

    this.state.adminMatchFormOpen = true;
    getAdminUI()?.renderAdminFormCollapsibleState?.(this);
    setElText("admin-match-form-title", `Sửa Trận #${String(match.matchNumber).padStart(2, "0")} (${matchCourse.name})`);
    setElText("btn-submit-match", "💾 Lưu Thay Đổi (Giữ Điểm)");
    toggleElHidden("btn-cancel-edit-match", false);
    document.getElementById("admin-match-form-card")?.scrollIntoView({ behavior: "smooth", block: "start" });
    setTimeout(() => document.getElementById("input-a1-name")?.focus(), 80);
  },

  async saveAdminMatch(event) {
    event.preventDefault();
    if (!this.state.tournament) return;

    const settings = this.state.tournament.settings;
    const editId = getElVal("edit-match-id");
    const day = settings.multiDayMatchPlay ? normalizeMatchDay(getElVal("input-match-day", "1")) : 1;
    const format = getElVal("input-match-format") === "4B" ? "4B" : "SM";
    const matchNumber = parseInt(getElVal("input-match-number", "1"), 10) || 1;
    const pin = getElVal("input-match-pin").trim().toUpperCase().replace(/\s+/g, "");
    const teeTime = getElVal("input-match-teetime").trim();
    const defaultDayCourse = MatchPlayEngine.getCourseForDay(day, settings);
    const courseCombo = normalizeCourseComboId(getElVal("input-match-course", defaultDayCourse.id), defaultDayCourse.id);
    const course = getCourseData(courseCombo);
    const startHole = clampHoleForCombo(getElVal("input-match-starthole", String(course.defaultStartHole)), course.id);

    const a1Name = getElVal("input-a1-name").trim();
    const a1Hdc = Number(getElVal("input-a1-hdc", "0")) || 0;
    const b1Name = getElVal("input-b1-name").trim();
    const b1Hdc = Number(getElVal("input-b1-hdc", "0")) || 0;

    const teamAPlayers = [{ name: a1Name, hdc: a1Hdc }];
    const teamBPlayers = [{ name: b1Name, hdc: b1Hdc }];

    if (format === "4B") {
      const a2Name = getElVal("input-a2-name").trim();
      const a2Hdc = Number(getElVal("input-a2-hdc", "0")) || 0;
      const b2Name = getElVal("input-b2-name").trim();
      const b2Hdc = Number(getElVal("input-b2-hdc", "0")) || 0;
      if (!a2Name || !b2Name) {
        this.showToast("Thể thức 4B cần nhập đủ tên 2 Golfer mỗi đội.");
        return;
      }
      teamAPlayers.push({ name: a2Name, hdc: a2Hdc });
      teamBPlayers.push({ name: b2Name, hdc: b2Hdc });
    }

    const dup = this.state.tournament.matches.find((m) => m.pin.toUpperCase() === pin && m.id !== editId);
    if (dup) {
      this.showToast(`Mã PIN "${pin}" đã trùng với trận #${String(dup.matchNumber).padStart(2, "0")}.`);
      return;
    }

    const finalStartingUp = this.readManualUpInputs();

    try {
      if (editId) {
        const existing = this.state.tournament.matches.find((m) => m.id === editId);
        await DataService.updateMatchMeta(editId, {
          day,
          matchNumber,
          format,
          pin,
          teeTime,
          courseCombo: course.id,
          startHole,
          startHoleExplicit: startHole !== course.defaultStartHole || Boolean(existing?.startHoleExplicit),
          teamAPlayers,
          teamBPlayers,
          startingUp: finalStartingUp
        });
        this.resetMatchForm(day);
        this.showToast("✅ Đã cập nhật trận đấu — 100% điểm các hố giữ nguyên!");
      } else {
        await DataService.upsertMatch({
          id: `d${day}_m${Date.now().toString(36)}`,
          order: day * 100 + matchNumber,
          day,
          matchNumber,
          format,
          pin,
          teeTime,
          courseCombo: course.id,
          startHole,
          startHoleExplicit: startHole !== course.defaultStartHole,
          teamAPlayers,
          teamBPlayers,
          startingUp: finalStartingUp,
          holes: {}
        });
        this.resetMatchForm(day);
        this.showToast(`✅ Đã thêm trận #${String(matchNumber).padStart(2, "0")} (${course.name})!`);
      }
    } catch (err) {
      log.logError(err, { details: { action: "saveAdminMatch" } });
      const msg = err?.message || "Lỗi lưu trận đấu hoặc đồng bộ bảng mã PIN!";
      this.showToast(`⚠️ ${msg}`);
      if (err?.code === "PIN_SYNC_FAILED") {
        await alertAction(this, {
          title: "Cảnh báo đồng bộ mã PIN",
          message: msg
        });
      }
    }
  },

  async deleteAdminMatch(matchId) {
    const target = this.state.tournament?.matches?.find((m) => m.id === matchId);
    if (!target) return;
    if (
      !(await confirmAction(this, {
        title: "Xóa trận đấu",
        message: `Xóa trận #${String(target.matchNumber).padStart(2, "0")}?`,
        confirmText: "Xóa trận",
        tone: "rose",
        icon: "🗑"
      }))
    )
      return;
    this.captureSnapshot(`Tự lưu trước khi xóa #${String(target.matchNumber).padStart(2, "0")}`, true);
    await DataService.deleteMatch(matchId);
    this.showToast("Đã xóa trận đấu!");
  },

  setAdminDayFilter(day) {
    this.state.adminDayFilter = String(day);
    getAdminUI()?.renderAdminMatchesList(this);
  },

  setAdminMatchSearch(val) {
    this.state.adminMatchSearchQuery = String(val == null ? "" : val);
    getAdminUI()?.renderAdminMatchesList(this);
  },

  clearAdminMatchSearch() {
    this.state.adminMatchSearchQuery = "";
    const inp = document.getElementById("admin-match-search-input");
    if (inp) inp.value = "";
    getAdminUI()?.renderAdminMatchesList(this);
  },

  async updateAdminMatchStartHole(matchId, startHoleVal) {
    try {
      await DataService.updateMatchStartHole(matchId, startHoleVal);
      this.showToast(`Đã đổi Hố xuất phát → Hố ${startHoleVal}`);
    } catch (e) {
      this.showToast("Lỗi lưu Hố xuất phát!");
    }
  },

  async toggleDay2Public() {
    if (!this.state.tournament) return;
    const cur = Boolean(this.state.tournament.settings.showDay2Public);
    if (
      !(await confirmAction(this, {
        title: cur ? "Ẩn lịch đấu Ngày 2" : "Công khai Ngày 2",
        message: cur ? "Ẩn lại lịch đấu Ngày 2?" : "Công khai Ngày 2 lên Bảng Tổng Sắp?",
        confirmText: cur ? "Ẩn Ngày 2" : "Công khai",
        tone: "amber",
        icon: cur ? "🔒" : "🌐"
      }))
    )
      return;
    await DataService.updateSettings({ showDay2Public: !cur });
    this.showToast(!cur ? "Đã công khai Ngày 2!" : "Đã ẩn Ngày 2!");
  },

  async syncOfficialDay2Only() {
    if (
      !(await confirmAction(this, {
        title: "Đồng bộ cặp đấu Ngày 2",
        message: "Cập nhật 13 cặp đấu Ngày 2 chuẩn ICT (giữ 100% điểm Ngày 1 & PIN)?",
        confirmText: "Cập nhật",
        tone: "amber",
        icon: "🔄"
      }))
    )
      return;
    this.captureSnapshot("Tự lưu trước khi cập nhật 13 cặp Ngày 2", true);
    const day2Fresh = createOfficialTournament().matches.filter((m) => m.day === 2);
    const count = await DataService.syncOfficialDay2Roster(day2Fresh);
    this.showToast(`✅ Đã đồng bộ ${count} cặp Ngày 2!`);
  },

  toggleAdminPinsVisibility() {
    this.state.showAdminPins = !this.state.showAdminPins;
    getAdminUI()?.renderAll(this);
  }
};
