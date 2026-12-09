/**
 * Đăng nhập Quản trị hệ thống, Trang Quản lý giải đấu (Dashboard) & Modal Tạo giải mới.
 */

import {
  COURSE_COMBO_ORDER,
  getCourseData,
  normalizeCourseComboId,
  normalizeActiveCourseCombos
} from "../config/courses.js";
import { DEFAULT_AUTO_LOCK_DELAY_SECONDS } from "../engines/match-play-engine.js";
import { StrokePlayEngine, isStrokePlayFormat } from "../engines/stroke-play-engine.js";
import {
  DataService,
  createBlankTournament,
  sanitizeTournamentSlug,
  formatDateRangeVN
} from "../services/data-service.js";
import {
  getAdminUI,
  loadAdminUI,
  setElVal,
  getElVal,
  setElText,
  toggleElHidden
} from "./helpers.js";
import { ERROR_CODES } from "../utils/errors.js";
import { createLogger } from "../utils/logger.js";

const log = createLogger("dashboard");

export const dashboardActionsMixin = {
  async openSystemLoginModal() {
    if (this.state.systemAdminLoggedIn) {
      this.openSystemDashboard();
      return;
    }
    try {
      await loadAdminUI();
    } catch (err) {
      log.logError(err, { code: ERROR_CODES.MODULE_LOAD_FAILED, details: { modal: "system-login" } });
      this.showToast("⚠️ Không tải được hộp thoại đăng nhập. Kiểm tra mạng!");
      return;
    }
    const modal = document.getElementById("modal-system-login");
    const userEl = document.getElementById("sys-login-username");
    const passEl = document.getElementById("sys-login-password");
    const errEl = document.getElementById("sys-login-error");
    if (!modal || !userEl || !passEl) return;

    if (!userEl.value) userEl.value = "admin";
    passEl.value = "";
    if (errEl) {
      errEl.textContent = "";
      errEl.classList.add("hidden");
    }
    modal.classList.remove("hidden");
    setTimeout(() => passEl.focus(), 60);
  },

  closeSystemLoginModal() {
    toggleElHidden("modal-system-login", true);
  },

  async submitSystemLogin(event) {
    event.preventDefault();
    const userVal = getElVal("sys-login-username", "").trim();
    const passVal = getElVal("sys-login-password", "").trim();
    const errEl = document.getElementById("sys-login-error");
    const btnEl = document.getElementById("btn-sys-login-submit");

    if (errEl) errEl.classList.add("hidden");
    if (btnEl) {
      btnEl.disabled = true;
      btnEl.textContent = "Đang xác thực...";
    }

    try {
      const res = await DataService.verifySystemAdminLogin(userVal, passVal);
      if (res && res.ok) {
        this._saveSystemAdminSession(res.username);
        this.closeSystemLoginModal();
        this.renderPortalAuthButtons();
        this.openSystemDashboard();
        this.showToast("✅ Đăng nhập quản trị hệ thống thành công!");
      } else if (errEl) {
        errEl.textContent = res?.error || "Sai Email/tài khoản hoặc mật khẩu quản trị!";
        errEl.classList.remove("hidden");
        document.getElementById("sys-login-password")?.select();
      }
    } catch (err) {
      if (errEl) {
        errEl.textContent = err?.message || "Lỗi xác thực đăng nhập. Vui lòng thử lại!";
        errEl.classList.remove("hidden");
      }
    } finally {
      if (btnEl) {
        btnEl.disabled = false;
        btnEl.textContent = "Đăng Nhập Hệ Thống";
      }
    }
  },

  async openSystemDashboard() {
    if (!this.state.systemAdminLoggedIn) {
      this.openSystemLoginModal();
      return;
    }
    this.flushAllPendingCaddieDrafts();
    this.clearCaddieLockTimer();
    this.closeOpsDashboard?.();
    this.closeAuditModal?.();
    DataService.disconnectTournament();
    this.state.currentSlug = "";
    this.state.tournament = null;
    this.state.evaluation = null;
    this._pendingOpenViewAfterLoad = null;

    if (window.history?.pushState) {
      window.history.pushState({ dashboard: true }, "", "/#dashboard");
    }
    document.title = "Quản Lý Giải Đấu • Dragon Golf Links";
    this.navigate("dashboard");
    try {
      await loadAdminUI();
    } catch (err) {
      log.logError(err, { code: ERROR_CODES.MODULE_LOAD_FAILED, details: { view: "dashboard" } });
      this.showToast("⚠️ Không tải được giao diện Quản lý giải đấu. Kiểm tra mạng!");
      return;
    }
    setElText("dashboard-admin-user", this.state.systemAdminUsername || "admin");
    this.refreshSystemDashboard();
  },

  async refreshSystemDashboard() {
    try {
      await loadAdminUI();
    } catch (err) {
      log.logError(err, { code: ERROR_CODES.MODULE_LOAD_FAILED, details: { action: "refreshSystemDashboard" } });
      return;
    }
    setElText("dashboard-admin-user", this.state.systemAdminUsername || "admin");
    const listEl = document.getElementById("dashboard-tournaments-list");
    if (listEl) {
      listEl.innerHTML = `<div class="col-span-full py-10 text-center text-xs sm:text-sm font-semibold text-slate-500">Đang tải danh sách giải đấu từ máy chủ...</div>`;
    }
    try {
      // Đọc 1 lượt duy nhất từ system_config/tournaments_index; lần đầu trống tự seed 1 giải mẫu ict-teamcup (không ghi đè dữ liệu cũ)
      const list = await DataService.loadTournamentsIndex({ seedIctIfFirstTime: true });
      this.state.tournamentsIndex = Array.isArray(list) ? list : [];
    } catch (e) {
      log.logError(e, { details: { action: "loadTournamentsIndex" } });
      this.state.tournamentsIndex = [];
    }
    this.renderDashboardTournaments();
  },

  renderDashboardTournaments() {
    getAdminUI()?.renderDashboardList(this);
  },

  async copyTournamentLink(slug) {
    const clean = sanitizeTournamentSlug(slug);
    if (!clean) return;
    const fullUrl = window.location.protocol.startsWith("http")
      ? `${window.location.origin}/${encodeURIComponent(clean)}`
      : `/${clean}`;
    try {
      await navigator.clipboard.writeText(fullUrl);
      this.showToast(`📋 Đã copy link giải: ${fullUrl}`);
    } catch (e) {
      window.prompt("Copy đường dẫn giải đấu:", fullUrl);
    }
  },

  async toggleTournamentPublicOnPortal(slug) {
    const clean = sanitizeTournamentSlug(slug);
    const target = (this.state.tournamentsIndex || []).find((t) => t.slug === clean);
    if (!target) return;

    const nextPublic = !Boolean(target.isPublicOnPortal);
    target.isPublicOnPortal = nextPublic;
    this.renderDashboardTournaments();

    try {
      const updated = await DataService.upsertTournamentIndexEntry(
        clean,
        { isPublicOnPortal: nextPublic },
        this.state.tournamentsIndex
      );
      this.state.tournamentsIndex = updated;
      this.renderDashboardTournaments();
      this.showToast(
        nextPublic
          ? `🌐 Đã bật công khai "${target.name}" trên Trang chủ (/)!`
          : `🔒 Đã ẩn "${target.name}" khỏi Trang chủ (vẫn truy cập được qua /${clean}).`
      );
    } catch (err) {
      target.isPublicOnPortal = !nextPublic;
      this.renderDashboardTournaments();
      this.showToast("Lỗi lưu trạng thái công khai! Kiểm tra mạng hoặc Rules Firestore.");
    }
  },

  openTournamentAdminBySlug(slug) {
    const clean = sanitizeTournamentSlug(slug);
    if (!clean) return;
    this.state.adminUnlocked = true;
    this.state.openAdminAccordion = "setup";
    this.openTournamentSlug(clean, { pushHistory: true, targetView: "admin" });
  },

  async deleteTournamentBySlug(slug) {
    const clean = sanitizeTournamentSlug(slug);
    const target = (this.state.tournamentsIndex || []).find((t) => t.slug === clean);
    if (!target) return;

    const typed = window.prompt(
      `⚠️ XÓA VĨNH VIỄN GIẢI ĐẤU:\n"${target.name}" (/${clean})\n\nToàn bộ bảng điểm, danh sách Golfer và đường dẫn /${clean} sẽ bị xóa khỏi hệ thống.\n\nGõ chính xác slug "${clean}" để xác nhận xóa:`,
      ""
    );
    if (typed === null) return;
    if (String(typed).trim().toLowerCase() !== clean.toLowerCase()) {
      this.showToast(`Đã hủy xóa — bạn cần gõ chính xác "${clean}" để xác nhận!`);
      return;
    }

    try {
      const remaining = await DataService.deleteTournamentCompletely(clean, this.state.tournamentsIndex);
      this.state.tournamentsIndex = remaining;
      this.renderDashboardTournaments();
      this.renderPortalPublicTournaments();
      this.showToast(`🗑 Đã xóa hoàn toàn giải "${target.name}" (/${clean})!`);
    } catch (err) {
      log.logError(err, { details: { action: "deleteTournamentBySlug", slug: clean } });
      this.showToast("Lỗi khi xóa giải đấu! Vui lòng kiểm tra kết nối mạng.");
    }
  },

  // --- Luồng "+ Tạo Giải Đấu Mới" hoàn toàn độc lập từ view-dashboard ---
  async openCreateTournamentModal() {
    if (!this.state.systemAdminLoggedIn) {
      this.openSystemLoginModal();
      return;
    }
    let ui;
    try {
      ui = await loadAdminUI();
    } catch (err) {
      log.logError(err, { code: ERROR_CODES.MODULE_LOAD_FAILED, details: { modal: "create-tournament" } });
      this.showToast("⚠️ Không tải được hộp thoại tạo giải đấu. Kiểm tra mạng!");
      return;
    }
    ui.initCreateTournamentDraft(this);
    ui.renderCreateTournamentModal(this);
    toggleElHidden("modal-create-tournament", false);
    document.body.style.overflow = "hidden";
    setTimeout(() => document.getElementById("ct-input-name")?.focus(), 60);
  },

  closeCreateTournamentModal() {
    toggleElHidden("modal-create-tournament", true);
    if (!this.state.openScorecardId && !this.state.engineModalOpen) {
      document.body.style.overflow = "";
    }
  },

  onCreateTournamentNameInput(val) {
    if (!this.state.createTournamentDraft) getAdminUI()?.initCreateTournamentDraft(this);
    const d = this.state.createTournamentDraft;
    d.name = String(val || "");
    if (!d.slugManuallyEdited) {
      d.slug = sanitizeTournamentSlug(d.name);
      setElVal("ct-input-slug", d.slug);
    }
    getAdminUI()?.updateCreateSlugValidationUI(this);
  },

  onCreateTournamentSlugInput(val) {
    if (!this.state.createTournamentDraft) getAdminUI()?.initCreateTournamentDraft(this);
    const d = this.state.createTournamentDraft;
    d.slugManuallyEdited = true;
    d.slug = sanitizeTournamentSlug(val);
    getAdminUI()?.updateCreateSlugValidationUI(this);
  },

  updateCreateDraftField(key, val, rerender = false) {
    if (!this.state.createTournamentDraft) getAdminUI()?.initCreateTournamentDraft(this);
    this.state.createTournamentDraft[key] = val;
    if (rerender) getAdminUI()?.renderCreateTournamentModal(this);
  },

  toggleCreateCourseCombo(comboId) {
    if (!this.state.createTournamentDraft) getAdminUI()?.initCreateTournamentDraft(this);
    const d = this.state.createTournamentDraft;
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
    if (!d.multiDayMatchPlay) d.day1CourseCombo = next[0];
    getAdminUI()?.renderCreateTournamentModal(this);
  },

  selectAllCreateCourses() {
    if (!this.state.createTournamentDraft) getAdminUI()?.initCreateTournamentDraft(this);
    this.state.createTournamentDraft.activeCourseCombos = [...COURSE_COMBO_ORDER];
    this.state.createTournamentDraft.courseCombo = "AB";
    getAdminUI()?.renderCreateTournamentModal(this);
  },

  onCreateFormatTypeChange(formatType) {
    if (!this.state.createTournamentDraft) getAdminUI()?.initCreateTournamentDraft(this);
    const d = this.state.createTournamentDraft;
    d.formatType = formatType;
    if (formatType === "match_scratch") d.matchHandicapRule = "scratch";
    else if (formatType === "match_up_cap") d.matchHandicapRule = "up_headstart";
    getAdminUI()?.renderCreateTournamentModal(this);
  },

  onCreateMatchStrategyChange(strategyId) {
    if (!this.state.createTournamentDraft) getAdminUI()?.initCreateTournamentDraft(this);
    const d = this.state.createTournamentDraft;
    d.matchHandicapRule = strategyId;
    d.formatType = strategyId === "scratch" ? "match_scratch" : "match_up_cap";
    getAdminUI()?.renderCreateTournamentModal(this);
  },

  onCreateMatchDaysChange(daysVal) {
    if (!this.state.createTournamentDraft) getAdminUI()?.initCreateTournamentDraft(this);
    const d = this.state.createTournamentDraft;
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
    getAdminUI()?.renderCreateTournamentModal(this);
  },

  updateCreateDivision(idx, field, val) {
    const divs = this.state.createTournamentDraft?.divisions;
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
      getAdminUI()?.renderCreateTournamentModal(this);
    }
  },

  addCreateDivision() {
    if (!this.state.createTournamentDraft) getAdminUI()?.initCreateTournamentDraft(this);
    const divs = this.state.createTournamentDraft.divisions;
    const nextLetter = String.fromCharCode(65 + divs.length);
    divs.push({
      id: `div_${Date.now().toString(36)}`,
      name: divs.length === 3 ? "Nữ" : nextLetter,
      minHdc: 0,
      maxHdc: 36,
      negCutLimit: -3
    });
    getAdminUI()?.renderCreateTournamentModal(this);
  },

  removeCreateDivision(idx) {
    const divs = this.state.createTournamentDraft?.divisions;
    if (!divs || divs.length <= 1) return;
    divs.splice(idx, 1);
    getAdminUI()?.renderCreateTournamentModal(this);
  },

  updateCreatePrize(field, val) {
    if (!this.state.createTournamentDraft) getAdminUI()?.initCreateTournamentDraft(this);
    if (field === "divisionPrizesCount") {
      this.state.createTournamentDraft.prizeConfig.divisionPrizesCount = Number(val) === 2 ? 2 : 3;
    } else {
      this.state.createTournamentDraft.prizeConfig[field] = Boolean(val);
    }
  },

  async submitCreateTournament(event) {
    event.preventDefault();
    if (!this.state.createTournamentDraft) return;
    const d = this.state.createTournamentDraft;

    const name = String(d.name || "").trim();
    const cleanSlug = sanitizeTournamentSlug(d.slug || name);
    if (!name) {
      this.showToast("Vui lòng nhập Tên giải đấu!");
      return;
    }
    if (!cleanSlug) {
      this.showToast("Đường dẫn (Slug URL) không hợp lệ — chỉ dùng chữ không dấu, số và gạch ngang!");
      return;
    }

    const dupInList = (this.state.tournamentsIndex || []).some((t) => t.slug === cleanSlug);
    if (dupInList) {
      this.showToast(`⚠️ Đường dẫn "/${cleanSlug}" đã tồn tại! Hãy chọn slug khác.`);
      getAdminUI()?.updateCreateSlugValidationUI(this);
      return;
    }

    const submitBtn = document.getElementById("btn-ct-submit");
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = "Đang khởi tạo giải đấu...";
    }

    try {
      const existsRemote = await DataService.tournamentExistsOnServer(cleanSlug);
      if (existsRemote) {
        this.showToast(`⚠️ Document "tournaments/${cleanSlug}" đã tồn tại trên Server! Hãy đổi slug khác.`);
        return;
      }

      const activeCombos = normalizeActiveCourseCombos(d.activeCourseCombos, d.courseCombo);
      const startDate = String(d.startDate || "").trim();
      const endDate = String(d.endDate || startDate || "").trim();
      const dateRangeText = formatDateRangeVN(startDate, endDate);
      const courseLabel =
        activeCombos.length > 1
          ? activeCombos.map((id) => `Sân ${id}`).join(" + ")
          : getCourseData(activeCombos[0]).fullLabel;
      const autoSubtitle = dateRangeText
        ? `Dragon Golf Links • ${dateRangeText} • ${courseLabel}`
        : `Dragon Golf Links • ${courseLabel}`;

      const cleanAutoLockSec = Math.max(
        0,
        Math.round(Number(d.autoLockDelaySeconds ?? DEFAULT_AUTO_LOCK_DELAY_SECONDS) || 0)
      );

      const freshTournament = createBlankTournament({
        name,
        subtitle: String(d.subtitle || "").trim() || autoSubtitle,
        startDate,
        endDate,
        adminPin: String(d.adminPin || "").trim() || this.state.tournament?.settings?.adminPin || "",
        courseCombo: activeCombos[0],
        activeCourseCombos: activeCombos,
        day1CourseCombo: normalizeCourseComboId(d.multiDayMatchPlay ? d.day1CourseCombo : activeCombos[0]),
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
        multiDayMatchPlay: Boolean(d.multiDayMatchPlay),
        matchDaysCount: Number(d.matchDaysCount) || 1,
        teamAName: String(d.teamAName || "").trim() || "ĐỘI A",
        captainA: String(d.captainA || "").trim(),
        teamAColor: d.teamAColor || "#ea580c",
        teamBName: String(d.teamBName || "").trim() || "ĐỘI B",
        captainB: String(d.captainB || "").trim(),
        teamBColor: d.teamBColor || "#1e3a8a"
      });
      freshTournament.settings.preferLowerHdcOnTie = d.preferLowerHdcOnTie !== false;
      freshTournament.settings.countbackShotgunMode = d.countbackShotgunMode || "course_card";
      freshTournament.settings.autoLockEnabled = d.autoLockEnabled !== false;
      freshTournament.settings.autoLockDelaySeconds = cleanAutoLockSec;

      const created = await DataService.createTournamentDocument(
        cleanSlug,
        freshTournament,
        {
          name,
          subtitle: freshTournament.settings.subtitle,
          startDate,
          endDate,
          dateRangeText,
          isPublicOnPortal: Boolean(d.isPublicOnPortal)
        },
        this.state.tournamentsIndex
      );

      this.state.tournamentsIndex = created.indexList;
      this.closeCreateTournamentModal();
      this.state.adminUnlocked = true;
      this.state.openAdminAccordion = "excel"; // Mở sẵn mục Excel Mẫu để Admin nạp danh sách ngay!

      this.openTournamentSlug(cleanSlug, { pushHistory: true, targetView: "admin" });
      this.showToast(`🎉 Đã khởi tạo giải "${name}" (/${cleanSlug})! Sẵn sàng tải Excel mẫu hoặc thêm Golfer.`);
    } catch (err) {
      log.logError(err, { details: { action: "submitCreateTournament" } });
      this.showToast(`Lỗi tạo giải đấu: ${err?.message || "Kiểm tra kết nối Firebase!"}`);
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = "🚀 Khởi Tạo Giải Đấu";
      }
    }
  },

  async logoutSystemAdmin() {
    this._clearPeriodicBackupTimer();
    await DataService.signOutSystemAdmin();
    this._clearSystemAdminSession();
    this.renderPortalAuthButtons();
    this.showToast("Đã đăng xuất tài khoản quản trị!");
    if (this.state.view === "dashboard" || this.state.view === "admin") {
      this.navigateToPortal();
    }
  }
};
