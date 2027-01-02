/**
 * ============================================================================
 * KHỞI TẠO & ĐIỀU PHỐI TRUNG TÂM (UNIVERSAL GOLF LIVE SCORE FRAMEWORK)
 * ============================================================================
 * Shell khởi động gọn nhẹ (`core-shell`):
 * - Nạp sẵn: `data-service`, `navigation`, `modals-utils`, `leaderboard-ui`.
 * - Nạp động theo màn hình (`lazy-loaders.js`):
 *   + `caddie`: `caddie-ui` + `caddie-actions` + `pocket-guard` + `bottom-sheet`
 *   + `admin`: `admin-ui` + `admin-actions` + `dashboard-actions` + `backup-tools` + `preflight-service`
 *   + `tv-mode`: `app/tv-mode`
 */

import { DataService, sanitizeTournamentSlug } from "./services/data-service.js";
import { isNoLiveScoreFormat } from "./engines/stroke-play-engine.js";
import { navigationMixin } from "./app/navigation.js";
import { modalsUtilsMixin } from "./app/modals-utils.js";
import {
  CADDIE_RESUME_STORAGE_KEY,
  CADDIE_RESUME_MAX_AGE_MS
} from "./app/helpers.js";
import {
  loadCaddieModule,
  loadAdminActions,
  loadTvMode,
  isCaddieLoaded,
  isAdminActionsLoaded,
  isTvModeLoaded
} from "./app/lazy-loaders.js";
import { TV_DEFAULT_PAGE_SEC, TV_DEFAULT_ROTATE_SEC } from "./app/tv-params.js";

const PIN_EYE_OPEN_SVG = `
  <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
    <path stroke-linecap="round" stroke-linejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
    <path stroke-linecap="round" stroke-linejoin="round" d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
  </svg>
`;

const PIN_EYE_SLASH_SVG = `
  <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
    <path stroke-linecap="round" stroke-linejoin="round" d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.88 9.88l-3.29-3.29m7.532 7.532l3.29 3.29M3 3l3.59 3.59m0 0A9.953 9.953 0 0112 5c4.478 0 8.268 2.943 9.543 7a10.025 10.025 0 01-4.132 5.411m0 0L21 21" />
  </svg>
`;

function bindLazyMethodStubs(target, methodNames, loaderFn) {
  methodNames.forEach((name) => {
    const stub = async function (...args) {
      try {
        await loaderFn(this);
      } catch (_err) {
        const inputTarget = args[0]?.target;
        if (inputTarget && inputTarget.type === "file") {
          inputTarget.value = "";
        }
        this.showToast?.("⚠️ Lỗi nạp module chức năng. Kiểm tra kết nối mạng!");
        return undefined;
      }
      const impl = this[name];
      if (typeof impl === "function" && impl !== stub) {
        return impl.apply(this, args);
      }
      return undefined;
    };
    target[name] = stub;
  });
}

