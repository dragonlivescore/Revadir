/**
 * ============================================================================
 * KHỞI TẠO & ĐIỀU PHỐI TRUNG TÂM (UNIVERSAL GOLF LIVE SCORE FRAMEWORK)
 * ============================================================================
 * Tổ hợp các module điều phối giao diện trong `js/app/`:
 * - `helpers.js`           : Lazy loader AdminUI & ExcelService + DOM helpers
 * - `navigation.js`        : Định tuyến URL, Portal, sync & bộ lọc Leaderboard
 * - `dashboard-actions.js` : Đăng nhập System Admin, Dashboard & tạo giải mới
 * - `caddie-actions.js`    : Lưu/khôi phục phiên Caddie, nháp, khóa mềm & ghi điểm
 * - `admin-actions.js`     : Cấu hình giải, Flight/Trận, Excel & sinh mã PIN
 * - `backup-tools.js`      : Khóa toàn giải, đổi DB, sao lưu/khôi phục & công cụ BTC
 * - `modals-utils.js`      : Scorecard modal, PIN modal, cập nhật SW & tiện ích
 */

import {
  DataService,
  MAX_TOURNAMENT_LOGOS,
  sanitizeLogoUrl,
  sanitizeBannerUrl,
  sanitizeBannerThumbUrl,
  normalizeBannerDisplayMode,
  normalizeBannerMetaPosition,
  normalizeBannerOverlaySize,
  normalizeBannerAspectRatio,
  resolveEffectiveBannerLayout,
  normalizeTournamentLogoUrls,
  normalizeClubsList,
  sanitizeClubName
} from "./services/data-service.js";
import { navigationMixin } from "./app/navigation.js";
import { dashboardActionsMixin } from "./app/dashboard-actions.js";
import { caddieActionsMixin } from "./app/caddie-actions.js";
import { adminActionsMixin } from "./app/admin-actions.js";
import { backupToolsMixin } from "./app/backup-tools.js";
import { modalsUtilsMixin } from "./app/modals-utils.js";
import { tvModeMixin, TV_DEFAULT_PAGE_SEC, TV_DEFAULT_ROTATE_SEC } from "./app/tv-mode.js";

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

function extractLogoSettingsFromDraft(draft) {
  if (!draft || typeof draft !== "object") return null;
  const tournamentLogoUrls = normalizeTournamentLogoUrls(
    draft.tournamentLogoUrls,
    draft.tournamentLogoUrl
  );
  const bannerUrl = sanitizeBannerUrl(draft.bannerUrl);
  return {
    tournamentLogoUrls,
    tournamentLogoUrl: tournamentLogoUrls[0] || "",
    teamALogoUrl: sanitizeLogoUrl(draft.teamALogoUrl),
    teamBLogoUrl: sanitizeLogoUrl(draft.teamBLogoUrl),
    clubs: normalizeClubsList(draft.clubs),
    bannerUrl,
    bannerThumbUrl: bannerUrl ? sanitizeBannerThumbUrl(draft.bannerThumbUrl, bannerUrl) : "",
    bannerAspectRatio: bannerUrl ? normalizeBannerAspectRatio(draft.bannerAspectRatio) : 0,
    bannerDisplayMode: normalizeBannerDisplayMode(draft.bannerDisplayMode),
    bannerMetaPosition: normalizeBannerMetaPosition(draft.bannerMetaPosition),
    bannerOverlaySize: normalizeBannerOverlaySize(draft.bannerOverlaySize),
    bannerHideDefaultHeader: draft.bannerHideDefaultHeader !== false,
    bannerTvInterlude: draft.bannerTvInterlude !== false
  };
}

