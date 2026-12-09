import { describe, it, expect, beforeEach } from "vitest";
import { getCourseData } from "../js/config/courses.js";
import { StrokePlayEngine } from "../js/engines/stroke-play-engine.js";
import { DataService } from "../js/services/data-service.js";
import { ExcelService } from "../js/services/excel-service.js";
import { clonePlayerMeta, diffPlayerMeta } from "../js/ui/admin/score-entry-model.js";
import {
  resolveExportOptions,
  buildOfficialExportModel,
  buildOfficialDocxBytes,
  renderOfficialExportPreviewHtml,
  readZipTextEntries
} from "../js/services/official-export-service.js";

function makeFullScoresBC(grossTarget) {
  const course = getCourseData("BC");
  const scores = {};
  const delta = grossTarget - course.totalPar; // Par 72
  const basePerHole = Math.trunc(delta / 18);
  let rem = delta - basePerHole * 18;
  course.holes.forEach((h) => {
    let extra = basePerHole;
    if (rem > 0) {
      extra += 1;
      rem -= 1;
    } else if (rem < 0) {
      extra -= 1;
      rem += 1;
    }
    scores[String(h.holeNumber)] = Math.max(1, h.par + extra);
  });
  return scores;
}

function makePartialScoresBC(holesCount, netDeltaToPar, teamHdc) {
  const course = getCourseData("BC");
  const scores = {};
  let rem = netDeltaToPar;
  for (let i = 0; i < holesCount; i++) {
    const h = course.holes[i];
    const strokesRec = StrokePlayEngine.getHandicapStrokesOnHole(teamHdc, h.strokeIndex);
    // Để netHoleScore - par = deltaHole -> gross = par + strokesRec + deltaHole
    let deltaHole = 0;
    if (i === holesCount - 1) {
      deltaHole = rem;
    } else if (rem > 0) {
      deltaHole = 1;
      rem -= 1;
    } else if (rem < 0) {
      deltaHole = -1;
      rem += 1;
    }
    scores[String(h.holeNumber)] = Math.max(1, h.par + strokesRec + deltaHole);
  }
  return scores;
}

