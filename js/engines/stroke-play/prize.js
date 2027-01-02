/**
 * Tổng hợp toàn giải Đấu Gậy & Phân bổ danh hiệu giải thưởng (chống trùng giải).
 */

import {
  getCourseData,
  normalizeCourseComboId,
  normalizeActiveCourseCombos,
  COURSE_COMBO_ORDER
} from "../../config/courses.js";
import {
  getDefaultPrizeConfig,
  normalizeGuestConfig,
  isGuestAutoExcluded,
  canGolferWinPrize,
  normalizeManualPrizes
} from "./config.js";
import { isPeoriaFormat } from "./peoria.js";

export const strokePrizeMixin = {
  evaluateTournament(tournament) {
    const settings = tournament.settings || {};
    const formatType = settings.formatType || "stroke_net";
    const isPeoria = isPeoriaFormat(formatType);
    const comboId = normalizeCourseComboId(settings.courseCombo || "AB");
    const activeCourseCombos = normalizeActiveCourseCombos(settings.activeCourseCombos, comboId);
    const course = getCourseData(comboId);
    const noDivisions = Boolean(settings.noDivisions === true);
    const divisions = this.getEffectiveDivisions(settings);
    const prizeConfig = {
      ...getDefaultPrizeConfig(),
      ...(settings.prizeConfig || {})
    };
    const guestConfig = normalizeGuestConfig(settings.guestConfig);
    const guestAutoExcluded = isGuestAutoExcluded(guestConfig, prizeConfig);

    const rawFlights = Array.isArray(tournament.flights) ? tournament.flights : [];
    const allGolfers = [];
    const usedCombosSet = new Set(activeCourseCombos);

    let flightsFinished = 0;
    let flightsLive = 0;
    let flightsUpcoming = 0;

    const evaluatedFlights = rawFlights.map((fl, fIdx) => {
      const evFl = this.evaluateSingleFlight(fl, settings, fIdx);
      usedCombosSet.add(evFl.courseCombo);
      evFl.players.forEach((gEval) => allGolfers.push(gEval));
      if (evFl.stats.state === "finished") flightsFinished++;
      else if (evFl.stats.state === "live") flightsLive++;
      else flightsUpcoming++;
      return evFl;
    });

    // Tách Golfer OB (excluded = không tính điểm giải) ra khỏi bảng xếp hạng chính & tính giải thưởng
    const competingGolfers = allGolfers.filter((g) => !g.excluded);
    const excludedGolfers = allGolfers
      .filter((g) => g.excluded)
      .map((g) => ({ ...g, rank: null, isTied: false, rankText: "OB", prizeBadge: null }))
      .sort((a, b) => {
        const flDiff = (Number(a.flightNumber) || 0) - (Number(b.flightNumber) || 0);
        if (flDiff !== 0) return flDiff;
        return String(a.name || "").localeCompare(String(b.name || ""), "vi");
      });

    const grossRanked = this.rankGolfers(competingGolfers, "gross", settings);
    const netModeKey = formatType === "stroke_stableford" ? "stableford" : "net";
    const bestNetModeKey = formatType === "stroke_stableford" ? "best_stableford" : "raw_net";
    // Giải Best Net toàn giải không áp dụng cắt âm; cắt âm chỉ áp dụng tại từng bảng cá nhân
    const netRanked = this.rankGolfers(competingGolfers, bestNetModeKey, settings);

    const divisionLeaderboards = {};
    divisions.forEach((div) => {
      const inDiv = competingGolfers.filter((g) => g.divisionId === div.id);
      divisionLeaderboards[div.id] = this.rankGolfers(inDiv, netModeKey, settings);
    });

    // Cơ cấu giải thưởng & Chống trùng giải (Best Gross -> Best Net -> Nhất/Nhì/Ba từng bảng)
    // Ưu tiên giữ chỗ trước cho các hạng mục Admin chỉ định thủ công (`settings.manualPrizes`),
    // đồng thời ngăn các giải tự động phía trên giành mất golfer đã được chỉ định riêng.
    const manualPrizes = normalizeManualPrizes(settings.manualPrizes);
    const competingById = new Map(competingGolfers.map((g) => [g.id, g]));
    const reservedManualGolferIds = new Set();
    const validManualByCode = new Map();

    const maxDivPrizes = Number(prizeConfig.divisionPrizesCount) === 2 ? 2 : 3;
    const rankTemplates = [
      { idx: 1, icon: "🥇", prefix: "NHẤT", tier: "gold" },
      { idx: 2, icon: "🥈", prefix: "NHÌ", tier: "silver" },
      { idx: 3, icon: "🥉", prefix: "BA", tier: "bronze" }
    ].slice(0, maxDivPrizes);

    const tryReserveManual = (prizeCode, expectedDivisionId = null) => {
      const entry = manualPrizes[prizeCode];
      if (!entry) return;
      const golfer = competingById.get(entry.golferId);
      if (!golfer || golfer.played <= 0 || reservedManualGolferIds.has(golfer.id)) return;
      if (expectedDivisionId && golfer.divisionId !== expectedDivisionId) return;
      reservedManualGolferIds.add(golfer.id);
      validManualByCode.set(prizeCode, { golfer, entry });
    };

    if (prizeConfig.enableBestGross) {
      tryReserveManual("BEST_GROSS");
    }
    if (prizeConfig.enableBestNet) {
      tryReserveManual("BEST_NET");
    }
    divisions.forEach((div) => {
      for (const tpl of rankTemplates) {
        tryReserveManual(`DIV_${div.id}_${tpl.idx}`, div.id);
      }
    });

    const prizeByGolferId = new Map();
    const awardedIds = new Set();
    const resultStatusUpper = String(settings.resultStatus || "").trim().toUpperCase();
    const requireFinishedForPrize = isPeoria || resultStatusUpper === "OFFICIAL" || resultStatusUpper === "ARCHIVED";

    if (prizeConfig.enableBestGross) {
      const manualBg = validManualByCode.get("BEST_GROSS");
      const bgWinner = manualBg
        ? manualBg.golfer
        : grossRanked.find(
            (g) =>
              (requireFinishedForPrize ? g.isFinished : g.played > 0) &&
              !reservedManualGolferIds.has(g.id) &&
              canGolferWinPrize(g, { type: "best_gross" }, guestConfig)
          );
      if (bgWinner) {
        awardedIds.add(bgWinner.id);
        prizeByGolferId.set(bgWinner.id, {
          code: "BEST_GROSS",
          label: "🏆 BEST GROSS",
          tier: "grand",
          isOfficial: Boolean(bgWinner.isFinished),
          ...(manualBg
            ? {
                isManualOverride: true,
                manualReason: manualBg.entry.reason,
                manualUpdatedAt: manualBg.entry.updatedAt,
                manualUpdatedBy: manualBg.entry.updatedBy
              }
            : {})
        });
      }
    }

    if (prizeConfig.enableBestNet) {
      const manualBn = validManualByCode.get("BEST_NET");
      const bnWinner = manualBn
        ? manualBn.golfer
        : netRanked.find(
            (g) =>
              (requireFinishedForPrize
                ? g.isFinished && (!isPeoria || (g.officialNet !== null && Number.isFinite(g.officialNet)))
                : g.played > 0) &&
              !awardedIds.has(g.id) &&
              !reservedManualGolferIds.has(g.id) &&
              canGolferWinPrize(g, { type: "best_net" }, guestConfig)
          );
      if (bnWinner) {
        awardedIds.add(bnWinner.id);
        prizeByGolferId.set(bnWinner.id, {
          code: "BEST_NET",
          label: formatType === "stroke_stableford" ? "👑 BEST POINTS" : "👑 BEST NET",
          tier: "grand_net",
          isOfficial: Boolean(bnWinner.isFinished),
          ...(manualBn
            ? {
                isManualOverride: true,
                manualReason: manualBn.entry.reason,
                manualUpdatedAt: manualBn.entry.updatedAt,
                manualUpdatedBy: manualBn.entry.updatedBy
              }
            : {})
        });
      }
    }

    divisions.forEach((div) => {
      const rankedInDiv = divisionLeaderboards[div.id] || [];
      const isNoDiv = Boolean(noDivisions || div.isNoDivision);
      const divUpper = String(div.name || "").trim().toUpperCase();
      const divBadgeTitle = divUpper.startsWith("BẢNG") ? divUpper : `BẢNG ${divUpper}`;
      for (const tpl of rankTemplates) {
        const prizeCode = `DIV_${div.id}_${tpl.idx}`;
        const manualDiv = validManualByCode.get(prizeCode);
        const winner = manualDiv
          ? manualDiv.golfer
          : rankedInDiv.find(
              (candidate) =>
                (requireFinishedForPrize
                  ? candidate.isFinished &&
                    (!isPeoria || (candidate.officialNet !== null && Number.isFinite(candidate.officialNet)))
                  : candidate.played > 0) &&
                !awardedIds.has(candidate.id) &&
                !reservedManualGolferIds.has(candidate.id) &&
                canGolferWinPrize(
                  candidate,
                  { type: "division", slot: tpl.idx, divisionId: div.id, isNoDivision: isNoDiv },
                  guestConfig
                )
            );
        if (!winner) continue;
        awardedIds.add(winner.id);
        prizeByGolferId.set(winner.id, {
          code: prizeCode,
          label: isNoDiv ? `${tpl.icon} GIẢI ${tpl.prefix}` : `${tpl.icon} ${tpl.prefix} ${divBadgeTitle}`,
          tier: tpl.tier,
          divisionId: div.id,
          isNoDivision: isNoDiv,
          isOfficial: Boolean(winner.isFinished),
          ...(manualDiv
            ? {
                isManualOverride: true,
                manualReason: manualDiv.entry.reason,
                manualUpdatedAt: manualDiv.entry.updatedAt,
                manualUpdatedBy: manualDiv.entry.updatedBy
              }
            : {})
        });
      }
    });

    const attachPrize = (list) =>
      list.map((g) => ({
        ...g,
        prizeBadge: prizeByGolferId.get(g.id) || null
      }));

    const finalGrossLeaderboard = attachPrize(grossRanked);
    const finalNetLeaderboard = attachPrize(netRanked);
    const finalDivisionLeaderboards = {};
    Object.keys(divisionLeaderboards).forEach((divId) => {
      finalDivisionLeaderboards[divId] = attachPrize(divisionLeaderboards[divId]);
    });

    evaluatedFlights.forEach((fl) => {
      fl.players = fl.players.map((p) => ({
        ...p,
        prizeBadge: prizeByGolferId.get(p.id) || null
      }));
    });

    const golfersFinished = competingGolfers.filter((g) => g.isFinished).length;
    const golfersLive = competingGolfers.filter((g) => g.state === "live").length;
    const golfersUpcoming = competingGolfers.filter((g) => g.state === "upcoming").length;
    const usedCourseCombos = COURSE_COMBO_ORDER.filter((c) => usedCombosSet.has(c));
    const teamCompetition = this.evaluateTeamCompetition(allGolfers, settings);

    return {
      mode: "stroke",
      formatType,
      course,
      activeCourseCombos,
      usedCourseCombos: usedCourseCombos.length > 0 ? usedCourseCombos : [comboId],
      noDivisions,
      divisions,
      prizeConfig,
      guestConfig,
      guestAutoExcluded,
      evaluatedFlights,
      totalFlights: evaluatedFlights.length,
      flightsFinished,
      flightsLive,
      flightsUpcoming,
      totalGolfers: competingGolfers.length,
      excludedGolfersCount: excludedGolfers.length,
      golfersFinished,
      golfersLive,
      golfersUpcoming,
      grossLeaderboard: finalGrossLeaderboard,
      netLeaderboard: finalNetLeaderboard,
      divisionLeaderboards: finalDivisionLeaderboards,
      excludedGolfers,
      prizeByGolferId,
      manualPrizes,
      teamCompetition
    };
  }
};