function settingsMatchesLogoPatch(settings, patch) {
  if (!settings || !patch) return true;
  const curLogos = normalizeTournamentLogoUrls(
    settings.tournamentLogoUrls,
    settings.tournamentLogoUrl
  );
  if (JSON.stringify(curLogos) !== JSON.stringify(patch.tournamentLogoUrls || [])) return false;
  if (sanitizeLogoUrl(settings.tournamentLogoUrl) !== patch.tournamentLogoUrl) return false;
  if (sanitizeLogoUrl(settings.teamALogoUrl) !== patch.teamALogoUrl) return false;
  if (sanitizeLogoUrl(settings.teamBLogoUrl) !== patch.teamBLogoUrl) return false;
  if (sanitizeBannerUrl(settings.bannerUrl) !== patch.bannerUrl) return false;
  if (sanitizeBannerThumbUrl(settings.bannerThumbUrl, settings.bannerUrl) !== patch.bannerThumbUrl) return false;
  if (normalizeBannerAspectRatio(settings.bannerAspectRatio) !== patch.bannerAspectRatio) return false;
  if (normalizeBannerDisplayMode(settings.bannerDisplayMode) !== patch.bannerDisplayMode) return false;
  if (normalizeBannerMetaPosition(settings.bannerMetaPosition) !== patch.bannerMetaPosition) return false;
  if (normalizeBannerOverlaySize(settings.bannerOverlaySize) !== patch.bannerOverlaySize) return false;
  if ((settings.bannerHideDefaultHeader !== false) !== patch.bannerHideDefaultHeader) return false;
  if ((settings.bannerTvInterlude !== false) !== patch.bannerTvInterlude) return false;
  return JSON.stringify(normalizeClubsList(settings.clubs)) === JSON.stringify(patch.clubs);
}

function buildPendingClubsSnapshotFromPlayers(players, flightId = "") {
  const byId = new Map();
  const byName = new Map();
  if (Array.isArray(players)) {
    players.forEach((p) => {
      if (!p) return;
      const clubVal = sanitizeClubName(p.club);
      if (p.id) byId.set(p.id, clubVal);
      const normName = String(p.name || "").trim().toLowerCase();
      if (normName) byName.set(normName, clubVal);
    });
  }
  return { byId, byName, flightId };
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
    strokeTeamViewMode: "by_club",      // 'by_club' | 'by_division'
    strokeTeamClubFilter: "all",
    strokeDivisionTab: "gross",
    strokeDisplayMode: "table", // 'table' | 'flights'
    strokeStatusFilter: "all",  // 'all' | 'live' | 'finished' | 'upcoming'
    strokeCourseFilter: "all",  // 'all' | 'AB' | 'BC' | 'CA'
    strokeSearchQuery: "",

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
          const focusables = ["confirm-dialog-ok", "confirm-dialog-cancel", "confirm-dialog-close"]
            .map((id) => document.getElementById(id))
            .filter((el) => el && !el.classList.contains("hidden") && !el.disabled);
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
          const activeId = document.activeElement?.id;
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
        if (this.state.swapGolfersModal?.open || isModalVisible("modal-swap-golfers")) {
          this.closeSwapGolfersModal?.();
        }
        this.closePinModal();
        this.closeScorecardModal();
        this.closeEngineModal();
        this.closeOpsDashboard();
        this.closeAuditModal();
        this.closeSystemLoginModal();
        this.closeCreateTournamentModal();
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

    // Hỗ trợ nút Back / Forward trình duyệt giữa `/` và `/<slug>`
    window.addEventListener("popstate", () => {
      this.handleRouteChange();
    });

    this.handleRouteChange();
  }
};

Object.assign(
  App,
  navigationMixin,
  dashboardActionsMixin,
  caddieActionsMixin,
  adminActionsMixin,
  backupToolsMixin,
  modalsUtilsMixin,
  tvModeMixin
);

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

// ============================================================================
// NÂNG CẤP 4: XỬ LÝ LOGO GIẢI / ĐỘI / CLB (LAZY-LOAD ADMIN-UI, KHÔNG PHÁ CHUNK)
// ============================================================================
App._getLogoDraftByKey = function (draftKey) {
  if (draftKey === "setupDraft") return this.state.setupDraft;
  if (draftKey === "createTournamentDraft") return this.state.createTournamentDraft;
  return null;
};

App._rerenderLogoDraft = async function (draftKey) {
  const { AdminUI } = await import("./ui/admin-ui.js");
  if (draftKey === "setupDraft") {
    AdminUI.renderTournamentSetupPanel(this);
  } else if (draftKey === "createTournamentDraft") {
    AdminUI.renderCreateTournamentModal(this);
  }
  if (this.state.bannerDesignerDraftKey === draftKey) {
    AdminUI.renderBannerDesignerModal(this);
  }
};

