import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { DataService } from "../js/services/data-service.js";
import { StrokePlayEngine, AUTO_SYS36_HDC_SENTINEL } from "../js/engines/stroke-play-engine.js";
import { AdminUI } from "../js/ui/admin-ui.js";

function createLocalStorageMock() {
  const store = new Map();
  return {
    getItem(k) {
      return store.has(k) ? store.get(k) : null;
    },
    setItem(k, v) {
      store.set(k, String(v));
    },
    removeItem(k) {
      store.delete(k);
    },
    clear() {
      store.clear();
    }
  };
}

function buildSampleTournament(overrides = {}) {
  return DataService.normalizeTournament({
    settings: {
      name: "Giải Test Đổi Flight",
      formatType: "stroke_net",
      courseCombo: "AB",
      activeCourseCombos: ["AB", "BC"],
      adminPin: "8386",
      resultStatus: "live",
      divisions: [
        { id: "div_a", name: "Bảng A", minHdc: 0, maxHdc: 18 },
        { id: "div_b", name: "Bảng B", minHdc: 19, maxHdc: 36 },
        { id: "div_lady", name: "Bảng Nữ", minHdc: 0, maxHdc: 36 }
      ],
      ...(overrides.settings || {})
    },
    flights: overrides.flights || [
      {
        id: "fl_1",
        flightNumber: 1,
        flightName: "Flight 01",
        pin: "1801",
        courseCombo: "AB",
        startHole: 1,
        players: [
          {
            id: "p1",
            name: "Nguyễn Văn A",
            vga: "VGA1001",
            club: "CLB Rồng",
            hdc: 12,
            divisionId: "div_a",
            teamDivision: "A",
            excluded: false
          },
          {
            id: "p2",
            name: "Trần Thị B",
            vga: "VGA1002",
            club: "CLB Nữ",
            hdc: AUTO_SYS36_HDC_SENTINEL,
            divisionId: "div_lady",
            teamDivision: "C",
            excluded: false
          }
        ],
        scores: {
          p1: { "1": 4, "2": 5, "10": 4 },
          p2: { "1": 5 }
        }
      },
      {
        id: "fl_2",
        flightNumber: 2,
        flightName: "Flight 02",
        pin: "1802",
        courseCombo: "AB",
        startHole: 1,
        players: [
          {
            id: "p1",
            name: "Lê Văn C",
            vga: "VGA2001",
            club: "CLB Biển",
            hdc: 22,
            divisionId: "div_b",
            teamDivision: "B",
            excluded: false
          },
          {
            id: "p2",
            name: "Phạm Văn D",
            vga: "VGA2002",
            club: "CLB Phố",
            hdc: 15,
            divisionId: "div_a",
            teamDivision: "A",
            excluded: true
          }
        ],
        scores: {
          p1: { "1": 6, "2": 6 },
          p2: { "1": 4, "10": 3 }
        }
      }
    ]
  });
}

