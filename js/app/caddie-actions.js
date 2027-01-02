/**
 * Luồng Caddie Mobile-First: lưu/khôi phục phiên, lưu nháp, khóa mềm chống chạm nhầm & chấm điểm.
 */

import { clampHoleForCombo, normalizeCourseComboId } from "../config/courses.js";
import { MatchPlayEngine, normalizeMatchDay } from "../engines/match-play-engine.js";
import { StrokePlayEngine, isStrokePlayFormat, isNoLiveScoreFormat } from "../engines/stroke-play-engine.js";
import { DataService, sanitizeTournamentSlug } from "../services/data-service.js";
import { CaddieUI } from "../ui/caddie-ui.js";
import { checkScoreOutlier, findMissingHolesBefore } from "../ui/caddie/score-guards.js";
import {
  canUseDomBottomSheet,
  closeActiveCaddieSheet,
  hideMissingHolesBanner,
  showCaddieConfirmSheet,
  showMissingHolesBanner
} from "../ui/caddie/bottom-sheet.js";
import { PocketGuard } from "../ui/caddie/pocket-guard.js";
import {
  CADDIE_HOLE_BATCH_DELAY_MS,
  CADDIE_RESUME_STORAGE_KEY,
  CADDIE_RESUME_MAX_AGE_MS
} from "./helpers.js";
import { confirmAction, promptAction } from "./dialog-helpers.js";
import { ERROR_CODES, formatErrorForCaddie, isLockOrPermissionError } from "../utils/errors.js";
import { createLogger } from "../utils/logger.js";

const log = createLogger("caddie");