App._ensureDraftTournamentLogos = function (draft) {
  if (!draft) return [];
  if (!Array.isArray(draft.tournamentLogoUrls)) {
    const legacy = sanitizeLogoUrl(draft.tournamentLogoUrl);
    draft.tournamentLogoUrls = legacy ? [legacy] : [];
  }
  return draft.tournamentLogoUrls;
};

App._syncDraftLegacyTournamentLogo = function (draft) {
  if (!draft) return;
  const clean = normalizeTournamentLogoUrls(draft.tournamentLogoUrls, "");
  draft.tournamentLogoUrl = clean[0] || "";
};

App.addDraftTournamentLogo = async function (draftKey) {
  const draft = this._getLogoDraftByKey(draftKey);
  if (!draft) return;
  const list = this._ensureDraftTournamentLogos(draft);
  if (list.length >= MAX_TOURNAMENT_LOGOS) {
    if (typeof this.showToast === "function") {
      this.showToast(`Chỉ hỗ trợ tối đa ${MAX_TOURNAMENT_LOGOS} logo giải đấu!`);
    }
    return;
  }
  list.push("");
  await this._rerenderLogoDraft(draftKey);
};

App.removeDraftTournamentLogo = async function (draftKey, idx) {
  const draft = this._getLogoDraftByKey(draftKey);
  if (!draft) return;
  const list = this._ensureDraftTournamentLogos(draft);
  if (idx >= 0 && idx < list.length) {
    list.splice(idx, 1);
    this._syncDraftLegacyTournamentLogo(draft);
    await this._rerenderLogoDraft(draftKey);
  }
};

App.moveDraftTournamentLogo = async function (draftKey, idx, delta) {
  const draft = this._getLogoDraftByKey(draftKey);
  if (!draft) return;
  const list = this._ensureDraftTournamentLogos(draft);
  const target = idx + delta;
  if (idx < 0 || idx >= list.length || target < 0 || target >= list.length) return;
  const tmp = list[idx];
  list[idx] = list[target];
  list[target] = tmp;
  this._syncDraftLegacyTournamentLogo(draft);
  await this._rerenderLogoDraft(draftKey);
};

App.handleDraftTournamentLogosMultiUpload = async function (draftKey, inputEl) {
  const files = inputEl && inputEl.files ? Array.from(inputEl.files) : [];
  if (files.length === 0) return;
  const draft = this._getLogoDraftByKey(draftKey);
  if (!draft) return;

  try {
    const { AdminUI } = await import("./ui/admin-ui.js");
    const list = this._ensureDraftTournamentLogos(draft);
    let added = 0;
    let skipped = 0;

    for (const file of files) {
      const emptyIdx = list.findIndex((u) => !sanitizeLogoUrl(u));
      if (emptyIdx === -1 && list.length >= MAX_TOURNAMENT_LOGOS) {
        skipped++;
        continue;
      }
      const dataUrl = await AdminUI.compressImageFileToDataUrl(file, 256, 0.88);
      if (emptyIdx !== -1) {
        list[emptyIdx] = dataUrl;
      } else {
        list.push(dataUrl);
      }
      added++;
    }

    this._syncDraftLegacyTournamentLogo(draft);
    await this._rerenderLogoDraft(draftKey);
    if (typeof this.showToast === "function") {
      if (added > 0 && skipped > 0) {
        this.showToast(`Đã gắn ${added} logo (bỏ qua ${skipped} ảnh vì tối đa ${MAX_TOURNAMENT_LOGOS} logo)!`);
      } else if (added > 0) {
        this.showToast(`Đã nén và gắn ${added} logo giải đấu thành công!`);
      } else {
        this.showToast(`Đã đủ tối đa ${MAX_TOURNAMENT_LOGOS} logo giải đấu!`);
      }
    }
  } catch (err) {
    if (typeof this.showToast === "function") {
      this.showToast(err?.message || "Không thể xử lý ảnh logo.");
    }
  } finally {
    if (inputEl) inputEl.value = "";
  }
};

