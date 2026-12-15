import { describe, it, expect } from "vitest";
import {
  MatchPlayEngine,
  normalizeMatchHandicapConfig,
  resolveAutoLockDelayMs
} from "../js/engines/match-play-engine.js";
import { DEFAULT_TOURNAMENT_SETTINGS, createBlankTournament } from "../js/services/data/constants.js";
import { HERO_MATCHPLAY_INNER_HTML } from "../js/ui/matchplay-templates.js";
import { TEAM_COLOR_PRESETS, getTeamShort } from "../js/ui/admin/helpers.js";

function makeBaseMatch(overrides = {}) {
  return {
    id: "m1",
    day: 1,
    matchNumber: 1,
    format: "SM",
    teamAPlayers: [{ name: "Player A", hdc: 10 }],
    teamBPlayers: [{ name: "Player B", hdc: 10 }],
    holes: {},
    ...overrides
  };
}

describe("match-play-engine.js — Tính điểm Đối kháng (Match Play)", () => {
  it("tính đúng chấp UP đầu trận cho 4B (×0.25), SM (×0.40) và chế độ Scratch", () => {
    // 4B: |30 - 20| * 0.25 = 2.5 -> Math.round(2.5) = 3 UP cho đội A (HDC cao hơn)
    const fb = MatchPlayEngine.calculateStartingUp(
      "4B",
      [{ hdc: 15 }, { hdc: 15 }],
      [{ hdc: 10 }, { hdc: 10 }],
      "up_headstart"
    );
    expect(fb.upAmount).toBe(3);
    expect(fb.startingUp).toBe(3);

    // SM: |11 - 10| * 0.40 = 0.40 (trong [0.25, 0.75)) -> 0.5 UP cho đội A
    const smHalf = MatchPlayEngine.calculateStartingUp(
      "SM",
      [{ hdc: 11 }],
      [{ hdc: 10 }],
      "up_headstart"
    );
    expect(smHalf.upAmount).toBe(0.5);
    expect(smHalf.startingUp).toBe(0.5);

    // Đội B có HDC cao hơn -> startingUp âm
    const smB = MatchPlayEngine.calculateStartingUp(
      "SM",
      [{ hdc: 8 }],
      [{ hdc: 13 }],
      "up_headstart"
    );
    expect(smB.startingUp).toBe(-2);

    // Scratch -> luôn 0 UP
    const scratch = MatchPlayEngine.calculateStartingUp(
      "4B",
      [{ hdc: 20 }, { hdc: 20 }],
      [{ hdc: 5 }, { hdc: 5 }],
      "scratch"
    );
    expect(scratch.startingUp).toBe(0);
  });

  it("tính đúng trạng thái đang đấu (Up/Down), Dormie và kết thúc sớm 3&2", () => {
    // Sau 15 hố: A thắng 3, hòa 12 -> dẫn 3 Up còn 3 hố => Dormie!
    const dormieHoles = {};
    for (let h = 1; h <= 3; h++) dormieHoles[String(h)] = "TIGER";
    for (let h = 4; h <= 15; h++) dormieHoles[String(h)] = "TIED";

    const dormieStats = MatchPlayEngine.evaluateMatch(
      makeBaseMatch({ holes: dormieHoles }),
      "Tiger",
      "Lion",
      { formatType: "match_scratch", courseCombo: "AB" }
    );
    expect(dormieStats.state).toBe("live");
    expect(dormieStats.isFinished).toBe(false);
    expect(dormieStats.isDormie).toBe(true);
    expect(dormieStats.shortStatus).toBe("3 Up");
    expect(dormieStats.projectedA).toBe(1);
    expect(dormieStats.confirmedA).toBe(0);

    // Hố 16 hòa -> dẫn 3 còn 2 hố => kết thúc sớm 3&2!
    const finishHoles = { ...dormieHoles, 16: "TIED" };
    const earlyStats = MatchPlayEngine.evaluateMatch(
      makeBaseMatch({ holes: finishHoles }),
      "Tiger",
      "Lion",
      { formatType: "match_scratch", courseCombo: "AB" }
    );
    expect(earlyStats.state).toBe("finished");
    expect(earlyStats.isFinished).toBe(true);
    expect(earlyStats.isEarlyFinish).toBe(true);
    expect(earlyStats.winner).toBe("A");
    expect(earlyStats.shortStatus).toBe("3&2");
    expect(earlyStats.thruLabel).toBe("F (16)");
    expect(earlyStats.confirmedA).toBe(1);
    expect(earlyStats.nextHole).toBeNull();
  });

  it("tính đúng trận hòa 18 hố (TIED = 0.5 điểm mỗi đội) và thắng chấp 0.5 UP sớm (1.5&1)", () => {
    // 18 hố hòa -> TIED, mỗi đội 0.5 điểm
    const tiedHoles = {};
    for (let h = 1; h <= 18; h++) tiedHoles[String(h)] = "TIED";
    const tiedStats = MatchPlayEngine.evaluateMatch(
      makeBaseMatch({ holes: tiedHoles }),
      "Tiger",
      "Lion",
      { formatType: "match_scratch" }
    );
    expect(tiedStats.isFinished).toBe(true);
    expect(tiedStats.winner).toBe("TIE");
    expect(tiedStats.shortStatus).toBe("TIED");
    expect(tiedStats.confirmedA).toBe(0.5);
    expect(tiedStats.confirmedB).toBe(0.5);

    // B được chấp +0.5 UP (-0.5), thắng thêm 1 hố và hòa 16 hố (17 hố xong, còn 1 hố) -> B thắng 1.5&1
    const halfHoles = { 1: "LION" };
    for (let h = 2; h <= 17; h++) halfHoles[String(h)] = "TIED";
    const halfStats = MatchPlayEngine.evaluateMatch(
      makeBaseMatch({ startingUp: -0.5, holes: halfHoles }),
      "Tiger",
      "Lion"
    );
    expect(halfStats.isFinished).toBe(true);
    expect(halfStats.isEarlyFinish).toBe(true);
    expect(halfStats.winner).toBe("B");
    expect(halfStats.shortStatus).toBe("1.5&1");
    expect(halfStats.confirmedB).toBe(1);
  });

  it("hỗ trợ xuất phát Shotgun từ hố khác hố 1 và chọn sân theo ngày (Ngày 1 AB, Ngày 2 BC, Ngày 3 CA)", () => {
    const settings = {
      formatType: "match_scratch",
      day1CourseCombo: "AB",
      day2CourseCombo: "BC",
      day3CourseCombo: "CA"
    };

    // Ngày 2 sân BC (10..27), xuất phát Shotgun từ hố 19, đánh hố 19 & 20 -> hố tiếp theo là 21
    const mDay2 = makeBaseMatch({
      day: 2,
      startHole: 19,
      startHoleExplicit: true,
      holes: { 19: "TIGER", 20: "TIED" }
    });
    const st = MatchPlayEngine.evaluateMatch(mDay2, "Tiger", "Lion", settings);
    expect(st.courseCombo).toBe("BC");
    expect(st.startHole).toBe(19);
    expect(st.order[0]).toBe(19);
    expect(st.order[17]).toBe(18);
    expect(st.played).toBe(2);
    expect(st.nextHole).toBe(21);

    // Ngày 3 sân CA (19..27 rồi 1..9)
    const mDay3 = makeBaseMatch({ day: 3, holes: { 27: "LION" } });
    const st3 = MatchPlayEngine.evaluateMatch(mDay3, "Tiger", "Lion", settings);
    expect(st3.courseCombo).toBe("CA");
    expect(st3.startHole).toBe(27);
    expect(st3.nextHole).toBe(1);
  });

  it("tổng hợp điểm toàn giải (evaluateTournament) và xác định đội vô địch", () => {
    const allA = {};
    const allBDay2BC = {};
    for (let h = 1; h <= 10; h++) {
      allA[String(h)] = "TIGER"; // 10&8 trên sân AB (1..18)
      allBDay2BC[String(h + 9)] = "LION"; // 10&8 trên sân BC (10..27)
    }
    const tournament = {
      settings: { formatType: "match_scratch", teamAName: "Tiger", teamBName: "Lion", multiDayMatchPlay: true },
      matches: [
        makeBaseMatch({ id: "m1", day: 1, matchNumber: 1, holes: allA }),
        makeBaseMatch({ id: "m2", day: 1, matchNumber: 2, holes: allA }),
        makeBaseMatch({ id: "m3", day: 2, matchNumber: 3, holes: allBDay2BC })
      ]
    };
    const ev = MatchPlayEngine.evaluateTournament(tournament);
    expect(ev.totalMatches).toBe(3);
    expect(ev.targetToWin).toBe(2);
    expect(ev.confirmedA).toBe(2);
    expect(ev.confirmedB).toBe(1);
    expect(ev.champion).toBe("A");
    expect(ev.day1.confirmedA).toBe(2);
    expect(ev.day2.confirmedB).toBe(1);
  });

  it("tính đúng trạng thái khóa bảng điểm (open, grace_period, auto_finished, manual, global, admin_unlocked)", () => {
    expect(resolveAutoLockDelayMs({ autoLockEnabled: false })).toBeNull();
    expect(resolveAutoLockDelayMs({ autoLockDelaySeconds: 90 })).toBe(90000);

    const finishedStats = { isFinished: true };
    const now = 1_000_000;

    // Trong thời gian ân hạn 60s
    const grace = MatchPlayEngine.getMatchLockState(
      { finishedAt: now - 20_000 },
      finishedStats,
      { autoLockEnabled: true, autoLockDelaySeconds: 60 },
      now
    );
    expect(grace.isLocked).toBe(false);
    expect(grace.reason).toBe("grace_period");
    expect(grace.remainingMs).toBe(40_000);

    // Quá thời gian ân hạn -> tự khóa
    const locked = MatchPlayEngine.getMatchLockState(
      { finishedAt: now - 70_000 },
      finishedStats,
      { autoLockEnabled: true, autoLockDelaySeconds: 60 },
      now
    );
    expect(locked.isLocked).toBe(true);
    expect(locked.reason).toBe("auto_finished");

    // Admin mở khóa ghi đè (adminUnlockedOverride = true)
    const adminOpen = MatchPlayEngine.getMatchLockState(
      { finishedAt: now - 70_000, adminUnlockedOverride: true, locked: false },
      finishedStats,
      { scoringLocked: true, autoLockEnabled: true, autoLockDelaySeconds: 60 },
      now
    );
    expect(adminOpen.isLocked).toBe(false);
    expect(adminOpen.reason).toBe("admin_unlocked");
  });

  it("hỗ trợ cấu hình công thức & tỉ lệ chấp UP tùy chỉnh (hệ số, kiểu làm tròn, ngưỡng, trần UP)", () => {
    // 1. Custom factors + nearest_half: |10 - 0| * 0.35 = 3.5 -> 3.5 UP
    const customHalf = MatchPlayEngine.calculateStartingUp(
      "SM",
      [{ hdc: 10 }],
      [{ hdc: 0 }],
      "up_headstart",
      { fourballFactor: 0.3, singleFactor: 0.35, roundingMode: "nearest_half" }
    );
    expect(customHalf.upAmount).toBe(3.5);
    expect(customHalf.startingUp).toBe(3.5);

    // 2. nearest_int: |10 - 0| * 0.25 = 2.5 -> 3 UP
    const nearestInt = MatchPlayEngine.calculateStartingUp(
      "4B",
      [{ hdc: 5 }, { hdc: 5 }],
      [{ hdc: 0 }, { hdc: 0 }],
      "up_headstart",
      { fourballFactor: 0.25, singleFactor: 0.4, roundingMode: "nearest_int" }
    );
    expect(nearestInt.upAmount).toBe(3);

    // 3. floor_half: |5 - 0| * 0.25 = 1.25 -> 1.0 UP
    const floorHalf = MatchPlayEngine.calculateStartingUp(
      "4B",
      [{ hdc: 5 }, { hdc: 0 }],
      [{ hdc: 0 }, { hdc: 0 }],
      "up_headstart",
      { fourballFactor: 0.25, roundingMode: "floor_half" }
    );
    expect(floorHalf.upAmount).toBe(1);

    // 4. floor_int: |7 - 0| * 0.25 = 1.75 -> 1 UP
    const floorInt = MatchPlayEngine.calculateStartingUp(
      "4B",
      [{ hdc: 7 }, { hdc: 0 }],
      [{ hdc: 0 }, { hdc: 0 }],
      "up_headstart",
      { fourballFactor: 0.25, roundingMode: "floor_int" }
    );
    expect(floorInt.upAmount).toBe(1);

    // 5. maxUpCap + custom thresholds
    const capped = MatchPlayEngine.calculateStartingUp(
      "SM",
      [{ hdc: 0 }],
      [{ hdc: 20 }],
      "up_headstart",
      { singleFactor: 0.5, roundingMode: "btc_half_first", halfMinThreshold: 0.2, intMinThreshold: 0.8, maxUpCap: 3 }
    );
    expect(capped.upAmount).toBe(3);
    expect(capped.startingUp).toBe(-3);
    expect(capped.isCapped).toBe(true);

    // 6. normalizeMatchHandicapConfig bounds
    const norm = normalizeMatchHandicapConfig({ fourballFactor: 9, singleFactor: -1, maxUpCap: 99 });
    expect(norm.fourballFactor).toBe(2);
    expect(norm.singleFactor).toBe(0);
    expect(norm.maxUpCap).toBe(18);
  });

  it("không còn chuỗi ICT / Tiger / Lion cứng trong mặc định giải mới và giao diện Match Play", () => {
    expect(DEFAULT_TOURNAMENT_SETTINGS.teamAName).toBe("ĐỘI A");
    expect(DEFAULT_TOURNAMENT_SETTINGS.teamBName).toBe("ĐỘI B");
    expect(DEFAULT_TOURNAMENT_SETTINGS.teamAShort).toBe("");
    expect(DEFAULT_TOURNAMENT_SETTINGS.teamBShort).toBe("");

    const blank = createBlankTournament({ name: "Ryder Cup Test", formatType: "match_up_cap" });
    expect(blank.settings.teamAName).toBe("ĐỘI A");
    expect(blank.settings.teamBName).toBe("ĐỘI B");
    expect(blank.settings.teamAShort).toBe("");
    expect(blank.settings.teamBShort).toBe("");

    expect(HERO_MATCHPLAY_INNER_HTML).not.toMatch(/\b(ICT|TIGER|LION)\b/i);
    expect(TEAM_COLOR_PRESETS.some((p) => /tiger|lion|ict/i.test(p.name))).toBe(false);
    expect(getTeamShort("Blue Tiger Team", "Đội A")).toBe("Tiger Team");
    expect(getTeamShort("Super Red Lion Club", "Đội B")).toBe("Lion Club");
  });
});
