import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  FAILOVER_STATES,
  FAILOVER_DEFAULTS,
  computePercentile,
  buildDimensionKey,
  createTelemetryStore,
  summarizePerformanceMetrics,
  computeFreshnessStatus,
  createFailoverStateMachineState,
  recordFailoverFailure,
  markFailoverCommitted,
  recordFailoverRecoveryProbe,
  recordHealthyChecksum,
  computeTournamentParityDigest
} from "../js/services/engine-telemetry.js";
import { computeTvConnectionState } from "../js/app/tv-mode.js";
import { buildOpsMonitorSnapshot } from "../js/services/ops-monitor.js";
import { DataService, createBlankTournament } from "../js/services/data-service.js";
import { PB_ECO_TV_POLL_MS } from "../js/services/data/constants.js";

function makeSampleTournament(scoreVal = 4, name = "P1 Failover Cup") {
  const t = createBlankTournament({ name, formatType: "stroke_net" });
  t.flights = [
    {
      id: "fl_01",
      pbId: "pb_fl_01",
      flightNumber: 1,
      flightName: "Flight 01",
      players: [{ id: "p1", name: "Tran Van B", hdc: 10 }],
      scores: { p1: { "1": scoreVal } },
      updatedAt: 1700000000000
    }
  ];
  return t;
}

