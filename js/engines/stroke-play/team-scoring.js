/**
 * Bộ tính điểm Giải Đồng Đội (Stroke Play Team Competition).
 * - Độc lập hoàn toàn với bảng cá nhân (không làm sai lệch HDC/Net/Cắt âm cá nhân).
 * - Hỗ trợ cơ cấu N bảng (mặc định A: 0–14, B: 15–20, C: 21–26), M VĐV/bảng chọn K tốt nhất (4 lấy 3 -> tổng 9 VĐV).
 * - Hỗ trợ Điều lệ II.1.3 (đánh vượt bảng áp trần HDC tối đa của bảng đồng đội).
 * - Không áp dụng cắt âm mặc định (`applyNegativeNetCut: false`).
 * - Phân xử hòa theo Điều lệ II.1.4 & II.1.5: Tổng Net thấp nhất -> Tổng HDC 9 VĐV thấp hơn -> Bốc thăm.
 */

import { getCourseData } from "../../config/courses.js";
import {
  normalizeSearchKey,
  normalizeTeamCompetitionConfig,
  normalizeTeamDivisionCode
} from "./config.js";
import { isPeoriaFormat, normalizePeoriaConfig } from "./peoria.js";

const round1 = (v) =>
  v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Math.round(Number(v) * 10) / 10;

function inferTeamDivisionByHdc(hdcValue, divisions) {
  const divs = Array.isArray(divisions) && divisions.length > 0 ? divisions : [];
  if (divs.length === 0) return null;
  const num = Number.isFinite(Number(hdcValue)) && Number(hdcValue) > -900 ? Math.round(Number(hdcValue)) : 36;
  const exact = divs.find((d) => num >= d.minHdc && num <= d.maxHdc);
  if (exact) return exact;
  const sorted = [...divs].sort((a, b) => a.minHdc - b.minHdc);
  if (num < sorted[0].minHdc) return sorted[0];
  return sorted[sorted.length - 1];
}

function resolveClubRegistry(settings, allGolfers, teamConfig) {
  const registry = new Map(); // normKey -> { key, name, logoUrl, order }
  let orderSeq = 0;

  const clubsArr = Array.isArray(settings?.clubs) ? settings.clubs : [];
  const configuredClubsByKey = new Map();
  clubsArr.forEach((c) => {
    const name = String(c?.name || "").trim();
    const key = normalizeSearchKey(name);
    if (!name || !key || configuredClubsByKey.has(key)) return;
    configuredClubsByKey.set(key, {
      key,
      name,
      logoUrl: String(c?.logoUrl || "").trim()
    });
  });

  const explicitList = Array.isArray(teamConfig.participatingClubs) ? teamConfig.participatingClubs : [];
  const hasExplicitFilter = explicitList.length > 0;

  if (hasExplicitFilter) {
    const hasConfiguredClubs = configuredClubsByKey.size > 0;
    explicitList.forEach((clubName) => {
      const key = normalizeSearchKey(clubName);
      if (!key || registry.has(key)) return;
      const cfg = configuredClubsByKey.get(key);
      // Nếu giải đã khai báo danh sách `settings.clubs`, tự động bỏ qua mọi tên cũ không còn trong `settings.clubs`
      if (hasConfiguredClubs && !cfg) return;
      registry.set(key, {
        key,
        name: cfg?.name || clubName,
        logoUrl: cfg?.logoUrl || "",
        order: orderSeq++
      });
    });
    if (registry.size > 0) {
      return { registry, hasExplicitFilter: true };
    }
    // Nếu toàn bộ participatingClubs chỉ còn tên cũ đã đổi -> tự fallback sang danh sách CLB mới nhất trong settings.clubs
    if (hasConfiguredClubs) {
      configuredClubsByKey.forEach((cfg) => {
        registry.set(cfg.key, {
          ...cfg,
          order: orderSeq++
        });
      });
      return { registry, hasExplicitFilter: false };
    }
    return { registry, hasExplicitFilter: true };
  }

  // Không chọn danh sách CLB cụ thể -> lấy tất cả CLB đã khai báo trong settings.clubs trước
  configuredClubsByKey.forEach((cfg) => {
    registry.set(cfg.key, {
      ...cfg,
      order: orderSeq++
    });
  });

  // Bổ sung bất kỳ CLB nào có VĐV được gắn `teamDivision` (trường hợp chưa kịp khai báo logo CLB)
  (allGolfers || []).forEach((g) => {
    const td = normalizeTeamDivisionCode(g?.teamDivision, teamConfig.divisions);
    if (!td) return;
    const clubName = String(g?.club || "").trim();
    const key = normalizeSearchKey(clubName);
    if (!clubName || !key || registry.has(key)) return;
    registry.set(key, {
      key,
      name: clubName,
      logoUrl: "",
      order: orderSeq++
    });
  });

  return { registry, hasExplicitFilter: false };
}