export const App = {
  state: {
    // Điều hướng đa giải đấu & Hệ thống Portal
    currentSlug: "",
    notFoundSlug: "",
    tournamentsIndex: [],
    portalPublicTournaments: [],
    dashboardIndexLoaded: false,
    dashboardLoadError: "",
    portalLoading: false,
    systemAdminLoggedIn: false,
    systemAdminUsername: "admin",
    createTournamentDraft: null,

    tournament: null,
    evaluation: null,
    view: "portal", // 'portal' | 'dashboard' | 'loading' | 'not-found' | 'leaderboard' | 'caddie' | 'admin'

    // Trạng thái lọc Leaderboard Đối Kháng
    leaderboardDay: "1",
    leaderboardFilter: "all",

    // Trạng thái lọc Leaderboard Đấu Gậy
    strokeCompetitionTab: "individual", // 'individual' | 'team'
    strokeTeamViewMode: "by_club", // 'by_club' | 'by_division'
    strokeTeamClubFilter: "all",
    strokeDivisionTab: "gross",
    strokeDisplayMode: "table", // 'table' | 'flights'
    strokeStatusFilter: "all", // 'all' | 'live' | 'finished' | 'upcoming'
    strokeCourseFilter: "all", // 'all' | 'AB' | 'BC' | 'CA'
    strokeSearchQuery: "",
    expandedGolferIds: new Set(),

    // Trạng thái Caddie
    activeCaddieMatchId: null,
    activeCaddieFlightId: null,
    caddieHoleFilter: "all",
    caddiePendingDrafts: {}, // { [flightId]: { [holeNum]: { [playerId]: strokesOrNull } } }
    caddieSoftUnlockedHoles: {}, // { [`${entityId}_${holeNum}`]: true } - chỉ cục bộ trên máy Caddie
    caddieActiveHole: null,
    caddieActivePlayerId: null,
    caddieV2Tab: "entry",
    caddieHolePickerOpen: false,
    caddieTenPlusOpen: false,
    caddieForceEntry: false,
    caddieClaimedPlayerIds: [],
    caddiePlayerPickerOpen: false,
    caddieSingleSubView: "entry",
    caddieStartHolePickerOpen: false,

    // Trạng thái Modal Scorecard & Engine
    openScorecardType: null, // 'match' | 'golfer' | null
    openScorecardId: null,
    engineModalOpen: false,
    opsDashboardOpen: false,
    opsDashboardFilter: "all",
    auditModalOpen: false,
    auditLogs: [],
    auditLoading: false,
    auditEntityFilter: "all",
    officialExportModalOpen: false,
    officialExportOptions: null,
    htmlExportModalOpen: false,
    htmlExportOptions: null,
    confirmDialogOpen: false,
    pinModalTarget: "caddie",

    // Trạng thái Admin
    adminUnlocked: false,
    adminDayFilter: "1",
    adminFlightCourseFilter: "all",
    adminFlightSearchQuery: "",
    adminMatchSearchQuery: "",
    adminFlightFormOpen: false,
    adminMatchFormOpen: false,
    showAdminPins: false,
    openAdminAccordion: "setup",
    setupDraft: null,
    bannerDesignerDraftKey: null,
    flightFormDraft: null,
    swapGolfersModal: null,
    adminTeamRosterExpanded: true,
    adminTeamRosterClubKey: "",
    adminTeamRosterFilter: "all",
    adminTeamRosterSearch: "",
    teamRosterDraft: {},
    scoreEntry: null, // Trang Nhập / Sửa Điểm Thủ Công toàn màn hình (app/admin/score-entry-actions.js)
    pendingExcelImport: null,
    smartRosterUpload: null, // Phiên "Upload danh sách golfer" thông minh (app/admin/excel-pins.js)
    pendingBackupRestore: null,
    serverBackups: [],
    serverBackupsLoadedOnce: false,

    // Hiệu ứng & Kết nối
    tvMode: false,
    tvConfig: { pageSec: TV_DEFAULT_PAGE_SEC, rotateEnabled: true, rotateSec: TV_DEFAULT_ROTATE_SEC },
    tvCurrentPage: 0,
    tvTotalPages: 1,
    tvPausedUntil: 0,
    tvLastDataUpdatedAt: 0,
    tvRankDeltaMap: {},
    prevItemSignatures: {},
    lastEngineErrorDetail: "",
    firebasePurgeState: null,
    connection: { mode: "local", engine: "local", connected: true }
  },

  toastTimer: null,
  _caddieBatchTimers: {},
  _savingHoleKeys: new Set(),
  _pendingMatchHoleRescore: {},
  _pinSubmitting: false,
  _caddieResumeAttemptedForSlug: "",
  _swWaitingWorker: null,
  _swReloadingOnUpdate: false,
  _opsRefreshTimer: null,
  _scorecardModalPushedHistory: false,
  _scorecardBackPendingCount: 0,
  _scorecardPopTimer: null,

  init() {
    DataService.ensureFirebaseReady();
    this._restoreSystemAdminSession();

    DataService.onSystemAuthStateChange((authInfo) => {
      if (DataService.mode !== "firebase") return;
      if (authInfo.isSystemAdmin && authInfo.uid && !authInfo.isAnonymous) {
        this.state.systemAdminLoggedIn = true;
        this.state.systemAdminUsername = authInfo.email || "admin";
        this.state.adminUnlocked = true;
        this.renderPortalAuthButtons();
        if (this.state.view === "portal") {
          this.renderPortalPublicTournaments();
        }
        if (this._pendingOpenScoreEntryFlightId && this.state.tournament) {
          const fid = this._pendingOpenScoreEntryFlightId;
          this._pendingOpenScoreEntryFlightId = null;
          this.closePinModal();
          this.openScoreEntry(fid === "__default__" ? "" : fid);
        } else if (window.location.hash === "#dashboard" && this.state.view === "portal") {
          this.navigate("dashboard");
          this.refreshSystemDashboard();
        }
      } else if (!authInfo.isAnonymous && !authInfo.uid && this.state.systemAdminLoggedIn) {
        this.state.systemAdminLoggedIn = false;
        this.state.systemAdminUsername = "admin";
        this.renderPortalAuthButtons();
        if (this.state.view === "portal") {
          this.renderPortalPublicTournaments();
        }
      }
      this._tryResumeCaddieSession();
    });

    if (import.meta.env?.PROD && "serviceWorker" in navigator) {
      window.addEventListener("load", () => {
        this._registerServiceWorker();
      });
    }

    document.addEventListener("keydown", (e) => {
      if (this.state.confirmDialogOpen) {
        if (e.key === "Escape") {
          e.preventDefault();
          this.resolveConfirmDialog(false);
          return;
        }
        if (e.key === "Tab") {
          const focusables = [
            "confirm-dialog-input",
            "confirm-dialog-textarea",
            "confirm-dialog-ok",
            "confirm-dialog-cancel",
            "confirm-dialog-close"
          ]
            .map((id) => document.getElementById(id))
            .filter((el) => el && !el.classList.contains("hidden") && !el.disabled && !el.closest?.(".hidden"));
          if (focusables.length > 0) {
            e.preventDefault();
            const curIdx = focusables.indexOf(document.activeElement);
            const nextIdx = e.shiftKey
              ? (curIdx <= 0 ? focusables.length - 1 : curIdx - 1)
              : (curIdx < 0 || curIdx >= focusables.length - 1 ? 0 : curIdx + 1);
            focusables[nextIdx].focus();
          }
          return;
        }
        if (e.key === "Enter") {
          if (e.isComposing || e.keyCode === 229) return;
          const activeId = document.activeElement?.id;
          if (activeId === "confirm-dialog-textarea") return;
          e.preventDefault();
          if (activeId === "confirm-dialog-cancel" || activeId === "confirm-dialog-close") {
            this.resolveConfirmDialog(false);
          } else {
            this.resolveConfirmDialog(true);
          }
          return;
        }
        return;
      }
      if (this.state.view === "score-entry" && this._scoreEntryOnGlobalKeydown?.(e)) {
        return;
      }
      if (this._onTvKeydown?.(e)) {
        return;
      }
      if (e.key === "Escape") {
        if (this.state.bannerDesignerDraftKey) {
          this.closeBannerDesignerModal();
          return;
        }
        const isModalVisible = (id) => {
          const el = document.getElementById(id);
          return Boolean(el && !el.classList.contains("hidden"));
        };
        if (this.state.preflightModalOpen || isModalVisible("modal-preflight")) {
          this.closePreflightModal?.();
        }
        if (this.state.officialExportModalOpen || isModalVisible("modal-official-export")) {
          this.closeOfficialExportModal?.();
        }
        if (this.state.htmlExportModalOpen || isModalVisible("modal-html-export")) {
          this.closeHtmlExportModal?.();
        }
        if (this.state.swapGolfersModal?.open || isModalVisible("modal-swap-golfers")) {
          this.closeSwapGolfersModal?.();
        }
        if (this.state.smartRosterUpload || isModalVisible("modal-smart-roster-upload")) {
          this.closeSmartRosterUploadModal?.();
        }
        if (this.state.scorecardScan?.open || isModalVisible("modal-scorecard-scan")) {
          this.closeScorecardScanModal?.();
        }
        this.closePinModal();
        this.closeScorecardModal();
        this.closeEngineModal();
        this.closeOpsDashboard();
        this.closeAuditModal();
        this.closeSystemLoginModal();
      }
      if (e.altKey && (e.key === "d" || e.key === "D") && this.state.currentSlug) {
        e.preventDefault();
        this.openEngineModal();
      }
    });

    // Tự động đẩy ngay mọi điểm nháp & hàng đợi offline trên máy Caddie nếu khóa màn hình / rời trang
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        this._handlePageVisibilityHidden?.();
      }
    });
    window.addEventListener("pagehide", () => {
      this._handlePageVisibilityHidden?.();
    });
    window.addEventListener("beforeunload", (e) => {
      return this._handleBeforeUnload?.(e);
    });

    this._bindScorecardModalSwipe?.();

    // Hỗ trợ nút Back / Forward trình duyệt giữa `/` và `/<slug>` (và đóng Modal Scorecard bằng nút Back)
    window.addEventListener("popstate", (e) => {
      if (this._scorecardBackPendingCount > 0) {
        this._scorecardBackPendingCount = Math.max(0, this._scorecardBackPendingCount - 1);
        if (this._scorecardBackPendingCount === 0 && this._scorecardPopTimer) {
          clearTimeout(this._scorecardPopTimer);
          this._scorecardPopTimer = null;
        }
        return;
      }
      if (this.state.openScorecardId && this._scorecardModalPushedHistory) {
        this._scorecardModalPushedHistory = false;
        this.closeScorecardModal({ fromPopstate: true });
        return;
      }
      if (!this.state.openScorecardId && e?.state?.__dglScorecardModal) {
        if (typeof window !== "undefined" && window.history?.replaceState) {
          const cleaned = { ...e.state };
          delete cleaned.__dglScorecardModal;
          window.history.replaceState(cleaned, "", window.location.href);
        }
        return;
      }
      this.handleRouteChange();
    });

    this.handleRouteChange();
  }
};