describe("P1.2 Engine & Render Telemetry", () => {
  it("computes p50 and p95 percentiles accurately including edge cases", () => {
    expect(computePercentile([], 50)).toBeNull();
    expect(computePercentile(["bad", -5, NaN], 95)).toBeNull();
    expect(computePercentile([42.34], 50)).toBe(42.3);
    expect(computePercentile([42.34], 95)).toBe(42.3);

    const samples = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
    expect(computePercentile(samples, 50)).toBe(55);
    expect(computePercentile(samples, 95)).toBe(95.5);

    // Unsorted input yields identical percentile
    const shuffled = [90, 10, 70, 30, 100, 50, 20, 80, 40, 60];
    expect(computePercentile(shuffled, 50)).toBe(55);
    expect(computePercentile(shuffled, 95)).toBe(95.5);
  });

  it("records fetch, SSE, render, edge cache, fallback, offline queue and dimensional metrics via createTelemetryStore", () => {
    const store = createTelemetryStore();
    const t0 = 1_700_000_000_000;

    // Fetch latency + Edge HIT / MISS / BYPASS + dimensional breakdown
    store.recordFetch({
      latencyMs: 25,
      engine: "pocketbase",
      transport: "edge_rest",
      view: "leaderboard",
      visibility: "visible",
      edgeCache: "HIT",
      ok: true,
      now: t0
    });
    store.recordFetch({
      latencyMs: 120,
      engine: "pocketbase",
      transport: "edge_rest",
      view: "leaderboard",
      visibility: "visible",
      edgeCache: "MISS",
      ok: true,
      now: t0 + 1000
    });
    store.recordFetch({
      latencyMs: 95,
      engine: "pocketbase",
      transport: "edge_rest",
      view: "leaderboard",
      visibility: "hidden",
      edgeCache: "BYPASS",
      ok: true,
      now: t0 + 2000
    });
    store.recordFetch({
      latencyMs: 310,
      engine: "rtdb",
      transport: "rtdb_rest",
      view: "caddie",
      visibility: "visible",
      ok: false,
      fallback: true,
      now: t0 + 3000
    });

    // SSE lifecycle: connected -> event -> reconnect -> disconnected
    store.recordSse({
      event: "connected",
      engine: "pocketbase",
      transport: "tv_sse",
      view: "tv",
      visibility: "visible",
      now: t0 + 4000
    });
    store.recordSse({
      event: "event",
      engine: "pocketbase",
      transport: "tv_sse",
      view: "tv",
      visibility: "visible",
      now: t0 + 6000
    });
    store.recordSse({
      event: "reconnect",
      engine: "pocketbase",
      transport: "tv_sse",
      view: "tv",
      visibility: "visible",
      now: t0 + 14000
    });
    store.recordSse({
      event: "disconnected",
      engine: "pocketbase",
      transport: "tv_sse",
      view: "tv",
      visibility: "visible",
      now: t0 + 24000
    });

    // Render metrics
    store.recordRender({ mode: "full", durationMs: 18.4 });
    store.recordRender({ mode: "incremental", durationMs: 2.1 });
    store.recordRender({ mode: "incremental", durationMs: 3.5 });

    // Offline queue telemetry
    const queue = [
      { id: "op1", queuedAt: t0 + 15000, retryCount: 2, nextRetryAt: t0 + 30000 },
      { id: "op2", queuedAt: t0 + 20000, retryCount: 1, nextRetryAt: t0 + 35000 }
    ];
    store.recordOfflineQueue({ queue, now: t0 + 25000 });

    const summary = store.getSummary({ now: t0 + 26000, localOfflineQueue: queue });

    expect(summary.fetchLatencyMs.count).toBe(4);
    expect(summary.fetchLatencyMs.last).toBe(310);
    expect(summary.fetchLatencyMs.p50).toBe(107.5);
    expect(summary.fetchLatencyMs.p95).toBeGreaterThanOrEqual(250);

    expect(summary.sseReconnectCount).toBe(1);
    expect(summary.sseConnectedDurationMs).toBe(20000); // 10s + 10s
    expect(summary.lastEventAt).toBe(t0 + 6000);
    // latestUpdateAt = max(lastEventAt=t0+6000, lastSyncAt=t0+2000) = t0+6000 -> freshness at t0+26000 = 20000ms
    expect(summary.leaderboardFreshnessMs).toBe(20000);

    expect(summary.fullRenderCount).toBe(1);
    expect(summary.incrementalRenderCount).toBe(2);
    expect(summary.renderDurationMs.count).toBe(3);
    expect(summary.renderDurationMs.p50).toBe(3.5);
    expect(summary.renderDurationMs.last).toBe(3.5);

    expect(summary.edgeHitCount).toBe(1);
    expect(summary.edgeMissCount).toBe(1);
    expect(summary.edgeBypassCount).toBe(1);
    expect(summary.fallbackCount).toBe(1);

    expect(summary.offlineQueueOldestAgeMs).toBe(11000); // (t0+26000) - (t0+15000)
    expect(summary.offlineQueueRetryCount).toBe(2);
    expect(summary.offlineQueueNextRetryAt).toBe(t0 + 30000);

    // Dimensional breakdown (engine x transport x view x visibility)
    const dimKey1 = buildDimensionKey({
      engine: "pocketbase",
      transport: "edge_rest",
      view: "leaderboard",
      visibility: "visible"
    });
    const dimKey2 = buildDimensionKey({
      engine: "pocketbase",
      transport: "edge_rest",
      view: "leaderboard",
      visibility: "hidden"
    });
    const dimKey3 = buildDimensionKey({
      engine: "rtdb",
      transport: "rtdb_rest",
      view: "caddie",
      visibility: "visible"
    });

    expect(summary.byDimension[dimKey1]).toMatchObject({
      engine: "pocketbase",
      transport: "edge_rest",
      view: "leaderboard",
      visibility: "visible",
      count: 2,
      errorCount: 0
    });
    expect(summary.byDimension[dimKey2]).toMatchObject({
      visibility: "hidden",
      count: 1
    });
    expect(summary.byDimension[dimKey3]).toMatchObject({
      engine: "rtdb",
      transport: "rtdb_rest",
      view: "caddie",
      errorCount: 1
    });
  });

  it("X-Edge-Cache: BYPASS increments edgeBypassCount and NEVER increments edgeCacheMisses or edgeMissCount", () => {
    const origStats = { ...DataService.stats };
    const origStore = DataService._telemetryStore;
    try {
      DataService._telemetryStore = createTelemetryStore();
      DataService.stats = {
        ...DataService.stats,
        edgeCacheHits: 0,
        edgeCacheMisses: 0,
        edgeHitCount: 0,
        edgeMissCount: 0,
        edgeBypassCount: 0
      };

      DataService.recordFetchTelemetry({ latencyMs: 45, engine: "pocketbase", transport: "edge_rest", edgeCache: "BYPASS", ok: true });
      DataService.recordFetchTelemetry({ latencyMs: 50, engine: "pocketbase", transport: "edge_rest", edgeCache: "BYPASS", ok: true });

      expect(DataService.stats.edgeBypassCount).toBe(2);
      expect(DataService.stats.edgeCacheMisses).toBe(0);
      expect(DataService.stats.edgeMissCount).toBe(0);

      const summary = summarizePerformanceMetrics({
        ...DataService._telemetryStore.stats,
        ...DataService.stats
      });
      expect(summary.edgeBypassCount).toBe(2);
      expect(summary.edgeMissCount).toBe(0);
    } finally {
      DataService.stats = origStats;
      DataService._telemetryStore = origStore;
    }
  });

  it("buildOpsMonitorSnapshot surfaces performance and failoverMachine cleanly", () => {
    const t0 = 1_700_000_100_000;
    const store = createTelemetryStore();
    store.recordFetch({ latencyMs: 35, engine: "pocketbase", transport: "edge_rest", view: "leaderboard", edgeCache: "HIT", now: t0 - 2000 });
    store.recordRender({ mode: "incremental", durationMs: 4.2 });

    const snap = buildOpsMonitorSnapshot({
      engine: "pocketbase",
      mode: "firebase",
      pbTransportMode: "tv_sse",
      connected: true,
      stats: store.stats,
      failoverState: {
        status: FAILOVER_STATES.DEGRADED,
        consecutiveFailures: 2,
        lastTransitionAt: t0 - 5000,
        cooldownUntil: t0 + 30_000,
        lastKnownGoodChecksum: "abcd1234",
        lastKnownGoodAt: t0 - 10_000
      },
      now: t0
    });

    expect(snap.performance).toBeDefined();
    expect(snap.performance.fetchLatencyMs.p50).toBe(35);
    expect(snap.performance.edgeHitCount).toBe(1);
    expect(snap.performance.incrementalRenderCount).toBe(1);
    expect(snap.performance.renderDurationMs.last).toBe(4.2);

    expect(snap.failoverMachine).toBeDefined();
    expect(snap.failoverMachine.status).toBe(FAILOVER_STATES.DEGRADED);
    expect(snap.failoverMachine.consecutiveFailures).toBe(2);
    expect(snap.failoverMachine.inCooldown).toBe(true);
    expect(snap.failoverMachine.lastKnownGoodChecksum).toBe("abcd1234");
  });
});

