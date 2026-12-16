import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { DataService } from "../js/services/data-service.js";
import { ERROR_CODES } from "../js/utils/errors.js";
import { projectPortalIndexEntry } from "../js/services/data/portal-index.js";
import {
  setRealtimeLifecycleHandlers,
  subscribeSingleFlight,
  unsubscribeAll
} from "../js/services/pocketbase-adapter.js";
import { evaluateTournamentPreflight, PREFLIGHT_STATUS } from "../js/services/preflight-service.js";
import { buildHtmlResultReport } from "../js/services/export/html-report.js";
import { BackupService, EngineFailoverController } from "../js/services/domain/index.js";
import { adminExcelPinsMixin } from "../js/app/admin/excel-pins.js";
import { caddieSinglePlayerMixin } from "../js/ui/caddie/single-player-entry.js";
import { adminScoreEntryMixin } from "../js/ui/admin/score-entry-view.js";
import { rewriteHtmlWithTournamentMeta } from "../public/_worker.js";
import { StrokePlayEngine } from "../js/engines/stroke-play-engine.js";
import { getCourseData } from "../js/config/courses.js";

function makeTournament() {
  return DataService.normalizeTournament({
    schemaVersion: 6,
    storageLayout: "sharded_v2",
    settings: {
      name: "Wave 2 Test Open",
      formatType: "stroke_net",
      courseCombo: "AB",
      activeCourseCombos: ["AB"],
      adminPin: "9999"
    },
    flights: [
      {
        id: "fl_01",
        flightNumber: 1,
        flightName: "Flight 01",
        pin: "1111",
        courseCombo: "AB",
        startHole: 1,
        players: [{ id: "p1", name: "Golfer One", hdc: 12 }],
        scores: { p1: { "1": 4 } }
      }
    ],
    matches: [
      {
        id: "d1_m01",
        day: 1,
        matchNumber: 1,
        format: "SM",
        pin: "2222",
        courseCombo: "AB",
        startHole: 1,
        teamAPlayers: [{ name: "A1", hdc: 10 }],
        teamBPlayers: [{ name: "B1", hdc: 10 }],
        holes: {}
      }
    ]
  });
}