describe("DataService.swapFlightPlayers & Admin Swap Golfers UI", () => {
  const prevLocalStorage = globalThis.localStorage;
  const prevDocument = globalThis.document;
  let deliveredSnapshots = [];

  beforeEach(() => {
    globalThis.localStorage = createLocalStorageMock();
    deliveredSnapshots = [];
    DataService.mode = "local";
    DataService.engine = "local";
    DataService.tournamentSlug = "test-swap-flights";
    DataService.clientContext = {
      ...(DataService.clientContext || {}),
      adminUnlocked: true
    };
    DataService.onData = (data) => deliveredSnapshots.push(data);
  });

  afterEach(() => {
    DataService.onData = null;
    if (prevLocalStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prevLocalStorage;
    if (prevDocument === undefined) delete globalThis.document;
    else globalThis.document = prevDocument;
  });

  it("swaps two golfers across different flights preserving VGA, club, HDC/Sys36, division, teamDivision, OB, and scores without ID collision", async () => {
    const initial = buildSampleTournament();
    DataService._currentData = initial;
    DataService.writeLocal(initial);

    const res = await DataService.swapFlightPlayers("fl_1", "p1", "fl_2", "p2");

    expect(res.mode).toBe("swap");
    expect(res.sourcePlayerName).toBe("Nguyễn Văn A");
    expect(res.targetPlayerName).toBe("Phạm Văn D");
    expect(res.movedScoresA).toBe(3);
    expect(res.movedScoresB).toBe(2);
    expect(res.droppedCrossCourseHoles).toBe(0);

    const updated = DataService._currentData;
    const fl1 = updated.flights.find((f) => f.id === "fl_1");
    const fl2 = updated.flights.find((f) => f.id === "fl_2");

    expect(fl1.players.map((p) => p.name)).toEqual(["Phạm Văn D", "Trần Thị B"]);
    const dInFl1 = fl1.players[0];
    expect(dInFl1.vga).toBe("VGA2002");
    expect(dInFl1.club).toBe("CLB Phố");
    expect(dInFl1.hdc).toBe(15);
    expect(dInFl1.divisionId).toBe("div_a");
    expect(dInFl1.teamDivision).toBe("A");
    expect(dInFl1.excluded).toBe(true);
    expect(new Set(fl1.players.map((p) => p.id)).size).toBe(2);
    expect(fl1.scores[dInFl1.id]).toEqual({ "1": 4, "10": 3 });
    expect(fl1.scores.p2).toEqual({ "1": 5 });

    expect(fl2.players.map((p) => p.name)).toEqual(["Lê Văn C", "Nguyễn Văn A"]);
    const cInFl2 = fl2.players[0];
    const aInFl2 = fl2.players[1];
    expect(cInFl2.id).toBe("p1");
    expect(aInFl2.id).not.toBe("p1");
    expect(new Set(fl2.players.map((p) => p.id)).size).toBe(2);
    expect(aInFl2.vga).toBe("VGA1001");
    expect(aInFl2.club).toBe("CLB Rồng");
    expect(aInFl2.hdc).toBe(12);
    expect(aInFl2.divisionId).toBe("div_a");
    expect(aInFl2.teamDivision).toBe("A");
    expect(fl2.scores[cInFl2.id]).toEqual({ "1": 6, "2": 6 });
    expect(fl2.scores[aInFl2.id]).toEqual({ "1": 4, "2": 5, "10": 4 });
    expect(deliveredSnapshots.length).toBeGreaterThan(0);
  });

  it("preserves System 36 sentinel (-999) and filters cross-course hole scores (AB <-> BC)", async () => {
    const initial = buildSampleTournament();
    initial.flights[1].courseCombo = "BC";
    initial.flights[1].scores.p1 = { "10": 4, "19": 5 };
    DataService._currentData = initial;
    DataService.writeLocal(initial);

    const res = await DataService.swapFlightPlayers("fl_1", "p2", "fl_2", "p1");

    expect(res.droppedCrossCourseHoles).toBe(2);
    expect(res.movedScoresA).toBe(0);
    expect(res.movedScoresB).toBe(1);

    const fl1 = DataService._currentData.flights.find((f) => f.id === "fl_1");
    const fl2 = DataService._currentData.flights.find((f) => f.id === "fl_2");
    const bInFl2 = fl2.players.find((p) => p.name === "Trần Thị B");
    const cInFl1 = fl1.players.find((p) => p.name === "Lê Văn C");

    expect(bInFl2.hdc).toBe(AUTO_SYS36_HDC_SENTINEL);
    expect(bInFl2.divisionId).toBe("div_lady");
    expect(bInFl2.teamDivision).toBe("C");
    expect(fl2.scores[bInFl2.id]).toBeUndefined();
    expect(fl1.scores[cInFl1.id]).toEqual({ "10": 4 });
  });

  it("supports one-way move into 4-player flight (up to 5), auto-removes empty 1-player source flight, and blocks moving into 5-player flight", async () => {
    const initial = buildSampleTournament();
    // Tăng Flight 2 lên 4 người để kiểm tra trường hợp Flight 15 (1 người) -> Flight 14 (4 người) thành 5 người
    initial.flights[1].players.push(
      {
        id: "p3",
        name: "Hoàng Văn E",
        vga: "",
        club: "",
        hdc: 16,
        divisionId: "div_a",
        teamDivision: "",
        excluded: false
      },
      {
        id: "p4",
        name: "Đỗ Văn F",
        vga: "",
        club: "",
        hdc: 20,
        divisionId: "div_b",
        teamDivision: "",
        excluded: false
      }
    );
    DataService._currentData = initial;
    DataService.writeLocal(initial);

    // Chuyển 1 người từ Flight 1 (2 người) -> Flight 2 (4 người) => Flight 2 thành 5 người, Flight 1 còn 1 người
    const res1 = await DataService.swapFlightPlayers("fl_1", "p1", "fl_2", "");
    expect(res1.mode).toBe("move");
    expect(res1.removedEmptySourceFlight).toBe(false);
    expect(DataService._currentData.flights.length).toBe(2);
    expect(DataService._currentData.flights[0].players.length).toBe(1);
    expect(DataService._currentData.flights[1].players.length).toBe(5);

    // Chuyển người cuối cùng ở Flight 1 sang Flight 2 (đã đủ 5 người) => phải chặn
    await expect(
      DataService.swapFlightPlayers("fl_1", "p2", "fl_2", "")
    ).rejects.toThrow(/tối đa 5 Golfer/i);

    // Tạo thêm Flight 3 (4 người) và chuyển người cuối cùng từ Flight 1 (1 người) sang Flight 3 => xóa Flight 1 trống
    DataService._currentData.flights.push({
      id: "fl_3",
      flightNumber: 3,
      flightName: "Flight 03",
      pin: "1803",
      courseCombo: "AB",
      startHole: 1,
      players: Array.from({ length: 4 }, (_, idx) => ({
        id: `p3_${idx + 1}`,
        name: `Golfer 3.${idx + 1}`,
        vga: "",
        club: "",
        hdc: 18,
        divisionId: "div_b",
        teamDivision: "",
        excluded: false
      })),
      scores: {}
    });
    DataService.writeLocal(DataService._currentData);

    const res2 = await DataService.swapFlightPlayers("fl_1", "p2", "fl_3", "");
    expect(res2.mode).toBe("move");
    expect(res2.removedEmptySourceFlight).toBe(true);
    expect(DataService._currentData.flights.find((f) => f.id === "fl_1")).toBeUndefined();
    const fl3 = DataService._currentData.flights.find((f) => f.id === "fl_3");
    expect(fl3.players.length).toBe(5);
    const movedB = fl3.players.find((p) => p.name === "Trần Thị B");
    expect(movedB).toBeTruthy();
    expect(fl3.scores[movedB.id]).toEqual({ "1": 5 });
  });

  it("blocks swapping when resultStatus is official/archived or flights are identical", async () => {
    const initial = buildSampleTournament();
    DataService._currentData = initial;
    DataService.writeLocal(initial);

    await expect(
      DataService.swapFlightPlayers("fl_1", "p1", "fl_1", "p2")
    ).rejects.toThrow(/2 Flight khác nhau/i);

    DataService._currentData.settings.resultStatus = "official";
    await expect(
      DataService.swapFlightPlayers("fl_1", "p1", "fl_2", "p1")
    ).rejects.toThrow(/chính thức|official/i);
  });

  it("renders the quick 'Đổi Flight' button in manual edit form and full Swap Golfers modal preview", () => {
    const elements = {
      "admin-stroke-flight-form-body": { innerHTML: "" },
      "modal-swap-golfers": {
        classes: new Set(["hidden"]),
        classList: {
          add(c) {
            this._parent.classes.add(c);
          },
          remove(c) {
            this._parent.classes.delete(c);
          }
        }
      },
      "modal-swap-golfers-body": { innerHTML: "" }
    };
    elements["modal-swap-golfers"].classList._parent = elements["modal-swap-golfers"];

    globalThis.document = {
      getElementById(id) {
        return elements[id] || null;
      }
    };

    const tournament = buildSampleTournament();
    const evaluation = StrokePlayEngine.evaluateTournament(tournament);
    const app = {
      state: {
        tournament,
        evaluation,
        flightFormDraft: null,
        swapGolfersModal: {
          open: true,
          submitting: false,
          sourceFlightId: "fl_1",
          sourcePlayerId: "p1",
          targetFlightId: "fl_2",
          targetPlayerId: "p2"
        }
      }
    };

    AdminUI.initStrokeFlightDraft(app, evaluation.evaluatedFlights[0]);
    AdminUI.renderStrokeFlightForm(app);
    expect(elements["admin-stroke-flight-form-body"].innerHTML).toContain("App.openSwapGolfersModal('fl_1', 'p1')");
    expect(elements["admin-stroke-flight-form-body"].innerHTML).toContain("⇄ Đổi Flight");

    AdminUI.renderSwapGolfersModal(app);
    const modalHtml = elements["modal-swap-golfers-body"].innerHTML;
    expect(elements["modal-swap-golfers"].classes.has("hidden")).toBe(false);
    expect(modalHtml).toContain("Nguyễn Văn A");
    expect(modalHtml).toContain("VGA1001");
    expect(modalHtml).toContain("Phạm Văn D");
    expect(modalHtml).toContain("VGA2002");
    expect(modalHtml).toContain("Bảng A");
    expect(modalHtml).toContain("App.confirmSwapGolfers()");

    // Khi Flight 1 có 1 người và Flight 2 có 4 người: vẫn hiện lựa chọn chuyển 1 chiều + ghi chú xóa flight trống
    tournament.flights[0].players = [tournament.flights[0].players[0]];
    tournament.flights[1].players.push(
      { id: "p3", name: "Ngô Văn E", vga: "", club: "", hdc: 18, divisionId: "div_a", teamDivision: "", excluded: false },
      { id: "p4", name: "Vũ Văn F", vga: "", club: "", hdc: 20, divisionId: "div_b", teamDivision: "", excluded: false }
    );
    app.state.evaluation = StrokePlayEngine.evaluateTournament(tournament);
    app.state.swapGolfersModal.targetPlayerId = "__MOVE__";
    AdminUI.renderSwapGolfersModal(app);
    const moveFourHtml = elements["modal-swap-golfers-body"].innerHTML;
    expect(moveFourHtml).toContain('value="__MOVE__"');
    expect(moveFourHtml).toContain("tự động được xóa");

    // Khi Flight 2 có 5 người: ẩn lựa chọn chuyển 1 chiều để không tạo flight 6 người
    tournament.flights[1].players.push({
      id: "p5",
      name: "Bùi Văn G",
      vga: "",
      club: "",
      hdc: 22,
      divisionId: "div_b",
      teamDivision: "",
      excluded: false
    });
    app.state.evaluation = StrokePlayEngine.evaluateTournament(tournament);
    AdminUI.renderSwapGolfersModal(app);
    const moveFiveHtml = elements["modal-swap-golfers-body"].innerHTML;
    expect(moveFiveHtml).not.toContain('value="__MOVE__"');
    expect(moveFiveHtml).toContain("đã đủ tối đa 5 Golfer");
  });
});
