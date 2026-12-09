import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { DataService, createBlankTournament } from "../js/services/data-service.js";
import { StrokePlayEngine } from "../js/engines/stroke-play-engine.js";
import { adminTournamentSetupMixin } from "../js/app/admin/tournament-setup.js";
import { adminTeamRosterActionsMixin } from "../js/app/admin/team-roster.js";

function createMemoryStorage() {
  const store = new Map();
  return {
    get length() {
      return store.size;
    },
    key: (idx) => Array.from(store.keys())[idx] ?? null,
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k)
  };
}

function makeTeamTournament() {
  const t = createBlankTournament({
    name: "Giải 3 CLB Nữ",
    formatType: "stroke_net",
    courseCombo: "AB",
    activeCourseCombos: ["AB"],
    adminPin: "123456"
  });
  t.settings.clubs = [
    { id: "club_hp", name: "Hải Phòng Ladies Golf Club", logoUrl: "" },
    { id: "club_qn", name: "Quảng Ninh Ladies Golf Club", logoUrl: "" },
    { id: "club_hn", name: "Hà Nội Queen Club", logoUrl: "" }
  ];
  t.settings.teamCompetition = {
    enabled: true,
    title: "Giải Đồng Đội",
    participatingClubs: [
      "Hải Phòng Ladies Golf Club",
      "Quảng Ninh Ladies Golf Club",
      "Hà Nội Queen Club",
      "Hà Nội Queens Club"
    ],
    rosterSizePerDivision: 4,
    countBestPerDivision: 3,
    capHdcToDivisionMax: true,
    applyNegativeNetCut: false,
    divisions: [
      { code: "A", name: "Bảng A", minHdc: 0, maxHdc: 14 },
      { code: "B", name: "Bảng B", minHdc: 15, maxHdc: 20 },
      { code: "C", name: "Bảng C", minHdc: 21, maxHdc: 26 }
    ]
  };
  t.flights = [
    {
      id: "fl_01",
      order: 1,
      day: 1,
      flightNumber: 1,
      flightName: "Flight 01",
      pin: "1001",
      courseCombo: "AB",
      startHole: 1,
      players: [
        { id: "p1", name: "VĐV HP 1", vga: "101", club: "Hải Phòng Ladies Golf Club", hdc: 12, teamDivision: "A" },
        { id: "p2", name: "VĐV QN 1", vga: "102", club: "Quảng Ninh Ladies Golf Club", hdc: 16, teamDivision: "B" },
        { id: "p3", name: "VĐV HN 1", vga: "103", club: "Hà Nội Queen Club", hdc: 22, teamDivision: "C" }
      ],
      scores: {
        p1: { 1: 4, 2: 5 },
        p2: { 1: 5, 2: 4 },
        p3: { 1: 6, 2: 5 }
      }
    }
  ];
  return DataService.normalizeTournament(t);
}