describe("Wave 2 Stability, Privacy, Facade & UI Regression Tests", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 404,
        headers: { get: () => "" },
        json: async () => null
      }))
    );
    vi.stubGlobal("navigator", { onLine: true });
    vi.stubGlobal("window", {
      FIREBASE_CONFIG: { apiKey: "test", databaseURL: "https://test.firebaseio.com" },
      FIREBASE_TOURNAMENT_PATH: "dragon_livescore_tournament",
      location: { search: "", pathname: "/wave2-test", origin: "http://localhost" },
      addEventListener: vi.fn()
    });
    vi.stubGlobal("document", {
      hidden: false,
      addEventListener: vi.fn(),
      getElementById: vi.fn(() => null),
      querySelector: vi.fn(() => null)
    });

    DataService.disconnectTournament();
    DataService.mode = "firebase";
    DataService.engine = "pocketbase";
    DataService.tournamentSlug = "wave2-test";
    DataService.authStatus = { uid: "admin_1", isAnonymous: false, isSystemAdmin: false, email: "" };
    DataService.clientContext = {
      view: "caddie",
      tvMode: false,
      adminUnlocked: false,
      caddieEntityType: "flight",
      caddieEntityId: "fl_01"
    };
    DataService._currentData = makeTournament();
    DataService._memoryOfflineQueues = {};
    DataService._offlineQueueStorageDirty = {};
  });

  afterEach(async () => {
    await unsubscribeAll().catch(() => {});
    DataService.disconnectTournament();
    DataService.rtdb = null;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("1. Failover retry thất bại trong setFlightHoleScores & setHoleResult KHÔNG thoát unhandled — xếp offline queue khi lỗi mạng và rollback khi permission-denied", async () => {
    DataService.isRtdbConfigured = () => true;
    DataService.isPocketBaseConfigured = () => true;
    DataService._isPocketBaseFailoverError = () => true;
    vi.spyOn(DataService, "_reportEngineFailure").mockImplementation(async () => {
      DataService.engine = "rtdb";
      return { failedOver: true };
    });

    // Case A: Retry trên RTDB lỗi mạng tạm -> xếp hàng offline thay vì reject
    vi.spyOn(DataService, "_writeFlightHoleRemote")
      .mockRejectedValueOnce(Object.assign(new Error("PB 502"), { status: 502 }))
      .mockRejectedValueOnce(Object.assign(new Error("RTDB unavailable"), { code: "unavailable" }));

    const strokeRes = await DataService.setFlightHoleScores("fl_01", 2, { p1: 5 });
    expect(strokeRes.queuedOffline).toBe(true);
    expect(DataService.getOfflineQueueCount()).toBe(1);

    // Case B: Match Play retry trên RTDB bị từ chối quyền -> rollback về giá trị cũ & throw đúng lỗi retry
    DataService.engine = "pocketbase";
    vi.spyOn(DataService, "_writeMatchHoleRemote")
      .mockRejectedValueOnce(Object.assign(new Error("PB 503"), { status: 503 }))
      .mockRejectedValueOnce(Object.assign(new Error("Permission denied"), { code: "PERMISSION_DENIED" }));

    await expect(DataService.setHoleResult("d1_m01", 1, "TIGER")).rejects.toMatchObject({
      code: "PERMISSION_DENIED"
    });
    expect(DataService._currentData.matches[0].holes["1"]).toBeUndefined();
  });

  it("2. pocketbase-adapter: gọi setRealtimeLifecycleHandlers liên tiếp khi PB_CONNECT resolve trễ KHÔNG làm rò rỉ listener trùng", async () => {
    const unsubSpies = [];
    const deferredResolvers = [];
    const fakePb = {
      realtime: {
        onDisconnect: null,
        subscribe: vi.fn((topic) => {
          if (topic === "PB_CONNECT") {
            return new Promise((resolve) => {
              const u = vi.fn();
              unsubSpies.push(u);
              deferredResolvers.push(() => resolve(u));
            });
          }
          return Promise.resolve(vi.fn());
        })
      },
      collection: vi.fn(() => ({
        subscribe: vi.fn(async () => vi.fn())
      }))
    };

    await subscribeSingleFlight("pb_f1", vi.fn(), { client: fakePb });
    setRealtimeLifecycleHandlers({ onReconnect: vi.fn() }, { client: fakePb });
    setRealtimeLifecycleHandlers({ onReconnect: vi.fn() }, { client: fakePb });

    expect(deferredResolvers).toHaveLength(2);
    // Lần 1 resolve trễ sau khi cycle 2 đã bắt đầu -> unsubSpies[0] phải được gọi ngay!
    deferredResolvers[0]();
    deferredResolvers[1]();
    await Promise.resolve();
    await Promise.resolve();

    expect(unsubSpies[0]).toHaveBeenCalledTimes(1);
    expect(unsubSpies[1]).not.toHaveBeenCalled();
  });

  it("3. auth.js: _ensureOrVerifySystemAdminUid fail-closed khi RTDB lỗi hoặc chưa nạp, và preload dùng đúng key dragon_ls_engine_global_<slug>", async () => {
    DataService.rtdb = null;
    expect(await DataService._ensureOrVerifySystemAdminUid({ uid: "u1", isAnonymous: false })).toBe(false);

    DataService.rtdb = {
      isSocketActive: () => false,
      ref: () => ({
        get: async () => {
          throw new Error("PERMISSION_DENIED");
        }
      })
    };
    expect(await DataService._ensureOrVerifySystemAdminUid({ uid: "u1", isAnonymous: false })).toBe(false);

    const authSrc = fs.readFileSync(path.resolve(process.cwd(), "js/services/data/auth.js"), "utf8");
    expect(authSrc).toContain("dragon_ls_engine_global_${cleanSlug}");
    expect(authSrc).not.toContain("dragon_ls_engine_global_cache_");
  });

  it("4. Portal Index & RTDB Control: thiếu updatedAt fallback về 0 (không phải Date.now()); control thiếu timestamp không ghi đè", () => {
    const slim = projectPortalIndexEntry({ slug: "legacy-cup", name: "Legacy Cup" });
    expect(slim.createdAt).toBe(0);
    expect(slim.updatedAt).toBe(0);

    DataService.globalEngine = "rtdb";
    DataService._lastControlUpdatedAt = 500000;
    DataService._applyRtdbControlPayload({ activeEngine: "pocketbase" });
    expect(DataService.globalEngine).toBe("rtdb");
    expect(DataService._lastControlUpdatedAt).toBe(500000);
  });

  it("5. _normalizeSingleMatchEntity giữ hiddenByPrivacy + matchHandicapConfig, và audit dùng ERROR_CODES.VALIDATION hợp lệ", async () => {
    const entity = DataService._normalizeSingleMatchEntity(
      {
        id: "d2_m01",
        day: 2,
        format: "SM",
        hiddenByPrivacy: true,
        teamAPlayers: [{ name: "A", hdc: 20 }],
        teamBPlayers: [{ name: "B", hdc: 0 }]
      },
      {
        formatType: "match_net",
        multiDayMatchPlay: true,
        showDay2Public: false,
        matchHandicapConfig: { smRatio: 1, maxDiffCap: 4 }
      },
      0
    );
    expect(entity.hiddenByPrivacy).toBe(true);
    expect(entity.startingUp).toBeLessThanOrEqual(4);

    DataService.clientContext.adminUnlocked = true;
    await expect(
      DataService.setManualPrizeOverride({
        prizeCode: "INVALID PRIZE!!",
        golferId: "p1",
        reason: "test"
      })
    ).rejects.toMatchObject({ standardCode: ERROR_CODES.VALIDATION });
  });

  it("6. Preflight kiểm tra đúng thể thức stroke_sys36 (OK thay vì WARNING giả khi golfer để trống HDC)", () => {
    const report = evaluateTournamentPreflight({
      tournament: {
        settings: {
          name: "Sys36 Open",
          formatType: "stroke_sys36",
          courseCombo: "AB",
          activeCourseCombos: ["AB"],
          adminPin: "9999",
          resultStatus: "LIVE"
        },
        flights: [
          {
            id: "fl_01",
            flightNumber: 1,
            courseCombo: "AB",
            pin: "1234",
            players: [{ id: "p1", name: "Blank HDC", hdc: -1, useSystem36: true }],
            scores: {}
          }
        ]
      }
    });
    const hdcCheck = report.checks.find((c) => c.id === "missing_handicap");
    expect(hdcCheck.status).toBe(PREFLIGHT_STATUS.OK);
    expect(hdcCheck.summary).toContain("System 36");
  });

  it("7. Excel append mode chặn ghép thêm Flight có mã PIN trùng với Flight cũ hoặc Admin PIN", async () => {
    const toasts = [];
    const upsertSpy = vi.spyOn(DataService, "upsertFlight").mockResolvedValue(undefined);
    const mockApp = {
      ...adminExcelPinsMixin,
      captureSnapshot: vi.fn(),
      state: {
        tournament: makeTournament(),
        pendingExcelImport: {
          valid: true,
          importKind: "stroke_roster",
          totalGolfers: 1,
          flights: [{ flightName: "Flight Mới", pin: "1111", players: [{ id: "p9", name: "G9", hdc: 10 }] }]
        }
      },
      showToast: (m) => toasts.push(m)
    };

    await mockApp.applyPendingExcelImport("append");
    expect(upsertSpy).not.toHaveBeenCalled();
    expect(toasts.some((t) => t.includes("1111") && t.includes("trùng"))).toBe(true);
  });

  it("8. HTML Report TSV trung hòa công thức độc hại (=, +, -, @) nhưng giữ nguyên điểm có dấu (-2, +3, -)", () => {
    const t = DataService.normalizeTournament({
      schemaVersion: 6,
      settings: {
        name: "=CMD|' /C calc'!A0",
        formatType: "stroke_net",
        courseCombo: "AB",
        activeCourseCombos: ["AB"]
      },
      flights: [
        {
          id: "fl_01",
          flightNumber: 1,
          courseCombo: "AB",
          players: [{ id: "p1", name: "@SUM(1+1)", club: "+HYPERLINK()", hdc: -2 }],
          scores: { p1: { "1": 3 } }
        }
      ]
    });
    const ev = StrokePlayEngine.evaluateTournament(t);
    const built = buildHtmlResultReport(t, ev, { showClub: true, criteria: "best_gross" });
    expect(built.tsv).toContain("'=CMD|' /C calc'!A0");
    expect(built.tsv).toContain("'@SUM(1+1)");
    expect(built.tsv).toContain("'+HYPERLINK()");
    // Điểm HDC âm (-2) là số hợp lệ nên KHÔNG bị thêm dấu nháy đơn!
    expect(built.tsv).toContain("\t-2\t");
  });

  it("9. Single-Player Caddie Flight View đổi đúng nút '← Nhập điểm' sang sp-toggle-flight-view", () => {
    const htmlMap = new Map();
    vi.stubGlobal("document", {
      hidden: false,
      activeElement: null,
      getElementById: (id) => ({
        id,
        classList: { add: vi.fn(), remove: vi.fn(), toggle: vi.fn() },
        style: { setProperty: vi.fn() },
        set innerHTML(v) {
          htmlMap.set(id, String(v));
        },
        get innerHTML() {
          return htmlMap.get(id) || "";
        },
        set textContent(v) {},
        contains: () => false
      }),
      documentElement: { style: { setProperty: vi.fn() } }
    });

    const t = makeTournament();
    const ev = StrokePlayEngine.evaluateTournament(t);
    const app = {
      ...caddieSinglePlayerMixin,
      state: {
        tournament: t,
        evaluation: ev,
        activeCaddieFlightId: "fl_01",
        caddieScoringMode: "single_player",
        caddieClaimedPlayerIds: ["p1"],
        caddieSingleSubView: "flight",
        caddieActivePlayerId: "p1",
        caddieActiveHole: 1,
        caddiePendingDrafts: {},
        caddieSoftUnlockedHoles: {}
      },
      _ensureV2EventDelegation: vi.fn(),
      _renderLockBanner: vi.fn(),
      syncCaddieCountdownTimer: vi.fn(),
      buildStrokeScorecardGridHTML: () =>
        '<div><button data-action="switch-v2-tab" data-tab="entry">← Nhập điểm</button><td data-action="scorecard-cell-click">4</td></div>'
    };

    app.renderStrokeSinglePlayerView(app);
    const rendered = htmlMap.get("caddie-holes-list") || "";
    expect(rendered).toContain('data-action="sp-toggle-flight-view"');
    expect(rendered).toContain('data-action="sp-flight-cell-click"');
    expect(rendered).not.toContain('data-action="switch-v2-tab"');
  });

  it("10. Admin Score Entry _patchSinglePlayerSummary giữ nguyên nhãn 'OB tự động (Khách mời)' cho khách auto-OB", () => {
    const missEl = { textContent: "", className: "" };
    const host = {
      querySelector: (sel) => (sel === '[data-se-missing="0"]' ? missEl : null)
    };
    const settings = {
      formatType: "stroke_net",
      courseCombo: "AB",
      activeCourseCombos: ["AB"],
      guestConfig: { enabled: true, mode: "exclude_all" }
    };
    const flight = {
      id: "fl_km",
      courseCombo: "AB",
      players: [{ id: "g_km", name: "Nguyen Van A", club: "Khách mời", hdc: 18, isGuest: true }],
      scores: {}
    };
    adminScoreEntryMixin._patchSinglePlayerSummary(
      host,
      flight,
      flight.players,
      0,
      { draft: { g_km: { "1": 4 } } },
      getCourseData("AB"),
      settings,
      []
    );
    expect(missEl.textContent).toBe("OB tự động (Khách mời)");
    expect(missEl.className).toContain("text-rose-700");
  });

  it("11. Worker rewriteHtmlWithTournamentMeta không hỏng khi tên giải chứa $&, BackupService/EngineFailoverController khớp chữ ký thật, và dgl_lib fallback 0", async () => {
    const html = "<html><head><title>Old</title><meta property=\"og:title\" content=\"Old\" /></head><body></body></html>";
    const rewritten = rewriteHtmlWithTournamentMeta(html, {
      title: "Cup $& Special $$100",
      ogTitle: "Cup $& Special $$100",
      description: "Prize $100 $'"
    });
    expect(rewritten).toContain("<title>Cup $&amp; Special $$100</title>");
    expect(rewritten).toContain('content="Prize $100 $&#39;"');

    const host = {
      tournamentSlug: "cup-test",
      _currentData: { ok: true },
      saveServerBackup: vi.fn(async () => ({ ok: true, id: "b1" })),
      listServerBackups: vi.fn(async (n) => ({ limit: n })),
      switchDatabaseEngine: vi.fn(async (eng, scope, opts) => ({ eng, scope, opts }))
    };
    const backupSvc = new BackupService({ host });
    await backupSvc.createServerBackup({ label: "M1", silent: true });
    expect(host.saveServerBackup).toHaveBeenCalledWith(host._currentData, "M1", true);
    expect(await backupSvc.listServerBackups("wrong-slug")).toEqual({ limit: 20 });

    const failoverCtrl = new EngineFailoverController({ host });
    expect(await failoverCtrl.switchEngine("rtdb", { scope: "device", forceOverwrite: true })).toEqual({
      eng: "rtdb",
      scope: "device",
      opts: { forceOverwrite: true }
    });

    const libSrc = fs.readFileSync(path.resolve(process.cwd(), "pocketbase/pb_hooks/dgl_lib.js"), "utf8");
    const cjs = { exports: {} };
    vm.runInNewContext(libSrc, { module: cjs, exports: cjs.exports });
    const dglLib = cjs.exports;
    const payload = dglLib.buildPublicTournamentPayload(
      {
        id: "t1",
        getString: (k) => (k === "slug" ? "s1" : k === "storageLayout" ? "sharded_v2" : ""),
        getInt: () => 1,
        getFloat: () => 0,
        get: () => ({ name: "T1", formatType: "stroke_net" })
      },
      [],
      []
    );
    expect(payload.updatedAt).toBe(0);
  });
});