Object.assign(
  App,
  navigationMixin,
  modalsUtilsMixin
);

// Lazy proxy stubs (bị ghi đè bởi Object.assign khi chunk tương ứng được nạp)
bindLazyMethodStubs(
  App,
  [
    "toggleTvMode",
    "setTvMode",
    "requestTvFullscreenFromPrompt",
    "dismissTvFullscreenPrompt",
    "dismissTvBannerInterlude",
    "copyTvModeLink"
  ],
  loadTvMode
);

App._onTvKeydown = function (e) {
  if (isTvModeLoaded()) return false;
  if (
    !e?.ctrlKey &&
    !e?.metaKey &&
    !e?.altKey &&
    (e?.key === "t" || e?.key === "T") &&
    this.state.view === "leaderboard" &&
    this.state.tournament
  ) {
    const tag = String(e?.target?.tagName || "").toUpperCase();
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return false;
    loadTvMode(this)
      .then(() => {
        if (this.state.view === "leaderboard") {
          this.setTvMode(true);
        }
      })
      .catch(() => {});
    return true;
  }
  return false;
};

bindLazyMethodStubs(
  App,
  [
    "openEngineModal",
    "onFirebasePurgeDetailsToggle",
    "inspectFirebasePurgeTargets",
    "setFirebasePurgeMode",
    "onFirebasePurgeConfirmInput",
    "executeFirebasePurge",
    "openOpsDashboard",
    "openAuditModal",
    "openOfficialExportModal",
    "openPreflightModal",
    "openNewTournamentWizard",
    "openBannerDesignerModal",
    "openSwapGolfersModal",
    "openScoreEntry",
    "toggleGlobalScoringLock",
    "maybeSchedulePeriodicServerBackup",
    "addDraftTournamentLogo",
    "removeDraftTournamentLogo",
    "moveDraftTournamentLogo",
    "handleDraftTournamentLogosMultiUpload",
    "handleDraftLogoFileChange",
    "updateDraftLogoUrl",
    "clearDraftLogo",
    "handleDraftBannerFileChange",
    "updateDraftBannerUrl",
    "onDraftBannerPreviewLoad",
    "clearDraftBanner",
    "updateDraftBannerOption",
    "addDraftClub",
    "removeDraftClub",
    "updateDraftClubName",
    "downloadScoreResultsExcel",
    "exportGolferRosterExcel",
    "quickAddRosterItem",
    "toggleAdminAccordion",
    "previewMarqueeDraft",
    "applyMarqueeHioTemplate",
    "saveMarqueeSettings",
    "disableMarqueeSettings",
    "downloadDynamicExcelTemplate",
    "handleExcelUpload",
    "handleSmartRosterUpload",
    "selectSmartRosterSheet",
    "updateSmartRosterColumnMap",
    "updateSmartRosterDefaultGroupSize",
    "applySmartRosterImport",
    "randomizeAllPins",
    "toggleDay2Public",
    "saveManualServerBackup",
    "saveManualSnapshot",
    "exportTournamentBackup",
    "handleBackupFileUpload",
    "refreshServerBackups",
    "copyPinSummary",
    "loadSimulatedScores",
    "resetScoresOnly",
    "toggleAdminPinsVisibility",
    "setAdminFlightSearch",
    "toggleAdminFlightForm",
    "setAdminDayFilter",
    "setAdminMatchSearch",
    "toggleAdminMatchForm",
    "resetMatchForm",
    "saveAdminMatch",
    "onMatchDayChange",
    "onMatchFormatChange",
    "updateUpPreview",
    "onManualUpChange",
    "resetManualUpToAuto",
    "onMatchCourseChange",
    "refreshOpsDashboard",
    "runAdminPreflight",
    "refreshAuditLogs",
    "printOfficialExportPreview",
    "setOfficialExportOption",
    "downloadOfficialCsvFallback",
    "downloadOfficialExportWord",
    "openHtmlExportModal",
    "setHtmlExportOption",
    "downloadHtmlResultReport",
    "copyHtmlResultForExcel",
    "printHtmlResultReport",
    "onSetupFormatTypeChange",
    "updateSetupMatchHandicapField",
    "applySetupMatchHandicapPreset",
    "recalculateMatchesStartingUp",
    "cancelRecalculateMatchesStartingUp",
    "updateSetupPeoriaField",
    "toggleSetupPeoriaHole",
    "drawSetupPeoriaHoles",
    "clearSetupPeoriaHoles",
    "scoreEntryToggleHelp",
    "scoreEntryOpenSetup",
    "closeScoreEntry",
    "scoreEntryClearSearch",
    "openScorecardScanModal",
    "scoreScanSetTab",
    "scoreScanToggleCamera",
    "scoreScanCaptureFromVideo",
    "scoreScanHandleFiles",
    "scoreScanSelectItem",
    "scoreScanRotateImage",
    "scoreScanZoomImage",
    "scoreScanAssignPlayer",
    "scoreScanEditCardHole",
    "scoreScanConfirmCleanItem",
    "scoreScanApplyCardScores",
    "scoreScanBatchConfirmGreen",
    "scoreScanDiscardItem",
    "scoreScanRetryItem",
    "scoreScanTogglePlayerPaperVerified",
    "scoreScanFilterMissing",
    "openManualPrizeOverrideFromExport",
    "saveManualPrizeOverride",
    "clearManualPrizeOverride",
    "openSystemLoginModal",
    "submitSystemLogin",
    "openSystemDashboard",
    "refreshSystemDashboard",
    "recoverDashboardTournaments",
    "recoverTournamentByManualSlug",
    "renderDashboardTournaments",
    "copyTournamentLink",
    "toggleTournamentPublicOnPortal",
    "openTournamentAdminBySlug",
    "deleteTournamentBySlug",
    "openCloneTournamentModal",
    "openCreateTournamentModal",
    "onCreateTournamentNameInput",
    "onCreateTournamentSlugInput",
    "updateCreateDraftField",
    "toggleCreateCourseCombo",
    "selectAllCreateCourses",
    "onCreateFormatTypeChange",
    "onCreateMatchStrategyChange",
    "updateCreateMatchHandicapField",
    "applyCreateMatchHandicapPreset",
    "updateCreatePeoriaField",
    "toggleCreatePeoriaHole",
    "drawCreatePeoriaHoles",
    "clearCreatePeoriaHoles",
    "onCreateMatchDaysChange",
    "updateCreateDivision",
    "addCreateDivision",
    "removeCreateDivision",
    "updateCreatePrize",
    "updateCreateGuestConfig",
    "toggleCreateGuestDivision",
    "submitCreateTournament",
    "logoutSystemAdmin"
  ],
  loadAdminActions
);

