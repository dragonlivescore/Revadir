import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import worker from "../public/_worker.js";
import { DataService, createBlankTournament } from "../js/services/data-service.js";
import {
  subscribeTournamentFlights,
  subscribeSingleFlight,
  unsubscribeAll as pbAdapterUnsubscribeAll
} from "../js/services/pocketbase-adapter.js";
import {
  ECO_ACTIVE_POLL_MS,
  ECO_TV_POLL_MS,
  ECO_SEMI_IDLE_POLL_MS,
  ECO_DEEP_IDLE_PAUSE_MS,
  PB_ECO_ACTIVE_POLL_MS,
  PB_ECO_TV_POLL_MS,
  PB_ECO_SEMI_IDLE_POLL_MS,
  PB_ECO_DEEP_IDLE_POLL_MS
} from "../js/services/data/constants.js";
import { computeTvConnectionState } from "../js/app/tv-mode.js";
import { buildOpsMonitorSnapshot } from "../js/services/ops-monitor.js";

function makeSampleStrokeTournament(overrides = {}) {
  const t = createBlankTournament({
    name: "Hybrid Realtime Test",
    formatType: "stroke_net",
    ...overrides
  });
  t.flights = [
    {
      id: "fl_01",
      pbId: "pb_fl_01",
      flightNumber: 1,
      flightName: "Flight 01",
      players: [{ id: "p1", name: "Nguyen Van A", hdc: 12 }],
      scores: { p1: { "1": 4 } },
      updatedAt: Date.now()
    }
  ];
  return t;
}

function makeSampleMatchTournament({ multiDayMatchPlay = true, showDay2Public = false } = {}) {
  const t = createBlankTournament({
    name: "Match Play Hybrid Test",
    formatType: "match_play",
    multiDayMatchPlay,
    showDay2Public
  });
  t.matches = [
    {
      id: "m_01",
      pbId: "pb_m_01",
      day: 1,
      matchNumber: 1,
      format: "Fourball",
      teamAPlayers: [{ name: "A1" }],
      teamBPlayers: [{ name: "B1" }],
      holes: { "1": "A" },
      updatedAt: Date.now()
    },
    {
      id: "m_02",
      pbId: "pb_m_02",
      day: 2,
      matchNumber: 2,
      format: "Single",
      teamAPlayers: [{ name: "Secret A" }],
      teamBPlayers: [{ name: "Secret B" }],
      holes: {},
      updatedAt: Date.now()
    }
  ];
  return t;
}

