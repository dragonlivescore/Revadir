/**
 * Định tuyến URL đa giải đấu, Portal, đồng bộ dữ liệu, điều hướng view & bộ lọc Leaderboard.
 */

import { isStrokePlayFormat, isNoLiveScoreFormat } from "../engines/stroke-play-engine.js";
import { evaluateTournamentCached, resetEvaluationCache } from "../services/evaluation-cache.js";
import {
  DataService,
  sanitizeTournamentSlug,
  sanitizeBannerThumbUrl,
  normalizeBannerAspectRatio,
  resolveEffectiveBannerLayout,
  formatDateRangeVN,
  classifyPortalTournamentStatus
} from "../services/data-service.js";
import { LeaderboardUI } from "../ui/leaderboard-ui.js";
import { escapeHtml, escapeJsStr, sanitizeHexColor, hexToRgbaSafe } from "../utils/dom.js";
import {
  SYSTEM_ADMIN_SESSION_KEY,
  syncCaddieUiFlagFromUrl,
  getAdminUI,
  loadAdminUI,
  getFormatShortBadge,
  setElText,
  toggleElHidden
} from "./helpers.js";
import {
  getCaddieUI,
  getCaddiePocketGuard,
  getCaddieBottomSheet,
  loadCaddieModule,
  loadAdminActions,
  loadTvMode
} from "./lazy-loaders.js";
import { ERROR_CODES, formatErrorForCaddie, normalizeError } from "../utils/errors.js";
import { createLogger } from "../utils/logger.js";
import { appScheduler } from "../services/lifecycle-scheduler.js";
import { parseTvUrlParams } from "./tv-params.js";

const log = createLogger("navigation");