App.handleDraftLogoFileChange = async function (draftKey, field, inputEl, clubIdx = null) {
  const file = inputEl && inputEl.files ? inputEl.files[0] : null;
  if (!file) return;
  const draft = this._getLogoDraftByKey(draftKey);
  if (!draft) return;

  try {
    const { AdminUI } = await import("./ui/admin-ui.js");
    const isHighResLogo = field === "tournamentLogoUrls" || field === "clubs";
    const dataUrl = await AdminUI.compressImageFileToDataUrl(file, isHighResLogo ? 256 : 160, isHighResLogo ? 0.88 : 0.82);
    if (field === "tournamentLogoUrls" && clubIdx !== null && clubIdx !== undefined) {
      const list = this._ensureDraftTournamentLogos(draft);
      if (clubIdx >= 0 && clubIdx < MAX_TOURNAMENT_LOGOS) {
        list[clubIdx] = dataUrl;
        this._syncDraftLegacyTournamentLogo(draft);
      }
    } else if (field === "clubs" && clubIdx !== null && clubIdx !== undefined) {
      if (!Array.isArray(draft.clubs)) draft.clubs = [];
      if (draft.clubs[clubIdx]) {
        draft.clubs[clubIdx].logoUrl = dataUrl;
      }
    } else {
      draft[field] = dataUrl;
    }
    await this._rerenderLogoDraft(draftKey);
    if (typeof this.showToast === "function") {
      this.showToast("Đã nén và gắn logo thành công!");
    }
  } catch (err) {
    if (typeof this.showToast === "function") {
      this.showToast(err?.message || "Không thể xử lý ảnh logo.");
    }
  } finally {
    if (inputEl) inputEl.value = "";
  }
};

App.updateDraftLogoUrl = function (draftKey, field, value, clubIdx = null, previewId = "") {
  const draft = this._getLogoDraftByKey(draftKey);
  if (!draft) return;
  const trimmed = String(value == null ? "" : value).trim();
  const safeUrl = sanitizeLogoUrl(trimmed);

  if (field === "tournamentLogoUrls" && clubIdx !== null && clubIdx !== undefined) {
    const list = this._ensureDraftTournamentLogos(draft);
    if (clubIdx >= 0 && clubIdx < MAX_TOURNAMENT_LOGOS) {
      list[clubIdx] = trimmed;
      this._syncDraftLegacyTournamentLogo(draft);
    }
  } else if (field === "clubs" && clubIdx !== null && clubIdx !== undefined) {
    if (!Array.isArray(draft.clubs)) draft.clubs = [];
    if (draft.clubs[clubIdx]) {
      draft.clubs[clubIdx].logoUrl = trimmed;
    }
  } else {
    draft[field] = trimmed;
  }

  if (previewId) {
    const box = document.getElementById(previewId);
    const clearBtn = document.getElementById(`${previewId}-clear`);
    const badgeEl = document.getElementById(`${previewId}-badge`);
    if (box) {
      if (safeUrl) {
        const img = document.createElement("img");
        img.src = safeUrl;
        img.alt = "Logo";
        img.className = "w-full h-full object-contain";
        img.onerror = () => {
          img.style.display = "none";
        };
        box.innerHTML = "";
        box.appendChild(img);
      } else {
        box.innerHTML = `<span class="text-slate-300 text-base select-none">🖼️</span>`;
      }
    }
    if (clearBtn) {
      clearBtn.classList.toggle("hidden", !safeUrl);
    }
    if (badgeEl) {
      badgeEl.classList.toggle("hidden", !safeUrl.startsWith("data:image/"));
    }
  }
};

App.clearDraftLogo = async function (draftKey, field, clubIdx = null) {
  const draft = this._getLogoDraftByKey(draftKey);
  if (!draft) return;
  if (field === "tournamentLogoUrls" && clubIdx !== null && clubIdx !== undefined) {
    const list = this._ensureDraftTournamentLogos(draft);
    if (clubIdx >= 0 && clubIdx < list.length) {
      list[clubIdx] = "";
      this._syncDraftLegacyTournamentLogo(draft);
    }
  } else if (field === "clubs" && clubIdx !== null && clubIdx !== undefined) {
    if (Array.isArray(draft.clubs) && draft.clubs[clubIdx]) {
      draft.clubs[clubIdx].logoUrl = "";
    }
  } else {
    draft[field] = "";
  }
  await this._rerenderLogoDraft(draftKey);
};