describe("Club rename propagation & orphan club merge", () => {
  const origLocalStorage = globalThis.localStorage;
  const origWindow = globalThis.window;

  beforeEach(() => {
    globalThis.localStorage = createMemoryStorage();
    globalThis.window = { confirm: vi.fn(() => true) };
    DataService.mode = "local";
    DataService.engine = "local";
    DataService.tournamentSlug = "giai-3-clb";
    DataService.authStatus.isSystemAdmin = true;
    DataService.clientContext.adminUnlocked = true;
    DataService._currentData = makeTeamTournament();
    DataService.writeLocal(DataService._currentData);
  });

  afterEach(() => {
    globalThis.localStorage = origLocalStorage;
    globalThis.window = origWindow;
    vi.restoreAllMocks();
  });

  it("batchRenamePlayerClubs đổi đồng loạt tên CLB trên Golfer mà giữ nguyên 100% điểm số & teamDivision", async () => {
    const res = await DataService.batchRenamePlayerClubs([
      { from: "Hải Phòng Ladies Golf Club", to: "CLB Golf Nữ Hải Phòng" },
      { from: "Quảng Ninh Ladies Golf Club", to: "CLB Golf Nữ Quảng Ninh" }
    ]);

    expect(res).toEqual({ changedFlights: 1, changedPlayers: 2 });
    const fl = DataService._currentData.flights[0];
    expect(fl.players.find((p) => p.id === "p1").club).toBe("CLB Golf Nữ Hải Phòng");
    expect(fl.players.find((p) => p.id === "p1").teamDivision).toBe("A");
    expect(fl.players.find((p) => p.id === "p2").club).toBe("CLB Golf Nữ Quảng Ninh");
    expect(fl.players.find((p) => p.id === "p3").club).toBe("Hà Nội Queen Club");
    expect(fl.scores.p1).toEqual({ 1: 4, 2: 5 });
    expect(fl.scores.p2).toEqual({ 1: 5, 2: 4 });
  });

  it("saveSetupToCurrentTournament tự động đồng bộ tên CLB mới sang participatingClubs và toàn bộ Golfer", async () => {
    const updateSettingsSpy = vi.spyOn(DataService, "updateSettings").mockImplementation(async (nextSettings) => {
      DataService._currentData.settings = { ...DataService._currentData.settings, ...nextSettings };
    });
    vi.spyOn(DataService, "upsertTournamentIndexEntry").mockResolvedValue([]);

    const cur = DataService._currentData;
    const mockApp = {
      ...adminTournamentSetupMixin,
      state: {
        currentSlug: "giai-3-clb",
        tournament: cur,
        setupDraft: {
          ...JSON.parse(JSON.stringify(cur.settings)),
          clubs: [
            { id: "club_hp", name: "CLB Golf Nữ Hải Phòng", logoUrl: "" },
            { id: "club_qn", name: "CLB Golf Nữ Quảng Ninh", logoUrl: "" },
            { id: "club_hn", name: "CLB Golf Nữ Hà Nội", logoUrl: "" }
          ]
        }
      },
      showToast: vi.fn(),
      resetMatchForm: vi.fn()
    };

    await mockApp.saveSetupToCurrentTournament();

    expect(updateSettingsSpy).toHaveBeenCalledTimes(1);
    const savedTeamCfg = updateSettingsSpy.mock.calls[0][0].teamCompetition;
    expect(savedTeamCfg.participatingClubs).toContain("CLB Golf Nữ Hải Phòng");
    expect(savedTeamCfg.participatingClubs).toContain("CLB Golf Nữ Quảng Ninh");
    expect(savedTeamCfg.participatingClubs).toContain("CLB Golf Nữ Hà Nội");
    expect(savedTeamCfg.participatingClubs).not.toContain("Hải Phòng Ladies Golf Club");
    // Tên cũ không còn trong settings.clubs (Hà Nội Queens Club) tự động bị xóa sạch!
    expect(savedTeamCfg.participatingClubs).not.toContain("Hà Nội Queens Club");
    expect(savedTeamCfg.participatingClubs).toHaveLength(3);

    const fl = DataService._currentData.flights[0];
    expect(fl.players.map((p) => p.club)).toEqual([
      "CLB Golf Nữ Hải Phòng",
      "CLB Golf Nữ Quảng Ninh",
      "CLB Golf Nữ Hà Nội"
    ]);
    expect(fl.scores.p1).toEqual({ 1: 4, 2: 5 });
  });

  it("StrokePlayEngine.evaluateTournament tự động lọc bỏ tên CLB cũ trong participatingClubs, chỉ hiển thị đúng 3 đội hiện tại", () => {
    const t = makeTeamTournament();
    // Giả lập trạng thái 7 tên trong participatingClubs nhưng settings.clubs chỉ có 3 CLB mới nhất
    t.settings.teamCompetition.participatingClubs = [
      "CLB Golf Nữ Hải Phòng",
      "CLB Golf Nữ Quảng Ninh",
      "CLB Golf Nữ Hà Nội",
      "Hải Phòng Ladies Golf Club",
      "Quảng Ninh Ladies Golf Club",
      "Hà Nội Queens Club",
      "Hà Nội Queen Club"
    ];

    const ev = StrokePlayEngine.evaluateTournament(t);
    const teamNames = (ev.teamCompetition?.teams || []).map((tm) => tm.clubName).sort();
    expect(teamNames).toEqual([
      "Hà Nội Queen Club",
      "Hải Phòng Ladies Golf Club",
      "Quảng Ninh Ladies Golf Club"
    ]);
  });

  it("mergeOrRenameTeamClub & removeOrphanParticipatingClub dọn sạch tên cũ cho giải đã sửa dở", async () => {
    const updateSettingsSpy = vi.spyOn(DataService, "updateSettings").mockImplementation(async (nextSettings) => {
      DataService._currentData.settings = { ...DataService._currentData.settings, ...nextSettings };
    });

    const mockApp = {
      ...adminTeamRosterActionsMixin,
      state: {
        tournament: DataService._currentData,
        setupDraft: { teamCompetition: JSON.parse(JSON.stringify(DataService._currentData.settings.teamCompetition)) },
        adminTeamRosterClubKey: ""
      },
      showToast: vi.fn()
    };

    await mockApp.mergeOrRenameTeamClub("Hải Phòng Ladies Golf Club", "CLB Golf Nữ Hải Phòng");
    expect(DataService._currentData.flights[0].players[0].club).toBe("CLB Golf Nữ Hải Phòng");
    expect(DataService._currentData.settings.teamCompetition.participatingClubs).toContain("CLB Golf Nữ Hải Phòng");
    expect(DataService._currentData.settings.teamCompetition.participatingClubs).not.toContain("Hải Phòng Ladies Golf Club");

    await mockApp.removeOrphanParticipatingClub("Hà Nội Queens Club");
    expect(DataService._currentData.settings.teamCompetition.participatingClubs).not.toContain("Hà Nội Queens Club");
    expect(updateSettingsSpy).toHaveBeenCalledTimes(2);
  });
});