describe("Hybrid Realtime Optimization (Option 2: PocketBase TV SSE + Fast Edge/Polling)", () => {
  let mockPbAdapter;
  let origLoadAdapter;
  let origEngine;
  let origMode;
  let origSlug;
  let origEdgeSupported;
  let origClientContext;
  let origAuthStatus;

  beforeEach(() => {
    origLoadAdapter = DataService._loadPocketBaseAdapter;
    origEngine = DataService.engine;
    origMode = DataService.mode;
    origSlug = DataService.tournamentSlug;
    origEdgeSupported = DataService._edgeApiSupported;
    origClientContext = { ...DataService.clientContext };
    origAuthStatus = { ...DataService.authStatus };

    vi.stubGlobal("document", { hidden: false, visibilityState: "visible" });
    vi.stubGlobal("navigator", { onLine: true });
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

    const sampleStroke = makeSampleStrokeTournament();
    mockPbAdapter = {
      fetchPublicTournament: vi.fn(async () => ({
        ok: true,
        serverTime: Date.now(),
        data: { ...sampleStroke, pbId: "pb_t_01" }
      })),
      subscribeTournamentSettings: vi.fn(async () => () => {}),
      subscribeTournamentFlights: vi.fn(async () => () => {}),
      subscribeTournamentMatches: vi.fn(async () => () => {}),
      subscribeSingleFlight: vi.fn(async () => () => {}),
      subscribeSingleMatch: vi.fn(async () => () => {}),
      unsubscribeAll: vi.fn(async () => {}),
      deletePresence: vi.fn(async () => {}),
      getAuthState: vi.fn(() => ({ isAuthenticated: false, isTournamentAdmin: false, uid: "" }))
    };

    DataService._loadPocketBaseAdapter = vi.fn(async () => mockPbAdapter);
    DataService.mode = "firebase";
    DataService.tournamentSlug = "giai-hybrid-test";
    DataService.engine = "pocketbase";
    DataService._edgeApiSupported = false;
    DataService._pbTransportMode = "";
    DataService._rtdbTransportMode = "";
    DataService._currentData = null;
    DataService._serverConfirmedData = null;
    DataService._pbTournamentId = "";
    DataService._pbEntityIdMap = { flights: {}, matches: {} };
    DataService._fetchingPbPromise = null;
    DataService._ecoPausedByIdle = false;
    DataService.authStatus.isSystemAdmin = false;
    DataService.clientContext = {
      view: "leaderboard",
      tvMode: false,
      adminUnlocked: false,
      caddieEntityType: "",
      caddieEntityId: ""
    };
  });

  afterEach(() => {
    if (DataService._ecoPollTimer) {
      clearTimeout(DataService._ecoPollTimer);
      DataService._ecoPollTimer = null;
    }
    DataService._loadPocketBaseAdapter = origLoadAdapter;
    DataService.engine = origEngine;
    DataService.mode = origMode;
    DataService.tournamentSlug = origSlug;
    DataService._edgeApiSupported = origEdgeSupported;
    DataService.clientContext = origClientContext;
    DataService.authStatus = origAuthStatus;
    vi.unstubAllGlobals();
  });

  it("1. uses fast non-pausing polling for PocketBase and preserves conservative Eco Polling for RTDB", () => {
    DataService.engine = "pocketbase";
    DataService.clientContext = { view: "leaderboard", tvMode: false, adminUnlocked: false };
    expect(DataService._getEcoPollIntervalMs(0)).toBe(PB_ECO_ACTIVE_POLL_MS);
    expect(DataService._getEcoPollIntervalMs(3 * 60 * 1000)).toBe(PB_ECO_SEMI_IDLE_POLL_MS);
    // Sau 8 phút trên PocketBase vẫn duy trì nhịp nền 30s, KHÔNG dừng hẳn
    expect(DataService._getEcoPollIntervalMs(ECO_DEEP_IDLE_PAUSE_MS + 60_000)).toBe(
      PB_ECO_DEEP_IDLE_POLL_MS
    );
    DataService.clientContext.tvMode = true;
    expect(DataService._getEcoPollIntervalMs(0)).toBe(PB_ECO_TV_POLL_MS);

    // Chuyển sang RTDB dự phòng -> giữ nguyên nhịp tiết kiệm quota Firebase Spark
    DataService.engine = "rtdb";
    DataService.clientContext.tvMode = false;
    expect(DataService._getEcoPollIntervalMs(0)).toBe(ECO_ACTIVE_POLL_MS);
    expect(DataService._getEcoPollIntervalMs(3 * 60 * 1000)).toBe(ECO_SEMI_IDLE_POLL_MS);
    expect(DataService._getEcoPollIntervalMs(ECO_DEEP_IDLE_PAUSE_MS + 1000)).toBeNull();
    DataService.clientContext.tvMode = true;
    expect(DataService._getEcoPollIntervalMs(0)).toBe(ECO_TV_POLL_MS);
  });

  it("2. enables PocketBase SSE (tv_sse) for Stroke Play TV Mode and cleanly detaches on exit", async () => {
    DataService._currentData = DataService.normalizeTournament(makeSampleStrokeTournament());
    DataService.clientContext = { view: "leaderboard", tvMode: true, adminUnlocked: false };

    await DataService._refreshPocketBaseTransport();

    expect(DataService._pbTransportMode).toBe("tv_sse");
    expect(DataService._isEcoPollingActive()).toBe(false);
    expect(mockPbAdapter.subscribeTournamentSettings).toHaveBeenCalledWith(
      "pb_t_01",
      expect.any(Function)
    );
    expect(mockPbAdapter.subscribeTournamentFlights).toHaveBeenCalledWith(
      "giai-hybrid-test",
      expect.any(Function)
    );

    const ops = buildOpsMonitorSnapshot({
      engine: "pocketbase",
      mode: "firebase",
      pbTransportMode: DataService._pbTransportMode
    });
    expect(ops.connection.transportLabel).toBe("TV Mode SSE Realtime");

    // Thoát TV Mode -> ngắt SSE và quay về Edge/REST polling
    DataService.clientContext = { view: "leaderboard", tvMode: false, adminUnlocked: false };
    await DataService._refreshPocketBaseTransport();

    expect(mockPbAdapter.unsubscribeAll).toHaveBeenCalled();
    expect(DataService._pbTransportMode).toBe("edge_rest");
    expect(DataService._isEcoPollingActive()).toBe(true);
  });

  it("3. blocks TV SSE and falls back to 5s polling when Match Play hides Day 2/3 pairings", async () => {
    const hiddenMatch = makeSampleMatchTournament({
      multiDayMatchPlay: true,
      showDay2Public: false
    });
    DataService._currentData = DataService.normalizeTournament(hiddenMatch);
    DataService.clientContext = { view: "leaderboard", tvMode: true, adminUnlocked: false };
    mockPbAdapter.fetchPublicTournament.mockResolvedValue({
      ok: true,
      serverTime: Date.now(),
      data: { ...hiddenMatch, pbId: "pb_t_match" }
    });

    await DataService._refreshPocketBaseTransport();

    expect(DataService._pbTransportMode).toBe("edge_rest");
    expect(mockPbAdapter.subscribeTournamentMatches).not.toHaveBeenCalled();
    expect(DataService._isEcoPollingActive()).toBe(true);
    expect(DataService._getEcoPollIntervalMs(0)).toBe(PB_ECO_TV_POLL_MS);
  });

  it("4. enables TV SSE for public Match Play and falls back to 5s polling if SSE attach fails", async () => {
    const publicMatch = makeSampleMatchTournament({
      multiDayMatchPlay: true,
      showDay2Public: true
    });
    DataService._currentData = DataService.normalizeTournament(publicMatch);
    DataService.clientContext = { view: "leaderboard", tvMode: true, adminUnlocked: false };
    mockPbAdapter.fetchPublicTournament.mockResolvedValue({
      ok: true,
      serverTime: Date.now(),
      data: { ...publicMatch, pbId: "pb_t_match_pub" }
    });

    await DataService._refreshPocketBaseTransport();
    expect(DataService._pbTransportMode).toBe("tv_sse");
    expect(mockPbAdapter.subscribeTournamentMatches).toHaveBeenCalledWith(
      "giai-hybrid-test",
      expect.any(Function)
    );

    // Giả lập lỗi SSE -> tự lùi về edge_rest + polling 5s
    mockPbAdapter.subscribeTournamentMatches.mockRejectedValueOnce(new Error("SSE_BLOCKED"));
    await DataService._refreshPocketBaseTransport();
    expect(DataService._pbTransportMode).toBe("edge_rest");
    expect(DataService._isEcoPollingActive()).toBe(true);
  });

  it("5. fetchEdgeLeaderboardOnce appends fresh=1 & cache:no-store on manual PocketBase refresh", async () => {
    DataService._edgeApiSupported = true;
    DataService.engine = "pocketbase";
    const sample = makeSampleStrokeTournament();
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: {
        get: (k) =>
          k === "Content-Type"
            ? "application/json"
            : k === "X-Edge-Cache"
              ? "BYPASS"
              : k === "X-Source-Engine"
                ? "pocketbase"
                : null
      },
      json: async () => ({ ok: true, sourceEngine: "pocketbase", tournament: sample })
    }));
    vi.stubGlobal("fetch", fetchMock);

    const res = await DataService.fetchEdgeLeaderboardOnce(true);
    expect(res).toEqual({ handled: true, ok: true });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/leaderboard?slug=giai-hybrid-test&engine=pocketbase&fresh=1",
      expect.objectContaining({ cache: "no-store" })
    );
  });

  it("6. Cloudflare _worker.js uses 4s TTL + fresh=1 bypass for PocketBase while preserving 15s TTL for RTDB", async () => {
    const cacheStore = new Map();
    const fakeCache = {
      match: vi.fn(async (req) => cacheStore.get(req.url)?.clone() || undefined),
      put: vi.fn(async (req, resp) => {
        cacheStore.set(req.url, resp.clone());
      })
    };
    vi.stubGlobal("caches", { default: fakeCache });

    const sampleStroke = makeSampleStrokeTournament();
    const upstreamFetch = vi.fn(async (url) => {
      if (String(url).includes("/api/dgl/public/")) {
        return new Response(JSON.stringify({ ok: true, data: sampleStroke }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      return new Response(JSON.stringify(sampleStroke), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    });
    vi.stubGlobal("fetch", upstreamFetch);

    const waitPromises = [];
    const ctx = { waitUntil: (p) => waitPromises.push(p) };
    const env = {
      POCKETBASE_URL: "https://api.dragonlivescore.com",
      FIREBASE_RTDB_URL: "https://rtdb.example.com",
      FIREBASE_TOURNAMENT_PATH: "dragon_livescore_tournament"
    };

    // 1. PocketBase MISS -> s-maxage=4, max-age=0, swr=5
    const r1 = await worker.fetch(
      new Request("https://dragonlivescore.com/api/leaderboard?slug=giai-a&engine=pocketbase"),
      env,
      ctx
    );
    await Promise.all(waitPromises);
    expect(r1.headers.get("X-Edge-Cache")).toBe("MISS");
    expect(r1.headers.get("Cache-Control")).toBe(
      "public, max-age=0, s-maxage=4, stale-while-revalidate=5"
    );

    // 2. PocketBase HIT from cache
    const r2 = await worker.fetch(
      new Request("https://dragonlivescore.com/api/leaderboard?slug=giai-a&engine=pocketbase"),
      env,
      ctx
    );
    expect(r2.headers.get("X-Edge-Cache")).toBe("HIT");

    // 3. PocketBase fresh=1 -> BYPASS edge cache, fetches upstream again, returns no-store
    const callsBefore = upstreamFetch.mock.calls.length;
    const r3 = await worker.fetch(
      new Request("https://dragonlivescore.com/api/leaderboard?slug=giai-a&engine=pocketbase&fresh=1"),
      env,
      ctx
    );
    await Promise.all(waitPromises);
    expect(r3.headers.get("X-Edge-Cache")).toBe("BYPASS");
    expect(r3.headers.get("Cache-Control")).toBe("no-store");
    expect(upstreamFetch.mock.calls.length).toBe(callsBefore + 1);

    // 4. RTDB -> keeps 15s TTL & ignores fresh=1 to protect Firebase Spark quota
    const r4 = await worker.fetch(
      new Request("https://dragonlivescore.com/api/leaderboard?slug=giai-a&engine=rtdb"),
      env,
      ctx
    );
    await Promise.all(waitPromises);
    expect(r4.headers.get("Cache-Control")).toBe(
      "public, max-age=5, s-maxage=15, stale-while-revalidate=30"
    );

    const r5 = await worker.fetch(
      new Request("https://dragonlivescore.com/api/leaderboard?slug=giai-a&engine=rtdb&fresh=1"),
      env,
      ctx
    );
    expect(r5.headers.get("X-Edge-Cache")).toBe("HIT");
  });

  it("7. computeTvConnectionState stays green live during quiet periods when realtime SSE is active", () => {
    const ts = new Date(2026, 11, 13, 9, 15, 0).getTime();
    const sseLive = computeTvConnectionState({
      connected: true,
      online: true,
      lastDataAt: ts,
      now: ts + 180_000, // 3 phút không có hố mới vẫn phải Xanh (không báo chậm giả!)
      pollMs: PB_ECO_TV_POLL_MS,
      mode: "firebase",
      realtime: true
    });
    expect(sseLive.level).toBe("live");
    expect(sseLive.dotClass).toBe("tv-dot-live");
    expect(sseLive.label).toContain("Trực tiếp SSE");

    const sseOffline = computeTvConnectionState({
      connected: false,
      online: true,
      lastDataAt: ts,
      now: ts + 10_000,
      pollMs: PB_ECO_TV_POLL_MS,
      mode: "firebase",
      realtime: true
    });
    expect(sseOffline.level).toBe("offline");
  });
});

describe("P1.1 Realtime Lifecycle, Concurrency, Privacy & Event Ordering", () => {
  let mockPbAdapter;
  let origLoadAdapter;
  let origEngine;
  let origMode;
  let origSlug;
  let origEdgeSupported;
  let origClientContext;
  let origAuthStatus;
  let origOnData;
  let origFetchEdge;
  let lifecycleHandlers;
  let settingsCb;
  let flightsCb;
  let matchesCb;
  let unsubSettings;
  let unsubFlights;
  let unsubMatches;

  beforeEach(() => {
    origLoadAdapter = DataService._loadPocketBaseAdapter;
    origEngine = DataService.engine;
    origMode = DataService.mode;
    origSlug = DataService.tournamentSlug;
    origEdgeSupported = DataService._edgeApiSupported;
    origClientContext = { ...DataService.clientContext };
    origAuthStatus = { ...DataService.authStatus };
    origOnData = DataService.onData;
    origFetchEdge = DataService.fetchEdgeLeaderboardOnce;

    lifecycleHandlers = {};
    settingsCb = null;
    flightsCb = null;
    matchesCb = null;
    unsubSettings = vi.fn(async () => {});
    unsubFlights = vi.fn(async () => {});
    unsubMatches = vi.fn(async () => {});

    vi.stubGlobal("document", { hidden: false, visibilityState: "visible" });
    vi.stubGlobal("navigator", { onLine: true });
    vi.stubGlobal("localStorage", {
      _m: new Map(),
      getItem(k) { return this._m.has(k) ? this._m.get(k) : null; },
      setItem(k, v) { this._m.set(k, String(v)); },
      removeItem(k) { this._m.delete(k); }
    });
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

    const sampleStroke = makeSampleStrokeTournament();
    mockPbAdapter = {
      fetchPublicTournament: vi.fn(async () => ({
        ok: true,
        serverTime: Date.now(),
        data: { ...sampleStroke, pbId: "pb_t_01", rev: 1 }
      })),
      setRealtimeLifecycleHandlers: vi.fn((h) => {
        lifecycleHandlers = h || {};
      }),
      subscribeTournamentSettings: vi.fn(async (_id, cb) => {
        settingsCb = cb;
        return unsubSettings;
      }),
      subscribeTournamentFlights: vi.fn(async (_slug, cb) => {
        flightsCb = cb;
        return unsubFlights;
      }),
      subscribeTournamentMatches: vi.fn(async (_slug, cb) => {
        matchesCb = cb;
        return unsubMatches;
      }),
      subscribeSingleFlight: vi.fn(async () => () => {}),
      subscribeSingleMatch: vi.fn(async () => () => {}),
      unsubscribeAll: vi.fn(async () => {}),
      deletePresence: vi.fn(async () => {}),
      getAuthState: vi.fn(() => ({ isAuthenticated: false, isTournamentAdmin: false, uid: "" }))
    };

    DataService._loadPocketBaseAdapter = vi.fn(async () => mockPbAdapter);
    DataService._pbAdapterInstance = mockPbAdapter;
    DataService.mode = "firebase";
    DataService.tournamentSlug = "giai-p1-rt";
    DataService.engine = "pocketbase";
    DataService._edgeApiSupported = false;
    DataService._pbTransportMode = "";
    DataService._rtdbTransportMode = "";
    DataService._currentData = null;
    DataService._serverConfirmedData = null;
    DataService._pbTournamentId = "";
    DataService._pbEntityIdMap = { flights: {}, matches: {} };
    DataService._fetchingPbPromise = null;
    DataService._ecoPausedByIdle = false;
    DataService._hasDeliveredOnce = false;
    DataService._lastDeliveredRevision = -1;
    DataService._lastDeliveredEntitySig = "";
    DataService._lastDeliveredSig = "";
    DataService._lastDeliveredPayloadRef = null;
    DataService._tournamentRevision = 0;
    DataService._lastServerEntityRev = new Map();
    DataService._etagCache = new Map();
    DataService._lastManualRefreshAt = 0;
    DataService.onData = null;
    DataService.authStatus.isSystemAdmin = false;
    DataService.clientContext = {
      view: "leaderboard",
      tvMode: false,
      adminUnlocked: false,
      caddieEntityType: "",
      caddieEntityId: ""
    };
  });

  afterEach(async () => {
    DataService._stopEcoPolling?.();
    if (DataService._persistTimer) {
      clearTimeout(DataService._persistTimer);
      DataService._persistTimer = null;
    }
    DataService._pendingPersistPayload = null;
    DataService._loadPocketBaseAdapter = origLoadAdapter;
    DataService._pbAdapterInstance = null;
    DataService.engine = origEngine;
    DataService.mode = origMode;
    DataService.tournamentSlug = origSlug;
    DataService._edgeApiSupported = origEdgeSupported;
    DataService.clientContext = origClientContext;
    DataService.authStatus = origAuthStatus;
    DataService.onData = origOnData;
    DataService.fetchEdgeLeaderboardOnce = origFetchEdge;
    await pbAdapterUnsubscribeAll();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("P1.1.1 attaches SSE ONLY when tvMode === true; public viewer never enters admin_sse or opens SSE", async () => {
    DataService._currentData = DataService.normalizeTournament(makeSampleStrokeTournament());
    DataService.clientContext = { view: "leaderboard", tvMode: false, adminUnlocked: false };

    await DataService._refreshPocketBaseTransport();

    expect(DataService._pbTransportMode).toBe("edge_rest");
    expect(DataService._pbTransportMode).not.toBe("admin_sse");
    expect(mockPbAdapter.subscribeTournamentSettings).not.toHaveBeenCalled();
    expect(mockPbAdapter.subscribeTournamentFlights).not.toHaveBeenCalled();
    expect(mockPbAdapter.subscribeTournamentMatches).not.toHaveBeenCalled();

    // Even if view changes to dashboard (non-leaderboard) without admin, public viewer stays on edge_rest
    DataService.clientContext = { view: "dashboard", tvMode: true, adminUnlocked: false };
    await DataService._refreshPocketBaseTransport();
    expect(DataService._pbTransportMode).toBe("edge_rest");
    expect(mockPbAdapter.subscribeTournamentFlights).not.toHaveBeenCalled();
  });

  it("P1.1.2 turning TV Mode off unsubscribes all subscriptions and clears lifecycle handlers", async () => {
    DataService._currentData = DataService.normalizeTournament(makeSampleStrokeTournament());
    DataService.clientContext = { view: "leaderboard", tvMode: true, adminUnlocked: false };

    await DataService._refreshPocketBaseTransport();
    expect(DataService._pbTransportMode).toBe("tv_sse");
    expect(mockPbAdapter.subscribeTournamentFlights).toHaveBeenCalledTimes(1);

    mockPbAdapter.unsubscribeAll.mockClear();
    mockPbAdapter.setRealtimeLifecycleHandlers.mockClear();

    DataService.clientContext = { view: "leaderboard", tvMode: false, adminUnlocked: false };
    await DataService._refreshPocketBaseTransport();

    expect(mockPbAdapter.unsubscribeAll).toHaveBeenCalledTimes(1);
    expect(mockPbAdapter.setRealtimeLifecycleHandlers).toHaveBeenCalledWith({});
    expect(DataService._pbTransportMode).toBe("edge_rest");
  });

  it("P1.1.3 route slug change ignores old slug SSE events and never mutates the newly opened tournament", async () => {
    const tA = makeSampleStrokeTournament({ name: "Tournament A" });
    DataService._currentData = DataService.normalizeTournament(tA);
    DataService.tournamentSlug = "giai-a";
    DataService.clientContext = { view: "leaderboard", tvMode: true, adminUnlocked: false };

    await DataService._refreshPocketBaseTransport();
    expect(DataService._pbTransportMode).toBe("tv_sse");
    const staleFlightsCb = flightsCb;
    expect(typeof staleFlightsCb).toBe("function");

    // Simulate navigating to Tournament B
    const tB = makeSampleStrokeTournament({ name: "Tournament B" });
    tB.flights[0].scores = { p1: { "1": 3 } };
    DataService.tournamentSlug = "giai-b";
    const normB = DataService.normalizeTournament(tB);
    DataService._currentData = normB;
    DataService._serverConfirmedData = normB;
    const delivered = [];
    DataService.onData = (d) => delivered.push(d);

    // Late event from old Tournament A arrives via old callback AND via direct _applyPocketBaseRealtimeEvent
    staleFlightsCb({
      action: "update",
      record: {
        id: "pb_fl_01",
        flight_id: "fl_01",
        slug: "giai-a",
        flightNumber: 1,
        flightName: "Flight 01",
        players: [{ id: "p1", name: "Nguyen Van A", hdc: 12 }],
        scores: { p1: { "1": 9 } },
        rev: 99,
        updatedAt: Date.now() + 10000
      }
    });
    DataService._applyPocketBaseRealtimeEvent("flight", {
      action: "update",
      record: {
        id: "pb_fl_01",
        flight_id: "fl_01",
        slug: "giai-a",
        flightNumber: 1,
        flightName: "Flight 01",
        players: [{ id: "p1", name: "Nguyen Van A", hdc: 12 }],
        scores: { p1: { "1": 8 } },
        rev: 100,
        updatedAt: Date.now() + 20000
      }
    });

    expect(delivered.length).toBe(0);
    expect(DataService._currentData.settings.name).toBe("Tournament B");
    expect(DataService._currentData.flights[0].scores.p1["1"]).toBe(3);
  });

  it("P1.1.4 mid-stream SSE disconnect falls back to 5s polling with strictly 1 timer (single-timer invariant)", async () => {
    vi.useFakeTimers();
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
    const clearTimeoutSpy = vi.spyOn(globalThis, "clearTimeout");

    DataService._currentData = DataService.normalizeTournament(makeSampleStrokeTournament());
    DataService.clientContext = { view: "leaderboard", tvMode: true, adminUnlocked: false };

    await DataService._refreshPocketBaseTransport();
    expect(DataService._pbTransportMode).toBe("tv_sse");
    expect(DataService._ecoPollTimer).toBeNull();
    expect(typeof lifecycleHandlers.onDisconnect).toBe("function");

    setTimeoutSpy.mockClear();
    clearTimeoutSpy.mockClear();

    // Trigger mid-stream SSE disconnect
    lifecycleHandlers.onDisconnect(["flights"]);

    expect(DataService._pbTransportMode).toBe("edge_rest");
    expect(DataService._isEcoPollingActive()).toBe(true);
    expect(DataService._ecoPollTimer).not.toBeNull();
    expect(setTimeoutSpy).toHaveBeenCalledTimes(1);
    expect(setTimeoutSpy.mock.calls[0][1]).toBe(PB_ECO_TV_POLL_MS);

    // Triggering _startEcoPolling again MUST cancel old timer so strictly 1 timer exists
    const firstTimer = DataService._ecoPollTimer;
    DataService._startEcoPolling();
    expect(clearTimeoutSpy).toHaveBeenCalledWith(firstTimer);
    expect(DataService._ecoPollTimer).not.toBeNull();

    // Calling onDisconnect again while already in edge_rest is a no-op
    const timerBeforeDup = DataService._ecoPollTimer;
    lifecycleHandlers.onDisconnect(["flights"]);
    expect(DataService._ecoPollTimer).toBe(timerBeforeDup);

    setTimeoutSpy.mockRestore();
    clearTimeoutSpy.mockRestore();
  });

  it("P1.1.5 concurrent SSE attach / reconnect does NOT create duplicate subscriptions (generation guard)", async () => {
    // 1. Test pocketbase-adapter.js generation guard directly with slow/out-of-order subscribe promises
    const unsub1 = vi.fn(async () => {});
    const unsub2 = vi.fn(async () => {});
    let resolveSub1;
    let resolveSub2;
    let callCount = 0;

    const fakePbClient = {
      filter: (expr, params) => `${expr}:${JSON.stringify(params)}`,
      realtime: { onDisconnect: null, subscribe: vi.fn(async () => () => {}) },
      collection: () => ({
        subscribe: vi.fn(() => {
          callCount++;
          if (callCount === 1) {
            return new Promise((r) => { resolveSub1 = () => r(unsub1); });
          }
          return new Promise((r) => { resolveSub2 = () => r(unsub2); });
        })
      })
    };

    const p1 = subscribeTournamentFlights("giai-concurrent", () => {}, { client: fakePbClient });
    // Let p1 pass await unsubscribeKey and enter subscribeFn
    await Promise.resolve();
    const p2 = subscribeTournamentFlights("giai-concurrent", () => {}, { client: fakePbClient });
    // Let p2 pass await unsubscribeKey and enter subscribeFn
    await Promise.resolve();

    // Resolve the second (newer) call first, then the first (stale) call later
    resolveSub2();
    await p2;
    resolveSub1();
    await p1;

    // Stale first subscription MUST be auto-unsubscribed immediately; newer one stays active
    expect(unsub1).toHaveBeenCalledTimes(1);
    expect(unsub2).not.toHaveBeenCalled();

    // Single flight concurrent subscribe + unsubscribeAll race
    let resolveSingle;
    const unsubSingle = vi.fn(async () => {});
    const fakeSinglePb = {
      realtime: { onDisconnect: null },
      collection: () => ({
        subscribe: vi.fn(() => new Promise((r) => { resolveSingle = () => r(unsubSingle); }))
      })
    };
    const pSingle = subscribeSingleFlight("pb_fl_race", () => {}, { client: fakeSinglePb });
    await Promise.resolve();
    await pbAdapterUnsubscribeAll();
    resolveSingle();
    await pSingle;
    expect(unsubSingle).toHaveBeenCalledTimes(1);

    // 2. Test DataService._refreshPocketBaseTransport concurrent calls (only latest token attaches)
    let resolveFirstFetch;
    const firstFetchDeferred = new Promise((r) => {
      resolveFirstFetch = r;
    });
    let fetchCalls = 0;
    const sample = makeSampleStrokeTournament();
    mockPbAdapter.fetchPublicTournament = vi.fn(() => {
      fetchCalls++;
      if (fetchCalls === 1) {
        return firstFetchDeferred;
      }
      return Promise.resolve({ ok: true, serverTime: Date.now(), data: { ...sample, pbId: "pb_t_01" } });
    });

    DataService._currentData = DataService.normalizeTournament(sample);
    DataService.clientContext = { view: "leaderboard", tvMode: true, adminUnlocked: false };

    const r1 = DataService._refreshPocketBaseTransport();
    const r2 = DataService._refreshPocketBaseTransport();
    resolveFirstFetch({ ok: true, serverTime: Date.now(), data: { ...sample, pbId: "pb_t_01" } });
    await Promise.all([r1, r2]);

    // Only the winning refresh attaches the flight subscription
    expect(mockPbAdapter.subscribeTournamentFlights).toHaveBeenCalledTimes(1);
  });

  it("P1.1.6 late SSE event arriving after unsubscribe is ignored", async () => {
    const sample = makeSampleStrokeTournament();
    DataService._currentData = DataService.normalizeTournament(sample);
    DataService.clientContext = { view: "leaderboard", tvMode: true, adminUnlocked: false };

    await DataService._refreshPocketBaseTransport();
    expect(DataService._pbTransportMode).toBe("tv_sse");
    const capturedFlightsCb = flightsCb;

    const delivered = [];
    DataService.onData = (d) => delivered.push(d);

    // Detach all PocketBase listeners (increments _pbSubGeneration)
    await DataService._detachPocketBaseListenersOnly();

    // Fire a late SSE event through the captured callback
    capturedFlightsCb({
      action: "update",
      record: {
        id: "pb_fl_01",
        flight_id: "fl_01",
        slug: "giai-p1-rt",
        flightNumber: 1,
        flightName: "Flight 01",
        players: [{ id: "p1", name: "Nguyen Van A", hdc: 12 }],
        scores: { p1: { "1": 7 } },
        rev: 10,
        updatedAt: Date.now() + 5000
      }
    });

    expect(delivered.length).toBe(0);
    expect(DataService._currentData.flights[0].scores.p1["1"]).toBe(4);
  });

  it("P1.1.7 Match Play with hidden Day 2/3 never attaches public match SSE and detaches if settings later hide Day 2/3", async () => {
    vi.useFakeTimers();

    // Case A: Starts hidden -> never attaches
    const hiddenMatch = makeSampleMatchTournament({ multiDayMatchPlay: true, showDay2Public: false });
    DataService._currentData = DataService.normalizeTournament(hiddenMatch);
    DataService.clientContext = { view: "leaderboard", tvMode: true, adminUnlocked: false };
    mockPbAdapter.fetchPublicTournament.mockResolvedValue({
      ok: true,
      serverTime: Date.now(),
      data: { ...hiddenMatch, pbId: "pb_t_mp" }
    });

    await DataService._refreshPocketBaseTransport();
    expect(DataService._pbTransportMode).toBe("edge_rest");
    expect(mockPbAdapter.subscribeTournamentMatches).not.toHaveBeenCalled();

    // Case B: Starts public -> attaches tv_sse, then settings event flips showDay2Public=false -> detaches!
    const publicMatch = makeSampleMatchTournament({ multiDayMatchPlay: true, showDay2Public: true });
    DataService._currentData = DataService.normalizeTournament(publicMatch);
    mockPbAdapter.fetchPublicTournament.mockResolvedValue({
      ok: true,
      serverTime: Date.now(),
      data: { ...publicMatch, pbId: "pb_t_mp_pub", rev: 1 }
    });

    await DataService._refreshPocketBaseTransport();
    expect(DataService._pbTransportMode).toBe("tv_sse");
    expect(mockPbAdapter.subscribeTournamentMatches).toHaveBeenCalledTimes(1);
    expect(typeof settingsCb).toBe("function");

    // Server updates settings to hide Day 2/3
    mockPbAdapter.fetchPublicTournament.mockResolvedValue({
      ok: true,
      serverTime: Date.now(),
      data: {
        ...publicMatch,
        pbId: "pb_t_mp_pub",
        rev: 2,
        settings: { ...publicMatch.settings, showDay2Public: false }
      }
    });

    settingsCb({
      action: "update",
      record: {
        id: "pb_t_mp_pub",
        slug: "giai-p1-rt",
        rev: 2,
        updatedAt: Date.now() + 1000,
        settings: { ...publicMatch.settings, showDay2Public: false }
      }
    });

    // Flush the scheduled setTimeout(() => _refreshPocketBaseTransport(), 0)
    await vi.runOnlyPendingTimersAsync();

    expect(mockPbAdapter.unsubscribeAll).toHaveBeenCalled();
    expect(DataService._pbTransportMode).toBe("edge_rest");
    expect(DataService._isEcoPollingActive()).toBe(true);
  });

  it("P1.1.8 manual refresh while tv_sse is active skips Edge (skipEdge: true) and never hits stale Edge cache", async () => {
    DataService._edgeApiSupported = true;
    DataService._currentData = DataService.normalizeTournament(makeSampleStrokeTournament());
    DataService.clientContext = { view: "leaderboard", tvMode: true, adminUnlocked: false };

    const edgeSpy = vi.fn(async () => ({ handled: true, ok: true }));
    DataService.fetchEdgeLeaderboardOnce = edgeSpy;

    await DataService._refreshPocketBaseTransport();
    expect(DataService._pbTransportMode).toBe("tv_sse");

    mockPbAdapter.fetchPublicTournament.mockClear();
    edgeSpy.mockClear();

    const res = await DataService.manualRefresh();
    expect(res.ok).toBe(true);
    expect(edgeSpy).not.toHaveBeenCalled();
    expect(mockPbAdapter.fetchPublicTournament).toHaveBeenCalledTimes(1);
  });

  it("P1.1.9 Event ordering: settings -> flight rev 2 -> stale flight rev 1 -> reconnect rev 3 never overwrites newer rev or duplicates flights", async () => {
    const baseTs = 1700000000000;
    const sample = makeSampleStrokeTournament({ name: "Initial Cup" });
    sample.flights[0].rev = 1;
    sample.flights[0].updatedAt = baseTs;

    mockPbAdapter.fetchPublicTournament.mockResolvedValueOnce({
      ok: true,
      serverTime: baseTs,
      data: { ...sample, pbId: "pb_t_01", rev: 1, updatedAt: baseTs }
    });

    DataService._currentData = DataService.normalizeTournament(sample);
    DataService.clientContext = { view: "leaderboard", tvMode: true, adminUnlocked: false };

    await DataService._refreshPocketBaseTransport();
    expect(DataService._pbTransportMode).toBe("tv_sse");
    expect(typeof settingsCb).toBe("function");
    expect(typeof flightsCb).toBe("function");
    expect(typeof lifecycleHandlers.onReconnect).toBe("function");

    // Step 1: settings event
    settingsCb({
      action: "update",
      record: {
        id: "pb_t_01",
        slug: "giai-p1-rt",
        rev: 2,
        updatedAt: baseTs + 1000,
        settings: { ...sample.settings, name: "Updated Cup Name" }
      }
    });
    expect(DataService._currentData.settings.name).toBe("Updated Cup Name");

    // Step 2: flight event (rev 2, hole 1 = 3)
    flightsCb({
      action: "update",
      record: {
        id: "pb_fl_01",
        flight_id: "fl_01",
        slug: "giai-p1-rt",
        flightNumber: 1,
        flightName: "Flight 01",
        players: [{ id: "p1", name: "Nguyen Van A", hdc: 12 }],
        scores: { p1: { "1": 3 } },
        rev: 2,
        updatedAt: baseTs + 2000
      }
    });
    expect(DataService._currentData.flights).toHaveLength(1);
    expect(DataService._currentData.flights[0].scores.p1["1"]).toBe(3);

    // Step 3: stale flight event (rev 1 / older updatedAt, hole 1 = 6) -> MUST BE IGNORED
    flightsCb({
      action: "update",
      record: {
        id: "pb_fl_01",
        flight_id: "fl_01",
        slug: "giai-p1-rt",
        flightNumber: 1,
        flightName: "Flight 01",
        players: [{ id: "p1", name: "Nguyen Van A", hdc: 12 }],
        scores: { p1: { "1": 6 } },
        rev: 1,
        updatedAt: baseTs + 500
      }
    });
    expect(DataService._currentData.flights[0].scores.p1["1"]).toBe(3);

    // Also test same rev with older updatedAt -> MUST BE IGNORED
    flightsCb({
      action: "update",
      record: {
        id: "pb_fl_01",
        flight_id: "fl_01",
        slug: "giai-p1-rt",
        flightNumber: 1,
        flightName: "Flight 01",
        players: [{ id: "p1", name: "Nguyen Van A", hdc: 12 }],
        scores: { p1: { "1": 7 } },
        rev: 2,
        updatedAt: baseTs + 1500
      }
    });
    expect(DataService._currentData.flights[0].scores.p1["1"]).toBe(3);

    // Step 4: reconnect event triggers fresh snapshot fetch (rev 3, hole 1 = 3, hole 2 = 4) -> no duplicate flights
    const rev3Tournament = makeSampleStrokeTournament({ name: "Updated Cup Name" });
    rev3Tournament.flights[0].scores = { p1: { "1": 3, "2": 4 } };
    rev3Tournament.flights[0].rev = 3;
    rev3Tournament.flights[0].updatedAt = baseTs + 3000;
    mockPbAdapter.fetchPublicTournament.mockResolvedValueOnce({
      ok: true,
      serverTime: baseTs + 3000,
      revision: 3,
      data: { ...rev3Tournament, pbId: "pb_t_01", rev: 3, updatedAt: baseTs + 3000 }
    });

    lifecycleHandlers.onReconnect();
    await vi.waitFor(() => {
      expect(DataService._currentData.flights[0].scores.p1["2"]).toBe(4);
    });

    expect(DataService._currentData.flights).toHaveLength(1);
    expect(DataService._currentData.flights[0].id).toBe("fl_01");
    expect(DataService._currentData.flights[0].scores.p1["1"]).toBe(3);
    expect(DataService._currentData.flights[0].scores.p1["2"]).toBe(4);
  });
});
