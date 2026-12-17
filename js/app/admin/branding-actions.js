/**
 * ============================================================================
 * ADMIN BRANDING & CLUB PRESERVATION ACTIONS (P2.1)
 * ============================================================================
 * Tách khỏi `js/main.js` để khối xử lý Logo giải / Logo đội / CLB / Banner Designer
 * nằm gọn trong chunk Admin và chỉ tải khi Admin thao tác.
 */

import {
  DataService,
  MAX_TOURNAMENT_LOGOS,
  sanitizeLogoUrl,
  sanitizeBannerUrl,
  normalizeBannerDisplayMode,
  normalizeBannerMetaPosition,
  normalizeBannerOverlaySize,
  normalizeBannerAspectRatio,
  resolveEffectiveBannerLayout,
  normalizeTournamentLogoUrls,
  sanitizeClubName
} from "../../services/data-service.js";
import {
  extractLogoSettingsFromDraft,
  settingsMatchesLogoPatch,
  buildPendingClubsSnapshotFromPlayers
} from "../branding-helpers.js";

export const adminBrandingActionsMixin = {
  _getLogoDraftByKey(draftKey) {
    if (draftKey === "setupDraft") return this.state.setupDraft;
    if (draftKey === "createTournamentDraft") return this.state.createTournamentDraft;
    return null;
  },

  async _rerenderLogoDraft(draftKey) {
    const { AdminUI } = await import("../../ui/admin-ui.js");
    if (draftKey === "setupDraft") {
      AdminUI.renderTournamentSetupPanel(this);
    } else if (draftKey === "createTournamentDraft") {
      AdminUI.renderCreateTournamentModal(this);
    }
    if (this.state.bannerDesignerDraftKey === draftKey) {
      AdminUI.renderBannerDesignerModal(this);
    }
  },

  _ensureDraftTournamentLogos(draft) {
    if (!draft) return [];
    if (!Array.isArray(draft.tournamentLogoUrls)) {
      const legacy = sanitizeLogoUrl(draft.tournamentLogoUrl);
      draft.tournamentLogoUrls = legacy ? [legacy] : [];
    }
    return draft.tournamentLogoUrls;
  },

  _syncDraftLegacyTournamentLogo(draft) {
    if (!draft) return;
    const clean = normalizeTournamentLogoUrls(draft.tournamentLogoUrls, "");
    draft.tournamentLogoUrl = clean[0] || "";
  },

  async addDraftTournamentLogo(draftKey) {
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
  },

  async removeDraftTournamentLogo(draftKey, idx) {
    const draft = this._getLogoDraftByKey(draftKey);
    if (!draft) return;
    const list = this._ensureDraftTournamentLogos(draft);
    if (idx >= 0 && idx < list.length) {
      list.splice(idx, 1);
      this._syncDraftLegacyTournamentLogo(draft);
      await this._rerenderLogoDraft(draftKey);
    }
  },

  async moveDraftTournamentLogo(draftKey, idx, delta) {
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
  },

  async handleDraftTournamentLogosMultiUpload(draftKey, inputEl) {
    const files = inputEl && inputEl.files ? Array.from(inputEl.files) : [];
    if (files.length === 0) return;
    const draft = this._getLogoDraftByKey(draftKey);
    if (!draft) return;

    try {
      const { AdminUI } = await import("../../ui/admin-ui.js");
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
  },

  async handleDraftLogoFileChange(draftKey, field, inputEl, clubIdx = null) {
    const file = inputEl && inputEl.files ? inputEl.files[0] : null;
    if (!file) return;
    const draft = this._getLogoDraftByKey(draftKey);
    if (!draft) return;

    try {
      const { AdminUI } = await import("../../ui/admin-ui.js");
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
  },

  updateDraftLogoUrl(draftKey, field, value, clubIdx = null, previewId = "") {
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
  },

  async clearDraftLogo(draftKey, field, clubIdx = null) {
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
  },

  async openBannerDesignerModal(draftKey = "setupDraft") {
    const { AdminUI } = await import("../../ui/admin-ui.js");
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
  },

  closeBannerDesignerModal() {
    this.state.bannerDesignerDraftKey = null;
    const modal = document.getElementById("modal-banner-designer");
    if (modal) modal.classList.add("hidden");
    const createModalOpen = !document.getElementById("modal-create-tournament")?.classList.contains("hidden");
    if (!createModalOpen && !this.state.openScorecardId && !this.state.engineModalOpen) {
      document.body.style.overflow = "";
    }
  },

  async saveBannerDesignerAndApply() {
    const draftKey = this.state.bannerDesignerDraftKey;
    this.closeBannerDesignerModal();
    if (draftKey === "setupDraft" && typeof this.saveSetupToCurrentTournament === "function") {
      await this.saveSetupToCurrentTournament();
    }
  },

  async handleDraftBannerFileChange(draftKey, inputEl) {
    const file = inputEl?.files?.[0];
    if (!file) return;
    const draft = this._getLogoDraftByKey(draftKey);
    if (!draft) return;

    try {
      const { AdminUI } = await import("../../ui/admin-ui.js");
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
  },

  async updateDraftBannerUrl(draftKey, value, previewId = "") {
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
        const { AdminUI } = await import("../../ui/admin-ui.js");
        box.innerHTML = AdminUI._renderBannerLivePreviewHTML({ ...draft, __draftKey: draftKey });
      }
      if (clearBtn) clearBtn.classList.toggle("hidden", !safeUrl);
      if (badgeEl) badgeEl.classList.toggle("hidden", !safeUrl.startsWith("data:image/"));
      const { AdminUI } = await import("../../ui/admin-ui.js");
      if (draftKey === "setupDraft") AdminUI.renderTournamentSetupPanel(this);
      else if (draftKey === "createTournamentDraft") AdminUI.renderCreateTournamentModal(this);
    }
  },

  onDraftBannerPreviewLoad(draftKey, imgEl, previewId = "") {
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
  },

  async clearDraftBanner(draftKey) {
    const draft = this._getLogoDraftByKey(draftKey);
    if (!draft) return;
    draft.bannerUrl = "";
    draft.bannerThumbUrl = "";
    draft.bannerAspectRatio = 0;
    await this._rerenderLogoDraft(draftKey);
  },

  async updateDraftBannerOption(draftKey, key, value, rerender = false) {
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
  },

  async addDraftClub(draftKey) {
    const draft = this._getLogoDraftByKey(draftKey);
    if (!draft) return;
    if (!Array.isArray(draft.clubs)) draft.clubs = [];
    draft.clubs.push({
      id: `club_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      name: "",
      logoUrl: ""
    });
    await this._rerenderLogoDraft(draftKey);
  },

  async removeDraftClub(draftKey, clubIdx) {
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
  },

  updateDraftClubName(draftKey, clubIdx, value) {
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
  }
};

export function applyAdminBrandingWrappers(target) {
  if (!target || typeof target !== "object" || target._brandingWrappersApplied) return target;
  target._brandingWrappersApplied = true;

  const _origUpdateFlightDraftPlayer = target.updateFlightDraftPlayer;
  target.updateFlightDraftPlayer = function (idx, field, value) {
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

  const _origAddFlightDraftPlayer = target.addFlightDraftPlayer;
  target.addFlightDraftPlayer = function (...args) {
    const res =
      typeof _origAddFlightDraftPlayer === "function"
        ? _origAddFlightDraftPlayer.apply(this, args)
        : undefined;
    const fd = this.state.flightFormDraft;
    if (fd && Array.isArray(fd.players)) {
      fd.players.forEach((p) => {
        if (p && p.club === undefined) p.club = "";
      });
    }
    return res;
  };

  const _origSaveSetupToCurrentTournament = target.saveSetupToCurrentTournament;
  if (typeof _origSaveSetupToCurrentTournament === "function") {
    target.saveSetupToCurrentTournament = async function (...args) {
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

  const _origCreateNewTournamentFromWizard = target.createNewTournamentFromWizard;
  if (typeof _origCreateNewTournamentFromWizard === "function") {
    target.createNewTournamentFromWizard = async function (...args) {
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

  const _origSaveAdminFlight = target.saveAdminFlight;
  if (typeof _origSaveAdminFlight === "function") {
    target.saveAdminFlight = async function (...args) {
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

  const _origApplyPendingExcelImport = target.applyPendingExcelImport;
  if (typeof _origApplyPendingExcelImport === "function") {
    target.applyPendingExcelImport = async function (...args) {
      const pending = this.state.pendingExcelImport;
      const isAppend = args[0] === "append";
      const existingFlightIds = isAppend
        ? new Set((this.state.tournament?.flights || []).map((f) => f?.id).filter(Boolean))
        : null;
      let clubsSnapshot = null;
      if (pending && pending.importKind === "stroke_roster" && Array.isArray(pending.flights)) {
        const allPendingPlayers = pending.flights.flatMap((fl) => fl.players || []);
        clubsSnapshot = buildPendingClubsSnapshotFromPlayers(allPendingPlayers, "");
      }
      const seqBefore = DataService._writeMutationSeq || 0;
      DataService._pendingFlightClubsMap = isAppend ? null : clubsSnapshot;
      try {
        const res = await _origApplyPendingExcelImport.apply(this, args);
        if (
          clubsSnapshot &&
          (DataService._writeMutationSeq || 0) > seqBefore &&
          Array.isArray(this.state.tournament?.flights)
        ) {
          const flightsToPatch = [];
          this.state.tournament.flights.forEach((fl) => {
            if (isAppend && existingFlightIds?.has(fl.id)) return;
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

  return target;
}
