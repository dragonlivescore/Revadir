import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";

import { LifecycleScheduler, appScheduler } from "../js/services/lifecycle-scheduler.js";
import {
  TournamentRepository,
  SyncCoordinator,
  OfflineMutationQueue,
  PresenceService,
  AuditRepository,
  BackupService,
  EngineFailoverController,
  createDataServiceRuntime
} from "../js/services/domain/index.js";
import { DataService } from "../js/services/data-service.js";
import { RTDB_SERVER_TIMESTAMP, loadFirebaseAdapter } from "../js/services/firebase-lazy.js";
import { parseTvUrlParams as parseTvUrlParamsFast } from "../js/app/tv-params.js";
import { parseTvUrlParams as parseTvUrlParamsFull } from "../js/app/tv-mode.js";
import {
  loadAdminActions,
  loadCaddieModule,
  loadTvMode
} from "../js/app/lazy-loaders.js";

describe("P2 Architecture — LifecycleScheduler, Domain Services & Bundle Splitting", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    appScheduler.disposeAll();
  });

  afterEach(() => {
    appScheduler.disposeAll();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe("P2.2 Centralized LifecycleScheduler", () => {
    it("1. Chống trùng lặp timer cùng key và giải phóng khi timeout chạy xong", () => {
      const sched = new LifecycleScheduler();
      const hits = [];

      sched.scheduleTimeout("sync:test", () => hits.push("first"), 1000, { group: "sync" });
      expect(sched.getActiveCount("sync")).toBe(1);

      // Đặt lại cùng key phải hủy bản cũ
      sched.scheduleTimeout("sync:test", () => hits.push("second"), 1000, { group: "sync" });
      expect(sched.getActiveCount("sync")).toBe(1);

      vi.advanceTimersByTime(1000);
      expect(hits).toEqual(["second"]);
      expect(sched.getActiveCount("sync")).toBe(0);
    });

    it("2. Tự động pause khi hidden/idle và resume không tạo timer trùng", () => {
      const sched = new LifecycleScheduler();
      let ticks = 0;

      sched.scheduleInterval("presence:hb", () => ticks++, 500, {
        group: "presence",
        pauseWhenHidden: true,
        pauseWhenIdle: true
      });

      vi.advanceTimersByTime(1100);
      expect(ticks).toBe(2);

      // Ẩn tab -> timer vào trạng thái paused, không tick thêm
      sched.setHidden(true);
      expect(sched.getSnapshot().pausedTimerCount).toBe(1);
      vi.advanceTimersByTime(2000);
      expect(ticks).toBe(2);

      // Tab hiện lại -> resume interval mượt, vẫn chỉ có đúng 1 timer
      sched.setHidden(false);
      expect(sched.getSnapshot().pausedTimerCount).toBe(0);
      expect(sched.getActiveCount("presence")).toBe(1);
      vi.advanceTimersByTime(1100);
      expect(ticks).toBe(4);

      // Idle -> pause, rồi active -> resume
      sched.setIdle(true);
      vi.advanceTimersByTime(1500);
      expect(ticks).toBe(4);
      sched.setIdle(false);
      vi.advanceTimersByTime(550);
      expect(ticks).toBe(5);

      sched.disposeAll();
      expect(sched.getSnapshot().activeTimerCount).toBe(0);
    });

    it("2b. Timeout có pauseWhenHidden bảo toàn thời gian còn lại sau nhiều lần pause/resume", () => {
      const sched = new LifecycleScheduler();
      let fired = false;
      sched.scheduleTimeout("multi:pause", () => {
        fired = true;
      }, 1000, { group: "sync", pauseWhenHidden: true });

      // Active 300ms -> còn 700ms
      vi.advanceTimersByTime(300);
      sched.setHidden(true);
      vi.advanceTimersByTime(2000);
      expect(fired).toBe(false);

      // Resume -> active 200ms (tổng 500ms -> còn 500ms)
      sched.setHidden(false);
      vi.advanceTimersByTime(200);
      expect(fired).toBe(false);

      // Pause lần 2 rồi chờ 2000ms -> chưa được phép fire và không reset về 700ms/1000ms
      sched.setHidden(true);
      vi.advanceTimersByTime(2000);
      expect(fired).toBe(false);

      // Resume lần 2 -> phải fire đúng sau ~500ms
      sched.setHidden(false);
      vi.advanceTimersByTime(450);
      expect(fired).toBe(false);
      vi.advanceTimersByTime(60);
      expect(fired).toBe(true);
    });

    it("3. Quản lý AbortController theo key và abortGroup/cancelGroup", () => {
      const sched = new LifecycleScheduler();
      const ctrl1 = sched.createAbortController("edge:fetch", { group: "sync" });
      expect(ctrl1.signal.aborted).toBe(false);

      // Tạo mới cùng key sẽ tự abort request cũ
      const ctrl2 = sched.createAbortController("edge:fetch", { group: "sync" });
      expect(ctrl1.signal.aborted).toBe(true);
      expect(ctrl2.signal.aborted).toBe(false);

      sched.scheduleInterval("sync:poll", () => {}, 1000, { group: "sync" });
      expect(sched.getSnapshot().activeAbortCount).toBe(1);
      expect(sched.getActiveCount("sync")).toBe(1);

      sched.cancelGroup("sync");
      expect(ctrl2.signal.aborted).toBe(true);
      expect(sched.getActiveCount("sync")).toBe(0);
      expect(sched.getSnapshot().activeAbortCount).toBe(0);
    });

    it("4. DataService.disconnectTournament() dọn sạch timer của sync/presence/stats/persistence/offline", () => {
      appScheduler.scheduleTimeout("sync:eco-poll", () => {}, 5000, { group: "sync" });
      appScheduler.scheduleInterval("pb:presence-heartbeat", () => {}, 5000, { group: "presence" });
      appScheduler.scheduleInterval("pb:stats-poll", () => {}, 5000, { group: "stats" });
      appScheduler.scheduleTimeout("persist:snapshot", () => {}, 500, { group: "persistence" });
      appScheduler.scheduleTimeout("offline:flush", () => {}, 1000, { group: "offline" });
      const abortCtrl = appScheduler.createAbortController("edge:fetch", { group: "sync" });

      expect(appScheduler.getActiveCount()).toBeGreaterThanOrEqual(5);

      DataService.disconnectTournament();

      expect(abortCtrl.signal.aborted).toBe(true);
      expect(appScheduler.getActiveCount("sync")).toBe(0);
      expect(appScheduler.getActiveCount("presence")).toBe(0);
      expect(appScheduler.getActiveCount("stats")).toBe(0);
      expect(appScheduler.getActiveCount("persistence")).toBe(0);
      expect(appScheduler.getActiveCount("offline")).toBe(0);
    });
  });

  describe("P2.3 Domain Services & Non-Singleton Runtime", () => {
    it("5. Cả 7 domain service triển khai đầy đủ start(), stop(), dispose(), getState()", () => {
      const classes = [
        TournamentRepository,
        SyncCoordinator,
        OfflineMutationQueue,
        PresenceService,
        AuditRepository,
        BackupService,
        EngineFailoverController
      ];

      for (const Ctor of classes) {
        const sched = new LifecycleScheduler();
        const instance = new Ctor({ host: { tournamentSlug: "demo-open" }, scheduler: sched });
        expect(typeof instance.start).toBe("function");
        expect(typeof instance.stop).toBe("function");
        expect(typeof instance.dispose).toBe("function");
        expect(typeof instance.getState).toBe("function");

        instance.start("demo-open");
        expect(instance.getState().started).toBe(true);
        instance.stop();
        expect(instance.getState().started).toBe(false);
        instance.dispose();
        expect(instance.getState().disposed).toBe(true);
      }
    });

    it("6. createIsolatedRuntime tách state hoàn toàn khỏi singleton DataService & appScheduler", () => {
      const isolatedScheduler = new LifecycleScheduler();
      const isolatedHost = {
        mode: "firebase",
        engine: "pocketbase",
        tournamentSlug: "cup-isolated",
        _tournamentRevision: 42,
        _currentData: {
          revision: 42,
          flights: [{ id: "f1", players: [] }],
          matches: []
        },
        presenceStats: { total: 14, caddie: 12, admin: 2, sseClients: 3 },
        failoverState: { status: "healthy" },
        _readOfflineQueue: () => [{ opId: "op1" }],
        getRejectedOfflineMutations: () => [],
        getLocalAuditLogs: () => [{ eventId: "aud1" }],
        flushPendingPersistence: vi.fn(),
        _teardownActiveTransport: vi.fn(),
        _stopRtdbPresenceHeartbeat: vi.fn(),
        _stopRtdbPresenceWatch: vi.fn()
      };

      const runtime = DataService.createIsolatedRuntime(isolatedHost, { scheduler: isolatedScheduler });
      runtime.startAll("cup-isolated");

      const diag = runtime.getDiagnostics();
      expect(diag.services.tournamentRepo.revision).toBe(42);
      expect(diag.services.tournamentRepo.flightCount).toBe(1);
      expect(diag.services.syncCoordinator.engine).toBe("pocketbase");
      expect(diag.services.offlineQueue.pendingCount).toBe(1);
      expect(diag.services.presence.total).toBe(14);
      expect(diag.services.audit.localLogCount).toBe(1);
      expect(diag.services.failover.failoverStatus).toBe("healthy");

      // Timer tạo trên isolatedScheduler không ảnh hưởng appScheduler toàn cục
      isolatedScheduler.scheduleTimeout("sync:isolated", () => {}, 2000, { group: "sync" });
      expect(isolatedScheduler.getActiveCount("sync")).toBe(1);
      expect(appScheduler.getActiveCount("sync")).toBe(0);

      runtime.disposeAll();
      expect(isolatedScheduler.getActiveCount()).toBe(0);
      expect(isolatedHost.flushPendingPersistence).toHaveBeenCalled();
    });

    it("7. Telemetry report & Ops monitor input bao gồm snapshot từ scheduler", () => {
      appScheduler.scheduleInterval("leaderboard:freshness", () => {}, 5000, { group: "leaderboard" });
      const report = DataService.getEngineTelemetryReport();
      const opsInput = DataService.getOpsMonitorInput();

      expect(report.scheduler).toBeTruthy();
      expect(report.scheduler.activeTimerCount).toBeGreaterThanOrEqual(1);
      expect(opsInput.scheduler).toBeTruthy();
      expect(opsInput.scheduler.byGroup.leaderboard).toBe(1);
    });
  });

  describe("P2.1 View-Level Lazy Loaders, Branding Wrappers & Bundle Hygiene", () => {
    it("8. Lazy loaders nạp độc lập Admin Actions, Caddie UI/Actions và TV Mode đúng contract", async () => {
      const mockApp = {
        state: {
          flightFormDraft: {
            players: [{ id: "p1", name: "Golfer A", hdc: 12, club: "CLB Rồng" }]
          }
        }
      };

      await loadAdminActions(mockApp);
      expect(mockApp._adminActionsLoaded).toBe(true);
      expect(typeof mockApp.saveSetupToCurrentTournament).toBe("function");
      expect(typeof mockApp.openPreflightModal).toBe("function");
      expect(typeof mockApp.openBannerDesignerModal).toBe("function");

      // Branding wrapper bảo toàn trường `club` hoạt động đúng trên flightFormDraft
      mockApp.updateFlightDraftPlayer(0, "club", "CLB Mới");
      expect(mockApp.state.flightFormDraft.players[0].club).toBe("CLB Mới");
      mockApp.state.flightFormDraft.players.push({ name: "Golfer B" });
      mockApp.addFlightDraftPlayer();
      expect(mockApp.state.flightFormDraft.players.every((p) => p.club !== undefined)).toBe(true);

      const caddieUi = await loadCaddieModule(mockApp);
      expect(mockApp._caddieActionsLoaded).toBe(true);
      expect(typeof caddieUi.render).toBe("function");
      expect(typeof mockApp.enterCaddieFlight).toBe("function");

      await loadTvMode(mockApp);
      expect(mockApp._tvModeLoaded).toBe(true);
      expect(typeof mockApp.setTvMode).toBe("function");
    });

    it("9. parseTvUrlParams tách riêng (tv-params.js) khớp 100% với tv-mode.js và RTDB_SERVER_TIMESTAMP chuẩn", async () => {
      const queries = ["?tv=1&page=15&rotate=0", "?tv=true&rotate=25&pin=1234", ""];
      for (const q of queries) {
        expect(parseTvUrlParamsFast(q)).toEqual(parseTvUrlParamsFull(q));
      }
      expect(RTDB_SERVER_TIMESTAMP).toEqual({ ".sv": "timestamp" });
      expect(typeof loadFirebaseAdapter).toBe("function");
    });

    it("10. main.js không còn static import nặng cho admin, caddie, tv-mode, firebase-adapter", () => {
      const mainSrc = fs.readFileSync(path.resolve(process.cwd(), "js/main.js"), "utf8");
      const navSrc = fs.readFileSync(path.resolve(process.cwd(), "js/app/navigation.js"), "utf8");

      expect(mainSrc).not.toMatch(/from\s+["']\.\/app\/admin-actions\.js["']/);
      expect(mainSrc).not.toMatch(/from\s+["']\.\/app\/caddie-actions\.js["']/);
      expect(mainSrc).not.toMatch(/from\s+["']\.\/app\/backup-tools\.js["']/);
      expect(mainSrc).not.toMatch(/from\s+["']\.\/app\/tv-mode\.js["']/);
      expect(navSrc).not.toMatch(/from\s+["']\.\.\/ui\/caddie-ui\.js["']/);
      expect(navSrc).not.toMatch(/from\s+["']\.\/tv-mode\.js["']/);
    });
  });
});
