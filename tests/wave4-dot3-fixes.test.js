import { describe, it, expect, vi, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

import { syncEdgeMixin } from "../js/services/data/sync-edge.js";
import { syncPocketbaseMixin } from "../js/services/data/sync-pocketbase.js";
import { mutationsCommonMixin } from "../js/services/data/mutations-common.js";
import { auditMixin } from "../js/services/data/audit.js";
import { portalIndexMixin } from "../js/services/data/portal-index.js";
import {
  parseSequentialPinPattern,
  formatSequentialPin,
  fillSequentialPins,
  suggestNextSequentialPin
} from "../js/utils/sequential-pin.js";
import {
  parseSequentialPinPattern as parseFromSchema,
  formatSequentialPin as formatFromSchema,
  fillSequentialPins as fillFromSchema,
  suggestNextSequentialPin as suggestFromSchema
} from "../js/services/excel/schema.js";
import { tvModeMixin } from "../js/app/tv-mode.js";
import { caddieActionsMixin } from "../js/app/caddie-actions.js";
import { ExcelService } from "../js/services/excel-service.js";
import { buildOfficialExportModel } from "../js/services/export/official-model.js";
import worker from "../public/_worker.js";

class FakeApiError extends Error {
  constructor(status, message, data) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

class FakeValidationError {
  constructor(code, message) {
    this.code = code;
    this.message = message;
  }
}

function makeFakeRecord(id, initial = {}, collectionName = "tournaments") {
  const data = { ...initial };
  return {
    id,
    _data: data,
    getString: (k) => {
      const v = data[k];
      if (v === null || v === undefined) return "";
      return typeof v === "object" ? JSON.stringify(v) : String(v);
    },
    getInt: (k) => parseInt(String(data[k] ?? 0), 10) || 0,
    getFloat: (k) => Number(data[k]) || 0,
    getBool: (k) => Boolean(data[k]),
    get: (k) => data[k],
    set: (k, v) => {
      data[k] = v;
    },
    collection: () => ({ name: collectionName }),
    isSuperuser: () => false
  };
}

function loadLockRoute({ tournamentSettings, actorIsAdmin = false, actorEntityType = "flight", actorEntityId = "fl-1" }) {
  const routes = new Map();
  const libSrc = fs.readFileSync(path.resolve(process.cwd(), "pocketbase/pb_hooks/dgl_lib.js"), "utf8");
  const libMod = { exports: {} };
  vm.runInNewContext(libSrc, {
    module: libMod,
    exports: libMod.exports,
    ApiError: FakeApiError,
    ValidationError: FakeValidationError,
    $security: { sha256: (s) => String(s).padEnd(64, "0").slice(0, 64) }
  });
  const dglLib = {
    ...libMod.exports,
    findTournamentBySlug: () => makeFakeRecord("t1", { slug: "cup-test", settings: tournamentSettings }, "tournaments"),
    findEntityRecord: () => makeFakeRecord("f1", { flight_id: "fl-1", locked: false, rev: 1, updatedAt: 100 }, "flights"),
    resolveActor: () => ({
      isAdmin: actorIsAdmin,
      isCaddie: !actorIsAdmin,
      role: actorIsAdmin ? "admin" : "caddie",
      entityType: actorEntityType,
      entityId: actorEntityId
    })
  };

  const scoresSrc = fs.readFileSync(path.resolve(process.cwd(), "pocketbase/pb_hooks/dgl_scores.pb.js"), "utf8");
  const saved = [];
  const ctx = {
    __hooks: "/opt/pocketbase/pb_hooks",
    require: () => dglLib,
    routerAdd: (method, routePath, handler) => routes.set(`${method} ${routePath}`, handler),
    $apis: { requireAuth: () => ({}) },
    $app: {
      runInTransaction: (fn) =>
        fn({
          save: (rec) => saved.push(rec)
        })
    }
  };
  vm.runInNewContext(scoresSrc, ctx);
  const handler = routes.get("POST /api/dgl/lock");
  return {
    saved,
    invoke: (body) => {
      let out = null;
      const e = {
        auth: { id: "u1" },
        requestInfo: () => ({ body }),
        json: (status, data) => {
          out = { status, data };
          return out;
        }
      };
      const res = handler(e);
      return res || out;
    }
  };
}

describe("Đợt 3 Regression Suite — Sync, Rollback, Worker, SW, Bundle, TV & Caddie", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("M1: fetchEdgeLeaderboardOnce bỏ qua kết quả cũ khi slug/gen/engine đổi trong lúc chờ fetch", async () => {
    let resolveFetch;
    globalThis.fetch = vi.fn(() => new Promise((r) => { resolveFetch = r; }));

    const delivered = [];
    const host = {
      ...syncEdgeMixin,
      tournamentSlug: "cup-a",
      engine: "pocketbase",
      _connectionGen: 1,
      _edgeApiSupported: true,
      _etagCache: new Map(),
      stats: {},
      clientContext: {},
      _scheduler: {
        createAbortController: () => new AbortController(),
        releaseAbortController: () => {}
      },
      _updateServerOffsetFromHttpDate: () => {},
      _bumpStats: () => {},
      _emitConnection: () => {},
      _deliverData: (d) => delivered.push(d),
      normalizeTournament: (t) => t,
      _guardAgainstStaleSnapshot: (t) => t,
      _applyOfflineQueueOverlay: (t) => t,
      _checkEmbeddedEngineHint: () => {},
      writeLocal: () => {},
      writeLocalDebounced: () => {}
    };

    const p = host.fetchEdgeLeaderboardOnce(false);
    // Chuyển sang giải khác trong lúc request đang bay
    host.tournamentSlug = "cup-b";
    host._connectionGen = 2;
    resolveFetch(
      new Response(JSON.stringify({ ok: true, tournament: { settings: { name: "Cup A" }, flights: [{ id: "f1" }] } }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      })
    );
    const res = await p;
    expect(res).toEqual({ handled: true, ok: false });
    expect(delivered).toHaveLength(0);
  });

  it("M1: fetchPocketBaseOnce không xóa _fetchingPbPromise của request mới hơn trong finally", async () => {
    let resolveFirst;
    const pendingFetch = new Promise((r) => { resolveFirst = r; });
    const host = {
      ...syncPocketbaseMixin,
      tournamentSlug: "cup-1",
      engine: "pocketbase",
      _connectionGen: 1,
      isPocketBaseConfigured: () => true,
      _isPublicPocketBaseViewer: () => false,
      _etagCache: new Map(),
      stats: {},
      _loadPocketBaseAdapter: async () => ({
        fetchPublicTournament: () => pendingFetch
      }),
      _emitConnection: () => {},
      _bumpStats: () => {}
    };

    const p1 = host.fetchPocketBaseOnce(false, { skipEdge: true });
    // Giả lập thế hệ kết nối mới ghi đè _fetchingPbPromise
    const newerSentinel = new Promise(() => {});
    host._connectionGen = 2;
    host._fetchingPbPromise = newerSentinel;
    resolveFirst({ ok: false });
    await p1;
    expect(host._fetchingPbPromise).toBe(newerSentinel);
  });

  it("M6: _loadPocketBaseAdapter tồn tại và reset promise khi import lỗi (contract source)", () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), "js/services/data/sync-pocketbase.js"), "utf8");
    expect(src).toMatch(/_pbAdapterPromise\s*=\s*import\("\.\.\/pocketbase-adapter\.js"\)\.catch\([\s\S]*?_pbAdapterPromise\s*=\s*null;/);
  });

  it("M2: PocketBase POST /api/dgl/lock chặn Caddie trên OFFICIAL/ARCHIVED và stroke_peoria, nhưng cho phép Admin", () => {
    const officialRoute = loadLockRoute({
      tournamentSettings: { formatType: "stroke_net", resultStatus: "OFFICIAL" },
      actorIsAdmin: false
    });
    expect(() => officialRoute.invoke({ slug: "cup-test", entityType: "flight", entityId: "fl-1", locked: true })).toThrow(/chính thức/i);

    const peoriaRoute = loadLockRoute({
      tournamentSettings: { formatType: "stroke_peoria", resultStatus: "LIVE" },
      actorIsAdmin: false
    });
    expect(() => peoriaRoute.invoke({ slug: "cup-test", entityType: "flight", entityId: "fl-1", locked: true })).toThrow(/Live Score/i);

    const adminRoute = loadLockRoute({
      tournamentSettings: { formatType: "stroke_net", resultStatus: "OFFICIAL" },
      actorIsAdmin: true
    });
    const res = adminRoute.invoke({ slug: "cup-test", entityType: "flight", entityId: "fl-1", locked: true });
    expect(res.status).toBe(200);
    expect(adminRoute.saved.length).toBe(1);
  });

  it("Reviewer A #4: flight-hole & flight-bulk-holes không xóa finishedAt khi gửi null cho player/hố không tồn tại", () => {
    const routes = new Map();
    const libSrc = fs.readFileSync(path.resolve(process.cwd(), "pocketbase/pb_hooks/dgl_lib.js"), "utf8");
    const libMod = { exports: {} };
    vm.runInNewContext(libSrc, {
      module: libMod,
      exports: libMod.exports,
      ApiError: FakeApiError,
      ValidationError: FakeValidationError,
      $security: { sha256: (s) => String(s).padEnd(64, "0").slice(0, 64) }
    });
    const flightRec = makeFakeRecord(
      "f1",
      {
        flight_id: "fl-1",
        players: [{ id: "p1", name: "Golfer 1" }],
        scores: { p1: { "1": 4 } },
        locked: false,
        finishedAt: 1700000000000,
        rev: 1,
        updatedAt: 100
      },
      "flights"
    );
    const dglLib = {
      ...libMod.exports,
      findTournamentBySlug: () =>
        makeFakeRecord("t1", { slug: "cup-test", settings: { formatType: "stroke_net", resultStatus: "LIVE" } }, "tournaments"),
      findEntityRecord: () => flightRec,
      resolveActor: () => ({ isAdmin: false, isCaddie: true, role: "caddie", entityType: "flight", entityId: "fl-1" }),
      assertScoringAllowed: () => {},
      checkAndRecordOpId: () => false
    };
    const scoresSrc = fs.readFileSync(path.resolve(process.cwd(), "pocketbase/pb_hooks/dgl_scores.pb.js"), "utf8");
    vm.runInNewContext(scoresSrc, {
      __hooks: "/opt/pocketbase/pb_hooks",
      require: () => dglLib,
      routerAdd: (method, routePath, handler) => routes.set(`${method} ${routePath}`, handler),
      $apis: { requireAuth: () => ({}) },
      $app: { runInTransaction: (fn) => fn({ save: () => {} }) }
    });

    const invoke = (key, body) => {
      let out = null;
      const e = { auth: { id: "u1" }, requestInfo: () => ({ body }), json: (status, data) => (out = { status, data }) };
      return routes.get(key)(e) || out;
    };

    const r1 = invoke("POST /api/dgl/flight-hole", {
      slug: "cup-test",
      flightId: "fl-1",
      holeKey: "2",
      playerStrokeMap: { fake_pid: null, p1: null },
      nextFinishedAt: null
    });
    expect(r1.status).toBe(200);
    expect(r1.data.finishedAt).toBe(1700000000000);

    const r2 = invoke("POST /api/dgl/flight-bulk-holes", {
      slug: "cup-test",
      flightId: "fl-1",
      holePatches: { "2": { fake_pid: null, p1: null } },
      nextFinishedAt: null
    });
    expect(r2.status).toBe(200);
    expect(r2.data.finishedAt).toBe(1700000000000);
  });

  it("M2: _applyEntityLockPatch, updateSettings và transitionResultStatus rollback local khi remote write lỗi", async () => {
    const baseState = () => ({
      settings: { name: "Cup", formatType: "stroke_net", scoringLocked: false, resultStatus: "LIVE" },
      flights: [{ id: "fl-1", locked: false, adminUnlockedOverride: false, finishedAt: null }],
      matches: []
    });

    let current = baseState();
    const writes = [];
    const delivered = [];
    const host = {
      ...mutationsCommonMixin,
      ...auditMixin,
      mode: "firebase",
      engine: "pocketbase",
      tournamentSlug: "cup-test",
      clientContext: { adminUnlocked: true },
      authStatus: { isSystemAdmin: true },
      stats: { pbWrites: 0, rtdbWrites: 0 },
      isPocketBaseConfigured: () => true,
      _requireAdmin: () => {},
      _cloneCurrent: () => structuredClone(current),
      nowServer: () => 1000,
      writeLocal: (data) => {
        current = structuredClone(data);
        writes.push(structuredClone(data));
        return current;
      },
      _deliverData: (data) => delivered.push(structuredClone(data)),
      _loadPocketBaseAdapter: async () => ({
        writeEntityLock: async () => {
          throw new Error("PB_NETWORK_DOWN");
        }
      }),
      _writeFullTournamentToPocketBase: async () => {
        throw new Error("PB_SYNC_DOWN");
      },
      _bumpStats: () => {}
    };

    await expect(
      host._applyEntityLockPatch({
        subCollection: "flights",
        controlMapKey: "flightLocks",
        entityId: "fl-1",
        lockPatch: { locked: true },
        adminActionLabel: "khóa flight"
      })
    ).rejects.toThrow("PB_NETWORK_DOWN");
    expect(current.flights[0].locked).toBe(false);

    await expect(host.updateSettings({ scoringLocked: true })).rejects.toThrow("PB_SYNC_DOWN");
    expect(current.settings.scoringLocked).toBe(false);

    await expect(host.setTournamentResultStatus("OFFICIAL")).rejects.toThrow("PB_SYNC_DOWN");
    expect(current.settings.resultStatus).toBe("LIVE");

    // Reviewer A #1: cập nhật điểm SSE đồng thời trong lúc remote write thất bại phải được GIỮ NGUYÊN
    const concurrentHost = {
      ...host,
      _connectionGen: 5,
      _writeFullTournamentToPocketBase: async () => {
        // Giả lập SSE đẩy điểm hố mới của golfer trong lúc chờ request lỗi
        current.flights[0].scores = { p1: { "1": 4 } };
        throw new Error("PB_TIMEOUT_RACE");
      }
    };
    await expect(concurrentHost.updateSettings({ scoringLocked: true })).rejects.toThrow("PB_TIMEOUT_RACE");
    expect(current.settings.scoringLocked).toBe(false);
    expect(current.flights[0].scores).toEqual({ p1: { "1": 4 } });
  });

  it("M5: _worker.js đọc FIREBASE_TOURNAMENT_PATH và fallback Edge Gemini khi VPS 502 + có đủ key & Firebase token", async () => {
    const workerSrc = fs.readFileSync(path.resolve(process.cwd(), "public/_worker.js"), "utf8");
    expect(workerSrc).toContain("env?.FIREBASE_TOURNAMENT_PATH || env?.FIREBASE_RTDB_PATH || DEFAULT_RTDB_PATH");

    const fetchCalls = [];
    globalThis.fetch = vi.fn(async (url) => {
      const u = String(url);
      fetchCalls.push(u);
      if (u.includes("/api/dgl/admin/scan-scorecard")) {
        return new Response("<html>502 Bad Gateway</html>", { status: 502, headers: { "Content-Type": "text/html" } });
      }
      if (u.includes("identitytoolkit.googleapis.com")) {
        return new Response(JSON.stringify({ users: [{ localId: "uid-admin-123" }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      }
      if (u.includes("system_admins/uid-admin-123.json")) {
        return new Response("true", { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (u.includes("generativelanguage.googleapis.com")) {
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        orientationDegrees: 0,
                        stickerPlayerNameRaw: "TEST",
                        stickerPlayerNameLatin: "TEST",
                        stickerFlightNumber: 1,
                        handwrittenCaddieCode: "",
                        handwrittenHdc: null,
                        suggestedPlayerId: "",
                        activePanels: [],
                        panels: {
                          A: { hasScores: false, holes: [], writtenGrossTotal: null, writtenOverTotal: null },
                          B: { hasScores: false, holes: [], writtenGrossTotal: null, writtenOverTotal: null },
                          C: { hasScores: false, holes: [], writtenGrossTotal: null, writtenOverTotal: null }
                        },
                        writtenGrandGrossTotal: null,
                        writtenGrandOverTotal: null,
                        notes: []
                      })
                    }
                  ]
                }
              }
            ]
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response("{}", { status: 404 });
    });

    const req = new Request("https://dragonlivescore.com/api/admin/scan-scorecard", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "CF-Connecting-IP": "10.9.9.9",
        Authorization: "Bearer pb-token-fallback",
        "X-Firebase-Id-Token": "fb-id-token-valid"
      },
      body: JSON.stringify({
        slug: "cup-fallback",
        mimeType: "image/jpeg",
        imageBase64: "ZmFrZQ==",
        activeCombos: ["AB"],
        rosterHints: []
      })
    });
    const res = await worker.fetch(
      req,
      {
        POCKETBASE_URL: "https://pb.example.test",
        GEMINI_API_KEY: "edge-key-123",
        FIREBASE_WEB_API_KEY: "fb-api-key",
        FIREBASE_TOURNAMENT_PATH: "custom_root"
      },
      {}
    );
    expect(res.status).toBe(200);
    expect(fetchCalls.some((u) => u.includes("/custom_root/system_admins/uid-admin-123.json"))).toBe(true);
    expect(fetchCalls.some((u) => u.includes("generativelanguage.googleapis.com"))).toBe(true);
    expect(fetchCalls.some((u) => u.includes("/api/dgl/auth/verify-admin"))).toBe(false);
  });

  it("M7: audit.js nhận diện validation_not_unique và deleteTournamentCompletely ném lỗi khi PB lỗi mạng nhưng chịu lỗi RTDB allSettled", async () => {
    const auditSrc = fs.readFileSync(path.resolve(process.cwd(), "js/services/data/audit.js"), "utf8");
    expect(auditSrc).toContain("validation_not_unique");

    const pbFailHost = {
      ...portalIndexMixin,
      mode: "firebase",
      engine: "pocketbase",
      tournamentSlug: "other",
      rtdbPath: "dragon_livescore",
      stats: { pbWrites: 0, rtdbWrites: 0 },
      isPocketBaseConfigured: () => true,
      isRtdbConfigured: () => false,
      _requireAdmin: () => {},
      ensureFirebaseReady: async () => true,
      _readAuthoritativeTournamentsIndex: async () => ({ anyReadOk: true, list: [{ slug: "cup-del" }] }),
      _loadPocketBaseAdapter: async () => ({
        deleteTournamentBySlug: async () => {
          throw new Error("VPS_TIMEOUT");
        }
      }),
      saveTournamentsIndex: vi.fn(async () => [])
    };
    await expect(pbFailHost.deleteTournamentCompletely("cup-del")).rejects.toThrow(/PocketBase/i);
    expect(pbFailHost.saveTournamentsIndex).not.toHaveBeenCalled();

    const rtdbRemoves = [];
    const rtdbHost = {
      ...portalIndexMixin,
      mode: "firebase",
      engine: "rtdb",
      tournamentSlug: "other",
      rtdbPath: "dragon_livescore",
      stats: { pbWrites: 0, rtdbWrites: 0 },
      isPocketBaseConfigured: () => false,
      isRtdbConfigured: () => true,
      _requireAdmin: () => {},
      ensureFirebaseReady: async () => true,
      rtdb: {
        ref: (p) => ({
          remove: () => {
            rtdbRemoves.push(p);
            if (p.includes("caddie_sessions") || p.includes("presence")) {
              return Promise.reject(new Error("PERMISSION_DENIED"));
            }
            return Promise.resolve();
          }
        })
      },
      _readAuthoritativeTournamentsIndex: async () => ({ anyReadOk: true, list: [{ slug: "cup-del" }] }),
      saveTournamentsIndex: vi.fn(async (list) => list),
      _bumpStats: () => {}
    };
    const rem = await rtdbHost.deleteTournamentCompletely("cup-del");
    expect(rem).toEqual([]);
    expect(rtdbRemoves.length).toBe(8);

    // Reviewer A #2: nếu node RTDB quan trọng (`tournaments`) lỗi thì phải ném lỗi và KHÔNG xóa index
    const criticalFailHost = {
      ...rtdbHost,
      rtdb: {
        ref: (p) => ({
          remove: () =>
            p.includes("/tournaments/")
              ? Promise.reject(new Error("PERMISSION_DENIED"))
              : Promise.resolve()
        })
      },
      saveTournamentsIndex: vi.fn(async (list) => list)
    };
    await expect(criticalFailHost.deleteTournamentCompletely("cup-del")).rejects.toThrow(/tournaments/i);
    expect(criticalFailHost.saveTournamentsIndex).not.toHaveBeenCalled();
  });

  it("M16: js/utils/sequential-pin.js và re-export từ excel/schema.js đồng nhất 100%", () => {
    expect(parseSequentialPinPattern).toBe(parseFromSchema);
    expect(formatSequentialPin).toBe(formatFromSchema);
    expect(fillSequentialPins).toBe(fillFromSchema);
    expect(suggestNextSequentialPin).toBe(suggestFromSchema);
    expect(suggestNextSequentialPin([{ pin: "201" }, { pin: "202" }])).toBe("203");
  });

  it("M24, M25, M26: TV Mode ẩn Ticker Peoria khi chưa công bố, CSS có :not(.hidden), và reschedule cycle khi đổi số trang", () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), "style.css"), "utf8");
    expect(css).toContain("body.tv-mode .tv-header-logos:not(.hidden)");
    expect(css).toContain("body.tv-mode .tv-page-wrap:not(.hidden)");

    const tvHost = {
      ...tvModeMixin,
      state: {
        tvMode: true,
        tvRankDeltaMap: { p1: 1 },
        tvTotalPages: 1,
        tvCurrentPage: 0,
        adminUnlocked: false,
        systemAdminLoggedIn: false
      },
      _tvTickerQueue: [{ text: "Birdie!" }],
      _tvActiveTickerEvent: { text: "Eagle!" },
      _tvScoreSnapshot: { old: true },
      _renderTvChrome: vi.fn(),
      _scheduleTvPagingRecalc: vi.fn(),
      _scheduleNextTvCycleStep: vi.fn(),
      _updateTvPageIndicator: vi.fn(),
      _scrollTvToPage: vi.fn(),
      _getTvScrollContext: () => ({
        kind: "table",
        viewport: { clientHeight: 400, scrollHeight: 1200, scrollTop: 0 },
        thead: { offsetHeight: 40 },
        items: Array.from({ length: 12 }, (_, i) => ({ offsetHeight: 50, offsetTop: 40 + i * 50 }))
      })
    };

    const origDoc = globalThis.document;
    globalThis.document = { getElementById: () => null };
    try {
      tvHost._onTvDataUpdated(
        { settings: { formatType: "stroke_peoria", resultStatus: "LIVE", peoriaConfig: { revealPublic: false } } },
        { mode: "stroke", grossLeaderboard: [] }
      );
      expect(tvHost.state.tvRankDeltaMap).toEqual({});
      expect(tvHost._tvTickerQueue).toEqual([]);
      expect(tvHost._tvActiveTickerEvent).toBeNull();
      expect(tvHost._tvScoreSnapshot).toBeNull();

      // M26: chuyển từ 1 trang -> nhiều trang phải gọi _scheduleNextTvCycleStep
      tvHost._recalcTvPaging({ resetPage: false });
      expect(tvHost.state.tvTotalPages).toBeGreaterThan(1);
      expect(tvHost._scheduleNextTvCycleStep).toHaveBeenCalledTimes(1);
    } finally {
      globalThis.document = origDoc;
    }
  });

  it("M27 & M28: setGolferHoleStroke trả false khi khóa cứng; hủy prompt Admin giữ nguyên điểm mới của golfer khác cùng hố", async () => {
    const lockedHost = {
      ...caddieActionsMixin,
      state: {
        tournament: {
          settings: { formatType: "stroke_net", scoringLocked: true },
          flights: [{ id: "fl-1", players: [{ id: "p1", name: "A" }], scores: {} }]
        },
        evaluation: {
          mode: "stroke",
          evaluatedFlights: [
            {
              id: "fl-1",
              locked: true,
              players: [{ id: "p1", name: "A", holeDetails: {} }],
              stats: { courseData: { holeMap: new Map([[1, { par: 4 }]]) }, anyPlayedCount: 0, order: [1], nextHole: 1 }
            }
          ]
        },
        activeCaddieFlightId: "fl-1",
        view: "caddie"
      },
      showToast: vi.fn()
    };
    const origDoc = globalThis.document;
    globalThis.document = { getElementById: () => null, querySelectorAll: () => [] };
    try {
      expect(lockedHost.setGolferHoleStroke("fl-1", 1, "p1", 5)).toBe(false);
    } finally {
      globalThis.document = origDoc;
    }

    // M28: p1 sửa điểm cũ (4 -> 5), p2 nhập điểm mới (null -> 3) -> hủy prompt chỉ xóa p1, giữ nguyên p2!
    const origWin = globalThis.window;
    globalThis.window = { prompt: () => null };
    try {
      const adminHost = {
        ...caddieActionsMixin,
        _caddieBatchTimers: {},
        _inflightHoleFlushes: new Map(),
        state: {
          view: "leaderboard",
          adminUnlocked: true,
          currentSlug: "cup-1",
          caddiePendingDrafts: {
            "fl-1": {
              "1": { p1: 5, p2: 3 }
            }
          },
          tournament: {
            flights: [
              {
                id: "fl-1",
                scores: { p1: { "1": 4 } }
              }
            ]
          },
          evaluation: { evaluatedFlights: [] }
        },
        _savePersistedCaddieDrafts: vi.fn(),
        showToast: vi.fn()
      };
      const ok = await adminHost.flushFlightHoleDraft("fl-1", 1, true);
      expect(ok).toBe(false);
      expect(adminHost.state.caddiePendingDrafts["fl-1"]["1"]).toEqual({ p2: 3 });
      expect(adminHost._caddieBatchTimers["fl-1_1"]).toBeTruthy();
      clearTimeout(adminHost._caddieBatchTimers["fl-1_1"]);
    } finally {
      globalThis.window = origWin;
    }
  });

  it("Minor #2, #5, #16, #17: SW không ghi đè /index.html bằng /<slug>, Sys36 ẩn CUT, scan-view dùng escapeJsStr, pb?.tier có trong version", () => {
    const swSrc = fs.readFileSync(path.resolve(process.cwd(), "public/sw.js"), "utf8");
    expect(swSrc).toContain("CRITICAL_SHELL_URLS");
    expect(swSrc).toContain('url.pathname === "/" || url.pathname === "/index.html"');
    expect(swSrc).toContain("networkResp.status >= 500");

    const scanViewSrc = fs.readFileSync(path.resolve(process.cwd(), "js/ui/admin/scorecard-scan-view.js"), "utf8");
    expect(scanViewSrc).not.toContain("'${escapeHtml(item.id)}'");
    expect(scanViewSrc).not.toContain("'${escapeHtml(itemId)}'");
    expect(scanViewSrc).toContain("'${escapeJsStr(item.id)}'");
    expect(scanViewSrc).toContain("'${escapeJsStr(itemId)}'");

    const strokeViewSrc = fs.readFileSync(path.resolve(process.cwd(), "js/ui/leaderboard/stroke-view.js"), "utf8");
    expect(strokeViewSrc).toContain("${pb?.tier ?? \"\"}");

    const sys36Tournament = {
      settings: {
        name: "Sys36 Cup",
        formatType: "stroke_sys36",
        courseCombo: "AB",
        activeCourseCombos: ["AB"],
        divisions: [{ id: "A", name: "Bảng A", minHdc: 0, maxHdc: 18, negCutLimit: -3 }]
      },
      flights: [],
      matches: []
    };
    const sheet = ExcelService.buildStrokeSheetData(sys36Tournament, { allowSample: false });
    const guideText = (sheet.guideData || []).map((r) => r.join(" ")).join("\n");
    expect(guideText).not.toContain("Cắt âm tối đa");

    const model = buildOfficialExportModel(sys36Tournament, null, { lang: "vi" });
    const divSummary = JSON.stringify(model.stroke?.divisions || model.stroke?.divisionTables || []);
    expect(divSummary).not.toContain("CUT -3");
  });
});