[
  "closeSystemLoginModal",
  "closeCreateTournamentModal",
  "closeEngineModal",
  "closeOpsDashboard",
  "closeAuditModal",
  "closeOfficialExportModal",
  "closeHtmlExportModal",
  "closePreflightModal",
  "closeSwapGolfersModal",
  "closeSmartRosterUploadModal",
  "closeBannerDesignerModal",
  "closeScorecardScanModal",
  "scoreScanCleanup",
  "_clearPeriodicBackupTimer"
].forEach((name) => {
  App[name] = function () {
    if (!isAdminActionsLoaded()) return undefined;
    return undefined;
  };
});

// Mở hộp chọn file đồng bộ (giữ user-gesture) cho nút "Upload danh sách golfer" trước khi chunk admin được nạp
App.triggerSmartRosterUpload = function () {
  if (typeof document === "undefined") return;
  const input = document.getElementById("smart-golfer-roster-upload");
  if (input) input.click();
};

App.handleSmartRosterDragOver = function (event) {
  event?.preventDefault?.();
  event?.currentTarget?.classList?.add("ring-2", "ring-indigo-300");
};

App.handleSmartRosterDragLeave = function (event) {
  event?.currentTarget?.classList?.remove("ring-2", "ring-indigo-300");
};

App.handleSmartRosterDrop = function (event) {
  event?.preventDefault?.();
  event?.currentTarget?.classList?.remove("ring-2", "ring-indigo-300");
  const file = event?.dataTransfer?.files && event.dataTransfer.files[0];
  if (file) {
    this.handleSmartRosterUpload({ target: { files: [file], value: "" } });
  }
};

