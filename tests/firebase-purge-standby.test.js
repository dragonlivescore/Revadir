import { describe, it, expect, vi, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

import { syncEngineSwitchMixin } from "../js/services/data/sync/engine-switch.js";
import { portalIndexMixin } from "../js/services/data/portal-index.js";
import { mapPocketBaseError } from "../js/services/pocketbase-adapter.js";
import { ERROR_CODES } from "../js/utils/errors.js";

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

function loadDglLib(extraGlobals = {}) {
  const src = fs.readFileSync(path.resolve(process.cwd(), "pocketbase/pb_hooks/dgl_lib.js"), "utf8");
  const mod = { exports: {} };
  const ctx = {
    module: mod,
    exports: mod.exports,
    ApiError: FakeApiError,
    ValidationError: FakeValidationError,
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
    isSuperuser: () => collectionName === "_superusers"
  };
}

function defineForbiddenProps(obj, entries) {
  for (const [k, v] of Object.entries(entries)) {
    Object.defineProperty(obj, k, {
      value: v,
      enumerable: true,
      configurable: true,
      writable: true
    });
  }
  return obj;
}

function loadPublicRoutesVm({ envVars = {}, appStore = new Map(), collections = {}, httpSend = vi.fn(), dateObj = Date }) {
  const src = fs.readFileSync(path.resolve(process.cwd(), "pocketbase/pb_hooks/dgl_public.pb.js"), "utf8");
  const lib = loadDglLib();
  const routes = new Map();
  const sqlExecuted = [];

  const getList = (name) => {
    if (!collections[name]) collections[name] = [];
    return collections[name];
  };

  const fakeApp = {
    store: () => ({
      get: (k) => appStore.get(k),
      set: (k, v) => appStore.set(k, v)
    }),
    findCollectionByNameOrId: (name) => ({ name }),
    findFirstRecordByFilter: (col, filter, params = {}) => {
      const rows = getList(col);
      const found = rows.find((r) => {
        if (filter.includes("slug = {:slug}") && params.slug !== undefined && r.getString("slug") !== params.slug) {
          return false;
        }
        if (filter.includes("pin_hash = {:hash}") && params.hash !== undefined && r.getString("pin_hash") !== params.hash) {
          return false;
        }
        if (filter.includes("tournament = {:tid}") && params.tid !== undefined && r.getString("tournament") !== params.tid) {
          return false;
        }
        return true;
      });
      if (!found) throw new Error("sql: no rows in result set");
      return found;
    },
    findRecordsByFilter: (col, filter = "", _sort = "", _limit = 500, _offset = 0, params = {}) => {
      const rows = getList(col);
      return rows.filter((r) => {
        if (filter.includes("tournament = {:tid}") && params.tid !== undefined && r.getString("tournament") !== params.tid) {
          return false;
        }
        if (filter.includes("slug = {:slug}") && params.slug !== undefined && r.getString("slug") !== params.slug) {
          return false;
        }
        return true;
      });
    },
    findRecordById: (col, id) => {
      const found = getList(col).find((r) => r.id === id);
      if (!found) throw new Error("not found");
      return found;
    },
    save: (rec) => {
      const colName = rec.collection().name;
      const list = getList(colName);
      if (!rec.id) rec.id = `${colName}_${list.length + 1}`;
      const idx = list.findIndex((r) => r.id === rec.id);
      if (idx >= 0) list[idx] = rec;
      else list.push(rec);
    },
    delete: (rec) => {
      const colName = rec.collection().name;
      const list = getList(colName);
      const idx = list.findIndex((r) => r.id === rec.id);
      if (idx >= 0) list.splice(idx, 1);
    },
    db: () => ({
      newQuery: (sql) => {
        const entry = { sql, bound: null };
        return {
          bind: (b) => {
            entry.bound = b;
            return {
              execute: () => {
                sqlExecuted.push(entry);
              }
            };
          },
          execute: () => {
            sqlExecuted.push(entry);
          }
        };
      }
    }),
    runInTransaction: (fn) => fn(fakeApp),
    logger: () => ({ warn: vi.fn(), error: vi.fn() })
  };

  class FakeRecord {
    constructor(col) {
      this._col = col;
      this._data = {};
      this.id = "";
    }
    getString(k) {
      const v = this._data[k];
      if (v === null || v === undefined) return "";
      return typeof v === "object" ? JSON.stringify(v) : String(v);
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
    get(k) {
      return this._data[k];
    }
    set(k, v) {
      this._data[k] = v;
    }
    collection() {
      return this._col;
    }
    isSuperuser() {
      return false;
    }
  }

  const ctx = {
    __hooks: "mock",
    require: () => lib,
    routerAdd: (method, routePath, fn) => {
      routes.set(`${method} ${routePath}`, fn);
    },
    onRecordEnrich: () => {},
    onRealtimeMessageSend: () => {},
    onRecordCreate: () => {},
    onRecordUpdate: () => {},
    onRecordAfterCreateSuccess: () => {},
    $app: fakeApp,
    $os: { getenv: (k) => envVars[k] ?? "" },
    $http: { send: httpSend },
    $apis: { requireAuth: () => () => {} },
    Date: dateObj,
    Record: FakeRecord,
    ApiError: FakeApiError,
    ValidationError: FakeValidationError
  };

  vm.runInNewContext(src, ctx);

  const callRoute = (method, routePath, { auth = null, body = {}, query = {}, headers = {} } = {}) => {
    const handler = routes.get(`${method} ${routePath}`);
    if (!handler) throw new Error(`Route not found: ${method} ${routePath}`);
    let statusOut = 0;
    let jsonOut = null;
    const event = {
      auth,
      requestInfo: () => ({ body, query, headers }),
      request: { header: { get: () => "" } },
      response: { header: () => ({ set: () => {} }) },
      json: (st, payload) => {
        statusOut = st;
        jsonOut = payload;
        return { status: st, payload };
      }
    };
    handler(event);
    return { status: statusOut, body: jsonOut };
  };

  return { callRoute, sqlExecuted, lib, collections, fakeApp };
}

function loadMirrorCronVm({ envVars = {}, collections = {}, httpSend = vi.fn() }) {
  const src = fs.readFileSync(path.resolve(process.cwd(), "pocketbase/pb_hooks/dgl_mirror.pb.js"), "utf8");
  const lib = loadDglLib();
  const crons = new Map();
  const sqlUpdates = [];

  const getList = (name) => {
    if (!collections[name]) collections[name] = [];
    return collections[name];
  };

  const fakeApp = {
    findRecordsByFilter: (col, filter = "", _sort = "", _limit = 500, _offset = 0, params = {}) => {
      const rows = getList(col);
      return rows.filter((r) => {
        if (filter === "rev > mirroredRev") {
          return r.getInt("rev") > r.getInt("mirroredRev");
        }
        if (filter.includes("tournament = {:tid}") && params.tid !== undefined && r.getString("tournament") !== params.tid) {
          return false;
        }
        if (filter.includes("day >= 2") && r.getInt("day") < 2) {
          return false;
        }
        if (filter.includes("slug = {:slug}") && params.slug !== undefined && r.getString("slug") !== params.slug) {
          return false;
        }
        return true;
      });
    },
    findFirstRecordByFilter: (col, filter = "", params = {}) => {
      const found = getList(col).find((r) => {
        if (filter.includes("slug = {:slug}") && params.slug !== undefined) {
          return r.getString("slug") === params.slug;
        }
        return false;
      });
      if (!found) throw new Error("sql: no rows in result set");
      return found;
    },
    db: () => ({
      newQuery: (sql) => ({
        bind: (b) => ({
          execute: () => {
            sqlUpdates.push({ sql, bound: b });
          }
        })
      })
    }),
    runInTransaction: (fn) => fn(fakeApp),
    logger: () => ({ warn: vi.fn(), error: vi.fn() })
  };

  const ctx = {
    __hooks: "mock",
    require: () => lib,
    cronAdd: (name, _expr, fn) => {
      crons.set(name, fn);
    },
    $app: fakeApp,
    $os: { getenv: (k) => envVars[k] ?? "" },
    $http: { send: httpSend }
  };

  vm.runInNewContext(src, ctx);
  return {
    runMirror: () => crons.get("dgl_mirror_rtdb")(),
    sqlUpdates,
    lib
  };
}

function createFakeRtdb(tree = {}) {
  const removed = [];
  const sets = [];
  const getAt = (p) => {
    const parts = p.split("/").filter(Boolean);
    let cur = tree;
    for (const part of parts) {
      if (!cur || typeof cur !== "object" || !Object.prototype.hasOwnProperty.call(cur, part)) {
        return null;
      }
      cur = cur[part];
    }
    return cur;
  };
  return {
    removed,
    sets,
    ref: (fullPath) => ({
      get: vi.fn(async () => ({ val: () => getAt(fullPath) })),
      remove: vi.fn(async () => {
        removed.push(fullPath);
      }),
      set: vi.fn(async (val) => {
        sets.push({ path: fullPath, val });
      })
    })
  };
}

function makeService(overrides = {}) {
  const pbAdapter = overrides.pbAdapter || {
    healthCheck: vi.fn(async () => ({ ok: true })),
    inspectFirebaseStandbyAdmin: vi.fn(async () => ({ ok: true, configuredOnVps: false })),
    purgeFirebaseStandbyAdmin: vi.fn(async () => ({ ok: true, configuredOnVps: false }))
  };
  return {
    ...syncEngineSwitchMixin,
    ...portalIndexMixin,
    engine: "pocketbase",
    mode: "firebase",
    rtdbPath: "dragon_livescore_tournament",
    tournamentSlug: "cup-live",
    failoverState: { active: false },
    authStatus: { isSystemAdmin: true },
    clientContext: { adminUnlocked: true },
    standbyState: { targetEngine: "rtdb", verified: true, inSync: true, targetChecksum: "abc", error: "" },
    stats: { rtdbEvents: 0, rtdbWrites: 0, pbHits: 0, rtdbRestHits: 0, edgeHits: 0 },
    nowServer: () => 1700000000000,
    getEffectiveEngine() {
      return this.engine;
    },
    isPocketBaseConfigured: () => true,
    isRtdbConfigured: () => true,
    getRtdbDatabaseUrl: () => "https://demo.firebasedatabase.app",
    getPocketBaseAuthSummary: () => ({ isSystemAdmin: true }),
    getOfflineQueueCount: () => 0,
    ensureFirebaseReady: () => {},
    _bumpStats: vi.fn(),
    _requireAdmin: vi.fn(),
    _loadPocketBaseAdapter: vi.fn(async () => pbAdapter),
    _pbAdapter: pbAdapter,
    ...overrides
  };
}

describe("Firebase RTDB Standby Purge & Wave 3 Safety Guardrails", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("1. Chặn tuyệt đối lệnh xóa khi engine === 'rtdb' hoặc failoverState.active === true (SAFETY_BLOCK)", async () => {
    const rtdb = createFakeRtdb({});
    const onRtdb = makeService({ engine: "rtdb", rtdb });
    await expect(
      onRtdb.purgeFirebaseRtdbData({ mode: "inactive_only", confirmToken: "XOA FIREBASE" })
    ).rejects.toMatchObject({ standardCode: ERROR_CODES.SAFETY_BLOCK });
    expect(onRtdb._pbAdapter.purgeFirebaseStandbyAdmin).not.toHaveBeenCalled();
    expect(rtdb.removed).toHaveLength(0);

    const onFailover = makeService({
      engine: "pocketbase",
      failoverState: { active: true },
      rtdb
    });
    await expect(
      onFailover.purgeFirebaseRtdbData({ mode: "all", confirmToken: "XOA FIREBASE" })
    ).rejects.toMatchObject({ standardCode: ERROR_CODES.SAFETY_BLOCK });
    expect(onFailover._pbAdapter.purgeFirebaseStandbyAdmin).not.toHaveBeenCalled();
    expect(rtdb.removed).toHaveLength(0);
  });

  it("2. Chặn Caddie / Tournament PIN Admin (PERMISSION_DENIED) và mã xác nhận/chế độ sai (VALIDATION)", async () => {
    // Client SDK checks
    const caddieSvc = makeService({
      authStatus: { isSystemAdmin: false },
      getPocketBaseAuthSummary: () => ({ isSystemAdmin: false })
    });
    await expect(
      caddieSvc.purgeFirebaseRtdbData({ mode: "inactive_only", confirmToken: "XOA FIREBASE" })
    ).rejects.toMatchObject({ standardCode: ERROR_CODES.PERMISSION_DENIED });
    await expect(caddieSvc.inspectFirebaseRtdbData()).rejects.toMatchObject({
      standardCode: ERROR_CODES.PERMISSION_DENIED
    });

    const svc = makeService();
    await expect(
      svc.purgeFirebaseRtdbData({ mode: "inactive_only", confirmToken: "xoa sai" })
    ).rejects.toMatchObject({ standardCode: ERROR_CODES.VALIDATION });
    await expect(
      svc.purgeFirebaseRtdbData({ mode: "hard_wipe", confirmToken: "XOA FIREBASE" })
    ).rejects.toMatchObject({ standardCode: ERROR_CODES.VALIDATION });

    // Server PocketBase hook checks
    const { callRoute } = loadPublicRoutesVm({
      envVars: { RTDB_URL: "https://demo.firebasedatabase.app", RTDB_SECRET: "sec_123" }
    });
    const pinAdminAuth = makeFakeRecord("cad_admin", { slug: "cup-live", role: "admin" }, "caddies");
    const sysAdminAuth = makeFakeRecord("adm_1", { email: "owner@dragon.vn" }, "admins");

    expect(() =>
      callRoute("GET", "/api/dgl/admin/firebase-inspect", { auth: pinAdminAuth })
    ).toThrow(expect.objectContaining({ status: 403 }));
    expect(() =>
      callRoute("POST", "/api/dgl/admin/firebase-purge", {
        auth: pinAdminAuth,
        body: { mode: "all", confirmToken: "XOA FIREBASE" }
      })
    ).toThrow(expect.objectContaining({ status: 403 }));
    expect(() =>
      callRoute("POST", "/api/dgl/admin/firebase-purge", {
        auth: sysAdminAuth,
        body: { mode: "inactive_only", confirmToken: "WRONG" }
      })
    ).toThrow(expect.objectContaining({ status: 400 }));
    expect(() =>
      callRoute("POST", "/api/dgl/admin/firebase-purge", {
        auth: sysAdminAuth,
        body: { mode: "nuke", confirmToken: "XOA FIREBASE" }
      })
    ).toThrow(expect.objectContaining({ status: 400 }));

    // Missing RTDB_SECRET on VPS returns configuredOnVps: false cleanly
    const unconfigured = loadPublicRoutesVm({ envVars: {} });
    const unconfRes = unconfigured.callRoute("POST", "/api/dgl/admin/firebase-purge", {
      auth: sysAdminAuth,
      body: { mode: "all", confirmToken: "  xoa firebase  " }
    });
    expect(unconfRes.status).toBe(200);
    expect(unconfRes.body.configuredOnVps).toBe(false);
    expect(unconfRes.body.keptBranches).toEqual(["system_admins"]);
  });

  it("3. Chặn xóa khi offlineQueue > 0 (SAFETY_BLOCK) hoặc PocketBase VPS health check lỗi (ENGINE_UNAVAILABLE)", async () => {
    const rtdb = createFakeRtdb({});
    const queuedSvc = makeService({ getOfflineQueueCount: () => 2, rtdb });
    await expect(
      queuedSvc.purgeFirebaseRtdbData({ mode: "inactive_only", confirmToken: "XOA FIREBASE" })
    ).rejects.toMatchObject({ standardCode: ERROR_CODES.SAFETY_BLOCK });
    expect(queuedSvc._pbAdapter.healthCheck).not.toHaveBeenCalled();

    const unconfiguredPbSvc = makeService({ isPocketBaseConfigured: () => false, rtdb });
    await expect(
      unconfiguredPbSvc.purgeFirebaseRtdbData({ mode: "all", confirmToken: "XOA FIREBASE" })
    ).rejects.toMatchObject({ standardCode: ERROR_CODES.ENGINE_UNAVAILABLE });

    const offlinePbSvc = makeService({
      rtdb,
      pbAdapter: {
        healthCheck: vi.fn(async () => {
          throw new Error("ECONNREFUSED");
        }),
        purgeFirebaseStandbyAdmin: vi.fn()
      }
    });
    await expect(
      offlinePbSvc.purgeFirebaseRtdbData({ mode: "all", confirmToken: "XOA FIREBASE" })
    ).rejects.toMatchObject({ standardCode: ERROR_CODES.ENGINE_UNAVAILABLE });
    expect(offlinePbSvc._pbAdapter.purgeFirebaseStandbyAdmin).not.toHaveBeenCalled();
    expect(rtdb.removed).toHaveLength(0);

    // Fallback fetchPortalIndex ping returning ok: false
    const badPingSvc = makeService({
      rtdb,
      pbAdapter: {
        fetchPortalIndex: vi.fn(async () => ({ ok: false })),
        purgeFirebaseStandbyAdmin: vi.fn()
      }
    });
    await expect(
      badPingSvc.purgeFirebaseRtdbData({ mode: "all", confirmToken: "XOA FIREBASE" })
    ).rejects.toMatchObject({ standardCode: ERROR_CODES.ENGINE_UNAVAILABLE });
  });

  it("4. Chế độ inactive_only: VPS hook xóa đúng 9 nhánh (giữ LIVE/PROVISIONAL) & client fallback xóa presence theo từng $sessionId", async () => {
    const branches = [
      "tournaments",
      "private_matches",
      "private_pins",
      "pin_claims",
      "control",
      "tournament_backups",
      "presence",
      "caddie_sessions",
      "audit_logs"
    ];
    const allSlugs = ["cup-live", "cup-prov", "cup-paused", "cup-draft", "cup-official", "cup-archived", "cup-orphan"];
    const shallowMap = {};
    for (const s of allSlugs) shallowMap[s] = true;

    let capturedPatch = null;
    const httpSend = vi.fn((req) => {
      if (req.method === "GET") {
        if (req.url.includes("dragon_livescore_tournament.json?")) {
          return { statusCode: 200, json: { system_admins: true, tournaments: true, audit_logs: true, system_config: true } };
        }
        return { statusCode: 200, json: { ...shallowMap } };
      }
      if (req.method === "PATCH") {
        capturedPatch = JSON.parse(req.body);
        return { statusCode: 200, json: {} };
      }
      return { statusCode: 404, json: {} };
    });

    const collections = {
      tournaments: [
        makeFakeRecord("t1", { slug: "cup-live", settings: { resultStatus: "LIVE" }, meta: { name: "Live Cup" }, isPublicOnPortal: true, updatedAt: 100 }),
        makeFakeRecord("t2", { slug: "cup-prov", settings: { resultStatus: "PROVISIONAL" }, meta: { name: "Prov Cup" }, isPublicOnPortal: true, updatedAt: 100 }),
        makeFakeRecord("t3", { slug: "cup-paused", settings: { resultStatus: "LIVE", resultStatusUpdatedAt: 100 }, meta: { rtdbPurgedAt: 5000 }, updatedAt: 100 }),
        makeFakeRecord("t4", { slug: "cup-draft", settings: { resultStatus: "DRAFT" }, updatedAt: 100 }),
        makeFakeRecord("t5", { slug: "cup-official", settings: { resultStatus: "OFFICIAL" }, updatedAt: 100 }),
        makeFakeRecord("t6", { slug: "cup-archived", settings: { resultStatus: "ARCHIVED" }, updatedAt: 100 })
      ]
    };

    const { callRoute } = loadPublicRoutesVm({
      envVars: { RTDB_URL: "https://demo.firebasedatabase.app", RTDB_SECRET: "sec_123" },
      collections,
      httpSend
    });
    const sysAdminAuth = makeFakeRecord("adm_1", { email: "owner@dragon.vn" }, "admins");

    const inspectRes = callRoute("GET", "/api/dgl/admin/firebase-inspect", { auth: sysAdminAuth });
    expect(inspectRes.status).toBe(200);
    expect(inspectRes.body.activeLiveSlugs.sort()).toEqual(["cup-live", "cup-prov"]);
    expect(inspectRes.body.pausedLiveSlugs).toEqual(["cup-paused"]);
    expect(inspectRes.body.inactiveOrOrphanSlugs.sort()).toEqual([
      "cup-archived",
      "cup-draft",
      "cup-official",
      "cup-orphan",
      "cup-paused"
    ]);
    expect(inspectRes.body.protectedBranches).toEqual(["system_admins"]);

    const purgeRes = callRoute("POST", "/api/dgl/admin/firebase-purge", {
      auth: sysAdminAuth,
      body: { mode: "inactive_only", confirmToken: "XOA FIREBASE" }
    });
    expect(purgeRes.status).toBe(200);
    expect(purgeRes.body.keptSlugs.sort()).toEqual(["cup-live", "cup-prov"]);
    expect(purgeRes.body.purgedSlugs.sort()).toEqual([
      "cup-archived",
      "cup-draft",
      "cup-official",
      "cup-orphan",
      "cup-paused"
    ]);

    for (const br of branches) {
      expect(capturedPatch[`${br}/cup-live`]).toBeUndefined();
      expect(capturedPatch[`${br}/cup-prov`]).toBeUndefined();
      for (const s of ["cup-paused", "cup-draft", "cup-official", "cup-archived", "cup-orphan"]) {
        expect(capturedPatch[`${br}/${s}`]).toBeNull();
      }
    }
    expect(capturedPatch.system_admins).toBeUndefined();
    const keptIdx = capturedPatch["system_config/tournaments_index"];
    expect(keptIdx.items.map((it) => it.slug).sort()).toEqual(["cup-live", "cup-prov"]);

    // Client SDK fallback (configuredOnVps: false) complies with Wave 3 presence/$slug/$sessionId rules
    const presenceOff = defineForbiddenProps({ s1: { uid: "u1" }, s2: { uid: "u2" } }, { __proto__: { uid: "bad" } });
    const rtdb = createFakeRtdb({
      dragon_livescore_tournament: {
        tournaments: {
          "cup-live": { settings: {} },
          "cup-official": { settings: {} },
          "cup-orphan": { settings: {} }
        },
        presence: {
          "cup-official": presenceOff,
          "cup-orphan": { s9: { uid: "u9" } }
        }
      }
    });
    const fallbackSvc = makeService({
      tournamentSlug: "cup-live",
      rtdb,
      _readPocketBaseIndex: vi.fn(async () => ({
        ok: true,
        list: [
          { slug: "cup-live", status: "LIVE", isPublicOnPortal: true },
          { slug: "cup-official", status: "OFFICIAL", isPublicOnPortal: true }
        ]
      }))
    });

    const fbRes = await fallbackSvc.purgeFirebaseRtdbData({
      mode: "inactive_only",
      confirmToken: "XOA FIREBASE"
    });
    expect(fbRes.source).toBe("client_sdk");
    expect(fbRes.purgedSlugs.sort()).toEqual(["cup-official", "cup-orphan"]);
    expect(fbRes.keptSlugs).toEqual(["cup-live"]);
    expect(fbRes.skippedServerOnlyBranches).toEqual(["audit_logs", "caddie_sessions"]);
    expect(fbRes.keptBranches).toEqual(["system_admins"]);
    expect(rtdb.removed).toContain("dragon_livescore_tournament/presence/cup-official/s1");
    expect(rtdb.removed).toContain("dragon_livescore_tournament/presence/cup-official/s2");
    expect(rtdb.removed).not.toContain("dragon_livescore_tournament/presence/cup-official");
    expect(rtdb.removed).not.toContain("dragon_livescore_tournament/presence/cup-official/__proto__");
    expect(rtdb.removed.some((p) => p.includes("/cup-live"))).toBe(false);
    // Current tournament is LIVE & kept, so standbyState.error stays empty
    expect(fallbackSvc.standbyState.error).toBe("");
    // Index updated to LIVE only
    expect(rtdb.sets[0].val.items.map((it) => it.slug)).toEqual(["cup-live"]);

    // Client SDK fallback aborts if PB index cannot be read during inactive_only
    const safeFailSvc = makeService({
      rtdb,
      _readPocketBaseIndex: vi.fn(async () => ({ ok: false, list: [] }))
    });
    await expect(
      safeFailSvc.purgeFirebaseRtdbData({ mode: "inactive_only", confirmToken: "XOA FIREBASE" })
    ).rejects.toMatchObject({ standardCode: ERROR_CODES.ENGINE_UNAVAILABLE });
  });

  it("5. Chế độ all xóa sạch 10 nhánh, giữ system_admins, đặt rtdbPurgedAt + mirroredRev=0, STANDBY_PURGED và cooldown 5s (429)", async () => {
    let currentTime = 1700000010000;
    const fakeDate = Object.assign(function (...args) {
      return new Date(...args);
    }, { now: () => currentTime });
    let capturedPatch = null;
    const httpSend = vi.fn((req) => {
      if (req.method === "PATCH") {
        capturedPatch = JSON.parse(req.body);
        return { statusCode: 200, json: {} };
      }
      return { statusCode: 500, json: {} };
    });

    const collections = {
      tournaments: [
        makeFakeRecord("t1", { slug: "cup-live", settings: { resultStatus: "LIVE" }, meta: { name: "Live" }, mirroredRev: 4 }),
        makeFakeRecord("t2", { slug: "cup-prov", settings: { resultStatus: "PROVISIONAL" }, meta: { name: "Prov" }, mirroredRev: 2 }),
        makeFakeRecord("t3", { slug: "cup-off", settings: { resultStatus: "OFFICIAL" }, meta: { name: "Off" }, mirroredRev: 3 })
      ]
    };
    const appStore = new Map();
    const { callRoute, sqlExecuted } = loadPublicRoutesVm({
      envVars: { RTDB_URL: "https://demo.firebasedatabase.app", RTDB_SECRET: "sec_123" },
      appStore,
      collections,
      httpSend,
      dateObj: fakeDate
    });
    const sysAdminAuth = makeFakeRecord("adm_1", { email: "owner@dragon.vn" }, "admins");

    const res = callRoute("POST", "/api/dgl/admin/firebase-purge", {
      auth: sysAdminAuth,
      body: { mode: "all", confirmToken: "XOA FIREBASE" }
    });
    expect(res.status).toBe(200);
    expect(res.body.clearedBranches).toHaveLength(10);
    expect(res.body.keptBranches).toEqual(["system_admins"]);
    expect(Object.keys(capturedPatch).sort()).toEqual([
      "audit_logs",
      "caddie_sessions",
      "control",
      "pin_claims",
      "presence",
      "private_matches",
      "private_pins",
      "system_config/tournaments_index",
      "tournament_backups",
      "tournaments"
    ]);
    for (const v of Object.values(capturedPatch)) expect(v).toBeNull();
    expect(capturedPatch.system_admins).toBeUndefined();

    expect(sqlExecuted.map((q) => q.sql)).toEqual([
      "UPDATE tournaments SET mirroredRev = 0",
      "UPDATE flights SET mirroredRev = 0",
      "UPDATE matches SET mirroredRev = 0"
    ]);

    const tLiveMeta = JSON.parse(collections.tournaments[0].getString("meta"));
    const tProvMeta = JSON.parse(collections.tournaments[1].getString("meta"));
    const tOffMeta = JSON.parse(collections.tournaments[2].getString("meta"));
    expect(tLiveMeta.rtdbPurgedAt).toBe(1700000010000);
    expect(tLiveMeta.name).toBe("Live");
    expect(tProvMeta.rtdbPurgedAt).toBe(1700000010000);
    expect(tOffMeta.rtdbPurgedAt).toBeUndefined();
    expect(collections.tournaments[0].getInt("mirroredRev")).toBe(0);

    // Immediate retry within 5s -> 429 RATE_LIMITED (maps to non-retryable CONFLICT, NOT OFFLINE)
    currentTime = 1700000012000;
    let err429 = null;
    try {
      callRoute("POST", "/api/dgl/admin/firebase-purge", {
        auth: sysAdminAuth,
        body: { mode: "all", confirmToken: "XOA FIREBASE" }
      });
    } catch (err) {
      err429 = err;
    }
    expect(err429).not.toBeNull();
    expect(err429.status).toBe(429);
    const mapped429 = mapPocketBaseError({
      status: 429,
      data: { message: err429.message, data: { code: { code: "RATE_LIMITED", message: err429.message } } }
    });
    expect(mapped429.standardCode).toBe(ERROR_CODES.CONFLICT);
    expect(mapped429.retryable).toBe(false);

    // After 5s cooldown expires -> allowed again
    currentTime = 1700000015001;
    const resAfter = callRoute("POST", "/api/dgl/admin/firebase-purge", {
      auth: sysAdminAuth,
      body: { mode: "all", confirmToken: "XOA FIREBASE" }
    });
    expect(resAfter.status).toBe(200);

    // Client wrapper updates standbyState.error = "STANDBY_PURGED"
    const svc = makeService({
      pbAdapter: {
        healthCheck: vi.fn(async () => ({ ok: true })),
        purgeFirebaseStandbyAdmin: vi.fn(async () => ({ ok: true, configuredOnVps: true, mode: "all" }))
      }
    });
    const out = await svc.purgeFirebaseRtdbData({ mode: "all", confirmToken: "XOA FIREBASE" });
    expect(out.source).toBe("vps");
    expect(svc.standbyState.error).toBe("STANDBY_PURGED");
    expect(svc.standbyState.inSync).toBe(false);
    expect(svc.standbyState.verified).toBe(false);
    expect(svc.standbyState.targetChecksum).toBe("");
  });

  it("6. Wave 3 bảo vệ meta.rtdbPurgedAt & resultStatusUpdatedAt khỏi Tournament PIN Admin; System Admin gỡ pause & kích hoạt Full Bootstrap Mirror", async () => {
    const lib = loadDglLib();
    const adminPinHash = lib.computePinHash("cup-mp", "999");
    const caddiePinHash = lib.computePinHash("cup-mp", "123");

    const collections = {
      tournaments: [
        makeFakeRecord("t_mp", {
          slug: "cup-mp",
          schemaVersion: 6,
          storageLayout: "sharded_v2",
          settings: {
            name: "Match Cup",
            formatType: "match_up_cap",
            multiDayMatchPlay: true,
            showDay2Public: false,
            resultStatus: "LIVE",
            resultStatusUpdatedAt: 1000
          },
          meta: { name: "Match Cup", rtdbPurgedAt: 5000 },
          rev: 2,
          mirroredRev: 0,
          updatedAt: 5000
        }),
        makeFakeRecord("t_peoria", {
          slug: "cup-peo",
          schemaVersion: 6,
          storageLayout: "sharded_v2",
          settings: {
            name: "Peoria Cup",
            formatType: "stroke_peoria",
            resultStatus: "LIVE",
            peoriaConfig: { revealPublic: false, hiddenHolesByCombo: { AB: [1, 2, 3, 4, 5, 6] } }
          },
          meta: { name: "Peoria Cup" },
          rev: 1,
          mirroredRev: 0,
          updatedAt: 6000
        })
      ],
      flights: [
        makeFakeRecord("fl_p1", {
          tournament: "t_peoria",
          slug: "cup-peo",
          flight_id: "fl_01",
          players: [{ id: "p1", name: "Nguyen Van A" }],
          scores: { p1: { "1": 4, "2": 5 } },
          rev: 1,
          mirroredRev: 0,
          updatedAt: 6000
        }, "flights")
      ],
      matches: [
        makeFakeRecord("m_d1", {
          tournament: "t_mp",
          slug: "cup-mp",
          match_id: "m_01",
          day: 1,
          teamAPlayers: [{ name: "A1" }],
          teamBPlayers: [{ name: "B1" }],
          holes: { "1": { winner: "TIGER" } },
          rev: 1,
          mirroredRev: 0,
          updatedAt: 5000
        }, "matches"),
        makeFakeRecord("m_d2", {
          tournament: "t_mp",
          slug: "cup-mp",
          match_id: "m_02",
          day: 2,
          teamAPlayers: [{ name: "Secret A2" }],
          teamBPlayers: [{ name: "Secret B2" }],
          holes: { "1": { winner: "LION" } },
          startingUp: 2,
          rev: 1,
          mirroredRev: 0,
          updatedAt: 5000
        }, "matches")
      ],
      pin_claims: [
        makeFakeRecord("pc_1", { slug: "cup-mp", pin_hash: adminPinHash, role: "admin", entityType: "tournament", entityId: "admin" }, "pin_claims"),
        makeFakeRecord("pc_2", { slug: "cup-mp", pin_hash: caddiePinHash, role: "caddie", entityType: "match", entityId: "m_01" }, "pin_claims")
      ],
      private_pins: [
        makeFakeRecord("pp_1", { slug: "cup-mp", data: { adminPin: "999", matchPins: { m_01: "123" } } }, "private_pins")
      ]
    };

    const { callRoute } = loadPublicRoutesVm({
      envVars: { RTDB_URL: "https://demo.firebasedatabase.app", RTDB_SECRET: "sec_123" },
      collections
    });

    // Tournament PIN Admin attempts to wipe rtdbPurgedAt & spoof resultStatusUpdatedAt
    const pinAdminAuth = makeFakeRecord("cad_1", { slug: "cup-mp", pin_hash: adminPinHash }, "caddies");
    const pinRes = callRoute("POST", "/api/dgl/admin/sync-tournament", {
      auth: pinAdminAuth,
      body: {
        slug: "cup-mp",
        clearRtdbPurgePause: true,
        meta: { name: "Edited By PIN Admin", rtdbPurgedAt: 0 },
        settings: {
          name: "Match Cup",
          formatType: "match_up_cap",
          multiDayMatchPlay: true,
          showDay2Public: false,
          resultStatus: "LIVE",
          resultStatusUpdatedAt: 9999999999
        }
      }
    });
    expect(pinRes.status).toBe(200);
    const metaAfterPin = JSON.parse(collections.tournaments[0].getString("meta"));
    const settingsAfterPin = JSON.parse(collections.tournaments[0].getString("settings"));
    expect(metaAfterPin.rtdbPurgedAt).toBe(5000);
    expect(metaAfterPin.name).toBe("Edited By PIN Admin");
    expect(settingsAfterPin.resultStatusUpdatedAt).toBe(1000);
    expect(lib.isTournamentMirrorPaused(collections.tournaments[0], settingsAfterPin)).toBe(true);

    // Cron runs while cup-mp is paused -> ONLY mirrors cup-peo (with Peoria redaction), NOT cup-mp
    const patches = [];
    const mirror1 = loadMirrorCronVm({
      envVars: { RTDB_URL: "https://demo.firebasedatabase.app", RTDB_SECRET: "sec_123" },
      collections,
      httpSend: vi.fn((req) => {
        patches.push(JSON.parse(req.body));
        return { statusCode: 200, json: {} };
      })
    });
    mirror1.runMirror();
    const peoPatch = patches.find((p) => p["tournaments/cup-peo/settings"]);
    expect(peoPatch).toBeDefined();
    expect(peoPatch["tournaments/cup-peo/settings"].peoriaConfig.hiddenHolesByCombo).toEqual({});
    expect(peoPatch["tournaments/cup-peo/settings"].peoriaHiddenByPrivacy).toBe(true);
    expect(peoPatch["tournaments/cup-peo/flights/fl_01"].scores).toEqual({});
    expect(patches.some((p) => p["tournaments/cup-mp/settings"])).toBe(false);

    // System Admin clears pause via clearRtdbPurgePause: true
    const sysAdminAuth = makeFakeRecord("adm_1", { email: "owner@dragon.vn" }, "admins");
    callRoute("POST", "/api/dgl/admin/sync-tournament", {
      auth: sysAdminAuth,
      body: {
        slug: "cup-mp",
        clearRtdbPurgePause: true,
        meta: { name: "Match Cup" },
        settings: {
          name: "Match Cup",
          formatType: "match_up_cap",
          multiDayMatchPlay: true,
          showDay2Public: false,
          resultStatus: "LIVE",
          resultStatusUpdatedAt: 9000
        }
      }
    });
    const metaAfterSys = JSON.parse(collections.tournaments[0].getString("meta"));
    expect(metaAfterSys.rtdbPurgedAt).toBeUndefined();
    expect(collections.tournaments[0].getInt("mirroredRev")).toBe(0);

    // Cron now runs Full Bootstrap for cup-mp (respecting Match Play Day 2+ privacy)
    const patches2 = [];
    const mirror2 = loadMirrorCronVm({
      envVars: { RTDB_URL: "https://demo.firebasedatabase.app", RTDB_SECRET: "sec_123" },
      collections,
      httpSend: vi.fn((req) => {
        patches2.push(JSON.parse(req.body));
        return { statusCode: 200, json: {} };
      })
    });
    mirror2.runMirror();
    const mpPatch = patches2.find((p) => p["tournaments/cup-mp/settings"]);
    expect(mpPatch).toBeDefined();
    expect(mpPatch["tournaments/cup-mp/matches/m_01"].teamAPlayers).toEqual([{ name: "A1" }]);
    expect(mpPatch["tournaments/cup-mp/matches/m_02"].hiddenByPrivacy).toBe(true);
    expect(mpPatch["tournaments/cup-mp/matches/m_02"].teamAPlayers).toEqual([]);
    expect(mpPatch["tournaments/cup-mp/matches/m_02"].holes).toEqual({});
    expect(mpPatch["private_matches/cup-mp/m_02"].teamAPlayers).toEqual([{ name: "Secret A2" }]);
    expect(mpPatch[`pin_claims/cup-mp`][adminPinHash].role).toBe("admin");
    expect(mpPatch[`pin_claims/cup-mp`][caddiePinHash].role).toBe("caddie");
    expect(mpPatch["private_pins/cup-mp"].adminPin).toBe("999");

    // Also verify System Admin transitioning status OFFICIAL -> LIVE clears rtdbPurgedAt & resets mirroredRev = 0
    collections.tournaments.push(
      makeFakeRecord("t_trans", {
        slug: "cup-trans",
        settings: { name: "Trans Cup", formatType: "stroke_net", resultStatus: "OFFICIAL" },
        meta: { name: "Trans Cup", rtdbPurgedAt: 4000 },
        rev: 3,
        mirroredRev: 3,
        updatedAt: 4000
      })
    );
    callRoute("POST", "/api/dgl/admin/sync-tournament", {
      auth: sysAdminAuth,
      body: {
        slug: "cup-trans",
        meta: { name: "Trans Cup" },
        settings: { name: "Trans Cup", formatType: "stroke_net", resultStatus: "LIVE" }
      }
    });
    const transRec = collections.tournaments.find((t) => t.id === "t_trans");
    expect(JSON.parse(transRec.getString("meta")).rtdbPurgedAt).toBeUndefined();
    expect(transRec.getInt("mirroredRev")).toBe(0);

    // Client syncToStandbyDatabase forwards clearRtdbPurgePause: true
    const rtdb = createFakeRtdb({
      dragon_livescore_tournament: {
        system_config: { tournaments_index: { initialized: true, items: [{ slug: "old", status: "OFFICIAL" }] } }
      }
    });
    const writePbSpy = vi.fn(async () => ({}));
    const syncSvc = makeService({
      tournamentSlug: "cup-mp",
      rtdb,
      _writeFullShardedTournamentRemote: vi.fn(async () => {}),
      _writeFullTournamentToPocketBase: writePbSpy,
      _readEngineSnapshotRaw: vi.fn(async () => ({ supported: false, data: null })),
      normalizeTournament: (d) => d
    });
    await syncSvc.syncToStandbyDatabase({
      isPublicOnPortal: true,
      settings: { name: "Match Cup", formatType: "match_up_cap", resultStatus: "LIVE" },
      flights: [],
      matches: []
    });
    expect(writePbSpy).toHaveBeenCalledWith(
      "cup-mp",
      expect.any(Object),
      expect.objectContaining({ includeEntities: false, includePins: false, clearRtdbPurgePause: true })
    );
    expect(rtdb.sets[0].val.items.map((it) => it.slug)).toEqual(["cup-mp"]);
  });

  it("7. Chống Prototype Pollution (__proto__, constructor, prototype) trong mirror, firebase-inspect, firebase-purge và sync-tournament", () => {
    const evilScores = defineForbiddenProps({ p1: defineForbiddenProps({ "1": 4 }, { __proto__: 9, constructor: 9, prototype: 9 }) }, {
      __proto__: { "1": 9 },
      constructor: { "1": 9 },
      prototype: { "1": 9 }
    });
    const evilVault = defineForbiddenProps({ adminPin: "999" }, {
      __proto__: "bad",
      constructor: "bad",
      prototype: "bad"
    });
    const collections = {
      tournaments: [
        makeFakeRecord("t_ok", { slug: "cup-safe", settings: { resultStatus: "LIVE" }, rev: 2, mirroredRev: 0, updatedAt: 100 }),
        makeFakeRecord("t_bad", { slug: "__proto__", settings: { resultStatus: "LIVE" }, rev: 2, mirroredRev: 0, updatedAt: 100 })
      ],
      flights: [
        makeFakeRecord("fl_ok", { tournament: "t_ok", slug: "cup-safe", flight_id: "fl_01", scores: evilScores, rev: 1, mirroredRev: 0 }, "flights"),
        makeFakeRecord("fl_bad", { tournament: "t_ok", slug: "cup-safe", flight_id: "constructor", scores: {}, rev: 1, mirroredRev: 0 }, "flights")
      ],
      pin_claims: [
        makeFakeRecord("pc_bad", { slug: "cup-safe", pin_hash: "__proto__", role: "admin" }, "pin_claims")
      ],
      private_pins: [
        makeFakeRecord("pp_ok", { slug: "cup-safe", data: evilVault }, "private_pins")
      ]
    };

    const patches = [];
    const mirror = loadMirrorCronVm({
      envVars: { RTDB_URL: "https://demo.firebasedatabase.app", RTDB_SECRET: "sec_123" },
      collections,
      httpSend: vi.fn((req) => {
        patches.push(req.body);
        return { statusCode: 200, json: {} };
      })
    });
    mirror.runMirror();
    expect(({}).polluted).toBeUndefined();
    const rawMirror = patches.join(" ");
    expect(rawMirror).not.toContain('"__proto__"');
    expect(rawMirror).not.toContain('"constructor"');
    expect(rawMirror).not.toContain('"prototype"');

    // firebase-inspect & firebase-purge ignore forbidden keys
    const rootShallowEvil = defineForbiddenProps({ tournaments: true, system_admins: true }, {
      __proto__: true,
      constructor: true,
      prototype: true
    });
    const shallowEvil = defineForbiddenProps({ "cup-old": true }, {
      __proto__: true,
      constructor: true,
      prototype: true
    });
    let purgePatchBody = "";
    const { callRoute } = loadPublicRoutesVm({
      envVars: { RTDB_URL: "https://demo.firebasedatabase.app", RTDB_SECRET: "sec_123" },
      collections,
      httpSend: vi.fn((req) => {
        if (req.method === "GET") {
          if (req.url.includes("dragon_livescore_tournament.json?")) {
            return { statusCode: 200, json: rootShallowEvil };
          }
          return { statusCode: 200, json: shallowEvil };
        }
        purgePatchBody = req.body;
        return { statusCode: 200, json: {} };
      })
    });
    const sysAdminAuth = makeFakeRecord("adm_1", { email: "owner@dragon.vn" }, "admins");
    const insp = callRoute("GET", "/api/dgl/admin/firebase-inspect", { auth: sysAdminAuth });
    expect(insp.body.inactiveOrOrphanSlugs).toEqual(["cup-old"]);
    expect(insp.body.activeBranches).toEqual(["tournaments"]);
    expect(insp.body.activeBranches).not.toContain("__proto__");
    expect(insp.body.activeBranches).not.toContain("constructor");
    expect(insp.body.activeBranches).not.toContain("prototype");

    const prg = callRoute("POST", "/api/dgl/admin/firebase-purge", {
      auth: sysAdminAuth,
      body: { mode: "inactive_only", confirmToken: "XOA FIREBASE" }
    });
    expect(prg.body.purgedSlugs).toEqual(["cup-old"]);
    expect(purgePatchBody).not.toContain("__proto__");
    expect(purgePatchBody).not.toContain("constructor");
    expect(purgePatchBody).not.toContain("prototype");

    // sync-tournament strips forbidden keys from body.meta and preserves rtdbPurgedAt
    collections.tournaments[0].set("meta", { name: "Orig", rtdbPurgedAt: 7777 });
    const metaEvil = defineForbiddenProps({ name: "Safe" }, {
      __proto__: { polluted: true },
      constructor: "x",
      prototype: "y",
      rtdbPurgedAt: 0
    });
    callRoute("POST", "/api/dgl/admin/sync-tournament", {
      auth: sysAdminAuth,
      body: { slug: "cup-safe", meta: metaEvil, settings: { resultStatus: "LIVE" } }
    });
    const savedMeta = JSON.parse(collections.tournaments[0].getString("meta"));
    expect(savedMeta.rtdbPurgedAt).toBe(7777);
    expect(savedMeta.name).toBe("Safe");
    expect(Object.prototype.hasOwnProperty.call(savedMeta, "__proto__")).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(savedMeta, "constructor")).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(savedMeta, "prototype")).toBe(false);
    expect(({}).polluted).toBeUndefined();
  });

  it("8. _pickBestIndexReadResult & loadTournamentsIndex: RTDB trống hoặc LIVE-only (sAt > pAt) KHÔNG bao giờ ghi đè danh mục PocketBase", async () => {
    const svc = makeService();
    const pbFull = {
      ok: true,
      exists: true,
      list: [
        { slug: "cup-live", status: "LIVE", updatedAt: 1000 },
        { slug: "cup-official", status: "OFFICIAL", updatedAt: 900 }
      ],
      updatedAt: 1000
    };
    const rtdbEmptyNewer = { ok: true, exists: true, list: [], updatedAt: 999999 };
    const pickedEmpty = svc._pickBestIndexReadResult(pbFull, rtdbEmptyNewer, {
      mergeWhenBothHaveData: false,
      primaryAuthoritative: true
    });
    expect(pickedEmpty.list.map((it) => it.slug)).toEqual(["cup-live", "cup-official"]);

    const pickedEmptyMerge = svc._pickBestIndexReadResult(pbFull, rtdbEmptyNewer, {
      mergeWhenBothHaveData: true,
      primaryAuthoritative: true
    });
    expect(pickedEmptyMerge.list.map((it) => it.slug)).toEqual(["cup-live", "cup-official"]);

    const rtdbPartialNewer = {
      ok: true,
      exists: true,
      list: [{ slug: "cup-live", status: "LIVE", updatedAt: 999999 }],
      updatedAt: 999999
    };
    const pickedPartial = svc._pickBestIndexReadResult(pbFull, rtdbPartialNewer, {
      mergeWhenBothHaveData: false,
      primaryAuthoritative: true
    });
    expect(pickedPartial.list.map((it) => it.slug)).toEqual(["cup-live", "cup-official"]);

    const rtdbConflictAndExtra = {
      ok: true,
      exists: true,
      list: [
        { slug: "cup-official", status: "LIVE", updatedAt: 999999 },
        { slug: "cup-rtdb-only", status: "LIVE", updatedAt: 500 }
      ],
      updatedAt: 999999
    };
    const pickedAuthMerge = svc._pickBestIndexReadResult(pbFull, rtdbConflictAndExtra, {
      mergeWhenBothHaveData: true,
      primaryAuthoritative: true
    });
    expect(pickedAuthMerge.list.map((it) => it.slug)).toEqual(["cup-live", "cup-official", "cup-rtdb-only"]);
    expect(pickedAuthMerge.list.find((it) => it.slug === "cup-official").status).toBe("OFFICIAL");

    // End-to-end loadTournamentsIndex with forceServer=true & empty RTDB newer
    const loadSvc = makeService({
      _edgeApiSupported: false,
      _readPocketBaseIndex: vi.fn(async () => pbFull),
      _readRtdbIndexNode: vi.fn(async () => rtdbEmptyNewer)
    });
    vi.stubGlobal("localStorage", {
      getItem: () => null,
      setItem: () => {}
    });
    const list = await loadSvc.loadTournamentsIndex({ forceServer: true });
    expect(list.map((it) => it.slug)).toEqual(["cup-live", "cup-official"]);
  });

  it("9. saveTournamentsIndex() trên PocketBase chỉ ghi giải LIVE/PROVISIONAL/ACTIVE lên RTDB (hoặc remove khi rỗng), còn trên rtdb giữ nguyên ghi đủ", async () => {
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
    const mixedList = [
      { slug: "cup-live", status: "LIVE", isPublicOnPortal: true, updatedAt: 500 },
      { slug: "cup-prov", status: "PROVISIONAL", isPublicOnPortal: true, updatedAt: 400 },
      { slug: "cup-active", status: "active", isPublicOnPortal: true, updatedAt: 300 },
      { slug: "cup-live-unlisted", status: "LIVE", isPublicOnPortal: false, updatedAt: 250 },
      { slug: "cup-draft", status: "DRAFT", isPublicOnPortal: true, updatedAt: 200 },
      { slug: "cup-official", status: "OFFICIAL", isPublicOnPortal: true, updatedAt: 150 },
      { slug: "cup-archived", status: "ARCHIVED", isPublicOnPortal: true, updatedAt: 100 }
    ];

    const rtdbPb = createFakeRtdb({});
    const pbSvc = makeService({ engine: "pocketbase", rtdb: rtdbPb });
    await pbSvc.saveTournamentsIndex(mixedList);
    expect(rtdbPb.sets).toHaveLength(1);
    expect(rtdbPb.sets[0].val.items.map((it) => it.slug).sort()).toEqual([
      "cup-active",
      "cup-live",
      "cup-prov"
    ]);

    // Only inactive tournaments -> remove() instead of writing empty array
    const rtdbEmpty = createFakeRtdb({});
    const pbEmptySvc = makeService({ engine: "pocketbase", rtdb: rtdbEmpty });
    await pbEmptySvc.saveTournamentsIndex([
      { slug: "cup-draft", status: "DRAFT", updatedAt: 200 },
      { slug: "cup-official", status: "OFFICIAL", updatedAt: 150 }
    ]);
    expect(rtdbEmpty.sets).toHaveLength(0);
    expect(rtdbEmpty.removed).toEqual(["dragon_livescore_tournament/system_config/tournaments_index"]);

    // Running on RTDB directly -> full write including DRAFT/OFFICIAL/ARCHIVED/unlisted
    const rtdbDirect = createFakeRtdb({});
    const rtdbSvc = makeService({ engine: "rtdb", rtdb: rtdbDirect });
    await rtdbSvc.saveTournamentsIndex(mixedList);
    expect(rtdbDirect.sets).toHaveLength(1);
    expect(rtdbDirect.sets[0].val.items).toHaveLength(7);
  });
});