export const navigationMixin = {
  _restoreSystemAdminSession() {
    // Ở chế độ Firebase, trạng thái System Admin CHỈ được cấp từ phiên Firebase Auth thật (không tin sessionStorage!).
    if (DataService.mode === "firebase") {
      return;
    }
    try {
      const raw = sessionStorage.getItem(SYSTEM_ADMIN_SESSION_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.loggedIn === true) {
          this.state.systemAdminLoggedIn = true;
          this.state.systemAdminUsername = String(parsed.username || "admin");
          this.state.adminUnlocked = true;
        }
      }
    } catch (e) {}
  },

  _saveSystemAdminSession(username) {
    this.state.systemAdminLoggedIn = true;
    this.state.systemAdminUsername = String(username || "admin");
    this.state.adminUnlocked = true;
    DataService.setClientContext({ adminUnlocked: true });
    if (DataService.mode !== "firebase") {
      try {
        sessionStorage.setItem(
          SYSTEM_ADMIN_SESSION_KEY,
          JSON.stringify({
            loggedIn: true,
            username: this.state.systemAdminUsername,
            at: Date.now()
          })
        );
      } catch (e) {}
    }
  },

  _clearSystemAdminSession() {
    this.state.systemAdminLoggedIn = false;
    this.state.systemAdminUsername = "admin";
    this.state.adminUnlocked = false;
    DataService.setClientContext({ adminUnlocked: false });
    try {
      sessionStorage.removeItem(SYSTEM_ADMIN_SESSION_KEY);
    } catch (e) {}
  },

  getRouteSlugFromLocation() {
    try {
      const params = new URLSearchParams(window.location.search || "");
      const querySlug = sanitizeTournamentSlug(params.get("t"));
      if (querySlug) return querySlug;

      const rawPath = String(window.location.pathname || "").replace(/^\/+|\/+$/g, "");
      if (!rawPath || rawPath.toLowerCase() === "index.html") return "";
      const firstSegment = rawPath.split("/")[0];
      return sanitizeTournamentSlug(decodeURIComponent(firstSegment));
    } catch (e) {
      return "";
    }
  },

  _syncPwaManifest(slug, tournamentName = "") {
    if (typeof document === "undefined" || !document.head) return;
    const cleanSlug = sanitizeTournamentSlug(slug);
    const cleanName = String(tournamentName || "")
      .replace(/[\u0000-\u001f\u007f]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80);

    let nextHref = "/manifest.webmanifest";
    if (cleanSlug) {
      const qs = new URLSearchParams();
      qs.set("t", cleanSlug);
      if (cleanName) qs.set("name", cleanName);
      try {
        const currentParams = new URLSearchParams(window.location.search || "");
        const ui = String(currentParams.get("caddieUi") || "").trim().toLowerCase();
        if (ui === "v1" || ui === "v2") qs.set("caddieUi", ui);
      } catch (e) {}
      nextHref = `/api/manifest?${qs.toString()}`;
    }

    const existing =
      (typeof document.getElementById === "function" && document.getElementById("app-manifest-link")) ||
      (typeof document.querySelector === "function" && document.querySelector('link[rel="manifest"]'));
    const currentHref = existing && typeof existing.getAttribute === "function" ? existing.getAttribute("href") || "" : "";
    if (currentHref !== nextHref && typeof document.createElement === "function") {
      const nextLink = document.createElement("link");
      nextLink.id = "app-manifest-link";
      nextLink.rel = "manifest";
      nextLink.href = nextHref;
      if (existing && existing.parentNode && typeof existing.parentNode.replaceChild === "function") {
        existing.parentNode.replaceChild(nextLink, existing);
      } else if (typeof document.head.appendChild === "function") {
        document.head.appendChild(nextLink);
      }
    }

    const appTitle = cleanName
      ? cleanName.length > 24
        ? `${cleanName.slice(0, 23).trimEnd()}…`
        : cleanName
      : "Dragon Score";
    const appleTitleMeta =
      (typeof document.getElementById === "function" && document.getElementById("apple-app-title")) ||
      (typeof document.querySelector === "function" && document.querySelector('meta[name="apple-mobile-web-app-title"]'));
    if (
      appleTitleMeta &&
      typeof appleTitleMeta.getAttribute === "function" &&
      typeof appleTitleMeta.setAttribute === "function" &&
      appleTitleMeta.getAttribute("content") !== appTitle
    ) {
      appleTitleMeta.setAttribute("content", appTitle);
    }
    if (cleanSlug && cleanName) {
      document.title = `${cleanName} • Dragon Golf Links`;
    }
  },

  _resetTournamentSessionState({ clearUrlPin = false } = {}) {
    if (this.state.confirmDialogOpen) this.resolveConfirmDialog?.(false);
    this.clearCaddieLockTimer?.();
    this._clearPeriodicBackupTimer?.();
    this._stopLeaderboardFreshnessTimer?.();
    this.closeScorecardModal?.({ skipHistoryBack: true });
    this.closeEngineModal?.();
    this.closeOpsDashboard?.();
    this.closeAuditModal?.();
    this.closePreflightModal?.();
    this.closeOfficialExportModal?.();
    this.closeHtmlExportModal?.();
    this.closeSwapGolfersModal?.();
    this.closeBannerDesignerModal?.();
    this.scoreScanCleanup?.();
    this.closeScorecardScanModal?.();
    this.closeCreateTournamentModal?.();
    this.closeSmartRosterUploadModal?.({ force: true });
    if (typeof document !== "undefined") {
      const ctModal = document.getElementById("modal-create-tournament");
      if (ctModal && !ctModal.classList.contains("hidden")) {
        ctModal.classList.add("hidden");
        if (!this.state.openScorecardId && !this.state.engineModalOpen) {
          document.body.style.overflow = "";
        }
      }
    }

    if (this.state.scoreEntry) {
      this.state.scoreEntry.open = false;
      this.state.scoreEntry.dirty = false;
    }
    this._caddieResumeAttemptedForSlug = "";
    this._tvScoreSnapshot = null;
    this._tvTickerQueue = [];
    this._tvActiveTickerEvent = null;
    this._initializedDefaultDayTab = false;
    if (clearUrlPin) {
      this._pendingUrlPin = null;
    }

    this.state.notFoundSlug = "";
    this.state.tournament = null;
    this.state.evaluation = null;
    this.state.prevItemSignatures = {};
    this.state.tvRankDeltaMap = {};
    this._pendingMatchHoleRescore = {};
    this.state.activeCaddieMatchId = null;
    this.state.activeCaddieFlightId = null;
    this.state.caddieSoftUnlockedHoles = {};
    this.state._spPickerDraftIds = null;
    this.state.serverBackups = [];
    this.state.serverBackupsLoadedOnce = false;
    this.state.pendingExcelImport = null;
    this.state.smartRosterUpload = null;
    this.state.pendingBackupRestore = null;
    this.state.setupDraft = null;
    this.state.flightFormDraft = null;
    this.state.auditLogs = [];
    this.state.adminDayFilter = "all";
    this.state.adminFlightCourseFilter = "all";
    this.state.adminFlightSearchQuery = "";
    this.state.adminMatchSearchQuery = "";
    this.state.leaderboardDay = "1";
    this.state.strokeCompetitionTab = "individual";
    this.state.strokeTeamViewMode = "by_club";
    this.state.strokeTeamClubFilter = "all";
    this.state.strokeDivisionTab = "gross";
    this.state.strokeDisplayMode = "table";
    this.state.strokeStatusFilter = "all";
    this.state.strokeCourseFilter = "all";
    this.state.strokeSearchQuery = "";
    this.state.expandedGolferIds = new Set();
    this.state.strokeFiltersOpen = false;
    this.state.matchSearchQuery = "";
    this.state.leaderboardFilter = "all";
    this.state.teamRosterDraft = {};
    this.state.strokeVisibleRowLimit = 200;
    this.state.strokeShowAllRows = false;
    this.state.highlightedGolferId = "";
    this.state.evaluationRevisionKey = "";
    this.state.preflightReport = null;
    this.state.preflightLoading = false;
    this.state.officialExportOptions = null;
    this.state.officialExportProgress = null;
    this.state.htmlExportOptions = null;
    this.state.lastDryRunParity = null;
    this.state.firebasePurgeState = null;
    if (typeof document !== "undefined") {
      const strokeSearchEl = document.getElementById("stroke-search-input");
      if (strokeSearchEl) strokeSearchEl.value = "";
      const matchSearchEl = document.getElementById("match-search-input");
      if (matchSearchEl) matchSearchEl.value = "";
    }
    resetEvaluationCache();
    LeaderboardUI.resetRenderCache?.();
  },

  handleRouteChange() {
    syncCaddieUiFlagFromUrl();
    const params = new URLSearchParams(window.location.search || "");
    const urlPin = params.get("pin");
    this._pendingUrlPin = urlPin ? urlPin.trim().toUpperCase() : null;
    const tvParams = parseTvUrlParams(window.location.search || "");
    this._pendingUrlTvConfig = tvParams.enabled && !tvParams.hasPin ? tvParams : null;

    const dlDivision = String(params.get("division") || "").trim();
    const dlStatus = String(params.get("status") || "").trim().toLowerCase();
    const dlQuery = String(params.get("q") || "").trim();
    const dlFlight = String(params.get("flight") || "").trim();
    const dlGolfer = String(params.get("golfer") || "").trim();
    this._pendingLeaderboardDeepLink =
      dlDivision || dlStatus || dlQuery || dlFlight || dlGolfer
        ? {
            division: dlDivision,
            status: dlStatus,
            q: dlQuery,
            flight: dlFlight,
            golfer: dlGolfer
          }
        : null;

    const slug = this.getRouteSlugFromLocation();
    this._syncPwaManifest(slug, "");

    if (!slug) {
      this.flushAllPendingCaddieDrafts?.({ skipInteractivePrompts: true });
      this._resetTournamentSessionState({ clearUrlPin: true });
      DataService.disconnectTournament();
      this.state.currentSlug = "";

      if (window.location.hash === "#dashboard" && this.state.systemAdminLoggedIn) {
        this.navigate("dashboard");
        this.refreshSystemDashboard();
      } else {
        this.navigate("portal");
        this.loadPortalTournaments();
      }
      return;
    }

    // Chuẩn hóa bỏ dấu `/` ở cuối `/<slug>/` để các đường dẫn tương đối luôn ổn định
    const rawPath = String(window.location.pathname || "");
    if (rawPath.length > 1 && rawPath.endsWith("/") && window.history?.replaceState) {
      window.history.replaceState(
        { slug },
        "",
        `/${encodeURIComponent(slug)}${window.location.search || ""}${window.location.hash || ""}`
      );
    }

    const rawHash = String(window.location.hash || "");
    let targetView = "leaderboard";
    if (rawHash === "#score-entry" || rawHash.startsWith("#score-entry/")) {
      targetView = "score-entry";
      const hashTail = rawHash.startsWith("#score-entry/") ? rawHash.slice("#score-entry/".length) : "";
      try {
        this._pendingScoreEntryFlightId = hashTail ? decodeURIComponent(hashTail) : "";
      } catch {
        this._pendingScoreEntryFlightId = hashTail;
      }
    } else {
      this._pendingScoreEntryFlightId = "";
    }

    this.openTournamentSlug(slug, { pushHistory: false, targetView });
  },

  openTournamentSlug(slug, { pushHistory = true, targetView = "leaderboard" } = {}) {
    const cleanSlug = sanitizeTournamentSlug(slug);
    if (!cleanSlug) {
      return this.navigateToPortal();
    }

    if (pushHistory && window.history?.pushState) {
      const targetPath = `/${encodeURIComponent(cleanSlug)}`;
      if (window.location.pathname !== targetPath || window.location.search || window.location.hash) {
        window.history.pushState({ slug: cleanSlug }, "", targetPath);
      }
    }

    const navSeq = (this._navSeq = (this._navSeq || 0) + 1);
    const finalizeOpen = () => {
      if (this._navSeq !== navSeq) return;
      this._resetTournamentSessionState();

      if (!this.state.systemAdminLoggedIn) {
        this.state.adminUnlocked = false;
      }

      this._pendingOpenViewAfterLoad =
        targetView === "admin" || targetView === "score-entry" ? targetView : "leaderboard";
      this.state.currentSlug = cleanSlug;
      this._loadPersistedCaddieDrafts(cleanSlug);

    setElText("loading-slug-text", `Đang tải giải đấu "/${cleanSlug}"...`);
    this.navigate("loading");

    DataService.connectTournament(cleanSlug, {
      onData: (tournamentData) => this.handleDataUpdate(tournamentData),
      onNotFound: (missingSlug) => this.handleTournamentNotFound(missingSlug),
      onConnectionChange: (connInfo) => this.handleConnectionUpdate(connInfo),
      onStatsChange: () => {
        if (this.state.view === "admin" || this.state.engineModalOpen) {
          getAdminUI()?.renderEngineControlUI(this);
        }
        if (this.state.view === "admin" || this.state.opsDashboardOpen) {
          this._safeRenderOpsDashboard?.();
        }
      },
      onPresenceChange: () => {
        if (this.state.view === "admin" || this.state.engineModalOpen) {
          getAdminUI()?.renderPresenceBadge(this);
          if (this.state.engineModalOpen) {
            getAdminUI()?.renderEngineControlUI(this);
          }
        }
        if (this.state.view === "admin" || this.state.opsDashboardOpen) {
          this._safeRenderOpsDashboard?.();
        }
      },
      onOfflineMutationRejected: ({ op, errorCode, standardCode, errorMessage }) => {
        const holeLabel =
          op?.holeNumber !== undefined && op?.holeNumber !== null
            ? `Hố ${op.holeNumber}`
            : op?.kind?.includes("start_hole")
              ? "Hố xuất phát"
              : "Điểm chờ gửi";
        const norm = normalizeError({ code: standardCode || errorCode, message: errorMessage });
        log.userActionRequired("Offline mutation rejected by server", {
          code: norm.code,
          userMessage: norm.caddieMessage,
          affectsData: true,
          retryable: false,
          details: { holeLabel, kind: op?.kind || "" }
        });
        const reasonText =
          norm.code === ERROR_CODES.RESULT_OFFICIAL_LOCKED
            ? "kết quả đã chốt CHÍNH THỨC"
            : norm.code === ERROR_CODES.TOURNAMENT_ARCHIVED
              ? "giải đấu đã đóng (ARCHIVED)"
              : norm.code === ERROR_CODES.PERMISSION_DENIED
                ? "hết quyền ghi trên máy chủ"
                : "bảng điểm đã khóa";
        this.showToast(
          `⚠️ ${holeLabel} bị máy chủ từ chối (${reasonText}) — đã hoàn tác về bản xác nhận!`
        );
        if (this.state.view === "caddie") {
          DataService.manualRefresh().catch(() => {});
        }
        if (this.state.view === "admin" || this.state.opsDashboardOpen) {
          this._safeRenderOpsDashboard?.();
        }
      },
      onStorageError: () => {
        const now = Date.now();
        if (!this._lastStorageWarnAt || now - this._lastStorageWarnAt > 15000) {
          this._lastStorageWarnAt = now;
          this.showToast("⚠️ Bộ nhớ trình duyệt bị đầy — vui lòng giữ sóng ổn định để điểm lưu trực tiếp lên máy chủ!");
        }
      },
      onAutoFailover: (newEngine) => {
        this.showToast(
          newEngine === "rtdb"
            ? "⚡ PocketBase VPS gián đoạn — Đã tự động chuyển nóng sang Firebase RTDB dự phòng an toàn!"
            : "⚡ Firebase RTDB gặp sự cố — Đã tự động chuyển nóng về PocketBase VPS an toàn!"
        );
        getAdminUI()?.renderEngineControlUI(this);
        if (this.state.view === "admin" || this.state.opsDashboardOpen) {
          this._safeRenderOpsDashboard?.();
        }
      },
      onAuditWriteWarning: (warn) => {
        const msg = warn?.queuedForRetry
          ? "⚠️ Điểm đã lưu nhưng Audit Log tạm thời chưa gửi được (đã xếp hàng gửi lại)!"
          : `⚠️ CẢNH BÁO AUDIT LOG: ${warn?.errorMessage || "Không thể ghi lịch sử thay đổi điểm lên máy chủ!"}`;
        this.showToast(msg);
        if (this.state.view === "admin" || this.state.auditModalOpen) {
          this._safeRenderAuditModal?.();
        }
      }
    });
    };

    if (this._hasPendingOrInflightCaddieDrafts?.()) {
      return Promise.resolve(this.flushAllPendingCaddieDrafts?.({ timeoutMs: 2000, skipInteractivePrompts: true }))
        .catch(() => {})
        .then(finalizeOpen);
    }
    this.flushAllPendingCaddieDrafts?.({ skipInteractivePrompts: true });
    finalizeOpen();
    return Promise.resolve();
  },

  handleTournamentNotFound(missingSlug) {
    const clean = String(missingSlug || this.state.currentSlug || "").trim();
    this.state.notFoundSlug = clean;
    this.state.tournament = null;
    this.state.evaluation = null;
    document.title = `Chưa tìm thấy giải đấu • Dragon Golf Links`;
    setElText("not-found-slug-title", clean ? `Không tìm thấy giải đấu "/${clean}"` : "Không tìm thấy giải đấu");
    setElText(
      "not-found-slug-desc",
      clean
        ? `Giải đấu tại đường dẫn "/${clean}" chưa được khởi tạo trên máy chủ hoặc đã thay đổi. Vui lòng kiểm tra lại link từ Ban Tổ Chức hoặc quay về Trang chủ.`
        : "Đường dẫn giải đấu không tồn tại trên hệ thống. Vui lòng quay về Trang chủ."
    );
    this.navigate("not-found");
  },

  async navigateToPortal() {
    if (this.hasUnsavedScoreEntryWork?.()) {
      const ok = await this.showConfirmDialog?.({
        title: "Còn thay đổi chưa lưu",
        message: "Trang Nhập Điểm Tay đang có điểm/thông tin CHƯA LƯU. Bạn có muốn rời giải đấu và bỏ các thay đổi này?",
        confirmText: "Rời đi & bỏ nháp",
        cancelText: "Ở lại",
        tone: "amber",
        icon: "⚠️"
      });
      if (!ok) return;
    }
    const navSeq = (this._navSeq = (this._navSeq || 0) + 1);
    if (this._hasPendingOrInflightCaddieDrafts?.()) {
      await Promise.resolve(this.flushAllPendingCaddieDrafts?.({ timeoutMs: 2000, skipInteractivePrompts: true })).catch(() => {});
      if (this._navSeq !== navSeq) return;
    } else {
      this.flushAllPendingCaddieDrafts?.({ skipInteractivePrompts: true });
    }
    this._resetTournamentSessionState({ clearUrlPin: true });
    DataService.disconnectTournament();
    this.state.currentSlug = "";

    if (window.history?.pushState && (window.location.pathname !== "/" || window.location.search || window.location.hash)) {
      window.history.pushState({}, "", "/");
    }

    document.title = "Dragon Golf Links • Hệ Thống Live Score";
    this.navigate("portal");
    this.loadPortalTournaments();
  },

  async loadPortalTournaments() {
    this.state.portalLoading = true;
    this.state.portalLoadingMore = false;
    this.state.portalPage = 1;
    this.state.portalHasMore = false;
    this.state.portalTotalItems = 0;
    this.renderPortalAuthButtons();
    toggleElHidden("portal-public-loading", false);
    toggleElHidden("portal-public-empty", true);
    toggleElHidden("portal-public-load-more-wrap", true);

    try {
      if (typeof DataService.loadPublicPortalPage === "function") {
        const pageRes = await DataService.loadPublicPortalPage({ page: 1, perPage: 24 });
        const items = Array.isArray(pageRes?.items) ? pageRes.items : [];
        this.state.portalPublicTournaments = items;
        this.state.portalPage = Number(pageRes?.page) || 1;
        this.state.portalHasMore = Boolean(pageRes?.hasMore);
        this.state.portalTotalItems = Number(pageRes?.totalItems) || items.length;
      } else {
        const list = await DataService.loadTournamentsIndex();
        const items = Array.isArray(list) ? list : [];
        this.state.portalPublicTournaments = items;
        this.state.portalPage = 1;
        this.state.portalHasMore = false;
        this.state.portalTotalItems = items.length;
      }
    } catch (err) {
      log.logError(err, { details: { action: "loadPortalTournaments" } });
      this.state.portalPublicTournaments = [];
      this.state.portalPage = 1;
      this.state.portalHasMore = false;
      this.state.portalTotalItems = 0;
    } finally {
      this.state.portalLoading = false;
      this.state.portalLoadedOnce = true;
      toggleElHidden("portal-public-loading", true);
      this.renderPortalPublicTournaments();
    }
  },

  async loadMorePortalTournaments() {
    if (
      this.state.portalLoading ||
      this.state.portalLoadingMore ||
      !this.state.portalHasMore ||
      typeof DataService.loadPublicPortalPage !== "function"
    ) {
      return;
    }

    this.state.portalLoadingMore = true;
    this.renderPortalPublicTournaments();

    try {
      const nextPage = (Number(this.state.portalPage) || 1) + 1;
      const pageRes = await DataService.loadPublicPortalPage({ page: nextPage, perPage: 24 });
      const newItems = Array.isArray(pageRes?.items) ? pageRes.items : [];
      const existing = Array.isArray(this.state.portalPublicTournaments)
        ? this.state.portalPublicTournaments
        : [];
      const seenSlugs = new Set(existing.map((it) => String(it?.slug || "")));
      const merged = [...existing];
      for (const item of newItems) {
        const slugKey = String(item?.slug || "");
        if (!slugKey || !seenSlugs.has(slugKey)) {
          if (slugKey) seenSlugs.add(slugKey);
          merged.push(item);
        }
      }
      this.state.portalPublicTournaments = merged;
      this.state.portalPage = Number(pageRes?.page) || nextPage;
      this.state.portalHasMore = Boolean(pageRes?.hasMore);
      this.state.portalTotalItems = Number(pageRes?.totalItems) || merged.length;
    } catch (err) {
      log.logError(err, { details: { action: "loadMorePortalTournaments" } });
      this.showToast("⚠️ Không tải thêm được danh sách giải đấu. Vui lòng thử lại!");
    } finally {
      this.state.portalLoadingMore = false;
      this.renderPortalPublicTournaments();
    }
  },

  async refreshPortalTournaments() {
    await this.loadPortalTournaments();
    this.showToast("Đã cập nhật danh sách giải đấu công khai!");
  },

  renderPortalAuthButtons() {
    const loggedIn = Boolean(this.state.systemAdminLoggedIn);
    toggleElHidden("btn-portal-login", loggedIn);
    toggleElHidden("btn-portal-dashboard", !loggedIn);
    toggleElHidden("btn-portal-logout", !loggedIn);
  },

  openPortalPrivateNotice(tournamentName = "") {
    const cleanName = String(tournamentName || "").trim();
    const displayTitle = cleanName ? `"${cleanName}"` : "giải đấu này";
    return this.showConfirmDialog?.({
      title: "Truy cập Livescore giải đấu",
      message: `Giải đấu ${displayTitle} áp dụng chế độ bảo mật đường dẫn riêng.\n\nVui lòng liên hệ Ban Tổ Chức (BTC) giải để nhận đường dẫn xem Livescore trực tiếp.`,
      details: [
        "Nếu bạn đã có đường dẫn riêng từ Ban Tổ Chức, vui lòng mở trực tiếp đường dẫn đó trên trình duyệt."
      ],
      confirmText: "Đã hiểu",
      cancelText: null,
      tone: "emerald",
      icon: "🔒"
    });
  },

  renderPortalPublicTournaments() {
    this.renderPortalAuthButtons();
    const listEl = document.getElementById("portal-public-list");
    if (!listEl) return;

    // Chỉ hiển thị các giải được bật isPublicOnPortal === true (tách riêng khỏi state Dashboard Admin)
    const sourceList =
      this.state.portalLoadedOnce && Array.isArray(this.state.portalPublicTournaments)
        ? this.state.portalPublicTournaments
        : Array.isArray(this.state.portalPublicTournaments) && this.state.portalPublicTournaments.length > 0
          ? this.state.portalPublicTournaments
          : this.state.tournamentsIndex || [];
    const publicList = sourceList.filter((t) => t && t.isPublicOnPortal === true);

    if (publicList.length === 0) {
      listEl.innerHTML = "";
      toggleElHidden("portal-public-empty", false);
      toggleElHidden("portal-public-load-more-wrap", true);
      return;
    }

    toggleElHidden("portal-public-empty", true);

    const isSystemAdmin = Boolean(this.state.systemAdminLoggedIn);
    const extractComparableDate = (item, preferEnd = false) => {
      const candidates = preferEnd
        ? [item?.endDate, item?.startDate, item?.dateRangeText]
        : [item?.startDate, item?.dateRangeText, item?.endDate];
      for (const raw of candidates) {
        const s = String(raw || "").trim();
        if (!s) continue;
        const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
        if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
        const vn = s.match(/(\d{2})\/(\d{2})\/(\d{4})/);
        if (vn) return `${vn[3]}-${vn[2]}-${vn[1]}`;
      }
      return "";
    };

    const grouped = {
      ongoing: [],
      upcoming: [],
      ended: []
    };
    publicList.forEach((item) => {
      const groupKey = classifyPortalTournamentStatus(item);
      if (grouped[groupKey]) grouped[groupKey].push(item);
      else grouped.ongoing.push(item);
    });

    grouped.ongoing.sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
    grouped.upcoming.sort((a, b) => {
      const da = extractComparableDate(a, false) || "9999-99-99";
      const db = extractComparableDate(b, false) || "9999-99-99";
      const cmp = da.localeCompare(db);
      return cmp !== 0 ? cmp : (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0);
    });
    grouped.ended.sort((a, b) => {
      const da = extractComparableDate(a, true) || "0000-00-00";
      const db = extractComparableDate(b, true) || "0000-00-00";
      const cmp = db.localeCompare(da);
      return cmp !== 0 ? cmp : (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0);
    });

    const renderCard = (item, statusKey) => {
      const safeSlug = escapeJsStr(item.slug);
      const safeNameJs = escapeJsStr(item.name || "giải đấu này");
      const combos = (item.activeCourseCombos || [item.courseCombo || "AB"]).map((c) => `Sân ${c}`).join(" + ");
      const fmtBadge = getFormatShortBadge(item.formatType);
      const dateText = formatDateRangeVN(item.startDate, item.endDate) || item.dateRangeText || "";
      const coverUrl = sanitizeBannerThumbUrl(item.bannerThumbUrl, item.bannerUrl);
      const coverHtml = coverUrl
        ? `
          <div class="relative aspect-[16/9] w-full overflow-hidden bg-slate-900 border-b border-slate-200/80">
            <img src="${escapeHtml(coverUrl)}" alt="" aria-hidden="true" class="absolute inset-0 w-full h-full object-cover scale-110 blur-lg opacity-45 pointer-events-none" />
            <img src="${escapeHtml(coverUrl)}" alt="${escapeHtml(item.name)}" loading="lazy"
              onerror="this.closest('.relative')?.remove()"
              class="relative z-10 w-full h-full object-contain transition-transform duration-300 group-hover:scale-[1.03]" />
          </div>
        `
        : "";

      const statusBadgeHtml =
        statusKey === "upcoming"
          ? `<span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-sky-50 border border-sky-200 text-sky-800 text-[10px] font-black">🕒 Sắp diễn ra</span>`
          : statusKey === "ended"
            ? `<span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-slate-100 border border-slate-200 text-slate-600 text-[10px] font-black">🏁 Đã kết thúc</span>`
            : `<span class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-800 text-[10px] font-black"><span class="w-1.5 h-1.5 rounded-full bg-emerald-500 live-dot"></span><span>Đang diễn ra</span></span>`;

      const onClickExpr = isSystemAdmin
        ? `App.openTournamentSlug('${safeSlug}')`
        : `App.openPortalPrivateNotice('${safeNameJs}')`;
      const footerLeftHtml = isSystemAdmin
        ? `<span class="font-bold text-emerald-700 truncate">🔓 Quyền quản trị</span>`
        : `<span class="font-semibold text-slate-500 truncate">🔒 Link riêng từ BTC</span>`;
      const footerRightHtml = isSystemAdmin
        ? `<span class="font-extrabold text-emerald-700 group-hover:translate-x-0.5 transition shrink-0">Xem Live Score →</span>`
        : `<span class="font-extrabold text-amber-700 group-hover:translate-x-0.5 transition shrink-0">Liên hệ BTC →</span>`;

      return `
        <article onclick="${onClickExpr}" class="cursor-pointer group bg-white rounded-2xl border border-slate-200 ${
          isSystemAdmin ? "hover:border-emerald-500" : "hover:border-amber-400"
        } shadow-xs hover:shadow-lg transition overflow-hidden flex flex-col justify-between">
          ${coverHtml}
          <div class="p-5 flex-1 flex flex-col justify-between gap-4">
            <div class="space-y-2.5">
              <div class="flex items-center justify-between gap-1.5 flex-wrap">
                <div class="flex items-center gap-1.5 flex-wrap">
                  ${statusBadgeHtml}
                  <span class="inline-flex items-center px-2 py-0.5 rounded-full bg-slate-100 border border-slate-200 text-slate-700 text-[10px] font-extrabold">
                    ${escapeHtml(fmtBadge)}
                  </span>
                </div>
                <span class="px-2 py-0.5 rounded-md bg-amber-50 border border-amber-200 text-amber-900 text-[10px] font-black">
                  ⛳ ${escapeHtml(combos)}
                </span>
              </div>
              <div>
                <h3 class="text-base sm:text-lg font-black text-slate-900 group-hover:text-emerald-800 transition leading-snug">
                  ${escapeHtml(item.name)}
                </h3>
                ${
                  dateText
                    ? `<div class="text-[11px] font-bold text-emerald-700 mt-1">📅 ${escapeHtml(dateText)}</div>`
                    : ""
                }
                <p class="text-xs text-slate-500 mt-1 line-clamp-2">${escapeHtml(item.subtitle || "Dragon Golf Links")}</p>
              </div>
            </div>

            <div class="pt-3 border-t border-slate-100 flex items-center justify-between gap-2 text-xs">
              ${footerLeftHtml}
              ${footerRightHtml}
            </div>
          </div>
        </article>
      `;
    };

    const sectionsMeta = [
      {
        key: "ongoing",
        title: "Đang diễn ra",
        dotClass: "bg-emerald-500 live-dot",
        countClass: "bg-emerald-100 text-emerald-800 border-emerald-200",
        titleClass: "text-emerald-950"
      },
      {
        key: "upcoming",
        title: "Sắp diễn ra",
        dotClass: "bg-sky-500",
        countClass: "bg-sky-100 text-sky-800 border-sky-200",
        titleClass: "text-slate-900"
      },
      {
        key: "ended",
        title: "Đã kết thúc",
        dotClass: "bg-slate-400",
        countClass: "bg-slate-100 text-slate-700 border-slate-200",
        titleClass: "text-slate-700"
      }
    ];

    listEl.innerHTML = sectionsMeta
      .filter((sec) => grouped[sec.key].length > 0)
      .map((sec) => {
        const items = grouped[sec.key];
        return `
          <section data-portal-status-group="${sec.key}" class="space-y-3.5">
            <div class="flex items-center justify-between gap-2 pb-2 border-b border-slate-200/80">
              <div class="flex items-center gap-2">
                <span class="w-2.5 h-2.5 rounded-full ${sec.dotClass}"></span>
                <h3 class="text-sm sm:text-base font-black tracking-tight ${sec.titleClass}">${sec.title}</h3>
                <span class="px-2 py-0.5 rounded-full border text-[11px] font-black tabular-nums ${sec.countClass}">${items.length}</span>
              </div>
            </div>
            <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              ${items.map((item) => renderCard(item, sec.key)).join("")}
            </div>
          </section>
        `;
      })
      .join("");

    const loadMoreWrap = document.getElementById("portal-public-load-more-wrap");
    if (loadMoreWrap) {
      if (this.state.portalHasMore) {
        const totalItems = Math.max(publicList.length, Number(this.state.portalTotalItems) || 0);
        const loadingMore = Boolean(this.state.portalLoadingMore);
        loadMoreWrap.classList.remove("hidden");
        loadMoreWrap.innerHTML = `
          <button type="button" onclick="App.loadMorePortalTournaments()" ${loadingMore ? "disabled" : ""}
            class="inline-flex items-center gap-2 px-5 py-2.5 rounded-2xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white text-xs sm:text-sm font-extrabold shadow-sm transition">
            <span>${loadingMore ? "Đang tải thêm giải đấu..." : "Xem thêm giải đấu"}</span>
            ${
              totalItems > publicList.length
                ? `<span class="px-2 py-0.5 rounded-full bg-white/15 text-[11px] font-bold tabular-nums">${publicList.length}/${totalItems}</span>`
                : ""
            }
          </button>
        `;
      } else {
        loadMoreWrap.classList.add("hidden");
        loadMoreWrap.innerHTML = "";
      }
    }
  },

  onHeroBannerImageLoad(imgEl) {
    const s = this.state.tournament?.settings;
    if (!s || !imgEl) return;
    const w = imgEl.naturalWidth || 0;
    const h = imgEl.naturalHeight || 0;
    if (w <= 0 || h <= 0) return;
    if (Number(s.bannerAspectRatio) > 0) return;
    const ratio = normalizeBannerAspectRatio(w / h);
    if (!ratio || s._detectedBannerAspectRatio === ratio) return;
    const prevLayout = resolveEffectiveBannerLayout(s.bannerDisplayMode, s._detectedBannerAspectRatio || 0);
    s._detectedBannerAspectRatio = ratio;
    const nextLayout = resolveEffectiveBannerLayout(s.bannerDisplayMode, ratio);
    if (nextLayout !== prevLayout && this.state.view === "leaderboard" && this.state.evaluation) {
      LeaderboardUI.render(this, new Set(), { forceFullRender: true });
    }
  },

  handleConnectionUpdate(conn) {
    this.state.connection = conn;
    const demoBanner = document.getElementById("demo-banner");
    const caddieSyncPill = document.getElementById("caddie-sync-pill");
    const caddieSyncDot = document.getElementById("caddie-sync-dot");
    const caddieSyncText = document.getElementById("caddie-sync-text");
    const adminQuickBtn = document.getElementById("btn-admin-quick-engine");

    if (adminQuickBtn) {
      adminQuickBtn.innerHTML =
        conn.mode === "firebase"
          ? `<span>⚡ Chuyển đổi DB (${conn.engine === "rtdb" ? "RTDB" : "PocketBase"})</span>`
          : `<span>⚡ Chuyển đổi DB</span>`;
    }

    if (conn.mode === "firebase") {
      if (demoBanner) demoBanner.classList.add("hidden");
      const isRtdb = conn.engine === "rtdb";
      const pendingCount = Number(conn.pendingQueueCount) || 0;
      const isStorageDirty = Boolean(conn.storageDirty);
      const rejectedCount = Number(conn.rejectedCount) || 0;
      const isOnline = Boolean(conn.connected) && (typeof navigator === "undefined" || navigator.onLine !== false);
      if (caddieSyncPill && caddieSyncText) {
        if (rejectedCount > 0 && !conn.error && !this._savingHoleKeys.size && pendingCount === 0) {
          caddieSyncPill.className =
            "inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-rose-600/35 text-rose-100 text-[11px] font-extrabold shrink-0 hover:brightness-110 active:scale-95 transition";
          if (caddieSyncDot) caddieSyncDot.className = "w-1.5 h-1.5 rounded-full bg-rose-300";
          caddieSyncText.textContent = `Bị từ chối: ${rejectedCount}`;
          caddieSyncPill.title = "Có thao tác bị máy chủ từ chối — mở Admin/Audit để kiểm tra";
        } else if (this._savingHoleKeys.size > 0) {
          caddieSyncPill.className =
            "inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-sky-500/25 text-sky-200 text-[11px] font-bold shrink-0";
          if (caddieSyncDot) caddieSyncDot.className = "w-1.5 h-1.5 rounded-full bg-sky-400 animate-pulse";
          caddieSyncText.textContent = "Đang lưu…";
          caddieSyncPill.title = "Đang gửi điểm lên máy chủ";
        } else if (pendingCount > 0 && isStorageDirty) {
          caddieSyncPill.className =
            "inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-rose-600/35 text-rose-100 text-[11px] font-extrabold shrink-0 hover:brightness-110 active:scale-95 transition";
          if (caddieSyncDot) caddieSyncDot.className = "w-1.5 h-1.5 rounded-full bg-rose-300 animate-pulse";
          caddieSyncText.textContent = `Bộ nhớ đầy • Chờ gửi (${pendingCount})`;
          caddieSyncPill.title = `Bộ nhớ trình duyệt bị đầy — giữ nguyên trang để đồng bộ ${pendingCount} thao tác trong RAM!`;
        } else if (pendingCount > 0) {
          caddieSyncPill.className = isOnline
            ? "inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-amber-500/30 text-amber-200 text-[11px] font-extrabold shrink-0 hover:brightness-110 active:scale-95 transition"
            : "inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-rose-500/30 text-rose-200 text-[11px] font-extrabold shrink-0";
          if (caddieSyncDot) {
            caddieSyncDot.className = isOnline
              ? "w-1.5 h-1.5 rounded-full bg-amber-400 animate-pulse"
              : "w-1.5 h-1.5 rounded-full bg-rose-400 animate-pulse";
          }
          caddieSyncText.textContent = isOnline
            ? `Đang chờ gửi (${pendingCount})`
            : `Mất kết nối • Chờ gửi (${pendingCount})`;
          caddieSyncPill.title = `Có ${pendingCount} thao tác lưu tạm trên máy — bấm để thử đồng bộ ngay`;
        } else if (isOnline) {
          caddieSyncPill.className =
            "inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-500/20 text-emerald-300 text-[11px] font-bold shrink-0 hover:brightness-110 active:scale-95 transition";
          if (caddieSyncDot) caddieSyncDot.className = "w-1.5 h-1.5 rounded-full bg-emerald-400 live-dot";
          caddieSyncText.textContent = "Đã lưu";
          caddieSyncPill.title = `Đã đồng bộ (${isRtdb ? "RTDB" : "PocketBase"}) — bấm để làm mới`;
        } else if (conn.error) {
          caddieSyncPill.className =
            "inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-rose-500/25 text-rose-200 text-[11px] font-bold shrink-0";
          if (caddieSyncDot) caddieSyncDot.className = "w-1.5 h-1.5 rounded-full bg-rose-400";
          caddieSyncText.textContent = "Lỗi đồng bộ";
          caddieSyncPill.title = formatErrorForCaddie({
            code: conn.standardCode || conn.error
          });
        } else {
          caddieSyncPill.className =
            "inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-rose-500/25 text-rose-200 text-[11px] font-bold shrink-0";
          if (caddieSyncDot) caddieSyncDot.className = "w-1.5 h-1.5 rounded-full bg-rose-400";
          caddieSyncText.textContent = "Mất kết nối";
          caddieSyncPill.title = "Đang ngoại tuyến — điểm mới nhập sẽ được lưu tạm trên máy";
        }
      }
    } else {
      if (demoBanner) {
        const showDemo = this.state.view === "leaderboard" || this.state.view === "admin";
        demoBanner.classList.toggle("hidden", !showDemo);
      }
      if (caddieSyncPill && caddieSyncText) {
        caddieSyncPill.className =
          "inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-amber-500/20 text-amber-300 text-[11px] font-bold shrink-0";
        if (caddieSyncDot) caddieSyncDot.className = "w-1.5 h-1.5 rounded-full bg-amber-400";
        caddieSyncText.textContent = "Local";
      }
    }

    const guard = getCaddiePocketGuard();
    if (guard?.isEngaged?.()) {
      guard.refreshOverlay();
    }

    if (this.state.view === "admin" || this.state.engineModalOpen) {
      getAdminUI()?.renderEngineControlUI(this);
    }
    if (this.state.view === "admin" || this.state.opsDashboardOpen) {
      this._safeRenderOpsDashboard?.();
    }
    if (this.state.view === "score-entry") {
      getAdminUI()?.renderScoreEntryTopbar?.(this);
    }
    this._updateTvFooterStatus?.();
    LeaderboardUI.renderFreshnessBar?.(this);
  },

  handleDataUpdate(tournament) {
    const isStroke = isStrokePlayFormat(tournament.settings.formatType);
    const evalResult = evaluateTournamentCached(tournament, {
      slug: this.state.currentSlug || this.state.slug || ""
    });
    const evaluation = evalResult.evaluation;
    this.state.evaluationRevisionKey = evalResult.revisionKey || "";
    this.state.lastEvalMode = evalResult.mode || "full";
    this.state.lastDataUpdatedAt = Date.now();

    const prevSigs = this.state.prevItemSignatures;
    const changedIds = new Set();
    const nextSigs = {};

    if (isStroke) {
      evaluation.grossLeaderboard.forEach((g) => {
        const sig = `${g.played}|${g.rawGrossTotal}|${g.rawNet}|${g.officialNet}|${g.stablefordTotal}`;
        nextSigs[g.id] = sig;
        if (prevSigs[g.id] && prevSigs[g.id] !== sig) changedIds.add(g.id);
      });
    } else {
      evaluation.evaluatedMatches.forEach((m) => {
        const sig = `${m.stats.played}|${m.stats.shortStatus}|${m.stats.winner}|${m.stats.startingUp}`;
        nextSigs[m.id] = sig;
        if (prevSigs[m.id] && prevSigs[m.id] !== sig) changedIds.add(m.id);
      });
      // Tự động nhảy tab Ngày 2 nếu Ngày 2 đã mở công khai, ngược lại ở Ngày 1
      if (!this._initializedDefaultDayTab) {
        this._initializedDefaultDayTab = true;
        this.state.leaderboardDay = tournament.settings.showDay2Public ? "2" : "1";
      }
    }

    this.state.tournament = tournament;
    this.state.evaluation = evaluation;
    this.state.prevItemSignatures = nextSigs;
    this._syncPwaManifest(this.state.currentSlug, tournament?.settings?.name || "");
    this._onTvDataUpdated?.(tournament, evaluation);

    const deepLinkOpenGolferId = this._applyPendingLeaderboardDeepLink(tournament, evaluation, isStroke);

    this.applyTeamThemeColors(tournament.settings);
    if (typeof document !== "undefined") {
      document
        .getElementById("btn-nav-caddie")
        ?.classList.toggle("hidden", isNoLiveScoreFormat(tournament?.settings?.formatType));
    }

    // Deep-link ?pin=... cho cả Flight (Đấu gậy) và Match (Đối kháng) — xác thực qua Server Hash Claim
    if (this._pendingUrlPin && !this._resolvingUrlPin) {
      const pin = this._pendingUrlPin;
      this._pendingUrlPin = null;
      if (isNoLiveScoreFormat(tournament?.settings?.formatType)) {
        this.showToast("Thể thức Peoria không dùng Caddie Live Score — vui lòng vào Admin → Nhập Điểm Tay.");
      } else {
        this._resolvingUrlPin = true;
        this.showToast("⏳ Đang xác thực mã PIN…");
        DataService.verifyTournamentPin(pin, "caddie")
          .then(async (res) => {
            if (res && res.ok && res.role === "caddie") {
              await loadCaddieModule(this);
              if (res.entityType === "flight") this.enterCaddieFlight(res.entityId);
              else if (res.entityType === "match") this.enterCaddieMatch(res.entityId);
            } else if (res?.error) {
              this.showToast(`⚠️ ${res.error}`);
            }
          })
          .finally(() => {
            this._resolvingUrlPin = false;
          });
      }
    }

    // Nếu đang ở màn hình loading / not-found / portal / dashboard khi nhận dữ liệu giải -> mở đúng view đích (`admin`, `score-entry` hoặc `leaderboard`)
    let hasPendingTv = false;
    if (
      this.state.view === "loading" ||
      this.state.view === "not-found" ||
      this.state.view === "portal" ||
      this.state.view === "dashboard"
    ) {
      const pendingView = this._pendingOpenViewAfterLoad;
      this._pendingOpenViewAfterLoad = null;
      if (pendingView === "score-entry") {
        const pendingFid = this._pendingScoreEntryFlightId || "";
        this._pendingScoreEntryFlightId = "";
        if (isStroke && (this.state.adminUnlocked || this.state.systemAdminLoggedIn)) {
          this.openScoreEntry(pendingFid);
        } else if (isStroke) {
          this.navigate("leaderboard");
          this._pendingOpenScoreEntryFlightId = pendingFid || "__default__";
          this.openPinModal("admin");
        } else {
          this.navigate("leaderboard");
        }
      } else {
        const nextTargetView = pendingView === "admin" && this.state.adminUnlocked ? "admin" : "leaderboard";
        this.navigate(nextTargetView);
      }
      hasPendingTv = Boolean(this._pendingUrlTvConfig?.enabled && this.state.view === "leaderboard" && !this._pendingUrlPin);
      if (hasPendingTv) {
        const tvCfg = this._pendingUrlTvConfig;
        this._pendingUrlTvConfig = null;
        loadTvMode(this)
          .then(() => {
            if (this.state.view === "leaderboard") {
              this.setTvMode(true, {
                fromUrl: true,
                pageSec: tvCfg.pageSec,
                rotateEnabled: tvCfg.rotateEnabled,
                rotateSec: tvCfg.rotateSec
              });
            }
          })
          .catch(() => {});
      }
    } else if (this.state.view === "leaderboard") {
      hasPendingTv = Boolean(this._pendingUrlTvConfig?.enabled && !this._pendingUrlPin);
      // Gộp nhiều event trong cùng tick và chỉ keyed-patch khi người dùng thực sự đang xem Leaderboard
      if (typeof LeaderboardUI.scheduleRender === "function") {
        LeaderboardUI.scheduleRender(this, changedIds);
      } else {
        LeaderboardUI.render(this, changedIds);
      }
      LeaderboardUI.renderFreshnessBar?.(this);
    }

    if (
      deepLinkOpenGolferId &&
      this.state.view === "leaderboard" &&
      !this.state.tvMode &&
      !hasPendingTv &&
      typeof this.openGolferScorecard === "function"
    ) {
      this.openGolferScorecard(deepLinkOpenGolferId);
    }

    // Tự động khôi phục màn hình Caddie nếu reload trang trong vòng 24h (không cần nhập lại PIN)
    this._tryResumeCaddieSession();

    if (this.state.view === "caddie") {
      const caddieUI = getCaddieUI();
      if (!caddieUI || !this._caddieActionsLoaded) {
        loadCaddieModule(this)
          .then((ui) => {
            if (this.state.view === "caddie" && ui) {
              ui.render(this);
            }
          })
          .catch(() => {});
      } else {
        if (isStroke) {
          const exists = tournament.flights.some((f) => f.id === this.state.activeCaddieFlightId);
          if (exists) caddieUI.render(this);
          else {
            this.showToast("Flight này không còn tồn tại.");
            this.exitCaddieMode();
          }
        } else {
          const exists = tournament.matches.some((m) => m.id === this.state.activeCaddieMatchId);
          if (exists) caddieUI.render(this);
          else {
            this.showToast("Trận đấu này không còn tồn tại.");
            this.exitCaddieMode();
          }
        }
        const guard = getCaddiePocketGuard();
        if (guard?.isEngaged?.()) {
          guard.refreshOverlay();
        }
      }
    }

    if (this.state.adminUnlocked) {
      this.maybeSchedulePeriodicServerBackup(tournament);
    }

    if (this.state.view === "admin") {
      if (!this._adminViewLoading) {
        getAdminUI()?.renderAll(this, { fromBackground: true });
      }
      if (this.state.officialExportModalOpen) {
        this._safeRenderOfficialExportModal?.();
      }
      if (this.state.htmlExportModalOpen) {
        this._safeRenderHtmlExportModal?.();
      }
    } else if (this.state.view === "score-entry") {
      this.refreshScoreEntryIfOpen?.();
      if (this.state.auditModalOpen) {
        this._safeRenderAuditModal?.();
      }
    } else if (this.state.opsDashboardOpen) {
      this._safeRenderOpsDashboard?.();
    } else if (this.state.auditModalOpen) {
      this._safeRenderAuditModal?.();
    } else if (this.state.officialExportModalOpen) {
      this._safeRenderOfficialExportModal?.();
    } else if (this.state.htmlExportModalOpen) {
      this._safeRenderHtmlExportModal?.();
    }

    if (this.state.openScorecardId) {
      if (this.state.openScorecardType === "golfer") {
        const ok = LeaderboardUI.renderGolferScorecardModal(this, this.state.openScorecardId);
        if (!ok) this.closeScorecardModal();
      } else if (this.state.openScorecardType === "match") {
        const ok = LeaderboardUI.renderMatchScorecardModal(this, this.state.openScorecardId);
        if (!ok) this.closeScorecardModal();
      }
    }
  },

  applyTeamThemeColors(settings) {
    const colorA = sanitizeHexColor(settings.teamAColor, "#ea580c");
    const colorB = sanitizeHexColor(settings.teamBColor, "#1e3a8a");
    const root = document.documentElement.style;
    root.setProperty("--team-a", colorA);
    root.setProperty("--team-a-soft", hexToRgbaSafe(colorA, 0.14, "#ea580c"));
    root.setProperty("--team-a-border", hexToRgbaSafe(colorA, 0.4, "#ea580c"));
    root.setProperty("--team-b", colorB);
    root.setProperty("--team-b-soft", hexToRgbaSafe(colorB, 0.14, "#1e3a8a"));
    root.setProperty("--team-b-border", hexToRgbaSafe(colorB, 0.4, "#1e3a8a"));
  },

  // ==========================================================================
  // 2. ĐIỀU HƯỚNG, TV MODE & BỘ LỌC BẢNG XẾP HẠNG
  // ==========================================================================
  navigate(viewName) {
    if (this.state.view === "caddie" && viewName !== "caddie") {
      this.clearCaddieLockTimer?.();
      getCaddiePocketGuard()?.destroy?.();
      getCaddieUI()?.cleanupStrokeV2Ui?.();
      const sheetMod = getCaddieBottomSheet();
      sheetMod?.closeActiveCaddieSheet?.();
      sheetMod?.hideMissingHolesBanner?.();
      this.state.caddieSoftUnlockedHoles = {};
      this.state.caddieActiveHole = null;
      this.state.caddieActivePlayerId = null;
      this.state.caddieV2Tab = "entry";
      this.state.caddieHolePickerOpen = false;
      this.state.caddieTenPlusOpen = false;
      this.state.caddieForceEntry = false;
      this.state.caddieClaimedPlayerIds = [];
      this.state.caddiePlayerPickerOpen = false;
      this.state.caddieSingleSubView = "entry";
      this.state.caddieStartHolePickerOpen = false;
    }
    if (this.state.view === "score-entry" && viewName !== "score-entry" && this.state.scoreEntry) {
      this.state.scoreEntry.open = false;
    }
    if (viewName !== "dashboard") {
      this.closeCreateTournamentModal?.();
      if (typeof document !== "undefined") {
        const ctModal = document.getElementById("modal-create-tournament");
        if (ctModal && !ctModal.classList.contains("hidden")) {
          ctModal.classList.add("hidden");
          if (!this.state.openScorecardId && !this.state.engineModalOpen) {
            document.body.style.overflow = "";
          }
        }
      }
    }
    if (viewName !== "admin" && this.state.opsDashboardOpen) {
      this.closeOpsDashboard?.();
    }
    if (viewName !== "admin" && viewName !== "score-entry" && this.state.auditModalOpen) {
      this.closeAuditModal?.();
    }
    if (viewName !== "admin" && viewName !== "score-entry" && this.state.scorecardScan?.open) {
      this.closeScorecardScanModal?.();
    }
    if (viewName !== "admin" && this.state.officialExportModalOpen) {
      this.closeOfficialExportModal?.();
    }
    if (viewName !== "admin" && this.state.htmlExportModalOpen) {
      this.closeHtmlExportModal?.();
    }
    if (viewName !== "admin" && this.state.preflightModalOpen) {
      this.closePreflightModal?.();
    }
    if (viewName !== "admin" && this.state.swapGolfersModal?.open) {
      this.closeSwapGolfersModal?.();
    }
    if (
      viewName !== "admin" &&
      (this.state.smartRosterUpload ||
        (typeof document !== "undefined" &&
          !document.getElementById("modal-smart-roster-upload")?.classList.contains("hidden")))
    ) {
      this.closeSmartRosterUploadModal?.({ force: true });
    }
    if (viewName !== "leaderboard") {
      this.state.highlightedGolferId = "";
      if (this.state.openScorecardId || this._scorecardModalPushedHistory) {
        this.closeScorecardModal?.({ skipHistoryBack: true });
      }
    }

    if (this.state.view === "caddie" && viewName !== "caddie") {
      Promise.resolve(this.flushAllPendingCaddieDrafts?.())
        .catch(() => {})
        .then(() => DataService.flushOfflineQueue?.())
        .catch(() => {});
    }

    this.state.view = viewName;
    const btnTv = document.getElementById("btn-tv-mode");
    const isTournamentNavbarView = viewName === "leaderboard" || viewName === "admin";

    toggleElHidden("view-portal", viewName !== "portal");
    toggleElHidden("view-dashboard", viewName !== "dashboard");
    toggleElHidden("view-loading", viewName !== "loading");
    toggleElHidden("view-not-found", viewName !== "not-found");
    toggleElHidden("view-leaderboard", viewName !== "leaderboard");
    toggleElHidden("view-caddie", viewName !== "caddie");
    toggleElHidden("view-admin", viewName !== "admin");
    toggleElHidden("view-admin-score-entry", viewName !== "score-entry");
    toggleElHidden("main-navbar", !isTournamentNavbarView);

    const demoBanner = document.getElementById("demo-banner");
    if (demoBanner) {
      const showDemo = this.state.connection?.mode !== "firebase" && (viewName === "leaderboard" || viewName === "admin");
      demoBanner.classList.toggle("hidden", !showDemo);
    }

    if (btnTv) {
      btnTv.classList.toggle("sm:inline-flex", viewName === "leaderboard");
      if (viewName !== "leaderboard") btnTv.classList.add("hidden");
    }
    document
      .getElementById("btn-nav-caddie")
      ?.classList.toggle("hidden", isNoLiveScoreFormat(this.state.tournament?.settings?.formatType));

    if (viewName !== "leaderboard" && this.state.tvMode) {
      this.setTvMode(false);
    }
    if (viewName !== "leaderboard") {
      this._stopLeaderboardFreshnessTimer();
    }

    const caddieEntityType =
      viewName === "caddie"
        ? this.state.activeCaddieFlightId
          ? "flight"
          : this.state.activeCaddieMatchId
            ? "match"
            : ""
        : "";
    const caddieEntityId =
      viewName === "caddie"
        ? this.state.activeCaddieFlightId || this.state.activeCaddieMatchId || ""
        : "";

    DataService.setClientContext({
      view: viewName === "score-entry" ? "admin" : viewName,
      tvMode: this.state.tvMode,
      adminUnlocked: this.state.adminUnlocked,
      caddieEntityType,
      caddieEntityId
    });

    if (viewName === "portal") {
      this.renderPortalAuthButtons();
    } else if (viewName === "dashboard") {
      if (getAdminUI() && this._adminActionsLoaded) {
        getAdminUI().ensureMounted();
        setElText("dashboard-admin-user", this.state.systemAdminUsername || "admin");
        getAdminUI().renderDashboardList(this);
      } else {
        const dashEl = document.getElementById("view-dashboard");
        if (dashEl && dashEl.dataset.mounted !== "1") {
          dashEl.innerHTML = `<div class="min-h-[60vh] flex items-center justify-center p-6 text-sm font-bold text-slate-500">Đang tải giao diện Quản lý giải đấu…</div>`;
        }
        Promise.all([loadAdminUI(), loadAdminActions(this)])
          .then(([ui]) => {
            if (this.state.view !== "dashboard") return;
            setElText("dashboard-admin-user", this.state.systemAdminUsername || "admin");
            ui.renderDashboardList(this);
          })
          .catch((err) => {
            log.logError(err, { code: ERROR_CODES.MODULE_LOAD_FAILED, details: { view: "dashboard" } });
            this._handleViewChunkLoadError("view-dashboard", "Quản lý giải đấu", err);
          });
      }
    } else if (viewName === "leaderboard") {
      LeaderboardUI.render(this);
      LeaderboardUI.renderFreshnessBar?.(this);
      this._startLeaderboardFreshnessTimer();
    } else if (viewName === "caddie") {
      const caddieUI = getCaddieUI();
      if (caddieUI && this._caddieActionsLoaded) {
        caddieUI.render(this);
      } else {
        const holesEl = document.getElementById("caddie-holes-list");
        if (holesEl && !caddieUI) {
          holesEl.innerHTML = `<div class="min-h-[45vh] flex flex-col items-center justify-center gap-3 p-6 text-sm font-bold text-slate-600"><span class="w-8 h-8 rounded-full border-4 border-orange-200 border-t-orange-600 animate-spin"></span><span>Đang tải giao diện Caddie…</span></div>`;
        }
        loadCaddieModule(this)
          .then((ui) => {
            if (this.state.view !== "caddie") return;
            ui.render(this);
          })
          .catch((err) => {
            log.logError(err, { code: ERROR_CODES.MODULE_LOAD_FAILED, details: { view: "caddie" } });
            this._handleViewChunkLoadError("view-caddie", "Caddie", err);
          });
      }
    } else if (viewName === "admin") {
      setElText("nav-title", "Quản Trị Giải Đấu (Admin)");
      setElText("nav-subtitle", "Dragon Golf Links • Ban Tổ Chức");
      if (getAdminUI() && this._adminActionsLoaded) {
        this._renderAdminViewOnEnter(getAdminUI());
      } else {
        const adminEl = document.getElementById("view-admin");
        if (adminEl && adminEl.dataset.mounted !== "1") {
          adminEl.innerHTML = `<div class="min-h-[60vh] flex flex-col items-center justify-center gap-3 p-6 text-sm font-bold text-slate-600"><span class="w-8 h-8 rounded-full border-4 border-emerald-200 border-t-emerald-600 animate-spin"></span><span>Đang tải giao diện Quản trị…</span></div>`;
        }
        this._adminViewLoading = true;
        Promise.all([loadAdminUI(), loadAdminActions(this)])
          .then(([ui]) => {
            if (this.state.view !== "admin") return;
            this._renderAdminViewOnEnter(ui);
          })
          .catch((err) => {
            log.logError(err, { code: ERROR_CODES.MODULE_LOAD_FAILED, details: { view: "admin" } });
            this._handleViewChunkLoadError("view-admin", "Quản trị", err);
          })
          .finally(() => {
            this._adminViewLoading = false;
          });
      }
    }

    window.scrollTo({ top: 0, behavior: "instant" });
  },

  _handleViewChunkLoadError(containerId, viewLabel, err) {
    const msg = String(err?.message || err || "");
    const isStaleChunk =
      /dynamically imported module|importing a module script failed|mime type|loading chunk/i.test(msg);

    if (isStaleChunk && typeof window !== "undefined") {
      try {
        const key = "dgl_chunk_reload_at";
        const lastReload = Number(sessionStorage.getItem(key) || 0);
        const now = Date.now();
        if (!lastReload || now - lastReload > 30000) {
          sessionStorage.setItem(key, String(now));
          this.showToast("🔄 Đang cập nhật phiên bản mới…");
          const cleanup =
            typeof caches !== "undefined"
              ? caches
                  .keys()
                  .then((keys) => Promise.all(keys.map((k) => caches.delete(k))))
                  .catch(() => {})
              : Promise.resolve();
          Promise.resolve(cleanup).finally(() => {
            window.location.reload();
          });
          return;
        }
      } catch (_) {}
    }

    this.showToast(`⚠️ Không tải được giao diện ${viewLabel}. Vui lòng tải lại trang!`);
    const errorHtml = `<div class="min-h-[45vh] flex flex-col items-center justify-center gap-4 p-6 text-center"><div class="text-sm font-bold text-slate-700">Không tải được giao diện ${viewLabel} (phiên bản mới vừa được cập nhật hoặc mạng chập chờn).</div><button type="button" onclick="window.location.reload()" class="px-4 py-2.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-bold shadow-sm transition-colors">🔄 Tải lại trang</button></div>`;
    if (containerId === "view-caddie") {
      const holesEl = document.getElementById("caddie-holes-list");
      if (holesEl) {
        holesEl.innerHTML = errorHtml;
        return;
      }
    }
    const container = document.getElementById(containerId);
    if (container && container.dataset.mounted !== "1") {
      container.innerHTML = errorHtml;
    }
  },

  _renderAdminViewOnEnter(ui) {
    ui.ensureMounted();
    ui.initSetupDraftFromCurrent(this);
    const t = this.state.tournament;
    const isStroke = isStrokePlayFormat(t?.settings?.formatType);
    const hasItems = isStroke ? (t?.flights?.length || 0) > 0 : (t?.matches?.length || 0) > 0;
    this.state.adminFlightFormOpen = !hasItems;
    this.state.adminMatchFormOpen = !hasItems;
    this.state.adminFlightSearchQuery = "";
    this.state.adminMatchSearchQuery = "";
    this.state.openAdminAccordion = hasItems ? null : "setup";
    if (isStroke) {
      ui.initStrokeFlightDraft(this, null);
    } else {
      this.resetMatchForm();
    }
    ui.renderAll(this);
  },

  setLeaderboardDay(day) {
    this.state.leaderboardDay = String(day);
    LeaderboardUI.render(this, new Set(), { forceFullRender: true });
  },

  setLeaderboardFilter(filter) {
    this.state.leaderboardFilter = filter;
    LeaderboardUI.render(this, new Set(), { forceFullRender: false });
  },

  setStrokeCompetitionTab(tab) {
    this.state.strokeCompetitionTab = tab === "team" ? "team" : "individual";
    LeaderboardUI.render(this, new Set(), { forceFullRender: true });
  },

  setStrokeTeamViewMode(mode) {
    this.state.strokeTeamViewMode = mode === "by_division" ? "by_division" : "by_club";
    LeaderboardUI.render(this, new Set(), { forceFullRender: false });
  },

  setStrokeTeamClubFilter(clubKey) {
    this.state.strokeTeamClubFilter = clubKey || "all";
    LeaderboardUI.render(this, new Set(), { forceFullRender: false });
  },

  setStrokeDivisionTab(tabId) {
    this.state.strokeDivisionTab = tabId;
    this.state.strokeDisplayMode = "table";
    this.state.strokeVisibleRowLimit = 200;
    this.state.strokeShowAllRows = false;
    this.state.highlightedGolferId = "";
    LeaderboardUI.render(this, new Set(), { forceFullRender: true });
  },

  setStrokeDisplayMode(mode) {
    this.state.strokeDisplayMode = mode === "flights" ? "flights" : "table";
    LeaderboardUI.render(this, new Set(), { forceFullRender: true });
  },

  expandStrokeLeaderboardWindow() {
    const cur = Math.max(200, Number(this.state.strokeVisibleRowLimit) || 200);
    this.state.strokeVisibleRowLimit = cur + 200;
    LeaderboardUI.render(this, new Set(), { forceFullRender: false });
  },

  showAllStrokeLeaderboardRows() {
    this.state.strokeShowAllRows = true;
    LeaderboardUI.render(this, new Set(), { forceFullRender: false });
  },

  toggleGolferExpanded(golferId) {
    if (!golferId || this.state.tvMode) return;
    if (!(this.state.expandedGolferIds instanceof Set)) {
      this.state.expandedGolferIds = new Set();
    }
    if (this.state.expandedGolferIds.has(golferId)) {
      this.state.expandedGolferIds.delete(golferId);
    } else {
      this.state.expandedGolferIds.add(golferId);
    }
    LeaderboardUI.render(this, new Set(), { forceFullRender: false });
  },

  collapseAllExpandedGolfers() {
    if (this.state.expandedGolferIds instanceof Set && this.state.expandedGolferIds.size > 0) {
      this.state.expandedGolferIds.clear();
      LeaderboardUI.render(this, new Set(), { forceFullRender: false });
    }
  },

  _applyPendingLeaderboardDeepLink(tournament, evaluation, isStroke) {
    const dl = this._pendingLeaderboardDeepLink;
    if (!dl || this._pendingUrlPin) return "";
    this._pendingLeaderboardDeepLink = null;

    const statusAliasMap = {
      all: "all",
      live: "live",
      playing: "live",
      finished: "finished",
      upcoming: "upcoming",
      not_started: "upcoming"
    };

    if (isStroke) {
      if (dl.division) {
        const divLower = dl.division.toLowerCase();
        const enableBestGross = tournament?.settings?.prizeConfig?.enableBestGross !== false;
        const enableBestNet = Boolean(tournament?.settings?.prizeConfig?.enableBestNet);
        const showOverallTab = !enableBestGross && !enableBestNet;
        if (divLower === "team" && evaluation?.teamCompetition?.enabled) {
          this.state.strokeCompetitionTab = "team";
        } else if ((divLower === "best_gross" || divLower === "gross") && enableBestGross) {
          this.state.strokeCompetitionTab = "individual";
          this.state.strokeDivisionTab = "gross";
        } else if ((divLower === "best_net" || divLower === "net_all") && enableBestNet) {
          this.state.strokeCompetitionTab = "individual";
          this.state.strokeDivisionTab = "net_all";
        } else if ((divLower === "overall" || divLower === "all") && showOverallTab) {
          this.state.strokeCompetitionTab = "individual";
          this.state.strokeDivisionTab = "overall";
        } else {
          const matchedDiv = (evaluation?.divisions || []).find(
            (d) => String(d.id || "").toLowerCase() === divLower
          );
          if (matchedDiv) {
            this.state.strokeCompetitionTab = "individual";
            this.state.strokeDivisionTab = matchedDiv.id;
          }
        }
      }

      if (dl.status && statusAliasMap[dl.status]) {
        this.state.strokeStatusFilter = statusAliasMap[dl.status];
      }

      if (dl.q) {
        this.state.strokeSearchQuery = dl.q;
        this.state.strokeFiltersOpen = true;
        if (typeof document !== "undefined") {
          const searchInput = document.getElementById("stroke-search-input");
          if (searchInput) searchInput.value = dl.q;
        }
      }

      if (dl.flight) {
        const fTarget = dl.flight.toLowerCase();
        const matchedFlight = (evaluation?.evaluatedFlights || []).find(
          (fl) =>
            String(fl.id || "").toLowerCase() === fTarget ||
            String(fl.flightCode || "").toLowerCase() === fTarget ||
            String(fl.flightName || "").toLowerCase() === fTarget
        );
        this.state.strokeCompetitionTab = "individual";
        this.state.strokeDisplayMode = "flights";
        if (!dl.q && matchedFlight) {
          this.state.strokeSearchQuery = matchedFlight.flightName || dl.flight;
          this.state.strokeFiltersOpen = true;
          if (typeof document !== "undefined") {
            const searchInput = document.getElementById("stroke-search-input");
            if (searchInput) searchInput.value = this.state.strokeSearchQuery;
          }
        }
      }

      if (dl.golfer) {
        const gTarget = dl.golfer.toLowerCase();
        const allPool = [
          ...(evaluation?.grossLeaderboard || []),
          ...(evaluation?.excludedGolfers || [])
        ];
        const matchedGolfer = allPool.find((g) => String(g.id || "").toLowerCase() === gTarget);
        if (matchedGolfer) {
          this.state.highlightedGolferId = matchedGolfer.id;
          this.state.strokeCompetitionTab = "individual";
          this.state.strokeDisplayMode = "table";
          return matchedGolfer.id;
        }
      }
      return "";
    }

    // Match Play deep links
    if (dl.status) {
      const mapped = statusAliasMap[dl.status] || (dl.status === "4b" ? "4B" : dl.status === "sm" ? "SM" : "");
      if (mapped) {
        this.state.leaderboardFilter = mapped;
      }
    }
    if (dl.q) {
      this.state.matchSearchQuery = dl.q;
    }
    return "";
  },

  buildLeaderboardDeepLink(extraParams = {}) {
    if (typeof window === "undefined") return "";
    const slug = this.state.currentSlug || this.getRouteSlugFromLocation?.() || "";
    const origin = window.location?.origin || "";
    const basePath = slug ? `/${encodeURIComponent(slug)}` : window.location?.pathname || "/";
    const params = new URLSearchParams();
    const isStroke = isStrokePlayFormat(this.state.tournament?.settings?.formatType);

    if (isStroke) {
      const enableBestGross = this.state.tournament?.settings?.prizeConfig?.enableBestGross !== false;
      const enableBestNet = Boolean(this.state.tournament?.settings?.prizeConfig?.enableBestNet);
      const defaultDivTab = enableBestGross ? "gross" : enableBestNet ? "net_all" : "overall";
      if (this.state.strokeCompetitionTab === "team") {
        params.set("division", "team");
      } else if (this.state.strokeDivisionTab && this.state.strokeDivisionTab !== defaultDivTab) {
        if (this.state.strokeDivisionTab === "net_all") {
          params.set("division", "best_net");
        } else {
          params.set("division", String(this.state.strokeDivisionTab));
        }
      }
      if (this.state.strokeStatusFilter && this.state.strokeStatusFilter !== "all") {
        params.set("status", String(this.state.strokeStatusFilter));
      }
      const qVal = String(this.state.strokeSearchQuery || "").trim();
      if (qVal) {
        params.set("q", qVal);
      }
      if (this.state.openScorecardType === "golfer" && this.state.openScorecardId) {
        params.set("golfer", String(this.state.openScorecardId));
      } else if (this.state.highlightedGolferId) {
        params.set("golfer", String(this.state.highlightedGolferId));
      }
    } else {
      if (this.state.leaderboardFilter && this.state.leaderboardFilter !== "all") {
        params.set("status", String(this.state.leaderboardFilter));
      }
      const qVal = String(this.state.matchSearchQuery || "").trim();
      if (qVal) {
        params.set("q", qVal);
      }
    }

    if (extraParams && typeof extraParams === "object") {
      Object.entries(extraParams).forEach(([k, v]) => {
        if (v === null || v === undefined || v === "") params.delete(k);
        else params.set(k, String(v));
      });
    }

    const qs = params.toString();
    return `${origin}${basePath}${qs ? `?${qs}` : ""}`;
  },

  async copyLeaderboardDeepLink(extraParams = {}) {
    const url = this.buildLeaderboardDeepLink(extraParams);
    if (!url) return "";
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
      } else if (typeof document !== "undefined" && typeof document.execCommand === "function") {
        const ta = document.createElement("textarea");
        ta.value = url;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      }
      this.showToast?.("🔗 Đã sao chép liên kết bảng xếp hạng!");
    } catch (e) {
      this.showToast?.("⚠️ Không thể sao chép tự động — vui lòng sao chép link trên thanh địa chỉ.");
    }
    return url;
  },

  _startLeaderboardFreshnessTimer() {
    this._stopLeaderboardFreshnessTimer();
    if (this.state.view !== "leaderboard" || this.state.tvMode) return;
    this._leaderboardFreshnessTimer = appScheduler.scheduleInterval(
      "leaderboard:freshness",
      () => {
        if (this.state.view !== "leaderboard" || this.state.tvMode) return;
        if (typeof document !== "undefined" && document.hidden) return;
        LeaderboardUI.renderFreshnessBar?.(this);
      },
      5000,
      { group: "leaderboard", pauseWhenHidden: true }
    );
    if (!this._freshnessUnloadBound && typeof window !== "undefined" && typeof window.addEventListener === "function") {
      this._freshnessUnloadBound = true;
      window.addEventListener("beforeunload", () => {
        this._stopLeaderboardFreshnessTimer();
      });
    }
  },

  _stopLeaderboardFreshnessTimer() {
    appScheduler.cancel("leaderboard:freshness");
    this._leaderboardFreshnessTimer = null;
  },

  setStrokeStatusFilter(status) {
    this.state.strokeStatusFilter = status;
    LeaderboardUI.render(this, new Set(), { forceFullRender: false });
  },

  setStrokeCourseFilter(courseId) {
    this.state.strokeCourseFilter = courseId || "all";
    LeaderboardUI.render(this, new Set(), { forceFullRender: false });
  },

  toggleStrokeFilters() {
    this.state.strokeFiltersOpen = !this.state.strokeFiltersOpen;
    LeaderboardUI.render(this, new Set(), { forceFullRender: false });
    if (this.state.strokeFiltersOpen && typeof document !== "undefined") {
      const input = document.getElementById("stroke-search-input");
      if (input && typeof input.focus === "function") input.focus({ preventScroll: true });
    }
  },

  onStrokeSearchInput(val) {
    this.state.strokeSearchQuery = String(val || "");
    if (typeof LeaderboardUI.scheduleRender === "function") {
      LeaderboardUI.scheduleRender(this, new Set(), { debounceMs: 80, forceFullRender: false });
    } else {
      LeaderboardUI.render(this, new Set(), { forceFullRender: false });
    }
  },

  onMatchSearchInput(val) {
    this.state.matchSearchQuery = String(val || "");
    if (typeof LeaderboardUI.scheduleRender === "function") {
      LeaderboardUI.scheduleRender(this, new Set(), { debounceMs: 80, forceFullRender: false });
    } else {
      LeaderboardUI.render(this, new Set(), { forceFullRender: false });
    }
  },

  async manualRefreshNow() {
    const icon = document.getElementById("icon-manual-refresh");
    if (icon) {
      icon.classList.remove("spin-once");
      void icon.offsetWidth;
      icon.classList.add("spin-once");
    }
    const res = await DataService.manualRefresh();
    LeaderboardUI.renderFreshnessBar?.(this);
    if (res.throttled) this.showToast("Dữ liệu vừa được cập nhật tức thì!");
    else if (res.ok) this.showToast("Đã làm mới bảng điểm mới nhất!");
    else this.showToast("Không thể làm mới lúc này. Kiểm tra mạng!");
  },

  manualRefreshData() {
    return this.manualRefreshNow();
  },

  onSyncBadgeClick(event) {
    if (event) event.stopPropagation();
    if (this.state.adminUnlocked || (event && (event.altKey || event.shiftKey))) {
      this.openEngineModal();
      return;
    }
    this.manualRefreshNow();
  }
};
