import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import crypto from "node:crypto";
import { DataService, createBlankTournament } from "../js/services/data-service.js";
import { caddieActionsMixin } from "../js/app/caddie-actions.js";
import * as FirebaseLazy from "../js/services/firebase-lazy.js";

class FakeValidationError {
  constructor(code, message) {
    this.code = code;
    this.message = message;
  }
}

class FakeApiError extends Error {
  constructor(status, message, data = {}) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

class FakeRecord {
  constructor(col, id = "", initial = {}) {
    this._col = typeof col === "string" ? { name: col } : col || { name: "" };
    this.id = id || `rec_${Math.random().toString(36).slice(2, 10)}`;
    this._data = {};
    Object.entries(initial).forEach(([k, v]) => this.set(k, v));
  }
  collection() {
    return this._col;
  }
  isSuperuser() {
    return this._col?.name === "_superusers";
  }
  get(k) {
    return this._data[k];
  }
  getString(k) {
    const v = this._data[k];
    if (v === undefined || v === null) return "";
    if (typeof v === "object") return JSON.stringify(v);
    return String(v);
  }
  getInt(k) {
    return parseInt(String(this._data[k] ?? 0), 10) || 0;
  }
  getFloat(k) {
    return Number(this._data[k]) || 0;
  }
  getBool(k) {
    return Boolean(this._data[k]);
  }
  set(k, v) {
    this._data[k] = v;
  }
  setPassword() {}
}

function loadDglLibVm() {
  const src = fs.readFileSync(path.resolve(process.cwd(), "pocketbase/pb_hooks/dgl_lib.js"), "utf8");
  const mod = { exports: {} };
  vm.runInNewContext(src, {
    module: mod,
    exports: mod.exports,
    ApiError: FakeApiError,
    ValidationError: FakeValidationError,
    $security: {
      sha256: (s) => crypto.createHash("sha256").update(String(s)).digest("hex"),
      randomString: () => "rand_secret_32chars_012345678901"
    }
  });
  return mod.exports;
}

function createInMemoryPbApp() {
  const collections = {
    tournaments: new Map(),
    flights: new Map(),
    matches: new Map(),
    private_pins: new Map(),
    pin_claims: new Map(),
    caddies: new Map(),
    pin_login_attempts: new Map()
  };

  const matchRecord = (colName, rec, filter, params = {}) => {
    const d = rec._data;
    if (colName === "tournaments") {
      return d.slug === params.slug;
    }
    if (colName === "flights") {
      if (filter.includes("flight_id = {:eid}")) {
        return d.tournament === params.tid && d.flight_id === params.eid;
      }
      return d.tournament === params.tid;
    }
    if (colName === "matches") {
      if (filter.includes("match_id = {:eid}")) {
        return d.tournament === params.tid && d.match_id === params.eid;
      }
      return d.tournament === params.tid;
    }
    if (colName === "private_pins") {
      return d.slug === params.slug;
    }
    if (colName === "pin_claims") {
      if (filter.includes("pin_hash = {:hash}")) {
        return d.slug === params.slug && d.pin_hash === params.hash;
      }
      if (filter.includes("entityId = {:eid}")) {
        return (
          d.slug === params.slug &&
          d.role === params.role &&
          d.entityType === params.etype &&
          d.entityId === params.eid
        );
      }
      return d.slug === params.slug;
    }
    if (colName === "caddies") {
      if (filter.includes("pin_hash = {:hash}")) {
        return d.slug === params.slug && d.pin_hash === params.hash;
      }
      return d.slug === params.slug;
    }
    if (colName === "pin_login_attempts") {
      return d.scope_key === params.k;
    }
    return false;
  };

  const app = {
    collections,
    findCollectionByNameOrId: (name) => ({ name }),
    findFirstRecordByFilter: (colName, filter, params) => {
      const map = collections[colName];
      if (map) {
        for (const rec of map.values()) {
          if (matchRecord(colName, rec, filter, params)) return rec;
        }
      }
      throw new Error("sql: no rows in result set");
    },
    findRecordsByFilter: (colName, filter, _sort, _limit, _offset, params) => {
      const map = collections[colName];
      const out = [];
      if (map) {
        for (const rec of map.values()) {
          if (matchRecord(colName, rec, filter, params)) out.push(rec);
        }
      }
      return out;
    },
    save: (rec) => {
      const colName = rec._col?.name;
      if (!collections[colName]) collections[colName] = new Map();
      collections[colName].set(rec.id, rec);
    },
    delete: (rec) => {
      const colName = rec._col?.name;
      collections[colName]?.delete(rec.id);
    },
    runInTransaction: (fn) => fn(app),
    logger: () => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn() })
  };

  return app;
}