function getAwardMetaForRank(rank, isTied, needsDrawLot, totalTeams) {
  if (!rank || rank <= 0) return null;
  if (rank === 1) {
    return {
      code: "TEAM_CHAMPION",
      tier: "gold",
      label: needsDrawLot ? "🏆 ĐỒNG VÔ ĐỊCH (BỐC THĂM)" : "🏆 VÔ ĐỊCH",
      shortLabel: needsDrawLot ? "Đồng Vô địch (Bốc thăm)" : "Vô địch"
    };
  }
  if (rank === 2) {
    return {
      code: "TEAM_SECOND",
      tier: "silver",
      label: needsDrawLot ? "🥈 ĐỒNG HẠNG NHÌ (BỐC THĂM)" : "🥈 HẠNG NHÌ",
      shortLabel: needsDrawLot ? "Đồng Hạng Nhì (Bốc thăm)" : "Hạng Nhì"
    };
  }
  if (rank === 3) {
    return {
      code: "TEAM_THIRD",
      tier: "bronze",
      label: needsDrawLot ? "🥉 ĐỒNG HẠNG BA (BỐC THĂM)" : "🥉 HẠNG BA",
      shortLabel: needsDrawLot ? "Đồng Hạng Ba (Bốc thăm)" : "Hạng Ba"
    };
  }
  return {
    code: `TEAM_RANK_${rank}`,
    tier: "other",
    label: `HẠNG ${rank}${totalTeams > 3 && needsDrawLot ? " (BỐC THĂM)" : ""}`,
    shortLabel: `Hạng ${rank}`
  };
}

