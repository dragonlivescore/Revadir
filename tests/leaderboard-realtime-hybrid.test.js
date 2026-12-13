import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import worker from "../public/_worker.js";
import { DataService, createBlankTournament } from "../js/services/data-service.js";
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