describe("P1.3 Freshness Indicators & TV Connection State", () => {
  const baseNow = new Date(2026, 11, 13, 10, 30, 0).getTime();

  it("formats SSE healthy (<5s) as 'Trực tiếp SSE • 1 giây trước'", () => {
    const res = computeFreshnessStatus({
      now: baseNow,
      lastSyncAt: baseNow - 1000,
      lastEventAt: baseNow - 1000,
      sseHeartbeatAt: baseNow - 1000,
      transport: "tv_sse",
      isOnline: true,
      connected: true,
      isTvMode: true
    });
    expect(res.level).toBe("healthy");
    expect(res.isStale).toBe(false);
    expect(res.ageSec).toBe(1);
    expect(res.label).toBe("Trực tiếp SSE • 1 giây trước");

    const tvState = computeTvConnectionState({
      connected: true,
      online: true,
      lastSyncAt: baseNow - 1000,
      lastEventAt: baseNow - 1000,
      sseHeartbeatAt: baseNow - 1000,
      now: baseNow,
      mode: "firebase",
      realtime: true,
      transport: "tv_sse"
    });
    expect(tvState.level).toBe("live");
    expect(tvState.dotClass).toBe("tv-dot-live");
    expect(tvState.label).toContain("Trực tiếp SSE • 1 giây trước");
  });

  it("formats Edge healthy (<15s) as 'Cập nhật Edge • 4 giây trước'", () => {
    const res = computeFreshnessStatus({
      now: baseNow,
      lastSyncAt: baseNow - 4000,
      transport: "edge_rest",
      isOnline: true,
      connected: true,
      isTvMode: false
    });
    expect(res.level).toBe("healthy");
    expect(res.isStale).toBe(false);
    expect(res.ageSec).toBe(4);
    expect(res.label).toBe("Cập nhật Edge • 4 giây trước");

    const tvState = computeTvConnectionState({
      connected: true,
      online: true,
      lastSyncAt: baseNow - 4000,
      now: baseNow,
      pollMs: PB_ECO_TV_POLL_MS,
      mode: "firebase",
      realtime: false,
      transport: "edge_rest"
    });
    expect(tvState.level).toBe("live");
    expect(tvState.label).toContain("Cập nhật Edge • 4 giây trước");
  });

  it("detects Warning (>30s) and Critical (>60s: 'Dữ liệu có thể đã cũ • 65 giây trước')", () => {
    const warn = computeFreshnessStatus({
      now: baseNow,
      lastSyncAt: baseNow - 45_000,
      transport: "edge_rest",
      isOnline: true,
      connected: true
    });
    expect(warn.level).toBe("warning");
    expect(warn.isStale).toBe(true);
    expect(warn.label).toBe("Cập nhật chậm • 45 giây trước");

    const crit = computeFreshnessStatus({
      now: baseNow,
      lastSyncAt: baseNow - 65_000,
      transport: "edge_rest",
      isOnline: true,
      connected: true
    });
    expect(crit.level).toBe("critical");
    expect(crit.isStale).toBe(true);
    expect(crit.label).toBe("Dữ liệu có thể đã cũ • 65 giây trước");

    const tvCrit = computeTvConnectionState({
      connected: true,
      online: true,
      lastSyncAt: baseNow - 65_000,
      now: baseNow,
      pollMs: PB_ECO_TV_POLL_MS,
      mode: "firebase",
      realtime: false,
      transport: "edge_rest"
    });
    expect(tvCrit.level).toBe("stale");
    expect(tvCrit.freshnessLevel).toBe("critical");
    expect(tvCrit.label).toContain("Dữ liệu có thể đã cũ • 65 giây trước");
  });

  it("keeps quiet-period SSE connected heartbeat green without false stale", () => {
    const res = computeFreshnessStatus({
      now: baseNow,
      lastSyncAt: baseNow - 180_000, // 3 minutes since last score change
      lastEventAt: baseNow - 180_000,
      sseHeartbeatAt: baseNow - 5_000, // SSE connection heartbeat fresh (5s ago)
      transport: "tv_sse",
      isOnline: true,
      connected: true,
      isTvMode: true
    });
    expect(res.level).toBe("healthy");
    expect(res.isStale).toBe(false);
    expect(res.label).toContain("Trực tiếp SSE");

    const tvState = computeTvConnectionState({
      connected: true,
      online: true,
      lastSyncAt: baseNow - 180_000,
      sseHeartbeatAt: baseNow - 5_000,
      now: baseNow,
      mode: "firebase",
      realtime: true,
      transport: "tv_sse"
    });
    expect(tvState.level).toBe("live");
    expect(tvState.dotClass).toBe("tv-dot-live");
    expect(tvState.freshnessLevel).toBe("healthy");
  });

  it("displays clear offline text when offline or disconnected", () => {
    const offlineWithData = computeFreshnessStatus({
      now: baseNow,
      lastSyncAt: baseNow - 12_000,
      transport: "edge_rest",
      isOnline: false,
      connected: false
    });
    expect(offlineWithData.level).toBe("offline");
    expect(offlineWithData.isStale).toBe(true);
    expect(offlineWithData.label).toBe("Mất kết nối • 12 giây trước");

    const offlineNoData = computeFreshnessStatus({
      now: baseNow,
      lastSyncAt: 0,
      transport: "edge_rest",
      isOnline: false,
      connected: false
    });
    expect(offlineNoData.level).toBe("offline");
    expect(offlineNoData.label).toBe("Mất kết nối • Chưa có dữ liệu");

    const tvOffline = computeTvConnectionState({
      connected: false,
      online: false,
      lastDataAt: baseNow - 12_000,
      now: baseNow,
      mode: "firebase",
      realtime: false
    });
    expect(tvOffline.level).toBe("offline");
    expect(tvOffline.dotClass).toBe("tv-dot-offline");
    expect(tvOffline.label).toContain("Mất kết nối");
  });
});