bindLazyMethodStubs(
  App,
  [
    "enterCaddieFlight",
    "enterCaddieMatch",
    "exitCaddieMode",
    "engageCaddiePocketGuard",
    "setCaddieHoleFilter",
    "scrollToNextHole",
    "toggleAdminEntityLock",
    "requestAdminUnlockEntity",
    "lockEntityFromCaddie"
  ],
  loadCaddieModule
);

[
  "flushAllPendingCaddieDrafts",
  "clearCaddieLockTimer",
  "_handlePageVisibilityHidden",
  "_handleBeforeUnload"
].forEach((name) => {
  App[name] = function () {
    if (name === "_handlePageVisibilityHidden") {
      DataService.flushPendingPersistence?.();
    }
    if (!isCaddieLoaded()) return undefined;
    return undefined;
  };
});

App._loadPersistedCaddieDrafts = function (slug = this.state.currentSlug) {
  this.state.caddiePendingDrafts = {};
  const clean = sanitizeTournamentSlug(slug);
  if (!clean || typeof localStorage === "undefined") return;
  try {
    const raw = localStorage.getItem(`dragon_ls_pending_drafts_${clean}`);
    const parsed = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === "object") {
      this.state.caddiePendingDrafts = parsed;
    }
  } catch (_) {}
};

