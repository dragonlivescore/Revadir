/**
 * Modal Scorecard 18 hố, Modal nhập PIN, cập nhật Service Worker & tiện ích giao diện chung.
 */

import { isStrokePlayFormat, isNoLiveScoreFormat } from "../engines/stroke-play-engine.js";
import { DataService } from "../services/data-service.js";
import { LeaderboardUI } from "../ui/leaderboard-ui.js";
import { escapeHtml, hexToRgbaSafe } from "../utils/dom.js";
import { loadAdminUI, setElText, toggleElHidden } from "./helpers.js";
import { loadAdminActions, loadCaddieModule } from "./lazy-loaders.js";
import { formatErrorForUser, sanitizeCaddieMessage } from "../utils/errors.js";
import { createLogger } from "../utils/logger.js";

const log = createLogger("modals");

export const modalsUtilsMixin = {
  _afterScorecardModalOpened() {
    toggleElHidden("modal-scorecard", false);
    if (typeof document !== "undefined") {
      document.body.style.overflow = "hidden";
      const panel = document.getElementById("sc-modal-panel");
      if (panel) {
        panel.style.transform = "";
        panel.classList.remove("is-dragging");
      }
      const body = document.getElementById("sc-modal-body");
      if (body) body.scrollTop = 0;
    }
    if (!this._scorecardModalPushedHistory && typeof window !== "undefined" && window.history?.pushState) {
      const prevState =
        window.history.state && typeof window.history.state === "object" ? window.history.state : {};
      window.history.pushState({ ...prevState, __dglScorecardModal: true }, "", window.location.href);
      this._scorecardModalPushedHistory = true;
    }
  },

  openScorecardModal(matchId) {
    const target = this.state.tournament?.matches?.find((m) => m.id === matchId);
    if (
      target &&
      target.day >= 2 &&
      this.state.tournament.settings.multiDayMatchPlay &&
      !this.state.tournament.settings.showDay2Public &&
      !this.state.adminUnlocked
    ) {
      return;
    }
    const prevOpenId = this.state.openScorecardId;
    this.state.openScorecardType = "match";
    this.state.openScorecardId = matchId;
    if (LeaderboardUI.renderMatchScorecardModal(this, matchId)) {
      this._afterScorecardModalOpened();
    } else {
      const modalEl = typeof document !== "undefined" ? document.getElementById("modal-scorecard") : null;
      const modalVisible = Boolean(modalEl && !modalEl.classList.contains("hidden"));
      if (modalVisible || this._scorecardModalPushedHistory || prevOpenId) {
        this.closeScorecardModal();
      } else {
        this.state.openScorecardType = null;
        this.state.openScorecardId = null;
      }
    }
  },

  openGolferScorecard(golferId) {
    const prevOpenId = this.state.openScorecardId;
    this.state.openScorecardType = "golfer";
    this.state.openScorecardId = golferId;
    if (LeaderboardUI.renderGolferScorecardModal(this, golferId)) {
      this._afterScorecardModalOpened();
    } else {
      const modalEl = typeof document !== "undefined" ? document.getElementById("modal-scorecard") : null;
      const modalVisible = Boolean(modalEl && !modalEl.classList.contains("hidden"));
      if (modalVisible || this._scorecardModalPushedHistory || prevOpenId) {
        this.closeScorecardModal();
      } else {
        this.state.openScorecardType = null;
        this.state.openScorecardId = null;
      }
    }
  },

  closeScorecardModal(options = {}) {
    const modalEl = typeof document !== "undefined" ? document.getElementById("modal-scorecard") : null;
    const wasOpen = Boolean(this.state.openScorecardId || (modalEl && !modalEl.classList.contains("hidden")));
    this.state.openScorecardType = null;
    this.state.openScorecardId = null;
    toggleElHidden("modal-scorecard", true);
    this._resetScorecardSwipe?.();
    if (typeof document !== "undefined") {
      if (wasOpen) {
        document.body.style.overflow = "";
      }
      const panel = document.getElementById("sc-modal-panel");
      if (panel) {
        panel.style.transform = "";
        panel.classList.remove("is-dragging");
      }
    }
    if (!options?.fromPopstate && !options?.skipHistoryBack && this._scorecardModalPushedHistory) {
      this._scorecardModalPushedHistory = false;
      this._scorecardBackPendingCount = (Number(this._scorecardBackPendingCount) || 0) + 1;
      window.history?.back?.();
      if (this._scorecardPopTimer) {
        clearTimeout(this._scorecardPopTimer);
        this._scorecardPopTimer = null;
      }
      this._scorecardPopTimer = setTimeout(() => {
        this._scorecardBackPendingCount = 0;
        this._scorecardPopTimer = null;
      }, 1500);
    } else if (options?.skipHistoryBack && this._scorecardModalPushedHistory) {
      this._scorecardModalPushedHistory = false;
      if (typeof window !== "undefined" && window.history?.replaceState && window.history.state?.__dglScorecardModal) {
        const cleaned = { ...window.history.state };
        delete cleaned.__dglScorecardModal;
        window.history.replaceState(cleaned, "", window.location.href);
      }
    } else if (options?.fromPopstate) {
      this._scorecardModalPushedHistory = false;
    }
  },

  _bindScorecardModalSwipe() {
    if (typeof document === "undefined" || this._scorecardSwipeBound) return;
    const header = document.getElementById("sc-modal-header");
    if (!header) return;
    this._scorecardSwipeBound = true;

    let startY = 0;
    let startTime = 0;
    let currentDeltaY = 0;
    let tracking = false;

    const resetDrag = () => {
      tracking = false;
      currentDeltaY = 0;
      const panel = document.getElementById("sc-modal-panel");
      if (panel) {
        panel.classList.remove("is-dragging");
        panel.style.transform = "";
      }
    };
    this._resetScorecardSwipe = resetDrag;

    header.addEventListener(
      "touchstart",
      (e) => {
        if (!e.touches || e.touches.length !== 1) {
          resetDrag();
          return;
        }
        const modalEl = document.getElementById("modal-scorecard");
        if (!modalEl || modalEl.classList.contains("hidden")) {
          return;
        }
        if (e.target && typeof e.target.closest === "function" && e.target.closest("button")) {
          resetDrag();
          return;
        }
        startY = e.touches[0].clientY;
        startTime = Date.now();
        currentDeltaY = 0;
        tracking = true;
        const panel = document.getElementById("sc-modal-panel");
        if (panel) panel.classList.add("is-dragging");
      },
      { passive: true }
    );

    header.addEventListener(
      "touchmove",
      (e) => {
        const modalEl = document.getElementById("modal-scorecard");
        const isVisible = Boolean(modalEl && !modalEl.classList.contains("hidden"));
        if (!tracking || !e.touches || e.touches.length !== 1 || !isVisible) {
          if (tracking && (!e.touches || e.touches.length !== 1 || !isVisible)) {
            resetDrag();
          }
          return;
        }
        const deltaY = e.touches[0].clientY - startY;
        const panel = document.getElementById("sc-modal-panel");
        if (deltaY > 0) {
          if (e.cancelable) e.preventDefault();
          currentDeltaY = deltaY;
          if (panel) panel.style.transform = `translateY(${deltaY}px)`;
        } else {
          currentDeltaY = 0;
          if (panel) panel.style.transform = "";
        }
      },
      { passive: false }
    );

    const onTouchEnd = (e) => {
      if (!tracking) return;
      const elapsed = Date.now() - startTime;
      const shouldClose =
        e.type === "touchend" && (currentDeltaY >= 70 || (currentDeltaY >= 40 && elapsed <= 250));
      resetDrag();
      if (shouldClose) {
        this.closeScorecardModal();
      }
    };

    header.addEventListener("touchend", onTouchEnd, { passive: true });
    header.addEventListener("touchcancel", onTouchEnd, { passive: true });
  },

  openPinModal(target) {
    if (target === "caddie" && isNoLiveScoreFormat(this.state.tournament?.settings?.formatType)) {
      this.showToast("Thể thức Peoria không dùng Caddie Live Score — vui lòng vào Admin → Nhập Điểm Tay.");
      return;
    }
    if (target === "admin" && this.state.adminUnlocked) {
      this.navigate("admin");
      return;
    }

    this.state.pinModalTarget = target;
    const modal = document.getElementById("modal-pin");
    const input = document.getElementById("pin-modal-input");
    const errEl = document.getElementById("pin-modal-error");
    const descEl = document.getElementById("pin-modal-desc");
    if (!modal || !input || !errEl) return;
    const isStroke = isStrokePlayFormat(this.state.tournament?.settings?.formatType);

    errEl.classList.add("hidden");
    input.value = "";
    input.readOnly = false;
    input.classList.remove("opacity-60");
    // Luôn giữ type="text" + .pin-masked-input (-webkit-text-security: disc) để Chrome tuyệt đối không bật popup "Lưu mật khẩu?"
    input.type = "text";
    input.setAttribute("autocomplete", "off");
    input.classList.add("pin-masked-input");
    const submitBtn = document.getElementById("pin-modal-submit-btn");
    if (submitBtn && !this._pinSubmitting) {
      submitBtn.disabled = false;
      submitBtn.classList.remove("opacity-80", "cursor-wait");
      submitBtn.textContent = "Xác Nhận";
    }

    if (target === "admin") {
      loadAdminUI().catch(() => {});
      loadAdminActions(this).catch(() => {});
      setElText("pin-modal-eyebrow", "DRAGON GOLF LINKS • QUẢN TRỊ");
      setElText("pin-modal-title", "Đăng Nhập Admin");
      if (descEl) descEl.innerHTML = "Nhập <strong>Mã PIN Quản Trị</strong> dành riêng cho Ban Tổ Chức.";
      input.placeholder = "Nhập PIN Admin...";
      input.classList.remove("uppercase");
    } else {
      loadCaddieModule(this).catch(() => {});
      setElText("pin-modal-eyebrow", "DRAGON GOLF LINKS • LIVE SCORE");
      setElText("pin-modal-title", "Caddie Nhập Điểm");
      if (descEl) {
        const isSingleMode = isStroke && this.state.tournament?.settings?.caddieScoringMode === "single_player";
        descEl.innerHTML = isSingleMode
          ? "Nhập <strong>Mã PIN của Nhóm (Flight)</strong>, sau đó chọn <strong>1–2 Golfer</strong> bạn phụ trách để nhập điểm riêng."
          : isStroke
            ? "Nhập <strong>Mã PIN của Nhóm (Flight)</strong> để mở thẻ nhập điểm cho cả nhóm 1–4 Golfer."
            : "Nhập <strong>Mã PIN của Trận đấu</strong> do Ban Tổ Chức phát trước giờ xuất phát.";
      }
      input.placeholder = isStroke ? "Nhập mã PIN Flight..." : "Nhập mã PIN trận...";
      input.classList.add("uppercase");
    }

    modal.classList.remove("hidden");
    setTimeout(() => input.focus(), 60);
  },

  closePinModal() {
    const inputEl = document.getElementById("pin-modal-input");
    if (inputEl) inputEl.value = "";
    toggleElHidden("modal-pin", true);
    this._pendingUnlockEntityId = null;
    this._openEngineModalAfterPin = false;
    this._pendingOpenScoreEntryFlightId = null;
  },

  async submitPinModal(event) {
    if (event && typeof event.preventDefault === "function") {
      event.preventDefault();
    }
    if (!this.state.tournament) return;
    if (this._pinSubmitting) return;

    const inputEl = document.getElementById("pin-modal-input");
    const errEl = document.getElementById("pin-modal-error");
    const submitBtn =
      document.getElementById("pin-modal-submit-btn") ||
      document.querySelector("#modal-pin button[type='submit']");
    if (!inputEl || !errEl) return;
    const rawPin = inputEl.value.trim();

    if (!rawPin) {
      errEl.textContent = "Vui lòng nhập mã PIN!";
      errEl.classList.remove("hidden");
      inputEl.focus();
      return;
    }

    const targetRole = this.state.pinModalTarget === "admin" ? "admin" : "caddie";
    if (targetRole === "caddie" && isNoLiveScoreFormat(this.state.tournament?.settings?.formatType)) {
      this.closePinModal();
      this.showToast("Thể thức Peoria không dùng Caddie Live Score — vui lòng vào Admin → Nhập Điểm Tay.");
      return;
    }
    this._pinSubmitting = true;
    errEl.classList.add("hidden");
    inputEl.readOnly = true;
    inputEl.classList.add("opacity-60");

    const origBtnHtml = submitBtn ? submitBtn.innerHTML : "Xác Nhận";
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.classList.add("opacity-80", "cursor-wait");
      submitBtn.innerHTML = `<svg class="w-4 h-4 animate-spin shrink-0" viewBox="0 0 24 24" fill="none"><circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle><path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v4a4 4 0 00-4 4H4z"></path></svg><span>Đang xác thực…</span>`;
    }

    try {
      const res = await DataService.verifyTournamentPin(rawPin, targetRole);
      if (!res || !res.ok) {
        const rawErrMsg = res?.error || "Mã PIN không hợp lệ!";
        errEl.textContent =
          targetRole === "caddie"
            ? sanitizeCaddieMessage(rawErrMsg, "Mã PIN không hợp lệ. Vui lòng kiểm tra lại phiếu mã từ BTC.")
            : rawErrMsg;
        errEl.classList.remove("hidden");
        inputEl.readOnly = false;
        inputEl.select();
        return;
      }

      if (targetRole === "admin") {
        const pendingUnlockId = this._pendingUnlockEntityId;
        const openEngineAfter = this._openEngineModalAfterPin;
        const pendingScoreEntryFid = this._pendingOpenScoreEntryFlightId;
        this.state.adminUnlocked = true;
        DataService.setClientContext({ adminUnlocked: true });
        this.closePinModal();
        if (pendingUnlockId) {
          this.requestAdminUnlockEntity(pendingUnlockId);
        } else if (openEngineAfter) {
          await loadAdminActions(this);
          this.openEngineModal();
        } else if (pendingScoreEntryFid) {
          await loadAdminActions(this);
          this.openScoreEntry(pendingScoreEntryFid === "__default__" ? "" : pendingScoreEntryFid);
        } else {
          this.navigate("admin");
        }
        return;
      }

      this.closePinModal();
      await loadCaddieModule(this);
      if (res.entityType === "flight") {
        this.enterCaddieFlight(res.entityId);
      } else if (res.entityType === "match") {
        this.enterCaddieMatch(res.entityId);
      }
    } catch (err) {
      log.logError(err, { details: { action: "submitPinModal", targetRole } });
      errEl.textContent = formatErrorForUser(err, {
        audience: targetRole === "caddie" ? "caddie" : "admin"
      });
      errEl.classList.remove("hidden");
    } finally {
      this._pinSubmitting = false;
      inputEl.readOnly = false;
      inputEl.classList.remove("opacity-60");
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.classList.remove("opacity-80", "cursor-wait");
        submitBtn.innerHTML = origBtnHtml;
      }
    }
  },

  // ==========================================================================
  // 9. TIỆN ÍCH CHUNG & CẬP NHẬT SERVICE WORKER
  // ==========================================================================
  _registerServiceWorker() {
    if (!("serviceWorker" in navigator)) return;

    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (this._swReloadingOnUpdate) {
        window.location.reload();
      }
    });

    navigator.serviceWorker
      .register("/sw.js")
      .then((reg) => {
        if (reg.waiting && navigator.serviceWorker.controller) {
          this._promptServiceWorkerUpdate(reg.waiting);
        }

        reg.addEventListener("updatefound", () => {
          const installing = reg.installing;
          if (!installing) return;
          installing.addEventListener("statechange", () => {
            if (installing.state === "installed" && navigator.serviceWorker.controller) {
              this._promptServiceWorkerUpdate(reg.waiting || installing);
            }
          });
        });
      })
      .catch((err) => {
        log.debug("SW registration skipped", { details: { message: err?.message || "" } });
      });
  },

  _promptServiceWorkerUpdate(worker) {
    if (!worker) return;
    this._swWaitingWorker = worker;
    if (this.state.tvMode) {
      toggleElHidden("sw-update-banner", true);
      return;
    }
    const btn = document.getElementById("btn-sw-apply-update");
    if (btn) {
      btn.disabled = false;
      btn.textContent = "Bấm để cập nhật";
    }
    toggleElHidden("sw-update-banner", false);
  },

  dismissServiceWorkerUpdate() {
    toggleElHidden("sw-update-banner", true);
  },

  async applyServiceWorkerUpdate() {
    const btn = document.getElementById("btn-sw-apply-update");
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Đang đồng bộ & cập nhật…";
    }

    // Luôn đẩy hết điểm nháp & hàng đợi offline đang chờ trên máy Caddie trước khi reload lên bản mới (tối đa 2.5s)
    const flushPending = async () => {
      if (this.state.view === "caddie" && typeof this.flushAllPendingCaddieDrafts === "function") {
        await Promise.resolve(this.flushAllPendingCaddieDrafts()).catch(() => {});
      }
      if (typeof DataService.flushOfflineQueue === "function") {
        await Promise.resolve(DataService.flushOfflineQueue()).catch(() => {});
      }
    };

    try {
      let timer = null;
      await Promise.race([
        flushPending(),
        new Promise((resolve) => {
          timer = setTimeout(resolve, 2500);
        })
      ]).finally(() => {
        if (timer) clearTimeout(timer);
      });
    } catch (e) {}

    // Nếu localStorage đầy và vẫn còn thao tác nằm trong RAM chưa gửi lên Server -> chặn reload để không mất điểm!
    const hasRamOnlyQueue =
      typeof DataService.isOfflineQueueStorageDirty === "function" &&
      DataService.isOfflineQueueStorageDirty() &&
      typeof DataService.getOfflineQueueCount === "function" &&
      DataService.getOfflineQueueCount() > 0;
    if (hasRamOnlyQueue) {
      if (btn) {
        btn.disabled = false;
        btn.textContent = "Cập nhật ngay";
      }
      this.showToast(
        "⚠️ Bộ nhớ đầy và còn điểm chưa đồng bộ — vui lòng giữ màn hình tới khi có sóng để tránh mất điểm!"
      );
      return false;
    }

    this._swReloadingOnUpdate = true;
    if (this._swWaitingWorker) {
      this._swWaitingWorker.postMessage({ type: "SKIP_WAITING" });
      // Fallback an toàn nếu controllerchange không bắn trong 2.5s
      setTimeout(() => {
        if (this._swReloadingOnUpdate) {
          window.location.reload();
        }
      }, 2500);
    } else {
      window.location.reload();
    }
    return true;
  },

  showConfirmDialog({
    title = "Xác nhận thao tác",
    message = "",
    details = [],
    confirmText = "Xác nhận",
    cancelText = "Hủy",
    tone = "emerald",
    icon = "",
    inputConfig = null
  } = {}) {
    const isPrompt = Boolean(inputConfig);
    const modal = document.getElementById("modal-app-confirm");
    if (!modal) {
      const fullText = [message, ...(Array.isArray(details) ? details : [])].filter(Boolean).join("\n");
      if (isPrompt) {
        return Promise.resolve(
          typeof window !== "undefined" && typeof window.prompt === "function"
            ? window.prompt(fullText, inputConfig.defaultValue ?? "")
            : null
        );
      }
      return Promise.resolve(
        typeof window !== "undefined" && typeof window.confirm === "function" ? window.confirm(fullText) : true
      );
    }

    if (typeof this._confirmDialogResolver === "function") {
      const prevResolve = this._confirmDialogResolver;
      const prevMode = this._confirmDialogMode;
      this._confirmDialogResolver = null;
      this._confirmDialogMode = "confirm";
      prevResolve(prevMode === "prompt" ? null : false);
    }

    const headerEl = document.getElementById("confirm-dialog-header");
    const iconEl = document.getElementById("confirm-dialog-icon");
    const titleEl = document.getElementById("confirm-dialog-title");
    const msgEl = document.getElementById("confirm-dialog-message");
    const detailsEl = document.getElementById("confirm-dialog-details");
    const inputWrap = document.getElementById("confirm-dialog-input-wrap");
    const inputEl = document.getElementById("confirm-dialog-input");
    const textareaEl = document.getElementById("confirm-dialog-textarea");
    const cancelBtn = document.getElementById("confirm-dialog-cancel");
    const okBtn = document.getElementById("confirm-dialog-ok");

    const toneStyles = {
      emerald: {
        header: "bg-gradient-to-r from-[#051814] to-[#0b3b2e] text-white",
        okBtn: "bg-emerald-600 hover:bg-emerald-700 text-white",
        defaultIcon: "✓"
      },
      amber: {
        header: "bg-gradient-to-r from-amber-700 to-amber-600 text-white",
        okBtn: "bg-amber-600 hover:bg-amber-700 text-white",
        defaultIcon: "⚠️"
      },
      rose: {
        header: "bg-gradient-to-r from-rose-800 to-rose-700 text-white",
        okBtn: "bg-rose-600 hover:bg-rose-700 text-white",
        defaultIcon: "🚫"
      }
    };
    const cfg = toneStyles[tone] || toneStyles.emerald;

    if (headerEl) headerEl.className = `px-5 py-3.5 ${cfg.header} flex items-center justify-between gap-3`;
    if (iconEl) iconEl.textContent = icon || cfg.defaultIcon;
    if (titleEl) titleEl.textContent = String(title || "Xác nhận thao tác");
    if (msgEl) msgEl.textContent = String(message || "");

    const cleanDetails = Array.isArray(details) ? details.map((d) => String(d || "").trim()).filter(Boolean) : [];
    if (detailsEl) {
      if (cleanDetails.length > 0) {
        detailsEl.innerHTML = cleanDetails.map((line) => `<li>• ${escapeHtml(line)}</li>`).join("");
        detailsEl.classList.remove("hidden");
      } else {
        detailsEl.innerHTML = "";
        detailsEl.classList.add("hidden");
      }
    }

    const useMulti = Boolean(isPrompt && inputConfig.multiline && textareaEl);
    const activeField = useMulti ? textareaEl : inputEl;
    this._confirmDialogMode = isPrompt ? "prompt" : "confirm";
    this._confirmDialogMultiline = useMulti;
    if (inputWrap && activeField) {
      if (isPrompt) {
        activeField.value = inputConfig.defaultValue != null ? String(inputConfig.defaultValue) : "";
        activeField.placeholder = String(inputConfig.placeholder || "");
        activeField.readOnly = Boolean(inputConfig.readOnly);
        inputEl?.classList.toggle("hidden", useMulti);
        textareaEl?.classList.toggle("hidden", !useMulti);
        inputWrap.classList.remove("hidden");
      } else {
        if (inputEl) {
          inputEl.value = "";
          inputEl.readOnly = false;
        }
        if (textareaEl) {
          textareaEl.value = "";
          textareaEl.readOnly = false;
          textareaEl.classList.add("hidden");
        }
        inputWrap.classList.add("hidden");
      }
    }

    if (cancelBtn) {
      cancelBtn.textContent = String(cancelText || "Hủy");
      cancelBtn.classList.toggle("hidden", cancelText === null);
    }
    if (okBtn) {
      okBtn.textContent = String(confirmText || "Xác nhận");
      okBtn.className = `px-4 py-2 rounded-xl ${cfg.okBtn} text-xs sm:text-sm font-extrabold shadow-sm transition active:scale-95`;
    }

    this._confirmDialogPrevFocus = typeof document !== "undefined" ? document.activeElement : null;
    this.state.confirmDialogOpen = true;
    modal.classList.remove("hidden");
    setTimeout(() => {
      if (!this.state.confirmDialogOpen) return;
      try {
        if (isPrompt && activeField) {
          activeField.focus();
          if (inputConfig.selectAll || inputConfig.readOnly || inputConfig.defaultValue) {
            activeField.select?.();
          }
        } else {
          okBtn?.focus();
        }
      } catch (_) {}
    }, 30);

    return new Promise((resolve) => {
      this._confirmDialogResolver = resolve;
    });
  },

  showPromptDialog(opts = {}) {
    const { defaultValue = "", placeholder = "", readOnly = false, selectAll = false, multiline = false, ...rest } = opts;
    return this.showConfirmDialog({
      title: "Nhập thông tin",
      icon: "✏️",
      ...rest,
      inputConfig: { defaultValue, placeholder, readOnly, selectAll, multiline }
    });
  },

  showAlertDialog(opts = {}) {
    return this.showConfirmDialog({
      title: "Cảnh báo",
      confirmText: "Đã hiểu",
      tone: "amber",
      icon: "⚠️",
      ...opts,
      cancelText: null
    });
  },

  resolveConfirmDialog(accepted) {
    const modal = document.getElementById("modal-app-confirm");
    if (modal) modal.classList.add("hidden");
    const isPrompt = this._confirmDialogMode === "prompt";
    const fieldId = this._confirmDialogMultiline ? "confirm-dialog-textarea" : "confirm-dialog-input";
    const inputWrap = typeof document !== "undefined" ? document.getElementById("confirm-dialog-input-wrap") : null;
    const inputEl = typeof document !== "undefined" ? document.getElementById("confirm-dialog-input") : null;
    const textareaEl = typeof document !== "undefined" ? document.getElementById("confirm-dialog-textarea") : null;
    const activeField = fieldId === "confirm-dialog-textarea" ? textareaEl : inputEl;
    const inputVal = activeField ? String(activeField.value) : "";
    if (inputWrap) inputWrap.classList.add("hidden");
    [inputEl, textareaEl].forEach((el) => {
      if (el) {
        el.value = "";
        el.readOnly = false;
      }
    });
    textareaEl?.classList.add("hidden");
    inputEl?.classList.remove("hidden");
    this._confirmDialogMode = "confirm";
    this._confirmDialogMultiline = false;
    this.state.confirmDialogOpen = false;
    const prevFocus = this._confirmDialogPrevFocus;
    this._confirmDialogPrevFocus = null;
    const resolver = this._confirmDialogResolver;
    this._confirmDialogResolver = null;
    if (typeof resolver === "function") {
      resolver(isPrompt ? (accepted ? inputVal : null) : Boolean(accepted));
    }
    if (prevFocus && typeof prevFocus.focus === "function" && prevFocus.isConnected !== false) {
      setTimeout(() => {
        if (!this.state.confirmDialogOpen) {
          try {
            prevFocus.focus({ preventScroll: true });
          } catch (_) {}
        }
      }, 0);
    }
  },

  showToast(message, opts = {}) {
    if (this.state.tvMode) return;
    const toast = document.getElementById("toast");
    const msgEl = document.getElementById("toast-message");
    const actionBtn = document.getElementById("toast-action");
    if (!toast || !msgEl) return;
    msgEl.textContent = message;

    const hasAction = Boolean(opts && opts.actionLabel && typeof opts.onAction === "function");
    if (actionBtn) {
      if (hasAction) {
        actionBtn.textContent = String(opts.actionLabel);
        actionBtn.classList.remove("hidden");
        actionBtn.onclick = () => {
          clearTimeout(this.toastTimer);
          toast.classList.add("hidden");
          actionBtn.classList.add("hidden");
          actionBtn.onclick = null;
          opts.onAction();
        };
      } else {
        actionBtn.classList.add("hidden");
        actionBtn.onclick = null;
      }
    }

    toast.classList.remove("hidden");
    clearTimeout(this.toastTimer);
    const durationMs = Number(opts?.durationMs) > 0 ? Number(opts.durationMs) : hasAction ? 4200 : 2700;
    this.toastTimer = setTimeout(() => {
      toast.classList.add("hidden");
      if (actionBtn) {
        actionBtn.classList.add("hidden");
        actionBtn.onclick = null;
      }
    }, durationMs);
  },

  hexToRgba(hex, alpha) {
    return hexToRgbaSafe(hex, alpha, "#ea580c");
  }
};