export const caddieActionsMixin = {
  _saveCaddieResumeState(entityType, entityId) {
    const slug = sanitizeTournamentSlug(this.state.currentSlug);
    if (!slug || !entityType || !entityId) return;
    const isPb = DataService.mode === "firebase" && DataService.engine === "pocketbase";
    const pbSession = isPb ? DataService.getPocketBaseSessionState?.() : null;
    const uid = isPb
      ? pbSession?.uid || ""
      : DataService.auth?.currentUser?.uid || DataService.authStatus?.uid || "";
    const engine = DataService.mode !== "firebase" ? "local" : isPb ? "pocketbase" : "rtdb";
    try {
      localStorage.setItem(
        CADDIE_RESUME_STORAGE_KEY,
        JSON.stringify({
          slug,
          engine,
          entityType,
          entityId,
          uid,
          savedAt: Date.now()
        })
      );
    } catch (e) {}
  },

  _clearCaddieResumeState() {
    try {
      localStorage.removeItem(CADDIE_RESUME_STORAGE_KEY);
    } catch (e) {}
  },

  _tryResumeCaddieSession() {
    const slug = sanitizeTournamentSlug(this.state.currentSlug);
    const tournament = this.state.tournament;
    if (!slug || !tournament) return;
    if (isNoLiveScoreFormat(tournament.settings?.formatType)) return;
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

    let saved = null;
    try {
      const raw = localStorage.getItem(CADDIE_RESUME_STORAGE_KEY);
      if (raw) saved = JSON.parse(raw);
    } catch (e) {
      this._clearCaddieResumeState();
      this._caddieResumeAttemptedForSlug = slug;
      return;
    }

    if (!saved || typeof saved !== "object") {
      this._caddieResumeAttemptedForSlug = slug;
      return;
    }

    // Đổi sang giải khác -> không tự vào
    if (sanitizeTournamentSlug(saved.slug) !== slug) {
      this._caddieResumeAttemptedForSlug = slug;
      return;
    }

    // Hết hạn sau 24 giờ -> xóa key
    const ageMs = Date.now() - Number(saved.savedAt || 0);
    if (!Number.isFinite(ageMs) || ageMs < 0 || ageMs > CADDIE_RESUME_MAX_AGE_MS) {
      this._clearCaddieResumeState();
      this._caddieResumeAttemptedForSlug = slug;
      return;
    }

    // Ở chế độ Server: PocketBase xác thực trực tiếp qua JWT `dgl_pb_auth_v1` (0 KB Firebase SDK),
    // còn Firebase RTDB chờ `onAuthStateChanged` khôi phục UID trước khi so khớp.
    if (DataService.mode === "firebase" && DataService.engine === "pocketbase") {
      const pbSession = DataService.getPocketBaseSessionState?.();
      const matchesCaddieClaim = Boolean(
        pbSession?.isAuthenticated &&
          pbSession.isCaddie &&
          pbSession.slug === slug &&
          pbSession.entityType === saved.entityType &&
          pbSession.entityId === saved.entityId &&
          (!saved.uid || saved.uid === pbSession.uid)
      );
      const matchesAdminTestingCaddie = Boolean(
        pbSession?.isAuthenticated &&
          (pbSession.isSystemAdmin || (pbSession.isTournamentAdmin && pbSession.slug === slug)) &&
          saved.uid &&
          saved.uid === pbSession.uid
      );
      if (!matchesCaddieClaim && !matchesAdminTestingCaddie) {
        this._clearCaddieResumeState();
        this._caddieResumeAttemptedForSlug = slug;
        return;
      }
      if (pbSession?.tournamentPbId && !DataService._pbTournamentId) {
        DataService._pbTournamentId = pbSession.tournamentPbId;
      }
    } else if (DataService.mode === "firebase") {
      if (saved.engine === "pocketbase" || String(saved.uid || "").startsWith("pb_")) {
        this._clearCaddieResumeState();
        this._caddieResumeAttemptedForSlug = slug;
        return;
      }
      const currentUid = DataService.auth?.currentUser?.uid || DataService.authStatus?.uid || "";
      if (!DataService.authStatus?.initialized && !currentUid) {
        return; // Chờ onSystemAuthStateChange gọi lại _tryResumeCaddieSession()
      }
      if (!saved.uid || !currentUid || currentUid !== saved.uid) {
        if (!currentUid) this._clearCaddieResumeState();
        this._caddieResumeAttemptedForSlug = slug;
        return;
      }
    }

    const isStroke = isStrokePlayFormat(tournament.settings?.formatType);
    if (saved.entityType === "flight" && isStroke) {
      const exists = (tournament.flights || []).some((f) => f.id === saved.entityId);
      this._caddieResumeAttemptedForSlug = slug;
      if (exists) {
        this.enterCaddieFlight(saved.entityId);
      } else {
        this._clearCaddieResumeState();
      }
      return;
    }

    if (saved.entityType === "match" && !isStroke) {
      const foundMatch = (tournament.matches || []).find((m) => m.id === saved.entityId);
      const isHiddenLaterDay =
        foundMatch &&
        foundMatch.day >= 2 &&
        tournament.settings?.multiDayMatchPlay &&
        !tournament.settings?.showDay2Public &&
        !this.state.adminUnlocked;
      this._caddieResumeAttemptedForSlug = slug;
      if (foundMatch && !isHiddenLaterDay) {
        this.enterCaddieMatch(saved.entityId);
      } else {
        this._clearCaddieResumeState();
      }
      return;
    }

    this._clearCaddieResumeState();
    this._caddieResumeAttemptedForSlug = slug;
  },

  enterCaddieMatch(matchId) {
    this.state.activeCaddieMatchId = matchId;
    this.state.activeCaddieFlightId = null;
    this.state.caddieHoleFilter = "all";
    this.state.caddieSoftUnlockedHoles = {};
    this._caddieResumeAttemptedForSlug = sanitizeTournamentSlug(this.state.currentSlug);
    this._saveCaddieResumeState("match", matchId);
    this.navigate("caddie");
    PocketGuard.init(this);
    this.handleConnectionUpdate(this.state.connection);
    setTimeout(() => this.scrollToNextHole(true), 120);
  },

  _getCaddieClaimedStorageKey(flightId, slug = this.state.currentSlug) {
    const cleanSlug = sanitizeTournamentSlug(slug) || "default";
    return `dgl_caddie_claimed_${cleanSlug}_${String(flightId || "")}`;
  },

  _loadCaddieClaimedPlayers(flightId) {
    if (!flightId || typeof localStorage === "undefined") return [];
    try {
      const raw = localStorage.getItem(this._getCaddieClaimedStorageKey(flightId));
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter((id) => typeof id === "string" && id.trim()).slice(0, 2) : [];
    } catch (_) {
      return [];
    }
  },

  _saveCaddieClaimedPlayers(flightId, playerIds) {
    if (!flightId || typeof localStorage === "undefined") return;
    const clean = Array.isArray(playerIds) ? playerIds.filter(Boolean).slice(0, 2) : [];
    try {
      const key = this._getCaddieClaimedStorageKey(flightId);
      if (clean.length === 0) {
        localStorage.removeItem(key);
      } else if (typeof DataService._safeSetLocalStorage === "function") {
        DataService._safeSetLocalStorage(key, JSON.stringify(clean));
      } else {
        localStorage.setItem(key, JSON.stringify(clean));
      }
    } catch (_) {}
  },

  enterCaddieFlight(flightId) {
    if (isNoLiveScoreFormat(this.state.tournament?.settings?.formatType)) {
      this.showToast?.("Thể thức Peoria không dùng Caddie Live Score — vui lòng vào Admin → Nhập Điểm Tay.");
      return;
    }
    this.state.activeCaddieFlightId = flightId;
    this.state.activeCaddieMatchId = null;
    this.state.caddieHoleFilter = "all";
    this.state.caddieSoftUnlockedHoles = {};
    this.state.caddieActiveHole = null;
    this.state.caddieActivePlayerId = null;
    this.state.caddieV2Tab = "entry";
    this.state.caddieHolePickerOpen = false;
    this.state.caddieTenPlusOpen = false;
    this.state.caddieForceEntry = false;
    this.state.caddieSingleSubView = "entry";
    this.state.caddieStartHolePickerOpen = false;
    this.state._spPickerDraftIds = null;

    const flEval = this.state.evaluation?.evaluatedFlights?.find((f) => f.id === flightId);
    const validIds = new Set((flEval?.players || []).map((p) => p.id));
    const savedClaimed = this._loadCaddieClaimedPlayers(flightId).filter((id) => validIds.has(id));
    if (savedClaimed.length === 0 && (flEval?.players || []).length === 1) {
      this.state.caddieClaimedPlayerIds = [flEval.players[0].id];
      this.state.caddiePlayerPickerOpen = false;
    } else {
      this.state.caddieClaimedPlayerIds = savedClaimed;
      this.state.caddiePlayerPickerOpen =
        this.state.tournament?.settings?.caddieScoringMode === "single_player" && savedClaimed.length === 0;
    }

    this._caddieResumeAttemptedForSlug = sanitizeTournamentSlug(this.state.currentSlug);
    this._saveCaddieResumeState("flight", flightId);
    this.navigate("caddie");
    PocketGuard.init(this);
    this.handleConnectionUpdate(this.state.connection);
    setTimeout(() => this.scrollToNextHole(true), 120);
  },

  engageCaddiePocketGuard() {
    PocketGuard.engage({ manual: true });
  },

  _hasUnsavedCaddieWork() {
    if (this._savingHoleKeys && this._savingHoleKeys.size > 0) return true;
    const drafts = this.state?.caddiePendingDrafts || {};
    const hasDrafts = Object.keys(drafts).some((fid) => {
      const holes = drafts[fid];
      return holes && Object.keys(holes).some((hk) => holes[hk] && Object.keys(holes[hk]).length > 0);
    });
    if (hasDrafts) return true;
    if (typeof DataService.getOfflineQueueCount === "function" && DataService.getOfflineQueueCount() > 0) {
      return true;
    }
    if (
      typeof DataService.isOfflineQueueStorageDirty === "function" &&
      DataService.isOfflineQueueStorageDirty()
    ) {
      return true;
    }
    return false;
  },

  _handlePageVisibilityHidden() {
    const ops = [];
    if (this.state.view === "caddie" && typeof this.flushAllPendingCaddieDrafts === "function") {
      ops.push(Promise.resolve(this.flushAllPendingCaddieDrafts()).catch(() => {}));
    }
    if (
      typeof DataService.flushOfflineQueue === "function" &&
      (typeof navigator === "undefined" || navigator.onLine !== false)
    ) {
      ops.push(Promise.resolve(DataService.flushOfflineQueue()).catch(() => {}));
    }
    return ops.length > 0 ? Promise.all(ops) : Promise.resolve([]);
  },

  _handleBeforeUnload(e) {
    if (this._swReloadingOnUpdate) return undefined;
    this._handlePageVisibilityHidden();
    if (this._hasUnsavedCaddieWork() || this.hasUnsavedScoreEntryWork?.()) {
      if (e && typeof e.preventDefault === "function") {
        e.preventDefault();
      }
      if (e) e.returnValue = "";
      return "";
    }
    return undefined;
  },

  exitCaddieMode() {
    const flushPromise = Promise.resolve(this.flushAllPendingCaddieDrafts())
      .catch(() => {})
      .then(() =>
        typeof DataService.flushOfflineQueue === "function" ? DataService.flushOfflineQueue() : null
      )
      .catch(() => {});
    this.clearCaddieLockTimer();
    PocketGuard.destroy();
    CaddieUI.cleanupStrokeV2Ui?.();
    closeActiveCaddieSheet();
    hideMissingHolesBanner();
    this._clearCaddieResumeState();
    this.hideToast?.();
    this._pendingMatchHoleRescore = {};
    this.state.activeCaddieMatchId = null;
    this.state.activeCaddieFlightId = null;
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
    this.state._spPickerDraftIds = null;
    if (window.location.search.includes("pin=")) {
      const params = new URLSearchParams(window.location.search);
      params.delete("pin");
      const restQuery = params.toString();
      const nextUrl = window.location.pathname + (restQuery ? `?${restQuery}` : "");
      window.history.replaceState({}, "", nextUrl);
    }
    this.navigate("leaderboard");
    return flushPromise;
  },

  setCaddieHoleFilter(filter) {
    this.state.caddieHoleFilter = filter;
    CaddieUI.render(this);
  },

  _getActiveCaddieEntityEval() {
    if (!this.state.evaluation) return null;
    if (this.state.evaluation.mode === "stroke") {
      return this.state.evaluation.evaluatedFlights.find((f) => f.id === this.state.activeCaddieFlightId) || null;
    }
    return this.state.evaluation.evaluatedMatches.find((m) => m.id === this.state.activeCaddieMatchId) || null;
  },

  scrollToNextHole(silent = false) {
    const active = this._getActiveCaddieEntityEval();
    if (!active) return;
    if (
      this.state.evaluation?.mode === "stroke" &&
      this.state.tournament?.settings?.caddieScoringMode === "single_player"
    ) {
      if (this.state.caddiePlayerPickerOpen) return;
      const nextHoleForActive = CaddieUI.getSinglePlayerNextHole?.(this, active, this.state.caddieActivePlayerId);
      if (nextHoleForActive) {
        this.jumpToCaddieHole(nextHoleForActive, silent);
      }
      return;
    }
    if (!active.stats.nextHole) return;
    this.jumpToCaddieHole(active.stats.nextHole, silent);
  },

  jumpToCaddieHole(holeNum, silent = false, opts = {}) {
    const active = this._getActiveCaddieEntityEval();
    const targetHole = Number(holeNum);

    if (
      this.state.evaluation?.mode === "stroke" &&
      typeof CaddieUI.isV2 === "function" &&
      CaddieUI.isV2() &&
      active
    ) {
      const isSingleMode = this.state.tournament?.settings?.caddieScoringMode === "single_player";
      this.state.caddieActiveHole = targetHole;
      this.state.caddieV2Tab = "entry";
      this.state.caddieSingleSubView = "entry";
      this.state.caddieHolePickerOpen = false;
      this.state.caddieTenPlusOpen = false;
      this.state.caddieForceEntry = Boolean(opts && opts.forceEntry);

      if (opts && opts.playerId && (active.players || []).some((p) => p.id === opts.playerId)) {
        this.state.caddieActivePlayerId = opts.playerId;
      } else if (isSingleMode) {
        const claimed = Array.isArray(this.state.caddieClaimedPlayerIds) ? this.state.caddieClaimedPlayerIds : [];
        if (!claimed.includes(this.state.caddieActivePlayerId)) {
          this.state.caddieActivePlayerId = claimed[0] || (active.players || [])[0]?.id || null;
        }
      } else {
        const pendingHoleDraft = this.getPendingFlightHoleDraft(active.id, targetHole);
        const activePlayers = (active.players || []).filter((p) => !p.excluded);
        const candidatePlayers = activePlayers.length > 0 ? activePlayers : active.players || [];
        const firstUnscored = candidatePlayers.find((p) => {
          const val =
            pendingHoleDraft && Object.prototype.hasOwnProperty.call(pendingHoleDraft, p.id)
              ? pendingHoleDraft[p.id]
              : p.holeDetails?.[targetHole]?.rawGross ?? null;
          return val === null || val === undefined || val < 1;
        });
        this.state.caddieActivePlayerId = (firstUnscored || candidatePlayers[0])?.id || null;
      }

      if (this.state.view === "caddie") {
        CaddieUI.render(this);
        PocketGuard.refreshOverlay?.();
      }
      return;
    }

    const playIdx = active ? active.stats.order.indexOf(targetHole) : 0;
    if (this.state.caddieHoleFilter === "front" && playIdx >= 9) {
      this.state.caddieHoleFilter = "all";
      CaddieUI.render(this);
    } else if (this.state.caddieHoleFilter === "back" && playIdx < 9) {
      this.state.caddieHoleFilter = "all";
      CaddieUI.render(this);
    }
    const el = document.getElementById(`caddie-hole-${targetHole}`);
    if (el) {
      const stickyHeader = document.querySelector("#view-caddie > .sticky");
      const offset = (stickyHeader ? stickyHeader.offsetHeight : 200) + 10;
      const y = el.getBoundingClientRect().top + window.scrollY - offset;
      window.scrollTo({ top: Math.max(0, y), behavior: silent ? "instant" : "smooth" });
    }
  },

  _getDraftStorageKey(slug = this.state.currentSlug) {
    const clean = sanitizeTournamentSlug(slug) || "default";
    return `dragon_ls_pending_drafts_${clean}`;
  },

  _loadPersistedCaddieDrafts(slug = this.state.currentSlug) {
    this.state.caddiePendingDrafts = {};
    if (!slug) return;
    try {
      const raw = localStorage.getItem(this._getDraftStorageKey(slug));
      const parsed = raw ? JSON.parse(raw) : null;
      if (parsed && typeof parsed === "object") {
        this.state.caddiePendingDrafts = parsed;
      }
    } catch (e) {}
  },

  _savePersistedCaddieDrafts(slug = this.state.currentSlug) {
    if (!slug) return;
    const key = this._getDraftStorageKey(slug);
    const drafts = this.state.caddiePendingDrafts || {};
    const hasAny = Object.keys(drafts).some(
      (fid) => drafts[fid] && Object.keys(drafts[fid]).length > 0
    );
    if (!hasAny) {
      try {
        localStorage.removeItem(key);
      } catch (e) {}
    } else if (typeof DataService._safeSetLocalStorage === "function") {
      DataService._safeSetLocalStorage(key, JSON.stringify(drafts), { critical: true });
    } else {
      try {
        localStorage.setItem(key, JSON.stringify(drafts));
      } catch (e) {
        log.warn("Save caddie drafts warning", { details: { error: e?.name || e?.message || "" } });
      }
    }
  },

  async changeCaddieStartHole(newStartHoleVal) {
    const active = this._getActiveCaddieEntityEval();
    if (!active || !this.state.tournament) return;
    const isStroke = this.state.evaluation.mode === "stroke";
    const now = DataService.nowServer();
    const lockState = isStroke
      ? StrokePlayEngine.getFlightLockState(active, active.stats, this.state.tournament.settings, now)
      : MatchPlayEngine.getMatchLockState(active, active.stats, this.state.tournament.settings, now);
    if (lockState.isLocked) {
      this.showToast(`🔒 ${lockState.label}!`);
      CaddieUI.render(this);
      return;
    }

    const cleanHole = clampHoleForCombo(newStartHoleVal, active.stats.courseCombo);
    if (cleanHole === active.stats.startHole) return;

    try {
      if (isStroke) {
        await DataService.updateFlightStartHole(active.id, cleanHole);
      } else {
        await DataService.updateMatchStartHole(active.id, cleanHole);
      }
      this.state.caddieHoleFilter = "all";
      this.state.caddieStartHolePickerOpen = false;
      this.showToast(`Đã đặt Hố xuất phát: Hố ${cleanHole}`);
      if (!isStroke) {
        setTimeout(() => this.scrollToNextHole(false), 100);
      } else if (active.stats.anyPlayedCount === 0 && !this._hasAnyPendingDraftForFlight(active.id)) {
        this.state.caddieActiveHole = cleanHole;
        if (this.state.view === "caddie") CaddieUI.render(this);
      } else if (this.state.view === "caddie") {
        CaddieUI.render(this);
      }
    } catch (err) {
      log.logError(err, { details: { action: "changeCaddieStartHole", startHole: cleanHole } });
      this.showToast(formatErrorForCaddie(err));
    }
  },

  getPendingFlightHoleDraft(flightId, holeNum) {
    return this.state.caddiePendingDrafts?.[flightId]?.[String(holeNum)] || null;
  },

  _hasAnyPendingDraftForFlight(flightId) {
    const holes = this.state.caddiePendingDrafts?.[flightId];
    if (!holes || typeof holes !== "object") return false;
    return Object.values(holes).some(
      (patch) =>
        patch &&
        typeof patch === "object" &&
        Object.values(patch).some((v) => v !== null && v !== undefined && Number(v) >= 1)
    );
  },

  _getCaddieSoftLockKey(entityId, holeNum) {
    return `${String(entityId || "")}_${Number(holeNum)}`;
  },

  isCaddieHoleSoftUnlocked(entityId, holeNum) {
    if (!entityId) return false;
    return Boolean(this.state.caddieSoftUnlockedHoles?.[this._getCaddieSoftLockKey(entityId, holeNum)]);
  },

  isCaddieHoleSoftLocked(entityId, holeNum) {
    if (!entityId || !this.state.tournament || !this.state.evaluation) return false;
    // Đấu Gậy đã bỏ khóa mềm từng hố (đã có Pocket Guard chống chạm túi);
    // giữ nguyên khóa mềm từng hố cho Đấu Đối Kháng (Match Play).
    if (this.state.evaluation.mode === "stroke") return false;

    const hNum = Number(holeNum);
    if (!Number.isFinite(hNum)) return false;
    if (this.isCaddieHoleSoftUnlocked(entityId, hNum)) return false;

    const now = DataService.nowServer();
    const match = this.state.evaluation.evaluatedMatches.find((m) => m.id === entityId);
    if (!match) return false;
    const lockState = MatchPlayEngine.getMatchLockState(match, match.stats, this.state.tournament.settings, now);
    if (lockState.isLocked) return false;
    return Boolean(match.stats.holes[String(hNum)]);
  },

  async toggleCaddieHoleSoftLock(entityId, holeNum) {
    if (!entityId || !this.state.tournament || !this.state.evaluation) return;
    const hNum = Number(holeNum);
    if (!Number.isFinite(hNum)) return;

    const isStroke = this.state.evaluation.mode === "stroke";
    const active = this._getActiveCaddieEntityEval();
    if (active && active.id === entityId) {
      const lockState = isStroke
        ? StrokePlayEngine.getFlightLockState(active, active.stats, this.state.tournament.settings, DataService.nowServer())
        : MatchPlayEngine.getMatchLockState(active, active.stats, this.state.tournament.settings, DataService.nowServer());
      if (lockState.isLocked) {
        this.showToast(`🔒 ${lockState.label}!`);
        if (this.state.view === "caddie") CaddieUI.render(this);
        return;
      }
    }

    const key = this._getCaddieSoftLockKey(entityId, hNum);
    if (this.state.caddieSoftUnlockedHoles[key]) {
      let savedDraft = false;
      if (isStroke) {
        const pending = this.getPendingFlightHoleDraft(entityId, hNum);
        if (pending && Object.keys(pending).length > 0) {
          savedDraft = await this.flushFlightHoleDraft(entityId, hNum, true);
          if (!savedDraft) {
            if (this.state.view === "caddie") CaddieUI.render(this);
            return;
          }
        }
      }
      delete this.state.caddieSoftUnlockedHoles[key];
      if (this.state.view === "caddie") CaddieUI.render(this);
      this.showToast(savedDraft ? `🔒 Đã lưu & khóa lại Hố ${hNum}` : `🔒 Đã khóa lại Hố ${hNum}`);
    } else {
      this.state.caddieSoftUnlockedHoles[key] = true;
      if (this.state.view === "caddie") CaddieUI.render(this);
      this.showToast(`🔓 Đã mở khóa Hố ${hNum} để chỉnh sửa`);
    }
  },

  async saveAndLockCaddieHole(entityId, holeNum) {
    if (!entityId || !this.state.tournament || !this.state.evaluation) return;
    const hNum = Number(holeNum);
    const key = this._getCaddieSoftLockKey(entityId, hNum);
    const isStroke = this.state.evaluation.mode === "stroke";

    if (isStroke) {
      const pending = this.getPendingFlightHoleDraft(entityId, hNum);
      if (pending && Object.keys(pending).length > 0) {
        const ok = await this.flushFlightHoleDraft(entityId, hNum, true);
        if (!ok) {
          if (this.state.view === "caddie") CaddieUI.render(this);
          return;
        }
      }
    }
    delete this.state.caddieSoftUnlockedHoles[key];
    if (this.state.view === "caddie") CaddieUI.render(this);
    this.showToast(`🔒 Đã lưu & khóa lại Hố ${hNum}`);
  },

  _getEffectiveStrokeForPlayer(flight, holeNum, playerId) {
    const hNum = Number(holeNum);
    const pendingDraft = this.getPendingFlightHoleDraft(flight.id, hNum);
    if (pendingDraft && Object.prototype.hasOwnProperty.call(pendingDraft, playerId)) {
      const v = pendingDraft[playerId];
      return v !== null && v !== undefined && Number(v) >= 1 ? Number(v) : null;
    }
    const player = (flight.players || []).find((p) => p.id === playerId);
    const saved = player?.holeDetails?.[hNum]?.rawGross ?? null;
    return saved !== null && saved !== undefined && Number(saved) >= 1 ? Number(saved) : null;
  },

  /**
   * Ghi nháp điểm gậy đồng bộ vào state + localStorage và đặt timer gom 1 lệnh update.
   */
  _commitGolferHoleStrokeDraft(flightId, holeNum, playerId, strokesOrNull, opts = {}) {
    if (navigator.vibrate) navigator.vibrate(15);

    const hNum = Number(holeNum);
    const hKey = String(hNum);
    const active = this._getActiveCaddieEntityEval();
    const prevVal =
      opts.prevVal !== undefined
        ? opts.prevVal
        : active && active.id === flightId
          ? this._getEffectiveStrokeForPlayer(active, hNum, playerId)
          : null;

    if (!this.state.caddiePendingDrafts[flightId]) {
      this.state.caddiePendingDrafts[flightId] = {};
    }
    if (!this.state.caddiePendingDrafts[flightId][hKey]) {
      this.state.caddiePendingDrafts[flightId][hKey] = {};
    }
    this.state.caddiePendingDrafts[flightId][hKey][playerId] = strokesOrNull;
    this._savePersistedCaddieDrafts();

    const commitMeta = { prevVal, isUndo: Boolean(opts.isUndo) };
    if (typeof opts.onCommitted === "function") {
      opts.onCommitted(flightId, hNum, playerId, strokesOrNull, commitMeta);
    } else if (typeof CaddieUI.onStrokeCommitted === "function") {
      CaddieUI.onStrokeCommitted(this, flightId, hNum, playerId, strokesOrNull, commitMeta);
    }

    CaddieUI.render(this);

    if (!opts.isUndo && prevVal !== null && prevVal >= 1 && prevVal !== strokesOrNull) {
      const undoMsg =
        strokesOrNull !== null && strokesOrNull !== undefined
          ? `Hố ${hNum}: đổi ${prevVal} → ${strokesOrNull}`
          : `Đã xóa điểm Hố ${hNum} (cũ: ${prevVal})`;
      this.showToast?.(undoMsg, {
        actionLabel: "↩ Hoàn tác",
        durationMs: 4200,
        onAction: () => {
          if (this.state.view !== "caddie" || this.state.activeCaddieFlightId !== flightId) {
            return;
          }
          const ok = this.setGolferHoleStroke(flightId, hNum, playerId, prevVal, {
            skipGuards: true,
            isUndo: true
          });
          if (ok) {
            this.showToast?.(`↩ Đã hoàn tác Hố ${hNum} về ${prevVal} gậy`);
          }
        }
      });
    }

    const timerKey = `${flightId}_${hKey}`;
    clearTimeout(this._caddieBatchTimers[timerKey]);
    this._caddieBatchTimers[timerKey] = setTimeout(() => {
      this.flushFlightHoleDraft(flightId, hNum, true);
    }, CADDIE_HOLE_BATCH_DELAY_MS);
  },

  async _runStrokeEntryGuardsAndCommit(
    flightId,
    holeNum,
    playerId,
    strokesOrNull,
    { outlier, active, par, opts }
  ) {
    if (this._caddieGuardConfirmPending) return false;
    this._caddieGuardConfirmPending = true;
    try {
      if (outlier && outlier.level === "confirm") {
        const player = (active?.players || []).find((p) => p.id === playerId);
        const playerLabel = player?.name ? `${player.name}: ` : "";
        const confirmedOutlier = await showCaddieConfirmSheet({
          title: `Kiểm tra điểm Hố ${holeNum} (Par ${par})`,
          message: `${playerLabel}${outlier.message}`,
          confirmText: `Đúng, ghi ${strokesOrNull} gậy`,
          cancelText: "Nhập lại",
          tone: "amber"
        });
        if (!confirmedOutlier) return false;
      }

      // Kiểm tra lại trạng thái khóa cứng sau khi người dùng xác nhận
      const freshActive = this._getActiveCaddieEntityEval();
      if (!freshActive || freshActive.id !== flightId || !this.state.tournament) return false;
      const freshLock = StrokePlayEngine.getFlightLockState(
        freshActive,
        freshActive.stats,
        this.state.tournament.settings,
        DataService.nowServer()
      );
      if (freshLock.isLocked) {
        this.showToast(`🔒 ${freshLock.label}!`);
        CaddieUI.render(this);
        return false;
      }

      this._commitGolferHoleStrokeDraft(flightId, holeNum, playerId, strokesOrNull, opts);
      return true;
    } finally {
      this._caddieGuardConfirmPending = false;
    }
  },

  /**
   * Đặt điểm gậy cho 1 Golfer trên Hố `holeNum`:
   * - Bảo vệ 4.2: Cảnh báo điểm bất thường (Eagle / Hole-in-one / +4 trở lên).
   * - Lưu nháp bền vững vào `localStorage` ngay tức thì (reload trang / mất mạng giữa chừng không bao giờ mất nháp!).
   * - Gom các cú chạm của cùng Hố đó thành ĐÚNG 1 lệnh `update` nguyên tử theo từng golfer.
   */
  setGolferHoleStroke(flightId, holeNum, playerId, strokesOrNull, opts = {}) {
    const active = this._getActiveCaddieEntityEval();
    if (!active || !this.state.tournament) return false;
    const hNum = Number(holeNum);
    const lockState = StrokePlayEngine.getFlightLockState(
      active,
      active.stats,
      this.state.tournament.settings,
      DataService.nowServer()
    );
    if (lockState.isLocked) {
      this.showToast(`🔒 ${lockState.label}!`);
      CaddieUI.render(this);
      return false;
    }

    const prevVal = this._getEffectiveStrokeForPlayer(active, hNum, playerId);
    const enrichedOpts = { ...opts, prevVal };

    if (strokesOrNull !== null && strokesOrNull !== undefined && !opts.skipGuards && canUseDomBottomSheet()) {
      const course = active.stats?.courseData;
      const par = course?.holeMap?.get(hNum)?.par || 4;
      const outlier = checkScoreOutlier(strokesOrNull, par);

      if (outlier.level === "confirm") {
        return this._runStrokeEntryGuardsAndCommit(flightId, hNum, playerId, strokesOrNull, {
          outlier,
          active,
          par,
          opts: enrichedOpts
        });
      }
    }

    this._commitGolferHoleStrokeDraft(flightId, hNum, playerId, strokesOrNull, enrichedOpts);
    return true;
  },

  async flushFlightHoleDraft(flightId, holeNum, silentToast = false, flushOpts = {}) {
    const hKey = String(holeNum);
    const timerKey = `${flightId}_${hKey}`;
    clearTimeout(this._caddieBatchTimers[timerKey]);
    delete this._caddieBatchTimers[timerKey];

    if (!this._inflightHoleFlushes) {
      this._inflightHoleFlushes = new Map();
    }

    // Nếu hố này đang có lệnh gửi dở trên mạng yếu -> CHỜ lệnh cũ xong rồi tự động gửi nối tiếp
    // thay vì return false im lặng làm nuốt thao tác "Lưu & sang hố" hoặc bỏ sót điểm sửa thêm!
    if (this._inflightHoleFlushes.has(timerKey)) {
      const prevOk = await this._inflightHoleFlushes.get(timerKey);
      const remaining = this.state.caddiePendingDrafts?.[flightId]?.[hKey];
      if (remaining && Object.keys(remaining).length > 0 && !flushOpts?.skipInteractivePrompts) {
        return this.flushFlightHoleDraft(flightId, holeNum, silentToast, flushOpts);
      }
      if (prevOk && !silentToast) {
        this.showToast(`✓ Đã lưu điểm Hố ${holeNum}!`);
      }
      return prevOk;
    }

    const patch = this.state.caddiePendingDrafts?.[flightId]?.[hKey];
    if (!patch || Object.keys(patch).length === 0) return false;

    const slugAtFlush = this.state.currentSlug || DataService.tournamentSlug || "";
    let copyPatch = { ...patch };

    // Nếu nhóm chưa nhập bất kỳ hố nào trước đó và chưa chốt startHoleExplicit -> tự nhận diện Shotgun
    const flEval = this.state.evaluation?.evaluatedFlights?.find((f) => f.id === flightId);
    const options = {};
    if (flEval && !flEval.startHoleExplicit && flEval.stats.anyPlayedCount === 0) {
      options.autoStartHole = Number(holeNum);
    }

    const runPromise = (async () => {
      let markedSaving = false;
      try {
        if (this.state.adminUnlocked) {
          const rawFlight = this.state.tournament?.flights?.find((f) => f.id === flightId);
          const modifiedPlayerIds = Object.entries(copyPatch)
            .filter(([pid, nextVal]) => {
              const oldVal = rawFlight?.scores?.[pid]?.[hKey] ?? null;
              return oldVal !== null && oldVal !== nextVal;
            })
            .map(([pid]) => pid);
          if (modifiedPlayerIds.length > 0) {
            if (flushOpts?.skipInteractivePrompts) {
              // Đang chuyển giải / về Portal: không bật modal treo lơ lửng; giữ nháp cần lý do Admin trong localStorage,
              // chỉ đẩy đi các điểm nhập mới (nếu có) không phải sửa điểm cũ!
              modifiedPlayerIds.forEach((pid) => {
                delete copyPatch[pid];
              });
              this._savePersistedCaddieDrafts();
              if (Object.keys(copyPatch).length === 0) return false;
            } else {
              const reasonInput = await promptAction(this, {
                title: "Lý do chỉnh sửa điểm",
                message: `Nhập lý do Admin chỉnh sửa điểm Hố ${holeNum} (bắt buộc cho Audit Log):`,
                placeholder: "Ví dụ: Đối chiếu thẻ giấy, sửa gõ nhầm...",
                confirmText: "Lưu thay đổi",
                tone: "amber",
                icon: "📝"
              });
              if (slugAtFlush && (this.state.currentSlug || DataService.tournamentSlug || "") !== slugAtFlush) {
                return false;
              }
              const cleanReason = String(reasonInput == null ? "" : reasonInput).trim();
              if (cleanReason.length < 2) {
                const holeDraft = this.state.caddiePendingDrafts?.[flightId]?.[hKey];
                if (holeDraft && typeof holeDraft === "object") {
                  modifiedPlayerIds.forEach((pid) => {
                    delete holeDraft[pid];
                  });
                  if (Object.keys(holeDraft).length === 0) {
                    delete this.state.caddiePendingDrafts[flightId][hKey];
                  } else {
                    // Hẹn lại timer để các điểm mới của golfer khác trên cùng hố không bị kẹt nháp
                    this._caddieBatchTimers[timerKey] = setTimeout(() => {
                      this.flushFlightHoleDraft(flightId, holeNum, true);
                    }, CADDIE_HOLE_BATCH_DELAY_MS);
                  }
                  this._savePersistedCaddieDrafts();
                }
                this.showToast("⚠️ Cần nhập lý do tối thiểu 2 ký tự khi Admin chỉnh sửa điểm!");
                if (this.state.view === "caddie") CaddieUI.render(this);
                return false;
              }
              options.auditSource = "admin_correction";
              options.auditReason = cleanReason;
              const liveDraftAfterPrompt = this.state.caddiePendingDrafts?.[flightId]?.[hKey];
              if (liveDraftAfterPrompt && Object.keys(liveDraftAfterPrompt).length > 0) {
                copyPatch = { ...copyPatch, ...liveDraftAfterPrompt };
              }
            }
          }
        }

        if (slugAtFlush && (DataService.tournamentSlug || this.state.currentSlug || "") !== slugAtFlush) {
          return false;
        }
        this._savingHoleKeys.add(timerKey);
        markedSaving = true;
        this.handleConnectionUpdate(this.state.connection);
        const res = await DataService.setFlightHoleScores(flightId, Number(holeNum), copyPatch, options);
        const stillSameSlug =
          !slugAtFlush || (this.state.currentSlug || DataService.tournamentSlug || "") === slugAtFlush;
        if (!stillSameSlug) {
          return true;
        }

        // Chỉ xóa khỏi nháp các golfer chưa bị Caddie bấm đổi tiếp trong lúc đang chờ mạng!
        const liveDraft = this.state.caddiePendingDrafts?.[flightId]?.[hKey];
        if (liveDraft) {
          Object.keys(copyPatch).forEach((pid) => {
            if (liveDraft[pid] === copyPatch[pid]) {
              delete liveDraft[pid];
            }
          });
          if (Object.keys(liveDraft).length === 0) {
            delete this.state.caddiePendingDrafts[flightId][hKey];
          }
        }
        this._savePersistedCaddieDrafts();
        if (this.state.view === "caddie") CaddieUI.render(this);

        if (res?.queuedOffline) {
          if (!silentToast) {
            this.showToast(`📡 Đã lưu tạm Hố ${holeNum} trên máy — tự đồng bộ ngay khi có sóng!`);
          }
        } else if (res?.auditWarning) {
          this.showToast(`⚠️ Điểm Hố ${holeNum} đã lưu nhưng CHƯA ghi được Audit Log — vui lòng báo BTC!`);
        } else if (!silentToast) {
          this.showToast(`✓ Đã lưu điểm Hố ${holeNum}!`);
        }
        return true;
      } catch (err) {
        const norm = log.logError(err, { details: { action: "flushFlightHoleDraft", flightId, holeNum } });
        const isLockedOrDenied =
          isLockOrPermissionError(err) || norm.code === ERROR_CODES.VALIDATION;

        // Nếu không phải lỗi bị khóa bảng điểm / hết quyền -> giữ nguyên nháp để Caddie không bao giờ mất điểm đã bấm!
        if (isLockedOrDenied) {
          if (this.state.caddiePendingDrafts?.[flightId]) {
            delete this.state.caddiePendingDrafts[flightId][hKey];
            this._savePersistedCaddieDrafts();
          }
          this.showToast(
            norm.code === ERROR_CODES.VALIDATION
              ? "⚠️ Cần nhập lý do chỉnh sửa điểm (tối thiểu 2 ký tự)!"
              : norm.code === ERROR_CODES.RESULT_OFFICIAL_LOCKED
                ? "🏆 Kết quả đã chốt CHÍNH THỨC — không thể sửa điểm!"
                : norm.code === ERROR_CODES.TOURNAMENT_ARCHIVED
                  ? "📦 Giải đấu đã đóng (ARCHIVED) — chỉ đọc!"
                  : "🔒 Bảng điểm đã khóa hoặc hết quyền ghi điểm!"
          );
        } else {
          this._savePersistedCaddieDrafts();
          this.showToast(`Chưa gửi được Hố ${holeNum} — điểm nháp vẫn được giữ an toàn trên máy!`);
        }
        if (this.state.view === "caddie") CaddieUI.render(this);
        return false;
      } finally {
        this._inflightHoleFlushes.delete(timerKey);
        if (markedSaving) {
          this._savingHoleKeys.delete(timerKey);
          this.handleConnectionUpdate(this.state.connection);
        }
      }
    })();

    this._inflightHoleFlushes.set(timerKey, runPromise);
    const ok = await runPromise;

    // Nếu trong lúc đang gửi, Caddie bấm sửa thêm golfer khác mà timer bị hủy/chưa chạy -> tự đẩy tiếp ngay!
    const leftover = this.state.caddiePendingDrafts?.[flightId]?.[hKey];
    if (
      ok &&
      leftover &&
      Object.keys(leftover).length > 0 &&
      !flushOpts?.skipInteractivePrompts &&
      !this._caddieBatchTimers[timerKey] &&
      !this._inflightHoleFlushes.has(timerKey)
    ) {
      return this.flushFlightHoleDraft(flightId, holeNum, silentToast, flushOpts);
    }

    return ok;
  },

  _hasPendingOrInflightCaddieDrafts() {
    const hasPending = Object.values(this.state.caddiePendingDrafts || {}).some(
      (holesObj) => holesObj && Object.keys(holesObj).length > 0
    );
    const hasInflight = Boolean(this._inflightHoleFlushes && this._inflightHoleFlushes.size > 0);
    return hasPending || hasInflight;
  },

  flushAllPendingCaddieDrafts({ timeoutMs = 0, skipInteractivePrompts = false } = {}) {
    const entries = [];
    Object.keys(this.state.caddiePendingDrafts || {}).forEach((flightId) => {
      const holesObj = this.state.caddiePendingDrafts[flightId] || {};
      Object.keys(holesObj).forEach((hKey) => {
        entries.push([flightId, Number(hKey)]);
      });
    });
    const inflightList =
      this._inflightHoleFlushes && this._inflightHoleFlushes.size > 0
        ? Array.from(this._inflightHoleFlushes.values())
        : [];
    if (entries.length === 0 && inflightList.length === 0) return Promise.resolve([]);

    // Chạy tuần tự để tránh mở chồng 2 hộp thoại lý do Admin khi có nhiều hố nháp cùng lúc
    const seqPromise = (async () => {
      const results = [];
      for (let i = 0; i < entries.length; i++) {
        const [flightId, hNum] = entries[i];
        results.push(await this.flushFlightHoleDraft(flightId, hNum, true, { skipInteractivePrompts }));
      }
      if (inflightList.length > 0) {
        await Promise.allSettled(inflightList);
      }
      return results;
    })();

    const boundedMs = Number(timeoutMs) || 0;
    if (boundedMs <= 0) return seqPromise;

    let timer = null;
    return Promise.race([
      seqPromise.catch(() => []),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve("timeout"), boundedMs);
      })
    ]).finally(() => {
      if (timer) clearTimeout(timer);
    });
  },

  async commitFlightHoleAndAdvance(flightId, holeNum, opts = {}) {
    const commitKey = `${flightId}_${String(holeNum)}`;
    if (!this._committingHoleKeys) this._committingHoleKeys = new Set();
    if (this._committingHoleKeys.has(commitKey)) return;

    this._committingHoleKeys.add(commitKey);
    try {
      const pending = this.getPendingFlightHoleDraft(flightId, holeNum);
      const hadPending = Boolean(pending && Object.keys(pending).length > 0);
      if (hadPending || this._inflightHoleFlushes?.has(commitKey)) {
        const ok = await this.flushFlightHoleDraft(flightId, holeNum, false);
        if (!ok) return;
      }
      delete this.state.caddieSoftUnlockedHoles[this._getCaddieSoftLockKey(flightId, holeNum)];

      // Cảnh báo không chặn nếu có hố đứng TRƯỚC hố vừa chốt còn thiếu điểm (4.2)
      const freshFlight = this._getActiveCaddieEntityEval();
      if (freshFlight && freshFlight.id === flightId && canUseDomBottomSheet()) {
        const missingItems = findMissingHolesBefore(
          freshFlight,
          Number(holeNum),
          this.state.caddiePendingDrafts?.[flightId] || null
        );
        if (missingItems.length > 0) {
          showMissingHolesBanner({
            missingItems,
            flight: freshFlight,
            onJumpToHole: (missingHole, firstPlayerId) => {
              this.jumpToCaddieHole(missingHole, false, { playerId: firstPlayerId });
            }
          });
        } else {
          hideMissingHolesBanner();
        }
      }

      const isStrokeV2 =
        this.state.evaluation?.mode === "stroke" &&
        typeof CaddieUI.isV2 === "function" &&
        CaddieUI.isV2();

      if (isStrokeV2 && freshFlight && freshFlight.id === flightId) {
        const order = freshFlight.stats?.order || [];
        const curIdx = order.indexOf(Number(holeNum));
        const nextOrderHole = curIdx >= 0 && curIdx < order.length - 1 ? order[curIdx + 1] : null;
        if (opts.advanceOrderNext && nextOrderHole !== null) {
          this.jumpToCaddieHole(nextOrderHole, true);
        } else if (freshFlight.stats?.nextHole) {
          this.jumpToCaddieHole(freshFlight.stats.nextHole, true);
        } else if (this.state.view === "caddie") {
          CaddieUI.render(this);
        }
      } else {
        if (this.state.view === "caddie") CaddieUI.render(this);
        this.scrollToNextHole(false);
      }
    } finally {
      this._committingHoleKeys.delete(commitKey);
    }
  },

  async confirmClearMatchHole(holeNumber) {
    if (!this.state.activeCaddieMatchId || !this.state.tournament) return;
    const matchId = this.state.activeCaddieMatchId;
    const hNum = Number(holeNumber);
    const match = this.state.tournament.matches.find((m) => m.id === matchId);
    const evalMatch = this.state.evaluation?.evaluatedMatches?.find((m) => m.id === matchId);
    if (match && evalMatch) {
      const lockState = MatchPlayEngine.getMatchLockState(
        match,
        evalMatch.stats,
        this.state.tournament.settings,
        DataService.nowServer()
      );
      if (lockState.isLocked) {
        this.showToast(`🔒 ${lockState.label}!`);
        CaddieUI.render(this);
        return;
      }
    }
    if (this.isCaddieHoleSoftLocked(matchId, hNum)) {
      this.showToast(`🔒 Hố ${hNum} đang khóa chống chạm nhầm — bấm "Mở sửa" để xóa điểm!`);
      CaddieUI.render(this);
      return;
    }

    if (canUseDomBottomSheet()) {
      const ok = await showCaddieConfirmSheet({
        title: `Xóa kết quả Hố ${hNum}?`,
        message: `Bạn chắc chắn muốn xóa kết quả Đối kháng đã nhập của Hố ${hNum}?`,
        confirmText: `Đúng, xóa Hố ${hNum}`,
        cancelText: "Giữ lại",
        tone: "rose"
      });
      if (!ok) return;
    }

    return this.scoreHole(hNum, "");
  },

  async scoreHole(holeNumber, result, internalOpts = {}) {
    if (!this.state.activeCaddieMatchId || !this.state.tournament) return;
    const matchId = this.state.activeCaddieMatchId;
    const slugAtCall = this.state.currentSlug;
    const inflightKey = `mch_${matchId}_${holeNumber}`;
    if (!this._pendingMatchHoleRescore) this._pendingMatchHoleRescore = {};

    const match = this.state.tournament.matches.find((m) => m.id === matchId);
    const evalMatch = this.state.evaluation?.evaluatedMatches?.find((m) => m.id === matchId);
    if (match && evalMatch) {
      const lockState = MatchPlayEngine.getMatchLockState(
        match,
        evalMatch.stats,
        this.state.tournament.settings,
        DataService.nowServer()
      );
      if (lockState.isLocked) {
        this.showToast(`🔒 ${lockState.label}!`);
        CaddieUI.render(this);
        return;
      }
    }
    if (!internalOpts.bypassSoftLock && this.isCaddieHoleSoftLocked(matchId, holeNumber)) {
      this.showToast(`🔒 Hố ${holeNumber} đang khóa chống chạm nhầm — bấm "Mở sửa" để đổi kết quả!`);
      CaddieUI.render(this);
      return;
    }

    if (this._savingHoleKeys.has(inflightKey)) {
      this._pendingMatchHoleRescore[inflightKey] = { matchId, slug: slugAtCall, holeNumber, result };
      this.showToast(`⏳ Đang lưu Hố ${holeNumber} — thao tác mới nhất sẽ tự động cập nhật ngay sau đó!`);
      return;
    }

    if (navigator.vibrate) navigator.vibrate(20);

    const upper = String(result || "").trim().toUpperCase();
    const isSettingScore = ["A", "TIGER", "B", "LION", "AS", "TIED"].includes(upper);
    const matchDay = normalizeMatchDay(match?.day);
    const holeRange = MatchPlayEngine.getHoleRange(matchDay, this.state.tournament.settings, match);
    const existingHoles = MatchPlayEngine.normalizeHoles(match?.holes, matchDay, this.state.tournament.settings, match);
    const existingKeys = Object.keys(existingHoles);

    const options = { day: matchDay };
    if (match && !match.startHoleExplicit) {
      if (isSettingScore && existingKeys.length === 0 && match.startHole === holeRange.min) {
        options.autoStartHole = holeNumber;
      } else if (!isSettingScore && existingKeys.length === 1 && existingKeys[0] === String(holeNumber)) {
        options.resetAutoStartHole = true;
      }
    }

    if (this.state.adminUnlocked && match) {
      const oldVal = existingHoles[String(holeNumber)] ?? null;
      const nextNorm =
        upper === "A" || upper === "TIGER"
          ? "TIGER"
          : upper === "B" || upper === "LION"
            ? "LION"
            : upper === "AS" || upper === "TIED"
              ? "TIED"
              : null;
      if (oldVal !== null && oldVal !== nextNorm) {
        if (!this._promptingMatchHoleKeys) this._promptingMatchHoleKeys = new Set();
        if (this._promptingMatchHoleKeys.size > 0 || this.state.confirmDialogOpen) return;
        this._promptingMatchHoleKeys.add(inflightKey);
        let reasonInput = null;
        try {
          reasonInput = await promptAction(this, {
            title: "Lý do chỉnh sửa điểm",
            message: `Nhập lý do Admin chỉnh sửa điểm Hố ${holeNumber} (bắt buộc cho Audit Log):`,
            placeholder: "Ví dụ: Đối chiếu thẻ giấy, sửa bấm nhầm...",
            confirmText: "Lưu thay đổi",
            tone: "amber",
            icon: "📝"
          });
        } finally {
          this._promptingMatchHoleKeys.delete(inflightKey);
        }
        if (this.state.currentSlug !== slugAtCall || this.state.activeCaddieMatchId !== matchId) return;
        const cleanReason = String(reasonInput == null ? "" : reasonInput).trim();
        if (cleanReason.length < 2) {
          this.showToast("⚠️ Cần nhập lý do tối thiểu 2 ký tự khi Admin chỉnh sửa điểm!");
          return;
        }
        options.auditSource = "admin_correction";
        options.auditReason = cleanReason;
      }
    }

    this._savingHoleKeys.add(inflightKey);
    this.handleConnectionUpdate(this.state.connection);
    let failedHard = false;

    try {
      const res = await DataService.setHoleResult(matchId, holeNumber, result, options);
      // Sau khi lưu xong kết quả Đối kháng -> tự động khóa mềm lại (trừ khi vừa có cú bấm đổi mới đang xếp hàng)
      if (!this._pendingMatchHoleRescore?.[inflightKey]) {
        delete this.state.caddieSoftUnlockedHoles[this._getCaddieSoftLockKey(matchId, holeNumber)];
      }
      if (this.state.view === "caddie") {
        try {
          CaddieUI.render(this);
        } catch (_) {}
      }
      if (res?.queuedOffline) {
        this.showToast(`📡 Đã lưu tạm Hố ${holeNumber} trên máy — tự đồng bộ khi có sóng!`);
        return;
      }
      if (res?.auditWarning) {
        this.showToast(`⚠️ Điểm Hố ${holeNumber} đã lưu nhưng CHƯA ghi được Audit Log — vui lòng báo BTC!`);
        return;
      }
      const sA = this.state.tournament.settings.teamAName || "Đội A";
      const sB = this.state.tournament.settings.teamBName || "Đội B";
      if (upper === "A" || upper === "TIGER") this.showToast(`Đã lưu Hố ${holeNumber}: ${sA} thắng`);
      else if (upper === "B" || upper === "LION") this.showToast(`Đã lưu Hố ${holeNumber}: ${sB} thắng`);
      else if (upper === "AS" || upper === "TIED") this.showToast(`Đã lưu Hố ${holeNumber}: HÒA (TIED)`);
      else this.showToast(`Đã xóa điểm Hố ${holeNumber}`);
    } catch (err) {
      const norm = log.logError(err, { details: { action: "scoreHole", matchId, holeNumber } });
      if (isLockOrPermissionError(err) || norm.code === ERROR_CODES.VALIDATION) {
        failedHard = true;
        this.showToast(
          norm.code === ERROR_CODES.VALIDATION
            ? "⚠️ Cần nhập lý do chỉnh sửa điểm (tối thiểu 2 ký tự)!"
            : norm.code === ERROR_CODES.RESULT_OFFICIAL_LOCKED
              ? "🏆 Kết quả đã chốt CHÍNH THỨC — không thể sửa điểm!"
              : norm.code === ERROR_CODES.TOURNAMENT_ARCHIVED
                ? "📦 Giải đấu đã đóng (ARCHIVED) — chỉ đọc!"
                : `🔒 Không thể lưu Hố ${holeNumber}: bảng điểm đã khóa hoặc hết quyền ghi!`
        );
      } else {
        this.showToast(`Không thể lưu Hố ${holeNumber} — ${formatErrorForCaddie(err)}`);
      }
    } finally {
      this._savingHoleKeys.delete(inflightKey);
      this.handleConnectionUpdate(this.state.connection);
      const queuedRescore = this._pendingMatchHoleRescore?.[inflightKey];
      if (queuedRescore) {
        delete this._pendingMatchHoleRescore[inflightKey];
        if (
          !failedHard &&
          this.state.view === "caddie" &&
          this.state.activeCaddieMatchId === queuedRescore.matchId &&
          this.state.currentSlug === queuedRescore.slug
        ) {
          await this.scoreHole(queuedRescore.holeNumber, queuedRescore.result, {
            bypassSoftLock: true
          });
        }
      }
    }
  },

  clearCaddieLockTimer() {
    if (this._caddieLockTimer) {
      clearInterval(this._caddieLockTimer);
      this._caddieLockTimer = null;
    }
  },

  syncCaddieCountdownTimer(entity, stats, settings) {
    if (this.state.view !== "caddie" || !entity) {
      this.clearCaddieLockTimer();
      return;
    }
    const isStroke = this.state.evaluation?.mode === "stroke";
    const now = DataService.nowServer();
    const lockState = isStroke
      ? StrokePlayEngine.getFlightLockState(entity, stats, settings, now)
      : MatchPlayEngine.getMatchLockState(entity, stats, settings, now);
    if (lockState.reason !== "grace_period") {
      this.clearCaddieLockTimer();
      return;
    }
    // Giữ nguyên bộ đếm đang chạy để không bị giật nhịp 1 giây mỗi khi gõ điểm
    if (this._caddieLockTimer) return;

    this._caddieLockTimer = setInterval(() => {
      if (this.state.view !== "caddie") {
        this.clearCaddieLockTimer();
        return;
      }
      const liveEntity = this._getActiveCaddieEntityEval();
      if (!liveEntity || !this.state.tournament) {
        this.clearCaddieLockTimer();
        return;
      }
      const tickNow = DataService.nowServer();
      const curLock =
        this.state.evaluation?.mode === "stroke"
          ? StrokePlayEngine.getFlightLockState(liveEntity, liveEntity.stats, this.state.tournament.settings, tickNow)
          : MatchPlayEngine.getMatchLockState(liveEntity, liveEntity.stats, this.state.tournament.settings, tickNow);
      if (curLock.reason !== "grace_period" || curLock.remainingMs <= 0) {
        this.clearCaddieLockTimer();
        CaddieUI.render(this);
        if (curLock.isLocked) {
          this.showToast("🔒 Đã hết thời gian kiểm tra — Hệ thống đã tự động KHÓA bảng điểm!");
        }
        return;
      }
      const el = document.getElementById("caddie-lock-countdown");
      if (el) {
        const totalSec = Math.max(0, Math.ceil(curLock.remainingMs / 1000));
        el.textContent = `${String(Math.floor(totalSec / 60)).padStart(2, "0")}:${String(totalSec % 60).padStart(2, "0")}`;
      }
    }, 1000);
  },

  async lockEntityFromCaddie(entityId) {
    const slugAtCall = this.state.currentSlug || DataService.tournamentSlug || "";
    const isStroke = isStrokePlayFormat(this.state.tournament?.settings?.formatType);
    const ok = await confirmAction(this, {
      title: "Khóa bảng điểm ngay",
      message: "🔒 Khóa bảng điểm này ngay lập tức? (Sau khi khóa chỉ Admin mới mở lại được.)",
      confirmText: "Khóa ngay",
      tone: "amber",
      icon: "🔒"
    });
    if (!ok) return;
    if (slugAtCall && (this.state.currentSlug || DataService.tournamentSlug || "") !== slugAtCall) return;
    try {
      if (isStroke) await DataService.setFlightLock(entityId, { locked: true, adminUnlockedOverride: false });
      else await DataService.setMatchLock(entityId, { locked: true, adminUnlockedOverride: false });
      this.showToast("🔒 Đã khóa bảng điểm an toàn!");
    } catch (e) {
      log.logError(e, { details: { action: "lockEntityFromCaddie", entityId } });
      this.showToast(formatErrorForCaddie(e));
    }
  },

  async requestAdminUnlockEntity(entityId) {
    if (!this.state.adminUnlocked) {
      this._pendingUnlockEntityId = entityId;
      this.openPinModal("admin");
      return;
    }
    const isStroke = isStrokePlayFormat(this.state.tournament?.settings?.formatType);
    const ok = await this.showConfirmDialog({
      title: "Mở khóa sửa điểm (Admin)",
      message: "Mở khóa quyền Admin để chỉnh sửa lại kết quả của nhóm/trận này?",
      confirmText: "Mở khóa",
      cancelText: "Hủy",
      tone: "amber",
      icon: "🔓"
    });
    if (!ok) return;
    try {
      if (isStroke) await DataService.setFlightLock(entityId, { locked: false, adminUnlockedOverride: true });
      else await DataService.setMatchLock(entityId, { locked: false, adminUnlockedOverride: true });
      this.showToast("🔓 Admin đã mở khóa sửa điểm!");
    } catch (e) {
      log.logError(e, { details: { action: "requestAdminUnlockEntity", entityId } });
      this.showToast("Lỗi mở khóa!");
    }
  },

  async toggleAdminEntityLock(entityId) {
    if (!this.state.evaluation || !this.state.tournament) return;
    const isStroke = this.state.evaluation.mode === "stroke";
    const list = isStroke ? this.state.evaluation.evaluatedFlights : this.state.evaluation.evaluatedMatches;
    const item = list.find((x) => x.id === entityId);
    if (!item) return;
    const now = DataService.nowServer();
    const lockState = isStroke
      ? StrokePlayEngine.getFlightLockState(item, item.stats, this.state.tournament.settings, now)
      : MatchPlayEngine.getMatchLockState(item, item.stats, this.state.tournament.settings, now);
    if (lockState.isLocked) await this.requestAdminUnlockEntity(entityId);
    else await this.lockEntityFromCaddie(entityId);
  }
};
