/**
 * Thao tác quản lý & đánh dấu nhanh Đội Hình Giải Đồng Đội (12 VĐV / CLB) trên trang Admin.
 */

import {
  normalizeSearchKey,
  normalizeTeamCompetitionConfig,
  normalizeTeamDivisionCode
} from "../../engines/stroke-play-engine.js";
import { DataService } from "../../services/data-service.js";
import { getAdminUI } from "../helpers.js";
import { confirmAction } from "../dialog-helpers.js";
import { createLogger } from "../../utils/logger.js";

const log = createLogger("admin-team-roster");

export const adminTeamRosterActionsMixin = {
  toggleAdminTeamRosterPanel() {
    this.state.adminTeamRosterExpanded = this.state.adminTeamRosterExpanded === false ? true : false;
    getAdminUI()?.renderAdminTeamRosterCard?.(this);
  },

  setAdminTeamRosterClub(clubKey) {
    this.state.adminTeamRosterClubKey = clubKey || "";
    getAdminUI()?.renderAdminTeamRosterCard?.(this);
  },

  setAdminTeamRosterFilter(mode) {
    this.state.adminTeamRosterFilter = mode || "all";
    getAdminUI()?.renderAdminTeamRosterCard?.(this);
  },

  setAdminTeamRosterSearch(val) {
    this.state.adminTeamRosterSearch = String(val || "");
    getAdminUI()?.renderAdminTeamRosterCard?.(this, { rowsOnly: true });
  },

  setAdminTeamRosterPlayerDiv(playerId, divCode) {
    if (!playerId || !this.state.tournament) return;
    const divs = this.state.tournament.settings?.teamCompetition?.divisions || null;
    const clean = normalizeTeamDivisionCode(divCode, divs);
    if (!this.state.teamRosterDraft || typeof this.state.teamRosterDraft !== "object") {
      this.state.teamRosterDraft = {};
    }
    this.state.teamRosterDraft[playerId] = clean;
    getAdminUI()?.renderAdminTeamRosterCard?.(this);
  },

  discardAdminTeamRosterDraft() {
    this.state.teamRosterDraft = {};
    getAdminUI()?.renderAdminTeamRosterCard?.(this);
    this.showToast("Đã hủy các thay đổi đội hình đồng đội chưa lưu.");
  },

  async saveAdminTeamRosterDraft() {
    const draft = this.state.teamRosterDraft;
    if (!draft || Object.keys(draft).length === 0) return;

    try {
      const res = await DataService.batchUpdateFlightTeamDivisions(draft);
      this.state.teamRosterDraft = {};
      getAdminUI()?.renderAdminTeamRosterCard?.(this);
      getAdminUI()?.renderAdminFlightsList?.(this);
      if (res.changedPlayers > 0) {
        this.showToast(
          `✅ Đã lưu đội hình Đồng Đội (${res.changedPlayers} VĐV trên ${res.changedFlights} Flight — giữ nguyên 100% điểm số)!`
        );
      } else {
        this.showToast("Không có thay đổi mới nào cần lưu.");
      }
    } catch (err) {
      log.logError(err, { details: { action: "saveAdminTeamRosterDraft" } });
      this.showToast(`⚠️ ${err?.userMessage || err?.message || "Lỗi lưu đội hình Đồng Đội!"}`);
    }
  },

  async mergeOrRenameTeamClub(oldClubName, targetClubName) {
    if (!this.state.tournament) return;
    const fromClean = String(oldClubName || "").trim();
    const toClean = String(targetClubName || "").trim();
    if (!fromClean || !toClean) {
      this.showToast("⚠️ Vui lòng chọn tên CLB đích để chuyển đổi!");
      return;
    }
    const fromKey = normalizeSearchKey(fromClean);
    const toKey = normalizeSearchKey(toClean);
    if (!fromKey || !toKey || fromKey === toKey) {
      this.showToast("⚠️ Tên CLB mới phải khác tên CLB cũ!");
      return;
    }

    const ok = await confirmAction(this, {
      title: "Chuyển đổi tên CLB",
      message: `Chuyển toàn bộ Golfer đang mang tên CLB cũ:\n"${fromClean}"\n→ sang CLB mới:\n"${toClean}"?`,
      details: [
        "Giữ nguyên 100% điểm số, HDC và đội hình 12 VĐV.",
        "Tự động dọn tên CLB cũ khỏi danh sách Giải Đồng Đội."
      ],
      confirmText: "Chuyển đổi",
      tone: "amber",
      icon: "🔄"
    });
    if (!ok) return;

    try {
      const renameRes = await DataService.batchRenamePlayerClubs([{ from: fromClean, to: toClean }]);

      const curSettings = this.state.tournament.settings || {};
      const tc = normalizeTeamCompetitionConfig(curSettings.teamCompetition);
      if (Array.isArray(tc.participatingClubs) && tc.participatingClubs.length > 0) {
        const seen = new Set();
        const nextParticipating = [];
        let changedList = false;
        tc.participatingClubs.forEach((cn) => {
          const k = normalizeSearchKey(cn);
          if (!k) return;
          const mapped = k === fromKey ? toClean : String(cn).trim();
          if (k === fromKey) changedList = true;
          const mk = normalizeSearchKey(mapped);
          if (mk && !seen.has(mk)) {
            seen.add(mk);
            nextParticipating.push(mapped);
          }
        });
        if (changedList) {
          await DataService.updateSettings({
            ...curSettings,
            teamCompetition: { ...tc, participatingClubs: nextParticipating }
          });
          if (this.state.setupDraft?.teamCompetition) {
            this.state.setupDraft.teamCompetition.participatingClubs = [...nextParticipating];
          }
        }
      }

      this.state.adminTeamRosterClubKey = toKey;
      getAdminUI()?.renderAdminTeamRosterCard?.(this);
      getAdminUI()?.renderAdminFlightsList?.(this);
      getAdminUI()?.renderTournamentSetupPanel?.(this);
      this.showToast(
        `✅ Đã chuyển ${renameRes.changedPlayers} Golfer từ "${fromClean}" → "${toClean}" (giữ nguyên 100% điểm số)!`
      );
    } catch (err) {
      log.logError(err, { details: { action: "mergeOrRenameTeamClub", fromClean, toClean } });
      this.showToast(`⚠️ ${err?.userMessage || err?.message || "Lỗi chuyển đổi tên CLB!"}`);
    }
  },

  async removeOrphanParticipatingClub(oldClubName) {
    if (!this.state.tournament) return;
    const clean = String(oldClubName || "").trim();
    const targetKey = normalizeSearchKey(clean);
    if (!clean || !targetKey) return;

    const curSettings = this.state.tournament.settings || {};
    const tc = normalizeTeamCompetitionConfig(curSettings.teamCompetition);
    const nextParticipating = (tc.participatingClubs || []).filter(
      (cn) => normalizeSearchKey(cn) !== targetKey
    );

    try {
      await DataService.updateSettings({
        ...curSettings,
        teamCompetition: { ...tc, participatingClubs: nextParticipating }
      });
      if (this.state.setupDraft?.teamCompetition) {
        this.state.setupDraft.teamCompetition.participatingClubs = [...nextParticipating];
      }
      this.state.adminTeamRosterClubKey = "";
      getAdminUI()?.renderAdminTeamRosterCard?.(this);
      getAdminUI()?.renderTournamentSetupPanel?.(this);
      this.showToast(`🗑 Đã gỡ tên CLB cũ "${clean}" khỏi danh sách Giải Đồng Đội!`);
    } catch (err) {
      log.logError(err, { details: { action: "removeOrphanParticipatingClub", clean } });
      this.showToast(`⚠️ ${err?.userMessage || err?.message || "Lỗi gỡ tên CLB cũ!"}`);
    }
  }
};
