/**
 * ============================================================================
 * ADMIN ACTIONS — TRANG NHẬP / SỬA ĐIỂM THỦ CÔNG TOÀN MÀN HÌNH (ĐẤU GẬY)
 * ============================================================================
 * - Chạy trên view độc lập `#view-admin-score-entry` (hỗ trợ URL hash `#score-entry`).
 * - Hỗ trợ sửa trực tiếp Tên Golfer, HDC (tự động phân bảng nếu chưa chọn tay bảng),
 *   Bảng thủ công và nút tích OB (ẩn khỏi BXH chính, đưa vào mục Golfer không tính điểm).
 * - Lưu gộp toàn bộ thay đổi điểm của 1 Flight qua `DataService.setFlightBulkScores()`
 *   (1 lần ghi nguyên tử lên Firebase + 1 bản ghi Audit Log gom nhóm).
 * - Thay thế 100% hộp thoại trình duyệt bằng Modal xác nhận giữa màn hình (`showConfirmDialog`).
 */

import { getCourseData, normalizeCourseComboId } from "../../config/courses.js";
import { AUTO_SYS36_HDC_SENTINEL, isStrokePlayFormat } from "../../engines/stroke-play-engine.js";
import { DataService } from "../../services/data-service.js";
import { getAdminUI, loadAdminUI } from "../helpers.js";
import { createLogger } from "../../utils/logger.js";
import {
  buildBulkHolePatches,
  clonePlayerMeta,
  cloneScores,
  computeFlightProgress,
  diffPlayerMeta,
  diffScores,
  findSuspiciousCells,
  mergeLivePlayerMetaIntoDraft,
  mergeLiveScoresIntoDraft,
  moveCell,
  reduceCellKey,
  searchFlightsAndGolfers
} from "../../ui/admin/score-entry-model.js";

const log = createLogger("admin-score-entry");

function sortedFlights(app) {
  const list = Array.isArray(app.state.tournament?.flights) ? [...app.state.tournament.flights] : [];
  return list.sort((a, b) => (Number(a.flightNumber) || 0) - (Number(b.flightNumber) || 0));
}

function courseOf(app, flight) {
  const settings = app.state.tournament?.settings || {};
  return getCourseData(normalizeCourseComboId(flight.courseCombo || settings.courseCombo));
}

/** Ô trống đầu tiên của nhóm (ưu tiên golfer đang tính điểm, bỏ qua OB khi tự chọn mặc định). */
function firstEmptyCell(flight, draft, course, preferPlayerIdx = -1) {
  const players = flight.players || [];
  if (preferPlayerIdx >= 0 && players[preferPlayerIdx]) {
    const pid = players[preferPlayerIdx].id;
    for (let i = 0; i < course.holes.length; i++) {
      if (!draft[pid]?.[String(course.holes[i].holeNumber)]) return { p: preferPlayerIdx, i };
    }
    return { p: preferPlayerIdx, i: 0 };
  }
  for (let pass = 0; pass < 2; pass++) {
    for (let p = 0; p < players.length; p++) {
      if (pass === 0 && players[p].excluded) continue;
      for (let i = 0; i < course.holes.length; i++) {
        if (!draft[players[p].id]?.[String(course.holes[i].holeNumber)]) return { p, i };
      }
    }
  }
  const firstActiveIdx = players.findIndex((p) => !p.excluded);
  return { p: firstActiveIdx >= 0 ? firstActiveIdx : 0, i: 0 };
}

function syncHashForScoreEntry(active, flightId = "") {
  if (typeof window === "undefined" || !window.history?.replaceState) return;
  const baseUrl = `${window.location.pathname}${window.location.search || ""}`;
  if (active) {
    const targetHash = flightId ? `#score-entry/${encodeURIComponent(flightId)}` : "#score-entry";
    if (window.location.hash !== targetHash) {
      window.history.replaceState(window.history.state || {}, "", `${baseUrl}${targetHash}`);
    }
  } else if (String(window.location.hash || "").startsWith("#score-entry")) {
    window.history.replaceState(window.history.state || {}, "", baseUrl);
  }
}