describe("P1.11 Failover State Machine, Hysteresis, Cooldown, Dry-Run Parity & Pre-Failback Sync", () => {
  it("walks full lifecycle: healthy -> degraded (1..2) -> failover_pending (3) -> failed_over -> recovering (1..2) -> healthy (3)", () => {
    const t0 = 1_700_000_000_000;
    let st = createFailoverStateMachineState();
    expect(st.status).toBe(FAILOVER_STATES.HEALTHY);

    // Track lastKnownGoodChecksum while healthy
    st = recordHealthyChecksum(st, { checksum: "chk_good_01", now: t0 });
    expect(st.lastKnownGoodChecksum).toBe("chk_good_01");
    expect(st.lastKnownGoodAt).toBe(t0);

    // 1st failure -> degraded, should NOT trigger failover
    let r = recordFailoverFailure(st, { now: t0 + 1000, reason: "PB_HTTP_503", engine: "pocketbase" });
    st = r.state;
    expect(st.status).toBe(FAILOVER_STATES.DEGRADED);
    expect(st.consecutiveFailures).toBe(1);
    expect(r.shouldTriggerFailover).toBe(false);

    // Checksum update is ignored while not healthy
    const unchanged = recordHealthyChecksum(st, { checksum: "chk_bad", now: t0 + 1500 });
    expect(unchanged.lastKnownGoodChecksum).toBe("chk_good_01");

    // 2nd failure -> still degraded, should NOT trigger failover (hysteresis)
    r = recordFailoverFailure(st, { now: t0 + 2000, reason: "PB_HTTP_503", engine: "pocketbase" });
    st = r.state;
    expect(st.status).toBe(FAILOVER_STATES.DEGRADED);
    expect(st.consecutiveFailures).toBe(2);
    expect(r.shouldTriggerFailover).toBe(false);

    // 3rd failure -> failover_pending, SHOULD trigger failover
    r = recordFailoverFailure(st, { now: t0 + 3000, reason: "PB_HTTP_503", engine: "pocketbase" });
    st = r.state;
    expect(st.status).toBe(FAILOVER_STATES.FAILOVER_PENDING);
    expect(st.consecutiveFailures).toBe(3);
    expect(r.shouldTriggerFailover).toBe(true);

    // Commit failover -> failed_over + cooldown set
    st = markFailoverCommitted(st, {
      now: t0 + 4000,
      fromEngine: "pocketbase",
      toEngine: "rtdb",
      reason: "PB_HTTP_503",
      cooldownMs: FAILOVER_DEFAULTS.cooldownMs
    });
    expect(st.status).toBe(FAILOVER_STATES.FAILED_OVER);
    expect(st.active).toBe(true);
    expect(st.cooldownUntil).toBe(t0 + 4000 + FAILOVER_DEFAULTS.cooldownMs);

    // 1st healthy probe -> recovering, NOT ready for failback (no auto-failback on single healthy response)
    let p = recordFailoverRecoveryProbe(st, { now: t0 + 20_000, ok: true });
    st = p.state;
    expect(st.status).toBe(FAILOVER_STATES.RECOVERING);
    expect(st.consecutiveRecoverySuccesses).toBe(1);
    expect(p.readyForFailback).toBe(false);
    expect(p.recovered).toBe(false);

    // 2nd healthy probe -> still recovering, NOT ready yet
    p = recordFailoverRecoveryProbe(st, { now: t0 + 30_000, ok: true });
    st = p.state;
    expect(st.status).toBe(FAILOVER_STATES.RECOVERING);
    expect(st.consecutiveRecoverySuccesses).toBe(2);
    expect(p.readyForFailback).toBe(false);

    // 3rd healthy probe -> healthy & readyForFailback
    p = recordFailoverRecoveryProbe(st, { now: t0 + 40_000, ok: true });
    st = p.state;
    expect(st.status).toBe(FAILOVER_STATES.HEALTHY);
    expect(st.active).toBe(false);
    expect(st.consecutiveRecoverySuccesses).toBe(3);
    expect(p.readyForFailback).toBe(true);
    expect(p.recovered).toBe(true);
  });

  it("enforces cooldown to prevent immediate ping-pong flapping right after failover", () => {
    const t0 = 1_700_000_000_000;
    let st = createFailoverStateMachineState();
    st = markFailoverCommitted(st, {
      now: t0,
      fromEngine: "pocketbase",
      toEngine: "rtdb",
      reason: "PB_HTTP_503",
      cooldownMs: 60_000
    });

    // 3 failures on the new engine within cooldown window (t0 + 5s) -> skippedByCooldown!
    let r = recordFailoverFailure(st, { now: t0 + 1000, reason: "RTDB_ERROR", engine: "rtdb" });
    r = recordFailoverFailure(r.state, { now: t0 + 2000, reason: "RTDB_ERROR", engine: "rtdb" });
    r = recordFailoverFailure(r.state, { now: t0 + 3000, reason: "RTDB_ERROR", engine: "rtdb" });
    expect(r.shouldTriggerFailover).toBe(false);
    expect(r.skippedByCooldown).toBe(true);

    // After cooldown expires (t0 + 61s) -> allowed to trigger failover again
    const rAfter = recordFailoverFailure(r.state, { now: t0 + 61_000, reason: "RTDB_ERROR", engine: "rtdb" });
    expect(rAfter.skippedByCooldown).toBe(false);
    expect(rAfter.shouldTriggerFailover).toBe(true);
    expect(rAfter.state.status).toBe(FAILOVER_STATES.FAILOVER_PENDING);
  });

  describe("DataService integration: hysteresis, dryRunParityCheck, syncStandbyBeforeFailback", () => {
    let origState;

    beforeEach(() => {
      origState = {
        mode: DataService.mode,
        engine: DataService.engine,
        slug: DataService.tournamentSlug,
        currentData: DataService._currentData,
        failoverState: DataService.failoverState,
        failoverHistory: DataService.failoverHistory,
        standbyState: DataService.standbyState,
        clientContext: { ...DataService.clientContext },
        authStatus: { ...DataService.authStatus },
        readRaw: DataService._readEngineSnapshotRaw,
        writeFull: DataService._writeFullShardedTournamentRemote,
        tryRtdb: DataService._tryAutoFailoverToRtdb,
        flushOffline: DataService.flushOfflineQueue,
        activateEngine: DataService._activateEngine
      };

      vi.stubGlobal("navigator", { onLine: true });
      DataService.mode = "firebase";
      DataService.engine = "pocketbase";
      DataService.tournamentSlug = "giai-failover-p1";
      DataService.failoverState = createFailoverStateMachineState();
      DataService.failoverHistory = [];
      DataService._failoverInFlight = false;
      DataService.clientContext = { ...DataService.clientContext, adminUnlocked: true };
      DataService.flushOfflineQueue = vi.fn(async () => {});
    });

    afterEach(() => {
      DataService.mode = origState.mode;
      DataService.engine = origState.engine;
      DataService.tournamentSlug = origState.slug;
      DataService._currentData = origState.currentData;
      DataService.failoverState = origState.failoverState;
      DataService.failoverHistory = origState.failoverHistory;
      DataService.standbyState = origState.standbyState;
      DataService.clientContext = origState.clientContext;
      DataService.authStatus = origState.authStatus;
      DataService._readEngineSnapshotRaw = origState.readRaw;
      DataService._writeFullShardedTournamentRemote = origState.writeFull;
      DataService._tryAutoFailoverToRtdb = origState.tryRtdb;
      DataService.flushOfflineQueue = origState.flushOffline;
      DataService._activateEngine = origState.activateEngine;
      vi.unstubAllGlobals();
    });

    it("hysteresis: 1-2 transient failures do NOT switch engine; 3rd triggers failover", async () => {
      const tryRtdbSpy = vi.fn(async () => true);
      DataService._tryAutoFailoverToRtdb = tryRtdbSpy;

      const f1 = await DataService._reportEngineFailure("pocketbase", new Error("503"), "PB_HTTP_503");
      expect(f1.shouldTriggerFailover).toBe(false);
      expect(f1.failedOver).toBe(false);
      expect(DataService.failoverState.status).toBe(FAILOVER_STATES.DEGRADED);
      expect(tryRtdbSpy).not.toHaveBeenCalled();

      const f2 = await DataService._reportEngineFailure("pocketbase", new Error("503"), "PB_HTTP_503");
      expect(f2.shouldTriggerFailover).toBe(false);
      expect(tryRtdbSpy).not.toHaveBeenCalled();

      const f3 = await DataService._reportEngineFailure("pocketbase", new Error("503"), "PB_HTTP_503");
      expect(f3.shouldTriggerFailover).toBe(true);
      expect(f3.failedOver).toBe(true);
      expect(tryRtdbSpy).toHaveBeenCalledTimes(1);
    });

    it("tracks lastKnownGoodChecksum on healthy sync via _recordEngineSuccess", () => {
      const t = DataService.normalizeTournament(makeSampleTournament(4));
      DataService._currentData = t;
      const expectedChecksum = computeTournamentParityDigest(t).checksum;

      DataService._recordEngineSuccess("pocketbase");
      expect(DataService.failoverState.status).toBe(FAILOVER_STATES.HEALTHY);
      expect(DataService.failoverState.lastKnownGoodChecksum).toBe(expectedChecksum);
      expect(DataService.failoverState.lastKnownGoodAt).toBeGreaterThan(0);
    });

    it("dryRunParityCheck is read-only and returns structured checksums & differences", async () => {
      const primaryDoc = DataService.normalizeTournament(makeSampleTournament(4));
      const standbyDoc = DataService.normalizeTournament(makeSampleTournament(5));
      const writeSpy = vi.fn(async () => {});
      DataService._writeFullShardedTournamentRemote = writeSpy;
      DataService._readEngineSnapshotRaw = vi.fn(async (eng) => {
        if (eng === "pocketbase") return { supported: true, data: primaryDoc };
        return { supported: true, data: standbyDoc };
      });

      const beforeStandby = { ...DataService.standbyState };
      const res = await DataService.dryRunParityCheck("giai-failover-p1");

      expect(writeSpy).not.toHaveBeenCalled();
      expect(res.ok).toBe(true);
      expect(res.match).toBe(false);
      expect(res.inSync).toBe(false);
      expect(res.primaryEngine).toBe("pocketbase");
      expect(res.standbyEngine).toBe("rtdb");
      expect(res.primaryChecksum).toBeTruthy();
      expect(res.standbyChecksum).toBeTruthy();
      expect(res.primaryChecksum).not.toBe(res.standbyChecksum);
      expect(res.differences).toBeDefined();
      expect(res.differences.entityDiffs.length).toBeGreaterThan(0);
      // Read-only: does not mutate standbyState
      expect(DataService.standbyState).toEqual(beforeStandby);
    });

    it("syncStandbyBeforeFailback syncs standby and updates standbyState & failoverState cleanly", async () => {
      // Simulate currently failed over to RTDB, preparing to fail back to PocketBase
      DataService.engine = "rtdb";
      const rtdbDoc = DataService.normalizeTournament(makeSampleTournament(4));
      let pbDoc = DataService.normalizeTournament(makeSampleTournament(3));
      pbDoc.flights[0].scores = { p1: {} }; // PB behind by 1 score

      DataService.failoverState = markFailoverCommitted(createFailoverStateMachineState(), {
        now: Date.now() - 10_000,
        fromEngine: "pocketbase",
        toEngine: "rtdb",
        reason: "PB_HTTP_503"
      });

      DataService._readEngineSnapshotRaw = vi.fn(async (eng) => {
        if (eng === "rtdb") return { supported: true, data: rtdbDoc };
        return { supported: true, data: pbDoc };
      });
      const writeSpy = vi.fn(async (_slug, payload) => {
        pbDoc = DataService.normalizeTournament(JSON.parse(JSON.stringify(payload)));
      });
      DataService._writeFullShardedTournamentRemote = writeSpy;

      const res = await DataService.syncStandbyBeforeFailback("giai-failover-p1");

      expect(writeSpy).toHaveBeenCalledTimes(1);
      expect(writeSpy).toHaveBeenCalledWith("giai-failover-p1", expect.any(Object), {
        requiredEngine: "pocketbase"
      });
      expect(res.ok).toBe(true);
      expect(res.readyForFailback).toBe(true);
      expect(res.targetEngine).toBe("pocketbase");
      expect(res.preParity.match).toBe(false);
      expect(res.postParity.match).toBe(true);
      expect(DataService.standbyState.inSync).toBe(true);
      expect(DataService.standbyState.verified).toBe(true);
      expect(DataService.failoverState.status).toBe(FAILOVER_STATES.RECOVERING);
      // Must NOT auto-switch engine on its own; stays on rtdb until explicit Admin failback
      expect(DataService.engine).toBe("rtdb");
    });
  });
});
