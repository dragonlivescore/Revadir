import { describe, it, expect, vi, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

import { getCourseData } from "../js/config/courses.js";
import { StrokePlayEngine } from "../js/engines/stroke-play-engine.js";
import { calculatePeoriaHandicap } from "../js/engines/stroke-play/peoria.js";
import { MatchPlayEngine } from "../js/engines/match-play-engine.js";
import { ExcelService } from "../js/services/excel-service.js";
import { normalizeTeeTimeCell } from "../js/services/excel/schema.js";
import { buildHtmlResultReport } from "../js/services/export/html-report.js";
import { buildOfficialExportModel } from "../js/services/export/official-model.js";
import { DataService } from "../js/services/data-service.js";
import { backupToolsMixin } from "../js/app/backup-tools.js";

function makeFullScores(comboId, delta = 1) {
  const course = getCourseData(comboId);
  const scores = {};
  for (const h of course.holes) {
    scores[String(h.holeNumber)] = h.par + delta;
  }
  return scores;
}

describe("Wave 4 — Đợt 2 Regression Tests", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("#7: Smart Roster KHÔNG dừng sớm khi gặp họ 'Tống Công ...' / 'Tống Sơ ...'", () => {
    const rows = [
      ["Flight", "Họ và Tên", "HDC", "CLB"],
      ["Flight 01", "Nguyễn Văn An", "12", "CLB A"],
      ["Flight 01", "Tống Công Minh", "15", "CLB A"],
      ["Flight 01", "Tống Sơ Hùng", "18", "CLB B"],
      ["Flight 02", "Trần Quốc Bảo", "10", "CLB B"],
      ["", "Tổng cộng: 4 golfer", "", ""]
    ];
    const session = ExcelService.createSmartRosterSession(
      { fileName: "tong.xlsx", sheets: [{ name: "Sheet1", rows }] },
      { settings: { formatType: "stroke_net", courseCombo: "AB" } }
    );
    const parsed = ExcelService.parseSmartRosterSession(session, {
      settings: { formatType: "stroke_net", courseCombo: "AB" }
    });
    const names = (parsed.flights || []).flatMap((f) => f.players.map((p) => p.name));
    expect(names).toEqual(["Nguyễn Văn An", "Tống Công Minh", "Tống Sơ Hùng", "Trần Quốc Bảo"]);
  });

  it("#8: Giải Đồng Đội tính đúng HDC cho Double Peoria (không bị 0) và System 36 (dùng sys36Hdc)", () => {
    // A. Double Peoria (12 hố ẩn, over +12 trên 12 hố -> HDC = 12 * 1.5 * 0.8 = 14.4)
    const course = getCourseData("AB");
    const hidden12 = course.holeNumbers.slice(0, 12);
    const peoriaScores = {};
    course.holes.forEach((h, idx) => {
      peoriaScores[String(h.holeNumber)] = h.par + (idx < 12 ? 1 : 0);
    });
    const tPeoria = {
      settings: {
        name: "Peoria Team",
        formatType: "stroke_double_peoria",
        courseCombo: "AB",
        peoriaConfig: {
          hiddenHoleCount: 12,
          autoMultiplier: true,
          allowancePct: 80,
          roundingMode: "decimal_1",
          minHdc: 0,
          maxHdc: 36,
          hiddenHolesByCombo: { AB: hidden12 }
        },
        teamCompetition: {
          enabled: true,
          rosterSizePerDivision: 1,
          countBestPerDivision: 1,
          divisions: [{ code: "A", name: "Bảng A", minHdc: 0, maxHdc: 36 }]
        }
      },
      flights: [
        {
          id: "fl_1",
          flightNumber: 1,
          courseCombo: "AB",
          players: [{ id: "p1", name: "Golfer Peoria", club: "CLB X", teamDivision: "A", hdc: "" }],
          scores: { p1: peoriaScores }
        }
      ]
    };
    const evPeoria = StrokePlayEngine.evaluateTournament(tPeoria);
    const peoriaMember = evPeoria.teamCompetition.teams[0].countedMembers[0];
    expect(peoriaMember.originalHdc).toBe(14.4);
    expect(peoriaMember.teamHdc).toBe(14.4);
    expect(peoriaMember.teamNet).toBe(84 - 14.4);

    // Nếu mới đánh dở 9 hố ở Peoria -> teamNet = null (không tính Net giả với HDC 0)
    const partialScores = { "1": 5, "2": 5, "3": 4 };
    const tPeoriaPartial = structuredClone(tPeoria);
    tPeoriaPartial.flights[0].scores.p1 = partialScores;
    const evPartial = StrokePlayEngine.evaluateTournament(tPeoriaPartial);
    const partialMember =
      evPartial.teamCompetition.teams[0].countedMembers[0] ||
      evPartial.teamCompetition.teams[0].divisions[0]?.allPlayers?.[0];
    expect(evPartial.teamCompetition.teams[0].countedTotal).toBe(0);
    expect(evPartial.teamCompetition.teams[0].totalNetToPar).toBeNull();
    expect(partialMember?.teamNet ?? null).toBeNull();

    // B. System 36 khi golfer có sẵn HDC = 10 trên Excel nhưng thực tế đánh toàn bogey (sys36Hdc = 18)
    const tSys36 = {
      settings: {
        name: "Sys36 Team",
        formatType: "stroke_sys36",
        courseCombo: "AB",
        sys36MaxHdc: 36,
        teamCompetition: {
          enabled: true,
          rosterSizePerDivision: 1,
          countBestPerDivision: 1,
          divisions: [{ code: "A", name: "Bảng A", minHdc: 0, maxHdc: 36 }]
        }
      },
      flights: [
        {
          id: "fl_1",
          flightNumber: 1,
          courseCombo: "AB",
          players: [{ id: "p2", name: "Golfer Sys36", club: "CLB Y", teamDivision: "A", hdc: 10 }],
          scores: { p2: makeFullScores("AB", 1) }
        }
      ]
    };
    const evSys36 = StrokePlayEngine.evaluateTournament(tSys36);
    const sysMember = evSys36.teamCompetition.teams[0].countedMembers[0];
    expect(sysMember.originalHdc).toBe(18);
    expect(sysMember.teamHdc).toBe(18);
  });

  it("#9: Golfer đánh dở 1 hố Birdie không cướp BEST_GROSS / BEST_NET / Nhất Bảng khi chốt OFFICIAL", () => {
    const base = {
      settings: {
        name: "Official Cup",
        formatType: "stroke_net",
        courseCombo: "AB",
        resultStatus: "OFFICIAL",
        divisions: [{ id: "div_a", name: "A", minHdc: 0, maxHdc: 36, negCutLimit: null }],
        prizeConfig: { enableBestGross: true, enableBestNet: true, divisionPrizesCount: 3 }
      },
      flights: [
        {
          id: "fl_1",
          flightNumber: 1,
          courseCombo: "AB",
          players: [
            { id: "p_done", name: "Finished Player", hdc: 10, divisionId: "div_a" },
            { id: "p_wd", name: "Partial Player", hdc: 10, divisionId: "div_a" }
          ],
          scores: {
            p_done: makeFullScores("AB", 1),
            p_wd: { "1": 3 }
          }
        }
      ]
    };
    const evOff = StrokePlayEngine.evaluateTournament(base);
    expect(evOff.prizeByGolferId.get("p_wd")).toBeUndefined();
    expect(evOff.prizeByGolferId.get("p_done")?.code).toBe("BEST_GROSS");

    const evLive = StrokePlayEngine.evaluateTournament({
      ...base,
      settings: { ...base.settings, resultStatus: "LIVE" }
    });
    expect(evLive.prizeByGolferId.get("p_wd")?.code).toBe("BEST_GROSS");
  });

  it("#10: calculatePeoriaHandicap từ chối khi số hố ẩn khác hiddenHoleCount (4/12 hoặc thừa 12/6)", () => {
    const scores = makeFullScores("AB", 1);
    const resShort = calculatePeoriaHandicap(scores, "AB", {
      formatType: "stroke_double_peoria",
      peoriaConfig: { hiddenHoleCount: 12, hiddenHolesByCombo: { AB: [1, 2, 3, 4] } }
    });
    expect(resShort.ready).toBe(false);
    expect(resShort.reason).toBe("invalid_hidden_holes_count");

    const resOver = calculatePeoriaHandicap(scores, "AB", {
      formatType: "stroke_peoria",
      peoriaConfig: { hiddenHoleCount: 6, hiddenHolesByCombo: { AB: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] } }
    });
    expect(resOver.ready).toBe(false);
    expect(resOver.reason).toBe("invalid_hidden_holes_count");

    const resOk = calculatePeoriaHandicap(scores, "AB", {
      formatType: "stroke_peoria",
      peoriaConfig: { hiddenHoleCount: 6, hiddenHolesByCombo: { AB: [1, 2, 3, 4, 5, 6] } }
    });
    expect(resOk.ready).toBe(true);
  });

  it("#4: Migration 1766100000 backfill hidePeoria chuẩn Goja & siết REST rules tournaments/flights", () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), "pocketbase/pb_migrations/1766100000_dgl_harden_peoria_privacy.js"),
      "utf8"
    );
    let upFn = null;
    vm.runInNewContext(src, {
      migrate: (up) => {
        upFn = up;
      },
      BoolField: function (opts) {
        return opts;
      }
    });

    const fieldsAdded = [];
    const tournCol = {
      listRule: "",
      viewRule: "",
      fields: { getByName: () => null, add: (f) => fieldsAdded.push(f) }
    };
    const flightsCol = { listRule: "", viewRule: "" };
    const peoriaBytes = new TextEncoder().encode(
      JSON.stringify({
        formatType: "stroke_double_peoria",
        resultStatus: "LIVE",
        peoriaConfig: { revealPublic: false, hiddenHolesByCombo: { AB: [1, 2, 3] } }
      })
    );
    const dataMap = { settings: peoriaBytes, hidePeoria: false };
    const tRec = {
      id: "t_p",
      getString: (k) => (dataMap[k] instanceof Uint8Array ? new TextDecoder().decode(dataMap[k]) : String(dataMap[k] ?? "")),
      getBool: (k) => Boolean(dataMap[k]),
      set: (k, v) => {
        dataMap[k] = v;
      }
    };
    upFn({
      findCollectionByNameOrId: (name) => (name === "tournaments" ? tournCol : flightsCol),
      findRecordsByFilter: () => [tRec],
      save: vi.fn(),
      logger: () => ({ error: vi.fn() })
    });
    expect(fieldsAdded.length).toBe(1);
    expect(dataMap.hidePeoria).toBe(true);
    expect(tournCol.listRule).toContain("hidePeoria != true");
    expect(flightsCol.listRule).toContain("tournament.hidePeoria != true");
  });

  it("#4 (RTDB): updateSettings không ghi hiddenHolesByCombo ra node công khai khi Peoria đang ẩn", async () => {
    const updates = [];
    const origMode = DataService.mode;
    const origEngine = DataService.engine;
    const origSlug = DataService.tournamentSlug;
    const origData = DataService._currentData;
    const origRef = DataService.rtdbRef;
    const origCtx = DataService.clientContext;
    try {
      DataService.mode = "firebase";
      DataService.engine = "rtdb";
      DataService.tournamentSlug = "peoria-rtdb-priv";
      DataService.clientContext = { ...origCtx, adminUnlocked: true };
      DataService._currentData = DataService.normalizeTournament({
        settings: {
          name: "Peoria Priv",
          formatType: "stroke_double_peoria",
          courseCombo: "AB",
          resultStatus: "LIVE",
          peoriaConfig: { revealPublic: false, hiddenHolesByCombo: { AB: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] } }
        },
        flights: []
      });
      DataService.rtdbRef = {
        update: vi.fn(async (u) => {
          updates.push(u);
        })
      };
      await DataService.updateSettings({
        peoriaConfig: { revealPublic: false, hiddenHolesByCombo: { AB: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] } }
      });
      expect(updates.length).toBe(1);
      expect(updates[0]["settings/peoriaConfig"].hiddenHolesByCombo).toEqual({});
      expect(updates[0]["settings/peoriaHiddenByPrivacy"]).toBe(true);
    } finally {
      DataService.mode = origMode;
      DataService.engine = origEngine;
      DataService.tournamentSlug = origSlug;
      DataService._currentData = origData;
      DataService.rtdbRef = origRef;
      DataService.clientContext = origCtx;
    }
  });

  it("#M8: html-report.js chặn Formula Injection trên cả <td> HTML lẫn headers/sectionTitle TSV", () => {
    const t = {
      settings: {
        name: "=HYPERLINK(\"http://evil\")",
        formatType: "match_up_cap",
        teamAName: "+cmd|' /C calc'!A0",
        teamBName: "Đội B"
      },
      matches: [
        {
          id: "m1",
          day: 1,
          matchNumber: 1,
          format: "SM",
          courseCombo: "AB",
          startHole: 1,
          teamAPlayers: [{ name: "=1+1", hdc: 10 }],
          teamBPlayers: [{ name: "Bình", hdc: 10 }],
          holes: { "1": "TIGER" }
        }
      ]
    };
    const report = buildHtmlResultReport(t, null, { lang: "vi", criteria: "match_all" });
    expect(report.fragment).toContain("&#39;=1+1");
    expect(report.fragment).toContain("&#39;+cmd|&#39; /C calc&#39;!A0");
    expect(report.tsv).toContain("'+cmd|' /C calc'!A0");
    expect(report.tsv).not.toMatch(/(^|\t)\+cmd\|/);
  });

  it("#M9, #M10 & #M13: Forward-fill Flight trống, template ép Text @ và normalizeTeeTimeCell serial datetime/0/Date", () => {
    // #M9: nhóm ít hơn 4 người để trống cột Flight ở dòng tiếp theo
    const rows = [
      ["Flight", "Họ và Tên", "HDC"],
      ["Flight 01", "G1", "10"],
      ["", "G2", "12"],
      ["Flight 02", "G3", "14"],
      ["", "G4", "16"]
    ];
    const parsed = ExcelService._parseStrokeRosterSheet(
      rows,
      0,
      ["flight", "ho va ten", "hdc"],
      { settings: { formatType: "stroke_net", courseCombo: "AB" } }
    );
    const byName = new Map(parsed.flights.map((f) => [f.flightName, f.players.map((p) => p.name)]));
    expect(byName.get("Flight 01")).toEqual(["G1", "G2"]);
    expect(byName.get("Flight 02")).toEqual(["G3", "G4"]);

    // #M10: template gọi forceTextColumnsInWorksheet
    const exportSrc = fs.readFileSync(path.resolve(process.cwd(), "js/services/excel/export.js"), "utf8");
    const forceCalls = exportSrc.match(/forceTextColumnsInWorksheet\(/g) || [];
    expect(forceCalls.length).toBeGreaterThanOrEqual(4); // định nghĩa + 2 template + downloadRosterExport

    // #M13: serial datetime, 0, integer serial 45382.0, và Excel epoch Date
    expect(normalizeTeeTimeCell(0)).toBe("00:00");
    expect(normalizeTeeTimeCell(45382.0)).toBe("00:00");
    expect(normalizeTeeTimeCell(45382.2708333333)).toBe("06:30");
    expect(normalizeTeeTimeCell(new Date(Date.UTC(1899, 11, 30, 6, 30, 0)))).toBe("06:30");
    expect(normalizeTeeTimeCell("2026-12-22 07:45:00")).toBe("07:45");
  });

  it("#M11: Ẩn trận Ngày 2/3 Match Play trong export ẩn PIN, Word model và HTML report khi !showDay2Public", () => {
    const mp = {
      settings: {
        name: "MP Cup",
        formatType: "match_up_cap",
        multiDayMatchPlay: true,
        matchDaysCount: 2,
        showDay2Public: false,
        teamAName: "Đội A",
        teamBName: "Đội B"
      },
      matches: [
        {
          id: "m1",
          day: 1,
          matchNumber: 1,
          format: "SM",
          courseCombo: "AB",
          startHole: 1,
          pin: "1001",
          teamAPlayers: [{ name: "Day1 Alpha", hdc: 8 }],
          teamBPlayers: [{ name: "Day1 Beta", hdc: 8 }],
          holes: {}
        },
        {
          id: "m2",
          day: 2,
          matchNumber: 1,
          format: "SM",
          courseCombo: "BC",
          startHole: 1,
          pin: "2001",
          teamAPlayers: [{ name: "Secret Day2 A", hdc: 5 }],
          teamBPlayers: [{ name: "Secret Day2 B", hdc: 5 }],
          holes: {}
        }
      ]
    };

    const sheetPublic = ExcelService.buildMatchSheetData(mp, { allowSample: false, includePins: false });
    expect(JSON.stringify(sheetPublic.sheetData)).not.toContain("Secret Day2");
    expect(JSON.stringify(sheetPublic.summaryData)).not.toContain("Ngày 2");
    expect(JSON.stringify(sheetPublic.sheetData)).toContain("Day1 Alpha");

    const sheetAdmin = ExcelService.buildMatchSheetData(mp, { allowSample: false, includePins: true });
    expect(JSON.stringify(sheetAdmin.sheetData)).toContain("Secret Day2");

    const official = buildOfficialExportModel(mp);
    expect(official.matchPlay.days.map((d) => d.day)).toEqual([1]);
    expect(official.summary.totalMatches).toBe(1);
    expect(official.matchPlay.targetToWin).toBe(0);
    expect(official.header.usedCourseCombos).toEqual(["AB"]);
    expect(JSON.stringify(official)).not.toContain("Secret Day2");

    const htmlReport = buildHtmlResultReport(mp, null, { lang: "vi", criteria: "match_all" });
    expect(htmlReport.fragment).not.toContain("Secret Day2");
    expect(htmlReport.fragment).toContain("Day1 Alpha");
  });

  it("#M12: Match Play dừng tính tại hố chốt thắng sớm 5&4 (F (14)) dù có hố 15 nhập thêm", () => {
    const holes = {};
    for (let h = 1; h <= 14; h++) {
      holes[String(h)] = h <= 5 ? "TIGER" : "TIED";
    }
    holes["15"] = "LION";
    const stats = MatchPlayEngine.evaluateMatch(
      { id: "m_early", day: 1, matchNumber: 1, format: "SM", courseCombo: "AB", startHole: 1, holes },
      "A",
      "B",
      { formatType: "match_scratch" }
    );
    expect(stats.isFinished).toBe(true);
    expect(stats.isEarlyFinish).toBe(true);
    expect(stats.shortStatus).toBe("5&4");
    expect(stats.thruLabel).toBe("F (14)");
  });

  it("#M14: normalizeTournament & handleBackupFileUpload chặn settings='corrupt', __proto__ và file > 10MB", async () => {
    const normCorrupt = DataService.normalizeTournament({
      settings: "corrupt",
      flights: { __proto__: { flightName: "Evil" }, fl_01: { flightName: "OK", players: [] } }
    });
    expect(normCorrupt.settings["0"]).toBeUndefined();
    expect(normCorrupt.flights.map((f) => f.id)).toEqual(["fl_01"]);

    // Từ chối file > 10MB
    const adminUi = { renderBackupRestorePreview: vi.fn() };
    vi.doMock("../js/app/helpers.js", () => ({ getAdminUI: () => adminUi }));
    const ctx = {
      state: { adminUnlocked: false, systemAdminLoggedIn: false, pendingBackupRestore: null },
      showToast: vi.fn()
    };
    const evBig = { target: { files: [{ name: "big.json", size: 11 * 1024 * 1024 }], value: "big.json" } };
    backupToolsMixin.handleBackupFileUpload.call(ctx, evBig);
    expect(ctx.state.pendingBackupRestore.valid).toBe(false);
    expect(ctx.state.pendingBackupRestore.error).toContain("10 MB");

    // Guard quyền Admin ở applyBackupRestore
    ctx.state.pendingBackupRestore = { valid: true, fileName: "ok.json", tournament: normCorrupt };
    await backupToolsMixin.applyBackupRestore.call(ctx, "full");
    expect(ctx.showToast).toHaveBeenCalledWith(expect.stringContaining("Quản trị"));
  });
});
