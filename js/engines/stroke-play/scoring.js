/**
 * Tính điểm từng Golfer (Gross, Net, Cắt âm, Stableford, System 36) & đánh giá từng Flight.
 */

import {
  getCourseData,
  getCourseHoleNumbersWithPrimaryNine,
  getShotgunPlayingOrder,
  inferStartHoleFromPlayed,
  normalizeCourseComboId
} from "../../config/courses.js";
import { MatchPlayEngine } from "../match-play-engine.js";
import {
  getNoDivisionFallback,
  isAutoSys36Hdc,
  isGuestGolfer,
  isGuestAutoExcluded,
  isPlayerEffectivelyExcluded,
  normalizeTeamDivisionCode
} from "./config.js";
import {
  isPeoriaFormat,
  normalizePeoriaConfig,
  calculatePeoriaHandicap,
  roundScore1dp,
  formatPeoriaNumber
} from "./peoria.js";

export const strokeScoringMixin = {
  evaluateGolfer(player, rawPlayerScores, flightMeta, settings, divisions) {
    const comboId = normalizeCourseComboId(flightMeta.courseCombo || settings.courseCombo || "AB");
    const course = getCourseData(comboId);
    const formatType = settings.formatType || "stroke_net";
    const maxScoreCap = settings.maxScoreCap || "none";
    const sys36MaxHdc = Math.max(0, Number(settings.sys36MaxHdc) || 36);

    const isPeoria = isPeoriaFormat(formatType);
    const peoriaCfg = isPeoria ? normalizePeoriaConfig(settings.peoriaConfig, formatType) : null;
    const hiddenHoleSet = isPeoria ? new Set(peoriaCfg.hiddenHolesByCombo[course.id] || []) : null;

    const scores = this.normalizePlayerScores(rawPlayerScores, comboId);
    const isBlankHdcSys36 = isPeoria ? false : isAutoSys36Hdc(player.hdc, player.useSystem36);
    const useSystem36ForPlayer = isPeoria ? false : formatType === "stroke_sys36" || isBlankHdcSys36;
    const fixedHdc = isBlankHdcSys36
      ? 0
      : isPeoria
        ? Number(player.hdc) > -900
          ? Number(player.hdc) || 0
          : 0
        : Math.round(Number(player.hdc) || 0);

    // Bước 1: Tính trước tổng điểm quy đổi System 36 trên các hố đã đánh
    // để xác định ngay `sys36Hdc` cho golfer để trống HDC trước khi tính Net/Cap/Phân bảng.
    let prePlayed = 0;
    let sys36PointsTotal = 0;
    for (const hInfo of course.holes) {
      const rawStroke = scores[String(hInfo.holeNumber)] || null;
      if (rawStroke) {
        prePlayed++;
        sys36PointsTotal += this.calcSystem36Points(rawStroke, hInfo.par);
      }
    }

    const isFinished = prePlayed === 18;
    let sys36Hdc = null;
    let numericHdc = fixedHdc;

    if (useSystem36ForPlayer) {
      if (isFinished) {
        sys36Hdc = Math.min(sys36MaxHdc, Math.max(0, 36 - sys36PointsTotal));
        numericHdc = sys36Hdc;
      } else if (prePlayed > 0) {
        sys36Hdc = Math.min(sys36MaxHdc, Math.max(0, prePlayed * 2 - sys36PointsTotal));
        numericHdc = sys36Hdc;
      } else {
        numericHdc = isBlankHdcSys36 ? 0 : fixedHdc;
      }
    }

    let played = 0;
    let parPlayed = 0;
    let rawGrossTotal = 0;
    let adjustedGrossTotal = 0;
    let cappedHolesCount = 0;
    let stablefordTotal = 0;
    let liveStrokeIndexNetTotal = 0;

    let outPlayed = 0;
    let outRawGross = 0;
    let outAdjustedGross = 0;
    let outNetPoints = 0;
    let inPlayed = 0;
    let inRawGross = 0;
    let inAdjustedGross = 0;
    let inNetPoints = 0;

    const symbolCounts = { eagle: 0, birdie: 0, par: 0, bogey: 0, double: 0 };
    const holeDetails = {};

    for (const hInfo of course.holes) {
      const hNum = hInfo.holeNumber;
      const rawStroke = scores[String(hNum)] || null;
      const isHiddenHole = isPeoria ? hiddenHoleSet.has(hNum) : false;
      // Nếu cả giải chạy stroke_sys36 thì strokesReceived hố = 0; nếu giải chạy stroke_net/stableford mà golfer trống HDC thì hưởng gậy chấp theo numericHdc (System 36)
      const strokesReceived =
        formatType === "stroke_sys36" || isPeoria
          ? 0
          : useSystem36ForPlayer && prePlayed === 0
            ? 0
            : this.getHandicapStrokesOnHole(numericHdc, hInfo.strokeIndex);

      if (!rawStroke) {
        holeDetails[hNum] = {
          holeNumber: hNum,
          par: hInfo.par,
          strokeIndex: hInfo.strokeIndex,
          strokesReceived,
          isHiddenHole,
          rawGross: null,
          adjustedGross: null,
          isCapped: false,
          capLimit: null,
          netHoleScore: null,
          overPar: null,
          sys36Points: null,
          stablefordPoints: null,
          symbol: "empty"
        };
        continue;
      }

      const effectiveCapMode =
        formatType === "stroke_stableford" || (isPeoria && peoriaCfg.holeCapScope === "hidden_only")
          ? "none"
          : maxScoreCap;
      const capRes = this.applyMaxScoreCap(rawStroke, hInfo.par, strokesReceived, effectiveCapMode);
      const sys36Pts = this.calcSystem36Points(rawStroke, hInfo.par);
      const stabPts = this.calcStablefordPoints(rawStroke, hInfo.par, strokesReceived);
      const netHoleScore = capRes.adjustedGross - strokesReceived;
      const symbol = this.classifyGolfSymbol(rawStroke, hInfo.par);

      played++;
      parPlayed += hInfo.par;
      rawGrossTotal += rawStroke;
      adjustedGrossTotal += capRes.adjustedGross;
      if (capRes.isCapped) cappedHolesCount++;
      stablefordTotal += stabPts;
      liveStrokeIndexNetTotal += netHoleScore;

      if (symbolCounts[symbol] !== undefined) {
        symbolCounts[symbol]++;
      }

      if (hInfo.half === "front") {
        outPlayed++;
        outRawGross += rawStroke;
        outAdjustedGross += capRes.adjustedGross;
        outNetPoints +=
          formatType === "stroke_stableford"
            ? stabPts
            : useSystem36ForPlayer
              ? sys36Pts
              : netHoleScore;
      } else {
        inPlayed++;
        inRawGross += rawStroke;
        inAdjustedGross += capRes.adjustedGross;
        inNetPoints +=
          formatType === "stroke_stableford"
            ? stabPts
            : useSystem36ForPlayer
              ? sys36Pts
              : netHoleScore;
      }

      holeDetails[hNum] = {
        holeNumber: hNum,
        par: hInfo.par,
        strokeIndex: hInfo.strokeIndex,
        strokesReceived,
        isHiddenHole,
        rawGross: rawStroke,
        adjustedGross: capRes.adjustedGross,
        isCapped: capRes.isCapped,
        capLimit: capRes.capLimit,
        netHoleScore,
        overPar: rawStroke - hInfo.par,
        sys36Points: sys36Pts,
        stablefordPoints: stabPts,
        symbol
      };
    }

    const state = played === 0 ? "upcoming" : isFinished ? "finished" : "live";
    const thruLabel =
      played === 0 ? (flightMeta.teeTime ? `Tee ${flightMeta.teeTime}` : "-") : isFinished ? "F" : `Thru ${played}`;

    const peoriaInfo = isPeoria
      ? calculatePeoriaHandicap(scores, course.id, settings, this.applyMaxScoreCap)
      : null;

    let divisionLookupHdc = numericHdc;
    if (isPeoria) {
      if (isFinished && peoriaInfo?.ready) {
        numericHdc = peoriaInfo.peoriaHdc;
        divisionLookupHdc =
          peoriaCfg.autoAssignDivision !== false && !player.divisionId ? peoriaInfo.peoriaHdc : fixedHdc;
      } else {
        divisionLookupHdc = fixedHdc;
      }
    }

    // Tự động phân bảng theo sys36Hdc nếu golfer bỏ trống HDC (hoặc giải System 36), hoặc theo Peoria HDC
    const effectiveDivisions = settings?.noDivisions === true ? [getNoDivisionFallback(settings)] : divisions;
    const divMatch = this.resolveDivisionForPlayer(player.divisionId, divisionLookupHdc, effectiveDivisions);
    const division = divMatch.division;

    const grossToPar = played > 0 ? rawGrossTotal - parPlayed : null;
    const adjustedGrossToPar = played > 0 ? adjustedGrossTotal - parPlayed : null;

    let rawNet = null;
    let rawNetToPar = null;
    let officialNet = null;
    let isNetCut = false;
    let netCutMinAllowed = null;
    let officialNetToPar = null;

    if (played > 0) {
      if (isPeoria) {
        if (isFinished && peoriaInfo?.ready) {
          const baseGross = peoriaCfg.holeCapScope === "all_holes" ? adjustedGrossTotal : rawGrossTotal;
          rawNet = roundScore1dp(baseGross - peoriaInfo.peoriaHdc);
          rawNetToPar = roundScore1dp(rawNet - course.totalPar);
          officialNet = rawNet;
          if (division && division.negCutLimit !== null && Number.isFinite(division.negCutLimit)) {
            netCutMinAllowed = roundScore1dp(course.totalPar + division.negCutLimit);
            if (rawNet < netCutMinAllowed) {
              officialNet = netCutMinAllowed;
              isNetCut = true;
            }
          }
          officialNetToPar = roundScore1dp(officialNet - course.totalPar);
        }
      } else if (formatType === "stroke_sys36") {
        if (isFinished) {
          rawNet = adjustedGrossTotal - sys36Hdc;
          rawNetToPar = rawNet - course.totalPar;
          officialNet = rawNet;
          officialNetToPar = officialNet - course.totalPar;
        } else {
          const provisionalNet = adjustedGrossTotal - numericHdc;
          rawNetToPar = provisionalNet - parPlayed;
          officialNetToPar = provisionalNet - parPlayed;
        }
      } else if (formatType === "stroke_net") {
        if (isFinished) {
          rawNet = adjustedGrossTotal - numericHdc;
          rawNetToPar = rawNet - course.totalPar;
          officialNet = rawNet;
          if (division && division.negCutLimit !== null && Number.isFinite(division.negCutLimit)) {
            netCutMinAllowed = course.totalPar + division.negCutLimit;
            if (rawNet < netCutMinAllowed) {
              officialNet = netCutMinAllowed;
              isNetCut = true;
            }
          }
          officialNetToPar = officialNet - course.totalPar;
        } else if (useSystem36ForPlayer) {
          rawNet = adjustedGrossTotal - numericHdc;
          rawNetToPar = rawNet - parPlayed;
          officialNet = rawNet;
          officialNetToPar = rawNet - parPlayed;
        } else {
          rawNet = liveStrokeIndexNetTotal;
          rawNetToPar = liveStrokeIndexNetTotal - parPlayed;
          officialNet = liveStrokeIndexNetTotal;
          officialNetToPar = liveStrokeIndexNetTotal - parPlayed;
        }
      }
    }

    // Mặc định "course_card" = 9 hố đường sau của cụm sân (AB -> đường B, BC -> đường C, CA -> đường A)
    // "front_nine" = 9 hố đường đầu của cụm sân (AB -> đường A, BC -> đường B, CA -> đường C)
    // "playing_order" = 9/6/3/1 hố cuối thực tế của nhóm xuất phát
    const countbackOrder =
      settings.countbackShotgunMode === "playing_order"
        ? flightMeta.playingOrder
        : settings.countbackShotgunMode === "front_nine"
          ? getCourseHoleNumbersWithPrimaryNine(comboId, course.frontNine.code)
          : course.holeNumbers;

    const displayInputHdc = isPeoria
      ? "Peoria"
      : isBlankHdcSys36
        ? played > 0
          ? `${numericHdc} (S36)`
          : "Sys36"
        : fixedHdc;
    const displayEffectiveHdc = isPeoria
      ? isFinished && peoriaInfo?.ready
        ? formatPeoriaNumber(peoriaInfo.peoriaHdc, peoriaCfg.roundingMode)
        : "-"
      : isBlankHdcSys36 && played === 0
        ? "Sys36"
        : numericHdc;
    const tieCompareHdc = isPeoria
      ? isFinished && peoriaInfo?.ready
        ? peoriaInfo.peoriaHdc
        : 99
      : isBlankHdcSys36 && played === 0
        ? 99
        : numericHdc;

    const isGuest = isGuestGolfer(player);
    const manualExcluded = Boolean(player.excluded === true);
    const excludedByGuestPolicy = isGuest && isGuestAutoExcluded(settings?.guestConfig, settings?.prizeConfig);
    const effectiveExcluded = manualExcluded || excludedByGuestPolicy;

    return {
      id: player.id,
      name: player.name,
      vga: player.vga || "",
      club: String(player.club || "").trim(),
      isGuest,
      teamDivision: normalizeTeamDivisionCode(player.teamDivision),
      manualExcluded,
      excludedByGuestPolicy,
      excluded: effectiveExcluded,
      rawHdc: isPeoria || isBlankHdcSys36 ? null : fixedHdc,
      useSystem36: isBlankHdcSys36,
      inputHdc: displayInputHdc,
      sys36Hdc,
      numericHdc: tieCompareHdc,
      effectiveHdc: displayEffectiveHdc,
      divisionId: division.id,
      divisionName: division.name,
      divisionNegCutLimit: division.negCutLimit,
      isNoDivision: Boolean(division.isNoDivision || settings?.noDivisions),
      isAutoDivision: divMatch.isAuto,
      flightId: flightMeta.id,
      flightNumber: flightMeta.flightNumber,
      flightCode: flightMeta.flightCode,
      flightName: flightMeta.flightName,
      teeTime: flightMeta.teeTime || "",
      startHole: flightMeta.startHole,
      hasKnownStartHole: flightMeta.hasKnownStartHole,
      playingOrder: flightMeta.playingOrder,
      countbackOrder,
      courseCombo: comboId,
      courseName: course.name,
      courseTotalPar: course.totalPar,
      scores,
      holeDetails,
      played,
      remaining: 18 - played,
      parPlayed,
      state,
      isFinished,
      thruLabel,
      rawGrossTotal: played > 0 ? rawGrossTotal : null,
      adjustedGrossTotal: played > 0 ? adjustedGrossTotal : null,
      isGrossCapped: isPeoria ? peoriaCfg.holeCapScope === "all_holes" && cappedHolesCount > 0 : cappedHolesCount > 0,
      cappedHolesCount,
      grossToPar,
      adjustedGrossToPar,
      grossToParText: this.formatToPar(grossToPar, played),
      sys36PointsTotal,
      stablefordTotal,
      rawNet,
      rawNetToPar,
      rawNetToParText: this.formatToPar(rawNetToPar, played),
      officialNet,
      isNetCut,
      netCutMinAllowed,
      officialNetToPar,
      netToParText: this.formatToPar(officialNetToPar, played),
      peoriaHdc: isPeoria && isFinished && peoriaInfo?.ready ? peoriaInfo.peoriaHdc : null,
      peoriaReady: Boolean(isPeoria && isFinished && peoriaInfo?.ready),
      peoriaReason: isPeoria ? (isFinished && peoriaInfo?.ready ? "" : peoriaInfo?.reason || "incomplete_round") : "",
      peoriaHiddenHoles: isPeoria && peoriaInfo ? peoriaInfo.hiddenHoles : [],
      peoriaHiddenOver: isPeoria && isFinished && peoriaInfo?.ready ? peoriaInfo.hiddenOverTotal : null,
      peoriaRoundingMode: isPeoria ? peoriaCfg.roundingMode : null,
      peoriaMultiplier: isPeoria ? (peoriaInfo ? peoriaInfo.effectiveMultiplier : peoriaCfg.multiplier) : null,
      peoriaAllowancePct: isPeoria ? peoriaCfg.allowancePct : null,
      peoriaRawHdc: isPeoria && isFinished && peoriaInfo?.ready ? peoriaInfo.rawPeoriaHdc : null,
      outStats: { played: outPlayed, rawGross: outRawGross, adjustedGross: outAdjustedGross, subMetric: outNetPoints },
      inStats: { played: inPlayed, rawGross: inRawGross, adjustedGross: inAdjustedGross, subMetric: inNetPoints },
      symbolCounts,
      prizeBadge: null
    };
  },

  getFlightLockState(flight, flightStats, settings, now = Date.now()) {
    return MatchPlayEngine.getMatchLockState(flight, flightStats, settings, now);
  },

  evaluateSingleFlight(fl, settings = {}, fIdx = 0) {
    const comboId = normalizeCourseComboId(settings.courseCombo || "AB");
    const divisions = this.getEffectiveDivisions(settings);
    const flightNumber = Number(fl.flightNumber) || fIdx + 1;
    const flightCombo = normalizeCourseComboId(fl.courseCombo || comboId, comboId);
    const flightCourse = getCourseData(flightCombo);
    const players = Array.isArray(fl.players) ? fl.players : [];
    const rawScoresByPlayer = fl.scores && typeof fl.scores === "object" ? fl.scores : {};

    const unionPlayedSet = new Set();
    const fullyScoredSet = new Set();
    const activePlayers = players.filter((p) => !isPlayerEffectivelyExcluded(p, settings));
    const completionTargetPlayers = activePlayers.length > 0 ? activePlayers : players;

    for (const hNum of flightCourse.holeNumbers) {
      let anyScored = false;
      let allScored = completionTargetPlayers.length > 0;
      for (const p of completionTargetPlayers) {
        const val = rawScoresByPlayer[p.id]?.[String(hNum)] ?? rawScoresByPlayer[p.id]?.[hNum];
        const n = parseInt(val, 10);
        if (Number.isFinite(n) && n >= 1) {
          anyScored = true;
        } else {
          allScored = false;
        }
      }
      if (anyScored) unionPlayedSet.add(hNum);
      if (allScored) fullyScoredSet.add(hNum);
    }

    const startInfo = inferStartHoleFromPlayed(
      flightCombo,
      fl.startHole,
      Boolean(fl.startHoleExplicit),
      Array.from(unionPlayedSet)
    );
    const playingOrder = getShotgunPlayingOrder(flightCombo, startInfo.startHole);

    const flightMeta = {
      id: fl.id,
      flightNumber,
      flightCode: "#" + String(flightNumber).padStart(2, "0"),
      flightName: fl.flightName || `Flight ${String(flightNumber).padStart(2, "0")}`,
      teeTime: fl.teeTime || "",
      startHole: startInfo.startHole,
      hasKnownStartHole: startInfo.hasKnownStartHole,
      playingOrder,
      courseCombo: flightCombo
    };

    const evaluatedPlayers = players.map((p) =>
      this.evaluateGolfer(p, rawScoresByPlayer[p.id] || {}, flightMeta, settings, divisions)
    );

    const activeEvaluated = evaluatedPlayers.filter((p) => !p.excluded);
    const completionEvaluated = activeEvaluated.length > 0 ? activeEvaluated : evaluatedPlayers;
    const isFinished = completionEvaluated.length > 0 && completionEvaluated.every((p) => p.isFinished);
    const isLive = !isFinished && unionPlayedSet.size > 0;
    const state = isFinished ? "finished" : isLive ? "live" : "upcoming";

    let nextHole = null;
    if (!isFinished) {
      for (const h of playingOrder) {
        if (!fullyScoredSet.has(h)) {
          nextHole = h;
          break;
        }
      }
    }

    const holesCompletedByAll = fullyScoredSet.size;
    const thruLabel =
      state === "finished"
        ? "F (18/18)"
        : state === "live"
          ? `Thru ${holesCompletedByAll || unionPlayedSet.size}/18`
          : fl.teeTime
            ? `Tee ${fl.teeTime}`
            : "Chưa đấu";

    return {
      ...fl,
      flightNumber,
      courseCombo: flightCombo,
      flightCode: flightMeta.flightCode,
      flightName: flightMeta.flightName,
      players: evaluatedPlayers,
      stats: {
        courseCombo: flightCombo,
        courseData: flightCourse,
        startHole: startInfo.startHole,
        hasKnownStartHole: startInfo.hasKnownStartHole,
        order: playingOrder,
        unionPlayedSet,
        fullyScoredSet,
        played: holesCompletedByAll,
        anyPlayedCount: unionPlayedSet.size,
        remaining: 18 - holesCompletedByAll,
        state,
        isFinished,
        thruLabel,
        nextHole
      }
    };
  }
};