// ============================================================================
// XỬ LÝ BANNER GIẢI ĐẤU (TẢI ẢNH NÉN WEBP, DÁN URL, ĐO TỶ LỆ & TÙY CHỌN HIỂN THỊ)
// ============================================================================
App.openBannerDesignerModal = async function (draftKey = "setupDraft") {
  const { AdminUI } = await import("./ui/admin-ui.js");
  if (draftKey === "setupDraft" && !this.state.setupDraft) {
    AdminUI.initSetupDraftFromCurrent(this);
  } else if (draftKey === "createTournamentDraft" && !this.state.createTournamentDraft) {
    AdminUI.initCreateTournamentDraft(this);
  }
  this.state.bannerDesignerDraftKey = draftKey;
  AdminUI.renderBannerDesignerModal(this);
  const modal = document.getElementById("modal-banner-designer");
  if (modal) modal.classList.remove("hidden");
  document.body.style.overflow = "hidden";
};

App.closeBannerDesignerModal = function () {
  this.state.bannerDesignerDraftKey = null;
  const modal = document.getElementById("modal-banner-designer");
  if (modal) modal.classList.add("hidden");
  const createModalOpen = !document.getElementById("modal-create-tournament")?.classList.contains("hidden");
  if (!createModalOpen && !this.state.openScorecardId && !this.state.engineModalOpen) {
    document.body.style.overflow = "";
  }
};

App.saveBannerDesignerAndApply = async function () {
  const draftKey = this.state.bannerDesignerDraftKey;
  this.closeBannerDesignerModal();
  if (draftKey === "setupDraft" && typeof this.saveSetupToCurrentTournament === "function") {
    await this.saveSetupToCurrentTournament();
  }
};

App.handleDraftBannerFileChange = async function (draftKey, inputEl) {
  const file = inputEl?.files?.[0];
  if (!file) return;
  const draft = this._getLogoDraftByKey(draftKey);
  if (!draft) return;

  try {
    const { AdminUI } = await import("./ui/admin-ui.js");
    const res = await AdminUI.compressBannerFileToDataUrls(file);
    draft.bannerUrl = res.bannerUrl;
    draft.bannerThumbUrl = res.bannerThumbUrl;
    draft.bannerAspectRatio = res.aspectRatio;
    if (!draft.bannerDisplayMode) draft.bannerDisplayMode = "auto";
    if (!draft.bannerMetaPosition) draft.bannerMetaPosition = "corners";
    if (!draft.bannerOverlaySize) draft.bannerOverlaySize = "standard";
    if (draft.bannerHideDefaultHeader === undefined) draft.bannerHideDefaultHeader = true;
    if (draft.bannerTvInterlude === undefined) draft.bannerTvInterlude = true;
    await this._rerenderLogoDraft(draftKey);
    if (typeof this.showToast === "function") {
      const eff = resolveEffectiveBannerLayout(draft.bannerDisplayMode, res.aspectRatio);
      const layoutText =
        eff === "overlay"
          ? "Banner lớn phủ thẻ"
          : eff === "full"
            ? "Toàn chiều rộng"
            : "2 cột trên PC";
      this.showToast(`✅ Đã nén Banner (${res.width}×${res.height}px • ~${res.approxKb}KB • ${layoutText})!`);
    }
  } catch (err) {
    if (typeof this.showToast === "function") {
      this.showToast(err?.message || "Không thể xử lý ảnh banner.");
    }
  } finally {
    if (inputEl) inputEl.value = "";
  }
};

