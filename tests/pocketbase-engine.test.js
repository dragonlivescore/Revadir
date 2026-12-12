import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { DataService, createBlankTournament } from "../js/services/data-service.js";

describe("DataService PocketBase Engine Integration (Bước B & C)", () => {
  let mockPbAdapter;
  let origLoadAdapter;
  let origEngine;
  let origMode;
  let origSlug;
  let origUrlOverride;
  let origDevOverride;
  let origGlobalEngine;

  beforeEach(() => {
    origLoadAdapter = DataService._loadPocketBaseAdapter;
    origEngine = DataService.engine;
    origMode = DataService.mode;
    origSlug = DataService.tournamentSlug;
    origUrlOverride = DataService.urlOverrideEngine;
    origDevOverride = DataService.deviceOverrideEngine;
    origGlobalEngine = DataService.globalEngine;

    vi.stubGlobal("window", {
      APP_CONFIG: {
        defaultEngine: "pocketbase",
        pocketbaseUrl: "https://api.dragonlivescore.com"
      },
      FIREBASE_CONFIG: {
        apiKey: "AIzaSyTestKey123456",
        projectId: "dragon-livescore",
        databaseURL: "https://dragon-livescore-default-rtdb.asia-southeast1.firebasedatabase.app"
      },
      location: { search: "" }
    });

    mockPbAdapter = {
      loginWithPin: vi.fn(async (slug, pin, targetRole) => ({
        ok: true,
        claim: {
          slug,
          tournamentPbId: "t_pb_1",
          role: targetRole,
          entityType: "flight",
          entityId: "fl_01",
          entityPbId: "f_pb_1",
          pinHash: "a".repeat(64)
        }
      })),
      writeFlightHole: vi.fn(async (body) => ({ ok: true, rev: 2, body })),
      writeMatchHole: vi.fn(async (body) => ({ ok: true, rev: 2, body })),
      writeStartHole: vi.fn(async (body) => ({ ok: true, rev: 2, body })),
      writeEntityLock: vi.fn(async (body) => ({ ok: true, rev: 2, body })),
      syncTournamentAdmin: vi.fn(async (body) => ({ ok: true, pbId: "t_pb_1", flightCount: 1, body })),
      fetchPublicTournament: vi.fn(async () => ({ ok: true, serverTime: Date.now(), data: null })),
      unsubscribeAll: vi.fn(async () => {})
    };

    DataService._loadPocketBaseAdapter = vi.fn(async () => mockPbAdapter);
    DataService.mode = "firebase";
    DataService.tournamentSlug = "giai-test";
    DataService.engine = "pocketbase";
    DataService.clientContext = {
      view: "caddie",
      tvMode: false,
      adminUnlocked: false,
      caddieEntityType: "flight",
      caddieEntityId: "fl_01"
    };
  });

  afterEach(() => {
    DataService._loadPocketBaseAdapter = origLoadAdapter;
    DataService.engine = origEngine;
    DataService.mode = origMode;
    DataService.tournamentSlug = origSlug;
    DataService.urlOverrideEngine = origUrlOverride;
    DataService.deviceOverrideEngine = origDevOverride;
    DataService.globalEngine = origGlobalEngine;
    vi.unstubAllGlobals();
  });

  it("keeps default engine as pocketbase and switches to rtdb on URL override", () => {
    DataService.urlOverrideEngine = "";
    DataService.deviceOverrideEngine = "";
    DataService.globalEngine = "";
    expect(DataService.isPocketBaseConfigured()).toBe(true);
    expect(DataService.getEffectiveEngine()).toBe("pocketbase");

    DataService.urlOverrideEngine = "rtdb";
    expect(DataService.getEffectiveEngine()).toBe("rtdb");
  });

  it("keeps public PocketBase viewers in zero-SSE mode while enabling SSE for Caddie/Admin", () => {
    DataService.clientContext = { view: "leaderboard", tvMode: false, adminUnlocked: false };
    DataService.authStatus.isSystemAdmin = false;
    expect(DataService._isPublicPocketBaseViewer()).toBe(true);

    DataService.clientContext = { view: "caddie", tvMode: false, adminUnlocked: false };
    expect(DataService._isPublicPocketBaseViewer()).toBe(false);

    DataService.clientContext = { view: "leaderboard", tvMode: false, adminUnlocked: true };
    expect(DataService._isPublicPocketBaseViewer()).toBe(false);
  });

  it("routes verifyTournamentPin through /api/dgl/pin-login and caches entityPbId", async () => {
    DataService._currentData = createBlankTournament({ name: "Test" });
    const res = await DataService.verifyTournamentPin("FL01", "caddie");
    expect(res.ok).toBe(true);
    expect(res.entityId).toBe("fl_01");
    expect(mockPbAdapter.loginWithPin).toHaveBeenCalledWith("giai-test", "FL01", "caddie");
    expect(DataService._pbTournamentId).toBe("t_pb_1");
    expect(DataService._pbEntityIdMap.flights.fl_01).toBe("f_pb_1");
  });

  it("routes stroke/match score writes and offline queue opId directly to PocketBase hooks", async () => {
    await DataService._writeFlightHoleRemote("fl_01", "5", { p1: 4 }, 1, undefined, Date.now(), "op_123");
    expect(mockPbAdapter.writeFlightHole).toHaveBeenCalledWith(
      expect.objectContaining({
        slug: "giai-test",
        flightId: "fl_01",
        holeKey: "5",
        playerStrokeMap: { p1: 4 },
        autoStartHole: 1,
        opId: "op_123"
      })
    );

    await DataService._writeMatchHoleRemote("m_01", "3", "A", 1, null, undefined, Date.now(), "op_m1");
    expect(mockPbAdapter.writeMatchHole).toHaveBeenCalledWith(
      expect.objectContaining({
        slug: "giai-test",
        matchId: "m_01",
        holeKey: "3",
        value: "A",
        opId: "op_m1"
      })
    );

    await DataService._writeFlightStartHoleRemote("fl_01", 10, Date.now(), "op_sh1");
    expect(mockPbAdapter.writeStartHole).toHaveBeenCalledWith(
      expect.objectContaining({
        slug: "giai-test",
        entityType: "flight",
        entityId: "fl_01",
        startHole: 10,
        opId: "op_sh1"
      })
    );
  });

  it("merges incoming SSE flight record into current tournament state cleanly", () => {
    const t = createBlankTournament({ formatType: "stroke_net" });
    t.flights = [
      { id: "fl_01", flightNumber: 1, flightName: "Flight 01", players: [{ id: "p1", name: "A", hdc: 10 }], scores: {} },
      { id: "fl_02", flightNumber: 2, flightName: "Flight 02", players: [{ id: "p2", name: "B", hdc: 12 }], scores: { p2: { "1": 5 } } }
    ];
    DataService._serverConfirmedData = DataService.normalizeTournament(t);
    DataService._currentData = DataService.normalizeTournament(t);
    const delivered = [];
    DataService.onData = (d) => delivered.push(d);

    DataService._applyPocketBaseRealtimeEvent("flight", {
      action: "update",
      record: {
        id: "f_pb_1",
        flight_id: "fl_01",
        flightNumber: 1,
        flightName: "Flight 01",
        courseCombo: "AB",
        startHole: 1,
        players: [{ id: "p1", name: "A", hdc: 10 }],
        scores: { p1: { "1": 4 } },
        updatedAt: Date.now()
      }
    });

    expect(delivered.length).toBeGreaterThanOrEqual(1);
    const latest = delivered[delivered.length - 1];
    expect(latest.flights.find((f) => f.id === "fl_01").scores.p1["1"]).toBe(4);
    expect(latest.flights.find((f) => f.id === "fl_02").scores.p2["1"]).toBe(5);
  });
});
