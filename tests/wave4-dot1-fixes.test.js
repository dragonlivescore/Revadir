import { describe, it, expect, vi, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

import { upsertPresence } from "../js/services/pocketbase-adapter.js";
import { DataService } from "../js/services/data-service.js";
import { patchTextIfChanged, patchClassIfChanged } from "../js/ui/leaderboard/keyed-patcher.js";
import {
  reconcileScannedScorecard,
  recomputeReconciliationWithEditedCardGross
} from "../js/ui/admin/scorecard-scan-model.js";
import { caddieActionsMixin } from "../js/app/caddie-actions.js";
import { navigationMixin } from "../js/app/navigation.js";
import { caddieSinglePlayerMixin } from "../js/ui/caddie/single-player-entry.js";
import { adminTeamRosterMixin } from "../js/ui/admin/team-roster-view.js";

class FakeValidationError {
  constructor(code, message) {
    this.code = code;
    this.message = message;
  }
}

class FakeApiError extends Error {
  constructor(status, message, data) {
    super(message);
    this.status = status;
    this.data = data;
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
      if (v instanceof Uint8Array) return new TextDecoder().decode(v);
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
    isSuperuser: () => true
  };
}

function loadDglLib(extraGlobals = {}) {
  const src = fs.readFileSync(path.resolve(process.cwd(), "pocketbase/pb_hooks/dgl_lib.js"), "utf8");
  const mod = { exports: {} };
  const ctx = {
    module: mod,
    exports: mod.exports,
    ApiError: FakeApiError,
    ValidationError: FakeValidationError,
    Record: class FakeLibRecord {
      constructor(col) {
        const data = {};
        this.id = `${col?.name || "rec"}_${Math.random().toString(36).slice(2, 8)}`;
        this._data = data;
        this.getString = (k) => (data[k] == null ? "" : typeof data[k] === "object" ? JSON.stringify(data[k]) : String(data[k]));
        this.getInt = (k) => parseInt(String(data[k] ?? 0), 10) || 0;
        this.getFloat = (k) => Number(data[k]) || 0;
        this.getBool = (k) => Boolean(data[k]);
        this.get = (k) => data[k];
        this.set = (k, v) => {
          data[k] = v;
        };
        this.collection = () => col;
      }
    },
    $security: {
      sha256: (s) => {
        let h = 0;
        const str = String(s);
        for (let i = 0; i < str.length; i++) h = (Math.imul(31, h) + str.charCodeAt(i)) >>> 0;
        return h.toString(16).padStart(8, "0").repeat(8);
      }
    },
    ...extraGlobals
  };
  vm.runInNewContext(src, ctx);
  return mod.exports;
}

function loadHookRoutes(hookRelPath, fakeApp, lib) {
  const src = fs.readFileSync(path.resolve(process.cwd(), hookRelPath), "utf8");
  const routes = new Map();
  class FakeRecord {
    constructor(col) {
      const data = {};
      this.id = `${col?.name || "rec"}_${Math.random().toString(36).slice(2, 8)}`;
      this._data = data;
      this.getString = (k) => (data[k] == null ? "" : typeof data[k] === "object" ? JSON.stringify(data[k]) : String(data[k]));
      this.getInt = (k) => parseInt(String(data[k] ?? 0), 10) || 0;
      this.getFloat = (k) => Number(data[k]) || 0;
      this.getBool = (k) => Boolean(data[k]);
      this.get = (k) => data[k];
      this.set = (k, v) => {
        data[k] = v;
      };
      this.collection = () => col;
    }
  }
  const ctx = {
    __hooks: "/pb_hooks",
    require: () => lib,
    $app: fakeApp,
    $apis: { requireAuth: () => () => {} },
    Record: FakeRecord,
    routerAdd: (method, routePath, handler) => {
      routes.set(`${method} ${routePath}`, handler);
    },
    onRecordAfterCreateSuccess: () => {},
    onRecordAfterUpdateSuccess: () => {},
    onRecordEnrich: () => {},
    onRealtimeMessageSend: () => {}
  };
  vm.runInNewContext(src, ctx);
  return routes;
}

function callRoute(routes, method, routePath, body, auth = null) {
  const handler = routes.get(`${method} ${routePath}`);
  if (!handler) throw new Error(`Missing route: ${method} ${routePath}`);
  let response = null;
  const e = {
    auth: auth || {
      id: "adm_1",
      collection: () => ({ name: "admins" }),
      getString: () => "",
      isSuperuser: () => false
    },
    requestInfo: () => ({ body, headers: {} }),
    json: (status, data) => {
      response = { status, data };
      return response;
    }
  };
  handler(e);
  return response;
}

describe("Wave 4 — Đợt 1 Regression Tests", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("#1: sync-tournament với preserveScores=true + targetFlightIds + deleteFlightIds bảo toàn điểm Caddie của Flight khác", () => {
    const lib = loadDglLib();
    const tourn = makeFakeRecord("t_1", {
      slug: "cup-live",
      settings: { name: "Cup Live", formatType: "stroke_net", resultStatus: "LIVE" },
      meta: { name: "Cup Live" },
      rev: 1,
      mirroredRev: 0,
      isPublicOnPortal: true
    });
    const fl1 = makeFakeRecord(
      "rf_1",
      {
        tournament: "t_1",
        slug: "cup-live",
        flight_id: "fl_01",
        flightName: "Flight 01",
        players: [{ id: "p1", name: "Old Name" }],
        scores: { p1: { "1": 4, "2": 5 } },
        finishedAt: 1700000999,
        rev: 5
      },
      "flights"
    );
    const fl2 = makeFakeRecord(
      "rf_2",
      {
        tournament: "t_1",
        slug: "cup-live",
        flight_id: "fl_02",
        flightName: "Flight 02",
        players: [{ id: "p2", name: "Player 2" }],
        scores: { p2: { "1": 3, "2": 4, "3": 4 } },
        rev: 8
      },
      "flights"
    );
    const fl3 = makeFakeRecord(
      "rf_3",
      {
        tournament: "t_1",
        slug: "cup-live",
        flight_id: "fl_03",
        flightName: "Flight 03",
        players: [],
        scores: {},
        rev: 1
      },
      "flights"
    );
    const store = { tournaments: [tourn], flights: [fl1, fl2, fl3], matches: [] };
    const fakeApp = {
      runInTransaction: (fn) => fn(fakeApp),
      findFirstRecordByFilter: (col, _filter, params) => {
        if (col === "tournaments") {
          const hit = store.tournaments.find((r) => r.getString("slug") === params.slug);
          if (hit) return hit;
        }
        throw new Error("sql: no rows in result set");
      },
      findRecordsByFilter: (col, _filter, _sort, _limit, _offset, params) => {
        return (store[col] || []).filter((r) => r.getString("tournament") === params.tid);
      },
      findCollectionByNameOrId: (name) => ({ name }),
      save: (rec) => {
        const colName = rec.collection().name;
        const arr = store[colName];
        if (!arr.includes(rec)) arr.push(rec);
      },
      delete: (rec) => {
        const colName = rec.collection().name;
        store[colName] = store[colName].filter((x) => x !== rec);
      }
    };

    const routes = loadHookRoutes("pocketbase/pb_hooks/dgl_public.pb.js", fakeApp, lib);
    const res = callRoute(routes, "POST", "/api/dgl/admin/sync-tournament", {
      slug: "cup-live",
      settings: { name: "Cup Live", formatType: "stroke_net", resultStatus: "LIVE" },
      preserveScores: true,
      pruneMissing: false,
      flights: [
        {
          id: "fl_01",
          flightNumber: 1,
          flightName: "Flight 01 Renamed",
          players: [{ id: "p1", name: "New Name" }],
          scores: { p1: { "1": 99 } },
          finishedAt: 0
        }
      ],
      deleteFlightIds: ["fl_03"]
    });

    expect(res.status).toBe(200);
    expect(store.flights.map((f) => f.getString("flight_id")).sort()).toEqual(["fl_01", "fl_02"]);
    expect(fl1.getString("flightName")).toBe("Flight 01 Renamed");
    expect(fl1.get("scores")).toEqual({ p1: { "1": 4, "2": 5 } });
    expect(fl1.getFloat("finishedAt")).toBe(1700000999);
    expect(fl2.get("scores")).toEqual({ p2: { "1": 3, "2": 4, "3": 4 } });
    expect(fl2.getInt("rev")).toBe(8);
  });

  it("#M4: POST /api/dgl/flight-bulk-holes gộp nhiều hố nguyên tử, chặn key cấm, bỏ qua ID lạ & dedupe opId", () => {
    const lib = loadDglLib();
    const tourn = makeFakeRecord("t_1", {
      slug: "cup-bulk",
      settings: { name: "Cup Bulk", formatType: "stroke_net", resultStatus: "LIVE" }
    });
    const fl = makeFakeRecord(
      "rf_1",
      {
        tournament: "t_1",
        slug: "cup-bulk",
        flight_id: "fl_01",
        players: [{ id: "p1", name: "A" }],
        scores: { p1: { "1": 4 } },
        rev: 1
      },
      "flights"
    );
    const appliedOps = new Set();
    const fakeApp = {
      runInTransaction: (fn) => fn(fakeApp),
      findFirstRecordByFilter: (col, _filter, params) => {
        if (col === "tournaments" && params.slug === "cup-bulk") return tourn;
        if (col === "flights" && params.eid === "fl_01") return fl;
        if (col === "applied_ops" && appliedOps.has(params.opId)) {
          return makeFakeRecord("op_1", { opId: params.opId }, "applied_ops");
        }
        throw new Error("sql: no rows in result set");
      },
      findCollectionByNameOrId: (name) => ({ name }),
      save: (rec) => {
        if (rec.collection().name === "applied_ops") appliedOps.add(rec.getString("opId"));
      }
    };

    const routes = loadHookRoutes("pocketbase/pb_hooks/dgl_scores.pb.js", fakeApp, lib);
    const res1 = callRoute(routes, "POST", "/api/dgl/flight-bulk-holes", {
      slug: "cup-bulk",
      flightId: "fl_01",
      opId: "op_bulk_1",
      holePatches: {
        "2": { p1: 5, outsider: 3 },
        "3": { p1: 3 }
      }
    });
    expect(res1.status).toBe(200);
    expect(res1.data.deduplicated).toBe(false);
    expect(res1.data.skippedPlayerIds).toEqual(["outsider"]);
    expect(fl.get("scores")).toEqual({ p1: { "1": 4, "2": 5, "3": 3 } });
    expect(fl.getInt("rev")).toBe(2);

    const res2 = callRoute(routes, "POST", "/api/dgl/flight-bulk-holes", {
      slug: "cup-bulk",
      flightId: "fl_01",
      opId: "op_bulk_1",
      holePatches: { "4": { p1: 4 } }
    });
    expect(res2.status).toBe(200);
    expect(res2.data.deduplicated).toBe(true);
    expect(fl.getInt("rev")).toBe(2);

    const evilHole = {};
    Object.defineProperty(evilHole, "__proto__", { value: { p1: 4 }, enumerable: true });
    expect(() =>
      callRoute(routes, "POST", "/api/dgl/flight-bulk-holes", {
        slug: "cup-bulk",
        flightId: "fl_01",
        holePatches: evilHole
      })
    ).toThrow(/không hợp lệ/);
  });

  it("#2: _isRtdbFailoverError bỏ permission_denied; flushOfflineQueue giữ nguyên hàng đợi khi failover thiếu phiên và không báo online khi dừng lỗi tạm", async () => {
    expect(DataService._isRtdbFailoverError("PERMISSION_DENIED")).toBe(false);
    expect(DataService._isRtdbFailoverError("RTDB_MAX_CONNECTIONS")).toBe(true);

    const origMode = DataService.mode;
    const origEngine = DataService.engine;
    const origSlug = DataService.tournamentSlug;
    const origFailover = DataService.failoverState;
    const origOnConn = DataService.onConnectionChange;
    const origExec = DataService._executeQueuedMutationRemote;
    const origRevert = DataService._revertRejectedQueuedOp;
    const origSched = DataService._scheduleOfflineQueueFlush;

    try {
      vi.stubGlobal("navigator", { onLine: true });
      const connEvents = [];
      const revertSpy = vi.fn();
      DataService.mode = "firebase";
      DataService.engine = "rtdb";
      DataService.tournamentSlug = "wave4-failover-q";
      DataService.failoverState = { active: true };
      DataService._memoryOfflineQueues = {
        "wave4-failover-q": [
          { opId: "op_keep_1", kind: "flight_hole", flightId: "fl_01", holeNumber: 1, playerStrokeMap: { p1: 4 } }
        ]
      };
      DataService.onConnectionChange = (evt) => connEvents.push(evt);
      DataService._revertRejectedQueuedOp = revertSpy;
      DataService._scheduleOfflineQueueFlush = vi.fn();
      DataService._executeQueuedMutationRemote = vi
        .fn()
        .mockRejectedValueOnce(Object.assign(new Error("Permission denied"), { code: "PERMISSION_DENIED" }));

      await DataService.flushOfflineQueue();
      expect(revertSpy).not.toHaveBeenCalled();
      expect(DataService.getOfflineQueueCount()).toBe(1);
      expect(connEvents.some((e) => e.connected === false && e.error === "FAILOVER_REAUTH_REQUIRED")).toBe(true);

      connEvents.length = 0;
      DataService.failoverState = { active: false };
      DataService._executeQueuedMutationRemote = vi
        .fn()
        .mockRejectedValueOnce(Object.assign(new Error("Network offline"), { code: "unavailable" }));

      await DataService.flushOfflineQueue();
      expect(connEvents.some((e) => e.connected === true)).toBe(false);
      expect(connEvents.some((e) => e.connected === false)).toBe(true);
    } finally {
      DataService.mode = origMode;
      DataService.engine = origEngine;
      DataService.tournamentSlug = origSlug;
      DataService.failoverState = origFailover;
      DataService.onConnectionChange = origOnConn;
      DataService._executeQueuedMutationRemote = origExec;
      DataService._revertRejectedQueuedOp = origRevert;
      DataService._scheduleOfflineQueueFlush = origSched;
    }
  });

  it("#3: upsertPresence ưu tiên update(recordId) trước khi fallback getFirstListItem/create", async () => {
    const update = vi.fn(async (id, body) => ({ id, ...body }));
    const getFirstListItem = vi.fn();
    const create = vi.fn();
    const fakePb = {
      filter: (s) => s,
      collection: () => ({ update, getFirstListItem, create })
    };

    const res = await upsertPresence(
      {
        recordId: "pres_cached_1",
        tournamentPbId: "t_1",
        slug: "cup-live",
        sessionId: "sid_1",
        role: "caddie",
        uid: "cad_1"
      },
      { client: fakePb }
    );

    expect(res.id).toBe("pres_cached_1");
    expect(update).toHaveBeenCalledTimes(1);
    expect(getFirstListItem).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it("#6: Migration 1766000000 sửa presence rules và backfill hideLaterDays chuẩn Goja (Uint8Array JSONRaw)", () => {
    const src = fs.readFileSync(
      path.resolve(process.cwd(), "pocketbase/pb_migrations/1766000000_dgl_fix_presence_and_backfill.js"),
      "utf8"
    );
    let upFn = null;
    vm.runInNewContext(src, {
      migrate: (up) => {
        upFn = up;
      },
      BoolField: function (opts) {
        return opts;
      }
    });

    const presenceCol = { listRule: "", viewRule: "" };
    const tournCol = { fields: { getByName: () => ({ name: "hideLaterDays" }), add: () => {} } };
    const mpBytes = new TextEncoder().encode(
      JSON.stringify({ formatType: "match_play", multiDayMatchPlay: true, showDay2Public: false })
    );
    const tHidden = makeFakeRecord("t_mp", {
      slug: "mp-cup",
      settings: mpBytes,
      hideLaterDays: false
    });
    const fakeApp = {
      findCollectionByNameOrId: (name) => (name === "presence" ? presenceCol : tournCol),
      findRecordsByFilter: () => [tHidden],
      save: vi.fn(),
      logger: () => ({ error: vi.fn() })
    };

    upFn(fakeApp);
    expect(presenceCol.listRule).toContain("uid = @request.auth.id");
    expect(presenceCol.viewRule).toContain("uid = @request.auth.id");
    expect(tHidden.getBool("hideLaterDays")).toBe(true);
  });

  it("#5: dgl_mirror_rtdb đồng bộ PIN ở nhánh incremental, xóa entity cũ trên RTDB & mirror chốt 1 nhịp OFFICIAL từng mirror", () => {
    const lib = loadDglLib();
    const src = fs.readFileSync(path.resolve(process.cwd(), "pocketbase/pb_hooks/dgl_mirror.pb.js"), "utf8");
    const crons = new Map();
    const httpCalls = [];
    const sqlUpdates = [];

    const tActive = makeFakeRecord("t_1", {
      slug: "cup-live",
      settings: { name: "Cup Live", formatType: "stroke_net", resultStatus: "LIVE" },
      meta: { name: "Cup Live" },
      isPublicOnPortal: true,
      rev: 5,
      mirroredRev: 3,
      updatedAt: 500
    });
    const tOfficialMirrored = makeFakeRecord("t_2", {
      slug: "cup-off-m",
      settings: { name: "Cup Official M", formatType: "stroke_net", resultStatus: "OFFICIAL" },
      meta: { name: "Cup Official M" },
      isPublicOnPortal: true,
      rev: 7,
      mirroredRev: 5,
      updatedAt: 700
    });
    const tOfficialNeverMirrored = makeFakeRecord("t_3", {
      slug: "cup-off-0",
      settings: { name: "Cup Official 0", formatType: "stroke_net", resultStatus: "OFFICIAL" },
      meta: { name: "Cup Official 0" },
      isPublicOnPortal: true,
      rev: 3,
      mirroredRev: 0,
      updatedAt: 300
    });
    const validHash = "a".repeat(64);
    const flLive = makeFakeRecord("rf_1", { tournament: "t_1", flight_id: "fl_01", scores: {}, rev: 2, mirroredRev: 2 }, "flights");
    const pinClaim = makeFakeRecord("pc_1", { slug: "cup-live", pin_hash: validHash, role: "caddie", entityType: "flight", entityId: "fl_01", updatedAt: 500 }, "pin_claims");
    const pinVault = makeFakeRecord("pv_1", { slug: "cup-live", data: { adminPin: "9999", flightPins: { fl_01: "1234" }, matchPins: {} } }, "private_pins");

    const fakeApp = {
      findRecordsByFilter: (col, filter, _sort, _lim, _off, params) => {
        if (col === "tournaments") {
          return _off > 0 ? [] : [tActive, tOfficialMirrored, tOfficialNeverMirrored];
        }
        if (col === "flights") {
          if (filter.includes("rev > mirroredRev")) return [];
          return params?.tid === "t_1" ? [flLive] : [];
        }
        if (col === "matches") return [];
        if (col === "pin_claims") return params?.slug === "cup-live" ? [pinClaim] : [];
        if (col === "private_pins") return params?.slug === "cup-live" ? [pinVault] : [];
        return [];
      },
      findFirstRecordByFilter: (col, _filter, params) => {
        if (col === "tournaments") {
          const hit = [tActive, tOfficialMirrored, tOfficialNeverMirrored].find((r) => r.getString("slug") === params.slug);
          if (hit) return hit;
        }
        throw new Error("sql: no rows in result set");
      },
      runInTransaction: (fn) => fn(fakeApp),
      db: () => ({
        newQuery: (q) => ({
          bind: (b) => ({
            execute: () => sqlUpdates.push({ q, b })
          })
        })
      }),
      logger: () => ({ error: vi.fn() })
    };

    vm.runInNewContext(src, {
      __hooks: "/pb_hooks",
      require: () => lib,
      $app: fakeApp,
      $os: {
        getenv: (k) => {
          if (k === "RTDB_URL") return "https://demo.firebaseio.com";
          if (k === "RTDB_SECRET") return "sec";
          return "";
        }
      },
      $http: {
        send: (opts) => {
          httpCalls.push(opts);
          if (opts.method === "GET" && opts.url.includes("cup-live/flights.json?shallow=true")) {
            return { statusCode: 200, json: { fl_01: true, fl_deleted: true } };
          }
          if (opts.method === "GET") {
            return { statusCode: 200, json: {} };
          }
          return { statusCode: 200, json: {} };
        }
      },
      cronAdd: (name, _sched, fn) => crons.set(name, fn)
    });

    crons.get("dgl_mirror_rtdb")();
    const livePatchCall = httpCalls.find((c) => c.method === "PATCH" && c.body.includes("tournaments/cup-live"));
    expect(livePatchCall).toBeTruthy();
    const livePatch = JSON.parse(livePatchCall.body);
    expect(livePatch["pin_claims/cup-live"][validHash].entityId).toBe("fl_01");
    expect(livePatch["private_pins/cup-live"].adminPin).toBe("9999");
    expect(livePatch["tournaments/cup-live/flights/fl_deleted"]).toBeNull();

    const offMPatch = httpCalls.find((c) => c.method === "PATCH" && c.body.includes("tournaments/cup-off-m"));
    expect(offMPatch).toBeTruthy();
    const off0Patch = httpCalls.find((c) => c.method === "PATCH" && c.body.includes("tournaments/cup-off-0"));
    expect(off0Patch).toBeFalsy();
  });

  it("#11: copyTvModeLink gắn vào lazy loader loadTvMode (không nằm trong loadAdminActions)", () => {
    const mainSrc = fs.readFileSync(path.resolve(process.cwd(), "js/main.js"), "utf8");
    const tvBlock = mainSrc.match(/bindLazyMethodStubs\(\s*App,\s*\[([^\]]*)\],\s*loadTvMode\s*\)/);
    const adminBlock = mainSrc.match(/bindLazyMethodStubs\(\s*App,\s*\[([^\]]*)\],\s*loadAdminActions\s*\)/);
    expect(tvBlock?.[1]).toContain('"copyTvModeLink"');
    expect(adminBlock?.[1]).toBeTruthy();
    expect(adminBlock?.[1]).not.toContain('"copyTvModeLink"');
  });

  it("#12: _pendingMatchHoleRescore KHÔNG replay sang trận khác sau khi đổi activeCaddieMatchId", async () => {
    let resolveFirst = null;
    vi.spyOn(DataService, "setHoleResult").mockImplementation(
      () =>
        new Promise((res) => {
          resolveFirst = () => res({ queuedOffline: false });
        })
    );
    const ctx = {
      state: {
        view: "caddie",
        currentSlug: "mp-cup",
        activeCaddieMatchId: "m1",
        adminUnlocked: false,
        caddieSoftUnlockedHoles: {},
        connection: {},
        tournament: {
          settings: { teamAName: "A", teamBName: "B" },
          matches: [
            { id: "m1", day: 1, startHole: 1, holes: {} },
            { id: "m2", day: 1, startHole: 1, holes: {} }
          ]
        },
        evaluation: { evaluatedMatches: [] }
      },
      _savingHoleKeys: new Set(),
      _pendingMatchHoleRescore: {},
      isCaddieHoleSoftLocked: () => false,
      _getCaddieSoftLockKey: (id, h) => `${id}_${h}`,
      handleConnectionUpdate: vi.fn(),
      showToast: vi.fn()
    };

    const p1 = caddieActionsMixin.scoreHole.call(ctx, 5, "TIGER");
    await caddieActionsMixin.scoreHole.call(ctx, 5, "LION");
    expect(ctx._pendingMatchHoleRescore.mch_m1_5).toMatchObject({ matchId: "m1", slug: "mp-cup", holeNumber: 5, result: "LION" });

    ctx.state.activeCaddieMatchId = "m2";
    resolveFirst();
    await p1;

    expect(DataService.setHoleResult).toHaveBeenCalledTimes(1);
    expect(ctx._pendingMatchHoleRescore.mch_m1_5).toBeUndefined();
  });

  it("#13: single_player picker lọc sạch _spPickerDraftIds thuộc Flight cũ khi chuyển Flight", () => {
    const app = {
      state: {
        activeCaddieFlightId: "fl_02",
        caddieClaimedPlayerIds: [],
        _spPickerDraftIds: ["old_p1", "old_p2"],
        evaluation: {
          evaluatedFlights: [
            {
              id: "fl_02",
              players: [{ id: "new_p1", name: "New 1" }],
              stats: { courseData: { holeMap: new Map() } }
            }
          ]
        }
      },
      showToast: vi.fn()
    };
    const origRender = caddieSinglePlayerMixin.render;
    try {
      caddieSinglePlayerMixin.render = vi.fn();
      const handled = caddieSinglePlayerMixin._handleSinglePlayerAction.call(
        caddieSinglePlayerMixin,
        app,
        "sp-toggle-pick-player",
        { dataset: { playerId: "new_p1" } }
      );
      expect(handled).toBe(true);
      expect(app.showToast).not.toHaveBeenCalled();
      expect(app.state._spPickerDraftIds).toEqual(["new_p1"]);
    } finally {
      caddieSinglePlayerMixin.render = origRender;
    }
  });

  it("#14: #view-caddie có data-mounted='1' và lỗi tải chunk chỉ ghi vào #caddie-holes-list", () => {
    const html = fs.readFileSync(path.resolve(process.cwd(), "index.html"), "utf8");
    expect(html).toMatch(/<section[^>]*id="view-caddie"[^>]*data-mounted="1"/);

    const viewCaddie = { innerHTML: "STATIC_SHELL", dataset: { mounted: "1" } };
    const holesList = { innerHTML: "" };
    vi.stubGlobal("document", {
      getElementById: (id) => (id === "view-caddie" ? viewCaddie : id === "caddie-holes-list" ? holesList : null)
    });
    navigationMixin._handleViewChunkLoadError.call({ showToast: vi.fn() }, "view-caddie", "Caddie", new Error("offline"));
    expect(viewCaddie.innerHTML).toBe("STATIC_SHELL");
    expect(holesList.innerHTML).toContain("Không tải được giao diện Caddie");
  });

  it("#M18 & #M19: patchTextIfChanged sửa #nav-title bị ghi trực tiếp; #modal-engine-switch dùng z-[55]", () => {
    const el = { textContent: "", className: "" };
    expect(patchTextIfChanged(el, "Cup Name")).toBe(true);
    el.textContent = "Quản Trị Giải Đấu (Admin)";
    expect(patchTextIfChanged(el, "Cup Name")).toBe(true);
    expect(el.textContent).toBe("Cup Name");

    el.className = "a";
    expect(patchClassIfChanged(el, "b")).toBe(true);
    el.className = "c";
    expect(patchClassIfChanged(el, "b")).toBe(true);
    expect(el.className).toBe("b");

    const tplSrc = fs.readFileSync(path.resolve(process.cwd(), "js/ui/admin-templates.js"), "utf8");
    expect(tplSrc).toMatch(/id="modal-engine-switch"[^>]*z-\[57\]/);
  });

  it("#M20: recomputeReconciliationWithEditedCardGross xóa over cũ để không báo gross_conflict giả", () => {
    const settings = { formatType: "stroke_net", courseCombo: "AB" };
    const flight = {
      id: "fl_01",
      flightNumber: 1,
      courseCombo: "AB",
      players: [{ id: "p1", name: "Nguyen Van A" }],
      scores: { p1: { "1": 4, "4": 5 } }
    };
    const extracted = {
      activePanels: ["A"],
      panels: {
        A: {
          hasScores: true,
          holes: [
            { hole: 1, gross: 4, over: 0, uncertain: false },
            { hole: 4, gross: 6, over: 2, uncertain: false }
          ],
          writtenGrossTotal: null,
          writtenOverTotal: null
        },
        B: { hasScores: false, holes: [], writtenGrossTotal: null, writtenOverTotal: null },
        C: { hasScores: false, holes: [], writtenGrossTotal: null, writtenOverTotal: null }
      }
    };
    const rec0 = reconcileScannedScorecard({ extracted, flight, player: flight.players[0], settings, matchConfidence: 1 });
    expect(rec0.panelChecks.A.grossConflictHoles).toContain(4);
    const recEdited = recomputeReconciliationWithEditedCardGross(rec0, 4, 5);
    expect(recEdited.panelChecks.A.grossConflictHoles).toEqual([]);
    expect(recEdited.panelChecks.A.overPenSlipHoles).toEqual([]);
    expect(recEdited.flags.diffValueHoles).toEqual([]);
  });

  it("#M22: renderAdminTeamRosterCard(..., { rowsOnly: true }) chỉ cập nhật #admin-team-roster-rows", () => {
    const card = { innerHTML: "KEEP_CARD_AND_INPUT", classList: { add: vi.fn(), remove: vi.fn() } };
    const rowsEl = { innerHTML: "" };
    vi.stubGlobal("document", {
      getElementById: (id) => (id === "admin-team-roster-card" ? card : id === "admin-team-roster-rows" ? rowsEl : null)
    });
    const app = {
      state: {
        adminTeamRosterExpanded: true,
        adminTeamRosterClubKey: "clb_a",
        adminTeamRosterFilter: "all",
        adminTeamRosterSearch: "nguyen",
        teamRosterDraft: {},
        tournament: {
          settings: {
            teamCompetition: { enabled: true, title: "Team Cup", rosterSizePerDivision: 4 }
          }
        },
        evaluation: {
          evaluatedFlights: [
            {
              id: "fl_01",
              flightName: "Flight 01",
              players: [
                { id: "p1", name: "Nguyen An", club: "CLB A", rawHdc: 12, numericHdc: 12, played: 0 },
                { id: "p2", name: "Tran Binh", club: "CLB A", rawHdc: 14, numericHdc: 14, played: 0 }
              ]
            }
          ]
        }
      }
    };
    adminTeamRosterMixin.renderAdminTeamRosterCard.call(adminTeamRosterMixin, app, { rowsOnly: true });
    expect(card.innerHTML).toBe("KEEP_CARD_AND_INPUT");
    expect(rowsEl.innerHTML).toContain("Nguyen An");
    expect(rowsEl.innerHTML).not.toContain("Tran Binh");
  });
});