function mountPublicAndPinHooksVm(fakeApp) {
  const lib = loadDglLibVm();
  const routes = new Map();

  const baseCtx = {
    __hooks: "mock",
    require: () => lib,
    routerAdd: (method, routePath, fn) => {
      routes.set(`${method} ${routePath}`, fn);
    },
    onRecordEnrich: () => {},
    onRealtimeMessageSend: () => {},
    $app: fakeApp,
    $security: {
      sha256: (s) => crypto.createHash("sha256").update(String(s)).digest("hex"),
      randomString: () => "rand_secret_32chars_012345678901"
    },
    $apis: {
      requireAuth: () => () => {},
      recordAuthResponse: (_e, rec, method, meta) => ({
        ok: true,
        method,
        record: rec._data,
        meta
      })
    },
    Record: FakeRecord,
    ApiError: FakeApiError,
    ValidationError: FakeValidationError
  };

  const publicSrc = fs.readFileSync(path.resolve(process.cwd(), "pocketbase/pb_hooks/dgl_public.pb.js"), "utf8");
  const pinSrc = fs.readFileSync(path.resolve(process.cwd(), "pocketbase/pb_hooks/dgl_pin.pb.js"), "utf8");
  vm.runInNewContext(publicSrc, baseCtx);
  vm.runInNewContext(pinSrc, baseCtx);

  const callRoute = (method, routePath, { body = {}, auth = null, ip = "203.0.113.10", headers = {} } = {}) => {
    const handler = routes.get(`${method} ${routePath}`);
    if (!handler) throw new Error(`Route not mounted: ${method} ${routePath}`);
    let status = 200;
    let json = null;
    const e = {
      auth,
      requestInfo: () => ({ body, headers }),
      request: {
        remoteAddr: `${ip}:44321`,
        header: {
          get: (name) => {
            const lower = String(name || "").toLowerCase();
            for (const [k, v] of Object.entries(headers)) {
              if (k.toLowerCase() === lower) return v;
            }
            return "";
          }
        }
      },
      realIP: () => ip,
      json: (st, payload) => {
        status = st;
        json = payload;
        return { status: st, json: payload };
      }
    };
    const directRes = handler(e);
    return { status, json: json ?? directRes };
  };

  return { lib, routes, callRoute };
}

function makeJwtWithExp(payloadObj) {
  const b64u = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  return `${b64u({ alg: "HS256", typ: "JWT" })}.${b64u(payloadObj)}.sig`;
}