export const strokeTeamScoringMixin = {
  normalizeTeamCompetitionConfig(raw) {
    return normalizeTeamCompetitionConfig(raw);
  },

  resolveTeamDivisionForPlayer(rawTeamDiv, hdcValue, teamConfig) {
    const cfg = normalizeTeamCompetitionConfig(teamConfig);
    const code = normalizeTeamDivisionCode(rawTeamDiv, cfg.divisions, { allowAutoToken: true });
    if (!code) return null;
    if (code === "AUTO") {
      return inferTeamDivisionByHdc(hdcValue, cfg.divisions);
    }
    return cfg.divisions.find((d) => d.code === code) || null;
  },

  evaluateTeamMember(golferEval, teamDiv, teamConfig, settings = {}) {
    const comboId = golferEval.courseCombo || settings.courseCombo || "AB";
    const course = getCourseData(comboId);
    const formatType = settings.formatType || "stroke_net";
    const isPeoria = isPeoriaFormat(formatType);
    const peoriaCfg = isPeoria ? normalizePeoriaConfig(settings.peoriaConfig, formatType) : null;
    const maxScoreCap = settings.maxScoreCap || "none";
    const effectiveCapMode =
      formatType === "stroke_stableford" || (isPeoria && peoriaCfg?.holeCapScope === "hidden_only")
        ? "none"
        : maxScoreCap;
    const scores = golferEval.scores || {};

    // Xác định HDC sân gốc của VĐV trước khi áp trần bảng đồng đội
    const peoriaReady = Boolean(
      isPeoria &&
        golferEval.peoriaReady &&
        golferEval.peoriaHdc !== null &&
        golferEval.peoriaHdc !== undefined &&
        Number.isFinite(Number(golferEval.peoriaHdc))
    );
    let originalHdc;
    if (isPeoria) {
      originalHdc = peoriaReady ? Math.round(Number(golferEval.peoriaHdc) * 10) / 10 : null;
    } else if (formatType === "stroke_sys36" || golferEval.useSystem36) {
      originalHdc =
        golferEval.played > 0 && Number.isFinite(Number(golferEval.sys36Hdc))
          ? Math.round(Number(golferEval.sys36Hdc))
          : Math.max(0, Number(settings.sys36MaxHdc) || 36);
    } else {
      originalHdc =
        golferEval.rawHdc !== null &&
        golferEval.rawHdc !== undefined &&
        golferEval.rawHdc !== "" &&
        Number.isFinite(Number(golferEval.rawHdc))
          ? Math.round(Number(golferEval.rawHdc))
          : Math.round(Number(golferEval.numericHdc) || 0);
    }

    // Điều lệ II.1.3: Golfer có HDC cao thi đấu ở bảng có HDC thấp hơn -> áp dụng mức HDC tối đa của bảng đó
    const capHdc = teamConfig.capHdcToDivisionMax !== false;
    const isHdcCapped = Boolean(
      originalHdc !== null &&
        capHdc &&
        Number.isFinite(teamDiv?.maxHdc) &&
        originalHdc > teamDiv.maxHdc
    );
    const teamHdc = originalHdc === null ? null : isHdcCapped ? teamDiv.maxHdc : originalHdc;
    const strokesHdcInt = teamHdc === null ? 0 : Math.round(teamHdc);

    let played = 0;
    let parPlayed = 0;
    let rawGrossTotal = 0;
    let adjustedGrossTotal = 0;
    let liveNetTotal = 0;
    const teamHoleDetails = {};

    for (const hInfo of course.holes) {
      const hNum = hInfo.holeNumber;
      const rawStroke = scores[String(hNum)] || null;
      const strokesReceived =
        isPeoria || formatType === "stroke_sys36"
          ? 0
          : this.getHandicapStrokesOnHole(strokesHdcInt, hInfo.strokeIndex);
      if (!rawStroke) {
        teamHoleDetails[hNum] = {
          holeNumber: hNum,
          par: hInfo.par,
          rawGross: null,
          adjustedGross: null,
          netHoleScore: null,
          stablefordPoints: null
        };
        continue;
      }

      const capRes = this.applyMaxScoreCap(rawStroke, hInfo.par, strokesReceived, effectiveCapMode);
      const netHoleScore = capRes.adjustedGross - strokesReceived;
      played++;
      parPlayed += hInfo.par;
      rawGrossTotal += rawStroke;
      adjustedGrossTotal += capRes.adjustedGross;
      liveNetTotal += netHoleScore;

      teamHoleDetails[hNum] = {
        holeNumber: hNum,
        par: hInfo.par,
        rawGross: rawStroke,
        adjustedGross: capRes.adjustedGross,
        netHoleScore,
        stablefordPoints: this.calcStablefordPoints(rawStroke, hInfo.par, strokesReceived)
      };
    }

    const isFinished = played === 18;
    let teamNet = null;
    let teamNetToPar = null;
    let projectedTeamNet = null;

    if (played > 0) {
      if (isPeoria) {
        if (isFinished && peoriaReady && teamHdc !== null) {
          teamNet = Math.round((adjustedGrossTotal - teamHdc) * 10) / 10;
          teamNetToPar = Math.round((teamNet - course.totalPar) * 10) / 10;
          projectedTeamNet = teamNet;
        }
      } else if (isFinished) {
        // Mặc định KHÔNG cắt âm cho Giải Đồng Đội (`applyNegativeNetCut === false`)
        teamNet = adjustedGrossTotal - teamHdc;
        teamNetToPar = teamNet - course.totalPar;
        projectedTeamNet = teamNet;
      } else {
        teamNet = liveNetTotal;
        teamNetToPar = liveNetTotal - parPlayed;
        projectedTeamNet = course.totalPar + teamNetToPar;
      }
    }

    return {
      id: golferEval.id,
      name: golferEval.name,
      vga: golferEval.vga || "",
      club: String(golferEval.club || "").trim(),
      excluded: Boolean(golferEval.excluded === true),
      flightId: golferEval.flightId,
      flightNumber: golferEval.flightNumber,
      flightCode: golferEval.flightCode,
      flightName: golferEval.flightName,
      courseCombo: comboId,
      courseTotalPar: course.totalPar,
      countbackOrder: golferEval.countbackOrder || course.holeNumbers,
      holeDetails: teamHoleDetails,
      useSystem36: Boolean(golferEval.useSystem36),
      numericHdc: teamHdc,
      originalHdc,
      teamHdc,
      isHdcCapped,
      hdcCapNote: isHdcCapped ? `${originalHdc}→${teamHdc}` : "",
      teamDivisionCode: teamDiv.code,
      teamDivisionName: teamDiv.name,
      individualDivisionName: golferEval.divisionName || "",
      played,
      isFinished,
      state: golferEval.state || (played === 0 ? "upcoming" : isFinished ? "finished" : "live"),
      thruLabel: golferEval.thruLabel || "-",
      rawGrossTotal: played > 0 ? rawGrossTotal : null,
      adjustedGrossTotal: played > 0 ? adjustedGrossTotal : null,
      grossToParText: golferEval.grossToParText || "-",
      teamNet,
      teamNetToPar,
      projectedTeamNet,
      teamNetToParText: this.formatToPar(teamNetToPar, played),
      isCounted: false,
      role: golferEval.excluded ? "excluded" : played > 0 ? "dropped" : "upcoming",
      divisionRank: null
    };
  },

  evaluateTeamCompetition(allGolfers = [], settings = {}) {
    const teamConfig = normalizeTeamCompetitionConfig(settings?.teamCompetition);
    const divisions = teamConfig.divisions;
    const targetRosterPerDiv = teamConfig.rosterSizePerDivision;
    const countBestPerDiv = teamConfig.countBestPerDivision;
    const targetRosterTotal = divisions.length * targetRosterPerDiv;
    const targetCountedTotal = divisions.length * countBestPerDiv;

    if (!teamConfig.enabled) {
      return {
        enabled: false,
        config: teamConfig,
        divisions,
        targetRosterPerDiv,
        countBestPerDiv,
        targetRosterTotal,
        targetCountedTotal,
        teams: [],
        totalTeams: 0,
        totalAssignedGolfers: 0,
        unassignedClubMembers: [],
        warnings: []
      };
    }

    const { registry, hasExplicitFilter } = resolveClubRegistry(settings, allGolfers, teamConfig);
    const divByCode = new Map(divisions.map((d) => [d.code, d]));

    // Khởi tạo bucket cho từng đội (CLB)
    const teamBuckets = new Map();
    registry.forEach((clubEntry) => {
      const divMap = new Map();
      divisions.forEach((d) => divMap.set(d.code, []));
      teamBuckets.set(clubEntry.key, {
        ...clubEntry,
        divMembersMap: divMap
      });
    });

    const unassignedClubMembers = [];
    let totalAssignedGolfers = 0;

    (allGolfers || []).forEach((g) => {
      const tdCode = normalizeTeamDivisionCode(g?.teamDivision, divisions);
      if (!tdCode || !divByCode.has(tdCode)) return;
      const teamDiv = divByCode.get(tdCode);
      const clubName = String(g?.club || "").trim();
      const clubKey = normalizeSearchKey(clubName);

      if (!clubName || !clubKey) {
        unassignedClubMembers.push({
          id: g.id,
          name: g.name,
          flightName: g.flightName || "",
          teamDivisionCode: tdCode
        });
        return;
      }

      const bucket = teamBuckets.get(clubKey);
      if (!bucket) {
        if (hasExplicitFilter) return;
        return;
      }

      const memberEval = this.evaluateTeamMember(g, teamDiv, teamConfig, settings);
      bucket.divMembersMap.get(tdCode).push(memberEval);
      totalAssignedGolfers++;
    });

    // Chấm điểm từng đội & chọn Top K mỗi bảng
    const evaluatedTeams = Array.from(teamBuckets.values()).map((bucket) => {
      const divisionResults = [];
      const countedMembersAll = [];
      const allMembers = [];
      const teamWarnings = [];

      divisions.forEach((div) => {
        const rawMembers = bucket.divMembersMap.get(div.code) || [];
        const competing = rawMembers.filter((m) => !m.excluded);
        const excluded = rawMembers.filter((m) => m.excluded);

        competing.sort((a, b) => {
          const aHas = a.played > 0 && a.teamNetToPar !== null && a.teamHdc !== null ? 1 : 0;
          const bHas = b.played > 0 && b.teamNetToPar !== null && b.teamHdc !== null ? 1 : 0;
          if (aHas !== bHas) return bHas - aHas;
          if (!aHas && !bHas) {
            const aHdc = a.teamHdc === null ? Infinity : a.teamHdc;
            const bHdc = b.teamHdc === null ? Infinity : b.teamHdc;
            if (aHdc !== bHdc) return aHdc - bHdc;
            return String(a.name).localeCompare(String(b.name), "vi");
          }

          if (Math.abs(a.teamNetToPar - b.teamNetToPar) > 1e-6) return a.teamNetToPar - b.teamNetToPar;
          // Cùng Net To Par -> ưu tiên HDC đồng đội thấp hơn (có lợi cho Tổng HDC của đội theo Điều lệ II.1.4)
          if (Math.abs(a.teamHdc - b.teamHdc) > 1e-6) return a.teamHdc - b.teamHdc;
          if (a.isFinished !== b.isFinished) return a.isFinished ? -1 : 1;
          if (a.played !== b.played) return b.played - a.played;
          const cb = this.compareByCountback(a, b, "net", {
            ...settings,
            formatType: "stroke_net"
          });
          if (cb !== 0) return cb;
          return String(a.name).localeCompare(String(b.name), "vi");
        });

        let countedInDiv = 0;
        let divNetToPar = 0;
        let divOfficialNet = 0;
        let divProjectedNet = 0;
        let divTeamHdc = 0;
        let divFinishedCount = 0;
        let divCountedFinished = 0;

        const finalizedCompeting = competing.map((m, idx) => {
          if (m.isFinished) divFinishedCount++;
          const hasValidTeamScore = m.played > 0 && m.teamNetToPar !== null && m.teamHdc !== null;
          const qualifies = hasValidTeamScore && countedInDiv < countBestPerDiv;
          if (qualifies) {
            countedInDiv++;
            divNetToPar = round1(divNetToPar + m.teamNetToPar);
            divProjectedNet = round1(divProjectedNet + (m.projectedTeamNet ?? 0));
            if (m.isFinished && m.teamNet !== null) {
              divOfficialNet = round1(divOfficialNet + m.teamNet);
              divCountedFinished++;
            }
            divTeamHdc = round1(divTeamHdc + m.teamHdc);
          }
          const copy = {
            ...m,
            isCounted: qualifies,
            role: qualifies ? "counted" : hasValidTeamScore ? "dropped" : "upcoming",
            divisionRank: hasValidTeamScore ? idx + 1 : null
          };
          if (qualifies) countedMembersAll.push(copy);
          return copy;
        });

        const finalizedExcluded = excluded.map((m) => ({
          ...m,
          isCounted: false,
          role: "excluded",
          divisionRank: null
        }));

        const members = [...finalizedCompeting, ...finalizedExcluded];
        members.forEach((m) => allMembers.push(m));

        if (competing.length < targetRosterPerDiv) {
          teamWarnings.push(`${div.name}: mới gán ${competing.length}/${targetRosterPerDiv} VĐV`);
        } else if (competing.length > targetRosterPerDiv) {
          teamWarnings.push(`${div.name}: đang gán ${competing.length}/${targetRosterPerDiv} VĐV (dư ${competing.length - targetRosterPerDiv})`);
        }

        const isDivAllCountedFinished =
          countedInDiv === countBestPerDiv && divCountedFinished === countBestPerDiv;

        divisionResults.push({
          code: div.code,
          name: div.name,
          minHdc: div.minHdc,
          maxHdc: div.maxHdc,
          rosterCount: competing.length,
          targetRoster: targetRosterPerDiv,
          countedCount: countedInDiv,
          targetCounted: countBestPerDiv,
          finishedCount: divFinishedCount,
          countedFinishedCount: divCountedFinished,
          isAllCountedFinished: isDivAllCountedFinished,
          totalNetToPar: countedInDiv > 0 ? divNetToPar : null,
          totalNetToParText: countedInDiv > 0 ? this.formatToPar(divNetToPar, 1) : "-",
          totalOfficialNet: isDivAllCountedFinished ? divOfficialNet : null,
          totalProjectedNet: countedInDiv > 0 ? divProjectedNet : null,
          totalTeamHdc: countedInDiv > 0 ? divTeamHdc : null,
          members
        });
      });

      const activeMembers = allMembers.filter((m) => !m.excluded);
      const rosterCount = activeMembers.length;
      const countedTotal = countedMembersAll.length;
      const finishedMembersCount = activeMembers.filter((m) => m.isFinished).length;
      const liveMembersCount = activeMembers.filter((m) => m.state === "live").length;
      const countedFinishedCount = countedMembersAll.filter((m) => m.isFinished).length;
      const isAllCountedFinished =
        countedTotal === targetCountedTotal && countedFinishedCount === targetCountedTotal;
      const isFullRosterFinished = rosterCount > 0 && finishedMembersCount === rosterCount;

      const totalNetToPar =
        countedTotal > 0 ? round1(countedMembersAll.reduce((sum, m) => sum + m.teamNetToPar, 0)) : null;
      const totalProjectedNet =
        countedTotal > 0 ? round1(countedMembersAll.reduce((sum, m) => sum + m.projectedTeamNet, 0)) : null;
      const totalOfficialNet = isAllCountedFinished
        ? round1(countedMembersAll.reduce((sum, m) => sum + m.teamNet, 0))
        : null;
      const totalTeamHdc =
        countedTotal > 0 ? round1(countedMembersAll.reduce((sum, m) => sum + m.teamHdc, 0)) : null;

      const state =
        countedTotal === 0
          ? "upcoming"
          : isFullRosterFinished
            ? "finished"
            : "live";

      const progressLabel =
        rosterCount === 0
          ? "Chưa gán VĐV"
          : isFullRosterFinished
            ? `Hoàn thành (${finishedMembersCount}/${rosterCount})`
            : countedTotal === 0
              ? `Chưa đấu (0/${rosterCount})`
              : `Xong ${finishedMembersCount}/${rosterCount} • Tính ${countedTotal}/${targetCountedTotal}`;

      return {
        clubKey: bucket.key,
        clubName: bucket.name,
        logoUrl: bucket.logoUrl,
        order: bucket.order,
        rosterCount,
        targetRosterTotal,
        countedTotal,
        targetCountedTotal,
        finishedMembersCount,
        liveMembersCount,
        countedFinishedCount,
        isAllCountedFinished,
        isFullRosterFinished,
        state,
        progressLabel,
        totalNetToPar,
        totalNetToParText: countedTotal > 0 ? this.formatToPar(totalNetToPar, 1) : "-",
        totalOfficialNet,
        totalProjectedNet,
        totalTeamHdc,
        divisions: divisionResults,
        countedMembers: countedMembersAll,
        allMembers,
        warnings: teamWarnings,
        rank: null,
        rankLabel: "-",
        isTied: false,
        needsDrawLot: false,
        tieBreakNote: "",
        award: null
      };
    });

    // Sắp xếp thứ hạng các Đội theo Điều lệ II.1.4 & II.1.5
    const compareTeams = (a, b) => {
      const aHas = a.countedTotal > 0 ? 1 : 0;
      const bHas = b.countedTotal > 0 ? 1 : 0;
      if (aHas !== bHas) return bHas - aHas;
      if (!aHas && !bHas) return a.order - b.order;

      // Đội có nhiều VĐV đã tính điểm hơn (VD 9/9 vs 6/9) luôn xếp trên
      if (a.countedTotal !== b.countedTotal) return b.countedTotal - a.countedTotal;

      // Khi cả hai đội đều hoàn thành đủ 9/9 VĐV -> so trực tiếp Tổng Net chính thức (trên sân Par 72 trùng tuyệt đối Net To Par)
      if (
        a.isAllCountedFinished &&
        b.isAllCountedFinished &&
        Math.abs(a.totalOfficialNet - b.totalOfficialNet) > 1e-6
      ) {
        return a.totalOfficialNet - b.totalOfficialNet;
      }

      // Trong lúc đang Live (hoặc khi chưa xong 18 hố) -> so Tổng Net so với Par (+/- Par) của Top 9
      if (Math.abs(a.totalNetToPar - b.totalNetToPar) > 1e-6) {
        return a.totalNetToPar - b.totalNetToPar;
      }

      // Điều lệ II.1.4: Nếu bằng điểm Net -> đội có tổng HDC sân của 09 VĐV tính điểm thấp hơn thắng
      if (Math.abs(a.totalTeamHdc - b.totalTeamHdc) > 1e-6) {
        return a.totalTeamHdc - b.totalTeamHdc;
      }

      // Điều lệ II.1.5: Bằng cả Tổng Net và Tổng HDC -> đồng hạng (Bốc thăm), giữ thứ tự ổn định
      return a.order - b.order;
    };

    evaluatedTeams.sort(compareTeams);

    // Gán hạng, nhận diện phân xử hòa theo Tổng HDC hoặc Hòa tuyệt đối (Bốc thăm)
    const areExactDrawLotTie = (a, b) => {
      if (!a || !b || a.countedTotal <= 0 || b.countedTotal <= 0) return false;
      if (a.countedTotal !== b.countedTotal) return false;
      const sameScore =
        a.isAllCountedFinished && b.isAllCountedFinished
          ? Math.abs(a.totalOfficialNet - b.totalOfficialNet) <= 1e-6
          : Math.abs(a.totalNetToPar - b.totalNetToPar) <= 1e-6;
      return sameScore && Math.abs(a.totalTeamHdc - b.totalTeamHdc) <= 1e-6;
    };

    const samePrimaryScore = (a, b) => {
      if (!a || !b || a.countedTotal <= 0 || b.countedTotal <= 0) return false;
      if (a.countedTotal !== b.countedTotal) return false;
      return a.isAllCountedFinished && b.isAllCountedFinished
        ? Math.abs(a.totalOfficialNet - b.totalOfficialNet) <= 1e-6
        : Math.abs(a.totalNetToPar - b.totalNetToPar) <= 1e-6;
    };

    let prevTeam = null;
    evaluatedTeams.forEach((team, idx) => {
      if (team.countedTotal <= 0) {
        team.rank = null;
        team.rankLabel = "-";
        return;
      }
      if (prevTeam && areExactDrawLotTie(prevTeam, team)) {
        team.rank = prevTeam.rank;
        team.isTied = true;
        team.needsDrawLot = true;
        prevTeam.isTied = true;
        prevTeam.needsDrawLot = true;
      } else {
        team.rank = idx + 1;
      }
      prevTeam = team;
    });

    evaluatedTeams.forEach((team, idx) => {
      if (team.rank === null) return;
      team.rankLabel = team.isTied ? `T${team.rank}` : String(team.rank);

      if (team.needsDrawLot) {
        team.tieBreakNote = "Bằng Tổng Net & Tổng HDC — Xét bốc thăm (Điều lệ II.1.5)";
      } else {
        const nextTeam = evaluatedTeams[idx + 1];
        const prev = evaluatedTeams[idx - 1];
        if (nextTeam && samePrimaryScore(team, nextTeam) && team.totalTeamHdc < nextTeam.totalTeamHdc) {
          team.tieBreakNote = `Thắng ${nextTeam.clubName} nhờ Tổng HDC thấp hơn (${team.totalTeamHdc} so với ${nextTeam.totalTeamHdc})`;
        } else if (prev && samePrimaryScore(prev, team) && team.totalTeamHdc > prev.totalTeamHdc) {
          team.tieBreakNote = `Xếp sau ${prev.clubName} do Tổng HDC cao hơn (${team.totalTeamHdc} so với ${prev.totalTeamHdc})`;
        }
      }

      team.award = getAwardMetaForRank(team.rank, team.isTied, team.needsDrawLot, evaluatedTeams.length);
    });

    const globalWarnings = [];
    if (unassignedClubMembers.length > 0) {
      globalWarnings.push(
        `Có ${unassignedClubMembers.length} VĐV đã đánh dấu Đồng đội nhưng chưa điền tên CLB / Đội.`
      );
    }

    return {
      enabled: true,
      config: teamConfig,
      divisions,
      targetRosterPerDiv,
      countBestPerDiv,
      targetRosterTotal,
      targetCountedTotal,
      teams: evaluatedTeams,
      totalTeams: evaluatedTeams.length,
      totalAssignedGolfers,
      unassignedClubMembers,
      warnings: globalWarnings
    };
  }
};