App.updateDraftBannerUrl = async function (draftKey, value, previewId = "") {
  const draft = this._getLogoDraftByKey(draftKey);
  if (!draft) return;
  const trimmed = String(value == null ? "" : value).trim();
  const safeUrl = sanitizeBannerUrl(trimmed);
  draft.bannerUrl = trimmed;
  draft.bannerThumbUrl = safeUrl && !safeUrl.startsWith("data:image/") ? safeUrl : "";
  if (!safeUrl) {
    draft.bannerAspectRatio = 0;
  }

  if (previewId === "banner-designer-preview") {
    const box = document.getElementById("banner-designer-preview");
    const clearBtn = document.getElementById("banner-designer-preview-clear");
    const badgeEl = document.getElementById("banner-designer-preview-badge");
    if (box) {
      const { AdminUI } = await import("./ui/admin-ui.js");
      box.innerHTML = AdminUI._renderBannerLivePreviewHTML({ ...draft, __draftKey: draftKey });
    }
    if (clearBtn) clearBtn.classList.toggle("hidden", !safeUrl);
    if (badgeEl) badgeEl.classList.toggle("hidden", !safeUrl.startsWith("data:image/"));
    // Cập nhật thẻ tóm tắt bên dưới không phá focus của ô input URL trong modal
    const { AdminUI } = await import("./ui/admin-ui.js");
    if (draftKey === "setupDraft") AdminUI.renderTournamentSetupPanel(this);
    else if (draftKey === "createTournamentDraft") AdminUI.renderCreateTournamentModal(this);
  }
};

App.onDraftBannerPreviewLoad = function (draftKey, imgEl, previewId = "") {
  const draft = this._getLogoDraftByKey(draftKey);
  if (!draft || !imgEl) return;
  const w = imgEl.naturalWidth || 0;
  const h = imgEl.naturalHeight || 0;
  if (w > 0 && h > 0) {
    const ratio = normalizeBannerAspectRatio(w / h);
    draft.bannerAspectRatio = ratio;
    const ratioEl = previewId ? document.getElementById(`${previewId}-ratio`) : null;
    if (ratioEl) {
      ratioEl.classList.remove("hidden");
      ratioEl.textContent = `Tỷ lệ ${ratio.toFixed(2)}:1`;
    }
  }
};

App.clearDraftBanner = async function (draftKey) {
  const draft = this._getLogoDraftByKey(draftKey);
  if (!draft) return;
  draft.bannerUrl = "";
  draft.bannerThumbUrl = "";
  draft.bannerAspectRatio = 0;
  await this._rerenderLogoDraft(draftKey);
};

App.updateDraftBannerOption = async function (draftKey, key, value, rerender = false) {
  const draft = this._getLogoDraftByKey(draftKey);
  if (!draft) return;
  if (key === "bannerDisplayMode") {
    draft.bannerDisplayMode = normalizeBannerDisplayMode(value);
  } else if (key === "bannerMetaPosition") {
    draft.bannerMetaPosition = normalizeBannerMetaPosition(value);
  } else if (key === "bannerOverlaySize") {
    draft.bannerOverlaySize = normalizeBannerOverlaySize(value);
  } else if (key === "bannerHideDefaultHeader" || key === "bannerTvInterlude") {
    draft[key] = Boolean(value);
  }
  if (rerender) {
    await this._rerenderLogoDraft(draftKey);
  }
};