function buildLadiesThreeClubsTournament({ teamEnabled = true } = {}) {
  const mkTeamPlayers = (prefix, club, specByDiv) => {
    const players = [];
    const scores = {};
    let idx = 1;
    for (const [divCode, entries] of Object.entries(specByDiv)) {
      for (const [hdc, gross] of entries) {
        const id = `${prefix}_${divCode}_${idx++}`;
        players.push({
          id,
          name: `${club} ${divCode}${idx - 1}`,
          vga: `VGA${prefix}${idx}`,
          club,
          hdc,
          divisionId: "",
          teamDivision: divCode
        });
        scores[id] = makeFullScoresBC(gross);
      }
    }
    return { players, scores };
  };

  // Hải Phòng:
  // A (0-14): HDC 10(G82=>N72), 12(G83=>N71), 20 đánh vượt bảng A trần 14 (G86=>N72), 14(G92=>N78 bỏ) -> Top 3 Net = 71+72+72 = 215, HDC = 12+10+14 = 36
  // B (15-20): HDC 16(G88=>N72), 18(G89=>N71), 19(G91=>N72), 20(G98=>N78 bỏ) -> Top 3 Net = 71+72+72 = 215, HDC = 18+16+19 = 53
  // C (21-26): HDC 24(G88=>N64, không cắt âm!), 22(G94=>N72), 25(G97=>N72), 26(G105=>N79 bỏ) -> Top 3 Net = 64+72+72 = 208, HDC = 24+22+25 = 71
  // Tổng HP (Top 9) = 215 + 215 + 208 = 638, Tổng HDC = 36 + 53 + 71 = 160
  const hp = mkTeamPlayers("hp", "Hải Phòng", {
    A: [[10, 82], [12, 83], [20, 86], [14, 92]],
    B: [[16, 88], [18, 89], [19, 91], [20, 98]],
    C: [[24, 88], [22, 94], [25, 97], [26, 105]]
  });

  // Hà Nội: Tổng Top 9 Net = 648, Tổng HDC = 150
  const hn = mkTeamPlayers("hn", "Hà Nội", {
    A: [[8, 80], [10, 82], [12, 84], [14, 95]],     // 72 + 72 + 72 = 216, HDC = 30
    B: [[15, 87], [17, 89], [18, 90], [20, 99]],    // 72 + 72 + 72 = 216, HDC = 50
    C: [[22, 94], [23, 95], [25, 97], [26, 104]]    // 72 + 72 + 72 = 216, HDC = 70
  });

  // Quảng Ninh: Bằng Tổng Net 648 với Hà Nội nhưng Tổng HDC cao hơn (162 > 150) -> Hạng Ba (Hà Nội thắng tie-break HDC!)
  const qn = mkTeamPlayers("qn", "Quảng Ninh", {
    A: [[12, 84], [13, 85], [14, 86], [14, 96]],    // 72 + 72 + 72 = 216, HDC = 39
    B: [[18, 90], [19, 91], [20, 92], [20, 100]],   // 72 + 72 + 72 = 216, HDC = 57
    C: [[21, 93], [22, 94], [23, 95], [26, 106]]    // 72 + 72 + 72 = 216, HDC = 66
  });

  // Dự bị & Khách mời (KHÔNG đánh dấu teamDivision) đánh cực thấp (Net 60) -> tuyệt đối không được tính vào bảng Đồng Đội!
  const extras = {
    id: "fl_extra",
    flightNumber: 10,
    flightName: "Flight Khách Mời & Dự Bị",
    pin: "9010",
    courseCombo: "BC",
    startHole: 10,
    players: [
      { id: "extra_qn_sub", name: "Quảng Ninh Dự Bị", club: "Quảng Ninh", hdc: 20, divisionId: "", teamDivision: "" },
      { id: "extra_guest", name: "Khách Mời VIP", club: "", hdc: 18, divisionId: "", teamDivision: "" }
    ],
    scores: {
      extra_qn_sub: makeFullScoresBC(80), // Net 60 nhưng không thuộc đội hình 12 VĐV!
      extra_guest: makeFullScoresBC(78)
    }
  };

  const makeFlightsFromClub = (clubData, startFlightNum, pinBase) => {
    const out = [];
    for (let i = 0; i < clubData.players.length; i += 4) {
      const chunk = clubData.players.slice(i, i + 4);
      const flScores = {};
      chunk.forEach((p) => {
        flScores[p.id] = clubData.scores[p.id];
      });
      const n = startFlightNum + i / 4;
      out.push({
        id: `fl_${String(n).padStart(2, "0")}`,
        flightNumber: n,
        flightName: `Flight ${String(n).padStart(2, "0")}`,
        pin: String(pinBase + n),
        courseCombo: "BC",
        startHole: 10,
        players: chunk,
        scores: flScores
      });
    }
    return out;
  };

  return DataService.normalizeTournament({
    schemaVersion: 6,
    storageLayout: "sharded_v2",
    settings: {
      name: "VÔ ĐỊCH GOLF NỮ HẢI PHÒNG – HÀ NỘI – QUẢNG NINH 2026",
      subtitle: "Dragon Golf Links • 10/12/2026 • Đường B-C",
      startDate: "2026-12-10",
      endDate: "2026-12-10",
      adminPin: "SECRET_8386",
      formatType: "stroke_net",
      courseCombo: "BC",
      activeCourseCombos: ["BC"],
      maxScoreCap: "none",
      countbackRule: "9_6_3_1",
      divisions: [
        { id: "div_a", name: "A", minHdc: 0, maxHdc: 14, negCutLimit: -3 },
        { id: "div_b", name: "B", minHdc: 15, maxHdc: 20, negCutLimit: -3 },
        { id: "div_c", name: "C", minHdc: 21, maxHdc: 36, negCutLimit: -3 }
      ],
      prizeConfig: {
        enableBestGross: true,
        enableBestNet: true,
        divisionPrizesCount: 3,
        preferLowerHdcOnTie: true
      },
      clubs: [
        { id: "club_hp", name: "Hải Phòng", logoUrl: "" },
        { id: "club_hn", name: "Hà Nội", logoUrl: "" },
        { id: "club_qn", name: "Quảng Ninh", logoUrl: "" }
      ],
      teamCompetition: {
        enabled: teamEnabled,
        title: "Giải Đồng Đội",
        rosterSizePerDivision: 4,
        countBestPerDivision: 3,
        applyNegativeNetCut: false,
        capHdcToDivisionMax: true,
        divisions: [
          { code: "A", name: "Bảng A", minHdc: 0, maxHdc: 14 },
          { code: "B", name: "Bảng B", minHdc: 15, maxHdc: 20 },
          { code: "C", name: "Bảng C", minHdc: 21, maxHdc: 26 }
        ],
        participatingClubs: ["Hải Phòng", "Hà Nội", "Quảng Ninh"]
      },
      resultStatus: "OFFICIAL",
      resultStatusUpdatedAt: new Date(2026, 11, 10, 17, 30, 0).getTime()
    },
    flights: [
      ...makeFlightsFromClub(hp, 1, 1800),
      ...makeFlightsFromClub(hn, 4, 1800),
      ...makeFlightsFromClub(qn, 7, 1800),
      extras
    ]
  });
}