App._tryResumeCaddieSession = function () {
  const slug = sanitizeTournamentSlug(this.state.currentSlug);
  const tournament = this.state.tournament;
  if (!slug || !tournament || typeof localStorage === "undefined") return;
  if (isNoLiveScoreFormat(tournament?.settings?.formatType)) {
    this._caddieResumeAttemptedForSlug = slug;
    return;
  }
  if (
    this.state.view === "caddie" ||
    this.state.view === "admin" ||
    this.state.view === "score-entry" ||
    this._pendingOpenScoreEntryFlightId ||
    this._pendingOpenViewAfterLoad === "score-entry"
  ) {
    return;
  }
  if (this._pendingUrlPin || this._resolvingUrlPin) return;
  if (this._caddieResumeAttemptedForSlug === slug) return;

  try {
    const raw = localStorage.getItem(CADDIE_RESUME_STORAGE_KEY);
    if (!raw) {
      this._caddieResumeAttemptedForSlug = slug;
      return;
    }
    const saved = JSON.parse(raw);
    const ageMs = Date.now() - Number(saved?.savedAt || 0);
    if (
      !saved ||
      sanitizeTournamentSlug(saved.slug) !== slug ||
      !Number.isFinite(ageMs) ||
      ageMs < 0 ||
      ageMs > CADDIE_RESUME_MAX_AGE_MS
    ) {
      this._caddieResumeAttemptedForSlug = slug;
      return;
    }
    if (
      DataService.mode === "firebase" &&
      DataService.engine !== "pocketbase" &&
      saved.engine !== "pocketbase" &&
      saved.uid &&
      !String(saved.uid).startsWith("pb_") &&
      !DataService.auth &&
      DataService.isAuthConfigured?.()
    ) {
      DataService.ensureFirebaseRuntimeLoaded?.().catch(() => {});
    }
    loadCaddieModule(this)
      .then(() => {
        if (this._caddieActionsLoaded && typeof this._tryResumeCaddieSession === "function") {
          this._tryResumeCaddieSession();
        }
      })
      .catch(() => {});
  } catch (_) {
    this._caddieResumeAttemptedForSlug = slug;
  }
};