describe("Revadir Đợt 1 — Vá Khẩn Cấp C-01, C-02, C-03, H-01, H-05", () => {
  afterEach(() => {
    DataService.disconnectTournament?.();
    DataService._privateVaultCache = null;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("C-01 (PB Hooks): entity-meta cập nhật metadata, playerPatches & swapFlightPlayers mà bảo toàn 100% điểm live trên SQLite; sync-tournament mặc định giữ scores/holes", () => {
    const app = createInMemoryPbApp();
    const { lib, callRoute } = mountPublicAndPinHooksVm(app);
    const sysAdmin = new FakeRecord("admins", "adm_1", { email: "btc@dragon.vn" });

    const tourn = new FakeRecord("tournaments", "t_pb_1", {
      slug: "giai-clb",
      schemaVersion: 6,
      storageLayout: "sharded_v2",
      settings: { name: "Giải CLB", formatType: "stroke_net", resultStatus: "LIVE" },
      rev: 1
    });
    app.save(tourn);

    // Flight 01 và Flight 25 đang có điểm live của Caddie trên SQLite (Hố 17 = 4)
    const fl01 = new FakeRecord("flights", "f_pb_01", {
      tournament: "t_pb_1",
      slug: "giai-clb",
      flight_id: "fl_01",
      flightNumber: 1,
      flightName: "Flight 01",
      courseCombo: "AB",
      startHole: 1,
      finishedAt: 1700000000000,
      players: [
        { id: "p1", name: "Golfer 1", hdc: 10, club: "CLB Cũ", paperVerifiedAt: 0 },
        { id: "p2", name: "Golfer 2", hdc: 18, club: "CLB Cũ", paperVerifiedAt: 0 }
      ],
      scores: { p1: { "1": 4, "2": 5 }, p2: { "1": 5 } },
      rev: 5
    });
    const fl25 = new FakeRecord("flights", "f_pb_25", {
      tournament: "t_pb_1",
      slug: "giai-clb",
      flight_id: "fl_25",
      flightNumber: 25,
      flightName: "Flight 25",
      courseCombo: "AB",
      startHole: 1,
      players: [
        { id: "p1", name: "Caddie Live Golfer", hdc: 12 },
        { id: "p3", name: "Untouched Partner", hdc: 14 }
      ],
      scores: { p1: { "17": 4 }, p3: { "17": 3 } },
      rev: 19
    });
    app.save(fl01);
    app.save(fl25);

    // 1. Admin A duyệt thẻ giấy Golfer 1 ở Flight 01 qua playerPatches
    const resVerify = callRoute("POST", "/api/dgl/admin/entity-meta", {
      auth: sysAdmin,
      body: {
        slug: "giai-clb",
        entityType: "flight",
        entityId: "fl_01",
        action: "patch",
        playerPatches: { p1: { paperVerifiedAt: 1767000123000 } }
      }
    });
    expect(resVerify.status).toBe(200);
    expect(lib.readJsonField(fl01, "scores", {})).toEqual({ p1: { "1": 4, "2": 5 }, p2: { "1": 5 } });
    expect(fl25.getInt("rev")).toBe(19);
    expect(lib.readJsonField(fl25, "scores", {})).toEqual({ p1: { "17": 4 }, p3: { "17": 3 } });

    // 2. Admin B (RAM cũ chưa biết p1 đã duyệt thẻ giấy!) sửa HDC Golfer 2 + clearFinishedAt
    const resMeta = callRoute("POST", "/api/dgl/admin/entity-meta", {
      auth: sysAdmin,
      body: {
        slug: "giai-clb",
        entityType: "flight",
        entityId: "fl_01",
        action: "patch",
        clearFinishedAt: true,
        meta: {
          flightName: "Flight 01 VIP",
          players: [
            { id: "p1", name: "Golfer 1", hdc: 10, club: "CLB Cũ", paperVerifiedAt: 0 },
            { id: "p2", name: "Golfer 2", hdc: 15, club: "CLB Mới", paperVerifiedAt: 0 }
          ]
        }
      }
    });
    expect(resMeta.status).toBe(200);
    const afterPlayers = lib.readJsonField(fl01, "players", []);
    // Bảo toàn cả paperVerifiedAt của Golfer 1 lẫn HDC mới của Golfer 2 VÀ giữ nguyên 100% scores!
    expect(afterPlayers.find((p) => p.id === "p1").paperVerifiedAt).toBe(1767000123000);
    expect(afterPlayers.find((p) => p.id === "p2").hdc).toBe(15);
    expect(fl01.getFloat("finishedAt")).toBe(0);
    expect(lib.readJsonField(fl01, "scores", {})).toEqual({ p1: { "1": 4, "2": 5 }, p2: { "1": 5 } });

    // 3. Đổi chéo p1 của Flight 01 <-> p1 của Flight 25 (trùng ID "p1"): điểm p3 của Flight 25 và p2 của Flight 01 vẫn nguyên vẹn!
    const resSwap = callRoute("POST", "/api/dgl/admin/entity-meta", {
      auth: sysAdmin,
      body: {
        slug: "giai-clb",
        entities: [
          {
            entityType: "flight",
            entityId: "fl_01",
            action: "patch",
            meta: {
              players: [
                { id: "p1", name: "Caddie Live Golfer", hdc: 12 },
                { id: "p2", name: "Golfer 2", hdc: 15 }
              ]
            },
            scorePlayerPatches: { p1: { "17": 4 } }
          },
          {
            entityType: "flight",
            entityId: "fl_25",
            action: "patch",
            meta: {
              players: [
                { id: "p1", name: "Golfer 1", hdc: 10 },
                { id: "p3", name: "Untouched Partner", hdc: 14 }
              ]
            },
            scorePlayerPatches: { p1: { "1": 4, "2": 5 } }
          }
        ]
      }
    });
    expect(resSwap.status).toBe(200);
    expect(lib.readJsonField(fl01, "scores", {})).toEqual({ p1: { "17": 4 }, p2: { "1": 5 } });
    expect(lib.readJsonField(fl25, "scores", {})).toEqual({ p1: { "1": 4, "2": 5 }, p3: { "17": 3 } });

    // 4. Ngay cả khi gọi sync-tournament mà không bật overwriteScores: true -> điểm live trên SQLite vẫn được bảo toàn!
    callRoute("POST", "/api/dgl/admin/sync-tournament", {
      auth: sysAdmin,
      body: {
        slug: "giai-clb",
        settings: { name: "Giải CLB", formatType: "stroke_net", resultStatus: "LIVE" },
        flights: [
          { id: "fl_01", flightNumber: 1, players: afterPlayers, scores: {} },
          { id: "fl_25", flightNumber: 25, players: [], scores: {} }
        ]
      }
    });
    expect(lib.readJsonField(fl25, "scores", {}).p3["17"]).toBe(3);
  });

  it("C-01 (Frontend DataService): updateFlightMeta & setFlightPlayersPaperVerified chỉ gọi patchEntityMetaAdmin và đồng bộ ngược điểm live từ Server về RAM Admin", async () => {
    const storage = new Map();
    vi.stubGlobal("localStorage", {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k)
    });
    vi.stubGlobal("window", {
      APP_CONFIG: { defaultEngine: "pocketbase", pocketbaseUrl: "https://api.dragonlivescore.com" },
      location: { search: "", pathname: "/giai-test" }
    });

    const mockPb = {
      patchEntityMetaAdmin: vi.fn(async (body) => ({
        ok: true,
        pbId: "t_pb_1",
        slug: "giai-test",
        updatedAt: 1767000999000,
        entities: [
          {
            entityType: "flight",
            entityId: "fl_01",
            pbId: "f_pb_01",
            rev: 8,
            updatedAt: 1767000999000,
            // Server trả về điểm Hố 17 mới nhất của Caddie mà RAM máy Admin chưa có!
            entity: {
              id: "fl_01",
              pbId: "f_pb_01",
              flightNumber: 1,
              flightName: "Flight 01 Đã Sửa",
              courseCombo: "AB",
              startHole: 1,
              players: [{ id: "p1", name: "Nguyễn Văn A", hdc: 8, paperVerifiedAt: 1767000999000 }],
              scores: { p1: { "1": 4, "17": 3 } },
              rev: 8,
              updatedAt: 1767000999000
            }
          }
        ]
      })),
      patchEntityPinsAdmin: vi.fn(async () => ({ ok: true })),
      syncTournamentAdmin: vi.fn(async () => ({ ok: true }))
    };

    DataService._loadPocketBaseAdapter = vi.fn(async () => mockPb);
    DataService.mode = "firebase";
    DataService.engine = "pocketbase";
    DataService.tournamentSlug = "giai-test";
    DataService.clientContext = { view: "admin", tvMode: false, adminUnlocked: true };
    DataService.authStatus = { initialized: true, isSystemAdmin: true, uid: "adm_1", email: "a@b.c" };

    const t = createBlankTournament({ name: "Giải Test", formatType: "stroke_net" });
    t.flights = [
      {
        id: "fl_01",
        flightNumber: 1,
        flightName: "Flight 01",
        pin: "F01A",
        courseCombo: "AB",
        startHole: 1,
        players: [{ id: "p1", name: "Nguyễn Văn A", hdc: 10, paperVerifiedAt: 0 }],
        scores: { p1: { "1": 4 } }
      },
      {
        id: "fl_02",
        flightNumber: 2,
        flightName: "Flight 02",
        pin: "F02B",
        courseCombo: "AB",
        startHole: 1,
        players: [{ id: "p2", name: "Trần Văn B", hdc: 14 }],
        scores: { p2: { "5": 4 } }
      }
    ];
    DataService._currentData = DataService.normalizeTournament(t);
    DataService._serverConfirmedData = DataService._currentData;

    // 1. Duyệt thẻ giấy (không đổi PIN) -> gọi đúng patchEntityMetaAdmin với playerPatches, KHÔNG gọi syncTournamentAdmin, KHÔNG chạm PIN!
    await DataService.setFlightPlayersPaperVerified("fl_01", ["p1"], true);
    expect(mockPb.syncTournamentAdmin).not.toHaveBeenCalled();
    expect(mockPb.patchEntityPinsAdmin).not.toHaveBeenCalled();
    expect(mockPb.patchEntityMetaAdmin).toHaveBeenCalledTimes(1);
    expect(mockPb.patchEntityMetaAdmin.mock.calls[0][0]).toMatchObject({
      slug: "giai-test",
      entityType: "flight",
      entityId: "fl_01",
      action: "patch",
      playerPatches: { p1: { paperVerifiedAt: expect.any(Number) } }
    });
    // Điểm Hố 17 từ SQLite được hòa nhập ngay vào RAM máy Admin!
    expect(DataService._currentData.flights.find((f) => f.id === "fl_01").scores.p1["17"]).toBe(3);

    // 2. Sửa HDC không đổi PIN -> vẫn KHÔNG gửi lại bảng PIN!
    await DataService.updateFlightMeta("fl_01", {
      flightName: "Flight 01 Đã Sửa",
      players: [{ id: "p1", name: "Nguyễn Văn A", hdc: 8 }]
    });
    expect(mockPb.patchEntityPinsAdmin).not.toHaveBeenCalled();
    expect(mockPb.syncTournamentAdmin).not.toHaveBeenCalled();
  });

  it("C-03 (Client + PB Server): Chặn cứng cả ở Client lẫn Server không bao giờ xóa trắng pin_claims khi đọc private_pins lỗi mạng; entity-pins sửa lẻ 1 Flight an toàn", async () => {
    const app = createInMemoryPbApp();
    const { lib, callRoute } = mountPublicAndPinHooksVm(app);
    const sysAdmin = new FakeRecord("admins", "adm_1", { email: "btc@dragon.vn" });

    const tourn = new FakeRecord("tournaments", "t_pb_1", {
      slug: "cup-pin-safe",
      settings: { name: "Cup Safe", formatType: "stroke_net", hasAdminPin: true },
      rev: 1
    });
    app.save(tourn);

    const adminHash = lib.computePinHash("cup-pin-safe", "ADMIN999");
    const fl01Hash = lib.computePinHash("cup-pin-safe", "FL01PIN");
    const fl02Hash = lib.computePinHash("cup-pin-safe", "FL02PIN");
    app.save(
      new FakeRecord("private_pins", "vp_1", {
        tournament: "t_pb_1",
        slug: "cup-pin-safe",
        data: { adminPin: "ADMIN999", flightPins: { fl_01: "FL01PIN", fl_02: "FL02PIN" }, matchPins: {} }
      })
    );
    app.save(
      new FakeRecord("pin_claims", "pc_adm", {
        tournament: "t_pb_1",
        slug: "cup-pin-safe",
        pin_hash: adminHash,
        role: "admin",
        entityType: "tournament",
        entityId: "admin"
      })
    );
    app.save(
      new FakeRecord("pin_claims", "pc_1", {
        tournament: "t_pb_1",
        slug: "cup-pin-safe",
        pin_hash: fl01Hash,
        role: "caddie",
        entityType: "flight",
        entityId: "fl_01"
      })
    );
    app.save(
      new FakeRecord("pin_claims", "pc_2", {
        tournament: "t_pb_1",
        slug: "cup-pin-safe",
        pin_hash: fl02Hash,
        role: "caddie",
        entityType: "flight",
        entityId: "fl_02"
      })
    );
    app.save(
      new FakeRecord("caddies", "cad_1", {
        tournament: "t_pb_1",
        slug: "cup-pin-safe",
        pin_hash: fl01Hash,
        role: "caddie",
        entityType: "flight",
        entityId: "fl_01"
      })
    );
    app.save(
      new FakeRecord("caddies", "cad_2", {
        tournament: "t_pb_1",
        slug: "cup-pin-safe",
        pin_hash: fl02Hash,
        role: "caddie",
        entityType: "flight",
        entityId: "fl_02"
      })
    );

    // 1. Server Guardrail: gửi pinClaims: {} lên sync-tournament bị chặn 409 SAFETY_BLOCK, giữ nguyên toàn bộ 3 PIN & 2 phiên Caddie!
    expect(() =>
      callRoute("POST", "/api/dgl/admin/sync-tournament", {
        auth: sysAdmin,
        body: {
          slug: "cup-pin-safe",
          settings: { name: "Cup Safe", formatType: "stroke_net" },
          pinClaims: {}
        }
      })
    ).toThrowError(/Chặn bảo vệ/);
    expect(app.collections.pin_claims.size).toBe(3);
    expect(app.collections.caddies.size).toBe(2);

    // 2. Server Guardrail: gửi pinClaims chỉ có 1 Flight mới (thiếu Admin PIN do vault chưa tải) cũng bị chặn 409 SAFETY_BLOCK!
    const fl03Hash = lib.computePinHash("cup-pin-safe", "FL03NEW");
    expect(() =>
      callRoute("POST", "/api/dgl/admin/sync-tournament", {
        auth: sysAdmin,
        body: {
          slug: "cup-pin-safe",
          settings: { name: "Cup Safe", formatType: "stroke_net" },
          pinClaims: { [fl03Hash]: { role: "caddie", entityType: "flight", entityId: "fl_03" } }
        }
      })
    ).toThrowError(/thiếu mã PIN Admin/);
    expect(app.collections.pin_claims.size).toBe(3);

    // 3. Đổi PIN lẻ của fl_01 qua /api/dgl/admin/entity-pins: chỉ thu hồi cad_1, giữ nguyên cad_2 và Admin PIN, reset mirroredRev=0!
    tourn.set("mirroredRev", 3);
    const resPinPatch = callRoute("POST", "/api/dgl/admin/entity-pins", {
      auth: sysAdmin,
      body: {
        slug: "cup-pin-safe",
        flightPins: { fl_01: "FL01NEW" }
      }
    });
    expect(resPinPatch.status).toBe(200);
    expect(tourn.getInt("mirroredRev")).toBe(0);
    expect(app.collections.caddies.has("cad_1")).toBe(false);
    expect(app.collections.caddies.has("cad_2")).toBe(true);
    expect(app.collections.pin_claims.size).toBe(3);

    // 3b. Hoán đổi chéo mã PIN giữa fl_01 <-> fl_02 trong cùng 1 batch entity-pins thành công không bị lỗi 409 giả!
    const resSwapPins = callRoute("POST", "/api/dgl/admin/entity-pins", {
      auth: sysAdmin,
      body: {
        slug: "cup-pin-safe",
        flightPins: { fl_01: "FL02PIN", fl_02: "FL01NEW" }
      }
    });
    expect(resSwapPins.status).toBe(200);
    expect(app.collections.pin_claims.size).toBe(3);

    // 4. Client Fail-Closed: getPrivatePins timeout -> _writeFullTournamentToPocketBase(..., { includePins: true }) ném PIN_SYNC_FAILED trước khi gọi server!
    vi.stubGlobal("window", {
      APP_CONFIG: { defaultEngine: "pocketbase", pocketbaseUrl: "https://api.dragonlivescore.com" },
      location: { search: "", pathname: "/cup-pin-safe" }
    });
    const syncSpy = vi.fn(async () => ({ ok: true }));
    DataService._loadPocketBaseAdapter = vi.fn(async () => ({
      getPrivatePins: vi.fn(async () => {
        throw new Error("Network timeout reading private_pins");
      }),
      syncTournamentAdmin: syncSpy
    }));
    DataService.mode = "firebase";
    DataService.engine = "pocketbase";
    DataService.tournamentSlug = "cup-pin-safe";
    DataService.clientContext = { view: "admin", tvMode: false, adminUnlocked: true };
    DataService._privateVaultCache = null;

    const clientData = createBlankTournament({ name: "Cup Safe" });
    clientData.settings.hasAdminPin = true;

    await expect(
      DataService._writeFullTournamentToPocketBase("cup-pin-safe", clientData, {
        includeEntities: false,
        includePins: true
      })
    ).rejects.toThrow(/Kho mã PIN|Không tải được kho mã PIN/);
    expect(syncSpy).not.toHaveBeenCalled();
  });

  it("C-02: Khôi phục phiên Caddie trên PocketBase từ JWT dgl_pb_auth_v1 (kể cả bản ghi cũ uid rỗng), từ chối JWT hết hạn và không tải thừa Firebase SDK", () => {
    const storage = new Map();
    vi.stubGlobal("localStorage", {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k)
    });
    vi.stubGlobal("window", {
      APP_CONFIG: { defaultEngine: "pocketbase", pocketbaseUrl: "https://api.dragonlivescore.com" },
      FIREBASE_CONFIG: {
        apiKey: "AIzaSyDummyTestKey",
        projectId: "dragon-test",
        databaseURL: "https://dragon-test.firebasedatabase.app"
      },
      location: { search: "", hash: "", pathname: "/giai-caddie-pb" }
    });

    const loadFbSpy = vi.spyOn(FirebaseLazy, "loadFirebaseAdapter");

    const validToken = makeJwtWithExp({
      id: "cad_rec_99",
      collectionId: "caddies",
      exp: Math.floor(Date.now() / 1000) + 7200
    });
    storage.set(
      "dgl_pb_auth_v1",
      JSON.stringify({
        token: validToken,
        record: {
          id: "cad_rec_99",
          collectionName: "caddies",
          role: "caddie",
          slug: "giai-caddie-pb",
          entityType: "flight",
          entityId: "fl_08",
          tournament: "t_pb_88"
        }
      })
    );

    DataService.mode = "firebase";
    DataService.engine = "pocketbase";
    DataService.tournamentSlug = "giai-caddie-pb";
    DataService._firebaseInitialized = false;
    DataService.rtdb = null;
    DataService.auth = null;

    const fakeApp = {
      ...caddieActionsMixin,
      state: {
        currentSlug: "giai-caddie-pb",
        view: "leaderboard",
        adminUnlocked: false,
        tournament: {
          settings: { formatType: "stroke_net" },
          flights: [{ id: "fl_08", flightNumber: 8, players: [{ id: "p1", name: "G1" }], scores: {} }],
          matches: []
        }
      },
      enterCaddieFlight: vi.fn(function (fid) {
        this._saveCaddieResumeState("flight", fid);
        this.state.view = "caddie";
      }),
      enterCaddieMatch: vi.fn()
    };

    // 1. Lưu resume state trên PocketBase phải ghi đúng engine="pocketbase" và uid="pb_cad_rec_99"
    fakeApp._saveCaddieResumeState("flight", "fl_08");
    const savedObj = JSON.parse(storage.get("dgl_caddie_resume_v1"));
    expect(savedObj.engine).toBe("pocketbase");
    expect(savedObj.uid).toBe("pb_cad_rec_99");

    // 2. Khi reload trang: ensureFirebaseReady KHÔNG tải Firebase SDK (0 lệnh loadFirebaseAdapter)!
    DataService.ensureFirebaseReady();
    expect(loadFbSpy).not.toHaveBeenCalled();

    // 3. Khôi phục thành công phiên Caddie (kể cả khi gặp dữ liệu cũ uid: "" trước bản vá)
    storage.set(
      "dgl_caddie_resume_v1",
      JSON.stringify({
        slug: "giai-caddie-pb",
        entityType: "flight",
        entityId: "fl_08",
        uid: "",
        savedAt: Date.now() - 60_000
      })
    );
    fakeApp._caddieResumeAttemptedForSlug = "";
    fakeApp._tryResumeCaddieSession();
    expect(fakeApp.enterCaddieFlight).toHaveBeenCalledWith("fl_08");
    expect(DataService._pbTournamentId).toBe("t_pb_88");
    expect(JSON.parse(storage.get("dgl_caddie_resume_v1")).uid).toBe("pb_cad_rec_99");

    // 4. Nếu JWT hết hạn -> từ chối khôi phục và tự dọn sạch dgl_caddie_resume_v1
    const expiredToken = makeJwtWithExp({
      id: "cad_rec_99",
      exp: Math.floor(Date.now() / 1000) - 60
    });
    storage.set(
      "dgl_pb_auth_v1",
      JSON.stringify({
        token: expiredToken,
        record: {
          id: "cad_rec_99",
          collectionName: "caddies",
          role: "caddie",
          slug: "giai-caddie-pb",
          entityType: "flight",
          entityId: "fl_08"
        }
      })
    );
    fakeApp.state.view = "leaderboard";
    fakeApp.enterCaddieFlight.mockClear();
    fakeApp._caddieResumeAttemptedForSlug = "";
    fakeApp._tryResumeCaddieSession();
    expect(fakeApp.enterCaddieFlight).not.toHaveBeenCalled();
    expect(storage.has("dgl_caddie_resume_v1")).toBe(false);
  });

  it("H-01: Tách hạn mức 5 lần sai/thiết bị dưới cùng IP Wi-Fi Clubhouse (ngưỡng IP tổng 38 lần/5 phút) và reset failCount ngay sau khi hết khóa", () => {
    const app = createInMemoryPbApp();
    const { lib, callRoute } = mountPublicAndPinHooksVm(app);

    app.save(
      new FakeRecord("tournaments", "t_1", {
        slug: "shotgun-cup",
        settings: { name: "Shotgun Cup", formatType: "stroke_net" }
      })
    );
    app.save(
      new FakeRecord("flights", "f_1", {
        tournament: "t_1",
        slug: "shotgun-cup",
        flight_id: "fl_01"
      })
    );
    app.save(
      new FakeRecord("pin_claims", "pc_1", {
        tournament: "t_1",
        slug: "shotgun-cup",
        pin_hash: lib.computePinHash("shotgun-cup", "8888"),
        role: "caddie",
        entityType: "flight",
        entityId: "fl_01"
      })
    );

    const sharedClubhouseIp = "113.190.24.88";

    // 1. Máy Caddie A gõ sai 5 lần liên tiếp -> Máy A bị khóa 120s (HTTP 429)
    for (let i = 1; i <= 4; i++) {
      expect(() =>
        callRoute("POST", "/api/dgl/pin-login", {
          ip: sharedClubhouseIp,
          body: {
            slug: "shotgun-cup",
            pin: `000${i}`,
            targetRole: "caddie",
            clientDeviceId: "dgl_iphone_caddie_A"
          }
        })
      ).toThrowError(/Mã PIN không chính xác/);
    }
    expect(() =>
      callRoute("POST", "/api/dgl/pin-login", {
        ip: sharedClubhouseIp,
        body: {
          slug: "shotgun-cup",
          pin: "0005",
          targetRole: "caddie",
          clientDeviceId: "dgl_iphone_caddie_A"
        }
      })
    ).toThrowError(/quá 5 lần trên thiết bị này/);

    // 2. Ngay cùng giây đó, Máy Caddie B dùng CHUNG IP Wi-Fi Clubhouse nhập đúng PIN -> vào thẳng bình thường!
    const caddieBRes = callRoute("POST", "/api/dgl/pin-login", {
      ip: sharedClubhouseIp,
      body: {
        slug: "shotgun-cup",
        pin: "8888",
        targetRole: "caddie",
        clientDeviceId: "dgl_iphone_caddie_B"
      }
    });
    expect(caddieBRes.json.ok).toBe(true);

    // 3. Sau khi Máy Caddie A hết 120s khóa: gõ nhầm 1 lần phải reset failCount về 1 (401 thường, KHÔNG bị khóa bồi 429!)
    for (const rec of app.collections.pin_login_attempts.values()) {
      if (rec.getString("scope_key").startsWith("dev:")) {
        rec.set("lockedUntil", Date.now() - 1000);
      }
    }
    let postExpireErr = null;
    try {
      callRoute("POST", "/api/dgl/pin-login", {
        ip: sharedClubhouseIp,
        body: {
          slug: "shotgun-cup",
          pin: "9999",
          targetRole: "caddie",
          clientDeviceId: "dgl_iphone_caddie_A"
        }
      });
    } catch (err) {
      postExpireErr = err;
    }
    expect(postExpireErr.status).toBe(401);

    // 4. Bot xoay clientDeviceId giả liên tục dưới cùng 1 IP vẫn bị chặn ở ngưỡng tổng IP (38 lần/5 phút cho Caddie)
    let hitIpRateLimit = false;
    for (let i = 0; i < 40; i++) {
      try {
        callRoute("POST", "/api/dgl/pin-login", {
          ip: sharedClubhouseIp,
          body: {
            slug: "shotgun-cup",
            pin: "7777",
            targetRole: "caddie",
            clientDeviceId: `dgl_rotated_bot_${i}_abcd`
          }
        });
      } catch (err) {
        if (err.status === 429 && String(err.message).includes("Wi-Fi/4G")) {
          hitIpRateLimit = true;
          break;
        }
      }
    }
    expect(hitIpRateLimit).toBe(true);
  });

  it("H-05: Script cài đặt VPS setup-vps-gemini.ps1 đặt mặc định model hợp lệ gemini-2.5-flash", () => {
    const ps1 = fs.readFileSync(path.resolve(process.cwd(), "scripts/setup-vps-gemini.ps1"), "utf8");
    expect(ps1).toContain('[string]$Model = "gemini-2.5-flash"');
    expect(ps1).not.toContain("gemini-3.5-flash-lite");
  });

  it("Review Edge Cases: sửa/xóa PIN tường minh, fallback HTTP 404 khi VPS chưa kịp nâng cấp, và RTDB sharded_v2 fail-closed khi kho PIN lỗi mạng", async () => {
    const storage = new Map();
    vi.stubGlobal("localStorage", {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k)
    });
    vi.stubGlobal("window", {
      APP_CONFIG: { defaultEngine: "pocketbase", pocketbaseUrl: "https://api.dragonlivescore.com" },
      FIREBASE_CONFIG: {
        apiKey: "AIzaSyDummy",
        projectId: "dragon-test",
        databaseURL: "https://dragon-test.firebasedatabase.app"
      },
      location: { search: "", pathname: "/cup-edge" }
    });

    // 1. Sửa PIN lần đầu ("" -> "1234") rồi xóa PIN tường minh ("1234" -> "") + fallback 404 sang syncTournamentAdmin(overwriteScores:false)
    const patchPinsSpy = vi.fn(async () => ({ ok: true }));
    const patchMeta404Spy = vi.fn(async () => {
      const err = new Error("Not found");
      err.cause = { status: 404 };
      throw err;
    });
    const syncFallbackSpy = vi.fn(async () => ({ ok: true, pbId: "t_pb_edge" }));

    DataService._loadPocketBaseAdapter = vi.fn(async () => ({
      patchEntityPinsAdmin: patchPinsSpy,
      patchEntityMetaAdmin: patchMeta404Spy,
      syncTournamentAdmin: syncFallbackSpy,
      getPrivatePins: vi.fn(async () => ({ adminPin: "ADM1", flightPins: {}, matchPins: {} }))
    }));
    DataService.mode = "firebase";
    DataService.engine = "pocketbase";
    DataService.storageLayout = "sharded_v2";
    DataService.tournamentSlug = "cup-edge";
    DataService.clientContext = { view: "admin", tvMode: false, adminUnlocked: true };
    DataService.authStatus = { initialized: true, isSystemAdmin: true, uid: "adm_1", email: "a@b.c" };

    const t = createBlankTournament({ name: "Cup Edge", formatType: "stroke_net" });
    t.flights = [
      { id: "fl_01", flightNumber: 1, flightName: "Flight 01", pin: "", players: [{ id: "p1", name: "G1", hdc: 10 }], scores: { p1: { "1": 4 } } }
    ];
    DataService._currentData = DataService.normalizeTournament(t);
    DataService._serverConfirmedData = DataService._currentData;

    await DataService.updateFlightMeta("fl_01", { pin: "1234" });
    expect(patchPinsSpy).toHaveBeenCalledWith({ slug: "cup-edge", flightPins: { fl_01: "1234" } });
    // Khi entity-meta trả 404 (VPS cũ), tự fallback về syncTournamentAdmin với overwriteScores: false và includePins: false
    expect(syncFallbackSpy).toHaveBeenCalledTimes(1);
    expect(syncFallbackSpy.mock.calls[0][0].overwriteScores).toBe(false);
    expect(syncFallbackSpy.mock.calls[0][0].pinClaims).toBeUndefined();

    patchPinsSpy.mockClear();
    await DataService.updateFlightMeta("fl_01", { pin: "" });
    expect(patchPinsSpy).toHaveBeenCalledWith({ slug: "cup-edge", flightPins: { fl_01: null } });

    // 2. Nhánh dự phòng Firebase RTDB sharded_v2: lỗi mạng khi đọc private_pins -> fail-closed, KHÔNG ghi đè xóa pin_claims!
    const rtdbWrites = [];
    DataService.engine = "rtdb";
    DataService._privateVaultCache = null;
    DataService.rtdb = {
      ref: (p) => ({
        get: vi.fn(async () => {
          if (p.includes("/private_pins/")) throw new Error("RTDB network drop");
          return { exists: () => false, val: () => null };
        }),
        set: vi.fn(async (val) => {
          rtdbWrites.push({ path: p, val });
        }),
        remove: vi.fn(async () => {})
      })
    };

    const strippedPublic = DataService.normalizeTournament({
      settings: { name: "Cup Edge", formatType: "stroke_net", hasAdminPin: true },
      flights: [{ id: "fl_01", flightNumber: 1, players: [{ id: "p1", name: "G1" }], scores: {} }]
    });
    await expect(
      DataService._writeFullShardedTournamentRemote("cup-edge", strippedPublic, {
        requiredEngine: "rtdb"
      })
    ).rejects.toThrow(/Không tải được kho mã PIN/);
    expect(rtdbWrites.some((w) => w.path.includes("/pin_claims/"))).toBe(false);
  });
});