App.addDraftClub = async function (draftKey) {
  const draft = this._getLogoDraftByKey(draftKey);
  if (!draft) return;
  if (!Array.isArray(draft.clubs)) draft.clubs = [];
  draft.clubs.push({
    id: `club_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
    name: "",
    logoUrl: ""
  });
  await this._rerenderLogoDraft(draftKey);
};

App.removeDraftClub = async function (draftKey, clubIdx) {
  const draft = this._getLogoDraftByKey(draftKey);
  if (!draft || !Array.isArray(draft.clubs)) return;
  const removedName = String(draft.clubs[clubIdx]?.name || "").trim().toLowerCase();
  draft.clubs.splice(clubIdx, 1);
  if (removedName && Array.isArray(draft.teamCompetition?.participatingClubs)) {
    draft.teamCompetition.participatingClubs = draft.teamCompetition.participatingClubs.filter(
      (cn) => String(cn || "").trim().toLowerCase() !== removedName
    );
  }
  await this._rerenderLogoDraft(draftKey);
};

App.updateDraftClubName = function (draftKey, clubIdx, value) {
  const draft = this._getLogoDraftByKey(draftKey);
  if (!draft || !Array.isArray(draft.clubs) || !draft.clubs[clubIdx]) return;
  const prevName = String(draft.clubs[clubIdx].name || "").trim();
  const nextRaw = String(value == null ? "" : value);
  const nextTrim = nextRaw.trim();
  draft.clubs[clubIdx].name = nextRaw;

  if (prevName && Array.isArray(draft.teamCompetition?.participatingClubs)) {
    const prevLower = prevName.toLowerCase();
    const seen = new Set();
    const updated = [];
    draft.teamCompetition.participatingClubs.forEach((cn) => {
      const cur = String(cn || "").trim();
      if (!cur) return;
      const mapped = cur.toLowerCase() === prevLower ? nextTrim : cur;
      if (!mapped) return;
      const key = mapped.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        updated.push(mapped);
      }
    });
    draft.teamCompetition.participatingClubs = updated;
  }
};

// Bảo toàn trường `club` trong Form thêm/sửa Flight thủ công
const _origUpdateFlightDraftPlayer = App.updateFlightDraftPlayer;
App.updateFlightDraftPlayer = function (idx, field, value) {
  if (field === "club") {
    const fd = this.state.flightFormDraft;
    if (fd && Array.isArray(fd.players) && fd.players[idx]) {
      fd.players[idx].club = String(value == null ? "" : value);
    }
    return;
  }
  if (typeof _origUpdateFlightDraftPlayer === "function") {
    return _origUpdateFlightDraftPlayer.call(this, idx, field, value);
  }
};

const _origAddFlightDraftPlayer = App.addFlightDraftPlayer;
App.addFlightDraftPlayer = function (...args) {
  const res = typeof _origAddFlightDraftPlayer === "function" ? _origAddFlightDraftPlayer.apply(this, args) : undefined;
  const fd = this.state.flightFormDraft;
  if (fd && Array.isArray(fd.players)) {
    fd.players.forEach((p) => {
      if (p && p.club === undefined) p.club = "";
    });
  }
  return res;
};

// Bảo toàn logo giải / logo 2 đội / danh sách logo CLB khi lưu Cấu hình hoặc Tạo giải mới
const _origSaveSetupToCurrentTournament = App.saveSetupToCurrentTournament;
if (typeof _origSaveSetupToCurrentTournament === "function") {
  App.saveSetupToCurrentTournament = async function (...args) {
    const logoPatch = extractLogoSettingsFromDraft(this.state.setupDraft);
    const seqBefore = DataService._writeMutationSeq || 0;
    DataService._pendingSettingsLogoPatch = logoPatch;
    try {
      const res = await _origSaveSetupToCurrentTournament.apply(this, args);
      if (
        logoPatch &&
        (DataService._writeMutationSeq || 0) > seqBefore &&
        this.state.tournament?.settings &&
        !settingsMatchesLogoPatch(this.state.tournament.settings, logoPatch)
      ) {
        await DataService._persistLogoSettingsFallback(logoPatch);
        if (this.state.setupDraft) {
          Object.assign(this.state.setupDraft, JSON.parse(JSON.stringify(logoPatch)));
        }
      }
      return res;
    } finally {
      DataService._pendingSettingsLogoPatch = null;
    }
  };
}

const _origCreateNewTournamentFromWizard = App.createNewTournamentFromWizard;
if (typeof _origCreateNewTournamentFromWizard === "function") {
  App.createNewTournamentFromWizard = async function (...args) {
    const logoPatch = extractLogoSettingsFromDraft(this.state.setupDraft);
    const seqBefore = DataService._writeMutationSeq || 0;
    DataService._pendingSettingsLogoPatch = logoPatch;
    try {
      const res = await _origCreateNewTournamentFromWizard.apply(this, args);
      if (
        logoPatch &&
        (DataService._writeMutationSeq || 0) > seqBefore &&
        this.state.tournament?.settings &&
        !settingsMatchesLogoPatch(this.state.tournament.settings, logoPatch)
      ) {
        await DataService._persistLogoSettingsFallback(logoPatch);
        if (this.state.setupDraft) {
          Object.assign(this.state.setupDraft, JSON.parse(JSON.stringify(logoPatch)));
        }
      }
      return res;
    } finally {
      DataService._pendingSettingsLogoPatch = null;
    }
  };
}

const _origSubmitCreateTournament = App.submitCreateTournament;
if (typeof _origSubmitCreateTournament === "function") {
  App.submitCreateTournament = async function (...args) {
    const logoPatch = extractLogoSettingsFromDraft(this.state.createTournamentDraft);
    DataService._pendingSettingsLogoPatch = logoPatch;
    try {
      return await _origSubmitCreateTournament.apply(this, args);
    } finally {
      DataService._pendingSettingsLogoPatch = null;
    }
  };
}

// Bảo toàn trường `club` của từng Golfer khi lưu Flight thủ công hoặc nạp Excel
const _origSaveAdminFlight = App.saveAdminFlight;
if (typeof _origSaveAdminFlight === "function") {
  App.saveAdminFlight = async function (...args) {
    const fd = this.state.flightFormDraft;
    const clubsSnapshot = fd ? buildPendingClubsSnapshotFromPlayers(fd.players, fd.editId || "") : null;
    const seqBefore = DataService._writeMutationSeq || 0;
    DataService._pendingFlightClubsMap = clubsSnapshot;
    try {
      const res = await _origSaveAdminFlight.apply(this, args);
      if (
        clubsSnapshot &&
        (DataService._writeMutationSeq || 0) > seqBefore &&
        Array.isArray(this.state.tournament?.flights)
      ) {
        const flightsToPatch = [];
        this.state.tournament.flights.forEach((fl) => {
          if (clubsSnapshot.flightId && fl.id !== clubsSnapshot.flightId) return;
          let needsPatch = false;
          const nextPlayers = (fl.players || []).map((p) => {
            const normName = String(p?.name || "").trim().toLowerCase();
            let expected = undefined;
            if (p?.id && clubsSnapshot.byId.has(p.id)) expected = clubsSnapshot.byId.get(p.id);
            else if (normName && clubsSnapshot.byName.has(normName)) expected = clubsSnapshot.byName.get(normName);
            if (expected !== undefined && sanitizeClubName(p.club) !== expected) {
              needsPatch = true;
              return { ...p, club: expected };
            }
            return p;
          });
          if (needsPatch) {
            flightsToPatch.push({ ...fl, players: nextPlayers });
          }
        });
        if (flightsToPatch.length > 0) {
          await DataService._persistFlightClubsFallback(flightsToPatch);
        }
      }
      return res;
    } finally {
      DataService._pendingFlightClubsMap = null;
    }
  };
}

const _origApplyPendingExcelImport = App.applyPendingExcelImport;
if (typeof _origApplyPendingExcelImport === "function") {
  App.applyPendingExcelImport = async function (...args) {
    const pending = this.state.pendingExcelImport;
    let clubsSnapshot = null;
    if (pending && pending.importKind === "stroke_roster" && Array.isArray(pending.flights)) {
      const allPendingPlayers = pending.flights.flatMap((fl) => fl.players || []);
      clubsSnapshot = buildPendingClubsSnapshotFromPlayers(allPendingPlayers, "");
    }
    const seqBefore = DataService._writeMutationSeq || 0;
    DataService._pendingFlightClubsMap = clubsSnapshot;
    try {
      const res = await _origApplyPendingExcelImport.apply(this, args);
      if (
        clubsSnapshot &&
        (DataService._writeMutationSeq || 0) > seqBefore &&
        Array.isArray(this.state.tournament?.flights)
      ) {
        const flightsToPatch = [];
        this.state.tournament.flights.forEach((fl) => {
          let needsPatch = false;
          const nextPlayers = (fl.players || []).map((p) => {
            const normName = String(p?.name || "").trim().toLowerCase();
            let expected = undefined;
            if (p?.id && clubsSnapshot.byId.has(p.id)) expected = clubsSnapshot.byId.get(p.id);
            else if (normName && clubsSnapshot.byName.has(normName)) expected = clubsSnapshot.byName.get(normName);
            if (expected !== undefined && sanitizeClubName(p.club) !== expected) {
              needsPatch = true;
              return { ...p, club: expected };
            }
            return p;
          });
          if (needsPatch) {
            flightsToPatch.push({ ...fl, players: nextPlayers });
          }
        });
        if (flightsToPatch.length > 0) {
          await DataService._persistFlightClubsFallback(flightsToPatch);
        }
      }
      return res;
    } finally {
      DataService._pendingFlightClubsMap = null;
    }
  };
}

// Gắn đối tượng điều phối giao diện `App` cho các thuộc tính onclick="..." trong HTML
if (typeof window !== "undefined") {
  window.App = App;
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => App.init());
  } else {
    App.init();
  }
}
