/**
 * Đăng nhập Quản trị hệ thống, Trang Quản lý giải đấu (Dashboard) & Modal Tạo giải mới.
 */

import {
  COURSE_COMBO_ORDER,
  getCourseData,
  normalizeCourseComboId,
  normalizeActiveCourseCombos
} from "../config/courses.js";
import {
  MATCH_UP_PRESETS,
  normalizeMatchHandicapConfig,
  DEFAULT_AUTO_LOCK_DELAY_SECONDS
} from "../engines/match-play-engine.js";
import {
  StrokePlayEngine,
  isStrokePlayFormat,
  normalizeGuestConfig,
  normalizeNegCutLimitValue,
  resolvePreferLowerHdcOnTie,
  isPeoriaFormat,
  getDefaultPeoriaConfigForFormat,
  normalizePeoriaConfig,
  drawBalancedHiddenHoles
} from "../engines/stroke-play-engine.js";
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
import { confirmAction, promptAction } from "./dialog-helpers.js";
import { ERROR_CODES } from "../utils/errors.js";
import { createLogger } from "../utils/logger.js";
import { extractLogoSettingsFromDraft } from "./branding-helpers.js";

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
    const navSeq = (this._navSeq = (this._navSeq || 0) + 1);
    if (this._hasPendingOrInflightCaddieDrafts?.()) {
      await Promise.resolve(this.flushAllPendingCaddieDrafts?.({ timeoutMs: 2000 })).catch(() => {});
      if (this._navSeq !== navSeq) return;
    } else {
      this.flushAllPendingCaddieDrafts?.();
    }
    this._resetTournamentSessionState?.({ clearUrlPin: true });
    DataService.disconnectTournament();
    this.state.currentSlug = "";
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
    await this.refreshSystemDashboard();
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
      // Đọc trực tiếp từ server (không qua `/api/portal-index`); chỉ seed ict-teamcup nếu server xác nhận chưa có dữ liệu
      const list = await DataService.loadTournamentsIndex({ seedIctIfFirstTime: true, forceServer: true });
      const cleanList = Array.isArray(list) ? list : [];
      this.state.tournamentsIndex = cleanList;
      this.state.portalPublicTournaments = cleanList;
      this.state.dashboardIndexLoaded = true;
      this.state.dashboardLoadError = "";
    } catch (e) {
      log.logError(e, { details: { action: "loadTournamentsIndex" } });
      this.state.dashboardLoadError = e?.message || "Không tải được danh sách giải đấu từ máy chủ. Kiểm tra mạng rồi bấm Làm mới.";
    }
    this.renderDashboardTournaments();
  },

  _extractSlugFromUserInput(raw) {
    const s = String(raw || "").trim();
    if (!s) return "";
    try {
      if (/^https?:\/\//i.test(s)) {
        const u = new URL(s);
        const qp = u.searchParams.get("t");
        if (qp) return sanitizeTournamentSlug(qp);
        const seg = String(u.pathname || "").replace(/^\/+|\/+$/g, "").split("/")[0];
        return sanitizeTournamentSlug(decodeURIComponent(seg || ""));
      }
    } catch (e) {}
    const cleanPath = s.split("?")[0].split("#")[0].replace(/^\/+|\/+$/g, "");
    const firstSeg = cleanPath.split("/")[0];
    return sanitizeTournamentSlug(firstSeg);
  },

  async recoverDashboardTournaments() {
    if (!this.state.systemAdminLoggedIn && !this.state.adminUnlocked) {
      this.openSystemLoginModal();
      return;
    }
    this.showToast("🔎 Đang quét các giải đấu trên máy chủ và bộ nhớ trình duyệt...");
    try {
      const res = await DataService.recoverMissingTournamentsFromServer();
      this.state.tournamentsIndex = res.indexList;
      this.state.portalPublicTournaments = res.indexList;
      this.state.dashboardIndexLoaded = true;
      this.state.dashboardLoadError = "";
      this.renderDashboardTournaments();
      this.renderPortalPublicTournaments();

      if (res.recovered.length > 0) {
        const names = res.recovered.map((r) => `/${r.slug}`).join(", ");
        this.showToast(`✅ Đã khôi phục ${res.recovered.length} giải đấu về Dashboard: ${names}`);
        return;
      }

      const wantManual = await confirmAction(this, {
        title: "Không tìm thấy thêm giải bị ẩn",
        message: "Quét tự động không tìm thấy thêm giải nào bị ẩn ngoài danh sách hiện tại.",
        details: [
          "Nếu nhớ đường dẫn (slug) của giải cũ vẫn mở được trên trình duyệt, bấm nút bên dưới để nhập slug và khôi phục ngay vào Dashboard."
        ],
        confirmText: "Nhập slug thủ công",
        tone: "amber",
        icon: "🔎"
      });
      if (wantManual) {
        await this.recoverTournamentByManualSlug();
      }
    } catch (err) {
      log.logError(err, { details: { action: "recoverDashboardTournaments" } });
      this.showToast(`⚠️ Lỗi quét khôi phục: ${err?.message || "Kiểm tra kết nối mạng!"}`);
    }
  },

  async recoverTournamentByManualSlug() {
    if (!this.state.systemAdminLoggedIn && !this.state.adminUnlocked) {
      this.openSystemLoginModal();
      return;
    }
    const raw = await promptAction(this, {
      title: "Khôi phục giải theo slug",
      message: "Nhập đường dẫn (slug) hoặc dán link đầy đủ của giải cũ cần khôi phục về Dashboard (nhiều giải ngăn cách bằng dấu phẩy):",
      placeholder: "vd: outing-thang-12, club-cup-2026",
      confirmText: "Khôi phục",
      icon: "🔎"
    });
    if (raw === null) return;
    const slugs = String(raw)
      .split(/[\n,;]+/)
      .map((part) => this._extractSlugFromUserInput(part))
      .filter(Boolean);
    if (slugs.length === 0) {
      this.showToast("⚠️ Vui lòng nhập ít nhất 1 slug giải đấu hợp lệ!");
      return;
    }
    try {
      const res = await DataService.recoverMissingTournamentsFromServer({ manualSlugs: slugs });
      this.state.tournamentsIndex = res.indexList;
      this.state.portalPublicTournaments = res.indexList;
      this.state.dashboardIndexLoaded = true;
      this.state.dashboardLoadError = "";
      this.renderDashboardTournaments();
      this.renderPortalPublicTournaments();

      if (res.recovered.length > 0) {
        const names = res.recovered.map((r) => `/${r.slug}`).join(", ");
        this.showToast(`✅ Đã khôi phục ${res.recovered.length} giải đấu: ${names}`);
      } else {
        this.showToast("Không tìm thấy giải mới nào bị thiếu với slug vừa nhập (có thể giải đã có sẵn trong danh sách hoặc sai slug).");
      }
    } catch (err) {
      log.logError(err, { details: { action: "recoverTournamentByManualSlug" } });
      this.showToast(`⚠️ Lỗi khôi phục giải: ${err?.message || "Kiểm tra kết nối mạng!"}`);
    }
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
      await promptAction(this, {
        title: "Copy đường dẫn giải đấu",
        message: "Nhấn giữ hoặc Ctrl+C để sao chép đường dẫn giải đấu bên dưới:",
        defaultValue: fullUrl,
        readOnly: true,
        selectAll: true,
        cancelText: null,
        confirmText: "Đóng",
        icon: "📋"
      });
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
      const updated = await DataService.upsertTournamentIndexEntry(clean, { isPublicOnPortal: nextPublic });
      this.state.tournamentsIndex = updated;
      this.state.portalPublicTournaments = updated;
      this.renderDashboardTournaments();
      this.renderPortalPublicTournaments();
      this.showToast(
        nextPublic
          ? `🌐 Đã bật công khai "${target.name}" trên Trang chủ (/)!`
          : `🔒 Đã ẩn "${target.name}" khỏi Trang chủ (vẫn truy cập được qua /${clean}).`
      );
    } catch (err) {
      target.isPublicOnPortal = !nextPublic;
      this.renderDashboardTournaments();
      this.showToast("Lỗi lưu trạng thái công khai! Kiểm tra mạng hoặc quyền quản trị máy chủ.");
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

    const typed = await promptAction(this, {
      title: "Xóa vĩnh viễn giải đấu",
      message: `Giải: "${target.name}" (/${clean})\nToàn bộ bảng điểm, danh sách Golfer và đường dẫn /${clean} sẽ bị xóa khỏi hệ thống.\nGõ chính xác slug "${clean}" để xác nhận xóa:`,
      placeholder: clean,
      confirmText: "Xóa vĩnh viễn",
      tone: "rose",
      icon: "⚠️"
    });
    if (typed === null) return;
    if (String(typed).trim().toLowerCase() !== clean.toLowerCase()) {
      this.showToast(`Đã hủy xóa — bạn cần gõ chính xác "${clean}" để xác nhận!`);
      return;
    }

    try {
      const remaining = await DataService.deleteTournamentCompletely(clean);
      this.state.tournamentsIndex = remaining;
      this.state.portalPublicTournaments = remaining;
      this.renderDashboardTournaments();
      this.renderPortalPublicTournaments();
      this.showToast(`🗑 Đã xóa hoàn toàn giải "${target.name}" (/${clean})!`);
    } catch (err) {
      log.logError(err, { details: { action: "deleteTournamentBySlug", slug: clean } });
      this.showToast("Lỗi khi xóa giải đấu! Vui lòng kiểm tra kết nối mạng.");
    }
  },

  _suggestUniqueCloneSlug(baseSlug) {
    const cleanBase = sanitizeTournamentSlug(baseSlug) || "giai-dau";
    const used = new Set((this.state.tournamentsIndex || []).map((t) => t.slug));
    if (this.state.currentSlug) used.add(sanitizeTournamentSlug(this.state.currentSlug));
    used.add(cleanBase);

    for (let i = 2; i <= 99; i++) {
      const candidate = sanitizeTournamentSlug(`${cleanBase}-${i}`);
      if (candidate && !used.has(candidate)) return candidate;
    }
    return sanitizeTournamentSlug(`${cleanBase}-${Date.now().toString(36).slice(-4)}`);
  },

  async openCloneTournamentModal(sourceSlug, customDraftOverride = null) {
    if (DataService.mode === "firebase" && !this.state.systemAdminLoggedIn) {
      this.showToast("🔐 Vui lòng đăng nhập tài khoản Quản trị hệ thống để nhân bản sang giải đấu mới!");
      this.openSystemLoginModal();
      return;
    }
    if (!this.state.systemAdminLoggedIn && !this.state.adminUnlocked) {
      this.openSystemLoginModal();
      return;
    }
    const cleanSource = sanitizeTournamentSlug(sourceSlug || this.state.currentSlug);
    if (!cleanSource) {
      this.showToast("⚠️ Không xác định được giải gốc để nhân bản!");
      return;
    }

    let ui;
    try {
      ui = await loadAdminUI();
    } catch (err) {
      log.logError(err, { code: ERROR_CODES.MODULE_LOAD_FAILED, details: { modal: "clone-tournament" } });
      this.showToast("⚠️ Không tải được hộp thoại nhân bản giải đấu. Kiểm tra mạng!");
      return;
    }

    // Đảm bảo có danh sách giải mới nhất để kiểm tra trùng slug chính xác
    if (!this.state.dashboardIndexLoaded || (this.state.tournamentsIndex || []).length === 0) {
      try {
        const latestIndex = await DataService.loadTournamentsIndex({ forceServer: true });
        if (Array.isArray(latestIndex)) {
          this.state.tournamentsIndex = latestIndex;
          this.state.dashboardIndexLoaded = true;
        }
      } catch (e) {}
    }

    let sourceTournament = null;
    if (cleanSource === this.state.currentSlug && this.state.tournament) {
      sourceTournament = this.state.tournament;
    } else {
      this.showToast(`⏳ Đang tải cấu hình giải "/${cleanSource}" để nhân bản...`);
      try {
        sourceTournament = await DataService.loadTournamentSnapshotBySlug(cleanSource);
      } catch (err) {
        log.logError(err, { details: { action: "openCloneTournamentModal", sourceSlug: cleanSource } });
      }
    }

    if (!sourceTournament && !customDraftOverride) {
      this.showToast(`⚠️ Không đọc được dữ liệu giải gốc "/${cleanSource}"!`);
      return;
    }

    ui.initCreateTournamentDraft(this);
    const s = sourceTournament?.settings || {};
    const ov = customDraftOverride && typeof customDraftOverride === "object" ? customDraftOverride : {};
    const baseName = String(ov.name || s.name || cleanSource).trim();
    const isNameEditedDifferent = Boolean(ov.name && s.name && ov.name.trim().toLowerCase() !== s.name.trim().toLowerCase());
    const suggestedName = isNameEditedDifferent ? baseName : `${baseName} (Bản sao)`;
    const suggestedSlug = isNameEditedDifferent
      ? sanitizeTournamentSlug(baseName) && sanitizeTournamentSlug(baseName) !== cleanSource
        ? sanitizeTournamentSlug(baseName)
        : this._suggestUniqueCloneSlug(baseName)
      : this._suggestUniqueCloneSlug(cleanSource);

    const activeCombos = normalizeActiveCourseCombos(
      ov.activeCourseCombos || s.activeCourseCombos,
      ov.courseCombo || s.courseCombo || "AB"
    );
    const rosterCount = isStrokePlayFormat(ov.formatType || s.formatType)
      ? Array.isArray(sourceTournament?.flights)
        ? sourceTournament.flights.length
        : 0
      : Array.isArray(sourceTournament?.matches)
        ? sourceTournament.matches.length
        : 0;

    Object.assign(this.state.createTournamentDraft, {
      cloneSourceSlug: cleanSource,
      cloneSourceName: String(s.name || cleanSource).trim(),
      cloneSourceRosterCount: rosterCount,
      cloneIncludeRoster: false,
      name: suggestedName,
      slug: suggestedSlug,
      slugManuallyEdited: false,
      startDate: String(ov.startDate ?? s.startDate ?? this.state.createTournamentDraft.startDate).trim(),
      endDate: String(ov.endDate ?? s.endDate ?? this.state.createTournamentDraft.endDate).trim(),
      subtitle: String(ov.subtitle ?? s.subtitle ?? "").trim(),
      adminPin: String(Math.floor(100000 + Math.random() * 900000)),
      isPublicOnPortal: false,
      courseCombo: activeCombos[0],
      activeCourseCombos: activeCombos,
      day1CourseCombo: normalizeCourseComboId(ov.day1CourseCombo || s.day1CourseCombo || activeCombos[0]),
      day2CourseCombo: normalizeCourseComboId(ov.day2CourseCombo || s.day2CourseCombo || "BC"),
      day3CourseCombo: normalizeCourseComboId(ov.day3CourseCombo || s.day3CourseCombo || "CA"),
      formatType: ov.formatType || s.formatType || "stroke_net",
      maxScoreCap: ov.maxScoreCap || s.maxScoreCap || (isPeoriaFormat(ov.formatType || s.formatType) ? "peoria_nsi" : "none"),
      preferLowerHdcOnTie: resolvePreferLowerHdcOnTie(
        { ...s, ...ov },
        "division"
      ),
      preferLowerHdcOnTieDivision: resolvePreferLowerHdcOnTie(
        { ...s, ...ov },
        "division"
      ),
      preferLowerHdcOnTieBestNet: resolvePreferLowerHdcOnTie(
        { ...s, ...ov },
        "best_net"
      ),
      countbackRule: ov.countbackRule || s.countbackRule || "9_6_3_1",
      countbackShotgunMode: ov.countbackShotgunMode || s.countbackShotgunMode || "course_card",
      autoLockEnabled: (ov.autoLockEnabled ?? s.autoLockEnabled) !== false,
      autoLockDelaySeconds: Math.max(
        0,
        Math.round(Number(ov.autoLockDelaySeconds ?? s.autoLockDelaySeconds ?? DEFAULT_AUTO_LOCK_DELAY_SECONDS) || 0)
      ),
      sys36MaxHdc: Math.max(0, Number(ov.sys36MaxHdc ?? s.sys36MaxHdc) || 36),
      divisions: StrokePlayEngine.normalizeDivisions(ov.divisions || s.divisions || []),
      noDivisions: Boolean((ov.noDivisions ?? s.noDivisions) === true),
      noDivisionNegCutLimit: normalizeNegCutLimitValue(ov.noDivisionNegCutLimit ?? s.noDivisionNegCutLimit),
      prizeConfig: {
        ...this.state.createTournamentDraft.prizeConfig,
        ...(s.prizeConfig || {}),
        ...(ov.prizeConfig || {})
      },
      guestConfig: normalizeGuestConfig(ov.guestConfig || s.guestConfig),
      teamCompetition: ov.teamCompetition
        ? JSON.parse(JSON.stringify(ov.teamCompetition))
        : s.teamCompetition
          ? JSON.parse(JSON.stringify(s.teamCompetition))
          : undefined,
      matchHandicapRule: ov.matchHandicapRule || s.matchHandicapRule || "up_headstart",
      matchHandicapConfig: normalizeMatchHandicapConfig(ov.matchHandicapConfig || s.matchHandicapConfig),
      peoriaConfig: normalizePeoriaConfig(
        ov.peoriaConfig || s.peoriaConfig,
        ov.formatType || s.formatType || "stroke_net"
      ),
      multiDayMatchPlay: Boolean(ov.multiDayMatchPlay ?? s.multiDayMatchPlay),
      matchDaysCount: Number(ov.matchDaysCount ?? s.matchDaysCount) || 1,
      teamAName: String(ov.teamAName ?? s.teamAName ?? "ĐỘI A").trim() || "ĐỘI A",
      teamAShort: "",
      captainA: String(ov.captainA ?? s.captainA ?? "").trim(),
      teamAColor: ov.teamAColor || s.teamAColor || "#ea580c",
      teamALogoUrl: ov.teamALogoUrl ?? s.teamALogoUrl ?? "",
      teamBName: String(ov.teamBName ?? s.teamBName ?? "ĐỘI B").trim() || "ĐỘI B",
      teamBShort: "",
      captainB: String(ov.captainB ?? s.captainB ?? "").trim(),
      teamBColor: ov.teamBColor || s.teamBColor || "#1e3a8a",
      teamBLogoUrl: ov.teamBLogoUrl ?? s.teamBLogoUrl ?? "",
      tournamentLogoUrl: ov.tournamentLogoUrl ?? s.tournamentLogoUrl ?? "",
      tournamentLogoUrls: Array.isArray(ov.tournamentLogoUrls)
        ? [...ov.tournamentLogoUrls]
        : Array.isArray(s.tournamentLogoUrls)
          ? [...s.tournamentLogoUrls]
          : [],
      bannerUrl: ov.bannerUrl ?? s.bannerUrl ?? "",
      bannerThumbUrl: ov.bannerThumbUrl ?? s.bannerThumbUrl ?? "",
      bannerAspectRatio: Number(ov.bannerAspectRatio ?? s.bannerAspectRatio) || 0,
      bannerDisplayMode: ov.bannerDisplayMode || s.bannerDisplayMode || "auto",
      bannerMetaPosition: ov.bannerMetaPosition || s.bannerMetaPosition || "corners",
      bannerOverlaySize: ov.bannerOverlaySize || s.bannerOverlaySize || "standard",
      bannerHideDefaultHeader: (ov.bannerHideDefaultHeader ?? s.bannerHideDefaultHeader) !== false,
      bannerTvInterlude: (ov.bannerTvInterlude ?? s.bannerTvInterlude) !== false,
      clubs: Array.isArray(ov.clubs)
        ? JSON.parse(JSON.stringify(ov.clubs))
        : Array.isArray(s.clubs)
          ? JSON.parse(JSON.stringify(s.clubs))
          : []
    });

    ui.renderCreateTournamentModal(this);
    toggleElHidden("modal-create-tournament", false);
    document.body.style.overflow = "hidden";
    setTimeout(() => document.getElementById("ct-input-name")?.focus(), 60);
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
    const prevFormat = d.formatType;
    d.formatType = formatType;
    if (formatType === "match_scratch") d.matchHandicapRule = "scratch";
    else if (formatType === "match_up_cap") d.matchHandicapRule = "up_headstart";
    else if (isPeoriaFormat(formatType)) {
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
    getAdminUI()?.renderCreateTournamentModal(this);
  },

  updateCreatePeoriaField(field, value, rerender = true) {
    if (!this.state.createTournamentDraft) getAdminUI()?.initCreateTournamentDraft(this);
    const d = this.state.createTournamentDraft;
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
      getAdminUI()?.renderCreateTournamentModal(this);
    } else {
      getAdminUI()?.updatePeoriaPreviewDOM?.("ct", d.formatType, d.peoriaConfig);
    }
  },

  toggleCreatePeoriaHole(comboId, holeNum) {
    if (!this.state.createTournamentDraft) getAdminUI()?.initCreateTournamentDraft(this);
    const d = this.state.createTournamentDraft;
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
    getAdminUI()?.renderCreateTournamentModal(this);
  },

  drawCreatePeoriaHoles(comboId) {
    if (!this.state.createTournamentDraft) getAdminUI()?.initCreateTournamentDraft(this);
    const d = this.state.createTournamentDraft;
    const cid = normalizeCourseComboId(comboId);
    const cfg = normalizePeoriaConfig(d.peoriaConfig, d.formatType);
    const drawn = drawBalancedHiddenHoles(cid, cfg.hiddenHoleCount);
    cfg.hiddenHolesByCombo = { ...cfg.hiddenHolesByCombo, [cid]: drawn };
    d.peoriaConfig = normalizePeoriaConfig(cfg, d.formatType);
    getAdminUI()?.renderCreateTournamentModal(this);
  },

  clearCreatePeoriaHoles(comboId) {
    if (!this.state.createTournamentDraft) getAdminUI()?.initCreateTournamentDraft(this);
    const d = this.state.createTournamentDraft;
    const cid = normalizeCourseComboId(comboId);
    const cfg = normalizePeoriaConfig(d.peoriaConfig, d.formatType);
    cfg.hiddenHolesByCombo = { ...cfg.hiddenHolesByCombo, [cid]: [] };
    d.peoriaConfig = normalizePeoriaConfig(cfg, d.formatType);
    getAdminUI()?.renderCreateTournamentModal(this);
  },

  onCreateMatchStrategyChange(strategyId) {
    if (!this.state.createTournamentDraft) getAdminUI()?.initCreateTournamentDraft(this);
    const d = this.state.createTournamentDraft;
    d.matchHandicapRule = strategyId;
    d.formatType = strategyId === "scratch" ? "match_scratch" : "match_up_cap";
    getAdminUI()?.renderCreateTournamentModal(this);
  },

  updateCreateMatchHandicapField(field, value, rerender = false) {
    if (!this.state.createTournamentDraft) getAdminUI()?.initCreateTournamentDraft(this);
    const d = this.state.createTournamentDraft;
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
    if (rerender) {
      getAdminUI()?.renderCreateTournamentModal(this);
    } else {
      getAdminUI()?.updateMatchFormulaPreviewDOM?.("ct", d.matchHandicapConfig);
    }
  },

  applyCreateMatchHandicapPreset(presetId) {
    if (!this.state.createTournamentDraft) getAdminUI()?.initCreateTournamentDraft(this);
    const preset = MATCH_UP_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    this.state.createTournamentDraft.matchHandicapConfig = normalizeMatchHandicapConfig(preset.config);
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
      negCutLimit: null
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
    getAdminUI()?.renderCreateTournamentModal(this);
  },

  _ensureCreateGuestConfig() {
    if (!this.state.createTournamentDraft) getAdminUI()?.initCreateTournamentDraft(this);
    if (!this.state.createTournamentDraft.guestConfig) {
      this.state.createTournamentDraft.guestConfig = normalizeGuestConfig(null);
    }
    return this.state.createTournamentDraft.guestConfig;
  },

  updateCreateGuestConfig(field, value) {
    const gc = this._ensureCreateGuestConfig();
    if (field === "mode") {
      gc.mode = value === "exclude_all" ? "exclude_all" : "limited_prizes";
    } else {
      gc[field] = Boolean(value);
    }
    getAdminUI()?.renderCreateTournamentModal(this);
  },

  toggleCreateGuestDivision(divId) {
    const gc = this._ensureCreateGuestConfig();
    const clean = String(divId || "").trim();
    if (!clean) {
      gc.allowedDivisionIds = [];
    } else {
      const cur = Array.isArray(gc.allowedDivisionIds) ? gc.allowedDivisionIds : [];
      gc.allowedDivisionIds = cur.includes(clean)
        ? cur.filter((id) => id !== clean)
        : [...cur, clean];
    }
    getAdminUI()?.renderCreateTournamentModal(this);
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

    const isCloneMode = Boolean(d.cloneSourceSlug);
    const submitBtn = document.getElementById("btn-ct-submit");
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = isCloneMode ? "Đang nhân bản giải đấu..." : "Đang khởi tạo giải đấu...";
    }

    const logoPatch = extractLogoSettingsFromDraft(this.state.createTournamentDraft);
    DataService._pendingSettingsLogoPatch = logoPatch;
    try {
      if (isCloneMode && cleanSlug === sanitizeTournamentSlug(d.cloneSourceSlug)) {
        this.showToast(`⚠️ Đường dẫn giải mới phải khác đường dẫn giải gốc "/${d.cloneSourceSlug}"!`);
        return;
      }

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

      const normalizedDivisions = StrokePlayEngine.normalizeDivisions(d.divisions);
      const validDivIds = new Set(normalizedDivisions.map((dv) => dv.id));
      const normalizedGuestCfg = normalizeGuestConfig(d.guestConfig);
      normalizedGuestCfg.allowedDivisionIds = normalizedGuestCfg.allowedDivisionIds.filter((id) =>
        validDivIds.has(id)
      );
      const preferLowHdcDiv = d.preferLowerHdcOnTieDivision !== false;
      const preferLowHdcBestNet = d.preferLowerHdcOnTieBestNet !== false;

      const commonSettings = {
        name,
        subtitle: String(d.subtitle || "").trim() || autoSubtitle,
        startDate,
        endDate,
        adminPin: String(d.adminPin || "").trim() || String(Math.floor(100000 + Math.random() * 900000)),
        courseCombo: activeCombos[0],
        activeCourseCombos: activeCombos,
        day1CourseCombo: normalizeCourseComboId(d.multiDayMatchPlay ? d.day1CourseCombo : activeCombos[0]),
        day2CourseCombo: normalizeCourseComboId(d.day2CourseCombo || "BC"),
        day3CourseCombo: normalizeCourseComboId(d.day3CourseCombo || "CA"),
        formatType: d.formatType,
        maxScoreCap: d.maxScoreCap,
        preferLowerHdcOnTie: preferLowHdcDiv,
        preferLowerHdcOnTieDivision: preferLowHdcDiv,
        preferLowerHdcOnTieBestNet: preferLowHdcBestNet,
        countbackRule: d.countbackRule || "9_6_3_1",
        countbackShotgunMode: d.countbackShotgunMode || "course_card",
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
        manualPrizes: {},
        ...(d.teamCompetition ? { teamCompetition: JSON.parse(JSON.stringify(d.teamCompetition)) } : {}),
        matchHandicapRule: d.formatType === "match_scratch" ? "scratch" : d.matchHandicapRule,
        matchHandicapConfig: normalizeMatchHandicapConfig(d.matchHandicapConfig),
        peoriaConfig: normalizePeoriaConfig(d.peoriaConfig, d.formatType),
        multiDayMatchPlay: Boolean(d.multiDayMatchPlay),
        matchDaysCount: Number(d.matchDaysCount) || 1,
        teamAName: String(d.teamAName || "").trim() || "ĐỘI A",
        teamAShort: "",
        captainA: String(d.captainA || "").trim(),
        teamAColor: d.teamAColor || "#ea580c",
        teamBName: String(d.teamBName || "").trim() || "ĐỘI B",
        teamBShort: "",
        captainB: String(d.captainB || "").trim(),
        teamBColor: d.teamBColor || "#1e3a8a",
        bannerUrl: String(d.bannerUrl || "").trim(),
        bannerThumbUrl: String(d.bannerThumbUrl || "").trim(),
        bannerAspectRatio: Number(d.bannerAspectRatio) || 0,
        bannerDisplayMode: d.bannerDisplayMode || "auto",
        bannerMetaPosition: d.bannerMetaPosition || "corners",
        bannerOverlaySize: d.bannerOverlaySize || "standard",
        bannerHideDefaultHeader: d.bannerHideDefaultHeader !== false,
        bannerTvInterlude: d.bannerTvInterlude !== false
      };

      let created;
      if (isCloneMode) {
        created = await DataService.cloneTournamentDocument(d.cloneSourceSlug, cleanSlug, {
          name,
          subtitle: commonSettings.subtitle,
          startDate,
          endDate,
          adminPin: commonSettings.adminPin,
          isPublicOnPortal: Boolean(d.isPublicOnPortal),
          includeRoster: Boolean(d.cloneIncludeRoster),
          settingsOverride: commonSettings,
          sourceDataOverride:
            sanitizeTournamentSlug(d.cloneSourceSlug) === this.state.currentSlug && this.state.tournament
              ? this.state.tournament
              : null
        });
      } else {
        const freshTournament = createBlankTournament(commonSettings);
        freshTournament.settings.preferLowerHdcOnTie = preferLowHdcDiv;
        freshTournament.settings.preferLowerHdcOnTieDivision = preferLowHdcDiv;
        freshTournament.settings.preferLowerHdcOnTieBestNet = preferLowHdcBestNet;
        freshTournament.settings.guestConfig = normalizedGuestCfg;
        freshTournament.settings.countbackShotgunMode = d.countbackShotgunMode || "course_card";
        freshTournament.settings.autoLockEnabled = d.autoLockEnabled !== false;
        freshTournament.settings.autoLockDelaySeconds = cleanAutoLockSec;

        created = await DataService.createTournamentDocument(cleanSlug, freshTournament, {
          name,
          subtitle: freshTournament.settings.subtitle,
          startDate,
          endDate,
          dateRangeText,
          isPublicOnPortal: Boolean(d.isPublicOnPortal)
        });
      }

      this.state.tournamentsIndex = created.indexList;
      this.state.portalPublicTournaments = created.indexList;
      this.state.dashboardIndexLoaded = true;
      this.state.dashboardLoadError = "";
      this.closeCreateTournamentModal();
      this.state.adminUnlocked = true;
      this.state.openAdminAccordion = isCloneMode && d.cloneIncludeRoster ? "setup" : "excel";

      this.openTournamentSlug(cleanSlug, { pushHistory: true, targetView: "admin" });
      this.showToast(
        isCloneMode
          ? `📋 Đã nhân bản giải "${name}" (/${cleanSlug}) độc lập! Giải gốc /${d.cloneSourceSlug} vẫn giữ nguyên 100%.`
          : `🎉 Đã khởi tạo giải "${name}" (/${cleanSlug})! Sẵn sàng tải Excel mẫu hoặc thêm Golfer.`
      );
    } catch (err) {
      log.logError(err, { details: { action: "submitCreateTournament", isCloneMode } });
      this.showToast(`Lỗi ${isCloneMode ? "nhân bản" : "tạo"} giải đấu: ${err?.message || "Kiểm tra kết nối Firebase!"}`);
    } finally {
      DataService._pendingSettingsLogoPatch = null;
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = isCloneMode ? "📋 Nhân bản thành giải mới" : "🚀 Khởi Tạo Giải Đấu";
      }
    }
  },

  async logoutSystemAdmin() {
    this._clearPeriodicBackupTimer?.();
    await DataService.signOutSystemAdmin();
    this._clearSystemAdminSession();
    this.renderPortalAuthButtons();
    if (this.state.view === "portal") {
      this.renderPortalPublicTournaments();
    }
    this.showToast("Đã đăng xuất tài khoản quản trị!");
    if (this.state.view === "dashboard" || this.state.view === "admin") {
      this.navigateToPortal();
    }
  }
};
