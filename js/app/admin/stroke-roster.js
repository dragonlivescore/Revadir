/**
 * ============================================================================
 * ADMIN ACTIONS — STROKE PLAY FLIGHT ROSTER CRUD
 * ============================================================================
 */

import {
  getCourseData,
  clampHoleForCombo,
  normalizeCourseComboId
} from "../../config/courses.js";
import {
  StrokePlayEngine,
  AUTO_SYS36_HDC_SENTINEL,
  isAutoSys36Hdc,
  normalizeTeamDivisionCode
} from "../../engines/stroke-play-engine.js";
import { DataService } from "../../services/data-service.js";
import { getAdminUI } from "../helpers.js";
import { confirmAction, alertAction } from "../dialog-helpers.js";
import { createLogger } from "../../utils/logger.js";

const log = createLogger("admin-stroke-roster");

export const adminStrokeRosterMixin = {
  // --- Quản lý Flight Đấu Gậy thủ công (Atomic Dot-Notation & Đa Cụm Sân AB/BC/CA) ---
  updateFlightDraftField(field, val) {
    if (!this.state.flightFormDraft) getAdminUI()?.initStrokeFlightDraft(this, null);
    this.state.flightFormDraft[field] = val;
  },

  onFlightDraftCourseChange(comboId) {
    if (!this.state.flightFormDraft) getAdminUI()?.initStrokeFlightDraft(this, null);
    const clean = normalizeCourseComboId(comboId);
    this.state.flightFormDraft.courseCombo = clean;
    this.state.flightFormDraft.startHole = getCourseData(clean).defaultStartHole;
    getAdminUI()?.renderStrokeFlightForm(this);
  },

  setAdminFlightCourseFilter(courseId) {
    this.state.adminFlightCourseFilter = courseId || "all";
    getAdminUI()?.renderAdminFlightsList(this);
  },

  setAdminFlightSearch(val) {
    this.state.adminFlightSearchQuery = String(val == null ? "" : val);
    getAdminUI()?.renderAdminFlightsList(this);
  },

  clearAdminFlightSearch() {
    this.state.adminFlightSearchQuery = "";
    const inp = document.getElementById("admin-flight-search-input");
    if (inp) inp.value = "";
    getAdminUI()?.renderAdminFlightsList(this);
  },

  updateFlightDraftPlayer(idx, field, val) {
    const p = this.state.flightFormDraft?.players?.[idx];
    if (!p) return;
    if (field === "hdc") {
      const trimmed = String(val ?? "").trim();
      p.hdc = trimmed === "" ? "" : Number(trimmed);
      p.useSystem36 = trimmed === "";
      const optEl = document.getElementById(`flight-draft-autodiv-${idx}`);
      if (optEl) {
        const divisions = StrokePlayEngine.normalizeDivisions(this.state.tournament?.settings?.divisions);
        const autoName =
          trimmed === "" || !Number.isFinite(Number(trimmed))
            ? "Sys36"
            : StrokePlayEngine.resolveDivisionForPlayer("", Number(trimmed), divisions).division.name;
        optEl.textContent = `Tự động (${autoName})`;
      }
    } else {
      p[field] = val;
    }
  },

  addFlightDraftPlayer() {
    if (!this.state.flightFormDraft || this.state.flightFormDraft.players.length >= 5) return;
    this.state.flightFormDraft.players.push({
      id: `p_${Date.now().toString(36)}_${this.state.flightFormDraft.players.length + 1}`,
      name: "",
      vga: "",
      club: "",
      hdc: "",
      divisionId: "",
      teamDivision: ""
    });
    getAdminUI()?.renderStrokeFlightForm(this);
  },

  removeFlightDraftPlayer(idx) {
    if (!this.state.flightFormDraft || this.state.flightFormDraft.players.length <= 1) return;
    this.state.flightFormDraft.players.splice(idx, 1);
    getAdminUI()?.renderStrokeFlightForm(this);
  },

  editAdminFlight(flightId) {
    const fl = this.state.evaluation?.evaluatedFlights?.find((f) => f.id === flightId);
    if (!fl) return;
    this.state.adminFlightFormOpen = true;
    getAdminUI()?.initStrokeFlightDraft(this, fl);
    getAdminUI()?.renderStrokeFlightForm(this);
    getAdminUI()?.renderAdminFormCollapsibleState?.(this);
    document.getElementById("admin-stroke-flight-form-card")?.scrollIntoView({ behavior: "smooth", block: "start" });
    setTimeout(() => document.getElementById("input-flight-name")?.focus(), 80);
  },

  cancelEditFlight() {
    getAdminUI()?.initStrokeFlightDraft(this, null);
    getAdminUI()?.renderStrokeFlightForm(this);
  },

  async saveAdminFlight(event) {
    event.preventDefault();
    if (!this.state.tournament || !this.state.flightFormDraft) return;
    const fd = this.state.flightFormDraft;
    const settings = this.state.tournament.settings;
    const pin = String(fd.pin || "").trim().toUpperCase().replace(/\s+/g, "");
    const validPlayers = fd.players
      .map((p) => {
        const blankSys36 = isAutoSys36Hdc(p.hdc, p.useSystem36);
        return {
          id: p.id,
          name: String(p.name || "").trim(),
          vga: String(p.vga || "").trim(),
          club: String(p.club || "").trim(),
          hdc: blankSys36 ? AUTO_SYS36_HDC_SENTINEL : Math.round(Number(p.hdc) || 0),
          divisionId: String(p.divisionId || "").trim(),
          teamDivision: normalizeTeamDivisionCode(p.teamDivision),
          excluded: Boolean(p.excluded === true)
        };
      })
      .filter((p) => p.name.length > 0);

    if (validPlayers.length === 0) {
      this.showToast("Vui lòng nhập tên ít nhất 1 Golfer trong Flight!");
      return;
    }
    if (!pin) {
      this.showToast("Vui lòng nhập Mã PIN Caddie cho Flight!");
      return;
    }
    if (pin === String(settings.adminPin || "8386").toUpperCase()) {
      this.showToast("Mã PIN Flight không được trùng với Mã PIN Admin!");
      return;
    }
    const dup = this.state.tournament.flights.find((f) => f.pin.toUpperCase() === pin && f.id !== fd.editId);
    if (dup) {
      this.showToast(`Mã PIN "${pin}" đã được dùng cho ${dup.flightName}. Hãy chọn mã khác!`);
      return;
    }

    const flCombo = normalizeCourseComboId(fd.courseCombo || settings.courseCombo);
    const flCourse = getCourseData(flCombo);
    const startHole = clampHoleForCombo(fd.startHole, flCombo);

    try {
      if (fd.editId) {
        const existing = this.state.tournament.flights.find((f) => f.id === fd.editId);
        await DataService.updateFlightMeta(fd.editId, {
          flightNumber: existing?.flightNumber || fd.flightNumber,
          flightName: String(fd.flightName || "").trim() || existing?.flightName,
          pin,
          teeTime: String(fd.teeTime || "").trim(),
          courseCombo: flCombo,
          startHole,
          startHoleExplicit: startHole !== flCourse.defaultStartHole,
          players: validPlayers
        });
        getAdminUI()?.initStrokeFlightDraft(this, null);
        getAdminUI()?.renderStrokeFlightForm(this);
        this.showToast("✅ Đã cập nhật Flight nguyên tử — 100% điểm các hố được giữ nguyên!");
      } else {
        const newFlight = {
          id: `fl_${Date.now().toString(36)}`,
          order: fd.flightNumber,
          day: 1,
          flightNumber: fd.flightNumber,
          flightName: String(fd.flightName || "").trim(),
          pin,
          teeTime: String(fd.teeTime || "").trim(),
          courseCombo: flCombo,
          startHole,
          startHoleExplicit: startHole !== flCourse.defaultStartHole,
          players: validPlayers,
          scores: {}
        };
        await DataService.upsertFlight(newFlight);
        getAdminUI()?.initStrokeFlightDraft(this, null);
        getAdminUI()?.renderStrokeFlightForm(this);
        this.showToast(`✅ Đã thêm ${newFlight.flightName} (${flCourse.name} • ${validPlayers.length} Golfer)!`);
      }
    } catch (err) {
      log.logError(err, { details: { action: "saveAdminFlight" } });
      const msg = err?.message || "Lỗi lưu Flight hoặc đồng bộ bảng mã PIN!";
      this.showToast(`⚠️ ${msg}`);
      if (err?.code === "PIN_SYNC_FAILED") {
        await alertAction(this, {
          title: "Cảnh báo đồng bộ mã PIN",
          message: msg
        });
      }
    }
  },

  async deleteAdminFlight(flightId) {
    const target = this.state.tournament?.flights?.find((f) => f.id === flightId);
    if (!target) return;
    if (
      !(await confirmAction(this, {
        title: "Xóa Flight",
        message: `Xóa nhóm "${target.flightName}"?`,
        confirmText: "Xóa nhóm",
        tone: "rose",
        icon: "🗑"
      }))
    )
      return;
    this.captureSnapshot(`Tự lưu trước khi xóa ${target.flightName}`, true);
    await DataService.deleteFlight(flightId);
    if (this.state.flightFormDraft?.editId === flightId) {
      this.cancelEditFlight();
    }
    this.showToast(`Đã xóa ${target.flightName}!`);
  },

  async updateAdminFlightStartHole(flightId, startHoleVal) {
    try {
      await DataService.updateFlightStartHole(flightId, startHoleVal);
      this.showToast(`Đã cập nhật Hố xuất phát → Hố ${startHoleVal}`);
    } catch (e) {
      this.showToast("Lỗi lưu Hố xuất phát!");
    }
  },

  // --- Đổi Golfer giữa 2 Flight (giữ nguyên VGA, CLB, HDC, Bảng & Điểm hố) ---
  openSwapGolfersModal(sourceFlightId = "", sourcePlayerId = "") {
    const flights = this.state.evaluation?.evaluatedFlights || [];
    if (flights.length < 2) {
      this.showToast("Cần ít nhất 2 Flight để đổi Golfer giữa các nhóm đấu!");
      return;
    }

    const srcFl = flights.find((f) => f.id === sourceFlightId) || flights[0];
    const tgtFl = flights.find((f) => f.id !== srcFl.id) || flights[1];
    const srcPlayer =
      (srcFl.players || []).find((p) => p.id === sourcePlayerId) ||
      (srcFl.players || [])[0];
    const tgtPlayer = (tgtFl.players || [])[0];

    this.state.swapGolfersModal = {
      open: true,
      submitting: false,
      sourceFlightId: srcFl.id,
      sourcePlayerId: srcPlayer?.id || "",
      targetFlightId: tgtFl.id,
      targetPlayerId: tgtPlayer?.id || ""
    };
    getAdminUI()?.renderSwapGolfersModal(this);
  },

  closeSwapGolfersModal() {
    if (this.state.swapGolfersModal) {
      this.state.swapGolfersModal.open = false;
      this.state.swapGolfersModal.submitting = false;
    }
    const modal = document.getElementById("modal-swap-golfers");
    if (modal) modal.classList.add("hidden");
  },

  updateSwapGolfersField(field, value) {
    const st = this.state.swapGolfersModal;
    if (!st || !st.open) return;
    const flights = this.state.evaluation?.evaluatedFlights || [];
    st[field] = String(value || "");

    if (field === "sourceFlightId") {
      const srcFl = flights.find((f) => f.id === st.sourceFlightId) || flights[0];
      st.sourcePlayerId = srcFl?.players?.[0]?.id || "";
      if (st.targetFlightId === st.sourceFlightId) {
        const altFl = flights.find((f) => f.id !== st.sourceFlightId);
        st.targetFlightId = altFl?.id || "";
        st.targetPlayerId = altFl?.players?.[0]?.id || "";
      }
    } else if (field === "targetFlightId") {
      const tgtFl = flights.find((f) => f.id === st.targetFlightId);
      st.targetPlayerId = tgtFl?.players?.[0]?.id || "";
    }

    getAdminUI()?.renderSwapGolfersModal(this);
  },

  async confirmSwapGolfers() {
    const st = this.state.swapGolfersModal;
    if (!st || !st.open || st.submitting) return;
    const isMoveOnly = st.targetPlayerId === "__MOVE__";
    const targetPid = isMoveOnly ? "" : st.targetPlayerId;

    st.submitting = true;
    getAdminUI()?.renderSwapGolfersModal(this);

    try {
      const srcFl = this.state.tournament?.flights?.find((f) => f.id === st.sourceFlightId);
      const tgtFl = this.state.tournament?.flights?.find((f) => f.id === st.targetFlightId);
      this.captureSnapshot(
        `Tự lưu trước khi đổi Golfer (${srcFl?.flightName || "Flight 1"} ↔ ${tgtFl?.flightName || "Flight 2"})`,
        true
      );

      const res = await DataService.swapFlightPlayers(
        st.sourceFlightId,
        st.sourcePlayerId,
        st.targetFlightId,
        targetPid
      );

      const editingId = this.state.flightFormDraft?.editId;
      if (editingId && res.removedEmptySourceFlight && editingId === res.sourceFlightId) {
        this.cancelEditFlight();
      } else if (editingId && (editingId === res.sourceFlightId || editingId === res.targetFlightId)) {
        const refreshed = this.state.evaluation?.evaluatedFlights?.find((f) => f.id === editingId);
        if (refreshed) {
          getAdminUI()?.initStrokeFlightDraft(this, refreshed);
          getAdminUI()?.renderStrokeFlightForm(this);
        }
      }

      this.closeSwapGolfersModal();
      const crossNote =
        res.droppedCrossCourseHoles > 0
          ? ` (lưu ý: bỏ ${res.droppedCrossCourseHoles} hố không thuộc cụm sân mới)`
          : "";
      if (res.mode === "move") {
        const removedNote = res.removedEmptySourceFlight
          ? ` (đã xóa ${res.sourceFlightName} trống)`
          : "";
        this.showToast(
          `✅ Đã chuyển ${res.sourcePlayerName} từ ${res.sourceFlightName} ➔ ${res.targetFlightName}!${removedNote}${crossNote}`
        );
      } else {
        this.showToast(
          `✅ Đã đổi ${res.sourcePlayerName} (${res.sourceFlightName}) ⇄ ${res.targetPlayerName} (${res.targetFlightName})!${crossNote}`
        );
      }
    } catch (err) {
      log.logError(err, { details: { action: "confirmSwapGolfers" } });
      st.submitting = false;
      getAdminUI()?.renderSwapGolfersModal(this);
      this.showToast(`⚠️ ${err?.userMessage || err?.message || "Lỗi đổi Golfer giữa 2 Flight!"}`);
    }
  }
};