// ============================================================================
// NÂNG CẤP 5: NÚT CON MẮT HIỆN / ẨN MÃ PIN (KHÔNG ĐỔI input.type="password")
// ============================================================================
App.setPinModalVisibility = function (visible) {
  const input = document.getElementById("pin-modal-input");
  const btn = document.getElementById("btn-toggle-pin-visibility");
  const showPin = Boolean(visible);

  if (input) {
    // Luôn giữ input.type === "text" để không kích hoạt popup "Lưu mật khẩu?" của Chrome
    input.classList.toggle("pin-masked-input", !showPin);
  }
  if (btn) {
    btn.innerHTML = showPin ? PIN_EYE_SLASH_SVG : PIN_EYE_OPEN_SVG;
    btn.setAttribute("aria-label", showPin ? "Ẩn mã PIN" : "Hiện mã PIN");
    btn.setAttribute("aria-pressed", showPin ? "true" : "false");
    btn.title = showPin ? "Ẩn mã PIN" : "Hiện mã PIN";
  }
};

App.togglePinModalVisibility = function () {
  const input = document.getElementById("pin-modal-input");
  if (!input) return;
  const isMasked = input.classList.contains("pin-masked-input");
  this.setPinModalVisibility(isMasked);
  try {
    input.focus();
  } catch (e) {}
};

const _origOpenPinModal = App.openPinModal;
App.openPinModal = function (...args) {
  this.setPinModalVisibility(false);
  const res = typeof _origOpenPinModal === "function" ? _origOpenPinModal.apply(this, args) : undefined;
  this.setPinModalVisibility(false);
  return res;
};

const _origClosePinModal = App.closePinModal;
App.closePinModal = function (...args) {
  const res = typeof _origClosePinModal === "function" ? _origClosePinModal.apply(this, args) : undefined;
  this.setPinModalVisibility(false);
  return res;
};

// Gắn đối tượng điều phối giao diện `App` cho các thuộc tính onclick="..." trong HTML
if (typeof window !== "undefined") {
  window.App = App;
}

if (typeof document !== "undefined" && !globalThis.__DGL_SKIP_AUTO_INIT__) {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => App.init());
  } else {
    App.init();
  }
}