describe("Giải Đồng Đội (Stroke Play Team Competition — Điều lệ HP–HN–QN 2026)", () => {
  beforeEach(() => {
    DataService.mode = "local";
    DataService.tournamentSlug = "test-team-comp";
    DataService.setClientContext({ adminUnlocked: true });
  });

  it("1. Opt-in an toàn: khi tắt Giải Đồng Đội, không kích hoạt và không ảnh hưởng bảng cá nhân", () => {
    const t = buildLadiesThreeClubsTournament({ teamEnabled: false });
    const ev = StrokePlayEngine.evaluateTournament(t);

    expect(ev.teamCompetition.enabled).toBe(false);
    expect(ev.teamCompetition.teams).toEqual([]);
    expect(ev.totalGolfers).toBe(38);
    expect(resolveExportOptions(t).includeTeamCompetition).toBe(false);
  });

  it("2. Tính đúng Top 3/4 mỗi bảng (9 VĐV), áp trần HDC vượt bảng, không cắt âm đồng đội và không đụng bảng cá nhân", () => {
    const t = buildLadiesThreeClubsTournament({ teamEnabled: true });
    const ev = StrokePlayEngine.evaluateTournament(t);
    const tc = ev.teamCompetition;

    expect(tc.enabled).toBe(true);
    expect(tc.totalTeams).toBe(3);
    expect(tc.totalAssignedGolfers).toBe(36); // Dự bị & Khách mời KHÔNG bị tính vào Đồng Đội

    // Thứ hạng: 1. Hải Phòng (638) -> 2. Hà Nội (648, HDC 150) -> 3. Quảng Ninh (648, HDC 162)
    expect(tc.teams.map((x) => x.clubName)).toEqual(["Hải Phòng", "Hà Nội", "Quảng Ninh"]);

    const hpTeam = tc.teams[0];
    expect(hpTeam.rank).toBe(1);
    expect(hpTeam.totalOfficialNet).toBe(638);
    expect(hpTeam.totalTeamHdc).toBe(160);
    expect(hpTeam.countedTotal).toBe(9);
    expect(hpTeam.rosterCount).toBe(12);
    expect(hpTeam.award.code).toBe("TEAM_CHAMPION");

    // Kiểm tra VĐV đánh vượt bảng (Điều lệ II.1.3): HDC 20 đánh bảng A đồng đội (trần 14) với Gross 86
    const hpDivA = hpTeam.divisions.find((d) => d.code === "A");
    const cappedMember = hpDivA.members.find((m) => m.originalHdc === 20);
    expect(cappedMember).toBeTruthy();
    expect(cappedMember.isHdcCapped).toBe(true);
    expect(cappedMember.teamHdc).toBe(14);
    expect(cappedMember.teamNet).toBe(72); // 86 - 14 = 72
    expect(cappedMember.isCounted).toBe(true);

    // Kiểm tra trên Bảng Cá Nhân: chính VĐV đó vẫn dùng HDC gốc 20, bảng B cá nhân, Net 66 bị cắt âm -3 => 69!
    const indivSamePlayer = ev.netLeaderboard.find((g) => g.id === cappedMember.id);
    expect(indivSamePlayer.effectiveHdc).toBe(20);
    expect(indivSamePlayer.divisionId).toBe("div_b");
    expect(indivSamePlayer.rawNet).toBe(66);
    expect(indivSamePlayer.officialNet).toBe(69); // Cắt âm -3 cá nhân vẫn chạy nguyên vẹn

    // Kiểm tra VĐV bảng C (HDC 24, Gross 88): Đồng Đội KHÔNG cắt âm (Net 64), Cá Nhân có cắt âm (Net 69)
    const hpDivC = hpTeam.divisions.find((d) => d.code === "C");
    const noCutMember = hpDivC.members.find((m) => m.originalHdc === 24);
    expect(noCutMember.teamNet).toBe(64);
    const indivNoCut = ev.netLeaderboard.find((g) => g.id === noCutMember.id);
    expect(indivNoCut.officialNet).toBe(69);

    // Kiểm tra người thứ 4 mỗi bảng bị đánh dấu Bỏ điểm (dropped)
    expect(hpDivA.members.filter((m) => m.role === "counted")).toHaveLength(3);
    expect(hpDivA.members.filter((m) => m.role === "dropped")).toHaveLength(1);

    // Kiểm tra phân xử hòa Tổng Net = 648 giữa Hà Nội (HDC 150) vs Quảng Ninh (HDC 162) — Điều lệ II.1.4
    const hnTeam = tc.teams[1];
    const qnTeam = tc.teams[2];
    expect(hnTeam.rank).toBe(2);
    expect(qnTeam.rank).toBe(3);
    expect(hnTeam.totalOfficialNet).toBe(648);
    expect(qnTeam.totalOfficialNet).toBe(648);
    expect(hnTeam.totalTeamHdc).toBe(150);
    expect(qnTeam.totalTeamHdc).toBe(162);
    expect(hnTeam.tieBreakNote).toContain("Tổng HDC thấp hơn");
    expect(hnTeam.needsDrawLot).toBe(false);
  });

  it("3. Điều lệ II.1.5: Hòa cả Tổng Net và Tổng HDC 9 VĐV -> Đồng hạng & ghi chú Bốc thăm", () => {
    const t = DataService.normalizeTournament({
      settings: {
        name: "Test Hòa Tuyệt Đối",
        formatType: "stroke_net",
        courseCombo: "BC",
        maxScoreCap: "none",
        clubs: [
          { id: "c1", name: "Hải Phòng", logoUrl: "" },
          { id: "c2", name: "Hà Nội", logoUrl: "" }
        ],
        teamCompetition: {
          enabled: true,
          rosterSizePerDivision: 2,
          countBestPerDivision: 1,
          divisions: [
            { code: "A", name: "Bảng A", minHdc: 0, maxHdc: 14 }
          ]
        }
      },
      flights: [
        {
          id: "fl_1",
          flightNumber: 1,
          flightName: "Flight 01",
          courseCombo: "BC",
          players: [
            { id: "hp1", name: "HP 1", club: "Hải Phòng", hdc: 12, teamDivision: "A" },
            { id: "hn1", name: "HN 1", club: "Hà Nội", hdc: 12, teamDivision: "A" }
          ],
          scores: {
            hp1: makeFullScoresBC(84), // Net 72, HDC 12
            hn1: makeFullScoresBC(84)  // Net 72, HDC 12
          }
        }
      ]
    });

    const ev = StrokePlayEngine.evaluateTournament(t);
    const [t1, t2] = ev.teamCompetition.teams;
    expect(t1.rank).toBe(1);
    expect(t2.rank).toBe(1);
    expect(t1.rankLabel).toBe("T1");
    expect(t2.rankLabel).toBe("T1");
    expect(t1.needsDrawLot).toBe(true);
    expect(t2.needsDrawLot).toBe(true);
    expect(t1.award.label).toContain("BỐC THĂM");
  });

  it("4. Xếp hạng Live (chưa xong 18 hố): so sánh công bằng theo Tổng Net so với Par (+/- Par)", () => {
    const t = DataService.normalizeTournament({
      settings: {
        name: "Test Live Team",
        formatType: "stroke_net",
        courseCombo: "BC",
        maxScoreCap: "none",
        clubs: [
          { id: "c1", name: "Hải Phòng", logoUrl: "" },
          { id: "c2", name: "Hà Nội", logoUrl: "" }
        ],
        teamCompetition: {
          enabled: true,
          rosterSizePerDivision: 2,
          countBestPerDivision: 1,
          divisions: [{ code: "A", name: "Bảng A", minHdc: 0, maxHdc: 14 }]
        }
      },
      flights: [
        {
          id: "fl_live",
          flightNumber: 1,
          flightName: "Flight Live",
          courseCombo: "BC",
          players: [
            { id: "hp1", name: "HP Live", club: "Hải Phòng", hdc: 12, teamDivision: "A" },
            { id: "hn1", name: "HN Live", club: "Hà Nội", hdc: 12, teamDivision: "A" }
          ],
          scores: {
            hp1: makePartialScoresBC(10, -2, 12), // Đánh 10 hố, Net -2 so với Par -> tạm 70
            hn1: makePartialScoresBC(15, 3, 12)   // Đánh 15 hố, Net +3 so với Par -> tạm 75
          }
        }
      ]
    });

    const ev = StrokePlayEngine.evaluateTournament(t);
    expect(ev.teamCompetition.teams[0].clubName).toBe("Hải Phòng");
    expect(ev.teamCompetition.teams[0].totalNetToPar).toBe(-2);
    expect(ev.teamCompetition.teams[0].totalNetToParText).toBe("-2");
    expect(ev.teamCompetition.teams[0].totalOfficialNet).toBeNull();
    expect(ev.teamCompetition.teams[1].clubName).toBe("Hà Nội");
    expect(ev.teamCompetition.teams[1].totalNetToPar).toBe(3);
  });

  it("5. Excel Import đọc cột 'Đồng Đội (A/B/C)' (kể cả 'X' auto), cảnh báo vượt bảng & bảo toàn teamDivision qua batchUpdate + score-entry", async () => {
    const baseTournament = buildLadiesThreeClubsTournament({ teamEnabled: true });
    const rows = [
      ["Nhóm (Flight)", "Cụm Sân", "Giờ Tee-off", "Hố Xuất Phát", "Mã PIN", "Họ và Tên Golfer", "Mã VGA", "HDC Sân", "Bảng Đấu", "CLB / Đội", "Đồng Đội (A/B/C)"],
      ["Flight 01", "BC", "12:00", 10, "1801", "Nguyễn Thị A", "VGA01", 20, "B", "Hải Phòng", "A"],
      ["Flight 01", "BC", "12:00", 10, "1801", "Trần Thị B", "VGA02", 18, "B", "Hải Phòng", "X"],
      ["Flight 01", "BC", "12:00", 10, "1801", "Lê Thị Dự Bị", "VGA03", 16, "B", "Hải Phòng", ""]
    ];

    const parsed = ExcelService.validateAndParseRows(rows, baseTournament);
    expect(parsed.valid).toBe(true);
    const flPlayers = parsed.flights[0].players;
    expect(flPlayers[0].teamDivision).toBe("A"); // Vượt bảng A
    expect(flPlayers[1].teamDivision).toBe("B"); // 'X' tự suy theo HDC 18 -> B (15-20)
    expect(flPlayers[2].teamDivision).toBe("");  // Để trống -> không thuộc đội hình đồng đội
    expect(parsed.teamRosterSummary.totalAssigned).toBe(2);
    expect(parsed.warnings.some((w) => w.includes("áp trần HDC 14"))).toBe(true);

    // Kiểm tra score-entry-model giữ nguyên teamDivision khi sửa tên/OB
    const cloned = clonePlayerMeta(baseTournament.flights[0]);
    expect(cloned[0].teamDivision).toBe("A");
    const edited = cloned.map((p, idx) => (idx === 0 ? { ...p, excluded: true } : p));
    const diff = diffPlayerMeta(baseTournament.flights[0].players, edited, cloned);
    expect(diff.updatedPlayers[0].teamDivision).toBe("A");

    // Kiểm tra batchUpdateFlightTeamDivisions chặn an toàn khi giải đã chốt OFFICIAL
    DataService._currentData = JSON.parse(JSON.stringify(baseTournament));
    await expect(
      DataService.batchUpdateFlightTeamDivisions({ extra_qn_sub: "B" })
    ).rejects.toThrow(/OFFICIAL/);

    // Khi giải đang LIVE -> thay VĐV dự bị thành công và giữ nguyên 100% điểm các hố!
    DataService._currentData.settings.resultStatus = "LIVE";
    const beforeScoreHole10 = DataService._currentData.flights[9].scores.extra_qn_sub["10"];
    const res = await DataService.batchUpdateFlightTeamDivisions({
      extra_qn_sub: "B",
      qn_B_5: ""
    });
    expect(res.changedPlayers).toBe(2);
    const updatedExtraFlight = DataService._currentData.flights.find((f) => f.id === "fl_extra");
    const subPlayer = updatedExtraFlight.players.find((p) => p.id === "extra_qn_sub");
    expect(subPlayer.teamDivision).toBe("B");
    expect(updatedExtraFlight.scores.extra_qn_sub["10"]).toBe(beforeScoreHole10);
  });

  it("6. Xuất Word (.docx) & Xem trước A4: Bảng Đồng Đội xuất hiện SAU các bảng cá nhân và không lộ PIN", () => {
    const t = buildLadiesThreeClubsTournament({ teamEnabled: true });
    const opts = resolveExportOptions(t, {
      includeTechnicalPrizes: true,
      includeMainPrizes: true,
      includeDivisionLeaderboards: true,
      includeScorecards: false
    });
    expect(opts.includeTeamCompetition).toBe(true);

    const model = buildOfficialExportModel(t, null, opts);
    expect(model.teamCompetition?.enabled).toBe(true);
    expect(model.teamCompetition.standings).toHaveLength(3);
    expect(model.teamCompetition.standings[0].clubName).toBe("Hải Phòng");
    expect(model.teamCompetition.standings[0].totalNetText).toBe("638");

    // 1. Kiểm tra HTML Preview: thứ tự Giải Kỹ Thuật -> Giải Thưởng Chính -> Bảng Xếp Hạng Theo Bảng Đấu -> KẾT QUẢ GIẢI ĐỒNG ĐỘI
    const previewHtml = renderOfficialExportPreviewHtml(model, opts);
    const idxTech = previewHtml.indexOf("GIẢI KỸ THUẬT");
    const idxMain = previewHtml.indexOf("GIẢI THƯỞNG CHÍNH");
    const idxDivs = previewHtml.indexOf("BẢNG XẾP HẠNG THEO BẢNG ĐẤU");
    const idxTeam = previewHtml.indexOf("KẾT QUẢ GIẢI ĐỒNG ĐỘI");

    expect(idxTech).toBeGreaterThan(-1);
    expect(idxMain).toBeGreaterThan(idxTech);
    expect(idxDivs).toBeGreaterThan(idxMain);
    expect(idxTeam).toBeGreaterThan(idxDivs); // Bảng Đồng Đội đặt SAU các bảng cá nhân!
    expect(previewHtml).toContain("638");
    expect(previewHtml).toContain("14* (20→14)");
    expect(previewHtml).toContain("Bỏ điểm");
    expect(previewHtml).not.toContain("SECRET_8386");

    // 2. Kiểm tra file Word (.docx) thực tế sau khi đóng gói ZIP
    const docxBytes = buildOfficialDocxBytes(model, opts);
    const entries = readZipTextEntries(docxBytes);
    const docXml = entries.get("word/document.xml") || "";

    const xmlIdxMain = docXml.indexOf("GIẢI THƯỞNG CHÍNH");
    const xmlIdxDivs = docXml.indexOf("BẢNG XẾP HẠNG THEO BẢNG ĐẤU");
    const xmlIdxTeam = docXml.indexOf("KẾT QUẢ GIẢI ĐỒNG ĐỘI");

    expect(xmlIdxMain).toBeGreaterThan(-1);
    expect(xmlIdxDivs).toBeGreaterThan(xmlIdxMain);
    expect(xmlIdxTeam).toBeGreaterThan(xmlIdxDivs); // Đúng vị trí SAU các bảng cá nhân trong file Word!
    expect(docXml).toContain("Hải Phòng");
    expect(docXml).toContain("638");
    expect(docXml).toContain("14* (20→14)");
    expect(docXml).toContain("Tính điểm");
    expect(docXml).toContain("Bỏ điểm");
    expect(docXml).not.toContain("SECRET_8386");
    expect(docXml).not.toContain("9010");
  });
});