export const adminScoreEntryActionsMixin = {
  /** Kiểm tra còn điểm hoặc thông tin golfer chưa lưu trên trang Nhập Điểm Tay hay không. */
  hasUnsavedScoreEntryWork() {
    const st = this.state?.scoreEntry;
    return Boolean(st && st.open && (st.dirty || st.saving));
  },

  _recomputeScoreEntryDirty(flight) {
    const st = this.state.scoreEntry;
    if (!st || !flight) return { scoreDiff: null, metaDiff: null };
    const course = courseOf(this, flight);
    const scoreDiff = diffScores(cloneScores(flight), st.draft, course, st.baseline);
    const metaDiff = diffPlayerMeta(clonePlayerMeta(flight), st.playerDrafts, st.playerBaseline);
    st.hasMetaChanges = metaDiff.hasChanges;
    st.dirty = scoreDiff.changedCells > 0 || metaDiff.hasChanges;
    return { scoreDiff, metaDiff };
  },

  // ---------------------------------------------------------------- mở / đóng trang riêng
  async openScoreEntry(flightId = "") {
    if (!this.state.adminUnlocked && !this.state.systemAdminLoggedIn) {
      this._pendingOpenScoreEntryFlightId = flightId || "__default__";
      this.openPinModal("admin");
      return;
    }
    if (!isStrokePlayFormat(this.state.tournament?.settings?.formatType)) {
      this.showToast("Trang Nhập Điểm Tay hiện chỉ hỗ trợ giải Đấu Gậy (Stroke Play).");
      return;
    }
    try {
      await loadAdminUI();
    } catch (err) {
      log.logError(err, { details: { action: "openScoreEntry" } });
      this.showToast("⚠️ Không tải được giao diện Nhập Điểm Tay. Kiểm tra mạng!");
      return;
    }

    const flights = sortedFlights(this);
    if (flights.length === 0) {
      this.showToast("Chưa có Flight nào. Hãy thêm Flight hoặc nhập danh sách từ Excel trước.");
      return;
    }

    const settings = this.state.tournament?.settings || {};
    const target =
      flights.find((f) => f.id === flightId) ||
      flights.find((f) => !computeFlightProgress(f, settings).isComplete) ||
      flights[0];

    const prev = this.state.scoreEntry || {};
    this.state.scoreEntry = {
      open: true,
      flightId: target.id,
      draft: {},
      baseline: {},
      playerDrafts: [],
      playerBaseline: [],
      hasMetaChanges: false,
      quick: prev.quick !== false,
      active: { p: 0, i: 0 },
      pendingTens: false,
      pendingOrigin: "",
      gridNeedsRefreshOnMetaBlur: false,
      fresh: true,
      dirty: false,
      saving: false,
      needReason: false,
      reason: "",
      searchQuery: "",
      statusFilter: prev.statusFilter || "all",
      courseFilter: prev.courseFilter || "all",
      helpOpen: false
    };

    this._scoreEntryLoadFlight(target.id);
    this.navigate("score-entry");
    syncHashForScoreEntry(true, target.id);
    this._scoreEntryBindOnce();

    const searchInput = document.getElementById("se-search-input");
    if (searchInput) searchInput.value = "";

    const ui = getAdminUI();
    ui?.renderScoreEntryPage(this);
    ui?.focusScoreEntryCell(this);
  },

  /** Rời trang Nhập Điểm Tay sang view đích (`admin` hoặc `leaderboard`). */
  async closeScoreEntry(targetView = "admin", force = false) {
    const st = this.state.scoreEntry;
    if (!st?.open) {
      if (this.state.view === "score-entry") {
        syncHashForScoreEntry(false);
        this.navigate(targetView);
      }
      return true;
    }
    if (st.saving && !force) {
      this.showToast("Đang lưu dữ liệu lên máy chủ, vui lòng chờ giây lát…");
      return false;
    }
    if (st.dirty && !force) {
      const ok = await this.showConfirmDialog({
        title: "Rời trang Nhập Điểm Tay?",
        message: "Nhóm hiện tại vẫn còn thay đổi CHƯA LƯU. Bạn muốn rời đi và bỏ các thay đổi chưa lưu?",
        confirmText: "Rời trang & bỏ nháp",
        cancelText: "Ở lại lưu",
        tone: "amber",
        icon: "⚠️"
      });
      if (!ok) return false;
    }
    st.open = false;
    st.dirty = false;
    st.hasMetaChanges = false;
    st.pendingTens = false;
    st.needReason = false;
    st.reason = "";
    syncHashForScoreEntry(false);
    if (targetView) {
      this.navigate(targetView);
    }
    return true;
  },

  /** Nạp điểm & thông tin golfer đang lưu của 1 nhóm vào bản nháp + bản chụp. */
  _scoreEntryLoadFlight(flightId, preferPlayerIdx = -1) {
    const st = this.state.scoreEntry;
    const flight = sortedFlights(this).find((f) => f.id === flightId);
    if (!st || !flight) return;
    st.flightId = flightId;
    st.baseline = cloneScores(flight);
    st.draft = cloneScores(flight);
    st.playerBaseline = clonePlayerMeta(flight);
    st.playerDrafts = clonePlayerMeta(flight);
    st.hasMetaChanges = false;
    st.dirty = false;
    st.needReason = false;
    st.reason = "";
    st.pendingTens = false;
    st.pendingOrigin = "";
    st.gridNeedsRefreshOnMetaBlur = false;
    st.fresh = true;
    st.active = firstEmptyCell(flight, st.draft, courseOf(this, flight), preferPlayerIdx);
    const reasonHost = document.getElementById("se-reason-bar");
    if (reasonHost) reasonHost.innerHTML = "";
  },

  /**
   * Gọi khi dữ liệu giải đấu cập nhật từ Firebase/local (Caddie nhập điểm, Admin mở khóa, đổi OB…).
   * Hợp nhất realtime các ô/trường chưa đụng tới và giữ nguyên con trỏ đang gõ.
   */
  refreshScoreEntryIfOpen() {
    const st = this.state.scoreEntry;
    if (!st?.open || st.saving || this.state.view !== "score-entry") return;
    const ui = getAdminUI();
    if (!ui) return;

    const flights = sortedFlights(this);
    let flight = flights.find((f) => f.id === st.flightId);
    if (!flight) {
      if (flights.length > 0) {
        this._scoreEntryLoadFlight(flights[0].id);
        flight = flights[0];
        syncHashForScoreEntry(true, flight.id);
      } else {
        ui.renderScoreEntryPage(this);
        return;
      }
    }

    const course = courseOf(this, flight);
    const liveScores = cloneScores(flight);
    const liveMeta = clonePlayerMeta(flight);

    const mergedMeta = mergeLivePlayerMetaIntoDraft(liveMeta, st.playerDrafts, st.playerBaseline);
    st.playerDrafts = mergedMeta.playerDrafts;
    st.playerBaseline = mergedMeta.playerBaseline;
    st.hasMetaChanges = mergedMeta.hasMetaChanges;

    const mergedScores = mergeLiveScoresIntoDraft(liveScores, st.draft, st.baseline, course, flight.players || []);
    st.draft = mergedScores.draft;
    st.baseline = mergedScores.baseline;
    st.dirty = mergedScores.dirty || mergedMeta.hasMetaChanges;
    if (!mergedScores.dirty) st.needReason = false;

    const activeEl = document.activeElement;
    const hadCellFocus = Boolean(activeEl?.closest?.("#se-grid [data-se-cell]"));
    const typingInMeta = Boolean(activeEl?.closest?.("[data-se-meta-name], [data-se-meta-hdc], [data-se-meta-div]"));
    const typingInSearch = activeEl?.id === "se-search-input";
    const typingInReason = activeEl?.id === "se-reason";

    ui.renderScoreEntryTopbar(this);
    ui.renderScoreEntrySidebarFilters(this);
    ui.renderScoreEntrySidebarList(this);
    ui.renderScoreEntryMainHeader(this);
    ui.renderScoreEntryLockBanner(this);
    if (!typingInMeta) {
      st.gridNeedsRefreshOnMetaBlur = false;
      ui.renderScoreEntryGrid(this);
    } else {
      st.gridNeedsRefreshOnMetaBlur = true;
    }
    if (!typingInReason) {
      ui.renderScoreEntryReasonBar(this);
    }
    ui.renderScoreEntryFooter(this);

    if (hadCellFocus && !typingInSearch && !typingInReason && !typingInMeta) {
      ui.focusScoreEntryCell(this);
    }
  },

  // ---------------------------------------------------------------- sửa trực tiếp Tên / HDC / Bảng & OB
  _scoreEntryUpdatePlayerMeta(pIdx, field, rawVal) {
    const st = this.state.scoreEntry;
    if (!st?.open || st.saving) return;
    const p = st.playerDrafts?.[pIdx];
    const flight = sortedFlights(this).find((f) => f.id === st.flightId);
    if (!p || !flight) return;

    if (field === "name") {
      p.name = String(rawVal ?? "");
    } else if (field === "hdc") {
      const trimmed = String(rawVal ?? "").trim();
      if (trimmed === "") {
        p.hdc = AUTO_SYS36_HDC_SENTINEL;
      } else {
        const parsed = Number(trimmed);
        if (Number.isFinite(parsed)) {
          p.hdc = Math.max(-10, Math.min(60, Math.round(parsed)));
        }
      }
      // Lưu ý: nếu p.divisionId === "" -> tự động phân bảng theo HDC mới;
      // nếu p.divisionId !== "" (đã chọn bảng tay) -> giữ nguyên bảng đã chọn.
    } else if (field === "divisionId") {
      p.divisionId = String(rawVal || "").trim();
    }

    this._recomputeScoreEntryDirty(flight);
    getAdminUI()?.patchScoreEntryPlayerMeta(this, pIdx);
  },

  async scoreEntryToggleOB(pIdx, nextExcluded, checkboxEl = null) {
    const st = this.state.scoreEntry;
    if (!st?.open || st.saving) return;
    const flight = sortedFlights(this).find((f) => f.id === st.flightId);
    const pDraft = st.playerDrafts?.[pIdx];
    const pSaved = flight?.players?.find((x) => x.id === pDraft?.id);
    if (!flight || !pDraft || !pSaved) return;

    const lock = getAdminUI()?.getScoreEntryLock(this, flight) || { isLocked: false, reason: "", label: "" };
    if (lock.reason === "official" || lock.reason === "archived") {
      if (checkboxEl) checkboxEl.checked = Boolean(pDraft.excluded);
      this.showToast(`🔒 ${lock.label}`);
      return;
    }

    const targetState = Boolean(nextExcluded);
    // Giữ trạng thái checkbox cũ trong lúc chờ người dùng xác nhận trên dialog giữa màn hình
    if (checkboxEl) checkboxEl.checked = Boolean(pDraft.excluded);

    const displayName = String(pDraft.name || pSaved.name || "Golfer").trim();
    const ok = await this.showConfirmDialog(
      targetState
        ? {
            title: "Đánh dấu OB (Không tính điểm giải)",
            message: `Ẩn "${displayName}" khỏi Bảng Xếp Hạng chính và đưa xuống danh sách Golfer không tính điểm giải ở cuối bảng?`,
            details: [
              "Toàn bộ điểm số đã nhập của Golfer vẫn được giữ nguyên (không bị xóa).",
              "Có thể bỏ tích OB bất cứ lúc nào để tính điểm và xếp hạng trở lại."
            ],
            confirmText: "Xác nhận OB",
            cancelText: "Hủy",
            tone: "rose",
            icon: "🚫"
          }
        : {
            title: "Bỏ dấu OB (Tính điểm lại)",
            message: `Khôi phục "${displayName}" trở lại Bảng Xếp Hạng chính và tiếp tục tính điểm giải?`,
            confirmText: "Tính điểm lại",
            cancelText: "Hủy",
            tone: "emerald",
            icon: "✓"
          }
    );

    if (!ok) {
      if (checkboxEl) checkboxEl.checked = Boolean(pDraft.excluded);
      return;
    }

    st.saving = true;
    const ui = getAdminUI();
    ui?.renderScoreEntryFooter(this);

    try {
      const latestFlight = sortedFlights(this).find((f) => f.id === flight.id) || flight;
      const updatedPlayers = clonePlayerMeta(latestFlight).map((pl) =>
        pl.id === pSaved.id ? { ...pl, excluded: targetState } : pl
      );
      await DataService.updateFlightMeta(latestFlight.id, { players: updatedPlayers });

      if (st.playerDrafts[pIdx]) st.playerDrafts[pIdx].excluded = targetState;
      if (st.playerBaseline[pIdx]) st.playerBaseline[pIdx].excluded = targetState;
    } catch (err) {
      log.logError(err, { details: { action: "scoreEntryToggleOB", flightId: flight.id, playerId: pSaved.id } });
      st.saving = false;
      ui?.renderScoreEntryPage(this);
      this.showToast(`⚠️ Không thể cập nhật trạng thái OB: ${err?.userMessage || err?.message || "lỗi kết nối"}`);
      return;
    }

    st.saving = false;
    const refreshedFlight = sortedFlights(this).find((f) => f.id === flight.id) || flight;
    this._recomputeScoreEntryDirty(refreshedFlight);
    ui?.renderScoreEntryPage(this);
    this.showToast(
      targetState
        ? `🚫 Đã đánh dấu OB cho ${displayName} — đã ẩn khỏi BXH chính.`
        : `✅ Đã bỏ dấu OB cho ${displayName} — đã tính điểm lại trên BXH.`
    );
  },

  // ---------------------------------------------------------------- chuyển nhóm & lọc sidebar
  async scoreEntryGoToFlight(flightId, opts = {}) {
    const st = this.state.scoreEntry;
    if (!st?.open || !flightId) return false;
    if (flightId === st.flightId) {
      if (typeof opts.preferPlayerIdx === "number" && opts.preferPlayerIdx >= 0) {
        const flight = sortedFlights(this).find((f) => f.id === flightId);
        if (flight) {
          st.active = firstEmptyCell(flight, st.draft, courseOf(this, flight), opts.preferPlayerIdx);
          st.pendingTens = false;
          st.fresh = true;
          const ui = getAdminUI();
          ui?.renderScoreEntryGrid(this);
          ui?.focusScoreEntryCell(this);
        }
      }
      return true;
    }

    if (st.dirty) {
      if (!opts.autoSave) {
        const okSave = await this.showConfirmDialog({
          title: "Lưu thay đổi trước khi chuyển nhóm?",
          message: "Nhóm hiện tại có điểm hoặc thông tin golfer chưa lưu. Lưu lại rồi chuyển sang nhóm mới?",
          confirmText: "Lưu & chuyển nhóm",
          cancelText: "Ở lại nhóm này",
          tone: "emerald",
          icon: "💾"
        });
        if (!okSave) {
          getAdminUI()?.renderScoreEntryMainHeader(this);
          return false;
        }
      }
      const ok = await this.scoreEntrySave();
      if (!ok) {
        getAdminUI()?.renderScoreEntryMainHeader(this);
        return false;
      }
    }

    this._scoreEntryLoadFlight(flightId, typeof opts.preferPlayerIdx === "number" ? opts.preferPlayerIdx : -1);
    syncHashForScoreEntry(true, flightId);
    const ui = getAdminUI();
    ui?.renderScoreEntryPage(this);
    ui?.focusScoreEntryCell(this);
    this._scoreEntryScrollSelectedIntoView();
    return true;
  },

  async scoreEntryStep(delta) {
    const st = this.state.scoreEntry;
    if (!st?.open || st.saving) return;
    const flights = sortedFlights(this);
    const idx = flights.findIndex((f) => f.id === st.flightId);
    const next = flights[idx + delta];
    if (!next) return;
    await this.scoreEntryGoToFlight(next.id, { autoSave: true });
  },

  async scoreEntryNextIncomplete() {
    const st = this.state.scoreEntry;
    if (!st?.open || st.saving) return;
    const flights = sortedFlights(this);
    if (flights.length === 0) return;
    const settings = this.state.tournament?.settings || {};
    const curIdx = flights.findIndex((f) => f.id === st.flightId);

    for (let step = 1; step <= flights.length; step++) {
      const candidate = flights[(curIdx + step) % flights.length];
      if (!computeFlightProgress(candidate, settings).isComplete) {
        if (candidate.id === st.flightId) {
          this.showToast("Nhóm hiện tại là nhóm duy nhất còn thiếu điểm.");
          return;
        }
        await this.scoreEntryGoToFlight(candidate.id, { autoSave: true });
        return;
      }
    }
    this.showToast("🎉 Tất cả các nhóm đã nhập đủ 18 hố!");
  },

  async scoreEntryResetDraft() {
    const st = this.state.scoreEntry;
    if (!st?.open || st.saving || !st.dirty) return;
    const ok = await this.showConfirmDialog({
      title: "Hoàn tác bản nháp nhóm hiện tại?",
      message: "Khôi phục toàn bộ điểm và thông tin Golfer chưa lưu của nhóm này về dữ liệu đang lưu trên hệ thống?",
      confirmText: "Hoàn tác nháp",
      cancelText: "Hủy",
      tone: "amber",
      icon: "↩"
    });
    if (!ok) return;
    this._scoreEntryLoadFlight(st.flightId);
    const ui = getAdminUI();
    ui?.renderScoreEntryPage(this);
    ui?.focusScoreEntryCell(this);
    this.showToast("↩ Đã khôi phục về dữ liệu đang lưu của nhóm.");
  },

  scoreEntrySetStatusFilter(status) {
    const st = this.state.scoreEntry;
    if (!st) return;
    st.statusFilter = ["all", "incomplete", "complete"].includes(status) ? status : "all";
    const ui = getAdminUI();
    ui?.renderScoreEntrySidebarFilters(this);
    ui?.renderScoreEntrySidebarList(this);
  },

  scoreEntrySetCourseFilter(courseId) {
    const st = this.state.scoreEntry;
    if (!st) return;
    st.courseFilter = courseId || "all";
    const ui = getAdminUI();
    ui?.renderScoreEntrySidebarFilters(this);
    ui?.renderScoreEntrySidebarList(this);
  },

  // ---------------------------------------------------------------- tìm tên golfer tức thời
  scoreEntryFocusSearch() {
    const input = document.getElementById("se-search-input");
    if (input) {
      input.focus();
      input.select();
    }
  },

  scoreEntrySearch(query) {
    const st = this.state.scoreEntry;
    if (!st) return;
    st.searchQuery = String(query || "");
    const clearBtn = document.getElementById("se-search-clear");
    if (clearBtn) clearBtn.classList.toggle("hidden", !st.searchQuery.trim());
    getAdminUI()?.renderScoreEntrySidebarList(this);
  },

  scoreEntryClearSearch(refocusGrid = false) {
    const st = this.state.scoreEntry;
    if (!st) return;
    st.searchQuery = "";
    const input = document.getElementById("se-search-input");
    if (input) input.value = "";
    const clearBtn = document.getElementById("se-search-clear");
    if (clearBtn) clearBtn.classList.add("hidden");
    const ui = getAdminUI();
    ui?.renderScoreEntrySidebarList(this);
    if (refocusGrid) ui?.focusScoreEntryCell(this);
    else input?.focus();
  },

  scoreEntryPickFirstSearch() {
    const st = this.state.scoreEntry;
    if (!st?.open) return;
    const res = searchFlightsAndGolfers(sortedFlights(this), st.searchQuery || "", {
      settings: this.state.tournament?.settings || {},
      statusFilter: st.statusFilter || "all",
      courseFilter: st.courseFilter || "all"
    });
    if (res.matchedGolfers.length > 0) {
      const top = res.matchedGolfers[0];
      this.scoreEntryPickGolfer(top.flightId, top.playerId);
    } else if (res.filteredFlights.length > 0) {
      this.scoreEntryGoToFlight(res.filteredFlights[0].flight.id, { autoSave: true });
    }
  },

  async scoreEntryPickGolfer(flightId, playerId) {
    const st = this.state.scoreEntry;
    if (!st?.open) return;
    const targetFlight = sortedFlights(this).find((f) => f.id === flightId);
    const pIdx = (targetFlight?.players || []).findIndex((p) => p.id === playerId);
    const moved = await this.scoreEntryGoToFlight(flightId, {
      autoSave: true,
      preferPlayerIdx: pIdx >= 0 ? pIdx : 0
    });
    if (!moved) return;

    const card = document.querySelector(`#se-grid [data-se-player-card="${pIdx}"]`);
    if (card) {
      card.scrollIntoView({ block: "nearest", behavior: "smooth" });
      card.classList.add("ring-2", "ring-emerald-500");
      setTimeout(() => card.classList.remove("ring-2", "ring-emerald-500"), 900);
    }
  },

  // ---------------------------------------------------------------- lưu gộp 1 lần duy nhất (điểm + thông tin golfer)
  async scoreEntrySave() {
    const st = this.state.scoreEntry;
    if (!st?.open || st.saving) return false;
    const ui = getAdminUI();
    const flight = sortedFlights(this).find((f) => f.id === st.flightId);
    if (!flight) return false;

    const wasPending = Boolean(st.pendingTens);
    st.pendingTens = false;
    st.pendingOrigin = "";
    if (wasPending) {
      ui.patchScoreEntryAfterKey(this, st.active, st.active, -1);
    }

    const course = courseOf(this, flight);
    const lock = ui.getScoreEntryLock(this, flight);
    if (lock.reason === "official" || lock.reason === "archived") {
      this.showToast(`🔒 ${lock.label}`);
      return false;
    }

    // Kiểm tra tên golfer không bị xóa trắng & ô HDC không lỗi cú pháp trước khi diff
    const emptyNameIdx = (st.playerDrafts || []).findIndex((p) => !String(p.name || "").trim());
    if (emptyNameIdx >= 0) {
      this.showToast("⚠️ Tên Golfer không được để trống!");
      document.querySelector(`#se-grid [data-se-meta-name="${emptyNameIdx}"]`)?.focus();
      return false;
    }
    const hdcInputs = document.querySelectorAll("#se-grid [data-se-meta-hdc]");
    for (const inp of hdcInputs) {
      if (inp.validity?.badInput) {
        this.showToast("⚠️ Giá trị HDC không hợp lệ — vui lòng nhập số nguyên hoặc để trống (Sys36).");
        inp.focus();
        return false;
      }
    }

    let diff = diffScores(cloneScores(flight), st.draft, course, st.baseline);
    let metaDiff = diffPlayerMeta(clonePlayerMeta(flight), st.playerDrafts, st.playerBaseline);

    if (diff.changedCells === 0 && !metaDiff.hasChanges) {
      st.dirty = false;
      st.hasMetaChanges = false;
      st.needReason = false;
      st.reason = "";
      ui.renderScoreEntryPage(this);
      ui.focusScoreEntryCell(this);
      return true;
    }

    if (diff.changedCells > 0 && lock.isLocked) {
      this.showToast(`🔒 ${lock.label} — hãy mở khóa trước khi lưu điểm.`);
      return false;
    }

    // Cảnh báo điểm bất thường bằng Modal giữa màn hình
    if (diff.changedCells > 0) {
      const touched = new Set(diff.holes.flatMap((h) => Object.keys(h.patch).map((pid) => `${pid}:${h.holeNumber}`)));
      const playersForWarn = metaDiff.hasChanges ? metaDiff.updatedPlayers : flight.players || [];
      const suspicious = findSuspiciousCells(st.draft, course, playersForWarn).filter((w) =>
        touched.has(`${w.pid}:${w.holeNumber}`)
      );
      if (suspicious.length > 0) {
        const details = suspicious
          .slice(0, 8)
          .map((w) => `${w.name} — Hố ${w.holeNumber}: ${w.value} gậy${w.kind === "ace" ? " (Hole-in-One)" : ""}`);
        const okSuspicious = await this.showConfirmDialog({
          title: "Kiểm tra lại điểm bất thường",
          message: "Có ô điểm bất thường so với Par chuẩn. Bạn đã đối chiếu kỹ phiếu giấy chưa?",
          details,
          confirmText: "Đúng rồi, lưu luôn",
          cancelText: "Quay lại kiểm tra",
          tone: "amber",
          icon: "⚠️"
        });
        if (!okSuspicious) return false;
      }
    }

    // Tính lại diff với dữ liệu live mới nhất sau khi đóng hộp thoại xác nhận (tránh ghi đè cập nhật vừa đến)
    const freshFlight = sortedFlights(this).find((f) => f.id === flight.id) || flight;
    diff = diffScores(cloneScores(freshFlight), st.draft, course, st.baseline);
    metaDiff = diffPlayerMeta(clonePlayerMeta(freshFlight), st.playerDrafts, st.playerBaseline);

    const reason = String(st.reason || "").trim();
    if (diff.modifiesExisting && reason.length < 2) {
      st.needReason = true;
      ui.renderScoreEntryReasonBar(this);
      document.getElementById("se-reason")?.focus();
      this.showToast("Bạn đang sửa/xóa điểm đã lưu — vui lòng nhập lý do (≥2 ký tự) rồi bấm Lưu.");
      return false;
    }

    st.saving = true;
    ui.renderScoreEntryFooter(this);
    ui.renderScoreEntryGrid(this);

    let scoreRes = null;
    try {
      if (metaDiff.hasChanges) {
        await DataService.updateFlightMeta(flight.id, { players: metaDiff.updatedPlayers });
      }
      if (diff.changedCells > 0) {
        const holePatches = buildBulkHolePatches(diff);
        const saveOptions = diff.modifiesExisting
          ? { auditSource: "admin_correction", auditReason: reason }
          : {};
        scoreRes = await DataService.setFlightBulkScores(flight.id, holePatches, saveOptions);
      }
    } catch (err) {
      log.logError(err, { details: { action: "scoreEntrySave", flightId: flight.id } });
      st.saving = false;
      const latestAfterErr = sortedFlights(this).find((f) => f.id === flight.id) || flight;
      if (metaDiff.hasChanges) {
        st.playerBaseline = clonePlayerMeta(latestAfterErr);
      }
      this._recomputeScoreEntryDirty(latestAfterErr);
      ui.renderScoreEntryFooter(this);
      ui.renderScoreEntryGrid(this);
      this.showToast(`⚠️ Lưu thất bại: ${err?.userMessage || err?.message || "lỗi không xác định"}`);
      return false;
    }

    st.saving = false;
    const latestFlight = sortedFlights(this).find((f) => f.id === flight.id) || flight;
    st.baseline = cloneScores(latestFlight);
    st.draft = cloneScores(latestFlight);
    st.playerBaseline = clonePlayerMeta(latestFlight);
    st.playerDrafts = clonePlayerMeta(latestFlight);
    st.hasMetaChanges = false;
    st.dirty = false;
    st.needReason = false;
    st.reason = "";
    const reasonHost = document.getElementById("se-reason-bar");
    if (reasonHost) reasonHost.innerHTML = "";

    ui.renderScoreEntryPage(this);
    ui.focusScoreEntryCell(this);

    const numLabel = String(flight.flightNumber).padStart(3, "0");
    const summaryBits = [];
    if (diff.changedCells > 0) summaryBits.push(`${diff.changedCells} ô (${diff.holes.length} hố)`);
    if (metaDiff.hasChanges) summaryBits.push(`thông tin ${metaDiff.changedPlayers} golfer`);
    const baseMsg = `✅ Đã lưu ${summaryBits.join(" & ")} — Nhóm ${numLabel}`;
    this.showToast(
      scoreRes?.queuedOffline
        ? `${baseMsg} (đã xếp hàng đợi ngoại tuyến)`
        : scoreRes?.auditWarning
          ? `${baseMsg} · ⚠️ Audit chưa ghi đủ`
          : baseMsg
    );
    return true;
  },

  scoreEntrySetReason(value) {
    const st = this.state.scoreEntry;
    if (st) st.reason = String(value || "");
  },

  scoreEntrySetQuick(on) {
    const st = this.state.scoreEntry;
    if (!st) return;
    st.quick = Boolean(on);
    st.pendingTens = false;
    getAdminUI()?.focusScoreEntryCell(this);
  },

  scoreEntryToggleHelp() {
    const st = this.state.scoreEntry;
    if (!st) return;
    st.helpOpen = !st.helpOpen;
    const ui = getAdminUI();
    ui?.renderScoreEntryHelp(this);
    ui?.focusScoreEntryCell(this);
  },

  async scoreEntryUnlock() {
    const st = this.state.scoreEntry;
    if (!st?.flightId) return;
    await this.requestAdminUnlockEntity(st.flightId);
    const ui = getAdminUI();
    ui?.renderScoreEntryLockBanner(this);
    ui?.renderScoreEntryGrid(this);
    ui?.renderScoreEntryFooter(this);
    ui?.focusScoreEntryCell(this);
  },

  scoreEntryOpenAuditModal() {
    if (typeof this.openAuditModal === "function") {
      this.openAuditModal();
    }
  },

  async scoreEntryOpenSetup() {
    const closed = await this.closeScoreEntry("admin");
    if (!closed) return;
    this.state.openAdminAccordion = "setup";
    getAdminUI()?.renderAccordionsState?.(this);
    const el = document.getElementById("admin-setup-card");
    if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
  },

  _scoreEntryScrollSelectedIntoView() {
    const st = this.state.scoreEntry;
    if (!st?.flightId) return;
    const items = document.querySelectorAll("#se-sidebar-list [data-se-select-flight]");
    for (const el of items) {
      if (el.dataset.seSelectFlight === st.flightId) {
        el.scrollIntoView({ block: "nearest", behavior: "smooth" });
        break;
      }
    }
  },

  // ---------------------------------------------------------------- sự kiện chuột & bàn phím
  /** Gắn Event Delegation 1 lần cho toàn bộ `#view-admin-score-entry`. */
  _scoreEntryBindOnce() {
    const viewEl = document.getElementById("view-admin-score-entry");
    if (!viewEl || viewEl.dataset.seBound === "1") return;
    viewEl.dataset.seBound = "1";

    viewEl.addEventListener("keydown", (e) => this._scoreEntryOnViewKeydown(e));

    viewEl.addEventListener("input", (e) => {
      const target = e.target;
      if (!target) return;
      if (target.id === "se-search-input") {
        this.scoreEntrySearch(target.value);
        return;
      }
      if (target.dataset?.seMetaName !== undefined) {
        this._scoreEntryUpdatePlayerMeta(Number(target.dataset.seMetaName), "name", target.value);
        return;
      }
      if (target.dataset?.seMetaHdc !== undefined) {
        if (target.validity?.badInput) return;
        this._scoreEntryUpdatePlayerMeta(Number(target.dataset.seMetaHdc), "hdc", target.value);
      }
    });

    viewEl.addEventListener("focusout", (e) => {
      const target = e.target;
      const st = this.state.scoreEntry;
      if (!st?.open || !target) return;

      if (target.dataset?.seCell !== undefined && st.pendingTens) {
        st.pendingTens = false;
        st.pendingOrigin = "";
        getAdminUI()?.patchScoreEntryAfterKey(this, st.active, st.active, -1);
        return;
      }

      if (target.dataset?.seMetaHdc !== undefined) {
        if (target.validity?.badInput) {
          this.showToast("⚠️ HDC không hợp lệ — hãy nhập số nguyên hoặc để trống (Sys36).");
        } else if (String(target.value || "").trim() !== "") {
          const p = st.playerDrafts?.[Number(target.dataset.seMetaHdc)];
          if (p && p.hdc > -900) target.value = String(p.hdc);
        }
      }

      if (
        (target.dataset?.seMetaName !== undefined ||
          target.dataset?.seMetaHdc !== undefined ||
          target.dataset?.seMetaDiv !== undefined) &&
        st.gridNeedsRefreshOnMetaBlur
      ) {
        st.gridNeedsRefreshOnMetaBlur = false;
        setTimeout(() => {
          const activeNow = document.activeElement;
          const stillInMeta = Boolean(
            activeNow?.closest?.("[data-se-meta-name], [data-se-meta-hdc], [data-se-meta-div]")
          );
          if (!stillInMeta && this.state.scoreEntry?.open && !this.state.scoreEntry.saving) {
            getAdminUI()?.renderScoreEntryGrid(this);
          }
        }, 0);
      }
    });

    viewEl.addEventListener("change", (e) => {
      const target = e.target;
      if (!target) return;
      if (target.dataset?.seMetaDiv !== undefined) {
        this._scoreEntryUpdatePlayerMeta(Number(target.dataset.seMetaDiv), "divisionId", target.value);
        return;
      }
      if (target.dataset?.seMetaOb !== undefined) {
        this.scoreEntryToggleOB(Number(target.dataset.seMetaOb), target.checked, target);
      }
    });

    viewEl.addEventListener("click", (e) => {
      const target = e.target;
      if (!target || typeof target.closest !== "function") return;

      const golferBtn = target.closest("[data-se-pick-golfer]");
      if (golferBtn) {
        this.scoreEntryPickGolfer(golferBtn.dataset.flightId || "", golferBtn.dataset.playerId || "");
        return;
      }

      const flightBtn = target.closest("[data-se-select-flight]");
      if (flightBtn) {
        this.scoreEntryGoToFlight(flightBtn.dataset.seSelectFlight || "", { autoSave: false });
        return;
      }

      const statusBtn = target.closest("[data-se-status-filter]");
      if (statusBtn) {
        this.scoreEntrySetStatusFilter(statusBtn.dataset.seStatusFilter || "all");
        return;
      }

      const courseBtn = target.closest("[data-se-course-filter]");
      if (courseBtn) {
        this.scoreEntrySetCourseFilter(courseBtn.dataset.seCourseFilter || "all");
        return;
      }

      const cell = target.closest("[data-se-cell]");
      if (cell) {
        const st = this.state.scoreEntry;
        if (!st) return;
        const p = Number(cell.dataset.p);
        const i = Number(cell.dataset.i);
        const prevPos = st.active ? { ...st.active } : null;
        if (prevPos && prevPos.p === p && prevPos.i === i) {
          st.fresh = true;
          if (st.pendingTens) {
            st.pendingTens = false;
            st.pendingOrigin = "";
            getAdminUI()?.patchScoreEntryAfterKey(this, prevPos, prevPos, -1);
          }
          return;
        }
        st.active = { p, i };
        st.pendingTens = false;
        st.pendingOrigin = "";
        st.fresh = true;
        const ui = getAdminUI();
        ui?.patchScoreEntryAfterKey(this, prevPos, st.active, -1);
        ui?.focusScoreEntryCell(this);
      }
    });
  },

  /** Xử lý phím tắt toàn trang (gọi từ global `keydown` trong `main.js` khi đang ở view `score-entry`). */
  _scoreEntryOnGlobalKeydown(e) {
    const st = this.state.scoreEntry;
    if (!st?.open || this.state.view !== "score-entry") return false;
    if (
      this.state.confirmDialogOpen ||
      this.state.auditModalOpen ||
      this.state.engineModalOpen ||
      this.state.opsDashboardOpen ||
      this.state.officialExportModalOpen ||
      this.state.htmlExportModalOpen ||
      this.state.scorecardScan?.open ||
      !document.getElementById("modal-scorecard-scan")?.classList.contains("hidden") ||
      !document.getElementById("modal-pin")?.classList.contains("hidden")
    ) {
      return false;
    }

    if ((e.ctrlKey || e.metaKey) && (e.key === "s" || e.key === "S")) {
      e.preventDefault();
      this.scoreEntrySave();
      return true;
    }
    if (((e.ctrlKey || e.metaKey) && (e.key === "k" || e.key === "K")) || e.key === "F2") {
      e.preventDefault();
      this.scoreEntryFocusSearch();
      return true;
    }
    if ((e.ctrlKey || e.metaKey) && (e.key === "ArrowRight" || e.key === "ArrowLeft")) {
      e.preventDefault();
      this.scoreEntryStep(e.key === "ArrowRight" ? 1 : -1);
      return true;
    }
    if (e.key === "Escape") {
      if (document.activeElement?.id === "se-search-input") {
        e.preventDefault();
        if ((st.searchQuery || "").trim()) this.scoreEntryClearSearch(false);
        else getAdminUI()?.focusScoreEntryCell(this);
        return true;
      }
      if (st.pendingTens) {
        e.preventDefault();
        st.pendingTens = false;
        st.pendingOrigin = "";
        getAdminUI()?.patchScoreEntryAfterKey(this, st.active, st.active, -1);
        return true;
      }
      if (st.helpOpen) {
        e.preventDefault();
        this.scoreEntryToggleHelp();
        return true;
      }
    }
    return false;
  },

  _scoreEntryOnViewKeydown(e) {
    const st = this.state.scoreEntry;
    if (!st?.open || this.state.confirmDialogOpen) return;

    if (e.target?.id === "se-search-input") {
      if (e.key === "Enter") {
        e.preventDefault();
        this.scoreEntryPickFirstSearch();
      }
      return;
    }

    // Bấm Enter trong ô Tên / HDC -> nhảy thẳng sang ô điểm trống đầu tiên của chính Golfer đó
    if (e.key === "Enter" && (e.target?.dataset?.seMetaName !== undefined || e.target?.dataset?.seMetaHdc !== undefined)) {
      e.preventDefault();
      const pIdx = Number(e.target.dataset.seMetaName ?? e.target.dataset.seMetaHdc);
      const flight = sortedFlights(this).find((f) => f.id === st.flightId);
      if (flight && Number.isFinite(pIdx) && pIdx >= 0) {
        const prevPos = st.active ? { ...st.active } : null;
        const nextPos = firstEmptyCell(flight, st.draft, courseOf(this, flight), pIdx);
        st.active = nextPos;
        st.pendingTens = false;
        st.pendingOrigin = "";
        st.fresh = true;
        const ui = getAdminUI();
        ui?.patchScoreEntryAfterKey(this, prevPos, nextPos, -1);
        ui?.focusScoreEntryCell(this);
      }
      return;
    }

    const cellEl = e.target.closest?.("[data-se-cell]");
    if (!cellEl) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;

    const flight = sortedFlights(this).find((f) => f.id === st.flightId);
    if (!flight) return;
    const players = Array.isArray(st.playerDrafts) && st.playerDrafts.length > 0 ? st.playerDrafts : flight.players || [];
    const course = courseOf(this, flight);
    const pos = { p: Number(cellEl.dataset.p), i: Number(cellEl.dataset.i) };
    const player = players[pos.p];
    const hole = course.holes[pos.i];
    if (!player || !hole) return;

    const ui = getAdminUI();
    const lock = ui.getScoreEntryLock(this, flight);
    const readOnly = lock.isLocked || st.saving;

    // Shift+Tab: lùi ô trong cùng golfer, không xóa gì
    if (e.key === "Tab" && e.shiftKey) {
      e.preventDefault();
      const dest = moveCell(pos, "prev", players.length);
      if (dest) {
        this._scoreEntryMoveTo(pos, dest);
      } else if (st.pendingTens) {
        st.pendingTens = false;
        st.pendingOrigin = "";
        ui.patchScoreEntryAfterKey(this, pos, pos, -1);
      }
      return;
    }

    const holeKey = String(hole.holeNumber);
    const current = st.draft[player.id]?.[holeKey] ?? null;
    const isActive = st.active?.p === pos.p && st.active?.i === pos.i;
    const res = reduceCellKey(
      {
        value: current,
        pendingTens: isActive && st.pendingTens,
        pendingOrigin: isActive ? st.pendingOrigin : "",
        fresh: isActive && st.fresh
      },
      e.key,
      { quick: st.quick }
    );
    if (!res.handled) return;
    e.preventDefault();

    const isNavigation = ["left", "right", "up", "down"].includes(res.move) || e.key === "Enter" || e.key === "Tab";
    if (readOnly && !isNavigation) {
      if (/^[0-9]$/.test(e.key) || e.key === "Delete" || e.key === "Backspace" || e.key === "-" || e.key === "x" || e.key === "X") {
        this.showToast(lock.isLocked ? `🔒 ${lock.label}` : "Đang lưu, vui lòng chờ…");
      }
      return;
    }

    const valueChanged = res.value !== current;
    if (valueChanged) {
      if (!st.draft[player.id]) st.draft[player.id] = {};
      if (res.value === null) delete st.draft[player.id][holeKey];
      else st.draft[player.id][holeKey] = res.value;
      const { scoreDiff } = this._recomputeScoreEntryDirty(flight);
      if (scoreDiff && !scoreDiff.modifiesExisting && st.needReason) {
        st.needReason = false;
        ui.renderScoreEntryReasonBar(this);
      }
    }

    st.active = pos;
    st.pendingTens = res.pendingTens;
    st.pendingOrigin = res.pendingOrigin || "";
    st.fresh = res.fresh;

    if (res.move) {
      const dest = moveCell(pos, res.move, players.length);
      if (dest) {
        st.active = dest;
        st.pendingTens = false;
        st.pendingOrigin = "";
        st.fresh = true;
      } else if (res.move === "next") {
        st.pendingTens = false;
        st.pendingOrigin = "";
        st.fresh = true;
        const hasMorePlayers = pos.p < players.length - 1;
        this.showToast(
          hasMorePlayers
            ? `Đã hết 18 hố của ${player.name} — bấm chuột hoặc phím ↓ để sang golfer tiếp theo.`
            : `Đã hết 18 hố của ${player.name} — bấm Lưu nhóm (Ctrl+S) hoặc Ctrl+→ sang nhóm kế.`
        );
      }
    }

    ui.patchScoreEntryAfterKey(this, pos, st.active, valueChanged ? pos.p : -1);
    ui.focusScoreEntryCell(this);
  },

  _scoreEntryMoveTo(prevPos, dest) {
    const st = this.state.scoreEntry;
    if (!st || !dest) return;
    st.active = dest;
    st.pendingTens = false;
    st.pendingOrigin = "";
    st.fresh = true;
    const ui = getAdminUI();
    ui?.patchScoreEntryAfterKey(this, prevPos, dest, -1);
    ui?.focusScoreEntryCell(this);
  }
};
